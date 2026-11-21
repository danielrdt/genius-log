// Fake Genius Gateway for local development: node scripts/mock-gateway.js [port]
// Serves /rest/signIn (admin/admin), /rest/wslogger, /ws/logger and /ws/events and
// replays a few synthetic bursts every ~15 s. Packets are built from the documented
// frame layout - they are NOT real captures.

import http from 'node:http';
import { WebSocketServer } from 'ws';

const port = Number(process.argv[2]) || 8080;
let enabled = true;

function genius({ remTx, org, fwd = org, line, hops = 15, seq, flags = 0x48, family, type, extra = [] }) {
	const b = Buffer.alloc(28 + extra.length);
	b[0] = 2;
	b.writeUInt16LE(remTx, 1);
	b.set([0xff, 0xff, 0xff, 0xff, 0], 4);
	b.writeUInt32BE(org, 9);
	b.writeUInt32BE(fwd, 14);
	b.writeUInt32BE(line, 18);
	b[22] = hops;
	b[23] = seq;
	b[24] = flags;
	b[26] = family;
	b[27] = type;
	Buffer.from(extra).copy(b, 28);
	return b;
}

function frame(data, ts) {
	const b = Buffer.alloc(80);
	b.writeBigUInt64LE(BigInt(ts), 0);
	b[8] = data.length;
	data.copy(b, 9);
	b[9 + data.length] = 0x20 + Math.floor(Math.random() * 12);
	b[10 + data.length] = 0x80 | 0x40;
	b.writeUInt32LE(data.length, 76);
	return b;
}

const server = http.createServer((req, res) => {
	let body = '';
	req.on('data', (c) => (body += c));
	req.on('end', () => {
		const json = (o) => (res.writeHead(200, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
		if (req.url === '/rest/signIn') {
			const b = JSON.parse(body || '{}');
			if (b.username === 'admin' && b.password === 'admin') return json({ access_token: 'mock' });
			res.writeHead(401);
			return res.end();
		}
		if (req.url === '/rest/wslogger') {
			if (req.method === 'POST') enabled = JSON.parse(body).wsLoggerEnabled;
			return json({ wsLoggerEnabled: enabled });
		}
		res.writeHead(404);
		res.end();
	});
});

const wss = new WebSocketServer({ noServer: true });
const logger = new Set();
const events = new Set();
server.on('upgrade', (req, sock, head) =>
	wss.handleUpgrade(req, sock, head, (ws) => {
		if (req.url.startsWith('/ws/logger')) {
			logger.add(ws);
			ws.send(JSON.stringify({ clientId: 'wslogger:1' }));
			ws.on('close', () => logger.delete(ws));
		} else {
			events.add(ws);
			ws.on('close', () => events.delete(ws));
		}
	})
);

const t0 = Date.now();
let seq = 0;
async function burst(make, n, periodMs) {
	seq = (seq + 1) & 0xff;
	for (let i = 0; i < n && logger.size; i++) {
		const f = frame(make(6348 - i * Math.floor(6348 / n), seq), (Date.now() - t0) * 1000);
		for (const ws of logger) ws.send(f);
		await new Promise((r) => setTimeout(r, periodMs));
	}
}

const LINE = 0xa9b22df3;
const A = 0x00112233, B = 0x00112244;
const alarm = (org, start) => (remTx, s) =>
	genius({ remTx, org, line: LINE, seq: s, family: 0, type: 0, extra: [start ? 1 : 0, 0, start ? 0 : 1, 0, 0x78, 0x56, 0x34, 0x12] });

async function cycle() {
	await burst(alarm(A, true), 30, 10);
	await burst(alarm(B, true), 20, 10);
	await burst((r, s) => genius({ remTx: r, org: A, line: LINE, seq: s, family: 0x66, type: 4, extra: [6] }), 25, 8);
	await burst(alarm(A, false), 30, 10);
	for (const ws of events) ws.send(JSON.stringify({ event: 'alarm', data: { isAlarming: false, numAlarmingDevices: 0 } }));
}

setInterval(cycle, 15000);
setTimeout(cycle, 2000);
server.listen(port, () => console.log(`mock gateway on http://127.0.0.1:${port} (admin/admin)`));
