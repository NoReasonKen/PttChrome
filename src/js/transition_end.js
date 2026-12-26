// What follows a CSS transition the app started: a page sliding away, in, or
// back into its place (#543).
//
// A timer as long as the transition, set with it, does not tell its end: the
// transition starts with the first frame painted after it is set, so on a busy
// phone the timer can be due while the last frames still show. Here the timer
// only says when to look; what is still on its way then is waited for.

// How long a transition may still take once its time is over, in ms: one that
// is stopped, or in a page the browser no longer paints, holds nothing up.
export const TRANSITION_LATE_MS = 360;

// The transitions of `nodes` still on their way. The browser may list one that has
// finished until its next frame.
const transitionsOf = nodes => nodes.flatMap(node => node.getAnimations())
  .filter(motion => motion.transitionProperty && motion.playState !== 'finished');

// Runs `done` once the transitions of `nodes`, started with this call and
// `duration` ms long, are over: finished, canceled, or never made (a zero
// length, no change). One that is over TRANSITION_LATE_MS late is put at its
// end first, so `done` never meets a page on its way. Returns the function that
// gives `done` up.
export function afterTransition(nodes, duration, done) {
  let timer = null;
  let frame = null;
  const stop = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = null;
  };
  const end = () => {
    stop();
    done();
  };
  const look = () => {
    const late = transitionsOf(nodes);
    if (!late.length) return end();
    // One replaced meanwhile (the screen was resized) goes on in another. Looked for
    // with a frame, never from the promise itself: were the browser still to list one
    // whose promise is kept, that would go round without end, and neither a frame nor
    // the timer would ever get its turn.
    Promise.allSettled(late.map(motion => motion.finished)).then(() => {
      if (timer != null) frame = requestAnimationFrame(look);
    });
  };
  timer = setTimeout(() => {
    timer = setTimeout(() => {
      for (const motion of transitionsOf(nodes)) motion.finish();
      end();
    }, TRANSITION_LATE_MS);
    look();
  }, duration);
  return stop;
}
