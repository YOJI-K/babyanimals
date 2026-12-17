-- 2026-12-16 他の園へ移動した赤ちゃんの扱い（オーナー判断 12/16：園を変更し、紹介文も直す。アキはページを残し「海外へ移動」と記載）
-- 裏取り（一次情報）
--   うみ  ：仙台市八木山動物公園のお知らせ（11/24最終展示）・豊橋市発表（移動予定日 2026-11-25）→ のんほいパーク
--   フタバ：東京都 報道発表 2026-08-26（移動予定日 2026-09-02）→ 周南市徳山動物園
--   アキ  ：東京ズーネット 2024-11-12更新（11/8 多摩出発、11/10 インドネシア Batu Secret Zoo 到着）
-- 今回は対象外
--   そら  ：平川動物公園へ移動予定だが、八木山での最終展示が 2026-12-22。移動後に別途反映する
--   杏香  ：2026-03-24 に豊橋へ移動後、2026-12-09 に死亡（熊本日日新聞 12/10）。扱いはオーナー判断待ち
-- 影響
--   ・ページURLに園名が入るため URL が変わる → 毎朝のビルドで slug-history.json が旧URL→新URLの301を自動生成（7e6d50e）
--   ・3頭とも2024年生まれ以前で、すでに検索対象外（noindex）。検索流入への影響はほぼない

BEGIN;

-- うみ：八木山 → のんほいパーク（豊橋総合動植物公園）
UPDATE babies
SET zoo_id = '41dfda91-ef44-4a80-ae30-ad3febf2130f',
    editorial_note = editorial_note || ' うみは2026年11月、日本動物園水族館協会のホッキョクグマ管理計画にもとづいて、愛知県豊橋市ののんほいパーク（豊橋総合動植物公園）へ移りました。のんほいパークでは、2026年3月に「クッキー」が亡くなってから途絶えていたホッキョクグマの飼育が、うみの来園で再開します。展示の開始日は、新しい環境に慣れる様子を見て決まります。双子のそらは、鹿児島市平川動物公園へ移る予定です。（八木山動物公園・豊橋市の発表より）'
WHERE id = 'f2a6f1f7-3e1a-5a96-a5b5-7d7b9a4f3d11'
  AND zoo_id = '1c971858-cfa3-4940-9286-96ea1d3d020e';

-- フタバ：多摩 → 周南市徳山動物園
UPDATE babies
SET zoo_id = '0d7cdc90-b742-4b53-8796-7fcc4f2c8247',
    editorial_note = editorial_note || ' 2026年8月、多摩動物公園はフタバを山口県の周南市徳山動物園へ移すと発表しました（移動予定日は9月2日）。繁殖のために動物園どうしで動物を貸し借りする「ブリーディングローン」による移動で、徳山動物園は母イチが生まれた園でもあります。（多摩動物公園 2026年8月26日の発表より）'
WHERE id = 'b1e7d9c3-5a8f-5254-8c3e-09b5a9d1e5ab'
  AND zoo_id = 'e8aee1b0-6d9f-4ef7-ae49-be96a49a326a';

-- アキ：園は多摩のまま（移動先がDBにない海外の園のため）。ページは残し、海外へ移ったことを明記
UPDATE babies
SET editorial_note = editorial_note || ' アキは2024年11月8日に多摩動物公園を出発し、11月10日にインドネシアのBatu Secret Zooに到着しました。日本とインドネシアなど東南アジアの動物園協会によるキリンの繁殖計画にもとづく移動で、同じく多摩生まれの「ユウノ」と一緒の旅立ちでした。多摩動物公園からキリンを海外へ送り出すのは31年ぶりのことです。いま日本国内でアキに会うことはできません。（東京ズーネットより）'
WHERE id = 'd431fc25-fd38-48c9-8699-c95da0d97c03'
  AND editorial_note NOT LIKE '%Batu Secret Zoo%';

-- 杏香：2026-12-09 に移動先の豊橋で死亡 → オーナー判断（12/16）で非公開。削除はせず display_status='hidden'
--   SSG（2dfd516）が hidden を除外 → ページは孤児掃除で消え、旧URLは /babies/ へ301
ALTER TABLE babies DROP CONSTRAINT babies_display_status_check;
ALTER TABLE babies ADD CONSTRAINT babies_display_status_check
  CHECK (display_status = ANY (ARRAY['public'::text, 'pre'::text, 'hidden'::text]));
UPDATE babies SET display_status = 'hidden'
WHERE id = '44c42549-8c0b-4b68-b614-ce6a336fdd42';

COMMIT;

-- 確認
SELECT b.name, b.species, z.name AS zoo, b.display_status, right(b.editorial_note, 60) AS note_tail
FROM babies b JOIN zoos z ON z.id = b.zoo_id
WHERE b.id IN ('f2a6f1f7-3e1a-5a96-a5b5-7d7b9a4f3d11','b1e7d9c3-5a8f-5254-8c3e-09b5a9d1e5ab','d431fc25-fd38-48c9-8699-c95da0d97c03','44c42549-8c0b-4b68-b614-ce6a336fdd42');
