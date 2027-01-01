// 毎朝の健康診断（PROP-20261216-01 段階1-④）
// 「処理が成功したか」ではなく「結果が出ているか」を見る。異常があれば exit 1 → GitHub Actions が失敗表示＋通知。
// 読み取りだけなので公開用（anon）キーで動く。秘密情報は不要。

import fs from 'node:fs';

const SSG = fs.readFileSync(new URL('./ssg.js', import.meta.url), 'utf-8');
const SUPABASE_URL = (SSG.match(/https:\/\/[a-z0-9]+\.supabase\.co/) || [])[0];
const ANON = (SSG.match(/eyJ[A-Za-z0-9_.-]+/) || [])[0];
if (!SUPABASE_URL || !ANON) { console.error('::error::Supabase の接続情報が ssg.js から読めません'); process.exit(1); }

const H = { apikey: ANON, Authorization: `Bearer ${ANON}` };
const get = async (path) => {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: H });
  if (!r.ok) throw new Error(`${path.split('?')[0]} HTTP ${r.status}`);
  return r.json();
};
const hoursAgo = (iso) => (Date.now() - new Date(iso).getTime()) / 36e5;
const since = (h) => new Date(Date.now() - h * 36e5).toISOString();

const problems = [];   // 🔴 失敗扱い
const notes = [];      // 🟡 参考
const lines = [];

// 1) 各処理が「直近で成功しているか」
const JOBS = [
  // 2026-12-18 PROP-20261218-01：赤ちゃんの自動登録（resolve / name_fill）は停止。登録は日次調査が行う。
  // GoogleNews（GitHub Actions）は定時実行が飛ばされやすく、日次調査の補助素材なので24時間に緩める。
  { job: 'news(actions)->events+news_items', label: 'GoogleNews取得（GitHub Actions）', maxH: 24 },
  { job: 'news->events+news_items', label: 'YouTube/RSS取得（Worker）', maxH: 3 },
  { job: 'site->events(filtered)', label: '公式サイト巡回（Worker）', maxH: 3 },
];
const logs = await get(`crawl_logs?select=job,started_at,ok,total,skipped,error&started_at=gte.${since(24)}&order=started_at.desc&limit=2000`);
for (const j of JOBS) {
  const rows = logs.filter((r) => r.job === j.job);
  const lastOk = rows.find((r) => r.ok);
  const runs = rows.length;
  const errRuns = rows.filter((r) => r.error).length;
  if (!lastOk) problems.push(`${j.label}：24時間成功なし（実行${runs}回）`);
  else if (hoursAgo(lastOk.started_at) > j.maxH) problems.push(`${j.label}：最後の成功が${hoursAgo(lastOk.started_at).toFixed(1)}時間前`);
  lines.push(`- ${j.label}：24時間で${runs}回、うち一部失敗${errRuns}回、最終成功 ${lastOk ? lastOk.started_at.slice(0, 16) + 'Z' : 'なし'}`);
  if (j.job.startsWith('news(actions)') && runs < 8) notes.push(`GoogleNews取得の実行回数が少ない（24時間で${runs}回）。GitHubの定時実行が飛ばされている可能性`);
}

// 2) 取得元ごとの巡回が止まっていないか（last_checked が古いもの）
const sources = await get('sources?select=kind,url,last_checked&enabled=eq.true&limit=1000');
for (const kind of ['googlenews', 'youtube', 'site']) {
  const list = sources.filter((s) => s.kind === kind);
  const stale = list.filter((s) => !s.last_checked || hoursAgo(s.last_checked) > 24);
  lines.push(`- 取得元 ${kind}：${list.length}本、24時間以上未巡回 ${stale.length}本`);
  if (list.length && stale.length / list.length > 0.3) (kind === 'googlenews' ? notes : problems).push(`取得元 ${kind} の${stale.length}/${list.length}本が24時間以上未巡回`);
}

// 3) 誕生の知らせが入ってきているか
const ev7 = await get(`baby_events?select=id&signal_birth=eq.true&created_at=gte.${since(24 * 7)}&limit=5000`);
const babies7 = await get(`babies?select=id,name,species,created_at&created_at=gte.${since(24 * 7)}&limit=500`);
lines.push(`- 直近7日：誕生関連の記事 ${ev7.length}件、新しく登録された赤ちゃん ${babies7.length}頭`);
if (ev7.length === 0) problems.push('直近7日、誕生関連の記事が1件も入っていない');
if (babies7.length === 0) notes.push('直近7日、新しく登録された赤ちゃんがゼロ（季節要因でなければ見落としの疑い）');

// 3.5) 日次調査（予約タスク）が動いているか：data/research/ に36時間以内の報告があること
{
  const dir = new URL('../data/research/', import.meta.url);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort() : [];
  const last = files.at(-1);
  const ageH = last ? (Date.now() - new Date(last.slice(0, 10) + 'T18:00:00+09:00').getTime()) / 36e5 : Infinity;
  lines.push(`- 日次調査：最新の報告 ${last || 'なし'}`);
  if (ageH > 36) problems.push(`日次調査の報告が36時間以上出ていない（最新 ${last || 'なし'}）`);
}

// 3.6) 週1回の「今週の赤ちゃんニュース」（/weekly/）が毎週出ているか
{
  const f = new URL('../data/weekly-news.json', import.meta.url);
  const today = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
  const dates = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf-8')).issues.filter((i) => i.date <= today && i.items?.length).map((i) => i.date).sort() : [];
  const last = dates.at(-1);
  lines.push(`- 今週の赤ちゃんニュース：最新号 ${last || 'なし'}`);
  if (!last || Date.parse(today) - Date.parse(last) > 8 * 864e5) problems.push(`今週の赤ちゃんニュースが8日以上更新されていない（最新号 ${last || 'なし'}）`);
}

// 4) 本番サイトが見えているか
try {
  const top = await fetch('https://zoobabies.jp/', { redirect: 'follow' });
  const sm = await fetch('https://zoobabies.jp/sitemap-v2.xml');
  const urls = sm.ok ? ((await sm.text()).match(/<loc>/g) || []).length : 0;
  lines.push(`- サイト：トップ HTTP ${top.status}、サイトマップ ${urls}件`);
  if (!top.ok) problems.push(`トップページが HTTP ${top.status}`);
  if (urls < 80) problems.push(`サイトマップの件数が少ない（${urls}件）`);
} catch (e) {
  problems.push(`サイトに接続できない：${String(e).slice(0, 80)}`);
}

// 5) 来園レポートの投稿欄が閉じていないか（閉じるとページから静かに消えるため）
try {
  const r = await fetch('https://babyanimals-worker.co-az-mu.workers.dev/visits/status');
  const s = await r.json();
  lines.push(`- 来園レポート：受付 ${s.enabled ? 'あり' : '停止中'}、管理用の合言葉 ${s.admin_token}`);
  if (!r.ok || !s.ok) problems.push(`来園レポートの受付が応答しない（HTTP ${r.status}）`);
  else if (s.enabled && s.admin_token !== 'ok') problems.push(`来園レポートの投稿欄が閉じている（合言葉 VISITS_ADMIN_TOKEN が${s.admin_token === 'missing' ? '未登録' : '16文字未満'}）`);
} catch (e) {
  problems.push(`来園レポートの受付に接続できない：${String(e).slice(0, 80)}`);
}

console.log('## 健康診断 ' + new Date().toISOString().slice(0, 16) + 'Z');
console.log(lines.join('\n'));
for (const n of notes) console.log(`::warning::${n}`);
for (const p of problems) console.log(`::error::${p}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `## 健康診断\n\n${problems.length ? '🔴 ' + problems.join('\n🔴 ') + '\n\n' : '🟢 異常なし\n\n'}${notes.map((n) => '🟡 ' + n).join('\n')}\n\n${lines.join('\n')}\n`);
}
process.exit(problems.length ? 1 : 0);
