// core.js 的 store 介面在 D1 上的實作。schema 在 ../schema.sql。
// 每個方法都是一次 D1 呼叫（commit、candidates、finishData、acquire 都用一個 db.batch；nthItems 是一個查詢），core.tick 依此計 subrequest 預算。
// tick 的收尾（最後一次 flush 和放 lease）用 commit 的 release 併成一次呼叫。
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

// 本輪（slot）已做完：跟 acquire 的 SQL 條件一致（finishedAt 不是 null 且 slot ≥ 本輪）。
export const jobIdle = (job, slot) => job?.finishedAt != null && job.slot >= slot;

export class D1Store {
  constructor(db) {
    this.db = db;
  }

  // 只有 lease 過期（until < now）才拿得到；D1 是強一致的，可以當鎖。
  // 本輪（slot）的 job 已做完 ⇒ 不拿 lease（UPDATE 不寫列）：一輪做完後每分鐘的 cron 都會走到這裡。
  // UPDATE 和讀 job 放在同一個 batch：一個 subrequest，讀到的是拿到 lease 之後的進度。
  // 回傳 { status, job, interrupted }：status 是 got（拿到 lease）／idle（本輪已做完，沒拿 lease）／busy（別的 child 拿著）。
  // interrupted：拿到的 lease 原本不是 0 ⇒ 上一個 child 沒呼叫 release 就結束了（被平台中止，例如超過 CPU 上限），
  // lease 是等它過期才拿到的。同一個 batch 先讀舊的 until（不多一個 subrequest），batch 裡的語句依序執行。
  async acquire(now, until, slot) {
    const [l, u, j] = await this.db.batch([
      this.db.prepare("SELECT until FROM lease WHERE id = 1"),
      this.db
        .prepare(
          `UPDATE lease SET until = ?1 WHERE id = 1 AND until < ?2 AND NOT EXISTS (
             SELECT 1 FROM job WHERE id = 1 AND json_extract(v, '$.finishedAt') IS NOT NULL AND json_extract(v, '$.slot') >= ?3)`,
        )
        .bind(until, now, slot),
      this.db.prepare("SELECT v FROM job WHERE id = 1"),
    ]);
    const r = j.results[0];
    const job = r ? JSON.parse(r.v) : null;
    const got = u.meta.changes === 1;
    return { status: got ? "got" : jobIdle(job, slot) ? "idle" : "busy", job, interrupted: got && l.results[0].until !== 0 };
  }

  // 只放自己的 lease（until 相同）：過期後被別的 child 拿走的不動。
  async release(until) {
    await this.#releaseStmt(until).run();
  }

  #releaseStmt(until) {
    return this.db.prepare("UPDATE lease SET until = 0 WHERE id = 1 AND until = ?1").bind(until);
  }

  async loadJob() {
    const r = await this.db.prepare("SELECT v FROM job WHERE id = 1").first();
    return r ? JSON.parse(r.v) : null;
  }

  // 一個 batch 讀本輪這板的搜尋頁和這板的內文計數，在 JS 合併（mergeCandidates）。
  // 回傳 { cands, detailRows }：detailRows ＝讀到幾列內文計數（core 的 CPU 估計要算進去）。
  async candidates(board, round) {
    const [s, d] = await this.db.batch(this.#candidateStmts(board, round));
    return this.#merge(s, d, round);
  }

  // finish 用：candidates ＋ 這板上一輪頭條的 items，同一個 batch（一個 subrequest）。
  async finishData(board, round) {
    const [s, d, h] = await this.db.batch([
      ...this.#candidateStmts(board, round),
      this.db.prepare("SELECT items FROM headline WHERE board = ?1").bind(board),
    ]);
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

  // hot 用：各板上一輪頭條第 N 篇的分子和發文時間（sizes：{ 板: N }，N 是本輪的頭條大小），全部板一次 D1 呼叫。
  // 在 SQLite 裡用 json_extract 取那一篇，不把整個 items 傳回 Worker 解析（約 50 板 × 25 篇）。
  // 上一輪頭條不到 N 篇的板不回傳。回傳 [{ board, num, posted }]。
  async nthItems(sizes) {
    const { results } = await this.db
      .prepare(
        `SELECT h.board AS board,
                json_extract(h.items, '$[' || (s.value - 1) || '].num') AS num,
                json_extract(h.items, '$[' || (s.value - 1) || '].posted') AS posted
           FROM json_each(?1) AS s JOIN headline AS h ON h.board = s.key
          WHERE json_array_length(h.items) >= s.value`,
      )
      .bind(JSON.stringify(sizes))
      .all();
    return results;
  }

  async headlines() {
    const { results } = await this.db.prepare("SELECT * FROM headline ORDER BY nuser DESC").all();
    return results.map((r) => ({ ...r, items: JSON.parse(r.items) }));
  }

  // release：同一個 batch 最後也放 lease（跟 release 一樣的條件），收尾只要一次 D1 呼叫。D1 的 batch 是一個
  // transaction：寫入和放 lease 一起成功或一起失敗（失敗時 tick 的 finally 再 release 一次）。
  async commit(ops, { release } = {}) {
    const stmts = ops.flatMap((op) => this.#stmts(op));
    if (release !== undefined) stmts.push(this.#releaseStmt(release));
    if (stmts.length) await this.db.batch(stmts);
  }

  #stmts(op) {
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
        return [
          db
            .prepare(
              `INSERT INTO headline (board, nuser, size, cls, title, round, updated, items)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
               ON CONFLICT (board) DO UPDATE SET
                 nuser = excluded.nuser, size = excluded.size, cls = excluded.cls, title = excluded.title,
                 round = excluded.round, updated = excluded.updated, items = excluded.items`,
            )
            .bind(op.board, op.nuser, op.size, op.cls ?? "", op.title ?? "", op.round, op.updated, JSON.stringify(op.items)),
        ];
      case "dropHeadline":
        return [db.prepare("DELETE FROM headline WHERE board = ?1").bind(op.board)];
      case "prune":
        return [
          db.prepare("DELETE FROM headline WHERE round <> ?1").bind(op.round),
          // 頁數比上一輪少時，多出來的舊頁。
          db.prepare("DELETE FROM seen WHERE round <> ?1").bind(op.round),
          db
            .prepare("DELETE FROM detail WHERE max(coalesce(detail_round, 0), coalesce(gone_round, 0)) < ?1")
            .bind(op.detailBefore),
        ];
      case "job":
        // json：tick 已經序列化過（順便記長度），不再做一次。
        return [db.prepare("INSERT OR REPLACE INTO job (id, v) VALUES (1, ?1)").bind(op.json ?? JSON.stringify(op.job))];
      default:
        throw new Error(`unknown op ${op.type}`);
    }
  }
}
