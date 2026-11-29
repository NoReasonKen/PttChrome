// @unit-env browser
// Local text → PTT editor keys (src/js/compose_text.js). Names are invented.
// The quote is PTT's own, read from PTT's editor (compose_quote.test.js).

import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  toEditorKeys,
  fitsLineLimit,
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
