<script lang="ts">
	// mabi: PC の状態・ディスクの内訳と見込み・サービス・今の仕事・キュー（ADR 0035・Mabi ADR 0139）。
	// 重い計測（ディスクの内訳・コンテナ・挿絵のキュー・GPU の予約）は root の写し（5 分ごと。内訳は 1 時間ごと）を読むだけ。
	// PC の状態は mabi-web が 10 秒使い回すので、画面も 10 秒ごと（タブが見えないときは取らない）
	import { onMount, onDestroy } from 'svelte';
	import { getJson, fmtDateTime, resourceLabel, type Loaded } from '$lib/mabi/api';

	let overview: Loaded<any> | null = null;
	let now: Loaded<any> | null = null;
	let queues: Loaded<any[]> | null = null;
	let timers: ReturnType<typeof setInterval>[] = [];
	let loadedAt: Date | null = null;
	let restAt: Date | null = null;
	let pcBusy = false;

	const PC_EVERY_MS = 10_000;
	const REST_EVERY_MS = 30_000;

	const loadPc = async () => {
		if (pcBusy || document.hidden) return;
		pcBusy = true;
		try {
			overview = await getJson('/api/overview');
			loadedAt = new Date();
		} finally {
			pcBusy = false;
		}
	};
	const loadRest = async () => {
		if (document.hidden) return;
		[now, queues] = await Promise.all([getJson('/api/now'), getJson<any[]>('/api/queues')]);
		restAt = new Date();
	};

	onMount(() => {
		loadPc();
		loadRest();
		timers = [setInterval(loadPc, PC_EVERY_MS), setInterval(loadRest, REST_EVERY_MS)];
	});
	onDestroy(() => timers.forEach(clearInterval));

	const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
	const gb = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} TB` : `${Math.round(x)} GB`);
	// 内訳の色（DADS のキー色・成功・注意などから、隣どうしが見分けられる順。色だけでなく凡例の文字で伝える）
	const PALETTE = [
		'#0031d8',
		'#7096f8',
		'#259d63',
		'#c74700',
		'#8b008b',
		'#00118f',
		'#9db7f9',
		'#197a4b',
		'#fb5b01',
		'#4d4d4d',
		'#b3b3b3'
	];
	const color = (i: number, name: string) =>
		name === 'その他' ? '#7f7f7f' : PALETTE[i % PALETTE.length];
	const dayMs = 86_400_000;
	const fullDate = (days: number) =>
		new Date(Date.now() + days * dayMs).toLocaleDateString('ja-JP', {
			timeZone: 'Asia/Tokyo',
			year: 'numeric',
			month: 'long',
			day: 'numeric'
		});
	const mountName = (m: string) =>
		m === '/srv/rec' ? '録画（RAID 10）' : m === '/' ? 'システム（SSD）' : m;
	const ago = (s?: number | null) => {
		if (!s) return '—';
		const m = Math.max(0, Math.round((Date.now() / 1000 - s) / 60));
		return m < 60 ? `${m} 分前` : `${Math.floor(m / 60)} 時間 ${m % 60} 分前`;
	};
	const SERVICE_LABEL: Record<string, string> = {
		'mabi-llama-router': 'AI のモデル（llama.cpp）',
		'mabi-llama-lfm3': '小さい AI（LFM、CPU）',
		'mabi-tei': '検索の埋め込み（TEI）',
		'mabi-tv': '録画（EPGStation・mirakc）',
		'mabi-front': '画面（Open WebUI・SearXNG・Caddy）',
		'mabi-web': '状態の API（mabi-web）',
		'mabi-tools': 'チャットの道具（mabi-tools）',
		docker: 'コンテナ（docker）',
		'nfs-server': '共有フォルダ（NFS）',
		'mabi-media-worker.timer': '録画の後処理（5 分ごと）',
		'mabi-image-worker.timer': '挿絵・連載（5 分ごと）',
		'mabi-story.timer': '連載の続き（毎朝 9:00）'
	};
	// mabi-web の待ち行列のうち、写しで詳しく出すもの（二重に出さない）
	const IN_SNAPSHOT = ['録画の後処理'];
</script>

<h2>PC の状態</h2>
<p class="support">
	10 秒ごとに更新（電力・ディスクの内訳・コンテナは root の写し）{#if loadedAt}。最終: {loadedAt.toLocaleTimeString(
			'ja-JP'
		)}{/if}
</p>
{#if overview === null}
	<p role="status">読み込んでいます</p>
{:else if !overview.ok}
	<div class="mabi-banner error" role="alert">
		<strong>＊PC の状態を読み込めません</strong>{overview.error}
	</div>
{:else}
	{@const s = overview.data}
	<div class="mabi-cards">
		<div class="mabi-card">
			<div class="label">電力（推定。CPU・GPU は実測）</div>
			{#if s.power}
				<div class="value">{Math.round(s.power.pct)}%</div>
				<div class="note">
					{Math.round(s.power.total_w)} W（CPU {Math.round(s.power.cpu_w)} W・GPU {Math.round(
						s.power.gpu_w
					)} W）。上限 {s.power.stop_pct}%
					{#if s.power.pct >= s.power.stop_pct}
						<span class="mabi-chip ng">＊上限を超えています</span>
					{/if}
				</div>
			{:else}
				<div class="value">—</div>
				<div class="note">写しがありません（mabi-dashboard.timer を確認）</div>
			{/if}
		</div>
		<div class="mabi-card">
			<div class="label">GPU</div>
			{#if s.gpu}
				<div class="value">{Math.round(s.gpu.util_pct)}%</div>
				<div class="note">
					VRAM {Math.round(s.gpu.mem_used_mb)} / {Math.round(s.gpu.mem_total_mb)} MiB（{pct(
						s.gpu.mem_used_mb,
						s.gpu.mem_total_mb
					)}%）・{Math.round(s.gpu.power_w)} W
				</div>
			{:else}
				<div class="value">—</div>
				<div class="note">取得できません</div>
			{/if}
		</div>
		<div class="mabi-card">
			<div class="label">メモリ</div>
			{#if s.mem}
				<div class="value">{Math.round(s.mem.total_gb - s.mem.avail_gb)} GB</div>
				<div class="note">
					{Math.round(s.mem.total_gb)} GB 中（空き {Math.round(s.mem.avail_gb)} GB）
				</div>
			{:else}
				<div class="value">—</div>
			{/if}
		</div>
		<div class="mabi-card">
			<div class="label">録画中</div>
			<div class="value">{s.recording?.length ?? 0} 件</div>
			<div class="note">
				{#each s.recording ?? [] as r}{r.name}<br />{/each}
			</div>
		</div>
	</div>

	<h3>ディスクの内訳と見込み</h3>
	{#if s.disk_view?.volumes?.length}
		<p class="support">
			内訳は 1 時間ごとに測ります（実測）。最終: {ago(s.disk_view.measured_at)}
		</p>
		{#each s.disk_view.volumes as v}
			{@const used = v.used_gb}
			<section class="mabi-disk" aria-label="{mountName(v.mount)} の内訳">
				<div class="mabi-disk-head">
					<strong>{mountName(v.mount)}</strong>
					<span
						>{gb(used)} / {gb(v.size_gb)} 使用（{pct(used, v.size_gb)}%）・空き {gb(
							v.avail_gb
						)}</span
					>
					{#if pct(used, v.size_gb) >= 90}<span class="mabi-chip ng">＊残りわずか</span>{/if}
				</div>
				<div class="mabi-stack" role="img" aria-label="使用量の内訳">
					{#each v.parts as [name, size], i}
						{#if size > 0}
							<span
								style="width: {(size / v.size_gb) * 100}%; background: {color(i, name)}"
								title="{name} {gb(size)}"
							></span>
						{/if}
					{/each}
				</div>
				<ul class="mabi-legend">
					{#each v.parts as [name, size], i}
						{#if size >= 0.05}
							<li>
								<span class="swatch" style="background: {color(i, name)}"></span>{name}
								<span class="num">{gb(size)}（{pct(size, used)}%）</span>
							</li>
						{/if}
					{/each}
					<li><span class="swatch free"></span>空き <span class="num">{gb(v.avail_gb)}</span></li>
				</ul>
				{#if v.forecast}
					{@const f = v.forecast}
					<p class="mabi-forecast">
						{#if f.days_left != null}
							{#if f.days_left < 30}<span class="mabi-chip ng">＊1 か月以内に不足</span>
							{:else if f.days_left < 180}<span class="mabi-chip warn">半年以内に不足</span>
							{:else}<span class="mabi-chip ok">当面は足りる</span>{/if}
							満杯の見込み:
							<strong>約 {Math.round(f.days_left)} 日後（{fullDate(f.days_left)}ごろ）</strong>。
						{:else}
							<span class="mabi-chip ok">増えていない</span>
						{/if}
						1 日 約 {f.gb_per_day.toFixed(1)} GB 増える（{f.basis === 'measured'
							? '実測の傾き'
							: '推定'}）。
						<span class="support">{f.note}</span>
					</p>
				{:else}
					<p class="support">見込みは、使用量の履歴が 3 日分たまると出ます</p>
				{/if}
			</section>
		{/each}
	{:else}
		<p class="support">内訳はまだ測っていません（root の写しが更新されると出ます）</p>
		<div class="mabi-table-scroll">
			<table class="mabi-table">
				<thead><tr><th>場所</th><th>使用率</th><th>空き</th><th>容量</th></tr></thead>
				<tbody>
					{#each s.disks ?? [] as d}
						<tr>
							<td>{d.mount}</td>
							<td class="num">{d.used_pct}%</td>
							<td class="num">{Math.round(d.avail_gb)} GB</td>
							<td class="num">{Math.round(d.size_gb)} GB</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}

	<h3>サービス</h3>
	<p class="support">常駐とタイマー（10 秒ごと）</p>
	<ul class="mabi-services">
		{#each s.services ?? [] as [name, active]}
			<li class="mabi-chip {active ? 'ok' : 'ng'}">
				{active ? '✓ 稼働中' : '＊停止'}: {SERVICE_LABEL[name] ?? name}
			</li>
		{/each}
	</ul>
	{#if s.containers?.length}
		<p class="support">コンテナ（5 分ごとの写し）</p>
		<ul class="mabi-services">
			{#each s.containers as c}
				<li class="mabi-chip {c.running ? 'ok' : 'ng'}" title={c.status}>
					{c.running ? '✓' : '＊停止'}
					{c.name}（{c.status}）
				</li>
			{/each}
		</ul>
	{/if}
{/if}

<h2>今の仕事</h2>
{#if now === null}
	<p role="status">読み込んでいます</p>
{:else if !now.ok}
	<div class="mabi-banner error" role="alert"><strong>＊読み込めません</strong>{now.error}</div>
{:else}
	{@const w = now.data.work}
	{#if w}
		{@const budget = w.gpu_budget_gb ?? 0}
		{@const usedGb = (w.gpu_held ?? []).reduce((a: number, g: any) => a + g.vram_gb, 0)}
		<section class="mabi-disk" aria-label="GPU の予約">
			<div class="mabi-disk-head">
				<strong>GPU の予約</strong>
				<span>{usedGb.toFixed(1)} / {budget.toFixed(1)} GB（予算）</span>
				<span class="support">写し: {ago(now.data.snapshot_at)}</span>
			</div>
			<div class="mabi-stack" role="img" aria-label="GPU の予約">
				{#each w.gpu_held ?? [] as g, i}
					<span
						style="width: {budget > 0 ? (g.vram_gb / budget) * 100 : 0}%; background: {PALETTE[i]}"
						title="{g.job} {g.vram_gb} GB"
					></span>
				{/each}
			</div>
			<ul class="mabi-legend">
				{#each w.gpu_held ?? [] as g, i}
					<li>
						<span class="swatch" style="background: {PALETTE[i]}"></span>{g.job}（{g.tier}）
						<span class="num">{g.vram_gb} GB</span>
					</li>
				{:else}
					<li>GPU を予約している作業はありません</li>
				{/each}
				{#each w.gpu_waiting ?? [] as g}
					<li><span class="mabi-chip warn">待ち</span> {g.job}（{g.tier}）{g.vram_gb} GB</li>
				{/each}
			</ul>
		</section>
		{#if w.image_current}
			<div class="mabi-now">
				<span class="mabi-chip info">▶ 実行中</span>
				<strong>挿絵・連載: {w.image_current.label}</strong>
				<div class="support">
					置いた時刻 {fmtDateTime((w.image_current.since_s ?? 0) * 1000)}。経過: {w.image_current
						.progress ?? '—'}
				</div>
			</div>
		{/if}
	{/if}
	<p>
		ロード中のモデル:
		{#if now.data.loaded_models?.length}
			{#each now.data.loaded_models as m}<span class="mabi-chip info" style="margin-right: 8px"
					>{m}</span
				>{/each}
		{:else}なし{/if}
	</p>
	<ul class="mabi-services">
		{#each now.data.units ?? [] as u}
			<li class="mabi-chip {u.active === 'activating' ? 'info' : 'muted'}">
				{u.active === 'activating' ? '▶ 実行中' : '● 常駐'}: {u.unit.replace(
					/\.service$/,
					''
				)}（{u.kind_label}・{resourceLabel(u.resource)}）
			</li>
		{:else}
			<li>動いている mabi の仕事はありません</li>
		{/each}
	</ul>
{/if}

<h2>キュー</h2>
<p class="support">左が次に動く依頼です</p>
{#if now?.ok && now.data.work}
	{#each now.data.work.queues as q}
		<section class="mabi-lane" aria-label={q.name}>
			<div class="mabi-lane-head">
				<strong>{q.name}</strong>
				<span class="mabi-chip {q.items.length ? 'warn' : 'muted'}">待ち {q.items.length} 件</span>
			</div>
			{#if q.items.length}
				<ol>
					{#each q.items as it, i}
						<li title={it.id}>
							<span class="no">{i + 1}</span>{it.label}
							<span class="support">{fmtDateTime((it.since_s ?? 0) * 1000)}</span>
						</li>
					{/each}
				</ol>
			{/if}
		</section>
	{/each}
{/if}
{#if queues === null}
	<p role="status">読み込んでいます</p>
{:else if !queues.ok}
	<div class="mabi-banner error" role="alert"><strong>＊読み込めません</strong>{queues.error}</div>
{:else}
	{#each queues.data.filter((q) => !(now?.ok && now.data.work && IN_SNAPSHOT.includes(q.name))) as q}
		<section class="mabi-lane" aria-label={q.name}>
			<div class="mabi-lane-head">
				<strong>{q.name}</strong>
				<span class="mabi-chip {q.waiting ? 'warn' : 'muted'}">待ち {q.waiting} 件</span>
			</div>
			{#if q.items?.length}
				<ol>
					{#each q.items as it, i}
						<li><span class="no">{i + 1}</span>{it.summary || it.file}</li>
					{/each}
				</ol>
			{/if}
		</section>
	{/each}
	<p class="support">
		30 秒ごとに更新します（挿絵・連載と録画の後処理は 5 分ごとの写し）。最終更新 {restAt === null
			? '—'
			: fmtDateTime(restAt.getTime())}
	</p>
{/if}
