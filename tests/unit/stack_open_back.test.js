// Back while a page opened from the shown page still loads (#450): the page
// left stacks over the page it was opened from, which the Back reveals at
// once; the handoff's Back waits for the open to settle (deferSend), PTT's
// screens meanwhile answer nothing, a silence stalls the layer, and a later
// Back reveals the next page as during any handoff.
import { NavigationStack } from '../../src/js/navigation_stack';
import { PAGE, HANDOFF_TIMEOUT_MS, HANDOFF_IDLE_MS } from '../../src/js/page_stack';
import { setupI18n, i18n } from '../../src/js/i18n';
import { OpenOwner } from '../../src/js/open_owner';
import { ArticleGestures } from '../../src/js/article_gestures';
import { ArticleHold } from '../../src/js/article_hold';
import { NextArticle } from '../../src/js/next_article';

beforeAll(() => setupI18n());

function fakeLayer(name) {
  const el = new EventTarget();
  el.contains = () => true;
  return {
    name, el, destroyed: false, opened: [],
    show() {}, hide() {}, fitViewport: () => true, alignReal() {},
    destroy() { this.destroyed = true; },
    tapOf: () => 'row-' + name,
    openTapped(core, id) { this.opened.push(id); }
  };
}

// The dashboard > the class list, and the class list captured as a board
// opens from it (the board's page still loading).
function setup() {
  const logs = [];
  const hints = [];
  const buf = new EventTarget();
  Object.assign(buf, { pageState: 2, listRenderOwner: null, whenSettled: fn => fn() });
  const core = {
    buf, conn: Object.assign(new EventTarget(), { isConnected: true }),
    view: { flashListHint: (text, ms, level) => hints.push([text, level]), setListLoading: () => {} },
    debugRecorder: { isRecording: true, log: (tag, info) => logs.push([tag, info]) }
  };
  const stack = new NavigationStack(core);
  core.navigationStack = stack;
  const home = fakeLayer('home');
  const list = fakeLayer('list');
  stack.stack = { pages: [{ kind: PAGE.HOME, board: 'Class', layer: true }, { kind: PAGE.BOARD_LIST, board: 'Class', folder: 'Class' }] };
  stack.captured = [{ kind: PAGE.HOME, board: 'Class', layer: home }];
  stack.pending = { kind: PAGE.BOARD_LIST, board: 'Other', layer: list };
  return { core, stack, home, list, logs, hints };
}

// The Back from the board's page, deferred.
function leave({ core, stack }, sends) {
  expect(stack.enterAbandoned(PAGE.ARTICLE_LIST)).toBe(true);
  const sent = stack.begin({
    level: PAGE.ARTICLE_LIST,
    send: () => { stack.handoff.deferSend(); sends.push('deferred'); return true; },
    follow: () => { sends.push('follow'); return true; }, reveal: () => {},
    finish: () => sends.push('finish'), cancel: () => sends.push('cancel')
  });
  expect(sent).toBe(true);
  return core;
}

const bugs = logs => logs.filter(([tag]) => tag === 'bug').map(([, info]) => info.reason);
const settle = core => core.buf.dispatchEvent(new Event('screenSettled'));

function withTimers(fn) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    fn();
  } finally {
    vi.useRealTimers();
  }
}

test('the page left stacks over the page it was opened from, which the Back reveals', () => {
  const h = setup();
  expect(h.stack.enterAbandoned(PAGE.ARTICLE_LIST)).toBe(true);
  expect(h.stack.revealable()).toBe(h.list);
  expect(h.stack.pending).toBe(null);
});

test('a class group left while it loads stacks as a board list over the list it was opened from', () => {
  const h = setup();
  expect(h.stack.enterAbandoned(PAGE.BOARD_LIST)).toBe(true);
  expect(h.stack.revealable()).toBe(h.list);
});

test('while deferred, PTT\'s screens answer nothing, and each restarts the silence bound', () => withTimers(() => {
  const h = setup();
  const sends = [];
  leave(h, sends);
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS - 1000);
    // The board's notes, its article list: the open's screens, not an answer.
    h.core.buf.pageState = i % 2 ? 2 : 5;
    settle(h.core);
  }
  h.stack.pagePresented(PAGE.ARTICLE_LIST);
  h.stack.pagePresented(PAGE.BOARD_LIST);
  vi.advanceTimersByTime(HANDOFF_IDLE_MS + 10);
  expect(h.stack.handingOff).toBe(true);
  expect(h.stack.handoff.stalled).toBe(false);
  expect(h.stack.shownLayer()).toBe(h.list);
  expect(bugs(h.logs)).toEqual([]);
  expect(sends).toEqual(['deferred']);
}));

test('a silence while deferred stalls the layer with the not-followed message', () => withTimers(() => {
  const h = setup();
  leave(h, []);
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 10);
  expect(h.stack.handoff.stalled).toBe(true);
  expect(h.stack.shownLayer()).toBe(h.list);
  expect(bugs(h.logs)).toEqual(['handoffTimeout']);
  expect(h.hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
}));

test('once ready, the Back goes from its own task and the page revealed takes over when presented', () => withTimers(() => {
  const h = setup();
  const sends = [];
  leave(h, sends);
  h.stack.handoff.sendReady(() => { sends.push('back'); return true; });
  expect(sends).toEqual(['deferred']);
  vi.advanceTimersByTime(0);
  expect(sends).toEqual(['deferred', 'back']);
  h.stack.pagePresented(PAGE.BOARD_LIST);
  vi.advanceTimersByTime(HANDOFF_IDLE_MS + 10);
  expect(h.stack.handingOff).toBe(false);
  expect(sends).toEqual(['deferred', 'back', 'finish']);
  expect(h.stack.stack.pages.map(p => p.kind)).toEqual([PAGE.HOME, PAGE.BOARD_LIST]);
}));

test('a layer stalled by a silence while deferred ends once a retry brings PTT to its page', () => withTimers(() => {
  const h = setup();
  const sends = [];
  leave(h, sends);
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 10);
  expect(h.stack.handoff.stalled).toBe(true);
  h.stack.handoff.resume();
  h.stack.pagePresented(PAGE.BOARD_LIST);
  vi.advanceTimersByTime(HANDOFF_IDLE_MS + 10);
  expect(h.stack.handingOff).toBe(false);
  expect(sends).toEqual(['deferred', 'finish']);
}));

// The layers stay over a disconnect (#348). The open or the screen the Back
// waited for may still settle afterwards: nothing is sent for it.
test('the connection closes while deferred: the late Back is not sent, and the layer ends once PTT is brought to its page', () => withTimers(() => {
  const h = setup();
  const sends = [];
  leave(h, sends);
  const handoff = h.stack.handoff;
  handoff.awaitConnection();
  handoff.sendReady(() => { sends.push('back'); return true; });
  vi.advanceTimersByTime(100);
  expect(sends).toEqual(['deferred']);
  handoff.reconnected();
  handoff.resume();
  h.stack.pagePresented(PAGE.BOARD_LIST);
  vi.advanceTimersByTime(HANDOFF_IDLE_MS + 10);
  expect(h.stack.handingOff).toBe(false);
  expect(sends).toEqual(['deferred', 'finish']);
}));

test('a Back not sendable yet is tried again within the bound counted from ready', () => withTimers(() => {
  const h = setup();
  const sends = [];
  leave(h, sends);
  vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS - 100);
  settle(h.core);
  let open = false;
  h.stack.handoff.sendReady(() => { sends.push(open ? 'back' : 'busy'); return open; });
  vi.advanceTimersByTime(1000);
  open = true;
  vi.advanceTimersByTime(100);
  expect(sends.filter(s => s === 'back')).toEqual(['back']);
  expect(h.stack.handoff.stalled).toBe(false);
}));

test('a Back while deferred reveals the next page at once; PTT follows it after the first is answered', () => withTimers(() => {
  const h = setup();
  const sends = [];
  leave(h, sends);
  expect(h.stack.backDuringHandoff()).toBe(true);
  expect(h.stack.shownLayer()).toBe(h.home);
  vi.advanceTimersByTime(1000);
  expect(sends).toEqual(['deferred']);
  h.stack.handoff.sendReady(() => { sends.push('back'); return true; });
  vi.advanceTimersByTime(0);
  h.stack.pagePresented(PAGE.BOARD_LIST);
  vi.advanceTimersByTime(0);
  expect(sends).toEqual(['deferred', 'back', 'follow']);
}));

test('a failed open stalls the layer: no key is guessed', () => withTimers(() => {
  const h = setup();
  const sends = [];
  leave(h, sends);
  h.stack.handoff.openFailed();
  expect(h.stack.handoff.stalled).toBe(true);
  expect(bugs(h.logs)).toEqual(['unexpectedAnswer']);
  expect(h.hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
  vi.advanceTimersByTime(20000);
  expect(sends).toEqual(['deferred']);
}));

// An article opened from an article list (#453): the list captured as the
// article's page loads.
function articleSetup() {
  const h = setup();
  const marked = [];
  const list = { ...fakeLayer('articles'), opened: () => marked.push('read'), notOpened: () => marked.push('not opened') };
  h.stack.stack = { pages: [{ kind: PAGE.HOME, board: 'Class', layer: true }, { kind: PAGE.ARTICLE_LIST, board: 'Topics' }] };
  h.stack.captured = [{ kind: PAGE.HOME, board: 'Class', layer: h.home }];
  h.stack.pending = { kind: PAGE.ARTICLE_LIST, board: 'Topics', layer: list };
  return { ...h, articles: list, marked };
}

function leaveArticle({ stack }, sends) {
  expect(stack.enterAbandoned(PAGE.ARTICLE)).toBe(true);
  stack.begin({
    level: PAGE.ARTICLE,
    send: () => { stack.handoff.deferSend(); sends.push('deferred'); return true; },
    follow: () => true, reveal: () => {},
    finish: () => sends.push('finish'), cancel: () => sends.push('cancel')
  });
}

test('an article left while it loads stacks over its list, whose row is not marked read', () => {
  const h = articleSetup();
  expect(h.stack.enterAbandoned(PAGE.ARTICLE)).toBe(true);
  expect(h.stack.revealable()).toBe(h.articles);
  expect(h.stack.stack.pages.map(p => p.kind)).toEqual([PAGE.HOME, PAGE.ARTICLE_LIST, PAGE.ARTICLE]);
  expect(h.marked).toEqual(['not opened']);
});

test('the article PTT opens after the Back is not a page reached: the stack keeps the page left and the row unread', () => {
  const h = articleSetup();
  expect(h.stack.enterAbandoned(PAGE.ARTICLE)).toBe(true);
  h.core.articleGestures = { leavesOpen: () => true };
  h.core.easyReading = { _articleKey: 'M.1.A.ABC' };
  Object.assign(h.core.view, { _articleBoard: 'Topics', _articleAuthor: 'bob', _articleTitle: '[Talk] Two', _articleTime: null });
  h.core.buf.pageState = 3;
  h.stack.update();
  expect(h.stack.stack.pages.map(p => [p.kind, p.id])).toEqual([[PAGE.HOME, undefined], [PAGE.ARTICLE_LIST, undefined], [PAGE.ARTICLE, undefined]]);
  expect(h.marked).toEqual(['not opened']);
});

test('the article a next-article open left by a Back still shows is no page reached: no row is followed', () => {
  const h = articleSetup();
  h.stack.enterArticle();
  const pages = h.stack.stack.pages;
  const marked = [...h.marked];
  h.core.nextArticle = { leaving: true };
  h.core.easyReading = { _articleKey: 'M.1.A.ABC' };
  Object.assign(h.core.view, { _articleBoard: 'Topics', _articleAuthor: 'bob', _articleTitle: '[Talk] Two', _articleTime: null });
  h.core.buf.pageState = 3;
  h.stack.update();
  expect(h.stack.stack.pages).toBe(pages);
  expect(h.marked).toEqual(marked);
});

test('once the article left opened, its screens are no answer to the Back from it',() => withTimers(() => {
  const h = articleSetup();
  const sends = [];
  leaveArticle(h, sends);
  // The Enter already sent: PTT opens the article after all.
  h.core.easyReading = { _articleKey: 'M.1.A.ABC' };
  h.core.view._articleBoard = 'Topics';
  h.core.buf.pageState = 3;
  h.stack.handoff.leavesArticle();
  h.stack.handoff.sendReady(() => { sends.push('back'); return true; });
  vi.advanceTimersByTime(0);
  settle(h.core);
  expect(h.stack.handingOff).toBe(true);
  expect(bugs(h.logs)).toEqual([]);
  h.core.buf.pageState = 2;
  h.core.listSession = { state: 'active', _boardName: 'Topics' };
  settle(h.core);
  h.stack.pagePresented(PAGE.ARTICLE_LIST);
  vi.advanceTimersByTime(HANDOFF_IDLE_MS + 10);
  expect(sends).toEqual(['deferred', 'back', 'finish']);
  expect(h.stack.stack.pages.map(p => p.kind)).toEqual([PAGE.HOME, PAGE.ARTICLE_LIST]);
  expect(bugs(h.logs)).toEqual([]);
}));

// The article a next article's open was left over (#454), held over its list:
// its Back waits for that open to settle, and goes from where a fresh screen
// shows PTT. The screen shown here is PTT's box over the list, drawn before
// the open's last key, which PTT left unanswered.
describe('Back from the article a next article\'s open was left over', () => {
  const ROWS = 24;
  const BOX = { 0: ' 【板主:none】看板《Topics》', [ROWS - 1]: ' ▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄ ' };

  // The Back's own slide is over at once here.
  const slid = { _slideExit: (distance, done) => done() };
  beforeEach(() => vi.stubGlobal('window', { innerWidth: 393 }));
  afterEach(() => vi.unstubAllGlobals());
  const listPage = { session: { boardName: 'Topics', selectMode: null } };

  function heldBack() {
    const h = articleSetup();
    h.articles.listPage = listPage;
    const { core, stack } = h;
    stack.enterAbandoned(PAGE.ARTICLE);
    const commands = [];
    Object.assign(core.buf, { rows: ROWS, cols: 80, getRowText: row => BOX[row] || '' });
    core.commandQueue = { enqueue: cmd => commands.push(cmd) };
    core.noteUserAction = () => {};
    core.setModalOpen = () => {};
    const hold = core.articleHold = new ArticleHold(core);
    hold.held = true;
    const below = { layer: h.articles, board: 'Topics', list: 'full' };
    const owner = new OpenOwner(PAGE.ARTICLE);
    owner.abandon();
    const next = Object.assign(Object.create(NextArticle.prototype), { _core: core, _abandoned: owner, _abandonBelow: below });
    const gestures = core.articleGestures = Object.assign(Object.create(ArticleGestures.prototype), {
      core, stack, exitLevel: PAGE.ARTICLE, exitHeld: true, exitOpen: owner, exitOwner: null, ...slid
    });
    gestures._handoff();
    expect(stack.handoff.deferred).toBe(true);
    next._abandonEnded({ ok: false, unanswered: true });
    // One repaint asks where PTT is.
    expect(commands.map(c => c.keys)).toEqual(['']);
    return { ...h, hold, commands };
  }

  test('PTT silent: no key is sent for the box last seen, and the layer stays as one PTT did not follow', () => withTimers(() => {
    const { stack, hold, commands, hints } = heldBack();
    commands[0].onFail('timeout');
    vi.advanceTimersByTime(1000);
    expect(commands.map(c => c.keys)).toEqual(['']);
    expect(stack.handoff.stalled).toBe(true);
    expect(hints.map(([text]) => text)).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
    // The article is no longer held under the list revealed.
    expect(hold.held).toBe(false);
  }));

  test('the repaint shows PTT under that box: its one key closes it', () => withTimers(() => {
    const { stack, hold, commands } = heldBack();
    commands[0].onDone({ article: false });
    vi.advanceTimersByTime(1000);
    expect(commands.map(c => c.keys)).toEqual(['', ' ']);
    expect(stack.handoff.stalled).toBe(false);
    expect(hold.held).toBe(false);
  }));

  test('the layer stalled before the open settled: the article is no longer held, and no key is sent', () => withTimers(() => {
    const { stack, hold, commands } = heldBack();
    vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS + 10);
    expect(stack.handoff.stalled).toBe(true);
    commands[0].onFail('timeout');
    vi.advanceTimersByTime(1000);
    expect(commands.map(c => c.keys)).toEqual(['']);
    expect(hold.held).toBe(false);
  }));

  // No open under way: the Back waits only for PTT's screen to settle, which
  // may come with the login screens of the next connection (#433).
  test('the connection closes while a held article\'s Back waits for the screen: the late settle sends nothing', () => withTimers(() => {
    const { core, stack, articles, hints } = articleSetup();
    articles.listPage = listPage;
    stack.enterAbandoned(PAGE.ARTICLE);
    const commands = [];
    const settles = [];
    Object.assign(core.buf, { rows: ROWS, cols: 80, getRowText: row => BOX[row] || '', whenSettled: fn => settles.push(fn) });
    core.commandQueue = { enqueue: cmd => commands.push(cmd) };
    core.noteUserAction = () => {};
    core.setModalOpen = () => {};
    const hold = core.articleHold = new ArticleHold(core);
    hold.held = true;
    const gestures = core.articleGestures = Object.assign(Object.create(ArticleGestures.prototype), {
      core, stack, exitLevel: PAGE.ARTICLE, exitHeld: true, exitOpen: null, exitOwner: null, ...slid
    });
    gestures._handoff();
    expect(stack.handoff.deferred).toBe(true);
    expect(settles).toHaveLength(1);
    stack.handoff.awaitConnection();
    hold.reset();
    settles[0]();
    vi.advanceTimersByTime(1000);
    expect(commands).toEqual([]);
    expect(hints).toEqual([]);
    expect(stack.handoff.offline).toBe(true);
    expect(stack.shownLayer()).toBe(articles);
  }));
});

describe('OpenOwner', () => {
  test('abandons once, and only an open still under way', () => {
    const stopped = [];
    const owner = new OpenOwner(PAGE.ARTICLE_LIST, { onAbandon: o => stopped.push(o) });
    expect(owner.abandon()).toBe(true);
    expect(owner.abandon()).toBe(false);
    expect(stopped).toEqual([owner]);
  });

  test('settles only after an abandon, the first settle wins, and a waiter hears it once', () => {
    const owner = new OpenOwner(PAGE.ARTICLE_LIST);
    const heard = [];
    expect(owner.opened(PAGE.ARTICLE_LIST)).toBe(false);
    owner.abandon();
    owner.whenAbandonSettled(r => heard.push(r));
    expect(owner.opened(PAGE.BOARD_LIST)).toBe(true);
    expect(owner.settle('failed')).toBe(false);
    owner.whenAbandonSettled(r => heard.push(r));
    expect(heard).toEqual([{ on: 'opened', kind: PAGE.BOARD_LIST }, { on: 'opened', kind: PAGE.BOARD_LIST }]);
    expect(owner.kind).toBe(PAGE.BOARD_LIST);
  });
});
