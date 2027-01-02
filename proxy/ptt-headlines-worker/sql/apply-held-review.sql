-- 套用最近一次沒有套用的檢討（review 表裡 state 是 held 的，docs/ptt-headlines.md「看板名單」）。
-- 最近一次不是 held ⇒ 什麼都不改，重跑也一樣。下一輪開始用新的名單。
UPDATE board_set SET until = unixepoch(), title = coalesce((SELECT h.title FROM headline AS h WHERE h.board = board_set.board), title)
 WHERE until IS NULL AND board IN (
   SELECT json_extract(x.value, '$.board') FROM review AS r, json_each(r.v, '$.out') AS x
    WHERE r.month = (SELECT max(month) FROM review) AND json_extract(r.v, '$.state') = 'held');
INSERT INTO board_set (board, since)
SELECT json_extract(x.value, '$.board'), unixepoch() FROM review AS r, json_each(r.v, '$.in') AS x
 WHERE r.month = (SELECT max(month) FROM review) AND json_extract(r.v, '$.state') = 'held'
 ON CONFLICT (board) DO UPDATE SET since = excluded.since, until = NULL;
UPDATE review SET v = json_set(v, '$.state', 'applied', '$.size', (SELECT count(*) FROM board_set WHERE until IS NULL))
 WHERE month = (SELECT max(month) FROM review) AND json_extract(v, '$.state') = 'held';
