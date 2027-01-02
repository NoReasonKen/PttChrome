// Far same-thread jumps from an article (#65): the pure decisions of
// src/js/thread_jump.js.
import { ThreadJump, threadJumpKey, threadAnswer, findResultRow, resultsTopNum } from '../../src/js/thread_jump';
import { StackArticleLayer } from '../../src/js/stack_article_layer';
import { STACK_NOTICE_MS } from '../../src/js/stack_layer';
import { i18n, setupI18n } from '../../src/js/i18n';

beforeAll(() => setupI18n());

const ROWS = 24;
const blank = () => Array.from({ length: ROWS }, () => '');
const source = { author: 'doom109', title: 'Re: [活俠] 日本V或主播直播', time: 'Thu Oct  8 19:29:08 2026' };

function articleFrame({ author = 'doom109', title = source.title, time = source.time } = {}) {
  const rowTexts = blank();
  rowTexts[0] = ` 作者  ${author} (DOOM)                                        看板  C_Chat `;
  rowTexts[1] = ` 標題  ${title}`;
  rowTexts[2] = ` 時間  ${time}`;
  rowTexts[ROWS - 1] = '  瀏覽 第 1/2 頁 ( 40%)  目前顯示: 第 01~23 行                (y)回應(X%)推文(h)說明(←)離開 ';
  return { rowTexts, rows: ROWS, kind: 'article', curX: 79, curY: ROWS - 1 };
}

const row = (num, { author = 'doom109', title = 'R: [活俠] 日本V或主播直播', date = '10/08', mark = ' ', push = '  ' } = {}) =>
  `${String(num).padStart(7)} ${mark}${push}${date.padStart(5)} ${author.padEnd(13)}${title}`;

function listFrame(rows, cursorAt) {
  const rowTexts = blank();
  rowTexts[0] = '【板主:daniel0527】                    系列《C_Chat》';
  rows.forEach((text, i) => {
    rowTexts[3 + i] = i === cursorAt ? '>' + text.slice(1) : text;
  });
  rowTexts[ROWS - 1] = ' 系列文章  選擇看板  ';
  return { rowTexts, rows: ROWS, kind: 'clean-list', curX: 0, curY: 3 + cursorAt };
}

test('the pager keys of a same-thread jump, aliases included', () => {
  expect(threadJumpKey('[')).toBe('[');
  expect(threadJumpKey('-')).toBe('[');
  expect(threadJumpKey(']')).toBe(']');
  expect(threadJumpKey('+')).toBe(']');
  expect(threadJumpKey('=')).toBe('=');
  expect(threadJumpKey('a')).toBeNull();
});

test('the redrawn answer tells a landed jump from the same article shown again', () => {
  expect(threadAnswer(articleFrame(), source)).toBe('same');
  expect(threadAnswer(articleFrame({ time: 'Fri Oct  9 01:02:03 2026' }), source)).toBe('landed');
  expect(threadAnswer(articleFrame({ author: 'someone', title: '[活俠] 日本V或主播直播' }), source)).toBe('landed');
});

test('a first-in-thread jump that landed on a reply or forward has not reached the original', () => {
  const other = { author: 'someone', time: 'Fri Oct  9 01:02:03 2026' };
  expect(threadAnswer(articleFrame({ ...other, title: 'Re: [活俠] 日本V或主播直播' }), source, '=')).toBe('reply');
  expect(threadAnswer(articleFrame({ ...other, title: 'Fw: [活俠] 日本V或主播直播' }), source, '=')).toBe('reply');
  expect(threadAnswer(articleFrame({ ...other, title: '[活俠] 日本V或主播直播' }), source, '=')).toBe('landed');
  expect(threadAnswer(articleFrame({ ...other, title: 'Re: [活俠] 日本V或主播直播' }), source, '[')).toBe('landed');
});

test('the article list is the answer of a next-in-thread jump that found nothing', () => {
  expect(threadAnswer(listFrame([row(1)], 0), source)).toBe('list');
});

test('a frame that is neither an article page nor a list is no answer yet', () => {
  const partial = { rowTexts: blank(), rows: ROWS, kind: 'other', curX: 0, curY: 0 };
  expect(threadAnswer(partial, source)).toBeNull();
});

test('a later article page without the header is no proof of the same article', () => {
  const later = articleFrame();
  later.rowTexts[0] = '推 someone: 內文';
  later.rowTexts[1] = '';
  later.rowTexts[2] = '';
  expect(threadAnswer(later, source)).toBe('landed');
});

test('the source row is found among the results by date, author and title', () => {
  const key = { author: 'doom109', title: 'r: [活俠] 日本v或主播直播', date: '10/08' };
  const frame = listFrame([
    row(1, { title: '□ [活俠] 日本V或主播直播', author: 'first', date: ' 9/30' }),
    row(2, { date: '10/08' }),
    row(3, { author: 'later', date: '10/09' })
  ], 2);
  expect(findResultRow(frame, key)).toBe(2);
  expect(findResultRow(frame, { ...key, date: '10/07' })).toBeNull();
});

test('two rows with the same identity on one page are not a match', () => {
  const key = { author: 'doom109', title: 'r: [活俠] 日本v或主播直播', date: '10/08' };
  expect(findResultRow(listFrame([row(4), row(5)], 1), key)).toBeNull();
});

test('the first result number on the page decides whether there is a page above', () => {
  expect(resultsTopNum(listFrame([row(41), row(42), row(43)], 2))).toBe(41);
  expect(resultsTopNum(listFrame([], 0))).toBeNull();
});

// What a move that leads nowhere leaves the reader on (#587). The jump's steps
// run on a queue that answers each with the next of `screens`, by its key;
// 'fail' is a step PTT did not answer.
describe('a move with nothing later', () => {
  const post = { board: 'C_Chat', aid: '1gIeu-3B' };
  const infoBox = (aid = post.aid, board = post.board) => {
    const rowTexts = blank();
    rowTexts[18] = `│ 文章代碼(AID): #${aid} (${board}) [ptt.cc] Re: [活俠] 日本V或主播直播 │`;
    rowTexts[ROWS - 1] = '                            請按任意鍵繼續                          ';
    return { rowTexts, rows: ROWS, kind: 'other', curX: 79, curY: ROWS - 1 };
  };
  const list = () => {
    const frame = listFrame([row(7, { author: 'first', title: '□ [活俠] 日本V或主播直播' }), row(8)], 1);
    frame.rowTexts[0] = '【板主:daniel0527】                    看板《C_Chat》';
    frame.rowTexts[ROWS - 1] = ' 文章列表  選擇看板  ';
    return frame;
  };
  // The results `S` narrows the list to.
  const results = () => listFrame([row(1)], 0);

  function jumpFrom({ byCode = true, known = null, screens, keeps = true, connected = true } = {}) {
    const sent = [];
    const calls = [];
    const layer = { el: Object.assign(new EventTarget(), { style: { zIndex: '2' } }), show: vi.fn(), destroy: vi.fn() };
    vi.spyOn(StackArticleLayer, 'capture').mockReturnValue(layer);
    const core = {
      mobile: true, conn: { isConnected: connected }, buf: { pageState: 3 },
      view: { _articleAuthor: source.author, _articleTitle: source.title, _articleTime: source.time, _articleBoard: 'C_Chat', adoptListRowContext: vi.fn() },
      holdBusy: vi.fn(), _refreshScreenContext: vi.fn(),
      easyReading: { _enterFunctionMode: vi.fn(), settleFunctionMode: vi.fn(() => calls.push('settle')), ensureEnabledOnArticle: vi.fn() },
      listSession: { beginExternalNavigation: vi.fn(), endExternalNavigation: vi.fn(() => calls.push('release')) },
      aidNavigation: { leftForList: vi.fn() },
      articleHold: { hold: vi.fn() },
      articleGestures: { keepApart: vi.fn((left, notice, options) => { calls.push('keep'); return keeps; }) },
      navigationStack: {
        openedByCode: () => byCode,
        articleShown: () => ({ kind: 'article', board: 'C_Chat', id: 'C_Chat\nB', layer: null, ...(known && { post: known }) }),
        notePost: (page, info) => { page.post = { board: info.board, aid: info.aid }; }
      }
    };
    const pending = [];
    core.commandQueue = { enqueue: step => { sent.push(step.keys); pending.push(step); } };
    const jump = core.threadJump = new ThreadJump(core);
    const run = () => {
      while (pending.length) {
        const step = pending.shift();
        const facts = screens[step.keys];
        if (!facts) return step;
        const answer = facts !== 'fail' && step.expect(null, facts);
        if (answer) step.onDone(answer, facts); else step.onFail('timeout');
      }
      return null;
    };
    return { core, jump, layer, sent, calls, run, keepApart: core.articleGestures.keepApart };
  }
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  // Without easy reading no page slides away over the list.
  const easyReadingOff = () => vi.stubGlobal('window', {
    localStorage: { getItem: () => JSON.stringify({ values: { enableEasyReading: false } }), setItem() {} }
  });

  // PTT found nothing within its range, and the whole thread has nothing later.
  const MOVE = '1\r]\x1b[D';
  const nothing = () => ({ ']': list(), S: results(), [MOVE]: list() });

  test('an article opened by its code stays, as the layer its cover is, with the message', () => {
    const t = jumpFrom({ known: post, screens: nothing() });
    expect(t.jump.start(']')).toBe(true);
    expect(t.layer.el.style.zIndex).toBe('150');
    t.run();
    expect(t.sent).toEqual([']', 'S', MOVE]);
    const [page, notice, options] = t.keepApart.mock.calls[0];
    expect(page).toMatchObject({ id: 'C_Chat\nB', layer: t.layer, post });
    expect(notice(true)).toBe(i18n('threadJump_noLater'));
    expect(options).toEqual({ failed: false });
    expect(t.layer.destroy).not.toHaveBeenCalled();
    expect(t.layer.el.style.zIndex).toBe('2');
    expect(t.jump.active).toBe(false);
    // The parked list is let go only once the article covers it.
    expect(t.calls).toEqual(['keep', 'settle', 'release']);
  });

  test('the cover takes its own input once it is a layer', () => {
    const t = jumpFrom({ known: post, screens: nothing() });
    const taps = vi.fn();
    t.jump.start(']');
    const tap = () => { const event = new Event('click', { bubbles: true }); event.stopPropagation = taps; t.layer.el.dispatchEvent(event); };
    tap();
    expect(taps).toHaveBeenCalledTimes(1);
    t.run();
    tap();
    expect(taps).toHaveBeenCalledTimes(1);
  });

  test('its code, not known yet, is asked with PTT\'s own box on its row', () => {
    const t = jumpFrom({ screens: { ...nothing(), Q: infoBox(), ' ': list() } });
    t.jump.start(']');
    t.run();
    expect(t.sent).toEqual([']', 'S', MOVE, 'Q', ' ']);
    expect(t.keepApart.mock.calls[0][0].post).toEqual(post);
  });

  test('nothing is asked on a row that is not the article\'s', () => {
    const t = jumpFrom({ screens: { ...nothing(), Q: infoBox(), ' ': list() } });
    t.core.view._articleTitle = 'Re: [活俠] 另一個主題';
    t.jump.start(']');
    t.run();
    expect(t.sent).toEqual([']', 'S', MOVE]);
    expect(t.keepApart.mock.calls[0][0].post).toBeUndefined();
  });

  test.each([
    ['without a code when PTT does not answer', { Q: 'fail' }, [']', 'S', MOVE, 'Q'], undefined],
    ['without a code when the box names another board', { Q: infoBox(post.aid, 'Other'), ' ': list() }, [']', 'S', MOVE, 'Q', ' '], undefined],
    ['with the code when the box does not close', { Q: infoBox(), ' ': 'fail' }, [']', 'S', MOVE, 'Q', ' '], post]
  ])('the article stays %s', (name, answers, sent, known) => {
    const t = jumpFrom({ screens: { ...nothing(), ...answers } });
    t.jump.start(']');
    t.run();
    expect(t.sent).toEqual(sent);
    expect(t.keepApart).toHaveBeenCalledTimes(1);
    expect(t.keepApart.mock.calls[0][0].post).toEqual(known);
    expect(t.core.articleHold.hold).not.toHaveBeenCalled();
  });

  // On the desktop an article is no layer: PTT opens it again behind its cover.
  describe('on the desktop', () => {
    const desktop = options => {
      const t = jumpFrom(options);
      const { core } = t;
      const bookmark = { feature: 'thread-none' };
      core.mobile = false;
      core.navigationStack.articleShown = () => null;
      core.view.flashListHint = vi.fn();
      core.readingRecord = { begin: vi.fn(() => bookmark), end: vi.fn(), releaseExternal: vi.fn() };
      return { ...t, bookmark, record: core.readingRecord };
    };
    test('an article opened by its code is opened again at the line it was left at, with the message', () => {
      const t = desktop({ screens: { ...nothing(), '\r': articleFrame() } });
      t.jump.start(']');
      t.run();
      expect(t.sent).toEqual([']', 'S', MOVE, '\r']);
      expect(t.record.begin).toHaveBeenCalledWith('thread-none', { view: t.core.view, buf: t.core.buf });
      expect(t.record.end.mock.calls).toEqual([[t.bookmark, 'done', { only: 'article' }]]);
      expect(t.core.view.adoptListRowContext).toHaveBeenCalledWith(expect.objectContaining({ board: 'C_Chat', author: 'doom109' }));
      expect(t.core.view.flashListHint).toHaveBeenCalledWith(i18n('threadJump_noLater'), STACK_NOTICE_MS);
      expect(t.core.aidNavigation.leftForList).not.toHaveBeenCalled();
      expect(t.core.articleGestures.keepApart).not.toHaveBeenCalled();
      expect(t.jump.active).toBe(false);
    });

    test('a move that lands restores nothing and says nothing', () => {
      const t = desktop({ screens: { ']': articleFrame({ author: 'someone' }) } });
      t.jump.start(']');
      t.run();
      expect(t.record.end).not.toHaveBeenCalled();
      expect(t.core.view.flashListHint).not.toHaveBeenCalled();
    });

    test('a row that is another article\'s is not opened: the list shows', () => {
      easyReadingOff();
      // Opened from search results, PTT's answer stands.
      const t = desktop({ screens: { ']': { ...list(), curY: 3 }, '\r': articleFrame() } });
      t.jump.start(']');
      t.jump.inResults = true;
      t.run();
      expect(t.sent).toEqual([']']);
      expect(t.core.aidNavigation.leftForList).toHaveBeenCalled();
    });

    test('an article opened from a list goes back to it', () => {
      easyReadingOff();
      const t = desktop({ byCode: false, screens: nothing() });
      t.jump.start(']');
      t.run();
      expect(t.sent).toEqual([']', 'S', MOVE]);
      expect(t.record.begin).not.toHaveBeenCalled();
      expect(t.core.aidNavigation.leftForList).toHaveBeenCalled();
    });
  });

  test('an article opened from a list goes back to it, as PTT does', () => {
    easyReadingOff();
    const t = jumpFrom({ byCode: false, screens: { ...nothing(), Q: infoBox() } });
    t.jump.start(']');
    t.run();
    expect(t.sent).toEqual([']', 'S', MOVE]);
    expect(t.keepApart).not.toHaveBeenCalled();
    expect(t.core.aidNavigation.leftForList).toHaveBeenCalled();
    expect(t.calls).toContain('settle');
    expect(t.jump.active).toBe(false);
  });

  test('an article that cannot be kept goes to the list', () => {
    easyReadingOff();
    const t = jumpFrom({ known: post, keeps: false, screens: nothing() });
    t.jump.start(']');
    t.run();
    expect(t.keepApart).toHaveBeenCalledTimes(1);
    expect(t.jump.active).toBe(false);
    expect(t.calls).toEqual(['keep', 'settle', 'release']);
    expect(t.layer.destroy).toHaveBeenCalled();
  });

  test('a far move whose step fails keeps an article opened by its code over the pages below, with the failure', () => {
    const t = jumpFrom({ known: post, screens: { ']': list(), S: 'fail' } });
    t.jump.start(']');
    t.run();
    const [page, notice, options] = t.keepApart.mock.calls[0];
    expect(page.layer).toBe(t.layer);
    expect(notice(true)).toBe(i18n('threadJump_failed'));
    expect(notice(false)).toBe(i18n('stack_pttNotFollowingReopen'));
    expect(options).toEqual({ reason: 'thread-jump-search: timeout' });
    expect(t.core.articleHold.hold).not.toHaveBeenCalled();
  });

  test.each([['opened from a list', { byCode: false }], ['whose connection closed', { connected: true, drop: true }]])('a far move that fails on an article %s is held as before', (name, { drop, ...options }) => {
    const t = jumpFrom({ known: post, screens: { ']': list() }, ...options });
    t.jump.start(']');
    const waiting = t.run();
    t.core.conn.isConnected = !drop;
    waiting.onFlushed();
    expect(t.keepApart).not.toHaveBeenCalled();
    expect(t.core.articleHold.hold).toHaveBeenCalledWith(expect.objectContaining({ source: 'threadJump', cover: t.layer, parked: true }));
  });

  test('the article under way can be taken over as a layer, which ends the move', () => {
    const t = jumpFrom({ screens: { ']': list() } });
    expect(t.jump.pageShown()).toBe(null);
    t.jump.start(']');
    t.run();
    expect(t.jump.pageShown()).toMatchObject({ id: 'C_Chat\nB', layer: t.layer });
    t.jump.yieldCover();
    expect(t.jump.active).toBe(false);
    expect(t.layer.destroy).not.toHaveBeenCalled();
    expect(t.jump.pageShown()).toBe(null);
  });
});
