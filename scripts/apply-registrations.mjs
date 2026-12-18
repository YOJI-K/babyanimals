// 日次調査（PROP-20261218-01）の登録ファイルを本番DBに反映する。
// GitHub Actions（apply-registrations.yml）からだけ実行する。書き込み鍵は GitHub Secrets の
// SUPABASE_SERVICE_ROLE_KEY。Claude（予約タスク）は登録ファイルを置くだけで、鍵には触れない。
//
// 使い方: node scripts/apply-registrations.mjs data/registrations/2026-12-18.json [...]
//         --dry-run を付けると、検証だけして書き込まない（鍵なしで動く）。
//
// 登録ファイルの形式（docs/research/GUIDE.md に詳しい説明）:
// { "operations": [
//   { "op": "insert_baby", "id": "UUID", "baby": { "name": ..., "species": ..., "zoo_id": ..., ... },
//     "evidence_url": "公式発表のURL", "reason": "一言" },
//   { "op": "update_baby", "id": "UUID", "set": { "name": ..., ... }, "evidence_url": "...", "reason": "..." }
// ] }
// insert は id を固定して upsert するので、同じファイルを何度流しても二重登録にならない。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SSG = fs.readFileSync(path.join(ROOT, 'scripts', 'ssg.js'), 'utf-8');
const SUPABASE_URL = (SSG.match(/https:\/\/[a-z0-9]+\.supabase\.co/) || [])[0];
const ANON = (SSG.match(/eyJ[A-Za-z0-9_.-]+/) || [])[0];

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const files = args.filter(a => !a.startsWith('--'));
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!DRY && !KEY) { console.error('SUPABASE_SERVICE_ROLE_KEY が未設定です'); process.exit(1); }

// 書いてよい列。ここにない列は拒否する（id・created_at・x_posted_at などは触らない）
const COLUMNS = new Set(['name', 'species', 'birthday', 'zoo_id', 'thumbnail_url', 'display_status', 'name_status',
  'public_date', 'naming_url', 'naming_deadline', 'editorial_note', 'family']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DISPLAY = new Set(['public', 'pre', 'hidden']);
const NAME_STATUS = new Set(['confirmed', 'provisional']); // DBで使っている値（名前未定=provisional）

async function rest(method, p, body, extra = {}) {
  const key = KEY || ANON;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${p}`, {
    method,
    // 新形式の鍵（sb_secret_...）は apikey ヘッダーだけで送る。旧形式（JWT）は Authorization にも入れる
    headers: { apikey: key, ...(key.startsWith('sb_') ? {} : { Authorization: `Bearer ${key}` }), 'Content-Type': 'application/json', ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p.split('?')[0]} HTTP ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function checkFields(obj, errs, where) {
  for (const k of Object.keys(obj)) if (!COLUMNS.has(k)) errs.push(`${where}: 書けない列 ${k}`);
  for (const k of ['birthday', 'public_date', 'naming_deadline'])
    if (obj[k] != null && !DATE.test(obj[k])) errs.push(`${where}: ${k} は YYYY-MM-DD で（${obj[k]}）`);
  if (obj.zoo_id != null && !UUID.test(obj.zoo_id)) errs.push(`${where}: zoo_id がUUIDでない`);
  if (obj.display_status != null && !DISPLAY.has(obj.display_status)) errs.push(`${where}: display_status=${obj.display_status}`);
  if (obj.name_status != null && !NAME_STATUS.has(obj.name_status)) errs.push(`${where}: name_status=${obj.name_status}`);
  if (obj.birthday && obj.birthday > new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10)) errs.push(`${where}: 誕生日が未来`);
}

let failed = 0, applied = 0;
const zooIds = new Set((await rest('GET', 'zoos?select=id')).map(z => z.id));

for (const file of files) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const ops = doc.operations || [];
  console.log(`## ${path.basename(file)}：${ops.length}件`);
  for (const [i, op] of ops.entries()) {
    const where = `${path.basename(file)}#${i + 1}`;
    const errs = [];
    if (!UUID.test(op.id || '')) errs.push(`${where}: id がUUIDでない`);
    if (!/^https?:\/\//.test(op.evidence_url || '')) errs.push(`${where}: evidence_url（公式発表のURL）が必須`);
    if (op.op === 'insert_baby') {
      const b = op.baby || {};
      checkFields(b, errs, where);
      for (const k of ['species', 'zoo_id', 'editorial_note']) if (!b[k]) errs.push(`${where}: insert には ${k} が必須`);
      if (b.zoo_id && !zooIds.has(b.zoo_id)) errs.push(`${where}: zoo_id がDBにない`);
    } else if (op.op === 'update_baby') {
      const s = op.set || {};
      if (!Object.keys(s).length) errs.push(`${where}: set が空`);
      checkFields(s, errs, where);
      if (s.zoo_id && !zooIds.has(s.zoo_id)) errs.push(`${where}: zoo_id がDBにない`);
    } else errs.push(`${where}: 未知の op ${op.op}`);

    if (errs.length) { errs.forEach(e => console.log(`  ✗ ${e}`)); failed++; continue; }
    const label = `${op.op} ${(op.baby || op.set).name || ''} ${(op.baby || {}).species || ''}`.trim();
    if (DRY) { console.log(`  ✓ (dry) ${label}｜${op.reason || ''}`); applied++; continue; }
    try {
      if (op.op === 'insert_baby') {
        await rest('POST', 'babies?on_conflict=id', [{ id: op.id, ...op.baby }],
          { Prefer: 'resolution=merge-duplicates,return=minimal' });
      } else {
        const rows = await rest('PATCH', `babies?id=eq.${op.id}`, op.set, { Prefer: 'return=representation' });
        if (!rows || !rows.length) throw new Error('該当する赤ちゃんがいない');
      }
      console.log(`  ✓ ${label}｜${op.reason || ''}`);
      applied++;
    } catch (e) { console.log(`  ✗ ${where}: ${e.message}`); failed++; }
  }
}
console.log(`\n反映 ${applied}件・失敗 ${failed}件`);
if (failed) process.exit(1);
