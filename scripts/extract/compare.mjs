// 答え合わせ：AI抽出（data/extractions/*.jsonl）と、今の仕組みが作ったDBの状態を突き合わせてレポートを書く。
//   node scripts/extract/compare.mjs            … 全期間を集計し report-<今日>.md を出力
import fs from 'node:fs';
import path from 'node:path';
import { sb, DATA_DIR, readJsonl, jstDate } from './lib.mjs';

const files = fs.readdirSync(DATA_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
const rows = files.flatMap((f) => readJsonl(path.join(DATA_DIR, f)).map((r) => ({ ...r, _file: f })));
const valid = rows.filter((r) => !r.invalid);
const val = (r, f) => (r[f] && !r[f].rejected ? r[f].value : null);
const n = (s) => String(s || '').normalize('NFKC').replace(/[\s　（）()・]/g, '');

const zoos = await sb('zoos?select=id,name&limit=1000');
const zooName = new Map(zoos.map((z) => [z.id, z.name]));
const babies = await sb('babies?select=id,name,name_status,species,birthday,zoo_id,display_status,created_at,baby_links(event_id)&limit=2000');
const byEvent = new Map();
for (const b of babies) for (const l of b.baby_links || []) byEvent.set(l.event_id, b);
const zooMatch = (a, b) => a && b && (n(a).includes(n(b)) || n(b).includes(n(a)));
const spMatch = (a, b) => a && b && (n(a).includes(n(b)) || n(b).includes(n(a)));

const since = files.length ? files[0].slice(0, 10) : jstDate();
const kinds = {};
for (const r of valid) kinds[r.kind] = (kinds[r.kind] || 0) + 1;
const rejectedVals = rows.reduce((s, r) => s + Object.values(r).filter((v) => v && v.rejected).length, 0);

// A. AIは「いまの誕生」と判断したが、DBに該当する子がいない（見落とし候補）
const missed = valid.filter((r) => r.kind === 'birth' && !r.aquarium).filter((r) => {
  if (r.match_baby_id) return false;
  if (r.event_ids?.some((id) => byEvent.has(id))) return false;
  const z = val(r, 'zoo'), s = val(r, 'species');
  return !babies.some((b) => zooMatch(zooName.get(b.zoo_id), z) && spMatch(b.species, s) && (!b.birthday || b.birthday >= '2025-06-01'));
});

// B. 今の仕組みが記事から子を作った／紐付けたが、AIは「誕生ではない」と判断（誤登録の疑い）
const suspicious = [];
for (const r of valid.filter((x) => x.kind === 'not_baby')) {
  for (const id of r.event_ids || []) {
    const b = byEvent.get(id);
    if (b) suspicious.push({ r, b });
  }
}

// C. 命名・公開・移動・死亡で、DBに反映されていないもの
const updates = valid.filter((r) => ['naming', 'debut', 'move', 'death'].includes(r.kind)).map((r) => {
  const b = (r.match_baby_id && babies.find((x) => x.id === r.match_baby_id)) ||
    (r.event_ids || []).map((id) => byEvent.get(id)).find(Boolean) || null;
  let gap = '';
  if (r.kind === 'naming') {
    const names = val(r, 'names') || [];
    // 双子を1件で持つ子（例「あかり・みのり」）もあるので、DBの名前にすべての名前が含まれていれば一致とみなす
    if (!b) gap = names.length ? 'DBに該当の子なし（命名済み）' : 'DBに該当の子なし（命名投票中）';
    else if (names.length) gap = b.name ? (names.every((x) => b.name.includes(x)) ? '' : `DBの名前「${b.name}」と違う`) : 'DBは名前なし';
  }
  if (r.kind === 'move') gap = b ? (zooMatch(zooName.get(b.zoo_id), val(r, 'move_to')) ? '' : `DBは${zooName.get(b.zoo_id)}のまま`) : 'DBに該当の子なし';
  if (r.kind === 'death') gap = b ? (b.display_status === 'hidden' ? '' : 'DBは公開のまま') : 'DBに該当の子なし';
  if (r.kind === 'debut') gap = b ? '' : 'DBに該当の子なし';
  return { r, b, gap };
}).filter((x) => x.gap);

const line = (r) => `${val(r, 'zoo') || '園?'}／${val(r, 'species') || '種?'}${val(r, 'names')?.length ? '「' + val(r, 'names').join('・') + '」' : ''}${val(r, 'birth_date') ? '（' + val(r, 'birth_date') + '生）' : ''}　根拠：${r.read}・${(r.source_url || '').slice(0, 80)}`;

const md = [
  `# AI抽出 影運用レポート（${since}〜${jstDate()}）`,
  '',
  `- 読んだ話題：${rows.length}件（形式不正 ${rows.length - valid.length}件）`,
  `- 種類別：${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join('／') || 'なし'}`,
  `- 根拠が本文になく無効にした値：${rejectedVals}件`,
  '',
  `## A. 見落とし候補（AIは誕生と判断、DBに該当なし）：${missed.length}件`,
  ...missed.map((r) => `- ${line(r)}`),
  '',
  `## B. 誤登録の疑い（今の仕組みが子に紐付けた記事を、AIは「赤ちゃんの話ではない」と判断）：${suspicious.length}件`,
  ...suspicious.map(({ r, b }) => `- DBの子：${b.name || 'なまえ待ち'}／${b.species}／${zooName.get(b.zoo_id) || '?'}　AIの判断理由：${r.note || '-'}`),
  '',
  `## C. DBに反映されていない更新（命名・公開・移動・死亡）：${updates.length}件`,
  ...updates.map(({ r, gap }) => `- [${r.kind}] ${line(r)}　→ ${gap}`),
  '',
].join('\n');

const out = path.join(DATA_DIR, `report-${jstDate()}.md`);
fs.writeFileSync(out, md);
console.log(md);
console.error(`→ ${path.relative(process.cwd(), out)}`);
