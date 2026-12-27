// Reading a multi-page text of PTT's pager into one held page (page_reading.js),
// through its port alone: PTT is poll_pager, pmore's paging as pmore.c does it.
// Every case pins the exact keys, and no case may have two in flight.
import { PageReading, readScreen } from "../../src/js/page_reading";
import { pagerScreen } from "../../src/js/pager_join";
import { rowToText } from "../../src/js/comment_parse";
import { listScreenPageHolding } from "../../src/js/input_page";
import { createPollPager, pollReport } from "../e2e/helpers/poll_pager.js";

const PGDN = "\x1b[6~";
const LEFT = "\x1b[D";

const cells = (text) =>
  Array.from({ length: 80 }, (_, i) => ({ ch: text[i] || " ", isLeadByte: false }));
const texts = (rows) => rows.map((row) => rowToText(row).trimEnd());
const trimmed = (lines) => lines.map((line) => line.trimEnd());
const linesOf = (name, n) => Array.from({ length: n }, (_, i) => `${name} line ${i + 1}`);

function factsOf({ texts: screen, cursor }) {
  const rows = screen.map((text) => text.trimEnd());
  const buf = {
    rows: screen.length,
    cols: 80,
    cur_y: cursor.y,
    cur_x: cursor.x,
    lines: screen.map(cells),
    getRowText: (r) => rows[r]
  };
  return { ...pagerScreen(buf), rowTexts: rows };
}

const ttys = [];
afterEach(() => {
  for (const tty of ttys.splice(0)) expect(tty.overlaps).toBe(0);
});

// The port over poll_pager, one key in flight until the case answers it.
function connect(options) {
  const pager = createPollPager(options);
  let pending = null;
  const tty = {
    pager,
    overlaps: 0,
    sent: [],
    names: [],
    changes: [],
    shown: null, // PTT's screen as the terminal holds it
    onChanged: null,
    get inFlight() { return pending && pending.step.keys; },
    port: {
      screen: () => tty.shown || factsOf(pager.screen()),
      home: () => (tty.shown ? tty.shown.atRest === true : pager.left),
      send(step, handlers) {
        if (pending) ++tty.overlaps;
        tty.sent.push(step.keys);
        tty.names.push(step.name);
        pending = { step, handlers };
      },
      changed(reading) {
        tty.changes.push({ ...reading.state, rows: reading.state.rows.length });
        if (tty.onChanged) tty.onChanged(reading);
      }
    },
    take() {
      const taken = pending;
      pending = null;
      return taken;
    },
    // PTT answers the key in flight; the command queue judges the answer, after a
    // redraw when nothing came or the answer did not satisfy the step.
    answer() {
      const { step, handlers } = tty.take();
      pager.press(step.keys);
      let facts = factsOf(pager.screen());
      if (step.expect(facts)) return handlers.done(facts);
      pager.press("\f");
      pager.stats.keys.pop();
      facts = factsOf(pager.screen());
      return step.expect(facts) ? handlers.done(facts) : handlers.fail("miss");
    },
    run(limit = Infinity) {
      for (let n = 0; pending && n < limit; ++n) tty.answer();
    },
    fail(reason) {
      tty.take().handlers.fail(reason);
    },
    // The key in flight is lost on the way: PTT never reads it.
    lose() {
      const { step, handlers } = tty.take();
      return step.expect(factsOf(pager.screen())) ? handlers.done() : handlers.fail("miss");
    },
    // A page is received but never shown: PTT reads the key, then `keys` too.
    skipScreen(keys = PGDN) {
      pager.press(tty.inFlight);
      pager.press(keys);
      pager.stats.keys.pop();
      const { step, handlers } = tty.take();
      const facts = factsOf(pager.screen());
      expect(step.expect(facts)).toBe(true);
      handlers.done(facts);
    }
  };
  ttys.push(tty);
  return tty;
}

// The caller sends `R` itself and hands PTT's answer to opened().
function ask(tty, options) {
  const reading = new PageReading(tty.port, options);
  tty.pager.press("R");
  const kind = reading.opened(factsOf(tty.pager.screen()));
  return { reading, kind };
}

function open(options) {
  const tty = connect(options);
  return { tty, ...ask(tty) };
}

const expectWholeFile = (reading, tty) => {
  expect(texts(reading.state.rows)).toEqual(trimmed(tty.pager.allRows()));
  expect(reading.complete).toBe(true);
};

describe("reading to the end", () => {
  test("several pages: the rows equal the file, PageDown under 100%, then ←", () => {
    const { tty, reading, kind } = open({ lines: linesOf("poll", 60) });
    expect(kind).toBe("page");
    expect(reading.state).toMatchObject({ phase: "reading", stopped: null, size: { rows: 24, cols: 80 } });
    tty.run();
    expect(tty.sent).toEqual([PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
    expect(reading.state).toMatchObject({ phase: "done", stopped: null });
    expect(reading.atHome).toBe(true);
    expect(tty.changes.map((c) => [c.phase, c.rows])).toEqual([
      ["reading", 23], ["reading", 45], ["reading", 60], ["leaving", 60], ["done", 60]
    ]);
  });

  test("one page: ← only", () => {
    const { tty, reading, kind } = open({ lines: linesOf("poll", 10) });
    expect(kind).toBe("end");
    expect(reading.state.phase).toBe("leaving");
    expect(reading.atHome).toBe(false);
    tty.run();
    expect(tty.sent).toEqual([LEFT]);
    expect(texts(reading.state.rows).slice(0, 10)).toEqual(linesOf("poll", 10));
    expect(reading.complete).toBe(true);
  });

  test("exactly one full page: ← only", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 23) });
    tty.run();
    expect(tty.sent).toEqual([LEFT]);
    expectWholeFile(reading, tty);
  });

  test("a line of several rows across a page edge is read once", () => {
    const lines = linesOf("poll", 40);
    lines[21] = "x".repeat(200);
    const { tty, reading } = open({ lines });
    tty.run();
    expect(tty.sent).toEqual([PGDN, LEFT]);
    expectWholeFile(reading, tty);
    expect(texts(reading.state.rows).filter((row) => row.startsWith("x"))).toHaveLength(3);
  });

  test("the last page overlaps more than the others", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 47) });
    tty.run();
    expect(tty.sent).toEqual([PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("a report as pollreport writes it, with ANSI and lines over 80 columns", () => {
    const poll = (n) => ({
      title: `Lunch ${n}`,
      closed: "Fri Dec 25 12:00:00 2026",
      body: ["\x1b[1;33mWhat shall we eat?\x1b[m", "y".repeat(120)],
      voters: 19,
      maxChoices: 1,
      options: [{ text: "Bento", votes: 12 }, { text: "Noodles", votes: 7 }],
      comments: [{ id: "someone", text: "soup" }]
    });
    const { tty, reading } = open({ lines: pollReport([poll(2), poll(1)]) });
    tty.run();
    expect(tty.sent).toEqual([PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
    expect(texts(reading.state.rows)[1]).toBe("◆ 投票名稱: Lunch 2");
  });

  test("a movie header: `n` to the question, then the pages", () => {
    const { tty, reading, kind } = open({ lines: linesOf("poll", 30), question: true });
    expect(kind).toBe("question");
    tty.run();
    expect(tty.sent).toEqual(["n", PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("no results: space to PTT's sentence, no rows", () => {
    const tty = connect({ lines: [], empty: true });
    const { reading, kind } = ask(tty);
    expect(kind).toBe("notice");
    expect(readScreen(factsOf(tty.pager.screen())).text).toBe("目前沒有任何投票的結果。");
    tty.run();
    expect(tty.sent).toEqual([" "]);
    expect(reading.state).toMatchObject({ rows: [], stopped: null, phase: "idle" });
    expect(reading.atHome).toBe(true);
  });
});

describe("screens that are not the next page", () => {
  test("a half-drawn screen satisfies no step: no key goes out on it", () => {
    const { tty } = open({ lines: linesOf("poll", 60) });
    const { step } = tty.take();
    tty.pager.press(PGDN);
    const whole = factsOf(tty.pager.screen());
    expect(step.expect({ ...whole, complete: false })).toBe(false);
    expect(step.expect(whole)).toBe(true);
    expect(tty.sent).toEqual([PGDN]);
  });

  test("the answer to `R` half-drawn: no key, stopped", () => {
    const tty = connect({ lines: linesOf("poll", 60) });
    const reading = new PageReading(tty.port);
    tty.pager.press("R");
    reading.opened({ ...factsOf(tty.pager.screen()), complete: false });
    expect(tty.sent).toEqual([]);
    expect(reading.state.stopped).toBe("unexpected");
  });

  test("a lost page is asked for once with `:N` from the last end line", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    tty.skipScreen();
    tty.run();
    expect(tty.sent).toEqual([PGDN, ":23\r", PGDN, PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("lost twice at the same line: stops with what it has", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    tty.skipScreen();
    tty.take().handlers.done(tty.port.screen()); // `:23` shows the same later page
    expect(tty.sent).toEqual([PGDN, ":23\r"]);
    expect(reading.state).toMatchObject({ stopped: "unexpected", phase: "idle", endLine: 23 });
    expect(reading.state.rows).toHaveLength(23);
  });

  test("the pager gone back into what was read: `:N`, nothing added twice", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    tty.answer();
    tty.skipScreen(":1\r");
    tty.run();
    expect(tty.sent).toEqual([PGDN, PGDN, ":45\r", PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("after `:N` a status row without line numbers is waited out", () => {
    const { tty } = open({ lines: linesOf("poll", 100) });
    tty.skipScreen();
    const { step } = tty.take();
    tty.pager.press(step.keys);
    const landed = factsOf(tty.pager.screen());
    const bare = { ...landed, status: { pageIndex: 1, pagePercent: 40, rowsUnknown: true } };
    expect(step.expect(bare)).toBe(false);
    expect(step.expect(landed)).toBe(true);
    expect(tty.sent).toEqual([PGDN, ":23\r"]);
  });

  test("PageDown lost on the way: sent once more", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 60) });
    tty.lose();
    tty.run();
    expect(tty.sent).toEqual([PGDN, PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("lost a second time: stops", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 60) });
    tty.lose();
    tty.lose();
    expect(tty.sent).toEqual([PGDN, PGDN]);
    expect(reading.state.stopped).toBe("unexpected");
  });

  test("an unknown screen: no key", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 60) });
    tty.shown = { ...tty.port.screen(), status: null, rowTexts: ["?"] };
    const { step, handlers } = tty.take();
    expect(step.expect(tty.shown)).toBe(true);
    handlers.done(tty.shown);
    expect(tty.sent).toEqual([PGDN]);
    expect(reading.state.stopped).toBe("unexpected");
    reading.pull();
    expect(tty.sent).toEqual([PGDN]);
  });
});

describe("the height changes while reading", () => {
  // PTT reads the PageDown in flight at the new height; the second page is up.
  test.each([
    ["taller: the page skipped is asked for with `:N`", 30, [PGDN, PGDN, ":45\r", PGDN, LEFT]],
    ["shorter: the larger overlap is left out", 20, [PGDN, PGDN, PGDN, PGDN, PGDN, LEFT]]
  ])("%s", (_, height, keys) => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    const seen = [];
    tty.onChanged = () => seen.push(texts(reading.state.rows));
    tty.answer();
    tty.pager.resize(height);
    tty.run();
    expect(tty.sent).toEqual(keys);
    expectWholeFile(reading, tty);
    // No row shown was ever lost, moved or repeated.
    for (const rows of seen) expect(texts(reading.state.rows).slice(0, rows.length)).toEqual(rows);
    expect(reading.state.size).toEqual({ rows: height, cols: 80 });
  });
});

describe("silence and a lost connection", () => {
  test("silence: the rows stay, a late answer is not added, pull() goes on", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 60) });
    tty.fail("timeout");
    expect(reading.state).toMatchObject({ stopped: "silent", phase: "idle" });
    tty.pager.press(PGDN); // the late answer
    expect(reading.state.rows).toHaveLength(23);
    expect(tty.sent).toEqual([PGDN]);
    reading.pull();
    tty.run();
    expect(tty.sent).toEqual([PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
    expect(reading.state.stopped).toBeNull();
  });

  // The page may still be on its way: a second PageDown would skip what follows it.
  test("pull() after the page never came: asks for it by its line, not one page further", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 60) });
    tty.fail("timeout");
    reading.pull();
    expect(tty.inFlight).toBe(":23\r");
    tty.run();
    expect(tty.sent).toEqual([PGDN, ":23\r", PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("pull() with the late page still on its way: no page is skipped", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 90) });
    tty.fail("timeout");
    reading.pull();
    // PTT answers the PageDown first, then `:23`: the same page twice.
    const { step, handlers } = tty.take();
    tty.pager.press(PGDN);
    const late = factsOf(tty.pager.screen());
    expect(step.expect(late)).toBe(true);
    tty.pager.press(step.keys);
    expect(factsOf(tty.pager.screen()).rowTexts).toEqual(late.rowTexts);
    handlers.done(late);
    tty.run();
    expect(tty.sent).toEqual([PGDN, ":23\r", PGDN, PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("disconnected: the rows stay, PTT is not home", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 60) });
    tty.fail("flushed");
    expect(reading.state).toMatchObject({ stopped: null, phase: "idle" });
    expect(reading.state.rows).toHaveLength(23);
    expect(reading.atHome).toBe(false);
    expect(reading.complete).toBe(false);
    expect(tty.sent).toEqual([PGDN]);
  });
});

describe("giveWay", () => {
  const gone = () => {
    const seen = [];
    return Object.assign((end) => seen.push(end.on), { seen });
  };

  test("at once: the page on its way is joined, then ← and no further PageDown", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    const done = gone();
    reading.giveWay(done);
    expect(done.seen).toEqual([]);
    tty.run();
    expect(tty.sent).toEqual([PGDN, LEFT]);
    expect(done.seen).toEqual(["left"]);
    expect(reading.state).toMatchObject({ phase: "idle", stopped: null, endLine: 45 });
    expect(reading.atHome).toBe(true);
  });

  test("in the middle, from changed(): the key decided next is ←", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    const done = gone();
    tty.onChanged = () => {
      if (reading.state.rows.length === 45 && !done.seen.length) {
        tty.onChanged = null;
        reading.giveWay(done);
      }
    };
    tty.run();
    expect(tty.sent).toEqual([PGDN, LEFT]);
    expect(done.seen).toEqual(["left"]);
  });

  test("at the end: done at once, no key", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 30) });
    tty.run();
    const done = gone();
    reading.giveWay(done);
    expect(done.seen).toEqual(["left"]);
    expect(tty.sent).toEqual([PGDN, LEFT]);
  });

  test("while ← is in flight: done when PTT is home", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 10) });
    const done = gone();
    reading.giveWay(done);
    tty.run();
    expect(tty.sent).toEqual([LEFT]);
    expect(done.seen).toEqual(["left"]);
  });

  test("before PTT answers `R`: the answer is left, not read on", () => {
    const tty = connect({ lines: linesOf("poll", 100) });
    const reading = new PageReading(tty.port);
    reading.giveWay(gone()); // the caller owns `R`: the module sees PTT at home
    tty.pager.press("R");
    reading.opened(factsOf(tty.pager.screen()));
    tty.run();
    expect(tty.sent).toEqual([LEFT]);
  });

  test("after silence, PTT still in the pager: ← without joining", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    tty.fail("timeout");
    tty.pager.press(PGDN);
    const done = gone();
    reading.giveWay(done);
    tty.run();
    expect(tty.sent).toEqual([PGDN, LEFT]);
    expect(done.seen).toEqual(["left"]);
    expect(reading.state.rows).toHaveLength(23);
  });

  test("the page in flight never comes: failed", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    const done = gone();
    reading.giveWay(done);
    tty.fail("timeout");
    expect(done.seen).toEqual(["failed"]);
    expect(tty.sent).toEqual([PGDN]);
  });

  test("PageDown lost while giving way: ← instead of sending it again", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    const done = gone();
    reading.giveWay(done);
    tty.lose();
    tty.run();
    expect(tty.sent).toEqual([PGDN, LEFT]);
    expect(done.seen).toEqual(["left"]);
  });

  test("a lost page while giving way: ← and no `:N`", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    reading.giveWay(gone());
    tty.skipScreen();
    tty.run();
    expect(tty.sent).toEqual([PGDN, LEFT]);
  });
});

describe("readOn", () => {
  // Two pages of a longer file read, then PTT brought back to the list.
  function halfRead(options = {}) {
    const { tty, reading } = open({ lines: linesOf("poll", 100), ...options });
    reading.giveWay(() => {});
    tty.run();
    tty.sent.length = 0;
    return { tty, reading };
  }

  test("the same first page: `:N` to the last end line, then on", () => {
    const { tty, reading } = halfRead();
    reading.readOn();
    tty.run();
    expect(tty.sent).toEqual(["R", ":45\r", PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
    expect(reading.state.stopped).toBeNull();
  });

  test("a new instance reads on from the rows an earlier one holds", () => {
    const { tty, reading: first } = halfRead();
    const reading = new PageReading(tty.port, { held: first.state });
    reading.readOn();
    tty.run();
    expect(tty.sent).toEqual(["R", ":45\r", PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });

  test("a poll closed meanwhile: the rows stay, ←", () => {
    const { tty, reading } = halfRead();
    const before = reading.state.rows;
    tty.pager.prepend(linesOf("newer", 12));
    reading.readOn();
    tty.run();
    expect(tty.sent).toEqual(["R", LEFT]);
    expect(reading.state).toMatchObject({ stopped: "changed", phase: "idle" });
    expect(reading.state.rows).toBe(before);
    expect(reading.atHome).toBe(true);
  });

  test("the results are gone: space, the rows stay", () => {
    const { reading: first } = halfRead();
    const tty = connect({ lines: [], empty: true });
    const reading = new PageReading(tty.port, { held: first.state });
    reading.readOn();
    tty.run();
    expect(tty.sent).toEqual(["R", " "]);
    expect(reading.state.stopped).toBe("changed");
    expect(reading.state.rows).toHaveLength(45);
  });

  test("another height: paged from the top, the rows replaced once past them", () => {
    const { tty, reading } = halfRead();
    tty.pager.resize(30);
    reading.readOn();
    tty.answer(); // `R`
    expect(reading.state).toMatchObject({ endLine: 45, size: { rows: 24, cols: 80 } });
    tty.run();
    expect(tty.sent).toEqual(["R", PGDN, PGDN, PGDN, LEFT]);
    expect(tty.changes.filter((c) => c.phase === "reading").map((c) => c.rows)).not.toContain(29);
    expectWholeFile(reading, tty);
    expect(reading.state.size).toEqual({ rows: 30, cols: 80 });
  });

  test("another height and the file got shorter: the rows stay", () => {
    const { reading: first } = halfRead();
    const tty = connect({ lines: linesOf("poll", 40), rows: 30 });
    const reading = new PageReading(tty.port, { held: first.state });
    reading.readOn();
    tty.run();
    expect(tty.sent).toEqual(["R", PGDN, LEFT]);
    expect(reading.state.stopped).toBe("changed");
    expect(reading.state.rows).toHaveLength(45);
  });

  test("another height with a poll on top: stops at the first page", () => {
    const { tty, reading } = halfRead();
    tty.pager.resize(30);
    tty.pager.prepend(linesOf("newer", 12));
    reading.readOn();
    tty.run();
    expect(tty.sent).toEqual(["R", LEFT]);
    expect(reading.state.stopped).toBe("changed");
  });

  test("another width: nothing can be compared, the rows stay", () => {
    const { tty, reading: first } = halfRead();
    const held = { ...first.state, size: { rows: 24, cols: 100 } };
    const reading = new PageReading(tty.port, { held });
    reading.readOn();
    tty.run();
    expect(tty.sent).toEqual(["R", LEFT]);
    expect(reading.state).toMatchObject({ stopped: "changed", phase: "idle" });
    expect(reading.state.rows).toBe(held.rows);
  });

  test("`R` unanswered: pull() still compares the late first page", () => {
    const { tty, reading } = halfRead();
    tty.pager.prepend(linesOf("newer", 12));
    reading.readOn();
    tty.fail("timeout");
    tty.pager.press("R");
    reading.pull();
    tty.run();
    expect(tty.sent).toEqual(["R", LEFT]);
    expect(reading.state.stopped).toBe("changed");
  });

  test("nothing is asked from another screen than the rest page", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 100) });
    tty.fail("flushed");
    reading.readOn();
    expect(tty.sent).toEqual([PGDN]);
  });

  test("nothing is asked once complete", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 30) });
    tty.run();
    reading.readOn();
    reading.pull();
    expect(tty.sent).toEqual([PGDN, LEFT]);
  });

  test("pull() on the rest page reads on", () => {
    const { tty, reading } = halfRead();
    reading.pull();
    tty.run();
    expect(tty.sent).toEqual(["R", ":45\r", PGDN, PGDN, LEFT]);
    expectWholeFile(reading, tty);
  });
});

// What the page that holds a reading answers input_page with: while it is true,
// article easy reading neither reads nor pages PTT's screens.
describe("the reading as a page over a list", () => {
  const holds = (reading) => listScreenPageHolding({ pollResults: reading });

  test("holds from the first page until PTT is home, not after it moves on", () => {
    const tty = connect({ lines: linesOf("poll", 60) });
    expect(holds(new PageReading(tty.port))).toBe(false);
    const { reading } = ask(tty);
    const seen = [];
    tty.onChanged = (r) => seen.push(holds(r));
    expect(reading.over).toBe("list");
    expect(holds(reading)).toBe(true);
    tty.run();
    expect(seen.slice(0, -1).every(Boolean)).toBe(true);
    expect(holds(reading)).toBe(false);
    // An article opened over the page: PTT is elsewhere, and not the reading's.
    tty.shown = { ...tty.port.screen(), atRest: false };
    expect(holds(reading)).toBe(false);
  });

  test("goes on holding after a stop with PTT in the pager, and while asked again", () => {
    const { tty, reading } = open({ lines: linesOf("poll", 60) });
    tty.fail("timeout");
    expect(holds(reading)).toBe(true);
    reading.giveWay(() => {});
    tty.run();
    expect(holds(reading)).toBe(false);
    reading.readOn();
    expect(holds(reading)).toBe(true);
    tty.run();
    expect(holds(reading)).toBe(false);
  });
});

describe("readScreen", () => {
  const screen = (last, extra = {}) => ({
    complete: true,
    status: null,
    rows: [],
    rowTexts: ["", last],
    ...extra
  });

  test.each([
    ["page", screen("", { status: { pagePercent: 40 } }), PGDN],
    ["end", screen("", { status: { pagePercent: 100 } }), LEFT],
    ["question", screen(" ★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]"), "n"],
    ["notice", screen(" ◆ 目前沒有任何投票的結果。          [按任意鍵繼續] "), " "],
    ["pause", screen("▄▄▄ 請按任意鍵繼續 ▄▄▄"), " "],
    ["unknown", screen(" 文章列表 "), null],
    ["unknown", screen("", { status: { pagePercent: 40 }, complete: false }), null]
  ])("%s", (kind, facts, key) => {
    expect(readScreen(facts)).toMatchObject({ kind, key });
  });
});
