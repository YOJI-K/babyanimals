// 来園レポート（会いに行ったよレポート）の受付・表示・管理
//
//   公開   GET  /visits?baby_id=…            投稿の一覧と、投稿を受け付けているか
//          GET  /visits/photo/:id            写真（公開中のものだけ）
//          GET  /visits/export               24時間以上たった公開中の文章（SSG が静的HTMLに入れる）
//          GET  /visits/status               受付の状態（合言葉が登録されているか）
//          POST /visits                      投稿（multipart/form-data）
//          POST /visits/:id/report           問題を報告 → 1件で自動非表示（運営者が確認済みのものは対象外）
//          POST /visits/:id/delete           投稿者本人の削除（投稿時に返した delete_key が必要）
//   管理   GET  /visits/admin/list           Authorization: Bearer <VISITS_ADMIN_TOKEN>
//          GET  /visits/admin/photo/:id
//          POST /visits/admin/:id            {action: "publish" | "hide" | "delete"}
//
// 表と写真置き場は service_role だけが触れる。VISITS_ADMIN_TOKEN が未登録の間は、
// 運営者が削除できないため投稿も受け付けない。

import { isRealDate, checkText, stripJpegMetadata } from './visits_check';

export interface VisitsEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE: string;
  VISITS_ENABLED?: string;            // "0" で受付も表示も止める（緊急停止）
  VISITS_REQUIRE_APPROVAL?: string;   // "1" で承認制
  VISITS_ADMIN_TOKEN?: string;        // Secret。16文字以上
  VISITS_DEV_ORIGIN?: string;         // 手元の動作確認用（本番では設定しない）
}

const SITE = 'https://zoobabies.jp';
const ORIGINS = [SITE, 'https://www.zoobabies.jp'];
const BUCKET = 'visit-photos';
const MAX_PHOTO_BYTES = 1_572_864;
const MAX_REQUEST_BYTES = MAX_PHOTO_BYTES + 20_000;
const PER_PERSON_PER_DAY = 5;
const TOTAL_PER_DAY = 200;
const CLOSED_STATUSES = new Set(['pre', 'memorial', 'hidden']);  // 公開前・訃報・非公開の子は受け付けない
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row {
  id: string; baby_id: string; nickname: string; visited_on: string | null; body: string;
  photo_path: string | null; status: 'public' | 'pending' | 'hidden'; reviewed: boolean;
  report_count: number; delete_hash: string; ip_hash: string; created_at: string;
}

class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

// ── 小さな道具 ──
function jstDay(now = Date.now()): string { return new Date(now + 9 * 3600_000).toISOString().slice(0, 10); }
function hex(buf: ArrayBuffer): string { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function sha256(s: string): Promise<string> { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); }
async function hmac(key: string, s: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(s)));
}

function sb(env: VisitsEnv, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('apikey', env.SUPABASE_SERVICE_ROLE);
  headers.set('Authorization', `Bearer ${env.SUPABASE_SERVICE_ROLE}`);
  return fetch(`${env.SUPABASE_URL}${path}`, { ...init, headers });
}
async function sbOk(res: Response, what: string): Promise<Response> {
  if (!res.ok) throw new Error(`${what}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}
async function rows<T = Row>(env: VisitsEnv, query: string): Promise<T[]> {
  return await (await sbOk(await sb(env, `/rest/v1/${query}`), 'select')).json() as T[];
}
async function count(env: VisitsEnv, query: string): Promise<number> {
  const res = await sbOk(await sb(env, `/rest/v1/visit_reports?select=id&limit=1&${query}`, { headers: { Prefer: 'count=exact' } }), 'count');
  const n = Number((res.headers.get('content-range') || '').split('/')[1]);
  if (!Number.isFinite(n)) throw new Error('count: no content-range');
  return n;
}
async function patch(env: VisitsEnv, filter: string, body: Partial<Row>): Promise<Row[]> {
  const res = await sb(env, `/rest/v1/visit_reports?${filter}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify(body),
  });
  return await (await sbOk(res, 'update')).json() as Row[];
}
async function find(env: VisitsEnv, id: string): Promise<Row> {
  const [r] = await rows(env, `visit_reports?select=*&id=eq.${id}`);
  if (!r) throw new UserError('この投稿は見つかりません。', 404);
  return r;
}
function removePhoto(env: VisitsEnv, path: string): Promise<Response> {
  return sb(env, `/storage/v1/object/${BUCKET}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [path] }),
  });
}
/** 写真 → 行 の順に消す。写真が消せなければ行を残し、もう一度削除できるようにする */
async function remove(env: VisitsEnv, r: Row): Promise<void> {
  if (r.photo_path) await sbOk(await removePhoto(env, r.photo_path), 'photo delete');
  await sbOk(await sb(env, `/rest/v1/visit_reports?id=eq.${r.id}`, { method: 'DELETE' }), 'delete');
}

function adminReady(env: VisitsEnv): boolean { return (env.VISITS_ADMIN_TOKEN || '').length >= 16; }
async function isAdmin(req: Request, env: VisitsEnv): Promise<boolean> {
  if (!adminReady(env)) return false;
  const given = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  // 一致した文字数が時間差で漏れないよう、ハッシュ同士で比べる
  return (await sha256(given)) === (await sha256(env.VISITS_ADMIN_TOKEN!));
}

/** サイトに出している公開状況（DBより新しい確認記録を反映したもの）。取れないときは DB の値だけで判断する */
async function siteStatus(babyId: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${SITE}/assets/data/visit-status.json`, { cf: { cacheTtl: 600, cacheEverything: true } } as RequestInit);
    if (!res.ok) return undefined;
    return (await res.json() as Record<string, string>)[babyId];
  } catch { return undefined; }
}
async function babyAccepts(env: VisitsEnv, babyId: string): Promise<{ ok: boolean; birthday: string | null }> {
  const [[b], site] = await Promise.all([
    rows<{ display_status: string | null; birthday: string | null }>(env, `babies?select=display_status,birthday&id=eq.${babyId}`),
    siteStatus(babyId),
  ]);
  const ok = !!b && !CLOSED_STATUSES.has(b.display_status || 'public') && !CLOSED_STATUSES.has(site || 'public');
  return { ok, birthday: b?.birthday?.slice(0, 10) || null };
}

const publicView = (r: Row) => ({
  id: r.id, nickname: r.nickname, visited_on: r.visited_on, body: r.body, has_photo: !!r.photo_path, created_at: r.created_at,
});

// ── 投稿 ──
/** Content-Length が無い送り方もあるため、読みながら上限で打ち切る */
async function readLimited(req: Request, max: number): Promise<Uint8Array> {
  const tooBig = () => new UserError('送信内容が大きすぎます。', 413);
  if (Number(req.headers.get('content-length') || 0) > max) throw tooBig();
  if (!req.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); throw tooBig(); }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

async function create(req: Request, env: VisitsEnv): Promise<unknown> {
  if (!adminReady(env)) throw new UserError('ただいま投稿の準備中です。', 503);
  const raw = await readLimited(req, MAX_REQUEST_BYTES);
  let form: FormData;
  try { form = await new Response(raw, { headers: { 'content-type': req.headers.get('content-type') || '' } }).formData(); }
  catch { throw new UserError('送信内容を読み取れませんでした。'); }

  const text = (k: string) => { const v = form.get(k) as unknown; return typeof v === 'string' ? v : ''; };
  if (text('website')) throw new UserError('投稿できませんでした。');            // 人には見えない欄（自動投稿よけ）
  if (text('agree') !== '1') throw new UserError('投稿のルールへの同意が必要です。');
  const babyId = text('baby_id').toLowerCase();
  if (!UUID.test(babyId)) throw new UserError('ページを読み込み直してください。');

  const nickname = checkText(text('nickname').trim() || '匿名', 'ニックネーム', 1, 20, false);
  const body = checkText(text('body'), 'ひとこと', 10, 400, true);
  if (nickname.error) throw new UserError(nickname.error);
  if (body.error) throw new UserError(body.error);

  const baby = await babyAccepts(env, babyId);
  if (!baby.ok) throw new UserError('この子のページでは投稿を受け付けていません。', 403);
  const visitedOn = text('visited_on') || null;
  if (visitedOn) {
    if (!isRealDate(visitedOn)) throw new UserError('行った日を確認してください。');
    if (visitedOn > jstDay()) throw new UserError('行った日に未来の日付は選べません。');
    if (baby.birthday && visitedOn < baby.birthday) throw new UserError('行った日が、この子の誕生日より前になっています。');
  }

  let photo: Uint8Array | null = null;
  const file = form.get('photo') as unknown;
  if (file && typeof file !== 'string' && (file as Blob).size > 0) {
    const blob = file as Blob;
    if (blob.size > MAX_PHOTO_BYTES) throw new UserError('写真が大きすぎます。');
    photo = stripJpegMetadata(new Uint8Array(await blob.arrayBuffer()));
    if (!photo) throw new UserError('この写真は読み取れませんでした。別の写真でお試しください。');
  }

  const day = jstDay();
  const ipHash = await hmac(env.SUPABASE_SERVICE_ROLE, `${day}|${req.headers.get('cf-connecting-ip') || 'unknown'}`);
  const since = encodeURIComponent(`${day}T00:00:00+09:00`);
  const [mine, total] = await Promise.all([
    count(env, `ip_hash=eq.${ipHash}`), count(env, `created_at=gte.${since}`),
  ]);
  if (mine >= PER_PERSON_PER_DAY) throw new UserError(`投稿は1日${PER_PERSON_PER_DAY}件までです。また明日お願いします。`, 429);
  if (total >= TOTAL_PER_DAY) throw new UserError('本日の受付は終了しました。また明日お願いします。', 429);

  const id = crypto.randomUUID();
  const deleteKey = crypto.randomUUID();
  const photoPath = photo ? `${id}.jpg` : null;
  if (photo) {
    await sbOk(await sb(env, `/storage/v1/object/${BUCKET}/${photoPath}`, {
      method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: photo,
    }), 'photo upload');
  }
  const status = env.VISITS_REQUIRE_APPROVAL === '1' ? 'pending' : 'public';
  const res = await sb(env, '/rest/v1/visit_reports', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({
      id, baby_id: babyId, nickname: nickname.value, visited_on: visitedOn, body: body.value,
      photo_path: photoPath, status, delete_hash: await sha256(deleteKey), ip_hash: ipHash,
    }),
  });
  if (!res.ok) {
    if (photoPath) await removePhoto(env, photoPath);
    await sbOk(res, 'insert');
  }
  const [row] = await res.json() as Row[];
  return { ok: true, status, delete_key: deleteKey, item: publicView(row) };
}

async function photoResponse(env: VisitsEnv, r: Row, cache: string): Promise<Response> {
  if (!r.photo_path) throw new UserError('写真はありません。', 404);
  const res = await sbOk(await sb(env, `/storage/v1/object/${BUCKET}/${r.photo_path}`), 'photo read');
  return new Response(res.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' } });
}

// ── 振り分け ──
async function admin(req: Request, env: VisitsEnv, parts: string[]): Promise<unknown> {
  if (!(await isAdmin(req, env))) throw new UserError('合言葉が違います。', 401);
  if (req.method === 'GET' && parts[0] === 'list') {
    const list = await rows<Row & { baby: { name: string | null; species: string | null } | null }>(
      env, 'visit_reports?select=*,baby:babies(name,species)&order=created_at.desc&limit=200');
    return {
      ok: true, enabled: env.VISITS_ENABLED !== '0', require_approval: env.VISITS_REQUIRE_APPROVAL === '1',
      items: list.map(r => ({ ...publicView(r), baby_id: r.baby_id, baby: r.baby, status: r.status, reviewed: r.reviewed, report_count: r.report_count })),
    };
  }
  if (req.method === 'GET' && parts[0] === 'photo') return photoResponse(env, await find(env, uuid(parts[1])), 'private, no-store');
  if (req.method === 'POST' && parts.length === 1) {
    const target = uuid(parts[0]);
    const { action } = await req.json().catch(() => ({})) as { action?: string };
    if (action === 'publish') await patch(env, `id=eq.${target}`, { status: 'public', reviewed: true });
    else if (action === 'hide') await patch(env, `id=eq.${target}`, { status: 'hidden', reviewed: false });
    else if (action === 'delete') await remove(env, await find(env, target));
    else throw new UserError('操作が正しくありません。');
    return { ok: true };
  }
  throw new UserError('見つかりません。', 404);
}

function uuid(s?: string | null): string {
  if (!s || !UUID.test(s)) throw new UserError('見つかりません。', 404);
  return s.toLowerCase();
}

async function route(req: Request, env: VisitsEnv): Promise<unknown> {
  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean).slice(1);   // "visits" の後ろ
  if (parts[0] === 'admin') return admin(req, env, parts.slice(1));  // 緊急停止中も使える

  const enabled = env.VISITS_ENABLED !== '0';
  if (req.method === 'GET') {
    if (parts.length === 0) {
      if (!enabled) return { ok: true, open: false, items: [] };
      const babyId = uuid(url.searchParams.get('baby_id'));
      const [list, baby] = await Promise.all([
        rows(env, `visit_reports?select=*&baby_id=eq.${babyId}&status=eq.public&order=created_at.desc&limit=50`),
        babyAccepts(env, babyId),
      ]);
      return { ok: true, open: baby.ok && adminReady(env), items: list.map(publicView) };
    }
    if (parts[0] === 'export') {
      if (!enabled) return { ok: true, items: [] };
      const before = encodeURIComponent(new Date(Date.now() - 24 * 3600_000).toISOString());
      const list = await rows(env, `visit_reports?select=*&status=eq.public&created_at=lt.${before}&order=created_at.desc&limit=1000`);
      return { ok: true, items: list.map(r => ({ ...publicView(r), baby_id: r.baby_id })) };
    }
    // 投稿欄が出ない原因を外から見分けるための状態（値そのものは返さない）。毎朝の健康診断も見る
    if (parts[0] === 'status') {
      const t = env.VISITS_ADMIN_TOKEN || '';
      return { ok: true, enabled, admin_token: adminReady(env) ? 'ok' : t ? 'too_short' : 'missing' };
    }
    if (parts[0] === 'photo' && enabled) {
      const r = await find(env, uuid(parts[1]));
      if (r.status !== 'public') throw new UserError('見つかりません。', 404);
      return photoResponse(env, r, 'public, max-age=60');   // 削除・非表示をすぐ効かせるため短くする
    }
  }
  if (req.method === 'POST') {
    if (!allowedOrigin(req.headers.get('origin') || '', env)) throw new UserError('このページからは操作できません。', 403);
    if (parts.length === 0) {
      if (!enabled) throw new UserError('ただいま投稿を停止しています。', 503);
      return create(req, env);
    }
    if (parts[1] === 'report') {
      const r = await find(env, uuid(parts[0]));
      await patch(env, `id=eq.${r.id}`, { report_count: r.report_count + 1 });
      const hidden = await patch(env, `id=eq.${r.id}&reviewed=is.false&status=eq.public`, { status: 'hidden' });
      return { ok: true, hidden: hidden.length > 0 };
    }
    if (parts[1] === 'delete') {
      const { key } = await req.json().catch(() => ({})) as { key?: string };
      const r = await find(env, uuid(parts[0]));
      if (!key || (await sha256(String(key))) !== r.delete_hash) throw new UserError('この端末からは削除できません。', 403);
      await remove(env, r);
      return { ok: true };
    }
  }
  throw new UserError('見つかりません。', 404);
}

function allowedOrigin(origin: string, env: VisitsEnv): boolean {
  return ORIGINS.includes(origin) || (!!env.VISITS_DEV_ORIGIN && origin === env.VISITS_DEV_ORIGIN);
}

export async function handleVisits(req: Request, env: VisitsEnv): Promise<Response> {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
  let res: Response;
  if (req.method === 'OPTIONS') res = new Response(null, { status: 204 });
  else {
    try {
      const out = await route(req, env);
      res = out instanceof Response ? out : json(out);
    } catch (e) {
      if (e instanceof UserError) res = json({ ok: false, error: e.message }, e.status);
      else { console.error('VISITS', String(e)); res = json({ ok: false, error: 'うまくいきませんでした。時間をおいてお試しください。' }, 500); }
    }
  }
  const origin = req.headers.get('origin') || '';
  res.headers.set('Vary', 'Origin');
  if (allowedOrigin(origin, env)) {
    res.headers.set('Access-Control-Allow-Origin', origin);
    res.headers.set('Access-Control-Allow-Headers', 'authorization, content-type');
    res.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.headers.set('Access-Control-Max-Age', '86400');
  }
  return res;
}
