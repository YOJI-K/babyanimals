/*
 * 共有画像（1200x630 PNG）を作る。手元で実行し、できた画像をコミットする。
 *   node scripts/og-cards.mjs          … まだ無い画像だけ作る
 *   node scripts/og-cards.mjs --common … 共通画像 web/assets/img/og.png も作り直す
 * 何を描くか（名前・種類・園・誕生日）は ssg.js の ogBabyCard / ogSpeciesCard が決める。
 * 動物園や個人の写真は使わず、web/assets/img/species/ の自作イラストだけを使う。
 * 必要なもの：playwright（Chromium）と、文字のための Google Fonts への接続。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require(path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'playwright'))); }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web/assets/og');
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=M+PLUS+Rounded+1c:wght@800';
const COLORS = { // style.css の .ph-tile--* と同じ
  cat: ['#FCE7CF', '#8F450B'], hoof: ['#E4F0D9', '#3D6320'], primate: ['#FADFE4', '#962A45'],
  bird: ['#DCEBF8', '#1F5A8A'], sea: ['#D5F0EC', '#0E5F58'], reptile: ['#EEF0D2', '#5A5A12'], other: ['#ECE4F7', '#57398C'],
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// 「赤ちゃん」や（ ）の途中で改行しない
const wrap = s => esc(s).replace(/赤ちゃん|（[^）]*）/g, m => `<span style="display:inline-block">${m}</span>`);
const svg = p => 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(ROOT, 'web', p)).toString('base64');

const css = await (await fetch(FONT_CSS)).text();
const fontUrl = css.match(/url\((https:[^)]+)\)/)[1];
const font = Buffer.from(await (await fetch(fontUrl)).arrayBuffer()).toString('base64');

const base = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:R;src:url(data:font/ttf;base64,${font})}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;font-family:R,sans-serif;color:#3b2a1a}
#c{width:1200px;height:630px;padding:44px;background:var(--bg);display:flex}
.in{flex:1;background:#fffdf9;border-radius:44px;display:flex;align-items:center;gap:44px;padding:0 56px 0 48px;position:relative}
.art{width:400px;height:400px;flex:none;border-radius:50%;background:var(--bg);display:grid;place-items:center}
.art img{width:300px;height:300px}
.tx{flex:1;min-width:0;padding-bottom:56px}
.t{font-size:84px;line-height:1.2;color:var(--fg);word-break:keep-all;overflow-wrap:anywhere}
.s{font-size:42px;line-height:1.35;margin-top:14px}
.m{font-size:32px;line-height:1.55;margin-top:22px;white-space:pre-line;color:#6b5644}
.b{position:absolute;right:52px;bottom:34px;font-size:34px;color:#B4530A}
.b small{font-size:24px;color:#6b5644;margin-left:14px}
.row{display:flex;gap:26px;margin-top:40px}.row i{width:128px;height:128px;border-radius:50%;display:grid;place-items:center}.row img{width:94px}
</style><div id="c"></div>`;

const card = s => {
  const [bg, fg] = COLORS[s.group] || COLORS.other;
  const art = s.art ? svg(s.art) : svg('/assets/img/favicon.svg');
  return `<div id="c" style="--bg:${bg};--fg:${fg}"><div class="in"><div class="art"><img src="${art}"></div>
  <div class="tx"><div class="t">${wrap(s.title)}</div>${s.sub ? `<div class="s">${wrap(s.sub)}</div>` : ''}${s.meta ? `<div class="m">${wrap(s.meta)}</div>` : ''}</div>
  <div class="b">どうベビ<small>zoobabies.jp</small></div></div></div>`;
};
const common = () => {
  const pick = [['elephant', 'hoof'], ['tiger', 'cat'], ['red-panda', 'other'], ['penguin', 'bird'], ['giraffe', 'primate'], ['sealion', 'sea']]
    .filter(([n]) => fs.existsSync(path.join(ROOT, `web/assets/img/species/${n}.svg`)));
  return `<div id="c" style="--bg:#FA9932;--fg:#B4530A"><div class="in" style="justify-content:center;text-align:center"><div>
  <div class="t" style="font-size:132px">どうベビ</div><div class="s" style="font-size:46px;margin-top:6px">全国の動物園・水族館の赤ちゃん図鑑</div>
  <div class="row" style="justify-content:center">${pick.map(([n, g]) => `<i style="background:${COLORS[g][0]}"><img src="${svg(`/assets/img/species/${n}.svg`)}"></i>`).join('')}</div>
  </div></div></div>`;
};

const specFile = path.join(os.tmpdir(), `og-specs-${process.pid}.json`);
execFileSync('node', [path.join(ROOT, 'scripts/ssg.js')], { env: { ...process.env, SSG_WRITE_PROD: '', SSG_SKIP_NEWS: '1', OG_SPECS: specFile }, stdio: ['ignore', 'ignore', 'inherit'] });
const specs = JSON.parse(fs.readFileSync(specFile, 'utf-8'));
fs.rmSync(specFile);
fs.mkdirSync(OUT, { recursive: true });

const jobs = Object.entries(specs).map(([h, s]) => [path.join(OUT, `${h}.png`), () => card(s)]).filter(([f]) => !fs.existsSync(f));
if (process.argv.includes('--common')) jobs.push([path.join(ROOT, 'web/assets/img/og.png'), common]);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(base);
await page.evaluate(() => document.fonts.load('80px R'));
let overflow = 0;
for (const [file, html] of jobs) {
  const ok = await page.evaluate(async h => {
    document.getElementById('c').outerHTML = h;
    await document.fonts.ready;
    await Promise.all([...document.images].map(i => i.decode()));
    // 長い名前は収まるまで小さくする
    const tx = document.querySelector('.tx');
    if (!tx) return true;
    const t = tx.querySelector('.t');
    let size = 84;
    while (size > 40 && (tx.scrollWidth > tx.clientWidth || tx.offsetHeight > 470 || t.offsetHeight > size * 1.2 * 2.1)) { size -= 4; t.style.fontSize = `${size}px`; }
    return tx.offsetHeight <= 500;
  }, html());
  if (!ok) { overflow++; console.warn('文字があふれています:', path.basename(file)); }
  await page.screenshot({ path: file });
}
await browser.close();
// 色数をしぼって軽くする（Python の Pillow が無い環境ではそのまま）
if (jobs.length) {
  try {
    execFileSync('python3', ['-I', '-c', `import sys
from PIL import Image
for f in sys.stdin.read().split('\\n'):
    Image.open(f).convert('RGB').quantize(128, dither=0).save(f, optimize=True)`], { input: jobs.map(j => j[0]).join('\n'), stdio: ['pipe', 'inherit', 'inherit'] });
  } catch { console.warn('Pillow が無いため、軽量化は省きました'); }
}
console.log(`共有画像 ${jobs.length} 枚を作成（あふれ ${overflow} 件）`);
