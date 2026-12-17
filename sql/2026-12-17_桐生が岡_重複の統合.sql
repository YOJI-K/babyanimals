-- 2026-12-17 桐生が岡レッサーパンダ双子の重複を統合
-- 原因：影運用の照合が「誕生日のある子」だけを見ていたため、自動収集が12/15に作った誕生日なしの既存レコード(50dbfed0, 記事7件紐付き)に気づかず新規作成した
-- 対応：記事の紐付きがある既存レコードに情報を移し、今回作った 5d2f8a61 を削除
BEGIN;
UPDATE babies o
SET birthday = n.birthday, public_date = n.public_date, naming_deadline = n.naming_deadline,
    editorial_note = n.editorial_note
FROM babies n
WHERE o.id = '50dbfed0-ede7-4683-a34c-d4fca032f5a5' AND n.id = '5d2f8a61-3c4e-4b7a-9e12-7f0c6a2d9b41';
DELETE FROM babies WHERE id = '5d2f8a61-3c4e-4b7a-9e12-7f0c6a2d9b41';
COMMIT;
SELECT id, name, birthday, public_date, naming_deadline, left(editorial_note, 30) FROM babies
WHERE zoo_id = '629a2a49-e23f-4a5f-9008-1054e2b081ed';
