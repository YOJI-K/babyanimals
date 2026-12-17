// AI抽出（影運用）の共通処理。読み取りは公開用（anon）キーで行い、本番DBには書き込まない。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA_DIR = path.join(ROOT, 'data', 'extractions');
fs.mkdirSync(DATA_DIR, { recursive: true });

const SSG = fs.readFileSync(path.join(ROOT, 'scripts', 'ssg.js'), 'utf-8');
const SUPABASE_URL = (SSG.match(/https:\/\/[a-z0-9]+\.supabase\.co/) || [])[0];
const ANON = (SSG.match(/eyJ[A-Za-z0-9_.-]+/) || [])[0];

export async function sb(pathAndQuery) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}` },
  });
  if (!r.ok) throw new Error(`${pathAndQuery.split('?')[0]} HTTP ${r.status}`);
  return r.json();
}

export const jstDate = (d = new Date()) =>
  new Date(d.getTime() + 9 * 36e5).toISOString().slice(0, 10);

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((l, i) => {
    try { return JSON.parse(l); } catch { throw new Error(`${path.basename(file)} ${i + 1}行目がJSONとして読めません`); }
  });
}

// 記事タイトルの表記ゆれを吸収して、同じ話題をまとめるためのキー
export function topicKey(title = '') {
  return title
    .replace(/\s[-|｜]\s[^-|｜]+$/, '')        // 末尾の「 - 媒体名」
    .replace(/[（(][^）)]*[）)]\s*$/, '')       // 末尾の（媒体名）
    .replace(/[!！?？…・「」『』【】\s　"'“”]/g, '')
    .normalize('NFKC')
    .slice(0, 40);
}
