# どうベビ (babyanimals) — Claude 作業メモ

## ブランチ・プッシュ規則
- 作業ブランチ: `claude/redesign-zoo-theme-chzhf`
- **プッシュ先は常に `main`** (`git push -u origin main`)

## プロジェクト構成
- ホスティング: Cloudflare Pages (`web/` ディレクトリをルートに配信)
- SSG: `scripts/ssg.js` (Node.js、フレームワークなし)
  - Supabase からデータ取得 → 静的 HTML 生成
  - **出力先は環境変数 `SSG_WRITE_PROD` で決まる**
    - `SSG_WRITE_PROD=1` のときだけ本番の `web/` へ書き込む（GitHub Actions が設定）
    - 未設定（ローカル・サンドボックス）では `web-local/` に出力され、**本番には一切触れない**
    - `--mock` も `web-local/` に出るため、本番ファイルを壊す心配はない
    - 起動時に `📁 出力先: ...` の1行が出るので、どちらのモードか必ず確認できる
  - GitHub Actions (`.github/workflows/ssg-rebuild.yml`) が毎日 JST 06:00 に実行
    - 「出力先の検証」ステップがあり、`web-local/` に出ていたらビルドを赤く落とす
      （env が効かないまま「No changes to commit」で静かにライブが凍るのを防ぐため）
- DB: Supabase (URL / ANON KEY は ssg.js 内にハードコード済み)

## SSG マーカーパターン
HTML に `<!--SSG:セクション名:start-->内容<!--SSG:セクション名:end-->` を埋め込み、
`ssg.js` の `patchSection(html, name, content)` で冪等に差し替える。
現在マーカーが入っているセクション:
- `index.html`: `recent` (新着赤ちゃん)、`news` (ニュースプレビュー)
- `calendar/index.html`: `cal-title`、`cal-grid`、`cal-month-label`、`cal-list`
- `_redirects`: `UUID-redirects` (UUID→slug の 301 リダイレクト 51 件)

## URL 設計
- 個別ページ URL: `/babies/{slug}/` (日本語スラッグ、例: `タオ-アジアゾウ-円山動物園`)
- UUID ページ: 301 リダイレクトスタブとして残存 (`_redirects` で管理)
- スラッグマップ: `web/assets/data/baby-slugs.json`

## 主要ファイル
| ファイル | 役割 |
|---|---|
| `scripts/ssg.js` | SSG 本体。slug 生成・HTML パッチ・リダイレクト更新 |
| `scripts/page-guides.js` | 検索表示の多いページ（ホワイトタイガー・コビトカバ・東山）の手書きの題名・会える時間。事実は公式発表で確認し、`checked` を更新する |
| `data/weekly-news.json` | 週1回の「今週の赤ちゃんニュース」（`/weekly/` とトップ）の正本。日次調査が書き足し、金曜の朝に新しい号が出る（書き方は `docs/research/GUIDE.md`） |
| `web/assets/js/app.js` | トップページ JS |
| `web/assets/js/babies.js` | 赤ちゃん一覧・詳細ページ JS |
| `web/assets/js/news.js` | ニュース一覧 JS |
| `web/assets/css/style.css` | 全ページ共通スタイル |
| `web/_redirects` | Cloudflare Pages リダイレクト設定 |

## デザイン（2027-01-02〜、よさんの Figma を適用）
- 色・書体・部品は `web/assets/css/style.css` の末尾「2027-01-02 新デザイン」。それより上の古い指定は直さず、ここに書く。色は変数（`--ink` `--panel` `--line` `--rust` など）を使う
- 見出しは Zen Maru Gothic 700、本文は Noto Sans JP。飾りの絵文字は使わない（種類のイラストか線のアイコン）
- トップの「赤ちゃんランキング」は Worker の閲覧集計（`worker/src/rank.ts`、直近28日間）から作る。2週間分・100回に満たない間は `data/baby-ranking.json`（GA4 の表示回数）で代用

## 直近の作業履歴
- `ed3bcf4`: 詳細ページの画像高さを `aspect-ratio:1/1` に修正
- `36ceb83`: news.js — NEWバッジをカテゴリバッジ（誕生/お知らせ等）に変更
- `9615dba`: SEO 改修 ①UUID 301リダイレクト ②トップSSG化 ③カレンダーSSG化

## 自作イラストと共有画像
- 種類別イラスト: `web/assets/img/species/*.svg`。描くのは `scripts/species-art.mjs`、種名との対応は `web/assets/js/baby-tile.js` の `ART`
- 共有画像（OG）: `web/assets/og/{ハッシュ}.png`。`node scripts/og-cards.mjs` で足りない分だけ作ってコミットする（本番の自動ジョブでは作らない）。無い間は種類ごと → 共通 `og.png` の順に自動で代用
- 手元の表示確認は `SSG_SKIP_NEWS=1 node scripts/ssg.js` が速い（`web-local/` に出力）

## 来園レポート（会いに行ったよレポート・ユーザー投稿）
- 流れ: 赤ちゃんページ下部（`web/assets/js/visits.js`）→ Worker（`worker/src/visits.ts`）→ Supabase の `visit_reports` 表と非公開の `visit-photos`（`sql/2026-12-28_来園レポート_テーブル作成.sql`）
- 管理ページ: `/admin/visits/`。合言葉は Cloudflare の Secret `VISITS_ADMIN_TOKEN`（値はどこにも書かない）。未登録の間は投稿を受け付けない
- `worker/wrangler.toml`: 承認制は `VISITS_REQUIRE_APPROVAL = "1"`、緊急停止は `VISITS_ENABLED = "0"`（main へ入れると Worker に自動反映）
- 静的HTMLには24時間以上たった公開中の文章だけが入る（写真は入れない）
