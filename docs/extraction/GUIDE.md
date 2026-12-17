# AI抽出 作業手順書（PROP-20261216-01 段階1：影運用）

この手順書は、予約タスク（Claude）が1日2回実行する「AI抽出の影運用」の正本です。
**影運用なので本番DB・サイトには一切書き込まない。** 結果はこのリポジトリの `data/extractions/` にだけ保存する。

## 0. 目的
自動収集した記事（baby_events）を読み、赤ちゃんについての「事実」を根拠つきで抜き出す。
今の正規表現の仕組み（resolve / name_fill）と答え合わせをして、AI方式の正答率・見落とし・誤りを測る。

## 1. 実行手順
1. `node scripts/extract/next-batch.mjs > /tmp/batch.json` を実行する。
   - 前回の続きから、新しく入った記事を最大40件、話題ごとにまとめて出す（同じ話題の重複記事は1つの group にまとまる）。
   - あわせて、いまDBにいる赤ちゃん（2024年以降生まれ）の一覧も出る。照合に使う。
2. group ごとに、下の「2. 読み方」に従って事実を抜き出す。
3. 結果を1 group = 1行のJSONで `data/extractions/YYYY-MM-DD.jsonl`（実行日の日本時間の日付）に追記する。形式は「3. 出力形式」。
4. `node scripts/extract/verify.mjs data/extractions/YYYY-MM-DD.jsonl` を実行する。根拠の一文が元の文章に実在しない値は、このスクリプトが自動で無効にする。
5. `node scripts/extract/compare.mjs` を実行し、答え合わせレポート `data/extractions/report-YYYY-MM-DD.md` を作る。
6. `node scripts/extract/next-batch.mjs --commit-cursor` で読み進めた位置を保存する。
7. `git add data/extractions && git commit -m "extract: YYYY-MM-DD HH:MM 影運用 [skip ci]" && git push origin HEAD:main`
   - **[skip ci] を必ず付ける**（データだけの更新でサイトの再デプロイを起こさないため）。

## 2. 読み方（判断ルール）
- **読む順番**：公式サイト（source_kind=site）は記事ページを WebFetch で開いて本文を読む。Google News・YouTube はタイトル（と概要）を読む。
- **一次情報を探す（1回の実行で最大10件まで）**：Google News だけの話題で「新しい誕生・命名・公開・移動・死亡」に見えるものは、WebSearch で園または自治体の公式発表を探し、見つかれば WebFetch で開いて読む。見つからなければタイトルだけで判断する。
- **根拠必須**：抜き出した値ごとに、その値が書かれている**元の文章の一部をそのまま**（言い換えず、30字以内）`evidence` に入れる。根拠を示せない値は書かない（null）。推測で埋めない。
- **出来事の種類（kind）を1つ選ぶ**：
  - `birth` … いま（記事の時点で）赤ちゃんが生まれた知らせ
  - `naming` … 名前の募集・投票・決定
  - `debut` … 一般公開の開始・予定
  - `move` … 他の園への移動（来園・転出）
  - `death` … 死亡
  - `growth` … 成長の様子・体重測定・誕生日会など、上のどれでもない続報
  - `not_baby` … 赤ちゃんの話ではない（施設の「誕生」、イベント、他園の話の混入、海外のみの話題 など）
- **注意（過去の誤登録の型）**：
  - 「誕生日」「誕生会」「誕生祭」は誕生ではない（growth または not_baby）。
  - 「◯年ぶり」「◯周年」、まとめ記事・特集記事は、過去の誕生が再浮上していることが多い。誕生日の年を必ず確かめる。
  - 取得元に園が紐付いていても、本文が別の園の話のことがある。**記事に書かれた園**を採る。
  - 水族館の話は `aquarium: true` を付ける（扱いは未決のため除外はしない）。
- **【重要・2026-12-17の初回で判明】タイトルだけで `birth` にしない**：初回はタイトルから「見落とし候補」を3件挙げたが、3件とも過去の誕生の再浮上だった（王子コアラ＝2024年生まれ、長崎バイオパークのキリン＝2022年生まれ、徳山のヤマアラシ＝数年前の動画）。Google News は古い記事を新着として配信することがある。
  - タイトルに誕生の年月日がなく、本文も一次情報も読めない場合は `kind: birth` にせず `growth`、`confidence: low`、note に「誕生時期未確認」と書く。
  - `birth` にするのは、本文か一次情報で**今年（または直近半年）の誕生日**を確認できたときだけ。
  - 公式発表の検索では「園名＋種名＋赤ちゃん」に加え、記事の媒体名でも検索し、記事の日付を確かめる。
- **既存の子との照合**：誕生日が空欄（null）の子も照合対象に含める（初回、誕生日なしの既存の子に気づかず重複を作った）。batch に入っている赤ちゃん一覧から、同じ園・同じ種類で該当しそうな子がいれば `match_baby_id` に入れる。いなければ null。

## 3. 出力形式（1 group = 1行のJSON）
```json
{
  "group_id": "next-batch が付けたID",
  "event_ids": ["..."],
  "extracted_at": "2026-12-17T05:20:00+09:00",
  "read": "title | body | official",          // 何を読んで判断したか
  "source_url": "実際に読んだページのURL（タイトルだけなら記事のURL）",
  "source_text": "判断に使った文章（タイトル、または本文の該当部分を500字以内でそのまま）",
  "kind": "birth | naming | debut | move | death | growth | not_baby",
  "zoo": {"value": "園名", "evidence": "..."},
  "species": {"value": "種名", "evidence": "..."},
  "birth_date": {"value": "YYYY-MM-DD または YYYY-MM", "evidence": "..."},
  "count": {"value": 2, "evidence": "..."},
  "sex": {"value": "オス/メス/不明 ほか", "evidence": "..."},
  "names": {"value": ["名前"], "evidence": "..."},
  "parents": {"value": {"father": "名前", "mother": "名前"}, "evidence": "..."},
  "debut_date": {"value": "YYYY-MM-DD", "evidence": "..."},
  "naming_vote": {"value": {"open": true, "deadline": "YYYY-MM-DD", "candidates": ["..."]}, "evidence": "..."},
  "move_to": {"value": "移動先の園", "evidence": "..."},
  "death_date": {"value": "YYYY-MM-DD", "evidence": "..."},
  "aquarium": false,
  "match_baby_id": "既存の子のid または null",
  "confidence": "high | medium | low",
  "note": "判断に迷った点（短く）"
}
```
- 値が無い項目は `null` にする（`{"value": null}` ではなく項目ごと null）。
- `evidence` は `source_text` の中にそのまま含まれている文字列であること（verify.mjs が機械的に確認する）。

## 4. やってはいけないこと
- 本番DB（Supabase）への書き込み、サイトのビルド、`[skip ci]` なしの push。
- 記事本文や写真の転載（`source_text` は判断の根拠部分だけ、500字以内）。
- 根拠のない値の記入。
