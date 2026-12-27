// A failed app-driven article operation holds the article (#193): a far
// thread jump, the reopen of an article without a header, fitting the article
// to a new screen size. The reader stays on the article at the reading
// position (a copy of it covers the reading area, see coverWithArticle), sees
// a message naming the cause, the failure is logged as a bug, and nothing
// more is sent: the sessions that would present PTT's screens stay parked and
// keys wait with a message (serializedOpHint). Pull-to-refresh retries from
// what PTT shows. CODING_STANDARDS.md, "A failed check holds the page".
import { coverWithArticle } from './hidden_article_route';
import { refreshTargetOf } from './screen_refresh';
import { searchGateFacts } from './article_search';
import { atPagerStatusRow } from './long_push_gate';
import { parsePagerFooterContext } from './string_util';
import { EMPTY_TOOLBAR_CONTEXT, heldPageContext } from './mobile_toolbar';
import { recordFor } from './reading_record';
import { reportBug } from './bug_event';
import { KEY_LEFT, PRESS_ANY_KEY_RE, boardListOnScreen, titleList } from './page_route';
import { boardNameFromKey } from './screen_titles';
import { HINT_ERROR } from './status_hint';
import { i18n } from './i18n';

const NOTICE_MS = 4000;
// How long easy reading may still mirror PTT's screen after an operation over
// the article has ended, before the article is held there.
export const LANDING_MS = 5000;

// An article the refresh cannot name (one without a header has no board):
// easy reading presents it as PTT shows it, which reads its identity again.
// `gemKey`: the hold is over a gem item (#325) read over that directory.
// gem.c's pager is no READING pager, so its footer never offers 回應: a pager
// without it is the item still shown, read over its directory again (the
// target's gemKey). One with it is a board's article PTT moved on to.
function articleShown(core, gemKey = null) {
  const facts = searchGateFacts(core);
  if (!facts || facts.inputField || core.buf.pageState !== 3) return null;
  const last = core.buf.getRowText(core.buf.rows - 1);
  if (!atPagerStatusRow(last)) return null;
  const context = parsePagerFooterContext(last);
  if (context === 'reading') return { kind: 'article-shown', gemKey: null };
  return gemKey && context === 'unknown' ? { kind: 'article-shown', gemKey } : null;
}

// The gem directory the gem item shown is read over (#325), or null.
function gemItemKey(core) {
  return core.listSession?.gemItemKey?.() || null;
}

// Whether easy reading presents an article now, outside its native mirror.
export function articlePresented(core) {
  const { view, buf } = core;
  return !!(view?.useEasyReadingMode && buf?.startedEasyReading && buf.pageState === 3 &&
    !buf.easyReadingFunctionMode);
}

export class ArticleHold {
  constructor(core) {
    this.core = core;
    this.held = false;
    this.cover = null;
    this.appBar = null;
    // The operation PttChrome runs over the article now (#209), or null.
    this.running = null;
    // The operation has ended while easy reading still mirrors PTT's screen.
    this._landing = null;
    // A copy of the article over the reading area for an operation that opens
    // it again (run's opts.cover), or null.
    this._runCover = null;
    // The article's toolbar context when the operation started.
    this._runContext = null;
    // The gem directory the article held, or the one the operation runs
    // over, is a gem item of (#325), or null: taken before the list session
    // is parked, which lets the directory go.
    this.gemKey = null;
    this._runGemKey = null;
    // The held operation's own retry (retryWith), or null.
    this._retry = null;
  }

  // An operation PttChrome runs itself over an easy-reading article (a long
  // comment, a jump by article code, logging out, ...) drives PTT through
  // native screens. The article stays on screen while it runs: term_view
  // holds every frame that would draw the terminal grid (_navigationHeld),
  // and the App Bar stays the article's, locked. Call before the operation
  // enters easy reading's native mirror. Returns false, holding nothing, when
  // no easy-reading article is shown (easy reading off, a list, a prompt).
  // opts.cover: the operation opens the same article again and restores the
  // reading position (reading_record.restoreArticle). Easy reading reads the
  // reopened article from its top, so a copy of the article as it is now
  // covers the reading area until the restore has been applied (see done).
  run(source, opts) {
    const core = this.core;
    if (this.held || this.running || !articlePresented(core)) return false;
    this._clearLanding();
    this._dropRunCover();
    this.running = source;
    this._runGemKey = gemItemKey(core);
    if (opts && opts.cover) this._runCover = this._copyArticle();
    this.appBar = core._screenContext?.appBar || null;
    this._runContext = core._screenContext || null;
    core._refreshScreenContext?.();
    return true;
  }

  // The operation `source` has ended. The page shown next is easy reading's
  // own (the article again, another article, a list), drawn once easy reading
  // has left its native mirror; a mirror that outlasts LANDING_MS is a screen
  // easy reading cannot present, and the article is held there.
  // opts.uncover: the run's cover goes at once, the page shown next taking
  // its place by itself (an article found by its code slides in over the
  // stack's own copy of this one, #281).
  done(source, opts) {
    if (!source || this.running !== source) return;
    this.running = null;
    const buf = this.core.buf;
    if (buf.easyReadingFunctionMode) this.core.easyReading?.settleFunctionMode();
    if (buf.easyReadingFunctionMode) {
      this._landing = { source, timer: setTimeout(() => this._landed(), LANDING_MS) };
    } else {
      this._released();
    }
    if (opts && opts.uncover) this._dropRunCover();
    else if (this._runCover) this._liftRunCoverWhenRestored();
  }

  // The run's cover (run's opts.cover) lifts once easy reading presents the
  // article again with the reading position applied, checked every frame; past
  // LANDING_MS it lifts anyway (a mirror that outlasts it is held, _landed).
  _liftRunCoverWhenRestored() {
    const core = this.core;
    const cover = this._runCover;
    const until = Date.now() + LANDING_MS;
    const check = () => {
      if (this._runCover !== cover) return;
      const restored = !core.buf.easyReadingFunctionMode && !core.easyReading?.restorePending?.();
      if (restored || Date.now() >= until) return void this._dropRunCover();
      requestAnimationFrame(check);
    };
    check();
  }

  // The run's cover, handed to a hold that keeps it, or null.
  _takeRunCover() {
    const cover = this._runCover;
    this._runCover = null;
    return cover || undefined;
  }

  _dropRunCover() {
    this._takeRunCover()?.destroy();
  }

  // The operation `source` failed: the article stays shown, held (see hold),
  // with `text`, the message itself, or the message key `message`. `parked`:
  // the operation's sessions are still parked (see hold).
  fail(source, { reason, message, text, parked = false }) {
    if (!source || this.running !== source) return false;
    this.hold({ source, reason, message, text, cover: this._takeRunCover(), appBar: this.appBar, parked });
    this.core.view.navigationEnded?.();
    return true;
  }

  // Whether term_view holds the grid frames (_navigationHeld): for an
  // operation, and under a held article, so that the page under the cover is
  // still the article when the hold is released.
  get holding() {
    return this.held || !!this.running || !!(this._landing && this.core.buf.easyReadingFunctionMode);
  }

  _landed() {
    const landing = this._landing;
    this._landing = null;
    if (!landing) return;
    if (!this.core.buf.easyReadingFunctionMode) {
      this._released();
      return;
    }
    this.hold({ source: landing.source, reason: 'unpresented', message: 'articleHold_unpresented',
      cover: this._takeRunCover(), appBar: this.appBar, parked: true });
    this.core.view.navigationEnded?.();
  }

  _clearLanding() {
    if (this._landing) clearTimeout(this._landing.timer);
    this._landing = null;
  }

  _released() {
    if (!this.held) this.appBar = null;
    this._runGemKey = null;
    this.core._refreshScreenContext?.();
    this.core.view.navigationEnded?.();
  }

  // `source`, `reason`: the bug event; `message`: the message key naming the
  // cause, or `text`: the message itself; `cover`: the copy of the article
  // already on screen, or none to copy the article shown now (a covered run's
  // cover, when one is up: an operation inside the run, such as the AID
  // navigation of a jump by code, may hold the article itself); `parked`:
  // the caller already parked the sessions and entered the native mirror;
  // `bug`: false when the stop is by design, which is no bug event; `quiet`:
  // no notice flashes, the caller speaks.
  hold({ source, reason, message, text, cover, appBar, parked = false, bug = true, quiet = false }) {
    const core = this.core;
    if (this._runCover) {
      if (cover) this._dropRunCover();
      else cover = this._takeRunCover();
    }
    if (bug) reportBug(core, source, reason, {});
    this.running = null;
    const runGemKey = this._runGemKey;
    this._runGemKey = null;
    this._clearLanding();
    if (this.held) {
      cover?.destroy();
    } else {
      this.held = true;
      this.gemKey = runGemKey || gemItemKey(core);
      this.cover = cover || this._copyArticle();
      this.appBar = appBar || core._screenContext?.appBar || null;
      if (!parked) {
        core.easyReading?._enterFunctionMode();
        core.listSession?.beginExternalNavigation({ fromIdle: true });
        core.boardListSession?.beginExternalNavigation();
      }
      core._refreshScreenContext?.();
    }
    if (!quiet) core.view.flashListHint?.(text || i18n(message), NOTICE_MS, HINT_ERROR);
  }

  // The copy goes where the article shows: off the screen with a page a Back
  // has left, whose list it must not cover. One a finger moves (#455) takes the
  // copy along (opening_page.js), so that one starts from the article's place.
  _copyArticle() {
    const { view, articleGestures } = this.core;
    return coverWithArticle(view, { inPlace: !!articleGestures?.opening });
  }

  // The App Bar stays the article's, and while an operation runs the toolbar
  // its own too, greyed (heldPageContext); once held, only refresh runs.
  toolbarContext() {
    if (this.running && !this.held) {
      return heldPageContext({ ...this._runContext, appBar: this.appBar || EMPTY_TOOLBAR_CONTEXT.appBar });
    }
    if (!this.held) return null;
    return {
      ...EMPTY_TOOLBAR_CONTEXT, appBar: this.appBar || EMPTY_TOOLBAR_CONTEXT.appBar, refresh: true, locked: true
    };
  }

  // Pull-to-refresh: what PTT shows under the held article decides, by the
  // refresh's own reading of the screen. An article is reopened by the
  // article refresh, which restores the reading position; a list or the home
  // dashboard is presented as it is, and so is an article the refresh cannot
  // name. A screen neither can read keeps the hold: no key is guessed. Returns
  // true when the hold was released.
  retry() {
    if (!this.held) return false;
    const core = this.core;
    // Over the list layer the article was opened from, the operation that
    // held it opens the article again from that list (retryWith), from
    // whatever screen PTT shows: it refuses what it cannot reach.
    if (this._retry && this.layerBelow()) {
      // A box PTT left over that list is closed first (closeBox).
      const box = this.boxBelow();
      if (box) {
        const retry = this._retry;
        const failed = () => core.view.flashListHint?.(i18n('articleHold_retryTimeout'), NOTICE_MS, HINT_ERROR);
        this.closeBox(box, () => this.held && this._retry === retry && !retry() && failed(), failed);
        return true;
      }
      if (this._retry()) return true;
    }
    // The article an operation PTT was lost on left, or a failed recovery of
    // it (aid_navigation._recover), is opened again by its code from wherever
    // PTT is: what PTT shows by then can be a late answer's page.
    if (core.aidNavigation?.retryRecovery?.()) return true;
    // A gem item is never refreshed as its board's article: PTT showing it
    // still is presented as it is (articleShown).
    const gemShown = this.gemKey ? articleShown(core, this.gemKey) : null;
    const target = (gemShown?.gemKey && gemShown) || refreshTargetOf(core) || articleShown(core);
    if (!target) {
      reportBug(core, 'articleHold', 'unknownScreen', { pageState: core.buf?.pageState ?? null });
      core.view.flashListHint?.(i18n('articleHold_unknownScreen'), NOTICE_MS, HINT_ERROR);
      return false;
    }
    this._release();
    if (target.kind === 'article' && core.aidNavigation?.refresh()) return true;
    core.easyReading?.settleFunctionMode();
    if (target.kind === 'article-shown') {
      // The item is read over its directory again once PTT shows it
      // (list_session._handoffArticle).
      if (target.gemKey) core.listSession?.noteGemRoute?.(target.gemKey);
      this._repaint();
      return true;
    }
    // Held over an article in easy reading (a resize), the list session could
    // not take part; easy reading has left the article now, so it can.
    if (target.kind === 'article-list' && core.listSession?.state === 'idle') {
      core.listSession.beginExternalNavigation({ fromIdle: true });
    }
    recordFor(core).releaseExternal({ landed: true });
    return true;
  }

  // The held operation's own retry for a pull while PTT shows the list the
  // article was opened from (listBelow): `fn()` opens the article again from
  // that list, keeping the reader's layers, and returns whether it started.
  // A failed open holds the article again; the retry stays until the hold
  // is released.
  retryWith(fn) {
    if (this.held) this._retry = typeof fn === 'function' ? fn : null;
  }

  // The list the held article was opened from (#361: an open from that
  // list, such as the next-article card's, stopped): { layer, board, list }
  // of the live layer right below the article
  // (NavigationStack.articleListLayer), whatever PTT shows, or null.
  layerBelow() {
    if (!this.held) return null;
    const layer = this.core.navigationStack?.articleListLayer?.();
    const page = layer?.listPage?.session;
    const board = page ? boardNameFromKey(page.boardName) : null;
    return board ? { layer, board, list: page.selectMode ? 'results' : 'full' } : null;
  }

  // The list below the held article (layerBelow) when PTT shows it, as an
  // open from it that stopped leaves it, or null. Search results count while
  // PTT shows the board's full list too: PTT left them (a jump by article
  // code from an article opened from them goes through the full list), and
  // their search runs again there once the results layer is revealed, as
  // for any Back to a results layer (list_session repeat-layer-search).
  // `below`: that list as layerBelow gave it before a Back revealed its layer
  // (the handoff then hides the layer from layerBelow).
  listBelow(below = this.layerBelow()) {
    if (!below || this.core.buf?.pageState !== 2) return null;
    const shown = boardListOnScreen(this.core.buf, below.board);
    return shown === below.list || (below.list === 'results' && shown === 'full') ? below : null;
  }

  // A pressanykey box PTT left over the list below the held article (an open
  // from it answered with a message: vtuikit.c#vmsg over the list): that
  // list (layerBelow) when PTT shows its title row under the box, or null.
  // `below` as for listBelow.
  boxBelow(below = this.layerBelow()) {
    const buf = this.core.buf;
    if (!below || typeof buf?.getRowText !== 'function') return null;
    if (!PRESS_ANY_KEY_RE.test(buf.getRowText(buf.rows - 1, 0, buf.cols))) return null;
    return titleList(buf.getRowText(0, 0, buf.cols), below.board.toLowerCase()) ? below : null;
  }

  // Closes that box (boxBelow) with one key, as the page route closes PTT's
  // boxes (Space: were the box already gone, a page down on the list), then
  // `onList()` once PTT shows `below`'s list again, or `onFail(reason)`.
  closeBox(below, onList, onFail) {
    const buf = this.core.buf;
    this.core.commandQueue.enqueue({
      keys: ' ',
      kind: 'article-hold-box',
      fullRepaint: true,
      expect: () => boardListOnScreen(buf, below.board) === below.list && !PRESS_ANY_KEY_RE.test(buf.getRowText(buf.rows - 1, 0, buf.cols)),
      onDone: () => onList?.(),
      onFail: reason => onFail?.(reason)
    });
  }

  // PTT shows the article an open from the list below (layerBelow) opened
  // after the reader had left it (next_article.js#abandon): ←, which
  // returns from an article to the list it was opened from (search results
  // stay), then `onList()` once PTT shows `below`'s list, or
  // `onFail(reason)`.
  backToList(below, onList, onFail) {
    const buf = this.core.buf;
    this.core.commandQueue.enqueue({
      keys: KEY_LEFT,
      kind: 'article-hold-back',
      fullRepaint: true,
      expect: () => buf.pageState === 2 && boardListOnScreen(buf, below.board) === below.list,
      onDone: () => onList?.(),
      onFail: reason => onFail?.(reason)
    });
  }

  // Back from the held article to the list below it (layerBelow), which a
  // Back has revealed: no key is sent. The hold is released and the list
  // session takes PTT's list over, showing the revealed layer's rows
  // (list_session.endExternalNavigation, #358). When PTT shows another screen
  // (listBelow fails), the caller closes PTT's box over the list (closeBox)
  // or brings PTT to the list by its route.
  // Returns whether it left.
  leaveToList() {
    if (!this.held) return false;
    const core = this.core;
    this._release();
    core.easyReading?.settleFunctionMode();
    recordFor(core).releaseExternal();
    return true;
  }

  // PTT is back on the article a failed operation left (aid_navigation._recover):
  // the cover lifts and the article is easy reading's own again.
  recovered() {
    if (!this.held) return;
    this._release();
  }

  // A repaint settles the screen, which reads the article's identity again
  // (headerless_reopen). One PTT never answers holds the article again.
  _repaint() {
    this.core.commandQueue.enqueue({
      keys: '\f',
      kind: 'article-retry',
      expect: () => true,
      onFail: reason => this.hold({ source: 'articleHold', reason: `repaint: ${reason || 'timeout'}`, message: 'articleHold_retryTimeout' })
    });
  }

  // Disconnection: an operation still running goes on without the hold.
  reset() {
    this._clearLanding();
    this._dropRunCover();
    const running = this.running;
    this.running = null;
    if (this.held) this._release();
    else if (running) this._released();
  }

  _release() {
    this.held = false;
    this.gemKey = null;
    this._retry = null;
    this.cover?.destroy();
    this.cover = null;
    this.appBar = null;
    this.core.aidNavigation?.recoverBy?.(null);
    this.core._refreshScreenContext?.();
    this.core.view.navigationEnded?.();
  }
}
