// 測試用的 store：介面同 src/store.js 的 D1Store，資料放記憶體（表的形狀照 schema.sql）。
import { jobIdle } from "../src/store.js";
import { headlineSize, detailFloor } from "../src/core.js";

export class MemoryStore {
  constructor() {
    this.leaseUntil = 0;
    this.job = null;
    this.seen = new Map(); // `${board}/${page}` → { board, page, round, rows }
    this.boards = new Map(); // board → { round, v: { 檔名: [推, 噓, →, 哪一輪抓的, …] } }（detail_board）
    this.heads = new Map();
    this.popularity = new Map(); // `${board}/${slot}` → { board, slot, nuser }
    this.history = new Map(); // `${round}/${board}` → { round, board, v }
    this.jptt = new Map(); // `${round}/${part}` → { round, part, v }（history_jptt）
    this.dbSize = undefined; // readJob 回報的資料庫大小（bytes）
    this.commits = 0;
    this.calls = []; // 方法名，依呼叫順序
    this.written = []; // 寫進來的 op（commit，和 candidates／finishData 同一個 batch 寫的），依順序
  }
  async acquire(now, until, slot) {
    this.calls.push("acquire");
    if (jobIdle(this.job, slot)) return { status: "idle", interrupted: false };
    if (this.leaseUntil >= now) return { status: "busy", interrupted: false };
    // lease 不是 0 ⇒ 上一個持有者放的是 -1，或沒放就結束了（跟 D1Store 一樣）。
    const interrupted = this.leaseUntil !== 0;
    this.leaseUntil = until;
    return { status: "got", interrupted };
  }
  async release(token, to = 0) {
    this.calls.push("release");
    if (this.leaseUntil === token) this.leaseUntil = to;
  }
  async readJob(token) {
    this.calls.push("readJob");
    return { job: this.job && structuredClone(this.job), held: token === undefined || this.leaseUntil === token, size: this.dbSize };
  }
  async loadJob() {
    this.calls.push("loadJob");
    return this.job && structuredClone(this.job);
  }
  async candidates(board, round, ops = []) {
    this.#write(ops);
    this.calls.push("candidates");
    const pages = [...this.seen.values()]
      .filter((s) => s.board === board && s.round === round)
      .sort((a, b) => a.page - b.page)
      .map((s) => structuredClone(s.rows));
    const floor = detailFloor(round);
    const v = this.boards.get(board)?.v ?? {};
    return { pages, entries: structuredClone(Object.fromEntries(Object.entries(v).filter(([f]) => f >= floor))) };
  }
  async finishData(board, round, ops = []) {
    const c = await this.candidates(board, round, ops);
    this.calls.pop();
    this.calls.push("finishData");
    return { ...c, prev: this.heads.has(board) ? structuredClone(this.heads.get(board).items) : [] };
  }
  async hotBoards(current, since) {
    this.calls.push("hotBoards");
    const peak = new Map(Object.entries(current));
    const last = new Map();
    for (const p of [...this.popularity.values()].sort((a, b) => a.slot - b.slot)) {
      if (p.slot <= since) continue;
      peak.set(p.board, Math.max(peak.get(p.board) ?? -Infinity, p.nuser));
      last.set(p.board, p.nuser);
    }
    const out = [];
    for (const [board, max] of peak) {
      const n = headlineSize(max);
      if (n <= 0) continue;
      const it = this.heads.get(board)?.items[n - 1];
      out.push({ board, peak: max, last: last.get(board) ?? null, num: it?.num ?? null, posted: it?.posted ?? null });
    }
    return out;
  }
  async headlines() {
    this.calls.push("headlines");
    return [...this.heads.values()].sort((a, b) => b.nuser - a.nuser).map((h) => structuredClone(h));
  }
  // token：跟 D1Store 一樣，lease 不是 token 就不寫 job、回 lost（其他寫入照寫）。
  async commit(ops, token) {
    this.calls.push("commit");
    this.commits++;
    return { lost: this.#write(ops, token) };
  }
  #write(ops, token) {
    let lost = false;
    this.written.push(...ops);
    for (const op of ops) {
      if (op.type === "seen") {
        this.seen.set(`${op.board}/${op.page}`, { board: op.board, page: op.page, round: op.round, rows: structuredClone(op.rows) });
      } else if (op.type === "detailBoard") {
        this.boards.set(op.board, { round: op.round, v: structuredClone(op.entries) });
      } else if (op.type === "detailPatch") {
        const old = this.boards.get(op.board);
        this.boards.set(op.board, { round: Math.max(old?.round ?? op.round, op.round), v: { ...old?.v, ...structuredClone(op.entries) } });
      } else if (op.type === "headline") {
        const { type: _t, ...h } = op;
        // cls／title 沒有 ⇒ 沿用舊的（跟 D1Store 的 coalesce 一樣）
        const old = this.heads.get(op.board);
        this.heads.set(op.board, structuredClone({ ...h, cls: h.cls ?? old?.cls ?? null, title: h.title ?? old?.title ?? null }));
      } else if (op.type === "popularity") {
        for (const [board, nuser] of Object.entries(op.nuser)) this.popularity.set(`${board}/${op.slot}`, { board, slot: op.slot, nuser });
      } else if (op.type === "dropHeadline") {
        this.heads.delete(op.board);
      } else if (op.type === "prune") {
        for (const [b, h] of this.heads) if (h.round !== op.round && !op.keep.includes(b)) this.heads.delete(b);
        for (const [k, p] of this.popularity) if (p.slot <= op.historyBefore) this.popularity.delete(k);
        for (const [k, s] of this.seen) if (s.round !== op.round) this.seen.delete(k);
        for (const [b, d] of this.boards) if (d.round < op.detailBefore) this.boards.delete(b);
      } else if (op.type === "history") {
        this.history.set(`${op.round}/${op.board}`, { round: op.round, board: op.board, v: structuredClone(op.v) });
      } else if (op.type === "pruneRecords") {
        for (const m of [this.history, this.jptt]) for (const [k, r] of m) if (r.round < op.before) m.delete(k);
      } else if (op.type === "historyJptt") {
        this.jptt.set(`${op.round}/${op.part}`, { round: op.round, part: op.part, v: structuredClone(op.v) });
      } else if (op.type === "job") {
        if (token === undefined || this.leaseUntil === token) this.job = structuredClone(op.job);
        else lost = true;
      } else throw new Error(`unknown op ${op.type}`);
    }
    return lost;
  }
}
