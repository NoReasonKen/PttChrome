// @unit-env browser
// Reading PTT's own quote from PTT's editor (src/js/compose_quote.js): the
// keys before the editor, then the reading on upstream editor screens
// (tests/unit/fixtures/ptt_src_screens/compose_quote_*.json) and on made-up
// windows for the edges the scenes do not reach.

import { loadBig5Tables } from "./helpers/load_big5_tables";
import { screenAt } from "./helpers/src_screens";
import { classifyComposeScreen } from "../../src/js/compose_screen";
import { QuoteReader, QUOTE_FAIL, editorView, marginOf, quoteKeys } from "../../src/js/compose_quote";
import quoteLongFx from "./fixtures/ptt_src_screens/compose_quote_long.json";
import quoteWideFx from "./fixtures/ptt_src_screens/compose_quote_wide.json";

beforeAll(() => loadBig5Tables());

const viewAt = (fx, name) => {
  const shown = screenAt(fx, name);
  const status = classifyComposeScreen(shown.rowTexts);
  return { status, curY: shown.facts.curY, view: editorView(shown.buf, status, shown.facts.curY) };
};

// A made-up window of 23 rows: each text one column per character.
const HEIGHT = 23;
function windowOf(texts, line, col = 1, flags = {}) {
  const rows = [];
  for (let r = 0; r < HEIGHT; ++r) {
    const t = (texts[r] ?? "~").padEnd(79, " ").slice(0, 79);
    rows.push([...t].map((text, c) => ({ col: c, width: 1, text })));
  }
  const status = { kind: "editor", line, col, ansi: false, phone: false, raw: false, ...flags };
  return { rows, status, curY: 0 };
}
const status = (line, col) => ({ kind: "editor", line, col, ansi: false, phone: false, raw: false });

test("before the editor: the board, PTT's title and the quote prompt's answer", () => {
  expect(quoteKeys("quote", { kind: "replyDestination", board: true })).toBe("f\r");
  expect(quoteKeys("quote", { kind: "replyDestination", board: false })).toBe(null);
  expect(quoteKeys("quote", { kind: "keepTitle", original: "Re: x" })).toBe("y\r");
  expect(quoteKeys("quote", { kind: "groupReply" })).toBe("r\r");
  expect(quoteKeys("all", { kind: "groupReply" })).toBe("r\r");
  expect(quoteKeys("quote", { kind: "groupReply" }, true)).toBe(null);
  expect(quoteKeys("quote", { kind: "quote" })).toBe("y\r");
  expect(quoteKeys("all", { kind: "quote" })).toBe("a\r");
  // A screen a fetch does not answer, or anything once the prompt is answered.
  expect(quoteKeys("quote", { kind: "category" })).toBe(null);
  expect(quoteKeys("quote", { kind: "keepTitle" }, true)).toBe(null);
});

test("a board that takes no reply here: the quote is fetched through the mail to the author (#324)", () => {
  // do_generalboardreply when the reader may not post: mail (m) or quit.
  expect(quoteKeys("quote", { kind: "replyDestination", board: false, mail: true })).toBe("m\r");
  // BRD_NOREPLY: y takes PTT's offer to mail the author (mail.c#mail_reply).
  expect(quoteKeys("quote", { kind: "noReply" })).toBe("y\r");
  expect(quoteKeys("quote", { kind: "noReply" }, true)).toBe(null);
});

test("the margin follows the cursor column as edit.c#edit_margin does", () => {
  expect([0, 78, 79, 143, 144, 215, 216].map(marginOf)).toEqual([0, 0, 72, 72, 144, 144, 216]);
});

test("pages with Ctrl-A Ctrl-F until a ~ row shows the end", () => {
  const reader = new QuoteReader();
  const first = viewAt(quoteLongFx, "editor");
  const r1 = reader.next(first.view);
  expect(r1.keys).toBe("\x01\x06");
  // The same window does not count; the next one (top line 23) does.
  expect(r1.until(first.status, first.curY)).toBe(false);
  const second = viewAt(quoteLongFx, "page-2");
  expect(r1.until(second.status, second.curY)).toBe(true);
  const r2 = reader.next(second.view);
  expect(r2.keys).toBe("\x01\x06");
  const third = viewAt(quoteLongFx, "page-3");
  expect(r2.until(third.status, third.curY)).toBe(true);
  const r3 = reader.next(third.view);
  // Windows overlap by a line; each line is in the text once.
  expect(r3.text.split("\n").filter((l) => l === ": 第 24 行：引文要一字不差。")).toHaveLength(1);
  expect(r3.text.endsWith(": 第 50 行：引文要一字不差。\n")).toBe(true);
});

test("a row with text in the last column moves the cursor past the edge", () => {
  const reader = new QuoteReader();
  const first = viewAt(quoteWideFx, "editor");
  const r1 = reader.next(first.view);
  // Line 3 (row 2) is the first to reach column 78: Home, two rows down, 79
  // characters right, so the editor shows margin 72.
  expect(r1.keys).toBe("\x01" + "\x1b[B".repeat(2) + "\x1b[C".repeat(79));
  const at72 = viewAt(quoteWideFx, "margin-72");
  expect(at72.status).toMatchObject({ line: 3, col: 80 });
  expect(r1.until(at72.status, at72.curY)).toBe(true);
  const r2 = reader.next(at72.view);
  // Line 7 goes on past margin 72's last column: over the wide character
  // that margin 144 cuts (columns 143-144), to column 145.
  expect(r2.keys).toBe("\x01" + "\x1b[B".repeat(4) + "\x1b[C".repeat(144));
  const at144 = viewAt(quoteWideFx, "margin-144");
  expect(r2.until(at144.status, at144.curY)).toBe(true);
  const r3 = reader.next(at144.view);
  const lines = r3.text.split("\n");
  // The `?` (cut at the right edge) and `<` (cut at the margin) pfterm draws
  // are not in the text: the other margin shows those characters whole.
  expect(lines[3]).toBe(": " + "b".repeat(76) + "中文寬字跨過畫面右緣的一行");
  expect(lines[4]).toBe(": " + "c".repeat(69) + "中文跨過第七十二欄的邊界還要再長一點才會超過八十欄");
  expect(lines[6]).toBe(": " + "f".repeat(141) + "長".repeat(28));
});

test("a ? in the last column may be a wide character: either cursor column counts", () => {
  const reader = new QuoteReader();
  const r = reader.next(windowOf(["x".repeat(78) + "?", ""], 1));
  expect(r.keys).toBe("\x01" + "\x1b[C".repeat(79));
  expect(r.until(status(1, 80), 0)).toBe(true);
  expect(r.until(status(1, 81), 0)).toBe(true);
  expect(r.until(status(1, 82), 0)).toBe(false);
  expect(r.until(status(2, 80), 1)).toBe(false);
});

test("a cursor below the line goes up to it", () => {
  const reader = new QuoteReader();
  const view = windowOf(["short", "y".repeat(79), ""], 3);
  view.curY = 2;
  expect(reader.next(view).keys).toBe("\x01" + "\x1b[A" + "\x1b[C".repeat(79));
});

test("a text that fills the window to its last row pages once more to see the end", () => {
  const reader = new QuoteReader();
  const full = Array.from({ length: HEIGHT }, (_, i) => `: line ${i + 1}`);
  const r1 = reader.next(windowOf(full, 1));
  expect(r1.keys).toBe("\x01\x06");
  // PTT moves the window by 22 lines; line 23 is the new top, then the end.
  const r2 = reader.next(windowOf([": line 23", ""], 23));
  expect(r2.text).toBe(full.join("\n") + "\n");
});

test("a line whose edge column is a space looks ended there (a known limit)", () => {
  const reader = new QuoteReader();
  const r = reader.next(windowOf(["z".repeat(78) + " ", ""], 1));
  expect(r.text).toBe("z".repeat(78) + "\n");
});

test("an editor in ANSI, phone or raw mode is not read", () => {
  for (const flag of ["ansi", "phone", "raw"])
    expect(new QuoteReader().next(windowOf([""], 1, 1, { [flag]: true }))).toEqual({
      fail: QUOTE_FAIL.unreadable,
    });
});
