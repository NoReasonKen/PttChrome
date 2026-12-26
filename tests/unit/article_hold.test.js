// A failed article operation holds the article (#193): the reader stays on it
// at the reading position with a message, the failure is a bug event, keys
// wait, and pull-to-refresh retries from what PTT shows.
// real-input: tests/e2e/offline/mobile_thread_jump.offline.spec.js
import { ArticleHold, LANDING_MS } from '../../src/js/article_hold';
import { HiddenArticleRoute, coverWithArticle } from '../../src/js/hidden_article_route';
import { HeaderlessReopen } from '../../src/js/headerless_reopen';
import { ScreenRefresh } from '../../src/js/screen_refresh';
import { serializedOpHint } from '../../src/js/serialized_op_gate';
import { EMPTY_TOOLBAR_CONTEXT, mobileToolbarContext, toolbarSlots } from '../../src/js/mobile_toolbar';
import { BUG_TAG } from '../../src/js/bug_event';
import { HINT_ERROR } from '../../src/js/status_hint';
import { i18n, setupI18n } from '../../src/js/i18n';
import { zh_TW } from '../../src/js/zh_TW_messages';
import { en_US } from '../../src/js/en_US_messages';

vi.mock('../../src/js/hidden_article_route', async (importOriginal) => ({
  ...(await importOriginal()),
  coverWithArticle: vi.fn(() => ({ destroy: vi.fn() })),
}));

const ROWS = 24;
const READ_ROW = '  瀏覽 第 2/4 頁 ( 45%)  目前顯示: 第 23~45 行  (y)回應(X%)推文(h)說明(←)離開 ';
const LIST = { 0: ' 【板主:none】看板《Test》', 23: ' 文章選讀  (y)回應(X)推文(^X)轉錄 ' };

function makeCore() {
  const screen = { rows: {}, pageState: 3 };
  const hints = [];
  const logs = [];
  const core = {
    mobile: true,
    conn: { isConnected: true },
    buf: {
      rows: ROWS, cols: 80, cur_x: 79, cur_y: 23,
      get pageState() { return screen.pageState; },
      getRowText: row => screen.rows[row] || '',
      addEventListener: vi.fn(),
      startedEasyReading: true,
      easyReadingFunctionMode: false,
    },
    view: {
      flashListHint: (text, ms, level) => hints.push({ text, level }), _articleBoard: 'Test',
      useEasyReadingMode: true, navigationEnded: vi.fn()
    },
    debugRecorder: { log: (tag, info) => logs.push({ tag, info }) },
    commandQueue: { idle: true, enqueue: vi.fn(), flush: vi.fn() },
    aidNavigation: { active: false, refresh: vi.fn(() => true) },
    easyReading: { _enterFunctionMode: vi.fn(), settleFunctionMode: vi.fn() },
    listSession: { beginExternalNavigation: vi.fn(), endExternalNavigation: vi.fn() },
    boardListSession: { beginExternalNavigation: vi.fn(), endExternalNavigation: vi.fn() },
    holdBusy: vi.fn(),
    _refreshScreenContext: vi.fn(),
    _screenContext: { appBar: { kind: 'article', title: 'Source' } },
  };
  core.articleHold = new ArticleHold(core);
  core.screenRefresh = new ScreenRefresh(core);
  const show = (rows, pageState) => Object.assign(screen, { rows, pageState });
  return { core, hints, logs, show };
}

const fakeCover = () => ({ destroy: vi.fn() });

beforeAll(() => setupI18n());

describe('ArticleHold', () => {
  test('a failure keeps the article shown, logs a bug, names the cause and asks for a pull', () => {
    const { core, hints, logs } = makeCore();
    const cover = fakeCover();
    core.articleHold.hold({ source: 'threadJump', reason: 'timeout', message: 'threadJump_failed', cover });
    expect(core.articleHold.held).toBe(true);
    expect(cover.destroy).not.toHaveBeenCalled();
    expect(logs).toEqual([{ tag: BUG_TAG, info: expect.objectContaining({ source: 'threadJump', reason: 'timeout' }) }]);
    expect(i18n('threadJump_failed')).toEqual(expect.any(String));
    expect(hints).toEqual([{ text: i18n('threadJump_failed'), level: HINT_ERROR }]);
    // Nothing PTT shows meanwhile takes the page over.
    expect(core.easyReading._enterFunctionMode).toHaveBeenCalled();
    expect(core.listSession.beginExternalNavigation).toHaveBeenCalled();
    expect(core.boardListSession.beginExternalNavigation).toHaveBeenCalled();
  });

  // A stop by design (an empty mailbox over an article with no route back,
  // #325) holds the article the same way, with no bug event.
  test('a hold by design logs no bug', () => {
    const { core, hints, logs } = makeCore();
    core.articleHold.hold({ source: 'mailJump', reason: 'emptyMailboxNoRoute', message: 'mailJump_emptyNotReturned', cover: fakeCover(), bug: false });
    expect(core.articleHold.held).toBe(true);
    expect(logs).toEqual([]);
    expect(hints).toEqual([{ text: i18n('mailJump_emptyNotReturned'), level: HINT_ERROR }]);
  });

  test('keys wait with the message while the toolbar offers refresh under the article App Bar', () => {
    const { core } = makeCore();
    core.articleHold.hold({ source: 'articleResize', reason: 'fail', message: 'articleResize_failed', cover: fakeCover() });
    expect(serializedOpHint(core)).toBe(i18n('articleHold_keys'));
    const context = mobileToolbarContext(core);
    expect(context.refresh).toBe(true);
    expect(context.locked).toBe(true);
    expect(context.appBar).toEqual({ kind: 'article', title: 'Source' });
  });

  test('pull-to-refresh retries even though keys wait', () => {
    const { core } = makeCore();
    core.articleHold.hold({ source: 'threadJump', reason: 'timeout', message: 'threadJump_failed', cover: fakeCover() });
    expect(core.screenRefresh.target()).toEqual({ kind: 'article-retry' });
    const retry = vi.spyOn(core.articleHold, 'retry');
    expect(core.screenRefresh.refresh('pull')).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test('a retry over an article reopens it through the article refresh, which restores the position', () => {
    const { core, show } = makeCore();
    const cover = fakeCover();
    core.articleHold.hold({ source: 'articleResize', reason: 'fail', message: 'articleResize_failed', cover });
    show({ 23: READ_ROW }, 3);
    expect(core.articleHold.retry()).toBe(true);
    expect(core.articleHold.held).toBe(false);
    expect(cover.destroy).toHaveBeenCalledTimes(1);
    expect(core.aidNavigation.refresh).toHaveBeenCalledTimes(1);
    expect(serializedOpHint(core)).toBeNull();
  });

  test('a retry over a list presents that list in easy reading', () => {
    const { core, show } = makeCore();
    core.articleHold.hold({ source: 'headerlessReopen', reason: 'timeout', message: 'headerlessReopen_failed', cover: fakeCover() });
    show(LIST, 2);
    expect(core.articleHold.retry()).toBe(true);
    expect(core.articleHold.held).toBe(false);
    expect(core.easyReading.settleFunctionMode).toHaveBeenCalled();
    expect(core.listSession.endExternalNavigation).toHaveBeenCalledWith(undefined, true, false);
    expect(core.aidNavigation.refresh).not.toHaveBeenCalled();
  });

  // A resize holds an article whose list session never took part: once easy
  // reading leaves the article for the list PTT shows, the session presents it.
  test('a retry over a list no session took part in engages the list session on it', () => {
    const { core, show } = makeCore();
    core.articleHold.hold({ source: 'articleResize', reason: 'fail', message: 'articleResize_failed', cover: fakeCover() });
    core.listSession.state = 'idle';
    const order = [];
    core.easyReading.settleFunctionMode.mockImplementation(() => order.push('settle'));
    core.listSession.beginExternalNavigation.mockImplementation(() => order.push('engage'));
    core.listSession.endExternalNavigation.mockImplementation((notice, landed) => order.push(landed ? 'present' : 'wait'));
    show(LIST, 2);
    expect(core.articleHold.retry()).toBe(true);
    expect(order).toEqual(['settle', 'engage', 'present']);
  });

  // An article without a header names no board: the refresh cannot reopen it,
  // but easy reading presents it as shown, which reads its identity again.
  test('a retry over an article the refresh cannot name presents it as PTT shows it', () => {
    const { core, show } = makeCore();
    core.articleHold.hold({ source: 'headerlessReopen', reason: 'timeout', message: 'headerlessReopen_failed', cover: fakeCover() });
    core.view._articleBoard = null;
    show({ 0: 'Body of article 610 by dan.', 23: READ_ROW }, 3);
    expect(core.articleHold.retry()).toBe(true);
    expect(core.articleHold.held).toBe(false);
    expect(core.aidNavigation.refresh).not.toHaveBeenCalled();
    expect(core.easyReading.settleFunctionMode).toHaveBeenCalled();
    // A repaint settles the screen, which the identity is read on.
    expect(core.commandQueue.enqueue).toHaveBeenCalledWith(expect.objectContaining({ keys: '\f', kind: 'article-retry' }));
  });

  test('a repaint PTT never answers holds the article again', () => {
    const { core, show, hints } = makeCore();
    core.articleHold.hold({ source: 'headerlessReopen', reason: 'timeout', message: 'headerlessReopen_failed', cover: fakeCover() });
    core.view._articleBoard = null;
    show({ 0: 'Body of article 610 by dan.', 23: READ_ROW }, 3);
    core.articleHold.retry();
    core.commandQueue.enqueue.mock.calls[0][0].onFail('timeout');
    expect(core.articleHold.held).toBe(true);
    expect(hints.at(-1)).toEqual({ text: i18n('articleHold_retryTimeout'), level: HINT_ERROR });
  });

  // A gem item (#325) is read in gem.c's pager, which is no READING pager:
  // its footer never offers 回應. A hold over one recognises that pager as
  // the item still shown, presents it as PTT shows it, and keeps it read
  // over its directory (list_session.noteGemRoute), as before the hold.
  // An open from the list layer right below the article stopped (#361): the
  // article is held over that layer, whatever PTT shows meanwhile.
  describe('a hold over the list layer the article was opened from', () => {
    const FULL = { 0: ' 【板主:none】看板《Test》', 23: ' 文章列表  (y)回應(X)推文(^X)轉錄 ' };
    const BOX = { ...FULL, 22: '系統忙碌中，請稍後再試', 23: '                    請按任意鍵繼續' };
    const onLayer = (selectMode = false) => {
      const t = makeCore();
      const layer = { listPage: { session: { boardName: 'Test', selectMode } } };
      t.core.navigationStack = { articleListLayer: () => layer };
      t.core.articleHold.hold({ source: 'aidNavigation', reason: 'unexpected', text: 'held', cover: fakeCover() });
      return { ...t, layer };
    };

    test('the layer is below it on any screen; the list only while PTT shows that list', () => {
      const { core, show, layer } = onLayer();
      show(FULL, 2);
      expect(core.articleHold.layerBelow()).toEqual({ layer, board: 'Test', list: 'full' });
      expect(core.articleHold.listBelow()).toEqual({ layer, board: 'Test', list: 'full' });
      show(BOX, 2);
      expect(core.articleHold.layerBelow()).toEqual({ layer, board: 'Test', list: 'full' });
      expect(core.articleHold.listBelow()).toBeNull();
    });

    // PTT left the results (a jump by article code from an article opened
    // from them goes through the board's full list): its full list is where
    // PTT's Back from them lands, and the list session runs their search
    // again there for the revealed layer, as for any Back (list_session
    // repeat-layer-search). Back sends nothing and never stalls.
    test('search results below: PTT showing the board\'s full list counts, nothing sent', () => {
      const { core, show, layer } = onLayer(true);
      show(FULL, 2);
      expect(core.articleHold.layerBelow()).toEqual({ layer, board: 'Test', list: 'results' });
      expect(core.articleHold.listBelow()).toEqual({ layer, board: 'Test', list: 'results' });
      show({ ...FULL, 0: ' 【板主:none】看板《Other》' }, 2);
      expect(core.articleHold.listBelow()).toBeNull();
    });

    // A Back revealed the layer: its handoff hides it from the hold
    // (NavigationStack.articleListLayer), and the list read at the Back is
    // what PTT is compared with once the open left settles (#454).
    test('the list read before a Back revealed it still tells whether PTT shows it, or a box over it', () => {
      const { core, show, layer } = onLayer();
      const below = core.articleHold.layerBelow();
      core.navigationStack.articleListLayer = () => null;
      show(FULL, 2);
      expect(core.articleHold.listBelow()).toBeNull();
      expect(core.articleHold.listBelow(below)).toEqual({ layer, board: 'Test', list: 'full' });
      show(BOX, 2);
      expect(core.articleHold.listBelow(below)).toBeNull();
      expect(core.articleHold.boxBelow(below)).toEqual({ layer, board: 'Test', list: 'full' });
    });

    test('the full list below is not search results PTT shows', () => {
      const { core, show } = onLayer(false);
      show({ 0: ' 【板主:none】系列《Test》', 23: ' 系列文章  (y)回應(X)推文(^X)轉錄 ' }, 2);
      expect(core.articleHold.listBelow()).toBeNull();
    });

    // A screen the open did not expect, which no refresh can read either.
    const ODD = { 0: '  ???', 23: '' };

    test('a pull runs the held open\'s own retry from any screen', () => {
      const { core, show } = onLayer();
      show(ODD, 0);
      const reopen = vi.fn(() => true);
      core.articleHold.retryWith(reopen);
      expect(core.articleHold.retry()).toBe(true);
      expect(reopen).toHaveBeenCalledTimes(1);
      expect(core.commandQueue.enqueue).not.toHaveBeenCalled();
      expect(core.articleHold.held).toBe(true);
    });

    test('a retry that cannot start falls back to reading the screen, which keeps the hold', () => {
      const { core, show, hints } = onLayer(true);
      show(ODD, 0);
      const reopen = vi.fn(() => false);
      core.articleHold.retryWith(reopen);
      expect(core.articleHold.retry()).toBe(false);
      expect(reopen).toHaveBeenCalledTimes(1);
      expect(core.articleHold.held).toBe(true);
      expect(hints.at(-1)).toEqual({ text: i18n('articleHold_unknownScreen'), level: HINT_ERROR });
    });

    test('PTT\'s box over the list is closed with its one key before the retry', () => {
      const { core, show, layer } = onLayer();
      show(BOX, 2);
      expect(core.articleHold.boxBelow()).toEqual({ layer, board: 'Test', list: 'full' });
      const reopen = vi.fn(() => true);
      core.articleHold.retryWith(reopen);
      expect(core.articleHold.retry()).toBe(true);
      expect(reopen).not.toHaveBeenCalled();
      const [cmd] = core.commandQueue.enqueue.mock.calls[0];
      expect(cmd).toMatchObject({ keys: ' ', fullRepaint: true });
      expect(cmd.expect()).toBe(false);
      show(FULL, 2);
      expect(cmd.expect()).toBe(true);
      cmd.onDone();
      expect(reopen).toHaveBeenCalledTimes(1);
    });

    test('a box that does not close keeps the hold with a notice', () => {
      const { core, show, hints } = onLayer();
      show(BOX, 2);
      const reopen = vi.fn(() => true);
      core.articleHold.retryWith(reopen);
      core.articleHold.retry();
      core.commandQueue.enqueue.mock.calls[0][0].onFail('timeout');
      expect(reopen).not.toHaveBeenCalled();
      expect(core.articleHold.held).toBe(true);
      expect(hints.at(-1)).toEqual({ text: i18n('articleHold_retryTimeout'), level: HINT_ERROR });
    });

    // A Back during the next article's open whose Enter PTT answered all the
    // same (next_article.js#abandon): ← returns to the list it was opened from.
    test('an article opened after the reader left goes back to the list below with ←', () => {
      const { core, show } = onLayer();
      const ARTICLE = { 23: '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 1~22 行  (y)回應(X%)推文(h)說明(←)離開 ' };
      show(ARTICLE, 3);
      const onList = vi.fn();
      core.articleHold.backToList(core.articleHold.layerBelow(), onList, vi.fn());
      const [cmd] = core.commandQueue.enqueue.mock.calls[0];
      expect(cmd).toMatchObject({ keys: '\x1b[D', fullRepaint: true });
      expect(cmd.expect()).toBe(false);
      show(BOX, 2);
      expect(cmd.expect()).toBe(false);
      show(FULL, 2);
      expect(cmd.expect()).toBe(true);
      cmd.onDone();
      expect(onList).toHaveBeenCalledTimes(1);
    });

    test('no box below on another board\'s list or the list itself', () => {
      const { core, show } = onLayer();
      show({ ...BOX, 0: ' 【板主:none】看板《Other》' }, 2);
      expect(core.articleHold.boxBelow()).toBeNull();
      show(FULL, 2);
      expect(core.articleHold.boxBelow()).toBeNull();
    });

    test('Back leaves it for the layer, no key sent', () => {
      const { core } = onLayer();
      expect(core.articleHold.leaveToList()).toBe(true);
      expect(core.articleHold.held).toBe(false);
      expect(core.articleHold.layerBelow()).toBeNull();
      expect(core.commandQueue.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('a hold over a gem item', () => {
    const GEM_KEY = '【精華文章】Test ◆ [文摘]';
    const GEM_ROW = '  瀏覽 第 1/4 頁 ( 25%)  目前顯示: 第 01~23 行  (f)下篇文章 (←)離開(h)說明 ';
    const ITEM = { 0: 'W作者: carol (carol) 看板: Test', 23: GEM_ROW };
    const overGem = () => {
      const made = makeCore();
      const { core } = made;
      core.view._articleBoard = null;
      core.listSession.gemItemKey = vi.fn(() => GEM_KEY);
      // Parked, the list session no longer holds the directory.
      core.listSession.beginExternalNavigation = vi.fn(() => { core.listSession.gemItemKey = () => null; });
      core.listSession.noteGemRoute = vi.fn();
      return made;
    };

    test('a pull presents the item as PTT shows it, still read over its directory', () => {
      const { core, show, logs } = overGem();
      core.articleHold.hold({ source: 'articleResize', reason: 'fail', message: 'articleResize_failed', cover: fakeCover() });
      show(ITEM, 3);
      core.commandQueue.enqueue = vi.fn(() => expect(core.listSession.noteGemRoute).toHaveBeenCalledWith(GEM_KEY));
      expect(core.articleHold.retry()).toBe(true);
      expect(core.articleHold.held).toBe(false);
      expect(core.aidNavigation.refresh).not.toHaveBeenCalled();
      expect(core.commandQueue.enqueue).toHaveBeenCalledWith(expect.objectContaining({ keys: '\f', kind: 'article-retry' }));
      expect(logs.filter((l) => l.info.reason === 'unknownScreen')).toEqual([]);
    });

    test('an operation over the item that fails after parking the list holds it the same way', () => {
      const { core, show } = overGem();
      expect(core.articleHold.run('articleMovie')).toBe(true);
      core.listSession.beginExternalNavigation();
      core.articleHold.fail('articleMovie', { reason: 'timeout', message: 'articleHold_unpresented', parked: true });
      show(ITEM, 3);
      expect(core.articleHold.retry()).toBe(true);
      expect(core.listSession.noteGemRoute).toHaveBeenCalledWith(GEM_KEY);
    });

    // PTT moved on to a board's article (a jump from the item): that one is
    // no gem item.
    test('a READING pager shown instead is presented as a board article', () => {
      const { core, show } = overGem();
      core.articleHold.hold({ source: 'aidNavigation', reason: 'miss', text: 'failed', cover: fakeCover() });
      show({ 0: 'Body of article 610 by dan.', 23: READ_ROW }, 3);
      expect(core.articleHold.retry()).toBe(true);
      expect(core.listSession.noteGemRoute).not.toHaveBeenCalled();
    });

    test('over a board article, the same pager is a screen it cannot recognise', () => {
      const { core, show, hints } = makeCore();
      core.view._articleBoard = null;
      core.articleHold.hold({ source: 'articleResize', reason: 'fail', message: 'articleResize_failed', cover: fakeCover() });
      show(ITEM, 3);
      expect(core.articleHold.retry()).toBe(false);
      expect(core.articleHold.held).toBe(true);
      expect(hints.at(-1)).toEqual({ text: i18n('articleHold_unknownScreen'), level: HINT_ERROR });
    });
  });

  // A held failure over the mailbox or a mail (compose, #230): the hold's pull
  // goes through article-retry before the mail refusal, so it is released and
  // PTT's screen is presented, with no key sent.
  describe.each([
    ['a mail open in the pager', { 0: '作者 someone', 23: READ_ROW.replace('(y)回應', '(y)回信') }, 3],
    ['PTT\'s mailbox list', { 0: '【郵件選單】                                         [容量]', 23: ' (h)說明 ' }, 2]
  ])('a hold over %s', (_name, rows, pageState) => {
    test('is offered the pull and the toolbar refresh, and a pull releases it without a key', () => {
      const { core, show } = makeCore();
      core.articleHold.hold({ source: 'composeSession', reason: 'client', message: 'composePage_held', cover: fakeCover() });
      show(rows, pageState);
      expect(core.screenRefresh.target()).toEqual({ kind: 'article-retry' });
      expect(core.screenRefresh.topShown()).toBe(true);
      expect(mobileToolbarContext(core).refresh).toBe(true);
      expect(core.screenRefresh.refresh('pull')).toBe(true);
      expect(core.articleHold.held).toBe(false);
      expect(core.easyReading.settleFunctionMode).toHaveBeenCalled();
      expect(core.listSession.endExternalNavigation).toHaveBeenCalledWith(undefined, true, false);
      expect(core.commandQueue.enqueue).not.toHaveBeenCalled();
      expect(core.aidNavigation.refresh).not.toHaveBeenCalled();
    });
  });

  test('a retry over a screen it cannot recognise keeps the hold and sends nothing', () => {
    const { core, show, hints, logs } = makeCore();
    const cover = fakeCover();
    core.articleHold.hold({ source: 'threadJump', reason: 'timeout', message: 'threadJump_failed', cover });
    show({ 10: 'something else' }, 0);
    expect(core.articleHold.retry()).toBe(false);
    expect(core.articleHold.held).toBe(true);
    expect(cover.destroy).not.toHaveBeenCalled();
    expect(core.commandQueue.enqueue).not.toHaveBeenCalled();
    expect(core.aidNavigation.refresh).not.toHaveBeenCalled();
    expect(hints.at(-1)).toEqual({ text: i18n('articleHold_unknownScreen'), level: HINT_ERROR });
    expect(logs.at(-1).info).toEqual(expect.objectContaining({ source: 'articleHold', reason: 'unknownScreen' }));
  });

  test('a retry over an unreadable screen runs the pending recovery instead of giving up', () => {
    const { core, show, hints } = makeCore();
    const cover = fakeCover();
    core.aidNavigation.retryRecovery = vi.fn(() => true);
    core.articleHold.hold({ source: 'aidNavigation', reason: 'miss', text: 'failed', cover });
    show({ 10: 'something else' }, 0);
    expect(core.articleHold.retry()).toBe(true);
    expect(core.aidNavigation.retryRecovery).toHaveBeenCalledTimes(1);
    // The hold stays until the recovery lands; recovered() lifts it.
    expect(core.articleHold.held).toBe(true);
    expect(hints.at(-1)?.text).not.toBe(i18n('articleHold_unknownScreen'));
    core.articleHold.recovered();
    expect(core.articleHold.held).toBe(false);
    expect(cover.destroy).toHaveBeenCalledTimes(1);
  });

  test('disconnection drops the hold', () => {
    const { core } = makeCore();
    const cover = fakeCover();
    core.articleHold.hold({ source: 'threadJump', reason: 'timeout', message: 'threadJump_failed', cover });
    core.articleHold.reset();
    expect(core.articleHold.held).toBe(false);
    expect(cover.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('Hidden article route failure', () => {
  test('hands its cover to the hold instead of leaving the reader on PTT', () => {
    const { core, hints } = makeCore();
    const route = new HiddenArticleRoute(core, { name: 'threadJump', kind: 'thread-jump', failed: 'threadJump_failed' });
    const cover = fakeCover();
    route.cover = cover;
    route.active = true;
    route.held = true;
    route.appBar = { kind: 'article', title: 'Source' };
    route._fail('thread-jump-search: timeout');
    expect(route.active).toBe(false);
    expect(cover.destroy).not.toHaveBeenCalled();
    expect(core.articleHold.held).toBe(true);
    expect(core.articleHold.cover).toBe(cover);
    // Already parked by the route: not parked a second time.
    expect(core.listSession.beginExternalNavigation).not.toHaveBeenCalled();
    expect(core.listSession.endExternalNavigation).not.toHaveBeenCalled();
    expect(hints).toEqual([{ text: i18n('threadJump_failed'), level: HINT_ERROR }]);
  });
});

describe('Headerless reopen failure', () => {
  // Pull-to-refresh presents the article again: its settle reads it again.
  test('lets the article be tried again once it is presented', () => {
    const { core } = makeCore();
    const route = new HeaderlessReopen(core);
    route.state = { board: 'Test', tried: 'Body of article 610 by dan.' };
    route.cover = fakeCover();
    route.active = true;
    route.held = true;
    route._fail('headerless-reopen-info: miss');
    expect(core.articleHold.held).toBe(true);
    expect(route.state).toEqual({ board: 'Test', tried: null });
  });
});

// PttChrome's own operations over an article (a long comment, a jump by
// article code, logging out) keep the article on screen while they drive PTT
// through native screens (#209).
describe('Operation over the article', () => {
  afterEach(() => vi.useRealTimers());

  test('holds the grid frames under the article App Bar while it runs', () => {
    const { core } = makeCore();
    expect(core.articleHold.run('longPush')).toBe(true);
    expect(core.articleHold.holding).toBe(true);
    expect(core.articleHold.held).toBe(false);
    core.buf.easyReadingFunctionMode = true;
    const context = mobileToolbarContext(core);
    expect(context.appBar).toEqual({ kind: 'article', title: 'Source' });
    expect(context.locked).toBe(true);
    expect(context.refresh).toBe(false);
  });

  // CONCEPTS "The toolbar has six fixed slots": greyed, not hidden.
  test('the toolbar keeps the article\'s entries in their slots, greyed', () => {
    const { core } = makeCore();
    core._screenContext = { ...EMPTY_TOOLBAR_CONTEXT, ...core._screenContext, push: true, reply: true, refresh: true, end: true };
    const slots = toolbarSlots(core._screenContext);
    core.articleHold.run('longPush');
    const context = mobileToolbarContext(core);
    expect(toolbarSlots(context)).toEqual(slots);
    expect(context.held).toBe(true);
    core.articleHold.done('longPush');
    expect(mobileToolbarContext(core).held).toBeFalsy();
  });

  test('holds nothing unless easy reading presents an article', () => {
    for (const change of [
      core => { core.view.useEasyReadingMode = false; },
      core => { core.buf.startedEasyReading = false; },
      core => { core.buf.easyReadingFunctionMode = true; },
      (core, show) => show(LIST, 2),
    ]) {
      const { core, show } = makeCore();
      change(core, show);
      expect(core.articleHold.run('longPush')).toBe(false);
      expect(core.articleHold.holding).toBe(false);
      expect(mobileToolbarContext(core)?.locked).not.toBe(true);
    }
  });

  test('ends when easy reading presents its page again', () => {
    const { core } = makeCore();
    core.articleHold.run('longPush');
    core.buf.easyReadingFunctionMode = true;
    core.easyReading.settleFunctionMode = vi.fn(() => { core.buf.easyReadingFunctionMode = false; });
    core.articleHold.done('longPush');
    expect(core.easyReading.settleFunctionMode).toHaveBeenCalled();
    expect(core.articleHold.holding).toBe(false);
    expect(core.articleHold.held).toBe(false);
    expect(core.view.navigationEnded).toHaveBeenCalled();
    expect(core.articleHold.toolbarContext()).toBe(null);
  });

  test('keeps holding until the native mirror settles away, then lets the page draw', () => {
    vi.useFakeTimers();
    const { core } = makeCore();
    core.articleHold.run('logout');
    core.buf.easyReadingFunctionMode = true;
    core.articleHold.done('logout');
    expect(core.articleHold.holding).toBe(true);
    core.buf.easyReadingFunctionMode = false;
    expect(core.articleHold.holding).toBe(false);
    vi.advanceTimersByTime(LANDING_MS);
    expect(core.articleHold.held).toBe(false);
  });

  test('a native screen easy reading never leaves holds the article', () => {
    vi.useFakeTimers();
    const { core, hints, logs } = makeCore();
    core.articleHold.run('longPush');
    core.buf.easyReadingFunctionMode = true;
    core.articleHold.done('longPush');
    vi.advanceTimersByTime(LANDING_MS);
    expect(core.articleHold.held).toBe(true);
    expect(logs.at(-1).info).toEqual(expect.objectContaining({ source: 'longPush', reason: 'unpresented' }));
    expect(hints.at(-1)).toEqual({ text: i18n('articleHold_unpresented'), level: HINT_ERROR });
  });

  test('a failure holds the article with the operation\'s message, without parking twice', () => {
    const { core, hints, logs } = makeCore();
    core.articleHold.run('longPush');
    core.buf.easyReadingFunctionMode = true;
    expect(core.articleHold.fail('longPush', { reason: 'timeout', text: 'Failed: timeout.', parked: true })).toBe(true);
    expect(core.articleHold.running).toBe(null);
    expect(core.articleHold.held).toBe(true);
    expect(hints).toEqual([{ text: 'Failed: timeout.', level: HINT_ERROR }]);
    expect(logs).toEqual([{ tag: BUG_TAG, info: expect.objectContaining({ source: 'longPush', reason: 'timeout' }) }]);
    expect(core.easyReading._enterFunctionMode).not.toHaveBeenCalled();
    expect(core.listSession.beginExternalNavigation).not.toHaveBeenCalled();
    expect(mobileToolbarContext(core)).toEqual(expect.objectContaining({ refresh: true, locked: true }));
    expect(core.view.navigationEnded).toHaveBeenCalled();
  });

  test('a held article keeps holding the grid frames under its cover until released', () => {
    const { core } = makeCore();
    core.articleHold.run('longPush');
    core.articleHold.fail('longPush', { reason: 'timeout', message: 'longPush_held' });
    expect(core.articleHold.holding).toBe(true);
    core.view.navigationEnded.mockClear();
    core.articleHold.reset();
    expect(core.articleHold.holding).toBe(false);
    expect(core.view.navigationEnded).toHaveBeenCalled();
  });

  test('a failure after the operation handed its sessions back parks them again', () => {
    const { core } = makeCore();
    core.articleHold.run('longPush');
    core.articleHold.fail('longPush', { reason: 'timeout', message: 'longPush_held' });
    expect(core.listSession.beginExternalNavigation).toHaveBeenCalledWith({ fromIdle: true });
    expect(core.boardListSession.beginExternalNavigation).toHaveBeenCalled();
  });

  test('another operation\'s end or failure leaves it running', () => {
    const { core } = makeCore();
    core.articleHold.run('longPush');
    core.articleHold.done('logout');
    expect(core.articleHold.fail('logout', { reason: 'x', text: 'x' })).toBe(false);
    expect(core.articleHold.running).toBe('longPush');
  });

  test('disconnection lets the operation go on without the hold', () => {
    const { core } = makeCore();
    core.articleHold.run('logout');
    core.articleHold.reset();
    expect(core.articleHold.holding).toBe(false);
    expect(core.articleHold.held).toBe(false);
    expect(core.view.navigationEnded).toHaveBeenCalled();
  });
});

// An operation that opens the same article again (post_info's Q): easy reading
// reads the reopened article from its top, so the article as it was covers the
// reading area until the reading position has been restored.
describe('Operation that reopens the article', () => {
  let frames;
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb) => frames.push(cb));
  });
  afterEach(() => vi.unstubAllGlobals());
  const nextFrame = () => frames.splice(0).forEach((cb) => cb());
  const runWithCover = () => {
    const made = makeCore();
    made.core.easyReading.restorePending = vi.fn(() => true);
    expect(made.core.articleHold.run('postInfo', { cover: true })).toBe(true);
    const cover = coverWithArticle.mock.results.at(-1).value;
    return { ...made, cover };
  };

  test('keeps the article covered until the restore is applied', () => {
    const { core, cover } = runWithCover();
    core.articleHold.done('postInfo');
    expect(core.articleHold.holding).toBe(false);
    nextFrame();
    expect(cover.destroy).not.toHaveBeenCalled();
    core.easyReading.restorePending = vi.fn(() => false);
    nextFrame();
    expect(cover.destroy).toHaveBeenCalledTimes(1);
    expect(frames).toEqual([]);
  });

  test('lifts the cover past LANDING_MS even if the restore never applies', () => {
    const { core, cover } = runWithCover();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = Date.now();
      core.articleHold.done('postInfo');

      vi.setSystemTime(start + LANDING_MS - 1);
      nextFrame();
      expect(cover.destroy).not.toHaveBeenCalled();

      vi.setSystemTime(start + LANDING_MS);
      nextFrame();
      expect(cover.destroy).toHaveBeenCalledTimes(1);
      expect(frames).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a failure hands the cover to the hold', () => {
    const { core, cover } = runWithCover();
    core.articleHold.fail('postInfo', { reason: 'timeout', message: 'postInfo_failedArticle' });
    expect(core.articleHold.held).toBe(true);
    expect(core.articleHold.cover).toBe(cover);
    expect(cover.destroy).not.toHaveBeenCalled();
  });

  // A jump by code from the article (#281) fails inside the AID navigation,
  // which holds the article itself: the copy already over it is the hold's.
  test('a hold made while the run is covered keeps the run\'s cover', () => {
    const { core, cover } = runWithCover();
    core.articleHold.hold({ source: 'aidNavigation', reason: 'timeout', text: 'failed' });
    expect(core.articleHold.held).toBe(true);
    expect(core.articleHold.cover).toBe(cover);
    expect(cover.destroy).not.toHaveBeenCalled();
    core.articleHold.done('postInfo');
    expect(core.articleHold.cover).toBe(cover);
    expect(cover.destroy).not.toHaveBeenCalled();
  });

  // Another article slides in over the stack's copy of this one (#281): the
  // cover goes at once, not once a restore is applied.
  test('done with uncover lifts the cover at once', () => {
    const { core, cover } = runWithCover();
    core.articleHold.done('postInfo', { uncover: true });
    expect(cover.destroy).toHaveBeenCalledTimes(1);
    expect(frames).toEqual([]);
  });

  test('disconnection drops the cover', () => {
    const { core, cover } = runWithCover();
    core.articleHold.reset();
    expect(cover.destroy).toHaveBeenCalledTimes(1);
  });

  test('an operation without opts.cover covers nothing', () => {
    const { core } = makeCore();
    coverWithArticle.mockClear();
    core.articleHold.run('longPush');
    core.articleHold.done('longPush');
    expect(coverWithArticle).not.toHaveBeenCalled();
  });
});

describe('Failure messages', () => {
  test.each(['threadJump_failed', 'headerlessReopen_failed', 'articleResize_failed', 'articleHold_keys', 'articleHold_retryTimeout',
    'articleHold_unpresented'])(
    '%s asks for a refresh and never the native screen', key => {
      expect(zh_TW[key].message).not.toMatch(/原生/);
      expect(zh_TW[key].message).toMatch(/重新整理(以重試|一次)/);
      expect(en_US[key].message).not.toMatch(/native/i);
      expect(en_US[key].message).toMatch(/refresh (to retry|once more)/i);
    });
});
