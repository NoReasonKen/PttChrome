// 首頁儀表板（src/js/home_dashboard.js、docs/home-dashboard.md）：主功能表怎麼認、我的最愛
// 每一列怎麼讀、Ctrl+Z f → 讀頁 → 跳號 → 回游標 → q 的送鍵序列、出現與自動抓的時機。
// 畫面照 pttbbs 版面手寫：主功能表＝menu.c#menu_renderer，我的最愛＝board.c#brdlist_renderer。
const prefOverride = vi.hoisted(() => ({}));
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readValuesWithDefault: () => ({ ...real.readValuesWithDefault(), ...prefOverride }) };
});
import {
  isHomeScreen,
  hasNewMail,
  parseFavRow,
  favPage,
  mergeFavEntries,
  shouldFetchFavorites,
  pushRecentBoard,
  articleListBoard,
  homeKeyAction,
  newestArticleUnread,
  withBoardUnread,
  withFavPageUnread,
  HomeDashboard,
  FAV_MAX_PAGES,
  RECENT_LIMIT,
  AUTO_FETCH_DELAY_MS,
  HOME_TRANSIT_RECHECK_MS,
  ARRIVAL_HOLD_MS,
  HOME_FAV_FETCH_FLAG,
  HOME_FAV_CACHE_KEY,
  HOME_RECENT_KEY,
} from "../../src/js/home_dashboard";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { i18n, setupI18n } from "../../src/js/i18n";
import { HINT_ERROR } from "../../src/js/status_hint";
import { pinHistoryEntries, unpinHistoryEntries, moveHistoryEntries } from "../../src/js/history_entries";
import { UNSUPPORTED_KEY_HINT, unsupportedPasteHint, unsupportedTextHint } from "../../src/js/unsupported_hint";
import { PAGE } from "../../src/js/page_stack";
import { PttLine } from "../../src/js/ptt_line";

beforeAll(() => setupI18n());

const ROWS = 24;
const ZA_FAV = "\x1af";
const ZA_MAIL = "\x1am";

// ── 主功能表（menu.c：標題列、上半 ANSI 圖、row 13 起選單項、底列狀態列）──────────
const MENU_ITEMS = [
  "(A)nnounce     【 精華公佈欄 】",
  "(F)avorite     【 我 的 最愛 】",
  "(C)lass        【 分組討論區 】",
  "(M)ail         【 私人信件區 】",
  "(G)oodbye         離開，再見…",
];
function mainMenu({ title = "主功能表", items = MENU_ITEMS, mail = false, inputField = false } = {}) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【" + title + "】" + (mail ? "     你有新信件     " : "     ") + "批踢踢實業坊";
  rowTexts[1] = "┌────────┬───█──────┐";
  items.forEach((t, i) => (rowTexts[13 + i] = " ".repeat(20) + (i === 1 ? ">" : " ") + " " + t));
  rowTexts[ROWS - 1] = " 主選單   世界郵政日   10/9 週五 13:31 | someone | 線上24764人     (h)說明 ";
  return { rowTexts, rows: ROWS, curX: 20, curY: 14, inputField };
}

// ── 我的最愛（board.c#brdlist_renderer：%7d%c%s ＋板名(13)＋類別＋◎＋敘述）────────
const pad7 = (n) => String(n).padStart(7, " ");
// 中文敘述欄 34 格（brdlist_coldefs），全形算兩格，後面接人氣、板主。
const padCells = (s, n) => s + " ".repeat(Math.max(0, n - [...s].reduce((w, c) => w + (c.charCodeAt(0) < 0x80 ? 1 : 2), 0)));
const favRow = (num, name, { unread = false, desc = "測試看板", cursor = false } = {}) => {
  const head = pad7(num) + " " + (unread ? "ˇ" : "  ");
  return (cursor ? ">" + head.slice(1) : head) + name.padEnd(13, " ") + "綜合 ◎" + padCells(desc, 34) + "HOT someone";
};
const FAV_FOOT = "  選擇看板    (a)增加看板 (s)進入已知板名 (y)列出全部 (v/V)已讀/未讀";
const ALL_FOOT = "  選擇看板    (m)加入/移出最愛 (y)只列最愛 (v/V)已讀/未讀 ";
const HEADER_NUM = "   編號   看  板       類別   中   文   敘   述               人氣 板   主";
// entries：[{num, name, unread}]；body 從 row 3 起。cursorNum 那一列帶 `>`。
function favScreen(entries, { cursorNum, foot = FAV_FOOT, header = HEADER_NUM } = {}) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【看板列表】                     批踢踢實業坊              看板《Test》";
  rowTexts[1] = "[←][q]回上層 [→][r]閱讀 [↑↓]選擇 [PgUp][PgDn]翻頁 [c]新文章 [/]搜尋 [h]求助";
  rowTexts[2] = header;
  const cur = cursorNum == null ? entries[0].num : cursorNum;
  let curY = 3;
  entries.forEach((e, i) => {
    rowTexts[3 + i] = favRow(e.num, e.name, { unread: e.unread, cursor: e.num === cur });
    if (e.num === cur) curY = 3 + i;
  });
  rowTexts[ROWS - 1] = foot;
  return { rowTexts, rows: ROWS, curX: 0, curY };
}
const boards = (from, to, unreadOf = () => false) => {
  const out = [];
  for (let n = from; n <= to; ++n) out.push({ num: n, name: "Board" + n, unread: unreadOf(n) });
  return out;
};

const ARTICLE_LIST = (board = "C_Chat") => {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【板主:someone】                  看板《" + board + "》";
  rowTexts[ROWS - 1] = " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";
  return { rowTexts, rows: ROWS, curX: 0, curY: 3 };
};

// mail.c#mailtitle and maildoent (#196).
const MAIL_LIST = () => {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【郵件選單】          批踢踢實業坊          看板《C_Chat》";
  rowTexts[2] = "  編號   日 期 作 者          信  件  標  題";
  rowTexts[3] = ">    1 + 11/02 alice          ◇ 你好";
  rowTexts[ROWS - 1] = " 信件列表  (R)回信 (x)站內轉寄 (d)刪信            (h)說明";
  return { rowTexts, rows: ROWS, curX: 0, curY: 3 };
};

// mail.c#m_read on an empty mailbox: vmsg over the main menu.
const NO_MAIL = () => {
  const f = mainMenu();
  f.rowTexts[ROWS - 1] = " ◆ 您沒有來信                                                  [按任意鍵繼續] ";
  f.curY = ROWS - 1;
  f.curX = 79;
  return f;
};

// ── 文章列表（bbs.c#readdoent：%7d 序號、空白、type（cell 8）、推文數、日期、作者、標題）──
// entries 由舊到新排在 rows 3..；[num, mark] 或 { pinned, mark }；author "-" ＝刪除文。
const LIST_FOOT = " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";
const lrow = (num, mark, { cursor = false, author = "someone" } = {}) =>
  (cursor ? ">" + String(num).padStart(6, " ") : pad7(num)) + " " + mark + " 5 6/21 " + author.padEnd(13, " ") + "□ [閒聊] 測試";
const PIN = (mark = "m") => "    ★  " + mark + "爆 7/30 boardmod     □ [公告] 板規";
function listFrame(board, entries, { foot = LIST_FOOT, cursorAt } = {}) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【板主:someone】                  看板《" + board + "》";
  rowTexts[1] = "[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定 [h]說明";
  rowTexts[2] = "   編號    日 期 作  者       文  章  標  題                           人氣:99";
  entries.forEach((e, i) => {
    rowTexts[3 + i] = Array.isArray(e)
      ? lrow(e[0], e[1], { cursor: i === cursorAt, author: e[2] })
      : PIN(e.mark);
  });
  rowTexts[ROWS - 1] = foot;
  return { rowTexts, rows: ROWS, curX: 0, curY: 3 + (cursorAt == null ? 0 : cursorAt) };
}
// PTT's help menu asked from the main menu (psb.c#cmd_show_help_layers_inner).
const HELP_SCREEN = () => {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【主功能表】                    操作說明 (Help)";
  rowTexts[1] = "  按鍵 / 標籤                   功能說明";
  rowTexts[2] = ">  (h) 說明                    顯示操作說明";
  rowTexts[ROWS - 1] = " 操作說明  (Enter)執行                                          (q/←)離開 ";
  return { rowTexts, rows: ROWS, curX: 0, curY: 2 };
};
const fullPage = (board, mark) => {
  const out = [];
  for (let n = 101; n <= 120; ++n) out.push([n, n === 120 ? mark : " "]);
  return listFrame(board, out);
};

describe("isHomeScreen：主功能表＋(F)avorite＋不在輸入欄", () => {
  test("主功能表 ⇒ 是", () => {
    expect(isHomeScreen(mainMenu())).toBe(true);
  });
  test.each([
    ["子選單（標題不是主功能表）", mainMenu({ title: "個人設定" })],
    ["主功能表沒有 (F)avorite", mainMenu({ items: MENU_ITEMS.filter((t) => !t.startsWith("(F)")) })],
    ["游標在輸入欄（prompt 開著）", mainMenu({ inputField: true })],
    ["我的最愛列表", favScreen(boards(1, 3))],
    ["文章列表", ARTICLE_LIST()],
  ])("%s ⇒ 不是", (_label, facts) => {
    expect(isHomeScreen(facts)).toBe(false);
  });
  test("沒有 facts ⇒ 不是", () => {
    expect(isHomeScreen(null)).toBe(false);
  });
});

test("hasNewMail：標題列中段的「你有新信件」（menu.c#redraw_title）", () => {
  expect(hasNewMail(mainMenu({ mail: true }).rowTexts[0])).toBe(true);
  expect(hasNewMail(mainMenu().rowTexts[0])).toBe(false);
});

describe("parseFavRow：我的最愛的一列", () => {
  test("一般看板：編號、板名、敘述", () => {
    expect(parseFavRow(favRow(3, "Gossiping", { desc: "[八卦]今天吃什麼" }))).toEqual({
      num: 3,
      name: "Gossiping",
      desc: "[八卦]今天吃什麼",
      unread: false,
    });
  });
  test("未讀「ˇ」在編號與板名之間；游標 `>` 不影響", () => {
    expect(parseFavRow(favRow(12, "C_Chat", { unread: true, cursor: true }))).toMatchObject({
      num: 12,
      name: "C_Chat",
      unread: true,
    });
  });
  test("新版 %6d 欄寬也讀得到（brdlist_renderer 的 col_num）", () => {
    const row = " " + String(5).padStart(6, " ") + " ˇ" + "Stock".padEnd(13, " ") + "學術 ◎[股票]今天漲了";
    expect(parseFavRow(row)).toMatchObject({ num: 5, name: "Stock", unread: true, desc: "[股票]今天漲了" });
  });
  test("真實錄製的一列（scn-boardlist-class）：敘述前面有空白", () => {
    expect(parseFavRow("      6   NCCU06_MJOUR 新研 ◎       一起邁向美好未來")).toMatchObject({
      name: "NCCU06_MJOUR",
      desc: "一起邁向美好未來",
    });
  });
  test("敘述只取 34 格，後面的人氣／板主不混進來", () => {
    const long = "一二三四五六七八九十一二三四五六七";
    const r = parseFavRow(pad7(1) + "   " + "Test".padEnd(13, " ") + "綜合 ◎" + long + "爆!  someone");
    expect(r.desc).toBe(long);
  });
  test("找不到 ◎Σ☆ 符號 ⇒ 敘述留空，不猜", () => {
    expect(parseFavRow(pad7(1) + "   " + "Test".padEnd(13, " ") + "綜合 測試").desc).toBe("");
  });
  test.each([
    ["分隔線", pad7(4) + "   " + "-".repeat(12) + "      " + "-".repeat(42)],
    ["目錄", pad7(5) + "   MyFavFolder  目錄 □我的分類"],
    ["禁入", pad7(6) + "X  " + "Secret".padEnd(13, " ") + "[禁入] <目前無法進入此看板>"],
    ["空白列", ""],
  ])("%s ⇒ null", (_label, row) => {
    expect(parseFavRow(row)).toBeNull();
  });
});

describe("favPage：一幀我的最愛", () => {
  test("讀出條目、頂號、最後一號、游標號；20 列都有編號才算滿", () => {
    const p = favPage(favScreen(boards(21, 40), { cursorNum: 25 }));
    expect(p).toMatchObject({ topNum: 21, lastNum: 40, cursorNum: 25, full: true, newflag: false });
    expect(p.entries).toHaveLength(20);
    expect(favPage(favScreen(boards(1, 7))).full).toBe(false);
  });
  test("按 y 列出全部看板（variant all）⇒ 不收", () => {
    expect(favPage(favScreen(boards(1, 3), { foot: ALL_FOOT }))).toBeNull();
  });
  test("按 c 的新文章模式（row2「總數」）⇒ 收，但標成 newflag", () => {
    const p = favPage(favScreen(boards(1, 3), { header: HEADER_NUM.replace("編號", "總數") }));
    expect(p.newflag).toBe(true);
  });
  test("主功能表 ⇒ null", () => {
    expect(favPage(mainMenu())).toBeNull();
  });
});

test("mergeFavEntries：依編號排、同號去重", () => {
  const a = [{ num: 2, name: "B", desc: "", unread: false }, { num: 1, name: "A", desc: "", unread: true }];
  const b = [{ num: 2, name: "B", desc: "x", unread: true }];
  expect(mergeFavEntries([a, b])).toEqual([
    { name: "A", desc: "", unread: true },
    { name: "B", desc: "x", unread: true },
  ]);
});

// #359: after the first read, the favorites change only on the reader's refresh.
test("shouldFetchFavorites: only a page that has not read the favorites yet reads them on its own", () => {
  expect(shouldFetchFavorites({ fetchedAt: null })).toBe(true);
  expect(shouldFetchFavorites({ fetchedAt: 1 })).toBe(false);
  // However old the read: no timer reads them again.
  expect(shouldFetchFavorites({ fetchedAt: Date.now() - 24 * 3600 * 1000 })).toBe(false);
  // A failed read waits for the reader's refresh.
  expect(shouldFetchFavorites({ fetchedAt: null, failedAt: 1 })).toBe(false);
  expect(shouldFetchFavorites({ fetchedAt: null, fetching: true })).toBe(false);
});

test("pushRecentBoard：新的在前、不分大小寫去重、最多 RECENT_LIMIT 個", () => {
  expect(pushRecentBoard(["A", "c_chat", "B"], "C_Chat")).toEqual(["C_Chat", "A", "B"]);
  const many = Array.from({ length: RECENT_LIMIT }, (_, i) => "B" + i);
  expect(pushRecentBoard(many, "New")).toHaveLength(RECENT_LIMIT);
  expect(pushRecentBoard(many, "New")[0]).toBe("New");
});

test("articleListBoard：文章列表才算（看板列表的標題列也有《目前看板》）", () => {
  const al = ARTICLE_LIST();
  expect(articleListBoard(al.rowTexts, al.rows)).toBe("C_Chat");
  const fav = favScreen(boards(1, 3));
  expect(articleListBoard(fav.rowTexts, fav.rows)).toBeNull();
});

describe("newestArticleUnread：看板的有新文章＝最新一篇未讀（board.c#check_newpost）", () => {
  const nu = (f) => newestArticleUnread(f.rowTexts, f.rows);
  test("板尾那頁（最新一篇下面是空白列）：'+'／'M' ⇒ 未讀；' '／'m' ⇒ 已讀", () => {
    expect(nu(listFrame("C_Chat", [[1, " "], [2, "+"]]))).toBe(true);
    expect(nu(listFrame("C_Chat", [[1, "+"], [2, "M"]]))).toBe(true);
    // 中間還有沒讀的不算：看板的未讀只看最新一篇。
    expect(nu(listFrame("C_Chat", [[1, "+"], [2, " "]]))).toBe(false);
    expect(nu(listFrame("C_Chat", [[1, "+"], [2, "m"]]))).toBe(false);
  });
  test("有新推文（'~'、'='）不算有新文章：check_newpost 傳 modified 0", () => {
    expect(nu(listFrame("C_Chat", [[1, " "], [2, "~"]]))).toBe(false);
    expect(nu(listFrame("C_Chat", [[1, " "], [2, "="]]))).toBe(false);
  });
  test("置底文（★）不是最新一篇，但它證明上面那篇就是最後一筆", () => {
    expect(nu(listFrame("C_Chat", [[1, " "], [2, " "], { mark: "M" }, { mark: "+" }]))).toBe(false);
    expect(nu(listFrame("C_Chat", [[1, " "], [2, "+"], { mark: "m" }]))).toBe(true);
  });
  test("游標停在最新一篇（> 蓋掉序號前緣）照樣讀得到", () => {
    expect(nu(listFrame("C_Chat", [[1, " "], [2, " "]], { cursorAt: 1 }))).toBe(false);
    expect(nu(listFrame("C_Chat", [[1, " "], [2, "+"]], { cursorAt: 1 }))).toBe(true);
  });
  test("最新一篇剛好在條目區最後一列（後面還有沒有分不出來）⇒ 看不出來", () => {
    expect(nu(fullPage("C_Chat", "+"))).toBeNull();
    expect(nu(fullPage("C_Chat", " "))).toBeNull();
  });
  test("標記蓋掉未讀資訊（D、!）或分不出 1／2（S、#）、刪除文 ⇒ 看不出來", () => {
    for (const m of ["D", "!", "S", "#"]) expect(nu(listFrame("C_Chat", [[1, " "], [2, m]]))).toBeNull();
    expect(nu(listFrame("C_Chat", [[1, " "], [2, " ", "-"]]))).toBeNull();
  });
  test("搜尋結果／文摘（獨立編號空間）、空板 ⇒ 看不出來", () => {
    const sub = listFrame("C_Chat", [[1, " "], [2, " "]], { foot: " 系列文章  (y)回應 " });
    expect(nu(sub)).toBeNull();
    expect(nu(listFrame("C_Chat", []))).toBeNull();
  });
});

test("withBoardUnread／withFavPageUnread：只改清單裡已有的板；沒變回同一個陣列", () => {
  const list = [
    { name: "C_Chat", desc: "", unread: true },
    { name: "Stock", desc: "", unread: false },
  ];
  expect(withBoardUnread(list, "c_chat", true)).toBe(list);
  expect(withBoardUnread(list, "NoSuch", true)).toBe(list);
  const next = withBoardUnread(list, "c_chat", false);
  expect(next).not.toBe(list);
  expect(next[0]).toEqual({ name: "C_Chat", desc: "", unread: false });
  expect(next[1]).toBe(list[1]);
  expect(withBoardUnread(null, "C_Chat", false)).toBeNull();
  const fav = withFavPageUnread(list, [
    { name: "Stock", unread: true },
    { name: "Gossiping", unread: true },
  ]);
  expect(fav.map((b) => [b.name, b.unread])).toEqual([
    ["C_Chat", true],
    ["Stock", true],
  ]);
});

// What a key typed at home does (#191): easy reading presents the help menu
// (h, the main menu's own `(h)說明`); every other key that would reach PTT is
// refused. Keys PTT never receives (browser combos, F-keys, modifiers) are not
// commands. The search key `s` opens the board search sheet before this
// (article_search.tryOpenSearchModal), so it never reaches the table.
describe("homeKeyAction：首頁的每一個鍵", () => {
  test.each([
    [{ key: "h" }, "help"],
    [{ key: "H", shiftKey: true }, "help"],
    [{ key: "?" }, "help"],
    [{ key: "?", ctrlKey: true }, "refuse"],
    [{ key: "S", shiftKey: true }, "search"],
    [{ key: "s" }, "search"],
    [{ key: "s", ctrlKey: true }, "refuse"],
    [{ key: "r" }, "refuse"],
    [{ key: "R", shiftKey: true }, "refuse"],
    [{ key: "y", ctrlKey: true }, "refuse"],
    [{ key: "f" }, "refuse"],
    [{ key: "G", shiftKey: true }, "refuse"],
    [{ key: "1" }, "refuse"],
    [{ key: "ArrowDown" }, "refuse"],
    [{ key: "ArrowLeft" }, "refuse"],
    [{ key: "Enter" }, "refuse"],
    [{ key: "Escape" }, "refuse"],
    [{ key: " " }, "refuse"],
    [{ key: "z", ctrlKey: true }, "refuse"],
    [{ key: "h", ctrlKey: true }, "refuse"],
    [{ key: "e", altKey: true, code: "KeyE" }, "refuse"],
    [{ key: "c", ctrlKey: true }, null],
    [{ key: "v", ctrlKey: true }, null],
    [{ key: "a", ctrlKey: true }, null],
    [{ key: "r", metaKey: true }, null],
    [{ key: "F5" }, null],
    [{ key: "F4" }, null],
    [{ key: "Shift", shiftKey: true }, null],
    [{ key: "CapsLock" }, null],
  ])("%o ⇒ %s", (e, want) => {
    expect(homeKeyAction(e)).toBe(want);
  });

  test("沒有事件 ⇒ 不是指令", () => {
    expect(homeKeyAction(null)).toBe(null);
  });
});

// ── 控制器：假 App（buf 讀目前的 frame，CommandQueue 只收集命令）──────────────────
function makeCore(start = mainMenu()) {
  const enqueued = [];
  const hints = [];
  let frame = start;
  const listeners = {};
  const core = {
    conn: { isConnected: true },
    pttLine: new PttLine(),
    pageRoute: { bring: vi.fn() },
    buf: {
      rows: ROWS,
      cols: 80,
      get cur_x() {
        return frame.curX;
      },
      get cur_y() {
        return frame.curY;
      },
      pageState: 1,
      getRowText: (r) => frame.rowTexts[r],
      isCursorOnInputField: () => !!frame.inputField,
      addEventListener: (name, fn) => (listeners[name] = listeners[name] || []).push(fn),
      removeEventListener: (name, fn) => {
        listeners[name] = (listeners[name] || []).filter((f) => f !== fn);
      },
    },
    // help_menu.HelpMenuController's hold (expect → holding until the visit ends).
    helpMenu: {
      phase: "idle",
      holding: false,
      expect(requester) {
        this.holding = true;
        this.requester = requester;
      },
    },
    view: {
      flashListHint: (m, ms, level) => hints.push({ m, level }),
      navigationEnded: vi.fn(),
      // term_view.showsHeldGrid: the grid on screen is an old frame app-driven
      // navigation keeps while it holds PTT's newer ones back.
      showsHeldGrid: () => false,
    },
    commandQueue: {
      enqueue: (cmd) => enqueued.push(cmd),
      get idle() {
        return true;
      },
    },
  };
  const home = core.homeDashboard = new HomeDashboard(core);
  const fire = (name) => (listeners[name] || []).slice().forEach((fn) => fn());
  const show = (f) => {
    frame = f;
    fire("screenSettled");
  };
  // A frame arrives, before the screen settles (term_buf.notify's 'change').
  const arrive = (f) => {
    frame = f;
    fire("change");
  };
  // 第 i 個命令落地在 f 上：expect 必須認得它，然後 onDone（佇列的 settle 先於 screenSettled）。
  const land = (cmd, f) => {
    frame = f;
    const result = cmd.expect(null, f);
    expect(result).toBeTruthy();
    cmd.onDone(result);
    fire("screenSettled");
  };
  // term_view.onKeyDown asks the dashboard about each key; true ＝ refused
  // (the caller prevents it and nothing reaches PTT).
  const key = (k, mods) => home.takeKey(Object.assign({ key: k }, mods));
  return { core, home, enqueued, hints, show, arrive, land, key };
}

describe("HomeDashboard recent-board management", () => {
  let stored;
  let storage;

  beforeEach(() => {
    stored = new Map();
    storage = {
      getItem: vi.fn((key) => stored.get(key) ?? null),
      setItem: vi.fn((key, value) => stored.set(key, String(value))),
    };
    vi.stubGlobal("window", { localStorage: storage });
  });
  afterEach(() => vi.unstubAllGlobals());

  const historyOf = (names) => ({
    pinned: [],
    recent: names.map(text => ({ text, uses: 0 })),
  });
  const seed = (names) => stored.set(HOME_RECENT_KEY, JSON.stringify(historyOf(names)));

  test("deletes selected names case-insensitively, persists before notifying, and preserves favorites and prefs", () => {
    const recents = ["Stock", "C_Chat", "Gossiping", "Test"];
    const favorites = { at: 123, boards: [{ name: "Stock", desc: "Favorite", unread: true }] };
    const prefs = JSON.stringify({ values: { enableEasyReading: true } });
    seed(recents);
    stored.set(HOME_FAV_CACHE_KEY, JSON.stringify(favorites));
    stored.set("pttchrome.pref.v1", prefs);
    const { home, enqueued } = makeCore();
    const favoriteBoards = home.state.boards;
    const listener = vi.fn((state) => {
      expect(JSON.parse(stored.get(HOME_RECENT_KEY))).toEqual(state.recentHistory);
    });
    home.onChange(listener);
    listener.mockClear();

    expect(home.removeRecentBoards(["sToCk", "GOSSIPING", "missing", "STOCK"])).toBe(true);

    expect(home.state.recents).toEqual(["C_Chat", "Test"]);
    expect(home.quickBoards().recent).toEqual(["C_Chat", "Test"]);
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(HOME_RECENT_KEY, JSON.stringify(historyOf(["C_Chat", "Test"])));
    expect(listener).toHaveBeenCalledExactlyOnceWith(home.state);
    expect(home.state.boards).toBe(favoriteBoards);
    expect(stored.get(HOME_FAV_CACHE_KEY)).toBe(JSON.stringify(favorites));
    expect(stored.get("pttchrome.pref.v1")).toBe(prefs);
    expect(enqueued).toHaveLength(0);
  });

  test.each([
    ["empty", []],
    ["unknown", ["missing"]],
    ["absent", undefined],
  ])("%s selection changes no state, storage or subscriptions", (_label, names) => {
    seed(["C_Chat", "Stock"]);
    const { home, enqueued } = makeCore();
    const before = home.state;
    const listener = vi.fn();
    home.onChange(listener);
    listener.mockClear();

    expect(home.removeRecentBoards(names)).toBe(false);

    expect(home.state).toBe(before);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(enqueued).toHaveLength(0);
  });

  test("deleting an older selection preserves visits added since selection and survives controller recreation", () => {
    seed(["C_Chat", "Stock"]);
    const { home } = makeCore();
    const selected = [home.state.recents[0]];
    home._noteRecent("Gossiping");

    home.removeRecentBoards(selected);

    expect(home.state.recents).toEqual(["Gossiping", "Stock"]);
    expect(makeCore().home.state.recents).toEqual(["Gossiping", "Stock"]);
  });

  test("removing all recents sends nothing and does not prevent a subsequent visit from being recorded", () => {
    seed(["C_Chat", "Stock"]);
    const { core, home, enqueued, show } = makeCore();
    core.sendMachineBytes = vi.fn();
    core.conn.send = vi.fn();

    home.removeRecentBoards(home.state.recents);

    expect(home.state.recents).toEqual([]);
    expect(JSON.parse(stored.get(HOME_RECENT_KEY))).toEqual(historyOf([]));
    expect(enqueued).toHaveLength(0);
    expect(core.sendMachineBytes).not.toHaveBeenCalled();
    expect(core.conn.send).not.toHaveBeenCalled();

    show(ARTICLE_LIST());
    expect(home.state.recents).toEqual(["C_Chat"]);
    expect(JSON.parse(stored.get(HOME_RECENT_KEY))).toEqual({ pinned: [], recent: [{ text: "C_Chat", uses: 1 }] });
    expect(enqueued).toHaveLength(0);
  });

  test("the board of an open left by Back is no visit to it (#452)", () => {
    const { core, home, show } = makeCore();
    core.articleGestures = { leavesOpen: () => true };
    show(ARTICLE_LIST());
    expect(home.state.recents).toEqual([]);
    core.articleGestures.leavesOpen = () => false;
    show(mainMenu());
    show(ARTICLE_LIST());
    expect(home.state.recents).toEqual(["C_Chat"]);
  });

  test("same-board background settles do not restore a deleted current visit", () => {
    const { home, show } = makeCore();
    show(ARTICLE_LIST());
    home.removeRecentBoards(["C_Chat"]);
    storage.setItem.mockClear();

    show(ARTICLE_LIST());
    show(ARTICLE_LIST("c_chat"));

    expect(home.state.recents).toEqual([]);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("article and unknown intermediate screens preserve the deleted current visit", () => {
    const { home, show } = makeCore();
    show(ARTICLE_LIST());
    home.removeRecentBoards(["C_Chat"]);
    const article = ARTICLE_LIST();
    article.rowTexts[0] = " 作者  alice (Alice)                                  看板 C_Chat";
    article.rowTexts[ROWS - 1] = " 瀏覽 第 1/1 頁 (100%)";
    show(article);
    show({ rowTexts: Array(ROWS).fill(""), rows: ROWS, curX: 0, curY: 0 });
    show(ARTICLE_LIST());

    expect(home.state.recents).toEqual([]);
  });

  test.each([
    ["main menu", () => mainMenu()],
    ["board list", () => favScreen([{ num: 1, name: "Stock" }])],
    ["another board", () => ARTICLE_LIST("Stock")],
  ])("returning after leaving for %s records a new visit", (_name, departure) => {
    const { home, show } = makeCore();
    show(ARTICLE_LIST());
    home.removeRecentBoards(["C_Chat"]);
    show(departure());
    show(ARTICLE_LIST());

    expect(home.state.recents[0]).toBe("C_Chat");
    expect(JSON.parse(stored.get(HOME_RECENT_KEY)).recent[0].text).toBe("C_Chat");
  });

  test("native reading still records a new visit after a verified departure", () => {
    stored.set("pttchrome.pref.v1", JSON.stringify({ values: { enableEasyReading: false } }));
    const { home, show } = makeCore();
    show(ARTICLE_LIST());
    home.removeRecentBoards(["C_Chat"]);
    show(ARTICLE_LIST());
    expect(home.state.recents).toEqual([]);
    show(mainMenu());
    show(ARTICLE_LIST());

    expect(home.state.recents).toEqual(["C_Chat"]);
  });

  test("input prompts and automatic navigation do not end the current visit", () => {
    const { core, home, show } = makeCore();
    show(ARTICLE_LIST());
    home.removeRecentBoards(["C_Chat"]);
    show(mainMenu({ inputField: true }));
    show(ARTICLE_LIST());
    expect(home.state.recents).toEqual([]);

    core.aidNavigation = { active: true };
    show(mainMenu());
    show(favScreen([{ num: 1, name: "Stock" }]));
    core.aidNavigation.active = false;
    show(ARTICLE_LIST());

    expect(home.state.recents).toEqual([]);
  });

  test("blocked storage retains the existing in-memory update and notification behavior", () => {
    seed(["C_Chat", "Stock"]);
    const { home } = makeCore();
    const listener = vi.fn();
    home.onChange(listener);
    listener.mockClear();
    storage.setItem.mockImplementation(() => { throw new Error("Storage blocked"); });

    expect(home.removeRecentBoards(["C_Chat"])).toBe(true);

    expect(home.state.recents).toEqual(["Stock"]);
    expect(listener).toHaveBeenCalledExactlyOnceWith(home.state);
    expect(JSON.parse(stored.get(HOME_RECENT_KEY))).toEqual(historyOf(["C_Chat", "Stock"]));
  });

  test("ten genuine visits auto-pin once while background updates count nothing", () => {
    const { home, show } = makeCore();
    for (let visit = 1; visit <= 10; visit++) {
      show(ARTICLE_LIST());
      for (let redraw = 0; redraw < 4; redraw++) show(ARTICLE_LIST());
      if (visit < 10) {
        expect(home.state.recentHistory.recent[0]).toEqual({ text: "C_Chat", uses: visit });
      }
      show(mainMenu());
    }
    expect(home.state.recentHistory).toEqual({ pinned: [{ text: "C_Chat", auto: true }], recent: [] });
    const before = stored.get(HOME_RECENT_KEY);
    show(ARTICLE_LIST());
    expect(stored.get(HOME_RECENT_KEY)).toBe(before);
    expect(home.state.recents).toEqual(["C_Chat"]);
  });

  test("manual history changes update home ordering without visits or PTT commands", () => {
    seed(["Stock", "C_Chat", "Gossiping"]);
    const { home, enqueued } = makeCore();
    const listener = vi.fn();
    home.onChange(listener);
    listener.mockClear();
    const options = { caseInsensitive: true };
    home.updateRecentHistory(history => pinHistoryEntries(history, ["stock", "c_chat"], options));
    home.updateRecentHistory(history => moveHistoryEntries(history, ["C_Chat"], -1, options));
    expect(home.state.recents).toEqual(["C_Chat", "Stock", "Gossiping"]);
    expect(home.quickBoards().recent).toEqual(home.state.recents);
    expect(home.state.recentHistory.pinned).toEqual([
      { text: "C_Chat", auto: false }, { text: "Stock", auto: false },
    ]);
    expect(makeCore().home.state.recentHistory).toEqual(home.state.recentHistory);
    home.updateRecentHistory(history => unpinHistoryEntries(history, ["Stock"], options));
    expect(home.state.recentHistory.recent[0]).toEqual({ text: "Stock", uses: 0 });
    expect(listener).toHaveBeenCalledTimes(3);
    expect(enqueued).toHaveLength(0);
  });

  test("deleting a pinned current board stays deleted through background replies", () => {
    const { home, show } = makeCore();
    show(ARTICLE_LIST());
    home.updateRecentHistory(history => pinHistoryEntries(history, ["C_Chat"], { caseInsensitive: true }));
    expect(home.removeRecentBoards(["c_chat"])).toBe(true);
    show(ARTICLE_LIST());
    expect(home.state.recentHistory).toEqual(historyOf([]));
    show(mainMenu());
    show(ARTICLE_LIST());
    expect(home.state.recentHistory).toEqual({ pinned: [], recent: [{ text: "C_Chat", uses: 1 }] });
  });
});

describe("HomeDashboard：何時出現", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("主功能表 settle ⇒ 出現；離開主功能表 ⇒ 收起", () => {
    const { home, show } = makeCore();
    show(mainMenu());
    expect(home.state.visible).toBe(true);
    show(ARTICLE_LIST());
    expect(home.state.visible).toBe(false);
  });

  // A page of the stack kept while PTT is not on it, as after a reconnect (#587):
  // the dashboard would cover it. Nothing it does on the main menu is lost.
  test("a kept page lies over the main menu: the dashboard waits, then shows and does all it does on arrival", () => {
    const { core, home, show, enqueued } = makeCore();
    show(mainMenu());
    core.navigationStack = { keepsPageOverMain: true };
    show(mainMenu({ mail: true }));
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(home.state.visible).toBe(false);
    expect(enqueued).toEqual([]);
    core.navigationStack.keepsPageOverMain = false;
    home.recheck();
    expect(home.state).toMatchObject({ visible: true, newMail: true });
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(enqueued.map((c) => c.keys)).toEqual([ZA_FAV]);
  });

  test("a board visited before the kept page counts as visited again once the dashboard has shown", () => {
    const { core, home, show } = makeCore();
    show(ARTICLE_LIST());
    core.navigationStack = { keepsPageOverMain: true };
    show(mainMenu());
    core.navigationStack.keepsPageOverMain = false;
    home.recheck();
    const visited = home.state.recents.slice();
    expect(visited).toHaveLength(1);
    home.removeRecentBoards(visited);
    expect(home.state.recents).toEqual([]);
    show(ARTICLE_LIST());
    expect(home.state.recents).toEqual(visited);
  });

  // At home easy reading presents what the dashboard and its sheets offer; it
  // never lets the reader drive PTT's hidden main menu blind (#191).
  test("首頁打不支援的鍵／字／貼上 ⇒ 擋下、錯誤提示，一個 byte 都不送；面板留著", () => {
    const { home, show, key, hints, enqueued } = makeCore();
    show(mainMenu());
    expect(key("ArrowDown")).toBe(true);
    expect(key("r")).toBe(true);
    expect(key("z", { ctrlKey: true })).toBe(true);
    expect(home.refuseText("你好", "text")).toBe(true);
    expect(home.refuseText("q", "paste")).toBe(true);
    expect(hints).toEqual([
      { m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR },
      { m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR },
      { m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR },
      { m: unsupportedTextHint("首頁"), level: HINT_ERROR },
      { m: unsupportedPasteHint("首頁"), level: HINT_ERROR },
    ]);
    expect(home.state.visible).toBe(true);
    // Not commands: the browser's clipboard keys and our own F-key shortcuts.
    expect(key("c", { ctrlKey: true })).toBe(false);
    expect(key("F4")).toBe(false);
    expect(hints).toHaveLength(5);
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(enqueued.map((c) => c.keys)).toEqual([ZA_FAV]);
  });

  test("面板沒畫著、好讀關著、說明選單開著 ⇒ 鍵與字照舊（不歸首頁管）", () => {
    const a = makeCore();
    a.show(ARTICLE_LIST());
    expect(a.key("ArrowDown")).toBe(false);
    expect(a.home.refuseText("q", "paste")).toBe(false);

    const b = makeCore();
    b.show(mainMenu());
    try {
      prefOverride.enableEasyReading = false;
      b.home.evaluateNow();
      expect(b.key("ArrowDown")).toBe(false);
      expect(b.home.refuseText("q", "text")).toBe(false);
    } finally {
      delete prefOverride.enableEasyReading;
    }

    // The help menu owns the keys while it is up (its sheet, PTT's help screen).
    const c = makeCore();
    c.show(mainMenu());
    c.core.helpMenu.phase = "open";
    expect(c.key("q")).toBe(false);
    expect(a.hints.concat(b.hints, c.hints)).toEqual([]);
  });

  // The help menu over home: PTT shows its help screen, the dashboard stays the
  // page under the sheet for the whole visit (help_menu.expect / holding).
  test("首頁按 h ⇒ 送出、hold 住；說明選單期間面板一直在；離開回主功能表照常", () => {
    const { core, home, show, key, enqueued, hints } = makeCore();
    show(mainMenu());
    expect(key("h")).toBe(false);
    expect(core.helpMenu.holding).toBe(true);
    expect(hints).toEqual([]);
    show(HELP_SCREEN());
    expect(home.state.visible).toBe(true);
    // The help visit owns the wire: no Ctrl+Z f under it.
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS * 4);
    expect(enqueued).toHaveLength(0);
    expect(home.state.visible).toBe(true);
    // The sheet closed: the hold ends as PTT's main menu comes back.
    core.helpMenu.holding = false;
    show(mainMenu());
    expect(home.state.visible).toBe(true);
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(enqueued.map((c) => c.keys)).toEqual([ZA_FAV]);
  });

  // PTT's 選擇看板 is `s` and `S`; both open the board search sheet.
  test("首頁按 s／S ⇒ 開看板搜尋、吞掉鍵、不送、不提示；開不了就擋下", () => {
    const { core, show, key, enqueued, hints } = makeCore();
    const opened = [];
    core.openSearchModal = (kind) => (opened.push(kind), true);
    show(mainMenu());
    expect(key("S", { shiftKey: true })).toBe(true);
    expect(key("s")).toBe(true);
    expect(opened).toEqual(["board", "board"]);
    expect(hints).toEqual([]);
    expect(enqueued).toHaveLength(0);

    const b = makeCore();
    b.show(mainMenu());
    b.core.openSearchModal = () => false;
    expect(b.key("S", { shiftKey: true })).toBe(true);
    expect(b.hints).toEqual([{ m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR }]);

    const c = makeCore();
    c.show(mainMenu());
    expect(c.key("s")).toBe(true);
    expect(c.hints).toEqual([{ m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR }]);
  });

  // #222: home asks for the sheet as its requester, so the sheet's rows follow
  // the keys home takes once the sheet has left PTT's help screen.
  test("help at home: home is the requester, and only the keys home takes are available", () => {
    const { core, home, show, key } = makeCore();
    show(mainMenu());
    key("h");
    expect(core.helpMenu.requester).toBe(home);
    expect(home.wouldRefuse({ key: "s" })).toBe(false);
    expect(home.wouldRefuse({ key: "S" })).toBe(false);
    for (const k of ["ArrowDown", "Enter", "q", "a", "f", "c"]) {
      expect([k, home.wouldRefuse({ key: k })]).toEqual([k, true]);
    }
    expect(home.wouldRefuse({ key: "x", ctrlKey: true })).toBe(true);
  });

  // #222: the help sheet opens at the keypress, a modal before the key's own
  // keypress: home sends the help key itself and stops the keydown.
  test("help at home while the sheet opens: the key is sent from the keydown", () => {
    for (const [k, mods] of [["h"], ["H", { shiftKey: true }], ["?"]]) {
      const { core, show, key, hints } = makeCore();
      const sent = [];
      core.view._send = (b) => sent.push(b);
      const expectHelp = core.helpMenu.expect;
      core.helpMenu.expect = function (requester) {
        expectHelp.call(this, requester);
        this.phase = "loading";
      };
      show(mainMenu());
      expect(key(k, mods)).toBe(true);
      expect(sent).toEqual([k]);
      expect(core.helpMenu.holding).toBe(true);
      expect(hints).toEqual([]);
    }
  });

  test("首頁按 H／? ⇒ 與 h 一樣：送出、hold 住、面板留著", () => {
    for (const [k, mods] of [["H", { shiftKey: true }], ["?", undefined]]) {
      const { core, home, show, key, hints } = makeCore();
      show(mainMenu());
      expect(key(k, mods)).toBe(false);
      expect(core.helpMenu.holding).toBe(true);
      expect(hints).toEqual([]);
      expect(home.state.visible).toBe(true);
    }
  });

  test("說明選單交給原生（hold 解除時還在說明畫面）⇒ 面板收起，原生畫面照舊", () => {
    const { core, home, show, key } = makeCore();
    show(mainMenu());
    key("h");
    show(HELP_SCREEN());
    expect(home.state.visible).toBe(true);
    // _toNative or the hold timeout: no new frame comes, the dashboard still goes.
    core.helpMenu.holding = false;
    vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS);
    expect(home.state.visible).toBe(false);
  });

  test("抓我的最愛途中按 h ⇒ 擋下（說明選單會落在我的最愛上）", () => {
    const { core, home, show, key, hints } = makeCore();
    show(mainMenu());
    home.fetchFavorites();
    expect(key("h")).toBe(true);
    expect(core.helpMenu.holding).toBe(false);
    expect(hints).toEqual([{ m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR }]);
  });

  // The easy-reading switch is the one way to PTT's own main menu (#191): the
  // switch at home takes the dashboard away at once, without waiting for a key.
  test("在首頁切好讀開關 ⇒ 面板立刻跟著收起／出現（evaluateNow），不必等下一個畫面", () => {
    const { home, show } = makeCore();
    show(mainMenu());
    expect(home.state.visible).toBe(true);
    try {
      prefOverride.enableEasyReading = false;
      home.evaluateNow();
      expect(home.state.visible).toBe(false);
      prefOverride.enableEasyReading = true;
      home.evaluateNow();
      expect(home.state.visible).toBe(true);
    } finally {
      delete prefOverride.enableEasyReading;
    }
  });

  // An AID run or search backtracking escapes to the main menu and jumps on to a
  // board: the menu is a screen it passes, not the home the reader came back to.
  test("序列化操作途經主功能表 ⇒ 不出現；操作結束時還停在主功能表 ⇒ 出現", () => {
    const { core, home, show } = makeCore();
    core.aidNavigation = { active: true };
    show(mainMenu());
    expect(home.state.visible).toBe(false);
    show(ARTICLE_LIST());
    core.aidNavigation.active = false;
    vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS);
    expect(home.state.visible).toBe(false);

    core.aidNavigation.active = true;
    show(mainMenu());
    core.aidNavigation.active = false;
    vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS);
    expect(home.state.visible).toBe(true);
  });

  // A link that waited for the login leaves from the very main menu the login
  // reaches, under a dashboard that is on screen (#464).
  test("a route that passes the main menu under a visible dashboard ⇒ the dashboard stays", () => {
    const { core, home, show } = makeCore();
    show(mainMenu());
    expect(home.state.visible).toBe(true);
    const seen = [];
    home.onChange((state) => seen.push(state.visible));
    core.aidNavigation = { active: true };
    show(mainMenu());
    vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS * 2);
    expect(seen).not.toContain(false);
    show(ARTICLE_LIST());
    expect(home.state.visible).toBe(false);
  });

  // The board's list is a page a route to an article passes (#464).
  test("a route to an article ⇒ the dashboard stays over the drawn article list, until the article", () => {
    const { core, home, show } = makeCore();
    show(mainMenu());
    core.aidNavigation = { active: true, endsInArticle: () => true };
    show(ARTICLE_LIST());
    vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS * 2);
    expect(home.state.visible).toBe(true);
    // The article's first bytes: easy reading draws it once the screen settles.
    core.buf.pageState = 3;
    vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS * 2);
    expect(home.state.visible).toBe(true);
    core.buf.settledPageState = 3;
    show(ARTICLE_LIST());
    expect(home.state.visible).toBe(false);
  });

  test("a route to an article that ends on the list ⇒ the dashboard leaves", () => {
    const { core, home, show } = makeCore();
    show(mainMenu());
    core.aidNavigation = { active: true, endsInArticle: () => true };
    show(ARTICLE_LIST());
    core.aidNavigation.active = false;
    vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS);
    expect(home.state.visible).toBe(false);
  });

  // A route the app drives from home meets the board's entry screen (notes,
  // poll question) and its list before the list is drawn; the view keeps the
  // old main menu on the grid all the while, so the dashboard must stay
  // instead of uncovering it (#430).
  describe("a board's screens during a route", () => {
    const entryFrame = (last, row0 = "") => {
      const rowTexts = Array.from({ length: ROWS }, () => "");
      rowTexts[0] = row0;
      rowTexts[ROWS - 1] = last;
      return { rowTexts, rows: ROWS, curX: 0, curY: 5 };
    };
    const NOTES = () => entryFrame("                    [請按任意鍵繼續]", "看板進板畫面");
    const POLL = () => {
      const f = entryFrame("", "本看板正在進行以下投票：");
      f.rowTexts[2] = "(1) Android 板規修訂意見調查";
      f.rowTexts[22] = "現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : ";
      f.curX = 48;
      f.curY = 22;
      return f;
    };

    test.each([
      ["notes (pressanykey)", NOTES],
      ["poll question", POLL],
    ])("stays visible on the %s while a route is active", (_name, frame) => {
      const { core, home, show } = makeCore();
      show(mainMenu());
      expect(home.state.visible).toBe(true);
      core.aidNavigation = { active: true };
      core.view.showsHeldGrid = () => true;
      show(frame());
      expect(home.state.visible).toBe(true);
    });

    test("hides on the article list once the list is drawn while a route is active", () => {
      const { core, home, show } = makeCore();
      show(mainMenu());
      expect(home.state.visible).toBe(true);
      core.aidNavigation = { active: true };
      core.view.showsHeldGrid = () => true;
      show(NOTES());
      expect(home.state.visible).toBe(true);
      core.view.showsHeldGrid = () => false;
      show(ARTICLE_LIST());
      expect(home.state.visible).toBe(false);
    });

    // PTT's list can arrive in two parts: its first part is no list the app
    // can draw yet, so the old main menu stays on the grid.
    test("stays visible on the article list not drawn yet, and hides once it is drawn", () => {
      const { core, home, show } = makeCore();
      show(mainMenu());
      expect(home.state.visible).toBe(true);
      core.aidNavigation = { active: true };
      let held = true;
      core.view.showsHeldGrid = () => held;
      show(NOTES());
      show(ARTICLE_LIST());
      expect(home.state.visible).toBe(true);
      vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS);
      expect(home.state.visible).toBe(true);
      held = false;
      vi.advanceTimersByTime(HOME_TRANSIT_RECHECK_MS);
      expect(home.state.visible).toBe(false);
    });

    test.each([
      ["notes (pressanykey)", NOTES],
      ["poll question", POLL],
    ])("hides on the %s when no route is active", (_name, frame) => {
      const { core, home, show } = makeCore();
      show(mainMenu());
      expect(home.state.visible).toBe(true);
      core.aidNavigation = { active: false };
      show(frame());
      expect(home.state.visible).toBe(false);
    });
  });

  test("新信提示跟著標題列", () => {
    const { home, show } = makeCore();
    show(mainMenu({ mail: true }));
    expect(home.state.newMail).toBe(true);
    show(mainMenu());
    expect(home.state.newMail).toBe(false);
  });

  test("文章列表 settle ⇒ 記進最近看板", () => {
    const { home, show } = makeCore();
    show(ARTICLE_LIST());
    expect(home.state.recents).toEqual(["C_Chat"]);
  });

  test("進了我的最愛裡的看板、最新一篇讀過了 ⇒ 該板不再標有新文章；一個 byte 都不送", () => {
    const { home, show, enqueued } = makeCore();
    home._set({ boards: [{ name: "C_Chat", desc: "", unread: true }, { name: "Stock", desc: "", unread: true }] });
    show(listFrame("C_Chat", [[1, " "], [2, "+"]]));
    expect(home.state.boards[0].unread).toBe(true);
    // 讀完最新一篇退回列表（FULLUPDATE 重畫這一頁）。
    show(listFrame("C_Chat", [[1, " "], [2, " "]], { cursorAt: 1 }));
    show(mainMenu());
    expect(home.state.boards.map((b) => b.unread)).toEqual([false, true]);
    expect(enqueued).toHaveLength(0);
  });

  test("逛的時候來了新文章（最新一篇變 +）⇒ 標回有新文章；看不出來的幀不動", () => {
    const { home, show } = makeCore();
    home._set({ boards: [{ name: "C_Chat", desc: "", unread: false }] });
    show(fullPage("C_Chat", "+"));
    expect(home.state.boards[0].unread).toBe(false);
    show(listFrame("C_Chat", [[1, " "], [2, " "], [3, "+"]]));
    expect(home.state.boards[0].unread).toBe(true);
    show(listFrame("C_Chat", [[1, " "], [2, " "], [3, " "]], { foot: " 系列文章  (y)回應 " }));
    expect(home.state.boards[0].unread).toBe(true);
  });

  test("使用者自己開原生的我的最愛 ⇒ 照抄這一頁的 ˇ", () => {
    const { home, show } = makeCore();
    home._set({ boards: [{ name: "Board1", desc: "", unread: true }, { name: "Board2", desc: "", unread: false }] });
    show(favScreen(boards(1, 2, (n) => n === 2)));
    expect(home.state.boards.map((b) => b.unread)).toEqual([false, true]);
  });

  test("不在主功能表的 settle 只讀頭尾兩列（每次 settle 都跑，不讀滿整頁）", () => {
    const { core, home, show } = makeCore();
    const spy = vi.spyOn(core.buf, "getRowText");
    show(ARTICLE_LIST());
    expect(spy).toHaveBeenCalledTimes(2);
    expect(home.state.recents).toEqual(["C_Chat"]);
    // 有我的最愛、但這個板不在裡面：也不必讀滿。
    home._set({ boards: [{ name: "Stock", desc: "", unread: true }] });
    spy.mockClear();
    show(ARTICLE_LIST());
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockClear();
    show(mainMenu());
    expect(spy.mock.calls.length).toBeGreaterThan(2);
    expect(home.state.visible).toBe(true);
  });
});

describe("HomeDashboard：自動抓我的最愛", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("面板出現後等 AUTO_FETCH_DELAY_MS 才送 Ctrl+Z f；擋下的鍵不在線上，不耽誤它", () => {
    const a = makeCore();
    a.show(mainMenu());
    expect(a.enqueued).toHaveLength(0);
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(a.enqueued.map((c) => c.keys)).toEqual([ZA_FAV]);

    // A refused key sends nothing: Ctrl+Z f goes out on time.
    const b = makeCore();
    b.show(mainMenu());
    b.key("ArrowDown");
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(b.enqueued.map((c) => c.keys)).toEqual([ZA_FAV]);

    // The help key is on the wire: Ctrl+Z f must not race it.
    const c = makeCore();
    c.show(mainMenu());
    c.key("h");
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(c.enqueued).toHaveLength(0);

    // A sheet over home (the board search) holds it as well.
    const d = makeCore();
    d.show(mainMenu());
    d.core.modalShown = true;
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(d.enqueued).toHaveLength(0);
  });

  test("線路上有別人的事（deep link 還在排程）⇒ 不抓", () => {
    const { core, enqueued, show } = makeCore();
    core.deepLinkController = { hasPending: () => true };
    show(mainMenu());
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(enqueued).toHaveLength(0);
  });

  test("一頁：Ctrl+Z f → 讀頁 → q；回到主功能表才更新清單", () => {
    const { core, home, enqueued, show, land } = makeCore();
    show(mainMenu());
    expect(home.fetchFavorites()).toBe(true);
    expect(core[HOME_FAV_FETCH_FLAG]).toBe(true);
    expect(serializedOpHint(core)).toBe(i18n("home_updatingBusy"));
    expect(enqueued[0].fullRepaint).toBe(true);
    land(enqueued[0], favScreen(boards(1, 3, (n) => n === 2)));
    expect(home.state.visible).toBe(true); // 途中畫面離開主功能表，面板照樣在
    expect(home.state.fetching).toBe(true);
    expect(enqueued.map((c) => c.keys)).toEqual([ZA_FAV, "q"]);
    expect(enqueued[1].expect(null, favScreen(boards(1, 3)))).toBe(false);
    land(enqueued[1], mainMenu());
    expect(home.state.fetching).toBe(false);
    expect(core[HOME_FAV_FETCH_FLAG]).toBe(false);
    expect(home.state.boards.map((b) => [b.name, b.unread])).toEqual([
      ["Board1", false],
      ["Board2", true],
      ["Board3", false],
    ]);
    expect(home.state.visible).toBe(true);
  });

  test("進來停在第 2 頁：先跳 1 → 第 1 頁滿了跳 21 → 第 2 頁不滿 → 跳回原游標 25 → q", () => {
    const { home, enqueued, show, land } = makeCore();
    show(mainMenu());
    home.fetchFavorites();
    land(enqueued[0], favScreen(boards(21, 30), { cursorNum: 25 }));
    expect(enqueued.at(-1).keys).toBe("1\r");
    expect(enqueued.at(-1).expect(null, favScreen(boards(21, 30), { cursorNum: 25 }))).toBe(false);
    land(enqueued.at(-1), favScreen(boards(1, 20)));
    expect(enqueued.at(-1).keys).toBe("21\r");
    land(enqueued.at(-1), favScreen(boards(21, 30), { cursorNum: 21 }));
    expect(enqueued.at(-1).keys).toBe("25\r");
    land(enqueued.at(-1), favScreen(boards(21, 30), { cursorNum: 25 }));
    expect(enqueued.at(-1).keys).toBe("q");
    land(enqueued.at(-1), mainMenu());
    expect(home.state.boards).toHaveLength(30);
    expect(enqueued.map((c) => c.keys)).toEqual([ZA_FAV, "1\r", "21\r", "25\r", "q"]);
  });

  test("剛好 20 個：跳 21 被夾回最後一項（同一頁）＝沒有下一頁，不重複收", () => {
    const { home, enqueued, show, land } = makeCore();
    show(mainMenu());
    home.fetchFavorites();
    land(enqueued[0], favScreen(boards(1, 20)));
    expect(enqueued.at(-1).keys).toBe("21\r");
    land(enqueued.at(-1), favScreen(boards(1, 20), { cursorNum: 20 }));
    expect(enqueued.at(-1).keys).toBe("1\r"); // 回到進來時的游標
    land(enqueued.at(-1), favScreen(boards(1, 20)));
    expect(enqueued.at(-1).keys).toBe("q");
    land(enqueued.at(-1), mainMenu());
    expect(home.state.boards).toHaveLength(20);
  });

  test(`最多讀 ${FAV_MAX_PAGES} 頁`, () => {
    const { home, enqueued, show, land } = makeCore();
    show(mainMenu());
    home.fetchFavorites();
    for (let p = 0; p < FAV_MAX_PAGES; ++p) {
      const top = p * 20 + 1;
      land(enqueued.at(-1), favScreen(boards(top, top + 19), { cursorNum: p === 0 ? 1 : top }));
    }
    expect(enqueued.at(-1).keys).toBe("1\r");
    land(enqueued.at(-1), favScreen(boards(1, 20)));
    land(enqueued.at(-1), mainMenu());
    expect(home.state.boards).toHaveLength(FAV_MAX_PAGES * 20);
  });

  test("落地認不出（不是我的最愛）⇒ 失敗：面板留著、提示、不再自動抓", () => {
    const { core, home, enqueued, hints, show } = makeCore();
    show(mainMenu());
    home.fetchFavorites();
    expect(enqueued[0].expect(null, favScreen(boards(1, 3), { foot: ALL_FOOT }))).toBe(false);
    enqueued[0].onFail("miss");
    expect(home.state.fetching).toBe(false);
    expect(core[HOME_FAV_FETCH_FLAG]).toBe(false);
    expect(hints.at(-1)).toEqual({ m: i18n("home_updateFailed"), level: HINT_ERROR });
    // PTT's answer comes late: the dashboard stays over it.
    show(favScreen(boards(1, 3)));
    expect(home.state.visible).toBe(true);
    show(mainMenu());
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(enqueued).toHaveLength(1);
  });

  // PTT standing in its favorites would read the board's own keys as commands.
  test("a board opened after a read PTT did not answer asks where PTT is first", () => {
    const { home, enqueued, show, land } = makeCore();
    show(mainMenu());
    home.fetchFavorites();
    enqueued[0].onFail("timeout");
    expect(home.openBoard("C_Chat")).toBe(true);
    expect(enqueued.at(-1).keys).toBe("\f");
    land(enqueued.at(-1), favScreen(boards(1, 3)));
    expect(enqueued.at(-1).keys).toBe("q");
    land(enqueued.at(-1), mainMenu());
    expect(enqueued.at(-1).keys).toBe("s");
  });

  describe("an open while the favorites are read (#472)", () => {
    const reading = () => {
      const world = makeCore();
      world.core.articleGestures = {
        captureHomeLayer: vi.fn(),
        captureHomeListLayer: vi.fn(),
        dropPendingLayer: vi.fn(),
        pagePresented: vi.fn(),
        entry: { restartBound: vi.fn() }
      };
      world.home._set({ boards: [{ name: "Before", unread: false }], fetchedAt: 1 });
      world.show(mainMenu());
      world.home.fetchFavorites();
      return world;
    };

    test("the read's 「更新中」 goes at the tap, the step in flight keeps its answer, and s goes out on the main menu", () => {
      const { core, home, enqueued, land } = reading();
      let copied = null;
      core.articleGestures.captureHomeLayer = vi.fn(() => { copied = home.state; });
      expect(home.openBoard("C_Chat")).toBe(true);
      expect(copied).toMatchObject({ fetching: false, boards: [{ name: "Before" }] });
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV]);
      land(enqueued[0], favScreen(boards(21, 30), { cursorNum: 25 }));
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV, "q"]);
      expect(home.state.visible).toBe(true);
      land(enqueued[1], mainMenu());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV, "q", "s"]);
      expect(core.articleGestures.entry.restartBound).toHaveBeenCalled();
      expect(home.state).toMatchObject({ fetching: false, boards: [{ name: "Before" }], fetchedAt: 1, failedAt: null });
    });

    test("stopped past the first page: PTT's cursor goes back before q", () => {
      const { home, enqueued, land } = reading();
      land(enqueued[0], favScreen(boards(21, 30), { cursorNum: 25 }));
      home.openMail();
      land(enqueued.at(-1), favScreen(boards(1, 20)));
      expect(enqueued.at(-1).keys).toBe("25\r");
      land(enqueued.at(-1), favScreen(boards(21, 30), { cursorNum: 25 }));
      land(enqueued.at(-1), mainMenu());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV, "1\r", "25\r", "q", "\x1am"]);
    });

    test("nothing reads again on its own, the first visit included; the reader's update does", () => {
      const { home, enqueued, show, land } = reading();
      home._set({ boards: null, fetchedAt: null });
      home.openBoardGroups();
      land(enqueued[0], favScreen(boards(1, 3)));
      land(enqueued[1], mainMenu());
      const sent = enqueued.length;
      land(enqueued.at(-1), ARTICLE_LIST());
      show(mainMenu());
      vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS * 3);
      expect(enqueued).toHaveLength(sent);
      expect(home.state).toMatchObject({ visible: true, fetching: false, boards: null });
      expect(home.fetchFavorites()).toBe(true);
      expect(home.state.fetching).toBe(true);
    });

    test("a second open before PTT is back: refused with the wait hint", () => {
      const { core, home, enqueued, hints, land } = reading();
      home.openMail();
      for (const open of [() => home.openBoard("C_Chat"), () => home.openUsers(), () => home.openBoardGroups(), () => home.openMail()])
        expect(open()).toBe(false);
      expect(hints.map(h => h.m)).toEqual(Array(4).fill(i18n("searchModal_busy")));
      expect(core.articleGestures.captureHomeLayer).not.toHaveBeenCalled();
      land(enqueued[0], favScreen(boards(1, 3)));
      land(enqueued[1], mainMenu());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV, "q", "\x1am"]);
    });

    test("left by Back meanwhile: PTT goes to the main menu and no board is entered", () => {
      const { core, home, enqueued, land } = reading();
      home.openBoard("C_Chat");
      const open = core.articleGestures.captureHomeLayer.mock.calls[0][1];
      open.abandon();
      land(enqueued[0], favScreen(boards(1, 3)));
      land(enqueued[1], mainMenu());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV, "q"]);
      expect(open.pending).toBe(false);
    });

    test("PTT does not answer: the open fails, the dashboard stays over its favorites, and the next open asks where PTT is", () => {
      const { core, home, enqueued, hints, show, land } = reading();
      home.openBoard("C_Chat");
      enqueued[0].onFail("timeout");
      expect(hints.at(-1)).toEqual({ m: i18n("home_openBoardLater").replace("{0}", "C_Chat"), level: HINT_ERROR });
      expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
      show(favScreen(boards(1, 3)));
      expect(home.state).toMatchObject({ visible: true, fetching: false, boards: [{ name: "Before" }] });

      expect(home.openMail()).toBe(true);
      expect(enqueued.at(-1).keys).toBe("\f");
      land(enqueued.at(-1), favScreen(boards(1, 3)));
      expect(enqueued.at(-1).keys).toBe("q");
      land(enqueued.at(-1), mainMenu());
      expect(enqueued.at(-1).keys).toBe("\x1am");
    });

    test("PTT did not answer but stands at the main menu: the next open sends no q", () => {
      const { home, enqueued, land } = reading();
      home.openMail();
      enqueued[0].onFail("timeout");
      home.openMail();
      land(enqueued.at(-1), mainMenu());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV, "\f", "\x1am"]);
    });
  });

  // #359: the favorites change only on the reader's refresh, however long
  // ago they were read.
  test("once read, home does not read the favorites again on its own, even an hour later", () => {
    const { home, enqueued, show, land } = makeCore();
    show(mainMenu());
    home.fetchFavorites();
    land(enqueued[0], favScreen(boards(1, 3)));
    land(enqueued[1], mainMenu());
    show(ARTICLE_LIST());
    show(mainMenu());
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS);
    expect(enqueued).toHaveLength(2);
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    show(ARTICLE_LIST());
    show(mainMenu());
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS * 4);
    expect(enqueued).toHaveLength(2);
  });

  test("不在主功能表 ⇒ fetchFavorites 不送", () => {
    const { home, enqueued, show } = makeCore();
    show(ARTICLE_LIST());
    expect(home.fetchFavorites()).toBe(false);
    expect(enqueued).toHaveLength(0);
  });
});

// #494, #446: PTT goes silent on a board opened from the dashboard. The page
// the reader left is theirs again and PTT's late screens change nothing.
describe("HomeDashboard: an open PTT does not finish", () => {
  const NOTES = () => { const f = ARTICLE_LIST(); return { ...f, rowTexts: f.rowTexts.map((t, r) => r === 0 ? "" : r === ROWS - 1 ? "請按任意鍵繼續" : r < 4 ? "公告" : "") }; };
  const opening = () => {
    const world = makeCore();
    world.core.articleGestures = {
      captureHomeLayer: vi.fn(),
      dropPendingLayer: vi.fn(),
      pagePresented: vi.fn(),
      entry: { restartBound: vi.fn() }
    };
    world.core.connectedUrl = { easyReadingSupported: true };
    world.show(mainMenu());
    world.home._set({ boards: [{ name: "C_Chat", unread: false }], fetchedAt: Date.now() });
    world.home.openBoard("C_Chat");
    // PTT took the name and shows the board's notes.
    world.land(world.enqueued[0], NOTES());
    world.open = world.core.articleGestures.captureHomeLayer.mock.calls[0][1];
    return world;
  };

  test("lost at the board's entry screen: the loading page goes, the dashboard shows with the message and stays", () => {
    const { core, home, hints, show, open } = opening();
    expect(home.state.visible).toBe(false);
    open.lose();
    expect(core.articleGestures.dropPendingLayer).toHaveBeenCalledTimes(1);
    expect(home.state.visible).toBe(true);
    expect(home.holdsLostOpen()).toBe(true);
    expect(hints).toEqual([{ m: i18n("home_openBoardFailed").replace("{0}", "C_Chat"), level: HINT_ERROR }]);
    const recents = home.state.recents;
    for (const late of [NOTES(), ARTICLE_LIST(), favScreen(boards(1, 3))]) {
      show(late);
      expect(home.state.visible).toBe(true);
      expect(home.passesList()).toBe(true);
    }
    // The board PTT entered late is no visit of the reader's.
    expect(home.state.recents).toEqual(recents);
  });

  test("the next open brings PTT to the main menu first, each key on the screen it is for", () => {
    const { home, enqueued, land, open } = opening();
    open.lose();
    const sent = enqueued.length;
    home.openMail();
    expect(enqueued.at(-1).keys).toBe("\f");
    land(enqueued.at(-1), NOTES());
    expect(enqueued.at(-1).keys).toBe(" ");
    land(enqueued.at(-1), favScreen(boards(1, 3)));
    expect(enqueued.at(-1).keys).toBe("q");
    land(enqueued.at(-1), mainMenu());
    expect(enqueued.slice(sent).map(c => c.keys)).toEqual(["\f", " ", "q", ZA_MAIL]);
    expect(home.holdsLostOpen()).toBe(false);
  });

  test("PTT inside the board: the page route brings it back, and the next open goes on when it arrives", () => {
    const { core, home, enqueued, land, show, open } = opening();
    core.pageRoute.bring = vi.fn(() => true);
    open.lose();
    home.openMail();
    land(enqueued.at(-1), ARTICLE_LIST());
    expect(core.pageRoute.bring).toHaveBeenCalledTimes(1);
    expect(home.state.visible).toBe(true);
    show(mainMenu());
    core.pageRoute.bring.mock.calls[0][1]({ arrived: true });
    expect(enqueued.at(-1).keys).toBe(ZA_MAIL);
  });

  test("PTT silent on the way back too: the dashboard stays held, with that open's message", () => {
    const { home, enqueued, hints, open } = opening();
    open.lose();
    home.openMail();
    enqueued.at(-1).onFail("timeout");
    expect(home.holdsLostOpen()).toBe(true);
    expect(hints.at(-1)).toEqual({ m: i18n("home_openMailFailed"), level: HINT_ERROR });
  });

  test("at rest while held, no longer once something brings PTT back", () => {
    const { home, enqueued, land, open } = opening();
    expect(home.restsHeld()).toBe(false);
    open.lose();
    expect(home.restsHeld()).toBe(true);
    home.openMail();
    expect(home.restsHeld()).toBe(false);
    land(enqueued.at(-1), mainMenu());
    expect(home.restsHeld()).toBe(false);
  });

  test("help brings PTT to the main menu first, then asks PTT for it with the sheet loading", () => {
    const { core, home, enqueued, hints, key, land, open } = opening();
    const order = [];
    core.view._send = (b) => order.push(b);
    core.helpMenu.expect = function (requester) {
      order.push("sheet");
      Object.assign(this, { requester, holding: true, phase: "loading" });
    };
    open.lose();
    const told = hints.length;
    const sent = enqueued.length;
    expect(key("h")).toBe(true);
    land(enqueued.at(-1), NOTES());
    expect(order).toEqual([]);
    land(enqueued.at(-1), mainMenu());
    expect(enqueued.slice(sent).map(c => c.keys)).toEqual(["\f", " "]);
    expect(order).toEqual(["sheet", "h"]);
    expect(core.helpMenu.requester).toBe(home);
    expect(home.state.visible).toBe(true);
    expect(hints).toHaveLength(told);
  });

  test("help with PTT silent on the way back: no sheet, no key, and the reader is told PTT did not follow", () => {
    const { core, home, enqueued, hints, key, open } = opening();
    core.view._send = vi.fn();
    open.lose();
    key("h");
    enqueued.at(-1).onFail("timeout");
    expect(core.view._send).not.toHaveBeenCalled();
    expect(core.helpMenu.holding).toBe(false);
    expect(home.restsHeld()).toBe(true);
    expect(hints.at(-1).m).toBe(i18n("stack_pttNotFollowing"));
  });

  // An answer of the failed open can still be on its way behind that screen.
  test("PTT at the main menu again by itself: the next open still asks where it is", () => {
    const { home, enqueued, show, open } = opening();
    open.lose();
    show(mainMenu());
    home.openMail();
    expect(enqueued.at(-1).keys).toBe("\f");
  });

  test("the hold ends with the connection, with easy reading, and once another operation drives PTT", () => {
    for (const end of [
      ({ core }) => { core.conn = { isConnected: true }; },
      () => { prefOverride.enableEasyReading = false; },
      ({ core }) => { core.aidNavigation = { active: true }; }
    ]) {
      const world = opening();
      world.open.lose();
      end(world);
      world.show(ARTICLE_LIST());
      expect(world.home.holdsLostOpen()).toBe(false);
      delete prefOverride.enableEasyReading;
    }
  });
});

describe("HomeDashboard：動作都接到原生鍵", () => {
  test('a known board uses the batched search when the site supports easy reading', () => {
    const { core, home, enqueued, show } = makeCore();
    core.connectedUrl = { easyReadingSupported: true };
    show(mainMenu());
    expect(home.openBoard('C_Chat')).toBe(true);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].keys).toBe('sC_Chat\r`');
  });

  // A Back while the board's page loads leaves the open (#452).
  test("a board opens as an open a Back may leave, which the dashboard resumes when PTT never left it", () => {
    const { core, home, enqueued, show } = makeCore();
    core.connectedUrl = { easyReadingSupported: true };
    core.articleGestures = { captureHomeLayer: vi.fn(), pagePresented: vi.fn() };
    show(mainMenu());
    expect(home.openBoard("C_Chat")).toBe(true);
    const [board, open] = core.articleGestures.captureHomeLayer.mock.calls[0];
    expect(board).toBe("C_Chat");
    expect(open.kind).toBe(PAGE.ARTICLE_LIST);
    expect(enqueued).toHaveLength(1);
    // Left before PTT took a key: the dashboard is the page shown again.
    home.rootElement = () => ({});
    open.resumeLeft();
    expect(core.articleGestures.pagePresented).toHaveBeenCalledWith(PAGE.HOME);
  });

  test("點看板 ＝ 搜尋彈窗同一條 s<板>⏎", () => {
    const { home, enqueued, show } = makeCore();
    show(mainMenu());
    expect(home.openBoard("C_Chat")).toBe(true);
    expect(enqueued[0].keys).toBe("s");
  });

  test("面板的「更新」＝ screen_refresh 同一個入口（冷卻、忙碌提示）；沒有它才直接抓", () => {
    const { core, home, show, enqueued } = makeCore();
    show(mainMenu());
    core.screenRefresh = { refresh: vi.fn(() => true) };
    expect(home.refresh()).toBe(true);
    expect(core.screenRefresh.refresh).toHaveBeenCalledWith("button");
    expect(enqueued).toHaveLength(0);
    delete core.screenRefresh;
    expect(home.refresh()).toBe(true);
    expect(enqueued[0].keys).toBe(ZA_FAV);
  });

  test("閱讀紀錄：面板沒畫著量不到", () => {
    const { home, show } = makeCore();
    show(ARTICLE_LIST());
    expect(home.readingPosition()).toBeNull();
  });

  test("開信箱 ＝ Ctrl+Z m, done once PTT shows the mail list", () => {
    const { home, enqueued, show } = makeCore();
    show(mainMenu({ mail: true }));
    expect(home.openMail()).toBe(true);
    expect(enqueued[0].keys).toBe(ZA_MAIL);
    expect(enqueued[0].expect(null, mainMenu())).toBe(false);
    expect(enqueued[0].expect(null, MAIL_LIST())).toBe(true);
    // Any other screen is not the mailbox: the step misses and fails fast.
    expect(enqueued[0].expect(null, ARTICLE_LIST())).toBe(false);
  });

  // A mail list easy reading does not present (one it cannot read) must not
  // sit behind the hold until the hold's own bound: it fails at once.
  test("開信箱 whose mail list easy reading does not present fails fast with the hint", async () => {
    vi.useFakeTimers();
    try {
      const { core, home, enqueued, hints, show, land } = makeCore();
      show(mainMenu());
      home.openMail();
      land(enqueued[0], MAIL_LIST());
      await Promise.resolve();
      expect(core.boardSearchHold && core.boardSearchHold.holding).toBe(true);
      vi.advanceTimersByTime(1500);
      expect(core.boardSearchHold).toBe(null);
      expect(hints.map((h) => h.m)).toContain(i18n("home_openMailFailed"));
    } finally {
      vi.useRealTimers();
    }
  });

  // The page stack (#224's pattern): the dashboard is copied before PTT
  // leaves the main menu, the mail list slides in over it once PTT shows the
  // list, and the copy goes when no list comes.
  describe("開信箱 in the page stack", () => {
    const withGestures = (core, { entered = true } = {}) => {
      const held = { kind: "home" };
      core.articleGestures = {
        holdHomeLayer: vi.fn(() => held),
        enterHomeLayer: vi.fn(() => entered),
        dropHomeLayer: vi.fn(),
      };
      return held;
    };

    test("the mail list slides in over the dashboard copied before it", () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, show, land } = makeCore();
        show(mainMenu());
        const held = withGestures(core);
        home.openMail();
        expect(core.articleGestures.holdHomeLayer).toHaveBeenCalled();
        land(enqueued[0], MAIL_LIST());
        expect(core.articleGestures.enterHomeLayer).toHaveBeenCalledWith(held, "【郵件選單】");
        // The entry holds the screen now; the hold lets go.
        expect(core.boardSearchHold).toBe(null);
        expect(core.articleGestures.dropHomeLayer).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    test("an empty mailbox drops the copy and slides nothing", async () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, show, land } = makeCore();
        show(mainMenu());
        const held = withGestures(core);
        home.openMail();
        land(enqueued[0], NO_MAIL());
        expect(core.articleGestures.dropHomeLayer).toHaveBeenCalledWith(held);
        expect(core.articleGestures.enterHomeLayer).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    test("a mailbox PTT does not open drops the copy", () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, show } = makeCore();
        show(mainMenu());
        const held = withGestures(core);
        home.openMail();
        enqueued[0].onFail("timeout");
        expect(core.articleGestures.dropHomeLayer).toHaveBeenCalledWith(held);
      } finally {
        vi.useRealTimers();
      }
    });

    test("a mail list that does not present drops the copy it slid over", async () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, hints, show, land } = makeCore();
        show(mainMenu());
        const held = withGestures(core);
        home.openMail();
        land(enqueued[0], MAIL_LIST());
        await Promise.resolve();
        vi.advanceTimersByTime(1500);
        expect(core.articleGestures.dropHomeLayer).toHaveBeenCalledWith(held);
        expect(hints.map((h) => h.m)).toContain(i18n("home_openMailFailed"));
      } finally {
        vi.useRealTimers();
      }
    });

    test("a mail list presented at once keeps the copy", async () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, hints, show, land } = makeCore();
        show(mainMenu());
        withGestures(core);
        core.listSession = { isMailList: () => true };
        home.openMail();
        core.buf.listRenderMode = "buffer";
        land(enqueued[0], MAIL_LIST());
        await Promise.resolve();
        vi.advanceTimersByTime(1500);
        expect(core.articleGestures.dropHomeLayer).not.toHaveBeenCalled();
        expect(hints.map((h) => h.m)).not.toContain(i18n("home_openMailFailed"));
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // #196: the mailbox opens from home with or without new mail, and the page
  // stays on screen (core.boardSearchHold, the hold term_view draws nothing
  // under) until list easy reading presents the mail list.
  test("開信箱 holds the page until list easy reading presents the mail list", async () => {
    vi.useFakeTimers();
    try {
      const { core, home, enqueued, show, land } = makeCore();
      show(mainMenu());
      expect(home.openMail()).toBe(true);
      expect(core.boardSearchHold && core.boardSearchHold.holding).toBe(true);
      land(enqueued[0], MAIL_LIST());
      await Promise.resolve();
      expect(core.boardSearchHold && core.boardSearchHold.holding).toBe(true);
      core.buf.listRenderMode = "buffer";
      core.listSession = { isMailList: () => true };
      show(MAIL_LIST());
      await Promise.resolve();
      expect(core.boardSearchHold).toBe(null);
      expect(core.view.navigationEnded).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("開信箱 that PTT cannot open lets the held frame go", () => {
    vi.useFakeTimers();
    try {
      const { core, home, enqueued, show } = makeCore();
      show(mainMenu());
      home.openMail();
      enqueued[0].onFail();
      expect(core.boardSearchHold).toBe(null);
      expect(core.view.navigationEnded).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // mail.c#m_read: an empty mailbox answers vmsg("您沒有來信") over the main
  // menu and waits for any key.
  test("開信箱 on an empty mailbox clears PTT's notice, says so, and stays home", async () => {
    vi.useFakeTimers();
    try {
      const { core, home, enqueued, hints, show, land } = makeCore();
      show(mainMenu());
      home.openMail();
      land(enqueued[0], NO_MAIL());
      expect(enqueued).toHaveLength(2);
      expect(enqueued[1].keys).toBe(" ");
      expect(enqueued[1].expect(null, NO_MAIL())).toBe(false);
      land(enqueued[1], mainMenu());
      await Promise.resolve();
      expect(core.boardSearchHold).toBe(null);
      expect(hints.map((h) => h.m)).toContain("信箱裡沒有信");
      expect(home.state.visible).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // #474: a Back while the dashboard waits for PTT's list cancels the open; the
  // dashboard stays while PTT is brought back.
  describe("開信箱 cancelled by a Back", () => {
    const LEFT = "\x1b[D";
    const start = () => {
      const world = makeCore();
      world.show(mainMenu());
      world.home.openMail();
      return world;
    };
    const texts = hints => hints.map(h => h.m);

    test("only an open under way takes the Back, and only the first one", () => {
      const { home, show, hints } = makeCore();
      show(mainMenu());
      expect(home.leaveOpen()).toBe(false);
      expect(home.takeBackKey()).toBe(false);
      home.openMail();
      expect(home.leaveOpen()).toBe(true);
      expect(home.leaveOpen()).toBe(false);
      // A further Back key gets the dashboard's own answer.
      expect(home.takeBackKey()).toBe(true);
      expect(texts(hints)).toEqual([UNSUPPORTED_KEY_HINT]);
    });

    test("PTT shows the list: its own Back goes out, and the list is no page of the reader's until PTT is back", () => {
      const { core, home, enqueued, hints, show, land } = start();
      expect(home.passesList(MAIL_LIST())).toBe(false);
      home.leaveOpen();
      land(enqueued[0], MAIL_LIST());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_MAIL, LEFT]);
      show(MAIL_LIST());
      expect(home.state.visible).toBe(true);
      expect(home.passesList(MAIL_LIST())).toBe(true);
      expect(enqueued[1].expect(null, MAIL_LIST())).toBe(false);
      land(enqueued[1], mainMenu());
      expect(home.state.visible).toBe(true);
      expect(home.passesList(MAIL_LIST())).toBe(false);
      expect(core.boardSearchHold).toBe(null);
      expect(hints).toEqual([]);
    });

    test("the last tap made meanwhile runs once PTT is back", () => {
      const { home, enqueued, land } = start();
      home.leaveOpen();
      expect(home.openBoard("C_Chat")).toBe(true);
      expect(home.openBoardGroups()).toBe(true);
      expect(home.openUsers()).toBe(true);
      expect(enqueued).toHaveLength(1);
      land(enqueued[0], MAIL_LIST());
      land(enqueued[1], mainMenu());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_MAIL, LEFT, "\x1au"]);
    });

    test("an empty mailbox: PTT's notice is cleared, and nothing is said", () => {
      for (const early of [true, false]) {
        const { home, enqueued, hints, land } = start();
        if (early) home.leaveOpen();
        land(enqueued[0], NO_MAIL());
        if (!early) home.leaveOpen();
        land(enqueued[1], mainMenu());
        expect(enqueued.map(c => c.keys)).toEqual([ZA_MAIL, " "]);
        expect(hints).toEqual([]);
      }
    });

    test("a guest's 線上使用者: PTT never left its main menu, and no key goes out", () => {
      const { home, enqueued, hints, show, land } = makeCore();
      show(mainMenu());
      home.openUsers();
      home.leaveOpen();
      land(enqueued[0], mainMenu());
      expect(enqueued).toHaveLength(1);
      expect(hints).toEqual([]);
      expect(home.openUsers()).toBe(true);
      expect(enqueued).toHaveLength(2);
    });

    test("before PTT is back from its favorites: no key of the open goes out", () => {
      const { home, enqueued, show, land } = makeCore();
      show(mainMenu());
      home.fetchFavorites();
      home.openMail();
      expect(home.leaveOpen()).toBe(true);
      home.openBoard("C_Chat");
      land(enqueued[0], favScreen(boards(1, 3)));
      land(enqueued[1], mainMenu());
      expect(enqueued.map(c => c.keys)).toEqual([ZA_FAV, "q", "s"]);
    });

    test("no answer, or none to PTT's Back: the dashboard stays and says PTT did not follow; the next open leaves the list first", () => {
      for (const answered of [false, true]) {
        const { home, enqueued, hints, show, land } = start();
        home.leaveOpen();
        if (answered) land(enqueued[0], MAIL_LIST());
        enqueued.at(-1).onFail("timeout");
        expect(texts(hints)).toEqual([i18n("stack_pttNotFollowing")]);
        show(MAIL_LIST());
        expect(home.state.visible).toBe(true);
        // Whatever PTT shows of the open, no list session takes it.
        expect(home.passesList()).toBe(true);
        const sent = enqueued.length;
        home.openBoard("C_Chat");
        land(enqueued.at(-1), MAIL_LIST());
        land(enqueued.at(-1), mainMenu());
        expect(enqueued.slice(sent).map(c => c.keys)).toEqual(["\f", LEFT, "s"]);
      }
    });
  });

  // #229: the board groups are PTT's class root (Ctrl+Z c, menu.c za_cmds →
  // Class()), shown through the board list's easy reading.
  test("分組討論區 ＝ Ctrl+Z c，落地離開主功能表才算完成", () => {
    const { home, enqueued, show } = makeCore();
    show(mainMenu());
    expect(home.openBoardGroups()).toBe(true);
    expect(enqueued[0].keys).toBe("\x1ac");
    expect(enqueued[0].kind).toBe("home-board-groups");
    expect(enqueued[0].expect(null, mainMenu())).toBe(false);
    expect(enqueued[0].expect(null, ARTICLE_LIST())).toBe(true);
  });

  test("分組討論區：PTT 沒有回應 ⇒ 錯誤提示", () => {
    const { home, enqueued, hints, show } = makeCore();
    show(mainMenu());
    home.openBoardGroups();
    enqueued[0].onFail();
    expect(hints.at(-1).m).toBe(i18n("home_openGroupsFailed"));
    expect(hints.at(-1).level).toBe(HINT_ERROR);
  });

  // Every page change stacks: the dashboard stays alive under the class root,
  // copied before Ctrl+Z c goes out, and dropped when it never opens.
  test("分組討論區：主功能表先留成首頁圖層，開不了就丟掉", () => {
    const { core, home, enqueued, show } = makeCore();
    show(mainMenu());
    const calls = [];
    core.articleGestures = {
      captureHomeListLayer: () => calls.push(["capture", enqueued.length]),
      dropPendingLayer: () => calls.push(["drop"])
    };
    home.openBoardGroups();
    expect(calls).toEqual([["capture", 0]]);
    enqueued[0].onFail();
    expect(calls.at(-1)).toEqual(["drop"]);
  });

  test("分組討論區 left by a Back: a step PTT fails or another owner drops has failed the open, without its own notice", () => {
    for (const end of ["onFail", "onFlushed"]) {
      const { core, home, enqueued, hints, show } = makeCore();
      show(mainMenu());
      core.articleGestures = { captureHomeListLayer: vi.fn(), dropPendingLayer: vi.fn() };
      home.openBoardGroups();
      const [title, owner] = core.articleGestures.captureHomeListLayer.mock.calls[0];
      expect([title, owner.kind, owner.fromHome]).toEqual(["分類看板", PAGE.BOARD_LIST, true]);
      owner.abandon();
      enqueued[0][end]();
      expect(owner.result).toEqual({ on: "failed" });
      expect(core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
      expect(hints).toEqual([]);
    }
  });

  test("分組討論區：別的操作正在驅動 PTT ⇒ 提示，不留圖層也不送鍵", () => {
    const { core, home, show, enqueued, hints } = makeCore();
    show(mainMenu());
    core.aidNavigation = { active: true, opHint: "回到斷線前的位置，請稍候…" };
    core.articleGestures = { captureHomeListLayer: vi.fn(), dropPendingLayer: vi.fn() };
    expect(home.openBoardGroups()).toBe(false);
    expect(enqueued).toHaveLength(0);
    expect(core.articleGestures.captureHomeListLayer).not.toHaveBeenCalled();
    expect(hints.at(-1).m).toBe("回到斷線前的位置，請稍候…");
  });

  // #199: the online user list is Ctrl+Z u (menu.c za_cmds → t_users), shown
  // by the list's easy reading. The dashboard is copied before the key goes
  // out and the list slides in over it, as for the mailbox (#196).
  describe("線上使用者", () => {
    const ZA_USERS = "\x1au";
    const USER_LIST = (title = "【休閒聊天】") => {
      const rowTexts = Array.from({ length: ROWS }, () => "");
      rowTexts[0] = title + "                     批踢踢實業坊    看板《C_Chat》";
      rowTexts[1] = " 排序:[朋友] 站上:100 朋友:0 與我為友:0 板友:0 壞人:0";
      rowTexts[2] = "   編號 P 代號         暱稱              故鄉             動態              發呆";
      rowTexts[3] = ">     1   user001      暱稱1             某地             閱讀文章          3h06";
      rowTexts[ROWS - 1] = " 休閒聊天  (w)丟水球 (q)查詢 (→)聊天 (m)寄信 (Tab)排序       (←)離開 (h)說明  ";
      return { rowTexts, rows: ROWS, curX: 0, curY: 3 };
    };
    // menu.c's ZA prompt on the last row while it reads its key.
    const ZA_PROMPT = () => {
      const f = mainMenu();
      f.rowTexts[ROWS - 1] = " 快速切換: (b)文章列表 (c)分類 (t)熱門 (f)我的最愛 (m)信箱 (u)使用者名單 ";
      return f;
    };
    const withGestures = (core, { entered = true } = {}) => {
      const held = { kind: "home" };
      core.articleGestures = {
        holdHomeLayer: vi.fn(() => held),
        enterHomeLayer: vi.fn(() => entered),
        dropHomeLayer: vi.fn(),
      };
      return held;
    };
    const withRecord = (core) => {
      core.readingRecord = { begin: vi.fn(() => "bm"), end: vi.fn() };
      return core.readingRecord;
    };

    test("sends Ctrl+Z u, done once PTT shows either view of the user list", () => {
      const { core, home, enqueued, show } = makeCore();
      show(mainMenu());
      const record = withRecord(core);
      expect(home.openUsers()).toBe(true);
      expect(record.begin).toHaveBeenCalledWith("home-users");
      expect(enqueued).toHaveLength(1);
      expect(enqueued[0].keys).toBe(ZA_USERS);
      expect(enqueued[0].kind).toBe("home-users");
      expect(enqueued[0].expect(null, USER_LIST())).toBe(true);
      // The view is an account flag: the list may come back as friends only.
      expect(enqueued[0].expect(null, USER_LIST("【好友列表】"))).toBe(true);
      // ZA still reading its key, or any other screen: not yet.
      expect(enqueued[0].expect(null, ZA_PROMPT())).toBe(false);
      expect(enqueued[0].expect(null, ARTICLE_LIST())).toBe(false);
    });

    test("the cards slide in over the dashboard copied before the key went out", () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, show, land } = makeCore();
        show(mainMenu());
        const held = withGestures(core);
        home.openUsers();
        expect(core.articleGestures.holdHomeLayer).toHaveBeenCalled();
        expect(core.articleGestures.enterHomeLayer).not.toHaveBeenCalled();
        land(enqueued[0], USER_LIST());
        expect(core.articleGestures.enterHomeLayer).toHaveBeenCalledWith(held, "【休閒聊天】");
        // The entry holds the screen now; the hold lets go.
        expect(core.boardSearchHold).toBe(null);
        expect(core.articleGestures.dropHomeLayer).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    test("a list presented at once is done and keeps the copy", async () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, hints, show, land } = makeCore();
        show(mainMenu());
        withGestures(core);
        const record = withRecord(core);
        core.listSession = { isUserList: () => true };
        home.openUsers();
        core.buf.listRenderMode = "buffer";
        land(enqueued[0], USER_LIST());
        await Promise.resolve();
        vi.advanceTimersByTime(1500);
        expect(record.end).toHaveBeenCalledWith("bm", "done");
        expect(core.articleGestures.dropHomeLayer).not.toHaveBeenCalled();
        expect(hints.map((h) => h.m)).not.toContain(i18n("home_openUsersFailed"));
      } finally {
        vi.useRealTimers();
      }
    });

    test("a list easy reading does not present fails fast and drops the copy", async () => {
      vi.useFakeTimers();
      try {
        const { core, home, enqueued, hints, show, land } = makeCore();
        show(mainMenu());
        const held = withGestures(core);
        const record = withRecord(core);
        home.openUsers();
        land(enqueued[0], USER_LIST());
        await Promise.resolve();
        vi.advanceTimersByTime(1500);
        expect(core.articleGestures.dropHomeLayer).toHaveBeenCalledWith(held);
        expect(record.end).toHaveBeenCalledWith("bm", "fail");
        expect(hints.at(-1)).toEqual({ m: i18n("home_openUsersFailed"), level: HINT_ERROR });
        expect(core.boardSearchHold).toBe(null);
      } finally {
        vi.useRealTimers();
      }
    });

    // A guest has no PERM_LOGINOK: ZA reads `u` and PTT redraws the main menu.
    test("a guest, answered with the main menu, fails at once with the hint and drops the copy", () => {
      const { core, home, enqueued, hints, show, land } = makeCore();
      show(mainMenu());
      const held = withGestures(core);
      const record = withRecord(core);
      home.openUsers();
      land(enqueued[0], mainMenu());
      expect(core.articleGestures.enterHomeLayer).not.toHaveBeenCalled();
      expect(core.articleGestures.dropHomeLayer).toHaveBeenCalledWith(held);
      expect(record.end).toHaveBeenCalledWith("bm", "fail");
      expect(hints.at(-1)).toEqual({ m: i18n("home_openUsersFailed"), level: HINT_ERROR });
      expect(core.boardSearchHold).toBe(null);
      expect(enqueued).toHaveLength(1);
    });

    test("PTT not answering fails with the hint and drops the copy", () => {
      const { core, home, enqueued, hints, show } = makeCore();
      show(mainMenu());
      const held = withGestures(core);
      home.openUsers();
      enqueued[0].onFail("timeout");
      expect(core.articleGestures.dropHomeLayer).toHaveBeenCalledWith(held);
      expect(hints.at(-1)).toEqual({ m: i18n("home_openUsersFailed"), level: HINT_ERROR });
      expect(core.boardSearchHold).toBe(null);
      expect(core.view.navigationEnded).toHaveBeenCalled();
    });

    test("another operation driving PTT: only the hint, no copy, no key, no record", () => {
      const { core, home, show, enqueued, hints } = makeCore();
      show(mainMenu());
      withGestures(core);
      const record = withRecord(core);
      core.aidNavigation = { active: true, opHint: "回到斷線前的位置，請稍候…" };
      expect(home.openUsers()).toBe(false);
      expect(enqueued).toHaveLength(0);
      expect(core.articleGestures.holdHomeLayer).not.toHaveBeenCalled();
      expect(record.begin).not.toHaveBeenCalled();
      expect(hints.at(-1).m).toBe("回到斷線前的位置，請稍候…");
    });

    // The main menu's Talk item stays refused: the dashboard is the way in.
    test("the main menu's T key is still refused", () => {
      const { show, enqueued, key } = makeCore();
      show(mainMenu());
      expect(key("T")).toBe(true);
      expect(key("t")).toBe(true);
      expect(enqueued).toHaveLength(0);
    });
  });
});

// #187: PTT's main menu is held back from its first frame until the settle's
// judgement, so the dashboard covers it before it is ever drawn.
describe("HomeDashboard: arrival hold", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("a main-menu frame takes the hold; a settle at home shows the dashboard, then ends the hold", () => {
    const { core, home, show, arrive } = makeCore(ARTICLE_LIST());
    show(ARTICLE_LIST());
    arrive(mainMenu());
    expect(home.holding).toBe(true);
    expect(core.view.navigationEnded).not.toHaveBeenCalled();
    let visibleAtRelease = null;
    core.view.navigationEnded.mockImplementation(() => (visibleAtRelease = home.state.visible));
    show(mainMenu());
    expect(home.holding).toBe(false);
    expect(visibleAtRelease).toBe(true);
    expect(core.view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("a settle that is not home ends the hold and the frame is drawn", () => {
    const { core, home, show, arrive } = makeCore(ARTICLE_LIST());
    show(ARTICLE_LIST());
    arrive(mainMenu());
    // The main menu's title with a prompt on it.
    show(mainMenu({ inputField: true }));
    expect(home.state.visible).toBe(false);
    expect(home.holding).toBe(false);
    expect(core.view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("the hold ends by itself when no settle comes", () => {
    const { core, home, show, arrive } = makeCore(ARTICLE_LIST());
    show(ARTICLE_LIST());
    arrive(mainMenu());
    vi.advanceTimersByTime(ARRIVAL_HOLD_MS - 1);
    expect(home.holding).toBe(true);
    vi.advanceTimersByTime(1);
    expect(home.holding).toBe(false);
    expect(core.view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("never taken with easy reading off, off the main menu, or with the dashboard already up", () => {
    const off = makeCore(ARTICLE_LIST());
    try {
      prefOverride.enableEasyReading = false;
      off.arrive(mainMenu());
      expect(off.home.holding).toBe(false);
    } finally {
      delete prefOverride.enableEasyReading;
    }

    const other = makeCore(ARTICLE_LIST());
    other.arrive(ARTICLE_LIST());
    expect(other.home.holding).toBe(false);

    const shown = makeCore();
    shown.show(mainMenu());
    shown.arrive(mainMenu({ mail: true }));
    expect(shown.home.holding).toBe(false);
    expect(shown.core.view.navigationEnded).not.toHaveBeenCalled();
  });
});

// Recovery after a reload (#188): home is shown while the countdown offers to
// return, and the dashboard stays the page shown while the recovery drives PTT.
describe("HomeDashboard: reconnect and reload recovery", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const recovery = (state) => ({
    holding: false,
    hasPending: () => state.countdown || state.pending,
    countingDown: () => state.countdown,
    inTransit() {
      return state.pending || this.holding;
    },
  });

  test("the countdown shows home but keeps the wire for the recovery", () => {
    const { core, home, show, enqueued } = makeCore();
    core.reconnectResume = recovery({ countdown: true, pending: false });
    show(mainMenu());
    expect(home.state.visible).toBe(true);
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS * 2);
    expect(enqueued).toHaveLength(0);
  });

  test("a recovery in transit keeps the dashboard from showing", () => {
    const { core, home, show } = makeCore();
    core.reconnectResume = recovery({ countdown: false, pending: true });
    show(mainMenu());
    expect(home.state.visible).toBe(false);
  });

  test("the dashboard shown stays over the screens the recovery drives through, and goes at its release", () => {
    const { core, home, show } = makeCore();
    const state = { countdown: true, pending: false };
    core.reconnectResume = recovery(state);
    show(mainMenu());
    expect(home.state.visible).toBe(true);
    state.countdown = false;
    core.reconnectResume.holding = true;
    show(mainMenu({ inputField: true }));
    expect(home.state.visible).toBe(true);
    show(ARTICLE_LIST());
    expect(home.state.visible).toBe(true);
    core.reconnectResume.holding = false;
    home.recheck();
    expect(home.state.visible).toBe(false);
  });

  // After a reconnect the frame before the main menu is a login screen: home
  // covers the menu from the first frame that shows it whole, not at the settle.
  test("a reconnect's main menu is covered by home from its first whole frame", () => {
    const { core, home, show, arrive, enqueued } = makeCore(ARTICLE_LIST());
    show(ARTICLE_LIST());
    core.reconnectResume = Object.assign(recovery({ countdown: false, pending: true }), {
      inTransit: () => false,
      awaitsReconnectMenu: () => true,
    });
    // The menu's title has arrived, My Favorites not yet: held, not shown.
    arrive(mainMenu({ items: MENU_ITEMS.filter((t) => !t.startsWith("(F)")) }));
    expect(home.holding).toBe(true);
    expect(home.state.visible).toBe(false);
    let visibleAtRelease = null;
    core.view.navigationEnded.mockImplementation(() => (visibleAtRelease = home.state.visible));
    arrive(mainMenu());
    expect(home.state.visible).toBe(true);
    expect(home.holding).toBe(false);
    expect(visibleAtRelease).toBe(true);
    // The wire stays the recovery's.
    vi.advanceTimersByTime(AUTO_FETCH_DELAY_MS * 2);
    expect(enqueued).toHaveLength(0);
  });

  test("a main menu without My Favorites after a reconnect keeps the arrival hold until the settle", () => {
    const { core, home, show, arrive } = makeCore(ARTICLE_LIST());
    show(ARTICLE_LIST());
    core.reconnectResume = Object.assign(recovery({ countdown: false, pending: true }), {
      inTransit: () => false,
      awaitsReconnectMenu: () => true,
    });
    const bare = mainMenu({ items: MENU_ITEMS.filter((t) => !t.startsWith("(F)")) });
    arrive(bare);
    arrive(bare);
    expect(home.holding).toBe(true);
    show(bare);
    expect(home.state.visible).toBe(false);
    expect(home.holding).toBe(false);
  });

  test("a card tapped while the recovery drives PTT gets its hint and starts nothing", () => {
    const { core, home, show, enqueued, hints } = makeCore();
    show(mainMenu());
    core.aidNavigation = { active: true, opHint: "回到斷線前的位置，請稍候…" };
    core.articleGestures = { captureHomeLayer: vi.fn(), dropPendingLayer: vi.fn() };
    expect(home.openBoard("C_Chat")).toBe(false);
    expect(enqueued).toHaveLength(0);
    expect(core.articleGestures.captureHomeLayer).not.toHaveBeenCalled();
    expect(hints.at(-1).m).toBe("回到斷線前的位置，請稍候…");
  });

  test("a recovery hold does not bring up a dashboard that was not shown", () => {
    const { core, home, show } = makeCore(ARTICLE_LIST());
    core.reconnectResume = recovery({ countdown: false, pending: false });
    core.reconnectResume.holding = true;
    show(mainMenu());
    expect(home.state.visible).toBe(false);
  });
});

test("favoritesChanged: after the board list reorders the favorites (#221), home fetches them again", () => {
  const { home } = makeCore();
  home._state.fetchedAt = Date.now();
  home._state.failedAt = Date.now();
  expect(shouldFetchFavorites(home._state)).toBe(false);
  home.favoritesChanged();
  expect(shouldFetchFavorites(home._state)).toBe(true);
});
