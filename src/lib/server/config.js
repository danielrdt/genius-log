const bool = (v, def) => {
	if (v === undefined || v === '') return def;
	return /^(1|true|yes|on)$/i.test(String(v).trim());
};

/** Read configuration from environment variables. Never throws; problems are listed in `errors`. */
export function loadConfig(env = process.env) {
	const errors = [];
	let base = (env.GATEWAY_URL ?? '').trim();
	if (!base) errors.push('GATEWAY_URL is not set');
	else {
		if (!/^https?:\/\//i.test(base)) base = 'http://' + base;
		base = base.replace(/\/+$/, '');
	}
	const user = env.GG_USER ?? '';
	const password = env.GG_PASSWORD ?? '';
	if (base && !user) errors.push('GG_USER is not set (a gateway with security enabled needs an admin)');

	const events = (env.GG_EVENTS ??
		'alarm,alarm-state-change,genius-device-added-from-packet,new-alarm-line,alarm-line-action-finished,notification')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);

	return {
		errors,
		gatewayUrl: base,
		wsUrl: base.replace(/^http/i, 'ws'),
		user,
		password,
		enableLogger: bool(env.GG_ENABLE_LOGGER, true),
		logEvents: bool(env.GG_LOG_EVENTS, true),
		events,
		subscribeFormat: env.GG_EVENTS_SUBSCRIBE_FORMAT || '{"event":"subscribe","data":{"id":"%s"}}',
		storeRaw: bool(env.GG_STORE_RAW, false),
		gapMs: Number(env.GROUP_GAP_MS) > 0 ? Number(env.GROUP_GAP_MS) : 3000,
		uiUser: env.UI_USER ?? '',
		uiPassword: env.UI_PASSWORD ?? '',
		dataDir: env.DATA_DIR || './data',
		backoffMinMs: 1000,
		backoffMaxMs: 30000
	};
}
