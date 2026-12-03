<script>
	import { formatSn, formatLine } from '$lib/protocol.js';

	let { groups, selectedId = null, onselect } = $props();

	const time = (ms) =>
		new Date(ms).toLocaleTimeString('de-DE', { hour12: false }) + '.' + String(ms % 1000).padStart(3, '0');
	const date = (ms) => new Date(ms).toLocaleDateString('de-DE');
	const sn = (n) => (n === undefined ? '' : n.toString(16).padStart(8, '0').toUpperCase());
	const dur = (g) => {
		const s = (g.lastT - g.firstT) / 1000;
		return s < 0.05 ? '' : s.toFixed(1) + ' s';
	};
</script>

<div class="wrap">
	<table>
		<thead>
			<tr>
				<th>Time</th><th>Type</th><th title="Raw bytes 26/27: message family / message type">Fam/Type</th><th>Count</th><th>Duration</th><th title="Genius: Org SN · RF: sender">Org SN / sender</th><th title="Genius: Fwd SN · RF: recipient">Fwd SN / recipient</th>
				<th>Line ID</th><th>Hops</th><th>RSSI</th><th>Bytes</th>
			</tr>
		</thead>
		<tbody>
			{#each groups as g (g.id)}
				<tr class:sel={g.id === selectedId} class:open={g.open} onclick={() => onselect(g)}>
					<td class="mono" title={date(g.firstT)}>{time(g.firstT)}</td>
					<td><span class="chip {g.s.cls}">{g.s.typeName}</span></td>
					<td class="mono">{g.s.msg ?? ''}</td>
					<td class="mono r">{g.count}×</td>
					<td class="mono r">{dur(g)}</td>
					{#if g.s.rf}
						<td class="mono" title="Sender">{sn(g.s.src)}</td>
						<td class="mono" title="Recipient">{sn(g.s.dst)}</td>
					{:else}
						<td class="mono" title={g.s.org !== undefined ? formatSn(g.s.org) : ''}>{sn(g.s.org)}</td>
						<td class="mono" title={g.s.fwd !== undefined ? formatSn(g.s.fwd) : ''}>{g.s.fwd !== g.s.org ? sn(g.s.fwd) : ''}</td>
					{/if}
					<td class="mono" title={g.s.line !== undefined ? formatLine(g.s.line) : ''}>{sn(g.s.line)}</td>
					<td class="mono r">{g.s.hops ?? ''}</td>
					<td class="mono r">{g.rssiAvg ?? ''}</td>
					<td class="mono r">{g.s.len}</td>
				</tr>
			{:else}
				<tr><td colspan="11" class="muted empty">No packets.</td></tr>
			{/each}
		</tbody>
	</table>
</div>

<style>
	.wrap { overflow-x: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
	table { width: 100%; border-collapse: collapse; white-space: nowrap; }
	th { text-align: left; font-weight: 600; color: var(--muted); padding: 6px 10px; position: sticky; top: 0; background: var(--panel); border-bottom: 1px solid var(--line); }
	td { padding: 4px 10px; border-bottom: 1px solid var(--line); }
	tbody tr { cursor: pointer; }
	tbody tr:hover { background: color-mix(in srgb, var(--accent) 8%, transparent); }
	tr.sel { background: color-mix(in srgb, var(--accent) 18%, transparent); }
	tr.open td:first-child { box-shadow: inset 3px 0 0 #2fb35a; }
	.r { text-align: right; }
	.empty { text-align: center; padding: 24px; }
</style>
