// The held list (#359, CONCEPTS.md "A page changes only when the reader
// refreshes"): which rows of a page PTT paints join the article list shown.
//
// The rows shown are held. No page PTT paints rewrites them, adds rows among
// them or removes them: not its answer to a mismatched tap, not the page under
// a revealed layer, not a page that lists newer articles. Rows join the list
// only from
//   - the first page of a list read afresh (an empty list: entering a board,
//     a rebuild, a refresh), at PTT's numbers, and
//   - a page read for the reader past the rows loaded (a page fill as the
//     reader scrolls, End, Home), by article, not by number, and
//   - PTT's page the reader saw natively (the list resumes from PTT's own
//     screen after keys typed to PTT), which replaces the rows of its numbers
//     until the screen settles (`showPttPage`).
// A row the reader's own action changed on PTT (a tag), or one the list could
// not tell apart from its neighbours (an unsure read mark), is retaken: PTT's
// row of the same article replaces it, wherever PTT numbers that article now.
//
// Numbers. The list keeps the numbering it was loaded with. PTT renumbers as
// articles are added or removed above (search results by push count do so
// within seconds), so a page read in later can list the articles at the edge
// of the rows held under other numbers. Its rows that are articles held are
// not added again, and the rest take the list's numbers: PTT's number plus
// the offset those articles show, or, on a page that overlaps no row held,
// the offset the last such page showed. The list then has no article twice
// and no gap. A row PTT lists among the rows held, or before the list's first
// number, is new since the list was loaded and waits for a refresh.
//
// What a page adds or retakes stays pending until the screen settles or the
// next answer starts: a later frame of the same answer from PTT replaces it
// (PTT paints a page in parts), and the settle makes it held. A page fill is
// two answers in a row with no settle between (a jump to the edge row, then
// the next page): the first one's rows and offset are held when the second
// one starts. Pending changes are rolled back before every frame of the same
// answer, so a half-painted frame leaves nothing behind.
//
// Identity: the row identity's key (row_identity.js): author, date and title
// (with its reply mark) of the list row. Rows carry no article code; two
// articles of one author with one title on one day are told apart by number,
// nearest first. A page row that finds its key only on a row held at another
// number is that article renumbered only when the rows around it moved with
// it, or kept their place across articles PTT removed between them; otherwise
// it is another post of the same title (shiftConfirmed).
import { rowToText } from './comment_parse';
import { rowIdentity } from './row_identity';

// The identity of the article a list row shows, or null when the row shows
// no author or title (a deleted article, a mail row).
export function heldRowIdentity(row) {
  if (row._heldIdentity === undefined) row._heldIdentity = heldTextIdentity(rowToText(row));
  return row._heldIdentity;
}

// heldRowIdentity of a row's text: its row identity's key.
export function heldTextIdentity(text) {
  const id = rowIdentity(text);
  return id ? id.key : null;
}

export class HeldList {
  constructor() {
    // The list's number of an article minus PTT's, as the last page read in
    // showed it.
    this.offset = 0;
    // Rows to retake: list number → identity, and pinned keys.
    this._retakeNums = new Map();
    this._retakeKeys = new Set();
    // Whether the list is shown again from its live layer (#120): the
    // new-articles notice counts each such showing once.
    this.shownAgain = false;
    this._pending = null;
    this._settle = undefined;
    // PTT's own page was shown in place of the list (showPttPage).
    this._pttPage = false;
    // A page read in listed articles new since the list was loaded, which
    // wait for a refresh (#359); and whether the reader was told so.
    this.newRows = false;
    this._newRowsTold = false;
  }

  // Whether a page read in listed new articles the reader has not been told
  // of yet, once per list: true at most once.
  takeNewRows() {
    if (this._newRowsTold || !(this.newRows || this._pending?.newRows)) return false;
    this._newRowsTold = true;
    return true;
  }

  // The list number of the row held for the article of PTT's row `text`,
  // which PTT numbers `num` (null for a pinned row), or null.
  find(nums, text, num) {
    const id = heldTextIdentity(text);
    if (!id || !nums) return null;
    const held = [];
    for (const [n, row] of nums) if (heldRowIdentity(row) === id) held.push(n);
    return nearest(held, num != null ? num + this.offset : 0, n => n);
  }

  // The reader saw PTT's own page in place of the list: its rows replace the
  // rows of their numbers, at PTT's numbers, until the screen settles.
  showPttPage() {
    this._pttPage = true;
    this._settle = undefined;
  }

  // The entries ({ num, key, row }) of a frame PTT painted that join the
  // list's maps (`nums`: number → row, `pinned`: pinned key → row), with the
  // list's numbers. `frame.settle` changes once the screen settled;
  // `frame.reading` is how the page reads rows in for the reader (-1 above,
  // 1 below, 0 a jump away), or null for a page that reads nothing in;
  // `frame.answer` is the request whose answer reads it in;
  // `frame.relabel(row, num)` gives a copy of `row` numbered `num`.
  admit(nums, pinned, entries, frame) {
    const answer = frame.reading != null ? frame.answer : null;
    if (frame.settle !== this._settle || (this._pending && this._pending.answer !== answer)) {
      this._settle = frame.settle;
      if (this._pending) {
        this.offset = this._pending.offset;
        if (this._pending.pttPage) this._pttPage = false;
        if (this._pending.newRows) this.newRows = true;
      }
      this._pending = null;
    }
    this._rollback();
    const pttPage = this._pttPage;
    const pending = (this._pending = { maps: [], keys: [], rows: [], offset: this.offset, answer, pttPage });
    let out;
    if (pttPage || (!nums.size && !pinned.size)) {
      pending.offset = 0;
      out = entries;
    } else {
      out = this._retaken(nums, entries, frame.relabel);
      if (frame.reading != null) out = out.concat(this._readIn(nums, pinned, entries, frame));
    }
    for (const e of out) {
      const map = e.num != null ? nums : pinned;
      const key = e.num != null ? e.num : e.key;
      pending.maps.push(map);
      pending.keys.push(key);
      pending.rows.push(map.get(key));
    }
    return out;
  }

  // Retake the row of `num` (or of the pinned row `pinnedKey`) from PTT's
  // pages, by the article it shows.
  retake(nums, num, pinnedKey) {
    if (num != null) {
      const row = nums && nums.get(num);
      const id = row && heldRowIdentity(row);
      if (id) this._retakeNums.set(num, id);
    } else if (pinnedKey != null) this._retakeKeys.add(pinnedKey);
  }

  // The list is no longer the one shown again from its layer: no notice is
  // counted for it, and nothing is left to retake.
  release() {
    this.shownAgain = false;
    this._retakeNums.clear();
    this._retakeKeys.clear();
  }

  // The row at `key` of `map` was changed by the list itself (an article
  // read): it is held as changed, whatever a pending frame did to it.
  forget(map, key) {
    const p = this._pending;
    if (!p) return;
    for (let i = 0; i < p.maps.length; ++i) if (p.maps[i] === map && p.keys[i] === key) p.maps[i] = null;
  }

  _rollback() {
    const p = this._pending;
    if (!p) return;
    for (let i = p.maps.length - 1; i >= 0; --i) {
      const map = p.maps[i];
      if (!map) continue;
      if (p.rows[i] === undefined) map.delete(p.keys[i]);
      else if (map.has(p.keys[i])) map.set(p.keys[i], p.rows[i]);
    }
    this._pending = null;
  }

  // PTT's rows of the articles to retake, at the list's numbers.
  _retaken(nums, entries, relabel) {
    const out = [];
    for (const [num, id] of this._retakeNums) {
      if (!nums.has(num)) continue;
      const e = nearest(entries.filter(x => x.num != null && heldRowIdentity(x.row) === id), num - this.offset, x => x.num);
      if (e) out.push({ num, key: null, row: e.num === num ? e.row : relabel(e.row, num) });
    }
    for (const e of entries) if (e.num == null && this._retakeKeys.has(e.key)) out.push(e);
    return out;
  }

  // The rows of a page read in that join the list, numbered as the list.
  _readIn(nums, pinned, entries, frame) {
    const pending = this._pending;
    const ids = new Map();
    let lo = Infinity;
    let hi = -Infinity;
    for (const [num, row] of nums) {
      if (num < lo) lo = num;
      if (num > hi) hi = num;
      const id = heldRowIdentity(row);
      if (!id) continue;
      if (!ids.has(id)) ids.set(id, []);
      ids.get(id).push(num);
    }
    const placed = [];
    for (const e of entries) {
      if (e.num == null) continue;
      const id = heldRowIdentity(e.row);
      const held = id && ids.has(id) ? nearest(ids.get(id), e.num + pending.offset, n => n) : null;
      placed.push({ e, id, held });
    }
    // Each row's match as found, before any is dropped as a repost.
    const page = new Map(placed.map(p => [p.e.num, { id: p.id, held: p.held }]));
    for (const p of placed) if (p.held != null && !shiftConfirmed(p, page, nums, pending.offset)) p.held = null;
    const matched = placed.filter(p => p.held != null);
    const first = matched[0];
    const last = matched[matched.length - 1];
    // A jump away from every row held starts the numbering over at PTT's.
    let offset = !matched.length && frame.reading === 0 ? 0 : pending.offset;
    const out = [];
    for (const p of placed) {
      if (p.held != null) continue;
      let off = offset;
      if (matched.length) {
        if (p.e.num > last.e.num) off = last.held - last.e.num;
        else if (p.e.num < first.e.num) off = first.held - first.e.num;
        // Listed among the articles held: new since the list was loaded.
        else {
          if (p.id) pending.newRows = true;
          continue;
        }
      }
      const num = p.e.num + off;
      if (num < 1 || (num >= lo && num <= hi)) {
        if (p.id) pending.newRows = true;
        continue;
      }
      out.push({ num, key: null, row: off ? frame.relabel(p.e.row, num) : p.e.row });
    }
    if (matched.length) {
      const below = frame.reading > 0 || (frame.reading === 0 && hi - last.held <= first.held - lo);
      offset = below ? last.held - last.e.num : first.held - first.e.num;
    }
    pending.offset = offset;
    for (const e of entries) if (e.num == null && !pinned.has(e.key)) out.push(e);
    return out;
  }
}

// Whether the row held for page row `p` at another number than the list's
// numbering gives it is its article, renumbered by PTT, and not another
// article of one author, date and title (a repost). A renumber moves the rows
// around it too: walking from it in either direction over the rows of the
// page (`page`: number → { id, held }, each row's match as found) that land
// on rows held at the same shift, the first pair whose rows both show an
// article (deleted rows tell nothing) shows the same article on a renumber.
// A pair showing another article still agrees when PTT removed articles
// between the two rows: the page's row there is held where the list's
// numbering puts it, on the same side of `p`'s held row as on the page, with
// more rows held between them than PTT lists. A pair disagreeing in each
// direction it can be checked, and no pair agreeing, is a repost. With no
// pair to check the match stands.
function shiftConfirmed(p, page, nums, offset) {
  const shift = p.held - p.e.num;
  if (shift === offset) return true;
  let contradicted = false;
  for (const step of [-1, 1]) {
    for (let n = p.e.num + step; page.has(n) && nums.has(n + shift); n += step) {
      const { id, held } = page.get(n);
      const heldId = heldRowIdentity(nums.get(n + shift));
      if (!id || !heldId) continue;
      if (id === heldId) return true;
      if (held === n + offset && (held - p.held) * step > (n - p.e.num) * step) return true;
      contradicted = true;
      break;
    }
  }
  return !contradicted;
}

// The item of `items` whose number (`numOf`) is nearest `target`, or null.
function nearest(items, target, numOf) {
  let best = null;
  for (const item of items) if (best == null || Math.abs(numOf(item) - target) < Math.abs(numOf(best) - target)) best = item;
  return best;
}
