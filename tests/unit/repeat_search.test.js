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

const inDigest = { board: 'Test', filters: [{ kind: 'digest', value: '' }, { kind: 'author', value: 'alice' }] };

// A search made inside the digest leads with the digest (Tab). PTT's Left from
// its results lands on the digest itself (#328): the Tab would leave it.
describe('a search made inside the digest, run again', () => {
  test('from the digest, it runs its conditions there, without the Tab', () => {
    const { core, steps } = app('文摘列表');
    expect(repeatSearch(core, inDigest, () => {})).toBe(true);
    expect(steps[0].keys).not.toContain('\t');
    expect(steps[0].keys).toBe('a');
  });

  test('from the full list, it enters the digest first', () => {
    const { core, steps } = app('文章列表');
    expect(repeatSearch(core, inDigest, () => {})).toBe(true);
    expect(steps[0].keys).toBe('\t');
  });
});

// Inside the digest `#AID` selects no row, so an S made there runs again by
// the digest row it ran on: the number jump, then S once that row still has
// the recorded title's subject (#328).
describe('a same-title search made inside the digest, run again', () => {
  const thread = { kind: 'thread', num: 2, title: '□ [Talk] Beta topic' };
  const sameTitle = { board: 'Test', filters: [{ kind: 'digest', value: '' }, thread] };
  // PTT's digest with its cursor on row `num`, titled `title`.
  const landed = (num, title) => {
    const rowTexts = Array.from({ length: 24 }, () => '');
    rowTexts[0] = '【板主:test】看板《Test》';
    rowTexts[5] = '>' + String(num).padStart(6) + '     9/01 alice        □ ' + title;
    rowTexts[23] = ' 文摘列表 [←]離開 [→]閱讀';
    return { rowTexts, rows: 24, curX: 0, curY: 5, boardName: 'Test', cursorRowNum: num };
  };
  const select = (steps, facts) => {
    const result = steps[0].expect(null, facts);
    expect(result).toBeTruthy();
    steps[0].onDone(result);
  };

  test('from the digest, it jumps to the row, then sends S', () => {
    const { core, steps } = app('文摘列表');
    const done = vi.fn();
    expect(repeatSearch(core, sameTitle, done)).toBe(true);
    expect(steps).toHaveLength(1);
    expect(steps[0].keys).toBe('2\r');
    // The jump has not landed while the cursor is on another row.
    expect(steps[0].expect(null, landed(3, '[Talk] Beta topic'))).toBeFalsy();
    // A reply to the same subject is the same S.
    select(steps, landed(2, 'Re: [Talk] Beta topic'));
    expect(steps).toHaveLength(2);
    expect(steps[1].keys).toBe('S');
    const result = steps[1].expect(null, landed(1, '[Talk] Beta topic'));
    expect(result).toEqual({ results: true });
    steps[1].onDone(result);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
  });

  test('a row that now has another subject sends no S, and the run fails', () => {
    const { core, steps } = app('文摘列表');
    const done = vi.fn();
    repeatSearch(core, sameTitle, done);
    select(steps, landed(2, '[Talk] Delta topic'));
    expect(steps).toHaveLength(1);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
  });

  test('from the full list, it enters the digest first', () => {
    const { core, steps } = app('文章列表');
    repeatSearch(core, sameTitle, () => {});
    expect(steps[0].keys).toBe('\t');
    steps[0].onDone({ results: true });
    expect(steps[1].keys).toBe('2\r');
  });
});
