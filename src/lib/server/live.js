// In-memory view of recent groups for the live tab; pushes batched updates.

import { EventEmitter } from 'node:events';
import { Grouper, publicGroup } from '../grouper.js';
import { summarize, fromHex, isGeniusHex } from '../protocol.js';

/** Group as sent to the browser (public fields + decoded summary). */
export function viewGroup(g) {
	const p = publicGroup(g);
	p.s = summarize(fromHex(g.hex));
	return p;
}

export class Live extends EventEmitter {
	constructor({ gapMs = 3000, keep = 300, flushMs = 250 } = {}) {
		super();
		this.grouper = new Grouper({ gapMs });
		this.keep = keep;
		this.flushMs = flushMs;
		this.recent = []; // groups, oldest first
		this.dirty = new Set();
		this.timer = null;
		this.sweepTimer = setInterval(() => this.#sweep(), 1000);
		this.sweepTimer.unref?.();
	}

	/**
	 * Pre-fill with already finished groups (e.g. from today's file). Genius and other protocols are
	 * limited separately, otherwise the frequent non-Genius traffic would push the rare Genius groups out.
	 */
	seed(groups) {
		const genius = groups.filter((g) => isGeniusHex(g.hex)).slice(-this.keep);
		const other = groups.filter((g) => !isGeniusHex(g.hex)).slice(-this.keep);
		for (const g of [...genius, ...other]) this.recent.push({ ...g, open: false });
		this.recent.sort((a, b) => a.firstT - b.firstT);
	}

	add(rec) {
		const g = this.grouper.add(rec);
		if (!this.recent.includes(g)) {
			this.recent.push(g);
			const genius = isGeniusHex(g.hex);
			const same = this.recent.filter((x) => isGeniusHex(x.hex) === genius);
			if (same.length > this.keep) this.recent.splice(this.recent.indexOf(same[0]), 1);
		}
		this.dirty.add(g);
		this.#schedule();
	}

	snapshot() {
		return this.recent.map(viewGroup);
	}

	#schedule() {
		if (this.timer) return;
		this.timer = setTimeout(() => this.#flush(), this.flushMs);
	}

	#flush() {
		this.timer = null;
		if (!this.dirty.size) return;
		const groups = [...this.dirty].map(viewGroup);
		this.dirty.clear();
		this.emit('update', groups);
	}

	#sweep() {
		const closed = this.grouper.closeIdle(Date.now());
		if (closed.length) {
			for (const g of closed) this.dirty.add(g);
			this.#schedule();
		}
	}

	close() {
		clearInterval(this.sweepTimer);
		if (this.timer) clearTimeout(this.timer);
	}
}
