// 来園レポートの入力チェック（通信をしない部分。test/visits_check.test.ts で確認する）

export function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const URL_RE = /https?:|www\.|[a-z0-9-]+\.(?:com|net|org|jp|info|biz|xyz|top|site|shop|online|club|io|me|ly|gl|cc|tv|ru|cn)(?![a-z])/i;
const CONTACT_RE = /[^\s@]+@[^\s@]+|@[a-z0-9_.]{2,}|(?:line|ライン|カカオ|インスタ|telegram|テレグラム)\s*(?:id|アイディー|:)|(?<!\d)0\d{1,3}[-ー−(\s]?\d{2,4}[-ー−)\s]?\d{3,4}(?!\d)/i;
// 罵倒・性的・勧誘の言葉だけ。動物の話で普通に使う言葉（死ぬ・うんち・交尾など）は入れない
const NG_RE = /死ね(?!ない)|殺す|殺してやる|ぶっ殺|くたばれ|きちがい|キチガイ|セックス|ちんこ|チンコ|ちんぽ|まんこ|マンコ|エロ動画|出会い系|セフレ|パパ活|援交|副業で|稼げる|fuck|shit|porn|casino|カジノ|バイアグラ/i;

export function checkText(raw: string, label: string, min: number, max: number, multiline: boolean): { value: string; error?: string } {
  let s = raw.replace(/\r\n?/g, '\n')
    // 制御文字と、表示の向きを変える・見えない文字を除く（絵文字をつなぐ U+200D は残す）
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '');
  s = multiline ? s.replace(/\n{3,}/g, '\n\n') : s.replace(/\n/g, ' ');
  s = s.trim();
  const n = [...s].length;
  if (n < min) return { value: s, error: `${label}は${min}文字以上で書いてください。` };
  if (n > max) return { value: s, error: `${label}は${max}文字までです。` };
  const flat = s.normalize('NFKC');
  if (URL_RE.test(flat)) return { value: s, error: `${label}にURLは書けません。` };
  if (CONTACT_RE.test(flat)) return { value: s, error: `${label}に連絡先は書けません。` };
  if (NG_RE.test(flat)) return { value: s, error: `${label}に使えない言葉が含まれています。` };
  return { value: s };
}

/**
 * JPEG から位置情報などの付加情報（APPn・コメント）と、画像の後ろに付いたデータを取り除く。
 * 画素には触れない。JPEG として読めないもの・大きすぎるものは null。
 */
export function stripJpegMetadata(src: Uint8Array): Uint8Array | null {
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return null;
  const out = new Uint8Array(src.length);
  out[0] = 0xff; out[1] = 0xd8;
  let at = 2, i = 2, sawSize = false, sawScan = false;
  const keep = (from: number, to: number) => { out.set(src.subarray(from, to), at); at += to - from; };

  while (i + 1 < src.length) {
    if (src[i] !== 0xff) return null;
    const m = src[i + 1];
    if (m === 0xff) { i++; continue; }                       // 詰め物
    if (m === 0xd9) {                                         // 終わり。後ろは捨てる
      if (!sawSize || !sawScan) return null;
      out[at++] = 0xff; out[at++] = 0xd9;
      return out.slice(0, at);
    }
    if (m <= 0x01 || (m >= 0xd0 && m <= 0xd8)) return null;
    if (i + 3 >= src.length) return null;
    const len = (src[i + 2] << 8) | src[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > src.length) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (len < 8) return null;
      const h = (src[i + 5] << 8) | src[i + 6], w = (src[i + 7] << 8) | src[i + 8];
      if (!w || !h || w > 4096 || h > 4096) return null;
      sawSize = true;
    }
    // APP14 は色の変換方法の指定で、消すと色が変わることがあるため残す
    const drop = (m >= 0xe0 && m <= 0xef && m !== 0xee) || m === 0xfe;
    if (!drop) keep(i, end);
    i = end;
    if (m === 0xda) {                                         // 画素データ。次の区切りまでそのまま写す
      sawScan = true;
      let j = i;
      for (;;) {
        j = src.indexOf(0xff, j);
        if (j < 0 || j + 1 >= src.length) return null;
        const n = src[j + 1];
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { j += 2; continue; }
        if (n === 0xff) { j++; continue; }
        break;
      }
      keep(i, j);
      i = j;
    }
  }
  return null;
}
