// Read on to the next article (an easy-reading behaviour): at the end of an
// easy-reading article, below the last comment and some space, a card shows
// the next article (title, push count, author, from the list the reader saw).
// Only tapping it (or pulling past it) opens it; scrolling to the end never
// does, so the last comments stay readable. Design: docs/next-article.md, read
// it before changing this file.
//
// Three rules:
//   1. **The next article is the next row of the list the reader saw** (#361):
//      the row after this article in the list it was opened from (the full
//      list or search results), as that list showed it (shown_list.js: the
//      list session's held rows; on a phone the layer Back reveals). PTT's
//      lists change (deletions renumber them, search results gain articles),
//      and the pages PTT paints on the way to an article or while a row is
//      looked for are no list the reader saw: none is read. The native "space
//      at the end" is read.c's crs_ln + 1, the next row in list order too, not
//      "the next new article". Deleted rows are skipped; a next row not loaded
//      yet (the reader did not scroll to it), or no row after the last
//      article, shows an end card.
//   2. **Opening is PTT's own keys, for the card's row**: aid_navigation.openRow
//      (shared with the split reader and the agent tools): s<board>⏎ for the
//      full list, ← back to the same results for search results, then
//      PageRoute.locate finds the card's row by its identity (author + date +
//      title; the number is only where to start) in PTT's list now and Enter
//      only once PTT's cursor is confirmed on it. A row PTT no longer lists
//      is skipped: the row after it in the shown list opens instead, a few at
//      most per pull, with a hint counting them (_afterGone); a row it cannot
//      tell apart is not opened, with a notice.
//   3. **#mainContainer is never written**: the card is its own node in `.main`
//      (the easy-reading scroller) after #screenRoot, scrolling with the
//      article's end; the core render chain does not know it. So is the veil
//      over the native mirror while the next article opens (#nextArticleVeil):
//      fixed under body over `.main`, touching no node of the terminal.
//
// When this article is known but nothing follows, the card says so: 「已無下一篇」
// (the list ends) or 「已到文末」 (the next row is on a list page not loaded),
// and cannot be tapped: the feature is there, there is just nothing to open.

import { findInShownList } from './article_position';
import { shownListEntries, shownListBoard, rowToOpen } from './shown_list';
import { rowIdentity } from './row_identity';
import { unopenableReason, listFilterOf } from './list_row_filter';
import { serializedOpHint } from './serialized_op_gate';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { recordFor } from './reading_record';
import { HINT_ERROR } from './status_hint';
import { SILENCE_MS, TICK_MS } from './ptt_line';
import { i18n } from './i18n';
import { COMMENT_BAR_HEIGHT } from './comment_bar';
import { CHUNK_CLASS } from '../render/screen_chunk';
import { OpenOwner } from './open_owner';
import { PAGE } from './page_stack';
import { screenBox } from './stack_motion';

export const NEXT_ARTICLE_ID = 'nextArticleCard';
export const NEXT_ARTICLE_VEIL_ID = 'nextArticleVeil';
// `.main` stops scrolling while the next article opens (main.css; see _still).
export const NEXT_ARTICLE_STILL_CLASS = 'nextArticleStill';
// The longest an open may take (as the split reader's).
const NAV_WATCHDOG_MS = 45000;
// After a successful open, how long the veil waits for easy reading to paint
// the new article (ensureEnabledOnArticle may take over on a later settle);
// past it the veil goes anyway: a flash of the native screen over a covered one.
const VEIL_RELEASE_MAX_MS = 2500;
// The veil's fade (the CSS transition's).
const VEIL_FADE_MS = 180;
// At most this many rows PTT no longer lists are skipped in one pull
// (_afterGone): each costs a look through PTT's list.
export const GONE_SKIP_MAX = 3;
// A skip's open (_afterGone) that finds the wire taken (the run that found the
// row gone still ending, another operation) waits for it this long, checking
// every SKIP_WIRE_POLL_MS, under the veil: past the end of a command PTT does
// not answer.
export const SKIP_WIRE_WAIT_MS = SILENCE_MS + TICK_MS;
const SKIP_WIRE_POLL_MS = 50;

// ---------------------------------------------------------------------------
// 純判讀（tests/unit/next_article.test.js）
// ---------------------------------------------------------------------------

// The entry after `num` in the list's entries: numbers must follow on (a
// missing number is a row not seen, unknown), and rows the list does not open
// (deleted, locked, blacklisted: list_row_filter#unopenableReason, as tapping
// them on the list) are skipped. `filter`: listFilterOf(view); `skipped`, when
// given, gets each skipped { num, why } (for debug recordings). Null when none.
export function nextEntryAfter(entries, num, filter, skipped) {
  if (!entries || !entries.length || num == null) return null;
  const byNum = new Map();
  for (const e of entries) byNum.set(e.num, e);
  const f = filter || {};
  for (let n = num + 1; byNum.has(n); n++) {
    const e = byNum.get(n);
    const why = e.deleted ? 'deleted' : e.text ? unopenableReason(e.text, f.blacklist, f.titleKeywords) : null;
    if (!why) return e;
    if (skipped) skipped.push({ num: n, why: why });
  }
  return null;
}

// Twin articles of which PTT listed only one (`at`: findInShownList's answer):
// the last one's number, so that reading on goes to the article after them,
// whichever this one is. Null when other rows stand between them, or for any
// other answer.
function lastOfOneLeft(at) {
  if (!at.oneLeft) return null;
  const nums = at.rows.map(row => row.num);
  return nums.every((n, i) => n === nums[0] + i) ? nums[nums.length - 1] : null;
}

// When nextEntryAfter finds none, whether the list ends after `num` (`endNum`:
// the last number once the list was read to its end,
// shown_list#shownListEntries): every number from the next one to the end was
// seen (and skipped). A missing number, or an end not reached: false (unknown,
// a page not loaded).
export function listEndsAfter(entries, num, endNum) {
  if (!entries || num == null || endNum == null || num > endNum) return false;
  const seen = new Set();
  for (const e of entries) seen.add(e.num);
  for (let n = num + 1; n <= endNum; n++) if (!seen.has(n)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 卡片的位置（tests/unit/next_article_layout.test.js）
// ---------------------------------------------------------------------------

// 空白列：row.js 的外層 bbsrow，只有空白字、沒有圖、色段全是預設底色（b0）。有底色的空白
// （色塊、分隔帶）是內容。
const BG_CLASS = /^b\d/;
const MEDIA = 'img, video, iframe, canvas, svg, picture';
function isBlankRow(el) {
  if (el.tagName !== 'SPAN' || el.getAttribute('type') !== 'bbsrow' || /\S/.test(el.textContent)) return false;
  if (el.querySelector(MEDIA)) return false;
  for (const d of el.querySelectorAll('[class]'))
    for (const c of d.classList) if (BG_CLASS.test(c) && c !== 'b0') return false;
  return true;
}

// 不在文章流裡的節點：render/screen.js 把浮動工具（合併圖說，main.css position: fixed）跟列
// 放在同一層，它的位置是視窗座標，跟文章尾端無關（被當成
// 最後一個有內容的節點，卡片被拉到文章中間）。
function outOfFlow(el) {
  const pos = window.getComputedStyle(el).position;
  return pos === 'fixed' || pos === 'absolute';
}

// 好讀累積頁尾端的空白有多高：最後一個有內容的節點（列、合併推文塊、預覽…）的下緣量到
// #mainContainer 的下緣。這段包含 PTT 畫面補的空白列（文章不滿一頁時 pmore 把後面的列畫成
// 空白）、給好讀 footer 的 paddingBottom、給底部推文列的 ::after。卡片往上蓋住這一段 ⇒
// 推文少的文章不用捲就看得到卡片。量的是畫出來的版面，所以讀 DOM（不是讀畫面文字）。
export function trailingBlankPx(container) {
  if (!container || typeof container.getBoundingClientRect !== 'function') return 0;
  const bottom = container.getBoundingClientRect().bottom;
  for (let n = container.lastElementChild; n; n = n.previousElementSibling) {
    const nodes = n.classList.contains(CHUNK_CLASS) ? n.children : [n];
    for (let i = nodes.length - 1; i >= 0; i--) {
      const el = nodes[i];
      if (isBlankRow(el) || !el.getClientRects().length || outOfFlow(el)) continue;
      return Math.max(0, bottom - el.getBoundingClientRect().bottom);
    }
  }
  return 0;
}

function enabled() {
  return easyReadingOn(readValuesWithDefault());
}

// ---------------------------------------------------------------------------
// 控制器
// ---------------------------------------------------------------------------

export function NextArticle(core) {
  this._core = core;
  this._page = null; // the list page the card's row is from (ListSession.listPage, shown_list.js)
  this._currentNum = null; // this article's number on _page
  // The article the reader pulled on from, while a pull runs or holds it:
  // { page, num, article (the reading record's), board }, for a pull-to-refresh
  // over it held (_reopen).
  this._from = null;
  // A skip's wait for the wire (_waitWire), or null.
  this._wireWait = null;
  // The skip's open of the row after a gone one, a task away (_afterGone), or null.
  this._skipTimer = null;
  // A pull-to-refresh over the held article opens it again (_reopen).
  this._reopening = false;
  // A Back made during the open (abandon): its OpenOwner until PTT is where
  // the reader went, else null.
  this._abandoned = null;
  // The list below the article as the Back found it (abandon), until then.
  this._abandonBelow = null;
  this._nav = null; // { entry, timer }
  // The article hold's cover the card sits on after a gone row (_afterGone), or null.
  this._goneHold = null;
  this._el = null;
  this._lastPickRec = null; // _logPick 的去重：同一個錄製器、同一個結果只記一次
  this._lastPickKey = null;
  this._veil = null; // 遮罩 DOM（第一次換文時才建）
  this._veilWait = null; // 換文成功、等新文章畫出來再拿掉遮罩：{ timer }
  this._veilFrame = null; // the frame the veil waits for before it fades, once the article is drawn
  this._veilFade = null; // 淡出中的 timer
  this._layoutRaf = 0; // _scheduleLayout
  // entry：下一篇；null 而 visible ⇒ 終點卡，end＝'last'（列表到底）｜'unknown'（下一篇沒看過）。
  // pull／progress：往下拉的進度（pull_next_article.js），pull＝null｜'pull'｜'armed'（手機
  // 觸控）｜'wheel'（桌機滾輪），progress＝0..1；只改卡片的字與進度條。
  this._state = { visible: false, entry: null, end: null, pending: false, pull: null, progress: null };
  const self = this;
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener('screenSettled', function() {
      self._onSettled();
    });
}

NextArticle.prototype = {
  get state() {
    return this._state;
  },

  _set: function(patch) {
    const next = Object.assign({}, this._state, patch);
    if (Object.keys(patch).every((k) => next[k] === this._state[k])) return;
    this._state = next;
    this._render();
  },

  _hint: function(msg, ms, level) {
    const view = this._core.view;
    if (view && view.flashListHint) view.flashListHint(msg, ms || 3000, level);
  },

  _hide: function() {
    if (this._state.visible) this._set({ visible: false, pull: null, progress: null });
  },

  // 往下拉的進度（pull_next_article.js）：卡片的字改成「再往上拉」／「放開開啟」／「繼續往下
  // 捲」，progress（0..1）畫成卡片底下的進度條。終點卡（沒有下一篇）不接。
  setPull: function(pull, progress) {
    const p = pull === 'pull' || pull === 'armed' || pull === 'wheel' ? pull : null;
    if (p && (!this._state.visible || !this._state.entry)) return;
    const n = p && typeof progress === 'number' ? Math.round(Math.max(0, Math.min(1, progress)) * 100) / 100 : null;
    this._set({ pull: p, progress: n });
  },

  // `ownHold`: the article is held by the card's own gone row (_afterGone),
  // which only the card's next open lifts.
  _wireBusy: function(ownHold) {
    const core = this._core;
    if (ownHold ? core.aidNavigation && core.aidNavigation.active : serializedOpHint(core)) return true;
    if (core.commandQueue && !core.commandQueue.idle) return true;
    return false;
  },

  // 錄製檔：卡片挑了哪一篇、跳過了哪些（why＝list_row_filter#unopenableReason）。每次文章 settle
  // 都會走到 ⇒ 結果沒變就不重記。
  _logPick: function(current, entry, skipped) {
    const rec = this._core.debugRecorder;
    if (!rec) return;
    const info = { current: current, next: entry ? entry.num : null, skipped: skipped };
    const key = JSON.stringify(info);
    if (rec === this._lastPickRec && key === this._lastPickKey) return;
    this._lastPickRec = rec;
    this._lastPickKey = key;
    rec.log('nextArticle.pick', info);
  },

  _inEasyArticleEnd: function() {
    const core = this._core;
    const er = core.easyReading;
    const buf = core.buf;
    return !!(
      buf &&
      buf.pageState === 3 &&
      er &&
      er._enabled &&
      !er._functionMode &&
      !er._reverse &&
      er.easyReadingReachedPageEnd &&
      (buf.pageLines || []).length
    );
  },

  _onSettled: function() {
    const core = this._core;
    const buf = core.buf;
    if (!buf || typeof buf.getRowText !== 'function') return;
    if (core.articleComparison?.hidesFrames) return;
    this._maybeReleaseVeil();
    this._scheduleLayout();
    // A gone row's card stays on the held article while PTT shows its list.
    if (this._goneCover()) return;
    if (!enabled()) {
      this._hide();
      return;
    }
    this.presentArticle();
  },

  // The visible article has reached its end, including when a live layer
  // returns with its existing rows and no new PTT page to render.
  presentArticle: function() {
    const core = this._core;
    const buf = core.buf;
    const view = core.view || {};
    const board = view._articleBoard;
    // A gem item (#325) only copies a post: it is no row of the board's list,
    // so nothing follows it there, even when the board's list shows the post
    // it copies (after 到原文).
    if (core.listSession?.gemArticleShown?.()) {
      this._hide();
      return;
    }
    // An article reached by its code (an article code or link in another
    // article, the jump sheet) was opened from no list: nothing follows it,
    // even when a list of its board was seen and lists it. Back to the
    // article it was jumped from, the card shows there again.
    if (core.aidNavigation?.shownByJump?.()) {
      this._hide();
      return;
    }
    const article = { author: view._articleAuthor, title: view._articleTitle, time: view._articleTime };
    // The list the article was opened from, as the reader saw it (shown_list.js).
    const shown = core.shownList;
    const page = board && buf.pageState === 3 && shown ? shown.pageFor(board) : null;
    // Noted on every article settle, not only at the end: an article read on
    // to by PTT's own keys must be known as no longer the row opened. Not
    // while the card opens one (done notes the row opened).
    const evidence = page && !this._nav ? shown.evidenceFor(page, article) : null;
    if (!evidence || !this._inEasyArticleEnd()) {
      this._hide();
      return;
    }
    const { entries, endNum } = shownListEntries(page);
    const at = findInShownList({ entries, leftAt: page.leftAt }, article, evidence);
    const current = at.found === 'row' ? at.row.num : lastOfOneLeft(at);
    // The row a held pull opens again (_from): the one opened, also when
    // another of its twins may be the article.
    const own = at.found === 'row' ? current : (evidence.opened || evidence.selected)?.num;
    if (current == null) {
      this._hide();
      return;
    }
    const skipped = [];
    const entry = nextEntryAfter(entries, current, listFilterOf(view), skipped);
    this._logPick(current, entry, skipped);
    this._page = page;
    this._currentNum = own;
    if (!entry) {
      // 認得出這篇、卻接不下去：終點卡（不能點），讓人知道是到底了，不是功能壞了。
      const end = listEndsAfter(entries, current, endNum) ? 'last' : 'unknown';
      this._set({ visible: true, entry: null, end: end, pending: false, pull: null, progress: null });
      return;
    }
    this._set({ visible: true, entry: entry, end: null, pending: false });
  },

  open: function() {
    const st = this._state;
    if (!st.visible || !st.entry || this._nav || !this._page) return false;
    return this._open(this._page, st.entry, 0);
  },

  // Open `entry` of the shown list `page`; `skipped`: how many rows PTT no
  // longer lists this pull skipped before it (_afterGone).
  _open: function(page, entry, skipped) {
    const core = this._core;
    // Opened once the article comparison's page is answered, unless the
    // reader has left this article meanwhile (a Back).
    const shown = this._shownArticle();
    const deferred = () => {
      if (this._shownArticle() === shown && !core.navigationStack?.handingOff && !core.articleGestures?.exitUnderlay)
        this._open(page, entry, skipped);
    };
    if (core.articleComparison?.afterPage(deferred)) return true;
    const nav = core.aidNavigation;
    const gone = !!this._goneCover();
    const busy = gone ? null : serializedOpHint(core);
    if (busy || this._wireBusy(gone) || !nav || typeof nav.openRow !== 'function') {
      // A skip waits for the wire under its veil (_waitWire).
      if (gone && skipped && nav && this._waitWire(page, entry, skipped)) return true;
      if (busy) this._hint(busy, 2500, HINT_ERROR);
      this._dropVeil(true);
      if (gone && skipped) this._stayHeld(i18n('stack_articleGone'));
      return false;
    }
    // A row that shows no author or title has no identity to find it by: nothing is sent.
    if (!rowIdentity(entry.text)) {
      this._hint(i18n('list_articleNotLocated'), 4000, HINT_ERROR);
      this._dropVeil(true);
      if (gone) this._offerReopen();
      return false;
    }
    const rr = recordFor(core);
    const bm = rr.begin('next-article');
    const self = this;
    const board = shownListBoard(page);
    // A pull's first open notes the article read: it is what a held pull
    // opens again (_reopen). Skipped rows' opens run over it held.
    if (!skipped) this._from = { page, num: this._currentNum, article: bm.article, board };
    const done = function(result) {
      if (!self._nav || self._nav.entry !== entry) return;
      clearTimeout(self._nav.timer);
      self._nav = null;
      // A Back during the open: the reader is on the list (_abandonEnded).
      if (self._abandoned) {
        rr.end(bm, 'cancel');
        self._set({ pending: false });
        self._abandonEnded(result);
        return;
      }
      const ok = !!(result && result.ok);
      rr.end(bm, ok ? 'done' : 'fail');
      self._set({ pending: false });
      // A row PTT no longer lists: the row after it opens, under the same veil.
      if (!ok && result && result.missed && self._afterGone(page, entry, skipped + 1)) return;
      // 失敗：馬上拿掉遮罩，底下是留在原地的這篇文章與提示（aid_navigation 失敗時把它
      // hold 住）。成功：等好讀把新文章畫出來才拿（_maybeReleaseVeil）。
      if (!ok) {
        self._dropVeil(true);
        self._offerReopen();
        return;
      }
      // The reader's place on the list is the row opened now.
      if (core.shownList) core.shownList.opened(page, entry.num);
      if (skipped) self._hint(i18n('next_article_skipped_gone').replace('{0}', String(skipped)), 3000);
      self._awaitVeilRelease();
    };
    this._nav = {
      entry: entry,
      timer: setTimeout(function() {
        done({ ok: false });
      }, NAV_WATCHDOG_MS)
    };
    this._set({ pending: true, pull: null, progress: null });
    this._still();
    // 遮罩一定要在 start 之前：start 同步就進 functionMode 鏡像原生畫面，先蓋上才不會閃。
    this._showVeil(entry, skipped > 0);
    // The card's row: its number (PTT's when the list read it in) is only
    // where locate starts; search results number their own rows, and the full
    // list moves its numbers up as articles are deleted. A row PTT no longer
    // lists ends the run quietly: _afterGone speaks.
    const started = nav.openRow(board, { ...rowToOpen(page, entry), quietGone: true }, done);
    if (!started) {
      clearTimeout(this._nav.timer);
      this._nav = null;
      rr.end(bm, 'cancel');
      this._set({ pending: false });
      this._dropVeil(true);
      if (gone) this._stayHeld(i18n('stack_articleGone'));
      return false;
    }
    // Over the card's own gone hold, the run holds the article from here on
    // (a failure holds it again): the card goes back to the article and the
    // hold's cover lifts under the veil.
    if (gone) {
      this._goneHold = null;
      this._dock();
      core.articleHold.recovered();
    }
    return true;
  },

  // ── A row PTT no longer lists ───────────────────────────────────────────
  // openRow found the card's row gone from PTT's list: deleted, or (in search
  // results) fallen out of them, which cannot be told apart from here.
  // aid_navigation held this article quietly, PTT on its list. The row after
  // the gone one in the same shown list opens instead, under the veil still
  // up, located on the list PTT shows (aid_navigation#openRow, onList); the
  // hint once it opens counts the rows skipped. `skipped`: the gone rows this
  // pull, this one included. The reader stays on this article, held, with
  // the notice (stack_articleGone) when:
  //   - more than GONE_SKIP_MAX rows were gone: the card offers the row after
  //     the last one, so pulling again reads on;
  //   - the shown list's loaded rows run out: the end card.
  // Returns whether the next row is being opened. This function is the whole
  // branch: other failures (a row PTT shows twice, a timeout, an Enter PTT
  // did not answer) stop as they always did.
  _afterGone: function(page, gone, skipped) {
    const core = this._core;
    const hold = core.articleHold;
    if (!hold || !hold.held || !hold.cover) {
      this._hint(i18n('stack_articleGone'), 4000, HINT_ERROR);
      return false;
    }
    const { entries, endNum } = shownListEntries(page);
    const entry = nextEntryAfter(entries, gone.num, listFilterOf(core.view || {}));
    this._goneHold = hold.cover;
    this._page = page;
    if (entry && skipped <= GONE_SKIP_MAX) {
      // The card waits on the held article under the veil, in case the
      // next open is refused (_open drops the veil then).
      this._set({ visible: true, entry: entry, end: null, pending: false, pull: null, progress: null });
      this._dock();
      const self = this;
      this._skipTimer = setTimeout(function() {
        self._skipTimer = null;
        if (self._state.entry === entry && !self._nav) self._open(page, entry, skipped);
        else if (!self._nav) self._dropVeil(true);
      }, 0);
      return true;
    }
    const end = entry ? null : listEndsAfter(entries, gone.num, endNum) ? 'last' : 'unknown';
    this._set({ visible: true, entry: entry, end: end, pending: false, pull: null, progress: null });
    this._dock();
    this._hint(i18n('stack_articleGone'), 4000, HINT_ERROR);
    return false;
  },

  // A skip's open found the wire taken (the run that found the row gone
  // still ending, or another operation): it waits, the veil up and the
  // article held, then opens the row. Past SKIP_WIRE_WAIT_MS, or when the
  // card or the hold changed meanwhile (a Back left the article, a refresh
  // released it), it stops; still held, the reader stays with the notice.
  // Returns whether it waits.
  _waitWire: function(page, entry, skipped) {
    if (this._wireWait) return true;
    const self = this;
    let left = Math.ceil(SKIP_WIRE_WAIT_MS / SKIP_WIRE_POLL_MS);
    const tick = function() {
      self._wireWait = null;
      if (self._nav) return;
      const still = self._state.entry === entry && !!self._goneCover();
      if (still && !self._wireBusy(true)) {
        self._open(page, entry, skipped);
        return;
      }
      if (still && --left > 0) {
        self._wireWait = setTimeout(tick, SKIP_WIRE_POLL_MS);
        return;
      }
      self._dropVeil(true);
      if (still) self._stayHeld(i18n('stack_articleGone'));
    };
    this._wireWait = setTimeout(tick, SKIP_WIRE_POLL_MS);
    return true;
  },

  // The pull stops on this article, held over its list: the notice, and
  // pull-to-refresh reads it again (_offerReopen).
  _stayHeld: function(notice) {
    this._hint(notice, 4000, HINT_ERROR);
    this._offerReopen();
  },

  // A pull that ended with this article held over the list it was opened
  // from: pull-to-refresh opens this article again from that list
  // (article_hold.js#retryWith).
  _offerReopen: function() {
    const hold = this._core.articleHold;
    if (hold && hold.held && this._from && typeof hold.retryWith === 'function') hold.retryWith(() => this._reopen());
  },

  // Pull-to-refresh over this article held over its list (_offerReopen): it
  // opens again from that list by its row there (aid_navigation#openRow: the
  // full list is reached by its route from any screen, search results only
  // while PTT shows them), at the reading position it was left at (the
  // reading record's 'article-refresh': still at the end if it was there),
  // and the hold lifts. Every layer below stays, as after any refresh. A
  // failure holds it again with its notice. Returns whether it started.
  _reopen: function() {
    const core = this._core;
    const from = this._from;
    const nav = core.aidNavigation;
    if (!from || this._nav || !nav || typeof nav.openRow !== 'function') return false;
    const entry = shownListEntries(from.page).entries.find(e => e.num === from.num);
    if (!entry || !rowIdentity(entry.text)) return false;
    const rr = recordFor(core);
    const bm = rr.begin('article-refresh');
    const self = this;
    const started = nav.openRow(from.board, rowToOpen(from.page, entry), function(result) {
      self._reopening = false;
      if (self._abandoned) {
        rr.end(bm, 'cancel');
        self._abandonEnded(result);
        return;
      }
      const ok = !!(result && result.ok);
      rr.end(bm, ok ? 'done' : 'fail', { article: from.article });
      if (ok) {
        core.shownList?.opened(from.page, from.num);
        core.articleHold?.recovered();
      }
    });
    if (!started) rr.end(bm, 'cancel');
    this._reopening = started;
    return started;
  },

  // ── Back during the open ──────────────────────────────────────────────
  // From the pull's release until the new article is drawn, the reader sees
  // the veil over the article they pulled on from, which the open replaces.
  // A Back meanwhile (Android's Back, the host's, a Back key:
  // article_gestures.js#leaveHeld) leaves that page for the list layer below
  // it at once, as a Back from the article itself would (CONCEPTS.md, "Every
  // page change stacks"): the article is held (article_hold.js), the veil
  // slides away with it, and the open in flight opens nothing more
  // (aid_navigation.js#abandon). The list is live from then on, and PTT's
  // Back waits until the page has slid away and the open has settled
  // (open_owner.js, article_gestures.js#_awaitPtt): an open stopped
  // before its Enter leaves PTT on the list; an article PTT opened all the
  // same is left with ← (article_hold.js#backToList); the exit's own
  // follow-up does the rest (article_gestures.js#_sendHeldBack).

  // Whether an open is under way, from the pull's release until the new
  // article is drawn (_maybeReleaseVeil), a gone row's skip and a reopen
  // over the held article included.
  get opening() {
    return !this._abandoned &&
      !!(this._nav || this._veilWait || this._wireWait || this._skipTimer || this._reopening);
  },

  // Whether PTT is still being brought back from an open the reader left
  // (abandon): the screens it shows until then are that open's.
  get leaving() {
    return !!this._abandoned;
  },

  // The reader left the page during the open (see above). Returns the
  // open's OpenOwner (open_owner.js), which settles once PTT is back on the
  // list ('left'), shows another screen ('elsewhere') or does not answer
  // ('failed'); null when no open was under way. It never settles 'opened':
  // an article PTT opened all the same is left here, with ←.
  abandon: function() {
    if (!this.opening) return null;
    const core = this._core;
    const nav = core.aidNavigation;
    const hold = core.articleHold;
    const running = !!(this._nav || this._reopening) && !!nav && nav.active;
    const landed = !!this._veilWait;
    const owner = this._abandoned = new OpenOwner(PAGE.ARTICLE);
    owner.abandon();
    clearTimeout(this._wireWait);
    this._wireWait = null;
    clearTimeout(this._skipTimer);
    this._skipTimer = null;
    this._clearVeilTimers();
    this._flungAt = null;
    this._unstill(false);
    if (hold && !hold.held) hold.hold({ source: 'nextArticle', reason: 'back', bug: false, quiet: true, parked: running });
    // The list below, read now: once the Back has revealed its layer, the
    // handoff hides it from the hold (article_hold.js#layerBelow).
    this._abandonBelow = hold && hold.held ? hold.layerBelow() : null;
    if (!(running && nav.abandon())) this._abandonEnded({ ok: landed });
    return owner;
  },

  // The open the reader left has ended with `result` (aid_navigation's,
  // { ok: true } when it had landed): an article PTT opened all the same is
  // left for the list below it; then the open settles 'left' when PTT shows
  // that list, 'elsewhere' when it shows another screen (whenAbandonSettled).
  // A key PTT left unanswered (aid_navigation.js#abandon: the screen shown
  // predates it, so it tells nothing of where PTT is): one repaint shows where
  // PTT is now, which settles it the same way, the article it may have opened
  // included. 'failed' when PTT does not answer that or the ←: where it is
  // stays unknown.
  _abandonEnded: function(result) {
    const self = this;
    const core = this._core;
    const hold = core.articleHold;
    const below = this._abandonBelow;
    const settle = function(reason) {
      // This open has ended, whenever its owner settles: a later open's
      // Back has an owner of its own.
      const owner = self._abandoned;
      self._abandoned = null;
      self._abandonBelow = null;
      if (!owner) return;
      if (reason === 'timeout') return void owner.settle('failed');
      // The Back itself may end the open here while an answer of PTT's is
      // still on its way into the screen (#433).
      core.buf.whenSettled(() => owner.settle(below && hold.listBelow(below) ? 'left' : 'elsewhere'));
    };
    const leave = () => hold.backToList(below, settle, settle);
    if (below && result && result.unanswered && hold.held && core.commandQueue) {
      core.commandQueue.enqueue({
        keys: '',
        kind: 'next-article-abandoned-probe',
        fullRepaint: true,
        expect: () => ({ article: core.buf.pageState === 3 }),
        onDone: shown => (shown.article && hold.held ? leave() : settle()),
        onFail: () => settle('timeout'),
        onFlushed: () => settle('timeout')
      });
    } else if (below && result && (result.ok || result.opened) && hold.held) leave();
    else settle(result && result.unanswered ? 'timeout' : null);
  },

  // `fn(result)` runs once the open the reader left has ended and PTT is
  // brought back (_abandonEnded; OpenOwner#whenAbandonSettled). Returns
  // false, keeping nothing, when none is.
  whenAbandonSettled: function(fn) {
    if (!this._abandoned) return false;
    return this._abandoned.whenAbandonSettled(fn);
  },

  // The veil while it shows, for the exit that slides it away with the
  // page the reader leaves; else null.
  veilShown: function() {
    return this._veil && !this._veil.hidden ? this._veil : null;
  },

  // The veil goes at once (the page under it has slid away).
  releaseVeil: function() {
    this._dropVeil(true);
  },

  // The hold's cover the card sits on, while the article is still held by
  // the card's gone row; else null.
  _goneCover: function() {
    const hold = this._core.articleHold;
    if (this._goneHold && hold && hold.held && hold.cover === this._goneHold) return hold.cover;
    this._goneHold = null;
    return null;
  },

  // Put the card where the article is shown: at the end of the gone row's
  // cover (_afterGone), else in `.main` after #screenRoot. A cover that went
  // took the card with it; the next render brings it back.
  _dock: function() {
    const el = this._el;
    if (!el) return;
    const cover = this._goneCover();
    if (cover) {
      if (el.parentNode !== cover.el) cover.appendEnd(el);
      return;
    }
    const view = this._core.view;
    const main = view && view.mainDisplay;
    if (!main || el.parentNode === main) return;
    const anchor = view.screenRoot && view.screenRoot.parentNode === main ? view.screenRoot.nextSibling : null;
    main.insertBefore(el, anchor);
  },

  // ── Stopping the fling ────────────────────────────────────────────────
  // A strong pull flings `.main` on after the finger lifts, and the pull
  // opens the next article from that touchend (openFromPull): the article
  // would be painted into a scroller still moving, landing scrolled down by
  // the fling's tail. Writing scrollTop does not stop a fling. `.main` stops
  // scrolling while the next article opens (_still: overflow hidden; writes
  // to scrollTop, easy reading's paging and restores, still work) and is put
  // at its top once the article is drawn (_maybeReleaseVeil); a failed or
  // cancelled open lets it scroll where it was.
  //
  // Android keeps a fling alive over a scroller that cannot scroll (a phone
  // recording: no scroll while `.main` was locked, then the new article crept
  // down from its top frame by frame, decelerating, with no finger down), so
  // after a pull the lock holds on past the open (_holdStill) until the
  // reader's own input (a touch, which also ends a fling, a click, the wheel
  // or a key) or until _flingBudgetMs after the release. Desktop Chromium
  // ends the fling at the first delta the locked scroller does not take. A
  // fling that outlives the budget still carries the article down; the watch
  // that follows puts the lock back and the article at its top each time,
  // for _flingWatchMs.
  _flingBudgetMs: 2500,
  _flingWatchMs: 3000,

  // The pull's open (pull_next_article): the finger just lifted, and may
  // have flung `.main` on.
  openFromPull: function() {
    this._flungAt = Date.now();
    if (this.open()) return true;
    this._flungAt = null;
    return false;
  },

  _still: function() {
    this._endFlingWatch();
    const main = this._core.view && this._core.view.mainDisplay;
    if (main && main.classList) main.classList.add(NEXT_ARTICLE_STILL_CLASS);
  },

  _unstill: function(toTop) {
    this._endFlingWatch();
    const flungAt = this._flungAt;
    this._flungAt = null;
    const main = this._core.view && this._core.view.mainDisplay;
    if (!main || !main.classList || !main.classList.contains(NEXT_ARTICLE_STILL_CLASS)) return;
    if (toTop) main.scrollTop = 0;
    if (toTop && flungAt != null) this._holdStill(main, flungAt + this._flingBudgetMs - Date.now());
    else main.classList.remove(NEXT_ARTICLE_STILL_CLASS);
  },

  // The article this hold or watch is for: once another shows (a Back),
  // `.main`'s scrolls are not the fling's.
  _shownArticle: function() {
    const core = this._core;
    const view = core.view || {};
    const buf = core.buf;
    return (buf && buf.pageState) + '\n' + view._articleBoard + '\n' + view._articleAuthor + '\n' + view._articleTitle;
  },

  // Keep `main`, locked at its top, still for `ms` more (see above), then
  // watch it. Phases: 'hold' (locked), 'watch' (unlocked, a lock put back
  // while `retry` waits).
  _holdStill: function(main, ms) {
    this._endFlingWatch();
    if (typeof document === 'undefined' || !main.addEventListener) {
      main.classList.remove(NEXT_ARTICLE_STILL_CLASS);
      return;
    }
    const self = this;
    const w = { main: main, phase: 'hold', retry: null, timer: null, off: null, article: this._shownArticle() };
    // The reader's input unlocks at once. touchstart is not passive: the
    // touch waits for this listener, so the unlock lands before the swipe's
    // scroll starts.
    const onInput = function() {
      self._endFlingWatch();
    };
    const inputs = [
      ['touchstart', { capture: true, passive: false }],
      ['pointerdown', { capture: true, passive: true }],
      ['wheel', { capture: true, passive: true }],
      ['keydown', { capture: true }]
    ];
    for (const [t, o] of inputs) document.addEventListener(t, onInput, o);
    const onScroll = function() {
      if (w.phase !== 'watch' || w.retry || main.scrollTop <= 0) return;
      if (self._shownArticle() !== w.article) {
        self._endFlingWatch();
        return;
      }
      self._relock(w);
    };
    main.addEventListener('scroll', onScroll, { passive: true });
    w.off = function() {
      main.removeEventListener('scroll', onScroll, { passive: true });
      for (const [t, o] of inputs) document.removeEventListener(t, onInput, o);
    };
    this._flingWatch = w;
    const watch = function() {
      w.phase = 'watch';
      main.classList.remove(NEXT_ARTICLE_STILL_CLASS);
      if (self._shownArticle() !== w.article) {
        self._endFlingWatch();
        return;
      }
      w.timer = setTimeout(onInput, self._flingWatchMs);
    };
    if (ms > 0) w.timer = setTimeout(watch, ms);
    else watch();
  },

  // A fling outlived the hold: back to the top, locked, and unlocked again a
  // little later; each later wait doubles.
  _relock: function(w) {
    const main = w.main;
    main.classList.add(NEXT_ARTICLE_STILL_CLASS);
    main.scrollTop = 0;
    w.wait = (w.wait || 40) * 2;
    w.retry = setTimeout(function() {
      w.retry = null;
      main.classList.remove(NEXT_ARTICLE_STILL_CLASS);
    }, w.wait);
  },

  // Stop holding and watching; a lock the hold or the watch keeps lifts
  // where `.main` is.
  _endFlingWatch: function() {
    const w = this._flingWatch;
    if (!w) return;
    this._flingWatch = null;
    w.off();
    clearTimeout(w.timer);
    clearTimeout(w.retry);
    if (w.phase === 'hold' || w.retry) w.main.classList.remove(NEXT_ARTICLE_STILL_CLASS);
  },

  // ── 換文遮罩 ────────────────────────────────────────────────────────────
  // 換文是真的走一趟原生鍵（s<板>⏎ → 列表 → <編號>⏎ → ⏎），aid_navigation 途中讓好讀進
  // functionMode 鏡像原生畫面 ⇒ 不蓋住的話會閃過原生的文章頁與列表。遮罩是 body 底下
  // fixed、對齊 `.main` 的不透明層，上面放下一篇的標題（從卡片目前的位置滑到頂端，像把
  // 下一篇捲上來），新文章由好讀畫好後淡出。不碰 #mainContainer、不攔任何渲染。

  // `again`: the veil is up already (a gone row skipped): only its text changes.
  _showVeil: function(entry, again) {
    const view = this._core.view;
    const main = view && view.mainDisplay;
    if (!main || typeof document === 'undefined' || !main.getBoundingClientRect) return;
    const r = screenBox(main);
    if (!r.width || !r.height) return;
    this._clearVeilTimers();
    const veil = this._ensureVeil();
    veil.style.left = r.left + 'px';
    veil.style.top = r.top + 'px';
    veil.style.width = r.width + 'px';
    veil.style.height = r.height + 'px';
    const fs = typeof getComputedStyle === 'function' ? getComputedStyle(main).fontSize : '';
    if (fs) veil.style.fontSize = fs;
    const [label, title, meta] = veil.firstChild.children;
    label.textContent = i18n('next_article_opening');
    title.textContent = (entry.recommend ? entry.recommend + ' ' : '') + entry.title;
    const date = (entry.date || '').trim();
    meta.textContent = entry.author + (date ? ' · ' + date : '');
    // 標題列從卡片現在的位置出發，滑到頂端（CSS transition；prefers-reduced-motion 不滑）。
    const head = veil.firstChild;
    if (again && !veil.hidden) return;
    const card = this._el && !this._el.hidden ? this._el.getBoundingClientRect() : null;
    const from = card ? Math.max(0, Math.min(card.top - r.top, r.height - card.height)) : 0;
    head.style.transition = 'none';
    head.style.transform = from ? 'translateY(' + Math.round(from) + 'px)' : '';
    veil.removeAttribute('data-leaving');
    veil.removeAttribute('data-drawn');
    veil.hidden = false;
    void head.offsetHeight; // 先落地起點，下一行的 transform 才會有 transition
    head.style.transition = '';
    head.style.transform = '';
  },

  _ensureVeil: function() {
    if (this._veil) return this._veil;
    const veil = document.createElement('div');
    veil.id = NEXT_ARTICLE_VEIL_ID;
    veil.hidden = true;
    veil.setAttribute('role', 'status');
    const head = document.createElement('div');
    head.className = 'nextArticleVeilHead';
    for (const cls of ['nextArticleLabel', 'nextArticleTitle', 'nextArticleMeta', 'nextArticleVeilBar']) {
      const s = document.createElement('span');
      s.className = cls;
      head.appendChild(s);
    }
    veil.appendChild(head);
    // 同卡片：不搶 #t 焦點、滑鼠不往 window 傳（App 的滑鼠入口會把它當成點終端機）。
    for (const t of ['mousedown', 'mouseup', 'click']) {
      veil.addEventListener(t, function(e) {
        if (t === 'mousedown') e.preventDefault();
        e.stopPropagation();
      });
    }
    document.body.appendChild(veil);
    this._veil = veil;
    return veil;
  },

  _clearVeilTimers: function() {
    if (this._veilWait) clearTimeout(this._veilWait.timer);
    this._veilWait = null;
    this._veilFrame = null;
    if (this._veilFade) clearTimeout(this._veilFade);
    this._veilFade = null;
  },

  // 換文成功：等好讀把新文章畫出來（_maybeReleaseVeil，每次 settle 也會問），逾時照樣拿掉。
  _awaitVeilRelease: function() {
    if (!this._veil || this._veil.hidden) {
      this._unstill(true);
      return;
    }
    const self = this;
    this._clearVeilTimers();
    this._veilWait = {
      timer: setTimeout(function() {
        self._dropVeil(false);
      }, VEIL_RELEASE_MAX_MS)
    };
    this._maybeReleaseVeil();
  },

  _maybeReleaseVeil: function() {
    if (!this._veilWait || this._nav) return;
    const core = this._core;
    const er = core.easyReading;
    const buf = core.buf;
    if (!(buf && buf.pageState === 3 && er && er._enabled && !er._functionMode)) return;
    clearTimeout(this._veilWait.timer);
    this._veilWait = null;
    // The article is drawn under the veil: from now on every touch is the
    // reader's on the article (#361). `.main` goes to its top and scrolls
    // again (_unstill: a touch unlocks a pull's fling hold before its scroll
    // starts), and the veil lets touches through (CSS [data-drawn]) for the
    // frame it still covers the article and while it fades.
    this._unstill(true);
    if (this._veil && !this._veil.hidden) this._veil.setAttribute('data-drawn', '');
    const self = this;
    const frame = (this._veilFrame = {});
    // 等這一幀畫完再淡出（好讀的 redraw 與這裡在同一個 task 裡）。
    const later = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    later(function() {
      if (self._veilFrame === frame) self._hideVeil(false);
    });
  },

  // immediate：馬上拿掉（失敗、取消）；否則淡出。Either way `.main` scrolls again
  // (_unstill), from its top once the new article is painted.
  _dropVeil: function(immediate) {
    this._unstill(!immediate);
    this._hideVeil(immediate);
  },

  // The veil alone: immediate hides it, else it fades (touches go through
  // it from the start of the fade, CSS [data-leaving]).
  _hideVeil: function(immediate) {
    const veil = this._veil;
    this._clearVeilTimers();
    if (!veil || veil.hidden) return;
    const gone = function() {
      veil.hidden = true;
      veil.removeAttribute('data-leaving');
      veil.removeAttribute('data-drawn');
    };
    if (immediate) {
      gone();
      return;
    }
    veil.setAttribute('data-leaving', '');
    this._veilFade = setTimeout(gone, VEIL_FADE_MS);
  },

  // 卡片 DOM：第一次要顯示時才建，放在 .main 裡 #screenRoot 的後面（_dock）。
  _ensureEl: function() {
    if (this._el) return this._el;
    const view = this._core.view;
    const main = view && view.mainDisplay;
    if (!main || typeof document === 'undefined') return null;
    const el = document.createElement('button');
    el.type = 'button';
    el.id = NEXT_ARTICLE_ID;
    el.hidden = true;
    const label = document.createElement('span');
    label.className = 'nextArticleLabel';
    const title = document.createElement('span');
    title.className = 'nextArticleTitle';
    const meta = document.createElement('span');
    meta.className = 'nextArticleMeta';
    el.append(label, title, meta);
    const self = this;
    // 不搶 #t 的焦點（鍵盤照常操作文章）；App 的滑鼠入口在 window ⇒ 一律不往上傳。
    el.addEventListener('mousedown', function(e) {
      e.preventDefault();
      e.stopPropagation();
    });
    el.addEventListener('mouseup', function(e) {
      e.stopPropagation();
    });
    el.addEventListener('click', function(e) {
      e.stopPropagation();
      self.open();
    });
    this._el = el;
    this._dock();
    // reading_record 量「捲到文末了沒」要扣掉這張卡（trailingPx）。
    view.nextArticleCard = el;
    // 版面跟著變：累積頁長高變矮（補頁、預覽載入、字級）、推文列出現收起（它的 ::after 由
    // React effect 晚一步加上，靠 ResizeObserver 接）。
    const mc = this._mainContainer();
    if (mc && typeof ResizeObserver === 'function') new ResizeObserver(() => self._layout()).observe(mc);
    const bar = this._core.commentBar;
    if (bar && typeof bar.onChange === 'function') bar.onChange(() => self._layout());
    return el;
  },

  _mainContainer: function() {
    const view = this._core.view || {};
    if (view.mainContainer) return view.mainContainer;
    const main = view.mainDisplay;
    return main && typeof main.querySelector === 'function' ? main.querySelector('#mainContainer') : null;
  },

  // 卡片的上下 margin 由 CSS 算（main.css #nextArticleCard），這裡只量兩個事實寫成 CSS 變數：
  //   --next-pull-up       累積頁尾端的空白（trailingBlankPx）：卡片往上蓋住它，接在最後一列
  //                        內容下面，推文少的文章不用捲就看得到；
  //   --next-bottom-inset  .main 下緣被疊在上面的東西蓋掉多高：好讀 footer、底部推文列（位置
  //                        取它自己的 state.bottom）、手機底部導覽列＋軟鍵盤（view.keyboardInset；
  //                        手機的 .main 會延伸到導覽列後面幾 px）。捲到底時卡片要在它們上面。
  _layout: function() {
    const el = this._el;
    if (!el || el.hidden || typeof window === 'undefined') return;
    const core = this._core;
    const view = core.view || {};
    const main = view.mainDisplay;
    let inset = 0;
    if (main && typeof main.getBoundingClientRect === 'function') {
      const bottom = main.getBoundingClientRect().bottom;
      let clear = Math.min(bottom, window.innerHeight - (view.keyboardInset || 0));
      const footer = view.lastRowDiv;
      if (footer && typeof footer.getBoundingClientRect === 'function' && window.getComputedStyle(footer).display !== 'none')
        clear = Math.min(clear, footer.getBoundingClientRect().top);
      const bar = core.commentBar;
      if (bar && bar.state && bar.state.visible)
        clear = Math.min(clear, window.innerHeight - (bar.state.bottom || 0) - COMMENT_BAR_HEIGHT);
      inset = Math.max(0, bottom - clear);
    }
    el.style.setProperty('--next-pull-up', Math.round(trailingBlankPx(this._mainContainer())) + 'px');
    el.style.setProperty('--next-bottom-inset', Math.round(inset) + 'px');
  },

  // settle 之後列的內容可能變了而高度沒變（一頁的文章多了一則推文，填掉一列空白）⇒
  // ResizeObserver 不會叫，等這一幀畫完再量一次。
  _scheduleLayout: function() {
    if (this._layoutRaf || !this._el || typeof requestAnimationFrame !== 'function') return;
    const self = this;
    this._layoutRaf = requestAnimationFrame(function() {
      self._layoutRaf = 0;
      self._layout();
    });
  },

  _render: function() {
    const st = this._state;
    if (!st.visible) {
      if (this._el) {
        this._el.hidden = true;
        this._dock();
      }
      return;
    }
    const el = this._ensureEl();
    if (!el) return;
    this._dock();
    const e = st.entry;
    const [label, title, meta] = el.children;
    if (!e) {
      // 終點卡：不能點（open 要 entry），也不接往下拉。
      el.setAttribute('data-end', st.end || 'unknown');
      el.setAttribute('aria-disabled', 'true');
      el.removeAttribute('data-pull');
      el.removeAttribute('data-pending');
      el.removeAttribute('title');
      el.style.removeProperty('--next-pull');
      label.textContent = i18n('next_article_label');
      title.textContent = i18n(st.end === 'last' ? 'next_article_last' : 'next_article_unknown');
      meta.textContent = i18n(st.end === 'last' ? 'next_article_last_meta' : 'next_article_unknown_meta');
      el.hidden = false;
      this._layout();
      return;
    }
    el.removeAttribute('data-end');
    el.removeAttribute('aria-disabled');
    // 桌機的入口說明（手機沒有 hover）。
    if (this._core.mobile) el.removeAttribute('title');
    else el.title = i18n('next_article_desktop_hint');
    label.textContent = st.pending
      ? i18n('next_article_opening')
      : st.pull === 'armed'
        ? i18n('next_article_release')
        : st.pull === 'pull'
          ? i18n('next_article_pull')
          : st.pull === 'wheel'
            ? i18n('next_article_wheel')
            : i18n('next_article_label');
    if (st.pull && !st.pending) el.setAttribute('data-pull', st.pull);
    else el.removeAttribute('data-pull');
    if (st.pull && !st.pending && st.progress != null) el.style.setProperty('--next-pull', String(st.progress));
    else el.style.removeProperty('--next-pull');
    title.textContent = (e.recommend ? e.recommend + ' ' : '') + e.title;
    const date = (e.date || '').trim();
    meta.textContent = e.author + (date ? ' · ' + date : '');
    if (st.pending) el.setAttribute('data-pending', '');
    else el.removeAttribute('data-pending');
    el.hidden = false;
    this._layout();
  }
};

export function isNextArticleTarget(el) {
  return !!(
    el &&
    typeof el.closest === 'function' &&
    el.closest('#' + NEXT_ARTICLE_ID + ', #' + NEXT_ARTICLE_VEIL_ID)
  );
}

export default NextArticle;
