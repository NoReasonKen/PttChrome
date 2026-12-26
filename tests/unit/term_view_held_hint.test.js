// @unit-env browser
// view.holdListHint (src/js/term_view.js): a hint that stays until it is let go,
// in the element every other hint uses.
import { TermView } from "../../src/js/term_view";
import { HINT_ERROR } from "../../src/js/status_hint";

const makeView = (showStatusHints = true) => Object.assign(Object.create(TermView.prototype), { showStatusHints });
const seen = () => [...document.querySelectorAll(".ListHint")].filter(el => el.style.opacity === "1").map(el => el.textContent);

describe("holdListHint", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.querySelectorAll(".ListHint").forEach(el => el.remove());
  });

  test("stays until it is let go", () => {
    const release = makeView().holdListHint("slow");
    vi.advanceTimersByTime(60000);
    expect(seen()).toEqual(["slow"]);
    release();
    expect(seen()).toEqual([]);
  });

  test("replaces a plain hint, and comes back after one shown meanwhile", () => {
    const view = makeView();
    view.flashListHint("going", 8000);
    const release = view.holdListHint("slow");
    expect(seen()).toEqual(["slow"]);
    view.flashListHint("busy", 1000);
    expect(seen()).toEqual(["busy"]);
    vi.advanceTimersByTime(1000);
    expect(seen()).toEqual(["slow"]);
    release();
    expect(seen()).toEqual([]);
  });

  test("let go while another hint shows, that one keeps its time", () => {
    const view = makeView();
    const release = view.holdListHint("slow");
    view.flashListHint("done", 1000);
    release();
    expect(seen()).toEqual(["done"]);
    vi.advanceTimersByTime(1000);
    expect(seen()).toEqual([]);
  });

  test("a failure takes its place for good", () => {
    const view = makeView();
    const release = view.holdListHint("slow");
    view.flashListHint("failed", 1000, HINT_ERROR);
    expect(seen()).toEqual(["failed"]);
    vi.advanceTimersByTime(1000);
    expect(seen()).toEqual([]);
    release();
    expect(seen()).toEqual([]);
  });

  test("a message that comes once nothing waits any more takes its place for good", () => {
    const view = makeView();
    let waiting = true;
    const release = view.holdListHint("slow", () => waiting);
    view.flashListHint("busy", 1000);
    vi.advanceTimersByTime(1000);
    expect(seen(), "something still waits").toEqual(["slow"]);
    waiting = false;
    view.flashListHint("refreshed", 1000);
    waiting = true; // the list goes on loading
    vi.advanceTimersByTime(1000);
    expect(seen()).toEqual([]);
    release();
    expect(seen()).toEqual([]);
  });

  test("waits for a failure shown before it", () => {
    const view = makeView();
    view.flashListHint("failed", 1000, HINT_ERROR);
    view.holdListHint("slow");
    expect(seen()).toEqual(["failed"]);
    vi.advanceTimersByTime(1000);
    expect(seen()).toEqual(["slow"]);
  });

  test("a notice waiting its turn shows over it at once", () => {
    const view = makeView();
    view.holdListHint("slow");
    view.flashListHintNext("next", 1000);
    expect(seen()).toEqual(["next"]);
  });

  test("the status-hint switch hides it", () => {
    makeView(false).holdListHint("slow")();
    expect(seen()).toEqual([]);
  });
});
