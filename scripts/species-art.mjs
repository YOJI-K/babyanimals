// 種類別の自作イラスト（正面顔・36x36）を web/assets/img/species/*.svg に書き出す。
// 写真がない子の一覧カード・行・詳細ページと、共有用画像（scripts/og-cards.mjs）で使う。
// 使い方: node scripts/species-art.mjs   ※ 絵を直したときだけ手元で実行し、SVG をコミットする
// レッサーパンダ（red-panda.svg）は手描きの既存ファイルを使うため、ここでは作らない。
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../web/assets/img/species');
const INK = '#2B1A12';

const e = (cx, cy, rx, ry, f, rot) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${f}"${rot ? ` transform="rotate(${rot} ${cx} ${cy})"` : ''}/>`;
const c = (cx, cy, r, f) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${f}"/>`;
const p = (d, f) => `<path d="${d}" fill="${f}"/>`;
const l = (d, s = INK, w = 1) => `<path d="${d}" stroke="${s}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
/** 左右対称に2つ描く（x は中心からの距離） */
const pair = (fn) => fn(-1) + fn(1);
const X = (s, d) => +(18 + s * d).toFixed(2);
/** 左半分のパスを書けば右側にも鏡写しで描く */
const mirror = (inner) => `${inner}<g transform="matrix(-1 0 0 1 36 0)">${inner}</g>`;

const eyes = (d = 5, y = 19, r = 1.8, ink = INK) => pair(s => c(X(s, d), y, r, ink) + c(X(s, d) + .55, y - .6, r * .32, '#fff'));
const nose = (y = 23.4, rx = 2.1, ry = 1.5, f = INK) => e(18, y, rx, ry, f);
const mouth = (y = 24.8, w = 2.6, s = INK) => l(`M18 ${y} V${y + 1.2} M18 ${y + 1.2} Q${18 - w * .55} ${y + 2.8} ${18 - w} ${y + 1.8} M18 ${y + 1.2} Q${18 + w * .55} ${y + 2.8} ${18 + w} ${y + 1.8}`, s, .9);
const ears = (d, y, r, f, inner, ri = r * .55) => pair(s => c(X(s, d), y, r, f) + (inner ? c(X(s, d), y + .4, ri, inner) : ''));
const catEars = (f, inner) => mirror(p('M5.2 16 Q4.4 6.4 7 5.4 Q9.6 5.2 15 10.4 Z', f) + p('M7.2 13.4 Q6.6 8.4 7.7 7.8 Q9 7.8 12 10.8 Z', inner));
const longEars = (d, y, rx, ry, f, inner, rot = 20) => mirror(e(18 - d, y, rx, ry, f, -rot) + (inner ? e(18 - d, y + .5, rx * .55, ry * .7, inner, -rot) : ''));
const spots = (list, f, r = .9) => list.map(([x, y, k = 1]) => c(x, y, r * k, f)).join('');
const whisk = (y = 24, s = '#8a7a6c') => mirror(l(`M11 ${y} L5.6 ${y - .8} M11 ${y + 1.4} L6 ${y + 2}`, s, .5));

// ── なかまごとの下地 ──
const feline = ({ f, muzzle = '#fff', ear, inner = '#F6C9B8', deco = '', eyeR = 1.9, n = '#C2606A', round = true }) =>
  (round ? ears(9.6, 8.8, 4.2, ear || f, inner) : catEars(ear || f, inner)) + e(18, 19.6, 13.4, 12, f) + deco +
  e(14.9, 25.2, 4, 3.3, muzzle) + e(21.1, 25.2, 4, 3.3, muzzle) + e(18, 28, 3, 2, muzzle) + eyes(5.6, 18.6, eyeR) + nose(22.9, 1.9, 1.3, n) + mouth(24.1);
const STRIPES = (s) => l('M18 8.4 V12.4 M14.6 9 Q14.9 11 16 12.2 M21.4 9 Q21.1 11 20 12.2', s, 1.5) + mirror(l('M5 17.6 Q7.6 17.6 9 18.8 M5 21.8 Q7.4 21.4 8.8 22.2 M6.8 26 Q8.6 25 9.8 25.4', s, 1.5));
const ROSETTES = [[12, 11.2], [15.8, 9.6], [20.2, 9.6], [24, 11.2], [18, 12.6], [8.4, 15], [27.6, 15], [7, 19], [29, 19], [7.8, 23], [28.2, 23], [14.4, 13.6], [21.6, 13.6]];
const primate = ({ f, face, ear = face, earD = 13, deco = '', muzzle, n = INK, eyeD = 4, hair = '' }) =>
  ears(earD, 19, 3.6, ear) + e(18, 18.6, 13, 12.6, f) + hair + mirror(e(13.8, 17.8, 5, 5, face)) + e(18, 24, 7.6, 6.4, muzzle || face) + deco +
  eyes(eyeD, 18.2, 1.7) + pair(s => e(X(s, .9), 22.4, .55, .4, n)) + l('M14.6 26 Q18 28.4 21.4 26', n, .9);
/** ひづめのなかま：縦長の顔 */
const hoof = ({ f, muzzle, ear = f, inner = '#F3D9CC', horns = '', deco = '', earY = 13, eyeD = 6.2, eyeY = 17.4, n = INK, wide = 9.4 }) =>
  horns + longEars(12, earY, 2.5, 5, ear, inner, 62) + `<path d="M${18 - wide} 14.6 Q${18 - wide} 6.8 18 6.8 Q${18 + wide} 6.8 ${18 + wide} 14.6 Q${18 + wide} 20 24.4 24.4 Q24.6 31.6 18 31.6 Q11.4 31.6 11.6 24.4 Q${18 - wide} 20 ${18 - wide} 14.6 Z" fill="${f}"/>` + deco +
  e(18, 27, 6.4, 4.8, muzzle) + eyes(eyeD, eyeY, 1.8) + pair(s => e(X(s, 2.3), 25.8, .8, .6, n)) + l('M15.6 28.6 Q18 30 20.4 28.6', n, .8);
const bear = ({ f, muzzle, inner, n = INK, deco = '' }) => ears(9.4, 9, 3.9, f, inner) + e(18, 19.4, 13, 11.8, f) + deco + e(18, 24.6, 6, 4.6, muzzle) + eyes(5.4, 18.4, 1.7) + nose(22.8, 2.3, 1.6, n) + mouth(24.4, 2.3, n);
const rodent = ({ f, muzzle, ear = f, inner, earD = 9.4, earY = 9.4, earR = 3, deco = '', teeth = false, n = INK, eyeD = 6.4, eyeY = 17.6, eyeR = 1.8 }) =>
  ears(earD, earY, earR, ear, inner) + e(18, 19.6, 12.8, 11.8, f) + deco + e(18, 25, 6.6, 4.8, muzzle) + eyes(eyeD, eyeY, eyeR) + nose(22.6, 2, 1.4, n) + mouth(23.8, 2.2, n) + (teeth ? '<rect x="16.5" y="26" width="3" height="3" rx=".6" fill="#fff" stroke="#c9b9a6" stroke-width=".4"/>' : '');
const penguin = ({ f, face = '#fff', bill, deco = '', eyeInk = INK, top = '' }) =>
  top + e(18, 19.4, 12.8, 13, f) + face_(face) + deco + eyes(4.6, 18, 1.7, eyeInk) + p('M14.8 21.4 Q18 19.6 21.2 21.4 Q20 25.4 18 25.8 Q16 25.4 14.8 21.4 Z', bill);
const face_ = (f) => mirror(e(13.6, 20.6, 5.6, 7.4, f)) + e(18, 25.4, 7, 5.4, f);

const ART = {
  // ネコのなかま
  lion: pair(s => '') + Array.from({ length: 14 }, (_, i) => { const a = i / 14 * Math.PI * 2; return c(+(18 + Math.cos(a) * 12).toFixed(1), +(18.6 + Math.sin(a) * 11.6).toFixed(1), 4.4, '#B9692A'); }).join('') +
    ears(8.6, 10.4, 3, '#EDB45E', '#C98336') + e(18, 19.6, 10.8, 10.2, '#EDB45E') + e(15.5, 24.4, 3.4, 2.8, '#FFF1D8') + e(20.5, 24.4, 3.4, 2.8, '#FFF1D8') + eyes(4.6, 18.4, 1.7) + nose(22.4, 1.9, 1.3, '#8A4A3A') + mouth(23.6, 2.3),
  tiger: feline({ f: '#F0943C', muzzle: '#FFF6EA', deco: mirror(e(12.4, 14.2, 2.8, 1.6, '#FFF6EA')) + STRIPES('#3A2418') }),
  'white-tiger': feline({ f: '#F7F5F0', muzzle: '#fff', ear: '#E6E1D8', inner: '#F3C9C4', deco: STRIPES('#5A544E') }).replaceAll(`fill="${INK}"/><circle`, 'fill="#3C7FB5"/><circle'),
  leopard: feline({ f: '#F1BE6A', muzzle: '#FFF6E4', deco: spots(ROSETTES, '#4A2E18', 1) }),
  jaguar: feline({ f: '#E3A03F', muzzle: '#FFF1D8', deco: ROSETTES.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.1" fill="#C67C24" stroke="#3E2412" stroke-width=".8"/>`).join('') }),
  cheetah: feline({ f: '#F3CB82', muzzle: '#FFF8E8', deco: spots(ROSETTES, '#4A2E18', .65) + mirror(l('M14 20.4 Q14.8 23.4 12.6 27', '#3A2418', 1.2)) }),
  manul: pair(s => e(X(s, 11.6), 12, 3.2, 2.7, '#8D8272') + e(X(s, 11.6), 12.4, 1.7, 1.4, '#D9C9B6')) + e(18, 20.4, 15.4, 11.4, '#B5A995') + mirror(l('M4.4 20 Q8 19.6 10 21 M5.4 24 Q8.4 23 10.6 23.8', '#6F6557', 1.1)) + spots([[13.6, 12], [16.4, 11], [19.6, 11], [22.4, 12], [18, 13.2]], '#5F5548', .7) +
    e(15, 25, 3.8, 3, '#F6F0E6') + e(21, 25, 3.8, 3, '#F6F0E6') + pair(s => c(X(s, 5.4), 18.8, 2.2, '#D9B84A') + c(X(s, 5.4), 18.8, 1.1, INK)) + nose(22.8, 1.8, 1.2, '#B56A62') + mouth(24, 2.2),
  wildcat: feline({ f: '#B99466', muzzle: '#FBF1E2', round: true, ear: '#6F563C', inner: '#F6E9D6', deco: mirror(l('M15 7.6 Q14.2 10.8 15.2 13.6', '#FBF1E2', 1.5)) + spots([[8, 17], [7.2, 21], [9.4, 24.6], [28, 17], [28.8, 21], [26.6, 24.6], [18, 9.8]], '#74563A', 1) }),
  // クマ・イヌなど
  'polar-bear': bear({ f: '#F4F1EA', muzzle: '#fff', inner: '#D8D2C6' }),
  koala: ears(12, 11.6, 6, '#9AA3AB', '#E9E3E4', 3.6) + e(18, 20, 11.8, 11.4, '#A9B2BA') + e(18, 28, 5, 2.8, '#E8EAEC') + eyes(6.4, 18.4, 1.7) + e(18, 21.8, 2.9, 4.2, '#3A3436') + l('M15.6 27.8 Q18 29.2 20.4 27.8', '#3A3436', .9),
  wolf: catEars('#7D7A76', '#E6D9CC') + p('M4 20 Q6 9.6 18 9.6 Q30 9.6 32 20 Q28.6 23 27 26.6 Q23.4 32 18 32 Q12.6 32 9 26.6 Q7.4 23 4 20 Z', '#9A958E') + mirror(p('M5.8 20.8 Q10 18.6 14.8 21.6 L18 26 V31.6 Q12.6 31.6 9.4 26.4 Q8 23 5.8 20.8 Z', '#F4EFE7')) + e(18, 25.6, 4.2, 4.6, '#F4EFE7') + pair(s => c(X(s, 5.4), 18.2, 1.8, '#C98A2B') + c(X(s, 5.4), 18.2, 1, INK)) + nose(24, 2.3, 1.6) + mouth(25.4, 2.2),
  binturong: mirror(p('M7 13 L2.6 3.4 L12 8.6 Z', '#2F2B2A')) + ears(9, 10, 3.4, '#3B3634', '#CFC5BC') + e(18, 19.6, 12.6, 11.8, '#45403D') + spots([[11, 13], [15, 11], [21, 11], [25, 13], [18, 13.4], [9, 18], [27, 18]], '#8B837C', .5) + e(18, 24.6, 6, 4.6, '#8E857D') + mirror(c(12.6, 18.4, 2.1, '#C9893A')) + eyes(5.4, 18.4, 1.4) + nose(22.8, 2.3, 1.5, '#8A5A52') + mouth(24.2, 2.2) + whisk(24, '#E9E3DC'),
  meerkat: mirror(e(6.4, 17.4, 2.2, 2.8, '#4A382C')) + e(18, 18.6, 11.4, 12, '#D9B48A') + e(18, 25, 5.4, 5.8, '#F6E7D2') + mirror(e(12.8, 17.6, 3.5, 2.9, '#4A3226', -25)) + pair(s => c(X(s, 4.8), 17.6, 1.7, '#1B100A') + c(X(s, 4.8) + .5, 17, .6, '#fff')) + nose(23.4, 2, 1.5) + mouth(24.8, 2.1),
  // 水べ
  otter: ears(11, 12.6, 2.6, '#6B4A35', '#9A735A') + e(18, 19.4, 13, 11.4, '#8A6247') + e(18, 26, 9, 5.2, '#F0E0CB') + eyes(6, 17.6, 1.8) + nose(21.4, 2.8, 1.8) + mouth(23, 2.6) + whisk(23.6, '#5d4636'),
  sealion: mirror(e(6.6, 20.4, 1.2, 2.6, '#5E4636', 20)) + e(18, 18.6, 11.6, 12.2, '#8C6B52') + e(14.8, 24.4, 4.2, 3.4, '#B08E72') + e(21.2, 24.4, 4.2, 3.4, '#B08E72') + eyes(5.4, 16.8, 2.4) + nose(21.8, 2.2, 1.5) + mouth(23.2, 2.4) + whisk(24, '#F2E6D8'),
  dolphin: p('M18 3 Q22.4 5.6 21.6 10 L14.4 10 Q13.6 5.6 18 3 Z', '#5E88A8') + e(18, 18.4, 12.6, 11.4, '#7FA9C7') + e(18, 25.6, 8.4, 6.4, '#DCE9F1') + e(18, 24, 5.2, 4, '#94B9D2') + eyes(8, 18.4, 1.6) + l('M12.4 24.6 Q18 29.4 23.6 24.6', '#3E627D', 1) + e(18, 11.6, 1.2, .6, '#4C7593'),
  // 鳥
  penguin: penguin({ f: '#3A3F4A', bill: '#3A2E2A', deco: l('M7.6 24 Q10 12.6 18 12.6 Q26 12.6 28.4 24', '#fff', 1.6) }),
  'king-penguin': penguin({ f: '#33363F', face: '#33363F', bill: '#E9853A', deco: mirror(p('M6.6 17.6 Q10.4 17.4 10.8 21.6 Q10.8 26 14.4 28.6 L11 31.2 Q5.6 25.4 6.6 17.6 Z', '#F6A92E')) }).replaceAll(`r="1.7" fill="${INK}"`, 'r="1.8" fill="#8A4B22"'),
  'little-penguin': penguin({ f: '#5B83B4', bill: '#2F3A48' }),
  'rockhopper-penguin': mirror(l('M13 12.6 Q8 11.4 4.4 6.4 M12.4 13.6 Q7 13.8 2.8 11 M12 14.6 Q7 16.2 3.4 15.4', '#F2C53D', 1.4)) + penguin({ f: '#2F333C', face: '#2F333C', bill: '#D9622B', deco: mirror(l('M15.6 13.4 Q12.6 12.4 9.6 14', '#F2C53D', 1.6)) }).replaceAll(`r="1.7" fill="${INK}"`, 'r="1.8" fill="#C8382E"') + e(18, 30.6, 6, 2, '#fff'),
  flamingo: e(18, 14.6, 9.4, 9, '#F59AA8') + l('M18 22 Q18 29 18 34', '#F59AA8', 6.4) + eyes(5, 13.2, 1.5) + p('M14 15.4 Q18 13.4 22 15.4 Q22 20.4 18 25 Q14 20.4 14 15.4 Z', '#FBE3DC') + p('M15.3 20 Q18 19 20.7 20 Q20 22.6 18 25 Q16 22.6 15.3 20 Z', '#3A2A2A'),
  crane: l('M18 22 V35', '#2E2E32', 7) + e(18, 15, 9, 9, '#FBFAF6') + mirror(e(11, 18, 3.4, 5, '#2E2E32', 10)) + e(18, 7.8, 5, 2.4, '#CF3A32') + eyes(4.4, 14.2, 1.5) + p('M16.2 16.6 Q18 15.6 19.8 16.6 L18 27 Z', '#8D8A5E'),
  // サルのなかま
  macaque: primate({ f: '#A99A85', face: '#F0AE9C' }),
  chimpanzee: primate({ f: '#2F2A29', face: '#C99C7C', ear: '#C99C7C', earD: 13.6 }),
  gorilla: ears(12, 19.4, 2, '#4A4442') + p('M18 3.4 Q31.4 5.6 31 20 Q30.6 32 18 32 Q5.4 32 5 20 Q4.6 5.6 18 3.4 Z', '#38343A') + mirror(e(13.8, 18.4, 5, 4.4, '#5D565A')) + e(18, 25, 7.8, 5.4, '#5D565A') + mirror(l('M9.6 15.4 Q13.4 13.6 17.4 15.8', '#29252A', 1.6)) + eyes(4.2, 18.4, 1.6, '#1A1010') + mirror(e(16.2, 22.8, 1.5, 1.1, '#29252A')) + l('M14 27 Q18 28.8 22 27', '#29252A', 1),
  orangutan: mirror(l('M9 9 Q4 12 4.4 20 M13 6.6 Q7 6.4 4.4 12', '#C4561C', 2.6)) + primate({ f: '#D66A28', face: '#E2B08F', ear: '#D9A27F', earD: 12.4, hair: l('M13 6.4 Q15 3 16.4 6 M18 6 Q18.6 2.4 20.4 5.6 M22 6.2 Q24 3.6 24.4 7', '#D66A28', 1.8) }),
  gibbon: e(18, 18.4, 13.4, 13, '#EADFC8') + e(18, 19.4, 9.6, 9.6, '#fff') + e(18, 19.6, 7.8, 7.8, '#3C3533') + mirror(c(14.6, 18, 2, '#8A7565')) + eyes(3.4, 18, 1.4) + mirror(e(17, 21.4, .6, .45, '#9b8778')) + l('M15.4 24 Q18 25.8 20.6 24', '#B79C8A', .9),
  'spider-monkey': primate({ f: '#4B352A', face: '#D9A98C', ear: '#4B352A', earD: 12.2, hair: p('M12 9 Q18 2.6 24 9 Q18 12.6 12 9 Z', '#33241C') }),
  'proboscis-monkey': ears(12.6, 19, 2.8, '#E5A98A') + e(18, 18.6, 12.8, 12.6, '#E9CBA4') + p('M6 16 Q7 5.6 18 5.6 Q29 5.6 30 16 Q24 10.8 18 13.4 Q12 10.8 6 16 Z', '#A9592B') + e(18, 20, 9, 9, '#EDB597') + eyes(4.8, 17.4, 1.6) + p('M15.8 18.4 Q18 16.8 20.2 18.4 L21.4 24.4 Q18 28 14.6 24.4 Z', '#DD9277') + l('M14.6 27.4 Q18 29 21.4 27.4', '#7A4634', .9),
  mandrill: ears(12.8, 18, 2.8, '#E0A994') + e(18, 18.6, 13, 12.8, '#7B6A45') + p('M9 27 Q18 36 27 27 L25 22 H11 Z', '#E9A93C') + mirror(e(13.4, 16.6, 4.4, 3, '#5D4C34')) + mirror(e(14.2, 22.6, 2.9, 5, '#6F9FD0', 8)) + p('M16.3 15.4 Q18 14.6 19.7 15.4 L20.6 25 Q18 27.6 15.4 25 Z', '#D8402F') + mirror(l('M13 19.4 Q12.4 22.6 13.4 25.6', '#44709F', .8)) + eyes(4.6, 16.4, 1.6) + l('M14.6 28.6 Q18 30 21.4 28.6', '#5a3a1c', .9),
  douc: e(18, 18.4, 12.4, 12.4, '#8A8D92') + p('M7 14 Q9 5.6 18 5.6 Q27 5.6 29 14 Q24 10 18 10 Q12 10 7 14 Z', '#4F5257') + p('M5.4 19 Q8 32.4 18 33.4 Q28 32.4 30.6 19 Q27 26 18 26 Q9 26 5.4 19 Z', '#fff') + e(18, 18.8, 8.4, 8.4, '#F0B27E') + eyes(4, 17.6, 1.8) + pair(s => e(X(s, .9), 21.4, .55, .4, INK)) + e(18, 24, 3.6, 1.7, '#FBE9D8') + l('M15.8 24 Q18 25.4 20.2 24', INK, .8),
  'ring-tailed-lemur': mirror(p('M5.4 14.6 Q4.4 5 7.4 5 Q12 6.6 14 10.6 Z', '#F4F2EE')) + e(18, 18.8, 12, 11.8, '#B9B6B2') + p('M9 11.4 Q18 3.8 27 11.4 Q22.6 9.8 18 12.6 Q13.4 9.8 9 11.4 Z', '#5D5B5B') + e(18, 20.4, 9.8, 9, '#fff') + mirror(e(13, 18, 3.4, 3, '#2F2C2D', -20)) + pair(s => c(X(s, 4.8), 18, 1.9, '#E58A22') + c(X(s, 4.8), 18, .95, INK)) + e(18, 25, 3.8, 3.6, '#3B3738') + nose(23.4, 1.7, 1.1, '#151212'),
  'slow-loris': ears(9.8, 11, 2.8, '#A9835C', '#E7CDB2') + e(18, 19.4, 13, 11.6, '#D3B48E') + p('M16.6 8 H19.4 L20 14 Q18 15 16 14 Z', '#7B5A3E') + mirror(e(12, 18.4, 4.8, 5, '#7B5A3E', 15)) + mirror(l('M12.6 13.8 Q14 10 16.8 8.6', '#7B5A3E', 1.8)) + p('M17 12.6 H19 L20.8 25 H15.2 Z', '#FBF1E4') + e(18, 25.4, 4.4, 3.6, '#FBF1E4') + pair(s => c(X(s, 5.8), 18.6, 3.1, '#C8792A') + c(X(s, 5.8), 18.6, 1.9, '#1D120C') + c(X(s, 5.8) + .8, 17.7, .7, '#fff')) + nose(23.8, 1.5, 1.1, '#8A5648') + mouth(24.8, 1.7),
  // ひづめのなかま
  giraffe: pair(s => l(`M${X(s, 3.6)} 8 V3.6`, '#D9A24A', 2) + c(X(s, 3.6), 3, 1.7, '#5A3A22')) + hoof({ f: '#F2C572', muzzle: '#FBE8C4', horns: '', earY: 11.6, deco: spots([[13.4, 11, 1.6], [22.6, 11, 1.6], [18, 13.6, 1.5], [11.4, 21, 1.1], [24.6, 21, 1.1], [18, 9, .9]], '#B4702E', 1.1) }),
  okapi: pair(s => l(`M${X(s, 3)} 8 V5`, '#4A2A20', 2)) + hoof({ f: '#6B3A2B', muzzle: '#3A2723', ear: '#4A2A20', inner: '#E9D8CC', deco: mirror(e(12.8, 21, 2.7, 4, '#EFE4DA', 14)), n: '#C9B3A6' }),
  elephant: mirror(e(7, 17, 6.6, 8.8, '#8D9BA8', 10) + e(7.4, 17.6, 4.2, 6.2, '#D8B9B9', 10)) + e(18, 16.6, 9.6, 9.8, '#A3B0BC') + l('M18 20 Q18 28 18.6 30 Q19.6 32.8 22.6 31.4', '#A3B0BC', 5) + l('M16 24.4 H20 M16.2 27.2 H20.2', '#8291A0', .7) + eyes(5.2, 16.4, 1.6),
  hippo: ears(8.8, 8.8, 2.4, '#5C5560', '#C79AA0') + e(18, 15.8, 10.4, 9, '#746C79') + e(18, 24.4, 12.4, 8, '#8A808D') + eyes(6, 14.4, 1.6) + mirror(e(14, 21.4, 1.4, 1, '#4A434F')) + l('M9.4 26.4 Q18 31.4 26.6 26.4', '#4A434F', 1) + mirror(c(9.6, 23.8, 1.4, '#D59AA5')),
  rhino: ears(8.6, 8.4, 2.8, '#7E8A8E', '#D9BDB9') + e(18, 15.6, 9.8, 9, '#98A4A7') + e(18, 24.4, 9.4, 7.8, '#A9B4B6') + p('M15.4 21.4 Q18 6.4 20.6 21.4 Z', '#EFE8D8') + eyes(6.8, 17, 1.5) + mirror(e(13.8, 25.4, 1.1, .8, '#5E6A6D')) + l('M13.4 29 Q18 30.8 22.6 29', '#5E6A6D', .9),
  tapir: ears(9, 9, 3.2, '#2F2D31', '#EDE8E4') + e(18, 18, 11, 11.4, '#3E3B40') + p('M13.8 18 Q18 15.6 22.2 18 L21.4 31 Q18 34 14.6 31 Z', '#55515A') + eyes(6.6, 16.8, 1.6, '#100c0c') + mirror(e(16.6, 30.2, .7, .9, '#1d1a1d')) + l('M15.8 24 H20.2 M15.6 26.6 H20.4', '#3E3B40', .7),
  'baird-tapir': ears(9, 9, 3.2, '#5B4334', '#F3EBE2') + e(18, 18, 11, 11.4, '#80604A') + spots([[10.4, 13], [13.6, 10.6], [22.4, 10.6], [25.6, 13], [8.8, 18], [27.2, 18], [10, 23], [26, 23]], '#EBD9C3', .7) + p('M13.8 18 Q18 15.6 22.2 18 L21.4 31 Q18 34 14.6 31 Z', '#997660') + eyes(6.6, 16.8, 1.6) + mirror(e(16.6, 30.2, .7, .9, '#3a2820')) + l('M15.8 24 H20.2 M15.6 26.6 H20.4', '#80604A', .7),
  deer: hoof({ f: '#C98A52', muzzle: '#F7E8D6', deco: spots([[14.4, 10.4], [18, 9.4], [21.6, 10.4], [16.2, 12.6], [19.8, 12.6]], '#FBEEDD', .75) }),
  pudu: longEars(9.8, 9.4, 4, 5, '#8F5A34', '#EBCDB4', 36) + e(18, 19, 11.4, 11, '#A96B3E') + e(18, 25.4, 6, 5, '#E9CDB1') + eyes(6, 18.6, 2.3) + nose(23.2, 2.4, 1.7) + mouth(24.8, 1.9) + spots([[15, 11], [18, 10], [21, 11]], '#C98A58', .8),
  eland: mirror(l('M14 8 Q12.4 4.6 11 1.8', '#6B5443', 2.2)) + hoof({ f: '#D2A173', muzzle: '#F1DFCB', deco: mirror(l('M12.4 14.6 L16.4 13.4', '#fff', 1)) + p('M15.8 7.4 Q18 6 20.2 7.4 L18 14 Z', '#7D4C2C') }),
  bharal: mirror(p('M15 9.4 Q8 9 3.4 3.4 Q3 9.6 8.4 13 Q12.4 14 15 13 Z', '#6E655C')) + hoof({ f: '#A7A29A', muzzle: '#F2EEE8', deco: p('M15.4 13 H20.6 L20 24 H16 Z', '#5E5A57'), earY: 15.6 }),
  bighorn: mirror(p('M15.4 8 Q6 4.4 2.8 12.4 Q1 20.4 7.4 22.4 Q10.6 21.4 8.4 19.2 Q5.4 17 7.6 13.6 Q10.4 11 15 13.4 Z', '#C7A06C') + l('M10.4 7.6 L10.6 11 M6 8.8 L8 12.4 M3 14 L6.6 15.6 M3.6 19 L6.8 18', '#97733F', .7)) + hoof({ f: '#A67F5B', muzzle: '#F3E8DA', earY: 16.4, wide: 8.6, eyeD: 5.6 }),
  takin: mirror(p('M16 9.6 Q9 11 4.4 6.6 Q5 12.6 11 14 Q14.4 14.2 16 13 Z', '#4E4238')) + hoof({ f: '#EBC673', muzzle: '#8B6E4C', earY: 16, inner: '#C99A58', deco: p('M14.6 13.6 Q18 12.6 21.4 13.6 L22.4 24 H13.6 Z', '#DDB05A') , n: '#2B1A12' }),
  // そのほか
  kangaroo: longEars(7.4, 7.4, 3, 6.4, '#B98763', '#F2D9CB', 16) + e(18, 19.4, 9.8, 10.8, '#C99671') + e(18, 25.6, 5.8, 5.6, '#F5E6D8') + eyes(5.4, 17.6, 1.8) + nose(22.8, 2.4, 1.6) + mouth(24.2, 2),
  'grey-kangaroo': longEars(7.4, 7.4, 3, 6.4, '#8B837A', '#EBDCD0', 16) + e(18, 19.4, 9.8, 10.8, '#A1988E') + e(18, 25.6, 5.8, 5.6, '#EEE8E0') + eyes(5.4, 17.6, 1.8) + nose(22.8, 2.4, 1.6) + mouth(24.2, 2),
  'rock-hyrax': rodent({ f: '#A98A6A', muzzle: '#D9C3A8', ear: '#8C6F53', inner: '#D8B79C', earD: 10.4, earY: 11.6, earR: 2.7, deco: mirror(l('M10 14.4 Q12.6 13 14.6 14.4', '#E9D8C0', 1.2)) }),
  capybara: ears(9.4, 9.6, 2.3, '#7C5636', '#A67B57') + p('M7.6 15 Q8 7.6 18 7.6 Q28 7.6 28.4 15 L28.6 25 Q28 32 18 32 Q8 32 7.4 25 Z', '#A97B50') + p('M10.4 22.6 Q18 18.6 25.6 22.6 V26 Q25 31 18 31 Q11 31 10.4 26 Z', '#8A6240') + eyes(7, 15.6, 1.5) + mirror(e(15.4, 23, 1.1, .8, '#3A2618')) + l('M18 25.4 V27 M14.8 28 Q18 26.4 21.2 28', '#3A2618', .9),
  beaver: rodent({ f: '#8A5A36', muzzle: '#C49A72', ear: '#6E4527', earD: 10.6, earY: 10.8, earR: 2.7, teeth: true }),
  'prairie-dog': rodent({ f: '#D0A370', muzzle: '#F3E2C8', ear: '#B08450', earD: 9.6, earY: 9.8, earR: 2.2, eyeR: 2 }),
  momonga: ears(8.6, 9, 3, '#B9B2A8', '#EED9D0') + e(18, 19.6, 13, 11.6, '#CFC8BD') + mirror(e(11.4, 23, 5, 5.4, '#fff')) + e(18, 26, 7, 4.8, '#fff') + pair(s => c(X(s, 6.2), 18, 3.3, '#1D1412') + c(X(s, 6.2) + 1, 17, 1, '#fff')) + nose(22.4, 1.3, 1, '#C98C86') + mouth(23.2, 1.6),
  tamandua: ears(9.4, 9.6, 3.4, '#E6D2AC', '#F6E9D0') + e(18, 16.4, 10.4, 9.6, '#EDDDBB') + p('M12.6 18 Q18 14.4 23.4 18 L20.6 32 Q18 34 15.4 32 Z', '#E2CC9F') + mirror(e(12.4, 16.8, 3, 1.9, '#5B4432', -30)) + eyes(5.4, 16.8, 1.3) + e(18, 32, 2, 1.2, INK),
  'giant-anteater': ears(8.8, 8.4, 2.4, '#4D443F', '#8A7D73') + e(18, 14.6, 9.2, 8.8, '#6C615A') + p('M11.8 16 Q18 12 24.2 16 L20.8 32.4 Q18 34.6 15.2 32.4 Z', '#8D8177') + mirror(p('M9 17 L14.6 22 L15.6 31 Q9.6 27 8.6 20 Z', '#E9E3DA')) + eyes(5.8, 15.4, 1.3) + e(18, 32.6, 2.1, 1.2, INK),
  sloth: e(18, 18.8, 13.4, 12.4, '#A08A6E') + e(18, 20, 10.4, 9.2, '#EBDDC4') + mirror(e(12, 19.2, 4, 2.3, '#6F573F', -24)) + eyes(5, 18.8, 1.4) + nose(22.4, 2.6, 1.7, '#4A372B') + l('M13.2 25 Q18 28.6 22.8 25', '#4A372B', 1),
  armadillo: longEars(6.6, 8.4, 2.8, 5, '#B78E72', '#E9C4B2', 14) + p('M8 18 Q8.6 9.4 18 9.4 Q27.4 9.4 28 18 Q26 26 20.4 32 Q18 33.8 15.6 32 Q10 26 8 18 Z', '#D8B598') + p('M9.6 15 Q12 8.6 18 8.6 Q24 8.6 26.4 15 Q22 19.6 18 19.6 Q14 19.6 9.6 15 Z', '#A67D5F') + l('M12.6 12.4 L18 18.6 L23.4 12.4 M15.4 9.6 L20.8 15.6 M20.6 9.6 L15.2 15.6', '#C9A184', .7) + eyes(6, 20.4, 1.5) + e(18, 31.4, 1.9, 1.2, '#6A4A3A') + l('M16 28 Q18 29.2 20 28', '#6A4A3A', .8),
};

fs.mkdirSync(OUT, { recursive: true });
for (const [name, inner] of Object.entries(ART)) {
  fs.writeFileSync(path.join(OUT, `${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36">${inner}</svg>\n`, 'utf-8');
}
console.log(`🎨 種類別イラスト ${Object.keys(ART).length} 点を書き出しました`);
