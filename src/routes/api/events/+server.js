import { error, json } from '@sveltejs/kit';
import { getApp } from '$lib/server/app.js';
import { isDay } from '$lib/server/store.js';

/** GET /api/events?day=YYYY-MM-DD&limit=500 (newest first) */
export async function GET({ url }) {
	const { store } = await getApp();
	const day = url.searchParams.get('day') ?? '';
	if (!isDay(day)) throw error(400, 'day=YYYY-MM-DD required');
	const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit')) || 500));
	await store.flush();
	const events = (await store.eventsForDay(day)).reverse();
	return json({ day, total: events.length, events: events.slice(0, limit) });
}
