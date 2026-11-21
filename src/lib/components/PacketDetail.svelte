<script>
	import { fromHex, fields, summarize, PACKET_INFO } from '$lib/protocol.js';

	let { group } = $props();

	let bytes = $derived(fromHex(group.hex));
	let fl = $derived(fields(bytes));
	let s = $derived(summarize(bytes));
	let info = $derived(PACKET_INFO[s.typeId]);
	let hovered = $state(null);

	const full = (ms) => new Date(ms).toLocaleString('de-DE', { hour12: false }) + '.' + String(ms % 1000).padStart(3, '0');
	const h2 = (n) => n.toString(16).padStart(2, '0');
	const slice = (f) => Array.from(bytes.subarray(f.start, f.start + f.len));
</script>

<section>
	<h3>
		<span class="chip {s.cls}">{s.typeName}</span>
		<span class="muted">{s.len} bytes · received {group.count}×</span>
	</h3>

	<div class="hex mono">
		{#each fl as f, i (i)}
			<span
				class="f k-{f.kind}"
				class:hot={hovered === i}
				title="{f.name}: {f.text}"
				onmouseenter={() => (hovered = i)}
				onmouseleave={() => (hovered = null)}
				role="presentation"
			>
				{#each slice(f) as b}<b>{h2(b)}</b>{/each}
			</span>
		{/each}
	</div>

	<dl>
		{#if info?.text}
			<dt>Meaning</dt><dd>{info.text}</dd>
		{/if}
		{#if info}
			<dt>Confidence</dt><dd><span class="conf conf-{info.conf}">{info.conf}</span></dd>
		{/if}
		<dt>First packet</dt><dd>{full(group.firstT)}</dd>
		<dt>Last packet</dt><dd>{full(group.lastT)}</dd>
		{#if s.rf}
			<dt>Protokoll</dt>
			<dd>Not a Genius telegram. Second radio protocol (unknown/undocumented), payload probably encrypted.</dd>
			<dt>Hub / device</dt>
			<dd class="mono">{s.hub.toString(16).padStart(8, '0')} / {s.device !== undefined ? s.device.toString(16).padStart(8, '0') : '–'}</dd>
		{:else}
			<dt>Rem-TX</dt><dd class="mono">{group.remTxFirst} → {group.remTxLast}</dd>
		{/if}
		<dt>RSSI (min / ⌀ / max)</dt><dd class="mono">{group.rssiMin} / {group.rssiAvg} / {group.rssiMax} dBm</dd>
		{#if group.crcBad}<dt>CRC errors</dt><dd>{group.crcBad}</dd>{/if}
		<dt>Gateway time</dt><dd class="mono">{(group.firstTs / 1e6).toFixed(3)} s → {(group.lastTs / 1e6).toFixed(3)} s since boot</dd>
	</dl>

	<table>
		<thead><tr><th>Offset</th><th>Bytes</th><th>Feld</th><th>Wert</th></tr></thead>
		<tbody>
			{#each fl as f, i (i)}
				{#if f.kind !== 'const' || f.name === 'Familie'}
					<tr class:hot={hovered === i} onmouseenter={() => (hovered = i)} onmouseleave={() => (hovered = null)}>
						<td class="mono">{f.start}{f.len > 1 ? `–${f.start + f.len - 1}` : ''}</td>
						<td class="mono">{slice(f).map(h2).join(' ')}</td>
						<td><span class="swatch k-{f.kind}"></span>{f.name}</td>
						<td>{f.text}</td>
					</tr>
				{/if}
			{/each}
		</tbody>
	</table>
</section>

<style>
	section { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; }
	h3 { margin: 0 0 10px; font-size: 14px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
	.hex { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 12px; }
	.f { display: inline-flex; border-radius: 5px; padding: 1px 3px; outline: 1px solid transparent; }
	.f b { font-weight: 500; padding: 0 2px; }
	.f.hot, tr.hot { outline: 1px solid var(--accent); }
	dl { display: grid; grid-template-columns: max-content 1fr; gap: 3px 14px; margin: 0 0 12px; }
	dt { color: var(--muted); } dd { margin: 0; }
	.conf { padding: 0 8px; border-radius: 99px; font-size: 12px; color: #111; }
	.conf-high { background: #6fd18b; } .conf-medium { background: #f5b942; } .conf-low { background: #ff9a9a; }
	table { width: 100%; border-collapse: collapse; }
	th { text-align: left; color: var(--muted); font-weight: 600; padding: 4px 8px; border-bottom: 1px solid var(--line); }
	td { padding: 3px 8px; border-bottom: 1px solid var(--line); }
	.swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; border: 1px solid var(--line); }
</style>
