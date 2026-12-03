// Decoder for the Genius Gateway logger stream (cc1101_packet_t) and the
// Hekatron Genius Plus X over-the-air frames. Pure JS, usable in Node and browser.
//
// cc1101_packet_t (80 bytes, little endian, ESP32):
//   0..7   uint64  timestamp (us since gateway boot)
//   8..71  uint8[64] RX FIFO: [8]=length byte N, [9..8+N]=payload,
//                    [9+N]=RSSI (raw), [10+N]=LQI (bit7 = CRC ok)
//   72..75 pointer (ignore)
//   76..79 uint32  payload length (== N)

export const FRAME_SIZE = 80;
export const GATEWAY_SN = 0xfffffffe;
export const LINE_BROADCAST = 0xffffffff;
const RSSI_OFFSET_DB = 74;
const FIFO_MAX_PAYLOAD = 61; // 64 - length byte - 2 status bytes... capped below by frame size

/** CC1101 datasheet 17.3, same as cc1101_rssi_dbm() in the gateway firmware. */
export function rssiDbm(raw) {
	const signed = raw >= 128 ? raw - 256 : raw;
	return Math.max(-128, Math.min(127, Math.trunc(signed / 2) - RSSI_OFFSET_DB));
}

export function toHex(bytes) {
	let s = '';
	for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
	return s;
}

export function fromHex(hex) {
	const out = new Uint8Array(hex.length >> 1);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
	return out;
}

/**
 * Parse one binary logger message.
 * @param {Uint8Array} buf
 * @returns {null | {ts:number,len:number,data:Uint8Array,rssi:number,rssiRaw:number,lqi:number,crc:boolean,lenMismatch:boolean}}
 */
export function parseFrame(buf) {
	if (!buf || buf.length < 11) return null;
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const ts = Number(dv.getBigUint64(0, true));
	const lenByte = buf[8];
	const lenField = buf.length >= FRAME_SIZE ? dv.getUint32(76, true) : -1;
	let lenMismatch = buf.length !== FRAME_SIZE || lenField !== lenByte;

	// payload + 2 status bytes must fit into the FIFO area
	const maxLen = Math.min(FIFO_MAX_PAYLOAD, buf.length - 11);
	let len = lenByte;
	if (len > maxLen) {
		len = maxLen;
		lenMismatch = true;
	}
	const data = buf.slice(9, 9 + len);
	const rssiRaw = buf[9 + len] ?? 0;
	const lqiByte = buf[10 + len] ?? 0;
	return {
		ts,
		len,
		data,
		rssiRaw,
		rssi: rssiDbm(rssiRaw),
		lqi: lqiByte & 0x7f,
		crc: (lqiByte & 0x80) !== 0,
		lenMismatch
	};
}

// ---------------------------------------------------------------- classification

/** type byte at offset 27 + length -> packet type (see docs/reverse-engineering/protocol-analysis.md) */
export const PACKET_TYPES = {
	commissioning: { name: 'Commissioning', cls: 't-comm' },
	'probe-req': { name: 'CommissioningProbe Request', cls: 't-probe-req' },
	'probe-resp': { name: 'CommissioningProbe Response', cls: 't-probe-resp' },
	'linetest-start': { name: 'Line test start', cls: 't-lt-start' },
	'linetest-stop': { name: 'Line test stop', cls: 't-lt-stop' },
	'alarm-start': { name: 'Alarm Start', cls: 't-alarm-start' },
	'alarm-stop': { name: 'Alarm Stop', cls: 't-alarm-stop' },
	'alarm-unknown': { name: 'Status change (empty)', cls: 't-unknown' },
	'cfg-probe': { name: 'ConfigCheckProbe (0x05)', cls: 't-cfg-req' },
	'cfg-req': { name: 'ConfigCheckProbe Request', cls: 't-cfg-req' },
	'cfg-resp': { name: 'ConfigCheckProbe Response', cls: 't-cfg-resp' },
	// Status change telegrams (family 0x00, 36 B) with other flags than the alarm, see docs/genius-telegramme.md:
	'fault-radio': { name: 'Radio network fault', cls: 't-fault' },
	'fault-ack': { name: 'Fault acknowledged', cls: 't-fault-ack' },
	'batt-low': { name: 'Battery low', cls: 't-fault' },
	'batt-ok': { name: 'Battery low cleared', cls: 't-alarm-stop' },
	status: { name: 'Status change', cls: 't-new' },
	// Family 0x33: radio link supervision (daily series per module, fault report)
	'sup-beat': { name: 'Radio link series (0x33/00)', cls: 't-sup' },
	'sup-33-1': { name: 'Radio link roll call (0x33/01)', cls: 't-new' },
	'sup-missing': { name: 'Radio link: module missing (0x33/02)', cls: 't-sup-miss' },
	'sup-present': { name: 'Radio link: module present (0x33/03)', cls: 't-sup' },
	'x11-0': { name: '0x11/00 (unclear)', cls: 't-new' },
	'x11-1': { name: '0x11/01 (unclear)', cls: 't-new' },
	'x22-0': { name: '0x22/00 (unclear)', cls: 't-new' },
	// Second, non-Genius protocol heard on the same frequency (reverse-engineered from captures,
	// NOT documented; probably a meter radio system - the vendor is unconfirmed).
	// Layout: [type][counter][src 4B][dst 4B][payload, 16/32/48 B, looks encrypted]
	'rf-query': { name: 'RF query (hub → device)', cls: 't-rf-query', other: true },
	'rf-reply': { name: 'RF reply (device → hub)', cls: 't-rf-reply', other: true },
	'rf-beacon': { name: 'RF beacon (hub)', cls: 't-rf-beacon', other: true },
	unknown: { name: 'Unknown', cls: 't-unknown' }
};

/**
 * Meaning and confidence per type (hoch = documented or clearly confirmed, mittel = observed repeatedly,
 * plausible but not proven, niedrig = rarely seen, function guessed). Details: docs/genius-telegramme.md.
 */
export const PACKET_INFO = {
	commissioning: { conf: 'high', text: 'Commission a line (documented). Bytes 32–34 = time of the detector (free-running own clock), bytes 35–36 are not constant, the documentation says 0.' },
	'probe-req': { conf: 'high', text: 'During commissioning: "who is within direct range?" (family 0x66). Not forwarded.' },
	'probe-resp': { conf: 'high', text: 'Reply to the probe request; the payload contains the SN of the requester.' },
	'linetest-start': { conf: 'high', text: 'Start line test (documented, not seen in the captures).' },
	'linetest-stop': { conf: 'high', text: 'Stop line test (documented, not seen in the captures).' },
	'alarm-start': { conf: 'high', text: 'Smoke detected, start alarm (documented). Forwarded.' },
	'alarm-stop': { conf: 'high', text: 'Stop the alarm or mute it with the button (documented).' },
	'alarm-unknown': { conf: 'low', text: 'Status change telegram with neither a set nor a cleared flag.' },
	'batt-low': { conf: 'medium', text: 'Battery low flag (0x04) set. Observed once; the acoustic readout showed an empty radio module battery. The telegram does not say which battery.' },
	'batt-ok': { conf: 'medium', text: 'Battery low flag (0x04) cleared. Observed once, after the user handled the fault at the detector.' },
	status: { conf: 'low', text: 'Status change with other flags, see the field table.' },
	'cfg-probe': { conf: 'low', text: 'Assumed from the documentation, never observed.' },
	'cfg-req': { conf: 'high', text: 'Signal probe / line termination test: request to all modules within direct range (documented). Not forwarded.' },
	'cfg-resp': { conf: 'high', text: 'Reply to the ConfigCheckProbe (documented): every module answers once with its own SN and line.' },
	'fault-radio': { conf: 'high', text: 'Radio network fault: at the same time Genius Control showed "Störung der Funkvernetzung" for the sender. The missing module is only named in telegram 0x33/02.' },
	'fault-ack': { conf: 'high', text: 'Fault muted at the detector with the button (Genius Control: "quittiert"). Detector SN identical to the fault.' },
	'sup-beat': { conf: 'medium', text: 'Daily series per module at the same time of day, probably the heartbeat of the radio link supervision (documentation: "periodic link-supervision heartbeats"). Not forwarded, no reply.' },
	'sup-33-1': { conf: 'low', text: 'Probably the roll call of a supervision round: afterwards all modules of the line send their series again. Comes after 0x11 and 0x22.' },
	'sup-present': { conf: 'medium', text: 'A module answers a "module missing" report: the payload names the SN of the module it hears. Seen once (6 modules, 03.12.2026), 1 s after the report, from a module other than the reporter.' },
	'sup-missing': { conf: 'medium', text: 'Radio link disturbed: the payload names the SN of the missing radio module. Seen when a module failed, last time shortly before the fault.' },
	'x11-0': { conf: 'low', text: 'Unclear; long burst with payload b608, seen after commissioning and when a module failed; forwarded.' },
	'x11-1': { conf: 'low', text: 'Unclear; seen once, 2 s before the fault.' },
	'x22-0': { conf: 'low', text: 'Unclear; follows a 0x11 after about 92 s, 5 bytes of changing payload (clock + day counter); forwarded.' },
	'rf-query': { conf: 'medium', text: 'Second radio protocol, not Genius.' },
	'rf-reply': { conf: 'medium', text: 'Second radio protocol, not Genius.' },
	'rf-beacon': { conf: 'medium', text: 'Second radio protocol, not Genius.' },
	unknown: { conf: 'low', text: '' }
};

export const RF_TYPE = { query: 0x0e, reply: 0x0c, beacon: 0x14 };
const RF_HEADER = 10;

/** Frames of the second protocol: type byte 0x0e/0x0c/0x14 (Genius frames always start with 0x02). */
export function isRf(data) {
	return data.length >= RF_HEADER && (data[0] === RF_TYPE.query || data[0] === RF_TYPE.reply || data[0] === RF_TYPE.beacon);
}

function classifyRf(data) {
	if (data[0] === RF_TYPE.beacon) return 'rf-beacon';
	return data[0] === RF_TYPE.query ? 'rf-query' : 'rf-reply';
}

/** Genius frames always start with 0x02; everything else heard on the frequency is "not Genius". */
export const isGenius = (data) => data.length > 0 && data[0] === 0x02;
export const isGeniusHex = (hex) => hex.startsWith('02');

/**
 * Status change telegrams carry two little-endian 16-bit masks: the flags that became set (bytes 28-29) and
 * those that were cleared (bytes 30-31). Bit names as used by the Genius Gateway (GeniusDeviceStatus.h);
 * observed here: 0x04 (radio module battery empty), 0x08, 0x10. 0x01 is the documented alarm.
 */
export const STATUS_FLAG = { alarm: 0x01, deviceFault: 0x02, batteryLow: 0x04, radioFault: 0x08, muted: 0x10, dismounted: 0x20 };
const FLAG_NAMES = {
	0x01: 'alarm',
	0x02: 'device fault',
	0x04: 'battery low',
	0x08: 'radio link fault',
	0x10: 'fault muted',
	0x20: 'dismounted'
};

export const statusMasks = (data) => ({ set: data[28] | (data[29] << 8), cleared: data[30] | (data[31] << 8) });

export function describeFlags(mask) {
	if (!mask) return 'none (0000)';
	const names = [];
	for (let bit = 1; bit <= 0x8000; bit <<= 1) {
		if (mask & bit) names.push(FLAG_NAMES[bit] ?? `unknown 0x${bit.toString(16).padStart(4, '0')}`);
	}
	return `${names.join(', ')} (0x${mask.toString(16).padStart(4, '0')})`;
}

function classifyStatus(data) {
	const { set, cleared } = statusMasks(data);
	const F = STATUS_FLAG;
	if (set & F.alarm) return 'alarm-start';
	if (cleared & F.alarm) return 'alarm-stop';
	if (set & F.radioFault) return 'fault-radio';
	if (set & F.muted) return 'fault-ack';
	if (set & F.batteryLow) return 'batt-low';
	if (cleared & F.batteryLow) return 'batt-ok';
	return set || cleared ? 'status' : 'alarm-unknown';
}

export function classify(data) {
	if (isRf(data)) {
		const id = classifyRf(data);
		return { id, ...PACKET_TYPES[id] };
	}
	const len = data.length;
	const t = len > 27 ? data[27] : -1;
	const fam = len > 26 ? data[26] : -1;
	let id = 'unknown';
	if (t === 0x03 && len === 37) id = 'commissioning';
	else if (t === 0x00 && len === 28) id = fam === 0x33 ? 'sup-beat' : 'probe-req';
	else if (t === 0x01 && len === 32) id = 'probe-resp';
	else if (t === 0x01 && len === 28 && fam === 0x33) id = 'sup-33-1';
	else if (t === 0x02 && len === 32 && fam === 0x33) id = 'sup-missing';
	else if (t === 0x03 && len === 32 && fam === 0x33) id = 'sup-present';
	else if (t === 0x00 && len === 30 && fam === 0x11) id = 'x11-0';
	else if (t === 0x01 && len === 28 && fam === 0x11) id = 'x11-1';
	else if (t === 0x00 && len === 33 && fam === 0x22) id = 'x22-0';
	else if (t === 0x04 && len === 29) {
		if (data[28] === 0x06) id = 'linetest-start';
		else if (data[28] === 0x00) id = 'linetest-stop';
	} else if (t === 0x00 && len === 36) id = classifyStatus(data);
	else if (t === 0x05 && len === 29) id = 'cfg-probe';
	else if (t === 0x06 && len === 28) id = 'cfg-req';
	else if (t === 0x08 && len === 36) id = 'cfg-resp';
	return { id, ...PACKET_TYPES[id] };
}

// ---------------------------------------------------------------- field layout

const be32 = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
const le32 = (d, o) => ((d[o + 3] << 24) | (d[o + 2] << 16) | (d[o + 1] << 8) | d[o]) >>> 0;
const hex2 = (n) => n.toString(16).padStart(2, '0');
const hex8 = (n) => n.toString(16).padStart(8, '0').toUpperCase();

export function formatSn(n) {
	if (n === GATEWAY_SN) return `Gateway (${hex8(n)})`;
	return `${n} (${hex8(n)})`;
}

export function formatLine(n) {
	if (n === 0) return 'not set (00000000)';
	if (n === LINE_BROADCAST) return 'Broadcast (FFFFFFFF)';
	return `${n} (${hex8(n)})`;
}

/**
 * Describe every byte of a frame as contiguous fields for hex colouring/tables.
 * kind drives the colour: rem-tx | sn | line | hops | seq | flags | type | value | const
 */
export function fields(data) {
	if (isRf(data)) return rfFields(data);
	const out = [];
	const len = data.length;
	const add = (start, n, name, kind, text) => {
		if (start >= len) return;
		const l = Math.min(n, len - start);
		out.push({ start, len: l, name, kind, text: l === n ? text : '(truncated)' });
	};
	const hexOf = (s, n) => toHex(data.subarray(s, Math.min(s + n, len)));

	if (len < 28) {
		for (let i = 0; i < len; i++) add(i, 1, `Byte ${i}`, 'const', hexOf(i, 1));
		return out;
	}

	add(0, 1, 'unknown', 'const', hexOf(0, 1));
	add(1, 2, 'Rem-TX', 'rem-tx', `${data[1] | (data[2] << 8)} (LE)`);
	add(3, 1, 'Address mode', 'const', data[3] === 0xff ? 'Wildcard (FF)' : hexOf(3, 1));
	add(4, 5, 'constant', 'const', hexOf(4, 5));
	add(9, 4, 'Org SN', 'sn', formatSn(be32(data, 9)));
	add(13, 1, 'constant', 'const', hexOf(13, 1));
	add(14, 4, 'Fwd SN', 'sn', formatSn(be32(data, 14)));
	add(18, 4, 'Line ID', 'line', formatLine(be32(data, 18)));
	add(22, 1, 'Hops', 'hops', `${15 - data[22]} forward(s) (value ${data[22]})`);
	add(23, 1, 'Sequence', 'seq', String(data[23]));
	add(24, 1, 'Flags', 'flags', '0x' + hexOf(24, 1));
	add(25, 1, 'constant', 'const', hexOf(25, 1));
	add(26, 1, 'Family', 'family', '0x' + hexOf(26, 1));
	add(27, 1, 'Type', 'type', '0x' + hexOf(27, 1));

	const type = classify(data).id;
	let pos = 28;
	switch (type) {
		case 'commissioning':
			add(28, 4, 'New line ID', 'line', formatLine(be32(data, 28)));
			add(32, 1, 'Hour', 'value', String(data[32]));
			add(33, 1, 'Minute', 'value', String(data[33]));
			add(34, 1, 'Second', 'value', String(data[34]));
			add(35, 2, 'unknown (documented: 0)', 'value', '0x' + hexOf(35, 2));
			pos = 37;
			break;
		case 'probe-resp':
			add(28, 4, 'Requester SN', 'sn', formatSn(be32(data, 28)));
			pos = 32;
			break;
		case 'sup-missing':
			add(28, 4, 'Missing module (SN)', 'sn', formatSn(be32(data, 28)));
			pos = 32;
			break;
		case 'sup-present':
			add(28, 4, 'Present module (SN)', 'sn', formatSn(be32(data, 28)));
			pos = 32;
			break;
		case 'x11-0':
			add(28, 2, 'Payload (unclear)', 'value', '0x' + hexOf(28, 2));
			pos = 30;
			break;
		case 'x22-0':
			add(28, 5, 'Payload (unclear)', 'value', '0x' + hexOf(28, 5));
			pos = 33;
			break;
		case 'linetest-start':
		case 'linetest-stop':
			add(28, 1, 'Start/Stop', 'value', data[28] === 6 ? 'Start (06)' : 'Stop (00)');
			pos = 29;
			break;
		case 'alarm-start':
		case 'alarm-stop':
		case 'alarm-unknown':
		case 'fault-radio':
		case 'fault-ack':
		case 'batt-low':
		case 'batt-ok':
		case 'status': {
			const { set, cleared } = statusMasks(data);
			add(28, 2, 'Status flags set', 'value', describeFlags(set));
			add(30, 2, 'Status flags cleared', 'value', describeFlags(cleared));
			add(32, 4, 'Detector SN (smoke detector)', 'sn', formatSn(le32(data, 32)) + ' (LE)');
			pos = 36;
			break;
		}
		case 'cfg-resp': {
			add(28, 1, 'constant', 'const', hexOf(28, 1));
			add(29, 1, 'Status', 'value', '0x' + hexOf(29, 1));
			const gl = data[30];
			add(30, 1, 'Group/line', 'value', `${String.fromCharCode(0x41 + (gl >> 4))}.${gl & 0x0f}`);
			add(31, 1, 'constant', 'const', hexOf(31, 1));
			add(32, 1, 'constant', 'const', hexOf(32, 1));
			add(33, 2, 'constant', 'const', hexOf(33, 2));
			add(35, 1, 'Checksum byte?', 'value', hexOf(35, 1));
			pos = 36;
			break;
		}
		default:
			break;
	}
	for (let i = pos; i < len; i++) add(i, 1, `Byte ${i}`, 'const', hexOf(i, 1));
	return out;
}

/** Field layout of the second (non-Genius) protocol. */
function rfFields(data) {
	const out = [];
	const len = data.length;
	const add = (start, n, name, kind, text) => {
		if (start >= len) return;
		out.push({ start, len: Math.min(n, len - start), name, kind, text });
	};
	const type = data[0];
	const src = be32(data, 2);
	const dst = be32(data, 6);
	const typeText =
		type === RF_TYPE.query ? '0E · Query from the hub' : type === RF_TYPE.reply ? '0C · Reply from the device' : '14 · Beacon';
	add(0, 1, 'Type', 'type', typeText);
	add(1, 1, 'Counter', 'seq', `${data[1]} (0x${toHex(data.subarray(1, 2))}, jumps apparently at random)`);
	add(2, 4, 'Sender', 'sn', `${hex8(src)}${src === 0xffffffff ? ' (Broadcast)' : ''}`);
	add(6, 4, 'Recipient', 'line', `${hex8(dst)}${dst === 0xffffffff ? ' (Broadcast)' : ''}`);
	if (type === RF_TYPE.beacon) {
		add(10, 1, 'Beacon-Flag', 'value', '0x' + toHex(data.subarray(10, 11)));
		for (let i = 11; i < len; i++) add(i, 1, `Byte ${i}`, 'const', toHex(data.subarray(i, i + 1)));
		return out;
	}
	const blocks = Math.ceil((len - RF_HEADER) / 16);
	for (let b = 0; b < blocks; b++) {
		const start = RF_HEADER + b * 16;
		add(start, 16, `Payload block ${b + 1}`, 'payload', 'encrypted/unreadable (16 bytes)');
	}
	return out;
}

/** Compact summary used by lists and filters. */
export function summarize(data) {
	const type = classify(data);
	const s = { typeId: type.id, typeName: type.name, cls: type.cls, len: data.length };
	if (!isGenius(data)) s.nonGenius = true;
	if (isRf(data)) {
		s.rf = true;
		s.src = be32(data, 2);
		s.dst = be32(data, 6);
		// the hub is the source of queries/beacons and the destination of replies
		s.hub = data[0] === RF_TYPE.reply ? s.dst : s.src;
		s.device = data[0] === RF_TYPE.query ? s.dst : data[0] === RF_TYPE.reply ? s.src : undefined;
		s.counter = data[1];
		s.payloadLen = Math.max(0, data.length - RF_HEADER);
		return s;
	}
	if (data.length >= 24) {
		s.org = be32(data, 9);
		s.fwd = be32(data, 14);
		s.line = be32(data, 18);
		s.hops = 15 - data[22];
		s.seq = data[23];
	}
	if (data.length === 36 && data[26] === 0x00 && data[27] === 0x00) s.detector = le32(data, 32);
	if (type.id === 'commissioning') s.newLine = be32(data, 28);
	if (type.id === 'probe-resp') s.req = be32(data, 28);
	if (type.id === 'sup-missing') s.missing = be32(data, 28);
	if (type.id === 'sup-present') s.present = be32(data, 28);
	if (data.length > 27) s.msg = `${hex2(data[26])}/${hex2(data[27])}`;
	return s;
}

const hexIsRf = (hex) => /^(0e|0c|14)/i.test(hex) && hex.length >= RF_HEADER * 2;

/**
 * Key identifying "the same packet": Genius ignores the Rem-TX countdown (bytes 1-2),
 * the other protocol only its counter (byte 1).
 */
export function groupKey(hex) {
	if (hexIsRf(hex)) return hex.slice(0, 2) + hex.slice(4);
	return hex.length > 6 ? hex.slice(0, 2) + hex.slice(6) : hex;
}

export function remTxFromHex(hex) {
	if (hex.length < 6 || hexIsRf(hex)) return null;
	return parseInt(hex.slice(4, 6) + hex.slice(2, 4), 16);
}

/** Does the free-text query match this summary? Numbers match as decimal or hex. */
export function matchesQuery(s, q) {
	q = q.trim().toLowerCase();
	if (!q) return true;
	const nums = [s.org, s.fwd, s.line, s.detector, s.newLine, s.req, s.missing, s.present, s.src, s.dst].filter((n) => n !== undefined);
	for (const n of nums) {
		if (String(n) === q || hex8(n).toLowerCase().includes(q.replace(/^0x/, ''))) return true;
	}
	if (s.msg && q.replace(/0x/g, '') === s.msg) return true; // e.g. "33/02" or "0x33/0x02"
	return s.typeName.toLowerCase().includes(q);
}
