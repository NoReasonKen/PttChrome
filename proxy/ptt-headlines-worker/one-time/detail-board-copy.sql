-- 一次性：把 detail 表（一篇一列的內文計數）複製成 detail_board（一板一列）。
-- 在兩輪之間（/api/status 有 finishedAt）、先跑 schema.sql（建 detail_board）之後、deploy 之前跑一次：
--   npx wrangler d1 execute ptt-headlines --remote --file one-time/detail-board-copy.sql
-- 只複製發文在 24 小時內、抓過內文的列（新程式只讀這些）；內文頁 404 的紀錄（gone_round）只對那一輪有效，不複製。
-- 已經有列的板不動（ON CONFLICT DO NOTHING）：新程式已經寫過的板不會被舊資料蓋掉，重跑也安全。
-- 不跑也不會掉資料：部署後的第一輪每篇候選文章都到期、全部重抓內文，那一輪比較長。
-- detail 表不刪，退回舊版時舊程式照常讀它。
INSERT INTO detail_board (board, round, v)
SELECT board, max(detail_round), json_group_object(file, json_array(push, boo, arrow, detail_round))
  FROM detail
 WHERE detail_round IS NOT NULL AND file >= 'M.' || (CAST(strftime('%s', 'now') AS INTEGER) - 86400)
 GROUP BY board
    ON CONFLICT DO NOTHING;
