// The boards the reader chose for the headline page (src/js/headline_boards.js,
// docs/home-dashboard.md "Which boards the page shows"): what is stored, what counts as
// not edited, and the sections of the setting.
import { HeadlineBoards, HEADLINE_BOARDS_KEY, arranged, settingSections } from '../../src/js/headline_boards';

const DEFAULTS = ['Gossiping', 'C_Chat', 'Stock', 'NBA', 'Baseball'];

function setup(stored) {
  const map = new Map(stored === undefined ? [] : [[HEADLINE_BOARDS_KEY, stored]]);
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)) };
  const changed = vi.fn();
  return { boards: new HeadlineBoards({ storage, changed }), again: () => new HeadlineBoards({ storage }), stored: () => map.get(HEADLINE_BOARDS_KEY), changed };
}

test('the key is the feature\'s own', () => {
  expect(HEADLINE_BOARDS_KEY).toBe('pttchrome.headlineBoards.v1');
});

test('until the first edit the five boards show and nothing is stored', () => {
  const { boards, stored } = setup();
  expect(boards.names).toEqual(DEFAULTS);
  expect(stored()).toBeUndefined();
});

test('an edit stores the whole list at once and says so; the next start of the app has it', () => {
  const { boards, again, stored, changed } = setup();
  expect(boards.change(names => [...names.slice(1), 'LoL'])).toBe(true);
  expect(boards.names).toEqual(['C_Chat', 'Stock', 'NBA', 'Baseball', 'LoL']);
  expect(JSON.parse(stored())).toEqual(['C_Chat', 'Stock', 'NBA', 'Baseball', 'LoL']);
  expect(again().names).toEqual(['C_Chat', 'Stock', 'NBA', 'Baseball', 'LoL']);
  expect(changed).toHaveBeenCalledTimes(1);
});

test('a list the reader emptied stays empty: it is not "not edited"', () => {
  const { boards, again } = setup();
  boards.change(() => []);
  expect(boards.names).toEqual([]);
  expect(again().names).toEqual([]);
});

test('no change stores nothing', () => {
  const { boards, stored, changed } = setup();
  expect(boards.change(names => [...names])).toBe(false);
  expect(stored()).toBeUndefined();
  expect(changed).not.toHaveBeenCalled();
});

test('a board counts once whatever its case, and what is no board name is left out', () => {
  const { boards } = setup(JSON.stringify(['Stock', 'stock', 'a b', 7, null, '../x', 'NBA']));
  expect(boards.names).toEqual(['Stock', 'NBA']);
  boards.change(names => [...names, 'nba', 'LoL']);
  expect(boards.names).toEqual(['Stock', 'NBA', 'LoL']);
});

test.each(['{', 'null', '{"boards":[]}', '"Stock"'])('a stored value that is no list counts as not edited: %s', value => {
  expect(setup(value).boards.names).toEqual(DEFAULTS);
});

test('without storage an edit holds for the session', () => {
  const storage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } };
  const boards = new HeadlineBoards({ storage });
  expect(boards.change(() => ['Stock'])).toBe(true);
  expect(boards.names).toEqual(['Stock']);
});

describe('the sections of the setting', () => {
  const set = (boards, retired = []) => ({ boards: boards.map(board => ({ board })), retired: retired.map(board => ({ board, title: '' })) });

  test('隱藏 is every board of the set that is not shown, in the service\'s order', () => {
    expect(settingSections(['gossiping', 'NBA'], set(['Gossiping', 'Stock', 'LoL', 'NBA', 'Movie'])))
      .toEqual({ shown: ['gossiping', 'NBA'], hidden: ['Stock', 'LoL', 'Movie'], retired: [] });
  });

  test('a retired board is in the third section alone, chosen or not', () => {
    expect(settingSections(['Gossiping', 'stock', 'NBA'], set(['Gossiping', 'LoL', 'NBA'], ['Stock', 'Movie'])))
      .toEqual({ shown: ['Gossiping', 'NBA'], hidden: ['LoL'], retired: ['Stock', 'Movie'] });
  });

  test('a chosen board the service says nothing of stays in 顯示', () => {
    expect(settingSections(['Nowhere', 'Stock'], set(['Stock']))).toEqual({ shown: ['Nowhere', 'Stock'], hidden: [], retired: [] });
    expect(settingSections(['Stock'], null)).toEqual({ shown: ['Stock'], hidden: [], retired: [] });
  });
});

// R and Q are retired: in the stored list, not in 顯示.
describe('the place of a retired board', () => {
  const change = (names, next) => arranged(names, names.filter(name => !'RQ'.includes(name)), next);
  test.each([
    ['others change places', ['A', 'R', 'B', 'C'], ['C', 'A', 'B'], ['C', 'R', 'A', 'B']],
    ['one above it is hidden', ['A', 'R', 'B', 'C'], ['B', 'C'], ['R', 'B', 'C']],
    ['one below it is hidden', ['A', 'R', 'B', 'C'], ['A', 'C'], ['A', 'R', 'C']],
    ['boards are shown', ['A', 'B', 'R'], ['A', 'B', 'D', 'E'], ['A', 'B', 'R', 'D', 'E']],
    ['every other is hidden', ['A', 'R', 'B', 'Q'], [], ['R', 'Q']],
    ['two of them', ['R', 'A', 'Q', 'B'], ['B', 'A'], ['R', 'B', 'Q', 'A']]
  ])('%s', (_, names, next, stored) => expect(change(names, next)).toEqual(stored));
});
