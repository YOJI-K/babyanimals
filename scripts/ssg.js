#!/usr/bin/env node
/**
 * scripts/ssg.js — どうベビ 静的サイト生成スクリプト
 *
 * 実行: node scripts/ssg.js
 * 出力:
 *   web/babies/{id}/index.html  — 赤ちゃん個別ページ（全件）
 *   web/news/{id}/index.html    — ニュース個別ページ（全件）
 *   web/sitemap.xml             — サイトマップ（全URL）
 *
 * 環境変数（省略時は既存の公開キーを使用）:
 *   SUPABASE_URL       Supabase プロジェクト URL
 *   SUPABASE_ANON_KEY  Supabase anon key
 */

import fs   from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { ZOOS, HOTEL_AREAS, groupByPrefecture, hotelLink, toAffiliateMap } from './zoos-data.js';
import { SPECIES_GUIDES, ZOO_GUIDES, active as guideActive } from './page-guides.js';

// GitHub Actions は UTC で動くため、JST 06:00 のビルドでは「今日」が前日になり、
// 月初はカレンダーが前月のまま・誕生日当日の年齢が1つ若いまま出ていた。日付計算は日本時間にそろえる。
process.env.TZ = 'Asia/Tokyo';

const __dirname  = path.dirname(fileURLToPath(import.meta.url));

// 画像なし赤ちゃんの動物タイル／公式投稿判定（ブラウザと共通の web/assets/js/baby-tile.js を読み込む）
import vm from 'vm';
const DBBTile = (() => {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/assets/js/baby-tile.js'), 'utf-8'), { self: ctx });
  return ctx.DBBTile;
})();

/** 一覧カード（.dbb-bc__img）用：タイルを敷き、写真があれば上に重ねる */
function cardThumbParts(b, alt) {
  const img = b.thumbnail_url
    ? `<img src="${esc(b.thumbnail_url)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove();">`
    : '';
  return { thumb: DBBTile.tileHtml(b, 'card') + img, thumbCls: 'dbb-bc__img has-tile' };
}

/** 行カード（.dbb-brow__thumb）用 */
function rowThumbHtml(b, alt) {
  const img = b.thumbnail_url
    ? `<img src="${esc(b.thumbnail_url)}" alt="${esc(alt)}" loading="lazy" decoding="async" data-allow-big referrerpolicy="no-referrer" onerror="this.remove();">`
    : '';
  return `<div class="dbb-brow__thumb has-tile">${DBBTile.tileHtml(b, 'row')}${img}</div>`;
}

// 本番ディレクトリ web/ へ書き込むのは、環境変数 SSG_WRITE_PROD=1 が明示されたときだけ。
// GitHub Actions のワークフローがこれを設定する。それ以外（ローカル・サンドボックス）は
// web-local/ に書き出し、本番ファイルには一切触れない。
// 2026-09-22、構文確認のつもりの実行で web/ 20ファイルが上書きされた事故への恒久対策。
// ※ USE_MOCK はこれより後で定義されるため、ここで参照してはいけない。
//   --mock も自動的に web-local/ に出るため、--mock 単体の危険性は解消される。
const SSG_WRITE_PROD = process.env.SSG_WRITE_PROD === '1';
const WEB_DIR    = path.resolve(__dirname, SSG_WRITE_PROD ? '../web' : '../web-local');
console.log(SSG_WRITE_PROD
  ? '📁 出力先: web/ （本番）'
  : '📁 出力先: web-local/ （本番には書き込みません）');

// ─── アセットのキャッシュバスティング（PROP-20260609-05）──────────────
// JS/CSS の内容ハッシュをバージョンとして全HTMLの参照URLへ ?v= で付与する。
// Cloudflare Pages は /assets/* の Cache-Control を上書き（max-age=14400）し
// _headers で変更できないため、URL自体を変えて確実にキャッシュ更新させる。
// 内容が変わった時だけハッシュが変わる＝無駄な差分を出さず必要時のみ更新。
const ASSET_VER = (() => {
  try {
    const files = ['app.js', 'babies.js', 'news.js', 'analytics.js', 'favorites.js', 'baby-tile.js', 'visits.js', 'visits-admin.js']
      .map(f => path.join(__dirname, '../web/assets/js', f))
      .concat([path.join(__dirname, '../web/assets/css/style.css')]);
    const h = crypto.createHash('sha1');
    for (const f of files) { if (fs.existsSync(f)) h.update(fs.readFileSync(f)); }
    return h.digest('hex').slice(0, 8);
  } catch (e) { return String(Date.now()); }
})();

// web 配下の全 *.html のアセットURLへ ?v=ASSET_VER を付与（既存の ?v= は置換）
function versionAssets() {
  const reAsset = /((?:\.?\/)?assets\/(?:js|css)\/[A-Za-z0-9_.\-]+\.(?:js|css))(\?v=[0-9A-Za-z]+)?/g;
  const stack = [WEB_DIR];
  let n = 0;
  while (stack.length) {
    const dir = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of ents) {
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(fp);
      else if (ent.name.endsWith('.html')) {
        const html = fs.readFileSync(fp, 'utf-8');
        const out = html.replace(reAsset, (m, p1) => `${p1}?v=${ASSET_VER}`);
        if (out !== html) { fs.writeFileSync(fp, out, 'utf-8'); n++; }
      }
    }
  }
  console.log(`   🔖 アセットURLへバージョン付与: ${n} ページ (v=${ASSET_VER})`);
}
const SITE_BASE  = 'https://zoobabies.jp';

const SUPABASE_URL      = process.env.SUPABASE_URL      || 'https://hvhpfrksyytthupboaeo.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh2aHBmcmtzeXl0dGh1cGJvYWVvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTcwNTc4MzQsImV4cCI6MjA3MjYzMzgzNH0.e5w3uSzajTHYdbtbVGDVFmQxcwe5HkyKSoVM7tMmKaY';

// ─── ユーティリティ ─────────────────────────────────────────────────

/** HTML エスケープ */
function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** YYYY-MM-DD を「YYYY年MM月DD日」に */
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}年${String(d.getMonth() + 1).padStart(2, '0')}月${String(d.getDate()).padStart(2, '0')}日`;
}

/** 誕生日（西暦あり・カード表示用） PROP-20260609-03  例: 2026/6/1 */
function fmtBirthdayYMD(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 年齢（満年齢） */
function calcAgeYears(birthday) {
  if (!birthday) return null;
  const b = new Date(birthday);
  const now = new Date();
  let y = now.getFullYear() - b.getFullYear();
  const diffM = now.getMonth() - b.getMonth();
  if (diffM < 0 || (diffM === 0 && now.getDate() < b.getDate())) y--;
  return y;
}

/** 月齢（総月数） */
function calcAgeMonths(birthday) {
  if (!birthday) return null;
  const b = new Date(birthday);
  const now = new Date();
  let m = (now.getFullYear() - b.getFullYear()) * 12 + (now.getMonth() - b.getMonth());
  if (now.getDate() < b.getDate()) m--;
  return m;
}

/** 表示用年齢テキスト */
function ageText(birthday) {
  const y = calcAgeYears(birthday);
  if (y === null) return '年齢不明';
  if (y === 0) {
    const m = calcAgeMonths(birthday) ?? 0;
    const rem = m % 12;
    return rem > 0 ? `0歳（${rem}か月）` : '生後1か月未満';
  }
  return `${y}歳`;
}

/** pill の age suffix（CSS クラス用、最大3） */
function ageSuffix(birthday) {
  const y = calcAgeYears(birthday);
  return String(Math.min(y ?? 0, 3));
}

// ─── 表示名（名前未確定は「なまえ待ちベビー」）PROP-20260608-04 フェーズB ──
const PROVISIONAL_BABY_NAME = 'なまえ待ちベビー';
function displayBabyName(b) {
  const n = (b && b.name != null) ? String(b.name).trim() : '';
  if (!n || (b && b.name_status === 'provisional')) return PROVISIONAL_BABY_NAME;
  return n;
}

/** 実写真があるか（gstatic等の不適切サムネは無効扱い） */
function babyHasPhoto(b) {
  const u = (b && b.thumbnail_url) || '';
  return !!u && !/gstatic\.com|encrypted-tbn/.test(u);
}
/**
 * 薄ページ判定（AdSense対策C 強化版・2026-06-18）：
 * 「独自プロフィール（editorial_note）がある看板ページ」だけを index 対象とし、
 * それ以外（独自文なしの非看板ページ＝定型文のみ／写真なし／名前未確定）は noindex にする。
 * これにより検索対象の赤ちゃんページは全頭が独自文を持つ状態になる。
 * ※editorial_note を付与すれば自動的に index 対象へ復帰する（後方互換・運用で随時昇格）。
 */
// 2026-12-16 AdSense第6回分析：検索対象は「いま赤ちゃんの子」だけにする。
//   2024年以前生まれ（もう赤ちゃんではない）はページを残したまま noindex。一覧ページの index 判定にも使う。
const INDEX_BIRTH_FROM = '2025-01-01';
const GENERATE_NEWS_PAGES = false;  // 2026-12-16: 外部記事の転載ページ（/news/）を廃止
function isOldBaby(b) { return !!(b && b.birthday && String(b.birthday) < INDEX_BIRTH_FROM); }
function recentBabies(list) { return (list || []).filter(b => !isOldBaby(b)); }
const MIN_RECENT_FOR_HUB_INDEX = 2;   // 動物園・種類ページは「いまの赤ちゃん」2頭以上で index
const PREF_PAGE_MIN = 4;              // 都道府県ページは赤ちゃん4頭以上で生成（1〜3頭の入口だけのページを作らない）

/** 写真・公式投稿・（許可待ちで伏せている）園の写真のどれかがあるか */
function hasVisual(b) { return !!(b && (b.thumbnail_url || b.official_post_url || b.withheld_photo)); }

function isThinBaby(b) {
  if (isOldBaby(b)) return true;
  // 2026-12-16: 写真も公式投稿の埋め込みもないページは検索対象にしない（付いた時点で自動で index に戻る）
  // 許可待ちで写真を伏せている子（withheld_photo）は、写真がある子と同じ扱いにする
  if (!hasVisual(b)) return true;
  // 看板（独自プロフィールあり）は常に index
  if (b && b.editorial_note && String(b.editorial_note).trim()) return false;
  // 独自文なしの非看板ページは noindex（旧条件: 写真なし/名前未確定 を包含）
  return true;
}

/** カード見出し：なまえ待ちは種名主役で表示（PROP-20260613-01 P1#3） */
function babyCardHeading(b) {
  const n = displayBabyName(b);
  if (n === PROVISIONAL_BABY_NAME && b && b.species) return `${b.species}のなまえ待ちベビー`;
  return n;
}

/** なまえ待ちバッジ（名前未確定のみ。公募しているとは限らないので「募集中」とは書かない） */
function namingBadgeHtml(b) {
  return displayBabyName(b) === PROVISIONAL_BABY_NAME
    ? '<span class="dbb-badge dbb-badge--naming"><span class="dbb-badge__dot"></span>なまえ待ち</span>'
    : '';
}

// ─── slug ユーティリティ ────────────────────────────────────────────

function slugify(str) {
  if (!str) return '';
  return str
    .replace(/[（(]/g, '-').replace(/[）)]/g, '')
    .replace(/[　 　・]+/g, '-')
    .replace(/[「」『』【】。、！？〜～／＊]/g, '')
    .replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function makeBabySlug(b, usedSlugs) {
  const base = [slugify(b.name), slugify(b.species), slugify(b.zoo_name)]
    .filter(Boolean).join('-');
  if (!usedSlugs.has(base)) { usedSlugs.add(base); return base; }
  const fallback = `${base}-${b.id.replace(/-/g, '').slice(0, 8)}`;
  usedSlugs.add(fallback);
  return fallback;
}

function buildSlugMap(babies) {
  const usedSlugs = new Set();
  const map = new Map();
  for (const b of babies) {
    if (!b.id) continue;
    map.set(b.id, makeBabySlug(b, usedSlugs));
  }
  return map;
}

// ─── Supabase REST ──────────────────────────────────────────────────

async function sbFetch(urlPath) {
  const res = await fetch(`${SUPABASE_URL}${urlPath}`, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'Accept-Profile': 'public',
    },
  });
  if (!res.ok) throw new Error(`Supabase GET ${urlPath} → ${res.status} ${await res.text().catch(() => '')}`);
  return res.json();
}

// ─── ファイル出力 ───────────────────────────────────────────────────

function writeHtml(filePath, html) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, html, 'utf-8');
}

// ─── 孤児ページの掃除 ───────────────────────────────────────────────
// DB から削除された赤ちゃん/種の残存ページ（/babies/<slug>/ 等）を除去する。
// SSG は書き込みのみで削除を行わないため、削除済みエンティティのページが
// 永久に残り、検索インデックスや内部リンクに混入する問題への恒久対策。
// 安全策: 呼び出し側で「データ取得が成功している（件数>0）」を確認すること。
function pruneOrphanDirs(baseDir, validNames, label) {
  if (!fs.existsSync(baseDir)) return 0;
  const valid = new Set(validNames);
  let removed = 0;
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;   // index.html 等のファイルは温存
    if (valid.has(entry.name)) continue;  // 現役エンティティは温存
    fs.rmSync(path.join(baseDir, entry.name), { recursive: true, force: true });
    removed++;
  }
  if (removed) console.log(`   🧹 ${label}: 孤児ページ ${removed} 件を削除`);
  return removed;
}

// ─── 共通 HTML パーツ ───────────────────────────────────────────────

// GA4 計測ID（CF Pages ビルド環境変数 GA_MEASUREMENT_ID が優先、未設定時はプレースホルダ）
const GA_ID = process.env.GA_MEASUREMENT_ID || 'G-YRQJXRMEN2';

// Google AdSense（CF Pages 環境変数 ADSENSE_CLIENT / ADSENSE_SLOT_BABY で有効化）
// 承認後: Cloudflare Pages のダッシュボードで環境変数を設定し再デプロイ
// 2026-12-16: 審査のためサイト全ページに AdSense コード（自動広告用スクリプト）を入れる。広告枠（ins）は枠IDが設定されたときだけ出す。
const ADSENSE_CLIENT    = process.env.ADSENSE_CLIENT    || 'ca-pub-7279120932069417';
const ADSENSE_SLOT_BABY = process.env.ADSENSE_SLOT_BABY || 'XXXXXXXXXX';
// プレースホルダーのままなら広告を非表示（XXXXX が含まれる場合は未設定とみなす）
const ADSENSE_SCRIPT_ENABLED = !/X{5}/.test(ADSENSE_CLIENT);
const ADSENSE_ENABLED   = ADSENSE_SCRIPT_ENABLED && !/X{5}/.test(ADSENSE_SLOT_BABY);  // 広告枠（ins）の表示

function htmlHead({ title, desc, ogImage, canonical, jsonLd, extraMeta, extraJsonLd, ogType, robots }) {
  const og = ogImage || `${SITE_BASE}/assets/img/og.png`;
  const ogTypeVal = ogType || 'article';
  return `<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <meta name="robots" content="${robots || 'index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1'}" />
  <meta name="theme-color" content="#ffd6e3" />
  <meta name="format-detection" content="telephone=no" />
  <meta property="og:type" content="${ogTypeVal}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:image" content="${esc(og)}" />
  <meta property="og:image:alt" content="${esc(title)}" />
  <meta property="og:url" content="${esc(canonical)}" />
  <meta property="og:site_name" content="どうベビ" />
  <meta property="og:locale" content="ja_JP" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(desc)}" />
  <meta name="twitter:image" content="${esc(og)}" />
  <meta name="twitter:image:alt" content="${esc(title)}" />
  <meta name="pinterest:description" content="${esc(desc)}" />
  <meta name="pinterest-rich-pin" content="true" />
  <link rel="canonical" href="${esc(canonical)}" />
  <link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml" />
  ${extraMeta || ''}
  <meta name="google-site-verification" content="yqP_OZz3Qm_iPw3wLSlhofOmYHwrFf3CyU7psadeE-U" />
  <meta name="google-adsense-account" content="ca-pub-7279120932069417">
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;600;700&display=swap" />
  <link rel="stylesheet" href="/assets/css/style.css" />
  <!-- Google tag (gtag.js) — GA4 -->
  <script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', '${GA_ID}');
  </script>
  ${ADSENSE_SCRIPT_ENABLED ? `<!-- Google AdSense -->
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>` : '<!-- Google AdSense: 環境変数 ADSENSE_CLIENT を設定すると有効化されます -->'}
  <script type="application/ld+json">${jsonLd}</script>
  ${extraJsonLd ? (String(extraJsonLd).trim().startsWith('<') ? extraJsonLd : `<script type="application/ld+json">${extraJsonLd}</script>`) : ''}
</head>`;
}


// ─── 代表OG画像の選定（Discover/SNSのCTR向上：ページ内容に合った実写真を使う）──
/*
 * 共有画像（OG画像）：画像は scripts/og-cards.mjs が手元で作り、web/assets/og/{内容のハッシュ}.png に置く。
 * 名前や園が変わるとハッシュが変わるので、古い内容の画像が使われ続けることはない。
 * 1頭ごとの画像 → 種類ごとの画像 → 共通画像 の順に、ファイルがあるものを使う。
 */
const OG_DIR = path.resolve(__dirname, '../web/assets/og');
const OG_DESIGN = 1; // デザインを変えたら上げる（全部作り直しになる）
const ogSpecs = new Map();
function ogUrlFor(spec) {
  const hash = crypto.createHash('sha1').update(JSON.stringify([OG_DESIGN, spec])).digest('hex').slice(0, 12);
  ogSpecs.set(hash, spec);
  return fs.existsSync(path.join(OG_DIR, `${hash}.png`)) ? `${SITE_BASE}/assets/og/${hash}.png` : undefined;
}
function ogSpeciesCard(species) {
  if (!species) return undefined;
  const info = DBBTile.speciesInfo(species);
  return ogUrlFor({ art: (info.icon && info.icon.img) || '', group: info.group, title: `${species}の赤ちゃん`, sub: '', meta: '' });
}
function ogBabyCard(b) {
  if (!b || !b.species) return undefined;
  const info = DBBTile.speciesInfo(b.species);
  const named = b.name && String(b.name).trim() && b.name_status !== 'provisional';
  const own = ogUrlFor({
    art: (info.icon && info.icon.img) || '',
    group: info.group,
    title: named ? String(b.name).trim() : `${b.species}の赤ちゃん`,
    sub: named ? `${b.species}の赤ちゃん` : '',
    meta: [b.zoo_name, b.birthday ? `${fmtDate(b.birthday).replace(/年0/, '年').replace(/月0/, '月')}生まれ` : ''].filter(Boolean).join('\n'),
  });
  const bySpecies = ogSpeciesCard(b.species);
  return own || bySpecies;
}

function pickOgPhoto(list) {
  for (const b of (list || [])) { if (b && b.thumbnail_url) return b.thumbnail_url; }
  return undefined;
}
function zmPhoto(zm) {
  if (!zm) return undefined;
  for (const x of zm.values()) { const p = pickOgPhoto(x && x.babies); if (p) return p; }
  return undefined;
}

function siteHeader() {
  return `<header class="site-header site-header--candy">
  <div class="site-header__left">
    <a class="brand" href="/" aria-label="ホームへ">
      <svg class="brand__icon" aria-hidden="true" focusable="false">
        <use href="/assets/icons/icons.svg#icon-logo"></use>
      </svg>
      <span class="brand__title">どうベビ</span>
    </a>
  </div>
  <div class="site-header__right">
    <button class="search-btn" type="button" data-search-open aria-label="サイト内検索">
      <svg class="search-btn__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z" fill="currentColor"/></svg>
    </button>
    <a class="fav-hdr" href="/favorites/" aria-label="お気に入り">
      <svg class="fav-heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
      <span class="fav-hdr__badge" style="display:none">0</span>
    </a>
  </div>
</header>`;
}

function siteNav(activeHref) {
  const tabs = [
    { href: '/',          icon: 'icon-home',      label: 'ホーム'       },
    { href: '/babies/',   icon: 'icon-paw',       label: '赤ちゃん'     },
    { href: '/zoos/',     icon: 'icon-landmark',  label: '動物園'       },
    { href: '/calendar/', icon: 'icon-calendar',  label: 'カレンダー'   },
  ];
  const links = tabs.map(t => {
    const active = t.href === activeHref ? ' is-active" aria-current="page' : '';
    return `  <a class="tabbar__link${active}" href="${t.href}" title="${t.label}">
    <svg class="tab-icon" aria-hidden="true" focusable="false"><use href="/assets/icons/icons.svg#${t.icon}"></use></svg>
    <span class="tabbar__text">${t.label}</span>
  </a>`;
  }).join('\n');
  return `<nav class="tabbar tabbar--stack" aria-label="メイン">\n${links}\n</nav>`;
}

function siteFooter() {
  return `<footer class="site-footer" aria-label="フッター">
  <small>© どうベビ（動物園ベビー情報）　${loadWeeklyIssues().length ? '<a href="/weekly/" style="color:inherit;opacity:0.7;font-size:0.9em;">今週のニュース</a>　' : ''}<a href="/specials/" style="color:inherit;opacity:0.7;font-size:0.9em;">特集</a>　<a href="/naming/" style="color:inherit;opacity:0.7;font-size:0.9em;">命名投票</a>　<a href="/about/" style="color:inherit;opacity:0.7;font-size:0.9em;">運営者情報</a>　<a href="/sitemap/" style="color:inherit;opacity:0.7;font-size:0.9em;">サイトマップ</a>　<a href="/privacy/" style="color:inherit;opacity:0.7;font-size:0.9em;">プライバシーポリシー</a>　<a href="/contact/" style="color:inherit;opacity:0.7;font-size:0.9em;">お問い合わせ</a></small>
</footer>
<script defer src="https://static.cloudflareinsights.com/beacon.min.js"
        data-cf-beacon='{"token":"5b85d28b47c74f79b6ad1c1f19c0a758"}'></script>
<script src="https://cdn.jsdelivr.net/npm/twemoji@14.0.2/dist/twemoji.min.js" crossorigin="anonymous"></script>
<script>document.addEventListener('DOMContentLoaded',function(){if(window.twemoji)twemoji.parse(document.body,{folder:'svg',ext:'.svg',base:'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/'});});</script>
<script defer src="/assets/js/baby-tile.js"></script>
<script defer src="/assets/js/favorites.js"></script>
<script defer src="/assets/js/search.js"></script>`;
}

// ─── 動物園アフィリエイトデータ ──────────────────────────────────────
// zoos-data.js から生成（マスターデータの一元管理）
// 掲載内容の追加/修正は scripts/zoos-data.js を編集してください
const ZOO_AFFILIATE_MAP = toAffiliateMap();

// ─── 種別解説マスター ────────────────────────────────────────────────
// 各種の説明文・IUCN保全状況。babyHtml() で species キーで参照する。
const SPECIES_LIFESPAN = {
  'レッサーパンダ': '野生でおよそ8〜10年、動物園など飼育下では12〜15年ほど生きるとされています。',
  'ホワイトタイガー': 'トラの寿命は野生でおよそ10〜15年、飼育下では15〜20年ほどで、ホワイトタイガーも同程度とされています。',
  'トラ': '野生でおよそ10〜15年、飼育下では15〜20年ほど生きるとされています。',
  'アムールトラ': '野生でおよそ10〜15年、飼育下では15〜20年ほど生きるとされています。',
  'スマトラトラ': '野生でおよそ10〜15年、飼育下では15〜20年ほど生きるとされています。',
  'ライオン': '野生でおよそ10〜14年、飼育下では最長20年ほど生きるとされています。',
  'マルミミゾウ': '野生でおよそ60〜70年と、ゾウの仲間は哺乳類の中でも長寿で知られます。',
  'ゾウ': '野生でおよそ60〜70年と、哺乳類の中でも長寿な動物です。',
  'アジアゾウ': '野生でおよそ60〜70年ほど生きるとされる長寿な動物です。',
  'ゴリラ': '野生でおよそ35〜40年、飼育下では50年を超えることもあります。',
  'ニシゴリラ': '野生でおよそ35〜40年、飼育下では50年を超えることもあります。',
  'チンパンジー': '野生でおよそ40〜50年生きるとされ、飼育下ではさらに長生きすることもあります。',
  'ボルネオオランウータン': '野生でおよそ35〜45年、飼育下では50年近く生きることもあります。',
  'コアラ': '野生でおよそ10〜15年ほど生きるとされています。',
  'ホッキョクグマ': '野生でおよそ25〜30年生きるとされています。',
  'キリン': '野生でおよそ20〜25年ほど生きるとされています。',
  'アミメキリン': '野生でおよそ20〜25年ほど生きるとされています。',
  'マサイキリン': '野生でおよそ20〜25年ほど生きるとされています。',
  'フンボルトペンギン': 'およそ15〜20年、飼育下では20年を超えることもあります。',
  'コツメカワウソ': 'およそ10〜15年ほど生きるとされています。',
  'カリフォルニアアシカ': '野生でおよそ20〜30年ほど生きるとされています。',
  'コビトカバ': '野生でおよそ30〜40年、飼育下では40年を超えた例もあります。',
  'インドサイ': '野生でおよそ35〜45年ほど生きるとされています。',
  'コモドオオトカゲ': '野生でおよそ30年前後生きるとされる長寿なトカゲです。',
};

const SPECIES_INFO = {
  'ヤクシマザル': {
    iucn: 'LC（軽度懸念）',
    desc: 'ヤクシマザルは世界自然遺産・屋久島だけに生息するニホンザルの亜種で、本州のニホンザルより体がやや小さく毛が長いのが特徴です。赤ちゃんは母親や群れの仲間に見守られて育ち、強い絆の中で社会性を学びます。母種のニホンザルはIUCNレッドリストで「軽度懸念（LC）」ですが、屋久島固有の亜種として地域の自然を象徴する貴重な存在です。',
  },
  'チンパンジー': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'チンパンジーはアフリカの森林に暮らす類人猿で、ヒトとDNAの約98.8%を共有します。道具を使い、表情や鳴き声で豊かに意思を伝える高い知能をもちます。赤ちゃんは数年にわたり母親にしがみついて育ち、群れの中で社会のルールを学びます。IUCNレッドリストでは「絶滅危惧種（EN）」に指定され、生息地破壊や密猟が脅威。動物園での繁殖は保全と研究に貢献します。',
  },
  'シマウマ': {
    iucn: 'NT（準絶滅危惧）',
    desc: 'シマウマは一頭ごとに異なる縞模様をもつアフリカの草食動物で、群れで暮らし、縞は捕食者の目を惑わせると考えられています。赤ちゃんは生後まもなく立ち上がり、母親について走れるようになります。動物園で多いサバンナシマウマ（プレーンゼブラ）はIUCNレッドリストで「準絶滅危惧（NT）」とされ、生息地の縮小が懸念されています。親子で寄り添う姿は来園者に人気です。',
  },
  'コモドオオトカゲ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'コモドオオトカゲはインドネシアの一部の島だけに生息する世界最大のトカゲで、全長は最大3メートルにもなります。鋭い嗅覚で獲物を探し、ふだんは単独で行動します。赤ちゃんは天敵を避けるため、生まれてしばらくは木の上で暮らします。IUCNレッドリストでは2021年に「絶滅危惧種（EN）」へ引き上げられ、気候変動による海面上昇や生息地減少が脅威。飼育下繁殖は種の保全に重要です。',
  },
  'ゴリラ': {
    iucn: 'CR（野生絶滅危惧種）',
    desc: 'ゴリラはアフリカの森林に暮らす最大の霊長類で、シルバーバックと呼ばれるオスを中心とした家族群で穏やかに生活します。赤ちゃんは数年間、母親の体にしがみついて育ち、遊びを通じて社会性を身につけます。ゴリラの仲間はIUCNレッドリストでいずれも「野生絶滅危惧種（CR）」に指定され、生息地破壊や病気、密猟が深刻な脅威。動物園での誕生は種の保全に大きく貢献します。',
  },
  'シカ': {
    iucn: 'LC（軽度懸念）',
    desc: 'シカは長い脚と優れた跳躍力をもつ草食動物で、多くの種でオスだけが枝分かれした角をもち、季節ごとに生え替わります。赤ちゃんは白い斑点（鹿の子模様）をもち、草むらに身を潜めて天敵から身を守ります。日本に広く分布するニホンジカはIUCNレッドリストで「軽度懸念（LC）」。動物園では出産・子育ての様子を間近に観察でき、命のつながりを学べます。',
  },
  'ブラウンケナガクモザル': {
    iucn: 'CR（野生絶滅危惧種）',
    desc: 'ブラウンケナガクモザルは南米コロンビア〜ベネズエラの森にすむクモザルの仲間で、長い手足と物をつかめる尾を使って樹上を巧みに移動します。赤ちゃんは母親のお腹や背中にしがみついて育ちます。IUCNレッドリストでは「野生絶滅危惧種（CR）」に指定され、世界で最も絶滅が心配される霊長類25種に何度も選ばれた希少種。動物園での繁殖は種の存続に欠かせません。',
  },
  'ボルネオオランウータン': {
    iucn: 'CR（野生絶滅危惧種）',
    desc: 'ボルネオオランウータンはボルネオ島の熱帯雨林にすむ大型の類人猿で、一生のほとんどを樹上で過ごし、毎晩木の上に寝床をつくります。赤ちゃんは7〜8年もの間母親と密に過ごし、森で生きる知恵を学びます。IUCNレッドリストでは「野生絶滅危惧種（CR）」に指定され、森林伐採やパーム油農園の拡大が深刻な脅威。動物園での繁殖と教育は保全の重要な一歩です。',
  },
  'ホッキョクグマ': {
    iucn: 'VU（危急種）',
    desc: 'ホッキョクグマは北極圏の氷上に生息する世界最大の陸上肉食動物で、体長は最大3メートルにもなります。赤ちゃんは約500gという小さな体で生まれ、母親の温かい巣穴で約3ヶ月間育てられてから外の世界に出てきます。IUCNレッドリストでは「危急種（VU）」に指定されており、気候変動による海氷の減少が最大の脅威となっています。動物園での繁殖は種の保全に重要な役割を果たしています。',
  },
  'コビトカバ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'コビトカバは西アフリカの熱帯雨林に生息する小型のカバで、体重は180〜275kgと普通のカバの約10分の1ほど。森の中で単独生活をする神秘的な動物です。赤ちゃんは生後数時間で立ち上がり、母親と森の中を行動します。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、野生での生息数は2,500頭以下とされる希少種。動物園での繁殖例は世界的にも非常に貴重です。',
  },
  'ニシゴリラ': {
    iucn: 'CR（野生絶滅危惧種）',
    desc: 'ニシゴリラは中央アフリカの熱帯雨林に生息する類人猿で、ヒトとのDNA共通率は約98.7%。社会性が高く、シルバーバックと呼ばれるオスをリーダーとした家族群で生活します。赤ちゃんは生後約4〜5年間母親の背中やお腹にしがみついて移動します。IUCNレッドリストでは「野生絶滅危惧種（CR）」に指定されており、野生個体数の減少が深刻。動物園での誕生は種の保全に大きく貢献します。',
  },
  'スマトラトラ': {
    iucn: 'CR（野生絶滅危惧種）',
    desc: 'スマトラトラはインドネシア・スマトラ島のみに生息するトラの亜種で、現存するトラの中で最も小型。体長150〜180cm、縞模様が他の亜種に比べて細かいのが特徴です。赤ちゃんは生後2週間は目が開かず、母親に完全に依存して育ちます。IUCNレッドリストでは「野生絶滅危惧種（CR）」に指定されており、野生での生息数は400頭未満。動物園での繁殖は種の存続に欠かせない取り組みです。',
  },
  'アムールトラ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'アムールトラ（シベリアトラ）はロシア極東・中国北部に生息する世界最大のネコ科動物で、体長は最大3.7メートルに達します。寒冷地に適応した厚い体毛と豊富な皮下脂肪が特徴。赤ちゃんは約100日の妊娠期間を経て2〜4頭生まれ、約6ヶ月間母乳で育てられます。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、野生個体数は約500〜600頭と推定されています。',
  },
  'テングザル': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'テングザルはボルネオ島固有のサルで、オスの大きな鼻が特徴的。鼻は興奮すると赤くなり、メスへのアピールに使われます。群れで生活し、水辺を好む珍しいサルで、泳ぎが得意です。赤ちゃんは生後数週間は顔が青みがかった独特の色をしており、成長とともに変化します。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、生息地の森林破壊により個体数が急減しています。',
  },
  'ミナミコアリクイ': {
    iucn: 'NT（準絶滅危惧）',
    desc: 'ミナミコアリクイは南米に生息するコアリクイの仲間で、体長50〜90cmほどの中型種。長い舌でアリやシロアリを舐め取って食べ、歯は持っていません。赤ちゃんは生まれると母親の背中に乗り、体の模様が親の模様と合わさって外敵に見つかりにくくなる巧みなカモフラージュをします。IUCNレッドリストでは「準絶滅危惧（NT）」に指定されており、生息地の保全活動に動物園も貢献しています。',
  },
  'マサイキリン': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'マサイキリンはアフリカのサバンナに生息するキリンの亜種で、不規則なギザギザ模様が特徴。体高は最大5.5メートルと陸上動物最大の身長を誇ります。赤ちゃんは生まれた直後から立ち上がり、生後数時間で走れるようになる早熟な動物。誕生時の身長はすでに約1.8メートルあります。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、動物園での繁殖が保全に貢献しています。',
  },
  'エランド': {
    iucn: 'LC（軽度懸念）',
    desc: 'エランドはアフリカのサバンナに生息する世界最大のレイヨウ（アンテロープ）で、体重は最大1トンにもなります。雄雌ともに角を持ちます。群れで生活し、草や葉を食べます。赤ちゃんは生後すぐに立ち上がれる早熟な動物で、母親の保護のもとすぐに群れに合流します。IUCNレッドリストでは「軽度懸念（LC）」に指定されており、比較的安定した個体数を維持しています。',
  },
  'ミーアキャット': {
    iucn: 'LC（軽度懸念）',
    desc: 'ミーアキャットは南アフリカのカラハリ砂漠に生息するマングースの仲間で、後ろ足で直立して周囲を見渡す姿が特徴的。群れで協力して子育てや見張りをする高い社会性を持ちます。赤ちゃんは目が開かない状態で生まれ、巣穴の中で数週間育てられます。群れの仲間が交代で世話をする「ヘルパー」の行動は動物行動学でも注目されており、動物園でも仲むつまじい家族の様子が観察できます。IUCNレッドリストでは「軽度懸念（LC）」に指定されています。',
  },
  'ホワイトタイガー': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'ホワイトタイガーは、毛の白いベンガルトラ（白変種）です。白い毛色は両親から受け継ぐ劣性の遺伝子によるもので、野生ではほとんど見られません。独立した種ではありませんが、トラ全体はIUCNレッドリストで「絶滅危惧種（EN）」に指定されています。赤ちゃんは生後2週間ほどで目が開きます。',
  },
  'レッサーパンダ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'レッサーパンダはヒマラヤ山脈東部から中国南西部にかけての高地に生息し、赤茶色の毛並みとふさふさした縞尾が特徴。竹の葉を主食とし、樹上生活が得意です。赤ちゃんは巣箱の中で生まれ、最初は目も耳も閉じた状態で、約3ヶ月で巣立ちを迎えます。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、生息地の森林減少が脅威。動物園での繁殖が保全に重要な役割を果たしています。',
  },
  'コアラ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'コアラはオーストラリア東部の森林に生息する有袋類で、ユーカリの葉だけを食べる特殊な動物。赤ちゃんは約35日の妊娠期間で生まれ、米粒ほどの大きさで母親のお腹の袋に入り約6ヶ月育てられます。その後も約1年間母親の背中にしがみついて過ごします。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、森林火災や生息地の減少が深刻な脅威。動物園での繁殖が種の保全に貢献しています。',
  },
  'アジアゾウ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'アジアゾウは南・東南アジアの森林に生息するゾウで、小さめの耳と丸みのある背中が特徴。高い知性と記憶力を持ち、複雑な社会を形成します。赤ちゃんは約22ヶ月という陸上動物最長クラスの妊娠期間を経て生まれ、群れ全体で育てられます。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、生息地の消失と人間との軋轢が深刻な問題。動物園での繁殖と保全活動が世界規模で進められています。',
  },
  'アミメキリン': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'アミメキリンはアフリカ東部のサバンナに生息するキリンの亜種で、大きな多角形の模様が網目のように見えることが名前の由来。体高は最大5.8メートルに達し、世界最大の陸上動物として知られます。赤ちゃんは立った姿勢で生まれ、誕生時の体高は約1.8〜2メートル。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、動物園での繁殖が保全に貢献しています。',
  },
  'キリン': {
    iucn: 'VU（危急種）',
    desc: 'キリンはアフリカのサバンナに生息する世界で最も背の高い陸上動物で、体高は4〜6メートルにもなります。長い首は高い木の葉を食べるのに適しており、70cmもの舌で葉をつかみます。赤ちゃんは生まれてすぐに約1.8メートルの身長があり、数時間以内に自力で立ち上がります。IUCNレッドリストでは「危急種（VU）」に指定されており、密猟や生息地の破壊が個体数減少の原因。動物園での繁殖が保全に貢献しています。',
  },
  'コツメカワウソ': {
    iucn: 'VU（危急種）',
    desc: 'コツメカワウソは東南アジアから南アジアの河川・湿地に生息する世界最小のカワウソ。前足の爪が短く、器用な手先で貝や小魚をつかんで食べます。群れで生活し、仲間とのコミュニケーションが豊かで、親から子へ生きるすべを丁寧に教えます。赤ちゃんは目が閉じた状態で生まれ、両親を含む家族全員で協力して育てます。IUCNレッドリストでは「危急種（VU）」に指定されており、湿地の破壊やペット需要が脅威となっています。',
  },
  'ライオン': {
    iucn: 'VU（危急種）',
    desc: 'ライオンはサハラ以南のアフリカのサバンナに生息する大型ネコ科動物で、「百獣の王」として親しまれます。群れ（プライド）で生活する唯一のネコ科動物で、オスは特徴的なたてがみを持ちます。赤ちゃんは2〜4頭で生まれ、群れの母親たちが協力して育てる社会的な子育てが見られます。IUCNレッドリストでは「危急種（VU）」に指定されており、過去20年で野生個体数が大幅に減少。動物園での繁殖が保全に貢献しています。',
  },
  'ニホンザル': {
    iucn: 'LC（軽度懸念）',
    desc: 'ニホンザルは日本固有のサルで、世界で最も北に生息する霊長類（ヒトを除く）として知られます。北は青森から南は屋久島まで広く分布し、温泉に入ることで有名な地獄谷野猿公苑の個体群が世界的に知られています。赤ちゃんは母親の胸にしがみついて移動し、群れ全体で子育てを行います。IUCNレッドリストでは「軽度懸念（LC）」に指定されており、日本の自然を代表する動物として動物園でも身近に観察できます。',
  },
  'オカピ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'オカピはコンゴ民主共和国の熱帯雨林に生息するキリン科の動物で、縞模様の脚と長い舌が特徴。キリンに最も近い仲間ですが、見た目はシマウマとウマを合わせたような独特の姿をしています。森の中で単独生活をする神秘的な動物で、西洋に存在が知られたのは20世紀初頭のこと。赤ちゃんは生まれてすぐに立ち上がれます。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、動物園での繁殖が保全に重要な意義を持ちます。',
  },
  'マルミミゾウ': {
    iucn: 'CR（野生絶滅危惧種）',
    desc: 'マルミミゾウは中央アフリカの熱帯雨林に生息するゾウで、丸い耳と小柄な体型が特徴。長らくアフリカゾウの亜種とされていましたが、遺伝子研究により独立した種と確認されました。森の中を単独または小さな群れで生活します。IUCNレッドリストでは「野生絶滅危惧種（CR）」に指定されており、ゾウの中で最も絶滅リスクが高い種のひとつ。動物園での繁殖が種の将来にとって非常に重要な意味を持ちます。',
  },
  'ケープハイラックス': {
    iucn: 'LC（軽度懸念）',
    desc: 'ケープハイラックスはアフリカと中東に広く生息する小型哺乳類で、見た目はモルモットのようですが、実はゾウやジュゴンに最も近い仲間という意外な動物。岩場に群れで生活し、日光浴を好みます。赤ちゃんは生まれた時からすでに毛が生え、目も開いた状態で産まれる早成型。IUCNレッドリストでは「軽度懸念（LC）」に指定されており、動物園でものんびりした姿が人気です。',
  },
  'フンボルトペンギン': {
    iucn: 'VU（危急種）',
    desc: 'フンボルトペンギンは南アメリカのチリ・ペルー海岸に生息するペンギンで、フンボルト海流の冷たい海に適応しています。胸の黒い帯模様が特徴で、巣穴を掘って繁殖します。赤ちゃんは灰色の羽毛をまとって生まれ、親からの給餌を受けながら約3ヶ月で独立します。IUCNレッドリストでは「危急種（VU）」に指定されており、エルニーニョ現象による餌不足や沿岸開発が脅威。動物園での繁殖が保全に貢献しています。',
  },
  'インドサイ': {
    iucn: 'VU（危急種）',
    desc: 'インドサイ（イッカクサイ）は南アジアのインド・ネパールのみに生息する1本角のサイ。体重は最大2.7トンにもなる巨大な動物で、厚い皮膚がよろいのような見た目をしています。赤ちゃんは約16ヶ月の妊娠期間を経て1頭生まれ、2〜3年間母親と過ごします。IUCNレッドリストでは「危急種（VU）」に指定されており、保全活動の成果により20世紀初頭から個体数が大幅に回復。動物園での繁殖も保全に貢献しています。',
  },
  'カリフォルニアアシカ': {
    iucn: 'LC（軽度懸念）',
    desc: 'カリフォルニアアシカは北アメリカ太平洋岸に生息するアシカで、高い知能と愛嬌のある顔が特徴。泳ぎが得意で時速40kmにも達します。赤ちゃんは生後すぐに母親の鳴き声を覚え、群れの中で迷子にならないよう学びます。活発でコミュニケーション豊かな性質のため、動物園でも特に人気の動物。IUCNレッドリストでは「軽度懸念（LC）」に指定されており、比較的安定した個体数を維持しています。',
  },
    'ゾウ': {
    iucn: 'EN/CR（絶滅危惧種〜野生絶滅危惧種、種により異なる）',
    desc: 'ゾウは現生最大の陸上動物で、アジアゾウ・アフリカゾウ・マルミミゾウの3種に分類されます。寿命は約60〜70年、社会性が高く、メスを中心とした母系家族群で生活します。赤ちゃんは妊娠22ヶ月という哺乳類最長クラスの妊娠期間を経て、体重100kg前後で生まれます。野生個体数の減少から各種ともIUCNレッドリストで絶滅危惧クラスに指定されており、動物園での繁殖は種の保全に重要です。',
  },
  'アメリカビーバー': {
    iucn: 'LC（軽度懸念）',
    desc: 'アメリカビーバーは北アメリカの河川・湖に生息する「自然のエンジニア」で、木を噛み倒してダムを作ることで有名。体長は約1メートル、扁平な尾が特徴的です。ダムにより周囲の環境を大きく変え、多くの生き物の生息地を作ります。赤ちゃんは毛皮に覆われた状態で生まれ、親のダムの中で育てられます。IUCNレッドリストでは「軽度懸念（LC）」に指定されており、個体数は安定しています。',
  },
  'トラ': {
    iucn: 'EN（絶滅危惧種）',
    desc: 'トラはアジアに生息する世界最大のネコ科動物で、オレンジ色の体に黒い縞模様が一頭ごとに異なる「指紋」のように違うのが特徴。アムールトラ・ベンガルトラ・スマトラトラなど複数の亜種に分かれます。単独で広い縄張りを持って生活し、泳ぎも得意です。赤ちゃんは2〜4頭で生まれ、生後約2週間で目が開き、母親から狩りを学びながら2年ほどで独立します。IUCNレッドリストでは「絶滅危惧種（EN）」に指定されており、野生では4,000頭ほどしか残っていません。動物園での繁殖が種の保全に重要な役割を果たしています。',
  },
  'マンドリル': {
    iucn: 'VU（危急種）',
    desc: 'マンドリルは中央アフリカの熱帯雨林に生息する世界最大のサルで、オスの顔の赤と青の鮮やかな色彩が最大の特徴。この色は興奮すると一段と濃くなり、群れの中の順位を示すサインにもなります。数百頭にもなる大きな群れで生活する社会性の高い動物です。赤ちゃんは母親にしっかりとしがみついて育ち、群れの仲間に見守られながら成長します。IUCNレッドリストでは「危急種（VU）」に指定されており、森林伐採や狩猟により生息数が減少。動物園での繁殖が保全に貢献しています。',
  },
  'カバ': {
    iucn: 'VU（危急種）',
    desc: 'カバはアフリカの川や湖に生息する大型の草食動物で、体重は最大3トンを超えます。一日の大半を水中で過ごし、皮膚を守るために「血の汗」と呼ばれる赤い分泌液を出すことで知られます。見た目はおっとりしていますが、実はアフリカで最も危険な動物のひとつとされる力強さを持ちます。赤ちゃんは水中で生まれることもあり、生後すぐに泳いで母親のもとへ向かいます。IUCNレッドリストでは「危急種（VU）」に指定されており、密猟や生息地の減少が脅威となっています。',
  },
  'ペンギン': {
    iucn: '種により異なる（LC〜EN）',
    desc: 'ペンギンは主に南半球に生息する飛べない海鳥で、翼をひれ（フリッパー）のように使って水中を自在に泳ぎます。世界には約18種が知られ、フンボルトペンギンやケープペンギンなど動物園で人気の種も多くいます。陸上ではよちよち歩く愛らしい姿が魅力。赤ちゃんはふわふわの綿羽（めんう）に包まれて生まれ、親が交代で温め餌を与えて育てます。種によって保全状況は「軽度懸念（LC）」から「絶滅危惧種（EN）」までさまざまで、海洋環境の保全が重要な課題です。',
  },
  'マヌルネコ': {
    iucn: 'LC（低危険種）',
    desc: 'マヌルネコは中央アジアの寒冷な草原や岩場に暮らす小型の野生ネコで、ずんぐりした体と密生した長い毛が特徴です。赤ちゃんは春に2〜6頭生まれ、生後2か月ほどで巣穴から出て活動を始めます。標高の高い厳しい環境に適応していますが、生息地の分断や乱獲などの影響を受けています。IUCNレッドリストでは2020年の再評価で低危険種（LC）に分類されています。',
  },
  'ジャガー': {
    iucn: 'NT（準絶滅危惧）',
    desc: 'ジャガーは南北アメリカ大陸に生息するネコ科で、アメリカ大陸最大、世界でも3番目に大きいネコです。がっしりした体と強い咬む力を持ち、泳ぎも得意です。赤ちゃんは1〜4頭生まれ、生後およそ半年は母親と過ごして狩りを学びます。1880年代以降に生息地の半分以上を失い、IUCNレッドリストでは準絶滅危惧（NT）に指定されています。',
  },
  'カピバラ': {
    iucn: 'LC（軽度懸念）',
    desc: 'カピバラは南米の川辺や湿地で群れをつくる世界最大のげっ歯類です。水かきのある足で泳ぎが得意で、危険を感じると水中へ逃げ込みます。赤ちゃんは生まれてすぐ歩き、群れのどの母親からも乳をもらえる共同保育で育つのが特徴。IUCNレッドリストでは「軽度懸念（LC）」で個体数は安定していますが、湿地の開発や狩猟は続いています。温泉に浸かる姿でおなじみですが、群れの中で赤ちゃんが育つ様子はこの動物の社会性を知る手がかりになります。',
  },
  'マレーバク': {
    iucn: 'EN（絶滅危惧種）',
    desc: '白と黒のツートンカラーが目を引くマレーバクは、東南アジアの熱帯雨林にすむバクの仲間で、アジアに現存する唯一の種です。赤ちゃんはウリ坊のような白い縞とまだら模様をまとい、下草に紛れて身を守りながら半年ほどかけて親と同じ体色に変わります。IUCNレッドリストでは「絶滅危惧種（EN）」とされ、アブラヤシ農園の拡大による森林伐採が最大の脅威。国内でも飼育園は限られ、模様が変わる前の姿に会える期間はごくわずかです。',
  },
  'チーター': {
    iucn: 'VU（危急種）',
    desc: '時速100キロを超える加速で獲物を追うチーターは、陸上最速のハンターとして知られます。速さに特化した細い体はほかの肉食獣に獲物を奪われやすく、母親は単独で子を育てます。赤ちゃんは背中に銀灰色のたてがみをもち、天敵から身を隠すのに役立つと考えられています。IUCNレッドリストでは「危急種（VU）」。生息地の分断やペット目的の密輸が深刻で、飼育下での繁殖は個体群を守る取り組みのひとつです。',
  },
  'オグロプレーリードッグ': {
    iucn: 'LC（軽度懸念）',
    desc: '北米の草原に地下トンネルの「タウン」を築いて暮らすのがオグロプレーリードッグです。仲間と口を合わせる挨拶や、天敵の種類を鳴き分ける警戒声など、コミュニケーションの豊かさで知られます。赤ちゃんは巣穴の中で生まれ、生後6週ほどで地上に姿を見せはじめます。IUCNレッドリストでは「軽度懸念（LC）」ですが、かつて害獣として大規模に駆除され、生息数は往時のわずかな割合まで落ち込みました。草原生態系の要となる動物です。',
  },
  'スーチョワンバーラル': {
    iucn: 'LC（軽度懸念）',
    desc: 'スーチョワンバーラルは中国・四川省周辺の高山帯にすむバーラル（ブルーシープ）の一亜種で、青みを帯びた灰褐色の毛が岩肌に溶け込みます。切り立った岩場を駆け上がる跳躍力は圧巻。赤ちゃんは生後まもなく険しい斜面を歩きはじめ、母子で群れに合流します。母種のバーラルはIUCNレッドリストで「軽度懸念（LC）」ですが、家畜との牧草競合や密猟が指摘されています。国内での飼育例は少なく、間近で見られる機会は貴重です。',
  },
  'プーズー': {
    iucn: 'NT（準絶滅危惧）',
    desc: '体高40センチほどしかないプーズーは、南米チリ・アルゼンチンの温帯林にすむ世界最小級のシカです。まっすぐな短い角をもち、警戒心が強く、茂みの奥で単独に近い暮らしを送ります。赤ちゃんは白い斑点をもち、生後まもなく母親について歩けるようになります。IUCNレッドリストでは「準絶滅危惧（NT）」。森林伐採や放し飼いのイヌによる捕食が脅威です。手のひらに乗る大きさで生まれる姿は、シカの多様さを教えてくれます。',
  },
  'オオツノヒツジ': {
    iucn: 'LC（軽度懸念）',
    desc: 'オオツノヒツジの雄がもつ渦を巻いた巨大な角は、重さが体重の1割に達することもあります。繁殖期には雄同士が角を打ち合わせ、その音は遠くまで響きます。赤ちゃんは断崖に近い安全な場所で生まれ、数日で母親と一緒に岩場を移動できるようになります。IUCNレッドリストでは「軽度懸念（LC）」ですが、家畜由来の感染症や生息地の分断で地域個体群が減った歴史があります。角が育つ過程を年ごとに追えるのが飼育下の魅力です。',
  },
  'オオアリクイ': {
    iucn: 'VU（危急種）',
    desc: 'オオアリクイは60センチにもなる細長い舌でアリやシロアリをすくい取る、南米の草原と森林にすむ動物です。歯はなく、鋭い前足の爪で蟻塚を壊します。赤ちゃんは母親の背中に乗って運ばれ、体の縞模様が母親と重なることで輪郭がぼやけ、外敵から見つかりにくくなります。IUCNレッドリストでは「危急種（VU）」で、草原の火災や交通事故が主な脅威。背中の親子が一体に見える不思議な姿は、この動物ならではの見どころです。',
  },
  'ツシマヤマネコ': {
    iucn: 'LC（軽度懸念）',
    desc: '長崎県の対馬だけに生息するツシマヤマネコは、耳の裏の白い斑点と胴の縞模様が目印の野生ネコです。夜行性で、ネズミや鳥、カエルまで幅広く食べます。赤ちゃんは樹洞などで生まれ、母親から狩りを教わって独り立ちします。母種のベンガルヤマネコはIUCNレッドリストで「軽度懸念（LC）」ですが、対馬の個体群は100頭前後まで減り、国内では国内希少野生動植物種に指定。動物園の繁殖は野生復帰を見据えた取り組みです。',
  },
  'ヤクシカ': {
    iucn: 'LC（軽度懸念）',
    desc: '屋久島の照葉樹林に暮らすヤクシカは、本州のニホンジカより一回り小さい固有亜種です。世界自然遺産の森で落ち葉や木の実を食べながら、島の植生と深く関わって生きています。赤ちゃんは白い斑点をまとい、下草の中でじっと身を潜めて母親の帰りを待ちます。母種のニホンジカはIUCNレッドリストで「軽度懸念（LC）」。島では増えすぎによる植生への影響が課題で、人と野生動物の共存のあり方を考えるきっかけになります。',
  },
  'マゼランペンギン': {
    iucn: 'LC（軽度懸念）',
    desc: 'マゼランペンギンは南米大陸南部の海岸で、地面に穴を掘って巣をつくるペンギンです。胸元の黒い二本線が、近縁のフンボルトペンギンとの見分けどころ。ヒナは灰色の綿羽に包まれ、両親が交代で海へ通って運ぶ魚で育ちます。IUCNレッドリストでは「軽度懸念（LC）」ですが、漁業との餌の競合や油濁被害で個体数は減少傾向。巣穴を掘る行動は飼育下でも見られ、海鳥がどう子育てをするのかを間近で観察できます。',
  },
  'タンチョウ': {
    iucn: 'VU（危急種）',
    desc: '頭頂の赤い肌から名がついたタンチョウは、翼を広げると2メートルを超える大型のツルです。北海道東部の湿原には周年とどまる個体群があり、雪原で向かい合って跳ねる求愛ダンスは冬の風物詩。ヒナは茶色の羽毛で生まれ、両親に守られながら1年近く一緒に過ごします。IUCNレッドリストでは「危急種（VU）」で、2021年に絶滅危惧種から引き下げられました。国内では特別天然記念物ですが、湿原の減少は今も続いています。',
  },
};

/** ファーストビュー直下の控えめチケット導線（PROP-20260613-01 P2#8） */
function quickTicketHtml(zooName) {
  const data = ZOO_AFFILIATE_MAP[zooName];
  const url  = (data && data.asoview_url) ? data.asoview_url : asoviewAffiliate();
  return `<p class="quick-ticket"><a href="${esc(url)}" target="_blank" rel="noopener sponsored" data-link-type="ticket-quick" data-zoo-name="${esc(zooName)}">🎟️ ${esc(zooName)}のチケットを見る</a><span class="quick-ticket__pr">広告</span></p>`;
}

/** 赤ちゃんページ用：おでかけに必要な営業時間・休園日・料金・アクセス（元データは zoos-data.js） */
function visitInfoHtml(zooName) {
  const z = ZOOS.find(x => x.db_name === zooName);
  if (!z) return '';
  const rows = [
    ['🕘 営業時間', z.hours],
    ['📅 休園日', z.closed_days],
    ['💴 入園料', z.fees],
    ['🚃 アクセス', z.nearest_station],
  ].filter(([, v]) => v);
  if (!rows.length) return '';
  return `<dl class="visit-info">
      ${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v).replace(/\n/g, '<br>')}</dd></div>`).join('\n      ')}
    </dl>`;
}

/** 動物園リンクボタン HTML を生成（ssg.js 用） */
// zoos-data.js に載っていない園の公式サイト（写真を伏せたページの案内用）
const EXTRA_OFFICIAL_URL = { '岩手サファリパーク': 'https://www.iwate-safari.jp/' };
/** 使用許可が確認できていない写真の代わりに、園の公式サイトへ案内する */
function withheldPhotoHtml(b, zoo) {
  if (!b.withheld_photo) return '';
  const url = ZOO_AFFILIATE_MAP[b.zoo_name]?.official_url || EXTRA_OFFICIAL_URL[b.zoo_name];
  if (!url) return '';
  return `<p class="ssg-detail__credit">イラストで紹介しています。写真や最新の様子は<a href="${esc(url)}" target="_blank" rel="noopener" data-link-type="official" data-zoo-name="${esc(b.zoo_name || '')}">${esc(zoo)}の公式サイト</a>へ</p>`;
}

function zooLinksHtml(zooName, animalName, status = 'public') {
  const base = ZOO_AFFILIATE_MAP[zooName];
  if (!base || status === 'memorial' || status === 'moved') return ''; // 会えない子のページに来園案内と広告は出さない
  const waiting = status === 'pre' || status === 'paused';
  const data = waiting ? { ...base, asoview_url: null } : base; // 公開前・休止中は公式サイトだけを案内し、チケットの広告は出さない

  const safeZoo    = esc(zooName);
  const safeAnimal = esc(animalName);
  const buttons = [];

  const svgTicket = `<svg class="btn-icon" aria-hidden="true" focusable="false"><use href="/assets/icons/icons.svg#icon-ticket"></use></svg>`;
  const svgMapPin = `<svg class="btn-icon" aria-hidden="true" focusable="false"><use href="/assets/icons/icons.svg#icon-map-pin"></use></svg>`;

  if (data.asoview_url) {
    buttons.push(`<a class="zoo-link zoo-link--ticket"
         href="${esc(data.asoview_url)}"
         target="_blank" rel="noopener sponsored"
         data-link-type="ticket"
         data-zoo-name="${safeZoo}"
         data-animal-name="${safeAnimal}">
      ${svgTicket} チケットを事前予約 <small class="zoo-link__pr">広告</small>
    </a>`);
  }
  if (data.official_url) {
    buttons.push(`<a class="zoo-link zoo-link--official"
         href="${esc(data.official_url)}"
         target="_blank" rel="noopener noreferrer"
         data-link-type="official"
         data-zoo-name="${safeZoo}"
         data-animal-name="${safeAnimal}">
      ${svgMapPin} ${data.asoview_url ? '公式サイト（アクセス・料金）' : '公式サイトで料金・アクセスを見る'}
    </a>`);
  }
  if (!buttons.length) return '';

  // asoview で売っていない園に「事前予約」を出すと、押した人が園のチケットを買えずに終わる。
  // その場合は公式サイトだけを案内し、アソビュー前提の文言も出さない。
  const lead = waiting
    ? `いまは${status === 'pre' ? '公開前' : '展示をお休み中'}のため、この子には会えません。お出かけの日は、${safeZoo}の公式サイトで公開状況を確かめてから決めてください。`
    : data.asoview_url
    ? `${safeZoo}で待っています。当日窓口と同じ料金で、並ばず入園できます。`
    : `${safeZoo}で待っています。開園日と料金は、お出かけ前に公式サイトで確認できます。`;
  const note = data.asoview_url
    ? `\n    <p class="zoo-link__note">アソビュー（正規取扱）｜お支払額は当日窓口と変わりません</p>`
    : '';

  return `<section class="visit-cta" id="visit">
    <h2 class="visit-cta__title">${data.asoview_url ? '🎟️' : '📍'} ${waiting ? `${safeZoo}の案内` : 'この子に会いに行こう'}</h2>
    <p class="visit-cta__lead">${lead}</p>
    ${visitInfoHtml(zooName)}
    <div class="zoo-links" aria-label="${safeZoo}へのリンク">
      ${buttons.join('\n      ')}
    </div>${note}
  </section>`;
}

// ─── 汎用アフィリエイト（asoview）リンク ─────────────────────────────
// PROP-20260603-01: 個別の動物園 asoview が無いページにも収益導線を常設する。
const A8_ASOVIEW_MAT = '4B1KXR+740FOA+455G+BW0YB';
const ASOVIEW_GENERIC_URL = 'https://www.asoview.com/';

/** asoview の任意 URL を A8 計測リンクでラップ */
function asoviewAffiliate(targetUrl = ASOVIEW_GENERIC_URL) {
  return `https://px.a8.net/svt/ejp?a8mat=${A8_ASOVIEW_MAT}&a8ejpredirect=${encodeURIComponent(targetUrl)}`;
}

/** 汎用 asoview CTA セクション（特定動物園 asoview が無いページ用フォールバック） */
// 2026-12-16: 一覧・特集・地域ページの広告囲みは廃止（ほぼ全ページに同じ広告文が並び「アフィリエイト目的の薄いサイト」に見えていた）。
//   広告は赤ちゃんページ（下部）と動物園ページ（施設情報）の1か所だけ。赤ちゃんページのフォールバックだけ force=true で出す。
function genericAsoviewCta(lead = '公式提携の電子チケット。当日窓口と同じ料金で、列に並ばず入園できます。', force = false) {
  if (!force) return '';
  const svgTicket = `<svg class="btn-icon" aria-hidden="true" focusable="false"><use href="/assets/icons/icons.svg#icon-ticket"></use></svg>`;
  return `<section class="visit-cta">
    <h2 class="visit-cta__title">🎟️ 動物園・水族館に行こう</h2>
    <p class="visit-cta__lead">${lead}</p>
    <div class="zoo-links" aria-label="チケット予約リンク">
      <a class="zoo-link zoo-link--ticket"
         href="${asoviewAffiliate()}"
         target="_blank" rel="noopener sponsored"
         data-link-type="ticket-generic">
        ${svgTicket} チケットを事前予約 <small class="zoo-link__pr">広告</small>
      </a>
    </div>
    <p class="zoo-link__note">アソビュー（正規取扱）｜お支払額は当日窓口と変わりません</p>
  </section>`;
}

// ─── 赤ちゃん個別ページ ─────────────────────────────────────────────

// ─── 家系図（family JSONB がある個体のみ） PROP第2波 ──
function familyTreeHtml(b) {
  const f = b && b.family;
  if (!f || (!f.father && !f.mother)) return '';
  // 先祖ノードを世代・続柄つきで収集（父母→祖父母→曽祖父母…と何世代でも対応）
  const nodes = [];
  const walk = (p, depth, topSide, isFather) => {
    if (!p || !p.name) return;
    nodes.push({ depth, topSide, isFather, person: p });
    const nextTop = depth === 1 ? (isFather ? '父方' : '母方') : topSide;
    if (p.father) walk(p.father, depth + 1, nextTop, true);
    if (p.mother) walk(p.mother, depth + 1, nextTop, false);
  };
  walk(f.father, 1, null, true);
  walk(f.mother, 1, null, false);
  if (!nodes.length) return '';
  const relLabel = (n) => {
    const g = n.depth === 1 ? (n.isFather ? '父' : '母')
      : n.depth === 2 ? (n.isFather ? '祖父' : '祖母')
      : n.depth === 3 ? (n.isFather ? '曽祖父' : '曽祖母')
      : (n.isFather ? '高祖父' : '高祖母');
    return n.depth === 1 ? g : `${n.topSide}の${g}`;
  };
  const personCard = (label, p) => {
    const loc = p.zoo ? `<div style="font-size:.74rem;color:#0a7a5c;margin-top:.15rem;">📍 ${esc(p.zoo)}</div>` : '';
    const det = p.detail ? `<div style="font-size:.72rem;color:#5f7a6e;margin-top:.12rem;">${esc(p.detail)}</div>` : '';
    return `<div style="flex:1 1 auto;min-width:104px;max-width:200px;background:#fff;border:1px solid #cfeede;border-radius:12px;padding:.55rem .65rem;text-align:center;">
        <div style="font-size:.7rem;color:#0a7a5c;font-weight:700;">${esc(label)}</div>
        <div style="font-weight:700;line-height:1.3;">${esc(p.name)}</div>${loc}${det}
      </div>`;
  };
  const maxDepth = Math.max(...nodes.map(n => n.depth));
  const rows = [];
  for (let d = maxDepth; d >= 1; d--) {
    const gen = nodes.filter(n => n.depth === d);
    if (!gen.length) continue;
    rows.push(`<div style="display:flex;gap:.5rem;justify-content:center;flex-wrap:wrap;">${gen.map(n => personCard(relLabel(n), n.person)).join('')}</div>`);
    rows.push(`<div style="text-align:center;color:#5dcaa5;font-size:1.25rem;line-height:1;margin:.1rem 0;">▾</div>`);
  }
  const childLoc = b.zoo_name ? ` <span style="font-weight:500;font-size:.82rem;opacity:.92;">📍${esc(b.zoo_name)}</span>` : '';
  const child = `<div style="text-align:center;"><span style="display:inline-block;background:#0a7a5c;color:#fff;border-radius:12px;padding:.5rem 1rem;font-weight:700;">${esc(displayBabyName(b))}（${esc(b.species || '赤ちゃん')}）${childLoc}</span></div>`;
  const note = maxDepth >= 2 ? `<p style="font-size:.78rem;color:#5f7a6e;margin:0 0 .6rem;">祖父母より前の世代も、記録がわかっている範囲で載せています。</p>` : '';
  return `
    <section class="baby-family" aria-label="家系図" style="margin:1.3rem 0;padding:1rem;background:#eaf6f0;border:1px solid #d6efe4;border-radius:14px;">
      <h2 style="font-size:1.05rem;margin:0 0 .5rem;">👪 ${esc(displayBabyName(b))}の家系図</h2>
      ${note}
      ${rows.join('')}
      ${child}
    </section>`;
}

// ─── 種→単独種特集 のリンク解決（striking distance内部リンク集中） PROP-20260630 ──
function speciesSpecialHref(species) {
  if (species === 'レッサーパンダ') return { href: '/specials/red-panda/', label: 'レッサーパンダの赤ちゃん特集' };
  const cfg = (typeof SINGLE_SPECIES_SPECIALS !== 'undefined') ? SINGLE_SPECIES_SPECIALS.find(c => c.species === species) : null;
  if (cfg) return { href: `/specials/${cfg.slug}/`, label: `${species}の赤ちゃん特集` };
  return null;
}

// ─── 命名投票CTA（なまえ待ち＋公式投票URLがある時のみ） PROP第1波 ──
/** 命名投票の締切を過ぎているか（締切日の当日はまだ受付中） */
function namingClosed(b) {
  return !!(b && b.naming_deadline && String(b.naming_deadline).slice(0, 10) < jstToday());
}

/** 園が実際に名前を募集・投票受付中か（名前が未発表なだけの子は含めない） */
function namingOpen(b) {
  return !!(b && b.name_status === 'provisional' && b.naming_url && !namingClosed(b));
}

function namingVoteCtaHtml(b) {
  if (!namingOpen(b)) return '';
  const dl = b.naming_deadline ? ` <span style="font-weight:700;color:#8a6d00;">締切 ${esc(fmtMonthDay(b.naming_deadline))}</span>` : '';
  return `
      <aside aria-label="命名投票" style="margin:.9rem 0;padding:.9rem 1rem;background:#f4f0ff;border:1px solid #ddd2fb;border-radius:14px;">
        <p style="margin:0 0 .55rem;font-weight:700;color:#5a45c8;">🗳️ この子の名前を決める公式投票を受付中${dl}</p>
        <a href="${esc(b.naming_url)}" target="_blank" rel="nofollow noopener" data-link-type="naming-vote" data-zoo-name="${esc(b.zoo_name || '')}" style="display:inline-block;padding:.55rem 1.1rem;background:#5a45c8;color:#fff;border-radius:999px;text-decoration:none;font-weight:700;">公式サイトで投票する ↗</a>
        <span style="display:block;margin-top:.45rem;font-size:.8rem;color:#7a6fa6;">外部サイト（${esc(b.zoo_name || '動物園公式')}）に移動します</span>
      </aside>`;
}

// ─── 命名投票うけつけ中ハブ（/naming/） PROP第1波 ──
function namingHubHtml(babies, slugMap) {
  const title = '命名投票うけつけ中の動物園の赤ちゃん｜どうベビ';
  const desc = '名前を募集中（なまえ待ち）の動物園の赤ちゃんと、公式の命名投票ページのまとめ。生まれたばかりの赤ちゃんの名づけに参加できます。締切が近い順に紹介。';
  const canonical = `${SITE_BASE}/naming/`;
  const targets = (babies || [])
    .filter(b => b.name_status === 'provisional' && b.display_status !== 'pre')
    .sort((a, b) => (namingClosed(a) - namingClosed(b)) || String(a.naming_deadline || '9999').localeCompare(String(b.naming_deadline || '9999')));
  const voteCount = targets.filter(b => b.naming_url && !namingClosed(b)).length;
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: title, description: desc, url: canonical,
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
  });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '命名投票うけつけ中', item: canonical },
    ],
  });
  const rows = targets.map(b => {
    const href = `/babies/${esc((slugMap && slugMap.get(b.id)) || b.id)}/`;
    const sp = esc(b.species || '赤ちゃん');
    const zo = esc(b.zoo_name || '');
    const dl = b.naming_deadline ? `<span style="display:inline-block;margin-left:.4rem;padding:.05rem .5rem;background:#fff4d6;color:#8a6d00;border-radius:999px;font-size:.78rem;font-weight:700;">${namingClosed(b) ? '受付終了・発表待ち' : `締切 ${esc(fmtMonthDay(b.naming_deadline))}`}</span>` : '';
    const action = (b.naming_url && !namingClosed(b))
      ? `<a href="${esc(b.naming_url)}" target="_blank" rel="nofollow noopener" data-link-type="naming-vote" data-zoo-name="${zo}" style="flex:none;padding:.5rem .95rem;background:#5a45c8;color:#fff;border-radius:999px;text-decoration:none;font-weight:700;font-size:.9rem;">投票する ↗</a>`
      : `<a href="${href}" style="flex:none;padding:.5rem .95rem;background:#fff;border:1px solid #ddd2fb;color:#5a45c8;border-radius:999px;text-decoration:none;font-weight:700;font-size:.9rem;">くわしく</a>`;
    return `<li style="display:flex;align-items:center;gap:.7rem;padding:.7rem .2rem;border-bottom:1px solid #eee;">
        <div style="flex:1;min-width:0;">
          <a href="${href}" style="color:#222;text-decoration:none;font-weight:700;">${sp}のなまえ待ちベビー</a>${dl}
          <div style="font-size:.82rem;color:#777;">${zo}</div>
        </div>${action}
      </li>`;
  }).join('\n      ');
  const listHtml = targets.length
    ? `<ul style="list-style:none;padding:0 18px;margin:1rem 0;">${rows}</ul>`
    : `<p>いまは命名投票うけつけ中の赤ちゃんはいません。新しい赤ちゃんが生まれたら、ここでお知らせします。</p>`;
  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, canonical, jsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/babies/')}
<main class="container" id="main">
  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a><span aria-hidden="true"> › </span><span aria-current="page">命名投票うけつけ中</span>
  </nav>
  <h1 style="font-size:1.4rem;margin:.6rem 18px .3rem;">🗳️ ${voteCount ? '命名投票うけつけ中の赤ちゃん' : 'なまえ待ちの赤ちゃんと命名投票'}</h1>
  <p style="color:#555;margin:0 0 .4rem;">名前がまだ決まっていない（なまえ待ち）動物園の赤ちゃんです。${voteCount ? `いま${voteCount}頭が公式の投票を受付中です。締切が近い順に並べています。投票は各動物園の公式サイトで受け付けています。` : 'いま受付中の公式投票はありません。始まったらここでお知らせします。'}</p>
  ${listHtml}
  <p style="margin:1.2rem 0;font-size:.92rem;"><a href="/babies/" style="color:#0a7a5c;font-weight:700;text-decoration:none;">すべての赤ちゃんを見る →</a></p>
  ${ADSENSE_ENABLED ? `<div class="ad-wrap ad-wrap--labeled" aria-label="広告"><ins class="adsbygoogle adsense-slot" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${ADSENSE_SLOT_BABY}" data-ad-format="auto" data-full-width-responsive="true"></ins><script>(adsbygoogle = window.adsbygoogle || []).push({});</script></div>` : ''}
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

function babyHtml(b, slug, allBabies, slugMap, babyNews) {
  const name     = displayBabyName(b);
  const species  = b.species || '動物';
  const zoo      = b.zoo_name || '（動物園不明）';
  const bdayFmt  = fmtDate(b.birthday);
  const age      = ageText(b.birthday);
  const birthdayYear = b.birthday ? new Date(b.birthday).getFullYear() : null;
  const canonical = `${SITE_BASE}/babies/${slug}/`;

  // === おでかけエリア（地域・都道府県）の解決：ボトムアップ内部リンク用（PROP-20260611-04） ===
  // REGIONS/areaPrefData と同じ判定で「ページが存在する都道府県」だけをリンク化する。
  const _pref = b.prefecture || null;
  const _prefRegion = {};
  REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { _prefRegion[p] = rn; }));
  const _region = _pref ? (_prefRegion[_pref] || null) : null;
  const _prefHasPage = _pref ? areaPrefData(allBabies || [], PREF_PAGE_MIN).prefMap.has(_pref) : false;
  const _regionHref = _region ? `/area/${encodeURI(_region)}/` : null;
  const _prefHref = (_pref && _prefHasPage) ? `/area/${encodeURI(_pref)}/` : null;

  // 名前が確定しているページのみタイトル/説明に名前を入れる。
  // なまえ待ち（provisional）は「○○の赤ちゃん」を主役に（検索語＝種名＋園名）。PROP-20260625
  const hasRealName = !!(b && b.name && String(b.name).trim() && b.name_status !== 'provisional');
  const titleCore = hasRealName
    ? `${zoo}の${species}赤ちゃん「${name}」`
    : `${zoo}の${species}の赤ちゃん`;
  const descName = hasRealName ? `${species}の赤ちゃん「${name}」` : `${species}の赤ちゃん`;
  const title = `${titleCore}${b.display_status === 'memorial' ? 'の記録' : '公開情報・誕生日'}｜どうベビ`;
  const desc  = b.display_status === 'memorial'
    ? `${zoo}で${birthdayYear ? `${birthdayYear}年に` : ''}生まれた${descName}。誕生日は${bdayFmt || '不明'}。${(b.visit && b.visit.note) || '亡くなりました'}。これまでの歩みをまとめています。`
    : `${zoo}で${birthdayYear ? `${birthdayYear}年に` : ''}生まれた${descName}。誕生日は${bdayFmt || '不明'}、現在${age}。公開状況・会える場所・最新情報をどうベビでチェック。`;

  // 種別解説マスターからデータ取得（articleLd で参照するため早期に宣言）
  const speciesData = SPECIES_INFO[species] || null;

  const todayIso = new Date().toISOString().slice(0, 10);
  const articleLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: `${titleCore}${b.display_status === 'memorial' ? 'の記録' : '公開情報・誕生日'}`,
    description: desc,
    image: [b.thumbnail_url || ogBabyCard(b) || `${SITE_BASE}/assets/img/og.png`],
    url: canonical,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
    datePublished: b.birthday || todayIso,
    dateModified: todayIso,
    inLanguage: 'ja',
    isAccessibleForFree: true,
    author: { '@type': 'Organization', name: 'どうベビ編集部', url: SITE_BASE },
    publisher: {
      '@type': 'Organization',
      name: 'どうベビ',
      url: SITE_BASE,
      logo: { '@type': 'ImageObject', url: `${SITE_BASE}/assets/img/og.png`, width: 1200, height: 630 }
    },
    about: {
      '@type': 'Animal',
      name: name,
      description: speciesData ? speciesData.desc.slice(0, 160) : `${species}の赤ちゃん`,
    },
    keywords: [name, species, '赤ちゃん', zoo, '動物園', birthdayYear ? String(birthdayYear) + '年生まれ' : ''].filter(Boolean).join(','),
  });

  // Pinterest / 詳細OGPメタ
  const extraMetaTags = `
  <meta property="article:published_time" content="${esc(b.birthday || todayIso)}" />
  <meta property="article:modified_time" content="${esc(todayIso)}" />
  <meta property="article:section" content="動物の赤ちゃん" />
  <meta property="article:tag" content="${esc(species)}" />
  <meta property="article:tag" content="${esc(zoo)}" />
  <meta property="article:tag" content="赤ちゃん" />
  <meta name="keywords" content="${esc(name)},${esc(species)},赤ちゃん,${esc(zoo)},動物園,${birthdayYear || ''}" />`;

  // パンくず：県ページが存在する時のみ「県」階層を挿入（PROP-20260611-04）
  const _bcItems = [
    { '@type': 'ListItem', name: 'ホーム', item: `${SITE_BASE}/` },
    { '@type': 'ListItem', name: '赤ちゃん一覧', item: `${SITE_BASE}/babies/` },
  ];
  if (_prefHref) _bcItems.push({ '@type': 'ListItem', name: _pref, item: `${SITE_BASE}${_prefHref}` });
  _bcItems.push({ '@type': 'ListItem', name: `${name}（${species}）の赤ちゃん`, item: canonical });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: _bcItems.map((it, i) => ({ ...it, position: i + 1 })),
  });

  // 写真 > 公式投稿（ページ最上部に埋め込み）> 動物タイル の順。
  // 公式投稿を下のセクションに置くと、最初に見えるのがイラストになってしまうため最上部へ（2026-12-15）。
  const showOfficialTop = !b.thumbnail_url && DBBTile.hasOfficialPost(b);
  const thumbHtml = b.thumbnail_url
    ? `<figure class="ssg-detail__fig"><img class="ssg-detail__img" src="${esc(b.thumbnail_url)}" alt="${esc(name)}（${esc(species)}）" loading="eager" decoding="async" data-allow-big referrerpolicy="no-referrer"><figcaption class="ssg-detail__credit">写真：${esc(zoo)}（公式サイトより）</figcaption></figure>`
    : (showOfficialTop ? DBBTile.officialEmbedHtml(b, zoo, 'top') : DBBTile.heroHtml(b) + withheldPhotoHtml(b, zoo));

  // 同じ動物園の赤ちゃん（最大6件）
  const sameZoo = (allBabies || [])
    .filter(x => x.zoo_name === b.zoo_name && x.id !== b.id)
    .slice(0, 6);

  // 同じ種別の赤ちゃん（同動物園は除外、最大6件）
  const sameSpecies = (allBabies || [])
    .filter(x => x.species === b.species && x.id !== b.id && x.zoo_name !== b.zoo_name && !isGone(x))
    .slice(0, 6);

  // 種の紹介文セクション
  const speciesInfoHtml = speciesData ? `
    <section class="species-info">
      <h2 class="species-info__title">🌿 ${esc(species)}について</h2>
      <p class="species-info__desc">${speciesData.desc}</p>
    </section>` : '';
  const _special = speciesSpecialHref(species);
  const _kantoSpecial = (typeof KANTO_PREFS !== 'undefined' && KANTO_PREFS.has(b.prefecture)) ? { href: '/specials/kanto-baby-animals/', label: '関東で会える動物の赤ちゃんまとめ' } : null;
  const _kansaiSpecial = (typeof KANSAI_PREFS !== 'undefined' && KANSAI_PREFS.has(b.prefecture)) ? { href: '/specials/kansai-baby-animals/', label: '関西で会える動物の赤ちゃんまとめ' } : null;
  const _specialLinks = [_special, _kantoSpecial, _kansaiSpecial].filter(Boolean);
  const specialLinkHtml = _specialLinks.length ? `<p class="baby-special-link" style="margin:1rem 0;display:flex;flex-wrap:wrap;gap:.5rem;">${_specialLinks.map(sx => `<a href="${sx.href}" style="display:inline-block;padding:.55rem 1.1rem;background:#0a7a5c;color:#fff;border-radius:999px;text-decoration:none;font-weight:700;">🔆 ${esc(sx.label)}を見る →</a>`).join('')}</p>` : '';

  // === 「この子・この園の最新ニュース」（zoo_id経由の紐付け） ===
  const newsList = Array.isArray(babyNews) ? babyNews : [];
  const nameMatchNews = newsList.filter(n => isNameStrongMatch(n.title, b));
  const ownStoryCount = nameMatchNews.length;

  const babyNewsHtml = newsList.length ? `
    <section class="baby-news" aria-labelledby="baby-news-title">
      <h2 class="baby-news__title" id="baby-news-title">🗞️ ${esc(name)}と${esc(zoo)}の最新ニュース</h2>
      <ul class="baby-news__list">
        ${newsList.map(n => {
          const date = fmtDate(n.published_at) || '';
          const src  = n.source_name || '';
          const featured = isNameStrongMatch(n.title, b);
          return `<li class="baby-news__item${featured ? ' is-featured' : ''}">
            <a class="baby-news__link" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">
              <span class="baby-news__headline">${esc(n.title)}</span>
              <span class="baby-news__meta">${esc(date)}${src ? ' / ' + esc(src) : ''}${featured ? ' <span class="baby-news__badge">この子の話題</span>' : ''}</span>
            </a>
          </li>`;
        }).join('\n        ')}
      </ul>
      <p class="baby-news__note">※ ニュース見出しは外部メディアの公開情報を引用しています。リンク先で本文をご確認ください。</p>
    </section>` : '';

  // === 「この子のストーリー」自動生成エピソードテキスト（Step2） ===
  // 個別性を出すため、ベース統計とニュース活用度からダイナミックに文章を組み立てる
  const ageMonthsTotal = b.birthday ? Math.max(0, Math.floor((new Date() - new Date(b.birthday)) / (30.44 * 86400000))) : null;
  const ageYears  = ageMonthsTotal !== null ? Math.floor(ageMonthsTotal / 12) : null;
  const ageMonths = ageMonthsTotal !== null ? ageMonthsTotal % 12 : null;
  const seasonOf = (iso) => {
    if (!iso) return '';
    const m = new Date(iso).getMonth() + 1;
    if (m >= 3 && m <= 5)   return '春';
    if (m >= 6 && m <= 8)   return '夏';
    if (m >= 9 && m <= 11)  return '秋';
    return '冬';
  };
  const season = seasonOf(b.birthday);
  const isInfant = ageMonthsTotal !== null && ageMonthsTotal < 12;
  const isToddler = ageMonthsTotal !== null && ageMonthsTotal >= 12 && ageMonthsTotal < 36;

  const introLines = [];
  if (birthdayYear && season) {
    introLines.push(`${esc(name)}は${birthdayYear}年${season}に${esc(zoo)}で生まれた${esc(species)}の赤ちゃんです。`);
  } else {
    introLines.push(`${esc(name)}は${esc(zoo)}で暮らす${esc(species)}の赤ちゃんです。`);
  }
  if (ageYears !== null) {
    if (isInfant) {
      introLines.push(`誕生から${esc(age)}が経ち、初めての世界を毎日見つけている時期です。`);
    } else if (isToddler) {
      introLines.push(`現在${esc(age)}になり、好奇心いっぱいで動き回る姿が見られます。`);
    } else {
      introLines.push(`現在${esc(age)}に成長し、たくましい姿を見せてくれています。`);
    }
  }
  if (speciesData) {
    if (speciesData.iucn && speciesData.iucn.includes('絶滅') || (speciesData.iucn || '').match(/CR|EN/)) {
      introLines.push(`${esc(species)}は絶滅が心配される希少種で、${esc(name)}の誕生は種の保全にとって大きな意味を持ちます。`);
    } else if ((speciesData.iucn || '').includes('VU') || (speciesData.iucn || '').includes('NT')) {
      introLines.push(`${esc(species)}は野生での生息数が減少傾向にあり、動物園での飼育・繁殖が重要な役割を果たしています。`);
    }
  }
  if (ownStoryCount > 0) {
    introLines.push(`これまでにメディアでも${ownStoryCount}件取り上げられており、${esc(zoo)}の人気者として注目を集めています。`);
  }

  // 結び（来園誘導・内部回遊）
  introLines.push(`${esc(zoo)}では${esc(name)}の公開状況が変わることがあります。おでかけ前に最新情報を確認し、${esc(species)}の赤ちゃんの成長をやさしく見守ってください。`);

  // 独自プロフィール本文があればそれを優先。無ければ従来の自動生成文。
  const _editorial = b.editorial_note && String(b.editorial_note).trim();
  const _episodeInner = _editorial
    ? _editorial.split(/\n+/).map(s => s.trim()).filter(Boolean).map(s => `<p>${esc(s)}</p>`).join('\n        ')
    : introLines.map(l => `<p>${l}</p>`).join('\n        ');
  const babyEpisodeHtml = `
    <section class="baby-episode" aria-labelledby="baby-episode-title">
      <h2 class="baby-episode__title" id="baby-episode-title">📖 ${esc(name)}のストーリー</h2>
      <div class="baby-episode__body">
        ${_episodeInner}
      </div>
    </section>`;

  // 来園前の確認メモ：本文（editorial_note）には書かず、UI側の共通要素として1回だけ表示する。
  // 個体ごとの本文に定型文を重ねないことで、記事本文の均質化（テンプレート的に見える）を避ける。
  const visitNoteHtml = `
    <p class="baby-visit-note" style="margin:.8rem 0 0;padding:.7rem .9rem;background:#f7f9f4;border:1px solid #e6ebe0;border-radius:8px;font-size:.9rem;color:#556;">
      💡 ${esc(zoo)}での${esc(name)}の公開状況・展示時間は変わることがあります。おでかけ前に${esc(zoo)}の公式サイト・SNSで最新情報をご確認ください。
    </p>`;

  // スペック表（種類・動物園は内部ページへリンク＝相互リンク強化）
  const _zooSlug = (ZOOS.find(z => z.db_name === b.zoo_name) || {}).slug || null;
  const speciesCell = b.species ? `<a href="/species/${esc(b.species)}/">${esc(species)}</a>` : esc(species);
  const zooCell = _zooSlug ? `<a href="/zoos/${esc(_zooSlug)}/">${esc(zoo)}</a>` : esc(zoo);

  // 📍 おでかけエリア：園 → 県 → 地域 へのボトムアップ内部リンク行（PROP-20260611-04）
  const _areaChips = [];
  if (_zooSlug) _areaChips.push(`<a href="/zoos/${esc(_zooSlug)}/" style="display:inline-block;padding:.35rem .8rem;margin:.2rem;background:#eaf6f0;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-size:.9rem;">🏛️ ${esc(zoo)}</a>`);
  if (_prefHref) _areaChips.push(`<a href="${_prefHref}" style="display:inline-block;padding:.35rem .8rem;margin:.2rem;background:#eaf6f0;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-size:.9rem;">📍 ${esc(_pref)}の赤ちゃん</a>`);
  if (_regionHref) _areaChips.push(`<a href="${_regionHref}" style="display:inline-block;padding:.35rem .8rem;margin:.2rem;background:#f0f7f4;border:1px solid #e0eee8;border-radius:999px;color:#0a7a5c;text-decoration:none;font-size:.9rem;">🗺️ ${esc(_region)}エリア</a>`);
  const _areaLinkRow = _areaChips.length ? `
      <section class="baby-area-links" aria-label="おでかけエリア" style="margin:1.2rem 0;">
        <h2 style="font-size:1.05rem;margin:0 0 .5rem;">📍 ${esc(_pref || zoo)}でほかの赤ちゃんを探す</h2>
        <div>${_areaChips.join('')}</div>
      </section>` : '';

  const memorial = b.display_status === 'memorial';
  const gone = isGone(b);
  const _visitHtml = zooLinksHtml(zoo, name, b.display_status);
  const _waiting = b.display_status === 'pre' || b.display_status === 'paused';
  const _hasTicket = !_waiting && !!(ZOO_AFFILIATE_MAP[zoo] && ZOO_AFFILIATE_MAP[zoo].asoview_url);
  // 広告（チケット）は1ページ1か所。紹介文を読み終えたところに置く
  const _visitSection = _visitHtml || (b.display_status === 'public' ? genericAsoviewCta(undefined, true) : '');

  const specsHtml = `
    <table class="baby-specs">
      <tr><th>なまえ</th><td>${esc(name)}</td></tr>
      <tr><th>種類</th><td>${speciesCell}</td></tr>
      <tr><th>動物園</th><td>${zooCell}</td></tr>
      <tr><th>誕生日</th><td>${esc(bdayFmt) || '不明'}${memorial ? '' : `（${esc(age)}）`}</td></tr>
      ${speciesData ? `<tr><th>保全状況</th><td class="baby-specs__iucn">${speciesData.iucn}</td></tr>` : ''}
    </table>`;

  const sameZooHtml = sameZoo.length ? `
  <section class="ssg-related">
    <h2 class="ssg-related__title">🏛️ ${esc(zoo)}の赤ちゃん</h2>
    <div class="baby-grid">
      ${sameZoo.map(x => zooBabyCardHtml(x, slugMap)).join('\n      ')}
    </div>
  </section>` : '';

  const sameSpeciesHtml = sameSpecies.length ? `
  <section class="ssg-related">
    <h2 class="ssg-related__title">🐾 ほかの${esc(species)}の赤ちゃん</h2>
    <div class="baby-grid">
      ${sameSpecies.map(x => zooBabyCardHtml(x, slugMap)).join('\n      ')}
    </div>
  </section>` : '';

  // === よくある質問（FAQ）— ページ内の他要素と重複しない固有情報で構成（案A） ===
  const faqHref = (x) => `/babies/${(slugMap && slugMap.get(x.id)) || x.id}/`;
  const faqItems = [];
  // ① 会いに行くときの実用情報
  if (!gone && !_waiting) faqItems.push({
    q: `${name}に会いに行くときに気をつけることは？`,
    a: `${name}の公開時間や展示場所は、季節や${species}の体調によって変わることがあります。おでかけ前に${zoo}の公式サイトやSNSで当日の展示状況を確認すると安心です。前売り券を用意しておくと当日スムーズに入園できます。`,
  });
  // ② 同じ動物園のほかの赤ちゃん（内部リンクで回遊強化）
  if (sameZoo.length) {
    const items = sameZoo.slice(0, 4);
    const plain  = items.map(x => `${x.species || '赤ちゃん'}「${displayBabyName(x)}」`).join('、');
    const linked = items.map(x => `<a href="${faqHref(x)}">${esc(x.species || '赤ちゃん')}「${esc(displayBabyName(x))}」</a>`).join('、');
    faqItems.push({
      q: `${zoo}にはほかにどんな赤ちゃんがいますか？`,
      a: `${zoo}では${name}のほかに、${plain}などの赤ちゃんも暮らしています。`,
      aHtml: `${esc(zoo)}では${esc(name)}のほかに、${linked}などの赤ちゃんも暮らしています。`,
    });
  }
  // ③ 同じ種のほかの赤ちゃん（内部リンクで回遊強化）
  if (sameSpecies.length) {
    const items = sameSpecies.slice(0, 4);
    const plain  = items.map(x => `${x.zoo_name}「${displayBabyName(x)}」`).join('、');
    const linked = items.map(x => `<a href="${faqHref(x)}">${esc(x.zoo_name)}「${esc(displayBabyName(x))}」</a>`).join('、');
    faqItems.push({
      q: `${name}と同じ${species}の赤ちゃんはほかにもいますか？`,
      a: `はい。${plain}など、ほかの動物園でも${species}の赤ちゃんに会えます。`,
      aHtml: `はい。${linked}など、ほかの動物園でも${esc(species)}の赤ちゃんに会えます。`,
    });
  }
  // ④ 2026-12-16: 全ページ共通の「やさしい観察」Q&Aは削除（同じ文が全赤ちゃんページに並び、独自性を下げていた）
  const babyFaqLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  });
  const babyFaqHtml = faqItems.length ? `
    <section class="baby-faq" aria-labelledby="baby-faq-title">
      <h2 class="baby-faq__title" id="baby-faq-title">❓ ${esc(name)}についてよくある質問</h2>
      <div class="baby-faq__list">
        ${faqItems.map((f, i) => `<details class="baby-faq__item"${i === 0 ? ' open' : ''}><summary class="baby-faq__q">${esc(f.q)}</summary><div class="baby-faq__a">${f.aHtml || esc(f.a)}</div></details>`).join('\n        ')}
      </div>
    </section>` : '';
  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, ogImage: b.thumbnail_url || ogBabyCard(b), canonical, jsonLd: articleLd, extraMeta: extraMetaTags, robots: isThinBaby(b) ? 'noindex,follow' : undefined })}
<script type="application/ld+json">${breadcrumbLd}</script>
<script type="application/ld+json">${babyFaqLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/babies/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/babies/">赤ちゃん一覧</a>
    <span aria-hidden="true"> › </span>
    ${_prefHref ? `<a href="${_prefHref}">${esc(_pref)}</a>
    <span aria-hidden="true"> › </span>
    ` : ''}<span aria-current="page">${esc(name)}</span>
  </nav>

  <article class="card ssg-detail" itemscope itemtype="https://schema.org/Animal">
    ${thumbHtml}
    <div class="ssg-detail__body">
      <h1 class="ssg-detail__name" itemprop="name">
        ${esc(name)}<span class="ssg-detail__species">（${esc(species)}）</span>
      </h1>
      <div class="ssg-detail__pills">
        <span class="pill pill--zoo">🏛️ ${esc(zoo)}</span>
        <span class="pill">🎂 ${esc(bdayFmt) || '—'}</span>
        ${memorial ? '' : `<span class="pill pill--age-${ageSuffix(b.birthday)}">🎈 ${esc(age)}</span>`}
        ${displayStatusBadge(b.display_status)}
      </div>
      ${visitStatusHtml(b)}
      ${_visitHtml ? `<a class="visit-jump" href="#visit">${_waiting ? '園の案内を見る' : '会いに行く情報を見る'}<small>${_hasTicket ? '時間・料金・チケット' : '時間・料金・交通'}</small><span aria-hidden="true">↓</span></a>` : ''}
      ${namingVoteCtaHtml(b)}
      <p class="ssg-detail__desc">
        ${esc(zoo)}で${birthdayYear ? `${birthdayYear}年に` : ''}生まれた${esc(species)}の赤ちゃん「${esc(name)}」の情報ページです。
        誕生日は${esc(bdayFmt) || '不明'}${memorial ? '' : `、現在${esc(age)}`}。
      </p>
      ${babyEpisodeHtml}
      ${_editorial && !gone ? visitNoteHtml : ''}
      ${_visitSection}
      ${speciesInfoHtml}
      ${specialLinkHtml}
      ${specsHtml}
      ${familyTreeHtml(b)}
      ${babyFaqHtml}
      ${_areaLinkRow}
      <div class="ssg-detail__actions">
        <button type="button" class="fav-btn fav-btn--detail" data-fav-id="${esc(b.id)}" data-fav-species="${esc(species)}" aria-pressed="false" aria-label="お気に入りに追加">
          <svg class="fav-heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
        </button>
        <a class="btn btn--primary" href="/babies/">← 赤ちゃん一覧へ戻る</a>
      </div>
    </div>
  </article>

  ${(b.thumbnail_url || showOfficialTop) ? '' : DBBTile.officialEmbedHtml(b, zoo)}

  ${visitReportsHtml(b)}
  ${sameZooHtml}
  ${sameSpeciesHtml}

  <!-- Google AdSense 広告（コンテンツ下部）-->
  ${ADSENSE_ENABLED ? `<div class="ad-wrap ad-wrap--labeled" aria-label="広告">
    <ins class="adsbygoogle adsense-slot"
         data-ad-client="${ADSENSE_CLIENT}"
         data-ad-slot="${ADSENSE_SLOT_BABY}"
         data-ad-format="auto"
         data-full-width-responsive="true"></ins>
    <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
  </div>` : ''}

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
<script>
  // GA4: 赤ちゃん個別ページ閲覧イベント
  window.addEventListener('load', function () {
    if (typeof gtag === 'function') {
      gtag('event', 'baby_view', {
        animal_name: '${esc(name)}',
        animal_species: '${esc(species)}',
        zoo_name: '${esc(zoo)}',
      });
    }
  });
</script>
</body>
</html>`;
}

// ─── 会いに行ったよレポート（ユーザー投稿）───────────────────────────
// 受付は worker/src/visits.ts、画面は web/assets/js/visits.js。24時間以上たった公開中の文章だけを静的HTMLに入れる。
// 投稿が0件のときは隠しておき、受付中だと確認できたら visits.js が表示する。
const VISITS_API = process.env.VISITS_API || 'https://babyanimals-worker.co-az-mu.workers.dev/visits';
const visitReports = new Map(); // baby_id → 投稿[]

async function loadVisitReports() {
  try {
    const res = await fetch(`${VISITS_API}/export`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { items } = await res.json();
    for (const v of items) visitReports.set(v.baby_id, [...(visitReports.get(v.baby_id) || []), v]);
    console.log(`   📝 来園レポート: ${items.length} 件`);
  } catch (e) {
    console.warn(`   ⚠️  来園レポート取得失敗（投稿なしで続行）: ${e.message}`);
  }
}

function visitReportsHtml(b) {
  if (b.display_status === 'pre' || b.display_status === 'memorial') return '';
  const items = visitReports.get(b.id) || [];
  return `<section class="visits" data-visits data-baby-id="${esc(b.id)}"${items.length ? '' : ' hidden'}>
    <h2 class="visits__title">会いに行ったよレポート</h2>
    <p class="visits__lead">会えた時間や様子を、これから行く人に教えてください。</p>
    <ul class="visits__list" data-visits-list>${items.map(v => `
      <li class="visits__item">
        <p class="visits__body">${esc(v.body)}</p>
        <p class="visits__meta">${esc(v.nickname)}さん${v.visited_on ? `｜${esc(fmtDate(v.visited_on))}に来園` : ''}</p>
      </li>`).join('')}</ul>
    <p class="visits__note" data-visits-note role="status" hidden></p>
  </section>
  <script defer src="/assets/js/visits.js"></script>`;
}

function babyRedirectHtml(slug) {
  const target = `${SITE_BASE}/babies/${slug}/`;
  return `<!doctype html><html lang="ja"><head>
<meta charset="utf-8">
<link rel="canonical" href="${target}">
<meta http-equiv="refresh" content="0;url=/babies/${slug}/">
<title>移動しました | どうベビ</title>
</head><body>
<p><a href="/babies/${slug}/">こちら</a>へ移動しました。</p>
</body></html>`;
}

// ─── ニュース個別ページ ─────────────────────────────────────────────

function newsHtml(item) {
  const title     = item.title       || 'ニュース';
  const source    = item.source_name || '';
  const pubFmt    = fmtDate(item.published_at);
  const extUrl    = item.url || '#';
  const canonical = `${SITE_BASE}/news/${item.id}/`;

  const pageTitle = `${title} | どうベビ`;
  const desc = `${title}${source ? ` — ${source}` : ''}${pubFmt ? `（${pubFmt}）` : ''}。どうベビの動物園ベビーニュース。`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: title,
    description: desc,
    image: item.thumbnail_url || `${SITE_BASE}/assets/img/og.png`,
    url: extUrl,
    datePublished: item.published_at || undefined,
    publisher: {
      '@type': 'Organization',
      name: source || 'どうベビ',
      url: item.source_url || SITE_BASE,
    },
  });

  const thumbHtml = item.thumbnail_url
    ? `<img class="ssg-detail__img" src="${esc(item.thumbnail_url)}" alt="${esc(title)}" loading="eager" decoding="async">`
    : `<div class="ssg-detail__img ssg-detail__img--placeholder" role="img" aria-label="サムネイルなし">🗞️</div>`;

  // 外部 URL への rel 属性
  const isExternal = extUrl !== '#' && !extUrl.startsWith(SITE_BASE);
  const extAttrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';

  return `<!doctype html>
<html lang="ja">
${htmlHead({ title: pageTitle, desc, ogImage: item.thumbnail_url, canonical, jsonLd, robots: 'noindex,follow' })}
<body class="theme">
${siteHeader()}
${siteNav('/news/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/news/">ニュース一覧</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">${esc(title.length > 50 ? title.slice(0, 50) + '…' : title)}</span>
  </nav>

  <article class="card ssg-detail">
    ${thumbHtml}
    <div class="ssg-detail__body">
      <h1 class="ssg-detail__title">${esc(title)}</h1>
      <div class="ssg-detail__pills">
        <span class="pill">📅 ${esc(pubFmt) || '—'}</span>
        ${source ? `<span class="pill pill--zoo">📰 ${esc(source)}</span>` : ''}
      </div>
      <p class="ssg-detail__desc">
        外部サイトの記事です。下のボタンから元記事をご確認ください。
      </p>
      <div class="ssg-detail__actions">
        <a class="btn btn--primary" href="${esc(extUrl)}"${extAttrs}>元記事を読む →</a>
        <a class="btn" href="/news/">← ニュース一覧へ</a>
      </div>
    </div>
  </article>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// ─── 動物園個別ページ ───────────────────────────────────────────────

/**
 * 動物園の赤ちゃんカードHTML（一覧ページの赤ちゃんカードと同デザイン）
 */
// 公開状況バッジ（一般公開中／一般公開前）
function displayStatusBadge(status) {
  return DBBTile.statusBadgeHtml(status);
}

// ─── 公開状況の確認記録（data/visit-checks.json）2026-12-30 ─────────────
// 園の公式発表を実際に開いて確かめた結果と日付。記録がある子だけ「最終確認日」を出す。
const VISIT_CHECK_FRESH_DAYS = 60;   // トップの「今会える赤ちゃん」に載せるのは、この日数以内に確認した子だけ
const VISIT_STATUSES = new Set(['open', 'pre', 'paused', 'moved', 'memorial']);

function loadVisitChecks() {
  try {
    const checks = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/visit-checks.json'), 'utf-8')).checks || {};
    const today = jstToday();
    const map = new Map();
    for (const [id, c] of Object.entries(checks)) {
      if (!c || !VISIT_STATUSES.has(c.status)) { console.warn(`   ⚠️  visit-checks: ${id} の status が不正`); continue; }
      const checked = /^\d{4}-\d{2}-\d{2}$/.test(c.checked || '') && c.checked <= today ? c.checked : null;
      map.set(id, { ...c, ...(c.until && c.then && today > c.until ? c.then : {}), checked });
    }
    return map;
  } catch (e) {
    console.warn(`   ⚠️  visit-checks.json 読込スキップ: ${e.message}`);
    return new Map();
  }
}

/** 確認記録を赤ちゃんデータに重ねる。記録がなく誕生日も不明な子は「公開中」と言い切らない */
function applyVisitChecks(babies) {
  const checks = loadVisitChecks();
  for (const b of babies) {
    const c = checks.get(b.id);
    if (c) {
      b.visit = c;
      b.display_status = c.status === 'open' ? 'public' : c.status;
    } else if (!b.birthday && b.display_status === 'public') {
      b.display_status = 'unknown';
    }
  }
}

/** もうその園で会えない子（亡くなった・移動した） */
function isGone(b) { return b.display_status === 'memorial' || b.display_status === 'moved'; }

/** 赤ちゃんページ上部：公開状況の説明・最終確認日・園の発表へのリンク */
function visitStatusHtml(b) {
  const v = b.visit;
  if (!v || b.display_status === 'memorial') return '';
  const src = v.source_url
    ? `<a href="${esc(v.source_url)}" target="_blank" rel="noopener" data-link-type="official" data-zoo-name="${esc(b.zoo_name || '')}">確認した発表</a>` : '';
  const meta = v.checked ? `最終確認日：<time datetime="${v.checked}">${esc(fmtDate(v.checked))}</time>` : '';
  return `<div class="visit-status">
        ${v.note ? `<p class="visit-status__note">${esc(v.note)}</p>` : ''}
        ${meta || src ? `<p class="visit-status__meta">${[meta, src].filter(Boolean).join('　')}</p>` : ''}
      </div>`;
}

/** トップ「今会える赤ちゃん」：最近の確認記録で公開中とわかっている子だけ。若い順 */
function openNowBabies(babies) {
  const limit = new Date(Date.parse(jstToday()) - VISIT_CHECK_FRESH_DAYS * 86400000).toISOString().slice(0, 10);
  return babies
    .filter(b => b.visit && b.visit.status === 'open' && b.visit.checked && b.visit.checked >= limit && b.birthday)
    .sort((a, b) => String(b.birthday).localeCompare(String(a.birthday)));
}

function openNowHtml(babies, slugMap) {
  const list = openNowBabies(babies);
  if (list.length < 3) return '';
  const regionOf = (pref) => (REGIONS.find(([, prefs]) => prefs.includes(pref)) || [''])[0];
  const regions = REGIONS.map(([rn]) => rn).filter(rn => list.some(b => regionOf(b.prefecture) === rn));
  const cards = list.map(b => {
    const { thumb, thumbCls } = cardThumbParts(b, displayBabyName(b));
    return `<a class="dbb-bc" role="listitem" data-region="${esc(regionOf(b.prefecture))}" href="/babies/${esc(slugMap?.get(b.id) || b.id)}/">
  <div class="${thumbCls}">${thumb}</div>
  <div class="dbb-bc__body">
    <div class="dbb-bc__name">${esc(babyCardHeading(b))}</div>
    <div class="dbb-bc__species">${esc(b.species || '')}・${esc(ageText(b.birthday))}</div>
    <div class="dbb-bc__zoo">📍 ${esc(b.zoo_name || '')}${b.prefecture ? `（${esc(b.prefecture)}）` : ''}</div>
    ${b.visit.note ? `<div class="open-now__note">${esc(b.visit.note)}</div>` : ''}
    <div class="open-now__checked">${esc(fmtMonthDay(b.visit.checked))} 確認</div>
  </div>
</a>`;
  }).join('\n');
  return `
    <section class="dbb-sec open-now" aria-labelledby="open-now-title" style="margin-top:18px">
      <div class="dbb-sech">
        <div>
          <h2 id="open-now-title" class="dbb-sect"><span class="dbb-dot" style="background:#1fb574"></span>今会える赤ちゃん</h2>
          <p class="dbb-sec__sub">園の発表で公開を確認した${list.length}組</p>
        </div>
        <a class="dbb-sec__more" href="/babies/">一覧 ›</a>
      </div>
      <div class="dbb-mtabs open-now__tabs" role="group" aria-label="地域でしぼりこむ">
        <button class="dbb-mtab is-on" type="button" data-open-region="" aria-pressed="true">全国</button>
        ${regions.map(rn => `<button class="dbb-mtab" type="button" data-open-region="${esc(rn)}" aria-pressed="false">${esc(rn)}</button>`).join('\n        ')}
      </div>
      <div id="open-now-list" class="dbb-rail" role="list">
${cards}
      </div>
      <script>
      (function () {
        var tabs = document.querySelectorAll('[data-open-region]'), rail = document.getElementById('open-now-list');
        tabs.forEach(function (t) {
          t.addEventListener('click', function () {
            var r = t.getAttribute('data-open-region');
            tabs.forEach(function (x) { x.classList.toggle('is-on', x === t); x.setAttribute('aria-pressed', x === t ? 'true' : 'false'); });
            rail.querySelectorAll('[data-region]').forEach(function (c) { c.hidden = !!r && c.getAttribute('data-region') !== r; });
            rail.scrollLeft = 0;
          });
        });
      })();
      </script>
    </section>
`;
}

function favBtnHtml(id, species){
  return `<span class="fav-btn" role="button" tabindex="0" data-fav-id="${esc(id)}" data-fav-species="${esc(species || '')}" aria-pressed="false" aria-label="お気に入りに追加"><svg class="fav-heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></span>`;
}

function zooBabyCardHtml(b, slugMap = null) {
  const name     = displayBabyName(b);
  const heading  = babyCardHeading(b);
  const species  = b.species || '不明';
  const hasSp    = !!b.species;
  const zoo      = b.zoo_name || '園情報なし';
  const age      = calcAgeYears(b.birthday);
  const date     = fmtBirthdayYMD(b.birthday);
  const slug     = slugMap?.get(b.id) || b.id;
  const href     = `/babies/${slug}/`;
  const { thumb, thumbCls } = cardThumbParts(b, displayBabyName(b));

  return `<div class="baby-card baby-card--v2">
    <a class="dbb-bc" role="listitem" href="${href}" aria-label="${esc(name)}（${esc(species)}、${esc(zoo)}）の詳細">
      <div class="${thumbCls}">${thumb}${favBtnHtml(b.id, species)}${age != null ? `<div class="dbb-bc__age">${age}歳</div>` : ''}</div>
      <div class="dbb-bc__body">
        <div class="dbb-bc__name">${esc(heading)}</div>
        <div class="dbb-bc__species">${esc(species)}</div>
        <div class="dbb-bc__zoo">📍 ${esc(zoo)}</div>
        <div class="dbb-bc__bday">🎂 ${esc(date)}</div>
        <div class="dbb-bc__status">${displayStatusBadge(b.display_status)}${namingBadgeHtml(b)}</div>
      </div>
    </a>${hasSp ? `
    <a class="baby-card__species" href="/species/${esc(species)}/" style="display:block;padding:.1rem .9rem .7rem;font-size:.8rem;color:#0a7a5c;text-decoration:none;">\u{1F43E} ${esc(species)}の仲間をもっと見る →</a>` : ''}
  </div>`;
}

/**
 * 動物園個別ページ HTML
 */
/**
 * 動物園ページ固有の紹介文を在籍赤ちゃんデータから動的生成する。
 * 各園で内容が必ず変わるため重複コンテンツを避け、SEO上のオリジナリティを担保する。
 */
function zooStoryHtml(zoo, zooBabies) {
  const count = zooBabies.length;
  if (count === 0) return '';

  const speciesCount = {};
  for (const b of zooBabies) {
    const sp = b.species || '動物';
    speciesCount[sp] = (speciesCount[sp] || 0) + 1;
  }
  const speciesRanked = Object.entries(speciesCount).sort((a, b) => b[1] - a[1]);
  const speciesKinds = speciesRanked.length;
  const topSpecies = speciesRanked.slice(0, 3).map(([sp, n]) => n > 1 ? `${sp}（${n}頭）` : sp);

  const withBday = zooBabies.filter(b => b.birthday).sort((a, b) => String(b.birthday).localeCompare(String(a.birthday)));
  const newest = withBday[0] || null;
  const seasonOf = (iso) => {
    const m = new Date(iso).getMonth() + 1;
    if (m >= 3 && m <= 5)  return '春';
    if (m >= 6 && m <= 8)  return '夏';
    if (m >= 9 && m <= 11) return '秋';
    return '冬';
  };

  const endangered = [];
  for (const [sp] of speciesRanked) {
    const info = SPECIES_INFO[sp];
    if (info && /CR|EN|VU|絶滅|危急/.test(info.iucn || '')) endangered.push(sp);
  }

  const lines = [];
  lines.push(`${esc(zoo.prefecture)}${zoo.city ? esc(zoo.city) : ''}にある${esc(zoo.name)}では、現在${count}頭の動物の赤ちゃんが暮らしています。`);
  if (zooBabies.every(b => b.display_status === 'paused' || isGone(b))) {
    lines.push('いまは展示を休んでいて、会うことはできません。');
  } else if (speciesKinds > 1) {
    lines.push(`${topSpecies.map(esc).join('・')}${speciesKinds > 3 ? `など全${speciesKinds}種類` : ''}の赤ちゃんに会うことができます。`);
  } else {
    lines.push(`${esc(topSpecies[0])}の赤ちゃんに会うことができます。`);
  }
  if (newest && newest.birthday) {
    const y = new Date(newest.birthday).getFullYear();
    const newestDisp = displayBabyName(newest);
    if (newestDisp === PROVISIONAL_BABY_NAME) {
      lines.push(`もっとも新しく仲間入りしたのは${y}年${seasonOf(newest.birthday)}生まれの${esc(newest.species || '動物')}の赤ちゃん（${namingOpen(newest) ? '名前を募集中' : '名前は未発表'}）。`);
    } else {
      lines.push(`もっとも新しく仲間入りしたのは${y}年${seasonOf(newest.birthday)}生まれの${esc(newest.species || '動物')}の赤ちゃん「${esc(newestDisp)}」。`);
    }
  }
  // 2026-12-16: 「希少種で…大切な一歩です」「お出かけの前にぜひチェック」の定型文は全園共通の水増しだったため削除

  return `
  <section class="card zoo-section zoo-story" aria-labelledby="zoo-story-title">
    <header class="panel-head">
      <div class="panel-icon" aria-hidden="true"><svg class="panel-icon__svg" focusable="false"><use href="/assets/icons/icons.svg#icon-paw"></use></svg></div>
      <div>
        <h2 id="zoo-story-title" class="panel-title">${esc(zoo.name)}の赤ちゃんたち</h2>
      </div>
    </header>
    <div class="zoo-story__body" style="line-height:1.9;">
      ${lines.map(l => `<p>${l}</p>`).join('\n      ')}
    </div>
  </section>`;
}

function zooStatusText(b) {
  switch (b.display_status) {
    case 'pre':     return `\u{1F7E1} 公開前${b.public_date && b.public_date >= jstToday() ? `・${fmtMonthDay(b.public_date)}公開予定` : ''}`;
    case 'paused':  return '\u{1F7E0} 展示休止中';
    case 'unknown': return '\u26AA 公開状況は未確認';
    default:        return '\u{1F7E2} 公開中';
  }
}

function zooHtml(zoo, babies, slugMap = null) {
  const zooBabies = babies.filter(b => b.zoo_name === zoo.db_name && !isGone(b));
  const count = zooBabies.length;
  // AdSense対策(2026-06-19): 公開中の赤ちゃんが0頭の動物園ページは内容が薄いため noindex。赤ちゃんが公開されれば自動で index 復帰する。
  // 2026-12-16: いま赤ちゃんの子（2025年以降生まれ）が2頭未満なら noindex（データの組み替えだけの薄い一覧を検索に出さない）
  const isThinZoo = recentBabies(zooBabies).length < MIN_RECENT_FOR_HUB_INDEX;
  const sampleList  = zooBabies.map(b => displayBabyName(b)).filter(n => n && n !== PROVISIONAL_BABY_NAME).slice(0, 3);
  const sampleNames = sampleList.join('・');
  const sampleLead  = sampleNames ? `${sampleNames}${count > sampleList.length ? 'など' : ''}` : '';

  // 公開状況の内訳（「{園} 赤ちゃん 公開/公開日」検索意図に応える）PROP-20260702 P4
  const pubBabies = zooBabies.filter(b => b.display_status === 'public');
  const preBabies = zooBabies.filter(b => b.display_status === 'pre');

  const guide = count > 0 ? (ZOO_GUIDES[zoo.slug] || null) : null;
  const gHead = guideHead(guide);
  const zooEvents = upcomingEventsHtml(babies, slugMap, { zooName: zoo.db_name });

  // 園が休園中などで全頭が展示休止中なら「公開中0頭の最新情報」と書かない
  const allPaused = count > 0 && zooBabies.every(b => b.display_status === 'paused');

  // SEO: 「○○ 赤ちゃん」検索でヒットしやすい title（コアキーワード前置＋公開状況・年号）
  const title = gHead ? gHead.title : allPaused
    ? `${zoo.name}の赤ちゃん動物 ${currentYearJst()}｜いまは会えません（展示休止中${count}頭） | どうベビ`
    : count > 0
    ? `${zoo.name}の赤ちゃん動物 ${currentYearJst()}｜公開中${pubBabies.length}頭${preBabies.length ? `・公開前${preBabies.length}頭` : ''}の最新情報 | どうベビ`
    : `${zoo.name}の赤ちゃん情報 | どうベビ`;
  const desc = gHead ? gHead.desc : count > 0
    ? `${zoo.name}の赤ちゃん動物の公開状況まとめ。${sampleLead}${count}頭${allPaused ? 'は、いま展示を休んでいます' : `のうち公開中は${pubBabies.length}頭`}。誕生日・種類・公開日・写真を掲載。${zoo.description ? zoo.description.slice(0, 60) : ''}`.slice(0, 160)
    : `${zoo.name}の赤ちゃん動物情報。入園料・営業時間・アクセスもまとめて掲載。${zoo.description || ''}`.slice(0, 160);
  const canonical = `${SITE_BASE}/zoos/${zoo.slug}/`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Zoo',
    name: zoo.name,
    description: zoo.description || desc,
    url: canonical,
    image: `${SITE_BASE}/assets/img/og.png`,
    sameAs: zoo.official_url ? [zoo.official_url] : undefined,
    address: {
      '@type': 'PostalAddress',
      addressRegion: zoo.prefecture,
      addressLocality: zoo.city,
      streetAddress: zoo.address,
      addressCountry: 'JP',
    },
    openingHours: zoo.hours,
  });

  // BreadcrumbList JSON-LD（パンくず構造化）
  const zooBreadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '動物園一覧', item: `${SITE_BASE}/zoos/` },
      { '@type': 'ListItem', position: 3, name: zoo.name, item: canonical },
    ],
  });

  // FAQPage JSON-LD（よくある質問）— Google 検索結果に展開表示される可能性
  const zooFaqLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: `${zoo.name}には現在どんな赤ちゃん動物がいますか？`,
        acceptedAnswer: {
          '@type': 'Answer',
          text: count > 0
            ? `${zoo.name}には現在${count}頭の赤ちゃん動物が暮らしています。${sampleNames ? `代表的なのは${sampleLead}。` : ''}最新の誕生情報は本ページで随時更新しています。`
            : `現在${zoo.name}の赤ちゃん動物の登録はありません。新しい情報が入り次第このページで掲載します。`,
        },
      },
      ...(count > 0 ? [{
        '@type': 'Question',
        name: `${zoo.name}の赤ちゃんはいま公開されていますか？`,
        acceptedAnswer: {
          '@type': 'Answer',
          text: `現在${count}頭のうち${pubBabies.length}頭が一般公開中です${preBabies.length ? `。${preBabies.length}頭はまだ公開前です${preBabies.filter(b => b.public_date).map(b => `（${b.species || ''}は${fmtMonthDay(b.public_date)}公開予定）`).join('')}` : ''}。展示は体調や天候で変わるため、来園前に公式サイトで当日の状況をご確認ください。`,
        },
      }] : []),
      ...(zoo.hours ? [{
        '@type': 'Question',
        name: `${zoo.name}の営業時間を教えてください。`,
        acceptedAnswer: { '@type': 'Answer', text: zoo.hours.replace(/\n/g, ' / ') },
      }] : []),
      ...(zoo.fees ? [{
        '@type': 'Question',
        name: `${zoo.name}の入園料はいくらですか？`,
        acceptedAnswer: { '@type': 'Answer', text: zoo.fees.replace(/\n/g, ' / ') },
      }] : []),
      ...(zoo.nearest_station ? [{
        '@type': 'Question',
        name: `${zoo.name}へのアクセス方法は？`,
        acceptedAnswer: { '@type': 'Answer', text: zoo.nearest_station.replace(/\n/g, ' / ') },
      }] : []),
    ],
  });

  const zooExtraJsonLd = `<script type="application/ld+json">${zooBreadcrumbLd}</script><script type="application/ld+json">${zooFaqLd}</script>`;

  // アフィリエイト / 公式リンク
  const svgTicket2 = `<svg class="btn-icon" aria-hidden="true" focusable="false"><use href="/assets/icons/icons.svg#icon-ticket"></use></svg>`;
  const svgMapPin2 = `<svg class="btn-icon" aria-hidden="true" focusable="false"><use href="/assets/icons/icons.svg#icon-map-pin"></use></svg>`;
  const ticketBtn = zoo.asoview_url
    ? `<a class="zoo-link zoo-link--ticket"
           href="${esc(zoo.asoview_url)}"
           target="_blank" rel="noopener sponsored"
           data-link-type="ticket"
           data-zoo-name="${esc(zoo.db_name)}">
        🎟️ チケットを事前予約 <small class="zoo-link__pr">広告</small>
      </a>`
    : '';
  const officialBtn = zoo.official_url
    ? `<a class="zoo-link zoo-link--official"
           href="${esc(zoo.official_url)}"
           target="_blank" rel="noopener noreferrer"
           data-link-type="official"
           data-zoo-name="${esc(zoo.db_name)}">
        ${svgMapPin2} 公式サイトはこちら
      </a>`
    : '';

  // 宿泊（アゴダ）。チケットと同じ場所に並べ、広告が1ページ1か所に収まるようにする
  const hotel = hotelLink(zoo.db_name);
  const hotelBtn = hotel
    ? `<a class="zoo-link zoo-link--official"
           href="${esc(hotel.href)}"
           target="_blank" rel="noopener sponsored"
           data-link-type="hotel"
           data-zoo-name="${esc(zoo.db_name)}">
        🏨 ${esc(hotel.label)}の宿を探す（アゴダ） <small class="zoo-link__pr" style="white-space:nowrap;flex-shrink:0;">広告</small>
      </a>`
    : '';

  const babiesGrid = count > 0
    ? `<div class="baby-grid">${zooBabies.map(b => zooBabyCardHtml(b, slugMap)).join('')}</div>`
    : `<div class="empty-state">
         <p class="empty-state__title">現在、${esc(zoo.name)}の赤ちゃん情報はありません</p>
         <p class="empty-state__desc">また新しい情報が入り次第掲載します。</p>
       </div>`;

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(zooBabies), title, desc, canonical, jsonLd, extraJsonLd: zooExtraJsonLd, robots: isThinZoo ? 'noindex,follow' : undefined })}
<body class="theme">
${siteHeader()}
${siteNav('/zoos/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/zoos/">動物園一覧</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">${esc(zoo.name)}</span>
  </nav>

  <section class="zoo-hero">
    <div class="zoo-hero__emoji" aria-hidden="true">${zoo.hero_emoji || '🏛️'}</div>
    <div class="zoo-hero__body">
      <p class="zoo-hero__region">${esc(zoo.prefecture)} ${esc(zoo.city)}</p>
      <h1 class="zoo-hero__title">${esc(zoo.name)}の赤ちゃん動物</h1>
      <p class="zoo-hero__count">現在 <strong>${count}</strong> 頭の赤ちゃんが暮らしています${count > 0 ? `（\u{1F7E2} 公開中 ${pubBabies.length}頭${preBabies.length ? ` ・ \u{1F7E1} 公開前 ${preBabies.length}頭` : ''}）` : ''}</p>
    </div>
  </section>

  ${guideHtml(guide)}

  ${zooEvents ? `<section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">これからの予定</h2>
    <ul style="list-style:none;padding:0;margin:0;">${zooEvents}</ul>
  </section>` : ''}

  ${count > 0 ? `
  <section class="card zoo-section" aria-labelledby="zoo-status-title">
    <header class="panel-head">
      <div class="panel-icon" aria-hidden="true"><svg class="panel-icon__svg" focusable="false"><use href="/assets/icons/icons.svg#icon-info"></use></svg></div>
      <div>
        <h2 id="zoo-status-title" class="panel-title">いま会える？公開状況まとめ</h2>
        <p class="panel-desc">来園前チェック用の早見表</p>
      </div>
    </header>
    <ul style="margin:.3rem 0 0;padding:0 0 0 1.1rem;line-height:2;">
      ${zooBabies.map(b => `<li><a href="/babies/${esc(slugMap?.get(b.id) || b.id)}/" style="font-weight:700;text-decoration:none;color:inherit;">${esc(displayBabyName(b))}</a>（${esc(b.species || '種別調査中')}）: ${zooStatusText(b)}${b.visit && b.visit.checked ? `<small style="opacity:.7;">（${fmtMonthDay(b.visit.checked)}確認）</small>` : ''}</li>`).join('')}
    </ul>
    <p style="margin:.7rem 0 0;font-size:.82rem;opacity:.75;">体調・天候・季節で展示時間や場所が変わることがあります。おでかけ前に公式サイトで当日の状況をご確認ください。</p>
  </section>` : ''}

  ${zoo.description ? `
  <section class="card zoo-section">
    <header class="panel-head">
      <div class="panel-icon" aria-hidden="true"><svg class="panel-icon__svg" focusable="false"><use href="/assets/icons/icons.svg#icon-pencil"></use></svg></div>
      <div>
        <h2 class="panel-title">${esc(zoo.name)}について</h2>
      </div>
    </header>
    <p class="zoo-desc">${esc(zoo.description)}</p>
  </section>` : ''}

  ${zooStoryHtml(zoo, zooBabies)}

  <section class="card zoo-section" aria-labelledby="zoo-babies-title">
    <header class="panel-head">
      <div class="panel-icon" aria-hidden="true"><svg class="panel-icon__svg" focusable="false"><use href="/assets/icons/icons.svg#icon-paw"></use></svg></div>
      <div>
        <h2 id="zoo-babies-title" class="panel-title">${esc(zoo.name)}の赤ちゃん一覧</h2>
        <p class="panel-desc">${count}頭の赤ちゃん</p>
      </div>
    </header>
    ${babiesGrid}
  </section>

  ${isThinZoo ? `<section class="card zoo-section">
    <header class="panel-head">
      <div class="panel-icon" aria-hidden="true"><svg class="panel-icon__svg" focusable="false"><use href="/assets/icons/icons.svg#icon-paw"></use></svg></div>
      <div>
        <h2 class="panel-title">他の動物園・動物の赤ちゃんを探す</h2>
        <p class="panel-desc">${esc(zoo.name)}の赤ちゃん情報は入り次第掲載します。今会える赤ちゃんはこちら。</p>
      </div>
    </header>
    <p style="display:flex;flex-wrap:wrap;gap:0.6rem;margin:0;">
      <a class="dbb-cta" href="/zoos/">動物園一覧から探す →</a>
      <a class="dbb-cta" href="/babies/">今いる赤ちゃんを見る →</a>
      <a class="dbb-cta" href="/species/">動物の種類から探す →</a>
    </p>
  </section>` : ''}

  <section class="card zoo-section" aria-labelledby="zoo-info-title">
    <header class="panel-head">
      <div class="panel-icon" aria-hidden="true"><svg class="panel-icon__svg" focusable="false"><use href="/assets/icons/icons.svg#icon-info"></use></svg></div>
      <div>
        <h2 id="zoo-info-title" class="panel-title">基本情報・アクセス</h2>
      </div>
    </header>
    <dl class="zoo-info">
      ${zoo.address ? `<div class="zoo-info__row"><dt>📍 住所</dt><dd>${esc(zoo.address)}</dd></div>` : ''}
      ${zoo.nearest_station ? `<div class="zoo-info__row"><dt>🚃 アクセス</dt><dd>${esc(zoo.nearest_station).replace(/\n/g, '<br>')}</dd></div>` : ''}
      ${zoo.hours ? `<div class="zoo-info__row"><dt>🕘 営業時間</dt><dd>${esc(zoo.hours).replace(/\n/g, '<br>')}</dd></div>` : ''}
      ${zoo.closed_days ? `<div class="zoo-info__row"><dt>📅 休園日</dt><dd>${esc(zoo.closed_days)}</dd></div>` : ''}
      ${zoo.fees ? `<div class="zoo-info__row"><dt>💴 入園料</dt><dd>${esc(zoo.fees).replace(/\n/g, '<br>')}</dd></div>` : ''}
    </dl>
    <div class="zoo-links">
      ${ticketBtn}
      ${hotelBtn}
      ${officialBtn}
    </div>
    ${zoo.asoview_url ? '<p class="zoo-link__note">アソビュー（正規取扱）｜お支払額は当日窓口と変わりません</p>' : ''}
  </section>

  <div class="ssg-detail__actions">
    <a class="btn" href="/zoos/">← 動物園一覧へ戻る</a>
  </div>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
<script>
  window.addEventListener('load', function () {
    if (typeof gtag === 'function') {
      gtag('event', 'zoo_view', {
        zoo_name: '${esc(zoo.db_name)}',
        zoo_slug: '${esc(zoo.slug)}',
        baby_count: ${count},
      });
    }
  });
</script>
</body>
</html>`;
}

// 日本動物園水族館協会（JAZA）の正会員数。https://www.jaza.jp/about-jaza/structure で確認（年1回は見直す）
const JAZA_COUNT = { zoos: 92, aquariums: 49, asOf: '2026年10月20日', url: 'https://www.jaza.jp/about-jaza/structure' };

/**
 * 動物園一覧ページ HTML（都道府県別）
 */
function zooIndexHtml(babies) {
  const groups = groupByPrefecture(ZOOS);
  const countByDbName = new Map();
  for (const b of babies) {
    if (!b.zoo_name) continue;
    countByDbName.set(b.zoo_name, (countByDbName.get(b.zoo_name) || 0) + 1);
  }

  const title = `日本の動物園一覧と数｜全国${ZOOS.length}園を都道府県別に紹介 | どうベビ`;
  const desc = `日本に動物園はいくつある？ 日本動物園水族館協会（JAZA）に加盟する動物園は${JAZA_COUNT.zoos}園です（${JAZA_COUNT.asOf}現在）。どうベビに載っている全国${ZOOS.length}園を、都道府県別の一覧と、いる赤ちゃんの数で紹介します。`;
  const prefTop = [...groups].sort((a, b) => b.zoos.length - a.zoos.length);
  const maxPrefs = prefTop.filter(g => g.zoos.length === prefTop[0].zoos.length).map(g => g.prefecture).join('・');
  const freeZoos = ZOOS.filter(z => /^(入園)?無料/.test(z.fees || '') && !/長期休園/.test(z.closed_days || '')).map(z => z.name);
  const faq = [
    { q: '日本に動物園はいくつありますか？', a: `日本動物園水族館協会（JAZA）に加盟している動物園は${JAZA_COUNT.zoos}園、水族館は${JAZA_COUNT.aquariums}館で、合わせて${JAZA_COUNT.zoos + JAZA_COUNT.aquariums}園館です（${JAZA_COUNT.asOf}現在）。加盟していない動物園もあるため、実際の数はこれより多くなります。` },
    { q: 'このページには何園載っていますか？', a: `赤ちゃんの情報を調べている${ZOOS.length}園を、${groups.length}都道府県に分けて載せています。いちばん多いのは${maxPrefs}の${prefTop[0].zoos.length}園です。日本の動物園すべての一覧ではありません。` },
    ...(freeZoos.length ? [{ q: '無料で入れる動物園はありますか？', a: `このページに載っている園では、${freeZoos.join('、')}が入園無料です。休園日や最新の料金は、お出かけ前に公式サイトで確認してください。` }] : []),
  ];
  const canonical = `${SITE_BASE}/zoos/`;
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: '日本の動物園一覧',
    description: desc,
    url: canonical,
  });
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })),
  });

  const prefSlug = pref => pref.replace(/[都道府県]/g, '').replace(/\s/g, '');

  const sections = groups.map(g => {
    const cards = g.zoos.map(z => {
      const n = countByDbName.get(z.db_name) || 0;
      return `<a class="zoo-card" href="/zoos/${esc(z.slug)}/">
        <div class="zoo-card__emoji" aria-hidden="true">${z.hero_emoji || '🏛️'}</div>
        <div class="zoo-card__body">
          <p class="zoo-card__region">${esc(z.city)}</p>
          <h3 class="zoo-card__name">${esc(z.name)}</h3>
          <span class="zoo-card__badge${n > 0 ? ' zoo-card__badge--active' : ''}">🐣 赤ちゃん ${n}頭</span>
        </div>
      </a>`;
    }).join('');
    return `<section class="zoo-prefecture" id="pref-${prefSlug(g.prefecture)}">
      <h2 class="zoo-prefecture__title">${esc(g.prefecture)}</h2>
      <div class="zoo-card-grid">${cards}</div>
    </section>`;
  }).join('');

  const jumpLinks = groups.map(g =>
    `<a class="zoo-jump__link" href="#pref-${prefSlug(g.prefecture)}">${esc(g.prefecture)}</a>`
  ).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, canonical, jsonLd, extraJsonLd: `<script type="application/ld+json">${faqLd}</script>` })}
<body class="theme">
${siteHeader()}
${siteNav('/zoos/')}
<main class="container" id="main">

  <section class="page-hero">
    <h1 class="page-title">日本の動物園一覧（都道府県別）</h1>
    <p class="page-subtitle">全国 ${ZOOS.length} 園の動物園を掲載中</p>
    <p style="text-align:center;margin:.6rem 0 0;"><a class="dbb-cta" href="/area/">地域・エリアから赤ちゃんを探す →</a></p>
  </section>

  <p style="margin:1rem 0;line-height:1.8;">日本動物園水族館協会（JAZA）に加盟している動物園は、全国に<strong>${JAZA_COUNT.zoos}園</strong>あります（${JAZA_COUNT.asOf}現在、<a href="${JAZA_COUNT.url}" target="_blank" rel="noopener" style="color:#0a7a5c;">JAZAの発表</a>）。このページでは、どうベビが赤ちゃんの情報を調べている${ZOOS.length}園を都道府県別に並べています。</p>

  <nav class="zoo-jump" aria-label="都道府県ジャンプ">
    ${jumpLinks}
  </nav>

  ${sections}

  <section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">\u{2753} 日本の動物園 よくある質問</h2>
    ${faq.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>

  ${genericAsoviewCta()}
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// ─── 赤ちゃん一覧ページ（SSG） ──────────────────────────────────────

/**
 * /babies/index.html — クローラー向けに最大48件を事前レンダリング
 * 通常ユーザーはJS（babies.js）が最新データで上書きするため動的体験は維持される
 */
function babiesIndexHtml(babies, slugMap = null) {
  const preview = DBBTile.sortPhotoFirst(babies).slice(0, 48);
  const total   = babies.length;

  const title    = `赤ちゃん一覧（全${total}頭）| どうベビ`;
  const desc     = `日本の動物園にいる赤ちゃん動物を一覧表示。現在${total}頭を掲載中。名前・種・誕生日・所属動物園で検索できます。`;
  const canonical = `${SITE_BASE}/babies/`;
  const jsonLd   = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: '赤ちゃん一覧',
    description: desc,
    url: canonical,
    numberOfItems: total,
  });

  const cards = preview.map(b => {
    const name    = displayBabyName(b);
    const heading = babyCardHeading(b);
    const species = b.species || '不明';
    const zoo     = b.zoo_name || '園情報なし';
    const a       = calcAgeYears(b.birthday);
    const date    = fmtBirthdayYMD(b.birthday);
    const bSlug   = slugMap?.get(b.id) || b.id;
    const { thumb, thumbCls } = cardThumbParts(b, displayBabyName(b));
    return `<div class="baby-card baby-card--v2">
        <a class="dbb-bc" role="listitem" href="/babies/${esc(bSlug)}/" aria-label="${esc(name)}（${esc(species)}、${esc(zoo)}）の詳細">
          <div class="${thumbCls}">${thumb}${a != null ? `<div class="dbb-bc__age">${a}歳</div>` : ''}</div>
          <div class="dbb-bc__body">
            <div class="dbb-bc__name">${esc(heading)}</div>
            <div class="dbb-bc__species">${esc(species)}</div>
            <div class="dbb-bc__zoo">📍 ${esc(zoo)}</div>
            <div class="dbb-bc__bday">🎂 ${esc(date)}</div>
            <div class="dbb-bc__status">${displayStatusBadge(b.display_status)}${namingBadgeHtml(b)}</div>
          </div>
        </a>
      </div>`;
  }).join('\n      ');

  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:url" content="${esc(canonical)}" />
  <meta property="og:image" content="${SITE_BASE}/assets/img/og.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <link rel="canonical" href="${esc(canonical)}" />
  <link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml" />
  <meta name="google-site-verification" content="yqP_OZz3Qm_iPw3wLSlhofOmYHwrFf3CyU7psadeE-U" />
  <meta name="google-adsense-account" content="ca-pub-7279120932069417">
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;600;700&display=swap" />
  <link rel="stylesheet" href="/assets/css/style.css" />
  <script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script>
  <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${GA_ID}');</script>
  ${ADSENSE_SCRIPT_ENABLED ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>` : ''}
  <script type="application/ld+json">${jsonLd}</script>
</head>
<body class="theme" data-page-size="12">
${siteHeader()}
${siteNav('/babies/')}
<main class="container">
  <section class="page-hero"><h1 class="page-title">赤ちゃん一覧 ― いま会いに行ける</h1></section>

  <div id="controls" class="controls sticky" role="region" aria-label="検索と絞り込み">
    <input id="q" type="search" placeholder="名前・動物・動物園・県名で検索" aria-label="名前・動物種・動物園・都道府県で検索">
    <select id="zoo" aria-label="都道府県・動物園で絞り込み"><option value="">すべての地域・動物園</option></select>
    <select id="sort" aria-label="並び替え">
      <option value="desc" selected>誕生日が新しい順</option>
      <option value="asc">誕生日が古い順</option>
      <option value="near">誕生日が近い順</option>
    </select>
  </div>

  <div class="age-filter segmented" role="radiogroup" aria-label="年齢で絞り込み">
    <button type="button" class="segmented__btn is-selected" data-age="" aria-checked="true" role="radio">すべて</button>
    <button type="button" class="segmented__btn" data-age="0" aria-checked="false" role="radio">0歳</button>
    <button type="button" class="segmented__btn" data-age="1" aria-checked="false" role="radio">1歳</button>
    <button type="button" class="segmented__btn" data-age="2" aria-checked="false" role="radio">2歳</button>
    <button type="button" class="segmented__btn" data-age="3" aria-checked="false" role="radio">3歳</button>
  </div>

  <!-- SSG事前レンダリング: JS読み込み後は babies.js が最新データで上書き -->
  <p id="count" class="list-count" role="status"></p>
  <div id="skeleton-babies" class="baby-grid" aria-hidden="true" style="display:none"></div>
  <div id="error" role="alert" style="display:none"></div>
  <div id="list" class="baby-grid" aria-live="polite" data-ssg-count="${preview.length}">
    ${cards}
  </div>
  <div id="empty" style="display:none;">
    <div class="empty-state">
      <p class="empty-state__title">赤ちゃんが見つかりませんでした</p>
      <p class="empty-state__desc">検索条件を変えて試してみてください</p>
      <button id="reset" class="dbb-mtab is-on" type="button">条件をクリアして全員を見る</button>
    </div>
  </div>
  <div class="more-wrap"><button id="more" type="button" style="display:none;">もっと読む</button></div>

  ${genericAsoviewCta()}
</main>
${siteFooter()}
<script defer src="/assets/js/app.js"></script>
<script defer src="/assets/js/babies.js"></script>
<script defer src="/assets/js/analytics.js"></script>
<script src="https://cdn.jsdelivr.net/npm/twemoji@14.0.2/dist/twemoji.min.js" crossorigin="anonymous"></script>
<script>document.addEventListener('DOMContentLoaded',function(){if(window.twemoji)twemoji.parse(document.body,{folder:'svg',ext:'.svg',base:'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/'});});</script>
</body>
</html>`;
}

// ─── ニュース一覧ページ（SSG） ──────────────────────────────────────

/**
 * /news/index.html — クローラー向けに最大36件を事前レンダリング
 */
function newsIndexHtml(newsItems) {
  const preview = newsItems.slice(0, 36);
  const total   = newsItems.length;

  const title    = `ニュース一覧（${total}件）| どうベビ`;
  const desc     = `日本の動物園の赤ちゃん動物ニュースを一覧でチェック。公式サイト・ブログ・YouTubeなどをまとめて表示します。現在${total}件掲載中。`;
  const canonical = `${SITE_BASE}/news/`;
  const jsonLd   = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'ニュース一覧',
    description: desc,
    url: canonical,
    numberOfItems: total,
  });

  const fmtShort = iso => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('ja-JP', { month: '2-digit', day: '2-digit' });
  };

  const cards = preview.map(item => {
    const thumbHtml = item.thumbnail_url
      ? `<img src="${esc(item.thumbnail_url)}" alt="" loading="lazy" decoding="async">`
      : '';
    const date = fmtShort(item.published_at);
    return `<a class="news-card" href="${esc(item.url || '#')}" target="_blank" rel="noopener noreferrer">
        <div class="thumb">${thumbHtml}</div>
        <div class="pad">
          <div class="title">${esc(cleanNewsTitle(item.title))} <span class="dbb-ext" aria-hidden="true">↗</span></div>
          <div class="meta">
            <span>${esc(date)}</span>
            ${item.source_name ? `<span class="dot"></span><span>${esc(item.source_name)}</span>` : ''}
          </div>
        </div>
      </a>`;
  }).join('\n      ');

  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex,follow" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:url" content="${esc(canonical)}" />
  <meta property="og:image" content="${SITE_BASE}/assets/img/og.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <link rel="canonical" href="${esc(canonical)}" />
  <link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml" />
  <meta name="google-site-verification" content="yqP_OZz3Qm_iPw3wLSlhofOmYHwrFf3CyU7psadeE-U" />
  <meta name="google-adsense-account" content="ca-pub-7279120932069417">
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;600;700&display=swap" />
  <link rel="stylesheet" href="/assets/css/style.css" />
  <script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script>
  <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${GA_ID}');</script>
  <script type="application/ld+json">${jsonLd}</script>
</head>
<body class="theme" data-news-v2="1" data-page-size="12">
${siteHeader()}
${siteNav('/news/')}
<main class="container">
  <section class="page-hero"><h1 class="page-title">ニュース一覧</h1></section>

  <div class="controls sticky" role="region" aria-label="検索と絞り込み">
    <input id="q" type="search" placeholder="タイトル / ソース名で検索">
    <select id="source">
      <option value="">すべてのソース</option>
      <option value="YouTube">YouTube</option>
      <option value="blog">ブログ/ニュース</option>
      <option value="公式記事">公式記事（このサイト）</option>
    </select>
    <select id="sort"><option value="desc" selected>新着順</option><option value="asc">古い順</option></select>
  </div>

  <!-- SSG事前レンダリング: JS読み込み後は news.js が最新データで上書き -->
  <div id="skeleton-news" class="news-grid" aria-hidden="true" style="display:none"></div>
  <div id="error" role="alert" style="display:none"></div>
  <div id="list" class="news-grid" aria-live="polite" data-ssg-count="${preview.length}">
    ${cards}
  </div>
  <div id="empty" style="display:none;">
    <div class="empty-state">
      <p class="empty-state__title">ニュースが見つかりませんでした</p>
      <p class="empty-state__desc">検索条件を変えて試してみてください</p>
    </div>
  </div>
  <div class="more-wrap"><button id="more" type="button">もっと読む</button></div>
</main>
${siteFooter()}
<script defer src="/assets/js/app.js"></script>
<script defer src="/assets/js/news.js"></script>
<script defer src="/assets/js/analytics.js"></script>
<script src="https://cdn.jsdelivr.net/npm/twemoji@14.0.2/dist/twemoji.min.js" crossorigin="anonymous"></script>
<script>document.addEventListener('DOMContentLoaded',function(){if(window.twemoji)twemoji.parse(document.body,{folder:'svg',ext:'.svg',base:'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/'});});</script>
</body>
</html>`;
}




// ─── 動物種別ページ（SSG） ──────────────────────────────────────

/** 種類ページを検索対象にするか（robots とサイトマップで同じ判定を使う） */
function isSpeciesIndexable(species, babies) {
  if (!SPECIES_INFO[species]) return false;
  if (SPECIES_GUIDES[species]?.forceIndex) return true;
  return recentBabies(babies.filter(b => b.species === species)).length >= MIN_RECENT_FOR_HUB_INDEX;
}

/** 手書きガイド（page-guides.js）の題名・説明文。なければ null */
function guideHead(guide) {
  const h = guide && guide.heads.find(x => guideActive(x, jstToday()));
  return h ? { title: h.title(currentYearJst()), desc: h.desc } : null;
}

/** 手書きガイドの本文（会える時間・場所・予定） */
function guideHtml(guide) {
  if (!guide) return '';
  const on = list => list.filter(x => guideActive(x, jstToday()));
  const zooLink = name => {
    const z = name && ZOOS.find(x => x.db_name === name || x.name === name);
    return z ? `<a href="/zoos/${esc(z.slug)}/" style="color:#0a7a5c;">${esc(name)}</a>` : esc(name || '');
  };
  const events = on(guide.events);
  return `<section style="margin:1.5rem 0;">
    ${on(guide.lead).map(x => `<p style="margin:0 0 .8rem;line-height:1.8;">${esc(x.text)}</p>`).join('')}
    <h2 style="font-size:1.2rem;margin:1.2rem 0 .8rem;">${esc(guide.rowsTitle)}</h2>
    <ul style="list-style:none;padding:0;margin:0;">${on(guide.rows).map(x => `
      <li style="margin:0 0 .7rem;padding:.9rem 1rem;background:#fff;border:1px solid #d6efe4;border-radius:12px;line-height:1.7;">
        <div style="font-weight:700;">${esc(x.name)}</div>
        ${x.zoo ? `<div>${zooLink(x.zoo)}</div>` : ''}
        <div><strong style="color:#0a7a5c;">${esc(x.when)}</strong></div>
        ${x.where ? `<div>${esc(x.where)}</div>` : ''}
        <div style="font-size:.9rem;color:#4d655b;">${esc(x.note)} <a href="${esc(x.source)}" target="_blank" rel="noopener" data-link-type="official" style="color:#0a7a5c;">${esc(x.sourceLabel || '公式発表')}</a></div>
      </li>`).join('')}
    </ul>
    ${events.length ? `<h2 style="font-size:1.2rem;margin:1.2rem 0 .6rem;">これからの予定</h2>
    <ul style="margin:0;padding-left:1.2rem;line-height:1.9;">${events.map(x => `<li><strong>${esc(x.when)}</strong> ${esc(x.text)}</li>`).join('')}</ul>` : ''}
    <p style="margin:.8rem 0 0;font-size:.82rem;color:#4d655b;">${esc(fmtBirthdayYMD(guide.checked))}に公式発表で確認。体調や天候で変わることがあるので、お出かけ前に各園の公式サイトを見てください。</p>
  </section>`;
}

function speciesHtml(species, babies, slugMap) {
  const guide = SPECIES_GUIDES[species] || null;
  const indexable = isSpeciesIndexable(species, babies);
  const info = SPECIES_INFO[species] || null;
  const otherSpecies = [...new Set(babies.map(b => b.species).filter(s => s && s !== species))].sort().slice(0, 12);
  const otherSpeciesLinks = otherSpecies.length ? `<section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">\u{1F43E} ほかの動物の赤ちゃんも見る</h2>
    <div style="display:flex;flex-wrap:wrap;gap:.5rem;">${otherSpecies.map(s => `<a href="/species/${esc(s)}/" style="display:inline-block;padding:.35rem .8rem;background:#f0f7f4;border-radius:999px;font-size:.9rem;color:#0a7a5c;text-decoration:none;">${esc(s)}</a>`).join('')}</div>
    <p style="margin:1rem 0 0;font-size:.95rem;">${species === 'レッサーパンダ' ? '<a href="/specials/red-panda/">レッサーパンダの赤ちゃん特集</a> ・ ' : ''}${(SINGLE_SPECIES_SPECIALS.find(c => c.species === species) ? `<a href="/specials/${SINGLE_SPECIES_SPECIALS.find(c => c.species === species).slug}/">${species}の赤ちゃん特集</a> ・ ` : '')}<a href="/specials/endangered/">絶滅危惧種の赤ちゃん特集</a> ・ <a href="/species/">すべての種を見る</a></p>
  </section>` : '';
  // ガイドのあるページでは、名前も誕生日も分からない登録（重複の疑いがある）を載せない
  const speciesBabies = babies.filter(b => b.species === species && !(guide && !b.birthday && displayBabyName(b) === PROVISIONAL_BABY_NAME));
  const count = speciesBabies.length;
  const sampleList  = speciesBabies.map(b => displayBabyName(b)).filter(n => n && n !== PROVISIONAL_BABY_NAME).slice(0, 3);
  const sampleNames = sampleList.join('・');
  const sampleLead  = sampleNames ? `${sampleNames}${count > sampleList.length ? 'など' : ''}` : '';
  const allZooCount = new Set(speciesBabies.map(b => b.zoo_name).filter(Boolean)).size;
  // 「会える」と書く園は、公開前・展示休止中・移動ずみ・亡くなった子だけの園を除いて数える
  const meetable = speciesBabies.filter(b => !['pre', 'paused'].includes(b.display_status) && !isGone(b));
  const zooSet = new Set(meetable.map(b => b.zoo_name).filter(Boolean));
  const slug = encodeURI(species);  // 日本語URL用（% は二重エンコード防止のため使わない）

  const gHead = guideHead(guide);
  // 年明けからしばらくは今年生まれが少ないので、去年生まれの子がいることも題名に入れる
  const thisYear = Number(currentYearJst());
  const bornIn = y => meetable.filter(b => (b.birthday || '').startsWith(String(y)));
  const lastYearZoos = new Set(bornIn(thisYear - 1).map(b => b.zoo_name).filter(Boolean)).size;
  const title = gHead ? gHead.title
    : !zooSet.size ? `${species}の赤ちゃん ${thisYear}｜最新の公開情報 | どうベビ`
    : lastYearZoos && bornIn(thisYear).length < bornIn(thisYear - 1).length
      ? `${species}の赤ちゃん ${thisYear}｜${thisYear - 1}年生まれに会える動物園${lastYearZoos}園 | どうベビ`
      : `${species}の赤ちゃん ${thisYear}｜会える動物園${zooSet.size}園${count}頭【最新】 | どうベビ`;
  const desc = gHead ? gHead.desc : (count > 0
    ? `動物園にいる${species}の赤ちゃんをまとめて紹介。${sampleLead}${count}頭が全国${allZooCount}園で暮らしています。${info ? info.desc.slice(0, 80) + '…' : ''}`
    : `${species}の赤ちゃんを動物園で探す。${info ? info.desc.slice(0, 140) + '…' : ''}`
  ).slice(0, 160);
  const canonical = `${SITE_BASE}/species/${slug}/`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `${species}の赤ちゃん`,
    description: desc,
    url: canonical,
    image: `${SITE_BASE}/assets/img/og.png`,
    inLanguage: 'ja',
    isPartOf: { '@type': 'WebSite', name: 'どうベビ', url: SITE_BASE },
    about: {
      '@type': 'Animal',
      name: species,
      description: info ? info.desc : `${species}の赤ちゃん情報`,
    },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: speciesBabies.length,
      itemListElement: speciesBabies.map((b, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        url: `${SITE_BASE}/babies/${slugMap?.get(b.id) || b.id}/`,
        name: b.name || species,
      })),
    },
  });

  // 見頃（在籍個体の月齢から動的生成）
  const datedBabies = speciesBabies.filter(b => b.birthday).sort((a, b) => b.birthday.localeCompare(a.birthday));
  const youngest = datedBabies[0];
  const viewingAnswer = youngest
    ? `最も新しい${species}の赤ちゃんは${youngest.zoo_name ? youngest.zoo_name + 'の' : ''}「${youngest.name || '赤ちゃん'}」（${ageText(youngest.birthday)}）です。`
    : '';

  // FAQ項目（JSON-LD と 画面表示で共用）
  const faqItems = [
    {
      q: `${species}の赤ちゃんはどこの動物園で会えますか？`,
      a: zooSet.size > 0
        ? `現在、${species}の赤ちゃんは全国${zooSet.size}園で会えます。${Array.from(zooSet).slice(0, 5).join('・')}${zooSet.size > 5 ? 'など' : ''}で飼育されています。`
        : count > 0 ? `いま公開中の${species}の赤ちゃんは確認できていません。公開前や展示休止中の子は、このページの一覧で紹介しています。`
        : `現在、${species}の赤ちゃんの登録はありません。新しい情報が入り次第このページで掲載します。`,
    },
    ...(guide ? guide.faq.filter(x => guideActive(x, jstToday())) : [
    ...(viewingAnswer ? [{ q: `${species}の赤ちゃんの見頃はいつですか？`, a: viewingAnswer }] : []),
    ...(info ? [{ q: `${species}はどんな動物ですか？`, a: info.desc }] : []),
    ...(info ? [{ q: `${species}の保全状況（IUCN）はどうなっていますか？`, a: `${species}は IUCN レッドリストで「${info.iucn}」に指定されています。` }] : []),
    ...(info && /CR|EN|VU|NT/.test(info.iucn || '') ? [{ q: `${species}は絶滅危惧種ですか？`, a: `はい。${species}はIUCNレッドリストで「${info.iucn}」に指定されている絶滅危惧種です。生息地の減少などにより野生での数が減っており、動物園での飼育・繁殖が種の保全に役立っています。` }] : []),
    ]),
    ...(SPECIES_LIFESPAN[species] ? [{ q: `${species}の寿命はどのくらいですか？`, a: SPECIES_LIFESPAN[species] }] : []),
  ];

  const speciesFaqLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map(it => ({
      '@type': 'Question',
      name: it.q,
      acceptedAnswer: { '@type': 'Answer', text: it.a },
    })),
  });

  const visibleFaqHtml = `<section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">\u{2753} ${esc(species)}の赤ちゃん よくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;

  const speciesExtraJsonLd = `<script type="application/ld+json">${speciesFaqLd}</script>`;

  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '動物種別', item: `${SITE_BASE}/species/` },
      { '@type': 'ListItem', position: 3, name: species, item: canonical },
    ],
  });

  const cards = speciesBabies.map(b => zooBabyCardHtml(b, slugMap)).join('');
  const zoosList = Array.from(zooSet).sort().map(zn => {
    const z = ZOOS.find(x => x.db_name === zn);
    if (!z) return `<li>${esc(zn)}</li>`;
    return `<li><a href="/zoos/${esc(z.slug)}/">${esc(z.name)}</a></li>`;
  }).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(speciesBabies) || ogSpeciesCard(species), title, desc, canonical, jsonLd, extraJsonLd: speciesExtraJsonLd, robots: indexable ? undefined : 'noindex,follow' })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/babies/')}
<main class="container" id="main">
  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/species/">動物種別</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">${esc(species)}</span>
  </nav>
  <section class="page-hero">
    <h1 class="page-title">${esc(species)}の赤ちゃん</h1>
    <p class="page-subtitle">${zooSet.size ? `${guide ? '赤ちゃんは' : `${count}頭・`}${zooSet.size}園で会える` : `${count}頭を紹介`}</p>
  </section>

  ${guideHtml(guide)}

  ${info ? `<section class="species-info" style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;">
    <p style="margin:0 0 0.5rem;font-size:0.9rem;color:#666;">🌿 IUCNレッドリスト: <strong>${esc(info.iucn)}</strong></p>
    <p style="margin:0;line-height:1.7;">${esc(info.desc)}</p>
  </section>` : ''}

  <section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">🐣 ${esc(species)}の赤ちゃん一覧</h2>
    <div class="baby-grid">${cards || '<p>現在登録された赤ちゃん情報はありません。</p>'}</div>
  </section>

  ${zoosList ? `<section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">🏛️ ${esc(species)}に会える動物園</h2>
    <ul style="list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0.5rem;">${zoosList}</ul>
  </section>` : ''}

  ${visibleFaqHtml}

  ${indexable ? zooTicketSection(speciesBabies, 3) : ''}

  ${otherSpeciesLinks}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// ─── 地域（エリア）別ハブ（SSG） PROP-20260607-03 検索需要ハブ ──────────
const REGIONS = [
  ['北海道', ['北海道']],
  ['東北', ['青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県']],
  ['関東', ['茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県']],
  ['中部', ['新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県']],
  ['近畿', ['三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県']],
  ['中国', ['鳥取県', '島根県', '岡山県', '広島県', '山口県']],
  ['四国', ['徳島県', '香川県', '愛媛県', '高知県']],
  ['九州・沖縄', ['福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県']],
];

// 最近生まれた赤ちゃん 新着枠（PROP-20260608-03 ① インデックス促進：ハブから新規ページへ到達性を確保）
function recentBabiesSection(babies, slugMap, n = 8) {
  const recent = DBBTile.sortPhotoFirst([...babies].filter(b => b.birthday).sort((a, b) => b.birthday.localeCompare(a.birthday))).slice(0, n);
  if (!recent.length) return '';
  const cards = recent.map(b => zooBabyCardHtml(b, slugMap)).join('');
  return `<section style="margin:1.5rem 0;">
    <div style="display:flex;align-items:baseline;justify-content:space-between;gap:1rem;margin:0 0 1rem;">
      <h2 style="font-size:1.2rem;margin:0;">\u{1F195} 最近生まれた赤ちゃん</h2>
      <a href="/babies/" style="color:#0a7a5c;text-decoration:none;font-size:.9rem;white-space:nowrap;">もっと見る ›</a>
    </div>
    <div class="baby-grid">${cards}</div>
  </section>`;
}

function areaRegionData(babies) {
  const prefRegion = {};
  REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { prefRegion[p] = rn; }));
  const regionMap = new Map();
  for (const b of babies) {
    const rn = prefRegion[b.prefecture];
    if (!rn || !b.zoo_name) continue;
    if (!regionMap.has(rn)) regionMap.set(rn, new Map());
    const zm = regionMap.get(rn);
    if (!zm.has(b.zoo_name)) zm.set(b.zoo_name, { pref: b.prefecture, babies: [] });
    zm.get(b.zoo_name).babies.push(b);
  }
  const order = REGIONS.map(([rn]) => rn).filter(rn => regionMap.has(rn));
  return { regionMap, order };
}

function areaZooBlocks(zm, slugMap) {
  const zooSlug = (name) => { const z = ZOOS.find(x => x.db_name === name); return z ? z.slug : null; };
  const zoos = [...zm.entries()].sort((a, b) => b[1].babies.length - a[1].babies.length);
  return zoos.map(([zname, x]) => {
    const slug = zooSlug(zname);
    const head = slug
      ? `<a href="/zoos/${esc(slug)}/" style="font-weight:700;color:#0a7a5c;text-decoration:none;">${esc(zname)}</a>`
      : `<span style="font-weight:700;">${esc(zname)}</span>`;
    const cards = x.babies.map(b => zooBabyCardHtml(b, slugMap)).join('');
    return `<div style="margin:0 0 1.4rem;">
      <div style="margin-bottom:.5rem;">${head} <span style="color:#888;font-size:.85rem;">${esc(x.pref)}・${x.babies.length}頭</span></div>
      <div class="baby-grid">${cards}</div>
    </div>`;
  }).join('');
}

// ─── PROP-20260609-01 おでかけハブ：公開ステータス/名前募集 ─────────────
// 注: public_date / naming_url / naming_deadline はDB追加後、babies系のselectにも
//     列を追記すると自動で反映される（未populate時は undefined で安全にフォールバック）。
function areaMiniStatus(b) {
  if (namingOpen(b)) return ' <span class="pill" style="background:#efeafe;color:#5a45c8;font-size:.68rem;padding:.08rem .42rem;">✏️ 名前募集中</span>';
  if (b && b.display_status === 'pre') return ' <span class="pill" style="background:#fff4d6;color:#8a6d00;font-size:.68rem;padding:.08rem .42rem;">\u{1F7E1} 公開前</span>';
  return '';
}
function areaBabyHref(b, slugMap) { return `/babies/${esc((slugMap && slugMap.get(b.id)) || b.id)}/`; }
function fmtMonthDay(d) { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : ''; }
// もうすぐ公開＋名前募集中の地域セクション（該当ゼロなら非表示のアダプティブ表示）
function areaStatusSections(zm, slugMap) {
  const all = [];
  zm.forEach(x => x.babies.forEach(b => all.push(b)));
  const pre = all.filter(b => b.display_status === 'pre')
    .sort((a, b) => String(a.public_date || a.birthday || '9999').localeCompare(String(b.public_date || b.birthday || '9999')));
  const naming = all.filter(namingOpen)
    .sort((a, b) => String(a.naming_deadline || '9999').localeCompare(String(b.naming_deadline || '9999')));
  let html = '';
  if (pre.length) {
    const items = pre.map(b => {
      const dateChip = b.public_date ? `<span style="font-weight:700;color:#8a6d00;">${fmtMonthDay(b.public_date)} </span>` : '';
      return `<li style="margin:.3rem 0;line-height:1.6;">${dateChip}<a href="${areaBabyHref(b, slugMap)}" style="color:#0a7a5c;text-decoration:none;font-weight:700;">${esc(displayBabyName(b))}</a><span style="opacity:.65;">（${esc(b.species || '赤ちゃん')}・${esc(b.zoo_name || '')}）</span></li>`;
    }).join('');
    html += `<section style="margin:1.2rem 0;padding:1rem 1.2rem;background:#fffaf0;border:1px solid #ffe6b3;border-radius:14px;">
      <h2 style="font-size:1.1rem;margin:0 0 .5rem;">\u{1F4C5} まだ公開前の赤ちゃん</h2>
      <ul style="margin:0;padding-left:1.1rem;">${items}</ul>
    </section>`;
  }
  if (naming.length) {
    const items = naming.map(b => {
      const dl = b.naming_deadline ? `<span style="opacity:.65;">（〜${fmtMonthDay(b.naming_deadline)}）</span>` : '';
      const link = b.naming_url
        ? `<a href="${esc(b.naming_url)}" rel="nofollow noopener" target="_blank" style="color:#5a45c8;text-decoration:none;font-weight:700;">投票する ↗</a><span style="opacity:.65;">（${esc(displayBabyName(b))}・${esc(b.species || '赤ちゃん')}・${esc(b.zoo_name || '')}）</span>`
        : `<a href="${areaBabyHref(b, slugMap)}" style="color:#5a45c8;text-decoration:none;font-weight:700;">${esc(displayBabyName(b))}</a><span style="opacity:.65;">（${esc(b.species || '赤ちゃん')}・${esc(b.zoo_name || '')}）</span>`;
      return `<li style="margin:.3rem 0;line-height:1.6;">${link}${dl}</li>`;
    }).join('');
    html += `<section style="margin:1.2rem 0;padding:1rem 1.2rem;background:#faf7ff;border:1px solid #e4dbff;border-radius:14px;">
      <h2 style="font-size:1.1rem;margin:0 0 .5rem;">✏️ 名前募集中の赤ちゃん</h2>
      <p style="margin:0 0 .5rem;font-size:.9rem;opacity:.75;">動物園が名前を募集しています。公式ページから参加できます。</p>
      <ul style="margin:0;padding-left:1.1rem;">${items}</ul>
    </section>`;
  }
  return html;
}

// /area/ ハブ：8地域への入口（PROP-20260608-03 ③ エリア別個別ページ化）
// ─── エリア独自解説（実データ駆動・地域ごとに内容と言い回しが変わる）PROP-20260701 ──
function areaNarrative(areaName, zm) {
  const zoos = [...zm.entries()].map(([name, x]) => ({ name, count: x.babies.length, babies: x.babies })).sort((a, b) => b.count - a.count);
  if (!zoos.length) return '';
  const allB = zoos.flatMap(z => z.babies);
  const spSet = [...new Set(allB.map(b => b.species).filter(Boolean))];
  const top = zoos[0];
  const topSp = [...new Set(top.babies.map(b => b.species).filter(Boolean))];
  const endangered = spSet.filter(sp => { const i = (typeof SPECIES_INFO !== 'undefined') && SPECIES_INFO[sp]; return i && /CR|EN|VU/.test(i.iucn || ''); });
  const newest = allB.filter(b => b.birthday).sort((a, b) => String(b.birthday).localeCompare(String(a.birthday)))[0];
  const naming = allB.filter(b => b.name_status === 'provisional');
  const RX = /(国内初|日本初|[0-9０-９]+年ぶり|[0-9０-９]+頭目|特別天然記念物|世界三大珍獣)/;
  let rec = null;
  for (const b of allB) { const m = (b.editorial_note || '').match(RX); if (m) { rec = { zoo: b.zoo_name, word: m[1], sp: b.species }; break; } }
  const h = [...areaName].reduce((a, c) => a + c.charCodeAt(0), 0);
  const pick = (arr) => arr[h % arr.length];
  const pick2 = (arr, off) => arr[(h + off) % arr.length];
  const parts = [];
  parts.push(pick([
    `${areaName}の動物園・水族館では、いま${zm.size}園で${allB.length}頭の赤ちゃんに会えます。`,
    `いま${areaName}で会える動物の赤ちゃんは、${zm.size}園あわせて${allB.length}頭。`,
    `${areaName}で赤ちゃんに会える動物園は${zm.size}園。あわせて${allB.length}頭がすくすく育っています。`,
    `${areaName}の${zm.size}園で、${allB.length}頭の動物の赤ちゃんに会うことができます。`,
  ]));
  if (top.count >= 2 && topSp.length) {
    const sw = topSp.slice(0, 3).join('・');
    parts.push(pick([
      `なかでも${top.name}はにぎやかで、${sw}など${top.count}頭の赤ちゃんに会えます。`,
      `いちばん赤ちゃんが多いのは${top.name}（${top.count}頭）。${sw}などがそろっています。`,
      `${top.name}には${top.count}頭が集まり、${sw}などの赤ちゃんが見られます。`,
    ]));
  } else if (top.count === 1 && topSp.length) {
    parts.push(pick2([`${top.name}では${topSp[0]}の赤ちゃんに会えます。`, `会えるのは${top.name}の${topSp[0]}の赤ちゃんです。`, `${topSp[0]}の赤ちゃんが${top.name}で公開されています。`], 1));
  }
  if (rec && rec.word && rec.sp && rec.zoo) parts.push(`${rec.zoo}の${rec.sp}のように「${rec.word}」と話題になった赤ちゃんもいます。`);
  if (endangered.length) { const e = endangered.slice(0, 3).join('・'); parts.push(pick2([`${e}といった絶滅危惧種の赤ちゃんも含まれ、動物園での繁殖は種の保全にもつながっています。`, `${e}など、絶滅が心配される種の赤ちゃんに会えるのもこの地域の見どころです。`, `保全上たいせつな${e}などの希少種の赤ちゃんも育っています。`], 2)); }
  if (naming.length) parts.push(pick2([`まだ名前が決まっていない「なまえ待ち」の赤ちゃんも${naming.length}頭。公式の名前募集が始まれば投票で参加できます。`, `名前がこれからの「なまえ待ち」の子も${naming.length}頭いて、投票で名づけに参加できることもあります。`, `${naming.length}頭は名前が未定の「なまえ待ち」。命名投票が始まればこのサイトからも案内します。`], 3));
  if (newest && newest.species) { const z = newest.zoo_name || ''; parts.push(pick2([`最も新しく生まれたのは${z}の${newest.species}です。`, `いちばん新しい仲間は${z}の${newest.species}の赤ちゃん。`, `直近では${z}で${newest.species}の赤ちゃんが誕生しています。`], 4)); }
  parts.push(pick([
    '会いに行く前に、各動物園ページで公開状況を確かめておくと安心です。',
    '赤ちゃんの時期は短いので、気になる子がいたら早めのお出かけがおすすめです。',
    '公開状況は各園のページで随時更新しています。お出かけの参考にどうぞ。',
  ]));
  return `<p style="line-height:1.85;margin:1rem 0;">${parts.map(esc).join('')}</p>`;
}

function areaIndexHtml(babies, slugMap, areaData) {
  const { regionMap, order } = areaData || areaRegionData(babies);
  const totalBabies = babies.length;
  const title = `地域・エリアから動物の赤ちゃんを探す | どうベビ`;
  const desc = `関東・近畿・九州など全国のエリア別に、いま動物園で会える赤ちゃんをまとめて紹介。お近くの動物園で会える${totalBabies}頭の赤ちゃんを地域から探せます。`;
  const canonical = `${SITE_BASE}/area/`;
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: 'エリア別 赤ちゃん一覧', description: desc, url: canonical, inLanguage: 'ja',
    isPartOf: { '@type': 'WebSite', name: 'どうベビ', url: SITE_BASE },
  });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: 'エリアから探す', item: canonical },
    ],
  });
  const cards = order.map(rn => {
    const zm = regionMap.get(rn);
    const total = [...zm.values()].reduce((t, x) => t + x.babies.length, 0);
    const sp = new Set(); zm.forEach(x => x.babies.forEach(b => b.species && sp.add(b.species)));
    return `<a href="/area/${encodeURI(rn)}/" style="display:block;padding:1rem 1.2rem;background:#fff;border:1px solid #d6efe4;border-radius:14px;text-decoration:none;color:inherit;">
      <div style="font-size:1.15rem;font-weight:800;color:#0a7a5c;">${esc(rn)}で会える赤ちゃん</div>
      <div style="margin-top:.3rem;color:#666;font-size:.9rem;">${zm.size}園・${total}頭・${sp.size}種 ›</div>
    </a>`;
  }).join('');
  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, canonical, jsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/zoos/')}
<main class="container" id="main">
  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">エリアから探す</span>
  </nav>
  <section class="page-hero">
    <h1 class="page-title">地域・エリアから赤ちゃんを探す</h1>
    <p class="page-subtitle">いま全国${totalBabies}頭の赤ちゃんに会えます</p>
  </section>
  <p style="line-height:1.7;margin:1rem 0;">お住まいの地域や旅行先で、いま動物園・水族館に会いに行ける赤ちゃんをエリア別にまとめました。気になる地域を選んで、会える赤ちゃんと動物園を探してみましょう。</p>
  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:.8rem;margin:1.2rem 0;">${cards}</div>
  ${recentBabiesSection(babies, slugMap)}
  ${genericAsoviewCta('お近くの動物園・水族館の電子チケット。当日窓口と同じ料金で、並ばず入園。')}
  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/species/">動物の種類から探す →</a></p>
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// /area/{地域}/ 個別ページ（PROP-20260608-03 ③）
function areaRegionHtml(rn, zm, totalBabies, slugMap, order) {
  const regionTotal = [...zm.values()].reduce((t, x) => t + x.babies.length, 0);
  const regionSp = new Set(); zm.forEach(x => x.babies.forEach(b => b.species && regionSp.add(b.species)));
  const prefSet = new Set([...zm.values()].map(x => x.pref).filter(Boolean));
  const __prefCounts = {};
  zm.forEach(x => { if (x.pref) __prefCounts[x.pref] = (__prefCounts[x.pref] || 0) + x.babies.length; });
  const __prefLinks = Object.keys(__prefCounts)
    .filter(p => __prefCounts[p] >= PREF_PAGE_MIN && p !== rn)  // 2026-12-16: 生成している都道府県ページだけにリンク（リンク切れ防止）
    .sort((a, b) => __prefCounts[b] - __prefCounts[a])
    .map(p => `<a href="/area/${encodeURI(p)}/" style="display:inline-block;padding:.35rem .8rem;margin:.2rem;background:#eaf6f0;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-size:.9rem;">${esc(p)} <span style="opacity:.55;">${__prefCounts[p]}</span></a>`).join('');
  const prefNav = __prefLinks ? `<section style="margin:1.2rem 0;"><h2 style="font-size:1.05rem;margin:0 0 .5rem;">${esc(rn)}の都道府県から探す</h2><nav aria-label="都道府県" style="display:flex;flex-wrap:wrap;">${__prefLinks}</nav></section>` : '';
  const canonical = `${SITE_BASE}/area/${encodeURI(rn)}/`;
  const title = `${rn}の動物園で会える赤ちゃん｜会える動物園とベビーまとめ | どうベビ`;
  const desc = `${rn}の動物園・水族館でいま会える赤ちゃんを${zm.size}園・${regionTotal}頭まとめて紹介。${[...regionSp].slice(0, 4).join('・')}など。お出かけ先選びの参考にどうぞ。`.slice(0, 160);
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: `${rn}で会える動物園の赤ちゃん`, description: desc, url: canonical, inLanguage: 'ja',
    isPartOf: { '@type': 'WebSite', name: 'どうベビ', url: SITE_BASE },
  });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: 'エリアから探す', item: `${SITE_BASE}/area/` },
      { '@type': 'ListItem', position: 3, name: rn, item: canonical },
    ],
  });
  const faqItems = [
    { q: `${rn}で今どんな赤ちゃんに会えますか？`, a: `このページに${rn}の動物園・水族館で会える赤ちゃんを園ごとにまとめています。気になる動物園のページから、公開状況や見どころを確認できます。` },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })),
  });
  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">❓ ${esc(rn)}のお出かけ前によくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;
  const otherRegions = (order || []).filter(x => x !== rn).map(x => `<a href="/area/${encodeURI(x)}/" style="display:inline-block;padding:.35rem .8rem;margin:.2rem;background:#f0f7f4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-size:.9rem;">${esc(x)}</a>`).join('');
  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: zmPhoto(zm), title, desc, canonical, jsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<script type="application/ld+json">${faqLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/zoos/')}
<main class="container" id="main">
  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/area/">エリアから探す</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">${esc(rn)}</span>
  </nav>
  <section class="page-hero">
    <h1 class="page-title">${esc(rn)}で会える動物園の赤ちゃん</h1>
    <p class="page-subtitle">${zm.size}園・${regionTotal}頭・${regionSp.size}種に会えます</p>
  </section>
  ${areaNarrative(rn, zm)}
  ${prefNav}
  ${areaStatusSections(zm, slugMap)}
  <section style="margin:1.5rem 0;">
    ${areaZooBlocks(zm, slugMap)}
  </section>
  ${visibleFaq}
  ${genericAsoviewCta(`${esc(rn)}の動物園・水族館の電子チケット。当日窓口と同じ料金で、並ばず入園。`)}
  ${otherRegions ? `<section style="margin:1.5rem 0;"><h2 style="font-size:1.1rem;margin:0 0 .6rem;">ほかの地域から探す</h2><nav aria-label="他エリア" style="display:flex;flex-wrap:wrap;">${otherRegions}</nav></section>` : ''}
  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/species/">動物の種類から探す →</a></p>
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// ─── 都道府県別ページ（地域の検索クエリ「{県} 動物園 赤ちゃん」を狙う）───
function areaPrefData(babies, minCount = 2) {
  const prefRegion = {};
  REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { prefRegion[p] = rn; }));
  const prefMap = new Map();
  for (const b of babies) {
    if (!b.prefecture || !b.zoo_name) continue;
    if (!prefMap.has(b.prefecture)) prefMap.set(b.prefecture, new Map());
    const zm = prefMap.get(b.prefecture);
    if (!zm.has(b.zoo_name)) zm.set(b.zoo_name, { pref: b.prefecture, babies: [] });
    zm.get(b.zoo_name).babies.push(b);
  }
  // しきい値（頭数）未満は薄いページになるため除外。県名＝地域名（北海道）は地域ページが
  // 同URLを持つため都道府県ページは作らない（重複・上書き回避）。
  for (const [p, zm] of [...prefMap]) {
    const total = [...zm.values()].reduce((t, x) => t + x.babies.length, 0);
    if (total < minCount || prefRegion[p] === p) prefMap.delete(p);
  }
  const order = [];
  REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { if (prefMap.has(p)) order.push(p); }));
  return { prefMap, order, prefRegion };
}

function areaPrefHtml(pref, zm, region, slugMap, siblingPrefs) {
  const prefTotal = [...zm.values()].reduce((t, x) => t + x.babies.length, 0);
  const prefSp = new Set(); zm.forEach(x => x.babies.forEach(b => b.species && prefSp.add(b.species)));
  const canonical = `${SITE_BASE}/area/${encodeURI(pref)}/`;
  const regionHref = `${SITE_BASE}/area/${encodeURI(region)}/`;
  const title = `${pref}の動物園で会える赤ちゃん｜会える動物園とベビーまとめ | どうベビ`;
  const desc = `${pref}の動物園・水族館でいま会える赤ちゃんを${zm.size}園・${prefTotal}頭まとめて紹介。${[...prefSp].slice(0, 4).join('・')}など。お出かけ先選びの参考にどうぞ。`.slice(0, 160);
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: `${pref}で会える動物園の赤ちゃん`, description: desc, url: canonical, inLanguage: 'ja',
    isPartOf: { '@type': 'WebSite', name: 'どうベビ', url: SITE_BASE },
  });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: 'エリアから探す', item: `${SITE_BASE}/area/` },
      { '@type': 'ListItem', position: 3, name: region, item: regionHref },
      { '@type': 'ListItem', position: 4, name: pref, item: canonical },
    ],
  });
  const faqItems = [
    { q: `${pref}で今どんな赤ちゃんに会えますか？`, a: `このページに${pref}の動物園・水族館で会える赤ちゃんを園ごとにまとめています。気になる動物園のページから、公開状況や見どころを確認できます。` },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })),
  });
  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">❓ ${esc(pref)}のお出かけ前によくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;
  const siblings = (siblingPrefs || []).filter(x => x !== pref).map(x => `<a href="/area/${encodeURI(x)}/" style="display:inline-block;padding:.35rem .8rem;margin:.2rem;background:#f0f7f4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-size:.9rem;">${esc(x)}</a>`).join('');
  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: zmPhoto(zm), title, desc, canonical, jsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<script type="application/ld+json">${faqLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/zoos/')}
<main class="container" id="main">
  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/area/">エリアから探す</a>
    <span aria-hidden="true"> › </span>
    <a href="/area/${encodeURI(region)}/">${esc(region)}</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">${esc(pref)}</span>
  </nav>
  <section class="page-hero">
    <h1 class="page-title">${esc(pref)}で会える動物園の赤ちゃん</h1>
    <p class="page-subtitle">${zm.size}園・${prefTotal}頭・${prefSp.size}種に会えます</p>
  </section>
  ${areaNarrative(pref, zm)}
  <p style="line-height:1.7;margin:.2rem 0 1rem;"><a href="/area/${encodeURI(region)}/" style="color:#0a7a5c;text-decoration:none;font-weight:700;">${esc(region)}全体で見る →</a></p>
  ${areaStatusSections(zm, slugMap)}
  <section style="margin:1.5rem 0;">
    ${areaZooBlocks(zm, slugMap)}
  </section>
  ${visibleFaq}
  ${genericAsoviewCta(`${esc(pref)}の動物園・水族館の電子チケット。当日窓口と同じ料金で、並ばず入園。`)}
  ${siblings ? `<section style="margin:1.5rem 0;"><h2 style="font-size:1.1rem;margin:0 0 .6rem;">${esc(region)}のほかの都道府県</h2><nav aria-label="近隣県" style="display:flex;flex-wrap:wrap;">${siblings}</nav></section>` : ''}
  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/area/">ほかの地域から探す →</a></p>
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

function speciesIndexHtml(babies, slugMap) {
  const grouped = new Map();
  for (const b of babies) {
    if (!b.species) continue;
    grouped.set(b.species, (grouped.get(b.species) || 0) + 1);
  }
  const entries = Array.from(grouped.entries()).sort((a, b) => b[1] - a[1]);

  const title = `動物の種類別 赤ちゃん一覧（全${entries.length}種）| どうベビ`;
  const desc = `動物の種類別に赤ちゃんをまとめて紹介。コアラ・キリン・トラ・ペンギンなど${entries.length}種・${babies.length}頭を掲載。気になる動物の赤ちゃんがいる動物園がすぐにわかる。`;
  const canonical = `${SITE_BASE}/species/`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: '動物種別一覧',
    description: desc,
    url: canonical,
  });

  const cards = entries.map(([sp, n]) => {
    const slug = encodeURI(sp);
    const emoji = pickEmoji(sp);
    return `<a class="species-card" href="/species/${slug}/" style="display:flex;align-items:center;gap:0.75rem;padding:1rem;background:rgba(255,255,255,0.7);border-radius:12px;text-decoration:none;color:inherit;transition:transform .15s;">
      <div style="font-size:2.4rem;">${emoji}</div>
      <div>
        <h3 style="margin:0;font-size:1.05rem;">${esc(sp)}</h3>
        <p style="margin:0.25rem 0 0;font-size:0.85rem;color:#666;">🐣 ${n}頭の赤ちゃん</p>
      </div>
    </a>`;
  }).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, canonical, jsonLd })}
<body class="theme">
${siteHeader()}
${siteNav('/babies/')}
<main class="container" id="main">
  <section class="page-hero">
    <h1 class="page-title">動物の種類別 赤ちゃん一覧</h1>
    <p class="page-subtitle">${entries.length}種・${babies.length}頭の赤ちゃんを掲載中</p>
  </section>
  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0.75rem;margin:1rem 0;">${cards}</div>

  ${recentBabiesSection(babies, slugMap)}

  ${genericAsoviewCta()}
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// ─── 特集の相互リンク＆注目動物園（流入: 勝ち頭の評価循環＋zooページ押し上げ）──

// 季節特集どうしの相互リンク（評価の循環＋季節をまたいだ回遊）
// ─── エリア8地域へのクイック導線（クロール未到達エリアページの回収）PROP-20260702 P1-② ──
function areaQuickNav() {
  const regions = ['北海道', '東北', '関東', '中部', '近畿', '中国', '四国', '九州・沖縄'];
  const chips = regions.map(rn => `<a href="/area/${encodeURI(rn)}/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">\u{1F4CD} ${esc(rn)} →</a>`).join('');
  return `<section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">\u{1F5FE} エリアから探す</h2>
    <nav aria-label="エリア" style="display:flex;flex-wrap:wrap;">${chips}<a href="/area/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#0a7a5c;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:.92rem;">エリア一覧 →</a></nav>
  </section>`;
}

function seasonCrossNav(current) {
  const all = [
    ...(gwPublishedNow ? [{ key: 'gw', href: '/specials/golden-week/', label: '\u{1F38F} ゴールデンウィークに会える赤ちゃん' }] : []),
    { key: 'spring', href: '/specials/spring/', label: `\u{1F338} ${SPRING_YEAR}年春の赤ちゃん特集` },
    { key: 'summer', href: '/specials/summer-2026/', label: '☀️ 2026年夏の赤ちゃん特集' },
    { key: 'holiday', href: '/specials/july-holiday-2026/', label: '\u{1F3D6}\u{FE0F} 7月の3連休に会える赤ちゃん' },
    ...(rush2027Active() ? [{ key: 'rush2027', href: '/specials/baby-rush-2027/', label: '\u{1F389} 2027年ベビーラッシュ' }] : []),
    { key: 'rush', href: '/specials/baby-rush-2026/', label: '\u{1F389} 2026年ベビーラッシュ全記録' },
    { key: 'y2025', href: '/specials/born-2025/', label: '\u{1F43E} 2025年生まれの赤ちゃんまとめ' },
    { key: 'kanto', href: '/specials/kanto-baby-animals/', label: '\u{1F5FE} 関東で会える赤ちゃんまとめ' },
    { key: 'kansai', href: '/specials/kansai-baby-animals/', label: '\u{26E9}\u{FE0F} 関西で会える赤ちゃんまとめ' },
  ];
  const chips = all.filter(x => x.key !== current).map(x =>
    `<a href="${x.href}" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">${x.label} →</a>`
  ).join('');
  return `<section style="margin:1.8rem 0;padding:1rem 1.2rem;background:rgba(255,255,255,0.55);border-radius:14px;">
    <h2 style="font-size:1.05rem;margin:0 0 .6rem;">ほかの季節の赤ちゃん特集もチェック</h2>
    <nav aria-label="季節特集" style="display:flex;flex-wrap:wrap;">${chips}<a href="/specials/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#0a7a5c;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:.92rem;">\u{1F4DA} 特集をすべて見る →</a></nav>
  </section>`;
}

// 特集（高評価ページ）から各動物園ページへ内部リンクを流す「注目の動物園」ブロック
function featuredZoosBlock(babies) {
  const byZoo = new Map();
  for (const b of babies) {
    if (!(b.thumbnail_url || b.withheld_photo)) continue;
    if (b.display_status !== 'public') continue;
    const zname = b.zoo_name;
    if (!zname) continue;
    const z = ZOOS.find(x => x.db_name === zname);
    if (!z) continue;
    if (!byZoo.has(z.slug)) byZoo.set(z.slug, { name: z.name, count: 0 });
    byZoo.get(z.slug).count++;
  }
  const zoos = [...byZoo.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 12);
  if (!zoos.length) return '';
  const chips = zoos.map(([slug, z]) =>
    `<a href="/zoos/${esc(slug)}/" style="display:inline-block;padding:.5rem .95rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:12px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">${esc(z.name)}の赤ちゃん <span style="color:#888;font-weight:normal;font-size:.8rem;">${z.count}頭</span></a>`
  ).join('');
  return `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">\u{1F4CD} 赤ちゃんに会える注目の動物園</h2>
    <nav aria-label="注目の動物園" style="display:flex;flex-wrap:wrap;">${chips}</nav>
  </section>`;
}

// ─── 春の特集ページ ──────────────────────────────────────

function popularSpeciesNav(babies) {
  const PRIORITY = ['レッサーパンダ','ホワイトタイガー','コビトカバ','アムールトラ','ライオン','コアラ','ホッキョクグマ','キリン','ゴリラ','フンボルトペンギン'];
  const present = new Set((babies || []).map(b => b.species).filter(sp => sp && SPECIES_INFO[sp]));
  const ordered = PRIORITY.filter(sp => present.has(sp));
  for (const sp of present) { if (ordered.length >= 8) break; if (!ordered.includes(sp)) ordered.push(sp); }
  const list = ordered.slice(0, 8);
  if (!list.length) return '';
  const chips = list.map(sp => `<a href="/species/${encodeURI(sp)}/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">\u{1F43E} ${esc(sp)}の赤ちゃん →</a>`).join('');
  return `<section style="margin:1.5rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">\u{1F50E} 人気の種から探す</h2>
    <nav aria-label="人気の種" style="display:flex;flex-wrap:wrap;">${chips}<a href="/species/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#0a7a5c;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:.92rem;">すべての種を見る →</a></nav>
  </section>`;
}

// ─── 関東 動物の赤ちゃんに会える動物園まとめ（地域×子連れ実用情報）PROP-20260701 ──
const KANTO_PREFS = new Set(['東京都','神奈川県','埼玉県','千葉県','栃木県','茨城県','群馬県']);
// 園ごとの来園実用情報（更新頻度が低いため定数。半年ごとに公式で再点検する運用）
const ZOO_VISIT_INFO = {
  '上野動物園': { fee:'一般600円／中学生200円（都内在住・在学は無料）／小学生以下無料', hours:'9:30〜17:00（入園16:00まで）・月曜休園', access:'JR上野駅公園口から徒歩5分', kids:'授乳室3か所（お湯・ベビーベッド）／ベビーカー貸出1日300円／キッズトイレ完備' },
  '多摩動物公園': { fee:'一般600円／中学生200円（都内在住中学生は無料）／小学生以下無料', hours:'9:30〜17:00（入園16:00まで）・水曜休園', access:'京王線・多摩モノレール「多摩動物公園」駅から徒歩1分', kids:'授乳室4か所／ベビーカー貸出1日500円（生後7か月〜）／坂が多く抱っこ紐併用が安心' },
  'よこはま動物園ズーラシア': { fee:'一般800円／小・中学生200円／高校生300円（毎週土曜は小中高無料）／未就学児無料', hours:'9:30〜16:30（入園16:00まで）・原則火曜休園', access:'相鉄線「鶴ヶ峰」「三ツ境」・JR/地下鉄「中山」駅からバス約15分', kids:'授乳室5か所／全トイレにおむつ替え台／ベビーカー入園可・園内周遊バスあり' },
  '横浜市立金沢動物園': { fee:'大人（18歳以上）500円／高校生300円／小・中学生200円／未就学児無料', hours:'9:30〜16:30（入園16:00まで）・原則月曜休園', access:'京急「金沢文庫」駅西口からバス約10分', kids:'園内に授乳・おむつ交換施設あり（詳細は公式）／ズーラシア共通年間パス2,000円' },
  '野毛山動物園': { fee:'入園無料', hours:'2027年1月7日からリニューアル工事のため長期休園（再開は2029年の予定）。1月6日までは9:30〜16:30（入園16:00まで）', access:'JR「桜木町」駅から徒歩15分／京急「日ノ出町」駅から徒歩10分', kids:'授乳室1か所（お湯あり）・おむつ交換4か所／ベビーカー無料貸出／なかよし広場でふれあい' },
  '羽村市動物公園': { fee:'18歳未満無料／18〜64歳500円／65歳以上200円', hours:'9:00〜16:30（11〜2月は16:00まで）', access:'JR青梅線「羽村」駅から徒歩約20分／立川バス「羽村団地」下車徒歩3分', kids:'授乳室あり／ふれあいコーナー（ウサギ・モルモット）／コンパクトで乳幼児連れも回りやすい' },
  '東武動物公園': { fee:'ワンデーパス（入園＋乗り物）大人5,900円／小人4,300円ほか。入園のみのプランもあり・最新は公式で確認', hours:'開園時間・休園日は季節変動・公式で確認', access:'東武「東武動物公園」駅から徒歩10分（バス約5分）', kids:'授乳室・調乳温水器／ベビーカー貸出／看護センター・無料休憩所' },
  '大宮公園小動物園': { fee:'入園無料', hours:'10:00〜16:00・月曜休園', access:'東武アーバンパークライン「大宮公園」駅から徒歩10分', kids:'コンパクトで公園と一体・乳幼児連れに好適' },
  '市原ぞうの国': { fee:'大人（中学生以上）2,400円／小人（3歳〜小学生）900円／シニア2,000円', hours:'9:30〜16:30（3〜10月）／10:00〜16:00（11〜2月）', access:'小湊鐡道「高滝」駅・市原鶴舞BTから無料送迎バス（要予約）', kids:'小学生以下は18歳以上の同伴が必要／ふれあい・ゾウさんライドが名物' },
  '市川市動植物園': { fee:'大人440円／小・中学生110円／未就学児無料', hours:'9:30〜16:30（入園16:00まで）・月曜休園', access:'JR「市川大野」駅から徒歩約30分／本八幡駅北口から京成バス（土日祝）', kids:'なかよし広場・ミニ鉄道（1歳以上110円）・ふれあい充実' },
  '那須どうぶつ王国': { fee:'入国料は時期で変動・公式で確認', hours:'10:00〜16:30（季節変動・冬季短縮）', access:'那須塩原・新白河駅などからシャトルバス／那須ICから約30分', kids:'授乳室2か所／ベビーカー貸出1日500円／ショー・ふれあい充実' },
  // ── 関西（PROP-20260702 P6・各園公式/案内で裏取り）──
  '京都市動物園': { fee:'一般750円／中学生以下無料', hours:'9:00〜17:00（12〜2月は16:30まで・入園は閉園30分前）・月曜休園', access:'地下鉄東西線「蹴上」駅から徒歩約5分／「東山」駅から徒歩約10分', kids:'岡崎公園内で平安神宮・美術館とセットで回れる／コンパクトで半日コース向き' },
  '神戸市立王子動物園': { fee:'大人（高校生以上）600円／中学生以下無料', hours:'9:00〜17:00（11〜2月は16:30まで）・水曜休園', access:'阪急「王子公園」駅から西へ徒歩3分', kids:'中学生以下無料でファミリーの定番／園内に遊園地エリアあり／桜の名所' },
  '神戸どうぶつ王国': { fee:'大人2,400円／シルバー1,900円／小学生1,200円／幼児（4〜5歳）500円', hours:'10:00〜17:00（季節変動あり・公式で確認）', access:'三宮からポートライナー約14分「計算科学センター（神戸どうぶつ王国・「富岳」前）」駅すぐ', kids:'屋内エリア中心の全天候型で雨の日も安心／ふれあい・パフォーマンス充実' },
  '姫路セントラルパーク': { fee:'入園日により変動（大人3,800円前後〜）・最新は公式の料金カレンダーで確認', hours:'おおむね10:00〜17:00（季節変動・公式で確認）', access:'JR・山陽「姫路」駅から神姫バス直通約25分', kids:'ドライブスルーサファリは車に乗ったまま観覧でき、小さな子連れでも回りやすい／遊園地併設' },
  '姫路市立動物園': { fee:'大人250円／5歳〜中学生50円', hours:'9:00〜17:00（入園16:30まで）・定休日なし（12/29〜1/1休園）', access:'JR・山陽「姫路」駅から北へ徒歩15分（姫路城のすぐ東側）', kids:'姫路城観光とセットで楽しめる／ミニ遊具・乗り物あり／ワンコイン以下で入れる' },
  '五月山動物園': { fee:'入園無料（休園前）', hours:'リニューアル工事のため2026年5月22日から休園中（再開の時期は未定）', access:'阪急宝塚線「池田」駅から徒歩約15分', kids:'ウォンバットで有名な小さな動物園／五月山公園の遊具・ハイキングと合わせて1日遊べる' },
};

const KANSAI_PREFS = new Set(['大阪府','兵庫県','京都府','奈良県','和歌山県','滋賀県','三重県']);
function kantoBabyAnimalsSpecialHtml(babies, slugMap) {
  const prefOrder = ['東京都','神奈川県','埼玉県','千葉県','栃木県','茨城県','群馬県'];
  const list = babies.filter(b => KANTO_PREFS.has(b.prefecture) && b.zoo_name && !isThinBaby(b));
  const byPref = new Map();
  for (const b of list) {
    if (!byPref.has(b.prefecture)) byPref.set(b.prefecture, new Map());
    const zm = byPref.get(b.prefecture);
    if (!zm.has(b.zoo_name)) zm.set(b.zoo_name, []);
    zm.get(b.zoo_name).push(b);
  }
  const zoosCount = new Set(list.map(b => b.zoo_name)).size;
  const speciesList = [...new Set(list.map(b => b.species).filter(Boolean))];
  const speciesPhrase = speciesList.slice(0, 5).join('・') || '人気の動物';
  const zooSlug = (name) => { const z = (typeof ZOOS !== 'undefined') ? ZOOS.find(x => x.db_name === name) : null; return z ? z.slug : null; };
  const infoRow = (label, val) => val ? `<div style="font-size:.85rem;line-height:1.65;margin:.1rem 0;"><span style="color:#0a7a5c;font-weight:700;">${label}</span> ${esc(val)}</div>` : '';
  const sections = prefOrder.filter(p => byPref.has(p)).map(pref => {
    const zm = byPref.get(pref);
    const zblocks = [...zm.entries()].sort((a, b) => b[1].length - a[1].length).map(([zname, bs]) => {
      const slug = zooSlug(zname);
      const head = slug
        ? `<a href="/zoos/${esc(slug)}/" style="color:#0a7a5c;text-decoration:none;">${esc(zname)}</a>`
        : esc(zname);
      const vi = ZOO_VISIT_INFO[zname];
      const infoBox = vi ? `<div style="margin:.4rem 0 .8rem;padding:.7rem .9rem;background:rgba(255,255,255,0.6);border-radius:10px;">
        ${infoRow('💴 料金', vi.fee)}${infoRow('🕘 時間', vi.hours)}${infoRow('🚉 アクセス', vi.access)}${infoRow('👶 子連れ', vi.kids)}
      </div>` : '';
      const cards = bs.map(b => zooBabyCardHtml(b, slugMap)).join('');
      return `<div style="margin:0 0 1.6rem;">
        <h3 style="font-size:1.08rem;margin:0 0 .2rem;">${head} <span style="color:#888;font-size:.8rem;font-weight:normal;">${esc(pref)}・${bs.length}頭</span></h3>
        ${infoBox}${zooTicketLine(zname)}
        <div class="baby-grid">${cards}</div>
      </div>`;
    }).join('');
    return `<section style="margin:1.8rem 0;">
      <h2 style="font-size:1.25rem;margin:0 0 1rem;border-bottom:2px solid #d6efe4;padding-bottom:.35rem;">📍 ${esc(pref)}</h2>
      ${zblocks}
    </section>`;
  }).join('');

  const title = `関東で“動物の赤ちゃん”に会える動物園まとめ${currentYearJst()}｜今いる赤ちゃんを園別に紹介`;
  const desc = `関東（東京・神奈川・埼玉・千葉・栃木ほか）でいま動物の赤ちゃんに会える動物園${zoosCount}園・${list.length}頭を園別にまとめました。${speciesPhrase}など、料金・アクセス・授乳室やベビーカーなど子連れおでかけ情報つき。毎日更新。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/kanto-baby-animals/`;

  const faqItems = [
    { q: '関東で動物の赤ちゃんに会える動物園はどこですか？', a: `東京（上野動物園・多摩動物公園ほか）、神奈川（よこはま動物園ズーラシア・金沢動物園）、埼玉（東武動物公園・大宮公園小動物園）、千葉（市原ぞうの国・市川市動植物園）、栃木（那須どうぶつ王国）などで、いま${speciesPhrase}などの赤ちゃんに会えます。園ごとの最新情報はこのページで随時更新しています。` },
    { q: '赤ちゃんは毎日会えますか？公開状況の見方は？', a: '各カードに「🟢 公開中」「🟡 公開前」のバッジを表示しています。🟢 は通常展示で会えますが、体調・天候・季節で展示時間や場所が変わることがあります。おでかけ前に各動物園の公式サイト・SNSで当日の展示状況をご確認ください。' },
    { q: '子連れ・ベビーカーでも大丈夫ですか？', a: '多くの園に授乳室・おむつ替え・ベビーカー貸出があります。各園の欄に子連れおでかけ情報をまとめています。上野・多摩・ズーラシアなどは授乳室が複数あり、乳幼児連れでも安心して回れます。' },
    { q: '無料で入れる関東の動物園はありますか？', a: '大宮公園小動物園（さいたま）は入園無料。羽村市動物公園は18歳未満が無料です。無料の野毛山動物園（横浜）は、リニューアル工事のため2027年1月7日から長期休園します（再開は2029年の予定）。' },
  ];
  const faqLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })) });
  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">❓ お出かけ前によくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;
  const jsonLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Article', headline: `関東で動物の赤ちゃんに会える動物園まとめ${currentYearJst()}`, description: desc, url: canonical, datePublished: '2026-07-02', dateModified: new Date().toISOString().slice(0, 10), publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE }, mainEntityOfPage: canonical });
  const extraJsonLd = `<script type="application/ld+json">${faqLd}</script>`;
  const breadcrumbLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
    { '@type': 'ListItem', position: 2, name: '特集', item: `${SITE_BASE}/specials/` },
    { '@type': 'ListItem', position: 3, name: '関東で会える動物の赤ちゃんまとめ', item: canonical },
  ] });

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(list), title, desc, canonical, jsonLd, extraJsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a><span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a><span aria-hidden="true"> › </span>
    <span aria-current="page">関東で会える動物の赤ちゃん</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">🗾 関東で“動物の赤ちゃん”に<br>会える動物園まとめ</h1>
    <p class="page-subtitle">いま関東 ${zoosCount}園・${list.length}頭の赤ちゃんに会いに行こう</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.8;">
    <p>「動物園で赤ちゃんに会いたい」——そう思っても、<strong>いまどこの動物園にどんな赤ちゃんがいるのか</strong>は意外とまとまっていません。このページでは、<strong>関東（東京・神奈川・埼玉・千葉・栃木ほか）でいま動物の赤ちゃんに会える動物園</strong>を園別に整理。会える赤ちゃんの種類・愛称に加えて、<strong>料金・アクセス・授乳室やベビーカーなど子連れおでかけ情報</strong>もまとめました。掲載情報は毎日更新しています。</p>
    <p style="margin:.6rem 0 0;padding:.6rem .8rem;background:#fffaf0;border:1px solid #ffe6b3;border-radius:8px;font-size:.9rem;">⚠️ 赤ちゃんは体調や展示の都合で公開時間が変わることがあります。会いに行く前に各園の公式サイト・SNSで当日の情報をご確認ください。料金・時間も変わることがあるため、最新は各園公式でご確認ください。</p>
  </section>

  ${sections || '<p>関東の赤ちゃん情報を準備中です。</p>'}

  ${featuredZoosBlock(list)}

  ${genericAsoviewCta('関東の動物園の電子チケット。当日窓口と同じ料金で、並ばず入園。')}

  ${visibleFaq}

  <section style="margin:2rem 0;padding:1rem 1.2rem;background:rgba(255,255,255,0.55);border-radius:12px;line-height:1.8;">
    <h2 style="font-size:1.15rem;margin:0 0 .6rem;">会いに行く前のコツ</h2>
    <p><strong>「誕生」と「公開」は別。</strong>生まれてすぐは巣ごもりのことが多く、各園が「公開」を発表してからが本番です。屋外デビュー直後の“よちよち期”は数週間で終わるので、公開が発表されたら早めの計画がおすすめ。当日の展示は公式SNSでの確認が確実です。</p>
  </section>

  ${popularSpeciesNav(babies)}

  ${seasonCrossNav('kanto')}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}


// ─── （関東特集ここまで）

// ─── 関西 動物の赤ちゃんに会える動物園まとめ（PROP-20260702 P6・関東型の横展開）──
function kansaiBabyAnimalsSpecialHtml(babies, slugMap) {
  const prefOrder = ['大阪府','兵庫県','京都府','奈良県','和歌山県','滋賀県','三重県'];
  const list = babies.filter(b => KANSAI_PREFS.has(b.prefecture) && b.zoo_name && !isThinBaby(b));
  const byPref = new Map();
  for (const b of list) {
    if (!byPref.has(b.prefecture)) byPref.set(b.prefecture, new Map());
    const zm = byPref.get(b.prefecture);
    if (!zm.has(b.zoo_name)) zm.set(b.zoo_name, []);
    zm.get(b.zoo_name).push(b);
  }
  const zoosCount = new Set(list.map(b => b.zoo_name)).size;
  const speciesList = [...new Set(list.map(b => b.species).filter(Boolean))];
  const speciesPhrase = speciesList.slice(0, 5).join('・') || '人気の動物';
  const zooSlug = (name) => { const z = (typeof ZOOS !== 'undefined') ? ZOOS.find(x => x.db_name === name) : null; return z ? z.slug : null; };
  const infoRow = (label, val) => val ? `<div style="font-size:.85rem;line-height:1.65;margin:.1rem 0;"><span style="color:#0a7a5c;font-weight:700;">${label}</span> ${esc(val)}</div>` : '';
  const sections = prefOrder.filter(p => byPref.has(p)).map(pref => {
    const zm = byPref.get(pref);
    const zblocks = [...zm.entries()].sort((a, b) => b[1].length - a[1].length).map(([zname, bs]) => {
      const slug = zooSlug(zname);
      const head = slug
        ? `<a href="/zoos/${esc(slug)}/" style="color:#0a7a5c;text-decoration:none;">${esc(zname)}</a>`
        : esc(zname);
      const vi = ZOO_VISIT_INFO[zname];
      const infoBox = vi ? `<div style="margin:.4rem 0 .8rem;padding:.7rem .9rem;background:rgba(255,255,255,0.6);border-radius:10px;">
        ${infoRow('💴 料金', vi.fee)}${infoRow('🕘 時間', vi.hours)}${infoRow('🚉 アクセス', vi.access)}${infoRow('👶 子連れ', vi.kids)}
      </div>` : '';
      const cards = bs.map(b => zooBabyCardHtml(b, slugMap)).join('');
      return `<div style="margin:0 0 1.6rem;">
        <h3 style="font-size:1.08rem;margin:0 0 .2rem;">${head} <span style="color:#888;font-size:.8rem;font-weight:normal;">${esc(pref)}・${bs.length}頭</span></h3>
        ${infoBox}${zooTicketLine(zname)}
        <div class="baby-grid">${cards}</div>
      </div>`;
    }).join('');
    return `<section style="margin:1.8rem 0;">
      <h2 style="font-size:1.25rem;margin:0 0 1rem;border-bottom:2px solid #d6efe4;padding-bottom:.35rem;">📍 ${esc(pref)}</h2>
      ${zblocks}
    </section>`;
  }).join('');

  const title = `関西で“動物の赤ちゃん”に会える動物園まとめ${currentYearJst()}｜園別に料金・アクセスつきで紹介`;
  const desc = `関西（大阪・兵庫・京都ほか）でいま動物の赤ちゃんに会える動物園${zoosCount}園・${list.length}頭を園別に掲載。${speciesPhrase}など、入園料・アクセス・子連れ向け情報とあわせて毎日更新しています。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/kansai-baby-animals/`;

  const faqItems = [
    { q: '関西で動物の赤ちゃんに会える動物園はどこですか？', a: `兵庫（神戸市立王子動物園・神戸どうぶつ王国・姫路セントラルパーク・姫路市立動物園）、京都（京都市動物園）などで、いま${speciesPhrase}などの赤ちゃんに会えます。園ごとの最新状況はこのページで随時更新しています。` },
    { q: '安く入れる関西の動物園はありますか？', a: '姫路市立動物園は大人250円・こども50円と格安です。神戸市立王子動物園と京都市動物園は中学生以下が無料なので、家族連れなら大人の入園料だけで楽しめます。入園無料の五月山動物園（池田市）は、リニューアル工事のため休園中です。' },
    { q: '雨の日でも赤ちゃんに会えますか？', a: '神戸どうぶつ王国は屋内エリア中心の全天候型で、雨の日でもゆっくり赤ちゃんを観察できます。屋外中心の園では雨天時に展示が変わることがあるため、当日の公式情報の確認がおすすめです。' },
    { q: '公開状況はどう確認すればいいですか？', a: '各カードに「🟢 公開中」「🟡 公開前」のバッジを表示しています。展示は体調・天候・季節で変わることがあるので、来園直前に各園の公式サイト・SNSで当日の状況をご確認ください。' },
  ];
  const faqLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })) });
  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">❓ お出かけ前によくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;
  const jsonLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Article', headline: `関西で動物の赤ちゃんに会える動物園まとめ${currentYearJst()}`, description: desc, url: canonical, datePublished: '2026-07-02', dateModified: new Date().toISOString().slice(0, 10), publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE }, mainEntityOfPage: canonical });
  const extraJsonLd = `<script type="application/ld+json">${faqLd}</script>`;
  const breadcrumbLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
    { '@type': 'ListItem', position: 2, name: '特集', item: `${SITE_BASE}/specials/` },
    { '@type': 'ListItem', position: 3, name: '関西で会える動物の赤ちゃんまとめ', item: canonical },
  ] });

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(list), title, desc, canonical, jsonLd, extraJsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a><span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a><span aria-hidden="true"> › </span>
    <span aria-current="page">関西で会える動物の赤ちゃん</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">⛩️ 関西で“動物の赤ちゃん”に<br>会える動物園まとめ</h1>
    <p class="page-subtitle">いま関西 ${zoosCount}園・${list.length}頭の赤ちゃんに会いに行こう</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.8;">
    <p>関西の動物園めぐりは、実は<strong>コスパの良さ</strong>が光ります。大人250円の姫路市立動物園、中学生以下無料の王子動物園と京都市動物園——赤ちゃん目当てのおでかけを、財布にやさしく計画できるのがこのエリアの魅力。姫路城や岡崎エリアなど、<strong>観光名所とセットで回れる園が多い</strong>のも関西ならではです。</p>
    <p>このページでは、いま関西で動物の赤ちゃんに会える動物園を園別に整理し、会える子の種類・愛称と、入園料・アクセス・子連れ向け情報をあわせて掲載しています。</p>
    <p style="margin:.6rem 0 0;padding:.6rem .8rem;background:#fffaf0;border:1px solid #ffe6b3;border-radius:8px;font-size:.9rem;">⚠️ 赤ちゃんの展示は体調や天候で変わることがあります。料金・営業時間も改定されることがあるため、おでかけ直前に各園の公式サイトで最新情報をご確認ください。</p>
  </section>

  ${sections || '<p>関西の赤ちゃん情報を準備中です。</p>'}

  ${featuredZoosBlock(list)}

  ${genericAsoviewCta('関西の動物園の電子チケット。当日窓口と同じ料金で、並ばず入園。')}

  ${visibleFaq}

  ${popularSpeciesNav(babies)}

  ${areaQuickNav()}

  ${seasonCrossNav('kansai')}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// ─── これからの予定（命名式・名前発表・公開開始など） 2026-12-28 ──
// 再訪のきっかけ用。正本は data/upcoming-events.json（公式発表で確認できた予定だけを載せる）。
// 終了日を過ぎた予定はビルド時に自動で消える（1日2回ビルド）。
function currentYearJst() {
  return Number(jstToday().slice(0, 4)); // ビルドはUTCで動くため、元日の朝もJSTの年を返す
}

function jstToday() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function loadUpcomingEvents() {
  try {
    const rows = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/upcoming-events.json'), 'utf-8')).events || [];
    const today = jstToday();
    return rows
      .filter(e => e && /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') && e.title && e.source_url && (e.end_date || e.date) >= today)
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch (e) {
    console.warn(`   ⚠️  upcoming-events.json 読込スキップ: ${e.message}`);
    return [];
  }
}

function fmtEventDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${m}/${d}（${'日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`;
}

/** スマホのカレンダーに予定を入れるリンク（Googleカレンダー） */
function calendarAddUrl(e, pageUrl) {
  const pad = (n) => String(n).padStart(2, '0');
  const compact = (s) => s.replace(/-/g, '');
  let dates;
  if (e.time && !e.end_date) {
    const [h, mi] = e.time.split(':').map(Number);
    const total = h * 60 + mi + 30;
    dates = `${compact(e.date)}T${pad(h)}${pad(mi)}00/${compact(e.date)}T${pad(Math.floor(total / 60))}${pad(total % 60)}00`;
  } else {
    const next = new Date(`${e.end_date || e.date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    dates = `${compact(e.date)}/${compact(next.toISOString().slice(0, 10))}`;
  }
  const q = new URLSearchParams({ action: 'TEMPLATE', text: `${e.title}（${e.zoo_name}）`, dates, ctz: 'Asia/Tokyo', location: e.zoo_name, details: `${pageUrl}\n公式発表: ${e.source_url}` });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

function upcomingEventsHtml(babies, slugMap, { limit = 0, from = '', to = '', zooName = '' } = {}) {
  const all = loadUpcomingEvents().filter(e => (!from || (e.end_date || e.date) >= from) && (!to || e.date <= to) && (!zooName || e.zoo_name === zooName));
  const events = limit ? all.slice(0, limit) : all;
  return events.map(e => {
    const baby = e.baby_id ? babies.find(b => b.id === e.baby_id) : null;
    const href = baby ? `/babies/${slugMap?.get(baby.id) || baby.id}/` : '';
    const when = e.end_date ? `${fmtEventDate(e.date)}〜${fmtEventDate(e.end_date)}` : `${fmtEventDate(e.date)}${e.time ? ` ${e.time}〜` : ''}`;
    return `<li style="margin:0 0 .7rem;padding:.8rem 1rem;background:#fff;border:1px solid #d6efe4;border-radius:12px;line-height:1.65;">
      <div style="color:#0a7a5c;font-weight:700;font-size:.92rem;">${esc(when)}</div>
      <div style="font-weight:700;">${href ? `<a href="${esc(href)}" style="color:inherit;">${esc(e.title)}</a>` : esc(e.title)}</div>
      <div style="font-size:.88rem;color:#4d655b;">${esc(e.zoo_name)}${e.note ? `｜${esc(e.note)}` : ''}</div>
      <div style="font-size:.85rem;margin-top:.3rem;"><a href="${esc(calendarAddUrl(e, href ? SITE_BASE + href : SITE_BASE + '/'))}" target="_blank" rel="noopener" data-link-type="calendar-add" data-zoo-name="${esc(e.zoo_name)}" style="color:#0a7a5c;font-weight:700;">カレンダーに入れる</a>　<a href="${esc(e.source_url)}" target="_blank" rel="noopener" data-link-type="official" data-zoo-name="${esc(e.zoo_name)}" style="color:#0a7a5c;">公式発表</a></div>
    </li>`;
  }).join('');
}

// ─── 今週の赤ちゃんニュース（/weekly/） ─────────────────────────────
// 正本は data/weekly-news.json。日次調査が毎日書き足し、号の date（公開日・金曜）以降のビルドで表示される。
// 1号1ページにはせず、最新号の下に過去の号を重ねる（内容の薄いページを増やさないため）。
const WEEKLY_KEEP = 12;
const WEEKLY_TYPE_COLOR = { '誕生': '#b3402a', '名前決定': '#0a7a5c', '公開': '#8a5a00', '移動': '#3f5fa8' };
let weeklyIssuesCache = null;

function loadWeeklyIssues() {
  if (weeklyIssuesCache) return weeklyIssuesCache;
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  try {
    const rows = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/weekly-news.json'), 'utf-8')).issues || [];
    const today = jstToday();
    weeklyIssuesCache = rows
      .filter(i => i && [i.date, i.from, i.to].every(d => ymd.test(d || '')) && i.date <= today)
      .map(i => ({ ...i, items: (i.items || []).filter(n => {
        const ok = n && n.title && n.body && n.zoo_name && ymd.test(n.date || '') && /^https:\/\//.test(n.source_url || '');
        if (!ok) console.warn(`   ⚠️  weekly-news ${i.date}: 項目不足のため省略: ${n && n.title}`);
        return ok;
      }) }))
      .filter(i => i.items.length)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, WEEKLY_KEEP);
  } catch (e) {
    console.warn(`   ⚠️  weekly-news.json 読込スキップ: ${e.message}`);
    weeklyIssuesCache = [];
  }
  return weeklyIssuesCache;
}

function weeklyRange(issue) { return `${fmtMonthDay(issue.from)}〜${fmtMonthDay(issue.to)}`; }

function weeklyBaby(n, babies) { return n.baby_id ? babies.find(b => b.id === n.baby_id) : null; }

function weeklyTypeHtml(type) {
  return type ? `<span style="font-weight:700;color:${WEEKLY_TYPE_COLOR[type] || '#4d655b'};">${esc(type)}</span>` : '';
}

/** これから7日間に1〜3歳の誕生日を迎える子 */
function weeklyBirthdays(babies) {
  const days = [];
  for (let i = 0; i < 7; i++) days.push(new Date(Date.parse(jstToday()) + i * 86400000).toISOString().slice(0, 10));
  return babies.filter(b => b.birthday && !isGone(b)).map(b => {
    const day = days.find(d => d.slice(5) === String(b.birthday).slice(5, 10));
    const age = day ? Number(day.slice(0, 4)) - Number(String(b.birthday).slice(0, 4)) : 0;
    return { b, day, age };
  }).filter(x => x.age >= 1 && x.age <= 3).sort((a, c) => a.day.localeCompare(c.day));
}

function weeklyHtml(babies, slugMap) {
  const [latest, ...past] = loadWeeklyIssues();
  const canonical = `${SITE_BASE}/weekly/`;
  const range = weeklyRange(latest);
  const title = `今週の動物園の赤ちゃんニュース（${range}）｜どうベビ`;
  const desc = `${range}に動物園・水族館が発表した赤ちゃんのニュース${latest.items.length}件。${latest.items.slice(0, 2).map(n => n.title).join('、')}ほか。毎週金曜の朝に更新します。`;
  const hrefOf = (b) => `/babies/${slugMap?.get(b.id) || b.id}/`;
  const link = 'color:#0a7a5c;font-weight:700;';

  const items = latest.items.map(n => {
    const b = weeklyBaby(n, babies);
    const v = b && b.visit;
    const visit = v && v.note && (v.status === 'open' || v.status === 'pre')
      ? `<p style="margin:.6rem 0 0;padding:.5rem .8rem;background:#f0f7f4;border-radius:10px;font-size:.88rem;"><strong>${v.status === 'open' ? '会える場所と時間' : 'まだ公開前'}</strong>　${esc(v.note)}${v.checked ? `（${esc(fmtMonthDay(v.checked))}確認）` : ''}</p>` : '';
    return `<article style="margin:0 0 1rem;padding:1rem;background:#fff;border:1px solid #d6efe4;border-radius:14px;">
      <div style="display:flex;gap:.9rem;align-items:center;">
        ${rowThumbHtml(b || { species: n.species }, n.species || n.title)}
        <div style="min-width:0;">
          <div style="font-size:.85rem;color:#4d655b;">${weeklyTypeHtml(n.type)}　<time datetime="${n.date}">${esc(fmtEventDate(n.date))}発表</time></div>
          <h3 style="margin:.15rem 0;font-size:1.05rem;line-height:1.5;">${b ? `<a href="${esc(hrefOf(b))}" style="color:inherit;">${esc(n.title)}</a>` : esc(n.title)}</h3>
          <div style="font-size:.85rem;color:#4d655b;">📍 ${esc(n.zoo_name)}</div>
        </div>
      </div>
      <p style="margin:.7rem 0 0;line-height:1.85;">${esc(n.body)}</p>
      ${visit}
      <p style="margin:.6rem 0 0;font-size:.88rem;">${b ? `<a href="${esc(hrefOf(b))}" style="${link}">この子のページ</a>　` : ''}<a href="${esc(n.source_url)}" target="_blank" rel="noopener" data-link-type="official" data-zoo-name="${esc(n.zoo_name)}" style="color:#0a7a5c;">公式発表</a></p>
    </article>`;
  }).join('');

  const horizon = new Date(Date.parse(jstToday()) + 21 * 86400000).toISOString().slice(0, 10);
  const events = upcomingEventsHtml(babies, slugMap, { to: horizon });
  const birthdays = weeklyBirthdays(babies).map(({ b, day, age }) =>
    `<li style="margin:0 0 .4rem;">${esc(fmtEventDate(day))}　<a href="${esc(hrefOf(b))}" style="${link}">${esc(babyCardHeading(b))}</a> ${age}歳（${esc([b.species, b.zoo_name].filter(Boolean).join('・'))}）</li>`).join('');
  const pastHtml = past.map(i => `<section id="w-${i.date}" style="margin:0 0 1.2rem;">
      <h3 style="font-size:1rem;margin:0 0 .4rem;">${esc(i.from.slice(0, 4))}年${esc(weeklyRange(i))}</h3>
      <ul style="margin:0;padding-left:1.2rem;line-height:1.8;">${i.items.map(n => {
        const b = weeklyBaby(n, babies);
        return `<li>${weeklyTypeHtml(n.type)} <a href="${esc(b ? hrefOf(b) : n.source_url)}"${b ? '' : ' target="_blank" rel="noopener"'} style="color:#0a7a5c;">${esc(n.title)}</a>（${esc(n.zoo_name)}）</li>`;
      }).join('')}</ul>
    </section>`).join('');

  // 毎週金曜8時の予定としてGoogleカレンダーに入れるリンク（再訪のきっかけ）
  const fri = new Date(Date.parse(jstToday()) + 86400000);
  while (fri.getUTCDay() !== 5) fri.setUTCDate(fri.getUTCDate() + 1);
  const friday = fri.toISOString().slice(0, 10).replace(/-/g, '');
  const remind = `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: '今週の赤ちゃんニュース（どうベビ）', dates: `${friday}T080000/${friday}T081500`, ctz: 'Asia/Tokyo', recur: 'RRULE:FREQ=WEEKLY;BYDAY=FR', details: canonical }).toString()}`;

  const org = { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE };
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: `今週の動物園の赤ちゃんニュース（${range}）`, description: desc, url: canonical,
    datePublished: latest.date, dateModified: latest.date, author: org, publisher: org, mainEntityOfPage: canonical,
  });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '今週の赤ちゃんニュース', item: canonical },
    ],
  });
  const h2 = 'font-size:1.2rem;margin:0 0 .8rem;';

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(latest.items.map(n => weeklyBaby(n, babies)).filter(Boolean)), title, desc, canonical, jsonLd, extraJsonLd: breadcrumbLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <section class="page-hero">
    <h1 class="page-title">今週の赤ちゃんニュース</h1>
    <p class="page-subtitle">${esc(fmtEventDate(latest.from))}〜${esc(fmtEventDate(latest.to))}の発表　毎週金曜の朝に更新</p>
  </section>

  ${latest.lead ? `<p style="margin:1.2rem 0;line-height:1.9;">${esc(latest.lead)}</p>` : ''}

  <section style="margin:1.5rem 0;">
    <h2 style="${h2}">今週のニュース ${latest.items.length}件</h2>
    ${items}
    <p style="font-size:.85rem;color:#4d655b;margin:0;">園や運営会社の公式発表で確認できたものだけを載せています。展示は体調や天候で変わるため、おでかけ前に公式サイトをご確認ください。</p>
  </section>

  <p style="margin:1.8rem 0;padding:1rem;background:#fff1d4;border-radius:12px;line-height:1.8;">次の号も金曜の朝に出します。<a href="${esc(remind)}" target="_blank" rel="noopener" data-link-type="calendar-add" style="${link}">毎週の予定をカレンダーに入れる</a></p>

  ${events ? `<section style="margin:1.8rem 0;">
    <h2 style="${h2}">これから3週間の予定</h2>
    <ul style="list-style:none;margin:0;padding:0;">${events}</ul>
  </section>` : ''}

  ${birthdays ? `<section style="margin:1.8rem 0;">
    <h2 style="${h2}">もうすぐ誕生日の子</h2>
    <ul style="list-style:none;margin:0;padding:0;line-height:1.8;">${birthdays}</ul>
  </section>` : ''}

  ${pastHtml ? `<section style="margin:1.8rem 0;">
    <h2 style="${h2}">これまでのニュース</h2>
    ${pastHtml}
  </section>` : ''}

  ${areaQuickNav()}
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

/** トップページの「今週の赤ちゃんニュース」 */
function weeklyHomeHtml() {
  const latest = loadWeeklyIssues()[0];
  if (!latest) return '';
  const rows = latest.items.slice(0, 3).map(n => `<li style="margin:0 0 .45rem;line-height:1.55;">${weeklyTypeHtml(n.type)}　${esc(n.title)}</li>`).join('');
  return `
    <section class="dbb-sec" aria-labelledby="weekly-title" style="margin-top:18px">
      <div class="dbb-sech">
        <div>
          <h2 id="weekly-title" class="dbb-sect"><span class="dbb-dot" style="background:#e8663d"></span>今週の赤ちゃんニュース</h2>
          <p class="dbb-sec__sub">${esc(weeklyRange(latest))}の発表・毎週金曜に更新</p>
        </div>
        <a class="dbb-sec__more" href="/weekly/">全${latest.items.length}件 ›</a>
      </div>
      <a href="/weekly/" style="display:block;padding:14px 16px 8px;border-radius:14px;background:#fff;border:1px solid #d6efe4;color:inherit;text-decoration:none;">
        <ul style="list-style:none;margin:0;padding:0;font-size:.95rem;">${rows}</ul>
      </a>
    </section>
`;
}

/** 園ごとのチケット導線（その園の販売ページがある場合だけ1行出す） 2026-12-28 */
function zooTicketLine(zooName) {
  const data = ZOO_AFFILIATE_MAP[zooName];
  if (!data || !data.asoview_url) return '';
  return `<p style="margin:.2rem 0 .8rem;font-size:.9rem;"><a href="${esc(data.asoview_url)}" target="_blank" rel="noopener sponsored" data-link-type="ticket-special" data-zoo-name="${esc(zooName)}" style="color:#0a7a5c;font-weight:700;">🎟️ ${esc(zooName)}のチケットを事前予約</a> <small style="color:#777;">広告</small></p>`;
}

/** 特集ページ用：掲載園のうち販売ページがある園だけを1か所にまとめる（なければ何も出さない） */
function zooTicketSection(babies, limit = 8) {
  const lines = [...new Set(babies.map(b => b.zoo_name).filter(Boolean))].map(zooTicketLine).filter(Boolean).slice(0, limit);
  return lines.length ? `<section style="margin:1.8rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .6rem;">事前にチケットを買える園</h2>
    ${lines.join('')}
  </section>` : '';
}

// 春の特集：年が変わっても同じURL（/specials/spring/）を使い、検索評価を引き継ぐ。
// 年次更新は SPRING_YEAR と SPRING_HOLIDAYS を変えるだけ。旧 /specials/spring-2026/ は301。
const SPRING_YEAR = 2027;
const SPRING_HOLIDAYS = [
  ['春分の日の3連休', '3月20日（土）〜22日（月・振替休日）'],
  ['ゴールデンウィーク後半', '5月1日（土）〜5日（水・祝）'],
];

/** 前年3月〜当年5月生まれ＝その春に会える、おおむね1歳までの子 */
function inSpringWindow(b) {
  const d = String((b && b.birthday) || '').slice(0, 10);
  return d >= `${SPRING_YEAR - 1}-03-01` && d <= `${SPRING_YEAR}-05-31`;
}

function springSpecialHtml(babies, slugMap) {
  const inWindow = inSpringWindow;
  // 直リンク写真だけでなく、公式投稿の埋め込みがある子も含める（以前はここで落ちていた）
  const hasPhoto = hasVisual;
  const byNewest = (a, b) => String(b.birthday).localeCompare(String(a.birthday));

  // 写真あり＆誕生日ありに限定（PROP-20260608-01。inWindow が null 誕生日を除外）。
  const springBabies = babies.filter(b => inWindow(b) && hasPhoto(b)).sort(byNewest);

  // 地域グルーピング（/area/ と同一の REGIONS を再利用）
  const prefRegion = {};
  REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { prefRegion[p] = rn; }));
  const regionMap = new Map();
  for (const b of springBabies) {
    const rn = prefRegion[b.prefecture || ZOOS.find(z => z.db_name === b.zoo_name)?.prefecture] || 'その他';
    if (!regionMap.has(rn)) regionMap.set(rn, []);
    regionMap.get(rn).push(b);
  }
  const regionOrder = REGIONS.map(([rn]) => rn).filter(rn => regionMap.has(rn));
  if (regionMap.has('その他')) regionOrder.push('その他');

  // メタを実掲載種に動的整合（ハードコード撤廃）
  const speciesList = [...new Set(springBabies.map(b => b.species).filter(Boolean))];
  const speciesPhrase = speciesList.slice(0, 4).join('・') || '人気の動物';
  const prefSet = new Set(springBabies.map(b => b.prefecture).filter(Boolean));

  const title = `${SPRING_YEAR}年春 動物園で会える赤ちゃん｜地域別ガイドと命名式・公開予定｜どうベビ`;
  const desc = `${SPRING_YEAR}年の春休み・ゴールデンウィークに動物園で会いたい赤ちゃん${springBabies.length}頭を地域別に紹介。${speciesPhrase}など。命名式や公開開始の予定も公式発表をもとに随時更新しています。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/spring/`;

  const upcoming = upcomingEventsHtml(babies, slugMap);
  const gw = gwState(babies);
  const gwLink = gw.active ? `<p style="margin:.6rem 0 0;"><a href="/specials/golden-week/" style="color:#0a7a5c;font-weight:700;">ゴールデンウィークに開いている園の一覧を見る →</a></p>` : '';
  const ticketZoos = [...new Set(springBabies.map(b => b.zoo_name).filter(Boolean))].map(zooTicketLine).join('');

  const sections = regionOrder.map(rn => {
    const list = regionMap.get(rn).sort(byNewest);
    const cards = list.map(b => zooBabyCardHtml(b, slugMap)).join('');
    return `<section style="margin:1.8rem 0;">
      <h2 style="font-size:1.2rem;margin:0 0 1rem;border-bottom:2px solid #d6efe4;padding-bottom:.35rem;">\u{1F4CD} ${esc(rn)}で会える赤ちゃん <span style="font-size:.82rem;color:#888;font-weight:normal;">${list.length}頭</span></h2>
      <div class="baby-grid">${cards}</div>
    </section>`;
  }).join('');

  const faqItems = [
    { q: '動物園の赤ちゃんはいつ見頃ですか？', a: '生後2〜6か月ごろは活発に動き、親子の様子も観察しやすい見頃です。午前中の涼しい時間帯に活動的なことが多いので、開園直後の来園がおすすめです。' },
    { q: '赤ちゃんは毎日会えますか？公開状況の見方は？', a: '各カードに「\u{1F7E2} 公開中（一般公開中）」「\u{1F7E1} 公開前」のバッジを表示しています。\u{1F7E2} は通常展示で会えますが、体調・天候・季節で展示時間や場所が変わることがあります。おでかけ前に各動物園の公式サイトやSNSで当日の展示状況をご確認ください。' },
    { q: '予約やチケットは必要ですか？', a: '多くの動物園は当日入園できますが、前売り券を用意しておくと当日スムーズです。混雑期は入場制限がある園もあるため、公式サイトで最新情報を確認してからのお出かけが安心です。' },
    { q: '近くの動物園の赤ちゃんはどう探せますか？', a: 'このページは地域別にまとめています。さらに詳しく探すなら、エリア別ハブから全国の動物園と赤ちゃんを地域でしぼり込めます。' },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })),
  });
  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">\u{2753} お出かけ前によくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: `${SPRING_YEAR}年春 動物園で会える赤ちゃん — 地域別ガイド`,
    description: desc, url: canonical,
    datePublished: '2026-05-21', dateModified: new Date().toISOString().slice(0, 10),
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });
  const extraJsonLd = `<script type="application/ld+json">${faqLd}</script>`;
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '特集', item: `${SITE_BASE}/specials/` },
      { '@type': 'ListItem', position: 3, name: `${SPRING_YEAR}年春の赤ちゃん特集`, item: canonical },
    ],
  });

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(springBabies), title, desc, canonical, jsonLd, extraJsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <section class="page-hero">
    <h1 class="page-title">\u{1F338} ${SPRING_YEAR}年春<br>動物園で会える赤ちゃん</h1>
    <p class="page-subtitle">春休み・ゴールデンウィークに会いたい${springBabies.length}頭を地域別に</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.8;">
    <p>${SPRING_YEAR}年の春に会える、<strong>${SPRING_YEAR - 1}年3月以降に生まれた赤ちゃん</strong>を地域別にまとめました。新しい誕生や名前の決定があるたびに書き足しています。</p>
    <p style="margin:.6rem 0 0;">おでかけしやすい連休：</p>
    <ul style="margin:.2rem 0 0;padding-left:1.3rem;">${SPRING_HOLIDAYS.map(([n, d]) => `<li><strong>${esc(n)}</strong> ${esc(d)}</li>`).join('')}</ul>
    ${gwLink}
    <p style="margin:.6rem 0 0;">気になる子はカードのハートを押すと<a href="/favorites/" style="color:#0a7a5c;font-weight:700;">お気に入り</a>に残り、次に来たときすぐ見つかります。</p>
  </section>

  ${upcoming ? `<section style="margin:1.8rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">これからの予定</h2>
    <ul style="list-style:none;margin:0;padding:0;">${upcoming}</ul>
    <p style="font-size:.85rem;color:#666;margin:.3rem 0 0;">動物の体調などで変わることがあります。おでかけ前に公式発表をご確認ください。</p>
  </section>` : ''}

  ${sections || '<p>赤ちゃん情報を準備中です。</p>'}

  ${featuredZoosBlock(babies)}

  ${ticketZoos ? `<section style="margin:1.8rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .6rem;">事前にチケットを買える園</h2>
    ${ticketZoos}
  </section>` : ''}

  ${visibleFaq}

  ${popularSpeciesNav(babies)}

  ${areaQuickNav()}

  ${seasonCrossNav('spring')}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}


// ─── ゴールデンウィーク特集（/specials/golden-week/・毎年同じURL）──────────
// 春の特集との違い：「どの園がGWのどの日に開いているか」を公式発表で確かめた園だけを載せる。
// 正本は data/gw-info.json。赤ちゃんがいる確認済みの園が GW_MIN_ZOOS 園そろうまではページを作らず、
// リンクもサイトマップも出さない（薄いページを検索に出さないため）。そろえば次のビルドで自動公開される。
// 連休が終わってもページは残し、翌年ぶんがそろったら gw-info.json を年ごと差し替える。
const GW_MIN_ZOOS = 8;
let gwPublishedNow = false; // main() で赤ちゃんデータ取得後に確定する

function loadGwInfo() {
  try {
    const g = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/gw-info.json'), 'utf-8'));
    const ymd = /^\d{4}-\d{2}-\d{2}$/;
    if (!ymd.test(g.start || '') || !ymd.test(g.end || '')) throw new Error('start / end がありません');
    const zoos = (g.zoos || []).filter(z => {
      const ok = z && ZOOS.some(x => x.db_name === z.zoo_name) && Array.isArray(z.closed) && z.closed.every(d => ymd.test(d))
        && z.hours && /^https?:\/\//.test(z.source_url || '') && ymd.test(z.checked || '');
      if (!ok) console.warn(`   ⚠️  gw-info.json: 項目不足のため除外 ${z && z.zoo_name}`);
      return ok;
    });
    return { start: g.start, end: g.end, zoos };
  } catch (e) {
    console.warn(`   ⚠️  gw-info.json 読込スキップ: ${e.message}`);
    return null;
  }
}

let gwCache = null;
function gwState(babies) {
  if (gwCache && gwCache.src === babies) return gwCache;
  const info = loadGwInfo();
  const none = { src: babies, info, zoos: [], babies: [], published: false, active: false };
  if (!info) return (gwCache = none);
  // 連休の時点でおおむね1歳2か月までの子。写真か公式投稿があり、連休までに公開される子に限る
  const from = `${Number(info.start.slice(0, 4)) - 1}-03-01`;
  const ok = babies.filter(b => {
    const d = String(b.birthday || '').slice(0, 10);
    if (!(d >= from && d <= info.end) || !hasVisual(b)) return false;
    return b.display_status !== 'pre' || (b.public_date && String(b.public_date).slice(0, 10) <= info.end);
  }).sort((a, b) => String(b.birthday).localeCompare(String(a.birthday)));
  const zoos = info.zoos
    .map(z => ({ ...z, master: ZOOS.find(x => x.db_name === z.zoo_name), babies: ok.filter(b => b.zoo_name === z.zoo_name) }))
    .filter(z => z.babies.length)
    .sort((a, b) => b.babies.length - a.babies.length);
  const published = zoos.length >= GW_MIN_ZOOS;
  gwCache = { src: babies, info, zoos, babies: zoos.flatMap(z => z.babies), published, active: published && jstToday() <= info.end };
  return gwCache;
}

function goldenWeekSpecialHtml(babies, slugMap) {
  const { info, zoos, babies: list, active } = gwState(babies);
  const year = info.start.slice(0, 4);
  const days = [];
  for (let d = new Date(`${info.start}T00:00:00Z`); d.toISOString().slice(0, 10) <= info.end; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  const canonical = `${SITE_BASE}/specials/golden-week/`;
  const title = `${year}年ゴールデンウィーク 赤ちゃんに会える動物園｜開園日と休園日｜どうベビ`;
  const desc = `${year}年のゴールデンウィークに赤ちゃんに会える動物園${zoos.length}園の開園日・休園日・開園時間を、公式発表で確認してまとめました。会える赤ちゃんは${list.length}頭。日ごとの早見表つきです。`;
  const checked = zoos.map(z => z.checked).sort().pop();

  const allOpen = zoos.filter(z => !days.some(d => z.closed.includes(d)));
  const th = 'padding:.45rem .15rem;border-bottom:2px solid #d6efe4;text-align:center;white-space:nowrap;';
  const td = 'padding:.45rem .15rem;border-bottom:1px solid #e3efe8;text-align:center;';
  const table = `<div style="overflow-x:auto;background:#fff;border:1px solid #d6efe4;border-radius:12px;padding:.4rem;">
    <table style="width:100%;border-collapse:collapse;font-size:.85rem;">
      <thead><tr><th scope="col" style="${th}text-align:left;">園</th>${days.map(d => { const [md, w] = fmtEventDate(d).split('（'); return `<th scope="col" style="${th}">${md}<br><span style="font-weight:normal;">${w.replace('）', '')}</span></th>`; }).join('')}</tr></thead>
      <tbody>${zoos.map(z => `<tr><th scope="row" style="${td}text-align:left;min-width:6.5rem;"><a href="#gw-${esc(z.master.slug)}" style="color:#0a7a5c;">${esc(z.master.name)}</a></th>${days.map(d => z.closed.includes(d) ? `<td style="${td}background:#f3f3f3;color:#b3402a;font-weight:700;">休</td>` : `<td style="${td}color:#0a7a5c;"><span role="img" aria-label="開園">○</span></td>`).join('')}</tr>`).join('')}</tbody>
    </table>
  </div>`;

  const events = active ? upcomingEventsHtml(babies, slugMap, { from: info.start, to: info.end }) : '';
  const sections = zoos.map(z => {
    const closed = days.filter(d => z.closed.includes(d));
    return `<section id="gw-${esc(z.master.slug)}" style="margin:1.8rem 0;">
      <h2 style="font-size:1.15rem;margin:0 0 .5rem;"><a href="/zoos/${esc(z.master.slug)}/" style="color:#0a7a5c;text-decoration:none;">${esc(z.master.name)}</a> <span style="font-size:.82rem;color:#666;font-weight:normal;">${esc(z.master.prefecture)}・${z.babies.length}頭</span></h2>
      <div style="margin:0 0 .8rem;padding:.7rem .9rem;background:rgba(255,255,255,0.6);border-radius:10px;font-size:.88rem;line-height:1.7;">
        <div><strong>休園日</strong> ${closed.length ? closed.map(d => esc(fmtEventDate(d))).join('、') : '期間中は毎日開園'}</div>
        <div><strong>開園時間</strong> ${esc(z.hours)}</div>
        ${z.note ? `<div>${esc(z.note)}</div>` : ''}
        <div><a href="${esc(z.source_url)}" target="_blank" rel="noopener" data-link-type="official" data-zoo-name="${esc(z.zoo_name)}" style="color:#0a7a5c;">公式発表</a>（${esc(fmtEventDate(z.checked))}に確認）</div>
      </div>
      <div class="baby-grid">${z.babies.map(b => zooBabyCardHtml(b, slugMap)).join('')}</div>
    </section>`;
  }).join('');

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: `${year}年ゴールデンウィーク 赤ちゃんに会える動物園`,
    description: desc, url: canonical, dateModified: checked,
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '特集', item: `${SITE_BASE}/specials/` },
      { '@type': 'ListItem', position: 3, name: 'ゴールデンウィーク特集', item: canonical },
    ],
  });
  const p = 'margin:.6rem 0 0;';

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(list), title, desc, canonical, jsonLd, extraJsonLd: `<script type="application/ld+json">${breadcrumbLd}</script>` })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <section class="page-hero">
    <h1 class="page-title">\u{1F38F} ${year}年ゴールデンウィーク<br>赤ちゃんに会える動物園</h1>
    <p class="page-subtitle">開園日を確認できた${zoos.length}園・赤ちゃん${list.length}頭</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.8;">
    ${active ? '' : `<p style="margin:0 0 .6rem;"><strong>${year}年のゴールデンウィークは終わりました。</strong>下の開園日は${year}年のものです。今会える子は<a href="/babies/" style="color:#0a7a5c;font-weight:700;">赤ちゃん一覧</a>で確認できます。</p>`}
    <p style="margin:0;">${esc(fmtEventDate(info.start))}〜${esc(fmtEventDate(info.end))}の開園日を、各園の公式発表で確認できた園だけ載せています。${allOpen.length ? `期間中に休園日がないのは${allOpen.length}園です。` : ''}</p>
    <p style="${p}font-size:.88rem;">最後に確認した日：${esc(fmtEventDate(checked))}。赤ちゃんの展示は体調や天候で変わります。おでかけ前に公式サイトをご確認ください。</p>
  </section>

  <section style="margin:1.8rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">開園日の早見表</h2>
    ${table}
    <p style="font-size:.82rem;color:#666;margin:.4rem 0 0;">○＝開園　休＝休園日</p>
  </section>

  ${events ? `<section style="margin:1.8rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">連休中の予定</h2>
    <ul style="list-style:none;margin:0;padding:0;">${events}</ul>
  </section>` : ''}

  ${sections}

  ${active ? zooTicketSection(list) : ''}

  ${areaQuickNav()}

  ${seasonCrossNav('gw')}
</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}


// ─── 夏の特集ページ ──────────────────────────────────────

function summerSpecialHtml(babies, slugMap) {
  // 季節ウィンドウ: 2025-09〜2026-08 生まれ（夏に会える新しめのベビー）
  const inWindow = (b) => {
    if (!b.birthday) return false;
    const m = b.birthday.match(/^(\d{4})-(\d{2})-/);
    if (!m) return false;
    const y = Number(m[1]), mo = Number(m[2]);
    return (y === 2026 && mo >= 1 && mo <= 8) || (y === 2025 && mo >= 9);
  };
  const hasPhoto = (b) => !!(b.thumbnail_url || b.withheld_photo);
  const byNewest = (a, b) => String(b.birthday).localeCompare(String(a.birthday));
  const summerBabies = babies.filter(b => inWindow(b) && hasPhoto(b)).sort(byNewest);

  const prefRegion = {};
  REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { prefRegion[p] = rn; }));
  const regionMap = new Map();
  for (const b of summerBabies) {
    const rn = prefRegion[b.prefecture] || 'その他';
    if (!regionMap.has(rn)) regionMap.set(rn, []);
    regionMap.get(rn).push(b);
  }
  const regionOrder = REGIONS.map(([rn]) => rn).filter(rn => regionMap.has(rn));
  if (regionMap.has('その他')) regionOrder.push('その他');

  const speciesList = [...new Set(summerBabies.map(b => b.species).filter(Boolean))];
  const speciesPhrase = speciesList.slice(0, 4).join('・') || '人気の動物';
  const prefSet = new Set(summerBabies.map(b => b.prefecture).filter(Boolean));

  const title = '2026年 夏休み・お盆に会える動物園の赤ちゃん｜地域別おでかけガイド｜どうベビ';
  const desc = `2026年の夏休み・お盆のおでかけに。全国の動物園で会える赤ちゃん${summerBabies.length}頭を地域別にまとめました。${speciesPhrase}など、公開状況つきで「いま会えるベビー」がひと目でわかる地域別おでかけガイドです。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/summer-2026/`;

  const sections = regionOrder.map(rn => {
    const list = regionMap.get(rn).sort(byNewest);
    const cards = list.map(b => zooBabyCardHtml(b, slugMap)).join('');
    return `<section style="margin:1.8rem 0;">
      <h2 style="font-size:1.2rem;margin:0 0 1rem;border-bottom:2px solid #d6efe4;padding-bottom:.35rem;">📍 ${esc(rn)}で会える赤ちゃん <span style="font-size:.82rem;color:#888;font-weight:normal;">${list.length}頭</span></h2>
      <div class="baby-grid">${cards}</div>
    </section>`;
  }).join('');

  const faqItems = [
    { q: '夏の動物園は赤ちゃんに会いやすいですか？', a: '夏は前年〜春に生まれた赤ちゃんがすくすく育ち、活発に動く姿を観察しやすい時期です。暑い日中は動物が日陰で休むことも多いので、開園直後の午前中の来園がおすすめです。' },
    { q: '赤ちゃんは毎日会えますか？公開状況の見方は？', a: '各カードに「🟢 公開中（一般公開中）」「🟡 公開前」のバッジを表示しています。🟢 は通常展示で会えますが、体調・天候・季節で展示時間や場所が変わることがあります。おでかけ前に各動物園の公式サイトやSNSで当日の展示状況をご確認ください。' },
    { q: '夏のお出かけで気をつけることは？', a: '熱中症対策として、帽子・水分・日陰での休憩をこまめに。屋内展示や水辺の動物を組み合わせると涼しく楽しめます。前売り券を用意しておくと当日スムーズです。' },
    { q: 'お盆に動物園の赤ちゃんに会えますか？', a: 'お盆期間もほとんどの動物園は開園していますが、来園者が増えて混雑しやすく、臨時の開園時間や入園制限が設けられることもあります。おでかけ前に各動物園の公式サイトで開園日・時間と当日の展示状況をご確認ください。' },
    { q: '夏休みの自由研究に動物園の赤ちゃんは使えますか？', a: '赤ちゃんの誕生日・種類・成長の様子は、観察日記や自由研究の題材にぴったりです。各赤ちゃんのページで誕生日や種の解説を確認し、実際に会いに行って気づいたことをまとめると、オリジナルの研究になります。' },
    { q: '近くの動物園の赤ちゃんはどう探せますか？', a: 'このページは地域別にまとめています。さらに詳しく探すなら、エリア別ハブから全国の動物園と赤ちゃんを地域でしぼり込めます。' },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })),
  });
  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">❓ 夏休み・お盆のおでかけ前によくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;

  const outingGuide = `<section style="margin:2rem 0;padding:1.1rem 1.2rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.9;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">\uD83E\uDDF3 夏休み・お盆の動物園おでかけガイド</h2>
    <ul style="margin:0;padding-left:1.2rem;">
      <li><strong>涼しく回るなら午前中</strong>：暑い日中は動物が日陰で休みがち。開園直後〜午前中は、赤ちゃんが活発に動く姿を見やすい時間帯です。</li>
      <li><strong>お盆期間は混雑・開園時間に注意</strong>：お盆（8月中旬）は来園者が増え、臨時の開園時間や整理券制になる園もあります。おでかけ前に各動物園の公式サイトで当日の情報を確認しましょう。</li>
      <li><strong>暑さ対策を万全に</strong>：帽子・水分・日陰での休憩をこまめに。屋内展示や水辺の動物（カワウソ・ペンギン・カバなど）を組み合わせると涼しく楽しめます。</li>
      <li><strong>前売り券で並ばず入園</strong>：夏休みは窓口が混みやすいので、電子チケットの事前購入がスムーズです。</li>
      <li><strong>夏休みの自由研究にも</strong>：赤ちゃんの誕生日や成長の様子は、観察日記や自由研究の題材にぴったり。各ページの誕生日・種の解説もあわせてどうぞ。</li>
    </ul>
  </section>`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: '2026年 夏休み・お盆に会える動物園の赤ちゃん — 地域別おでかけガイド',
    description: desc, url: canonical,
    datePublished: '2026-06-11', dateModified: new Date().toISOString().slice(0, 10),
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });
  const extraJsonLd = `<script type="application/ld+json">${faqLd}</script>`;
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '特集', item: `${SITE_BASE}/specials/` },
      { '@type': 'ListItem', position: 3, name: '夏休み・お盆に会える赤ちゃん', item: canonical },
    ],
  });

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(summerBabies), title, desc, canonical, jsonLd, extraJsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <section class="page-hero">
    <h1 class="page-title">☀️ 2026年 夏休み・お盆に会える<br>動物園の赤ちゃん</h1>
    <p class="page-subtitle">全国 ${prefSet.size}都道府県・${summerBabies.length}頭｜夏休みのおでかけ地域別ガイド</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.8;">
    <p>夏休みのお出かけ先に、動物園の赤ちゃんはいかが？<strong>${esc(speciesPhrase)}</strong>──いま全国の動物園では、たくさんの赤ちゃんがすくすく育っています。</p>
    <p>このページでは、全国の赤ちゃんを<strong>地域別</strong>にご紹介。各カードの<strong>公開状況バッジ</strong>で「いま会えるか」もひと目でわかります。暑い時季は午前中が見頃。お近くの動物園を見つけて、会いに行く参考にどうぞ。</p>
    <p style="margin-top:.6rem;"><a href="/area/" style="color:#0a7a5c;font-weight:700;text-decoration:none;">🗾 地域・エリアからもっと探す →</a></p>
  </section>

  ${sections || '<p>赤ちゃん情報を準備中です。</p>'}

  ${featuredZoosBlock(babies)}

  ${genericAsoviewCta('お近くの動物園の電子チケット。当日窓口と同じ料金で、並ばず入園。')}

  ${visibleFaq}

  ${popularSpeciesNav(babies)}

  ${areaQuickNav()}

  ${outingGuide}

  ${seasonCrossNav('summer')}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}


/**
 * 特集ハブ: 絶滅危惧種の赤ちゃん特集（/specials/endangered/）
 * 在籍する絶滅危惧種（IUCN: CR/EN/VU/NT）の赤ちゃんを保全ランク順に紹介する
 * オリジナルのまとめ記事。各 baby 個別ページへ内部リンクを集約して回遊と被リンクを促す。
 */
/**
 * 特集ハブ: コビトカバの赤ちゃん特集（/specials/kobitokaba/）
 * 話題性の高い種の単独特集（特集型の横展開・検索需要の捕捉）
 */
function redPandaSpecialHtml(babies, slugMap) {
  const SPECIES = 'レッサーパンダ';
  const info = SPECIES_INFO[SPECIES] || {};
  const targets = babies
    .filter(b => b.species === SPECIES)
    .sort((a, b) => String(b.birthday || '').localeCompare(String(a.birthday || '')));
  const count = targets.length;
  const zooSet = new Set(targets.map(b => b.zoo_name).filter(Boolean));
  const zooCount = zooSet.size;

  const title = `レッサーパンダの赤ちゃんに会える動物園｜全国${zooCount}園${count}頭の最新情報 | どうベビ`;
  const desc = `日本の動物園で会えるレッサーパンダの赤ちゃんを特集。全国${zooCount}園・${count}頭の公開状況・誕生日・見どころ・チケット情報をまとめてご紹介。出産は初夏が中心で、赤ちゃんの公開は夏〜秋が見頃。IUCNレッドリストで絶滅危惧種（EN）に指定される人気者です。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/red-panda/`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: 'レッサーパンダの赤ちゃん特集 — 日本の動物園で会える人気者のベビー',
    description: desc,
    url: canonical,
    datePublished: '2026-06-26',
    dateModified: new Date().toISOString().slice(0, 10),
    author: { '@type': 'Organization', name: 'どうベビ編集部', url: SITE_BASE },
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });

  const faq = [
    { q: 'レッサーパンダの赤ちゃんはどこの動物園で会えますか？', a: count > 0 ? `現在、レッサーパンダの赤ちゃんは全国${zooCount}園で会えます。${[...zooSet].join('・')}で公開されています。` : '現在、公開中のレッサーパンダの赤ちゃん情報はありません。最新の誕生情報を随時更新しています。' },
    { q: 'レッサーパンダの赤ちゃんの見頃はいつですか？', a: 'レッサーパンダの出産は初夏（6〜7月ごろ）が中心で、赤ちゃんが屋外に出て公開されるのは夏〜秋が見頃です。生まれたては巣箱の中で過ごすため、公開時期は各動物園の発表を確認するのがおすすめです。' },
    { q: 'レッサーパンダはどんな動物ですか？', a: info.desc || 'レッサーパンダはヒマラヤ周辺の高地にすむ、赤茶色の毛とふさふさの尾をもつ動物です。' },
    { q: 'レッサーパンダの寿命はどのくらいですか？', a: SPECIES_LIFESPAN[SPECIES] || '野生でおよそ8〜10年、飼育下では12〜15年ほどとされています。' },
    { q: 'レッサーパンダは絶滅危惧種ですか？', a: `はい。レッサーパンダはIUCNレッドリストで「${info.iucn || 'EN（絶滅危惧種）'}」に指定されている絶滅危惧種です。生息地である高地の森林減少が脅威で、動物園での繁殖が種の保全に役立っています。` },
    { q: 'レッサーパンダの赤ちゃんを見るときのコツはありますか？', a: '赤ちゃんは午前中や夕方の涼しい時間帯に活発なことが多く、木に登る愛らしい姿が見られます。公開時間や展示場所は季節や体調で変わるため、おでかけ前に各動物園の公式サイトやSNSで当日の展示状況を確認すると安心です。前売り券があると当日スムーズに入園できます。' },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  });

  const cards = count > 0
    ? `<div class="baby-grid">${targets.map(b => zooBabyCardHtml(b, slugMap)).join('')}</div>`
    : `<p style="opacity:.85;line-height:1.8;">現在、公開中のレッサーパンダの赤ちゃん情報はありません。最新情報を更新中です。</p>`;

  const zooListHtml = [...zooSet].map(zn => {
    const z = ZOOS.find(x => x.db_name === zn);
    return z
      ? `<li><a href="/zoos/${esc(z.slug)}/">${esc(z.name)}の赤ちゃん</a></li>`
      : `<li>${esc(zn)}</li>`;
  }).join('');

  const faqHtml = faq.map(f => `
    <details style="margin:.6rem 0;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="font-weight:700;cursor:pointer;">${esc(f.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.8;">${esc(f.a)}</p>
    </details>`).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(targets), title, desc, canonical, jsonLd, extraJsonLd: faqLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">レッサーパンダの赤ちゃん</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">🐼 レッサーパンダの<br>赤ちゃん特集</h1>
    <p class="page-subtitle">日本の動物園で会えるレッサーパンダのベビー ${count}頭・${zooCount}園</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.9;">
    <p>木に登る愛らしい姿と、赤茶色のふさふさの毛で世界的に人気の<strong>レッサーパンダ</strong>。${esc(info.desc || '')}</p>
    <p><strong>赤ちゃんの育ち</strong>：レッサーパンダの赤ちゃんは巣箱の中で生まれ、最初は目も耳も閉じた状態。母親に守られて育ち、約3ヶ月で巣立ちを迎えます。生まれたては白っぽく、成長とともに親と同じ赤茶色になっていきます。</p>
    <p><strong>会いに行くベストシーズン</strong>：出産は初夏（6〜7月ごろ）が中心で、赤ちゃんが屋外に出て公開されるのは夏〜秋が見頃。下のカードの<strong>公開状況バッジ</strong>で「いま会えるか」を確認して、お出かけの参考にどうぞ。</p>
  </section>

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">🐣 いま会えるレッサーパンダの赤ちゃん</h2>
    ${cards}
  </section>

  ${zooListHtml ? `<section style="margin:2rem 0;padding:1rem;background:rgba(255,255,255,0.5);border-radius:12px;">
    <h2 style="font-size:1.15rem;margin:0 0 .6rem;">🏛️ レッサーパンダの赤ちゃんに会える動物園</h2>
    <ul style="line-height:2;margin:0;padding-left:1.2rem;">${zooListHtml}</ul>
  </section>` : ''}

  ${zooTicketSection(targets)}

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .6rem;">❓ レッサーパンダの赤ちゃん よくある質問</h2>
    ${faqHtml}
  </section>

  <section style="margin:1.8rem 0;padding:1rem 1.2rem;background:rgba(255,255,255,0.55);border-radius:14px;">
    <h2 style="font-size:1.05rem;margin:0 0 .6rem;">関連ページ</h2>
    <nav style="display:flex;flex-wrap:wrap;">
      <a href="/species/${encodeURI('レッサーパンダ')}/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">レッサーパンダの種ページ →</a>
      <a href="/specials/endangered/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">🌍 絶滅危惧種の赤ちゃん特集 →</a>
      <a href="/specials/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#0a7a5c;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:.92rem;">📚 特集をすべて見る →</a>
    </nav>
  </section>

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

/**
 * 特集: ラッコに会える水族館（/specials/sea-otter/）
 * DB外の手書き特集。海遊館4頭（2026-12-07公開）＋鳥羽水族館メイ＝国内5頭。
 * 事実は報道・公式発表で確認済み（2026-12-16時点）。状況が変わったら SEA_OTTER_UPDATED と本文を更新する。
 */
const SEA_OTTER_UPDATED = '2026-12-16';

function seaOtterVideoHtml(id, caption) {
  return `<figure style="margin:1rem 0;">
      <div class="official-post__video"><iframe src="https://www.youtube-nocookie.com/embed/${esc(id)}" title="${esc(caption)}（YouTube）" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>
      <figcaption style="font-size:.82rem;opacity:.75;margin-top:.35rem;">動画：${esc(caption)}（YouTube） <a href="https://www.youtube.com/watch?v=${esc(id)}" target="_blank" rel="noopener">YouTubeで見る</a></figcaption>
    </figure>`;
}

function seaOtterSpecialHtml() {
  const title = 'ラッコに会える水族館は2館｜日本にいるラッコ全5頭の最新情報 | どうベビ';
  const desc = '日本でラッコに会えるのは大阪・海遊館と三重・鳥羽水族館の2館、全5頭だけ。2026年12月7日に公開が始まった海遊館の子どものラッコ4頭（ウーナ・チャリィ・ニピ・イマック）のプロフィールと名前の意味、鳥羽水族館のメイ、見に行くコツ、繁殖が禁止されている理由と国際ルール、ラッコが減った理由をまとめました。';
  const canonical = `${SITE_BASE}/specials/sea-otter/`;

  const otters = [
    { name: 'ウーナ', sex: 'メス', meaning: '開けた海にいるもの' },
    { name: 'チャリィ', sex: 'メス', meaning: '再び（もっと）' },
    { name: 'ニピ', sex: 'オス', meaning: '音' },
    { name: 'イマック', sex: 'オス', meaning: '海' },
  ];

  const faq = [
    { q: '日本でラッコに会える水族館はどこですか？', a: '2026年12月現在、ラッコを飼育・展示しているのは大阪市の海遊館（4頭）と三重県鳥羽市の鳥羽水族館（1頭）の2館だけで、国内のラッコは合わせて5頭です。' },
    { q: '海遊館のラッコはいつから見られますか？', a: '2026年12月7日から、海遊館7階の「アリューシャン列島」水槽で公開されています。海遊館でのラッコ展示は2017年10月以来、約9年ぶりです。観覧は閉館時刻の40分前までで、混雑や生きものの状態によって変わることがあります。' },
    { q: '海遊館のラッコは赤ちゃんですか？', a: '海遊館で生まれた赤ちゃんではありません。4頭は2025年にアメリカ・アラスカ州の海岸で母親とはぐれて衰弱していたところを保護された、1歳前後の子どものラッコです。保護施設「アラスカ・シーライフ・センター」と2022年から協議を重ね、2026年4月に海遊館が受け入れました。' },
    { q: '4頭の名前にはどんな意味がありますか？', a: '名前はアラスカ先住民の言葉が由来です。メスの「ウーナ」は「開けた海にいるもの」、「チャリィ」は「再び」、オスの「ニピ」は「音」、「イマック」は「海」という意味があるとされています。' },
    { q: '海遊館のラッコは繁殖しますか？赤ちゃんは生まれますか？', a: '生まれません。4頭はアメリカ魚類野生生物局（USFWS）の輸出許可のもとで日本に来ており、海遊館によるとこの許可では繁殖が禁止されています。オス2頭は来日前に去勢手術を受けています。野生に戻れない保護個体が一生を安心して過ごすための受け入れであり、繁殖や販売を目的とした移動ではありません。' },
    { q: 'ラッコの取引にはどんな国際ルールがありますか？', a: 'ラッコはワシントン条約（CITES）の附属書IIに掲載されており、国境を越える取引には輸出国の許可が必要です。カリフォルニアに住む亜種（ミナミラッコ）はさらに厳しい附属書Iです。主な生息地のアメリカでは1972年の海洋哺乳類保護法でラッコの捕獲が禁じられており、海外の水族館へ渡れるのは、保護されたものの野生に戻せないと判断された個体に限られます。IUCNのレッドリストでも絶滅危惧種（EN）に分類されています。' },
    { q: 'ラッコをよく見られる時間帯はありますか？', a: '取材記事によると、海遊館のラッコは午後に活発に動くことが多く、朝は食事のあと眠っていることもあるそうです。17時以降は館内の照明を落とす時間帯になるため、のんびり過ごす姿が中心になります。公開直後は混雑が続いており、入館チケットは事前にオンラインで購入しておくと安心です。' },
    { q: 'なぜ日本のラッコはこんなに少なくなったのですか？', a: '日本では1982年にアラスカからラッコが輸入されてブームとなり、1994年には全国28館で122頭が飼育されていました。その後、アメリカでの捕獲禁止や国際取引の規制で新たな輸入が途絶え、国内での繁殖も難しかったため、数が減り続けました。2025年1月に福岡のマリンワールド海の中道のオス、2026年11月には鳥羽水族館のキラが死に、一時は国内でメイ1頭だけになっていました。' },
  ];

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: 'ラッコに会える水族館は2館 — 日本にいるラッコ全5頭の最新情報',
    description: desc, url: canonical,
    datePublished: '2026-12-16', dateModified: SEA_OTTER_UPDATED,
    author: { '@type': 'Organization', name: 'どうベビ編集部', url: SITE_BASE },
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  });
  const faqHtml = faq.map(f => `
    <details style="margin:.6rem 0;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="font-weight:700;cursor:pointer;">${esc(f.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.8;">${esc(f.a)}</p>
    </details>`).join('');

  const otterRows = otters.map(o => `<tr><th style="text-align:left;padding:.5rem .6rem;border-bottom:1px solid #e3efe9;">${esc(o.name)}</th><td style="padding:.5rem .6rem;border-bottom:1px solid #e3efe9;">${esc(o.sex)}</td><td style="padding:.5rem .6rem;border-bottom:1px solid #e3efe9;">${esc(o.meaning)}</td></tr>`).join('');

  const box = 'margin:1.5rem 0;padding:1rem 1.1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.9;';

  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, canonical, jsonLd, extraJsonLd: faqLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a><span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a><span aria-hidden="true"> › </span>
    <span aria-current="page">ラッコに会える水族館</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">🦦 ラッコに会える水族館は2館<br>日本にいるラッコ全5頭</h1>
    <p class="page-subtitle">大阪・海遊館の子どものラッコ4頭と、鳥羽水族館のメイ（${SEA_OTTER_UPDATED.replace(/-/g, '.')} 時点）</p>
  </section>

  <section style="${box}">
    <p>かつて全国の水族館で人気者だったラッコは、2026年11月に鳥羽水族館のキラが死んだことで、国内でたった1頭になりました。その状況を変えたのが、12月7日に大阪の<strong>海遊館</strong>で公開が始まった4頭の子どものラッコです。いま日本でラッコに会えるのは、<strong>海遊館（4頭）</strong>と<strong>鳥羽水族館（1頭）</strong>の2館、全部で5頭だけ。このページでは、それぞれのラッコのプロフィールと、会いに行く前に知っておきたいことをまとめています。</p>
  </section>

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">🌊 海遊館（大阪市港区）：アラスカから来た4頭</h2>
    <p style="line-height:1.9;">4頭はいずれも1歳前後。2025年、アメリカ・アラスカ州の海岸で母親とはぐれ、弱っていたところを現地の保護施設「アラスカ・シーライフ・センター」に相次いで救助されました。野生のラッコの捕獲や輸入が難しいなか、海遊館は2022年からこの施設と話し合いを重ね、2026年4月に4頭を迎え入れています。飼育員が受け入れまでに3度アラスカへ足を運んだという、時間をかけてつながった命です。</p>
    <div style="overflow-x:auto;margin:1rem 0;">
      <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:10px;font-size:.95rem;">
        <thead><tr style="background:#eef8f3;"><th style="text-align:left;padding:.5rem .6rem;">名前</th><th style="text-align:left;padding:.5rem .6rem;">性別</th><th style="text-align:left;padding:.5rem .6rem;">名前の意味（アラスカ先住民の言葉）</th></tr></thead>
        <tbody>${otterRows}</tbody>
      </table>
    </div>
    <p style="line-height:1.9;">展示場所は7階の「アリューシャン列島」水槽。北太平洋に連なる島々の海を再現した水槽で、ラッコにとってはふるさとに近い環境です。海遊館は1990年の開業から2017年10月までに、館内で生まれた4頭を含む13頭のラッコを育ててきた歴史があり、今回は約9年ぶりの展示再開になりました。</p>
    ${seaOtterVideoHtml('JDyIAkGtkuo', '読売テレビニュース「海遊館にやってきた小さなラッコたち」')}
  </section>

  <section style="${box}">
    <h2 style="font-size:1.1rem;margin:0 0 .6rem;">👀 海遊館でラッコを見るときのポイント</h2>
    <ul style="margin:0;padding-left:1.2rem;">
      <li><strong>観覧は閉館40分前まで</strong>。混雑や体調によって変わることがあります。</li>
      <li><strong>午後が狙い目</strong>。朝は食後に眠っていることがあり、17時以降は照明を落とした「夜の水族館」になるため、のんびりした姿が中心になります。</li>
      <li><strong>チケットは事前購入が安心</strong>。公開初日は完売するほどの人気でした。入館料は日によって変わるため、行く日の料金を公式サイトで確認しましょう。</li>
      <li>4頭はまだ子どもで、氷をかじったり勢いよく泳いだりと動きが活発。毛づくろいをしながら仰向けで浮かぶ、ラッコらしい姿も見られます。</li>
    </ul>
  </section>

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">🐚 鳥羽水族館（三重県鳥羽市）：22歳のメイ</h2>
    <p style="line-height:1.9;">鳥羽水族館では、22歳のメス<strong>メイ</strong>が暮らしています。長年いっしょに過ごしてきた18歳のキラが2026年11月5日に死に、一時は国内でラッコはメイだけになりました。水族館はキラの治療のため展示を止めていましたが、メイに変わった様子がないことを確かめ、11月11日に展示と水槽のライブ配信を再開しています。人間にたとえればかなりの高齢で、ゆったりと過ごす姿を静かに見守りたい存在です。</p>
    ${seaOtterVideoHtml('MWMhqLEN0Kg', '鳥羽水族館 公式「ラッコのメイ特集」')}
  </section>

  <section style="${box}">
    <h2 style="font-size:1.1rem;margin:0 0 .6rem;">📉 日本のラッコはなぜ5頭になったのか</h2>
    <p>日本にラッコがやって来たのは1982年。アラスカからの輸入をきっかけに各地の水族館でブームとなり、ピークの1994年には全国28館で122頭が飼われていました。しかしその後、アメリカでの捕獲禁止や国際取引の規制で新しいラッコを迎えることができなくなり、水族館どうしで個体を貸し借りして繁殖を目指しても、思うように赤ちゃんは増えませんでした。2025年1月には福岡・マリンワールド海の中道のオスが死に、国内は鳥羽水族館の2頭だけに。海遊館の4頭は、保護された野生のラッコを受け入れるという新しい形で、日本にラッコを取り戻した存在です。</p>
    <h3 style="font-size:1rem;margin:1rem 0 .4rem;">ラッコを守る国際ルールと「繁殖しない」理由</h3>
    <p>ラッコはワシントン条約（CITES）の附属書IIに掲載された動物で、国をまたいで移動させるには輸出国の許可が欠かせません（カリフォルニアの亜種ミナミラッコは、より厳しい附属書I）。アメリカでは1972年の海洋哺乳類保護法により野生のラッコを捕まえることができず、水族館へ渡れるのは、保護されたものの野生に戻せないと判断された個体だけです。海遊館の4頭もアメリカ魚類野生生物局（USFWS）の輸出許可で来日しており、この許可では<strong>繁殖が禁止</strong>されています。オス2頭は来日前に去勢手術を受けており、4頭から赤ちゃんが生まれることはありません。4頭は「数を増やすため」ではなく、「行き場を失った命を最後まで守るため」に日本へやって来たのです。</p>
    <p>そのため、日本のラッコは海遊館の4頭と鳥羽水族館のメイが最後の世代になる可能性があります。会いに行けるうちに、その姿を見ておきたい動物です。</p>
  </section>

  ${seaOtterVideoHtml('2ErIrB7uxRs', '共同通信「9年ぶりラッコお披露目 大阪・海遊館、保護の4匹」')}

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .6rem;">❓ ラッコについてよくある質問</h2>
    ${faqHtml}
  </section>

  <section style="margin:1.8rem 0;padding:1rem 1.2rem;background:rgba(255,255,255,0.55);border-radius:14px;">
    <h2 style="font-size:1.05rem;margin:0 0 .6rem;">関連ページ</h2>
    <nav style="display:flex;flex-wrap:wrap;">
      <a href="/specials/otter/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">🦦 コツメカワウソの赤ちゃん特集 →</a>
      <a href="/specials/endangered/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">🌍 絶滅危惧種の赤ちゃん特集 →</a>
      <a href="/specials/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#0a7a5c;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:.92rem;">📚 特集をすべて見る →</a>
    </nav>
    <p style="font-size:.82rem;opacity:.75;margin:.8rem 0 0;line-height:1.7;">情報源：海遊館・鳥羽水族館の発表、共同通信・NHKほか各社の報道（${SEA_OTTER_UPDATED.replace(/-/g, '/')}確認）。展示状況は変わることがあるため、おでかけ前に各館の公式サイトをご確認ください。</p>
  </section>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

const SINGLE_SPECIES_SPECIALS = [
  {
    species: 'ライオン', slug: 'lion', emoji: '🦁', datePublished: '2026-06-26',
    hook: '「百獣の王」として親しまれ、群れ（プライド）で暮らす唯一のネコ科動物<strong>ライオン</strong>。',
    growth: '赤ちゃんは2〜4頭で生まれ、しばらくは巣で過ごします。群れの母ライオンたちが協力して子育てをする社会的な姿が見られ、きょうだいでじゃれ合いながら成長していきます。',
    season: '出産は通年で起こり得ます。赤ちゃんは生後数週間は奥で過ごすため、公開時期は各動物園の発表を確認するのがおすすめです。',
  },
  {
    species: 'コツメカワウソ', slug: 'otter', emoji: '🦦', datePublished: '2026-06-26',
    hook: '器用な前足で貝や小魚をつかんで食べる、世界最小のカワウソ<strong>コツメカワウソ</strong>。',
    growth: '赤ちゃんは目が閉じた状態で生まれ、両親を含む家族全員で協力して育てます。仲間とのコミュニケーションが豊かで、親から子へ生きるすべを丁寧に教える様子が観察できます。',
    season: '繁殖は通年で起こり得ます。生まれてしばらくは巣箱の中で過ごすため、公開は生後数週間以降が目安です。',
  },
  {
    species: 'ミーアキャット', slug: 'meerkat', emoji: '🐾', datePublished: '2026-06-26',
    hook: '後ろ足で直立して周囲を見渡す姿が愛らしい、群れで暮らす<strong>ミーアキャット</strong>。',
    growth: '赤ちゃんは目が開かない状態で生まれ、巣穴の中で数週間育てられます。群れの仲間が交代で世話をする「ヘルパー」の行動が知られ、家族みんなで子育てする様子が見どころです。',
    season: '繁殖は通年で起こり得ます。赤ちゃんは生後数週間は巣穴で過ごすため、公開は少し成長してからが目安です。',
  },
];

function singleSpeciesSpecialHtml(cfg, babies, slugMap) {
  const SPECIES = cfg.species;
  const info = SPECIES_INFO[SPECIES] || {};
  const targets = babies
    .filter(b => b.species === SPECIES)
    .sort((a, b) => String(b.birthday || '').localeCompare(String(a.birthday || '')));
  const count = targets.length;
  const zooSet = new Set(targets.map(b => b.zoo_name).filter(Boolean));
  const zooCount = zooSet.size;
  const isEndangered = /CR|EN|VU|NT/.test(info.iucn || '');

  const title = `${SPECIES}の赤ちゃんに会える動物園｜全国${zooCount}園${count}頭の最新情報 | どうベビ`;
  const desc = `日本の動物園で会える${SPECIES}の赤ちゃんを特集。全国${zooCount}園・${count}頭の公開状況・誕生日・見どころ・チケット情報をまとめてご紹介。${info.iucn ? `${SPECIES}はIUCNレッドリストで「${info.iucn}」に指定されています。` : ''}`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/${cfg.slug}/`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: `${SPECIES}の赤ちゃん特集 — 日本の動物園で会えるベビー`,
    description: desc, url: canonical,
    datePublished: cfg.datePublished,
    dateModified: new Date().toISOString().slice(0, 10),
    author: { '@type': 'Organization', name: 'どうベビ編集部', url: SITE_BASE },
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });

  const faq = [
    { q: `${SPECIES}の赤ちゃんはどこの動物園で会えますか？`, a: count > 0 ? `現在、${SPECIES}の赤ちゃんは全国${zooCount}園で会えます。${[...zooSet].join('・')}で公開されています。` : `現在、公開中の${SPECIES}の赤ちゃん情報はありません。最新の誕生情報を随時更新しています。` },
    { q: `${SPECIES}はどんな動物ですか？`, a: info.desc || `${SPECIES}の赤ちゃん情報をまとめています。` },
    ...(SPECIES_LIFESPAN[SPECIES] ? [{ q: `${SPECIES}の寿命はどのくらいですか？`, a: SPECIES_LIFESPAN[SPECIES] }] : []),
    ...(isEndangered ? [{ q: `${SPECIES}は絶滅危惧種ですか？`, a: `はい。${SPECIES}はIUCNレッドリストで「${info.iucn}」に指定されている絶滅危惧種です。生息地の減少などにより野生での数が減っており、動物園での飼育・繁殖が種の保全に役立っています。` }] : []),
    { q: `${SPECIES}の赤ちゃんを見るときのコツはありますか？`, a: '赤ちゃんは午前中の涼しい時間帯に活発なことが多く、親子の様子を観察できます。公開時間や展示場所は季節や体調で変わるため、おでかけ前に各動物園の公式サイトやSNSで当日の展示状況を確認すると安心です。前売り券があると当日スムーズに入園できます。' },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  });

  const cards = count > 0
    ? `<div class="baby-grid">${targets.map(b => zooBabyCardHtml(b, slugMap)).join('')}</div>`
    : `<p style="opacity:.85;line-height:1.8;">現在、公開中の${esc(SPECIES)}の赤ちゃん情報はありません。最新情報を更新中です。</p>`;

  const zooListHtml = [...zooSet].map(zn => {
    const z = ZOOS.find(x => x.db_name === zn);
    return z
      ? `<li><a href="/zoos/${esc(z.slug)}/">${esc(z.name)}の赤ちゃん</a></li>`
      : `<li>${esc(zn)}</li>`;
  }).join('');

  const faqHtml = faq.map(f => `
    <details style="margin:.6rem 0;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="font-weight:700;cursor:pointer;">${esc(f.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.8;">${esc(f.a)}</p>
    </details>`).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(targets), title, desc, canonical, jsonLd, extraJsonLd: faqLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">${esc(SPECIES)}の赤ちゃん</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">${cfg.emoji} ${esc(SPECIES)}の<br>赤ちゃん特集</h1>
    <p class="page-subtitle">日本の動物園で会える${esc(SPECIES)}のベビー ${count}頭・${zooCount}園</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.9;">
    <p>${cfg.hook}${esc(info.desc || '')}</p>
    <p><strong>赤ちゃんの育ち</strong>：${esc(cfg.growth)}</p>
    <p><strong>会いに行くタイミング</strong>：${esc(cfg.season)}下のカードの<strong>公開状況バッジ</strong>で「いま会えるか」を確認して、お出かけの参考にどうぞ。</p>
  </section>

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">🐣 いま会える${esc(SPECIES)}の赤ちゃん</h2>
    ${cards}
  </section>

  ${zooListHtml ? `<section style="margin:2rem 0;padding:1rem;background:rgba(255,255,255,0.5);border-radius:12px;">
    <h2 style="font-size:1.15rem;margin:0 0 .6rem;">🏛️ ${esc(SPECIES)}の赤ちゃんに会える動物園</h2>
    <ul style="line-height:2;margin:0;padding-left:1.2rem;">${zooListHtml}</ul>
  </section>` : ''}

  ${zooTicketSection(targets)}

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .6rem;">❓ ${esc(SPECIES)}の赤ちゃん よくある質問</h2>
    ${faqHtml}
  </section>

  <section style="margin:1.8rem 0;padding:1rem 1.2rem;background:rgba(255,255,255,0.55);border-radius:14px;">
    <h2 style="font-size:1.05rem;margin:0 0 .6rem;">関連ページ</h2>
    <nav style="display:flex;flex-wrap:wrap;">
      <a href="/species/${encodeURI(SPECIES)}/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">${esc(SPECIES)}の種ページ →</a>
      <a href="/specials/endangered/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">🌍 絶滅危惧種の赤ちゃん特集 →</a>
      <a href="/specials/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#0a7a5c;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:.92rem;">📚 特集をすべて見る →</a>
    </nav>
  </section>

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

// ─── 年別まとめ特集（2026ベビーラッシュ／2025年生まれ）PROP-20260702 P2・P3 ──
// 検索実態: 「2026年 ベビーラッシュ」8〜12位（受け皿強化）／「動物園 赤ちゃん 2025」45表示・32位（受け皿新設）
const YEAR_SPECIALS = [
  { year: 2027, slug: 'baby-rush-2027', emoji: '\u{1F389}', datePublished: '2027-01-01', groupBy: 'month', crossKey: 'rush2027' },
  { year: 2026, slug: 'baby-rush-2026', emoji: '\u{1F389}', datePublished: '2026-07-02', groupBy: 'month', crossKey: 'rush' },
  { year: 2025, slug: 'born-2025', emoji: '\u{1F43E}', datePublished: '2026-07-02', groupBy: 'region', crossKey: 'y2025' },
];

// 新しい年の特集は、赤ちゃんが3頭そろうまで作らない（薄いページを出さない）。そろえば自動で公開し、各所からリンクする。
const YEAR_SPECIAL_MIN = 3;
let activeYearSpecials = [];
function setActiveYearSpecials(babies) {
  activeYearSpecials = YEAR_SPECIALS.filter(cfg => babies.filter(b => (b.birthday || '').startsWith(String(cfg.year))).length >= YEAR_SPECIAL_MIN);
}
const rush2027Active = () => activeYearSpecials.some(cfg => cfg.year === 2027);

function yearSpecialHtml(cfg, babies, slugMap) {
  const yearStr = String(cfg.year);
  const targets = babies
    .filter(b => (b.birthday || '').startsWith(yearStr))
    .sort((a, b) => String(b.birthday).localeCompare(String(a.birthday)));
  const count = targets.length;
  const isRush = cfg.groupBy === 'month';           // 月別タイムライン型（ベビーラッシュ）
  const isThisYear = cfg.year === currentYearJst(); // 「今年」と書くのはその年の間だけ
  const zooSet = new Set(targets.map(b => b.zoo_name).filter(Boolean));
  const speciesList = [...new Set(targets.map(b => b.species).filter(Boolean))];
  const spPhrase = speciesList.slice(0, 4).join('・') || '人気の動物';
  const canonical = `${SITE_BASE}/specials/${cfg.slug}/`;
  const latest = targets[0];
  let latestPhrase = '';
  if (latest && latest.birthday) {
    const [, m, d] = latest.birthday.slice(0, 10).split('-');
    latestPhrase = `${Number(m)}月${Number(d)}日生まれの${latest.species || '赤ちゃん'}（${latest.zoo_name || ''}）`;
  }

  let title, desc, h1, sub, intro, faqItems;
  if (isRush) {
    title = `${cfg.year}年の動物園ベビーラッシュ｜${isThisYear ? '今年' : ''}生まれた赤ちゃん${count}頭を月別に総まとめ｜どうベビ`;
    desc = `${cfg.year}年に日本の動物園で誕生した赤ちゃん${count}頭を月別タイムラインで総まとめ。${spPhrase}など${isThisYear ? '今年' : `${cfg.year}年`}のベビーラッシュを、誕生日・公開状況・会える動物園とあわせて紹介。`.slice(0, 200);
    h1 = `${cfg.emoji} ${cfg.year}年<br>動物園ベビーラッシュ`;
    sub = `${isThisYear ? '今年' : `${cfg.year}年に`}生まれた赤ちゃん${count}頭の誕生タイムライン【随時更新】`;
    intro = `
    <p>「${isThisYear ? '今年' : `${cfg.year}年`}はどの動物園で、どんな赤ちゃんが生まれた？」に一気に答える、<strong>${cfg.year}年生まれ全頭の記録ページ</strong>です。掲載するのは各園の公式発表・プレスリリースで誕生を確認できた子だけ。新しい誕生がわかりしだい、このタイムラインに追加していきます。</p>
    <p>いちばん新しいのは${esc(latestPhrase)}。名前がまだ決まっていない子は「なまえ待ちベビー」として掲載し、命名されたら更新します。<a href="/naming/" style="color:#0a7a5c;font-weight:700;text-decoration:none;">\u{1F5F3}\u{FE0F} 命名投票うけつけ中の子はこちら →</a></p>`;
    faqItems = [
      { q: `${cfg.year}年は動物園で何頭の赤ちゃんが生まれましたか？`, a: `当サイトが園公式・プレスリリースで確認できた${cfg.year}年生まれは現在${count}頭です（新しい発表があり次第追加します）。園が公表していない誕生もあるため、実際の総数はこれより多くなります。` },
      { q: '生まれたばかりの赤ちゃんにはいつ会えますか？', a: '多くの園では母子の健康状態が安定するまで非公開で育て、生後数週間〜数か月してから一般公開が始まります。各カードの公開状況バッジで「いま会えるか」を確認できます。' },
      { q: '赤ちゃんの名前はいつ決まりますか？', a: '園によってさまざまで、飼育員が名付ける園もあれば、公式の愛称投票で来園者と一緒に決める園もあります。投票を受付中の子は当サイトの命名投票ハブでまとめています。' },
    ];
  } else {
    title = `動物園の赤ちゃん 2025年生まれ${count}頭まとめ｜成長中のこどもたちに会いに行く｜どうベビ`;
    desc = `2025年に日本の動物園で生まれた赤ちゃん${count}頭を地域別に掲載。${spPhrase}など、よちよち期を卒業して活発に動きまわるこどもたちの誕生日・公開状況・会える動物園がわかります。`.slice(0, 200);
    h1 = `${cfg.emoji} 2025年生まれの<br>赤ちゃんたち`;
    sub = `全国${zooSet.size}園・${count}頭。よちよち期を卒業した、いまが見頃`;
    intro = `
    <p>2025年に生まれた子たちは、よちよち歩きを卒業して、走る・登る・じゃれ合うが日ごとに上手になる、<strong>見ていていちばん飽きない時期</strong>を迎えています。</p>
    <p>「赤ちゃんのうちに会いそびれた」という方もご安心を。体は少し大きくなっても、遊び盛りの今しか見られない表情があります。お住まいの地域のセクションからどうぞ。</p>`;
    faqItems = [
      { q: '2025年生まれはまだ「赤ちゃん」ですか？', a: 'ゾウやキリンのように成長がゆっくりな種では、1歳前後はまだ母親と一緒に過ごす立派な「こども」です。小型の種でも遊び盛りで、幼い仕草がたくさん残る時期です。' },
      { q: 'どの地域で会えますか？', a: `2025年生まれの${count}頭は全国${zooSet.size}園で暮らしています。このページの地域別セクションからお近くの園を探せます。` },
      { q: '2026年生まれのベビーはどこで見られますか？', a: '「2026年ベビーラッシュ」特集で、2026年に生まれた赤ちゃんを月別タイムラインで紹介しています。' },
    ];
  }

  let sections = '';
  if (cfg.groupBy === 'month') {
    const mMap = new Map();
    for (const b of targets) {
      const mo = Number((b.birthday || '').slice(5, 7)) || 0;
      if (!mMap.has(mo)) mMap.set(mo, []);
      mMap.get(mo).push(b);
    }
    sections = [...mMap.keys()].sort((a, b) => b - a).map(mo => {
      const list = mMap.get(mo);
      const cards = list.map(b => zooBabyCardHtml(b, slugMap)).join('');
      return `<section style="margin:1.8rem 0;">
      <h2 style="font-size:1.2rem;margin:0 0 1rem;border-bottom:2px solid #d6efe4;padding-bottom:.35rem;">\u{1F5D3}\u{FE0F} ${cfg.year}年${mo}月生まれ <span style="font-size:.82rem;color:#888;font-weight:normal;">${list.length}頭</span></h2>
      <div class="baby-grid">${cards}</div>
    </section>`;
    }).join('');
  } else {
    const prefRegion = {};
    REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { prefRegion[p] = rn; }));
    const regionMap = new Map();
    for (const b of targets) {
      const rn = prefRegion[b.prefecture] || 'その他';
      if (!regionMap.has(rn)) regionMap.set(rn, []);
      regionMap.get(rn).push(b);
    }
    const regionOrder = REGIONS.map(([rn]) => rn).filter(rn => regionMap.has(rn));
    if (regionMap.has('その他')) regionOrder.push('その他');
    sections = regionOrder.map(rn => {
      const cards = regionMap.get(rn).map(b => zooBabyCardHtml(b, slugMap)).join('');
      return `<section style="margin:1.8rem 0;">
      <h2 style="font-size:1.2rem;margin:0 0 1rem;border-bottom:2px solid #d6efe4;padding-bottom:.35rem;">\u{1F4CD} ${esc(rn)}の${cfg.year}年生まれ <span style="font-size:.82rem;color:#888;font-weight:normal;">${regionMap.get(rn).length}頭</span></h2>
      <div class="baby-grid">${cards}</div>
    </section>`;
    }).join('');
  }

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: isRush ? `${cfg.year}年の動物園ベビーラッシュ — 生まれた赤ちゃん総まとめ` : '動物園の赤ちゃん 2025年生まれまとめ',
    description: desc, url: canonical,
    datePublished: cfg.datePublished, dateModified: new Date().toISOString().slice(0, 10),
    author: { '@type': 'Organization', name: 'どうベビ編集部', url: SITE_BASE },
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })),
  });
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '特集', item: `${SITE_BASE}/specials/` },
      { '@type': 'ListItem', position: 3, name: isRush ? `${cfg.year}年ベビーラッシュ` : '2025年生まれまとめ', item: canonical },
    ],
  });
  const extraJsonLd = `<script type="application/ld+json">${faqLd}</script>`;

  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">\u{2753} よくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(targets), title, desc, canonical, jsonLd, extraJsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">${isRush ? `${cfg.year}年ベビーラッシュ` : '2025年生まれまとめ'}</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">${h1}</h1>
    <p class="page-subtitle">${esc(sub)}</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.8;">${intro}
  </section>

  ${sections || '<p>情報を準備中です。</p>'}

  ${zooTicketSection(targets)}

  ${visibleFaq}

  ${popularSpeciesNav(babies)}

  ${areaQuickNav()}

  ${seasonCrossNav(cfg.crossKey)}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

function kobitokabaSpecialHtml(babies, slugMap) {
  const SPECIES = 'コビトカバ';
  const info = SPECIES_INFO[SPECIES] || {};
  const targets = babies
    .filter(b => b.species === SPECIES)
    .sort((a, b) => String(b.birthday || '').localeCompare(String(a.birthday || '')));
  const count = targets.length;
  const zooSet = new Set(targets.map(b => b.zoo_name).filter(Boolean));
  const zooCount = zooSet.size;

  const title = `コビトカバの赤ちゃんに会える動物園｜全国${zooCount}園${count}頭の最新情報 | どうベビ`;
  const desc = `日本の動物園で会えるコビトカバの赤ちゃんを特集。全国${zooCount}園・${count}頭の公開状況・誕生日・見どころ・チケット情報をまとめてご紹介。コビトカバはIUCNレッドリストで絶滅危惧種（EN）に指定される希少種で、動物園での繁殖は世界的にも貴重です。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/kobitokaba/`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: 'コビトカバの赤ちゃん特集 — 日本の動物園で会える希少なベビー',
    description: desc,
    url: canonical,
    datePublished: '2026-06-16',
    dateModified: new Date().toISOString().slice(0, 10),
    author: { '@type': 'Organization', name: 'どうベビ編集部', url: SITE_BASE },
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });

  const faq = [
    { q: 'コビトカバの赤ちゃんはどこの動物園で会えますか？', a: count > 0 ? `現在、コビトカバの赤ちゃんは全国${zooCount}園で会えます。${[...zooSet].join('・')}で公開されています。` : '現在、公開中のコビトカバの赤ちゃん情報はありません。最新の誕生情報を随時更新しています。' },
    { q: 'コビトカバはどんな動物ですか？', a: info.desc || 'コビトカバは西アフリカの熱帯雨林に生息する小型のカバです。' },
    { q: 'コビトカバの保全状況（IUCN）はどうなっていますか？', a: `コビトカバはIUCNレッドリストで「${info.iucn || 'EN（絶滅危惧種）'}」に指定されています。動物園での飼育・繁殖が種の保全に役立っています。` },
    { q: 'コビトカバの赤ちゃんを見るときのコツはありますか？', a: '赤ちゃんは午前中の涼しい時間帯に活発なことが多く、親子の様子を観察できます。公開時間や展示場所は季節や体調で変わるため、おでかけ前に各動物園の公式サイトやSNSで当日の展示状況を確認すると安心です。前売り券があると当日スムーズに入園できます。' },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  });

  const cards = count > 0
    ? `<div class="baby-grid">${targets.map(b => zooBabyCardHtml(b, slugMap)).join('')}</div>`
    : `<p style="opacity:.85;line-height:1.8;">現在、公開中のコビトカバの赤ちゃん情報はありません。最新情報を更新中です。</p>`;

  const zooListHtml = [...zooSet].map(zn => {
    const z = ZOOS.find(x => x.db_name === zn);
    return z
      ? `<li><a href="/zoos/${esc(z.slug)}/">${esc(z.name)}の赤ちゃん</a></li>`
      : `<li>${esc(zn)}</li>`;
  }).join('');

  const faqHtml = faq.map(f => `
    <details style="margin:.6rem 0;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="font-weight:700;cursor:pointer;">${esc(f.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.8;">${esc(f.a)}</p>
    </details>`).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(targets), title, desc, canonical, jsonLd, extraJsonLd: faqLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">コビトカバの赤ちゃん</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">🦛 コビトカバの<br>赤ちゃん特集</h1>
    <p class="page-subtitle">日本の動物園で会えるコビトカバのベビー ${count}頭・${zooCount}園</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.9;">
    <p>まんまるな体と愛らしい表情で世界的な人気を集める<strong>コビトカバ</strong>。${esc(info.desc || '')}</p>
    <p>このページでは、<strong>日本の動物園でいま会えるコビトカバの赤ちゃん</strong>を、公開状況・誕生日・会える動物園とあわせてまとめています。お出かけ前のチェックにどうぞ。</p>
  </section>

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">🐣 いま会えるコビトカバの赤ちゃん</h2>
    ${cards}
  </section>

  ${zooListHtml ? `<section style="margin:2rem 0;padding:1rem;background:rgba(255,255,255,0.5);border-radius:12px;">
    <h2 style="font-size:1.15rem;margin:0 0 .6rem;">🏛️ コビトカバの赤ちゃんに会える動物園</h2>
    <ul style="line-height:2;margin:0;padding-left:1.2rem;">${zooListHtml}</ul>
  </section>` : ''}

  ${genericAsoviewCta('コビトカバに会える動物園の電子チケット。当日窓口と同じ料金で、並ばず入園できます。')}

  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .6rem;">❓ コビトカバの赤ちゃん よくある質問</h2>
    ${faqHtml}
  </section>

  <section style="margin:1.8rem 0;padding:1rem 1.2rem;background:rgba(255,255,255,0.55);border-radius:14px;">
    <h2 style="font-size:1.05rem;margin:0 0 .6rem;">関連ページ</h2>
    <nav style="display:flex;flex-wrap:wrap;">
      <a href="/species/${encodeURI('コビトカバ')}/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">コビトカバの種ページ →</a>
      <a href="/specials/endangered/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#fff;border:1px solid #d6efe4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-weight:700;font-size:.92rem;">🌍 絶滅危惧種の赤ちゃん特集 →</a>
      <a href="/specials/" style="display:inline-block;padding:.45rem .9rem;margin:.25rem;background:#0a7a5c;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:.92rem;">📚 特集をすべて見る →</a>
    </nav>
  </section>

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

function endangeredSpecialHtml(babies, slugMap) {
  const rankWeight = (iucn) => {
    if (!iucn) return 0;
    if (iucn.includes('CR')) return 4;
    if (iucn.includes('EN')) return 3;
    if (iucn.includes('VU')) return 2;
    if (iucn.includes('NT')) return 1;
    return 0;
  };

  const targets = babies
    .filter(b => b.species && SPECIES_INFO[b.species] && rankWeight(SPECIES_INFO[b.species].iucn) > 0)
    .sort((a, b) => {
      const w = rankWeight(SPECIES_INFO[b.species].iucn) - rankWeight(SPECIES_INFO[a.species].iucn);
      if (w !== 0) return w;
      return String(b.birthday).localeCompare(String(a.birthday));
    });

  const speciesSet = new Set(targets.map(b => b.species));
  const title = `絶滅危惧種の赤ちゃん特集｜日本の動物園で会える希少な命${targets.length}頭 | どうベビ`;
  const desc = `日本の動物園で生まれた絶滅危惧種の赤ちゃんを特集。コビトカバ・ニシゴリラ・スマトラトラなど${speciesSet.size}種・${targets.length}頭の希少な赤ちゃんをIUCN保全ランク順にご紹介。動物園での繁殖がなぜ大切なのかもわかる完全ガイド。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/endangered/`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: '絶滅危惧種の赤ちゃん特集 — 日本の動物園で会える希少な命',
    description: desc,
    url: canonical,
    datePublished: '2026-05-29',
    dateModified: new Date().toISOString().slice(0, 10),
    author: { '@type': 'Organization', name: 'どうベビ編集部', url: SITE_BASE },
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });

  const cards = targets.map(b => zooBabyCardHtml(b, slugMap)).join('');

  const byRank = { CR: [], EN: [], VU: [], NT: [] };
  for (const b of targets) {
    const iucn = SPECIES_INFO[b.species].iucn || '';
    if (iucn.includes('CR')) byRank.CR.push(b);
    else if (iucn.includes('EN')) byRank.EN.push(b);
    else if (iucn.includes('VU')) byRank.VU.push(b);
    else if (iucn.includes('NT')) byRank.NT.push(b);
  }
  const rankSections = [
    ['CR', 'CR｜近絶滅種', 'いますぐ絶滅の危機に瀕している、最も保全の優先度が高いランク。'],
    ['EN', 'EN｜絶滅危惧種', '野生での絶滅の危険性が高いランク。動物園での繁殖が種の存続に直結します。'],
    ['VU', 'VU｜危急種', '将来的に絶滅が心配されるランク。今のうちの保全活動が重要です。'],
    ['NT', 'NT｜準絶滅危惧', '現時点では危機的でないものの、注意が必要なランク。'],
  ].map(([key, label, note]) => {
    if (byRank[key].length === 0) return '';
    return `
  <section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 .5rem;">${label}（${byRank[key].length}頭）</h2>
    <p style="opacity:.85;margin:0 0 1rem;line-height:1.7;">${note}</p>
    <div class="baby-grid">${byRank[key].map(b => zooBabyCardHtml(b, slugMap)).join('')}</div>
  </section>`;
  }).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(targets), title, desc, canonical, jsonLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <a href="/specials/">特集</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">絶滅危惧種の赤ちゃん</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">🌍 絶滅危惧種の<br>赤ちゃん特集</h1>
    <p class="page-subtitle">日本の動物園で会える希少な命 ${targets.length}頭・${speciesSet.size}種</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.9;">
    <p>世界では今、多くの動物が絶滅の危機に瀕しています。国際自然保護連合（IUCN）が作成する<strong>レッドリスト</strong>では、危機の度合いに応じて生き物がランク分けされています。</p>
    <p>動物園で生まれる希少種の赤ちゃん一頭一頭は、その種の未来をつなぐ、かけがえのない存在です。このページでは、<strong>日本の動物園で暮らす絶滅危惧種の赤ちゃん</strong>を、保全の優先度が高い順にご紹介します。会いに行くことが、その動物たちを知り、守る第一歩になります。</p>
  </section>

  ${rankSections || `<div class="baby-grid">${cards}</div>`}

  <section style="margin:2rem 0;padding:1rem;background:rgba(255,255,255,0.5);border-radius:12px;line-height:1.8;">
    <h2 style="font-size:1.1rem;margin:0 0 .5rem;">動物園での繁殖が大切な理由</h2>
    <p>生息地の開発や気候変動により、野生動物の数は世界的に減り続けています。動物園は単に動物を「見せる」場所ではなく、希少種を計画的に繁殖させ、研究し、いつか野生に還す可能性をつなぐ「箱舟」としての役割を担っています。赤ちゃんの誕生は、その地道な取り組みが実を結んだ瞬間なのです。</p>
  </section>

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

/**
 * 特集ハブ一覧（/specials/）— 各特集記事への入口。クロール経路と回遊を強化。
 */
// ─── 7月の3連休（海の日）特集（編集部キュレーション：名前が決まった話題のベビー）──
// 検索意図: 「動物園 赤ちゃん 7月 / 海の日 / 3連休 / 名前 決まった」。
// 季節フィルタ型ではなく、SNS(X)で話題かつ命名済みの個体を編集部が選ぶキュレーション特集。
const HOLIDAY_2026_PICKS = [
  { name: 'イロハ', species: 'コビトカバ', hook: 'いま最も勢いのある「赤ちゃんジャンル」がコビトカバ。上野のイロハは母モミジ由来の名前で、命名投票は3,142票の1位に。同じ年に生まれた「コブシ」と母親違いの親子を並べて追えるのも、今年ならではの楽しみです。' },
  { name: 'カロ', species: 'テングザル', hook: 'テングザルに会えるのは国内でズーラシアだけ。2026年1月生まれのカロは約4年ぶりの誕生で、赤ちゃんのうちは鼻も小さく顔つきも大人とは別もの。「赤ちゃんの顔から、あの独特の大人の顔へ」の変化を最初から見届けられます。' },
  { name: 'ふく', species: 'ミナミコアリクイ', hook: '入園無料の野毛山動物園で会えるミナミコアリクイの赤ちゃん。頭の形が「たまねぎ」、丸くなると「大福」——担当者ブログの観察がキャラクターを際立たせます。母アンの背中では、模様が重なって遠目には見つけにくいことも。' },
  { name: 'モナカ', species: 'レッサーパンダ', hook: '和菓子のような名前がぴったりの、まんまるレッサーパンダ。両親はグミと大福です。516件の応募から選ばれた愛称で、木の上で丸まって眠る姿が人気。那須高原の避暑とセットで会いに行きたい1頭です。' },
  { name: 'カズキ', species: 'チンパンジー', hook: '今回いちばんSNSを沸かせたのがカズキ。命名式を伝えた東山動植物園公式の投稿は表示100万回超・いいね数千を記録しました。母カズミと兄リキから一文字ずつ受け継いだ名で、群れ全体に見守られて育つ姿が見どころです。' },
  { name: 'ウタ', species: 'コビトカバ', hook: '関西でコビトカバに会うなら神戸どうぶつ王国のウタ。母コウメと父タムタムから一字ずつ取った名前です。誕生翌日は6kg台だった体重も数か月で27kgほどに。専用インスタ(@kobe_kobitokaba)で近況も追え、上野のイロハと東西で見比べても面白い存在です。' },
  { name: 'アオ', species: 'マルミミゾウ', hook: '「国内初繁殖」の肩書を持つマルミミゾウ。愛称募集には10,458件もの応募が集まり、「夏の青く広い空のように」との願いから「アオ」に決まりました。丸い耳とずんぐりした体つき、鼻の使い方を練習する仕草が愛らしい赤ちゃんです。' },
  { name: 'タワ', species: 'アジアゾウ', hook: '九州まで足をのばすなら大分・アフリカンサファリのタワ。名前はラオス語で12月を意味する「タンワー」にちなみます。ゾウの赤ちゃんは成長が速く、来園のたびに「ひとまわり大きくなった」を実感しやすいのも魅力です。' },
];

function julyHolidaySpecialHtml(babies, slugMap) {
  const prefRegion = {};
  REGIONS.forEach(([rn, prefs]) => prefs.forEach(p => { prefRegion[p] = rn; }));

  const resolved = HOLIDAY_2026_PICKS
    .map(p => {
      const b = babies.find(x => x.species === p.species && displayBabyName(x) === p.name);
      return b ? { b, hook: p.hook } : null;
    })
    .filter(Boolean);

  const regionMap = new Map();
  for (const r of resolved) {
    const rn = prefRegion[r.b.prefecture] || 'その他';
    if (!regionMap.has(rn)) regionMap.set(rn, []);
    regionMap.get(rn).push(r);
  }
  const regionOrder = REGIONS.map(([rn]) => rn).filter(rn => regionMap.has(rn));
  if (regionMap.has('その他')) regionOrder.push('その他');

  const count = resolved.length;
  const prefSet = new Set(resolved.map(r => r.b.prefecture).filter(Boolean));
  const speciesList = [...new Set(resolved.map(r => r.b.species).filter(Boolean))];
  const speciesPhrase = speciesList.slice(0, 4).join('・') || '人気の動物';

  const title = '7月の3連休（海の日）に会える動物園の赤ちゃん2026｜名前が決まった話題のベビー｜どうベビ';
  const desc = `2026年7月の3連休（海の日・7/18〜20）のおでかけに。名前が決まったばかりで、いまSNSでも話題の人気赤ちゃん${count}頭を地域別にまとめました。${speciesPhrase}など、公開状況つきで会える動物園がひと目でわかります。`.slice(0, 200);
  const canonical = `${SITE_BASE}/specials/july-holiday-2026/`;

  const sections = regionOrder.map(rn => {
    const list = regionMap.get(rn);
    const blocks = list.map(r => `<article style="margin:0 0 1.4rem;padding:0 0 1.1rem;border-bottom:1px dashed #d6efe4;">
        <div class="baby-grid" style="margin-bottom:.7rem;">${zooBabyCardHtml(r.b, slugMap)}</div>
        <p style="margin:0;line-height:1.9;">${esc(r.hook)}</p>
      </article>`).join('');
    return `<section style="margin:1.8rem 0;">
      <h2 style="font-size:1.2rem;margin:0 0 1rem;border-bottom:2px solid #d6efe4;padding-bottom:.35rem;">📍 ${esc(rn)}で会える赤ちゃん <span style="font-size:.82rem;color:#888;font-weight:normal;">${list.length}頭</span></h2>
      ${blocks}
    </section>`;
  }).join('');

  const faqItems = [
    { q: '2026年の海の日はいつ？3連休は？', a: '2026年の海の日は7月20日（月）です。7月18日（土）・19日（日）・20日（月・海の日）の3連休になります。夏本番前の、この夏いちばん最初の遠出のチャンスです。' },
    { q: 'この特集の赤ちゃんは名前が決まっていますか？', a: 'はい。この特集で紹介しているのは、すべて愛称（名前）が正式に決まった赤ちゃんです。命名の由来や投票のエピソードも、それぞれのページで紹介しています。' },
    { q: '赤ちゃんは連休中に必ず会えますか？', a: '各カードに「🟢 公開中」などの公開状況バッジを表示していますが、体調・天候・季節によって展示時間や場所が変わることがあります。おでかけ前に各動物園の公式サイトやSNSで、当日の展示状況を必ずご確認ください。' },
    { q: '夏の連休のおでかけで気をつけることは？', a: '熱中症対策として帽子・水分・日陰での休憩をこまめに。赤ちゃんは涼しい午前中のほうが活発なことが多いです。連休は混雑しやすいので、電子チケットの事前購入がスムーズです。' },
    { q: '近くの動物園の赤ちゃんはどう探せますか？', a: 'この特集は地域別にまとめています。さらに詳しく探すなら、エリア別ハブから全国の動物園と赤ちゃんを地域でしぼり込めます。ページ下部の「エリアから探す」もご活用ください。' },
  ];
  const faqLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faqItems.map(it => ({ '@type': 'Question', name: it.q, acceptedAnswer: { '@type': 'Answer', text: it.a } })),
  });
  const visibleFaq = `<section style="margin:2rem 0;">
    <h2 style="font-size:1.2rem;margin:0 0 1rem;">❓ 3連休のおでかけ前によくある質問</h2>
    ${faqItems.map(it => `<details style="margin:0 0 .6rem;padding:.8rem 1rem;background:rgba(255,255,255,0.6);border-radius:10px;">
      <summary style="cursor:pointer;font-weight:600;line-height:1.5;">${esc(it.q)}</summary>
      <p style="margin:.6rem 0 0;line-height:1.7;">${esc(it.a)}</p>
    </details>`).join('')}
  </section>`;

  const outingGuide = `<section style="margin:2rem 0;padding:1.1rem 1.2rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.9;">
    <h2 style="font-size:1.2rem;margin:0 0 .8rem;">🧳 3連休の動物園おでかけガイド</h2>
    <ul style="margin:0;padding-left:1.2rem;">
      <li><strong>赤ちゃんが活発なのは午前中</strong>：暑い日中は動物が日陰で休みがち。開園直後〜午前中は、赤ちゃんが動く姿を見やすい時間帯です。</li>
      <li><strong>連休は混雑・開園時間に注意</strong>：来園者が増え、臨時の開園時間や整理券制になる園もあります。おでかけ前に各動物園の公式サイトで当日の情報を確認しましょう。</li>
      <li><strong>暑さ対策を万全に</strong>：帽子・水分・日陰での休憩をこまめに。屋内展示や水辺の動物（カバ・カワウソなど）を組み合わせると涼しく楽しめます。</li>
      <li><strong>前売り券で並ばず入園</strong>：連休は窓口が混みやすいので、電子チケットの事前購入がスムーズです。</li>
    </ul>
  </section>`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: '7月の3連休（海の日）に会える動物園の赤ちゃん2026 — 名前が決まった話題のベビー',
    description: desc, url: canonical,
    datePublished: '2026-07-15', dateModified: new Date().toISOString().slice(0, 10),
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
    mainEntityOfPage: canonical,
  });
  const extraJsonLd = `<script type="application/ld+json">${faqLd}</script>`;
  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_BASE}/` },
      { '@type': 'ListItem', position: 2, name: '特集', item: `${SITE_BASE}/specials/` },
      { '@type': 'ListItem', position: 3, name: '7月の3連休に会える赤ちゃん', item: canonical },
    ],
  });

  return `<!doctype html>
<html lang="ja">
${htmlHead({ ogImage: pickOgPhoto(resolved.map(r => r.b)), title, desc, canonical, jsonLd, extraJsonLd })}
<script type="application/ld+json">${breadcrumbLd}</script>
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <section class="page-hero">
    <h1 class="page-title">🏖️ 7月の3連休に会える<br>動物園の赤ちゃん 2026</h1>
    <p class="page-subtitle">海の日をはさむ3連休（7/18〜20）のおでかけに｜名前が決まった話題のベビー ${count}頭・${prefSet.size}都道府県</p>
  </section>

  <section style="margin:1.5rem 0;padding:1rem;background:rgba(255,255,255,0.6);border-radius:12px;line-height:1.85;">
    <p>海の日をはさむ3連休（7月18日〜20日）は、この夏いちばん最初の遠出のチャンス。各地の動物園では<strong>名前が決まったばかりの赤ちゃん</strong>がそろい、SNSでもかわいさが話題になっています。</p>
    <p>なかでも<strong>コビトカバ</strong>の赤ちゃんは、ここ最近Xで見ない日がないほどの人気ぶり。<strong>チンパンジーやゾウ</strong>の命名式の様子も、動物園公式アカウントの投稿が100万回以上表示されるなど、赤ちゃんの話題は今いちばん人が集まるジャンルです。この特集では「いま話題」で「もう名前が決まっている」赤ちゃんを、おでかけしやすい地域別にまとめました。</p>
    <p style="margin-top:.6rem;"><a href="/area/" style="color:#0a7a5c;font-weight:700;text-decoration:none;">🗾 地域・エリアからもっと探す →</a></p>
  </section>

  ${sections || '<p>赤ちゃん情報を準備中です。</p>'}

  ${featuredZoosBlock(babies)}

  ${genericAsoviewCta('お近くの動物園の電子チケット。当日窓口と同じ料金で、並ばず入園。')}

  ${visibleFaq}

  ${popularSpeciesNav(babies)}

  ${areaQuickNav()}

  ${outingGuide}

  ${seasonCrossNav('holiday')}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}


function specialsIndexHtml(babies) {
  const title = '特集・まとめ記事｜どうベビ';
  const desc = '日本の動物園で生まれた赤ちゃん動物の特集・まとめ記事一覧。絶滅危惧種の赤ちゃん特集、季節ごとのベビーラッシュ特集など、テーマ別に動物園の赤ちゃんを紹介します。';
  const canonical = `${SITE_BASE}/specials/`;

  const endangeredCount = babies.filter(b => b.species && SPECIES_INFO[b.species] && /CR|EN|VU|NT/.test(SPECIES_INFO[b.species].iucn || '')).length;
  const springCount = babies.filter(b => inSpringWindow(b) && hasVisual(b)).length;
  const summerCount = babies.filter(b => {
    if (!b.birthday) return false;
    const m = b.birthday.match(/^(\d{4})-(\d{2})-/);
    if (!m) return false;
    const y = Number(m[1]); const mo = Number(m[2]);
    return (y === 2026 && mo >= 1 && mo <= 8) || (y === 2025 && mo >= 9);
  }).length;

  const rush26Count = babies.filter(b => (b.birthday || '').startsWith('2026')).length;
  const born25Count = babies.filter(b => (b.birthday || '').startsWith('2025')).length;
  const kantoCount = babies.filter(b => KANTO_PREFS.has(b.prefecture) && !isThinBaby(b)).length;
  const kansaiCount = babies.filter(b => KANSAI_PREFS.has(b.prefecture) && !isThinBaby(b)).length;
  const redPandaCount = babies.filter(b => b.species === 'レッサーパンダ').length;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    description: desc,
    url: canonical,
    publisher: { '@type': 'Organization', name: 'どうベビ', url: SITE_BASE },
  });

  const gw = gwState(babies);
  const features = [
    ...(gw.published ? [{
      href: '/specials/golden-week/',
      emoji: '\u{1F38F}',
      heading: 'ゴールデンウィークに会える赤ちゃん',
      text: `公式発表で開園日を確認できた${gw.zoos.length}園の休園日・開園時間と、会える赤ちゃん${gw.babies.length}頭をまとめました。`,
    }] : []),
    {
      href: '/specials/kanto-baby-animals/',
      emoji: '🗾',
      heading: '関東で会える動物の赤ちゃんまとめ',
      text: `関東の動物園でいま会える赤ちゃん${kantoCount}頭を、園別に料金・アクセス・子連れ情報つきでまとめました。`,
    },
    {
      href: '/specials/kansai-baby-animals/',
      emoji: '⛩️',
      heading: '関西で会える動物の赤ちゃんまとめ',
      text: `関西の動物園でいま会える赤ちゃん${kansaiCount}頭を、園別に料金・アクセス・子連れ情報つきで紹介します。`,
    },
    ...(rush2027Active() ? [{
      href: '/specials/baby-rush-2027/',
      emoji: '\u{1F389}',
      heading: '2027年ベビーラッシュ',
      text: '2027年に日本の動物園で生まれた赤ちゃんを、月別タイムラインで紹介します。',
    }] : []),
    {
      href: '/specials/baby-rush-2026/',
      emoji: '\u{1F389}',
      heading: '2026年ベビーラッシュ 全記録',
      text: `2026年に日本の動物園で生まれた赤ちゃん${rush26Count}頭を月別タイムラインで総まとめ。`,
    },
    {
      href: '/specials/born-2025/',
      emoji: '\u{1F43E}',
      heading: '2025年生まれの赤ちゃんまとめ',
      text: `2025年生まれの${born25Count}頭。成長した姿に、地域別で会いに行けます。`,
    },
    {
      href: '/specials/sea-otter/',
      emoji: '🦦',
      heading: 'ラッコに会える水族館は2館｜国内全5頭',
      text: '2026年12月に大阪・海遊館で公開が始まった子どものラッコ4頭と、鳥羽水族館のメイ。名前の意味や見に行くコツをまとめました。',
    },
    {
      href: '/specials/red-panda/',
      emoji: '🐼',
      heading: 'レッサーパンダの赤ちゃん特集',
      text: `木に登る愛らしい姿で人気のレッサーパンダ。いま全国で会える赤ちゃん${redPandaCount}頭の公開状況・会える動物園をまとめました。`,
    },
    {
      href: '/specials/july-holiday-2026/',
      emoji: '\u{1F3D6}\u{FE0F}',
      heading: '7月の3連休に会える赤ちゃん2026',
      text: '海の日をはさむ3連休（7/18〜20）のおでかけに。名前が決まった、いまSNSで話題の人気ベビーを地域別にまとめました。',
    },
    {
      href: '/specials/summer-2026/',
      emoji: '☀️',
      heading: '2026年夏の動物園赤ちゃん特集',
      text: `夏休みのお出かけに、いま全国で会える夏ベビー${summerCount}頭を地域別にピックアップ。`,
    },
    {
      href: '/specials/endangered/',
      emoji: '🌍',
      heading: '絶滅危惧種の赤ちゃん特集',
      text: `日本の動物園で会える希少種の赤ちゃん${endangeredCount}頭を、IUCN保全ランク順にご紹介。`,
    },
    {
      href: '/specials/spring/',
      emoji: '🌸',
      heading: `${SPRING_YEAR}年春 動物園で会える赤ちゃん`,
      text: `春休み・ゴールデンウィークに会いたい${springCount}頭を地域別に。命名式や公開開始の予定も掲載。`,
    },
  ];

  for (const cfg of SINGLE_SPECIES_SPECIALS) {
    const n = babies.filter(b => b.species === cfg.species).length;
    features.push({ href: `/specials/${cfg.slug}/`, emoji: cfg.emoji, heading: `${cfg.species}の赤ちゃん特集`, text: `いま全国で会える${cfg.species}の赤ちゃん${n}頭の公開状況・会える動物園をまとめました。` });
  }

  const cards = features.map(f => `
    <a href="${f.href}" style="display:block;padding:.85rem;background:#fff;border:1px solid #e3efe8;border-radius:14px;text-decoration:none;color:inherit;">
      <div style="font-size:1.5rem;line-height:1;">${f.emoji}</div>
      <h2 style="font-size:.97rem;margin:.4rem 0 .3rem;line-height:1.35;">${esc(f.heading)}</h2>
      <p style="margin:0;font-size:.8rem;opacity:.8;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${esc(f.text)}</p>
    </a>`).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, canonical, jsonLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">

  <nav class="ssg-breadcrumb" aria-label="パンくず">
    <a href="/">ホーム</a>
    <span aria-hidden="true"> › </span>
    <span aria-current="page">特集</span>
  </nav>

  <section class="page-hero">
    <h1 class="page-title">📚 特集・まとめ記事</h1>
    <p class="page-subtitle">テーマ別に動物園の赤ちゃんを深掘り</p>
  </section>

  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:.7rem;margin:1.2rem 0;">${cards}</div>

  ${genericAsoviewCta()}

  <p style="text-align:center;margin:2rem 0;"><a class="dbb-cta" href="/babies/">全ての赤ちゃんを見る →</a></p>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}


// ─── HTMLサイトマップページ（人間用 + Googleクロール経路拡大） ──────

function buildSitemapHtml(babies, newsItems, slugMap) {
  const title = 'サイトマップ｜どうベビ';
  const desc = `どうベビの全ページ一覧。${babies.length}頭の赤ちゃん・${ZOOS.length}園の動物園・特集ページなど全${babies.length + ZOOS.length + 30}ページへすぐアクセスできます。`;
  const canonical = `${SITE_BASE}/sitemap/`;
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'サイトマップ',
    description: desc,
    url: canonical,
  });

  // 主要ページ
  const mainPages = `
    <ul>
      <li><a href="/">ホーム</a></li>
      <li><a href="/babies/">赤ちゃん一覧（全${babies.length}頭）</a></li>
      <li><a href="/zoos/">動物園一覧（都道府県別）</a></li>
      <li><a href="/species/">動物種別一覧</a></li>
      ${loadWeeklyIssues().length ? '<li><a href="/weekly/">📰 今週の赤ちゃんニュース</a></li>' : ''}
      <li><a href="/specials/">📚 特集・まとめ記事一覧</a></li>
      <li><a href="/specials/endangered/">🌍 絶滅危惧種の赤ちゃん特集</a></li>
      <li><a href="/specials/spring/">🌸 ${SPRING_YEAR}年春の赤ちゃん特集</a></li>
      ${gwPublishedNow ? '<li><a href="/specials/golden-week/">🎏 ゴールデンウィークに会える赤ちゃん</a></li>' : ''}
      <li><a href="/specials/summer-2026/">☀️ 2026年夏の動物園赤ちゃん特集</a></li>
      <li><a href="/specials/july-holiday-2026/">🏖️ 7月の3連休に会える赤ちゃん2026</a></li>
      ${rush2027Active() ? '<li><a href="/specials/baby-rush-2027/">🎉 2027年ベビーラッシュ</a></li>' : ''}
      <li><a href="/specials/baby-rush-2026/">🎉 2026年ベビーラッシュ 全記録</a></li>
      <li><a href="/specials/born-2025/">🐾 2025年生まれの赤ちゃんまとめ</a></li>
      <li><a href="/specials/red-panda/">🐼 レッサーパンダの赤ちゃん特集</a></li>
      <li><a href="/specials/kanto-baby-animals/">🗾 関東で会える動物の赤ちゃんまとめ</a></li>
      <li><a href="/specials/kansai-baby-animals/">⛩️ 関西で会える動物の赤ちゃんまとめ</a></li>
      <li><a href="/species/ホワイトタイガー/">🐯 ホワイトタイガーの赤ちゃん</a></li>
      <li><a href="/specials/lion/">🦁 ライオンの赤ちゃん特集</a></li>
      <li><a href="/specials/sea-otter/">🦦 ラッコに会える水族館（国内全5頭）</a></li>
      <li><a href="/specials/otter/">🦦 コツメカワウソの赤ちゃん特集</a></li>
      <li><a href="/specials/meerkat/">🐾 ミーアキャットの赤ちゃん特集</a></li>
      <li><a href="/calendar/">誕生日カレンダー</a></li>
      <li><a href="/area/">エリア（地域）から探す</a></li>
    </ul>`;

  // 動物園一覧
  const zooLinks = ZOOS.map(z => `<li><a href="/zoos/${esc(z.slug)}/">${esc(z.name)}<small style="color:#888;"> （${esc(z.prefecture)}）</small></a></li>`).join('');

  // 種別一覧
  const speciesSet = new Set(babies.map(b => b.species).filter(Boolean));
  const speciesLinks = Array.from(speciesSet).sort().map(sp => `<li><a href="/species/${encodeURI(sp)}/">${esc(sp)}の赤ちゃん</a></li>`).join('');

  // 赤ちゃん個別ページ（最新順）
  const babyLinks = babies.filter(b => !isThinBaby(b)).slice(0, 100).map(b => {
    const slug = slugMap?.get(b.id) || b.id;
    const label = b.name ? `${esc(b.name)}（${esc(b.species || '?')}）` : esc(b.species || '名前未判明');
    return `<li><a href="/babies/${slug}/">${label}<small style="color:#888;"> @ ${esc(b.zoo_name || '?')}</small></a></li>`;
  }).join('');

  return `<!doctype html>
<html lang="ja">
${htmlHead({ title, desc, canonical, jsonLd })}
<body class="theme">
${siteHeader()}
${siteNav('/')}
<main class="container" id="main">
  <section class="page-hero">
    <h1 class="page-title">サイトマップ</h1>
    <p class="page-subtitle">全${babies.length}頭・${ZOOS.length}園・${speciesSet.size}種を網羅</p>
  </section>

  <section style="margin:1.5rem 0;">
    <h2 style="font-size:1.1rem;margin:0 0 .5rem;">📄 主要ページ</h2>
    ${mainPages}
  </section>

  <section style="margin:1.5rem 0;">
    <h2 style="font-size:1.1rem;margin:0 0 .5rem;">🏛️ 動物園（${ZOOS.length}園）</h2>
    <ul style="columns:2;column-gap:1rem;">${zooLinks}</ul>
  </section>

  <section style="margin:1.5rem 0;">
    <h2 style="font-size:1.1rem;margin:0 0 .5rem;">🐾 動物種別（${speciesSet.size}種）</h2>
    <ul style="columns:2;column-gap:1rem;">${speciesLinks}</ul>
  </section>

  <section style="margin:1.5rem 0;">
    <h2 style="font-size:1.1rem;margin:0 0 .5rem;">🐣 赤ちゃん（${babies.length}頭）</h2>
    <ul style="columns:2;column-gap:1rem;">${babyLinks}</ul>
  </section>

</main>
${siteFooter()}
<script defer src="/assets/js/analytics.js"></script>
</body>
</html>`;
}

function buildSitemap(babies, newsItems, slugMap) {
  const today = new Date().toISOString().slice(0, 10);

  const staticUrls = [
    { loc: `${SITE_BASE}/`,                          priority: '1.0', changefreq: 'daily',   lastmod: today },
    { loc: `${SITE_BASE}/babies/`,                   priority: '0.9', changefreq: 'daily',   lastmod: today },
    { loc: `${SITE_BASE}/zoos/`,                     priority: '0.9', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/calendar/`,                 priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/sitemap/`,                  priority: '0.8', changefreq: 'daily',   lastmod: today },
    { loc: `${SITE_BASE}/species/`,                  priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/area/`,                     priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/spring/`,          priority: '0.9', changefreq: 'weekly',  lastmod: today },
    ...loadWeeklyIssues().slice(0, 1).map(i => ({ loc: `${SITE_BASE}/weekly/`, priority: '0.9', changefreq: 'weekly', lastmod: i.date })),
    ...(gwPublishedNow ? [{ loc: `${SITE_BASE}/specials/golden-week/`, priority: '0.9', changefreq: 'daily', lastmod: today }] : []),
    { loc: `${SITE_BASE}/specials/summer-2026/`,     priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/july-holiday-2026/`, priority: '0.9', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/`,                 priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/naming/`,                   priority: '0.7', changefreq: 'daily',   lastmod: today },
    { loc: `${SITE_BASE}/specials/kanto-baby-animals/`, priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/kansai-baby-animals/`, priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/endangered/`,      priority: '0.8', changefreq: 'weekly',  lastmod: today },
    ...(rush2027Active() ? [{ loc: `${SITE_BASE}/specials/baby-rush-2027/`, priority: '0.8', changefreq: 'daily', lastmod: today }] : []),
    { loc: `${SITE_BASE}/specials/baby-rush-2026/`,  priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/born-2025/`,       priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/red-panda/`,        priority: '0.8', changefreq: 'weekly',  lastmod: today },
    { loc: `${SITE_BASE}/specials/sea-otter/`,        priority: '0.9', changefreq: 'weekly',  lastmod: today },
    ...SINGLE_SPECIES_SPECIALS.map(cfg => ({ loc: `${SITE_BASE}/specials/${cfg.slug}/`, priority: '0.8', changefreq: 'weekly', lastmod: today })),
  ];

  const speciesSet = new Set(babies.map(b => b.species).filter(Boolean));
  const speciesUrls = Array.from(speciesSet).filter(sp => isSpeciesIndexable(sp, babies)).map(sp => ({
    // 生の日本語URL（sitemap側の encodeURI() が一度だけエンコードする）
    loc:        `${SITE_BASE}/species/${sp}/`,
    priority:   '0.7',
    changefreq: 'weekly',
    lastmod:    today,
  }));

  const zoosWithBabies = new Set(babies.map(b => b.zoo_name).filter(Boolean));
  const zooUrls = ZOOS.filter(z => zoosWithBabies.has(z.db_name) && recentBabies(babies.filter(b => b.zoo_name === z.db_name)).length >= MIN_RECENT_FOR_HUB_INDEX).map(z => ({
    loc:        `${SITE_BASE}/zoos/${z.slug}/`,
    priority:   '0.8',
    changefreq: 'weekly',
    lastmod:    today,
  }));

  const babyUrls = babies.filter(b => !isThinBaby(b)).map(b => ({
    loc:        `${SITE_BASE}/babies/${slugMap?.get(b.id) || b.id}/`,
    priority:   '0.7',
    changefreq: 'monthly',
    lastmod:    b.birthday ? b.birthday.slice(0, 10) : today,
  }));

  const newsUrls = newsItems.map(n => ({
    loc:        `${SITE_BASE}/news/${n.id}/`,
    priority:   '0.5',
    changefreq: 'yearly',
    lastmod:    n.published_at ? n.published_at.slice(0, 10) : today,
  }));

  const areaUrls = areaRegionData(babies).order.map(rn => ({
    loc: `${SITE_BASE}/area/${rn}/`, priority: '0.8', changefreq: 'weekly', lastmod: today,
  }));

  const __pd = areaPrefData(babies, PREF_PAGE_MIN);
  const prefUrls = __pd.order.map(p => ({
    loc: `${SITE_BASE}/area/${p}/`, priority: '0.7', changefreq: 'weekly', lastmod: today,
  }));

  const allUrls = [...staticUrls, ...zooUrls, ...speciesUrls, ...areaUrls, ...prefUrls, ...babyUrls]; // news個別はnoindexのためサイトマップ除外
  const entries = allUrls.map(u => `  <url>
    <loc>${encodeURI(u.loc)}</loc>
    <lastmod>${u.lastmod}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
}

// ─── 静的ページ差分注入ヘルパー ────────────────────────────────────────

/** SSGマーカー間のコンテンツを置換する */
/** ソース由来ノイズ（「画像8 / 10＞」等）をニュース見出しから除去（PROP-20260613-01 P2#9） */
function cleanNewsTitle(t) {
  return String(t || '').replace(/^画像\s*\d+\s*[\/／]\s*\d+\s*[＞>〉]\s*/, '').trim() || '(無題)';
}

function patchSection(html, sectionName, newContent) {
  const re = new RegExp(`<!--SSG:${sectionName}:start-->[\\s\\S]*?<!--SSG:${sectionName}:end-->`, 'g');
  return html.replace(re, `<!--SSG:${sectionName}:start-->${newContent}<!--SSG:${sectionName}:end-->`);
}

/** 種別からemoji */
function pickEmoji(species) {
  const s = String(species || '').toLowerCase();
  const MAP = [
    ['🦊', ['レッサーパンダ', 'lesser panda', 'red panda']],
    ['🐼', ['パンダ', 'panda']],
    ['🐻‍❄️', ['ホッキョクグマ', 'polar bear', 'polar']],
    ['🐻', ['ヒグマ', 'ツキノワグマ', 'bear']],
    ['🐯', ['ホワイトタイガー', 'white tiger', 'アムールトラ', 'スマトラトラ', 'トラ', 'tiger']],
    ['🦁', ['ライオン', 'lion']],
    ['🐘', ['ゾウ', 'elephant']],
    ['🦒', ['キリン', 'giraffe', 'オカピ', 'okapi']],
    ['🦛', ['カバ', 'hippo']],
    ['🦏', ['サイ', 'rhino']],
    ['🐨', ['コアラ', 'koala']],
    ['🦦', ['カワウソ', 'otter']],
    ['🐧', ['ペンギン', 'penguin']],
    ['🦍', ['ゴリラ', 'gorilla']],
    ['🦧', ['オランウータン', 'orangutan']],
    ['🐒', ['サル', 'monkey', 'ニホンザル', 'テングザル', 'ミーアキャット']],
    ['🦫', ['ビーバー', 'beaver']],
    ['🦨', ['コアリクイ', 'anteater']],
    ['🐆', ['ヒョウ', 'leopard', 'ジャガー', 'jaguar']],
    ['🦁', ['ライオン', 'lion']],
    ['🦓', ['シマウマ', 'zebra']],
    ['🦌', ['シカ', 'deer', 'エランド', 'eland']],
    ['🦩', ['フラミンゴ', 'flamingo']],
    ['🦭', ['アシカ', 'アザラシ', 'seal', 'sea lion']],
  ];
  for (const [emoji, keys] of MAP) {
    if (keys.some(k => s.includes(k.toLowerCase()))) return emoji;
  }
  return '🐾';
}

/** 経過時間ラベル */
function agoLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const diffDays = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (diffDays < 1)  return '今日';
  if (diffDays < 7)  return `${diffDays}日前`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}週間前`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}ヶ月前`;
  return `${Math.floor(diffDays / 365)}年前`;
}

/** ニュースカテゴリ判定 */
function categorizeNews(title) {
  const t = String(title || '');
  if (/(誕生|生まれ|赤ちゃん|出産|公開デビュー)/.test(t)) return { tag: '誕生',    icon: '🐾', bg: 'var(--news-tag-birth-bg)', color: 'var(--ac)' };
  if (/(死去|逝去|亡くなり|訃報|死亡)/.test(t))           return { tag: '訃報',    icon: '💐', bg: 'var(--news-tag-death-bg)', color: 'var(--news-tag-death-text)' };
  if (/(イベント|祭り|ナイト|ふれあい|GW|夏休み|開催)/.test(t)) return { tag: 'イベント', icon: '🎉', bg: 'var(--news-tag-event-bg)', color: '#E8963A' };
  return { tag: 'お知らせ', icon: '🏛️', bg: 'var(--news-tag-info-bg)', color: '#5B8AC4' };
}

/** MM/DD 形式 */
function fmtMD(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * index.html の #recent-list と #news-preview-list を静的コンテンツで埋める
 */
/** ヒーロー「お誕生日の赤ちゃん」を当月（無ければ最大5ヶ月遡る）で静的生成。
 *  app.js のクライアント描画と同じ .dbb-bc カード／同じ絞り込み（誕生月一致・年齢0〜3）に揃える。
 *  JS有効時は app.js が #hero-list を上書きするため、これはクローラー／JS無効向けの初期表示。 */
function heroBirthdayHtml(babies, slugMap) {
  const fmtMD = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const ageOn = (iso, ref) => {
    const b = new Date(iso); if (isNaN(b)) return null;
    let a = ref.getFullYear() - b.getFullYear();
    const m = ref.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && ref.getDate() < b.getDate())) a--;
    return a;
  };
  const monthFiltered = (ref) => {
    const mm = ref.getMonth(), yyyy = ref.getFullYear();
    return babies.filter(b => {
      if (!b.birthday || b.display_status === 'memorial') return false;
      const bd = new Date(b.birthday); if (isNaN(bd)) return false;
      if (bd.getMonth() !== mm) return false;
      if (bd.getFullYear() > yyyy) return false;
      const a = yyyy - bd.getFullYear(); // その月に迎える年齢（カレンダーと同じ数え方）
      return a >= 0 && a <= 3;
    });
  };
  const now = new Date();
  let ref = new Date(now.getFullYear(), now.getMonth(), 1);
  let list = [], monthsBack = 0;
  for (let i = 0; i <= 5; i++) {
    const r = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const f = monthFiltered(r);
    if (f.length) { ref = r; list = f; monthsBack = i; break; }
  }
  const label = monthsBack === 0
    ? '0〜3歳 · 今月生まれ'
    : `0〜3歳 · ${ref.getFullYear()}年${ref.getMonth() + 1}月生まれ`;
  if (!list.length) {
    return { html: `\n<div class="empty-state"><p class="empty-state__desc">今月お誕生日の赤ちゃんはおやすみ中です。<a href="/babies/">最近生まれた赤ちゃんを見る ›</a></p></div>\n`, label: '0〜3歳 · 今月生まれ' };
  }
  list = [...list].sort((a, b) => a.birthday.localeCompare(b.birthday));
  const cards = list.map(b => {
    const name = esc(displayBabyName(b));
    const heading = esc(babyCardHeading(b));
    const sp   = esc(b.species || '不明');
    const zoo  = esc(b.zoo_name || '園情報なし');
    const slug = slugMap?.get(b.id) || b.id;
    const href = `/babies/${slug}/`;
    const a    = ageOn(b.birthday, now); // 年齢バッジは今日時点の満年齢
    const date = fmtBirthdayYMD(b.birthday);
    const { thumb, thumbCls } = cardThumbParts(b, displayBabyName(b));
    return `<a class="dbb-bc" role="listitem" href="${href}" aria-label="${name}（${sp}）">
  <div class="${thumbCls}">${thumb}${a != null ? `<div class="dbb-bc__age">${a}歳</div>` : ''}</div>
  <div class="dbb-bc__body">
    <div class="dbb-bc__name">${heading}</div>
    <div class="dbb-bc__species">${sp}</div>
    <div class="dbb-bc__zoo">📍 ${zoo}</div>
    <div class="dbb-bc__bday">🎂 ${date}</div>
    <div class="dbb-bc__status">${displayStatusBadge(b.display_status)}${namingBadgeHtml(b)}</div>
  </div>
</a>`;
  }).join('\n');
  return { html: `\n${cards}\n`, label };
}

function patchIndexHtml(babies, newsItems, slugMap) {
  const indexPath = path.join(WEB_DIR, 'index.html');
  if (!fs.existsSync(indexPath)) return;
  let html = fs.readFileSync(indexPath, 'utf-8');

  // 新着の赤ちゃん（誕生日降順 上位6件）
  const recentSorted = [...babies]
    .filter(b => b.birthday)
    .sort((a, b) => b.birthday.localeCompare(a.birthday));
  // 生後4か月以内は写真ありを先に（A-2）
  const recentBabies = DBBTile.sortPhotoFirst(recentSorted).slice(0, 6);

  const recentHtml = recentBabies.map(b => {
    const name    = esc(displayBabyName(b));
    const heading = esc(babyCardHeading(b));
    const species = esc(b.species || '不明');
    const zoo     = esc(b.zoo_name || '');
    const slug    = slugMap?.get(b.id) || b.id;
    const href    = `/babies/${slug}/`;
        const ago     = agoLabel(b.birthday);
    return `<a class="dbb-brow" href="${href}" role="listitem">
  ${rowThumbHtml(b, displayBabyName(b))}
  <div class="dbb-brow__info">
    <div class="dbb-brow__name">${heading}</div>
    <div class="dbb-brow__species">${species}</div>
    ${zoo ? `<div class="dbb-brow__zoo">📍 ${zoo}</div>` : ''}
  </div>
  ${ago ? `<div class="dbb-brow__badge">${ago}</div>` : ''}
</a>`;
  }).join('\n');

  // 最新ニュース（上位3件）
  const recentNews = newsItems.slice(0, 3);
  const newsHtml = recentNews.map(item => {
    const cat   = categorizeNews(item.title);
    const title = esc(cleanNewsTitle(item.title));
    const href  = esc(item.url || '#');
    const date  = fmtDate(item.published_at);
    const src   = item.source_name ? ` · ${esc(item.source_name)}` : '';
    return `<a class="dbb-nitem" href="${href}" target="_blank" rel="noopener" role="listitem">
  <div class="dbb-nitem__icon" style="background:${cat.bg}">${cat.icon}</div>
  <div class="dbb-nitem__body">
    <div class="dbb-nitem__tag" style="color:${cat.color}">${cat.tag}</div>
    <p class="dbb-nitem__title">${title} <span class="dbb-ext" aria-hidden="true">↗</span></p>
    <div class="dbb-nitem__date">${date}${src}</div>
  </div>
</a>`;
  }).join('\n');

  // 種ハブ（在籍頭数の多い順 上位16種）
  const speciesCount = {};
  babies.forEach(b => { if (b.species) speciesCount[b.species] = (speciesCount[b.species] || 0) + 1; });
  const topSpecies = Object.entries(speciesCount).sort((a, b) => b[1] - a[1]).slice(0, 16);
  const speciesHubHtml = topSpecies.map(([sp, n]) =>
    `<a href="/species/${encodeURI(sp)}/" style="display:inline-block;padding:.4rem .9rem;margin:.25rem;background:#f0f7f4;border-radius:999px;color:#0a7a5c;text-decoration:none;font-size:.95rem;">${esc(sp)} <span style="opacity:.55;font-size:.85em;">${n}</span></a>`
  ).join('\n');

  // 構造化データ（WebSite / Organization / ItemList）
  const indexJsonLd = JSON.stringify([
    { '@context': 'https://schema.org', '@type': 'WebSite', name: 'どうベビ', alternateName: '動物の赤ちゃん図鑑 どうベビ', url: SITE_BASE, inLanguage: 'ja', description: '全国の動物園・水族館で生まれた赤ちゃんの最新情報をまとめて紹介するサイト。' },
    { '@context': 'https://schema.org', '@type': 'Organization', name: 'どうベビ', url: SITE_BASE, logo: `${SITE_BASE}/assets/img/og.png` },
    { '@context': 'https://schema.org', '@type': 'ItemList', name: '新着の赤ちゃん', itemListElement: recentBabies.map((b, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE_BASE}/babies/${slugMap?.get(b.id) || b.id}/`, name: `${displayBabyName(b)}（${b.species || ''}）` })) },
  ]);

  // ヒーロー画像をDBの実写真へ差し替え（PROP-20260613-01 P2#7・名前確定優先/最新誕生・読込失敗時は従来画像）
  const HERO_FALLBACK_IMG = 'https://images.unsplash.com/photo-1564349683136-77e08dba1ef7?w=800&h=600&fit=crop&auto=format&q=80';
  // トップHero画像に固定表示する赤ちゃん（手動オーバーライド・2026-06-19）。
  // 指定IDの子を最優先で表示。null にすると自動選定（確定名・実写真の最新誕生）に戻る。差し替えはこの1行のIDを変えるだけ。
  const HERO_BABY_ID = 'ac436e03-d4dc-5a81-8c80-d61b63f7d356'; // タオ（アジアゾウ・札幌市円山動物園）
  const heroCand = [...babies]
    .filter(b => b.thumbnail_url && b.birthday && !/gstatic\.com|encrypted-tbn/.test(b.thumbnail_url))
    .sort((a, b) => String(b.birthday).localeCompare(String(a.birthday)));
  const heroPinned = HERO_BABY_ID
    ? babies.find(b => b.id === HERO_BABY_ID && b.thumbnail_url && !/gstatic\.com|encrypted-tbn/.test(b.thumbnail_url))
    : null;
  const heroBaby = heroPinned || heroCand.find(b => displayBabyName(b) !== PROVISIONAL_BABY_NAME) || heroCand[0];
  // 2026-12-16: トップの写真は他サイトからの直リンク（出典なし）だったため、自前の図案に置き換える。
  html = patchSection(html, 'heroimg',
    `<div class="dbb-hero__art" aria-hidden="true"><span>🐘</span><span>🐼</span><span>🦒</span><span>🐨</span><span>🦦</span></div>`);
  if (false && heroBaby) {
    const hAlt = `${displayBabyName(heroBaby)}（${heroBaby.species || ''}・${heroBaby.zoo_name || ''}）`;
    html = patchSection(html, 'heroimg',
      `<img src="${esc(heroBaby.thumbnail_url)}" alt="${esc(hAlt)}" loading="eager" fetchpriority="high" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${HERO_FALLBACK_IMG}';">`);
  }

  const __hero = heroBirthdayHtml(babies, slugMap);
  // 案1: 季節で「今の特集」カードを自動切替（春→夏→秋→冬）。特集が増えてもトップは3カード維持。
  const __mon = new Date().getMonth() + 1;
  let __ss;
  if (gwState(babies).active)        __ss = { href: './specials/golden-week/', emoji: '🎏', label: 'GWに会える<br>赤ちゃん' };
  else if (__mon === 12 || __mon <= 5)    __ss = { href: './specials/spring/', emoji: '🌸', label: `${SPRING_YEAR}年<br>春の特集` };
  else if (__mon >= 6 && __mon <= 8) __ss = { href: './specials/summer-2026/', emoji: '☀️', label: '2026年<br>夏の特集' };
  else                               __ss = { href: './specials/', emoji: '📚', label: '季節の<br>特集' };
  const __seasonCard = `<a href="${__ss.href}" style="display:block;padding:14px 12px;border-radius:14px;background:linear-gradient(135deg,#ffd6e7,#fff1d4);text-decoration:none;color:#5a3a3a;">
          <div style="font-size:1.6rem;line-height:1;">${__ss.emoji}</div>
          <div style="font-weight:700;margin-top:4px;font-size:0.95rem;">${__ss.label}</div>
        </a>`;
  html = patchSection(html, 'opennow', openNowHtml(babies, slugMap));
  html = patchSection(html, 'weekly', weeklyHomeHtml());
  html = patchSection(html, 'seasonspecial', __seasonCard);
  const __upcoming = upcomingEventsHtml(babies, slugMap, { limit: 3 });
  html = patchSection(html, 'upcoming', __upcoming ? `
    <section class="dbb-sec" aria-labelledby="upcoming-title" style="margin-top:22px">
      <div class="dbb-sech">
        <h2 id="upcoming-title" class="dbb-sect"><span class="dbb-dot" style="background:#0a7a5c"></span>これからの予定</h2>
        <a class="dbb-sec__more" href="/specials/spring/">すべて見る ›</a>
      </div>
      <ul style="list-style:none;margin:0;padding:0;">${__upcoming}</ul>
    </section>
` : '');
  html = patchSection(html, 'hero', __hero.html);
  html = patchSection(html, 'heromonth', __hero.label);
  html = patchSection(html, 'recent', `\n${recentHtml}\n`);
  html = patchSection(html, 'specieshub', `\n${speciesHubHtml}\n`);
  html = patchSection(html, 'jsonld', `\n<script type="application/ld+json">${indexJsonLd}</script>\n`);
  fs.writeFileSync(indexPath, html, 'utf-8');
}

/**
 * calendar/index.html をビルド時の月で静的コンテンツに差し替える
 */
function patchCalendarHtml(babies, slugMap) {
  const calPath = path.join(WEB_DIR, 'calendar', 'index.html');
  if (!fs.existsSync(calPath)) return;
  let html = fs.readFileSync(calPath, 'utf-8');

  const now   = new Date();
  const Y     = now.getFullYear();
  const M     = now.getMonth() + 1; // 1-12

  // 当月に誕生日がある 0〜3歳の赤ちゃんを抽出
  const monthBabies = babies.filter(b => {
    if (!b.birthday || b.display_status === 'memorial') return false;
    const bd  = new Date(b.birthday);
    const age = Y - bd.getFullYear();
    return bd.getMonth() + 1 === M && age >= 0 && age <= 3;
  }).sort((a, b) => new Date(a.birthday).getDate() - new Date(b.birthday).getDate());

  // --- カレンダーグリッド生成 ---
  const first    = new Date(Y, M - 1, 1);
  const startIdx = first.getDay(); // 0=日
  const lastDate = new Date(Y, M, 0).getDate();
  const prevLast = new Date(Y, M - 1, 0).getDate();
  const todayD   = now.getDate();
  const todayM   = now.getMonth() + 1;
  const todayY   = now.getFullYear();

  let cells = '';

  // 前月末尾
  for (let i = startIdx - 1; i >= 0; i--) {
    cells += `<div class="cal-day other-month" aria-hidden="true"><span class="cal-dn">${prevLast - i}</span><div class="cal-dots"></div></div>`;
  }

  // 当月
  for (let day = 1; day <= lastDate; day++) {
    const dow   = new Date(Y, M - 1, day).getDay();
    const isToday = (day === todayD && M === todayM && Y === todayY);
    const hits  = monthBabies.filter(b => new Date(b.birthday).getDate() === day);
    let cls = 'cal-day';
    if (dow === 0) cls += ' sun';
    if (dow === 6) cls += ' sat';
    if (isToday)  cls += ' today';
    let indicator;
    if (hits.length) {
      const rep   = hits.find(h => h.thumbnail_url) || hits[0];
      const thumb = rep.thumbnail_url
        ? `<span class="cal-thumb"><img src="${esc(rep.thumbnail_url)}" alt="" loading="lazy" decoding="async"></span>`
        : '<span class="cal-thumb is-placeholder"></span>';
      const more  = hits.length > 1 ? `<span class="cal-more">+${hits.length - 1}</span>` : '';
      indicator = `<div class="cal-thumbs">${thumb}${more}</div>`;
    } else {
      indicator = '<div class="cal-dots"></div>';
    }
    const ariaLabel = hits.length
      ? `${Y}年${M}月${day}日、${hits.length}件の誕生日`
      : `${Y}年${M}月${day}日`;
    cells += `<div class="${cls}" role="gridcell" aria-label="${ariaLabel}"><span class="cal-dn">${day}</span>${indicator}</div>`;
  }

  // 翌月頭
  const trailing = (7 - ((startIdx + lastDate) % 7)) % 7;
  for (let i = 1; i <= trailing; i++) {
    cells += `<div class="cal-day other-month" aria-hidden="true"><span class="cal-dn">${i}</span><div class="cal-dots"></div></div>`;
  }

  // --- 誕生日リスト生成 ---
  const listHtml = monthBabies.length === 0
    ? '<p class="empty-state__desc">今月は対象がいません。</p>'
    : monthBabies.map(b => {
        const name    = esc(displayBabyName(b));
        const heading = esc(babyCardHeading(b));
        const species = esc(b.species || '');
        const zoo     = esc(b.zoo_name || '');
        const slug    = slugMap?.get(b.id) || b.id;
        const href    = `/babies/${slug}/`;
        const age     = Y - new Date(b.birthday).getFullYear();
                const bday    = fmtMD(b.birthday);
        const badge   = displayStatusBadge(b.display_status);
        return `<a class="dbb-brow" role="listitem" href="${href}" aria-label="${name}（${species}）">
  ${rowThumbHtml(b, displayBabyName(b))}
  <div class="dbb-brow__info">
    <div class="dbb-brow__name">${heading}</div>
    <div class="dbb-brow__species">${species}</div>
    ${zoo ? `<div class="dbb-brow__zoo">📍 ${zoo}</div>` : ''}
    <div class="dbb-brow__bday">🎂 ${bday}</div>
    <div class="dbb-brow__status">${badge}${namingBadgeHtml(b)}</div>
  </div>
  ${favBtnHtml(b.id, species)}
  <div class="dbb-brow__badge">${age}歳</div>
</a>`;
      }).join('\n');

  const monthLabel = `${Y}年${M}月`;
  html = patchSection(html, 'cal-title',       monthLabel);
  html = patchSection(html, 'cal-grid',        cells);
  html = patchSection(html, 'cal-month-label', monthLabel);
  html = patchSection(html, 'cal-list',        `\n${listHtml}\n`);
  fs.writeFileSync(calPath, html, 'utf-8');
}

/**
 * _redirects の UUID→slug 301セクションを更新する
 */
function updateRedirects(slugMap) {
  const redirectsPath = path.join(WEB_DIR, '_redirects');
  if (!fs.existsSync(redirectsPath)) return;
  let content = fs.readFileSync(redirectsPath, 'utf-8');

  // ── 旧slug → 現slug の 301（2026-12-15 追加）──
  // slug は「名前-種-園」から作るため、命名・種の訂正・園名変更で URL が変わる。
  // 過去に発行した slug を履歴に残し、古い URL を現在の URL へ 301 で転送する。
  // DB から削除された子の旧 URL は 404 にせず一覧へ転送する。
  // 注意：この処理は UUID セクションを上書きする「前」に行うこと（初回の種まきに旧セクションを使うため）。
  // データ取得に失敗して slugMap が空のときは、全員「削除扱い」になってしまうので何もしない
  if (slugMap.size === 0) { console.warn('   ⚠️  slugMap が空のため _redirects を更新しません'); return; }
  const slugHistory = buildSlugHistory(slugMap, content);
  const oldLines = slugHistoryRedirectLines(slugMap, slugHistory);
  const oldSection = `# --- SSG:old-slug-redirects:start ---\n${oldLines.join('\n')}${oldLines.length ? '\n' : ''}# --- SSG:old-slug-redirects:end ---`;
  const oldRe = /# --- SSG:old-slug-redirects:start ---[\s\S]*?# --- SSG:old-slug-redirects:end ---/;
  if (oldRe.test(content)) {
    content = content.replace(oldRe, oldSection);
  } else {
    content = content.replace('# --- SSG:UUID-redirects:start ---', `${oldSection}\n\n# --- SSG:UUID-redirects:start ---`);
  }

  const lines = [];
  for (const [id, slug] of slugMap.entries()) {
    lines.push(`/babies/${id}/ /babies/${slug}/ 301`);
  }
  const section = `# --- SSG:UUID-redirects:start ---\n${lines.join('\n')}\n# --- SSG:UUID-redirects:end ---`;

  const re = /# --- SSG:UUID-redirects:start ---[\s\S]*?# --- SSG:UUID-redirects:end ---/;
  if (re.test(content)) {
    content = content.replace(re, section);
  } else {
    // マーカーがなければ先頭近くに挿入
    content = content.replace('/sitemap.xml  /sitemap.xml  200\n', `/sitemap.xml  /sitemap.xml  200\n\n${section}\n`);
  }
  // 特集の301統合セクション（PROP-20260702 P5）
  const spSection = `# --- SSG:special-redirects:start ---\n/specials/kobitokaba/ /species/コビトカバ/ 301\n/specials/white-tiger/ /species/ホワイトタイガー/ 301\n/specials/spring-2026/ /specials/spring/ 301\n# --- SSG:special-redirects:end ---`;
  const spRe = /# --- SSG:special-redirects:start ---[\s\S]*?# --- SSG:special-redirects:end ---/;
  if (spRe.test(content)) {
    content = content.replace(spRe, spSection);
  } else {
    content = content.replace('# --- SSG:UUID-redirects:start ---', `${spSection}\n\n# --- SSG:UUID-redirects:start ---`);
  }

  fs.writeFileSync(redirectsPath, content, 'utf-8');
  console.log(`   ✅ 旧slug→現slug 301: ${oldLines.length} 件（履歴 ${Object.keys(slugHistory).length} 頭分）`);
}

/**
 * slug 履歴を読み込み、今回の slug を追記して保存し、履歴（id → slug[]）を返す。
 * 履歴ファイルが無い初回は、既存 _redirects の UUID セクション（前回ビルド時点の id→slug）から種をまく。
 * 保存先は web/ 配下（GitHub Actions の `git add web/` で自動コミットされる）。
 */
function buildSlugHistory(slugMap, redirectsContent) {
  const historyPath = path.join(WEB_DIR, 'assets', 'data', 'slug-history.json');
  let history = {};
  if (fs.existsSync(historyPath)) {
    try { history = JSON.parse(fs.readFileSync(historyPath, 'utf-8')) || {}; } catch (e) {
      console.warn(`   ⚠️  slug-history.json 読込失敗（空から再構築）: ${e.message}`);
      history = {};
    }
  } else {
    const m = redirectsContent.match(/# --- SSG:UUID-redirects:start ---([\s\S]*?)# --- SSG:UUID-redirects:end ---/);
    if (m) {
      for (const line of m[1].split('\n')) {
        const mm = line.match(/^\/babies\/([0-9a-f-]{36})\/ \/babies\/(.+)\/ 301$/);
        if (mm) history[mm[1]] = [mm[2]];
      }
      console.log(`   🌱 slug 履歴を前回の _redirects から初期化（${Object.keys(history).length} 頭）`);
    }
  }
  for (const [id, slug] of slugMap.entries()) {
    const list = history[id] || (history[id] = []);
    if (!list.includes(slug)) list.push(slug);
  }
  fs.mkdirSync(path.dirname(historyPath), { recursive: true });
  fs.writeFileSync(historyPath, JSON.stringify(history, null, 1) + '\n', 'utf-8');
  return history;
}

/**
 * 履歴から「旧slug → 転送先」の _redirects 行を作る。
 * - いま誰かが使っている slug は転送しない（別の子に引き継がれた slug を奪わないため）
 * - 生存している子の旧 slug → その子の現 slug
 * - 削除された子の旧 slug → /babies/
 */
function slugHistoryRedirectLines(slugMap, history) {
  const active = new Set(slugMap.values());
  const seen = new Set();
  const lines = [];
  for (const [id, slugs] of Object.entries(history)) {
    const current = slugMap.get(id);
    for (const old of slugs) {
      if (!old || old === current || active.has(old) || seen.has(old)) continue;
      // _redirects は空白区切りのため、空白を含む slug は書かない（slugify で空白は除去済みのはず）
      if (/\s/.test(old)) continue;
      seen.add(old);
      lines.push(`/babies/${old}/ ${current ? `/babies/${current}/` : '/babies/'} 301`);
    }
  }
  return lines;
}

// ─── データ取得（Supabase または モックファイル） ────────────────────

const USE_MOCK = process.argv.includes('--mock');

// 公開状況(display_status)を babies テーブルから取得し id でマージ。失敗時は全件 public。
async function mergeDisplayStatus(list) {
  if (USE_MOCK) { list.forEach(b => { if (!b.display_status) b.display_status = 'public'; if (!b.name_status) b.name_status = 'confirmed'; }); return; }
  try {
    const rows = await sbFetch('/rest/v1/babies?select=id,display_status,name_status,naming_url,naming_deadline,public_date,family&limit=1000');
    const m = new Map(rows.map(r => [r.id, r]));
    list.forEach(b => { const r = m.get(b.id); b.display_status = (r && r.display_status) || 'public'; b.name_status = (r && r.name_status) || 'confirmed'; b.naming_url = (r && r.naming_url) || null; b.naming_deadline = (r && r.naming_deadline) || null; b.public_date = (r && r.public_date) || null; b.family = (r && r.family) || null; });
  } catch (e) {
    console.warn(`   \u26A0\uFE0F  status \u53D6\u5F97\u5931\u6557 \u2014 \u65E2\u5B9A\u5024 (${e.message})`);
    list.forEach(b => { b.display_status = 'public'; b.name_status = 'confirmed'; });
  }
}

// 独自プロフィール本文(editorial_note)を babies から取得し id でマージ。
// ※ display_status の取得とは独立した try/catch。列が無い/失敗してもサイト全体に影響させない。
async function mergeEditorialNote(list) {
  if (USE_MOCK) return;
  try {
    const rows = await sbFetch('/rest/v1/babies?select=id,editorial_note&editorial_note=not.is.null&limit=1000');
    const m = new Map(rows.map(r => [r.id, r.editorial_note]));
    list.forEach(b => { const v = m.get(b.id); if (v && String(v).trim()) b.editorial_note = v; });
    const cnt = list.filter(b => b.editorial_note).length;
    if (cnt) console.log(`   ✍️  独自プロフィール: ${cnt} 頭`);
  } catch (e) { console.warn(`   ⚠️  editorial_note 取得スキップ (${e.message})`); }
}

// provisional（なまえ待ち）が babies_public に出ない場合の取りこぼし防止：babies から補完
async function appendMissingProvisional(list) {
  if (USE_MOCK) return;
  try {
    const ids = new Set(list.map(b => b.id));
    const raw = await sbFetch('/rest/v1/babies?select=id,name,species,birthday,thumbnail_url,display_status,name_status,naming_url,naming_deadline,public_date,family,zoo_id,zoo:zoos(name,prefecture)&name_status=eq.provisional&order=birthday.desc.nullslast&limit=500');
    for (const x of raw) {
      if (ids.has(x.id)) continue;
      list.push({ id: x.id, name: x.name, species: x.species, birthday: x.birthday, thumbnail_url: x.thumbnail_url, zoo_id: x.zoo_id, zoo_name: x.zoo?.name || '', prefecture: x.zoo?.prefecture || '', display_status: x.display_status || 'public', name_status: 'provisional', naming_url: x.naming_url || null, naming_deadline: x.naming_deadline || null, public_date: x.public_date || null, family: x.family || null });
    }
  } catch (e) { console.warn(`   \u26A0\uFE0F  provisional \u88DC\u5B8C\u5931\u6557 (${e.message})`); }
}

// 2026-12-16: display_status = 'hidden' の子はサイトに一切出さない（削除せず非公開にする。旧URLは /babies/ へ301）
function dropHidden(list) {
  const out = list.filter(b => b.display_status !== 'hidden');
  if (out.length !== list.length) console.log(`   🙈 非公開(hidden): ${list.length - out.length} 件を除外`);
  return out;
}

async function fetchBabies() {
  if (USE_MOCK) {
    // モック: 赤ちゃんサンプルデータ（--mock フラグ時）
    return [
      { id: 'demo-baby-001', name: 'レオ',   species: 'ライオン',    birthday: '2024-03-15', zoo_name: 'サンプル動物園', prefecture: '東京都', thumbnail_url: null },
      { id: 'demo-baby-002', name: 'パンちゃん', species: 'ジャイアントパンダ', birthday: '2023-09-01', zoo_name: 'サンプル動物園', thumbnail_url: null },
      { id: 'demo-baby-003', name: 'ぺんた', species: 'ペンギン',    birthday: '2025-01-10', zoo_name: 'デモ水族館', prefecture: '大阪府',    thumbnail_url: null },
      { id: 'demo-baby-004', name: 'もみじ', species: 'レッサーパンダ', birthday: '2026-09-20', zoo_name: 'サンプル動物園', prefecture: '東京都', thumbnail_url: 'https://x.com/example_zoo/status/1850000000000000000' },
      { id: 'demo-baby-005', name: 'ナギ', species: 'チーター', birthday: '2026-10-01', zoo_name: 'デモ水族館', prefecture: '大阪府', thumbnail_url: 'https://www.instagram.com/p/DEMO12345/' },
      { id: 'demo-baby-006', name: 'ソラ', species: 'キリン', birthday: '2026-08-15', zoo_name: 'サンプル動物園', prefecture: '東京都', thumbnail_url: '/assets/img/og.png' },
    ];
  }
  try {
    const data = await sbFetch('/rest/v1/babies_public?select=id,name,species,birthday,thumbnail_url,zoo_id,zoo_name,prefecture&order=birthday.desc.nullslast&limit=500');
    await mergeDisplayStatus(data);
    await appendMissingProvisional(data);
    await mergeEditorialNote(data);
    const shown = dropHidden(data);
    console.log(`   ✅ 赤ちゃん: ${shown.length} 件`);
    return shown;
  } catch (e) {
    console.warn(`   ⚠️  babies_public 失敗 — babies テーブルで再試行 (${e.message})`);
    const raw = await sbFetch('/rest/v1/babies?select=id,name,species,birthday,thumbnail_url,display_status,name_status,zoo_id,zoo:zoos(name,prefecture)&order=birthday.desc.nullslast&limit=500');
    const data = raw.map(x => ({ ...x, zoo_name: x.zoo?.name || '', prefecture: x.zoo?.prefecture || '', display_status: x.display_status || 'public', name_status: x.name_status || 'confirmed' }));
    await mergeEditorialNote(data);
    const shown = dropHidden(data);
    console.log(`   ✅ 赤ちゃん（フォールバック）: ${shown.length} 件`);
    return shown;
  }
}

async function fetchNews() {
  if (USE_MOCK) {
    // モック: 既存 mock JSON を読み込み（id を付与）
    const mockPath = path.join(WEB_DIR, 'assets', 'mock', 'news.json');
    const raw = JSON.parse(fs.readFileSync(mockPath, 'utf-8'));
    return raw.map((x, i) => ({ id: `demo-news-${String(i + 1).padStart(3, '0')}`, ...x }));
  }
  const data = await sbFetch('/rest/v1/news_feed_v2?select=id,title,url,published_at,source_name,source_url,thumbnail_url,kind,featured&order=published_at.desc,id.desc&limit=200');
  console.log(`   ✅ ニュース: ${data.length} 件`);
  return data;
}


// ─── baby 個別ニュース取得 ─────────────────────────────────────────────
// 動物・赤ちゃん関連のキーワード（タイトル品質フィルタ用）
// 動物・園関連キーワード（タイトル品質フィルタ）
const ANIMAL_CONTEXT_KEYWORDS = [
  '動物園','水族館','サファリ','こども動物','動物公園','動物公苑','どうぶつ',
  '動物の','動物が','動物に','動物を','動物達','動物たち',
  '飼育','展示','繁殖','種の保存','保全','飼育員','獣医','園内',
  '動物園で','動物園が','動物園の','水族館で','水族館の',
];
const BABY_CONTEXT_KEYWORDS = [
  '赤ちゃん','ベビー','誕生','生まれ','産まれ','お披露目','披露','命名','名づけ',
  '双子','三つ子','親子','母子',
];
const ANIMAL_NEWS_KEYWORDS = [...ANIMAL_CONTEXT_KEYWORDS, ...BABY_CONTEXT_KEYWORDS];
// 注: '子ども/子供/こども/子/育/初/名前/歳/カ月/ヶ月/か月/頭/匹/羽/成長' は人間の話題と誤マッチしやすいので除外
function isAnimalNewsTitle(title, baby) {
  if (!title) return false;
  // (1) 種名が含まれる場合は通過（「ゾウ」「パンダ」など）
  if (baby && baby.species && title.includes(baby.species)) return true;
  // (2) この baby の動物園名がタイトルに含まれる場合は通過（「日本モンキーセンター」など）
  if (baby && baby.zoo_name && title.includes(baby.zoo_name)) return true;
  // (3) 動物文脈キーワード（動物園/水族館/サファリ/飼育/繁殖など）が含まれる
  return ANIMAL_CONTEXT_KEYWORDS.some(k => title.includes(k));
}
function isNameStrongMatch(title, baby) {
  if (!title || !baby || !baby.name) return false;
  const name = baby.name.trim();
  if (name.length < 2) return false;
  if (!title.includes(name)) return false;
  // 厳格な strong match:「名前」+「種名 OR 動物園名」両方含むこと
  // 種名: 「Coqu」+「ゾウ」のように名前と種が一緒に出てくる場合
  // 動物園名: 「ふく」+「野毛山動物園」のように所属が明示されている場合
  const hasSpecies = baby.species && title.includes(baby.species);
  const hasZoo     = baby.zoo_name && title.includes(baby.zoo_name);
  return hasSpecies || hasZoo;
}

// baby に紐づくニュースを zoo_id 経由で取得（fallback: sources経由）
// zoo_name → zoo_ids[] のキャッシュ（同名zoo複数登録への対処）
const ZOO_IDS_BY_NAME_CACHE = new Map();
async function resolveAllZooIds(baby) {
  const ids = new Set();
  if (baby && baby.zoo_id) ids.add(baby.zoo_id);
  if (!baby || !baby.zoo_name || USE_MOCK) return Array.from(ids);
  const key = baby.zoo_name.trim();
  if (!key) return Array.from(ids);
  const cached = ZOO_IDS_BY_NAME_CACHE.get(key);
  if (cached) { cached.forEach(i => ids.add(i)); return Array.from(ids); }
  try {
    // (1) 完全一致
    const exact = await sbFetch(`/rest/v1/zoos?select=id,name&name=eq.${encodeURIComponent(key)}`);
    (exact||[]).forEach(z => ids.add(z.id));
    // (2) 「baby.zoo_name を全体として」末尾に含む長い zoos.name のみ追加（特定的）
    // 例: baby.zoo_name='ズーラシア' → 'よこはま動物園ズーラシア' を取り込みOK
    //     baby.zoo_name='上野動物園' → '恩賜上野動物園' を取り込みOK
    // ただしキーが3文字以下なら誤マッチ多発するので拡張しない
    if (key.length >= 4) {
      const long = await sbFetch(`/rest/v1/zoos?select=id,name&name=ilike.*${encodeURIComponent(key)}&limit=5`);
      (long||[]).forEach(z => {
        // 念のため、検索hitした name が key を本当に「含む」ことを再確認
        if (z.name && z.name.includes(key)) ids.add(z.id);
      });
    }
    ZOO_IDS_BY_NAME_CACHE.set(key, Array.from(ids));
  } catch (e) {}
  return Array.from(ids);
}

async function fetchNewsForBaby(baby) {
  if (process.env.SSG_SKIP_NEWS === '1') return []; // 手元の表示確認用（1頭ごとのニュース取得を省いて速くする）
  if (USE_MOCK || !baby || !baby.zoo_id) return [];
  try {
    const zooIds = await resolveAllZooIds(baby);
    if (!zooIds.length) return [];
    
    // 全 zoo_id をまとめて検索
    const ids = zooIds.map(encodeURIComponent).join(',');
    const url = `/rest/v1/news_items?select=id,title,url,published_at,source_name,thumbnail_url&zoo_id=in.(${ids})&order=published_at.desc&limit=80`;
    let data = await sbFetch(url);
    
    // フォールバック: source 経由
    if (!Array.isArray(data) || data.length === 0) {
      try {
        const srcs = await sbFetch(`/rest/v1/sources?select=id&zoo_id=in.(${ids})&enabled=eq.true&limit=30`);
        if (Array.isArray(srcs) && srcs.length > 0) {
          const sids = srcs.map(s => s.id).filter(Boolean).join(',');
          if (sids) {
            data = await sbFetch(`/rest/v1/news_items?select=id,title,url,published_at,source_name,thumbnail_url&source_id=in.(${sids})&order=published_at.desc&limit=80`);
          }
        }
      } catch (e) {}
    }
    
    if (!Array.isArray(data) || !data.length) return [];

    // 重複排除（同じ url を含む news）
    const seenUrls = new Set();
    const deduped = data.filter(n => {
      if (!n.url || seenUrls.has(n.url)) return false;
      seenUrls.add(n.url);
      return true;
    });

    // フィルタ: タイトル品質
    const relevant = deduped.filter(n => isAnimalNewsTitle(n.title, baby));
    if (!relevant.length) return [];

    // スコア: name strong match を上位に
    const scored = relevant.map(n => ({
      ...n,
      _score: isNameStrongMatch(n.title, baby) ? 0 : 1,
    }));
    scored.sort((a, b) => {
      if (a._score !== b._score) return a._score - b._score;
      return (b.published_at || '').localeCompare(a.published_at || '');
    });
    return scored.slice(0, 5);
  } catch (e) {
    return [];
  }
}

// ─── ZOOS 整合性チェック ─────────────────────────────────────────────
// zoos-data.js の ZOOS と Supabase zoos テーブル／babies の突合を検査してログに出す。
// db_name 不一致（動物園ページが「赤ちゃん0頭」と誤判定され noindex 化）や
// db_name 重複（複数ページが同じ赤ちゃんを掲載＝重複コンテンツ）は
// babies.filter(b => b.zoo_name === zoo.db_name) が静かに0件を返すだけで
// ビルドは正常終了してしまうため、気づけるようにする。
//
// ※ 検査は警告を出すだけ。process.exit(1) や throw は絶対にしない。
//    このSSGは毎日 JST 06:00 の GitHub Actions で自動実行されており、
//    ここで落とすとサイト全体の更新が止まるため。
//    mergeEditorialNote() と同じく全体を try/catch で包み、失敗してもビルドを継続する。
async function auditZoosData(babies) {
  if (USE_MOCK) return;
  console.log('\n🔎 ZOOS 整合性チェック');
  try {
    const rows = await sbFetch('/rest/v1/zoos?select=name&limit=1000');
    const dbNames = rows.map(r => r.name).filter(Boolean);
    const dbNameSet = new Set(dbNames);

    // ① db_name が zoos テーブルに存在しない
    const missing = ZOOS.filter(z => !dbNameSet.has(z.db_name));
    if (missing.length) {
      console.warn(`   ⚠️  db_name が zoos テーブルに存在しない: ${missing.length}件`);
      for (const z of missing) {
        // 候補は双方向の部分一致のみ。編集距離などのあいまい検索は
        // 「旭山動物園 → 野毛山動物園」のような無関係な候補を出すため使わない。
        // 候補は提示するだけで、自動修正は絶対にしない。
        const cand = dbNames.filter(n => n.includes(z.db_name) || z.db_name.includes(n));
        console.warn(`       - slug=${z.slug} db_name='${z.db_name}'  候補: ${cand.length ? cand.map(n => `'${n}'`).join(', ') : 'なし'}`);
      }
    } else {
      console.log('   ⚠️  db_name が zoos テーブルに存在しない: 0件');
    }

    // ② db_name の重複（複数エントリが同じ園を指す＝重複コンテンツ）
    const byDbName = new Map();
    for (const z of ZOOS) {
      if (!byDbName.has(z.db_name)) byDbName.set(z.db_name, []);
      byDbName.get(z.db_name).push(z.slug);
    }
    const dupDb = [...byDbName.entries()].filter(([, v]) => v.length > 1);
    console[dupDb.length ? 'warn' : 'log'](`   ⚠️  db_name の重複: ${dupDb.length}件`);
    for (const [n, slugs] of dupDb) console.warn(`       - db_name='${n}' → slug: ${slugs.join(', ')}`);

    // ③ slug の重複
    const bySlug = new Map();
    for (const z of ZOOS) {
      if (!bySlug.has(z.slug)) bySlug.set(z.slug, []);
      bySlug.get(z.slug).push(z.db_name);
    }
    const dupSlug = [...bySlug.entries()].filter(([, v]) => v.length > 1);
    console[dupSlug.length ? 'warn' : 'log'](`   ⚠️  slug の重複: ${dupSlug.length}件`);
    for (const [s, names] of dupSlug) console.warn(`       - slug='${s}' → db_name: ${names.join(', ')}`);

    // ④ 赤ちゃんが1頭以上いるのに ZOOS にエントリが無い園
    const registered = new Set(ZOOS.map(z => z.db_name));
    const countByZoo = new Map();
    for (const b of babies) {
      if (!b.zoo_name) continue;
      countByZoo.set(b.zoo_name, (countByZoo.get(b.zoo_name) || 0) + 1);
    }
    const orphans = [...countByZoo.entries()]
      .filter(([n]) => !registered.has(n))
      .sort((a, b) => b[1] - a[1]);
    if (orphans.length) {
      console.warn(`   ℹ️  赤ちゃんがいるのに ZOOS 未登録: ${orphans.length}園`);
      console.warn(`       - ${orphans.map(([n, c]) => `${n} (${c}頭)`).join(' / ')}`);
    } else {
      console.log('   ℹ️  赤ちゃんがいるのに ZOOS 未登録: 0園');
    }

    const critical = missing.length + dupDb.length + dupSlug.length;
    if (critical === 0) console.log('   ✅ 重大な不整合なし');
    else console.warn(`   ❗ 重大な不整合 ${critical}件 — zoos-data.js の修正を検討してください（自動修正はしません）`);
  } catch (e) {
    console.warn(`   ⚠️  ZOOS 整合性チェックをスキップ (${e.message})`);
  }
}

// ─── メイン ─────────────────────────────────────────────────────────

async function main() {
  const t0 = Date.now();
  if (USE_MOCK) {
    console.log('🐾 どうベビ SSG 開始（--mock モード: サンプルデータを使用）\n');
  } else {
    console.log('🐾 どうベビ SSG 開始\n');
  }

  // ── データ取得 ──
  console.log(USE_MOCK ? '📂 モックデータ読み込み中...' : '📡 Supabase からデータ取得中...');

  let babies = [];
  let newsItems = [];

  try {
    babies = await fetchBabies();
    DBBTile.normalizeAll(babies);
    applyVisitChecks(babies);
  } catch (e) {
    console.error(`   ❌ 赤ちゃんデータ取得失敗: ${e.message}`);
  }
  try {
    newsItems = await fetchNews();
  } catch (e) {
    console.warn(`   ⚠️  ニュース取得失敗: ${e.message}`);
  }

  // ── slug マップ構築 ──
  const slugMap = buildSlugMap(babies);
  gwPublishedNow = gwState(babies).published;

  // ── 赤ちゃん個別ページ（slug URL + UUID リダイレクトスタブ）──
  console.log(`\n🐣 赤ちゃん個別ページ生成中 (${babies.length} 件)...`);
  if (!USE_MOCK) await loadVisitReports();
  console.log(`   📰 各赤ちゃんに紐づく最新ニュースを取得中...`);
  let babyCount = 0;
  let withNewsCount = 0;
  for (const b of babies) {
    if (!b.id) continue;
    const slug = slugMap.get(b.id);
    // この baby に紐づくニュース（zoo_id経由）を取得
    const babyNews = await fetchNewsForBaby(b);
    if (babyNews.length > 0) withNewsCount++;
    // slug URL に正規ページを生成
    writeHtml(path.join(WEB_DIR, 'babies', slug, 'index.html'), babyHtml(b, slug, babies, slugMap, babyNews));
    // UUID URL にリダイレクトスタブを生成（既存リンクの後方互換）
    writeHtml(path.join(WEB_DIR, 'babies', String(b.id), 'index.html'), babyRedirectHtml(slug));
    babyCount++;
    if (babyCount % 20 === 0) process.stdout.write(`   ${babyCount}/${babies.length}\n`);
  }
  console.log(`   ✅ ${babyCount} 件完了（うち ${withNewsCount} 件はニュース付き / slug + UUID スタブ）`);

  // ── 孤児ページの掃除（DBから削除された赤ちゃんの残存ページを除去）──
  // babies は limit=500 で全件取得（現状<100件）。取得失敗時は babies=[] となり
  // ここで何も削除しないため、誤って全削除する事故は起きない。
  if (babies.length > 0) {
    const validBabyDirs = [];
    for (const b of babies) {
      if (!b.id) continue;
      const sl = slugMap.get(b.id);
      if (sl) validBabyDirs.push(sl);     // slug 正規ページ
      validBabyDirs.push(String(b.id));   // UUID リダイレクトスタブ
    }
    pruneOrphanDirs(path.join(WEB_DIR, 'babies'), validBabyDirs, '赤ちゃん');
  }

  // ── ニュース個別ページ ──
  console.log(`\n🗞️  ニュース個別ページ生成中 (${newsItems.length} 件)...`);
  let newsCount = 0;
  // 2026-12-16: 外部記事の見出しを転載するだけの個別ページは生成しない（独自の価値がない転載ページ）。既存分は下で全削除。
  for (const item of (GENERATE_NEWS_PAGES ? newsItems : [])) {
    if (!item.id) continue;
    writeHtml(path.join(WEB_DIR, 'news', String(item.id), 'index.html'), newsHtml(item));
    newsCount++;
    if (newsCount % 100 === 0) process.stdout.write(`   ${newsCount}/${newsItems.length}\n`);
  }
  console.log(`   ✅ ${newsCount} 件完了`);

  // ── ニュースの孤児ページ掃除（古いビルド由来の堆積・noindex欠落ページを除去）──
  // news個別ページは noindex かつサイトマップ除外、一覧からは外部記事へ直リンクで
  // 内部被リンクが無いため、現ビルドで生成した集合以外は削除して検索上の損失なし。
  // newsItems が空（取得失敗）の場合は何も削除しない。
  if (!GENERATE_NEWS_PAGES) {
    pruneOrphanDirs(path.join(WEB_DIR, 'news'), [], 'ニュース');
  } else if (newsItems.length > 0) {
    const validNewsDirs = newsItems.filter(i => i.id).map(i => String(i.id));
    pruneOrphanDirs(path.join(WEB_DIR, 'news'), validNewsDirs, 'ニュース');
  }

  // ── ZOOS 整合性チェック（警告のみ・ビルドは止めない） ──
  await auditZoosData(babies);

  // ── 動物園個別ページ ──
  console.log(`\n🏛️  動物園個別ページ生成中 (${ZOOS.length} 園)...`);
  let zooCount = 0;
  for (const zoo of ZOOS) {
    writeHtml(path.join(WEB_DIR, 'zoos', zoo.slug, 'index.html'), zooHtml(zoo, babies, slugMap));
    zooCount++;
  }
  console.log(`   ✅ ${zooCount} 園完了`);

  // ── 動物園一覧ページ ──
  setActiveYearSpecials(babies);
  console.log(`\n🏛️  動物園一覧ページ生成中...`);
  writeHtml(path.join(WEB_DIR, 'zoos', 'index.html'), zooIndexHtml(babies));
  console.log(`   ✅ /zoos/ 出力`);

  // ── 動物園マスターデータ JSON（babies.js の動物園フィルタ用） ──
  const zoosJsonPath = path.join(WEB_DIR, 'assets', 'data', 'zoos.json');
  fs.mkdirSync(path.dirname(zoosJsonPath), { recursive: true });
  const zoosJson = ZOOS.map(z => ({ db_name: z.db_name, name: z.name, prefecture: z.prefecture, count: babies.filter(b => b.zoo_name === z.db_name).length }));
  fs.writeFileSync(zoosJsonPath, JSON.stringify(zoosJson, null, 2) + '\n', 'utf-8');
  console.log(`   ✅ /assets/data/zoos.json 出力（${zoosJson.length}園）`);

  // ── 公開中ではない子の一覧（ブラウザ側のカードにも同じ表示を出す） ──
  if (babies.length > 0) {
    const visitStatus = Object.fromEntries(babies.filter(b => b.id && b.display_status !== 'public').map(b => [b.id, b.display_status]).sort());
    fs.writeFileSync(path.join(WEB_DIR, 'assets', 'data', 'visit-status.json'), JSON.stringify(visitStatus) + '\n', 'utf-8');
    console.log(`   ✅ /assets/data/visit-status.json 出力（公開中以外 ${Object.keys(visitStatus).length}件 / 今会える ${openNowBabies(babies).length}件）`);
  }

  // ── サイト内検索インデックス（PROP-20260613-01 P2#10） ──
  const searchIdx = [];
  for (const b of babies) {
    searchIdx.push({ t: 'baby', n: displayBabyName(b), s: b.species || '', z: b.zoo_name || '', p: b.prefecture || '', u: `/babies/${slugMap.get(b.id) || b.id}/` });
  }
  for (const z of ZOOS) {
    if (z.slug) searchIdx.push({ t: 'zoo', n: z.name, p: z.prefecture || '', u: `/zoos/${z.slug}/` });
  }
  for (const sp of new Set(babies.map(b => b.species).filter(Boolean))) {
    searchIdx.push({ t: 'species', n: sp, u: `/species/${encodeURI(sp)}/` });
  }
  fs.writeFileSync(path.join(WEB_DIR, 'assets', 'data', 'search-index.json'), JSON.stringify(searchIdx), 'utf-8');
  console.log(`   ✅ /assets/data/search-index.json 出力（${searchIdx.length}件）`);

  // ── 赤ちゃん一覧ページ（SSG） ──
  console.log(`\n🐣 赤ちゃん一覧ページ生成中...`);
  writeHtml(path.join(WEB_DIR, 'babies', 'index.html'), babiesIndexHtml(babies, slugMap));
  console.log(`   ✅ /babies/ 出力（${Math.min(babies.length, 48)}件 事前レンダリング）`);

  // ── ニュース一覧ページ（SSG）── 2026-12-16 転載一覧は廃止（/news/ は _redirects でトップへ転送）
  console.log(`\n🗞️  ニュース一覧ページ: 生成停止`);
  if (GENERATE_NEWS_PAGES) writeHtml(path.join(WEB_DIR, 'news', 'index.html'), newsIndexHtml(newsItems));
  else { try { fs.rmSync(path.join(WEB_DIR, 'news', 'index.html'), { force: true }); } catch (e) { /* noop */ } }
  console.log(`   ✅ /news/ 出力（${Math.min(newsItems.length, 36)}件 事前レンダリング）`);

  // ── 動物種別ページ ──
  console.log('\n🐾 動物種別ページ生成中...');
  const speciesSetForPages = new Set(babies.map(b => b.species).filter(Boolean));
  let speciesCount = 0;
  for (const sp of speciesSetForPages) {
    writeHtml(path.join(WEB_DIR, 'species', sp, 'index.html'), speciesHtml(sp, babies, slugMap));
    speciesCount++;
  }
  writeHtml(path.join(WEB_DIR, 'species', 'index.html'), speciesIndexHtml(babies, slugMap));
  console.log(`   ✅ ${speciesCount}種 + 一覧1`);

  // ── 種別ページの孤児掃除（赤ちゃんが0頭になった種のページを除去）──
  if (babies.length > 0) {
    pruneOrphanDirs(path.join(WEB_DIR, 'species'), [...speciesSetForPages], '動物種別');
  }

  // ── 地域（エリア）別ハブ ──
  console.log('\n🗾 エリア別ハブ生成中...');
  const __areaData = areaRegionData(babies);
  writeHtml(path.join(WEB_DIR, 'area', 'index.html'), areaIndexHtml(babies, slugMap, __areaData));
  for (const __rn of __areaData.order) {
    writeHtml(path.join(WEB_DIR, 'area', __rn, 'index.html'), areaRegionHtml(__rn, __areaData.regionMap.get(__rn), babies.length, slugMap, __areaData.order));
  }
  console.log('   ✅ /area/ 出力');

  // ── 都道府県別ページ（2頭以上・地域の検索クエリ狙い）──
  console.log('\n🗾 都道府県別ページ生成中...');
  const __prefData = areaPrefData(babies, PREF_PAGE_MIN);
  for (const __pref of __prefData.order) {
    const __region = __prefData.prefRegion[__pref] || '';
    const __siblings = __prefData.order.filter(p => __prefData.prefRegion[p] === __region);
    writeHtml(path.join(WEB_DIR, 'area', __pref, 'index.html'), areaPrefHtml(__pref, __prefData.prefMap.get(__pref), __region, slugMap, __siblings));
  }
  console.log(`   ✅ 都道府県 ${__prefData.order.length}件 出力`);

  // ── エリアの孤児掃除（しきい値割れ等でページ非生成になった都道府県の旧HTMLを除去）──
  // 恒久対策: 現役の地域ページ(__areaData.order)＋現役の都道府県ページ(__prefData.order)以外の
  // /area/<dir>/ を削除。SSGは書き込みのみで削除しないため、頭数が2未満に減った県の旧HTMLが
  // 孤児として残り、sitemap外indexや誤った頭数表示を生む問題への根治。
  if (babies.length > 0) {
    pruneOrphanDirs(path.join(WEB_DIR, 'area'), [...__areaData.order, ...__prefData.order], 'エリア');
  }

  // ── 関東 動物の赤ちゃんまとめ特集 ──
  console.log('\n🗾 関東特集ページ生成中...');
  writeHtml(path.join(WEB_DIR, 'specials', 'kanto-baby-animals', 'index.html'), kantoBabyAnimalsSpecialHtml(babies, slugMap));
  writeHtml(path.join(WEB_DIR, 'specials', 'kansai-baby-animals', 'index.html'), kansaiBabyAnimalsSpecialHtml(babies, slugMap));
  console.log(`   ✅ /specials/kansai-baby-animals/ 出力`);
  console.log(`   ✅ /specials/kanto-baby-animals/ 出力`);

  // ── 今週の赤ちゃんニュース ──
  if (loadWeeklyIssues().length) {
    writeHtml(path.join(WEB_DIR, 'weekly', 'index.html'), weeklyHtml(babies, slugMap));
    console.log(`\n📰 /weekly/ 出力（最新号 ${loadWeeklyIssues()[0].date}・${loadWeeklyIssues()[0].items.length}件）`);
  }

  // ── 春の特集ページ ──
  console.log(`\n🌸 ${SPRING_YEAR}年春特集ページ生成中...`);
  writeHtml(path.join(WEB_DIR, 'specials', 'spring', 'index.html'), springSpecialHtml(babies, slugMap));
  fs.rmSync(path.join(WEB_DIR, 'specials', 'spring-2026'), { recursive: true, force: true }); // 旧URLは _redirects で301
  console.log(`   ✅ /specials/spring/ 出力`);

  // ── ゴールデンウィーク特集（公式発表で確認できた園がそろうまで出力しない）──
  const __gw = gwState(babies);
  const __gwDir = path.join(WEB_DIR, 'specials', 'golden-week');
  if (__gw.published) {
    writeHtml(path.join(__gwDir, 'index.html'), goldenWeekSpecialHtml(babies, slugMap));
    console.log(`\n🎏 /specials/golden-week/ 出力（確認済み${__gw.zoos.length}園）`);
  } else {
    if (babies.length > 0) fs.rmSync(__gwDir, { recursive: true, force: true });
    console.log(`\n🎏 GW特集: 未公開（確認済みで赤ちゃんがいる園 ${__gw.zoos.length}/${GW_MIN_ZOOS}）`);
  }

  // ── 夏の特集ページ ──
  console.log('\n☀️ 2026年夏特集ページ生成中...');
  writeHtml(path.join(WEB_DIR, 'specials', 'summer-2026', 'index.html'), summerSpecialHtml(babies, slugMap));
  console.log(`   ✅ /specials/summer-2026/ 出力`);

  // ── 7月の3連休（海の日）特集 ──
  console.log('\n🏖️ 7月3連休特集ページ生成中...');
  writeHtml(path.join(WEB_DIR, 'specials', 'july-holiday-2026', 'index.html'), julyHolidaySpecialHtml(babies, slugMap));
  console.log(`   ✅ /specials/july-holiday-2026/ 出力`);

  // ── 絶滅危惧種の赤ちゃん特集ページ ──
  console.log('\n🌍 絶滅危惧種特集ページ生成中...');
  writeHtml(path.join(WEB_DIR, 'specials', 'endangered', 'index.html'), endangeredSpecialHtml(babies, slugMap));
  console.log(`   ✅ /specials/endangered/ 出力`);

  // ── コビトカバ特集は /species/コビトカバ/ へ301統合（PROP-20260702 P5・評価一本化）──
  console.log('\n🦛 コビトカバ特集: 生成停止・旧ディレクトリ削除（301は_redirectsで配信）');
  try { fs.rmSync(path.join(WEB_DIR, 'specials', 'kobitokaba'), { recursive: true, force: true }); } catch (e) { /* noop */ }
  // ホワイトタイガー特集も種類ページへ統合（2026-12-30：同じ内容の2ページが検索で競合していたため）
  try { fs.rmSync(path.join(WEB_DIR, 'specials', 'white-tiger'), { recursive: true, force: true }); } catch (e) { /* noop */ }

  // ── 年別まとめ特集（2026ベビーラッシュ／2025年生まれ）──
  console.log('\n🎉 年別まとめ特集ページ生成中...');
  for (const cfg of activeYearSpecials) {
    writeHtml(path.join(WEB_DIR, 'specials', cfg.slug, 'index.html'), yearSpecialHtml(cfg, babies, slugMap));
    console.log(`   ✅ /specials/${cfg.slug}/ 出力`);
  }

  // ── レッサーパンダの赤ちゃん特集ページ ──
  console.log('\n🐼 レッサーパンダ特集ページ生成中...');
  writeHtml(path.join(WEB_DIR, 'specials', 'red-panda', 'index.html'), redPandaSpecialHtml(babies, slugMap));
  console.log(`   ✅ /specials/red-panda/ 出力`);

  // ── ラッコに会える水族館（手書き特集） ──
  writeHtml(path.join(WEB_DIR, 'specials', 'sea-otter', 'index.html'), seaOtterSpecialHtml());
  console.log(`   ✅ /specials/sea-otter/ 出力`);

  // ── 単独種特集（設定駆動・複数種） ──
  console.log('\n🐾 単独種特集（設定駆動）生成中...');
  for (const cfg of SINGLE_SPECIES_SPECIALS) {
    writeHtml(path.join(WEB_DIR, 'specials', cfg.slug, 'index.html'), singleSpeciesSpecialHtml(cfg, babies, slugMap));
    console.log(`   ✅ /specials/${cfg.slug}/ 出力`);
  }

  // ── 特集ハブ一覧ページ ──
  console.log('\n📚 特集ハブ一覧ページ生成中...');
  writeHtml(path.join(WEB_DIR, 'specials', 'index.html'), specialsIndexHtml(babies));
  console.log(`   ✅ /specials/ 出力`);

  // ── 命名投票うけつけ中ハブ（PROP第1波） ──
  console.log('\n🗳️  命名投票ハブ生成中...');
  writeHtml(path.join(WEB_DIR, 'naming', 'index.html'), namingHubHtml(babies, slugMap));
  console.log(`   ✅ /naming/ 出力`);

  // ── サイトマップ ──
  // ── HTMLサイトマップ ──
  console.log('\n📄 sitemap.html 生成中...');
  writeHtml(path.join(WEB_DIR, 'sitemap', 'index.html'), buildSitemapHtml(babies, newsItems, slugMap));
  console.log(`   ✅ /sitemap/ 出力`);

  console.log('\n🗺️  sitemap.xml 生成中...');
  const sitemapXml = buildSitemap(babies, newsItems, slugMap);
  writeHtml(path.join(WEB_DIR, 'sitemap.xml'), sitemapXml);
  // sitemap-v2.xml は 1 本化（PROP-20260604-01）により廃止。/_redirects で 301 集約。
  console.log(`   ✅ ${babyCount + newsCount + zooCount + 5} URL を出力`);

  // ── baby-slugs.json（JS 側のリンク生成に使用） ──
  const slugsJsonPath = path.join(WEB_DIR, 'assets', 'data', 'baby-slugs.json');
  const slugsJson = babies
    .filter(b => b.id && slugMap.has(b.id))
    .map(b => ({ id: b.id, slug: slugMap.get(b.id) }));
  fs.writeFileSync(slugsJsonPath, JSON.stringify(slugsJson) + '\n', 'utf-8');
  console.log(`   ✅ /assets/data/baby-slugs.json 出力（${slugsJson.length}件）`);

  // ── _redirects の UUID 301 セクション更新（本番 SSG のみ） ──
  if (!USE_MOCK) {
    console.log('\n🔀 _redirects UUID 301リダイレクト更新中...');
    updateRedirects(slugMap);
    console.log(`   ✅ ${slugMap.size} 件の UUID→slug 301リダイレクト更新`);
  }

  // ── index.html SSG注入（新着の赤ちゃん・最新ニュース） ──
  console.log('\n🏠 index.html SSG注入中...');
  patchIndexHtml(babies, newsItems, slugMap);
  console.log('   ✅ index.html 新着セクション注入完了');

  // ── プライバシーポリシー：宿泊リンクを出しているときだけアゴダの広告の説明を入れる ──
  const privacyPath = path.join(WEB_DIR, 'privacy', 'index.html');
  if (fs.existsSync(privacyPath)) {
    const hotelOn = Object.keys(HOTEL_AREAS).some(name => hotelLink(name));
    fs.writeFileSync(privacyPath, patchSection(fs.readFileSync(privacyPath, 'utf-8'), 'rakuten', hotelOn ? `
      <p>
        一部の動物園ページでは、アフィリエイトサービス「<strong>A8.net</strong>」を通じて、宿泊予約サイト「アゴダ」のページを紹介しています。
        リンク経由で予約した場合、本サイトが一定の報酬を受け取ることがあります。リンクには「広告」と表示しています。
      </p>
      ` : ''), 'utf-8');
  }

  // ── calendar/index.html SSG注入 ──
  console.log('\n📅 calendar/index.html SSG注入中...');
  patchCalendarHtml(babies, slugMap);
  console.log('   ✅ calendar/index.html 当月カレンダー注入完了');

  // ── 静的 HTML の GA4 ID 差し替え ──────────────────────────────────
  // SSG で生成したページは既に GA_ID を埋め込み済み。
  // 手書きの静的ページ（index.html 等）は G-YRQJXRMEN2 プレースホルダのままなので
  // 実際の計測 ID が環境変数で渡された場合のみ差し替える。
  if (GA_ID !== 'G-YRQJXRMEN2') {
    // パスは WEB_DIR 起点で解決する。'web/...' を直接書くと SSG_WRITE_PROD に関係なく
    // 本番ディレクトリへ書き込んでしまい、出力先の切り替えを素通りしてしまうため。
    const staticHtmlFiles = [
      'index.html',
      'babies/index.html',
      'news/index.html',
      'news/article.html',
      'calendar/index.html',
      'privacy/index.html',
      'zoos/index.html',
    ];
    let patchCount = 0;
    for (const rel of staticHtmlFiles) {
      const absPath = path.join(WEB_DIR, rel);
      if (!fs.existsSync(absPath)) continue;
      const original = fs.readFileSync(absPath, 'utf-8');
      const patched  = original.replaceAll('G-YRQJXRMEN2', GA_ID);
      if (patched !== original) {
        fs.writeFileSync(absPath, patched, 'utf-8');
        patchCount++;
      }
    }
    if (patchCount > 0) console.log(`   GA4 ID を静的ページ ${patchCount} 件に適用 (${GA_ID})`);
  }

  // 全HTMLのJS/CSS参照にバージョンを付与（キャッシュ即時更新）
  versionAssets();

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  if (process.env.OG_SPECS) fs.writeFileSync(process.env.OG_SPECS, JSON.stringify(Object.fromEntries(ogSpecs), null, 1));
  const ogMissing = [...ogSpecs.keys()].filter(h => !fs.existsSync(path.join(OG_DIR, `${h}.png`))).length;
  if (ogMissing) console.log(`\n🖼️  共有画像がまだ無いもの: ${ogMissing} 件（node scripts/og-cards.mjs で作成。それまでは種類ごと・共通の画像を使用）`);
  console.log(`\n🎉 SSG 完了 (${elapsed}s)`);
  console.log(`   赤ちゃんページ: ${babyCount} 件`);
  console.log(`   ニュースページ: ${newsCount} 件`);
  console.log(`   動物園ページ:   ${zooCount} 園 + 一覧1`);
  console.log(`   合計: ${babyCount + newsCount + zooCount + 1} ページ生成`);
}

main().catch(err => {
  console.error('\n❌ SSG エラー:', err);
  process.exit(1);
});
