// Drives PTT through a reply or a post written on the writing page (#208).
//
// The text is written locally first (ComposePage); only then does this
// session go through PTT's screens, one key sequence at a time on the shared
// CommandQueue: send → wait for a settled frame that is a new screen →
// classify it (compose_screen.js) → ask compose_flow.js what to send there.
// Completion is read from the screen, never from timing.
//
// Two entry points:
//   probe   before the page opens for a post: Ctrl-P, read PTT's first answer
//           (the board's categories, or its refusal in PTT's own words), then
//           leave the flow. Posting starts on the article list and leaving
//           lands there again, so nothing has to be reopened. A reply is not
//           probed: its first screen is drawn over the article, and leaving
//           it lands on the list (bbs.c#do_reply returns to the list), which
//           would lose the reading position before anything is written.
//   start   send what was written: the flow from the first key to PTT's list.
//
// Deliberately conservative, as in long_push_session.js:
//   - no Ctrl-L and no queue probe: a stray key in PTT's editor is text in a
//     public post. A timeout is a failure.
//   - an unknown screen stops the flow; the session then leaves PTT's flow
//     screen by screen with compose_flow.abortKeys, and stops there when it
//     no longer knows the screen. The text stays in the local draft
//     (compose_draft.js), which only a done post clears.
//
// The session reports reasons, not sentences (compose_flow.FLOW_FAIL and
// COMPOSE_FAIL below); PTT's own words are passed through as they are.

import { u2b } from './string_util';
import { classifyComposeScreen } from './compose_screen';
import { composePlan, initialProgress, nextComposeKeys, abortKeys } from './compose_flow';
import { recordFor } from './reading_record';

const STEP_TIMEOUT_MS = 5000;
const STEP_HARD_TIMEOUT_MS = 12000;
// PTT echoes a long text while it reads it; each settle re-arms the soft
// timeout, and the hard cap grows with the text.
const TYPE_HARD_MS_PER_KB = 2000;
// Leaving the editor takes the most screens: editor → confirm → pause → list.
const MAX_ABORT_STEPS = 6;

const HOLD_SOURCE = 'compose';

// Failures the session names itself (source 'client').
export const COMPOSE_FAIL = {
  busy: 'busy',
  cancelled: 'cancelled',
  noResponse: 'noResponse',
  screenChanged: 'screenChanged'
};

const ENTRY_KEYS = { reply: 'y', post: '\x10' };

const sameScreen = (a, b) => JSON.stringify(a) === JSON.stringify(b);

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
    this._plan = null;
    this._progress = initialProgress();
    this._screen = null;
    this._abortSteps = 0;
    this._cancelling = false;
    this._done = null;
  }

  get busy() {
    return this.active;
  }

  get phase() {
    return this._phase;
  }

  // What PTT shows now, as compose_screen reads it.
  _currentScreen() {
    const buf = this._termBuf;
    if (!buf || !buf.getRowText) return { kind: 'other' };
    const rows = [];
    for (let i = 0; i < buf.rows; ++i) rows.push(buf.getRowText(i, 0, buf.cols));
    return classifyComposeScreen(rows);
  }

  _emit(patch) {
    if (!this.onChange) return;
    this.onChange(patch === null ? null : { phase: this._phase, ...patch });
  }

  // Put PTT's real screen under the session (easy reading's native mirror,
  // the list sessions parked); an easy-reading article stays on screen (#209).
  _prologue() {
    const core = this._core;
    core.articleHold?.run(HOLD_SOURCE);
    const er = core.easyReading;
    if (er && er._enterFunctionMode) er._enterFunctionMode();
    core.listSession?.beginExternalNavigation?.();
    core.boardListSession?.beginExternalNavigation?.();
  }

  // ---------------------------------------------------------------------------
  // Entry points
  // ---------------------------------------------------------------------------

  // Ask PTT whether this board takes a post, before the page opens.
  // onAnswer({ blocked: false, categories }) or
  // onAnswer({ blocked: true, source, reason, message }).
  probe(onAnswer) {
    if (this.active) return false;
    this._reset();
    this._phase = 'probe';
    this.active = true;
    this._done = (outcome) => {
      if (onAnswer) onAnswer(outcome);
    };
    this._prologue();
    this._emit({ screen: null });
    this._step(ENTRY_KEYS.post, { kind: 'other' }, (screen) => this._afterProbe(screen));
    return true;
  }

  _afterProbe(screen) {
    if (screen.kind === 'category')
      return this._leave({ blocked: false, categories: screen.labels });
    // A board PTT asks no category for: the title comes first.
    if (screen.kind === 'title') return this._leave({ blocked: false, categories: [] });
    const answer = nextComposeKeys(composePlan({ kind: 'post' }), screen, initialProgress());
    const fail = answer.fail || { reason: 'unknownScreen', source: 'client', message: '' };
    this._leave({ blocked: true, ...fail });
  }

  // Send what was written. payload: ComposePage's onSend; request: the page's
  // request (categories for a post). onResult({ kind: 'done' }) or
  // onResult({ kind: 'fail' | 'cancel', source, reason, message }).
  start(payload, request, onResult) {
    if (this.active) return false;
    this._reset();
    this._phase = 'sending';
    this._plan = composePlan(payload, request && request.categories);
    this.active = true;
    this._done = (outcome) => {
      if (onResult) onResult(outcome);
    };
    this._prologue();
    this._emit({ screen: null });
    this._step(ENTRY_KEYS[this._plan.kind], { kind: 'other' }, (screen, rows) =>
      this._answer(screen, rows)
    );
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
    this._abortSteps = 0;
    this._leave({ kind: 'cancel', source: 'client', reason: COMPOSE_FAIL.cancelled, message: '' });
  }

  // ---------------------------------------------------------------------------
  // Steps
  // ---------------------------------------------------------------------------

  _answer(screen, rowTexts) {
    const r = nextComposeKeys(this._plan, screen, this._progress, rowTexts);
    if (r.done) return this._finish({ kind: 'done' });
    if (r.fail) return this._leave({ kind: 'fail', ...r.fail });
    const typing = !this._progress.typed && r.progress.typed;
    this._progress = r.progress;
    this._emit({ screen: screen.kind });
    this._step(r.keys, screen, (next, rows) => this._answer(next, rows), typing);
  }

  // The frame that answers keys sent on `from`: a screen that differs from it.
  // While the text is typed, the editor counts only once its cursor reached
  // the last line (PTT may settle part way through a long text).
  _arrived(from, screen) {
    if (sameScreen(from, screen)) return false;
    const p = this._progress;
    if (this._plan && screen.kind === 'editor' && p.typed && !p.saved)
      return screen.line >= this._plan.editor.lines.length;
    return true;
  }

  _step(keys, from, onScreen, typing) {
    const sent = u2b(keys);
    const hard = typing
      ? STEP_HARD_TIMEOUT_MS + Math.ceil(sent.length / 1024) * TYPE_HARD_MS_PER_KB
      : STEP_HARD_TIMEOUT_MS;
    this._queue.enqueue({
      kind: 'compose',
      keys: sent,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_TIMEOUT_MS,
      hardTimeoutMs: hard,
      expect: (snapshot, facts) => {
        const screen = classifyComposeScreen(facts.rowTexts);
        if (!this._arrived(from, screen)) return false;
        return { screen, rowTexts: facts.rowTexts };
      },
      onDone: (result) => {
        if (!this.active) return;
        this._screen = result.screen;
        onScreen(result.screen, result.rowTexts);
      },
      onFail: () => {
        if (!this.active) return;
        this._leave(this._failure(COMPOSE_FAIL.noResponse));
      },
      onFlushed: () => {
        if (this._cancelling || !this.active) return;
        this._finish(this._failure(COMPOSE_FAIL.screenChanged));
      }
    });
  }

  _failure(reason) {
    const o = { source: 'client', reason, message: '' };
    return this._phase === 'probe' ? { blocked: true, ...o } : { kind: 'fail', ...o };
  }

  // Leave PTT's flow from the screen it shows now, one screen at a time, then
  // finish with `outcome`. A screen the session does not know is left as it
  // is: the reader takes it from there.
  _leave(outcome) {
    if (this._phase !== 'probe') this._phase = 'leaving';
    const from = this._currentScreen();
    const keys = abortKeys(from);
    if (keys === null || this._abortSteps >= MAX_ABORT_STEPS) return this._finish(outcome);
    this._abortSteps++;
    this._emit({ screen: from.kind });
    this._queue.enqueue({
      kind: 'compose-leave',
      keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_TIMEOUT_MS,
      hardTimeoutMs: STEP_HARD_TIMEOUT_MS,
      expect: (snapshot, facts) => {
        const screen = classifyComposeScreen(facts.rowTexts);
        return sameScreen(from, screen) ? false : { screen };
      },
      onDone: () => this._leave(outcome),
      onFail: () => this._finish(outcome),
      onFlushed: () => this._finish(outcome)
    });
  }

  _finish(outcome) {
    if (!this.active) return;
    const done = this._done;
    const core = this._core;
    this.active = false;
    this._emit(null);
    this._reset();
    recordFor(core).releaseExternal();
    // PTT's own refusal, a cancel and a done post leave PTT on a list: easy
    // reading presents it again. Any other failure is held (#209).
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
