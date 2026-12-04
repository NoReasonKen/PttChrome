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
import { charCells } from './string_util';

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
  return parseColumns((start, end) => cellsText(chars, start, end));
}

// The same row as text (a screen's row text, as the command queue's facts
// carry it): each character takes its cells on the screen.
export function parseGemListRowText(text) {
  const cells = [];
  for (const ch of String(text || '')) {
    cells.push(ch);
    for (let n = charCells(ch); n > 1; n--) cells.push('');
  }
  if (cells.length < GEM_TITLE_COL_START + 2) return null;
  return parseColumns((start, end) => cells.slice(start, end).join(''));
}

// A gem title without PTT's mark: gem.c stores `◆ ` before a directory's
// title and `◇ ` before a file's (`◎` on some), and its title row shows a
// directory's title with that mark.
export function gemTitleText(title) {
  return String(title || '').replace(/^[◆◇◎]\s*/, '').trim();
}

// An item opened from its row (parseGemListRow's) as the identity of the
// file it shows, `board` the gem area's: a file whose first line is no PTT
// header (PTT prints it as body text) has nothing else
// (term_view.adoptListRowContext). A header, when there is one, stays the
// authority. 編選 is who put the item there, no author of the file's. Null
// for a directory.
export function gemItemContext(row, board) {
  if (!row || row.dir || !row.title) return null;
  return { author: null, board: board || null, title: row.title, byline: null, time: null };
}

function parseColumns(text) {
  const num = NUMBER_RE.exec(text(0, GEM_TITLE_COL_START));
  if (!num) return null;
  const titled = text(GEM_TITLE_COL_START, GEM_TITLE_COL_END).trim();
  const mark = titled.charAt(0);
  const dir = mark === '◆';
  const title = gemTitleText(titled);
  return {
    num: parseInt(num[1], 10),
    dir: dir,
    title: title,
    owner: text(GEM_TITLE_COL_END, GEM_OWNER_COL_END).trim(),
    date: text(GEM_OWNER_COL_END, GEM_DATE_COL_END).trim()
  };
}
