// The hint of a slow PTT (src/js/slow_hint.js): when it shows, how long it
// stays, and for whose work.
import { CommandQueue } from "../../src/js/command_queue";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { LOOK_MS, SLOW_MS, SlowHint, readerWaits } from "../../src/js/slow_hint";

const LEAD = 2 * LOOK_MS; // two looks find nothing waiting

describe("the hint of a slow PTT", () => {
  let shown, told, core, line, queue, hint, lit;

  beforeEach(() => {
    vi.useFakeTimers();
    shown = false;
    told = 0;
    lit = new Set();
    line = new PttLine();
    queue = new CommandQueue({
      line,
      send: keys => {
        line.noteSent(keys);
        hint.noteSent();
      }
    });
    core = { commandQueue: queue, view: { isListLoading: owner => lit.has(owner) } };
    hint = new SlowHint({
      line,
      command: () => queue.inFlight || core.easyReading?.textAsked(),
      waits: () => readerWaits(core),
      show: () => {
        shown = true;
        told++;
        return () => { shown = false; };
      }
    });
  });
  afterEach(() => vi.useRealTimers());

  const ask = (kind, cmd = {}) => queue.enqueue({ keys: "x", kind, fullRepaint: true, expect: () => true, ...cmd });
  // PTT's bytes, and the settle that answers the command in flight.
  const speaks = () => {
    line.noteReceived();
    hint.noteReceived();
  };
  const answers = () => {
    speaks();
    queue.onSettle({}, {});
  };
  const pass = ms => vi.advanceTimersByTime(ms);

  test("shows after 1.5 s of silence and goes with the answer", () => {
    ask("open-jump");
    pass(SLOW_MS - 1);
    expect(shown).toBe(false);
    pass(1);
    expect(shown).toBe(true);
    pass(1000);
    answers();
    pass(LEAD);
    expect(shown).toBe(false);
  });

  test("PTT's every byte starts the silence anew", () => {
    ask("open-jump");
    for (let i = 0; i < 10; i++) {
      pass(1024);
      speaks();
    }
    expect(told).toBe(0);
    pass(SLOW_MS);
    expect(told).toBe(1);
  });

  test("an action of several commands, 2 s each, tells once and does not blink", () => {
    let left = 4;
    const next = () => {
      if (left-- > 0) ask("open-jump", { onDone: next });
    };
    next();
    pass(SLOW_MS);
    expect(shown).toBe(true);
    while (left >= 0) {
      pass(500);
      expect(shown).toBe(true);
      answers();
      expect(shown).toBe(true);
      if (left >= 0) pass(1500);
    }
    pass(LEAD);
    expect([shown, told]).toEqual([false, 1]);
  });

  test("a line free for a moment between two commands of an action does not end it", () => {
    ask("aid-search");
    pass(2000);
    answers();
    pass(LOOK_MS);
    ask("aid-open");
    pass(2000);
    expect([shown, told]).toEqual([true, 1]);
  });

  test("the next action tells again", () => {
    ask("open-jump");
    pass(2000);
    answers();
    pass(1000);
    ask("leave-board");
    pass(SLOW_MS);
    expect([shown, told]).toEqual([true, 2]);
  });

  test("an action that failed says nothing more, whatever it still sends", () => {
    ask("open-jump", { onFail: () => ask("open-enter") });
    pass(SILENCE_MS + SLOW_MS);
    expect(told).toBe(1);
  });

  test("work the reader did not ask for is silent", () => {
    for (const kind of ["prefetch-anchor-up", "prefetch-down", "brd-fetch-up", "list-resize", "article-comparison"]) {
      ask(kind);
      pass(3000);
      answers();
    }
    expect(told).toBe(0);
  });

  test("loading ahead tells once the reader has reached the edge and waits for it", () => {
    ask("prefetch-up");
    pass(2000);
    expect(told).toBe(0);
    lit.add("list");
    pass(LOOK_MS);
    expect(shown).toBe(true);
    answers();
    lit.clear();
    pass(LEAD);
    expect(shown).toBe(false);
  });

  test("an action over leaves the loading ahead behind it silent", () => {
    ask("open-jump");
    ask("prefetch-up");
    pass(2000);
    answers();
    pass(LEAD);
    expect(shown).toBe(false);
    pass(3000);
    expect(told).toBe(1);
  });

  // An article reading on asks PTT without the queue (easy_reading.js).
  test("an article reading ahead is silent until the reader waits at the end of what is loaded", () => {
    let page = {}, atEnd = false;
    core.easyReading = { textAsked: () => page, waitsForText: () => !!page && atEnd };
    hint.noteSent();
    pass(3000);
    expect(told).toBe(0);
    atEnd = true;
    pass(LOOK_MS);
    expect([shown, told]).toEqual([true, 1]);
    page = null;
    speaks();
    pass(LEAD);
    expect(shown).toBe(false);
  });

  test("a disconnect takes it away at once", () => {
    ask("open-jump");
    pass(2000);
    queue.flush();
    hint.stop();
    expect(shown).toBe(false);
    pass(5000);
    expect(told).toBe(1);
  });
});

describe("whether the reader waits", () => {
  const busy = kind => {
    const queue = new CommandQueue({ line: new PttLine({ setTimeout: () => 0, clearTimeout: () => {} }), send: () => {} });
    if (kind) queue.enqueue({ keys: "x", kind, expect: () => false });
    return queue;
  };
  const core = ({ kind, lit = [], ...rest }) => ({
    commandQueue: busy(kind), view: { isListLoading: owner => lit.includes(owner) }, ...rest
  });

  test.each([
    ["an open", { kind: "open-jump" }, true],
    ["nothing on the line", {}, false],
    ["a loading page, between two commands", { lit: ["stackEntry"] }, true],
    ["a loading sign left on with a free line", { lit: ["list"] }, false],
    ["a Back whose page shows", { kind: "leave-board", navigationStack: { handoff: { layer: {}, presentedAt: null } } }, false],
    ["an action on that page", { kind: "leave-board", navigationStack: { handoff: { layer: {}, presentedAt: null, action: {} } } }, true],
    ["a retry of that page", { kind: "aid-search", navigationStack: { handoff: { layer: {}, presentedAt: null, retrying: {} } } }, true],
    ["a Back with no page to show", { kind: "leave-board", navigationStack: { handoff: { layer: null, presentedAt: null } } }, true],
    ["a link, while the page over the list leaves without a command", { pageHold: { waiting: true } }, true],
    ["a reconnect's way back", { kind: "aid-search", aidNavigation: { resumesByItself: () => true } }, false],
    ["the dashboard's own favorites read", { kind: "home-fav-page", homeDashboard: { readsUnasked: () => true } }, false],
    ["an article's text, with a free line", { easyReading: { waitsForText: () => true } }, true],
    ["an article read ahead", { easyReading: { waitsForText: () => false } }, false],
    ["the favorites the reader refreshes", { kind: "home-fav-page", homeDashboard: { readsUnasked: () => false } }, true]
  ])("%s", (_, state, waits) => {
    expect(readerWaits(core(state))).toBe(waits);
  });

  test("a tap queued behind loading ahead", () => {
    const c = core({ kind: "prefetch-up" });
    expect(readerWaits(c)).toBe(false);
    c.commandQueue.enqueue({ keys: "y", kind: "open-jump", expect: () => false });
    expect(readerWaits(c)).toBe(true);
  });
});
