// The handoff of a Back with no live page below (#32, #53): it waits for
// whatever page PTT shows next, and the page being left is not that answer.
// Also the post-time order a list layer's selection follows (#74).
import { NavigationStack, postedBefore } from '../../src/js/navigation_stack';
import { PAGE, NO_ROUTE_BACK } from '../../src/js/page_stack';
import { openArticleKey } from '../../src/js/stack_handoff';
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

  test('none without the row opened or a parent with an address', () => {
    const below = { kind: PAGE.ARTICLE_LIST, board: ROOT_KEY, gem: root };
    expect(stack()._gemOf({ kind: PAGE.ARTICLE, board: 'Other' }, { board: ROOT_KEY, gemPick: null }, below)).toBeNull();
    expect(stack()._gemOf({ kind: PAGE.ARTICLE, board: 'Other' },
      { board: ROOT_KEY, gemPick: { num: 1, title: 'x', dir: false } }, { kind: PAGE.ARTICLE_LIST, board: ROOT_KEY })).toBeNull();
  });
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
