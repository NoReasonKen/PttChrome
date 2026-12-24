// @unit-env browser
// view.flashListHintNext (src/js/term_view.js): the hint that follows the one on
// screen (a route's own hint, then the notice after it) without cutting it short.
import { TermView } from "../../src/js/term_view";
import { pollHint, pollHintText } from "../../src/js/board_note_skip";
import { setupI18n } from "../../src/js/i18n";
import { HINT_ERROR } from "../../src/js/status_hint";

function makeView() {
  const view = Object.create(TermView.prototype);
  view.showStatusHints = true;
  return view;
}
const text = (view) => view._listHintEl.textContent;

describe("flashListHintNext", () => {
  beforeAll(() => setupI18n());
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.querySelectorAll(".ListHint").forEach((el) => el.remove());
  });

  test("with no hint on screen it shows at once", () => {
    const view = makeView();
    view.flashListHintNext("next", 1000);
    expect(text(view)).toBe("next");
    expect(view._listHintEl.style.opacity).toBe("1");
  });

  test("with a hint on screen the new one waits for the current one's time", () => {
    const view = makeView();
    view.flashListHint("current", 2000);
    vi.advanceTimersByTime(500);
    view.flashListHintNext("next", 1000);
    expect(text(view)).toBe("current");
    vi.advanceTimersByTime(1499);
    expect(text(view)).toBe("current");
    vi.advanceTimersByTime(1);
    expect(text(view)).toBe("next");
    expect(view._listHintEl.style.opacity).toBe("1");
  });

  test("a hint flashed while one is waiting shows, and the waiting one follows it", () => {
    const view = makeView();
    view.flashListHint("current", 2000);
    view.flashListHintNext("waiting", 1000);
    vi.advanceTimersByTime(500);
    view.flashListHint("fresh", 3000);
    expect(text(view)).toBe("fresh");
    vi.advanceTimersByTime(2999);
    expect(text(view)).toBe("fresh");
    vi.advanceTimersByTime(1);
    expect(text(view)).toBe("waiting");
    expect(view._listHintEl.style.opacity).toBe("1");
    vi.advanceTimersByTime(1000);
    expect(view._listHintEl.style.opacity).toBe("0");
  });

  test("the queued hint keeps its own duration", () => {
    const view = makeView();
    view.flashListHint("current", 2000);
    view.flashListHintNext("next", 5000);
    vi.advanceTimersByTime(2000);
    expect(text(view)).toBe("next");
    vi.advanceTimersByTime(4999);
    expect(view._listHintEl.style.opacity).toBe("1");
    vi.advanceTimersByTime(1);
    expect(view._listHintEl.style.opacity).toBe("0");
  });

  test("two waiting hints follow in order, each for its own time", () => {
    const view = makeView();
    view.flashListHint("current", 2000);
    view.flashListHintNext("first", 1000);
    view.flashListHintNext("second", 1500);
    vi.advanceTimersByTime(2000);
    expect(text(view)).toBe("first");
    vi.advanceTimersByTime(1000);
    expect(text(view)).toBe("second");
    vi.advanceTimersByTime(1499);
    expect(view._listHintEl.style.opacity).toBe("1");
    vi.advanceTimersByTime(1);
    expect(view._listHintEl.style.opacity).toBe("0");
  });

  test("the same text waiting twice follows once", () => {
    const view = makeView();
    const shown = vi.spyOn(view, "flashListHint");
    view.flashListHint("current", 2000);
    view.flashListHintNext("next", 1000);
    view.flashListHintNext("next", 1000);
    vi.advanceTimersByTime(10000);
    expect(shown.mock.calls.map((c) => c[0])).toEqual(["current", "next"]);
  });

  // The poll hint names its board (board_note_skip.js#pollHint, #430).
  test("the same board's poll hint waits once; another board's follows it", () => {
    const view = makeView();
    const shown = vi.spyOn(view, "flashListHint");
    view.flashListHint("current", 2000);
    for (const board of ["Polled", "Voting", "Polled"]) pollHint(view, board);
    vi.advanceTimersByTime(20000);
    expect(shown.mock.calls.map((c) => c[0])).toEqual(["current", pollHintText("Polled"), pollHintText("Voting")]);
  });

  test("a waiting hint the status-hint switch now hides is skipped, and the next one follows", () => {
    const view = makeView();
    view.flashListHint("current", 2000);
    view.flashListHintNext("info", 1000);
    view.flashListHintNext("error", 1000, HINT_ERROR);
    view.showStatusHints = false;
    vi.advanceTimersByTime(2000);
    expect(text(view)).toBe("error");
    expect(view._listHintEl.style.opacity).toBe("1");
  });
});
