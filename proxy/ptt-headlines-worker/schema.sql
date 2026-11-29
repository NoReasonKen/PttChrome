-- ptt-headlines Worker 的 D1 schema。重跑安全（IF NOT EXISTS／OR IGNORE）。
-- npx wrangler d1 execute ptt-headlines --file schema.sql [--local | --remote]

-- 防止兩個 cron tick 同時推進同一輪：until 是 lease 到期的毫秒時間，0 ＝ 沒人持有。
CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK (id = 1), until INTEGER NOT NULL);
INSERT OR IGNORE INTO lease (id, until) VALUES (1, 0);

-- 目前這一輪的進度（core.js 的 job 物件，JSON）。
CREATE TABLE IF NOT EXISTS job (id INTEGER PRIMARY KEY CHECK (id = 1), v TEXT NOT NULL);

-- 搜尋到的文章。seen_round ＝最後一次在 recommend:11 搜尋結果裡出現的輪次；
-- detail_round ＝ push／boo／arrow 是哪一輪抓內文數的。
CREATE TABLE IF NOT EXISTS article (
  board TEXT NOT NULL,
  file TEXT NOT NULL,
  title TEXT,
  author TEXT,
  posted INTEGER NOT NULL,
  nrec INTEGER NOT NULL,
  seen_round INTEGER,
  push INTEGER,
  boo INTEGER,
  arrow INTEGER,
  detail_round INTEGER,
  PRIMARY KEY (board, file)
);

-- 每板目前的頭條。items 是排好的陣列（JSON），含分子快取 num。
CREATE TABLE IF NOT EXISTS headline (
  board TEXT PRIMARY KEY,
  nuser INTEGER NOT NULL,
  size INTEGER NOT NULL,
  cls TEXT,
  title TEXT,
  round INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  items TEXT NOT NULL
);
