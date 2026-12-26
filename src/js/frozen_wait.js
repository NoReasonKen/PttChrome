// How long a list stays frozen for a transaction whose end never comes
// (ListSession and BoardListSession, `_armFrozenWatchdog`).
//
// The freeze ends when nothing has come from PTT for FROZEN_WATCHDOG_MS. A
// command in flight has limits of its own, so while PTT is answering it those
// decide. Stopping a leave whose answer had come, on a slow link or a busy
// phone, left PTT on the page Back revealed and that page waiting for it.
//
// It is the net behind a command's own end: PTT silent for SILENCE_MS ends the
// command first (ptt_line.js), so the reader gets that command's outcome.
import { SILENCE_MS, TICK_MS } from './ptt_line';

export const FROZEN_WATCHDOG_MS = SILENCE_MS + TICK_MS;

// How much longer (ms) the freeze waits for the session's command in flight,
// counted from PTT's last answer; 0 or less when the freeze has to end. An
// answer that has come and is not on the settled screen yet is waited for.
export function answerWaitMs(termBuf, lastServerActivityAt) {
  if (termBuf.hasPendingServerFrame?.(termBuf.settleSnapshot?.serverWrites ?? 0)) return FROZEN_WATCHDOG_MS;
  return lastServerActivityAt + FROZEN_WATCHDOG_MS - performance.now();
}
