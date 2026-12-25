// Serialized machine-key queue for list easy reading (v4 principle C).
//
// pttbbs skips repaints while client keys are still in its input buffer
// (typeahead — PTT 編的是 pfterm：`mbbsd/pfterm.c#refresh` 開頭
// `if (ft.typeahead && fterm_typeahead()) return;`；screen.c 同義。
// see docs/pttbbs-screen-protocol.md §1/§2), so
// two machine keys in flight guarantee the intermediate screen is swallowed and
// any per-response detection races. This queue enforces ONE in-flight command:
// send keys → wait for a settled screen that satisfies `expect` → only then
// send the next.
//
// Completion is decided by CONTENT (the expect predicate over the settle
// snapshot/facts), never by timing or packet boundaries (§3 of the protocol
// doc: frame boundaries are unreliable). Timing is only used to trigger the
// v5 PROBE, never to conclude:
//   - soft timeout: re-armed on EVERY settle while the command is in flight
//     (a settle that doesn't satisfy expect still proves the link is alive —
//     a slow multi-write response keeps extending its own deadline);
//   - hard timeout: armed once at send, absolute cap. NEVER re-armed after
//     that — the probe branch used to re-arm it, handing a wedged command a
//     SECOND full hard window (worst case 2×hard ≈ 20s of frozen list render,
//     the 「畫面停住十幾秒才切原生」 report). The probe gets its own short
//     window instead (probeTimeoutMs).
//   - received frames still awaiting notify/settle are not a silent link.
//     Opt-in embedders can defer the soft expiry while those frames drain.
//     The original hard timer is unchanged; if processing is still pending
//     when it fires, one separate 500ms timer bounds the final processing wait.
// v5 deterministic-transaction contract (protocol §6):
//   - cmd.fullRepaint: append \f (Ctrl+L) to the sent keys — igetch's global
//     hotkey forces ONE full-frame repaint after the command's response, so
//     the expect always gets a complete screen to judge (zero-response
//     ambiguity gone). Safe even if the server is mid-getdata/pmore (§6).
//   - timeout → PROBE: instead of failing, send a bare \f (zero-side-effect
//     "where am I" probe) and give expect ONE more look at the guaranteed
//     full frame. Truthy → onDone as usual (the response was just slow/lost);
//     falsy → onFail('miss', facts) — a REAL answer, the caller reclassifies
//     the known-complete screen. A second silent timeout (probe unanswered =
//     link dead) → onFail('timeout'). Opt out with cmd.probe === false.
//   - opts.isCompleteFrame(facts): only a settle carrying a COMPLETE screen may
//     conclude 'miss'. The probe fires on a SHORT quiet window (list_session
//     runs 250ms), so on a slow link the command's own real response often
//     lands AFTER the probe went out — and a partial response frame is no
//     answer to the probe's "where am I". Without this gate every such frame
//     became a definitive miss → 誤降級原生 on any link slower than the probe
//     window. A non-complete frame re-arms the probe window instead (bounded
//     by MAX_PROBE_EXTENSIONS — an unbounded extension is the wedge this whole
//     design exists to avoid). Default () => true = the pre-gate behaviour,
//     so callers that cannot tell (unit tests, future embedders) are
//     unaffected.
//
// Owed redraws. PTT answers every \f with exactly one screen clear, in the
// order it reads the keys, and no ordinary answer carries a clear (protocol
// §6). On a slow link a command often ends by its own answer while the redraw
// its probe asked for is still on the way. That redraw shows the old screen,
// and the next command must not take it for its answer (a page key would read
// "the cursor did not move" as the end of the list). So the queue counts:
//   1. noteSent sees every byte sent to PTT, whoever sent it. Each \f is owed
//      one more clear than PTT has sent or owes already.
//   2. A command notes at its send how many clears PTT must have sent by the
//      time it has answered: those owed before it, plus one if the command
//      ends in its own \f. A settle with fewer clears shows an older screen.
//      It proves the link is alive and nothing else.
//   3. A command without its own \f has one more doubt: the settle that brings
//      the last owed clear may show the old redraw alone. It decides nothing
//      when the screen reads as it did at the send, when an earlier command
//      went unanswered (its late answer may be what is shown), or when the
//      command would read it as "nothing moved" (result.edge). The command's
//      own answer, or its probe's, decides then. If the probe is out already,
//      the clear may have been the probe's own, so one more probe may follow.
//      A screen that satisfies the command and is doubted only for an earlier
//      command's late answer probes at once: answers held up on the way come
//      as one screen, the command's own among them, and nothing else follows.
//   4. PTT can throw a \f away (it empties its input at a few prompts), and the
//      count then stays one short. An owed redraw only repeats the screen that
//      was there at the send. So a screen that reads otherwise and satisfies
//      the command is its answer, whatever the count says; every \f before it
//      has been read or lost. A redraw lost thus holds up one command at most.
//   5. A command that gives up does not cancel what it is owed: on a link
//      slower than its deadlines the redraw is still coming. A clear still owed
//      REDRAW_LOST_MS after the last \f is not awaited any more, and neither is
//      anything asked on an earlier connection.
// Without opts.serverClears none of this applies.
//
// Zero dependencies: send and the timer functions are injected so unit tests
// drive it with vitest fake timers and the app binds it to conn.send.

// How many non-complete frames a probed command may absorb before its next
// unsatisfying settle is taken as the verdict regardless (see _concludes).
// 1 = worst case two probe windows on top of the soft window.
const MAX_PROBE_EXTENSIONS = 1;
const PROCESSING_RECHECK_MS = 50;
const PROCESSING_GRACE_MS = 500;
// Longer than PTT's answer takes on a link the commands' own deadlines survive.
const REDRAW_LOST_MS = 5000;

export function CommandQueue(opts) {
  this._send = opts.send;
  // Wrap the globals instead of storing them bare: calling a detached
  // setTimeout as this._setTimeout(...) makes `this` the queue → Chrome throws
  // "Illegal invocation".
  this._setTimeout =
    opts.setTimeout ||
    function(fn, ms) {
      return setTimeout(fn, ms);
    };
  this._clearTimeout =
    opts.clearTimeout ||
    function(t) {
      clearTimeout(t);
    };
  // Optional diagnostics tap (app wires it to debugRecorder?.log). Null by
  // default = zero cost; when a hang is reproduced the recording carries the
  // full per-command timeline (which kind, how long, done/miss/timeout).
  this._onEvent = opts.onEvent || null;
  // Optional "the wire is free now" notification (opt-in, null = zero cost).
  // Fired ONLY when the queue really went empty — no in-flight AND no pending —
  // which is why every call site sits AFTER _maybeSendNext(): open-jump's onDone
  // enqueues open-enter, and announcing idle in between would hand the wire to a
  // caller whose bytes the next command is about to collide with.
  // Consumer: EasyReading.onWireIdle — its auto page-down is gated on this queue
  // (easy_reading._send) and must be re-issued the moment the gate opens, not
  // 620ms later via its own watchdog.
  this._onIdle = opts.onIdle || null;
  // See the header: gates the 'miss' verdict on a complete screen. Default
  // "everything is complete" keeps the pre-gate behaviour for callers with no
  // way to tell one apart.
  this._isCompleteFrame =
    opts.isCompleteFrame ||
    function() {
      return true;
    };
  // Optional count of the server data written so far (TermBuf.serverWrites,
  // also frozen into each settle snapshot). With it, a settle that carries no
  // data received after the in-flight command went out is no answer to it:
  // the screen it shows predates the command (a flushed command's late answer,
  // or a settle held back by local repaints past the send). Likewise only data
  // received after the probe went out may end a probed command as 'miss'.
  this._serverWrites = opts.serverWrites || null;
  // Read-only processing state for server data newer than the last frame
  // evaluated by this command. Local repaints must not count as a response.
  this._hasPendingServerFrame = opts.hasPendingServerFrame || null;
  // Optional: the screen clears received so far (TermBuf.serverClears, also in
  // each settle snapshot) and the current screen as a comparable value. See
  // "Owed redraws" in the header.
  this._serverClears = opts.serverClears || null;
  this._screen = opts.screen || null;
  // The clear count once PTT has answered every \f sent so far.
  this._clearsDue = 0;
  this._redrawAskedAt = 0;
  // The last command was given up while a redraw was owed: what the redraw
  // will show is not known.
  this._answerLost = false;
  this._inFlight = null;
  this._pending = [];
  this._softTimer = null;
  this._hardTimer = null;
  this._processingTimer = null;
}

CommandQueue.prototype = {
  // cmd = {
  //   keys:          string to send verbatim,
  //   kind:          caller tag surfaced via inFlightKind (reducer context),
  //   expect(snapshot, facts): truthy when the settled screen IS the response —
  //                  the truthy value is passed to onDone (so an expect can
  //                  report HOW it completed, e.g. { edge: true }),
  //   fullRepaint:   append \f to keys — response ends in a guaranteed full
  //                  frame (protocol §6), for transactions whose bare response
  //                  is ambiguous (jump landings, zero-response edges),
  //   probe:         default true — on timeout send a bare \f and let expect
  //                  judge the full frame before failing; false = fail direct,
  //   timeoutMs:     soft timeout (default 3000) — triggers the probe, not
  //                  the failure,
  //   hardTimeoutMs: absolute cap from send (default 10000), never re-armed,
  //   probeTimeoutMs: how long the probe's full frame gets (default 2000),
  //   onDone(result), onFail(reason, facts) — reason 'miss' carries the
  //                  probed full frame's facts; 'timeout' = link silent,
  //   onSend():      opt-in notification fired IMMEDIATELY BEFORE the keys go out.
  //                  A command that sits in `_pending` behind a background
  //                  prefetch must not decide anything at enqueue time — the
  //                  buffer can still grow, and a pivot/anchor captured then is
  //                  stale by the time it is sent (list_session's jump-home sets
  //                  prunePivot 1, which would steer the PREFETCH's prune while
  //                  article 1 is not in the buffer yet). Everything derived from
  //                  "the state right now" belongs here, not in the caller,
  //   onFlushed():   opt-in notification that flush() dropped this command
  //                  while in flight — flush stays SILENT for everyone else
  //                  (callers whose own state machine self-converges from the
  //                  native mirror), but a caller holding an input-blocking
  //                  flag (AidNavigation.active) must be able to release it.
  // }
  enqueue: function(cmd) {
    this._emit('enqueue', cmd);
    this._pending.push(cmd);
    this._maybeSendNext();
  },

  // enqueue at the head of the queue, ahead of every pending command: the
  // next step of a transaction whose previous answer was just verified
  // (page_route.locate's confirmation and the caller's act), so a command
  // queued meanwhile cannot come between them. Called from that answer's
  // onDone, the queue is free and the command goes out at once.
  enqueueNext: function(cmd) {
    this._emit('enqueue', cmd);
    this._pending.unshift(cmd);
    this._maybeSendNext();
  },

  // Evaluate the in-flight command against a settled screen. Call on every
  // screenSettled BEFORE the state-machine reducer runs, so the reducer sees
  // inFlightKind AFTER completion is accounted for.
  // Returns how the settle was CONSUMED by the in-flight command — 'done'
  // (expect satisfied) or 'miss' (probe frame conclusively rejected) — else
  // null. The caller must mark such settles as command-owned: a completing
  // settle reads inFlightKind null right after, and a non-clean-list
  // completion frame (board-tail probe, jump park) would otherwise look like
  // an ownerless transient to the reducer's catch-all（2026-07-14 錄製檔：
  // 整板一頁的 prefetch edge 探針幀誤降級 functionMode）.
  onSettle: function(snapshot, facts) {
    const cmd = this._inFlight;
    if (!cmd) return null;
    if (this._predatesSend(cmd, snapshot)) {
      this._emit('stale', cmd);
      return null;
    }
    if (snapshot && typeof snapshot.serverWrites === 'number')
      cmd._evaluatedWrites = Math.max(cmd._evaluatedWrites ?? 0, snapshot.serverWrites);
    const owed = this._beforeOwedClears(cmd, snapshot);
    if (owed && !this._reshaped(cmd, snapshot)) return this._awaitMore('redraw-owed', cmd);
    const result = cmd.expect(snapshot, facts);
    if (owed && (!result || result.edge)) return this._awaitMore('redraw-owed', cmd);
    if (!owed && this._mayBeOwedRedraw(cmd, result)) {
      cmd._probeAgain = cmd._probed;
      this._awaitMore('redraw-only', cmd);
      if (result && !result.edge && cmd._screenAtSend === null && cmd.probe !== false) this._timedOut(cmd);
      return null;
    }
    if (result) {
      this._emit('done', cmd);
      if (owed) this._forgetLostRedraws(cmd, snapshot);
      this._answerLost = false;
      this._finish();
      if (cmd.onDone) cmd.onDone(result);
      this._maybeSendNext();
      this._maybeIdle();
      return 'done';
    } else if (cmd._probed && this._predatesProbe(cmd, snapshot)) {
      // A delayed settle cannot make an older frame answer this probe. It may
      // still satisfy expect above, but cannot reject or extend this command.
      this._emit('probe-pending', cmd);
      return null;
    } else if (cmd._probed && this._concludes(cmd, facts)) {
      // The probe's full frame arrived and expect still says no — that is a
      // definitive MISS, not a maybe: hand the known-complete screen's facts
      // to the caller for reclassification (v5: failures are explicit).
      this._emit('miss', cmd);
      this._finish();
      if (cmd.onFail) cmd.onFail('miss', facts);
      this._maybeSendNext();
      this._maybeIdle();
      return 'miss';
    }
    // Response still in progress — the settle proves activity, extend. Once
    // probed, extend by the PROBE window only: falling back to the full soft
    // window here would hand a wedged command a fresh budget, which is exactly
    // what the hard timer exists to prevent.
    return this._awaitMore('settle-pending', cmd);
  },

  _awaitMore: function(why, cmd) {
    this._emit(why, cmd);
    if (!cmd._processingGrace)
      this._armSoft(cmd, cmd._probed && !cmd._probeAgain ? cmd.probeTimeoutMs || 2000 : undefined);
    return null;
  },

  // Every byte sent to PTT, by anyone (App: conn.onDataSent).
  noteSent: function(bytes) {
    if (!this._serverClears) return;
    const redraws = redrawsAskedBy(bytes);
    if (!redraws) return;
    this._clearsDue = this._clearsOwed() + redraws;
    this._redrawAskedAt = Date.now();
  },

  // A new connection owes nothing asked on the last one.
  forgetOwedRedraws: function() {
    this._clearsDue = 0;
    this._answerLost = false;
  },

  // The clear count PTT reaches by answering every \f sent so far.
  _clearsOwed: function() {
    const seen = this._serverClears();
    if (Date.now() - this._redrawAskedAt > REDRAW_LOST_MS) return seen;
    return Math.max(this._clearsDue, seen);
  },

  _noteClearsNeeded: function(cmd, keys) {
    cmd._needClears = null;
    cmd._screenAtSend = null;
    cmd._doubtsRedraw = false;
    cmd._probeAgain = false;
    if (!this._serverClears) return;
    const seen = this._serverClears();
    const owed = this._clearsOwed();
    const own = redrawsAskedBy(keys);
    cmd._needClears = owed + own;
    // At least its own redraw has to have come.
    cmd._leastClears = seen + own;
    if (owed <= seen) this._answerLost = false;
    else {
      // null = not known what an owed redraw will show.
      cmd._screenAtSend = this._answerLost || !this._screen ? null : this._screen();
      cmd._doubtsRedraw = !own;
    }
  },

  _beforeOwedClears: function(cmd, snapshot) {
    const clears = snapshot && snapshot.serverClears;
    return cmd._needClears != null && typeof clears === 'number' && clears < cmd._needClears;
  },

  // Another screen than the one an owed redraw repeats.
  _reshaped: function(cmd, snapshot) {
    return cmd._screenAtSend !== null && snapshot.serverClears >= cmd._leastClears &&
      cmd._screenAtSend !== this._screen();
  },

  // A command answered with clears still missing: they are lost. With a \f of
  // its own the count cannot tell which one is, and the debt stays (it holds
  // up no command that changes the screen).
  _forgetLostRedraws: function(cmd, snapshot) {
    if (cmd._doubtsRedraw) this._clearsDue -= cmd._needClears - snapshot.serverClears;
  },

  // Asked once, of the settle that brings the last owed clear.
  _mayBeOwedRedraw: function(cmd, result) {
    if (!cmd._doubtsRedraw) return false;
    cmd._doubtsRedraw = false;
    return cmd._screenAtSend === null || cmd._screenAtSend === this._screen() || !!(result && result.edge);
  },

  // A FOREGROUND transaction is queued behind a background command: cut the
  // in-flight command's remaining wait down to `ms` so the queue hands over in
  // ~a round-trip instead of its full soft/hard budget. The short deadline
  // triggers the ordinary \f probe (zero side effects, guaranteed full-frame
  // answer — protocol §6), so this is NOT a cancellation: the command stays in
  // flight and keeps its pairing, and its answer is still judged by content.
  // Deliberately never _finish()es early — that is what turns an on-the-wire
  // response into an ownerless settle able to satisfy the next transaction's
  // expect (invariant 7's live race: the leave-board expect ate a prefetch
  // anchor's landing).
  // Without this, pressing Enter/←/digits right after a burst of page keys
  // froze the list render for the in-flight prefetch's ENTIRE budget before a
  // single byte of the user's command went out（回報：「畫面停住、顯示處理中，
  // 過一陣子才復原」）.
  expedite: function(ms) {
    const cmd = this._inFlight;
    if (!cmd || cmd._probed || cmd.probe === false) return;
    this._emit('expedite', cmd);
    this._armSoft(cmd, ms || 250);
  },

  // Drop everything, silently (no onFail): entering functionMode / pref off /
  // leaving the board. Whatever response is still on the wire gets absorbed by
  // the native mirror, which renders anything correctly.
  flush: function() {
    const cmd = this._inFlight;
    const wasBusy = !!cmd || this._pending.length > 0;
    if (cmd) this._emit('flush', cmd);
    this._abandon();
    this._pending = [];
    // opt-in only (see cmd.onFlushed): everyone else keeps the silent contract.
    if (cmd && cmd.onFlushed) cmd.onFlushed();
    // Only when the flush actually freed the wire — an already-idle flush
    // (cleanup runs it unconditionally) must not spin the consumer.
    if (wasBusy) this._maybeIdle();
  },

  // Drop only the queued-but-unsent commands, keeping the in-flight one so its
  // response stays PAIRED (v5): flushing an in-flight command turns its
  // still-on-the-wire response into an ownerless settle that can prematurely
  // satisfy the next transaction's expect (live race: the leave-board expect
  // ate a prefetch anchor's landing). A T2 transaction enqueued after this
  // waits its turn behind the in-flight command — serialization is the fix.
  flushPending: function() {
    this._pending = [];
  },

  // Drop only the pending commands whose kind starts with `prefix` — a failed
  // prefetch anchor must cancel its paired page command but never a user
  // transaction serialized behind it (the preamble's flushPending may have
  // already replaced the page command with the transaction).
  flushPendingKind: function(prefix) {
    this._pending = this._pending.filter(function(c) {
      return (c.kind || '').indexOf(prefix) !== 0;
    });
  },

  // flush() 的**限縮版**：只丟掉 kind 以 `prefix` 開頭的命令（含在飛的那一條）。
  // 這條佇列被四個擁有者共用（ListSession / BoardListSession / AidNavigation /
  // LongPush），而 cleanup 這種「我收攤了」的動作以前一律 flush() 整條 —— 兩種
  // 列表 session 都掛在同一個 screenSettled 上，**同一幀**可能一邊收攤、另一邊
  // 剛排好 prefetch，整條 flush 就會把對方的命令靜默殺掉。收攤只該清自己的。
  flushKind: function(prefix) {
    this.flushPendingKind(prefix);
    const cmd = this._inFlight;
    if (!cmd || (cmd.kind || '').indexOf(prefix) !== 0) return;
    this._emit('flush', cmd);
    this._abandon();
    if (cmd.onFlushed) cmd.onFlushed();
    this._maybeSendNext();
    this._maybeIdle();
  },

  // Drop only the commands `owner` queued (cmd.owner), the one in flight
  // included: an owner leaving its page releases its own commands, never a
  // transaction another owner runs through that page (the mailbox jump's
  // space over PTT's notice, a page route's steps, #325).
  flushOwner: function(owner) {
    this._pending = this._pending.filter(c => c.owner !== owner);
    const cmd = this._inFlight;
    if (!cmd || cmd.owner !== owner) return;
    this._emit('flush', cmd);
    this._abandon();
    if (cmd.onFlushed) cmd.onFlushed();
    this._maybeSendNext();
    this._maybeIdle();
  },

  // Whether `cmd` is still in flight or queued. flushPending, and flush for
  // the queued ones, drop commands without a word: a caller that waits for a
  // command's answer across other owners' flushes asks this.
  holds: function(cmd) {
    return this._inFlight === cmd || this._pending.includes(cmd);
  },

  get inFlightKind() {
    return this._inFlight ? this._inFlight.kind : null;
  },

  // The command in flight, or null: frames painted while it waits belong to
  // its answer.
  get inFlight() {
    return this._inFlight;
  },

  // 這條佇列上（在飛的 ＋ 排隊中的）有沒有 kind 以 `prefix` 開頭的命令？
  // 前景導覽鍵的**冪等守門**：Home/End 連按時只該排一筆交易，第二筆會排在
  // 第一筆後面，把使用者拉去同一個落點兩次（多一趟 round-trip，還會讓
  // 「讀取中…」在中間閃一下）。用 kind 而不是自己在 caller 記旗標：旗標的清除
  // 路徑（onDone／onFail／flush／flushKind）有四條，漏一條就是永久卡死。
  hasKind: function(prefix) {
    if (this._inFlight && (this._inFlight.kind || '').indexOf(prefix) === 0)
      return true;
    return this._pending.some(function(c) {
      return (c.kind || '').indexOf(prefix) === 0;
    });
  },

  get idle() {
    return !this._inFlight && this._pending.length === 0;
  },

  _maybeSendNext: function() {
    if (this._inFlight || this._pending.length === 0) return;
    const cmd = this._pending.shift();
    this._inFlight = cmd;
    cmd._probed = false;
    cmd._probeExtensions = 0;
    cmd._sentAt = Date.now();
    cmd._sentWrites = this._serverWrites ? this._serverWrites() : null;
    cmd._evaluatedWrites = cmd._sentWrites;
    cmd._processingGrace = false;
    cmd._processingWait = false;
    cmd._probeWrites = null;
    this._armBoth(cmd);
    this._emit('send', cmd);
    // See cmd.onSend: last chance to derive state, and the ONLY point at which a
    // queued command may touch shared state — a command dropped by flush() while
    // still pending must never have run it.
    if (cmd.onSend) cmd.onSend();
    const keys = cmd.fullRepaint ? cmd.keys + '\f' : cmd.keys;
    this._noteClearsNeeded(cmd, keys);
    this._send(keys);
  },

  _predatesSend: function(cmd, snapshot) {
    const writes = snapshot && snapshot.serverWrites;
    return cmd._sentWrites != null && typeof writes === 'number' && writes <= cmd._sentWrites;
  },

  _predatesProbe: function(cmd, snapshot) {
    const writes = snapshot && snapshot.serverWrites;
    return cmd._probeWrites != null && typeof writes === 'number' && writes <= cmd._probeWrites;
  },

  _armBoth: function(cmd) {
    this._armSoft(cmd);
    this._clearTimeout(this._hardTimer);
    this._hardTimer = this._setTimeout(() => {
      this._timedOut(cmd, true);
    }, cmd.hardTimeoutMs || 10000);
  },

  // ms omitted = the command's own soft window; expedite/probe pass a short one.
  _armSoft: function(cmd, ms) {
    this._clearTimeout(this._softTimer);
    this._softTimer = this._setTimeout(() => {
      this._timedOut(cmd);
    }, ms || cmd.timeoutMs || 3000);
  },

  // Quiet link. First time (probe allowed): force a full frame with a bare \f
  // and let onSettle's expect judge it. Second time / probe opted out: fail.
  _timedOut: function(cmd, hard) {
    if (this._inFlight !== cmd) return; // already completed/flushed
    if (cmd._processingGrace) return;
    if (this._hasPendingServerFrame && cmd._evaluatedWrites != null &&
        this._hasPendingServerFrame(cmd._evaluatedWrites)) {
      if (hard) {
        cmd._processingGrace = true;
        this._clearTimeout(this._softTimer);
        this._emit('processing-grace', cmd);
        this._processingTimer = this._setTimeout(() => {
          if (this._inFlight !== cmd) return;
          this._emit('processing-exhausted', cmd);
          this._emit('fail', cmd);
          this._abandon();
          if (cmd.onFail) cmd.onFail('timeout');
          this._maybeSendNext();
          this._maybeIdle();
        }, PROCESSING_GRACE_MS);
      } else {
        if (!cmd._processingWait) this._emit('processing-wait', cmd);
        cmd._processingWait = true;
        this._armSoft(cmd, PROCESSING_RECHECK_MS);
      }
      return;
    }
    if (cmd.probe !== false && (!cmd._probed || (cmd._probeAgain && !hard))) {
      cmd._probed = true;
      cmd._probeAgain = false;
      cmd._probeWrites = this._serverWrites ? this._serverWrites() : null;
      // SOFT only: re-arming hard here would grant a second full hard window
      // (2×hard worst case). The hard timer armed at send stays the absolute
      // deadline; if it already fired, this short probe window is the cap.
      this._armSoft(cmd, cmd.probeTimeoutMs || 2000);
      this._emit('probe', cmd);
      this._send('\f');
      return;
    }
    this._emit('fail', cmd);
    this._abandon();
    if (cmd.onFail) cmd.onFail('timeout');
    this._maybeSendNext();
    this._maybeIdle();
  },

  // May THIS settle end a probed command as 'miss'? Only a complete screen is
  // an answer to the probe (see the header). A partial frame buys one more
  // probe window; past MAX_PROBE_EXTENSIONS we stop believing a full frame is
  // ever coming and take the verdict anyway.
  _concludes: function(cmd, facts) {
    if (this._isCompleteFrame(facts)) return true;
    if (cmd._probeExtensions >= MAX_PROBE_EXTENSIONS) return true;
    cmd._probeExtensions++;
    return false;
  },

  // See _onIdle: announce ONLY a genuinely empty queue, and only to an opt-in
  // consumer. Never called before _maybeSendNext.
  _maybeIdle: function() {
    if (this._onIdle && this.idle) this._onIdle();
  },

  _emit: function(name, cmd) {
    if (!this._onEvent) return;
    this._onEvent(name, {
      kind: cmd.kind || null,
      sinceSentMs: cmd._sentAt ? Date.now() - cmd._sentAt : null,
      pendingLen: this._pending.length,
      probed: !!cmd._probed
    });
  },

  // The command ends without its answer, which may still come.
  _abandon: function() {
    if (this._inFlight) this._answerLost = true;
    this._finish();
  },

  _finish: function() {
    this._clearTimeout(this._softTimer);
    this._clearTimeout(this._hardTimer);
    this._clearTimeout(this._processingTimer);
    this._softTimer = null;
    this._hardTimer = null;
    this._processingTimer = null;
    this._inFlight = null;
  }
};

function redrawsAskedBy(bytes) {
  return String(bytes).split('\f').length - 1;
}
