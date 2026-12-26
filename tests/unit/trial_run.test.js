// The trial-run router (scripts/trial-run.mjs): where a pre-commit validation runs, how
// GitHub splits it, and what it leaves on origin. Every git and gh call is faked: no network.
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { choosePlace, collectTrial, githubSeconds, planSeconds, queueWait, readQueue, repositoryJobs, runTrial, specSeconds,
  splitTrial, staleTrialRefs, trialMessage, trialRef, trialTiming, TrialUnavailable } from "../../scripts/trial-run.mjs";
import { specStress } from "../../scripts/verify-commit.mjs";

const tree = "0123456789abcdef0123456789abcdef01234567";
const specs = (count, prefix = "s") => Array.from({ length: count }, (_, index) =>
  ({ project: "offline", spec: `tests/e2e/offline/${prefix}${index}.offline.spec.js` }));
const emptyPlan = { slug: "claude/topic", tree, checks: [], offlineSpecs: [], stressedSpecs: [] };
const weigh = seconds => () => seconds;

describe("choosing the place", () => {
  const idle = { holder: null, waiting: [], busy: null };
  const running = (estimate, elapsed = 0) => ({ pid: 1, label: "run", started: 1000 - elapsed, estimate });
  const now = 1000 * 1000;

  test("a short plan stays local while the local queue is empty", () => {
    const plan = { ...emptyPlan, checks: ["build"] };
    const local = queueWait(idle, now).seconds + planSeconds(plan, weigh(40));
    const github = githubSeconds(splitTrial(plan, weigh(40)), 0);
    expect(local).toBeLessThan(github);
    expect(choosePlace("auto", local, github)).toBe("local");
  });

  test("the same plan goes to an idle GitHub when local runs are in line", () => {
    const plan = { ...emptyPlan, checks: ["build"] };
    const wait = queueWait({ holder: running(300, 60), waiting: [running(200)], busy: null }, now);
    expect(wait).toEqual({ seconds: 440, runs: 2 });
    expect(choosePlace("auto", wait.seconds + planSeconds(plan, weigh(40)), githubSeconds(splitTrial(plan, weigh(40)), 0))).toBe("github");
  });

  test("with both busy the earlier expected finish wins, either way", () => {
    const plan = { ...emptyPlan, checks: ["build"] };
    const own = planSeconds(plan, weigh(40));
    const jobs = splitTrial(plan, weigh(40));
    const crowded = githubSeconds(jobs, 60);
    expect(crowded).toBeGreaterThan(githubSeconds(jobs, 0) + 300);
    expect(choosePlace("auto", queueWait({ holder: running(120), waiting: [], busy: null }, now).seconds + own, crowded)).toBe("local");
    expect(choosePlace("auto", queueWait({ holder: running(1500), waiting: [], busy: null }, now).seconds + own, crowded)).toBe("github");
  });

  test("GitHub waits only for the jobs over its limit", () => {
    const jobs = splitTrial(emptyPlan, weigh(40));
    const free = trialTiming.githubJobs - jobs.length;
    expect(githubSeconds(jobs, free)).toBe(githubSeconds(jobs, 0));
    expect(githubSeconds(jobs, free + 1)).toBeGreaterThan(githubSeconds(jobs, 0));
  });

  test("an unreachable GitHub means local, unless GitHub was asked for", () => {
    expect(choosePlace("auto", 5000, null)).toBe("local");
    expect(choosePlace("local", 5000, 10)).toBe("local");
    expect(choosePlace("github", 10, 5000)).toBe("github");
    expect(choosePlace("github", 10, null)).toBe("github");
  });

  test("a run past its estimate still counts, and one without an estimate gets a typical one", () => {
    expect(queueWait({ holder: running(60, 600), waiting: [], busy: null }, now).seconds).toBe(trialTiming.overrunSeconds);
    expect(queueWait({ holder: { ...running(null), label: "x: node verify-commit.mjs" }, waiting: [running(null)], busy: null }, now).seconds)
      .toBe(trialTiming.unknownValidationSeconds + trialTiming.unknownRunSeconds);
    expect(queueWait({ holder: null, waiting: [], busy: "node playwright" }, now)).toEqual({ seconds: trialTiming.unknownRunSeconds, runs: 1 });
  });

  test("the queue status is read, and a queue script without one is judged by its exit code", () => {
    const answer = result => readQueue("queue.sh", () => result);
    expect(answer({ status: 0, stdout: JSON.stringify({ version: 1, ...idle }) })).toEqual(expect.objectContaining(idle));
    // An older script takes --status for the command: 3 when busy, 127 (no such command) when idle.
    expect(answer({ status: 127, stdout: "" })).toEqual(idle);
    expect(queueWait(answer({ status: 3, stdout: "BUSY, not running:\n" }), now).seconds).toBe(trialTiming.unknownRunSeconds);
    expect(readQueue(null)).toEqual(idle);
  });

  test("active repository jobs are the running and queued ones; a failed call gives null", () => {
    const answers = {
      "status=in_progress": "11\n", "status=queued": "12\n",
      "runs/11/jobs": "completed\nin_progress\nqueued\n", "runs/12/jobs": "queued\n",
    };
    const run = (command, args) => {
      const key = Object.keys(answers).find(part => args.join(" ").includes(part));
      return { status: 0, stdout: answers[key], stderr: "" };
    };
    expect(repositoryJobs("o/r", { run })).toBe(3);
    expect(repositoryJobs("o/r", { run: () => ({ status: 1, stdout: "", stderr: "offline" }) })).toBeNull();
  });
});

describe("splitting the work", () => {
  const ids = jobs => jobs.map(job => job.name);
  const covered = (jobs, kind) => jobs.flatMap(job => job[kind] || []);

  test("an empty selection is the full unit suite alone", () => {
    expect(ids(splitTrial(emptyPlan, weigh(60)))).toEqual(["unit"]);
  });

  test("package scripts share one job", () => {
    const jobs = splitTrial({ ...emptyPlan, checks: ["build", "check:credentials"] }, weigh(60));
    expect(ids(jobs)).toEqual(["unit", "checks"]);
    expect(jobs[1].checks).toEqual(["build", "check:credentials"]);
  });

  test.each([[1, 1, 0], [9, 0, 0], [30, 5, 1], [2, 1, 5], [0, 5, 0]])(
    "%i specs, %i stressed and %i scripts run exactly once in at most five jobs", (once, stressed, checks) => {
      const plan = { ...emptyPlan, checks: Array(checks).fill("build"), offlineSpecs: specs(once), stressedSpecs: specs(stressed, "n") };
      const jobs = splitTrial(plan, selection => 30 + selection.spec.length);
      expect(jobs.length).toBeLessThanOrEqual(5);
      expect(new Set(ids(jobs)).size).toBe(jobs.length);
      expect(jobs.filter(job => job.offlineSpecs).length).toBeLessThanOrEqual(3);
      expect(covered(jobs, "offlineSpecs").map(item => item.spec).sort()).toEqual(plan.offlineSpecs.map(item => item.spec).sort());
      expect(covered(jobs, "stressedSpecs").map(item => item.spec).sort()).toEqual(plan.stressedSpecs.map(item => item.spec).sort());
      for (const job of jobs) expect([job.unit, job.checks, job.offlineSpecs, job.stressedSpecs].filter(Boolean)).toHaveLength(1);
    });

  test("specs that fit beside the unit suite take one job; more of them are spread evenly", () => {
    expect(ids(splitTrial({ ...emptyPlan, offlineSpecs: specs(3) }, weigh(40)))).toEqual(["unit", "offline-1"]);
    const spread = splitTrial({ ...emptyPlan, offlineSpecs: specs(12) }, weigh(60));
    expect(ids(spread)).toEqual(["unit", "offline-1", "offline-2", "offline-3"]);
    expect(spread.slice(1).map(job => job.seconds)).toEqual([240, 240, 240]);
  });

  test("a spec weighs by its test cases", () => {
    expect(specSeconds("test('a', x);\n  test('b', y);")).toBe(trialTiming.specStart + 2 * trialTiming.specCase);
    expect(specSeconds("")).toBe(trialTiming.specStart + trialTiming.specCase);
  });
});

describe("refs on origin", () => {
  test("a ref names the branch and the staged tree", () => {
    expect(trialRef("claude/topic", tree)).toBe("trial/claude/topic-0123456789ab");
  });

  test("only refs of exactly the same branch are stale", () => {
    const own = [trialRef("claude/topic", tree), trialRef("claude/topic", tree.replaceAll("0", "f"))];
    const others = ["dev", "claude/topic", "claude/topic-0123456789ab", "trial/claude/topic", "trial/claude/topic-x",
      "trial/claude/topic-0123456789abc", trialRef("claude/topic-two", tree), trialRef("codex/topic", tree),
      trialRef("claude/topic-0123456789ab", tree), trialRef("x/claude/topic", tree), trialRef("claude.topic", tree)];
    expect(staleTrialRefs([...others, ...own], "claude/topic")).toEqual(own);
    expect(staleTrialRefs(others, "claude.topic")).toEqual([trialRef("claude.topic", tree)]);
  });
});

// A fake origin and Actions run. `answer` may override a call by returning a result.
// The run completes after a minute, and so do the jobs named in `running`; the others have
// completed from the start.
function fakeIo({ answer = () => undefined, onWait = () => {}, conclusion = "success", jobs = ["plan", "unit"], failing = [],
  cancelledJobs = [], running = [], artifacts = [] } = {}) {
  const calls = [];
  const io = {
    calls, lines: [], exits: [], clock: 0, refs: new Set(["trial/claude/topic-aaaaaaaaaaaa", "trial/claude/other-bbbbbbbbbbbb"]),
    signals: new EventEmitter(),
    log: line => io.lines.push(line),
    now: () => io.clock,
    exit: code => io.exits.push(code),
    wait: async ms => { io.clock += ms; await onWait(io); },
    run(command, args, options = {}) {
      const text = [command, ...args].join(" ");
      calls.push({ text, options });
      const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
      const custom = answer(text, io);
      if (custom) return custom;
      if (text.startsWith("git remote get-url")) return ok("https://github.com/owner/repo.git\n");
      if (text.startsWith("git merge-base")) return ok("base\n");
      if (text.startsWith("git ls-remote")) {
        const wanted = args.at(-1).replace("refs/heads/", "");
        return ok([...io.refs].filter(ref => wanted === "trial/*" || ref === wanted).map(ref => `trialcommit\trefs/heads/${ref}`).join("\n"));
      }
      if (text.startsWith("git commit-tree")) return ok("trialcommit\n");
      if (text.startsWith("git push")) {
        for (const arg of args) {
          if (arg.startsWith("trialcommit:refs/heads/")) io.refs.add(arg.split(":refs/heads/")[1]);
          else if (args.includes("--delete")) io.refs.delete(arg.replace("refs/heads/", ""));
        }
        return ok();
      }
      if (text.includes("/actions/runs?head_sha=trialcommit")) {
        return ok(JSON.stringify({ workflow_runs: [{ id: 77, path: ".github/workflows/trial.yml", status: "queued", conclusion: null, html_url: "https://example.invalid/77" }] }));
      }
      if (/\/actions\/runs\/77$/.test(text)) {
        const done = io.clock >= 60000;
        return ok(JSON.stringify({ id: 77, status: done ? "completed" : "in_progress", conclusion: done ? conclusion : null,
          path: ".github/workflows/trial.yml", head_branch: trialRef("claude/topic", tree), head_sha: "trialcommit",
          run_attempt: 1, html_url: "https://example.invalid/77" }));
      }
      if (text.includes("/actions/runs/77/jobs")) {
        return ok(JSON.stringify({ jobs: jobs.map((name, index) => {
          if (running.includes(name) && io.clock < 60000) return { id: 100 + index, name, status: "in_progress", conclusion: null, steps: [] };
          const result = cancelledJobs.includes(name) ? "cancelled" : failing.includes(name) ? "failure" : "success";
          return { id: 100 + index, name, status: "completed", conclusion: result, steps: [{ name: "Run", conclusion: result }] };
        }) }));
      }
      if (text.includes("/annotations")) {
        return ok(JSON.stringify([
          { annotation_level: "failure", title: "tests/unit/a.test.js > adds up", message: "AssertionError: expected 1 to be 2\n  at line 3" },
          { annotation_level: "failure", title: "[offline] › b.offline.spec.js:4:1 › opens", message: "  1) [offline] › b.offline.spec.js:4:1 › opens \n    Error: element(s) not found\n" },
          { annotation_level: "failure", title: "", message: "Process completed with exit code 1." },
          { annotation_level: "warning", title: "w", message: "noise" }]));
      }
      if (text.includes("/actions/runs/77/artifacts")) return ok(JSON.stringify({ artifacts: artifacts.map(name => ({ name })) }));
      if (text.startsWith("gh run cancel")) return ok();
      throw new Error(`Unexpected call: ${text}`);
    },
  };
  return io;
}
const trialRefs = io => [...io.refs].filter(ref => ref.startsWith("trial/claude/topic-"));
const jobsOf = (...names) => names.map(name => ({ name, seconds: 60 }));

describe("running on GitHub", () => {
  test("a green run returns its id and URL, and leaves only other branches' refs", async () => {
    const io = fakeIo();
    const result = await runTrial("root", emptyPlan, jobsOf("unit"), io);
    expect(result).toEqual({ runId: 77, url: "https://example.invalid/77" });
    expect([...io.refs]).toEqual(["trial/claude/other-bbbbbbbbbbbb"]);
    expect(io.calls.filter(call => call.text.startsWith("git push") && call.text.includes("--delete")).map(call => call.text)).toEqual([
      "git push --no-follow-tags origin --delete refs/heads/trial/claude/topic-aaaaaaaaaaaa",
      "git push --no-follow-tags origin --delete refs/heads/trial/claude/topic-0123456789ab"]);
    expect(io.signals.eventNames()).toEqual([]);
  });

  test("the pushed commit is the staged tree on the published base, with a neutral author and the plan as its message", async () => {
    const io = fakeIo();
    const plan = { ...emptyPlan, checks: ["build"], offlineSpecs: specs(1) };
    await runTrial("root", plan, jobsOf("unit"), io);
    const { text, options } = io.calls.find(call => call.text.startsWith("git commit-tree"));
    expect(text).toBe(`git commit-tree ${tree} -p base -F -`);
    expect(JSON.parse(options.input)).toEqual({ version: 1, ...plan });
    expect(options.input).toBe(trialMessage(plan));
    for (const role of ["AUTHOR", "COMMITTER"]) {
      expect(options.env[`GIT_${role}_NAME`]).toBe("Trial run");
      expect(options.env[`GIT_${role}_EMAIL`]).toMatch(/\.invalid$/);
      expect(options.env[`GIT_${role}_DATE`]).toMatch(/^\d+ \+0000$/);
    }
  });

  test("a stress run stopped at its time limit is named before the job's other failures", async () => {
    const failed = index => ({ annotation_level: "failure", title: `case ${index}`, message: "Error: timed out" });
    const io = fakeIo({ conclusion: "failure", jobs: ["plan", "stress-1"], failing: ["stress-1"], answer: text => text.includes("/annotations") &&
      { status: 0, stderr: "", stdout: JSON.stringify([...Array.from({ length: 12 }, (_, index) => failed(index)),
        { annotation_level: "failure", title: "", message: "Time limit reached (45 min): a.offline.spec.js was stopped." }]) } });
    const error = await runTrial("root", emptyPlan, jobsOf("stress-1"), io).catch(caught => caught);
    expect(error.message.split("\n")[1]).toBe("  stress-1: Time limit reached (45 min): a.offline.spec.js was stopped.");
  });

  test("a red run names the failed test with its first error and the log command, and deletes the ref", async () => {
    const io = fakeIo({ conclusion: "failure", jobs: ["plan", "unit", "checks"], failing: ["unit"] });
    const error = await runTrial("root", emptyPlan, jobsOf("unit", "checks"), io).catch(caught => caught);
    expect(error).not.toBeInstanceOf(TrialUnavailable);
    expect(error.message).toContain("unit: tests/unit/a.test.js > adds up - AssertionError: expected 1 to be 2");
    expect(error.message).toContain("unit: [offline] › b.offline.spec.js:4:1 › opens - Error: element(s) not found");
    expect(error.message).not.toContain("exit code 1");
    expect(error.message).toContain("gh run view 77 --repo owner/repo --log-failed");
    expect(trialRefs(io)).toEqual([]);
  });

  test("a green run that lacks an expected job is not a pass", async () => {
    const io = fakeIo({ jobs: ["plan", "unit"] });
    await expect(runTrial("root", emptyPlan, jobsOf("unit", "offline-1"), io)).rejects.toThrow("offline-1: did not run");
    expect(trialRefs(io)).toEqual([]);
  });

  test("a ref that a newer trial of the same tree has pushed again stays", async () => {
    const ref = trialRef("claude/topic", tree);
    const io = fakeIo({ conclusion: "cancelled", answer: text => text.startsWith("git ls-remote") && text.endsWith(ref)
      ? { status: 0, stdout: `newer\trefs/heads/${ref}`, stderr: "" } : undefined });
    await expect(runTrial("root", emptyPlan, jobsOf("unit"), io)).rejects.toThrow("replaces an older one");
    expect(trialRefs(io)).toEqual([ref]);
    expect(io.lines.join("\n")).not.toContain("Could not delete");
  });

  test("the wait ends at its deadline, cancels the run and deletes the ref", async () => {
    const io = fakeIo({ answer: text => /\/runs\/77$/.test(text) && { status: 0, stdout: '{"id":77,"status":"in_progress"}', stderr: "" } });
    await expect(runTrial("root", emptyPlan, jobsOf("unit"), io)).rejects.toThrow("did not finish within");
    expect(io.clock).toBeLessThanOrEqual(trialTiming.deadlineMs + trialTiming.pollMs);
    expect(io.calls.some(call => call.text === "gh run cancel 77 --repo owner/repo")).toBe(true);
    expect(trialRefs(io)).toEqual([]);
  });

  test("a few failed polls are retried", async () => {
    let failures = 3;
    const io = fakeIo({ answer: text => /\/runs\/77$/.test(text) && failures-- > 0 ? { status: 1, stdout: "", stderr: "timeout" } : undefined });
    await expect(runTrial("root", emptyPlan, jobsOf("unit"), io)).resolves.toEqual(expect.objectContaining({ runId: 77 }));
  });

  test.each([
    ["the listing", text => text.startsWith("git ls-remote")],
    ["the push", text => text.startsWith("git push") && !text.includes("--delete")],
    ["the start of a run", text => text.includes("head_sha=")],
  ])("GitHub counts as unavailable when %s fails, and no ref stays", async (_, matches) => {
    const io = fakeIo({ answer: text => matches(text) ? { status: 1, stdout: "", stderr: "could not resolve host" } : undefined });
    io.refs.delete("trial/claude/topic-aaaaaaaaaaaa");
    await expect(runTrial("root", emptyPlan, jobsOf("unit"), io)).rejects.toBeInstanceOf(TrialUnavailable);
    expect(trialRefs(io)).toEqual([]);
  });

  test.each([["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]])("%s cancels the run, deletes the ref and exits", async (signal, code) => {
    const io = fakeIo({ onWait: current => new Promise(() => current.signals.emit(signal)) });
    runTrial("root", emptyPlan, jobsOf("unit"), io);
    await vi.waitFor(() => expect(io.exits).toEqual([code]));
    expect(io.calls.some(call => call.text === "gh run cancel 77 --repo owner/repo")).toBe(true);
    expect([...io.refs]).toEqual(["trial/claude/other-bbbbbbbbbbbb"]);
  });
});

describe("a job that fails while others run", () => {
  const names = ["plan", "unit", "offline-1", "stress-1"];
  const early = { conclusion: "failure", jobs: names, failing: ["offline-1"], running: ["unit", "stress-1"] };
  const expected = jobsOf("unit", "offline-1", "stress-1");
  const failureOf = io => runTrial("root", emptyPlan, expected, io).then(() => null, caught => caught);
  const cancelled = io => io.calls.some(call => call.text.startsWith("gh run cancel"));

  test("ends the wait at once, naming the failure, the running jobs and how to collect them", async () => {
    const io = fakeIo({ ...early, artifacts: ["trial-offline-1-attempt-1"] });
    const error = await failureOf(io);
    expect(io.clock).toBe(trialTiming.pollMs);
    expect(error).not.toBeInstanceOf(TrialUnavailable);
    expect(error.message).toContain("offline-1: tests/unit/a.test.js > adds up - AssertionError: expected 1 to be 2");
    expect(error.message).toContain("Still running: unit, stress-1.");
    expect(error.message).not.toContain("did not run");
    expect(error.message).not.toContain("--log-failed");
    expect(error.message).toContain("gh api --allow-escape-sequences repos/owner/repo/actions/jobs/102/logs");
    expect(error.message).toContain("gh run download 77 --repo owner/repo -n trial-offline-1-attempt-1");
    expect(error.message).toContain("yarn verify:commit --collect 77");
    expect(error.message).toContain("cancels the jobs still running");
    expect(error.message).toContain("A local run does neither: collect this one then.");
  });

  test("leaves the run going and its ref on origin", async () => {
    const io = fakeIo(early);
    const error = await failureOf(io);
    expect(error.message).not.toContain("gh run download");
    expect(cancelled(io)).toBe(false);
    expect(trialRefs(io)).toEqual([trialRef("claude/topic", tree)]);
    expect(io.signals.eventNames()).toEqual([]);
  });

  test("a new trial then removes the ref it left", async () => {
    const first = fakeIo(early);
    await failureOf(first);
    const second = fakeIo();
    second.refs = first.refs;
    await runTrial("root", { ...emptyPlan, tree: tree.replaceAll("0", "f") }, jobsOf("unit"), second);
    expect(trialRefs(second)).toEqual([]);
  });

  test("as the last job it is reported with the whole run, which is cleaned up", async () => {
    const io = fakeIo({ conclusion: "failure", jobs: names, failing: ["offline-1"] });
    const error = await failureOf(io);
    expect(io.clock).toBeGreaterThanOrEqual(60000);
    expect(error.message).toContain("gh run view 77 --repo owner/repo --log-failed");
    expect(error.message).not.toContain("--collect");
    expect(trialRefs(io)).toEqual([]);
  });

  test("a cancelled job is not one: the run is reported whole, as replaced by a newer trial", async () => {
    const io = fakeIo({ conclusion: "cancelled", jobs: names, cancelledJobs: ["unit"], running: ["stress-1"] });
    const error = await failureOf(io);
    expect(io.clock).toBeGreaterThanOrEqual(60000);
    expect(error.message).toContain("a newer trial of the same branch replaces an older one");
    expect(error.message).not.toContain("--collect");
  });

  test("a failed jobs query does not end the wait", async () => {
    let failures = 1;
    const io = fakeIo({ ...early, answer: text => text.includes("/77/jobs") && failures-- > 0 ? { status: 1, stdout: "", stderr: "timeout" } : undefined });
    const error = await failureOf(io);
    expect(io.clock).toBe(2 * trialTiming.pollMs);
    expect(error.message).toContain("--collect 77");
  });
});

describe("collecting a trial run", () => {
  const ref = trialRef("claude/topic", tree);
  const collecting = options => {
    const io = fakeIo({ conclusion: "failure", jobs: ["plan", "unit", "stress-1", "rest"], ...options });
    io.refs.add(ref);
    return io;
  };
  const changesNothing = io => expect(io.calls.filter(call => /^git push|^gh run cancel/.test(call.text))).toEqual([]);

  test("waits for the run, reports every failed job and deletes its ref", async () => {
    const io = collecting({ failing: ["unit", "stress-1"], running: ["stress-1"] });
    const error = await collectTrial("root", "77", io).catch(caught => caught);
    expect(io.clock).toBeGreaterThanOrEqual(60000);
    expect(error.message).toContain("unit: tests/unit/a.test.js > adds up");
    expect(error.message).toContain("stress-1: [offline]");
    expect(error.message).toContain("gh run view 77 --repo owner/repo --log-failed");
    expect(trialRefs(io)).toEqual(["trial/claude/topic-aaaaaaaaaaaa"]);
  });

  test("a run that passed is only announced: collecting makes no receipt", async () => {
    const io = collecting({ conclusion: "success" });
    await expect(collectTrial("root", "77", io)).resolves.toBeUndefined();
    expect(io.lines.join("\n")).toContain("No validation receipt was saved");
    expect(trialRefs(io)).not.toContain(ref);
  });

  test.each([
    ["a malformed id", "77/jobs", {}, "numeric id"],
    ["no id", undefined, {}, "numeric id"],
    ["an id this repository does not have", "78", { answer: text => /\/runs\/78$/.test(text) && { status: 1, stdout: "", stderr: "HTTP 404" } }, "no run 78"],
    ["a run of another workflow", "77", { answer: text => /\/runs\/77$/.test(text) && { status: 0, stderr: "",
      stdout: JSON.stringify({ id: 77, status: "completed", path: ".github/workflows/test.yml", head_branch: "trial/x" }) } }, "not a trial run"],
    ["a run of a branch outside trial/", "77", { answer: text => /\/runs\/77$/.test(text) && { status: 0, stderr: "",
      stdout: JSON.stringify({ id: 77, status: "completed", path: ".github/workflows/trial.yml", head_branch: "dev" }) } }, "not a trial run"],
  ])("refuses %s", async (_, id, options, message) => {
    const io = collecting(options);
    await expect(collectTrial("root", id, io)).rejects.toThrow(message);
    changesNothing(io);
  });

  test("keeps a ref that a newer trial has pushed under the same name", async () => {
    const io = collecting({ answer: text => text.startsWith("git ls-remote") && { status: 0, stdout: `newer\trefs/heads/${ref}`, stderr: "" } });
    await collectTrial("root", "77", io).catch(() => {});
    changesNothing(io);
  });

  test("a jobs list GitHub does not give leaves the ref for another try", async () => {
    const io = collecting({ answer: text => text.includes("/77/jobs") && { status: 1, stdout: "", stderr: "timeout" } });
    await expect(collectTrial("root", "77", io)).rejects.toThrow("--collect 77");
    changesNothing(io);
  });
});

// The workflow is static text; what it may do and how it treats the pushed commit is fixed here.
describe("trial.yml", () => {
  const read = file => fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", file), "utf8");
  const yaml = read("trial.yml");
  const job = name => yaml.split(/^ {2}(?=[a-z-]+:\n)/m).find(part => part.startsWith(`${name}:\n`));

  test("only a pushed trial ref starts it, with read access to the code and no secrets", () => {
    expect(yaml.slice(yaml.indexOf("\non:"), yaml.indexOf("\npermissions:")).replace(/^ *#.*\n/gm, "").trim())
      .toBe('on:\n  push:\n    branches: ["trial/**"]');
    expect(yaml).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(yaml.match(/permissions:/g)).toHaveLength(1);
    expect(yaml).not.toContain("secrets.");
  });

  test("a new trial of a branch cancels its older run", () => {
    expect(yaml).toMatch(/\nconcurrency:\n {2}group: trial-\$\{\{ fromJSON\(github\.event\.head_commit\.message\)\.slug \}\}\n {2}cancel-in-progress: true\n/);
  });

  test("no expression is written into a shell line", () => {
    const shell = yaml.split("\n").filter((line, index, lines) => {
      const indent = text => text.search(/\S/);
      if (/^\s*(- )?run:/.test(line)) return true;
      let above = index - 1;
      while (above >= 0 && (lines[above].trim() === "" || indent(lines[above]) >= indent(line))) above--;
      return above >= 0 && /run: \|/.test(lines[above]);
    });
    expect(shell.length).toBeGreaterThan(4);
    expect(shell.filter(line => line.includes("${{"))).toEqual([]);
  });

  test("the unit job and the containers match PR CI", () => {
    const test = read("test.yml");
    const options = text => text.match(/container:\n\s+image: \S+?:v\$\{\{ needs\.[\w-]+\.outputs\.version \}\}-noble\n\s+options: .*/)?.[0].replace(/needs\.[\w-]+/, "needs.x");
    const unit = test.slice(test.indexOf("  test-unit:\n"), test.indexOf("  test-integration-and-workers:\n"));
    const offline = test.slice(test.indexOf("  test-e2e-offline-shard:\n"));
    expect(options(job("unit"))).toBe(options(unit));
    expect(options(job("rest"))).toBe(options(offline));
    expect(job("unit")).toContain("yarn test:unit");
    expect(job("rest")).toContain("uses: ./.github/actions/setup-e2e");
  });

  test("every job reports: no fail-fast, and an empty selection skips the job by an explicit condition", () => {
    expect(job("rest")).toContain("fail-fast: false");
    expect(job("rest")).toContain("if: needs.plan.outputs.jobs != '[]'");
    expect(job("rest")).toContain("name: ${{ matrix.job.name }}");
    expect(yaml).not.toContain("continue-on-error");
    for (const name of ["plan", "unit", "rest"]) expect(job(name)).toMatch(/timeout-minutes: (\d+|\$\{\{ .*\d+ \}\})/);
  });

  test("a stress job outlasts the limits of its specs, and the entry outlasts the job", () => {
    const [, stress] = job("rest").match(/timeout-minutes: \$\{\{ matrix\.job\.stressedSpecs && (\d+) \|\| \d+ \}\}/) || [];
    // Every capped spec at its floor, and the job's own setup.
    expect(Number(stress)).toBeGreaterThanOrEqual(specStress.maxSpecs * specStress.timeoutMinutes + 10);
    expect(trialTiming.deadlineMs).toBeGreaterThan(Number(stress) * 60_000);
  });
});
