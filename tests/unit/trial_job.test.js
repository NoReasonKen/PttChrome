// The workflow side of a trial run (scripts/trial-job.mjs): the pushed plan is untrusted
// text, and a job must fail when anything in it fails or when no test ran.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readPlan, runJob, runSpec } from "../../scripts/trial-job.mjs";
import { trialMessage } from "../../scripts/trial-run.mjs";
import { failureLimitMinutes, specStress, StepFailed } from "../../scripts/verify-commit.mjs";

const tree = "0123456789abcdef0123456789abcdef01234567";
const lights = { project: "offline", spec: "tests/e2e/offline/lights_on.offline.spec.js" };
const poll = { project: "offline-mobile", spec: "tests/e2e/offline/mobile_poll.offline.spec.js" };
const plan = { slug: "claude/topic", tree, checks: ["build"], offlineSpecs: [lights], stressedSpecs: [poll] };
let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "trial-job-"));
  fs.mkdirSync(path.join(root, "tests/e2e/offline"), { recursive: true });
  for (const { spec } of [lights, poll]) fs.writeFileSync(path.join(root, spec), "");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { build: "x", "test:e2e": "x", "record:cassette": "x" } }));
  execFileSync("git", ["init", "-q"], { cwd: root });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test("the plan written by the local side is read back", () => {
  expect(readPlan(root, trialMessage(plan), tree)).toEqual({ version: 1, ...plan });
});

test.each([
  ["another tree", { tree: tree.replace("0", "f") }],
  ["a live test script", { checks: ["test:e2e"] }],
  ["a recording", { checks: ["record:cassette"] }],
  ["shell text as a check", { checks: ["build;id"] }],
  ["a missing list", { checks: undefined }],
  ["a live project", { offlineSpecs: [{ ...lights, project: "live" }] }],
  ["a path outside the offline specs", { stressedSpecs: [{ ...lights, spec: "tests/e2e/offline/../x.offline.spec.js" }] }],
  ["a spec that does not exist", { offlineSpecs: [{ ...lights, spec: "tests/e2e/offline/none.offline.spec.js" }] }],
])("a plan with %s is rejected", (_, change) => {
  expect(() => readPlan(root, trialMessage({ ...plan, ...change }), tree)).toThrow();
});

// Runs a job whose package scripts fail with `error`.
function failingChecks(job, error) {
  const ran = [];
  const log = [];
  const run = () => runJob(root, job, {
    log: line => log.push(line),
    check: (_, name) => { ran.push(name); throw error; },
    spec: (_, selection, stress) => ran.push([selection.spec, stress]),
  });
  return { ran, log, run };
}

test("a job runs every item after a failure, and names each failed one", () => {
  const { ran, log, run } = failingChecks({ ...plan, checks: ["check:lint"] }, new StepFailed("broken\nsecond line"));
  expect(run()).toEqual(["check:lint"]);
  expect(ran).toEqual(["check:lint", [lights.spec, null], [poll.spec, specStress]]);
  expect(log).toContain("::error::check:lint: broken%0Asecond line");
});

test("a job is not cut short by the local time limit after a failure", () => {
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  try {
    const ran = [];
    const failed = runJob(root, { offlineSpecs: [lights, poll], stressedSpecs: [lights] }, {
      log: () => {},
      spec: (_, selection) => {
        ran.push(selection.spec);
        clock += 10 * failureLimitMinutes * 60_000;
        throw new StepFailed("broken");
      },
    });
    expect(ran).toEqual([lights.spec, poll.spec, lights.spec]);
    expect(failed).toHaveLength(3);
  } finally { vi.restoreAllMocks(); }
});

test("a job skips the browser items, by name, once the app does not build", () => {
  const { ran, log, run } = failingChecks({ checks: ["build", "test:e2e:usage"] }, new StepFailed("broken"));
  expect(run()).toEqual(["build"]);
  expect(ran).toEqual(["build"]);
  expect(log).toContain("::error::test:e2e:usage: skipped, because the app does not build");
});

test("a job stops at an error that is no test result", () => {
  const { ran, log, run } = failingChecks(plan, new Error("yarn is missing"));
  expect(run).toThrow("yarn is missing");
  expect(ran).toEqual(["build"]);
  expect(log).toContain("::error::build: yarn is missing");
});

test("a job without anything to run fails", () => {
  expect(() => runJob(root, { name: "offline-1", offlineSpecs: [] })).toThrow("nothing to run");
});

describe("a spec run", () => {
  // Stands in for Playwright: writes the JSON report it was asked for.
  const playwright = (stats, status = 0) => vi.fn((_command, args, options) => {
    if (args.includes("--list")) return { status: 0, stdout: "Total: 3 tests in 1 file\n" };
    if (args.includes("test") && stats) fs.writeFileSync(options.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify({ stats }));
    return { status: args.includes("test") ? status : 0 };
  });

  test("passes when its tests ran, with failures reported as annotations", () => {
    const spawn = playwright({ expected: 2, skipped: 1 });
    expect(() => runSpec(root, lights, null, spawn)).not.toThrow();
    const args = spawn.mock.calls.find(([, list]) => list.includes("test"))[1];
    expect(args).toEqual(expect.arrayContaining(["--project=offline", "--retries=0", "--reporter=list,github,json"]));
  });

  test("fails when every test was skipped, when it wrote no report, and when Playwright failed", () => {
    expect(() => runSpec(root, lights, null, playwright({ expected: 0, skipped: 3 }))).toThrow("Only 0 tests ran");
    expect(() => runSpec(root, lights, null, playwright(null))).toThrow();
    expect(() => runSpec(root, lights, null, playwright({ expected: 1, unexpected: 1 }, 1))).toThrow("exit 1");
  });

  test("a stress run stopped at its time limit is annotated once", () => {
    const ran = [];
    const log = [];
    const stopped = announced => Object.assign(new StepFailed("Time limit reached (45 min): stopped."), { timeLimit: true, announced });
    for (const announced of [true, false]) {
      runJob(root, { stressedSpecs: [poll] }, {
        log: line => log.push(line), spec: (_, selection) => { ran.push(selection.spec); throw stopped(announced); },
      });
    }
    // Once for the run that the reporter did not see stop; the other one it annotated itself.
    expect(ran).toHaveLength(2);
    expect(log.filter(line => line.startsWith("::error::"))).toHaveLength(1);
  });

  test("a stress run is pinned and repeated as it is locally", () => {
    const spawn = playwright({ expected: 3 });
    runSpec(root, poll, specStress, spawn);
    const [command, args] = spawn.mock.calls.find(([, list]) => list.includes("test") && !list.includes("--list"));
    expect(command).toBe("taskset");
    expect(args).toEqual(expect.arrayContaining(["-c", specStress.cpu, "--workers=4", "--repeat-each=3", "--retries=0"]));
    expect(() => runSpec(root, poll, specStress, playwright({ expected: 2 }))).toThrow("Only 2 tests ran");
  });
});
