// core.js 的 store 介面在 D1 上的實作。schema 在 ../schema.sql。
// 每個方法都是一次 D1 呼叫（commit、candidates、finishData、acquire 都用一個 db.batch；hotBoards、readJob 是一個查詢），
// core.tick 依此計 subrequest 預算。
// lease 一分鐘一個：cron 的 parent 用 acquire 拿、release 放（core.cronMinute）；child 只用它的 until 當 token，
// readJob 時確認、commit 寫 job 時當條件（寫不到 ⇒ lost）。
//
// D1 免費方案一天最多寫 10 萬列，所以寫入照「列數」設計（2026-12-01 實測 wrangler d1 insights）：
// - 搜尋結果一頁一列（seen，rows 是 JSON），不再每篇文章一列：原本每輪每篇都因 seen_round 改變重寫一次，
//   約 980 列／輪，改成約等於搜尋頁數。
// - 內文計數另存 detail，用 upsert，不必先有文章列。
// - seen／detail／headline 用 ON CONFLICT DO UPDATE 而不是 INSERT OR REPLACE：主鍵不是 INTEGER 的表另有
//   主鍵索引，REPLACE 和插新列都算 2 列，原地更新只算 1 列（本機 miniflare 實測）。
//   detail 用 WITHOUT ROWID（沒有另外的主鍵索引），插新列也只算 1 列。
//   job 的主鍵是 INTEGER（就是 rowid），REPLACE 只算 1 列，不用改。
import { WINDOW_SEC } from "./core.js";

// 測試的記憶體 store 用。
export { jobIdle } from "./core.js";

// 搜尋頁（依頁碼）＋內文計數合成 candidates。列表翻頁時有新文章擠進來，同一篇可能出現在
// 相鄰兩頁，也可能兩段搜尋（core.js searchPlan）都搜到 ⇒ 依 file 去重，留後面那頁（較晚抓的，nrec 較新；
// 第二段的頁碼加 PASS2_PAGE，排在第一段之後）。本輪內文頁 404（gone_round ＝ round）的不算。
// search 只存合格（qualifies）的列，這裡不再濾門檻。
export function mergeCandidates(pages, details, round) {
  const byFile = new Map(details.map((d) => [d.file, d]));
  const out = new Map();
  for (const rows of pages) {
    for (const r of rows) {
      const d = byFile.get(r.file);
      if (d?.goneRound === round) continue;
      out.set(r.file, {
        file: r.file,
        title: r.title,
        author: r.author,
        posted: r.posted,
        nrec: r.nrec,
        push: d?.push ?? null,
        boo: d?.boo ?? null,
        arrow: d?.arrow ?? null,
        detailRound: d?.detailRound ?? null,
      });
    }
  }
  return [...out.values()];
}

// candidates 只讀發文在本輪 24 小時內的內文計數：檔名 M.<10 位秒數>.A.XXX 依字串比較就是依發文時間，
// 走主鍵 (board, file) 的範圍。內文計數最後一次抓之後還留 24 小時（DETAIL_KEEP_SEC），表裡約有兩天的文章，
// 早於 24 小時的不會是候選文章，不讀省下 Worker 解析這些列的 CPU。
export const detailFloor = (round) => `M.${round - WINDOW_SEC}`;


export class D1Store {
  constructor(db) {
    this.db = db;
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
  async readJob(token) {
    const r = await this.db.prepare("SELECT (SELECT v FROM job WHERE id = 1) AS v, (SELECT until FROM lease WHERE id = 1) AS until").first();
    return { job: r?.v ? JSON.parse(r.v) : null, held: token === undefined || r?.until === token };
  }

  async loadJob() {
    const r = await this.db.prepare("SELECT v FROM job WHERE id = 1").first();
    return r ? JSON.parse(r.v) : null;
  }

  // 一個 batch 讀本輪這板的搜尋頁和這板的內文計數，在 JS 合併（mergeCandidates）。
  // ops：還沒寫進 D1 的寫入（core.tick 的 pending），放在同一個 batch 的前面（讀得到它們），不多一次 D1。
  // 回傳 { cands, detailRows }：detailRows ＝讀到幾列內文計數（core 的 CPU 估計要算進去）。
  async candidates(board, round, ops = []) {
    const w = this.#writes(ops);
    const [s, d] = (await this.db.batch([...w, ...this.#candidateStmts(board, round)])).slice(w.length);
    return this.#merge(s, d, round);
  }

  // finish 用：（ops 的寫入、）candidates ＋ 這板上一輪頭條的 items，同一個 batch（一個 subrequest）。
  async finishData(board, round, ops = []) {
    const w = this.#writes(ops);
    const [s, d, h] = (
      await this.db.batch([
        ...w,
        ...this.#candidateStmts(board, round),
        this.db.prepare("SELECT items FROM headline WHERE board = ?1").bind(board),
      ])
    ).slice(w.length);
    const r = h.results[0];
    return { ...this.#merge(s, d, round), prev: r ? JSON.parse(r.items) : [] };
  }

  #candidateStmts(board, round) {
    return [
      this.db.prepare("SELECT rows FROM seen WHERE board = ?1 AND round = ?2 ORDER BY page").bind(board, round),
      this.db
        .prepare(
          "SELECT file, push, boo, arrow, detail_round AS detailRound, gone_round AS goneRound FROM detail WHERE board = ?1 AND file >= ?2",
        )
        .bind(board, detailFloor(round)),
    ];
  }

  #merge(s, d, round) {
    return {
      cands: mergeCandidates(
        s.results.map((r) => JSON.parse(r.rows)),
        d.results,
        round,
      ),
      detailRows: d.results.length,
    };
  }

  // hot 用，一次 D1 呼叫：24 小時內各板的最高人氣（popularity 表 slot > since 的紀錄，加上本輪列表 current：
  // { 板: 人氣 }，還沒寫進表）、紀錄裡最後一次的人氣，和上一輪頭條的第 N 篇（N ＝ headlineSize(最高人氣)）的分子和發文時間。
  // 頭條大小在 SQLite 裡算（跟 core.js headlineSize 同一條規則；人氣是整數，(人氣 + 50) / 100 是整數除法 ＝ 四捨五入），
  // 才能用 json_extract 只取那一篇，不把整個 items 傳回 Worker 解析（約 50 板 × 25 篇）。
  // 只回傳頭條大小 > 0 的板。回傳 [{ board, peak, last, num, posted }]：
  // last ＝紀錄裡最後一次的人氣（只有本輪列表上的板 ⇒ null）；上一輪頭條不到 N 篇或沒有頭條 ⇒ num、posted 是 null。
  async hotBoards(current, since) {
    const { results } = await this.db
      .prepare(
        `WITH cur AS (SELECT key AS board, value AS nuser FROM json_each(?1)),
              peak AS (
                SELECT board, max(nuser) AS peak FROM (
                  SELECT board, nuser FROM popularity WHERE slot > ?2 UNION ALL SELECT board, nuser FROM cur)
                GROUP BY board),
              -- SQLite：只有一個 max() 時，其他欄位取自 max 那一列 ⇒ 最後一次的人氣。
              last AS (SELECT board, nuser AS last, max(slot) FROM popularity WHERE slot > ?2 GROUP BY board),
              sized AS (
                SELECT board, peak, CASE WHEN peak >= 1000 THEN 25 ELSE (peak + 50) / 100 END AS size FROM peak)
         SELECT s.board AS board, s.peak AS peak, l.last AS last,
                json_extract(h.items, '$[' || (s.size - 1) || '].num') AS num,
                json_extract(h.items, '$[' || (s.size - 1) || '].posted') AS posted
           FROM sized AS s
           LEFT JOIN last AS l ON l.board = s.board
           LEFT JOIN headline AS h ON h.board = s.board AND json_array_length(h.items) >= s.size
          WHERE s.size > 0`,
      )
      .bind(JSON.stringify(current), since)
      .all();
    return results;
  }

  async headlines() {
    const { results } = await this.db.prepare("SELECT * FROM headline ORDER BY nuser DESC").all();
    return results.map((r) => ({ ...r, items: JSON.parse(r.items) }));
  }

  // 一個 batch 寫 ops（D1 的 batch 是一個 transaction）。token：寫 job 的條件是 lease 還是它（core.tick 的 lease）；
  // job 沒寫到（meta.changes 0）⇒ 回 { lost: true }。同一個 batch 的其他寫入照樣寫：都是 upsert／刪除，
  // 接手的 cron 會重做這些 task、寫一樣的結果。沒傳 token ⇒ 不檢查。
  async commit(ops, token) {
    const stmts = this.#writes(ops, token);
    if (!stmts.length) return { lost: false };
    const rs = await this.db.batch(stmts);
    const fenced = token !== undefined && ops.at(-1)?.type === "job";
    return { lost: fenced && rs.at(-1).meta.changes === 0 };
  }

  #writes(ops, token) {
    return ops.flatMap((op) => this.#stmts(op, token));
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
      case "detail":
        return [
          db
            .prepare(
              `INSERT INTO detail (board, file, push, boo, arrow, detail_round) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
               ON CONFLICT (board, file) DO UPDATE SET
                 push = excluded.push, boo = excluded.boo, arrow = excluded.arrow, detail_round = excluded.detail_round`,
            )
            .bind(op.board, op.file, op.counts.push, op.counts.boo, op.counts.arrow, op.round),
        ];
      case "gone":
        return [
          db
            .prepare(
              `INSERT INTO detail (board, file, gone_round) VALUES (?1, ?2, ?3)
               ON CONFLICT (board, file) DO UPDATE SET gone_round = excluded.gone_round`,
            )
            .bind(op.board, op.file, op.round),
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
      case "dropHeadline":
        return [db.prepare("DELETE FROM headline WHERE board = ?1").bind(op.board)];
      case "prune":
        return [
          // 本輪處理的板（keep）不刪：搜尋整個失敗的板頭條還是上一輪的（round 不是本輪）。
          db
            .prepare("DELETE FROM headline WHERE round <> ?1 AND board NOT IN (SELECT value FROM json_each(?2))")
            .bind(op.round, JSON.stringify(op.keep)),
          db.prepare("DELETE FROM popularity WHERE slot <= ?1").bind(op.historyBefore),
          // 頁數比上一輪少時，多出來的舊頁。
          db.prepare("DELETE FROM seen WHERE round <> ?1").bind(op.round),
          db
            .prepare("DELETE FROM detail WHERE max(coalesce(detail_round, 0), coalesce(gone_round, 0)) < ?1")
            .bind(op.detailBefore),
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
