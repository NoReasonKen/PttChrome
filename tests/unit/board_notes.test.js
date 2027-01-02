// @unit-env browser
// The board entry screen (#292, #547): what `b` sends to PTT, what the reader gets for
// each screen PTT may answer with, and when the list under it is held. PTT is
// helpers/entry_screen.js, which answers as bbs.c#b_notes does; the parser, buffer,
// queue and list session are the real ones. An animated one: board_movie.test.js.
import { BoardNotes, showBoardNotes } from '../../src/js/board_notes';
import { BoardMovie } from '../../src/js/board_movie';
import { screenPageHolding, shownLocalPage } from '../../src/js/input_page';
import { pollHintText } from '../../src/js/board_note_skip';
import { i18n, setupI18n } from '../../src/js/i18n';
import { UNSUPPORTED_KEY_HINT, unsupportedPasteHint } from '../../src/js/unsupported_hint';
import { loadBig5Tables } from './helpers/load_big5_tables';
import { listScreen, pagerScreen } from './helpers/list_reader';
import { connectLocalPage } from './helpers/local_page_ptt';
import { createEntryScreen } from './helpers/entry_screen_browser';

const NONE = '本看板尚無進板畫面';
const DECLINE = '\x03';
const rules = n => Array.from({ length: n }, (_, i) => `rule ${i + 1}`);

const opened = [];

function connect({ results = false, ...file } = {}) {
  const screens = createEntryScreen({ lines: rules(5), ...file });
  const ptt = connectLocalPage({ results, screens, name: 'boardNotes', make: app => new BoardNotes(app) });
  ptt.app._sheetDismissers = [];
  ptt.app.setInputAreaFocus = () => {};
  ptt.app.boardMovie = new BoardMovie(ptt.app);
  Object.assign(ptt, { notes: ptt.page, movie: ptt.app.boardMovie, screens });
  opened.push(ptt);
  return ptt;
}

// PTT's screens as rows of text.
const text = (...rows) => Object.assign(Array(24).fill(''), rows);

describe('The board entry screen', () => {
  beforeAll(() => {
    loadBig5Tables();
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW']);
    setupI18n();
    vi.restoreAllMocks();
  });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    for (const ptt of opened.splice(0)) {
      ptt.notes.reset();
      ptt.movie.reset();
    }
    vi.clearAllTimers();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  for (const results of [false, true]) {
    test(`over ${results ? 'search results' : 'the full list'}: whole from PTT's first screen, which gets its key at once; left with none`, () => {
      const ptt = connect({ results });
      expect(showBoardNotes(ptt.app)).toBe(true);
      expect(ptt.sent).toEqual(['b']);
      expect(ptt.notes.pageShown).toBe(false);
      expect(screenPageHolding(ptt.app)).toBe(true);
      ptt.answer();
      // PTT still waits for its key here, and the page has all there is.
      expect(ptt.notes.pageShown).toBe(true);
      expect(shownLocalPage(ptt.app)).toBe(ptt.notes);
      expect(ptt.notes.localPage()).toMatchObject({ doc: 'notes', board: 'Test' });
      expect(ptt.rows()).toEqual(rules(5));
      expect(ptt.end()).toBe('');
      expect(ptt.sent).toEqual(['b', ' ']);
      ptt.run();
      expect(ptt.rows()).toEqual(rules(5));
      vi.advanceTimersByTime(3000);
      expect(ptt.list.state).toBe('functionMode');
      ptt.notes.dismiss();
      expect(ptt.notes.pageShown).toBe(false);
      expect(screenPageHolding(ptt.app)).toBe(false);
      expect(ptt.sent).toEqual(['b', ' ']);
      expect(ptt.hints()).toEqual([]);
      ptt.given();
    });
  }

  test('a file longer than PTT\'s screen: the rows PTT sends, no sign that more is read', () => {
    const ptt = connect({ lines: rules(60) });
    ptt.notes.start();
    ptt.run();
    expect(ptt.rows()).toEqual(rules(23));
    expect(ptt.end()).toBe('');
    expect(ptt.sent).toEqual(['b', ' ']);
  });

  test('left before PTT took its key: nothing more is sent, and the list goes on once PTT is there', () => {
    const ptt = connect();
    ptt.notes.start();
    ptt.answer();
    ptt.notes.dismiss();
    expect(ptt.notes.pageShown).toBe(false);
    expect(ptt.list.state).toBe('functionMode');
    ptt.run();
    expect(ptt.sent).toEqual(['b', ' ']);
    ptt.given();
  });

  for (const [what, file, key, hint] of [
    ['a board without one', { lines: null }, ' ', () => NONE],
    ['an entry screen with nothing on it', { lines: ['', ''] }, ' ', () => NONE],
    ['a poll the reader has not answered', { poll: true }, DECLINE, () => pollHintText('Test')]
  ]) {
    test(`${what}: no page, one key, and the hint over the list as it was`, () => {
      const ptt = connect(file);
      ptt.notes.start();
      ptt.answer();
      expect(ptt.notes.pageShown).toBe(false);
      expect(ptt.sent).toEqual(['b', key]);
      ptt.run();
      expect(ptt.hints()).toEqual([hint()]);
      expect(ptt.notes.busy).toBe(false);
      expect(ptt.sent).toEqual(['b', key]);
      ptt.given();
    });
  }

  test('a message of PTT\'s instead: its words are the hint', () => {
    const ptt = connect();
    ptt.notes.start();
    ptt.wire.shift();
    ptt.shows(Object.assign(listScreen(), { 23: ' ◆ 您沒有閱讀的權限！'.padEnd(54) + ' [按任意鍵繼續] ' }), 23, 79);
    expect(ptt.sent).toEqual(['b', ' ']);
    ptt.wire.shift();
    ptt.show();
    expect(ptt.hints()).toEqual(['您沒有閱讀的權限！']);
    ptt.given();
  });

  for (const [what, screen, cursor] of [
    ['an article', () => pagerScreen(), [23, 79]],
    ['PTT\'s main menu', () => text('【主功能表】                批踢踢實業坊'), [5, 0]],
    ['an entry screen without its last row yet', () => text(...rules(5)), [23, 0]]
  ]) {
    test(`${what} where the entry screen should be: no key is guessed, a message, and the list stays`, () => {
      const ptt = connect();
      ptt.notes.start();
      ptt.wire.shift();
      ptt.shows(screen(), ...cursor);
      expect(ptt.sent).toEqual(['b']);
      expect(ptt.notes.pageShown).toBe(false);
      ptt.silence();
      expect(ptt.sent).toEqual(['b']);
      expect(ptt.notes.busy).toBe(false);
      expect(ptt.list.failed()).toBe(true);
      expect(ptt.app.buf.listLineNums).toEqual(ptt.before.rows);
    });
  }

  test('an entry screen that comes in two parts shows once it is whole', () => {
    const ptt = connect();
    ptt.notes.start();
    ptt.wire.shift();
    ptt.shows(text(...rules(3)), 23, 0);
    expect(ptt.notes.pageShown).toBe(false);
    ptt.screens.press('b');
    ptt.show();
    expect(ptt.rows()).toEqual(rules(5));
    expect(ptt.sent).toEqual(['b', ' ']);
  });

  test('PTT silent: the list stays, and a refresh leaves the entry screen it shows late', () => {
    const ptt = connect();
    ptt.notes.start();
    ptt.silence();
    expect(ptt.notes.busy).toBe(false);
    expect(ptt.list.failed()).toBe(true);
    ptt.answer();
    expect(ptt.notes.pageShown).toBe(false);
    expect(ptt.sent).toEqual(['b']);
    expect(ptt.app.buf.listLineNums).toEqual(ptt.before.rows);
    expect(ptt.list.retry()).toBe(true);
    expect(ptt.sent).toEqual(['b', ' ']);
    ptt.run();
    expect(ptt.list.state).toBe('active');
  });

  test('PTT silent to the key it waits for: the page is whole and says nothing; a refresh asks for it again', () => {
    const ptt = connect();
    ptt.notes.start();
    ptt.answer();
    ptt.silence();
    expect(ptt.rows()).toEqual(rules(5));
    expect(ptt.end()).toBe('');
    ptt.wire.splice(0);
    ptt.sent.splice(0);
    ptt.screens.set({ lines: rules(7) });
    expect(ptt.notes.refresh()).toBe(true);
    ptt.run();
    expect(ptt.sent).toEqual([' ', 'b', ' ']);
    expect(ptt.rows()).toEqual(rules(7));
  });

  describe('an animated one', () => {
    test('goes to the page that plays it, from its first frame on, without a second `b`; the list comes back as it was', async () => {
      const ptt = connect({ movie: true });
      ptt.notes.start();
      ptt.answer();
      expect(ptt.notes.pageShown).toBe(false);
      expect(ptt.notes.busy).toBe(false);
      expect(ptt.movie.phase).toBe('shown');
      expect(screenPageHolding(ptt.app)).toBe(true);
      expect(shownLocalPage(ptt.app)).toBe(null);
      expect(ptt.movie.appBar()).toMatchObject({ title: i18n('boardNotes_title'), subtitle: 'Test' });
      expect(ptt.sent).toEqual(['b']);
      ptt.movie.dismiss();
      ptt.run();
      vi.advanceTimersByTime(100);
      expect(ptt.sent).toEqual(['b', 'q', ' ']);
      await Promise.resolve();
      expect(ptt.movie.phase).toBe('idle');
      expect(ptt.hints()).toEqual([]);
      ptt.given();
    });

    test('PTT silent as it is left: it comes back with a message, and can be left again', async () => {
      const ptt = connect({ movie: true });
      ptt.notes.start();
      ptt.answer();
      ptt.movie.dismiss();
      ptt.silence();
      expect(ptt.movie.phase).toBe('shown');
      expect(ptt.hints()).toEqual([i18n('boardNotes_failed')]);
      ptt.run();
      ptt.movie.dismiss();
      ptt.run();
      await Promise.resolve();
      expect(ptt.movie.phase).toBe('idle');
      ptt.given();
    });
  });

  describe('left before PTT answered', () => {
    for (const [name, file, keys] of [
      ['a still one', {}, ['b', ' ']],
      ['a board without one', { lines: null }, ['b', ' ']],
      ['an animated one', { movie: true }, ['b', 'q', ' ']],
      ['the question of a poll', { poll: true }, ['b', DECLINE]]
    ]) {
      test(`${name}: only the keys that leave PTT's screen, no page and no hint`, () => {
        const ptt = connect(file);
        ptt.notes.start();
        const settled = ptt.leave();
        expect(ptt.sent).toEqual(['b']);
        ptt.run();
        expect(ptt.sent).toEqual(keys);
        expect(settled).toHaveBeenCalledWith('left');
        expect(ptt.notes.pageShown).toBe(false);
        expect(ptt.movie.phase).toBe('idle');
        expect(ptt.hints()).toEqual([]);
        ptt.given();
      });
    }

    test('the answer to what the list was reading comes first: it is no answer to `b`', () => {
      const ptt = connect();
      ptt.app.commandQueue.enqueue({ keys: '100\r', kind: 'prefetch', expect: () => true });
      ptt.notes.start();
      expect(ptt.sent).toEqual(['100\r', 'b']);
      const settled = ptt.leave();
      ptt.wire.shift();
      ptt.shows(listScreen({ first: 81 }));
      expect(settled).not.toHaveBeenCalled();
      ptt.run();
      expect(settled).toHaveBeenCalledWith('left');
      expect(ptt.sent).toEqual(['100\r', 'b', ' ']);
      ptt.given();
    });

    test('another screen than one of its own, or none: nothing is known, no key is guessed', () => {
      for (const late of [null, pagerScreen()]) {
        const ptt = connect();
        ptt.notes.start();
        const settled = ptt.leave();
        ptt.wire.shift();
        if (late) ptt.shows(late, 23, 79);
        ptt.silence();
        expect(settled).toHaveBeenCalledWith('failed');
        expect(ptt.sent).toEqual(['b']);
      }
    });
  });

  describe('a refresh', () => {
    const shown = file => {
      const ptt = connect(file);
      ptt.notes.start();
      ptt.run();
      ptt.sent.splice(0);
      return ptt;
    };

    test('asks PTT again: the page stays until PTT shows what the board has now', () => {
      const ptt = shown();
      ptt.screens.set({ lines: ['new rule', ...rules(5)] });
      expect(ptt.notes.refresh()).toBe(true);
      expect(ptt.sent).toEqual(['b']);
      expect(ptt.rows()).toEqual(rules(5));
      ptt.run();
      expect(ptt.rows()).toEqual(['new rule', ...rules(5)]);
      expect(ptt.sent).toEqual(['b', ' ']);
      ptt.notes.dismiss();
      ptt.given();
    });

    for (const [what, change, keys, hint] of [
      ['none any more', { lines: null }, ['b', ' '], () => NONE],
      ['a poll in its place', { poll: true }, ['b', DECLINE], () => pollHintText('Test')]
    ]) {
      test(`finds ${what}: what was read stays, and a hint says so`, () => {
        const ptt = shown();
        ptt.screens.set(change);
        ptt.notes.refresh();
        ptt.run();
        expect(ptt.sent).toEqual(keys);
        expect(ptt.rows()).toEqual(rules(5));
        expect(ptt.end()).toBe('');
        expect(ptt.movie.phase).toBe('idle');
        expect(ptt.hints()).toEqual([hint()]);
        ptt.notes.dismiss();
        ptt.given();
      });
    }

    test('another page opened from the page before PTT answers: that one waits until PTT has left the new text', () => {
      const ptt = shown();
      const done = vi.fn();
      ptt.app.listSession.beginExternalNavigation = vi.fn();
      ptt.notes.refresh();
      ptt.notes.giveWay(done);
      expect(done).not.toHaveBeenCalled();
      ptt.run();
      expect(done).toHaveBeenCalledWith(true);
      expect(ptt.sent).toEqual(['b', ' ']);
    });

    describe('finds an animation in its place', () => {
      const frames = [['frame 2'], ['frame 3']];
      const plays = (file = {}) => {
        const ptt = shown();
        ptt.app.sendMachineBytes = vi.fn(() => true);
        ptt.screens.set({ lines: ['frame 1'], movie: true, frames, ...file });
        ptt.notes.refresh();
        ptt.answer();
        return ptt;
      };
      const next = ptt => {
        ptt.screens.tick();
        ptt.show();
      };
      const screen = ptt => ptt.notes.element.querySelector('.screenPageScreen')?.textContent || '';

      test('it plays on the page from PTT\'s first frame, without a second `b`; left as it plays, the list is as it was', () => {
        const ptt = plays();
        expect(ptt.notes.playing).toBe(true);
        expect(ptt.movie.phase).toBe('idle');
        expect(shownLocalPage(ptt.app)).toBe(ptt.notes);
        expect(screen(ptt)).toContain('frame 1');
        next(ptt);
        expect(screen(ptt)).toContain('frame 2');
        expect(ptt.sent).toEqual(['b']);
        ptt.notes.dismiss();
        ptt.run();
        expect(ptt.sent).toEqual(['b', 'q', ' ']);
        expect(ptt.notes.playing).toBe(false);
        expect(ptt.hints()).toEqual([]);
        ptt.given();
      });

      test('played to its end, it stays; any key leaves, and PTT gets the one it waits for', () => {
        const ptt = plays();
        for (const _ of [...frames, 'end']) next(ptt);
        expect(screen(ptt)).toContain('frame 3');
        expect(ptt.notes.playing).toBe(true);
        expect(ptt.notes.takeKey(new KeyboardEvent('keydown', { key: 'x' }))).toBe(true);
        expect(ptt.notes.pageShown).toBe(false);
        ptt.run();
        expect(ptt.sent).toEqual(['b', ' ']);
        expect(ptt.app.sendMachineBytes).not.toHaveBeenCalled();
        ptt.given();
      });

      test('a key typed as it plays goes to PTT; ←, Esc and q leave the page', () => {
        for (const key of ['ArrowLeft', 'Escape', 'q']) {
          const ptt = plays();
          expect(ptt.notes.takeKey(new KeyboardEvent('keydown', { key: '2' }))).toBe(true);
          expect(ptt.app.sendMachineBytes.mock.calls).toEqual([['2']]);
          expect(ptt.notes.pageShown).toBe(true);
          expect(ptt.notes.takeKey(new KeyboardEvent('keydown', { key }))).toBe(true);
          expect(ptt.app.sendMachineBytes).toHaveBeenCalledTimes(1);
          expect(ptt.notes.pageShown).toBe(false);
          ptt.run();
          ptt.given();
        }
      });

      test('PTT back on the list by itself: the last frame stays, and it is left with no key', () => {
        const ptt = plays();
        ptt.shows(listScreen());
        expect(screen(ptt)).toContain('frame 1');
        expect(ptt.notes.takeKey(new KeyboardEvent('keydown', { key: '2' }))).toBe(true);
        expect(ptt.app.sendMachineBytes).not.toHaveBeenCalled();
        expect(ptt.hints()).toEqual([UNSUPPORTED_KEY_HINT]);
        ptt.notes.dismiss();
        expect(ptt.sent).toEqual(['b']);
        ptt.given();
      });

      test('the question of a poll after it is declined, with the hint', () => {
        const ptt = plays({ poll: true });
        ptt.notes.dismiss();
        ptt.run();
        expect(ptt.sent).toEqual(['b', 'q', DECLINE]);
        expect(ptt.hints()).toEqual([pollHintText('Test')]);
        ptt.given();
      });

      test('a refresh as it plays asks again: a still one is the page\'s text', () => {
        const ptt = plays();
        ptt.screens.set({ movie: false, lines: ['still'] });
        ptt.notes.refresh();
        ptt.run();
        expect(ptt.sent).toEqual(['b', 'q', ' ', 'b', ' ']);
        expect(ptt.notes.playing).toBe(false);
        expect(screen(ptt)).toBe('');
        expect(ptt.rows()).toEqual(['still']);
        ptt.notes.dismiss();
        ptt.given();
      });

      test('the page left before PTT answers: the movie is only stopped', () => {
        const ptt = shown();
        ptt.screens.set({ movie: true });
        ptt.notes.refresh();
        ptt.notes.dismiss();
        expect(ptt.notes.pageShown).toBe(false);
        ptt.run();
        expect(ptt.sent).toEqual(['b', 'q', ' ']);
        expect(ptt.notes.playing).toBe(false);
        expect(ptt.hints()).toEqual([]);
        ptt.given();
      });

      for (const [when, start, keys] of [
        ['before PTT answers', () => {
          const ptt = shown();
          ptt.screens.set({ movie: true });
          ptt.notes.refresh();
          return ptt;
        }, ['b', 'q', ' ']],
        ['as it plays', plays, ['b', 'q', ' ']]
      ]) {
        test(`another page opened from the page ${when}: the movie is stopped first, and the page has its text again`, () => {
          const ptt = start();
          const done = vi.fn();
          ptt.app.listSession.beginExternalNavigation = vi.fn();
          expect(ptt.notes.giveWay(done)).toBe(true);
          expect(ptt.notes.playing).toBe(false);
          expect(ptt.rows()).toEqual(rules(5));
          ptt.run();
          expect(done).toHaveBeenCalledWith(true);
          expect(ptt.sent).toEqual(keys);
          expect(ptt.notes.playing).toBe(false);
          expect(ptt.hints()).toEqual([]);
        });
      }
    });
  });

  test('PTT brought back to the list from an article over the page: by the list\'s address, no key of the entry screen\'s', () => {
    const ptt = connect();
    const startBring = vi.fn((_address, onEnd) => { onEnd({ ok: true }); return true; });
    ptt.app.aidNavigation = { active: false, noteSettle: () => {}, startBring };
    ptt.notes.start();
    ptt.run();
    ptt.shows(pagerScreen(), 23, 79);
    const done = vi.fn();
    ptt.notes.goHome(done);
    expect(done).toHaveBeenCalledWith({ ok: true });
    expect(startBring).toHaveBeenCalledWith(expect.objectContaining({ kind: 'articleList', board: 'Test' }), expect.any(Function));
    expect(ptt.sent).toEqual(['b', ' ']);
  });

  test('is asked for once at a time, and only from a board\'s article list', () => {
    const ptt = connect();
    expect(ptt.notes.available()).toBe(true);
    ptt.notes.start();
    expect(ptt.notes.available()).toBe(false);
    expect(showBoardNotes(ptt.app)).toBe(false);
    expect(ptt.hints()).toEqual([i18n('boardNotes_busy')]);
    expect(ptt.sent).toEqual(['b']);

    for (const refuse of [
      r => { r.list.boardNotesBoard = () => null; },
      r => { r.buf.listRenderMode = 'native'; }
    ]) {
      const other = connect();
      refuse(other);
      expect(showBoardNotes(other.app)).toBe(false);
      expect(other.hints()).toEqual([i18n('boardNotes_unavailable')]);
      expect(other.sent).toEqual([]);
    }
    const busy = connect();
    busy.app.searchInFlight = true;
    expect(showBoardNotes(busy.app)).toBe(false);
    expect(busy.hints()).toEqual(['搜尋中，請稍候…']);
    expect(showBoardNotes(null)).toBe(false);
  });

  test('typed text is refused by the page\'s name', () => {
    const ptt = connect();
    ptt.notes.start();
    ptt.run();
    expect(ptt.notes.refuseText('abc', 'paste')).toBe(true);
    expect(ptt.hints()).toEqual([unsupportedPasteHint('進板畫面')]);
    expect(ptt.sent).toEqual(['b', ' ']);
  });
});
