// @unit-env browser
import { noTransitions } from './helpers/no_transitions';
import { StackEntry } from '../../src/js/stack_entry';
import { PAGE } from '../../src/js/page_stack';
import { OpenOwner } from '../../src/js/open_owner';
import { PttLine, SILENCE_MS } from '../../src/js/ptt_line';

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

const commands = () => ({ commandQueue: { idle: true } });

function openBoard({ skipping = true, owner = null } = {}) {
  const root = document.createElement('div');
  const main = document.createElement('div');
  root.appendChild(main);
  document.body.appendChild(root);
  const core = {
    view: { mainDisplay: main, setListLoading: vi.fn(), flashListHint: vi.fn() },
    buf: { pageState: 5, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    boardNoteSkip: { coversPtt: skipping },
    pttLine: new PttLine(),
    ...commands()
  };
  const layer = { show: vi.fn(), prepare: vi.fn(), hide: vi.fn(), destroy: vi.fn() };
  mounted = { root, main, core, layer, ended: false };
  mounted.entry = new StackEntry(core, { kind: PAGE.HOME, layer, title: 'Home' }, () => { mounted.ended = true; }, { owner });
  // As ArticleGestures.dropPendingLayer.
  core.articleGestures = { dropPendingLayer: vi.fn(() => mounted.entry.failed(layer)) };
  return mounted;
}
const SLIDE = 200;
const at = main => parseFloat(main.style.translate);
const loadingShown = main => main.classList.contains('stackEntryLoading');

// How long PTT takes in all decides nothing (#446).
test.each([2000, 3000, 4000])('PTT that needs %i ms for each answer never ends the loading page', each => {
  const lost = vi.fn();
  const { entry, main, core } = openBoard({ skipping: false, owner: new OpenOwner(PAGE.ARTICLE_LIST, { onLost: lost }) });
  for (let i = 0; i < 6; i++) {
    vi.advanceTimersByTime(each);
    core.pttLine.noteReceived();
  }
  expect(entry.loading).toBe(true);
  expect(loadingShown(main)).toBe(true);
  expect(lost).not.toHaveBeenCalled();
});

test('PTT silent with nothing on the wire: the open is lost, and its page slides back out still blank', () => {
  const lost = vi.fn(() => mounted.core.articleGestures.dropPendingLayer());
  const { entry, main } = openBoard({ skipping: false, owner: new OpenOwner(PAGE.ARTICLE_LIST, { onLost: lost }) });
  vi.advanceTimersByTime(SILENCE_MS - 1);
  expect(entry.loading).toBe(true);
  vi.advanceTimersByTime(1);
  expect(lost).toHaveBeenCalledOnce();
  expect(entry.leaving).toBe(true);
  expect(loadingShown(main), "PTT's own screen is never uncovered").toBe(true);
  expect(at(main)).toBe(window.innerWidth);
});

test("an open's command still out ends the open itself: the loading page waits for it", () => {
  const lost = vi.fn();
  const { entry, core } = openBoard({ skipping: false, owner: new OpenOwner(PAGE.ARTICLE_LIST, { onLost: lost }) });
  core.commandQueue.idle = false;
  vi.advanceTimersByTime(SILENCE_MS * 2);
  expect(entry.loading).toBe(true);
  expect(lost).not.toHaveBeenCalled();
  core.commandQueue.idle = true;
  vi.advanceTimersByTime(SILENCE_MS);
  expect(lost).toHaveBeenCalledOnce();
});

test('so does a jump by article code still under way', () => {
  const { entry, core } = openBoard({ skipping: false });
  core.aidNavigation = { active: true };
  vi.advanceTimersByTime(SILENCE_MS * 3);
  expect(entry.loading).toBe(true);
});

test('a lost open nobody owns goes back to its page with a message', () => {
  const { entry, core, main } = openBoard({ skipping: false });
  vi.advanceTimersByTime(SILENCE_MS);
  expect(core.articleGestures.dropPendingLayer).toHaveBeenCalledOnce();
  expect(core.view.flashListHint).toHaveBeenCalledOnce();
  expect(entry.leaving).toBe(true);
  expect(loadingShown(main)).toBe(true);
});

test("a board's notes stay hidden while they are being skipped", () => {
  const { entry, main, core } = openBoard();
  const settled = core.buf.addEventListener.mock.calls[0][1];
  settled();
  expect(entry.loading).toBe(true);
  expect(loadingShown(main)).toBe(true);
  // A screen PTT means for the reader shows.
  core.boardNoteSkip.coversPtt = false;
  settled();
  expect(entry.loading).toBe(false);
  expect(loadingShown(main)).toBe(false);
});

// An open that stopped the dashboard's read of 好讀我的最愛 (#472).
test("the silence counts anew from the open's first key", () => {
  const { entry, core } = openBoard({ skipping: false });
  vi.advanceTimersByTime(SILENCE_MS - 500);
  entry.restartBound();
  vi.advanceTimersByTime(SILENCE_MS - 1);
  expect(entry.loading).toBe(true);
  vi.advanceTimersByTime(1);
  expect(entry.loading).toBe(false);
  core.articleGestures.dropPendingLayer.mockClear();
  entry.restartBound();
  vi.advanceTimersByTime(SILENCE_MS * 2);
  expect(core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
});

test('ending entry cancels its wait', () => {
  const { entry, core } = openBoard();
  entry.end();
  vi.advanceTimersByTime(SILENCE_MS * 2);
  expect(core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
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
  vi.advanceTimersByTime(SILENCE_MS * 2);
  expect(core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
  expect(mounted.ended).toBe(false);
  mounted.ended = true;
  underlay.remove();
});

// A finger holds the page (#455): it moves only with the finger until it lifts.

test('a held page stops where it is, follows the finger, and stays loading there however long it is held', () => {
  const { entry, main, core } = openBoard({ skipping: false });
  main.style.transition = 'none';
  main.style.translate = '120px 0';
  expect(entry.hold()).toBe(120);
  vi.advanceTimersByTime(SLIDE);
  entry.dragTo(80);
  expect(at(main)).toBe(80);
  entry.answered();
  vi.advanceTimersByTime(SILENCE_MS);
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
    buf: { pageState: 2, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    pttLine: new PttLine(),
    ...commands()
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
  vi.advanceTimersByTime(SILENCE_MS * 3);
  expect(entry.waiting).toBe(true);
  expect(at(main)).toBe(0);
  expect(mounted.ended).toBe(false);
});

test('once PTT is there the same page goes on as the open\'s loading page, over the page it is opened from', () => {
  const { entry, main, underlay, layer } = openAhead();
  vi.advanceTimersByTime(SILENCE_MS * 2);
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
  vi.advanceTimersByTime(SILENCE_MS - 1);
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
