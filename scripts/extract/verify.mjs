// 根拠の照合：各値の evidence が source_text にそのまま含まれているかを機械的に確かめ、
// 含まれていない値は無効（value=null, rejected=true）にして上書き保存する。
//   node scripts/extract/verify.mjs data/extractions/2026-12-17.jsonl
import fs from 'node:fs';
import { readJsonl } from './lib.mjs';

const FIELDS = ['zoo', 'species', 'birth_date', 'count', 'sex', 'names', 'parents',
  'debut_date', 'naming_vote', 'move_to', 'death_date'];
const KINDS = new Set(['birth', 'naming', 'debut', 'move', 'death', 'growth', 'not_baby']);
const norm = (s) => String(s || '').normalize('NFKC').replace(/[\s　]/g, '');

const file = process.argv[2];
if (!file) { console.error('ファイルを指定してください'); process.exit(1); }
const rows = readJsonl(file);
let ok = 0, rejected = 0, badRows = 0;

for (const r of rows) {
  if (!KINDS.has(r.kind) || !r.source_text) { r.invalid = true; badRows++; continue; }
  const text = norm(r.source_text);
  for (const f of FIELDS) {
    const v = r[f];
    if (!v || v.rejected) continue;
    if (!v.evidence || !text.includes(norm(v.evidence))) {
      r[f] = { value: null, rejected: true, original: v.value, evidence: v.evidence || null };
      rejected++;
    } else ok++;
  }
}
fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`根拠の照合：有効 ${ok}件／根拠なしで無効化 ${rejected}件／形式不正の行 ${badRows}件（全${rows.length}行）`);
