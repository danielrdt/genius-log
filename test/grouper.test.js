import { describe, it, expect } from 'vitest';
import { Grouper, groupAll, publicGroup } from '../src/lib/grouper.js';
import { toHex } from '../src/lib/protocol.js';
import { alarmStart, lineTestStart } from './helpers.js';

const rec = (data, t, rssi = -60) => ({ t, ts: t * 1000, hex: toHex(data), rssi, crc: true });

describe('Grouper', () => {
	it('merges a repeated burst, ignoring the Rem-TX countdown', () => {
		const recs = [];
		for (let i = 0; i < 50; i++)
			recs.push(rec(alarmStart({ remTx: 6348 - i * 20 }), 1000 + i * 10, -60 - (i % 5)));
		const groups = groupAll(recs);
		expect(groups).toHaveLength(1);
		expect(groups[0].count).toBe(50);
		expect(groups[0].remTxFirst).toBe(6348);
		expect(groups[0].remTxLast).toBe(6348 - 49 * 20);
		expect(groups[0].rssiMin).toBe(-64);
		expect(groups[0].rssiMax).toBe(-60);
	});
	it('starts a new group after a gap of 3 s or more', () => {
		const groups = groupAll([rec(alarmStart(), 0), rec(alarmStart(), 2999), rec(alarmStart(), 2999 + 3000)]);
		expect(groups.map((g) => g.count)).toEqual([2, 1]);
	});
	it('keeps different packets apart, even when interleaved', () => {
		const groups = groupAll([
			rec(alarmStart(), 0),
			rec(lineTestStart(), 5),
			rec(alarmStart(), 10),
			rec(lineTestStart(), 15)
		]);
		expect(groups.map((g) => g.count)).toEqual([2, 2]);
	});
	it('treats a different sequence number as a different packet', () => {
		expect(groupAll([rec(alarmStart({ seq: 1 }), 0), rec(alarmStart({ seq: 2 }), 10)])).toHaveLength(2);
	});
	it('closeIdle closes only idle groups', () => {
		const gr = new Grouper({ gapMs: 3000 });
		gr.add(rec(alarmStart(), 0));
		gr.add(rec(lineTestStart(), 2500));
		const closed = gr.closeIdle(3500);
		expect(closed).toHaveLength(1);
		expect(closed[0].open).toBe(false);
		expect(gr.open.size).toBe(1);
	});
	it('publicGroup yields JSON-safe numbers', () => {
		const g = groupAll([rec(alarmStart(), 0, -50), rec(alarmStart(), 5, -61)])[0];
		const p = JSON.parse(JSON.stringify(publicGroup(g)));
		expect(p.rssiAvg).toBe(-55.5);
		expect(p.rssiMin).toBe(-61);
	});
});
