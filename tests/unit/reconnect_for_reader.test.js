// @unit-env browser
// Closing the connection alert (×) only puts it away (#469). The connection
// stays closed until the reader does something that needs PTT: then it
// reconnects once, the action is consumed (never replayed after the login),
// and nothing the app sends on its own reconnects.
// real-input: tests/e2e/offline/mobile_alert_close.offline.spec.js
import { App } from "../../src/js/pttchrome";
import { TermView } from "../../src/js/term_view";
import { ScreenRefresh } from "../../src/js/screen_refresh";
import { NavigationStack } from "../../src/js/navigation_stack";
import { PAGE } from "../../src/js/page_stack";
import { ADDRESS } from "../../src/js/page_address";
import { setupI18n, i18n } from "../../src/js/i18n";
import { stopLocal } from "../../src/js/stack_layer";

beforeAll(() => setupI18n());
afterEach(() => vi.restoreAllMocks());

const URL = "wsstelnet://ws.ptt.cc/bbs";

// An App whose connection closed and whose alert shows. `connect` stands in
// for the real one: it starts a connection (connectState 0).
function disconnectedApp() {
  const app = Object.create(App.prototype);
  app.connectState = 2;
  app.alertClosedOffline = false;
  app.connectedUrl = { url: URL };
  app.conn = { isConnected: false, send: vi.fn(), sendUserKey: vi.fn(), convSendUserKey: vi.fn() };
  app.connect = vi.fn(function () {
    this.connectState = 0;
  });
  return app;
}

describe("the alert's close and the reader's next action", () => {
  test("× closes the alert and does not reconnect", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    expect(app.connect).not.toHaveBeenCalled();
    expect(app.connectState).toBe(2);
  });

  test("Reconnect (the button and Enter) connects to the same site", () => {
    const app = disconnectedApp();
    app.reconnect();
    expect(app.connect).toHaveBeenCalledWith(URL);
  });

  test("after ×, the reader's action reconnects once and is consumed", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    expect(app.reconnectForReader()).toBe(true);
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(app.connect).toHaveBeenCalledWith(URL);
  });

  test("a reconnect under way is not started twice; later actions are consumed too", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    app.reconnectForReader();
    expect(app.connectState).toBe(0);
    expect(app.reconnectForReader()).toBe(true);
    expect(app.reconnectForReader()).toBe(true);
    expect(app.connect).toHaveBeenCalledTimes(1);
  });

  test("while the alert shows (not closed), nothing reconnects here", () => {
    const app = disconnectedApp();
    expect(app.reconnectForReader()).toBe(false);
    expect(app.connect).not.toHaveBeenCalled();
  });

  test("× during a connection under way arms nothing", () => {
    const app = disconnectedApp();
    app.connectState = 0;
    app.closeConnectionAlert();
    app.connectState = 2;
    expect(app.reconnectForReader()).toBe(false);
  });

  test("a successful connection ends it: the next disconnect starts over", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    app.reconnectForReader();
    Object.assign(app, {
      conn: { isConnected: false },
      view: { setConn: vi.fn(), resetSelfId: vi.fn() },
      buf: { resetTerminalModes: vi.fn() },
      commandQueue: { forgetOwedRedraws: vi.fn() },
      updateTabIcon: vi.fn(),
      autoLogin: { start: vi.fn() },
    });
    app.onConnect();
    app.timerEverySec.cancel();
    expect(app.commandQueue.forgetOwedRedraws).toHaveBeenCalledOnce();
    expect(app.connectState).toBe(1);
    expect(app.reconnectForReader()).toBe(false);
    app.connectState = 2;
    expect(app.reconnectForReader()).toBe(false);
    expect(app.connect).toHaveBeenCalledTimes(1);
  });
});

describe("machine sends never reconnect", () => {
  test("the machine byte exit and the bytes sent through the view do not", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    expect(app.sendMachineBytes("\x1b[6~")).toBe(false);
    // The help menu and the agent tools send through view._send, not the
    // keyboard's own sends.
    const view = Object.create(TermView.prototype);
    view.bbscore = app;
    view.conn = app.conn;
    view._send("q");
    view._convSend("text");
    expect(app.connect).not.toHaveBeenCalled();
  });
});

describe("reader entries", () => {
  test("a key typed for PTT reconnects instead of being sent", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    const view = Object.create(TermView.prototype);
    view.bbscore = app;
    view.conn = app.conn;
    view._sendTypedKey("\r");
    view._sendTypedKey("j");
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(app.conn.sendUserKey).not.toHaveBeenCalled();
  });

  test("a key typed while the alert was never closed goes its usual way", () => {
    const app = disconnectedApp();
    const view = Object.create(TermView.prototype);
    view.bbscore = app;
    view.conn = app.conn;
    view._sendTypedKey("j");
    expect(app.connect).not.toHaveBeenCalled();
    expect(app.conn.sendUserKey).toHaveBeenCalledWith("j");
  });

  test("a terminal tap that would send a key reconnects; a tap that sends nothing does not", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    app.buf = { mouseAction: "none" };
    const tap = { preventDefault: vi.fn() };
    app.onMouse_click(tap);
    expect(app.connect).not.toHaveBeenCalled();
    app.buf.mouseAction = "enter";
    app.onMouse_click(tap);
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(tap.preventDefault).toHaveBeenCalled();
  });

  test("a function-key button reconnects instead of sending", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    app.modalShown = false;
    app.view = { _send: vi.fn(), flashListHint: vi.fn() };
    app.onFunctionKey("\x1b[D", "←");
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(app.view._send).not.toHaveBeenCalled();
  });

  test("pull-to-refresh, F5 and the refresh buttons reconnect", () => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    const refresh = new ScreenRefresh(app);
    const target = vi.spyOn(refresh, "target");
    expect(refresh.refresh("pull")).toBe(true);
    expect(refresh.refresh("toolbar")).toBe(true);
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(target).not.toHaveBeenCalled();
  });

  // A pull starts only on a screen with a refresh target (pull_refresh.js).
  test("a pull is tracked while disconnected only once the alert was closed", () => {
    const app = disconnectedApp();
    const refresh = new ScreenRefresh(app);
    expect(refresh.target()).toBeNull();
    app.closeConnectionAlert();
    expect(refresh.target()).toEqual({ kind: "reconnect" });
    expect(refresh.topShown()).toBe(true);
  });
});

// The page shown when the connection closed stays as a layer (#348): every
// action and key made on it goes through the stack's handoff.
describe("the page kept over the disconnect", () => {
  function fakeLayer(name) {
    const el = new EventTarget();
    el.contains = () => true;
    return {
      name,
      el,
      opened: [],
      show() {},
      hide() {},
      alignReal() {},
      fitViewport: () => true,
      destroy() {},
      tapOf: () => "row-" + name,
      openTapped(core, id) {
        this.opened.push(id);
      },
    };
  }

  function keptPage(app) {
    const hints = [];
    const buf = new EventTarget();
    Object.assign(buf, { pageState: 3, listRenderOwner: null });
    const core = {
      buf,
      conn: Object.assign(new EventTarget(), { isConnected: true }),
      view: { flashListHint: (text) => hints.push(text), setListLoading: () => {} },
      aidNavigation: { runs: [], startBring(address, onEnd) { this.runs.push({ address, onEnd }); return true; } },
      homeDashboard: { rootElement: () => ({}) },
      reconnectForReader: () => app.reconnectForReader(),
    };
    const stack = new NavigationStack(core);
    core.navigationStack = stack;
    const home = fakeLayer("home");
    const list = fakeLayer("list");
    const listAddress = { kind: ADDRESS.ARTICLE_LIST, board: "Test", anchor: "1gIeu-3A", list: "full" };
    stack.stack = {
      pages: [
        { kind: PAGE.HOME, board: "Test", layer: true, address: { kind: ADDRESS.HOME } },
        { kind: PAGE.ARTICLE_LIST, board: "Test", layer: true, address: listAddress },
        { kind: PAGE.ARTICLE, board: "Test", id: "Test\nk" },
      ],
    };
    stack.captured = [
      { kind: PAGE.HOME, board: "Test", layer: home },
      { kind: PAGE.ARTICLE_LIST, board: "Test", layer: list },
    ];
    expect(stack.begin({
      level: PAGE.ARTICLE, send: () => true, follow: () => true, reveal: () => {},
      finish: () => {}, cancel: () => {}, cover: () => {},
    })).toBe(true);
    expect(stack.awaitConnection()).toBe(true);
    core.conn.isConnected = false;
    core.conn.dispatchEvent(new Event("close"));
    expect(stack.keptOffline()).toBe(true);
    return { core, stack, home, list, hints };
  }

  function withTimers(fn) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      fn();
    } finally {
      vi.useRealTimers();
    }
  }

  test("after ×, a tap on a row reconnects once; the row does not open after the login", () => withTimers(() => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    const { stack, list, hints } = keptPage(app);
    list.el.dispatchEvent(new Event("click"));
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(hints).toEqual([]);
    // A toolbar action and a key on the kept page meanwhile: consumed, no
    // second connection.
    stack.whenReady(() => list.opened.push("toolbar"));
    expect(stack.handoff.holdKey(() => list.opened.push("key"))).toBe(true);
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(stack.handoff.action).toBe(null);
    vi.advanceTimersByTime(10000);
    expect(list.opened).toEqual([]);
  }));

  test("Back on the kept page reveals the layer below and never reconnects", () => withTimers(() => {
    const app = disconnectedApp();
    app.closeConnectionAlert();
    const { stack, home } = keptPage(app);
    stack.backDuringHandoff();
    expect(stack.shownLayer()).toBe(home);
    expect(app.connect).not.toHaveBeenCalled();
  }));

  test("while the alert was not closed, a tap keeps today's notice and reconnects nothing", () => withTimers(() => {
    const app = disconnectedApp();
    const { list, hints } = keptPage(app);
    list.el.dispatchEvent(new Event("click"));
    expect(app.connect).not.toHaveBeenCalled();
    expect(hints).toEqual([i18n("stack_pttNotFollowing")]);
  }));
});

// real-input: tests/e2e/offline/mobile_alert_close.offline.spec.js
// A page copy keeps input from the terminal, but its links still open.
describe("input on a page copy", () => {
  function clickOn(el, type = "click") {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event;
  }

  test("a tap on a link keeps the browser's default; other taps do not", () => {
    const layer = document.createElement("div");
    // A same-page anchor, so the test opens nothing when the link is followed.
    layer.innerHTML = '<a href="#copied-link"><span>link</span></a><span id="text">text</span>';
    document.body.appendChild(layer);
    const reached = vi.fn();
    document.body.addEventListener("click", reached);
    layer.addEventListener("click", stopLocal);
    layer.addEventListener("contextmenu", stopLocal);
    try {
      const link = layer.querySelector("a span");
      expect(clickOn(link).defaultPrevented).toBe(false);
      expect(clickOn(layer.querySelector("#text")).defaultPrevented).toBe(true);
      expect(clickOn(link, "contextmenu").defaultPrevented).toBe(true);
      expect(reached).not.toHaveBeenCalled();
    } finally {
      document.body.removeEventListener("click", reached);
      layer.remove();
      history.replaceState(null, "", location.pathname + location.search);
    }
  });
});
