// Burst grouping: identical packets (Rem-TX ignored) closer than gapMs apart
// are merged into one group - a radio module repeats each frame 25-370 times.

import { groupKey, remTxFromHex } from './protocol.js';

export class Grouper {
	/** @param {{gapMs?: number}} opts */
	constructor({ gapMs = 3000 } = {}) {
		this.gapMs = gapMs;
		this.open = new Map(); // key -> group
		this.seq = 0;
	}

	/**
	 * @param {{t:number, ts?:number, hex:string, rssi?:number, crc?:boolean}} rec
	 * @returns {object} the (new or updated) group
	 */
	add(rec) {
		const key = groupKey(rec.hex);
		const rem = remTxFromHex(rec.hex);
		let g = this.open.get(key);
		if (g && rec.t - g.lastT >= this.gapMs) g = undefined;
		if (!g) {
			g = {
				id: `${rec.t}-${this.seq++}`,
				key,
				hex: rec.hex,
				firstT: rec.t,
				lastT: rec.t,
				firstTs: rec.ts ?? 0,
				lastTs: rec.ts ?? 0,
				count: 0,
				rssiMin: Infinity,
				rssiMax: -Infinity,
				rssiSum: 0,
				crcBad: 0,
				remTxFirst: rem,
				remTxLast: rem,
				open: true
			};
			this.open.set(key, g);
		}
		g.count++;
		g.lastT = rec.t;
		g.lastTs = rec.ts ?? g.lastTs;
		g.remTxLast = rem;
		if (typeof rec.rssi === 'number') {
			g.rssiMin = Math.min(g.rssiMin, rec.rssi);
			g.rssiMax = Math.max(g.rssiMax, rec.rssi);
			g.rssiSum += rec.rssi;
		}
		if (rec.crc === false) g.crcBad++;
		return g;
	}

	/** Close groups idle for >= gapMs; returns the groups that were closed. */
	closeIdle(now) {
		const closed = [];
		for (const [key, g] of this.open) {
			if (now - g.lastT >= this.gapMs) {
				g.open = false;
				closed.push(g);
				this.open.delete(key);
			}
		}
		return closed;
	}
}

/** Plain JSON view of a group (adds the average, drops Infinity). */
export function publicGroup(g) {
	const has = g.rssiMax !== -Infinity;
	return {
		id: g.id,
		hex: g.hex,
		firstT: g.firstT,
		lastT: g.lastT,
		firstTs: g.firstTs,
		lastTs: g.lastTs,
		count: g.count,
		rssiMin: has ? g.rssiMin : null,
		rssiMax: has ? g.rssiMax : null,
		rssiAvg: has ? Math.round((g.rssiSum / g.count) * 10) / 10 : null,
		crcBad: g.crcBad,
		remTxFirst: g.remTxFirst,
		remTxLast: g.remTxLast,
		open: g.open
	};
}

/** Group a time-ordered array of records at once (used for the archive). */
export function groupAll(recs, gapMs = 3000) {
	const gr = new Grouper({ gapMs });
	const all = [];
	const seen = new Set();
	for (const r of recs) {
		const g = gr.add(r);
		if (!seen.has(g)) {
			seen.add(g);
			all.push(g);
		}
	}
	for (const g of all) g.open = false;
	return all;
}
