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
import { listEntryOf } from './split_reader';
import { boardNameFromKey, sameBoard } from './screen_titles';
import { rowIdentity } from './row_identity';
import { placeOf } from './article_position';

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

// The row aid_navigation#openRow takes to open `entry` of `page`.
export function rowToOpen(page, entry) {
  const { entries } = shownListEntries(page);
  const at = entries.findIndex(e => e.num === entry.num);
  return {
    list: page.selectMode ? 'results' : 'full',
    text: entry.text,
    // The number PTT listed it at when the list read it: where
    // PageRoute.locate starts looking (term_view.listNumberOffset).
    num: Math.max(1, entry.num - (page.numberOffset || 0)),
    // PTT may have left the results meanwhile: their search runs again.
    search: page.search || null,
    // Its place among the rows the reader saw.
    around: at < 0 ? null : placeOf(entries, at, e => e.text),
    // The row of the reader's list the article is opened from (ShownList.entering).
    shown: { page, num: entry.num }
  };
}

// Whether the articles `a` and `b` ({ author, title, time }) are one, as far
// as their headers say; a time not read yet tells nothing.
function sameArticle(a, b) {
  const text = s => String(s || '').toLowerCase();
  return text(a.author) === text(b.author) && text(a.title) === text(b.title) && (!a.time || !b.time || a.time === b.time);
}

// Whether `article` is the first one shown after the row of `at` was opened,
// noted here on the first ask. PTT's own keys in an article (read on, same
// thread) and jumps by code read on without the list: the row is not theirs.
function firstAfter(at, article) {
  if (!article || !article.author) return false;
  if (!at.article) at.article = { ...article };
  if (!sameArticle(at.article, article)) return false;
  if (!at.article.time) at.article.time = article.time;
  return true;
}

export class ShownList {
  constructor(core) {
    this.core = core;
    this._seen = null;
    // The row the article shown was opened from: { page, num, key, sure,
    // article, entered }. `entered`: the app pressed Enter on it for a row of
    // a kept page; else the list had it selected. `article`: the first
    // article shown after it.
    this._at = null;
    // The same for the open whose Enter went out and that has not ended.
    this._entered = null;
    // The article last opened from the list itself: { num, sure }.
    this._tap = null;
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

  // Enter goes out for row `num` of `page`, confirmed on PTT's list: the
  // article shown next is that row's (the next-article card, the split
  // reader's pane). `sure`: article_position.js#findOnPttPage's. `page` null:
  // the row was tapped on the list itself, which selects it.
  entering(page, num, sure) {
    if (page) this._entered = this._opening(page, num, sure);
    else this._tap = { num, sure };
  }

  // That open failed, or the reader left it.
  notOpened() {
    this._entered = null;
    this._tap = null;
  }

  // The open of row `num` of `page` ended with its article. Returns { sure }.
  opened(page, num) {
    const entered = this._entered;
    this._at = entered && entered.page === page && entered.num === num ? entered : this._opening(page, num, true);
    this._entered = null;
    return { sure: this._at.sure };
  }

  _opening(page, num, sure) {
    const entry = shownListEntries(page).entries.find(e => e.num === num);
    return { page, num, key: (entry && rowIdentity(entry.text)?.key) ?? null, sure, article: null, entered: true };
  }

  // The row of `page` the app pressed Enter on for `article`, the evidence
  // `opened` of article_position.js#findInShownList, or null when the article
  // was reached another way. Known from the Enter on: the article can show
  // before its open ends.
  enteredFor(page, article) {
    const at = [this._entered, this._at].find(a => a && a.entered && a.page === page);
    return at && firstAfter(at, article) ? { num: at.num, key: at.key, sure: at.sure } : null;
  }

  // What tells which row of `page` lists `article`, shown now: the evidence
  // of article_position.js#findInShownList. It is the row opened last, else
  // the row the list had selected, for the first article shown after it only;
  // {} for any other. Call on every article settle, as that is how the
  // article shown first is known.
  evidenceFor(page, article) {
    if (!this._at || this._at.page !== page) {
      const num = page.selectedNum ?? null;
      this._at = { page, num, key: null, sure: !(this._tap && this._tap.num === num && !this._tap.sure), article: null, entered: false };
      this._tap = null;
    }
    const at = this._at;
    if (at.num == null || !firstAfter(at, article)) return {};
    return at.entered ? { opened: { num: at.num, key: at.key, sure: at.sure } } : { selected: { num: at.num, sure: at.sure } };
  }
}
