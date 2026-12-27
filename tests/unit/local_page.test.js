// @unit-env browser
// The page of a board's poll results (#546): what it sends to PTT, what it
// shows, and when the list under it is held. PTT is poll_pager, which pages as
// pmore.c does; the parser, buffer, queue and list session are the real ones.
import { PollResults, showPollResults } from '../../src/js/poll_results';
import { rowToText } from '../../src/js/comment_parse';
import { screenPageHolding } from '../../src/js/input_page';
import { i18n, setupI18n } from '../../src/js/i18n';
import { unsupportedPasteHint, unsupportedTextHint } from '../../src/js/unsupported_hint';
import { loadBig5Tables } from './helpers/load_big5_tables';
import { listScreen, reader } from './helpers/list_reader';
import { createPollPager } from './helpers/poll_pager_browser';

const PGDN = '\x1b[6~';
const LEFT = '\x1b[D';
const SILENT = 'PTT 沒有回應，重新整理以繼續讀';
const CHANGED = '投票結果已更新，重新整理以重新讀取';
const NONE = '目前沒有任何投票的結果。';

const linesOf = (name, n) => Array.from({ length: n }, (_, i) => `${name} line ${i + 1}`);

const opened = [];

// The list with PTT behind it, one answer at a time.
function connect(options = {}) {
  const { results = false, ...text } = options;
  const r = reader({ results });
  const pager = createPollPager({ rows: 24, ...text });
  const wire = [];
  const sent = [];
  r.sent.mockImplementation(keys => { wire.push(keys); sent.push(keys); });
  const home = document.createElement('div');
  r.app.view.mainDisplay = home.appendChild(document.createElement('div'));
  document.body.append(home);
  r.app.view.syncLocalPageSurface = () => {};
  r.app.view.renderReadingPage = (root, rows, id, endLine) => {
    root.replaceChildren(...rows.map(row => {
      const el = document.createElement('p');
      el.textContent = rowToText(row).trimEnd();
      return el;
    }));
    if (endLine) root.appendChild(document.createElement('div')).textContent = endLine;
  };
  const poll = r.app.pollResults = new PollResults(r.app);
  const show = () => {
    if (pager.left) return r.shows(listScreen({ results }));
    const { texts, cursor } = pager.screen();
    r.shows(texts, cursor.y, cursor.x);
  };
  const ptt = {
    ...r, poll, pager, sent, wire, show,
    before: r.shown(),
    // PTT reads the oldest key and draws its answer.
    answer() {
      const keys = wire.shift();
      if (keys !== '\f') pager.press(keys);
      show();
    },
    // Until nothing more is sent.
    run() {
      for (let i = 0; wire.length && i < 50; ++i) ptt.answer();
      expect(wire).toEqual([]);
    },
    silence: () => vi.advanceTimersByTime(4600),
    rows: () => [...poll.element.querySelectorAll('p')].map(p => p.textContent),
    end: () => poll.element.querySelector('div')?.textContent || '',
    hints: () => r.app.view.flashListHint.mock.calls.map(([text]) => text),
    given: () => expect(r.shown()).toEqual(ptt.before),
  };
  opened.push(ptt);
  return ptt;
}

describe('The page of a board\'s poll results', () => {
  beforeAll(() => {
    loadBig5Tables();
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW']);
    setupI18n();
    vi.restoreAllMocks();
  });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    for (const ptt of opened.splice(0)) ptt.poll.reset();
    vi.clearAllTimers();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  for (const results of [false, true]) {
    test(`reads page after page over ${results ? 'search results' : 'the full list'}, and leaves the list as it was with no key`, () => {
      const lines = linesOf('poll', 60);
      const ptt = connect({ lines, results });
      expect(ptt.poll.start()).toBe(true);
      expect(ptt.sent).toEqual(['R']);
      expect(ptt.poll.pageShown).toBe(false);
      expect(screenPageHolding(ptt.app)).toBe(true);
      ptt.answer();
      expect(ptt.poll.pageShown).toBe(true);
      expect(ptt.rows()).toEqual(lines.slice(0, 23));
      expect(ptt.end()).toBe('讀取中…');
      expect(ptt.sent).toEqual(['R', PGDN]);
      ptt.answer();
      expect(ptt.rows()).toEqual(lines.slice(0, 45));
      ptt.run();
      expect(ptt.rows()).toEqual(lines);
      expect(ptt.end()).toBe('');
      expect(ptt.sent).toEqual(['R', PGDN, PGDN, LEFT]);
      vi.advanceTimersByTime(3000);
      expect(ptt.list.state).toBe('functionMode');
      expect(screenPageHolding(ptt.app)).toBe(true);
      ptt.poll.dismiss();
      expect(ptt.poll.pageShown).toBe(false);
      expect(screenPageHolding(ptt.app)).toBe(false);
      expect(ptt.sent).toHaveLength(4);
      ptt.given();
    });
  }

  test('one page is complete at once, a full page too', () => {
    for (const n of [5, 23]) {
      const ptt = connect({ lines: linesOf('poll', n) });
      ptt.poll.start();
      ptt.answer();
      expect(ptt.rows().filter(Boolean)).toEqual(linesOf('poll', n));
      expect(ptt.end()).toBe('');
      expect(ptt.sent).toEqual(['R', LEFT]);
      ptt.run();
      ptt.poll.dismiss();
      ptt.given();
    }
  });

  test('no results: PTT\'s own sentence as a hint, the list as it was, no page', () => {
    const ptt = connect({ empty: true });
    ptt.poll.start();
    ptt.answer();
    expect(ptt.poll.pageShown).toBe(false);
    expect(ptt.sent).toEqual(['R', ' ']);
    ptt.run();
    expect(ptt.hints()).toEqual([NONE]);
    expect(ptt.poll.busy).toBe(false);
    ptt.given();
  });

  test('results pmore takes for an animation are read, never played', () => {
    const ptt = connect({ lines: linesOf('poll', 30), question: true });
    ptt.poll.start();
    ptt.answer();
    expect(ptt.poll.pageShown).toBe(false);
    ptt.run();
    expect(ptt.sent).toEqual(['R', 'n', PGDN, LEFT]);
    expect(ptt.rows()).toEqual(linesOf('poll', 30));
  });

  test('a page left while it is read: the one key that leaves the pager, then the list as it was', () => {
    const ptt = connect({ lines: linesOf('poll', 60) });
    ptt.poll.start();
    ptt.answer();
    ptt.poll.dismiss();
    expect(ptt.poll.pageShown).toBe(false);
    expect(ptt.list.state).toBe('functionMode');
    ptt.run();
    expect(ptt.sent).toEqual(['R', PGDN, LEFT]);
    ptt.given();
    expect(screenPageHolding(ptt.app)).toBe(false);
  });

  test('PTT silent while it is read: the rows stay, its late answer is not read until a refresh', () => {
    const lines = linesOf('poll', 60);
    const ptt = connect({ lines });
    ptt.poll.start();
    ptt.answer();
    ptt.silence();
    expect(ptt.end()).toBe(SILENT);
    expect(ptt.rows()).toEqual(lines.slice(0, 23));
    ptt.wire.splice(1); // the queue's own redraws
    ptt.answer();
    vi.advanceTimersByTime(3000);
    expect(ptt.rows()).toEqual(lines.slice(0, 23));
    expect(ptt.end()).toBe(SILENT);
    expect(screenPageHolding(ptt.app)).toBe(true);
    expect(ptt.poll.refresh()).toBe(true);
    ptt.run();
    expect(ptt.rows()).toEqual(lines);
    expect(ptt.end()).toBe('');
    ptt.poll.dismiss();
    ptt.given();
  });

  test('PTT silent when asked: the list stays, no page, and its late answer is not shown; a refresh brings PTT back', () => {
    const ptt = connect({ lines: linesOf('poll', 60) });
    ptt.poll.start();
    ptt.silence();
    expect(ptt.poll.busy).toBe(false);
    expect(ptt.poll.pageShown).toBe(false);
    expect(ptt.list.failed()).toBe(true);
    expect(ptt.app.buf.listLineNums).toEqual(ptt.before.rows);
    expect(ptt.sent).toEqual(['R']);
    // PTT's pager comes after all: it is no article, and the list stays.
    ptt.answer();
    expect(screenPageHolding(ptt.app)).toBe(true);
    expect(ptt.app.buf.listLineNums).toEqual(ptt.before.rows);
    expect(ptt.sent).toEqual(['R']);
    expect(ptt.list.retry()).toBe(true);
    expect(ptt.sent).toEqual(['R', LEFT]);
    ptt.answer();
    expect(screenPageHolding(ptt.app)).toBe(false);
    ptt.run();
    expect(ptt.list.state).toBe('active');
  });

  test('a screen that is no pager stops the reading with no key, and a refresh goes on from what PTT shows', () => {
    const lines = linesOf('poll', 60);
    const ptt = connect({ lines });
    ptt.poll.start();
    ptt.answer();
    ptt.wire.shift();
    const strange = Array(24).fill('');
    strange[5] = '系統訊息';
    ptt.shows(strange, 23, 79);
    ptt.wire.splice(0);
    ptt.shows(strange, 23, 79);
    expect(ptt.end()).toBe(i18n('localPage_unexpected'));
    expect(ptt.rows()).toEqual(lines.slice(0, 23));
    expect(ptt.sent.filter(keys => keys !== '\f')).toEqual(['R', PGDN]);
    ptt.show();
    ptt.poll.refresh();
    ptt.run();
    expect(ptt.rows()).toEqual(lines);
  });

  describe('a refresh', () => {
    test('of results read whole asks PTT again: the page stays until PTT shows them', () => {
      const lines = linesOf('poll', 30);
      const ptt = connect({ lines });
      ptt.poll.start();
      ptt.run();
      ptt.sent.splice(0);
      ptt.pager.prepend(linesOf('new', 10));
      expect(ptt.poll.refresh()).toBe(true);
      expect(ptt.sent).toEqual(['R']);
      expect(ptt.rows()).toEqual(lines);
      ptt.answer();
      expect(ptt.rows()).toEqual([...linesOf('new', 10), ...lines].slice(0, 23));
      ptt.run();
      expect(ptt.rows()).toEqual([...linesOf('new', 10), ...lines]);
      ptt.poll.dismiss();
      ptt.given();
    });

    test('that finds the same results never takes rows off the page', () => {
      const lines = linesOf('poll', 60);
      const ptt = connect({ lines });
      ptt.poll.start();
      ptt.run();
      ptt.poll.refresh();
      while (ptt.wire.length) {
        ptt.answer();
        expect(ptt.rows()).toEqual(lines);
      }
      expect(ptt.end()).toBe('');
    });
  });

  describe('left before PTT answered', () => {
    // What the reader's Back does on a phone (article_gestures.js#leaveHeld):
    // the open is abandoned, and the list goes on once PTT is there.
    const leave = ptt => {
      const settled = vi.fn();
      const owner = ptt.poll.asking;
      expect(owner.abandon()).toBe(true);
      owner.whenAbandonSettled(({ on }) => {
        settled(on);
        if (on === 'left') owner.resumeLeft();
      });
      return settled;
    };

    test('a page the list was reading ahead comes first: it is no answer, and PTT is left from the results', () => {
      const ptt = connect({ lines: linesOf('poll', 60) });
      ptt.app.commandQueue.enqueue({ keys: '100\r', kind: 'prefetch', expect: () => true });
      ptt.poll.start();
      expect(ptt.sent).toEqual(['100\r', 'R']);
      const settled = leave(ptt);
      ptt.wire.shift();
      ptt.shows(listScreen({ first: 81 }));
      expect(settled).not.toHaveBeenCalled();
      ptt.run();
      expect(settled).toHaveBeenCalledWith('left');
      expect(ptt.sent).toEqual(['100\r', 'R', LEFT]);
      expect(ptt.poll.pageShown).toBe(false);
      ptt.given();
    });

    for (const [name, options, keys] of [
      ['the results', { lines: linesOf('poll', 60) }, ['R', LEFT]],
      ['the question whether to play them', { lines: linesOf('poll', 60), question: true }, ['R', 'n', LEFT]],
      ['a board without results', { empty: true }, ['R', ' ']],
    ]) {
      test(`${name}: only the keys that leave PTT's screen, no page and no hint`, () => {
        const ptt = connect(options);
        ptt.poll.start();
        const settled = leave(ptt);
        expect(settled).not.toHaveBeenCalled();
        ptt.run();
        expect(ptt.sent).toEqual(keys);
        expect(settled).toHaveBeenCalledWith('left');
        expect(ptt.poll.pageShown).toBe(false);
        expect(ptt.hints()).toEqual([]);
        expect(ptt.poll.busy).toBe(false);
        ptt.given();
      });
    }

    test('PTT silent: nothing is known, no key is guessed', () => {
      const ptt = connect({ lines: linesOf('poll', 60) });
      ptt.poll.start();
      const settled = leave(ptt);
      ptt.silence();
      expect(settled).toHaveBeenCalledWith('failed');
      expect(ptt.sent).toEqual(['R']);
      expect(ptt.poll.pageShown).toBe(false);
    });
  });

  describe('PTT brought back to the list', () => {
    const home = ptt => {
      const done = vi.fn();
      ptt.poll.goHome(done);
      return done;
    };

    test('on it already: no key', () => {
      const ptt = connect({ lines: linesOf('poll', 60) });
      ptt.poll.start();
      ptt.run();
      const keys = ptt.sent.length;
      expect(home(ptt)).toHaveBeenCalledWith({ ok: true });
      expect(ptt.sent).toHaveLength(keys);
    });

    test('from the pager: the one key that leaves it', () => {
      const ptt = connect({ lines: linesOf('poll', 60) });
      ptt.poll.start();
      ptt.answer();
      const done = home(ptt);
      ptt.run();
      expect(done).toHaveBeenCalledWith({ ok: true });
      expect(ptt.sent).toEqual(['R', PGDN, LEFT]);
    });

    test('from any other screen: by the list\'s address', () => {
      const ptt = connect({ lines: linesOf('poll', 60) });
      const startBring = vi.fn((_address, onEnd) => { onEnd({ ok: true }); return true; });
      ptt.app.aidNavigation = { active: false, noteSettle: () => {}, startBring };
      ptt.poll.start();
      ptt.run();
      const menu = Array(24).fill('');
      menu[0] = '【主功能表】                批踢踢實業坊';
      ptt.shows(menu, 5);
      expect(home(ptt)).toHaveBeenCalledWith({ ok: true });
      expect(startBring).toHaveBeenCalledWith(expect.objectContaining({ kind: 'articleList', board: 'Test', list: 'full' }), expect.any(Function));
    });
  });

  describe('covered by a page opened from it', () => {
    test('PTT leaves the results first, the list is not held meanwhile, and an unread end is read once PTT is back', () => {
      const lines = linesOf('poll', 60);
      const ptt = connect({ lines });
      ptt.poll.start();
      ptt.answer();
      const away = vi.fn();
      ptt.poll.giveWay(away);
      ptt.run();
      expect(away).toHaveBeenCalledWith(true);
      expect(ptt.sent).toEqual(['R', PGDN, LEFT]);
      expect(ptt.rows()).toEqual(lines.slice(0, 45));
      // PTT's screens are the article's from here on.
      expect(screenPageHolding(ptt.app)).toBe(false);
      ptt.poll.restPresented();
      expect(screenPageHolding(ptt.app)).toBe(true);
      ptt.poll.readOn();
      ptt.run();
      expect(ptt.rows()).toEqual(lines);
    });

    test('results changed meanwhile: the rows stay, and the end says so', () => {
      const lines = linesOf('poll', 60);
      const ptt = connect({ lines });
      ptt.poll.start();
      ptt.answer();
      ptt.poll.giveWay(() => {});
      ptt.run();
      const read = ptt.rows();
      ptt.pager.prepend(linesOf('new', 10));
      ptt.poll.restPresented();
      ptt.poll.readOn();
      ptt.run();
      expect(ptt.rows()).toEqual(read);
      expect(ptt.end()).toBe(CHANGED);
      ptt.poll.refresh();
      ptt.run();
      expect(ptt.rows()).toEqual([...linesOf('new', 10), ...lines]);
      expect(ptt.end()).toBe('');
    });
  });

  test('is asked for once at a time, and only from an article list', () => {
    const ptt = connect({ lines: linesOf('poll', 60) });
    expect(showPollResults(ptt.app)).toBe(true);
    // Refused with the hint of a line to PTT in use, while asked and once shown.
    expect(ptt.poll.available()).toBe(false);
    expect(showPollResults(ptt.app)).toBe(false);
    expect(ptt.hints()).toEqual([i18n('pollResults_busy')]);
    expect(ptt.sent).toEqual(['R']);
    ptt.answer();
    expect(ptt.poll.available()).toBe(false);

    const gem = connect();
    gem.list.isGemList = () => true;
    expect(showPollResults(gem.app)).toBe(false);
    expect(gem.hints()).toEqual([i18n('pollResults_unavailable')]);
    expect(gem.sent).toEqual([]);
    expect(showPollResults(null)).toBe(false);
  });

  test('typed text is refused by the page\'s name', () => {
    const ptt = connect({ lines: linesOf('poll', 5) });
    ptt.poll.start();
    ptt.answer();
    expect(ptt.poll.refuseText('abc', 'paste')).toBe(true);
    expect(ptt.poll.refuseText('a', 'text')).toBe(true);
    expect(ptt.hints()).toEqual([unsupportedPasteHint('投票結果'), unsupportedTextHint('投票結果')]);
    expect(ptt.sent).toEqual(['R', LEFT]);
  });

  test('the article\'s own state is never the page\'s', () => {
    const ptt = connect({ lines: linesOf('poll', 60) });
    const state = () => ({
      lines: ptt.buf.pageLines, reading: ptt.buf.startedEasyReading, ended: ptt.app.view._accEndRow,
      article: Object.fromEntries(Object.entries(ptt.app.view).filter(([name]) => name.startsWith('_article')))
    });
    ptt.app.view._articleBoard = 'Other';
    ptt.app.view._accEndRow = 7;
    ptt.buf.pageLines = [ptt.buf.lines[3]];
    const before = state();
    ptt.poll.start();
    ptt.run();
    expect(state()).toEqual(before);
    ptt.poll.dismiss();
    expect(state()).toEqual(before);
  });

  describe('another open waits for PTT to leave the results', () => {
    const waiting = () => {
      const ptt = connect({ lines: linesOf('poll', 100) });
      const dismissers = ptt.app._sheetDismissers = [];
      ptt.app.holdBusy = vi.fn();
      ptt.app._waits = () => ptt.app.holdBusy.mock.calls.at(-1)?.[0] || false;
      ptt.poll.start();
      ptt.answer();
      return Object.assign(ptt, { dismissers });
    };

    test('it shows as under way, and starts once PTT is on the list', () => {
      const ptt = waiting();
      const go = vi.fn();
      expect(ptt.poll.giveWay(go)).toBe(true);
      expect(ptt.app._waits()).toBe(true);
      expect(go).not.toHaveBeenCalled();
      ptt.run();
      expect(go).toHaveBeenCalledExactlyOnceWith(true);
      expect(ptt.app._waits()).toBe(false);
      expect(ptt.dismissers).toEqual([]);
      expect(ptt.sent).toEqual(['R', PGDN, LEFT]);
    });

    test('a Back gives it up: the page stays, and reads on', () => {
      const ptt = waiting();
      const go = vi.fn();
      ptt.poll.giveWay(go);
      expect(ptt.app.dismissTopSheet()).toBe(true);
      expect(ptt.app._waits()).toBe(false);
      ptt.run();
      expect(go).not.toHaveBeenCalled();
      expect(ptt.poll.pageShown).toBe(true);
      expect(ptt.rows()).toEqual(linesOf('poll', 100));
    });

    test('a second one takes its place', () => {
      const ptt = waiting();
      const [first, second] = [vi.fn(), vi.fn()];
      ptt.poll.giveWay(first);
      expect(ptt.poll.giveWay(second)).toBe(true);
      ptt.run();
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledExactlyOnceWith(true);
      expect(ptt.dismissers).toEqual([]);
    });

    test('PTT silent: it is told once, after one silence, with no key', () => {
      const ptt = waiting();
      const go = vi.fn();
      ptt.poll.giveWay(go);
      ptt.silence();
      expect(go).toHaveBeenCalledExactlyOnceWith(false);
      expect(ptt.app._waits()).toBe(false);
      expect(ptt.sent.filter(keys => keys !== '\f')).toEqual(['R', PGDN]);
      expect(ptt.end()).toBe(SILENT);
    });
  });

  test('a disconnect ends the hold and leaves nothing behind', () => {
    const ptt = connect({ lines: linesOf('poll', 60) });
    ptt.poll.start();
    ptt.answer();
    ptt.poll.reset();
    ptt.list.disable();
    expect(ptt.poll.pageShown).toBe(false);
    expect(ptt.poll.busy).toBe(false);
    expect(screenPageHolding(ptt.app)).toBe(false);
  });
});
