// @unit-env browser
// The article list's other search filters (#298, src/js/article_search.js):
// A price, G marked (m/s), ! exclude title, S same title (PTT's own S), Backspace thread
// starters, Tab digest. Prompts and refusals are read from pttbbs
// mbbsd/read.c (ask_filter_predicate, select_read) and bbs.c (board_digest).
import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  availableSearchKinds,
  searchSheetKinds,
  withBoardJump,
  digestKindOf,
  FILTER_KINDS,
  filterDef,
  buildSearchSteps,
  filterKindOfKey,
  isSearchPromptFrame,
  normalizeSearchText,
  searchKeyOpensSheet,
  shouldInterceptSearchKey,
  searchModeOf,
  startFilter,
  subjectOf,
  cursorSubject,
  submitSearch,
  tryOpenSearchModal,
  filterRefusal,
} from "../../src/js/article_search";
import { countedQueue, stillLine } from "./helpers/ptt_line";
import { writeValues, readValuesWithDefault } from "../../src/js/pref_storage";
import {
  recordSearchResults,
  readSearchResultsContext,
  validateSearchResultsContext,
} from "../../src/js/search_results_context";

beforeAll(() => {
  loadBig5Tables();
});
beforeEach(() => {
  localStorage.clear();
  writeValues({ ...readValuesWithDefault(), enableEasyReading: true });
});

const ROWS = 24;
const blank = () => Array.from({ length: ROWS }, () => "");
const FULL = " 文章列表  [←]離開 [→]閱讀";
const RESULTS = " 系列文章  [←]離開 [→]閱讀";
const DIGEST = " 文摘列表  [←]離開 [→]閱讀";

function list(footer, over) {
  const rowTexts = blank();
  rowTexts[0] = " 【板主:none】看板《Test》";
  rowTexts[23] = footer;
  return { rowTexts, rows: ROWS, curX: 0, curY: 5, inputField: false, listOwner: "article-list", ...over };
}
// PTT's Q box over the list: its AID line, or a bare pressanykey (no AID).
function infoBox(aid) {
  const f = list(FULL, { curY: 23 });
  if (aid) f.rowTexts[2] = " 文章代碼(AID): #" + aid + " (Test) [ptt.cc] [Talk] x";
  f.rowTexts[23] = "                      請按任意鍵繼續";
  return f;
}
function prompt(text, footer = FULL) {
  const f = list(footer, { curY: 23 });
  f.rowTexts[23] = text;
  return f;
}

// The mobile easy-reading list drawing the list: it runs a search's steps one
// after another (list_session._beginPassthroughBytes), as the queue path does.
function mobileList(core, queue) {
  core.mobile = true;
  const owner = {
    state: "active",
    _beginPassthroughBytes: (steps) => {
      const run = (i) =>
        queue.enqueue({
          ...steps[i],
          fullRepaint: "fullRepaint" in steps[i] ? steps[i].fullRepaint : i === 0,
          expect: steps[i].expect || (() => true),
          onDone: (result) => {
            steps[i].onDone?.(result);
            if (i + 1 < steps.length) run(i + 1);
          },
        });
      run(0);
    },
  };
  core.activeListSession = () => owner;
}

function nativeCore(frame) {
  const sent = [];
  const queue = countedQueue({ line: { setTimeout: () => 1, clearTimeout: () => {} }, send: (d) => sent.push(d) });
  const flashListHint = vi.fn();
  const core = {
    pttLine: stillLine(),
    commandQueue: queue,
    activeListSession: () => null,
    openSearchModal: vi.fn(() => true),
    view: { flashListHint },
    listSession: {
      state: "active",
      readingPosition: () => ({ board: "Test", mode: "plain" }),
      // The article under the list cursor, as its row shows it (core._title).
      // core._num: its number, as the list's selected row gives it.
      selectedPostInfoTarget: () => (core._title ? { num: core._num ?? null, title: core._title } : null),
    },
    buf: {
      rows: ROWS,
      cols: 80,
      pageState: 2,
      listRenderMode: "buffer",
      listRenderOwner: "article-list",
      getRowText: (r) => core._frame.rowTexts[r],
      isCursorOnInputField: () => core._frame.inputField,
      get cur_y() {
        return core._frame.curY;
      },
      get cur_x() {
        return core._frame.curX;
      },
    },
    _frame: frame,
  };
  const settle = (f, shows) => {
    core._frame = f;
    queue.onSettle(queue.pttShows(shows), f);
  };
  return { core, queue, sent, settle, flashListHint };
}

// The page stack as a Tab sees it: `captured`, what captureDigest keeps.
const stack = (captured) => ({
  captureDigest: vi.fn(() => captured), gemEntered: vi.fn(), searchEnded: vi.fn(),
});
// The board's digest in its gem area (gem.c#a_menu), as Tab opens it.
function gem() {
  const f = list(" 精華列表  (F)寄回信箱 (c)複製項目 (→)讀取資料 (/)搜尋", { listOwner: null });
  f.rowTexts[0] = "【精華文章】  ◆ [文摘]  看板《Test》";
  return f;
}

describe("keys and availability", () => {
  test.each([
    ["A", "price"],
    ["G", "mark"],
    ["!", "exclude"],
    ["S", "sameTitle"],
    ["Backspace", "newPost"],
    ["Tab", "digest"],
  ])("%s stands for %s", (key, kind) => {
    expect(filterKindOfKey(key)).toBe(kind);
  });
  test("lower-case a g s are not these filters", () => {
    expect(filterKindOfKey("g")).toBeNull();
    expect(filterKindOfKey("a")).toBeNull();
  });
  // PTT's digest is a directory of the gem area (#325), no state of the list
  // that Tab would leave: Tab enters it wherever it is pressed.
  test("Tab is the digest's entry", () => {
    expect(filterKindOfKey("Tab")).toBe("digest");
  });
  test("the article list's sheet kinds are PTT's filters; the board jump is not one of them", () => {
    const kinds = ["title", "author", "push", "price", "mark", "sameTitle", "newPost"];
    expect(availableSearchKinds(list(FULL))).toEqual(kinds);
  });
  test("the digest has one entry, and no kind leaves it", () => {
    expect(digestKindOf(list(FULL))).toBe("digest");
    expect(digestKindOf(list(RESULTS))).toBe("digest");
    expect(FILTER_KINDS).not.toContain("digestLeave");
    expect(filterDef("digestLeave")).toBeNull();
    expect(digestKindOf({ rowTexts: blank(), rows: ROWS, listOwner: null })).toBeNull();
  });
  test("no filter on the mailbox, a board list, an open prompt or an article", () => {
    const mail = list(" 信件列表  (^P)寫信");
    mail.rowTexts[0] = "【郵件選單】 鴻雁往返";
    expect(availableSearchKinds(mail)).toEqual([]);
    expect(digestKindOf(mail)).toBeNull();
    const boards = list("  選擇看板    (m)加入/移出最愛 (y)只列最愛 ", { listOwner: "board-list" });
    boards.rowTexts[0] = "【看板列表】 批踢踢實業坊";
    expect(availableSearchKinds(boards)).toEqual(["board"]);
    expect(digestKindOf(boards)).toBeNull();
    expect(digestKindOf(list(FULL, { inputField: true }))).toBeNull();
  });
  test("keys are taken on the list only, without modifiers, with easy reading on", () => {
    const facts = list(FULL);
    const prefs = readValuesWithDefault();
    for (const key of ["A", "G", "!", "S", "Backspace", "Tab"])
      expect(shouldInterceptSearchKey({ key, facts, prefs })).toBe(true);
    expect(shouldInterceptSearchKey({ key: "A", facts, prefs, ctrlKey: true })).toBe(false);
    expect(shouldInterceptSearchKey({ key: "A", facts: list(FULL, { listOwner: "board-list" }), prefs })).toBe(false);
    expect(shouldInterceptSearchKey({ key: "A", facts, prefs: { ...prefs, enableEasyReading: false } })).toBe(false);
    expect(shouldInterceptSearchKey({ key: "Tab", facts: list(FULL, { listOwner: "board-list" }), prefs })).toBe(false);
  });
  test("the help menu asks whether the list takes a key", () => {
    expect(searchKeyOpensSheet("G", "article-list")).toBe(true);
    expect(searchKeyOpensSheet("Tab", "article-list")).toBe(true);
    expect(searchKeyOpensSheet("G", "board-list")).toBe(false);
  });
});

describe("the board jump", () => {
  test("it is no kind of the article list's sheet, but `s` and a board-only sheet still reach it", () => {
    const kinds = availableSearchKinds(list(FULL));
    expect(kinds).not.toContain("board");
    expect(withBoardJump(kinds)).toContain("board");
    expect(searchSheetKinds(kinds, "board")).toEqual(["board"]);
    expect(searchSheetKinds(kinds, "title")).toEqual(kinds);
    expect(searchSheetKinds(["board"], "board")).toEqual(["board"]);
    expect(searchSheetKinds([], "board")).toEqual([]);
    expect(searchSheetKinds(kinds, "nonsense")).toEqual([]);
  });
  test("the s key still opens the sheet over an article list", () => {
    const prefs = readValuesWithDefault();
    expect(shouldInterceptSearchKey({ key: "s", facts: list(FULL), prefs })).toBe(true);
    expect(searchKeyOpensSheet("s", "article-list")).toBe(true);
    const { core } = nativeCore(list(FULL));
    expect(tryOpenSearchModal(core, "s", null)).toBe(true);
    expect(core.openSearchModal).toHaveBeenCalledWith("board");
  });
});

describe("input and prompts", () => {
  test("price takes a positive integer of at most 6 digits (read.c: NUMECHO 7, atoi <= 0 cancels)", () => {
    expect(normalizeSearchText("price", " 100 ")).toBe("100");
    expect(normalizeSearchText("price", "007")).toBe("7");
    expect(normalizeSearchText("price", "0")).toBe("");
    expect(normalizeSearchText("price", "-5")).toBe("");
    expect(normalizeSearchText("price", "12a")).toBe("");
    expect(normalizeSearchText("price", "1234567")).toBe("");
  });
  test("exclude takes up to 59 bytes (TTLEN - 4)", () => {
    expect(normalizeSearchText("exclude", "a".repeat(59))).toBe("a".repeat(59));
    expect(normalizeSearchText("exclude", "a".repeat(60))).toBe("");
    expect(normalizeSearchText("exclude", "問".repeat(30))).toBe("");
  });
  test("m and s answer with their own letter; the others carry no text", () => {
    expect(normalizeSearchText("mark", "whatever")).toBe("m");
    expect(normalizeSearchText("solved", "")).toBe("s");
    expect(normalizeSearchText("newPost", "x")).toBe("");
  });
  test.each([
    ["price", "搜尋價格高於多少的文章: "],
    ["price", "增加條件 文章價格: "],
    ["mark", "搜尋標記(m/s)(未輸入則取消): "],
    ["solved", "增加條件 標記(m/s)(未輸入則取消): "],
    ["exclude", "增加條件 排除標題: "],
  ])("%s prompt fingerprint %s", (kind, text) => {
    expect(isSearchPromptFrame(kind, prompt(text))).toBe(true);
    expect(isSearchPromptFrame(kind, list(FULL))).toBe(false);
    // The prompt row must hold the cursor.
    expect(isSearchPromptFrame(kind, { ...prompt(text), curY: 5 })).toBe(false);
  });
  test("exclude has no fresh-search prompt: PTT only shows a vmsg there", () => {
    expect(isSearchPromptFrame("exclude", prompt("搜尋標題: "))).toBe(false);
  });
});

describe("steps", () => {
  test("price: A, the prompt, then the digits and Enter", () => {
    const steps = buildSearchSteps("price", "100");
    expect(steps.map((s) => s.keys)).toEqual(["A", "100\r"]);
    expect(steps[0].expect(null, prompt("搜尋價格高於多少的文章: "))).toBe(true);
  });
  test("G asks m or s on one line: the letter and Enter (vans reads a line)", () => {
    expect(buildSearchSteps("mark", "").map((s) => s.keys)).toEqual(["G", "m\r"]);
    expect(buildSearchSteps("solved", "").map((s) => s.keys)).toEqual(["G", "s\r"]);
  });
  test("exclude: ! then the keyword", () => {
    expect(buildSearchSteps("exclude", "foo").map((s) => s.keys)).toEqual(["!", "foo\r"]);
    expect(buildSearchSteps("exclude", "")).toBeNull();
  });
  test.each([
    ["sameTitle", "S"],
    ["newPost", "\x08"],
    ["digest", "\t"],
  ])("%s is one step with no prompt", (kind, key) => {
    const steps = buildSearchSteps(kind, "");
    expect(steps).toHaveLength(1);
    expect(steps[0].keys).toBe(key);
  });
  test("S with onAid reads the article code first: Q, then a space dismisses the box and sends S", () => {
    const onAid = vi.fn();
    const steps = buildSearchSteps("sameTitle", "", { onAid });
    expect(steps.map((s) => s.keys)).toEqual(["Q", " S"]);
    expect(steps[0].fullRepaint).toBe(false);
    expect(steps[1].fullRepaint).toBe(true);
    const answer = steps[0].expect(null, infoBox("1gIeu-3A"));
    expect(answer.info.aid).toBe("1gIeu-3A");
    steps[0].onDone(answer);
    expect(onAid).toHaveBeenCalledWith("1gIeu-3A");
    steps[0].onDone({ info: null });
    expect(onAid).toHaveBeenLastCalledWith(null);
    expect(steps[1].expect(null, list(RESULTS))).toBe(true);
  });
  test("one-step landing: results for S and Backspace; Tab lands in the gem area, never on a 文摘列表 list", () => {
    const [same] = buildSearchSteps("sameTitle", "");
    expect(same.expect(null, list(RESULTS))).toBe(true);
    expect(same.expect(null, list(FULL))).toBe(false);
    const [enter] = buildSearchSteps("digest", "");
    expect(enter.expect(null, list(DIGEST))).toBe(false);
    expect(enter.expect(null, list(RESULTS))).toBe(false);
  });
});

describe("search results context", () => {
  test("price, m, s, exclude and thread starters are replayable", () => {
    const filters = [
      { kind: "price", value: "100" },
      { kind: "mark", value: "m" },
      { kind: "solved", value: "s" },
      { kind: "exclude", value: "foo" },
      { kind: "newPost", value: "" },
    ];
    expect(validateSearchResultsContext({ board: "Test", filters })?.filters).toEqual(filters);
  });
  test("a letter other than the kind's own is refused", () => {
    expect(validateSearchResultsContext({ board: "Test", filters: [{ kind: "mark", value: "s" }] })).toBeNull();
    expect(validateSearchResultsContext({ board: "Test", filters: [{ kind: "price", value: "0" }] })).toBeNull();
  });
  test("same title counts in the live context but is never replayed", () => {
    const core = {};
    recordSearchResults(core, { board: "Test", filters: [{ kind: "sameTitle", value: "" }] });
    expect(readSearchResultsContext(core, "Test").filters).toEqual([{ kind: "sameTitle", value: "" }]);
    expect(
      validateSearchResultsContext({ board: "Test", filters: [{ kind: "sameTitle", value: "" }] }),
    ).toBeNull();
  });
});

describe("same title (S)", () => {
  test("subjectOf follows subject_ex: repeated Re:/Fw:, any case, one optional space each", () => {
    expect(subjectOf("Re: [Talk] x")).toBe("[Talk] x");
    expect(subjectOf("RE:Fw: re: [Talk] x")).toBe("[Talk] x");
    expect(subjectOf("Re:  [Talk] x")).toBe(" [Talk] x");
    expect(subjectOf("[Re: not a prefix] x")).toBe("[Re: not a prefix] x");
    expect(subjectOf("Reply: x")).toBe("Reply: x");
    expect(subjectOf(null)).toBe("");
  });
  test("cursorSubject drops the list's type mark, then the prefixes", () => {
    const at = (title) => cursorSubject({ listSession: { selectedPostInfoTarget: () => (title ? { title } : null) } });
    expect(at("□ [Talk] Beta topic")).toBe("[Talk] Beta topic");
    expect(at("■ Re: [Talk] Beta topic")).toBe("[Talk] Beta topic");
    expect(at("R: [Talk] Beta topic")).toBe("[Talk] Beta topic");
    expect(at("")).toBeNull();
    expect(cursorSubject({})).toBeNull();
  });
  test("the S key sends PTT's own S alone, no prompt, and lands on results", () => {
    const { core, sent, settle } = nativeCore(list(FULL));
    core._title = "□ Re: [Talk] Beta topic";
    expect(tryOpenSearchModal(core, "S", null)).toBe(true);
    expect(core.openSearchModal).not.toHaveBeenCalled();
    // Without the mobile easy-reading list (desktop, the native screen) no
    // page keeps the results: nothing reads the article code first.
    expect(sent).toEqual(["S\f"]);
    settle(list(RESULTS));
    expect(core.searchInFlight).toBe(false);
    expect(readSearchResultsContext(core, "Test").filters).toEqual([{ kind: "sameTitle", value: "" }]);
  });
  test("from the mobile easy-reading list, S reads the article code first and can run again", () => {
    const { core, queue, sent, settle } = nativeCore(list(FULL));
    mobileList(core, queue);
    core._title = "□ Re: [Talk] Beta topic";
    expect(tryOpenSearchModal(core, "S", null)).toBe(true);
    // A fresh S first reads the article code (Q), then dismisses the box and sends S.
    expect(sent).toEqual(["Q"]);
    settle(infoBox("1gIeu-3A"));
    expect(sent).toEqual(["Q", " S\f"]);
    settle(list(RESULTS));
    expect(core.searchInFlight).toBe(false);
    // Replayable: the article code and title, as the thread starter's context.
    expect(readSearchResultsContext(core, "Test").filters).toEqual([
      { kind: "thread", aid: "1gIeu-3A", title: "□ Re: [Talk] Beta topic" },
    ]);
    expect(validateSearchResultsContext(readSearchResultsContext(core, "Test"), "Test")).not.toBeNull();
    // Not a title search: no title history entry.
    expect(localStorage.getItem("pttchrome.searchHistory.v2")).toBeNull();
  });
  test("a post without an article code stays a live-only same-title search", () => {
    const { core, queue, sent, settle } = nativeCore(list(FULL));
    mobileList(core, queue);
    core._title = "[Talk] Beta topic";
    tryOpenSearchModal(core, "S", null);
    settle(infoBox(null));
    expect(sent).toEqual(["Q", " S\f"]);
    settle(list(RESULTS));
    expect(readSearchResultsContext(core, "Test").filters).toEqual([{ kind: "sameTitle", value: "" }]);
  });
  test("S added to a search in progress sends S alone and stays live-only", () => {
    const { core, sent, settle } = nativeCore(list(RESULTS));
    core._title = "[Talk] Beta topic";
    recordSearchResults(core, { board: "Test", filters: [{ kind: "title", value: "Talk" }] });
    expect(tryOpenSearchModal(core, "S", null)).toBe(true);
    expect(sent).toEqual(["S\f"]);
    settle(list(RESULTS));
    expect(readSearchResultsContext(core, "Test").filters.map((f) => f.kind)).toEqual(["title", "sameTitle"]);
  });
  // From the mobile easy-reading list, an S added to results is kept by the
  // result row it ran on and its title, so it can run again (#325).
  test("S added to results from the mobile easy-reading list is kept by its row and title", () => {
    const { core, queue, sent, settle } = nativeCore(list(RESULTS));
    mobileList(core, queue);
    core._title = "□ [Talk] Beta topic";
    core._num = 3;
    recordSearchResults(core, { board: "Test", filters: [{ kind: "title", value: "Talk" }] });
    expect(tryOpenSearchModal(core, "S", null)).toBe(true);
    expect(sent).toEqual(["S\f"]);
    settle(list(RESULTS));
    const kept = readSearchResultsContext(core, "Test");
    expect(kept.filters).toEqual([
      { kind: "title", value: "Talk" },
      { kind: "sameTitle", num: 3, title: "□ [Talk] Beta topic" },
    ]);
    expect(validateSearchResultsContext(kept, "Test")).toEqual(kept);
    expect(filterRefusal("sameTitle", searchModeOf(core))).toBe("search-applied");
  });
  test("a replayable S (a thread) refuses a second S like a same-title one", () => {
    const thread = { kind: "thread", aid: "1gIeu-3A", title: "[Talk] x" };
    const mode = { select: true, conditions: [thread] };
    expect(filterRefusal("sameTitle", mode)).toBe("search-applied");
    expect(filterRefusal("newPost", mode)).toBeNull();
    expect(filterRefusal("sameTitle", { ...mode, select: false })).toBeNull();
  });
  test("it works on the cursor row, so nothing is held back when no title shows", () => {
    const { core, sent } = nativeCore(list(FULL));
    expect(tryOpenSearchModal(core, "S", null)).toBe(true);
    expect(sent).toEqual(["S\f"]);
  });
  test("a second S in the same results is refused locally (PTT would do nothing)", () => {
    const { core, sent, settle, flashListHint } = nativeCore(list(FULL));
    tryOpenSearchModal(core, "S", null);
    settle(list(RESULTS));
    const before = sent.length;
    expect(tryOpenSearchModal(core, "S", null)).toBe(true);
    expect(sent).toHaveLength(before);
    expect(flashListHint).toHaveBeenCalled();
  });
});

describe("running a filter", () => {
  test("A opens the sheet with price; nothing is sent", () => {
    const { core, sent } = nativeCore(list(FULL));
    expect(tryOpenSearchModal(core, "A", null)).toBe(true);
    expect(core.openSearchModal).toHaveBeenCalledWith("price");
    expect(sent).toEqual([]);
  });
  test("G opens the sheet where m and s are chosen", () => {
    const { core } = nativeCore(list(FULL));
    expect(tryOpenSearchModal(core, "G", null)).toBe(true);
    expect(core.openSearchModal).toHaveBeenCalledWith("mark");
  });
  test("a sheet that did not open leaves the key alone", () => {
    const { core } = nativeCore(list(FULL));
    core.openSearchModal = vi.fn(() => false);
    expect(tryOpenSearchModal(core, "A", null)).toBe(false);
  });
  test("! opens the title kind with its exclude box; nothing is sent", () => {
    const { core, sent } = nativeCore(list(RESULTS));
    expect(tryOpenSearchModal(core, "!", null)).toBe(true);
    expect(core.openSearchModal).toHaveBeenCalledWith("title", { exclude: true });
    expect(sent).toEqual([]);
  });
  test("exclude submitted outside results is refused before anything is sent (read.c: vmsg, no prompt)", () => {
    const { core, sent } = nativeCore(list(FULL));
    const onFail = vi.fn();
    expect(submitSearch(core, "exclude", "foo", { onFail })).toBe(true);
    expect(onFail).toHaveBeenCalledWith("search-needs-results");
    expect(sent).toEqual([]);
  });
  test("searchModeOf: results or not; a 文摘列表 caption is no mode of its own", () => {
    expect(searchModeOf(nativeCore(list(FULL)).core)).toEqual({ select: false, conditions: [] });
    expect(searchModeOf(nativeCore(list(RESULTS)).core)).toEqual({ select: true, conditions: [] });
    expect(searchModeOf(nativeCore(list(DIGEST)).core)).not.toHaveProperty("digest");
  });
  test("price submits A, waits for its prompt, then sends the digits", () => {
    const { core, sent, settle } = nativeCore(list(FULL));
    expect(submitSearch(core, "price", "100")).toBe(true);
    expect(sent).toEqual(["A\f"]);
    settle(list(FULL), { late: true });
    expect(sent).toEqual(["A\f"]);
    settle(prompt("搜尋價格高於多少的文章: "));
    expect(sent).toEqual(["A\f", "100\r"]);
    settle(list(RESULTS));
    expect(readSearchResultsContext(core, "Test").filters).toEqual([{ kind: "price", value: "100" }]);
  });
  test("an added condition after a title search keeps both, in order", () => {
    const { core, settle } = nativeCore(list(FULL));
    submitSearch(core, "title", "foo");
    settle(prompt("搜尋標題: "));
    settle(list(RESULTS));
    submitSearch(core, "mark", "m");
    settle(prompt("增加條件 標記(m/s)(未輸入則取消): ", RESULTS));
    settle(list(RESULTS));
    expect(readSearchResultsContext(core, "Test").filters).toEqual([
      { kind: "title", value: "foo" },
      { kind: "mark", value: "m" },
    ]);
  });
  test("a once-only filter can be used again in a fresh search", () => {
    const { core, sent, settle } = nativeCore(list(FULL));
    tryOpenSearchModal(core, "Backspace", { ctrlKey: false });
    expect(sent).toEqual(["\x08\f"]);
    settle(list(RESULTS));
    // Back on the full list, no results are on screen.
    settle(list(FULL));
    sent.length = 0;
    tryOpenSearchModal(core, "Backspace", null);
    expect(sent).toEqual(["\x08\f"]);
  });
  test("Backspace results can be built on and replayed", () => {
    const { core, settle } = nativeCore(list(FULL));
    tryOpenSearchModal(core, "Backspace", null);
    settle(list(RESULTS));
    const search = readSearchResultsContext(core, "Test");
    expect(search.filters).toEqual([{ kind: "newPost", value: "" }]);
    expect(validateSearchResultsContext(search)?.filters).toEqual(search.filters);
  });
  test("a result list found empty is not recorded", () => {
    const { core, settle } = nativeCore(list(FULL));
    tryOpenSearchModal(core, "Backspace", null);
    const notice = list(FULL, { curY: 23 });
    notice.rowTexts[23] = " ◆ 找不到符合條件的文章。 [按任意鍵繼續]";
    settle(notice);
    expect(readSearchResultsContext(core, "Test")).toBeNull();
  });
  // PTT's digest is a directory of the board's gem area (bbs.c#enter_digest,
  // #325): it opens over the list Tab was pressed on, which stays as it was,
  // with any search on it.
  test("Tab from results opens the digest over them, and their search stays", () => {
    const { core, sent, settle } = nativeCore(list(RESULTS));
    recordSearchResults(core, { board: "Test", filters: [{ kind: "title", value: "foo" }] });
    core.articleShortcutSearch = { noteOtherSearch: vi.fn() };
    const page = {};
    core.navigationStack = stack(page);
    expect(tryOpenSearchModal(core, "Tab", null)).toBe(true);
    expect(sent).toEqual(["\t\f"]);
    settle(gem());
    expect(core.searchInFlight).toBe(false);
    expect(core.navigationStack.gemEntered).toHaveBeenCalledWith(page);
    expect(readSearchResultsContext(core, "Test").filters).toEqual([{ kind: "title", value: "foo" }]);
    expect(core.articleShortcutSearch.noteOtherSearch).not.toHaveBeenCalled();
  });
  test("a board with no digest keeps its list, with the app's hint", () => {
    const { core, settle, flashListHint } = nativeCore(list(FULL));
    const page = {};
    core.navigationStack = stack(page);
    tryOpenSearchModal(core, "Tab", null);
    settle(prompt("                        本看板還沒有文摘。"));
    expect(core.searchInFlight).toBe(false);
    expect(core.navigationStack.searchEnded).toHaveBeenCalledWith(page, false);
    // The app's words (searchModal_noDigest) for PTT's notice.
    expect(flashListHint).toHaveBeenCalledTimes(1);
    expect(flashListHint.mock.calls[0][1]).toBe(3000);
  });
  test("a 文摘列表 list is not where Tab lands", () => {
    const { core, settle } = nativeCore(list(FULL));
    core.navigationStack = stack({});
    tryOpenSearchModal(core, "Tab", null);
    settle(list(DIGEST));
    expect(core.searchInFlight).toBe(false);
    expect(core.navigationStack.gemEntered).not.toHaveBeenCalled();
  });
  test("a Tab that does not land leaves the stack alone", () => {
    const { core, queue } = nativeCore(list(FULL));
    const page = {};
    core.navigationStack = stack(page);
    tryOpenSearchModal(core, "Tab", null);
    queue.flush();
    expect(core.navigationStack.gemEntered).not.toHaveBeenCalled();
  });
  test("a busy operation swallows the key with its hint", () => {
    const { core, sent, flashListHint } = nativeCore(list(FULL));
    core.aidNavigation = { active: true, opHint: "busy" };
    core._title = "[Talk] x";
    expect(startFilter(core, "sameTitle")).toBe(true);
    expect(sent).toEqual([]);
    expect(flashListHint).toHaveBeenCalledWith("busy", 3000);
  });
  test("eight known conditions refuse a ninth filter before anything is sent", () => {
    const { core, sent } = nativeCore(list(RESULTS));
    recordSearchResults(core, {
      board: "Test",
      filters: Array.from({ length: 8 }, (_, i) => ({ kind: "title", value: "t" + i })),
    });
    const onFail = vi.fn();
    expect(submitSearch(core, "newPost", "", { onFail })).toBe(true);
    expect(onFail).toHaveBeenCalledWith("search-limit");
    expect(sent).toEqual([]);
  });
});
