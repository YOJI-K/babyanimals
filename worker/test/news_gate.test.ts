import test from 'node:test';
import assert from 'node:assert/strict';
import { isSpeciesFalseHit, isNewsNonBirth, outletOf, addCorroboration, outletCount, findRecentSibling, addZooGroupBaby, buildCanonicalZooMap, canonicalZoo, type CorroborationIndex, type ZooGroupBabies } from '../src/news_gate.ts';

// 2026-12-15 実データ：作ってはいけない話題
test('出生の知らせではないニュースを弾く', () => {
  for (const t of [
    '「本当に笑ってるみたい」釧路市動物園のホッキョクグマ「マルル」、誕生日に見せた表情が話題 - emogram',
    '去年生まれたマヌルネコの「ノブ」 名古屋の東山動植物園から東京の上野動物園にお引っ越し - CBCテレビ',
    '《赤ちゃんパンダの死を乗り越え、双子の誕生＆育成へ》上野動物園の担当者が語る、飼育技術向上の背景と課題 - クレアウェブ',
    '双子ホッキョクグマ仙台で誕生会 ２歳祝う、お別れ控え一足先に - 高知新聞',
    '【ファン参加型企画】フェリシモ、上野動物園のパンダ写真集が「パンダ部」より誕生 - 日本ネット経済新聞',
    '1歳になった男鹿水族館GAOのホッキョクグマ「モモ太」が139キロに - emogram',
    '【東山動植物園】マヌルネコ「ノブ」が東京・恩賜上野動物園へ 23年ぶりに誕生した3兄弟 残るは「ヤス」のみに - 日テレ',
  ]) assert.equal(isNewsNonBirth(t), true, t);
});

// 作るべき話題（実際に取りこぼしていた誕生）
test('本物の誕生ニュースは通す', () => {
  for (const t of [
    '冬が得意なアムールヒョウ 赤ちゃんが2年ぶりに誕生 体長70センチ…順調に成長中！旭山動物園 - 日テレNEWS NNN',
    '群馬・桐生市の動物園 レッサーパンダの赤ちゃん誕生 １９日から一般公開 (群馬テレビ) - Yahoo!ニュース',
    '「人生で初めて二度見」ケープハイラックスの赤ちゃん2匹誕生 城山動物園で待望の“初繁殖”',
    '6年ぶり！多摩動物公園にオランウータンの赤ちゃん誕生 - ウォーカープラス',
  ]) assert.equal(isNewsNonBirth(t), false, t);
});

test('媒体名を取り出す（転載は元の媒体）', () => {
  assert.equal(outletOf('旭山動物園で誕生 - HTB 北海道テレビ'), 'HTB北海道テレビ');
  assert.equal(outletOf('レッサーパンダ赤ちゃん2匹公開 (毎日新聞) - Yahoo!ニュース'), '毎日新聞');
  assert.equal(outletOf('レッサーパンダ赤ちゃん2匹公開（毎日新聞） - Yahoo!ニュース'), '毎日新聞');
  assert.equal(outletOf('媒体名のないタイトル'), '');
});

test('裏付け：同じ媒体の重複は1と数える／別媒体なら2', () => {
  const idx: CorroborationIndex = new Map();
  const d = '2026-11-18T00:00:00Z';
  addCorroboration(idx, 'z1', 'レッサーパンダ', 'A - 毎日新聞', d);
  addCorroboration(idx, 'z1', 'レッサーパンダ', 'B (毎日新聞) - Yahoo!ニュース', d);
  assert.equal(outletCount(idx, 'z1', 'レッサーパンダ', d), 1);
  addCorroboration(idx, 'z1', 'シセンレッサーパンダ', 'C - 東京新聞', '2026-11-20T00:00:00Z'); // 種グループで合算
  assert.equal(outletCount(idx, 'z1', 'レッサーパンダ', d), 2);
  assert.equal(outletCount(idx, 'z2', 'レッサーパンダ', d), 0);
  // 日付が離れた報道は数えない（2年前の記事の再配信と今の記事を足さない）
  assert.equal(outletCount(idx, 'z1', 'レッサーパンダ', '2024-11-18T00:00:00Z'), 0);
});

test('同じ園・種の最近の子へ紐付け（1年以内 or 誕生日不明）', () => {
  const idx: ZooGroupBabies = new Map();
  const now = new Date('2026-12-15').getTime();
  addZooGroupBaby(idx, 'z1', 'ボルネオオランウータン', 'old', '2020-01-01');
  assert.equal(findRecentSibling(idx, 'z1', 'オランウータン', now), null);
  addZooGroupBaby(idx, 'z1', 'ボルネオオランウータン', 'new', '2026-03-10');
  assert.equal(findRecentSibling(idx, 'z1', 'オランウータン', now), 'new');
  addZooGroupBaby(idx, 'z2', 'レッサーパンダ', 'nobday', null);
  assert.equal(findRecentSibling(idx, 'z2', 'レッサーパンダ', now), 'nobday');
});

test('重複zoo行は公式サイトのソースが多い方へ寄せる', () => {
  const zoos = [
    { id: 'short', name: 'ズーラシア' },
    { id: 'long', name: 'よこはま動物園ズーラシア' },
    { id: 'ueno', name: '上野動物園' },
    { id: 'onshi', name: '恩賜上野動物園' },
    { id: 'solo', name: '旭山動物園' },
  ];
  const m = buildCanonicalZooMap(zoos, new Map([['long', 2], ['ueno', 1]]));
  assert.equal(canonicalZoo(m, 'short'), 'long');
  assert.equal(canonicalZoo(m, 'onshi'), 'ueno');
  assert.equal(canonicalZoo(m, 'ueno'), 'ueno');
  assert.equal(canonicalZoo(m, 'solo'), 'solo');
  assert.equal(canonicalZoo(m, null), null);
});

test('種名の取り違えを見抜く', () => {
  assert.equal(isSpeciesFalseHit('姫路セントラルパークで35年ぶり、ゾウの赤ちゃん誕生 - 47NEWS', 'トラ'), true);
  assert.equal(isSpeciesFalseHit('「ウシ科最大級」の赤ちゃんが誕生…サイズ発表 アドベンチャーワールド', 'サイ'), true);
  assert.equal(isSpeciesFalseHit('レッサ－パンダの赤ちゃん2頭生まれる 桐生が岡動物園', 'ジャイアントパンダ'), true);
  assert.equal(isSpeciesFalseHit('姫路セントラルパークでトラの赤ちゃん誕生', 'トラ'), false);
  assert.equal(isSpeciesFalseHit('シロクマの赤ちゃん誕生', 'ホッキョクグマ'), false);
  assert.equal(isSpeciesFalseHit('インドサイの赤ちゃん誕生', 'サイ'), false);
});
