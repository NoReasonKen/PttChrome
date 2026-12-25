// @unit-env browser
// real-input: tests/e2e/offline/list_page_keys_late_frame.offline.spec.js
// The blank reserve above a list (screen.js#absorbListShift) is topped up by
// writing scrollTop, and any such write cancels a smooth scroll the browser is
// still running (#514). A paging key's scroll must survive however late its
// frames come, and the reserve must still be topped up however that scroll
// ends. Real Chromium scrolls here; nothing of it is faked.
import "../../src/css/main.css";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, listRow } from "./helpers/screen_fixtures";

afterEach(unmountAll);

const VIEWPORT_PX = 400;
const RESERVE_PX = 3000;

const props = (from, to) => {
  const lines = [row(seg("看板《Test》")), row(seg("  編號")), row(seg(""))];
  for (let i = from; i < to; ++i)
    lines.push(listRow("someone", "□ [心得] 第 " + i + " 篇"));
  lines.push(row(seg(" 文章選讀  (y)回應(X)推文")));
  return {
    lines,
    enableLinkInlinePreview: false,
    enableLinkHoverPreview: false,
    enhance: {
      pageState: 2,
      easyReading: true,
      listScroll: { bodyStart: 3, viewportPx: VIEWPORT_PX, scrollable: true },
    },
  };
};

const view = (m) => m.container.querySelector(".listBodyView");
const reserveOf = (m) =>
  parseFloat(view(m).style.getPropertyValue("--list-reserve")) || 0;
const at = (m) => m.controller.getListScrollTop();

// A frame the browser draws late: the page is busy past the time the list has
// to be still for, in one task, so no scroll event can come in between.
const busyFor = (ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

const waitFor = (check) => vi.waitFor(check, { timeout: 5000, interval: 20 });

const START_PX = 1500;
const PAGE_UP_PX = 900;

// A list scrolled to START_PX with its reserve at the target size.
function mountList() {
  const m = mountScreen(props(100, 300));
  m.controller.setListReserveTarget(RESERVE_PX);
  m.controller.setListScrollTop(START_PX);
  return m;
}

// A page up starts, and the reserve is due while its frames are late.
function pageUpWithReserveDue(m, target = RESERVE_PX + 100) {
  m.controller.scrollListTo(PAGE_UP_PX, "smooth");
  busyFor(300);
  m.controller.setListReserveTarget(target);
}

describe("the reserve above a list while a smooth scroll runs", () => {
  test("a reserve due before the scroll's first frame waits, and the scroll arrives", async () => {
    const m = mountList();
    pageUpWithReserveDue(m);
    await waitFor(() => expect(at(m)).toBeCloseTo(PAGE_UP_PX, 0));
    // The scroll has ended: the reserve is topped up and no row moves.
    await waitFor(() => expect(reserveOf(m)).toBe(RESERVE_PX + 100));
    expect(at(m)).toBeCloseTo(PAGE_UP_PX, 0);
  });

  test("a reserve due while a frame in the middle of the scroll is late waits too", async () => {
    const m = mountList();
    m.controller.scrollListTo(PAGE_UP_PX, "smooth");
    while (at(m) > START_PX - 20) await nextFrame();
    expect(at(m)).toBeGreaterThan(PAGE_UP_PX + 1);
    busyFor(300);
    m.controller.setListReserveTarget(RESERVE_PX + 100);
    await waitFor(() => expect(at(m)).toBeCloseTo(PAGE_UP_PX, 0));
    await waitFor(() => expect(reserveOf(m)).toBe(RESERVE_PX + 100));
    expect(at(m)).toBeCloseTo(PAGE_UP_PX, 0);
  });

  test("a reserve no longer wanted (the top is known) is removed after the scroll", async () => {
    const m = mountList();
    pageUpWithReserveDue(m, 0);
    await waitFor(() => expect(reserveOf(m)).toBe(0));
    expect(at(m)).toBeCloseTo(PAGE_UP_PX, 0);
  });
});

describe("the reserve is topped up however the smooth scroll ends", () => {
  const toppedUp = (m, target = RESERVE_PX + 100) =>
    waitFor(() => expect(reserveOf(m)).toBe(target));

  test("a target equal to the current position sends no scroll event", async () => {
    const m = mountList();
    await nextFrame(); // the scroll event of the starting position
    await nextFrame();
    let events = 0;
    view(m).addEventListener("scroll", () => ++events);
    m.controller.scrollListTo(START_PX, "smooth");
    busyFor(300);
    m.controller.setListReserveTarget(RESERVE_PX + 100);
    expect(events).toBe(0);
    await toppedUp(m);
    expect(at(m)).toBeCloseTo(START_PX, 0);
  });

  test("a target past the end of the list is never reached", async () => {
    const m = mountList();
    m.controller.setListScrollTop(1e6);
    const end = at(m);
    m.controller.scrollListTo(end + 500, "smooth");
    m.controller.setListReserveTarget(RESERVE_PX + 100);
    await toppedUp(m);
    expect(at(m)).toBeCloseTo(end, 0);
  });

  test("another key takes the scroll over", async () => {
    const m = mountList();
    pageUpWithReserveDue(m);
    m.controller.scrollListTo(PAGE_UP_PX - 600, "smooth");
    await toppedUp(m);
    expect(at(m)).toBeCloseTo(PAGE_UP_PX - 600, 0);
  });

  test("a held key's instant scroll takes the scroll over", async () => {
    const m = mountList();
    pageUpWithReserveDue(m);
    m.controller.scrollListTo(200, "auto");
    await toppedUp(m);
    expect(at(m)).toBeCloseTo(200, 0);
  });

  test("a write of the current position stops the scroll", async () => {
    const m = mountList();
    pageUpWithReserveDue(m);
    m.controller.setListScrollTop(at(m));
    await toppedUp(m);
    expect(at(m)).toBeCloseTo(START_PX, 0);
  });

  // The reader's finger or the browser itself stops the scroll short, with no
  // word to the controller. Real touch: the e2e named at the top.
  test("something else stops the scroll short of its target", async () => {
    const m = mountList();
    pageUpWithReserveDue(m);
    while (at(m) > START_PX - 20) await nextFrame();
    const v = view(m);
    v.scrollTop = v.scrollTop;
    const stopped = at(m);
    expect(stopped).toBeGreaterThan(PAGE_UP_PX + 1);
    await toppedUp(m);
    expect(at(m)).toBeCloseTo(stopped, 0);
  });

  test("the list leaves the page during the scroll", async () => {
    const m = mountList();
    pageUpWithReserveDue(m);
    const v = view(m);
    v.remove();
    const reserve = () => v.style.getPropertyValue("--list-reserve");
    await waitFor(() => expect(reserve()).toBe(RESERVE_PX + 100 + "px"));
    // Back on the page at the reader's place, the reserve follows its target.
    m.update(props(100, 300));
    m.controller.setListScrollTop(START_PX);
    m.controller.setListReserveTarget(RESERVE_PX);
    await toppedUp(m, RESERVE_PX);
    expect(at(m)).toBeCloseTo(START_PX, 0);
  });

  test("the rows are replaced during the scroll", async () => {
    const m = mountList();
    pageUpWithReserveDue(m);
    m.update(props(1000, 1010)); // a short list: the target no longer exists
    await toppedUp(m);
  });

  test("the screen is taken down during the scroll", async () => {
    const m = mountList();
    const v = view(m);
    pageUpWithReserveDue(m);
    unmountAll();
    const left = v.style.getPropertyValue("--list-reserve");
    for (let i = 0; i < 30; ++i) await nextFrame();
    expect(v.style.getPropertyValue("--list-reserve")).toBe(left);
  });
});
