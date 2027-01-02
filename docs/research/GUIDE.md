# 日次調査 手順書（PROP-20261218-01）

予約タスク（Claude）が **毎日1回（17:41 JST）** 実行する「赤ちゃん情報の調査と登録」の正本。
2026-12-18 から、赤ちゃんの登録・名前・公開日・移動・死亡の反映は、自動処理ではなくこの調査で行う。

- 記事集め（公式サイト巡回・YouTube・RSS・Google News）は Worker と GitHub Actions が続ける。ここで読む素材になる。
- 本番DBへの書き込みは **登録ファイルを置くだけ**。反映は GitHub Actions（apply-registrations.yml）が行い、
  そのあとサイトの再生成まで自動で走る。Claude は書き込み用の鍵に触れない。

## 0. 大原則
1. **公式発表がない情報は登録しない。** 公式＝園・自治体・運営会社のサイト、園の公式X/YouTube/Instagram。
   テレビ局・新聞・ファンのブログや動画は「手がかり」にはするが、登録の根拠（evidence_url）にはしない。
2. **一度「誤り」と判断した話題は二度と拾わない。** `data/research/rejections.jsonl` に必ず記録し、毎回まずこれを読む。
3. **迷ったら登録しない。** 報告に「保留」として書き、オーナー判断に回す。
4. 写真は **園の公式投稿の埋め込み（X/YouTube/Instagram のURL）だけ**。第三者の画像・動物園サイトの画像の直リンクは使わない。
   - YouTube の動画を登録したら、表紙（`https://i.ytimg.com/vi/{動画ID}/hq720.jpg`）を見て、動物がはっきり写っていれば `web/assets/js/baby-tile.js` の `YT_COVERS` に足す。足した子だけ、一覧のカードがイラストから表紙に替わる。
5. Xは閲覧しない（2026-12-17 に運営アカウントが凍結。原因は連続閲覧と推定）。公式X投稿のURLは、園サイトや検索結果に載っているものだけ使う。

## 1. 手順
1. `git pull` してから `cat data/research/rejections.jsonl` を読む。
2. 素材を集める：`MAX_GROUPS=80 node scripts/extract/next-batch.mjs > /tmp/batch.json`
   - 前回の続きからの記事（話題ごとにまとめ済み）、DBの赤ちゃん一覧（2024年以降生まれ＋誕生日なし）、動物園一覧（id付き）が出る。
3. 見回り（記事集めが拾えない所を自分で見る）：
   - 東京都の報道発表（上野・多摩・井の頭・葛西）：WebSearch「site:metro.tokyo.lg.jp 動物公園 生まれました」「…命名」など、直近2週間分。
     ※ 2026-12-18 時点で、多摩のオオカミ3頭・ゴールデンターキン・チンパンジー「ハヤテ」が丸ごと未登録だった。ここは自動では拾えていない。
   - WebSearch「動物園 赤ちゃん 誕生」「動物園 赤ちゃん 名前 決定」「動物園 赤ちゃん 公開」を、直近1週間に絞る気持ちで1回ずつ。
   - 手順2の batch で「命名投票中」「公開予定」になっている子（naming_deadline・public_date が近いもの）の結果発表。
4. 話題ごとに判断する（`docs/extraction/GUIDE.md` の「2. 読み方」の注意をすべて守る。特に：タイトルだけで誕生にしない／
   「誕生日」「◯年ぶり」「まとめ記事」は過去の話の再浮上を疑う／誕生日なしの既存の子とも照合する）。
   - 新しい誕生・命名・公開・移動・死亡で、**公式発表を開いて事実を確認できたもの**だけを登録候補にする。
   - 誤りだった話題は rejections.jsonl に1行追記（形式は下の「4」）。
5. 登録ファイルを作る：`data/registrations/YYYY-MM-DD.json`（形式は下の「3」）。
   - その日に登録がなければファイルは作らない。
   - 検証：`node scripts/apply-registrations.mjs --dry-run data/registrations/YYYY-MM-DD.json` がエラーなしで通ること。
   - **これからの予定**：命名式・名前発表・公開開始・期間限定公開の日程を公式発表で確認したら `data/upcoming-events.json` に足す
     （date, 期間なら end_date, 時刻が分かれば time, title, zoo_name, baby_id, note, source_url）。トップと春の特集に出る。
     延期・中止・日程変更が分かったら直す。終わった予定はビルド時に自動で消えるので、消し忘れは気にしなくてよい。
   - **公開状況の確認記録**：園の公式発表を開いて、公開中・公開前・休止中・移動を確かめたら `data/visit-checks.json` に足す（または直す）。
     赤ちゃんページ上部の公開状況と「最終確認日」に出る。形式：
     `"赤ちゃんのUUID": { "label": "園 種 名前", "status": "open|pre|paused|moved|memorial", "note": "場所・時間など短く", "checked": "確認した日", "source_url": "公式発表のURL" }`
     `checked` は**実際に発表を開いた日だけ**を書く。開いていないのに日付だけ進めない。期間限定は `until`（最終日）と `then`（その後の status と note）を付ける。
     情報が古くならないよう、`checked` が古い順に毎日2〜3頭ずつ開き直す。
   - **ゴールデンウィークの開園日**（3〜5月だけ）：園の公式発表で、連休中（gw-info.json の start〜end）の休園日と開園時間を
     **その年の日付で**確認できたら `data/gw-info.json` の zoos に足す。前年の情報や「月曜休園」などの通常ルールからの推測は書かない。
     形式：`{"zoo_name":"zoos-data.js の db_name","closed":["2027-05-06"],"hours":"9:30〜17:00（入園16:00まで）","note":"任意","source_url":"公式URL","checked":"確認日"}`
     （休園日がなければ closed は `[]`）。赤ちゃんがいる確認済みの園が8園そろうと、/specials/golden-week/ が次のビルドで自動公開される。
     連休後も内容は消さない。翌年は、新しい年の園が8園そろってから start・end・zoos をまとめて差し替える。
   - **今週の赤ちゃんニュース**（https://zoobabies.jp/weekly/ ）：`data/weekly-news.json` に毎日書き足す。毎週金曜の朝の更新で新しい号が自動で出る。
     - 号は `{"date":"次の金曜（公開日）","from":"その前の金曜","to":"公開日の前日の木曜","lead":"","items":[]}`。
       例：1/1〜1/7に見つけた発表は `date` が 2027-01-08、`from` が 2027-01-01、`to` が 2027-01-07 の号。まだ無ければ issues の先頭に作る。
       `date` が来るまでサイトには出ないので、途中の状態で push してよい。公開済みの号には足さず、次の号に入れる（誤りの訂正だけは公開済みの号も直す）。
     - 載せるもの：**その週に公式発表があった**誕生・名前決定・公開・移動。昔の発表をあとから登録した子は載せない。死亡は載せずにオーナー判断へ。
       サイトに未登録の園・水族館の子も、公式発表を開いて確認できれば載せてよい（baby_id は書かない）。
     - 項目：`{"type":"誕生|名前決定|公開|移動","date":"発表日","title":"見出し","zoo_name":"園","species":"種","baby_id":"登録済みならUUID","body":"2〜4文","source_url":"公式発表のURL"}`。
       body は公式発表の事実だけを自分の言葉で書く。名付け親など一般の方の名前は書かない。未登録の園は所在地も書く。
     - **木曜の調査で仕上げる**：並びを読者の関心が高そうな順にし、lead（その週の全体がわかる2〜3文）を書く。
       発表が1件もない週は、直近の公開中の子の様子など、その週に出た園の公式の話題から1件以上を選ぶ。
     - JSONが壊れているとページが更新されない。push の前に `node -e "JSON.parse(require('fs').readFileSync('data/weekly-news.json','utf-8'))"` で確かめる。
6. 報告を書く：`data/research/YYYY-MM-DD.md`（登録がない日も必ず書く。健康診断が毎日これを確認する）。
   - 登録したもの（園・種・名前・何をしたか・根拠URL）／保留にしたもの（理由）／誤りとして記録したもの、を短く。
7. コミットとプッシュ：
   - `git add data/research data/registrations data/upcoming-events.json data/gw-info.json data/visit-checks.json data/weekly-news.json data/extractions/cursor.json && node scripts/extract/next-batch.mjs --commit-cursor`
   - コミットメッセージは `research: YYYY-MM-DD 日次調査（登録N件）`。**登録ファイルがあるときは [skip ci] を付けない**
     （付けると GitHub が反映処理ごと飛ばす）。登録がない日は `[skip ci]` を付ける。
   - `git push origin HEAD:main`
8. 登録ファイルを push した場合、約3分後に `gh api repos/YOJI-K/babyanimals/actions/workflows/apply-registrations.yml/runs?per_page=1`
   で結果を見る。失敗していたらログを読んで登録ファイルを直し、再度 push する。
9. 最後に、報告の要約をオーナーに送る（登録した子の名前・園、保留の件、失敗があればその旨）。

## 2. 登録してよいこと
| やること | 条件 |
|---|---|
| 新しい赤ちゃんの追加（insert_baby） | 公式発表で「園・種・誕生日（少なくとも年月）」を確認できた。DBに同じ園・同じ種・近い誕生日の子がいない（誕生日なしの子も含めて確認） |
| 名前の確定（update_baby: name, name_status=confirmed） | 公式発表で名前が決まったと確認できた |
| 公開日（public_date）・名前募集（naming_url, naming_deadline） | 公式発表で確認できた |
| 移動（zoo_id の変更＋紹介文の書き直し） | 公式発表で移動が確認でき、移動先の園がDBにある。ない場合は紹介文に「◯◯へ移動」と書くだけ |
| 死亡 | **登録しない。** 報告に書いてオーナー判断（追悼ページにするか非公開にするかは毎回オーナーが決める） |
| 写真（thumbnail_url） | 園の公式X/YouTube/Instagram の投稿URLで、その子が写っていると本文で確認できたもの |

紹介文（editorial_note）の書き方：公式発表の事実だけを、自分の言葉で、2〜4文。どこで・いつ・何が生まれたか、
両親、珍しさ（◯年ぶり、国内唯一など発表に書いてあるもの）、公開・名前の状況。推測・誇張・発表にない形容は書かない。
双子・三つ子は1件にまとめ、名前は「A・B」のようにつなぐ（既存のやり方）。名前が未定なら name は null、name_status は provisional。

## 3. 登録ファイルの形式
```json
{
  "date": "2026-12-18",
  "operations": [
    {
      "op": "insert_baby",
      "id": "新しいUUID（uuidgen などで作る。同じ子を二度登録しないよう、作ったら変えない）",
      "baby": {
        "name": null, "name_status": "provisional", "species": "タイリクオオカミ", "birthday": "2026-04-26",
        "zoo_id": "動物園のUUID", "display_status": "public", "editorial_note": "紹介文"
      },
      "evidence_url": "公式発表のURL",
      "reason": "一言（なぜ登録するか）"
    },
    {
      "op": "update_baby",
      "id": "既存の赤ちゃんのUUID",
      "set": { "name": "サザンカ", "name_status": "confirmed" },
      "evidence_url": "公式発表のURL",
      "reason": "命名式で決定"
    }
  ]
}
```
書ける列：name, species, birthday, zoo_id, thumbnail_url, display_status(public/pre/hidden), name_status(confirmed/provisional),
public_date, naming_url, naming_deadline, editorial_note, family。日付はすべて YYYY-MM-DD。

## 4. 却下リスト（data/research/rejections.jsonl）
誤りと判断した話題を1行1件で残す。次回以降、同じ話題は読まずに飛ばす。
```json
{"date":"2026-12-18","zoo":"神戸市立王子動物園","species":"コアラ","topic":"記事タイトルの要約","reason":"2024年生まれの子の話題の再浮上","url":"記事URL"}
```
