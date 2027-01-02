import { describe, test, expect } from "vitest";
import {
  headlineSize,
  fileToAid,
  parseNrec,
  parseHotboards,
  parseSearch,
  countTags,
  findLinks,
  MAX_PICTURE_URL,
  pickDetail,
  buildHeadline,
  score,
  tick,
  tickSummary,
  fanOut,
  cronMinute,
  relayHalf,
  runTick,
  LEASE_MS,
  DRAIN_MS,
  CHILD_WALL_MS,
  HALF_MS,
  MINUTE_MS,
  PARENT_CALLS,
  RELAY_CALLS,
  BUSY_WAIT_MS,
  RELEASED_AFTER_KILL,
  FETCH_TIMEOUT_MS,
  SKEW_MS,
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
  threshold,
  searchPlan,
  qualifies,
  searchUrl,
  DECAY_OFFSET,
  DECAY_POWER,
  FLOOR_K,
  MIN_THRESHOLD,
  MAX_THRESHOLD,
  PASS2_PAGE,
  PASS2_SLACK_SEC,
  HOT_BOARDS,
  HOT_CPU_MS,
  HOT_PAGE_BYTES,
  FIRST_BUDGET_MS,
  BUDGET_MS,
  MAX_SEARCH_PAGES,
  MAX_TRIES,
  HISTORY_SEC,
  OUTAGE_BOARDS,
  OUTAGE_ARTICLES,
  SEARCH_PAGE_MARK,
  mergeCandidates,
  detailFloor,
  recordKeepSec,
  RECORD_KEEP_SEC,
  RECORD_SHRINK_BYTES,
  RECORD_STOP_BYTES,
  RECORD_CAND_MS,
  parseCoverStory,
  jpttUrl,
  JPTT_BOARDS,
  JPTT_EVERY_SEC,
  JPTT_BOARD_MS,
  JPTT_TIMEOUT_MS,
  JPTT_PAUSE_MS,
  NEWS_TRIES,
  NEWS_BACKLOG,
  NEWS_PER_CHILD,
  LINKS_PER_READ,
  LINKS_SCANNED,
  NEWS_BOARD_MS,
  urlId,
  RANK_BODY,
  RANK_COMMENT,
  RANK_QUOTE,
  NEWS_ROUND_MS,
  reviewBoards,
  reviewMonth,
  taiwanDay,
} from "../src/core.js";
import { NEWS_MS } from "../src/news.js";
import { MemoryStore } from "./memory-store.js";
import { hotHtml, searchHtml, realSearchSample, articleHtml, linkHtml, SIGNATURE_HTML, file, fakePtt, previewHtml, clockSleep, T0, NOW, siteFor, runRound, parseSearchUrl, coverStory } from "./fixtures.js";

// store 裡這板本輪的 candidates（搜尋頁＋內文計數；不含 job 裡還沒 finish 的計數）。
const candsOf = async (store, b, round) => {
  const { pages, entries } = await store.candidates(b, round);
  return mergeCandidates(pages, entries);
};

describe("純函式", () => {
  test("頭條大小：≥1000 ⇒ 25，否則 人氣/100 四捨五入，至少 1 篇", () => {
    expect([4437, 1000, 999, 949, 150, 149, 50, 49, 0].map(headlineSize)).toEqual([25, 25, 10, 9, 2, 1, 1, 1, 1]);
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

  test("分數隨時間衰減，分子相同時新的高：分子 / (小時 + 1.5)^1.5", () => {
    expect([DECAY_OFFSET, DECAY_POWER]).toEqual([1.5, 1.5]);
    const now = 1_800_000_000;
    expect(score(100, now, now)).toBeCloseTo(54.4331, 4); // 100 / 1.5^1.5
    expect(score(100, now - 3 * 3600, now)).toBeCloseTo(10.4757, 4); // 100 / 4.5^1.5
    expect(score(100, now - 24 * 3600, now)).toBeCloseTo(0.776586, 5); // 100 / 25.5^1.5
    expect(score(100, now + 60, now)).toBe(score(100, now, now)); // 本輪開始後才發的文：年齡算 0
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
  test("跑完整一輪：頭條大小、排序、略過不在名單上的板、不抓第二頁以後", async () => {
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
    // Small 這輪沒出現在熱門看板、也搜不到文章：在名單上 ⇒ 還在，只是沒有頭條。
    expect(heads.map((h) => [h.board, h.items.length, h.round])).toEqual([["Stock", 2, store.job.slot], ["Small", 0, store.job.slot]]);
    const titles = heads[0].items.map((i) => i.title);
    expect(titles).toContain("新文");
    expect(titles).toContain("二十小時");
    expect(titles).not.toContain("四十"); // 24h 內但沒再搜到 ⇒ 移出
    expect(heads[0].items.find((i) => i.title === "二十小時").cached).toBe(true);
  });

  test("ptt.cc 暫時錯誤：這個 tick 停下（retry），下個 tick 重試成功", async () => {
    const store = new MemoryStore();
    const url = "https://www.ptt.cc/bbs/Stock/search?page=1&q=recommend%3A2";
    const ptt = fakePtt(siteFor(), { failOnce: new Set([url]) });
    const cs = clockSleep(T0);
    const results = await runRound(store, ptt, cs);
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results.filter((r) => r.retry)).toHaveLength(1);
    expect(ptt.calls.filter((u) => u === url)).toHaveLength(2);
    expect((await store.headlines())[0].items).toHaveLength(4);
    expect(store.job.errors).toEqual([]);
  });

  test("一輪做完、還不到下一輪：child 只讀一次 job（不寫 D1）；到了下一輪照常做，最後寫一次", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await runRound(store, fakePtt(siteFor()), cs);
    cs.advance(60_000);
    store.calls = [];
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, clock: cs.clock, sleep: cs.sleep });
    expect(r.idle).toBe(true);
    expect(store.calls).toEqual(["readJob"]);
    expect(store.commits).toBeGreaterThan(0);
    const commits = store.commits;
    cs.advance(ROUND_SEC * 1000);
    store.calls = [];
    const next = await tick({ fetch: fakePtt(siteFor()).fetch, store, clock: cs.clock, sleep: cs.sleep });
    expect(next.idle).toBeUndefined();
    expect(store.calls[0]).toBe("readJob");
    expect(store.calls.at(-1)).toBe("commit");
    expect(store.calls.filter((c) => c.includes("release") || c === "acquire")).toEqual([]);
    expect(store.commits).toBeGreaterThan(commits);
  });

  test("acquire 的三種結果：got（拿 lease）／idle（本輪做完，不拿）／busy（別人拿著）；release 只放自己的", async () => {
    const store = new MemoryStore();
    const slot = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    expect(await store.acquire(T0, T0 + 1000, slot)).toEqual({ status: "got", interrupted: false });
    expect(await store.acquire(T0 + 500, T0 + 2000, slot)).toEqual({ status: "busy", interrupted: false });
    // 本輪做完：lease 還被拿著也回 idle（不必等），lease 不動
    store.job = { slot, finishedAt: T0, queue: [] };
    expect(await store.acquire(T0 + 500, T0 + 2000, slot)).toEqual({ status: "idle", interrupted: false });
    expect(store.leaseUntil).toBe(T0 + 1000);
    // 上一輪做完的 job ⇒ 照常拿 lease（child 會開新一輪）
    await store.release(T0 + 999);
    expect(store.leaseUntil).toBe(T0 + 1000);
    await store.release(T0 + 1000);
    expect(await store.acquire(T0 + 500, T0 + 2000, slot + ROUND_SEC)).toEqual({ status: "got", interrupted: false });
    expect(store.leaseUntil).toBe(T0 + 2000);
    // 沒 release、等 lease 過期才拿到 ⇒ interrupted；放的是 RELEASED_AFTER_KILL 也是
    expect(await store.acquire(T0 + 2500, T0 + 3000, slot + ROUND_SEC)).toEqual({ status: "got", interrupted: true });
    await store.release(T0 + 3000, RELEASED_AFTER_KILL);
    expect(await store.acquire(T0 + 2500, T0 + 4000, slot + ROUND_SEC)).toEqual({ status: "got", interrupted: true });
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
    const ptt = fakePtt(shifted);
    await runRound(store, ptt, clockSleep(T0));
    const ops = store.written;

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
    expect(ptt.calls.filter((u) => u === articleUrl("Stock", moved.file))).toHaveLength(1);
  });

  test("內文頁 404（被刪）⇒ 本輪頭條不算這篇；下一輪又搜到、內文正常就回來", async () => {
    const site = siteFor();
    const gone = file(NOW - 3600, "002");
    let deleted = true;
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await runRound(store, fakePtt((u) => (deleted && u.includes(gone) ? undefined : site(u))), cs);
    expect((await store.headlines())[0].items.map((i) => i.title)).toEqual(["爆文", "十五", "二十小時"]);
    // 沒抓到計數 ⇒ 那板的列裡沒有這篇（下一輪又搜到就再抓）
    expect(store.boards.get("Stock").v[gone]).toBeUndefined();

    deleted = false;
    cs.advance(ROUND_SEC * 1000);
    await runRound(store, fakePtt((u) => (deleted && u.includes(gone) ? undefined : site(u))), cs);
    expect((await store.headlines())[0].items.map((i) => i.title)).toContain("四十");
  });

  test("prune：收掉別輪的搜尋頁和 24 小時沒再寫的板的內文計數", async () => {
    expect(DETAIL_KEEP_SEC).toBe(24 * 3600);
    const store = new MemoryStore();
    const round = 1_800_000_000;
    const c = (r) => ({ a: [1, 0, 0, r] });
    await store.commit([
      { type: "seen", board: "S", page: 1, round, rows: [] },
      { type: "seen", board: "S", page: 2, round: round - ROUND_SEC, rows: [] },
      { type: "detailBoard", board: "Keep", round: round - DETAIL_KEEP_SEC, entries: c(round - DETAIL_KEEP_SEC) },
      { type: "detailBoard", board: "Keep5h", round: round - 5 * 3600, entries: c(round - 5 * 3600) },
      { type: "detailBoard", board: "Old", round: round - DETAIL_KEEP_SEC - ROUND_SEC, entries: c(round - DETAIL_KEEP_SEC - ROUND_SEC) },
    ]);
    // publish 交出的 prune
    store.job = { slot: round, now: round + 30, startedAt: round * 1000, queue: [{ t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
    await tick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(round * 1000 + 30_000) });
    expect([...store.seen.keys()]).toEqual(["S/1"]);
    expect([...store.boards.keys()].sort()).toEqual(["Keep", "Keep5h"]);
  });
});

describe("候選門檻與兩段搜尋", () => {
  const H = 3600;
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  // 假 ptt.cc：boards ＝ { 板: [{ file, posted, nrec, title }] }，搜尋照 ptt.cc 只回傳 nrec ≥ recommend:T 的，
  // 由新到舊、一頁 20 篇，還有更舊的就有「上頁」。
  const siteOf = (boards, { hot = [], counts = {} } = {}) => (u) => {
    if (u.endsWith("/hotboards.html")) return hotHtml(hot);
    const q = parseSearchUrl(u);
    if (q) {
      const rows = (boards[q.board] ?? []).filter((r) => r.nrec >= q.min).sort((a, b) => b.posted - a.posted);
      const page = rows.slice((q.page - 1) * 20, q.page * 20);
      return page.length ? searchHtml(q.board, page, { older: rows.length > q.page * 20 }) : undefined;
    }
    const m = /\/(M\.\d+\.A\.\w+)\.html$/.exec(u);
    if (m) return articleHtml(counts[m[1]] ?? { push: 0, boo: 0, arrow: 0 });
    return undefined;
  };
  // 跑 tick 直到 queue 開頭是這板的 pick（search 做完），回傳 ptt.cc 請求。
  async function searchBoard(store, site, board, s, fetch) {
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [{ t: "search", b: board, p: 1 }], boards: { [board]: { nuser: 5000, size: 25, s } }, fetches: 0, done: 0, errors: [] };
    const ptt = site ? fakePtt(site) : { fetch, calls: [] };
    const cs = clockSleep(T0);
    for (let i = 0; i < 100 && store.job.queue[0].t === "search"; i++) {
      // 預算 0 ⇒ 每個 tick 只做一個 task，停在 pick 之前
      await tick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, warmupTasks: 0, cpuBudgetMs: 0 });
      cs.advance(60_000);
    }
    return ptt.calls;
  }
  const minOf = (u) => parseSearchUrl(u).min;
  const searches = (calls) => calls.filter((u) => parseSearchUrl(u));
  // 每 10 分鐘一篇，從 1 分鐘前到 26 小時前；列表分數輪流 2、4、6、8、10、12、15。
  const many = Array.from({ length: 157 }, (_, i) => {
    const posted = NOW - 60 - i * 600;
    return { file: file(posted, (0x100 + i).toString(16).toUpperCase()), posted, nrec: [2, 4, 6, 8, 10, 12, 15][i % 7], title: `#${i}` };
  });

  test("門檻：ceil(0.4 ×（S × (小時 + 1.5)^1.5 ＋ 2）)，夾在 2–11；S ＝ 0 ⇒ 都是 2", () => {
    expect([FLOOR_K, MIN_THRESHOLD, MAX_THRESHOLD]).toEqual([0.4, 2, 11]);
    const ages = [0, 1, 3, 6, 12, 24].map((h) => h * H);
    const row = (s) => ages.map((a) => threshold(a, s));
    expect(row(0)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(row(-3)).toEqual([2, 2, 2, 2, 2, 2]); // 第 N 篇分子是負的
    // S ＝ 1：0 時 ceil(0.4 × (1.837 ＋ 2)) ＝ 2；3 小時 ceil(0.4 × (9.546 ＋ 2)) ＝ 5；6 小時 ceil(0.4 × (20.54 ＋ 2)) ＝ 10
    expect(row(1)).toEqual([2, 3, 5, 10, 11, 11]);
    // S ＝ 2：0 時 ceil(0.4 × (3.674 ＋ 2)) ＝ 3
    expect(row(2)).toEqual([3, 4, 9, 11, 11, 11]);
    expect(row(10)).toEqual([9, 11, 11, 11, 11, 11]);
    expect(row(Infinity)).toEqual([11, 11, 11, 11, 11, 11]); // 舊版的固定 recommend:11
    // 年齡越大門檻越高（不會變低）
    for (const s of [0.05, 0.3, 1, 2.5, 7]) {
      let last = 0;
      for (let a = 0; a <= 24 * H; a += 300) {
        const t = threshold(a, s);
        expect(t).toBeGreaterThanOrEqual(last);
        last = t;
      }
    }
  });

  test("searchPlan：hi ＝ thr(24 小時)、lo ＝ thr(0)；lo < hi 才有第二段，翻到門檻還低於 hi 的最大年齡＋5 分鐘", () => {
    expect(PASS2_SLACK_SEC).toBe(300);
    expect(searchPlan(0)).toEqual({ s: 0, hi: 2, lo: 2, age2: 0 });
    expect(searchPlan(20)).toMatchObject({ hi: 11, lo: 11, age2: 0 }); // thr(0) 已經是 11
    // 舊版 job 的 boards 沒有 s ⇒ 跟舊版一樣只搜 recommend:11
    expect(searchPlan(undefined)).toMatchObject({ hi: 11, lo: 11, age2: 0 });
    for (const s of [0.05, 0.3, 1, 2.5, 7]) {
      const { hi, lo, age2 } = searchPlan(s);
      expect([hi, lo]).toEqual([threshold(WINDOW_SEC, s), threshold(0, s)]);
      expect(lo).toBeLessThan(hi);
      const edge = age2 - PASS2_SLACK_SEC;
      expect(threshold(edge - 1, s)).toBeLessThan(hi);
      expect(threshold(edge + 1, s)).toBe(hi);
    }
    // S ＝ 1：((11 − 1) / 0.4 − 2)^(2/3) − 1.5 ＝ 23^(2/3) − 1.5 ≈ 6.587 小時
    expect(searchPlan(1).age2 / H).toBeCloseTo(6.587 + 5 / 60, 2);
  });

  test("候選文章依年齡濾：年輕的低分文章合格，同樣分數的舊文章不合格", () => {
    // S ＝ 1：30 分鐘的門檻 2、5 小時的門檻 ceil(0.4 × (6.5^1.5 ＋ 2)) ＝ 8
    expect(qualifies({ nrec: 3, posted: NOW - 1800 }, NOW, 1)).toBe(true);
    expect(qualifies({ nrec: 3, posted: NOW - 5 * H }, NOW, 1)).toBe(false);
    expect(qualifies({ nrec: 8, posted: NOW - 5 * H }, NOW, 1)).toBe(true);
    expect(qualifies({ nrec: 100, posted: NOW - 23 * H }, NOW, 1)).toBe(true);
    expect(qualifies({ nrec: 10, posted: NOW - 23 * H }, NOW, 1)).toBe(false);
  });

  test("hot 讀上一輪頭條的第 N 篇（N ＝本輪大小），用本輪的 now 重算成 S；不到 N 篇或沒有頭條 ⇒ 0", async () => {
    const store = new MemoryStore();
    const item = (k, num, ageH) => ({ file: file(NOW - ageH * H, "A0" + k), title: `${k}`, posted: NOW - ageH * H, num, rank: k });
    // Stock 本輪 25 篇、上一輪只有 3 篇；Small 本輪 1 篇，上一輪 2 篇：取第 1 篇
    store.heads.set("Stock", { board: "Stock", nuser: 4437, size: 25, round: SLOT - ROUND_SEC, items: [item(1, 90, 2), item(2, 50, 3), item(3, 20, 1)] });
    store.heads.set("Small", { board: "Small", nuser: 140, size: 2, round: SLOT - ROUND_SEC, items: [item(1, 18, 0.5), item(2, 5, 4)] });
    const r = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(r.kinds).toEqual({ hot: 1 });
    expect(store.calls).toEqual(["readJob", "hotBoards", "commit"]);
    expect(r.rows).toBe(2); // 頭條大小 > 0 的板各一列（Tiny 人氣 30 不算）
    expect(store.job.boards.Stock.s).toBe(0);
    expect(store.job.boards.Small.s).toBeCloseTo(score(18, NOW - 0.5 * H, NOW));
    expect(store.job.boards.Small.s).toBeCloseTo(18 / Math.pow(2, 1.5));
    expect(r.cpuEst).toBeCloseTo(CPU_COST.fixed + CPU_COST.fetch + (CPU_COST.perMB * r.bytes) / 1e6 + CPU_COST.store * 3 + CPU_COST.row * 2 + HOT_CPU_MS);
  });

  test("兩段搜尋：recommend:hi 翻到 24 小時、recommend:lo 翻到 age2；兩段都搜到的只算一次，只存合格的列", async () => {
    const s = 1;
    const { hi, lo, age2 } = searchPlan(s);
    expect([hi, lo]).toEqual([11, 2]);
    const store = new MemoryStore();
    const calls = searches(await searchBoard(store, siteOf({ Big: many }), "Big", s));
    const pass1 = calls.filter((u) => minOf(u) === hi);
    const pass2 = calls.filter((u) => minOf(u) === lo);
    expect(calls).toEqual([...pass1, ...pass2]);
    // 第一段：nrec ≥ 11 的每 7 篇有 2 篇。第 40 篇（第 2 頁最後一篇）23.2 小時 ⇒ 翻第 3 頁，那頁都超過 24 小時 ⇒ 停
    expect(pass1).toEqual([1, 2, 3].map((p) => searchUrl("Big", p, hi)));
    // 第二段：每頁 20 篇 ＝ 200 分鐘；age2 ≈ 6.67 小時 ⇒ 第 2 頁還沒超過、第 3 頁有超過的
    expect(pass2).toEqual([1, 2, 3].map((p) => searchUrl("Big", p, lo)));
    // 第一段第 3 頁沒有 24 小時內的、第二段第 3 頁沒有 age2 內的列 ⇒ 都不存
    expect([...store.seen.keys()]).toEqual(["Big/1", "Big/2", `Big/${PASS2_PAGE + 1}`, `Big/${PASS2_PAGE + 2}`]);
    // 存的列都合格、都在各段的年齡內
    for (const { page, rows } of store.seen.values()) {
      for (const r of rows) {
        expect(qualifies(r, NOW, s)).toBe(true);
        expect(NOW - r.posted).toBeLessThan(page > PASS2_PAGE ? age2 : WINDOW_SEC);
      }
    }
    // candidates ＝ 24 小時內合格的文章，每篇一次（兩段都搜到的 nrec ≥ 11 年輕文章去重）
    const want = many.filter((r) => NOW - r.posted < WINDOW_SEC && r.nrec >= threshold(NOW - r.posted, s)).map((r) => r.file);
    const cands = await candsOf(store, "Big", SLOT);
    expect(cands.map((c) => c.file).sort()).toEqual([...want].sort());
    const stored = [...store.seen.values()].reduce((n, x) => n + x.rows.length, 0);
    expect(stored).toBeGreaterThan(want.length); // 有重複
    expect(store.job.queue[0]).toEqual({ t: "pick", b: "Big", rows: stored });
    // pick：每篇只抓一次內文
    await tick({ fetch: fakePtt(siteOf({ Big: many })).fetch, store, ...clockSleep(T0 + 3600_000), cpuBudgetMs: 0 });
    const details = store.job.queue.filter((t) => t.t === "detail").map((t) => t.f);
    expect(details.sort()).toEqual([...want].sort());
  });

  test("lo ＝ hi ⇒ 沒有第二段：S ＝ 0 只搜 recommend:2、S 很大只搜 recommend:11", async () => {
    for (const [s, min] of [[0, 2], [20, 11]]) {
      const store = new MemoryStore();
      const calls = searches(await searchBoard(store, siteOf({ Big: many }), "Big", s));
      expect(new Set(calls.map(minOf))).toEqual(new Set([min]));
      expect([...store.seen.keys()].every((k) => Number(k.split("/")[1]) < PASS2_PAGE)).toBe(true);
      const want = many.filter((r) => NOW - r.posted < WINDOW_SEC && r.nrec >= min).length;
      expect(await candsOf(store, "Big", SLOT)).toHaveLength(want);
    }
  });

  test("每段最多翻 MAX_SEARCH_PAGES 頁", async () => {
    // 每分鐘一篇、全部 nrec 15：第一段翻滿 30 頁（600 分鐘）就停；第二段也是
    const dense = Array.from({ length: 1500 }, (_, i) => ({ file: file(NOW - 60 - i * 60, "ABC"), posted: NOW - 60 - i * 60, nrec: 15, title: "t" }));
    const store = new MemoryStore();
    const calls = searches(await searchBoard(store, siteOf({ Big: dense }), "Big", 0.05));
    const { hi, lo, age2 } = searchPlan(0.05);
    expect(lo).toBeLessThan(hi);
    expect(age2).toBeGreaterThan(10 * H);
    expect(calls.filter((u) => minOf(u) === hi)).toHaveLength(MAX_SEARCH_PAGES);
    expect(calls.filter((u) => minOf(u) === lo)).toHaveLength(MAX_SEARCH_PAGES);
  });

  test("第一段的頁一直失敗：放棄後照樣做第二段，用已搜到的部分繼續", async () => {
    const s = 1;
    const site = siteOf({ Big: many });
    const bad = searchUrl("Big", 2, searchPlan(s).hi);
    const ok = fakePtt(site);
    // fakePtt 的 failOnce 只失敗一次，這裡每次都回 520
    const fetch = async (u, init) => (u === bad ? new Response("bad gateway", { status: 520 }) : ok.fetch(u, init));
    const store = new MemoryStore();
    await searchBoard(store, null, "Big", s, fetch);
    expect(store.job.errors.map((e) => e.task)).toEqual([{ t: "search", b: "Big", p: 2, rows: 20, tries: MAX_TRIES - 1 }]);
    expect([...store.seen.keys()]).toEqual(["Big/1", `Big/${PASS2_PAGE + 1}`, `Big/${PASS2_PAGE + 2}`]);
    expect(store.job.queue[0].t).toBe("pick");
  });

  test("整輪（記憶體 store）：第二輪的門檻來自第一輪頭條的第 N 篇，低於門檻的舊文章不是候選、不抓內文", async () => {
    // Mid 人氣 300 ⇒ 頭條 3 篇。第一輪沒有上一輪頭條 ⇒ 門檻 2：5 篇都是候選，頭條 A、B、E。
    // 第二輪（30 分鐘後）S ＝ E 的分數 1 / (0.7 小時 + 1.5)^1.5 ≈ 0.306 ⇒ hi 11、lo 2：
    // D（10.5 小時、列表 5 分）門檻 ceil(0.4 × (0.306 × 12^1.5 ＋ 2)) ＝ 6 ⇒ 不合格；C（5.5 小時、8 分）門檻 4 ⇒ 合格。
    const art = (k, ageH, nrec) => ({ file: file(NOW - Math.round(ageH * H), "B0" + k), posted: NOW - Math.round(ageH * H), nrec, title: k });
    const rows = [art("A", 1, 50), art("B", 3, 30), art("C", 5, 8), art("D", 10, 5), art("E", 0.2, 3)];
    const counts = Object.fromEntries(rows.map((r) => [r.file, { push: r.nrec, boo: 0, arrow: 0 }]));
    const site = siteOf({ Mid: rows }, { hot: [["Mid", 300]], counts });
    const store = new MemoryStore(["Mid"]);
    const cs = clockSleep(T0);
    const p1 = fakePtt(site);
    await runRound(store, p1, cs);
    expect((await store.headlines())[0].items.map((i) => i.title)).toEqual(["A", "B", "E"]);
    expect(searches(p1.calls).map(minOf)).toEqual([2]);

    cs.advance(ROUND_SEC * 1000);
    const p2 = fakePtt(site);
    await runRound(store, p2, cs);
    const now2 = store.job.now;
    expect(store.job.boards.Mid.s).toBeCloseTo(score(1, rows[4].posted, now2));
    expect(searches(p2.calls).map(minOf)).toEqual([11, 2]);
    const cands = (await candsOf(store, "Mid", store.job.slot)).map((c) => c.title).sort();
    expect(cands).toEqual(["A", "B", "C", "E"]);
    expect(p2.calls.some((u) => u.includes(rows[3].file))).toBe(false);
    expect(p1.calls.some((u) => u.includes(rows[3].file))).toBe(true);
    // 30 分鐘後 C（分子 6、5.5 小時）的分數 0.324 超過 E（分子 1、0.7 小時）的 0.306
    expect((await store.headlines())[0].items.map((i) => i.title)).toEqual(["A", "B", "C"]);
  });
});

describe("被平台中止的 child（parent 的 RPC 失敗）", () => {
  const detailOf = (hex) => (u) => u.includes(`.A.${hex}.html`);
  // 抓到 poison 的網址就永遠不回來：tick 停在那裡，之後的程式都不會跑，跟被平台中止一樣。
  // run 跑一個 child：卡住 ⇒ 丟錯（parent 看到的 RPC 失敗）。
  function poisoned(site, isPoison, opts) {
    const ptt = fakePtt(site, opts);
    let hit = () => {};
    const fetch = (u, init) => {
      if (!isPoison(u)) return ptt.fetch(u, init);
      ptt.calls.push(u);
      hit();
      return new Promise(() => {});
    };
    const run = (args) =>
      new Promise((resolve, reject) => {
        hit = () => reject(new Error("Worker exceeded CPU time limit."));
        tick({ ...args, fetch }).then(resolve, reject);
      });
    return { run, calls: ptt.calls };
  }
  // 每分鐘一個 cron（cronMinute，一分鐘 maxCalls 個 child，不叫 relay），直到這輪做完；回傳每個 child 的結果和 log。
  async function children(store, ptt, cs, { maxCalls = 1, ...opts } = {}) {
    const out = [];
    for (let i = 0; i < 50; i++) {
      await cronMinute({
        store,
        clock: cs.clock,
        sleep: cs.sleep,
        parentCalls: maxCalls,
        relayCalls: 0,
        run: async (budget, first, lease) => {
          const logs = [];
          const before = ptt.calls.length;
          const o = { logs };
          out.push(o);
          try {
            const args = { store, clock: cs.clock, sleep: cs.sleep, log: (m) => logs.push(m), cpuBudgetMs: 100, warmupTasks: 0, ...opts };
            Object.assign(o, await ptt.run({ ...args, lease: lease.token, careful: lease.careful }));
            o.finished = !!o.job?.finishedAt;
            return o;
          } catch (e) {
            o.died = true;
            throw e;
          } finally {
            o.urls = ptt.calls.slice(before);
          }
        },
      });
      if (out.at(-1)?.finished) return out;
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
    store.commit = (ops, token) => (jobs.push(...ops.filter((o) => o.type === "job").map((o) => structuredClone(o.job))), commit(ops, token));
    const out = await children(store, ptt, cs);

    // 這一分鐘的最後一個 child 被中止 ⇒ parent 放 lease 時記 -1 ⇒ 下一分鐘的第一個 child 小心模式
    expect(out.map((r) => [!!r.died, careful(r)])).toEqual([[true, false], [false, true]]);
    expect(out[1].careful).toBe(true);
    // 第一個 child 每 5 個 task 寫一次 job（hot、兩頁搜尋、pick、detail 001）⇒ 不重做；之後的 detail 002 重做
    expect(out[1].urls.some((u) => u.includes("hotboards") || u.includes("/Stock/search"))).toBe(false);
    const count = (hex) => ptt.calls.filter(detailOf(hex)).length;
    expect([count("001"), count("002"), count("003"), count("004")]).toEqual([1, 2, 2, 1]);
    // 小心模式：每個 task 開始前寫進 D1 的 job，queue 開頭就是這個 task、kills 1
    const marked = jobs.filter((j) => j.queue[0]?.kills === 1).map((j) => j.queue[0].t);
    expect(marked).toEqual(["detail", "detail", "detail", "finish", "search", "pick", "detail", "finish", "publish"]);
    expect(out[1].tasks).toBe(marked.length);
    expect(store.job.errors).toEqual([]);
    expect(await titles(store)).toEqual(await clean());
  });

  test("pick 前不寫 job（搜尋頁跟 pick 的讀取同一個 batch 寫）：pick 之後就被中止 ⇒ 下一個 child 重做 hot、搜尋、pick，結果一樣", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    let left = 1;
    const ptt = poisoned(siteFor(), (u) => detailOf("001")(u) && left-- > 0);
    const out = await children(store, ptt, cs, { flushEvery: 100 });
    // 小心模式的 child 每個 task 寫兩次 D1，做到 subrequest 上限就停，下一分鐘的 child 接著做
    expect(out.slice(0, 2).map((r) => [!!r.died, careful(r)])).toEqual([[true, false], [false, true]]);
    expect(out.slice(2).some((r) => r.died || careful(r))).toBe(false);
    // 第一個 child 的搜尋頁已經在 pick 的 batch 寫進 D1，但 job 沒寫 ⇒ 全部重做
    expect(out[0].urls.filter((u) => u.includes("/Stock/search"))).toHaveLength(2);
    expect(out[1].urls.filter((u) => u.includes("hotboards") || u.includes("/Stock/search"))).toHaveLength(3);
    expect(store.written.filter((o) => o.type === "seen" && o.board === "Stock").map((o) => o.page)).toEqual([1, 2, 1, 2]);
    expect([...store.seen.keys()].sort()).toEqual(["Small/1", "Stock/1", "Stock/2"]);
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

  test("同一分鐘裡：被中止的 child 之後，parent 叫的下一個 child 用小心模式，做完一個正常的 child 之後恢復", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    let left = 1;
    const ptt = poisoned(siteFor(), (u) => detailOf("003")(u) && left-- > 0);
    const out = await children(store, ptt, cs, { maxCalls: 15, cpuBudgetMs: 3.6 });
    const died = out.findIndex((r) => r.died);
    expect(died).toBeGreaterThan(0);
    expect(careful(out[died + 1])).toBe(true);
    expect(out.slice(died + 2).some(careful)).toBe(false);
    expect(store.leaseUntil).toBe(0);
    expect(await titles(store)).toEqual(await clean());
  });

  test("正常放的 lease、ptt.cc 暫時錯誤都不會進小心模式", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const url = "https://www.ptt.cc/bbs/Stock/search?page=1&q=recommend%3A2";
    const out = await children(store, poisoned(siteFor(), () => false, { failOnce: new Set([url]) }), cs);
    expect(out.some((r) => r.retry)).toBe(true);
    expect(out.every((r) => r.careful === false)).toBe(true);
    expect(out.some(careful)).toBe(false);
    expect(store.leaseUntil).toBe(0);
  });

  test("小心模式裡 handler 失敗（沒被中止）：照舊重試，kills 不增加", async () => {
    const store = new MemoryStore();
    const slot = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    const task = { t: "detail", b: "Small", f: file(NOW - 600, "006") };
    store.job = { slot, now: NOW, startedAt: T0, queue: [task, { t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
    const ptt = fakePtt(siteFor(), { failOnce: new Set([articleUrl("Small", task.f)]) });
    const r = await tick({ fetch: ptt.fetch, store, ...clockSleep(T0), careful: true });
    expect([r.careful, r.retry]).toEqual([true, true]);
    expect(store.job.queue[0]).toEqual({ ...task, tries: 1 });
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

  test("search 交給 pick 存了幾列、pick 交給 finish 列數", async () => {
    const store = new MemoryStore();
    await runRound(store, fakePtt(siteFor()), clockSleep(T0), { cpuBudgetMs: 0 });
    const tasks = store.written.flatMap((o) => (o.type === "job" ? o.job.queue.filter((t) => t.t === "pick" || t.t === "finish") : []));
    const uniq = (t) => [...new Map(tasks.filter((x) => x.t === t).map((x) => [x.b, x])).values()];
    // 第一輪沒有上一輪頭條 ⇒ 門檻都是 2、只有一段。Stock 兩頁存 3＋1 列（超過一天的不存）；Small 1 列。
    expect(uniq("pick")).toEqual([{ t: "pick", b: "Stock", rows: 4 }, { t: "pick", b: "Small", rows: 1 }]);
    // finish 的列數：候選文章＋內文計數（第一輪還沒有）＋本輪新抓的內文列
    expect(uniq("finish")).toEqual([{ t: "finish", b: "Stock", n: 4 + 4 }, { t: "finish", b: "Small", n: 1 + 1 }]);
  });

  test("pick 和 finish 的列數算進讀到的內文計數；24 小時前發的文章的內文計數不讀", async () => {
    const store = new MemoryStore();
    seed(store, "Stock", 1);
    const rows = store.seen.get("Stock/1").rows;
    const old = file(NOW - WINDOW_SEC - 3600, "ABC");
    const entries = Object.fromEntries([...rows.slice(0, 5).map((r) => r.file), old].map((f) => [f, [20, 0, 0, SLOT - ROUND_SEC]]));
    await store.commit([{ type: "detailBoard", board: "Stock", round: SLOT - ROUND_SEC, entries }]);
    expect(predictCost({ t: "pick", b: "Stock", rows: 20 }, false)).toBeCloseTo(CPU_COST.store + CPU_COST.row * 40);
    // 舊版 job 的 pick 只帶頁數：頁數 × 20 列
    expect(predictCost({ t: "pick", b: "Stock", pages: 1 }, false)).toBeCloseTo(CPU_COST.store + CPU_COST.row * 40);
    withJob(store, [{ t: "pick", b: "Stock", rows: 20 }]);
    const r = await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(r.rows).toBe(20 + 5);
    // 20 篇都到期（< 6 小時、上一輪抓的）；沒抓過的 15 篇會各多一列
    expect(store.job.queue.filter((t) => t.t === "detail")).toHaveLength(20);
    // detail 帶推文數：抓過的用上次的 推＋噓＋→（20），沒抓過的用列表推文分數（5）
    expect(store.job.queue.filter((t) => t.t === "detail").map((t) => t.n)).toEqual([...Array(5).fill(20), ...Array(15).fill(5)]);
    const finish = store.job.queue.at(-1);
    expect(finish).toEqual({ t: "finish", b: "Stock", n: 25 + 15 });
    // finish 另外算寫紀錄的 CPU：40 列裡約一半是候選文章
    expect(predictCost(finish, true)).toBeCloseTo(2 * CPU_COST.store + CPU_COST.row * 40 + RECORD_CAND_MS * 20);

    withJob(store, [finish]);
    const f = await tick({ fetch: noFetch, store, ...clockSleep(T0 + 60_000), cpuBudgetMs: 0 });
    expect(f.rows).toBe(20 + 5);
    expect(f.cpuEst).toBeCloseTo(CPU_COST.fixed + CPU_COST.store * f.storeCalls + CPU_COST.row * 25 + RECORD_CAND_MS * 20);
  });

  test("detail 的預估：fetch＋內文頁大小（10,000 B＋245 B × 推文數）；沒抓過的用列表分數、爆 ＝ 100", async () => {
    expect(pageBytes(0)).toBe(PAGE_BASE_BYTES);
    expect(pageBytes(400)).toBe(PAGE_BASE_BYTES + 400 * PAGE_BYTES_PER_COMMENT);
    expect(predictCost({ t: "detail", b: "S", f: "x", n: 400 }, false)).toBeCloseTo(CPU_COST.fetch + (CPU_COST.perMB * 108_000) / 1e6);
    // 舊版 job 的 detail 沒有 n ⇒ 當 0；小心模式多一次 flush
    expect(predictCost({ t: "detail", b: "S", f: "x" }, false)).toBeCloseTo(CPU_COST.fetch + (CPU_COST.perMB * 10_000) / 1e6);
    expect(predictCost({ t: "detail", b: "S", f: "x" }, true) - predictCost({ t: "detail", b: "S", f: "x" }, false)).toBeCloseTo(CPU_COST.store);
    // hot：fetch＋hotboards.html＋讀人氣紀錄和上一輪頭條第 N 篇的 1 次 D1 ＋ HOT_BOARDS 列＋HOT_CPU_MS；
    // history 的 hot 不抓列表。search 做完再看
    const hotD1 = CPU_COST.store + CPU_COST.row * HOT_BOARDS + HOT_CPU_MS;
    expect(predictCost({ t: "hot" }, false)).toBeCloseTo(CPU_COST.fetch + (CPU_COST.perMB * HOT_PAGE_BYTES) / 1e6 + hotD1);
    expect(predictCost({ t: "hot", history: true }, false)).toBeCloseTo(hotD1);
    expect(predictCost({ t: "hot" }, false)).toBeGreaterThan(FIRST_BUDGET_MS);
    expect(predictCost({ t: "search", b: "S", p: 1 }, false)).toBe(0);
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

  test("search 頁 404 ⇒ pick 帶已存的列數；最後一頁沒有 24h 內的不算", async () => {
    const store = new MemoryStore();
    withJob(store, [{ t: "search", b: "Gone", p: 1 }]);
    await tick({ fetch: fakePtt(() => undefined).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(store.job.queue[0]).toEqual({ t: "pick", b: "Gone", rows: 0 });

    const old = searchHtml("Stock", [{ file: file(NOW - 30 * 3600, "005"), nrec: 90, title: "超過一天" }], { older: true });
    withJob(store, [{ t: "search", b: "Stock", p: 3, rows: 37 }]);
    await tick({ fetch: fakePtt(() => old).fetch, store, ...clockSleep(T0 + 60_000), cpuBudgetMs: 0 });
    expect(store.job.queue[0]).toEqual({ t: "pick", b: "Stock", rows: 37 });
  });

  test("已做過 task 時，預估會超過預算的 pick／finish 留給下一個 child", async () => {
    // detail 之後 cpuEst 約 1.6（固定 0.75＋讀 job 0.35＋fetch 0.5），加收尾（最後的 flush）0.35 ⇒ 1.95。
    // pick／finish 前不先 flush：detail 的寫入跟讀取在同一個 batch（1 次 D1）。
    // pick 1 頁（搜尋結果＋內文計數各 20 列）：candidates 0.35＋40 列 0.28 ⇒ 2.6 < 4 做；10 頁：0.35＋400 列 2.8 ⇒ 5.1 不做。
    // finish 10 列：finishData 0.35＋0.07 ⇒ 2.4 < 4 做；300 列 ⇒ 0.35＋2.1 ⇒ 4.4 > 4 不做。
    // 這裡測的是一輪中間：關掉每輪開頭的暖機（warmupTasks）。
    for (const [next, done] of [
      [{ t: "pick", b: "Stock", rows: 20 }, true],
      [{ t: "pick", b: "Stock", rows: 200 }, false],
      [{ t: "finish", b: "Stock", n: 10 }, true],
      [{ t: "finish", b: "Stock", n: 300 }, false],
    ]) {
      const store = new MemoryStore();
      seed(store, "Stock", 10);
      withJob(store, [small, next]);
      const r = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 4, warmupTasks: 0 });
      expect([next, r.tasks]).toEqual([next, done ? 2 : 1]);
      if (!done) expect(store.job.queue[0]).toEqual(next);
    }
  });

  test("停止條件算進收尾（最後的 flush，1 次 D1）：估計＋預估沒超過、加上收尾會超過 ⇒ 留給下一個 child", async () => {
    // detail 之後約 1.6，finish 10 列預估 0.42 ⇒ 2.02；加收尾 0.35 ⇒ 2.37。
    const run = async (cpuBudgetMs) => {
      const store = new MemoryStore();
      seed(store, "Stock", 1);
      withJob(store, [small, { t: "finish", b: "Stock", n: 10 }]);
      return (await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs, warmupTasks: 0 })).tasks;
    };
    expect([await run(2.3), await run(2.6)]).toEqual([1, 2]);
    // cron 的第一個 child：pick 1 頁預估 0.63，加收尾 0.98
    const firstChild = async (cpuBudgetMs) => {
      const store = new MemoryStore();
      seed(store, "Stock", 1);
      withJob(store, [{ t: "pick", b: "Stock", rows: 20 }]);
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
    // 沒加：detail 之後 1.95（含收尾）＋finish 10 列 0.42 ⇒ 2.4 < 3.5 做；加 1.2 ⇒ 3.6 不做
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
    withJob(store, [{ t: "pick", b: "Stock", rows: 200 }]);
    const r = await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 2, first: true });
    expect(tickSummary(r)).toMatchObject({ finished: false, retry: false, left: 1, tasks: 0, rows: 0 });
    expect(store.calls).toEqual(["readJob"]);

    // 輕的 pick（1 頁 ⇒ 預估 0.35＋40 列 0.28，加收尾 0.35 ＝ 0.98 < 2）第一個 child 照做
    withJob(store, [{ t: "pick", b: "Stock", rows: 20 }]);
    const light = await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 2, first: true });
    expect(light.tasks).toBe(1);

    // 經 fanOut：第一個 child 回 0 個 task，fanOut 繼續叫下一個，它做這個 pick
    withJob(store, [{ t: "pick", b: "Stock", rows: 200 }]);
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor());
    const run = async (cpuBudgetMs, first) =>
      tickSummary(await tick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first }));
    const { results: rs } = await fanOut({ run, clock: cs.clock, sleep: cs.sleep, maxCalls: 2 });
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
    const { results: rs } = await fanOut({ run, clock: cs.clock, sleep: cs.sleep });
    expect(rs.map((x) => x.tasks)).toEqual([0, 1, 1, 1]);
    expect(rs.at(-1).finished).toBe(true);
  });
});

describe("hot 的 CPU 估計", () => {
  test("新一輪：cron 的第一個 child 不做 hot（預估比 1.7 大），下一個 child 只做 hot，估計含 HOT_CPU_MS", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor());
    const logs = [];
    const run = async (cpuBudgetMs, first) =>
      tickSummary(await tick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first, log: (m) => logs.push(m) }));
    const { results: rs } = await fanOut({ run, clock: cs.clock, sleep: cs.sleep, maxCalls: 2 });
    expect(rs[0].tasks).toBe(0);
    expect(logs.some((m) => m.startsWith("第一個 child 不做 hot"))).toBe(true);
    expect(rs[1].kinds).toEqual({ hot: 1 });
    expect(rs[1].cpuEst).toBeGreaterThan(HOT_CPU_MS + CPU_COST.fixed);
    expect(ptt.calls).toEqual(["https://www.ptt.cc/bbs/hotboards.html"]);
  });
});

describe("收尾：最後的 flush，一次 store 呼叫", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const small = { t: "detail", b: "Small", f: file(NOW - 600, "006") };
  const withJob = (store) => {
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [small, { t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
  };

  test("正常結束：讀 job、做完寫一次，child 不碰 lease", async () => {
    const store = new MemoryStore();
    withJob(store);
    const r = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(r.tasks).toBe(1);
    expect(store.calls).toEqual(["readJob", "commit"]);
    expect(r.storeCalls).toBe(2);
    expect(store.job.queue).toEqual([{ t: "publish" }]);
  });

  test("最後沒東西要寫（小心模式每個 task 後已經寫過）：不再呼叫 D1", async () => {
    const store = new MemoryStore();
    withJob(store);
    const r = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0, careful: true });
    expect([r.careful, r.tasks]).toEqual([true, 1]);
    expect(store.calls).toEqual(["readJob", "commit", "commit"]);
  });
});

describe("lease 一分鐘一個（cronMinute）", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const small = { t: "detail", b: "Small", f: file(NOW - 600, "006") };
  const withJob = (store, queue = [small, { t: "publish" }]) => {
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue, boards: {}, fetches: 0, done: 99, errors: [] };
  };
  // cron 的 child：照 Ticker.run 的樣子呼叫 runTick。
  const childOf = (store, ptt, cs, opts = {}) => (cpuBudgetMs, first, lease) =>
    runTick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first, lease: lease?.token, careful: lease?.careful, ...opts });

  test("parent 拿 lease（until ＝開始時間＋LEASE_MS）、parent 和 relay 的 child 都用它當 token、relay 回來後 parent 放成 0；一分鐘 lease 只寫 2 次", async () => {
    const store = new MemoryStore();
    withJob(store, [small, small, small, { t: "publish" }]);
    const cs = clockSleep(T0);
    const tokens = [];
    const run = childOf(store, fakePtt(siteFor()), cs, { cpuBudgetMs: 0 });
    const m = await cronMinute({ store, clock: cs.clock, sleep: cs.sleep, parentCalls: 2, run: (b, f, l) => (tokens.push(l), run(b, f, l)) });
    expect(m.status).toBe("got");
    expect(m.relayCalls).toBeGreaterThan(0);
    expect(tokens.map((l) => l.token)).toEqual(Array(tokens.length).fill(T0 + LEASE_MS));
    expect(m.results.at(-1).finished).toBe(true);
    expect(store.calls.filter((c) => c === "acquire" || c === "release")).toEqual(["acquire", "release"]);
    expect(store.calls[0]).toBe("acquire");
    expect(store.calls.at(-1)).toBe("release");
    expect(store.leaseUntil).toBe(0);
  });

  test("lease 涵蓋最後一個 child：relay 最晚 55 秒叫、child 20 秒內開始 task、請求最多等 15 秒", () => {
    expect(LEASE_MS).toBeGreaterThanOrEqual(MINUTE_MS + CHILD_WALL_MS + FETCH_TIMEOUT_MS);
    expect(DRAIN_MS).toBeGreaterThanOrEqual(CHILD_WALL_MS + FETCH_TIMEOUT_MS);
    // 一個 invocation 鏈最多 32 個：parent＋它的 child＋relay＋它的 child
    expect(1 + PARENT_CALLS + 1 + RELAY_CALLS).toBeLessThanOrEqual(32);
  });

  test("lease 別人拿著（busy）或本輪已做完（idle）：不叫 child、不放 lease", async () => {
    const store = new MemoryStore();
    withJob(store);
    store.leaseUntil = T0 + 30_000;
    const cs = clockSleep(T0);
    const run = () => {
      throw new Error("不該叫 child");
    };
    // busy：每秒再拿一次，到 BUSY_WAIT_MS 為止（9 次 acquire，busy 的 acquire 不寫）
    expect(await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep })).toEqual({ status: "busy", results: [], waited: BUSY_WAIT_MS });
    expect(store.leaseUntil).toBe(T0 + 30_000);
    expect(store.calls).toEqual(Array(9).fill("acquire"));
    store.calls.length = 0;
    store.leaseUntil = 0;
    store.job.finishedAt = T0;
    expect(await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep })).toEqual({ status: "idle", results: [], waited: 0 });
    expect(store.calls).toEqual(["acquire"]);
  });

  test("lease 被上一分鐘占著、幾秒內放了：每秒再拿一次，拿到就照常叫 child（窗口還是從 cron 開始算）", async () => {
    const store = new MemoryStore();
    withJob(store, [small, { t: "publish" }]);
    store.leaseUntil = T0 + 3500; // 上一分鐘沒放、3.5 秒後過期（例如 relay 失敗時放成現在＋DRAIN_MS）
    const cs = clockSleep(T0);
    const at = [];
    const run = childOf(store, fakePtt(siteFor()), cs);
    const m = await cronMinute({ store, clock: cs.clock, sleep: cs.sleep, run: (b, f, l) => (at.push([cs.clock(), l.token]), run(b, f, l)) });
    expect(m.status).toBe("got");
    expect(m.waited).toBe(4000);
    expect(m.interrupted).toBe(true);
    expect(at[0]).toEqual([T0 + 4000, T0 + 4000 + LEASE_MS]);
    expect(store.calls.filter((c) => c === "acquire")).toHaveLength(5);
    expect(store.leaseUntil).toBe(0);
  });

  test("child 寫 job 時 lease 已經不是這個 cron 的：job 不寫、child 回 lost，parent 停、不放 lease", async () => {
    const store = new MemoryStore();
    withJob(store);
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor());
    // 抓內文時 lease 過期、被下一個 cron 拿走
    const fetch = (u, init) => ((store.leaseUntil = T0 + 999_999), ptt.fetch(u, init));
    const logs = [];
    const m = await cronMinute({ store, clock: cs.clock, sleep: cs.sleep, run: childOf(store, { fetch }, cs, { log: (x) => logs.push(x) }) });
    expect(m.results).toEqual([{ lost: true }]);
    expect(store.job.queue).toEqual([small, { t: "publish" }]); // 沒寫到
    expect(store.leaseUntil).toBe(T0 + 999_999);
    expect(store.calls.includes("release")).toBe(false);
    expect(logs.some((x) => x.includes("lease 已經不是這個 cron 的"))).toBe(true);
  });

  test("child 開始時 lease 已經不是這個 cron 的：不抓 ptt.cc、不寫 D1", async () => {
    const store = new MemoryStore();
    withJob(store);
    store.leaseUntil = 123;
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(T0), lease: 456 });
    expect(r).toEqual({ lost: true });
    expect(tickSummary(r)).toEqual({ lost: true });
    expect(store.calls).toEqual(["readJob"]);
  });

  test("lease 快過期（剩不到一個請求的等待時間＋5 秒）就不開始新的 task", async () => {
    const store = new MemoryStore();
    withJob(store);
    store.leaseUntil = T0 + FETCH_TIMEOUT_MS + 4000;
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(T0), lease: store.leaseUntil });
    expect(r.tasks).toBe(0);
    store.leaseUntil = T0 + FETCH_TIMEOUT_MS + 6000;
    const ok = await tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), lease: store.leaseUntil, cpuBudgetMs: 0 });
    expect(ok.tasks).toBe(1);
  });

  test("child 自己丟錯（例如 D1 失敗）：回 error、parent 停，lease 照常放成 0（不是被中止）", async () => {
    const store = new MemoryStore();
    withJob(store);
    store.commit = async () => {
      throw new Error("D1 壞了");
    };
    const cs = clockSleep(T0);
    const logs = [];
    const m = await cronMinute({ store, clock: cs.clock, sleep: cs.sleep, run: childOf(store, fakePtt(siteFor()), cs, { log: (x) => logs.push(x) }) });
    expect(m.results).toEqual([{ error: "D1 壞了" }]);
    expect(m.careful).toBe(false);
    expect(store.leaseUntil).toBe(0);
    expect(logs).toContain("tick 失敗：D1 壞了");
  });

  test("RPC 失敗（child 被中止）：下一個 child 小心模式；最後一個 child 被中止 ⇒ lease 放成 -1，下一分鐘的第一個 child 小心模式", async () => {
    const store = new MemoryStore();
    withJob(store);
    const cs = clockSleep(T0);
    const seen = [];
    const ok = childOf(store, fakePtt(siteFor()), cs, { cpuBudgetMs: 0 });
    let kills = 1;
    const run = async (b, f, l) => {
      seen.push(l.careful);
      if (kills-- > 0) throw new Error("Worker exceeded CPU time limit.");
      return ok(b, f, l);
    };
    const m = await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep, parentCalls: 2, relayCalls: 0 });
    expect(seen).toEqual([false, true]);
    expect(m.results[0]).toEqual({ error: "Worker exceeded CPU time limit.", died: true });
    expect(m.careful).toBe(false);
    expect(store.leaseUntil).toBe(0);

    // 這一分鐘最後一個 child 被中止
    seen.length = 0;
    kills = 1;
    const m2 = await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep, parentCalls: 1, relayCalls: 0 });
    expect(m2.careful).toBe(true);
    expect(store.leaseUntil).toBe(RELEASED_AFTER_KILL);
    cs.advance(60_000);
    const m3 = await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep, parentCalls: 1, relayCalls: 0 });
    expect(m3.interrupted).toBe(true);
    expect(seen).toEqual([false, true]);
    expect(store.leaseUntil).toBe(0);
  });

  test("暖機的 child 不清掉小心模式：被中止之後下一個做事的 child 照樣小心", async () => {
    const seen = [];
    const seq = [() => Promise.reject(new Error("killed")), async () => ({ warmup: true }), async () => ({ tasks: 1, left: 1 }), async () => ({ tasks: 1, left: 1 })];
    const { careful } = await fanOut({ run: async (b, f, l) => (seen.push(l.careful), seq.shift()()), ...clockSleep(T0), maxCalls: 4 });
    expect(seen).toEqual([false, true, true, false]);
    expect(careful).toBe(false);
  });

  test("連續 MAX_KILLS＋1 次 RPC 失敗：這一分鐘不再叫 child", async () => {
    const { results, careful } = await fanOut({ run: async () => { throw new Error("rpc 壞了"); }, ...clockSleep(T0) });
    expect(results).toHaveLength(MAX_KILLS + 1);
    expect(careful).toBe(true);
  });

  test("舊版的 parent（沒傳 lease）叫到新版的 child：不做，回 skipped", async () => {
    const store = new MemoryStore();
    withJob(store);
    expect(await runTick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(T0) })).toEqual({ skipped: true });
    expect(store.calls).toEqual([]);
  });

  test("relay 叫不起來（RPC 失敗，例如部署交替時叫到沒有 relay 的舊版）：parent 把 lease 放成現在＋DRAIN_MS，下一分鐘小心模式", async () => {
    const store = new MemoryStore();
    withJob(store, [small, small, small, { t: "publish" }]);
    const cs = clockSleep(T0);
    const run = childOf(store, fakePtt(siteFor()), cs, { cpuBudgetMs: 0 });
    const m = await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep, parentCalls: 2, relay: async () => { throw new Error("no such method relay"); } });
    expect(m.relayError).toBe("no such method relay");
    expect(m.careful).toBe(true);
    expect(store.leaseUntil).toBe(cs.clock() + DRAIN_MS);
    cs.advance(DRAIN_MS);
    const seen = [];
    const m2 = await cronMinute({ store, clock: cs.clock, sleep: cs.sleep, run: (b, f, l) => (seen.push(l.careful), run(b, f, l)) });
    expect(m2.interrupted).toBe(true);
    expect(seen[0]).toBe(true);
  });

  test("relay 的 RPC 失敗時它叫的 child 還在跑：lease 換了值，那個 child 寫 job 時是 lost、不再抓", async () => {
    const store = new MemoryStore();
    withJob(store, [small, small, small, { t: "publish" }]);
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor());
    const run = childOf(store, ptt, cs, { cpuBudgetMs: 0 });
    let zombie;
    const relay = async ({ token, careful }) => {
      // relay 被中止：它叫的 child 之後才跑
      zombie = () => run(3.6, false, { token, careful });
      throw new Error("relay 被中止");
    };
    await cronMinute({ store, run, relay, clock: cs.clock, sleep: cs.sleep, parentCalls: 1 });
    const before = ptt.calls.length;
    expect(await zombie()).toEqual({ lost: true });
    expect(ptt.calls.length).toBe(before);
  });

  test("部署交替：舊版的 child 拿著自己的 lease（40 秒）時，新版的 parent 看到 busy、不叫 child", async () => {
    const store = new MemoryStore();
    withJob(store);
    store.leaseUntil = T0 + 40_000;
    const cs = clockSleep(T0 + 1000);
    expect((await cronMinute({ store, run: () => ({}), clock: cs.clock, sleep: cs.sleep })).status).toBe("busy");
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
      expect(store.calls[0]).toBe("readJob");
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
    const { results: rs } = await fanOut({ run: child, clock: cs.clock, sleep: cs.sleep });
    expect(rs[0]).toEqual({ warmup: true });
    expect(seen.slice(0, 2)).toEqual([[1.7, true], [3.6, false]]);
    expect(rs[1].tasks).toBeGreaterThan(0);
    expect(rs.at(-1).finished).toBe(true);
    expect(rs.slice(1).some((r) => r.warmup)).toBe(false);
    // 上限也算暖機那次
    withJob(store);
    invocations = 1;
    expect((await fanOut({ run: child, clock: cs.clock, sleep: cs.sleep, maxCalls: 1 })).results).toEqual([{ warmup: true }]);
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

describe("內文計數一板一列（detail_board）", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const f1 = file(NOW - 1800, "001"); // 爆文：抓得到
  const f2 = file(NOW - 3600, "0FF"); // 被刪（404）
  const kept = file(NOW - 7200, "003"); // 上一輪抓過、這輪不抓
  const old = file(SLOT - WINDOW_SEC - 60, "OLD"); // 發文已超過 24 小時
  const row = (f, nrec) => ({ file: f, title: f.slice(-3), author: "u", posted: Number(f.split(".")[1]), nrec });
  const withJob = (store, queue) => {
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue, boards: { Stock: { nuser: 4437, size: 25 } }, fetches: 0, done: 99, errors: [] };
  };
  const step = (store) => tick({ fetch: fakePtt(siteFor()).fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });

  test("detail 不寫 D1，計數放在 job.counts；finish 疊上 D1 那列、寫回一列（不留超過 24 小時的），清掉 job.counts[板]", async () => {
    const store = new MemoryStore();
    store.seen.set("Stock/1", { board: "Stock", page: 1, round: SLOT, rows: [row(f1, 100), row(f2, 40), row(kept, 15)] });
    store.boards.set("Stock", { round: SLOT - ROUND_SEC, v: { [kept]: [16, 1, 3, SLOT - ROUND_SEC], [old]: [9, 9, 9, SLOT - WINDOW_SEC] } });
    withJob(store, [{ t: "detail", b: "Stock", f: f1 }, { t: "detail", b: "Stock", f: f2 }, { t: "finish", b: "Stock" }]);

    await step(store);
    await step(store);
    expect(store.written.filter((o) => o.type !== "job")).toEqual([]);
    expect(store.job.counts).toEqual({ Stock: { [f1]: [300, 10, 100], [f2]: 0 } });

    await step(store);
    expect(store.written.filter((o) => o.type === "detailBoard")).toEqual([
      { type: "detailBoard", board: "Stock", round: SLOT, entries: { [kept]: [16, 1, 3, SLOT - ROUND_SEC], [f1]: [300, 10, 100, SLOT] } },
    ]);
    expect(store.job.counts).toEqual({});
    // 被刪的不在頭條；抓到的用本輪的計數，上一輪抓的用 D1 的
    const items = (await store.headlines())[0].items;
    expect(items.map((i) => [i.title, i.push])).toEqual([
      ["001", 300],
      ["003", 16],
    ]);
  });

  test("這板本輪沒抓到內文（都不到期、或都被刪）：finish 不寫那列", async () => {
    const store = new MemoryStore();
    store.seen.set("Stock/1", { board: "Stock", page: 1, round: SLOT, rows: [row(kept, 15)] });
    store.boards.set("Stock", { round: SLOT - ROUND_SEC, v: { [kept]: [16, 1, 3, SLOT - ROUND_SEC] } });
    withJob(store, [{ t: "finish", b: "Stock" }]);
    store.job.counts = { Stock: { [f2]: 0 } };
    await step(store);
    expect(store.written.map((o) => o.type)).toEqual(["headline", "history", "job"]);
    expect(store.boards.get("Stock").round).toBe(SLOT - ROUND_SEC);
    expect(store.job.counts).toEqual({});
  });

  test("舊版開始的一輪（job 沒有 counts）：pick／finish 當作沒有，detail 照常記", async () => {
    const store = new MemoryStore();
    store.seen.set("Stock/1", { board: "Stock", page: 1, round: SLOT, rows: [row(f1, 100)] });
    withJob(store, [{ t: "pick", b: "Stock", rows: 1 }]);
    await step(store);
    expect(store.job.queue.map((t) => t.t)).toEqual(["detail", "finish"]);
    expect(store.job.counts).toBeUndefined();
    await step(store);
    expect(store.job.counts).toEqual({ Stock: { [f1]: [300, 10, 100] } });
    withJob(store, [{ t: "finish", b: "Stock" }]);
    await step(store);
    expect(store.written.some((o) => o.type === "detailBoard")).toBe(false);
  });

  test("child 在 finish 之後、寫 job 之前被中止：重做的 finish 寫一樣的列", async () => {
    const store = new MemoryStore();
    store.seen.set("Stock/1", { board: "Stock", page: 1, round: SLOT, rows: [row(f1, 100), row(kept, 15)] });
    store.boards.set("Stock", { round: SLOT - ROUND_SEC, v: { [kept]: [16, 1, 3, SLOT - ROUND_SEC] } });
    withJob(store, [{ t: "finish", b: "Stock" }]);
    store.job.counts = { Stock: { [f1]: [300, 10, 100] } };
    // 第一次 finish 的寫入進了 D1、job 沒寫：同一個 job 再做一次，讀到的列已經疊過
    const job = structuredClone(store.job);
    await step(store);
    store.job = job;
    store.written.length = 0;
    await step(store);
    const rows = store.written.filter((o) => o.type === "detailBoard");
    expect(rows).toEqual([{ type: "detailBoard", board: "Stock", round: SLOT, entries: { [kept]: [16, 1, 3, SLOT - ROUND_SEC], [f1]: [300, 10, 100, SLOT] } }]);
    expect(store.boards.get("Stock").v).toEqual(rows[0].entries);
  });

  test("finish 一直失敗、放棄了：publish 把 job.counts 裡的寫進那板的列，下一輪抓的內文跟沒失敗一樣", async () => {
    const twoRounds = async (failing) => {
      const store = new MemoryStore();
      const finishData = store.finishData.bind(store);
      store.finishData = async (b, r, ops) => {
        if (failing && b === "Stock") throw new Error("D1 壞了");
        return finishData(b, r, ops);
      };
      const cs = clockSleep(T0);
      await runRound(store, fakePtt(siteFor()), cs);
      const errors = store.job.errors.map((e) => e.task.t);
      expect(store.job.counts).toBeUndefined();
      const v = store.boards.get("Stock")?.v;
      failing = false;
      cs.advance(ROUND_SEC * 1000);
      const ptt = fakePtt(siteFor());
      await runRound(store, ptt, cs);
      return { errors, v, details: ptt.calls.filter((u) => u.includes("/M.")) };
    };
    const ok = await twoRounds(false);
    const gaveUp = await twoRounds(true);
    expect(gaveUp.errors).toEqual(["finish"]);
    expect(gaveUp.v).toEqual(ok.v);
    expect(gaveUp.details).toEqual(ok.details);
  });

  test("publish：job.counts 清掉；24 小時沒再寫的板刪掉", async () => {
    const store = new MemoryStore();
    store.boards.set("Gone", { round: SLOT - DETAIL_KEEP_SEC - ROUND_SEC, v: { a: [1, 0, 0, 1] } });
    store.boards.set("Live", { round: SLOT - DETAIL_KEEP_SEC, v: { a: [1, 0, 0, 1] } });
    withJob(store, [{ t: "publish" }]);
    store.job.counts = { Live: { b: [2, 0, 0], c: 0 }, Other: { d: 0 } };
    await step(store);
    expect(store.job.counts).toBeUndefined();
    expect(store.written.filter((o) => o.type === "detailPatch")).toEqual([{ type: "detailPatch", board: "Live", round: SLOT, entries: { b: [2, 0, 0, SLOT] } }]);
    expect([...store.boards.keys()].sort()).toEqual(["Live"]);
    expect(store.boards.get("Live")).toEqual({ round: SLOT, v: { a: [1, 0, 0, 1], b: [2, 0, 0, SLOT] } });
  });

  test("detailFloor：發文在本輪 24 小時內的檔名才 ≥ 它", () => {
    expect(file(SLOT - WINDOW_SEC + 1, "A") >= detailFloor(SLOT)).toBe(true);
    expect(file(SLOT - WINDOW_SEC - 1, "A") >= detailFloor(SLOT)).toBe(false);
  });
});

describe("每輪紀錄（history）", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const noFetch = () => {
    throw new Error("不該抓");
  };
  const publishing = (store) => {
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [{ t: "publish" }], boards: {}, fetches: 0, done: 99, errors: [] };
  };

  test("每板一列：人氣、大小、S、全部候選文章（含內文計數的年齡）、頭條順序和超過 24 小時的舊文章，跟頭條同一次寫入", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await runRound(store, fakePtt(siteFor()), cs);
    expect([...store.history.keys()].sort()).toEqual([`${SLOT}/Small`, `${SLOT}/Stock`]);
    const f = { bao: file(NOW - 1800, "001"), forty: file(NOW - 3600, "002"), fifteen: file(NOW - 7200, "003"), h20: file(NOW - 20 * 3600, "004") };
    expect(store.history.get(`${SLOT}/Stock`).v).toEqual({
      t: NOW,
      n: 4437,
      z: 25,
      s: 0,
      c: [
        [f.bao, 100, 300, 10, 100, 0, "爆文"],
        [f.forty, 40, 45, 5, 20, 0, "四十"],
        [f.fifteen, 15, 16, 1, 3, 0, "十五"],
        [f.h20, 60, 70, 10, 5, 0, "二十小時"],
      ],
      h: [0, 1, 2, 3],
      x: [],
    });
    // 同一次寫入：history 緊接在這板的 headline（和內文計數）後面，之後才是 job
    const types = store.written.map((o) => o.type);
    const i = types.indexOf("history");
    expect(types.slice(i - 2, i)).toEqual(["headline", "detailBoard"]);

    // 5 小時後：「二十小時」超過 24 小時，留在頭條（x）；一篇新文章的內文一直失敗 ⇒ 沒有計數（null），用列表分數
    cs.advance(5 * 3600 * 1000);
    const later = Math.floor(cs.clock() / 1000);
    const slot2 = Math.floor(later / ROUND_SEC) * ROUND_SEC;
    const fresh = file(later - 600, "00A");
    const site = (u) => {
      if (u.includes("hotboards")) return hotHtml([["Stock", 500]]);
      if (u.includes("/Stock/search?page=1")) return searchHtml("Stock", [{ file: fresh, nrec: 12, title: "新文" }, { file: f.fifteen, nrec: 15, title: "十五" }]);
      if (u.includes(f.fifteen)) return articleHtml({ push: 17, boo: 1, arrow: 3 });
      return undefined;
    };
    const bad = fakePtt(site);
    const fetch = async (u, init) => (u.includes(fresh) ? new Response("x", { status: 500 }) : bad.fetch(u, init));
    await runRound(store, { fetch }, cs);
    const row = store.history.get(`${slot2}/Stock`).v;
    expect(row).toMatchObject({ t: store.job.now, n: 500, z: 25, x: [[f.h20, 70 + 2.5 - 5 - 2, "二十小時"]] });
    expect(row.c).toEqual([
      [fresh, 12, null, null, null, null, "新文"],
      [f.fifteen, 15, 17, 1, 3, 0, "十五"],
    ]);
    // h 照頭條的順序，負數指到 x
    const names = row.h.map((k) => (k >= 0 ? row.c[k][6] : row.x[-1 - k][2]));
    expect(names).toEqual((await store.headlines())[0].items.map((x) => x.title));
    expect(row.h).toContain(-1);
    // 上一輪的紀錄還在
    expect(store.history.has(`${SLOT}/Small`)).toBe(true);
  });

  test("內文計數的年齡以輪計；S 是本輪的 job.boards[板].s；沒有候選也沒有頭條的板照樣有一列", async () => {
    const store = new MemoryStore();
    const f = file(NOW - 7 * 3600, "003");
    store.seen.set("Stock/1", { board: "Stock", page: 1, round: SLOT, rows: [{ file: f, title: "t", author: "u", posted: NOW - 7 * 3600, nrec: 15 }] });
    store.boards.set("Stock", { round: SLOT - ROUND_SEC, v: { [f]: [16, 1, 3, SLOT - 3 * ROUND_SEC] } });
    store.job = {
      slot: SLOT, now: NOW, startedAt: T0, fetches: 0, done: 99, errors: [],
      queue: [{ t: "finish", b: "Stock" }, { t: "finish", b: "Empty" }],
      boards: { Stock: { nuser: 4437, size: 25, s: 1.25 }, Empty: { nuser: 60, size: 1, s: 0 } },
    };
    await tick({ fetch: noFetch, store, ...clockSleep(T0), cpuBudgetMs: 100 });
    expect(store.history.get(`${SLOT}/Stock`).v).toEqual({ t: NOW, n: 4437, z: 25, s: 1.25, c: [[f, 15, 16, 1, 3, 3, "t"]], h: [0], x: [] });
    expect(store.history.get(`${SLOT}/Empty`).v).toEqual({ t: NOW, n: 60, z: 1, s: 0, c: [], h: [], x: [] });
  });

  test("搜尋整個失敗、保留上一輪頭條的板：本輪沒有紀錄", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await runRound(store, fakePtt(siteFor()), cs);
    cs.advance(ROUND_SEC * 1000);
    const ok = fakePtt(siteFor());
    const fetch = async (u, init) => (u.includes("/Small/search") ? new Response("x", { status: 520 }) : ok.fetch(u, init));
    await runRound(store, { fetch }, cs);
    const slot = store.job.slot;
    expect(slot).toBeGreaterThan(SLOT);
    expect(store.heads.get("Small").round).toBe(SLOT);
    expect([...store.history.keys()].filter((k) => k.startsWith(`${slot}/`))).toEqual([`${slot}/Stock`]);
  });

  test("publish 刪掉 30 天以前的紀錄", async () => {
    expect(RECORD_KEEP_SEC).toBe(30 * 24 * 3600);
    const store = new MemoryStore();
    for (const round of [SLOT - RECORD_KEEP_SEC - ROUND_SEC, SLOT - RECORD_KEEP_SEC, SLOT]) store.history.set(`${round}/A`, { round, board: "A", v: {} });
    publishing(store);
    await tick({ fetch: noFetch, store, ...clockSleep(T0) });
    expect([...store.history.values()].map((r) => r.round)).toEqual([SLOT - RECORD_KEEP_SEC, SLOT]);
  });

  test("資料庫超過 400 MB：紀錄留的時間照比例縮短（記一行 log），480 MB 以上只留本輪的；大小沒變就不會越刪越多", async () => {
    expect([undefined, NaN, 0, RECORD_SHRINK_BYTES].map(recordKeepSec)).toEqual(Array(4).fill(RECORD_KEEP_SEC));
    expect(recordKeepSec(420e6)).toBe(RECORD_KEEP_SEC * 0.75);
    expect(recordKeepSec(440e6)).toBe(RECORD_KEEP_SEC / 2);
    expect([RECORD_STOP_BYTES, 499e6].map(recordKeepSec)).toEqual([0, 0]);
    const days = async (dbSize, times = 1) => {
      const store = new MemoryStore();
      store.dbSize = dbSize;
      for (let d = 0; d <= 30; d++) store.history.set(`${SLOT - d * 86400}/A`, { round: SLOT - d * 86400, board: "A", v: {} });
      const logs = [];
      for (let i = 0; i < times; i++) {
        publishing(store);
        await tick({ fetch: noFetch, store, ...clockSleep(T0), log: (m) => logs.push(m) });
      }
      return [store.history.size - 1, logs.filter((m) => m.includes("只留")).length];
    };
    expect(await days(399e6)).toEqual([30, 0]);
    expect(await days(440e6)).toEqual([15, 1]);
    expect(await days(440e6, 3)).toEqual([15, 3]);
    expect(await days(490e6)).toEqual([0, 1]);
  });
});

describe("JPTT 的頭條（history_jptt）", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  const KEY = "sEcReT-key-123";
  const isJptt = (u) => u.startsWith("https://api.jpttapp.com/");
  const askedOf = (u) => new URL(u).searchParams.get("boards").split(",");
  // 假 ptt.cc（siteFor）＋假 JPTT：reply(要的板, 第幾次請求) 回傳 Response 或丟錯。
  function world(reply, site = siteFor()) {
    const ptt = fakePtt(site);
    const jptt = [];
    const fetch = async (u, init) => {
      if (!isJptt(u)) return ptt.fetch(u, init);
      jptt.push({ url: u, init, pttCalls: ptt.calls.length });
      return reply(askedOf(u), jptt.length);
    };
    return { fetch, calls: ptt.calls, jptt };
  }
  const ok = (asked) => Response.json(coverStory(Object.fromEntries(asked.map((b) => [b, 3]))));
  // 6 板、每板 1 篇：兩個請求（4 ＋ 2）。
  const NAMES = Array.from({ length: 6 }, (_, i) => `Board_${String.fromCharCode(65 + i)}`);
  const manySite = (u) => {
    if (u.endsWith("/hotboards.html")) return hotHtml(NAMES.map((b, i) => [b, 500 - i * 10]));
    const q = parseSearchUrl(u);
    if (q) return q.page === 1 ? searchHtml(q.board, [{ file: file(NOW - 600, "A0" + (NAMES.indexOf(q.board) % 10)), nrec: 20, title: q.board }]) : undefined;
    return /\/M\./.test(u) ? articleHtml({ push: 20 }) : undefined;
  };
  const items = async (store) => (await store.headlines()).map((h) => [h.board, h.items]);

  test("parseCoverStory：依板名小寫＋Hot 找段落、照順序、展開 expandableItem，沒要的略過，沒有的板是 null", () => {
    const got = parseCoverStory(coverStory({ Stock: 3, C_Chat: 1 }), ["C_Chat", "Stock", "Small"]);
    const a = (b, i) => [`1${b.slice(0, 3)}000${i}`, i * 10, "2026-11-29T13:00:00.000Z", `${b} 的第 ${i} 篇`];
    expect(got).toEqual({ C_Chat: [a("C_Chat", 1)], Stock: [a("Stock", 1), a("Stock", 2), a("Stock", 3)], Small: null });
    expect(parseCoverStory([null, { itemType: "title", itemKey: "stockHot" }], ["Stock"])).toEqual({ Stock: [] });
    expect(() => parseCoverStory({ error: "x" }, ["Stock"])).toThrow("回應不是陣列");
    expect(jpttUrl(["C_Chat", "Stock"])).toBe("https://api.jpttapp.com/apiv1/coverStory?boards=c_chat,stock&androidAppVersion=315");
  });

  test("publish 之後才抓：頭條、清理已經寫進 D1；每 4 板一個請求、一列；做完才算這一輪結束；不動 ptt.cc 的請求間隔和請求數", async () => {
    const store = new MemoryStore(NAMES);
    const cs = clockSleep(T0);
    const seen = [];
    const w = world((asked) => {
      seen.push({ prune: store.written.some((o) => o.type === "prune"), heads: store.heads.size, finished: store.job.finishedAt, lastFetchAt: store.job.lastFetchAt, sleeps: cs.sleeps.length });
      return ok(asked);
    }, manySite);
    const results = await runRound(store, w, cs, { jpttKey: KEY });
    expect(JPTT_BOARDS).toBe(4);
    expect(w.jptt.map((c) => askedOf(c.url))).toEqual([NAMES.slice(0, 4), NAMES.slice(4)].map((bs) => bs.map((b) => b.toLowerCase())));
    for (const { init } of w.jptt) {
      expect(init.headers).toEqual({ key: KEY });
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(w.jptt.every((c) => c.pttCalls === w.calls.length)).toBe(true);
    for (const s of seen) expect(s).toMatchObject({ prune: true, heads: 6, finished: undefined });
    // 請求之間不睡、lastFetchAt 停在最後一個 ptt.cc 請求、請求數只算 ptt.cc
    expect(new Set(seen.map((s) => s.lastFetchAt)).size).toBe(1);
    expect(store.job.lastFetchAt).toBe(seen[0].lastFetchAt);
    expect(cs.sleeps).toHaveLength(seen[0].sleeps);
    expect(store.job.fetches).toBe(w.calls.length);
    // 每個 JPTT 請求自己一個 child
    expect(results.filter((r) => r.kinds?.jptt).map((r) => [r.tasks, r.kinds.jptt, r.fetches])).toEqual([[1, 1, 0], [1, 1, 0]]);
    expect(store.job.finishedAt).toBeDefined();
    expect(store.job.errors).toEqual([]);
    const rows = [...store.jptt.values()];
    expect(rows.map((r) => [r.round, r.part, Object.keys(r.v.b)])).toEqual([[SLOT, 1, NAMES.slice(0, 4)], [SLOT, 2, NAMES.slice(4)]]);
    expect(rows[0].v.t).toBeGreaterThanOrEqual(NOW);
    // 假 JPTT 的板名是小寫（請求裡的），itemKey 一樣對得上；存的是我們的板名
    expect(rows[1].v.b.Board_E.map((a) => a[1])).toEqual([10, 20, 30]);
  });

  test("搜尋整個失敗的板沒有本輪的紀錄，也不替它抓 JPTT", async () => {
    const store = new MemoryStore();
    const w = world(ok);
    const fetch = async (u, init) => (u.includes("/Small/search") ? new Response("x", { status: 520 }) : w.fetch(u, init));
    await runRound(store, { fetch }, clockSleep(T0), { jpttKey: KEY });
    expect(w.jptt.map((c) => askedOf(c.url))).toEqual([["stock"]]);
  });

  test("沒有金鑰（或只有空白）：不抓、不排 task、不記錯誤", async () => {
    for (const jpttKey of [undefined, "", " \n"]) {
      const store = new MemoryStore();
      const w = world(ok);
      const logs = [];
      await runRound(store, w, clockSleep(T0), { jpttKey, log: (m) => logs.push(m) });
      expect(w.jptt).toEqual([]);
      expect(store.written.some((o) => o.type === "job" && o.job.queue.some((t) => t.t === "jptt"))).toBe(false);
      expect(store.job.errors).toEqual([]);
      expect(logs.some((m) => /jptt/i.test(m))).toBe(false);
      expect(store.history.size).toBe(2);
    }
  });

  test("失敗（錯誤碼、轉址、逾時、壞的 JSON、不是陣列）：不重試、不停下這一分鐘，本輪剩下的不抓；頭條和這一輪不受影響，下一個整點照常抓", async () => {
    const clean = new MemoryStore(NAMES);
    await runRound(clean, fakePtt(manySite), clockSleep(T0));
    const cases = [
      [() => new Response("x", { status: 500 }), "HTTP 500"],
      [() => new Response(null, { status: 302, headers: { location: "https://example.invalid/" } }), "HTTP 302"],
      [() => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }, "TimeoutError"],
      [() => new Response("<html>"), "SyntaxError"],
      [() => Response.json({ message: "no" }), "回應不是陣列"],
    ];
    for (const [reply, error] of cases) {
      const store = new MemoryStore(NAMES);
      const cs = clockSleep(T0);
      let broken = true;
      const w = world((asked) => (broken ? reply() : ok(asked)), manySite);
      const results = await runRound(store, w, cs, { jpttKey: KEY });
      expect(w.jptt).toHaveLength(1);
      expect(results.some((r) => r.retry)).toBe(false);
      expect(store.job.finishedAt).toBeDefined();
      expect(store.job.errors).toEqual([{ task: { t: "jptt", part: 1 }, error, at: expect.any(Number) }]);
      expect([store.job.failStreak, store.job.detailFails, store.job.detailOff, store.job.jpttPausedUntil]).toEqual(Array(4).fill(undefined));
      expect(store.jptt.size).toBe(0);
      expect(await items(store)).toEqual(await items(clean));
      expect(store.history.size).toBe(6);
      broken = false;
      cs.advance(JPTT_EVERY_SEC * 1000);
      await runRound(store, w, cs, { jpttKey: KEY });
      expect(w.jptt).toHaveLength(3);
      expect(store.jptt.size).toBe(2);
    }
  });

  test("第二個請求失敗：第一個的紀錄留著", async () => {
    const store = new MemoryStore(NAMES);
    const w = world((asked, n) => (n === 2 ? new Response("x", { status: 503 }) : ok(asked)), manySite);
    await runRound(store, w, clockSleep(T0), { jpttKey: KEY });
    expect([...store.jptt.values()].map((r) => r.part)).toEqual([1]);
    expect(store.job.errors.map((e) => [e.task.part, e.error])).toEqual([[2, "HTTP 503"]]);
  });

  test("只有整點開始的一輪抓：半點的一輪不排、不記錯誤，紀錄和頭條照常；下一個整點又抓全部的板", async () => {
    expect(SLOT % JPTT_EVERY_SEC).toBe(0);
    const store = new MemoryStore(NAMES);
    const cs = clockSleep(T0);
    const w = world(ok, manySite);
    const perRound = [];
    for (let i = 0; i < 4; i++) {
      const before = w.jptt.length;
      store.written.length = 0;
      await runRound(store, w, cs, { jpttKey: KEY });
      const queued = store.written.some((o) => o.type === "job" && o.job.queue.some((t) => t.t === "jptt"));
      perRound.push([store.job.slot - SLOT, queued, w.jptt.length - before]);
      expect(store.job.finishedAt).toBeDefined();
      expect(store.job.errors).toEqual([]);
      cs.advance((store.job.slot + ROUND_SEC) * 1000 + 30_000 - cs.clock());
    }
    expect(perRound).toEqual([[0, true, 2], [ROUND_SEC, false, 0], [2 * ROUND_SEC, true, 2], [3 * ROUND_SEC, false, 0]]);
    expect([...store.jptt.values()].map((r) => [r.round - SLOT, r.part])).toEqual([[0, 1], [0, 2], [3600, 1], [3600, 2]]);
    expect(store.history.size).toBe(4 * 6);
  });

  // 50 板 13 個請求。照正式環境一分鐘一個 cron（parent 14 個 child、relay 15 個）從 publish 跑到這一輪做完。
  // tookMs：一個 JPTT 請求多久。kill：第幾個請求時 child 被平台中止（RPC 失敗）。
  async function manyBoards({ tookMs = 500, reply = ok, kill } = {}) {
    const boards = Array.from({ length: 50 }, (_, i) => `B${i}`);
    const store = new MemoryStore();
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [{ t: "publish" }], boards: Object.fromEntries(boards.map((b) => [b, { nuser: 100, size: 1, s: 0, done: true }])), fetches: 0, done: 99, errors: [] };
    const cs = clockSleep(T0);
    let hit;
    const w = world((asked, n) => {
      cs.advance(tookMs);
      if (n !== kill) return reply(asked, n);
      hit();
      return new Promise(() => {});
    });
    const run = (cpuBudgetMs, first, lease) =>
      new Promise((resolve, reject) => {
        hit = () => reject(new Error("Worker exceeded CPU time limit."));
        runTick({ fetch: w.fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first, lease: lease.token, careful: lease.careful, jpttKey: KEY }).then(resolve, reject);
      });
    let minutes = 0;
    while (!store.job.finishedAt && minutes < 10) {
      await cronMinute({ store, clock: cs.clock, sleep: cs.sleep, run });
      minutes++;
      if (!store.job.finishedAt) cs.advance(Math.max(0, T0 + minutes * 60_000 - cs.clock()));
    }
    return { store, w, boards, minutes, sec: (store.job.finishedAt - T0) / 1000 };
  }

  test("50 板 ⇒ 13 個請求、一個一個 child：請求快時同一分鐘做完，每個都快逾時也只多一分鐘", async () => {
    const { store, w, boards, minutes, sec } = await manyBoards();
    expect(w.jptt.map((c) => askedOf(c.url).length)).toEqual([...Array(12).fill(4), 2]);
    expect(w.jptt.flatMap((c) => askedOf(c.url))).toEqual(boards.map((b) => b.toLowerCase()));
    expect([...store.jptt.values()].flatMap((r) => Object.keys(r.v.b))).toEqual(boards);
    expect([minutes, store.job.errors]).toEqual([1, []]);
    expect(sec).toBeLessThan(10);
    const slow = await manyBoards({ tookMs: JPTT_TIMEOUT_MS - 1 });
    expect([slow.minutes, slow.store.jptt.size, slow.store.job.errors]).toEqual([2, 13, []]);
    expect(slow.sec).toBeLessThan(90);
  });

  test("13 個請求的中間失敗、或 child 被中止：剩下的不抓，同一分鐘就結束這一輪，之前的留著", async () => {
    const failed = await manyBoards({ reply: (asked, n) => (n === 5 ? new Response("x", { status: 500 }) : ok(asked)) });
    const killed = await manyBoards({ kill: 5 });
    for (const [{ store, w, minutes, sec }, error] of [[failed, "HTTP 500"], [killed, "上一個 child 被中止"]]) {
      expect([w.jptt.length, store.jptt.size, minutes]).toEqual([5, 4, 1]);
      expect(store.job.errors.map((e) => [e.task, e.error])).toEqual([[{ t: "jptt", part: 5 }, error]]);
      expect(sec).toBeLessThan(10);
      expect(store.leaseUntil).toBe(0);
    }
  });

  test("401／403／429：24 小時內的每個整點都不抓（中間隔著半點的一輪也記得），之後恢復", async () => {
    expect(JPTT_PAUSE_MS).toBe(24 * 3600 * 1000);
    for (const status of [401, 403, 429]) {
      const store = new MemoryStore();
      const cs = clockSleep(T0);
      let refused = true;
      const w = world((asked) => (refused ? new Response("x", { status }) : ok(asked)));
      await runRound(store, w, cs, { jpttKey: KEY });
      expect(store.job.errors.map((e) => e.error)).toEqual([`HTTP ${status}`]);
      const until = store.job.jpttPausedUntil;
      expect(until).toBe(store.job.errors[0].at + JPTT_PAUSE_MS);
      refused = false;
      for (let i = 0; i < 47; i++) {
        cs.advance((Math.floor(cs.clock() / 1000 / ROUND_SEC) + 1) * ROUND_SEC * 1000 + 30_000 - cs.clock());
        await runRound(store, w, cs, { jpttKey: KEY });
        expect(store.job.finishedAt).toBeDefined();
        expect(store.job.errors).toEqual([]);
      }
      expect(cs.clock()).toBeLessThan(until);
      expect(w.jptt).toHaveLength(1);
      expect(store.job.jpttPausedUntil).toBe(until);
      // 47 輪之後是半點的一輪；跳到 25 小時後的整點（一定滿 24 小時）
      expect(store.job.slot).toBe(SLOT + 47 * ROUND_SEC);
      cs.advance((SLOT + 25 * 3600) * 1000 + 30_000 - cs.clock());
      await runRound(store, w, cs, { jpttKey: KEY });
      expect(store.job.slot % JPTT_EVERY_SEC).toBe(0);
      expect(w.jptt).toHaveLength(2);
      expect(store.job.jpttPausedUntil).toBeUndefined();
    }
  });

  test("金鑰不會出現在 log、job、D1 的寫入和 child 的回傳值，就算錯誤訊息或回應裡有它", async () => {
    const replies = [
      () => { throw new TypeError(`Invalid header value: ${KEY}`); },
      () => new Response(`{"key":"${KEY}"`),
      () => Response.json({ error: `bad key ${KEY}` }),
      () => new Response(`bad key ${KEY}`, { status: 403 }),
      ok,
    ];
    for (const reply of replies) {
      const store = new MemoryStore();
      const logs = [];
      const w = world(reply);
      // 檔案讀出來的金鑰尾巴有換行：去掉再用
      const results = await runRound(store, w, clockSleep(T0), { jpttKey: `${KEY}\n`, log: (m) => logs.push(m) });
      expect(w.jptt[0].init.headers.key).toBe(KEY);
      expect(w.jptt[0].url).not.toContain(KEY);
      const sum = results.map(tickSummary);
      const all = JSON.stringify([logs, sum, sum.filter((s) => s.kinds).map((s) => childLog(s, 9)), store.written, store.job, [...store.jptt.values()]]);
      expect(all).not.toContain(KEY);
    }
  });

  test("child 在 JPTT 上被中止：下一個 child（小心模式）不重做，這一輪結束", async () => {
    const store = new MemoryStore();
    const task = { t: "jptt", part: 1, boards: ["Stock"] };
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [task, { ...task, part: 2 }], boards: {}, fetches: 0, done: 99, errors: [] };
    const r = await tick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(T0), careful: true, jpttKey: KEY });
    expect(r.job.finishedAt).toBeDefined();
    expect(r.job.errors).toEqual([{ task: { t: "jptt", part: 1 }, error: "上一個 child 被中止", at: T0 }]);
    // 一輪中間拿掉金鑰：同樣結束，不卡住
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [task], boards: {}, fetches: 0, done: 99, errors: [] };
    const gone = await tick({ fetch: () => { throw new Error("不該抓"); }, store, ...clockSleep(T0) });
    expect([gone.retry, gone.job.errors, !!gone.job.finishedAt]).toEqual([false, [], true]);
  });

  test("JPTT 還沒抓完時這一輪不算做完（部署腳本看 finishedAt）：acquire 不是 idle", async () => {
    const store = new MemoryStore();
    const task = { t: "jptt", part: 1, boards: ["Stock"] };
    store.job = { slot: SLOT, now: NOW, startedAt: T0, queue: [{ t: "publish" }, task], boards: {}, fetches: 0, done: 99, errors: [] };
    const w = world(ok);
    const r = await tick({ fetch: w.fetch, store, ...clockSleep(T0), cpuBudgetMs: 100, jpttKey: KEY });
    expect([r.tasks, r.job.finishedAt, w.jptt.length]).toEqual([1, undefined, 0]);
    expect((await store.acquire(T0, T0 + 1000, SLOT)).status).toBe("got");
  });

  test("預估的 CPU：一個請求＋每板的解析（回應多兩段沒要的）；滿的一次請求在一個 child 的預算內", () => {
    const full = { t: "jptt", part: 1, boards: NAMES.slice(0, JPTT_BOARDS) };
    expect(predictCost(full, false)).toBeCloseTo(CPU_COST.fetch + JPTT_BOARD_MS * (JPTT_BOARDS + 2));
    expect(CPU_COST.fixed + 2 * CPU_COST.store + predictCost(full, false)).toBeLessThan(BUDGET_MS);
    expect(JPTT_TIMEOUT_MS).toBeLessThan(FETCH_TIMEOUT_MS);
  });
});

describe("舊版程式開始的一輪", () => {
  test("job 是舊格式（pick 只有頁數、detail 沒有 n、boards 沒有 s／done、沒有 counts）：新程式照樣做完，寫紀錄", async () => {
    const store = new MemoryStore();
    const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    const row = (sec, hex, nrec) => ({ file: file(NOW - sec, hex), title: hex, author: "u", posted: NOW - sec, nrec });
    store.seen.set("Stock/1", { board: "Stock", page: 1, round: SLOT, rows: [row(1800, "001", 100), row(3600, "002", 40)] });
    store.job = {
      slot: SLOT, now: NOW, startedAt: T0, fetches: 5, done: 20, errors: [],
      queue: [{ t: "detail", b: "Stock", f: file(NOW - 1800, "001") }, { t: "finish", b: "Stock" }, { t: "search", b: "Small", p: 1 }, { t: "publish" }],
      boards: { Stock: { nuser: 4437, size: 25, cls: "綜合", title: "x" }, Small: { nuser: 140, size: 1, cls: "綜合", title: "x" }, Done: { nuser: 100, size: 1, s: 0 } },
    };
    const ptt = fakePtt(siteFor());
    const asked = [];
    const fetch = async (u, init) => {
      if (!u.startsWith("https://api.jpttapp.com/")) return ptt.fetch(u, init);
      asked.push(new URL(u).searchParams.get("boards"));
      return Response.json([]);
    };
    const results = await runRound(store, { fetch }, clockSleep(T0), { jpttKey: "k" });
    expect(results.at(-1).job.errors).toEqual([]);
    expect((await store.headlines()).map((h) => [h.board, h.items.map((i) => i.push)])).toEqual([["Stock", [300, null]], ["Small", [20]]]);
    expect(store.history.get(`${SLOT}/Stock`).v).toMatchObject({ s: null, h: [0, 1] });
    // Done：finish 是舊程式做的，沒有本輪的紀錄，也不抓 JPTT
    expect([...store.history.keys()]).toEqual([`${SLOT}/Stock`, `${SLOT}/Small`]);
    expect(asked).toEqual(["stock,small"]);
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
    const entries = {
      b: [9, 1, 2, round],
      c: [3, 0, 0, round - ROUND_SEC], // 本輪 404
      d: [5, 0, 0, round - ROUND_SEC],
      z: [1, 1, 1, round], // 本輪沒搜到 ⇒ 不算
    };
    expect(mergeCandidates(pages, entries, new Set(["c"]))).toEqual([
      { file: "a", title: "a", author: "u", posted: 1, nrec: 20, push: null, boo: null, arrow: null, detailRound: null },
      { file: "b", title: "新", author: "u", posted: 1, nrec: 31, push: 9, boo: 1, arrow: 2, detailRound: round },
      { file: "d", title: "d", author: "u", posted: 1, nrec: 50, push: 5, boo: 0, arrow: 0, detailRound: round - ROUND_SEC },
    ]);
  });
});

describe("fanOut", () => {
  test("child 之間不睡；child 回報 finished／idle／skipped／lost／retry／錯誤就停（stop），warmup 不停；錯誤之後睡 GAP_MS＋SKEW_MS", async () => {
    for (const stop of [{ finished: true }, { idle: true }, { skipped: true }, { lost: true }, { retry: true }, { error: "D1 壞了" }]) {
      const cs = clockSleep(T0);
      const seq = [{ warmup: true }, { left: 9 }, { left: 5 }, stop, { left: 1 }];
      const out = await fanOut({ run: async () => seq.shift(), clock: cs.clock, sleep: cs.sleep });
      expect(out.results).toEqual([{ warmup: true }, { left: 9 }, { left: 5 }, stop]);
      expect(out.stop).toBe(true);
      expect(cs.sleeps).toEqual(stop.error ? [GAP_MS + SKEW_MS] : []);
    }
  });

  test("child 被中止（RPC 失敗）之後睡 GAP_MS＋SKEW_MS 再叫下一個；最後一個被中止也睡完才回（接著叫的是 relay 或下一分鐘）", async () => {
    const cs = clockSleep(T0);
    const seq = [() => ({ left: 3 }), () => Promise.reject(new Error("killed")), () => ({ left: 2 }), () => Promise.reject(new Error("killed"))];
    const out = await fanOut({ run: async () => seq.shift()(), clock: cs.clock, sleep: cs.sleep, maxCalls: 4 });
    expect(out.results.map((r) => !!r.died)).toEqual([false, true, false, true]);
    expect(cs.sleeps).toEqual([GAP_MS + SKEW_MS, GAP_MS + SKEW_MS]);
    expect(out).toMatchObject({ careful: true, stop: false });
  });

  test("最多 maxCalls 次、到 until 不再呼叫（預設 PARENT_CALLS 次、HALF_MS）", async () => {
    const cs = clockSleep(T0);
    const out = await fanOut({ run: async () => ({ left: 1 }), clock: cs.clock, sleep: cs.sleep });
    expect(out.results).toHaveLength(PARENT_CALLS);
    expect(out.stop).toBe(false);
    expect((await fanOut({ run: async () => ({ left: 1 }), clock: cs.clock, sleep: cs.sleep, maxCalls: 3 })).results).toHaveLength(3);
    const slow = clockSleep(T0);
    const { results: rs } = await fanOut({ run: async () => (slow.advance(9000), { left: 1 }), clock: slow.clock, sleep: slow.sleep });
    expect(rs).toHaveLength(3); // 0、9、18 秒叫；27 秒已到 HALF_MS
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
    const { results: rs } = await fanOut({ run, clock: cs.clock, sleep: cs.sleep, until: Infinity, maxCalls: 50 });
    expect(rs.at(-1).finished).toBe(true);
    expect(rs.length).toBeGreaterThan(1);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(GAP_MS);
    expect((await store.headlines()).map((h) => h.board)).toEqual(["Stock", "Small"]);
  });
});

describe("一分鐘兩半：parent 到 27 秒、relay 到 55 秒", () => {
  test("parent 最多 14 次、relay 最多 15 次；relay 的第一個 child 傳 first、預算 3.6", async () => {
    const cs = clockSleep(T0);
    const store = new MemoryStore();
    const seen = [];
    const m = await cronMinute({ store, run: async (b, first) => (seen.push([b, first]), { left: 1 }), clock: cs.clock, sleep: cs.sleep });
    expect(m.results).toHaveLength(PARENT_CALLS + RELAY_CALLS);
    expect(m.relayCalls).toBe(RELAY_CALLS);
    expect(seen[0]).toEqual([1.7, true]);
    expect(seen[PARENT_CALLS]).toEqual([3.6, true]);
    expect(seen.filter(([, f]) => f)).toHaveLength(2);
    expect(store.leaseUntil).toBe(0);
  });

  test("child 慢的時候看時間：parent 叫到 27 秒、relay 接著叫到 55 秒，之後不叫", async () => {
    const cs = clockSleep(T0);
    const store = new MemoryStore();
    const at = [];
    const m = await cronMinute({ store, run: async () => (at.push(cs.clock() - T0), cs.advance(3000), { left: 1 }), clock: cs.clock, sleep: cs.sleep });
    expect(at).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54].map((s) => s * 1000));
    expect(m.relayCalls).toBe(10);
    expect(Math.max(...at)).toBeLessThan(MINUTE_MS);
    expect(at[m.results.length - m.relayCalls]).toBeGreaterThanOrEqual(HALF_MS);
  });

  test("parent 那一半停了（finished／idle／lost／錯誤……）：不叫 relay", async () => {
    for (const stop of [{ finished: true }, { idle: true }, { retry: true }, { error: "x" }]) {
      const store = new MemoryStore();
      let relayed = false;
      const m = await cronMinute({ store, run: async () => stop, relay: async () => ((relayed = true), { results: [], careful: false }), ...clockSleep(T0) });
      expect(relayed).toBe(false);
      expect(m.relayCalls).toBe(0);
    }
  });

  test("relay 叫的 child 回 lost：不放 lease；relay 最後一個 child 被中止：放成 -1", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const relay = async () => ({ results: [{ left: 1 }, { lost: true }], careful: false, stop: true });
    await cronMinute({ store, run: async () => ({ left: 1 }), relay, ...cs });
    expect(store.calls.includes("release")).toBe(false);
    cs.advance(LEASE_MS);
    const store2 = new MemoryStore();
    const relay2 = async ({ careful, t0 }) => relayHalf({ token: 1, careful, t0, run: async () => Promise.reject(new Error("killed")), ...cs, maxCalls: 1 });
    const m = await cronMinute({ store: store2, run: async () => ({ left: 1 }), relay: relay2, ...cs });
    expect(m.careful).toBe(true);
    expect(store2.leaseUntil).toBe(RELEASED_AFTER_KILL);
  });

  test("好幾分鐘、有 child 被中止：parent、relay 和下一分鐘的 child 之間，ptt.cc 的請求都隔 1 秒以上", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor());
    const at = [];
    let n = 0;
    // 第 3、9 次呼叫的 child 在第一個請求送出後被中止（請求時間沒寫進 D1）
    const run = (cpuBudgetMs, first, lease) => {
      const killed = [3, 9].includes(++n);
      return new Promise((resolve, reject) => {
        const fetch = (u, init) => {
          at.push(cs.clock());
          if (killed) {
            reject(new Error("Worker exceeded CPU time limit."));
            return new Promise(() => {});
          }
          return ptt.fetch(u, init);
        };
        runTick({ fetch, store, clock: cs.clock, sleep: cs.sleep, cpuBudgetMs, first, lease: lease.token, careful: lease.careful }).then(resolve, reject);
      });
    };
    // 第 3 次是第一分鐘 parent 的最後一個（接著是 relay 的第一個），第 9 次是第二分鐘 parent 的第二個
    let minutes = 0;
    const ms = [];
    for (; minutes < 20; minutes++) {
      const m = await cronMinute({ store, run, clock: cs.clock, sleep: cs.sleep, parentCalls: 3, relayCalls: 4 });
      ms.push(m);
      if (m.results.at(-1)?.finished) break;
      cs.advance(60_000 - ((cs.clock() - T0) % 60_000));
    }
    expect(minutes).toBeGreaterThan(0);
    expect(store.job.finishedAt).toBeDefined();
    expect(ms[0].results.map((r) => !!r.died)).toEqual([false, false, true, false, false, false, false]);
    expect(ms[0].relayCalls).toBe(4);
    expect(ms[1].results[1].died).toBe(true);
    expect(at.length).toBeGreaterThan(10);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(GAP_MS);
  });
});

describe("24 小時人氣紀錄", () => {
  const H = 3600;
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  // 假 ptt.cc。hot：hotboards.html 列的 [板, 人氣]，null ⇒ 回 503（例如每週維護）。
  // posts：{ 板: 篇數 }，每篇列表 20 分、內文 20 推，發文在 NOW 的 10、20、30… 分鐘前；0 篇 ⇒ 搜尋 404。
  // down(q)：這個搜尋請求回 520（q ＝ { board, page, min }）。
  function pttOf({ hot, posts, down = () => false }) {
    const calls = [];
    const fetch = async (u) => {
      calls.push(u);
      if (u.endsWith("/hotboards.html")) return hot ? new Response(hotHtml(hot)) : new Response("維護中", { status: 503 });
      const q = parseSearchUrl(u);
      if (q) {
        if (down(q)) return new Response("bad gateway", { status: 520 });
        const n = posts[q.board] ?? 0;
        if (q.page > 1 || !n) return new Response("Not Found", { status: 404 });
        const hex = (i) => ((q.board.charCodeAt(0) * 32 + i) % 4096).toString(16).toUpperCase().padStart(3, "0");
        const rows = Array.from({ length: n }, (_, i) => ({ file: file(NOW - 600 * (i + 1), hex(i)), nrec: 20, title: `${q.board}#${i}` }));
        return new Response(searchHtml(q.board, rows));
      }
      if (/\/M\.\d+\.A\.\w+\.html$/.test(u)) return new Response(articleHtml({ push: 20 }));
      return new Response("Not Found", { status: 404 });
    };
    return { fetch, calls };
  }
  const searchesOf = (calls, board) => calls.filter((u) => parseSearchUrl(u)?.board === board);
  // 上一輪（SLOT − 30 分鐘）的頭條：n 篇，第 k 篇分子 40 − k、發文 k／2 小時前（都在 24 小時內，不會沿用快取）。
  const prevHead = (board, nuser, n, extra = {}) => ({
    board,
    nuser,
    size: headlineSize(nuser),
    cls: "綜合",
    title: `${board} 板`,
    round: SLOT - ROUND_SEC,
    updated: NOW - ROUND_SEC,
    items: Array.from({ length: n }, (_, i) => ({ file: file(NOW - (i + 1) * 1800, "F" + String(i).padStart(2, "0")), title: `舊${i + 1}`, posted: NOW - (i + 1) * 1800, num: 40 - i, rank: i + 1 })),
    ...extra,
  });
  const record = (store, slot, nuser) => store.commit([{ type: "popularity", slot, nuser }]);
  const boards = async (store) => Object.fromEntries((await store.headlines()).map((h) => [h.board, [h.nuser, h.size, h.items.length, h.round]]));

  test("每輪記下名單上的板在列表上的人氣；publish 刪掉 24 小時前的紀錄", async () => {
    expect(HISTORY_SEC).toBe(24 * H);
    const store = new MemoryStore();
    await record(store, SLOT - HISTORY_SEC, { Stock: 4000 });
    await record(store, SLOT - HISTORY_SEC + ROUND_SEC, { Stock: 3900 });
    await runRound(store, fakePtt(siteFor()), clockSleep(T0));
    expect([...store.popularity.values()].sort((a, b) => a.slot - b.slot || (a.board < b.board ? -1 : 1))).toEqual([
      { board: "Stock", slot: SLOT - HISTORY_SEC + ROUND_SEC, nuser: 3900 },
      { board: "Small", slot: SLOT, nuser: 140 },
      { board: "Stock", slot: SLOT, nuser: 4437 },
    ]); // Tiny 不在名單上，不記
  });

  test("頭條大小看 24 小時內的最高人氣：深夜人氣掉下來，頭條照樣 25 篇；人氣顯示本輪的", async () => {
    const store = new MemoryStore(["Mid"]);
    await record(store, SLOT - 8 * H, { Mid: 1200 });
    await record(store, SLOT - ROUND_SEC, { Mid: 600 });
    const ptt = pttOf({ hot: [["Mid", 300]], posts: { Mid: 30 } });
    await runRound(store, ptt, clockSleep(T0));
    expect(store.job.boards.Mid).toMatchObject({ nuser: 300, size: 25 });
    expect(await boards(store)).toEqual({ Mid: [300, 25, 25, SLOT] });
  });

  test("不在本輪列表上（或人氣已掉到 50 以下）但 24 小時內夠大的板照樣處理：大小看最高人氣、人氣是最後一次的，cls／title 沿用", async () => {
    const store = new MemoryStore(["Big", "Away", "Low"]);
    await record(store, SLOT - 5 * H, { Away: 900, Low: 400, Big: 5000 });
    await record(store, SLOT - 2 * H, { Away: 450, Low: 200, Big: 4800 });
    store.heads.set("Away", prevHead("Away", 450, 5));
    const ptt = pttOf({ hot: [["Big", 4700], ["Low", 40]], posts: { Big: 3, Away: 12, Low: 2 } });
    await runRound(store, ptt, clockSleep(T0));
    // 最高人氣高的先處理
    expect(Object.keys(store.job.boards)).toEqual(["Big", "Away", "Low"]);
    expect(store.job.boards.Away).toMatchObject({ nuser: 450, size: 9 });
    expect(store.job.boards.Low).toMatchObject({ nuser: 40, size: 4 });
    expect(await boards(store)).toEqual({ Big: [4700, 25, 3, SLOT], Away: [450, 9, 9, SLOT], Low: [40, 4, 2, SLOT] });
    expect(store.heads.get("Away")).toMatchObject({ cls: "綜合", title: "Away 板" });
    // 本輪記列表上的（Low 本輪 40 也記），不在列表上的不記
    expect([...store.popularity.values()].filter((p) => p.slot === SLOT).map((p) => [p.board, p.nuser])).toEqual([["Big", 4700], ["Low", 40]]);
  });

  test("列表只有少數板（維護剛結束）：其他板靠紀錄照樣處理", async () => {
    const store = new MemoryStore(["A", "B", "C", "D"]);
    await record(store, SLOT - ROUND_SEC, { A: 3000, B: 2000, C: 800, D: 120 });
    for (const [b, n] of [["A", 3000], ["B", 2000], ["C", 800], ["D", 120]]) store.heads.set(b, prevHead(b, n, 3));
    const ptt = pttOf({ hot: [["A", 2900], ["C", 700]], posts: { A: 4, B: 4, C: 4, D: 4 } });
    await runRound(store, ptt, clockSleep(T0));
    expect(Object.keys(store.job.boards)).toEqual(["A", "B", "C", "D"]);
    expect(await boards(store)).toEqual({ A: [2900, 25, 4, SLOT], B: [2000, 25, 4, SLOT], C: [700, 8, 4, SLOT], D: [120, 1, 1, SLOT] });
  });

  test("hotboards.html 一直失敗（每週維護）：重試 3 次後只用紀錄照樣搜尋，這一輪做完、頭條更新", async () => {
    const store = new MemoryStore(["A", "B"]);
    await record(store, SLOT - 3 * H, { A: 1500, B: 300 });
    await record(store, SLOT - ROUND_SEC, { A: 1400, B: 250 });
    store.heads.set("A", prevHead("A", 1400, 25));
    store.heads.set("B", prevHead("B", 250, 3));
    const ptt = pttOf({ hot: null, posts: { A: 6, B: 5 } });
    const results = await runRound(store, ptt, clockSleep(T0));
    expect(ptt.calls.filter((u) => u.endsWith("/hotboards.html"))).toHaveLength(MAX_TRIES);
    expect(results.at(-1).job.finishedAt).toBeDefined();
    expect(store.job.errors.map((e) => e.task.t)).toEqual(["hot"]);
    expect(store.job.boards).toMatchObject({ A: { nuser: 1400, size: 25 }, B: { nuser: 250, size: 3 } });
    expect(searchesOf(ptt.calls, "A").length).toBeGreaterThan(0);
    // 頭條是這一輪搜到的（round ＝本輪）；沒寫本輪的人氣（不知道）
    expect(await boards(store)).toEqual({ A: [1400, 25, 6, SLOT], B: [250, 3, 3, SLOT] });
    expect(store.heads.get("A").items.every((i) => i.title.startsWith("A#"))).toBe(true);
    expect([...store.popularity.values()].some((p) => p.slot === SLOT)).toBe(false);
  });

  test("hotboards.html 失敗、也沒有 24 小時內的紀錄：照樣處理名單上的每一板，大小和人氣沿用上一輪頭條的，沒有頭條的板 1 篇", async () => {
    const store = new MemoryStore(["A", "New"]);
    store.heads.set("A", prevHead("A", 1400, 25));
    const ptt = pttOf({ hot: null, posts: { A: 6, New: 3 } });
    await runRound(store, ptt, clockSleep(T0));
    expect(await boards(store)).toEqual({ A: [1400, 25, 6, SLOT], New: [0, 1, 1, SLOT] });
    expect(store.job.errors.map((e) => e.error)).toEqual([expect.stringContaining("503")]);
    expect([...store.days]).toEqual([]);
  });

  test("名單是空的：這一輪結束、不刪頭條，記一筆錯誤", async () => {
    const store = new MemoryStore([]);
    store.heads.set("A", prevHead("A", 1400, 25));
    const ptt = pttOf({ hot: [["A", 1400]], posts: { A: 6 } });
    await runRound(store, ptt, clockSleep(T0));
    expect(ptt.calls).toHaveLength(1);
    expect(store.job.errors.map((e) => e.error)).toEqual(["名單（board_set）是空的"]);
    expect(store.heads.has("A")).toBe(true);
  });

  test("搜尋整個失敗（一頁都沒搜到）的板保留上一輪頭條、不被 prune；其他板照常；下一輪再試", async () => {
    const store = new MemoryStore(["A", "B"]);
    // B 上一輪頭條 3 篇 ⇒ S > 0、有兩段搜尋，兩段的第 1 頁都失敗
    store.heads.set("A", prevHead("A", 1500, 25));
    store.heads.set("B", prevHead("B", 300, 3));
    const before = structuredClone(store.heads.get("B"));
    expect(searchPlan(score(38, NOW - 1.5 * H, NOW)).age2).toBeGreaterThan(0);
    const cs = clockSleep(T0);
    const ptt = pttOf({ hot: [["A", 1500], ["B", 300]], posts: { A: 4, B: 4 }, down: (q) => q.board === "B" });
    await runRound(store, ptt, cs);
    const mins = searchesOf(ptt.calls, "B").map((u) => parseSearchUrl(u).min);
    expect(mins).toEqual([...Array(MAX_TRIES).fill(11), ...Array(MAX_TRIES).fill(mins.at(-1))]);
    expect(mins.at(-1)).toBeLessThan(11);
    expect(store.job.errors.map((e) => [e.task.b, e.task.pass ?? 1])).toEqual([["B", 1], ["B", 2]]);
    expect(store.heads.get("B")).toEqual(before);
    expect(await boards(store)).toEqual({ A: [1500, 25, 4, SLOT], B: [300, 3, 3, SLOT - ROUND_SEC] });

    // 下一輪 ptt.cc 好了：B 照常更新
    cs.advance(ROUND_SEC * 1000);
    await runRound(store, pttOf({ hot: [["A", 1500], ["B", 300]], posts: { A: 4, B: 4 } }), cs);
    expect((await boards(store)).B).toEqual([300, 3, 3, store.job.slot]);
  });

  test("只有一段搜尋（沒有上一輪頭條）的第 1 頁失敗：不建頭條；第一段失敗、第二段搜到 ⇒ 照常 finish", async () => {
    const store = new MemoryStore(["N", "B"]);
    store.heads.set("B", prevHead("B", 300, 3));
    const ptt = pttOf({ hot: [["N", 500], ["B", 300]], posts: { N: 4, B: 4 }, down: (q) => q.board === "N" || (q.board === "B" && q.min === 11) });
    await runRound(store, ptt, clockSleep(T0));
    expect(searchesOf(ptt.calls, "N")).toHaveLength(MAX_TRIES);
    expect(store.heads.has("N")).toBe(false);
    expect(await boards(store)).toEqual({ B: [300, 3, 3, SLOT], N: [0, 0, 0, null] });
    expect(store.heads.get("B").items.every((i) => i.title.startsWith("B#"))).toBe(true);
  });

  test("搜到了但沒有合格的文章不算失敗：照常重建（只剩超過 24 小時的快取；沒有的板頭條是空的，還在名單上）", async () => {
    const store = new MemoryStore(["A", "Z", "E"]);
    // A 上一輪頭條有一篇超過 24 小時的 ⇒ 沿用；Z 上一輪都是 24 小時內的 ⇒ 沒有頭條；E：搜尋頁 200 但沒有列
    store.heads.set("A", prevHead("A", 1500, 2, { items: [{ file: file(NOW - 30 * H, "0AA"), title: "舊", posted: NOW - 30 * H, num: 500, rank: 1 }] }));
    store.heads.set("Z", prevHead("Z", 300, 3));
    store.heads.set("E", prevHead("E", 300, 3));
    const base = pttOf({ hot: [["A", 1500], ["Z", 300], ["E", 200]], posts: {} });
    const fetch = (u, init) => (parseSearchUrl(u)?.board === "E" ? Promise.resolve(new Response(searchHtml("E", []))) : base.fetch(u, init));
    await runRound(store, { fetch, calls: base.calls }, clockSleep(T0));
    expect(store.job.errors).toEqual([]);
    expect(await boards(store)).toEqual({ A: [1500, 25, 1, SLOT], Z: [300, 3, 0, SLOT], E: [200, 2, 0, SLOT] });
    expect(store.heads.get("A").items[0]).toMatchObject({ title: "舊", cached: true });
  });

  test("只處理名單上的板：不在名單上的再熱門也不搜，它的頭條在 publish 移除；名單上的板沒有人氣照樣處理", async () => {
    const store = new MemoryStore(["Stock", "Quiet"]);
    store.heads.set("Out", prevHead("Out", 5000, 3));
    const ptt = pttOf({ hot: [["Out", 6000], ["Stock", 2000]], posts: { Stock: 2, Out: 2, Quiet: 2 } });
    await runRound(store, ptt, clockSleep(T0));
    expect(searchesOf(ptt.calls, "Out")).toEqual([]);
    expect(Object.keys(store.job.boards)).toEqual(["Stock", "Quiet"]);
    expect(await boards(store)).toEqual({ Stock: [2000, 25, 2, SLOT], Quiet: [0, 1, 1, SLOT] });
    expect([...store.heads.keys()].sort()).toEqual(["Quiet", "Stock"]);
    // 不在名單上的板也記當天的最高人氣（每月檢討用）
    expect([...store.days.values()]).toEqual([{ rounds: 1, last: SLOT, peaks: { Out: 6000, Stock: 2000 } }]);
  });

  test("舊版開始的一輪（job.boards 沒有新欄位、task 沒有 failed）照常做完", async () => {
    const store = new MemoryStore();
    store.heads.set("Stock", prevHead("Stock", 4437, 3));
    store.heads.set("Gone", prevHead("Gone", 300, 3));
    store.job = {
      slot: SLOT,
      now: NOW,
      startedAt: T0,
      queue: [{ t: "search", b: "Stock", p: 1 }, { t: "publish" }],
      boards: { Stock: { nuser: 4437, size: 25, cls: "綜合", title: "Stock 板", s: 0 } },
      fetches: 1,
      done: 1,
      errors: [],
    };
    await runRound(store, pttOf({ hot: [], posts: { Stock: 3 } }), clockSleep(T0));
    expect(await boards(store)).toEqual({ Stock: [4437, 25, 3, SLOT], Small: [0, 0, 0, null] });
  });
});

describe("每月檢討名單（review）", () => {
  const TW = (iso) => Math.floor(Date.parse(`${iso}+08:00`) / 1000);
  // 一個月的每日最高人氣：peaks(第幾天) ⇒ { 板: 人氣 }；rounds(第幾天) ⇒ 那天讀到幾輪。
  function month(store, ym, days, peaks, rounds = () => 48) {
    for (let d = 1; d <= days; d++) store.days.set(`${ym}-${String(d).padStart(2, "0")}`, { rounds: rounds(d), last: 0, peaks: peaks(d) });
  }
  const names = (store) => [...store.set].filter(([, s]) => s.until === null).map(([b]) => b);
  const site = (hot) => fakePtt((u) => {
    if (u.endsWith("/hotboards.html")) return hotHtml(hot);
    const q = parseSearchUrl(u);
    if (q) return q.page === 1 ? searchHtml(q.board, [{ file: file(Number(u.length) + 1_801_000_000, "0AB"), nrec: 20, title: q.board }]) : undefined;
    return articleHtml({ push: 20 });
  });
  const FEB1 = TW("2027-02-01T00:00:30") * 1000;
  const row = (board, member, enter, stay, top = 100) => ({ board, member, enter, stay, top });
  const review = (days, rows) => reviewBoards({ month: "2027-01", days, rows, at: 1 });

  test("台灣的日期；該檢討的是上個月，2027-01 之前的不檢討", () => {
    expect([TW("2027-01-31T23:30"), TW("2027-02-01T00:00")].map(taiwanDay)).toEqual(["2027-01-31", "2027-02-01"]);
    expect(["2027-01-31T23:30", "2027-02-01T00:00", "2027-02-28T23:30", "2027-03-01T00:00", "2028-01-01T00:00"].map((t) => reviewMonth(TW(t)))).toEqual([null, "2027-01", "2027-01", "2027-02", "2027-12"]);
  });

  test("加入：最高人氣 ≥ 60 的天數剛好 75%；移除：≥ 50 的天數不到 50%（剛好 50% 留著）", () => {
    const v = review(28, [row("In", 0, 21, 28, 70), row("Almost", 0, 20, 28), row("Stay", 1, 0, 14), row("Out", 1, 0, 13, 55)]);
    expect(v).toEqual({ month: "2027-01", at: 1, days: 28, daysInMonth: 31, state: "applied", size: 2, in: [{ board: "In", days: 21, top: 70 }], out: [{ board: "Out", days: 13, top: 55 }] });
    expect(review(28, [row("Stay", 1, 0, 14)])).toMatchObject({ state: "unchanged", size: 1, in: [], out: [] });
    expect(reviewBoards({ month: "2028-02", days: 28, rows: [], at: 1 }).daysInMonth).toBe(29);
  });

  test("天數：21 天才檢討；變動 10 個照套用，11 個（加入＋移除）不套用、名單大小不變", () => {
    const rows = (into, out) => [...Array.from({ length: into }, (_, i) => row(`I${i}`, 0, 31, 31)), ...Array.from({ length: out }, (_, i) => row(`O${i}`, 1, 0, 0)), row("S", 1, 31, 31)];
    expect(review(20, rows(1, 1))).toMatchObject({ state: "short", size: 2, in: [], out: [] });
    expect(review(21, rows(1, 1))).toMatchObject({ state: "applied", size: 2 });
    expect(review(31, rows(6, 4))).toMatchObject({ state: "applied", size: 7 });
    const held = review(31, rows(6, 5));
    expect(held).toMatchObject({ state: "held", size: 6 });
    expect([held.in.length, held.out.length]).toEqual([6, 5]);
  });

  test("整輪：2 月 1 日的第一輪先檢討 1 月，同一輪就用新的名單；移除的板頭條在這一輪消失、標題留在 retired；之後的輪次不再檢討，3 月 1 日檢討 2 月", async () => {
    const store = new MemoryStore(["Stock", "Fading"]);
    store.heads.set("Fading", { board: "Fading", nuser: 40, size: 1, cls: null, title: "◎[舊板] 範例", round: 1, updated: 1, items: [] });
    month(store, "2027-01", 31, () => ({ Stock: 4000, Fading: 40, Rising: 80 }));
    const cs = clockSleep(FEB1);
    await runRound(store, site([["Stock", 4000], ["Rising", 70]]), cs);
    expect(names(store)).toEqual(["Stock", "Rising"]);
    expect(Object.keys(store.job.boards)).toEqual(["Stock", "Rising"]);
    expect([...store.heads.keys()].sort()).toEqual(["Rising", "Stock"]);
    expect(await store.retired()).toEqual([{ board: "Fading", title: "◎[舊板] 範例" }]);
    expect(await store.latestReview()).toMatchObject({ month: "2027-01", state: "applied", in: [{ board: "Rising", days: 31, top: 80 }], out: [{ board: "Fading", days: 0, top: 40 }] });
    expect(store.job.reviewed).toBe("2027-01");
    for (let i = 0; i < 3; i++) {
      cs.advance(ROUND_SEC * 1000);
      await runRound(store, site([["Stock", 4000]]), cs);
    }
    expect(store.calls.filter((c) => c === "reviewData")).toHaveLength(1);

    // 2 月 Fading 又熱門了：3 月 1 日回到名單。
    month(store, "2027-02", 28, () => ({ Stock: 4000, Fading: 90, Rising: 80 }));
    cs.advance(TW("2027-03-01T00:00:30") * 1000 - cs.clock());
    await runRound(store, site([["Stock", 4000]]), cs);
    expect(names(store).sort()).toEqual(["Fading", "Rising", "Stock"]);
    expect(await store.retired()).toEqual([]);
  });

  test("1 月部署（上個月是 2026-12）：不檢討、不寫結果", async () => {
    const store = new MemoryStore();
    month(store, "2026-12", 31, () => ({ Other: 900 }));
    await runRound(store, site([["Stock", 4000]]), clockSleep(TW("2027-01-05T00:00:30") * 1000));
    expect(store.calls).not.toContain("reviewData");
    expect([store.reviews.size, store.job.reviewed]).toEqual([0, undefined]);
  });

  test("讀到列表不到 40 輪的那天不算", async () => {
    const store = new MemoryStore();
    month(store, "2027-01", 31, () => ({ Stock: 4000, Small: 90 }), (d) => (d <= 11 ? 39 : 40));
    await runRound(store, site([["Stock", 4000]]), clockSleep(FEB1));
    expect(await store.latestReview()).toMatchObject({ state: "short", days: 20, size: 2 });
    expect(names(store)).toEqual(["Stock", "Small"]);
  });

  test("檢討失敗（D1）：不重試、不擋這一輪，用原本的名單；下一輪再檢討", async () => {
    for (const method of ["reviewData", "saveReview"]) {
      const store = new MemoryStore(["Stock"]);
      month(store, "2027-01", 31, () => ({ Stock: 4000, Rising: 80 }));
      const real = store[method].bind(store);
      store[method] = async () => { throw new Error("D1_ERROR"); };
      const cs = clockSleep(FEB1);
      const results = await runRound(store, site([["Stock", 4000]]), cs);
      expect(results.some((r) => r.retry)).toBe(false);
      expect(store.job.errors.map((e) => [e.task.t, e.error])).toEqual([["review", "D1_ERROR"]]);
      expect(store.heads.get("Stock").round).toBe(store.job.slot);
      expect([names(store), store.job.reviewed]).toEqual([["Stock"], undefined]);
      store[method] = real;
      cs.advance(ROUND_SEC * 1000);
      await runRound(store, site([["Stock", 4000]]), cs);
      expect(names(store)).toEqual(["Stock", "Rising"]);
    }
  });

  test("寫好結果、job 還沒寫就被中止：下一個 child 看到已經有結果，不再改名單", async () => {
    const store = new MemoryStore(["Stock"]);
    month(store, "2027-01", 31, () => ({ Stock: 4000, Rising: 80 }));
    const commit = store.commit.bind(store);
    store.commit = async () => { throw new Error("被中止"); };
    const cs = clockSleep(FEB1);
    await expect(tick({ fetch: site([]).fetch, store, clock: cs.clock, sleep: cs.sleep })).rejects.toThrow("被中止");
    expect(names(store)).toEqual(["Stock", "Rising"]);
    store.commit = commit;
    // 中間有人手動把 Rising 拿掉：不會被第二次檢討加回來。
    store.set.get("Rising").until = 5;
    await runRound(store, site([["Stock", 4000]]), cs);
    expect(names(store)).toEqual(["Stock"]);
    expect(store.calls.filter((c) => c === "saveReview")).toHaveLength(1);
    expect(store.job.reviewed).toBe("2027-01");
  });

  test("預估的 CPU：review 在 cron 的第一個 child（1.7）做得完", () => {
    expect(predictCost({ t: "review", month: "2027-01" }) + CPU_COST.store).toBeLessThan(1.7);
  });
});

describe("ptt.cc 掛了或在維護", () => {
  const SLOT = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
  // 跟上面一樣的假 ptt.cc（每板 posts 篇、列表 20 分）；fail(u) ⇒ 520，maint(u) ⇒ 200 的維護頁。
  function pttOf({ hot, posts, fail = () => false, maint = () => false }) {
    const calls = [];
    const fetch = async (u) => {
      calls.push(u);
      if (fail(u)) return new Response("bad gateway", { status: 520 });
      if (maint(u)) return new Response("<html><body>系統維護中</body></html>");
      if (u.endsWith("/hotboards.html")) return new Response(hotHtml(hot));
      const q = parseSearchUrl(u);
      if (q) {
        const n = posts[q.board] ?? 0;
        if (q.page > 1 || !n) return new Response("Not Found", { status: 404 });
        const rows = Array.from({ length: n }, (_, i) => ({ file: file(NOW - 600 * (i + 1), (q.board.charCodeAt(0) * 32 + i).toString(16).toUpperCase().slice(-3)), nrec: 20, title: `${q.board}#${i}` }));
        return new Response(searchHtml(q.board, rows));
      }
      if (/\/M\.\d+\.A\.\w+\.html$/.test(u)) return new Response(articleHtml({ push: 20 }));
      return new Response("Not Found", { status: 404 });
    };
    return { fetch, calls };
  }
  const NAMES = ["A", "B", "C", "D", "E"];
  // 人氣 A > B > C > D > E（處理順序），上一輪都有頭條（2 篇、24 小時內）。
  const hot = NAMES.map((b, i) => [b, 500 - i * 50]);
  const seeded = () => {
    const store = new MemoryStore(NAMES);
    for (const [b, n] of hot)
      store.heads.set(b, {
        board: b,
        nuser: n,
        size: headlineSize(n),
        round: SLOT - ROUND_SEC,
        updated: NOW - ROUND_SEC,
        items: [1, 2].map((k) => ({ file: file(NOW - k * 3600, "E0" + k), title: `舊${k}`, posted: NOW - k * 3600, num: 2, rank: k })),
      });
    return store;
  };
  const searched = (calls) => [...new Set(calls.map((u) => parseSearchUrl(u)?.board).filter(Boolean))];
  const kept = (store) => Object.fromEntries([...store.heads].map(([b, h]) => [b, h.round === SLOT ? "新" : "舊"]));
  const posts = Object.fromEntries(NAMES.map((b) => [b, 3]));

  test("真的搜尋結果頁有列表容器，照常解析", () => {
    expect(realSearchSample).toContain(SEARCH_PAGE_MARK);
    expect(searchHtml("S", [])).toContain(SEARCH_PAGE_MARK);
    const { rows, hasOlder } = parseSearch(realSearchSample);
    expect(rows).toEqual([{ file: "M.1797179301.A.6EB", title: "[問卦] 範例標題", author: "someone", nrec: 100, posted: 1797179301 }]);
    expect(hasOlder).toBe(true);
  });

  test("搜尋回 200 但不是列表（維護頁）⇒ 這一頁失敗、重試；真的頁照常存", async () => {
    const store = new MemoryStore();
    const slot = SLOT;
    store.job = { slot, now: NOW, startedAt: T0, queue: [{ t: "search", b: "Gossiping", p: 1 }, { t: "publish" }], boards: { Gossiping: { nuser: 9000, size: 25, s: 0 } }, fetches: 0, done: 99, errors: [] };
    let page = "<html><body>系統維護中</body></html>";
    const fetch = async () => new Response(page);
    const r = await tick({ fetch, store, ...clockSleep(T0), cpuBudgetMs: 0 });
    expect(r.retry).toBe(true);
    expect(store.job.queue[0]).toEqual({ t: "search", b: "Gossiping", p: 1, tries: 1 });
    page = realSearchSample;
    await tick({ fetch, store, ...clockSleep(T0 + 60_000), cpuBudgetMs: 0 });
    expect([...store.seen.values()].map((x) => x.rows.map((row) => row.file))).toEqual([["M.1797179301.A.6EB"]]);
    expect(store.job.queue[0]).toMatchObject({ t: "search", b: "Gossiping", p: 2 });
  });

  test(`ptt.cc 在 hotboards 之後掛了：連續 ${OUTAGE_BOARDS} 板搜尋整個失敗 ⇒ 其餘的板不搜、全部保留上一輪頭條，這一輪做完；下一輪照常`, async () => {
    expect(OUTAGE_BOARDS).toBe(2);
    const store = seeded();
    const cs = clockSleep(T0);
    const ptt = pttOf({ hot, posts, fail: (u) => !!parseSearchUrl(u) });
    const results = await runRound(store, ptt, cs);
    expect(results.at(-1).job.finishedAt).toBeDefined();
    expect(searched(ptt.calls)).toEqual(["A", "B"]);
    // A、B 只有一段（上一輪頭條不到 N 篇 ⇒ S ＝ 0）：各重試 MAX_TRIES 次
    expect(ptt.calls.filter((u) => parseSearchUrl(u))).toHaveLength(2 * MAX_TRIES);
    expect(kept(store)).toEqual({ A: "舊", B: "舊", C: "舊", D: "舊", E: "舊" });
    expect(store.job.errors.at(-1)).toMatchObject({ task: { t: "outage", boards: ["C", "D", "E"] }, error: expect.stringContaining("其餘 3 板") });
    expect(store.job.failStreak).toBeUndefined();

    cs.advance(ROUND_SEC * 1000);
    const next = pttOf({ hot, posts });
    await runRound(store, next, cs);
    expect(searched(next.calls)).toEqual(NAMES);
    expect(Object.values(kept(store)).length).toBe(5);
    expect([...store.heads.values()].every((h) => h.round === store.job.slot)).toBe(true);
  });

  test("只有零星的板失敗（中間有成功的）不會觸發：每板都搜，失敗的板保留頭條", async () => {
    const store = seeded();
    const ptt = pttOf({ hot, posts, fail: (u) => ["B", "D"].includes(parseSearchUrl(u)?.board) });
    await runRound(store, ptt, clockSleep(T0));
    expect(searched(ptt.calls)).toEqual(NAMES);
    expect(kept(store)).toEqual({ A: "新", B: "舊", C: "新", D: "舊", E: "新" });
    expect(store.job.errors.some((e) => e.task.t === "outage")).toBe(false);
    // 最後一個失敗的 D 之後 E 成功 ⇒ 歸零
    expect(store.job.failStreak).toBeUndefined();
  });

  const isArticle = (u) => /\/M\.\d+\.A\.\w+\.html$/.test(u);
  const articlesOf = (calls, b) => calls.filter((u) => isArticle(u) && u.includes(`/bbs/${b}/`));

  test(`內文頁在一輪中間掛了：連續 ${OUTAGE_ARTICLES} 篇重試都失敗 ⇒ 本輪不再抓內文，其餘的板照常搜尋、用已有的計數排名；下一輪照常抓`, async () => {
    expect(OUTAGE_ARTICLES).toBe(2);
    const store = seeded();
    const cs = clockSleep(T0);
    // C 的第 2 篇上一輪抓過（推 90）：這輪沒抓，用那次的計數
    const known = file(NOW - 1200, ("C".charCodeAt(0) * 32 + 1).toString(16).toUpperCase().slice(-3));
    await store.commit([{ type: "detailBoard", board: "C", round: SLOT - ROUND_SEC, entries: { [known]: [90, 0, 0, SLOT - ROUND_SEC] } }]);
    const ptt = pttOf({ hot, posts, fail: (u) => isArticle(u) && !u.includes("/bbs/A/") });
    const results = await runRound(store, ptt, cs);
    expect(results.at(-1).job.finishedAt).toBeDefined();
    expect(searched(ptt.calls)).toEqual(NAMES);
    // A 抓 3 篇；B 前 2 篇各試 3 次，第 3 篇和 C、D、E 都不抓
    expect(NAMES.map((b) => articlesOf(ptt.calls, b).length)).toEqual([3, 2 * MAX_TRIES, 0, 0, 0]);
    expect(results.filter((r) => r.retry)).toHaveLength(2 * (MAX_TRIES - 1));
    expect(kept(store)).toEqual({ A: "新", B: "新", C: "新", D: "新", E: "新" });
    expect(store.job.errors.map((e) => e.task.t)).toEqual(["detail", "detail", "detailOutage"]);
    expect(store.job.errors[2]).toMatchObject({ task: { t: "detailOutage", skipped: 1 }, error: expect.stringContaining("本輪不再抓內文") });
    const items = (b) => store.heads.get(b).items;
    expect(items("A").every((i) => i.detailed)).toBe(true);
    expect(items("B").every((i) => !i.detailed && i.num === 18)).toBe(true);
    expect(items("C")[0]).toMatchObject({ file: known, push: 90, detailed: true });
    expect(items("C").slice(1).every((i) => !i.detailed)).toBe(true);

    cs.advance(ROUND_SEC * 1000);
    const next = pttOf({ hot, posts });
    await runRound(store, next, cs);
    expect(NAMES.map((b) => articlesOf(next.calls, b).length)).toEqual([3, 3, 3, 3, 3]);
    expect(store.job.errors).toEqual([]);
    expect(store.job.detailOff).toBeUndefined();
  });

  test("兩篇失敗的中間有一篇抓到、或 404 ⇒ 重新計數，不觸發；隔著一板失敗的兩篇算連續", async () => {
    const run = async (site) => {
      const store = seeded();
      const calls = [];
      // site(板, 第幾篇) ⇒ "fail"／"gone"／undefined（正常）
      const base = pttOf({ hot, posts });
      const fetch = async (u) => {
        calls.push(u);
        const k = isArticle(u) && [/bbs\/(\w+)\//.exec(u)[1], (NOW - Number(/M\.(\d+)/.exec(u)[1])) / 600 - 1];
        const how = k && site(...k);
        if (how) return new Response("x", { status: how === "gone" ? 404 : 500 });
        return base.fetch(u);
      };
      await runRound(store, { fetch }, clockSleep(T0));
      return { store, tried: NAMES.map((b) => articlesOf(calls, b).length) };
    };
    for (const mid of [undefined, "gone"]) {
      const { store, tried } = await run((b, i) => (b === "A" ? ["fail", mid, "fail"][i] : undefined) ?? (b === "B" && i === 0 ? mid : undefined));
      expect(tried).toEqual([3 + 1 + 3, 3, 3, 3, 3]);
      expect(store.job.errors.map((e) => e.task.t)).toEqual(["detail", "detail"]);
      expect([store.job.detailOff, store.job.detailFails]).toEqual([undefined, undefined]);
    }
    // A 的最後一篇和 B 的第一篇
    const { store, tried } = await run((b, i) => ((b === "A" && i === 2) || (b === "B" && i === 0) ? "fail" : undefined));
    expect(tried).toEqual([2 + 3, 3, 0, 0, 0]);
    expect(store.job.errors.map((e) => e.task.t)).toEqual(["detail", "detail", "detailOutage"]);
  });

  test("維護時 hotboards.html 和搜尋都回 200 的維護頁：hot 改用紀錄、搜 2 板後停，頭條全部保留、這一輪做完", async () => {
    const store = seeded();
    await store.commit([{ type: "popularity", slot: SLOT - ROUND_SEC, nuser: Object.fromEntries(hot) }]);
    const ptt = pttOf({ hot, posts, maint: () => true });
    const results = await runRound(store, ptt, clockSleep(T0));
    expect(results.at(-1).job.finishedAt).toBeDefined();
    expect(ptt.calls.filter((u) => u.endsWith("/hotboards.html"))).toHaveLength(MAX_TRIES);
    expect(store.job.errors[0]).toMatchObject({ task: { t: "hot" }, error: "hotboards.html 解析不到看板" });
    expect(Object.keys(store.job.boards)).toEqual(NAMES);
    expect(searched(ptt.calls)).toEqual(["A", "B"]);
    expect(store.job.errors.filter((e) => e.task.t === "search").map((e) => e.error)).toEqual([expect.stringContaining("不是搜尋結果頁"), expect.stringContaining("不是搜尋結果頁")]);
    expect(kept(store)).toEqual({ A: "舊", B: "舊", C: "舊", D: "舊", E: "舊" });
  });
});

describe("文章自己的圖片：findLinks（內文頁的 bytes）", () => {
  const find = (page) => findLinks(new TextEncoder().encode(page));
  const of = (...body) => find(articleHtml({ body }));
  const img = "https://i.imgur.com/abc1234.jpg";
  const cover = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
  const news = "https://news.example.com/a/1";

  test("第一個圖片連結", () => {
    expect(of(img, "https://example.com/2.png")).toEqual({ picture: img, rank: RANK_BODY, links: [] });
  });

  test("YouTube 連結 ⇒ 影片封面", () => {
    for (const u of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://m.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ&t=3",
      "https://youtu.be/dQw4w9WgXcQ?si=xyz",
      "https://youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ",
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    ])
      expect(of(u).picture, u).toBe(cover);
  });

  test("圖片和 YouTube 都有 ⇒ 排前面的那個", () => {
    expect(of("https://youtu.be/dQw4w9WgXcQ", img).picture).toBe(cover);
    expect(of(img, "https://youtu.be/dQw4w9WgXcQ").picture).toBe(img);
  });

  test("App 能預覽的圖片網頁也算：imgur、twimg、meee、flickr、tenor、catbox", () => {
    for (const u of [
      "https://imgur.com/abc1234",
      "https://imgur.com/a/AbCdE",
      "https://pbs.twimg.com/media/GAbc_1-2?format=jpg&name=large",
      "https://meee.com.tw/AbC123",
      "https://flic.kr/p/2nAbCd",
      "https://www.flickr.com/photos/someone@N00/123456",
      "https://tenor.com/view/cat-gif-123456",
      "https://files.catbox.moe/abc123.png",
      "http://example.com/a.JPG?x=1",
    ])
      expect(of(u).picture, u).toBe(u);
  });

  const none = { picture: null, rank: null, links: [] };

  test("影片、直播、其他網頁不是圖片：網頁照順序放進 links，讀它們的預覽圖；影片檔不讀；同一區有圖片連結 ⇒ 用圖片連結", () => {
    for (const u of ["https://clips.twitch.tv/SomeClip", "https://www.youtube.com/@channel", "https://youtube.com.example.com/watch?v=dQw4w9WgXcQ", news])
      expect(of(u), u).toEqual({ ...none, links: [[u, RANK_BODY]] });
    for (const u of ["https://i.imgur.com/abc1234.mp4", "https://example.com/v.webm"]) expect(of(u), u).toEqual(none);
    expect(of(news, "https://example.com/b", img)).toEqual({ picture: img, rank: RANK_BODY, links: [] });
    expect(of(news, "https://example.com/b", news)).toEqual({ ...none, links: [[news, RANK_BODY], ["https://example.com/b", RANK_BODY]] });
  });

  test("不能連的網址（ptt.cc、內部網路）跳過，換下一個；最多記 LINKS_PER_READ 個；開過的（done）不記，換後面的", () => {
    const many = Array.from({ length: LINKS_PER_READ + 5 }, (_, i) => `https://news${i}.example.com/`);
    expect(of("https://www.ptt.cc/bbs/Stock/M.1.A.001.html", "http://192.168.1.1/", `https://example.com/${"a".repeat(1500)}`, ...many).links).toEqual(many.slice(0, LINKS_PER_READ).map((u) => [u, RANK_BODY]));
    const page = new TextEncoder().encode(articleHtml({ body: many }));
    expect(findLinks(page, many.slice(0, 10).map(urlId)).links.map(([u]) => u)).toEqual(many.slice(10));
  });

  test("一頁最多看 LINKS_SCANNED 個連結（CPU）：前面的照樣找得到", () => {
    const urls = (n) => Array.from({ length: n }, (_, i) => `https://news${i}.example.com/`);
    const comments = (n) => find(articleHtml({ body: [], push: n + 1, comments: [...urls(n), img] }));
    // 「※ 文章網址」那行也是一個連結
    expect(comments(LINKS_SCANNED - 2).picture).toBe(img);
    expect(comments(LINKS_SCANNED - 1)).toEqual({ picture: null, rank: null, links: urls(LINKS_PER_READ).map((u) => [u, RANK_COMMENT]) });
  });

  test("沒有連結 ⇒ 都沒有", () => {
    expect(of()).toEqual(none);
    expect(find(articleHtml({ push: 3 }))).toEqual(none);
  });

  // 一整頁：lines 是內文的每一行（"--" 這種純文字，或連結），after 是簽名行後面的東西。照 pttbbs addsignature 接簽名檔。
  const line = (l) => (l.startsWith("http") ? linkHtml(l) : l.startsWith(": http") ? `<span class="f6">: ${linkHtml(l.slice(2))}` : l.startsWith("> http") ? `<span class="f6">&gt; ${linkHtml(l.slice(2))}` : l);
  const push = (u) => `<div class="push"><span class="hl push-tag">推 </span><span class="f3 push-content">: ${linkHtml(u)}</span></div>`;
  const doc = ({ body = [], sig, after = [], origin = true }) =>
    find(
      '<html><body><div id="main-content" class="bbs-screen bbs-content"><div class="article-metaline"></div>\n' +
        body.map((l) => line(l) + (l.startsWith(": ") || l.startsWith("> ") ? "\n</span>" : "\n")).join("") +
        (sig ? `\n--\n${sig.map((l) => `${line(l)}\n`).join("")}` : "") +
        (origin ? `\n--\n${SIGNATURE_HTML}` : "") +
        after.join("") +
        '</div>\n    \n    <div id="article-polling" data-pollurl="/poll/x"></div>\n</body></html>',
    );
  const [p1, p2, p3] = [1, 2, 3].map((n) => `https://i.imgur.com/order${n}.jpg`);
  const [l1, l2, l3] = [1, 2, 3].map((n) => `https://site${n}.example.com/a`);

  test("順序：內文、推文、引文；每一區先看圖片連結，前面的區的其他連結放進 links", () => {
    expect(doc({ body: [`: ${p3}`, p1], after: [push(p2)] })).toEqual({ picture: p1, rank: RANK_BODY, links: [] });
    expect(doc({ body: [`: ${p3}`, "文字"], after: [push(p2)] })).toEqual({ picture: p2, rank: RANK_COMMENT, links: [] });
    expect(doc({ body: [`: ${p3}`, "文字"], after: [push(l2)] })).toEqual({ picture: p3, rank: RANK_QUOTE, links: [[l2, RANK_COMMENT]] });
    // 推文有圖片連結 ⇒ 推文的其他連結不讀，內文的要讀
    expect(doc({ body: [l1], after: [push(l2), push(p2)] })).toEqual({ picture: p2, rank: RANK_COMMENT, links: [[l1, RANK_BODY]] });
    // 都沒有圖片連結 ⇒ 三區的連結照順序，不是照在頁面上的位置
    expect(doc({ body: [`: ${l3}`, l1], after: [push(l2)] })).toEqual({ ...none, links: [[l1, RANK_BODY], [l2, RANK_COMMENT], [l3, RANK_QUOTE]] });
    // 同一個網址在兩區 ⇒ 算前面的
    expect(doc({ body: [`: ${l1}`, l1], after: [push(l1)] }).links).toEqual([[l1, RANK_BODY]]);
  });

  test("引文：「: 」「> 」開頭的行、「※ 引述」那行；同一行畫了顏色、前一行有圖片預覽也認得", () => {
    expect(doc({ body: [`> ${p3}`] })).toEqual({ picture: p3, rank: RANK_QUOTE, links: [] });
    expect(find(`<div id="main-content">\n<span class="f2">※ 引述《a (${linkHtml(p3)})》之銘言：\n</span>${SIGNATURE_HTML}`).rank).toBe(RANK_QUOTE);
    expect(find(`<div id="main-content">\n文字\n<div class="richcontent"><img src="x"></div><span class="f6">: </span><span class="f1">看</span>${linkHtml(p3)}\n${SIGNATURE_HTML}`).rank).toBe(RANK_QUOTE);
    // 行中間的冒號不是引文
    expect(doc({ body: [`圖: `, p1] }).rank).toBe(RANK_BODY);
    expect(find(`<div id="main-content">\n圖: ${linkHtml(p1)}\n${SIGNATURE_HTML}`).rank).toBe(RANK_BODY);
  });

  test("簽名檔（最多 6 行）的圖片和連結都不用", () => {
    expect(doc({ body: ["文字"], sig: [p1] })).toEqual(none);
    expect(doc({ body: ["文字"], sig: ["1", "2", "3", l1, "5", p1] })).toEqual(none);
    expect(doc({ body: [l1], sig: [p1, l2] })).toEqual({ ...none, links: [[l1, RANK_BODY]] });
    expect(doc({ body: [p2], sig: [p1] }).picture).toBe(p2);
    // 簽名檔裡自己有「--」、有顏色的「--」
    expect(doc({ body: ["文字"], sig: [p1, "--", "x"] })).toEqual(none);
    expect(doc({ body: ["文字", "", '<span class="f2">--', "</span>" + "簽名", p1] })).toEqual(none);
    // 作者把 ※ 發信站 那行刪了：有推文、沒有推文
    expect(doc({ body: ["文字"], sig: [p1], origin: false })).toEqual(none);
    expect(doc({ body: ["文字"], sig: [p1], origin: false, after: [push(l2)] })).toEqual({ ...none, links: [[l2, RANK_COMMENT]] });
  });

  test("沒有簽名檔、內文自己有「--」：上面和下面的圖片照樣是內文的（太靠近結尾、分不出來的除外）", () => {
    expect(doc({ body: [p1] }).picture).toBe(p1);
    const long = Array(8).fill("文字");
    expect(doc({ body: ["前言", "--", p1, ...long] })).toEqual({ picture: p1, rank: RANK_BODY, links: [] });
    expect(doc({ body: ["前言", "--", ...long, p1], sig: [p2] }).picture).toBe(p1);
    expect(doc({ body: ["前言", "-----", p1] }).picture).toBe(p1);
    expect(doc({ body: ["前言", "--", p1] })).toEqual(none);
  });

  test("引文裡的簽名檔也不用", () => {
    expect(doc({ body: [": 文字", ": --", `: ${p3}`] })).toEqual(none);
    expect(doc({ body: [`: ${p2}`, ": --", `: ${p3}`] }).picture).toBe(p2);
  });

  test("推文區：簽名行後面全部都算，包括作者加在推文之間的文字；裡面轉錄的簽名檔不用", () => {
    expect(doc({ after: [`編輯：${linkHtml(p2)}\n`, push(p3)] })).toEqual({ picture: p2, rank: RANK_COMMENT, links: [] });
    // 轉錄：原文是內文，原文的推文在推文區；最後是轉錄的簽名行
    const forwarded = (body) => doc({ body: ["※ [本文轉錄自 Stock 看板 #1abc]", "", ...body], after: [push(p2), `\n${SIGNATURE_HTML}`, push(p3)] });
    expect(forwarded([p1])).toEqual({ picture: p1, rank: RANK_BODY, links: [] });
    expect(forwarded([]).picture).toBe(p2);
    // 內文貼了別篇整篇：後面那個簽名行前面是作者自己的簽名檔
    expect(doc({ after: [`文字\n\n--\n${linkHtml(p1)}\n\n--\n${SIGNATURE_HTML}`, push(p3)] }).picture).toBe(p3);
  });

  test("沒有簽名行：推文還是推文", () => {
    expect(find(articleHtml({ body: [], push: 1, comments: [img], signature: false }))).toEqual({ picture: img, rank: RANK_COMMENT, links: [] });
    expect(find(articleHtml({ body: [img], push: 1, signature: false })).rank).toBe(RANK_BODY);
  });

  test("網址裡的 HTML entity 解回來", () => {
    const u = `https://example.com/a.jpg?a=1&b='2'`;
    expect(linkHtml(u)).toContain("&amp;b=&#39;2&#39;");
    expect(of(u).picture).toBe(u);
  });

  test("只認 http 和 https", () => {
    expect(of("ftp://example.com/a.jpg", "httpx://example.com/a.jpg", "javascript:alert(1)//a.jpg")).toEqual(none);
  });

  test("太長的圖片網址不存，往下找", () => {
    const long = (n) => `https://example.com/${"a".repeat(n - "https://example.com/.jpg".length)}.jpg`;
    expect(MAX_PICTURE_URL).toBe(300);
    expect(of(long(300)).picture).toHaveLength(300);
    expect(of(long(301), img).picture).toBe(img);
    expect(of(long(5000), img).picture).toBe(img);
    expect(of(long(301))).toEqual(none);
  });

  test("subarray（不從 buffer 開頭）也要對", () => {
    const bytes = new TextEncoder().encode(articleHtml({ body: [img] }));
    const padded = new Uint8Array(bytes.length + 7);
    padded.set(bytes, 7);
    expect(findLinks(padded.subarray(7)).picture).toBe(img);
  });
});

describe("頭條文章的圖片（整輪）", () => {
  const pic = (n) => `https://i.imgur.com/pic${n}.jpg`;
  const links = { "001": [pic(1)], "002": ["https://youtu.be/dQw4w9WgXcQ"], "003": ["https://news.example.com/3"], "004": [pic(4)] };
  const old = file(NOW - 20 * 3600, "004");
  const pictures = async (store) => Object.fromEntries((await store.headlines())[0].items.map((i) => [i.title, i.picture]));
  const found = { 爆文: pic(1), 四十: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", 十五: undefined, 二十小時: pic(4) };
  const round = async (store, cs, site) => {
    const ptt = fakePtt(site);
    await runRound(store, ptt, cs);
    return ptt;
  };

  test("新頭條和圖片一起寫進去；排名和沒有圖片時一樣；沒有圖片的文章不多欄位", async () => {
    const plain = new MemoryStore();
    await round(plain, clockSleep(T0), siteFor());
    const store = new MemoryStore();
    const ptt = await round(store, clockSleep(T0), siteFor(links));
    expect(await pictures(store)).toEqual(found);
    const heads = await store.headlines();
    const strip = (hs) => hs.map((h) => ({ ...h, items: h.items.map(({ picture: _p, ...i }) => i) }));
    expect(strip(heads)).toEqual(await plain.headlines());
    expect(heads[0].items.find((i) => i.title === "十五")).not.toHaveProperty("picture");
    // 沒有多任何請求
    expect(ptt.calls).toHaveLength(1 + 2 + 4 + 1 + 1);
    // 每一次寫進 D1 的 job.counts 還是舊版讀得懂的 [推, 噓, →]（圖片另外放）
    const counts = store.written.filter((op) => op.type === "job").flatMap((op) => Object.values(op.job.counts ?? {})).flatMap(Object.values);
    expect(counts.every((c) => c === 0 || c.length === 3)).toBe(true);
    expect(store.job.pics ?? {}).toEqual({});
  });

  test("本輪沒重讀的文章留著圖片；超過 24 小時、靠快取留在頭條的也是", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await round(store, cs, siteFor(links));
    cs.advance(ROUND_SEC * 1000);
    const ptt = await round(store, cs, siteFor(links));
    expect(ptt.calls.some((u) => u.includes(old))).toBe(false);
    expect(await pictures(store)).toEqual(found);

    cs.advance(5 * 3600 * 1000);
    await round(store, cs, siteFor(links));
    expect((await store.headlines())[0].items.find((i) => i.title === "二十小時")).toMatchObject({ cached: true, picture: pic(4) });
  });

  test("找到過的圖片不再換：重讀時內文沒有連結了、或換了別的，留第一次找到的", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await round(store, cs, siteFor(links));
    cs.advance(ROUND_SEC * 1000);
    const ptt = await round(store, cs, siteFor({ ...links, "001": [], "002": [pic(9)] }));
    expect(ptt.calls.some((u) => u.includes(file(NOW - 1800, "001")))).toBe(true);
    expect(await pictures(store)).toEqual(found);
  });

  test("改版前存的資料沒有圖片欄：照常排名，重讀到的那次才有圖片", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await round(store, cs, siteFor());
    cs.advance(ROUND_SEC * 1000);
    await round(store, cs, siteFor(links));
    // 「二十小時」本輪沒重讀 ⇒ 還沒有
    expect(await pictures(store)).toEqual({ ...found, 二十小時: undefined });
    cs.advance(2 * 3600 * 1000);
    await round(store, cs, siteFor(links));
    expect(await pictures(store)).toEqual(found);
  });

  test("文章被刪：不在頭條，也不留它的圖片", async () => {
    const store = new MemoryStore();
    const site = siteFor(links);
    const gone = file(NOW - 1800, "001");
    await round(store, clockSleep(T0), (u) => (u.includes(gone) ? undefined : site(u)));
    expect(await pictures(store)).toEqual({ 四十: found.四十, 十五: undefined, 二十小時: pic(4) });
    expect(store.boards.get("Stock").v[gone]).toBeUndefined();
    expect(JSON.stringify(store.job)).not.toContain(pic(1));
  });

  test("finish 放棄了的板：publish 寫回內文計數時帶著圖片", async () => {
    class Broken extends MemoryStore {
      async finishData(b, ...a) {
        if (b === "Stock") throw new Error("D1 掛了");
        return super.finishData(b, ...a);
      }
    }
    const store = new Broken();
    await round(store, clockSleep(T0), siteFor(links));
    const v = store.boards.get("Stock").v;
    expect(v[file(NOW - 1800, "001")][4]).toBe(pic(1));
    expect(v[file(NOW - 7200, "003")][4]).toBeNull();
    expect(store.job.pics).toBeUndefined();
  });
});

describe("連到的網頁的圖片（整輪）", () => {
  const news = (n) => `https://news${n}.example.com/a`;
  const pic = (n) => `https://cdn.example.com/${n}.jpg`;
  const web = (u) => {
    const m = /^https:\/\/news(\w+)\.example\.com\/a$/.exec(u);
    return m ? previewHtml(pic(m[1])) : undefined;
  };
  // 連著叫 child 直到這輪做完，之間不等（一輪的時間看得準）。回傳每個 child 的結果。
  const round = async (store, ptt, cs, opts = {}) => {
    const out = [];
    for (let i = 0; i < 400; i++) {
      out.push(await tick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, warmupTasks: 0, cpuBudgetMs: 3.6, ...opts }));
      if (out.at(-1).idle || out.at(-1).job?.finishedAt) return out;
    }
    throw new Error("一輪跑不完");
  };
  const nextRound = (cs) => cs.advance(ROUND_SEC * 1000 - (cs.clock() % (ROUND_SEC * 1000)) + 30_000);
  const pictures = async (store, b = "Stock") => Object.fromEntries((await store.headlines()).find((h) => h.board === b).items.map((i) => [i.title, i.picture]));
  const strip = (hs) => hs.map((h) => ({ ...h, items: h.items.map(({ picture: _p, ...i }) => i) }));
  const headlinesWritten = (store, b) => store.written.filter((op) => op.type === "headline" && op.board === b);
  const links = { "002": [news(2)], "003": [news(3), "https://other.example.com/"], "004": ["https://i.imgur.com/own.jpg"] };

  test("新頭條和圖片一起寫進去：頭條只寫一次；排名、ptt.cc 的請求和時間跟沒有連結時一樣；找到後不再讀", async () => {
    const plain = new MemoryStore();
    const pcs = clockSleep(T0);
    const pptt = fakePtt(siteFor());
    await round(plain, pptt, pcs);

    const store = new MemoryStore();
    const cs = clockSleep(T0);
    // 每頁 300 ms：在 ptt.cc 的請求間隔裡就做完。
    const ptt = fakePtt(siteFor(links), { web: (u) => (cs.advance(300), web(u)) });
    const children = await round(store, ptt, cs);
    expect(headlinesWritten(store, "Stock")).toHaveLength(1);
    expect(await pictures(store)).toEqual({ 爆文: undefined, 四十: pic(2), 十五: pic(3), 二十小時: "https://i.imgur.com/own.jpg" });
    expect(ptt.webCalls.sort()).toEqual([news(2), news(3)]);
    expect(strip(await store.headlines())).toEqual(await plain.headlines());
    expect(ptt.calls).toEqual(pptt.calls);
    expect(cs.clock()).toBe(pcs.clock());
    // 讀其他網站的 child 不做別的
    expect(children.filter((c) => c.kinds.news).map((c) => c.kinds)).toEqual([{ news: 1 }]);
    expect(children.reduce((n, c) => n + c.fetches, 0)).toBe(ptt.calls.length);
    // job 裡不留東西
    for (const k of ["links", "news", "pics", "ranks", "counts"]) expect(store.job[k] ?? {}, k).toEqual({});
    // 開每一頁的紀錄跟頭條同一次寫入，放在 history 的 p
    const f = (hex, ago) => file(NOW - ago, hex);
    const { p } = [...store.history.values()].find((r) => r.board === "Stock").v;
    expect(p).toEqual({ ms: expect.any(Number), runs: 1, left: 0, l: [[f("002", 3600), news(2), RANK_BODY, 1, pic(2), 1, 600, 0], [f("003", 7200), news(3), RANK_BODY, 1, pic(3), 1, 300, 0]] });
    expect(p.ms).toBeGreaterThanOrEqual(600);
    expect([...store.history.values()].find((r) => r.board === "Small").v).not.toHaveProperty("p");

    nextRound(cs);
    const again = fakePtt(siteFor(links), { web });
    await round(store, again, cs);
    expect(again.webCalls).toEqual([]);
    expect((await pictures(store)).四十).toBe(pic(2));
    expect([...store.history.values()].at(-1).v).not.toHaveProperty("p");
  });

  test("很慢的網站：這板的頭條照樣在這一輪寫進去、最多晚 NEWS_MS；下一輪再試，成功就有圖片", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const slow = () => {
      cs.advance(NEWS_MS);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    };
    const pcs = clockSleep(T0);
    await round(new MemoryStore(), fakePtt(siteFor()), pcs);
    await round(store, fakePtt(siteFor(links), { web: (u) => (u === news(2) ? slow() : web(u)) }), cs);
    expect(await pictures(store)).toMatchObject({ 四十: undefined, 十五: pic(3) });
    expect((await store.headlines()).map((h) => h.board)).toEqual(["Stock", "Small"]);
    expect(store.job.errors).toEqual([]);
    expect(cs.clock() - pcs.clock()).toBeLessThanOrEqual(NEWS_MS);

    nextRound(cs);
    const ptt = fakePtt(siteFor(links), { web });
    await round(store, ptt, cs);
    expect(ptt.webCalls).toEqual([news(2)]);
    expect(await pictures(store)).toMatchObject({ 四十: pic(2), 十五: pic(3) });
  });

  test("一直失敗的網站：每輪試一次，共 NEWS_TRIES 次就不再試；作者換了連結 ⇒ 重新試", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    let tried = 0;
    const down = (u) => (u === news(2) ? (tried++, new Response("busy", { status: 503 })) : web(u));
    for (let i = 0; i < NEWS_TRIES + 2; i++) {
      await round(store, fakePtt(siteFor(links), { web: down }), cs);
      expect(tried).toBe(Math.min(i + 1, NEWS_TRIES));
      expect((await pictures(store)).四十).toBeUndefined();
      nextRound(cs);
    }
    await round(store, fakePtt(siteFor({ ...links, "002": [news(9)] }), { web: down }), cs);
    expect((await pictures(store)).四十).toBe(pic(9));
  });

  test("讀到了但沒有預覽圖、或網址不能連：不再讀，重讀內文也一樣", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const site = siteFor({ "002": [news(2)], "003": ["https://www.ptt.cc/bbs/Stock/M.1.A.001.html"], "001": ["http://192.168.1.1/admin"] });
    const first = fakePtt(site, { web: () => "<html><head></head></html>" });
    await round(store, first, cs);
    expect(first.webCalls).toEqual([news(2)]);
    nextRound(cs);
    const again = fakePtt(site, { web });
    await round(store, again, cs);
    expect(again.webCalls).toEqual([]);
  });

  test("自己的圖片優先：重讀時作者加了圖片，就不讀連到的網頁", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await round(store, fakePtt(siteFor({ "002": [news(2)] }), { web: () => new Response("", { status: 500 }) }), cs);
    nextRound(cs);
    const ptt = fakePtt(siteFor({ "002": [news(2), "https://i.imgur.com/new.jpg"] }), { web });
    await round(store, ptt, cs);
    expect(ptt.webCalls).toEqual([]);
    expect((await pictures(store)).四十).toBe("https://i.imgur.com/new.jpg");
  });

  // 一板多篇：boards 是 { 板: [[代號, 幾秒前發的, 列表推文分數], …] }，每篇內文連到 news<代號>。
  const manySite = (boards, now, link = news) => (u) => {
    if (u === "https://www.ptt.cc/bbs/hotboards.html") return hotHtml(Object.keys(boards).map((b, i) => [b, 9000 - i]));
    const q = parseSearchUrl(u);
    if (q) return q.page === 1 ? searchHtml(q.board, boards[q.board].map(([hex, posted, nrec]) => ({ file: file(posted, hex), nrec, title: hex })).filter((r) => r.nrec >= q.min)) : undefined;
    const m = /\/M\.\d+\.A\.(\w+)\.html$/.exec(u);
    return m ? articleHtml({ push: 50, body: link ? [link(m[1])] : [] }) : undefined;
  };
  const hexOf = (n) => n.toString(16).toUpperCase().padStart(3, "0");
  const many = (names, per) => Object.fromEntries(names.map((b, i) => [b, Array.from({ length: per }, (_, k) => [hexOf(i * 100 + k + 1), NOW - 600 - k * 60, 50])]));

  test("部署後的第一輪：已經在頭條上的一輪最多補 NEWS_BACKLOG 篇、分幾輪補完；新上頭條的不佔名額，同一輪就有圖片", async () => {
    const boards = many(["Aa", "Bb", "Cc"], 25);
    const store = new MemoryStore(["Aa", "Bb", "Cc"]);
    const cs = clockSleep(T0);
    // 改版前的資料：沒有連結、沒有圖片。
    await round(store, fakePtt(manySite(boards, NOW, null)), cs);
    const missing = async () => (await store.headlines()).flatMap((h) => h.items).filter((i) => !i.picture).map((i) => i.title);
    expect(await missing()).toHaveLength(75);

    nextRound(cs);
    // 最後一板有一篇新的。
    boards.Cc.push(["FFF", Math.floor(cs.clock() / 1000) - 60, 90]);
    const seen = [];
    for (let left = 75; left > 0; ) {
      const ptt = fakePtt(manySite(boards, NOW), { web });
      await round(store, ptt, cs);
      expect(ptt.webCalls.length).toBeLessThanOrEqual(NEWS_BACKLOG + 1);
      seen.push(...ptt.webCalls);
      const now = await missing();
      expect(now).not.toContain("FFF");
      expect(now.length).toBeLessThan(left);
      left = now.length;
      nextRound(cs);
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBeGreaterThan(NEWS_BACKLOG);
  });

  test("每個 child 最多讀 NEWS_PER_CHILD 篇；連線全都逾時：一輪最多花 NEWS_ROUND_MS 在這上面，頭條照樣全部寫進去，沒讀到的不算試過", async () => {
    const boards = many(["Aa", "Bb", "Cc"], 25);
    const plain = clockSleep(T0);
    await round(new MemoryStore(["Aa", "Bb", "Cc"]), fakePtt(manySite(boards, NOW, null)), plain);
    const store = new MemoryStore(["Aa", "Bb", "Cc"]);
    const cs = clockSleep(T0);
    // 同一個 child 的請求同時逾時：時間只走一次。
    let until = 0;
    const ptt = fakePtt(manySite(boards, NOW), {
      web: () => {
        if (cs.clock() >= until) cs.advance((until = cs.clock() + NEWS_MS) - cs.clock());
        throw new DOMException("timeout", "TimeoutError");
      },
    });
    const children = await round(store, ptt, cs);
    expect((await store.headlines()).map((h) => h.items.length)).toEqual([25, 25, 25]);
    expect(cs.clock() - plain.clock()).toBeLessThanOrEqual(NEWS_ROUND_MS + NEWS_MS);
    const newsChildren = children.filter((c) => c.kinds.news);
    expect(newsChildren.every((c) => Object.keys(c.kinds).length === 1 && c.kinds.news === 1)).toBe(true);
    expect(ptt.webCalls.length).toBeLessThanOrEqual(newsChildren.length * NEWS_PER_CHILD);
    const tries = [...store.boards.values()].flatMap((r) => Object.values(r.v)).filter((e) => e[6]?.[0][2] === 1).length;
    expect(tries).toBe(ptt.webCalls.length);
    expect(tries).toBeLessThan(75);
  });

  test("這一輪沒重讀內文的文章上了頭條：用上次讀到的連結，照樣跟圖片一起出現", async () => {
    // Small 只有 1 篇頭條：第一輪是 001；第二輪 001 被刪，七小時前的 002 上來，它 60 分鐘才重讀一次。
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const rows = [["001", NOW - 600, 60], ["002", NOW - 7 * 3600, 90]];
    const site = (list) => (u) => (u.endsWith("hotboards.html") ? hotHtml([["Small", 100]]) : manySite({ Small: list }, NOW)(u));
    const first = fakePtt(site(rows), { web });
    await round(store, first, cs);
    expect(await pictures(store, "Small")).toEqual({ "001": pic("001") });
    expect(first.webCalls).toEqual([news("001")]);
    nextRound(cs);
    const second = fakePtt(site(rows.slice(1)), { web });
    await round(store, second, cs);
    expect(second.calls.some((u) => u.includes(".A.002.html"))).toBe(false);
    expect(headlinesWritten(store, "Small").at(-1).items.map((i) => [i.title, i.picture])).toEqual([["002", pic("002")]]);
  });

  test("同一個網站的兩篇在不同的板（不同的 child）：請求也隔 1 秒以上；轉址後的網站也算", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const at = [];
    const ptt = fakePtt(siteFor({ "002": ["https://s.example.net/1"], "006": ["https://site.example.com/2"] }), {
      web: (u) => {
        if (new URL(u).hostname === "s.example.net") return new Response("", { status: 302, headers: { location: "https://site.example.com/1" } });
        at.push(cs.clock());
        return previewHtml(pic(1));
      },
    });
    await round(store, ptt, cs);
    expect(at).toHaveLength(2);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(1000);
    expect(store.job.errors).toEqual([]);
  });

  test("child 在讀其他網站時被中止：小心模式再試一次，又被中止就放棄、算一次失敗；頭條照樣寫進去", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    let hits = 0;
    const slot = Math.floor(T0 / 1000 / ROUND_SEC) * ROUND_SEC;
    const fetches = fakePtt(siteFor(links), { web: (u) => (u === news(2) ? (hits++, new Promise(() => {})) : web(u)) });
    // tick 停在永遠不回來的請求 ⇒ 當作這個 child 被中止。
    const run = (_ms, _first, lease) =>
      new Promise((ok, no) => {
        const before = hits;
        const poll = setInterval(() => hits > before && (clearInterval(poll), no(new Error("Worker exceeded CPU time limit."))), 1);
        runTick({ fetch: fetches.fetch, store, clock: cs.clock, sleep: cs.sleep, warmupTasks: 0, cpuBudgetMs: 3.6, lease: lease.token, careful: lease.careful }).then((r) => (clearInterval(poll), ok(r)), no);
      });
    let m;
    for (let i = 0; i < 10 && !(store.job?.finishedAt && store.job.slot === slot); i++) {
      m = await cronMinute({ store, clock: cs.clock, sleep: cs.sleep, run });
      cs.advance(60_000 - (cs.clock() % 60_000));
    }
    expect(m.results.at(-1).finished).toBe(true);
    expect(hits).toBe(2);
    expect((await pictures(store)).四十).toBeUndefined();
    expect(Object.keys(await pictures(store))).toHaveLength(4);
    const entry = store.boards.get("Stock").v[file(NOW - 3600, "002")];
    expect(entry.slice(4)).toEqual([null, 0, [[news(2), RANK_BODY, 1]]]);
  });

  test("存的格式舊版讀得懂：前 4 個是數字，第 5 個是圖片網址或 null；頭條的文章不多欄位", async () => {
    const store = new MemoryStore();
    const site = siteFor({ ...links, "001": [news(1)] });
    await round(store, fakePtt(site, { web: (u) => (u === news(1) ? new Response("", { status: 500 }) : u === news(2) ? "<html></html>" : web(u)) }), clockSleep(T0));
    const v = store.boards.get("Stock").v;
    const tail = (hex) => Object.entries(v).find(([f]) => f.endsWith(hex))[1].slice(4);
    expect([tail("001"), tail("002"), tail("003"), tail("004")]).toEqual([[null, 0, [[news(1), RANK_BODY, 1]]], [null, 0, [], [urlId(news(2))]], [pic(3), RANK_BODY], ["https://i.imgur.com/own.jpg", RANK_BODY]]);
    expect(Object.values(v).every((e) => e.slice(0, 4).every(Number.isFinite))).toBe(true);
    const keys = new Set((await store.headlines()).flatMap((h) => h.items).flatMap(Object.keys));
    expect([...keys].filter((k) => ["link", "links", "area", "tries", "done"].includes(k))).toEqual([]);
  });

  test("finish 放棄了的板：publish 寫回的內文計數帶著連結，下一輪照樣讀得到圖片", async () => {
    class Broken extends MemoryStore {
      async finishData(b, ...a) {
        if (b === "Stock" && this.broken) throw new Error("D1 掛了");
        return super.finishData(b, ...a);
      }
    }
    const store = new Broken();
    store.broken = true;
    const cs = clockSleep(T0);
    await round(store, fakePtt(siteFor(links), { web }), cs);
    expect(store.boards.get("Stock").v[file(NOW - 3600, "002")].slice(4)).toEqual([null, 0, [[news(2), RANK_BODY]]]);
    for (const k of ["links", "news", "pics", "ranks", "counts"]) expect(store.job[k], k).toBeUndefined();
    store.broken = false;
    nextRound(cs);
    await round(store, fakePtt(siteFor(links), { web }), cs);
    expect(await pictures(store)).toMatchObject({ 四十: pic(2), 十五: pic(3) });
  });

  // 一篇文章的整頁（"003"）換成 html，其他照 siteFor。
  const withPage = (page) => (u) => (u.includes(file(NOW - 7200, "003")) ? page() : siteFor()(u));
  const comment = (u) => `<div class="push"><span class="hl push-tag">推 </span>: ${linkHtml(u)}</div>`;
  const doc003 = (body, comments = []) => () => `<div id="main-content">\n${body}\n\n--\n${SIGNATURE_HTML}${comments.map(comment).join("")}`;
  const entry003 = (store) => store.boards.get("Stock").v[file(NOW - 7200, "003")].slice(4);

  test("內文的連結這一輪沒讀到 ⇒ 先用推文的圖片、同一輪就有；之後讀到了就換成內文的，之後不再換", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const mine = "https://i.imgur.com/comment.jpg";
    const site = withPage(doc003(linkHtml(news(3)), [mine]));
    await round(store, fakePtt(site, { web: () => new Response("", { status: 503 }) }), cs);
    expect((await pictures(store)).十五).toBe(mine);
    expect(entry003(store)).toEqual([mine, RANK_COMMENT, [[news(3), RANK_BODY, 1]]]);
    nextRound(cs);
    await round(store, fakePtt(site, { web }), cs);
    expect((await pictures(store)).十五).toBe(pic(3));
    expect(entry003(store)).toEqual([pic(3), RANK_BODY]);
    nextRound(cs);
    const last = fakePtt(withPage(doc003("沒有連結了", ["https://i.imgur.com/other.jpg"])), { web });
    await round(store, last, cs);
    expect((await pictures(store)).十五).toBe(pic(3));
    expect(last.webCalls).toEqual([]);
  });

  test("推文、引文的連結也照順序讀：前一個沒有圖才讀下一個；讀到推文的，內文失敗的下一輪還會再試", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const site = withPage(doc003(`<span class="f6">: ${linkHtml(news("q"))}\n</span>${linkHtml(news(3))}`, [news("c")]));
    let down = true;
    const w = (u) => (u === news(3) && down ? new Response("", { status: 503 }) : web(u));
    const first = fakePtt(site, { web: w });
    await round(store, first, cs);
    expect(first.webCalls).toEqual([news(3), news("c")]);
    expect((await pictures(store)).十五).toBe(pic("c"));
    expect(entry003(store)).toEqual([pic("c"), RANK_COMMENT, [[news(3), RANK_BODY, 1]]]);
    nextRound(cs);
    down = false;
    const second = fakePtt(site, { web: w });
    await round(store, second, cs);
    expect(second.webCalls).toEqual([news(3)]);
    expect((await pictures(store)).十五).toBe(pic(3));
  });

  const many003 = (n) => Array.from({ length: n }, (_, i) => `https://many${i}.example.com/`);
  const lookups = (store) => [...store.history.values()].filter((r) => r.board === "Stock").at(-1).v.p;

  test("不限頁數：推文很多連結，這一輪一個一個開到有圖為止，頭條只寫一次；開過沒有圖的之後不再開", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const urls = many003(LINKS_PER_READ + 10);
    const site = withPage(doc003("", urls));
    const empty = (u) => (cs.advance(100), u === urls[27] ? previewHtml(pic("last")) : "<html></html>");
    const ptt = fakePtt(site, { web: empty });
    const children = await round(store, ptt, cs);
    expect(ptt.webCalls).toEqual(urls.slice(0, 28));
    expect(headlinesWritten(store, "Stock")).toHaveLength(1);
    expect((await pictures(store)).十五).toBe(pic("last"));
    expect(entry003(store).slice(0, 2)).toEqual([pic("last"), RANK_COMMENT]);
    expect(lookups(store)).toMatchObject({ runs: children.filter((c) => c.kinds.news).length, left: 0 });
    expect(lookups(store).l.map(([, u, , state]) => [u, state])).toEqual(urls.slice(0, 28).map((u, i) => [u, i === 27 ? 1 : 0]));
    nextRound(cs);
    const again = fakePtt(site, { web: empty });
    await round(store, again, cs);
    expect(again.webCalls).toEqual([]);
  });

  test("一篇的連結比 LINKS_PER_READ 多：都沒有圖 ⇒ 下一輪重讀內文時接著開後面的，不從頭來", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const urls = many003(LINKS_PER_READ + 3);
    const seen = [];
    for (let i = 0; i < 3; i++) {
      const ptt = fakePtt(withPage(doc003("", urls)), { web: () => (cs.advance(50), "<html></html>") });
      await round(store, ptt, cs);
      seen.push(ptt.webCalls);
      nextRound(cs);
    }
    expect(seen).toEqual([urls.slice(0, LINKS_PER_READ), urls.slice(LINKS_PER_READ), []]);
    expect(entry003(store)).toEqual([null, 0, [], urls.map(urlId)]);
  });

  test("一板的時間（NEWS_BOARD_MS）用完：先寫頭條，紀錄寫還有幾篇沒開完；下一輪從沒開過的接著，失敗的排後面", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const urls = many003(12);
    const site = withPage(doc003("", urls));
    const plain = clockSleep(T0);
    await round(new MemoryStore(), fakePtt(siteFor()), plain);
    const slow = (u) => {
      cs.advance(2900);
      if (u === urls[1]) throw new DOMException("timeout", "TimeoutError");
      return "<html></html>";
    };
    const first = fakePtt(site, { web: slow });
    await round(store, first, cs);
    const n = first.webCalls.length;
    expect(first.webCalls).toEqual(urls.slice(0, n));
    expect(n).toBeGreaterThan(3);
    expect(n).toBeLessThan(12);
    expect(cs.clock() - plain.clock()).toBeLessThanOrEqual(NEWS_BOARD_MS + NEWS_MS);
    expect(headlinesWritten(store, "Stock")).toHaveLength(1);
    expect(lookups(store).left).toBe(1);
    nextRound(cs);
    const second = fakePtt(site, { web: () => "<html></html>" });
    await round(store, second, cs);
    expect(second.webCalls).toEqual([...urls.slice(n), urls[1]]);
    expect(lookups(store).l.at(-1).slice(1, 6)).toEqual([urls[1], RANK_COMMENT, 0, "none", 2]);
    expect(lookups(store).left).toBe(0);
  });

  test("失敗的連結每輪試一次、共 NEWS_TRIES 次；第幾次和原因記在紀錄裡", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const urls = many003(5);
    const log = [];
    for (let i = 0; i < NEWS_TRIES + 1; i++) {
      const ptt = fakePtt(withPage(doc003("", urls)), { web: () => new Response("", { status: 500 }) });
      await round(store, ptt, cs);
      expect(ptt.webCalls).toEqual(i < NEWS_TRIES ? urls : []);
      log.push(lookups(store)?.l.map(([, , , state, why, n]) => [state, why, n]));
      nextRound(cs);
    }
    expect(log).toEqual([...[1, 2, 3].map((n) => urls.map(() => [-1, "HTTP 500", n])), undefined]);
  });

  test("好幾篇（不同的板）連到同一頁：一輪只開一次，每篇都有結果，紀錄也都有", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const ptt = fakePtt(siteFor({ "002": [news(1)], "003": [news(2), news(1)], "006": [news(2), news(1)] }), { web: (u) => (u === news(2) ? "<html></html>" : web(u)) });
    await round(store, ptt, cs);
    expect(ptt.webCalls.sort()).toEqual([news(1), news(2)]);
    expect(await pictures(store)).toMatchObject({ 四十: pic(1), 十五: pic(1) });
    expect(Object.values(await pictures(store, "Small"))).toContain(pic(1));
    const small = [...store.history.values()].find((r) => r.board === "Small").v.p.l;
    expect(small.map((l) => l.slice(1))).toEqual([[news(2), RANK_BODY, 0, "none", 1], [news(1), RANK_BODY, 1, pic(1), 1]]);
  });

  test("比較優先的區後來才有圖片連結 ⇒ 換；同一區或比較後面的不換", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    const [q, c1, c2, b] = ["q", "c1", "c2", "b"].map((n) => `https://i.imgur.com/${n}.jpg`);
    const quote = `<span class="f6">: ${linkHtml(q)}\n</span>`;
    const steps = [[quote, [], q], [quote, [c1], c1], [quote, [c2], c1], [quote, [], c1], [quote + linkHtml(b), [c2], b], [quote, [c2], b]];
    for (const [body, comments, want] of steps) {
      await round(store, fakePtt(withPage(doc003(body, comments))), cs);
      expect((await pictures(store)).十五, want).toBe(want);
      nextRound(cs);
    }
  });

  test("以前的版本存的圖片（不知道哪一區）：沒重讀時照用；重讀後照新的規則換掉，沒有就拿掉", async () => {
    const store = new MemoryStore();
    const cs = clockSleep(T0);
    await round(store, fakePtt(siteFor()), cs);
    const v = store.boards.get("Stock").v;
    const [f2, f3, f4] = [file(NOW - 3600, "002"), file(NOW - 7200, "003"), file(NOW - 20 * 3600, "004")];
    for (const f of [f2, f3, f4]) v[f] = [...v[f].slice(0, 4), "https://i.imgur.com/signature.jpg"];
    nextRound(cs);
    await round(store, fakePtt(withPage(doc003(`<span class="f6">: ${linkHtml("https://i.imgur.com/q.jpg")}\n</span>`))), cs);
    expect(await pictures(store)).toMatchObject({ 四十: undefined, 十五: "https://i.imgur.com/q.jpg", 二十小時: "https://i.imgur.com/signature.jpg" });
  });

  test("child 的 log 寫讀了幾次其他網站；每個 news task 一行結果", async () => {
    const store = new MemoryStore();
    const logs = [];
    const out = await round(store, fakePtt(siteFor(links), { web: (u) => (u === news(2) ? new Response("", { status: 403 }) : web(u)) }), clockSleep(T0), { log: (m) => logs.push(m) });
    const line = childLog(tickSummary(out.find((c) => c.kinds.news)), 9);
    expect(line).toContain("1 個 task（news 1）、0 個請求");
    expect(line).toContain("另讀其他網站 2 次");
    const own = logs.filter((m) => m.startsWith("圖片："));
    expect(own).toHaveLength(1);
    expect(own[0]).toContain("有圖 1");
    expect(own[0]).toContain("news2.example.com HTTP 403");
  });

  test("預估的 CPU：滿的一次在一個 child 的預算附近，cron 的第一個 child（1.7）不做它", () => {
    const task = { t: "news", b: "Stock", links: Array.from({ length: NEWS_PER_CHILD + 20 }, (_, i) => ["M.1.A.001", [[news(i), RANK_BODY]]]) };
    expect(predictCost(task, false)).toBeGreaterThan(FIRST_BUDGET_MS);
    expect(predictCost(task, false)).toBeLessThan(BUDGET_MS);
  });
});
