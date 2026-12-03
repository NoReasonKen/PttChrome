// A board's gem area (#325): reading its directory rows. Pure functions over
// a row of cells, no DOM and no state.
//
// A board's digest has been a directory of its gem area since pttbbs
// c0ce95bf (bbs.c#enter_digest → gem.c#a_menu). List easy reading holds a gem
// directory like an article list (list_session.classifyGemListScreen, key
// screen_titles.GEM_LIST_KEY_PREFIX + board); this module is what the
// presentation around it reads.
//
// An item row (gem.c#announce_renderer under announce_coldefs), by cell
// (0-based, end exclusive):
//   [0]      cursor mark `>`
//   [1,7)    number, `%6d`
//   [7]      '.', ')' for a hidden item, 'X' for a moderator-only one
//   [8]      'c' when the item is marked for copying
//   [10,56)  title: `◇ ` and the title for a file (a digest item is the
//            post's title), `◆ ` and the title for a directory
//   [56,69)  編選: who put it there (a digest item: the post's author)
//   [69,79)  date `[mm/dd/yy]`

import { rowToText } from './comment_parse';

export const GEM_TITLE_COL_START = 10;
export const GEM_TITLE_COL_END = 56;
export const GEM_OWNER_COL_END = 69;
export const GEM_DATE_COL_END = 79;

const NUMBER_RE = /^[>\s]*(\d+)[.)X]c?\s*$/;

function cellsText(chars, start, end) {
  return rowToText(chars.slice(start, end));
}

// One item row: { num, dir, title, owner, date }, or null for a row that is
// not an item. `title` is without PTT's ◇/◆ mark; `dir` is true for a
// directory (◆).
export function parseGemListRow(chars) {
  if (!chars || chars.length < GEM_TITLE_COL_START + 2) return null;
  const num = NUMBER_RE.exec(cellsText(chars, 0, GEM_TITLE_COL_START));
  if (!num) return null;
  const titled = cellsText(chars, GEM_TITLE_COL_START, GEM_TITLE_COL_END).trim();
  const mark = titled.charAt(0);
  const dir = mark === '◆';
  const title = mark === '◆' || mark === '◇' ? titled.slice(1).trim() : titled;
  return {
    num: parseInt(num[1], 10),
    dir: dir,
    title: title,
    owner: cellsText(chars, GEM_TITLE_COL_END, GEM_OWNER_COL_END).trim(),
    date: cellsText(chars, GEM_OWNER_COL_END, GEM_DATE_COL_END).trim()
  };
}
