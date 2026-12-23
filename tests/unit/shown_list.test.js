// Which row of the list the reader saw the article shown was opened from
// (src/js/shown_list.js): the row PTT confirmed and Enter went out for belongs
// to the first article shown after it, and to no other. And the row that
// makes read in the list kept underneath (navigation_stack.js,
// stack_list_page.js), which is that same row or none.
import { ShownList, shownListEntries, rowToOpen } from "../../src/js/shown_list";
import { NavigationStack } from "../../src/js/navigation_stack";
import { KeptListPage } from "../../src/js/stack_list_page";
import { PAGE } from "../../src/js/page_stack";
import { rowToText } from "../../src/js/comment_parse";
import { listRowUnread, listEntryOf } from "../../src/js/split_reader";
import { rowIdentity } from "../../src/js/row_identity";
import { heldPage, rowOf } from "./helpers/shown_list_fake";

const listRow = (num, author, title, { date = "11/20", cursor = false } = {}) =>
  (cursor ? ">" : " ") + `${String(num).padStart(6)} + ${date.padStart(6)} ${author.padEnd(13)}${title.startsWith("Re: ") ? "R: " + title.slice(4) : "□ " + title}`;
const pageOf = (texts, o = {}) => heldPage(texts.map(t => [listEntryOf(t).num, t]), o);
const fakeCore = () => ({ buf: { addEventListener() {} } });
const article = (author, title, time = null) => ({ author, title, time });

describe("ShownList: the row the article shown was opened from", () => {
  const TEXTS = [listRow(1, "alice", "[Talk] One", { cursor: true }), listRow(2, "bob", "[Talk] Two"), listRow(3, "carol", "[Talk] Three")];
  const keyOf = num => rowIdentity(TEXTS[num - 1]).key;
  const opened = (num, sure = true) => ({ num, key: keyOf(num), sure });

  test("the row Enter went out for, from the moment the article may show", () => {
    const shown = new ShownList(fakeCore());
    const page = pageOf(TEXTS);
    expect(shown.enteredFor(page, article("alice", "[Talk] One"))).toBe(null);
    shown.entering(page, 2, true);
    expect(shown.enteredFor(page, article("bob", "[Talk] Old"))).toEqual(opened(2));
    expect(shown.opened(page, 2)).toEqual({ sure: true });
    expect(shown.enteredFor(page, article("bob", "[Talk] Old"))).toEqual(opened(2));
  });

  test("belongs to the first article shown only: a move in the thread, a jump or PTT's own keys do not reuse it", () => {
    const shown = new ShownList(fakeCore());
    const page = pageOf(TEXTS);
    shown.entering(page, 2, true);
    shown.enteredFor(page, article("bob", "[Talk] Old"));
    shown.opened(page, 2);
    expect(shown.enteredFor(page, article("bob", "[Talk] Another"))).toBe(null);
    expect(shown.evidenceFor(page, article("bob", "[Talk] Another"))).toEqual({});
    // One author's article of the same title posted at another time is another article.
    shown.entering(page, 3, true);
    shown.enteredFor(page, article("carol", "[Talk] Three", "Fri Nov 20 10:00:00 2026"));
    expect(shown.enteredFor(page, article("carol", "[Talk] Three", "Fri Nov 20 11:00:00 2026"))).toBe(null);
    expect(shown.enteredFor(page, article("carol", "[Talk] Three", "Fri Nov 20 10:00:00 2026"))).toEqual(opened(3));
  });

  test("dropped when the open fails or is left, back to the row opened before", () => {
    const shown = new ShownList(fakeCore());
    const page = pageOf(TEXTS);
    shown.opened(page, 1);
    shown.enteredFor(page, article("alice", "[Talk] One"));
    shown.entering(page, 2, true);
    shown.notOpened();
    expect(shown.enteredFor(page, article("bob", "[Talk] Two"))).toBe(null);
    expect(shown.enteredFor(page, article("alice", "[Talk] One"))).toEqual(opened(1));
  });

  test("another page of the list has none of it", () => {
    const shown = new ShownList(fakeCore());
    shown.entering(pageOf(TEXTS), 2, true);
    expect(shown.enteredFor(pageOf(TEXTS), article("bob", "[Talk] Two"))).toBe(null);
  });

  test("an article opened from the list itself: the row selected, for the first article shown, unsure as its open was", () => {
    const shown = new ShownList(fakeCore());
    const page = pageOf(TEXTS, { selectedNum: 1 });
    expect(shown.evidenceFor(page, article("alice", "[Talk] Old"))).toEqual({ selected: { num: 1, sure: true } });
    expect(shown.enteredFor(page, article("alice", "[Talk] Old"))).toBe(null);
    expect(shown.evidenceFor(page, article("alice", "[Talk] Other"))).toEqual({});
    shown.entering(null, 1, false);
    expect(shown.evidenceFor(pageOf(TEXTS, { selectedNum: 1 }), article("alice", "[Talk] One"))).toEqual({ selected: { num: 1, sure: false } });
    expect(shown.evidenceFor(pageOf(TEXTS, { selectedNum: 2 }), article("bob", "[Talk] Two"))).toEqual({ selected: { num: 2, sure: true } });
  });

  test("an article that names no author is matched to no row", () => {
    const shown = new ShownList(fakeCore());
    const page = pageOf(TEXTS, { selectedNum: 1 });
    expect(shown.evidenceFor(page, article(null, "[Talk] One"))).toEqual({});
    expect(shown.evidenceFor(page, article("alice", "[Talk] One"))).toEqual({ selected: { num: 1, sure: true } });
  });

  test("rowToOpen: what openRow needs of a row, PTT's number of it and its place among the rows the reader saw", () => {
    const page = { ...pageOf(TEXTS), numberOffset: -4, search: { kind: "thread" }, selectMode: true };
    const [, entry] = shownListEntries(page).entries;
    const row = rowToOpen(page, entry);
    expect(row).toMatchObject({ list: "results", text: TEXTS[1], num: 6, search: page.search, shown: { page, num: 2 } });
    expect(row.around.keys[row.around.at]).toBe(keyOf(2));
  });
});

// Read on from an article opened from the list, then Back: the list kept
// underneath shows read exactly the rows PTT opened.
describe("the rows that read as read in the list kept underneath", () => {
  // The kept page's frame and session, as the list layer keeps them
  // (StackListLayer, the parts the stack calls).
  function keptLayer(texts, { selectedNum, leftAt } = {}) {
    const frame = {
      lines: [rowOf("title"), rowOf("keys"), rowOf("columns"), ...texts.map(rowOf), rowOf(" 文章列表 ")],
      enhance: { listScroll: { bodyStart: 3 } }
    };
    const session = pageOf(texts, { selectedNum });
    // Left after every article below was posted, whatever day the test runs.
    session.leftAt = leftAt ?? Date.UTC(2026, 11, 1);
    const listPage = new KeptListPage(frame, session);
    return {
      listPage,
      follow: (a, up, first, opened) => listPage.follow(a, up, first, opened) >= 0,
      noteRead: (a, opened) => void listPage.noteRead(a, opened),
      opened: () => void listPage.markRead(listPage.selectedRow(), null),
      notOpened: () => listPage.notOpened(),
      destroy() {}
    };
  }

  function reader(texts, { selectedNum = 1, leftAt } = {}) {
    const core = {
      ...fakeCore(), conn: { isConnected: true }, mobile: true, easyReading: { _articleKey: null },
      view: { _articleBoard: "Test" }, debugRecorder: null
    };
    core.buf.pageState = 3;
    core.shownList = new ShownList(core);
    const stack = new NavigationStack(core);
    core.navigationStack = stack;
    const layer = keptLayer(texts, { selectedNum, leftAt });
    const page = layer.listPage.session;
    let id = 0;
    const show = (author, title, time = null) => {
      core.easyReading._articleKey = "article " + ++id;
      Object.assign(core.view, { _articleAuthor: author, _articleTitle: title, _articleTime: time });
    };
    // The article tapped on the list.
    const tap = (author, title, { sure = true, time } = {}) => {
      stack.pending = { kind: PAGE.ARTICLE_LIST, board: "Test", id: undefined, layer };
      core.shownList.entering(null, selectedNum, sure);
      if (!sure) stack.openedUnsure();
      show(author, title, time);
      stack.enterArticle();
      stack.update();
    };
    // openRow opened row `num` of the list; the article may show before the
    // run ends (`late`: after).
    const readOn = (num, author, title, { sure = true, time, late = false, ends = "opened" } = {}) => {
      core.shownList.entering(page, num, sure);
      const end = () => (ends === "opened" ? core.shownList.opened(page, num) : core.shownList.notOpened());
      if (late) end();
      show(author, title, time);
      stack.update();
      if (!late) end();
    };
    const move = (author, title, time) => {
      show(author, title, time);
      stack.update();
    };
    const read = () => layer.listPage.frame.lines.slice(3, -1).map(rowToText).filter(t => !listRowUnread(t)).map(t => listEntryOf(t).num);
    const retaken = () => layer.listPage.unsureRows().map(row => listEntryOf(rowToText(row)).num);
    return { core, stack, layer, tap, readOn, move, read, retaken };
  }

  const FIRST = listRow(1, "alice", "[Talk] One", { cursor: true });

  test.each([false, true])("a retitled article read on to (header keeps the old title; run ended first: %s)", late => {
    const r = reader([FIRST, listRow(2, "bob", "[Talk] New title"), listRow(3, "carol", "[Talk] Three")]);
    r.tap("alice", "[Talk] One");
    r.readOn(2, "bob", "[Talk] Old title", { late });
    expect(r.read()).toEqual([1, 2]);
    r.readOn(3, "carol", "[Talk] Three", { late });
    expect(r.read()).toEqual([1, 2, 3]);
    expect(r.retaken()).toEqual([]);
  });

  test("another article of the author has the title the header still shows: only the one opened", () => {
    const r = reader([FIRST, listRow(2, "bob", "[Talk] Old title"), listRow(3, "bob", "[Talk] New title")]);
    r.tap("alice", "[Talk] One");
    r.readOn(3, "bob", "[Talk] Old title");
    expect(r.read()).toEqual([1, 3]);
  });

  test("a gone article of the same author and title was skipped: only the one opened", () => {
    const r = reader([FIRST, listRow(2, "bob", "[Talk] Same"), listRow(3, "bob", "[Talk] Same", { date: "11/21" })]);
    r.tap("alice", "[Talk] One");
    r.readOn(3, "bob", "[Talk] Same");
    expect(r.read()).toEqual([1, 3]);
  });

  test("the results renumbered between the page drawn and the open: the row is the list's own", () => {
    const r = reader([FIRST, listRow(2, "bob", "[Talk] New title"), listRow(3, "bob", "[Talk] Old title")]);
    r.tap("alice", "[Talk] One");
    // PTT lists it at another number now; openRow opened the list's row 2.
    r.readOn(2, "bob", "[Talk] Old title");
    expect(r.read()).toEqual([1, 2]);
  });

  test("twins the open could not tell apart: neither, and PTT is not asked about them", () => {
    const twins = [listRow(2, "bob", "[Talk] Twice"), listRow(3, "bob", "[Talk] Twice")];
    const r = reader([FIRST, ...twins]);
    r.tap("alice", "[Talk] One");
    r.readOn(3, "bob", "[Talk] Twice", { sure: false });
    expect(r.read()).toEqual([1]);
    expect(r.retaken()).toEqual([]);
  });

  test("a tap on one of such twins: neither reads as read", () => {
    const r = reader([listRow(1, "bob", "[Talk] Twice", { cursor: true }), listRow(2, "bob", "[Talk] Twice")]);
    r.tap("bob", "[Talk] Twice", { sure: false });
    expect(r.read()).toEqual([]);
    expect(r.layer.listPage.readRows()).toEqual([]);
  });

  test.each(["failed", "left by a Back"])("an open that %s marks nothing", () => {
    const r = reader([FIRST, listRow(2, "bob", "[Talk] Two")]);
    r.tap("alice", "[Talk] One");
    r.core.shownList.entering(r.layer.listPage.session, 2, true);
    r.core.shownList.notOpened();
    r.stack.update();
    expect(r.read()).toEqual([1]);
  });

  test("a move in the thread after it goes by its own facts, from the row opened", () => {
    const texts = [listRow(1, "bob", "Re: [Talk] Far"), listRow(2, "eve", "[Talk] New title"), listRow(3, "bob", "Re: [Talk] Far"), listRow(4, "alice", "[Talk] One", { cursor: true })];
    const r = reader(texts, { selectedNum: 4 });
    r.tap("alice", "[Talk] One", { time: "Fri Nov 20 13:00:00 2026" });
    r.readOn(2, "eve", "[Talk] Far", { time: "Fri Nov 20 11:00:00 2026" });
    r.move("bob", "Re: [Talk] Far", "Fri Nov 20 12:00:00 2026");
    expect(r.read()).toEqual([2, 3, 4]);
  });

  test("tracking lost on an article off the list is found again by the next open", () => {
    const r = reader([FIRST, listRow(2, "bob", "[Talk] New title"), listRow(3, "eve", "Re: [Talk] Far"), listRow(4, "eve", "Re: [Talk] Far")]);
    r.tap("alice", "[Talk] One");
    r.move("zed", "Re: [Talk] One");
    r.readOn(2, "bob", "[Talk] Old title", { time: "Fri Nov 20 11:00:00 2026" });
    expect(r.read()).toEqual([1, 2]);
    r.move("eve", "Re: [Talk] Far", "Fri Nov 20 12:00:00 2026");
    expect(r.read()).toEqual([1, 2, 3]);
  });

  test("an article posted more than two minutes after the list was left is on no row of it", () => {
    const leftAt = Date.UTC(2026, 10, 20, 4, 0, 0);
    const texts = [FIRST, listRow(2, "bob", "[Talk] Same")];
    const late = reader(texts, { leftAt });
    late.tap("alice", "[Talk] One");
    late.move("bob", "[Talk] Same", "Fri Nov 20 12:03:00 2026");
    expect(late.read()).toEqual([1]);
    expect(late.retaken()).toEqual([]);
    const inside = reader(texts, { leftAt });
    inside.tap("alice", "[Talk] One");
    inside.move("bob", "[Talk] Same", "Fri Nov 20 12:01:00 2026");
    expect(inside.read()).toEqual([1, 2]);
  });
});
