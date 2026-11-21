import fs from 'node:fs';
import { Readable } from 'node:stream';
import { error } from '@sveltejs/kit';
import { getApp } from '$lib/server/app.js';
import { isDay } from '$lib/server/store.js';

/** GET /api/download?kind=packets|events&day=YYYY-MM-DD -> the raw JSONL file */
export async function GET({ url }) {
	const { store } = await getApp();
	const kind = url.searchParams.get('kind') ?? 'packets';
	const day = url.searchParams.get('day') ?? '';
	if (!['packets', 'events'].includes(kind) || !isDay(day)) throw error(400, 'kind/day ungueltig');
	await store.flush();
	const file = store.file(kind, day);
	if (!fs.existsSync(file)) throw error(404, 'no file for this day');
	return new Response(Readable.toWeb(fs.createReadStream(file)), {
		headers: {
			'Content-Type': 'application/x-ndjson',
			'Content-Disposition': `attachment; filename="${kind}-${day}.jsonl"`,
			'Content-Length': String(fs.statSync(file).size)
		}
	});
}
