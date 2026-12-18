// The step contract of a serialized key sequence: submitSerializedSteps
// (article_search.js) and the list sessions' passthrough runners
// (ListSession / BoardListSession `_enqueuePassthroughStep`). Each step is
// sent only once the step before it was answered, so a step can depend on
// what PTT showed then.
//
// A step:
//   keys:   the keys to send, or a function called when the step is reached,
//           which returns the keys, null to skip the step (its onDone runs with
//           null and the sequence goes on), or { stop: reason, hint? } to stop
//           the sequence there without sending anything.
//   expect(snapshot, facts): a truthy result is PTT's answer. An answer
//           { stop: reason, hint? } stops the sequence there: the step's
//           onFail(reason) runs and no later step is sent.
//   onDone(result), onFail(reason, facts), onFlushed(): as the command queue's.
// `hint` is the message a list session holding its page shows for the stop.

// What reaching `step` does: { keys } to send, { skip: true }, or
// { stop: { reason, hint } }.
export function reachStep(step) {
  const keys = typeof step.keys === 'function' ? step.keys() : step.keys;
  if (keys == null) return { skip: true };
  const stop = stepStop(keys);
  if (stop) return { stop };
  return { keys };
}

// The stop an answer (or a keys function's result) asks for, or null.
export function stepStop(result) {
  if (!result || typeof result !== 'object' || !result.stop) return null;
  return { reason: result.stop, hint: result.hint || null };
}
