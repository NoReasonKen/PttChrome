// @unit-env browser
// 搜尋彈窗的純邏輯（src/js/article_search.js）：攔截判準、prompt 指紋、送出序列。
//
// 守的症狀：
//   1. PTT 原生的輸入記憶被列表好讀的跳號污染 ⇒ / ? a Z 改開彈窗（使用者回報：
//      ↑ 叫回來全是文章編號）。
//   2. 搜尋鍵沒被 PTT 接受時，關鍵字的字母**絕不**可以落回列表按鍵（a/Z/s 全是指令）
//      ⇒ 第二步只在 prompt 真的出現後才送。
//   3. 沒開成彈窗就不准吞鍵。
import { i18n, setupI18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  availableSearchKinds,
  buildSearchSteps,
  isSearchPromptFrame,
  normalizeSearchText,
  searchGateFacts,
  searchKindOfKey,
  shouldInterceptSearchKey,
  submitSearch,
  submitSerializedSteps,
  tryOpenSearchModal,
} from "../../src/js/article_search";
import { CommandQueue } from "../../src/js/command_queue";
import { BoardListSession } from "../../src/js/board_list_session";
import { countedQueue, pttAnswers, stillLine } from "./helpers/ptt_line";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { writeValues, readValuesWithDefault } from "../../src/js/pref_storage";
import { recordSearchResults, readSearchResultsContext } from "../../src/js/search_results_context";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { u2b } from "../../src/js/string_util";
import { OpenOwner } from "../../src/js/open_owner";
import { PAGE } from "../../src/js/page_stack";

beforeAll(() => {
  loadBig5Tables();
});

beforeEach(() => {
  localStorage.clear();
});

const ROWS = 24;

test.each(['ctrlKey', 'altKey', 'metaKey'])('a modified search letter preserves the current results context (%s)', modifier => {
  const core = {
    openSearchModal: vi.fn(),
    buf: { rows: ROWS, cols: 80, pageState: 2, getRowText: () => '', isCursorOnInputField: () => false }
  };
  const context = { board: 'Test', filters: [{ kind: 'author', value: 'alice' }] };
  recordSearchResults(core, context);
  expect(tryOpenSearchModal(core, 'a', { [modifier]: true })).toBe(false);
  expect(readSearchResultsContext(core)).toEqual(context);
});
const blank = () => Array.from({ length: ROWS }, () => "");

function articleList(over) {
  const rowTexts = blank();
  rowTexts[0] = " 【板主:none】看板《Test》";
  rowTexts[23] = " 文章選讀  (y)回應(X)推文(^X)轉錄 ";
  return { rowTexts, rows: ROWS, curX: 0, curY: 5, inputField: false, listOwner: null, ...over };
}
function boardList() {
  const rowTexts = blank();
  rowTexts[0] = "【看板列表】 批踢踢實業坊";
  rowTexts[1] =
    "[←][q]回上層 [→][r]閱\讀 [↑↓]選擇 [PgUp][PgDn]翻頁 [c]新文章 [/]搜尋 [h]求助";
  rowTexts[2] =
    "   編號   看  板       類別   中   文   敘   述               人氣 板   主";
  rowTexts[23] = "  選擇看板    (m)加入/移出最愛 (y)只列最愛 (v/V)已讀/未讀 ";
  return { rowTexts, rows: ROWS, curX: 0, curY: 3, inputField: false, listOwner: null };
}
function mainMenu() {
  const rowTexts = blank();
  rowTexts[0] = "【主功能表】                       批踢踢實業坊";
  return { rowTexts, rows: ROWS, curX: 0, curY: 10, inputField: false, listOwner: null };
}
function promptFrame(row, text, curY) {
  const f = articleList();
  f.rowTexts[row] = text;
  f.curY = curY;
  return f;
}

describe("searchGateFacts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // PTT output arrives a little before the buffer's next repaint flags its
  // Big5 lead bytes (the 30 ms update window). A Back read in that window
  // must still see the legacy caption, not raw bytes taken for another list.
  test("reads Big5 rows written since the last repaint as text", () => {
    const buf = new TermBuf(80, ROWS);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const parser = new AnsiParser(buf);
    parser.feed(u2b("\x1b[1;1H【板主：test】看板《Test》\x1b[24;1H 文章選讀 [←]離開 [→]閱讀\x1b[5;1H"));
    expect(buf.timerUpdate).not.toBe(null);
    const facts = searchGateFacts({ buf });
    expect(facts.rowTexts[0]).toContain("看板《Test》");
    expect(facts.rowTexts[ROWS - 1]).toContain("文章選讀");
  });
});

describe("searchKindOfKey", () => {
  test("/ ? a Z s 對到種類；小寫 z（精華區）不攔", () => {
    expect(searchKindOfKey("/")).toBe("title");
    expect(searchKindOfKey("?")).toBe("title");
    expect(searchKindOfKey("a")).toBe("author");
    expect(searchKindOfKey("Z")).toBe("push");
    expect(searchKindOfKey("s")).toBe("board");
    expect(searchKindOfKey("z")).toBeNull();
    expect(searchKindOfKey("S")).toBeNull();
    expect(searchKindOfKey("A")).toBeNull();
  });
});

describe("availableSearchKinds", () => {
  test("文章列表：四種全開，再加價格／標記／同標題／主題首篇（#298）", () => {
    expect(availableSearchKinds(articleList())).toEqual([
      "title", "author", "push", "price", "mark", "sameTitle", "newPost",
    ]);
  });
  test("列表好讀接管中（listOwner）同樣算文章列表", () => {
    const f = articleList({ listOwner: "article-list" });
    f.rowTexts[23] = "";
    expect(availableSearchKinds(f)).toHaveLength(7);
  });
  test("看板列表與主功能表：只有看板", () => {
    expect(availableSearchKinds(boardList())).toEqual(["board"]);
    expect(availableSearchKinds(mainMenu())).toEqual(["board"]);
  });
  // #199: the online user list's `s` / `/` are talk.c's own, not a board search.
  test("線上使用者列表 ⇒ 無", () => {
    for (const title of ["【休閒聊天】", "【好友列表】"]) {
      const f = articleList({ listOwner: "article-list" });
      f.rowTexts[0] = title + "                     批踢踢實業坊    看板《Test》";
      f.rowTexts[23] = " 休閒聊天  (w)丟水球 (q)查詢 (→)聊天 (m)寄信 (Tab)排序       (←)離開 (h)說明  ";
      expect(availableSearchKinds(f)).toEqual([]);
    }
  });
  test("已有 prompt 開著（游標在輸入欄）⇒ 無", () => {
    expect(availableSearchKinds(articleList({ inputField: true }))).toEqual([]);
  });
  test("其他畫面（文章等）⇒ 無", () => {
    const f = { rowTexts: blank(), rows: ROWS, curY: 23, inputField: false };
    f.rowTexts[23] = "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
    expect(availableSearchKinds(f)).toEqual([]);
    expect(availableSearchKinds(null)).toEqual([]);
  });
  // #196: the mailbox is an i_read list under list easy reading, but none of
  // the searches is one easy reading presents there (mail.c#mail_comms has
  // its own s/a/Z), so the keys are refused rather than opening the sheet.
  test("the mailbox ⇒ none, natively or under list easy reading", () => {
    const f = articleList({ listOwner: "article-list" });
    f.rowTexts[0] = "【郵件選單】              批踢踢實業坊                看板《Test》";
    f.rowTexts[23] = " 信件列表  (R)回信 (x)站內轉寄 (d)刪信 (^P)寄發新信";
    expect(availableSearchKinds(f)).toEqual([]);
    expect(availableSearchKinds({ ...f, listOwner: null })).toEqual([]);
  });
});

describe("shouldInterceptSearchKey", () => {
  const prefs = { enableEasyReading: true };
  test("文章列表按 / → 攔", () => {
    expect(shouldInterceptSearchKey({ key: "/", prefs, facts: articleList() })).toBe(true);
  });
  test.each([
    ["文章列表", articleList],
    ["看板列表", boardList],
    ["主功能表", mainMenu],
  ])("%s按 s（切看板）→ 攔", (_n, make) => {
    expect(shouldInterceptSearchKey({ key: "s", prefs, facts: make() })).toBe(true);
  });
  test("看板列表按 a／Z 不攔（那裡只有看板搜尋）", () => {
    expect(shouldInterceptSearchKey({ key: "a", prefs, facts: boardList() })).toBe(false);
    expect(shouldInterceptSearchKey({ key: "Z", prefs, facts: boardList() })).toBe(false);
  });
  test("其他畫面（非主功能表的選單等）按 s 不攔", () => {
    const f = { rowTexts: blank(), rows: ROWS, curY: 5, inputField: false };
    f.rowTexts[0] = "【分類看板】";
    expect(shouldInterceptSearchKey({ key: "s", prefs, facts: f })).toBe(false);
  });
  test.each([
    ["好讀關掉", { key: "/", prefs: { enableEasyReading: false }, facts: articleList() }],
    ["帶 Ctrl", { key: "a", ctrlKey: true, prefs, facts: articleList() }],
    ["帶 Alt", { key: "a", altKey: true, prefs, facts: articleList() }],
    ["看板列表的 /（是看板中文關鍵字，另一種 prompt）", { key: "/", prefs, facts: boardList() }],
    ["prompt 開著時打的 a 是內容", { key: "a", prefs, facts: articleList({ inputField: true }) }],
    ["非搜尋鍵", { key: "x", prefs, facts: articleList() }],
  ])("%s → 不攔", (_n, opts) => {
    expect(shouldInterceptSearchKey(opts)).toBe(false);
  });
});

describe("isSearchPromptFrame（pttbbs read.c#ask_filter_predicate 的字串）", () => {
  test.each([
    ["title", "搜尋標題: abc"],
    ["title", "增加條件 標題: "],
    ["author", "搜尋作者: "],
    ["author", "增加條件 作者: "],
    ["push", "搜尋推文數高於多少 (<0則搜噓文數) 的文章: "],
    ["push", "增加條件 推文數: "],
  ])("%s 認得「%s」", (kind, text) => {
    expect(isSearchPromptFrame(kind, promptFrame(23, text, 23))).toBe(true);
  });
  test("看板：第 1 列兩段式 prompt", () => {
    const f = promptFrame(1, "請輸入看板名稱(按空白鍵自動搜尋): ", 1);
    expect(isSearchPromptFrame("board", f)).toBe(true);
  });
  test("字對了但游標不在那一列 ⇒ 不算", () => {
    expect(isSearchPromptFrame("title", promptFrame(23, "搜尋標題: ", 5))).toBe(false);
  });
  test("跳號 prompt 不是搜尋 prompt", () => {
    expect(isSearchPromptFrame("title", promptFrame(23, " 跳至第幾項: ", 23))).toBe(false);
  });
});

describe("normalizeSearchText", () => {
  test("推文數只收非零整數（PTT 端 atoi==0 當取消）", () => {
    expect(normalizeSearchText("push", " 10 ")).toBe("10");
    expect(normalizeSearchText("push", "-5")).toBe("-5");
    expect(normalizeSearchText("push", "0")).toBe("");
    expect(normalizeSearchText("push", "abc")).toBe("");
  });
  test("看板名稱只收 ASCII（namecomplete 是 VGET_ASCII_ONLY）", () => {
    expect(normalizeSearchText("board", "C_Chat")).toBe("C_Chat");
    expect(normalizeSearchText("board", "八卦")).toBe("");
  });
  test("空白一律不送", () => {
    expect(normalizeSearchText("title", "   ")).toBe("");
  });
  // read.c#ask_filter_predicate 的 getdata 欄寬：推文數 7、作者 IDLEN+1(13)、標題
  // TTLEN(64)；vgetstring 最多收「欄寬 − 1」個 byte，多打的只會響 bell 被丟掉 ⇒
  // 送出去的條件跟使用者輸入的不一樣（-123456 → -12345）。超過就不送，讓彈窗擋下。
  test("超過 server 輸入欄寬的不送（推文數 6 字、作者 12 字、標題 63 bytes）", () => {
    expect(normalizeSearchText("push", "-12345")).toBe("-12345");
    expect(normalizeSearchText("push", "-123456")).toBe("");
    expect(normalizeSearchText("push", "123456")).toBe("123456");
    expect(normalizeSearchText("push", "1234567")).toBe("");
    expect(normalizeSearchText("author", "abcdefghijkl")).toBe("abcdefghijkl");
    expect(normalizeSearchText("author", "abcdefghijklm")).toBe("");
    // 標題按 Big5 byte 算：全形 2 bytes。
    expect(normalizeSearchText("title", "測".repeat(31) + "a")).toBe("測".repeat(31) + "a");
    expect(normalizeSearchText("title", "測".repeat(32))).toBe("");
  });
});

describe("buildSearchSteps", () => {
  test("兩步：搜尋鍵 → 關鍵字（Big5）＋Enter", () => {
    const steps = buildSearchSteps("title", "問卦");
    expect(steps.map((s) => s.kind)).toEqual(["search-open", "search-submit"]);
    expect(steps[0].keys).toBe("/");
    // 問卦 的 Big5，不是 UTF-16 原字
    expect(steps[1].keys).toBe("\xb0\xdd\xa8\xf6\r");
  });
  // 列表好讀的落地即回好讀拿第二步的落地幀判落點：打字回顯那一幀 prompt 還在，
  // 把它當落地就會在 prompt 上收尾（認不出 ⇒ 白白切原生）。
  test("第二步的落地＝prompt 消失（結果列表／找不到的 vmsg）；回顯幀不算", () => {
    const steps = buildSearchSteps("title", "abc");
    expect(steps[1].expect(null, promptFrame(23, "搜尋標題: abc", 23))).toBe(false);
    expect(steps[1].expect(null, articleList())).toBe(true);
    expect(
      steps[1].expect(null, promptFrame(23, "找不到符合條件的文章。 請按任意鍵繼續", 23)),
    ).toBe(true);
    const board = buildSearchSteps("board", "C_Chat");
    expect(
      board[1].expect(null, promptFrame(1, "請輸入看板名稱(按空白鍵自動搜尋): C_Chat", 1)),
    ).toBe(false);
    expect(board[1].expect(null, articleList())).toBe(true);
  });
  test.each([
    ["author", "a"],
    ["push", "Z"],
    ["board", "s"],
  ])("%s 用 %s 開 prompt", (kind, key) => {
    expect(buildSearchSteps(kind, "10")[0].keys).toBe(key);
  });
  test("沒有可送的內容 ⇒ null", () => {
    expect(buildSearchSteps("push", "0")).toBeNull();
  });
});

describe("submitSearch（原生：共用 CommandQueue）", () => {
  function nativeCore(makeQueue = (opts) => new CommandQueue({ line: stillLine(), ...opts })) {
    const sent = [];
    const queue = makeQueue({ send: (d) => sent.push(d) });
    return { core: { commandQueue: queue, pttLine: stillLine(), activeListSession: () => null }, queue, sent };
  }

  function atMain(core) {
    const frame = mainMenu();
    Object.assign(core, {
      connectedUrl: { easyReadingSupported: true },
      buf: {
        rows: ROWS, cols: 80, pageState: 1,
        getRowText: row => frame.rowTexts[row],
        isCursorOnInputField: () => frame.inputField,
        get cur_y() { return frame.curY; }
      }
    });
    return frame;
  }

  function atSearchResults(core, filters, footer = ' 系列文章 [←]離開 [→]閱讀') {
    const frame = articleList({ listOwner: 'article-list', curY: 5, curX: 0 });
    frame.rowTexts[23] = footer;
    core.listSession = {
      state: 'active',
      readingPosition: () => ({ board: 'Test', mode: 'select' })
    };
    core.buf = {
      rows: ROWS, cols: 80, pageState: 2,
      listRenderMode: 'buffer', listRenderOwner: 'article-list',
      getRowText: row => frame.rowTexts[row],
      isCursorOnInputField: () => false,
      get cur_y() { return frame.curY; }
    };
    const context = { board: 'Test', filters };
    recordSearchResults(core, context);
    return context;
  }

  const distinctTitleFilters = count =>
    Array.from({ length: count }, (_, index) => ({ kind: 'title', value: `term${index}` }));

  test('eight known distinct conditions refuse a new condition locally and preserve verified results', () => {
    const { core, sent } = nativeCore();
    const context = atSearchResults(core, distinctTitleFilters(8));
    const onFail = vi.fn();

    expect(submitSearch(core, 'author', 'reader', { onFail })).toBe(true);

    expect(onFail).toHaveBeenCalledWith('search-limit');
    expect(sent).toEqual([]);
    expect(core.searchInFlight).toBeFalsy();
    expect(readSearchResultsContext(core, 'Test')).toEqual(context);
  });

  test('eight displayed conditions with exact duplicates still open another search', () => {
    const { core, queue, sent } = nativeCore();
    const filters = [
      ...distinctTitleFilters(4),
      { kind: 'title', value: 'term0' },
      { kind: 'title', value: 'term1' },
      { kind: 'title', value: 'term0' },
      { kind: 'title', value: 'term1' }
    ];
    atSearchResults(core, filters);

    expect(submitSearch(core, 'author', 'reader')).toBe(true);

    expect(sent).toEqual(['a\f']);
    expect(core.searchInFlight).toBe(true);
    queue.flush();
  });

  test('eight distinct conditions refuse even an already-used proposal before opening', () => {
    const { core, sent } = nativeCore();
    atSearchResults(core, distinctTitleFilters(8));
    const onFail = vi.fn();

    expect(submitSearch(core, 'title', 'term0', { onFail })).toBe(true);

    expect(onFail).toHaveBeenCalledWith('search-limit');
    expect(sent).toEqual([]);
    expect(core.searchInFlight).toBeFalsy();
  });

  test.each(['文章列表', '文章選讀', '文摘列表'])(
    'a stale same-board query does not refuse search on the %s footer',
    caption => {
      const { core, queue, sent } = nativeCore();
      atSearchResults(core, distinctTitleFilters(8), ` ${caption} [←]離開 [→]閱讀`);

      expect(submitSearch(core, 'author', 'reader')).toBe(true);

      expect(sent).toEqual(['a\f']);
      queue.flush();
    }
  );

  test('a known board on the main menu sends one batch and waits for its verified destination', () => {
    const { core, queue, sent } = nativeCore(countedQueue);
    // PTT drew these before it read the batch's last keys.
    const onTheWay = frame => queue.onSettle(queue.pttShows({ late: true }), frame);
    atMain(core);
    const onDone = vi.fn();
    expect(submitSearch(core, 'board', 'Test', { knownBoard: true, onDone })).toBe(true);
    expect(sent).toEqual(['sTest\r`\f']);
    onTheWay(promptFrame(1, '請輸入看板名稱(按空白鍵自動搜尋): Test', 1));
    onTheWay(mainMenu());
    expect(onDone).not.toHaveBeenCalled();
    const target = articleList({ row0Reversed: true, row2Reversed: true });
    target.rowTexts[2] = '  編號    日 期 作  者       文  章  標  題';
    target.rowTexts[5] = '  101  1  9/01 reader       □ [Talk] Test';
    const other = { ...target, rowTexts: target.rowTexts.slice() };
    other.rowTexts[0] = '【板主:none】看板《Other》';
    onTheWay(other);
    expect(onDone).not.toHaveBeenCalled();
    queue.onSettle(queue.pttShows(), target);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(core.searchInFlight).toBe(false);
  });

  test('a known-board batch releases the queue for an identified multi-page board note', () => {
    const { core, queue, sent } = nativeCore();
    atMain(core);
    const onDone = vi.fn();
    submitSearch(core, 'board', 'Test', { knownBoard: true, onDone });
    const notice = { rowTexts: blank(), rows: ROWS, curX: 79, curY: ROWS - 1 };
    notice.rowTexts[0] = 'Board notice';
    queue.onSettle(null, notice);
    expect(sent).toEqual(['sTest\r`\f']);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(queue.idle).toBe(true);
    expect(core.searchInFlight).toBe(false);
  });

  test.each(['not-known', 'easy-reading-off', 'unsupported', 'other-screen', 'input-field', 'unsafe-name'])
    ('%s keeps the ordinary prompt-verified search', reason => {
      const { core, queue, sent } = nativeCore();
      const frame = atMain(core);
      if (reason === 'easy-reading-off') writeValues({ enableEasyReading: false });
      if (reason === 'unsupported') core.connectedUrl.easyReadingSupported = false;
      if (reason === 'other-screen') frame.rowTexts[0] = '【分類看板】';
      if (reason === 'input-field') frame.inputField = true;
      submitSearch(core, 'board', reason === 'unsafe-name' ? 'Test`' : 'Test', { knownBoard: reason !== 'not-known' });
      expect(sent).toEqual(['s\f']);
      queue.flush();
    });

  test('a busy queue never receives a prebuilt known-board batch', () => {
    const { core, queue, sent } = nativeCore();
    atMain(core);
    queue.enqueue({ keys: 'Q', expect: () => true });
    submitSearch(core, 'board', 'Test', { knownBoard: true });
    queue.onSettle(null, mainMenu());
    expect(sent).toEqual(['Q', 's\f']);
    queue.flush();
  });

  test('an existing list owner keeps its ordinary two-step search transaction', () => {
    const { core } = nativeCore();
    atMain(core);
    const owner = { state: 'active', _beginPassthroughBytes: vi.fn() };
    core.activeListSession = () => owner;
    submitSearch(core, 'board', 'Test', { knownBoard: true });
    const steps = owner._beginPassthroughBytes.mock.calls[0][0];
    expect(steps.map(step => step.kind)).toEqual(['search-open', 'search-submit']);
    steps[0].onFlushed();
    expect(core.searchInFlight).toBe(false);
  });

  test('an unknown batch response fails without repeating the navigation', () => {
    const { core, queue, sent } = nativeCore();
    atMain(core);
    const onFail = vi.fn();
    submitSearch(core, 'board', 'Test', { knownBoard: true, onFail });
    queue.onSettle(null, mainMenu());
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['sTest\r`\f']);
    expect(queue.idle).toBe(true);
    expect(core.searchInFlight).toBe(false);
  });

  test('a partial repaint cannot complete a new condition or leave only its preceding query saved', () => {
    const { core, queue } = nativeCore();
    let current = articleList();
    core.buf = {
      rows: ROWS, cols: 80, pageState: 2,
      getRowText: row => current.rowTexts[row],
      isCursorOnInputField: () => current.inputField,
      get cur_y() { return current.curY; }
    };
    core.listSession = { state: 'active', readingPosition: () => ({ board: 'Test', mode: 'select' }) };
    const settle = frame => { current = frame; queue.onSettle(null, frame); };
    for (const [index, kind, value, prompt] of [
      [0, 'title', 'topic', '搜尋標題: '],
      [1, 'author', 'alice', '增加條件 作者: ']
    ]) {
      // A background number jump may blank the terminal header, while the
      // buffered list and its board identity remain visible to the reader.
      if (index === 1) current.rowTexts[0] = '';
      submitSearch(core, kind, value);
      const input = articleList({ curY: 23, inputField: true });
      input.rowTexts[23] = prompt;
      settle(input);
      const partial = articleList();
      partial.rowTexts[23] = '';
      settle(partial);
      expect(core.searchInFlight).toBe(true);
      expect(readSearchResultsContext(core)?.filters.length || 0).toBe(index);
      const unparked = articleList({ curX: 60, curY: 23 });
      unparked.rowTexts[23] = ' 系列文章 [←]離開 [→]閱讀';
      settle(unparked);
      expect(core.searchInFlight).toBe(true);
      const results = articleList();
      results.rowTexts[23] = ' 系列文章 [←]離開 [→]閱讀';
      settle(results);
      expect(core.searchInFlight).toBe(false);
      expect(readSearchResultsContext(core).filters).toHaveLength(index + 1);
    }
    expect(readSearchResultsContext(core).filters).toEqual([
      { kind: 'title', value: 'topic' }, { kind: 'author', value: 'alice' }
    ]);
  });

  // A Back while the board's page loads leaves the open (#452): the batch is
  // on the wire already, so PTT's answer to it settles the open.
  describe("a known-board batch the reader left by Back (#452)", () => {
    const leftOpen = () => {
      const open = new OpenOwner(PAGE.ARTICLE_LIST);
      expect(open.abandon()).toBe(true);
      return open;
    };

    test("an answer never recognized fails the open, with no notice of its own and no key guessed", () => {
      const { core, queue, sent } = nativeCore();
      atMain(core);
      const onFail = vi.fn();
      const open = new OpenOwner(PAGE.ARTICLE_LIST);
      submitSearch(core, 'board', 'Test', { knownBoard: true, open, onFail });
      open.abandon();
      queue.onSettle(null, mainMenu());
      expect(open.result).toEqual({ on: 'failed' });
      expect(onFail).not.toHaveBeenCalled();
      expect(sent).toEqual(['sTest\r`\f']);
      expect(core.searchInFlight).toBe(false);
    });

    test("a batch another owner drops fails the open", () => {
      const { core, queue } = nativeCore();
      atMain(core);
      const open = leftOpen();
      const onFail = vi.fn();
      submitSearch(core, 'board', 'Test', { knownBoard: true, open, onFail });
      queue.flush();
      expect(open.result).toEqual({ on: 'failed' });
      expect(onFail).not.toHaveBeenCalled();
      expect(core.searchInFlight).toBe(false);
    });

    test("the board's answer leaves the open to the page that presents it", () => {
      const { core, queue } = nativeCore();
      atMain(core);
      const open = leftOpen();
      const onDone = vi.fn();
      submitSearch(core, 'board', 'Test', { knownBoard: true, open, onDone });
      const target = articleList({ row0Reversed: true, row2Reversed: true });
      target.rowTexts[2] = '  編號    日 期 作  者       文  章  標  題';
      target.rowTexts[5] = '  101  1  9/01 reader       □ [Talk] Test';
      queue.onSettle(null, target);
      expect(onDone).toHaveBeenCalledTimes(1);
      // Settled by article_gestures once easy reading presents the list.
      expect(open.pending).toBe(true);
    });

    test("an open no Back left still says it failed", () => {
      const { core, queue } = nativeCore();
      atMain(core);
      const open = new OpenOwner(PAGE.ARTICLE_LIST);
      const onFail = vi.fn();
      submitSearch(core, 'board', 'Test', { knownBoard: true, open, onFail });
      queue.onSettle(null, mainMenu());
      expect(onFail).toHaveBeenCalledTimes(1);
      expect(open.result).toBe(null);
    });
  });

  test("prompt 出現後才送關鍵字", () => {
    const { core, queue, sent } = nativeCore(countedQueue);
    expect(submitSearch(core, "author", "someone")).toBe(true);
    expect(sent).toEqual(["a\f"]);
    // 中間有一幀不是 prompt（例如列表重繪）：關鍵字不可以出去
    queue.onSettle(queue.pttShows({ late: true }), articleList());
    expect(sent).toEqual(["a\f"]);
    queue.onSettle(queue.pttShows(), promptFrame(23, "搜尋作者: ", 23));
    expect(sent).toEqual(["a\f", "someone\r"]);
    queue.flush();
  });

  test("prompt 沒出現⇒ 關鍵字絕不送、回報失敗", () => {
    const { core, queue, sent } = nativeCore();
    const onFail = vi.fn();
    submitSearch(core, "push", "10", { onFail });
    queue.onSettle(null, articleList());
    expect(sent).toEqual(["Z\f"]);
    expect(onFail).toHaveBeenCalled();
  });
});

// REGRESSION（live 錄製檔：`/\f` → End → `\r` 插隊，關鍵字沒送）：兩步在途時
// serialized_op_gate 必須擋住使用者的鍵；任一終局都要解除（漏一條＝永久吞鍵）。
describe("searchInFlight（序列化操作閘門）", () => {
  function nativeCore() {
    const sent = [];
    const queue = new CommandQueue({ line: stillLine(), send: (d) => sent.push(d) });
    return { core: { commandQueue: queue, pttLine: stillLine(), activeListSession: () => null }, queue, sent };
  }

  test("送出後到第二步收尾之間，閘門回提示；收尾後解除", () => {
    const { core, queue } = nativeCore();
    submitSearch(core, "title", "abc");
    expect(serializedOpHint(core)).toBe("搜尋中，請稍候…");
    queue.onSettle(null, promptFrame(23, "搜尋標題: ", 23));
    expect(serializedOpHint(core)).toBe("搜尋中，請稍候…"); // 關鍵字剛上線
    queue.onSettle(null, articleList());
    expect(core.searchInFlight).toBe(false);
    expect(serializedOpHint(core)).toBeNull();
  });

  test("prompt 沒出現（失敗）⇒ 解除", () => {
    const { core, queue } = nativeCore();
    submitSearch(core, "title", "abc", { onFail: vi.fn() });
    queue.onSettle(null, articleList());
    expect(core.searchInFlight).toBe(false);
  });

  test("被 flush（例如離開畫面）⇒ 解除", () => {
    const { core, queue } = nativeCore();
    submitSearch(core, "title", "abc");
    queue.flush();
    expect(core.searchInFlight).toBe(false);
  });

  test.each(['native', 'list'])('%s cancellation clears the flag and notifies the operation owner', mode => {
    const { core, queue } = nativeCore();
    let submitted;
    if (mode === 'list') core.activeListSession = () => ({
      state: 'active',
      _beginPassthroughBytes: steps => { submitted = steps; },
    });
    const onFlushed = vi.fn(() => expect(core.homeFavFetchInFlight).toBe(false));
    submitSerializedSteps(core, [{
      keys: '\x1af', kind: 'home-fav-open', expect: () => false, onFlushed,
    }], { flag: 'homeFavFetchInFlight' });
    expect(core.homeFavFetchInFlight).toBe(true);
    if (mode === 'list') submitted[0].onFlushed();
    else queue.flush();
    expect(core.homeFavFetchInFlight).toBe(false);
    expect(onFlushed).toHaveBeenCalledTimes(1);
  });

  test("PTT 一直有回就一直擋著鍵；沒有指令在途又安靜了才解除", () => {
    vi.useFakeTimers();
    try {
      const queue = { enqueue: vi.fn(), idle: false };
      const core = { commandQueue: queue, pttLine: new PttLine(), activeListSession: () => null };
      submitSearch(core, "title", "abc");
      pttAnswers(core.pttLine, 20000);
      expect(core.searchInFlight).toBe(true);
      vi.advanceTimersByTime(SILENCE_MS);
      expect(core.searchInFlight).toBe(true);
      queue.idle = true;
      vi.advanceTimersByTime(SILENCE_MS);
      expect(core.searchInFlight).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("沒送出（session 忙）⇒ 不立旗標", () => {
    const core = {
      commandQueue: {},
      activeListSession: () => ({ state: "opening", _beginPassthroughBytes: vi.fn() }),
    };
    submitSearch(core, "title", "abc");
    expect(core.searchInFlight).toBeFalsy();
  });
});

describe("submitSearch（列表 session 接管中）", () => {
  test("交給 session 的多步 passthrough，不直接碰佇列", () => {
    const session = { state: "active", _beginPassthroughBytes: vi.fn() };
    const queue = { enqueue: vi.fn() };
    const ok = submitSearch(
      { commandQueue: queue, pttLine: stillLine(), activeListSession: () => session },
      "title",
      "abc",
    );
    expect(ok).toBe(true);
    expect(queue.enqueue).not.toHaveBeenCalled();
    const [steps, opts] = session._beginPassthroughBytes.mock.calls[0];
    expect(steps.map((s) => s.keys)).toEqual(["/", "abc\r"]);
    expect(opts.kind).toBe("search");
    // 凍結交易、結果一落地就回好讀；少了它就是「切原生 → 空等靜置探針 → 切回」。
    expect(opts.resumeOnLanding).toBe(true);
  });
  test("session 正在開文 ⇒ 回 false（呼叫端提示），不送", () => {
    const session = { state: "opening", _beginPassthroughBytes: vi.fn() };
    expect(
      submitSearch({ commandQueue: {}, activeListSession: () => session }, "title", "abc"),
    ).toBe(false);
    expect(session._beginPassthroughBytes).not.toHaveBeenCalled();
  });
});

// PTT lost on a search made on a list (#446): the list it was made on stays the
// reader's page (NavigationStack.keepLost) and says what did not finish.
describe("a search PTT is lost on, made on an easy-reading list", () => {
  beforeAll(() => setupI18n());

  function listCore({ keeps = true, lost = false } = {}) {
    const page = { layer: {} };
    const session = { state: "active", _beginPassthroughBytes: vi.fn() };
    const navigationStack = {
      pending: page,
      captureSearch: vi.fn(() => page), captureSearched: vi.fn(() => page), searchEnded: vi.fn(), dropPending: vi.fn(),
      holdsShortcutResults: () => false, keepsLost: () => lost, remember: vi.fn(() => true)
    };
    const keepLost = vi.fn(() => keeps);
    const core = {
      mobile: true, conn: { isConnected: true }, commandQueue: { idle: true }, pttLine: stillLine(),
      activeListSession: () => session, navigationStack, articleGestures: { keepLost }
    };
    return { core, page, keepLost, navigationStack, steps: () => session._beginPassthroughBytes.mock.calls[0][0] };
  }

  test("a title search: the list stays, with its message, and the caller says nothing", () => {
    const { core, page, keepLost, steps } = listCore();
    const onFail = vi.fn();
    submitSearch(core, "title", "abc", { onFail });
    steps()[0].onFail("timeout");
    expect(keepLost).toHaveBeenCalledTimes(1);
    const [left, notice] = keepLost.mock.calls[0];
    expect(left).toBe(page);
    expect(notice(true)).toBe(i18n("searchModal_unanswered"));
    expect(notice(false)).toBe(i18n("searchModal_unfinished"));
    expect(onFail).not.toHaveBeenCalled();
    expect(core.searchInFlight).toBe(false);
  });

  test("a title search PTT answers with another screen is no lost PTT: the caller tells", () => {
    const { core, page, keepLost, navigationStack, steps } = listCore();
    const onFail = vi.fn();
    submitSearch(core, "title", "abc", { onFail });
    steps()[0].onFail("miss");
    expect(keepLost).not.toHaveBeenCalled();
    expect(navigationStack.searchEnded).toHaveBeenCalledWith(page, false);
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  test("a list that cannot stay: the caller tells", () => {
    const { core, steps } = listCore({ keeps: false });
    const onFail = vi.fn();
    submitSearch(core, "title", "abc", { onFail });
    steps()[0].onFail("timeout");
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  test.each([true, false])("PTT silent once the words are sent: the list stays (%s), nothing says the words were not sent", keeps => {
    const { core, page, keepLost, navigationStack, steps } = listCore({ keeps });
    const onFail = vi.fn();
    submitSearch(core, "title", "abc", { onFail });
    steps()[1].onFail("timeout");
    expect(keepLost.mock.calls[0][0]).toBe(page);
    expect(navigationStack.searchEnded).toHaveBeenCalledWith(page, false);
    expect(onFail).not.toHaveBeenCalled();
  });

  test("a board search: the list stays, naming the board, before PTT's screen is let go", () => {
    const { core, page, keepLost, steps } = listCore();
    core.view = { redraw: vi.fn(() => expect(keepLost).toHaveBeenCalled()) };
    const onFail = vi.fn();
    submitSearch(core, "board", "Other", { onFail });
    steps()[0].onFail("timeout");
    const [left, notice] = keepLost.mock.calls[0];
    expect(left).toBe(page);
    expect(notice(true)).toBe(i18n("searchModal_boardUnanswered").replace("{0}", "Other"));
    expect(notice(false)).toBe(i18n("searchModal_boardFailed").replace("{0}", "Other"));
    expect(onFail).not.toHaveBeenCalled();
    expect(core.boardSearchHold).toBeFalsy();
  });

  test("a search on a kept list waits until PTT is back at it", () => {
    const { core, navigationStack, steps } = listCore({ lost: true });
    expect(submitSearch(core, "title", "abc")).toBe(true);
    expect(core.searchInFlight).toBeFalsy();
    navigationStack.keepsLost = () => false;
    navigationStack.remember.mock.calls[0][0].run();
    expect(steps().map(step => step.keys)).toEqual(["/", "abc\r"]);
  });
});

describe("看板列表 session 的多步 passthrough（s → 等 prompt → 板名）", () => {
  test("第二步只在第一步 expect 成立後才排；kind 帶 brd- 前綴（佇列所有權）", () => {
    const sent = [];
    const queue = countedQueue({ send: (d) => sent.push(d) });
    const ctx = {
      state: "active",
      _selectedNum: null,
      _queue: queue,
      _view: {},
      _enterNative: vi.fn(),
      _enqueuePassthroughStep: BoardListSession.prototype._enqueuePassthroughStep,
    };
    BoardListSession.prototype._beginPassthroughBytes.call(
      ctx,
      buildSearchSteps("board", "C_Chat"),
      { kind: "search", hint: null },
    );
    expect(sent).toEqual(["s\f"]);
    expect(queue.inFlightKind).toBe("brd-search-open");
    queue.onSettle(queue.pttShows({ late: true }), boardList()); // 還不是 prompt
    expect(sent).toEqual(["s\f"]);
    queue.onSettle(queue.pttShows(), promptFrame(1, "請輸入看板名稱(按空白鍵自動搜尋): ", 1));
    expect(sent).toEqual(["s\f", "C_Chat\r\f"]);
    expect(queue.inFlightKind).toBe("brd-search-submit");
  });
});

describe("tryOpenSearchModal", () => {
  function coreOnArticleList(opens) {
    const f = articleList();
    return {
      buf: {
        rows: ROWS,
        cols: 80,
        cur_x: 0,
        cur_y: 5,
        getRowText: (r) => f.rowTexts[r],
        isCursorOnInputField: () => false,
        listRenderMode: "native",
      },
      openSearchModal: vi.fn(() => opens),
    };
  }
  test("預設 pref 開著：文章列表按 a → 開彈窗（種類 author）", () => {
    const core = coreOnArticleList(true);
    expect(tryOpenSearchModal(core, "a", { ctrlKey: false })).toBe(true);
    expect(core.openSearchModal).toHaveBeenCalledWith("author");
  });
  test("openSearchModal 沒開成 ⇒ 回 false（不准吞鍵）", () => {
    const core = coreOnArticleList(undefined);
    expect(tryOpenSearchModal(core, "/", null)).toBe(false);
  });
  test("easy reading off ⇒ never asks (PTT's own prompt)", () => {
    writeValues({ ...readValuesWithDefault(), enableEasyReading: false });
    const core = coreOnArticleList(true);
    expect(tryOpenSearchModal(core, "/", null)).toBe(false);
    expect(core.openSearchModal).not.toHaveBeenCalled();
  });
});
