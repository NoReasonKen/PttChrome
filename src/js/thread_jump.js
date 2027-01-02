// Far same-thread jumps from an article (#65). PTT's thread jump scans at most
// THREAD_SEARCH_RANGE (500) records from the article being read and treats a
// target beyond that as missing: `[` and `=` show the same article again, `]`
// returns to the article list, and `=` stops on the earliest reply it passed.
// The same-thread search narrows the list to the thread, where the target is
// always in range.
import { articleContextFromListRow, articleContextFromScreen, pageArticleNums } from './comment_parse';
import { rowIdentity, sameRow } from './row_identity';
import { checkCursorAnchor, subjectKey } from './long_push_anchor';
import { postInfoQueryStep } from './aid_navigation';
import { KEY_DISMISS } from './screen_dismiss';
import { findOnPttPage, placeOfRow } from './article_position';
import { parseStatusRow } from './string_util';
import { HiddenArticleRoute } from './hidden_article_route';
import { isBoardArticleList, isSearchResultsFrame, searchResultsLanded } from './search_results_screen';
import { readSearchResultsContext } from './search_results_context';
import { createUnderlay, raiseSurfaces, releaseSurfaces, slideSurfaces, freezeScroll } from './stack_motion';
import { STACK_NOTICE_MS } from './stack_layer';
import { PAGE } from './page_stack';
import { recordFor } from './reading_record';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { sameBoard } from './screen_titles';
import { i18n } from './i18n';

const KEYS = { '[': '[', '-': '[', ']': ']', '+': ']', '=': '=' };

// The pager's same-thread key for `key`, its aliases included, or null.
export function threadJumpKey(key) {
  return KEYS[key] || null;
}

// PTT's subject(): a reply or forward of the thread's original.
const REPLY_TITLE = /^(?:re|fw):/i;

// The answer to thread key `key` followed by a redraw, read on its frame.
// `source` is the article the jump started from: { author, title, time }.
//   'landed': another article, so the jump landed;
//   'reply':  a first-in-thread jump on a reply: PTT falls back to the
//             earliest reply it passed when the original lies beyond its range;
//   'same':   the source again, so PTT found nothing within its range;
//   'list':   the article list, the same for a next-in-thread jump;
//   null:     not an answer yet.
export function threadAnswer(facts, source, key) {
  if (facts.kind === 'clean-list') return 'list';
  const rows = facts.rowTexts;
  const status = parseStatusRow(rows[facts.rows - 1] || '');
  if (facts.kind !== 'article' && !status) return null;
  const shown = articleContextFromScreen(rows[0], rows[1], status, rows.slice(2, 4));
  if (!shown?.title) return 'landed';
  if (shown.author === source.author && shown.title === source.title && shown.time === source.time) return 'same';
  return key === '=' && REPLY_TITLE.test(shown.title) ? 'reply' : 'landed';
}

const rowNums = facts => pageArticleNums(facts.rowTexts, facts.curY).slice(3, facts.rows - 1);

// The result number of the row whose row identity is `key` (row_identity.js),
// or null when it is not on the page or not unique.
export function findResultRow(facts, key) {
  return findOnPttPage(placeOfRow(key), facts).num ?? null;
}

// The first result number on the page, or null.
export function resultsTopNum(facts) {
  return rowNums(facts).find(num => num != null) ?? null;
}

// How many result pages above the last one the source is looked for.
const MAX_RESULT_PAGES = 10;
const LIST_BACK = '\x1b[D';
const PAGE_UP = '\x1b[5~';

const MODAL_SOURCE = 'threadJump';

const cursorText = facts => facts.rowTexts[facts.curY] || '';

// One same-thread jump typed in an easy-reading article. The key goes out with
// a redraw; when PTT answers that it found nothing, the jump continues through
// the same-thread search and lands where a jump in range would have: the full
// article list underneath, the cursor on the target, the target open. The
// source article stays on screen under its own App Bar, with the progress bar
// running, until the target shows; reader input waits (serializedOpHint).
export class ThreadJump extends HiddenArticleRoute {
  constructor(core) {
    super(core, { name: 'threadJump', kind: 'thread-jump', failed: 'threadJump_failed' });
    this.slide = null;
    // The article the jump started from, as a page of the stack that its cover
    // is the layer of (NavigationStack.articleShown), or null.
    this.left = null;
    // Whether that article was opened by its code: it has no list to go back to.
    this.byCode = false;
    // The reader's place in it, where it is no layer and may be opened again.
    this.bookmark = null;
    this.reopens = false;
  }

  // Takes `key` when it is a same-thread key and the article on screen can be
  // told apart from its neighbours. Returns true when it sent the key.
  start(key) {
    const core = this.core;
    const view = core.view;
    const k = threadJumpKey(key);
    const source = { author: view._articleAuthor, title: view._articleTitle, time: view._articleTime, board: view._articleBoard };
    if (!k || this.active || !core.commandQueue || !core.conn?.isConnected || core.buf.pageState !== 3 ||
        !source.author || !source.title || !source.time || !source.board) return false;
    this.key = k;
    this.source = source;
    // Opened from verified search results, whose caption can be an ordinary
    // list's: the jump searched the list it was opened from.
    this.inResults = !!readSearchResultsContext(core, source.board);
    // The list below follows the landing to the thread's first article.
    const stack = core.navigationStack;
    if (stack) stack.firstInThread = k === '=';
    this.left = stack?.articleShown?.() || null;
    this.byCode = !!stack?.openedByCode?.();
    // Before the hold: easy reading's function mode freezes the reader's row.
    if (k === ']' && this.byCode && !this.left) this.bookmark = recordFor(core).begin('thread-none', { view, buf: core.buf });
    this._begin(core._screenContext?.appBar || null);
    this._enqueue({
      keys: k,
      kind: 'thread-jump',
      expect: (snapshot, facts) => {
        const answer = threadAnswer(facts, source, k);
        return answer && { answer, facts };
      },
      onDone: ({ answer, facts }) => {
        // Within search results PTT's answer stands: nothing lies out of range.
        if (answer === 'landed' || (this.inResults && answer !== 'list')) return this._end();
        this._hold();
        if (answer === 'list') this._fromList(facts);
        else this._enqueue({ keys: LIST_BACK, kind: 'thread-jump-list', expect: (snapshot, facts) => this._fullList(facts), onDone: facts => this._fromList(facts) });
      }
    });
    return true;
  }

  _fullList(facts) {
    const board = this.source.board;
    return isBoardArticleList(facts, board) && !isSearchResultsFrame(facts, board, false) &&
      facts.curY >= 3 && facts.curY < facts.rows - 1 && facts;
  }

  // The list Left returned to, the cursor on the source article: the full
  // list, or a subset whose answer stands.
  _fromList(facts) {
    const board = this.source.board;
    const key = rowIdentity(cursorText(facts));
    // Opened from search results, the jump already searched the thread.
    if (this.inResults || isSearchResultsFrame(facts, board, false) || !key)
      return this._native(false, facts);
    this.sourceNum = facts.cursorRowNum ?? pageArticleNums(facts.rowTexts, facts.curY)[facts.curY];
    this.sourceKey = key;
    this._enqueue({
      keys: 'S',
      kind: 'thread-jump-search',
      expect: (snapshot, facts) => searchResultsLanded(facts, board) && facts,
      onDone: facts => this._locate(facts, 0)
    });
  }

  _locate(facts, pages) {
    const num = findResultRow(facts, this.sourceKey);
    if (num != null) return this._moveInResults(num);
    if ((resultsTopNum(facts) ?? 1) > 1 && pages < MAX_RESULT_PAGES) {
      return this._enqueue({
        keys: PAGE_UP,
        kind: 'thread-jump-page',
        expect: (snapshot, facts) => searchResultsLanded(facts, this.source.board) && facts,
        onDone: facts => this._locate(facts, pages + 1)
      });
    }
    this._native(true);
  }

  // Within the results the target is in range; leaving them keeps the
  // cursor on it in the full list.
  _moveInResults(num) {
    this._enqueue({
      keys: num + '\r' + this.key + LIST_BACK,
      kind: 'thread-jump-move',
      expect: (snapshot, facts) => this._fullList(facts),
      onDone: facts => {
        const same = sameRow(this.sourceKey, cursorText(facts)) === 'same';
        if (same && this.key === ']') return this._finishAtList(facts);
        this._open('\r', articleContextFromListRow(cursorText(facts), this.source.board));
      }
    });
  }

  // Nothing to land on: PTT's own answer, the same article again for `[` and
  // `=`, the list for `]`. `inResults`: the source is selected again first;
  // otherwise `facts` is that list.
  _native(inResults, facts = null) {
    if (inResults && this.sourceNum == null) return this._fail('source row number unknown');
    const select = inResults ? LIST_BACK + this.sourceNum + '\r' : '';
    if (this.key !== ']') return this._open(select + '\r');
    if (!select) return this._finishAtList(facts);
    this._enqueue({ keys: select, kind: 'thread-jump-select', expect: (snapshot, facts) => this._fullList(facts), onDone: facts => this._finishAtList(facts) });
  }

  // The list is on screen (`facts`), PTT's cursor on the article left; when PTT
  // answered with it, no settle follows the hold to take the article's easy
  // reading off it. An article opened by its code was opened from no list: the
  // reader stays on it (#587).
  _finishAtList(facts) {
    if (this.byCode && this.left) return this._withCode(facts, () => this._stay(() => i18n('threadJump_noLater'), { failed: false }) || this._toList());
    // With no layers (desktop) it is opened again behind its cover.
    if (this.bookmark && this._onSource(facts)) {
      this.reopens = true;
      return this._open('\r', articleContextFromListRow(cursorText(facts), this.source.board));
    }
    this._toList();
  }

  // The article the jump started from is open again, at the reader's line.
  _landed() {
    if (!this.reopens) return;
    recordFor(this.core).end(this.bookmark, 'done', { only: 'article' });
    this.core.view.flashListHint?.(i18n('threadJump_noLater'), STACK_NOTICE_MS);
  }

  // PTT's cursor is on the row of the article the jump started from.
  _onSource(facts) {
    const { author, title } = this.source;
    return checkCursorAnchor(facts, { author: author.toLowerCase(), subject: subjectKey(title) }) === 'ok';
  }

  // Nothing later for an article opened by its code: PTT is brought back to it
  // by that code, which PTT's info box (`Q`) on its row gives when the article
  // has not shown it. The row is checked to be the article's own first; without
  // a code the article is kept all the same.
  _withCode(facts, then) {
    const { board } = this.source;
    if (this.left.post || !this._onSource(facts)) return then();
    this._enqueue({
      ...postInfoQueryStep(),
      kind: 'thread-jump-code',
      onDone: ({ info }) => {
        if (info?.board && sameBoard(info.board, board)) this.core.navigationStack.notePost(this.left, info);
        // The box closes with any key; the list is behind it.
        this._enqueue({ keys: KEY_DISMISS, kind: 'thread-jump-code-close', expect: (snapshot, facts) => this._fullList(facts), onDone: then, onFail: then });
      },
      onFail: then
    });
  }

  // The article the jump started from stays on screen, kept apart from PTT
  // (NavigationStack.keepApart): its cover is its layer now. Returns whether it
  // does.
  _stay(notice, options) {
    const page = this.pageShown();
    if (!page) return false;
    this.active = false;
    this.core.holdBusy?.(false);
    if (!this.core.articleGestures?.keepApart?.(page, notice, options)) {
      this.active = true;
      return false;
    }
    this.yieldCover();
    // PTT's own screen, under the article now.
    this.core.easyReading?.settleFunctionMode();
    recordFor(this.core).releaseExternal();
    return true;
  }

  // The page the reader sees while the jump runs, with its layer, or null.
  pageShown() {
    return this.active && !this.slide && this.left && this.cover ? { ...this.left, layer: this.cover } : null;
  }

  // The cover is a layer of the page stack now: the jump is over.
  yieldCover() {
    this.cover?.uncover();
    this.cover = null;
    this._end();
  }

  // The far move's check failed (#193). An article opened by its code stays as
  // one PTT is brought back to, with the pages below it.
  _fail(reason = 'failed') {
    if (!this.active) return;
    const notice = refreshes => i18n(refreshes ? 'threadJump_failed' : 'stack_pttNotFollowingReopen');
    if (this.byCode && this.core.conn?.isConnected && this._stay(notice, { reason })) return;
    super._fail(reason);
  }

  _toList() {
    this.core.easyReading?.settleFunctionMode();
    this.core.aidNavigation?.leftForList?.();
    if (this._slideToList()) return;
    this.active = false;
    recordFor(this.core).releaseExternal();
    this._end();
  }

  // Under article-list easy reading, the source slides away as on Back, over
  // the list it was opened from, selected at the source, or the dark fallback
  // when that list has no live layer with the source's row, and the list takes
  // over once its session presents it again.
  _slideToList() {
    const core = this.core;
    const stack = core.navigationStack;
    if (!this.cover || !stack || !easyReadingOn(readValuesWithDefault())) return false;
    const layer = stack.revealable();
    const underlay = createUnderlay(core, layer, stack.title, stack.appBar);
    const surfaces = raiseSurfaces([this.cover.el, document.getElementById('mobileAppBar')]);
    freezeScroll(this.cover.el);
    const giveUp = slideSurfaces(surfaces, window.innerWidth, () => {
      stack.begin({
        level: PAGE.ARTICLE,
        // PTT already shows the list: the parked session presents it.
        send: () => {
          this.active = false;
          core.holdBusy?.(false);
          core.setModalOpen(MODAL_SOURCE, true);
          recordFor(core).releaseExternal();
          return true;
        },
        finish: () => this._end(),
        cancel: () => this._end(),
        hint: () => core.view.flashListHint?.(i18n('stack_handoffTimeout'), STACK_NOTICE_MS)
      });
    });
    this.slide = { underlay, surfaces, giveUp };
    return true;
  }

  _removeSlide() {
    const slide = this.slide;
    if (!slide) return;
    this.slide = null;
    slide.giveUp();
    releaseSurfaces(slide.surfaces);
    slide.underlay.remove();
    this.core.setModalOpen(MODAL_SOURCE, false);
  }

  _end() {
    this._removeSlide();
    this.left = null;
    this.bookmark = null;
    this.reopens = false;
    super._end();
  }
}
