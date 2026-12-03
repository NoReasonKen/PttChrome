// Page addresses (GLOSSARY "Page address", #52, ADR 0003): the facts about a
// page that stay true while PTT's data changes, enough to bring PTT back to
// that page from anywhere. Never a row number: rows shift when articles are
// posted or deleted, and a search numbers its results in a space of its own.
//
// Pure values. page_route.js brings PTT to an address; the page stack records
// the address of every page it stacks (page_stack.pushPage).
//
// Kinds covered so far, named like the stacked pages they address:
//   { kind: 'home' }                                the home dashboard (PTT's main menu)
//   { kind: 'articleList', board, anchor, list }    a board's article list: `anchor`
//                                                   is an article code that places the
//                                                   reading position and selection,
//                                                   or null; `list` is 'full' (the
//                                                   board's full list)
//   { kind: 'article', board, aid }                 an article, by its board and code
// Any other page has no address yet (null): it can still be shown from its
// live layer, but PTT cannot be brought there.
import { BOARD_RE, isAidc } from './aid_codec';
import { sameBoard } from './screen_titles';

export const ADDRESS = Object.freeze({ HOME: 'home', ARTICLE_LIST: 'articleList', ARTICLE: 'article' });

const HOME_ADDRESS = Object.freeze({ kind: ADDRESS.HOME });

export function homeAddress() {
  return HOME_ADDRESS;
}

// A board's full article list, or null for anything that is not a board name
// (the mail list's and the user list's keys, an omitted title).
export function articleListAddress(board, anchor = null) {
  if (typeof board !== 'string' || !BOARD_RE.test(board)) return null;
  return Object.freeze({ kind: ADDRESS.ARTICLE_LIST, board, anchor: isAidc(anchor) ? anchor : null, list: 'full' });
}

export function articleAddress(board, aid) {
  if (typeof board !== 'string' || !BOARD_RE.test(board) || !isAidc(aid)) return null;
  return Object.freeze({ kind: ADDRESS.ARTICLE, board, aid });
}

// Whether two addresses name the same page. Board names compare as PTT
// compares them, ignoring case; a list's anchor places its position and is
// not part of which page it is.
export function sameAddress(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === ADDRESS.HOME) return true;
  if (!sameBoard(a.board, b.board)) return false;
  return a.kind === ADDRESS.ARTICLE ? a.aid === b.aid : a.list === b.list;
}

// The address of a stacked page (page_stack.js: { kind, board, results?,
// digest?, aid?, anchor? }), or null when the page has none yet. A full list's
// anchor is the article last opened from it. Search results and a board's
// digest are not covered by this slice; a board list's path is not either.
export function pageAddress(page) {
  if (!page) return null;
  switch (page.kind) {
    case ADDRESS.HOME:
      return homeAddress();
    case ADDRESS.ARTICLE_LIST:
      return page.results || page.digest ? null : articleListAddress(page.board, page.anchor || null);
    case ADDRESS.ARTICLE:
      return articleAddress(page.board, page.aid);
    default:
      return null;
  }
}
