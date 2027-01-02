-- ptt-headlines Worker 的 D1 schema。重跑安全（IF NOT EXISTS／OR IGNORE／NOT EXISTS）。
-- npx wrangler d1 execute ptt-headlines --file schema.sql [--local | --remote]

-- 防止兩個 cron tick 同時推進同一輪：until 是 lease 到期的毫秒時間，0 ＝ 沒人持有。
CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK (id = 1), until INTEGER NOT NULL);
INSERT OR IGNORE INTO lease (id, until) VALUES (1, 0);

-- 目前這一輪的進度（core.js 的 job 物件，JSON）。
CREATE TABLE IF NOT EXISTS job (id INTEGER PRIMARY KEY CHECK (id = 1), v TEXT NOT NULL);

-- 本輪的搜尋結果（core.js searchPlan 的兩段 recommend:T），一頁一列；第二段的 page 是 100 ＋ 頁數。
-- rows 是 JSON 陣列 [{file, title, author, posted, nrec}]（只留 24 小時內、達到門檻的）。
-- round ＝哪一輪搜的；頁數比上一輪少時，多的舊頁留到本輪結束的 prune 才刪。
CREATE TABLE IF NOT EXISTS seen (
  board TEXT NOT NULL,
  page INTEGER NOT NULL,
  round INTEGER NOT NULL,
  rows TEXT NOT NULL,
  PRIMARY KEY (board, page)
);

-- 內文計數，一板一列。
-- v 是 JSON 物件 {"M.…": [推, 噓, →, 哪一輪抓的, 圖片網址, 哪一區, 連結, 不用再開的]}（後四個有才有，見 src/core.js entryOf），只留發文在最後一次寫入那輪 24 小時內的文章。
-- 本輪抓到的計數先放在 job（job.counts），這板 finish 時才合併寫進這一列；round ＝最後一次寫入的輪次，
-- publish 刪掉 24 小時沒再寫的板（已經不處理的板）。
-- WITHOUT ROWID：主鍵就是表本身，插入、更新都只算 1 列。
CREATE TABLE IF NOT EXISTS detail_board (
  board TEXT PRIMARY KEY,
  round INTEGER NOT NULL,
  v TEXT NOT NULL
) WITHOUT ROWID;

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

-- 名單上各板每輪在 hotboards.html 的人氣（core.js hot），留 24 小時（publish 時刪更舊的）。頭條大小看 24 小時內的最高人氣。
-- WITHOUT ROWID：列很小，插入一列只算 1 列寫入。
CREATE TABLE IF NOT EXISTS popularity (
  board TEXT NOT NULL,
  slot INTEGER NOT NULL,
  nuser INTEGER NOT NULL,
  PRIMARY KEY (board, slot)
) WITHOUT ROWID;

-- 第一次加這個表時用目前頭條的人氣當第一筆紀錄（那一輪的 slot），部署後的第一輪就有紀錄可用。
-- 表裡已經有紀錄就不做，重跑安全。
INSERT INTO popularity (board, slot, nuser) SELECT board, round, nuser FROM headline WHERE NOT EXISTS (SELECT 1 FROM popularity);

-- 每輪紀錄：每板每輪一列（core.js historyOf），跟那板的頭條同一次寫入。給事後分析用，沒有 API 會讀它。
-- round ＝哪一輪；v 是 JSON，欄位和讀法見 docs/ptt-headlines.md「每輪紀錄」。留 30 天，publish 刪更舊的；資料庫快滿時留得更短。
-- WITHOUT ROWID、主鍵 round 在前：插入一列只算 1 列寫入，刪舊的不必掃整個表。
CREATE TABLE IF NOT EXISTS history (
  round INTEGER NOT NULL,
  board TEXT NOT NULL,
  v TEXT NOT NULL,
  PRIMARY KEY (round, board)
) WITHOUT ROWID;

-- JPTT 的頭條（core.js parseCoverStory），跟 history 比對用：一次請求一列，part ＝本輪第幾次請求。
-- 沒有 API 會讀它。留的時間跟 history 一樣。
CREATE TABLE IF NOT EXISTS history_jptt (
  round INTEGER NOT NULL,
  part INTEGER NOT NULL,
  v TEXT NOT NULL,
  PRIMARY KEY (round, part)
) WITHOUT ROWID;

-- 處理哪些板：固定名單。until 是 null ⇒ 在名單上；有值 ⇒ 什麼時候移除的（API 的 retired）。回來的板 until 變回 null。
-- title：移除時的看板標題（名單上的板看 headline 的）。每月第一輪自動檢討（core.js review），結果寫在 review 表。
CREATE TABLE IF NOT EXISTS board_set (
  board TEXT PRIMARY KEY,
  title TEXT,
  since INTEGER NOT NULL,
  until INTEGER
) WITHOUT ROWID;

-- 第一次建表時放進去的名單（#613）。表裡已經有板就不做，重跑不會蓋掉檢討的結果。
INSERT INTO board_set (board, since) SELECT value, unixepoch() FROM json_each('["Gossiping", "C_Chat", "Stock", "NBA", "Baseball", "HatePolitics", "Lifeismoney", "BaseballXXXX", "LoL", "movie",
  "car", "japanavgirls", "PC_Shopping", "Beauty", "home-sale", "Steam", "MobileComm", "basketballTW", "creditcard", "Marginalman",
  "HardwareSale", "KoreaStar", "SportLottery", "sex", "KoreaDrama", "Military", "Japan_Travel", "Tech_Job", "AC_In", "PlayStation",
  "MacShop", "Gamesale", "Bank_Service", "Japandrama", "iOS", "mobilesales", "Tainan", "CFantasy", "NSwitch", "AI"]')
 WHERE NOT EXISTS (SELECT 1 FROM board_set);

-- 每天（台灣時間）一列：hotboards.html 上每一板當天的最高人氣（peaks：{ 板: 人氣 }，不在名單上的也記），
-- 和那天有幾輪讀到列表（rounds；last ＝最後算進去的那輪）。每月檢討用，不刪（一年約 1 MB）。
CREATE TABLE IF NOT EXISTS popularity_day (
  day TEXT PRIMARY KEY,
  rounds INTEGER NOT NULL,
  last INTEGER NOT NULL,
  peaks TEXT NOT NULL
) WITHOUT ROWID;

-- 第一次建表時用每輪紀錄補前面的日子。每輪紀錄只有那輪處理的板，人氣 ≥ 50 的一定在裡面；不在列表上的板記的是最後一次的人氣。
INSERT INTO popularity_day (day, rounds, last, peaks)
WITH r AS (SELECT date(round + 28800, 'unixepoch') AS day, count(*) AS rounds, max(round) AS last FROM (SELECT DISTINCT round FROM history) GROUP BY 1),
     p AS (SELECT date(round + 28800, 'unixepoch') AS day, board, max(json_extract(v, '$.n')) AS top FROM history GROUP BY 1, 2)
SELECT r.day, r.rounds, r.last, json_group_object(p.board, p.top) FROM r JOIN p ON p.day = r.day
 WHERE NOT EXISTS (SELECT 1 FROM popularity_day) GROUP BY r.day;

-- 每月檢討的結果，一個月一列（core.js reviewBoards；/api/review 給最近的一列）。有那個月的列 ⇒ 那個月不再檢討。
CREATE TABLE IF NOT EXISTS review (month TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
