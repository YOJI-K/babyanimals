// 次に読む記事のまとまり（group）を出す。
//   node scripts/extract/next-batch.mjs                 … 前回の続きから最大 MAX_GROUPS 件の話題を JSON で出力
//   node scripts/extract/next-batch.mjs --since 2026-12-10T00:00:00Z  … 開始位置を指定
//   node scripts/extract/next-batch.mjs --commit-cursor … 直前に出したところまで読み終えたことを記録
import fs from 'node:fs';
import path from 'node:path';
import { sb, DATA_DIR, topicKey, readJsonl } from './lib.mjs';

const MAX_GROUPS = Number(process.env.MAX_GROUPS || 40);
const CURSOR = path.join(DATA_DIR, 'cursor.json');
const PENDING = path.join(DATA_DIR, '.pending-cursor.json');

if (process.argv.includes('--commit-cursor')) {
  if (!fs.existsSync(PENDING)) { console.error('保存する位置がありません（先に next-batch を実行）'); process.exit(1); }
  fs.copyFileSync(PENDING, CURSOR);
  fs.unlinkSync(PENDING);
  console.log('位置を保存しました:', fs.readFileSync(CURSOR, 'utf-8'));
  process.exit(0);
}

const argSince = process.argv.indexOf('--since');
const cursor = argSince > 0 ? process.argv[argSince + 1]
  : fs.existsSync(CURSOR) ? JSON.parse(fs.readFileSync(CURSOR, 'utf-8')).last_created_at
  : new Date(Date.now() - 24 * 36e5).toISOString();

// 誕生・命名・公開・移動・死亡に関係しそうな記事だけ（粗い入口。判断はAIが本文で行う）
const TOPIC = /(誕生|出産|生まれ|赤ちゃん|ベビー|命名|名前|愛称|投票|公開|お披露目|来園|移動|転出|仲間入り|死亡|亡くな|死去|訃報)/;

const events = await sb(
  `baby_events?select=id,title,url,source_kind,species,zoo_id,published_at,created_at,signal_birth,signal_name` +
  `&created_at=gt.${encodeURIComponent(cursor)}&order=created_at.asc&limit=1000`
);
// 既に読んだ記事（過去の抽出結果に入っている event_id）は除く
const done = new Set(fs.readdirSync(DATA_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
  .flatMap((f) => readJsonl(path.join(DATA_DIR, f))).flatMap((r) => r.event_ids || []));
const relevant = events.filter((e) => !done.has(e.id) && (e.signal_birth || e.signal_name || TOPIC.test(e.title || '')));

const groups = new Map();
for (const e of relevant) {
  const k = topicKey(e.title);
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(e);
}
const all = [...groups.entries()];
const picked = all.slice(0, MAX_GROUPS);
// 次回の開始位置：今回出せなかった話題の最初の記事の直前まで（それより後の、今回読んだ記事は done で除外される）
let nextCursor;
if (all.length > MAX_GROUPS) {
  const firstLeft = all.slice(MAX_GROUPS).map(([, es]) => es[0].created_at).sort()[0];
  const before = events.filter((e) => e.created_at < firstLeft).at(-1);
  nextCursor = before ? before.created_at : cursor;
} else {
  nextCursor = events.at(-1)?.created_at || cursor;
}
fs.writeFileSync(PENDING, JSON.stringify({ last_created_at: nextCursor }));

const zoos = await sb('zoos?select=id,name&limit=1000');
const zooName = new Map(zoos.map((z) => [z.id, z.name]));
const babies = await sb(
  'babies?select=id,name,name_status,species,birthday,zoo_id,display_status&or=(birthday.gte.2024-01-01,birthday.is.null)&limit=1000'
);

const out = {
  cursor_from: cursor,
  cursor_next: nextCursor,
  events_scanned: events.length,
  groups_total: groups.size,
  groups: picked.map(([k, es], i) => ({
    group_id: `${nextCursor.slice(0, 16)}#${i + 1}`,
    topic: k,
    events: es.map((e) => ({
      id: e.id, title: e.title, url: e.url, source_kind: e.source_kind,
      species_guess: e.species, zoo_guess: e.zoo_id ? zooName.get(e.zoo_id) : null,
      published_at: e.published_at, created_at: e.created_at,
    })),
  })),
  babies: babies.map((b) => ({
    id: b.id, name: b.name, name_status: b.name_status, species: b.species, birthday: b.birthday,
    zoo: zooName.get(b.zoo_id) || null, zoo_id: b.zoo_id, status: b.display_status,
  })),
  zoos: zoos.map((z) => ({ id: z.id, name: z.name })),
};
console.log(JSON.stringify(out, null, 1));
console.error(`記事 ${events.length}件を確認 → 関係しそうな話題 ${groups.size}件（今回 ${picked.length}件を出力）`);
