import { timingSafeEqual } from 'node:crypto';
import { building } from '$app/environment';
import { getApp } from '$lib/server/app.js';

function safeEqual(a, b) {
	const ba = Buffer.from(a);
	const bb = Buffer.from(b);
	return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Starts the collector when the server boots (not during `vite build`). */
export async function init() {
	if (building || process.env.GL_DISABLE_COLLECTOR === '1') return;
	await getApp();
}

/** @type {import('@sveltejs/kit').Handle} */
export async function handle({ event, resolve }) {
	if (event.url.pathname === '/healthz') return resolve(event);

	const user = process.env.UI_USER ?? '';
	const pass = process.env.UI_PASSWORD ?? '';
	if (user && pass) {
		const h = event.request.headers.get('authorization') ?? '';
		let ok = false;
		if (h.startsWith('Basic ')) {
			const [u, ...rest] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
			ok = safeEqual(u ?? '', user) && safeEqual(rest.join(':'), pass);
		}
		if (!ok) {
			return new Response('Authentication required', {
				status: 401,
				headers: { 'WWW-Authenticate': 'Basic realm="Genius Logger", charset="UTF-8"' }
			});
		}
	}
	return resolve(event);
}
