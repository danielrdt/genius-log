import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { Collector } from '../src/lib/server/collector.js';
import { Store, dayOf } from '../src/lib/server/store.js';
import { loadConfig } from '../src/lib/server/config.js';
import { frame, alarmStart } from './helpers.js';

const until = async (fn, ms = 5000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await fn()) return;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error('timeout waiting for condition');
};

/** Minimal fake gateway: signIn, /rest/wslogger, /ws/logger and /ws/events. */
async function mockGateway({ password = 'pw', loggerEnabled = false } = {}) {
	const state = { loggerEnabled, posts: [], loggerClients: [], eventClients: [], subs: [], urls: [], signIns: 0 };
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', (c) => (body += c));
		req.on('end', () => {
			const json = (code, obj) => {
				res.writeHead(code, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(obj));
			};
			if (req.url === '/rest/signIn') {
				state.signIns++;
				const b = JSON.parse(body || '{}');
				if (b.username === 'admin' && b.password === password) return json(200, { access_token: 'tok123' });
				res.writeHead(401);
				return res.end();
			}
			if (req.url === '/rest/wslogger') {
				if (req.headers.authorization !== 'Bearer tok123') {
					res.writeHead(401);
					return res.end();
				}
				if (req.method === 'POST') {
					state.posts.push(JSON.parse(body));
					state.loggerEnabled = JSON.parse(body).wsLoggerEnabled;
				}
				return json(200, { wsLoggerEnabled: state.loggerEnabled });
			}
			res.writeHead(404);
			res.end();
		});
	});
	const wss = new WebSocketServer({ noServer: true });
	server.on('upgrade', (req, sock, head) => {
		state.urls.push(req.url);
		if (!req.url.includes('access_token=tok123')) {
			sock.destroy();
			return;
		}
		wss.handleUpgrade(req, sock, head, (ws) => {
			if (req.url.startsWith('/ws/logger')) {
				state.loggerClients.push(ws);
				ws.send(JSON.stringify({ clientId: 'wslogger:7' }));
			} else {
				state.eventClients.push(ws);
				ws.on('message', (m) => state.subs.push(JSON.parse(m.toString())));
			}
		});
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	return {
		state,
		url: `http://127.0.0.1:${server.address().port}`,
		close: () => {
			wss.clients.forEach((c) => c.terminate());
			server.close();
		}
	};
}

const cleanups = [];
afterEach(async () => {
	while (cleanups.length) await cleanups.pop()();
});

async function setup(env = {}, gwOpts = {}) {
	const gw = await mockGateway(gwOpts);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-'));
	const config = loadConfig({ GATEWAY_URL: gw.url, GG_USER: 'admin', GG_PASSWORD: 'pw', DATA_DIR: dir, ...env });
	config.backoffMinMs = 30;
	config.backoffMaxMs = 120;
	const store = new Store(dir);
	const collector = new Collector({ config, store });
	cleanups.push(async () => {
		collector.stop();
		await store.close();
		gw.close();
		fs.rmSync(dir, { recursive: true, force: true });
	});
	return { gw, collector, store, config, dir };
}

describe('Collector', () => {
	it('logs in, enables the logger, receives packets and persists them', async () => {
		const { gw, collector, store } = await setup();
		collector.start();
		await until(() => gw.state.loggerClients.length === 1);
		expect(gw.state.posts).toEqual([{ wsLoggerEnabled: true }]);
		expect(gw.state.urls.some((u) => u.startsWith('/ws/logger?access_token=tok123'))).toBe(true);

		const got = [];
		collector.on('packet', (r) => got.push(r));
		const d = alarmStart();
		gw.state.loggerClients[0].send(frame(d, { ts: 42n }));
		gw.state.loggerClients[0].send(frame(d, { ts: 43n, crc: false }));
		await until(() => got.length === 2);

		expect(collector.status.logger.state).toBe('connected');
		expect(collector.status.logger.clientId).toBe('wslogger:7');
		expect(collector.status.packets).toBe(2);
		expect(got[0]).toMatchObject({ ts: 42, len: 36, crc: true });
		expect(got[1].crc).toBe(false);

		await store.flush();
		const lines = fs.readFileSync(store.file('packets', dayOf(got[0].t)), 'utf8').trim().split('\n');
		expect(lines).toHaveLength(2);
		expect(JSON.parse(lines[0]).hex).toHaveLength(72);
	});

	it('does not touch /rest/wslogger when the logger is already on or auto-enable is off', async () => {
		const a = await setup({}, { loggerEnabled: true });
		a.collector.start();
		await until(() => a.gw.state.loggerClients.length === 1);
		expect(a.gw.state.posts).toEqual([]);

		const b = await setup({ GG_ENABLE_LOGGER: 'false' });
		b.collector.start();
		await until(() => b.gw.state.loggerClients.length === 1);
		expect(b.gw.state.posts).toEqual([]);
	});

	it('reports rejected credentials and keeps retrying with backoff', async () => {
		const { gw, collector } = await setup({ GG_PASSWORD: 'wrong' });
		collector.start();
		await until(() => collector.status.logger.state === 'auth-failed');
		await until(() => gw.state.signIns >= 3);
		expect(gw.state.loggerClients).toHaveLength(0);
	});

	it('reconnects after the gateway drops the connection', async () => {
		const { gw, collector } = await setup();
		collector.start();
		await until(() => gw.state.loggerClients.length === 1);
		gw.state.loggerClients[0].terminate();
		await until(() => gw.state.loggerClients.length === 2);
		await until(() => collector.status.logger.state === 'connected');
		await collector.store.flush();
		const log = (await collector.store.eventsForDay(dayOf(Date.now()))).filter((e) => e.event === 'connection.logger');
		expect(log.map((e) => e.data.state)).toEqual(['connected', 'disconnected', 'connected']);
		expect(log[2].data.downSeconds).toBeTypeOf('number');
	});

	it('subscribes to events and stores them', async () => {
		const { gw, collector, store } = await setup({ GG_EVENTS: 'alarm,notification' });
		collector.start();
		await until(() => gw.state.eventClients.length === 1);
		await until(() => gw.state.subs.length === 2);
		expect(gw.state.subs[0]).toEqual({ event: 'subscribe', data: { id: 'alarm' } });

		const seen = [];
		collector.on('event', (e) => seen.push(e));
		gw.state.eventClients[0].send(JSON.stringify({ event: 'alarm', data: { isAlarming: true } }));
		await until(() => seen.some((e) => e.event === 'alarm'));
		const evs = await (async () => {
			await store.flush();
			return store.eventsForDay(dayOf(seen.find((e) => e.event === 'alarm').t));
		})();
		expect(evs.find((e) => e.event === 'alarm')).toMatchObject({ data: { isAlarming: true } });
	});

	it('does not connect to /ws/events when disabled', async () => {
		const { gw, collector } = await setup({ GG_LOG_EVENTS: 'false' });
		collector.start();
		await until(() => gw.state.loggerClients.length === 1);
		expect(gw.state.eventClients).toHaveLength(0);
	});

	it('refuses to start with missing configuration', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-'));
		const store = new Store(dir);
		cleanups.push(async () => {
			await store.close();
			fs.rmSync(dir, { recursive: true, force: true });
		});
		const c = new Collector({ config: loadConfig({ DATA_DIR: dir }), store });
		c.start();
		expect(c.running).toBe(false);
		expect(c.status.configErrors.length).toBeGreaterThan(0);
	});
});
