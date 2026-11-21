import { json } from '@sveltejs/kit';
import { getApp } from '$lib/server/app.js';

export async function GET() {
	const { store } = await getApp();
	await store.flush();
	return json(store.listDays());
}
