// Drives PTT through a reply or a post written on the writing page (#208).
//
// The text is written locally first (ComposePage); only then does this
// session go through PTT's screens, one key sequence at a time on the shared
// CommandQueue: send → wait for a settled frame that is a new screen →
// classify it (compose_screen.js) → ask compose_flow.js what to send there.
// Completion is read from the screen, never from timing.
//
// Two entry points, as for a long comment (probe, write, send):
//   probe   before the writing page opens: send the entry key (y in an
//           article, Ctrl-P on the list), read PTT's first answer (the reply
//           destinations, the board's categories, or a refusal in PTT's own
//           words), then leave PTT's flow again.
//   start   send what was written, from the entry key to PTT's list.
//
// Where PTT leaves the reader: bbs.c#do_reply always returns to the article
// list (FULLUPDATE), also when the reply is refused or left. A reply that is
// out stays there (the list's end holds it); after a probe, a cancel or a
// failure PTT's flow left, the session opens the article again, checks it is
// the same one (long_push_anchor.articleAnchor) and the reading record puts
// the reader back on their row ('compose-reply'). A post starts and ends on
// the list ('compose-post').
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
import { composePlan, initialProgress, nextComposeKeys, abortKeys } from './compose_flow';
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

const ENTRY_KEYS = { reply: 'y', post: '\x10' };
const ARTICLE_PAGE = 3;

// A frame as the session compares it: compose_screen's reading plus the list
// session's (an article and a list are both 'other' to compose_screen).
const frameOf = (facts) => ({
  screen: classifyComposeScreen(facts.rowTexts),
  listKind: facts.kind || null
});
const sameFrame = (a, b) => JSON.stringify(a) === JSON.stringify(b);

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
    this._reset();
  }

  _reset() {
    this._phase = 'idle';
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
  }

  get busy() {
    return this.active;
  }

  get phase() {
    return this._phase;
  }

  // ---------------------------------------------------------------------------
  // Entry points
  // ---------------------------------------------------------------------------

  // Ask PTT before the writing page opens. kind: 'reply' (from an article) or
  // 'post' (from the article list). onAnswer({ blocked: false, categories }
  // for a post, { blocked: false, mail } for a reply) or
  // onAnswer({ blocked: true, source, reason, message }).
  probe(kind, onAnswer) {
    if (!this._begin(kind, 'probe', onAnswer)) return false;
    this._step(ENTRY_KEYS[kind], (frame) => this._afterProbe(frame.screen));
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
    // A reply starts in the article PTT shows; a post on the list.
    if (kind === 'reply' && this._termBuf.pageState !== ARTICLE_PAGE) return false;
    this._reset();
    this._kind = kind;
    this._phase = phase;
    this._done = report;
    this.active = true;
    this._prologue();
    this._frame = { screen: classifyComposeScreen(this._rows()), listKind: kind === 'reply' ? 'article' : 'clean-list' };
    this._emit({ screen: null });
    return true;
  }

  // Take the reading record's bookmark and the article's identity while easy
  // reading still presents the article, then put PTT's real screen under the
  // session (easy reading's native mirror, the list sessions parked). An
  // easy-reading article stays on screen meanwhile (#209).
  _prologue() {
    const core = this._core;
    const bm = recordFor(core).begin('compose-' + this._kind, { view: this._view, buf: this._termBuf });
    this._bookmark = bm;
    if (this._kind === 'reply') {
      this._readLineIndex = bm.article && bm.article.lineIndex != null ? bm.article.lineIndex : null;
      this._anchor = articleAnchor(this._articleHeadRows());
    }
    core.articleHold?.run(HOLD_SOURCE);
    const er = core.easyReading;
    if (er && er._enterFunctionMode) er._enterFunctionMode();
    core.listSession?.beginExternalNavigation?.();
    core.boardListSession?.beginExternalNavigation?.();
  }

  // The article's first rows: easy reading's accumulated page when it has
  // one, else the screen.
  _articleHeadRows() {
    const buf = this._termBuf;
    const acc = buf.pageLines;
    const useAcc = !!(acc && acc.length);
    const n = Math.min(HEAD_ROWS, useAcc ? acc.length : buf.rows);
    const out = [];
    for (let r = 0; r < n; ++r) out.push(useAcc ? buf.getRowText(r, 0, buf.cols, acc) : buf.getRowText(r, 0, buf.cols));
    return out;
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
    if (this._kind === 'post') {
      if (screen.kind === 'category') return this._leave({ blocked: false, categories: screen.labels });
      // A board PTT asks no category for: the title comes first.
      if (screen.kind === 'title') return this._leave({ blocked: false, categories: [] });
    } else if (screen.kind === 'replyDestination' && screen.board) {
      return this._leave({ blocked: false, mail: !!screen.both });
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

  _enqueue(kind, keys, hard, onFrame, onFail) {
    this._queue.enqueue({
      kind,
      keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_TIMEOUT_MS,
      hardTimeoutMs: hard,
      expect: (snapshot, facts) => {
        const frame = frameOf(facts);
        if (!this._arrived(frame)) return false;
        return { frame, rowTexts: facts.rowTexts };
      },
      onDone: (result) => {
        if (!this.active) return;
        this._frame = result.frame;
        onFrame(result.frame, result.rowTexts);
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
    this._enqueue('compose', sent, hard, onFrame, (why) =>
      why === 'flush'
        ? this._finish(this._failure(COMPOSE_FAIL.screenChanged))
        : this._leave(this._failure(COMPOSE_FAIL.noResponse))
    );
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

  // PTT's flow is left. A reply's flow always ends on the article list: open
  // the article again, unless the reply is out.
  _afterLeaving(outcome) {
    if (this._kind !== 'reply' || outcome.kind === 'done' || this._frame.listKind !== 'clean-list')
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
    // The last frame a step verified is PTT's article list (a post, a sent
    // reply): list easy reading presents it at once (landed). Waiting for the
    // idle probe would leave PTT's own list on the grid in between.
    const onList = !!(this._frame && this._frame.listKind === 'clean-list');
    this.active = false;
    this._emit(null);
    this._reset();
    recordFor(core).releaseExternal(onList ? { landed: true } : undefined);
    // A post: the list goes back to where it was unless the post is out.
    if (kind === 'post' && outcome.kind !== 'done')
      recordFor(core).end(bookmark, outcome.kind === 'fail' ? 'fail' : 'cancel', { only: 'list' });
    // PTT's own refusal, a cancel, a probe and a post that is out leave PTT on
    // a page easy reading presents. Any other failure is held (#209).
    const held = outcome.source === 'client' && outcome.reason !== COMPOSE_FAIL.cancelled &&
      (outcome.kind === 'fail' || outcome.blocked);
    if (held) core.articleHold?.fail(HOLD_SOURCE, { reason: outcome.reason, message: 'composePage_held' });
    else core.articleHold?.done(HOLD_SOURCE);
    const er = core.easyReading;
    if (er && er.onWireIdle) er.onWireIdle({ force: true });
    if (done) done(outcome);
  }
}

export default ComposeSession;
