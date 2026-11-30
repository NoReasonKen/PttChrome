import { searchGateFacts, buildSearchSteps, searchKindOfKey, isSearchPromptFrame } from './article_search';
import { parsePagerFooterContext } from './string_util';
import { SLOW_STEP_BUDGET, AID_NOT_FOUND_RE } from './aid_navigation';
import { parseBoardName, boardNameFromKey, sameBoard } from './screen_titles';
import { serializedOpHint } from './serialized_op_gate';
import { recordFor } from './reading_record';
import {
  searchedFrom, backStep, returned, returnMissing, rebuilt,
  stoppedAtBoardList, reopenedAfterEmptySearch, observe,
  recoveryTarget, recoveryRecord, recovered, followsPlan
} from './search_trail';
import { takeStoredRecovery, storeRecovery } from './search_trail_storage';
import { i18n } from './i18n';
import {
  isBoardArticleList as boardList, isSearchResultsFrame as resultList, searchResultsLanded, showsDigestFooter,
  SEARCH_RESULT_NOTICE as MESSAGE
} from './search_results_screen';
import { recordSearchResults, readSearchResultsContext, clearSearchResultsContext, isDigestSearch } from './search_results_context';
import { listEntryOf } from './split_reader';
import { landedOn } from './next_article';
import { footerCaption } from './screen_captions';
import { PAGE } from './page_stack';
import { coverWithArticle } from './hidden_article_route';
import { EMPTY_TOOLBAR_CONTEXT } from './mobile_toolbar';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';

const PRESS_ANY_KEY = /(?:請)?按任意鍵繼續|請按 空白鍵 繼續/;
// Results the easy-reading list has not presented by then show as they are.
const COVER_BOUND_MS = 5000;
const KEY_LEFT = '\x1b[D';
// A new author search, not a condition added to results (read.c#ask_filter_predicate).
const FRESH_AUTHOR_PROMPT = /^搜尋作者: /;
const LIST_BACK_KEYS = ['ArrowLeft', 'q', 'e'];
const ARTICLE_BACK_KEYS = ['ArrowLeft', 'q'];
const keep = trail => trail;

// The parsed identity of the article header on screen: { board, author, title }.
export function articleIdentity(core) {
  const view = core.view;
  return { board: view._articleBoard, author: view._articleAuthor, title: view._articleTitle };
}

// The digest is no full list either (#328).
const fullBoardList = (facts, board) => boardList(facts, board) && !resultList(facts, board) && !showsDigestFooter(facts);
// The board's digest, itself or a search made in it: the caption is the same.
const digestList = (facts, board) => showsDigestFooter(facts) && boardList(facts, board);

// Own article -> whole-board query -> source return transactions and their
// bounded search trail (search_trail.js). Native Back from
// a result article remains native; search backtracking replaces only the exits
// whose native destination would leave the trail: a result list returns to
// its source by verified AID, and a reopened source (or its board-list
// fallback) rebuilds the results it belonged to.
export class ArticleShortcutSearch {
  constructor(core) {
    this.core = core;
    this._active = false;
    this.trail = null;
    // A trail waiting for its reconnect-resume plan: { trail, target }. It is
    // inactive (Back and settles ignore it) until that plan's own transaction
    // lands on exactly its target (search_trail.recovered).
    this.suspended = null;
    // The source article over the screen while its search runs, under the
    // App Bar it had (#83).
    this.cover = null;
    this.coverAppBar = null;
    this._uncoverTimer = null;
    this._explainLater = false;
    this._stored = takeStoredRecovery();
    this._settled = () => this.noteSettle();
    core.buf.addEventListener('screenSettled', this._settled);
  }

  get active() {
    return this._active;
  }

  // The end of a search, whatever its path, lets the view draw the screen it
  // held back while the search drove PTT (term_view.navigationEnded, #157).
  set active(value) {
    const ended = this._active && !value;
    this._active = !!value;
    if (ended) this.core.view?.navigationEnded?.();
  }

  // Returns the notice shown, for an owner that shows it again later.
  _hint(key) {
    const notice = { message: i18n(key), duration: 5000 };
    this.core.view.flashListHint(notice.message, notice.duration);
    return notice;
  }

  _resultsHint(kind) {
    this._hint(kind === 'author' ? 'articleShortcutSearch_results' : 'articleShortcutSearch_threadResults');
  }

  _begin(op) {
    this.active = true;
    this.op = op;
    const core = this.core;
    if (core.buf.pageState === 3) core.easyReading._enterFunctionMode();
    core.listSession?.beginExternalNavigation();
    core.boardListSession?.beginExternalNavigation();
  }

  start(kind = 'author') {
    const core = this.core;
    const article = articleIdentity(core);
    if (!['author', 'thread'].includes(kind) || serializedOpHint(core) || core.modalShown ||
        !core.conn?.isConnected || core.buf.pageState !== 3 ||
        !article.board || (kind === 'author' ? !article.author : !article.title)) return false;
    // The trail is board-scoped; an article elsewhere starts a new one.
    if (this.trail && !sameBoard(this.trail.board, article.board)) this.trail = null;
    // Same-thread search reads the source's header in the full list, and a
    // digest cannot lead a thread's context (search_results_context).
    const digest = kind === 'author' ? this._digestSource(article) : null;
    const origin = {
      ...article,
      query: { kind, value: kind === 'author' ? article.author : article.title },
      position: recordFor(core).begin('article-shortcut-search'),
      ...(digest && { digest })
    };
    this.pending = origin;
    const fast = !digest && this._fastKeystrokeRoute(origin);
    const layerPage = core.articleGestures?.captureArticleLayer();
    this._cover();
    // A failed forward search adds no origin; its source stays where it was.
    this._begin({ missing: stoppedAtBoardList, emptied: trail => reopenedAfterEmptySearch(trail, origin) });
    const fail = () => this._fail();
    core.aidNavigation.resolvePostAid({
      kind: 'shortcut-origin-info',
      onFlushed: fail,
      onFail: fail,
      onDone: (info, meta) => {
        if (!info?.aid || !sameBoard(info.board, origin.board)) {
          if (meta.boxOpen) this._dismissToList(origin, () => this._fail('articleShortcutSearch_missing'));
          else this._fail('articleShortcutSearch_missing', keep);
          return;
        }
        origin.aid = info.aid;
        if (layerPage) core.navigationStack.notePost(layerPage, info);
        if (origin.digest) this._digestQuery(origin, meta.boxOpen);
        else if (fast && !meta.boxOpen) this._fastQuery(origin);
        else this._selectThenQuery(origin, meta.boxOpen, 'forward');
      }
    });
    return true;
  }

  // The source's place when it was opened from its board's digest itself
  // (#328): { num }, its number in the digest, or null. Its author search then
  // stays in the digest, and Back reopens it there by that number.
  _digestSource(article) {
    const core = this.core;
    if (!core.navigationStack?.digestBelow()) return null;
    const shown = core.listSession?.readingPosition();
    const num = shown?.mode === 'select' ? shown.cursorNum : null;
    return num > 0 && sameBoard(boardNameFromKey(shown.board), article.board) ? { num } : null;
  }

  // PTT's `a` works inside the digest (read.c#read_common_cmds sits under
  // digest_comms), so an article opened from the digest searches its author
  // there, never in the board's full list (#328). The digest is verified
  // before `a`: the info box a Q left over it is dismissed, or Left leaves the
  // article for it. The author id waits for the fresh search prompt, as on
  // the fast keystroke route.
  _digestQuery(origin, boxOpen) {
    const steps = buildSearchSteps('author', origin.query.value);
    // An author the prompt cannot take is for the verified keystroke route to
    // report.
    if (!steps) return this._selectThenQuery(origin, boxOpen, 'forward');
    this.core.listSession?.beginExternalNavigation({ fromIdle: true });
    const ask = () => this._enqueue({
      ...steps[0],
      kind: 'shortcut-author-open',
      fullRepaint: true,
      expect: (snapshot, facts) => isSearchPromptFrame('author', facts) && {
        fresh: FRESH_AUTHOR_PROMPT.test(facts.rowTexts[facts.rows - 1])
      },
      onDone: prompt => prompt.fresh
        ? this._submit(origin, 'forward', steps[1], { offEntries: true, inDigest: true })
        : this._leavePrompt(origin, () => this._fail())
    });
    this._enqueue({
      keys: boxOpen ? ' ' : KEY_LEFT,
      kind: 'shortcut-digest-return',
      fullRepaint: true,
      expect: (snapshot, facts) => facts.kind !== 'article' && digestList(facts, origin.board),
      onDone: ask
    });
  }

  // The fast keystroke route (#86) is taken only where the app knows PTT's
  // state: a plain article, not one of pmore's movies that take Left
  // themselves, opened from its board's full list. Same-thread search also needs PTT's
  // selection there on this article.
  _fastKeystrokeRoute(origin) {
    const below = this.core.navigationStack?.fullListBelow();
    const kind = origin.query.kind;
    if (!below || (kind === 'thread' && !below.selected)) return false;
    const buf = this.core.buf;
    return parsePagerFooterContext(buf.getRowText(buf.rows - 1, 0, buf.cols)) === 'reading';
  }

  _selectThenQuery(origin, dismissFirst, mode) {
    const select = () => {
      if (!this.core.aidNavigation.selectArticle(origin.board, origin.aid, result => {
        if (result.ok) return this._query(origin, mode);
        // Rebuilt author results do not need their source: the author is known.
        // Same-thread search reads the selected source header, so it stops.
        if (mode === 'rebuild' && origin.query.kind === 'author') return this._queryWithoutSource(origin, mode);
        this._stopMissing(origin);
      })) this._fail();
    };
    if (dismissFirst) this._dismissToList(origin, select);
    else select();
  }

  _dismissToList(origin, done) {
    this._enqueue({
      keys: ' ',
      kind: 'shortcut-dismiss-info',
      fullRepaint: true,
      expect: (snapshot, facts) => boardList(facts, origin.board),
      onDone: done
    });
  }

  _enqueue(step) {
    this.core.commandQueue.enqueue({
      ...SLOW_STEP_BUDGET,
      fullRepaint: false,
      ...step,
      onFail: step.onFail || (() => this._fail()),
      onFlushed: () => this._fail()
    });
  }

  _query(origin, mode) {
    // The AID navigation has released its list hold. Reacquire synchronously
    // before queuing our query, so list paging cannot interleave commands.
    this.core.listSession?.beginExternalNavigation({ fromIdle: true });
    const kind = origin.query.kind;
    const steps = kind === 'author' ? buildSearchSteps('author', origin.query.value) : null;
    if (kind === 'author' && !steps) return this._reopen(origin, 'articleShortcutSearch_failed', this.op.emptied);
    // Native S is sent from the list, where PTT's cursor already sits on an entry.
    const submit = () => this._submit(origin, mode, steps ? steps[1] : { keys: 'S', fullRepaint: true }, { offEntries: !!steps });
    // Native S uses subject(selectedHeader.title), without a prompt. It is
    // different from slash keyword search and must follow verified selection.
    if (steps) this._enqueue({ ...steps[0], kind: 'shortcut-author-open', fullRepaint: true, onDone: submit });
    else submit();
  }

  // From an article opened from its board's full list, the keys that do no
  // harm wherever they land go together (#86): Left leaves the article, `a`
  // asks for an author, and `S` searches the thread of the article Left
  // leaves selected. The author id waits for PTT's fresh-search prompt: its
  // letters are list commands anywhere else.
  _fastQuery(origin) {
    const thread = origin.query.kind === 'thread';
    const steps = thread ? null : buildSearchSteps('author', origin.query.value);
    // An author the prompt cannot take is for the verified keystroke route to
    // report.
    if (!thread && !steps) return this._selectThenQuery(origin, false, 'forward');
    this.core.listSession?.beginExternalNavigation({ fromIdle: true });
    // The pager parks PTT's cursor on its footer row, off every entry.
    if (thread) return this._submit(origin, 'forward', { keys: KEY_LEFT + 'S', fullRepaint: true }, { offEntries: true });
    this._enqueue({
      keys: KEY_LEFT + steps[0].keys,
      kind: 'shortcut-author-fast-open',
      fullRepaint: true,
      expect: (snapshot, facts) => isSearchPromptFrame('author', facts) && {
        fresh: FRESH_AUTHOR_PROMPT.test(facts.rowTexts[facts.rows - 1]) && sameBoard(parseBoardName(facts.rowTexts[0]), origin.board)
      },
      onDone: prompt => prompt.fresh ? this._submit(origin, 'forward', steps[1], { offEntries: true }) : this._leavePrompt(origin)
    });
  }

  // PTT asked something else than expected, such as adding a condition to
  // results: an empty answer cancels it, and the verified keystroke route runs
  // from the list (or `then`, inside the digest, where that route would leave it).
  _leavePrompt(origin, then = () => this._selectThenQuery(origin, false, 'forward')) {
    this._enqueue({
      keys: '\r',
      kind: 'shortcut-prompt-cancel',
      fullRepaint: true,
      expect: (snapshot, facts) => !isSearchPromptFrame('author', facts),
      onDone: then
    });
  }

  // `offEntries`: the step is sent while PTT's cursor is off every list entry
  // (a prompt, the pager), so a results frame with the cursor on an entry was
  // parked there by the results themselves. From the list, the first settle
  // of the results can still show the old cursor (ListSession's
  // RESUME_QUIET_MS).
  // `inDigest`: the search was made inside the digest (#328), whose caption
  // its results keep: their landing is judged by the prompt having gone and
  // the list being parked, and they take the quiet wait.
  _submit(origin, mode, step, { offEntries, inDigest = false }) {
    const kind = origin.query.kind;
    this._enqueue({
      ...step,
      kind: `shortcut-${kind}-submit`,
      expect: (snapshot, facts) => {
        const last = facts.rowTexts[facts.rows - 1] || '';
        // vmsg prints this known result on the input row and waits for a key,
        // even when its floating pause label does not fit the terminal width.
        if (facts.curY === facts.rows - 1 && MESSAGE.test(last)) {
          return { notice: /找不到符合條件的文章/.test(last) ? 'articleShortcutSearch_empty' : 'articleShortcutSearch_failed' };
        }
        // `proven`: the caption names results; the legacy caption every list
        // shares does not, nor does the digest's.
        return searchResultsLanded(facts, origin.board, inDigest)
          ? { results: true, proven: !inDigest && resultList(facts, origin.board, false) } : false;
      },
      onDone: result => {
        if (result.notice) {
          // PTT stays in the digest after a search there that found nothing.
          this._dismissToList(origin, () => this._reopen(origin, result.notice, this.op.emptied, inDigest && 'subList'));
          return;
        }
        if (mode === 'forward') {
          this.trail = searchedFrom(this.trail, origin);
          recordFor(this.core).end(origin.position, 'done');
        } else {
          this.trail = rebuilt(this.trail);
        }
        const filter = kind === 'thread' ? { kind, aid: origin.aid, title: origin.title } : { kind, value: origin.query.value };
        recordSearchResults(this.core, {
          board: origin.board, filters: inDigest ? [{ kind: 'digest', value: '' }, filter] : [filter]
        });
        // Results proven by their caption and cursor are taken over at once
        // (#86). Under the legacy caption the list cannot tell them from the
        // full list, and takes them over after its quiet wait as before.
        this._finish({ landed: result.proven && offEntries });
        this._uncoverOnResults();
        this._resultsHint(kind);
      }
    });
  }

  handleBack(event) {
    if (this.active || event.ctrlKey || event.altKey || event.metaKey) return false;
    const step = backStep(this.trail);
    if (!step) return false;
    const core = this.core;
    const board = this.trail.board;
    if (step.kind === 'restore') {
      const shown = this._listShown(board);
      // A quick Back made after one that left a condition added to these
      // results follows it once PTT has left every condition (#303).
      const left = shown === 'full' && core.navigationStack?.returnsToArticle();
      if (!LIST_BACK_KEYS.includes(event.key) || (shown !== 'results' && !left)) return false;
      if (this._revealBelow(event)) return true;
      // Back from a condition added to the results reveals them (#303): its
      // Left is the list's to answer, and the route waits below them.
      if (core.navigationStack?.unwindsCondition()) return false;
      // Results searched inside the digest: their Left leaves only the search.
      const inDigest = isDigestSearch(readSearchResultsContext(core, board));
      clearSearchResultsContext(core);
      this.pending = null;
      this._begin({ missing: returnMissing });
      // The source article shown again needs no notice.
      this._reopen(step.origin, null, returned, inDigest && 'results');
      return true;
    }
    const at = this.trail.at;
    const article = this._currentArticle();
    const here = this.trail.phase === 'reopened'
      ? !!article && ARTICLE_BACK_KEYS.includes(event.key) && sameBoard(article.board, board) &&
        !!at && article.author === at.author && article.title === at.title
      : this._listShown(board) === 'full' && LIST_BACK_KEYS.includes(event.key);
    if (!here) return false;
    if (this._revealBelow(event)) return true;
    // Rebuilding results selects the newest entry; never reopen an article
    // inside them. The following Back restores their source by AID instead.
    this.pending = null;
    this._begin({ missing: returnMissing, emptied: returned });
    this._selectThenQuery(step.origin, false, 'rebuild');
    return true;
  }

  // The page kept below slides into view first (#49); its Back comes back
  // here once the stack sends it.
  _revealBelow(event) {
    return !!this.core.articleGestures?.handleBack(event);
  }

  // Which list of `board` the reader sees: 'results', 'full' or null. While
  // the easy-reading list shows its accumulated cards, its background fill
  // keeps rewriting the terminal behind them (blank footers after number
  // jumps, rows not yet decoded); its own board and numbering space are then
  // the evidence. Legacy captions cannot tell results from the full list, so
  // a raw result caption still counts as results, and so does the digest's
  // caption under a context searched inside the digest (#328).
  _listShown(board) {
    const facts = searchGateFacts(this.core);
    const session = this.core.listSession;
    const results = resultList(facts, board, true, isDigestSearch(readSearchResultsContext(this.core, board)));
    if (session?.state === 'active') {
      const shown = session.readingPosition();
      if (!shown || !sameBoard(boardNameFromKey(shown.board), board)) return null;
      return shown.mode === 'select' || results ? 'results' : 'full';
    }
    if (results) return 'results';
    return boardList(facts, board) ? 'full' : null;
  }

  // Reopens the source by its code, then shows `notice` if any. This is no
  // resume after a disconnect: the notices are this search's own.
  // `inDigest`: PTT is inside the digest the source was opened from (#328),
  // on its search results ('results') or on the digest itself ('subList'):
  // the source is reopened there by its number, as `#` and a board jump
  // would leave the digest (aid_navigation.startSubNum).
  _reopen(origin, notice, transition, inDigest = null) {
    const bookmark = { ...origin.position, feature: 'article-shortcut-return' };
    const reopened = result => {
      if (!result.ok) return this._stopMissing(origin);
      this.trail = transition(this.trail);
      this.pending = null;
      this._finish();
      this._uncover();
      this.core.articleGestures?.pagePresented(PAGE.ARTICLE);
      if (notice) this._hint(notice);
    };
    const nav = this.core.aidNavigation;
    const num = origin.digest?.num;
    if (inDigest && num) {
      // The number's row must still be the source before it opens.
      const verify = rowText => {
        const row = listEntryOf(rowText);
        return !!row && row.num === num && !row.deleted && landedOn(row, origin);
      };
      if (!nav.startSubNum(origin.board, num, verify, result => {
        // Back to its reading position, as the resume by code restores it.
        if (result.ok) recordFor(this.core).end(bookmark, 'done', { only: 'article' });
        reopened(result);
      }, { from: inDigest, quiet: true })) this._fail();
      return;
    }
    if (!nav.startResume({
      kind: 'article', board: origin.board, aid: origin.aid, bookmark, quiet: true
    }, reopened)) this._fail();
  }

  // Failed #AID pauses with a known message above the full board list.
  _missingPause(origin) {
    const facts = searchGateFacts(this.core);
    const rows = facts?.rowTexts || [];
    return PRESS_ANY_KEY.test(rows[facts?.rows - 1] || '') &&
      AID_NOT_FOUND_RE.test(rows[facts?.rows - 2] || '') &&
      sameBoard(parseBoardName(rows[0]), origin.board);
  }

  _stopMissing(origin) {
    const missing = this.op.missing;
    // A revealed source stays shown, deleted, over the list (#121).
    const stop = () => {
      this._fail('articleShortcutSearch_missing', missing);
      this.core.navigationStack?.sourceGone();
    };
    // Leave the known message before handing control back, never press Enter
    // on the replacement selection.
    if (this._missingPause(origin)) this._dismissToList(origin, stop);
    else stop();
  }

  // The source could not be selected, but its query can still run from the
  // verified full board list. Its own Back later finds the source missing.
  _queryWithoutSource(origin, mode) {
    const query = () => {
      if (fullBoardList(searchGateFacts(this.core), origin.board)) this._query(origin, mode);
      else this._stopMissing(origin);
    };
    if (this._missingPause(origin)) this._dismissToList(origin, query);
    else query();
  }

  _finish(release) {
    this.active = false;
    this.pending = null;
    this.op = null;
    recordFor(this.core).releaseExternal(release);
  }

  _cover() {
    this._uncover();
    this.coverAppBar = this.core._screenContext?.appBar || null;
    this.coverTitle = document.querySelector('#mobileAppBar .mobileAppBarTitle')?.textContent || '';
    this.cover = coverWithArticle(this.core.view);
    this.core._refreshScreenContext?.();
  }

  _uncover() {
    clearTimeout(this._uncoverTimer);
    this._uncoverTimer = null;
    if (!this.cover) return;
    this.cover.destroy();
    this.cover = null;
    this.core._refreshScreenContext?.();
  }

  // The results have landed: the easy-reading list takes over once it
  // presents them, PTT's own list at once.
  _uncoverOnResults() {
    if (!this.cover) return;
    if (!easyReadingOn(readValuesWithDefault())) return this._uncover();
    this._uncoverTimer = setTimeout(() => this._uncover(), COVER_BOUND_MS);
  }

  // The easy-reading list presented a page: the results slide in from the
  // right over the cover, the way an opened page does (#36).
  listPresented() {
    if (this.active) return;
    const gestures = this.core.articleGestures;
    if (!this.cover || !gestures) return this._uncover();
    clearTimeout(this._uncoverTimer);
    this._uncoverTimer = null;
    const cover = this.cover;
    this.cover = null;
    this.core._refreshScreenContext?.();
    gestures.slideInOver(cover, this.coverTitle, this.coverAppBar);
  }

  // While the cover is up, the toolbar and App Bar stay those of the article
  // it shows.
  toolbarContext() {
    if (!this.cover) return null;
    return { ...EMPTY_TOOLBAR_CONTEXT, appBar: this.coverAppBar || EMPTY_TOOLBAR_CONTEXT.appBar, locked: true };
  }

  // Origins survive only where the trail can still be verified: the article
  // that never left, or the full board list standing in for a trail article.
  _fail(notice = 'articleShortcutSearch_failed', transition = stoppedAtBoardList) {
    if (!this.active) return;
    this._uncover();
    // A search that found nothing keeps no layer of its source.
    this.core.articleGestures?.dropPendingLayer();
    if (this.pending?.position) recordFor(this.core).end(this.pending.position, 'fail');
    if (this.trail && transition !== keep) {
      this.trail = fullBoardList(searchGateFacts(this.core), this.trail.board) ? transition(this.trail) : null;
    }
    this._finish();
    // Still on the article (PTT never left it): easy reading presents it
    // again now, as no settle follows to leave the native mirror (#209).
    if (this.core.buf.pageState === 3) this.core.easyReading?.settleFunctionMode();
    this._hint(notice);
  }

  _screen() {
    const core = this.core;
    const article = this._currentArticle();
    if (article) return { kind: 'article', ...article };
    if (core.buf.pageState === 1) return { kind: 'menu' };
    const shown = this._listShown(this.trail.board);
    if (shown) return { kind: shown === 'results' ? 'results' : 'boardList', board: this.trail.board };
    const facts = searchGateFacts(core);
    const board = parseBoardName(facts?.rowTexts[0]);
    if (!board) return { kind: 'other' };
    if (resultList(facts, board)) return { kind: 'results', board };
    if (boardList(facts, board) || !sameBoard(board, this.trail.board)) return { kind: 'boardList', board };
    return { kind: 'other' };
  }

  noteSettle() {
    if (this.core.articleResize?.active || this.core.listResize?.active) return;
    // A result opened before the easy-reading list presented the results: the
    // list never will, and the cover would hide the article until its bound.
    if (this.cover && !this.active && this.core.buf.pageState === 3) this._uncover();
    if (this._explainLater && this.core.conn?.isConnected) {
      this._explainLater = false;
      this._hint('articleShortcutSearch_recoveryInactive');
    }
    // Query metadata belongs to the current results even without a search
    // trail. Automatic navigation and background paging own transients.
    if (!this.active && !this.core.searchInFlight && !this.core.aidNavigation?.active) {
      const context = readSearchResultsContext(this.core);
      const facts = context && searchGateFacts(this.core);
      const board = parseBoardName(facts?.rowTexts[0]);
      if (context && (this.core.buf.pageState === 1 ||
          (facts?.inputField && this.core.listSession?.state !== 'active' && !this.core.commandQueue?.inFlightKind) ||
          // The digest is no search results, unless the context says the search was made
          // inside it (the digest keeps its caption then, and leads the context).
          (footerCaption(facts?.rowTexts[facts.rows - 1]) === '文摘列表' && context.filters[0].kind !== 'digest') ||
          (this.core.buf.pageState === 2 && this._listShown(context.board) === 'full') ||
          (board && !sameBoard(board, context.board)))) {
        clearSearchResultsContext(this.core);
      }
    }
    if (this.active || !this.trail) return;
    // Back from a condition added to the results passes PTT's full list while
    // their search runs again, or while a quick Back after it returns to the
    // source (#303); the results stay this trail's.
    const stack = this.core.navigationStack;
    if (stack?.unwindsCondition()) return;
    if (stack?.answeringBack() && this.core.buf.pageState === 2 && this._listShown(this.trail.board) === 'full') return;
    this.trail = observe(this.trail, this._screen());
  }

  // A search key pressed by the reader. Only list searches replace the trail:
  // inside an article the same keys are PTT's in-article text search and
  // reading commands. `S` is the same-thread search of the list.
  noteSearchKey(event) {
    if (event.ctrlKey || event.altKey || event.metaKey || this.core.buf.pageState !== 2) return;
    if (LIST_BACK_KEYS.includes(event.key)) clearSearchResultsContext(this.core);
    if (searchKindOfKey(event.key) || event.key === 'S') this.noteOtherSearch();
    // A native `S` that is not taken as the list's same-title filter clears the
    // results context where tryOpenSearchModal declines it; a taken one records
    // its own (#298).
  }

  noteOtherSearch() {
    if (!this.active) this.trail = null;
  }

  // Disconnection. A trail captured by suspendForRecovery stays suspended.
  reset() {
    this.trail = null;
    clearSearchResultsContext(this.core);
    if (this.active) this._fail();
    this._uncover();
  }

  // Recovery hooks, called by reconnect_resume.js with the plan it will
  // resume. Automatic recovery's intermediate screens (login, main menu, board
  // entry) never reach the suspended trail; only the plan's outcome does.

  _currentArticle() {
    return this.core.buf.pageState === 3 ? articleIdentity(this.core) : null;
  }

  // The connection closed after login; `plan` is where reconnection returns.
  suspendForRecovery(plan) {
    const trail = this.trail;
    this.trail = null;
    const target = trail && recoveryTarget(plan, this._currentArticle());
    const had = !!this.suspended;
    this.suspended = target && sameBoard(trail.board, target.board) ? { trail, target } : null;
    if (!this.suspended && (trail || had)) this._explain();
  }

  // The page may be closed or discarded: store the live (or still suspended)
  // trail beside the reconnect-resume snapshot taken for the same `plan`.
  persistForRecovery(plan) {
    let record = null;
    if (this.trail) record = recoveryRecord(this.trail, recoveryTarget(plan, this._currentArticle()), Date.now());
    else if (this.suspended && plan && sameBoard(plan.board, this.suspended.target.board)) {
      record = recoveryRecord(this.suspended.trail, this.suspended.target, Date.now());
    }
    storeRecovery(record);
  }

  // Startup: `plan` is the reconnect-resume plan restored from its snapshot,
  // or null. An expired or damaged record was already discarded silently.
  restoreForRecovery(plan) {
    const stored = this._stored;
    this._stored = null;
    if (!stored) return;
    if (followsPlan(stored.target, plan)) this.suspended = stored;
    else this._explain();
  }

  // The resume transaction for `plan` ended with `result`. Returns the notice
  // explaining the outcome, if any.
  recoveryEnded(plan, result) {
    const suspended = this.suspended;
    this.suspended = null;
    if (!suspended) return;
    const trail = result?.ok ? recovered(suspended.trail, suspended.target, plan, this._landed(suspended.target.board)) : null;
    if (!trail) return this._explain();
    this.trail = trail;
    return this._hint('articleShortcutSearch_recovered');
  }

  // Recovery will not run (logout, canceled, superseded, user moved first).
  // Logging out, or cancelling the reopening countdown (#314), is the reader's
  // own choice: the trail goes without a notice.
  abandonRecovery(reason) {
    if (!this.suspended) return;
    this.suspended = null;
    if (reason !== 'logout' && reason !== 'cancel') this._explain();
  }

  _landed(board) {
    const article = this._currentArticle();
    if (article) return { kind: 'article', ...article };
    const shown = this._listShown(board);
    return shown ? { kind: shown === 'full' ? 'boardList' : 'results', board } : { kind: 'other' };
  }

  _explain() {
    if (this.core.conn?.isConnected) return this._hint('articleShortcutSearch_recoveryInactive');
    this._explainLater = true;
  }
}
