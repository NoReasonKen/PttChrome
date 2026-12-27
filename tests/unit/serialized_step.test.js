// The serialized step contract (src/js/serialized_step.js) in its three
// runners: a step's keys computed when it is reached, skipped (null) or
// stopping the sequence, and an answer that stops it.
import { reachStep, stepStop } from "../../src/js/serialized_step";
import { submitSerializedSteps } from "../../src/js/article_search";
import { ListSession } from "../../src/js/list_session";
import { BoardListSession } from "../../src/js/board_list_session";
import { stillLine } from "./helpers/ptt_line";

describe("reachStep / stepStop", () => {
  test("keys, a keys function, a skip and a stop", () => {
    expect(reachStep({ keys: "a" })).toEqual({ keys: "a" });
    expect(reachStep({ keys: () => "b" })).toEqual({ keys: "b" });
    expect(reachStep({ keys: () => null })).toEqual({ skip: true });
    expect(reachStep({ keys: () => ({ stop: "gone", hint: "h" }) })).toEqual({ stop: { reason: "gone", hint: "h" } });
    expect(stepStop(true)).toBe(null);
    expect(stepStop({ note: " " })).toBe(null);
    expect(stepStop({ stop: "x" })).toEqual({ reason: "x", hint: null });
  });
});

// Three steps: the middle one skipped or stopping, as `middle` says.
function sequence(middle) {
  const log = [];
  const steps = [
    { keys: "1", onDone: (r) => log.push(["done1", r]), onFail: (r) => log.push(["fail1", r]) },
    { keys: middle, onDone: (r) => log.push(["done2", r]), onFail: (r) => log.push(["fail2", r]) },
    { keys: () => "3", onDone: (r) => log.push(["done3", r]), onFail: (r) => log.push(["fail3", r]) },
  ];
  return { steps, log };
}

describe("submitSerializedSteps on PTT's own screen", () => {
  const coreWith = (enqueued) => ({ pttLine: stillLine(), commandQueue: { enqueue: (c) => enqueued.push(c) } });

  test("a skipped step sends nothing and the next one follows", () => {
    const enqueued = [];
    const core = coreWith(enqueued);
    const { steps, log } = sequence(() => null);
    expect(submitSerializedSteps(core, steps, { flag: "testInFlight" })).toBe(true);
    enqueued[0].onDone(true);
    expect(enqueued.map((c) => c.keys)).toEqual(["1", "3"]);
    enqueued[1].onDone(true);
    expect(log).toEqual([["done1", true], ["done2", null], ["done3", true]]);
    expect(core.testInFlight).toBe(false);
  });

  test("a stop from the keys or from the answer ends the sequence with that step's failure", () => {
    for (const how of ["keys", "answer"]) {
      const enqueued = [];
      const core = coreWith(enqueued);
      const { steps, log } = sequence(how === "keys" ? () => ({ stop: "gone" }) : "2");
      submitSerializedSteps(core, steps, { flag: "testInFlight" });
      enqueued[0].onDone(true);
      if (how === "answer") enqueued[1].onDone({ stop: "gone" });
      expect(enqueued.map((c) => c.keys)).toEqual(how === "keys" ? ["1"] : ["1", "2"]);
      expect(log).toEqual([["done1", true], ["fail2", "gone"]]);
      expect(core.testInFlight).toBe(false);
    }
  });
});

describe.each([
  ["ListSession", ListSession, "_enqueue"],
  ["BoardListSession", BoardListSession, "_queue"],
])("%s's frozen runner", (_, Session, queueField) => {
  function frozen() {
    const enqueued = [];
    const fake = {
      state: "functionMode",
      _renderMode: "frozen",
      failedWith: null,
      _fail(hint) {
        this.failedWith = hint;
      },
      _armFrozenWatchdog() {},
    };
    if (queueField === "_enqueue") fake._enqueue = (c) => enqueued.push(c);
    else fake._queue = { enqueue: (c) => enqueued.push(c) };
    const run = (steps, onLanding) => Session.prototype._enqueuePassthroughStep.call(fake, steps, 0, onLanding);
    fake._enqueuePassthroughStep = Session.prototype._enqueuePassthroughStep;
    return { fake, enqueued, run };
  }

  test("a skipped last step hands on the landing of the step before it", () => {
    const { enqueued, run } = frozen();
    const { steps, log } = sequence("2");
    steps[2].keys = () => null;
    let landing;
    run(steps, (l) => (landing = l));
    enqueued[0].expect(null, { n: 1 });
    enqueued[0].onDone(true);
    enqueued[1].expect(null, { n: 2 });
    enqueued[1].onDone(true);
    expect(enqueued).toHaveLength(2);
    expect(landing).toEqual({ n: 2 });
    expect(log.at(-1)).toEqual(["done3", null]);
  });

  test("a stop holds the page with the stop's message", () => {
    const { fake, enqueued, run } = frozen();
    const { steps, log } = sequence(() => ({ stop: "gone", hint: "找不到" }));
    run(steps, () => {});
    enqueued[0].onDone(true);
    expect(enqueued).toHaveLength(1);
    expect(log.at(-1)).toEqual(["fail2", "gone"]);
    expect(fake.failedWith).toBe("找不到");
  });
});
