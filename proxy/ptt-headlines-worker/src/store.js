// core.js 的 store 介面在 D1 上的實作。schema 在 ../schema.sql。
// 每個方法都是一次 D1 呼叫（commit、candidates、finishData、acquire、reviewData、saveReview 都用一個 db.batch；hotBoards、readJob 是一個查詢），
// core.tick 依此計 subrequest 預算（例外：帶著每輪紀錄的 batch 失敗時多一次，見 #batch）。
// lease 一分鐘一個：cron 的 parent 用 acquire 拿、release 放（core.cronMinute）；child 只用它的 until 當 token，
// readJob 時確認、commit 寫 job 時當條件（寫不到 ⇒ lost）。
//
// D1 免費方案一天最多寫 10 萬列，所以寫入照「列數」設計（2026-12-01 實測 wrangler d1 insights）：
// - 搜尋結果一頁一列（seen，rows 是 JSON），不再每篇文章一列：原本每輪每篇都因 seen_round 改變重寫一次，
//   約 980 列／輪，改成約等於搜尋頁數。
// - 內文計數一板一列（detail_board，v 是 { 檔名: [推, 噓, →, 哪一輪抓的, …] }，見 core.js entryOf）：抓到的先放在 job，這板 finish 時
//   寫一次，不是一篇一列（以前一篇一列約 490 列／輪）。
// - seen／headline 用 ON CONFLICT DO UPDATE 而不是 INSERT OR REPLACE：主鍵不是 INTEGER 的表另有
//   主鍵索引，REPLACE 和插新列都算 2 列，原地更新只算 1 列（本機 miniflare 實測）。
//   detail_board 用 WITHOUT ROWID（沒有另外的主鍵索引），插新列也只算 1 列。
//   job 的主鍵是 INTEGER（就是 rowid），REPLACE 只算 1 列，不用改。
import { detailFloor, DAY_ROUNDS, ENTER_PEAK, STAY_PEAK } from "./core.js";

// 測試的記憶體 store 用。
export { jobIdle } from "./core.js";

// 每輪紀錄的寫入：寫不進去也不能擋住頭條（#batch）。
const RECORD_OPS = new Set(["history", "historyJptt", "pruneRecords"]);

export class D1Store {
  constructor(db, log = () => {}) {
    this.db = db;
    this.log = log;
  }

  // ops 的寫入（在前）和 reads 放在同一個 batch，回傳 { writes, reads }：各語句的結果。
  // batch 是一個 transaction：每輪紀錄寫不進去（例如表還沒建、資料庫滿了）會連頭條和 job 一起失敗、這一輪就卡住，
  // 所以帶著紀錄的 batch 失敗時，拿掉紀錄再寫一次（都是 upsert／刪除，重寫結果一樣）。
  async #batch(ops, token, reads = []) {
    const run = async (list) => {
      const w = list.flatMap((op) => this.#stmts(op, token));
      const rs = await this.db.batch([...w, ...reads]);
      return { writes: rs.slice(0, w.length), reads: rs.slice(w.length) };
    };
    const rest = ops.filter((op) => !RECORD_OPS.has(op.type));
    if (rest.length === ops.length || !(rest.length + reads.length)) return run(ops);
    try {
      return await run(ops);
    } catch (e) {
      this.log(`D1 寫入失敗，拿掉每輪紀錄再寫一次：${e.message}`);
      return run(rest);
    }
  }

  // cron 的 parent 拿這一分鐘的 lease：只有過期（until < now）才拿得到；D1 是強一致的，可以當鎖。
  // 本輪（slot）的 job 已做完 ⇒ 不拿 lease（UPDATE 不寫列）：一輪做完後每分鐘的 cron 都會走到這裡。
  // 回傳 { status, interrupted }：status 是 got（拿到 lease）／idle（本輪已做完，沒拿 lease）／busy（別人拿著）。
  // interrupted：拿到的 lease 原本不是 0 ⇒ 上一個 parent 放的是 RELEASED_AFTER_KILL（最後一個 child 被中止），
  // 或沒放就結束了（lease 是等它過期才拿到的）。同一個 batch 先讀舊的 until、最後只讀 job 是不是本輪已做完
  // （不把整個 job 傳回 parent 解析），一個 subrequest，batch 裡的語句依序執行。
  async acquire(now, until, slot) {
    const [l, u, j] = await this.db.batch([
      this.db.prepare("SELECT until FROM lease WHERE id = 1"),
      this.db
        .prepare(
          `UPDATE lease SET until = ?1 WHERE id = 1 AND until < ?2 AND NOT EXISTS (
             SELECT 1 FROM job WHERE id = 1 AND json_extract(v, '$.finishedAt') IS NOT NULL AND json_extract(v, '$.slot') >= ?3)`,
        )
        .bind(until, now, slot),
      this.db
        .prepare("SELECT json_extract(v, '$.finishedAt') IS NOT NULL AND json_extract(v, '$.slot') >= ?1 AS idle FROM job WHERE id = 1")
        .bind(slot),
    ]);
    const got = u.meta.changes === 1;
    return { status: got ? "got" : j.results[0]?.idle ? "idle" : "busy", interrupted: got && l.results[0].until !== 0 };
  }

  // 放 lease（to：0，或最後一個 child 被中止時 RELEASED_AFTER_KILL）。只放自己的（until 還是 token）：
  // 過期後被別的 cron 拿走的不動。
  async release(token, to = 0) {
    await this.db.prepare("UPDATE lease SET until = ?2 WHERE id = 1 AND until = ?1").bind(token, to).run();
  }

  // child 讀 job，同一個查詢讀 lease：held ＝ lease 還是 token（沒傳 token ⇒ 不檢查，當 true）。
  // size：資料庫目前的大小（bytes，D1 每個查詢都會回的 meta.size_after；publish 決定每輪紀錄留多久用）。
  async readJob(token) {
    const { results, meta } = await this.db
      .prepare("SELECT (SELECT v FROM job WHERE id = 1) AS v, (SELECT until FROM lease WHERE id = 1) AS until")
      .all();
    const r = results[0];
    return { job: r?.v ? JSON.parse(r.v) : null, held: token === undefined || r?.until === token, size: meta.size_after };
  }

  async loadJob() {
    const r = await this.db.prepare("SELECT v FROM job WHERE id = 1").first();
    return r ? JSON.parse(r.v) : null;
  }

  // 一個 batch 讀本輪這板的搜尋頁和這板的內文計數（core.js 疊上 job 裡的、合成 candidates）。
  // ops：還沒寫進 D1 的寫入（core.tick 的 pending），放在同一個 batch 的前面（讀得到它們），不多一次 D1。
  // 回傳 { pages: 每頁的列, entries: { 檔名: [推, 噓, →, 哪一輪抓的] } }，只有發文在本輪 24 小時內的（detailFloor）。
  async candidates(board, round, ops = []) {
    const [s, d] = (await this.#batch(ops, undefined, this.#candidateStmts(board, round))).reads;
    return this.#parse(s, d, round);
  }

  // finish 用：（ops 的寫入、）candidates ＋ 這板上一輪頭條的 items，同一個 batch（一個 subrequest）。
  async finishData(board, round, ops = []) {
    const reads = [...this.#candidateStmts(board, round), this.db.prepare("SELECT items FROM headline WHERE board = ?1").bind(board)];
    const [s, d, h] = (await this.#batch(ops, undefined, reads)).reads;
    const r = h.results[0];
    return { ...this.#parse(s, d, round), prev: r ? JSON.parse(r.items) : [] };
  }

  #candidateStmts(board, round) {
    return [
      this.db.prepare("SELECT rows FROM seen WHERE board = ?1 AND round = ?2 ORDER BY page").bind(board, round),
      this.db.prepare("SELECT v FROM detail_board WHERE board = ?1").bind(board),
    ];
  }

  #parse(s, d, round) {
    const floor = detailFloor(round);
    const v = d.results[0] ? JSON.parse(d.results[0].v) : {};
    return {
      pages: s.results.map((r) => JSON.parse(r.rows)),
      entries: Object.fromEntries(Object.entries(v).filter(([f]) => f >= floor)),
    };
  }

  // hot 用，一次 D1 呼叫：名單（board_set）上的每一板，24 小時內的最高人氣（popularity 表 slot > since 的紀錄，加上本輪列表
  // current：{ 板: 人氣 }，還沒寫進表）、紀錄裡最後一次的人氣、上一輪頭條的大小和人氣，和它的第 N 篇的分子和發文時間。
  // N ＝本輪的頭條大小，在 SQLite 裡算（跟 core.js hot 和 headlineSize 同一條規則；人氣是整數，(人氣 + 50) / 100 是整數除法
  // ＝ 四捨五入），才能用 json_extract 只取那一篇，不把整個 items 傳回 Worker 解析（約 40 板 × 25 篇）。
  // 回傳 [{ board, peak, last, size, nuser, num, posted }]：peak ＝ 24 小時內沒有紀錄也不在列表上 ⇒ null；
  // last ＝紀錄裡最後一次的人氣（只有本輪列表上的板 ⇒ null）；上一輪頭條不到 N 篇或沒有頭條 ⇒ num、posted 是 null。
  async hotBoards(current, since) {
    const { results } = await this.db
      .prepare(
        `WITH peak AS (
                SELECT board, max(nuser) AS peak FROM (
                  SELECT board, nuser FROM popularity WHERE slot > ?2 UNION ALL SELECT key, value FROM json_each(?1))
                GROUP BY board),
              -- SQLite：只有一個 max() 時，其他欄位取自 max 那一列 ⇒ 最後一次的人氣。
              last AS (SELECT board, nuser AS last, max(slot) FROM popularity WHERE slot > ?2 GROUP BY board),
              sized AS (
                SELECT s.board, p.peak, h.size, h.nuser, h.items,
                       CASE WHEN p.peak IS NULL THEN max(1, coalesce(h.size, 1))
                            WHEN p.peak >= 1000 THEN 25 ELSE max(1, (p.peak + 50) / 100) END AS n
                  FROM board_set AS s LEFT JOIN peak AS p ON p.board = s.board LEFT JOIN headline AS h ON h.board = s.board
                 WHERE s.until IS NULL)
         SELECT z.board, z.peak, l.last, z.size, z.nuser,
                json_extract(z.items, '$[' || (z.n - 1) || '].num') AS num,
                json_extract(z.items, '$[' || (z.n - 1) || '].posted') AS posted
           FROM sized AS z LEFT JOIN last AS l ON l.board = z.board`,
      )
      .bind(JSON.stringify(current), since)
      .all();
    return results;
  }

  // 名單上的每一板，人氣高的在前。目前沒有頭條的板 items 是空的；剛加入、還沒處理過的板 updated 也是 null。
  async headlines() {
    const { results } = await this.db
      .prepare(
        `SELECT s.board, coalesce(h.nuser, 0) AS nuser, coalesce(h.size, 0) AS size, h.cls, h.title, h.round, h.updated, h.items
           FROM board_set AS s LEFT JOIN headline AS h ON h.board = s.board
          WHERE s.until IS NULL ORDER BY 2 DESC, s.board`,
      )
      .all();
    return results.map((r) => ({ ...r, items: r.items ? JSON.parse(r.items) : [] }));
  }

  // 從名單移除的板，最近移除的在前：[{ board, title }]。
  async retired() {
    const { results } = await this.db.prepare("SELECT board, title FROM board_set WHERE until IS NOT NULL ORDER BY until DESC, board").all();
    return results;
  }

  // review 用，一次 D1 呼叫：這個月（YYYY-MM）檢討過了沒、有幾天算得上，和 core.js reviewBoards 的 rows。
  async reviewData(month) {
    const range = [`${month}-01`, `${month}-31`];
    const [done, days, rows] = await this.db.batch([
      this.db.prepare("SELECT 1 FROM review WHERE month = ?1").bind(month),
      this.db.prepare("SELECT count(*) AS n FROM popularity_day WHERE day BETWEEN ?1 AND ?2 AND rounds >= ?3").bind(...range, DAY_ROUNDS),
      this.db
        .prepare(
          `WITH b AS (
             SELECT p.key AS board, sum(p.value >= ?4) AS enter, sum(p.value >= ?5) AS stay, max(p.value) AS top
               FROM popularity_day AS d, json_each(d.peaks) AS p
              WHERE d.day BETWEEN ?1 AND ?2 AND d.rounds >= ?3 GROUP BY p.key)
           SELECT s.board, 1 AS member, coalesce(b.enter, 0) AS enter, coalesce(b.stay, 0) AS stay, coalesce(b.top, 0) AS top
             FROM board_set AS s LEFT JOIN b ON b.board = s.board WHERE s.until IS NULL
           UNION ALL
           SELECT board, 0, enter, stay, top FROM b
            WHERE enter > 0 AND board NOT IN (SELECT board FROM board_set WHERE until IS NULL)`,
        )
        .bind(...range, DAY_ROUNDS, ENTER_PEAK, STAY_PEAK),
    ]);
    return { done: done.results.length > 0, days: days.results[0].n, rows: rows.results };
  }

  // 一個 batch（transaction）寫檢討結果和名單的變動。這個月已經有結果 ⇒ 什麼都不改（名單的變動以「表裡的就是這一份」為條件）。
  // 移除的板留下目前的標題（App 顯示用）；回來的板 until 變回 null。
  async saveReview(v) {
    const json = JSON.stringify(v);
    const mine = "(SELECT v FROM review WHERE month = ?1) = ?2";
    const names = (list) => JSON.stringify(list.map((x) => x.board));
    await this.db.batch([
      this.db.prepare("INSERT INTO review (month, v) VALUES (?1, ?2) ON CONFLICT (month) DO NOTHING").bind(v.month, json),
      ...(v.state === "applied"
        ? [
            this.db
              .prepare(
                `UPDATE board_set SET until = ?3, title = coalesce((SELECT h.title FROM headline AS h WHERE h.board = board_set.board), title)
                  WHERE until IS NULL AND board IN (SELECT value FROM json_each(?4)) AND ${mine}`,
              )
              .bind(v.month, json, v.at, names(v.out)),
            this.db
              .prepare(
                `INSERT INTO board_set (board, since) SELECT value, ?3 FROM json_each(?4) WHERE ${mine}
                 ON CONFLICT (board) DO UPDATE SET since = excluded.since, until = NULL`,
              )
              .bind(v.month, json, v.at, names(v.in)),
          ]
        : []),
    ]);
  }

  // 最近一次的檢討結果；還沒有 ⇒ null。
  async latestReview() {
    const r = await this.db.prepare("SELECT v FROM review ORDER BY month DESC LIMIT 1").first();
    return r && JSON.parse(r.v);
  }

  // 一個 batch 寫 ops（D1 的 batch 是一個 transaction）。token：寫 job 的條件是 lease 還是它（core.tick 的 lease）；
  // job 沒寫到（meta.changes 0）⇒ 回 { lost: true }。同一個 batch 的其他寫入照樣寫：都是 upsert／刪除，
  // 接手的 cron 會重做這些 task、寫一樣的結果。沒傳 token ⇒ 不檢查。
  async commit(ops, token) {
    if (!ops.length) return { lost: false };
    const { writes } = await this.#batch(ops, token);
    const fenced = token !== undefined && ops.at(-1).type === "job";
    return { lost: fenced && writes.at(-1).meta.changes === 0 };
  }

  #stmts(op, token) {
    const db = this.db;
    switch (op.type) {
      case "seen":
        return [
          db
            .prepare(
              `INSERT INTO seen (board, page, round, rows) VALUES (?1, ?2, ?3, ?4)
               ON CONFLICT (board, page) DO UPDATE SET round = excluded.round, rows = excluded.rows`,
            )
            .bind(op.board, op.page, op.round, JSON.stringify(op.rows)),
        ];
      case "detailBoard":
        // finish：這板疊好的整列（發文超過 24 小時的已經濾掉）。
        return [
          db
            .prepare(
              `INSERT INTO detail_board (board, round, v) VALUES (?1, ?2, ?3)
               ON CONFLICT (board) DO UPDATE SET round = excluded.round, v = excluded.v`,
            )
            .bind(op.board, op.round, JSON.stringify(op.entries)),
        ];
      case "detailPatch":
        // publish：finish 放棄了的板，本輪抓到的加進那列（json_patch：同一篇蓋掉，其他的留著）。
        return [
          db
            .prepare(
              `INSERT INTO detail_board (board, round, v) VALUES (?1, ?2, ?3)
               ON CONFLICT (board) DO UPDATE SET round = max(round, excluded.round), v = json_patch(v, excluded.v)`,
            )
            .bind(op.board, op.round, JSON.stringify(op.entries)),
        ];
      case "headline":
        // cls／title 只有本輪 hotboards.html 列出的板才有；沒有（null）⇒ 沿用表裡的。
        return [
          db
            .prepare(
              `INSERT INTO headline (board, nuser, size, cls, title, round, updated, items)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
               ON CONFLICT (board) DO UPDATE SET
                 nuser = excluded.nuser, size = excluded.size, cls = coalesce(excluded.cls, cls),
                 title = coalesce(excluded.title, title), round = excluded.round, updated = excluded.updated, items = excluded.items`,
            )
            .bind(op.board, op.nuser, op.size, op.cls ?? null, op.title ?? null, op.round, op.updated, JSON.stringify(op.items)),
        ];
      case "popularity":
        // 本輪列表上各板的人氣，一個語句（json_each）寫全部板；同一輪重寫是原地更新。
        // WHERE true：INSERT … SELECT 接 ON CONFLICT 時 SQLite 要求 SELECT 有 WHERE（避免語法歧義）。
        return [
          db
            .prepare(
              `INSERT INTO popularity (board, slot, nuser) SELECT key, ?1, value FROM json_each(?2) WHERE true
               ON CONFLICT (board, slot) DO UPDATE SET nuser = excluded.nuser`,
            )
            .bind(op.slot, JSON.stringify(op.nuser)),
        ];
      case "popularityDay":
        // 當天各板的最高人氣（跟表裡的取大的），和讀到列表的輪數。同一輪重寫：最高人氣一樣，輪數不再加（last 是最後算進去的那輪）。
        return [
          db
            .prepare(
              `INSERT INTO popularity_day (day, rounds, last, peaks) VALUES (?1, 1, ?2, ?3)
               ON CONFLICT (day) DO UPDATE SET
                 rounds = rounds + (excluded.last > last),
                 last = max(last, excluded.last),
                 peaks = (SELECT json_group_object(key, top) FROM (
                   SELECT key, max(value) AS top FROM (
                     SELECT key, value FROM json_each(popularity_day.peaks) UNION ALL SELECT key, value FROM json_each(excluded.peaks))
                   GROUP BY key))`,
            )
            .bind(op.day, op.slot, JSON.stringify(op.peaks)),
        ];
      case "prune":
        return [
          // 本輪處理的板（keep）不刪：搜尋整個失敗的板頭條還是上一輪的（round 不是本輪）。
          db
            .prepare("DELETE FROM headline WHERE round <> ?1 AND board NOT IN (SELECT value FROM json_each(?2))")
            .bind(op.round, JSON.stringify(op.keep)),
          db.prepare("DELETE FROM popularity WHERE slot <= ?1").bind(op.historyBefore),
          // 頁數比上一輪少時，多出來的舊頁。
          db.prepare("DELETE FROM seen WHERE round <> ?1").bind(op.round),
          // 24 小時沒再寫的板。
          db.prepare("DELETE FROM detail_board WHERE round < ?1").bind(op.detailBefore),
        ];
      case "history":
        // 每輪紀錄：每板每輪一列；重做的 finish 原地更新。
        return [
          db
            .prepare(
              `INSERT INTO history (round, board, v) VALUES (?1, ?2, ?3)
               ON CONFLICT (round, board) DO UPDATE SET v = excluded.v`,
            )
            .bind(op.round, op.board, JSON.stringify(op.v)),
        ];
      case "pruneRecords":
        // round 是主鍵的第一欄：只讀到要刪的列。
        return ["history", "history_jptt"].map((t) => db.prepare(`DELETE FROM ${t} WHERE round < ?1`).bind(op.before));
      case "historyJptt":
        return [
          db
            .prepare(
              `INSERT INTO history_jptt (round, part, v) VALUES (?1, ?2, ?3)
               ON CONFLICT (round, part) DO UPDATE SET v = excluded.v`,
            )
            .bind(op.round, op.part, JSON.stringify(op.v)),
        ];
      case "job": {
        // json：tick 已經序列化過（順便記長度），不再做一次。
        const v = op.json ?? JSON.stringify(op.job);
        if (token === undefined) return [db.prepare("INSERT OR REPLACE INTO job (id, v) VALUES (1, ?1)").bind(v)];
        // lease 還是 token 才寫（SELECT 沒有列 ⇒ 不插也不更新，changes 0）。INTEGER 主鍵，更新只算 1 列。
        return [
          db
            .prepare(
              `INSERT INTO job (id, v) SELECT 1, ?1 WHERE (SELECT until FROM lease WHERE id = 1) = ?2
               ON CONFLICT (id) DO UPDATE SET v = excluded.v`,
            )
            .bind(v, token),
        ];
      }
      default:
        throw new Error(`unknown op ${op.type}`);
    }
  }
}
