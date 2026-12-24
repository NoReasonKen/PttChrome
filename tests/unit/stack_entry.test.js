// @unit-env browser
import { StackEntry } from '../../src/js/stack_entry';
import { HANDOFF_TIMEOUT_MS, HANDOFF_REACH_POLL_MS, PAGE } from '../../src/js/page_stack';

let mounted;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  if (mounted && !mounted.ended) mounted.entry.end();
  mounted?.root.remove();
  mounted = null;
  vi.useRealTimers();
});

function openBoard({ skipping = true } = {}) {
  const root = document.createElement('div');
  const main = document.createElement('div');
  root.appendChild(main);
  document.body.appendChild(root);
  const core = {
    view: { mainDisplay: main, setListLoading: vi.fn() },
    buf: { pageState: 5, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    boardNoteSkip: { active: skipping }
  };
  const layer = { show: vi.fn(), prepare: vi.fn(), hide: vi.fn() };
  mounted = { root, main, core, ended: false };
  mounted.entry = new StackEntry(core, { kind: PAGE.HOME, layer, title: 'Home' }, () => { mounted.ended = true; });
  return mounted;
}

test('the entry timeout keeps a board notice hidden while skipping owns navigation', () => {
  const { entry, main, core } = openBoard();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 1);
  expect(entry.loading).toBe(true);
  expect(main.classList.contains('stackEntryLoading')).toBe(true);
  core.boardNoteSkip.active = false;
  vi.advanceTimersByTime(HANDOFF_REACH_POLL_MS);
  expect(mounted.ended).toBe(true);
  expect(main.classList.contains('stackEntryLoading')).toBe(false);
});

// An open that stopped the dashboard's read of 好讀我的最愛 (#472).
test('the entry waits while PTT is brought back to the main menu, and its timeout counts from the open\'s first key', () => {
  const { entry, core } = openBoard({ skipping: false });
  core.homeDashboard = { leavesFavorites: () => true };
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS * 2);
  expect(entry.loading).toBe(true);
  core.homeDashboard = { leavesFavorites: () => false };
  entry.restartBound();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS - 1);
  expect(entry.loading).toBe(true);
  vi.advanceTimersByTime(2);
  expect(entry.loading).toBe(false);
  entry.restartBound();
  expect(vi.getTimerCount()).toBe(0);
});

test('ending entry cancels its deferred timeout', () => {
  const { entry, core } = openBoard();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 1);
  entry.end();
  core.view.setListLoading.mockClear();
  core.boardNoteSkip.active = false;
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS);
  expect(core.view.setListLoading).not.toHaveBeenCalled();
});

test('an unowned unknown response retains the normal entry timeout', () => {
  const { entry } = openBoard({ skipping: false });
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 1);
  expect(entry.loading).toBe(false);
  expect(mounted.ended).toBe(true);
});

test('a Back while loading takes the entry over: its blank surfaces and underlay, with no end of its own', () => {
  const { entry, main, core } = openBoard();
  const listener = core.buf.addEventListener.mock.calls[0][1];
  const { underlay, surfaces } = entry.yield();
  expect(underlay.isConnected).toBe(true);
  expect(underlay.hasAttribute('data-stack-entry-underlay')).toBe(false);
  expect(surfaces.map(s => s.node)).toContain(main);
  expect(main.classList.contains('stackEntryLoading')).toBe(true);
  expect(core.buf.removeEventListener).toHaveBeenCalledWith('screenSettled', listener);
  expect(core.view.setListLoading).toHaveBeenLastCalledWith(false, 'stackEntry');
  expect(entry.loading).toBe(false);
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS * 2);
  core.boardNoteSkip.active = false;
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS);
  expect(mounted.ended).toBe(false);
  mounted.ended = true;
  underlay.remove();
});

// A finger holds the page (#455): it moves only with the finger until it lifts.
const at = main => parseFloat(main.style.translate);
const SLIDE = 200;

test('a held page stops where it is, follows the finger, and stays loading there however long it is held', () => {
  const { entry, main, core } = openBoard({ skipping: false });
  main.style.transition = 'none';
  main.style.translate = '120px 0';
  expect(entry.hold()).toBe(120);
  vi.advanceTimersByTime(SLIDE);
  entry.dragTo(80);
  expect(at(main)).toBe(80);
  entry.answered();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS);
  expect(mounted.ended).toBe(false);
  expect(at(main)).toBe(80);
  expect(main.classList.contains('stackEntryLoading'), 'the answer shows on the page held').toBe(false);
  expect(core.view.setListLoading).toHaveBeenLastCalledWith(false, 'stackEntry');
  entry.land();
  expect(mounted.ended, 'input elsewhere does not end it under the finger').toBe(false);
  entry.letGo();
  expect(at(main)).toBe(0);
  vi.advanceTimersByTime(SLIDE);
  expect(mounted.ended).toBe(true);
});

test('a page let go before PTT answers slides home and goes on loading', () => {
  const { entry, main } = openBoard();
  entry.hold();
  entry.dragTo(150);
  entry.letGo();
  expect(at(main)).toBe(0);
  vi.advanceTimersByTime(SLIDE);
  expect(entry.loading).toBe(true);
  expect(mounted.ended).toBe(false);
  entry.answered();
  expect(mounted.ended).toBe(true);
});

test('an open that fails under the finger slides the page out once it lifts', () => {
  const { entry, main } = openBoard();
  const dropped = { destroy: vi.fn() };
  entry.hold();
  entry.dragTo(90);
  entry.failed(dropped);
  vi.advanceTimersByTime(SLIDE);
  expect(at(main)).toBe(90);
  entry.letGo();
  expect(at(main)).toBe(window.innerWidth);
  expect(mounted.ended).toBe(false);
});

test('a page sliding out after a failed open cannot be held', () => {
  const { entry } = openBoard();
  entry.failed({ destroy: vi.fn() });
  expect(entry.hold()).toBe(null);
});
