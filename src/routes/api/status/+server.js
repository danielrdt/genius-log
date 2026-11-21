import { json } from '@sveltejs/kit';
import { getApp } from '$lib/server/app.js';
import { dayOf } from '$lib/server/store.js';

export async function GET() {
	const { collector, store, config } = await getApp();
	const days = store.listDays();
	return json({
		gateway: config.gatewayUrl,
		today: dayOf(Date.now()),
		now: Date.now(),
		uptimeS: Math.round(process.uptime()),
		collector: collector.status,
		store: store.status(),
		days: days.length,
		bytes: days.reduce((a, d) => a + d.packetsBytes + d.eventsBytes, 0)
	});
}
