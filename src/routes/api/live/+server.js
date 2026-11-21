import { getApp } from '$lib/server/app.js';

/** Server-sent events: `snapshot` once, then `update` (changed groups) and `status`. */
export async function GET({ request }) {
	const { live, collector } = await getApp();
	const enc = new TextEncoder();
	let cleanup = () => {};

	const stream = new ReadableStream({
		start(controller) {
			const send = (event, data) => {
				try {
					controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
				} catch {
					cleanup();
				}
			};
			const onUpdate = (groups) => send('update', groups);
			live.on('update', onUpdate);
			const status = () => send('status', collector.status);
			const statusTimer = setInterval(status, 5000);
			const ping = setInterval(() => {
				try {
					controller.enqueue(enc.encode(': ping\n\n'));
				} catch {
					cleanup();
				}
			}, 15000);
			cleanup = () => {
				live.off('update', onUpdate);
				clearInterval(statusTimer);
				clearInterval(ping);
				try {
					controller.close();
				} catch {
					/* already closed */
				}
			};
			request.signal.addEventListener('abort', () => cleanup(), { once: true });
			send('snapshot', live.snapshot());
			status();
		},
		cancel() {
			cleanup();
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no'
		}
	});
}
