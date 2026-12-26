// A disconnect keeps the live layers (#348): the layer shown and every one
// below stay over the disconnect; once PTT is logged in again it is brought to
// the page shown by its address, and every later Back to a page kept over the
// reconnect brings PTT there by the page route instead of PTT's own Back.
import { NavigationStack } from '../../src/js/navigation_stack';
import { PAGE } from '../../src/js/page_stack';
import { setupI18n, i18n } from '../../src/js/i18n';
import { ADDRESS } from '../../src/js/page_address';
import { EMPTY_TOOLBAR_CONTEXT } from '../../src/js/mobile_toolbar';

beforeAll(() => setupI18n());

function fakeLayer(name) {
  const el = new EventTarget();
  el.contains = () => true;
  return {
    name, el, destroyed: false, opened: [],
    show() {}, hide() {}, alignReal() {}, fitViewport: () => true,
    destroy() { this.destroyed = true; },
    tapOf: () => 'row-' + name,
    openTapped(core, id) { this.opened.push(id); }
  };
}

const homeAddress = { kind: ADDRESS.HOME };
const listAddress = { kind: ADDRESS.ARTICLE_LIST, board: 'Test', anchor: '1gIeu-3A', list: 'full' };

// The stack home > list > article with the layers of home and list, and Back
// from the article under way: the list layer is shown.
function setup() {
  const logs = [];
  const hints = [];
  const buf = new EventTarget();
  Object.assign(buf, { pageState: 3, listRenderOwner: null });
  const core = {
    buf, conn: Object.assign(new EventTarget(), { isConnected: true }),
    view: { flashListHint: (text, ms, level) => hints.push(text), setListLoading: () => {} },
    aidNavigation: { runs: [], startBring(address, onEnd) { this.runs.push({ address, onEnd }); return true; } },
    homeDashboard: { rootElement: () => ({}) },
    debugRecorder: { isRecording: true, log: (tag, info) => logs.push([tag, info]) }
  };
  const stack = new NavigationStack(core);
  core.navigationStack = stack;
  const home = fakeLayer('home');
  const list = fakeLayer('list');
  stack.stack = {
    pages: [
      { kind: PAGE.HOME, board: 'Test', layer: true, address: homeAddress },
      { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: true, address: listAddress },
      { kind: PAGE.ARTICLE, board: 'Test', id: 'Test\nk' }
    ]
  };
  stack.captured = [{ kind: PAGE.HOME, board: 'Test', layer: home }, { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: list }];
  const sends = [];
  const covers = [];
  const lefts = [];
  const parts = {
    follow: () => { sends.push('follow'); return true; }, reveal: () => {},
    finish: () => sends.push('finish'), cancel: () => {}, cover: (on, left) => { covers.push(on); if (left) lefts.push(left); }
  };
  const begin = () => stack.begin({ level: PAGE.ARTICLE, send: () => { sends.push('back'); return true; }, ...parts });
  expect(begin()).toBe(true);
  // The connection closes; App.onClose comes before the handoff's own listener.
  const disconnect = () => {
    expect(stack.awaitConnection()).toBe(true);
    core.conn.isConnected = false;
    core.conn.dispatchEvent(new Event('close'));
  };
  const reconnect = () => {
    core.conn = Object.assign(new EventTarget(), { isConnected: true });
    stack.reconnected();
  };
  return { core, stack, home, list, logs, hints, sends, covers, lefts, disconnect, reconnect, begin };
}

const bugs = logs => logs.filter(([tag]) => tag === 'bug');

function withTimers(fn) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    fn();
  } finally {
    vi.useRealTimers();
  }
}

test('a disconnect during Back keeps the layers, silently, until PTT is logged in again', () => withTimers(() => {
  const { core, stack, home, list, logs, hints, sends, disconnect } = setup();
  disconnect();
  vi.advanceTimersByTime(10000);
  expect(stack.handingOff).toBe(true);
  expect(stack.keptOffline()).toBe(true);
  expect(stack.shownLayer()).toBe(list);
  expect(list.destroyed || home.destroyed).toBe(false);
  expect(hints).toEqual([]);
  expect(bugs(logs)).toEqual([]);
  // A Back meanwhile shows the dashboard at once, and sends nothing.
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  expect(core.aidNavigation.runs).toEqual([]);
  expect(sends).toEqual(['back']);
}));

test('once logged in again PTT is brought to the page shown, which then takes over', () => withTimers(() => {
  const { core, stack, list, sends, disconnect, reconnect } = setup();
  disconnect();
  reconnect();
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress]);
  expect(stack.keptOffline()).toBe(false);
  core.aidNavigation.runs[0].onEnd({ ok: true });
  // The list presents itself once PTT shows it.
  Object.assign(core.buf, { pageState: 2 });
  core.listSession = { state: 'active', _boardName: 'Test' };
  stack.pagePresented(PAGE.ARTICLE_LIST);
  vi.advanceTimersByTime(200);
  expect(stack.handingOff).toBe(false);
  expect(sends).toEqual(['back', 'finish']);
  expect(list.destroyed).toBe(true);
}));

test('the list PTT is brought to is the kept list layer, as the route ends and after, but not while offline', () => withTimers(() => {
  const { core, stack, list, disconnect, reconnect } = setup();
  disconnect();
  // Offline the layer is one PTT does not follow: no list of PTT's is it.
  expect(stack.keptListLayer('Test')).toBe(null);
  reconnect();
  // The route's end lands PTT's list on the layer (list_session's resume),
  // before the handoff resumes, and after.
  expect(stack.keptListLayer('Test')).toBe(list);
  expect(stack.keptListLayer('Other')).toBe(null);
  core.aidNavigation.runs[0].onEnd({ ok: true });
  expect(stack.keptListLayer('Test')).toBe(list);
}));

test('a route that does not arrive leaves no list layer for PTT\'s list', () => withTimers(() => {
  const { core, stack, disconnect, reconnect } = setup();
  disconnect();
  reconnect();
  core.aidNavigation.runs[0].onEnd({ ok: false, error: 'gone' });
  expect(stack.keptListLayer('Test')).toBe(null);
}));

test('a later Back to a page kept over the reconnect brings PTT there instead of sending PTT\'s Back', () => withTimers(() => {
  const { core, stack, home, sends, disconnect, reconnect } = setup();
  disconnect();
  reconnect();
  core.aidNavigation.runs[0].onEnd({ ok: true });
  Object.assign(core.buf, { pageState: 2 });
  core.listSession = { state: 'active', _boardName: 'Test' };
  stack.pagePresented(PAGE.ARTICLE_LIST);
  vi.advanceTimersByTime(200);
  expect(stack.handingOff).toBe(false);
  // Back from the list, now real, reveals the dashboard and routes there.
  expect(stack.begin({
    level: PAGE.ARTICLE_LIST, send: () => { sends.push('back'); return true; },
    follow: () => true, reveal: () => {}, finish: () => sends.push('finish'), cancel: () => {}
  })).toBe(true);
  expect(stack.shownLayer()).toBe(home);
  expect(sends).toEqual(['back', 'finish']);
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress, homeAddress]);
  // PTT shows the main menu, where the dashboard already shows.
  core.aidNavigation.runs[1].onEnd({ ok: true });
  vi.advanceTimersByTime(200);
  expect(stack.handingOff).toBe(false);
  expect(sends).toEqual(['back', 'finish', 'finish']);
}));

test('a Back made while PTT is being brought shows the next layer at once; PTT is brought there next', () => withTimers(() => {
  const { core, stack, home, disconnect, reconnect } = setup();
  disconnect();
  reconnect();
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  expect(core.aidNavigation.runs).toHaveLength(1);
  core.aidNavigation.runs[0].onEnd({ ok: true });
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress, homeAddress]);
}));

test('a route that does not arrive keeps the layer as one PTT did not follow, and the next Back brings PTT there', () => withTimers(() => {
  const { core, stack, list, home, hints, disconnect, reconnect } = setup();
  disconnect();
  reconnect();
  // A tap made meanwhile waits for PTT, and is dropped when it does not arrive.
  list.el.dispatchEvent(new Event('click'));
  core.aidNavigation.runs[0].onEnd({ ok: false, error: 'gone' });
  expect(stack.handingOff).toBe(true);
  expect(stack.shownLayer()).toBe(list);
  expect(list.opened).toEqual([]);
  expect(hints).toEqual([i18n('stack_pttNotFollowingLost').replace('{0}', i18n('stack_lostAction'))]);
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress, homeAddress]);
}));

test('a layer below without an address, revealed over the disconnect, stays as one PTT did not follow', () => withTimers(() => {
  const { core, stack, home, hints, disconnect, reconnect } = setup();
  stack.stack.pages[0].address = null;
  disconnect();
  stack.backDuringHandoff();
  reconnect();
  expect(stack.shownLayer()).toBe(home);
  expect(core.aidNavigation.runs).toEqual([]);
  expect(stack.handingOff).toBe(true);
  expect(hints).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
}));

test('a disconnect while the page shown has no address lets the stack go, for reconnect resume', () => withTimers(() => {
  const { stack } = setup();
  stack.handoff.address = null;
  expect(stack.awaitConnection()).toBe(false);
  expect(stack.keptOffline()).toBe(false);
}));

test('a second disconnect while PTT is being brought keeps everything for the next reconnect', () => withTimers(() => {
  const { core, stack, list, disconnect, reconnect } = setup();
  disconnect();
  reconnect();
  disconnect();
  // The route in flight ends with the connection: its result is not the page's.
  core.aidNavigation.runs[0].onEnd({ ok: false, error: '畫面已變更' });
  expect(stack.handingOff).toBe(true);
  expect(stack.keptOffline()).toBe(true);
  expect(stack.shownLayer()).toBe(list);
  reconnect();
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress, listAddress]);
}));

test('a disconnect with nothing revealed lets the stack go with the connection', () => withTimers(() => {
  const { stack } = setup();
  stack.handoff.layer = null;
  expect(stack.awaitConnection()).toBe(false);
  stack.disconnected();
  expect(stack.handingOff).toBe(false);
  expect(stack.stack.pages).toEqual([]);
}));

test('PTT\'s login screens are stacked over the kept layer, then leave it, and PTT is brought there', () => withTimers(() => {
  const { core, stack, list, covers, disconnect, reconnect } = setup();
  disconnect();
  core.conn = Object.assign(new EventTarget(), { isConnected: true });
  stack.loginShown();
  stack.loginShown();
  expect(covers).toEqual([true]);
  expect(stack.loginOnTop()).toBe(true);
  // The layers stay below; nothing is routed while PTT is logging in.
  expect(stack.shownLayer()).toBe(list);
  expect(list.destroyed).toBe(false);
  expect(core.aidNavigation.runs).toEqual([]);
  reconnect();
  expect(covers).toEqual([true, false]);
  expect(stack.loginOnTop()).toBe(false);
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress]);
}));

test('PTT\'s main menu ends the login at once; PTT is brought to the layer only once it settles', () => withTimers(() => {
  const { core, stack, covers, disconnect, reconnect } = setup();
  disconnect();
  core.conn = Object.assign(new EventTarget(), { isConnected: true });
  stack.loginShown();
  stack.loginEnded();
  stack.loginEnded();
  expect(covers).toEqual([true, false]);
  expect(stack.loginOnTop()).toBe(false);
  expect(stack.keptOffline()).toBe(true);
  expect(core.aidNavigation.runs).toEqual([]);
  reconnect();
  expect(covers).toEqual([true, false]);
  expect(core.aidNavigation.runs).toHaveLength(1);
}));

test('the login page has an ordinary login\'s chrome until it has slid away, nothing of the kept page', () => withTimers(() => {
  const { core, stack, lefts, disconnect, reconnect } = setup();
  const refreshed = [];
  core._refreshScreenContext = () => refreshed.push('context');
  core.commentBar = { refresh: () => refreshed.push('commentBar') };
  stack.handoff.toolbar = { ...EMPTY_TOOLBAR_CONTEXT, post: true };
  expect(stack.toolbarContext().post).toBe(true);
  disconnect();
  // The comment bar goes with the connection.
  expect(refreshed.splice(0)).toEqual(['commentBar']);
  core.conn = Object.assign(new EventTarget(), { isConnected: true });
  stack.loginShown();
  expect(refreshed).toEqual(['context', 'commentBar']);
  expect(stack.toolbarContext()).toBe(EMPTY_TOOLBAR_CONTEXT);
  expect(stack.showsArticleLayer()).toBe(false);
  // Logged in: the page slides away still the login's.
  stack.loginEnded();
  expect(stack.showsLogin()).toBe(true);
  expect(stack.toolbarContext()).toBe(EMPTY_TOOLBAR_CONTEXT);
  expect(lefts).toHaveLength(1);
  lefts[0]();
  expect(stack.showsLogin()).toBe(false);
  expect(refreshed).toEqual(['context', 'commentBar', 'context', 'commentBar']);
  expect(stack.toolbarContext().post).toBe(true);
  reconnect();
  expect(core.aidNavigation.runs).toHaveLength(1);
}));

test('a login that fails keeps the login screens on top and the layers below, until the next login completes', () => withTimers(() => {
  const { core, stack, list, covers, disconnect, reconnect } = setup();
  disconnect();
  stack.loginShown();
  // The connection drops again during the login.
  disconnect();
  expect(stack.loginOnTop()).toBe(true);
  expect(stack.shownLayer()).toBe(list);
  stack.loginShown();
  expect(covers).toEqual([true]);
  reconnect();
  expect(covers).toEqual([true, false]);
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress]);
}));

test('a login completing at once, with no login screen, reveals nothing new', () => withTimers(() => {
  const { core, covers, disconnect, reconnect } = setup();
  disconnect();
  reconnect();
  expect(covers).toEqual([]);
  expect(core.aidNavigation.runs).toHaveLength(1);
}));

// The way home of the page left (#546) was the old connection's.
test('after a reconnect PTT is brought by the page address, not by the way home of the page left', () => withTimers(() => {
  const { core, stack, disconnect, reconnect } = setup();
  stack._end('presented');
  stack.stack = { pages: [
    { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: true, address: listAddress },
    { kind: PAGE.ARTICLE, board: 'Test', id: 'Test\nk' }
  ] };
  stack.captured = [{ kind: PAGE.ARTICLE_LIST, board: 'Test', layer: fakeLayer('list') }];
  const bring = vi.fn(() => true);
  expect(stack.begin({ send: () => true, finish: () => {}, cancel: () => {}, bring })).toBe(true);
  disconnect();
  reconnect();
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress]);
  core.aidNavigation.runs[0].onEnd({ ok: false });
  expect(stack.retryStalled()).toBe(true);
  expect(core.aidNavigation.runs).toHaveLength(2);
  expect(bring).not.toHaveBeenCalled();
}));
