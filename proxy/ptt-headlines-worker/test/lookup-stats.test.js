import { describe, test, expect } from "vitest";
import { lookupStats, report } from "../scripts/lookup-stats.mjs";

const [BODY, COMMENT, QUOTE] = [1, 2, 3];
const [FOUND, NONE, FAILED] = [1, 0, -1];
const R = 1_800_000_000;
const PIC = "https://cdn.example.com/a.jpg";
// 一頁的紀錄（core.js lookupsOf 的 l）。cost：[ms, KB, 最後的 host]；沒有 ⇒ 沿用別篇的結果。
const page = (file, url, area, state, why, attempt = 1, cost = [100, 10]) => [file, url, area, state, why, attempt, ...(cost ?? [])];
const row = (round, board, l, { ms = 1000, runs = 1, left = 0 } = {}) => ({ round, board, p: { ms, runs, left, l } });

describe("開其他網頁的統計", () => {
  test("開到第幾頁才有圖：依區分開；重試不算新的一頁；跨輪的接著算；都沒有圖的另外算", () => {
    const s = lookupStats([
      // a：第 1 頁就有（內文）。b：內文沒有、推文第 2 頁才有 ⇒ 第 3 頁。
      row(R, "Stock", [page("a", "https://x.example/1", BODY, FOUND, PIC), page("b", "https://x.example/2", BODY, NONE, "none"), page("b", "https://y.example/1", COMMENT, FAILED, "timeout")]),
      row(R + 1800, "Stock", [page("b", "https://z.example/1", COMMENT, FOUND, PIC), page("c", "https://x.example/3", QUOTE, NONE, "none")]),
      // b 的內文之後重試成功也不改「第一次有圖」是第 3 頁。
      row(R + 3600, "Stock", [page("c", "https://y.example/2", QUOTE, FAILED, "HTTP 503"), page("c", "https://y.example/2", QUOTE, FAILED, "HTTP 503", 2)]),
    ]);
    expect(s.articles).toEqual({ total: 3, found: 2, never: 1 });
    expect(s.foundAt).toEqual({ all: { 1: 1, 3: 1 }, [BODY]: { 1: 1 }, [COMMENT]: { 3: 1 }, [QUOTE]: {} });
    // 開了沒有圖的頁（含重試）：有圖的文章在找到之前 2 頁，沒找到的文章 3 頁
    expect(s.wasted).toEqual({ beforeFound: 2, neverFound: 3 });
    expect(s.areas).toEqual({ [BODY]: { pages: 2, found: 1 }, [COMMENT]: { pages: 2, found: 1 }, [QUOTE]: { pages: 3, found: 0 } });
  });

  test("一篇最多開 N 頁會少掉幾篇的圖、省下幾頁", () => {
    const many = Array.from({ length: 5 }, (_, i) => page("deep", `https://s${i}.example/`, COMMENT, i === 4 ? FOUND : NONE, i === 4 ? PIC : "none"));
    const s = lookupStats([row(R, "Stock", [page("a", "https://x.example/1", BODY, FOUND, PIC), page("b", "https://x.example/2", BODY, NONE, "none"), page("b", "https://x.example/3", BODY, FOUND, PIC), ...many])]);
    expect(s.caps).toEqual([
      { n: 1, lost: 2, saved: 5 },
      { n: 2, lost: 1, saved: 3 },
      { n: 3, lost: 1, saved: 2 },
      { n: 4, lost: 1, saved: 1 },
      { n: 5, lost: 0, saved: 0 },
    ]);
  });

  test("每個網站：問的 host → 最後的 host，有圖、沒有圖、失敗的次數和原因，時間和大小的中位數；沿用別篇結果的不算", () => {
    const s = lookupStats([
      row(R, "Stock", [
        page("a", "https://news.example/1", BODY, FOUND, PIC, 1, [100, 10]),
        page("b", "https://news.example/2", BODY, NONE, "none", 1, [300, 50]),
        page("c", "https://news.example/3", BODY, NONE, "too large", 1, [900, 256]),
        page("d", "https://news.example/4", BODY, FAILED, "HTTP 403", 1, [200, 0]),
        page("e", "https://news.example/5", BODY, FAILED, "timeout", 1, [3000, 0]),
        page("f", "https://short.example/x", BODY, FOUND, PIC, 1, [500, 20, "news.example"]),
        page("g", "https://news.example/1", BODY, FOUND, PIC, 1, null),
      ]),
    ]);
    expect(s.sites).toEqual([
      { site: "news.example", lookups: 5, found: 1, none: 2, failed: 2, why: { none: 1, "too large": 1, "HTTP 403": 1, timeout: 1 }, ms: 300, kb: 10 },
      { site: "short.example → news.example", lookups: 1, found: 1, none: 0, failed: 0, why: {}, ms: 500, kb: 20 },
    ]);
  });

  test("重試：第幾次試、成功幾次", () => {
    const s = lookupStats([
      row(R, "A", [page("a", "https://x.example/1", BODY, FAILED, "timeout"), page("b", "https://x.example/2", BODY, FAILED, "timeout")]),
      row(R + 1800, "A", [page("a", "https://x.example/1", BODY, FOUND, PIC, 2), page("b", "https://x.example/2", BODY, FAILED, "timeout", 2)]),
      row(R + 3600, "A", [page("b", "https://x.example/2", BODY, NONE, "none", 3)]),
    ]);
    expect(s.attempts).toEqual({ 1: { lookups: 2, answered: 0, found: 0 }, 2: { lookups: 2, answered: 1, found: 1 }, 3: { lookups: 1, answered: 1, found: 0 } });
  });

  test("每輪的成本：開了幾頁、幾個 child、每板晚了多久、還有幾篇沒開完；沒有開的輪次也算一輪", () => {
    const s = lookupStats([
      row(R, "A", [page("a", "https://x.example/1", BODY, FOUND, PIC), page("b", "https://x.example/1", BODY, FOUND, PIC, 1, null)], { ms: 2000, runs: 2, left: 3 }),
      row(R, "B", [page("c", "https://x.example/2", BODY, NONE, "none")], { ms: 4000 }),
      { round: R, board: "C", p: null },
      { round: R + 1800, board: "A", p: null },
    ]);
    expect(s.rounds).toEqual([
      { round: R, boards: 2, pages: 2, reused: 1, runs: 3, ms: 6000, left: 3 },
      { round: R + 1800, boards: 0, pages: 0, reused: 0, runs: 0, ms: 0, left: 0 },
    ]);
    expect(s.delay).toEqual({ boards: 2, median: 3000, p90: 4000, max: 4000 });
  });

  test("印出來的有四段；沒有資料也印得出來", () => {
    const text = report(lookupStats([row(R, "A", [page("a", "https://x.example/1", BODY, FOUND, PIC)])]));
    for (const t of ["1. ", "2. ", "3. ", "4. ", "x.example"]) expect(text).toContain(t);
    expect(report(lookupStats([]))).toContain("0 輪");
  });
});
