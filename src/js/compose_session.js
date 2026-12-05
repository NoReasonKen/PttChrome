// Drives PTT through a reply, a post or a mail written on the writing page
// (#208; mail #230).
//
// The text is written locally first (ComposePage); only then does this
// session go through PTT's screens, one key sequence at a time on the shared
// CommandQueue: send → wait for a settled frame that is a new screen →
// classify it (compose_screen.js) → ask compose_flow.js what to send there.
// Completion is read from the screen, never from timing.
//
// Three entry points, as for a long comment (probe, write, send):
//   probe       before the writing page opens: send the entry key (y in an
//               article or a mail, Ctrl-P on the list or the mailbox), read
//               PTT's first answer (the reply destinations, the board's
//               categories, the recipient field, the mail reply's title
//               question, or a refusal in PTT's own words), then leave PTT's
//               flow again.
//   fetchQuote  while the writing page is open (a reply, a mail reply): run
//               the reply up to
//               PTT's editor answering the quote prompt, read the quote PTT
//               put there (compose_quote.js), then leave without saving.
//   start       send what was written, from the entry key to PTT's list.
//
// Where PTT leaves the reader: bbs.c#do_reply always returns to the article
// list (FULLUPDATE), also when the reply is refused or left. A reply that is
// out stays there (the list's end holds it); after a probe, a cancel or a
// failure PTT's flow left, the session opens the article again, checks it is
// the same one (long_push_anchor.articleAnchor) and the reading record puts
// the reader back on their row ('compose-reply'). A post starts and ends on
// the list ('compose-post'), back at the row the reader had selected (#366).
//
// Mail (#230) follows the same two shapes: mail.c#mail_reply leaves the
// reader on the mailbox list (the mail is closed), so a mail reply is a reply
// ('compose-mailReply': the mail opened again with Enter and checked by its
// author and title); a new mail starts and ends on the mailbox list, as a
// post does ('compose-mail').
//
// Deliberately conservative, as in long_push_session.js:
//   - no Ctrl-L and no queue probe: a stray key in PTT's editor is text in a
//     public post. A timeout is a failure.
//   - an unknown screen stops the flow; the session then leaves PTT's flow
//     screen by screen with compose_flow.abortKeys, and stops where it no
//     longer knows the screen. The text stays in the local draft
//     (compose_draft.js), which only a post that is out clears.
//
// The session reports reasons, not sentences (compose_flow.FLOW_FAIL and
// COMPOSE_FAIL below); PTT's own words are passed through as they are.

import { u2b } from './string_util';
import { classifyComposeScreen } from './compose_screen';
import { composePlan, initialProgress, nextComposeKeys, abortKeys, FLOW_FAIL } from './compose_flow';
import { isReplyKind } from './compose_kind';
import { QUOTE_ANSWERS, QuoteReader, editorView, quoteKeys } from './compose_quote';
import { articleAnchor } from './long_push_anchor';
import { recordFor } from './reading_record';

const STEP_TIMEOUT_MS = 5000;
const STEP_HARD_TIMEOUT_MS = 12000;
// PTT echoes a long text while it reads it; each settle re-arms the soft
// timeout, and the hard cap grows with the text.
const TYPE_HARD_MS_PER_KB = 2000;
// Leaving the editor takes the most screens: editor → confirm → pause → list.
const MAX_ABORT_STEPS = 6;
// The article's header rows (author, title) are within its first rows.
const HEAD_ROWS = 6;

const HOLD_SOURCE = 'compose';

// Failures the session names itself (source 'client').
export const COMPOSE_FAIL = {
  cancelled: 'cancelled',
  // PTT went back to the list without asking anything (do_reply's silent
  // permission checks, a group board).
  notAllowed: 'notAllowed',
  noResponse: 'noResponse',
  screenChanged: 'screenChanged',
  // The article opened again is not the one replied to.
  articleMoved: 'articleMoved'
};

// mail.c: Ctrl-P in the mailbox list is m_send; y in a mail is mail_reply.
const ENTRY_KEYS = { reply: 'y', post: '\x10', mail: '\x10', mailReply: 'y' };
const ARTICLE_PAGE = 3;

// A frame as the session compares it: compose_screen's reading plus the list
// session's (an article and a list are both 'other' to compose_screen).
const frameOf = (facts) => ({
  screen: classifyComposeScreen(facts.rowTexts),
  listKind: facts.kind || null
});
const sameFrame = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const CANCELLED = Object.freeze({ kind: 'cancel', source: 'client', reason: COMPOSE_FAIL.cancelled, message: '' });

// The article's (or the mail's) first rows, where its header is: easy
// reading's accumulated page when it has one, else the screen.
export function articleHeadRows(buf) {
  if (!buf || typeof buf.getRowText !== 'function') return [];
  const acc = buf.pageLines;
  const useAcc = !!(acc && acc.length);
  const n = Math.min(HEAD_ROWS, useAcc ? acc.length : buf.rows || 0);
  const out = [];
  for (let r = 0; r < n; ++r) out.push(useAcc ? buf.getRowText(r, 0, buf.cols, acc) : buf.getRowText(r, 0, buf.cols));
  return out;
}

export class ComposeSession {
  constructor(core, view, termBuf, queue) {
    this._core = core;
    this._view = view;
    this._termBuf = termBuf;
    this._queue = queue;
    // A key sequence is on the wire: the terminal's input entrances swallow
    // the reader's keys meanwhile (as for longPush.active).
    this.active = false;
    // Progress for an overlay: { phase: 'probe'|'sending'|'leaving', screen }
    // or null once the session has ended.
    this.onChange = null;
    // A reply run's reading position and article, for a run its report starts
    // (set only while the report runs, see _finish).
    this._carry = null;
    this._reset();
  }

  _reset() {
    this._phase = 'idle';
    // What this run is for: 'probe', 'quote' or 'sending' (phase becomes
    // 'leaving' on the way out; the run stays).
    this._run = null;
    this._kind = null;
    this._plan = null;
    this._progress = initialProgress();
    this._abortSteps = 0;
    this._cancelling = false;
    this._done = null;
    this._frame = null;
    this._anchor = null;
    this._bookmark = null;
    this._readLineIndex = null;
    // A quote fetch: { mode, answered, reader }.
    this._quote = null;
    // A cancel during a quote fetch, taken at the next frame (see cancel).
    this._cancelRequested = false;
  }

  get busy() {
    return this.active;
  }

  // term_view holds PTT's frames under the list while a post runs
  // (_navigationHeld): its category prompt and editor never show on the grid.
  // A reply runs over the article, which the article hold keeps on screen.
  // A new mail runs over the mailbox list the same way.
  get holding() {
    return this.active && !!this._kind && !isReplyKind(this._kind);
  }

  get phase() {
    return this._phase;
  }

  // ---------------------------------------------------------------------------
  // Entry points
  // ---------------------------------------------------------------------------

  // Ask PTT before the writing page opens. kind: 'reply' (from an article),
  // 'post' (from the article list), 'mail' (from the mailbox list) or
  // 'mailReply' (from an open mail). onAnswer({ blocked: false, categories }
  // for a post, { blocked: false, mail } for a reply (plus mailOnly, 'noReply'
  // or 'boardBlocked', when PTT offers only the author's mailbox), { blocked:
  // false } for the mail kinds) or onAnswer({ blocked: true, source, reason,
  // message }).
  probe(kind, onAnswer) {
    if (!this._begin(kind, 'probe', onAnswer)) return false;
    this._step(ENTRY_KEYS[kind], (frame) => this._afterProbe(frame.screen));
    return true;
  }

  // Fetch PTT's own quote for the reply from the article (or the mail) PTT
  // shows. mode: 'quote' (PTT's Y) or 'all' (PTT's All); kind: 'reply'
  // (default) or 'mailReply'. onResult({ kind: 'done', mode, text }) or
  // onResult({ kind: 'fail' | 'cancel', source, reason, message }).
  fetchQuote(mode, onResult, kind = 'reply') {
    if (!QUOTE_ANSWERS[mode] || !isReplyKind(kind)) return false;
    if (!this._begin(kind, 'quote', onResult)) return false;
    this._quote = { mode, answered: false, reader: null };
    this._step(ENTRY_KEYS[kind], (frame, rows, curY) => this._quoteAnswer(frame, curY));
    return true;
  }

  // Send what was written. payload: ComposePage's onSend; request: the page's
  // request (categories for a post). onResult({ kind: 'done' }) or
  // onResult({ kind: 'fail' | 'cancel', source, reason, message }).
  start(payload, request, onResult) {
    const plan = composePlan(payload, request && request.categories);
    if (!this._begin(plan.kind, 'sending', onResult)) return false;
    this._plan = plan;
    this._step(ENTRY_KEYS[plan.kind], (frame, rows) => this._answer(frame, rows));
    return true;
  }

  // Stop what is not sent yet and leave PTT's flow. A post already saved
  // cannot be taken back; the flow then simply finishes.
  cancel() {
    if (!this.active || this._cancelling || this._phase === 'leaving') return;
    if (this._progress.saved) return;
    // A quote fetch takes its cancel at the next frame instead of flushing:
    // the editor would otherwise be left from a screen read before the
    // keys on the wire took effect (a Ctrl-C meant for the quote prompt
    // landing in the editor). Its steps are short.
    if (this._run === 'quote') {
      this._cancelRequested = true;
      return;
    }
    this._cancelling = true;
    // flush drops the in-flight step too (its onFlushed gives way to us).
    this._queue.flush();
    this._leave({ kind: 'cancel', source: 'client', reason: COMPOSE_FAIL.cancelled, message: '' });
  }

  // The connection closed: drop the run without a key, a hold or a report. The
  // App's disconnect resets the holds, the list sessions and the queue itself;
  // without this, the queue's flush would finish the run as a failure and
  // hold the article on the next connection.
  reset() {
    if (!this.active) return;
    this.active = false;
    this._emit(null);
    this._reset();
  }

  _begin(kind, phase, report) {
    if (this.active || !ENTRY_KEYS[kind]) return false;
    // A reply starts in the article (or the mail) PTT shows; a post and a new
    // mail on the list.
    if (isReplyKind(kind) && this._termBuf.pageState !== ARTICLE_PAGE) return false;
    this._reset();
    this._kind = kind;
    this._phase = phase;
    this._run = phase;
    this._done = report;
    this.active = true;
    this._prologue();
    this._frame = { screen: classifyComposeScreen(this._rows()), listKind: isReplyKind(kind) ? 'article' : 'clean-list' };
    this._emit({ screen: null });
    return true;
  }

  // Take the reading record's bookmark and the article's identity while easy
  // reading still presents the article, then put PTT's real screen under the
  // session (easy reading's native mirror, the list sessions parked). An
  // easy-reading article stays on screen meanwhile (#209).
  //
  // A post or a new mail parks PTT's cursor on the reader's selection first
  // (#366, ListSession.beginExternalNavigation's park): PTT ends the sequence
  // on its list at its own cursor, and the list returns to the reader's row
  // and viewport only when it lands there. The bookmark keeps that place.
  _prologue() {
    const core = this._core;
    const reply = isReplyKind(this._kind);
    const ls = core.listSession;
    const list = !reply && ls?.parkPosition ? ls.parkPosition() : null;
    const own = { view: this._view, buf: this._termBuf };
    if (list) Object.assign(own, { list, listOwner: ls });
    const bm = recordFor(core).begin('compose-' + this._kind, own);
    this._bookmark = bm;
    if (reply) {
      // A run started from the previous run's report (the quote fetch right
      // after the probe) keeps that run's reading position and article: easy
      // reading may not have put the reader back on their row yet.
      const carry = this._carry;
      this._readLineIndex = carry
        ? carry.lineIndex
        : bm.article && bm.article.lineIndex != null ? bm.article.lineIndex : null;
      this._anchor = carry ? carry.anchor : articleAnchor(this._articleHeadRows());
    }
    core.articleHold?.run(HOLD_SOURCE);
    const er = core.easyReading;
    if (er && er._enterFunctionMode) er._enterFunctionMode();
    ls?.beginExternalNavigation?.(reply ? undefined : { park: true });
    core.boardListSession?.beginExternalNavigation?.();
  }

  _articleHeadRows() {
    return articleHeadRows(this._termBuf);
  }

  _rows() {
    const buf = this._termBuf;
    const rows = [];
    for (let i = 0; i < buf.rows; ++i) rows.push(buf.getRowText(i, 0, buf.cols));
    return rows;
  }

  _emit(patch) {
    if (!this.onChange) return;
    this.onChange(patch === null ? null : { phase: this._phase, ...patch });
  }

  // ---------------------------------------------------------------------------
  // Steps
  // ---------------------------------------------------------------------------

  _afterProbe(screen) {
    switch (this._kind) {
      case 'post':
        if (screen.kind === 'category') return this._leave({ blocked: false, categories: screen.labels });
        // A board PTT asks no category for: the title comes first.
        if (screen.kind === 'title') return this._leave({ blocked: false, categories: [] });
        break;
      case 'reply':
        if (screen.kind === 'replyDestination' && screen.board)
          return this._leave({ blocked: false, mail: !!screen.both });
        // PTT takes no reply to the board here but offers the author's
        // mailbox (#324): a board with replies closed (BRD_NOREPLY), or a
        // reader who may not post on it (do_generalboardreply). The reply can
        // only be mailed to the author.
        if (screen.kind === 'noReply') return this._leave({ blocked: false, mail: true, mailOnly: 'noReply' });
        if (screen.kind === 'replyDestination' && screen.mail)
          return this._leave({ blocked: false, mail: true, mailOnly: 'boardBlocked' });
        break;
      case 'mail':
        // m_send asks for the recipient once the reader may send mail.
        if (screen.kind === 'recipient') return this._leave({ blocked: false });
        break;
      case 'mailReply':
        // mail_reply's title question; a group mail asks whom to answer first.
        if (screen.kind === 'keepTitle' || screen.kind === 'groupReply') return this._leave({ blocked: false });
        break;
    }
    this._leave({ blocked: true, ...this._refusal(screen) });
  }

  // Why PTT does not go on from this screen.
  _refusal(screen) {
    if (screen.kind === 'other' && this._frame.listKind === 'clean-list')
      return { source: 'client', reason: COMPOSE_FAIL.notAllowed, message: '' };
    const plan = this._plan || composePlan({ kind: this._kind });
    const answer = nextComposeKeys(plan, screen, initialProgress());
    return answer.fail || { source: 'client', reason: 'unknownScreen', message: '' };
  }

  _answer(frame, rowTexts) {
    const screen = frame.screen;
    // The entry key took PTT straight back to the list: a silent refusal.
    if (!this._progress.started && screen.kind === 'other')
      return this._leave({ kind: 'fail', ...this._refusal(screen) });
    const r = nextComposeKeys(this._plan, screen, this._progress, rowTexts);
    if (r.done) return this._finish({ kind: 'done' });
    if (r.fail) return this._leave({ kind: 'fail', ...r.fail });
    const typing = !this._progress.typed && r.progress.typed;
    this._progress = { ...r.progress, started: true };
    this._emit({ screen: screen.kind });
    this._step(r.keys, (next, rows) => this._answer(next, rows), typing);
  }

  // A quote fetch up to the editor: the destination (board), PTT's title, the
  // quote prompt answered with the fetch's mode, then the editor's reading.
  _quoteAnswer(frame, curY) {
    if (this._cancelRequested) return this._leave(CANCELLED);
    const screen = frame.screen;
    const q = this._quote;
    if (screen.kind === 'editor' && q.answered) {
      q.reader = new QuoteReader();
      return this._readQuote(screen, curY);
    }
    const keys = quoteKeys(q.mode, screen, q.answered);
    if (keys === null) return this._leave({ kind: 'fail', ...this._refusal(screen) });
    if (screen.kind === 'quote') q.answered = true;
    this._emit({ screen: screen.kind });
    this._step(keys, (next, rows, y) => this._quoteAnswer(next, y));
  }

  // Read the editor PTT shows now; page or move its margin until every line
  // is read, then leave without saving.
  _readQuote(screen, curY) {
    const q = this._quote;
    const r = q.reader.next(editorView(this._termBuf, screen, curY));
    if (r.fail) return this._leave({ kind: 'fail', source: 'client', reason: r.fail, message: '' });
    if (r.text !== undefined) return this._leave({ kind: 'done', mode: q.mode, text: r.text });
    // The editor counts once its status line shows the cursor where the
    // keys put it (the status line is drawn last); any other screen answers
    // the keys too, and stops the fetch.
    const arrive = (frame, facts) =>
      frame.screen.kind === 'editor' ? r.until(frame.screen, facts.curY) : !sameFrame(this._frame, frame);
    this._enqueue(
      'compose',
      u2b(r.keys),
      STEP_HARD_TIMEOUT_MS,
      (frame, rows, y) => {
        if (this._cancelRequested) return this._leave(CANCELLED);
        if (frame.screen.kind !== 'editor')
          return this._leave({ kind: 'fail', source: 'client', reason: FLOW_FAIL.unknownScreen, message: '' });
        this._readQuote(frame.screen, y);
      },
      (why) => this._stepFailed(why),
      arrive
    );
  }

  // The frame that answers keys sent on the current one: a frame that differs
  // from it. While the text is typed, the editor counts only once its cursor
  // reached the last line (PTT may settle part way through a long text).
  _arrived(frame) {
    if (sameFrame(this._frame, frame)) return false;
    const p = this._progress;
    const s = frame.screen;
    if (this._plan && s.kind === 'editor' && p.typed && !p.saved)
      return s.line >= this._plan.editor.lines.length;
    return true;
  }

  // arrive(frame, facts): when given, decides instead of _arrived.
  _enqueue(kind, keys, hard, onFrame, onFail, arrive) {
    this._queue.enqueue({
      kind,
      keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_TIMEOUT_MS,
      hardTimeoutMs: hard,
      expect: (snapshot, facts) => {
        const frame = frameOf(facts);
        if (!(arrive ? arrive(frame, facts) : this._arrived(frame))) return false;
        return { frame, rowTexts: facts.rowTexts, curY: facts.curY };
      },
      // Called at once after expect: the terminal still shows that frame.
      onDone: (result) => {
        if (!this.active) return;
        this._frame = result.frame;
        onFrame(result.frame, result.rowTexts, result.curY);
      },
      onFail: () => {
        if (this.active) onFail('fail');
      },
      onFlushed: () => {
        if (this.active && !this._cancelling) onFail('flush');
      }
    });
  }

  _step(keys, onFrame, typing) {
    const sent = u2b(keys);
    const hard = typing
      ? STEP_HARD_TIMEOUT_MS + Math.ceil(sent.length / 1024) * TYPE_HARD_MS_PER_KB
      : STEP_HARD_TIMEOUT_MS;
    this._enqueue('compose', sent, hard, onFrame, (why) => this._stepFailed(why));
  }

  _stepFailed(why) {
    if (why === 'flush') return this._finish(this._failure(COMPOSE_FAIL.screenChanged));
    this._leave(this._failure(COMPOSE_FAIL.noResponse));
  }

  _failure(reason) {
    const o = { source: 'client', reason, message: '' };
    return this._phase === 'probe' ? { blocked: true, ...o } : { kind: 'fail', ...o };
  }

  // Leave PTT's flow from the screen it shows now, one screen at a time, then
  // go back to the article (a reply) and finish with `outcome`. A screen the
  // session does not know is left as it is: the reader takes it from there.
  _leave(outcome) {
    if (this._phase !== 'probe') this._phase = 'leaving';
    // What PTT shows now: after a cancel, the answer to the flushed step may
    // have arrived since.
    this._frame = { ...this._frame, screen: classifyComposeScreen(this._rows()) };
    const keys = abortKeys(this._frame.screen);
    if (keys === null) return this._afterLeaving(outcome);
    if (this._abortSteps >= MAX_ABORT_STEPS) return this._finish(outcome);
    this._abortSteps++;
    this._emit({ screen: this._frame.screen.kind });
    this._enqueue('compose-leave', keys, STEP_HARD_TIMEOUT_MS, () => this._leave(outcome), () =>
      this._finish(outcome)
    );
  }

  // PTT's flow is left. A reply's flow always ends on the article list (a
  // mail reply's on the mailbox list): open the article or mail again, unless
  // the reply is out (a fetched quote is not).
  _afterLeaving(outcome) {
    const out = outcome.kind === 'done' && this._run !== 'quote';
    if (!isReplyKind(this._kind) || out || this._frame.listKind !== 'clean-list')
      return this._finish(outcome);
    this._enqueue(
      'compose-reopen',
      '\r',
      STEP_HARD_TIMEOUT_MS,
      (frame, rows) => {
        if (frame.listKind !== 'article') return this._finish(outcome);
        const anchor = articleAnchor(rows.slice(0, HEAD_ROWS));
        if (this._anchor && !sameFrame(anchor, this._anchor))
          return this._finish(this._failure(COMPOSE_FAIL.articleMoved));
        recordFor(this._core).end(this._bookmark, 'cancel', {
          only: 'article',
          article: { lineIndex: this._readLineIndex }
        });
        this._finish(outcome);
      },
      () => this._finish(outcome)
    );
  }

  _finish(outcome) {
    if (!this.active) return;
    const done = this._done;
    const core = this._core;
    const kind = this._kind;
    const bookmark = this._bookmark;
    // The last frame a step verified is PTT's article list or mailbox (a post
    // or mail, a sent reply): list easy reading presents it at once (landed).
    // Waiting for the idle probe would leave PTT's own list on the grid in
    // between.
    const onList = !!(this._frame && this._frame.listKind === 'clean-list');
    const reply = isReplyKind(kind);
    const carry = reply ? { lineIndex: this._readLineIndex, anchor: this._anchor } : null;
    this.active = false;
    this._emit(null);
    this._reset();
    recordFor(core).releaseExternal(onList ? { landed: true } : undefined);
    if (!reply) core.view?.navigationEnded?.();
    // A post or a new mail: the list goes back to where it was, also when it
    // is out (#366: PTT lands where the prologue parked its cursor).
    if (!reply)
      recordFor(core).end(bookmark, outcome.kind === 'done' || outcome.kind === 'fail' ? outcome.kind : 'cancel', {
        only: 'list'
      });
    // PTT's own refusal, a cancel, a probe and a post that is out leave PTT on
    // a page easy reading presents. Any other failure is held (#209).
    const held = outcome.source === 'client' && outcome.reason !== COMPOSE_FAIL.cancelled &&
      (outcome.kind === 'fail' || outcome.blocked);
    if (held) core.articleHold?.fail(HOLD_SOURCE, { reason: outcome.reason, message: 'composePage_held' });
    else core.articleHold?.done(HOLD_SOURCE);
    // The report first: it may start the next run at once (the quote fetch
    // right after the probe), which easy reading's idle pass must not race
    // with a key of its own. That run's own end resumes easy reading.
    this._carry = carry;
    try {
      if (done) done(outcome);
    } finally {
      this._carry = null;
    }
    const er = core.easyReading;
    if (!this.active && er && er.onWireIdle) er.onWireIdle({ force: true });
  }
}

export default ComposeSession;
