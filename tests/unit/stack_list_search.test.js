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
    mobile: true, buf, view: {}, conn: Object.assign(new EventTarget(), { isConnected: true }),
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

// Back from a condition reveals the results below it; when their search
// cannot run again in PTT (a same-title `S`, a re-run PTT turns down), PTT's
// full list is what the reader is shown, and the stack says so: the results
// page goes, and Back from the full list reveals the page below it.
test('results that could not be shown again give way to the full list below them', () => {
  vi.useFakeTimers();
  try {
    const stack = onList();
    const layer = () => ({ el: new EventTarget(), show: vi.fn(), hide: vi.fn(), alignReal: vi.fn(), fitViewport: () => true, destroy: vi.fn() });
    const [home, full, first] = [layer(), layer(), layer()];
    stack.stack = { pages: [
      { kind: PAGE.HOME, board: 'Test', layer: true }, { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: true },
      { kind: PAGE.ARTICLE_LIST, board: 'Test', results: true, layer: true },
      { kind: PAGE.ARTICLE_LIST, board: 'Test', results: true }
    ] };
    stack.captured = [{ kind: PAGE.HOME, board: 'Test', layer: home }, { kind: PAGE.ARTICLE_LIST, board: 'Test', layer: full },
      { kind: PAGE.ARTICLE_LIST, board: 'Test', results: true, layer: first }];
    stack.core.listSession.state = 'active';
    expect(stack.begin({ level: PAGE.ARTICLE_LIST, send: () => true, finish: () => {}, cancel: () => {} })).toBe(true);
    expect(stack.handoff.layer).toBe(first);
    // PTT shows the full list: the results' search did not run again.
    mock.results = false;
    stack.pagePresented(PAGE.ARTICLE_LIST);
    vi.runAllTimers();
    expect(stack.handoff).toBeNull();
    expect(kinds(stack)).toEqual(['home+layer', 'articleList']);
    expect(full.destroy).toHaveBeenCalled();
    expect(stack.revealable()).toBe(home);
  } finally {
    vi.useRealTimers();
  }
});

// PTT's digest is a directory of the gem area (#325): Tab from results opens
// it over them, and Back from it shows them again.
test('the digest opened from results stacks over them, which stay as its live layer', () => {
  const stack = onList();
  search(stack);
  const captured = stack.captureDigest();
  expect(captured).toMatchObject({ kind: PAGE.ARTICLE_LIST, board: 'Test', results: true });
  stack.gemEntered(captured);
  mock.results = false;
  stack.core.listSession._boardName = '【精華文章】Test ◆ [文摘]';
  stack.pagePresented(PAGE.ARTICLE_LIST);
  expect(kinds(stack)).toEqual(['articleList+layer', 'articleList:results+layer', 'articleList']);
  expect(stack.revealable()).toBe(mock.layers[1]);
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

// A gem directory (#325) is a list of its own key over its parent: the
// directory presenting itself again while Back leaves it is not PTT's answer.
test('Back from a gem directory waits through the directory presenting itself again', () => {
  const DIGEST = '【精華文章】Test ◆ [文摘]';
  const DIR = '【精華文章】Test ◆ 收藏';
  const core = fakeCore();
  core.listSession = { _boardName: DIR, state: 'active', listPage: () => ({}) };
  const end = vi.fn();
  const handoff = new Handoff(core, { page: { kind: PAGE.ARTICLE_LIST, board: DIGEST }, layer: { el: new EventTarget(), show: vi.fn() } },
    { level: PAGE.ARTICLE_LIST, board: DIGEST, left: DIR, end });
  handoff.pagePresented(PAGE.ARTICLE_LIST);
  expect(end).not.toHaveBeenCalled();
  core.listSession._boardName = '【精華文章】Other ◆ 收藏';
  handoff.pagePresented(PAGE.ARTICLE_LIST);
  expect(end).toHaveBeenCalledWith('unexpected');
  handoff.cleanup();
});
