<script lang="ts">
	// mabi: 録画と派生物（変換・CM 抜き・文字起こし・要約・場面・索引。ADR 0035）
	import { onMount } from 'svelte';
	import { getJson, epgUrl, fmtDateTime, MABI_API, type Loaded } from '$lib/mabi/api';
	import { groupBySeries } from '$lib/mabi/series';
	import Dedupe from './Dedupe.svelte';

	let recorded: Loaded<any[]> | null = null;
	let query = '';

	onMount(async () => {
		recorded = await getJson<any[]>('/api/recorded/detail');
	});

	const DERIVED: [string, string][] = [
		['video', '変換'],
		['video_cm_cut', 'CM 抜き'],
		['transcript', '文字起こし'],
		['summary', '要約'],
		['scenes', '場面'],
		['index', '索引']
	];
	// 一度に出すまとまりの数（シリーズは 1 つと数える）
	const LIMIT = 50;
</script>

{#snippet card(m: any, inSeries: boolean)}
	<section
		class="mabi-card"
		style="margin-bottom: 16px; display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-start"
	>
		{#if m.recorded_id}
			<!-- EPGStation のサムネイル（mabi-web の中継。Mabi ADR 0106）。取れなければ隠す -->
			<img
				src={`${MABI_API}/api/recorded/${m.recorded_id}/thumbnail`}
				alt={`${m.name ?? ''} のサムネイル`}
				width="240"
				height="135"
				loading="lazy"
				style="object-fit: cover; border-radius: 8px; background: var(--color-gray-100, #f2f2f2)"
				on:error={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')}
			/>
		{/if}
		<div style="flex: 1; min-width: 280px">
			<svelte:element this={inSeries ? 'h4' : 'h3'} style="margin-top: 0">
				{#if m.recorded_id}
					<a href={epgUrl(`/recorded/detail/${m.recorded_id}`)} target="_blank" rel="noopener"
						>{m.name}</a
					>
				{:else}{m.name}{/if}
			</svelte:element>
			<p class="support">
				{fmtDateTime(m.start_at)}・{m.channel ?? ''}{m.duration_s
					? `・${Math.round(m.duration_s / 60)}分`
					: ''}
				{#if m.drop_cnt > 0}<span class="mabi-chip warn">＊ドロップ {m.drop_cnt}</span>{/if}
				{#if m.duplicate_of?.length}<span class="mabi-chip muted">重複の候補あり</span>{/if}
			</p>
			<p>
				{#each DERIVED as [k, label]}
					<span class="mabi-chip {m.derived?.[k] ? 'ok' : 'muted'}" style="margin: 0 8px 4px 0"
						>{m.derived?.[k] ? 'あり' : 'なし'}: {label}</span
					>
				{/each}
			</p>
			{#if m.summary_head}
				<details>
					<summary>要約（冒頭 400 字）</summary>
					<p class="mabi-pre">{m.summary_head}</p>
				</details>
			{/if}
		</div>
	</section>
{/snippet}

<Dedupe />

<h2>録画と派生物</h2>
<label for="mabi-rec-q"><strong>番組名で絞り込む</strong></label>
<p class="support">
	名前の一部を入力すると、下の一覧がその場で絞り込まれます。同じシリーズの録画は色の付いた枠にまとめ、最新の回のほかは折りたたみます（絞り込み中は開きます）
</p>
<input
	id="mabi-rec-q"
	type="search"
	bind:value={query}
	style="min-height: 48px; width: 100%; max-width: 480px; border: 1px solid var(--dads-border-field); border-radius: 8px; padding: 0 16px; margin-bottom: 16px"
/>

{#if recorded === null}
	<p role="status">読み込んでいます</p>
{:else if !recorded.ok}
	<div class="mabi-banner error" role="alert">
		<strong>＊録画を読み込めません</strong>{recorded.error}
	</div>
{:else}
	{@const list = recorded.data.filter((m) => !query || (m.name ?? '').includes(query))}
	{@const entries = groupBySeries(list)}
	{@const seriesCount = entries.filter((e) => e.kind === 'series').length}
	<p role="status">全{list.length}件{seriesCount ? `（シリーズ ${seriesCount}）` : ''}</p>
	{#each entries.slice(0, LIMIT) as e (e.kind === 'series' ? `s:${e.key}` : `r:${e.item.stem ?? e.item.recorded_id ?? e.item.name}`)}
		{#if e.kind === 'single'}
			{@render card(e.item, false)}
		{:else}
			<section
				class="mabi-series"
				style="--mabi-series: {e.color}"
				aria-label={`シリーズ: ${e.title}`}
			>
				<h3 class="mabi-series-head">
					<span class="mabi-series-tag">シリーズ</span>{e.title}<span class="mabi-series-count"
						>{e.items.length} 件</span
					>
				</h3>
				{@render card(e.items[0], true)}
				<details class="mabi-series-older" open={!!query}>
					<summary>前の回（{e.items.length - 1} 件）</summary>
					{#each e.items.slice(1) as m}
						{@render card(m, true)}
					{/each}
				</details>
			</section>
		{/if}
	{:else}
		<p>まだありません</p>
	{/each}
	{#if entries.length > LIMIT}<p class="support">
			新しい順に {LIMIT} 件（シリーズは 1 件と数える）を表示しています
		</p>{/if}
{/if}

<style>
	/* シリーズのまとまり: 枠をシリーズの色（DADS のプリミティブカラー。白地で 4.5:1 以上）にする */
	.mabi-series {
		border: 2px solid var(--mabi-series);
		border-left-width: 8px;
		border-radius: var(--dads-radius-16, 16px);
		padding: 16px;
		margin-bottom: 16px;
	}
	.mabi-series-head {
		margin: 0 0 12px;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.mabi-series-tag {
		display: inline-flex;
		align-items: center;
		border-radius: 9999px;
		padding: 0 8px;
		font-size: 14px;
		font-weight: 700;
		line-height: 1.6;
		color: #ffffff;
		background: var(--mabi-series);
	}
	.mabi-series-count {
		font-size: 16px;
		font-weight: 400;
		color: var(--dads-text-secondary);
	}
	.mabi-series :global(.mabi-card:last-child) {
		margin-bottom: 0 !important;
	}
	.mabi-series-older > summary {
		cursor: pointer;
		min-height: 44px;
		display: list-item;
		padding: 8px 0;
		color: var(--dads-link);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.mabi-series-older[open] > summary {
		margin-bottom: 12px;
	}
</style>
