// @unit-env browser
// An animated board entry screen (#292, src/js/board_movie.js): PTT's own screen on a
// page over the held list, the keys that reach PTT raw and the way back. PTT's
// screens are fed through PttChrome's own TermBuf/AnsiParser; the list session and the
// command queue are stubs that record what the page asks of them. Every screen is
// invented; the shapes follow bbs.c#b_notes (more(notes, NA), then pressanykey) and
// pmore's movie footers. How the page opens, and a still one: board_notes.test.js.
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import { BoardMovie } from "../../src/js/board_movie";
import { pollHintText } from "../../src/js/board_note_skip";
import { screenPageKeyBytes } from "../../src/js/screen_copy";
import { ListSession } from "../../src/js/list_session";
import { inputPage } from "../../src/js/input_page";
import { renderScreen } from "../../src/js/term_ui";
import { i18n, setupI18n } from "../../src/js/i18n";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { mobileToolbarContext } from "../../src/js/mobile_toolbar";
import { UNSUPPORTED_KEY_HINT, unsupportedPasteHint } from "../../src/js/unsupported_hint";

vi.mock("../../src/js/term_ui", async (importOriginal) => ({
  ...(await importOriginal()),
  renderScreen: vi.fn(() => ({ release: vi.fn() })),
}));

const COLS = 80;
const ROWS = 24;
const at = (row, col = 0) => "\x1b[" + (row + 1) + ";" + (col + 1) + "H";
const BAR = "\x1b[1;34;44m" + "▄".repeat(15) + " \x1b[37m請按任意鍵繼續\x1b[34m " + "▄".repeat(15) + "\x1b[m";
const CLEAR = "\x1b[H\x1b[2J";

// A movie's coloured last frame, then pressanykey.
const PAUSE = CLEAR + at(3, 10) + "\x1b[1;33m歡迎來到測試板\x1b[m" + at(5, 10) + "\x1b[32m請先閱讀板規\x1b[m" +
  at(ROWS - 1) + BAR + at(ROWS - 1, 79);
// A movie frame and an interactive one.
const frame = (n) => CLEAR + at(6, 10) + "\x1b[1;36m動畫第 " + n + " 幀\x1b[m" +
  at(ROWS - 1) + " >>> 動畫播放中... 可按 q, Ctrl-C 或其它任意鍵停止" + at(ROWS - 1, 79);
const INTERACTIVE = CLEAR + at(6, 10) + "請選擇 (1) 或 (2)" +
  at(ROWS - 1) + " >> 請輸入選項:  (互動式動畫播放中，可按 q 或 Ctrl-C 中斷)" + at(ROWS - 1, 79);
// A message of PTT's the page does not know to wait for a key.
const VMSG = CLEAR + at(ROWS - 1) + " ◆ 系統忙碌中 [按任意鍵繼續]" + at(ROWS - 1, 79);
// PTT's article list again (the stub list session says it shows the held list).
const LIST = CLEAR + "【板主:someone】     看板《C_Chat》" + at(3) + ">  1234 + 1/01 tester   □ 測試";

// Where the page is asked from (ListSession.pagePlace).
const PLACE = { board: "C_Chat", selectMode: false };

const key = (k, extra) => ({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...extra });
const flush = () => new Promise((r) => queueMicrotask(r));

describe("an animated board entry screen (#292)", () => {
  beforeAll(() => {
    loadBig5Tables();
    setupI18n();
  });
  let main;
  // Every controller a test made: its page and window listener go with the test.
  const made = [];
  beforeEach(() => {
    vi.useFakeTimers();
    renderScreen.mockClear();
    main = document.createElement("div");
    document.body.appendChild(main);
  });
  afterEach(() => {
    made.splice(0).forEach((movie) => movie.reset());
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    main.remove();
    document.querySelectorAll("[data-board-notes-page], [data-board-notes-leaving]").forEach((n) => n.remove());
  });

  // A core on a board's article list: `ls.held` says whether PTT's screen is
  // the list again (ListSession.standsOn).
  function liveCore() {
    const buf = new TermBuf(COLS, ROWS);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, charset: "big5", blinkOn: false });
    buf.useMouseBrowsing = false;
    buf.listRenderMode = "buffer";
    const parser = new AnsiParser(buf);
    const hints = [];
    const modals = new Set();
    const dismissers = [];
    const ls = {
      held: false,
      standsOn: vi.fn(function () {
        return this.held;
      }),
      pageHold: vi.fn(),
      pageRelease: vi.fn(),
    };
    // The keys the page sends, one command each.
    const steps = [];
    const core = {
      mobile: false,
      buf,
      listSession: ls,
      commandQueue: { enqueue: (step) => steps.push(step) },
      activeListSession: () => ls,
      _openModals: modals,
      _screenContext: { appBar: { kind: "list", title: "C_Chat" } },
      view: {
        mainDisplay: main,
        chh: 20,
        textFontPx: (chh) => chh - 2,
        flashListHint: (text, ms, level) => hints.push([text, level]),
        navigationEnded: vi.fn(),
      },
      setModalOpen: (s, open) => (open ? modals.add(s) : modals.delete(s)),
      registerSheetDismiss: (fn) => {
        dismissers.push(fn);
        return () => dismissers.splice(dismissers.indexOf(fn), 1);
      },
      _refreshScreenContext: vi.fn(),
      sendMachineBytes: vi.fn(() => true),
    };
    core.boardMovie = new BoardMovie(core);
    made.push(core.boardMovie);
    // PTT draws a screen and goes quiet (the settle every follower waits for).
    const feed = (screen) => {
      parser.feed(u2b(screen));
      vi.advanceTimersByTime(300);
    };
    main.style.setProperty("font-family", "MingLiu, SymMingLiu, monospace", "important");
    feed(LIST);
    currentBuf = buf;
    return { core, ls, steps, buf, feed, hints, modals, dismissers, movie: core.boardMovie };
  }

  // PTT's answer to `b` is a movie: the page shows it.
  function shown(screen = frame(1)) {
    const t = liveCore();
    t.feed(screen);
    t.movie.play(PLACE);
    expect(t.movie.phase).toBe("shown");
    return t;
  }

  const pageEl = () => document.querySelector("[data-board-notes-page]");
  const lastRender = () => renderScreen.mock.calls[renderScreen.mock.calls.length - 1];
  // The copy's rows as text, read the way PTT's buffer reads its own.
  let currentBuf = null;
  const renderedText = (call) => call[0].map((_, r) => currentBuf.getRowText(r, 0, COLS, call[0])).join("\n");

  test("it opens over the held list and owns the wire until the list is back", () => {
    const { core, ls, steps, movie, modals, dismissers } = shown();
    expect(steps).toEqual([]);
    expect(ls.pageHold).toHaveBeenCalledExactlyOnceWith(movie);
    expect(movie.holding).toBe(true);
    expect([...modals]).toEqual(["boardNotes"]);
    expect(dismissers).toHaveLength(1);
    expect(serializedOpHint(core)).toBe(i18n("boardNotes_busy"));
  });

  test("the page shows PTT's whole screen, its colours and footer, copied from the buffer", () => {
    const { core, buf, movie, feed } = shown();
    feed(PAUSE);
    const page = pageEl();
    expect(page).not.toBeNull();
    expect(page.getAttribute("role")).toBe("dialog");
    const root = page.querySelector(".screenPageScreen");
    expect(root.getAttribute("data-stack-layer")).toBe("boardNotes");
    expect(root.style.width).toBe((20 / 2) * COLS + "px");
    expect(root.style.fontSize).toBe("18px");
    // The terminal's own font face, which keeps ASCII at half a cell.
    expect(root.style.getPropertyValue("font-family")).toContain("SymMingLiu");
    expect(root.style.getPropertyPriority("font-family")).toBe("important");
    const call = lastRender();
    expect(call[1]).toBe(20);
    expect(call[4]).toBe(root);
    expect(call[5]).toMatchObject({ pageState: 0, debugRecordButton: false, lightsButton: false });
    // The rows are copies: PTT's buffer is written in place by the next frame.
    expect(call[0]).toHaveLength(ROWS);
    expect(call[0][3]).not.toBe(buf.lines[3]);
    expect(call[0][3][10]).not.toBe(buf.lines[3][10]);
    const text = renderedText(call);
    expect(text).toContain("歡迎來到測試板");
    expect(text).toContain("請按任意鍵繼續");
    // Colours come along: the greeting is bright yellow.
    expect(call[0][3][10]).toMatchObject({ fg: 3, bright: true });
    expect(movie.appBar()).toMatchObject({ kind: "other", title: i18n("boardNotes_title"), subtitle: "C_Chat" });
    expect(movie.ownsInput()).toBe(true);
    expect(inputPage(core)).toBe(movie);
    expect(mobileToolbarContext(core)).toMatchObject({ queryPage: true, locked: false, boardNotes: false });
  });

  // PTT asks its poll question after the entry screen (bbs.c#b_notes, #416):
  // the way back declines it (晚點再說, Ctrl-C) once it is seen, and the list
  // comes back with the hint that the board, named, runs a poll.
  const running = () => pollHintText("C_Chat");
  const POLL = CLEAR + "本看板正在進行以下投票：" + at(2) + "(1) 板規修訂意見調查" +
    at(ROWS - 2) + "現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : " + at(ROWS - 2, 50);

  test("the poll question on the way back: declined with Ctrl-C, then the list and the hint", async () => {
    const { ls, steps, movie, feed, hints } = shown();
    feed(PAUSE);
    expect(movie.takeKey(key("x"))).toBe(true);
    const step = steps[0];
    expect(step).toMatchObject({ keys: " " });
    feed(POLL);
    step.onDone(step.expect());
    expect(steps).toHaveLength(2);
    const decline = steps[1];
    expect(decline).toMatchObject({ keys: "\x03", kind: "board-notes-leave" });
    feed(LIST);
    ls.held = true;
    decline.onDone(decline.expect());
    await flush();
    expect(movie.phase).toBe("idle");
    expect(ls.pageRelease).toHaveBeenCalledTimes(1);
    expect(hints.map(([text]) => text)).toEqual([running()]);
  });

  test("a movie: every settled frame is drawn again, keys reach PTT raw, q stops it, then one key for pressanykey", async () => {
    const { core, ls, steps, movie, feed, hints } = shown(frame(1));
    expect(renderedText(lastRender())).toContain("動畫第 1 幀");
    feed(frame(2));
    expect(renderedText(lastRender())).toContain("動畫第 2 幀");
    // Typed keys go to PTT as they are.
    for (const [e, bytes] of [
      [key("x"), "x"],
      [key("ArrowUp"), "\x1b[A"],
      [key("Enter"), "\r"],
      [key("c", { altKey: true }), "\x03"],
      [key("2"), "2"],
    ]) {
      expect(movie.takeKey(e)).toBe(true);
      expect(core.sendMachineBytes).toHaveBeenLastCalledWith(bytes);
    }
    expect(movie.phase).toBe("shown");
    expect(steps).toEqual([]);
    expect(hints).toEqual([]);
    // q leaves: PTT gets q, judged anew after each answer.
    const sent = core.sendMachineBytes.mock.calls.length;
    expect(movie.takeKey(key("q"))).toBe(true);
    expect(core.sendMachineBytes).toHaveBeenCalledTimes(sent);
    expect(pageEl()).toBeNull();
    const first = steps[0];
    expect(first.keys).toBe("q");
    // A movie frame drawn before q arrived is no answer.
    feed(frame(3));
    expect(first.expect()).toBe(false);
    feed(PAUSE);
    const answer = first.expect();
    expect(answer.again).toMatchObject({ action: "skip", key: " ", shape: "pause" });
    first.onDone(answer);
    const second = steps[1];
    expect(second.keys).toBe(" ");
    feed(LIST);
    ls.held = true;
    second.onDone(second.expect());
    await flush();
    expect(movie.phase).toBe("idle");
    expect(ls.pageRelease).toHaveBeenCalledTimes(1);
    // The page stopped following PTT's frames.
    const renders = renderScreen.mock.calls.length;
    feed(frame(4));
    expect(renderScreen).toHaveBeenCalledTimes(renders);
  });

  test("an interactive movie takes the reader's choices; Esc and ← leave with q", () => {
    const { core, steps, movie } = shown(INTERACTIVE);
    expect(movie.takeKey(key("1"))).toBe(true);
    expect(core.sendMachineBytes).toHaveBeenLastCalledWith("1");
    expect(movie.takeKey(key("Escape"))).toBe(true);
    expect(steps[0].keys).toBe("q");
    // ← on another run.
    const other = shown(INTERACTIVE);
    expect(other.movie.takeKey(key("ArrowLeft"))).toBe(true);
    expect(other.steps[0].keys).toBe("q");
  });

  test("a movie that ends in pressanykey keeps its last frame until the reader leaves; any key then leaves", () => {
    const { core, steps, movie, feed } = shown(frame(1));
    feed(PAUSE);
    expect(movie.phase).toBe("shown");
    expect(renderedText(lastRender())).toContain("請按任意鍵繼續");
    expect(movie.takeKey(key("x"))).toBe(true);
    expect(core.sendMachineBytes).not.toHaveBeenCalled();
    expect(steps[0].keys).toBe(" ");
  });

  test("PTT draws the list by itself (a key stopped the movie): the list takes its frame back under the page, leaving only closes it", async () => {
    const { core, ls, steps, movie, feed, hints } = shown(frame(1));
    const renders = renderScreen.mock.calls.length;
    ls.held = true;
    feed(LIST);
    expect(movie.phase).toBe("ended");
    // The page keeps the movie's last frame.
    expect(renderScreen).toHaveBeenCalledTimes(renders);
    await flush();
    expect(ls.pageRelease).toHaveBeenCalledTimes(1);
    expect(movie.holding).toBe(false);
    expect(movie.pageShown).toBe(true);
    expect(pageEl()).not.toBeNull();
    // Keys reach no one: PTT shows the list.
    expect(movie.takeKey(key("x"))).toBe(true);
    expect(core.sendMachineBytes).not.toHaveBeenCalled();
    expect(hints).toEqual([[UNSUPPORTED_KEY_HINT, "error"]]);
    expect(movie.takeKey(key("q"))).toBe(true);
    expect(pageEl()).toBeNull();
    expect(movie.phase).toBe("idle");
    expect(steps).toEqual([]);
    expect(ls.pageRelease).toHaveBeenCalledTimes(1);
  });

  test("leaving in the same task as the list came back resumes the list once", () => {
    const { ls, movie, feed } = shown(frame(1));
    ls.held = true;
    feed(LIST);
    movie.dismiss();
    expect(movie.phase).toBe("idle");
    expect(ls.pageRelease).toHaveBeenCalledTimes(1);
  });

  // A tap on the page (a click on a desktop; the page's click listener, real
  // taps in the offline specs) is any key where any key will do.
  test("a tap leaves on pressanykey and once PTT drew the list; during a movie it does nothing", () => {
    const pause = shown();
    pause.feed(PAUSE);
    pause.movie._tap();
    expect(pause.movie.phase).toBe("leaving");
    expect(pause.steps[0].keys).toBe(" ");
    const playing = shown(frame(1));
    playing.movie._tap();
    playing.movie._tap();
    expect(playing.movie.phase).toBe("shown");
    expect(playing.steps).toEqual([]);
    expect(playing.core.sendMachineBytes).not.toHaveBeenCalled();
    // The movie ended in pressanykey: now a tap leaves.
    playing.feed(PAUSE);
    playing.movie._tap();
    expect(playing.movie.phase).toBe("leaving");
    const ended = shown(frame(1));
    ended.ls.held = true;
    ended.feed(LIST);
    expect(ended.movie.phase).toBe("ended");
    ended.movie._tap();
    expect(ended.movie.phase).toBe("idle");
    expect(ended.steps).toEqual([]);
    expect(pageEl()).toBeNull();
  });

  test("a tap with a sheet over the page, or one that ended a text selection, does nothing", () => {
    const { movie, modals, steps, feed } = shown();
    feed(PAUSE);
    modals.add("more");
    movie._tap();
    expect(movie.phase).toBe("shown");
    modals.delete("more");
    const text = document.querySelector("[data-board-notes-page] .screenPageScreen");
    text.textContent = "selected text";
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    movie._tap();
    expect(movie.phase).toBe("shown");
    window.getSelection().removeAllRanges();
    movie._tap();
    expect(movie.phase).toBe("leaving");
    expect(steps).toHaveLength(1);
  });

  test("a screen not known to wait for a key: leaving is refused with a hint, the page stays", () => {
    const { steps, movie, feed, hints } = shown();
    feed(VMSG);
    expect(movie.takeKey(key("Escape"))).toBe(true);
    expect(movie.phase).toBe("shown");
    expect(pageEl()).not.toBeNull();
    expect(steps).toEqual([]);
    expect(hints).toEqual([[i18n("boardNotes_wait"), "error"]]);
  });

  test("a way back with no answer: the page comes back with the hint; with the list, the list takes it", async () => {
    const { ls, steps, movie, hints, feed } = shown();
    feed(PAUSE);
    movie.dismiss();
    steps[0].onFail();
    expect(movie.phase).toBe("shown");
    expect(pageEl()).not.toBeNull();
    expect(hints).toEqual([[i18n("boardNotes_failed"), "error"]]);
    // Leave again; this time PTT shows the list after all.
    movie.dismiss();
    ls.held = true;
    steps[1].onFail();
    expect(movie.phase).toBe("idle");
    expect(ls.pageRelease).toHaveBeenCalledTimes(1);
    expect(hints).toHaveLength(2);
    // A key that never went out (the queue was emptied).
    const t = shown();
    t.movie.dismiss();
    t.steps[0].onFlushed();
    expect(t.movie.phase).toBe("shown");
  });

  test("the keyboard: the browser keeps its own keys; the keypad's keys with no bytes are refused", () => {
    const { core, movie, hints } = shown(frame(1));
    expect(movie.takeKey(key("F5"))).toBe(false);
    expect(movie.takeKey(key("Shift"))).toBe(false);
    expect(movie.takeKey(key("c", { ctrlKey: true }))).toBe(false);
    expect(movie.takeKey(key("ArrowLeft", { altKey: true }))).toBe(false);
    expect(movie.takeKey(key("r", { metaKey: true }))).toBe(false);
    expect(core.sendMachineBytes).not.toHaveBeenCalled();
    expect(hints).toEqual([]);
    // The keypad's Ctrl+C reaches PTT (q and Ctrl-C always stop a movie).
    expect(movie.takeKey(key("c", { ctrlKey: true }), true)).toBe(true);
    expect(core.sendMachineBytes).toHaveBeenLastCalledWith("\x03");
    expect(movie.takeKey(key("F5"), true)).toBe(true);
    expect(hints).toEqual([[UNSUPPORTED_KEY_HINT, "error"]]);
    // Text that is no single key.
    expect(movie.refuseText("abc", "paste")).toBe(true);
    expect(hints[1]).toEqual([unsupportedPasteHint("進板畫面"), "error"]);
    expect(screenPageKeyBytes(key("Home"))).toBe("\x1b[1~");
  });

  test("the page's window listener takes a typed key before the terminal", () => {
    const { core } = shown(frame(1));
    const e = new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true });
    window.dispatchEvent(e);
    expect(core.sendMachineBytes).toHaveBeenCalledWith("x");
    expect(e.defaultPrevented).toBe(true);
  });

  test("a sheet over the page keeps its own keys", () => {
    const { core, movie, modals } = shown();
    modals.add("more");
    expect(movie.ownsInput()).toBe(false);
    expect(inputPage(core)).toBe(null);
    expect(movie.takeKey(key("q"))).toBe(false);
    expect(movie.phase).toBe("shown");
  });

  test("the system Back over the page leaves it", () => {
    const { steps, movie, dismissers, feed } = shown();
    feed(PAUSE);
    dismissers[0]();
    expect(movie.phase).toBe("leaving");
    expect(steps[0].keys).toBe(" ");
  });

  test("a disconnect drops the page and everything it holds without touching the list", () => {
    const { core, ls, movie, modals, dismissers } = shown(frame(1));
    movie.reset();
    expect(pageEl()).toBeNull();
    expect(movie.phase).toBe("idle");
    expect(modals.size).toBe(0);
    expect(dismissers).toHaveLength(0);
    expect(ls.pageRelease).not.toHaveBeenCalled();
    expect(serializedOpHint(core)).toBe(null);
  });
});

// The list session's quiet probe reads the screen as it is, settled or not.
// While the page holds the list, PTT can draw the list on its own (a key on the
// page stopped a movie) and the probe can read it before it settles: taking it
// back there loses the held board (rebuilt and refilled, a jump sent behind
// it). The page takes the list back itself on the settled frame (CI race).
describe("the list session's quiet probe while the page holds the list", () => {
  function heldSession(holding) {
    return {
      state: "functionMode",
      _holdReason: "passthrough",
      _core: { boardMovie: { holding } },
      _autoResumeEnabled: () => true,
      _lastServerActivityAt: -Infinity,
      _lastUserByteAt: -Infinity,
      _queue: { inFlightKind: null },
      _termBuf: {},
      _collectFacts: () => ({ kind: "clean-list" }),
      _settleEvent: () => ({}),
      _scheduleResumeProbe: vi.fn(),
      _dispatch: vi.fn(function () {
        this.state = "active";
      }),
      _view: { flashListHint: vi.fn() },
    };
  }

  test("does not take the list back while the page holds it", () => {
    const s = heldSession(true);
    ListSession.prototype._tryResumeProbe.call(s);
    expect(s._dispatch).not.toHaveBeenCalled();
    expect(s._scheduleResumeProbe).not.toHaveBeenCalled();
    expect(s.state).toBe("functionMode");
  });

  test("the page's own resume (landed) and a page no longer holding take it back", () => {
    const landed = heldSession(true);
    ListSession.prototype._tryResumeProbe.call(landed, true);
    expect(landed.state).toBe("active");
    const idle = heldSession(false);
    ListSession.prototype._tryResumeProbe.call(idle);
    expect(idle.state).toBe("active");
  });
});
