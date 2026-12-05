// D1Store 的 SQL 在 miniflare 的本機 D1（workerd 裡的 SQLite）上跑：用 schema.sql 建表，
// 再用假 ptt.cc 跑整輪，結果要跟記憶體 store 一樣；順便數每種寫入的列數（meta.rows_written，
// 對應 D1 計費的 rows written；正式環境的計費是否完全一樣未驗證）。
import { describe, test, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { ROUND_SEC, REUSE_SEC } from "../src/core.js";
import { D1Store } from "../src/store.js";
import { MemoryStore } from "./memory-store.js";
import { T0, siteFor, fakePtt, clockSleep, runRound } from "./fixtures.js";

const TABLES = ["lease", "job", "article", "seen", "detail", "headline"];

let mf;
let raw;
beforeAll(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: { DB: "test" } }));
  raw = await mf.getD1Database("DB");
  const sql = readFileSync(new URL("../schema.sql", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => !l.startsWith("--"))
    .join("\n");
  for (const s of sql.split(";").map((s) => s.trim()).filter(Boolean)) await raw.prepare(s).run();
}, 60_000);
afterAll(() => mf?.dispose());
beforeEach(async () => {
  await raw.batch([...TABLES.map((t) => raw.prepare(`DELETE FROM ${t}`)), raw.prepare("INSERT INTO lease (id, until) VALUES (1, 0)")]);
});

// 包一層 D1：依 SQL 開頭（「INSERT INTO seen」「UPDATE lease」「DELETE FROM detail」…）累計 rows_written，
// calls 數 D1 呼叫（subrequest：一個 batch 算 1 次）。job 的寫入是「INSERT OR REPLACE」。
function metered(db) {
  const written = {};
  const m = { written, calls: 0 };
  const add = (sql, r) => {
    const k = sql.trim().split(/\s+/).slice(0, 3).join(" ").replace(/^UPDATE (\w+) SET$/, "UPDATE $1");
    if (r.meta.rows_written) written[k] = (written[k] ?? 0) + r.meta.rows_written;
  };
  const wrap = (sql, stmt) => ({
    sql,
    stmt,
    bind: (...a) => wrap(sql, stmt.bind(...a)),
    run: async () => {
      m.calls++;
      const r = await stmt.run();
      add(sql, r);
      return r;
    },
    first: () => (m.calls++, stmt.first()),
    all: () => (m.calls++, stmt.all()),
  });
  return Object.assign(m, {
    prepare: (sql) => wrap(sql, db.prepare(sql)),
    batch: async (ss) => {
      m.calls++;
      const rs = await db.batch(ss.map((s) => s.stmt));
      rs.forEach((r, i) => add(ss[i].sql, r));
      return rs;
    },
  });
}

// 跑一輪並數寫入：回傳 { written, ticks, commits }。
async function meteredRound(cs) {
  const db = metered(raw);
  const store = new D1Store(db);
  let commits = 0;
  const commit = store.commit.bind(store);
  store.commit = (ops) => (commits++, commit(ops));
  const results = await runRound(store, fakePtt(siteFor()), cs);
  return { written: db.written, ticks: results.length, commits };
}

const json = (v) => JSON.parse(JSON.stringify(v));

describe("D1Store（本機 D1）", () => {
  test("兩輪的頭條都跟記憶體 store 一樣", async () => {
    const d1 = new D1Store(raw);
    const mem = new MemoryStore();
    const a = clockSleep(T0);
    const b = clockSleep(T0);
    for (let i = 0; i < 2; i++) {
      await runRound(d1, fakePtt(siteFor()), a);
      await runRound(mem, fakePtt(siteFor()), b);
      const heads = await d1.headlines();
      expect(heads.map((h) => h.board)).toEqual(["Stock", "Small"]);
      expect(heads.map((h) => h.items)).toEqual(json((await mem.headlines()).map((h) => h.items)));
      a.advance(ROUND_SEC * 1000);
      b.advance(ROUND_SEC * 1000);
    }
  }, 30_000);

  test("每種寫入的列數：搜尋一頁一列、內文一篇一列、lease 每個 tick 兩列；第二輪起都是原地更新", async () => {
    const cs = clockSleep(T0);
    // 第一輪：表是空的，seen／headline 插新列各算 2（表＋主鍵索引），detail 是 WITHOUT ROWID 只算 1。
    const r1 = await meteredRound(cs);
    expect(r1.written).toEqual({
      "UPDATE lease": 2 * r1.ticks,
      "INSERT OR REPLACE": r1.commits, // job：每次 flush 一列
      "INSERT INTO seen": 3 * 2, // Stock 兩頁、Small 一頁
      "INSERT INTO detail": 5,
      "INSERT INTO headline": 2 * 2,
    });
    // 第二輪（30 分鐘後）：同樣的頁、同樣的板 ⇒ 都是更新既有列，各 1。
    // 「二十小時」那篇超過 6 小時、內文 1 小時內抓過 ⇒ 不重抓，只抓 4 篇。prune 沒有要刪的。
    cs.advance(ROUND_SEC * 1000);
    const r2 = await meteredRound(cs);
    expect(r2.written).toEqual({
      "UPDATE lease": 2 * r2.ticks,
      "INSERT OR REPLACE": r2.commits,
      "INSERT INTO seen": 3,
      "INSERT INTO detail": 4,
      "INSERT INTO headline": 2,
    });
  }, 30_000);

  test("下一輪重搜同一頁是原地更新（1 列）；跨頁重複只算一次、本輪 404 的不算", async () => {
    const store = new D1Store(raw);
    const round = 1_800_000_000;
    const row = (f, nrec) => ({ file: f, title: `t${nrec}`, author: "u", posted: round - 60, nrec });
    await store.commit([
      { type: "seen", board: "S", page: 1, round: round - ROUND_SEC, rows: [row("old", 11)] },
      { type: "detail", board: "S", file: "b", round: round - ROUND_SEC, counts: { push: 9, boo: 1, arrow: 2 } },
    ]);
    const db = metered(raw);
    const s = new D1Store(db);
    await s.commit([{ type: "seen", board: "S", page: 1, round, rows: [row("a", 20), row("b", 30)] }]);
    expect(db.written).toEqual({ "INSERT INTO seen": 1 });
    await s.commit([
      { type: "seen", board: "S", page: 2, round, rows: [row("b", 31), row("c", 40)] },
      { type: "gone", board: "S", file: "c", round },
      { type: "seen", board: "T", page: 1, round, rows: [row("x", 12)] },
    ]);
    expect(await s.candidates("S", round)).toEqual([
      { file: "a", title: "t20", author: "u", posted: round - 60, nrec: 20, push: null, boo: null, arrow: null, detailRound: null },
      { file: "b", title: "t31", author: "u", posted: round - 60, nrec: 31, push: 9, boo: 1, arrow: 2, detailRound: round - ROUND_SEC },
    ]);
    expect(await s.candidates("S", round - ROUND_SEC)).toEqual([]); // 第 1 頁已被本輪蓋掉
    expect((await s.candidates("T", round)).map((c) => c.file)).toEqual(["x"]);
    expect((await raw.prepare("SELECT count(*) AS n FROM seen").first()).n).toBe(3);
  });

  test("prune：刪別輪的搜尋頁、別輪的頭條、超過 REUSE_SEC 的內文計數", async () => {
    const store = new D1Store(raw);
    const round = 1_800_000_000;
    const counts = { push: 1, boo: 0, arrow: 0 };
    await store.commit([
      { type: "seen", board: "S", page: 1, round, rows: [] },
      { type: "seen", board: "S", page: 2, round: round - ROUND_SEC, rows: [] },
      { type: "detail", board: "S", file: "keep", round: round - REUSE_SEC, counts },
      { type: "detail", board: "S", file: "old", round: round - REUSE_SEC - ROUND_SEC, counts },
      { type: "gone", board: "S", file: "gone-now", round },
      { type: "gone", board: "S", file: "gone-old", round: round - 2 * REUSE_SEC },
      { type: "headline", board: "S", nuser: 1, size: 1, round, updated: round, items: [] },
      { type: "headline", board: "T", nuser: 1, size: 1, round: round - ROUND_SEC, updated: round, items: [] },
    ]);
    const db = metered(raw);
    await new D1Store(db).commit([{ type: "prune", round, detailBefore: round - REUSE_SEC }]);
    expect(db.written).toEqual({ "DELETE FROM headline": 1, "DELETE FROM seen": 1, "DELETE FROM detail": 2 });
    const all = async (sql) => (await raw.prepare(sql).all()).results;
    expect(await all("SELECT board, page FROM seen")).toEqual([{ board: "S", page: 1 }]);
    expect(await all("SELECT file FROM detail ORDER BY file")).toEqual([{ file: "gone-now" }, { file: "keep" }]);
    expect(await all("SELECT board FROM headline")).toEqual([{ board: "S" }]);
  });
});
