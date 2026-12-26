// 跳過進板畫面（src/js/board_note_skip.js）。鎖的是：
//   - 只有「看板列表上的進板鍵／選擇看板 prompt 的 ⏎」之後才 arm；畫面沒出現就一個鍵都不送
//     （bnote_lastbid：同連線第二次進板沒有進板畫面，預先送鍵會落進文章列表）；
//   - 動畫送 q（pmore 唯一不可遮罩的鍵），pressanykey 送空白，pager 送 ←；
//   - 送鍵後舊動畫幀不算回應（不重送 —— 重送的鍵會落進文章列表）；
//   - 使用者在 arm 期間自己按了鍵 ⇒ 解除，不搶；pref 關 ⇒ 完全不動。
// 錄製檔實錄：動畫公告播 18 秒才出現「請按任意鍵繼續」（使用者回報）。
import { CommandQueue } from "../../src/js/command_queue";
import {
  BoardNoteSkip,
  boardEntryArms,
  boardNoteDecision,
  pollHint,
  pollHintText,
  isBoardEntryKey,
  KEY_LEFT,
} from "../../src/js/board_note_skip";
import { POLL_DECLINE } from "../../src/js/board_poll";
import { i18n, setupI18n } from "../../src/js/i18n";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { classifyListScreen } from "../../src/js/list_session";
import { serializedOpHint } from "../../src/js/serialized_op_gate";

const ROWS = 24;
const COLS = 80;

function screen(rows, opts = {}) {
  const r = Array.from({ length: ROWS }, (_, i) => rows[i] || "");
  return {
    rows: r,
    curX: opts.curX ?? COLS - 1,
    curY: opts.curY ?? ROWS - 1,
    reversed: !!opts.reversed,
  };
}

const BOARD_LIST = screen(
  {
    0: "【看板列表】                       批踢踢實業坊",
    3: ">     1 ˇAndroid      手機 ◎[Android] 綜合討論區              爆!",
  },
  { curX: 0, curY: 3 }
);
const MAIN_MENU = screen({ 0: "【主功能表】                       批踢踢實業坊" }, { curX: 0, curY: 10 });
const SELECT_PROMPT = screen(
  { 0: "【 選擇看板 】", 1: "請輸入看板名稱(按空白鍵自動搜尋)：Android" },
  { curX: 40, curY: 1 }
);
// do_select 只清 row 0/1，下面還是主選單、底列是主選單 footer（日期＋線上人數，
// parseListRow 認得它 ⇒ classifyListScreen 判 'menu'）。板名回顯那一幀長這樣。
const SELECT_ECHO_OVER_MENU = screen(
  {
    0: "【 選擇看板 】",
    1: "請輸入看板名稱(按空白鍵自動搜尋):Stock",
    13: "                      (B)oards       【 看板列表 】",
    23: " 主選單   【 寒露 】   10/8 週四 21:35 | xxxxxxxxxxx | 線上26572人     (h)說明",
  },
  { curX: 39, curY: 1 }
);
const MOVIE = screen({
  5: "              ██ ● ██ ● ██",
  10: "           █ █ ██Ａｎｄｒｏｉｄ██ █ █",
  23: " >>> 動畫播放中... 可按 q, Ctrl-C 或其它任意鍵停止",
});
const INTERACTIVE_MOVIE = screen({
  5: "  互動選單",
  23: " >> 請輸入選項:  (互動式動畫播放中，可按 q 或 Ctrl-C 中斷)",
});
const MOVIE_PAUSED = screen({
  5: "  art",
  23: " >>> 暫停播放動畫，請按任意鍵繼續或 q 中斷。 <<<",
});
const PAUSE = screen({
  5: "  歡迎來到本板",
  23: " ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄",
});
// PMORE_AUTO_EXIT 多頁公告：沒有 footer、游標停末列。
const AUTOEXIT_PAGER = screen({ 2: "  本板規", 10: "  一、禁止…" });
// PTT's poll question (poll.c), #416.
const POLL = screen(
  {
    0: "本看板正在進行以下投票：",
    2: "(1) Android 板規修訂意見調查",
    22: "現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : ",
  },
  { curX: 48, curY: 22 }
);
const VMSG_ERROR = screen({ 23: " ◆ 您沒有進入此看板的權限！                        [按任意鍵繼續]" });
const ARTICLE_LIST = (() => {
  const rows = {
    0: "【板主:someone】                    看板《Android》",
    1: "[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定",
    2: "   編號    日 期 作  者       文  章  標  題                       人氣:99",
    23: " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面",
  };
  for (let i = 0; i < 20; ++i) {
    const n = String(48366 + i).padStart(7);
    rows[3 + i] = (i === 0 ? ">" : " ") + n.slice(1) + " +  10/08 someone      □ [問題] 標題 " + i;
  }
  return screen(rows, { curX: 0, curY: 3, reversed: true });
})();

const NEW_UI_ARTICLE_LIST = (() => {
  const s = screen(ARTICLE_LIST.rows.reduce((o, t, i) => ((o[i] = t), o), {}), { curX: 0, curY: 3, reversed: true });
  s.rows[1] = "[→]閱讀 [z]精華區 [Tab]文摘 [s]選擇看板 [b]進板 [i]看板設定 [^X]轉錄 [/]搜尋";
  return s;
})();
const ARTICLE_PAGER = screen({
  0: " 作者  rick                                                         看板  Browsers",
  1: " 標題  [-Fx-] Firefox 157.0.1 Release",
  2: " 時間  Tue Sep 29 21:52:40 2026",
  23: "  瀏覽 第 1/8 頁 (  8%)  目前顯示: 第 01~26 行  (y)回應(X)推文(←)離開",
});

function makeHarness(initial, { stored = null } = {}) {
  vi.useFakeTimers();
  const values = stored;
  if (values) {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => JSON.stringify({ values }),
      },
    });
  }
  const listeners = [];
  const buf = {
    rows: ROWS,
    cols: COLS,
    cur: initial,
    cur_x: initial.curX,
    cur_y: initial.curY,
    settleSnapshot: null,
    getRowText(r) {
      return this.cur.rows[r] || "";
    },
    isUnicolor() {
      return this.cur.reversed;
    },
    addEventListener(name, fn) {
      if (name === "screenSettled") listeners.push(fn);
    },
  };
  const sent = [];
  let skip = null;
  // PTT's screen clears, one per \f it has read (ptt_line.js).
  let clears = 0;
  const line = new PttLine({ serverClears: () => clears, screen: () => buf.cur.rows.join("\n") });
  // 真的 App：queue.send → conn.send → telnet._sendEscaped → onDataSent。
  const onDataSent = (bytes) => {
    skip.noteSent(bytes);
    line.noteSent(bytes);
  };
  const queue = new CommandQueue({
    line,
    send: (d) => {
      sent.push(d);
      onDataSent(d);
    },
  });
  // Where an open that failed on the way is told (article_gestures.js).
  const openLost = vi.fn();
  const core = { aidNavigation: { active: false }, commandQueue: queue, pttLine: line, articleGestures: { openLost } };
  skip = new BoardNoteSkip(core, {}, buf, queue);
  core.boardNoteSkip = skip;
  // 使用者／別的 session 送出的 bytes（同一個送出出口）。
  const userSend = (bytes) => {
    sent.push(bytes);
    onDataSent(bytes);
  };
  // server 畫好一幀並靜止：list_session 先跑 queue.onSettle（真 App 的 listener 順序），
  // 然後才輪到我們的 listener。
  // server 資料到達（App.onData → noteRecv）。settle() 自帶一次；單獨呼叫用來模擬
  // 「回應已到、還沒 settle」。
  const recv = () => {
    skip.noteRecv();
    line.noteReceived();
  };
  // beforeOurs：同一個 settle 裡排在我們前面的 listener（例如 board_list_session 在
  // 這裡送出開板鍵）。
  // It brings the clears of every \f sent so far, or `brings` of them.
  const settle = (next, beforeOurs, { withRecv = true, brings = null } = {}) => {
    if (withRecv) recv();
    clears = brings == null ? line._clearsOwed() : clears + brings;
    buf.cur = next;
    buf.cur_x = next.curX;
    buf.cur_y = next.curY;
    const snap = {
      changedRows: new Set(Array.from({ length: ROWS }, (_, i) => i)),
      cursorMoved: true,
      curX: next.curX,
      curY: next.curY,
      serverClears: clears,
    };
    buf.settleSnapshot = snap;
    const facts = {
      rowTexts: next.rows.slice(),
      rows: ROWS,
      curX: next.curX,
      curY: next.curY,
      row0Reversed: next.reversed,
      row2Reversed: next.reversed,
      changedRows: snap.changedRows,
    };
    const cls = classifyListScreen(facts);
    facts.kind = cls.kind;
    facts.boardName = cls.boardName;
    queue.onSettle(snap, facts);
    if (beforeOurs) beforeOurs();
    for (const fn of listeners) fn();
  };
  const settleThen = (next, fn) => settle(next, fn);
  return { buf, queue, sent, skip, core, userSend, settle, settleThen, recv, openLost };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("純函式", () => {
  test("進板鍵：⏎／→／r／l，以及滑鼠點列（↑↓…⏎），尾端 \\f 不影響", () => {
    for (const k of ["\r", "\n", "\x1b[C", "\x1bOC", "r", "l", "\r\f", "\x1b[B\x1b[B\r", "\x1b[A\r"])
      expect(isBoardEntryKey(k)).toBe(true);
    for (const k of ["1\r", "\x1b[D", " ", "q", "abc\r", "\x1b[B", "\f"])
      expect(isBoardEntryKey(k)).toBe(false);
  });

  test("arm 只認看板列表／選擇看板 prompt", () => {
    expect(boardEntryArms(BOARD_LIST.rows, "\r")).toBe(true);
    expect(boardEntryArms(SELECT_PROMPT.rows, "\r")).toBe(true);
    expect(boardEntryArms(SELECT_PROMPT.rows, "r")).toBe(false); // 在輸入欄打字
    expect(boardEntryArms(MAIN_MENU.rows, "\r")).toBe(false);
    // 文章列表的 → 是開文章，不是進板
    expect(boardEntryArms(ARTICLE_LIST.rows, "\x1b[C")).toBe(false);
  });

  test('arms only the exact known-board batch on a main-menu frame', () => {
    expect(boardEntryArms(MAIN_MENU.rows, 'sTest\r`\f')).toBe(true);
    for (const keys of ['sTest\r', 'sTest\r``', 'sTest\r`x', 'sTest`\r`', 'sTest\r '])
      expect(boardEntryArms(MAIN_MENU.rows, keys)).toBe(false);
    expect(boardEntryArms(ARTICLE_LIST.rows, 'sTest\r`\f')).toBe(false);
  });

  // 新版 UI 的文章列表 row 1 是 bbs.c 指令表生成的說明列，含「[s]選擇看板」
  // （在文章列表按 ⏎ 開文被 arm，文章被當進板公告送 ← 退出）。
  test("新版 UI 文章列表 row 1 的「[s]選擇看板」說明不算選擇看板 prompt", () => {
    const rows = NEW_UI_ARTICLE_LIST.rows;
    expect(boardEntryArms(rows, "\r")).toBe(false);
    expect(boardEntryArms(rows, "\x1b[B\r")).toBe(false);
  });

  test("新版 UI 文章列表按 ⏎ 開文：文章畫面一個鍵都不代按", () => {
    const h = makeHarness(NEW_UI_ARTICLE_LIST);
    h.userSend("\r");
    h.settle(ARTICLE_PAGER);
    vi.advanceTimersByTime(5000);
    expect(h.sent).toEqual(["\r"]);
    expect(h.skip.active).toBe(false);
  });

  test("畫面決策：動畫 q、暫停中的動畫也是 q、pressanykey 空白、pager ←", () => {
    const f = (s) => ({ rowTexts: s.rows, rows: ROWS, curX: s.curX, curY: s.curY, row0Reversed: s.reversed, row2Reversed: s.reversed });
    expect(boardNoteDecision(f(MOVIE))).toMatchObject({ action: "skip", key: "q" });
    expect(boardNoteDecision(f(INTERACTIVE_MOVIE))).toMatchObject({ action: "skip", key: "q" });
    // 暫停畫面也寫著「請按任意鍵繼續」，但那裡任意鍵＝繼續播，必須 q。
    expect(boardNoteDecision(f(MOVIE_PAUSED))).toMatchObject({ action: "skip", key: "q" });
    expect(boardNoteDecision(f(PAUSE))).toMatchObject({ action: "skip", key: " " });
    expect(boardNoteDecision(f(AUTOEXIT_PAGER))).toMatchObject({ action: "skip", key: KEY_LEFT });
    expect(boardNoteDecision(f(ARTICLE_LIST))).toEqual({ action: "landed", board: "Android" });
    expect(boardNoteDecision(f(BOARD_LIST))).toEqual({ action: "landed" });
    // 進板失敗的 vmsg 要留給使用者看
    expect(boardNoteDecision(f(VMSG_ERROR))).toEqual({ action: "message" });
  });
});

describe("完整流程", () => {
  test("錄製檔情境：看板列表 ⏎ → 動畫公告 ⇒ 送 q，落在文章列表即解除", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    expect(h.skip.armed).toBe(true);
    expect(h.skip.active).toBe(true);
    h.settle(MOVIE);
    expect(h.sent).toEqual(["\r", "q\f"]);
    expect(h.skip.busy).toBe(true);
    expect(serializedOpHint(h.core)).toBe("略過進板畫面中，請稍候…");
    // 送鍵之前就在路上的舊動畫幀：不是回應，絕不再送第二鍵。
    h.settle(MOVIE);
    h.settle(MOVIE);
    expect(h.sent).toEqual(["\r", "q\f"]);
    h.settle(ARTICLE_LIST);
    expect(h.skip.active).toBe(false);
    expect(serializedOpHint(h.core)).toBe(null);
    // 落地後的文章列表操作完全不受影響
    h.settle(ARTICLE_LIST);
    expect(h.sent).toEqual(["\r", "q\f"]);
  });

  test("一般公告：pressanykey ⇒ 空白", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\x1b[C");
    h.settle(PAUSE);
    h.settle(ARTICLE_LIST);
    expect(h.sent).toEqual(["\x1b[C", " \f"]);
    expect(h.skip.active).toBe(false);
  });

  test("多頁公告（無 footer）⇒ ← 離開 pmore，再對 pressanykey 送空白", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    h.settle(AUTOEXIT_PAGER);
    h.settle(PAUSE);
    h.settle(ARTICLE_LIST);
    expect(h.sent).toEqual(["\r", KEY_LEFT + "\f", " \f"]);
    expect(h.skip.active).toBe(false);
  });

  test("主功能表 s 的選擇看板 prompt ⏎ 也會 arm", () => {
    const h = makeHarness(SELECT_PROMPT);
    h.userSend("\r");
    h.settle(PAUSE);
    expect(h.sent).toEqual(["\r", " \f"]);
  });

  // 看板列表平滑捲動的開板 `\r` 是在 sync-jump 回應的
  // settle 裡（queue.done → 排下一個命令）送出的，我們的 listener 排在同一個 settle 的
  // 最後 ⇒ 看到的還是舊的看板列表，曾被判成已落地而立刻解除（arm 與 disarm 同一毫秒）。
  test("在 settle 裡送出的進板鍵：同一個 settle 的舊畫面不算落地", () => {
    const h = makeHarness(BOARD_LIST);
    h.settleThen(BOARD_LIST, () => h.userSend("\r"));
    expect(h.skip.active).toBe(true);
    h.recv();
    h.settle(MOVIE);
    expect(h.sent).toEqual(["\r", "q\f"]);
  });

  // live 2026-10-08：PTT 先回板名回顯（prompt 疊在主選單上）、下一個封包才是進板畫面。
  // 回顯幀的底列是主選單 footer ⇒ kind 'menu'，曾被當成「已落地」而提早解除。
  test("選擇看板的回顯幀（底列仍是主選單 footer）不算落地", () => {
    const h = makeHarness(SELECT_PROMPT);
    h.userSend("Stock\r");
    h.settle(SELECT_ECHO_OVER_MENU);
    expect(h.skip.active).toBe(true);
    h.settle(PAUSE);
    expect(h.sent).toEqual(["Stock\r", " \f"]);
  });

  test("沒有進板畫面（同連線第二次進板）⇒ 一個鍵都不送", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    h.settle(ARTICLE_LIST);
    expect(h.sent).toEqual(["\r"]);
    expect(h.skip.active).toBe(false);
  });

  // The page the reader waits on shows it from here (StackEntry).
  test("進板失敗的 vmsg 不收，立刻解除：那是 PTT 給使用者看的", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    h.settle(VMSG_ERROR);
    expect(h.sent).toEqual(["\r"]);
    expect(h.skip.active).toBe(false);
    expect(h.openLost).not.toHaveBeenCalled();
  });

  test("a message PTT shows after the notes is the reader's too", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    h.settle(PAUSE);
    h.settle(VMSG_ERROR);
    expect(h.sent).toEqual(["\r", " \f"]);
    expect(h.skip.active).toBe(false);
    expect(h.openLost).not.toHaveBeenCalled();
  });
});

// How long PTT takes in all decides nothing (#446, #494): the entry goes on
// until PTT has sent nothing for SILENCE_MS.
describe("a slow or silent PTT", () => {
  // A link handed over then must not wait for a board that is not coming
  // (page_hold.js), and a pager PTT shows late is still no article.
  test("a page held after a lost open: no board is on its way in, and PTT's pagers stay off the screen", () => {
    const h = makeHarness(BOARD_LIST);
    expect(h.skip.coversPtt).toBe(false);
    h.core.homeDashboard = { holdsLostOpen: () => true };
    expect(h.skip.active).toBe(false);
    expect(h.skip.coversPtt).toBe(true);
  });

  test.each([2000, 3000, 4000])("a long note and a poll question at %i ms for each answer: answered to the end", (each) => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    for (const next of [AUTOEXIT_PAGER, PAUSE, POLL, ARTICLE_LIST]) {
      vi.advanceTimersByTime(each);
      expect(h.skip.active).toBe(true);
      h.settle(next);
    }
    expect(h.sent.filter((k) => k !== "\f")).toEqual(["\r", KEY_LEFT + "\f", " \f", "\x03\f"]);
    expect(h.skip.active).toBe(false);
    expect(h.openLost).not.toHaveBeenCalled();
  });

  test("the first answer comes 12 s late in pieces: still skipped", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(4000);
      h.recv();
    }
    h.settle(PAUSE);
    expect(h.sent).toEqual(["\r", " \f"]);
  });

  test("silent after the entry key: the open is lost, and no key goes out", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(h.skip.active).toBe(true);
    expect(h.openLost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.openLost).toHaveBeenCalledOnce();
    expect(h.skip.active).toBe(false);
    h.settle(PAUSE);
    expect(h.sent).toEqual(["\r"]);
  });

  test("silent after a key of the skip's: the open is lost once, and nothing is drawn before it is", () => {
    const h = makeHarness(BOARD_LIST);
    h.skip._view.navigationEnded = vi.fn(() => expect(h.openLost).toHaveBeenCalledOnce());
    h.userSend("\r");
    h.settle(PAUSE);
    vi.advanceTimersByTime(SILENCE_MS * 2);
    expect(h.openLost).toHaveBeenCalledOnce();
    expect(h.skip._view.navigationEnded).toHaveBeenCalledOnce();
    expect(h.skip.active).toBe(false);
  });

  // The Back before this open asked for a redraw (\f) PTT has yet to send: it
  // shows the page left, whatever that page is.
  test("a redraw asked for before the entry is no answer to it", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\f");
    h.userSend("\r");
    h.settle(BOARD_LIST, null, { brings: 0 });
    expect(h.skip.active).toBe(true);
    h.settle(BOARD_LIST);
    expect(h.skip.active, "the owed redraw alone").toBe(true);
    h.settle(PAUSE);
    expect(h.sent).toEqual(["\f", "\r", " \f"]);
  });
});

describe("停手條件", () => {

  test("releases held rendering after the board entry finishes", () => {
    const h = makeHarness(BOARD_LIST);
    h.skip._view.navigationEnded = vi.fn(() => expect(h.skip.active).toBe(false));
    h.userSend("\r");
    h.settle(PAUSE);
    expect(h.skip._view.navigationEnded).not.toHaveBeenCalled();
    h.settle(ARTICLE_LIST);
    expect(h.skip._view.navigationEnded).toHaveBeenCalledTimes(1);
    h.settle(ARTICLE_LIST);
    expect(h.skip._view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("releases held rendering when a board-entry skip is flushed", () => {
    const h = makeHarness(BOARD_LIST);
    h.skip._view.navigationEnded = vi.fn(() => expect(h.skip.active).toBe(false));
    h.userSend("\r");
    h.settle(PAUSE);
    h.queue.flush();
    expect(h.skip._view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("easy reading off ⇒ never arms or sends", () => {
    const h = makeHarness(BOARD_LIST, {
      stored: { enableEasyReading: false },
    });
    h.userSend("\r");
    expect(h.skip.active).toBe(false);
    h.settle(MOVIE);
    expect(h.sent).toEqual(["\r"]);
  });

  test("arm 期間使用者自己按了鍵 ⇒ 解除，不搶", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    h.userSend(" ");
    expect(h.skip.active).toBe(false);
    h.settle(PAUSE);
    expect(h.sent).toEqual(["\r", " "]);
  });

  test("文章列表按 b 看進板畫面 ⇒ 不收（使用者要看）", () => {
    const h = makeHarness(ARTICLE_LIST);
    h.userSend("b");
    h.settle(PAUSE);
    expect(h.sent).toEqual(["b"]);
  });

  test("AID 跳文進行中 ⇒ 進板畫面歸 aid_navigation，不 arm", () => {
    const h = makeHarness(BOARD_LIST);
    h.core.aidNavigation.active = true;
    h.userSend("\r");
    expect(h.skip.active).toBe(false);
  });

  test("代按的鍵沒有效果（畫面一直是 pager）⇒ 有上限，不無限送", () => {
    const h = makeHarness(BOARD_LIST);
    h.userSend("\r");
    for (let i = 0; i < 10; ++i) h.settle(AUTOEXIT_PAGER);
    const machine = h.sent.filter((s) => s !== "\r");
    expect(machine.length).toBeLessThanOrEqual(4);
    expect(h.skip.busy).toBe(false);
    expect(h.openLost, "the reader is told").toHaveBeenCalledOnce();
  });
});

// PTT's poll question (#416): easy reading declines it for the reader, as it
// skips the notes: 晚點再說 (Ctrl-C) on the question recognised, then the
// article list, with the hint that the board runs a poll.
describe("the poll question", () => {
  let RUNNING;
  beforeAll(() => {
    setupI18n();
    RUNNING = pollHintText("Android");
    expect(RUNNING).toContain("Android");
  });
  const POLLS = screen(
    {
      0: "本看板正在進行以下投票：",
      2: "(1) 板主選舉",
      3: "(2) 板規修訂 [已投票]",
      22: "請輸入要投的項目，(s)不要再問，或是 [N]離開。 ",
    },
    { curX: 44, curY: 22 }
  );
  // The home dashboard's backtick, typed in the field before the question.
  const POLL_TYPED = screen({ ...POLL.rows, 22: "現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : `" }, { curX: 49, curY: 22 });

  function withHints(h) {
    const hints = [];
    h.skip._view = { flashListHint: (text) => hints.push(text) };
    return hints;
  }

  test.each([
    ["one poll", POLL],
    ["several polls", POLLS],
    ["a key already in the field", POLL_TYPED],
  ])("decided as a skip by 晚點再說 (Ctrl-C): %s", (_, s) => {
    const d = boardNoteDecision({ rowTexts: s.rows, rows: ROWS, curX: s.curX, curY: s.curY });
    expect(d).toEqual({ action: "skip", key: POLL_DECLINE, shape: "poll" });
    expect(POLL_DECLINE).toBe("\x03");
  });

  test("a screen like it but not PTT's question is no skip", () => {
    const rows = POLL.rows.slice();
    rows[22] = "現在可以投票嗎？";
    expect(boardNoteDecision({ rowTexts: rows, rows: ROWS, curX: 0, curY: 22 }).action).toBe("wait");
  });

  test("on entry: declined, the article list, then the hint", () => {
    const h = makeHarness(BOARD_LIST);
    const hints = withHints(h);
    h.userSend("\r");
    h.settle(POLL);
    expect(h.sent).toEqual(["\r", "\x03\f"]);
    expect(h.skip.active).toBe(true);
    expect(hints).toEqual([]);
    h.settle(ARTICLE_LIST);
    expect(h.skip.active).toBe(false);
    expect(hints).toEqual([RUNNING]);
  });

  test("after a note the skip dismissed: declined from the skip's answer", () => {
    const h = makeHarness(BOARD_LIST);
    const hints = withHints(h);
    h.userSend("\r");
    h.settle(AUTOEXIT_PAGER);
    h.settle(POLL);
    expect(h.sent).toEqual(["\r", KEY_LEFT + "\f", "\x03\f"]);
    h.settle(ARTICLE_LIST);
    expect(h.skip.active).toBe(false);
    expect(hints).toHaveLength(1);
  });

  test("an entry with no poll says nothing, nor does the next one after a poll", () => {
    const h = makeHarness(BOARD_LIST);
    const hints = withHints(h);
    h.userSend("\r");
    h.settle(PAUSE);
    h.settle(ARTICLE_LIST);
    expect(hints).toEqual([]);
  });

  test("the reader's own key on the question: nothing is sent for it, no hint", () => {
    const h = makeHarness(BOARD_LIST);
    const hints = withHints(h);
    h.userSend("\r");
    h.userSend("y");
    h.settle(POLL);
    expect(h.sent).toEqual(["\r", "y"]);
    expect(hints).toEqual([]);
  });
});

describe("pollHint text", () => {
  const stubPref = on => vi.stubGlobal("window", {
    localStorage: { getItem: () => JSON.stringify({ values: { enableEasyReading: on } }) },
  });
  const shown = (board) => {
    const view = { flashListHint: vi.fn() };
    pollHint(view, board);
    return view.flashListHint.mock.calls[0][0];
  };
  afterEach(() => vi.unstubAllGlobals());

  test("easy reading on: says how to vote on PTT", () => {
    stubPref(true);
    expect(shown("Android")).toBe(i18n("boardPoll_running").replace("{0}", "Android"));
    expect(shown("Android")).toContain("Android");
  });

  test("easy reading off: only says the board runs a poll", () => {
    stubPref(false);
    expect(shown("Android")).toBe(i18n("boardPoll_runningNative").replace("{0}", "Android"));
    expect(shown("Android")).toContain("Android");
    expect(i18n("boardPoll_runningNative")).not.toBe(i18n("boardPoll_running"));
  });

  test("a board not known: says it of this board, with no placeholder left", () => {
    stubPref(true);
    expect(shown(null)).toBe(i18n("boardPoll_runningThis"));
    expect(shown(null)).not.toContain("{0}");
  });
});
