// The list the reader saw (#361): the rows of the article list an article
// was opened from, as that list showed them, for the next-article card
// (next_article.js) and the split reader's pane (split_reader.js). CONCEPTS.md
// "A page changes only when the reader refreshes": PTT renumbers and re-queries
// its lists (a deletion moves every later article up; search results gain
// articles as they are posted), and the pages PTT paints while the app travels,
// looks for a row (PageRoute.locate) or reads the article are no page the
// reader saw. None of them is read here.
//
// The list is the list session's page (ListSession.listPage): its held rows,
// those the reader read in by scrolling included, which a refresh replaces.
// On a phone it is the page kept by the live layer of the article list right
// below the shown article (NavigationStack.articleListLayer), the rows Back
// reveals. Elsewhere, and without such a layer, it is the last page the list
// session showed or opened a row of (ListSession.shownListPage).
import { rowToText } from './comment_parse';
import { listEntryOf, cursorHintFresh } from './split_reader';
import { boardNameFromKey, sameBoard } from './screen_titles';
import { twinContext } from './twin_rows';

const entriesOf = new WeakMap();

// A list session page's article rows as entries (split_reader#listEntryOf),
// ordered by their number on that list, which can differ from the number
// their text shows (held_list.js "Numbers"). `endNum`: the last number when
// the list reached its end (edgeDown), else null.
export function shownListEntries(page) {
  if (!page || !page.buffer || !page.buffer.numMap) return { entries: [], endNum: null };
  let out = entriesOf.get(page);
  if (out) return out;
  const entries = [];
  for (const [num, row] of page.buffer.numMap) {
    const entry = listEntryOf(rowToText(row));
    if (entry) entries.push(Object.assign(entry, { num }));
  }
  entries.sort((a, b) => a.num - b.num);
  const endNum = page.edgeDown && entries.length ? entries[entries.length - 1].num : null;
  out = { entries, endNum };
  entriesOf.set(page, out);
  return out;
}

// The board a list session page lists, or null (the mailbox, a gem directory).
export function shownListBoard(page) {
  return page ? boardNameFromKey(page.boardName) : null;
}

// The context of `entry` of `page` in the list the reader saw
// (twin_rows.js#twinContext): what tells twin articles apart when one is
// opened (aid_navigation#openRow's row.around). Null without one.
export function shownTwinContext(page, entry) {
  const { entries } = shownListEntries(page);
  const at = entry ? entries.findIndex(e => e.num === entry.num) : -1;
  return at < 0 ? null : twinContext(entries, at, e => e.text);
}

// The number PTT listed `entry` of `page` at when the list read it: where
// PageRoute.locate starts looking (term_view.listNumberOffset).
export function pttNumHint(page, entry) {
  return Math.max(1, entry.num - ((page && page.numberOffset) || 0));
}

export class ShownList {
  constructor(core) {
    this.core = core;
    this._seen = null;
    // Where the reader is on a shown list (hint, opened).
    this._at = null;
    if (core.buf && core.buf.addEventListener) core.buf.addEventListener('screenSettled', () => this._onSettled());
  }

  _onSettled() {
    const page = this.core.listSession?.shownListPage?.();
    if (page) this._seen = page;
  }

  // The page of the list the article shown on `board` was opened from, or
  // null when no list of that board was seen.
  pageFor(board) {
    const kept = this.core.navigationStack?.articleListLayer?.()?.listPage?.session;
    if (kept && sameBoard(shownListBoard(kept), board)) return kept;
    const seen = this._seen;
    return seen && sameBoard(shownListBoard(seen), board) ? seen : null;
  }

  // Where the reader is on `page`: the row the article shown was opened
  // from, { num, fresh }, for split_reader#findCurrentNum, which finds the
  // article by its identity. It starts at the row the list had selected when
  // the article was opened from it; an article opened from the list since
  // (the next-article card, the split reader's pane) moves it (opened). The
  // row alone is trusted (`fresh`) only for the first article shown after it
  // was set (cursorHintFresh): PTT's own keys in an article (read on, same
  // thread) read on without the list. Call on every article settle, as that
  // is how the article shown first is known.
  hint(page, article) {
    if (!this._at || this._at.page !== page) this._at = { page, num: page.selectedNum ?? null, articleKey: null };
    return { num: this._at.num, fresh: cursorHintFresh(this._at, article) };
  }

  // The article of row `num` of `page` was opened.
  opened(page, num) {
    this._at = { page, num, articleKey: null };
  }
}
