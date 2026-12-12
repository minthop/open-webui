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
	// ラベルの色（文の色は変えない）。DADS のプリミティブカラー（@digital-go-jp/design-tokens 2.1.0）の
	// 白地とのコントラスト比 4.5 以上のもの。地の文は灰、心の声は紫、セリフは人物ごとに名前から決まった色
	const NARRATION = '#666666'; // neutral 相当（5.74:1）
	const INNER = '#5109ad'; // purple-900（10.54:1）
	const SPEAKERS = [
		'#0017c1', // blue-900
		'#197a4b', // green-800
		'#8b008b', // magenta-900
		'#ac3e00', // orange-900
		'#006173', // cyan-1000
		'#a90000', // red-1000
		'#3e5a00', // lime-1000
		'#00428c', // light-blue-1000
		'#6e5600' // yellow-1100
	];
	const UNKNOWN = '#1a1a1a'; // 話し手が分からないセリフ
	// 人物の色: 名前から決まる色（話をまたいで同じになりやすい）。この話の中でほかの人物と重なれば、名前の順に空いている次の色
	const hashOf = (w: string) => {
		let h = 0;
		for (const ch of w) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
		return h % SPEAKERS.length;
	};
	let palette: Map<string, string> = new Map();
	$: {
		const names = [...new Set(segs.map((g) => g.who).filter((w): w is string => !!w))].sort();
		const used = new Set<number>();
		const m = new Map<string, string>();
		for (const w of names) {
			let k = hashOf(w);
			for (let t = 0; t < SPEAKERS.length && used.has(k); t++) k = (k + 1) % SPEAKERS.length;
			used.add(k);
			m.set(w, SPEAKERS[k]);
		}
		palette = m;
	}
	function colorOf(s: Seg, pal: Map<string, string>): string {
		if (s.kind === 'narration') return NARRATION;
		if (s.kind === 'inner') return INNER;
		if (!s.who) return UNKNOWN;
		return pal.get(s.who) ?? SPEAKERS[hashOf(s.who)];
	}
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

	// 段の音声（作り置き → その場で作る）。届かない・502・503 は少し待って 3 回まで試し直す
	// （2026-12-12 10:49: 更新で mabi-tools が 1 秒足らず再起動した間の 1 回の 502 で代用に切り替わり、戻らなかった）
	const RETRY_WAIT_MS = [1000, 3000, 6000];
	const fetchOnce = async (i: number): Promise<Blob | null | 'retry'> => {
		try {
			const res = await fetch(api(`/${i}`), { headers: auth() });
			if (res.ok) return await res.blob();
			if (res.status === 409) {
				// 本文が直された
				error = '本文が直されたため、朗読を止めました。もう一度押すと新しい台本で読みます';
				stopped = true;
				return null;
			}
			return res.status === 502 || res.status === 503 || res.status === 504 ? 'retry' : null;
		} catch {
			return 'retry';
		}
	};
	// 代用中に VOICEVOX が戻ったかを見るときは 1 回だけ（止まっているときに毎回待たせない）
	const fetchAudio = (i: number, once = false): Promise<Blob | null> => {
		if (!blobs.has(i)) {
			const p = (async () => {
				for (let t = 0; ; t++) {
					const r = await fetchOnce(i);
					if (r !== 'retry') return r;
					if (once || t >= RETRY_WAIT_MS.length || stopped) return null;
					await sleep(RETRY_WAIT_MS[t]);
				}
			})();
			blobs.set(i, p);
			// 取れなかった段は覚えない（あとで試し直せるように）
			p.then((b) => {
				if (!b) blobs.delete(i);
			});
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
			// 作り置きのある段はいつも VOICEVOX の音声で。代用中も次の段で VOICEVOX が戻ったかを 1 回だけ試す（先に取れていればその音声で読む）
			const retry = mode === 'browser' && i >= retryAt;
			if (mode === 'voicevox' || s.audio || retry) {
				// 先の 2 段を先に頼む（その場で作るときの待ちを隠す）
				for (const k of [i + 1, i + 2]) {
					if (k < segs.length && (mode === 'voicevox' || segs[k].audio)) fetchAudio(k);
				}
				const b = await fetchAudio(i, mode === 'browser');
				if (stopped) break;
				if (b) {
					if (retry) mode = 'voicevox';
					await playBlob(b);
					continue;
				}
				if (!s.audio) {
					mode = 'browser';
					retryAt = i + 1;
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
			<span
				class="mabi-chip kind"
				style="background: {colorOf(seg, palette)}; border-color: {colorOf(seg, palette)}"
			>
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
	.kind {
		color: #ffffff;
		font-weight: 700;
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
