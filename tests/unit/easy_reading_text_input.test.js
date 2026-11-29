// Text that reaches PTT without a key event (an input method, a paste) while
// an article is open in easy reading. Easy reading presents nowhere to type, so
// the text is refused with a message (#160); only a help or reply character
// still opens the native mirror, like its key does. Once a native prompt is
// mirrored, text passes through untouched.
import { EasyReading } from "../../src/js/easy_reading";

function harness({ enabled = true, startedEasyReading = true } = {}) {
  const buf = {
    easyReadingFunctionMode: false,
    lineChangeds: { fill: () => {} },
    changed: false,
    notifyCalls: 0,
    notify() {
      this.notifyCalls++;
    }
  };
  const ctx = {
    _enabled: enabled,
    startedEasyReading,
    sendCommandAfterUpdate: "",
    _savedScrollTop: null,
    _view: {
      mainDisplay: { scrollTop: 120 },
      hints: [],
      flashListHint(msg, ms, level) {
        this.hints.push({ msg, level });
      }
    },
    _termBuf: buf,
    // 真實實作：noteTextInput 的重點就是「有沒有正確接上 _enterFunctionMode」。
    _enterFunctionMode: EasyReading.prototype._enterFunctionMode,
    enterNativeRoute: EasyReading.prototype.enterNativeRoute,
    refuseText: EasyReading.prototype.refuseText,
    _readingMail: EasyReading.prototype._readingMail,
    openReplyCompose: EasyReading.prototype.openReplyCompose,
    _refuseUnsupported: EasyReading.prototype._refuseUnsupported
  };
  Object.defineProperty(ctx, "_functionMode", {
    get: () => buf.easyReadingFunctionMode,
    set: v => {
      buf.easyReadingFunctionMode = v;
    }
  });
  return { ctx, buf };
}

const noteTextInput = (ctx, text, isPasting) =>
  EasyReading.prototype.noteTextInput.call(ctx, text, isPasting);

test("a reply character opens the native mirror and is not refused", () => {
  const h = harness();
  expect(noteTextInput(h.ctx, "y")).toBe(false);
  expect(h.buf.easyReadingFunctionMode).toBe(true);
  expect(h.ctx._savedScrollTop).toBe(120); // 'resume' scrolls back with it
  expect(h.buf.notifyCalls).toBe(1);
  expect(h.ctx._view.hints).toEqual([]);
});

test("a typed reply character opens the compose page when the core takes it (#208)", () => {
  const h = harness();
  h.ctx._core = { openCompose: vi.fn(() => true) };
  expect(noteTextInput(h.ctx, "y")).toBe(true);
  expect(h.ctx._core.openCompose).toHaveBeenCalledWith("reply");
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  h.ctx._core.openCompose = vi.fn(() => false);
  expect(noteTextInput(h.ctx, "y")).toBe(false);
  expect(h.buf.easyReadingFunctionMode).toBe(true);
});

// #230: over a mail the reply character opens the mail reply's compose page;
// PTT's own mail reply screens have no native route.
test("a typed reply character over a mail opens the compose page, or is refused", () => {
  const h = harness();
  h.ctx._core = { openCompose: vi.fn(() => true), listSession: { state: "suspended", isMailList: () => true } };
  expect(noteTextInput(h.ctx, "r")).toBe(true);
  expect(h.ctx._core.openCompose).toHaveBeenCalledWith("reply");
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  h.ctx._core.openCompose = vi.fn(() => false);
  expect(noteTextInput(h.ctx, "y")).toBe(true);
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  expect(h.ctx._view.hints).toHaveLength(1);
  expect(h.ctx._view.hints[0].level).toBe("error");
});

// The input helper's text (term_view.refusesHelperText) is sent by its caller
// whenever refuseText says false: over a mail a reply character never is.
test("a reply character from the input helper over a mail is never sent to PTT", () => {
  const h = harness();
  h.ctx._core = { openCompose: vi.fn(() => true), listSession: { state: "suspended", isMailList: () => true } };
  expect(h.ctx.refuseText("y", "text")).toBe(true);
  expect(h.ctx._core.openCompose).toHaveBeenCalledWith("reply");
  h.ctx._core.openCompose = vi.fn(() => false);
  expect(h.ctx.refuseText("R", "text")).toBe(true);
  expect(h.ctx._view.hints).toHaveLength(1);
  expect(h.ctx._view.hints[0].level).toBe("error");
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  // Help keeps its native route; over a board article a reply character is
  // the caller's to send, as before.
  expect(h.ctx.refuseText("h", "text")).toBe(false);
  const board = harness();
  board.ctx._core = { openCompose: vi.fn(() => false) };
  expect(board.ctx.refuseText("y", "text")).toBe(false);
  expect(board.ctx._core.openCompose).not.toHaveBeenCalled();
});

test("a typed help character over a mail keeps the native route", () => {
  const h = harness();
  h.ctx._core = { openCompose: vi.fn(() => true), listSession: { state: "suspended", isMailList: () => true } };
  expect(noteTextInput(h.ctx, "h")).toBe(false);
  expect(h.ctx._core.openCompose).not.toHaveBeenCalled();
  expect(h.buf.easyReadingFunctionMode).toBe(true);
});

test("typed text is refused with a message and the article stays", () => {
  const h = harness();
  expect(noteTextInput(h.ctx, "你好")).toBe(true);
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  expect(h.buf.notifyCalls).toBe(0);
  expect(h.ctx._view.hints).toHaveLength(1);
  expect(h.ctx._view.hints[0].msg).toContain("輸入文字");
  expect(h.ctx._view.hints[0].level).toBe("error");
});

test("pasted text is refused, a pasted reply character included", () => {
  const h = harness();
  expect(noteTextInput(h.ctx, "y", true)).toBe(true);
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  expect(h.ctx._view.hints[0].msg).toContain("貼上");
});

test("a native prompt already mirrored takes the text", () => {
  const h = harness();
  noteTextInput(h.ctx, "y");
  h.ctx._view.mainDisplay.scrollTop = 0; // the mirror's redraw reset it
  expect(noteTextInput(h.ctx, "推文內容")).toBe(false);
  expect(noteTextInput(h.ctx, "pasted", true)).toBe(false);
  expect(h.ctx._savedScrollTop).toBe(120);
  expect(h.buf.notifyCalls).toBe(1);
  expect(h.ctx._view.hints).toEqual([]);
});

test("easy reading off: nothing happens and the text goes out", () => {
  const h = harness({ enabled: false });
  expect(noteTextInput(h.ctx, "abc")).toBe(false);
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  expect(h.buf.notifyCalls).toBe(0);
});

test("no article open (a list, a menu): nothing happens", () => {
  const h = harness({ startedEasyReading: false });
  expect(noteTextInput(h.ctx, "abc")).toBe(false);
  expect(h.buf.easyReadingFunctionMode).toBe(false);
  expect(h.ctx._view.hints).toEqual([]);
});
