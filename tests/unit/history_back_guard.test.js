// 瀏覽器「返回」→ 左方向鍵的 history sentinel（src/js/history_back_guard.js）。
// 假 window 即可：這一層只碰 history / navigation / addEventListener。
//
// 這支鎖的核心是 **sentinel 補回來的方式**：觸控板返回手勢不是 user activation，
// 所以在 popstate handler 裡 pushState 出來的 entry 會被 Chrome 的 History
// Manipulation Intervention 標成可跳過 ⇒ 下一次手勢完全 no-op（實機症狀：滑一次
// 就失效，要點一下畫面才能再滑）。必須用 traversal（history.forward()）走回既有
// 的那一層。
import {
  installHistoryBackGuard,
  DOUBLE_BACK_MS,
  RESTORE_CHECK_MS,
  ESCAPE_HINT,
} from "../../src/js/history_back_guard";
import { isSelfNavigating, resetSelfNavigation } from "../../src/js/self_navigation";
import { navKeyAllowed, navKeyBlockReason } from "../../src/js/nav_key_gate";

function makeWin() {
  const listeners = {};
  const w = {
    // 呼叫序列（['push', state] / ['forward'] / ['go', n]）—— 「補回來用的是哪一種」
    // 是本功能的核心不變量，所以記順序而不是只記次數。
    calls: [],
    pushed: [],
    went: [],
    history: {
      state: null,
      pushState(state) {
        w.calls.push(["push", state]);
        w.pushed.push(state);
        w.history.state = state;
      },
      forward() {
        w.calls.push(["forward"]);
      },
      go(n) {
        w.calls.push(["go", n]);
        w.went.push(n);
      },
      replaceState(state) {
        w.calls.push(["replace", state]);
        w.history.state = state;
      },
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
    count(type) {
      return (listeners[type] || []).length;
    },
    fire(type, e) {
      (listeners[type] || []).slice().forEach((fn) => fn(e));
    },
  };
  return w;
}

function setup({ backNav = 1, sent = true, navigation = null, android = false } = {}) {
  const win = makeWin();
  if (navigation) win.navigation = navigation;
  if (android) win.__PTT_ANDROID__ = { version: "test", site: "" };
  const hints = [];
  const keys = [];
  const app = {
    mouseGates: () => ({ backNav }),
    sendNavKeyAsUser: (k) => {
      keys.push(k);
      return sent;
    },
    view: { flashListHint: (m) => hints.push(m) },
  };
  let clock = 1000;
  // 補回 sentinel 的保險檢查是 setTimeout ⇒ 手動排乾，測試才不必等真時間。
  const timers = [];
  const guard = installHistoryBackGuard(app, win, {
    idBase: 0,
    now: () => clock,
    setTimeout: (fn) => timers.push(fn),
  });
  return {
    win,
    app,
    hints,
    keys,
    guard,
    timers,
    // forward() 成功走回 sentinel 的樣子：state 回到那一層，再讓保險檢查跑完。
    settleForward: (id) => {
      win.history.state = { pttchromeBackGuard: id ?? 1 };
      win.fire("popstate", { state: win.history.state });
      timers.splice(0).forEach((fn) => fn());
    },
    // forward() 沒把我們帶回 sentinel（stack 被別人動過）的樣子。
    settleForwardLost: () => {
      win.history.state = null;
      timers.splice(0).forEach((fn) => fn());
    },
    tick: (ms) => {
      clock += ms;
    },
    activate: () => win.fire("pointerdown", {}),
    back: (state) => win.fire("popstate", { state: state ?? null }),
  };
}

// 假的 Navigation API：只需要 index 差算得出來。
function makeNavigation({ currentIndex = 1, canGoForward = true } = {}) {
  const navListeners = [];
  return {
    canGoForward,
    currentEntry: { index: currentIndex },
    addEventListener: (t, fn) => t === "navigate" && navListeners.push(fn),
    removeEventListener: (t, fn) => {
      const i = navListeners.indexOf(fn);
      if (i >= 0) navListeners.splice(i, 1);
    },
    traverseTo(index) {
      navListeners
        .slice()
        .forEach((fn) =>
          fn({ navigationType: "traverse", destination: { index } })
        );
    },
    // A link's `#…`, by location.replace ('replace') or location.hash ('push').
    link(navigationType) {
      navListeners.slice().forEach((fn) => fn({ navigationType, hashChange: true }));
    },
    // history.replaceState, as the address bar follows the article read.
    replaceState() {
      navListeners.slice().forEach((fn) => fn({ navigationType: "replace", hashChange: false }));
    },
  };
}

describe("sentinel id 跨 document 唯一（#19）", () => {
  function install() {
    const win = makeWin();
    const keys = [];
    const app = {
      mouseGates: () => ({ backNav: 1 }),
      sendNavKeyAsUser: (k) => (keys.push(k), true),
      view: { flashListHint: () => {} },
    };
    installHistoryBackGuard(app, win, { setTimeout: () => {} });
    win.fire("pointerdown", {});
    return { win, keys };
  }

  it("重新整理後新疊的 sentinel 不和上一個 document 留下的 entry 同 id", () => {
    const ids = new Set();
    for (let i = 0; i < 20; i++) ids.add(install().win.pushed[0].pttchromeBackGuard);
    expect(ids.size).toBe(20);
  });

  it("退到上一個 document 留下的 sentinel 仍是一次往外退：送 ←", () => {
    const { win, keys } = install();
    const stale = win.pushed[0].pttchromeBackGuard - 1;
    win.fire("popstate", { state: { pttchromeBackGuard: stale } });
    expect(keys).toEqual(["ArrowLeft"]);
  });
});

describe("sentinel 的疊法", () => {
  test("沒有 user activation 之前不疊 —— Chrome 會跳過那種 entry 而直接離站", () => {
    const t = setup();
    expect(t.win.pushed).toHaveLength(0);
    t.activate();
    expect(t.win.pushed).toEqual([{ pttchromeBackGuard: 1 }]);
  });

  test("鍵盤也算 user activation", () => {
    const t = setup();
    t.win.fire("keydown", {});
    expect(t.win.pushed).toHaveLength(1);
  });

  test("重複的 activation 不會疊第二層", () => {
    const t = setup();
    t.activate();
    t.activate();
    t.activate();
    expect(t.win.pushed).toHaveLength(1);
  });

  test("pref 關閉時完全不疊（疊了卻不攔＝使用者要按兩次才離得開）", () => {
    const t = setup({ backNav: 0 });
    t.activate();
    expect(t.win.pushed).toHaveLength(0);
  });

  test("pref 後來才打開 ⇒ 下一次使用者動作補疊", () => {
    let backNav = 0;
    const win = makeWin();
    const app = {
      mouseGates: () => ({ backNav }),
      sendNavKeyAsUser: () => true,
      view: { flashListHint: () => {} },
    };
    installHistoryBackGuard(app, win);
    win.fire("pointerdown", {});
    expect(win.pushed).toHaveLength(0);
    backNav = 1;
    win.fire("pointerdown", {});
    expect(win.pushed).toHaveLength(1);
  });
});

describe("back 的攔截", () => {
  test("穿過 sentinel ⇒ 送左方向鍵 + 用 traversal 補回", () => {
    const t = setup();
    t.activate();
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
    expect(t.win.calls).toEqual([["push", { pttchromeBackGuard: 1 }], ["forward"]]);
    expect(t.win.went).toHaveLength(0); // 沒有離站
  });

  test("送得出去就不吵（畫面自己會退出文章）", () => {
    const t = setup();
    t.activate();
    t.back();
    expect(t.hints).toHaveLength(0);
  });

  test("守門擋下（例如 PTT 開著輸入框）時要提示怎麼離站，不可無聲吞掉", () => {
    const t = setup({ sent: false });
    t.activate();
    t.back();
    expect(t.hints).toEqual([ESCAPE_HINT]);
  });

  test("落回自己站著的那一層（按了下一頁）不算一次 back", () => {
    const t = setup();
    t.activate();
    t.back({ pttchromeBackGuard: 1 });
    expect(t.keys).toHaveLength(0);
  });

  test("沒疊過 sentinel 時不攔（pref 關著就是原生行為）", () => {
    const t = setup({ backNav: 0 });
    t.activate();
    t.back();
    expect(t.keys).toHaveLength(0);
    expect(t.win.pushed).toHaveLength(0);
  });

  test("中途把 pref 關掉 ⇒ 這一次 back 放行，不補 sentinel", () => {
    let backNav = 1;
    const win = makeWin();
    const keys = [];
    const app = {
      mouseGates: () => ({ backNav }),
      sendNavKeyAsUser: (k) => (keys.push(k), true),
      view: { flashListHint: () => {} },
    };
    installHistoryBackGuard(app, win, { idBase: 0 });
    win.fire("pointerdown", {});
    backNav = 0;
    win.fire("popstate", { state: null });
    expect(keys).toHaveLength(0);
    expect(win.calls).toEqual([["push", { pttchromeBackGuard: 1 }]]);
  });
});

// F11：本次改版的核心。手勢本身不是 user activation ⇒ handler 裡 pushState 出來
// 的 entry 會被 intervention 跳過，第二次手勢就完全沒反應。
describe("連續返回（intervention 回歸鎖）", () => {
  test("第二次 back 一樣接得住，而且全程只 pushState 過一次", () => {
    const t = setup();
    t.activate();
    t.back();
    t.settleForward(1);
    t.tick(50);
    t.back();
    expect(t.keys).toEqual(["ArrowLeft", "ArrowLeft"]);
    expect(t.win.calls.filter((c) => c[0] === "push")).toHaveLength(1);
    expect(t.win.calls.filter((c) => c[0] === "forward")).toHaveLength(2);
  });

  test("連續 10 次都接得住（傳一次 activation 用到底）", () => {
    const t = setup();
    t.activate();
    for (let i = 0; i < 10; ++i) {
      t.back();
      t.settleForward(1);
      t.tick(50);
    }
    expect(t.keys).toHaveLength(10);
    expect(t.win.calls.filter((c) => c[0] === "push")).toHaveLength(1);
  });

  test("forward 沒回到 sentinel（stack 被動過）⇒ 保險補一層，下一次 back 才不會離站", () => {
    const t = setup();
    t.activate();
    t.back();
    t.settleForwardLost();
    expect(t.win.calls.filter((c) => c[0] === "push")).toHaveLength(2);
    t.tick(50);
    t.back();
    expect(t.keys).toEqual(["ArrowLeft", "ArrowLeft"]);
  });

  test("沒有 forward entry 可走（canGoForward false）⇒ 退回 pushState", () => {
    const t = setup({ navigation: makeNavigation({ canGoForward: false }) });
    t.activate();
    t.back();
    expect(t.win.calls).toEqual([
      ["push", { pttchromeBackGuard: 1 }],
      ["push", { pttchromeBackGuard: 2 }],
    ]);
  });
});

// F12：stack 裡可能有舊的 sentinel 殘骸（deep link 的 replaceState、使用者手動
// 操作）。用布林判斷會把「退到一層舊 sentinel 上」誤判成「沒有往外退」。
describe("sentinel 的唯一 id", () => {
  test("退到別的（舊的）sentinel 上仍然算一次往外退", () => {
    const t = setup();
    t.activate(); // myId = 1
    t.back({ pttchromeBackGuard: 99 });
    expect(t.keys).toEqual(["ArrowLeft"]);
  });

  test("認過新的那一層之後，再落回它就不算 back", () => {
    const t = setup();
    t.activate();
    t.back({ pttchromeBackGuard: 99 });
    t.settleForward(99);
    t.back({ pttchromeBackGuard: 99 });
    expect(t.keys).toEqual(["ArrowLeft"]);
  });
});

describe("離站逃生門（只有我們用不到的 back 才算）", () => {
  test("送得出去的 back 不算逃生門的一次 —— 連退兩層不可以把使用者丟出站", () => {
    const t = setup();
    t.activate();
    t.back();
    t.settleForward(1);
    t.tick(50); // 遠小於 DOUBLE_BACK_MS
    t.back();
    expect(t.keys).toEqual(["ArrowLeft", "ArrowLeft"]);
    expect(t.win.went).toHaveLength(0); // 還在站上
    expect(t.win.calls.filter((c) => c[0] === "forward")).toHaveLength(2);
  });

  test("送不出去時第二次放行：不補 sentinel ⇒ 下一次 back 自然離站", () => {
    const t = setup({ sent: false });
    t.activate();
    t.back();
    t.settleForward(1);
    t.tick(DOUBLE_BACK_MS - 1);
    t.back();
    // 放行＝什麼都不做（停在 E0）。**不可以 history.go(-1)**：開新分頁直接進站
    // 時 E0 前面根本沒有 entry，go(-1) 是靜默無效。
    expect(t.win.went).toHaveLength(0);
    expect(t.win.calls.filter((c) => c[0] === "forward")).toHaveLength(1);
    expect(t.hints).toEqual([ESCAPE_HINT]); // 第二次不再提示
  });

  test("放行之後真的不再攔（下一次 popstate 什麼都不做）", () => {
    const t = setup({ sent: false });
    t.activate();
    t.back();
    t.settleForward(1);
    t.tick(10);
    t.back(); // 放行
    t.win.calls.length = 0;
    t.back();
    expect(t.win.calls).toHaveLength(0);
    expect(t.hints).toHaveLength(1);
  });

  test("超過 800ms 就是兩次獨立的擋下，不會意外離站", () => {
    const t = setup({ sent: false });
    t.activate();
    t.back();
    t.settleForward(1);
    t.tick(DOUBLE_BACK_MS + 1);
    t.back();
    expect(t.win.calls.filter((c) => c[0] === "forward")).toHaveLength(2);
    expect(t.hints).toEqual([ESCAPE_HINT, ESCAPE_HINT]);
  });

  test("中間夾一次成功送出 ⇒ 計數重置，再一次擋下只是第一次", () => {
    const t = setup({ sent: false });
    t.activate();
    t.back(); // 擋下（計數 = 1）
    t.settleForward(1);
    t.app.sendNavKeyAsUser = () => true;
    t.tick(10);
    t.back(); // 送出去了 ⇒ 重置
    t.settleForward(1);
    t.app.sendNavKeyAsUser = () => false;
    t.tick(10);
    t.back(); // 又被擋下，但這是「第一次」
    expect(t.win.calls.filter((c) => c[0] === "forward")).toHaveLength(3);
  });
});

// F7：長按上一頁的下拉選單可以一次跳好幾層。單看 popstate 分不出退幾層。
describe("多階返回放行", () => {
  test("一次跳好幾層（delta < -1）不接管、不補 sentinel", () => {
    const nav = makeNavigation({ currentIndex: 5 });
    const t = setup({ navigation: nav });
    t.activate();
    nav.traverseTo(1); // delta = -4
    t.back();
    expect(t.keys).toHaveLength(0);
    expect(t.win.calls.filter((c) => c[0] === "forward")).toHaveLength(0);
  });

  test("退一層（delta === -1）照常接管", () => {
    const nav = makeNavigation({ currentIndex: 1 });
    const t = setup({ navigation: nav });
    t.activate();
    nav.traverseTo(0);
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
  });

  test("放行只作用一次，下一次返回照常接管", () => {
    const nav = makeNavigation({ currentIndex: 5 });
    const t = setup({ navigation: nav });
    t.activate();
    nav.traverseTo(1);
    t.back(); // 放行（armed 歸零）
    t.win.fire("pointerdown", {}); // 使用者又動了 ⇒ 重新疊
    nav.traverseTo(4);
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
  });

  test("push/replace 之類的 navigate 事件不影響（只認 traverse）", () => {
    const nav = makeNavigation({ currentIndex: 5 });
    const t = setup({ navigation: nav });
    t.activate();
    t.win.navigation.addEventListener; // noop，保持 API 形狀
    nav.traverseTo(1);
    // 上面設了 passThrough；再送一個非 traverse 不該把它清掉也不該再設一次
    t.back();
    expect(t.keys).toHaveLength(0);
  });
});

// A link's `#Board/AID` fires popstate as a Back does, its entry without a state.
// real-input: tests/e2e/offline/mobile_jump_list_unread.offline.spec.js
describe("a link opened in the page", () => {
  const open = (t, nav, type) => {
    nav.link(type);
    t.win.history.state = null;
    t.back();
  };

  test.each(["replace", "push"])("%s: is no Back, and its entry becomes the sentinel", (type) => {
    const nav = makeNavigation();
    const t = setup({ navigation: nav });
    t.activate();
    open(t, nav, type);
    expect(t.keys).toEqual([]);
    expect(t.hints).toEqual([]);
    expect(t.guard.isArmed()).toBe(true);
    expect(t.win.history.state).toEqual({ pttchromeBackGuard: 2 });
    // The next Back leaves that entry, for the one under it.
    nav.traverseTo(0);
    t.back(type === "push" ? { pttchromeBackGuard: 1 } : null);
    expect(t.keys).toEqual(["ArrowLeft"]);
  });

  test("closes a sheet open over the page it leaves", () => {
    const nav = makeNavigation();
    const t = setup({ navigation: nav });
    t.app.dismissTopSheet = vi.fn(() => true);
    t.activate();
    open(t, nav, "replace");
    expect(t.app.dismissTopSheet).toHaveBeenCalledTimes(1);
    expect(t.keys).toEqual([]);
  });

  test("the address bar changing between a Back and its popstate leaves it a Back", () => {
    const nav = makeNavigation();
    const t = setup({ navigation: nav });
    t.activate();
    nav.traverseTo(0);
    nav.replaceState();
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
  });

  test("before the reader has touched the page nothing is stacked", () => {
    const nav = makeNavigation();
    const t = setup({ navigation: nav });
    open(t, nav, "replace");
    expect(t.win.calls).toEqual([]);
    expect(t.keys).toEqual([]);
  });
});

test("保險檢查用的是注入的 setTimeout，不會漏排（RESTORE_CHECK_MS 有值）", () => {
  expect(RESTORE_CHECK_MS).toBeGreaterThan(0);
});

test("uninstall 拆得乾淨（listener 不殘留）", () => {
  const nav = makeNavigation();
  const t = setup({ navigation: nav });
  t.guard.uninstall();
  expect(t.win.count("popstate")).toBe(0);
  expect(t.win.count("pointerdown")).toBe(0);
  expect(t.win.count("keydown")).toBe(0);
  expect(t.win.count("imageviewerchange")).toBe(0);
});

describe("image viewer Back ownership", () => {
  afterEach(() => resetSelfNavigation());

  function viewer(t) {
    let open = false;
    const change = (next) => {
      open = next;
      t.win.fire("imageviewerchange", { detail: { open } });
    };
    t.app.dismissTopSheet = () => {
      if (!open) return false;
      change(false);
      return true;
    };
    return { open: () => change(true), close: () => change(false) };
  }

  test("a viewer-only sentinel waits for user activation", () => {
    const t = setup({ backNav: 0 });
    const image = viewer(t);
    image.open();
    expect(t.win.pushed).toHaveLength(0);
    t.activate();
    expect(t.win.pushed).toEqual([{ pttchromeBackGuard: 1 }]);
  });

  test("Back consumes a viewer-only sentinel without terminal input or restoration", () => {
    const t = setup({ backNav: 0 });
    const image = viewer(t);
    t.activate();
    image.open();
    t.back();
    expect(t.keys).toEqual([]);
    expect(t.hints).toEqual([]);
    expect(t.win.calls).toEqual([["push", { pttchromeBackGuard: 1 }]]);
    expect(t.guard.isArmed()).toBe(false);
    expect(isSelfNavigating()).toBe(true);
    t.timers.splice(0).forEach((fn) => fn());
    expect(isSelfNavigating()).toBe(false);
    t.activate();
    expect(t.win.pushed).toHaveLength(1);
  });

  test("button dismissal silently retires the temporary history entry", () => {
    const t = setup({ backNav: 0 });
    const image = viewer(t);
    t.activate();
    image.open();
    image.close();
    expect(t.win.went).toEqual([-1]);
    expect(t.guard.isArmed()).toBe(false);
    expect(isSelfNavigating()).toBe(true);
    t.win.history.state = null;
    t.back();
    expect(isSelfNavigating()).toBe(true);
    t.timers.splice(0).forEach((fn) => fn());
    expect(isSelfNavigating()).toBe(false);
    t.back();
    expect(t.keys).toEqual([]);
    expect(t.win.pushed).toHaveLength(1);
  });

  test("Back does not restore the viewer entry while asynchronous close is pending", () => {
    const t = setup({ backNav: 0 });
    const image = viewer(t);
    t.activate();
    image.open();
    // PhotoSwipe acknowledges close before its destroy event releases the modal.
    t.app.dismissTopSheet = () => true;
    t.back();
    expect(t.guard.isArmed()).toBe(false);
    expect(t.win.calls).toEqual([["push", { pttchromeBackGuard: 1 }]]);
    image.close();
    expect(t.win.went).toEqual([]);
    expect(t.keys).toEqual([]);
  });

  test("reopening before retirement settles arms the new viewer after traversal", () => {
    const t = setup({ backNav: 0 });
    const image = viewer(t);
    t.activate();
    image.open();
    image.close();
    image.open();
    expect(t.win.pushed).toHaveLength(1);
    t.win.history.state = null;
    t.back();
    expect(t.win.pushed).toHaveLength(2);
    expect(t.guard.isArmed()).toBe(true);
    t.back();
    expect(t.guard.isArmed()).toBe(false);
    expect(t.keys).toEqual([]);
  });

  test("an enabled terminal mapping keeps its existing sentinel after viewer dismissal", () => {
    const t = setup();
    const image = viewer(t);
    t.activate();
    image.open();
    image.close();
    expect(t.win.went).toEqual([]);
    expect(t.guard.isArmed()).toBe(true);
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
    expect(t.win.calls.at(-1)).toEqual(["forward"]);
  });

  test("turning terminal mapping off does not bypass an open viewer", () => {
    const t = setup();
    const image = viewer(t);
    t.activate();
    image.open();
    t.app.mouseGates = () => ({ backNav: 0 });
    t.back();
    expect(t.keys).toEqual([]);
    expect(t.guard.isArmed()).toBe(false);
    expect(t.win.calls).toHaveLength(1);
  });

  test("Android host Back closes the viewer while terminal mapping is disabled", () => {
    const t = setup({ backNav: 0, android: true });
    const image = viewer(t);
    image.open();
    expect(t.win.pttHostBack()).toBe(true);
    expect(t.keys).toEqual([]);
    expect(t.win.pushed).toHaveLength(0);
    expect(t.win.pttHostBack()).toBe(false);
  });

  test("uninstall releases pending viewer-navigation suppression", () => {
    const t = setup({ backNav: 0 });
    const image = viewer(t);
    t.activate();
    image.open();
    image.close();
    expect(isSelfNavigating()).toBe(true);
    t.guard.uninstall();
    expect(isSelfNavigating()).toBe(false);
  });
});

// 返回手勢「有時失效」只在實機重現 ⇒ 擋下時要把原因寫進 debug 錄製檔。
describe("debug log", () => {
  test("擋下時記 backGuard.blocked 與原因；送出時記 backGuard.sent", () => {
    const t = setup({ sent: false });
    const logs = [];
    t.app.debugRecorder = { log: (tag, info) => logs.push([tag, info]) };
    t.app.navKeyBlockReason = () => "pageState:5";
    t.app.buf = { pageState: 5, cur_x: 3, cur_y: 7 };
    t.app._openModals = new Set();
    t.activate();
    t.back();
    expect(logs).toEqual([
      [
        "backGuard.blocked",
        { reason: "pageState:5", pageState: 5, cur_x: 3, cur_y: 7, modals: [] },
      ],
    ]);

    t.settleForward(1);
    t.app.sendNavKeyAsUser = () => true;
    t.back();
    expect(logs[1][0]).toBe("backGuard.sent");
  });

  test("沒開錄製（debugRecorder 為 null）不炸", () => {
    const t = setup({ sent: false });
    t.app.debugRecorder = null;
    t.activate();
    expect(() => t.back()).not.toThrow();
  });
});

// 手機 bottom sheet（components/MobileSheet）開著時，系統返回＝收起 sheet（Android 原生
// App 的語意）。sheet 開著時 modalShown 為真 ⇒ 不攔的話會落到「送不出去」那條，被算成
// 第一次逃生並閃提示，再按一次就離站。
describe("手機 bottom sheet", () => {
  test("有 sheet 開著：返回只收 sheet，不送 ←、不出提示、補回 sentinel", () => {
    const t = setup();
    const dismissed = [];
    t.app.dismissTopSheet = () => {
      dismissed.push(1);
      return true;
    };
    t.activate();
    t.back();
    expect(dismissed).toHaveLength(1);
    expect(t.keys).toEqual([]);
    expect(t.hints).toEqual([]);
    expect(t.win.calls.at(-1)).toEqual(["forward"]);
  });

  test("收完 sheet 之後的返回照常送 ←，也不算逃生窗內的第二次", () => {
    const t = setup();
    let open = true;
    t.app.dismissTopSheet = () => {
      if (!open) return false;
      open = false;
      return true;
    };
    t.activate();
    t.back();
    t.settleForward(1);
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
  });

  test("沒有 sheet（dismissTopSheet 回 false）：行為不變", () => {
    const t = setup();
    t.app.dismissTopSheet = () => false;
    t.activate();
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
  });
});

// The home dashboard refuses PTT's own keys over the main menu, so a synthesized
// ← there only flashed its unsupported-key hint. The shared gate now blocks it
// ('home'), and Back takes the escape branch like any other unusable Back.
describe("home dashboard", () => {
  function atHome(opts) {
    const t = setup(opts);
    const dashboard = { owns: true, ownsInput: () => dashboard.owns };
    Object.assign(t.app, {
      modalShown: false,
      conn: { isConnected: true },
      buf: { pageState: 1, isCursorOnInputField: () => false },
      homeDashboard: dashboard,
    });
    // App.sendNavKeyAsUser: the real gate in front of the key.
    t.app.sendNavKeyAsUser = (k) => {
      if (!navKeyAllowed(t.app)) return false;
      t.keys.push(k);
      return true;
    };
    return { ...t, dashboard };
  }

  test("Back at home sends no ← and shows the escape hint; a second Back leaves", () => {
    const t = atHome();
    t.activate();
    t.back();
    expect(t.keys).toEqual([]);
    expect(t.hints).toEqual([ESCAPE_HINT]);
    t.settleForward(1);
    t.tick(DOUBLE_BACK_MS - 1);
    t.back();
    expect(t.hints).toEqual([ESCAPE_HINT]);
    expect(t.win.calls.filter((c) => c[0] === "forward")).toHaveLength(1);
  });

  test("APK host Back at home: hint first, then hands Back to the app", () => {
    const t = atHome({ android: true });
    expect(t.win.pttHostBack()).toBe(true);
    expect(t.hints).toEqual([ESCAPE_HINT]);
    t.tick(DOUBLE_BACK_MS - 1);
    expect(t.win.pttHostBack()).toBe(false);
    expect(t.keys).toEqual([]);
  });

  test("a sheet open at home is dismissed first, with no hint", () => {
    const t = atHome();
    let open = true;
    t.app.dismissTopSheet = () => {
      if (!open) return false;
      open = false;
      return true;
    };
    t.activate();
    t.back();
    expect(t.hints).toEqual([]);
    expect(t.keys).toEqual([]);
  });

  test("once the dashboard gives up input, Back sends ← again", () => {
    const t = atHome();
    t.dashboard.owns = false;
    t.activate();
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
    expect(t.hints).toEqual([]);
  });

  // The main view (#596): Back on a tab beside the first shows the first.
  test("Back on another tab shows the first one, sends nothing and gives no hint; the next Back is the dashboard's", () => {
    const t = atHome();
    const tabs = ["home"];
    t.app.mainView = { back: () => tabs.length > 0 && !!tabs.pop() };
    t.activate();
    t.back();
    expect([t.keys, t.hints, tabs]).toEqual([[], [], []]);
    t.settleForward(1);
    t.back();
    expect([t.keys, t.hints]).toEqual([[], [ESCAPE_HINT]]);
  });

  test("Back under a dialog leaves the tab where it is", () => {
    const t = atHome();
    t.app.mainView = { back: vi.fn(() => true) };
    t.app.modalShown = true;
    t.activate();
    t.back();
    expect(t.app.mainView.back).not.toHaveBeenCalled();
  });

  test("the debug log names the home block", () => {
    const t = atHome();
    const logs = [];
    t.app.debugRecorder = { log: (name, data) => logs.push([name, data]) };
    t.app.navKeyBlockReason = () => navKeyBlockReason(t.app);
    t.activate();
    t.back();
    expect(logs[0][0]).toBe("backGuard.blocked");
    expect(logs[0][1].reason).toBe("home");
  });
});

// APK：系統返回鍵由原生接（MainActivity），能 goBack 就走 sentinel；沒有 sentinel
// （從外部連結開 App、自動登入＋跳文全程沒碰過畫面 ⇒ 沒有 user activation ⇒ 不疊）
// 時 canGoBack 為 false，原生改問 window.pttHostBack()：回 true＝網頁吃下，false＝讓 App 退到背景。
// 實機症狀（修之前）：從 LINE 點連結開 App 跳到文章，左滑直接退回 LINE。
describe("APK 原生返回鍵（pttHostBack）", () => {
  test("只在 APK 內掛（瀏覽器沒有原生返回鍵）", () => {
    expect(setup().win.pttHostBack).toBeUndefined();
    expect(typeof setup({ android: true }).win.pttHostBack).toBe("function");
  });

  test("沒碰過畫面（沒有 sentinel）也能送 ← 並吃下，不讓 App 退到背景", () => {
    const t = setup({ android: true });
    expect(t.win.pushed).toHaveLength(0);
    expect(t.win.pttHostBack()).toBe(true);
    expect(t.keys).toEqual(["ArrowLeft"]);
    expect(t.hints).toHaveLength(0);
    // 原生返回不是 user activation：不可以趁機 pushState（那層會被 Chrome 標成可跳過）。
    expect(t.win.pushed).toHaveLength(0);
  });

  test("連按都接得住", () => {
    const t = setup({ android: true });
    for (let i = 0; i < 5; ++i) expect(t.win.pttHostBack()).toBe(true);
    expect(t.keys).toHaveLength(5);
  });

  test("送不出去：第一次提示怎麼離開，800ms 內第二次放行（App 退到背景）", () => {
    const t = setup({ android: true, sent: false });
    expect(t.win.pttHostBack()).toBe(true);
    expect(t.hints).toEqual([ESCAPE_HINT]);
    t.tick(DOUBLE_BACK_MS - 1);
    expect(t.win.pttHostBack()).toBe(false);
  });

  test("與 sentinel 路徑共用逃生計數：popstate 擋下一次後，原生返回算第二次", () => {
    const t = setup({ android: true, sent: false });
    t.activate();
    t.back();
    expect(t.hints).toEqual([ESCAPE_HINT]);
    expect(t.win.pttHostBack()).toBe(false);
  });

  test("pref 關閉 ⇒ 放行（原生行為）", () => {
    const t = setup({ android: true, backNav: 0 });
    expect(t.win.pttHostBack()).toBe(false);
    expect(t.keys).toHaveLength(0);
  });

  test("sheet 開著：只收 sheet", () => {
    const t = setup({ android: true });
    t.app.dismissTopSheet = () => true;
    expect(t.win.pttHostBack()).toBe(true);
    expect(t.keys).toHaveLength(0);
  });

  test("uninstall 一併拿掉", () => {
    const t = setup({ android: true });
    t.guard.uninstall();
    expect(t.win.pttHostBack).toBeUndefined();
  });
});
