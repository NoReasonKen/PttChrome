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
  DETAIL_KEEP_SEC,
  DETAIL_TOP,
  WARMUP_TASKS,
  YOUNG_INVOCATIONS,
  YOUNG_CPU_MS,
  PAGE_BASE_BYTES,
  PAGE_BYTES_PER_COMMENT,
  pageBytes,
  commentsOf,
  MAX_KILLS,
  articleUrl,
  topByScore,
  detailInterval,
  detailDue,
  predictCost,
  childLog,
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

  test("重抓間隔依發文時間：< 6h 每輪、6–12h 60 分、12–18h 90 分、18–24h 120 分", () => {
    const H = 3600;
    const ages = [0, 6 * H - 1, 6 * H, 12 * H - 1, 12 * H, 18 * H - 1, 18 * H, 24 * H - 1];
    expect(ages.map(detailInterval)).toEqual([30, 30, 60, 60, 90, 90, 120, 120].map((m) => m * 60));
  });

  test("到期：從沒抓過，或離上次抓已滿間隔", () => {
    const now = 1_800_000_000;
    const round = now - 30;
    const at = (h, ago) => ({ posted: now - h * 3600, detailRound: ago == null ? null : round - ago * ROUND_SEC });
    // [發文幾小時, 幾輪前抓的（null ＝沒抓過）, 到期？]
    const cases = [
      [1, null, true],
      [1, 0, false], // 本輪已抓（重做 pick）
      [1, 1, true],
      [7, 1, false],
      [7, 2, true],
      [13, 2, false],
      [13, 3, true],
      [19, 3, false],
      [19, 4, true],
      [23, 5, true],
    ];
    expect(cases.map(([h, ago]) => detailDue(at(h, ago), now, round))).toEqual(cases.map((c) => c[2]));
  });

  test("預設不設上限：到期的全抓，爆文和其他文章都照間隔", () => {
    expect(DETAIL_TOP).toBe(Infinity);
    const now = 1_800_000_000;
    const round = now;
    const rows = [
      { file: "bao-7h-due", nrec: 100, posted: now - 7 * 3600, detailRound: round - 2 * ROUND_SEC },
      { file: "bao-7h-not", nrec: 100, posted: now - 7 * 3600, detailRound: round - ROUND_SEC },
      { file: "bao-1h", nrec: 100, posted: now - 3600, detailRound: round - ROUND_SEC },
      { file: "x-19h-not", nrec: 12, posted: now - 19 * 3600, detailRound: round - 3 * ROUND_SEC },
      { file: "x-19h-due", nrec: 12, posted: now - 19 * 3600, detailRound: round - 4 * ROUND_SEC },
      ...Array.from({ length: 60 }, (_, i) => ({ file: `n${i}`, nrec: 11 + i, posted: now - 600 - i, detailRound: null })),
    ];
    const files = pickDetail(rows, now, round);
    expect(files.slice(0, 2)).toEqual(["bao-7h-due", "bao-1h"]);
    expect(files.slice(2)).toEqual(["x-19h-due", ...rows.slice(5).map((r) => r.file)]);
  });

  test("有上限時：爆文全部＋到期的其餘依列表分數取前 N，不到期的由後面的補上", () => {
    const now = 1_800_000_000;
    const rows = [
      { file: "bao-old", nrec: 100, posted: now - 20 * 3600 },
      { file: "a", nrec: 50, posted: now - 3600 },
      { file: "b", nrec: 50, posted: now - 10 * 3600 },
      { file: "c", nrec: 12, posted: now - 600 },
    ];
    expect(pickDetail(rows, now, now, 2)).toEqual(["bao-old", "a", "c"]);
    // a（分數最高）上一輪抓過、10 小時的 b 這輪不到期 ⇒ 名額給 c 和 d
    const round = now;
    const refill = [
      { file: "a", nrec: 50, posted: now - 7 * 3600, detailRound: round - ROUND_SEC },
      { file: "b", nrec: 50, posted: now - 10 * 3600, detailRound: round - ROUND_SEC },
      { file: "c", nrec: 40, posted: now - 3 * 3600, detailRound: round - ROUND_SEC },
      { file: "d", nrec: 12, posted: now - 3600, detailRound: null },
      { file: "e", nrec: 11, posted: now - 5 * 3600, detailRound: null },
    ];
    expect(pickDetail(refill, now, round, 2)).toEqual(["c", "d"]);
    expect(pickDetail(refill, now, round)).toEqual(["c", "d", "e"]);
  });

  test("topByScore 等於穩定排序（由大到小、同分照原順序）後取前 k 個", () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    for (let n = 0; n < 300; n++) {
      const xs = Array.from({ length: Math.floor(rand() * 60) }, (_, i) => ({ i, score: Math.floor(rand() * 8) - 2 }));
      for (const k of [0, 1, 5, 25, 100]) {
        const want = [...xs].sort((a, b) => b.score - a.score).slice(0, k);
        expect(topByScore(xs, k)).toEqual(want);
      }
    }
  });

  test("頭條合併：舊頭條 >24h 沿用分子，<24h 沒再搜到的移出", () => {
    const now = 1_800_000_000;
    const round = now;
    const cands = [
      { file: file(now - 3600), title: "新", author: "u", posted: now - 3600, nrec: 30, push: 40, boo: 2, arrow: 10, detailRound: round },
      { file: file(now - 7200), title: "列表", author: "u", posted: now - 7200, nrec: 20, push: null, boo: null, arrow: null, detailRound: null },
      { file: file(now - 8 * 3600), title: "沿用", author: "u", posted: now - 8 * 3600, nrec: 100, push: 200, boo: 0, arrow: 0, detailRound: round - 2 * ROUND_SEC },
    ];
    const prev = [
      { file: file(now - WINDOW_SEC - 60), title: "舊爆", posted: now - WINDOW_SEC - 60, num: 300 },
      { file: file(now - 5 * 3600), title: "掉出", posted: now - 5 * 3600, num: 500 },
    ];
    const items = buildHeadline({ cands, prev, size: 25, now, round });
    expect(items.map((i) => i.title)).toEqual(["新", "沿用", "列表", "舊爆"]);
    expect(items[0]).toMatchObject({ rank: 1, detailed: true, num: 40 + 5 - 1 - 2, push: 40 });
    expect(items[1]).toMatchObject({ detailed: true, num: 198, push: 200 });
    // 沒抓過內文 ⇒ 用列表分數
    expect(items[2]).toMatchObject({ detailed: false, num: 18, push: null });
    expect(items[3]).toMatchObject({ cached: true, num: 300 });
    expect(buildHeadline({ cands, prev, size: 1, now, round })).toHaveLength(1);
  });

  test("24 小時內的文章一律用最後一次的內文計數，多久以前抓的都一樣，不跟列表分數取較大值", () => {
    const now = 1_800_000_000;
    const round = now;
    const cand = (title, h, ago, push) => ({
      file: file(now - h * 3600),
      title,
      author: "u",
      posted: now - h * 3600,
      nrec: 90, // 列表分數比內文計數高
      push,
      boo: 0,
      arrow: 0,
      detailRound: round - ago,
    });
    const cands = [cand("五小時前抓的", 20, 5 * 3600, 30), cand("上一輪抓的", 3, ROUND_SEC, 12)];
    const items = buildHeadline({ cands, size: 25, now, round });
    expect(items.map((i) => [i.title, i.detailed, i.num, i.push])).toEqual([
      ["上一輪抓的", true, 10, 12],
      ["五小時前抓的", true, 28, 30],
    ]);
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
    // 不算列數：固定 0.75 ＋ 3 次 store × 0.35 ＋ 收尾 0.7 ＝ 2.5 < 4，會接著做 detail；算進 1000 列（＋7）就停
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs: 4 });
    expect(r.rows).toBe(1000);
    expect(r.tasks).toBe(1);
    expect(r.cpuEst).toBeCloseTo(CPU_COST.fixed + CPU_COST.store * r.storeCalls + CPU_COST.row * 1000);
    // 1000 篇都沒抓過內文 ⇒ 全部到期，不設上限：1000 個 detail ＋ finish
    expect(tickSummary(r)).toMatchObject({ finished: false, retry: false, left: 1001, tasks: 1, rows: 1000 });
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

  test("一輪做完、還不到下一輪：只呼叫一次 acquire（不拿也不放 lease，不寫 D1）", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await runRound(store, fakePtt(siteFor()), cs);
    cs.advance(60_000);
    store.calls = [];
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, clock: cs.clock, sleep: cs.sleep });
    expect(r.idle).toBe(true);
    expect(store.calls).toEqual(["acquire"]);
    expect(store.leaseUntil).toBe(0);
    expect(store.commits).toBeGreaterThan(0);
    const commits = store.commits;
    // 到了下一輪：要拿 lease
    cs.advance(ROUND_SEC * 1000);
    store.calls = [];
    const next = await tick({ fetch: fakePtt(siteFor()).fetch, store, clock: cs.clock, sleep: cs.sleep });
    expect(next.idle).toBeUndefined();
    expect(store.calls[0]).toBe("acquire");
    expect(store.calls.filter((c) => c === "acquire")).toHaveLength(1);
    expect(store.calls.at(-1)).toBe("commit+release");
    expect(store.calls.filter((c) => c.includes("release"))).toHaveLength(1);
    expect(store.commits).toBeGreaterThan(commits);
  });

  test("acquire 的三種結果：got（拿 lease、帶 job）／idle（本輪做完，不拿）／busy（別人拿著）", async () => {
    const store = new MemoryStore();
    const slot = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    expect(await store.acquire(T0, T0 + 1000, slot)).toEqual({ status: "got", job: null, interrupted: false });
    expect(await store.acquire(T0 + 500, T0 + 2000, slot)).toEqual({ status: "busy", job: null, interrupted: false });
    // 本輪做完：lease 還被拿著也回 idle（不必等），lease 不動
    store.job = { slot, finishedAt: T0, queue: [] };
    expect(await store.acquire(T0 + 500, T0 + 2000, slot)).toMatchObject({ status: "idle", job: { slot } });
    expect(store.leaseUntil).toBe(T0 + 1000);
    // 上一輪做完的 job ⇒ 照常拿 lease（tick 會開新一輪）
    await store.release(T0 + 1000);
    expect(await store.acquire(T0 + 500, T0 + 2000, slot + ROUND_SEC)).toMatchObject({ status: "got", job: { slot }, interrupted: false });
    expect(store.leaseUntil).toBe(T0 + 2000);
    // 沒 release、等 lease 過期才拿到 ⇒ interrupted
    expect(await store.acquire(T0 + 2500, T0 + 3000, slot + ROUND_SEC)).toMatchObject({ status: "got", interrupted: true });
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
    store.commit = (o, opts) => (ops.push(...o), commit(o, opts));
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

  test("prune：收掉別輪的搜尋頁和 24 小時沒再抓的內文計數", async () => {
    expect(DETAIL_KEEP_SEC).toBe(24 * 3600);
    const store = new MemoryStore();
    const round = 1_800_000_000;
    const counts = { push: 1, boo: 0, arrow: 0 };
    await store.commit([
      { type: "seen", board: "S", page: 1, round, rows: [] },
      { type: "seen", board: "S", page: 2, round: round - ROUND_SEC, rows: [] },
      { type: "detail", board: "S", file: "keep", round: round - DETAIL_KEEP_SEC, counts },
      { type: "detail", board: "S", file: "keep-5h", round: round - 5 * 3600, counts },
      { type: "detail", board: "S", file: "old", round: round - DETAIL_KEEP_SEC - ROUND_SEC, counts },
      { type: "gone", board: "S", file: "gone-now", round },
      { type: "gone", board: "S", file: "gone-old", round: round - DETAIL_KEEP_SEC - ROUND_SEC },
    ]);
    // publish 交出的 prune
    store.job = { slot: round, now: round + 30, startedAt: round * 1000, queue: [{ t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
    await tick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(round * 1000 + 30_000) });
    expect([...store.seen.keys()]).toEqual(["S/1"]);
    expect([...store.details.keys()].sort()).toEqual(["S/gone-now", "S/keep", "S/keep-5h"]);
  });
});

describe("被平台中止的 child（沒 release）", () => {
  const detailOf = (hex) => (u) => u.includes(`.A.${hex}.html`);
  // 抓到 poison 的網址就永遠不回來：tick 停在那裡，之後的程式和 finally 的 release 都不會跑，跟被平台中止一樣。
  // run 跑一個 child：卡住 ⇒ 回 { died: true }。
  function poisoned(site, isPoison) {
    const ptt = fakePtt(site);
    let hit = () => {};
    const fetch = (u, init) => {
      if (!isPoison(u)) return ptt.fetch(u, init);
      ptt.calls.push(u);
      hit();
      return new Promise(() => {});
    };
    const run = (args) =>
      new Promise((resolve, reject) => {
        hit = () => resolve({ died: true });
        tick({ ...args, fetch }).then(resolve, reject);
      });
    return { run, calls: ptt.calls };
  }
  // 一分鐘一個 child（lease 已過期），直到這輪做完；回傳每個 child 的結果和 log。
  async function children(store, ptt, cs, opts = {}) {
    const out = [];
    for (let i = 0; i < 50; i++) {
      const logs = [];
      const before = ptt.calls.length;
      const r = await ptt.run({ store, clock: cs.clock, sleep: cs.sleep, log: (m) => logs.push(m), cpuBudgetMs: 100, warmupTasks: 0, ...opts });
      out.push({ ...r, logs, urls: ptt.calls.slice(before) });
      if (r.job?.finishedAt) return out;
      cs.advance(60_000);
    }
    throw new Error("一輪跑不完");
  }
  // 被中止的 child 沒有回傳值：從它的 log 看有沒有進小心模式。
  const careful = (r) => r.logs.some((m) => m.includes("小心模式"));
  const titles = async (store) => (await store.headlines()).map((h) => h.items.map((i) => [i.title, i.detailed]));
  const clean = async () => {
    const store = new MemoryStore();
    await runRound(store, fakePtt(siteFor()), clockSleep(T0));
    return titles(store);
  };

  test("中止一次：下一個 child 小心模式接手，只重做最後一次寫進 D1 之後的 task，結果跟沒中止一樣", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    let left = 1;
    const ptt = poisoned(siteFor(), (u) => detailOf("003")(u) && left-- > 0);
    const jobs = [];
    const commit = store.commit.bind(store);
    store.commit = (ops, opts) => (jobs.push(...ops.filter((o) => o.type === "job").map((o) => structuredClone(o.job))), commit(ops, opts));
    const out = await children(store, ptt, cs);

    expect(out.map((r) => [!!r.died, careful(r)])).toEqual([[true, false], [false, true]]);
    expect(out[1].careful).toBe(true);
    // 第一個 child 在 pick 前寫過 D1（hot、兩頁搜尋）⇒ 不重做；pick 之後的 detail 001、002 重做
    expect(out[1].urls.some((u) => u.includes("hotboards") || u.includes("/Stock/search"))).toBe(false);
    const count = (hex) => ptt.calls.filter(detailOf(hex)).length;
    expect([count("001"), count("002"), count("003"), count("004")]).toEqual([2, 2, 2, 1]);
    // 小心模式：每個 task 開始前寫進 D1 的 job，queue 開頭就是這個 task、kills 1
    const marked = jobs.filter((j) => j.queue[0]?.kills === 1).map((j) => j.queue[0].t);
    expect(marked).toEqual(["pick", "detail", "detail", "detail", "detail", "finish", "search", "pick", "detail", "finish", "publish"]);
    expect(out[1].tasks).toBe(marked.length);
    expect(store.job.errors).toEqual([]);
    expect(await titles(store)).toEqual(await clean());
  });

  test("每次都讓 child 中斷的 task：第 3 個小心模式的 child 之後放棄（記進 errors），這一輪照樣做完", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const ptt = poisoned(siteFor(), detailOf("003"));
    const out = await children(store, ptt, cs);

    // 第一個 child 一般模式、之後 3 個小心模式都在 003 中斷；第 5 個不做它
    expect(out.map((r) => [!!r.died, careful(r)])).toEqual([[true, false], [true, true], [true, true], [true, true], [false, true]]);
    expect(ptt.calls.filter(detailOf("003"))).toHaveLength(1 + MAX_KILLS);
    expect(out.at(-1).logs.some((m) => m.includes("放棄"))).toBe(true);
    expect(store.job.errors).toEqual([
      { task: { t: "detail", b: "Stock", f: file(NOW - 7200, "003"), n: 15, kills: MAX_KILLS }, error: `child 在這個 task 上中斷 ${MAX_KILLS} 次`, at: expect.any(Number) },
    ]);
    // 003 用列表分數，其他跟沒中止一樣
    const want = (await clean()).map((b) => b.map(([t, d]) => [t, t === "十五" ? false : d]));
    expect(await titles(store)).toEqual(want);
  });

  test("正常 release 的 lease、ptt.cc 暫時錯誤都不會進小心模式", async () => {
    const store = new MemoryStore();
    const logs = [];
    const url = "https://www.ptt.cc/bbs/Stock/search?page=1&q=recommend%3A11";
    const results = await runRound(store, fakePtt(siteFor(), { failOnce: new Set([url]) }), clockSleep(T0), { log: (m) => logs.push(m) });
    expect(results.some((r) => r.retry)).toBe(true);
    expect(results.every((r) => r.careful === false)).toBe(true);
    expect(logs.some((m) => m.includes("小心模式"))).toBe(false);
    expect(store.leaseUntil).toBe(0);
  });

  test("小心模式裡 handler 失敗（沒被中止）：照舊重試，kills 不增加", async () => {
    const store = new MemoryStore();
    const slot = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    const task = { t: "detail", b: "Small", f: file(NOW - 600, "006") };
    store.job = { slot, now: NOW, startedAt: T0, queue: [task, { t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
    store.leaseUntil = T0 - 1; // 上一個 child 沒放、已過期
    const ptt = fakePtt(siteFor(), { failOnce: new Set([articleUrl("Small", task.f)]) });
    const r = await tick({ fetch: ptt.fetch, store, ...clockSleep(T0) });
    expect([r.careful, r.retry]).toEqual([true, true]);
    expect(store.job.queue[0]).toEqual({ ...task, tries: 1 });
    expect(store.leaseUntil).toBe(0);
  });
});

describe("預估 pick／finish 的 CPU", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const noFetch = () => {
    throw new Error("不該抓");
  };
  // 本輪 board 的搜尋結果：pages 頁、每頁 20 列。
  const seed = (store, board, pages) => {
    for (let page = 1; page <= pages; page++) {
      const rows = Array.from({ length: 20 }, (_, i) => {
        const posted = NOW - 60 - (page - 1) * 20 - i;
        return { file: file(posted, "ABC"), title: "t", author: "u", posted, nrec: 5 };
      });
      store.seen.set(`${board}/${page}`, { board, page, round: SLOT, rows });
    }
  };
  const withJob = (store, queue) => {
    store.job = {
      slot: SLOT,
      now: NOW,
      startedAt: T0,
      queue,
      boards: { Stock: { nuser: 4437, size: 25 }, Small: { nuser: 140, size: 1 } },
      fetches: 0,
      done: 0,
      errors: [],
    };
  };
  const small = { t: "detail", b: "Small", f: file(NOW - 600, "006") };

  test("search 交給 pick 頁數、pick 交給 finish 列數", async () => {
    const store = new MemoryStore();
    const tasks = [];
    const commit = store.commit.bind(store);
    store.commit = (ops, opts) => {
      for (const o of ops) if (o.type === "job") tasks.push(...o.job.queue.filter((t) => t.t === "pick" || t.t === "finish"));
      return commit(ops, opts);
    };
    await runRound(store, fakePtt(siteFor()), clockSleep(T0), { cpuBudgetMs: 0 });
    const uniq = (t) => [...new Map(tasks.filter((x) => x.t === t).map((x) => [x.b, x])).values()];
    // Stock 第 2 頁還有 24h 內的 ⇒ 2 頁；candidates 4 篇。Small 1 頁 1 篇。
    expect(uniq("pick")).toEqual([{ t: "pick", b: "Stock", pages: 2 }, { t: "pick", b: "Small", pages: 1 }]);
    // finish 的列數：候選文章＋內文計數（第一輪還沒有）＋本輪新抓的內文列
    expect(uniq("finish")).toEqual([{ t: "finish", b: "Stock", n: 4 + 4 }, { t: "finish", b: "Small", n: 1 + 1 }]);
  });

  test("pick 和 finish 的列數算進讀到的內文計數；24 小時前發的文章的內文計數不讀", async () => {
    const store = new MemoryStore();
    seed(store, "Stock", 1);
    const rows = store.seen.get("Stock/1").rows;
    const counts = { push: 20, boo: 0, arrow: 0 };
    const old = file(NOW - WINDOW_SEC - 3600, "ABC");
    await store.commit([
      ...rows.slice(0, 5).map((r) => ({ type: "detail", board: "Stock", file: r.file, round: SLOT - ROUND_SEC, counts })),
      { type: "detail", board: "Stock", file: old, round: SLOT - ROUND_SEC, counts },
    ]);
    expect(predictCost({ t: "pick", b: "Stock", pages: 1 }, false)).toBeCloseTo(CPU_COST.store + CPU_COST.row * 40);
    withJob(store, [{ t: "pick", b: "Stock", pages: 1 }]);
    const r = await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(r.rows).toBe(20 + 5);
    // 20 篇都到期（< 6 小時、上一輪抓的）；沒抓過的 15 篇會各多一列
    expect(store.job.queue.filter((t) => t.t === "detail")).toHaveLength(20);
    // detail 帶推文數：抓過的用上次的 推＋噓＋→（20），沒抓過的用列表推文分數（5）
    expect(store.job.queue.filter((t) => t.t === "detail").map((t) => t.n)).toEqual([...Array(5).fill(20), ...Array(15).fill(5)]);
    const finish = store.job.queue.at(-1);
    expect(finish).toEqual({ t: "finish", b: "Stock", n: 25 + 15 });
    expect(predictCost(finish, true)).toBeCloseTo(2 * CPU_COST.store + CPU_COST.row * 40);

    withJob(store, [finish]);
    const f = await tick({ fetch: noFetch, store, ...clockSleep(T0 + 60_000), cpuBudgetMs: 0 });
    expect(f.rows).toBe(20 + 5);
  });

  test("detail 的預估：fetch＋內文頁大小（10,000 B＋245 B × 推文數）；沒抓過的用列表分數、爆 ＝ 100", async () => {
    expect(pageBytes(0)).toBe(PAGE_BASE_BYTES);
    expect(pageBytes(400)).toBe(PAGE_BASE_BYTES + 400 * PAGE_BYTES_PER_COMMENT);
    expect(predictCost({ t: "detail", b: "S", f: "x", n: 400 }, false)).toBeCloseTo(CPU_COST.fetch + (CPU_COST.perMB * 108_000) / 1e6);
    // 舊版 job 的 detail 沒有 n ⇒ 當 0；小心模式多一次 flush
    expect(predictCost({ t: "detail", b: "S", f: "x" }, false)).toBeCloseTo(CPU_COST.fetch + (CPU_COST.perMB * 10_000) / 1e6);
    expect(predictCost({ t: "detail", b: "S", f: "x" }, true) - predictCost({ t: "detail", b: "S", f: "x" }, false)).toBeCloseTo(CPU_COST.store);
    expect([predictCost({ t: "hot" }, false), predictCost({ t: "search", b: "S", p: 1 }, false)]).toEqual([0, 0]);
    expect(commentsOf({ nrec: 100, detailRound: null, push: null, boo: null, arrow: null })).toBe(100);
    expect(commentsOf({ nrec: 100, detailRound: 1, push: 700, boo: 20, arrow: 80 })).toBe(800);
    expect(commentsOf({ nrec: 30, detailRound: null, push: null, boo: null, arrow: null })).toBe(30);
    expect(commentsOf(undefined)).toBe(0);
  });

  test("大的內文頁不在預算快用完時開始：留給下一個 child；cron 的第一個 child 一個都不做", async () => {
    const big = { t: "detail", b: "Stock", f: file(NOW - 1800, "001"), n: 2000 }; // 約 500 KB ⇒ 預估 2.5ms
    const store = new MemoryStore();
    withJob(store, [small, big]);
    const a = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 3.6, warmupTasks: 0 });
    expect(a.tasks).toBe(1);
    expect(store.job.queue[0]).toEqual(big);
    const first = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0 + 60_000), cpuBudgetMs: 1.7, first: true });
    expect(first.tasks).toBe(0);
    const next = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0 + 120_000), cpuBudgetMs: 3.6 });
    expect([next.tasks, next.kinds]).toEqual([1, { detail: 1 }]);
  });

  test("search 頁 404 ⇒ pick 0 頁；最後一頁沒有 24h 內的不算", async () => {
    const store = new MemoryStore();
    withJob(store, [{ t: "search", b: "Gone", p: 1 }]);
    await tick({ fetch: fakePtt(() => undefined).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(store.job.queue[0]).toEqual({ t: "pick", b: "Gone", pages: 0 });

    const old = searchHtml("Stock", [{ file: file(NOW - 30 * 3600, "005"), nrec: 90, title: "超過一天" }], { older: true });
    withJob(store, [{ t: "search", b: "Stock", p: 3 }]);
    await tick({ fetch: fakePtt(() => old).fetch, store, ...clockSleep(T0 + 60_000), cpuBudgetMs: 0 });
    expect(store.job.queue[0]).toEqual({ t: "pick", b: "Stock", pages: 2 });
  });

  test("已做過 task 時，預估會超過預算的 pick／finish 留給下一個 child", async () => {
    // detail 之後 cpuEst 約 1.6（固定 0.75＋acquire 0.35＋fetch 0.5），加收尾（flush 帶 release）0.35 ⇒ 1.95。
    // pick 1 頁（搜尋結果＋內文計數各 20 列）：flush＋candidates 0.7＋40 列 0.28 ⇒ 2.9 < 4 做；10 頁：0.7＋400 列 2.8 ⇒ 5.5 不做。
    // finish 10 列：flush＋finishData 0.7＋0.07 ⇒ 2.7 < 4 做；200 列 ⇒ 0.7＋1.4 ⇒ 4.05 > 4 不做。
    // 這裡測的是一輪中間：關掉每輪開頭的暖機（warmupTasks）。
    for (const [next, done] of [
      [{ t: "pick", b: "Stock", pages: 1 }, true],
      [{ t: "pick", b: "Stock", pages: 10 }, false],
      [{ t: "finish", b: "Stock", n: 10 }, true],
      [{ t: "finish", b: "Stock", n: 200 }, false],
    ]) {
      const store = new MemoryStore();
      seed(store, "Stock", 10);
      withJob(store, [small, next]);
      const r = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 4, warmupTasks: 0 });
      expect([next, r.tasks]).toEqual([next, done ? 2 : 1]);
      if (!done) expect(store.job.queue[0]).toEqual(next);
    }
  });

  test("停止條件算進收尾（最後的 flush 帶 release，1 次 D1）：估計＋預估沒超過、加上收尾會超過 ⇒ 留給下一個 child", async () => {
    // detail 之後約 1.6，finish 10 列預估 0.77 ⇒ 2.37；加收尾 0.35 ⇒ 2.72。
    const run = async (cpuBudgetMs) => {
      const store = new MemoryStore();
      seed(store, "Stock", 1);
      withJob(store, [small, { t: "finish", b: "Stock", n: 10 }]);
      return (await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs, warmupTasks: 0 })).tasks;
    };
    expect([await run(2.5), await run(2.8)]).toEqual([1, 2]);
    // cron 的第一個 child：pick 1 頁預估 0.63，加收尾 0.98
    const firstChild = async (cpuBudgetMs) => {
      const store = new MemoryStore();
      seed(store, "Stock", 1);
      withJob(store, [{ t: "pick", b: "Stock", pages: 1 }]);
      return (await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs, first: true })).tasks;
    };
    expect([await firstChild(0.8), await firstChild(1.1)]).toEqual([0, 1]);
  });

  test("isolate 剛起來（第 YOUNG_INVOCATIONS 次以內的呼叫）估計多算 YOUNG_CPU_MS", async () => {
    const run = async (invocation) => {
      const store = new MemoryStore();
      seed(store, "Stock", 1);
      withJob(store, [small, { t: "finish", b: "Stock", n: 10 }]);
      return tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 3.5, warmupTasks: 0, invocation });
    };
    const [young, edge, older, none] = [await run(2), await run(YOUNG_INVOCATIONS), await run(YOUNG_INVOCATIONS + 1), await run(undefined)];
    // 沒加：detail 之後 1.95（含收尾）＋finish 10 列 0.77 ⇒ 2.7 < 3.5 做；加 1.2 ⇒ 3.9 不做
    expect([young.tasks, edge.tasks, older.tasks, none.tasks]).toEqual([1, 1, 2, 2]);
    const solo = async (invocation) => {
      const store = new MemoryStore();
      withJob(store, [small]);
      return (await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), invocation })).cpuEst;
    };
    expect((await solo(1)) - (await solo(6))).toBeCloseTo(YOUNG_CPU_MS);
    expect(await solo(null)).toBeCloseTo(await solo(6));
  });

  test("每輪開頭：前 WARMUP_TASKS 個 task 各自一個 child，之後照預算", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const results = await runRound(store, fakePtt(siteFor()), cs, { cpuBudgetMs: 100 });
    const tasks = results.map((r) => r.tasks);
    expect(tasks.slice(0, WARMUP_TASKS)).toEqual(Array(WARMUP_TASKS).fill(1));
    expect(tasks[WARMUP_TASKS]).toBeGreaterThan(1);
  });

  test("cron 的第一個 child 遇到預估超過預算的 task：一個都不做、不寫 D1，下一個 child 做", async () => {
    const store = new MemoryStore();
    seed(store, "Stock", 10);
    withJob(store, [{ t: "pick", b: "Stock", pages: 10 }]);
    const r = await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 2, first: true });
    expect(tickSummary(r)).toMatchObject({ finished: false, retry: false, left: 1, tasks: 0, rows: 0 });
    expect(store.calls).toEqual(["acquire", "release"]);
    expect(store.leaseUntil).toBe(0);

    // 輕的 pick（1 頁 ⇒ 預估 0.35＋40 列 0.28，加收尾 0.35 ＝ 0.98 < 2）第一個 child 照做
    withJob(store, [{ t: "pick", b: "Stock", pages: 1 }]);
    const light = await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 2, first: true });
    expect(light.tasks).toBe(1);

    // 經 fanOut：第一個 child 回 0 個 task，fanOut 繼續叫下一個，它做這個 pick
    withJob(store, [{ t: "pick", b: "Stock", pages: 10 }]);
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor());
    const run = async (cpuBudgetMs, first) =>
      tickSummary(await tick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first }));
    const rs = await fanOut({ run, clock: cs.clock, sleep: cs.sleep, maxCalls: 2 });
    expect(rs.map((x) => [x.tasks, x.rows])).toEqual([
      [0, 0],
      [1, 200],
    ]);
  });

  test("不會一直推下去：只有第一個 child 會不做，之後的 child 預算 0 遇到重的 task 也至少做一個", async () => {
    const store = new MemoryStore();
    withJob(store, [{ t: "finish", b: "Stock", n: 200 }, { t: "finish", b: "Small", n: 200 }, { t: "publish" }]);
    const zero = await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 0, first: false });
    expect(zero.tasks).toBe(1);

    withJob(store, [{ t: "finish", b: "Stock", n: 200 }, { t: "finish", b: "Small", n: 200 }, { t: "publish" }]);
    const cs = clockSleep(T0);
    const run = async (cpuBudgetMs, first) =>
      tickSummary(await tick({ fetch: noFetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first }));
    const rs = await fanOut({ run, clock: cs.clock, sleep: cs.sleep });
    expect(rs.map((x) => x.tasks)).toEqual([0, 1, 1, 1]);
    expect(rs.at(-1).finished).toBe(true);
  });
});

describe("收尾：最後的 flush 帶 release，一次 store 呼叫", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const small = { t: "detail", b: "Small", f: file(NOW - 600, "006") };
  const withJob = (store) => {
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [small, { t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
  };

  test("正常結束：一次 commit 同時寫 job 和放 lease，不另外 release", async () => {
    const store = new MemoryStore();
    withJob(store);
    const r = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(r.tasks).toBe(1);
    expect(store.calls).toEqual(["acquire", "commit+release"]);
    expect(r.storeCalls).toBe(2);
    expect(store.leaseUntil).toBe(0);
    expect(store.job.queue).toEqual([{ t: "publish" }]);
  });

  test("最後沒東西要寫（小心模式每個 task 後已經寫過）：只 release，一次呼叫", async () => {
    const store = new MemoryStore();
    withJob(store);
    store.leaseUntil = T0 - 1; // 上一個 child 沒放、已過期 ⇒ 小心模式
    const r = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect([r.careful, r.tasks]).toEqual([true, 1]);
    expect(store.calls).toEqual(["acquire", "commit", "commit", "release"]);
    expect(store.leaseUntil).toBe(0);
  });

  test("D1 呼叫失敗：finally 放 lease，只放一次", async () => {
    // 收尾的 commit＋release 失敗（整個 batch 沒生效）⇒ finally 再 release
    const a = new MemoryStore();
    withJob(a);
    const commitA = a.commit.bind(a);
    a.commit = async (ops, opts) => {
      if (opts?.release !== undefined) {
        a.calls.push("commit+release");
        throw new Error("D1 壞了");
      }
      return commitA(ops, opts);
    };
    await expect(tick({ fetch: fakePtt(siteFor()).fetch, store: a, ...clockSleep(T0), cpuBudgetMs: 0 })).rejects.toThrow("D1 壞了");
    expect(a.calls).toEqual(["acquire", "commit+release", "release"]);
    expect(a.leaseUntil).toBe(0);

    // 中間的 flush 失敗
    const b = new MemoryStore();
    withJob(b);
    b.commit = async () => {
      b.calls.push("commit");
      throw new Error("D1 壞了");
    };
    await expect(tick({ fetch: fakePtt(siteFor()).fetch, store: b, ...clockSleep(T0), cpuBudgetMs: 100, flushEvery: 1 })).rejects.toThrow("D1 壞了");
    expect(b.calls).toEqual(["acquire", "commit", "release"]);
    expect(b.leaseUntil).toBe(0);
  });

  test("lease 已經不是自己的（過期後被別的 child 拿走）：收尾照寫 job，lease 不動", async () => {
    const store = new MemoryStore();
    withJob(store);
    const ptt = fakePtt(siteFor());
    const fetch = (u, init) => ((store.leaseUntil = 999), ptt.fetch(u, init));
    await tick({ fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(store.calls).toEqual(["acquire", "commit+release"]);
    expect(store.leaseUntil).toBe(999);
    expect(store.job.queue).toEqual([{ t: "publish" }]);
  });
});

describe("cron 的第一個 child 落在剛起來的 isolate：只暖機", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const small = { t: "detail", b: "Small", f: file(NOW - 600, "006") };
  const withJob = (store) => {
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [small, { t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
  };
  const run = async (first, invocation) => {
    const store = new MemoryStore();
    withJob(store);
    const ptt = fakePtt(siteFor());
    const r = await tick({ fetch: ptt.fetch, store, ...clockSleep(T0), cpuBudgetMs: 3.6, first, invocation });
    return { r, store, ptt };
  };

  test("first 而且 invocation ≤ YOUNG_INVOCATIONS：不做 task、不呼叫 store（不拿 lease）、不抓 ptt.cc", async () => {
    for (const invocation of [1, 2, YOUNG_INVOCATIONS]) {
      const { r, store, ptt } = await run(true, invocation);
      expect(r).toEqual({ warmup: true });
      expect(store.calls).toEqual([]);
      expect(store.leaseUntil).toBe(0);
      expect(ptt.calls).toEqual([]);
      expect(tickSummary(r)).toEqual({ warmup: true });
      expect(childLog(tickSummary(r), invocation)).toBe(
        `child：暖機（cron 的第一個 child、isolate 剛起來），不做 task、不碰 D1，isolate 第 ${invocation} 次呼叫`,
      );
    }
  });

  test("first 但 isolate 不新、不是 first 的新 isolate、沒傳 invocation：照常做 task", async () => {
    for (const [first, invocation] of [[true, YOUNG_INVOCATIONS + 1], [false, 2], [true, undefined]]) {
      const { r, store } = await run(first, invocation);
      expect([first, invocation, r.warmup, r.tasks > 0]).toEqual([first, invocation, undefined, true]);
      expect(store.calls[0]).toBe("acquire");
    }
  });

  test("經 fanOut：暖機不讓 cron 停，算一次呼叫；下一個 child 不是 first、用 budgetMs，在同一個 isolate 做 task", async () => {
    const store = new MemoryStore();
    withJob(store);
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor());
    let invocations = 1; // 第 1 次是 cron 的 parent 自己
    const seen = [];
    const child = async (cpuBudgetMs, first) => {
      seen.push([cpuBudgetMs, first]);
      return tickSummary(await tick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first, invocation: ++invocations }));
    };
    const rs = await fanOut({ run: child, clock: cs.clock, sleep: cs.sleep });
    expect(rs[0]).toEqual({ warmup: true });
    expect(seen.slice(0, 2)).toEqual([[1.7, true], [3.6, false]]);
    expect(rs[1].tasks).toBeGreaterThan(0);
    expect(rs.at(-1).finished).toBe(true);
    expect(rs.slice(1).some((r) => r.warmup)).toBe(false);
    // 上限也算暖機那次
    withJob(store);
    invocations = 1;
    expect(await fanOut({ run: child, clock: cs.clock, sleep: cs.sleep, maxCalls: 1 })).toEqual([{ warmup: true }]);
  });
});

describe("child 的診斷 log", () => {
  test("tickSummary 帶各種 task 的個數、各種 task 讀的 KB、寫進 D1 的 job JSON 長度；childLog 全部取自它", async () => {
    const store = new MemoryStore();
    const results = await runRound(store, fakePtt(siteFor()), clockSleep(T0));
    const first = tickSummary(results[0]);
    expect(first.kinds).toEqual({ hot: 1 });
    expect(Object.keys(first.kbBy)).toEqual(["hot"]);
    expect(results[0].readBy.hot).toBeGreaterThan(0);
    expect(first.jobLen).toBeGreaterThan(0);
    // 最後一個 child 寫的 job ＝ store 裡的 job
    expect(results.at(-1).jobLen).toBe(JSON.stringify(store.job).length);
    const sum = (k) => results.reduce((n, r) => n + (r.kinds?.[k] ?? 0), 0);
    expect(["hot", "search", "pick", "detail", "finish", "publish"].map(sum)).toEqual([1, 3, 2, 5, 2, 1]);
    const withDetail = results.find((r) => r.kinds?.detail);
    expect(withDetail.readBy.detail).toBeGreaterThan(0);

    const s = { ...tickSummary(withDetail), kinds: { search: 1, detail: 3 }, kbBy: { search: 12, detail: 340 }, jobLen: 5321 };
    const line = childLog(s, 1);
    for (const part of [`${s.tasks} 個 task（search 1 detail 3）`, `${s.fetches} 個請求`, `${s.kb} KB（search 12 detail 340）`, `${s.storeCalls} 次 D1`, `${s.rows} 列`, "job 5321 字元", `估計 ${s.cpuEst} ms`, "第 1 次呼叫（新）"])
      expect(line).toContain(part);
    expect(childLog(s, 7)).toContain("第 7 次呼叫");
    expect(childLog(s, YOUNG_INVOCATIONS)).toContain(`第 ${YOUNG_INVOCATIONS} 次呼叫（新）`);
    expect(childLog(s, YOUNG_INVOCATIONS + 1)).not.toContain("新");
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
  test("每次呼叫 child 前睡 GAP_MS，child 回報 finished／idle／skipped／retry／錯誤就停（warmup 不停）", async () => {
    for (const stop of [{ finished: true }, { idle: true }, { skipped: true }, { retry: true }]) {
      const cs = clockSleep(T0);
      const seq = [{ warmup: true }, { left: 9 }, { left: 5 }, stop, { left: 1 }];
      const rs = await fanOut({ run: async () => seq.shift(), clock: cs.clock, sleep: cs.sleep });
      expect(rs).toEqual([{ warmup: true }, { left: 9 }, { left: 5 }, stop]);
      expect(cs.sleeps).toEqual([GAP_MS, GAP_MS, GAP_MS, GAP_MS]);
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

  test("第一次呼叫傳 firstBudgetMs 和 first = true，之後傳 budgetMs 和 false（預設 1.7／3.6）", async () => {
    const seen = [];
    const run = async (b, first) => (seen.push([b, first]), seen.length < 4 ? { left: 1 } : { finished: true });
    await fanOut({ run, ...clockSleep(T0) });
    expect(seen).toEqual([[1.7, true], [3.6, false], [3.6, false], [3.6, false]]);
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
    const run = async (cpuBudgetMs, first) => tickSummary(await tick({ fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first }));
    const rs = await fanOut({ run, clock: cs.clock, sleep: cs.sleep });
    expect(rs.at(-1).finished).toBe(true);
    expect(rs.length).toBeGreaterThan(1);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(GAP_MS);
    expect((await store.headlines()).map((h) => h.board)).toEqual(["Stock", "Small"]);
  });
});
