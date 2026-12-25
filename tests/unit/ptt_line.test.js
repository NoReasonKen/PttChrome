// The one clock for PTT's silence, and the count of the screen clears it owes
// (ptt_line.js). How a command uses both is in command_queue.test.js.
import { PttLine, SILENCE_MS, HINT_MS, TICK_MS } from "../../src/js/ptt_line";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("PTT's silence", () => {
  const setup = () => {
    const told = [];
    const line = new PttLine({
      onSlow: step => told.push(["slow", step]),
      onGiveUp: (step, ms) => told.push(["gave up", step, ms]),
    });
    return { line, told };
  };

  test("a wait ends after 4.5 s without a byte, and is recorded with its step", () => {
    const { line, told } = setup();
    const fn = vi.fn();
    line.whenSilent(fn, { step: "open" });
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledExactlyOnceWith(SILENCE_MS);
    expect(told.at(-1)).toEqual(["gave up", "open", SILENCE_MS]);
    expect(vi.getTimerCount(), "nothing is left running").toBe(0);
  });

  test("every byte starts the silence anew, however long the whole wait takes", () => {
    const { line } = setup();
    const fn = vi.fn();
    line.whenSilent(fn);
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(4000);
      line.noteReceived();
    }
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SILENCE_MS);
    expect(fn).toHaveBeenCalledOnce();
  });

  test("a wait begun while PTT is silent counts from its own start", () => {
    const { line } = setup();
    const first = vi.fn(), second = vi.fn();
    line.whenSilent(first);
    vi.advanceTimersByTime(3333);
    line.whenSilent(second);
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(second).toHaveBeenCalledOnce();
  });

  test("a cancelled wait is over", () => {
    const { line, told } = setup();
    const fn = vi.fn();
    line.whenSilent(fn)();
    vi.advanceTimersByTime(60000);
    expect(fn).not.toHaveBeenCalled();
    expect(told).toEqual([]);
  });

  test("a wait that asks for more time is not a give-up", () => {
    const { line, told } = setup();
    line.whenSilent(() => false, { step: "open" });
    vi.advanceTimersByTime(SILENCE_MS);
    expect(told.map(t => t[0])).not.toContain("gave up");
  });

  test("whenElapsed ends on the page's time, whatever PTT sends", () => {
    const { line } = setup();
    const fn = vi.fn();
    line.whenElapsed(fn, 2000);
    vi.advanceTimersByTime(1500);
    line.noteReceived();
    vi.advanceTimersByTime(500);
    expect(fn).toHaveBeenCalledOnce();
  });

  // The page's clock goes on while it does not run: its timers come late.
  const sleep = ms => vi.setSystemTime(Date.now() + ms);

  test("a phone waking from sleep counts one tick, and reads what PTT sent first", () => {
    const { line } = setup();
    const fn = vi.fn();
    line.whenSilent(fn);
    vi.advanceTimersByTime(4000);
    sleep(600000);
    vi.advanceTimersByTime(TICK_MS);
    expect(fn, "the late tick ends nothing").not.toHaveBeenCalled();
    line.noteReceived();
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledOnce();
  });

  test("a sleep early in the wait leaves the rest of the wait", () => {
    const { line } = setup();
    const fn = vi.fn();
    line.whenSilent(fn);
    vi.advanceTimersByTime(TICK_MS);
    sleep(600000);
    vi.advanceTimersByTime(3000);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledOnce();
  });

  test("the slow hint comes once a wait, and ends when PTT speaks", () => {
    const { line, told } = setup();
    line.whenSilent(() => {}, { step: "open" });
    vi.advanceTimersByTime(HINT_MS - 1);
    expect(told).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(told).toEqual([["slow", "open"]]);
    line.noteReceived();
    expect(told).toEqual([["slow", "open"], ["slow", null]]);
    vi.advanceTimersByTime(3000);
    expect(told, "not a second time").toHaveLength(2);
  });

  test("a wait answered while the hint is up takes it away", () => {
    const { line, told } = setup();
    const cancel = line.whenSilent(() => {}, { step: "open" });
    vi.advanceTimersByTime(2000);
    cancel();
    expect(told).toEqual([["slow", "open"], ["slow", null]]);
  });

  test("a short look at the silence is neither a hint nor a give-up", () => {
    const { line, told } = setup();
    line.whenSilent(() => {}, { ms: 2000 });
    vi.advanceTimersByTime(10000);
    expect(told).toEqual([]);
  });
});

describe("the clears PTT owes", () => {
  let clears, screen, line;
  beforeEach(() => {
    clears = 0;
    screen = "list";
    line = new PttLine({ serverClears: () => clears, screen: () => screen });
  });
  // The app's order: the mark, then the bytes go out.
  const send = keys => {
    const mark = line.mark(keys);
    line.noteSent(keys);
    return mark;
  };
  // PTT's bytes: the screen after them, and the clears among them.
  const receive = (shown, cleared = 0) => {
    clears += cleared;
    screen = shown;
    line.noteReceived();
    return { serverClears: clears };
  };

  test("keys with their own \\f are answered by their own clear, not by an earlier one", () => {
    send("\f");
    const mark = send("5\r\f");
    expect(line.answers(mark, receive("list", 1)), "the redraw asked for before").toBe(false);
    expect(line.answers(mark, receive("list", 1))).toBe(true);
  });

  test("a screen that reads otherwise can be the answer while a clear is missing", () => {
    send("\f");
    const mark = send("\r");
    expect(line.answers(mark, receive("article"))).toBe(true);
  });

  test("the settle that brings the last owed clear is doubted once", () => {
    send("\f");
    const mark = send("\r");
    receive("list", 1);
    expect(line.mayBeOwedRedraw(mark, null)).toBe(true);
    expect(line.mayBeOwedRedraw(mark, null)).toBe(false);
  });

  test("without a clear counter every screen may be the answer", () => {
    line = new PttLine();
    expect(line.answers(send("5\r\f"), {})).toBe(true);
  });

  test("a new connection owes nothing", () => {
    send("\f\f");
    line.reset();
    expect(line.answers(send("\r"), receive("list"))).toBe(true);
  });

  describe("a clear PTT sends on its own", () => {
    test("before anything was asked (login, a profile page) it answers nothing later", () => {
      receive("login", 1);
      receive("menu", 1);
      const mark = send("\r\f");
      expect(line.answers(mark, receive("menu")), "no clear yet").toBe(false);
      expect(line.answers(mark, receive("board", 1))).toBe(true);
    });

    // The one miscount an unasked clear can cause: it comes between a \f and
    // its answer. The screen it brings can then be read as the answer; the
    // next marks count from the clears that came, so nothing lasts.
    test("while a redraw is owed it is taken for that one, and the next keys count anew", () => {
      const first = send("\r\f");
      expect(line.answers(first, receive("resized list", 1))).toBe(true);
      const second = send("\r\f");
      expect(line.answers(second, receive("article", 1)), "the first redraw, late").toBe(true);
      receive("article", 1);
      const third = send("q\f");
      expect(line.answers(third, receive("article"))).toBe(false);
      expect(line.answers(third, receive("list", 1))).toBe(true);
    });

    test("PTT's silence never makes it a debt", () => {
      receive("profile", 1);
      vi.advanceTimersByTime(60000);
      expect(line.answers(send("q"), receive("profile"))).toBe(true);
    });
  });

  describe("a \\f PTT threw away (typed ahead of the board list's help)", () => {
    test("PTT answered something else and went silent: the clear is lost", () => {
      send("h\f");
      receive("help");
      vi.advanceTimersByTime(SILENCE_MS - 1);
      expect(line.beforeOwedClears(send("q\f"), { serverClears: clears + 1 }), "still owed").toBe(true);
    });

    test("after 4.5 s of silence the next keys wait for their own clear alone", () => {
      send("h\f");
      receive("help");
      vi.advanceTimersByTime(SILENCE_MS);
      expect(line.answers(send("q\f"), receive("list", 1))).toBe(true);
    });

    test("a PTT that said nothing at all still owes the redraw", () => {
      send("\r\f");
      vi.advanceTimersByTime(60000);
      const mark = send("q\f");
      expect(line.answers(mark, receive("list", 1)), "the first answer, a minute late").toBe(false);
      expect(line.answers(mark, receive("list", 1))).toBe(true);
    });

    test("an answered command without its own \\f forgets the clears that are missing", () => {
      send("\f");
      const mark = send("\r");
      const settle = receive("article");
      expect(line.answers(mark, settle)).toBe(true);
      line.forgetLostRedraws(mark, settle);
      expect(line.answers(send("q\f"), receive("list", 1))).toBe(true);
    });
  });
});
