// Process-wide singletons (collector, store, live view). Routes call getApp().

import { loadConfig } from './config.js';
import { Store, dayOf } from './store.js';
import { Collector } from './collector.js';
import { Live } from './live.js';

const KEY = Symbol.for('genius-logger.app');

export async function createApp(config = loadConfig(), { start = true } = {}) {
	const store = new Store(config.dataDir);
	const live = new Live({ gapMs: config.gapMs });
	const collector = new Collector({ config, store });
	collector.on('packet', (rec) => live.add(rec));
	try {
		const { groups } = await store.groupsForDay(dayOf(Date.now()), config.gapMs);
		live.seed(groups);
	} catch (e) {
		console.error('[app] Live pre-fill failed:', e.message);
	}
	if (start) collector.start();
	return { config, store, live, collector };
}

export function setApp(app) {
	globalThis[KEY] = Promise.resolve(app);
}

/** Lazily creates and starts the app on first use. */
export function getApp() {
	return (globalThis[KEY] ??= createApp());
}
