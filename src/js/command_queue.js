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
// doc: frame boundaries are unreliable). A command has exactly three ends:
//   - ANSWERED: a settled screen that can be its answer satisfies expect
//     → onDone(result).
//   - REFUSED: the screen that ends with the command's own clear is complete
//     and expect says no → onFail('miss', facts), at once, without a timer.
//     It is a REAL answer: the caller reclassifies the known-complete screen.
//   - LOST: PTT has sent nothing for ptt_line's SILENCE_MS → onFail('timeout').
//     How long PTT takes while it answers decides nothing. One net below it:
//     STEP_MAX_MS from the send, for a PTT that keeps sending something else
//     (a movie, waterballs) and never answers.
// The clock and the count of the screen clears PTT owes live in ptt_line.js;
// its header says why a clear tells whose answer a screen is.
//
// The command's own clear:
//   - cmd.fullRepaint appends \f (Ctrl+L) to the sent keys: igetch's global
//     hotkey forces ONE full-frame repaint after the command's response, so
//     expect always gets a complete screen to judge (zero-response ambiguity
//     gone). Safe even if the server is mid-getdata/pmore (protocol §6).
//   - A command without a \f of its own can be answered with zero bytes, or
//     refused by a screen that carries no clear. Once PTT has been silent for
//     ASK_REDRAW_MS the queue asks for one redraw (a bare \f, zero side
//     effects); the clear it brings is the command's own from then on.
//     cmd.askRedrawSoon asks after ASK_SOON_MS: a list's keys that PTT often
//     answers with nothing. A slow PTT pays for it with a second screen, so
//     they are to carry their own \f instead (#446).
//   - A \f can be lost (ptt_line rule 4): when screens have come and the
//     command's clear has not, one more is asked for after ASK_REDRAW_MS.
//   - cmd.probe === false never asks for a redraw and is never refused: only
//     its answer or silence ends it.
//   - opts.isCompleteFrame(facts): a redraw can arrive in pieces. An
//     incomplete screen refuses nothing until PTT has been silent for TICK_MS.
//   - Received frames still awaiting notify/settle are not a silent line
//     (opts.hasPendingServerFrame): a give-up waits up to PROCESSING_GRACE_MS
//     for the page to take them in.
//
// Zero dependencies but the line: send is injected so unit tests drive it with
// vitest fake timers and the app binds it to conn.send.

import { PttLine, TICK_MS } from './ptt_line';

export const STEP_MAX_MS = 30000;
// PTT echoes a long text while it reads it: the net grows with what is sent.
const STEP_MAX_MS_PER_KB = 2000;
export const ASK_REDRAW_MS = 2000;
export const ASK_SOON_MS = 250;
const PROCESSING_RECHECK_MS = 50;
const PROCESSING_GRACE_MS = 500;

export function CommandQueue(opts) {
  this._send = opts.send;
  // The connection's clock and its count of owed clears (App: this.pttLine).
  this._line = opts.line || new PttLine();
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
  // "everything is complete" for callers with no way to tell one apart.
  this._isCompleteFrame =
    opts.isCompleteFrame ||
    function() {
      return true;
    };
  // Optional count of the server data written so far (TermBuf.serverWrites,
  // also frozen into each settle snapshot). With it, a settle that carries no
  // data received after the in-flight command went out is no answer to it:
  // the screen it shows predates the command (a flushed command's late answer,
  // or a settle held back by local repaints past the send).
  this._serverWrites = opts.serverWrites || null;
  // Read-only processing state for server data newer than the last frame
  // evaluated by this command. Local repaints must not count as a response.
  this._hasPendingServerFrame = opts.hasPendingServerFrame || null;
  this._inFlight = null;
  this._pending = [];
}

// How long PTT is silent before `cmd` asks it for a redraw.
function askDelay(cmd) {
  return cmd.askRedrawSoon && !cmd.fullRepaint ? ASK_SOON_MS : ASK_REDRAW_MS;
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
  //   askRedrawSoon: see the header (only without fullRepaint),
  //   probe:         default true; false = no redraw is ever asked for, and
  //                  only the answer or silence ends the command,
  //   onDone(result), onFail(reason, facts) — reason 'miss' carries the
  //                  refusing screen's facts; 'timeout' = PTT gone silent,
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
  // (expect satisfied) or 'miss' (the command's own screen rejected) — else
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
    cmd._sawFrame = true;
    cmd._refusal = null;
    // The page took in what PTT had sent before the give-up.
    if (cmd._processingGrace && !cmd._overdue) this._watchSilence(cmd);
    const line = this._line, mark = cmd._mark;
    const owed = line.beforeOwedClears(mark, snapshot);
    if (owed && !line.reshaped(mark, snapshot)) return this._awaitMore('redraw-owed', cmd);
    const result = cmd.expect(snapshot, facts);
    if (owed && (!result || result.edge)) return this._awaitMore('redraw-owed', cmd);
    const own = cmd._ownMark && !line.beforeOwedClears(cmd._ownMark, snapshot);
    if (!own && !owed && line.mayBeOwedRedraw(mark, result)) {
      this._awaitMore('redraw-only', cmd);
      // Satisfied, and doubted only for an earlier command's late answer:
      // answers held up on the way come as one screen, and nothing follows.
      if (result && !result.edge && mark.screen === null) this._askRedraw(cmd);
      else this._askAfter(cmd, askDelay(cmd));
      return null;
    }
    if (result) {
      this._emit('done', cmd);
      if (owed) line.forgetLostRedraws(mark, snapshot);
      line.noteOutcome(true);
      this._finish();
      if (cmd.onDone) cmd.onDone(result);
      this._maybeSendNext();
      this._maybeIdle();
      return 'done';
    }
    if (own && cmd.probe !== false) {
      if (this._isCompleteFrame(facts)) return this._refuse(cmd, facts);
      cmd._refusal = { facts };
      this._askAfter(cmd, TICK_MS);
    }
    return this._awaitMore('settle-pending', cmd);
  },

  // The command's own screen says no: a definitive MISS, not a maybe. Its
  // known-complete facts go to the caller (v5: failures are explicit).
  _refuse: function(cmd, facts) {
    this._emit('miss', cmd);
    this._line.noteOutcome(true);
    this._finish();
    if (cmd.onFail) cmd.onFail('miss', facts);
    this._maybeSendNext();
    this._maybeIdle();
    return 'miss';
  },

  _awaitMore: function(why, cmd) {
    this._emit(why, cmd);
    return null;
  },

  // A FOREGROUND transaction is queued behind a background command that has no
  // \f of its own: ask PTT for the redraw after `ms` of silence, so the queue
  // hands over in ~a round-trip. NOT a cancellation: the command stays in
  // flight and keeps its pairing, and its answer is still judged by content.
  // Deliberately never _finish()es early — that is what turns an on-the-wire
  // response into an ownerless settle able to satisfy the next transaction's
  // expect (invariant 7's live race: the leave-board expect ate a prefetch
  // anchor's landing).
  expedite: function(ms) {
    const cmd = this._inFlight;
    if (!cmd || cmd._ownMark || cmd.probe === false) return;
    this._emit('expedite', cmd);
    this._askAfter(cmd, ms || ASK_SOON_MS);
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
    return this.some(c => (c.kind || '').indexOf(prefix) === 0);
  },

  // Whether `test` holds for a command in flight or queued.
  some: function(test) {
    return (!!this._inFlight && !!test(this._inFlight)) || this._pending.some(test);
  },

  get idle() {
    return !this._inFlight && this._pending.length === 0;
  },

  _maybeSendNext: function() {
    if (this._inFlight || this._pending.length === 0) return;
    const cmd = this._pending.shift();
    this._inFlight = cmd;
    cmd._asked = 0;
    cmd._sawFrame = false;
    cmd._refusal = null;
    cmd._sentAt = Date.now();
    cmd._sentWrites = this._serverWrites ? this._serverWrites() : null;
    cmd._evaluatedWrites = cmd._sentWrites;
    cmd._processingGrace = false;
    cmd._processingWait = false;
    cmd._overdue = false;
    this._emit('send', cmd);
    // See cmd.onSend: last chance to derive state, and the ONLY point at which a
    // queued command may touch shared state — a command dropped by flush() while
    // still pending must never have run it.
    if (cmd.onSend) cmd.onSend();
    const keys = cmd.fullRepaint ? cmd.keys + '\f' : cmd.keys;
    // _ownMark: the marked bytes end in a \f of the command's own. Until its
    // clear has come no screen refuses the command.
    cmd._mark = this._line.mark(keys);
    cmd._ownMark = cmd._mark.ownRedraw ? cmd._mark : null;
    this._watchSilence(cmd);
    cmd._cancelMax = this._line.whenElapsed(() => {
      cmd._overdue = true;
      this._lost(cmd, null);
    }, STEP_MAX_MS + Math.floor(keys.length / 1024) * STEP_MAX_MS_PER_KB);
    if (cmd.probe !== false)
      this._askAfter(cmd, askDelay(cmd));
    this._send(keys);
  },

  _predatesSend: function(cmd, snapshot) {
    const writes = snapshot && snapshot.serverWrites;
    return cmd._sentWrites != null && typeof writes === 'number' && writes <= cmd._sentWrites;
  },

  _watchSilence: function(cmd) {
    if (cmd._cancelSilence) cmd._cancelSilence();
    cmd._processingGrace = false;
    cmd._cancelSilence = this._line.whenSilent(silentMs => this._lost(cmd, silentMs), { step: cmd.kind || null });
  },

  _pendingFrame: function(cmd) {
    return !!this._hasPendingServerFrame && cmd._evaluatedWrites != null &&
      this._hasPendingServerFrame(cmd._evaluatedWrites);
  },

  // The command's next question, after `ms` of silence.
  _askAfter: function(cmd, ms) {
    if (cmd._cancelAsk) cmd._cancelAsk();
    cmd._cancelAsk = this._line.whenSilent(() => this._quiet(cmd), { ms });
  },

  _quiet: function(cmd) {
    cmd._cancelAsk = null;
    if (this._inFlight !== cmd) return;
    if (this._pendingFrame(cmd)) {
      if (!cmd._processingWait) this._emit('processing-wait', cmd);
      cmd._processingWait = true;
      this._askAfter(cmd, PROCESSING_RECHECK_MS);
    } else if (cmd._refusal) this._refuse(cmd, cmd._refusal.facts);
    // Nothing came yet for the \f that is out: PTT is only slow.
    else if (cmd._ownMark && !cmd._sawFrame) this._askAfter(cmd, ASK_REDRAW_MS);
    else this._askRedraw(cmd);
  },

  // One redraw for a command without a \f of its own, one more for a \f PTT
  // seems to have thrown away.
  _askRedraw: function(cmd) {
    if (cmd.probe === false || cmd._asked >= (cmd._mark.ownRedraw ? 1 : 2)) return;
    cmd._asked++;
    cmd._sawFrame = false;
    if (!cmd._ownMark) cmd._ownMark = this._line.mark('\f');
    this._askAfter(cmd, ASK_REDRAW_MS);
    this._emit('probe', cmd);
    this._send('\f');
  },

  // Silence (silentMs), or STEP_MAX_MS over (null). False: not given up yet.
  _lost: function(cmd, silentMs) {
    if (this._inFlight !== cmd) return false; // already completed/flushed
    if (!cmd._processingGrace && this._pendingFrame(cmd)) {
      cmd._processingGrace = true;
      this._emit('processing-grace', cmd);
      if (cmd._cancelSilence) cmd._cancelSilence();
      cmd._cancelSilence = this._line.whenElapsed(() => {
        this._emit('processing-exhausted', cmd);
        this._lost(cmd, silentMs);
      }, PROCESSING_GRACE_MS);
      return false;
    }
    this._emit('fail', cmd, { silentMs });
    this._abandon();
    if (cmd.onFail) cmd.onFail('timeout');
    this._maybeSendNext();
    this._maybeIdle();
    return true;
  },

  // See _onIdle: announce ONLY a genuinely empty queue, and only to an opt-in
  // consumer. Never called before _maybeSendNext.
  _maybeIdle: function() {
    if (this._onIdle && this.idle) this._onIdle();
  },

  _emit: function(name, cmd, more) {
    if (!this._onEvent) return;
    this._onEvent(name, {
      kind: cmd.kind || null,
      sinceSentMs: cmd._sentAt ? Date.now() - cmd._sentAt : null,
      pendingLen: this._pending.length,
      probed: !!cmd._asked,
      ...more
    });
  },

  // The command ends without its answer, which may still come.
  _abandon: function() {
    if (this._inFlight) this._line.noteOutcome(false);
    this._finish();
  },

  _finish: function() {
    const cmd = this._inFlight;
    this._inFlight = null;
    if (!cmd) return;
    for (const cancel of ['_cancelSilence', '_cancelMax', '_cancelAsk']) {
      if (cmd[cancel]) cmd[cancel]();
      cmd[cancel] = null;
    }
  }
};
