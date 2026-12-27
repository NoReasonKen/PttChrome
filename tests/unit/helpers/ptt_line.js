// A command queue over a PTT whose screen clears are counted, as in the app
// (src/js/ptt_line.js): one clear per \f PTT has read, none with other answers.
import { CommandQueue } from "../../../src/js/command_queue";
import { PttLine } from "../../../src/js/ptt_line";

// A line whose clock never runs, for a test about answers alone.
export const stillLine = opts => new PttLine({ setTimeout: () => 0, clearTimeout: () => {}, ...opts });

// PTT sends something every `every` ms for `ms` in all: slow, never silent.
// Under fake timers.
export function pttAnswers(line, ms, every = 4000) {
  for (let left = ms; left > 0; left -= every) {
    vi.advanceTimersByTime(Math.min(left, every));
    line.noteReceived();
  }
}

// `line`: PttLine options, `opts`: CommandQueue's. The queue gets
// pttShows({ late, clears }): PTT's next screen has come; returns the settle
// snapshot. It brings the clears of every \f sent so far; `late`: PTT drew it
// before it read the last keys, so it brings none; `clears`: it brings this many.
export function countedQueue({ line: lineOpts, send, ...opts }) {
  let clears = 0;
  const line = new PttLine({ serverClears: () => clears, screen: () => null, ...lineOpts });
  const queue = new CommandQueue({
    ...opts,
    line,
    send: keys => {
      line.noteSent(keys);
      send(keys);
    }
  });
  queue.pttShows = ({ late = false, clears: brought } = {}) => {
    if (!late) clears = brought == null ? line._clearsOwed() : clears + brought;
    line.noteReceived();
    return { serverClears: clears };
  };
  return queue;
}
