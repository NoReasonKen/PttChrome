// core.js 的 store 介面在 D1 上的實作。schema 在 ../schema.sql。
// 每個方法都是一次 D1 呼叫（commit 用一個 db.batch），core.tick 依此計 subrequest 預算。

const ARTICLE_COLS =
  "file, title, author, posted, nrec, push, boo, arrow, detail_round AS detailRound";

export class D1Store {
  constructor(db) {
    this.db = db;
  }

  // 只有 lease 過期（until < now）才拿得到；D1 是強一致的，可以當鎖。
  async acquire(now, until) {
    const r = await this.db
      .prepare("UPDATE lease SET until = ?1 WHERE id = 1 AND until < ?2")
      .bind(until, now)
      .run();
    return r.meta.changes === 1;
  }

  async release(until) {
    await this.db.prepare("UPDATE lease SET until = 0 WHERE id = 1 AND until = ?1").bind(until).run();
  }

  async loadJob() {
    const r = await this.db.prepare("SELECT v FROM job WHERE id = 1").first();
    return r ? JSON.parse(r.v) : null;
  }

  async candidates(board, round) {
    const { results } = await this.db
      .prepare(`SELECT ${ARTICLE_COLS} FROM article WHERE board = ?1 AND seen_round = ?2`)
      .bind(board, round)
      .all();
    return results;
  }

  async headline(board) {
    const r = await this.db.prepare("SELECT * FROM headline WHERE board = ?1").bind(board).first();
    return r ? { ...r, items: JSON.parse(r.items) } : null;
  }

  async headlines() {
    const { results } = await this.db.prepare("SELECT * FROM headline ORDER BY nuser DESC").all();
    return results.map((r) => ({ ...r, items: JSON.parse(r.items) }));
  }

  async commit(ops) {
    const stmts = ops.flatMap((op) => this.#stmts(op));
    if (stmts.length) await this.db.batch(stmts);
  }

  #stmts(op) {
    const db = this.db;
    switch (op.type) {
      case "seen":
        return op.rows.map((r) =>
          db
            .prepare(
              `INSERT INTO article (board, file, title, author, posted, nrec, seen_round)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
               ON CONFLICT (board, file) DO UPDATE SET
                 title = excluded.title, author = excluded.author,
                 nrec = excluded.nrec, seen_round = excluded.seen_round`,
            )
            .bind(op.board, r.file, r.title, r.author, r.posted, r.nrec, op.round),
        );
      case "detail":
        return [
          db
            .prepare("UPDATE article SET push = ?3, boo = ?4, arrow = ?5, detail_round = ?6 WHERE board = ?1 AND file = ?2")
            .bind(op.board, op.file, op.counts.push, op.counts.boo, op.counts.arrow, op.round),
        ];
      case "gone":
        return [db.prepare("UPDATE article SET seen_round = NULL WHERE board = ?1 AND file = ?2").bind(op.board, op.file)];
      case "headline":
        return [
          db
            .prepare(
              `INSERT OR REPLACE INTO headline (board, nuser, size, cls, title, round, updated, items)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
            )
            .bind(op.board, op.nuser, op.size, op.cls ?? "", op.title ?? "", op.round, op.updated, JSON.stringify(op.items)),
        ];
      case "dropHeadline":
        return [db.prepare("DELETE FROM headline WHERE board = ?1").bind(op.board)];
      case "prune":
        return [
          db.prepare("DELETE FROM headline WHERE round <> ?1").bind(op.round),
          db.prepare("DELETE FROM article WHERE posted < ?1").bind(op.before),
        ];
      case "job":
        return [db.prepare("INSERT OR REPLACE INTO job (id, v) VALUES (1, ?1)").bind(JSON.stringify(op.job))];
      default:
        throw new Error(`unknown op ${op.type}`);
    }
  }
}
