// Which board an article list's title row belongs to, with or without the
// board name in its tail (#361).
//
// PTT draws an article list's title row as 【板主:BMs】 + the board's
// description + 看板《X》 (系列《X》 on search results), and drops the right
// part when the description is too long for the row (vtuikit.c
// vs_draw_header). A board whose description is that long never shows its
// name there, and a moderator can lengthen the description while the reader
// is on the board. Every list, layer and landing check keys the board by that
// row (screen_titles.parseBoardKey), so the row without its tail is matched to
// the board it belongs to here, by what is known of it:
//
//   - the board name PTT draws: a row with its tail binds its left part
//     (【板主:BMs】) to the board, so the same left part without the tail is
//     that board when only one board known has it, or the board last shown
//     among those that have it (the description grew);
//   - the board the app entered (noteBoardEntry): the first list whose title
//     row has no tail after the entry, other than the row shown when it was
//     sent and rows already known, is that board's;
//   - the board an article opened from the list names in its header
//     (bindArticleBoard), for a list entered some other way.
//
// A whole row bound once keeps its board, unless a surer source corrects it
// (SOURCE), and a key stored before it was bound resolves the same way later
// (boardOfRow, through screen_titles.boardNameFromKey and sameBoard).
// 【徵求中】 (no moderator) is shared by many boards, so its left part says
// nothing. Only the live screen teaches (seeTitleRow): a
// row kept in a layer or a record never binds.
//
// Known limit: a board entered by keys the app did not send (native mode),
// whose title never shows its tail and whose moderators also moderate the
// board shown last, reads as that board until an article opened from it says
// otherwise.

const NAME_RE = /《([^《》]+)》/;
const LEFT_RE = /^\s*(【(?:板主:[^】]*|徵求中)】)/;
const NO_MODERATOR = '【徵求中】';
// An entry the screen has not answered within this long is stale.
const ENTRY_MS = 30000;

// A later source of a higher rank corrects a binding: the article's header is
// what PTT drew, an entry what the app sent, a left part an inference.
const SOURCE = { LEFT: 1, ENTRY: 2, HEADER: 3 };

let byLeft = new Map(); // left part → Set of lower-case board names
let names = new Map(); // lower-case board name → the name as PTT draws it
let byRow = new Map(); // trimmed row → { board, source }
let entry = null; // { board, from, at }
let current = null; // the board of the last title row shown
let lastRow = null; // the last row 0 shown

const leftOf = row => {
  const m = LEFT_RE.exec(row || '');
  return m ? m[1] : null;
};

function bind(row, board, source) {
  const had = byRow.get(row);
  if (had && had.source > source) return had.board;
  byRow.set(row, { board, source });
  return board;
}

function learnLeft(left, board) {
  if (left === NO_MODERATOR) return;
  const lower = board.toLowerCase();
  names.set(lower, board);
  let set = byLeft.get(left);
  if (!set) byLeft.set(left, (set = new Set()));
  set.add(lower);
}

// The board the live screen's row 0 belongs to, learned from it; null when
// it is no article list's title row or its board is unknown yet. `list`: the
// screen is the article list itself (a clean list), not a prompt, a box or a
// board's entry screen over it: only a list binds a row to a board, so the
// list an entry was sent from, shown under its prompt, never takes the entry.
export function seeTitleRow(row0, list = false) {
  lastRow = row0 == null ? null : String(row0);
  const left = leftOf(row0);
  if (!left) return null;
  const drawn = NAME_RE.exec(row0);
  if (drawn) {
    learnLeft(left, drawn[1]);
    if (entry && entry.board.toLowerCase() === drawn[1].toLowerCase()) entry = null;
    current = drawn[1];
    return current;
  }
  const row = row0.trim();
  const bound = byRow.get(row);
  if (!list) return bound ? (current = bound.board) : null;
  if (entry && Date.now() - entry.at > ENTRY_MS) entry = null;
  // A row known by an entry or an article is that board's, not the entry's.
  if (entry && row !== entry.from && !(bound && bound.source >= SOURCE.ENTRY)) {
    current = bind(row, entry.board, SOURCE.ENTRY);
    learnLeft(left, entry.board);
    entry = null;
    return current;
  }
  if (bound) return (current = bound.board);
  // The board's description changed, or another board of the same moderators.
  const set = left !== NO_MODERATOR ? byLeft.get(left) : null;
  if (!set) return null;
  const lower = current && current.toLowerCase();
  const pick = set.has(lower) ? lower : set.size === 1 ? [...set][0] : null;
  if (pick == null) return null;
  current = bind(row, names.get(pick), SOURCE.LEFT);
  return current;
}

// The app is entering `board`: the next title row without a tail is its.
export function noteBoardEntry(board) {
  if (typeof board !== 'string' || !/^[A-Za-z0-9_-]{1,12}$/.test(board)) return;
  entry = { board, from: lastRow == null ? null : lastRow.trim(), at: Date.now() };
}

// An article opened from the list keyed `key` names `board` in its header.
export function bindArticleBoard(key, board) {
  if (typeof key !== 'string' || !leftOf(key) || NAME_RE.test(key) || !board) return;
  if (!/^[A-Za-z0-9_-]{1,12}$/.test(board)) return;
  bind(key.trim(), board, SOURCE.HEADER);
  learnLeft(leftOf(key), board);
}

// The board a title row without its tail (or the key kept from one) is
// known to belong to, or null.
export function boardOfRow(row) {
  if (row == null) return null;
  const bound = byRow.get(String(row).trim());
  return bound ? bound.board : null;
}

// Tests only: forget everything learned.
export function resetBoardIdentity() {
  byLeft = new Map();
  names = new Map();
  byRow = new Map();
  entry = null;
  current = null;
  lastRow = null;
}
