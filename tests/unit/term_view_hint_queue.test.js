// @unit-env browser
// view.flashListHintNext (src/js/term_view.js): the hint that follows the one on
// screen (a route's own hint, then the notice after it) without cutting it short.
import { TermView } from "../../src/js/term_view";

function makeView() {
  const view = Object.create(TermView.prototype);
  view.showStatusHints = true;
  return view;
}
const text = (view) => view._listHintEl.textContent;

describe("flashListHintNext", () => {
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

  test("a hint flashed while one is waiting replaces the waiting one", () => {
    const view = makeView();
    view.flashListHint("current", 2000);
    view.flashListHintNext("waiting", 1000);
    vi.advanceTimersByTime(500);
    view.flashListHint("fresh", 3000);
    expect(text(view)).toBe("fresh");
    vi.advanceTimersByTime(10000);
    expect(text(view)).toBe("fresh");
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

  test("a second waiting hint replaces the first waiting one", () => {
    const view = makeView();
    view.flashListHint("current", 2000);
    view.flashListHintNext("first", 1000);
    view.flashListHintNext("second", 1000);
    vi.advanceTimersByTime(2000);
    expect(text(view)).toBe("second");
  });
});
