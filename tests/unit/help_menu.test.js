// 說明選單好讀（src/js/help_menu.js）。鎖的是：
//   - 指紋：row 0「操作說明 (Help)」＋ row 1 欄位列 ＋ 底列 caption「操作說明」；任一失配 ⇒
//     不是說明選單（認不出 ⇒ 原生）；項目列任一解析不了 ⇒ 整張不認；
//   - 好讀開著且起點是第 1 頁 ⇒ 開彈窗並自動 PgDn 補頁（一次一個在途），合併成一份清單；
//   - 點第 t 項 ⇒ Home → PgDn×⌊t/每頁⌋ → ↓×餘數 → Enter（與游標在哪無關）；
//   - 離開＝q、小天使＝h；送出之後的說明幀不再彈；頁數變了 ⇒ 這一次交還原生；
//   - 好讀關著 ⇒ 一個鍵都不送。
// 實錄：使用者錄製檔 2026-10-18（我的最愛按 h，80×28，兩頁）——好讀模式沒接手。
import {
  parseHelpMenuScreen,
  parseHelpItemRow,
  splitHelpKeys,
  helpSelectKeys,
  mergeHelpPages,
  HelpMenuController,
  helpMenuPopupEnabled,
  KEY_HOME,
  KEY_PGDN,
  KEY_DOWN,
  HOLD_TIMEOUT_MS,
  helpItemKey,
} from "../../src/js/help_menu";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { setupI18n, i18n } from "../../src/js/i18n";
import { STEP_MAX_MS } from "../../src/js/command_queue";
import { boardEntryArms } from "../../src/js/board_note_skip";
import { DEFAULT_PREFS } from "../../src/js/pref_storage";
import { HELP_FAV_PAGE1, HELP_FAV_PAGE2 } from "./fixtures/help_menu_rows";

// The same help menu after the terminal's row count changed: PTT paginates it
// anew, so the pages gathered no longer line up (help_menu.js, "resized").
const resized = () => ({ ...parseHelpMenuScreen(HELP_FAV_PAGE1), totalPages: 3 });

const BOARD_LIST = [
  "【看板列表】                     批踢踢實業坊                    看板《EZsoft》",
  "[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁",
  "   編號   看  板       類別   中   文   敘   述                 … 板   主",
  ">     1   Android      系統 ◎[Android] 請盡量加上文章[分類]     3 albb0920",
  ...Array.from({ length: 23 }, () => ""),
  " 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置 (v)已讀/未讀    (h)說明",
];

describe("parseHelpMenuScreen（實錄畫面）", () => {
  test("第 1 頁：caption、頁碼、小天使、25 項、游標在第一項", () => {
    const p = parseHelpMenuScreen(HELP_FAV_PAGE1);
    expect(p).not.toBeNull();
    expect(p.caption).toBe("我的最愛");
    expect(p.page).toBe(1);
    expect(p.totalPages).toBe(2);
    expect(p.angel).toBe(true);
    expect(p.items).toHaveLength(25);
    expect(p.cursorIndex).toBe(0);
    expect(p.items[0]).toEqual({ keysText: "h/H", keys: ["h", "H"], label: "說明", help: "顯示操作說明" });
    // 名稱裡有括號、說明裡有頓號
    expect(p.items.find((i) => i.keysText === "→/Enter/r/l")).toMatchObject({
      label: "進入",
      help: "進入選取的看板或目錄",
    });
    // 只有鍵沒有名稱
    expect(p.items.find((i) => i.keysText === "m/z")).toMatchObject({
      label: "",
      help: "將看板加入或移出最愛",
    });
  });

  test("第 2 頁：10 項，空白列之後是 footer", () => {
    const p = parseHelpMenuScreen(HELP_FAV_PAGE2);
    expect(p.page).toBe(2);
    expect(p.items).toHaveLength(10);
    expect(p.items.find((i) => i.keysText === "^Z")).toMatchObject({
      label: "隨處切換(ZA)",
      help: "快速切換到文章列表、分類、信箱、使用者名單等",
    });
  });

  test("看板列表不是說明選單", () => {
    expect(parseHelpMenuScreen(BOARD_LIST)).toBeNull();
  });

  // 突變矩陣：真實畫面 × 逐一破壞指紋要素 ⇒ 一律不認（認不出 ⇒ 原生）。
  const mutate = (rows, i, text) => rows.map((r, j) => (j === i ? text : r));
  const last = HELP_FAV_PAGE1.length - 1;
  test.each([
    ["row 0 少了「操作說明 (Help)」", mutate(HELP_FAV_PAGE1, 0, "【我的最愛】                    批踢踢實業坊")],
    ["row 1 欄位列不對", mutate(HELP_FAV_PAGE1, 1, "  按鍵                          說明")],
    ["底列不是說明 footer", mutate(HELP_FAV_PAGE1, last, " 我的最愛  (a)增加看板 (h)說明")],
    ["項目列不是 (鍵) 形狀", mutate(HELP_FAV_PAGE1, 5, "  這不是說明項")],
    ["空白列之後又有內容", mutate(HELP_FAV_PAGE2, 20, "  (x) 多出來的        說明")],
    ["頁碼超過總頁數", mutate(HELP_FAV_PAGE1, last, " 操作說明  [第 3/2 頁] (Enter)執行  (q/←)離開")],
  ])("%s", (_name, rows) => {
    expect(parseHelpMenuScreen(rows)).toBeNull();
  });

  test("單頁（沒有頁碼、沒有小天使）", () => {
    const rows = [
      "【文章閱讀】                    操作說明 (Help)",
      "  按鍵 / 標籤                   功能說明",
      "> (q/←) 離開                  回到列表",
      "  (/) 搜尋                      搜尋字串",
      "",
      " 操作說明 (↑)上移 (↓)下移 (Enter)執行                                (q/←)離開",
    ];
    const p = parseHelpMenuScreen(rows);
    expect(p).toMatchObject({ caption: "文章閱讀", page: 1, totalPages: 1, angel: false });
    expect(p.items.map((i) => i.keys)).toEqual([["q", "←"], ["/"]]);
  });
});

describe("小工具", () => {
  test("splitHelpKeys：`/` 鍵本身", () => {
    expect(splitHelpKeys("/")).toEqual(["/"]);
    expect(splitHelpKeys("a//")).toEqual(["a", "/"]);
    expect(splitHelpKeys("PgUp/P/b/^B")).toEqual(["PgUp", "P", "b", "^B"]);
  });

  test("parseHelpItemRow：游標記號", () => {
    expect(parseHelpItemRow("> (h/H) 說明                    顯示操作說明").cursor).toBe(true);
    expect(parseHelpItemRow("  (h/H) 說明                    顯示操作說明").cursor).toBe(false);
    expect(parseHelpItemRow("  沒有括號")).toBeNull();
  });

  test("helpSelectKeys：Home → PgDn → ↓ → Enter", () => {
    expect(helpSelectKeys(0, 0, 1)).toBe(KEY_HOME + "\r");
    expect(helpSelectKeys(3, 0, 1)).toBe(KEY_HOME + KEY_DOWN.repeat(3) + "\r");
    expect(helpSelectKeys(27, 25, 2)).toBe(KEY_HOME + KEY_PGDN + KEY_DOWN.repeat(2) + "\r");
    expect(helpSelectKeys(25, 25, 2)).toBe(KEY_HOME + KEY_PGDN + "\r");
  });

  test("mergeHelpPages：依頁序、以身分去重、缺頁就停", () => {
    const a = { keysText: "a", label: "A", keys: ["a"], help: "" };
    const b = { keysText: "b", label: "B", keys: ["b"], help: "" };
    const c = { keysText: "c", label: "C", keys: ["c"], help: "" };
    expect(mergeHelpPages(new Map([[1, [a, b]], [2, [b, c]]]), 2)).toEqual([a, b, c]);
    expect(mergeHelpPages(new Map([[2, [c]]]), 2)).toEqual([]);
  });
});

beforeAll(() => setupI18n());

// The controller's clock is the line's: every wait runs on fake time.
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// 假 TermBuf：只需要 addEventListener（控制器在建構時掛 settle）；畫面由 noteScreen 直餵。
function makeController(opts = {}) {
  const sent = [];
  const line = new PttLine();
  const core = { pttLine: line, commandQueue: { inFlightKind: opts.busy ? "brd-native-key" : null } };
  const ctrl = new HelpMenuController(core, { addEventListener() {} }, {
    send: (b) => sent.push(b),
    enabled: () => opts.enabled !== false,
  });
  const changes = [];
  ctrl.onChange = (s) => changes.push(s);
  // Runs what is due within `ms`: a retry of a busy queue, a kept pick.
  const fire = (ms = 1000) => vi.advanceTimersByTime(ms);
  // PTT says nothing for `ms`.
  const silence = (ms = SILENCE_MS) => vi.advanceTimersByTime(ms);
  // PTT takes `ms`, then its bytes arrive and `rows` (null: the page's own
  // screen) settles.
  const answers = (ms, rows) => {
    vi.advanceTimersByTime(ms);
    line.noteReceived();
    ctrl.noteScreen(rows ? parseHelpMenuScreen(rows) : null);
  };
  return { ctrl, core, line, sent, changes, fire, silence, answers };
}

describe("HelpMenuController", () => {
  test("錄製檔流程：第 1 頁 ⇒ 開彈窗＋送 PgDn；第 2 頁 ⇒ 合併 35 項、不再送", () => {
    const { ctrl, sent, changes } = makeController();
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(ctrl.phase).toBe("open");
    expect(sent).toEqual([KEY_PGDN]);
    expect(changes.at(-1)).toMatchObject({ open: true, caption: "我的最愛", angel: true, loading: true });
    expect(changes.at(-1).items).toHaveLength(25);

    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    expect(sent).toEqual([KEY_PGDN]);
    const s = changes.at(-1);
    expect(s.loading).toBe(false);
    expect(s.items).toHaveLength(35);
    expect(s.items[25].keysText).toBe("↓/n/j");
  });

  test("點第 2 頁的「^U 線上使用者」⇒ Home＋PgDn＋↓×8＋Enter，之後的說明幀不再彈", () => {
    const { ctrl, sent, changes } = makeController();
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    const items = changes.at(-1).items;
    const idx = items.findIndex((i) => i.keysText === "^U");
    expect(idx).toBe(33);
    sent.length = 0;
    expect(ctrl.select(idx)).toBe(true);
    expect(sent).toEqual([KEY_HOME + KEY_PGDN + KEY_DOWN.repeat(8) + "\r"]);
    expect(changes.at(-1).open).toBe(false);
    // Home／PgDn 途中的說明幀
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(changes.at(-1).open).toBe(false);
    expect(sent).toHaveLength(1);
    // 離開說明選單 ⇒ 回到 idle，下一次 h 照常接手
    ctrl.noteScreen(null);
    expect(ctrl.phase).toBe("idle");
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(ctrl.phase).toBe("open");
  });

  test("離開＝q、小天使＝h", () => {
    const a = makeController();
    a.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    a.sent.length = 0;
    a.ctrl.close();
    expect(a.sent).toEqual(["q"]);
    const b = makeController();
    b.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    b.sent.length = 0;
    b.ctrl.callAngel();
    expect(b.sent).toEqual(["h"]);
  });

  test("頁數變了 ⇒ 這一次交還原生：收彈窗、不送鍵；直到離開都不再彈", () => {
    const { ctrl, sent, changes } = makeController();
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    sent.length = 0;
    ctrl.noteScreen(resized());
    expect(ctrl.phase).toBe("native");
    expect(sent).toEqual([]);
    expect(changes.at(-1).open).toBe(false);
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(ctrl.phase).toBe("native");
    expect(sent).toEqual([]);
    ctrl.noteScreen(null);
    expect(ctrl.phase).toBe("idle");
  });

  test("好讀關著 ⇒ 不接管、一個鍵都不送", () => {
    const { ctrl, sent, changes } = makeController({ enabled: false });
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(ctrl.phase).toBe("native");
    expect(sent).toEqual([]);
    expect(changes).toEqual([]);
  });

  test("第一張就不是第 1 頁 ⇒ 不接管", () => {
    const { ctrl, sent } = makeController();
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    expect(ctrl.phase).toBe("native");
    expect(sent).toEqual([]);
  });

  test("佇列有命令在途 ⇒ PgDn 延後，線路空了才送", () => {
    const { ctrl, core, sent, fire } = makeController({ busy: true });
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(ctrl.phase).toBe("open");
    expect(sent).toEqual([]);
    core.commandQueue.inFlightKind = null;
    fire();
    expect(sent).toEqual([KEY_PGDN]);
  });

  test("PgDn 沒回應 ⇒ 逾時後只列已拿到的頁，不重送", () => {
    const { ctrl, sent, changes, fire } = makeController();
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    fire(SILENCE_MS);
    expect(changes.at(-1)).toMatchObject({ open: true, loading: false });
    expect(changes.at(-1).items).toHaveLength(25);
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(sent).toEqual([KEY_PGDN]);
  });

  test("說明選單被別的畫面取代（server 端離開）⇒ 彈窗關掉", () => {
    const { ctrl, changes } = makeController();
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    ctrl.noteScreen(null);
    expect(ctrl.phase).toBe("idle");
    expect(changes.at(-1).open).toBe(false);
  });
});

describe("跳過進板畫面不被說明選單誤 arm", () => {
  // 錄製檔實錄：說明選單 row 0 是「【我的最愛】」，被當成看板列表；點 ^U 那一項送的
  // ↓×8＋⏎ 讓 boardNoteSkip arm 了（boardNoteSkip.arm @6924）。
  test("說明選單上的 ↓…⏎ 不 arm；看板列表上的 ⏎ 照舊 arm", () => {
    expect(boardEntryArms(HELP_FAV_PAGE1, KEY_DOWN.repeat(8) + "\r")).toBe(false);
    expect(boardEntryArms(HELP_FAV_PAGE1, "\r")).toBe(false);
    expect(boardEntryArms(BOARD_LIST, "\r")).toBe(true);
  });
});

describe("開關：好讀開關", () => {
  test("預設開 ⇒ 接管；好讀關 ⇒ 原生", () => {
    expect(helpMenuPopupEnabled(DEFAULT_PREFS)).toBe(true);
    expect(helpMenuPopupEnabled({ ...DEFAULT_PREFS, enableEasyReading: false })).toBe(false);
  });

  test("the controller reads the stored switch: easy reading off ⇒ sends nothing", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => JSON.stringify({ values: { enableEasyReading: false } }),
        setItem() {},
      },
    });
    try {
      const sent = [];
      const ctrl = new HelpMenuController({ commandQueue: {}, pttLine: new PttLine() }, { addEventListener() {} }, {
        send: (b) => sent.push(b),
      });
      ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
      expect(ctrl.phase).toBe("native");
      expect(sent).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// Help asked for from an easy-reading page: the page stays under the sheet
// (term_view holds PTT's help screens while `holding`).
describe("hold of the page under the sheet", () => {
  function held(opts) {
    const h = makeController(opts);
    h.ended = 0;
    h.core.view = { navigationEnded: () => h.ended++ };
    return h;
  }

  test("holds from the request until the help menu is closed and left", () => {
    const h = held();
    const ctrl = h.ctrl;
    ctrl.expect();
    expect(ctrl.holding).toBe(true);
    ctrl.noteScreen(null); // the old page settles once before the help screen
    expect(ctrl.holding).toBe(true);
    ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(ctrl.phase).toBe("open");
    h.silence(HOLD_TIMEOUT_MS); // the wait for the menu is over once it is open
    expect(ctrl.holding).toBe(true);
    ctrl.close();
    expect(ctrl.holding).toBe(true);
    ctrl.noteScreen(null); // PTT left the help menu
    expect(ctrl.phase).toBe("idle");
    expect(ctrl.holding).toBe(false);
  });

  test("left without running an item ⇒ the article list resumes at once; an item run leaves it to PTT", () => {
    // A closed sheet: the list keeps what it holds and is back before the
    // reading record's restore. Left from PTT's own help screen: the list is
    // read anew, after the restore was asked for.
    for (const [act, calls] of [
      [(c) => c.close(), ["resume:true", "restore"]],
      [(c) => c.noteScreen(resized()), ["restore", "resume:false"]],
      // A held visit lets go of PTT's help screen for a pick as well (#222):
      // the list is back the same way, and the key is typed on it afterwards.
      [(c) => c.select(10), ["resume:true", "restore"]],
    ]) {
      const h = held();
      const log = [];
      h.core.listSession = {
        resumeAfterHelp: (kept) => log.push("resume:" + kept),
        readingPosition: () => ({ kind: "list", board: "C_Chat", topNum: 10, scrollFrac: 0, cursorNum: 26 }),
        requestViewportRestore: () => log.push("restore"),
      };
      h.ctrl.expect(h.core.listSession);
      h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
      act(h.ctrl);
      h.ctrl.noteScreen(null);
      expect(log).toEqual(calls);
    }
  });

  test("the list that asked (the board list, #192) is the one given the frame back", () => {
    // Closed sheet ⇒ resume with the list kept, before the restore. Left some
    // other way while open ⇒ restore first, then resume without the list.
    for (const [act, calls] of [
      [(c) => c.close(), ["board:true", "restore"]],
      [() => {}, ["restore", "board:false"]],
    ]) {
      const h = held();
      const log = [];
      h.core.listSession = {
        resumeAfterHelp: (kept) => log.push("list:" + kept),
        readingPosition: () => null,
        requestViewportRestore: () => log.push("list-restore"),
      };
      const board = {
        state: "functionMode",
        resumeAfterHelp: (kept) => log.push("board:" + kept),
        readingPosition: () => ({ kind: "boardList", variant: "fav", topNum: 5, scrollFrac: 0, cursorNum: 7 }),
        requestViewportRestore: () => log.push("restore"),
      };
      h.core.boardListSession = board;
      h.ctrl.expect(board);
      h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
      act(h.ctrl);
      h.ctrl.noteScreen(null);
      expect(log).toEqual(calls);
    }
  });

  test("a request whose help menu never shows up is forgotten with the hold", () => {
    const h = held();
    const log = [];
    const board = { resumeAfterHelp: (kept) => log.push("board:" + kept) };
    h.ctrl.expect(board);
    h.silence(HOLD_TIMEOUT_MS);
    // A later help menu begun on PTT's own screen is nobody's request.
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(null);
    expect(log).toEqual([]);
  });

  test("no help menu in time ⇒ the hold ends and the held frame is drawn", () => {
    const h = held();
    h.ctrl.expect();
    h.silence(HOLD_TIMEOUT_MS);
    expect(h.ctrl.holding).toBe(false);
    expect(h.ended).toBe(1);
  });

  test("handing the visit to the native screen ends the hold", () => {
    const h = held();
    h.ctrl.expect();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(resized());
    expect(h.ctrl.phase).toBe("native");
    expect(h.ctrl.holding).toBe(false);
    expect(h.ended).toBe(1);
  });

  test("a help menu nobody asked for from easy reading is not held; popup off ⇒ no hold", () => {
    const a = held();
    a.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(a.ctrl.phase).toBe("open");
    expect(a.ctrl.holding).toBeFalsy();
    const b = held({ enabled: false });
    b.ctrl.expect();
    expect(b.ctrl.holding).toBeFalsy();
  });
});

// #222: a help menu asked from an easy-reading page lets go of PTT's help
// screen once its pages are read. `q` goes out behind the sheet, PTT is back on
// the page, and the sheet stays open over it, detached: a pick is the item's
// key handed to the page as if typed there, and closing sends nothing.
describe("the detached sheet (#222)", () => {
  function page(opts = {}) {
    const h = makeController(opts);
    h.log = [];
    h.keys = [];
    h.core.view = {
      navigationEnded: () => h.log.push("drawn"),
      sendKeyAsUser: (key, mods) => h.keys.push(mods && mods.ctrlKey ? "^" + key : key),
    };
    h.requester = {
      resumeAfterHelp: (kept) => h.log.push("resume:" + kept),
      wouldRefuse: opts.wouldRefuse || ((k) => k.key === "d"),
      readingPosition: () => null,
      requestViewportRestore: () => h.log.push("restore"),
    };
    h.ctrl.expect(h.requester);
    return h;
  }
  const itemIndex = (h, keysText) => h.changes.at(-1).items.findIndex((i) => i.keysText === keysText);

  test("all pages read ⇒ one q behind the sheet; PTT back on the page ⇒ detached, hold over, page resumed", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(h.sent).toEqual([KEY_PGDN]);
    expect(h.ctrl.phase).toBe("open");
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    expect(h.ctrl.phase).toBe("detaching");
    expect(h.changes.at(-1)).toMatchObject({ open: true, loading: false });
    expect(h.ctrl.holding).toBe(true);
    // PTT's help frames answering nothing in particular are not a second q.
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    h.ctrl.noteScreen(null);
    expect(h.ctrl.phase).toBe("detached");
    expect(h.ctrl.holding).toBe(false);
    expect(h.log).toEqual(["drawn", "resume:true"]);
    expect(h.changes.at(-1)).toMatchObject({ open: true, loading: false });
    expect(h.changes.at(-1).items).toHaveLength(35);
    // The page's own frames after that are not the help menu's business.
    h.ctrl.noteScreen(null);
    expect(h.ctrl.phase).toBe("detached");
  });

  test("a one-page help menu detaches at once", () => {
    const h = page();
    const single = { ...parseHelpMenuScreen(HELP_FAV_PAGE1), totalPages: 1 };
    h.ctrl.noteScreen(single);
    expect(h.sent).toEqual(["q"]);
    expect(h.ctrl.phase).toBe("detaching");
  });

  test("a page that never comes ⇒ the sheet lists what it has and detaches", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.silence();
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    expect(h.ctrl.phase).toBe("detaching");
  });

  test("closing the detached sheet sends nothing", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    h.ctrl.noteScreen(null);
    h.sent.length = 0;
    expect(h.ctrl.close()).toBe(true);
    expect(h.sent).toEqual([]);
    expect(h.keys).toEqual([]);
    expect(h.ctrl.phase).toBe("idle");
    expect(h.changes.at(-1).open).toBe(false);
  });

  test("a pick on the detached sheet is the item's key typed on the page; PTT's help screen gets nothing", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    h.ctrl.noteScreen(null);
    h.sent.length = 0;
    expect(h.ctrl.select(itemIndex(h, "→/Enter/r/l"))).toBe(true);
    expect(h.keys).toEqual(["ArrowRight"]);
    expect(h.sent).toEqual([]);
    expect(h.ctrl.phase).toBe("idle");
    expect(h.changes.at(-1).open).toBe(false);
  });

  test("a pick before the detach is kept, and typed only once PTT left its help screen and the page resumed", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    // Page 2 is still on its way: the sheet closes, the fetch stops, q goes out.
    expect(h.ctrl.select(itemIndex(h, "s"))).toBe(true);
    expect(h.changes.at(-1).open).toBe(false);
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    expect(h.keys).toEqual([]);
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2)); // the PgDn's answer
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    expect(h.keys).toEqual([]);
    h.ctrl.noteScreen(null);
    expect(h.log).toEqual(["drawn", "resume:true"]);
    expect(h.ctrl.phase).toBe("idle");
    expect(h.keys).toEqual([]); // after this settle's other listeners
    h.fire(0);
    expect(h.keys).toEqual(["s"]);
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
  });

  test("a pick made while q is on its way is kept the same way", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    expect(h.ctrl.select(itemIndex(h, "^U"))).toBe(true);
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    h.ctrl.noteScreen(null);
    h.fire(0);
    expect(h.keys).toEqual(["^u"]);
  });

  test("a kept pick is dropped when the visit falls back to the native screen", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.select(itemIndex(h, "s"));
    h.answers(STEP_MAX_MS, HELP_FAV_PAGE1); // still on the help screen
    expect(h.ctrl.phase).toBe("native");
    expect(h.ctrl.holding).toBe(false);
    h.ctrl.noteScreen(null);
    h.fire();
    expect(h.keys).toEqual([]);
  });

  test("closing before the detach hides the sheet and lets go of the help screen at once", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.close();
    expect(h.changes.at(-1).open).toBe(false);
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    h.ctrl.noteScreen(null);
    expect(h.ctrl.phase).toBe("idle");
    expect(h.log).toEqual(["drawn", "resume:true"]);
    h.fire();
    expect(h.keys).toEqual([]);
  });

  test("rows the page would refuse, the help item and the angel are unavailable", () => {
    const h = page();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    const s = h.changes.at(-1);
    const avail = (k) => s.items[itemIndex(h, k)].available;
    expect(avail("d")).toBe(false); // the page refuses it
    expect(avail("h/H")).toBe(false); // help again
    expect(avail("1-9")).toBe(false); // no single key to type
    expect(avail("s")).toBe(true);
    expect(avail("→/Enter/r/l")).toBe(true);
    expect(s.angel).toBe(false);
    h.ctrl.noteScreen(null);
    expect(h.ctrl.select(itemIndex(h, "d"))).toBe(false);
    expect(h.ctrl.callAngel()).toBe(false);
    expect(h.keys).toEqual([]);
    expect(h.ctrl.phase).toBe("detached");
  });

  test("the attached flow (nobody's request) keeps every row and the angel", () => {
    const h = makeController();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    const s = h.changes.at(-1);
    expect(s.items.every((i) => i.available)).toBe(true);
    expect(s.angel).toBe(true);
    expect(h.sent).toEqual([KEY_PGDN]);
    expect(h.ctrl.phase).toBe("open");
  });

  test("helpItemKey: the first key the page keeps, as the key a reader types", () => {
    const key = (keysText, refuses) => helpItemKey({ keys: splitHelpKeys(keysText) }, refuses);
    expect(key("→/Enter/r/l")).toEqual({ key: "ArrowRight", ctrlKey: false });
    expect(key("→/Enter/r/l", (k) => k.key !== "r")).toEqual({ key: "r", ctrlKey: false });
    // Digits come last: "0/Home" types Home.
    expect(key("0/Home")).toEqual({ key: "Home", ctrlKey: false });
    expect(key("0/Home", (k) => k.key === "Home")).toEqual({ key: "0", ctrlKey: false });
    expect(key("0/Home", () => true)).toBeNull();
    expect(key("h/H")).toBeNull();
    expect(key("PgUp/P/b/^B")).toEqual({ key: "PageUp", ctrlKey: false });
    expect(key("^Z")).toEqual({ key: "z", ctrlKey: true });
    expect(key("Space")).toEqual({ key: " ", ctrlKey: false });
    expect(key("/")).toEqual({ key: "/", ctrlKey: false });
    expect(key("1-9")).toBeNull();
  });
});

// #222: the sheet of a help visit asked from an easy-reading page opens at the
// keypress, before PTT's help screen is there (phase `loading`), and the rows
// fill in place when page 1 arrives.
describe("the loading sheet (#222)", () => {
  function asked(opts = {}) {
    const h = makeController(opts);
    h.log = [];
    h.core.view = { navigationEnded: () => h.log.push("drawn") };
    h.requester = {
      resumeAfterHelp: (kept) => h.log.push("resume:" + kept),
      wouldRefuse: () => false,
      readingPosition: () => null,
      requestViewportRestore: () => {},
    };
    h.ctrl.expect(h.requester);
    return h;
  }

  test("the request opens the sheet at once: no rows, its full height, nothing sent", () => {
    const h = asked();
    expect(h.ctrl.phase).toBe("loading");
    expect(h.changes).toHaveLength(1);
    expect(h.changes[0]).toMatchObject({ open: true, pending: true, fill: true, items: [], angel: false });
    expect(h.sent).toEqual([]);
    expect(h.ctrl.holding).toBe(true);
  });

  test("frames before PTT's help screen leave it loading; page 1 fills the same open sheet", () => {
    const h = asked();
    h.ctrl.noteScreen(null);
    expect(h.ctrl.phase).toBe("loading");
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(h.ctrl.phase).toBe("open");
    expect(h.sent).toEqual([KEY_PGDN]);
    // Never closed in between: the slide is not played again.
    expect(h.changes.every((s) => s.open)).toBe(true);
    expect(h.changes.at(-1)).toMatchObject({ pending: false, fill: true, loading: true });
    expect(h.changes.at(-1).items).toHaveLength(HELP_FAV_PAGE1.length - 3);
  });

  test("closed while loading ⇒ hidden at once; PTT's help screen, when it comes, gets one q and no PgDn", () => {
    const h = asked();
    expect(h.ctrl.close()).toBe(true);
    expect(h.changes.at(-1).open).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.ctrl.holding).toBe(true);
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(h.sent).toEqual(["q"]);
    expect(h.ctrl.phase).toBe("detaching");
    expect(h.changes.at(-1).open).toBe(false);
    h.ctrl.noteScreen(null); // PTT back on the page
    expect(h.ctrl.phase).toBe("idle");
    expect(h.ctrl.holding).toBe(false);
    expect(h.log).toEqual(["drawn", "resume:true"]);
    expect(h.sent).toEqual(["q"]);
    // The sheet never came back.
    expect(h.changes.slice(1).some((s) => s.open)).toBe(false);
  });

  test("closed while loading and the wire busy ⇒ the q waits for it", () => {
    const h = asked();
    h.ctrl.close();
    h.core.commandQueue.inFlightKind = "help";
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    expect(h.sent).toEqual([]);
    h.core.commandQueue.inFlightKind = null;
    h.fire();
    expect(h.sent).toEqual(["q"]);
  });

  test("closed while loading and no help screen ever comes ⇒ nothing is sent, the page is let go", () => {
    const h = asked();
    h.ctrl.close();
    h.silence(HOLD_TIMEOUT_MS);
    expect(h.ctrl.phase).toBe("idle");
    expect(h.ctrl.holding).toBe(false);
    expect(h.log).toEqual(["drawn"]);
    expect(h.sent).toEqual([]);
    expect(h.changes.slice(1).some((s) => s.open)).toBe(false);
  });

  test("no help screen in time ⇒ the loading sheet closes, nothing is sent, the hold ends", () => {
    const h = asked();
    h.silence(HOLD_TIMEOUT_MS);
    expect(h.ctrl.phase).toBe("idle");
    expect(h.changes.at(-1)).toMatchObject({ open: false });
    expect(h.ctrl.holding).toBe(false);
    expect(h.log).toEqual(["drawn"]);
    expect(h.sent).toEqual([]);
  });

  test("a help screen not on its first page ⇒ the loading sheet closes and the visit goes native", () => {
    const h = asked();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    expect(h.ctrl.phase).toBe("native");
    expect(h.changes.at(-1).open).toBe(false);
    expect(h.ctrl.holding).toBe(false);
    expect(h.sent).toEqual([]);
  });

  test("nothing can be picked while loading", () => {
    const h = asked();
    expect(h.ctrl.select(0)).toBe(false);
    expect(h.ctrl.phase).toBe("loading");
  });

  test("a disconnect while loading closes the sheet", () => {
    const h = asked();
    h.ctrl.reset();
    expect(h.ctrl.phase).toBe("idle");
    expect(h.changes.at(-1).open).toBe(false);
  });

  // A frame shows page 1 whole once its footer (drawn last) is there: the rows
  // fill in then, not SETTLE_MS later; the settle reads the page again.
  describe("page 1 read from its frame, before the settle", () => {
    function withBuf() {
      const listeners = {};
      const buf = {
        rows: HELP_FAV_PAGE1.length,
        cols: 80,
        lines: HELP_FAV_PAGE1.map(() => ""),
        getRowText(r) {
          return this.lines[r];
        },
        addEventListener(name, fn) {
          listeners[name] = fn;
        },
      };
      const sent = [];
      const changes = [];
      const ctrl = new HelpMenuController({ commandQueue: { inFlightKind: null }, pttLine: new PttLine() }, buf, {
        send: (b) => sent.push(b),
        enabled: () => true,
      });
      ctrl.onChange = (s) => changes.push(s);
      ctrl.expect({ resumeAfterHelp() {}, wouldRefuse: () => false });
      const frame = (rows) => {
        buf.lines = rows.slice();
        listeners.change();
      };
      const settle = () => listeners.screenSettled();
      return { ctrl, sent, changes, frame, settle };
    }

    test("a frame with the footer fills the rows and fetches page 2 at once", () => {
      const b = withBuf();
      b.frame(HELP_FAV_PAGE1);
      expect(b.ctrl.phase).toBe("open");
      expect(b.changes.at(-1).items).toHaveLength(HELP_FAV_PAGE1.length - 3);
      expect(b.sent).toEqual([KEY_PGDN]);
      b.settle();
      expect(b.sent).toEqual([KEY_PGDN]);
      expect(b.changes.at(-1).items).toHaveLength(HELP_FAV_PAGE1.length - 3);
    });

    test("a frame without the footer yet is not read", () => {
      const b = withBuf();
      const partial = HELP_FAV_PAGE1.slice();
      partial[partial.length - 1] = "";
      b.frame(partial);
      expect(b.ctrl.phase).toBe("loading");
      expect(b.sent).toEqual([]);
    });

    test("frames after the sheet has rows are left to the settle", () => {
      const b = withBuf();
      b.frame(HELP_FAV_PAGE1);
      b.frame(HELP_FAV_PAGE2);
      expect(b.changes.at(-1).items).toHaveLength(HELP_FAV_PAGE1.length - 3);
    });
  });
});

// #446: a slow PTT is not a failure. Only a PTT silent for SILENCE_MS ends a
// wait of the help menu, or one that sends something else for STEP_MAX_MS.
describe("waits on a slow PTT", () => {
  function asked() {
    const h = makeController();
    h.ended = 0;
    h.core.view = { navigationEnded: () => h.ended++, sendKeyAsUser: () => {} };
    h.ctrl.expect({ resumeAfterHelp: () => {}, wouldRefuse: () => false });
    return h;
  }

  test("PTT answering every 4 s: both pages are listed and it detaches", () => {
    const h = asked();
    h.answers(4000, HELP_FAV_PAGE1);
    h.answers(4000, HELP_FAV_PAGE2);
    expect(h.changes.at(-1).items).toHaveLength(35);
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    h.answers(4000, null);
    expect(h.ctrl.phase).toBe("detached");
  });

  test("a q sent behind a page still on its way is waited for over both answers", () => {
    const h = asked();
    h.answers(1000, HELP_FAV_PAGE1);
    h.ctrl.close();
    h.answers(4200, HELP_FAV_PAGE2); // the PgDn's answer
    expect(h.ctrl.phase).toBe("detaching");
    expect(h.ctrl.holding).toBe(true);
    h.answers(4200, null);
    expect(h.ctrl.phase).toBe("idle");
  });

  test("a run item's help frames every 4 s do not hand the visit to PTT's screen", () => {
    const h = makeController();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    h.ctrl.select(30);
    h.answers(4000, HELP_FAV_PAGE1);
    h.answers(4000, HELP_FAV_PAGE2);
    expect(h.ctrl.phase).toBe("leaving");
  });

  test("the help screen arriving after several answers' time is still the request's", () => {
    const h = asked();
    h.answers(4000, null);
    h.answers(4000, null);
    expect(h.ctrl.holding).toBe(true);
    h.answers(4000, HELP_FAV_PAGE1);
    expect(h.ctrl.phase).toBe("open");
  });

  test("no help screen at all: the sheet closes and the reader is told once", () => {
    const h = asked();
    const hints = [];
    h.core.view.flashListHint = (text) => hints.push(text);
    h.silence(HOLD_TIMEOUT_MS);
    expect(h.ctrl.open).toBe(false);
    h.silence(2 * STEP_MAX_MS);
    expect(hints).toEqual([i18n("helpMenu_noAnswer")]);
    expect(i18n("helpMenu_noAnswer")).not.toBe("helpMenu_noAnswer");
  });

  test("a loading sheet the reader closed: nothing is said when no help screen comes", () => {
    const h = asked();
    const hints = [];
    h.core.view.flashListHint = (text) => hints.push(text);
    h.ctrl.close();
    h.silence(HOLD_TIMEOUT_MS);
    expect(hints).toEqual([]);
  });

  test("the next page: waited for until PTT is silent 4.5 s, bytes starting the silence anew", () => {
    const h = makeController();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.silence(SILENCE_MS - 1);
    h.line.noteReceived();
    h.silence(SILENCE_MS - 1);
    expect(h.changes.at(-1).loading).toBe(true);
    h.silence(1);
    expect(h.changes.at(-1)).toMatchObject({ open: true, loading: false });
    expect(h.changes.at(-1).items).toHaveLength(25);
  });

  test.each([
    ["leaving", (c) => c.select(0)],
    ["closing", (c) => c.close()],
  ])("%s with no answer at all: PTT's screen after 4.5 s of silence", (_name, act) => {
    const h = makeController();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    act(h.ctrl);
    h.silence(SILENCE_MS - 1);
    expect(h.ctrl.phase).toBe("leaving");
    h.silence(1);
    expect(h.ctrl.phase).toBe("native");
  });

  test.each([
    ["the next page", [], (h) => expect(h.changes.at(-1).loading).toBe(false)],
    ["leaving", [HELP_FAV_PAGE2], (h) => expect(h.ctrl.phase).toBe("native")],
  ])("PTT sending something else for 30 s ends the wait for %s", (_name, pages, ended) => {
    const h = makeController();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    for (const rows of pages) {
      h.ctrl.noteScreen(parseHelpMenuScreen(rows));
      h.ctrl.close();
    }
    for (let t = 0; t < STEP_MAX_MS; t += 4000) h.answers(4000, HELP_FAV_PAGE1);
    ended(h);
  });

  // A visit from an easy-reading page keeps that page on screen: PTT's help
  // screen never replaces it for a PTT that is only silent.
  function detaching() {
    const h = asked();
    h.unanswered = 0;
    h.core.debugRecorder = { log: (name) => name === "helpMenu.leaveUnanswered" && h.unanswered++ };
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    expect(h.ctrl.phase).toBe("detaching");
    return h;
  }

  test("a held page whose q PTT is silent about stays held, and takes the late answer", () => {
    const h = detaching();
    h.silence(2 * STEP_MAX_MS);
    expect(h.ctrl.phase).toBe("detaching");
    expect(h.ctrl.holding).toBe(true);
    expect(h.ended).toBe(0);
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
    expect(h.unanswered).toBe(1);
    h.answers(0, null);
    expect(h.ctrl.phase).toBe("detached");
    expect(h.ctrl.holding).toBe(false);
    expect(h.ended).toBe(1);
  });

  test("a held page is given to PTT's screen only when it still sends its help after 30 s", () => {
    const h = detaching();
    for (let t = 4000; t < STEP_MAX_MS; t += 4000) h.answers(4000, HELP_FAV_PAGE1);
    expect(h.ctrl.phase).toBe("detaching");
    h.answers(4000, HELP_FAV_PAGE1);
    expect(h.ctrl.phase).toBe("native");
  });

  test("a held page stays held while PTT sends what never settles into a screen", () => {
    const h = detaching();
    for (let t = 0; t < 2 * STEP_MAX_MS; t += 1000) {
      h.silence(1000);
      h.line.noteReceived();
    }
    expect(h.ctrl.phase).toBe("detaching");
    expect(h.ctrl.holding).toBe(true);
  });

  test.each([
    ["a finished detach", (h) => h.ctrl.noteScreen(null)],
    ["a disconnect", (h) => h.ctrl.reset()],
  ])("no late give-up after %s", (_name, end) => {
    const h = asked();
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE1));
    h.ctrl.noteScreen(parseHelpMenuScreen(HELP_FAV_PAGE2));
    end(h);
    const phase = h.ctrl.phase;
    const changes = h.changes.length;
    h.silence(2 * STEP_MAX_MS);
    expect(h.ctrl.phase).toBe(phase);
    expect(h.changes).toHaveLength(changes);
    expect(h.sent).toEqual([KEY_PGDN, "q"]);
  });
});
