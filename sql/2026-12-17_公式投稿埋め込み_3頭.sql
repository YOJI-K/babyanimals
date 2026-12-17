-- 2026-12-17 写真なしでnoindexの赤ちゃんに園の公式投稿を付ける（本文・投稿者を確認済み）
BEGIN;
UPDATE babies SET thumbnail_url = 'https://x.com/m_phoenixzoo/status/2099848177461625270' WHERE id::text LIKE '878d261c%' AND thumbnail_url IS NULL; -- 宮崎市フェニックス自然動物園 マンドリル オラフ｜公式X 9/15「マンドリルの赤ちゃんはうまれて1ヶ月」
UPDATE babies SET thumbnail_url = 'https://www.youtube.com/shorts/0wLg-yIY3DY' WHERE id::text LIKE 'c7a1e5d2%' AND thumbnail_url IS NULL; -- 東山動植物園 コアラ てんむす｜公式YouTube「コアラの赤ちゃん てんむすをご堪能ください」
UPDATE babies SET thumbnail_url = 'https://www.youtube.com/watch?v=skSCufYEWu4' WHERE id::text LIKE 'c0391a6c%' AND thumbnail_url IS NULL; -- 広島市安佐動物公園 マルミミゾウ アオ｜公式YouTube「マルミミゾウ アオ 誕生3か月」
COMMIT;
SELECT name, species, thumbnail_url FROM babies WHERE id::text LIKE '878d261c%' OR id::text LIKE 'c7a1e5d2%' OR id::text LIKE 'c0391a6c%';
