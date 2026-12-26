// @unit-env browser
// The list under a page of its own (#546): held while the page is on top,
// whatever PTT shows, and given back as it was left. The real parser, buffer,
// queue and list session; rendering is left out.
import { App } from '../../src/js/pttchrome';
import { ListResize } from '../../src/js/list_resize';
import { TermBuf } from '../../src/js/term_buf';
import { ListSession } from '../../src/js/list_session';
import { CommandQueue } from '../../src/js/command_queue';
import { ReadingRecord } from '../../src/js/reading_record';
import { AnsiParser } from '../../src/js/ansi_parser';
import { u2b } from '../../src/js/string_util';
import { internRow } from '../../src/js/term_char_intern';
import { loadBig5Tables } from './helpers/load_big5_tables';

const ROWS = 24;

function listScreen({ first = 100, board = 'Test', results = false, rows = ROWS } = {}) {
  const texts = Array(rows).fill('');
  texts[0] = `【板主：test】看板《${board}》`;
  texts[1] = '[←]離開 [→]閱讀 [^P]發表文章';
  texts[2] = '   編號    日 期 作  者       文  章  標  題';
  for (let row = 3; row < rows - 1; row++) {
    const num = first + row - 3;
    texts[row] = `${String(num).padStart(7)}     9/01 reader       □ [Test] Article ${num}`;
  }
  texts[rows - 1] = ` ${results ? '系列文章' : '文章列表'} (y)回應(X)推文(^X)轉錄`;
  return texts;
}

function pagerScreen(rows = ROWS) {
  const texts = Array(rows).fill('').map((_t, i) => `選項 ${i} 的票數`);
  texts[rows - 1] = '  瀏覽 第 1/3 頁 ( 33%)  目前顯示: 第 01~23 行  (y)回應(X/%)推文(←)離開';
  return texts;
}

// The list of board Test read to rows 100-160, the reader's selection on 106
// and PTT's cursor there too, 104 the top row.
function reader({ results = false } = {}) {
  const app = Object.create(App.prototype);
  app.mobile = true;
  app.mobileFontPx = 16;
  app._readSafeInsets = () => ({});
  app.conn = { isConnected: true, sendNaws: vi.fn(), send: vi.fn() };
  const buf = app.buf = new TermBuf(80, ROWS);
  buf.useMouseBrowsing = false;
  const view = app.view = {
    buf, innerBounds: { width: 412, height: 896 }, mobileSurface: 'list', _wantSurface: 'list',
    charset: 'big5', blinkOn: false, chh: 16, listCards: true,
    blacklist: new Set(), titleBlacklist: [],
    mainDisplay: { scrollTop: 0 },
    update() {}, updateCursorPos() {}, refreshCursorVisibility() {},
    fixedResize: vi.fn(), showCursor: vi.fn(), hideCursor: vi.fn(),
    flashListHint: vi.fn(), setListLoading: vi.fn(), resetListAccumulation: vi.fn(),
    setMobileSurface(surface) { this.mobileSurface = surface; },
  };
  buf.setView(view);
  const parser = new AnsiParser(buf);
  // PTT shows a screen, settled.
  const shows = (texts, cursorRow = 9) => {
    let bytes = '\x1b[2J\x1b[H';
    texts.forEach((text, row) => {
      if (!text || row >= buf.rows) return;
      bytes += `\x1b[${row + 1};1H`;
      if (row === 0 || row === 2) bytes += '\x1b[30;47m' + ' '.repeat(80) + '\r';
      bytes += text + '\x1b[m';
    });
    parser.feed(u2b(bytes + `\x1b[${cursorRow + 1};1H`));
    vi.advanceTimersByTime(100);
  };
  shows(listScreen({ results }));

  app.easyReading = { _enabled: false, _functionMode: false };
  app.readingRecord = new ReadingRecord(app);
  app.commandQueue = new CommandQueue({ send: keys => app.conn.send(keys) });
  app.pollResults = { holding: false, ownsInput: () => false };
  app.articleGestures = { pagePresented: vi.fn(), update: vi.fn(), bindListLayer: vi.fn() };
  const list = app.listSession = new ListSession(app, view, buf, app.commandQueue);
  app.listResize = new ListResize(app);
  const body = buf.lines.slice(3, -1).map(internRow);
  buf.listLines = [...body, ...body, ...body];
  buf.listLineNums = buf.listLines.map((_line, i) => 100 + i);
  Object.assign(list, {
    state: 'active', _renderMode: 'buffer', _boardName: 'Test', _selectMode: results,
    _selectedNum: 106, _serverNum: 106, _topNum: 104, _scrollFrac: 4.5, _edgeUp: true, _edgeDown: true,
  });
  const shown = () => ({
    mode: buf.listRenderMode, state: list.state, results: list._selectMode,
    place: list.readingPosition(), selected: list._selectedNum, rows: buf.listLineNums.slice(),
  });
  const page = {
    hold() {
      app.pollResults.holding = true;
      list.pageHold();
    },
    release() {
      app.pollResults.holding = false;
      list.pageRelease();
    },
  };
  return { app, buf, list, shows, shown, page, sent: app.conn.send };
}

describe('The list under a page of its own', () => {
  beforeAll(loadBig5Tables);
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  for (const results of [false, true]) {
    describe(results ? 'over search results' : 'over the full list', () => {
      test('stays held with PTT back on it, however long, and is given back as it was left', () => {
        const { app, list, shows, shown, page, sent } = reader({ results });
        const before = shown();
        page.hold();
        shows(pagerScreen(), 23);
        expect(list.state).toBe('functionMode');
        shows(listScreen({ results }));
        vi.advanceTimersByTime(3000);
        expect(list.state).toBe('functionMode');
        expect(app.articleGestures.pagePresented).not.toHaveBeenCalled();
        expect(list.standsOn({ board: 'Test', selectMode: results })).toBe(true);
        page.release();
        expect(shown()).toEqual(before);
        expect(app.articleGestures.pagePresented).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(3000);
        expect(shown()).toEqual(before);
        expect(sent).not.toHaveBeenCalled();
      });

      test('a hold begun again keeps the list first held', () => {
        const { list, shows, shown, page, sent } = reader({ results });
        const before = shown();
        page.hold();
        shows(listScreen({ results, first: 300 }));
        list.pageHold();
        vi.advanceTimersByTime(3000);
        page.release();
        expect(shown()).toEqual(before);
        expect(sent).not.toHaveBeenCalled();
      });

      test('rows PTT numbered anew meanwhile change none shown', () => {
        const { shows, shown, page, sent } = reader({ results });
        const before = shown();
        page.hold();
        shows(listScreen({ results, first: 97 }));
        page.release();
        expect(shown()).toEqual(before);
        expect(sent).not.toHaveBeenCalled();
      });

      test('a new terminal size reaches PTT and leaves the list held', () => {
        const { app, buf, list, shows, shown, page, sent } = reader({ results });
        const before = shown();
        page.hold();
        app.setTermSize(80, 30);
        expect(app.conn.sendNaws).toHaveBeenCalledExactlyOnceWith(80, 30);
        expect(app.listResize.active || app.listResize.pending).toBeFalsy();
        shows(listScreen({ results, rows: buf.rows }));
        vi.advanceTimersByTime(3000);
        expect(list.state).toBe('functionMode');
        page.release();
        expect(shown()).toEqual(before);
        expect(sent).not.toHaveBeenCalled();
      });

      test('a disconnect ends the hold, and a release after it does nothing', () => {
        const { app, list, page, sent } = reader({ results });
        page.hold();
        list.disable();
        expect(list.state).toBe('idle');
        page.release();
        vi.advanceTimersByTime(3000);
        expect(list.state).toBe('idle');
        expect(app.articleGestures.pagePresented).not.toHaveBeenCalled();
        expect(sent).not.toHaveBeenCalled();
      });
    });
  }

  test('PTT stands on the list only on that board, and in no search results of a full list', () => {
    const { list, shows, page } = reader();
    const full = { board: 'Test', selectMode: false };
    const found = { board: 'test', selectMode: true };
    page.hold();
    expect([list.standsOn(full), list.standsOn(found)]).toEqual([true, true]);
    shows(pagerScreen(), 23);
    expect([list.standsOn(full), list.standsOn(found)]).toEqual([false, false]);
    shows(listScreen({ board: 'Other' }));
    expect([list.standsOn(full), list.standsOn(found)]).toEqual([false, false]);
    shows(listScreen({ results: true }));
    expect([list.standsOn(full), list.standsOn(found)]).toEqual([false, true]);
    expect(list.state).toBe('functionMode');
  });

  // Back from an article opened from the page: the list presents itself behind
  // the page, which holds it at once. A list reads ahead before it presents
  // itself, so the first key of that read is already with PTT.
  test('a hold begun as the list presents itself: its read ahead goes no further, and release gives the list back', () => {
    const { app, buf, list, shows, page, sent } = reader();
    page.hold();
    // The jump to the article is the list's own hold, not the page's.
    app.pollResults.holding = false;
    list.beginExternalNavigation();
    list._fillTarget = 120;
    app.view.update = () => {
      if (buf.listRenderMode !== 'buffer' || buf.listLines.length) return;
      buf.listLines = buf.lines.slice(3, -1).map(internRow);
      buf.listLineNums = buf.listLines.map((_line, i) => 300 + i);
    };
    const article = pagerScreen();
    article[0] = ' 作者  reader (reader)                          看板  Test';
    shows(article, 23);
    expect(list.state).toBe('suspended');
    const presented = app.articleGestures.pagePresented;
    presented.mockImplementation(() => { if (list._boardName) page.hold(); });
    shows(listScreen({ first: 300 }));
    expect(presented).toHaveBeenCalled();
    presented.mockReset();
    // PTT answers it with its cursor on row 300.
    shows(listScreen({ first: 300 }), 3);
    vi.advanceTimersByTime(3000);
    expect(sent.mock.calls).toEqual([['300\r\f']]);
    expect(list.state).toBe('functionMode');
    expect(buf.listRenderMode).toBe('native');
    expect(list.standsOn({ board: 'Test', selectMode: false })).toBe(true);
    expect(presented).not.toHaveBeenCalled();
    page.release();
    vi.advanceTimersByTime(3000);
    expect(presented).toHaveBeenCalled();
    expect(list.state).toBe('active');
    expect(buf.listRenderMode).toBe('buffer');
  });
});
