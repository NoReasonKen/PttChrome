// 測試用的 store：介面同 src/store.js 的 D1Store，資料放記憶體（表的形狀照 schema.sql）。
import { jobIdle } from "../src/store.js";
import { headlineSize, detailFloor, DAY_ROUNDS, ENTER_PEAK, STAY_PEAK } from "../src/core.js";

export class MemoryStore {
  // set：名單（board_set）上的板。
  constructor(set = ["Stock", "Small"]) {
    this.set = new Map(set.map((board) => [board, { title: null, since: 0, until: null }]));
    this.days = new Map(); // day → { rounds, last, peaks: { 板: 人氣 } }（popularity_day）
    this.reviews = new Map(); // month → 檢討結果（review）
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
  #members() {
    return [...this.set].filter(([, s]) => s.until === null).map(([board]) => board);
  }
  async hotBoards(current, since) {
    this.calls.push("hotBoards");
    const records = [...this.popularity.values()].filter((p) => p.slot > since).sort((a, b) => a.slot - b.slot);
    return this.#members().map((board) => {
      const mine = records.filter((p) => p.board === board).map((p) => p.nuser);
      const all = [...mine, ...(board in current ? [current[board]] : [])];
      const peak = all.length ? Math.max(...all) : null;
      const head = this.heads.get(board);
      const it = head?.items[(peak === null ? (head.size ?? 1) : headlineSize(peak)) - 1];
      return { board, peak, last: mine.at(-1) ?? null, size: head?.size ?? null, nuser: head?.nuser ?? null, num: it?.num ?? null, posted: it?.posted ?? null };
    });
  }
  async headlines() {
    this.calls.push("headlines");
    return this.#members()
      .map((board) => structuredClone(this.heads.get(board) ?? { board, nuser: 0, size: 0, cls: null, title: null, round: null, updated: null, items: [] }))
      .sort((a, b) => b.nuser - a.nuser || (a.board < b.board ? -1 : 1));
  }
  async retired() {
    return [...this.set].filter(([, s]) => s.until !== null).sort(([a, x], [b, y]) => y.until - x.until || (a < b ? -1 : 1)).map(([board, { title }]) => ({ board, title }));
  }
  async reviewData(month) {
    this.calls.push("reviewData");
    const days = [...this.days].filter(([day, d]) => day.startsWith(month) && d.rounds >= DAY_ROUNDS).map(([, d]) => d.peaks);
    const members = new Set(this.#members());
    const rows = [...new Set([...members, ...days.flatMap((d) => Object.keys(d))])].map((board) => {
      const peaks = days.filter((d) => board in d).map((d) => d[board]);
      return { board, member: members.has(board) ? 1 : 0, enter: peaks.filter((n) => n >= ENTER_PEAK).length, stay: peaks.filter((n) => n >= STAY_PEAK).length, top: Math.max(0, ...peaks) };
    });
    return { done: this.reviews.has(month), days: days.length, rows: rows.filter((r) => r.member || r.enter) };
  }
  async saveReview(v) {
    this.calls.push("saveReview");
    if (this.reviews.has(v.month)) return;
    this.reviews.set(v.month, structuredClone(v));
    if (v.state !== "applied") return;
    for (const { board } of v.out) Object.assign(this.set.get(board), { until: v.at, title: this.heads.get(board)?.title ?? this.set.get(board).title });
    for (const { board } of v.in) this.set.set(board, { title: this.set.get(board)?.title ?? null, since: v.at, until: null });
  }
  async latestReview() {
    return structuredClone(this.reviews.get([...this.reviews.keys()].sort().at(-1)) ?? null);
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
      } else if (op.type === "popularityDay") {
        const d = this.days.get(op.day) ?? { rounds: 0, last: -Infinity, peaks: {} };
        const peaks = { ...d.peaks };
        for (const [board, n] of Object.entries(op.peaks)) peaks[board] = Math.max(peaks[board] ?? 0, n);
        this.days.set(op.day, { rounds: d.rounds + (op.slot > d.last ? 1 : 0), last: Math.max(d.last, op.slot), peaks });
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
