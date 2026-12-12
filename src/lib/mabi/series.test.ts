import { describe, expect, it } from 'vitest';
import {
	cleanTitle,
	groupBySeries,
	seriesBase,
	seriesKey,
	seriesOf,
	SERIES_COLORS
} from './series';

// Mabi の crates/mabi/src/recommend.rs のテストと同じ例（ジャンルを渡さない分だけ違う）
describe('cleanTitle（recommend.rs の clean_title と同じ結果）', () => {
	it('印・話数・副題を落とす', () => {
		expect(cleanTitle('[新]ドラマ名 #1「始まり」[字][デ]')).toBe('ドラマ名');
		expect(cleanTitle('【連続テレビ小説】朝の物語（25）')).toBe('朝の物語');
		expect(cleanTitle('アニメ 星の旅 第3話 ～出発～')).toBe('アニメ 星の旅');
		expect(cleanTitle('アニメ 星の旅 第十二話')).toBe('アニメ 星の旅');
		expect(cleanTitle('ドキュメント７２時間▽駅の売店')).toBe('ドキュメント７２時間');
		expect(cleanTitle('「題名だけ」')).toBe('題名だけ');
		expect(cleanTitle('[字]')).toBe('');
	});
	it('映画は枠の名前でまとめない（ジャンルの代わりに枠の名前の語で見る）', () => {
		expect(cleanTitle('金曜ロードショー「山の上の家」[字]')).toBe('山の上の家');
		expect(cleanTitle('映画『海へ』')).toBe('海へ');
		expect(seriesOf('金曜ロードショー「A」').key).not.toBe(seriesOf('金曜ロードショー「B」').key);
	});
	it('枠の名前の後ろの 「」・◇', () => {
		expect(cleanTitle('韓国◇花よりおじいさん シーズン２ スペイン編 ＃１')).toBe(
			'花よりおじいさん シーズン２ スペイン編'
		);
		expect(cleanTitle('中国時代劇「月に咲く花の如く」第4話')).toBe('月に咲く花の如く');
		expect(cleanTitle('中国◇墨雨雲間 #23')).toBe('墨雨雲間');
		expect(cleanTitle('韓国◇')).toBe('韓国');
		expect(cleanTitle('検証！中国の歴史ミステリー　２「失われた王国の謎」')).toBe(
			'検証！中国の歴史ミステリー ２'
		);
		expect(cleanTitle('アニメ「星の旅」#3')).toBe('星の旅');
		expect(cleanTitle('ドラマ『海の家』第2話')).toBe('海の家');
		expect(cleanTitle('アニメ')).toBe('アニメ');
	});
});

describe('seriesBase・seriesKey', () => {
	it('シーズン・話数・頭の枠の語を落とす', () => {
		expect(seriesOf('アニメ アオアシ シーズン2(8)「高みを目指す」[字]').base).toBe('アオアシ');
		expect(seriesOf('ワカコ酒 Season5 第6夜「大衆酒場ワカオ」').base).toBe('ワカコ酒');
		expect(seriesOf('ありがとう 第4シリーズ【肝っ玉かあさん】第10話').base).toBe('ありがとう');
		expect(seriesOf('韓ドラ 女王の家 40話(全74話)').base).toBe('女王の家');
		expect(seriesOf('おいしい給食season4 第6話「トロピカる男」[字]').base).toBe('おいしい給食');
		expect(seriesBase('物語 Season 2')).toBe('物語');
		expect(seriesBase('物語シーズン2')).toBe('物語');
		expect(seriesBase('物語Ｓｅａｓｏｎ２')).toBe('物語');
		expect(seriesBase('物語第3期')).toBe('物語');
	});
	it('題名の中の数字・シーズンに似た語は落とさない', () => {
		expect(seriesBase('シーズンズ')).toBe('シーズンズ');
		expect(seriesBase('3年B組金八先生')).toBe('3年B組金八先生');
		expect(seriesBase('第三の男')).toBe('第三の男');
		expect(seriesBase('報道特集')).toBe('報道特集');
		expect(seriesKey('Star 旅 ABC')).toBe('star旅abc');
	});
	it('同じシリーズの別の回・別のシーズンは同じ鍵', () => {
		expect(seriesOf('ドラマ名 #1「始まり」').key).toBe(
			seriesOf('[終]ドラマ名　#12「終わり」[字]').key
		);
		expect(seriesOf('ワカコ酒 Season4 第1夜').key).toBe(seriesOf('ワカコ酒 Season5 第7夜').key);
	});
});

describe('groupBySeries', () => {
	// 録画の名前は 2026-12-12 の画面（録画と派生物）に出ていたもの＋架空の回
	const rec = (id: number, name: string) => ({ id, name });
	const list = [
		rec(9, '美の壺「海の恵みの玉手箱　かまぼこ」[字][再]'),
		rec(8, 'オハ！よ〜いどん　朝の会「便利グッズ作り」ゲスト：市岡元気・オダウエダ[字]'),
		rec(7, 'ニュース'),
		rec(6, '美の壺「器」[字]'),
		rec(5, 'オハ！よ〜いどん　朝の会「秋の遠足」[字]'),
		rec(4, '美の壺「灯り」[字]')
	];

	it('2 件以上のシリーズは最新の回の位置に 1 つ、中は新しい順。1 件だけのものはそのまま', () => {
		const g = groupBySeries(list);
		expect(g.map((e) => (e.kind === 'single' ? e.item.id : e.items.map((x) => x.id)))).toEqual([
			[9, 6, 4],
			[8, 5],
			7
		]);
	});

	it('見出しは回の名前の共通の頭（〜 で切った「オハ！よ」にしない）', () => {
		const g = groupBySeries(list);
		const titles = g.flatMap((e) => (e.kind === 'series' ? [e.title] : []));
		expect(titles).toEqual(['美の壺', 'オハ！よ〜いどん 朝の会']);
		const d = groupBySeries([rec(2, 'ドラマ名 #12「終わり」'), rec(1, 'ドラマ名 #1「始まり」')]);
		expect(d[0].kind === 'series' && d[0].title).toBe('ドラマ名');
	});

	it('色は鍵から決まり、表示中のまとまりどうしは 9 件まで同じ色にしない', () => {
		const only = groupBySeries(list.filter((m) => m.name.startsWith('オハ')));
		const one = only.find((e) => e.kind === 'series') as { key: string; color: string };
		expect(SERIES_COLORS).toContain(one.color);
		const many = groupBySeries(
			Array.from({ length: 9 }, (_, i) => [
				rec(i * 2, `番組${i} #2`),
				rec(i * 2 + 1, `番組${i} #1`)
			]).flat()
		);
		const colors = many.map((e) => (e.kind === 'series' ? e.color : ''));
		expect(new Set(colors).size).toBe(9);
	});
});
