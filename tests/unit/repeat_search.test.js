// @unit-env browser
import { repeatSearch } from '../../src/js/repeat_search';
import { loadBig5Tables } from './helpers/load_big5_tables';

beforeAll(() => loadBig5Tables());

// A core whose PTT shows the board's list under `caption`, and the steps
// repeatSearch puts on the queue.
function app(caption) {
  const steps = [];
  const rows = { 0: '【板主:test】看板《Test》', 23: ` ${caption} [←]離開 [→]閱讀` };
  const core = {
    buf: { rows: 24, cols: 80, pageState: 2, cur_x: 0, cur_y: 5, getRowText: row => rows[row] || '', isCursorOnInputField: () => false },
    conn: { isConnected: true },
    commandQueue: { enqueue: step => steps.push(step) }
  };
  return { core, steps };
}

// An S added to results runs again by the result row it ran on (#325): once
// the search before it shows its results, the number jump, then S when that
// row still has the recorded title's subject.
describe('a same-title condition added to results, run again', () => {
  const same = { kind: 'sameTitle', num: 3, title: '□ [Talk] Beta topic' };
  const context = { board: 'Test', filters: [{ kind: 'author', value: 'alice' }, same] };
  const landed = (num, title, caption = '系列文章') => {
    const rowTexts = Array.from({ length: 24 }, () => '');
    rowTexts[0] = '【板主:test】看板《Test》';
    rowTexts[5] = '>' + String(num).padStart(6) + '     9/01 alice        □ ' + title;
    rowTexts[23] = ` ${caption} [←]離開 [→]閱讀`;
    return { rowTexts, rows: 24, curX: 0, curY: 5, boardName: 'Test', cursorRowNum: num };
  };
  const toRow = (steps) => {
    expect(steps[0].keys).toBe('a');
    steps[0].onDone();
    expect(steps[1].keys).toBe('alice\r');
    steps[1].onDone({ results: true });
    expect(steps[2].keys).toBe('3\r');
    return steps[2];
  };

  test('after the search, it jumps to the row, then sends S', () => {
    const { core, steps } = app('文章列表');
    const done = vi.fn();
    expect(repeatSearch(core, context, done)).toBe(true);
    const jump = toRow(steps);
    const result = jump.expect(null, landed(3, 'Re: [Talk] Beta topic'));
    expect(result).toBeTruthy();
    jump.onDone(result);
    expect(steps[3].keys).toBe('S');
    const shown = steps[3].expect(null, landed(1, '[Talk] Beta topic'));
    expect(shown).toEqual({ results: true });
    steps[3].onDone(shown);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
  });

  test('a row that now has another subject sends no S, and the run fails', () => {
    const { core, steps } = app('文章列表');
    const done = vi.fn();
    repeatSearch(core, context, done);
    const jump = toRow(steps);
    jump.onDone(jump.expect(null, landed(3, '[Talk] Delta topic')));
    expect(steps).toHaveLength(3);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
  });
});
