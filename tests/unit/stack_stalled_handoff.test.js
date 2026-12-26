// PTT did not follow a Back (#346): an unexpected answer or no answer within
// 5 s keeps the revealed layer shown with every layer below it, sends nothing
// more, and further Backs keep revealing the layers below.
import { NavigationStack } from '../../src/js/navigation_stack';
import { PAGE } from '../../src/js/page_stack';
import { setupI18n, i18n } from '../../src/js/i18n';
import { ScreenRefresh } from '../../src/js/screen_refresh';
import { ADDRESS } from '../../src/js/page_address';
import { OWNER_ARTICLE_LIST } from '../../src/js/list_render_owner';

beforeAll(() => setupI18n());

function fakeLayer(name) {
  const el = new EventTarget();
  el.contains = () => true;
  return {
    name, el, destroyed: false, opened: [],
    show() {}, hide() {}, fitViewport: () => true,
    destroy() { this.destroyed = true; },
    tapOf: () => 'row-' + name,
    openTapped(core, id) { this.opened.push(id); }
  };
}

const listAddress = { kind: ADDRESS.ARTICLE_LIST, board: 'Test', anchor: null, list: 'full' };

// The stack home > list > article, with the layers of home and list.
function setup() {
  const logs = [];
  const hints = [];
  const buf = new EventTarget();
  Object.assign(buf, { pageState: 3, listRenderOwner: null });
  const core = {
    buf, conn: Object.assign(new EventTarget(), { isConnected: true }),
    view: { flashListHint: (text, ms, level) => hints.push([text, level]), setListLoading: () => {} },
    aidNavigation: { runs: [], startBring(address, onEnd) { this.runs.push({ address, onEnd }); return true; } },
    debugRecorder: { isRecording: true, log: (tag, info) => logs.push([tag, info]) }
  };
  const stack = new NavigationStack(core);
  core.navigationStack = stack;
  const home = fakeLayer('home');
  const list = fakeLayer('list');
  stack.stack = {
    pages: [
      { kind: PAGE.HOME, board: 'Test', layer: true, address: { kind: ADDRESS.HOME } },
      { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: true, address: listAddress },
      { kind: PAGE.ARTICLE, board: 'Test', id: 'Test\nk' }
    ]
  };
  stack.captured = [{ kind: PAGE.HOME, board: 'Test', layer: home }, { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: list }];
  const sends = [];
  const sent = stack.begin({
    level: PAGE.ARTICLE, send: () => { sends.push('back'); return true; },
    follow: () => { sends.push('follow'); return true; }, reveal: () => {},
    finish: () => sends.push('finish'), cancel: () => {}
  });
  expect(sent).toBe(true);
  return { core, stack, home, list, logs, hints, sends };
}

const bugs = logs => logs.filter(([tag]) => tag === 'bug').map(([, info]) => info.reason);
const clickOn = layer => layer.el.dispatchEvent(new Event('click'));

function withTimers(fn) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    fn();
  } finally {
    vi.useRealTimers();
  }
}

test('no answer within 5 s keeps the revealed layer and every layer below, and logs a bug', () => withTimers(() => {
  const { stack, home, list, logs, hints, sends } = setup();
  stack.whenReady(() => sends.push('ran'));
  vi.advanceTimersByTime(6000);
  expect(stack.handingOff).toBe(true);
  expect(stack.shownLayer()).toBe(list);
  expect(list.destroyed).toBe(false);
  expect(home.destroyed).toBe(false);
  expect(bugs(logs)).toEqual(['handoffTimeout']);
  // The held action is dropped, and the one message says so.
  expect(hints.map(([text]) => text)).toEqual([i18n('stack_pttSilentLost').replace('{0}', i18n('stack_lostAction'))]);
  expect(sends).toEqual(['back']);
}));

test('an unexpected answer keeps the layers and a further Back reveals the next one at once', () => withTimers(() => {
  const { core, stack, home, list, logs, sends } = setup();
  Object.assign(core.buf, { pageState: 1 });
  core.buf.dispatchEvent(new Event('screenSettled'));
  expect(bugs(logs)).toEqual(['unexpectedAnswer']);
  expect(stack.shownLayer()).toBe(list);
  expect(stack.nextReveal().layer).toBe(home);
  expect(stack.backDuringHandoff()).toBe(true);
  expect(stack.shownLayer()).toBe(home);
  expect(list.destroyed).toBe(true);
  expect(home.destroyed).toBe(false);
  // Nothing is sent for the later Back, now or when time passes.
  vi.advanceTimersByTime(20000);
  expect(sends).toEqual(['back']);
  expect(bugs(logs)).toEqual(['unexpectedAnswer']);
}));

test('a tap or key on a layer PTT is not on sends nothing and repeats the message', () => withTimers(() => {
  const { stack, list, hints, sends } = setup();
  vi.advanceTimersByTime(6000);
  hints.length = 0;
  clickOn(list);
  clickOn(list);
  stack.whenReady(() => sends.push('ran'));
  stack.handoff.holdKey(() => sends.push('key'));
  expect(list.opened).toEqual([]);
  expect(hints.map(([text]) => text)).toEqual(Array(4).fill(i18n('stack_pttNotFollowing')));
  vi.advanceTimersByTime(20000);
  expect(sends).toEqual(['back']);
}));

test('a Back to a layer repeats the message, and a tap there sends nothing', () => withTimers(() => {
  const { stack, home, hints, sends } = setup();
  vi.advanceTimersByTime(6000);
  hints.length = 0;
  stack.backDuringHandoff();
  expect(hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowing')]);
  clickOn(home);
  expect(home.opened).toEqual([]);
  expect(hints).toHaveLength(2);
  expect(sends).toEqual(['back']);
}));

test('a Back from the last layer PTT did not follow lets PTT\'s own page take over', () => withTimers(() => {
  const { stack, home, sends } = setup();
  vi.advanceTimersByTime(6000);
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  expect(stack.backDuringHandoff()).toBe(true);
  expect(stack.handingOff).toBe(false);
  expect(home.destroyed).toBe(true);
  expect(sends).toEqual(['back', 'finish']);
}));

test('a Back made before PTT answered, then a stall, keeps the page last revealed', () => withTimers(() => {
  const { stack, home, list, sends } = setup();
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  vi.advanceTimersByTime(6000);
  expect(stack.shownLayer()).toBe(home);
  expect(list.destroyed).toBe(true);
  expect(home.destroyed).toBe(false);
  expect(stack.handingOff).toBe(true);
  expect(sends).toEqual(['back']);
}));

// A pull on the stalled layer: the refresh path of the screen.
function pull(core) {
  const refresh = new ScreenRefresh(core);
  core.screenRefresh = refresh;
  return refresh.refresh('pull');
}

test('a pull on a stalled layer brings PTT to its address and the layer leaves the stalled state', () => withTimers(() => {
  const { core, stack, list, hints, sends } = setup();
  vi.advanceTimersByTime(6000);
  hints.length = 0;
  expect(pull(core)).toBe(true);
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([listAddress]);
  // Nothing of PTT's own Back is sent, and the layer waits for the route.
  expect(sends).toEqual(['back']);
  expect(stack.stalledLayer).toBe(true);
  core.aidNavigation.runs[0].onEnd({ ok: true });
  expect(stack.stalledLayer).toBe(false);
  expect(stack.handingOff).toBe(true);
  // The refresh waits for the real page, and a tap is remembered, not refused.
  expect(stack.handoff.action.refresh).toBe(true);
  stack.whenReady(() => sends.push('ran'));
  expect(hints).toEqual([]);
  expect(list.destroyed).toBe(false);
}));

test('a pull where the route does not arrive keeps the layer, its message and the layers below', () => withTimers(() => {
  const { core, stack, home, list, hints } = setup();
  vi.advanceTimersByTime(6000);
  hints.length = 0;
  pull(core);
  core.aidNavigation.runs[0].onEnd({ ok: false, error: 'gone' });
  expect(stack.stalledLayer).toBe(true);
  expect(hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowing')]);
  expect(stack.shownLayer()).toBe(list);
  expect(home.destroyed).toBe(false);
  expect(list.destroyed).toBe(false);
  // A second pull tries again.
  pull(core);
  expect(core.aidNavigation.runs).toHaveLength(2);
  core.aidNavigation.runs[1].onEnd({ ok: true });
  expect(stack.stalledLayer).toBe(false);
}));

test('a pull on a layer with no page address sends nothing and keeps the layer with its message', () => withTimers(() => {
  const { core, stack, home, list, hints, sends } = setup();
  stack.stack.pages[1].address = null;
  stack.handoff.address = null;
  vi.advanceTimersByTime(6000);
  hints.length = 0;
  expect(pull(core)).toBe(true);
  expect(core.aidNavigation.runs).toEqual([]);
  expect(stack.stalledLayer).toBe(true);
  expect(hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
  expect(i18n('stack_pttNotFollowingNoRetry')).not.toBe(i18n('stack_pttNotFollowing'));
  expect(sends).toEqual(['back']);
  expect(home.destroyed).toBe(false);
  expect(list.destroyed).toBe(false);
}));

test('a Back made while the route runs shows the layer below and ignores the route\'s result', () => withTimers(() => {
  const { core, stack, home, list } = setup();
  vi.advanceTimersByTime(6000);
  pull(core);
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  core.aidNavigation.runs[0].onEnd({ ok: true });
  expect(stack.stalledLayer).toBe(true);
  expect(stack.shownLayer()).toBe(home);
  expect(list.destroyed).toBe(true);
}));

// A list moves PTT's cursor before its Back key: two answers of a slow PTT,
// each within the bound, are no silence.
test('the bound counts from the Back key a list sends once PTT has answered its cursor move', () => withTimers(() => {
  const { stack, logs, hints } = setup();
  vi.advanceTimersByTime(3000);
  stack.handoff.backKeySent();
  vi.advanceTimersByTime(4900);
  expect(bugs(logs)).toEqual([]);
  expect(hints).toEqual([]);
  vi.advanceTimersByTime(200);
  expect(bugs(logs)).toEqual(['handoffTimeout']);
  expect(hints).toHaveLength(1);
}));

test('the handoff speaks for the page left until PTT shows the page below', () => withTimers(() => {
  const { stack } = setup();
  expect(stack.handoff.speaksForPageLeft()).toBe(true);
  vi.advanceTimersByTime(6000);
  expect(stack.handoff.speaksForPageLeft(), 'its message has shown').toBe(true);
  const { stack: other } = setup();
  other.handoff.presentedAt = performance.now();
  expect(other.handoff.speaksForPageLeft()).toBe(false);
}));

// PTT reached its main menu after the bound: the dashboard presented itself
// then, and does not again when a retry finds PTT there (#471).
test('a retried dashboard already showing under the layer takes over at once and runs the refresh', () => withTimers(() => {
  const { core, stack, home, sends } = setup();
  Object.assign(core.buf, { pageState: 1 });
  core.buf.dispatchEvent(new Event('screenSettled'));
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  home.alignReal = () => sends.push('aligned');
  core.homeDashboard = { rootElement: () => ({}) };
  expect(stack.retryStalled(() => sends.push('refreshed'))).toBe(true);
  expect(core.aidNavigation.runs[0].address).toEqual({ kind: ADDRESS.HOME });
  core.aidNavigation.runs[0].onEnd({ ok: true });
  vi.advanceTimersByTime(1000);
  expect(stack.handingOff).toBe(false);
  // The dashboard stays where the reader had it.
  expect(sends).toEqual(['back', 'aligned', 'finish', 'refreshed']);
}));

// A page the app holds by itself (#546): the reader sees that page, and PTT
// is on the page of its own the page lies over (`rest`).
const POST = { board: 'Test', aid: '1abcDEFG' };

function setupOwnPage(rest, { pages, captured, level = PAGE.ARTICLE, follow, bring } = {}) {
  const base = setup();
  const { core, stack } = base;
  // The Back of setup() is over: these cases make their own.
  stack.handoff.final = true;
  stack._end('unexpected');
  const page = Object.assign(fakeLayer('page'), { alignReal: vi.fn() });
  const own = { kind: 'x', rest, board: 'Test', layer: true, address: listAddress };
  Object.assign(core, {
    listSession: { state: 'active', _boardName: 'Test', listPresented: () => {} },
    aidNavigation: { ...core.aidNavigation, currentPostAid: vi.fn(() => null) }
  });
  Object.assign(core.buf, { pageState: 3, listRenderOwner: OWNER_ARTICLE_LIST });
  stack.stack = { pages: pages?.(own) || [own, { kind: PAGE.ARTICLE, board: 'Test', id: 'Test\nk' }] };
  stack.captured = captured?.(page) || [{ kind: 'x', board: 'Test', layer: page, post: POST }];
  base.sends.length = 0;
  base.logs.length = 0;
  base.hints.length = 0;
  stack.begin({
    level, send: () => { base.sends.push('back'); return true; },
    follow: follow || (kind => { base.sends.push('follow ' + kind); return true; }), reveal: () => {},
    finish: () => base.sends.push('finish'), cancel: () => {}, bring
  });
  const presents = (kind, board) => {
    core.buf.pageState = kind === PAGE.ARTICLE_LIST ? 2 : 3;
    core.listSession._boardName = board;
    stack.pagePresented(kind);
    core.buf.dispatchEvent(new Event('screenSettled'));
  };
  return { ...base, page, presents };
}

test('a page of the app is reached once PTT presents the list it lies over', () => withTimers(() => {
  const { stack, page, sends, logs, presents } = setupOwnPage(PAGE.ARTICLE_LIST);
  expect(stack.handoff.shownTarget()).toBe('x');
  // PTT's list is not the page shown: the list takes no rows of its layer.
  expect(stack.keptListLayer('Test')).toBe(null);
  expect(stack.handoff.showsLayerOf(PAGE.ARTICLE_LIST)).toBe(false);
  presents(PAGE.ARTICLE_LIST, 'Test');
  vi.advanceTimersByTime(1000);
  expect(stack.handingOff).toBe(false);
  expect(page.alignReal).toHaveBeenCalledOnce();
  expect(sends).toEqual(['back', 'finish']);
  expect(bugs(logs)).toEqual([]);
}));

test('a page of the app stays as one PTT did not follow when another board\'s list comes', () => withTimers(() => {
  const { stack, page, sends, logs, presents } = setupOwnPage(PAGE.ARTICLE_LIST);
  presents(PAGE.ARTICLE_LIST, 'Other');
  vi.advanceTimersByTime(1000);
  expect(stack.stalledLayer).toBe(true);
  expect(stack.shownLayer()).toBe(page);
  expect(bugs(logs)).toEqual(['unexpectedAnswer']);
  expect(sends).toEqual(['back']);
}));

test('a page of the app over an article is reached by that article\'s code, not another\'s', () => withTimers(() => {
  const reached = setupOwnPage(PAGE.ARTICLE);
  reached.core.aidNavigation.currentPostAid.mockReturnValue(POST);
  reached.core.buf.dispatchEvent(new Event('screenSettled'));
  expect(reached.stack.stalledLayer).toBe(false);
  reached.presents(PAGE.ARTICLE, 'Test');
  vi.advanceTimersByTime(1000);
  expect(reached.stack.handingOff).toBe(false);
  expect(bugs(reached.logs)).toEqual([]);

  const other = setupOwnPage(PAGE.ARTICLE);
  other.core.aidNavigation.currentPostAid.mockReturnValue({ board: 'Test', aid: '1zzzZZZZ' });
  other.presents(PAGE.ARTICLE, 'Test');
  vi.advanceTimersByTime(1000);
  expect(other.stack.stalledLayer).toBe(true);
  expect(other.stack.shownLayer()).toBe(other.page);

  const list = setupOwnPage(PAGE.ARTICLE);
  list.presents(PAGE.ARTICLE_LIST, 'Test');
  vi.advanceTimersByTime(1000);
  expect(list.stack.stalledLayer).toBe(true);
}));

// Article -> page of the app -> list -> dashboard, three Backs before PTT
// answers the first: PTT is sent each in turn, from the page it shows.
test('quick Backs through a page of the app are followed one by one', () => withTimers(() => {
  const list = fakeLayer('list');
  const home = Object.assign(fakeLayer('home'), { alignReal: () => {} });
  const { core, stack, page, sends, logs, presents } = setupOwnPage(PAGE.ARTICLE_LIST, {
    pages: own => [
      { kind: PAGE.HOME, board: 'Test', layer: true, address: { kind: ADDRESS.HOME } },
      { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: true, address: listAddress },
      own, { kind: PAGE.ARTICLE, board: 'Test', id: 'Test\nk' }
    ],
    captured: layer => [
      { kind: PAGE.HOME, board: 'Test', layer: home }, { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: list },
      { kind: 'x', board: 'Test', layer }
    ]
  });
  expect(stack.shownLayer()).toBe(page);
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(list);
  stack.backDuringHandoff();
  expect(stack.shownLayer()).toBe(home);
  expect(sends).toEqual(['back']);
  presents(PAGE.ARTICLE_LIST, 'Test');
  vi.advanceTimersByTime(50);
  expect(sends).toEqual(['back', 'follow x']);
  expect(stack.handoff.legs).toHaveLength(1);
  // PTT is on the list already (nothing was to be sent for the page).
  presents(PAGE.ARTICLE_LIST, 'Test');
  vi.advanceTimersByTime(50);
  expect(sends).toEqual(['back', 'follow x', 'follow ' + PAGE.ARTICLE_LIST]);
  expect(stack.shownLayer()).toBe(home);
  core.buf.pageState = 1;
  stack.pagePresented(PAGE.HOME);
  vi.advanceTimersByTime(1000);
  expect(stack.handingOff).toBe(false);
  expect(sends.at(-1)).toBe('finish');
  expect(bugs(logs)).toEqual([]);
}));

// The page left knows its own way to the page below (#546), which a retry
// takes instead of the page route.
function setupBring() {
  const runs = [];
  const bring = vi.fn((address, onEnd) => runs.push(onEnd));
  const list = Object.assign(fakeLayer('list'), { alignReal: () => {} });
  const home = fakeLayer('home');
  const h = setupOwnPage(PAGE.ARTICLE_LIST, {
    level: 'x', bring,
    pages: own => [
      { kind: PAGE.HOME, board: 'Test', layer: true, address: { kind: ADDRESS.HOME } },
      { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: true, address: listAddress }, own
    ],
    captured: () => [{ kind: PAGE.HOME, board: 'Test', layer: home }, { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: list }]
  });
  vi.advanceTimersByTime(6000);
  expect(h.stack.stalledLayer).toBe(true);
  h.hints.length = 0;
  return { ...h, runs, bring, list, home };
}

test('a retry takes the way home of the page left, and the page below takes over', () => withTimers(() => {
  const { core, stack, sends, runs, bring, presents } = setupBring();
  expect(stack.retryStalled(() => sends.push('refreshed'))).toBe(true);
  expect(bring).toHaveBeenCalledExactlyOnceWith(listAddress, expect.any(Function));
  expect(core.aidNavigation.runs).toEqual([]);
  runs[0]({ ok: true });
  presents(PAGE.ARTICLE_LIST, 'Test');
  vi.advanceTimersByTime(1000);
  expect(stack.handingOff).toBe(false);
  expect(sends).toEqual(['back', 'finish', 'refreshed']);
}));

test('a way home that fails leaves the layer as one PTT did not follow, to be retried', () => withTimers(() => {
  const { stack, list, hints, runs, bring } = setupBring();
  stack.retryStalled();
  runs[0]({ ok: false, error: 'elsewhere' });
  expect(stack.stalledLayer).toBe(true);
  expect(stack.shownLayer()).toBe(list);
  expect(hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowing')]);
  stack.retryStalled();
  expect(bring).toHaveBeenCalledTimes(2);
}));

test('a way home needs no page address, and a later Back goes without it', () => withTimers(() => {
  const { core, stack, hints, bring } = setupBring();
  stack.handoff.address = null;
  expect(stack.retryStalled()).toBe(true);
  expect(bring).toHaveBeenCalledOnce();
  stack.backDuringHandoff();
  expect(hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowing')]);
  expect(stack.retryStalled()).toBe(true);
  expect(core.aidNavigation.runs.map(run => run.address)).toEqual([{ kind: ADDRESS.HOME }]);
}));
