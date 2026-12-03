import { describe, it, expect } from 'vitest';
import {
	parseFrame, classify, fields, summarize, groupKey, remTxFromHex, rssiDbm, toHex, fromHex, matchesQuery,
	PACKET_TYPES, PACKET_INFO, isGeniusHex
} from '../src/lib/protocol.js';
import {
	frame, alarmStart, alarmStop, lineTestStart, commissioning, probeResponse, cfgResponse, genius
} from './helpers.js';

describe('parseFrame', () => {
	it('decodes timestamp, payload, rssi, lqi and crc', () => {
		const d = alarmStart();
		const f = parseFrame(frame(d, { ts: 5_000_000n, rssiRaw: 0xb0, lqi: 0x45 }));
		expect(f.ts).toBe(5_000_000);
		expect(f.len).toBe(36);
		expect(toHex(f.data)).toBe(toHex(d));
		expect(f.rssi).toBe(rssiDbm(0xb0));
		expect(f.lqi).toBe(0x45);
		expect(f.crc).toBe(true);
		expect(f.lenMismatch).toBe(false);
	});
	it("rssi formula matches the firmware (two's complement raw / 2 - 74)", () => {
		expect(rssiDbm(0x00)).toBe(-74);
		expect(rssiDbm(0x20)).toBe(-58);
		expect(rssiDbm(0xb0)).toBe(-114); // (176 - 256) / 2 - 74
		expect(rssiDbm(0x80)).toBe(-128); // clamped
	});
	it('flags crc failure', () => {
		expect(parseFrame(frame(alarmStart(), { crc: false })).crc).toBe(false);
	});
	it('flags a length byte that disagrees with the length field', () => {
		expect(parseFrame(frame(alarmStart(), { lenField: 12 })).lenMismatch).toBe(true);
	});
	it('does not read past a truncated or oversized frame', () => {
		const b = frame(alarmStart());
		b[8] = 250;
		const f = parseFrame(b);
		expect(f.lenMismatch).toBe(true);
		expect(f.len).toBeLessThanOrEqual(61);
		expect(parseFrame(new Uint8Array(5))).toBeNull();
	});
});

describe('classify', () => {
	const cases = [
		['commissioning', commissioning()],
		['probe-resp', probeResponse()],
		['linetest-start', lineTestStart()],
		['linetest-stop', genius({ type: 0x04, extra: [0] })],
		['alarm-start', alarmStart()],
		['alarm-stop', alarmStop()],
		['probe-req', genius({ type: 0x00 })],
		['cfg-req', genius({ type: 0x06, family: 0x55 })],
		['cfg-resp', cfgResponse()]
	];
	for (const [id, data] of cases) it(`recognises ${id}`, () => expect(classify(data).id).toBe(id));

	it('does not mistake a 36 byte ConfigCheck response for an alarm', () => {
		expect(classify(cfgResponse()).id).toBe('cfg-resp');
	});
	it('falls back to unknown', () => {
		expect(classify(new Uint8Array(10)).id).toBe('unknown');
		expect(classify(genius({ type: 0x7f })).id).toBe('unknown');
	});
});

describe('fields / summarize', () => {
	it('covers every byte exactly once, in order', () => {
		for (const d of [alarmStart(), commissioning(), probeResponse(), cfgResponse(), lineTestStart()]) {
			let pos = 0;
			for (const f of fields(d)) {
				expect(f.start).toBe(pos);
				pos += f.len;
			}
			expect(pos).toBe(d.length);
		}
	});
	it('extracts serials, line, hops and detector', () => {
		const s = summarize(alarmStart({ org: 0x11223344, fwd: 0x55667788, hops: 13, line: 0xffffffff }));
		expect(s.org).toBe(0x11223344);
		expect(s.fwd).toBe(0x55667788);
		expect(s.hops).toBe(2);
		expect(s.line).toBe(0xffffffff);
		expect(s.detector).toBe(0x12345678);
		expect(s.typeId).toBe('alarm-start');
	});
	it('handles short data without throwing', () => {
		expect(() => fields(new Uint8Array(5))).not.toThrow();
		expect(summarize(new Uint8Array(5)).typeId).toBe('unknown');
	});
});

describe('telegrams found by observation (2026-11)', () => {
	// real captures from the test line a31ad90b
	const FAULT = '02cc1803ffffffff0383a7bc5f0383a7bc5fa31ad90b0f8f4800000008000000c88aa282';
	const ACK = FAULT.slice(0, 56) + '10' + FAULT.slice(58);
	const sup = (type, extra = [], o = {}) => genius({ family: 0x33, type, flags: 0x20, ...o, extra });

	it('recognises the radio fault and its acknowledgement (alarm family, codes 0x08 / 0x10)', () => {
		expect(classify(fromHex(FAULT)).id).toBe('fault-radio');
		expect(classify(fromHex(ACK)).id).toBe('fault-ack');
		const s = summarize(fromHex(FAULT));
		expect(s).toMatchObject({ org: 0x83a7bc5f, line: 0xa31ad90b, detector: 2191690440 });
		expect(s.nonGenius).toBeUndefined();
		// fire alarm and an unknown code are not confused with them
		expect(classify(alarmStart()).id).toBe('alarm-start');
		expect(classify(genius({ type: 0, family: 0, extra: [0x20, 0, 0, 0, 1, 2, 3, 4] })).id).toBe('status');
		expect(classify(genius({ type: 0, family: 0, extra: [0, 0, 0, 0, 1, 2, 3, 4] })).id).toBe('alarm-unknown');
	});

	it('names the code and the detector serial in the field table', () => {
		const f = fields(fromHex(FAULT));
		expect(f.find((x) => x.start === 28).text).toContain('radio link fault');
		expect(f.find((x) => x.start === 32).text).toContain('2191690440');
		expect(fields(fromHex(ACK)).find((x) => x.start === 28).text).toContain('fault muted');
	});

	it('reads set and cleared flag masks (battery low from a real capture)', () => {
		const set = fromHex('02cc1803ffffffff0383a7bc5f0383a7bc5fa31ad90b0ff44800000004000000c88aa282');
		const cleared = fromHex('028f1803ffffffff0383a7bc5f0383a7bc5fa31ad90b0ff64800000000000400c88aa282');
		expect(classify(set).id).toBe('batt-low');
		expect(classify(cleared).id).toBe('batt-ok');
		expect(fields(cleared).find((x) => x.start === 30).text).toBe('battery low (0x0004)');
		expect(fields(cleared).find((x) => x.start === 28).text).toBe('none (0000)');
		expect(summarize(cleared).detector).toBe(2191690440);
		expect(classify(genius({ type: 0, family: 0, extra: [0, 0, 1, 0, 1, 2, 3, 4] })).id).toBe('alarm-stop');
	});

	it('recognises the module-present answer 0x33/03 (real capture, 03.12.2026)', () => {
		const d = fromHex('02130070ffffffff7084ce70407084ce704068fd70d20fb024003303841b03ef');
		expect(classify(d).id).toBe('sup-present');
		const s = summarize(d);
		expect(s).toMatchObject({ org: 0x84ce7040, line: 0x68fd70d2, present: 0x841b03ef, msg: '33/03' });
		expect(fields(d).find((x) => x.start === 28).name).toContain('Present module');
		const fam = fields(d).find((x) => x.start === 26);
		expect(fam).toMatchObject({ name: 'Family', kind: 'family', text: '0x33' });
		expect(matchesQuery(s, '33/03')).toBe(true);
		expect(matchesQuery(s, '0x33/0x03')).toBe(true);
		expect(matchesQuery(s, '33/02')).toBe(false);
	});

	it('separates the supervision series from the commissioning probe by the family byte', () => {
		expect(classify(sup(0x00)).id).toBe('sup-beat');
		expect(classify(genius({ type: 0x00, flags: 0x20 })).id).toBe('probe-req'); // family 0x66
	});

	it('reads the missing module from the 0x33/02 report', () => {
		const d = sup(0x02, [0x83, 0xa7, 0xc9, 0x0b], { flags: 0x24 });
		expect(classify(d).id).toBe('sup-missing');
		expect(summarize(d).missing).toBe(0x83a7c90b);
		expect(matchesQuery(summarize(d), '2208811275')).toBe(true);
		expect(fields(d).find((x) => x.start === 28).name).toContain('Missing module');
	});

	it('recognises the still unexplained families 0x11, 0x22 and 0x33/01', () => {
		expect(classify(genius({ family: 0x11, type: 0, flags: 0x48, extra: [0xb6, 0x08] })).id).toBe('x11-0');
		expect(classify(genius({ family: 0x11, type: 1, flags: 0x28 })).id).toBe('x11-1');
		expect(classify(genius({ family: 0x22, type: 0, flags: 0x08, extra: [0, 0x26, 0x39, 6, 0] })).id).toBe('x22-0');
		expect(classify(sup(0x01, [], { flags: 0x04 })).id).toBe('sup-33-1');
	});

	it('covers every byte exactly once for the new types', () => {
		for (const d of [
			fromHex(FAULT), fromHex(ACK), sup(0x00), sup(0x02, [1, 2, 3, 4]),
			genius({ family: 0x11, type: 0, extra: [0xb6, 0x08] }), genius({ family: 0x11, type: 1 }),
			genius({ family: 0x22, type: 0, extra: [1, 2, 3, 4, 5] })
		]) {
			let pos = 0;
			for (const f of fields(d)) {
				expect(f.start).toBe(pos);
				pos += f.len;
			}
			expect(pos).toBe(d.length);
		}
	});

	it('every type has a meaning with a confidence', () => {
		for (const id of Object.keys(PACKET_TYPES)) expect(['high', 'medium', 'low']).toContain(PACKET_INFO[id]?.conf);
	});

	it('marks everything that does not start with 0x02 as non-Genius', () => {
		expect(summarize(fromHex('14000136ccebffffffff8100000000')).nonGenius).toBe(true);
		expect(summarize(new Uint8Array([0x54, 1, 2, 3])).nonGenius).toBe(true);
		expect(summarize(alarmStart()).nonGenius).toBeUndefined();
		expect(isGeniusHex('02cc18')).toBe(true);
		expect(isGeniusHex('0ecf01')).toBe(false);
	});
});

describe('grouping helpers', () => {
	it('groupKey ignores Rem-TX only', () => {
		const a = toHex(alarmStart({ remTx: 6000 }));
		const b = toHex(alarmStart({ remTx: 5000 }));
		const c = toHex(alarmStart({ remTx: 5000, seq: 8 }));
		expect(groupKey(a)).toBe(groupKey(b));
		expect(groupKey(a)).not.toBe(groupKey(c));
		expect(remTxFromHex(a)).toBe(6000);
	});
	it('hex round trip', () => {
		const d = alarmStop();
		expect(Array.from(fromHex(toHex(d)))).toEqual(Array.from(d));
	});
	it('matchesQuery accepts decimal, hex and type name', () => {
		const s = summarize(alarmStart({ org: 0x0a0b0c0d }));
		expect(matchesQuery(s, '0A0B0C0D')).toBe(true);
		expect(matchesQuery(s, String(0x0a0b0c0d))).toBe(true);
		expect(matchesQuery(s, 'alarm')).toBe(true);
		expect(matchesQuery(s, 'zzzz')).toBe(false);
		expect(matchesQuery(s, '')).toBe(true);
	});
});
