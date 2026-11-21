import { toHex } from '../src/lib/protocol.js';

/** Base 27 bytes + type byte + extra, built like the firmware templates. */
export function genius({
	remTx = 6348, org = 0x01020304, fwd = org, line = 0xa9b22df3, hops = 15, seq = 7,
	flags = 0x48, family = 0x66, type, extra = []
}) {
	const b = new Uint8Array(28 + extra.length);
	const dv = new DataView(b.buffer);
	b[0] = 0x02;
	b[1] = remTx & 0xff;
	b[2] = remTx >> 8;
	b.set([0xff, 0xff, 0xff, 0xff, 0x00], 4);
	dv.setUint32(9, org);
	dv.setUint32(14, fwd);
	dv.setUint32(18, line);
	b[22] = hops;
	b[23] = seq;
	b[24] = flags;
	b[26] = family;
	b[27] = type;
	b.set(extra, 28);
	return b;
}

export const alarmStart = (o = {}) =>
	genius({ type: 0x00, family: 0x00, extra: [1, 0, 0, 0, 0x78, 0x56, 0x34, 0x12], ...o });
export const alarmStop = (o = {}) =>
	genius({ type: 0x00, family: 0x00, extra: [0, 0, 1, 0, 0x78, 0x56, 0x34, 0x12], ...o });
export const lineTestStart = (o = {}) => genius({ type: 0x04, extra: [0x06], ...o });
export const commissioning = (o = {}) =>
	genius({ type: 0x03, flags: 0x45, extra: [0xde, 0xad, 0xbe, 0xef, 12, 34, 56, 0, 0], ...o });
export const probeResponse = (o = {}) => genius({ type: 0x01, extra: [0, 0, 0, 5], ...o });
export const cfgResponse = (o = {}) =>
	genius({ type: 0x08, family: 0x55, extra: [0, 0x40, 0x32, 0, 0x60, 0, 0, 0x99], ...o });

/** 80-byte cc1101_packet_t as sent by the gateway. */
export function frame(data, { ts = 123456789n, rssiRaw = 0xb0, lqi = 0x45, crc = true, lenField } = {}) {
	const b = Buffer.alloc(80);
	b.writeBigUInt64LE(BigInt(ts), 0);
	b[8] = data.length;
	Buffer.from(data).copy(b, 9);
	b[9 + data.length] = rssiRaw;
	b[10 + data.length] = (crc ? 0x80 : 0) | lqi;
	b.writeUInt32LE(lenField ?? data.length, 76);
	return b;
}

export const hex = toHex;
