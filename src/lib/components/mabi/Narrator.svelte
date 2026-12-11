<script lang="ts">
	// mabi: 連載の朗読（Mabi ADR 0156）。台本と段の音声は mabi-tools が作り置き（STORY_DIR/voice/）から出し、
	// 作り置きが無い段は VOICEVOX でその場で作る。VOICEVOX が止まっている（503）・届かないときは、同じ台本（読みを
	// 置き換えた文）をブラウザの読み上げ（speechSynthesis）で読む。本文が直されて台本の作り直し待ちのときは、できるまで待つ。
	// 音声の利用には「VOICEVOX:春日部つむぎ」のクレジットが要る（春日部つむぎ利用規約 3。2026-12-12 確認）ので、常に表示する
	import { onDestroy, createEventDispatcher } from 'svelte';
	import { WEBUI_API_BASE_URL } from '$lib/constants';

	export let series: string;
	export let n: number;
	export let title: string;

	const dispatch = createEventDispatcher();

	type Seg = {
		i: number;
		kind: 'narration' | 'dialogue' | 'inner';
		who?: string | null;
		emotion?: string | null;
		text: string;
		say: string;
		query: Record<string, number>;
		audio: boolean;
	};

	let segs: Seg[] = [];
	let credit = 'VOICEVOX:春日部つむぎ';
	let engineUp = false;
	let status = '台本を読み込んでいます';
	let error = '';
	let mode: 'voicevox' | 'browser' = 'voicevox';
	let cur = -1;
	let retryAt = 0;
	let playing = false;
	let paused = false;
	let stopped = false;
	let audio: HTMLAudioElement | null = null;
	const blobs = new Map<number, Promise<Blob | null>>();
	const urls: string[] = [];
	// 作り直しを待つ上限（台本はふつう数十秒でできる。timer の .path が動かす）
	const WAIT_MS = 3 * 60_000;
	const POLL_MS = 5_000;

	const KIND: Record<string, string> = { narration: '地の文', dialogue: 'セリフ', inner: '心の声' };
	const EMO: Record<string, string> = {
		excited: '高ぶり',
		surprised: '驚き',
		question: '問い',
		hesitant: 'ためらい',
		sad: '悲しみ',
		angry: '怒り',
		calm: '落ち着き'
	};

	const api = (path: string) => `${WEBUI_API_BASE_URL}/mabi/story/${series}/voice/${n}${path}`;
	const auth = () => ({ Authorization: `Bearer ${localStorage.token}` });
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

	const loadScript = async (): Promise<boolean> => {
		const started = Date.now();
		while (!stopped) {
			let v: any = null;
			try {
				const res = await fetch(api(''), { headers: { Accept: 'application/json', ...auth() } });
				v = res.ok ? await res.json() : null;
				if (!res.ok) error = `台本を読めません（${res.status}）`;
			} catch (e) {
				error = e instanceof Error ? e.message : String(e);
			}
			if (v) {
				credit = v.credit || credit;
				engineUp = !!v.engine?.up;
				const st = v.state?.state;
				if (v.segments?.length && st !== 'stale') {
					segs = v.segments;
					error = '';
					return true;
				}
				status =
					st === 'stale'
						? '本文が直されたため、朗読の台本を作り直しています'
						: '朗読の台本を作っています';
			}
			if (Date.now() - started > WAIT_MS) {
				error = error || '台本ができませんでした。しばらくしてからもう一度押してください';
				return false;
			}
			await sleep(POLL_MS);
		}
		return false;
	};

	// 段の音声（作り置き → その場で作る）。503・502 は VOICEVOX が使えない合図
	const fetchAudio = (i: number): Promise<Blob | null> => {
		if (!blobs.has(i)) {
			blobs.set(
				i,
				fetch(api(`/${i}`), { headers: auth() })
					.then(async (res) => {
						if (res.ok) return await res.blob();
						if (res.status === 409) {
							// 本文が直された
							error = '本文が直されたため、朗読を止めました。もう一度押すと新しい台本で読みます';
							stopped = true;
						}
						return null;
					})
					.catch(() => null)
			);
		}
		return blobs.get(i)!;
	};

	const playBlob = (b: Blob) =>
		new Promise<void>((resolve) => {
			const url = URL.createObjectURL(b);
			urls.push(url);
			audio = new Audio(url);
			audio.onended = () => resolve();
			audio.onerror = () => resolve();
			audio.play().catch(() => resolve());
		});

	// ブラウザの読み上げ（日本語の声を選ぶ。話速・音高は段の値から近いものに）
	const speak = (s: Seg) =>
		new Promise<void>((resolve) => {
			const synth = window.speechSynthesis;
			if (!synth) return resolve();
			const u = new SpeechSynthesisUtterance(s.say);
			u.lang = 'ja-JP';
			const ja = synth.getVoices().find((v) => v.lang?.startsWith('ja'));
			if (ja) u.voice = ja;
			u.rate = Math.min(2, Math.max(0.5, s.query?.speedScale ?? 1));
			u.pitch = Math.min(1.5, Math.max(0.5, 1 + (s.query?.pitchScale ?? 0) * 10));
			u.onend = () => resolve();
			u.onerror = () => resolve();
			synth.speak(u);
		});

	const run = async () => {
		playing = true;
		for (let i = Math.max(cur, 0); i < segs.length && !stopped; i++) {
			cur = i;
			while (paused && !stopped) await sleep(200);
			if (stopped) break;
			const s = segs[i];
			// 作り置きのある段はいつも VOICEVOX の音声で。代用中も 10 段ごとに VOICEVOX が戻ったかを試す
			const retry = mode === 'browser' && i >= retryAt;
			if (mode === 'voicevox' || s.audio || retry) {
				// 先の 2 段を先に頼む（その場で作るときの待ちを隠す）
				for (const k of [i + 1, i + 2]) {
					if (k < segs.length && (mode === 'voicevox' || segs[k].audio)) fetchAudio(k);
				}
				const b = await fetchAudio(i);
				if (stopped) break;
				if (b) {
					if (retry) mode = 'voicevox';
					await playBlob(b);
					continue;
				}
				if (!s.audio) {
					mode = 'browser';
					retryAt = i + 10;
				}
			}
			await speak(s);
			// 段の後の間（VOICEVOX では音声に入っている）
			await sleep(Math.round((s.query?.postPhonemeLength ?? 0.3) * 1000));
		}
		playing = false;
		if (!stopped && cur >= segs.length - 1) status = '最後まで読みました';
	};

	export const start = async () => {
		stopped = false;
		if (await loadScript()) {
			mode = engineUp || segs.some((s) => s.audio) ? 'voicevox' : 'browser';
			status = '';
			run();
		}
	};

	const togglePause = () => {
		paused = !paused;
		if (paused) {
			audio?.pause();
			window.speechSynthesis?.pause();
		} else {
			audio?.play().catch(() => {});
			window.speechSynthesis?.resume();
		}
	};

	export const stop = () => {
		stopped = true;
		paused = false;
		audio?.pause();
		window.speechSynthesis?.cancel();
		playing = false;
	};

	const close = () => {
		stop();
		dispatch('close');
	};

	onDestroy(() => {
		stop();
		urls.forEach((u) => URL.revokeObjectURL(u));
	});

	start();

	$: seg = cur >= 0 ? segs[cur] : null;
</script>

<section class="mabi-narrator" aria-label="第 {n} 話の朗読">
	<div class="head">
		<strong>第 {n} 話 {title} の朗読</strong>
		<span class="mabi-chip {mode === 'voicevox' ? 'ok' : 'warn'}">
			{mode === 'voicevox' ? 'VOICEVOX' : 'ブラウザの読み上げ（代用）'}
		</span>
	</div>
	{#if error}
		<div class="mabi-banner error" role="alert"><strong>＊朗読できません</strong>{error}</div>
	{:else if status}
		<p role="status">{status}</p>
	{/if}
	{#if mode === 'browser' && segs.length}
		<p class="support">
			VOICEVOX
			が止まっているため、ブラウザの読み上げで代わりに読んでいます（声は春日部つむぎではありません）。
		</p>
	{/if}
	{#if seg}
		<p class="now" aria-live="polite">
			<span class="mabi-chip info">
				{KIND[seg.kind] ??
					seg.kind}{#if seg.who}・{seg.who}{/if}{#if seg.emotion && EMO[seg.emotion]}・{EMO[
						seg.emotion
					]}{/if}
			</span>
			{seg.text}
		</p>
		<p class="support">{cur + 1} / {segs.length} 段</p>
	{/if}
	<div class="ops">
		<button type="button" on:click={togglePause} disabled={!playing}>
			{paused ? '続きを読む' : '一時停止'}
		</button>
		{#if !playing && segs.length}
			<button
				type="button"
				on:click={() => {
					cur = 0;
					start();
				}}
			>
				最初から読む
			</button>
		{/if}
		<button type="button" on:click={close}>朗読を閉じる</button>
	</div>
	<p class="credit">{credit}</p>
</section>

<style>
	.mabi-narrator {
		position: sticky;
		bottom: 0;
		z-index: 5;
		margin: 16px 0;
		padding: 12px 16px;
		border: 2px solid var(--dads-key-900);
		border-radius: var(--dads-radius-12, 12px);
		background: var(--dads-bg-page);
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}
	.now {
		margin: 8px 0 0;
	}
	.ops {
		display: flex;
		gap: 8px;
		margin-top: 8px;
	}
	button {
		min-height: 44px;
		padding: 0.5rem 1rem;
		border: 1px solid currentColor;
		border-radius: 0.5rem;
		background: transparent;
		font: inherit;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	button:focus-visible {
		outline: 4px solid var(--dads-focus, #f5c600);
		outline-offset: 2px;
	}
	.credit {
		margin: 8px 0 0;
		font-size: 14px;
		color: var(--dads-text-secondary);
	}
</style>
