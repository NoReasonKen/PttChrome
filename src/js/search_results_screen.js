import { isSubListTitle } from './aid_navigation';
import { isArticleListFooter, footerCaption } from './screen_captions';
import { ARCHIVE_LIST, parseBoardName, parseHeaderTitle, sameBoard } from './screen_titles';

export const SEARCH_RESULT_NOTICE = /找不到符合條件的文章|搜尋服務異常|已達搜尋條件上限/;

export function isBoardArticleList(facts, board) {
  const rows = facts?.rowTexts || [];
  return !facts?.inputField && sameBoard(parseBoardName(rows[0]), board) &&
    isArticleListFooter(rows[(facts?.rows || rows.length) - 1] || '');
}

// Legacy captions prove results only after a verified search transaction.
// The old 文摘列表 list (MODE_DIGEST) is no search results: PTT's digest has
// been a directory of the gem area since pttbbs c0ce95bf (#325).
export function isSearchResultsFrame(facts, board, allowLegacy = true) {
  if (!isBoardArticleList(facts, board)) return false;
  const rows = facts.rowTexts;
  const caption = footerCaption(rows[facts.rows - 1]);
  if (caption === '文摘列表') return false;
  return caption === '系列文章' || isSubListTitle(rows[0]) ||
    (allowLegacy && caption === '文章選讀');
}

// The board's full article list, as its caption proves (#86). The legacy
// caption every list shares proves nothing.
export function isFullBoardListFrame(facts, board) {
  return isBoardArticleList(facts, board) && footerCaption(facts.rowTexts[facts.rows - 1]) === '文章列表' &&
    !isSubListTitle(facts.rowTexts[0]);
}

// A board's gem area, PTT's own menu (gem.c#a_menu, 【精華文章】). The digest
// is a directory of it since pttbbs c0ce95bf (bbs.c#enter_digest): Tab opens
// it there, not as a 文摘列表 list (#325). The header's right part (看板《X》)
// is dropped when the board's title is long, so only a board it names must be
// `board`; a null `board` takes any.
export function isBoardGemFrame(facts, board) {
  const row0 = facts?.rowTexts?.[0] || '';
  const name = parseBoardName(row0);
  return !facts?.inputField && parseHeaderTitle(row0) === ARCHIVE_LIST &&
    (name == null || board == null || sameBoard(name, board));
}

// The vmsg bbs.c#enter_digest shows for a board with no digest, or one it
// cannot read, over the list it leaves as it was.
export function isNoDigestNotice(facts) {
  const rows = facts?.rowTexts || [];
  const rowCount = facts?.rows || rows.length;
  return facts?.curY === rowCount - 1 && /還沒有文摘|無法讀取看板文摘/.test(rows[rowCount - 1] || '');
}

// Completion is stricter than list identity. Background fill may temporarily
// move the cursor while the existing search results remain the visible list.
export function searchResultsLanded(facts, board) {
  return isSearchResultsFrame(facts, board, true) && facts.curY >= 3 &&
    facts.curY < facts.rows - 1 && facts.curX <= 1;
}
