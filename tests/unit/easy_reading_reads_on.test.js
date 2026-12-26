// An article reads on page by page however slow PTT is (#446): a page is asked
// for once, only PTT's silence (ptt_line.js) ends the wait, with one message,
// and a refresh reads on from there with no line missing or twice.
import { SILENCE_MS } from "../../src/js/ptt_line";
import { askAgain } from "../../src/js/easy_reading";
import { i18n, setupI18n } from "../../src/js/i18n";
import { ArticleResize } from "../../src/js/article_resize";
import { END, HOME, PGDN, PGUP, readArticle } from "./helpers/article_pager";

const pass = ms => vi.advanceTimersByTime(ms);
const TOLD = { get text() { return i18n("reading_stopped"); }, error: true };
const STOPPED = at => ({ text: i18n("reading_stopped"), at });
// The reader at the end of what is loaded.
const atEnd = h => { Object.assign(h.view.mainDisplay, { scrollTop: 1400, scrollHeight: 2000, clientHeight: 600 }); return h; };
const opened = opts => {
  const h = readArticle({ total: 300, ...opts });
  h.open();
  return h;
};
// The article read to its end, every line once and in order.
const readWhole = h => {
  h.pump();
  expect(h.texts()).toEqual(h.expected());
  expect(h.er.easyReadingReachedPageEnd).toBe(true);
};
beforeAll(() => setupI18n());
afterEach(() => vi.useRealTimers());

describe("a slow PTT", () => {
  test.each([1000, 2000, 4000])("%i ms for each answer: every page is asked for once", ms => {
    const h = opened();
    while (h.wire.length) {
      pass(ms);
      h.step();
    }
    expect(h.texts()).toEqual(h.expected());
    expect(h.overlaps).toBe(0);
    expect(new Set(h.sent)).toEqual(new Set([PGDN]));
    expect(h.messages).toEqual([]);
  });

  test("End at 4 s for each answer: one key at a time, down to the end and up again", () => {
    const h = opened();
    h.key("End");
    while (h.wire.length) {
      pass(4000);
      h.step();
    }
    expect(h.texts()).toEqual(h.expected());
    expect(h.overlaps).toBe(0);
    expect(h.messages.filter(m => m.error)).toEqual([]);
  });

  test("easy reading turned on in the middle of an article goes back to its top with one key", () => {
    const h = readArticle({ total: 300 });
    h.sim.press(":120\r");
    h.open();
    h.sent.length = h.wire.length = 0;
    h.er.reenterFromTop({ rowIndexStart: 120, rowIndexEnd: 142, pagePercent: 47 });
    expect(h.sent).toEqual([HOME]);
    readWhole(h);
    expect(h.overlaps).toBe(0);
  });

  test("easy reading turned on with no connection waits for nothing", () => {
    const h = readArticle({ total: 300 });
    h.core.sendMachineBytes = () => false;
    h.sim.press(":120\r");
    h.er._enabled = false;
    h.open();
    h.er.reenterFromTop({ rowIndexStart: 120, rowIndexEnd: 142, pagePercent: 47 });
    expect([h.er._enabled, h.er._inFlightSig, h.er.textAsked()]).toEqual([true, null, null]);
    pass(SILENCE_MS);
    expect(h.messages).toEqual([]);
  });

  test("PTT sending anything at all is not silent", () => {
    const h = opened();
    for (let i = 0; i < 20; i++) {
      pass(1024);
      h.core.pttLine.noteReceived();
      h.er._onScreenSettled();
    }
    expect(h.sent).toEqual([PGDN]);
    expect(h.messages).toEqual([]);
  });

  test("Page Down at the end of what is loaded asks for nothing twice", () => {
    const h = opened();
    h.er._kickPageDown();
    pass(4000);
    h.er._kickPageDown();
    expect(h.sent).toEqual([PGDN]);
    readWhole(h);
  });
});

describe("a PTT gone silent", () => {
  const stopped = h => {
    pass(SILENCE_MS);
    return h;
  };

  test("one message, the text loaded stays, and nothing more is asked", () => {
    const h = atEnd(opened());
    h.step();
    const loaded = h.texts();
    pass(SILENCE_MS - 1);
    expect([h.messages, h.stopLine]).toEqual([[], null]);
    pass(1);
    expect([h.messages, h.stopLine]).toEqual([[TOLD], STOPPED("end")]);
    expect(h.er.readingStopped()).toBe(true);
    pass(60000);
    h.er._onScreenSettled();
    h.buf.notify(); // the same page drawn again
    expect(h.messages).toHaveLength(1);
    expect(h.sent).toEqual([PGDN, PGDN]);
    expect(h.texts()).toEqual(loaded);
    expect(h.logs.filter(l => l.type === "pttLine.gaveUp")).toEqual([{ type: "pttLine.gaveUp", step: "read-on" }]);
  });

  // Where reading stopped, and the one key that reads on from there.
  const places = [
    ["on the way down", h => { h.step(); h.step(); }, h => `:${h.view._accEndRow}\r`],
    ["on the way to the end", h => { h.key("End"); h.step(); }, () => END],
    ["on the way up from the end", h => { h.key("End"); h.step(); h.step(); }, h => `:${h.view._reverse.tailStartLine - 22}\r`],
    ["on the way up, a line asked for", h => { h.key("End"); h.step(); h.step(); h.step(); }, h => h.er._inFlightKeys],
    ["below a last page PTT shows short", h => { h.key("End"); h.step(); h.step(); }, h => `:${h.view._reverse.tailEndLine}\r`,
      { endShortfall: 5 }],
    ["on the way back to a lost page", h => { h.step(); h.sim.press(PGDN); h.step(); }, h => `:${h.view._accEndRow}\r`],
    ["on the way back to a line", h => { h.er.requestScrollRestore(200); h.step(); }, h => `:${h.view._accEndRow}\r`],
  ];
  // Everything about the text loaded, and how far it was read.
  const place = h => ({
    rows: h.texts(), stopLine: h.stopLine, ...h.view.accumulation(), reverse: { ...h.view._reverse },
    whole: h.er.easyReadingReachedPageEnd, stopped: h.er.readingStopped(), sent: h.sent.length, messages: h.messages.length
  });
  // Whatever else asks the article whether to go on.
  const nudge = h => {
    h.buf.notify();
    h.er._onScreenSettled();
    h.er.onWireIdle({ force: true });
    h.core.pttLine.noteReceived();
    pass(60000);
  };
  // PTT's page is already there: the reader's refresh waits for nothing first.
  const goesOn = h => {
    expect(h.er.readOn()).toBe(true);
    expect(h.er.readingStopped()).toBe(false);
    expect(h.stopLine).toBeNull();
    expect(h.wire.length || h.er.easyReadingReachedPageEnd, "the next page is asked for").toBeTruthy();
    h.pump();
    expect(h.texts()).toEqual(h.expected());
    expect(h.er.easyReadingReachedPageEnd).toBe(true);
    expect([h.overlaps, h.wire]).toEqual([0, []]);
  };

  test.each([
    ...places,
    ["before the last page", h => { h.step(); }, null, { total: 60 }],
    ["on the way back to the top", h => { h.step(); h.wire.length = 0; h.er._healFromTop(); }],
    ["on the way to the top of an article entered in the middle", h => {
      h.wire.length = 0;
      h.sim.press(":120\r");
      h.open();
      h.wire.length = 0;
      h.er.reenterFromTop({ rowIndexStart: 120, rowIndexEnd: 142, pagePercent: 47 });
    }],
  ])("%s, the answer after all: not added until the reader refreshes, then every line once", (_, go, _key, opts) => {
    const h = opened({ wraps: { 30: 2, 150: 3, 260: 2 }, ...opts });
    go(h);
    expect(h.wire).toHaveLength(1);
    stopped(h);
    const was = place(h);
    expect(was.stopped).toBe(true);
    expect(was.rows.length).toBeGreaterThan(20);
    h.step();
    expect(place(h)).toEqual(was);
    nudge(h);
    expect(place(h)).toEqual(was);
    goesOn(h);
  });

  test("an article already whole from both ends lacks nothing: no line, no message, and the answer ends it", () => {
    const h = atEnd(opened());
    h.key("End");
    while (h.view._reverseResult !== "stitched") h.step();
    const { length } = h.sent;
    expect([h.wire.length, h.texts()]).toEqual([1, h.expected()]);
    stopped(h);
    expect([h.messages.filter(m => m.error), h.stopLine, h.er.readingStopped()]).toEqual([[], null, false]);
    expect(h.sent).toHaveLength(length);
    readWhole(h);
  });

  test("the answer after all, then the reader's keys: Page Down and End read on", () => {
    const down = stopped(opened());
    down.step();
    down.er._kickPageDown();
    expect(down.sent).toEqual([PGDN, PGDN]);
    readWhole(down);

    const end = stopped(opened());
    end.step();
    end.key("End");
    expect(end.sent).toEqual([PGDN, END]);
    end.pump();
    expect(end.texts()).toEqual(end.expected());

    const last = stopped(opened({ total: 40 }));
    last.step();
    expect(last.er.easyReadingReachedPageEnd).toBe(false);
    last.key("End");
    expect(last.sent).toEqual([PGDN]);
    readWhole(last);

    // Stopped on the way up from the end: End, and Page Down there.
    for (const again of [h => h.key("End"), h => h.er._kickPageDown()]) {
      const up = opened();
      up.key("End");
      up.step();
      up.step();
      stopped(up).wire.shift();
      again(up);
      expect(up.sent.at(-1)).toBe(`:${up.view._reverse.tailStartLine - 22}\r`);
      up.pump();
      expect(up.texts()).toEqual(up.expected());
    }
  });

  test("a page of the article in PTT's own screens and back: still not added", () => {
    const h = stopped(opened());
    const was = place(h);
    h.er._enterFunctionMode();
    h.step();
    h.er._evalFunctionModeExit();
    expect(place(h)).toEqual(was);
    goesOn(h);
  });

  test("the line stands where the text stopped, until reading goes on", () => {
    const at = go => {
      const h = opened({ endShortfall: 5 });
      go(h);
      stopped(h);
      return h.stopLine;
    };
    const end = h => h.key("End");
    expect(at(() => {}), "on the way down").toEqual(STOPPED("end"));
    expect(at(h => { end(h); h.step(); }), "the end not there yet").toEqual(STOPPED("end"));
    expect(at(h => { end(h); h.step(); h.step(); }), "below the end's first page").toEqual(STOPPED("end"));
    expect(at(h => { end(h); h.step(); h.step(); h.step(); }), "between the top and the end").toEqual(STOPPED("gap"));

    const h = stopped(opened());
    h.er.readOn();
    expect(h.stopLine, "asked again").toBeNull();
    pass(SILENCE_MS);
    expect(h.stopLine, "silent again").toEqual(STOPPED("end"));
    h.er._enterFunctionMode();
    h.er._evalFunctionModeExit();
    expect(h.stopLine).toEqual(STOPPED("end"));
    h.er.leaveCurrentPost();
    h.view.renderArticleRows();
    expect(h.stopLine).toBeNull();
  });

  test("the message only where the reader waits and the line is not in view", () => {
    const told = (go, inView) => {
      const h = opened();
      go(h);
      h.view.stopLineInView = () => !!inView;
      stopped(h);
      expect(h.stopLine).not.toBeNull();
      return h.messages.filter(m => m.error);
    };
    expect(told(() => {}), "in the middle of the text").toEqual([]);
    expect(told(atEnd), "at its end").toEqual([TOLD]);
    expect(told(atEnd, true), "at its end, the line there to read").toEqual([]);
    expect(told(h => h.er.requestScrollRestore(200)), "returning to a line").toEqual([TOLD]);
    expect(told(h => h.key("End")), "on the way to the end").toEqual([TOLD]);
    expect(told(h => { h.key("End"); h.step(); h.step(); }), "at the end, the middle filling in above").toEqual([]);
  });

  // What became of the key PTT did not answer.
  const fates = [
    ["lost", h => h.wire.shift(), h => h.pump()],
    ["read before the new one", () => {}, h => h.pump()],
    ["read with the new one, its page never drawn", () => {}, h => { h.stepSkipping(); h.pump(); }],
  ];
  for (const [where, go, key, opts] of places) {
    test.each(fates)(`${where}, the first key %s: reads on, no line missing or twice`, (_, lose, answer) => {
      const h = opened({ wraps: { 30: 2, 150: 3, 260: 2 }, ...opts });
      go(h);
      expect(h.wire).toHaveLength(1);
      stopped(h);
      lose(h);
      const wanted = key(h);
      const from = h.sent.length;
      expect(h.er.readingStopped()).toBe(true);
      expect(h.er.readOn()).toBe(true);
      expect(h.sent.slice(from)).toEqual([wanted]);
      expect([h.er.readingStopped(), h.stopLine]).toEqual([false, null]);
      answer(h);
      expect(h.texts()).toEqual(h.expected());
      expect(h.er.easyReadingReachedPageEnd).toBe(true);
    });
  }

  test("silent again after the refresh: told again", () => {
    const h = stopped(atEnd(opened()));
    h.er.readOn();
    pass(SILENCE_MS);
    expect(h.messages).toEqual([TOLD, TOLD]);
    expect(h.er.readingStopped()).toBe(true);
  });

  test("Page Down and End at the end of what is loaded read on too", () => {
    const down = stopped(opened());
    down.wire.shift();
    down.er._kickPageDown();
    expect(down.sent).toEqual([PGDN, `:${down.view._accEndRow}\r`]);
    readWhole(down);

    const end = stopped(opened());
    end.wire.shift();
    end.key("End");
    expect(end.sent).toEqual([PGDN, `:${end.view._accEndRow}\r`]);
    end.step();
    expect(end.sent.at(-1)).toBe(END);
    end.pump();
    expect(end.texts()).toEqual(end.expected());
  });

  test("another article starts clean", () => {
    let title = "article";
    const h = stopped(opened({ lineText: n => `${title} line ${n}` }));
    h.step();
    title = "next";
    h.er.leaveCurrentPost();
    expect(h.er.readingStopped()).toBe(false);
    expect(h.er.readOn()).toBe(false);
    h.er.ignoreOneUpdate = false;
    h.sim.press(HOME);
    h.open();
    expect(h.texts()[0]).toBe("next line 1");
    readWhole(h);
  });
});

// What else has the screen or the line then speaks for itself.
describe("a PTT gone silent under another operation: no message of the article's", () => {
  test("keys the reader types to PTT: reads on once the article is back", () => {
    const h = opened();
    h.er._enterFunctionMode();
    pass(SILENCE_MS);
    h.wire.shift();
    expect([h.messages, h.sent]).toEqual([[], [PGDN]]);
    h.er._evalFunctionModeExit();
    expect(h.sent).toEqual([PGDN, `:${h.view._accEndRow}\r`]);
    readWhole(h);
  });

  test("its answer after all reads on by itself", () => {
    const h = opened();
    h.core.commandQueue = { inFlightKind: "open-enter" };
    pass(SILENCE_MS);
    h.step();
    expect(h.texts()).toHaveLength(45);
    h.core.commandQueue = { inFlightKind: null };
    h.er.onWireIdle();
    readWhole(h);
    expect(h.sent).not.toContain(`:45\r`);
    expect([h.messages, h.stopLine]).toEqual([[], null]);
  });

  test("a command on the line: reads on once the line is free", () => {
    const h = opened();
    h.core.commandQueue = { inFlightKind: "open-enter" };
    pass(SILENCE_MS);
    h.wire.shift();
    expect([h.messages, h.sent]).toEqual([[], [PGDN]]);
    h.core.commandQueue = { inFlightKind: null };
    h.er.onWireIdle();
    expect(h.sent).toEqual([PGDN, `:${h.view._accEndRow}\r`]);
    readWhole(h);
  });

  test.each([
    ["the connection is gone", h => { h.core.connectState = 2; }],
    ["PTT was asked to leave the article", h => { h.core.backPause = { awaitingAnswer: true }; }],
    ["a list is on screen", h => { h.buf.pageState = 2; }],
  ])("%s", (_, set) => {
    const h = opened();
    set(h);
    pass(60000);
    expect([h.messages, h.sent]).toEqual([[], [PGDN]]);
    expect(h.er.readingStopped()).toBe(false);
  });

  test("a resize that waited for the page opens the article again", () => {
    const h = opened();
    const queued = [];
    h.core.commandQueue = { idle: true, enqueue: cmd => queued.push(cmd.keys), flushKind: () => {} };
    Object.assign(h.core, {
      mobile: true, buf: h.buf, view: h.view, easyReading: h.er, conn: { isConnected: true },
      readingRecord: { begin: () => ({}), end: () => {} }
    });
    h.view._articleBoard = "TestBoard";
    const resize = h.core.articleResize = new ArticleResize(h.core);
    resize.request(80, 40);
    expect(queued).toEqual([]);
    pass(SILENCE_MS);
    expect(queued).toHaveLength(1);
    expect([h.messages, h.sent]).toEqual([[], [PGDN]]);
  });
});

describe("whether the reader waits for the text", () => {
  const at = (h, scrollTop) => { Object.assign(h.view.mainDisplay, { scrollTop, scrollHeight: 2000, clientHeight: 600 }); };

  test("at the end of what is loaded, until PTT answers", () => {
    const h = opened();
    at(h, 0);
    expect([h.er.waitsForText(), !!h.er.textAsked()]).toEqual([false, true]);
    at(h, 1400);
    expect(h.er.waitsForText()).toBe(true);
    pass(SILENCE_MS);
    expect([h.er.waitsForText(), h.er.textAsked()]).toEqual([false, null]);
  });

  test("on the way back to a line further down, and to the article's end", () => {
    const back = opened();
    at(back, 0);
    back.er.requestScrollRestore(200);
    expect(back.er.waitsForText()).toBe(true);

    const end = opened();
    at(end, 0);
    end.key("End");
    expect(end.er.waitsForText()).toBe(true);
    end.step();
    end.step();
    expect(end.texts().at(-1)).toBe("article line 300");
    expect([end.er.waitsForText(), !!end.er.textAsked()], "the middle fills in above").toEqual([false, true]);
  });

  test("not with the article all read, or PTT asked to leave it", () => {
    const h = opened();
    h.core.backPause = { awaitingAnswer: true };
    at(h, 1400);
    expect(h.er.waitsForText()).toBe(false);
    h.core.backPause = null;
    readWhole(h);
    expect([h.er.waitsForText(), h.er.textAsked()]).toEqual([false, null]);
  });
});

test("what asks again names the place, never a second page", () => {
  const place = { endLine: 45, tailStartLine: null, tailEndLine: null, pageRows: 22 };
  const tail = { ...place, tailStartLine: 278, tailEndLine: 300 };
  expect(askAgain({ ...place, keys: PGDN })).toEqual({ line: 45 });
  expect(askAgain({ ...tail, keys: PGDN })).toEqual({ line: 300 });
  expect(askAgain({ ...tail, keys: PGUP })).toEqual({ line: 256 });
  expect(askAgain({ ...tail, tailStartLine: 10, keys: PGUP })).toEqual({ line: 1 });
  expect(askAgain({ ...tail, keys: ":45\r" })).toEqual({ line: 45 });
  for (const keys of [END, HOME]) expect(askAgain({ ...tail, keys })).toEqual({ keys });
  // A page without line numbers: only opening the article again is sure.
  expect(askAgain({ ...place, endLine: null, keys: PGDN })).toBeNull();
  expect(askAgain({ ...place, keys: null })).toBeNull();
});
