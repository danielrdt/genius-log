// Connects to the Genius Gateway, keeps /ws/logger (and optionally /ws/events)
// alive with exponential backoff, and persists everything it receives.

import { EventEmitter } from 'node:events';
import { parseFrame, toHex } from '../protocol.js';

class AuthError extends Error {}

export class Collector extends EventEmitter {
	/**
	 * @param {{config: object, store: import('./store.js').Store, WebSocketImpl?: any, fetchImpl?: typeof fetch}} deps
	 */
	constructor({ config, store, WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch }) {
		super();
		this.config = config;
		this.store = store;
		this.WS = WebSocketImpl;
		this.fetch = fetchImpl;
		this.running = false;
		this.abort = new AbortController();
		this.sockets = new Set();
		this.status = {
			logger: { state: 'idle', since: Date.now(), error: null, clientId: null },
			events: { state: config.logEvents ? 'idle' : 'disabled', since: Date.now(), error: null },
			packets: 0,
			badFrames: 0,
			lenMismatch: 0,
			events_: 0,
			lastPacketAt: null,
			startedAt: Date.now(),
			configErrors: config.errors
		};
	}

	start() {
		if (this.running) return;
		if (this.config.errors.length) {
			console.error('[collector] Incomplete configuration:', this.config.errors.join('; '));
			return;
		}
		this.running = true;
		this.#loop('logger');
		if (this.config.logEvents) this.#loop('events');
	}

	stop() {
		this.running = false;
		this.abort.abort();
		for (const ws of this.sockets) {
			try {
				ws.close();
			} catch {
				/* ignore */
			}
		}
	}

	/** Writes a connection state change to the events archive (not every retry, only up/down transitions). */
	#logConnection(kind, state, error) {
		const now = Date.now();
		const c = (this.#conn[kind] ??= { up: null, since: now });
		const isUp = state === 'connected';
		const isDown = state === 'disconnected' || state === 'error' || state === 'auth-failed';
		if (!(isUp || isDown) || c.up === isUp) return;
		const data = { state: isUp ? 'connected' : state, error: error ?? undefined };
		if (c.up !== null) data[isUp ? 'downSeconds' : 'upSeconds'] = Math.round((now - c.since) / 1000);
		c.up = isUp;
		c.since = now;
		const rec = { t: now, event: `connection.${kind}`, data };
		this.store.appendEvent(rec);
		this.emit('event', rec);
	}

	#conn = {};

	#set(kind, state, error = null) {
		const s = this.status[kind];
		if (s.state !== state) s.since = Date.now();
		this.#logConnection(kind, state, error);
		s.state = state;
		s.error = error;
		this.emit('status', this.status);
	}

	async #loop(kind) {
		let delay = this.config.backoffMinMs;
		while (this.running) {
			try {
				this.#set(kind, 'connecting');
				const token = await this.#login();
				if (kind === 'logger' && this.config.enableLogger) await this.#ensureLoggerEnabled(token);
				const opened = await this.#connect(kind, token);
				if (opened) delay = this.config.backoffMinMs;
			} catch (e) {
				this.#set(kind, e instanceof AuthError ? 'auth-failed' : 'error', String(e?.message ?? e));
				console.error(`[collector:${kind}]`, e?.message ?? e);
			}
			if (!this.running) break;
			if (this.status[kind].state === 'connected') this.#set(kind, 'disconnected');
			await this.#sleep(delay);
			delay = Math.min(delay * 2, this.config.backoffMaxMs);
		}
	}

	#sleep(ms) {
		return new Promise((res) => {
			const t = setTimeout(res, ms);
			this.abort.signal.addEventListener('abort', () => (clearTimeout(t), res()), { once: true });
		});
	}

	async #login() {
		const { gatewayUrl, user, password } = this.config;
		const res = await this.fetch(`${gatewayUrl}/rest/signIn`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: user, password }),
			signal: AbortSignal.timeout(10000)
		});
		if (res.status === 401 || res.status === 403) throw new AuthError('Gateway login rejected (check GG_USER/GG_PASSWORD)');
		if (res.status === 404) return null; // security feature disabled on the gateway
		if (!res.ok) throw new Error(`signIn: HTTP ${res.status}`);
		const body = await res.json().catch(() => ({}));
		const token = body.access_token ?? body.accessToken ?? body.token;
		if (!token) throw new Error('signIn: Antwort ohne access_token');
		return token;
	}

	async #ensureLoggerEnabled(token) {
		const url = `${this.config.gatewayUrl}/rest/wslogger`;
		const headers = { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) };
		const res = await this.fetch(url, { headers, signal: AbortSignal.timeout(10000) });
		if (!res.ok) throw new Error(`GET /rest/wslogger: HTTP ${res.status}`);
		const cur = await res.json().catch(() => ({}));
		if (cur.wsLoggerEnabled === true) return;
		const post = await this.fetch(url, {
			method: 'POST',
			headers,
			body: JSON.stringify({ wsLoggerEnabled: true }),
			signal: AbortSignal.timeout(10000)
		});
		if (!post.ok) throw new Error(`POST /rest/wslogger: HTTP ${post.status}`);
		console.log('[collector] WebSocket logger enabled on the gateway');
	}

	/** Resolves with true if the socket was opened at least once, when it closes. */
	#connect(kind, token) {
		return new Promise((resolve, reject) => {
			const path = kind === 'logger' ? '/ws/logger' : '/ws/events';
			const url = this.config.wsUrl + path + (token ? `?access_token=${encodeURIComponent(token)}` : '');
			let opened = false;
			let ws;
			try {
				ws = new this.WS(url);
			} catch (e) {
				return reject(e);
			}
			ws.binaryType = 'arraybuffer';
			this.sockets.add(ws);
			ws.addEventListener('open', () => {
				opened = true;
				this.#set(kind, 'connected');
				if (kind === 'events') {
					for (const name of this.config.events) {
						ws.send(this.config.subscribeFormat.replaceAll('%s', name));
					}
				}
			});
			ws.addEventListener('message', (ev) => {
				try {
					if (kind === 'logger') this.#onLogger(ev.data);
					else this.#onEvent(ev.data);
				} catch (e) {
					console.error(`[collector:${kind}] Message could not be processed:`, e.message);
				}
			});
			ws.addEventListener('error', () => {
				if (!opened) this.status[kind].error = 'Connection failed';
			});
			ws.addEventListener('close', (ev) => {
				this.sockets.delete(ws);
				if (!opened) {
					reject(new Error(`WebSocket ${path} could not be established${ev?.code ? ` (code ${ev.code})` : ''}`));
				} else resolve(true);
			});
		});
	}

	#onLogger(data) {
		if (typeof data === 'string') {
			const msg = JSON.parse(data);
			const id = msg.clientId ?? msg.id;
			if (id) this.status.logger.clientId = id;
			return;
		}
		const frame = parseFrame(new Uint8Array(data));
		if (!frame) {
			this.status.badFrames++;
			return;
		}
		const rec = {
			t: Date.now(),
			ts: frame.ts,
			len: frame.len,
			hex: toHex(frame.data),
			rssi: frame.rssi,
			lqi: frame.lqi,
			crc: frame.crc
		};
		if (frame.lenMismatch) {
			rec.lm = 1;
			this.status.lenMismatch++;
		}
		if (this.config.storeRaw) rec.raw = toHex(new Uint8Array(data));
		this.status.packets++;
		this.status.lastPacketAt = rec.t;
		this.store.appendPacket(rec);
		this.emit('packet', rec);
	}

	#onEvent(data) {
		if (typeof data !== 'string') return;
		const msg = JSON.parse(data);
		if (!msg || typeof msg.event !== 'string') return;
		const rec = { t: Date.now(), event: msg.event, data: msg.data ?? null };
		this.status.events_++;
		this.store.appendEvent(rec);
		this.emit('event', rec);
	}
}
