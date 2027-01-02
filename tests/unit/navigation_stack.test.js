// The handoff of a Back with no live page below (#32, #53): it waits for
// whatever page PTT shows next, and the page being left is not that answer.
// Also the post-time order a list layer's selection follows (#74).
import { NavigationStack, postedBefore } from '../../src/js/navigation_stack';
import { PAGE, NO_ROUTE_BACK, withAddress } from '../../src/js/page_stack';
import { listOrigin } from '../../src/js/mail_jump';
import { openArticleKey, Handoff } from '../../src/js/stack_handoff';
import { STACK_NOTICE_MS } from '../../src/js/stack_layer';
import { HINT_ERROR } from '../../src/js/status_hint';
import { MAIL_LIST_KEY, gemListKeyOfRow } from '../../src/js/screen_titles';
import { setupI18n, i18n } from '../../src/js/i18n';

beforeAll(() => setupI18n());

function fakeCore() {
  const ends = [];
  const buf = new EventTarget();
  Object.assign(buf, { pageState: 2, listRenderOwner: 'board-list' });
  const core = {
    buf, conn: Object.assign(new EventTarget(), { isConnected: true }), view: {},
    debugRecorder: { isRecording: true, log: (tag, info) => info.mark === 'end' && ends.push(info.how) }
  };
  return { core, ends };
}

const settle = (core, pageState, owner) => {
  Object.assign(core.buf, { pageState, listRenderOwner: owner });
  core.buf.dispatchEvent(new Event('screenSettled'));
};

test('a board list left with nothing below waits through its own redraws and ends on PTT\'s next page', () => {
  const { core, ends } = fakeCore();
  const stack = new NavigationStack(core);
  let finished = 0;
  const sent = stack.begin({ level: PAGE.BOARD_LIST, send: () => true, finish: () => finished++, cancel: () => {} });
  expect(sent).toBe(true);
  settle(core, 2, 'board-list');
  expect(finished).toBe(0);
  settle(core, 1, null);
  expect(finished).toBe(1);
  expect(ends).toEqual(['presented']);
});

test('post times in order, and no order when either is unknown or they are equal', () => {
  const nov8 = 'Sun Nov  8 20:13:20 2026';
  expect(postedBefore('Fri Oct 16 22:13:20 2026', nov8)).toBe(true);
  expect(postedBefore(nov8, 'Fri Oct 16 22:13:20 2026')).toBe(false);
  expect(postedBefore('Sun Nov  8 20:13:19 2026', nov8)).toBe(true);
  expect(postedBefore(nov8, nov8)).toBe(null);
  expect(postedBefore(null, nov8)).toBe(null);
  expect(postedBefore('not a time', nov8)).toBe(null);
});

// An action made before PTT has caught up (#121): remembered with the progress
// bar showing, the last one wins, and it runs once the real page takes over;
// a handoff that times out drops it instead.
function rememberDuring(core, stack) {
  const loading = [];
  core.view.setListLoading = (on, owner) => loading.push([on, owner]);
  const done = [];
  stack.begin({ level: PAGE.BOARD_LIST, send: () => true, finish: () => {}, cancel: () => {} });
  stack.remember({ run: () => done.push('first'), drop: how => done.push('dropped first ' + how) });
  stack.remember({ run: () => done.push('second'), drop: how => done.push('dropped second ' + how) });
  return { loading, done };
}

test('an action remembered during a handoff runs, last one only, once PTT presents its page', () => {
  vi.useFakeTimers();
  try {
    const { core } = fakeCore();
    const stack = new NavigationStack(core);
    const { loading, done } = rememberDuring(core, stack);
    expect(loading).toContainEqual([true, 'stackPending']);
    settle(core, 1, null);
    expect(loading.at(-1)).toEqual([false, 'stackPending']);
    expect(done).toEqual([]);
    vi.runOnlyPendingTimers();
    expect(done).toEqual(['second']);
  } finally {
    vi.useRealTimers();
  }
});

test('an action remembered during a handoff that times out is dropped', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const { core, ends } = fakeCore();
    const stack = new NavigationStack(core);
    const { loading, done } = rememberDuring(core, stack);
    vi.advanceTimersByTime(6000);
    expect(ends).toEqual(['timeout']);
    expect(done).toEqual(['dropped second timeout']);
    expect(loading.at(-1)).toEqual([false, 'stackPending']);
  } finally {
    vi.useRealTimers();
  }
});

// An action on a revealed page (#124) runs at once when nothing is handed
// off; during a handoff it is remembered, and dropping it says it did not run.
test('an action made when ready runs at once, and one dropped by a timeout gives a notice', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const { core, ends } = fakeCore();
    const hints = [];
    core.view.flashListHint = text => hints.push(text);
    const stack = new NavigationStack(core);
    const done = [];
    stack.whenReady(() => done.push('now'));
    expect(done).toEqual(['now']);
    stack.begin({ level: PAGE.BOARD_LIST, send: () => true, finish: () => {}, cancel: () => {} });
    stack.whenReady(() => done.push('later'));
    expect(done).toEqual(['now']);
    vi.advanceTimersByTime(6000);
    expect(ends).toEqual(['timeout']);
    expect(done).toEqual(['now']);
    expect(hints).toEqual([i18n('stack_actionNotRun')]);
    expect(hints[0]).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

// A debug recording keeps what became of each action made during a handoff
// (#119): remembered, replaced, run or dropped, with the reason.
test('a debug recording logs each remembered action and how it ended', () => {
  const { core } = fakeCore();
  const actions = [];
  core.debugRecorder.log = (tag, info) => tag === 'stack.action' && actions.push(info);
  core.view.setListLoading = () => {};
  const stack = new NavigationStack(core);
  stack.begin({ level: PAGE.BOARD_LIST, send: () => true, finish: () => {}, cancel: () => {} });
  stack.remember({ run: () => {}, drop: () => {} });
  stack.remember({ run: () => {}, drop: () => {} });
  settle(core, 1, null);
  expect(actions.map(a => [a.outcome, a.replaced ?? a.reason ?? null])).toEqual([
    ['remembered', false], ['remembered', true], ['run', 'presented']
  ]);
  stack.whenReady(() => {});
  expect(actions[actions.length - 1].outcome).toBe('runNow');
});

// A mail has no board (its header has no 看板 field, so the view keeps none):
// opened from the mail list, it is that list's article, keyed under the
// mailbox, so the list stacks under it like an article list (#196).
test('a mail opened from the mail list is keyed under the mailbox', () => {
  const core = { easyReading: { _articleKey: 'k' }, view: { _articleBoard: null }, listSession: { isMailList: () => true } };
  expect(openArticleKey(core)).toBe('【郵件選單】\nk');
  core.listSession.isMailList = () => false;
  expect(openArticleKey(core)).toBe(null);
  core.view._articleBoard = 'Test';
  expect(openArticleKey(core)).toBe('Test\nk');
});

test('the article page of a mail is on the mailbox', () => {
  const core = {
    buf: new EventTarget(), conn: new EventTarget(),
    easyReading: { _articleKey: 'k' }, view: { _articleBoard: null }, listSession: { isMailList: () => true }
  };
  const stack = new NavigationStack(core);
  expect(stack._articlePage()).toEqual({ kind: PAGE.ARTICLE, board: '【郵件選單】', id: '【郵件選單】\nk' });
});

// The page the inbox's new-mail item leaves (#325) stays under the mailbox
// list once list easy reading presents that list, with its route back or
// none (the stacking itself: mobile_inbox_mail_jump.offline.spec.js).
describe('the page kept for the mailbox list', () => {
  function kept() {
    const { core } = fakeCore();
    const stack = new NavigationStack(core);
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: { destroy: vi.fn() }, jump: true, toMailbox: true };
    stack.pending = captured;
    core.listSession = { state: 'active', _renderMode: 'buffer', isMailList: () => false };
    return { core, stack, captured };
  }
  const ORIGIN = { kind: 'board', board: 'Test', aid: null, lineIndex: null, label: 'Test 看板' };

  // Back reveals it and stalls there, with no retry (NavigationStack.begin).
  test('without a route back it is kept, as a page PTT cannot be brought to', () => {
    const { stack, captured } = kept();
    expect(stack.mailboxEnded(captured, null)).toBe(true);
    expect(captured.layer.destroy).not.toHaveBeenCalled();
    expect(captured.mailboxOrigin).toBe(NO_ROUTE_BACK);
    expect(stack.pending).toBe(captured);
  });

  test('with one it waits for the mailbox list to be presented', () => {
    const { core, stack, captured } = kept();
    expect(stack.mailboxEnded(captured, ORIGIN)).toBe(true);
    expect(captured.mailboxOrigin).toBe(ORIGIN);
    expect(stack.mailboxLanding()).toBeNull();
    core.listSession.isMailList = () => true;
    expect(stack.mailboxLanding()).toBe(captured);
    core.listSession._renderMode = 'native';
    expect(stack.mailboxLanding()).toBeNull();
  });

  // A list whose caption cannot prove it the board's full list (the legacy
  // caption every list shares) has no route the app can trust: s<board> may
  // show another list than the one left.
  test('a list that cannot prove it is the full list is kept with no route back', () => {
    const capture = (over) => {
      const { core } = fakeCore();
      Object.assign(core, { mobile: true, listSession: { _boardName: 'Test' } });
      const stack = new NavigationStack(core);
      stack._stacksBoards = () => true;
      const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', fullList: false, layer: { listPage: {} }, ...over };
      stack.captureList = () => captured;
      expect(stack.captureMailbox()).toBe(captured);
      return captured;
    };
    expect(capture({}).noRoute).toBe(true);
    expect(capture({ fullList: true }).noRoute).toBeFalsy();
    expect(capture({ layer: { listPage: { search: { board: 'Test' } } } }).noRoute).toBeFalsy();
  });

  test('a page no longer pending is not taken for it', () => {
    const { stack, captured } = kept();
    stack.pending = { kind: PAGE.ARTICLE, board: 'Test' };
    expect(stack.mailboxEnded(captured, ORIGIN)).toBe(false);
    expect(captured.mailboxOrigin).toBeUndefined();
  });
});

// A gem page (#325) records its digest address as it is stacked: the root
// over the board's list it was entered from, then the title of each row
// opened, with its number as a hint only.
describe("a gem page's digest address", () => {
  const stack = () => new NavigationStack(fakeCore().core);
  const ROOT_KEY = '【精華文章】Test ◆ [文摘]';
  const root = { board: 'Test', path: [], item: null, hints: { path: [] } };

  test('the digest over its board list is the root', () => {
    const page = { kind: PAGE.ARTICLE_LIST, board: ROOT_KEY };
    expect(stack()._gemOf(page, { toGem: true, board: 'Test' }, { kind: PAGE.ARTICLE_LIST, board: 'Test' })).toEqual(root);
  });

  test('a directory and an item add the title of the row opened', () => {
    const below = { kind: PAGE.ARTICLE_LIST, board: ROOT_KEY, gem: root };
    const dir = stack()._gemOf({ kind: PAGE.ARTICLE_LIST, board: '【精華文章】Test ◆ Beta' },
      { board: ROOT_KEY, gemDir: true, gemPick: { num: 2, title: 'Beta', dir: true } }, below);
    expect(dir).toEqual({ board: 'Test', path: ['Beta'], item: null, hints: { path: [2] } });
    const item = stack()._gemOf({ kind: PAGE.ARTICLE, board: 'Other' },
      { board: '【精華文章】Test ◆ Beta', gemPick: { num: 5, title: 'an item', dir: false } },
      { kind: PAGE.ARTICLE_LIST, board: '【精華文章】Test ◆ Beta', gem: dir });
    expect(item).toEqual({ board: 'Test', path: ['Beta'], item: 'an item', hints: { path: [2], item: 5 } });
  });

  // A jump's page (到原文 from an item) is no gem page of the digest.
  test('none for a page a jump reached', () => {
    const below = { kind: PAGE.ARTICLE_LIST, board: ROOT_KEY, gem: root };
    expect(stack()._gemOf({ kind: PAGE.ARTICLE, board: 'Other' },
      { board: ROOT_KEY, jump: true, gemPick: { num: 1, title: 'x', dir: false } }, below)).toBeNull();
  });

  test('none without the row opened or a parent with an address', () => {
    const below = { kind: PAGE.ARTICLE_LIST, board: ROOT_KEY, gem: root };
    expect(stack()._gemOf({ kind: PAGE.ARTICLE, board: 'Other' }, { board: ROOT_KEY, gemPick: null }, below)).toBeNull();
    expect(stack()._gemOf({ kind: PAGE.ARTICLE, board: 'Other' },
      { board: ROOT_KEY, gemPick: { num: 1, title: 'x', dir: false } }, { kind: PAGE.ARTICLE_LIST, board: ROOT_KEY })).toBeNull();
  });
});

// A gem directory entered some other way than the digest's Tab (#325), such
// as PTT's own z to the board's gem area, is stacked without the digest's
// root: it has no digest address. The mailbox opened over it keeps it with
// no route back, and Back from the mailbox reveals it stalled with the
// not-followed message, sending nothing.
test('a gem directory entered without the digest has no address: Back from the mailbox over it stalls and sends nothing', () => {
  const { core } = fakeCore();
  const bugs = [];
  const hints = [];
  core.debugRecorder.log = (tag, info) => tag === 'bug' && bugs.push(info);
  core.view.flashListHint = text => hints.push(text);
  core.view.setListLoading = () => {};
  core.aidNavigation = { startBring: vi.fn(() => true) };
  const layerOf = () => ({ show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), fitViewport: () => true, el: new EventTarget() });
  const Z_KEY = '【精華文章】Test ◆ Test 精華區';
  const stack = new NavigationStack(core);
  stack._showsSearchResults = () => false;
  stack.stack = { pages: [withAddress({ kind: PAGE.ARTICLE_LIST, board: 'Test' })] };
  const below = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf() };
  expect(stack._gemOf({ kind: PAGE.ARTICLE_LIST, board: Z_KEY }, below, stack.stack.pages[0])).toBeNull();
  stack.pending = below;
  stack._enter({ kind: PAGE.ARTICLE_LIST, board: Z_KEY }, () => true);
  expect(stack.stack.pages[1]).toEqual(expect.objectContaining({ board: Z_KEY, address: null }));
  expect(stack.stack.pages[1].gem).toBeUndefined();

  core.listSession = { state: 'active', _renderMode: 'buffer', isMailList: () => false, _boardName: Z_KEY };
  core.buf.pageState = 2;
  stack._stacksBoards = () => true;
  const captured = { kind: PAGE.ARTICLE_LIST, board: Z_KEY, layer: layerOf(), title: '精華區' };
  stack.captureList = () => (stack.pending = captured);
  expect(stack.captureMailbox()).toBe(captured);
  expect(captured.listRoute).toBeUndefined();
  // The mailbox jump finds no way back to it either (mail_jump.listOrigin).
  expect(listOrigin(null, captured)).toBeNull();
  expect(stack.mailboxEnded(captured, null)).toBe(true);
  core.listSession.isMailList = () => true;
  core.listSession._boardName = '【郵件選單】';
  stack._enterList('【郵件選單】');
  expect(stack.stack.pages.map((p) => p.board)).toEqual(['Test', Z_KEY, '【郵件選單】']);

  const send = vi.fn(() => true);
  expect(stack.begin({ level: PAGE.ARTICLE_LIST, send, finish: vi.fn(), cancel: vi.fn() })).toBe(true);
  expect(captured.layer.show).toHaveBeenCalledWith(true);
  expect(stack.handoff.stalled).toBe(true);
  expect(send).not.toHaveBeenCalled();
  expect(core.aidNavigation.startBring).not.toHaveBeenCalled();
  expect(hints).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
  expect(bugs).toEqual([]);
});

// A digest item revealed by Back (#325) is read-only like the live one: the
// page it was captured from says so, and no comment is offered on it.
describe('a revealed digest item', () => {
  function revealing(toolbar) {
    const { core } = fakeCore();
    const stack = new NavigationStack(core);
    stack.handoff = { shownTarget: () => PAGE.ARTICLE, layer: {}, toolbar };
    return stack;
  }

  test('is told from a revealed board article', () => {
    expect(revealing({ gemArticle: true }).showsGemArticleLayer()).toBe(true);
    expect(revealing({ gemArticle: false }).showsGemArticleLayer()).toBe(false);
    expect(revealing(null).showsGemArticleLayer()).toBe(false);
  });

  test('is no layer when nothing is revealed', () => {
    const { core } = fakeCore();
    expect(new NavigationStack(core).showsGemArticleLayer()).toBe(false);
  });
});

// The comment bar shows over a revealed article only while a comment on it
// goes out once PTT is there.
describe('a comment on a revealed article', () => {
  function takes(state, gone = null) {
    const { core } = fakeCore();
    const stack = new NavigationStack(core);
    const handoff = new Handoff(core, null, { level: PAGE.ARTICLE_LIST, board: 'Test', end: vi.fn(), finish: vi.fn() });
    Object.assign(handoff, { target: PAGE.ARTICLE, layer: {}, toolbar: {} }, state);
    stack.handoff = gone ? null : handoff;
    stack.gone = gone;
    return stack.layerTakesComment();
  }

  test.each([
    ['PTT on its way there', {}, true],
    ['PTT brought there by its address after a reconnect', { stalled: true, routing: {} }, true],
    ['no connection', { stalled: true, offline: true }, false],
    ['PTT did not follow', { stalled: true }, false],
    ['a digest item', { toolbar: { gemArticle: true } }, false]
  ])('%s', (_what, state, taken) => {
    expect(takes(state)).toBe(taken);
  });

  test('a source that could not be reopened takes none', () => {
    expect(takes({}, {})).toBe(false);
  });
});

// A page read in for the reader held back articles new since the list was
// loaded (#359): the notice of #128, outside a Back, on an article list only.
describe('the new-articles notice for rows a page held back', () => {
  const noticeOn = (page, handoff = null) => {
    const { core } = fakeCore();
    const hints = [];
    core.view.flashListHint = text => hints.push(text);
    const stack = new NavigationStack(core);
    if (page) stack.stack.pages.push(page);
    stack.handoff = handoff;
    return { shown: stack.noticeNewRows(), hints };
  };

  test('an article list shows it', () => {
    expect(noticeOn({ kind: PAGE.ARTICLE_LIST })).toEqual({ shown: true, hints: [i18n('stack_newArticles')] });
  });

  test('search results, the home dashboard and a Back in progress show none', () => {
    expect(noticeOn({ kind: PAGE.ARTICLE_LIST, results: true })).toEqual({ shown: false, hints: [] });
    expect(noticeOn({ kind: PAGE.HOME })).toEqual({ shown: false, hints: [] });
    expect(noticeOn({ kind: PAGE.ARTICLE_LIST }, {})).toEqual({ shown: false, hints: [] });
  });
});

// A page left for the mailbox with no route back (#325) is one PTT cannot
// follow by design: revealed by a later Back, PTT is brought by address from
// there on, as on the first Back (bringFirst). The page itself has none: it
// stays with the no-retry message and logs no bug.
test('a later Back to a page with no route back brings PTT by address from there and logs no bug', () => {
  const { core } = fakeCore();
  const bugs = [];
  const hints = [];
  core.debugRecorder.log = (tag, info) => tag === 'bug' && bugs.push(info);
  core.view.flashListHint = text => hints.push(text);
  const stack = new NavigationStack(core);
  const layer = { show() {}, hide() {}, destroy() {}, el: new EventTarget() };
  const revealed = { page: { kind: PAGE.ARTICLE, board: 'Test' }, layer, jumpBack: NO_ROUTE_BACK };
  const h = stack.handoff = new Handoff(core, revealed, { level: PAGE.ARTICLE_LIST, board: 'Test', end: how => stack._end(how) });
  h.sendFollow();
  expect(h.stalled).toBe(true);
  expect(h.routed).toBe(true);
  expect(stack.handoff).toBe(h);
  expect(bugs).toEqual([]);
  expect(hints).toEqual([i18n('stack_pttNotFollowingReopen')]);
});

// An empty mailbox over a page with no route back (#325): PTT is on its
// main menu, and the page stays shown as the layer a Back from the mailbox
// would reveal, stalled with the no-retry message; nothing is sent for it,
// and a later Back reveals the layers below.
describe('a page an empty mailbox leaves with no route back', () => {
  const layerOf = () => ({ show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), fitViewport: () => true, el: new EventTarget() });
  function keptOver({ pages, below = [], captured, notice }) {
    const { core, ends } = fakeCore();
    const bugs = [];
    const hints = [];
    core.debugRecorder.log = (tag, info) => {
      if (tag === 'bug') bugs.push(info);
      if (info.mark === 'end') ends.push(info.how);
    };
    core.view.flashListHint = text => hints.push(text);
    core.view.setListLoading = () => {};
    core.aidNavigation = { startBring: vi.fn(() => true) };
    const stack = new NavigationStack(core);
    stack.stack = { pages };
    below.forEach((lower, i) => { stack.captured[i] = lower; });
    stack.pending = captured;
    const present = vi.fn();
    const finish = vi.fn();
    const kept = stack.keepUnrouted(captured, { present, notice, finish, follow: vi.fn(() => true) });
    return { core, ends, bugs, hints, stack, present, finish, kept };
  }
  const HOME = { kind: PAGE.HOME, board: 'Test', layer: true, address: { kind: 'home' } };
  const LIST = { kind: PAGE.ARTICLE_LIST, board: 'Test', address: { kind: 'articleList', board: 'Test', anchor: null } };

  test('the page stays shown, stalled with the no-retry message, and nothing is sent', () => {
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), title: 'Test', jump: true, toMailbox: true };
    const home = { kind: PAGE.HOME, layer: layerOf(), title: 'home' };
    const { core, bugs, hints, stack, present, kept } = keptOver({ pages: [HOME, LIST], below: [home], captured });
    expect(kept).toBe(true);
    expect(present).toHaveBeenCalledWith(captured.layer, 'Test', undefined);
    expect(captured.layer.show).toHaveBeenCalledWith(true);
    expect(stack.handoff.stalled).toBe(true);
    expect(stack.pending).toBeNull();
    // The list's own address (the board's full list) is no route back.
    expect(stack.stack.pages[1]).toEqual(expect.objectContaining({ kind: PAGE.ARTICLE_LIST, board: 'Test', address: null, jumpBack: NO_ROUTE_BACK }));
    expect(core.aidNavigation.startBring).not.toHaveBeenCalled();
    expect(hints).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
    expect(bugs).toEqual([]);
    // Pull-to-refresh sends nothing either.
    expect(stack.retryStalled(() => {})).toBe(false);
    expect(core.aidNavigation.startBring).not.toHaveBeenCalled();
  });

  // The empty mailbox's message stands for the page's first not-followed
  // message: the reader is told once (#325).
  test('a notice replaces the first not-followed message only', () => {
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), title: 'Test', jump: true, toMailbox: true };
    const home = { kind: PAGE.HOME, layer: layerOf(), title: 'home' };
    const { hints, stack } = keptOver({ pages: [HOME, LIST], below: [home], captured, notice: 'mailJump_emptyNoRoute' });
    expect(hints).toEqual([i18n('mailJump_emptyNoRoute')]);
    stack.handoff.notFollowed();
    expect(hints).toEqual([i18n('mailJump_emptyNoRoute'), i18n('stack_pttNotFollowingNoRetry')]);
  });

  test('a Back reveals the layer below and brings PTT there by its address', () => {
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), title: 'Test', jump: true, toMailbox: true };
    const home = { kind: PAGE.HOME, layer: layerOf(), title: 'home' };
    const { core, bugs, stack } = keptOver({ pages: [HOME, LIST], below: [home], captured });
    expect(stack.backDuringHandoff()).toBe(true);
    expect(captured.layer.destroy).toHaveBeenCalled();
    expect(home.layer.show).toHaveBeenCalledWith(true);
    expect(core.aidNavigation.startBring).toHaveBeenCalledWith({ kind: 'home' }, expect.any(Function));
    expect(bugs).toEqual([]);
  });

  test('with no layer below, a Back leaves it for the page PTT shows', () => {
    const captured = { kind: PAGE.BOARD_LIST, board: null, layer: layerOf(), title: '分類看板', jump: true, toMailbox: true };
    const { ends, bugs, stack, finish, kept } = keptOver({ pages: [{ kind: PAGE.BOARD_LIST, board: 'C_Chat' }], captured });
    expect(kept).toBe(true);
    expect(stack.backDuringHandoff()).toBe(true);
    expect(stack.handoff).toBeNull();
    expect(finish).toHaveBeenCalled();
    expect(ends).toEqual(['unexpected']);
    expect(bugs).toEqual([]);
  });

  test('a page no longer pending is not kept', () => {
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf() };
    const { core } = fakeCore();
    const stack = new NavigationStack(core);
    stack.pending = { kind: PAGE.ARTICLE, board: 'Test', layer: layerOf() };
    expect(stack.keepUnrouted(captured, { present: vi.fn() })).toBe(false);
    expect(stack.handoff).toBeNull();
  });

  // A page left for the mailbox list with no route back (mailboxEnded) is
  // not brought back by its own address either: Back to it stalls.
  test('under the mailbox list it keeps no address', () => {
    const { core } = fakeCore();
    core.listSession = { state: 'active', _renderMode: 'buffer', isMailList: () => true };
    const stack = new NavigationStack(core);
    stack.stack = { pages: [LIST] };
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), jump: true, toMailbox: true };
    stack.pending = captured;
    stack.mailboxEnded(captured, null);
    stack._enterList('【郵件選單】');
    expect(stack.stack.pages[0]).toEqual(expect.objectContaining({ board: 'Test', address: null, jumpBack: NO_ROUTE_BACK }));
    expect(stack._revealIn(stack.stack)?.page.address).toBeNull();
  });
});

// A jump by code from the page shown found no such article (#461): PTT shows
// the board's list, and the page stays in its own place, revealed from that
// list, while PTT is walked back to it by the jump's route back.
describe('the page a jump to a missing article left stays', () => {
  const layerOf = () => ({ show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), notOpened: vi.fn(), fitViewport: () => true, el: new EventTarget() });
  const ORIGIN = { kind: 'board', board: 'Test', aid: null };
  function keptOver(captured, send = vi.fn(() => true)) {
    const { core, ends } = fakeCore();
    core.view.flashListHint = () => {};
    core.view.setListLoading = () => {};
    const stack = new NavigationStack(core);
    stack.stack = { pages: [{ kind: PAGE.ARTICLE_LIST, board: 'Test', address: { kind: 'articleList', board: 'Test', anchor: null } }] };
    stack.pending = captured;
    const present = vi.fn();
    const finish = vi.fn();
    const kept = stack.keepMissed(captured, 'Other', ORIGIN, { present, send, finish, follow: vi.fn(() => true) });
    return { core, ends, stack, present, finish, send, kept };
  }

  test('the page stays shown over the board\'s list, and PTT is sent back to it by the route back', () => {
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), title: 'Test', jump: true };
    const { stack, present, send, kept } = keptOver(captured);
    expect(kept).toBe(true);
    expect(present).toHaveBeenCalledWith(captured.layer, 'Test', undefined);
    expect(send).toHaveBeenCalledWith(ORIGIN, true);
    // Its selected row was not read.
    expect(captured.layer.notOpened).toHaveBeenCalled();
    expect(stack.pending).toBeNull();
    expect(stack.handoff.stalled).toBe(false);
    expect(stack.stack.pages).toEqual([
      expect.objectContaining({ kind: PAGE.ARTICLE_LIST, board: 'Test', jumpBack: ORIGIN }),
      expect.objectContaining({ kind: PAGE.ARTICLE_LIST, board: 'Other', jumped: true, kept: true })
    ]);
  });

  test('a route back not sent keeps nothing', () => {
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), title: 'Test', jump: true };
    const { stack, finish, kept } = keptOver(captured, vi.fn(() => false));
    expect(kept).toBe(false);
    expect(stack.handoff).toBeNull();
    expect(finish).toHaveBeenCalled();
  });

  test('a page no longer pending is not kept', () => {
    const { core } = fakeCore();
    const stack = new NavigationStack(core);
    stack.pending = { kind: PAGE.ARTICLE, board: 'Test', layer: layerOf() };
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf() };
    expect(stack.keepMissed(captured, 'Other', ORIGIN, { present: vi.fn(), send: vi.fn() })).toBe(false);
    expect(stack.handoff).toBeNull();
  });
});

// The same for what is no jump (#546): an answer given up on the way to a page
// leaves the page it was asked from shown, over a stand-in of another kind.
describe('a page kept shown over a stand-in', () => {
  const layerOf = () => ({ show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), notOpened: vi.fn(), fitViewport: () => true, el: new EventTarget() });
  const HOME = { kind: PAGE.HOME, board: 'Test', layer: true, address: { kind: 'home' } };
  const LIST = { kind: PAGE.ARTICLE_LIST, board: 'Test', address: { kind: 'articleList', board: 'Test', anchor: null } };
  const LOCAL = { kind: 'local', board: 'Test', kept: true };

  function keptShown(options = {}) {
    const { core, ends } = fakeCore();
    Object.assign(core.view, { flashListHint: () => {}, setListLoading: () => {} });
    const stack = new NavigationStack(core);
    const home = layerOf();
    stack.stack = { pages: [HOME, LIST] };
    stack.captured = [{ kind: PAGE.HOME, board: 'Test', layer: home }];
    const captured = stack.pending = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), title: 'Test' };
    const parts = { present: vi.fn(), send: vi.fn(() => true), finish: vi.fn(), follow: vi.fn(() => true) };
    const kept = stack.keepShown(captured, { board: 'Test', standIn: LOCAL, ...parts, ...options });
    return { core, ends, stack, captured, home, kept, ...parts };
  }

  test('without a way back of its own it is the page PTT\'s Back leads to', () => {
    const { stack, captured, home, kept, present, send } = keptShown();
    expect(kept).toBe(true);
    expect(present).toHaveBeenCalledWith(captured.layer, 'Test', undefined);
    expect(send).toHaveBeenCalledExactlyOnceWith(null, true);
    expect(captured.layer.notOpened).toHaveBeenCalled();
    expect(captured).not.toHaveProperty('jumpBack');
    expect(stack.handoff).toMatchObject({ level: 'local', target: PAGE.ARTICLE_LIST, board: 'Test', stalled: false });
    expect(stack.stack.pages).toEqual([HOME, { ...LIST, layer: true }, expect.objectContaining(LOCAL)]);
    // A further Back leaves the page kept, as any page Back revealed.
    expect(stack.nextReveal().layer).toBe(home);
  });

  test('the stand-in goes once PTT presents the page', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const { core, stack, captured, finish } = keptShown();
      captured.layer.alignReal = vi.fn();
      Object.assign(core.buf, { pageState: 2 });
      core.listSession = { state: 'active', _boardName: 'Test' };
      stack.pagePresented(PAGE.ARTICLE_LIST);
      vi.advanceTimersByTime(1000);
      expect(stack.handoff).toBeNull();
      expect(finish).toHaveBeenCalledOnce();
      expect(captured.layer.alignReal).toHaveBeenCalledOnce();
      expect(stack.stack.pages.map(page => page.kind)).toEqual([PAGE.HOME, PAGE.ARTICLE_LIST]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('PTT\'s Back waits for what `waitFor` names, the page staying live meanwhile', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      let settled;
      const { stack, kept, send } = keptShown({ waitFor: [next => { settled = next; }] });
      expect(kept).toBe(true);
      vi.advanceTimersByTime(1000);
      expect(send).not.toHaveBeenCalled();
      expect(stack.handoff.takesActions()).toBe(true);
      settled();
      vi.advanceTimersByTime(1);
      expect(send).toHaveBeenCalledExactlyOnceWith(null, true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a way back not sent keeps nothing', () => {
    const { stack, finish, kept } = keptShown({ send: vi.fn(() => false) });
    expect(kept).toBe(false);
    expect(stack.handoff).toBeNull();
    expect(finish).toHaveBeenCalled();
  });
});

// A jump by code opened an article from an article list (#478): the list left
// opened nothing, so its selected row stays as it was. Only the article
// itself shows read, when it is of the list's own board.
describe('the article list a jump by code left', () => {
  const ORIGIN = { kind: 'board', board: 'Test', aid: null };
  function landed(board) {
    const { core } = fakeCore();
    const stack = new NavigationStack(core);
    const layer = { notOpened: vi.fn(), noteRead: vi.fn(), follow: vi.fn() };
    const captured = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer, jump: true };
    stack.pending = captured;
    stack.update = vi.fn();
    stack._articlePage = () => ({ kind: PAGE.ARTICLE, board, id: 'a1' });
    stack.jumpLanded(captured, ORIGIN);
    // The article presented over the list.
    stack.stack = { pages: [{ kind: PAGE.ARTICLE_LIST, board: 'Test' }, { kind: PAGE.ARTICLE, board, id: 'a1' }] };
    stack.captured = [captured];
    stack.article = { id: 'a1', author: 'someone', title: 'topic', time: null };
    return { stack, layer };
  }

  test('its selected row was not opened', () => {
    expect(landed('Other').layer.notOpened).toHaveBeenCalledTimes(1);
  });

  test('an article of another board changes none of its rows', () => {
    const { stack, layer } = landed('Other');
    stack._follow();
    expect(layer.noteRead).not.toHaveBeenCalled();
    expect(layer.follow).not.toHaveBeenCalled();
  });

  test('an article of its own board shows read, once; the selection is not followed', () => {
    const { stack, layer } = landed('Test');
    stack._follow();
    stack._follow();
    expect(layer.noteRead).toHaveBeenCalledTimes(1);
    expect(layer.noteRead).toHaveBeenCalledWith(stack.article);
    expect(layer.follow).not.toHaveBeenCalled();
  });
});

// A page the app holds itself (#546, 投票結果): PTT rests on the list it was asked
// from, or shows its pager while the page is still being read.
describe('a page the app holds itself in the stack', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { querySelector: () => null, createTreeWalker: () => ({ nextNode: () => null }) });
    vi.stubGlobal('NodeFilter', {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const layerOf = () => ({ show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), alignReal: vi.fn(), fitViewport: () => true, el: new EventTarget() });
  const POLLS = { kind: PAGE.LOCAL, doc: 'polls', board: 'Test', rest: PAGE.ARTICLE_LIST };
  const LIST_ADDRESS = { kind: 'articleList', board: 'Test', anchor: null, list: 'full' };
  const TO_PAGE = { kind: 'board', board: 'Test', aid: null };

  // `list` with the page's own controller, whose page shows and holds as told.
  function pollStack({ results = false } = {}) {
    const { core, ends } = fakeCore();
    Object.assign(core.view, { flashListHint: () => {}, setListLoading: () => {} });
    core.mobile = true;
    core.listSession = { state: 'active', _boardName: 'Test', _renderMode: 'buffer' };
    const page = { layer: layerOf(), shown: null, over: 'list', holding: false };
    core.pollResults = {
      get over() { return page.over; },
      get holding() { return page.holding; },
      localPage: () => page.shown,
      captureLayer: () => page.layer
    };
    const stack = new NavigationStack(core);
    stack._showsSearchResults = () => results;
    const list = { kind: PAGE.ARTICLE_LIST, board: 'Test', ...(results && { results: true }) };
    stack.stack = { pages: [withAddress(list)] };
    const listLayer = layerOf();
    const open = () => {
      stack.pending = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: listLayer, title: 'Test' };
      page.shown = POLLS;
      stack.enterLocal(POLLS);
    };
    const kinds = () => stack.stack.pages.map(p => p.kind);
    return { core, ends, stack, page, listLayer, open, kinds };
  }

  // The article `id` of `board`, opened by its code from the page.
  function openArticle({ core, stack, page }, board, id, origin = TO_PAGE) {
    const captured = stack.captureLocal();
    captured.jump = true;
    stack.jumpLanded(captured, origin, () => { page.shown = null; });
    core.buf.pageState = 3;
    core.view._articleBoard = board;
    core.easyReading = { _articleKey: id };
    stack.update();
    return captured;
  }

  test.each([['the board\'s list', false], ['search results', true]])('it stacks over %s, whose address is its own', (_name, results) => {
    const { stack, listLayer, open, kinds } = pollStack({ results });
    open();
    expect(kinds()).toEqual([PAGE.ARTICLE_LIST, PAGE.LOCAL]);
    expect(!!stack.stack.pages[0].results).toBe(results);
    expect(stack.stack.pages[1]).toMatchObject({ ...POLLS, address: LIST_ADDRESS });
    expect(stack.currentAddress()).toEqual(LIST_ADDRESS);
    expect(stack.revealable()).toBe(listLayer);
  });

  test('PTT\'s pager behind it is no article reached, and the page stays on top', () => {
    const { core, stack, page, open, kinds } = pollStack();
    open();
    page.holding = true;
    core.buf.pageState = 3;
    core.view._articleBoard = 'Test';
    core.easyReading = { _articleKey: 'the pager' };
    stack.update();
    expect(kinds()).toEqual([PAGE.ARTICLE_LIST, PAGE.LOCAL]);
  });

  test.each(['Test', 'Other'])('an article of %s opened by its code stacks over it, and Back reveals the page', board => {
    const at = pollStack();
    at.open();
    openArticle(at, board, 'a1');
    expect(at.kinds()).toEqual([PAGE.ARTICLE_LIST, PAGE.LOCAL, PAGE.ARTICLE]);
    expect(at.stack.stack.pages[1]).toMatchObject({ ...POLLS, layer: true, jumpBack: TO_PAGE, address: LIST_ADDRESS });
    expect(at.stack.revealable()).toBe(at.page.layer);
  });

  test('Back from that article ends once PTT shows the list the page rests on, with the page on top', () => {
    const at = pollStack();
    at.open();
    openArticle(at, 'Test', 'a1');
    at.page.layer.restPresented = vi.fn();
    const send = vi.fn(() => true);
    at.stack.begin({ level: PAGE.ARTICLE, send, finish: () => {}, cancel: () => {} });
    expect(send).toHaveBeenCalledExactlyOnceWith(TO_PAGE, true);
    at.core.buf.pageState = 2;
    at.stack.pagePresented(PAGE.ARTICLE_LIST);
    // The page holds that list from the turn it is presented.
    expect(at.page.layer.restPresented).toHaveBeenCalledExactlyOnceWith(at.core);
    vi.advanceTimersByTime(1000);
    expect(at.ends).toEqual(['presented']);
    expect(at.page.layer.alignReal).toHaveBeenCalledOnce();
    expect(at.kinds()).toEqual([PAGE.ARTICLE_LIST, PAGE.LOCAL]);
  });

  test('two such pages in one stack are two pages', () => {
    const at = pollStack();
    at.open();
    const first = at.page.layer;
    openArticle(at, 'Other', 'a1', TO_PAGE);
    // From that article to its board's list and its own results.
    const { core, stack, page } = at;
    stack.stack = { pages: [...stack.stack.pages, withAddress({ kind: PAGE.ARTICLE_LIST, board: 'Other' })] };
    stack.captured[2] = { kind: PAGE.ARTICLE, board: 'Other', id: 'Other\na1', layer: layerOf() };
    core.buf.pageState = 2;
    stack.pending = { kind: PAGE.ARTICLE_LIST, board: 'Other', layer: layerOf(), title: 'Other' };
    page.layer = layerOf();
    page.shown = { ...POLLS, board: 'Other' };
    stack.enterLocal(page.shown);
    expect(at.kinds()).toEqual([PAGE.ARTICLE_LIST, PAGE.LOCAL, PAGE.ARTICLE, PAGE.ARTICLE_LIST, PAGE.LOCAL]);
    expect(stack.captured[1].layer).toBe(first);
    expect(first.destroy).not.toHaveBeenCalled();
  });

  test('a connection that closes on it keeps the page and the list below', () => {
    const at = pollStack();
    at.open();
    const { stack, page, listLayer } = at;
    stack._captureShownList = () => null;
    const present = vi.fn();
    const kept = stack.keepCurrent({ present, follow: vi.fn(), reveal: vi.fn(), finish: vi.fn() });
    expect(kept).toBe(true);
    expect(present).toHaveBeenCalledWith(page.layer, 'Test', undefined);
    expect(stack.handoff).toMatchObject({ target: PAGE.LOCAL, expects: PAGE.ARTICLE_LIST, offline: true, address: LIST_ADDRESS });
    expect(stack.nextReveal().layer).toBe(listLayer);
    expect(listLayer.destroy).not.toHaveBeenCalled();
  });

  test('the mail list opened from it keeps it as the page below', () => {
    const { stack, page, open } = pollStack();
    open();
    stack._stacksBoards = () => true;
    const captured = stack.captureMailbox();
    expect(captured).toMatchObject({ kind: PAGE.LOCAL, doc: 'polls', board: 'Test', layer: page.layer, jump: true, toMailbox: true });
    expect(stack.pending).toBe(captured);
  });
});

// How an article was opened, and the pages kept below it when PTT's own key
// shows another in its place (#587).
describe('an article replaced in place, and how it was opened', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { querySelector: () => null, createTreeWalker: () => ({ nextNode: () => null }) });
    vi.stubGlobal('NodeFilter', {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const layerOf = () => ({ show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), alignReal: vi.fn(), fitViewport: () => true, el: new EventTarget() });
  const TO_A = { kind: 'aid', board: 'Test', aid: '1gIeu-3A' };

  // Article A open over its board's list, both on the stack.
  function reading() {
    const { core, ends } = fakeCore();
    Object.assign(core.view, { flashListHint: vi.fn(), setListLoading: () => {} });
    core.mobile = true;
    core.threadJump = { active: false };
    core.nextArticle = { presentArticle: vi.fn() };
    core.aidNavigation = { active: false, startBring: vi.fn(() => true), findLocalPostAid: () => null };
    const codes = {};
    core.pageRoute = { addressOf: () => (codes[core.easyReading?._articleKey] ? { kind: 'article', board: core.view._articleBoard, aid: codes[core.easyReading._articleKey] } : null) };
    const stack = new NavigationStack(core);
    core.navigationStack = stack;
    stack.stack = { pages: [withAddress({ kind: PAGE.ARTICLE_LIST, board: 'Test' })] };
    const list = layerOf();
    stack.pending = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: list, title: 'Test' };
    const show = (id, board = 'Test') => {
      core.buf.pageState = 3;
      core.view._articleBoard = board;
      core.easyReading = { _articleKey: id };
    };
    show('A');
    stack.enterArticle();
    const layers = { list };
    // The code of `id` tapped in the article shown.
    const openCode = (id, board = 'Test') => {
      const layer = layerOf();
      layers[core.easyReading._articleKey] = layer;
      stack.pending = { kind: PAGE.ARTICLE, board: core.view._articleBoard, id: openArticleKey(core), layer, jump: true, title: 'A', post: TO_A };
      const captured = stack.pending;
      show(id, board);
      stack.jumpLanded(captured, TO_A);
      stack.articleOpened({ byCode: true });
    };
    // PTT's own key, answered with article `id`.
    const move = id => {
      stack.leavingInPlace();
      stack.update();
      show(id);
      stack.update();
    };
    const ids = () => stack.stack.pages.map(page => page.id?.split('\n')[1] || page.kind);
    return { core, ends, stack, layers, codes, show, openCode, move, ids };
  }

  test.each(['Test', 'Other'])('a move from an article of %s opened by its code keeps the article it was tapped in, and the list', board => {
    const t = reading();
    t.openCode('B', board);
    t.move('C');
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A', 'C']);
    expect(t.stack.revealable()).toBe(t.layers.A);
    expect(t.layers.list.destroy).not.toHaveBeenCalled();
  });

  test('a code in the article moved to stacks that article too, and a move goes on from there', () => {
    const t = reading();
    t.openCode('B');
    t.move('C');
    t.openCode('D');
    t.move('E');
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A', 'C', 'E']);
  });

  test('only the next article shown is in place: one PTT shows by itself later starts a new stack', () => {
    const t = reading();
    t.openCode('B');
    t.move('C');
    t.show('X');
    t.stack.update();
    expect(t.ids()).toEqual(['X']);
  });

  test.each([[1, 'menu'], [2, 'list']])('a key PTT answered with page state %i (a %s) leaves nothing for a later article', pageState => {
    const t = reading();
    t.openCode('B');
    t.stack.leavingInPlace();
    t.core.buf.pageState = pageState;
    t.stack.update();
    t.show('X');
    t.stack.update();
    expect(t.ids()).toEqual(['X']);
  });

  test('a run of the app drops the key as well', () => {
    const t = reading();
    t.openCode('B');
    t.stack.leavingInPlace();
    t.core.aidNavigation.active = true;
    t.stack.update();
    t.core.aidNavigation.active = false;
    t.show('X');
    t.stack.update();
    expect(t.ids()).toEqual(['X']);
  });

  test('the articles and lists a same-thread move passes are no pages, and the key still holds at its end', () => {
    const t = reading();
    t.openCode('B');
    t.stack.leavingInPlace();
    t.core.threadJump.active = true;
    t.show('reply');
    t.stack.update();
    t.core.buf.pageState = 2;
    t.stack.update();
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A', 'B']);
    t.show('C');
    t.core.threadJump.active = false;
    t.stack.update();
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A', 'C']);
  });

  test('the code of the article left is kept until the key goes out', () => {
    const t = reading();
    t.openCode('B');
    t.codes.B = '1gIeu-3B';
    t.stack.leavingInPlace();
    expect(t.stack.stack.pages[2].aid).toBe('1gIeu-3B');
  });

  test('an article opened from a list was not opened by its code; one from a code was, and each it moves to', () => {
    const t = reading();
    expect(t.stack.openedByCode()).toBe(false);
    t.openCode('B');
    expect(t.stack.openedByCode()).toBe(true);
    t.move('C');
    expect(t.stack.openedByCode()).toBe(true);
    expect(t.core.nextArticle.presentArticle).toHaveBeenCalled();
  });

  test('a move from an article opened from a list keeps that', () => {
    const t = reading();
    t.move('C');
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'C']);
    expect(t.stack.openedByCode()).toBe(false);
  });

  test('another article PTT shows is asked about only once the stack is on it', () => {
    const t = reading();
    t.openCode('B');
    t.show('C');
    expect(t.stack.openedByCode()).toBe(false);
  });

  test('an article opened from a row in place of it was not', () => {
    const t = reading();
    t.move('C');
    t.stack.articleOpened({ byCode: true });
    t.show('D');
    t.stack.articleOpened({ byCode: false });
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'D']);
    expect(t.stack.openedByCode()).toBe(false);
  });

  test('a stack lost and begun again on the same article still knows; opening it from its row ends that', () => {
    const t = reading();
    t.openCode('B');
    t.stack.clear();
    t.stack.update();
    expect(t.ids()).toEqual(['B']);
    expect(t.stack.openedByCode()).toBe(true);
    t.stack.pending = { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: layerOf(), title: 'Test' };
    t.stack.enterArticle();
    expect(t.stack.openedByCode()).toBe(false);
    t.stack.clear();
    t.stack.update();
    expect(t.stack.openedByCode()).toBe(false);
  });

  test('the article below keeps its own, also when the one over it is the same article', () => {
    const t = reading();
    t.openCode('B');
    t.move('A');
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A', 'A']);
    expect(t.stack.openedByCode()).toBe(true);
    t.stack.begin({ level: PAGE.ARTICLE, send: () => true, finish: () => {}, cancel: () => {} });
    t.stack.pagePresented(PAGE.ARTICLE);
    t.layers.A.reaches = () => true;
    vi.advanceTimersByTime(1000);
    expect(t.ends).toEqual(['presented']);
    expect(t.stack.openedByCode()).toBe(false);
    t.stack.clear();
    t.stack.update();
    expect(t.stack.openedByCode()).toBe(false);
  });

  // PTT went on from the article shown, and the reader stayed on it.
  const keepsApart = (t, { post = null, ...options } = {}) => {
    const layer = layerOf();
    const left = t.stack.articleShown();
    if (post) t.stack.notePost(left, post);
    const present = vi.fn();
    const kept = t.stack.keepApart({ ...left, layer }, {
      present, notice: refreshes => 'nothing later ' + refreshes, failed: false, follow: vi.fn(), reveal: vi.fn(), finish: vi.fn(), ...options
    });
    return { kept, layer, left, present };
  };
  const hints = t => t.core.view.flashListHint.mock.calls;
  const TO_B = { board: 'Test', aid: '1gIeu-3B' };

  test('the article shown is described with what its reveal needs, and its code once known', () => {
    const t = reading();
    t.openCode('B');
    expect(t.stack.articleShown()).toMatchObject({ kind: PAGE.ARTICLE, board: 'Test', id: 'Test\nB', layer: null, title: 'Test' });
    expect(t.stack.articleShown().post).toBeUndefined();
    t.codes.B = TO_B.aid;
    expect(t.stack.articleShown().post).toEqual(TO_B);
    t.core.mobile = false;
    expect(t.stack.articleShown()).toBe(null);
  });

  test('an article kept apart from PTT stays shown over the pages below, with a message that is no error', () => {
    const t = reading();
    t.core.debugRecorder = { log: vi.fn() };
    t.openCode('B');
    const { kept, layer, present } = keepsApart(t, { post: TO_B });
    expect(kept).toBe(true);
    expect(present).toHaveBeenCalledWith(layer, 'Test', undefined);
    expect(t.stack.shownLayer()).toBe(layer);
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A', 'B', PAGE.ARTICLE_LIST]);
    expect(hints(t)).toEqual([['nothing later true', STACK_NOTICE_MS]]);
    expect(t.core.debugRecorder.log.mock.calls.filter(([tag]) => tag === 'bug')).toEqual([]);
    // Nothing is sent until the reader asks for something.
    expect(t.core.aidNavigation.startBring).not.toHaveBeenCalled();
    expect(t.stack.retryStalled()).toBe(true);
    expect(t.core.aidNavigation.startBring.mock.calls[0][0]).toMatchObject({ kind: 'article', ...TO_B });
  });

  test('Back from an article kept apart shows the article its code was tapped in, and PTT is brought there', () => {
    const t = reading();
    t.openCode('B');
    keepsApart(t, { post: TO_B });
    t.stack.backDuringHandoff();
    expect(t.stack.shownLayer()).toBe(t.layers.A);
    expect(t.core.aidNavigation.startBring.mock.calls.map(([address]) => address.aid)).toEqual([TO_A.aid]);
    t.stack.backDuringHandoff();
    expect(t.stack.shownLayer()).toBe(t.layers.list);
  });

  test('an article kept apart whose code is not known says it has to be opened again', () => {
    const t = reading();
    t.openCode('B');
    keepsApart(t);
    expect(hints(t)).toEqual([['nothing later false', STACK_NOTICE_MS]]);
    expect(t.stack.retryStalled()).toBe(false);
    expect(hints(t)[1]).toEqual([i18n('stack_pttNotFollowingReopen'), STACK_NOTICE_MS, HINT_ERROR]);
    expect(t.stack.shownLayer()).toBeTruthy();
    t.stack.backDuringHandoff();
    expect(t.stack.shownLayer()).toBe(t.layers.A);
  });

  test('an article kept apart because a step failed logs the reason as a bug', () => {
    const t = reading();
    t.core.debugRecorder = { log: vi.fn() };
    t.openCode('B');
    keepsApart(t, { post: TO_B, failed: undefined, reason: 'thread-jump: timeout' });
    expect(t.core.debugRecorder.log).toHaveBeenCalledWith('bug', expect.objectContaining({ source: 'stackHandoff', reason: 'lost' }));
    expect(t.core.debugRecorder.log.mock.calls.find(([tag]) => tag === 'bug')[1]).toMatchObject({ cause: 'thread-jump: timeout' });
    expect(hints(t)[0][2]).toBe(HINT_ERROR);
  });

  // The connection closes while the reader is on an article whose code is not
  // known yet, whichever way it was opened.
  const ways = { 'from its list': () => {}, 'by its code': t => t.openCode('B') };
  test.each(Object.entries(ways))('a connection that closes on an article opened %s, its code not known, keeps it and the pages below', (name, open) => {
    const t = reading();
    open(t);
    const below = t.ids().slice(0, -1);
    const layer = layerOf();
    t.stack.captureArticle = () => ({ ...t.stack.articleShown(), layer });
    const present = vi.fn();
    expect(t.stack.keepCurrent({ present, follow: vi.fn(), reveal: vi.fn(), finish: vi.fn() })).toBe(true);
    expect(t.stack.keptOffline()).toBe(true);
    expect(t.stack.shownLayer()).toBe(layer);
    expect(hints(t)).toEqual([]);
    t.stack.reconnected();
    const reopen = [i18n('stack_pttNotFollowingReopen'), STACK_NOTICE_MS, HINT_ERROR];
    expect(hints(t)).toEqual([reopen]);
    // A refresh says so again, and sends nothing.
    expect(t.stack.retryStalled()).toBe(false);
    expect(hints(t)).toEqual([reopen, reopen]);
    expect(t.core.aidNavigation.startBring).not.toHaveBeenCalled();
    for (const id of below.reverse()) {
      t.stack.backDuringHandoff();
      expect(t.stack.shownLayer()).toBe(t.layers[id === PAGE.ARTICLE_LIST ? 'list' : id]);
    }
  });

  test.each([['a mail', MAIL_LIST_KEY], ['a digest item', gemListKeyOfRow('【精華文章】  ◆ [文摘]            看板《Test》')]])('a connection that closes on %s, which has no code to come, is left to reconnect resume', (name, board) => {
    const t = reading();
    t.stack.stack.pages[0] = { ...t.stack.stack.pages[0], board };
    const layer = layerOf();
    t.stack.captureArticle = () => ({ ...t.stack.articleShown(), layer });
    expect(t.stack.keepCurrent({ present: vi.fn(), follow: vi.fn(), reveal: vi.fn(), finish: vi.fn() })).toBe(false);
    expect(layer.destroy).toHaveBeenCalled();
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A']);
  });

  test('a connection that closes during a move keeps the article it started from, whatever PTT shows', () => {
    const t = reading();
    t.openCode('B');
    const layer = layerOf();
    const left = { ...t.stack.articleShown(), layer };
    t.stack.leavingInPlace();
    t.core.threadJump.active = true;
    t.core.buf.pageState = 2;
    expect(t.stack.keepCurrent({ left, present: vi.fn(), follow: vi.fn(), reveal: vi.fn(), finish: vi.fn() })).toBe(true);
    expect(t.stack.shownLayer()).toBe(layer);
    expect(t.ids()).toEqual([PAGE.ARTICLE_LIST, 'A', 'B', 'B']);
  });

  test('a connection that closes during a Back to an article whose code is not known keeps that article', () => {
    const t = reading();
    t.openCode('B');
    t.stack.stack.pages[1] = { ...t.stack.stack.pages[1], address: null };
    t.stack.begin({ level: PAGE.ARTICLE, send: () => true, follow: vi.fn(), reveal: vi.fn(), finish: vi.fn(), cancel: vi.fn() });
    expect(t.stack.awaitConnection()).toBe(true);
    expect(t.stack.shownLayer()).toBe(t.layers.A);
  });

  // The home dashboard asks whether a page of the stack, other than the main
  // view, is shown while PTT is not on it, and is told to look again when that
  // ends (HomeDashboard._judge).
  describe('a kept page over PTT\'s main menu', () => {
    // An article opened over the dashboard, its code unknown, kept over a
    // reconnect; PTT rests on its main menu.
    const keptOverHome = () => {
      const t = reading();
      const recheck = vi.fn(() => asked.push(t.stack.keepsPageOverMain));
      const asked = [];
      const home = layerOf();
      t.core.homeDashboard = { recheck };
      t.stack.stack = { pages: [{ kind: PAGE.HOME, board: 'Test', layer: true, address: { kind: 'home' } }, t.stack.stack.pages[1]] };
      t.stack.captured = [{ kind: PAGE.HOME, layer: home, title: 'home' }];
      const layer = layerOf();
      t.stack.captureArticle = () => ({ ...t.stack.articleShown(), layer });
      t.stack.keepCurrent({ present: vi.fn(), follow: vi.fn(), reveal: vi.fn(), finish: vi.fn() });
      t.stack.reconnected();
      t.core.buf.pageState = 1;
      return { ...t, home, layer, recheck, asked };
    };

    test('no page is kept while PTT is on the page shown', () => {
      const t = reading();
      expect(t.stack.keepsPageOverMain).toBe(false);
      t.openCode('B');
      expect(t.stack.keepsPageOverMain).toBe(false);
    });

    test('a Back to a page below that PTT is brought to', () => {
      const t = reading();
      t.core.homeDashboard = { recheck: vi.fn() };
      t.openCode('B');
      keepsApart(t);
      expect(t.stack.keepsPageOverMain).toBe(true);
      t.stack.backDuringHandoff();
      // On its way, and there.
      t.show('A');
      t.stack.handoff.resume();
      expect(t.stack.keepsPageOverMain).toBe(false);
    });

    test('a Back with the dashboard right below', () => {
      const t = keptOverHome();
      expect(t.stack.keepsPageOverMain).toBe(true);
      expect(t.recheck).not.toHaveBeenCalled();
      t.stack.backDuringHandoff();
      expect(t.stack.shownLayer()).toBe(t.home);
      expect(t.asked).toEqual([false]);
    });

    test('a Back with nothing below', () => {
      const t = keptOverHome();
      t.stack.stack.pages.shift();
      t.stack.captured.shift();
      t.stack.backDuringHandoff();
      expect(t.stack.shownLayer()).toBe(null);
      expect(t.asked).toEqual([false]);
    });

    test('something else opened from the page', () => {
      const t = keptOverHome();
      t.stack.handoff.final = true;
      t.stack.handoff.end('unexpected');
      expect(t.asked).toEqual([false]);
    });

    test('a second disconnect keeps the page, and the dashboard away after the next login too', () => {
      const t = keptOverHome();
      expect(t.stack.awaitConnection()).toBe(true);
      expect(t.stack.keepsPageOverMain).toBe(true);
      t.stack.reconnected();
      expect(t.stack.keepsPageOverMain).toBe(true);
      expect(t.recheck).not.toHaveBeenCalled();
    });

    test('a logout', () => {
      const t = keptOverHome();
      t.core.conn.isConnected = false;
      t.stack.disconnected();
      expect(t.stack.keepsPageOverMain).toBe(false);
      // Nothing to look at until the next login settles.
      expect(t.recheck).not.toHaveBeenCalled();
    });
  });
});
