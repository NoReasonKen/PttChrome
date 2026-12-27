// @unit-env browser
// The list under a page of its own (#546): held while the page is on top,
// whatever PTT shows, and given back as it was left. The real parser, buffer,
// queue and list session; rendering is left out.
import { internRow } from '../../src/js/term_char_intern';
import { loadBig5Tables } from './helpers/load_big5_tables';
import { listScreen, pagerScreen, reader } from './helpers/list_reader';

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

  test('PTT thrown to its main menu under the page: the list stays held, and is given back once PTT is on it', () => {
    const { app, list, shows, shown } = reader();
    const before = shown();
    app.pollResults.holding = true;
    list.pageHold(app.pollResults);
    const menu = listScreen();
    menu.fill('', 1).splice(0, 1, '【主功能表】                     批踢踢實業坊');
    shows(menu);
    vi.advanceTimersByTime(3000);
    expect(list.state).toBe('functionMode');
    expect(list.pageHeld(app.pollResults)).toBe(true);
    shows(listScreen());
    app.pollResults.holding = false;
    list.pageRelease();
    expect(shown()).toEqual(before);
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
