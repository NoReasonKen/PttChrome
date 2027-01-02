// The stacked pages of mobile easy reading (#25): the ordered pages from the
// stack base to the current page. Pure state; the owner holds the live layers
// and PTT stays the authority for what is really on screen.
//
// A page is { kind, board, layer }: the kind of page, the board it shows (for
// a board list, the board its selected row opens), and whether a live layer of
// it exists underneath. A board list opened from a board list's row has that
// row as its `folder`. An article list that shows
// search results has `results`: over the list it was searched from when a list
// search pushed it (#303), or over the source article of a shortcut search; an
// article has its `id` when known, and its article code `aid` when PTT proved
// it. A page the app holds by itself (#546, local_page.js) is LOCAL: `doc` says
// what it shows, and PTT rests on another page meanwhile, of kind `rest`.
//
// Every stacked page records its page `address` (page_address.js, #353): the
// facts that bring PTT back to it from anywhere, or null for a page this
// slice cannot address yet (board lists, search results, the digest, an
// article whose code is unknown).
import { MAIL_LIST_KEY, gemBoardOfKey, isGemListKey, sameBoard } from './screen_titles';
import { pageAddress } from './page_address';

// The kinds of stacked page. A layer's element carries its kind as
// data-stack-layer.
export const PAGE = Object.freeze({
  ARTICLE: 'article', ARTICLE_LIST: 'articleList', BOARD_LIST: 'boardList', HOME: 'home', LOCAL: 'localPage'
});

// The way back of a page left for the mailbox with none of its own (#325):
// Back reveals the page and PTT is not brought there (NavigationStack.begin,
// Handoff.sendFollow).
export const NO_ROUTE_BACK = Object.freeze({ kind: 'none' });

// The page with its address recorded.
export function withAddress(page) {
  return { ...page, address: pageAddress(page) };
}

export function createPageStack() {
  return { pages: [] };
}

// A full article list's anchor is the article opened from it, once its code
// is known (page_address.js): its address puts PTT's selection back on it.
function anchoredBelow(pages) {
  const n = pages.length;
  const top = pages[n - 1];
  const below = pages[n - 2];
  if (top?.kind !== PAGE.ARTICLE || !top.aid || below?.kind !== PAGE.ARTICLE_LIST || below.results || below.digest ||
      !sameBoard(below.board, top.board) || below.anchor === top.aid) return pages;
  return [...pages.slice(0, n - 2), withAddress({ ...below, anchor: top.aid }), top];
}

// A verified entry. `fromBelow`: opened from the current page (an article
// opened by its code from an article on its board too, #281); anything else
// (search, an article code elsewhere, link, resume, board jump) starts a new
// base.
export function pushPage(stack, page, { fromBelow = false } = {}) {
  if (!fromBelow) return { pages: [withAddress(page)] };
  return { pages: anchoredBelow([...stack.pages, withAddress(page)]) };
}

// The current page's code, proved after it was stacked (#353): its address,
// and the anchor of the list it was opened from.
export function withArticleCode(stack, aid) {
  const n = stack.pages.length;
  const top = stack.pages[n - 1];
  if (top?.kind !== PAGE.ARTICLE || !aid || top.aid === aid) return stack;
  return { ...stack, pages: anchoredBelow([...stack.pages.slice(0, -1), withAddress({ ...top, aid })]) };
}

const samePage = (a, b) => a.kind === b.kind && sameBoard(a.board, b.board) &&
  !!a.results === !!b.results && (a.kind !== PAGE.ARTICLE || a.id === b.id) && a.doc === b.doc;

// A page shown outside a handoff and not opened from the current page (#35).
// The stack keeps only what is still the way back from it; anything else
// starts a new base. Returns the stack and how many lower pages keep their
// live layers (`kept`). `inPlace`: the reader's own key put this article in the
// place of the one shown (a same-thread move, the previous or next article,
// reading on past its end, #587): every page below stays the way back,
// whatever its kind, the page right below also when it is that very article.
export function pageShown(stack, shown, { inPlace = false } = {}) {
  const n = stack.pages.length;
  const top = stack.pages[n - 1];
  if (top && samePage(top, shown)) return { stack, kept: n };
  const replaces = top?.kind === PAGE.ARTICLE && shown.kind === PAGE.ARTICLE;
  // It was opened as the article it replaces was (`byCode`,
  // NavigationStack.articleOpened).
  const replaced = () => {
    const page = top.byCode === undefined ? shown : { ...shown, byCode: top.byCode };
    return { stack: { ...stack, pages: anchoredBelow([...stack.pages.slice(0, n - 1), withAddress(page)]) }, kept: n - 1 };
  };
  if (replaces && inPlace) return replaced();
  const below = stack.pages[n - 2];
  // The lower page, reached without a handoff (its layer was released, or the
  // reader went back some other way): it is the real page again.
  if (below && samePage(below, shown)) {
    const pages = [...stack.pages.slice(0, n - 2), { ...below, layer: false }];
    return { stack: { ...stack, pages }, kept: n - 2 };
  }
  // A gem item (#325) names its post's board under a directory of its own.
  const fromList = replaces && below?.kind === PAGE.ARTICLE_LIST &&
    sameBoard(top.board, shown.board) && (sameBoard(below.board, shown.board) || isGemListKey(below.board));
  // Another article in place of the current one (the next one, a thread
  // move): PTT's selection in the list moved to it. The list keeps its layer
  // as the reader left it, its selection still on the article opened from it
  // (#123), as a tab the reader returns to; PTT's selection is moved back on
  // Back.
  if (fromList) return replaced();
  return { stack: pushPage(createPageStack(), shown), kept: 0 };
}

// The current page is about to open something: a live layer of it is kept.
export function withLayer(stack) {
  const n = stack.pages.length;
  if (!n) return stack;
  return { ...stack, pages: [...stack.pages.slice(0, -1), { ...stack.pages[n - 1], layer: true }] };
}

// Back: the lower page becomes the current, real page, so its layer is spent.
export function popPage(stack) {
  const pages = stack.pages.slice(0, -1);
  const n = pages.length;
  if (n) {
    const { jumpBack, ...current } = pages[n - 1];
    pages[n - 1] = { ...current, layer: false };
  }
  return { stack: { ...stack, pages }, revealed: revealTarget(stack) };
}

// A Back made while PTT still answers an earlier Back (#125). The revealed
// page is left too, so its layer is spent, and the page below it shows at once:
// its live layer, or the dark fallback without one (`revealed` null). PTT
// follows the Backs in order; no Back waits for a swap. Null when nothing is
// known below the revealed page.
export function backPastRevealed(stack) {
  if (stack.pages.length < 3) return null;
  const left = popPage(stack).stack;
  return { stack: left, revealed: revealTarget(left) };
}

// What a reader can do on a page shown from its live layer, and whether it
// spends the layer: asking PTT for the page's data anew does, and the layer's
// pending work is dropped; using the page as it is does not. Leaving the page
// by Back spends it too (popPage).
const SPENDS_LAYER = {
  refresh: true, markRead: true, jumpBeyondRows: true, nativePassthrough: true,
  loadMoreRows: false, openEntry: false, inPlaceKey: false
};

export function spendsLayer(action) {
  if (!(action in SPENDS_LAYER)) throw new Error('unknown page action: ' + action);
  return SPENDS_LAYER[action];
}

// The lower page that Back may reveal: it has a live layer and is the page the
// current one was opened from. Back from search results follows search
// backtracking to the article the search started from (#49), or returns to the
// article list the search was made from, the board's full list or the results
// a condition was added to (#303); over any other page (the dashboard or a
// board list the board was opened from) they reveal nothing. An article opened
// by its code (#281) and the mailbox list opened from the inbox (#325) reveal
// the page they were jumped to from, by the route kept on it (jumpBack), and
// so does the board's list a jump by code stopped on when its article was not
// there (#461, `jumped`).
export function revealTarget(stack) {
  const n = stack.pages.length;
  if (n < 2) return null;
  const current = stack.pages[n - 1];
  const below = stack.pages[n - 2];
  if (current.results && below.kind !== PAGE.ARTICLE && below.kind !== PAGE.ARTICLE_LIST) return null;
  // A board list opened from a board list names the row it was opened from.
  const opened = current.kind === PAGE.BOARD_LIST ? current.folder : current.board;
  const jumpedTo = current.kind === PAGE.ARTICLE || !!current.jumped || sameBoard(current.board, MAIL_LIST_KEY);
  return below.layer && (sameBoard(below.board, opened) || (jumpedTo && below.jumpBack) || gemOpened(current, below))
    ? below : null;
}

// A gem page (#325) over the page it was opened from: the board's digest over
// its list, a directory over its parent, both gem directories of the board,
// and an item over its directory, which names its post's board instead.
function gemOpened(current, below) {
  if (below.kind !== PAGE.ARTICLE_LIST) return false;
  if (current.kind === PAGE.ARTICLE) return isGemListKey(below.board);
  if (current.kind !== PAGE.ARTICLE_LIST || !isGemListKey(current.board)) return false;
  return sameBoard(gemBoardOfKey(current.board), isGemListKey(below.board) ? gemBoardOfKey(below.board) : below.board);
}

// The reader is idle when no finger is down and nothing has scrolled
// (momentum included) for this long. Swapping the element under a finger would
// end its touch sequence and stop momentum.
export const HANDOFF_IDLE_MS = 150;
// A reply that never arrives ends the handoff after this long. The timeout
// stops counting once the real page is presented.
export const HANDOFF_TIMEOUT_MS = 5000;
// How often a presented page that has not reached the revealed position yet
// is checked again.
export const HANDOFF_REACH_POLL_MS = 50;

// What a handoff does next: 'wait' (and recheck after `ms`), 'swap' the real
// page in, or 'timeout'. Times are performance.now() values. `reached`: the
// real page holds the revealed reading position, as a reopened article does
// once easy reading has paged that far (#83); it swaps without, after the
// timeout.
export function handoffStep({ sentAt, presentedAt, touches, lastScrollAt, reached = true, now }) {
  if (presentedAt == null) {
    const left = sentAt + HANDOFF_TIMEOUT_MS - now;
    return left > 0 ? { action: 'wait', ms: left } : { action: 'timeout' };
  }
  if (touches > 0) return { action: 'wait', ms: HANDOFF_IDLE_MS };
  if (!reached && now - presentedAt < HANDOFF_TIMEOUT_MS) return { action: 'wait', ms: HANDOFF_REACH_POLL_MS };
  const quiet = now - lastScrollAt;
  return quiet >= HANDOFF_IDLE_MS ? { action: 'swap' } : { action: 'wait', ms: HANDOFF_IDLE_MS - quiet };
}
