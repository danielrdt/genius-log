// Append-only JSONL storage, one file per day and kind:
//   packets-YYYY-MM-DD.jsonl   {t, ts, len, hex, rssi, lqi, crc, [raw], [lm]}
//   events-YYYY-MM-DD.jsonl    {t, event, data}

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Grouper } from '../grouper.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (s) => typeof s === 'string' && DAY_RE.test(s);

/** Local-time date string (respects TZ). */
export function dayOf(ms) {
	const d = new Date(ms);
	const p = (n) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class Store {
	constructor(dir) {
		this.dir = path.resolve(dir);
		fs.mkdirSync(this.dir, { recursive: true });
		this.streams = new Map(); // kind -> {day, stream, failed}
		this.errors = 0;
		this.lastError = null; // {kind, message, at}
		this.lastOkAt = null;
		this.#probe();
	}

	/** Check at startup that the data directory is writable and say so loudly if not. */
	#probe() {
		try {
			fs.accessSync(this.dir, fs.constants.W_OK);
		} catch (e) {
			this.#fail('dir', e);
		}
	}

	#fail(kind, e) {
		this.errors++;
		this.lastError = { kind, message: `${e.code ? e.code + ': ' : ''}${e.message}`, at: Date.now() };
		console.error(`[store] ${kind}:`, e.message);
	}

	/** Health of the storage for /api/status. */
	status() {
		const cur = [...this.streams.values()];
		return {
			ok: !cur.some((s) => s.failed) && (this.lastError === null || (this.lastOkAt ?? 0) > this.lastError.at),
			errors: this.errors,
			lastError: this.lastError,
			lastOkAt: this.lastOkAt,
			dir: this.dir
		};
	}

	file(kind, day) {
		if (!isDay(day) || !['packets', 'events'].includes(kind)) throw new Error('bad kind/day');
		return path.join(this.dir, `${kind}-${day}.jsonl`);
	}

	#write(kind, rec) {
		const day = dayOf(rec.t);
		let cur = this.streams.get(kind);
		// (re)open on day change or after a failure - a dead stream is never reused
		if (!cur || cur.day !== day || cur.failed) {
			cur?.stream.destroy();
			const stream = fs.createWriteStream(this.file(kind, day), { flags: 'a' });
			cur = { day, stream, failed: false };
			stream.on('error', (e) => {
				cur.failed = true;
				this.#fail(kind, e);
			});
			this.streams.set(kind, cur);
		}
		const entry = cur;
		entry.stream.write(JSON.stringify(rec) + '\n', (err) => {
			if (!err) this.lastOkAt = Date.now();
		});
	}

	appendPacket(rec) {
		this.#write('packets', rec);
	}
	appendEvent(rec) {
		this.#write('events', rec);
	}

	/** Wait until everything written so far is handed to the OS. */
	async flush() {
		await Promise.all(
			[...this.streams.values()].map(
				(s) => new Promise((res) => (s.failed || s.stream.destroyed ? res() : s.stream.write('', () => res())))
			)
		);
	}

	async close() {
		await this.flush();
		await Promise.all(
			[...this.streams.values()].map(
				(s) => new Promise((res) => (s.failed || s.stream.destroyed ? res() : s.stream.end(res)))
			)
		);
		this.streams.clear();
	}

	/** Stream parsed records of one file; bad lines are skipped. */
	async *read(kind, day) {
		const file = this.file(kind, day);
		if (!fs.existsSync(file)) return;
		const rl = readline.createInterface({
			input: fs.createReadStream(file, { encoding: 'utf8' }),
			crlfDelay: Infinity
		});
		for await (const line of rl) {
			if (!line) continue;
			try {
				yield JSON.parse(line);
			} catch {
				/* partial last line while being written */
			}
		}
	}

	/** All burst groups of a day (oldest first). */
	async groupsForDay(day, gapMs = 3000) {
		const gr = new Grouper({ gapMs });
		const all = [];
		const seen = new Set();
		let packets = 0;
		for await (const r of this.read('packets', day)) {
			if (!r || typeof r.hex !== 'string') continue;
			packets++;
			const g = gr.add(r);
			if (!seen.has(g)) {
				seen.add(g);
				all.push(g);
			}
		}
		for (const g of all) g.open = false;
		return { groups: all, packets };
	}

	async eventsForDay(day) {
		const out = [];
		for await (const r of this.read('events', day)) out.push(r);
		return out;
	}

	listDays() {
		const days = new Map();
		for (const f of fs.readdirSync(this.dir)) {
			const m = /^(packets|events)-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f);
			if (!m) continue;
			const d = days.get(m[2]) ?? { day: m[2], packetsBytes: 0, eventsBytes: 0 };
			d[m[1] + 'Bytes'] = fs.statSync(path.join(this.dir, f)).size;
			days.set(m[2], d);
		}
		return [...days.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
	}
}
