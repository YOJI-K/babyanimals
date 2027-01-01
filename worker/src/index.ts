// worker/src/index.ts
import { parseDateToISODateOnly, inferBirthdayFromTitle, hasBirthContext } from './birthday';
import { extractSpeciesAlias } from './species';
import { buildZooMatcher, isNonBirthStory, otherFacilityReason, type ZooMatcher } from './create_guard';
import { extractSiteDate } from './sitedate';
import { isNewsNonBirth, isSpeciesFalseHit, addCorroboration, outletCount, MIN_OUTLETS, MIN_OUTLETS_STALE, addZooGroupBaby, findRecentSibling, buildCanonicalZooMap, canonicalZoo, type CorroborationIndex, type ZooGroupBabies } from './news_gate';
import { handleVisits, type VisitsEnv } from './visits';
import { handleRank, type RankEnv } from './rank';
export { RankCounter } from './rank';
import { NULL_BDAY_DEDUP_DAYS, addToZooSpeciesIndex, findRecentByZooSpecies, isTrustedBirthSource, zooSpeciesKey, type ZooSpeciesIndex } from './resolve_dedup';
// Baby Animals - Crawler/Resolver Worker
// ランタイム: Cloudflare Workers (Service bindings: SUPABASE_URL, SUPABASE_SERVICE_ROLE)
// 目的:
//  1) 収集結果はまず "イベント(baby_events)" として保存し、babies は解決ジョブでのみ新規/更新
//  2) YouTube は観察イベントとして保存しつつ、条件次第で新規作成も許可
//  3) 公式サイト（sources.kind='site'）の一覧から最新記事を抽出してイベント化（出生系見出しを事前フィルタ）
//  4) マッチキーは (zoo_id, species, birthday±k日) を中核
//  5) babies 作成時はソース（ドメイン/タイトル）から zoo_id を推定して補完

export interface Env extends VisitsEnv, RankEnv {
  SUPABASE_URL: string;                // 例: https://xxxxx.supabase.co
  SUPABASE_SERVICE_ROLE: string;       // Supabase Service Role key（Secret）
  RUN_TOKEN?: string;                  // GET /run 用の手動実行トークン（オプショナル）
  GOOGLENEWS_VIA_ACTIONS?: string;     // "1" = GoogleNews は GitHub Actions が取得（Worker cron では取りに行かない）
  // X (Twitter) API — Worker secrets で設定
  X_API_KEY?: string;                  // Consumer Key
  X_API_SECRET?: string;               // Consumer Secret
  X_ACCESS_TOKEN?: string;             // Access Token (Read+Write)
  X_ACCESS_TOKEN_SECRET?: string;      // Access Token Secret
}

// -------------------------------
// 小さな共通ユーティリティ
// -------------------------------
const JP_TZ = 'Asia/Tokyo';

// news/site 抽出の1回当たり処理ソース上限
const MAX_SOURCES_PER_RUN = 8;   // 2026-12-15: 25本連続だと毎回8割が失敗していた → 8本に減らし、間隔を空ける      // (news 用)

// 1ソースから抽出する最大イベント数（主にRSS用の上限）
const MAX_EVENTS_PER_SOURCE = 30;

// 一括書き込みチャンク
const MAX_UPSERT_CHUNK = 500;

// resolve のサブリクエスト抑制用
const RESOLVE_BATCH_LIMIT = 25;  // 1回に処理する未処理イベント数（PROP-20260608-04 フェーズC: 既存照合をメモリ化しサブリクエストを削減したため 10→25）
const PATCH_CHUNK = 200;          // processed_at 更新の id チャンク
const LINKS_CHUNK = 500;          // baby_links 一括 POST のチャンク

// 公式サイト収集ジョブの上限（サブリクエスト抑制）
const MAX_SITE_SOURCES_PER_RUN = 5;          // 1回で回す site ソース数（控えめ）
const SITE_DETAIL_FETCH_LIMIT   = 8;          // 1サイトから記事詳細を掘る最大件数
// UA無しだと空レスポンスを返す園サイトがあるため明示する（2026-07-27）
const SITE_FETCH_HEADERS = {
  'Accept': 'text/html,application/xhtml+xml',
  'User-Agent': 'Mozilla/5.0 (compatible; DoubebiBot/1.0; +https://zoobabies.jp/)',
  'Accept-Language': 'ja,en;q=0.8'
};
const BIRTH_KW = /(誕生|出産|赤ちゃん|赤仔|ベビー|命名|生まれ)/; // 一覧テキストの事前フィルタ

function nowIso() { return new Date().toISOString(); }

async function sha256hex(s: string) {
  const b = new TextEncoder().encode(s);
  const h = await crypto.subtle.digest('SHA-256', b);
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function normUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    // youtu.be → youtube 正規化
    if (url.hostname === 'youtu.be') {
      const vid = url.pathname.replace('/', '');
      if (vid) return `https://www.youtube.com/watch?v=${vid}`;
    }
    // m.youtube.com → www.youtube.com
    if (url.hostname === 'm.youtube.com') url.hostname = 'www.youtube.com';
    // Google News の元記事アンラップ
    if (url.hostname.endsWith('news.google.com')) {
      const orig = url.searchParams.get('url');
      if (orig) return normUrl(orig);
    }
    // AMP → 本体（単純除去）
    url.pathname = url.pathname.replace(/\/amp\/?$/, '/');
    // トラッキング系削除
    url.hash = '';
    const drop = ['utm_source','utm_medium','utm_campaign','utm_term','utm_content','gclid','fbclid'];
    drop.forEach(k => url.searchParams.delete(k));
    return url.toString();
  } catch {
    return null;
  }
}

function domain(u: string) {
  try { return new URL(u).hostname.replace(/^www\./,''); } catch { return ''; }
}

// parseDateToISODateOnly は ./birthday に移設（F1 2026-06-25）

function toUtcIso(dt: string | Date): string {
  const d = (dt instanceof Date) ? dt : new Date(dt);
  return d.toISOString();
}

function stripCDATA(s: string) { return s.replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1').trim(); }
function decodeEntities(s: string) { return s.replace(/&amp;/g, '&'); }
function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// -------------------------------
// Supabase REST
// -------------------------------
async function sbPost(env: Env, path: string, body: unknown, extra?: Record<string,string>) {
  const url = `${env.SUPABASE_URL}${path}`;
  const tryOnce = async () => fetch(url, {
    method: 'POST',
    headers: {
      'apikey': env.SUPABASE_SERVICE_ROLE,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE}`,
      'Content-Type': 'application/json',
      'Prefer': 'resolution=ignore-duplicates',
      ...extra
    },
    body: JSON.stringify(body)
  });
  let res = await tryOnce();
  if (res.status >= 500 || res.status === 429) {
    await new Promise(r => setTimeout(r, 300));
    res = await tryOnce();
  }
  if (!res.ok) {
    const t = await res.text().catch(()=> '');
    throw new Error(`Supabase POST ${path} -> ${res.status}: ${t}`);
  }
  return res;
}

async function sbGet(env: Env, path: string): Promise<any> {
  const url = `${env.SUPABASE_URL}${path}`;
  const res = await fetch(url, {
    headers: {
      'apikey': env.SUPABASE_SERVICE_ROLE,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE}`,
    },
    cf: { cacheTtl: 0 }
  });
  if (!res.ok) {
    const t = await res.text().catch(()=> '');
    throw new Error(`Supabase GET ${path} -> ${res.status}: ${t}`);
  }
  return res.json() as Promise<any>;
}

async function sbPatch(env: Env, path: string, body: unknown) {
  const url = `${env.SUPABASE_URL}${path}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'apikey': env.SUPABASE_SERVICE_ROLE,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=minimal'
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const t = await res.text().catch(()=> '');
    throw new Error(`Supabase PATCH ${path} -> ${res.status}: ${t}`);
  }
}

async function logJob(env: Env, row: any): Promise<string | null> {
  try {
    // crawl_logs に存在する安全な列だけを送る（必要に応じて増減）
    const allow = new Set([
      'job','ok','started_at','finished_at',
      'error','total','inserted','updated','skipped',
      'processed','linked','created'
    ]);
    const safe: Record<string, any> = {};
    for (const k of Object.keys(row || {})) {
      if (allow.has(k) && row[k] !== undefined) safe[k] = row[k];
    }
    await sbPost(env, '/rest/v1/crawl_logs', [safe]);
    return null;
  } catch (e) {
    console.error('logJob failed', e);
    return String(e);
  }
}

// -------------------------------
// 解析ヘルパ
// -------------------------------
type FeedItem = {
  title: string;
  url: string;
  published_at?: string | null; // ISO8601(UTC)
  thumbnail_url?: string | null;
  source_name?: string | null;
  zoo_id?: string | null;
  species?: string | null;
};

function textBetween(xml: string, tag: string) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : null;
}
function attrValue(xml: string, tag: string, attr: string) {
  const re = new RegExp(`<${tag}[^>]*${attr}\\s*=\\s*"(.*?)"[^>]*>`, 'i');
  const m = xml.match(re);
  return m ? m[1] : null;
}

function parseRSS(xml: string): FeedItem[] {
  const blocks = xml.match(/<item[\s\S]*?<\/item>|<entry[\s\S]*?<\/entry>/gi) || [];
  const out: FeedItem[] = [];
  for (const b of blocks) {
    let title = stripCDATA(textBetween(b, 'title') || '');
    let link = decodeEntities(stripCDATA(attrValue(b, 'link', 'href') || textBetween(b, 'link') || textBetween(b, 'guid') || ''));
    const pubRaw = stripCDATA(textBetween(b, 'pubDate') || textBetween(b, 'updated') || textBetween(b, 'published') || '');
    const published_at = (pubRaw ? toUtcIso(pubRaw) : null);
    const thumb = attrValue(b, 'media:thumbnail', 'url') || attrValue(b, 'enclosure', 'url') || null;
    const finalUrl = normUrl(link || '');
    if (!finalUrl) continue;
    out.push({
      title,
      url: finalUrl,
      published_at,
      thumbnail_url: thumb,
      source_name: domain(finalUrl)
    });
  }
  return out;
}

// サイトHTMLのOGP抽出（タイトル・URL・og:image）
function parseSiteOG(html: string, fallbackUrl: string): FeedItem {
  const ogt = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i)?.[1] || '';
  const ogu = html.match(/<meta\s+property=["']og:url["']\s+content=["']([^"']+)["']/i)?.[1] || fallbackUrl;
  const ogi = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i)?.[1] || '';
  const pub1 = html.match(/<meta\s+property=["']article:published_time["']\s+content=["']([^"']+)["']/i)?.[1] || '';
  const pub2 = html.match(/<time[^>]*datetime=["']([^"']+)["']/i)?.[1] || '';
  const pub = pub1 || pub2;
  const nurl = normUrl(ogu || fallbackUrl)!;
  const published_at = pub ? toUtcIso(pub) : extractSiteDate(html, nurl);
  return {
    title: (ogt || '').trim(),
    url: nurl,
    published_at,
    thumbnail_url: ogi || null,
    source_name: domain(nurl)
  };
}

// -------------------------------
// イベント抽出ルール
// -------------------------------
const BABY_KEYWORDS = /(誕生|出産|赤ちゃん|赤仔|ベビー|生まれ|命名|名前に決定)/;


// === 案B: タイトル前処理 ===
// 抽出ノイズ源（「○○の赤ちゃん」「○○の子」「#ハッシュタグ」「動画タイトル定型句」）を削除
function preprocessTitleForName(title: string): string {
  let t = title || "";
  // ハッシュタグ以降を削除
  t = t.replace(/[#＃][^\s]*/g, '');
  // 「○○の赤ちゃん」「○○の赤」「○○に赤ちゃん」「○○に赤」を空文字化
  t = t.replace(/[一-龯ァ-ヴーA-Za-z]{1,8}(?:の|に)赤(?:ちゃん|仔)?/g, '');
  // 「○○の子」「○○の子ども」を空文字化
  t = t.replace(/[一-龯ァ-ヴーA-Za-z]{1,8}の子(?:ども|供)?/g, '');
  // 動画系の定型句
  t = t.replace(/(shorts|YouTube|公式|【[^】]*】|《[^》]*》)/gi, '');
  return t;
}

// === 案B: NAME_PATTERNS を信頼度別に分割 ===
// HIGH: 命名・決定キーワードと併用する明示的パターン
const NAME_PATTERNS_HIGH: RegExp[] = [
  /命名[「『”](?!\s)(?<name>[^」』”\s]{1,12})[」』”]/,
  /[「『”](?!\s)(?<name>[^」』”\s]{1,12})[」』”][にへ]?(?:と)?命名/,
  /[「『”](?!\s)(?<name>[^」』”\s]{1,12})[」』”][にへ]?決定/,
  /(?<name>[一-龯ぁ-んァ-ヴーA-Za-z]{2,8})と名付[けら]/,
  /(?<name>[一-龯ぁ-んァ-ヴーA-Za-z]{2,8})(?:という名前|という名)/,
  /名前[は：:\s]*[「『”](?!\s)(?<name>[^」』”\s]{1,12})[」』”]/,
  /名前が(?<name>[一-龯ぁ-んァ-ヴーA-Za-z]{2,8})[にへとはでも。！]/,
  /名前を(?<name>[一-龯ぁ-んァ-ヴーA-Za-z]{2,8})[にへとはでも。！]/,
  /赤ちゃん[「『”](?!\s)(?<name>[^」』”\s]{1,12})[」』”]/,
  /[「『”](?!\s)(?<name>[一-龯ぁ-んァ-ヴーA-Za-z]{2,8})[」』”](?:が|の)?(?:誕生|生まれ)/,
];
// MID: 命名キーワードが title に含まれる場合のみ有効。汎用 Xちゃん/くん パターン
const NAME_PATTERNS_MID: RegExp[] = [
  /(?<![ぁ-んァ-ヴーa-zA-Z0-9])(?<name>[一-龯ぁ-んァ-ヴーA-Za-z]{2,8})(ちゃん|くん|君)(?![ぁ-んァ-ヴーA-Za-z0-9])/,
];
// LOW (廃止): 英語クォート単体は誤抽出が多すぎるため削除
// const NAME_PATTERNS_LOW = [/[‘"""''](?<name>...)[‘"""'']/];

// 命名キーワード（タイトルに含まれる場合のみ MID パターンを試行）
const NAMING_KW_RE = /命名|決定|名付け|名前|愛称/;

// 後方互換のため NAME_PATTERNS は HIGH + MID をエクスポート（直接参照する箇所がある場合に備え）
const NAME_PATTERNS: RegExp[] = [...NAME_PATTERNS_HIGH, ...NAME_PATTERNS_MID];

type NameConfidence = 'high' | 'mid';

// 名前を確度付きで抽出（HIGH=命名/愛称+クォート, MID=Xちゃん/くん）
function extractNameWithConfidence(text: string): { name: string; confidence: NameConfidence } | null {
  const original = text || "";
  const preprocessed = preprocessTitleForName(original);
  const t = preprocessed.replace(/\s+/g, "");
  const hasNamingKw = NAMING_KW_RE.test(original);

  for (const re of NAME_PATTERNS_HIGH) {
    const m = t.match(re);
    const nm = m?.groups?.name;
    if (nm) { const v = validateExtractedName(nm); if (v) return { name: v, confidence: 'high' }; }
  }
  if (hasNamingKw) {
    for (const re of NAME_PATTERNS_MID) {
      const m = t.match(re);
      const nm = m?.groups?.name;
      if (nm) { const v = validateExtractedName(nm); if (v) return { name: v, confidence: 'mid' }; }
    }
  }
  return null;
}

function extractBabyName(text: string): string | null {
  return extractNameWithConfidence(text)?.name ?? null;
}

// 抽出後の name に対するバリデーション（旧 extractBabyName のフィルタ部分を関数化）
function validateExtractedName(name: string): string | null {
  // 既存の除外（種名・場所名・動画タイトル定型句）
  if (/赤ちゃん|命名|動画|shorts|まとめ|観察|様子|動物園|水族館|公園/.test(name)) return null;
  if (/の赤$|の子$|仔$|ベビー$/.test(name)) return null;
  // 案A: 名前に「赤」を含むものを全除外
  if (/赤/.test(name)) return null;
  // 案A: 動詞句・文末断片
  if (/つけ|決ま|呼びか|られ|なん|ちなん|ぴったり|よろしく/.test(name)) return null;
  // 案A: 助詞「始まり」
  if (/^[をにはがでとへも]/.test(name)) return null;
  // 案A: 関係名詞・一般名詞
  if (/^(子ども|子供|母親|父親|兄弟|姉妹|親子|家族|誕生日プレゼント|いいね|ユーカリ|ユーカリの森|モフアクション|夏の大三角|いい飲みっぷり|決まりました|ベビー|赤ちゃん)$/.test(name)) return null;
  // 案A: 「の/に」を含む 4文字以上
  if (name.length >= 4 && /[のにを]/.test(name)) return null;
  if (/^[一-龯ぁ-んァ-ヴーA-Za-z]{1,12}$/.test(name)) return name;
  return null;
}


// decideBirthdayByAge は ./birthday に移設（F1 2026-06-25）

function ensureBabyName(givenName?: string | null): string | null {
  if (!givenName || !givenName.trim()) return null;
  // isUnnamedBaby でプレースホルダー判定（「サルの赤」「赤ちゃん」等を除外）
  if (isUnnamedBaby(givenName)) return null;
  return givenName.trim().slice(0, 100);
}

// 名前が未判明かどうか判定（プレースホルダー・文章断片を幅広く検出）
function isUnnamedBaby(name: string | null | undefined): boolean {
  if (!name) return true;
  const n = name.trim();
  if (n.length === 0) return true;
  // 10文字超は固有名詞ではなく文章断片
  if (n.length > 10) return true;
  // 明示的なプレースホルダーワード
  if (/赤ちゃん|ベビー/i.test(n)) return true;
  // 「〜の赤」「〜の子」「〜赤」パターン（種名＋の赤/の子）
  // 「赤」末尾は短い断片（に赤・の赤・サル赤等）も含めて広く除外
  if (/赤$|の子$|仔$/.test(n)) return true;
  // 動物園・施設名を含む（場所の説明であり個体名ではない）
  if (/動物園|水族館|公園|で赤|初の赤|今年/.test(n)) return true;
  // 助詞で終わる文章断片（も・か・ら は名前にも使われるため除外）
  if (/[でにはをがへと]$/.test(n)) return true;
  // 修飾語・限定表現（特集記事のキャッチコピーであり個体名ではない）
  // 例: 「日本でここだけ」「日本初」「世界初」「国内初」「日本唯一」
  if (/^(日本|世界|国内|国外|アジア)(で|初|唯一|最大|最小|最年少|最年長)/.test(n)) return true;
  if (/ここだけ|ただ一|唯一/.test(n)) return true;
  // 案A: 名前に「赤」を含むもの全除外（extractBabyName と二重防御）
  if (/赤/.test(n)) return true;
  // 案A: 動詞句・関係名詞・一般名詞の NG リスト
  if (/^(子ども|子供|母親|父親|兄弟|姉妹|親子|家族|誕生日プレゼント|いいね|ユーカリ|ユーカリの森|モフアクション|夏の大三角|いい飲みっぷり|決まりました|決まる|呼びかけ|つけるよう)$/.test(n)) return true;
  // 案A: 動詞句・文末断片を含む
  if (/つけ|決ま|呼びか|られ|ちなん|ぴったり|よろしく/.test(n)) return true;
  // 案A: 「の/に」を含む 4文字以上は接続詞貪欲マッチの疑い
  if (n.length >= 4 && /[のにを]/.test(n)) return true;
  return false;
}

// -------------------------------
// zoo_id 推定（一覧をロード → タイトル/ドメインで推定）
// -------------------------------
type ZooIndex = {
  byHost: Map<string, string>; // hostname -> zoo_id
  names: Array<{ id: string; variants: string[] }>;
  matcher: ZooMatcher; // 2026-11-05: 他園記事の混入判定（create_guard）
  canon: Map<string, string>; // 2026-12-15: 重複zoo行（「ズーラシア」と「よこはま動物園ズーラシア」等）→ 正規のzoo_id
};

function stripParensAll(s: string) {
  // () / （） / [] / ［］ の括弧内を削除
  return s.replace(/[（(［\[][^）)\]］]*[）)\]］]/g, '').trim();
}
function normalizeForMatch(s: string) {
  // 空白・主要括弧・記号を除去（簡易）
  return (s || '')
    .replace(/\s+/g, '')
    .replace(/[【】「」『』\[\]\(\)（）・、，,．。!！?？：:；;]/g, '')
    .toLowerCase();
}
function buildZooNameVariants(name: string): string[] {
  const v1 = normalizeForMatch(name);
  const v2 = normalizeForMatch(stripParensAll(name));
  const set = new Set([v1, v2]);
  return Array.from(set).filter(v => v.length >= 4);
}

async function loadZooIndex(env: Env): Promise<ZooIndex> {
  // 1) zoos から id, name, website
  const zoos = await sbGet(env, `/rest/v1/zoos?select=id,name,website`);
  // 2) sources(kind='site' かつ zoo_idあり) からドメイン→zoo_id
  const srcs = await sbGet(env, `/rest/v1/sources?select=url,zoo_id&kind=eq.site&zoo_id=not.is.null`);

  const byHost = new Map<string, string>();
  const names: Array<{ id: string; variants: string[] }> = [];

  for (const s of (srcs as any[] || [])) {
    const h = domain(s.url || '');
    if (h && s.zoo_id) byHost.set(h, s.zoo_id);
  }
  for (const z of (zoos as any[] || [])) {
    const h = domain(z.website || '');
    if (h && z.id) byHost.set(h, z.id); // 公式サイトのドメインもヒントに
    if (z?.name && z?.id) names.push({ id: z.id, variants: buildZooNameVariants(z.name) });
  }
  const matcher = buildZooMatcher(((zoos as any[]) || []).filter(z => z?.id && z?.name).map(z => ({ id: z.id, name: z.name })));
  const siteCount = new Map<string, number>();
  for (const s of (srcs as any[] || [])) if (s.zoo_id) siteCount.set(s.zoo_id, (siteCount.get(s.zoo_id) || 0) + 1);
  const canon = buildCanonicalZooMap(((zoos as any[]) || []).filter(z => z?.id && z?.name).map(z => ({ id: z.id, name: z.name })), siteCount);
  return { byHost, names, matcher, canon };
}

function guessZooIdFromTitle(title: string, index: ZooIndex): string | null {
  const t = normalizeForMatch(title);
  let best: { id: string; score: number } | null = null;
  for (const entry of index.names) {
    for (const v of entry.variants) {
      if (!v) continue;
      if (t.includes(v)) {
        const score = v.length; // 長い一致ほど強い
        if (!best || score > best.score) best = { id: entry.id, score };
      }
    }
  }
  return best?.id || null;
}

function guessZooId(title: string, url: string, index: ZooIndex): string | null {
  const h = domain(url || '');
  if (h && index.byHost.has(h)) return index.byHost.get(h)!;
  return guessZooIdFromTitle(title || '', index);
}

// -------------------------------
// イベント保存（baby_events）
// -------------------------------
type BabyEventRow = {
  url: string;
  title: string | null;
  published_at: string | null; // ISO8601(UTC)
  thumbnail_url: string | null;
  zoo_id: string | null;
  species: string | null;
  source_id: string | null;
  source_kind: string | null; // 'site'|'press'|'rss'|'youtube'|'googlenews'|...
  signal_birth: boolean;
  signal_name: string | null;
  signal_age_days: number | null;
};

async function upsertBabyEvents(env: Env, rows: BabyEventRow[]) {
  if (!rows.length) return;
  // 同一URLを1リクエスト内で重複投入しない
  const byUrl = new Map<string, BabyEventRow>();
  for (const r of rows) {
    const u = normUrl(r.url);
    if (!u) continue;
    if (!byUrl.has(u)) byUrl.set(u, { ...r, url: u });
    // 2回目以降はマージしたければここで統合ロジックを入れる（今回は先勝ち）
  }
  const uniq = Array.from(byUrl.values());
  for (const part of chunk(uniq, MAX_UPSERT_CHUNK)) {
    await sbPost(env, '/rest/v1/baby_events?on_conflict=url', part);
  }
}

// -------------------------------
// DB の sources テーブルが空の場合のフォールバック RSS（Google News 動物園赤ちゃん検索）
// ※ Google News RSS は Cloudflare Workers から取得可能で比較的安定している
// -------------------------------
const FALLBACK_RSS_SOURCES = [
  {
    id: null, kind: 'googlenews', zoo_id: null,
    url: 'https://news.google.com/rss/search?q=%E5%8B%95%E7%89%A9%E5%9C%92+%E8%B5%A4%E3%81%A1%E3%82%83%E3%82%93+%E8%AA%95%E7%94%9F&hl=ja&gl=JP&ceid=JP:ja'
  },
  {
    id: null, kind: 'googlenews', zoo_id: null,
    url: 'https://news.google.com/rss/search?q=%E5%8B%95%E7%89%A9%E5%9C%92+%E8%B5%A4%E3%81%A1%E3%82%83%E3%82%93+%E5%91%BD%E5%90%8D&hl=ja&gl=JP&ceid=JP:ja'
  },
  {
    id: null, kind: 'googlenews', zoo_id: null,
    url: 'https://news.google.com/rss/search?q=%E5%8B%95%E7%89%A9%E5%9C%92+%E3%83%99%E3%83%93%E3%83%BC+%E8%AA%95%E7%94%9F&hl=ja&gl=JP&ceid=JP:ja'
  },
];

// -------------------------------
// NEWS ジョブ: RSS/Atom/GoogleNews → イベント化 + news_items へも保存
// -------------------------------
// 2026-12-16: GoogleNews は Cloudflare から取ると毎回6〜7割が HTTP 503/429（8本/回・1.5秒間隔でも改善せず）。
//   GitHub Actions（scripts/news-fetch.mjs）が取得し、本文を /run?job=news_ingest に POST する方式へ移した。
//   GOOGLENEWS_VIA_ACTIONS = "1" のとき、Worker 自身の毎時 news ジョブは googlenews を取りに行かない。
type Prefetched = { source: any; xml?: string; error?: string };

async function runNewsJob(env: Env, opts: { prefetched?: Prefetched[]; jobName?: string } = {}) {
  const started = new Date();
  const prefetched = opts.prefetched;
  const viaActions = String(env.GOOGLENEWS_VIA_ACTIONS || '') === '1';
  const kinds = viaActions ? 'rss,youtube' : 'rss,youtube,googlenews';

  let sources: any[];
  if (prefetched) {
    sources = prefetched.map(p => p.source);
  } else {
    const dbSources = await sbGet(
      env,
      `/rest/v1/sources?select=*&enabled=eq.true&kind=in.(${kinds})&order=last_checked.asc.nullsfirst&limit=${MAX_SOURCES_PER_RUN}`
    );
    // DB にソースが登録されていない場合はフォールバックを使用
    sources = Array.isArray(dbSources) && (dbSources as any[]).length > 0
      ? (dbSources as any[])
      : (viaActions ? [] : FALLBACK_RSS_SOURCES);
  }

  const events: BabyEventRow[] = [];
  const processedIds: string[] = [];
  // URL -> news_row（同一URLは1つに）
  const newsMap = new Map<string, any>();

  let total = 0, skipped = 0;
  const failed: string[] = [];   // 2026-12-15: 失敗をログに残す（以前は件数だけで、毎回8割失敗していることに気づけなかった）

  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    try {
      if (s?.id) processedIds.push(s.id);
      let xml: string;
      if (prefetched) {
        const p = prefetched[i];
        if (p.error || typeof p.xml !== 'string') throw new Error(p.error || 'no body');
        xml = p.xml;
      } else {
        if (processedIds.length > 1) await new Promise(r => setTimeout(r, 1500)); // 連続アクセスを避ける
        const res = await fetch(s.url, { cf: { cacheTtl: 0 } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        xml = await res.text();
      }
      const items = parseRSS(xml).slice(0, MAX_EVENTS_PER_SOURCE);
      total += items.length;

      for (const it of items) {
        const url = normUrl(it.url);
        if (!url) continue;

        const title = it.title || '';
        const { species, alias } = extractSpeciesAlias(title || '');
        const givenName = extractBabyName(title || '');
        const ageMatch = title.match(/(\d{1,3})日齢/);
        const signal_age_days = ageMatch ? Number(ageMatch[1]) : null;

        // 1) baby_events（URL重複は upsert側でも弾くが、ここではそのまま貯める）
        events.push({
          url,
          title,
          published_at: it.published_at ? toUtcIso(it.published_at) : null,
          thumbnail_url: it.thumbnail_url || null,
          zoo_id: s.zoo_id || null,
          species: species || alias || null,
          source_id: s.id || null,
          source_kind: s.kind || null,
          signal_birth: BABY_KEYWORDS.test(title),
          signal_name: givenName || null,
          signal_age_days
        });

        // 2) news_items（URLで Map 去重）
        const candidate = {
          title: title?.slice(0, 300) || null,
          url,
          published_at: it.published_at ? toUtcIso(it.published_at) : null,
          source_name: it.source_name || domain(url) || null,
          source_url: s.url || null,
          thumbnail_url: it.thumbnail_url || null,
          baby_id: null,
          zoo_id: s.zoo_id || null,
        };
        if (!newsMap.has(url)) {
          newsMap.set(url, candidate);
        } else {
          // 既存とマージ（null を埋める程度の軽い統合）
          const prev = newsMap.get(url);
          newsMap.set(url, {
            ...prev,
            title: prev.title || candidate.title,
            published_at: prev.published_at || candidate.published_at,
            source_name: prev.source_name || candidate.source_name,
            source_url: prev.source_url || candidate.source_url,
            thumbnail_url: prev.thumbnail_url || candidate.thumbnail_url,
            zoo_id: prev.zoo_id || candidate.zoo_id,
          });
        }
      }
    } catch (e) {
      console.error('news source failed', s?.url, e);
      failed.push(`${String(e).replace(/^Error: /, '').slice(0, 40)} ${String(s?.url || '').slice(0, 90)}`);
      skipped++;
    }
  }

  try {
    // events を upsert（関数内でURL去重済み）
    await upsertBabyEvents(env, events);

    // news_items を upsert（URL去重済み）
    const newsRows = Array.from(newsMap.values());
    for (const part of chunk(newsRows, 500)) {
      if (part.length) {
        await sbPost(
          env,
          '/rest/v1/news_items?on_conflict=url',
          part,
          { 'Prefer': 'resolution=merge-duplicates' }
        );
      }
    }

    // last_checked をまとめて更新
    if (processedIds.length) {
      await sbPatch(env, `/rest/v1/sources?id=in.(${processedIds.join(',')})`, { last_checked: nowIso() });
    }
  } catch (e) {
    console.error('news upsert failed', e);
  }

  console.log('NEWS->(EVENTS & NEWS_ITEMS) STATS', {
    scanned: total, events_saved: events.length, news_saved: newsMap.size, skipped,
    sources: Array.isArray(sources) ? (sources as any[]).length : 0
  });

  // ★ ログは安全な列のみ
  await logJob(env, {
    job: opts.jobName || 'news->events+news_items', ok: failed.length * 2 < (Array.isArray(sources) ? sources.length : 1), started_at: started, finished_at: new Date(),
    total,
    inserted: newsMap.size,  // 参考値（crawl_logs に inserted があれば入る）
    skipped,
    error: failed.length ? `fetch failed (${failed.length}/${sources.length}): ${failed.join(' , ')}`.slice(0, 900) : null
  });
}

// -------------------------------
// SITE ジョブ: 公式サイトの一覧ページ → 記事 → イベント化（出生系事前フィルタ）
// -------------------------------
function extractLinksFromListingWithText(html: string, baseUrl: string): Array<{ href: string; text: string }> {
  const out: Array<{ href: string; text: string }> = [];
  const re = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const hrefRaw = m[1];
    if (!hrefRaw) continue;
    let abs: string | null = null;
    try { abs = new URL(hrefRaw, baseUrl).toString(); } catch { abs = null; }
    if (!abs) continue;
    const text = (m[2] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    out.push({ href: abs, text });
  }
  // 同一ドメインに限定 & hrefで重複除去
  const baseHost = domain(baseUrl);
  const seen = new Set<string>();
  const filtered: Array<{ href: string; text: string }> = [];
  for (const a of out) {
    if (domain(a.href) !== baseHost) continue;
    if (seen.has(a.href)) continue;
    seen.add(a.href);
    filtered.push(a);
  }
  return filtered;
}

async function runSiteNewsJob(env: Env) {
  const started = new Date();
  const sources = await sbGet(
    env,
    `/rest/v1/sources?select=*&enabled=eq.true&kind=eq.site&order=last_checked.asc.nullsfirst&limit=${MAX_SITE_SOURCES_PER_RUN}`
  );

  const events: BabyEventRow[] = [];
  const okIds: string[] = [];       // 取得に成功したソース
  const allIds: string[] = [];      // 選ばれた全ソース（成否問わず last_checked を進める対象）
  const failedUrls: string[] = [];
  let total = 0, skipped = 0;

  for (const s of sources as any[]) {
    if (s?.id) allIds.push(s.id);
    try {
      // 2026-07-27: fetch 成功後に「処理済み」へ入れることで、死んだソースが
      //   「巡回済み」に見える silent success を潰した（実測: かみね・いしかわ）。
      // 2026-07-30: ただしそれだけだと、失敗し続けるソースが last_checked の
      //   最古位置を永久に占有し、ローテーション全体が止まる（head-of-line blocking）。
      //   実害＝先頭5本が全て非2xxになった 7/27 07:53 以降、50本すべてが3日間未巡回。
      //   crawl_logs は毎時 ok=true を返し続けたため、ログを見ても気づけなかった。
      //   → last_checked は成否にかかわらず必ず進め（ローテーションを止めない）、
      //     失敗は crawl_logs.error に載せて可視化する（下の logJob）。
      const res = await fetch(s.url, { headers: SITE_FETCH_HEADERS, cf: { cacheTtl: 0 } });
      if (!res.ok) throw new Error(`fetch listing ${s.url} -> ${res.status}`);
      if (s?.id) okIds.push(s.id);
      const listingHtml = await res.text();

      // a[href] + 表示テキスト抽出
      const links = extractLinksFromListingWithText(listingHtml, s.url);

      // 出生系キーワードで事前フィルタ → 多すぎる場合は cap
      // 2026-07-27: 「0件なら先頭3リンクを拾う」フォールバックを撤去。
      // 自治体CMSでは先頭がスキップナビ（「エンターキーを押すと…」「文字サイズ・配色の変更」）のため、
      // 実益ゼロのナビゲーションをイベント化していた（実測: 9件中6件がゴミ）。
      const pick = links
        .filter(a => BIRTH_KW.test(a.text || ''))
        .slice(0, SITE_DETAIL_FETCH_LIMIT);
      if (pick.length === 0) {
        console.log('site listing: no birth-keyword links', s.url);
      }

      // 記事詳細から OGP 等を抽出してイベント化
      for (const a of pick) {
        try {
          const art = await fetch(a.href, { headers: SITE_FETCH_HEADERS, cf: { cacheTtl: 0 } });
          if (!art.ok) continue;
          const html = await art.text();
          const item = parseSiteOG(html, a.href);
          total++;

          const url = normUrl(item.url);
          if (!url) continue;

          const title = item.title || a.text || '';
          const { species, alias } = extractSpeciesAlias(title);
          const givenName = extractBabyName(title);
          const ageMatch = title.match(/(\d{1,3})日齢/);
          const signal_age_days = ageMatch ? Number(ageMatch[1]) : null;

          events.push({
            url,
            title,
            published_at: item.published_at ? toUtcIso(item.published_at) : null,
            thumbnail_url: item.thumbnail_url || null,
            zoo_id: s.zoo_id || null,            // 公式サイトならsourcesに登録済みのことが多い
            species: species || alias || null,
            source_id: s.id || null,
            source_kind: s.kind || 'site',
            signal_birth: BIRTH_KW.test(title),
            signal_name: givenName || null,
            signal_age_days
          });
        } catch (e) {
          console.warn('site article fetch failed', a.href, e);
        }
      }
    } catch (e) {
      // 失敗ソースはURL付きで残し、crawl_logs.error にも載せて日次監視で拾えるようにする。
      // （last_checked は進めるので、次回は他のソースへ順番が回る＝全体は止まらない）
      console.error('SITE LISTING FAILED', { url: s?.url, zoo_id: s?.zoo_id, error: String(e) });
      failedUrls.push(String(s?.url || ''));
      skipped++;
    }
  }

  try {
    await upsertBabyEvents(env, events);
    if (allIds.length) {
      // 2026-07-30: 成否によらず進める＝ローテーションを止めない。
      //   成功したものは okIds に入っているが、last_checked は「最後に見に行った時刻」として全件更新する。
      await sbPatch(env, `/rest/v1/sources?id=in.(${allIds.join(',')})`, { last_checked: nowIso() });
    }
  } catch (e) {
    console.error('site upsert failed', e);
  }

  console.log('SITE->EVENTS STATS (filtered)', {
    total, events: events.length, skipped, sources: (sources as any[]).length,
    fetched: okIds.length, perSiteLimit: SITE_DETAIL_FETCH_LIMIT, failedUrls
  });
  await logJob(env, {
    job: 'site->events(filtered)', ok: failedUrls.length === 0, started_at: started, finished_at: new Date(),
    total, events: events.length, skipped,
    // 2026-07-30: 取得に失敗したソースを DB に残す。console.log だけだと日次監視で拾えず、
    //   巡回が3日間止まっていたことに気づけなかった。
    error: failedUrls.length ? `listing fetch failed (${failedUrls.length}/${allIds.length}): ${failedUrls.join(' , ')}`.slice(0, 900) : null
  });
}

// -------------------------------
// RESOLVE ジョブ: イベント → babies 確定/更新（バッチ化 + zoo_id 推定）
// -------------------------------
const MATCH_DAYS = 10;          // birthday ±k日
const CREATE_THRESHOLD = 3;     // babies新規作成の最小スコア
// 何日前までの記事を「いまの赤ちゃん」として扱うか（2026-07-27・オーナー決裁で180日）
// 公開が遅れるケース（コアラの出袋など）を拾いつつ、数年前の記事からの誤生成を防ぐ。
// B-3(2026-07-29): 却下リスト。人手で偽陽性として消した個体を自動収集が復活させないための記憶。
// 実害＝秋吉台サファリランドの「カンガルー」が6/29の削除後、7/27に同種のまとめ記事から再作成された。
// テーブルが未作成でも動作するよう、失敗時は空セット＝従来どおりの挙動にフォールバックする。
type RejectionSet = Set<string>;

async function loadRejections(env: Env): Promise<RejectionSet> {
  const set: RejectionSet = new Set();
  try {
    const nowIsoStr = new Date().toISOString();
    const rows = await sbGet(
      env,
      `/rest/v1/baby_rejections?select=zoo_id,species,expires_at` +
      `&or=(expires_at.is.null,expires_at.gte.${nowIsoStr})&limit=1000`
    );
    if (Array.isArray(rows)) {
      for (const r of rows as any[]) {
        if (r?.zoo_id && r?.species) set.add(zooSpeciesKey(r.zoo_id, r.species));
      }
    }
  } catch (e) {
    console.warn('[resolve] baby_rejections unavailable (skipping rejection check)', String(e));
  }
  return set;
}

// B-4(2026-07-29): GoogleNews RSS の published_at は再配信・再インデックスで更新されることがあり、
// 古い記事が「最近」として流入して RESOLVE_RECENT_DAYS の足切りをすり抜ける。
// 実害＝2021-01-20 の「沖縄こどもの国で14年ぶりキリンのユメが出産」(QAB) が
// published_at=2026-07-23 として入り、実在しない2026年生まれのキリンが作られた
// （元記事URLは qab.co.jp/news/20210122... 。赤ちゃんは当時「光」と命名済み）。
// Google News のURLは暗号化されており元記事の年を自動復元できないため、別の手掛かりを使う：
//   「同じ(園・種グループ)に前年以前の誕生イベントが既にある」かつ「今回は誕生日が取れない」なら、
//   過去の話題の再浮上である可能性が高いので作成しない。
// 実データ検証（2026-07-29）＝現存する本物17頭は誤ブロック0件、沖縄キリンの偽陽性は捕捉。
async function loadStaleBirthIndex(env: Env): Promise<Set<string>> {
  const set = new Set<string>();
  try {
    const yearStart = `${new Date().getUTCFullYear()}-01-01`;
    const rows = await sbGet(
      env,
      `/rest/v1/baby_events?select=zoo_id,species` +
      `&signal_birth=eq.true&published_at=lt.${yearStart}&limit=1000`
    );
    if (Array.isArray(rows)) {
      for (const r of rows as any[]) {
        if (r?.zoo_id && r?.species) set.add(zooSpeciesKey(r.zoo_id, r.species));
      }
    }
  } catch (e) {
    console.warn('[resolve] stale birth index unavailable', String(e));
  }
  return set;
}

// 2026-12-15: GoogleNews 誕生記事から「(園・種グループ) → 報じた媒体と日付」を作る（裏付け判定用）。
//   判定は記事の日付の前後21日で数える（news_gate.outletCount）。対象は resolve と同じ180日＋余裕。
async function loadCorroborationIndex(env: Env, zooIndex: ZooIndex): Promise<CorroborationIndex> {
  const idx: CorroborationIndex = new Map();
  try {
    const sinceIso = new Date(Date.now() - (RESOLVE_RECENT_DAYS + 25) * 86400_000).toISOString();
    const rows: any[] = [];
    for (let page = 0; page < 4; page++) {   // PostgREST は1回1000件まで
      const part = await sbGet(
        env,
        `/rest/v1/baby_events?select=title,url,zoo_id,species,published_at` +
        `&source_kind=eq.googlenews&signal_birth=eq.true&species=not.is.null&published_at=gte.${sinceIso}` +
        `&order=published_at.desc&offset=${page * 1000}&limit=1000`
      );
      if (!Array.isArray(part) || !part.length) break;
      rows.push(...part);
      if (part.length < 1000) break;
    }
    for (const r of rows) {
      const t = r?.title || '';
      if (!t || !hasBirthContext(t) || isNonBirthStory(t) || isNewsNonBirth(t) || isSpeciesFalseHit(t, r.species)) continue;
      if (otherFacilityReason(t, r.zoo_id, zooIndex.matcher)) continue;
      const z = canonicalZoo(zooIndex.canon, r.zoo_id || guessZooId(t, r.url || '', zooIndex));
      if (z && r.species) addCorroboration(idx, z, r.species, t, r.published_at);
    }
  } catch (e) {
    console.warn('[resolve] corroboration index unavailable', String(e));
  }
  return idx;
}

// 2026-12-15: 既存の子を (正規の園・種グループ) で引けるようにする（命名記事・続報の紐付け用）。
async function loadZooGroupBabies(env: Env, zooIndex: ZooIndex): Promise<ZooGroupBabies> {
  const idx: ZooGroupBabies = new Map();
  try {
    const rows = await sbGet(env, `/rest/v1/babies?select=id,zoo_id,species,birthday&limit=2000`);
    for (const r of (rows as any[] || [])) {
      const z = canonicalZoo(zooIndex.canon, r?.zoo_id || null);
      if (z && r?.species) addZooGroupBaby(idx, z, r.species, r.id, r.birthday || null);
    }
  } catch (e) {
    console.warn('[resolve] loadZooGroupBabies failed', String(e));
  }
  return idx;
}

const RESOLVE_RECENT_DAYS = 180;

type EventForResolve = {
  id: string;
  url: string;
  title: string | null;
  published_at: string | null;
  thumbnail_url: string | null;
  zoo_id: string | null;
  species: string | null;
  source_kind: string | null;
  signal_birth: boolean;
  signal_name: string | null;
  signal_age_days: number | null;
};

// フェーズA: 正式名(confirmed)の採否ゲート（PROP-20260608-04）
// 確度(高) もしくは 信頼ソース(公式site/press) のときだけ正式名を採用する。
// 種不明 / 純Latin単独トークン(例: Coqu) は厳格に弾く（誤名防止）。
const TRUSTED_SOURCE_KINDS = new Set(['site', 'press']);
function isLatinOnlyToken(s: string): boolean { return /^[A-Za-z]+$/.test(s); }

function decideConfirmedName(ev: EventForResolve): string | null {
  const ext = ev.title ? extractNameWithConfidence(ev.title) : null;
  const cand = (ext?.name || (ev.signal_name ? ev.signal_name.trim() : '')).trim();
  if (!cand) return null;
  // タイトル再抽出が取れた場合はその確度、無ければ ingest 時の signal_name を mid 扱い
  const conf: NameConfidence = ext?.confidence || 'mid';
  if (isUnnamedBaby(cand)) return null;
  // 種が不明な個体には名前を確定しない（Coqu のような種欠落＋断片名を排除）
  if (!ev.species) return null;
  const trusted = TRUSTED_SOURCE_KINDS.has(ev.source_kind || '');
  // 純Latin単独トークンは「高確度かつ信頼ソース」のときのみ許可
  if (isLatinOnlyToken(cand) && !(conf === 'high' && trusted)) return null;
  // 正式名にできるのは 高確度 または 信頼ソース由来 のみ（YouTube/mid 単独は不可）
  if (!(conf === 'high' || trusted)) return null;
  return cand.slice(0, 100);
}

// フェーズC: 既存babyの照合をメモリ化（per-event SELECTを廃しサブリクエスト削減）
type BabyMatchIndex = Map<string, Array<{ id: string; birthday: string }>>;
async function loadBabyMatchIndex(env: Env): Promise<BabyMatchIndex> {
  const idx: BabyMatchIndex = new Map();
  try {
    const rows = await sbGet(env, `/rest/v1/babies?select=id,zoo_id,species,birthday&birthday=not.is.null&limit=2000`);
    for (const r of (rows as any[] || [])) {
      if (!r.zoo_id || !r.species || !r.birthday) continue;
      const key = `${r.zoo_id}|${r.species}`;
      if (!idx.has(key)) idx.set(key, []);
      idx.get(key)!.push({ id: r.id, birthday: r.birthday });
    }
  } catch (e) { console.warn('[resolve] loadBabyMatchIndex failed', e); }
  return idx;
}
function findExistingBaby(idx: BabyMatchIndex, zooId: string, species: string, bday: string): string | null {
  const arr = idx.get(`${zooId}|${species}`);
  if (!arr) return null;
  const t = new Date(bday).getTime();
  for (const x of arr) {
    const d = Math.abs(new Date(x.birthday).getTime() - t) / 86400000;
    if (d <= MATCH_DAYS) return x.id;
  }
  return null;
}

// F4: NULL誕生日の回収時に二重作成を防ぐ「(zoo|species)→近接個体」インデックス。
//   対象＝NULL誕生日（要裏取りのなまえ待ち）＋直近 NULL_BDAY_DEDUP_DAYS 日に作成された個体。
async function loadRecentZooSpeciesIndex(env: Env): Promise<ZooSpeciesIndex> {
  const idx: ZooSpeciesIndex = new Map();
  try {
    const sinceIso = new Date(Date.now() - NULL_BDAY_DEDUP_DAYS * 86400000).toISOString();
    const rows = await sbGet(env, `/rest/v1/babies?select=id,zoo_id,species,birthday,created_at&or=(birthday.is.null,created_at.gte.${sinceIso})&limit=2000`);
    for (const r of (rows as any[] || [])) {
      if (!r.zoo_id || !r.species) continue;
      addToZooSpeciesIndex(idx, r.zoo_id, r.species, r.id);
    }
  } catch (e) { console.warn('[resolve] loadRecentZooSpeciesIndex failed', e); }
  return idx;
}

function scoreForCreate(ev: EventForResolve, zooId: string | null): number {
  let score = 0;
  if (ev.source_kind === 'site' || ev.source_kind === 'press') score += 2;
  else if (ev.source_kind === 'youtube') score += 1;
  if (ev.signal_birth) score += 2;
  // 2026-12-15: ソース紐付けの zoo_id だけでなく、タイトルから特定した園も数える
  //   （広域GoogleNews由来は zoo_id=null のため、どれだけ報道されても点数2で作成に届かなかった）
  if (zooId) score += 1;
  if (ev.signal_age_days !== null) score += 1;
  else if (parseDateToISODateOnly(ev.title || '')) score += 1;
  return score;
}

function inferBirthday(ev: EventForResolve): string | null {
  // F1(2026-06-25): 掲載/配信日の除外＋誕生文脈ゲートは ./birthday に集約。
  return inferBirthdayFromTitle(ev.title, ev.published_at || null);
}

async function resolveBabyEntitiesJob(env: Env) {
  const started = new Date();

  // 未処理イベントを少量だけ取得（件数制限）
  // 2026-07-27 デッドロック修正:
  //   旧実装は「種が不明なイベント」を processed_at を付けずに defer していたが、
  //   species は取り込み時に確定して再計算されないため、同じイベントが毎回キュー先頭を
  //   占有し続け、created=0 が常態化していた（未処理 4,116件・最古 2025-09-22 が滞留）。
  //   → 処理できない種nullを最初から除外し、さらに古すぎる記事を対象外にする。
  //     ・種null は SPECIES_MAP 更新時の backfill で救済する（sql/ に手順を記録）
  //     ・古い記事から「いま生まれた赤ちゃん」を作らないよう RESOLVE_RECENT_DAYS で足切り
  const sinceIso = new Date(Date.now() - RESOLVE_RECENT_DAYS * 86400_000).toISOString();
  const events: EventForResolve[] = await sbGet(
    env,
    `/rest/v1/baby_events` +
    `?select=id,url,title,published_at,thumbnail_url,zoo_id,species,source_kind,signal_birth,signal_name,signal_age_days` +
    `&processed_at=is.null` +
    // PROP-20260608-04 フェーズB: 誕生確度を主対象に。2026-12-15: 「愛称投票」「名前が決定」などの命名記事も
    //   既存の子へ紐付けるために対象へ入れる（誕生キーワードを含まず、これまで一度も処理されていなかった）。
    `&species=not.is.null` +   // 種不明は作成できない＝キューを塞ぐだけなので最初から除外
    `&and=(or(signal_birth.eq.true,title.like.*${encodeURIComponent('愛称')}*,title.like.*${encodeURIComponent('名前')}*,title.like.*${encodeURIComponent('命名')}*),` +
    `or(published_at.gte.${sinceIso},and(published_at.is.null,source_kind.neq.site)))` + // 古い記事から幻の赤ちゃんを作らない
    // B-1(2026-07-29): site(園公式サイト)は一覧に過去数年分が並ぶ。日付が取れないものを
    //   通すと古い誕生記事が「いまの赤ちゃん」になるため、site だけは日付必須にする。
    `&order=published_at.desc.nullslast` +
    `&limit=${RESOLVE_BATCH_LIMIT}`
  );

  if (!Array.isArray(events) || events.length === 0) {
    await logJob(env, { job: 'resolve_babies', ok: true, started_at: started, finished_at: new Date(), processed: 0, linked: 0, created: 0 });
    return;
  }

  // ここで一度だけ zoo インデックス＋既存baby照合インデックスを読み込む
  const zooIndex = await loadZooIndex(env);
  const babyIndex = await loadBabyMatchIndex(env);
  const recentIndex = await loadRecentZooSpeciesIndex(env);  // F4 冪等用
  const rejections = await loadRejections(env);               // B-3 却下リスト
  const staleBirths = await loadStaleBirthIndex(env);        // B-4 過去年の誕生イベント
  const corroboration = await loadCorroborationIndex(env, zooIndex); // 2026-12-15 何媒体が報じたか
  const zooGroupBabies = await loadZooGroupBabies(env, zooIndex);   // 2026-12-15 同じ園・種の最近の子
  const nowMs = Date.now();

  let linked = 0, created = 0, processed = 0;

  const processedIds: string[] = [];         // 後でまとめて processed_at を付ける
  const linkRows: Array<{baby_id: string, event_id: string}> = []; // 後でまとめて POST

  for (const ev of events) {
    processed++;
    processedIds.push(ev.id);

    // 2026-11-05 総点検: 出生ではない「誕生」（誕生日会・施設の誕生 等）と、園紐付きソースに混入した
    //   他園・海外・水族館の記事は、作成もリンクもしない（既存個体に別園の記事が紐付く誤リンクも防ぐ）。
    if (isNonBirthStory(ev.title)) {
      console.info('[resolve] non-birth story (birthday event / facility etc.), skip:', ev.title?.slice(0, 60));
      continue;
    }
    const otherReason = otherFacilityReason(ev.title, ev.zoo_id, zooIndex.matcher);
    if (otherReason) {
      console.info('[resolve] other-facility story, skip:', otherReason, ev.title?.slice(0, 60));
      continue;
    }
    // 2026-12-15: 誕生日・個体の移動・訃報・特集記事など、出生の知らせではない話題
    if (isNewsNonBirth(ev.title)) {
      console.info('[resolve] not a birth announcement, skip:', ev.title?.slice(0, 60));
      continue;
    }
    // 2026-12-15: 種名の取り違え（「セントラル」の中の「トラ」、「サイズ」の中の「サイ」など）
    if (isSpeciesFalseHit(ev.title, ev.species)) {
      console.info('[resolve] species false hit, skip:', ev.species, ev.title?.slice(0, 60));
      continue;
    }

    const bday = inferBirthday(ev);

    // ev.zoo_id が無ければ title/url から推定（2026-12-15: 重複zoo行は正規のzoo_idへ寄せる）
    const guessedZooId = (!ev.zoo_id)
      ? guessZooId(ev.title || '', ev.url || '', zooIndex)
      : null;
    const zooIdForEvent = canonicalZoo(zooIndex.canon, ev.zoo_id || guessedZooId || null);
    const isNamingOnly = !ev.signal_birth;  // 命名記事（愛称投票・名前決定など）＝既存の子へ紐付けるだけ

    // 既存 babies へ一致探索（zoo_id, species, birthday±k日）
    let targetBabyId: string | null = null;

    if (zooIdForEvent && ev.species && bday) {
      targetBabyId = findExistingBaby(babyIndex, zooIdForEvent, ev.species, bday);
    }

    const canCreate = !isNamingOnly && scoreForCreate(ev, zooIdForEvent) >= CREATE_THRESHOLD;

    if (targetBabyId) {
      linkRows.push({ baby_id: targetBabyId, event_id: ev.id });
      linked++;
      continue;
    }

    // 2026-12-15: 誕生日がタイトルにない記事（続報・命名記事など）は、同じ園・同じ種で直近1年に生まれた子がいれば
    //   作らずにその子へ紐付ける。命名記事が紐付くことで name_fill に材料が入る。
    //   GoogleNews はタイトルの日付が「公開日」「◯月生まれの別の子」など誕生日でないことが多いので、日付があっても同じ扱い。
    if ((!bday || ev.source_kind === 'googlenews') && zooIdForEvent && ev.species) {
      const sib = findRecentSibling(zooGroupBabies, zooIdForEvent, ev.species, nowMs);
      if (sib) {
        linkRows.push({ baby_id: sib, event_id: ev.id });
        linked++;
        continue;
      }
    }

    if (canCreate) {
      // zoo_id が解決できない場合はスキップ（外部キー制約エラー防止）
      if (!zooIdForEvent) {
        console.warn('[resolve] zoo_id unresolved, skipping baby creation for:', ev.title?.slice(0, 80));
        continue;
      }
      // フェーズB: 種が不明な誕生イベントは作成しない（Coqu型の誤登録防止）。再試行のため defer。
      if (!ev.species) {
        processedIds.splice(processedIds.indexOf(ev.id), 1);
        console.info('[resolve] species unknown, deferring:', ev.title?.slice(0, 60));
        continue;
      }
      // F2(2026-06-25): 実誕生日が題名から取れない誕生イベントの扱い。
      //   旧実装は一律スキップ→取りこぼし（誕生記事430件で作成ほぼ0）。
      //   信頼できる出所（公式/プレス）のみ NULL 誕生日の「なまえ待ち」として回収する。
      //   独自文が無いため SSG の isThinBaby で自動 noindex＝薄ページは検索に出ない。
      //   日次原文化ルーティンが本文/公式で誕生日と独自文を補完し、index 復帰させる。
      if (!bday) {
        // 出所＋「誕生動詞」を併用して精度を担保（roundup/一覧記事や継続youtubeを除外）。
        if (!isTrustedBirthSource(ev.source_kind) || !hasBirthContext(ev.title)) {
          console.info('[resolve] no date & not a clear birth article, skip:', ev.title?.slice(0, 60));
          continue;
        }
        // F4 冪等: 同(zoo,species)の近接個体があればリンクのみ（二重作成防止）
        const dupId = findRecentByZooSpecies(recentIndex, zooIdForEvent as string, ev.species as string);
        if (dupId) {
          linkRows.push({ baby_id: dupId, event_id: ev.id });
          linked++;
          continue;
        }
        // B-4: 同じ(園・種グループ)に前年以前の誕生イベントが既にあるなら、
        //      日付の取れない今回の記事は「過去の話題の再浮上」を疑って作成しない。
        //      2026-12-15: ただし3媒体以上が記事の前後21日に報じていれば、いまの話題として扱う。
        if (staleBirths.has(zooSpeciesKey(zooIdForEvent as string, ev.species as string))
            && outletCount(corroboration, zooIdForEvent as string, ev.species as string, ev.published_at) < MIN_OUTLETS_STALE) {
          console.info('[resolve] stale-story suspected (past-year birth exists), skip:',
            ev.species, ev.title?.slice(0, 60));
          continue;
        }
        // 以降の作成処理へ：birthday は null のまま provisional 作成
      }
      // 2026-12-15: GoogleNews 由来は、別々の2媒体以上が記事の前後21日に同じ園・同じ種の誕生を報じているときだけ作る。
      //   1媒体だけの記事（再配信・誤読・特集の一部）から作らないための裏付け条件。
      if (ev.source_kind === 'googlenews'
          && outletCount(corroboration, zooIdForEvent as string, ev.species as string, ev.published_at) < MIN_OUTLETS) {
        console.info('[resolve] googlenews not corroborated (<2 outlets), skip:', ev.species, ev.title?.slice(0, 60));
        continue;
      }
      // B-3: 却下リスト照合（作成の直前）。人手で消した(園,種)は期限内なら作らない。
      if (rejections.has(zooSpeciesKey(zooIdForEvent as string, ev.species as string))) {
        console.info('[resolve] rejected (zoo,species), skip:', ev.species, ev.title?.slice(0, 60));
        continue;
      }
      // フェーズB: 誕生で作成。命名は確度ゲートを通った時だけ confirmed。
      // 名前が取れない誕生イベントは provisional（なまえ待ち）として作成する。
      const resolvedName = decideConfirmedName(ev);  // null = なまえ待ち
      const row: Record<string, unknown> = {
        name: resolvedName,                          // null 許容（B-DBで NOT NULL 解除済み）
        name_status: resolvedName ? 'confirmed' : 'provisional',
        species: ev.species,
        birthday: bday,
        // 2026-12-15: 記事のOGP画像（ニュースサイトの写真・園のロゴ）は入れない。
        //   第三者画像の直リンクは権利面・AdSense面で危ない。画像は公式X投稿の埋め込みを人が付ける。
        thumbnail_url: null,
        zoo_id: zooIdForEvent,
      };
      // babies INSERT — 重複(409)は既存IDを引いてリンクのみ追加
      const babyRes = await fetch(`${env.SUPABASE_URL}/rest/v1/babies`, {
        method: 'POST',
        headers: {
          'apikey': env.SUPABASE_SERVICE_ROLE,
          'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=representation',
        },
        body: JSON.stringify([row]),
      });
      let newId: string | undefined;
      if (babyRes.ok) {
        const createdRows = await babyRes.json().catch(()=>[]) as any[];
        newId = createdRows?.[0]?.id as string | undefined;
        if (newId) {
          linkRows.push({ baby_id: newId, event_id: ev.id }); created++;
          if (bday) { const k = `${zooIdForEvent}|${ev.species}`; if (!babyIndex.has(k)) babyIndex.set(k, []); babyIndex.get(k)!.push({ id: newId, birthday: bday }); }
          // F4: NULL/新規も近接インデックスへ積み、同run内の重複作成を防ぐ
          addToZooSpeciesIndex(recentIndex, zooIdForEvent as string, ev.species as string, newId);
          addZooGroupBaby(zooGroupBabies, zooIdForEvent as string, ev.species as string, newId, bday);
        }
      } else if (babyRes.status === 409) {
        // 重複キー → 名前があれば既存babyのIDを検索してリンクだけ追加（provisionalのnull名はスキップ）
        if (resolvedName) {
          const existing = await sbGet(env, `/rest/v1/babies?name=eq.${encodeURIComponent(resolvedName)}&zoo_id=eq.${zooIdForEvent}&select=id&limit=1`);
          newId = Array.isArray(existing) ? existing[0]?.id as string | undefined : undefined;
          if (newId) { linkRows.push({ baby_id: newId, event_id: ev.id }); linked++; }
        }
      } else {
        const t = await babyRes.text().catch(()=>'');
        throw new Error(`Supabase POST /rest/v1/babies -> ${babyRes.status}: ${t}`);
      }
    }
    // 一致せず閾値未満: 何もしない（候補は将来拡張）
  }

  // まとめてリンク upsert
  for (const part of chunk(linkRows, LINKS_CHUNK)) {
    if (part.length) await sbPost(env, '/rest/v1/baby_links', part);
  }

  // まとめて processed_at を付与
  const now = nowIso();
  for (const part of chunk(processedIds, PATCH_CHUNK)) {
    const inList = part.join(',');
    await sbPatch(env, `/rest/v1/baby_events?id=in.(${inList})`, { processed_at: now });
  }

  console.log('RESOLVE STATS (batched)', { processed, linked, created });
  await logJob(env, {
    job: 'resolve_babies', ok: true, started_at: started, finished_at: new Date(),
    processed, linked, created
  });
}

// -------------------------------
// 名前補完ジョブ: 名前が未判明の babies を対象に、
//   リンクされた baby_events の title から再抽出して UPDATE
// -------------------------------
const NAME_FILL_BATCH = 50; // 1回に処理する未命名 baby 数

async function runNameFillJob(env: Env) {
  const started = new Date();
  let checked = 0, filled = 0, skipped = 0;

  try {
    // 1) 名前が NULL または '赤ちゃん%' の babies を取得
    // 2026-12-17: 旧実装は1頭ごとに baby_links を問い合わせていた（1+N リクエスト）。未命名が50頭に達した 12/16 未明から
    //   Workers Free の 50 subrequest 上限を超えて落ち、記録すら残らなくなっていた。リンク先の記事を埋め込みで1回に取る。
    const unnamed: Array<{ id: string; name: string | null; species: string | null;
      baby_links?: Array<{ baby_events: { title: string | null; signal_name: string | null; source_kind: string | null; species: string | null } | null }> }> = await sbGet(
      env,
      `/rest/v1/babies` +
      `?select=id,name,species,baby_links(baby_events(title,signal_name,source_kind,species))` +
      `&or=(name.is.null,name.like.赤ちゃん*,name.like.*の赤,name.like.*の子,name.like.*ベビー,name.like.*動物園*,name.like.*水族館*)` +
      `&order=created_at.desc` +   // 新しい子ほど命名が近い。id順だと同じ50頭しか見なかった
      `&limit=${NAME_FILL_BATCH}`
    );

    if (!Array.isArray(unnamed) || unnamed.length === 0) {
      console.log('NAME_FILL: 未命名の babies なし');
      await logJob(env, { job: 'name_fill', ok: true, started_at: started, finished_at: new Date(), checked: 0, filled: 0, skipped: 0 });
      return;
    }

    for (const baby of unnamed) {
      checked++;

      // 2) この baby にリンクされた baby_events（1回目の問い合わせで埋め込み取得済み）
      const links = (baby.baby_links || []).slice(0, 20);

      if (!Array.isArray(links) || links.length === 0) {
        skipped++;
        continue;
      }

      // 3) 各イベントから confirmed にできる名前を確度ゲートで決定（PROP-20260608-04 B-4）
      //    高確度 or 公式/プレス由来のときのみ昇格。baby.species を種として渡す。
      let foundName: string | null = null;
      for (const link of links) {
        const ev = link.baby_events;
        if (!ev) continue;
        const name = decideConfirmedName({
          id: '', url: '', title: ev.title, published_at: null, thumbnail_url: null,
          zoo_id: null, species: ev.species || baby.species, source_kind: ev.source_kind,
          signal_birth: true, signal_name: ev.signal_name, signal_age_days: null,
        });
        if (name) { foundName = name; break; }
      }

      if (!foundName) {
        skipped++;
        continue;
      }

      // 4) 名前が取れた → babies.name を UPDATE ＋ confirmed 昇格
      await sbPatch(env, `/rest/v1/babies?id=eq.${baby.id}`, { name: foundName, name_status: 'confirmed' });
      console.log(`NAME_FILL: ${baby.id} (${baby.species || '?'}) → "${foundName}"`);
      filled++;
    }

    console.log('NAME_FILL STATS', { checked, filled, skipped });
    await logJob(env, { job: 'name_fill', ok: true, started_at: started, finished_at: new Date(), checked, filled, skipped });
  } catch (e) {
    await logJob(env, { job: 'name_fill', ok: false, started_at: started, finished_at: new Date(), error: String(e) });
    throw e;
  }
}


// -------------------------------
// SNS自動投稿ジョブ: 新着 babies を X (Twitter) へ自動ツイート
// cron: 40 * * * * （毎時40分 — resolve/name_fill の後）
// 必要 Secrets: X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_TOKEN_SECRET
// -------------------------------

/** パーセントエンコード（RFC 3986） */
function penc(s: string): string {
  return encodeURIComponent(s)
    .replace(/!/g, '%21').replace(/'/g, '%27').replace(/\(/g, '%28')
    .replace(/\)/g, '%29').replace(/\*/g, '%2A');
}

/** OAuth 1.0a Authorization ヘッダーを生成 */
async function buildOAuth1Header(
  method: string,
  url: string,
  env: { X_API_KEY?: string; X_API_SECRET?: string; X_ACCESS_TOKEN?: string; X_ACCESS_TOKEN_SECRET?: string }
): Promise<string> {
  const nonce = crypto.randomUUID().replace(/-/g, '');
  const ts    = String(Math.floor(Date.now() / 1000));

  const oauthParams: Record<string, string> = {
    oauth_consumer_key:     env.X_API_KEY!,
    oauth_nonce:            nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp:        ts,
    oauth_token:            env.X_ACCESS_TOKEN!,
    oauth_version:          '1.0',
  };

  // Twitter API v2 + JSON body: ボディパラメータは署名に含めない
  const paramStr = Object.entries(oauthParams)
    .sort(([a], [b]) => a < b ? -1 : 1)
    .map(([k, v]) => `${penc(k)}=${penc(v)}`)
    .join('&');

  const baseStr = `${method.toUpperCase()}&${penc(url)}&${penc(paramStr)}`;
  const signingKey = `${penc(env.X_API_SECRET!)}&${penc(env.X_ACCESS_TOKEN_SECRET!)}`;

  const cryptoKey = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(signingKey),
    { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(baseStr));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig)));

  oauthParams['oauth_signature'] = sigB64;

  const header = 'OAuth ' + Object.entries(oauthParams)
    .sort(([a], [b]) => a < b ? -1 : 1)
    .map(([k, v]) => `${penc(k)}="${penc(v)}"`)
    .join(', ');

  return header;
}

/** X API v2 でツイートを投稿 */
async function postTweet(env: Env, text: string): Promise<void> {
  const url = 'https://api.twitter.com/2/tweets';
  const authHeader = await buildOAuth1Header('POST', url, env);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Authorization': authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`X API ${res.status}: ${t.slice(0, 200)}`);
  }
}

/** 新着 babies を X へ自動投稿（毎時 :40 に実行） */
/** baby のページが本番に存在するか。UUID URL `/babies/{id}/` は slug へ 301。404 は未ビルド（新規は翌ビルド後に拾う）。 */
async function babyPageIsLive(id: string): Promise<boolean> {
  try {
    const res = await fetch(`https://zoobabies.jp/babies/${id}/`, { method: 'GET', redirect: 'manual' });
    return res.status === 200 || res.status === 301 || res.status === 308;
  } catch { return false; }
}

/**
 * X 自動投稿（毎日 JST 8時に1件・resolve cron に piggyback）。
 * 選定：x_posted_at IS NULL かつ 品質ゲート（confirmed / 名前あり / editorial_note あり / public / 写真あり）。
 * 並び：birthday 新しい順 → 本物の新規誕生が自然に最優先（誕生速報）。在庫は順に消化（今会える赤ちゃん）。
 * 冪等：投稿後に x_posted_at を記録し二度と投稿しない。失敗時は記録せず翌日リトライ。
 * URL：UUID 形式（SSG が slug へ 301 リダイレクトを生成済み・堅牢）。投稿前にページ実在を確認。
 */
async function runSocialJob(env: Env): Promise<void> {
  const started = new Date();
  // クレデンシャル未設定ならスキップ（設定前は無音）
  if (!env.X_API_KEY || !env.X_API_SECRET || !env.X_ACCESS_TOKEN || !env.X_ACCESS_TOKEN_SECRET) {
    console.log('SOCIAL: X credentials not set — skipping');
    return;
  }

  // 品質ゲート＋未投稿のみ。birthday 新しい順に候補を数件取得。
  let candidates: Array<{ id:string; name:string|null; species:string|null; zoo_id:string|null; birthday:string|null }> = [];
  try {
    candidates = await sbGet(env,
      `/rest/v1/babies?select=id,name,species,zoo_id,birthday` +
      `&x_posted_at=is.null` +
      `&name_status=eq.confirmed` +
      `&display_status=eq.public` +
      `&name=not.is.null` +
      `&editorial_note=not.is.null` +
      `&thumbnail_url=not.is.null` +
      `&order=birthday.desc.nullslast&limit=5`
    );
  } catch (e) {
    // x_posted_at 列が未追加など → 安全に中断（piggyback 元の resolve は壊さない）
    console.error('SOCIAL: candidate query failed (x_posted_at 列未追加の可能性)', String(e));
    await logJob(env, { job: 'social', ok: false, started_at: started, finished_at: new Date(), error: String(e) });
    return;
  }

  if (!Array.isArray(candidates) || candidates.length === 0) {
    console.log('SOCIAL: 投稿候補なし');
    await logJob(env, { job: 'social', ok: true, started_at: started, finished_at: new Date(), checked: 0, posted: 0 });
    return;
  }

  // zoo_id → 動物園名をまとめて取得
  const zooIds = [...new Set(candidates.map(b => b.zoo_id).filter(Boolean))] as string[];
  const zooMap: Record<string, string> = {};
  if (zooIds.length) {
    const zoos: Array<{ id: string; name: string }> = await sbGet(env,
      `/rest/v1/zoos?select=id,name&id=in.(${zooIds.join(',')})`
    );
    for (const z of (zoos || [])) zooMap[z.id] = z.name;
  }

  // 1日1件：ページが本番に存在する最初の候補を投稿
  let posted = 0, checked = 0;
  for (const baby of candidates) {
    checked++;
    if (!(await babyPageIsLive(baby.id))) {
      console.log(`SOCIAL: page not live yet, skip [${baby.name}]`);
      continue;
    }
    const zooName = (baby.zoo_id && zooMap[baby.zoo_id]) || '動物園';
    const species = baby.species || '動物';
    const name    = baby.name || '赤ちゃん';
    const pageUrl = `https://zoobabies.jp/babies/${baby.id}/`;

    // 誕生から45日以内は「誕生速報」、それ以外は「今会える赤ちゃん」
    const bms = baby.birthday ? Date.parse(baby.birthday) : NaN;
    const isFresh = Number.isFinite(bms) && (Date.now() - bms) <= 45 * 24 * 3600 * 1000;

    const head = isFresh
      ? [`🍼【誕生速報】`, ``, `${species}の赤ちゃん「${name}」が生まれました！`]
      : [`🍼 今会える赤ちゃん`, ``, `${species}の「${name}」`];

    const text = [
      ...head,
      ``,
      `📍 ${zooName}`,
      ``,
      `詳細・写真はこちら👇`,
      pageUrl,
      ``,
      `#どうベビ #動物の赤ちゃん #${species}`,
    ].join('\n');

    try {
      await postTweet(env, text);
      await sbPatch(env, `/rest/v1/babies?id=eq.${baby.id}`, { x_posted_at: new Date().toISOString() });
      console.log(`SOCIAL: tweeted [${name}/${species}] fresh=${isFresh}`);
      posted++;
      break; // 1日1件
    } catch (e) {
      console.error(`SOCIAL: tweet failed [${name}]`, String(e));
      break; // 失敗時は x_posted_at を更新せず、翌日リトライ（レート保護で次候補は試さない）
    }
  }

  await logJob(env, { job: 'social', ok: true, started_at: started, finished_at: new Date(), checked, posted });
}

// -------------------------------
// 収集ジョブ: 動物園（Wikipedia）※現行維持
// -------------------------------
async function runZoosJob(env: Env) {
  const started = new Date();
  let total = 0, inserted = 0, skipped = 0;

  try {
    const api = 'https://ja.wikipedia.org/w/api.php?action=query&list=categorymembers&cmtitle=Category:%E6%97%A5%E6%9C%AC%E3%81%AE%E5%8B%95%E7%89%A9%E5%9C%92&cmlimit=500&format=json&origin=*';
    const res = await fetch(api, {
      headers: {
        'User-Agent': 'BabyAnimalsCrawler/1.0 (+https://babyanimals.pages; contact: co.az.mu@gmail.com)',
        'Accept': 'application/json'
      },
      cf: { cacheTtl: 3600 }
    });
    if (!res.ok) throw new Error(`wikipedia -> ${res.status}`);
    const json: any = await res.json();
    // ns=0 のみ（通常記事）に絞る。ns=14 はサブカテゴリ（"Category:XXX"）で zoos に不要
    const members: any[] = (json?.query?.categorymembers || []).filter((m: any) => m.ns === 0);
    total = members.length;

    const nameSet = new Set<string>();
    for (const m of members) {
      const clean = (m?.title || '').replace(/\s*\(.*?\)\s*/g, '').trim();
      if (clean) nameSet.add(clean);
    }

    const rows = Array.from(nameSet).map(name => ({ name }));
    for (const part of chunk(rows, 500)) {
      if (part.length) await sbPost(env, '/rest/v1/zoos?on_conflict=name', part);
      inserted += part.length;
    }

    console.log('ZOOS JOB STATS', { total, uniqueRows: rows.length });
    await logJob(env, { job: 'zoos', ok: true, started_at: started, finished_at: new Date(), total, inserted, skipped });
  } catch (e) {
    await logJob(env, { job: 'zoos', ok: false, started_at: started, finished_at: new Date(), error: String(e) });
    throw e;
  }
}

// -------------------------------
// スケジュール・エントリポイント
// -------------------------------

// ------------------------------------------------------------------
// 一度きりの保守ジョブ（2026-07-29）: 既存 site イベントの published_at を後追いで埋める。
// upsertBabyEvents は Prefer: resolution=ignore-duplicates のため既存行が更新されず、
// B-1 の日付抽出を入れても「すでに取り込み済みの記事」は published_at が null のまま残る。
// resolve 側で site かつ日付なしは対象外にしたので害はないが、死蔵在庫になるため埋め直す。
// デプロイ済みの extractSiteDate をそのまま通すので、B-1 の実データ検証も兼ねる。
// 使い方: /run?job=sitedate_backfill&token=...&offset=0&limit=30
// Cloudflare Free は subrequest 50/invocation のため limit は 30 程度に抑えて繰り返す。
// ------------------------------------------------------------------
async function runSiteDateBackfillJob(env: Env, offset: number, limit: number): Promise<any> {
  const started = new Date();
  const rows = await sbGet(
    env,
    `/rest/v1/baby_events?select=id,url,title` +
    `&source_kind=eq.site&published_at=is.null` +
    `&order=created_at.asc&offset=${offset}&limit=${limit}`
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: true, job: 'sitedate_backfill', offset, scanned: 0, filled: 0, unresolved: 0, done: true };
  }

  let filled = 0;
  const unresolved: string[] = [];
  for (const r of rows as Array<{ id: string; url: string; title: string }>) {
    try {
      const res = await fetch(r.url, { headers: SITE_FETCH_HEADERS, cf: { cacheTtl: 0 } });
      if (!res.ok) { unresolved.push(`HTTP${res.status} ${r.url}`); continue; }
      const html = await res.text();
      const pub = extractSiteDate(html, r.url);
      if (!pub) { unresolved.push(`nodate ${(r.title || '').slice(0, 40)}`); continue; }
      await sbPatch(env, `/rest/v1/baby_events?id=eq.${r.id}`, { published_at: pub });
      filled++;
    } catch (e) {
      unresolved.push(`error ${r.url} ${String(e).slice(0, 60)}`);
    }
  }

  const result = {
    ok: true, job: 'sitedate_backfill', offset, scanned: rows.length,
    filled, unresolved: unresolved.length, samples: unresolved.slice(0, 5),
    done: rows.length < limit
  };
  await logJob(env, {
    job: 'sitedate_backfill', ok: true, started_at: started, finished_at: new Date(),
    processed: rows.length, linked: 0, created: filled
  });
  console.log('SITEDATE BACKFILL', result);
  return result;
}

export default {
  async scheduled(event: ScheduledEvent, env: Env, _ctx: ExecutionContext) {
    try {
      // 例:
      //  0 * * * *    -> ニュース/RSS/YouTube/GoogleNews → イベント化
      //  5 * * * *    -> 公式サイト一覧 → 記事抽出 → イベント化
      //  30 18 * * *  -> 動物園一覧
      //  10 * * * *   -> イベント解決（babies確定/更新）
      if (event.cron === '0 * * * *') {
        await runNewsJob(env);
      } else if (event.cron === '5 * * * *') {
        await runSiteNewsJob(env);
      } else if (event.cron === '30 18 * * *') {
        await runZoosJob(env);
      } else if (event.cron === '10 * * * *') {
        await resolveBabyEntitiesJob(env);
        // piggyback: JST 8時台に1日1回 X 自動投稿（Free cron 5本上限のため独立cronにしない）
        const jstHour = (new Date().getUTCHours() + 9) % 24;
        if (jstHour === 8) {
          try { await runSocialJob(env); }
          catch (e) { console.error('SOCIAL piggyback failed', String(e)); }
        }
      } else if (event.cron === '25 * * * *') {
        await runNameFillJob(env);
      } else if (event.cron === '40 * * * *') {
        await runSocialJob(env);
      } else {
        console.log('unknown cron', event.cron);
      }
    } catch (e) {
      await logJob(env, { job: 'unknown', ok: false, error: String(e), started_at: new Date(), finished_at: new Date() });
      throw e;
    }
  },

  // 手動実行: /run?job=news|site|zoos|resolve&token=XXXX
  async fetch(req: Request, env: Env) {
    const { searchParams, pathname } = new URL(req.url);
    if (pathname === '/visits' || pathname.startsWith('/visits/')) return handleVisits(req, env);
    if (pathname.startsWith('/rank/')) return handleRank(req, env);
    if (pathname !== '/run') return new Response('ok');

    const token = searchParams.get('token') || '';
    const job = (searchParams.get('job') || '').toLowerCase();
    const ok = Boolean(token && env.RUN_TOKEN && token === env.RUN_TOKEN);
    if (!ok) return new Response('forbidden', { status: 403 });

    const started = new Date();
    const json = (o: unknown, status = 200) =>
      new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

    // 2026-12-16 GoogleNews の取得を GitHub Actions へ移管（scripts/news-fetch.mjs）
    //   news_targets: 次に取るべき googlenews ソース（last_checked が古い順）を返す
    //   news_ingest : Actions が取得した RSS 本文を受け取り、通常の news ジョブと同じ処理で保存する
    if (job === 'news_targets') {
      const limit = Math.min(Math.max(Number(searchParams.get('limit') || '20'), 1), 40);
      const rows = await sbGet(env,
        `/rest/v1/sources?select=id,url&enabled=eq.true&kind=eq.googlenews&order=last_checked.asc.nullsfirst&limit=${limit}`);
      return json({ ok: true, sources: rows });
    }
    if (job === 'news_ingest') {
      if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
      try {
        const body: any = await req.json();
        const items: Array<{ id: string; xml?: string; error?: string }> = Array.isArray(body?.items) ? body.items.slice(0, 10) : [];
        const ids = items.map(i => String(i.id || '')).filter(id => /^[0-9a-f-]{36}$/i.test(id));
        if (!ids.length) return json({ ok: false, error: 'no items' }, 400);
        // URL や種別はクライアントを信用せず DB から引き直す
        const rows = await sbGet(env, `/rest/v1/sources?select=*&kind=eq.googlenews&id=in.(${ids.join(',')})`) as any[];
        const byId = new Map((rows || []).map((r: any) => [r.id, r]));
        const prefetched: Prefetched[] = [];
        for (const it of items) {
          const src = byId.get(String(it.id));
          if (!src) continue;
          prefetched.push({ source: src, xml: typeof it.xml === 'string' ? it.xml.slice(0, 2_000_000) : undefined, error: it.error });
        }
        await runNewsJob(env, { prefetched, jobName: 'news(actions)->events+news_items' });
        return json({ ok: true, received: prefetched.length });
      } catch (e) {
        return json({ ok: false, error: String(e) }, 500);
      }
    }

    try {
      if (job === 'news')           await runNewsJob(env);
      else if (job === 'site')      await runSiteNewsJob(env);
      else if (job === 'zoos')      await runZoosJob(env);
      else if (job === 'resolve')   await resolveBabyEntitiesJob(env);
      else if (job === 'name_fill') await runNameFillJob(env);
      else if (job === 'social')    await runSocialJob(env);
      else if (job === 'sitedate_backfill') {
        const offset = Number(searchParams.get('offset') || '0');
        const limit  = Math.min(Number(searchParams.get('limit') || '30'), 40);
        const out = await runSiteDateBackfillJob(env, offset, limit);
        return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
      }
      else return new Response(JSON.stringify({ ok:false, error:'bad job', job }), { status:400, headers:{'content-type':'application/json'} });

      const logErr = await logJob(env, { job, ok: true, started_at: started, finished_at: new Date() });
      const okBody: Record<string, unknown> = { ok: true, job };
      if (logErr) okBody.log_warning = logErr;
      return new Response(JSON.stringify(okBody), { headers: { 'content-type': 'application/json' } });
    } catch (e) {
      const logErr2 = await logJob(env, { job, ok: false, error: String(e), started_at: started, finished_at: new Date() });
      const errBody: Record<string, unknown> = { ok: false, job, error: String(e) };
      if (logErr2) errBody.log_warning = logErr2;
      return new Response(JSON.stringify(errBody), { status: 500, headers: { 'content-type': 'application/json' } });
    }
  }
};
