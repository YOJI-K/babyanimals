import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRealDate, checkText, stripJpegMetadata } from '../src/visits_check.ts';

const body = (s: string) => checkText(s, 'ひとこと', 10, 400, true).error;

test('普通の感想は通る', () => {
  for (const s of [
    '10時半ごろ、お母さんのそばで元気に歩いていました！',
    '2026/12/20 の 11:00〜12:30 に会えました。300円のガチャも楽しい',
    '寒くて死ぬかと思ったけど、赤ちゃんは元気でした',
    'トンネルのラインに沿って歩いていました👨‍👩‍👧',
    '10:30-11:15に見ました。1200人くらい並んでいたかも',
  ]) assert.equal(body(s), undefined, s);
});
test('URL・連絡先・使えない言葉は断る', () => {
  for (const s of [
    'くわしくは https://site.example を見てね', 'ｓａｍｐｌｅ．ｃｏｍ で検索してください', 'www.sample で検索してみてください',
    '連絡は @abc_def までお願いします', 'LINE ID: abcdefg で連絡してね',
    '電話は 090-0000-0000 までどうぞ', '電話は０９０００００００００までどうぞ', 'おまえなんか死ねばいいのに、本当に',
  ]) assert.ok(body(s), s);
});
test('長さは見た目の文字数で数え、見えない文字は除く', () => {
  assert.ok(body('みじかい'));
  assert.ok(body('あ'.repeat(401)));
  assert.equal(body('あ'.repeat(400)), undefined);
  assert.ok(body('\u200b'.repeat(20)));
  assert.equal(checkText('た\nろう', 'ニックネーム', 1, 20, false).value, 'た ろう');
});
test('日付', () => {
  assert.ok(isRealDate('2026-12-31'));
  assert.ok(!isRealDate('2026-02-30'));
  assert.ok(!isRealDate('12/31'));
});

const seg = (m: number, data: number[]) => [0xff, m, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
const text = (s: string) => [...new TextEncoder().encode(s)];
const sof = seg(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]);
const scan = [...seg(0xda, [1, 1, 0, 0, 63, 0]), 1, 0xff, 0x00, 2, 0xff, 0xd0, 3];
const jpeg = (...mid: number[][]) => new Uint8Array([0xff, 0xd8, ...mid.flat(), 0xff, 0xd9]);

test('位置情報・コメント・末尾のデータを除き、画素はそのまま', () => {
  const src = new Uint8Array([...jpeg(seg(0xe1, text('Exif GPS')), seg(0xfe, text('memo')), sof, scan, seg(0xe1, text('GPS2')), scan), ...text('GPS3')]);
  assert.deepEqual(stripJpegMetadata(src), jpeg(sof, scan, scan));
});
test('壊れたもの・JPEG以外・大きすぎるものは断る', () => {
  assert.equal(stripJpegMetadata(new Uint8Array(text('<svg onload=1>'))), null);
  assert.equal(stripJpegMetadata(jpeg(sof)), null);
  assert.equal(stripJpegMetadata(jpeg(sof, scan).slice(0, -2)), null);
  assert.equal(stripJpegMetadata(jpeg(seg(0xc0, [8, 0x20, 0, 0x20, 0, 1, 1, 0x11, 0]), scan)), null);
});
