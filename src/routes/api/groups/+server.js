import { error, json } from '@sveltejs/kit';
import { getApp } from '$lib/server/app.js';
import { isDay } from '$lib/server/store.js';
import { viewGroup } from '$lib/server/live.js';
import { matchesQuery } from '$lib/protocol.js';

/**
 * GET /api/groups?day=YYYY-MM-DD&type=&q=&other=0&offset=0&limit=200 (newest first)
 * Non-Genius packets are left out unless other=1; `hidden` counts what was left out.
 */
export async function GET({ url }) {
	const { store, config } = await getApp();
	const day = url.searchParams.get('day') ?? '';
	if (!isDay(day)) throw error(400, 'day=YYYY-MM-DD required');
	const type = url.searchParams.get('type') ?? '';
	const q = url.searchParams.get('q') ?? '';
	const other = url.searchParams.get('other') === '1';
	const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
	const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));

	await store.flush();
	const { groups, packets } = await store.groupsForDay(day, config.gapMs);
	const matching = groups
		.map(viewGroup)
		.filter((g) => (!type || g.s.typeId === type) && matchesQuery(g.s, q));
	const views = matching.filter((g) => other || !g.s.nonGenius).reverse();
	return json({
		day,
		packets,
		hidden: matching.length - views.length,
		total: views.length,
		offset,
		groups: views.slice(offset, offset + limit)
	});
}
