// CommandQueue guards (v4 principle C): single in-flight serialization,
// content-decided completion, the three ends of a command (answered, refused at
// its own screen clear, lost by PTT's silence), silent flush. The silence itself
// is ptt_line's (ptt_line.test.js). All timing via vitest fake timers.
import { CommandQueue, STEP_MAX_MS, ASK_REDRAW_MS, ASK_SOON_MS } from "../../src/js/command_queue";
import { PttLine, SILENCE_MS, TICK_MS } from "../../src/js/ptt_line";
import { countedQueue } from "./helpers/ptt_line";

describe('received frames the page has not shown yet', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  let writes, sent, done, fail, line, q;
  beforeEach(() => {
    writes = 0;
    sent = [];
    done = vi.fn();
    fail = vi.fn();
    line = new PttLine();
    q = new CommandQueue({ line, send: k => sent.push(k), serverWrites: () => writes,
      hasPendingServerFrame: after => writes > after });
  });
  const receive = () => { writes++; line.noteReceived(); };
  const bare = { keys: 'A', askRedrawSoon: true, expect: (s, f) => f.ok };
  const command = more => q.enqueue({ ...bare, onDone: done, onFail: fail, ...more });

  test('no redraw is asked for while a received frame waits', () => {
    command();
    receive();
    vi.advanceTimersByTime(950);
    expect(sent).toEqual(['A']);
    q.onSettle({ serverWrites: writes }, { ok: true });
    expect(done).toHaveBeenCalledOnce();
  });
  test('a give-up grants one bounded processing grace', () => {
    command();
    receive();
    vi.advanceTimersByTime(SILENCE_MS + 499);
    q.expedite(1);
    expect(fail).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fail).toHaveBeenCalledWith('timeout');
  });
  test('a frame can settle during the grace and cancels the give-up', () => {
    command();
    receive();
    vi.advanceTimersByTime(SILENCE_MS + 150);
    q.onSettle({ serverWrites: writes }, { ok: true });
    vi.advanceTimersByTime(60000);
    expect(done).toHaveBeenCalledOnce();
    expect(fail).not.toHaveBeenCalled();
  });
  test('evaluated data does not delay the redraw request', () => {
    command();
    receive();
    q.onSettle({ serverWrites: writes }, {});
    vi.advanceTimersByTime(ASK_SOON_MS);
    expect(sent).toEqual(['A', '\f']);
  });
  test('a flushed grace cannot fail the next command', () => {
    command();
    receive();
    vi.advanceTimersByTime(SILENCE_MS + 50);
    q.flush();
    command({ keys: 'B', askRedrawSoon: false });
    vi.advanceTimersByTime(500);
    expect(fail).not.toHaveBeenCalled();
    expect(q.idle).toBe(false);
  });
  test('a response pending after the redraw request completes without another key', () => {
    command();
    vi.advanceTimersByTime(ASK_SOON_MS);
    receive();
    vi.advanceTimersByTime(700);
    expect(sent).toEqual(['A', '\f']);
    q.onSettle({ serverWrites: writes }, { ok: true });
    expect(done).toHaveBeenCalledOnce();
  });
  test('endless unsatisfied frames end at the net', () => {
    q.enqueue({ keys: 'A', probe: false, expect: () => false, onFail: fail });
    for (let t = 0; t < STEP_MAX_MS - 1000; t += 1000) {
      vi.advanceTimersByTime(1000);
      receive();
      q.onSettle({ serverWrites: writes }, {});
    }
    expect(fail).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(fail).toHaveBeenCalledExactlyOnceWith('timeout');
  });
  test('frames during the net\'s own grace cannot extend it', () => {
    q.enqueue({ keys: 'A', probe: false, expect: () => false, onFail: fail });
    for (let t = 0; t < STEP_MAX_MS; t += 1000) {
      receive();
      vi.advanceTimersByTime(1000);
    }
    q.onSettle({ serverWrites: writes }, {});
    receive();
    vi.advanceTimersByTime(500);
    expect(fail).toHaveBeenCalledExactlyOnceWith('timeout');
  });
  test('an older snapshot cannot make evaluated data pending again', () => {
    command();
    receive();
    receive();
    q.onSettle({ serverWrites: 2 }, {});
    q.onSettle({ serverWrites: 1 }, {});
    vi.advanceTimersByTime(ASK_SOON_MS);
    expect(sent).toEqual(['A', '\f']);
  });
});

// PTT's first answer lacks the clear of the command's own Ctrl-L, and a busy page
// takes it in late. Whenever that is, the redraw asked for next has its full time
// to come: it used to be cut off when the command's fixed limit was near.
describe('an answer without its clear, taken in late by a busy page', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  test.each([150, 600, 780, 800, 900, 940, 960, 1100])('at %i ms: the redraw asked for next completes the command', takenInAt => {
    const sent = [], done = vi.fn(), fail = vi.fn();
    let writes = 0, takenIn = 0;
    const q = countedQueue({
      send: k => sent.push(k), serverWrites: () => writes, isCompleteFrame: f => f.full,
      hasPendingServerFrame: () => writes > takenIn
    });
    const settle = (shown, full) => q.onSettle({ ...shown, serverWrites: takenIn = writes }, { full });
    q.enqueue({ keys: '3000\r', kind: 'jump', fullRepaint: true, expect: () => true, onDone: done, onFail: fail });

    vi.advanceTimersByTime(100);
    writes++;
    const late = q.pttShows({ late: true });
    vi.advanceTimersByTime(takenInAt - 100);
    settle(late, false);
    expect(done, 'the screen may be older than the command').not.toHaveBeenCalled();

    vi.advanceTimersByTime(ASK_REDRAW_MS);
    expect(sent).toEqual(['3000\r\f', '\f']);
    vi.advanceTimersByTime(150);
    writes++;
    settle(q.pttShows({ clears: 1 }), true);
    expect(done).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60000);
    expect(sent).toHaveLength(2);
    expect(fail).not.toHaveBeenCalled();
  });
});

function makeQueue() {
  const sent = [];
  const line = new PttLine();
  const q = new CommandQueue({ line, send: k => sent.push(k) });
  return { q, sent, line };
}
// The app's order: PTT's bytes reach the line, then the screen settles.
const settleWith = (q, result) => {
  q._line.noteReceived();
  return q.onSettle({}, { __result: result });
};
const cmd = (keys, over = {}) => ({
  keys,
  kind: "test",
  expect: (snap, facts) => facts.__result,
  ...over,
});

describe("CommandQueue", () => {

  test("holds a command while in flight or queued, and not once a flush dropped it", () => {
    const q = new CommandQueue({ send: () => {} });
    const a = { keys: "A", expect: () => true };
    const b = { keys: "B", expect: () => true };
    q.enqueue(a);
    q.enqueue(b);
    expect(q.holds(a)).toBe(true);
    expect(q.holds(b)).toBe(true);
    q.flushPending();
    expect(q.holds(b)).toBe(false);
    q.onSettle({}, {});
    expect(q.holds(a)).toBe(false);
  });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("sends immediately; a second command waits until the first completes", () => {
    const { q, sent } = makeQueue();
    q.enqueue(cmd("A"));
    q.enqueue(cmd("B"));
    expect(sent).toEqual(["A"]); // serialization: B not sent yet
    expect(q.inFlightKind).toBe("test");

    settleWith(q, false); // half-painted settle → still in flight
    expect(sent).toEqual(["A"]);

    settleWith(q, true); // content predicate satisfied → B goes out
    expect(sent).toEqual(["A", "B"]);
  });

  test("onDone receives the expect result (e.g. edge detection payload)", () => {
    const { q } = makeQueue();
    const done = vi.fn();
    q.enqueue(cmd("A", { onDone: done }));
    settleWith(q, { edge: true });
    expect(done).toHaveBeenCalledWith({ edge: true });
    expect(q.idle).toBe(true);
  });

  test("onSettle 回傳消費結果：done/miss/未消費（reducer 靠它辨識被指令擁有的 settle）", () => {
    const { q } = makeQueue();
    expect(settleWith(q, true)).toBeFalsy(); // 無 in-flight → 未消費

    q.enqueue(cmd("A"));
    expect(settleWith(q, false)).toBeFalsy(); // 半繪，指令仍在線 → 未消費
    expect(settleWith(q, true)).toBe("done"); // 完成幀 → 消費

    q.enqueue(cmd("B", { onFail: vi.fn() }));
    vi.advanceTimersByTime(ASK_REDRAW_MS); // 要了重畫
    expect(settleWith(q, false)).toBe("miss"); // 自己的重畫仍不符 → miss 也算消費
  });

  test("fullRepaint appends \\f to the sent keys (v5 deterministic tail)", () => {
    const { q, sent } = makeQueue();
    q.enqueue(cmd("123\r", { fullRepaint: true }));
    expect(sent).toEqual(["123\r\f"]);
  });

  describe("the three ends of a command", () => {
    let fail, done;
    beforeEach(() => { fail = vi.fn(); done = vi.fn(); });
    const ending = (keys, over) => cmd(keys, { onDone: done, onFail: fail, ...over });

    test("answered: a screen that satisfies expect, however slow PTT is on the way", () => {
      const { q, sent } = makeQueue();
      q.enqueue(ending("A", { fullRepaint: true }));
      vi.advanceTimersByTime(4400);
      expect(settleWith(q, true)).toBe("done");
      vi.advanceTimersByTime(60000);
      expect(done).toHaveBeenCalledOnce();
      expect(fail).not.toHaveBeenCalled();
      expect(sent).toEqual(["A\f"]);
    });

    test("refused: the screen of its own \\f says no, at once and without another key", () => {
      const { q, sent } = makeQueue();
      q.enqueue(ending("A", { fullRepaint: true }));
      q.onSettle({}, { __result: false, kind: "clean-list" });
      expect(fail).toHaveBeenCalledExactlyOnceWith("miss", { __result: false, kind: "clean-list" });
      expect(sent).toEqual(["A\f"]);
      expect(q.idle).toBe(true);
    });

    test("lost: PTT silent for 4.5 s; the next command runs", () => {
      const { q, sent } = makeQueue();
      q.enqueue(ending("A", { fullRepaint: true }));
      q.enqueue(cmd("B"));
      vi.advanceTimersByTime(SILENCE_MS - 1);
      expect(fail).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(fail).toHaveBeenCalledExactlyOnceWith("timeout");
      expect(sent).toEqual(["A\f", "B"]);
    });

    test("bytes that settle nothing keep a command alive", () => {
      const { q, line } = makeQueue();
      q.enqueue(ending("A", { fullRepaint: true }));
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(4000);
        line.noteReceived();
      }
      expect(fail).not.toHaveBeenCalled();
      vi.advanceTimersByTime(SILENCE_MS);
      expect(fail).toHaveBeenCalledWith("timeout");
    });

    test("a PTT that keeps sending something else ends the command at the net", () => {
      const { q } = makeQueue();
      q.enqueue(ending("A", { probe: false }));
      for (let t = 1000; t < STEP_MAX_MS; t += 1000) {
        vi.advanceTimersByTime(1000);
        settleWith(q, false);
      }
      expect(fail).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(fail).toHaveBeenCalledExactlyOnceWith("timeout");
    });

    test("the net grows with a long text, which PTT echoes while it reads it", () => {
      const { q } = makeQueue();
      q.enqueue(ending("x".repeat(10 * 1024), { probe: false }));
      for (let t = 0; t < STEP_MAX_MS + 15000; t += 1000) {
        vi.advanceTimersByTime(1000);
        settleWith(q, false);
      }
      expect(fail).not.toHaveBeenCalled();
    });

    test("an ended command leaves no timer", () => {
      const { q } = makeQueue();
      q.enqueue(ending("A"));
      settleWith(q, true);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("a command without a \\f of its own", () => {
    for (const [askRedrawSoon, ms] of [[false, ASK_REDRAW_MS], [true, ASK_SOON_MS]])
      test(`one redraw is asked for after ${ms} ms of silence, and its screen answers`, () => {
        const { q, sent } = makeQueue();
        const done = vi.fn();
        q.enqueue(cmd("A", { askRedrawSoon, onDone: done }));
        vi.advanceTimersByTime(ms - 1);
        expect(sent).toEqual(["A"]);
        vi.advanceTimersByTime(1);
        expect(sent).toEqual(["A", "\f"]);
        expect(q.inFlightKind).toBe("test"); // still in flight, awaiting the frame
        settleWith(q, { edge: true }); // zero-response board edge, judged by content
        expect(done).toHaveBeenCalledWith({ edge: true });
      });

    test("no screen refuses it before the redraw it asked for", () => {
      const { q } = makeQueue();
      const fail = vi.fn();
      q.enqueue(cmd("A", { onFail: fail }));
      expect(settleWith(q, false)).toBeFalsy();
      vi.advanceTimersByTime(ASK_REDRAW_MS);
      expect(settleWith(q, false)).toBe("miss");
      expect(fail).toHaveBeenCalledExactlyOnceWith("miss", { __result: false });
    });

    test("every byte puts the request off", () => {
      const { q, sent } = makeQueue();
      q.enqueue(cmd("A"));
      vi.advanceTimersByTime(1500);
      settleWith(q, false);
      vi.advanceTimersByTime(1500);
      expect(sent).toEqual(["A"]);
      vi.advanceTimersByTime(500);
      expect(sent).toEqual(["A", "\f"]);
    });

    test("a PTT silent since the keys is given up after 4.5 s in all: the request adds nothing", () => {
      const { q, sent } = makeQueue();
      const fail = vi.fn();
      q.enqueue(cmd("A", { onFail: fail }));
      vi.advanceTimersByTime(SILENCE_MS);
      expect(fail).toHaveBeenCalledWith("timeout");
      expect(sent).toEqual(["A", "\f"]);
    });

    test("probe: false asks for nothing and is never refused", () => {
      const { q, sent } = makeQueue();
      const fail = vi.fn();
      q.enqueue(cmd("A", { probe: false, fullRepaint: true, onFail: fail }));
      expect(settleWith(q, false)).toBeFalsy();
      vi.advanceTimersByTime(SILENCE_MS);
      expect(fail).toHaveBeenCalledExactlyOnceWith("timeout");
      expect(sent).toEqual(["A\f"]);
    });
  });

  test("flush drops in-flight and pending silently; the queue stays usable", () => {
    const { q, sent } = makeQueue();
    const fail = vi.fn();
    q.enqueue(cmd("A", { onFail: fail }));
    q.enqueue(cmd("B", { onFail: fail }));
    q.flush();
    expect(q.idle).toBe(true);
    expect(q.inFlightKind).toBeNull();
    vi.advanceTimersByTime(20000);
    expect(fail).not.toHaveBeenCalled(); // silent: residue absorbed by native mirror
    q.enqueue(cmd("C"));
    expect(sent).toEqual(["A", "C"]);
  });

  test("flushPending 只清未送出命令，in-flight 保持配對（live race：leave expect 吃掉 anchor 落地）", () => {
    // 症狀：T2 前導 flush() 砍掉 in-flight 的 prefetch anchor，其回應仍在線上
    // → 變成無主 settle，直接滿足下一個交易（leave-board）的 expect → 交易
    // 提早完成、真正的回應之後才到。修法＝flushPending：保留 in-flight，新交易
    // 排在它後面（序列化即修復）。
    const { q, sent } = makeQueue();
    const anchorDone = vi.fn();
    const leaveDone = vi.fn();
    q.enqueue(cmd("42\r", { kind: "prefetch-anchor-down", onDone: anchorDone }));
    q.enqueue(cmd("\x1b[6~", { kind: "prefetch-down" }));
    q.flushPending(); // T2 交易前導：只砍未送出的 page 命令
    q.enqueue(cmd("\x1b[D", { kind: "leave-board", onDone: leaveDone }));
    expect(sent).toEqual(["42\r"]); // leave 排隊等 anchor，不得直送
    settleWith(q, true); // anchor 的落地回應：配對給 anchor，不是 leave
    expect(anchorDone).toHaveBeenCalled();
    expect(leaveDone).not.toHaveBeenCalled();
    expect(sent).toEqual(["42\r", "\x1b[D"]); // anchor 完成後 leave 才上線
    settleWith(q, true);
    expect(leaveDone).toHaveBeenCalled();
    expect(q.idle).toBe(true);
  });

  test("flushPendingKind 只砍指定 kind 前綴的 pending（anchor onFail 不得誤殺排隊中的交易）", () => {
    const { q, sent } = makeQueue();
    q.enqueue(cmd("42\r", { kind: "prefetch-anchor-down" }));
    q.enqueue(cmd("\x1b[6~", { kind: "prefetch-down" }));
    q.enqueue(cmd("\x1b[D", { kind: "leave-board" }));
    q.flushPendingKind("prefetch");
    settleWith(q, true); // anchor 完成 → 下一個是 leave（page 已被砍）
    expect(sent).toEqual(["42\r", "\x1b[D"]);
  });

  // onSend / hasKind（2026-09-05，給前景導覽鍵排在背景 prefetch 後面用）。
  test("onSend 在 keys 送出前恰好觸發一次", () => {
    const order = [];
    const q = new CommandQueue({ send: k => order.push("send:" + k) });
    q.enqueue(cmd("A", { kind: "jump-end", onSend: () => order.push("onSend") }));
    expect(order).toEqual(["onSend", "send:A"]);
    settleWith(q, true); // 完成後不得再觸發
    expect(order.filter(o => o === "onSend").length).toBe(1);
  });

  test("排隊中的命令要等到真的送出才 onSend（被 flush 掉的永遠不觸發）", () => {
    const { q } = makeQueue();
    const first = vi.fn();
    const second = vi.fn();
    q.enqueue(cmd("A", { onSend: first }));
    q.enqueue(cmd("B", { onSend: second }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled(); // 還在 pending
    q.flushPending();
    settleWith(q, true); // A 完成，B 已被丟掉
    expect(second).not.toHaveBeenCalled();
  });

  test("hasKind 同時看 in-flight 與 pending（連按去重的判準）", () => {
    const { q } = makeQueue();
    q.enqueue(cmd("A", { kind: "prefetch-down" }));
    q.enqueue(cmd("B", { kind: "jump-end" }));
    expect(q.hasKind("prefetch")).toBe(true); // in-flight
    expect(q.hasKind("jump-")).toBe(true); // pending
    expect(q.hasKind("leave")).toBe(false);
    settleWith(q, true); // prefetch 完成 → jump-end 上線
    expect(q.hasKind("prefetch")).toBe(false);
    expect(q.hasKind("jump-")).toBe(true);
    settleWith(q, true);
    expect(q.hasKind("jump-")).toBe(false);
  });

  test("expedite：前景交易排隊時立刻催 in-flight 的探針，且不提前 finish（配對不破）", () => {
    // 症狀：使用者連按翻頁（背景 prefetch 在線）後馬上按 Enter 開文 → 交易只是
    // 排進 _pending，畫面卻已 frozen＋吞鍵，得等 prefetch 自己要重畫才送出。
    // expedite 提早為 in-flight 的命令要一次重畫 → 立刻送零副作用的 \f
    // （必有回應）→ 幾百毫秒內讓路。刻意不 _finish：配對不破，不產生無主 settle
    // （不變量 7 的 live race）。
    const { q, sent } = makeQueue();
    q.enqueue(cmd("42\r", { kind: "prefetch-anchor-down" }));
    q.enqueue(cmd("100\r", { kind: "open-jump" }));
    q.expedite(250);
    expect(q.inFlightKind).toBe("prefetch-anchor-down"); // 未被提前 finish
    expect(sent).toEqual(["42\r"]);
    vi.advanceTimersByTime(250); // 原本要等 2000
    expect(sent).toEqual(["42\r", "\f"]);
    expect(q.inFlightKind).toBe("prefetch-anchor-down"); // 仍在配對中
    settleWith(q, false); // 探針幀仍不符 → miss → 讓路
    expect(sent).toEqual(["42\r", "\f", "100\r"]);
  });

  test("expedite：已送過探針 / probe:false / 無 in-flight 時皆為 no-op", () => {
    const { q, sent } = makeQueue();
    q.enqueue(cmd("A"));
    vi.advanceTimersByTime(ASK_REDRAW_MS); // 已經要過重畫
    expect(sent).toEqual(["A", "\f"]);
    q.expedite(100);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(["A", "\f"]); // 不重送探針
    q.flush();

    q.enqueue(cmd("B", { probe: false }));
    q.expedite(100);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(["A", "\f", "B"]); // probe:false 不催

    q.flush();
    expect(() => q.expedite(100)).not.toThrow(); // 無 in-flight
  });

  test("flush 對帶 onFlushed 的 in-flight 命令通知（AID active 旗標死鎖）", () => {
    // 症狀：AidNavigation 與 ListSession 共用 queue；list 的 cleanup/切原生會
    // flush()（靜默、不呼叫 onFail）→ in-flight 的 AID 命令被丟掉 → active 永遠
    // 是 true → term_view 吞掉全部鍵盤並一直閃「AID 跳文中」。flush 仍對其他
    // 命令保持靜默，只有 opt-in 的 onFlushed 會被通知。
    const { q } = makeQueue();
    const flushed = vi.fn();
    const fail = vi.fn();
    q.enqueue(cmd("s Gossiping\r", { kind: "aid-board-jump", onFlushed: flushed, onFail: fail }));
    q.enqueue(cmd("#AID\r", { kind: "aid-search", onFlushed: flushed }));
    q.flush();
    expect(flushed).toHaveBeenCalledTimes(1); // 只有 in-flight 那個
    expect(fail).not.toHaveBeenCalled(); // flush 仍不是 onFail
  });

  test("onEvent 診斷時間軸：enqueue → send → probe → fail（debugRecorder 用）", () => {
    const events = [];
    const q = new CommandQueue({
      send: () => {},
      onEvent: (name, info) => events.push([name, info && info.kind]),
    });
    q.enqueue(cmd("A", { kind: "prefetch-anchor-down", onFail: () => {} }));
    vi.advanceTimersByTime(SILENCE_MS); // 要了重畫，PTT 一直沉默 → 放棄
    expect(events).toEqual([
      ["enqueue", "prefetch-anchor-down"],
      ["send", "prefetch-anchor-down"],
      ["probe", "prefetch-anchor-down"],
      ["fail", "prefetch-anchor-down"],
    ]);
  });

  test("onSettle with nothing in flight is a no-op", () => {
    const { q } = makeQueue();
    expect(() => settleWith(q, true)).not.toThrow();
  });

  // onIdle：線路真的空出來的那一刻通知（好讀模式的 deferred 送鍵靠它補送）。
  // 「真的空」= 沒有 in-flight 也沒有 pending，所以必須在 _maybeSendNext 之後判定：
  // open-jump 的 onDone 會接著 enqueue open-enter，那種情況線路根本沒空過。
  describe("onIdle（線路空出來的通知）", () => {
    const makeIdleQueue = () => {
      const sent = [];
      const idle = vi.fn();
      const q = new CommandQueue({ send: k => sent.push(k), onIdle: idle });
      return { q, sent, idle };
    };

    test("done 之後線路空 → 通知一次", () => {
      const { q, idle } = makeIdleQueue();
      q.enqueue(cmd("A"));
      expect(idle).not.toHaveBeenCalled();
      settleWith(q, true);
      expect(idle).toHaveBeenCalledTimes(1);
    });

    test("REGRESSION：onDone 內接續 enqueue（open-jump→open-enter）不算空", () => {
      // 這條是本機制的核心陷阱：通知早一步發出去，好讀就會在下一個指令已經上線
      // 的瞬間補送 → 又被閘門吞掉，等於沒修。
      const { q, idle } = makeIdleQueue();
      q.enqueue(
        cmd("12\r", {
          kind: "open-jump",
          onDone: () => q.enqueue(cmd("\r", { kind: "open-enter" })),
        })
      );
      settleWith(q, true);
      expect(q.inFlightKind).toBe("open-enter");
      expect(idle).not.toHaveBeenCalled();

      settleWith(q, true); // open-enter 也完成 → 這時才真的空
      expect(idle).toHaveBeenCalledTimes(1);
    });

    test("pending 還有指令時不通知（序列化中間不算空）", () => {
      const { q, idle } = makeIdleQueue();
      q.enqueue(cmd("A"));
      q.enqueue(cmd("B"));
      settleWith(q, true); // A 完成 → B 上線
      expect(idle).not.toHaveBeenCalled();
      settleWith(q, true); // B 完成
      expect(idle).toHaveBeenCalledTimes(1);
    });

    test("miss / timeout 失敗收場也通知（線路一樣空了）", () => {
      const miss = makeIdleQueue();
      miss.q.enqueue(cmd("A", { onFail: () => {} }));
      vi.advanceTimersByTime(ASK_REDRAW_MS); // 要了重畫
      settleWith(miss.q, false); // 探針幀仍不符 → miss
      expect(miss.idle).toHaveBeenCalledTimes(1);

      const to = makeIdleQueue();
      to.q.enqueue(cmd("A", { onFail: () => {} }));
      vi.advanceTimersByTime(SILENCE_MS); // PTT 沉默 → timeout
      expect(to.idle).toHaveBeenCalledTimes(1);
    });

    test("flush 也通知（切原生／離板把線路清空）", () => {
      const { q, idle } = makeIdleQueue();
      q.enqueue(cmd("A"));
      q.enqueue(cmd("B"));
      q.flush();
      expect(q.idle).toBe(true);
      expect(idle).toHaveBeenCalledTimes(1);
    });

    test("本來就空的 flush 不通知（避免空轉喚醒）", () => {
      const { q, idle } = makeIdleQueue();
      q.flush();
      expect(idle).not.toHaveBeenCalled();
    });

    test("沒給 onIdle 也不能炸", () => {
      const { q } = makeQueue();
      q.enqueue(cmd("A"));
      expect(() => settleWith(q, true)).not.toThrow();
    });
  });

  // A slow line brings the redraw in pieces: the clear and the first rows can
  // settle before the rest is there.
  describe("isCompleteFrame: only a complete screen refuses", () => {
    let q, sent, line, fail, done;
    beforeEach(() => {
      sent = [];
      fail = vi.fn();
      done = vi.fn();
      line = new PttLine();
      q = new CommandQueue({ line, send: k => sent.push(k), isCompleteFrame: facts => !!facts.__complete });
      q.enqueue(cmd("A", { fullRepaint: true, onDone: done, onFail: fail }));
    });
    const settle = (result, complete) => {
      line.noteReceived();
      return q.onSettle({}, { __result: result, __complete: complete });
    };

    test("a piece of the screen leaves the command in flight; the rest refuses it", () => {
      expect(settle(false, false)).toBeFalsy();
      expect(settle(false, false), "a second piece").toBeFalsy();
      expect(fail).not.toHaveBeenCalled();
      expect(settle(false, true)).toBe("miss");
      expect(fail).toHaveBeenCalledWith("miss", expect.objectContaining({ __complete: true }));
    });

    test("a piece can already be the answer", () => {
      settle(false, false);
      expect(settle(true, false)).toBe("done");
      expect(done).toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();
    });

    test("when nothing follows for a tick, the screen that is there refuses", () => {
      settle(false, false);
      vi.advanceTimersByTime(TICK_MS - 1);
      expect(fail).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(fail).toHaveBeenCalledExactlyOnceWith("miss", { __result: false, __complete: false });
      expect(sent).toEqual(["A\f"]);
    });
  });
  // flushKind：兩種列表好讀（ListSession / BoardListSession）共用同一條佇列，而
  // 「我收攤了」以前一律 flush() 整條。兩個 session 都掛在同一個 screenSettled 上，
  // **同一幀**可能一邊收攤、另一邊剛排好 prefetch ⇒ 整條 flush 會把對方的命令
  // 靜默殺掉（症狀：進板之後文章列表永遠只有一頁）。
  describe("flushKind（限縮版 flush，只清自己的命令）", () => {
    test("在飛的是別人的命令 → 一個都不動", () => {
      const { q, sent } = makeQueue();
      q.enqueue(cmd("A", { kind: "prefetch-down" }));
      q.enqueue(cmd("B", { kind: "prefetch-up" }));
      q.flushKind("brd-");
      expect(q.inFlightKind).toBe("prefetch-down");
      settleWith(q, true);
      expect(sent).toEqual(["A", "B"]); // 排隊中的那條照樣送得出去
    });

    test("在飛的是自己的命令 → 收掉並把別人排隊中的命令接上線", () => {
      const { q, sent } = makeQueue();
      q.enqueue(cmd("A", { kind: "brd-fetch-down" }));
      q.enqueue(cmd("B", { kind: "prefetch-up" }));
      q.flushKind("brd-");
      expect(sent).toEqual(["A", "B"]);
      expect(q.inFlightKind).toBe("prefetch-up");
    });

    test("排隊中只清掉前綴相符的，別人的留著", () => {
      const { q, sent } = makeQueue();
      q.enqueue(cmd("A", { kind: "prefetch-down" }));
      q.enqueue(cmd("B", { kind: "brd-fetch-down" }));
      q.enqueue(cmd("C", { kind: "prefetch-up" }));
      q.flushKind("brd-");
      settleWith(q, true); // A 完成
      expect(sent).toEqual(["A", "C"]); // B 被清掉，C 保留
    });

    test("flush 掉在飛的命令時通知 onFlushed（AidNavigation 那類持有輸入鎖的呼叫端）", () => {
      const { q } = makeQueue();
      const onFlushed = vi.fn();
      q.enqueue(cmd("A", { kind: "brd-leave", onFlushed }));
      q.flushKind("brd-");
      expect(onFlushed).toHaveBeenCalled();
    });
  });
  // An owner leaving its page releases only the commands it queued (#325):
  // the mailbox jump's space over PTT's notice, or a page route's steps, go
  // on through the menu that ended the list.
  describe("flushOwner", () => {
    test("another owner's command in flight stays, and its queue goes on", () => {
      const { q, sent } = makeQueue();
      q.enqueue(cmd("A", { kind: "mail-jump-empty" }));
      q.enqueue(cmd("B", { kind: "prefetch-up", owner: "listSession" }));
      q.enqueue(cmd("C", { kind: "aid-board" }));
      q.flushOwner("listSession");
      expect(q.inFlightKind).toBe("mail-jump-empty");
      settleWith(q, true);
      expect(sent).toEqual(["A", "C"]);
    });

    test("its own command in flight is dropped, with onFlushed, and the next goes out", () => {
      const { q, sent } = makeQueue();
      const onFlushed = vi.fn();
      q.enqueue(cmd("A", { kind: "prefetch-down", owner: "listSession", onFlushed }));
      q.enqueue(cmd("B", { kind: "aid-board" }));
      q.flushOwner("listSession");
      expect(onFlushed).toHaveBeenCalled();
      expect(sent).toEqual(["A", "B"]);
      expect(q.inFlightKind).toBe("aid-board");
    });
  });
  // A settle that only carries screen data received before the command went
  // out (a flushed command's late answer, held back by local repaints) is no
  // answer to it: the aid board jump once took the search results its Back
  // left for the board it asked for, and sent PTT a stray ←.
  test("a settle of data received before the send never answers the command", () => {
    const sent = [];
    let writes = 4;
    const q = new CommandQueue({ send: k => sent.push(k), serverWrites: () => writes });
    const done = vi.fn();
    q.enqueue(cmd("A", { onDone: done }));
    expect(q.onSettle({ serverWrites: 4 }, { __result: true })).toBeFalsy();
    expect(done).not.toHaveBeenCalled();
    expect(q.inFlightKind).toBe("test");
    writes = 5;
    expect(q.onSettle({ serverWrites: 5 }, { __result: true })).toBe("done");
    expect(done).toHaveBeenCalled();
  });

});

// PTT answers every \f with one screen clear and no ordinary key with one, so
// a redraw still on the way when its command ended is known to be owed
// (ptt_line's header).
describe('redraws PTT still owes', () => {
  const SOON = { askRedrawSoon: true };
  let writes, clears, screen, sent, line, q;

  beforeEach(() => {
    vi.useFakeTimers();
    writes = 0;
    clears = 0;
    screen = 'page 2';
    sent = [];
    line = new PttLine({ serverClears: () => clears, screen: () => screen });
    q = new CommandQueue({
      line,
      send: keys => {
        sent.push(keys);
        line.noteSent(keys);
      },
      serverWrites: () => writes,
      isCompleteFrame: facts => !!facts.full,
    });
  });
  afterEach(() => vi.useRealTimers());

  // One settle: the screen PTT shows now, and how many redraws came with it.
  const settle = (shown, redraws = 0) => {
    writes++;
    clears += redraws;
    screen = shown;
    line.noteReceived();
    return q.onSettle({ serverWrites: writes, serverClears: clears }, { shown, full: redraws > 0 });
  };
  // A page key as the lists read it: the page kept is the list's end.
  const pageKey = (from, onDone, onFail) => ({
    ...SOON,
    keys: 'P',
    kind: 'page',
    expect: (s, f) => (f.shown === from ? { edge: true } : { shown: f.shown }),
    onDone,
    onFail,
  });
  // A command whose answer arrives just after it asked for a redraw: it is
  // done, and the redraw is still on the way.
  const leaveOneOwed = () => {
    q.enqueue({ ...SOON, keys: 'A', kind: 'first', expect: (s, f) => f.shown === 'page 2' });
    vi.advanceTimersByTime(250);
    expect(sent).toEqual(['A', '\f']);
    expect(settle('page 2')).toBe('done');
    sent.length = 0;
  };

  test('the owed redraw arrives first: it is not the answer', () => {
    leaveOneOwed();
    const done = vi.fn();
    q.enqueue(pageKey('page 2', done));
    expect(settle('page 2', 1)).toBe(null);
    expect(done).not.toHaveBeenCalled();
    expect(settle('page 1')).toBe('done');
    expect(done).toHaveBeenCalledWith({ shown: 'page 1' });
    expect(sent).toEqual(['P']);
  });

  test('the owed redraw arrives in one frame with the answer: done at once', () => {
    leaveOneOwed();
    const done = vi.fn();
    q.enqueue(pageKey('page 2', done));
    expect(settle('page 1', 1)).toBe('done');
    expect(done).toHaveBeenCalledWith({ shown: 'page 1' });
    expect(sent).toEqual(['P']);
  });

  test('at the real end only the owed redraw arrives: the redraw asked for confirms it', () => {
    leaveOneOwed();
    const done = vi.fn();
    q.enqueue(pageKey('page 2', done));
    expect(settle('page 2', 1)).toBe(null);
    vi.advanceTimersByTime(250);
    expect(sent).toEqual(['P', '\f']);
    expect(settle('page 2', 1)).toBe('done');
    expect(done).toHaveBeenCalledWith({ edge: true });
  });

  test('the first end reading stays one frame when nothing is owed', () => {
    const done = vi.fn();
    q.enqueue(pageKey('page 2', done));
    expect(settle('page 2')).toBe('done');
    expect(done).toHaveBeenCalledWith({ edge: true });
  });

  test('a command with its own redraw waits for that one', () => {
    leaveOneOwed();
    const done = vi.fn();
    // Any list screen satisfies it, the old one included.
    q.enqueue({ ...SOON, keys: 'J', kind: 'jump', fullRepaint: true, expect: () => true, onDone: done });
    expect(sent).toEqual(['J\f']);
    expect(settle('page 2', 1)).toBe(null);
    expect(settle('page 9', 1)).toBe('done');
    expect(done).toHaveBeenCalledOnce();
  });

  test('an owed redraw is no verdict on a command that asked for its own', () => {
    leaveOneOwed();
    const done = vi.fn(), fail = vi.fn();
    q.enqueue({ ...SOON, keys: '\r', kind: 'open', expect: (s, f) => f.shown === 'article', onDone: done, onFail: fail });
    vi.advanceTimersByTime(250);
    expect(settle('page 2', 1)).toBe(null);
    expect(fail).not.toHaveBeenCalled();
    expect(settle('article')).toBe('done');
    expect(done).toHaveBeenCalledOnce();
  });

  test('a flush keeps the debt, and what the owed redraw shows is not known', () => {
    q.enqueue({ ...SOON, keys: 'J', kind: 'jump', fullRepaint: true, expect: (s, f) => f.shown === 'page 9' });
    q.flush();
    const done = vi.fn();
    q.enqueue({ ...SOON, keys: 'L', kind: 'leave', expect: (s, f) => f.shown !== 'page 2', onDone: done });
    // The flushed jump's landing, with its redraw: a new screen, but not L's.
    expect(settle('page 9', 1)).toBe(null);
    expect(done).not.toHaveBeenCalled();
    expect(settle('menu')).toBe('done');
    expect(done).toHaveBeenCalledOnce();
  });

  // Answers held up on the way arrive in one screen: a jump given up, and that
  // of the leave sent meanwhile.
  test('late answers and the command\'s own in one screen: PTT is asked again at once', () => {
    const done = vi.fn();
    q.enqueue({ ...SOON, keys: 'J', kind: 'jump', fullRepaint: true, expect: (s, f) => f.shown === 'page 9' });
    q.enqueue({ keys: 'L', kind: 'leave', expect: (s, f) => f.shown === 'menu', onDone: done });
    vi.advanceTimersByTime(SILENCE_MS);
    expect(sent).toEqual(['J\f', 'L']);
    // It may as well be the jump's late answer, so it is not taken yet.
    expect(settle('menu', 1)).toBe(null);
    expect(sent).toEqual(['J\f', 'L', '\f']);
    expect(settle('menu', 1)).toBe('done');
    expect(done).toHaveBeenCalledOnce();
  });

  test('late answers without the command\'s own: PTT is not asked early', () => {
    const done = vi.fn();
    q.enqueue({ ...SOON, keys: 'J', kind: 'jump', fullRepaint: true, expect: (s, f) => f.shown === 'page 9' });
    q.enqueue({ keys: 'L', kind: 'leave', expect: (s, f) => f.shown === 'menu', onDone: done });
    vi.advanceTimersByTime(SILENCE_MS);
    expect(settle('page 9', 1)).toBe(null);
    vi.advanceTimersByTime(ASK_REDRAW_MS - 1);
    expect(sent).toEqual(['J\f', 'L']);
    expect(settle('menu')).toBe('done');
    expect(done).toHaveBeenCalledOnce();
  });

  test('a command that timed out leaves its redraws owed', () => {
    const fail = vi.fn(), done = vi.fn();
    q.enqueue({ ...pageKey('page 2', null, fail) });
    vi.advanceTimersByTime(SILENCE_MS);
    expect(fail).toHaveBeenCalledWith('timeout');
    q.enqueue({ ...SOON, keys: 'J', kind: 'jump', fullRepaint: true, expect: () => true, onDone: done });
    expect(settle('page 1', 1)).toBe(null);
    expect(settle('page 2', 1)).toBe('done');
    expect(done).toHaveBeenCalledOnce();
  });

  test('a redraw the reader or another module asked for is owed too', () => {
    line.noteSent('x');
    line.noteSent('\f');
    const done = vi.fn();
    q.enqueue(pageKey('page 2', done));
    expect(settle('page 2', 1)).toBe(null);
    expect(settle('page 1')).toBe('done');
    expect(done).toHaveBeenCalledWith({ shown: 'page 1' });
  });

  test('a new connection owes nothing', () => {
    leaveOneOwed();
    line.reset();
    const done = vi.fn();
    q.enqueue(pageKey('page 2', done));
    expect(settle('page 1')).toBe('done');
    expect(done).toHaveBeenCalledWith({ shown: 'page 1' });
  });

  // PTT itself, `rtt` ms away: it reads the keys in order, answers each send
  // once, with one clear a \f, and says nothing to keys that change nothing.
  // `P` pages up (page 1 is the end), `J` jumps back to page 9. `lose` throws
  // away everything in the sends it names, as PTT does with typed-ahead input.
  const connectPtt = (rtt, { page = 9, lose = () => false } = {}) => {
    let at = page;
    screen = 'page ' + at;
    let n = 0;
    q._send = keys => {
      sent.push(keys);
      line.noteSent(keys);
      if (lose(n++, keys)) return;
      const before = at;
      if (keys[0] === 'P') at = Math.max(1, at - 1);
      if (keys[0] === 'J') at = 9;
      const redraws = keys.split('\f').length - 1;
      const shown = 'page ' + at;
      if (redraws || at !== before) setTimeout(() => settle(shown, redraws), rtt);
    };
  };
  // One command, as the lists send it: how it ended, and after how long.
  const run = (key, fullRepaint = false) => {
    const start = Date.now();
    const end = {};
    const finish = how => { end.how = how; end.ms = Date.now() - start; };
    let from;
    q.enqueue({
      ...SOON, keys: key, kind: key, fullRepaint,
      onSend: () => { from = screen; },
      expect: (s, f) => (key === 'J' ? f.shown === 'page 9' : f.shown === from ? { edge: true } : { shown: f.shown }),
      onDone: r => finish(r.edge ? 'edge' : 'done'),
      onFail: finish,
    });
    return end;
  };

  for (const fullRepaint of [false, true]) {
    for (const [what, lose] of [
      ['a redraw request', (n, keys) => n === 1 && keys === '\f'],
      ['a command and its redraw request', n => n < 2],
    ]) {
      test(`${what} PTT threw away: at most one later ${fullRepaint ? 'full redraw' : 'bare'} command waits for another`, () => {
        // The first request goes out at 250 ms, before the answer.
        connectPtt(260, { lose });
        run('P');
        vi.advanceTimersByTime(SILENCE_MS + 1);
        const RTT = 60;
        connectPtt(RTT, { page: Number(screen.slice(5)) });
        const ends = [];
        for (let i = 0; i < 3; i++) {
          ends.push(run('P', fullRepaint));
          vi.advanceTimersByTime(SILENCE_MS - 1);
        }
        expect(ends.map(e => e.how)).toEqual(['done', 'done', 'done']);
        const late = ends.filter(e => e.ms > RTT);
        expect(late.length).toBeLessThanOrEqual(1);
        // One request; two when the lost command's answer may still come.
        const limit = fullRepaint ? ASK_REDRAW_MS : 2 * ASK_SOON_MS;
        for (const e of late) expect(e.ms).toBeLessThanOrEqual(limit + 3 * RTT);
      });
    }
  }

  test('the real end is still confirmed after PTT threw a redraw away', () => {
    connectPtt(260, { page: 3, lose: n => n === 1 });
    run('P');
    vi.advanceTimersByTime(1000);
    connectPtt(60, { page: 2 });
    const ends = [];
    for (let i = 0; i < 3; i++) {
      ends.push(run('P'));
      vi.advanceTimersByTime(1000);
    }
    expect(ends.map(e => e.how)).toEqual(['done', 'edge', 'edge']);
  });

  for (const rtt of [30, 100, 260, 300, 400, 600, 1000, 1500, 3000, 4000]) {
    test(`PTT ${rtt} ms away, commands back to back: each is answered, and no page is read as the end`, () => {
      connectPtt(rtt);
      const hows = [];
      for (let i = 0; i < 12; i++) {
        const end = run(i % 4 === 3 ? 'J' : 'P', i % 4 === 3);
        while (!end.how) vi.advanceTimersByTime(1);
        hows.push(end.how);
      }
      expect(hows).toEqual(Array(12).fill('done'));
      if (rtt <= 100) expect(sent.join('')).toBe('PPPJ\f'.repeat(3));
    });
  }

  // Slower than the silence that ends a command: a debt outlives the command that
  // left it, so it is not dropped when that command gives up.
  test('a redraw later than the command that asked for it is still owed', () => {
    connectPtt(5000);
    const first = run('P');
    vi.advanceTimersByTime(SILENCE_MS);
    expect(first.how).toBe('timeout');
    const second = run('P');
    vi.advanceTimersByTime(20000);
    expect(second.how).toBe('done');
  });

  test('a redraw still owed after 4.5 s of silence is given up', () => {
    leaveOneOwed();
    vi.advanceTimersByTime(SILENCE_MS);
    const done = vi.fn();
    q.enqueue(pageKey('page 2', done));
    expect(settle('page 2')).toBe('done');
    expect(done).toHaveBeenCalledWith({ edge: true });
  });

  test('a clear nobody asked for pays no later redraw', () => {
    settle('login', 1);
    settle('page 2', 1);
    const done = vi.fn();
    q.enqueue({ ...SOON, keys: 'J', kind: 'jump', fullRepaint: true, expect: () => true, onDone: done });
    expect(settle('page 2')).toBe(null);
    expect(settle('page 9', 1)).toBe('done');
    expect(done).toHaveBeenCalledOnce();
  });
});
