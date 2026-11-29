// 測試用的 store：介面同 src/store.js 的 D1Store，資料放記憶體。
export class MemoryStore {
  constructor() {
    this.leaseUntil = 0;
    this.job = null;
    this.articles = new Map(); // `${board}/${file}` → row
    this.heads = new Map();
    this.commits = 0;
  }
  async acquire(now, until) {
    if (this.leaseUntil >= now) return false;
    this.leaseUntil = until;
    return true;
  }
  async release(until) {
    if (this.leaseUntil === until) this.leaseUntil = 0;
  }
  async loadJob() {
    return this.job && structuredClone(this.job);
  }
  async candidates(board, round) {
    return [...this.articles.values()]
      .filter((a) => a.board === board && a.seenRound === round)
      .map(({ board: _b, seenRound: _s, ...a }) => ({ ...a }));
  }
  async headline(board) {
    return this.heads.has(board) ? structuredClone(this.heads.get(board)) : null;
  }
  async headlines() {
    return [...this.heads.values()].sort((a, b) => b.nuser - a.nuser).map((h) => structuredClone(h));
  }
  async commit(ops) {
    this.commits++;
    for (const op of ops) {
      const key = (f) => `${op.board}/${f}`;
      if (op.type === "seen") {
        for (const r of op.rows) {
          const old = this.articles.get(key(r.file)) ?? { push: null, boo: null, arrow: null, detailRound: null };
          this.articles.set(key(r.file), { ...old, ...r, board: op.board, seenRound: op.round });
        }
      } else if (op.type === "detail") {
        Object.assign(this.articles.get(key(op.file)), { ...op.counts, detailRound: op.round });
      } else if (op.type === "gone") {
        this.articles.get(key(op.file)).seenRound = null;
      } else if (op.type === "headline") {
        const { type: _t, ...h } = op;
        this.heads.set(op.board, structuredClone(h));
      } else if (op.type === "dropHeadline") {
        this.heads.delete(op.board);
      } else if (op.type === "prune") {
        for (const [b, h] of this.heads) if (h.round !== op.round) this.heads.delete(b);
        for (const [k, a] of this.articles) if (a.posted < op.before) this.articles.delete(k);
      } else if (op.type === "job") {
        this.job = structuredClone(op.job);
      } else throw new Error(`unknown op ${op.type}`);
    }
  }
}
