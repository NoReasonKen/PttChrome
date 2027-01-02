// D1Store 的 SQL 在 miniflare 的本機 D1（workerd 裡的 SQLite）上跑：用 schema.sql 建表，
// 再用假 ptt.cc 跑整輪，結果要跟記憶體 store 一樣；順便數每種寫入的列數（meta.rows_written，
// 對應 D1 計費的 rows written；正式環境的計費是否完全一樣未驗證）。
import { describe, test, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { tick, runTick, cronMinute, headlineSize, ROUND_SEC, DETAIL_KEEP_SEC, WINDOW_SEC, RELEASED_AFTER_KILL, RECORD_KEEP_SEC, urlId } from "../src/core.js";
import { D1Store } from "../src/store.js";
import { MemoryStore } from "./memory-store.js";
import { T0, siteFor, fakePtt, previewHtml, clockSleep, runRound, coverStory } from "./fixtures.js";

const TABLES = ["lease", "job", "seen", "detail_board", "headline", "popularity", "history", "history_jptt", "board_set", "popularity_day", "review"];

let mf;
let raw;
// SQL 檔的每個語句依序跑一次（部署時的 d1 execute --file）。
async function applySchema(file = "schema.sql") {
  const sql = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => !l.startsWith("--"))
    .join("\n");
  for (const s of sql.split(";").map((s) => s.trim()).filter(Boolean)) await raw.prepare(s).run();
}
beforeAll(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: { DB: "test" } }));
  raw = await mf.getD1Database("DB");
  await applySchema();
}, 60_000);
afterAll(() => mf?.dispose());
// 清空全部的表，名單是 set。
const reset = (set = ["Stock", "Small"]) =>
  raw.batch([
    ...TABLES.map((t) => raw.prepare(`DELETE FROM ${t}`)),
    raw.prepare("INSERT INTO lease (id, until) VALUES (1, 0)"),
    raw.prepare("INSERT INTO board_set (board, since) SELECT value, 0 FROM json_each(?1)").bind(JSON.stringify(set)),
  ]);
beforeEach(() => reset());

// 包一層 D1：依 SQL 開頭（「INSERT INTO seen」「UPDATE lease」「DELETE FROM seen」…）累計 rows_written，
// calls 數 D1 呼叫（subrequest：一個 batch 算 1 次）。job 的寫入：cron 的 child 是「INSERT INTO job」（以 lease 為條件），
// 不傳 lease 的 tick（測試的 runRound）是「INSERT OR REPLACE」。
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

// 照正式環境跑一輪（每分鐘一個 cronMinute，child 是 runTick）並數寫入：回傳 { written, minutes, commits }。
async function meteredRound(cs, ptt = fakePtt(siteFor())) {
  const db = metered(raw);
  const store = new D1Store(db);
  let commits = 0;
  const commit = store.commit.bind(store);
  store.commit = (ops, token) => (commits++, commit(ops, token));
  const run = (cpuBudgetMs, first, lease) =>
    runTick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first, lease: lease.token, careful: lease.careful });
  for (let minutes = 1; minutes <= 50; minutes++) {
    const m = await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep });
    if (m.results.at(-1)?.finished) return { written: db.written, minutes, commits };
    cs.advance(60_000);
  }
  throw new Error("一輪跑不完");
}

const json = (v) => JSON.parse(JSON.stringify(v));
const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;

describe("D1Store（本機 D1）", () => {
  const historyRows = async () =>
    (await raw.prepare("SELECT round, board, v FROM history ORDER BY round, board").all()).results.map((r) => ({ ...r, v: JSON.parse(r.v) }));
  const memHistory = (mem) => json([...mem.history.values()].sort((a, b) => a.round - b.round || (a.board < b.board ? -1 : 1)));

  test("兩輪的頭條和每輪紀錄都跟記憶體 store 一樣", async () => {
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
      expect(await historyRows()).toHaveLength(2 * (i + 1));
      expect(await historyRows()).toEqual(memHistory(mem));
      a.advance(ROUND_SEC * 1000);
      b.advance(ROUND_SEC * 1000);
    }
  }, 30_000);

  test("每種寫入的列數：搜尋一頁一列、內文計數一板一列、lease 每分鐘兩列（parent 拿、放）；第二輪起都是原地更新", async () => {
    const cs = clockSleep(T0);
    // 第一輪：表是空的，seen／headline 插新列各算 2（表＋主鍵索引），detail_board 是 WITHOUT ROWID 只算 1。
    // 內文計數：抓到的先放在 job，每板 finish 時寫一列（Stock 抓 4 篇、Small 1 篇 ⇒ 2 列，以前一篇一列是 5 列）。
    const r1 = await meteredRound(cs);
    expect(r1.written).toEqual({
      "UPDATE lease": 2 * r1.minutes,
      "INSERT INTO job": r1.commits, // job：每次 flush 一列（INTEGER 主鍵，插入、更新都 1 列）
      "INSERT INTO seen": 3 * 2, // Stock 兩頁、Small 一頁
      "INSERT INTO detail_board": 2,
      "INSERT INTO headline": 2 * 2,
      "INSERT INTO history": 2, // 每輪紀錄：每板一列（WITHOUT ROWID，插新列只算 1）
      "INSERT INTO popularity": 2, // 名單上的板一板一列（WITHOUT ROWID，插新列也只算 1）；Tiny 不在名單上，不記
      "INSERT INTO popularity_day": 1, // 每輪一列（當天各板的最高人氣）
    });
    // 第二輪（30 分鐘後）：同樣的頁、同樣的板 ⇒ 都是更新既有列，各 1。
    // Small（頭條 1 篇）上一輪有第 1 篇 ⇒ 門檻 2–11，多一段 recommend:2 的搜尋：它的第一頁（頁碼 101）是新列（2）。
    // Stock 上一輪不到 25 篇 ⇒ 門檻都是 2，只有一段。
    // 「二十小時」那篇 18 小時以上、上一輪才抓過（間隔 120 分鐘）⇒ 不重抓，只抓 4 篇（兩板都有）⇒ 每板 1 列。
    // prune 沒有要刪的。
    cs.advance(ROUND_SEC * 1000);
    const r2 = await meteredRound(cs);
    expect(r2.written).toEqual({
      "UPDATE lease": 2 * r2.minutes,
      "INSERT INTO job": r2.commits,
      "INSERT INTO seen": 3 + 2,
      "INSERT INTO detail_board": 2,
      "INSERT INTO headline": 2,
      "INSERT INTO history": 2,
      "INSERT INTO popularity_day": 1,
      "INSERT INTO popularity": 2, // 新的一輪是新列；24 小時前的紀錄還沒有，prune 沒有要刪的
    });
  }, 30_000);

  test("做完一輪後每分鐘的 cron 不寫 D1，只有 acquire 1 次 D1 呼叫、不叫 child", async () => {
    const cs = clockSleep(T0);
    await runRound(new D1Store(raw), fakePtt(siteFor()), cs);
    cs.advance(60_000);
    const db = metered(raw);
    const m = await cronMinute({ store: new D1Store(db), run: () => { throw new Error("不該叫 child"); }, clock: cs.clock, sleep: cs.sleep });
    expect(m.status).toBe("idle");
    expect(db.written).toEqual({});
    expect(db.calls).toBe(1);
  }, 30_000);

  test("工作中的 child 至少 2 次 D1 呼叫（讀 job＋最後的 flush），不碰 lease；其餘是 flush／讀取", async () => {
    const lease = T0 + 90_000;
    await raw.prepare("UPDATE lease SET until = ?1 WHERE id = 1").bind(lease).run();
    const db = metered(raw);
    // 預算 0 ⇒ 只做 hot：讀 job 和 lease、讀人氣紀錄和上一輪頭條的第 N 篇（hotBoards）、最後的 flush（本輪人氣在同一個 batch）
    const r = await tick({ fetch: fakePtt(siteFor()).fetch, store: new D1Store(db), ...clockSleep(T0), cpuBudgetMs: 0, lease });
    expect(r.tasks).toBe(1);
    expect(r.storeCalls).toBe(3);
    expect(db.calls).toBe(3);
    expect(db.written).toEqual({ "INSERT INTO job": 1, "INSERT INTO popularity": 2, "INSERT INTO popularity_day": 1 });
    expect((await raw.prepare("SELECT until FROM lease WHERE id = 1").first()).until).toBe(lease);
  }, 30_000);

  test("job 的寫入以 lease 為條件：lease 還是 token 才寫（更新 1 列）；不是 ⇒ lost、job 不動，同一個 batch 的其他寫入照做", async () => {
    const db = metered(raw);
    const store = new D1Store(db);
    await raw.prepare("UPDATE lease SET until = 5000 WHERE id = 1").run();
    const size = expect.any(Number); // meta.size_after
    expect(await store.readJob(5000)).toEqual({ job: null, held: true, size });
    expect(await store.commit([{ type: "job", job: { slot: 1, queue: [] } }], 5000)).toEqual({ lost: false });
    expect(await store.commit([{ type: "job", job: { slot: 2, queue: [] } }], 5000)).toEqual({ lost: false });
    expect(db.written).toEqual({ "INSERT INTO job": 2 });
    expect(await store.readJob(5000)).toEqual({ job: { slot: 2, queue: [] }, held: true, size });
    // 過期後被下一個 cron 拿走（until 不同）
    await raw.prepare("UPDATE lease SET until = 7000 WHERE id = 1").run();
    expect(await store.readJob(5000)).toEqual({ job: { slot: 2, queue: [] }, held: false, size });
    const seen = { type: "seen", board: "S", page: 1, round: 1, rows: [] };
    expect(await store.commit([seen, { type: "job", job: { slot: 3, queue: [] } }], 5000)).toEqual({ lost: true });
    expect(await store.loadJob()).toEqual({ slot: 2, queue: [] });
    expect(await raw.prepare("SELECT count(*) AS n FROM seen").first()).toEqual({ n: 1 });
    // 沒有 token ⇒ 不檢查（測試、本機模擬）；沒東西要寫 ⇒ 不呼叫 D1
    expect(await store.readJob()).toMatchObject({ held: true });
    expect(await store.commit([{ type: "job", job: { slot: 4, queue: [] } }])).toEqual({ lost: false });
    expect(await store.loadJob()).toEqual({ slot: 4, queue: [] });
    const calls = db.calls;
    expect(await store.commit([], 5000)).toEqual({ lost: false });
    expect(db.calls).toBe(calls);
  }, 30_000);

  test("pick／finish 的讀取帶著還沒寫的 ops：同一個 batch 先寫再讀（讀得到），一次 D1 呼叫", async () => {
    const db = metered(raw);
    const store = new D1Store(db);
    const round = 1_800_000_000;
    const row = { file: `M.${round - 60}.A.ABC`, title: "t", author: "u", posted: round - 60, nrec: 5 };
    const ops = [{ type: "seen", board: "S", page: 1, round, rows: [row] }];
    expect((await store.candidates("S", round, ops)).pages).toEqual([[row]]);
    expect((await store.finishData("S", round, [{ ...ops[0], page: 2 }])).pages).toEqual([[row], [row]]);
    expect(db.calls).toBe(2);
    expect(db.written).toEqual({ "INSERT INTO seen": 4 });
  }, 30_000);

  test("下一輪重搜同一頁是原地更新（1 列）；candidates 回本輪這板的各頁（依頁碼）和這板的內文計數", async () => {
    const store = new D1Store(raw);
    const round = 1_800_000_000;
    const row = (f, nrec) => ({ file: f, title: `t${nrec}`, author: "u", posted: round - 60, nrec });
    await store.commit([
      { type: "seen", board: "S", page: 1, round: round - ROUND_SEC, rows: [row("old", 11)] },
      { type: "detailBoard", board: "S", round: round - ROUND_SEC, entries: { b: [9, 1, 2, round - ROUND_SEC] } },
    ]);
    const db = metered(raw);
    const s = new D1Store(db);
    await s.commit([{ type: "seen", board: "S", page: 1, round, rows: [row("a", 20), row("b", 30)] }]);
    expect(db.written).toEqual({ "INSERT INTO seen": 1 });
    await s.commit([
      { type: "seen", board: "S", page: 2, round, rows: [row("b", 31), row("c", 40)] },
      { type: "seen", board: "T", page: 1, round, rows: [row("x", 12)] },
    ]);
    expect(await s.candidates("S", round)).toEqual({
      pages: [
        [row("a", 20), row("b", 30)],
        [row("b", 31), row("c", 40)],
      ],
      entries: { b: [9, 1, 2, round - ROUND_SEC] },
    });
    expect((await s.candidates("S", round - ROUND_SEC)).pages).toEqual([]); // 第 1 頁已被本輪蓋掉
    expect(await s.candidates("T", round)).toEqual({ pages: [[row("x", 12)]], entries: {} });
    expect((await raw.prepare("SELECT count(*) AS n FROM seen").first()).n).toBe(3);
  });

  test("finishData：一次 D1 呼叫讀 candidates 和上一輪頭條的 items", async () => {
    const store = new D1Store(raw);
    const round = 1_800_000_000;
    const row = { file: "a", title: "t", author: "u", posted: round - 60, nrec: 20 };
    const items = [{ file: "old", title: "舊", posted: round - 90_000, num: 50, rank: 1 }];
    await store.commit([
      { type: "seen", board: "S", page: 1, round, rows: [row] },
      { type: "headline", board: "S", nuser: 100, size: 1, round: round - ROUND_SEC, updated: round - ROUND_SEC, items },
    ]);
    const db = metered(raw);
    const s = new D1Store(db);
    expect(await s.finishData("S", round)).toEqual({ ...(await store.candidates("S", round)), prev: items });
    expect(db.calls).toBe(1);
    expect(await s.finishData("T", round)).toEqual({ pages: [], entries: {}, prev: [] });
  });

  test("hotBoards：一次 D1 呼叫讀名單上每一板 24 小時內（含本輪列表）的最高人氣、最後一次的人氣、上一輪頭條的大小和第 N 篇；跟記憶體 store 一樣", async () => {
    const set = ["Aged", "Dawn", "Fresh", "Gone", "New", "Night", "Short"];
    await reset(set);
    const round = 1_800_000_000;
    const since = round - 24 * 3600;
    const item = (k) => ({ file: `f${k}`, title: "t", posted: round - k * 600, num: 100 - k, rank: k });
    const head = (board, n) => ({ type: "headline", board, nuser: 100, size: n, round: round - ROUND_SEC, updated: round, items: Array.from({ length: n }, (_, i) => item(i + 1)) });
    const pop = (slot, nuser) => ({ type: "popularity", slot, nuser });
    const ops = [
      head("Dawn", 25),
      head("Short", 3),
      head("Gone", 4),
      head("Aged", 9),
      head("Night", 2),
      head("Out", 5),
      // Dawn：6 小時前 1200（25 篇）、1 小時前 400；Gone：本輪不在列表上，最後一次 420；
      // Aged：剛好 24 小時前（不算）900；Night：都不到 50；Out：不在名單上。
      pop(round - 6 * 3600, { Dawn: 1200, Gone: 380 }),
      pop(round - 3600, { Dawn: 400, Gone: 420, Short: 260, Night: 49, Out: 900 }),
      pop(since, { Aged: 900 }),
    ];
    const d1 = new D1Store(raw);
    const mem = new MemoryStore(set);
    await d1.commit(ops);
    await mem.commit(ops);
    const current = { Dawn: 300, Short: 2500, Fresh: 140, Night: 30, Tiny: 30 };
    const db = metered(raw);
    const got = await new D1Store(db).hotBoards(current, since);
    expect(db.calls).toBe(1);
    const byBoard = (rs) => Object.fromEntries(rs.map((r) => [r.board, [r.peak, r.last, r.size, r.num, r.posted]]));
    expect(byBoard(got)).toEqual({
      Dawn: [1200, 400, 25, 75, round - 25 * 600], // 頭條大小看最高人氣 ⇒ 第 25 篇
      Short: [2500, 260, 3, null, null], // 本輪 2500 ⇒ 25 篇，上一輪頭條只有 3 篇
      Gone: [420, 420, 4, 96, round - 4 * 600], // 不在列表上：最後一次 420 ⇒ 4 篇
      Fresh: [140, null, null, null, null], // 只有本輪列表：沒有紀錄、沒有頭條
      Aged: [null, null, 9, 91, round - 9 * 600], // 24 小時內沒有紀錄 ⇒ 照上一輪的大小
      New: [null, null, null, null, null],
      Night: [49, 49, 2, 99, round - 600], // 不到 50 ⇒ 1 篇
    });
    const sorted = (rs) => [...rs].sort((a, b) => (a.board < b.board ? -1 : 1));
    expect(sorted(got)).toEqual(sorted(await mem.hotBoards(current, since)));
    // 沒有本輪列表（hotboards.html 失敗）：還是名單上的每一板
    expect(sorted(await d1.hotBoards({}, since))).toEqual(sorted(await mem.hotBoards({}, since)));
    expect((await d1.hotBoards({}, round)).map((r) => [r.board, r.peak]).sort()).toEqual(set.map((b) => [b, null]));
  });

  test("hotBoards 在 SQLite 裡算的頭條大小跟 headlineSize 一樣（人氣 0–2000）", async () => {
    // 每板的上一輪頭條 25 篇、第 k 篇的分子 ＝ k ⇒ 取到的分子就是 SQL 算的頭條大小。
    const items = JSON.stringify(Array.from({ length: 25 }, (_, i) => ({ num: i + 1, posted: 1 })));
    const current = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`B${i}`, i]));
    await reset(Object.keys(current));
    await raw
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
         INSERT INTO headline (board, nuser, size, round, updated, items) SELECT 'B' || i, i, 1, 1, 1, ?1 FROM n`,
      )
      .bind(items)
      .run();
    const got = await new D1Store(raw).hotBoards(current, 0);
    expect(got).toHaveLength(2001);
    for (const r of got) expect([r.board, r.num]).toEqual([r.board, headlineSize(r.peak)]);
  }, 30_000);

  test("headlines 是名單上的每一板：沒有頭條的 items 是空的，不在名單上的不列；跟記憶體 store 一樣", async () => {
    const set = ["Busy", "Empty", "New"];
    await reset(set);
    const head = (board, nuser, items) => ({ type: "headline", board, nuser, size: 2, cls: null, title: `◎${board}`, round: 1, updated: 5, items });
    const ops = [head("Empty", 70, []), head("Busy", 900, [{ file: "f", num: 1, rank: 1 }]), head("Out", 5000, [{ file: "g", num: 1, rank: 1 }])];
    const mem = new MemoryStore(set);
    const d1 = new D1Store(raw);
    await Promise.all([mem.commit(ops), d1.commit(ops)]);
    const got = await d1.headlines();
    expect(got.map((h) => [h.board, h.title, h.nuser, h.updated, h.items.length])).toEqual([["Busy", "◎Busy", 900, 5, 1], ["Empty", "◎Empty", 70, 5, 0], ["New", null, 0, null, 0]]);
    expect(got).toEqual(await mem.headlines());
  });

  const days = async () => (await raw.prepare("SELECT day, rounds, last, peaks FROM popularity_day ORDER BY day").all()).results.map((r) => ({ ...r, peaks: JSON.parse(r.peaks) }));
  const memDays = (mem) => [...mem.days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, d]) => ({ day, ...d }));

  test("popularity_day：一天一列，各板取最高的；同一輪重寫不多算一輪；每次寫 1 列；跟記憶體 store 一樣", async () => {
    const op = (day, slot, peaks) => ({ type: "popularityDay", day, slot, peaks });
    const ops = [
      op("2027-01-05", 1800, { Stock: 900, "Home-Sale": 60 }),
      op("2027-01-05", 3600, { Stock: 700, AI: 40 }),
      op("2027-01-05", 3600, { Stock: 700, AI: 40 }), // 重做
      op("2027-01-05", 1800, { Stock: 900, "Home-Sale": 60 }), // 更早的一輪晚到
      op("2027-01-06", 90000, { Stock: 800 }),
    ];
    const db = metered(raw);
    const mem = new MemoryStore();
    for (const o of ops) {
      await new D1Store(db).commit([o]);
      await mem.commit([o]);
    }
    expect(await days()).toEqual([
      { day: "2027-01-05", rounds: 2, last: 3600, peaks: { Stock: 900, "Home-Sale": 60, AI: 40 } },
      { day: "2027-01-06", rounds: 1, last: 90000, peaks: { Stock: 800 } },
    ]);
    expect(await days()).toEqual(memDays(mem));
    expect(db.written).toEqual({ "INSERT INTO popularity_day": ops.length });
  });

  test("重做、被中止的 hot 不會把一輪算成兩輪：最高人氣和人氣紀錄、job 在同一個 batch", async () => {
    const lease = T0 + 90_000;
    const at = { clock: () => T0, sleep: async () => {} };
    await raw.prepare("UPDATE lease SET until = ?1 WHERE id = 1").bind(lease).run();
    const site = fakePtt(siteFor());
    const hot = (store) => tick({ fetch: site.fetch, store, ...at, cpuBudgetMs: 0, lease });
    // 寫入整批失敗（D1 中斷）⇒ 三樣都沒寫。
    const broken = { prepare: (sql) => raw.prepare(sql), batch: (ss) => raw.batch([...ss, raw.prepare("INSERT INTO lease (id, until) VALUES (1, 0)")]) };
    await expect(hot(new D1Store(broken))).rejects.toThrow();
    const count = async (t) => (await raw.prepare(`SELECT count(*) AS n FROM ${t}`).first()).n;
    expect([await count("popularity_day"), await count("popularity"), await count("job")]).toEqual([0, 0, 0]);
    // 寫完了，但回應沒有回到 child；job 又被換回做 hot 之前的（接手的 child 重做）。
    await hot(new D1Store(raw));
    await raw.prepare("DELETE FROM job").run();
    await hot(new D1Store(raw));
    expect(await days()).toEqual([{ day: "2026-11-29", rounds: 1, last: SLOT, peaks: { Stock: 4437, Small: 140, Tiny: 30 } }]);
  });

  test("台灣時間 23:30 和 00:00 的兩輪記在不同的日子；hotboards.html 失敗的一輪不算", async () => {
    const cs = clockSleep(Date.UTC(2026, 10, 29, 15, 30, 30));
    const bad = { fetch: async (u, init) => (String(u).endsWith("hotboards.html") ? new Response("x", { status: 500 }) : fakePtt(siteFor()).fetch(u, init)) };
    for (const ptt of [fakePtt(siteFor()), fakePtt(siteFor()), bad]) {
      const slot = Math.floor(cs.clock() / 1000 / ROUND_SEC) * ROUND_SEC;
      await runRound(new D1Store(raw), ptt, cs);
      cs.advance((slot + ROUND_SEC) * 1000 + 30_000 - cs.clock());
    }
    expect((await days()).map((d) => [d.day, d.rounds])).toEqual([["2026-11-29", 1], ["2026-11-30", 1]]);
  }, 30_000);

  describe("每月檢討", () => {
    const MONTH = "2027-01";
    const FEB1 = Date.UTC(2027, 0, 31, 16, 0, 30);
    const day = (d, rounds, peaks, ym = MONTH) => [`${ym}-${String(d).padStart(2, "0")}`, rounds, peaks];
    const write = (mem, rows) => {
      for (const [d, rounds, peaks] of rows) mem.days.set(d, { rounds, last: 0, peaks });
      return raw.batch(rows.map(([d, rounds, peaks]) => raw.prepare("INSERT INTO popularity_day VALUES (?1, ?2, 0, ?3)").bind(d, rounds, JSON.stringify(peaks))));
    };
    const setRows = async () => (await raw.prepare("SELECT board, title, since, until FROM board_set ORDER BY board").all()).results;
    const memSet = (mem) => [...mem.set].sort(([a], [b]) => (a < b ? -1 : 1)).map(([board, x]) => ({ board, ...x }));
    const byBoard = (d) => ({ ...d, rows: [...d.rows].sort((a, b) => (a.board < b.board ? -1 : 1)) });

    test("reviewData：只看這個月、讀到列表 40 輪以上的日子；名單上的每一板和有一天到 60 的板；一次 D1 呼叫；跟記憶體 store 一樣", async () => {
      const mem = new MemoryStore();
      await write(mem, [
        day(31, 48, { Hot: 900 }, "2026-12"),
        day(1, 40, { Stock: 900, Small: 50, Hot: 60, Warm: 59 }),
        day(2, 39, { Stock: 900, Small: 900, Hot: 900, Warm: 900 }),
        day(31, 48, { Stock: 800, Small: 49, Hot: 59 }),
        day(1, 48, { Hot: 900 }, "2027-02"),
      ]);
      const db = metered(raw);
      const got = byBoard(await new D1Store(db).reviewData(MONTH));
      expect(db.calls).toBe(1);
      expect(got).toEqual({
        done: false,
        days: 2,
        rows: [
          { board: "Hot", member: 0, enter: 1, stay: 2, top: 60 },
          { board: "Small", member: 1, enter: 0, stay: 1, top: 50 },
          { board: "Stock", member: 1, enter: 2, stay: 2, top: 900 },
        ],
      });
      expect(got).toEqual(byBoard(await mem.reviewData(MONTH)));
    });

    test("整輪的檢討跟記憶體 store 一樣：加入、移除（留標題）、回來的板；同一輪移除的板頭條也清掉", async () => {
      const set = ["Stock", "Fading"];
      await reset(set);
      const mem = new MemoryStore(set);
      const d1 = new D1Store(raw);
      mem.set.set("Back", { title: "◎舊標題", since: 1, until: 9 });
      await raw.prepare("INSERT INTO board_set VALUES ('Back', '◎舊標題', 1, 9)").run();
      const head = { type: "headline", board: "Fading", nuser: 40, size: 1, title: "◎要離開", round: 1, updated: 1, items: [] };
      await write(mem, Array.from({ length: 31 }, (_, i) => day(i + 1, 48, { Stock: 4000, Fading: 30, Small: 80, Back: 70 })));
      const [a, b] = [clockSleep(FEB1), clockSleep(FEB1)];
      for (const [store, cs] of [[mem, a], [d1, b]]) {
        await store.commit([head]);
        await runRound(store, fakePtt(siteFor()), cs);
      }
      const at = Math.floor(FEB1 / 1000);
      expect(await setRows()).toEqual([
        { board: "Back", title: "◎舊標題", since: at, until: null },
        { board: "Fading", title: "◎要離開", since: 0, until: at },
        { board: "Small", title: null, since: at, until: null },
        { board: "Stock", title: null, since: 0, until: null },
      ]);
      expect(await setRows()).toEqual(memSet(mem));
      const review = await d1.latestReview();
      expect(review).toMatchObject({ month: MONTH, state: "applied", size: 3, in: [{ board: "Small" }, { board: "Back" }], out: [{ board: "Fading" }] });
      expect(review).toEqual(await mem.latestReview());
      expect(await d1.retired()).toEqual([{ board: "Fading", title: "◎要離開" }]);
      expect((await d1.headlines()).map((h) => h.board)).toEqual((await mem.headlines()).map((h) => h.board));
      expect(await raw.prepare("SELECT count(*) AS n FROM headline WHERE board = 'Fading'").first()).toEqual({ n: 0 });
    }, 30_000);

    test("saveReview：這個月已經有結果 ⇒ 名單不動；held 只寫結果", async () => {
      const store = new D1Store(raw);
      const v = (month, state, into, out) => ({ month, at: 7, days: 30, daysInMonth: 31, state, size: 2, in: into.map((board) => ({ board })), out: out.map((board) => ({ board })) });
      await store.saveReview(v("2027-01", "held", ["X"], ["Small"]));
      expect((await setRows()).map((r) => [r.board, r.until])).toEqual([["Small", null], ["Stock", null]]);
      await store.saveReview(v("2027-01", "applied", ["X"], ["Small"])); // 晚到的另一份
      expect((await setRows()).map((r) => [r.board, r.until])).toEqual([["Small", null], ["Stock", null]]);
      expect((await store.latestReview()).state).toBe("held");
      await store.saveReview(v("2027-02", "applied", ["X"], ["Small"]));
      expect((await setRows()).map((r) => [r.board, r.until])).toEqual([["Small", 7], ["Stock", null], ["X", null]]);
      expect((await store.latestReview()).month).toBe("2027-02");
      expect((await store.reviewData("2027-02")).done).toBe(true);
    });

    test("sql/apply-held-review.sql：套用最近一次沒套用的變動；重跑、或最近一次不是 held，都不改", async () => {
      const store = new D1Store(raw);
      const v = (month, state, into, out) => ({ month, at: 7, days: 30, daysInMonth: 31, state, size: 2, in: into.map((board) => ({ board })), out: out.map((board) => ({ board })) });
      const apply = () => applySchema("sql/apply-held-review.sql");
      await apply();
      await store.commit([{ type: "headline", board: "Small", nuser: 9, size: 1, title: "◎小", round: 1, updated: 1, items: [] }]);
      await store.saveReview(v("2027-01", "held", ["X", "Y"], ["Small"]));
      await apply();
      const after = await setRows();
      expect(after.map((r) => [r.board, r.title, r.until === null])).toEqual([["Small", "◎小", false], ["Stock", null, true], ["X", null, true], ["Y", null, true]]);
      expect(await store.latestReview()).toMatchObject({ state: "applied", size: 3 });
      await store.saveReview(v("2027-02", "unchanged", [], ["X"]));
      await apply();
      expect(await setRows()).toEqual(after);
      expect((await store.latestReview()).state).toBe("unchanged");
    });

    test("還沒有任何檢討：latestReview 是 null，retired 是空的", async () => {
      const store = new D1Store(raw);
      expect([await store.latestReview(), await store.retired()]).toEqual([null, []]);
    });
  });

  test("schema.sql：第一次建 board_set 放 40 板，用每輪紀錄補前面日子的最高人氣；重跑不動名單、也不重補", async () => {
    await raw.batch(TABLES.map((t) => raw.prepare(`DELETE FROM ${t}`)));
    const at = (iso) => Date.parse(`${iso}+08:00`) / 1000;
    const h = (round, board, n) => ({ type: "history", round, board, v: { n } });
    await new D1Store(raw).commit([
      h(at("2026-12-31T23:30"), "Stock", 900),
      h(at("2027-01-01T00:00"), "Stock", 700),
      h(at("2027-01-01T00:30"), "Stock", 800),
      h(at("2027-01-01T00:30"), "home-sale", 60),
    ]);
    await applySchema();
    const seeded = [
      { day: "2026-12-31", rounds: 1, last: at("2026-12-31T23:30"), peaks: { Stock: 900 } },
      { day: "2027-01-01", rounds: 2, last: at("2027-01-01T00:30"), peaks: { Stock: 800, "home-sale": 60 } },
    ];
    expect(await days()).toEqual(seeded);
    const members = async () => (await raw.prepare("SELECT board FROM board_set WHERE until IS NULL").all()).results.map((r) => r.board);
    expect(await members()).toHaveLength(40);
    expect(await members()).toEqual(expect.arrayContaining(["Gossiping", "AI", "Military", "home-sale"]));
    expect(await members()).not.toContain("WomenTalk");

    await raw.prepare("UPDATE board_set SET until = 9 WHERE board = 'AI'").run();
    await new D1Store(raw).commit([h(at("2027-01-01T01:00"), "Stock", 5000)]);
    await applySchema();
    expect(await members()).toHaveLength(39);
    expect(await days()).toEqual(seeded);
  });

  test("popularity：同一輪重寫是原地更新（1 列）；headline 沒有 cls／title ⇒ 沿用表裡的", async () => {
    const store = new D1Store(raw);
    const round = 1_800_000_000;
    const db = metered(raw);
    const s = new D1Store(db);
    await s.commit([{ type: "popularity", slot: round, nuser: { A: 100, B: 200 } }]);
    await s.commit([{ type: "popularity", slot: round, nuser: { A: 150 } }]);
    expect(db.written).toEqual({ "INSERT INTO popularity": 3 });
    expect((await raw.prepare("SELECT board, slot, nuser FROM popularity ORDER BY board").all()).results).toEqual([
      { board: "A", slot: round, nuser: 150 },
      { board: "B", slot: round, nuser: 200 },
    ]);
    const h = (extra) => ({ type: "headline", board: "A", nuser: 100, size: 1, round, updated: round, items: [], ...extra });
    await store.commit([h({ cls: "綜合", title: "舊標題" })]);
    await store.commit([h({ nuser: 90 })]);
    expect(await raw.prepare("SELECT nuser, cls, title FROM headline").first()).toEqual({ nuser: 90, cls: "綜合", title: "舊標題" });
    // 從沒列出過的板：cls／title 是 null
    await store.commit([{ ...h({}), board: "N" }]);
    expect(await raw.prepare("SELECT cls, title FROM headline WHERE board = 'N'").first()).toEqual({ cls: null, title: null });
  });

  test("schema.sql：第一次建 popularity 時用目前頭條的人氣當第一筆紀錄；表裡已經有紀錄就不再做", async () => {
    const round = 1_800_000_000;
    await raw.prepare("DROP TABLE popularity").run();
    await new D1Store(raw).commit([
      { type: "headline", board: "A", nuser: 1500, size: 25, round, updated: round, items: [] },
      { type: "headline", board: "B", nuser: 80, size: 1, round: round - ROUND_SEC, updated: round, items: [] },
    ]);
    await applySchema();
    const rows = async () => (await raw.prepare("SELECT board, slot, nuser FROM popularity ORDER BY board").all()).results;
    const seeded = [
      { board: "A", slot: round, nuser: 1500 },
      { board: "B", slot: round - ROUND_SEC, nuser: 80 },
    ];
    expect(await rows()).toEqual(seeded);
    await raw.prepare("UPDATE headline SET nuser = 5, round = ?1").bind(round + ROUND_SEC).run();
    await applySchema();
    expect(await rows()).toEqual(seeded);
  });

  test("schema.sql 建的表就是 TABLES 那些；重跑不會多出表（2026-12-24 DROP 的 detail 不會再建回來）", async () => {
    await applySchema();
    const { results } = await raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY name").all();
    expect(results.map((r) => r.name)).toEqual([...TABLES].sort());
  });

  test("只讀發文在 24 小時內的內文計數（檔名依字串比較就是依發文時間），跟記憶體 store 一樣", async () => {
    const round = 1_800_000_000;
    const f = (posted) => `M.${posted}.A.ABC`;
    const c = [9, 0, 0, round - ROUND_SEC];
    const ops = [
      { type: "seen", board: "S", page: 1, round, rows: [{ file: f(round - 3600), title: "t", author: "u", posted: round - 3600, nrec: 20 }] },
      { type: "detailBoard", board: "S", round: round - ROUND_SEC, entries: { [f(round - 3600)]: c, [f(round - WINDOW_SEC + 60)]: c, [f(round - WINDOW_SEC - 60)]: c } },
    ];
    const d1 = new D1Store(raw);
    const mem = new MemoryStore();
    await d1.commit(ops);
    await mem.commit(ops);
    const got = await d1.candidates("S", round);
    expect(got.entries).toEqual({ [f(round - 3600)]: c, [f(round - WINDOW_SEC + 60)]: c });
    expect(await mem.candidates("S", round)).toEqual(got);
  });

  test("detail_board：finish 寫整列（插新列、更新都 1 列）；publish 的 detailPatch 只加不刪、round 取大的；跟記憶體 store 一樣", async () => {
    const round = 1_800_000_000;
    const db = metered(raw);
    const d1 = new D1Store(db);
    const mem = new MemoryStore();
    const both = async (ops) => (await d1.commit(ops), await mem.commit(ops));
    await both([{ type: "detailBoard", board: "S", round: round - ROUND_SEC, entries: { a: [1, 0, 0, round - ROUND_SEC], b: [2, 0, 0, round - ROUND_SEC] } }]);
    await both([{ type: "detailBoard", board: "S", round, entries: { b: [3, 0, 0, round], c: [4, 0, 0, round] } }]);
    expect(db.written).toEqual({ "INSERT INTO detail_board": 2 });
    await both([{ type: "detailPatch", board: "S", round: round - ROUND_SEC, entries: { b: [5, 0, 0, round - ROUND_SEC], d: [6, 0, 0, round - ROUND_SEC] } }]);
    await both([{ type: "detailPatch", board: "T", round, entries: { x: [7, 0, 0, round] } }]);
    expect(db.written).toEqual({ "INSERT INTO detail_board": 4 });
    const want = { b: [5, 0, 0, round - ROUND_SEC], c: [4, 0, 0, round], d: [6, 0, 0, round - ROUND_SEC] };
    expect((await d1.candidates("S", round)).entries).toEqual(want);
    expect((await mem.candidates("S", round)).entries).toEqual(want);
    expect((await d1.candidates("T", round)).entries).toEqual({ x: [7, 0, 0, round] });
    expect((await raw.prepare("SELECT board, round FROM detail_board ORDER BY board").all()).results).toEqual([
      { board: "S", round },
      { board: "T", round },
    ]);
  });

  test("prune：刪本輪沒處理的板（keep 以外）的別輪頭條、別輪的搜尋頁、24 小時沒再寫的板的內文計數、24 小時前的人氣紀錄", async () => {
    const store = new D1Store(raw);
    const round = 1_800_000_000;
    await store.commit([
      { type: "seen", board: "S", page: 1, round, rows: [] },
      { type: "seen", board: "S", page: 2, round: round - ROUND_SEC, rows: [] },
      { type: "detailBoard", board: "S", round: round - DETAIL_KEEP_SEC, entries: { a: [1, 0, 0, round - DETAIL_KEEP_SEC] } },
      { type: "detailBoard", board: "T", round: round - DETAIL_KEEP_SEC - ROUND_SEC, entries: { b: [1, 0, 0, round - DETAIL_KEEP_SEC - ROUND_SEC] } },
      { type: "headline", board: "S", nuser: 1, size: 1, round, updated: round, items: [] },
      { type: "headline", board: "T", nuser: 1, size: 1, round: round - ROUND_SEC, updated: round, items: [] },
      // K：本輪處理了但搜尋整個失敗 ⇒ 頭條還是上一輪的，在 keep 裡 ⇒ 留著
      { type: "headline", board: "K", nuser: 1, size: 1, round: round - ROUND_SEC, updated: round, items: [] },
      { type: "popularity", slot: round - WINDOW_SEC, nuser: { S: 100, T: 60 } },
      { type: "popularity", slot: round - WINDOW_SEC + ROUND_SEC, nuser: { S: 90 } },
    ]);
    const db = metered(raw);
    await new D1Store(db).commit([{ type: "prune", round, keep: ["S", "K"], detailBefore: round - DETAIL_KEEP_SEC, historyBefore: round - WINDOW_SEC }]);
    expect(db.written).toEqual({ "DELETE FROM headline": 1, "DELETE FROM seen": 1, "DELETE FROM detail_board": 1, "DELETE FROM popularity": 2 });
    const all = async (sql) => (await raw.prepare(sql).all()).results;
    expect(await all("SELECT board, page FROM seen")).toEqual([{ board: "S", page: 1 }]);
    expect(await all("SELECT board FROM detail_board")).toEqual([{ board: "S" }]);
    expect(await all("SELECT board FROM headline ORDER BY board")).toEqual([{ board: "K" }, { board: "S" }]);
    expect(await all("SELECT board, slot FROM popularity")).toEqual([{ board: "S", slot: round - WINDOW_SEC + ROUND_SEC }]);
  });

  test("history_jptt：一輪一個請求一列（插入、更新都 1 列），跟 history 一起刪舊的；跟記憶體 store 一樣", async () => {
    const mem = new MemoryStore();
    const db = metered(raw);
    const withJptt = () => {
      const ptt = fakePtt(siteFor());
      return { fetch: async (u, init) => (u.startsWith("https://api.jpttapp.com/") ? Response.json(coverStory({ Stock: 3 })) : ptt.fetch(u, init)) };
    };
    await runRound(new D1Store(db), withJptt(), clockSleep(T0), { jpttKey: "k" });
    await runRound(mem, withJptt(), clockSleep(T0), { jpttKey: "k" });
    const rows = async () => (await raw.prepare("SELECT round, part, v FROM history_jptt ORDER BY round, part").all()).results.map((r) => ({ ...r, v: JSON.parse(r.v) }));
    expect(await rows()).toEqual([...mem.jptt.values()]);
    const [{ round, v }] = await rows();
    expect(v.b).toMatchObject({ Stock: [["1Sto0001", 10], ["1Sto0002", 20], ["1Sto0003", 30]].map((x) => expect.arrayContaining(x)), Small: null });
    expect(db.written["INSERT INTO history_jptt"]).toBe(1);
    const op = (r, n) => ({ type: "historyJptt", round: r, part: 1, v: { t: n, b: {} } });
    const more = [op(round, 7), op(round - RECORD_KEEP_SEC - ROUND_SEC, 8), { type: "pruneRecords", before: round - RECORD_KEEP_SEC }];
    for (const s of [new D1Store(db), mem]) await s.commit(more);
    expect(db.written["INSERT INTO history_jptt"]).toBe(3);
    expect(db.written["DELETE FROM history_jptt"]).toBe(1);
    expect((await rows()).map((r) => r.v.t)).toEqual([7]);
    expect(await rows()).toEqual([...mem.jptt.values()]);
  }, 30_000);

  test("history：重做的 finish 原地更新；publish 只刪太舊的，每列算 1 列寫入；跟記憶體 store 一樣", async () => {
    const round = 1_800_000_000;
    const db = metered(raw);
    const d1 = new D1Store(db);
    const mem = new MemoryStore();
    const both = async (ops) => (await d1.commit(ops), await mem.commit(ops));
    const row = (r, board, n) => ({ type: "history", round: r, board, v: { n, c: [["f", 1, null, null, null, null, "標題'\""]] } });
    await both([row(round - RECORD_KEEP_SEC - ROUND_SEC, "A", 1), row(round - RECORD_KEEP_SEC - ROUND_SEC, "B", 2), row(round - RECORD_KEEP_SEC, "A", 3), row(round, "A", 4)]);
    await both([row(round, "A", 5)]);
    expect(db.written).toEqual({ "INSERT INTO history": 5 });
    await both([{ type: "pruneRecords", before: round - RECORD_KEEP_SEC }]);
    expect(db.written).toEqual({ "INSERT INTO history": 5, "DELETE FROM history": 2 });
    expect((await historyRows()).map((r) => [r.round, r.v.n])).toEqual([[round - RECORD_KEEP_SEC, 3], [round, 5]]);
    expect(await historyRows()).toEqual(memHistory(mem));
  });

  test("資料庫大小取自讀 job 的 meta.size_after：超過 400 MB 時 publish 縮短紀錄", async () => {
    // 440 MB ⇒ 留 15 天
    const db = { prepare: (sql) => fake(raw.prepare(sql)), batch: (ss) => raw.batch(ss.map((s) => s.stmt)) };
    const fake = (stmt) => ({
      stmt,
      bind: (...a) => fake(stmt.bind(...a)),
      all: async () => {
        const r = await stmt.all();
        return { ...r, meta: { ...r.meta, size_after: 440e6 } };
      },
    });
    const slot = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    const store = new D1Store(db);
    await store.commit([
      ...[0, 14, 15, 16, 29].map((d) => ({ type: "history", round: slot - d * 86400, board: "A", v: {} })),
      { type: "job", job: { slot, now: slot, startedAt: T0, queue: [{ t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] } },
    ]);
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(T0) });
    expect(r.job.finishedAt).toBeDefined();
    expect((await historyRows()).map((x) => (slot - x.round) / 86400)).toEqual([15, 14, 0]);
  });

  test("每輪紀錄寫不進去（例如還沒建表）：頭條、內文計數、job 照寫，這一輪照常做完", async () => {
    await raw.prepare("DROP TABLE history").run();
    try {
      const logs = [];
      const store = new D1Store(raw, (m) => logs.push(m));
      const mem = new MemoryStore();
      const results = await runRound(store, fakePtt(siteFor()), clockSleep(T0));
      await runRound(mem, fakePtt(siteFor()), clockSleep(T0));
      expect(results.at(-1).job.finishedAt).toBeDefined();
      expect(results.at(-1).job.errors).toEqual([]);
      expect((await store.headlines()).map((h) => h.items)).toEqual(json((await mem.headlines()).map((h) => h.items)));
      expect((await raw.prepare("SELECT count(*) AS n FROM detail_board").first()).n).toBe(2);
      expect(logs.length).toBeGreaterThan(0);
      expect(logs[0]).toContain("拿掉每輪紀錄再寫一次");
      // 別的寫入失敗照舊丟錯
      await expect(store.commit([{ type: "popularity", slot: null, nuser: { A: 1 } }])).rejects.toThrow();
    } finally {
      await applySchema();
    }
  }, 30_000);

  test("acquire 的三種結果：got（拿 lease）／busy（沒過期）／idle（本輪做完，不寫 lease）；release 只放自己的", async () => {
    const db = metered(raw);
    const store = new D1Store(db);
    const slot = 1_800_000_000;
    const lease = async () => (await raw.prepare("SELECT until FROM lease WHERE id = 1").first()).until;
    expect(await store.acquire(T0, T0 + 1000, slot)).toEqual({ status: "got", interrupted: false });
    expect(await store.acquire(T0 + 500, T0 + 2000, slot)).toEqual({ status: "busy", interrupted: false });
    await store.commit([{ type: "job", job: { slot, queue: [] } }]);
    await store.release(T0 + 999);
    expect(await lease()).toBe(T0 + 1000);
    await store.release(T0 + 1000);
    expect(await store.acquire(T0 + 500, T0 + 2000, slot)).toEqual({ status: "got", interrupted: false });
    await store.release(T0 + 2000);

    // 本輪做完：lease 過期也不拿（0 列），回 idle
    const done = { slot, finishedAt: T0, queue: [] };
    await store.commit([{ type: "job", job: done }]);
    for (const k of Object.keys(db.written)) delete db.written[k];
    expect(await store.acquire(T0 + 3000, T0 + 4000, slot)).toEqual({ status: "idle", interrupted: false });
    expect(db.written).toEqual({});
    expect(await lease()).toBe(0);
    // 上一輪做完的 job ⇒ 拿得到（child 開新一輪）
    expect(await store.acquire(T0 + 3000, T0 + 4000, slot + ROUND_SEC)).toEqual({ status: "got", interrupted: false });
    expect(await lease()).toBe(T0 + 4000);
    // 拿著 lease 的 parent 沒放：過期後拿到的 interrupted；release 之後再拿又是 false。讀舊的 until 不寫列。
    for (const k of Object.keys(db.written)) delete db.written[k];
    expect(await store.acquire(T0 + 4500, T0 + 5000, slot + ROUND_SEC)).toEqual({ status: "got", interrupted: true });
    expect(db.written).toEqual({ "UPDATE lease": 1 });
    await store.release(T0 + 5000);
    expect(await store.acquire(T0 + 5500, T0 + 6000, slot + ROUND_SEC)).toEqual({ status: "got", interrupted: false });
    // 最後一個 child 被中止：放成 RELEASED_AFTER_KILL ⇒ 下一個 parent 立刻拿得到、interrupted
    await store.release(T0 + 6000, RELEASED_AFTER_KILL);
    expect(await lease()).toBe(RELEASED_AFTER_KILL);
    expect(await store.acquire(T0 + 6500, T0 + 7000, slot + ROUND_SEC)).toEqual({ status: "got", interrupted: true });
    // 沒有 job（第一次部署）
    await raw.prepare("DELETE FROM job").run();
    await store.release(T0 + 7000);
    expect(await store.acquire(T0 + 7500, T0 + 8000, slot)).toEqual({ status: "got", interrupted: false });
  });

  test("文章的圖片：跟記憶體 store 一樣存進 detail_board 和頭條、下一輪讀得回來；寫入的列數跟沒有圖片時一樣", async () => {
    const links = { "001": ["https://i.imgur.com/pic1.jpg?a=1&b=2"], "004": ["https://youtu.be/dQw4w9WgXcQ"] };
    const plain = await meteredRound(clockSleep(T0));
    await reset();

    const memory = new MemoryStore();
    const mcs = clockSleep(T0);
    const dcs = clockSleep(T0);
    const d1 = new D1Store(raw);
    for (let i = 0; i < 2; i++) {
      // 第二輪的內文沒有連結了：圖片是上一輪存的。
      const site = siteFor(i ? {} : links);
      await runRound(memory, fakePtt(site), mcs);
      await runRound(d1, fakePtt(site), dcs);
      mcs.advance(ROUND_SEC * 1000);
      dcs.advance(ROUND_SEC * 1000);
    }
    const heads = json(await d1.headlines());
    expect(heads).toEqual(json(await memory.headlines()));
    expect(heads[0].items.map((i) => i.picture)).toEqual(["https://i.imgur.com/pic1.jpg?a=1&b=2", undefined, undefined, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"]);

    await reset();
    const store = metered(raw);
    const cs = clockSleep(T0);
    const s = new D1Store(store);
    const ptt = fakePtt(siteFor(links));
    const run = (cpuBudgetMs, first, lease) =>
      runTick({ fetch: ptt.fetch, store: s, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first, lease: lease.token, careful: lease.careful });
    for (let m = 0; m < 50; m++) {
      const r = await cronMinute({ store: s, run, clock: cs.clock, sleep: cs.sleep });
      if (r.results.at(-1)?.finished) break;
      cs.advance(60_000);
    }
    expect(store.written).toEqual(plain.written);
  });

  test("連到的網頁的圖片：跟記憶體 store 一樣；只有 job 多寫（多的 child），內文計數和頭條的列數不變；都不用讀的一輪沒有多寫", async () => {
    const links = { "002": ["https://news.example.com/a"], "003": ["https://down.example.org/b"], "006": ["https://none.example.net/c"] };
    const web = (u) => (u.includes("news.") ? previewHtml("https://cdn.example.com/a.jpg") : u.includes("none.") ? "<html></html>" : undefined);
    const plain = [clockSleep(T0)];
    for (let i = 0; i < 2; i++) {
      plain.push((await meteredRound(plain[0])).written);
      plain[0].advance(ROUND_SEC * 1000);
    }
    await reset();

    const memory = new MemoryStore();
    const mcs = clockSleep(T0);
    const cs = clockSleep(T0);
    const without = ({ "INSERT INTO job": _j, "UPDATE lease": _l, ...rest }) => rest;
    const d1 = new D1Store(raw);
    // 第三輪起 down 試滿 3 次，不再讀。
    for (let i = 0; i < 4; i++) {
      await runRound(memory, fakePtt(siteFor(links), { web }), mcs);
      const ptt = fakePtt(siteFor(links), { web });
      const r = await meteredRound(cs, ptt);
      expect(ptt.webCalls.length, `第 ${i + 1} 輪`).toBe([3, 1, 1, 0][i]);
      if (i < 2) expect(without(r.written)).toEqual(without(plain[i + 1]));
      expect(r.written["INSERT INTO job"]).toBe(r.commits);
      if (i === 1) expect(r.written["INSERT INTO job"] - plain[2]["INSERT INTO job"]).toBeLessThanOrEqual(2);
      const pictures = (hs) => hs.map((h) => h.items.map((i) => [i.file, i.picture]));
      expect(pictures(await d1.headlines())).toEqual(pictures(await memory.headlines()));
      const { entries } = await d1.candidates("Stock", Math.floor(T0 / 1000));
      expect(entries).toEqual(json(memory.boards.get("Stock").v));
      expect(Object.entries(entries).find(([f]) => f.endsWith("003"))[1].slice(4)).toEqual(i < 2 ? [null, 0, [["https://down.example.org/b", 1, i + 1]]] : [null, 0, [], [urlId("https://down.example.org/b")]]);
      const { results } = await raw.prepare("SELECT board, json_extract(v, '$.p') AS p FROM history WHERE round = ?1 ORDER BY board").bind(Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC + i * ROUND_SEC).all();
      expect(results.map((x) => JSON.parse(x.p)?.l.length ?? 0)).toEqual([[1, 2], [0, 1], [0, 1], [0, 0]][i]);
      mcs.advance(ROUND_SEC * 1000);
      cs.advance(ROUND_SEC * 1000);
    }
    expect((await d1.headlines())[0].items.map((i) => i.picture)).toEqual([undefined, "https://cdn.example.com/a.jpg", undefined, undefined]);
  }, 60_000);

  test("detailPatch 的圖片欄照樣寫進那一列", async () => {
    const d1 = new D1Store(raw);
    const round = 1_800_000_000;
    const f = `M.${round - 100}.A.001`;
    await d1.commit([{ type: "detailBoard", board: "Stock", round, entries: { [f]: [1, 0, 0, round] } }]);
    await d1.commit([{ type: "detailPatch", board: "Stock", round, entries: { [f]: [2, 0, 0, round, "https://i.imgur.com/a.jpg"] } }]);
    expect((await d1.candidates("Stock", round)).entries).toEqual({ [f]: [2, 0, 0, round, "https://i.imgur.com/a.jpg"] });
    // 沒有圖片、有連結：圖片的位置是 null，json_patch 不會把它拿掉。
    await d1.commit([{ type: "detailPatch", board: "Stock", round, entries: { [f]: [3, 0, 0, round, null, 0, [["https://news.example.com/a", 1, 2]]] } }]);
    expect((await d1.candidates("Stock", round)).entries).toEqual({ [f]: [3, 0, 0, round, null, 0, [["https://news.example.com/a", 1, 2]]] });
  });
});
