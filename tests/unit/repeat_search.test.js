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
