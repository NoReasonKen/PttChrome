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
//   { kind: 'digest', board, path, item, hints }    a board's digest (#325, #350): a
//                                                   directory of its gem area, reached
//                                                   from the digest's root by `path`,
//                                                   the titles of the directories
//                                                   opened on the way; `item`, the
//                                                   title of an item read there, or
//                                                   null for the directory itself;
//                                                   `hints`, the numbers the rows had
//                                                   ({ path: [num|null…], item }): where
//                                                   to look first, never which row it is
// Any other page has no address yet (null): it can still be shown from its
// live layer, but PTT cannot be brought there.
import { BOARD_RE, isAidc } from './aid_codec';
import { sameBoard } from './screen_titles';

export const ADDRESS = Object.freeze({ HOME: 'home', ARTICLE_LIST: 'articleList', ARTICLE: 'article', DIGEST: 'digest' });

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

// A board's digest, a directory in it, or an item read there; null when a
// title is missing. A title is the row's, as gem_list.parseGemListRow reads it
// (without PTT's ◆/◇ mark). A hint that is no row number is dropped.
export function digestAddress(board, path = [], item = null, hints = {}) {
  if (typeof board !== 'string' || !BOARD_RE.test(board) || !Array.isArray(path)) return null;
  const title = t => typeof t === 'string' && t.trim() !== '';
  if (!path.every(title) || (item != null && !title(item))) return null;
  const num = n => (Number.isSafeInteger(n) && n > 0 ? n : null);
  const pathHints = Array.isArray(hints?.path) ? hints.path : [];
  return Object.freeze({
    kind: ADDRESS.DIGEST,
    board,
    path: Object.freeze([...path]),
    item: item == null ? null : item,
    hints: Object.freeze({
      path: Object.freeze(path.map((_, i) => num(pathHints[i]))),
      item: item == null ? null : num(hints?.item)
    })
  });
}

// Whether two addresses name the same page. Board names compare as PTT
// compares them, ignoring case; a list's anchor places its position and is
// not part of which page it is, nor are a digest address's hints.
export function sameAddress(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === ADDRESS.HOME) return true;
  if (!sameBoard(a.board, b.board)) return false;
  if (a.kind === ADDRESS.DIGEST)
    return a.item === b.item && a.path.length === b.path.length && a.path.every((t, i) => t === b.path[i]);
  return a.kind === ADDRESS.ARTICLE ? a.aid === b.aid : a.list === b.list;
}

// The address of a stacked page (page_stack.js: { kind, board, results?,
// digest?, aid?, anchor?, gem? }), or null when the page has none yet. A full
// list's anchor is the article last opened from it. A gem page (#325) carries
// its digest address's parts as `gem` ({ board, path, item, hints }:
// navigation_stack records them as it is stacked): a gem directory is an
// article list, an item read there an article. Search results are not covered
// by this slice; a board list's path is not either.
export function pageAddress(page) {
  if (!page) return null;
  if (page.gem && (page.kind === ADDRESS.ARTICLE_LIST || page.kind === ADDRESS.ARTICLE)) {
    const { board, path, item, hints } = page.gem;
    const leaf = page.kind === ADDRESS.ARTICLE ? item : null;
    return page.kind === ADDRESS.ARTICLE && leaf == null ? null : digestAddress(board, path, leaf, hints);
  }
  switch (page.kind) {
    case ADDRESS.HOME:
      return homeAddress();
    case ADDRESS.ARTICLE_LIST:
      return page.results || page.digest ? null : articleListAddress(page.board, page.anchor || null);
    case ADDRESS.ARTICLE:
      return articleAddress(page.board, page.aid);
    // A page the app holds by itself (#546): PTT rests on the board's list.
    case 'localPage':
      return articleListAddress(page.board);
    default:
      return null;
  }
}
