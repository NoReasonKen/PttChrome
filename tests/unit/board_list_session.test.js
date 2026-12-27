// @unit-env browser
// 看板列表平滑捲動的 session 守護（src/js/board_list_session.js）。
//
// 三塊：純 reducer 的轉移表、鍵盤白名單（board.c 的同義鍵集合）、以及會送到
// PTT 的交易（抓頁跳號／Enter 進板的本地守門／離開）。
// 捲動數學本身在 list_scroll.test.js 已有守護（兩種列表共用同一組純函式）。
import {
  BoardListSession,
  transitionBoardListSession,
} from "../../src/js/board_list_session";
import { FROZEN_WATCHDOG_MS } from "../../src/js/frozen_wait";
import { BRD_CMD_PREFIX } from "../../src/js/list_render_owner";
import { PAGE } from "../../src/js/page_stack";
import { LIST_CARD_ROWS } from "../../src/js/mobile_layout";
import { i18n } from "../../src/js/i18n";

const pad7 = (n) => String(n).padStart(7, " ");
const brdRow = (num, name) =>
  pad7(num) + "  " + String(name).padEnd(13, " ") + "綜合  ｜閒聊｜ 測試看板";
const lineRow = (num) =>
  pad7(num) + "   " + "-".repeat(12) + "      " + "-".repeat(42);
const blockedRow = (num, name) =>
  pad7(num) + "X  " + String(name).padEnd(13, " ") + "[禁入] <目前無法進入此看板>";
const FOOT_FAV =
  "  選擇看板    (a)增加看板 (s)進入已知板名 (y)列出全部 (v/V)已讀/未讀";
const HEADER_NUM =
  "   編號   看  板       類別   中   文   敘   述               人氣 板   主";

// totalRows ＝終端機列數；body 佔 rows-4（＝pttbbs 的 p_lines）。預設 24 列。
function brdScreenRows({
  startNum = 1,
  count = 20,
  bodyRows = null,
  totalRows = 24,
} = {}) {
  const rowTexts = ["【看板列表】 批踢踢實業坊", "[←][q]回上層 [↑↓]選擇", HEADER_NUM];
  const body =
    bodyRows ||
    Array.from({ length: count }, (_, i) => brdRow(startNum + i, "B" + (startNum + i)));
  for (let i = 0; i < totalRows - 4; ++i) rowTexts.push(body[i] || "");
  rowTexts.push(FOOT_FAV);
  return rowTexts;
}

// TermChar 夠用的替身：render 層不參與這支測試，只要 ch/isLeadByte/resetAttr。
const charOf = (ch) => ({ ch, isLeadByte: false, resetAttr() {} });
const rowChars = (text) =>
  Array.from({ length: 80 }, (_, i) => charOf(text[i] || " "));

function makeSession({ prefOn = true, rows = 24 } = {}) {
  window.localStorage.setItem(
    "pttchrome.pref.v1",
    JSON.stringify({ values: { enableEasyReading: prefOn } })
  );
  const enqueued = [];
  const hints = [];
  const joined = [];
  const core = { conn: { isConnected: true, send() {} } };
  const view = {
    chh: 0, // 沒有 DOM ⇒ 捲動數學一律走「量不到」的分支
    hideCursor() {},
    showCursor() {},
    resetBoardListAccumulation() {},
    copyListScreen: () => [...termBuf._rowTexts],
    accumulateBoardListLines: (screen) => joined.push(screen),
    flashListHint: (m) => hints.push(m),
    promptListInput: null,
    componentScreen: null,
  };
  let settleListener = null;
  const termBuf = {
    rows,
    cols: 80,
    lines: [],
    brdListLines: [],
    brdListLineNums: [],
    listRenderMode: "native",
    listRenderOwner: null,
    lineChangeds: new Array(rows).fill(false),
    changed: false,
    settleSnapshot: null,
    startedEasyReading: false,
    _rowTexts: new Array(rows).fill(""),
    getRowText(r) {
      return this._rowTexts[r] || "";
    },
    addEventListener(name, fn) {
      if (name === "screenSettled") settleListener = fn;
    },
    notify() {},
    // 餵一幀畫面進 session（模擬 term_buf 的 screenSettled）。
    feed(rowTexts, { curX = 0, curY = 3, changedRows = null } = {}) {
      this._rowTexts = rowTexts;
      this.cur_x = curX;
      this.cur_y = curY;
      this.settleSnapshot = {
        curX,
        curY,
        changedRows: changedRows || new Set([3]),
        cursorMoved: true,
      };
      settleListener();
    },
  };
  const queue = {
    idle: true,
    inFlightKind: null,
    enqueue(cmd) {
      enqueued.push(cmd);
    },
    onSettle() {
      return null;
    },
    flush() {},
    flushPending() {},
    flushPendingKind(prefix) {
      this.pendingKindFlushed = prefix;
    },
    expedite(ms) {
      this.expedited = ms;
    },
    hasKind(prefix) {
      return enqueued.some((c) => (c.kind || "").indexOf(prefix) === 0);
    },
    flushKind() {},
  };
  const s = new BoardListSession(core, view, termBuf, queue);
  return { s, termBuf, queue, enqueued, hints, joined, view, core };
}

// 把一頁畫面塞進緩衝（term_view.accumulateBoardListLines 在真實路徑上做的事）。
function seedBuffer(termBuf, startNum, count) {
  termBuf.brdListLines = [];
  termBuf.brdListLineNums = [];
  for (let i = 0; i < count; ++i) {
    termBuf.brdListLines.push(rowChars(brdRow(startNum + i, "B" + (startNum + i))));
    termBuf.brdListLineNums.push(startNum + i);
  }
}

const keyEvent = (key, mods = {}) => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
  defaultPrevented: false,
  preventDefault() {
    this.defaultPrevented = true;
  },
});

afterEach(() => localStorage.clear());

// ---------------------------------------------------------------------------

// PTT opens a board list on its last page, which is shorter than the screen
// (#569, first_page.js).
describe("a short first page: the page before is read before the list shows", () => {
  // Boards 21-24 of 24, PTT's cursor on 23.
  const SHORT = brdScreenRows({ startNum: 21, count: 4 });
  const land = () => {
    const h = makeSession();
    h.termBuf.feed(SHORT, { curY: 5 });
    return h;
  };
  const answer = (h) => {
    h.termBuf._rowTexts = brdScreenRows({ startNum: 1, count: 20 });
    h.termBuf.cur_y = 5;
    return h.s._collectFacts(null);
  };

  test("the reducer: wherever the list would start, unless another owner's command is on the line", () => {
    const short = { type: "settle", ctx: "brdlist", engageEligible: true, shortPage: true };
    const wait = { next: "opening", actions: ["first-page"] };
    expect(transitionBoardListSession("idle", short)).toEqual(wait);
    expect(transitionBoardListSession("suspended", short)).toEqual(wait);
    expect(transitionBoardListSession("active", { ...short, sameVariant: false })).toEqual(wait);
    expect(transitionBoardListSession("functionMode", { ...short, type: "resume-probe", holdReason: "passthrough" })).toEqual(wait);
    expect(transitionBoardListSession("idle", { ...short, inFlightKind: BRD_CMD_PREFIX + "open-board" })).toEqual(wait);
    expect(transitionBoardListSession("idle", { ...short, inFlightKind: "aid-escape" })).toEqual({ next: "active", actions: ["seed", "start-fill"] });
    // The same list again keeps its rows.
    expect(transitionBoardListSession("active", { ...short, sameVariant: true }).actions).toEqual(["continue-fill"]);
    expect(transitionBoardListSession("suspended", { ...short, sameVariant: true, landedSameList: true }).actions).toEqual(["resume-in-place"]);
  });

  test("one Page Up; the list starts from both pages with PTT's row selected, and asks for nothing below", () => {
    const h = land();
    expect(h.enqueued.map((c) => [c.kind, c.keys])).toEqual([[BRD_CMD_PREFIX + "first-page", "\x1b[5~"]]);
    expect([h.s.state, h.s.awaitingPresentation()]).toEqual(["opening", true]);
    expect(h.enqueued[0].expect(null, h.s._collectFacts(null))).toBe(false);
    const landed = h.enqueued[0].expect(null, answer(h));
    expect(landed).toBeTruthy();
    h.enqueued[0].onDone(landed);
    expect([h.s.state, h.s._renderMode, h.s.awaitingPresentation()]).toEqual(["active", "buffer", false]);
    expect(h.joined).toEqual([SHORT]);
    expect([h.s._selectedNum, h.s._serverNum]).toEqual([23, 3]);
    expect([h.s._edgeUp, h.s._edgeDown]).toEqual([true, true]);
    expect(h.enqueued).toHaveLength(1);
  });

  test("PTT silent: the boards read, with a message, and nothing more is asked", () => {
    const h = land();
    h.enqueued[0].onFail("miss", null);
    expect(h.s.state).toBe("active");
    expect(h.joined).toEqual([SHORT]);
    expect(h.hints).toEqual([i18n("boardList_pageBeforeTimeout")]);
    seedBuffer(h.termBuf, 21, 4);
    h.s._maybeFill();
    expect(h.enqueued).toHaveLength(1);
  });

  test("PTT silent under a layer a Back revealed: the stack speaks for that page", () => {
    const h = land();
    h.core.navigationStack = { handingOff: true };
    h.enqueued[0].onFail("miss", null);
    expect(h.s.state).toBe("active");
    expect(h.hints).toEqual([]);
  });

  test("PTT silent and on another screen: that screen decides", () => {
    const h = land();
    h.termBuf._rowTexts = new Array(24).fill("");
    h.enqueued[0].onFail("miss", null);
    expect([h.s.state, h.s._renderMode]).toEqual(["functionMode", "native"]);
    expect(h.joined).toEqual([]);
  });

  test("the reader acts: the list shows now, and the page before joins it", () => {
    const h = land();
    expect(h.s.startNow()).toBe(true);
    expect([h.s.state, h.s.startNow()]).toEqual(["active", false]);
    expect(h.s._edgeUp).toBe(false);
    h.enqueued[0].onDone(h.enqueued[0].expect(null, answer(h)));
    expect([h.s._edgeUp, h.s._serverNum, h.s._selectedNum]).toEqual([true, 3, 23]);
  });

  test("a full page, and a list that is whole, start at once", () => {
    for (const page of [{ startNum: 5, count: 20 }, { startNum: 1, count: 4 }]) {
      const h = makeSession();
      h.termBuf.feed(brdScreenRows(page));
      expect(h.s.state).toBe("active");
      expect(h.enqueued.some((c) => c.kind === BRD_CMD_PREFIX + "first-page")).toBe(false);
    }
  });
});

describe("transitionBoardListSession（純 reducer）", () => {
  const settle = (o) => ({ type: "settle", ctx: "brdlist", ...o });

  test("idle：可 engage 的看板列表 ＋ pref 開著 → active（seed + start-fill）", () => {
    expect(
      transitionBoardListSession("idle", settle({ engageEligible: true }))
    ).toEqual({ next: "active", actions: ["seed", "start-fill"] });
  });

  test("idle：pref 關著就不 engage", () => {
    expect(
      transitionBoardListSession("idle", settle({ engageEligible: false })).next
    ).toBe("idle");
  });

  test("idle：不在本期範圍的看板列表（全部看板／newflag）不 engage", () => {
    expect(
      transitionBoardListSession(
        "idle",
        settle({ ctx: "brdlist-other", engageEligible: true })
      ).next
    ).toBe("idle");
  });

  test("active：同變體的看板列表 → 續抓；換了變體 → 整份重建（編號空間換了）", () => {
    expect(
      transitionBoardListSession("active", settle({ sameVariant: true })).actions
    ).toEqual(["continue-fill"]);
    expect(
      transitionBoardListSession("active", settle({ sameVariant: false })).actions
    ).toEqual(["rebuild"]);
  });

  test("active：進板 → suspended（緩衝留著）；回主功能表 → 收攤回 idle", () => {
    // 進板＝還會從同一個 choose_board 退回來 ⇒ 緩衝與捲動錨留著，
    // 退板時原樣接上（不變量 N6）。主功能表＝真的離開，上一層是另一個編號空間。
    expect(
      transitionBoardListSession("active", settle({ ctx: "article-list" }))
    ).toEqual({ next: "suspended", actions: ["suspend"] });
    expect(transitionBoardListSession("active", settle({ ctx: "menu" }))).toEqual({
      next: "idle",
      actions: ["cleanup"],
    });
  });

  test("suspended：退回同一份清單 → resume-in-place（捲動錨不動）", () => {
    expect(
      transitionBoardListSession(
        "suspended",
        settle({ sameVariant: true, landedSameList: true, engageEligible: true })
      )
    ).toEqual({ next: "active", actions: ["resume-in-place"] });
  });

  test("suspended：落到別份清單（目錄看板遞迴／換變體）→ 整份重建", () => {
    // 分類看板的目錄列 Enter 會遞迴進另一份 choose_board：footer 變體一模一樣、
    // 編號同樣是絕對位置 ⇒ 只比 variant 會把兩份清單混進同一個緩衝。
    for (const o of [
      { sameVariant: true, landedSameList: false },
      { sameVariant: false, landedSameList: true },
    ])
      expect(
        transitionBoardListSession(
          "suspended",
          settle({ ...o, engageEligible: true })
        )
      ).toEqual({ next: "active", actions: ["seed", "start-fill"] });
  });

  test("suspended：板內的一切 settle 都只是 stay", () => {
    for (const ctx of ["article-list", "brdlist-other", "other"])
      expect(
        transitionBoardListSession("suspended", settle({ ctx })).next
      ).toBe("suspended");
  });

  test("suspended：回主功能表 → cleanup；交易在飛時不得插隊", () => {
    expect(
      transitionBoardListSession("suspended", settle({ ctx: "menu" }))
    ).toEqual({ next: "idle", actions: ["cleanup"] });
    // AID 退出前導段行經選單／看板列表時不得被 cleanup 的 flush 打斷（同 functionMode）。
    for (const ctx of ["menu", "brdlist"])
      expect(
        transitionBoardListSession(
          "suspended",
          settle({ ctx, inFlightKind: "aid-escape", engageEligible: true })
        )
      ).toEqual({ next: "suspended", actions: [] });
  });

  test("suspended：pref 關掉／不可 engage → 收攤", () => {
    expect(
      transitionBoardListSession("suspended", { type: "pref-off" })
    ).toEqual({ next: "idle", actions: ["cleanup"] });
    expect(
      transitionBoardListSession(
        "suspended",
        settle({ sameVariant: true, landedSameList: true, engageEligible: false })
      )
    ).toEqual({ next: "idle", actions: ["cleanup"] });
  });

  test("REGRESSION（I10）：active 收到不在本期範圍的看板列表 → 顯性切原生", () => {
    // 在我的最愛按 y 會就地變成「全部看板」（footer 變體換掉、編號空間也換掉）。
    // 沿用舊緩衝繼續畫就是畫錯的清單。
    expect(
      transitionBoardListSession("active", settle({ ctx: "brdlist-other" }))
    ).toEqual({ next: "functionMode", actions: ["enter-native"] });
  });

  test("active：交易在飛／這一幀剛被命令消費 → 中間幀，不得誤降級", () => {
    expect(
      transitionBoardListSession(
        "active",
        settle({ ctx: "other", inFlightKind: "brd-fetch-down" })
      ).next
    ).toBe("active");
    expect(
      transitionBoardListSession("active", settle({ ctx: "other", consumed: true }))
        .next
    ).toBe("active");
  });

  test("functionMode：黏性原生 —— settle 本身不解除 hold，只有情境變換才放開", () => {
    expect(
      transitionBoardListSession("functionMode", settle({ ctx: "brdlist" })).next
    ).toBe("functionMode");
    expect(
      transitionBoardListSession("functionMode", settle({ ctx: "brdlist-other" })).next
    ).toBe("functionMode");
    expect(
      transitionBoardListSession("functionMode", settle({ ctx: "menu" }))
    ).toEqual({ next: "idle", actions: ["cleanup"] });
  });

  test("functionMode：交易在飛時不得收攤（會 flush 掉自己的命令）", () => {
    expect(
      transitionBoardListSession(
        "functionMode",
        settle({ ctx: "menu", inFlightKind: "brd-leave" })
      ).next
    ).toBe("functionMode");
  });

  test("opening：任何 settle 都不轉態（落地由 queue 的 expect 判），鍵一律吞掉", () => {
    expect(transitionBoardListSession("opening", settle({ ctx: "menu" })).next).toBe(
      "opening"
    );
    expect(
      transitionBoardListSession("opening", { type: "key", keyClass: "nav" }).next
    ).toBe("opening");
    expect(
      transitionBoardListSession("opening", { type: "transaction-failed" })
    ).toEqual({ next: "functionMode", actions: ["enter-native"] });
  });

  test("pref 關掉 → 不論在哪個狀態都收攤（idle 時是 no-op）", () => {
    expect(transitionBoardListSession("active", { type: "pref-off" })).toEqual({
      next: "idle",
      actions: ["cleanup"],
    });
    expect(
      transitionBoardListSession("idle", { type: "pref-off" }).actions
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("engage / 收攤", () => {
  test("Back to a parent rebuilds when PTT shows a different board at a kept number", () => {
    const { core, s, termBuf, view } = makeSession();
    const saved = { variant: "fav", newflag: false, buffer: {
      numMap: new Map([[1, rowChars(brdRow(1, "OldBoard"))]])
    }};
    core.navigationStack = {
      handoff: { level: PAGE.BOARD_LIST },
      showsLayerOf: () => true,
      shownLayer: () => ({ listPage: { session: saved } })
    };
    view.restoreBoardListBuffer = vi.fn();
    const landing = brdScreenRows({ bodyRows: [brdRow(1, "NewBoard")] });
    termBuf.feed(landing);
    expect(view.restoreBoardListBuffer).not.toHaveBeenCalled();
    expect(s.state).toBe("active");
    expect(s._selectedNum).toBe(1);
  });

  test("initial presentation query recognizes a ready page without taking ownership or sending keys", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf._rowTexts = brdScreenRows();
    termBuf.cur_x = 0;
    termBuf.cur_y = 3;
    expect(s.awaitingPresentation()).toBe(true);
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
    expect(termBuf.listRenderOwner).toBeNull();
    expect(enqueued).toEqual([]);
    termBuf.feed(brdScreenRows());
    expect(s.state).toBe("active");
  });

  test("initial presentation query leaves unsupported screens and existing operations alone", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf._rowTexts = brdScreenRows();
    termBuf.cur_x = 0;
    termBuf.cur_y = 3;
    termBuf._rowTexts[2] = HEADER_NUM.replace("編號", "總數");
    expect(s.awaitingPresentation()).toBe(false);
    termBuf._rowTexts = brdScreenRows();
    for (const state of ["functionMode", "suspended", "opening", "active"]) {
      s.state = state;
      expect(s.awaitingPresentation()).toBe(false);
    }
    s.state = "idle";
    window.localStorage.setItem("pttchrome.pref.v1", JSON.stringify({ values: { enableEasyReading: false } }));
    expect(s.awaitingPresentation()).toBe(false);
    expect(enqueued).toEqual([]);
  });

  test("進到我的最愛 → active，並宣告 buf.listRenderMode 的所有權", () => {
    const { s, termBuf } = makeSession();
    termBuf.feed(brdScreenRows());
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
    expect(termBuf.listRenderOwner).toBe("board-list");
  });

  test("easy reading off ⇒ never engages (the screen stays native)", () => {
    const { s, termBuf } = makeSession({ prefOn: false });
    termBuf.feed(brdScreenRows());
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
  });

  // REGRESSION：設定頁「BBS 終端機大小 → 固定字體大小」的列數是由視窗高度反推
  // （term_size.calcTermSize），可視高 > 480px 就 > 24 列 ⇒ 舊碼的 `rows === 24`
  // 讓整個功能靜默失效（勾了設定完全沒反應）。下界 24 照 mbbsd/term.c:55。
  test("REGRESSION：非 24 列的終端機（固定字體大小模式）照樣接管", () => {
    const { s, termBuf } = makeSession({ rows: 40 });
    expect(s._engageEligible()).toBe(true);
    termBuf.feed(brdScreenRows({ count: 36, totalRows: 40 }), { curY: 3 });
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
    expect(termBuf.listRenderOwner).toBe("board-list");
  });

  test("落到主功能表 → 收攤，所有權釋放回原生", () => {
    const { s, termBuf } = makeSession();
    termBuf.feed(brdScreenRows());
    const menu = new Array(24).fill("");
    menu[0] = "【主功能表】 批踢踢實業坊";
    termBuf.feed(menu, { curY: 5 });
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
    expect(termBuf.listRenderOwner).toBeNull();
  });

  // 看板列表的 header 是**自己的**常數（BRD_HEADER_ROWS，與文章列表的
  // LIST_HEADER_ROWS 同值但語意不同）。滑鼠座標鏈兩種列表共用，所以「render row
  // ↔ body idx」的換算一律走 session 的 headerRows()，不得寫死任一常數。
  test("列號換算走 session 的 headerRows()（不是寫死的常數）", () => {
    const mk = () => {
      const ctx = makeSession();
      ctx.termBuf.feed(brdScreenRows());
      seedBuffer(ctx.termBuf, 1, 20);
      ctx.s._serverNum = ctx.s._selectedNum; // 真游標已同步 ⇒ 開板不必先跳號
      return ctx;
    };
    // baseline：header = 3 ⇒ render row 3 是 body 第 0 項，點下去會開板。
    // （少了這段，下面那條會在「其實根本沒走到換算」的情況下沉默通過。）
    const base = mk();
    expect(base.s.headerRows()).toBe(3);
    base.s.onMouseClick(3, 10);
    expect(base.s.state).toBe("opening");
    expect(base.s._selectedNum).toBe(1);

    // headerRows 換成 4 ⇒ 同一個 render row 落在 header 區，不得開板。
    const moved = mk();
    moved.s.headerRows = () => 4;
    moved.s.onMouseClick(3, 10);
    expect(moved.s.state).toBe("active");
    // row 4 才是 body 第 0 項。
    moved.s.onMouseClick(4, 10);
    expect(moved.s.state).toBe("opening");
    expect(moved.s._selectedNum).toBe(1);
  });

  test("disable()：pref 關掉一律回到原生", () => {
    const { s, termBuf } = makeSession();
    termBuf.feed(brdScreenRows());
    s.disable();
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
  });
});

// ---------------------------------------------------------------------------

describe("鍵盤白名單（board.c:1751-1840 的同義鍵）", () => {
  // _classifyKey 讀 this._autoResumeEnabled()（A 類鍵的 pref 閘門），所以要給一個
  // 有那支方法的 receiver。預設開＝產品預設值。
  const cls = (key, mods) =>
    BoardListSession.prototype._classifyKey.call(
      { _autoResumeEnabled: () => true },
      keyEvent(key, mods)
    );

  test("導覽鍵：board.c 的同義鍵集合（PgUp 多一個 'b'、Home 是 '0'）", () => {
    expect(cls("ArrowUp")).toEqual({ class: "nav", op: "up" });
    expect(cls("k")).toEqual({ class: "nav", op: "up" });
    expect(cls("p")).toEqual({ class: "nav", op: "up" });
    expect(cls("j")).toEqual({ class: "nav", op: "down" });
    expect(cls("n")).toEqual({ class: "nav", op: "down" });
    expect(cls("b")).toEqual({ class: "nav", op: "pgup" });
    expect(cls("P")).toEqual({ class: "nav", op: "pgup" });
    expect(cls(" ")).toEqual({ class: "nav", op: "pgdn" });
    expect(cls("N")).toEqual({ class: "nav", op: "pgdn" });
    expect(cls("0")).toEqual({ class: "nav", op: "home" });
    expect(cls("$")).toEqual({ class: "nav", op: "end" });
  });

  // 'e' 在 board.c 新舊兩代都是離開：舊 choose_board `case 'e': case KEY_LEFT: … ch = 'q'`、
  // newui `board.c#boardlist_cmds` `{ 'e', …, board_cmd_quit }`。以前誤分成 passthrough
  // （切原生鏡像繞一圈才離開）。
  test("開／離開：'r'/'l' 也是開，'e' 也是離開（board.c 新舊版皆然）", () => {
    expect(cls("Enter").class).toBe("open");
    expect(cls("r").class).toBe("open");
    expect(cls("l").class).toBe("open");
    expect(cls("ArrowLeft").class).toBe("leave");
    expect(cls("q").class).toBe("leave");
    expect(cls("e").class).toBe("leave");
  });

  test("1-9 收集跳號；h 是說明；好讀沒有呈現的功能鍵一律 unsupported（#192）", () => {
    expect(cls("5")).toEqual({ class: "jump-digit", digit: "5" });
    expect(cls("h")).toEqual({ class: "help" });
    expect(cls("H")).toEqual({ class: "help" });
    expect(cls("?")).toEqual({ class: "help" });
    expect(cls("Q").class).toBe("leave");
    // `*`（tag all）不是 A 類：它一次翻掉整份清單的 tag 標記。`s` 由 term_view 先開
    // 搜尋彈窗（article_search.tryOpenSearchModal），走不到這裡。
    for (const k of ["y", "/", "a", "D", "m", "s", "*"])
      expect(cls(k).class).toBe("unsupported");
  });

  test("c / C / S are the list's view switches (#221): c on the favorites and a class, S on the favorites and a class", () => {
    const P = BoardListSession.prototype;
    const at = (variant, key) =>
      P._classifyKey.call(
        { _autoResumeEnabled: () => true, _variant: variant, _toggleClass: P._toggleClass, _offersToggle: P._offersToggle },
        keyEvent(key)
      );
    expect(at("fav", "c")).toEqual({ class: "list-toggle", toggle: "newflag" });
    expect(at("class", "C")).toEqual({ class: "list-toggle", toggle: "newflag" });
    expect(at("class", "S")).toEqual({ class: "list-toggle", toggle: "sort" });
    // On the favorites `S` asks first (the reorder sheet, _askFavSort).
    expect(at("fav", "S")).toEqual({ class: "list-toggle", toggle: "sort" });
    for (const k of ["c", "C", "S"]) expect(at("classroot", k).class).toBe("unsupported");
  });

  test("A 類鍵（t / v / V：board.c 原地重繪）→ native-inplace，全程不切原生", () => {
    // 枚舉即合約（board.c#choose_board）：t 是 fav_tag + fall through KEY_DOWN、
    // v/V 是 brc_toggle_all_read → show_brdlist 原地重畫。三者都不開 prompt、
    // 不換編號空間 ⇒ 走凍結交易。
    for (const k of ["t", "v", "V"]) expect(cls(k).class).toBe("native-inplace");
  });

  test("送不出 byte 的鍵（F1 / CapsLock）→ ignore，不轉態也不 preventDefault", () => {
    expect(cls("F1").class).toBe("ignore");
    expect(cls("CapsLock").class).toBe("ignore");
  });
});

// ---------------------------------------------------------------------------

describe("本地導覽（游標夾住，不照抄 PTT 的 wrap）", () => {
  function activeSession(count = 40) {
    const { s, termBuf, queue, enqueued, hints } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, count);
    s._edgeUp = true;
    s._edgeDown = true;
    s._selectedNum = 1;
    s._topNum = 1;
    return { s, termBuf, queue, enqueued, hints };
  }

  test("REGRESSION：第一項按 ↑ **停在原地**（board.c 會 wrap 到最後一項）", () => {
    const { s } = activeSession();
    s.onKeyDown(keyEvent("ArrowUp"));
    expect(s._selectedNum).toBe(1);
  });

  test("REGRESSION：第一項按 PgUp 停在第一項（board.c 會 fall-through 到 KEY_END）", () => {
    const { s } = activeSession();
    s.onKeyDown(keyEvent("PageUp"));
    expect(s._selectedNum).toBe(1);
  });

  test("REGRESSION：最後一項按 ↓／PgDn 停在最後（board.c 會回捲到第 1 項）", () => {
    const { s } = activeSession();
    s._selectedNum = 40;
    s._topNum = 21;
    s.onKeyDown(keyEvent("ArrowDown"));
    expect(s._selectedNum).toBe(40);
    s.onKeyDown(keyEvent("PageDown"));
    expect(s._selectedNum).toBe(40);
  });

  test("PgDn 以視口頂為基準往下一整頁（p_lines=20）", () => {
    const { s } = activeSession();
    s.onKeyDown(keyEvent("PageDown"));
    expect(s._selectedNum).toBe(21);
  });

  // 合約變更 2026-09-05（與 list_session 同步）：Home/End 一律走 server 並送
  // 原生鍵。board.c:1768/1830 CONFIRMED —— KEY_END → num = brdnum-1、
  // KEY_HOME/'0' → num = 0。邊界已確認也照送（舊碼在這裡是本地瞬移＋零 byte）。
  test("End／Home 一律送原生鍵交易，不本地跳", () => {
    for (const [key, kind, keys] of [
      ["End", "jump-end", "\x1b[4~"],
      ["Home", "jump-home", "\x1b[1~"]
    ]) {
      const { s, enqueued } = activeSession();
      s._edgeUp = true;
      s._edgeDown = true;
      s.onKeyDown(keyEvent(key));
      expect(enqueued.map((c) => c.kind)).toEqual([BRD_CMD_PREFIX + kind]);
      expect([enqueued[0].keys, enqueued[0].fullRepaint]).toEqual([keys, true]);
    }
  });

  // REGRESSION 2026-09-05（與 list_session 同一個洞）：舊碼
  // `if (!this._queue.idle) return;` 讓背景抓頁在飛時整個按鍵靜默消失。
  test("背景抓頁在飛時 End 仍送得出去（舊碼靜默丟棄 → 紅）", () => {
    const { s, queue, enqueued } = activeSession();
    queue.idle = false;
    queue.inFlightKind = BRD_CMD_PREFIX + "fetch-down";
    s.onKeyDown(keyEvent("End"));
    expect(enqueued.map((c) => c.kind)).toEqual([BRD_CMD_PREFIX + "jump-end"]);
    // 前景優先：排隊中的抓頁丟掉、在飛的那筆縮短等待（不 flush，保持配對）。
    expect(queue.pendingKindFlushed).toBe(BRD_CMD_PREFIX + "fetch");
    expect(queue.expedited).toBe(250);
  });

  test("連按 End 只排一筆", () => {
    const { s, queue, enqueued } = activeSession();
    queue.idle = false;
    s.onKeyDown(keyEvent("End"));
    s.onKeyDown(keyEvent("End"));
    expect(enqueued.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------

// 遠跳（Home/End）期間 evict 的樞紐必須是落點那一側 —— 與 ListSession 同構的同一個
// bug（2026-09-10 回報「好讀列表 Home/End 有時失效」）。
// 樞紐若還是「跳之前的視口頂」，evictListBuffer 的「砍離樞紐最遠的那一端」正好把剛
// 落地的那一頁砍掉（緩衝吃滿 MAX_LIST_ROWS 時）。
describe("evictPivot（遠跳期間改用落點樞紐）", () => {
  test("沒有遠跳在飛 → 視口優先，退路才是選取", () => {
    const { s } = makeSession();
    s._topNum = 115;
    s._selectedNum = 100;
    expect(s.evictPivot()).toBe(115);
    s._topNum = null;
    expect(s.evictPivot()).toBe(100);
  });

  test("遠跳在飛 → 與 prunePivot 同一個覆寫（null 留板尾、1 留第 1 項）", () => {
    const { s } = makeSession();
    s._topNum = 115;
    s._selectedNum = 100;
    s._prunePivotOverride = null; // brd-jump-end 在飛
    expect(s.evictPivot()).toBe(null);
    expect(s.prunePivot()).toBe(null);
    s._prunePivotOverride = 1; // brd-jump-home 在飛
    expect(s.evictPivot()).toBe(1);
    s._prunePivotOverride = undefined;
    expect(s.evictPivot()).toBe(115);
  });
});

describe("抓頁（跳號一腿，不用會 wrap 的 PgUp/PgDn）", () => {
  test("往下抓：跳到緩衝底端的下一號，帶 \\f 保證有回應", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._fillPages = 0;
    s._enqueueFetch(1, "key");
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].keys).toBe("21\r");
    expect(enqueued[0].fullRepaint).toBe(true);
    expect(enqueued[0].kind.startsWith(BRD_CMD_PREFIX)).toBe(true);
  });

  test("往下抓卻停在原地 ⇒ 板尾（search_num 夾住），設 edgeDown 且不再送", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._enqueueFetch(1, "key");
    const cmd = enqueued[0];
    // 落點編號 20 ＝ base，代表 21 被夾回 20 ⇒ 到底了
    const facts = { brd: { parked: true, cursorNum: 20 } };
    expect(cmd.expect(null, facts)).toBe(true);
    cmd.onDone();
    expect(s._edgeDown).toBe(true);
  });

  test("已經在第 1 項時往上不送任何 byte，直接確認上緣", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._enqueueFetch(-1, "key");
    expect(enqueued).toHaveLength(0);
    expect(s._edgeUp).toBe(true);
  });

  test("REGRESSION：落在最後一頁時，往下到邊之後要**換方向往上**補", () => {
    // `choose_board` 的 `num` 是 static（board.c:1646）⇒ PTT 記得上次離開的位置，
    // 進來常常直接落在最後一頁。只往下填的話那一腿一次就撞到板尾，背景填充就此
    // 結束，畫面只剩落點那幾列 ＋ 一整片空白列（2026-09-03 live 實測 buffered=4）。
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows({ startNum: 5, count: 20 }), { curY: 3 });
    seedBuffer(termBuf, 21, 4); // 落點頁＝板尾那 4 項
    expect(s.state).toBe("active");
    s._fillTarget = 200;
    s._fillPages = 0;
    s._edgeUp = false;
    s._edgeDown = false;
    s._topNum = 21;
    s._maybeFill();
    // 第一腿往下 → 被 search_num 夾住 ⇒ 板尾
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].keys).toBe("25\r");
    // 落點停在 24（＝base）⇒ search_num 夾住了，也就是板尾
    enqueued[0].expect(null, { brd: { parked: true, cursorNum: 24 } });
    enqueued[0].onDone();
    expect(s._edgeDown).toBe(true);
    // **關鍵**：緊接著要有第二腿往上，否則上面整份清單永遠補不回來
    expect(enqueued).toHaveLength(2);
    expect(enqueued[1].keys).toBe("20\r");
    expect(enqueued[1].kind).toBe(BRD_CMD_PREFIX + "fetch-up");
  });

  test("兩端都確認之後就停手（不得無限往返）", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows({ startNum: 1, count: 20 }));
    seedBuffer(termBuf, 1, 20);
    s._edgeUp = true;
    s._edgeDown = true;
    s._fillTarget = 200;
    s._maybeFill();
    expect(enqueued).toHaveLength(0);
  });

  test("抓頁逾時是良性的：不切模式，也不是到邊", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._enqueueFetch(1, "fill");
    enqueued[0].onFail("timeout");
    expect(s._edgeDown).toBe(false);
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
  });

  test("a read PTT did not answer is asked again by the reader's next scroll that way, once", () => {
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let now = 1000;
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 41, 60);
    s._selectedNum = s._topNum = 41;
    s._edgeDown = true;
    s._fillTarget = 100;
    s._enqueueFetch(-1, "fill");
    enqueued[0].onFail("timeout");
    // The list's own reading stops that way.
    s._maybeFill();
    expect(enqueued).toHaveLength(1);
    s._moveSelection("up");
    expect(enqueued).toHaveLength(2);
    enqueued[1].onFail("timeout");
    // The key still held down is the same scroll.
    now += 30;
    s._moveSelection("up");
    expect(enqueued).toHaveLength(2);
    now += 1000;
    s._moveSelection("up");
    expect(enqueued).toHaveLength(3);
    expect(s._edgeUp).toBe(false);
    // PTT's answer decides: the jump lands, then on the row it started from.
    enqueued[2].expect(null, { brd: { parked: true, cursorNum: 41 } });
    enqueued[2].onDone(true);
    expect(s._edgeUp).toBe(true);
    vi.restoreAllMocks();
  });
});

// ---------------------------------------------------------------------------

describe("Enter 進看板", () => {
  function ready() {
    const ctx = makeSession();
    ctx.termBuf.feed(brdScreenRows());
    seedBuffer(ctx.termBuf, 1, 20);
    ctx.s._selectedNum = 3;
    ctx.s._serverNum = 3; // 真游標已同步 ⇒ 不必先跳號
    return ctx;
  }

  test("一般看板：送 Enter，落地後交還畫面讓另一邊接手", () => {
    const { s, termBuf, enqueued } = ready();
    s.onKeyDown(keyEvent("Enter"));
    expect(s.state).toBe("opening");
    expect(termBuf.listRenderMode).toBe("frozen");
    const cmd = enqueued[enqueued.length - 1];
    expect(cmd.keys).toBe("\r");
    // 任何一幀 settle 都是回應：落點可能是進板畫面、文章列表，也可能是進了
    // 資料夾／群組看板的另一份看板列表，一律交還畫面後由內容重新決定。
    expect(cmd.expect()).toBe(true);
    cmd.onDone();
    // 落點未知（facts 缺）⇒ 保留緩衝等退板指紋判（見 _enqueueLandingKey）。
    expect(s.state).toBe("suspended");
    expect(termBuf.listRenderMode).toBe("native");
  });

  test("REGRESSION：分隔線列不得送 Enter（board.c 直接 break ⇒ 零回應會凍畫面）", () => {
    const { s, termBuf, enqueued, hints } = ready();
    termBuf.brdListLines[2] = rowChars(lineRow(3));
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued).toHaveLength(0);
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
    expect(hints.length).toBe(1); // 吞掉不得無聲
  });

  test("REGRESSION：禁入／隱板列同樣不得送 Enter（HasBoardPerm 為假，零回應）", () => {
    const { s, enqueued, termBuf, hints } = ready();
    termBuf.brdListLines[2] = rowChars(blockedRow(3, "SYSOP"));
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued).toHaveLength(0);
    expect(s.state).toBe("active");
    expect(hints.length).toBe(1);
  });

  test("真游標落後選取時先跳號同步（choose_board 的 num 是 static，會決定落點）", () => {
    const { s, enqueued } = ready();
    s._serverNum = 1;
    s._selectedNum = 7;
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].keys).toBe("7\r");
    expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "open-sync-jump");
    // 同步腿落地後才送 Enter（同 tick 直送會踩 pttbbs typeahead）
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\r");
  });

  test("REGRESSION：同步腿只認同一份清單 —— 換了清單同編號是別的看板，不得接著送 Enter", () => {
    const { s, termBuf, enqueued } = ready();
    s._serverNum = 1;
    s._selectedNum = 7;
    s.onKeyDown(keyEvent("Enter"));
    const sync = enqueued[0];
    const landedFacts = (bodyRows) => {
      termBuf._rowTexts = brdScreenRows({ bodyRows });
      termBuf.cur_y = 3 + 6;
      return s._collectFacts(null);
    };
    const same = Array.from({ length: 20 }, (_, i) => brdRow(1 + i, "B" + (1 + i)));
    const other = Array.from({ length: 20 }, (_, i) => brdRow(1 + i, "C" + (1 + i)));
    expect(sync.expect(null, landedFacts(same))).toBe(true);
    // 同變體、同編號，但板名整頁對不上（目錄看板遞迴進另一份 choose_board）
    expect(sync.expect(null, landedFacts(other))).toBe(false);
    // 游標列是分隔線（解析不出板名）不算矛盾
    const withLine = same.slice();
    withLine[6] = lineRow(7);
    expect(sync.expect(null, landedFacts(withLine))).toBe(true);
    // 變體換了
    s._variant = "class";
    expect(sync.expect(null, landedFacts(same))).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe("離開（←/q）", () => {
  test("先同步真游標再送 ←，落地後收攤（上層可能是主功能表或另一份看板列表）", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._selectedNum = 5;
    s._serverNum = 1;
    s.onKeyDown(keyEvent("ArrowLeft"));
    expect(enqueued[0].keys).toBe("5\r");
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\x1b[D");
    enqueued[1].onDone();
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
  });

  // 同步只是為了下次進來的落點：失敗了一樣要離開，Back 不能不見。
  test("sync 腿失敗 → 照樣送 ←；← 也失敗才停在原頁", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._selectedNum = 5;
    s._serverNum = 1;
    s.onKeyDown(keyEvent("ArrowLeft"));
    enqueued[0].onFail();
    expect(enqueued[1].keys).toBe("\x1b[D");
    expect(s._renderMode).not.toBe("native");
    enqueued[1].onFail();
    expect(s.failed()).toBe(true);
    expect(s._renderMode).toBe("frozen");
  });
});

// ---------------------------------------------------------------------------

describe("佇列所有權（與 ListSession 共用同一條 CommandQueue）", () => {
  test("in-flight 不是 brd- 開頭時**不得**呼叫 queue.onSettle", () => {
    const { s, termBuf, queue } = makeSession();
    let calls = 0;
    queue.onSettle = () => {
      calls++;
      return null;
    };
    queue.inFlightKind = "prefetch-down"; // ListSession 的命令
    termBuf.feed(brdScreenRows());
    expect(calls).toBe(0);
    queue.inFlightKind = BRD_CMD_PREFIX + "fetch-down";
    termBuf.feed(brdScreenRows());
    expect(calls).toBe(1);
    expect(s).toBeTruthy();
  });

  test("收攤只清自己的命令（flushKind），不得整條 flush 掉別人的", () => {
    const { s, termBuf, queue } = makeSession();
    const flushed = [];
    queue.flushKind = (p) => flushed.push(p);
    queue.flush = () => flushed.push("ALL");
    termBuf.feed(brdScreenRows());
    const menu = new Array(24).fill("");
    menu[0] = "【主功能表】 批踢踢實業坊";
    termBuf.feed(menu, { curY: 5 });
    expect(flushed).toEqual([BRD_CMD_PREFIX]);
    expect(s.state).toBe("idle");
  });
});

// ---------------------------------------------------------------------------
// 非導覽操作完成後自動回平滑捲動（好讀行為）
// ---------------------------------------------------------------------------
// 與 list_session 同一套設計；差別是回復＝**重新 seed**（_enterNative 已把緩衝
// 整份丟掉），而且**不可以走「回 idle 等下一個 settle」**——畫面靜止時不會再有
// settle，那會卡死。

describe("reducer：functionMode × resume-probe（看板列表）", () => {
  const probe = (extra = {}) => ({
    type: "resume-probe",
    ctx: "brdlist",
    holdReason: "passthrough",
    inFlightKind: null,
    consumed: false,
    sameVariant: false,
    engageEligible: true,
    withinResumeGrace: false,
    ...extra,
  });

  test("條件全中 → 直接回 active 並重新 seed（不得先回 idle）", () => {
    expect(transitionBoardListSession("functionMode", probe())).toEqual({
      next: "active",
      actions: ["seed", "start-fill"],
    });
  });

  test.each([
    ["external hold（AID／長推文停泊）", { holdReason: "external" }],
    ["沒有停泊", { holdReason: null }],
    ["命令還在線上", { inFlightKind: BRD_CMD_PREFIX + "native-key" }],
    ["畫面不是可接管的看板列表", { ctx: "brdlist-other" }],
    ["回到選單", { ctx: "menu" }],
    ["pref 關／非 24 列", { engageEligible: false }],
  ])("%s → stay 鏡像", (_label, extra) => {
    expect(transitionBoardListSession("functionMode", probe(extra))).toEqual({
      next: "functionMode",
      actions: [],
    });
  });
});

describe("reducer：回復後的寬限窗（不變量 N4，看板列表）", () => {
  const settle = (extra = {}) => ({
    type: "settle",
    ctx: "other",
    inFlightKind: null,
    consumed: false,
    sameVariant: true,
    engageEligible: true,
    holdReason: null,
    withinResumeGrace: false,
    ...extra,
  });
  test("grace 內的殘餘幀 → stay（不得 banner／不得切原生）", () => {
    expect(
      transitionBoardListSession("active", settle({ withinResumeGrace: true }))
    ).toEqual({ next: "active", actions: [] });
  });
  test("grace 外 → 照舊自癒降級", () => {
    expect(transitionBoardListSession("active", settle())).toEqual({
      next: "functionMode",
      actions: ["enter-native"],
    });
  });
});

describe("靜置探針（看板列表 session）", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function parked() {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    expect(h.s.state).toBe("active");
    // PttChrome 自己的一步序列（_beginPassthroughBytes）→ 切原生鏡像
    h.s._beginPassthroughBytes("/");
    h.enqueued[h.enqueued.length - 1].onDone &&
      h.enqueued[h.enqueued.length - 1].onDone();
    expect(h.s.state).toBe("functionMode");
    expect(h.s._holdReason).toBe("passthrough");
    return h;
  }

  test("原生操作完成、畫面靜下來 → 自動重新 engage（seed）", () => {
    const h = parked();
    h.termBuf._rowTexts = brdScreenRows();
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    vi.advanceTimersByTime(400);
    expect(h.s.state).toBe("active");
    expect(h.s._renderMode).toBe("buffer");
    expect(h.hints.some((m) => m.includes("平滑捲動"))).toBe(true);
  });

  // A Back's handoff shows the stack's page over this list (a stalled one
  // keeps the layer PTT did not follow on top, with its message): the list
  // resumes out of sight, so no generic notice replaces the stack's.
  test("回復時有 Back 的頁面疊在列表上 → 不給通用提示", () => {
    const h = parked();
    h.core.navigationStack = { handingOff: true };
    h.termBuf._rowTexts = brdScreenRows();
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    h.hints.length = 0;
    vi.advanceTimersByTime(400);
    expect(h.s.state).toBe("active");
    expect(h.hints).toEqual([]);
  });

  test("使用者還在打字（又送了 byte）→ 重新計時，不搶畫面", () => {
    const h = parked();
    h.termBuf._rowTexts = brdScreenRows();
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    vi.advanceTimersByTime(200);
    h.s.noteNativeInput();
    vi.advanceTimersByTime(200);
    expect(h.s.state).toBe("functionMode");
    vi.advanceTimersByTime(100);
    expect(h.s.state).toBe("active");
  });

  test("牆鐘往回跳（NTP 校時）不得拉長靜置等待：照單調時鐘滿 250ms 就回", () => {
    const h = parked();
    h.termBuf._rowTexts = brdScreenRows();
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    h.s.noteNativeInput();
    vi.setSystemTime(Date.now() - 7000); // Date 倒退，performance.now() 照走
    vi.advanceTimersByTime(400);
    expect(h.s.state).toBe("active");
  });

  test("an answer not settled yet → not resumed; once settled and quiet → resumed", () => {
    const h = parked();
    h.termBuf._rowTexts = brdScreenRows();
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    let pending = true;
    h.termBuf.hasPendingServerFrame = () => pending;
    vi.advanceTimersByTime(1000);
    expect(h.s.state).toBe("functionMode");
    pending = false;
    vi.advanceTimersByTime(300);
    expect(h.s.state).toBe("active");
  });

  test("external hold（beginExternalNavigation）→ 永不自動解除（不變量 N1）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    h.s.beginExternalNavigation();
    expect(h.s._holdReason).toBe("external");
    expect(h.s._resumeProbe).toBe(null);
    vi.advanceTimersByTime(5000);
    expect(h.s.state).toBe("functionMode");
  });

});

describe("PttChrome 自己的 passthrough 序列的命令形狀", () => {
  test("代送的鍵尾附 \\f（PTT 忽略該鍵時是零 byte 零 settle，否則要空等到 PTT 沉默的上限）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5; // 已同步 ⇒ 免 sync 腿
    h.enqueued.length = 0;
    h.s._beginPassthroughBytes("/");
    const cmd = h.enqueued[0];
    expect(cmd.kind).toBe(BRD_CMD_PREFIX + "native-key");
    expect(cmd.keys).toBe("/");
    expect(cmd.fullRepaint).toBe(true);
  });

  test("Ctrl-C/A/V 放行給 app 層，Ctrl-X 拒絕（#192）", () => {
    // 與 list_keys.test.js 同一條回歸（2026-09-19 Ctrl+X）。兩個 session 共用
    // term_keyboard.isBrowserClipboardEvent，'x' 不在裡面：終端機沒有剪下對象，
    // 舊碼放行的後果是裸送 ^X、跳過 cursor-sync 腿。
    for (const k of ["c", "a", "v"]) {
      const h = makeSession();
      h.termBuf.feed(brdScreenRows());
      seedBuffer(h.termBuf, 1, 20);
      h.enqueued.length = 0;
      const e = keyEvent(k, { ctrlKey: true });
      h.s.onKeyDown(e);
      expect(e.defaultPrevented).toBe(false);
      expect(h.enqueued).toEqual([]);
    }

    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = null;
    h.enqueued.length = 0;
    const e = keyEvent("x", { ctrlKey: true });
    h.s.onKeyDown(e);
    expect(e.defaultPrevented).toBe(true);
    expect(h.enqueued).toEqual([]);
    expect(h.s._renderMode).toBe("buffer");
  });
});

// A background read of more boards still on the wire moves PTT's cursor
// after `_serverNum` was taught: a key that acts on the cursor row moves PTT's
// cursor back to the selection first, or Enter opens another board.
describe("cursor-row keys behind a background read in flight", () => {
  function busy() {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5;
    h.queue.idle = false;
    h.queue.inFlightKind = BRD_CMD_PREFIX + "fetch-down";
    h.enqueued.length = 0;
    return h;
  }

  test("a list operation's passthrough moves PTT's cursor back first", () => {
    const h = busy();
    h.s._beginPassthroughBytes("/");
    expect(h.enqueued.map((c) => c.keys)).toEqual(["5\r"]);
    expect(h.enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
  });

  test("Enter moves PTT's cursor back before opening the board", () => {
    const h = busy();
    h.s.onKeyDown(keyEvent("Enter"));
    expect(h.s.state).toBe("opening");
    expect(h.enqueued.map((c) => c.keys)).toEqual(["5\r"]);
  });

  test("an in-place key (v) moves PTT's cursor back first", () => {
    const h = busy();
    h.s.onKeyDown(keyEvent("v"));
    expect(h.enqueued.map((c) => c.keys)).toEqual(["5\r"]);
  });

  test("Back moves PTT's cursor back first", () => {
    const h = busy();
    h.s._beginLeave();
    expect(h.enqueued.map((c) => c.keys)).toEqual(["5\r"]);
  });
});

describe("A 類鍵的凍結交易（看板列表：t / v / V）", () => {
  test("按 v → frozen（不是 native）、緩衝保住、命令是 brd-native-inplace", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5; // 已同步 ⇒ 直送鍵
    h.enqueued.length = 0;
    const e = keyEvent("v");
    h.s.onKeyDown(e);
    expect(e.defaultPrevented).toBe(true);
    expect(h.s._renderMode).toBe("frozen");
    expect(h.s._holdReason).toBe(null); // 不是原生小旅行
    expect(h.termBuf.brdListLineNums.length).toBe(20); // 緩衝沒被丟掉
    const cmd = h.enqueued[0];
    expect(cmd.kind).toBe(BRD_CMD_PREFIX + "native-inplace");
    expect(cmd.keys).toBe("v");
    expect(cmd.fullRepaint).toBe(true);
  });

  test("落地採用真落點、回 buffer，錨不動（不變量 N6）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5;
    h.s._topNum = 3;
    h.enqueued.length = 0;
    h.s.onKeyDown(keyEvent("t"));
    const cmd = h.enqueued[0];
    const landed = {
      brd: { parked: true, cursorNum: 6, variant: h.s._variant, topNum: 1 },
      rows: 24,
      curX: 0,
      curY: 4,
      rowTexts: brdScreenRows()
    };
    expect(cmd.expect(null, landed)).toBe(true);
    cmd.onDone();
    expect(h.s.state).toBe("active");
    expect(h.s._renderMode).toBe("buffer");
    expect(h.s._selectedNum).toBe(6);
    expect(h.s._topNum).toBe(3); // 錨不動
  });

  test("逾時 → 停在原頁＋錯誤提示（不變量 N8，#158）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5;
    h.enqueued.length = 0;
    h.s.onKeyDown(keyEvent("V"));
    h.hints.length = 0;
    h.enqueued[0].onFail("timeout");
    expect(h.s._renderMode).toBe("frozen");
    expect(h.s.failed()).toBe(true);
    expect(h.hints.some((m) => m.includes("逾時"))).toBe(true);
  });
});

// A sequence of PttChrome's own keys over a frozen list (the refresh's `/`
// then Enter) lights the loading pill; landing back on the list ends it.
describe("the loading pill of a frozen key sequence", () => {
  test("goes out once the sequence lands on the list and the list is read afresh", () => {
    const h = makeSession();
    const loading = [];
    h.view.setListLoading = (on) => loading.push(on);
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5;
    h.enqueued.length = 0;
    h.s._beginLandingTransaction([{ keys: "/" }, { keys: "\r" }]);
    expect(loading).toEqual([true]);
    const facts = h.s._collectFacts(null);
    expect(facts.ctx).toBe("brdlist");
    for (let i = 0; i < 2; ++i) {
      const cmd = h.enqueued[i];
      expect(cmd.expect(null, facts)).toBe(true);
      cmd.onDone();
    }
    expect(h.s.state).toBe("active");
    expect(h.s._renderMode).toBe("buffer");
    expect(loading[loading.length - 1]).toBe(false);
  });
});

// 右鍵／長按「<板名> 設為已讀」（js/board_mark_read.js）。board.c 的 `v` 只作用在**真游標**
// 那一列 ⇒ 送 `v` 前一定要先把真游標搬過去；路徑與鍵盤按 `v` 是同一條凍結交易。
describe("右鍵「設為已讀」：markBoardReadTargetAtRow／markBoardRead", () => {
  const bodyRow = (idx) => 3 + idx;
  const engaged = () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    return h;
  };

  test("目標＝那一列的編號與板名；header／超出序列 → null", () => {
    const h = engaged();
    expect(h.s.markBoardReadTargetAtRow(bodyRow(4))).toEqual({ num: 5, name: "B5" });
    expect(h.s.markBoardReadTargetAtRow(2)).toBe(null);
    expect(h.s.markBoardReadTargetAtRow(bodyRow(20))).toBe(null);
  });

  test("分隔線／禁入列 → null（server 不會動，選單項不出現）", () => {
    const h = engaged();
    h.termBuf.brdListLines[1] = rowChars(lineRow(2));
    h.termBuf.brdListLines[2] = rowChars(blockedRow(3, "SYSOP"));
    expect(h.s.markBoardReadTargetAtRow(bodyRow(1))).toBe(null);
    expect(h.s.markBoardReadTargetAtRow(bodyRow(2))).toBe(null);
  });

  test("非 buffer（原生鏡像／凍結中）→ null", () => {
    const h = engaged();
    h.s._renderMode = "native";
    expect(h.s.markBoardReadTargetAtRow(bodyRow(4))).toBe(null);
    h.s._renderMode = "frozen";
    expect(h.s.markBoardReadTargetAtRow(bodyRow(4))).toBe(null);
  });

  test("真游標不在那一列 → 先跳號同步，落地後才送 v；全程凍結交易", () => {
    const h = engaged();
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    const done = vi.fn();
    expect(h.s.markBoardRead(5, { onDone: done })).toBe(true);
    expect(h.s._selectedNum).toBe(5);
    expect(h.s._renderMode).toBe("frozen");
    expect(h.enqueued).toHaveLength(1);
    expect(h.enqueued[0].keys).toBe("5\r");
    expect(h.enqueued[0].kind).toBe(BRD_CMD_PREFIX + "inplace-sync-jump");
    h.enqueued[0].onDone();
    const v = h.enqueued[1];
    expect(v.keys).toBe("v");
    expect(v.kind).toBe(BRD_CMD_PREFIX + "native-inplace");
    const landed = {
      brd: { parked: true, cursorNum: 5, variant: h.s._variant, topNum: 1 },
      rows: 24,
      curX: 0,
      curY: 7,
      rowTexts: brdScreenRows(),
    };
    expect(v.expect(null, landed)).toBe(true);
    v.onDone();
    expect(h.s._renderMode).toBe("buffer");
    expect(done).toHaveBeenCalledTimes(1);
  });

  test("跳號同步失敗 → 不送 v，停在原頁", () => {
    const h = engaged();
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    h.s.markBoardRead(5);
    h.enqueued[0].onFail("timeout");
    expect(h.enqueued.filter((c) => c.keys === "v")).toEqual([]);
    expect(h.s.failed()).toBe(true);
    expect(h.s._renderMode).toBe("frozen");
  });

  test("交易在飛 → 提示、不排新指令；原生鏡像 → 回 false", () => {
    const h = engaged();
    h.s.state = "functionMode";
    h.s._renderMode = "frozen";
    h.enqueued.length = 0;
    expect(h.s.markBoardRead(5)).toBe(true);
    expect(h.enqueued).toEqual([]);
    expect(h.hints.join()).toContain("處理中");
    h.s._renderMode = "native";
    expect(h.s.markBoardRead(5)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 進板 → 退板：視野不得被 server 那一頁重新釘住
//
// 使用者回報（與文章列表好讀同一個症狀）：
// 用滑鼠把某個看板捲到視口最下面，進去再退出，它會跳回畫面中間。
// 根因：舊行為在進板時 `_reset()` 把緩衝整份丟掉，退板再 `seed` —— 錨變成
// server 落地頁的頂列，而 `head = (num / p_lines) * p_lines` 是 20 列分頁
// （board.c:1710-1716）⇒ 位置一律被吸附回分頁邊界。
// ---------------------------------------------------------------------------
describe("進板 → 退板：緩衝與捲動錨跨畫面保留", () => {
  // 文章列表那一幀（boardListContextKind 的指紋：row0 有《》、footer 有「文章選讀」）。
  const articleListRows = () => {
    const rows = new Array(24).fill("");
    rows[0] = " 【板主:none】看板《C_Chat》";
    rows[23] = "  文章選讀  (y)回應(X)推文";
    return rows;
  };

  // 進板前：緩衝 1..60、使用者把視口捲到頂＝21（序列位置 20）、游標 40。
  const engaged = () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 60);
    h.s.state = "active";
    h.s._variant = "fav";
    h.s._renderMode = "buffer";
    h.s._topNum = 21;
    h.s._scrollFrac = 9;
    h.s._selectedNum = 40;
    h.s._serverNum = 40;
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    return h;
  };

  test("進板（非交易路徑）→ suspended，緩衝／錨／變體原封不動", () => {
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });

    expect(s.state).toBe("suspended");
    expect(s._renderMode).toBe("native"); // 畫面所有權已交還
    expect(termBuf.brdListLineNums.length).toBe(60); // 緩衝沒被丟掉
    expect(s._topNum).toBe(21);
    expect(s._scrollFrac).toBe(9);
    expect(s._variant).toBe("fav");
    expect(s._serverNum).toBeNull(); // 板內游標會亂跑 ⇒ 不確定
  });

  test("退板回到同一份清單 → 錨不動，只採用 server 游標", () => {
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });
    // server 退板重繪：`num` 是 static（board.c:1646）⇒ 停在剛讀的 40，
    // head 對齊到 [21, 40] 那一頁 —— 舊行為就是被這一頁的頂列釘住。
    termBuf.feed(brdScreenRows({ startNum: 21, count: 20 }), { curY: 3 + 19 });

    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect(termBuf.brdListLineNums.length).toBe(60); // 緩衝沒被丟掉重建
    expect(s._topNum).toBe(21); // 沒被 server 落地頁改掉
    expect(s._scrollFrac).toBe(9);
    expect(s._selectedNum).toBe(40); // 游標採用落點
    expect(s._serverNum).toBe(40);
  });

  test("落到別份清單（同變體、同編號、板名不同）→ 整份重建，不得混進舊緩衝", () => {
    // 分類看板的目錄列 Enter 會遞迴進另一份 choose_board：footer 變體一樣、
    // 編號一樣是 1-based 絕對位置 ⇒ 只比編號就會別名。
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });
    const other = brdScreenRows({
      bodyRows: Array.from({ length: 20 }, (_, i) => brdRow(21 + i, "OTHER" + i)),
    });
    termBuf.feed(other, { curY: 3 + 19 });

    expect(s.state).toBe("active");
    // 舊緩衝整份丟掉（_resetBuffer）——不得把別份清單 merge 進來。
    expect(termBuf.brdListLineNums.length).toBe(0);
    expect(s._topNum).toBe(21); // seed 採用落地頁頂列（本來就該重新錨定）
    expect(s._selectedNum).toBe(40);
  });

  test("從板內一路回到主功能表 → 收攤，緩衝丟掉", () => {
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });
    const menu = new Array(24).fill("");
    menu[0] = "【主功能表】 批踢踢實業坊";
    termBuf.feed(menu, { curY: 3 });

    expect(s.state).toBe("idle");
    expect(termBuf.brdListLineNums.length).toBe(0);
    expect(s._topNum).toBeNull();
  });

  // 落點守門是**排除法**：只有「另一個編號空間」才收攤。進板畫面（notes 頁／
  // 請按任意鍵繼續）是 ctx 'other'，它是進板的**必經中間幀**（bbs.c:4646-4655），
  // 不是離開看板列表。
  test("開板交易：落在另一份清單／選單才 reset，其餘（含進板畫面）一律 suspend", () => {
    for (const [ctx, expected] of [
      ["article-list", "suspended"],
      ["other", "suspended"], // 進板畫面（請按任意鍵繼續）
      [null, "suspended"], // facts 缺 ⇒ 未知，交給退板的 landedSameList 指紋
      ["brdlist", "idle"], // 目錄／群組看板遞迴進另一份 choose_board
      ["brdlist-other", "idle"],
      ["menu", "idle"],
    ]) {
      const { s, enqueued } = engaged();
      s._beginOpen();
      const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
      expect(cmd).toBeTruthy();
      cmd.expect(null, ctx == null ? null : { ctx });
      cmd.onDone();
      expect(s.state).toBe(expected);
    }
  });

  // 91c6676 之後**還是**會跳位置，因為
  // 開板落地幀不是文章列表而是進板畫面 —— `Read()` 在 `i_read()` 之前先跑
  // `more(<板>/notes)` ＋ `pressanykey()`（bbs.c:4646-4655），只在
  // `currbid != bnote_lastbid` 時出現（同一連線第二次進同一板就沒有 ⇒ 這個 bug
  // 時有時無）。舊守門只認 'article-list' ⇒ `_reset()` 把緩衝丟光。
  const noticeRows = () => {
    const rows = new Array(24).fill("");
    rows[0] = "▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄";
    rows[23] = " ▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄";
    return rows;
  };

  test("開板落在進板畫面 → 按任意鍵 → 文章列表 → 退板：視野全程不動", () => {
    const { s, termBuf, enqueued } = engaged();
    s._beginOpen();
    const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();

    expect(s.state).toBe("suspended");
    expect(termBuf.brdListLineNums.length).toBe(60); // 緩衝沒被丟掉
    expect(s._variant).toBe("fav");

    termBuf.feed(noticeRows(), { curY: 23 }); // 進板畫面自己的那一幀
    expect(s.state).toBe("suspended");
    termBuf.feed(articleListRows(), { curY: 3 }); // 使用者按空白鍵之後
    expect(s.state).toBe("suspended");
    expect(termBuf.brdListLineNums.length).toBe(60);

    // 退板：server 重繪落在含 40 的那一頁（head 對齊 20 列分頁）。
    termBuf.feed(brdScreenRows({ startNum: 21, count: 20 }), { curY: 3 + 19 });

    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect(termBuf.brdListLineNums.length).toBe(60);
    expect(s._topNum).toBe(21); // 使用者自己捲出來的錨
    expect(s._scrollFrac).toBe(9);
    expect(s._selectedNum).toBe(40); // 游標採用落點
  });

  // gate 2（landedSameList）是放寬 gate 1 之後唯一的內容守門 ⇒ 指紋不能只看游標
  // 那一列：群組看板遞迴進另一份 choose_board 時，第 1 列剛好同名就會誤接。
  test("退板落地頁：游標列同名但別列不同名 ⇒ 換了一份清單，整份重建", () => {
    const { s, termBuf, enqueued } = engaged();
    s._beginOpen();
    const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();

    // 落地頁 25..44：游標那一列（40）板名對得上，但第一列（25）對不上。
    const body = Array.from({ length: 20 }, (_, i) =>
      brdRow(25 + i, i === 0 ? "OTHER25" : "B" + (25 + i))
    );
    termBuf.feed(brdScreenRows({ bodyRows: body }), { curY: 3 + 15 });

    expect(s.state).toBe("active");
    expect(termBuf.brdListLineNums.length).toBe(0); // 舊緩衝不得混進別份清單
    expect(s._topNum).toBe(25); // seed：重新錨到落地頁頂列
  });

  test("退板落地頁整頁都對得上 ⇒ resume-in-place（錨不動）", () => {
    const { s, termBuf, enqueued } = engaged();
    s._beginOpen();
    const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();

    termBuf.feed(brdScreenRows({ startNum: 25, count: 20 }), { curY: 3 + 15 });

    expect(s.state).toBe("active");
    expect(termBuf.brdListLineNums.length).toBe(60);
    expect(s._topNum).toBe(21);
    expect(s._selectedNum).toBe(40);
  });

  // Shown again from its live layer (#122), the list is the page the reader
  // left: only a confirmed mismatch rebuilds it.
  const backFromLayer = (h, rowTexts, curY) => {
    h.core.navigationStack = { showsLayerOf: () => true };
    h.core.articleGestures = { captureBoardListLayer() {}, pagePresented() {} };
    h.s._beginOpen();
    const cmd = h.enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();
    h.termBuf.feed(rowTexts, { curY });
  };

  test("shown from its layer, a landing page with nothing to check keeps the list", () => {
    const h = engaged();
    backFromLayer(h, brdScreenRows({ startNum: 61, count: 20 }), 3 + 15);
    expect(h.s.state).toBe("active");
    expect(h.termBuf.brdListLineNums.length).toBe(60);
    expect(h.s._topNum).toBe(21);
  });

  test("shown from its layer, other rows of the landing page that list other boards rebuild the list", () => {
    const h = engaged();
    // PTT's cursor row (61) is not in the buffer; rows 45..60 are, under other names.
    const body = Array.from({ length: 20 }, (_, i) => brdRow(45 + i, (i < 16 ? "OTHER" : "B") + (45 + i)));
    backFromLayer(h, brdScreenRows({ bodyRows: body }), 3 + 16);
    expect(h.s.state).toBe("active");
    expect(h.termBuf.brdListLineNums.length).toBe(0);
    expect(h.s._topNum).toBe(45);
  });
});

describe("suspended：外部序列化導覽不得動我們的緩衝", () => {
  test("板內的 AID 導覽呼叫 beginExternalNavigation → 早退（同 idle）", () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 60);
    h.s.state = "suspended";
    h.s._variant = "fav";
    h.s._topNum = 21;

    h.s.beginExternalNavigation();

    expect(h.s.state).toBe("suspended");
    expect(h.termBuf.brdListLineNums.length).toBe(60);
    expect(h.s._topNum).toBe(21);
  });
});

// ---------------------------------------------------------------------------

// Ctrl and Alt-remapped keys (Alt = PTT's Ctrl) are refused since #192; the
// refusal, including Alt+B not paging up locally, is covered in
// board_list_keys.test.js. Non-letter Alt combos stay the browser's.
describe("非字母的 Alt 組合整個放行給瀏覽器", () => {
  test("Alt+5／Alt+← 不 preventDefault、不轉態、不佇列", () => {
    for (const [key, code] of [
      ["5", "Digit5"],
      ["ArrowLeft", "ArrowLeft"],
    ]) {
      const ctx = makeSession();
      ctx.termBuf.feed(brdScreenRows());
      seedBuffer(ctx.termBuf, 1, 20);
      ctx.s._selectedNum = 7;
      ctx.s._serverNum = 1;
      const e = keyEvent(key, { altKey: true, code });
      ctx.s.onKeyDown(e);
      expect(e.defaultPrevented).toBe(false);
      expect(ctx.s.state).toBe("active");
      expect(ctx.enqueued).toEqual([]);
    }
  });
});

// 手機卡片：一屏只放 8 筆，原生落點頁（20 列）塞不下 ⇒ 游標若在頁底會落在視口外。
describe("手機卡片：採用原生落點時游標必須在視口內（看板列表）", () => {
  const CHH = 20;
  // 視口：桌機＝body 20 列；卡片＝header／footer 收起、整個 24 列（listViewportGeometry）。
  const vp = (cards) => (cards ? 24 : 20) * CHH;
  const setup = (cards) => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 40);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    h.view.listCards = cards;
    h.screen = {
      top: 0,
      hasListViewport: () => true,
      getListScrollTop() { return this.top; },
      getListViewportPx: () => vp(cards),
      setListScrollTop(px) { this.top = px; },
      scrollListTo(px) { this.top = px; },
    };
    h.view.componentScreen = h.screen;
    return h;
  };
  // 落點頁 21..40（row 3..22）、游標停在 40（頁底）。
  const landing = (cursorNum) => {
    const nums = new Array(24).fill(null);
    for (let r = 3; r <= 22; ++r) nums[r] = 21 + (r - 3);
    return { brd: { variant: "fav", nums, cursorNum, topNum: 21 } };
  };

  test("redraw preserves the exposed reserve until explicit navigation", () => {
    const { s, screen } = setup(true);
    screen.top = -89;
    const write = vi.spyOn(screen, "setListScrollTop");
    for (let i = 0; i < 2; i++) {
      s.captureScrollAnchor();
      s.applyScrollAfterRender();
      expect(screen.top).toBe(-89);
      expect(s._topNum).toBe(1);
    }
    expect(write).not.toHaveBeenCalled();
    s._variant = "fav";
    expect(s.readingPosition().scrollFrac).toBe(0);
    const attached = screen.hasListViewport;
    screen.hasListViewport = () => false;
    expect(s.readingPosition().scrollFrac).toBe(0);
    screen.hasListViewport = attached;
    s._moveSelection("pgup", { repeat: true });
    s.applyScrollAfterRender();
    expect(screen.top).toBe(0);
  });

  test("游標在頁底 ⇒ 頁底貼齊視口底", () => {
    const { s, screen } = setup(true);
    s._adoptLanding(landing(40));
    s.applyScrollAfterRender();
    // 落點規則要頁底 40 貼齊視口底（頂端位置 40 − 一屏筆數），且不超過 總高 − 視口。
    const card = CHH * LIST_CARD_ROWS;
    const page = Math.floor(24 / LIST_CARD_ROWS);
    const top = Math.min((40 - page) * card, 40 * card - vp(true));
    expect(s._isPosVisible(s._cursorPos())).toBe(true);
    expect(screen.top).toBe(top);
    expect(s._topNum).toBe(1 + Math.floor(top / card));
  });

  test("桌機（無卡片）：錨＝原生頁頂端，行為不變", () => {
    const { s, screen } = setup(false);
    s._adoptLanding(landing(40));
    s.applyScrollAfterRender();
    expect(s._topNum).toBe(21);
    expect(screen.top).toBe(20 * CHH);
  });
});

// 同 list_session.test.js「甩動中補頁」：甩動中寫進捲動容器的 scrollTop 會被 compositor
// 蓋回去。往上補頁的位移
// 必須交給頂端保留區吸收，不靠寫入。
describe("甩動中補頁（看板列表，scrollTop 寫入被 compositor 蓋掉）", () => {
  const CHH = 20;
  test("補頁落地：錨仍是原本看著的那一列、不寫 scrollTop", () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 101, 40);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    h.s._topNum = 101;
    const screen = {
      dom: 0,
      reserve: 0,
      flinging: false,
      setCalls: 0,
      hasListViewport: () => true,
      getListScrollTop() { return this.dom - this.reserve; },
      getListViewportPx: () => 20 * CHH,
      setListScrollTop(px) {
        this.setCalls++;
        if (!this.flinging) this.dom = px + this.reserve;
      },
      scrollListTo(px) { this.setListScrollTop(px); },
      absorbListShift(d) {
        if (this.reserve - d < 0) return false;
        this.reserve -= d;
        return true;
      },
      setListReserveTarget(px) {
        if (this.flinging || px === this.reserve) return;
        this.dom += px - this.reserve;
        this.reserve = px;
      },
    };
    h.view.componentScreen = screen;
    h.s.applyScrollAfterRender();
    screen.dom = screen.reserve + 5 * CHH; // 看著 106
    screen.flinging = true;
    h.s.captureScrollAnchor();
    expect(h.s._topNum).toBe(106);
    seedBuffer(h.termBuf, 81, 60); // 上方補進 81..100
    h.s.applyScrollAfterRender();
    expect(screen.setCalls).toBe(0);
    h.s.captureScrollAnchor();
    expect(h.s._topNum).toBe(106);
  });
});

// 我的最愛從第 1 項進來，頂端保留區（4 頁空白）
// 卻一直留著 ⇒ 滾輪往上捲出一大塊空白（PgUp 走 server，不經保留區所以沒事）。
// 到頂時保留區目標必須是 0，而且上緣在「沒有重繪」的路徑上確認時也要立刻告知。
describe("頂端保留區：到頂一定是 0（看板列表）", () => {
  const CHH = 20;
  const setup = (startNum) => {
    const h = makeSession();
    seedBuffer(h.termBuf, startNum, 40);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    const targets = [];
    h.view.componentScreen = {
      top: 0,
      hasListViewport: () => true,
      getListScrollTop() { return this.top; },
      getListViewportPx: () => 20 * CHH,
      setListScrollTop(px) { this.top = px; },
      scrollListTo(px) { this.top = px; },
      absorbListShift: () => false,
      setListReserveTarget: (px) => targets.push(px),
    };
    return { ...h, targets };
  };

  test("緩衝含第 1 項的第一幀就不留保留區（不必等探邊）", () => {
    const { s, targets } = setup(1);
    s._topNum = 1;
    s.applyScrollAfterRender();
    expect(targets.at(-1)).toBe(0);
  });

  test("緩衝不含第 1 項 ⇒ 照常留保留區", () => {
    const { s, targets } = setup(21);
    s._topNum = 21;
    s.applyScrollAfterRender();
    expect(targets.at(-1)).toBeGreaterThan(0);
  });

  // 靜止時保留區回補成 4 頁（3072px），當時緩衝從
  // 第 49 項起、上方其實只剩 48 列。之後滾輪連續往上捲，補頁兩次各吸收 24 列就到第
  // 1 項 ⇒ 目標變 0，但收掉保留區要寫 scrollTop、捲動中一路延後 ⇒ 剩下 2304px 空白
  // 被捲進視野。保留區不能比「緩衝第一項之前還剩的列數」大：補到第 1 項時正好吸收完。
  test("捲動中補到第 1 項：保留區已被吸收到 0（不靠捲動停下後的回補）", () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 49, 61);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    h.s._topNum = 49;
    const screen = {
      dom: 0,
      reserve: 0,
      flinging: false,
      hasListViewport: () => true,
      getListScrollTop() { return this.dom - this.reserve; },
      getListViewportPx: () => 20 * CHH,
      setListScrollTop(px) { if (!this.flinging) this.dom = px + this.reserve; },
      scrollListTo(px) { this.setListScrollTop(px); },
      absorbListShift(d) {
        if (this.reserve - d < 0) return false;
        this.reserve -= d;
        return true;
      },
      setListReserveTarget(px) {
        if (this.flinging || px === this.reserve) return;
        this.dom += px - this.reserve;
        this.reserve = px;
      },
    };
    h.view.componentScreen = screen;
    h.s.applyScrollAfterRender(); // 靜止：保留區回補
    expect(screen.reserve).toBeGreaterThan(0);
    expect(screen.reserve).toBeLessThanOrEqual(48 * CHH);
    screen.flinging = true;
    for (const start of [25, 1]) {
      h.s.captureScrollAnchor();
      seedBuffer(h.termBuf, start, 110 - start);
      h.s.applyScrollAfterRender();
    }
    expect(screen.reserve).toBe(0);
  });

  test("往上抓頁沒有回應：當場收掉保留區（這條路徑不重繪），但不是到頂", () => {
    const { s, targets, enqueued } = setup(21);
    s._topNum = 21;
    s.applyScrollAfterRender();
    s._enqueueFetch(-1, "key");
    enqueued[0].onFail("timeout");
    expect(s._edgeUp).toBe(false);
    expect(s.topKnown()).toBe(false);
    expect(targets.at(-1)).toBe(0);
  });
});

// The class root (#229): board.c#choose_board IN_CLASSROOT draws its rows from
// row 7, ten cells to the right, and no row shows an ASCII board name.
describe("分類看板根（#229）", () => {
  const ROOT_FOOT =
    " 分類看板  (m)加入最愛 (v)已讀/未讀 (t)標記 (y)只列最愛     (←)回上層 (h)說明";
  const rootRow = (num, title) => pad7(num) + "   " + title + "     報告站長 PTT咬我";
  const TITLES = ["市民廣場", "臺灣大學", "政治大學"];
  function rootScreen({ titles = TITLES, cursor = 1 } = {}) {
    const rowTexts = new Array(24).fill("");
    rowTexts[0] = "【分類看板】                     批踢踢實業坊";
    titles.forEach((t, i) => {
      const row = rootRow(i + 1, t);
      rowTexts[7 + i] = " ".repeat(10) + (i + 1 === cursor ? ">" + row.slice(1) : row);
    });
    rowTexts[23] = ROOT_FOOT;
    return rowTexts;
  }
  // The buffer holds the rows in the standard shape (term_view.accumulateBoardListLines).
  function seedRoot(termBuf, titles = TITLES) {
    termBuf.brdListLines = titles.map((t, i) => rowChars(rootRow(i + 1, t)));
    termBuf.brdListLineNums = titles.map((_, i) => i + 1);
  }
  const feedRoot = (h, opts = {}) =>
    h.termBuf.feed(rootScreen(opts), { curX: 10, curY: 6 + (opts.cursor || 1), changedRows: new Set([7]) });

  test("engages the class root as a board list", () => {
    const h = makeSession();
    feedRoot(h);
    expect(h.s.state).toBe("active");
    expect(h.s._variant).toBe("classroot");
    expect(h.termBuf.listRenderMode).toBe("buffer");
    expect(h.termBuf.listRenderOwner).toBe("board-list");
  });

  test("opening a row stacks the class root under the row's name, not a word of its description", () => {
    const h = makeSession();
    feedRoot(h);
    seedRoot(h.termBuf);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.s._selectedNum = 2;
    h.s._serverNum = 2;
    const captured = [];
    h.core.articleGestures = {
      captureBoardListLayer: (name, namesBoard) => captured.push([name, namesBoard]),
      pagePresented() {}
    };
    h.s._beginOpen();
    // The row names no board: whichever board it opens stacks over it.
    expect(captured).toEqual([["臺灣大學 報告站長 PTT咬我", false]]);
  });

  // A long class list can reach the screen over several settles: the first one
  // after Enter may not show a board list yet (ctx 'other'), so the open is
  // taken for a board's and the session suspends. The class's list that
  // settles next is still a list opened from the class root, and the entry
  // stacks over it instead of sliding back.
  test("a class list that settles after a frame of something else is presented as another list", () => {
    const h = makeSession();
    feedRoot(h);
    seedRoot(h.termBuf);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.s._selectedNum = 2;
    h.s._serverNum = 2;
    const presented = [];
    h.core.articleGestures = {
      captureBoardListLayer() {},
      dropPendingLayer() {},
      pagePresented: (kind, opts) => presented.push(opts && opts.another)
    };
    h.s._beginOpen();
    const cmd = h.enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();
    expect(h.s.state).toBe("suspended");
    h.termBuf.feed(brdScreenRows({ count: 20 }), { curY: 3 });
    expect(h.s.state).toBe("active");
    expect(presented).toEqual([true]);
  });

  test("its rows offer no mark-read: they name no board", () => {
    const h = makeSession();
    feedRoot(h);
    seedRoot(h.termBuf);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    expect(h.s.markBoardReadTargetAtRow(3)).toBe(null);
  });

  test("back on the class root, its rows name the same entries as the buffer", () => {
    const h = makeSession();
    feedRoot(h);
    seedRoot(h.termBuf);
    const facts = h.s._collectFacts({ curX: 10, curY: 8 });
    h.termBuf._rowTexts = rootScreen({ cursor: 2 });
    expect(h.s._landedSameList(h.s._collectFacts({ curX: 10, curY: 8 }))).toBe(true);
    h.termBuf._rowTexts = rootScreen({ cursor: 2, titles: ["市民廣場", "OTHER", "政治大學"] });
    expect(h.s._landedSameList(h.s._collectFacts({ curX: 10, curY: 8 }))).toBe(false);
    expect(facts.brd.variant).toBe("classroot");
  });
});

// A Back while the board's page loads (#450, open_owner.js): the open stops
// sending its own keys, says nothing over the list the Back revealed, and
// tells the stack where PTT ended.
describe("an open the reader left while the board's page loaded", () => {
  const opening = ({ serverNum = 40 } = {}) => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 60);
    Object.assign(h.s, {
      state: "active", _variant: "fav", _renderMode: "buffer", _topNum: 21, _scrollFrac: 9,
      _selectedNum: 40, _serverNum: serverNum, _edgeUp: true, _edgeDown: true,
    });
    h.owners = [];
    h.presented = [];
    h.dropped = 0;
    h.core.articleGestures = {
      captureBoardListLayer: (name, namesBoard, owner) => h.owners.push(owner),
      dropPendingLayer: () => h.dropped++,
      pagePresented: (kind, opts) => h.presented.push([kind, !!(opts && opts.another)]),
    };
    h.s.state = "opening";
    h.s._beginOpen();
    h.owner = h.owners[0];
    h.cmd = (kind) => h.enqueued.find((c) => c.kind === BRD_CMD_PREFIX + kind);
    return h;
  };

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test("left before PTT's cursor reached the row: no Enter, and the list is PTT's page again", () => {
    const h = opening({ serverNum: 12 });
    expect(h.owner.kind).toBe(PAGE.ARTICLE_LIST);
    expect(h.owner.abandon()).toBe(true);
    expect(h.owner.result).toBe(null);
    h.cmd("open-sync-jump").onDone();
    expect(h.cmd("open-board")).toBeUndefined();
    expect(h.owner.result).toEqual({ on: "left" });
    h.owner.resumeLeft();
    expect(h.s.state).toBe("active");
    expect(h.s._renderMode).toBe("buffer");
    expect(h.s._topNum).toBe(21);
    expect(h.presented).toEqual([[PAGE.BOARD_LIST, false]]);
    vi.advanceTimersByTime(10000);
    expect(h.hints).toEqual([]);
  });

  test("left after the Enter: no timeout over the list, and the landing suspends as any", () => {
    const h = opening();
    const enter = h.cmd("open-board");
    enter.onSend();
    expect(h.owner.abandon()).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(h.hints).toEqual([]);
    expect(h.s.state).toBe("opening");
    expect(h.owner.result).toBe(null);
    enter.expect(null, { ctx: "article-list" });
    enter.onDone();
    expect(h.s.state).toBe("suspended");
  });

  test("a failure after the Back settles the open failed, with no message and the layer kept", () => {
    const h = opening();
    const enter = h.cmd("open-board");
    enter.onSend();
    h.owner.abandon();
    enter.onFail("timeout");
    expect(h.owner.result).toEqual({ on: "failed" });
    expect(h.hints).toEqual([]);
    expect(h.dropped).toBe(0);
  });

  test("a cursor move answered with another screen after the Back settles the open failed", () => {
    const h = opening({ serverNum: 12 });
    h.owner.abandon();
    h.cmd("open-sync-jump").onFail("miss", {});
    expect(h.owner.result).toEqual({ on: "failed" });
    expect(h.cmd("open-board")).toBeUndefined();
    expect(h.hints).toEqual([]);
  });

  // PTT slow to answer the cursor move: no key that leaves the list went out,
  // so PTT is still on it, and the list the Back revealed is PTT's page again.
  test("a cursor move PTT has not answered when the queue gives up still leaves PTT on the list", () => {
    const h = opening({ serverNum: 12 });
    h.owner.abandon();
    h.cmd("open-sync-jump").onFail("timeout");
    expect(h.owner.result).toEqual({ on: "left" });
    expect(h.cmd("open-board")).toBeUndefined();
    h.owner.resumeLeft();
    expect(h.s.state).toBe("active");
    expect(h.hints).toEqual([]);
  });

  // PTT took the Enter, showed the board's notes and went silent (#494).
  describe("lost past the Enter", () => {
    const ARTICLES = ["【板主:none】   看板《B40》", ...Array(22).fill(""), " 文章選讀  (y)回應(X)推文(^X)轉錄 "];
    const lost = () => {
      const h = opening();
      const enter = h.cmd("open-board");
      enter.onSend();
      enter.expect(null, { ctx: "other" });
      enter.onDone();
      expect(h.s.state).toBe("suspended");
      h.owner.lose();
      return h;
    };

    test("the list is the reader's page again, held where it was, with the message", () => {
      const h = lost();
      expect(h.dropped).toBe(1);
      expect(h.s.failed()).toBe(true);
      expect(h.s.holdsLostOpen()).toBe(true);
      expect(h.s._topNum).toBe(21);
      expect(h.hints.at(-1)).toContain("進入看板逾時");
      // The board PTT shows late changes nothing.
      h.termBuf.feed(ARTICLES);
      expect(h.s.holdsLostOpen()).toBe(true);
      expect(h.s._topNum).toBe(21);
    });

    test("a pull that finds PTT inside the board opens it from there, as an open a Back may leave", () => {
      const h = lost();
      h.termBuf._rowTexts = ARTICLES;
      h.enqueued.length = 0;
      expect(h.s.retry()).toBe(true);
      expect(h.enqueued.map((c) => c.keys)).toEqual(["\f"]);
      h.enqueued[0].onDone();
      expect(h.owners).toHaveLength(2);
      expect(h.s.state).toBe("opening");
      const again = h.cmd("open-board");
      expect(again.keys).toBe("\f");
      again.expect(null, { ctx: "article-list" });
      again.onDone();
      expect(h.s.state).toBe("suspended");
      h.owners[1].lose();
      expect(h.s.holdsLostOpen()).toBe(true);
    });

    test("a pull that finds PTT on the list shows it again", () => {
      const h = lost();
      Object.assign(h.termBuf, { _rowTexts: brdScreenRows({ startNum: 21, count: 20 }), cur_x: 0, cur_y: 5 });
      h.enqueued.length = 0;
      h.s.retry();
      h.enqueued[0].onDone();
      expect(h.owners).toHaveLength(1);
      expect(h.s.holdsLostOpen()).toBe(false);
    });
  });

  test("without a Back, a stuck open still fails with its message", () => {
    const h = opening();
    vi.advanceTimersByTime(FROZEN_WATCHDOG_MS);
    expect(h.hints.some((m) => m.includes("指令逾時"))).toBe(true);
  });
});

// A frozen list gives up FROZEN_WATCHDOG_MS after PTT last answered the command
// in flight, not after the freeze: Back is two commands, and the second one's answer
// can be later than that.
describe("how long a frozen list waits for PTT", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const PAGE_OF_LIST = brdScreenRows({ startNum: 1, count: 20 });
  const leaving = () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 60);
    Object.assign(h.s, {
      state: "active", _variant: "fav", _renderMode: "buffer", _topNum: 1, _selectedNum: 1, _serverNum: 40
    });
    h.s.onKeyDown(keyEvent("ArrowLeft"));
    expect(h.enqueued.map((c) => c.kind)).toEqual([BRD_CMD_PREFIX + "leave-sync-jump"]);
    h.queue.inFlightKind = BRD_CMD_PREFIX + "leave-sync-jump";
    return h;
  };
  const answerAt = (h, ms) => {
    vi.advanceTimersByTime(ms);
    h.termBuf.feed(PAGE_OF_LIST);
  };

  test("a silent PTT: the limit after the freeze", () => {
    const h = leaving();
    vi.advanceTimersByTime(FROZEN_WATCHDOG_MS - 1);
    expect(h.s.failed()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(h.s.failed()).toBe(true);
  });

  // The stack handoff bounds the Back by PTT's answers (backKeySent) and tells
  // the reader when PTT does not follow.
  test("a Back under a layer: its key counts anew only once PTT answered, and the list says nothing of its own", () => {
    for (const [outcome, restarts] of [["done", 1], ["miss", 1], ["timeout", 0]]) {
      const h = leaving();
      const handoff = { backKeySent: vi.fn(), speaksForPageLeft: () => true };
      h.core.navigationStack = { handoff };
      const jump = h.enqueued[0];
      if (outcome === "done") jump.onDone();
      else jump.onFail(outcome);
      expect(handoff.backKeySent).toHaveBeenCalledTimes(restarts);
      expect(h.enqueued.at(-1).kind).toBe(BRD_CMD_PREFIX + "leave");
      h.enqueued.at(-1).onFail("timeout");
      expect(h.s.failed()).toBe(true);
      expect(h.hints).toEqual([]);
    }
  });

  test("PTT answered meanwhile: the limit after that answer", () => {
    const h = leaving();
    answerAt(h, 1300);
    h.queue.inFlightKind = BRD_CMD_PREFIX + "leave";
    vi.advanceTimersByTime(FROZEN_WATCHDOG_MS - 1);
    expect(h.s.failed()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(h.s.failed()).toBe(true);
  });

  test("an answer that has come is taken in first", () => {
    const h = leaving();
    let pending = true;
    h.termBuf.hasPendingServerFrame = () => pending;
    vi.advanceTimersByTime(FROZEN_WATCHDOG_MS + 100);
    expect(h.s.failed()).toBe(false);
    pending = false;
    vi.advanceTimersByTime(FROZEN_WATCHDOG_MS);
    expect(h.s.failed()).toBe(true);
  });

  test("with no command in flight, what PTT sends keeps nothing frozen", () => {
    const h = leaving();
    h.queue.inFlightKind = null;
    h.s._dispatch = () => {}; // nothing takes the frame up
    answerAt(h, 1300);
    vi.advanceTimersByTime(FROZEN_WATCHDOG_MS - 1300);
    expect(h.s.failed()).toBe(true);
  });
});
