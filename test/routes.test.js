import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, setApp } from '../src/lib/server/app.js';
import { loadConfig } from '../src/lib/server/config.js';
import { dayOf } from '../src/lib/server/store.js';
import { toHex } from '../src/lib/protocol.js';
import { handle } from '../src/hooks.server.js';
import { GET as status } from '../src/routes/api/status/+server.js';
import { GET as groups } from '../src/routes/api/groups/+server.js';
import { GET as days } from '../src/routes/api/days/+server.js';
import { GET as events } from '../src/routes/api/events/+server.js';
import { GET as download } from '../src/routes/api/download/+server.js';
import { GET as live } from '../src/routes/api/live/+server.js';
import { alarmStart, lineTestStart } from './helpers.js';

let dir, app, day;
const T0 = new Date(2026, 5, 15, 12, 0, 0).getTime();

const url = (p) => new URL('http://x' + p);
const call = (fn, p) => fn({ url: url(p), request: new Request(url(p)) });

beforeAll(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-routes-'));
	app = await createApp(loadConfig({ DATA_DIR: dir }), { start: false });
	setApp(app);
	day = dayOf(T0);
	const rec = (d, t, rssi) => ({ t, ts: t, len: d.length, hex: toHex(d), rssi, lqi: 60, crc: true });
	for (let i = 0; i < 20; i++) app.store.appendPacket(rec(alarmStart({ remTx: 6000 - i * 20 }), T0 + i * 10, -60));
	for (let i = 0; i < 5; i++) app.store.appendPacket(rec(lineTestStart({ org: 0xcafe0001 }), T0 + 10000 + i * 10, -70));
	// two packets of the second (non-Genius) protocol: hidden by default
	const rf = '0ecf0136cceb0481dd797d5f3a0a6208211685ad252c7d7e12d2';
	app.store.appendPacket({ t: T0 + 20000, ts: T0 + 20000, len: rf.length / 2, hex: rf, rssi: -90, lqi: 60, crc: true });
	app.store.appendPacket({ t: T0 + 20010, ts: T0 + 20010, len: rf.length / 2, hex: rf, rssi: -90, lqi: 60, crc: true });
	app.store.appendEvent({ t: T0, event: 'alarm', data: { isAlarming: true } });
	await app.store.flush();
});

afterAll(async () => {
	app.live.close();
	await app.store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('api routes', () => {
	it('/api/days lists the stored day', async () => {
		const list = await (await call(days, '/api/days')).json();
		expect(list[0]).toMatchObject({ day });
		expect(list[0].packetsBytes).toBeGreaterThan(0);
	});

	it('/api/groups groups bursts, newest first', async () => {
		const r = await (await call(groups, `/api/groups?day=${day}`)).json();
		expect(r.packets).toBe(27);
		expect(r.total).toBe(2);
		expect(r.groups.map((g) => g.count)).toEqual([5, 20]);
		expect(r.groups[1].s.typeId).toBe('alarm-start');
	});

	it('/api/groups hides non-Genius packets unless other=1', async () => {
		const hidden = await (await call(groups, `/api/groups?day=${day}`)).json();
		expect(hidden.hidden).toBe(1);
		expect(hidden.groups.every((g) => !g.s.nonGenius)).toBe(true);
		const all = await (await call(groups, `/api/groups?day=${day}&other=1`)).json();
		expect(all.total).toBe(3);
		expect(all.hidden).toBe(0);
		expect(all.groups[0].s).toMatchObject({ nonGenius: true, typeId: 'rf-query' });
	});

	it('/api/groups filters by type and query, and paginates', async () => {
		const byType = await (await call(groups, `/api/groups?day=${day}&type=linetest-start`)).json();
		expect(byType.total).toBe(1);
		const byQ = await (await call(groups, `/api/groups?day=${day}&q=CAFE0001`)).json();
		expect(byQ.groups).toHaveLength(1);
		const page = await (await call(groups, `/api/groups?day=${day}&limit=1&offset=1`)).json();
		expect(page.groups).toHaveLength(1);
		expect(page.total).toBe(2);
	});

	it('rejects bad day parameters (also against path traversal)', async () => {
		for (const fn of [groups, events, download]) {
			await expect(call(fn, '/x?day=../../etc/passwd')).rejects.toMatchObject({ status: 400 });
		}
	});

	it('/api/events returns stored events', async () => {
		const r = await (await call(events, `/api/events?day=${day}`)).json();
		expect(r.events[0]).toMatchObject({ event: 'alarm' });
	});

	it('/api/download streams the JSONL file; 404 for a missing day', async () => {
		const res = await call(download, `/api/download?kind=packets&day=${day}`);
		expect(res.headers.get('content-disposition')).toContain(`packets-${day}.jsonl`);
		expect((await res.text()).trim().split('\n')).toHaveLength(27);
		await expect(call(download, '/api/download?kind=packets&day=1999-01-01')).rejects.toMatchObject({ status: 404 });
	});

	it('/api/status reports the collector', async () => {
		const r = await (await call(status, '/api/status')).json();
		expect(r.collector.logger).toBeDefined();
		expect(r.days).toBe(1);
	});

	it('/api/live sends a snapshot first and then updates', async () => {
		const ac = new AbortController();
		const res = await live({ request: new Request(url('/api/live'), { signal: ac.signal }) });
		const reader = res.body.getReader();
		const dec = new TextDecoder();
		let text = '';
		const readUntil = async (needle) => {
			while (!text.includes(needle)) text += dec.decode((await reader.read()).value);
		};
		await readUntil('event: snapshot');
		app.live.add({ t: Date.now(), ts: 1, hex: toHex(alarmStart()), rssi: -50, crc: true });
		await readUntil('event: update');
		expect(text).toContain('alarm-start');
		ac.abort();
		await reader.cancel().catch(() => {});
	});
});

describe('basic auth (hooks)', () => {
	const run = async (path, headers = {}) =>
		handle({
			event: { url: url(path), request: new Request(url(path), { headers }) },
			resolve: async () => new Response('page')
		});
	const withEnv = async (env, fn) => {
		const old = { u: process.env.UI_USER, p: process.env.UI_PASSWORD };
		Object.assign(process.env, env);
		try {
			await fn();
		} finally {
			old.u === undefined ? delete process.env.UI_USER : (process.env.UI_USER = old.u);
			old.p === undefined ? delete process.env.UI_PASSWORD : (process.env.UI_PASSWORD = old.p);
		}
	};
	const basic = (u, p) => ({ authorization: 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') });

	it('is open when UI_USER/UI_PASSWORD are unset', async () => {
		expect((await run('/')).status).toBe(200);
	});
	it('challenges, accepts valid credentials (also with ":" in the password), keeps /healthz open', async () => {
		await withEnv({ UI_USER: 'me', UI_PASSWORD: 'se:cret' }, async () => {
			const r = await run('/');
			expect(r.status).toBe(401);
			expect(r.headers.get('www-authenticate')).toContain('Basic');
			expect((await run('/', basic('me', 'nope'))).status).toBe(401);
			expect((await run('/', basic('me', 'se:cret'))).status).toBe(200);
			expect((await run('/healthz')).status).toBe(200);
		});
	});
});
