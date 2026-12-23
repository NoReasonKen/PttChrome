// Where an article stands in a list: which row of PTT's page is the row the
// reader saw (findOnPttPage), and which row of the list the reader saw is the
// article shown (findInShownList). Every caller that needs a row for an
// article asks here (tests/unit/article_position_guard.test.js), and gets one
// of three answers: found, absent, or unsure. An unsure caller marks and
// moves nothing.
//
// What PTT does, which the rules rest on:
//   - Enter opens the row PTT last painted under its cursor. The row
//     confirmed on that page and then entered is the article shown next,
//     whatever title its header shows: a title edit (bbs.c edit_title)
//     changes the list's title only.
//   - PTT never reorders a list. Rows join it (search results: anywhere; the
//     full list: at its end), leave it, or change their title, pushes and
//     read mark. The rows that stay keep their order, so the articles around
//     a row say where it stands when its own facts cannot.
import { pageArticleNums } from './comment_parse';
import { rowIdentity } from './row_identity';
import { subjectKey, subjectMatches } from './long_push_anchor';
import { pickTwin, placeEmpty, rowRefused, twinContext, twinContextOf, twinLeft, twinsSeen } from './twin_rows';

// ---- The reader's row on PTT's page ----

// The place of row `at` of `rows`, the numbered rows of the list the reader
// saw in list order; `textOf` gives a row's text. Opaque to callers: what
// findOnPttPage takes. Null when the row shows no article.
export const placeOf = twinContext;

// The place of the row of identity `row` (row_identity.js): `seen`, a place
// placeOf made for that row, or, without one, the row alone.
export function placeOfRow(row, seen = null) {
  if (!row) return null;
  const key = row.key || row.author + '|' + (row.date || '') + '|' + row.title;
  return twinContextOf(seen, key) ? seen : { keys: [key], at: 0 };
}

// The row of `place` among the numbered rows of PTT's page (`facts`):
//   { found: 'row', y, num, sure }     `sure` false: the reader saw twin
//       articles there, PTT's page shows one row of them, and nothing says
//       which of them it is. Opening it is right; marking a row for it is not.
//   { found: 'absent', elsewhere, gone }   no such row here. `gone`: its place
//       is shown and empty, so no other page has it. `elsewhere`: why a
//       row of the same identity is not it, as the articles around it show:
//       'twin' the other of twin articles the reader saw, 'repost' the
//       article deleted and posted again; null when the page has none.
//   { found: 'unsure' }                two or more rows nothing tells apart.
export function findOnPttPage(place, facts) {
  const key = place ? place.keys[place.at] : null;
  const page = pageRows(facts);
  const shown = page.filter(row => row.key === key);
  const absent = elsewhere => ({ found: 'absent', elsewhere, gone: placeEmpty(place, page, key) });
  if (!key || !shown.length) return absent(null);
  const twins = twinsSeen(place, key);
  if (twins && placeEmpty(place, page, key)) return absent('twin');
  if (shown.length > 1) {
    const row = pickTwin(place, page, key);
    return row ? { found: 'row', y: row.y, num: row.num, sure: true } : { found: 'unsure' };
  }
  const left = twins ? twinLeft(place, page, key) : 'tapped';
  if (left === 'other' || rowRefused(place, page, key)) return absent(twins ? 'twin' : 'repost');
  return { found: 'row', y: shown[0].y, num: shown[0].num, sure: left === 'tapped' };
}

// PTT's numbered rows (rows 3..rows-2) top to bottom, keyed by row identity:
// [{ y, num, key }], `key` null for a row that shows no article. Pinned rows
// have no number.
function pageRows(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const nums = pageArticleNums(rowTexts, facts ? facts.curY : -1);
  const page = [];
  for (let y = 3; y <= ((facts && facts.rows) || rowTexts.length) - 2; ++y) {
    if (nums[y] != null) page.push({ y, num: nums[y], key: keyOf(rowTexts[y]) });
  }
  return page;
}

const keyOf = text => rowIdentity(text)?.key ?? null;

// ---- The article shown, in the list the reader saw ----

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// PTT writes header times in Taiwan time.
const TAIWAN_MS = 8 * 60 * 60 * 1000;
// How far PTT's clock and the reader's may differ.
const CLOCK_SLACK_MS = 2 * 60 * 1000;

// A header's post time ("Mon Sep  1 12:00:00 2025") in epoch milliseconds, or null.
export function postedAt(time) {
  const m = /([A-Z][a-z]{2}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})/.exec(time || '');
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  return month < 0 ? null : Date.UTC(+m[6], month, +m[2], +m[3], +m[4], +m[5]) - TAIWAN_MS;
}

// A header's post date as a list shows it ("9/01"), or null.
function listDate(time) {
  const m = /([A-Z][a-z]{2}) +(\d{1,2}) \d\d:\d\d:\d\d \d{4}/.exec(time || '');
  const month = m ? MONTHS.indexOf(m[1]) + 1 : 0;
  return month ? `${month}/${m[2].padStart(2, '0')}` : null;
}

// The row of `list` that lists `article` ({ author, title, time }, as its
// header shows them).
//   list = { entries, leftAt }   `entries`: its rows (split_reader.js#listEntryOf,
//       `num` the list's own number), top to bottom; `leftAt`: when the
//       reader left it (epoch ms), or null.
//   evidence, the strongest first:
//     opened: { num, key, sure }   the app confirmed this row on PTT's page
//         and pressed Enter on it, and this is the article shown next
//         (ShownList.enteredFor). The header's title is not consulted.
//     selected: { num, sure }      the row the list had selected as this
//         article opened. Trusted while its author agrees; else as without.
//     moved: { from, up, first }   PTT's selection was at the row whose `at`
//         is `from` (entries carry `at` then) and moved within the thread:
//         to the nearest row of the article above it (`up`) or below it, or
//         to the topmost above it for the thread's first article (`first`).
//         Without a direction, only a single row besides `from` is it.
//     none: author, subject (the list may cut it short), reply or not, and
//         post date (where the header and the row both show one) all agree.
//         A row that differs in one may still be it (saved as midnight
//         passed, the list dates it a day later), so it is unsure.
//     `sure`: findOnPttPage's.
// Returns
//   { found: 'row', row }          the entry;
//   { found: 'absent' }            no row of it: none fits, or it was posted
//                                  after the list was left;
//   { found: 'unsure', rows, retake, oneLeft }   `rows` may be it. `retake`:
//       those PTT's list can still tell apart, twin articles left out.
//       `oneLeft`: they are twins of which PTT listed only one as it opened.
export function findInShownList({ entries, leftAt = null }, article, { opened = null, selected = null, moved = null } = {}) {
  const author = String(article?.author || '').toLowerCase();
  if (!author) return { found: 'absent' };
  const posted = postedAt(article.time);
  if (posted != null && leftAt != null && posted > leftAt + CLOCK_SLACK_MS) return { found: 'absent' };
  const rows = entries.filter(row => !row.deleted);
  const twinsOf = row => rows.filter(other => keyOf(other.text) === keyOf(row.text));
  const isAuthor = row => String(row.author).toLowerCase() === author;
  const found = row => ({ found: 'row', row });
  const unsure = hits => ({ found: 'unsure', rows: hits, retake: hits.filter(row => twinsOf(row).length < 2) });
  const oneLeft = row => ({ found: 'unsure', rows: twinsOf(row), retake: [], oneLeft: true });

  if (opened) {
    const row = rows.find(r => r.num === opened.num && keyOf(r.text) === opened.key);
    if (!row) return unsure([]);
    if (!opened.sure) return oneLeft(row);
    return isAuthor(row) ? found(row) : unsure([row]);
  }
  if (selected) {
    const row = rows.find(r => r.num === selected.num);
    if (row && isAuthor(row)) return selected.sure ? found(row) : oneLeft(row);
  }

  const subject = subjectKey(article.title);
  const hits = subject ? rows.filter(row => row.subject && isAuthor(row) && subjectMatches(row.subject, subject)) : [];
  if (!hits.length) return { found: 'absent' };
  if (moved) {
    const { from, up, first } = moved;
    if (up != null) {
      const side = hits.filter(row => (up ? row.at < from : row.at > from));
      return side.length ? found(side[up && !first ? side.length - 1 : 0]) : unsure(hits);
    }
    const others = hits.filter(row => row.at !== from);
    if (others.length === 1) return found(others[0]);
    return hits.length === 1 ? found(hits[0]) : unsure(hits);
  }
  const reply = /^Re:/i.test(String(article.title || '').trim());
  const date = listDate(article.time);
  // The date column shows prices instead under PTT's price listing.
  const otherDate = row => date && /^\d+\/\d+$/.test(row.date) && row.date !== date;
  const fits = hits.filter(row => /^R:/.test(row.title) === reply && !otherDate(row));
  if (fits.length === 1) return found(fits[0]);
  return unsure(fits.length ? fits : hits);
}
