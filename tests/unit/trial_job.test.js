// The workflow side of a trial run (scripts/trial-job.mjs): the pushed plan is untrusted
// text, and a job must fail when anything in it fails or when no test ran.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readPlan, runJob, runSpec } from "../../scripts/trial-job.mjs";
import { trialMessage } from "../../scripts/trial-run.mjs";
import { specStress } from "../../scripts/verify-commit.mjs";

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

test("a job runs every item after a failure, and names each failed one", () => {
  const ran = [];
  const log = [];
  const failed = runJob(root, plan, {
    log: line => log.push(line),
    check: (_, name) => { ran.push(name); throw new Error("broken\nsecond line"); },
    spec: (_, selection, stress) => ran.push([selection.spec, stress]),
  });
  expect(ran).toEqual(["build", [lights.spec, null], [poll.spec, specStress]]);
  expect(failed).toEqual(["build"]);
  expect(log).toContain("::error::build: broken%0Asecond line");
});

test("a job without anything to run fails", () => {
  expect(() => runJob(root, { name: "offline-1", offlineSpecs: [] })).toThrow("nothing to run");
});

describe("a spec run", () => {
  // Stands in for Playwright: writes the JSON report it was asked for.
  const playwright = (stats, status = 0) => vi.fn((_command, args, options) => {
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

  test("a stress run is pinned and repeated as it is locally", () => {
    const spawn = playwright({ expected: 3 });
    runSpec(root, poll, specStress, spawn);
    const [command, args] = spawn.mock.calls.find(([, list]) => list.includes("test"));
    expect(command).toBe("taskset");
    expect(args).toEqual(expect.arrayContaining(["-c", specStress.cpu, "--workers=4", "--repeat-each=3", "--retries=0"]));
    expect(() => runSpec(root, poll, specStress, playwright({ expected: 2 }))).toThrow("Only 2 tests ran");
  });
});
