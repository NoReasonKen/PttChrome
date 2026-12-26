// 搜尋彈窗「看板」種類的原生補全橋接（src/js/board_search_bridge.js）。
//
// 守的是使用者要的行為（比照 PTT 原生的 namecomplete，mbbsd/name.c）：
//   1. 不存在的看板開頭打不進去（PTT 回 bell 丟字 ⇒ 我們讀輸入欄知道哪個字被拒）。
//   2. 打字即查，讀回 PTT 畫的「相關資訊一覽表」當建議清單。
//   3. 送出／取消都在**同一個**已開的 prompt 上做，不會再按一次 `s`（字母落進輸入欄）。
//   4. 收尾期間握著 searchInFlight，prompt 消失前使用者的鍵不可落進 prompt。
import {
  acceptedPrefixLength,
  BoardSearchBridge,
  boardQueryResult,
  interimCandidates,
  parseBoardPromptFrame,
  resolvedBoardName,
  sanitizeBoardQuery,
} from "../../src/js/board_search_bridge";
import { countedQueue } from "./helpers/ptt_line";
import { submitSearch } from "../../src/js/article_search";
import { SILENCE_MS, TICK_MS } from "../../src/js/ptt_line";
import { i18n, setupI18n } from "../../src/js/i18n";
import { OpenOwner } from "../../src/js/open_owner";
import { PAGE } from "../../src/js/page_stack";

beforeAll(() => setupI18n());

const ROWS = 24;
const PROMPT = "請輸入看板名稱(按空白鍵自動搜尋): ";
const DASH = "----------------------------- 相關資訊一覽表 -----------------------------";

function listFrame() {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = " 【板主:none】看板《Test》";
  rowTexts[23] = " 文章選讀  (y)回應(X)推文(^X)轉錄 ";
  return { rowTexts, rows: ROWS, curX: 0, curY: 5 };
}

// do_select 的版面：row0 標題、row1 prompt＋輸入欄、row2 分隔線、row3 起每欄 22 格
//（len 20 + 2）。columns：每欄一個陣列，依 PTT 的「先往下填滿再換欄」。
function promptFrame(field, columns, opts) {
  const o = opts || {};
  const width = o.colWidth || 22;
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【 選擇看板 】";
  rowTexts[1] = PROMPT + field.padEnd(20);
  if (columns) {
    rowTexts[2] = DASH;
    columns.forEach((col, c) => {
      col.forEach((name, r) => {
        rowTexts[3 + r] = rowTexts[3 + r].padEnd(c * width) + name + " ";
      });
    });
  }
  if (o.more) rowTexts[23] = "按空白鍵可列出更多項目";
  return { rowTexts, rows: ROWS, curX: PROMPT.length + field.length, curY: 1 };
}

describe("parseBoardPromptFrame", () => {
  test("讀出輸入欄與依欄順序排的清單", () => {
    const f = promptFrame("go", [["GO", "Golf"], ["Gossiping"]]);
    expect(parseBoardPromptFrame(f)).toEqual({
      field: "go",
      candidates: ["GO", "Golf", "Gossiping"],
      more: false,
    });
  });

  test("看板列表的 s（欄寬 15）同樣讀得出來；有下一頁會標 more", () => {
    const f = promptFrame("a", [["A1", "A2"], ["AB", "AC"], ["AD"]], {
      colWidth: 15,
      more: true,
    });
    f.rowTexts[0] = "【 搜尋全站看板 】  (若要限定搜尋範圍為目前列表請改用 Ctrl-S)";
    const p = parseBoardPromptFrame(f);
    expect(p.candidates).toEqual(["A1", "A2", "AB", "AC", "AD"]);
    expect(p.more).toBe(true);
  });

  test("輸入欄與冒號之間的空白數不寫死", () => {
    const f = promptFrame("", null);
    f.rowTexts[1] = "請輸入看板名稱(按空白鍵自動搜尋):   Android     ";
    expect(parseBoardPromptFrame(f).field).toBe("Android");
  });

  test("還沒按過空白鍵＝沒有清單（null，不是空陣列）", () => {
    expect(parseBoardPromptFrame(promptFrame("", null)).candidates).toBe(null);
  });

  test("不是看板 prompt 回 null", () => {
    expect(parseBoardPromptFrame(listFrame())).toBe(null);
  });
});

describe("純函式", () => {
  test("sanitizeBoardQuery：只留可列印 ASCII、去空白、最長 12", () => {
    expect(sanitizeBoardQuery(" Gos sip中ing ")).toBe("Gossiping");
    expect(sanitizeBoardQuery("abcdefghijklmnop")).toBe("abcdefghijkl");
  });

  test("acceptedPrefixLength：大小寫不分的共同前綴＝第一個被拒的字", () => {
    expect(acceptedPrefixLength("bbb", "bb")).toBe(2);
    // 被拒的字後面的字又被收下（bbx1 → bb1）：仍判在 x
    expect(acceptedPrefixLength("bbx1", "bb1")).toBe(2);
    expect(acceptedPrefixLength("gos", "Gossiping")).toBe(3);
  });

  test("boardQueryResult：被拒時不給清單；收下時 completion＝延伸後的輸入欄", () => {
    const ok = boardQueryResult("goss", parseBoardPromptFrame(promptFrame("Gossiping", [["Gossiping"]])));
    expect(ok).toMatchObject({ rejected: false, completion: "Gossiping", candidates: ["Gossiping"] });
    const bad = boardQueryResult("bbb", parseBoardPromptFrame(promptFrame("bb", [["BB1", "BB2"]])));
    expect(bad).toMatchObject({ rejected: true, accepted: 2, candidates: [] });
  });

  test("resolvedBoardName：唯一符合或完全相符才算（同 PTT 的 Enter 規則）", () => {
    const r = (q, field, cols, more) =>
      boardQueryResult(q, parseBoardPromptFrame(promptFrame(field, cols, { more })));
    expect(resolvedBoardName(r("goss", "Gossiping", [["Gossiping"]]), "goss")).toBe("Gossiping");
    expect(resolvedBoardName(r("go", "go", [["GO", "Golf"]]), "go")).toBe("GO");
    expect(resolvedBoardName(r("gol", "gol", [["Golf", "Golfer"]]), "gol")).toBe("");
    // 只有一筆但後面還有頁 ⇒ 不是唯一
    expect(resolvedBoardName(r("x", "x", [["Xa"]], true), "x")).toBe("");
    // 結論是別的字的 ⇒ 不採用
    expect(resolvedBoardName(r("goss", "Gossiping", [["Gossiping"]]), "gos")).toBe("");
  });

  test("interimCandidates：查詢在飛時拿上一份清單本地篩出以目前輸入開頭的（大小寫不分）", () => {
    const last = boardQueryResult("go", parseBoardPromptFrame(promptFrame("go", [["GO", "Golf", "Golfer", "Gossiping"]])));
    expect(interimCandidates(last, "gol")).toEqual(["Golf", "Golfer"]);
    expect(interimCandidates(last, "GOS")).toEqual(["Gossiping"]);
    // 退格回較短的字：上一份是它的子集，照樣先顯示
    expect(interimCandidates(last, "g")).toEqual(["GO", "Golf", "Golfer", "Gossiping"]);
    // 無關的字、空字串、沒有上一份、上一份被拒 ⇒ 不猜
    expect(interimCandidates(last, "ba")).toEqual([]);
    expect(interimCandidates(last, "")).toEqual([]);
    expect(interimCandidates(null, "go")).toEqual([]);
    const bad = boardQueryResult("bbb", parseBoardPromptFrame(promptFrame("bb", [["BB1"]])));
    expect(interimCandidates(bad, "bbb")).toEqual([]);
  });
});

function setup(opts) {
  vi.useFakeTimers();
  const sent = [];
  const queue = countedQueue({ send: (s) => sent.push(s) });
  // 「當下畫面」＝最後一次 settle 的那幀（橋接在逾時後會回頭量 buf）。
  let screen = listFrame();
  const buf = {
    rows: ROWS,
    cols: 80,
    get cur_x() {
      return screen.curX;
    },
    get cur_y() {
      return screen.curY;
    },
    getRowText: (r) => screen.rowTexts[r] || "",
  };
  const core = { commandQueue: queue, pttLine: queue._line, buf, searchInFlight: false, ...(opts && opts.core) };
  const updates = [];
  const bridge = new BoardSearchBridge(core, (u) => updates.push(u));
  const settle = (f, shows) => {
    screen = f;
    queue.onSettle(queue.pttShows(shows), f);
  };
  return { sent, queue, core, bridge, updates, settle };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("BoardSearchBridge（共用 CommandQueue）", () => {
  test("開啟：送 s，prompt 出現才算 ready；打字即查（字＋空白鍵＋\\f）", () => {
    const t = setup();
    expect(t.sent).toEqual(["s\f"]);
    expect(t.bridge.status).toBe("opening");
    t.bridge.query("go"); // prompt 還沒出現：先不送
    expect(t.sent).toEqual(["s\f"]);
    t.settle(promptFrame("", null));
    expect(t.bridge.status).toBe("ready");
    expect(t.sent[1]).toBe("go \f");
    t.settle(promptFrame("go", [["GO", "Golf", "Gossiping"]]));
    expect(t.bridge.result).toMatchObject({ query: "go", candidates: ["GO", "Golf", "Gossiping"] });
  });

  test("下一趟先退格清掉 PTT 輸入欄（含空白鍵延伸出來的字）再重打", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    t.bridge.query("goss");
    t.settle(promptFrame("Gossiping", [["Gossiping"]]));
    t.bridge.query("gos");
    expect(t.sent[2]).toBe("\b".repeat(9) + "gos \f");
  });

  test("被拒的字：結論標 rejected＋收下幾個字（彈窗據此退回）", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    t.bridge.query("bbb");
    t.settle(promptFrame("bb", [["BB1", "BB2"]]));
    expect(t.bridge.result).toMatchObject({ query: "bbb", rejected: true, accepted: 2 });
  });

  test("回應回來前連打：只查最新的那串（不會一個字一趟排隊）", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    t.bridge.query("a");
    t.bridge.query("ab");
    t.bridge.query("abc");
    expect(t.sent).toEqual(["s\f", "a \f"]);
    t.settle(promptFrame("a", [["A1", "AB"]]));
    expect(t.sent[2]).toBe("\b" + "abc \f");
  });

  test("還掛著上一趟清單的中間幀不算結論（清單每項都要以輸入欄開頭）", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    t.bridge.query("go");
    t.settle(promptFrame("go", [["GO", "Golf"]]));
    t.bridge.query("b");
    t.settle(promptFrame("b", [["GO", "Golf"]]), { late: true }); // 舊清單
    expect(t.bridge.result.query).toBe("go");
    t.settle(promptFrame("b", [["BB1", "Baseball"]]));
    expect(t.bridge.result).toMatchObject({ query: "b", candidates: ["BB1", "Baseball"] });
  });

  test("送出：在同一個 prompt 上退格＋板名＋Enter，不再按 s；prompt 消失前握著 searchInFlight", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    t.bridge.query("goss");
    t.settle(promptFrame("Gossiping", [["Gossiping"]]));
    const onDone = vi.fn();
    expect(t.bridge.submit("Gossiping", { onDone })).toBe(true);
    expect(t.core.searchInFlight).toBe(true);
    expect(t.sent[2]).toBe("\b".repeat(9) + "Gossiping\r");
    t.settle(promptFrame("Gossiping", [["Gossiping"]])); // 還在 prompt：不算
    expect(onDone).not.toHaveBeenCalled();
    t.settle(listFrame());
    expect(onDone).toHaveBeenCalled();
    expect(t.core.searchInFlight).toBe(false);
  });

  test("送出排在查詢後面：查詢落地才送", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    t.bridge.query("go");
    t.bridge.submit("GO");
    expect(t.sent).toEqual(["s\f", "go \f"]);
    t.settle(promptFrame("go", [["GO", "Golf"]]));
    expect(t.sent[2]).toBe("\b\bGO\r");
  });

  test("取消：Ctrl-C（ESC 不是 vgetstring 的取消鍵）；prompt 還沒開出來就等它開了再取消", () => {
    const t = setup();
    t.bridge.cancel();
    expect(t.core.searchInFlight).toBe(true);
    expect(t.sent).toEqual(["s\f"]);
    t.settle(promptFrame("", null));
    expect(t.sent[1]).toBe("\x03\f");
    t.settle(listFrame());
    expect(t.core.searchInFlight).toBe(false);
    expect(t.bridge.submit("x")).toBe(false); // 收尾後不再送任何東西
  });

  test("命令逾時：探針幀其實就是答案 ⇒ 照樣採用；判不出來 ⇒ unknown，不卡住後續查詢", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    t.bridge.query("go");
    vi.advanceTimersByTime(3000); // 回應遲到：soft timeout → \f 探針
    t.settle(promptFrame("go", [["GO", "Golf"]]));
    expect(t.bridge.result).toMatchObject({ query: "go", candidates: ["GO", "Golf"] });

    t.bridge.query("gol");
    vi.advanceTimersByTime(10000); // server 完全沒回
    expect(t.bridge.result).toMatchObject({ query: "gol", unknown: true });
    expect(t.bridge.status).toBe("ready");
    t.bridge.query("golf");
    expect(t.sent[t.sent.length - 1]).toBe("\b\bgolf \f");
  });

  test("prompt 沒開出來（仍是列表）：unavailable，送出交回呼叫端", () => {
    const t = setup();
    t.settle(listFrame());
    expect(t.bridge.status).toBe("unavailable");
    expect(t.bridge.submit("Gossiping")).toBe(false);
    t.bridge.query("go");
    expect(t.sent).toEqual(["s\f"]);
  });

  test("被別的擁有者 flush（離板、開文）：unavailable、放開 searchInFlight、送出回報失敗", () => {
    const t = setup();
    t.settle(promptFrame("", null));
    const onFail = vi.fn();
    t.bridge.query("go");
    t.bridge.submit("GO", { onFail });
    t.queue.flush();
    expect(t.bridge.status).toBe("unavailable");
    expect(t.core.searchInFlight).toBe(false);
    expect(onFail).toHaveBeenCalledWith("lost");
  });

  test("列表 session 接管中：開啟走它的 passthrough（cursor sync＋原生鏡像）；凍結中則不送", () => {
    const owner = { state: "active", _renderMode: "buffer", _beginPassthroughBytes: vi.fn() };
    const t = setup({ core: { activeListSession: () => owner } });
    expect(owner._beginPassthroughBytes).toHaveBeenCalledTimes(1);
    const [steps, opts] = owner._beginPassthroughBytes.mock.calls[0];
    expect(steps[0].keys).toBe("s");
    expect(opts).toMatchObject({ kind: "search-board", hint: null });
    expect(t.sent).toEqual([]);

    const frozen = { state: "functionMode", _renderMode: "frozen", _beginPassthroughBytes: vi.fn() };
    const t2 = setup({ core: { activeListSession: () => frozen } });
    expect(frozen._beginPassthroughBytes).not.toHaveBeenCalled();
    expect(t2.bridge.status).toBe("unavailable");
  });
});

// #190: PTT's board-select prompt is data. While a board search owns it, the
// page the reader was on stays under the search sheet (term_view's held
// branch reads core.boardSearchHold.holding), and the hold ends only once the
// destination is presented by easy reading, or the page is back as it was.
function homeFrame() {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【主功能表】";
  rowTexts[23] = "我是主選單";
  return { rowTexts, rows: ROWS, curX: 0, curY: 4 };
}

function holdSetup(opts) {
  const o = opts || {};
  vi.useFakeTimers();
  const sent = [];
  const log = [];
  const queue = countedQueue({ send: (s) => sent.push(s) });
  let screen = o.screen || homeFrame();
  const listeners = [];
  const buf = {
    rows: ROWS,
    cols: 80,
    listRenderMode: o.listRenderMode || "native",
    get cur_x() {
      return screen.curX;
    },
    get cur_y() {
      return screen.curY;
    },
    getRowText: (r) => screen.rowTexts[r] || "",
    addEventListener: (type, fn) => {
      if (type === "screenSettled") listeners.push(fn);
    },
    removeEventListener: (type, fn) => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  const core = {
    commandQueue: queue,
    pttLine: queue._line,
    buf,
    searchInFlight: false,
    view: { navigationEnded: vi.fn(() => log.push("navigationEnded")) },
    homeDashboard: { recheck: vi.fn(() => log.push("homeRecheck")) },
    ...o.core,
  };
  if (o.setupCore) o.setupCore(core, { queue, buf, log });
  const bridge = o.noBridge ? null : new BoardSearchBridge(core, () => {}, o.bridgeOpts);
  // A settle: the queue's expect first (list_session drives it), then every
  // other screenSettled listener, then the microtasks queued meanwhile.
  const settle = async (f) => {
    screen = f;
    queue.onSettle(queue.pttShows(), f);
    listeners.slice().forEach((fn) => fn());
    for (let i = 0; i < 5; ++i) await Promise.resolve();
  };
  const held = () => !!(core.boardSearchHold && core.boardSearchHold.holding);
  return { sent, log, queue, core, buf, bridge, settle, held };
}

describe("BoardSearchBridge: the page under the sheet is held (#190)", () => {
  test("held from opening the sheet, through typing, until a cancel brings the page back", async () => {
    const t = holdSetup();
    expect(t.held()).toBe(true);
    await t.settle(promptFrame("", null));
    expect(t.bridge.status).toBe("ready");
    t.bridge.query("go");
    await t.settle(promptFrame("go", [["GO", "Golf"]]));
    // The reader may keep the sheet open as long as they like.
    vi.advanceTimersByTime(60000);
    expect(t.held()).toBe(true);
    expect(t.core.view.navigationEnded).not.toHaveBeenCalled();
    t.bridge.cancel();
    expect(t.held()).toBe(true);
    await t.settle(homeFrame());
    expect(t.held()).toBe(false);
    // The home dashboard looks at the screen again before the held frame is drawn.
    expect(t.log).toEqual(["homeRecheck", "navigationEnded"]);
  });

  test("a bridge that never gets its prompt lets the page go", async () => {
    const t = holdSetup();
    vi.advanceTimersByTime(SILENCE_MS + TICK_MS);
    expect(t.held()).toBe(false);
    expect(t.core.view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("a prompt PTT refuses ends the hold at once", async () => {
    const t = holdSetup();
    vi.advanceTimersByTime(3000); // soft timeout → \f probe
    await t.settle(homeFrame());
    expect(t.bridge.status).toBe("unavailable");
    expect(t.held()).toBe(false);
  });

  test("a submit keeps the page until easy reading presents the destination", async () => {
    const t = holdSetup();
    await t.settle(promptFrame("", null));
    const onDone = vi.fn();
    t.bridge.submit("Test", { onDone });
    await t.settle(listFrame()); // the prompt is gone; PTT shows the board natively
    expect(onDone).toHaveBeenCalled();
    expect(t.held()).toBe(true);
    // The article list takes the screen over in easy reading.
    t.buf.listRenderMode = "buffer";
    await t.settle(listFrame());
    expect(t.held()).toBe(false);
    expect(t.core.view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("a destination presented in the landing settle itself ends the hold in that settle", async () => {
    const t = holdSetup();
    await t.settle(promptFrame("", null));
    t.bridge.submit("Test");
    t.buf.listRenderMode = "buffer";
    await t.settle(listFrame());
    expect(t.held()).toBe(false);
  });

  test("a destination never presented ends the hold once PTT is silent", async () => {
    const t = holdSetup();
    await t.settle(promptFrame("", null));
    t.bridge.submit("Test");
    await t.settle(listFrame());
    expect(t.held()).toBe(true);
    vi.advanceTimersByTime(SILENCE_MS + TICK_MS);
    expect(t.held()).toBe(false);
    expect(t.core.view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  // The easy-reading article list under the sheet: the bridge parks it through
  // _beginPassthroughBytes (native mirror, held), and it must take the frame
  // back itself before the hold ends.
  function articleListSetup() {
    return holdSetup({
      screen: listFrame(),
      listRenderMode: "buffer",
      setupCore: (core, { queue, buf, log }) => {
        const ls = {
          state: "active",
          _renderMode: "buffer",
          readingPosition: () => ({ kind: "list", board: "Test" }),
          _beginPassthroughBytes: (steps) => {
            ls.state = "functionMode";
            buf.listRenderMode = "native";
            queue.enqueue(Object.assign({ fullRepaint: true }, steps[0]));
          },
          resumeNow: vi.fn((board) => {
            log.push("resume:" + board);
            ls.state = "active";
            buf.listRenderMode = "buffer";
          }),
        };
        core.listSession = ls;
        core.activeListSession = () => (ls.state === "active" ? ls : null);
      },
    });
  }

  test("a cancel over the article list: the list takes the frame back with its rows, then the hold ends", async () => {
    const t = articleListSetup();
    expect(t.held()).toBe(true);
    await t.settle(promptFrame("", null));
    t.bridge.cancel();
    await t.settle(listFrame()); // Ctrl-C: PTT redraws the list as it stood
    expect(t.held()).toBe(false);
    expect(t.log).toEqual(["resume:Test", "homeRecheck", "navigationEnded"]);
  });

  test("a submit over the article list: the new board's list is measured at once, without the old rows", async () => {
    const t = articleListSetup();
    await t.settle(promptFrame("", null));
    t.bridge.submit("Other");
    await t.settle(listFrame());
    expect(t.held()).toBe(false);
    expect(t.log).toEqual(["resume:null", "homeRecheck", "navigationEnded"]);
  });

  test("a submit that starts another held run (an AID pick) hands the page over to it", async () => {
    const t = holdSetup({ core: { aidNavigation: { active: false } } });
    await t.settle(promptFrame("", null));
    t.bridge.submit("Test", { onDone: () => (t.core.aidNavigation.active = true) });
    await t.settle(listFrame());
    expect(t.held()).toBe(false);
  });
});

describe("BoardSearchBridge at home: the dashboard is the board's lower page (#224)", () => {
  // The page stack's side, as ArticleGestures offers it: a dashboard copy held
  // as the pending lower page, then entered or dropped.
  function homeSetup(opts) {
    const o = opts || {};
    const copy = { kind: "home" };
    const t = holdSetup({
      ...o,
      setupCore: (core, ctx) => {
        core.articleGestures = {
          holdHomeLayer: vi.fn(() => {
            // Whether PTT was already sent anything (`s`) when it was copied.
            ctx.log.push(`holdHome:${ctx.queue.idle ? "idle" : "busy"}`);
            return o.notHome ? null : copy;
          }),
          enterHomeLayer: vi.fn((layer, board) => {
            ctx.log.push(`enterHome:${board}:${!!core.boardSearchHold?.holding}`);
            if (layer === copy) core.articleGestures.entry = { loading: true };
            return layer === copy;
          }),
          dropHomeLayer: vi.fn((layer) => {
            ctx.log.push("dropHome");
            expect(layer).toBe(copy);
          }),
        };
      },
    });
    return { ...t, copy, gestures: t.core.articleGestures };
  }

  test("the dashboard is copied as the sheet opens, before PTT is sent `s`", () => {
    const t = homeSetup();
    expect(t.log).toEqual(["holdHome:idle"]);
    expect(t.sent).toEqual(["s\f"]);
    expect(t.gestures.enterHomeLayer).not.toHaveBeenCalled();
  });

  test("a submit enters the board over the copy at once, as a dashboard button does, and the hold hands the page over", async () => {
    const t = homeSetup();
    await t.settle(promptFrame("", null));
    t.bridge.query("C_Chat");
    await t.settle(promptFrame("C_Chat", [["C_Chat"]]));
    t.bridge.submit("c_chat");
    // The board PTT lists for the name, as an open a Back may leave (#452).
    expect(t.gestures.enterHomeLayer).toHaveBeenCalledWith(t.copy, "C_Chat", expect.any(OpenOwner));
    expect(t.held()).toBe(true);
    await t.settle(listFrame());
    // The entry holds the screen from here; the hold does not wait for the list.
    expect(t.held()).toBe(false);
    expect(t.gestures.dropHomeLayer).not.toHaveBeenCalled();
    expect(t.log).toEqual(["holdHome:idle", "enterHome:C_Chat:true", "homeRecheck", "navigationEnded"]);
  });

  test("a submit with no answered query enters the board by the name typed", async () => {
    const t = homeSetup();
    await t.settle(promptFrame("", null));
    t.bridge.submit("Test");
    expect(t.gestures.enterHomeLayer).toHaveBeenCalledWith(t.copy, "Test", expect.any(OpenOwner));
  });

  test("a name PTT refused opens no board: the copy is dropped and the hold lands as before", async () => {
    const t = homeSetup();
    await t.settle(promptFrame("", null));
    t.bridge.query("Nope");
    await t.settle(promptFrame("No", [["Notes"]]));
    t.bridge.submit("Nope");
    await t.settle(homeFrame());
    expect(t.gestures.enterHomeLayer).not.toHaveBeenCalled();
    expect(t.gestures.dropHomeLayer).toHaveBeenCalledTimes(1);
    expect(t.held()).toBe(false);
  });

  test("a cancel drops the copy", async () => {
    const t = homeSetup();
    await t.settle(promptFrame("", null));
    t.bridge.cancel();
    await t.settle(homeFrame());
    expect(t.gestures.dropHomeLayer).toHaveBeenCalledTimes(1);
    expect(t.gestures.enterHomeLayer).not.toHaveBeenCalled();
  });

  test("a prompt that never opens drops the copy", async () => {
    const t = homeSetup();
    vi.advanceTimersByTime(3000); // soft timeout → \f probe
    await t.settle(homeFrame());
    expect(t.bridge.status).toBe("unavailable");
    expect(t.gestures.dropHomeLayer).toHaveBeenCalledTimes(1);
    t.bridge.cancel();
    expect(t.gestures.dropHomeLayer).toHaveBeenCalledTimes(1);
  });

  test("a submit lost on the way slides the board back out over the copy", async () => {
    const t = homeSetup();
    await t.settle(promptFrame("", null));
    const onFail = vi.fn();
    t.bridge.submit("Test", { onFail });
    t.queue.flush();
    expect(onFail).toHaveBeenCalled();
    expect(t.gestures.enterHomeLayer).toHaveBeenCalledTimes(1);
    expect(t.gestures.dropHomeLayer).toHaveBeenCalledTimes(1);
  });

  test("away from home nothing is copied or dropped", async () => {
    const t = homeSetup({ notHome: true });
    await t.settle(promptFrame("", null));
    t.bridge.cancel();
    await t.settle(homeFrame());
    expect(t.gestures.dropHomeLayer).not.toHaveBeenCalled();
  });
});

// A Back while the board chosen in the sheet loads leaves its open (#452):
// a name not sent yet is cancelled on PTT's prompt; a name sent runs its
// course.
describe("BoardSearchBridge at home: a Back while the board chosen loads (#452)", () => {
  function leaveSetup() {
    const copy = { kind: "home" };
    const t = holdSetup({
      setupCore: (core) => {
        core.articleGestures = {
          holdHomeLayer: vi.fn(() => copy),
          enterHomeLayer: vi.fn(() => true),
          dropHomeLayer: vi.fn(),
          entry: { loading: true },
        };
      },
    });
    const open = () => t.core.articleGestures.enterHomeLayer.mock.calls[0][2];
    return { ...t, copy, open };
  }

  test("a Back before the name went out cancels PTT's prompt, and the open is left at the main menu", async () => {
    const t = leaveSetup();
    await t.settle(promptFrame("", null));
    t.bridge.query("Test");
    const cb = { onDone: vi.fn(), onFail: vi.fn() };
    t.bridge.submit("Test", cb);
    expect(t.open().abandon()).toBe(true);
    // PTT answers the query: the prompt is up, the name is not sent.
    await t.settle(promptFrame("Test", [["Test"]]));
    expect(t.sent[t.sent.length - 1]).toBe("\x03\f");
    expect(t.sent.some((k) => k.includes("Test\r"))).toBe(false);
    await t.settle(homeFrame());
    expect(t.open().result).toEqual({ on: "left" });
    expect(t.held()).toBe(false);
    expect(t.core.searchInFlight).toBe(false);
    expect(cb.onDone).not.toHaveBeenCalled();
    expect(cb.onFail).not.toHaveBeenCalled();
  });

  test("a cancel PTT answers with another screen fails the open", async () => {
    const t = leaveSetup();
    await t.settle(promptFrame("", null));
    t.bridge.query("Test");
    t.bridge.submit("Test");
    t.open().abandon();
    await t.settle(promptFrame("Test", [["Test"]]));
    await t.settle(listFrame());
    expect(t.open().result).toEqual({ on: "failed" });
  });

  test("a Back after the name went out lets PTT open the board", async () => {
    const t = leaveSetup();
    await t.settle(promptFrame("", null));
    const onDone = vi.fn();
    t.bridge.submit("Test", { onDone });
    expect(t.sent[t.sent.length - 1]).toMatch(/Test\r$/);
    t.open().abandon();
    await t.settle(listFrame());
    expect(onDone).toHaveBeenCalledTimes(1);
    // Settled once easy reading presents the board's list (article_gestures).
    expect(t.open().pending).toBe(true);
    expect(t.held()).toBe(false);
  });

  test("a submit lost after a Back fails the open, with no notice of its own", async () => {
    const t = leaveSetup();
    await t.settle(promptFrame("", null));
    const onFail = vi.fn();
    t.bridge.submit("Test", { onFail });
    t.open().abandon();
    t.queue.flush();
    expect(t.open().result).toEqual({ on: "failed" });
    expect(onFail).not.toHaveBeenCalled();
    expect(t.core.articleGestures.dropHomeLayer).not.toHaveBeenCalled();
  });
});

// #446: PTT goes silent on a search opened on the dashboard. The reader is back
// on the dashboard, held, before any frame of PTT's is let go.
describe("BoardSearchBridge at home: a search PTT does not finish", () => {
  function lostSetup({ stranded = false } = {}) {
    const t = holdSetup({
      setupCore: (core, { log }) => {
        core.homeDashboard = {
          state: { visible: true },
          recheck: vi.fn(),
          holdsLostOpen: () => stranded,
          comeHome: vi.fn(),
          boardFailedNotice: (name) => `lost ${name}`,
          openFailed: vi.fn(() => log.push(`held:${!!core.boardSearchHold?.holding}`)),
        };
        core.articleGestures = {
          holdHomeLayer: vi.fn(() => ({ kind: "home" })),
          enterHomeLayer: vi.fn(() => true),
          dropHomeLayer: vi.fn(),
          entry: { loading: true },
        };
      },
    });
    return { ...t, home: t.core.homeDashboard };
  }

  test("silent from the prompt on: the dashboard is held first, and no message shows over the open sheet", () => {
    const t = lostSetup();
    vi.advanceTimersByTime(SILENCE_MS + TICK_MS);
    expect(t.bridge.status).toBe("unavailable");
    expect(t.home.openFailed).toHaveBeenCalledExactlyOnceWith(null, null);
    expect(t.log).toEqual(["held:true", "navigationEnded"]);
  });

  test("silent on the name sent: the message names the board, once", async () => {
    const t = lostSetup();
    await t.settle(promptFrame("", null));
    const onFail = vi.fn();
    t.bridge.submit("Test", { onFail });
    vi.advanceTimersByTime(SILENCE_MS + TICK_MS);
    expect(t.home.openFailed).toHaveBeenCalledExactlyOnceWith(expect.any(OpenOwner), "lost Test");
    expect(onFail).not.toHaveBeenCalled();
    expect(t.held()).toBe(false);
    expect(t.core.searchInFlight).toBe(false);
  });

  test("silent on a cancel: the dashboard says PTT did not follow", async () => {
    const t = lostSetup();
    await t.settle(promptFrame("", null));
    t.bridge.cancel();
    vi.advanceTimersByTime(SILENCE_MS + TICK_MS);
    expect(t.home.openFailed).toHaveBeenCalledExactlyOnceWith(null, i18n("stack_pttNotFollowing"));
  });

  test("on a dashboard held after a failure, PTT is brought back before the prompt is asked for", () => {
    const t = lostSetup({ stranded: true });
    expect(t.sent).toEqual([]);
    t.bridge.query("Te");
    const [go] = t.home.comeHome.mock.calls[0];
    go();
    expect(t.sent).toEqual(["s\f"]);
  });

  test("the sheet closed while PTT is brought back: no prompt is asked for", () => {
    const t = lostSetup({ stranded: true });
    t.bridge.cancel();
    const [go] = t.home.comeHome.mock.calls[0];
    go();
    expect(t.sent).toEqual([]);
    expect(t.held()).toBe(false);
    expect(t.core.searchInFlight).toBe(false);
  });
});

describe("submitSearch for a board: PTT answering slowly (#446)", () => {
  test("the page is held for as long as PTT answers", async () => {
    const t = holdSetup();
    vi.advanceTimersByTime(4000);
    await t.settle(promptFrame("", null));
    t.bridge.submit("Test");
    // The board's notes, page by page.
    const notes = homeFrame();
    notes.rowTexts[0] = "";
    for (let i = 0; i < 4; ++i) {
      vi.advanceTimersByTime(4000);
      notes.rowTexts[23] = `${i} 請按任意鍵繼續`;
      await t.settle(notes);
      expect(t.held()).toBe(true);
    }
    t.buf.listRenderMode = "buffer";
    vi.advanceTimersByTime(4000);
    await t.settle(listFrame());
    expect(t.held()).toBe(false);
  });
});

describe("submitSearch for a board from home: a Back while the board loads (#452)", () => {
  const open = () => new OpenOwner(PAGE.ARTICLE_LIST);

  test("a Back before PTT's prompt showed cancels the prompt instead of typing the name", async () => {
    const t = holdSetup({ noBridge: true });
    const o = open();
    const onDone = vi.fn();
    submitSearch(t.core, "board", "Test", { open: o, onDone });
    o.abandon();
    await t.settle(promptFrame("", null));
    expect(t.sent).toEqual(["s\f", "\x03\f"]);
    await t.settle(homeFrame());
    expect(o.result).toEqual({ on: "left" });
    expect(onDone).not.toHaveBeenCalled();
    expect(t.core.searchInFlight).toBe(false);
    vi.advanceTimersByTime(20000);
    expect(t.held()).toBe(false);
  });

  test("a cancel PTT answers with another screen fails the open", async () => {
    const t = holdSetup({ noBridge: true });
    const o = open();
    submitSearch(t.core, "board", "Test", { open: o });
    o.abandon();
    await t.settle(promptFrame("", null));
    await t.settle(listFrame());
    expect(o.result).toEqual({ on: "failed" });
  });

  test("a Back after the name went out lets PTT open the board", async () => {
    const t = holdSetup({ noBridge: true });
    const o = open();
    const onDone = vi.fn();
    submitSearch(t.core, "board", "Test", { open: o, onDone });
    await t.settle(promptFrame("", null));
    expect(t.sent[1]).toBe("Test\r");
    o.abandon();
    await t.settle(listFrame());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(o.pending).toBe(true);
  });

  test("a prompt that never opens after a Back fails the open, with no notice of its own", async () => {
    const t = holdSetup({ noBridge: true });
    const o = open();
    const onFail = vi.fn();
    submitSearch(t.core, "board", "Test", { open: o, onFail });
    o.abandon();
    vi.advanceTimersByTime(3000);
    await t.settle(homeFrame());
    vi.advanceTimersByTime(20000);
    expect(o.result).toEqual({ on: "failed" });
    expect(onFail).not.toHaveBeenCalled();
    expect(t.core.searchInFlight).toBe(false);
  });
});

describe("submitSearch for a board: the page stays until the destination is presented (#190)", () => {
  test("the typed route from home holds every frame of the prompt and the landing", async () => {
    const t = holdSetup({ noBridge: true });
    expect(submitSearch(t.core, "board", "Test")).toBe(true);
    expect(t.held()).toBe(true);
    await t.settle(promptFrame("", null));
    expect(t.sent[1]).toBe("Test\r");
    await t.settle(listFrame()); // the board, drawn by PTT before easy reading takes it
    expect(t.held()).toBe(true);
    t.buf.listRenderMode = "buffer";
    await t.settle(listFrame());
    expect(t.held()).toBe(false);
    expect(t.core.view.navigationEnded).toHaveBeenCalledTimes(1);
  });

  test("a prompt that never opens ends the hold", async () => {
    const t = holdSetup({ noBridge: true });
    submitSearch(t.core, "board", "Test");
    vi.advanceTimersByTime(3000);
    await t.settle(homeFrame());
    vi.advanceTimersByTime(20000);
    expect(t.held()).toBe(false);
  });
});
