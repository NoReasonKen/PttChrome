// The reply and post entrance (#208): core.openCompose(kind) asks PTT first
// (ComposeSession.probe), opens the writing page (ComposePage) with what easy
// reading holds, and hands the finished text to ComposeSession.start.
//
// Plain JS, as help_menu.js's controller: the React layer
// (components/ComposePage/ComposeLayer.jsx) renders snapshot() and calls the
// methods below; subscribe(fn) tells it each new snapshot.
//
// One mode at a time:
//   idle     nothing shown
//   probe    PTT is asked (progress overlay over the article or list)
//   writing  the writing page is open; nothing is on the wire
//   sending  the session types what was written (progress overlay; the page
//            stays mounted under it, hidden, its draft saved)
//   notice   why nothing was sent (PTT's own words, or the client's reason);
//            after a failed send it offers the page again (the draft is kept)
//
// Terminal input belongs to the compose screens while any of them is shown
// (App.setModalOpen('compose')).
import { i18n } from './i18n';
import { HINT_ERROR } from './status_hint';
import { serializedOpHint } from './serialized_op_gate';
import { articlePresented } from './article_hold';
import { boardNameFromKey, sameBoard } from './screen_titles';
import { clearComposeDraft } from './compose_draft';
import { COMPOSE_FAIL } from './compose_session';
import { FLOW_FAIL } from './compose_flow';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';

const MODAL_SOURCE = 'compose';
const HINT_MS = 3000;

// Screens past PTT's save: the post is on its way and cannot be taken back
// (ComposeSession.cancel ignores a cancel from there).
const SAVED_SCREENS = ['saveMenu', 'signature', 'posted', 'pause'];

// PTT's own refusal kinds (compose_screen.js), worded by the client when the
// screen gave no message.
const PTT_REASONS = ['noReply', 'closedReply', 'reservedCategory', 'refused'];
export const DISCONNECTED = 'disconnected';

const KNOWN_REASONS = new Set([
  ...Object.values(COMPOSE_FAIL),
  ...Object.values(FLOW_FAIL),
  ...PTT_REASONS,
  DISCONNECTED
]);

// What the reader is told for an outcome: PTT's words as they are, else the
// client's sentence for the reason.
export function composeMessage(outcome) {
  const o = outcome || {};
  if (o.source === 'ptt' && o.message) return String(o.message);
  const key = KNOWN_REASONS.has(o.reason) ? 'composePage_reason_' + o.reason : 'composePage_reason_unknown';
  return i18n(key) || '';
}

// The article's rows as easy reading holds them, for the quote: its
// accumulated page, else the screen.
function articleRows(buf) {
  const acc = buf.pageLines;
  const rows = [];
  if (acc && acc.length) {
    for (let r = 0; r < acc.length; ++r) rows.push(buf.getRowText(r, 0, buf.cols, acc));
  } else {
    for (let r = 0; r < buf.rows - 1; ++r) rows.push(buf.getRowText(r, 0, buf.cols));
  }
  return rows;
}

// A reply's target: an easy-reading article of a board (PTT's READING state),
// neither a mail (#196), the digest, a native pager nor a mirrored native
// prompt. null when the reply is not ours to take.
function replyBoard(core) {
  if (!core || !articlePresented(core)) return null;
  const er = core.easyReading;
  if (er && er._readingMail && er._readingMail()) return null;
  return core.aidNavigation?.readingBoard?.() || null;
}

export function replyTarget(core) {
  const board = replyBoard(core);
  if (!board) return null;
  const view = core.view;
  const post = core.aidNavigation.currentPostAid?.();
  return {
    kind: 'reply',
    board,
    aid: post && post.aid && sameBoard(post.board, board) ? post.aid : null,
    title: view._articleTitle || '',
    author: view._articleAuthor || null,
    articleRows: articleRows(core.buf)
  };
}

// A post's target: list easy reading presents a board's full article list
// (not its search results, the digest, the mailbox or the user list) and the
// list takes a command. null otherwise.
function postBoardKey(core) {
  const ls = core && core.listSession;
  // The easy-reading switch, not view.useEasyReadingMode: that one is set when
  // an article opens in easy reading and stays latched between articles, so it
  // is false on a list reached before any article (list_session#_engageEligible).
  if (!ls || !easyReadingOn(readValuesWithDefault()) || !ls.aidJumpBoard) return null;
  if (typeof core.activeListSession === 'function' && core.activeListSession() !== ls) return null;
  if (ls.isUserList?.() || ls.isDigestList?.() || ls.isMailList?.()) return null;
  const key = ls.aidJumpBoard();
  return key == null ? null : key;
}

export function postTarget(core) {
  const key = postBoardKey(core);
  // A list whose title omits the board name is still the board's list.
  // The board is '' when the title row has no board name: open() refuses that.
  return key == null ? null : { kind: 'post', board: boardNameFromKey(key) || '' };
}

const targetFor = (core, kind) => (kind === 'reply' ? replyTarget(core) : postTarget(core));

// The page the kind starts from is still shown, on the request's board (the
// page is modal, so only a reconnect could have moved it).
function stillThere(core, request) {
  if (request.kind === 'reply') {
    const board = replyBoard(core);
    return !!board && sameBoard(board, request.board);
  }
  const key = postBoardKey(core);
  if (key == null) return false;
  const board = boardNameFromKey(key) || '';
  return board.toLowerCase() === String(request.board || '').toLowerCase();
}

const IDLE = Object.freeze({ mode: 'idle', kind: null, request: null, progress: null, notice: null });

export class ComposeController {
  constructor(core) {
    this.core = core;
    this._state = IDLE;
    this._listeners = new Set();
    const session = core && core.compose;
    if (session) session.onChange = (progress) => this._progressed(progress);
  }

  get mode() {
    return this._state.mode;
  }

  // Any compose screen is shown (the modal source is held meanwhile).
  get shown() {
    return this._state.mode !== 'idle';
  }

  // { mode, kind, request, progress, notice, canCancel }
  //   request   the writing page's request (kept while sending and after a
  //             failed send, so the page opens again on its draft)
  //   progress  { phase, screen } while PTT is driven
  //   notice    { title, message, source, editable }
  snapshot() {
    const s = this._state;
    const p = s.progress;
    const canCancel = (s.mode === 'probe' || s.mode === 'sending') &&
      !(p && (p.phase === 'leaving' || SAVED_SCREENS.includes(p.screen)));
    return { ...s, canCancel };
  }

  // fn(snapshot) after each change; returns the unsubscribe.
  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _set(patch) {
    this._state = { ...this._state, ...patch };
    this.core?.setModalOpen?.(MODAL_SOURCE, this.shown);
    const snap = this.snapshot();
    this._listeners.forEach((fn) => fn(snap));
  }

  _hint(text, level) {
    if (text) this.core?.view?.flashListHint?.(text, HINT_MS, level);
  }

  // The session's progress; null (it ended) changes nothing here: its report
  // follows at once and sets the next mode.
  _progressed(progress) {
    const mode = this._state.mode;
    if (!progress || (mode !== 'probe' && mode !== 'sending')) return;
    this._set({ progress });
  }

  // ---------------------------------------------------------------------------
  // The entrance
  // ---------------------------------------------------------------------------

  // core.openCompose(kind), kind 'reply' (an easy-reading article) or 'post'
  // (an easy-reading article list). true: the compose screens took the
  // action (PTT is asked first), or refused it here with a hint (the wire is
  // busy, a post list without a board name): nothing is sent and the caller
  // does nothing further. false: nothing was done, and the caller keeps its
  // own route (the native key, a refusal hint): no compose session, the page
  // is not the one the kind starts from, compose screens already shown, or no
  // compose layer is mounted.
  open(kind) {
    const core = this.core;
    const session = core && core.compose;
    if ((kind !== 'reply' && kind !== 'post') || !session) return false;
    // No compose layer mounted (ContextMenu): nowhere to show the page.
    if (!this._listeners.size) return false;
    if (this.shown) return false;
    // The target first: a busy wire over a page the kind does not start from
    // (a mail, the digest) still leaves the caller its native route.
    const target = targetFor(core, kind);
    if (!target) return false;
    const busy = serializedOpHint(core);
    if (busy || session.busy) {
      this._hint(busy || i18n('composePage_busy'), HINT_ERROR);
      return true;
    }
    if (kind === 'post' && !target.board) {
      // One draft key (`post:`) would serve every such board.
      this._hint(i18n('composePage_noBoardName'), HINT_ERROR);
      return true;
    }
    this._set({ mode: 'probe', kind, request: null, notice: null, progress: { phase: 'probe', screen: null } });
    let answered = false;
    const started = session.probe(kind, (answer) => {
      answered = true;
      this._probed(kind, target, answer);
    });
    if (!started) {
      if (!answered) this._set(IDLE);
      return false;
    }
    return true;
  }

  _probed(kind, target, answer) {
    if (this._state.mode !== 'probe') return;
    const a = answer || {};
    if (a.blocked === false) {
      const request = {
        ...target,
        categories: kind === 'post' ? a.categories || [] : [],
        mailAllowed: kind === 'reply' && !!a.mail,
        // Not known before the editor: the smaller limit holds.
        largeBoard: false
      };
      return this._set({ mode: 'writing', request, progress: null });
    }
    // The reader stopped the probe.
    if (a.kind === 'cancel' || a.reason === COMPOSE_FAIL.cancelled) return this._set(IDLE);
    this._set({
      mode: 'notice',
      progress: null,
      request: null,
      notice: {
        title: i18n(kind === 'reply' ? 'composePage_refusedReply' : 'composePage_refusedPost'),
        message: composeMessage(a),
        source: a.source || 'client',
        editable: false
      }
    });
  }

  // ---------------------------------------------------------------------------
  // The writing page and the overlays
  // ---------------------------------------------------------------------------

  // The page's cancel (or Back): nothing is sent; the draft stays.
  cancelPage() {
    if (this._state.mode === 'writing') this._set(IDLE);
  }

  // The page's send: payload as ComposePage's onSend.
  send(payload) {
    const s = this._state;
    if (s.mode !== 'writing' || !payload) return false;
    const core = this.core;
    const session = core.compose;
    const busy = serializedOpHint(core);
    if (busy) {
      this._hint(busy, HINT_ERROR);
      return false;
    }
    if (!stillThere(core, s.request)) {
      this._hint(i18n('composePage_notReady'), HINT_ERROR);
      return false;
    }
    this._set({ mode: 'sending', progress: { phase: 'sending', screen: null } });
    let reported = false;
    const started = session.start(payload, s.request, (result) => {
      reported = true;
      this._sent(payload, result);
    });
    if (!started && !reported) {
      this._set({ mode: 'writing', progress: null });
      this._hint(i18n('composePage_notReady'), HINT_ERROR);
      return false;
    }
    return true;
  }

  _sent(payload, result) {
    const s = this._state;
    if (s.mode !== 'sending') return;
    const r = result || {};
    if (r.kind === 'done') {
      clearComposeDraft(payload.draftKey);
      this._set(IDLE);
      this._hint(i18n(s.kind === 'reply' ? 'composePage_doneReply' : 'composePage_donePost'));
      return;
    }
    // The reader stopped it: back to the page, on the draft.
    if (r.kind === 'cancel' || r.reason === COMPOSE_FAIL.cancelled) {
      this._set({ mode: 'writing', progress: null });
      this._hint(i18n('composePage_stopped'));
      return;
    }
    this._set({
      mode: 'notice',
      progress: null,
      notice: {
        title: i18n(s.kind === 'reply' ? 'composePage_failedReply' : 'composePage_failedPost'),
        message: composeMessage(r),
        source: r.source || 'client',
        editable: true
      }
    });
  }

  // The overlay's cancel: stop what is not sent yet (the session leaves PTT's
  // flow and reports a cancel).
  cancelRun() {
    if (!this.snapshot().canCancel) return;
    this.core.compose?.cancel();
  }

  // Close the notice; edit: open the writing page again on its draft.
  closeNotice(edit) {
    const s = this._state;
    if (s.mode !== 'notice') return;
    if (edit && s.notice && s.notice.editable && s.request)
      return this._set({ mode: 'writing', notice: null });
    this._set(IDLE);
  }

  // The connection closed (after ComposeSession.reset): the page and the
  // overlays go; a written text stays in its draft, and the reader is told.
  reset() {
    const s = this._state;
    if (s.mode === 'idle') return;
    const written = s.mode === 'writing' || s.mode === 'sending' || (s.notice && s.notice.editable);
    if (!written) return this._set(IDLE);
    this._set({
      mode: 'notice',
      request: null,
      progress: null,
      notice: {
        title: i18n(s.kind === 'reply' ? 'composePage_failedReply' : 'composePage_failedPost'),
        message: composeMessage({ source: 'client', reason: DISCONNECTED }),
        source: 'client',
        editable: false
      }
    });
  }
}

export default ComposeController;
