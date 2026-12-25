// The fake PTT's answers (tests/e2e/helpers/ptt_answer.js) clear the screen
// when pttbbs does: once for each Ctrl-L, never for an ordinary key.
import { definePttAnswer } from "../e2e/helpers/ptt_answer.js";

const screen = (first, second, row) => `\x1b[H\x1b[2J\x1b[1;1H${first}\x1b[2;1H${second}\x1b[${row};1H`;
const clears = data => data.split("\x1b[2J").length - 1;

describe("ptt_answer", () => {
  let answer;
  beforeEach(() => {
    globalThis.window = globalThis.window || {};
    definePttAnswer();
    answer = window.__pttAnswer();
    answer(screen("title", "row one", 2), "\f");
  });

  it("an ordinary key sends the rows that changed, without a clear", () => {
    expect(answer(screen("title", "row two", 2), "j")).toBe("\x1b[2;1H\x1b[0m\x1b[K\x1b[2;1Hrow two\x1b[2;1H");
  });

  it("a key that only moves the cursor sends the move", () => {
    expect(answer(screen("title", "row one", 1), "k")).toBe("\x1b[1;1H");
  });

  it("a key that changes nothing gets no answer", () => {
    expect(answer(screen("title", "row one", 2), "\x1b[5~")).toBe("");
  });

  it("Ctrl-L sends a clear and every row, changed or not", () => {
    const data = answer(screen("title", "row one", 2), "\f");
    expect(data).toBe("\x1b[H\x1b[2J\x1b[1;1Htitle\x1b[2;1Hrow one\x1b[2;1H");
  });

  it("a redraw skipped for the keys behind it still leads the answer with its clear", () => {
    const data = answer(screen("title", "row two", 2), "\fj");
    expect(clears(data)).toBe(1);
    expect(data.indexOf("\x1b[2J")).toBeLessThan(data.indexOf("row two"));
  });
});
