// @unit-env browser
// real-input: tests/e2e/offline/mobile_stack_open_ahead.offline.spec.js
// An open tapped on a page Back revealed, PTT still following that Back (#540):
// its loading page comes in at once and goes with the kept action, whatever
// ends either. The stack, the handoff, the gestures and the entry are real;
// PTT's screens, the layers and the sessions are not.
import { NavigationStack } from '../../src/js/navigation_stack';
import { ArticleGestures } from '../../src/js/article_gestures';
import { OpenOwner } from '../../src/js/open_owner';
import { PAGE, HANDOFF_TIMEOUT_MS, HANDOFF_IDLE_MS } from '../../src/js/page_stack';
import { setupI18n, i18n } from '../../src/js/i18n';
import { stillLine } from './helpers/ptt_line';

const SLIDE = 400;
const hosts = [];

beforeAll(() => setupI18n());
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => {
  hosts.splice(0).forEach(host => host.remove());
  vi.useRealTimers();
});

const at = node => parseFloat(node.style.translate) || 0;

// The dashboard > a board's list > an article, and the Back from the article:
// the page left slides away over the list's layer. `opens`: what a row of
// either layer opens. `run(row)`: the session's open once PTT is there.
function back({ opens = 'page', run = null } = {}) {
  const host = document.createElement('div');
  const main = document.createElement('div');
  host.appendChild(main);
  document.body.appendChild(host);
  hosts.push(host);
  const hints = [];
  const sends = [];
  const ran = [];
  const loading = new Set();
  const buf = Object.assign(new EventTarget(), { pageState: 3, listRenderOwner: null, whenSettled: fn => fn() });
  const core = {
    buf, conn: Object.assign(new EventTarget(), { isConnected: true }),
    view: {
      mainDisplay: main,
      flashListHint: text => hints.push(text),
      setListLoading: (on, owner) => on ? loading.add(owner) : loading.delete(owner)
    },
    pttLine: stillLine(), setModalOpen() {}, noteUserAction() {}
  };
  const stack = core.navigationStack = new NavigationStack(core);
  const layer = name => {
    const el = document.createElement('div');
    el.dataset.name = name;
    return {
      name, el, destroyed: false, opens,
      show(usable) { host.appendChild(el); this.usable = usable; }, hide() { el.remove(); }, fitViewport: () => true, alignReal() {},
      destroy() { this.destroyed = true; el.remove(); },
      tapOf: () => 'row', opensOf() { return this.opens; },
      openTapped(at, row) { ran.push(name); (run || open)(row); }
    };
  };
  const home = layer('home');
  const list = layer('list');
  // A session's open on the real page: it captures that page and begins.
  const owner = new OpenOwner(PAGE.ARTICLE);
  const open = () => {
    stack.pending = { kind: PAGE.ARTICLE_LIST, board: 'Topics', title: 'Topics', layer: layer('captured') };
    gestures._beginEntry(owner);
  };
  stack.stack = { pages: [
    { kind: PAGE.HOME, board: 'Topics', layer: true }, { kind: PAGE.ARTICLE_LIST, board: 'Topics', layer: true }, { kind: PAGE.ARTICLE, board: 'Topics' }
  ] };
  stack.captured = [{ kind: PAGE.HOME, board: 'Topics', layer: home }, { kind: PAGE.ARTICLE_LIST, board: 'Topics', layer: list }];
  const gestures = core.articleGestures = Object.assign(Object.create(ArticleGestures.prototype), {
    core, stack, entry: null, opening: null, track: null, root: null, exitTimer: null, exitOwner: null, exitLevel: PAGE.ARTICLE,
    update() {}, _updateSwipeable() {}, _awaitPtt: next => next(), _sendBack: level => { sends.push(level); return true; }
  });
  gestures._ensureExit();
  gestures._settleExit(true);
  const slid = () => vi.advanceTimersByTime(SLIDE);
  // PTT shows the page of `kind`, and the reader is idle until it takes over.
  const presents = (kind = PAGE.ARTICLE_LIST) => {
    buf.pageState = 2;
    core.listSession = kind === PAGE.ARTICLE_LIST ? { state: 'active', _boardName: 'Topics' } : null;
    stack.pagePresented(kind);
  };
  const takesOver = () => vi.advanceTimersByTime(HANDOFF_IDLE_MS + 20);
  const tap = () => stack.shownLayer().el.click();
  return { core, stack, gestures, main, home, list, owner, hints, sends, ran, loading, slid, presents, takesOver, tap };
}

// Nothing of the open is left: no kept action, no progress bar of one, and its
// page gone or on its way out.
function expectGivenUp({ stack, gestures, loading, main }) {
  expect(stack.handoff?.action || null).toBe(null);
  expect(loading.has('stackPending')).toBe(false);
  expect(gestures.entry?.waiting || false).toBe(false);
  expect(at(main)).toBe(stack.handingOff || gestures.entry ? window.innerWidth : 0);
}

test('the page comes in at the tap; once PTT is there, the open goes on in it, unmoved', () => {
  const h = back();
  h.slid();
  h.tap();
  const page = h.gestures.entry;
  expect(page.waiting).toBe(true);
  expect(at(h.main)).toBe(0);
  expect(h.ran).toEqual([]);
  h.slid();
  h.presents();
  vi.advanceTimersByTime(HANDOFF_IDLE_MS + 10);
  expect(h.ran).toEqual(['list']);
  expect(h.gestures.entry).toBe(page);
  expect(page.loading).toBe(true);
  expect(page.owner).toBe(h.owner);
  expect(at(h.main)).toBe(0);
  expect(h.main.classList.contains('stackEntryLoading')).toBe(true);
  expect(h.list.destroyed).toBe(true);
  expect(document.querySelectorAll('.stackUnderlay')).toHaveLength(1);
  expect(h.loading.has('stackPending')).toBe(false);
  page.answered();
  expect(h.gestures.entry).toBe(null);
  expect(h.main.classList.contains('stackMoving')).toBe(false);
  expect(document.querySelectorAll('.stackUnderlay')).toHaveLength(0);
});

test('a tap while the page left still slides away: that page leaves first, then the other comes in', () => {
  const h = back();
  h.tap();
  expect(h.gestures.entry).toBe(null);
  expect(at(h.main)).toBe(window.innerWidth);
  expect(h.main.classList.contains('stackEntryLoading')).toBe(false);
  h.slid();
  expect(h.gestures.entry.waiting).toBe(true);
  expect(at(h.main)).toBe(0);
  expect(h.sends, 'PTT\'s Back goes out as before').toEqual([PAGE.ARTICLE]);
});

test('the row is gone, or refused, once PTT is there: the page slides back out over the real list', () => {
  const h = back({ run: () => h.hints.push('gone') });
  h.slid();
  h.tap();
  const page = h.gestures.entry;
  h.presents();
  h.takesOver();
  expect(h.hints).toEqual(['gone']);
  expect(page.withdrawn).toBe(true);
  expectGivenUp(h);
  expect(h.list.destroyed, 'it still shows under the page').toBe(false);
  page.end();
  expect(h.gestures.entry).toBe(null);
  expect(h.list.destroyed).toBe(true);
  expect(h.main.classList.contains('stackMoving')).toBe(false);
  expect(h.main.style.translate).toBe('');
});

test('PTT silent: the page slides out over the list PTT did not follow, and one message says both', () => {
  const h = back();
  h.slid();
  h.tap();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 10);
  expect(h.stack.handoff.stalled).toBe(true);
  expectGivenUp(h);
  expect(h.stack.shownLayer()).toBe(h.list);
  expect(h.hints).toEqual([i18n('stack_pttSilentLostNoRetry').replace('{0}', i18n('stack_lostAction'))]);
  h.presents();
  h.takesOver();
  expect(h.ran).toEqual([]);
});

test('a page PTT did not follow has no loading page: its message only', () => {
  const h = back();
  h.slid();
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 10);
  h.hints.length = 0;
  h.tap();
  expect(h.gestures.entry).toBe(null);
  expect(h.hints).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
});

test('the connection lost: the page slides out, and the open does not run after the reconnect', () => {
  const h = back();
  h.slid();
  h.tap();
  h.stack.handoff.awaitConnection();
  expectGivenUp(h);
  expect(h.hints).toEqual([i18n('stack_actionNotRun')]);
  h.stack.handoff.offline = false;
  h.stack.handoff.resume();
  h.presents();
  h.takesOver();
  expect(h.stack.handingOff).toBe(false);
  expect(h.ran).toEqual([]);
});

test('the handoff ends some other way: nothing of the page is left', () => {
  const h = back();
  h.slid();
  h.tap();
  h.stack._end('disconnected');
  expect(h.stack.handingOff).toBe(false);
  expect(h.gestures.entry).toBe(null);
  expectGivenUp(h);
  expect(h.main.classList.contains('stackEntryLoading')).toBe(false);
  expect(h.main.classList.contains('stackMoving')).toBe(false);
  expect(h.hints).toEqual([i18n('stack_actionNotRun')]);
});

test.each([
  ['a refresh', h => h.stack.refreshWhenReady(() => h.ran.push('refresh')), 'refresh'],
  ['an action that opens nothing', h => h.stack.whenReady(() => h.ran.push('jump')), 'jump'],
  ['a search', h => h.stack.whenReady(() => h.ran.push('search'), { opens: 'result' }), 'search']
])('replaced by %s, the page slides out and only that runs', (name, act, ran) => {
  const h = back();
  h.slid();
  h.tap();
  act(h);
  expect(h.gestures.entry.withdrawn).toBe(true);
  expect(at(h.main)).toBe(window.innerWidth);
  expect(h.loading.has('stackPending')).toBe(true);
  h.presents();
  h.takesOver();
  expect(h.ran).toEqual([ran]);
  expect(h.gestures.entry.withdrawn).toBe(true);
});

test('a dialog opened on the page gives the open up', () => {
  const h = back();
  h.slid();
  h.tap();
  expect(h.stack.deferRevealedAction()).toBeTypeOf('function');
  expectGivenUp(h);
  expect(h.hints).toEqual([]);
});

test('a Back slides the page out and stays on the list; the next one leaves it at once, that page still sliding', () => {
  const h = back();
  h.slid();
  h.tap();
  const page = h.gestures.entry;
  h.gestures.backDuringHandoff();
  expect(page.withdrawn).toBe(true);
  expectGivenUp(h);
  expect(h.stack.shownLayer()).toBe(h.list);
  h.gestures.backDuringHandoff();
  expect(h.stack.shownLayer()).toBe(h.home);
  expect(h.list.destroyed).toBe(true);
  expect(page.withdrawn).toBe(true);
  expect(at(h.main)).toBe(window.innerWidth);
  // PTT follows both Backs, and nothing else went out.
  h.presents();
  h.takesOver();
  h.presents(PAGE.HOME);
  h.takesOver();
  expect(h.sends).toEqual([PAGE.ARTICLE, PAGE.ARTICLE_LIST]);
  expect(h.stack.handingOff).toBe(false);
  expect(h.ran).toEqual([]);
  expect(h.hints).toEqual([]);
});

test('the page below takes no touch from the tap until the open is given up', () => {
  const h = back();
  h.slid();
  expect(h.list.usable).toBe(true);
  h.tap();
  expect(h.list.usable).toBe(false);
  h.gestures.backDuringHandoff();
  expect(h.list.usable).toBe(true);
  h.tap();
  expect(h.list.usable).toBe(false);
});

test('another row tapped before the page given up is out: it comes in again, for that row only', () => {
  const h = back();
  h.slid();
  h.tap();
  const page = h.gestures.entry;
  h.gestures.backDuringHandoff();
  h.tap();
  expect(h.gestures.entry).toBe(page);
  expect(page.waiting).toBe(true);
  expect(at(h.main)).toBe(0);
  h.presents();
  h.takesOver();
  expect(h.ran).toEqual(['list']);
  expect(page.loading).toBe(true);
});

test('a Back just after PTT is there, before the open has started, gives it up too', () => {
  const h = back();
  h.slid();
  h.tap();
  const page = h.gestures.entry;
  h.presents();
  while (h.stack.handingOff) vi.advanceTimersToNextTimer();
  expect(page.waiting).toBe(true);
  expect(h.ran).toEqual([]);
  expect(h.gestures.leaveHeld()).toBe(true);
  h.slid();
  expect(h.ran).toEqual([]);
  expect(page.waiting).toBe(false);
  expectGivenUp(h);
});

test('PTT two pages behind: one page waits for both Backs', () => {
  const h = back();
  h.slid();
  h.gestures.backDuringHandoff();
  h.tap();
  const page = h.gestures.entry;
  h.presents();
  h.takesOver();
  expect(h.sends).toEqual([PAGE.ARTICLE, PAGE.ARTICLE_LIST]);
  expect(h.gestures.entry).toBe(page);
  expect(page.waiting).toBe(true);
  expect(h.ran).toEqual([]);
  h.presents(PAGE.HOME);
  h.takesOver();
  expect(h.ran).toEqual(['home']);
  expect(page.loading).toBe(true);
});

test('what opens no page the reader can expect has no loading page; a Back only cancels it', () => {
  const h = back({ opens: 'result' });
  h.slid();
  h.tap();
  expect(h.gestures.entry).toBe(null);
  expect(h.loading.has('stackPending')).toBe(true);
  h.gestures.backDuringHandoff();
  expectGivenUp(h);
  expect(h.stack.shownLayer()).toBe(h.list);
  h.gestures.backDuringHandoff();
  expect(h.stack.shownLayer()).toBe(h.home);
});

describe('a Back after a kept action that opens nothing leaves the page', () => {
  test.each([
    ['a refresh goes without a word', h => h.stack.refreshWhenReady(() => h.ran.push('refresh')), []],
    ['a comment is named', h => h.stack.whenReady(() => h.ran.push('comment'), { lost: 'comment' }), ['stack_commentNotSent']],
    ['a mark read is named', h => h.stack.whenReady(() => h.ran.push('mark'), { lost: 'markRead' }), ['stack_markReadNotRun']]
  ])('%s', (name, act, texts) => {
    const h = back();
    h.slid();
    act(h);
    h.gestures.backDuringHandoff();
    expect(h.stack.shownLayer()).toBe(h.home);
    expect(h.hints).toEqual(texts.map(key => i18n(key)));
    h.presents();
    h.takesOver();
    h.presents(PAGE.HOME);
    h.takesOver();
    expect(h.ran).toEqual([]);
  });

  test.each([
    ['a comment', 'comment', 'stack_commentNotSent'],
    ['a mark read', 'markRead', 'stack_markReadNotRun']
  ])('%s another action replaces is named, once, and that action runs', (name, lost, text) => {
    const h = back();
    h.slid();
    h.stack.whenReady(() => h.ran.push(lost), { lost });
    h.stack.refreshWhenReady(() => h.ran.push('refresh'));
    expect(h.hints).toEqual([i18n(text)]);
    h.stack.refreshWhenReady(() => h.ran.push('refresh again'));
    h.presents();
    h.takesOver();
    vi.advanceTimersByTime(10);
    expect(h.ran).toEqual(['refresh again']);
    expect(h.hints).toEqual([i18n(text)]);
  });

  test('the same mark read made again is one request: nothing to name', () => {
    const h = back();
    h.slid();
    const mark = row => h.stack.whenReady(() => h.ran.push(row), { lost: 'markRead', request: row });
    mark('row 1');
    mark('row 1');
    expect(h.hints).toEqual([]);
    mark('row 2');
    expect(h.hints).toEqual([i18n('stack_markReadNotRun')]);
  });

  test('a write PTT did not follow for is named in that one message', () => {
    const h = back();
    h.slid();
    h.stack.whenReady(() => {}, { lost: 'markRead' });
    vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 10);
    expect(h.hints).toEqual([i18n('stack_pttSilentLostNoRetry').replace('{0}', i18n('stack_lostMarkRead'))]);
  });
});
