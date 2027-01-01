// 赤ちゃんページの閲覧数（トップの「赤ちゃんランキング」の元データ）
//
//   POST /rank/view    本文は赤ちゃんの番号   1回ぶん数える（zoobabies.jp のページ・日本からの閲覧だけ）
//   GET  /rank/export  直近28日間の合計（SSG が読む）
//
// 保存するのは「日付・赤ちゃんの番号・回数」だけ。IPアドレスや端末の情報は保存しない。
// 本番DB（Supabase）は使わず、Cloudflare の Durable Object に置く。

const ORIGINS = ['https://zoobabies.jp', 'https://www.zoobabies.jp'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WINDOW_DAYS = 28;
const MAX_BABIES_PER_DAY = 2000;   // でたらめな番号を大量に送られても表を膨らませない

/** now から n 日前の日付（日本時間） */
export function jstDay(now: number, n = 0): string {
  return new Date(now + 9 * 3600_000 - n * 86400_000).toISOString().slice(0, 10);
}

interface Sql { exec(query: string, ...args: unknown[]): { toArray(): any[] } }

export class RankStore {
  private sql: Sql;
  constructor(sql: Sql) {
    this.sql = sql;
    sql.exec('CREATE TABLE IF NOT EXISTS views (day TEXT NOT NULL, baby_id TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, baby_id)) WITHOUT ROWID');
  }
  add(babyId: string, now: number): void {
    const day = jstDay(now);
    const hit = this.sql.exec('UPDATE views SET n = n + 1 WHERE day = ? AND baby_id = ? RETURNING n', day, babyId).toArray();
    if (hit.length) return;
    const [{ c }] = this.sql.exec('SELECT COUNT(*) AS c FROM views WHERE day = ?', day).toArray();
    if (c < MAX_BABIES_PER_DAY) this.sql.exec('INSERT INTO views (day, baby_id, n) VALUES (?, ?, 1)', day, babyId);
  }
  /** 昨日までの28日間。since は記録がある最初の日（たまり具合の判断に使う） */
  totals(now: number) {
    const from = jstDay(now, WINDOW_DAYS), to = jstDay(now, 1);
    this.sql.exec('DELETE FROM views WHERE day < ?', from);
    const rows = this.sql.exec('SELECT baby_id, SUM(n) AS n FROM views WHERE day BETWEEN ? AND ? GROUP BY baby_id ORDER BY n DESC', from, to).toArray();
    const [{ since }] = this.sql.exec('SELECT MIN(day) AS since FROM views').toArray();
    return { ok: true, from, to, since: since ?? null, views: Object.fromEntries(rows.map(r => [r.baby_id, r.n])) };
  }
}

export class RankCounter {
  private store: RankStore;
  constructor(state: DurableObjectState) { this.store = new RankStore(state.storage.sql as unknown as Sql); }
  async fetch(req: Request): Promise<Response> {
    if (req.method === 'POST') { this.store.add(await req.text(), Date.now()); return new Response(null, { status: 204 }); }
    return Response.json(this.store.totals(Date.now()));
  }
}

export interface RankEnv { RANK?: DurableObjectNamespace }

/** 数えてよい閲覧なら赤ちゃんの番号を返す。自動巡回の多い海外からの分は入れない */
export function countable(origin: string | null, country: unknown, body: string): string | null {
  if (!ORIGINS.includes(origin || '') || country !== 'JP') return null;
  const id = body.trim().toLowerCase();
  return UUID.test(id) ? id : null;
}

export async function handleRank(req: Request, env: RankEnv): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (!env.RANK) return new Response('not ready', { status: 503 });
  const counter = env.RANK.get(env.RANK.idFromName('views'));
  if (req.method === 'GET' && pathname === '/rank/export') {
    const res = await counter.fetch('https://rank/');
    return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }
  if (req.method === 'POST' && pathname === '/rank/view') {
    const id = countable(req.headers.get('origin'), (req as any).cf?.country, (await req.text()).slice(0, 64));
    if (id) await counter.fetch('https://rank/', { method: 'POST', body: id });
    return new Response(null, { status: 204 });   // 数えたかどうかは返さない
  }
  return new Response('not found', { status: 404 });
}
