// worker/src/news_gate.ts
// 2026-12-15 毎日の処理の見直し：GoogleNews 由来の誕生記事を「取りこぼさず、でも誤登録しない」ための純関数群。
//
// 背景（実測 12/1〜12/15）：resolve は351回動いて新規作成1頭。
//   原因＝scoreForCreate が「ソースに紐付いた zoo_id」しか見ておらず、広域の GoogleNews 検索から来た記事
//   （zoo_id=null）はタイトルから園を特定できても点数2で作成に届かなかった。
//   実害＝桐生が岡のレッサーパンダ双子・旭山のアムールヒョウ等、全国ニュースになった誕生が未登録。
// 一方で、単純に点数を上げると「去年生まれの子の引っ越し」「誕生日の話題」「特集記事」も作ってしまう（実データで確認）。
// → ①出生ではない話題の除外を広げる ②別々の2媒体以上が同じ園・同じ種を報じていること（裏付け）を条件にする
//   ③同じ園・同じ種の子が直近1年にいれば作らずに紐付ける（命名記事の紐付けもこれで効く）。

import { zooSpeciesKey } from './resolve_dedup.ts';

// ---------------------------------------------------------------
// 1) 出生の知らせではない話題（create_guard の isNonBirthStory を補う、ニュース向けの追加分）
// ---------------------------------------------------------------
const NEWS_NON_BIRTH: RegExp[] = [
  /誕生日/,                                   // 「誕生日に見せた表情」「誕生日プレゼント」
  /(去年|昨年|一昨年|\d{4}\s*年)\s*(に)?\s*生まれ/, // 「去年生まれたマヌルネコ」＝過去の個体の話題
  /(引っ越し|お引越し|引越し|転出|移動|旅立|お別れ|来園|移籍)/, // 個体の移動
  /(動物園|動植物園|動物公園|水族館)へ(?!の)/,                // 「◯◯動物園へ」＝移動の話題
  /(死亡|死ん|亡くな|訃報|死去)/,
  /\d{1,2}\s*(歳|才)(に|を迎え|の)/,           // 「1歳になった」「20歳の」
  /(担当者が語る|舞台裏|インタビュー|コラム|特集|まとめ|ランキング)/, // 解説・特集記事
  /(グッズ|スニーカー|コラボ|ぬいぐるみ|鉛筆|家電|メニュー|写真集|書籍|絵本|商品|招き猫|×)/, // 商品・企画の「誕生」
];

export function isNewsNonBirth(title?: string | null): boolean {
  const t = title || '';
  return NEWS_NON_BIRTH.some(re => re.test(t));
}

// ---------------------------------------------------------------
// 1b) 種名の取り違え（タイトルの別の単語の一部に種名が含まれていただけ）
//     実データ：「姫路セン「トラ」ルパーク」→トラ、「「サイ」ズ発表」→サイ、「レッサ－パンダ（全角ダッシュ）」→ジャイアントパンダ
// ---------------------------------------------------------------
const FALSE_SPECIES_WORDS = ['セントラル', 'トラック', 'トラベル', 'トラスト', 'ウルトラ', 'オーケストラ', 'エクストラ', 'イラスト', 'トランプ', 'サイズ', 'サイト', 'サイン', 'サイクル', 'カバー', 'カバン', 'ゾウリ', 'クマモン'];

export function isSpeciesFalseHit(title?: string | null, species?: string | null): boolean {
  const t = title || '';
  const sp = species || '';
  if (!t || !sp) return false;
  if (sp === 'ジャイアントパンダ' && /レッサ.?パンダ/.test(t) && !/ジャイアント|大熊猫/.test(t)) return true;
  if (!t.includes(sp)) return false;           // 別名から決まった種は判断しない
  let rest = t;
  for (const w of FALSE_SPECIES_WORDS) rest = rest.split(w).join('');
  return !rest.includes(sp);
}

// ---------------------------------------------------------------
// 2) 媒体名（GoogleNews のタイトル末尾「 - 媒体名」）
// ---------------------------------------------------------------
export function outletOf(title?: string | null): string {
  const t = (title || '').trim();
  const i = t.lastIndexOf(' - ');
  if (i < 0) return '';
  let o = t.slice(i + 3).trim();
  // 「(毎日新聞) - Yahoo!ニュース」のような転載は元の媒体名を採る
  const m = t.slice(0, i).match(/[（(]([^（）()]{2,20})[）)]\s*$/);
  if (/yahoo|ｄメニュー|dメニュー|au web|infoseek|livedoor|ライブドア|goo|excite|msn|smartnews/i.test(o) && m) o = m[1];
  return o.replace(/\s+/g, '').slice(0, 40);
}

// ---------------------------------------------------------------
// 3) 裏付け：同じ(園・種グループ)を何媒体が報じたか
// ---------------------------------------------------------------
export type CorroborationIndex = Map<string, Array<{ outlet: string; t: number }>>;

export const CORROBORATION_WINDOW_DAYS = 21; // 記事の日付の前後21日以内に報じた媒体を数える

export function addCorroboration(idx: CorroborationIndex, zooId: string, species: string, title: string, publishedAt?: string | null): void {
  const o = outletOf(title);
  if (!o) return;
  const t = publishedAt ? new Date(publishedAt).getTime() : NaN;
  if (!Number.isFinite(t)) return;
  const k = zooSpeciesKey(zooId, species);
  if (!idx.has(k)) idx.set(k, []);
  idx.get(k)!.push({ outlet: o, t });
}

/** atIso の前後 CORROBORATION_WINDOW_DAYS 日以内に、同じ(園・種グループ)を報じた媒体の数 */
export function outletCount(idx: CorroborationIndex, zooId: string, species: string, atIso?: string | null): number {
  const arr = idx.get(zooSpeciesKey(zooId, species)) || [];
  const at = atIso ? new Date(atIso).getTime() : Date.now();
  const w = CORROBORATION_WINDOW_DAYS * 86400000;
  const set = new Set<string>();
  for (const x of arr) if (Math.abs(x.t - at) <= w) set.add(x.outlet);
  return set.size;
}

export const MIN_OUTLETS = 2;        // 新しい誕生として作るのに必要な媒体数
export const MIN_OUTLETS_STALE = 3;  // 同じ園・種に前年以前の誕生記事があるとき（再配信の疑い）

// ---------------------------------------------------------------
// 4) 同じ園・同じ種の「最近の子」（直近 LINK_WINDOW_DAYS 日以内に生まれた子、誕生日不明の子）
// ---------------------------------------------------------------
export const LINK_WINDOW_DAYS = 365;

export type ZooGroupBabies = Map<string, Array<{ id: string; birthday: string | null }>>;

export function addZooGroupBaby(idx: ZooGroupBabies, zooId: string, species: string, id: string, birthday: string | null): void {
  const k = zooSpeciesKey(zooId, species);
  if (!idx.has(k)) idx.set(k, []);
  idx.get(k)!.push({ id, birthday });
}

/** 直近1年以内に生まれた（または誕生日不明の）同じ園・種の子。1頭だけなら id、0頭なら null、複数なら最新の子 */
export function findRecentSibling(idx: ZooGroupBabies, zooId: string, species: string, nowMs: number): string | null {
  const arr = idx.get(zooSpeciesKey(zooId, species)) || [];
  const since = nowMs - LINK_WINDOW_DAYS * 86400000;
  const hits = arr.filter(b => !b.birthday || new Date(b.birthday).getTime() >= since);
  if (!hits.length) return null;
  hits.sort((a, b) => (b.birthday || '9999').localeCompare(a.birthday || '9999'));
  return hits[0].id;
}

// ---------------------------------------------------------------
// 5) 重複 zoo 行の正規化（「ズーラシア」と「よこはま動物園ズーラシア」など）
//    名前が他方に含まれる組は、公式サイトのソースが多い方（同数なら長い名前）に寄せる。
// ---------------------------------------------------------------
function normName(s: string): string {
  return (s || '').replace(/[\s（）()・]/g, '');
}

export function buildCanonicalZooMap(zoos: Array<{ id: string; name: string }>, siteSourceCount: Map<string, number>): Map<string, string> {
  const map = new Map<string, string>();
  const list = zoos.filter(z => z?.id && normName(z.name).length >= 4);
  const score = (z: { id: string; name: string }) => (siteSourceCount.get(z.id) || 0) * 1000 + normName(z.name).length;
  for (const a of list) {
    let best = a;
    for (const b of list) {
      if (a.id === b.id) continue;
      const na = normName(a.name), nb = normName(b.name);
      if (!(nb.includes(na) || na.includes(nb))) continue;
      if (score(b) > score(best)) best = b;
    }
    if (best.id !== a.id) map.set(a.id, best.id);
  }
  return map;
}

export function canonicalZoo(map: Map<string, string>, zooId: string | null): string | null {
  if (!zooId) return zooId;
  return map.get(zooId) || zooId;
}
