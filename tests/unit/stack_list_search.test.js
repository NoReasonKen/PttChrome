// A list search pushes its results over the article list it was made from
// (#303): the list stays below as a live layer, an added condition pushes more
// results over those, and a search that finds nothing pushes nothing.
import { NavigationStack } from '../../src/js/navigation_stack';
import { PAGE, createPageStack, pushPage } from '../../src/js/page_stack';
import { Handoff } from '../../src/js/stack_handoff';

const mock = vi.hoisted(() => ({ results: false, layers: [] }));
vi.mock('../../src/js/search_results_screen', () => ({
  isSearchResultsFrame: () => mock.results,
  isFullBoardListFrame: () => !mock.results
}));

vi.mock('../../src/js/stack_list_layer', () => ({
  StackListLayer: {
    capture: () => {
      const layer = { destroyed: false, fitViewport: () => true, destroy() { this.destroyed = true; } };
      mock.layers.push(layer);
      return layer;
    }
  }
}));

// The App Bar a capture reads its title from.
vi.stubGlobal('document', { querySelector: () => null });

function fakeCore() {
  const buf = Object.assign(new EventTarget(), { pageState: 2, rows: 0, cols: 80, getRowText: () => '' });
  return {
    mobile: true, buf, view: {}, conn: { isConnected: true },
    listSession: { _boardName: 'Test', listPage: () => ({}) }
  };
}

function onList() {
  mock.results = false;
  mock.layers.length = 0;
  const stack = new NavigationStack(fakeCore());
  stack.stack = pushPage(createPageStack(), { kind: PAGE.ARTICLE_LIST, board: 'Test' });
  return stack;
}

// A search from the shown list whose results land (`found`) or not.
function search(stack, found = true) {
  const captured = stack.captureSearch();
  stack.searchEnded(captured, found);
  if (found) mock.results = true;
  stack.pagePresented(PAGE.ARTICLE_LIST);
  return captured;
}

const kinds = stack => stack.stack.pages.map(page => page.kind + (page.results ? ':results' : '') + (page.layer ? '+layer' : ''));

test('results land over the list searched, which stays as their live layer', () => {
  const stack = onList();
  const captured = stack.captureSearch();
  expect(captured).toMatchObject({ kind: PAGE.ARTICLE_LIST, board: 'Test', search: true });
  // Nothing is pushed before the results are verified.
  stack.pagePresented(PAGE.ARTICLE_LIST);
  expect(kinds(stack)).toEqual(['articleList']);
  stack.searchEnded(captured, true);
  mock.results = true;
  expect(stack.searchLanding()).toBe(captured);
  stack.pagePresented(PAGE.ARTICLE_LIST);
  expect(kinds(stack)).toEqual(['articleList+layer', 'articleList:results']);
  expect(stack.revealable()).toBe(mock.layers[0]);
  expect(stack.pending).toBeNull();
});

test('an added condition stacks its results over the previous results', () => {
  const stack = onList();
  search(stack);
  search(stack);
  expect(kinds(stack)).toEqual(['articleList+layer', 'articleList:results+layer', 'articleList:results']);
  expect(stack.revealable()).toBe(mock.layers[1]);
  expect(mock.layers.some(layer => layer.destroyed)).toBe(false);
});

test.each([['finds nothing', false], ['is refused or fails', null]])('a search that %s pushes nothing', (_, found) => {
  const stack = onList();
  const captured = stack.captureSearch();
  stack.searchEnded(captured, found);
  stack.pagePresented(PAGE.ARTICLE_LIST);
  expect(kinds(stack)).toEqual(['articleList']);
  expect(stack.pending).toBeNull();
  expect(mock.layers[0].destroyed).toBe(true);
  expect(stack.revealable()).toBeNull();
});

test('a list that does not show results when the search lands pushes nothing', () => {
  const stack = onList();
  const captured = stack.captureSearch();
  stack.searchEnded(captured, true);
  expect(stack.searchLanding()).toBeNull();
  stack.pagePresented(PAGE.ARTICLE_LIST);
  expect(kinds(stack)).toEqual(['articleList']);
  expect(mock.layers[0].destroyed).toBe(true);
});

test('a search ending after another capture leaves that capture alone', () => {
  const stack = onList();
  const first = stack.captureSearch();
  const second = stack.captureSearch();
  stack.searchEnded(first, false);
  expect(stack.pending).toBe(second);
});

test('no list is captured while Back is answered, nor off the phone', () => {
  const stack = onList();
  stack.handoff = {};
  expect(stack.captureSearch()).toBeNull();
  stack.handoff = null;
  stack.core.mobile = false;
  expect(stack.captureSearch()).toBeNull();
  expect(mock.layers).toHaveLength(0);
});

test('a condition added to shortcut search results stacks over them like over any results', () => {
  const stack = onList();
  let pages = pushPage(pushPage(createPageStack(), { kind: PAGE.HOME }, { fromBelow: true }),
    { kind: PAGE.ARTICLE_LIST, board: 'Test' }, { fromBelow: true });
  pages = pushPage(pages, { kind: PAGE.ARTICLE_LIST, board: 'Test', results: true }, { fromBelow: true });
  pages = pushPage(pages, { kind: PAGE.ARTICLE, board: 'Test', id: 'A' }, { fromBelow: true });
  stack.stack = pushPage(pages, { kind: PAGE.ARTICLE_LIST, board: 'Test', results: true }, { fromBelow: true });
  mock.results = true;
  search(stack);
  expect(kinds(stack).map(kind => kind.replace('+layer', ''))).toEqual(
    ['home', 'articleList', 'articleList:results', 'article', 'articleList:results', 'articleList:results']);
  expect(stack.revealable()).toBe(mock.layers[0]);
});

test('entering or leaving the digest drops every search page above the board list', () => {
  const stack = onList();
  search(stack);
  search(stack);
  stack.leaveSearchPages('Test');
  expect(kinds(stack)).toEqual(['articleList']);
  expect(mock.layers.every(layer => layer.destroyed)).toBe(true);
});

test('a search that kept no list ends without a page', () => {
  const stack = onList();
  stack.searchEnded(null, true);
  expect(stack.pending).toBeNull();
  expect(kinds(stack)).toEqual(['articleList']);
});

// Back from the second results reveals the first; a quick Back from those
// reveals the full list before PTT answers the first. PTT's one Left leaves
// every condition (read.c#read_cmd_quit), so it covers the later Back.
describe('Backs from conditions made while PTT answers the first', () => {
  const layer = () => ({ el: new EventTarget(), show: vi.fn() });
  function quickBacks(board = 'Test') {
    const results = layer();
    const full = layer();
    const core = fakeCore();
    const handoff = new Handoff(core, { page: { kind: PAGE.ARTICLE_LIST, board: 'Test', results: true }, layer: results },
      { level: PAGE.ARTICLE_LIST, board: 'Test' });
    handoff.backTo({ kind: PAGE.ARTICLE_LIST, board }, { page: { kind: PAGE.ARTICLE_LIST, board }, layer: full });
    return { handoff, full };
  }

  test('PTT showing the full list lands them on the last layer, with no further Left', () => {
    const { handoff, full } = quickBacks();
    mock.results = false;
    handoff.coverListLegs('Test');
    expect(handoff.legs).toEqual([]);
    expect(handoff.results).toBe(false);
    expect(handoff.keptListLayer('Test')).toBe(full);
    handoff.cleanup();
  });

  test('a list that proves no full list, or another board, leaves them to be followed', () => {
    let { handoff } = quickBacks();
    mock.results = true;
    handoff.coverListLegs('Test');
    expect(handoff.legs).toHaveLength(1);
    expect(handoff.keptListLayer('Test')).toBeNull();
    handoff.cleanup();
    ({ handoff } = quickBacks('Other'));
    mock.results = false;
    handoff.coverListLegs('Test');
    expect(handoff.legs).toHaveLength(1);
    handoff.cleanup();
  });
});
