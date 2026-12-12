// mabi: 録画の一覧で、同じシリーズの録画を 1 つの枠にまとめる
//
// シリーズの判定は番組名だけで行う。EPGStation の録画（RecordedItem）にはシリーズの ID が無く
// （api.yml の RecordedItem の項目は ruleId・programId・name・genre1〜3 など）、ルールの ID は
// AI のおすすめ（番組 ID で予約する。Mabi ADR 0037）の録画には付かないため使えない。
// 名前の正規化は Mabi の crates/mabi/src/recommend.rs（clean_title・series_base・series_key。
// ADR 0092・0097・0099）を写したもの。違いは 1 つ: 録画のメタデータにはジャンルが無いので、
// 映画の判定（ジャンル 0x6 なら 「」 の中を題名にする）の代わりに、枠の名前に MOVIE_FRAME の語を
// 含むときに 「」 の中を題名にする（「金曜ロードショー「A」」と「金曜ロードショー「B」」を 1 つにしない）。

const isSpace = (c: string) => /\s/.test(c) || c === '　';
const isDigit = (c: string | undefined) => !!c && /[0-9０-９]/.test(c);

/** 括弧で囲まれた印（`[字]`・`【新】`・`〔終〕` など）を除く */
export function stripMarks(s: string): string {
	const pairs: Record<string, string> = { '[': ']', '【': '】', '〔': '〕', '［': '］' };
	let out = '';
	let close: string | null = null;
	for (const c of s) {
		if (close !== null) {
			if (c === close) close = null;
		} else if (c in pairs) {
			close = pairs[c];
		} else {
			out += c;
		}
	}
	return out;
}

/** 話数・副題の始まり（文字の位置。ここから後ろを切る） */
function cutAt(cs: string[]): number {
	for (let i = 0; i < cs.length; i++) {
		const c = cs[i];
		const next = cs[i + 1];
		if ('「『▽◇▼◆#＃～〜'.includes(c)) return i;
		if ((c === '(' || c === '（') && isDigit(next)) return i;
		if (c === '第' && (isDigit(next) || (!!next && '一二三四五六七八九十'.includes(next))))
			return i;
	}
	return cs.length;
}

const trimSpace = (s: string) => {
	const cs = Array.from(s);
	let a = 0;
	let b = cs.length;
	while (a < b && isSpace(cs[a])) a++;
	while (b > a && isSpace(cs[b - 1])) b--;
	return cs.slice(a, b).join('');
};

function squash(s: string): string {
	const words: string[] = [];
	let w = '';
	for (const c of s) {
		if (isSpace(c)) {
			if (w) words.push(w);
			w = '';
		} else w += c;
	}
	if (w) words.push(w);
	return words.join(' ');
}

/** 最初の 「」 または 『』 の中身 */
function quoted(s: string): string | null {
	for (const [o, e] of [
		['「', '」'],
		['『', '』']
	]) {
		const a = s.indexOf(o);
		if (a < 0) continue;
		const rest = s.slice(a + 1);
		const b = rest.indexOf(e);
		if (b < 0) continue;
		const inner = trimSpace(rest.slice(0, b));
		if (inner) return inner;
	}
	return null;
}

/** 番組名の頭に付く枠の名前（recommend.rs の FRAME_WORDS と同じ） */
export const FRAME_WORDS = [
	'アニメ',
	'ドラマ',
	'映画',
	'特撮',
	'人形劇',
	'時代劇',
	'海外ドラマ',
	'韓国ドラマ',
	'中国ドラマ',
	'台湾ドラマ',
	'華流ドラマ',
	'韓流ドラマ',
	'韓国時代劇',
	'中国時代劇',
	'韓国',
	'中国',
	'台湾',
	'韓流',
	'華流',
	'ドキュメンタリー'
];
/** 映画の枠の名前に含まれる語（ジャンルの代わり。このフォークだけの規則） */
const MOVIE_FRAME = /ロードショー|シネマ|映画/;
const LEAD_WORDS = ['韓ドラ'];

/** 題名（話数・副題の手前まで。手前が枠の名前だけなら 「」 の中、または ◇・▽ などの後ろ） */
export function cleanTitle(name: string): string {
	const s = trimSpace(stripMarks(name));
	const cs = Array.from(s);
	const cut = cutAt(cs);
	const head = squash(cs.slice(0, cut).join(''));
	let t: string;
	if (s.startsWith('「') || s.startsWith('『')) {
		t = quoted(s) ?? head;
	} else if (MOVIE_FRAME.test(head) && (cs[cut] === '「' || cs[cut] === '『')) {
		t = quoted(s) ?? head;
	} else if (!FRAME_WORDS.includes(head)) {
		t = head;
	} else {
		const c = cs[cut];
		if (c === '「' || c === '『') t = quoted(s) ?? head;
		else if (c && '▽◇▼◆'.includes(c)) {
			const after = Array.from(trimSpace(cs.slice(cut + 1).join('')));
			const x = squash(after.slice(0, cutAt(after)).join(''));
			t = x || head;
		} else t = head;
	}
	t = squash(t);
	return t || squash(s);
}

const toHalf = (w: string) =>
	Array.from(w)
		.map((c) => {
			if (c === '（') return '(';
			const p = c.codePointAt(0) ?? 0;
			return p >= 0xff10 && p <= 0xff5a ? String.fromCodePoint(p - 0xfee0) : c;
		})
		.join('')
		.toLowerCase();

/** 語がシーズン・話数か（`第2シリーズ`・`シーズン2`・`Season5`・`40話`・`(全74話)`） */
function isSeasonOrEpisode(word: string): boolean {
	const w = toHalf(word);
	const digitsThen = (t: string, tails: string[]) => {
		const rest = t.replace(/^[0-9]+/, '');
		return rest.length < t.length && tails.some((x) => rest.startsWith(x));
	};
	return (
		w.startsWith('(全') ||
		['シーズン', 'season'].some((p) => w.startsWith(p) && /^[0-9]*$/.test(w.slice(p.length))) ||
		(w.startsWith('第') && digitsThen(w.slice(1), ['期', 'シーズン', 'シリーズ', '部', '章'])) ||
		digitsThen(w, ['話', '回'])
	);
}

/** 語の後ろに空白なしで続くシーズン（`○○season4`・`○○シーズン2`・`○○第3期`）を落とす */
function stripGluedSeason(w: string): string {
	const cs = Array.from(w);
	for (let i = 1; i < cs.length; i++) {
		const rest = cs.slice(i).join('');
		const lower = rest.toLowerCase();
		const marker = ['season', 'ｓｅａｓｏｎ', 'シーズン', '第'].some((m) => lower.startsWith(m));
		if (marker && /[0-9０-９]/.test(rest) && isSeasonOrEpisode(rest)) {
			return trimSpace(cs.slice(0, i).join(''));
		}
	}
	return w;
}

/** シーズンを除いたシリーズの名前 */
export function seriesBase(title: string): string {
	let t = trimSpace(title);
	for (const [o, e] of [
		['<', '>'],
		['＜', '＞'],
		['(', ')'],
		['（', '）']
	]) {
		if (t.startsWith(o)) {
			const r = t.slice(o.length);
			const i = r.indexOf(e);
			if (i >= 0) t = trimSpace(r.slice(i + e.length));
		}
	}
	const words = squash(t)
		.split(' ')
		.filter((w) => w);
	if (words.length > 1 && (FRAME_WORDS.includes(words[0]) || LEAD_WORDS.includes(words[0]))) {
		words.shift();
	}
	const out: string[] = [];
	let afterSeason = false;
	for (const w of words) {
		if (afterSeason && /^[0-9０-９]+$/.test(w)) {
			afterSeason = false;
			continue;
		}
		afterSeason = w.toLowerCase() === 'season' || w === 'シーズン';
		if (!isSeasonOrEpisode(w)) out.push(stripGluedSeason(w));
	}
	const b = out.join(' ');
	return b || squash(title);
}

/** シリーズの鍵（英字を小文字にし、空白を除く） */
export function seriesKey(title: string): string {
	return Array.from(title)
		.filter((c) => !isSpace(c))
		.map((c) => (/[A-Z]/.test(c) ? c.toLowerCase() : c))
		.join('');
}

/** 番組名からシリーズの鍵と、まとめの見出しに使う名前 */
export function seriesOf(name: string): { key: string; base: string } {
	const base = seriesBase(cleanTitle(name));
	return { key: seriesKey(base), base };
}

/** 枠の色。DADS のプリミティブカラーのうち白地とのコントラスト比 4.5 以上のもの（Narrator.svelte と同じ 9 色） */
export const SERIES_COLORS = [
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

const hashOf = (w: string) => {
	let h = 0;
	for (const ch of w) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
	return h % SERIES_COLORS.length;
};

export type Entry<T> =
	| { kind: 'single'; item: T }
	| { kind: 'series'; key: string; title: string; color: string; items: T[] };

/** 見出しの名前: 回の名前（印を除く）の共通の頭。話数の途中で切れたら末尾の数字・記号を落とす。
 * 正規化した名前より短くなれば正規化した名前（「オハ！よ〜いどん」が「〜」で切れて「オハ！よ」になるのを避ける） */
function headingOf(names: string[], base: string): string {
	const cs = names.map((n) => Array.from(squash(stripMarks(n))));
	let n = Math.min(...cs.map((c) => c.length));
	for (let i = 0; i < n; i++) {
		if (cs.some((c) => c[i] !== cs[0][i])) {
			n = i;
			break;
		}
	}
	const prefix = cs[0]
		.slice(0, n)
		.join('')
		.replace(/[\s0-9０-９#＃第(（「『▽◇▼◆～〜・:：-]+$/u, '');
	return Array.from(prefix).length > Array.from(base).length ? prefix : base;
}

/**
 * 録画（新しい順）を、2 件以上あるシリーズは 1 つのまとまりに、ほかは 1 件ずつにする。
 * まとまりの位置は最新の回の位置。まとまりの中も新しい順。
 * 色は鍵から決まる色。ほかのまとまりが使っていれば次の空いている色（9 色を使い切るまで同じ色を出さない。
 * そのため絞り込みで色が変わることがある。Narrator.svelte の人物の色と同じ決め方）
 */
export function groupBySeries<T extends { name?: string | null }>(list: T[]): Entry<T>[] {
	const by = new Map<string, { base: string; items: T[] }>();
	for (const m of list) {
		const name = m.name ?? '';
		const { key, base } = seriesOf(name);
		if (!key) continue;
		const g = by.get(key);
		if (g) g.items.push(m);
		else by.set(key, { base, items: [m] });
	}
	const out: Entry<T>[] = [];
	const seen = new Set<string>();
	const used = new Set<number>();
	for (const m of list) {
		const { key } = seriesOf(m.name ?? '');
		const g = key ? by.get(key) : undefined;
		if (!g || g.items.length < 2) {
			out.push({ kind: 'single', item: m });
			continue;
		}
		if (seen.has(key)) continue;
		seen.add(key);
		if (used.size >= SERIES_COLORS.length) used.clear();
		let k = hashOf(key);
		while (used.has(k)) k = (k + 1) % SERIES_COLORS.length;
		used.add(k);
		out.push({
			kind: 'series',
			key,
			title: headingOf(
				g.items.map((x) => x.name ?? ''),
				g.base
			),
			color: SERIES_COLORS[k],
			items: g.items
		});
	}
	return out;
}
