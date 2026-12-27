// A wait for PTT's answer to keys sent outside the command queue, on the app's
// one clock (ptt_line.js). A slow PTT is not a failure: the answer is given up
// only once PTT has sent nothing for `ms`, or, as for a queued command, once it
// has kept sending something else for STEP_MAX_MS.

import { SILENCE_MS } from './ptt_line';
import { STEP_MAX_MS } from './command_queue';

// Calls `fn` once if neither is cancelled first. `step` names the wait in the
// log of give-ups. Returns a cancel.
export function whenAnswerLost(line, fn, { ms = SILENCE_MS, step } = {}) {
  let cancels = [];
  const cancel = () => {
    cancels.forEach((c) => c());
    cancels = [];
  };
  const lost = () => {
    cancel();
    fn();
  };
  cancels = [line.whenSilent(lost, { ms, step }), line.whenElapsed(lost, STEP_MAX_MS)];
  return cancel;
}
