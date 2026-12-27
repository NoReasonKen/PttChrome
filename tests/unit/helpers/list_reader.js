// A real article list easy reading holds: the parser, the terminal buffer, the
// command queue and the list session, over screens given as text. Rendering is
// left out. Used with fake timers.
import { App } from '../../../src/js/pttchrome';
import { ListResize } from '../../../src/js/list_resize';
import { TermBuf } from '../../../src/js/term_buf';
import { ListSession } from '../../../src/js/list_session';
import { CommandQueue } from '../../../src/js/command_queue';
import { ReadingRecord } from '../../../src/js/reading_record';
import { AnsiParser } from '../../../src/js/ansi_parser';
import { u2b } from '../../../src/js/string_util';
import { internRow } from '../../../src/js/term_char_intern';

export const ROWS = 24;

export function listScreen({ first = 100, board = 'Test', results = false, rows = ROWS } = {}) {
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

export function pagerScreen(rows = ROWS) {
  const texts = Array(rows).fill('').map((_t, i) => `選項 ${i} 的票數`);
  texts[rows - 1] = '  瀏覽 第 1/3 頁 ( 33%)  目前顯示: 第 01~23 行  (y)回應(X/%)推文(←)離開';
  return texts;
}

// The list of board Test read to rows 100-160, the reader's selection on 106
// and PTT's cursor there too, 104 the top row.
export function reader({ results = false } = {}) {
  const app = Object.create(App.prototype);
  app.mobile = true;
  app._openModals = new Set();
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
  const shows = (texts, cursorRow = 9, cursorCol = 0) => {
    let bytes = '\x1b[2J\x1b[H';
    texts.forEach((text, row) => {
      if (!text || row >= buf.rows) return;
      bytes += `\x1b[${row + 1};1H`;
      if (row === 0 || row === 2) bytes += '\x1b[30;47m' + ' '.repeat(80) + '\r';
      bytes += text + '\x1b[m';
    });
    parser.feed(u2b(bytes + `\x1b[${cursorRow + 1};${cursorCol + 1}H`));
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
