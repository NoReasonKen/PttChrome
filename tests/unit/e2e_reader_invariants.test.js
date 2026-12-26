// The reader invariants' blank page (tests/e2e/helpers/reader_invariants.js):
// a page still loading is a fault once PTT has been silent, or has answered
// everything, for too long; not while a slow PTT goes on answering.
import { BOUNDS, REFUSAL, checker } from "../e2e/helpers/reader_invariants";

describe("a page that slid in and stays blank", () => {
  let blank, app;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    blank = [];
    app = { onData() {}, commandQueue: { idle: false } };
    function WebSocket() {}
    WebSocket.prototype.send = () => {};
    const window = { __app: app, WebSocket };
    vi.stubGlobal("window", window);
    vi.stubGlobal("location", { pathname: "/" });
    vi.stubGlobal("innerWidth", 411);
    vi.stubGlobal("innerHeight", 840);
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("getComputedStyle", () => ({ display: "block", visibility: "visible" }));
    vi.stubGlobal("document", {
      querySelector: () => null,
      querySelectorAll: selector => (selector === ".stackEntryLoading" ? blank : []),
      getElementById: () => null,
      elementFromPoint: () => null
    });
    checker({ BOUNDS, REFUSAL });
    vi.advanceTimersByTime(100);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // Later than the answer before it: at the same moment it would owe nothing.
  const sends = () => {
    vi.advanceTimersByTime(1);
    new window.WebSocket().send("x");
  };
  const found = () => window.__readerInvariants.violations.map(v => v.kind);
  const opens = () => {
    blank = [{ isConnected: true, getClientRects: () => [{}] }];
    sends();
  };

  test("PTT silent: a fault past the bound, and only then", () => {
    opens();
    vi.advanceTimersByTime(BOUNDS.BLANK_SILENT_MS);
    expect(found()).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(found()).toEqual(["blankUnderSilence"]);
  });

  test("PTT that answers every 4 s is waited for", () => {
    opens();
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(4000);
      app.onData("");
      sends();
    }
    expect(found()).toEqual([]);
    vi.advanceTimersByTime(BOUNDS.BLANK_SILENT_MS + 300);
    expect(found()).toEqual(["blankUnderSilence"]);
  });

  test("the app draws the screen again by itself: PTT is silent all the same", () => {
    let settled;
    app.buf = { addEventListener: (type, fn) => { settled = fn; } };
    delete app.__riHooked;
    vi.advanceTimersByTime(100);
    opens();
    for (let i = 0; i < 7; i++) {
      vi.advanceTimersByTime(1000);
      settled();
      sends();
    }
    expect(found()).toEqual(["blankUnderSilence"]);
  });

  test("a key sent as the screen settles is owed an answer of its own", () => {
    let settled;
    app.buf = { addEventListener: (type, fn) => { settled = fn; } };
    delete app.__riHooked;
    vi.advanceTimersByTime(100);
    opens();
    app.onData("");
    sends();
    settled();
    vi.advanceTimersByTime(BOUNDS.BLANK_AFTER_ANSWER_MS + 300);
    expect(found()).toEqual([]);
  });

  // The app's Ctrl-L crossed PTT's answer to the key before it, and then the
  // app sent another key: PTT owes two answers, and the first is not the last.
  test("a controlled PTT that has another answer to send still owes it", () => {
    let owed = true;
    window.__phonePtt = { owes: () => owed };
    opens();
    app.onData("");
    vi.advanceTimersByTime(BOUNDS.BLANK_AFTER_ANSWER_MS + 300);
    expect(found()).toEqual([]);
    owed = false;
    app.onData("");
    vi.advanceTimersByTime(BOUNDS.BLANK_AFTER_ANSWER_MS + 300);
    expect(found()).toEqual(["blankAfterAnswer"]);
  });

  test("everything answered: a fault soon after", () => {
    opens();
    app.onData("");
    vi.advanceTimersByTime(BOUNDS.BLANK_AFTER_ANSWER_MS + 300);
    expect(found()).toEqual(["blankAfterAnswer"]);
  });
});
