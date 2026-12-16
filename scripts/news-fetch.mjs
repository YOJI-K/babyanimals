// GoogleNews RSS を GitHub Actions から取得し、Worker（/run?job=news_ingest）へ渡す。
// 2026-12-16: Cloudflare Worker から取ると毎回6〜7割が HTTP 503/429 で弾かれていたため移管。
//   取得だけをここで行い、解析・DB保存は従来どおり Worker の runNewsJob が担当する。
//
// 必要な環境変数（GitHub リポジトリの Secrets）:
//   WORKER_URL  例: https://babyanimals-worker.xxxx.workers.dev
//   RUN_TOKEN   Worker の RUN_TOKEN と同じ値

const WORKER_URL = (process.env.WORKER_URL || '').replace(/\/+$/, '');
const RUN_TOKEN = process.env.RUN_TOKEN || '';
const LIMIT = Number(process.env.NEWS_LIMIT || '20');   // 1回に取るソース数（103本を約5時間で一巡）
const GAP_MS = Number(process.env.NEWS_GAP_MS || '3000'); // Google へのアクセス間隔
const POST_CHUNK = 5;

if (!WORKER_URL || !RUN_TOKEN) {
  console.error('::error::WORKER_URL / RUN_TOKEN が未設定です（リポジトリの Secrets に登録してください）');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const runUrl = (job, extra = '') =>
  `${WORKER_URL}/run?job=${job}&token=${encodeURIComponent(RUN_TOKEN)}${extra}`;

const tRes = await fetch(runUrl('news_targets', `&limit=${LIMIT}`));
if (!tRes.ok) {
  console.error(`::error::news_targets 取得失敗 HTTP ${tRes.status}`);
  process.exit(1);
}
const { sources = [] } = await tRes.json();
console.log(`対象ソース: ${sources.length} 本`);

const items = [];
const statusCount = {};
for (let i = 0; i < sources.length; i++) {
  const s = sources[i];
  if (i > 0) await sleep(GAP_MS);
  try {
    const res = await fetch(s.url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; zoobabies-news/1.0; +https://zoobabies.jp/)',
        'Accept': 'application/rss+xml, application/xml;q=0.9, */*;q=0.8',
        'Accept-Language': 'ja,en;q=0.5',
      },
    });
    statusCount[res.status] = (statusCount[res.status] || 0) + 1;
    if (!res.ok) {
      items.push({ id: s.id, error: `HTTP ${res.status}` });
      continue;
    }
    items.push({ id: s.id, xml: await res.text() });
  } catch (e) {
    statusCount.error = (statusCount.error || 0) + 1;
    items.push({ id: s.id, error: String(e).slice(0, 80) });
  }
}

const okCount = items.filter((x) => x.xml).length;
console.log(`取得結果: 成功 ${okCount} / ${items.length}　ステータス内訳: ${JSON.stringify(statusCount)}`);

let postFailed = 0;
for (let i = 0; i < items.length; i += POST_CHUNK) {
  const part = items.slice(i, i + POST_CHUNK);
  const res = await fetch(runUrl('news_ingest'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items: part }),
  });
  const text = await res.text();
  if (!res.ok) postFailed++;
  console.log(`ingest ${i / POST_CHUNK + 1}: HTTP ${res.status} ${text.slice(0, 200)}`);
}

// Google 側でも半分以上弾かれたら赤く落として気づけるようにする
if (postFailed > 0 || (items.length > 0 && okCount * 2 < items.length)) {
  console.error('::error::取得または保存の失敗が多すぎます（上のログを確認）');
  process.exit(1);
}
