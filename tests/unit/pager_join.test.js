// Joining the pages of PTT's pager into one long page, as a page would that keeps rows
// of its own: `read` is all it has, and there is no article, view or DOM.
// The screens follow pmore: the next page starts at the row the last one ended on
// (S' = E), and the last page is held at the end of the text, so it overlaps more.
import { joinPage, pagerScreen } from "../../src/js/pager_join";
import { rowToText } from "../../src/js/comment_parse";
import { parseStatusRow } from "../../src/js/string_util";

const ROWS = 24;
const CONTENT = ROWS - 1;
const NOTHING = Object.freeze({ rows: [], endLine: null, sig: null });

const cells = (text) =>
  Array.from({ length: 80 }, (_, i) => ({ ch: text[i] || " ", isLeadByte: false }));
const texts = (rows) => rows.map((row) => rowToText(row).trimEnd());

const text = (name, length) =>
  Array.from({ length }, (_, i) => `${name} line ${i + 1}`);

const footer = (start, end, total) =>
  `  瀏覽 第 1/9 頁 (${String(Math.floor((end * 100) / total)).padStart(3)}%)  ` +
  `目前顯示: 第 ${start}~${end} 行  (y)回應(X%)推文(h)說明(←)離開 `;

// The pager's screen when asked for the page starting at line `from`.
function screenAt(lines, from) {
  const start = Math.max(1, Math.min(from, lines.length - CONTENT + 1));
  const end = Math.min(start + CONTENT - 1, lines.length);
  const shown = Array.from({ length: CONTENT }, (_, i) => lines[start - 1 + i] || "");
  return {
    rows: shown.map(cells),
    status: parseStatusRow(footer(start, end, lines.length)),
    complete: true
  };
}

// Reads on from `read` until the pager says 100%.
function readToEnd(lines, read = NOTHING) {
  const branches = [];
  let from = read.endLine || 1;
  for (;;) {
    const screen = screenAt(lines, from);
    read = joinPage(read, screen);
    branches.push(read.branch);
    if (screen.status.pagePercent >= 100) return { read, branches };
    from = read.endLine;
  }
}

describe("joinPage", () => {
  test("the first page starts anew", () => {
    const lines = text("poll", 60);
    expect(joinPage(NOTHING, screenAt(lines, 1), { prevWasPage: false })).toMatchObject({
      branch: "rebuild",
      endLine: 23,
      sig: "1~23",
      offset: 0
    });
    const first = joinPage(NOTHING, screenAt(lines, 1));
    expect(texts(first.rows)).toEqual(lines.slice(0, 23));
  });

  test("the next page starts at the row the last one ended on: that row stays once", () => {
    const lines = text("poll", 100);
    const first = joinPage(NOTHING, screenAt(lines, 1));
    const second = joinPage(first, screenAt(lines, 23));
    expect(second).toMatchObject({ branch: "append", endLine: 45, sig: "23~45", offset: 22 });
    expect(texts(second.rows)).toEqual(lines.slice(0, 45));
  });

  test("the last page overlaps more: only its new rows are added", () => {
    const lines = text("poll", 50);
    const second = joinPage(joinPage(NOTHING, screenAt(lines, 1)), screenAt(lines, 23));
    const last = joinPage(second, screenAt(lines, 45));
    expect(last).toMatchObject({ branch: "append", endLine: 50, sig: "28~50", offset: 27 });
    expect(texts(last.rows)).toEqual(lines);
  });

  test.each([24, 25, 45, 46, 111, 230])("a text of %i lines is read with every line once", (n) => {
    const lines = text("poll", n);
    const { read, branches } = readToEnd(lines);
    expect(texts(read.rows)).toEqual(lines);
    expect(read.endLine).toBe(n);
    expect(branches.slice(1).every((branch) => branch === "append")).toBe(true);
  });

  test("an overlap that does not look the same yet is sized by the line numbers", () => {
    const lines = text("poll", 100);
    const screen = screenAt(lines, 15);
    screen.rows[3] = cells("not settled yet");
    const joined = joinPage(joinPage(NOTHING, screenAt(lines, 1)), screen);
    expect(joined).toMatchObject({ branch: "append", offset: 14 });
    expect(texts(joined.rows)).toEqual(lines.slice(0, 37));
  });

  test("the same page twice adds nothing", () => {
    const lines = text("poll", 100);
    const second = joinPage(joinPage(NOTHING, screenAt(lines, 1)), screenAt(lines, 23));
    const again = joinPage(second, screenAt(lines, 23));
    expect(again).toMatchObject({ branch: "append", endLine: 45, sig: "23~45", offset: 22 });
    expect(texts(again.rows)).toEqual(texts(second.rows));
  });

  test("a gap joins nothing; the page asked for again closes it", () => {
    const lines = text("poll", 100);
    const first = joinPage(NOTHING, screenAt(lines, 1));
    const gap = joinPage(first, screenAt(lines, 45));
    expect(gap).toEqual({
      branch: "gap",
      rows: first.rows,
      endLine: first.endLine,
      sig: first.sig,
      offset: null
    });
    // `:23` drew its prompt over the pager in between.
    const landed = joinPage(gap, screenAt(lines, 23), { prevWasPage: false, healing: true });
    expect(landed.branch).toBe("append");
    expect(texts(landed.rows)).toEqual(lines.slice(0, 45));
  });

  test("a half-drawn screen joins nothing, whatever its footer says", () => {
    const lines = text("poll", 100);
    const first = joinPage(NOTHING, screenAt(lines, 1));
    const half = { ...screenAt(lines, 23), complete: false };
    const skipped = joinPage(first, half);
    expect(skipped).toMatchObject({ branch: "skip", endLine: 23, sig: "1~23", offset: null });
    expect(skipped.rows).toBe(first.rows);
    expect(joinPage(NOTHING, half)).toMatchObject({ branch: "skip", rows: [] });
    // The footer row itself is not there yet.
    expect(joinPage(first, { ...screenAt(lines, 23), status: null }).branch).toBe("skip");
  });

  test("another article starts anew", () => {
    const first = readToEnd(text("poll", 60)).read;
    const other = text("other", 60);
    const joined = joinPage(first, screenAt(other, 1));
    expect(joined).toMatchObject({ branch: "rebuild", endLine: 23, sig: "1~23", offset: 0 });
    expect(texts(joined.rows)).toEqual(other.slice(0, 23));
  });

  test("the same text asked for again starts anew only when the caller says so", () => {
    const lines = text("poll", 23);
    const first = joinPage(NOTHING, screenAt(lines, 1));
    expect(joinPage(first, screenAt(lines, 1)).branch).toBe("append");
    expect(joinPage(first, screenAt(lines, 1), { pendingReset: true }).branch).toBe("rebuild");
  });

  test("the pager going back into what has been read changes nothing", () => {
    const lines = text("poll", 100);
    const { read } = readToEnd(lines);
    const back = joinPage(read, screenAt(lines, 5));
    expect(back).toMatchObject({ branch: "seekBack", endLine: 100, sig: read.sig, offset: null });
    expect(back.rows).toBe(read.rows);
  });

  test("a footer without line numbers joins by content, and the numbers come back", () => {
    const lines = text("poll", 100);
    const first = joinPage(NOTHING, screenAt(lines, 1));
    const unnumbered = {
      ...screenAt(lines, 23),
      status: {
        pageIndex: 2, pageTotal: 5, pagePercent: 45,
        rowIndexStart: null, rowIndexEnd: null, rowsUnknown: true
      }
    };
    const second = joinPage(first, unnumbered);
    expect(second).toMatchObject({ branch: "append", endLine: null, sig: "p2@45%", offset: 22 });
    const third = joinPage(second, screenAt(lines, 45));
    expect(third).toMatchObject({ branch: "append", endLine: 67, offset: 44 });
    expect(texts(third.rows)).toEqual(lines.slice(0, 67));
  });

  test("what was read is left as it is, and the new rows are copies", () => {
    const lines = text("poll", 100);
    const first = joinPage(NOTHING, screenAt(lines, 1));
    const before = first.rows.slice();
    const screen = screenAt(lines, 23);
    const second = joinPage(first, screen);
    expect(first.rows).toEqual(before);
    expect(first.rows).toHaveLength(23);
    second.rows.slice(0, 23).forEach((row, i) => expect(row).toBe(before[i]));
    // PTT draws its next page into the same cells.
    screen.rows[5][0].ch = "X";
    expect(texts(second.rows)).toEqual(lines.slice(0, 45));
  });
});

describe("pagerScreen", () => {
  const buffer = (over) => {
    const lines = [...text("poll", CONTENT).map(cells), cells(footer(1, 23, 100))];
    return {
      rows: ROWS, cols: 80, cur_y: ROWS - 1, cur_x: 79, lines,
      getRowText: (row) => rowToText(lines[row]),
      ...over
    };
  };

  test("the rows without the footer, and what the footer says", () => {
    const screen = pagerScreen(buffer());
    expect(texts(screen.rows)).toEqual(text("poll", CONTENT));
    expect(screen.status).toMatchObject({ rowIndexStart: 1, rowIndexEnd: 23, pagePercent: 23 });
    expect(screen.complete).toBe(true);
  });

  test("complete only once the cursor is parked in the bottom right corner", () => {
    expect(pagerScreen(buffer({ cur_x: 40 })).complete).toBe(false);
    expect(pagerScreen(buffer({ cur_y: 3 })).complete).toBe(false);
  });
});
