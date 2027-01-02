import {
  createPageStack, pushPage, popPage, revealTarget, withLayer, handoffStep, HANDOFF_IDLE_MS, HANDOFF_TIMEOUT_MS, HANDOFF_REACH_POLL_MS,
  backPastRevealed, spendsLayer, pageShown, withAddress, withArticleCode, PAGE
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

  // The mailbox list opened from the inbox (#325) reveals the page it was
  // opened from by the route kept on it; a list without that route does not.
  test.each([['article', aidJumpBack], ['articleList', boardJumpBack]])(
    'reveals the %s the mailbox list was opened from', (kind, jumpBack) => {
      const lower = { kind, board: 'C_Chat', layer: true, jumpBack };
      const stack = pushPage(pushPage(createPageStack(), lower), list('【郵件選單】'), { fromBelow: true });
      expect(revealTarget(stack)).toEqual(withAddress(lower));
      const plain = pushPage(pushPage(createPageStack(), { kind, board: 'C_Chat', layer: true }), list('【郵件選單】'), { fromBelow: true });
      expect(revealTarget(plain)).toBeNull();
    }
  );

  test('another board\'s list over a page with a route back reveals nothing', () => {
    const lower = { kind: 'articleList', board: 'C_Chat', layer: true, jumpBack: boardJumpBack };
    const stack = pushPage(pushPage(createPageStack(), lower), list('Gossiping'), { fromBelow: true });
    expect(revealTarget(stack)).toBeNull();
  });

  // #461: a jump by code that found no article stops on its board's list.
  test.each([['article', aidJumpBack], ['articleList', boardJumpBack]])(
    'the list a jump by code stopped on reveals the %s it was jumped to from', (kind, jumpBack) => {
      const lower = { kind, board: 'C_Chat', layer: true, jumpBack };
      const stack = pushPage(pushPage(createPageStack(), lower), list('Gossiping', { jumped: true }), { fromBelow: true });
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

// PTT's own key (a same-thread move, the previous or next article, reading on)
// puts another article in place of the one shown (#587).
describe('an article shown in place of the top one', () => {
  const opened = (board, id, extra) => ({ kind: 'article', board, id, ...extra });
  const jumpBack = { kind: 'aid', board: 'C_Chat', aid: '1gIeu-3A' };
  const below = {
    'its list': { kind: 'articleList', board: 'C_Chat' },
    'a list of another board': { kind: 'articleList', board: 'Gossiping', jumpBack },
    'search results': { kind: 'articleList', board: 'C_Chat', results: true },
    'an article': opened('C_Chat', 'A', { jumpBack }),
    'an article of another board': opened('Gossiping', 'A', { jumpBack }),
    'a page the app holds': { kind: 'localPage', doc: 'polls', board: 'C_Chat', rest: 'articleList', jumpBack },
    'a digest item': opened('C_Chat', 'B', { jumpBack: { kind: 'gem', board: 'C_Chat' } }),
    'the main view': { kind: 'home', board: 'C_Chat' }
  };
  const over = (page, top = opened('C_Chat', 'B')) =>
    pushPage(withLayer(pushPage(createPageStack(), page)), top, { fromBelow: true });

  test.each(Object.entries(below))('keeps %s right below', (_name, page) => {
    const stack = over(page);
    const { stack: after, kept } = pageShown(stack, opened('C_Chat', 'C'), { inPlace: true });
    expect(kept).toBe(1);
    expect(after.pages).toEqual([stack.pages[0], withAddress(opened('C_Chat', 'C'))]);
    expect(revealTarget(after)).toBe(stack.pages[0]);
  });

  test('keeps every page below, and the next move too', () => {
    let stack = withLayer(pushPage(createPageStack(), { kind: 'articleList', board: 'C_Chat' }));
    stack = withLayer(pushPage(stack, opened('C_Chat', 'A'), { fromBelow: true }));
    stack = pushPage(stack, opened('C_Chat', 'B'), { fromBelow: true });
    for (const id of ['C', 'D']) {
      const shown = pageShown(stack, opened('C_Chat', id), { inPlace: true });
      expect(shown.kept).toBe(2);
      stack = shown.stack;
      expect(stack.pages.map(page => page.id)).toEqual([undefined, 'A', id]);
    }
  });

  test('the page right below, landed on, is stacked again over itself', () => {
    const stack = over(below['an article']);
    const { stack: after, kept } = pageShown(stack, opened('C_Chat', 'A'), { inPlace: true });
    expect(kept).toBe(1);
    expect(after.pages.map(page => page.id)).toEqual(['A', 'A']);
    expect(revealTarget(after)).toBe(stack.pages[0]);
  });

  test('without it, an article over an article still starts a new base', () => {
    const { stack, kept } = pageShown(over(below['an article']), opened('C_Chat', 'C'));
    expect(kept).toBe(0);
    expect(stack.pages).toEqual([withAddress(opened('C_Chat', 'C'))]);
  });

  test('a list shown is not in place of an article', () => {
    expect(pageShown(over(below['an article']), { kind: 'articleList', board: 'C_Chat' }, { inPlace: true }).kept).toBe(0);
  });

  test('it was opened as the article it replaces was', () => {
    const shown = top => pageShown(over(below['an article'], top), opened('C_Chat', 'C'), { inPlace: true }).stack.pages[1].byCode;
    expect(shown(opened('C_Chat', 'B', { byCode: true }))).toBe(true);
    expect(shown(opened('C_Chat', 'B', { byCode: false }))).toBe(false);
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

// A board's digest (#325) is a gem directory, a list of its own: it stacks over
// the board's list it was opened from, a directory over its parent and an item
// over its directory, each revealed by Back.
describe('gem pages', () => {
  const GEM = '【精華文章】';
  test('the digest reveals its board\'s list, a directory its parent, an item its directory', () => {
    const board = list('C_Chat');
    let stack = pushPage(createPageStack(), board);
    stack = pushPage(stack, list(GEM + 'C_Chat ◆ [文摘]'), { fromBelow: true });
    expect(revealTarget(stack)).toBe(stack.pages[0]);
    expect(stack.pages[0]).toEqual(withAddress(board));
    const digest = stack.pages[1];
    stack = pushPage(stack, list(GEM + 'C_Chat ◆ 收藏'), { fromBelow: true });
    expect(revealTarget(stack)).toBe(digest);
    const dir = stack.pages[2];
    stack = pushPage(stack, article('C_Chat'), { fromBelow: true });
    expect(revealTarget(stack)).toBe(dir);
  });

  test('a digest over another board\'s list, or an item over a plain list of another board, reveals nothing', () => {
    let stack = pushPage(createPageStack(), list('Gossiping'));
    stack = pushPage(stack, list(GEM + 'C_Chat ◆ [文摘]'), { fromBelow: true });
    expect(revealTarget(stack)).toBeNull();
    let other = pushPage(createPageStack(), list(GEM + 'C_Chat ◆ [文摘]'));
    other = pushPage(other, list('C_Chat'), { fromBelow: true });
    expect(revealTarget(other)).toBeNull();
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

// A page the app holds itself (#546): PTT rests on the page it was opened from,
// and only that one has an address.
describe('a page the app holds itself', () => {
  const polls = board => ({ kind: PAGE.LOCAL, doc: 'polls', board });
  const over = (below, page) => pushPage(withLayer(pushPage(createPageStack(), below)), page, { fromBelow: true });

  test.each([
    ['the full list', list('C_Chat')],
    ['search results', list('C_Chat', { results: true })]
  ])('Back from it reveals %s it was opened from', (_name, below) => {
    const stack = over(below, polls('c_chat'));
    expect(popPage(stack).revealed).toMatchObject(below);
  });

  test('its address is that of the list PTT rests on, also over search results', () => {
    const stack = over(list('C_Chat', { results: true }), polls('C_Chat'));
    expect(stack.pages[1].address).toEqual({ kind: 'articleList', board: 'C_Chat', anchor: null, list: 'full' });
  });

  test('Back from an article opened from it by its code reveals it, on its board and on another', () => {
    for (const board of ['C_Chat', 'Gossiping']) {
      let stack = over(list('C_Chat'), { ...polls('C_Chat'), jumpBack: { kind: 'board', board: 'C_Chat' } });
      stack = pushPage(withLayer(stack), { ...article(board), id: 'A', aid: '1gIeu-3A' }, { fromBelow: true });
      expect(popPage(stack).revealed).toMatchObject({ kind: PAGE.LOCAL, doc: 'polls', board: 'C_Chat' });
      // No article was opened from the list's own rows.
      expect(stack.pages[0].address.anchor).toBeNull();
    }
  });

  test('two in one stack are pages of their own', () => {
    let stack = over(list('C_Chat'), { ...polls('C_Chat'), jumpBack: { kind: 'board', board: 'C_Chat' } });
    stack = pushPage(withLayer(stack), { ...article('Gossiping'), id: 'A' }, { fromBelow: true });
    stack = pushPage(withLayer(stack), list('Gossiping'), { fromBelow: true });
    stack = pushPage(withLayer(stack), polls('Gossiping'), { fromBelow: true });
    expect(revealTarget(stack)).toMatchObject({ kind: 'articleList', board: 'Gossiping' });
    expect(stack.pages.filter(page => page.kind === PAGE.LOCAL).map(page => page.board)).toEqual(['C_Chat', 'Gossiping']);
  });

  test('its list reached without a handoff is the real page again', () => {
    const { stack, kept } = pageShown(over(list('C_Chat'), polls('C_Chat')), { kind: 'articleList', board: 'C_Chat' });
    expect(stack.pages).toHaveLength(1);
    expect(kept).toBe(0);
  });
});
