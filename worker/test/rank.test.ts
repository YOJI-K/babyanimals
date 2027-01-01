import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { RankStore, countable, jstDay } from '../src/rank.ts';

const A = '6c2406df-3ecd-4661-9097-ddba8e63e155', B = '4b2944bd-aa48-4b8b-9560-bcc676edd992';
const DAY = 86400_000, T = Date.parse('2027-02-01T03:00:00Z');
function store() {
  const db = new DatabaseSync(':memory:');
  return new RankStore({ exec: (q: string, ...a: any[]) => { const rows = db.prepare(q).all(...a); return { toArray: () => rows }; } });
}

test('日付は日本時間で区切る', () => {
  assert.equal(jstDay(Date.parse('2027-01-31T15:00:00Z')), '2027-02-01');
  assert.equal(jstDay(Date.parse('2027-01-31T14:59:00Z')), '2027-01-31');
});

test('昨日までの28日間を合計し、今日と古い日は入れない', () => {
  const s = store();
  s.add(A, T - 30 * DAY);
  s.add(A, T - 28 * DAY);
  s.add(A, T - DAY); s.add(A, T - DAY); s.add(B, T - DAY);
  s.add(B, T); s.add(B, T);
  const r = s.totals(T);
  assert.deepEqual({ ...r.views }, { [A]: 3, [B]: 1 });
  assert.equal(r.from, '2027-01-04'); assert.equal(r.to, '2027-01-31'); assert.equal(r.since, '2027-01-04');
});

test('記録がないときも空で返す', () => {
  const r = store().totals(T);
  assert.deepEqual(r.views, {}); assert.equal(r.since, null);
});

test('サイトのページ・日本からの閲覧だけを数える', () => {
  const site = 'https://zoobabies.jp';
  assert.equal(countable(site, 'JP', A.toUpperCase()), A);
  assert.equal(countable('https://example.com', 'JP', A), null);
  assert.equal(countable(null, 'JP', A), null);
  assert.equal(countable(site, 'US', A), null);
  assert.equal(countable(site, 'JP', 'x'), null);
});
