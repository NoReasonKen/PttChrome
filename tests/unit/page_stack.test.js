import {
  createPageStack, pushPage, popPage, revealTarget, withLayer, handoffStep, HANDOFF_IDLE_MS, HANDOFF_TIMEOUT_MS, HANDOFF_REACH_POLL_MS,
  backPastRevealed, spendsLayer, pageShown, popToList, withAddress, withArticleCode
} from '../../src/js/page_stack';

const list = (board, extra) => ({ kind: 'articleList', board, layer: true, ...extra });
const article = board => ({ kind: 'article', board });
// A stack whose page at `depth` has no live layer, as a page recovered after a
// reopen has none (#345).
const withoutLayer = (stack, ...depths) => ({
  ...stack, pages: stack.pages.map((page, i) => (depths.includes(i) ? { ...page, layer: false } : page))
});

test('Back from an article reveals the article list it was opened from', () => {
  let stack = pushPage(createPageStack(), list('C_Chat'));
  stack = pushPage(stack, article('C_Chat'), { fromBelow: true });
  expect(revealTarget(stack)).toMatchObject({ kind: 'articleList', board: 'C_Chat' });
  const popped = popPage(stack);
  expect(popped.revealed).toMatchObject({ kind: 'articleList', board: 'C_Chat' });
  expect(revealTarget(popped.stack)).toBeNull();
});

test('an article reached another way starts a new base and reveals nothing', () => {
  let stack = pushPage(createPageStack(), list('C_Chat'));
  stack = pushPage(stack, article('C_Chat'));
  expect(revealTarget(stack)).toBeNull();
  expect(popPage(stack).revealed).toBeNull();
});

test('only the page the current one was opened from is revealed', () => {
  let stack = pushPage(createPageStack(), list('C_Chat'));
  stack = pushPage(stack, article('Gossiping'), { fromBelow: true });
  expect(revealTarget(stack)).toBeNull();
  let same = pushPage(createPageStack(), list('c_chat'));
  same = pushPage(same, article('C_Chat'), { fromBelow: true });
  expect(revealTarget(same)).toMatchObject({ board: 'c_chat' });
});

test('a lower page without a live layer is not revealed', () => {
  let stack = pushPage(createPageStack(), list('C_Chat', { layer: false }));
  stack = pushPage(stack, article('C_Chat'), { fromBelow: true });
  expect(revealTarget(stack)).toBeNull();
});

describe('verified jump-back anchors', () => {
  const aidJumpBack = { kind: 'aid', board: 'C_Chat', aid: '1gIeu-3A' };
  const boardJumpBack = { kind: 'board', board: 'C_Chat' };

  test.each([['article', aidJumpBack], ['articleList', boardJumpBack]])(
    'reveals the source %s underneath an article on another board', (kind, jumpBack) => {
      const lower = { kind, board: 'C_Chat', layer: true, jumpBack };
      const stack = pushPage(pushPage(createPageStack(), lower), article('Gossiping'), { fromBelow: true });
      expect(revealTarget(stack)).toEqual(withAddress(lower));
    }
  );

  test('spends the revealed page jump-back anchor on Back', () => {
    const lower = { ...article('C_Chat'), layer: true, jumpBack: aidJumpBack };
    const stack = pushPage(pushPage(createPageStack(), lower), article('Gossiping'), { fromBelow: true });
    const popped = popPage(stack);
    expect(popped.stack.pages[0]).not.toHaveProperty('jumpBack');
  });

  test('a rapid Back preserves the earlier lower page jump-back anchor', () => {
    const earlierLower = { ...article('C_Chat'), layer: true, jumpBack: aidJumpBack };
    const laterLower = { ...article('Gossiping'), layer: true, jumpBack: { ...aidJumpBack, board: 'Gossiping' } };
    const stack = pushPage(
      pushPage(pushPage(createPageStack(), earlierLower), laterLower, { fromBelow: true }),
      article('Baseball'),
      { fromBelow: true }
    );
    const queued = backPastRevealed(stack);
    expect(queued.stack.pages[0]).toHaveProperty('jumpBack', aidJumpBack);
  });
});

test('each Back reveals the next lower page, and a revealed page\'s layer is spent', () => {
  let stack = withLayer(pushPage(createPageStack(), { kind: 'home', board: 'C_Chat' }));
  stack = withLayer(pushPage(stack, { kind: 'articleList', board: 'C_Chat' }, { fromBelow: true }));
  stack = pushPage(stack, article('C_Chat'), { fromBelow: true });
  const fromArticle = popPage(stack);
  expect(fromArticle.revealed).toMatchObject({ kind: 'articleList' });
  expect(revealTarget(fromArticle.stack)).toMatchObject({ kind: 'home', board: 'C_Chat' });
  // The list is now the real page: another article needs a fresh layer of it.
  const reopened = pushPage(fromArticle.stack, article('C_Chat'), { fromBelow: true });
  expect(revealTarget(reopened)).toBeNull();
  expect(revealTarget(pushPage(withLayer(fromArticle.stack), article('C_Chat'), { fromBelow: true })))
    .toMatchObject({ kind: 'articleList' });
});

test('a board list opened from a board list\'s row reveals that list, whichever row it opens since', () => {
  const parent = { kind: 'boardList', board: 'OtherBBS', layer: true };
  let stack = pushPage(pushPage(createPageStack(), parent), { kind: 'boardList', board: 'OtherBBS', folder: 'OtherBBS' },
    { fromBelow: true });
  expect(revealTarget(stack)).toMatchObject({ kind: 'boardList', board: 'OtherBBS' });
  // The group's list selected another row, as before opening a board from it.
  stack = { pages: [parent, { kind: 'boardList', board: 'FPGinPTT', folder: 'OtherBBS' }] };
  expect(revealTarget(stack)).toMatchObject({ kind: 'boardList', board: 'OtherBBS' });
  stack = { pages: [parent, { kind: 'boardList', board: 'FPGinPTT', folder: 'Announce' }] };
  expect(revealTarget(stack)).toBeNull();
});

// The dashboard → board → article route, each page kept alive under the next.
const homeListArticle = () => {
  let stack = withLayer(pushPage(createPageStack(), { kind: 'home', board: 'C_Chat' }));
  stack = withLayer(pushPage(stack, { kind: 'articleList', board: 'C_Chat' }, { fromBelow: true }));
  return pushPage(stack, article('C_Chat'), { fromBelow: true });
};

// Rapid Backs (#125): a Back made while PTT still answers an earlier one
// reveals the next lower page at once; there is no queue of Backs waiting for
// each swap, since PTT follows the Backs in order.
describe('Back while PTT still answers an earlier Back', () => {
  test('reveals the page below the revealed one at once, and the revealed page\'s layer is spent', () => {
    const next = backPastRevealed(homeListArticle());
    expect(next.revealed).toMatchObject({ kind: 'home', board: 'C_Chat' });
    expect(next.stack.pages.map(page => [page.kind, !!page.layer])).toEqual([['home', true], ['articleList', false]]);
    // The swap that ends the Backs pops the page PTT left last.
    expect(popPage(next.stack).stack.pages.map(page => page.kind)).toEqual(['home']);
  });

  test('a third quick Back has nothing below the bottom page to reveal', () => {
    expect(backPastRevealed(backPastRevealed(homeListArticle()).stack)).toBeNull();
  });

  test('a page below without a live layer is followed to without a reveal', () => {
    const stack = withoutLayer(homeListArticle(), 0);
    const next = backPastRevealed(stack);
    expect(next.revealed).toBeNull();
    expect(next.stack.pages.map(page => page.kind)).toEqual(['home', 'articleList']);
  });

  test('a revealed stack base has nothing below to follow to', () => {
    let stack = withLayer(pushPage(createPageStack(), list('C_Chat')));
    stack = pushPage(stack, article('C_Chat'), { fromBelow: true });
    expect(backPastRevealed(stack)).toBeNull();
  });
});

// Which actions spend the live layer of the page shown from it (#119, #125):
// asking PTT for the page's data anew does; using the page as it is does not.
describe('a page shown from its live layer', () => {
  test.each(['refresh', 'markRead', 'jumpBeyondRows', 'nativePassthrough'])('is spent by %s', action => {
    expect(spendsLayer(action)).toBe(true);
  });

  test.each(['loadMoreRows', 'openEntry', 'inPlaceKey'])('is not spent by %s', action => {
    expect(spendsLayer(action)).toBe(false);
  });
});

describe('search results', () => {
  const opened = (board, id) => ({ kind: 'article', board, id });
  const results = { kind: 'articleList', board: 'C_Chat', results: true };

  test('reveal the article an article shortcut search started from', () => {
    const source = withLayer(pushPage(withLayer(pushPage(createPageStack(), list('C_Chat'))), opened('C_Chat', 'A'), { fromBelow: true }));
    const stack = pushPage(source, results, { fromBelow: true });
    expect(revealTarget(stack)).toMatchObject({ kind: 'article', id: 'A' });
    expect(revealTarget(popPage(stack).stack)).toMatchObject({ kind: 'articleList' });
  });

  test('reveal nothing over the page a list search was opened from', () => {
    // Back from results returns to the board's full list, not to the page
    // the board was opened from.
    const home = withLayer(pushPage(createPageStack(), { kind: 'home', board: 'C_Chat' }));
    expect(revealTarget(pushPage(home, results, { fromBelow: true }))).toBeNull();
  });

  // #303: a list search pushes its results over the list it was made from,
  // and an added condition pushes more results over those.
  test('reveal the article list a list search was made from, one condition per Back', () => {
    const full = pushPage(createPageStack(), list('C_Chat'));
    const first = pushPage(full, results, { fromBelow: true });
    expect(revealTarget(first)).toMatchObject({ kind: 'articleList', board: 'C_Chat' });
    expect(revealTarget(first).results).toBeUndefined();
    const added = pushPage(withLayer(first), results, { fromBelow: true });
    expect(revealTarget(added)).toMatchObject({ kind: 'articleList', results: true });
    const back = popPage(added);
    expect(back.revealed).toMatchObject({ results: true });
    expect(revealTarget(back.stack)).toMatchObject({ kind: 'articleList', board: 'C_Chat' });
    expect(revealTarget(back.stack).results).toBeUndefined();
  });

  test('reveal no list of another board under results', () => {
    const other = pushPage(createPageStack(), list('Gossiping'));
    expect(revealTarget(pushPage(other, results, { fromBelow: true }))).toBeNull();
  });
});

describe('a deep stack', () => {
  test('keeps every live layer, and Back reveals each page below at once', () => {
    // A board's list, then articles and result lists searched from them.
    let stack = withLayer(pushPage(createPageStack(), list('C_Chat')));
    for (let i = 1; i < 12; i++) {
      const page = i % 2 ? article('C_Chat') : list('C_Chat', { results: true });
      stack = pushPage(withLayer(stack), page, { fromBelow: true });
    }
    expect(stack.pages).toHaveLength(12);
    expect(stack.pages.slice(0, -1).every(page => page.layer)).toBe(true);
    for (let depth = 10; depth >= 0; depth--) {
      expect(revealTarget(stack)).toBe(stack.pages[depth]);
      stack = popPage(stack).stack;
    }
  });
});

// A page shown outside a handoff that was not opened from the current page
// (#35): the stack keeps only what is still the way back.
describe('a page shown without an open', () => {
  const opened = (board, id) => ({ kind: 'article', board, id });
  const results = board => ({ kind: 'articleList', board, results: true });
  // Dashboard → board → article A, each page kept alive under the next.
  const route = () => {
    let stack = withLayer(pushPage(createPageStack(), { kind: 'home', board: 'C_Chat' }));
    stack = withLayer(pushPage(stack, { kind: 'articleList', board: 'C_Chat' }, { fromBelow: true }));
    return pushPage(stack, opened('C_Chat', 'A'), { fromBelow: true });
  };

  test('the page the stack is already on changes nothing', () => {
    const stack = route();
    expect(pageShown(stack, opened('C_Chat', 'A'))).toEqual({ stack, kept: 3 });
  });

  test('the list of the current article, reached without a handoff, keeps the pages below it', () => {
    const { stack, kept } = pageShown(route(), { kind: 'articleList', board: 'C_Chat' });
    expect(kept).toBe(1);
    expect(stack.pages.map(page => page.kind)).toEqual(['home', 'articleList']);
    expect(revealTarget(stack)).toMatchObject({ kind: 'home' });
  });

  test('the results of a search started from the article start a new base', () => {
    const { stack, kept } = pageShown(route(), results('C_Chat'));
    expect(kept).toBe(0);
    expect(stack.pages).toEqual([withAddress(results('C_Chat'))]);
  });

  test('an article reopened over a list it was not opened from starts a new base', () => {
    // Search backtracking reopens the source article by its code while the
    // stack is on the search results.
    const onResults = pageShown(route(), results('C_Chat')).stack;
    const { stack, kept } = pageShown(onResults, opened('C_Chat', 'A'));
    expect(kept).toBe(0);
    expect(stack.pages).toEqual([withAddress(opened('C_Chat', 'A'))]);
    expect(revealTarget(stack)).toBeNull();
  });

  test('a lower page without a live layer, reached without a handoff, is where Back went', () => {
    // Search backtracking reopened the source article by its code, or
    // rebuilt the results under an article, after their layers were released.
    const source = pushPage(withLayer(route()), results('C_Chat'), { fromBelow: true });
    const reopened = pageShown(withoutLayer(source, 0, 1), opened('C_Chat', 'A'));
    expect(reopened.kept).toBe(2);
    expect(reopened.stack.pages.map(page => page.kind)).toEqual(['home', 'articleList', 'article']);
    expect(revealTarget(reopened.stack)).toBeNull();
    const nested = pushPage(withLayer(source), opened('C_Chat', 'B'), { fromBelow: true });
    const rebuilt = pageShown(withoutLayer(nested, 0, 1, 2), results('C_Chat'));
    expect(rebuilt.kept).toBe(3);
    expect(rebuilt.stack.pages.map(page => page.kind)).toEqual(['home', 'articleList', 'article', 'articleList']);
    expect(revealTarget(rebuilt.stack)).toBeNull();
  });

  test('another article in place of the current one keeps its list and the pages below it', () => {
    const { stack, kept } = pageShown(route(), opened('C_Chat', 'B'));
    expect(kept).toBe(2);
    expect(stack.pages).toEqual([...route().pages.slice(0, 2), withAddress(opened('C_Chat', 'B'))]);
    expect(revealTarget(stack)).toMatchObject({ kind: 'articleList', board: 'C_Chat' });
    expect(revealTarget(popPage(stack).stack)).toMatchObject({ kind: 'home' });
  });

  test('a list search, or leaving its results for the list, starts a new base', () => {
    const onList = popPage(route()).stack;
    const searched = pageShown(onList, results('C_Chat'));
    expect(searched).toMatchObject({ kept: 0, stack: { pages: [results('C_Chat')] } });
    expect(pageShown(searched.stack, { kind: 'articleList', board: 'C_Chat' }).kept).toBe(0);
  });

  test('a page of another board starts a new base', () => {
    expect(pageShown(route(), { kind: 'articleList', board: 'Gossiping' }).kept).toBe(0);
    expect(pageShown(route(), opened('Gossiping', 'A')).kept).toBe(0);
  });
});

describe('handoff readiness', () => {
  const at = (facts) => handoffStep({ sentAt: 0, presentedAt: null, touches: 0, lastScrollAt: -Infinity, ...facts });

  test('waits while the real page is not presented, and gives up after the timeout', () => {
    expect(at({ now: 100 })).toEqual({ action: 'wait', ms: HANDOFF_TIMEOUT_MS - 100 });
    expect(at({ now: HANDOFF_TIMEOUT_MS })).toEqual({ action: 'timeout' });
  });

  test('swaps once presented and the reader is idle', () => {
    expect(at({ presentedAt: 200, now: 200 })).toEqual({ action: 'swap' });
  });

  test('a finger down or a recent scroll defers the swap, with no timeout after presentation', () => {
    const late = HANDOFF_TIMEOUT_MS * 3;
    expect(at({ presentedAt: 200, touches: 1, now: late })).toEqual({ action: 'wait', ms: HANDOFF_IDLE_MS });
    expect(at({ presentedAt: 200, lastScrollAt: late - 40, now: late })).toEqual({ action: 'wait', ms: HANDOFF_IDLE_MS - 40 });
    expect(at({ presentedAt: 200, lastScrollAt: late - HANDOFF_IDLE_MS, now: late })).toEqual({ action: 'swap' });
  });

  test('a real page that has not reached the revealed position yet keeps the layer, for at most the timeout', () => {
    expect(at({ presentedAt: 200, reached: false, now: 300 })).toEqual({ action: 'wait', ms: HANDOFF_REACH_POLL_MS });
    expect(at({ presentedAt: 200, reached: false, now: 200 + HANDOFF_TIMEOUT_MS })).toEqual({ action: 'swap' });
    expect(at({ presentedAt: 200, reached: true, now: 300 })).toEqual({ action: 'swap' });
  });
});

// #298: entering or leaving the digest pops the searches' pages only.
const home = () => ({ kind: 'home', board: 'C_Chat', layer: true });

test('popToList keeps the board list and what is below it, and drops the search pages above', () => {
  let stack = pushPage(createPageStack(), home());
  stack = pushPage(stack, list('C_Chat'), { fromBelow: true });
  stack = pushPage(stack, article('C_Chat'), { fromBelow: true });
  stack = pushPage(stack, list('C_Chat', { results: true }), { fromBelow: true });
  stack = pushPage(stack, article('C_Chat'), { fromBelow: true });
  const popped = popToList(stack, 'c_chat');
  expect(popped.kept).toBe(1);
  expect(popped.stack.pages.map(p => p.kind)).toEqual(['home', 'articleList']);
  // The list is the real page again; the home layer is still what Back reveals.
  expect(popped.stack.pages[1].layer).toBe(false);
  expect(revealTarget(popped.stack)).toMatchObject({ kind: 'home' });
});

test('popToList: a list with nothing above it is kept as it is; results pages are not the base', () => {
  const stack = pushPage(pushPage(createPageStack(), home()), list('C_Chat'), { fromBelow: true });
  expect(popToList(stack, 'C_Chat').stack.pages).toHaveLength(2);
  const onlyResults = pushPage(createPageStack(), list('C_Chat', { results: true }));
  expect(popToList(onlyResults, 'C_Chat')).toBeNull();
});

test('popToList: no list of this board in the stack (an article base with its results) is null', () => {
  let stack = pushPage(createPageStack(), article('C_Chat'));
  stack = pushPage(stack, list('C_Chat', { results: true }), { fromBelow: true });
  expect(popToList(stack, 'C_Chat')).toBeNull();
  expect(popToList(stack, 'Other')).toBeNull();
});

// The digest (#298) is the list page in its other state (#328): the full list
// is kept under it, Back from the digest reveals that full list, and leaving
// the digest (Tab) leaves the full list as the real page.
describe('the digest over its full list', () => {
  const digested = () => {
    let stack = pushPage(createPageStack(), home());
    stack = pushPage(stack, list('C_Chat'), { fromBelow: true });
    return pushPage(stack, list('C_Chat', { digest: true, layer: false }), { fromBelow: true });
  };

  test('Back from the digest reveals the full list', () => {
    expect(revealTarget(digested())).toMatchObject({ kind: 'articleList', board: 'C_Chat' });
    expect(revealTarget(digested()).digest).toBeUndefined();
  });

  test('results searched in the digest reveal the digest, which reveals the full list', () => {
    const stack = pushPage(withLayer(digested()), list('C_Chat', { digest: true, results: true }), { fromBelow: true });
    expect(revealTarget(stack)).toMatchObject({ digest: true });
    expect(revealTarget(stack).results).toBeUndefined();
    const past = revealTarget(backPastRevealed(stack).stack);
    expect(past).toMatchObject({ kind: 'articleList', board: 'C_Chat' });
    expect(past.digest).toBeUndefined();
  });

  test('popToList drops the digest and its searches for the full list', () => {
    const stack = pushPage(withLayer(digested()), list('C_Chat', { digest: true, results: true }), { fromBelow: true });
    const popped = popToList(stack, 'C_Chat');
    expect(popped.kept).toBe(1);
    expect(popped.stack.pages.map(p => p.kind + (p.digest ? ':digest' : ''))).toEqual(['home', 'articleList']);
  });

  test('the full list shown another way is the lower page again, not the digest', () => {
    const { stack, kept } = pageShown(digested(), { kind: 'articleList', board: 'C_Chat' });
    expect(kept).toBe(1);
    expect(stack.pages.map(p => p.kind + (p.digest ? ':digest' : ''))).toEqual(['home', 'articleList']);
    // The digest shown again is the same page.
    const again = digested();
    expect(pageShown(again, { kind: 'articleList', board: 'C_Chat', digest: true })).toEqual({ stack: again, kept: 3 });
  });
});

// Every stacked page records its page address (#353): what brings PTT back
// to it from anywhere, or null for a page with none yet.
describe('stacked page addresses', () => {
  test('the dashboard, a full list and an article whose code PTT proved are addressed', () => {
    let stack = withLayer(pushPage(createPageStack(), { kind: 'home', board: 'C_Chat' }));
    stack = withLayer(pushPage(stack, { kind: 'articleList', board: 'C_Chat' }, { fromBelow: true }));
    stack = pushPage(stack, { kind: 'article', board: 'C_Chat', id: 'A', aid: '1gIeu-3A' }, { fromBelow: true });
    // The list's anchor is the article opened from it.
    expect(stack.pages.map(page => page.address)).toEqual([
      { kind: 'home' },
      { kind: 'articleList', board: 'C_Chat', anchor: '1gIeu-3A', list: 'full' },
      { kind: 'article', board: 'C_Chat', aid: '1gIeu-3A' }
    ]);
    // Back keeps the address of the page it reveals.
    expect(popPage(stack).stack.pages[1].address).toEqual({ kind: 'articleList', board: 'C_Chat', anchor: '1gIeu-3A', list: 'full' });
  });

  test("an article's code proved after it was stacked anchors the list it was opened from", () => {
    let stack = withLayer(pushPage(createPageStack(), { kind: 'articleList', board: 'C_Chat' }));
    stack = pushPage(stack, { kind: 'article', board: 'C_Chat', id: 'A' }, { fromBelow: true });
    expect(stack.pages[0].address.anchor).toBeNull();
    stack = withArticleCode(stack, '1gIeu-3B');
    expect(stack.pages.map(page => page.address)).toEqual([
      { kind: 'articleList', board: 'C_Chat', anchor: '1gIeu-3B', list: 'full' },
      { kind: 'article', board: 'C_Chat', aid: '1gIeu-3B' }
    ]);
    // Search results and another board's list keep no anchor.
    let results = withLayer(pushPage(createPageStack(), { kind: 'articleList', board: 'C_Chat', results: true }));
    results = withArticleCode(pushPage(results, { kind: 'article', board: 'C_Chat', id: 'A' }, { fromBelow: true }), '1gIeu-3B');
    expect(results.pages[0].address).toBeNull();
    let other = withLayer(pushPage(createPageStack(), { kind: 'articleList', board: 'Other' }));
    other = withArticleCode(pushPage(other, { kind: 'article', board: 'C_Chat', id: 'A' }, { fromBelow: true }), '1gIeu-3B');
    expect(other.pages[0].address.anchor).toBeNull();
  });

  test('search results, the digest, a board list and an article without its code have none yet', () => {
    for (const page of [
      { kind: 'articleList', board: 'C_Chat', results: true },
      { kind: 'articleList', board: 'C_Chat', digest: true },
      { kind: 'boardList', board: 'C_Chat', folder: 'Gossiping' },
      { kind: 'article', board: 'C_Chat', id: 'A' },
      { kind: 'articleList', board: '【信件列表】' }
    ]) expect(pushPage(createPageStack(), page).pages[0].address).toBeNull();
  });

  test('another article shown in place of the current one records its own address', () => {
    let stack = withLayer(pushPage(createPageStack(), { kind: 'articleList', board: 'C_Chat' }));
    stack = pushPage(stack, { kind: 'article', board: 'C_Chat', id: 'A' }, { fromBelow: true });
    const shown = pageShown(stack, { kind: 'article', board: 'C_Chat', id: 'B', aid: '1gIeu-3A' }).stack;
    expect(shown.pages[1].address).toEqual({ kind: 'article', board: 'C_Chat', aid: '1gIeu-3A' });
  });
});
