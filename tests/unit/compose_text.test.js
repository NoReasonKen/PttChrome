// @unit-env browser
// Local text → PTT editor keys, and the quote (src/js/compose_text.js). The
// quote rules follow upstream pttbbs edit.c#do_quote and #garbage_line; names
// are invented.

import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  toEditorKeys,
  fitsLineLimit,
  isGarbageLine,
  splitArticle,
  buildQuote,
  WRAP_MARGIN,
  replyTitle,
  escToMarks,
  marksToEsc,
} from "../../src/js/compose_text";

beforeAll(() => loadBig5Tables());

describe("toEditorKeys", () => {
  test("lines are joined with Enter", () => {
    const r = toEditorKeys("第一行\nsecond\n");
    expect(r.keys).toBe("第一行\rsecond\r");
    expect(r.lines).toEqual(["第一行", "second", ""]);
    expect(r.dropped).toEqual([]);
  });

  test("CRLF and CR read as one line break", () => {
    expect(toEditorKeys("a\r\nb\rc").lines).toEqual(["a", "b", "c"]);
  });

  test("an empty text is one empty line", () => {
    expect(toEditorKeys("")).toMatchObject({ keys: "", lines: [""] });
  });

  test("a colour code's ESC is typed as Ctrl-U", () => {
    const r = toEditorKeys("\x1b[1;31m紅字\x1b[m");
    expect(r.keys).toBe("\x15[1;31m紅字\x15[m");
    expect(r.lines).toEqual(["\x1b[1;31m紅字\x1b[m"]);
  });

  test("tabs become spaces up to the next multiple of 8 columns", () => {
    expect(toEditorKeys("ab\tc").keys).toBe("ab      c");
    expect(toEditorKeys("中文\tc").keys).toBe("中文    c");
  });

  test("editor commands and undrawable characters are left out and reported", () => {
    const r = toEditorKeys("a\x01b🎉c한d\x7f");
    expect(r.keys).toBe("abcd");
    expect(r.dropped).toEqual(["\x01", "🎉", "한", "\x7f"]);
  });

  test("lines PTT will wrap are reported by index", () => {
    const long = "中".repeat(256); // 512 bytes
    const r = toEditorKeys(["short", long, "x".repeat(WRAP_MARGIN)].join("\n"));
    expect(r.longLines).toEqual([1]);
  });

  test("line limits", () => {
    expect(fitsLineLimit(2048, false)).toBe(true);
    expect(fitsLineLimit(2049, false)).toBe(false);
    expect(fitsLineLimit(2049, true)).toBe(true);
  });
});

describe("isGarbageLine (edit.c#garbage_line)", () => {
  test.each([
    ["", true],
    ["   ", true],
    [": ", true],
    [": : quote of a quote", true],
    ["> > quote of a quote", true],
    [": ※ 引述《someone (Someone)》之銘言：", true],
    [": ==> someone 提到", true],
    [": someone (Someone) 提到:", true],
    [": a quoted line", false],
    ["※ 引述 in the text itself", false],
    ["text", false],
  ])("%j → %s", (line, garbage) => {
    expect(isGarbageLine(line)).toBe(garbage);
  });
});

// Rows as easy reading holds them: pmore's header, its rule, then the file.
const ARTICLE = [
  " 作者  someone (Some One)                                    看板  Test",
  " 標題  [測試] Hello World",
  " 時間  Mon Nov 23 21:00:00 2026",
  "─".repeat(39),
  "first line",
  "",
  ": an older quote",
  ": : older still",
  "last line   ",
  "--",
  "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 192.0.2.1 (臺灣)",
  "推 other: nice                                         11/23 21:05",
];

describe("splitArticle", () => {
  test("pmore's header and rule", () => {
    const { header, body } = splitArticle(ARTICLE);
    expect(header).toEqual({
      byline: "someone (Some One)",
      board: "Test",
      title: "[測試] Hello World",
      time: "Mon Nov 23 21:00:00 2026",
    });
    expect(body[0]).toBe("first line");
  });

  test("an article without a header is all body", () => {
    expect(splitArticle(["just text"])).toEqual({ header: null, body: ["just text"] });
  });
});

describe("buildQuote", () => {
  test("quote: the body up to the signature, without quotes of quotes or empty lines", () => {
    expect(buildQuote(ARTICLE, "quote")).toEqual([
      "※ 引述《someone (Some One)》之銘言：",
      ": first line",
      ": : an older quote",
      ": last line",
    ]);
  });

  test("all: the header as the file stores it, then every row", () => {
    const q = buildQuote(ARTICLE, "all");
    expect(q.slice(0, 6)).toEqual([
      "※ 引述《someone (Some One)》之銘言：",
      ": 作者: someone (Some One) 看板: Test",
      ": 標題: [測試] Hello World",
      ": 時間: Mon Nov 23 21:00:00 2026",
      ":",
      ": first line",
    ]);
    expect(q[q.length - 1]).toBe(": 推 other: nice                                         11/23 21:05");
    expect(q).toContain(": --");
  });

  test("none quotes nothing", () => {
    expect(buildQuote(ARTICLE, "none")).toEqual([]);
  });

  test("without a header the author id names the quote", () => {
    expect(buildQuote(["body"], "quote", "someone")).toEqual([
      "※ 引述《someone》之銘言：",
      ": body",
    ]);
  });
});

describe("replyTitle (bbs.c#do_reply_title, string.c#subject_ex)", () => {
  test.each([
    ["[測試] Hello", "Re: [測試] Hello"],
    ["Re: [測試] Hello", "Re: [測試] Hello"],
    ["Fw: [新聞] News", "Re: [新聞] News"],
    ["RE:Re: x", "Re: x"],
  ])("%j → %j", (title, reply) => {
    expect(replyTitle(title)).toBe(reply);
  });
});

describe("colour marks", () => {
  test("ESC and its mark convert both ways", () => {
    expect(escToMarks("\x1b[1;31mx\x1b[m")).toBe("␛[1;31mx␛[m");
    expect(marksToEsc("␛[m")).toBe("\x1b[m");
  });
});
