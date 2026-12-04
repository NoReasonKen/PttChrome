// The digest route (#325, #350): PageRoute.bring to a digest address, over
// recorded gem screens. A digest address names directories and the item by
// title; the numbers it carries are only where to look first.
import { PageRoute } from "../../src/js/page_route";
import { digestAddress, pageAddress, sameAddress } from "../../src/js/page_address";
import { gemListKeyOfRow } from "../../src/js/screen_titles";
import { textCellWidth } from "../../src/js/string_util";
import { recordedPttPort } from "./helpers/recorded_ptt_port";

const RIGHT = "\x1b[C";
const READING_FOOTER = "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~18 行  (←/q)離開 ";
const LIST_TITLE = "【板主:someone】     看板《Test》";

function facts(kind, over = {}, rows = {}) {
  const rowTexts = new Array(24).fill("");
  for (const [r, text] of Object.entries(rows)) rowTexts[r] = text;
  return { kind, boardName: null, cursorRowNum: null, rows: 24, rowTexts, curX: 0, curY: 0, ...over };
}

const pad = (text, cells) => text + " ".repeat(Math.max(0, cells - textCellWidth(text)));
// gem.c#announce_renderer's row: cursor, number, title column, 編選, date.
const gemRow = (num, title, dir, cursor) =>
  (cursor ? ">" : " ") + String(num).padStart(6) + ".  " + pad((dir ? "◆ " : "◇ ") + title, 46) + pad("someone", 13) + "[09/01/26]";

// A gem directory titled `title` (null: 你有新信件 hides it) with `items`
// ([title, dir]) numbered from 1, PTT's cursor on `cursor`.
function gemDir(title, items, cursor = 1) {
  const row0 = "【精華文章】    " + (title == null ? "你有新信件" : title) + "    看板《Test》";
  const rows = { 0: row0, 1: "[←]離開 [→]閱讀", 2: " 編號    標  題" };
  items.forEach(([t, dir], i) => { rows[3 + i] = gemRow(i + 1, t, dir, i + 1 === cursor); });
  rows[23] = " 精華文章 ";
  return facts("clean-list", { boardName: gemListKeyOfRow(row0), cursorRowNum: cursor, curY: 2 + cursor, curX: 0 }, rows);
}

const mainMenu = () => facts("menu", {}, { 0: "【主功能表】" });
const boardList = () =>
  facts("clean-list", { boardName: "Test", curY: 20, cursorRowNum: 200 },
    { 0: LIST_TITLE, 20: "   200 + 1/01 someone    □ the newest", 23: " 文章選讀  (y)回應 " });
const itemOpened = () => facts("article", {}, { 1: " 標題 an item", 23: READING_FOOTER });

const ROOT = [["Alpha", true], ["Beta", true], ["readme", false]];
const BETA = [["first", false], ["second", false]];

function bring(port, address) {
  const route = new PageRoute(port);
  const results = [];
  const started = route.bring(address, r => results.push(r));
  return { results, started };
}

describe("a digest address", () => {
  it("names the board, the directories' titles and the item's, with numbers only as hints", () => {
    const address = digestAddress("Test", ["Beta"], "second", { path: [2], item: 2 });
    expect(address).toEqual({ kind: "digest", board: "Test", path: ["Beta"], item: "second", hints: { path: [2], item: 2 } });
    expect(sameAddress(address, digestAddress("test", ["Beta"], "second", { path: [5], item: 9 }))).toBe(true);
    expect(sameAddress(address, digestAddress("Test", ["Beta"], "first"))).toBe(false);
    expect(sameAddress(address, digestAddress("Test", ["Beta"]))).toBe(false);
    expect(digestAddress("Test", ["Beta"], null, { path: ["x"] }).hints).toEqual({ path: [null], item: null });
  });

  it("needs a board and a title at every level", () => {
    expect(digestAddress("bad board!", [])).toBeNull();
    expect(digestAddress("Test", [""])).toBeNull();
    expect(digestAddress("Test", ["Beta"], " ")).toBeNull();
    expect(digestAddress("Test", [])).toMatchObject({ path: [], item: null });
  });

  it("is a gem page's address, from what the stack recorded as it was stacked", () => {
    const gem = { board: "Test", path: ["Beta"], item: "second", hints: { path: [2], item: 2 } };
    expect(pageAddress({ kind: "articleList", board: "【精華文章】Test", gem })).toEqual(digestAddress("Test", ["Beta"], null, { path: [2] }));
    expect(pageAddress({ kind: "article", board: "Test", id: "x", gem })).toEqual(digestAddress("Test", ["Beta"], "second", { path: [2], item: 2 }));
    expect(pageAddress({ kind: "article", board: "Test", id: "x", gem: { ...gem, item: null } })).toBeNull();
  });
});

describe("PageRoute.bring: a digest address", () => {
  it("goes by Tab, then each row's number checked by its title, → and ⏎", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir("◆ [文摘]", ROOT),
        "2\r": [gemDir("◆ [文摘]", ROOT, 2), gemDir("◆ Beta", BETA, 2)],
        [RIGHT]: gemDir("◆ Beta", BETA),
        "\r": itemOpened()
      }
    });
    const opening = [];
    port.openingDigestItem = key => opening.push(key);
    const address = digestAddress("Test", ["Beta"], "second", { path: [2], item: 2 });
    const { results, started } = bring(port, address);
    expect(started).toBe(true);
    expect(port.sent).toEqual(["sTest\r", "\t", "2\r", RIGHT, "2\r", "\r"]);
    expect(opening).toEqual([gemListKeyOfRow("【精華文章】    ◆ Beta    看板《Test》")]);
    expect(results).toEqual([{ arrived: true, address, landing: null }]);
  });

  it("arrives at the digest itself after Tab", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": boardList(), "\t": gemDir("◆ [文摘]", ROOT) } });
    const { results } = bring(port, digestAddress("Test", []));
    expect(port.sent).toEqual(["sTest\r", "\t"]);
    expect(results[0].arrived).toBe(true);
  });

  it("finds a directory by its title when one above it was removed, and the item when it moved", () => {
    // Alpha is gone: Beta is now row 1, and the item `second` is row 1 of Beta.
    const root = [["Beta", true], ["readme", false]];
    const beta = [["second", false]];
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir("◆ [文摘]", root),
        // No row 2 in Beta any more: PTT's cursor stays on row 1.
        "2\r": [gemDir("◆ [文摘]", root, 2), gemDir("◆ Beta", beta, 1)],
        "1\r": [gemDir("◆ [文摘]", root, 1), gemDir("◆ Beta", beta, 1)],
        [RIGHT]: gemDir("◆ Beta", beta),
        "\r": itemOpened()
      }
    });
    const { results } = bring(port, digestAddress("Test", ["Beta"], "second", { path: [2], item: 2 }));
    // Row 2 of the root is `readme` now: its title is checked, Beta found on row 1.
    expect(port.sent).toEqual(["sTest\r", "\t", "2\r", "1\r", RIGHT, "2\r", "1\r", "\r"]);
    expect(results[0].arrived).toBe(true);
  });

  it("is gone when no row has the title, and opens nothing", () => {
    const root = [["Alpha", true], ["readme", false]];
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "\t": gemDir("◆ [文摘]", root), "2\r": gemDir("◆ [文摘]", root, 2) }
    });
    const { results } = bring(port, digestAddress("Test", ["Beta"], "second", { path: [2], item: 2 }));
    expect(port.sent).toEqual(["sTest\r", "\t", "2\r"]);
    expect(results).toEqual([{ arrived: false, reason: "gone", stoppedAt: "digest-pick" }]);
  });

  it("is ambiguous when two items have the title, and opens nothing", () => {
    const beta = [["second", false], ["first", false], ["second", false]];
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir("◆ [文摘]", ROOT),
        "2\r": [gemDir("◆ [文摘]", ROOT, 2), gemDir("◆ Beta", beta, 2)],
        [RIGHT]: gemDir("◆ Beta", beta)
      }
    });
    const { results } = bring(port, digestAddress("Test", ["Beta"], "second", { path: [2], item: 2 }));
    expect(port.sent).toEqual(["sTest\r", "\t", "2\r", RIGHT, "2\r"]);
    expect(results).toEqual([{ arrived: false, reason: "ambiguous", stoppedAt: "digest-pick" }]);
  });

  it("does not take a directory a title row names otherwise for the one opened", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir("◆ [文摘]", ROOT),
        "2\r": gemDir("◆ [文摘]", ROOT, 2),
        [RIGHT]: gemDir("◆ Alpha", BETA)
      }
    });
    const { results } = bring(port, digestAddress("Test", ["Beta"], null, { path: [2] }));
    expect(results).toEqual([{ arrived: false, reason: "unexpected", stoppedAt: "digest-dir" }]);
  });

  it("does not take the directory left for the one opened while 你有新信件 hides the title", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir(null, ROOT),
        "2\r": gemDir(null, ROOT, 2),
        // → went nowhere: the same rows again.
        [RIGHT]: gemDir(null, ROOT, 2)
      }
    });
    const { results } = bring(port, digestAddress("Test", ["Beta"], null, { path: [2] }));
    expect(results).toEqual([{ arrived: false, reason: "unexpected", stoppedAt: "digest-dir" }]);
  });

  it("accepts the directory opened under 你有新信件 when its rows came up", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir(null, ROOT),
        "2\r": gemDir(null, ROOT, 2),
        [RIGHT]: gemDir(null, BETA)
      }
    });
    const { results } = bring(port, digestAddress("Test", ["Beta"], null, { path: [2] }));
    expect(results[0].arrived).toBe(true);
  });

  it("reads titles by screen cells, wide characters included", () => {
    const root = [["精華 一", true], ["精華 二", true]];
    const two = [["項目", false]];
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir("◆ [文摘]", root),
        "1\r": [gemDir("◆ [文摘]", root, 1), gemDir("◆ 精華 二", two, 1)],
        "2\r": gemDir("◆ [文摘]", root, 2),
        [RIGHT]: gemDir("◆ 精華 二", two),
        "\r": itemOpened()
      }
    });
    const { results } = bring(port, digestAddress("Test", ["精華 二"], "項目", { path: [1], item: 1 }));
    expect(port.sent).toEqual(["sTest\r", "\t", "1\r", "2\r", RIGHT, "1\r", "\r"]);
    expect(results[0].arrived).toBe(true);
  });

  it("sends every step after Tab at the head of the queue", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir("◆ [文摘]", ROOT),
        "2\r": [gemDir("◆ [文摘]", ROOT, 2), gemDir("◆ Beta", BETA, 2)],
        [RIGHT]: gemDir("◆ Beta", BETA),
        "\r": itemOpened()
      }
    });
    bring(port, digestAddress("Test", ["Beta"], "second", { path: [2], item: 2 }));
    expect(port.steps.map(step => [step.keys, !!step.next])).toEqual([
      ["sTest\r", false], ["\t", false], ["2\r", true], [RIGHT, true], ["2\r", true], ["\r", true]
    ]);
  });

  it("ends 'timeout' at the step PTT did not answer", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "\t": gemDir("◆ [文摘]", ROOT), "2\r": "timeout" }
    });
    const { results } = bring(port, digestAddress("Test", ["Beta"], null, { path: [2] }));
    expect(results).toEqual([{ arrived: false, reason: "timeout", stoppedAt: "digest-pick" }]);
  });

  // The digest steps in flight while the route is ended from outside: a
  // disconnect, or a newer bring().
  const midRoute = () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      manual: true,
      answers: { "sTest\r": boardList(), "\t": gemDir("◆ [文摘]", ROOT) }
    });
    const route = new PageRoute(port);
    const results = [];
    route.bring(digestAddress("Test", ["Beta"], null, { path: [2] }), r => results.push(r));
    port.reply();
    port.reply();
    expect(port.sent).toEqual(["sTest\r", "\t", "2\r"]);
    return { port, route, results };
  };

  it("ends 'disconnected' when the connection goes mid-route", () => {
    const { port, results } = midRoute();
    port.disconnect();
    expect(results).toEqual([{ arrived: false, reason: "disconnected", stoppedAt: "digest-pick" }]);
  });

  it("ends 'superseded' when another bring takes over mid-route", () => {
    const { route, results } = midRoute();
    route.bring(digestAddress("Test", []), () => {});
    expect(results).toEqual([{ arrived: false, reason: "superseded", stoppedAt: "digest-pick" }]);
  });

  it("ends at digest-open when ⏎ does not open the item, and takes back the item it was about to open", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: {
        "sTest\r": boardList(),
        "\t": gemDir("◆ [文摘]", ROOT),
        "3\r": gemDir("◆ [文摘]", ROOT, 3),
        "\r": gemDir("◆ [文摘]", ROOT, 3)
      }
    });
    const opening = [];
    port.openingDigestItem = key => opening.push(key);
    const { results } = bring(port, digestAddress("Test", [], "readme", { path: [], item: 3 }));
    expect(port.sent).toEqual(["sTest\r", "\t", "3\r", "\r"]);
    expect(results).toEqual([{ arrived: false, reason: "unexpected", stoppedAt: "digest-open" }]);
    expect(opening).toEqual([gemListKeyOfRow("【精華文章】    ◆ [文摘]    看板《Test》"), null]);
  });

  // gem.c's pager is no board's: s<board> is never sent into it, even when
  // its footer reads like a board article's.
  it("backs out of a digest item before going to the board, whatever its footer says", () => {
    const pager = facts("article", { pageState: 3 }, { 1: " 標題 an item", 23: " 瀏覽 第 1/1 頁 (100%) (y)回應(X%)推文(h)說明(←)離開 " });
    const from = gemItem => {
      const port = recordedPttPort({ screen: pager, manual: true });
      port.gemItemShown = () => gemItem;
      new PageRoute(port).bring(digestAddress("Test", []), () => {});
      return port.sent[0];
    };
    expect(from(false)).toBe("sTest\r");
    expect(from(true)).not.toBe("sTest\r");
  });

  it("refuses a digest address with a missing title", () => {
    const port = recordedPttPort({ screen: mainMenu() });
    expect(new PageRoute(port).bring({ kind: "digest", board: "Test", path: [""], item: null }, () => {})).toBe(false);
  });
});
