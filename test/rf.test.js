import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, fields, summarize, groupKey, remTxFromHex, fromHex, matchesQuery, isRf } from '../src/lib/protocol.js';
import { groupAll } from '../src/lib/grouper.js';
import { Store, dayOf } from '../src/lib/server/store.js';

// Real captures (second, non-Genius protocol)
const QUERY = '0ecf0136cceb0481dd797d5f3a0a6208211685ad252c7d7e12d2';
const REPLY42 = '0ccf090ca19c0136cceb51a0c99e642d560bdc422815c93ba2a0dd7978406909169d05da946100f95695';
const BEACON = '14000136ccebffffffff8100000000';

describe('second radio protocol (not Genius)', () => {
	it('is classified as its own types, never as Genius', () => {
		expect(classify(fromHex(QUERY)).id).toBe('rf-query');
		expect(classify(fromHex(REPLY42)).id).toBe('rf-reply');
		expect(classify(fromHex(BEACON)).id).toBe('rf-beacon');
		expect(isRf(fromHex(BEACON))).toBe(true);
	});

	it('does not read Genius fields (org/fwd/line/hops/seq) from it', () => {
		for (const h of [QUERY, REPLY42, BEACON]) {
			const s = summarize(fromHex(h));
			expect(s.rf).toBe(true);
			for (const k of ['org', 'fwd', 'line', 'hops', 'seq']) expect(s[k]).toBeUndefined();
		}
	});

	it('extracts hub, device, counter and payload length', () => {
		const q = summarize(fromHex(QUERY));
		expect(q).toMatchObject({ hub: 0x0136cceb, device: 0x0481dd79, counter: 0xcf, payloadLen: 16 });
		const r = summarize(fromHex(REPLY42));
		expect(r).toMatchObject({ hub: 0x0136cceb, device: 0x090ca19c, payloadLen: 32 });
		const b = summarize(fromHex(BEACON));
		expect(b.hub).toBe(0x0136cceb);
		expect(b.device).toBeUndefined();
	});

	it('covers every byte exactly once and splits the payload into 16 byte blocks', () => {
		for (const h of [QUERY, REPLY42, BEACON]) {
			const d = fromHex(h);
			let pos = 0;
			for (const f of fields(d)) {
				expect(f.start).toBe(pos);
				pos += f.len;
			}
			expect(pos).toBe(d.length);
		}
		expect(fields(fromHex(REPLY42)).filter((f) => f.kind === 'payload')).toHaveLength(2);
	});

	it('does not group on the counter byte, but keeps different addresses apart', () => {
		const other = QUERY.slice(0, 2) + '11' + QUERY.slice(4);
		expect(groupKey(QUERY)).toBe(groupKey(other));
		expect(groupKey(QUERY)).not.toBe(groupKey(QUERY.slice(0, 4) + 'ff' + QUERY.slice(6)));
		expect(remTxFromHex(QUERY)).toBeNull();
		const groups = groupAll([QUERY, other].map((hex, i) => ({ t: i * 10, hex, rssi: -90, crc: true })));
		expect(groups).toHaveLength(1);
		expect(groups[0].count).toBe(2);
	});

	it('can be found by device address (hex)', () => {
		const s = summarize(fromHex(REPLY42));
		expect(matchesQuery(s, '090ca19c')).toBe(true);
		expect(matchesQuery(s, 'rf reply')).toBe(true);
		expect(matchesQuery(s, 'deadbeef')).toBe(false);
	});

	it('leaves Genius frames (start byte 0x02) untouched', () => {
		const d = new Uint8Array(28);
		d[0] = 0x02;
		expect(isRf(d)).toBe(false);
		expect(summarize(d).rf).toBeUndefined();
	});
});

describe('Store resilience', () => {
	const dirs = [];
	afterEach(() => {
		while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true });
	});
	const tmp = () => {
		const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-store-'));
		dirs.push(d);
		return d;
	};
	const rec = (t) => ({ t, ts: t, len: 1, hex: '00', rssi: -50, lqi: 1, crc: true });

	it('reports healthy storage', async () => {
		const store = new Store(tmp());
		store.appendPacket(rec(Date.now()));
		await store.flush();
		expect(store.status()).toMatchObject({ ok: true, errors: 0, lastError: null });
		await store.close();
	});

	it('reports a write error and recovers once the file is writable again', async () => {
		const dir = tmp();
		const store = new Store(dir);
		const t = Date.now();
		// a directory in place of the day file makes opening it for append fail (EISDIR)
		const file = store.file('packets', dayOf(t));
		fs.mkdirSync(file);
		store.appendPacket(rec(t));
		await new Promise((r) => setTimeout(r, 100));
		expect(store.status().ok).toBe(false);
		expect(store.status().errors).toBeGreaterThan(0);
		expect(store.status().lastError.message).toBeTruthy();

		fs.rmdirSync(file);
		store.appendPacket(rec(t + 1));
		await new Promise((r) => setTimeout(r, 100));
		await store.flush();
		expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
		expect(store.status().ok).toBe(true);
		await store.close();
	});
});
