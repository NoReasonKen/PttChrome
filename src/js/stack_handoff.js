// A handoff (#24, #119, #125): Back has revealed a live layer, or the dark
// fallback, and PTT is answering. It owns what lasts until the real page takes
// over: the Backs PTT is still to follow (legs) and their sends, the timers and
// listeners, the input bound on the revealed layer and the action remembered
// there. The navigation stack starts it, asks it questions and ends it; what
// the end does to the stack stays with the stack (navigation_stack.js).
import { flushSync } from 'react-dom';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { OWNER_ARTICLE_LIST, OWNER_BOARD_LIST } from './list_render_owner';
import { MAIL_LIST_KEY, USER_LIST_KEY, isUserListKey, sameBoard } from './screen_titles';
import { handoffStep, PAGE, HANDOFF_IDLE_MS, HANDOFF_TIMEOUT_MS, HANDOFF_REACH_POLL_MS, NO_ROUTE_BACK } from './page_stack';
import { ARTICLE_TAP_SLOP } from './article_horizontal_gesture';
import { i18n } from './i18n';
import { STACK_NOTICE_MS, LOCAL_INPUT, opensInBrowser, stopLocal } from './stack_layer';
import { searchGateFacts, searchKindOfKey, withBoardJump } from './article_search';
import { isFullBoardListFrame } from './search_results_screen';
import { homeKeyAction } from './home_dashboard';
import { articleLeftoverKey, articleReadingKey, handleArticleFindKey } from './easy_reading';
import { ctrlAliasKey, isAltRemapEvent, isBrowserClipboardEvent, keyEventToBytes } from './term_keyboard';
import { isPushKey } from './long_push_gate';
import { HINT_ERROR } from './status_hint';
import { UNSUPPORTED_KEY_HINT } from './unsupported_hint';
import { reportBug } from './bug_event';

// The progress bar's owner while a remembered action waits for PTT.
const PENDING_OWNER = 'stackPending';

// A finger down longer than this makes no tap: Android's long press.
const TAP_MS = 500;

// What the messages call a kept action that did not run, by its `lost`
// (Handoff.remember): alone, or in the message that PTT did not follow.
const NOT_RUN = { comment: 'stack_commentNotSent', markRead: 'stack_markReadNotRun' };
const LOST = { comment: 'stack_lostComment', markRead: 'stack_lostMarkRead' };

// List keys that act on the page shown and open nothing.
const IN_PLACE_KEYS = new Set(['nav', 'leave', 'view-toggle', 'list-toggle', 'native-inplace', 'jump-digit']);

// What a list key of `cls` opens (Handoff.remember's `opens`), Enter's aside.
const listKeyOpens = cls => IN_PLACE_KEYS.has(cls) ? null : 'result';

// The board the article list session reads, or null before it has read one.
// The online user list is one page in either view (#199): its friends/all
// toggle redraws the page in place, so both views are USER_LIST_KEY here.
export function listBoard(core) {
  const board = core.listSession?._boardName || null;
  return isUserListKey(board) ? USER_LIST_KEY : board;
}

// The board of the article open in PTT, or null. A mail names no board (its
// header has no 看板 field): opened from the mail list, it is that list's
// article, under the mailbox's key (#196).
export function articleBoard(core) {
  return core.view._articleBoard || (core.listSession?.isMailList?.() ? MAIL_LIST_KEY : null);
}

// The board and key of the article open in PTT, or null.
export function openArticleKey(core) {
  const key = core.easyReading?._articleKey;
  const board = articleBoard(core);
  return key && board ? board + '\n' + key : null;
}

export class Handoff {
  // `revealed`: what Back from the top of the stack reveals (its page, layer,
  // App Bar, toolbar and post), or null for the dark fallback. `board`: the
  // page left's board. `end(how)` ends the handoff through the stack.
  // `level`, `follow`, `reveal`, `finish`, `hint` and `cover`: see
  // NavigationStack.begin. `left`: the board of the page left, whose list
  // presenting itself again is no answer when it is a list of another key (a
  // gem directory, #325). `bring(address, onEnd)`: the page left's own way to
  // the page revealed, as AidNavigation.startBring, which a retry takes instead
  // of it (#546). It goes with the page left: a later Back has none, and after
  // a reconnect PTT is brought by address.
  constructor(core, revealed, { level, board, left = null, end, follow, reveal, finish, hint, cover, bring }) {
    this.core = core;
    this.left = left;
    this.layer = revealed?.layer || null;
    this.level = level;
    // The kind of page the reader sees.
    this.target = revealed?.page.kind || (level === PAGE.ARTICLE ? PAGE.ARTICLE_LIST : null);
    // The kind of page PTT is to present: the page revealed, or for one the app
    // holds by itself, the page of PTT's it lies over (`page.rest`, #546).
    this.expects = revealed?.page.rest || this.target;
    this.id = revealed?.page.id;
    this.results = !!revealed?.page.results;
    this.board = board;
    this.jumpBack = revealed?.jumpBack || null;
    // Where PTT is brought to retry a stalled layer (#347), or null.
    this.address = revealed?.page.address || null;
    this.bring = bring || null;
    // The way to a page without an address (NavigationStack._routeTo), or null.
    this.route = revealed?.route || null;
    this.identity = openArticleKey(core);
    this.appBar = revealed?.appBar || null;
    this.toolbar = revealed?.toolbar || null;
    this.boardListVariant = revealed?.boardListVariant;
    this.post = revealed?.post || null;
    this.targetPost = this.post;
    this.sentAt = performance.now();
    this.presentedAt = null;
    this.touches = 0;
    // The reader has touched the layer shown: a scroll of it is theirs.
    this.touchedLayer = false;
    this.holds = 0;
    this.lastScrollAt = -Infinity;
    this.timer = null;
    this.followTimer = null;
    this.listeners = [];
    this.layerListeners = [];
    this.end = end;
    this.finish = finish;
    this.follow = follow;
    this.reveal = reveal;
    this.hint = hint;
    this.cover = cover || null;
    this.action = null;
    // The Backs PTT is still to follow after this one, in order: the page each
    // leaves and what it is expected to show.
    this.legs = [];
    // PTT did not follow (#346): the revealed layer stays shown, nothing more
    // is sent to PTT, and the layers below stay for the next Backs.
    this.stalled = false;
    // The next not-followed message instead of the stack's own, once: an empty
    // mailbox's over the page it keeps (#325), or that of an open PTT lost
    // (lost), so the reader is told once.
    this.notice = null;
    // The page is kept after PTT was lost (lost): what the reader does on it
    // brings PTT back first.
    this.finds = false;
    // The route of a retry under way (#347), as a token its answer is judged by.
    this.retrying = null;
    // After a reconnect (#348): PTT's own Back no longer leads to the pages
    // kept, so it is brought to each by its address (`routed`); `offline`
    // while the connection is down; `routing`, the route under way.
    // `login`: PTT's login screens are the top page, over the layer shown.
    this.routed = false;
    this.offline = false;
    this.login = false;
    // `loginLeaving`: that page is sliding away after the login (#348).
    this.loginLeaving = false;
    this.routing = null;
    // The end is not a failure to follow: the reader left the last layer PTT
    // did not follow, or search backtracking found its source gone. PTT's
    // real page takes over.
    this.final = false;
    // The Back waits (waitFor): PTT's screens meanwhile are the page's left,
    // or its open's (#450), not an answer.
    this.deferred = false;
    // The App Bar of the page left while that page still slides away with it
    // (#459, slidingAway to slidAway), or null.
    this.leavingBar = null;
  }

  // PTT's Back waits for `waits`, one after another, before `send()` sends it
  // (sendReady): the slide of the page left (#459), an open left while it
  // loads (#450), a screen still settling (#433). Each is called with `next`,
  // which goes on to the one after it; `next(other)` sends by `other` instead,
  // and a wait that finds no way on calls openFailed. The revealed layer is
  // live meanwhile. Call from the `send` given to start.
  waitFor(waits, send) {
    this.deferSend();
    const left = [...waits];
    // After a reconnect PTT has no Back to the page: it is brought there.
    let leave = this.routed ? () => this.bringFirst() : send;
    const next = other => {
      if (other) leave = other;
      const wait = left.shift();
      if (wait) wait(next);
      else this.sendReady(leave);
    };
    next();
  }

  // The page left slides away under the App Bar it was shown with, `appBar`,
  // while every other control is the revealed page's already (#459).
  slidingAway(appBar) {
    this.leavingBar = appBar || null;
  }

  // The page left is off the screen: the App Bar is the revealed page's too. PTT may
  // stand there already, and the handoff end in this very task: React would render
  // the App Bar in a later one, a frame too late.
  slidAway() {
    this.leavingBar = null;
    if (this.ended) return;
    flushSync(() => this.core._refreshScreenContext?.());
    this.core.commentBar?.refresh();
  }

  // The Back is sent later. PTT's screens answer nothing meanwhile, and a
  // silence of HANDOFF_TIMEOUT_MS stalls the layer.
  deferSend() {
    this.deferred = true;
    this.mark('deferred');
  }

  // The deferred Back can go now: `send()` sends it, or returns false while
  // another operation owns the line, and is tried again within the handoff
  // bound, which counts from now. From its own task, as a later Back's.
  sendReady(send) {
    if (this.ended || this.stalled || !this.deferred) return;
    this.deferred = false;
    this.sentAt = performance.now();
    this.mark('ready');
    const attempt = () => {
      this.followTimer = null;
      if (this.ended || this.stalled) return;
      if (send()) return this.mark('sent', { level: this.level, target: this.target });
      if (performance.now() - this.sentAt >= HANDOFF_TIMEOUT_MS) return this.end('timeout');
      this.followTimer = setTimeout(attempt, HANDOFF_REACH_POLL_MS);
    };
    this.followTimer = setTimeout(attempt);
    this.step();
  }

  // PTT answered what a list sends before its Back key (the cursor move), and
  // the key goes out now: PTT is there, so the bound counts from here.
  backKeySent() {
    if (this.ended || this.stalled || this.deferred || this.presentedAt != null) return;
    this.sentAt = performance.now();
    this.mark('key');
    this.step();
  }

  // Whether the reader hears from this handoff when PTT does not follow the
  // Back (notFollowed): the page left, under the layer shown, says nothing of
  // its own then.
  speaksForPageLeft() {
    return this.stalled || this.canStall();
  }

  // The open the deferred Back waited for opened an article (#453), which
  // its Back leaves: that article's screens are no answer.
  leavesArticle() {
    this.identity = openArticleKey(this.core);
  }

  // What the deferred Back waited for failed, or left PTT where its Back does
  // not lead to the page revealed: no key is guessed. The layer stays as one
  // PTT did not follow.
  openFailed() {
    if (this.ended || this.stalled || !this.deferred) return;
    this.deferred = false;
    this.end('unexpected');
  }

  // A debug recording keeps each handoff's timeline (#24): the send, each
  // redraw and settle, the presentation and the end, in ms since the send.
  mark(mark, info) {
    const rec = this.core.debugRecorder;
    if (!rec?.isRecording) return;
    rec.log('stack.handoff', { mark, ms: Math.round(performance.now() - this.sentAt), ...info });
  }

  // What became of an action made on the revealed page, for debug recordings:
  // remembered (replacing another), a key held with the others, run, or
  // dropped and why.
  diagAction(outcome, info) {
    const rec = this.core.debugRecorder;
    if (!rec?.isRecording) return;
    rec.log('stack.action', { outcome, ms: Math.round(performance.now() - this.sentAt), presented: this.presentedAt != null, ...info });
  }

  // Listens for PTT's answer, shows the revealed layer and sends the Back
  // (`send` returns whether it was sent). Returns whether it was sent; when it
  // was not, everything is undone and the caller cancels.
  start(send) {
    const core = this.core;
    const layer = this.layer;
    const listen = (target, type, fn, options) => {
      target.addEventListener(type, fn, options);
      this.listeners.push(() => target.removeEventListener(type, fn, options));
    };
    if (layer) {
      layer.show(true);
      this.bindLayer();
    }
    listen(core.conn, 'close', () => this.end('disconnected'));
    listen(core.buf, 'viewUpdate', () => this.presentedAt == null && this.mark('view'));
    // A changed page state settles first, and a session may present its page
    // from it.
    listen(core.buf, 'pageStateSettled', () => this.mark('pageStateSettled', { pageState: core.buf.pageState }));
    listen(core.buf, 'screenSettled', () => {
      this.mark('settled', { pageState: core.buf.pageState });
      this.screenAnswered();
    });
    core._refreshScreenContext?.();
    let sent = false;
    try {
      sent = send();
    } finally {
      if (!sent) {
        this.cleanup();
        layer?.show(false);
      }
    }
    if (sent) {
      this.mark('sent', { level: this.level, target: this.target, layer: !!layer });
      this.step();
    }
    return sent;
  }

  // The kind of page shown: what the last Back revealed, which PTT may still
  // be on its way to (#125).
  shownTarget() {
    return this.legs.length ? this.legs[this.legs.length - 1].target : this.target;
  }

  // What the last Back left: the leg PTT follows last, or the first Back.
  lastLeg() {
    return this.legs[this.legs.length - 1] || this;
  }

  // Whether an action on the revealed page is remembered for PTT: PTT is on
  // its way there. Without a connection, or when PTT did not follow, it is not.
  takesActions() {
    return !this.stalled || !!this.routing;
  }

  // As takesActions; on a page kept after PTT was lost, the action brings PTT
  // back to it first, and is then remembered as during any Back.
  _takesAction() {
    if (!this.takesActions() && this.finds && !this.offline && !this.retrying) this.bringShown();
    return this.takesActions();
  }

  // An action made on the revealed page before PTT has caught up: remembered
  // with the progress bar showing, the last one wins, and `run` once the real
  // page takes over; any other end of the handoff drops it with a message.
  // `opens`: 'page' opens a page the reader can expect, whose loading page
  // slides in at once (#540); 'result' opens something else, a search or a
  // sheet; without it the action opens nothing. A Back cancels one that opens
  // something, and leaves the page over any other (cancelOpen). `lost`: what
  // the reader is told of a write that did not run ('comment', 'markRead').
  // A write replaced by another action is named too, unless `request` says it
  // is the same one made again.
  // `drop(how)`: called for one that will not run; returns whether nothing is
  // left to say of it.
  remember(action) {
    if (this.reconnects('action')) return true;
    // While PTT is being brought to the page after a reconnect (#348), the
    // action waits for it as for any Back.
    if (!this._takesAction()) return this.finds || this.notFollowed('action');
    this.diagAction('remembered', { replaced: !!this.action, refresh: !!action.refresh, keys: action.sends?.length || 0 });
    const replaced = this.action;
    this._keep(action);
    if (replaced?.lost && !(action.request && action.request === replaced.request)) this.notRun(replaced);
    return true;
  }

  // The one place an action is kept, or let go of (null): the progress bar and
  // the loading page of what it opens go with it.
  _keep(action) {
    this.action = action;
    this.core.view.setListLoading?.(!!action, PENDING_OWNER);
    this.core.articleGestures?.syncAhead?.();
  }

  // An action on the revealed page (#124), remembered until PTT has caught up.
  // `about`: its `opens`, `lost` and `request` (remember).
  whenReady(run, about) {
    return this.remember({ ...about, run });
  }

  // For a dialog opened on the revealed page: the function its submit is
  // handed to, with `about` as whenReady's. An open kept before it is given
  // up: its page would come in over the dialog.
  pageAction(about) {
    const layer = this.layer;
    if (!layer) return null;
    this.cancelOpen('dialog');
    return run => {
      if (this.layer === layer) {
        if (!this.ended) return this.whenReady(run, about);
        if (this.isPresentedPage?.()) return run();
      }
      this.notRun();
    };
  }

  // Judge the visible page, not the terminal screen PTT might still be on.
  // The eventual key runs through ordinary dispatch on that same real page.
  takeKey(event) {
    if (event.metaKey || isBrowserClipboardEvent(event)) return null;
    const altRemap = isAltRemapEvent(event);
    if (event.altKey && !altRemap) return null;
    if (!this.layer) return 'droppedWithoutLayer';

    const core = this.core;
    const prefs = readValuesWithDefault();
    const kind = this.shownTarget();
    const searchKinds = withBoardJump(this.toolbar?.search || []);
    const plain = !event.ctrlKey && !event.altKey;
    const search = plain && searchKindOfKey(kind === PAGE.HOME && event.key === 'S' ? 's' : event.key);
    if (search && searchKinds.includes(search) && core.openSearchModal?.(search))
      return 'openedSearch';

    let accepted;
    // What a key kept for PTT opens (remember).
    let opens = null;
    if (kind === PAGE.ARTICLE_LIST) {
      const page = this.layer.listPage.session;
      // An Alt remap is judged as the Ctrl key it stands for, as the list's own
      // handler does (ctrlAliasKey).
      const action = core.listSession._classifyKey(ctrlAliasKey(event) || event, page);
      if (altRemap) accepted = action.class !== 'unsupported' && action.class !== 'ignore';
      else if (action.class !== 'ignore') accepted = action.class !== 'unsupported';
      if (action.class === 'aid-jump' && core.openAidJumpModal?.()) return 'openedAidJump';
      if (action.class === 'jump-digit' && core.view.promptListInput) {
        core.listSession._beginJumpCollect(action.digit, this.pageAction());
        return 'openedNumberJump';
      }
      opens = action.class.startsWith('open') ? 'page' : listKeyOpens(action.class);
    } else if (kind === PAGE.BOARD_LIST) {
      const action = core.boardListSession._classifyKey(event, this.boardListVariant);
      if (altRemap || action.class !== 'ignore') accepted = !altRemap && action.class !== 'unsupported';
      if (action.class === 'jump-digit' && core.view.promptListInput) {
        core.boardListSession._beginJumpCollect(action.digit, this.pageAction());
        return 'openedNumberJump';
      }
      opens = action.class === 'open' ? 'page' : listKeyOpens(action.class);
    } else if (kind === PAGE.HOME) {
      const action = homeKeyAction(event);
      if (action) accepted = action !== 'refuse';
      opens = 'result';
    } else if (kind === PAGE.ARTICLE) {
      const find = handleArticleFindKey(core.view, event, prefs);
      if (find === 'browser') return null;
      if (find === 'hint') return 'showedFindHint';
      const mail = !!this.toolbar?.mail;
      const reading = articleReadingKey(event);
      if (reading === 'swallow') return 'ignoredKey';
      if (reading === 'switchBoard' && !mail && core.openBoardSwitch?.()) return 'openedSearch';
      if (!mail && plain && isPushKey(event.key) && core.commentBar?.state.available && core.commentBar.expand())
        return 'openedComment';
      if (reading) {
        accepted = !mail || (reading !== 'threadJump' && reading !== 'switchBoard');
        if (['threadJump', 'switchBoard', 'aidJump'].includes(reading)) opens = 'result';
      } else if (!mail && plain && isPushKey(event.key)) accepted = true;
      else if (keyEventToBytes(event) != null || altRemap) {
        accepted = articleLeftoverKey(event, { mail }) !== 'refuse';
        opens = 'result';
      }
    } else if (kind === PAGE.LOCAL) {
      // The page is the app's own: its layer scrolls at once, as the page would.
      const does = this.layer.takeKey(event);
      if (does === 'browser') return null;
      if (does === 'leave') core.articleGestures?.backDuringHandoff();
      if (does) return does === 'leave' ? 'leftLayer' : 'scrolledLayer';
      if (keyEventToBytes(event) != null || altRemap) accepted = false;
    }
    if (accepted === false) {
      core.view.flashListHint?.(UNSUPPORTED_KEY_HINT, 4000, HINT_ERROR);
      return 'refusedOnLayer';
    }
    if (accepted === undefined && !(plain && [
      prefs.aidNavBackKey, prefs.deepLinkCopyKey, prefs.unreadJumpKey,
      prefs.enableCommandPalette ? prefs.commandPaletteKey : null,
    ].includes(event.key))) return null;

    const { key, code, ctrlKey, altKey, shiftKey, repeat } = event;
    this.holdKey(() => core.view.sendKeyAsUser(key, { code, ctrlKey, altKey, shiftKey, repeat }), opens);
    return 'heldForHandoff';
  }

  // A key for PTT made on the revealed page: keys made one after another are
  // all kept, in order, and sent together once the real page takes over.
  // `opens`: what the key opens (remember). A key that opens the row selected
  // ('page') is judged by that row, unless keys before it move the selection.
  holdKey(send, opens = null) {
    if (this.reconnects('key')) return true;
    if (!this._takesAction()) return this.finds || this.notFollowed('key');
    const held = this.action?.sends ? this.action : null;
    if (opens === 'page' && !held && this.layer?.opensSelected) opens = this.layer.opensSelected();
    if (held) {
      held.sends.push(send);
      this.diagAction('keyHeld', { keys: held.sends.length });
      if (opens && held.opens !== 'page') this._keep(Object.assign(held, { opens }));
      return true;
    }
    const sends = [send];
    return this.remember({
      sends,
      opens,
      run: () => {
        for (const send of sends) {
          if (!this.isPresentedPage()) return this.notRun();
          send();
        }
      }
    });
  }

  // The connection is down and the reader closed its alert (#469): an action
  // or key for PTT made on the page kept reconnects instead. Returns whether
  // it did; the action is consumed, never run after the login.
  reconnects(what) {
    if (!this.offline || !this.core.reconnectForReader?.()) return false;
    this.diagAction('reconnecting', { what });
    return true;
  }

  // `action`, or an action no longer kept, did not run: the message names it.
  notRun(action = null) {
    this.core.view.flashListHint?.(i18n(NOT_RUN[action?.lost] || 'stack_actionNotRun'), STACK_NOTICE_MS);
  }

  // The layer shown is not the page PTT is on: the message says so. Returns
  // true, the action having been handled by sending nothing. `lost`: the kept
  // action dropped with it (takeDropped), named in the same message; `silent`:
  // PTT gave no answer at all.
  notFollowed(what, { lost = null, silent = false } = {}) {
    if (what) this.diagAction('notFollowed', { what });
    // PTT cannot be brought to an article whose code is unknown: the reader
    // opens it again (#587). A digest item has no code.
    const reopens = this.target === PAGE.ARTICLE && !this.toolbar?.gemArticle;
    const retry = this._way() ? '' : reopens ? 'Reopen' : 'NoRetry';
    const text = lost
      ? i18n((silent ? 'stack_pttSilentLost' : 'stack_pttNotFollowingLost') + retry)
        .replace('{0}', i18n(LOST[lost.lost] || 'stack_lostAction'))
      : this.notice || i18n('stack_pttNotFollowing' + retry);
    this.notice = null;
    this.core.view.flashListHint?.(text, STACK_NOTICE_MS, HINT_ERROR);
    this.core.commentBar?.refresh();
    return true;
  }

  // Whether a failed answer keeps the layer shown instead of ending the
  // handoff: a layer is shown, PTT never showed the page it expects, and the
  // reader has not left the last layer PTT did not follow.
  canStall() {
    return !!this.layer && this.presentedAt == null && !this.stalled && !this.final;
  }

  // PTT did not follow the Back (#346): `how` is 'unexpected' (it answered
  // with another page) or 'timeout' (no answer in time). The layer shown stays,
  // the Backs still to follow are dropped and no later one is sent, the held
  // action is dropped with its notice, and the event is logged as a bug.
  stall(how) {
    clearTimeout(this.timer);
    clearTimeout(this.followTimer);
    this.followTimer = null;
    const last = this.legs[this.legs.length - 1];
    if (last) Object.assign(this, last);
    this.legs = [];
    // No deferred Back is sent any more (deferSend): a page a retry brings
    // (resume) is an answer again.
    this.deferred = false;
    this.stalled = true;
    this.mark('stalled', { how, target: this.target });
    reportBug(this.core, 'stackHandoff', how === 'timeout' ? 'handoffTimeout' : 'unexpectedAnswer', {
      level: this.level, target: this.target, pageState: this.core.buf.pageState
    });
    this.notFollowed(null, { lost: this.takeDropped(how), silent: how === 'timeout' });
  }

  // What the reader asked for from the page shown failed with PTT silent, or on
  // a screen its steps do not know (#495): the page is kept (NavigationStack.
  // keepLost), and no screen of PTT's changes it. `notice(refreshes)` gives its
  // message (`refreshes`: a refresh can bring PTT back to it), or null where
  // the caller speaks. `failed` false: nothing went wrong, PTT only answered
  // from another page (#587), and the message is no error; else `reason`, if
  // any, says what did in the bug. Returns true, as bringFirst.
  lost(notice, { failed = true, reason } = {}) {
    this.routed = true;
    this.stalled = true;
    this.finds = true;
    this.mark('lost', { target: this.target });
    const text = notice(!!this._way());
    if (failed) {
      reportBug(this.core, 'stackHandoff', 'lost', { target: this.target, pageState: this.core.buf.pageState, ...(reason && { cause: reason }) });
      this.notice = text;
      if (text) this.notFollowed('lost');
    } else if (text) this.core.view.flashListHint?.(text, STACK_NOTICE_MS);
    return true;
  }

  // How PTT is brought to the page shown, `(onEnd) => started`: the way home
  // of the page left, the page's address, or its route. Null without any.
  _way() {
    const nav = this.core.aidNavigation;
    if (this.bring) return onEnd => this.bring(this.address, onEnd);
    if (this.address && nav?.startBring) return onEnd => nav.startBring(this.address, onEnd);
    return this.route;
  }

  // Retries a stalled layer (#347): PTT is brought to the layer's page (_way),
  // and once it is there the layer is a handoff PTT follows again; `run`, if any,
  // is remembered as the action to run on the real page (a refresh, so the page
  // shows PTT's current data). Without either, a route that does not arrive, or
  // a Back made meanwhile, the layer stays stalled with its message and the
  // layers below are kept. Returns whether a retry is under way.
  retry(run) {
    if (!this.stalled || this.ended) return false;
    if (this.retrying) return true;
    const core = this.core;
    const bring = this._way();
    const token = {};
    const failed = reason => {
      this.diagAction('retryFailed', { reason });
      this.notFollowed();
      return false;
    };
    if (!bring || !core.conn?.isConnected) return failed('unavailable');
    this.retrying = token;
    core.view.setListLoading?.(true, PENDING_OWNER);
    const started = bring(result => {
      if (this.retrying !== token) return;
      this.retrying = null;
      core.view.setListLoading?.(false, PENDING_OWNER);
      if (this.ended) return;
      if (!result.ok) return void failed(result.error || 'notArrived');
      this.resume(run);
    });
    if (!started) {
      this.retrying = null;
      core.view.setListLoading?.(false, PENDING_OWNER);
      return failed('busy');
    }
    this.diagAction('retry', { target: this.target });
    return true;
  }

  // PTT is on the layer's page again (#347): the handoff follows as if the
  // Back had just been answered, and `run` runs on the real page.
  resume(run) {
    this.stalled = false;
    this.sentAt = performance.now();
    this.presentedAt = null;
    this.mark('retried', { target: this.target });
    this.core.commentBar?.refresh();
    if (run) this.remember({ run, refresh: true });
    // An article is verified by its code, which the route proved; a list or
    // the dashboard presents itself.
    if (this.expects === PAGE.ARTICLE) this.pagePresented(PAGE.ARTICLE);
    else this.step();
    // The dashboard may already show and not present itself again: PTT reached
    // its main menu late, or while it was being brought there.
    if (this.expects === PAGE.HOME && !this.ended && this.presentedAt == null && this.core.homeDashboard?.rootElement?.())
      this.pagePresented(PAGE.HOME);
    // So may the board list its route has just landed (list_route.js).
    const boards = this.core.boardListSession;
    if (this.expects === PAGE.BOARD_LIST && !this.ended && this.presentedAt == null &&
        boards?.state === 'active' && boards._renderMode === 'buffer')
      this.pagePresented(PAGE.BOARD_LIST);
  }

  // ---- Kept across a reconnect (#348) ----

  // The connection closed while this handoff shows a layer. PTT's way back
  // behind the kept pages is gone: the layer stays shown, nothing is sent,
  // and a Back made meanwhile reveals the next layer at once, all without a
  // message. Once PTT is logged in again (reconnected), it is brought to the
  // page shown by its address.
  awaitConnection() {
    clearTimeout(this.timer);
    clearTimeout(this.followTimer);
    this.followTimer = null;
    const last = this.legs[this.legs.length - 1];
    if (last) Object.assign(this, last);
    this.legs = [];
    // The deferred Back (deferSend) went with the connection: the page PTT is
    // brought to once logged in again is an answer.
    this.deferred = false;
    this.stalled = true;
    this.offline = true;
    this.routed = true;
    this.bring = null;
    this.routing = null;
    this.retrying = null;
    this.presentedAt = null;
    this.core.view.setListLoading?.(false, PENDING_OWNER);
    this.mark('offline', { target: this.target });
    this.dropAction('disconnected');
    this.core.commentBar?.refresh();
  }

  // The page shown when the connection closed, kept as the layer shown
  // (NavigationStack.keepCurrent): the handoff starts offline, nothing sent.
  keep() {
    this.start(() => true);
    this.awaitConnection();
  }

  // A Back after a reconnect starts here instead of sending PTT's Back.
  // Returns true: the Back is under way, whether or not PTT can be brought.
  bringFirst() {
    this.routed = true;
    this.bring = null;
    this.stalled = true;
    this.bringShown();
    return true;
  }

  // PTT has no Back of its own from where it stands: it is brought to the last page
  // revealed, straight past those of the Backs in between.
  bringLast() {
    const last = this.legs[this.legs.length - 1];
    if (last) Object.assign(this, last);
    this.legs = [];
    this.mark('unrouted', { level: this.level, target: this.target });
    return this.bringFirst();
  }

  // PTT draws its login screens after a reconnect: they may need the reader
  // (a duplicate-login question, a wrong password), so they are stacked over
  // the layer shown as the top page (`cover(true)`), with every layer kept
  // below. Back does nothing meanwhile. They stay on top while the login
  // fails or the connection drops again.
  loginShown() {
    if (!this.offline || this.login || this.ended) return;
    this.login = true;
    this.loginLeaving = false;
    this.mark('login', { target: this.target });
    this.cover?.(true);
    this.loginChrome();
  }

  // PTT reached its main menu: the login is done, and its screens leave as a
  // Back's page does, revealing the layer shown (`cover(false)`). Until they
  // are gone (loginLeft) the chrome stays the login's.
  loginEnded() {
    if (!this.login || this.ended) return;
    this.login = false;
    this.loginLeaving = true;
    this.mark('loginEnded', { target: this.target });
    this.cover?.(false, () => this.loginLeft());
  }

  // The login page has slid away: the chrome is the layer's shown.
  loginLeft() {
    if (!this.loginLeaving) return;
    this.loginLeaving = false;
    this.loginChrome();
  }

  // The App Bar, the toolbar and the comment bar follow whether the login
  // page shows (NavigationStack.showsLogin).
  loginChrome() {
    this.core._refreshScreenContext?.();
    this.core.commentBar?.refresh();
  }

  // PTT is logged in again, settled at its main menu: PTT is brought to the
  // layer shown.
  reconnected() {
    if (!this.offline || this.ended) return;
    this.loginEnded();
    this.offline = false;
    this.sentAt = performance.now();
    this.mark('reconnected', { target: this.target });
    this.bringShown();
  }

  // PTT is brought to the layer shown (_way). Once there, the handoff follows
  // as if PTT had answered the Back (resume). Without a way, or when the route
  // does not arrive, the layer stays as one PTT did not follow (#346), with its
  // message. A Back made while a route is under
  // way reveals the next layer at once; PTT is brought there once that route
  // ends.
  bringShown() {
    if (this.offline || this.ended) return;
    if (this.routing) {
      this.routing.stale = true;
      return;
    }
    const core = this.core;
    const bring = this._way();
    if (!bring || !core.conn?.isConnected) {
      return void this.notFollowed('unreachable', { lost: this.takeDropped('unreachable') });
    }
    const routing = this.routing = { stale: false };
    core.view.setListLoading?.(true, PENDING_OWNER);
    this.mark('route', { target: this.target });
    core.commentBar?.refresh();
    const started = bring(result => {
      if (this.routing !== routing) return;
      this.routing = null;
      core.view.setListLoading?.(false, PENDING_OWNER);
      if (this.ended || this.offline) return;
      if (routing.stale) return this.bringShown();
      if (!result.ok) return void this.notFollowed('notArrived', { lost: this.takeDropped('notArrived') });
      this.resume();
    });
    if (!started && this.routing === routing) {
      this.routing = null;
      core.view.setListLoading?.(false, PENDING_OWNER);
      this.notFollowed('busy', { lost: this.takeDropped('busy') });
    }
  }

  // Drops the remembered action. Returns it when the reader is still to be
  // told that it did not run, or null.
  takeDropped(how) {
    const action = this.action;
    if (!action) return null;
    this.diagAction('dropped', { reason: how, keys: action.sends?.length || 0 });
    this._keep(null);
    return action.drop?.(how) ? null : action;
  }

  // Drops the remembered action, saying it did not run.
  dropAction(how) {
    const lost = this.takeDropped(how);
    if (lost) this.notRun(lost);
  }

  // Drops a remembered action without running it. A write the reader made is
  // named; anything else was for the page as it was, and goes without a word.
  forget(reason) {
    const { action } = this;
    if (action) this.diagAction('dropped', { reason });
    this._keep(null);
    if (action?.lost) this.notRun(action);
  }

  // Gives up a kept action that opens something, the page shown staying.
  // Returns whether there was one.
  cancelOpen(reason) {
    if (!this.action?.opens) return false;
    this.forget(reason);
    return true;
  }

  // The entry of the revealed list under `target`, or null: see
  // StackListLayer.entryAt.
  layerEntryAt(target) {
    const layer = this.layer;
    return layer?.el.contains(target) ? layer.entryAt?.(target) || null : null;
  }

  // PTT's Left from list search results leaves every condition at once
  // (read.c#read_cmd_quit → board_select): later Backs that only unwound more
  // conditions of the same board (#303) are covered by that one Left. Once
  // PTT shows the board's full list, the handoff expects the last of them and
  // sends no more Left; a further one would leave the board. The legacy
  // caption proves no full list: those Backs are then followed one by one.
  // So does Back from an article to the results it was opened from when PTT
  // answers with the full list: the search was left on the way (an article
  // reopened by its code, #49), and the later list Backs are covered as well.
  // While the results' own search runs again behind their layer, PTT's next
  // frames are that search's, not an answer: nothing is covered then.
  coverListLegs(board) {
    if (!this.legs.length || this.followTimer != null || this.presentedAt != null) return;
    if (this.core.listSession?.repeatsLayerSearch?.()) return;
    const condition = leg => leg.level === PAGE.ARTICLE_LIST && leg.target === PAGE.ARTICLE_LIST &&
      !leg.jumpBack && sameBoard(leg.board, board);
    const fromArticle = this.level === PAGE.ARTICLE && this.target === PAGE.ARTICLE_LIST && this.results &&
      !this.jumpBack && sameBoard(this.board, board);
    if (!(condition(this) || fromArticle)) return;
    const facts = searchGateFacts(this.core);
    if (this.legs.every(condition) && isFullBoardListFrame(facts, board)) this.coverLegs(this.legs.length);
  }

  // PTT's one Left answered the first `count` later Backs too.
  coverLegs(count) {
    const legs = this.legs.length;
    Object.assign(this, this.legs[count - 1]);
    this.legs = this.legs.slice(count);
    this.mark('covered', { legs: count, left: legs - count, results: this.results });
  }

  // The live layer of `board`'s article list this Back revealed, before its
  // real page is presented, or null. A layer PTT did not follow is not PTT's
  // list, unless PTT is being brought there (_follows): the list it lands
  // on is the layer's, with only PTT's cursor moved.
  keptListLayer(board) {
    if (!this.layer || !this._follows() || this.legs.length || this.target !== PAGE.ARTICLE_LIST || this.presentedAt != null ||
        !sameBoard(this.board, board)) return null;
    return this.layer;
  }

  // PTT's answer shows content newer than the list layer shows again (#128):
  // a brief notice, text only. Search results and the home dashboard show
  // none. Returns whether it shows.
  noticeNewContent() {
    if (!this.layer || this.stalled || this.legs.length || this.results || (this.target !== PAGE.ARTICLE_LIST && this.target !== PAGE.BOARD_LIST)) return false;
    this.core.view.flashListHint?.(i18n('stack_newArticles'), STACK_NOTICE_MS);
    return true;
  }

  // PTT is on its way to the page shown: it answers the Back, or is brought
  // there after a reconnect (#348), a retry (#347) or an open it lost (lost).
  _follows() {
    return !this.stalled || !!this.routing || !!this.retrying;
  }

  // Whether this Back shows the page of `kind` again from its live layer.
  showsLayerOf(kind) {
    return !!this.layer && this._follows() && !this.legs.length && this.target === kind;
  }

  // The page shown is being swiped away: the real page does not take over
  // until the returned release, as while a finger is down.
  holdSwap() {
    this.holds++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (this.ended) return;
      this.holds--;
      this.step();
    };
  }

  // A later Back leaves the revealed page: its layer goes away.
  leaveLayer() {
    this.unbindLayer();
    this.layer?.hide();
    this.layer?.destroy();
  }

  // A later Back (#125) left the page of `left` and reveals `revealed` (as in
  // the constructor) or the dark fallback. PTT follows it once it has answered
  // the earlier Backs.
  backTo(left, revealed) {
    const last = this.lastLeg();
    const leg = {
      level: left.kind, target: revealed?.page.kind || null, id: revealed?.page.id,
      expects: revealed?.page.rest || revealed?.page.kind || null,
      address: revealed?.page.address || null, bring: null, route: revealed?.route || null,
      results: !!revealed?.page.results,
      board: (revealed?.page.kind === PAGE.ARTICLE_LIST && revealed.page.board) || revealed?.jumpBack?.board || left.board,
      jumpBack: revealed?.jumpBack || null, left: left.board || null,
      targetPost: revealed?.post || null, identity: left.kind === PAGE.ARTICLE ? last.id : null
    };
    // PTT is not following: the page is revealed and nothing is sent for it.
    // After a reconnect PTT is brought to it instead (#348).
    if (this.routed) {
      clearTimeout(this.timer);
      if (this.retrying) this.core.view.setListLoading?.(false, PENDING_OWNER);
      this.retrying = null;
      // Still waiting (waitFor): PTT is brought once, to the last page shown.
      Object.assign(this, leg, { stalled: !this.deferred, presentedAt: null });
    } else if (this.stalled) {
      // The layer shown is another page now: a retry under way is not its.
      if (this.retrying) this.core.view.setListLoading?.(false, PENDING_OWNER);
      this.retrying = null;
      Object.assign(this, leg);
    } else this.legs.push(leg);
    this.layer = revealed?.layer || null;
    this.appBar = revealed?.appBar || null;
    this.toolbar = revealed?.toolbar || null;
    this.boardListVariant = revealed?.boardListVariant;
    this.post = revealed?.post || null;
    this.reveal?.(this.layer, revealed?.title || '', this.appBar);
    if (this.layer) {
      this.layer.show(true);
      this.bindLayer();
    }
    this.core._refreshScreenContext?.();
    this.mark('back', { level: left.kind, target: revealed?.page.kind || null, layer: !!this.layer });
    if (this.routed && this.deferred) return void this.step();
    if (this.routed) return void this.bringShown();
    if (this.stalled) return void this.notFollowed();
    // PTT already shows the page just left: it follows at once.
    if (this.presentedAt != null) {
      this.presentedAt = null;
      this.followNext();
    }
  }

  // Input on the revealed layer stays on it: a tap is remembered for after the
  // swap, and touches and scrolling defer the swap.
  // A finger's tap acts as it lifts, on what it went down on (#459): while the
  // page left slides away, the browser's own click can go to whatever is there
  // by then, or not come at all. One that began on the page left acts on
  // nothing. A tap that only stops the list's fling is left to the browser,
  // which sends no click for it. What asks PTT nothing acts at once (#471): an
  // image opens the viewer, and a link the browser opens is left to it.
  bindLayer() {
    const layer = this.layer;
    const listen = (target, type, fn, options) => {
      target.addEventListener(type, fn, options);
      this.layerListeners.push(() => target.removeEventListener(type, fn, options));
    };
    // Remembered by identity, like any other action. The dashboard's 更新 is
    // the page's refresh (screen_refresh.js), as a pull on it is; without a
    // connection it is answered as any other action.
    const tap = target => {
      const id = layer.tapOf(target);
      if (id?.refresh && this.core.conn?.isConnected) this.core.homeDashboard.refresh('button');
      else if (id) {
        // With no take-over near, what needs nothing from PTT runs in the
        // revealed page itself, also when it was remembered before.
        const here = () => !this.ended && this.layer === layer && !this.takesActions() && !!layer.openHere?.(id);
        const opens = layer.opensOf?.(target) || null;
        if (!here()) this.remember({ opens, run: () => layer.openTapped(this.core, id), drop: here });
      }
      return !!id;
    };
    // The finger that may be tapping, with what it went down on.
    let contact = null;
    this.touchedLayer = false;
    const take = {
      pointerdown: event => {
        contact = !event.isPrimary || event.pointerType === 'mouse' ? null : {
          id: event.pointerId, target: event.target, x: event.clientX, y: event.clientY, t: event.timeStamp,
          stopsFling: this.touchedLayer && performance.now() - this.lastScrollAt < HANDOFF_IDLE_MS
        };
      },
      pointerup: event => {
        const c = contact;
        if (!c || c.id !== event.pointerId || c.stopsFling || opensInBrowser(c.target) ||
            event.timeStamp - c.t > TAP_MS || Math.hypot(event.clientX - c.x, event.clientY - c.y) > ARTICLE_TAP_SLOP) return;
        contact = null;
        // The click still to come would land on the real page, once it has
        // taken over.
        if (layer.openImage?.(this.core, c.target) || tap(c.target)) this.core.articleGestures?.skipClick?.();
      },
      pointercancel: () => { contact = null; },
      contextmenu: () => { contact = null; },
      click: event => {
        const c = contact;
        contact = null;
        if (!event.pointerType || event.pointerType === 'mouse') tap(event.target);
        else if (c?.id === event.pointerId) tap(c.target);
      }
    };
    // The copy of the page has its renderer's own handlers under these: a
    // control the layer remembers a tap on must not act in the copy as well.
    listen(layer.el, 'click', event => {
      if (!layer.tapOf(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      take.click(event);
    }, true);
    for (const type of [...LOCAL_INPUT, 'pointercancel']) listen(layer.el, type, event => {
      stopLocal(event);
      take[type]?.(event);
    });
    // An image activated in the copy by a click (screen.js), as with a mouse.
    listen(layer.el, 'previewimage', event => {
      event.stopPropagation();
      layer.showImage?.(this.core, event.detail);
    });
    const touches = event => {
      this.touches = event.touches.length;
      this.step();
    };
    // A finger's later events go to its first target, which a re-render may
    // have removed from the layer by then.
    listen(layer.el, 'touchstart', event => {
      touches(event);
      this.touchedLayer = true;
      listen(event.target, 'touchend', touches);
      listen(event.target, 'touchcancel', touches);
    }, true);
    listen(layer.el, 'touchend', touches, true);
    listen(layer.el, 'touchcancel', touches, true);
    listen(layer.el, 'scroll', () => {
      this.lastScrollAt = performance.now();
      this.step();
    }, { capture: true, passive: true });
  }

  unbindLayer() {
    this.layerListeners.forEach(remove => remove());
    this.layerListeners = [];
    this.touches = 0;
  }

  // PTT shows the page a later Back left (#125): it is sent that Back, and
  // the handoff waits for what that Back shows.
  followNext() {
    clearTimeout(this.timer);
    Object.assign(this, this.legs.shift(), { sentAt: performance.now(), presentedAt: null });
    this.mark('follow', { level: this.level, target: this.target });
    // From its own task: the page PTT shows may still be presenting itself.
    this.followTimer = setTimeout(() => this.sendFollow());
    this.step();
  }

  sendFollow() {
    if (this.ended || this.stalled) return;
    this.followTimer = null;
    // A page left for the mailbox with no way back (#325), reached by a later
    // Back: as on a first Back to it (NavigationStack.begin), PTT is brought
    // by address from here on. The page itself has none, so it stays as one
    // PTT did not follow, with no bug; each Back below it brings PTT there.
    if (this.jumpBack?.kind === NO_ROUTE_BACK.kind) return void this.bringLast();
    if (this.follow?.(this.level, this.jumpBack, !!this.layer && !this.legs.length)) {
      return this.mark('sent', { level: this.level, target: this.target });
    }
    // Another operation owns the line for now: the Back waits for it, within
    // the handoff bound.
    if (performance.now() - this.sentAt >= HANDOFF_TIMEOUT_MS) return this.end('timeout');
    this.followTimer = setTimeout(() => this.sendFollow(), HANDOFF_REACH_POLL_MS);
  }

  // PTT shows the page the current Back expects: a later Back is sent next,
  // or the real page takes over once the reader is idle.
  answered(info) {
    if (this.legs.length) return this.followNext();
    // The page shown lies over the one PTT presented (`expects`): it holds that
    // one from this turn, before its session reads ahead.
    if (this.target !== this.expects) this.layer?.restPresented?.(this.core);
    this.presentedAt = performance.now();
    this.mark('presented', info);
    this.step();
  }

  // The owning session presented a real page of `kind`: an article list
  // (rebuilt, scrolled and positioned), a board list, the home dashboard, or an
  // article reopened by search backtracking.
  pagePresented(kind) {
    const core = this.core;
    if (this.deferred || this.stalled || this.followTimer != null || this.presentedAt != null) return;
    // Search backtracking stopped on the board list instead of the article.
    if (this.expects === PAGE.ARTICLE && kind === PAGE.ARTICLE_LIST) return this.end('unexpected');
    if (this.expects && kind !== this.expects) {
      // An article list presents itself again while it is being left; any
      // other page is PTT leaving the route the stack describes.
      if (kind === PAGE.ARTICLE_LIST || kind === PAGE.ARTICLE) return;
      return this.end('unexpected');
    }
    if (kind === PAGE.ARTICLE) {
      // A title edit changes the header-derived identity. The verified AID
      // used by search backtracking still names the same source.
      if (!this._onTargetPost() && openArticleKey(core) !== this.id) return this.end('unexpected');
      if (!this.legs.length) this.layer?.beginComparison?.(core);
    }
    if (kind === PAGE.ARTICLE_LIST && this.expects) {
      if (core.buf.pageState !== 2 || core.listSession?.state !== 'active') return;
      // A list that has not read its board yet, as after rebuilt search
      // results, presents itself again once it has.
      const board = listBoard(core);
      if (!board) return;
      // A gem directory being left (#325) presents itself again first.
      if (this.left && board === this.left && !sameBoard(board, this.board)) return;
      if (!sameBoard(board, this.board)) return this.end('unexpected');
      this.coverListLegs(board);
    }
    this.answered({ kind });
  }

  // Whether PTT shows the article expected, proved by its code.
  _onTargetPost() {
    const post = this.targetPost && this.core.aidNavigation?.currentPostAid?.();
    return !!post?.aid && post.aid === this.targetPost.aid && sameBoard(post.board, this.targetPost.board);
  }

  // A screen settled: it ends the handoff when it is PTT's answer and
  // something other than the page this Back expects.
  screenAnswered() {
    const core = this.core;
    // The preceding answer can still settle before the next Back is sent.
    if (this.ended || this.stalled || this.followTimer != null || this.presentedAt != null) return;
    // PTT is still settling the open left (deferSend): each screen it shows
    // restarts the silence bound.
    if (this.deferred) {
      this.sentAt = performance.now();
      return this.step();
    }
    // A pause PTT answered Back with, or the answer to the key dismissing it
    // (#189, back_pause_hold.js): the revealed page stays while PTT goes on to
    // the list. PTT left the route the stack describes on the way.
    if (core.backPause?.absorbs()) {
      this.detoured = true;
      return;
    }
    const pageState = core.buf.pageState;
    if (this.jumpBack && (core.aidNavigation?.active || core.listRoute?.active)) return;
    if (!this.expects) {
      // The page being left until a session presents its page; any other
      // screen is PTT's answer.
      if (this.level === PAGE.ARTICLE && pageState === 3 && openArticleKey(core) === this.identity) return;
      const leaving = this.level === PAGE.BOARD_LIST ? OWNER_BOARD_LIST : OWNER_ARTICLE_LIST;
      if (pageState === 2 && core.buf.listRenderOwner === leaving) return;
      return this.end('presented');
    }
    if (this.expects === PAGE.ARTICLE) {
      // Search backtracking reopens the article by its code, through screens
      // of its own, and presents it.
      if (core.articleShortcutSearch?.active || core.aidNavigation?.active) return;
      if (pageState === 3 && openArticleKey(core) === this.id) return;
      // A page the app holds over an article has no header of its own: that
      // article is known by its code.
      if (this.target !== this.expects && pageState === 3 && this._onTargetPost()) return;
    } else if (this.expects === PAGE.ARTICLE_LIST) {
      if (pageState === 3 && openArticleKey(core) === this.identity) return;
      if (pageState === 2 && easyReadingOn(readValuesWithDefault())) return;
    } else if (pageState === 1 || pageState === 2) {
      // Leaving an article list: the list itself until PTT answers, then the
      // main menu or a board list.
      return;
    }
    this.end('unexpected');
  }

  step() {
    if (this.ended || this.stalled) return;
    clearTimeout(this.timer);
    const next = handoffStep({
      ...this, touches: this.touches + this.holds, reached: this.layer?.reaches?.(this.core) ?? true, now: performance.now()
    });
    if (next.action === 'swap') {
      if (this.layer?.comparisonPlanned && !this.layer.comparison?.nearReady) return this.end('timeout');
      return this.end('presented');
    }
    if (next.action === 'timeout') return this.end('timeout');
    this.timer = setTimeout(() => this.step(), next.ms);
  }

  // Stops the timers and listeners; the handoff is over.
  cleanup() {
    this.ended = true;
    clearTimeout(this.timer);
    clearTimeout(this.followTimer);
    this.unbindLayer();
    this.listeners.forEach(remove => remove());
  }

  // The first part of an end (`how`, see NavigationStack._end): the revealed
  // page becomes PTT's real page, or is kept shown when its source is `gone`,
  // or under the loading page of an open made on it (`covered`, #540).
  close(how, { covered = false } = {}) {
    const core = this.core;
    this.mark('end', { how });
    if (this.action) this.diagAction(how === 'presented' ? 'run' : 'dropped', { reason: how, keys: this.action.sends?.length || 0 });
    const listRefresh = this.action?.refresh && ![PAGE.ARTICLE, PAGE.HOME, PAGE.LOCAL].includes(this.shownTarget());
    if (how === 'presented' && this.layer && !listRefresh) this.layer.alignReal(core);
    this.cleanup();
    core.view.setListLoading?.(false, PENDING_OWNER);
    if (how !== 'gone' && !covered) this.layer?.hide();
  }

  // The remembered action, once the end has shown the real page: run from its
  // own task when PTT presented the page, otherwise dropped. A comment on a
  // deleted source is refused by the stack instead. `page`: the loading page
  // the action's open has had since the tap (#540). It goes on as the open's
  // once that starts, or slides back out when none did: the row is gone, or
  // the page refused it. A Back made just before has given the open up.
  settleAction(how, isCurrent, page = null) {
    if (how === 'presented') this.isPresentedPage = isCurrent;
    const action = this.action;
    this.action = null;
    if (!action || how === 'gone') return;
    if (how !== 'presented') return void (action.drop?.(how) || this.notRun(action));
    setTimeout(() => {
      if (page && !page.waiting) return;
      if (isCurrent()) action.run();
      else if (!action.drop?.('left')) this.notRun(action);
      page?.withdraw();
    });
  }
}
