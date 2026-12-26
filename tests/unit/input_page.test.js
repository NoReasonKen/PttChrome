import { listScreenPageHolding } from "../../src/js/input_page";
import { EasyReading } from "../../src/js/easy_reading";
import { ARTICLE_MOVIE, ArticleMovie } from "../../src/js/article_movie";
import { BoardNotes } from "../../src/js/board_notes";
import { PollResults } from "../../src/js/poll_results";

// listScreenPageHolding: whether PTT's screen is a page's that lies over a
// list, so that article easy reading must not read it.
const coreWith = (name, Page, phase) => {
  const core = {};
  core[name] = new Page(core);
  core[name].phase = phase;
  return core;
};

describe("listScreenPageHolding", () => {
  const overList = [["boardNotes", BoardNotes], ["pollResults", PollResults]];

  it.each(overList)("%s holds from the asking key until the list is back", (name, Page) => {
    for (const phase of ["asking", "shown", "leaving"])
      expect(listScreenPageHolding(coreWith(name, Page, phase))).toBe(true);
    for (const phase of ["idle", "ended"])
      expect(listScreenPageHolding(coreWith(name, Page, phase))).toBe(false);
  });

  it("an animation is over an article, which stays easy reading's", () => {
    expect(ARTICLE_MOVIE.under.over).toBe("article");
    expect(listScreenPageHolding(coreWith("articleMovie", ArticleMovie, "shown"))).toBe(false);
  });

  it("a registered page that says nothing is taken to lie over a list", () => {
    expect(listScreenPageHolding({ pollResults: { holding: true } })).toBe(true);
  });

  it("no core, no page", () => {
    expect(listScreenPageHolding(null)).toBe(false);
    expect(listScreenPageHolding({})).toBe(false);
  });
});

// Keys typed on such a page reach PTT, pmore's settings included: the settle
// reads that screen, then leaves the page's frames alone.
describe("easy reading under a page over a list", () => {
  const QUICK_PREF = [
    " piaip's more: pmore 2007+ 快速設定 - 色彩(ANSI碼)顯示模式",
    " \\ 色彩顯示方式:         1 預設格式化內容 |2*原始ANSI控制碼 |3 純文字",
    " ◆ 請調整設定 (1-3 可直接選定，\\可切換) 或其它任意鍵結束。     [按任意鍵繼續]",
  ];

  it("still reads pmore's settings screen, and judges nothing else", () => {
    const rows = new Array(24).fill("");
    QUICK_PREF.forEach((text, i) => (rows[21 + i] = text));
    const ctx = {
      _core: { pollResults: { holding: true, over: "list" } },
      _termBuf: { rows: 24, cols: 80, getRowText: (r) => rows[r] },
      _isJumpParkedListNow: () => false,
      _notePmorePrefScreen: EasyReading.prototype._notePmorePrefScreen,
      _enabled: true,
      _functionMode: false,
      _rawMode: null,
    };
    EasyReading.prototype._onScreenSettled.call(ctx);
    expect(ctx._rawMode).not.toBeNull();
  });
});
