<script>
	import { onMount } from 'svelte';
	import { PACKET_TYPES, matchesQuery } from '$lib/protocol.js';
	import GroupTable from '$lib/components/GroupTable.svelte';
	import PacketDetail from '$lib/components/PacketDetail.svelte';

	const LIVE_MAX = 1000;
	const PAGE = 200;

	let tab = $state('live');
	let status = $state(null);
	let conn = $state('verbindet …'); // browser <-> logger service
	let type = $state('');
	let q = $state('');
	let paused = $state(false);
	let showOther = $state(false); // non-Genius packets (second radio protocol) are hidden by default

	// live
	let liveGroups = $state([]); // oldest first
	let buffered = []; // updates received while paused
	let selected = $state(null);

	// archive
	let days = $state([]);
	let day = $state('');
	let arch = $state({ groups: [], total: 0, packets: 0, hidden: 0 });
	let offset = $state(0);
	let loading = $state(false);

	// events
	let evs = $state({ events: [], total: 0 });

	let typeOptions = $derived(Object.entries(PACKET_TYPES).filter(([, t]) => showOther || !t.other));

	let liveMatching = $derived(liveGroups.filter((g) => (!type || g.s.typeId === type) && matchesQuery(g.s, q)));
	let liveView = $derived(liveMatching.filter((g) => showOther || !g.s.nonGenius).slice().reverse());
	let liveHidden = $derived(liveMatching.length - liveView.length);

	function toggleOther() {
		try {
			localStorage.setItem('showOther', showOther ? '1' : '0');
		} catch {
			/* storage unavailable: the choice just is not remembered */
		}
		if (!showOther && PACKET_TYPES[type]?.other) type = '';
		onFilter();
	}

	function applyUpdates(list) {
		for (const g of list) {
			const i = liveGroups.findIndex((x) => x.id === g.id);
			if (i >= 0) liveGroups[i] = g;
			else liveGroups.push(g);
		}
		if (liveGroups.length > LIVE_MAX) liveGroups.splice(0, liveGroups.length - LIVE_MAX);
		if (selected) {
			const cur = liveGroups.find((x) => x.id === selected.id);
			if (cur) selected = cur;
		}
	}

	function resume() {
		paused = false;
		applyUpdates(buffered.flat());
		buffered = [];
	}

	onMount(() => {
		try {
			showOther = localStorage.getItem('showOther') === '1';
		} catch {
			/* storage unavailable */
		}
		const es = new EventSource('/api/live');
		es.addEventListener('open', () => (conn = 'verbunden'));
		es.addEventListener('error', () => (conn = 'getrennt – versuche erneut …'));
		es.addEventListener('snapshot', (e) => (liveGroups = JSON.parse(e.data)));
		es.addEventListener('update', (e) => {
			const list = JSON.parse(e.data);
			if (paused) buffered.push(list);
			else applyUpdates(list);
		});
		es.addEventListener('status', (e) => (status = { ...(status ?? {}), collector: JSON.parse(e.data) }));
		loadStatus();
		const t = setInterval(loadStatus, 15000);
		return () => {
			es.close();
			clearInterval(t);
		};
	});

	async function loadStatus() {
		try {
			status = await (await fetch('/api/status')).json();
		} catch {
			/* shown via conn */
		}
	}

	async function loadDays() {
		days = await (await fetch('/api/days')).json();
		if (!day && days.length) day = days[0].day;
	}

	async function loadArchive() {
		if (!day) return;
		loading = true;
		const p = new URLSearchParams({ day, type, q, other: showOther ? '1' : '0', offset: String(offset), limit: String(PAGE) });
		arch = await (await fetch('/api/groups?' + p)).json();
		loading = false;
	}

	async function loadEvents() {
		if (!day) return;
		evs = await (await fetch(`/api/events?day=${day}`)).json();
	}

	async function openTab(t) {
		tab = t;
		selected = null;
		if (t !== 'live') {
			await loadDays();
			offset = 0;
			t === 'archive' ? await loadArchive() : await loadEvents();
		}
	}

	function onFilter() {
		if (tab === 'archive') {
			offset = 0;
			loadArchive();
		}
	}

	const state_ = (s) => (s?.state === 'connected' ? 'ok' : s?.state === 'disabled' ? 'off' : 'bad');
	const label = {
		connected: 'connected', connecting: 'connecting …', idle: 'idle', error: 'error',
		'auth-failed': 'login rejected', disconnected: 'disconnected', disabled: 'off'
	};
	const ago = (ms) => (ms ? new Date(ms).toLocaleString('de-DE', { hour12: false }) : '–');
	const kb = (b) => (b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' kB');
</script>

<header>
	<h1>Genius Logger</h1>
	<nav>
		{#each [['live', 'Live'], ['archive', 'Archive'], ['events', 'Events']] as [id, name]}
			<button class:active={tab === id} onclick={() => openTab(id)}>{name}</button>
		{/each}
	</nav>
	<div class="status">
		{#if status?.collector}
			<span title={status.collector.logger.error ?? ''}>
				<i class="dot {state_(status.collector.logger)}"></i>Logger {label[status.collector.logger.state] ?? status.collector.logger.state}
			</span>
			<span title={status.collector.events.error ?? ''}>
				<i class="dot {state_(status.collector.events)}"></i>Events {label[status.collector.events.state] ?? status.collector.events.state}
			</span>
			<span class="muted">{status.collector.packets} packets since start · last {ago(status.collector.lastPacketAt)}</span>
			{#if status.collector.lenMismatch}<span class="warn" title="Length byte differs from the length field">lenMismatch: {status.collector.lenMismatch}</span>{/if}
		{/if}
		<span class="muted">UI: {conn}</span>
	</div>
</header>

{#if status?.collector?.configErrors?.length}
	<p class="banner">Incomplete configuration: {status.collector.configErrors.join('; ')}</p>
{/if}
{#if status?.store && !status.store.ok}
	<p class="banner err">
		Storage error – packets are not being persisted: {status.store.lastError?.message ?? 'unknown'}
		(directory {status.store.dir}, {status.store.errors} errors)
	</p>
{/if}
{#if status?.collector?.logger?.error}
	<p class="banner">Logger: {status.collector.logger.error}</p>
{/if}

<main>
	<div class="bar">
		{#if tab !== 'events'}
			<select bind:value={type} onchange={onFilter}>
				<option value="">All types</option>
				{#each typeOptions as [id, t]}<option value={id}>{t.name}</option>{/each}
			</select>
			<input placeholder="Filter by SN / line ID / type (decimal or hex)" bind:value={q} oninput={onFilter} />
			<label class="chk" title="Zweites Funkprotokoll auf derselben Frequenz (kein Genius)">
				<input type="checkbox" bind:checked={showOther} onchange={toggleOther} /> Show non-Genius packets
			</label>
		{/if}
		{#if tab === 'live'}
			{#if paused}
				<button onclick={resume}>▶ Resume ({buffered.length})</button>
			{:else}
				<button onclick={() => (paused = true)}>⏸ Pause</button>
			{/if}
			<span class="muted">{liveView.length} Bursts{#if liveHidden > 0} · {liveHidden} non-Genius hidden{/if}</span>
		{:else}
			<select bind:value={day} onchange={() => { offset = 0; tab === 'archive' ? loadArchive() : loadEvents(); }}>
				{#each days as d}<option value={d.day}>{d.day} ({kb(d.packetsBytes)})</option>{/each}
			</select>
			{#if day}
				<a href="/api/download?kind={tab === 'archive' ? 'packets' : 'events'}&day={day}">JSONL herunterladen</a>
			{/if}
		{/if}
	</div>

	{#if tab === 'live'}
		<div class="split" class:has-detail={selected}>
			<GroupTable groups={liveView} selectedId={selected?.id} onselect={(g) => (selected = g)} />
			{#if selected}<div class="detail"><PacketDetail group={selected} /></div>{/if}
		</div>
	{:else if tab === 'archive'}
		<div class="split" class:has-detail={selected}>
			<div>
				<GroupTable groups={arch.groups} selectedId={selected?.id} onselect={(g) => (selected = g)} />
				<div class="pager">
					<button disabled={offset === 0 || loading} onclick={() => { offset = Math.max(0, offset - PAGE); loadArchive(); }}>← newer</button>
					<span class="muted">{arch.total ? offset + 1 : 0}–{Math.min(offset + PAGE, arch.total)} of {arch.total} bursts · {arch.packets} packets that day{#if arch.hidden > 0} · {arch.hidden} Nicht-Genius ausgeblendet{/if}</span>
					<button disabled={offset + PAGE >= arch.total || loading} onclick={() => { offset += PAGE; loadArchive(); }}>older →</button>
				</div>
			</div>
			{#if selected}<div class="detail"><PacketDetail group={selected} /></div>{/if}
		</div>
	{:else}
		<div class="events">
			{#each evs.events as e}
				<div class="ev">
					<span class="mono muted">{new Date(e.t).toLocaleTimeString('de-DE', { hour12: false })}</span>
					{#if e.event.startsWith('connection.')}
						<b class={e.data?.state === 'connected' ? 'ok-t' : 'bad-t'}>{e.event === 'connection.logger' ? 'Logger' : 'Events'} connection {e.data?.state === 'connected' ? 'established' : e.data?.state === 'disconnected' ? 'lost' : 'failed'}</b>
						<span class="muted">{e.data?.downSeconds != null ? `after ${e.data.downSeconds} s down` : e.data?.upSeconds != null ? `after ${e.data.upSeconds} s up` : ''}{e.data?.error ? ` – ${e.data.error}` : ''}</span>
					{:else}
						<b>{e.event}</b>
						<span class="mono">{JSON.stringify(e.data)}</span>
					{/if}
				</div>
			{:else}
				<p class="muted">No events on this day.</p>
			{/each}
		</div>
	{/if}
</main>

<style>
	header { display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: center; padding: 10px 16px; background: var(--panel); border-bottom: 1px solid var(--line); }
	h1 { margin: 0; font-size: 17px; }
	nav { display: flex; gap: 6px; }
	.status { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-left: auto; font-size: 13px; }
	.dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 5px; background: #999; }
	.dot.ok { background: #2fb35a; } .dot.bad { background: #d94141; }
	.warn { color: #d98a00; }
	.ok-t { color: #2fb35a; } .bad-t { color: #d94141; }
	.banner { margin: 0; padding: 8px 16px; background: #fff3cd; color: #5c4600; }
	.banner.err { background: #f8d7da; color: #6b1a22; }
	main { padding: 14px 16px; max-width: 1700px; margin: 0 auto; }
	.bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
	.bar input:not([type='checkbox']) { flex: 1 1 260px; max-width: 420px; }
	.chk { display: inline-flex; gap: 6px; align-items: center; white-space: nowrap; }
	.split { display: grid; gap: 14px; grid-template-columns: 1fr; align-items: start; }
	.split.has-detail { grid-template-columns: minmax(0, 1.5fr) minmax(360px, 1fr); }
	.detail { position: sticky; top: 10px; max-height: calc(100vh - 20px); overflow: auto; }
	.pager { display: flex; gap: 12px; align-items: center; justify-content: center; padding: 10px; }
	.events { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; }
	.ev { display: flex; gap: 12px; padding: 5px 0; border-bottom: 1px solid var(--line); word-break: break-all; }
	@media (max-width: 900px) { .split.has-detail { grid-template-columns: 1fr; } .detail { position: static; max-height: none; } }
</style>
