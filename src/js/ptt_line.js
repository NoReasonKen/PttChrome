// The line to PTT: one per connection, wired in pttchrome.jsx beside the
// command queue. It answers the two questions every wait on PTT asks, so that
// no caller keeps a limit or a count of its own:
//   - has PTT gone silent? (whenSilent, the only clock)
//   - can this screen be the answer to what was sent? (mark and answers)
//
// Silence. A slow PTT is not a failure: a wait ends without its answer only
// when PTT has sent nothing at all for SILENCE_MS, counted from the later of
// the wait's start and PTT's last byte. How long PTT takes in all, over any
// number of answers, decides nothing. Only time in which the page runs counts:
// the clock ticks at least every TICK_MS, a late tick counts as one tick and
// ends no wait, so a phone waking from sleep reads what PTT sent meanwhile
// before any limit can be up. Telnet's own replies (TIMING-MARK) never come
// through noteReceived: they prove the connection, not PTT's answer.
//
// Screen clears. PTT answers every \f with exactly one screen clear, in the
// order it reads the keys, and no ordinary answer carries a clear
// (docs/pttbbs-screen-protocol.md §6). So the clear says whose answer a screen
// is: a screen drawn after the n-th clear holds the answer to everything sent
// before the n-th \f.
//   1. noteSent sees every byte sent to PTT, whoever sent it. Each \f is owed
//      one more clear than PTT has sent or owes already.
//   2. mark(keys), taken right before the keys go out, notes how many clears
//      PTT must have sent by the time it has answered them: those owed before,
//      plus one per \f of the keys' own. A settle with fewer clears shows an
//      older screen. It proves the line is alive and nothing else.
//   3. Keys without a \f have one more doubt (mayBeOwedRedraw): the settle that
//      brings the last owed clear may show the old redraw alone. It decides
//      nothing when the screen reads as it did at the mark, when an earlier
//      command went unanswered (its late answer may be what is shown), or when
//      it would be read as "nothing moved" (result.edge).
//   4. PTT can throw a \f away (it empties its input at a few prompts, such as
//      the board list's help), and the count then stays one short. An owed
//      redraw only repeats the screen that was there at the mark. So a screen
//      that reads otherwise (reshaped) can be the answer, whatever the count
//      says; every \f before it has been read or lost.
//   5. A wait that gives up does not cancel what is owed: the redraw of a slow
//      PTT is still coming. A clear is lost, and not awaited any more, once PTT
//      has sent something since the last \f and then nothing for SILENCE_MS. A
//      PTT that has said nothing since still owes it. A new connection owes
//      nothing.
//   6. PTT clears the screen unasked at login, after a terminal resize and on a
//      user's profile page. While no \f is owed this changes nothing: the count
//      goes on from the clears PTT has sent.
// Without opts.serverClears nothing is counted: every screen may be the answer.
//
// Zero dependencies: clock, timers and terminal are injected.

// PTT has gone silent: whoever waits gives up.
export const SILENCE_MS = 4500;
// A waiting reader may be told that PTT is slow.
export const HINT_MS = 1500;
export const TICK_MS = 500;
// A timer later than this found the page suspended or busy.
const LATE_MS = 100;

export function PttLine(opts = {}) {
  // Wrapped, not stored bare: a detached setTimeout called as a method throws
  // "Illegal invocation" in Chrome.
  this._setTimeout = opts.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  this._clearTimeout = opts.clearTimeout || (t => clearTimeout(t));
  // The screen clears received so far (TermBuf.serverClears, also in each
  // settle snapshot) and the screen now, as a comparable value.
  this._serverClears = opts.serverClears || null;
  this._screen = opts.screen || null;
  // onSlow(step): the wait `step` has met HINT_MS of silence, told once per
  // wait; onSlow(null): PTT spoke, or that wait is over.
  this._onSlow = opts.onSlow || null;
  // onGiveUp(step, silentMs): a wait ended by silence.
  this._onGiveUp = opts.onGiveUp || null;

  this._waits = new Set();
  this._timer = null;
  this._dueAt = 0;
  this._delay = 0;
  this._late = false;
  this._slow = null;

  // The clear count once PTT has answered every \f sent so far.
  this._clearsDue = 0;
  // PTT sent something since the last \f.
  this._spoke = false;
  this._debtWait = null;
  // The last command was given up while a redraw was owed: what the redraw
  // will show is not known.
  this._answerLost = false;
}

PttLine.prototype = {
  // Every byte sent to PTT, by anyone (App: conn.onDataSent).
  noteSent: function(bytes) {
    if (!this._serverClears) return;
    const redraws = redrawsAskedBy(bytes);
    if (!redraws) return;
    this._clearsDue = this._clearsOwed() + redraws;
    this._spoke = false;
    this._watchDebt();
  },

  // PTT sent something (App.onData): the silence of every wait starts anew.
  noteReceived: function() {
    const now = Date.now();
    this._spoke = true;
    for (const wait of this._waits) {
      if (!wait.silence) continue;
      wait.quiet = 0;
      wait.from = now;
    }
    this._endSlow();
    if (this._serverClears && this._clearsDue > this._serverClears()) this._watchDebt();
  },

  // Calls fn(silentMs) once PTT has sent nothing for `ms`, counted from now or
  // from its last byte, whichever is later. Returns the cancel function. A
  // wait of the full SILENCE_MS is a give-up, recorded with `step` (what was
  // waited for) unless fn returns false, and tells onSlow on its way.
  whenSilent: function(fn, { ms = SILENCE_MS, step = null } = {}) {
    return this._wait({ fn, ms, step, silence: true, givesUp: ms === SILENCE_MS });
  },

  // Calls fn once the page has run for `ms`, whatever PTT sends meanwhile.
  // Returns the cancel function.
  whenElapsed: function(fn, ms) {
    return this._wait({ fn, ms, step: null, silence: false, givesUp: false });
  },

  // A token for `keys`, taken right before they go out (keys a \f belongs to
  // included): what PTT has to have sent by the time it answered them.
  mark: function(keys) {
    const mark = { needClears: null, leastClears: 0, screen: null, doubtsRedraw: false, ownRedraw: false };
    const own = redrawsAskedBy(keys);
    mark.ownRedraw = own > 0;
    if (!this._serverClears) return mark;
    const seen = this._serverClears();
    const owed = this._clearsOwed();
    mark.needClears = owed + own;
    // At least its own redraw has to have come.
    mark.leastClears = seen + own;
    if (owed <= seen) this._answerLost = false;
    else {
      // null = not known what an owed redraw will show.
      mark.screen = this._answerLost || !this._screen ? null : this._screen();
      mark.doubtsRedraw = !own;
    }
    return mark;
  },

  // Whether the settled screen can show PTT's answer to the marked keys.
  answers: function(mark, snapshot) {
    return !this.beforeOwedClears(mark, snapshot) || this.reshaped(mark, snapshot);
  },

  // Clears are still missing: the screen may be older than the marked keys.
  beforeOwedClears: function(mark, snapshot) {
    const clears = snapshot && snapshot.serverClears;
    return mark.needClears != null && typeof clears === 'number' && clears < mark.needClears;
  },

  // Another screen than the one an owed redraw repeats.
  reshaped: function(mark, snapshot) {
    return mark.screen !== null && snapshot.serverClears >= mark.leastClears && mark.screen !== this._screen();
  },

  // Asked once, of the settle that brings the last owed clear: does it show
  // the old redraw alone? `result` is what the caller reads in the screen.
  mayBeOwedRedraw: function(mark, result) {
    if (!mark.doubtsRedraw) return false;
    mark.doubtsRedraw = false;
    return mark.screen === null || mark.screen === this._screen() || !!(result && result.edge);
  },

  // The marked keys were answered with clears still missing: they are lost.
  // With a \f of their own the count cannot tell which one is, and the debt
  // stays (it holds up no keys that change the screen).
  forgetLostRedraws: function(mark, snapshot) {
    if (mark.doubtsRedraw) this._clearsDue -= mark.needClears - snapshot.serverClears;
  },

  // The outcome of the command sent last (see _answerLost).
  noteOutcome: function(answered) {
    this._answerLost = !answered;
  },

  // A new connection: nothing asked on the last one is owed.
  reset: function() {
    this._clearsDue = 0;
    this._answerLost = false;
    if (this._debtWait) this._debtWait();
    this._debtWait = null;
    this.noteReceived();
  },

  // The clear count PTT reaches by answering every \f sent so far.
  _clearsOwed: function() {
    return Math.max(this._clearsDue, this._serverClears());
  },

  // Rule 5: when a clear still owed is lost.
  _watchDebt: function() {
    if (this._debtWait) return;
    this._debtWait = this._wait({
      ms: SILENCE_MS, step: null, silence: true, givesUp: false,
      fn: () => {
        this._debtWait = null;
        if (this._spoke) this._clearsDue = this._serverClears();
      }
    });
  },

  _wait: function(wait) {
    this._advance();
    wait.quiet = 0;
    wait.from = Date.now();
    wait.hinted = !wait.givesUp;
    this._waits.add(wait);
    this._schedule();
    return () => this._drop(wait);
  },

  _drop: function(wait) {
    this._waits.delete(wait);
    if (this._slow === wait) this._endSlow();
    if (!this._waits.size) this._stop();
  },

  _endSlow: function() {
    if (!this._slow) return;
    this._slow = null;
    this._onSlow(null);
  },

  // Counts the time since the last look, at most the tick asked for.
  _advance: function() {
    const now = Date.now();
    for (const wait of this._waits) {
      wait.quiet += Math.max(0, Math.min(now - wait.from, this._delay));
      wait.from = now;
    }
  },

  _schedule: function() {
    this._clearTimeout(this._timer);
    let delay = TICK_MS;
    for (const wait of this._waits) {
      const until = wait.hinted ? wait.ms : Math.min(wait.ms, HINT_MS);
      // A limit already up waits for the next tick (_tick found this one late).
      if (until > wait.quiet) delay = Math.min(delay, until - wait.quiet);
    }
    this._delay = delay;
    this._dueAt = Date.now() + delay;
    this._timer = this._setTimeout(() => this._tick(), delay);
  },

  _stop: function() {
    this._clearTimeout(this._timer);
    this._timer = null;
    this._late = false;
  },

  _tick: function() {
    this._timer = null;
    // Received data may wait behind a late tick: it is read first. A page that
    // stays late (throttled in the background) is judged at its second tick.
    const late = !this._late && Date.now() - this._dueAt > LATE_MS;
    this._late = late;
    this._advance();
    if (!late) this._judge();
    if (this._waits.size) this._schedule();
  },

  _judge: function() {
    for (const wait of [...this._waits]) {
      if (!this._waits.has(wait)) continue;
      if (wait.quiet >= wait.ms) {
        this._drop(wait);
        const waitsOn = wait.fn(wait.quiet) === false;
        if (wait.givesUp && !waitsOn && this._onGiveUp) this._onGiveUp(wait.step, wait.quiet);
      } else if (!wait.hinted && wait.quiet >= HINT_MS) {
        wait.hinted = true;
        if (!this._onSlow || this._slow) continue;
        this._slow = wait;
        this._onSlow(wait.step);
      }
    }
  }
};

function redrawsAskedBy(bytes) {
  return String(bytes).split('\f').length - 1;
}
