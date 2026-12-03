// The reply and post entrance (#208): core.openCompose(kind) asks PTT first
// (ComposeSession.probe), opens the writing page (ComposePage) with what easy
// reading holds, and hands the finished text to ComposeSession.start.
//
// The entrances name what the reader asked for, 'reply' or 'post'; the page
// under it decides the compose kind (#230): a reply over an open mail is a
// mail reply ('mailReply'), a post over the mailbox list a new mail ('mail').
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
//   leaving  the page was cancelled while PTT's quote was being fetched: the
//            session leaves PTT's editor first (progress overlay)
//
// A reply's quote is PTT's own (stage 2): as the page opens on a new reply
// the session fetches PTT's Y quote in the background (ComposeSession
// .fetchQuote); PTT's All quote is fetched when the reader asks for it. The
// page shows each mode's state (snapshot().quote) and inserts the text once
// it is there.
//
// Terminal input belongs to the compose screens while any of them is shown
// (App.setModalOpen('compose')).
import { i18n } from './i18n';
import { HINT_ERROR } from './status_hint';
import { serializedOpHint } from './serialized_op_gate';
import { articlePresented } from './article_hold';
import { boardNameFromKey, sameBoard } from './screen_titles';
import { clearComposeDraft, composeDraftKey, readComposeDraft } from './compose_draft';
import { COMPOSE_FAIL, articleHeadRows } from './compose_session';
import { composeKindKey, isReplyKind } from './compose_kind';
import { parseArticleAuthorId } from './comment_parse';
import { subjectKey } from './long_push_anchor';
import { FLOW_FAIL } from './compose_flow';
import { QUOTE_FAIL } from './compose_quote';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';

const MODAL_SOURCE = 'compose';
const HINT_MS = 3000;

// Screens past PTT's save: the post is on its way and cannot be taken back
// (ComposeSession.cancel ignores a cancel from there). A mail asks whether
// to keep a copy after it went out (keepCopy, then mailSent).
const SAVED_SCREENS = ['saveMenu', 'signature', 'posted', 'pause', 'keepCopy', 'mailSent'];

// The reader's titles and hints for each compose kind (compose_kind.js).
const kindMessage = (kind, outcome) => i18n(composeKindKey(kind, outcome));
// A board reply sent to the author's mailbox only is worded as a mail reply
// (#324): what went out, or did not, is a mail.
const sentKind = (kind, payload) =>
  kind === 'reply' && payload && payload.destination === 'mail' ? 'mailReply' : kind;

// PTT's own refusal kinds (compose_screen.js), worded by the client when the
// screen gave no message.
const PTT_REASONS = ['noReply', 'closedReply', 'reservedCategory', 'refused'];
export const DISCONNECTED = 'disconnected';

const KNOWN_REASONS = new Set([
  ...Object.values(COMPOSE_FAIL),
  ...Object.values(FLOW_FAIL),
  ...PTT_REASONS,
  ...Object.values(QUOTE_FAIL),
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

// The article on screen is a mail opened from the mailbox list (#196).
const readingMail = (core) => !!core?.easyReading?._readingMail?.();

// A reply's target: an easy-reading article of a board (PTT's READING state),
// neither a mail (see mailReplyTarget), the digest, a native pager nor a
// mirrored native prompt. null when the reply is not ours to take.
function replyBoard(core) {
  if (!core || !articlePresented(core)) return null;
  const er = core.easyReading;
  if (er && er._readingMail && er._readingMail()) return null;
  return core.aidNavigation?.readingBoard?.() || null;
}

// The author's id as the mail's header writes it (its 作者 line), the case
// kept for the page; PTT ids compare without it.
function mailAuthor(core) {
  for (const row of articleHeadRows(core.buf)) {
    const id = parseArticleAuthorId(row);
    if (id) return id;
  }
  return core.view?._articleAuthor || '';
}

// A mail reply's target (#230): an easy-reading mail opened from the mailbox
// list. PTT answers its author (mail.c#mail_reply); the page shows that id
// and the mail's subject. null when the article is no mail easy reading
// presents, or its header names no author.
export function mailReplyTarget(core) {
  if (!core || !articlePresented(core) || !readingMail(core)) return null;
  const recipient = mailAuthor(core);
  if (!recipient) return null;
  return { kind: 'mailReply', recipient, author: recipient, title: core.view?._articleTitle || '' };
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
    // Named on the page when the reply can only be mailed to them (#324).
    author: mailAuthor(core)
  };
}

// A post's target: list easy reading presents a board's full article list
// (not its search results, a gem directory, the mailbox or the user list) and the
// list takes a command. null otherwise.
function postBoardKey(core) {
  const ls = core && core.listSession;
  // The easy-reading switch, not view.useEasyReadingMode: that one is set when
  // an article opens in easy reading and stays latched between articles, so it
  // is false on a list reached before any article (list_session#_engageEligible).
  if (!ls || !easyReadingOn(readValuesWithDefault()) || !ls.aidJumpBoard) return null;
  if (typeof core.activeListSession === 'function' && core.activeListSession() !== ls) return null;
  if (ls.isUserList?.() || ls.isGemList?.() || ls.isMailList?.()) return null;
  const key = ls.aidJumpBoard();
  return key == null ? null : key;
}

export function postTarget(core) {
  const key = postBoardKey(core);
  // A list whose title omits the board name is still the board's list.
  // The board is '' when the title row has no board name: open() refuses that.
  return key == null ? null : { kind: 'post', board: boardNameFromKey(key) || '' };
}

// The easy-reading mailbox list is shown and takes a command (#230).
function mailboxShown(core) {
  const ls = core && core.listSession;
  if (!ls || !easyReadingOn(readValuesWithDefault()) || !ls.mailboxPresented) return false;
  if (typeof core.activeListSession === 'function' && core.activeListSession() !== ls) return false;
  return !!ls.mailboxPresented();
}

// A new mail's target: the mailbox list (mail.c#m_send asks the recipient).
export function mailTarget(core) {
  return mailboxShown(core) ? { kind: 'mail', recipient: '' } : null;
}

// What the entrance's kind ('reply' or 'post') is on the page shown: the
// compose target (its kind is the compose kind), or null.
function targetFor(core, kind) {
  if (kind === 'reply') return readingMail(core) ? mailReplyTarget(core) : replyTarget(core);
  return mailboxShown(core) ? mailTarget(core) : postTarget(core);
}

// The page the kind starts from is still shown, on the request's board (the
// page is modal, so only a reconnect could have moved it).
function stillThere(core, request) {
  if (request.kind === 'mailReply') {
    // The same mail: its author and title, as the session's anchor check
    // reads them (long_push_anchor.articleAnchor).
    const now = mailReplyTarget(core);
    return (
      !!now &&
      now.recipient.toLowerCase() === String(request.recipient || '').toLowerCase() &&
      subjectKey(now.title) === subjectKey(request.title)
    );
  }
  if (request.kind === 'mail') return mailboxShown(core);
  if (request.kind === 'reply') {
    const board = replyBoard(core);
    return !!board && sameBoard(board, request.board);
  }
  const key = postBoardKey(core);
  if (key == null) return false;
  const board = boardNameFromKey(key) || '';
  return board.toLowerCase() === String(request.board || '').toLowerCase();
}

// The quote modes PTT's quote prompt offers (compose_quote.QUOTE_ANSWERS),
// each { status: 'idle'|'loading'|'ready'|'failed', text, message }.
const QUOTE_MODES = ['quote', 'all'];
const QUOTE_IDLE = Object.freeze({ status: 'idle', text: '', message: '' });
const NO_QUOTES = Object.freeze({ quote: QUOTE_IDLE, all: QUOTE_IDLE });

const IDLE = Object.freeze({
  mode: 'idle',
  kind: null,
  request: null,
  progress: null,
  notice: null,
  quote: NO_QUOTES
});

export class ComposeController {
  constructor(core) {
    this.core = core;
    this._state = IDLE;
    this._listeners = new Set();
    // The quote mode the session is fetching now, and a send waiting for
    // that fetch to give PTT back.
    this._quoteRun = null;
    this._pendingSend = null;
    // What runs once the writing page has been left for a tap elsewhere
    // (leaveThen), or null.
    this._afterLeave = null;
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

  // { mode, kind, request, progress, notice, quote, leaveAsked, canCancel }
  //   request   the writing page's request (kept while sending and after a
  //             failed send, so the page opens again on its draft)
  //   progress  { phase, screen } while PTT is driven
  //   notice    { title, message, source, editable }
  //   quote     { quote, all }: PTT's quote for each mode (a reply)
  //   leaveAsked  counts the leaves asked of the writing page (leaveThen)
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
    const mode = this._state.mode;
    if (this._afterLeave && mode !== 'writing' && mode !== 'leaving') {
      const next = this._afterLeave;
      this._afterLeave = null;
      // The page closed: nothing was sent, and PTT is back where it was
      // opened (a quote fetch's editor is left first). A send, a notice or
      // a disconnect drops the tap.
      if (mode === 'idle') next();
    }
  }

  _hint(text, level) {
    if (text) this.core?.view?.flashListHint?.(text, HINT_MS, level);
  }

  // The session's progress; null (it ended) changes nothing here: its report
  // follows at once and sets the next mode.
  _progressed(progress) {
    const mode = this._state.mode;
    // A quote fetch runs under the page (or under a send waiting for it).
    if (this._quoteRun) return;
    if (!progress || (mode !== 'probe' && mode !== 'sending')) return;
    this._set({ progress });
  }

  // ---------------------------------------------------------------------------
  // The entrance
  // ---------------------------------------------------------------------------

  // core.openCompose(kind), kind 'reply' (an easy-reading article or mail) or
  // 'post' (an easy-reading article list or the mailbox list; see targetFor
  // for the compose kind each becomes). true: the compose screens took the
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
    // (the digest, a native pager) still leaves the caller its own route.
    const target = targetFor(core, kind);
    if (!target) return false;
    const composeKind = target.kind;
    const busy = serializedOpHint(core);
    if (busy || session.busy) {
      this._hint(busy || i18n('composePage_busy'), HINT_ERROR);
      return true;
    }
    if (composeKind === 'post' && !target.board) {
      // One draft key (`post:`) would serve every such board.
      this._hint(i18n('composePage_noBoardName'), HINT_ERROR);
      return true;
    }
    this._set({
      mode: 'probe',
      kind: composeKind,
      request: null,
      notice: null,
      quote: NO_QUOTES,
      progress: { phase: 'probe', screen: null }
    });
    let answered = false;
    const started = session.probe(composeKind, (answer) => {
      answered = true;
      this._probed(composeKind, target, answer);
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
        // PTT offers only the author's mailbox (#324): 'noReply' (the board
        // takes no replies) or 'boardBlocked' (the reader may not post on it).
        mailOnly: (kind === 'reply' && a.mailOnly) || null,
        // Not known before the editor: the smaller limit holds.
        largeBoard: false
      };
      this._set({ mode: 'writing', request, progress: null, quote: NO_QUOTES });
      // The page opens with no quote; PTT's Y quote is fetched meanwhile, so
      // the quote button usually inserts at once. A restored draft has its
      // text already.
      if (isReplyKind(kind) && !readComposeDraft(composeDraftKey(request))) this.fetchQuote('quote');
      return;
    }
    // The reader stopped the probe.
    if (a.kind === 'cancel' || a.reason === COMPOSE_FAIL.cancelled) return this._set(IDLE);
    this._set({
      mode: 'notice',
      progress: null,
      request: null,
      notice: {
        title: kindMessage(kind, 'refused'),
        message: composeMessage(a),
        source: a.source || 'client',
        editable: false
      }
    });
  }

  // ---------------------------------------------------------------------------
  // The writing page and the overlays
  // ---------------------------------------------------------------------------

  // The page's cancel (or Back): nothing is sent; the draft stays. A quote
  // fetch in PTT's editor is left first.
  cancelPage() {
    if (this._state.mode !== 'writing') return;
    if (!this._quoteRun) return this._set(IDLE);
    this._set({ mode: 'leaving', progress: { phase: 'leaving', screen: null } });
    this.core.compose?.cancel();
  }

  // A tap elsewhere that leaves the writing page first (the inbox's new-mail
  // item, #325): the page runs its own cancel, as its cancel button does (it
  // asks to keep or discard a written text; ComposePage's leaveAsked), and
  // `next` runs once the page has closed. Keeping on editing drops `next`
  // (keepEditing). Returns whether the page was asked.
  leaveThen(next) {
    if (this._state.mode !== 'writing' || typeof next !== 'function') return false;
    this._afterLeave = next;
    this._set({ leaveAsked: (this._state.leaveAsked || 0) + 1 });
    return true;
  }

  // The reader kept on editing: the tap that asked the page to leave is dropped.
  keepEditing() {
    this._afterLeave = null;
  }

  // PTT's own quote for the reply, mode 'quote' (Y) or 'all': fetched once per
  // mode while the page is open (a failed one again on request). One fetch at
  // a time; another mode waits for its turn.
  fetchQuote(mode) {
    const s = this._state;
    if (s.mode !== 'writing' || !isReplyKind(s.kind) || !QUOTE_MODES.includes(mode)) return;
    const status = s.quote[mode].status;
    if (status === 'loading' || status === 'ready') return;
    this._setQuote(mode, { status: 'loading', text: '', message: '' });
    this._nextQuote();
  }

  _setQuote(mode, q) {
    this._set({ quote: { ...this._state.quote, [mode]: q } });
  }

  _quoteFailed(mode, message) {
    this._setQuote(mode, { status: 'failed', text: '', message });
  }

  _nextQuote() {
    const s = this._state;
    const core = this.core;
    const session = core.compose;
    if (s.mode !== 'writing' || this._quoteRun || !session || session.busy) return;
    const mode = QUOTE_MODES.find((m) => s.quote[m].status === 'loading');
    if (!mode) return;
    const busy = serializedOpHint(core);
    if (busy) return this._quoteFailed(mode, busy);
    // No stillThere here: the fetch right after the probe starts while easy
    // reading may still mirror the article the probe opened again. The session
    // starts only on PTT's article, as the probe does.
    this._quoteRun = mode;
    let reported = false;
    const started = session.fetchQuote(
      mode,
      (result) => {
        reported = true;
        this._quoted(mode, result);
      },
      s.kind
    );
    if (!started && !reported) {
      this._quoteRun = null;
      this._quoteFailed(mode, i18n('composePage_notReady'));
    }
  }

  _quoted(mode, result) {
    this._quoteRun = null;
    const r = result || {};
    const s = this._state;
    // The page was cancelled meanwhile: PTT is left, nothing else to do.
    if (s.mode === 'leaving') return this._set(IDLE);
    if (r.kind === 'done') this._setQuote(mode, { status: 'ready', text: r.text || '', message: '' });
    // Cancelled for a send: asked again if the reader still wants it.
    else if (r.kind === 'cancel') this._setQuote(mode, QUOTE_IDLE);
    else this._quoteFailed(mode, composeMessage(r));
    const payload = this._pendingSend;
    if (payload && this._state.mode === 'sending') {
      this._pendingSend = null;
      this._sendNow(payload);
      return;
    }
    this._nextQuote();
  }

  // The page's send: payload as ComposePage's onSend.
  send(payload) {
    const s = this._state;
    if (s.mode !== 'writing' || !payload) return false;
    const core = this.core;
    // A quote fetch no longer needed (the page waits for a quote it shows):
    // the send follows once the fetch gave PTT back.
    if (this._quoteRun) {
      this._pendingSend = payload;
      this._set({ mode: 'sending', progress: { phase: 'sending', screen: null } });
      core.compose.cancel();
      return true;
    }
    return this._sendNow(payload);
  }

  // Checks, then the session's start. From the page, or from a send that
  // waited for a quote fetch (mode 'sending' already).
  _sendNow(payload) {
    const s = this._state;
    const core = this.core;
    const session = core.compose;
    const back = (hint) => {
      if (this._state.mode === 'sending') this._set({ mode: 'writing', progress: null });
      this._hint(hint, HINT_ERROR);
      return false;
    };
    const busy = serializedOpHint(core);
    if (busy) return back(busy);
    if (!stillThere(core, s.request)) return back(i18n('composePage_notReady'));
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
    const kind = sentKind(s.kind, payload);
    if (r.kind === 'done') {
      clearComposeDraft(payload.draftKey);
      this._set(IDLE);
      this._hint(kindMessage(kind, 'done'));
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
        title: kindMessage(kind, 'failed'),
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
    // A send still waiting for the quote fetch: nothing of it is sent yet.
    if (this._pendingSend) {
      this._pendingSend = null;
      return this._set({ mode: 'writing', progress: null });
    }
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
    this._quoteRun = null;
    this._pendingSend = null;
    this._afterLeave = null;
    if (s.mode === 'idle') return;
    const written = s.mode === 'writing' || s.mode === 'sending' || (s.notice && s.notice.editable);
    if (!written) return this._set(IDLE);
    this._set({
      mode: 'notice',
      request: null,
      progress: null,
      notice: {
        title: kindMessage(s.kind, 'failed'),
        message: composeMessage({ source: 'client', reason: DISCONNECTED }),
        source: 'client',
        editable: false
      }
    });
  }
}

export default ComposeController;
