// @unit-env browser
import { noTransitions } from './helpers/no_transitions';
import { StackEntry } from '../../src/js/stack_entry';
import { HANDOFF_TIMEOUT_MS, HANDOFF_REACH_POLL_MS, PAGE } from '../../src/js/page_stack';

let mounted;

// Vitest runs the function returned after each test.
beforeEach(() => noTransitions());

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

// The loading page of an open that waits for PTT to follow a Back (#540): it
// comes in on the surfaces the page left has slid away, over the page Back
// revealed, and starts the open itself only once PTT is there.
function openAhead() {
  const root = document.createElement('div');
  const main = document.createElement('div');
  main.style.zIndex = '152';
  main.classList.add('stackMoving', 'stackLeaving');
  const underlay = document.createElement('div');
  root.append(main, underlay);
  document.body.appendChild(root);
  const core = {
    view: { mainDisplay: main, setListLoading: vi.fn() },
    buf: { pageState: 2, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  };
  const layer = { show: vi.fn(), hide: vi.fn(), destroy: vi.fn() };
  const surfaces = [{ node: main, translate: '', transition: '', zIndex: '' }];
  mounted = { root, main, core, underlay, layer, ended: false };
  mounted.entry = new StackEntry(core, null, () => { mounted.ended = true; }, { surfaces });
  return mounted;
}
const listPage = () => ({ kind: PAGE.ARTICLE_LIST, title: 'Board', layer: { show: vi.fn(), prepare: vi.fn(), hide: vi.fn(), destroy: vi.fn() } });

test('a page waiting for PTT to follow a Back slides in blank, and PTT\'s screens and silence are not its answer', () => {
  const { entry, main, core } = openAhead();
  expect(at(main)).toBe(0);
  expect(entry.waiting).toBe(true);
  expect(main.classList.contains('stackEntryLoading')).toBe(true);
  expect(core.view.setListLoading).toHaveBeenLastCalledWith(true, 'stackEntry');
  expect(core.buf.addEventListener).not.toHaveBeenCalled();
  entry.answered();
  entry.failed({ destroy: vi.fn() });
  entry.land();
  entry.restartBound();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS * 3);
  expect(entry.waiting).toBe(true);
  expect(at(main)).toBe(0);
  expect(mounted.ended).toBe(false);
});

test('once PTT is there the same page goes on as the open\'s loading page, over the page it is opened from', () => {
  const { entry, main, underlay, layer } = openAhead();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS * 2);
  entry.keepBelow(underlay, layer);
  expect(layer.show).toHaveBeenLastCalledWith(false);
  expect(underlay.isConnected).toBe(true);
  const from = listPage();
  const owner = {};
  entry.goOn(from, owner);
  expect(entry.loading).toBe(true);
  expect(entry.owner).toBe(owner);
  expect(at(main), 'it never moves').toBe(0);
  expect(main.classList.contains('stackEntryLoading')).toBe(true);
  expect(underlay.isConnected).toBe(false);
  expect(layer.destroy).toHaveBeenCalledOnce();
  expect(entry.underlay.isConnected).toBe(true);
  expect(from.layer.show).toHaveBeenLastCalledWith(false);
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS - 1);
  expect(entry.loading, 'the bound counts from the open').toBe(true);
  entry.answered();
  expect(mounted.ended).toBe(true);
  expect(main.classList.contains('stackMoving')).toBe(false);
  expect(from.layer.prepare).toHaveBeenCalledOnce();
});

test('an open that goes on while its page still slides in lets it finish', () => {
  const { entry, main, underlay, layer } = openAhead();
  entry.keepBelow(underlay, layer);
  entry.goOn(listPage());
  entry.answered();
  expect(mounted.ended).toBe(false);
  expect(main.classList.contains('stackEntryLoading'), 'the answer shows as it slides on').toBe(false);
  vi.advanceTimersByTime(SLIDE);
  expect(mounted.ended).toBe(true);
});

test('an open given up while PTT follows slides its page out, and leaves the surfaces off screen for the Back', () => {
  const { entry, main, underlay, layer, core } = openAhead();
  vi.advanceTimersByTime(SLIDE);
  entry.withdraw();
  expect(entry.waiting).toBe(false);
  expect(entry.withdrawn).toBe(true);
  expect(at(main)).toBe(window.innerWidth);
  expect(mounted.ended).toBe(false);
  entry.end();
  expect(mounted.ended).toBe(true);
  expect(at(main)).toBe(window.innerWidth);
  expect(main.classList.contains('stackMoving'), 'the Back still holds them').toBe(true);
  expect(main.classList.contains('stackEntryLoading')).toBe(false);
  expect(core.view.setListLoading).toHaveBeenLastCalledWith(false, 'stackEntry');
  expect(underlay.isConnected).toBe(true);
  expect(layer.hide).not.toHaveBeenCalled();
});

test('one given up once PTT is there shows the real page when it is out', () => {
  const { entry, main, underlay, layer } = openAhead();
  entry.withdraw();
  entry.keepBelow(underlay, layer);
  expect(at(main), 'it goes on sliding out').toBe(window.innerWidth);
  entry.end();
  expect(main.classList.contains('stackMoving')).toBe(false);
  expect(main.style.translate).toBe('');
  expect(underlay.isConnected).toBe(false);
  expect(layer.destroy).toHaveBeenCalledOnce();
});

test('an open given up under the finger slides its page out once it lifts; one sliding out can come back', () => {
  const { entry, main } = openAhead();
  entry.hold();
  entry.dragTo(70);
  entry.withdraw();
  expect(at(main)).toBe(70);
  entry.letGo();
  expect(at(main)).toBe(window.innerWidth);
  expect(entry.hold()).toBe(null);
  entry.comeBack();
  expect(entry.waiting).toBe(true);
  expect(at(main)).toBe(0);
});
