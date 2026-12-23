// The page a list's live layer keeps (#127, #140): the frame the reader left,
// what the list session knew of it, and the articles read above it since.
// The layer renders it; the real list takes it over again on Back
// (list_session.js#_resumeFromLayer). It is the one copy of that page.
import { hasServerCursorMark, rowToText, parseListArticleNumLoose, readListRow, subjectOfListRow } from './comment_parse';
import { listEntryOf } from './split_reader';
import { subjectKey } from './long_push_anchor';
import { findInShownList } from './article_position';

export class KeptListPage {
  // `frame`: the list's last presented frame. `session`: the list session's
  // own page (its rows, selection and reading position), or null when it
  // has no complete session page to keep.
  constructor(frame, session = null) {
    this.frame = frame;
    this.session = session;
    // When the reader left the list (ListSession.listPage): no article posted
    // later is on it.
    this.leftAt = session?.leftAt ?? Date.now();
    this.read = new Set();
    this.unsure = new Set();
    this.lastRead = null;
    this.followed = null;
    // The article opened from the selected row was left before it was read
    // (#453, notOpened).
    this.selectedUnread = false;
  }

  get bodyStart() {
    return this.frame.enhance.listScroll.bodyStart;
  }

  // The page lists search results, not the board's full list.
  get selectMode() {
    return !!this.session?.selectMode;
  }

  // The search that found these results, or null.
  get search() {
    return this.session?.search || null;
  }

  // What the app knew of these results' search as they were left, including
  // what cannot run again (#328), or null.
  get liveSearch() {
    return this.session?.liveSearch || null;
  }

  // The frame row this page shows selected, or -1.
  selectedRow() {
    const lines = this.frame.lines;
    return lines.findIndex((line, r) => r >= this.bodyStart && r < lines.length - 1 && hasServerCursorMark(line, 0));
  }

  // The text of the entry this page shows selected, or null.
  selectedText() {
    const row = this.selectedRow();
    return row < 0 ? null : rowToText(this.frame.lines[row]);
  }

  // Where `article` stands on this page by `evidence`
  // (article_position.js#findInShownList); an entry's `at` is its frame row.
  _find(article, evidence) {
    const lines = this.frame.lines;
    const entries = [];
    for (let at = this.bodyStart; at < lines.length - 1; at++) {
      const entry = listEntryOf(rowToText(lines[at]));
      if (entry) entries.push({ ...entry, at });
    }
    return findInShownList({ entries, leftAt: this.leftAt }, article, evidence);
  }

  // Follow PTT's selection to `article` (StackListLayer.follow). Returns the
  // row read, or -1 when the page does not hold it.
  follow(article, up, first, opened = null) {
    const from = this.followed ?? this.selectedRow();
    const got = this._find(article, opened ? { opened } : { moved: { from, up, first } });
    if (got.found !== 'row') return -1;
    this.followed = got.row.at;
    this.markRead(got.row.at, article);
    return got.row.at;
  }

  // `article` was read with PTT's selection no longer followed
  // (StackListLayer.noteRead). Returns whether a row now shows read. Rows it
  // cannot be told from are taken from PTT once the list is live again
  // (unsureRows), but not twin articles: PTT's row of one could be the other's.
  noteRead(article, opened = null) {
    const got = this._find(article, { opened });
    if (got.found === 'row') return this.markRead(got.row.at, article);
    const { rows = [], retake = [] } = got;
    retake.forEach(row => this.unsure.add(row.at));
    this.lastRead = { row: rows[0]?.at ?? -1, title: article.title };
    return false;
  }

  // Show `row` read as PTT lists it once read, and remember it as the last
  // article read, `article` when known. Returns whether the row changed.
  markRead(row, article) {
    this.read.add(row);
    this.unsure.delete(row);
    this.lastRead = { row, title: article?.title ?? null };
    const read = readListRow(this.frame.lines[row]);
    if (!read) return false;
    const lines = this.frame.lines.slice();
    lines[row] = read;
    // The frame was the real screen's; it is replaced, never changed.
    this.frame = { ...this.frame, lines };
    return true;
  }

  // The subject PTT colours as last read (bbs.c currtitle), as this page
  // keys it: the subject of the last article read, or null when none was.
  lastReadSubject() {
    const last = this.lastRead;
    if (!last) return null;
    if (last.row >= 0) return subjectOfListRow(this.frame.lines[last.row]);
    return subjectKey(last.title);
  }

  // The newest article number this page shows, or null.
  newestNum() {
    const lines = this.frame.lines;
    let newest = null;
    for (let r = this.bodyStart; r < lines.length - 1; r++) {
      const num = parseListArticleNumLoose(rowToText(lines[r]));
      if (num != null && (newest == null || num > newest)) newest = num;
    }
    return newest;
  }

  // The rows (TermChar[]) of the articles read since the list was left, each
  // as this page now shows it: the one it shows selected, and each that PTT's
  // selection followed or that was found by its identity.
  readRows() {
    const rows = [this.selectedUnread ? -1 : this.selectedRow(), ...this.read].filter(row => row >= 0);
    return [...new Set(rows)].map(row => this.frame.lines[row]);
  }

  // A Back left the article opened from the selected row while it loaded
  // (#453): it was not read, and its row stays as the reader saw it, even
  // when PTT opened it all the same, until the reader refreshes.
  notOpened() {
    this.selectedUnread = true;
  }

  // The rows (TermChar[]) an article read may be, which none tells apart.
  unsureRows() {
    return [...this.unsure].map(row => this.frame.lines[row]);
  }
}
