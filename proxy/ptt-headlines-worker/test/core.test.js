import { describe, test, expect } from "vitest";
import {
  headlineSize,
  fileToAid,
  parseNrec,
  parseHotboards,
  parseSearch,
  countTags,
  pickDetail,
  buildHeadline,
  score,
  tick,
  tickSummary,
  fanOut,
  CPU_COST,
  GAP_MS,
  WINDOW_SEC,
  ROUND_SEC,
  REUSE_SEC,
} from "../src/core.js";
import { mergeCandidates } from "../src/store.js";
import { MemoryStore } from "./memory-store.js";
import { hotHtml, searchHtml, articleHtml, file, fakePtt, clockSleep, T0, NOW, siteFor, runRound } from "./fixtures.js";

describe("純函式", () => {
  test("頭條大小：≥1000 ⇒ 25，否則 人氣/100 四捨五入", () => {
    expect([4437, 1000, 999, 949, 150, 149, 50, 49].map(headlineSize)).toEqual([25, 25, 10, 9, 2, 1, 1, 0]);
  });

  test("檔名轉 AID 可以反解回來", () => {
    const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
    const aid = fileToAid("M.1795953937.A.CA1");
    expect(aid).toHaveLength(8);
    let v = 0;
    for (const c of aid) v = v * 64 + B64.indexOf(c);
    expect(Math.floor(v / 4096)).toBe(1795953937);
    expect(v % 4096).toBe(0xca1);
  });

  test("列表推文分數", () => {
    expect(["", "7", "99", "爆", "X3", "XX"].map(parseNrec)).toEqual([0, 7, 99, 100, -30, -100]);
  });

  test("熱門看板頁", () => {
    expect(parseHotboards(hotHtml([["Stock", 4437], ["C_Chat", 2691]]))).toEqual([
      { board: "Stock", nuser: 4437, cls: "綜合", title: "◎Stock 板" },
      { board: "C_Chat", nuser: 2691, cls: "綜合", title: "◎C_Chat 板" },
    ]);
  });

  test("搜尋頁：略過被刪的列、讀出上頁連結、解 entity", () => {
    const html = searchHtml(
      "Stock",
      [
        { file: file(1795953937, "CA1"), nrec: 23, title: "[新聞] A&amp;B", author: "d8917936" },
        { deleted: true },
        { file: file(1795944328, "FAD"), nrec: 100, title: "[新聞] 爆文" },
      ],
      { older: true },
    );
    expect(parseSearch(html)).toEqual({
      rows: [
        { file: "M.1795953937.A.CA1", title: "[新聞] A&B", author: "d8917936", nrec: 23, posted: 1795953937 },
        { file: "M.1795944328.A.FAD", title: "[新聞] 爆文", author: "someone", nrec: 100, posted: 1795944328 },
      ],
      hasOlder: true,
    });
    expect(parseSearch(searchHtml("Stock", [])).hasOlder).toBe(false);
  });

  test("數推／噓／→", () => {
    const bytes = new TextEncoder().encode(articleHtml({ push: 28, boo: 5, arrow: 48 }));
    expect(countTags(bytes)).toEqual({ push: 28, boo: 5, arrow: 48 });
    // subarray（不從 buffer 開頭）也要對
    const padded = new Uint8Array(bytes.length + 7);
    padded.set(bytes, 7);
    expect(countTags(padded.subarray(7))).toEqual({ push: 28, boo: 5, arrow: 48 });
  });

  test("內文裡抄的假推文不算：只數 ※ 發信站 之後的", () => {
    const fake = articleHtml({ push: 3, boo: 0, arrow: 2 });
    const sig = '<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)\n</span>';
    const real = articleHtml({ push: 10, boo: 1, arrow: 4 });
    const bytes = new TextEncoder().encode(`<div id="main-content">${fake}${sig}${real}`);
    expect(countTags(bytes)).toEqual({ push: 10, boo: 1, arrow: 4 });
  });

  test("分數隨時間衰減，分子相同時新的高", () => {
    const now = 1_800_000_000;
    expect(score(100, now, now)).toBe(100);
    expect(score(100, now - 3 * 3600, now)).toBeCloseTo(100 / 8);
    expect(score(100, now + 60, now)).toBe(100); // 本輪開始後才發的文：年齡算 0
  });

  test("要抓內文的：爆文全部＋其餘依列表分數取前 N", () => {
    const now = 1_800_000_000;
    const rows = [
      { file: "bao-old", nrec: 100, posted: now - 20 * 3600 },
      { file: "a", nrec: 50, posted: now - 3600 },
      { file: "b", nrec: 50, posted: now - 10 * 3600 },
      { file: "c", nrec: 12, posted: now - 600 },
    ];
    expect(pickDetail(rows, now, now, 2)).toEqual(["bao-old", "a", "c"]);
  });

  test("超過 6 小時、1 小時內抓過內文的不重抓；6 小時內的每輪都抓", () => {
    const now = 1_800_000_000;
    const round = now;
    const rows = [
      { file: "old-fresh", nrec: 100, posted: now - 7 * 3600, detailRound: round - 2 * ROUND_SEC },
      { file: "old-stale", nrec: 100, posted: now - 7 * 3600, detailRound: round - 3 * ROUND_SEC },
      { file: "young", nrec: 100, posted: now - 3600, detailRound: round - ROUND_SEC },
    ];
    expect(pickDetail(rows, now, round)).toEqual(["old-stale", "young"]);
  });

  test("頭條合併：舊頭條 >24h 沿用分子，<24h 沒再搜到的移出", () => {
    const now = 1_800_000_000;
    const round = now;
    const cands = [
      { file: file(now - 3600), title: "新", author: "u", posted: now - 3600, nrec: 30, push: 40, boo: 2, arrow: 10, detailRound: round },
      { file: file(now - 7200), title: "列表", author: "u", posted: now - 7200, nrec: 20, push: 1, boo: 1, arrow: 1, detailRound: round - 3 * ROUND_SEC },
      { file: file(now - 8 * 3600), title: "沿用", author: "u", posted: now - 8 * 3600, nrec: 100, push: 200, boo: 0, arrow: 0, detailRound: round - 2 * ROUND_SEC },
    ];
    const prev = [
      { file: file(now - WINDOW_SEC - 60), title: "舊爆", posted: now - WINDOW_SEC - 60, num: 300 },
      { file: file(now - 5 * 3600), title: "掉出", posted: now - 5 * 3600, num: 500 },
    ];
    const items = buildHeadline({ cands, prev, size: 25, now, round });
    expect(items.map((i) => i.title)).toEqual(["新", "沿用", "列表", "舊爆"]);
    expect(items[0]).toMatchObject({ rank: 1, detailed: true, num: 40 + 5 - 1 - 2, push: 40 });
    // 內文計數 1 小時內 ⇒ 沿用；超過 1 小時 ⇒ 用列表分數
    expect(items[1]).toMatchObject({ detailed: true, num: 198, push: 200 });
    expect(items[2]).toMatchObject({ detailed: false, num: 18, push: null });
    expect(items[3]).toMatchObject({ cached: true, num: 300 });
    expect(buildHeadline({ cands, prev, size: 1, now, round })).toHaveLength(1);
  });
});

describe("tick", () => {
  test("跑完整一輪：頭條大小、排序、略過人氣 < 50 的板、不抓第二頁以後", async () => {
    const store = new MemoryStore();
    const ptt = fakePtt(siteFor());
    const cs = clockSleep(T0);
    const results = await runRound(store, ptt, cs);

    const heads = await store.headlines();
    expect(heads.map((h) => [h.board, h.size])).toEqual([["Stock", 25], ["Small", 1]]);
    const stock = heads[0].items;
    expect(stock.map((i) => i.title)).toEqual(["爆文", "四十", "十五", "二十小時"]);
    expect(stock.every((i) => i.detailed)).toBe(true);
    expect(stock[0]).toMatchObject({ push: 300, boo: 10, arrow: 100, aid: fileToAid(file(NOW - 1800, "001")) });
    // 第二頁已有超過 24h 的文章 ⇒ 不抓第三頁；Tiny（人氣 30）完全不碰
    expect(ptt.calls.some((u) => u.includes("page=3"))).toBe(false);
    expect(ptt.calls.some((u) => u.includes("/Tiny/"))).toBe(false);
    expect(ptt.calls).toHaveLength(1 + 2 + 4 + 1 + 1);
    // 每個請求之間至少隔 1 秒
    expect(cs.sleeps.every((ms) => ms <= 1000)).toBe(true);
    // 每個 tick 的第一個請求離上一個 tick 已超過 1 秒（runRound 隔 60 秒），不用睡
    expect(cs.sleeps.length).toBeGreaterThanOrEqual(ptt.calls.length - results.length);
  });

  test("subrequest 預算：每次 tick 的 fetch＋store 呼叫不超過上限，分多次做完", async () => {
    const store = new MemoryStore();
    const ptt = fakePtt(siteFor());
    const cs = clockSleep(T0);
    const results = await runRound(store, ptt, cs, { subrequestLimit: 10 });
    expect(results.length).toBeGreaterThan(2);
    for (const r of results) expect(r.fetches + r.storeCalls).toBeLessThanOrEqual(10);
    expect((await store.headlines()).map((h) => h.board)).toEqual(["Stock", "Small"]);
  });

  test("CPU 估計預算：到預算就停，下個 tick 接著做", async () => {
    // 內文頁 1 MB ⇒ 一篇估 0.5 + 4 ms，加上固定開銷就超過 6ms ⇒ 每個 tick 最多抓一篇內文
    const site = siteFor();
    const big = (u) => {
      const body = site(u);
      return body !== undefined && /\/M\.\d+\.A\.\w+\.html$/.test(u) ? body + " ".repeat(1_000_000) : body;
    };
    const store = new MemoryStore();
    const ptt = fakePtt(big);
    const cs = clockSleep(T0);
    const results = await runRound(store, ptt, cs, { cpuBudgetMs: 6 });
    let before = 0;
    for (const r of results.filter((r) => r.fetches !== undefined)) {
      const details = ptt.calls.slice(before, before + r.fetches).filter((u) => u.endsWith(".html") && u.includes("/M."));
      before += r.fetches;
      expect(details.length).toBeLessThanOrEqual(1);
      expect(r.cpuEst).toBeGreaterThan(0);
    }
    expect((await store.headlines())[0].items).toHaveLength(4);
  });

  test("CPU 估計預算：預算 0 也至少做一個 task", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const results = await runRound(store, fakePtt(siteFor()), cs, { cpuBudgetMs: 0 });
    for (const r of results) expect(r.tasks).toBe(1);
    expect(results.length).toBe(results.at(-1).job.done);
    expect((await store.headlines()).map((h) => h.board)).toEqual(["Stock", "Small"]);
  });

  test("CPU 預算不是有限數字（null／NaN）時用預設，不會每次只做一個 task", async () => {
    const tasksOf = async (opts) => (await runRound(new MemoryStore(), fakePtt(siteFor()), clockSleep(T0), opts)).map((r) => r.tasks);
    const base = await tasksOf({});
    expect(Math.max(...base)).toBeGreaterThan(1);
    expect(await tasksOf({ cpuBudgetMs: null })).toEqual(base);
    expect(await tasksOf({ cpuBudgetMs: NaN })).toEqual(base);
  });

  test("CPU 估計算進 candidates 讀到的列數", async () => {
    const store = new MemoryStore();
    const slot = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    for (let page = 1; page <= 50; page++) {
      const rows = Array.from({ length: 20 }, (_, i) => {
        const posted = NOW - 60 - (page - 1) * 20 - i;
        return { file: file(posted, "ABC"), title: "t", author: "u", posted, nrec: 5 };
      });
      store.seen.set(`Stock/${page}`, { board: "Stock", page, round: slot, rows });
    }
    store.job = { slot, now: NOW, startedAt: T0, queue: [{ t: "pick", b: "Stock" }], boards: { Stock: { nuser: 4437, size: 25 } }, fetches: 0, done: 0, errors: [] };
    const cs = clockSleep(T0);
    // 不算列數：固定 1.5 ＋ 3 次 store × 0.6 ＝ 3.3 < 4，會接著做 detail；算進 1000 列（＋13）就停
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs: 4 });
    expect(r.rows).toBe(1000);
    expect(r.tasks).toBe(1);
    expect(r.cpuEst).toBeCloseTo(CPU_COST.fixed + CPU_COST.store * r.storeCalls + CPU_COST.row * 1000);
    expect(tickSummary(r)).toMatchObject({ finished: false, retry: false, left: 41, tasks: 1, rows: 1000 });
  });

  test("同一輪做完後是 idle；下一個 30 分鐘開新一輪並沿用 >24h 的舊頭條", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await runRound(store, fakePtt(siteFor()), cs);
    const idle = await tick({ fetch: () => { throw new Error("不該抓"); }, store, clock: cs.clock, sleep: cs.sleep });
    expect(idle.idle).toBe(true);

    // 5 小時後：「二十小時」那篇已超過 24h，搜尋不會再回傳它，但要留在頭條（分子快取）。
    cs.advance(5 * 3600 * 1000);
    const later = Math.floor(cs.clock() / 1000);
    const site = (u) => {
      if (u.includes("hotboards")) return hotHtml([["Stock", 4437]]);
      if (u.includes("/Stock/search?page=1"))
        return searchHtml("Stock", [{ file: file(later - 600, "00A"), nrec: 12, title: "新文" }]);
      if (u.includes("00A")) return articleHtml({ push: 12, boo: 0, arrow: 0 });
      return undefined;
    };
    await runRound(store, fakePtt(site), cs);
    const heads = await store.headlines();
    expect(heads.map((h) => h.board)).toEqual(["Stock"]); // Small 這輪沒出現在熱門看板 ⇒ 移除
    const titles = heads[0].items.map((i) => i.title);
    expect(titles).toContain("新文");
    expect(titles).toContain("二十小時");
    expect(titles).not.toContain("四十"); // 24h 內但沒再搜到 ⇒ 移出
    expect(heads[0].items.find((i) => i.title === "二十小時").cached).toBe(true);
  });

  test("ptt.cc 暫時錯誤：這個 tick 停下（retry），下個 tick 重試成功", async () => {
    const store = new MemoryStore();
    const url = "https://www.ptt.cc/bbs/Stock/search?page=1&q=recommend%3A11";
    const ptt = fakePtt(siteFor(), { failOnce: new Set([url]) });
    const cs = clockSleep(T0);
    const results = await runRound(store, ptt, cs);
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results.filter((r) => r.retry)).toHaveLength(1);
    expect(ptt.calls.filter((u) => u === url)).toHaveLength(2);
    expect((await store.headlines())[0].items).toHaveLength(4);
    expect(store.job.errors).toEqual([]);
  });

  test("lease 沒過期時第二個 tick 直接跳過", async () => {
    const store = new MemoryStore();
    store.leaseUntil = T0 + 30_000;
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, clock: () => T0 });
    expect(r.skipped).toBe(true);
    expect(store.leaseUntil).toBe(T0 + 30_000);
  });

  test("搜尋結果一頁一個 seen op（帶頁碼）；翻頁時移到下一頁的文章只算一次", async () => {
    // 抓第二頁前有新文章擠進來：「四十」從第一頁尾巴移到第二頁開頭，推文也多了。
    const site = siteFor();
    const moved = { file: file(NOW - 3600, "002"), nrec: 45, title: "四十" };
    const shifted = (u) => {
      if (u.includes("/Stock/search?page=2"))
        return searchHtml("Stock", [moved, { file: file(NOW - 20 * 3600, "004"), nrec: 60, title: "二十小時" }, { file: file(NOW - 30 * 3600, "005"), nrec: 90, title: "超過一天" }], { older: true });
      return site(u);
    };
    const store = new MemoryStore();
    const ops = [];
    const commit = store.commit.bind(store);
    store.commit = (o) => (ops.push(...o), commit(o));
    await runRound(store, fakePtt(shifted), clockSleep(T0));

    const seen = ops.filter((o) => o.type === "seen");
    expect(seen.map((o) => [o.board, o.page, o.rows.length])).toEqual([
      ["Stock", 1, 3],
      ["Stock", 2, 2], // 超過一天的不存
      ["Small", 1, 1],
    ]);
    expect([...store.seen.keys()].sort()).toEqual(["Small/1", "Stock/1", "Stock/2"]);
    const items = (await store.headlines())[0].items;
    expect(items.filter((i) => i.title === "四十")).toHaveLength(1);
    expect(items.find((i) => i.title === "四十").nrec).toBe(45); // 留較晚抓的那頁
    // 同一篇只抓一次內文
    expect(ops.filter((o) => o.type === "detail" && o.file === moved.file)).toHaveLength(1);
  });

  test("內文頁 404（被刪）⇒ 本輪頭條不算這篇；下一輪又搜到、內文正常就回來", async () => {
    const site = siteFor();
    const gone = file(NOW - 3600, "002");
    let deleted = true;
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await runRound(store, fakePtt((u) => (deleted && u.includes(gone) ? undefined : site(u))), cs);
    const slot = store.job.slot;
    expect((await store.headlines())[0].items.map((i) => i.title)).toEqual(["爆文", "十五", "二十小時"]);
    expect(store.details.get(`Stock/${gone}`)).toMatchObject({ goneRound: slot, detailRound: null });

    deleted = false;
    cs.advance(ROUND_SEC * 1000);
    await runRound(store, fakePtt((u) => (deleted && u.includes(gone) ? undefined : site(u))), cs);
    expect((await store.headlines())[0].items.map((i) => i.title)).toContain("四十");
  });

  test("prune：收掉別輪的搜尋頁和超過 REUSE_SEC 的內文計數", async () => {
    const store = new MemoryStore();
    const round = 1_800_000_000;
    await store.commit([
      { type: "seen", board: "S", page: 1, round, rows: [] },
      { type: "seen", board: "S", page: 2, round: round - ROUND_SEC, rows: [] },
      { type: "detail", board: "S", file: "keep", round: round - REUSE_SEC, counts: { push: 1, boo: 0, arrow: 0 } },
      { type: "detail", board: "S", file: "old", round: round - REUSE_SEC - ROUND_SEC, counts: { push: 1, boo: 0, arrow: 0 } },
      { type: "gone", board: "S", file: "gone-now", round },
      { type: "gone", board: "S", file: "gone-old", round: round - 2 * REUSE_SEC },
    ]);
    await store.commit([{ type: "prune", round, detailBefore: round - REUSE_SEC }]);
    expect([...store.seen.keys()]).toEqual(["S/1"]);
    expect([...store.details.keys()].sort()).toEqual(["S/gone-now", "S/keep"]);
  });
});

describe("mergeCandidates", () => {
  const row = (f, nrec, title = f) => ({ file: f, title, author: "u", posted: 1, nrec });
  test("依 file 去重（留後面那頁）、合併內文計數、略過本輪 404 的", () => {
    const round = 1_800_000_000;
    const pages = [
      [row("a", 20), row("b", 30, "舊")],
      [row("b", 31, "新"), row("c", 40), row("d", 50)],
    ];
    const details = [
      { file: "b", push: 9, boo: 1, arrow: 2, detailRound: round, goneRound: null },
      { file: "c", push: null, boo: null, arrow: null, detailRound: null, goneRound: round },
      { file: "d", push: 5, boo: 0, arrow: 0, detailRound: round - ROUND_SEC, goneRound: round - ROUND_SEC },
      { file: "z", push: 1, boo: 1, arrow: 1, detailRound: round, goneRound: null }, // 本輪沒搜到 ⇒ 不算
    ];
    expect(mergeCandidates(pages, details, round)).toEqual([
      { file: "a", title: "a", author: "u", posted: 1, nrec: 20, push: null, boo: null, arrow: null, detailRound: null },
      { file: "b", title: "新", author: "u", posted: 1, nrec: 31, push: 9, boo: 1, arrow: 2, detailRound: round },
      { file: "d", title: "d", author: "u", posted: 1, nrec: 50, push: 5, boo: 0, arrow: 0, detailRound: round - ROUND_SEC },
    ]);
  });
});

describe("fanOut", () => {
  test("每次呼叫 child 前睡 GAP_MS，child 回報 finished／idle／skipped／retry／錯誤就停", async () => {
    for (const stop of [{ finished: true }, { idle: true }, { skipped: true }, { retry: true }]) {
      const cs = clockSleep(T0);
      const seq = [{ left: 9 }, { left: 5 }, stop, { left: 1 }];
      const rs = await fanOut({ run: async () => seq.shift(), clock: cs.clock, sleep: cs.sleep });
      expect(rs).toEqual([{ left: 9 }, { left: 5 }, stop]);
      expect(cs.sleeps).toEqual([GAP_MS, GAP_MS, GAP_MS]);
    }
    const rs = await fanOut({ run: async () => { throw new Error("rpc 壞了"); }, ...clockSleep(T0) });
    expect(rs).toEqual([{ error: "rpc 壞了" }]);
  });

  test("最多 maxCalls 次、超過 wallMs 不再呼叫", async () => {
    const cs = clockSleep(T0);
    expect(await fanOut({ run: async () => ({ left: 1 }), clock: cs.clock, sleep: cs.sleep, maxCalls: 15 })).toHaveLength(15);
    expect(await fanOut({ run: async () => ({ left: 1 }), clock: cs.clock, sleep: cs.sleep, maxCalls: 3 })).toHaveLength(3);
    const slow = clockSleep(T0);
    const rs = await fanOut({ run: async () => (slow.advance(9000), { left: 1 }), clock: slow.clock, sleep: slow.sleep, wallMs: 45000 });
    expect(rs).toHaveLength(5); // 每次 1 + 9 秒，第 5 次後已 50 秒
  });

  test("第一次呼叫傳 firstBudgetMs，之後傳 budgetMs（預設 2／3.5）", async () => {
    const seen = [];
    const run = async (b) => (seen.push(b), seen.length < 4 ? { left: 1 } : { finished: true });
    await fanOut({ run, ...clockSleep(T0) });
    expect(seen).toEqual([2, 3.5, 3.5, 3.5]);
    const seen2 = [];
    await fanOut({ run: async (b) => (seen2.push(b), seen2.length < 3 ? { left: 1 } : { idle: true }), ...clockSleep(T0), firstBudgetMs: 1, budgetMs: 7 });
    expect(seen2).toEqual([1, 7, 7]);
  });

  test("用 tick 當 child 跑完整一輪，child 之間的請求也隔 1 秒", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const at = [];
    const ptt = fakePtt(siteFor());
    const fetch = (u, init) => (at.push(cs.clock()), ptt.fetch(u, init));
    const run = async (cpuBudgetMs) => tickSummary(await tick({ fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs }));
    const rs = await fanOut({ run, clock: cs.clock, sleep: cs.sleep });
    expect(rs.at(-1).finished).toBe(true);
    expect(rs.length).toBeGreaterThan(1);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(GAP_MS);
    expect((await store.headlines()).map((h) => h.board)).toEqual(["Stock", "Small"]);
  });
});
