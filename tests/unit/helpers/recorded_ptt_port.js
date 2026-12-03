// The test adapter of page_route.js's PTT port: answers each step's keys
// with a recorded screen, the way PTT answered them.
//
//   recordedPttPort({ screen, answers, post, connected, manual })
//     screen:   the screen PTT shows when the route starts (facts shape:
//               { kind, boardName, cursorRowNum, rows, rowTexts, curX, curY })
//     answers:  { [keys]: facts | [facts, …] | 'timeout' | 'flushed' }: the
//               answer to those keys; an array answers repeated keys in order.
//               Keys with no recorded answer time out, as a silent PTT does.
//     post:     the article PTT shows, { board, aid } | null
//     manual:   answers wait for port.reply() instead of coming at once
//     busy:     the queue has other commands ahead (port.idle() is false)
//
//   port.sent         every key sequence sent, in order
//   port.steps        every step sent ({ keys, kind, next, ... }), in order
//   port.reply()      answer the step in flight (manual mode)
//   port.disconnect() the connection goes away: the step in flight is dropped
export function recordedPttPort({ screen, answers = {}, post = null, connected = true, manual = false, busy = false } = {}) {
  const remaining = {};
  for (const keys of Object.keys(answers)) remaining[keys] = [].concat(answers[keys]);
  let current = screen;
  let pending = null;

  const answer = (step, handlers) => {
    const queue = remaining[step.keys];
    const reply = queue && queue.length ? (queue.length > 1 ? queue.shift() : queue[0]) : 'timeout';
    if (reply === 'timeout' || reply === 'flushed') {
      handlers.fail(reply);
      return;
    }
    current = reply;
    const value = step.expect(reply);
    if (value) handlers.done(value);
    else handlers.fail('miss', reply);
  };

  const port = {
    sent: [],
    steps: [],
    screen: () => current,
    post: () => post,
    connected: () => connected,
    idle: () => !busy && !pending,
    send(step, handlers) {
      port.sent.push(step.keys);
      port.steps.push(step);
      if (manual) pending = { step, handlers };
      else answer(step, handlers);
    },
    reply() {
      const p = pending;
      pending = null;
      if (p) answer(p.step, p.handlers);
    },
    disconnect() {
      connected = false;
      const p = pending;
      pending = null;
      if (p) p.handlers.fail('flushed');
    },
    get inFlight() {
      return !!pending;
    }
  };
  return port;
}
