// @unit-env browser
// A board's digest as a directory of its gem area (#325), as pttbbs paints it
// since c0ce95bf (bbs.c#enter_digest → gem.c#a_menu), fed through the app's
// own TermBuf/AnsiParser. Titles, IDs and dates are invented; the layout
// follows gem.c: the reversed title row 【精華文章】 with the menu's title and
// 看板《board》, the command bar on row 1, the reversed column header
// (announce_coldefs) on row 2, item rows (`%6d%c%c`, ◇ a file, ◆ a
// directory, 編選 and `[mm/dd/yy]`) and the footer caption 精華列表.
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { u2b } from "../../src/js/string_util";
import {
  GEM_LIST_KEY_PREFIX,
  boardNameFromKey,
  gemBoardOfKey,
  gemListKeyOfRow,
  isGemListKey,
  sameBoard,
} from "../../src/js/screen_titles";
import { footerCaption, isGemListFooter } from "../../src/js/screen_captions";
import { ListSession } from "../../src/js/list_session";
import { PostInfo } from "../../src/js/post_info";
import { UserQuery } from "../../src/js/user_query";
import { gemItemContext, parseGemListRow } from "../../src/js/gem_list";
import { parseListArticleNum } from "../../src/js/comment_parse";
import { appBarFromFacts } from "../../src/js/mobile_app_bar";
import { toolbarSlots, toolbarContextFromFacts, EMPTY_TOOLBAR_CONTEXT } from "../../src/js/mobile_toolbar";
import { availableSearchKinds, digestKindOf } from "../../src/js/article_search";
import { OWNER_ARTICLE_LIST } from "../../src/js/list_render_owner";
import { i18n, setupI18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

setupI18n();

const COLS = 80;
const width = (s) => {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  return w;
};
const pad = (s, n) => s + " ".repeat(Math.max(0, n - width(s)));
const at = (row, col = 0) => "\x1b[" + (row + 1) + ";" + (col + 1) + "H";

function itemRow(item, index, cursor) {
  return (cursor ? ">" : " ") + String(index + 1).padStart(6) + ".  " +
    pad((item.dir ? "◆ " : "◇ ") + item.title, 46) + pad(item.owner, 13) + "[09/01/26]";
}

function gemFrame({ rows = 24, title = "◆ [文摘]", items = [], cursor = 0, caption = "精華列表", mail = false }) {
  let s = "\x1b[H\x1b[2J";
  s += "\x1b[1;37;44m" + pad("【精華文章】" + (mail ? "    你有新信件    " : "  " + title + "  ") + "看板《SomeBoard》", COLS) + "\x1b[m";
  s += at(1) + "[→]讀取資料 [/]搜尋 [i]目錄索引";
  s += at(2) + "\x1b[30;47m" + pad("  編號   標  題                                         編  選       日  期    ", COLS) + "\x1b[m";
  items.forEach((item, i) => { s += at(3 + i) + itemRow(item, i, i === cursor); });
  if (!items.length) s += at(3) + "  《精華區》尚在吸取天地間的日月精華中... :)";
  s += at(rows - 1) + "\x1b[34;46m " + caption + " \x1b[30;47m (→)讀取資料 (/)搜尋 (←)離開 (h)說明 \x1b[m";
  s += at(items.length ? 3 + cursor : rows - 1, items.length ? 0 : 79);
  return s;
}

const ITEMS = [
  { title: "[閒聊] 第一篇", owner: "someone" },
  { title: "[心得] 第二篇", owner: "another" },
  { title: "收藏", owner: "editor", dir: true },
];

describe("a board's digest in its gem area (#325)", () => {
  beforeAll(() => loadBig5Tables());
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function paint(screen, rows = 24) {
    const buf = new TermBuf(COLS, rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, charset: "big5", blinkOn: false });
    buf.useMouseBrowsing = false;
    new AnsiParser(buf).feed(u2b(screen));
    vi.advanceTimersByTime(300);
    return buf;
  }
  const factsOf = (buf) =>
    ListSession.prototype._collectFacts.call({ _termBuf: buf, _messageRows: () => ({}), _footerText: null }, null);
  const rowTexts = (buf) => Array.from({ length: buf.rows }, (_, r) => buf.getRowText(r, 0, buf.cols));

  test("a gem row's number reads past its `%6d%c%c` marks", () => {
    expect(parseListArticleNum(">     1.  ◇ [閒聊] 第一篇")).toBe(1);
    expect(parseListArticleNum("     12)  ◇ hidden")).toBe(12);
    expect(parseListArticleNum("      3Xc ◆ moderators")).toBe(3);
    expect(parseListArticleNum("   4567 + 9/01 someone      □ [閒聊] post")).toBe(4567);
  });

  test.each([24, 45])("the digest at 80x%i is a clean list under its own key, never a board", (rows) => {
    const buf = paint(gemFrame({ rows, items: ITEMS, cursor: 1 }), rows);
    expect(buf.pageState).toBe(2);
    const facts = factsOf(buf);
    expect(facts.kind).toBe("clean-list");
    expect(facts.boardName).toBe(GEM_LIST_KEY_PREFIX + "SomeBoard ◆ [文摘]");
    expect(isGemListKey(facts.boardName)).toBe(true);
    expect(boardNameFromKey(facts.boardName)).toBe(null);
    expect(gemBoardOfKey(facts.boardName)).toBe("SomeBoard");
    expect(facts.cursorRowNum).toBe(2);
  });

  test("every directory is a list of its own; new mail hides the title", () => {
    expect(factsOf(paint(gemFrame({ title: "◆ 收藏", items: ITEMS }))).boardName).toBe(GEM_LIST_KEY_PREFIX + "SomeBoard ◆ 收藏");
    const mail = factsOf(paint(gemFrame({ items: ITEMS, mail: true })));
    expect(mail.boardName).toBe(GEM_LIST_KEY_PREFIX + "SomeBoard");
    expect(gemBoardOfKey(mail.boardName)).toBe("SomeBoard");
  });

  test("a key under 你有新信件 is the same list as any directory of its board", () => {
    const digest = GEM_LIST_KEY_PREFIX + "SomeBoard ◆ [文摘]";
    const hidden = GEM_LIST_KEY_PREFIX + "someboard";
    expect(sameBoard(hidden, digest)).toBe(true);
    expect(sameBoard(digest, hidden)).toBe(true);
    expect(sameBoard(digest, GEM_LIST_KEY_PREFIX + "SomeBoard ◆ 收藏")).toBe(false);
    expect(sameBoard(hidden, GEM_LIST_KEY_PREFIX + "Other ◆ [文摘]")).toBe(false);
    expect(sameBoard(hidden, "SomeBoard")).toBe(false);
  });

  test("an empty directory is an empty clean list", () => {
    const facts = factsOf(paint(gemFrame({ items: [] })));
    expect(facts.kind).toBe("clean-list");
    expect(facts.emptyList).toBe(true);
  });

  test("the moderator's and the marking captions are gem footers too", () => {
    for (const caption of ["精華管理", "標記項目"]) {
      const buf = paint(gemFrame({ items: ITEMS, caption }));
      expect(isGemListFooter(rowTexts(buf)[23])).toBe(true);
      expect(factsOf(buf).kind).toBe("clean-list");
    }
    expect(footerCaption(" 精華列表 (→)讀取資料")).toBe("精華列表");
  });

  test("the gem area's search prompt over the list is not the list", () => {
    const buf = paint(gemFrame({ items: ITEMS }) + at(22) + " [搜尋]關鍵字:" + at(22, 15));
    expect(factsOf(buf).kind).not.toBe("clean-list");
    expect(gemListKeyOfRow("【主功能表】  批踢踢實業坊  看板《SomeBoard》")).toBe(null);
  });

  test("an item row reads its number, kind, title without ◇/◆, 編選 and date", () => {
    const buf = paint(gemFrame({ items: ITEMS, cursor: 0 }));
    expect(parseGemListRow(buf.lines[3])).toEqual({
      num: 1, dir: false, title: "[閒聊] 第一篇", owner: "someone", date: "[09/01/26]",
    });
    expect(parseGemListRow(buf.lines[5])).toMatchObject({ num: 3, dir: true, title: "收藏", owner: "editor" });
    expect(parseGemListRow(buf.lines[2])).toBe(null);
  });

  test("the App Bar says the digest's name with the board, a directory's title in it, and keeps it under 你有新信件", () => {
    const facts = (screen) => ({ ...factsOf(paint(screen)), listOwner: OWNER_ARTICLE_LIST });
    const digest = appBarFromFacts(facts(gemFrame({ items: ITEMS })), { pageState: 2 });
    expect(digest).toMatchObject({ kind: "gem", title: i18n("mobileToolbar_digest"), subtitle: "SomeBoard" });
    expect(appBarFromFacts(facts(gemFrame({ title: "◆ 收藏", items: ITEMS })), { pageState: 2 }))
      .toMatchObject({ kind: "gem", title: "收藏", subtitle: "SomeBoard" });
    expect(appBarFromFacts(facts(gemFrame({ items: ITEMS, mail: true })), { pageState: 2, prev: digest })).toBe(digest);
  });

  test("under 你有新信件 the App Bar names the directory the stack knows is shown, whatever came before", () => {
    const facts = { ...factsOf(paint(gemFrame({ items: ITEMS, mail: true }))), listOwner: OWNER_ARTICLE_LIST };
    const mailbox = { kind: "list", title: "郵件選單", subtitle: "", time: "", byline: "" };
    expect(appBarFromFacts(facts, { pageState: 2, prev: mailbox, gemTitle: "收藏" }))
      .toMatchObject({ kind: "gem", title: "收藏", subtitle: "SomeBoard" });
    expect(appBarFromFacts(facts, { pageState: 2, prev: mailbox, gemTitle: "[文摘]" }))
      .toMatchObject({ kind: "gem", title: i18n("mobileToolbar_digest"), subtitle: "SomeBoard" });
    expect(appBarFromFacts(facts, { pageState: 2, prev: mailbox }))
      .toMatchObject({ kind: "gem", title: i18n("mobileToolbar_digest"), subtitle: "SomeBoard" });
  });

  test("the toolbar keeps six slots: a gem directory greys post and offers its title search only", () => {
    const facts = { ...factsOf(paint(gemFrame({ items: ITEMS }))), listOwner: OWNER_ARTICLE_LIST, inputField: false };
    expect(availableSearchKinds(facts)).toEqual(["title"]);
    expect(digestKindOf(facts)).toBe(null);
    const ctx = toolbarContextFromFacts(facts, 2, {});
    expect(ctx.gemList).toBe(true);
    expect(ctx.post).toBe(false);
    expect(toolbarSlots(ctx)).toEqual(["search", "post", "refresh", "end", "keys", "more"]);
  });

  test("a gem item read keeps push and reply in place, greyed, with share and the thread grid", () => {
    expect(toolbarSlots({ ...EMPTY_TOOLBAR_CONTEXT, gemArticle: true })).toEqual(["push", "reply", "refresh", "end", "keys", "more"]);
    const rows = Array.from({ length: 24 }, () => "");
    rows[23] = "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~23 行  (h)說明 (←/q)離開 ";
    const ctx = toolbarContextFromFacts({ rowTexts: rows, rows: 24, inputField: false }, 3, { gemArticle: true });
    expect(ctx).toMatchObject({ gemArticle: true, push: false, reply: false, share: true, threadNav: true, switchBoard: false });
  });
});

// Actions that need the board's article list (#325): gem.c's tables bind no
// `Q` or Ctrl-Q, and a digest item is read in gem.c's pager, not over an
// article list. Off on a gem directory and on a digest item; the More sheet
// keeps 文章資訊 greyed on the item (mobile_toolbar.test.jsx).
describe("article-list actions in the digest (#325)", () => {
  function fakeCore(gem, state) {
    const listSession = {
      state, isGemList: () => gem, isMailList: () => false, isUserList: () => false,
      selectedPostInfoTarget: () => ({}), selectedAuthorTarget: () => ({})
    };
    return {
      listSession, connectState: 1, aidNavigation: { active: false },
      articleHold: { running: false, held: false },
      view: { useEasyReadingMode: true },
      buf: { startedEasyReading: true, pageState: state === "active" ? 2 : 3, easyReadingFunctionMode: false, listRenderMode: "buffer" }
    };
  }

  test("文章資訊 over an item and on a row, 查詢作者 on a row: an article list's, not the digest's", () => {
    expect(new PostInfo(fakeCore(false, "suspended")).articleAvailable()).toBe(true);
    expect(new PostInfo(fakeCore(true, "suspended")).articleAvailable()).toBe(false);
    expect(new PostInfo(fakeCore(false, "active")).listAvailable()).toBe(true);
    expect(new PostInfo(fakeCore(true, "active")).listAvailable()).toBe(false);
    expect(new UserQuery(fakeCore(false, "active")).authorAvailable()).toBe(true);
    expect(new UserQuery(fakeCore(true, "active")).authorAvailable()).toBe(false);
  });

});

// A gem item whose file starts with no PTT header is known by the row it was
// opened from (term_view.adoptListRowContext): its title, on the gem area's
// board. 編選 is who put it there, no author of the file's.
test("an item's row is its identity; a directory's is none", () => {
  const item = { num: 3, dir: false, title: "[Talk] Echo topic", owner: "carol", date: "[09/01/26]" };
  expect(gemItemContext(item, "Test")).toEqual({ author: null, board: "Test", title: "[Talk] Echo topic", byline: null, time: null });
  expect(gemItemContext({ ...item, dir: true }, "Test")).toBeNull();
  expect(gemItemContext(null, "Test")).toBeNull();
});
