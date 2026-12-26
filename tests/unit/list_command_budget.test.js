// 列表好讀的機器鍵與 \f 契約（2026-08-25 回報：開文偶發整畫面凍結四秒）。
//
// 症狀根因：`open-jump` 送 `2381\r` 給 server，而真游標**早就停在 2381**（前一輪
// prefetch 的錨定腿剛跳過去）⇒ 畫面零差異 ⇒ server 回 0 bytes ⇒ term_buf 的
// settle timer 只在 server 有活動時才計時 ⇒ 沒有 settle ⇒ expect 永不被評估 ⇒
// 只能苦等逾時。整段期間畫面凍結、吞鍵。實錄：同號跳躍一次有回應、一次零回應。
//
// 契約：
//   1. keys 形如 `<數字>\r` 的每一腿都必須 `fullRepaint: true`——跳號的裸回應可以
//      是空的，附 \f 才保證「必有一幀可判」（protocol §6）。
//   2. 其餘不帶 \f 的腿標 `askRedrawSoon`：PTT 一沉默就要一次重畫。
//   3. 沒有一腿自帶時限：PTT 慢不是失敗，何時放棄只看 PTT 的沉默（ptt_line.js）。
//
// 這是**表格式**守護：新增一條腿卻忘了，這裡就會紅。
import { ASK_REDRAW_MS } from "../../src/js/command_queue";
import { SILENCE_MS } from "../../src/js/ptt_line";
import { countedQueue } from "./helpers/ptt_line";
import { ListSession } from "../../src/js/list_session";

// listLines 只需要能被 rowToText 讀：一列 = TermChar-like 陣列。
const rowOf = (text) => text.split("").map((c) => ({ ch: c, isLeadByte: false }));

// 欄位對齊 bbs.c#readdoent（作者欄 col 17..29，★ 全形前導由 realignListColumns 補回）：
// 隨手拼的字串會讓 parseListAuthor 回 null → isPinnedListRow 判 false → 這條腿測不到。
const PINNED_ROW = "  ★".padEnd(16) + "pinner0".padEnd(13) + "[公告] 置底文";

function makeSession({ count = 40, pinned = 0, queue } = {}) {
  const enqueued = [];
  const lines = [];
  const nums = [];
  for (let i = 0; i < count; ++i) {
    nums.push(100 + i);
    lines.push(
      rowOf(` ${100 + i} + 2 6/14 someoneA     □ [閒聊] 文章 ${100 + i}`.padEnd(80))
    );
  }
  for (let i = 0; i < pinned; ++i) {
    nums.push(null);
    lines.push(rowOf(PINNED_ROW));
  }
  const termBuf = {
    rows: 24,
    cols: 80,
    listLines: lines,
    listLineNums: nums,
    lineChangeds: new Array(24).fill(false),
    changed: false,
    addEventListener() {},
    notify() {},
    getRowText: () => "",
    isUnicolor: () => false,
    settleSnapshot: null,
  };
  const view = {
    hideCursor() {},
    showCursor() {},
    resetListAccumulation() {},
    setListLoading() {},
    flashListHint() {},
    promptListInput: (label, first, cb) => cb("142"),
    blacklist: new Set(),
    titleBlacklist: [],
  };
  const q =
    queue ||
    {
      idle: true,
      inFlightKind: null,
      flush() {},
      flushPending() {},
      flushPendingKind() {},
      expedite() {},
      hasKind: () => false,
      enqueue(cmd) {
        enqueued.push(cmd);
      },
      onSettle() {},
    };
  const s = new ListSession({ conn: { send() {} } }, view, termBuf, q);
  s.state = "active";
  s._boardName = "C_Chat";
  s._topNum = 100;
  s._selectedNum = 115;
  s._edgeUp = true;
  s._edgeDown = true;
  return { s, enqueued, termBuf };
}

// 落在 entry 區、游標停在目標序號上的 park 指紋（protocol §4 ✚）。
const parkFacts = (num) => ({
  kind: "transient",
  cursorRowNum: num,
  curX: 0,
  curY: 5,
  rows: 24,
  rowTexts: new Array(24).fill(""),
});

// 每個入口點跑一次，收集它排上線的所有指令。置底開文那條要沿著 onDone 鏈往下走
// 才看得到後面幾腿（jump → end → step → enter）。
function collectLegs() {
  const legs = [];
  const push = (label, cmds) => cmds.forEach((c) => legs.push({ label, cmd: c }));

  {
    const { s, enqueued } = makeSession();
    s._beginOpen();
    enqueued[0].onDone({}); // open-jump 收腿 → open-enter 上線
    push("open", enqueued);
  }
  {
    const { s, enqueued } = makeSession();
    s._beginJumpNumber(142);
    push("jump-number", enqueued);
  }
  {
    const { s, enqueued } = makeSession();
    s._beginLeave(); // 選取 ≠ 真游標 → sync-jump 腿先上
    enqueued[0].onDone({});
    push("leave", enqueued);
  }
  {
    const { s, enqueued } = makeSession();
    s._beginPassthroughBytes("c"); // 非白名單鍵：sync-jump → native-key
    enqueued[0].onDone({});
    push("passthrough", enqueued);
  }
  {
    const { s, enqueued } = makeSession();
    // The serialized text-send sequence with the native-input kind (the board
    // list still sends IME text this way); easy reading's list no longer does.
    s._beginPassthroughBytes("ab", { kind: "native-input" });
    enqueued[0].onDone({});
    push("text-input", enqueued);
  }
  {
    const { s, enqueued } = makeSession();
    s._enqueuePrefetch(false, "fill");
    push("prefetch", enqueued);
  }
  {
    const { s, enqueued } = makeSession();
    s._requestEnd();
    push("jump-end", enqueued);
  }
  {
    const { s, enqueued } = makeSession();
    s._requestHome();
    push("jump-home", enqueued);
  }
  {
    const { s, enqueued } = makeSession({ count: 40, pinned: 1 });
    s._selectedNum = null;
    s._selectedPinnedKey = s._pinnedKeyAt(40);
    s._beginOpenPinned();
    enqueued[0].onDone({}); // open-pinned-jump → open-pinned-end
    const end = enqueued[1];
    const rowTexts = new Array(24).fill("");
    rowTexts[7] = PINNED_ROW;
    // expect 通過的副作用就是記下 parkY/targetY，enqueueSteps 需要它。
    expect(end.expect({}, { curY: 5, curX: 0, rows: 24, rowTexts })).toBe(true);
    end.onDone({}); // → open-pinned-step ×2
    enqueued[enqueued.length - 1].onDone({}); // 最後一步 → open-enter
    push("open-pinned", enqueued);
  }
  // 置底列選取的 cursor-relative 入口：共用 _enqueuePinnedCursorSync 的三腿，
  // 走完後才排上各自的鍵（list_pinned_cursor_sync.test.js 守行為，這裡守 \f）。
  for (const [label, run] of [
    ["passthrough-pinned", (s) => s._beginPassthroughBytes("c")],
    ["inplace-pinned", (s) => s._beginInplaceTransaction("t")],
    ["leave-pinned", (s) => s._beginLeave()],
  ]) {
    const { s, enqueued } = makeSession({ count: 40, pinned: 1 });
    s._selectedNum = null;
    s._selectedPinnedKey = s._pinnedKeyAt(40);
    run(s);
    enqueued[0].onDone({}); // *-pinned-jump → *-pinned-end
    const end = enqueued[1];
    const rowTexts = new Array(24).fill("");
    rowTexts[7] = PINNED_ROW;
    expect(end.expect({}, { curY: 5, curX: 0, rows: 24, rowTexts })).toBe(true);
    end.onDone({}); // → *-pinned-step ×2
    enqueued[enqueued.length - 1].onDone({}); // 最後一步 → 該入口自己的鍵
    push(label, enqueued);
  }
  return legs;
}

describe("列表好讀：機器鍵的 \\f 契約", () => {
  const legs = collectLegs();

  test("每個入口點都真的排了指令（收集器本身別靜默失效）", () => {
    const kinds = [...new Set(legs.map((l) => l.cmd.kind))].sort();
    expect(kinds).toEqual([
      "inplace-pinned-end",
      "inplace-pinned-jump",
      "inplace-pinned-step",
      "jump-end",
      "jump-home",
      "jump-number",
      "leave-board",
      "leave-pinned-end",
      "leave-pinned-jump",
      "leave-pinned-step",
      "leave-sync-jump",
      "native-inplace",
      "native-input",
      "native-key",
      "native-pinned-end",
      "native-pinned-jump",
      "native-pinned-step",
      "native-sync-jump",
      "open-enter",
      "open-jump",
      "open-pinned-end",
      "open-pinned-jump",
      "open-pinned-step",
      "prefetch-anchor-down",
      "prefetch-down",
    ]);
  });

  test("keys 形如 <數字>\\r 的每一腿都掛 fullRepaint（零回應跳號的唯一解）", () => {
    const jumps = legs.filter((l) => /^[0-9]+\r$/.test(l.cmd.keys));
    // 2026-09-05：jump-end／jump-home 從 99999999\r／1\r 改成原生 End／Home
    // （下一條測試接手），所以這裡從 9 腿降到 7 腿。
    // 2026-09-23：置底列的 passthrough／inplace／leave 各一條 *-pinned-jump ⇒ 10。
    expect(jumps.length).toBe(10); // 入口數 × 各自的 sync/jump 腿
    for (const { label, cmd } of jumps)
      expect([label, cmd.kind, cmd.fullRepaint]).toEqual([label, cmd.kind, true]);
  });

  // Home/End 直通原生鍵（read.c:893-902）。原生 End 在游標已經在底端時**零回應**
  // （live-tested），Home 在頂端同理 ⇒ 這兩腿的 fullRepaint 不是保險而是必要條件，
  // 少了它就只能等到逾時。open-pinned-end 走同一條路。
  test("Home/End 送原生鍵且必掛 fullRepaint", () => {
    const natives = legs.filter(
      (l) => l.cmd.keys === '\x1b[1~' || l.cmd.keys === '\x1b[4~'
    );
    expect(natives.map((l) => l.cmd.kind).sort()).toEqual([
      "inplace-pinned-end",
      "jump-end",
      "jump-home",
      "leave-pinned-end",
      "native-pinned-end",
      "open-pinned-end",
    ]);
    for (const { label, cmd } of natives)
      expect([label, cmd.kind, cmd.fullRepaint]).toEqual([label, cmd.kind, true]);
  });

  test("翻頁腿刻意不掛（有動的翻頁本來就確定性回應，附 \\f 只是流量×2）", () => {
    const page = legs.find((l) => l.cmd.kind === "prefetch-down");
    expect(page.cmd.fullRepaint).toBeUndefined();
  });

  test("沒有一腿自帶時限；不帶 \\f 的腿一沉默就要重畫", () => {
    for (const { label, cmd } of legs) {
      const limits = Object.keys(cmd).filter((key) => /timeout/i.test(key));
      expect([label, cmd.kind, limits]).toEqual([label, cmd.kind, []]);
      expect([label, cmd.kind, !!cmd.askRedrawSoon]).toEqual([label, cmd.kind, !cmd.fullRepaint]);
    }
    expect([...new Set(legs.filter((l) => !l.cmd.fullRepaint).map((l) => l.cmd.kind))].sort()).toEqual([
      "inplace-pinned-step",
      "leave-board",
      "leave-pinned-step",
      "native-pinned-step",
      "open-enter",
      "open-pinned-step",
      "prefetch-down",
    ]);
  });

  // 2026-09-03 起**一律尾附 \f**：PTT 完全忽略某個鍵時（無權限、MODE_SELECT 下的
  // Ctrl-D…）是零 byte 零 settle，使用者會盯著原生畫面空等到放棄，「操作完成後自動
  // 回好讀」也無從觸發。\f 保證必有一幀（協定 §6：igetch 全域攔截）。
  test("native-key／native-input 尾附 \\f", () => {
    for (const kind of ["native-key", "native-input"]) {
      const cmd = legs.find((l) => l.cmd.kind === kind).cmd;
      expect([kind, cmd.fullRepaint]).toEqual([kind, true]);
    }
  });
});

// ---------------------------------------------------------------------------
// 症狀級重現：真 CommandQueue 全鏈，server 對跳號**完全不回應**。
// 修前：4000ms 才送探針、4094ms 才收腿（錄製檔實測）。修後：跳號自帶 \f，一個
// 往返就有答案，不必另外再問。
// ---------------------------------------------------------------------------
describe("零回應跳號不得凍住畫面", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const openWithRealQueue = () => {
    const sent = [];
    const queue = countedQueue({ send: (k) => sent.push(k) });
    const { s } = makeSession({ queue });
    s._selectedNum = 115;
    // 走真正的鍵盤入口：state 轉 opening 由 reducer 負責，_beginOpen 只是執行者，
    // 而 _openFailed 的 open-timeout 只有在 opening 才有轉移（見 _armFrozenWatchdog）。
    s.onKeyDown({ key: "Enter", preventDefault() {} });
    return { s, queue, sent };
  };

  test("open-jump 帶 \\f 送出，自己的重畫落在目標序號 → 立刻收腿並送 Enter", () => {
    const { s, queue, sent } = openWithRealQueue();
    expect(s._renderMode).toBe("frozen"); // 畫面凍住了，所以每一毫秒都算數
    expect(sent).toEqual(["115\r\f"]); // 跳號腿自帶全幅重繪
    queue.onSettle(queue.pttShows(), parkFacts(115));
    expect(sent).toEqual(["115\r\f", "\r"]); // open-enter 已上線
    expect(queue.inFlightKind).toBe("open-enter");
  });

  test("PTT 說過話但自己的重畫沒來（\\f 被丟掉）→ 沉默後再要一次", () => {
    const { queue, sent } = openWithRealQueue();
    queue.onSettle(queue.pttShows({ late: true }), parkFacts(107));
    vi.advanceTimersByTime(ASK_REDRAW_MS);
    expect(sent).toEqual(["115\r\f", "\f"]);
  });

  test("PTT 全程沉默：沉默滿上限之前就停在原頁，不空等", () => {
    const { s } = openWithRealQueue();
    expect(s.state).toBe("opening");
    vi.advanceTimersByTime(SILENCE_MS);
    expect(s.state).not.toBe("opening"); // _openFailed → 停在原頁（#158）
    expect(s.failed()).toBe(true);
  });
});
