// deploy.yml deploys a dev push without testing it again when a PR already passed PR Test on
// the same content (scripts/tested-tree.mjs). Two halves: the script answers yes only on
// complete evidence, and the workflow lets nothing but that yes stand in for the tests.
import fs from "node:fs";
import path from "node:path";
import { testedTree } from "../../scripts/tested-tree.mjs";
import { pickFailures, runMark } from "../../scripts/ci-status.mjs";

const REPO = "owner/repo";
const SHA = "a".repeat(40);
const HEAD = "b".repeat(40);
const OTHER_HEAD = "c".repeat(40);
const TREE = "1".repeat(40);

const pr = (over = {}) => ({
  number: 7,
  merged_at: "2026-12-23T10:00:00Z",
  merge_commit_sha: SHA,
  base: { ref: "dev", repo: { full_name: REPO } },
  head: { sha: HEAD },
  ...over,
});
const run = (over = {}) => ({
  id: 70,
  run_number: 5,
  path: ".github/workflows/pr.yml",
  event: "pull_request",
  head_sha: HEAD,
  status: "completed",
  conclusion: "success",
  html_url: "https://example.invalid/70",
  ...over,
});
const commit = (tree) => ({ commit: { tree: { sha: tree } } });

// Answers the script's requests from `pulls`, `trees` (by commit) and `runs` (by head).
function ask({ pulls = [pr()], trees = {}, runs = {}, event = "push", fail } = {}) {
  const tree = { [SHA]: TREE, [HEAD]: TREE, [OTHER_HEAD]: TREE, ...trees };
  const byHead = { [HEAD]: [run()], ...runs };
  const calls = [];
  const api = (url) => {
    calls.push(url);
    if (fail?.test(url)) throw new Error("HTTP 502");
    const pullsOf = /^repos\/owner\/repo\/commits\/(\w+)\/pulls\b/.exec(url);
    if (pullsOf) return pullsOf[1] === SHA ? pulls : [];
    const commitOf = /^repos\/owner\/repo\/commits\/(\w+)$/.exec(url);
    if (commitOf) return tree[commitOf[1]] === undefined ? {} : commit(tree[commitOf[1]]);
    const runsOf = /^repos\/owner\/repo\/actions\/workflows\/pr\.yml\/runs\?.*\bhead_sha=(\w+)/.exec(url);
    if (runsOf) return { workflow_runs: byHead[runsOf[1]] };
    throw new Error(`Unexpected request: ${url}`);
  };
  return { ...testedTree({ event, repo: REPO, sha: SHA, api }), calls };
}

describe("tested-tree.mjs: yes", () => {
  test("a merged PR whose head has this tree and passed PR Test; the reason names the PR and the run", () => {
    const { passed, reason } = ask();
    expect(passed).toBe(true);
    expect(reason).toContain("PR #7");
    expect(reason).toContain("https://example.invalid/70");
    expect(reason).not.toContain("\n");
  });

  test("the latest run decides, wherever it is in the list", () => {
    const old = run({ id: 60, run_number: 4, conclusion: "failure" });
    expect(ask({ runs: { [HEAD]: [old, run()] } }).passed).toBe(true);
    expect(ask({ runs: { [HEAD]: [run(), old] } }).passed).toBe(true);
  });

  test("PRs that only contain the commit do not count against the one it merged", () => {
    const open = pr({ number: 8, merged_at: null, head: { sha: OTHER_HEAD } });
    const later = pr({ number: 9, merge_commit_sha: OTHER_HEAD, head: { sha: OTHER_HEAD } });
    expect(ask({ pulls: [open, later, pr()] }).passed).toBe(true);
  });
});

describe("tested-tree.mjs: no", () => {
  const cases = {
    "a manual run, without asking GitHub": { event: "workflow_dispatch", fail: /./ },
    "no linked PR (a direct push)": { pulls: [] },
    "an answer that is not a list of PRs": { pulls: { message: "?" } },
    "a PR that is not merged": { pulls: [pr({ merged_at: null })] },
    "a PR merged as another commit": { pulls: [pr({ merge_commit_sha: OTHER_HEAD })] },
    "a PR into another branch": { pulls: [pr({ base: { ref: "main", repo: { full_name: REPO } } })] },
    "a PR of another repository": { pulls: [pr({ base: { ref: "dev", repo: { full_name: "upstream/repo" } } })] },
    "a PR without a head": { pulls: [pr({ head: null })] },
    "a PR head with another tree": { trees: { [HEAD]: "2".repeat(40) } },
    "trees GitHub does not give": { trees: { [SHA]: undefined, [HEAD]: undefined } },
    "no PR Test run": { runs: { [HEAD]: [] } },
    "a missing run list": { runs: { [HEAD]: undefined } },
    "a failed run": { runs: { [HEAD]: [run({ conclusion: "failure" })] } },
    "a cancelled run": { runs: { [HEAD]: [run({ conclusion: "cancelled" })] } },
    "a skipped run": { runs: { [HEAD]: [run({ conclusion: "skipped" })] } },
    "a run being rerun": { runs: { [HEAD]: [run({ status: "in_progress", conclusion: null })] } },
    "an older success with a later failure": {
      runs: { [HEAD]: [run(), run({ id: 80, run_number: 6, conclusion: "failure" })] },
    },
    "an older success with a later run still going": {
      runs: { [HEAD]: [run({ id: 80, run_number: 6, status: "queued", conclusion: null }), run()] },
    },
    "a run of another workflow": { runs: { [HEAD]: [run({ path: ".github/workflows/trial.yml" })] } },
    "a run of another event": { runs: { [HEAD]: [run({ event: "push" })] } },
    "a run of another commit": { runs: { [HEAD]: [run({ head_sha: OTHER_HEAD })] } },
    "two merged PRs, one with another tree": {
      pulls: [pr(), pr({ number: 8, head: { sha: OTHER_HEAD } })],
      trees: { [OTHER_HEAD]: "2".repeat(40) },
      runs: { [OTHER_HEAD]: [run({ head_sha: OTHER_HEAD })] },
    },
    "two merged PRs, one that failed": {
      pulls: [pr(), pr({ number: 8, head: { sha: OTHER_HEAD } })],
      runs: { [OTHER_HEAD]: [run({ head_sha: OTHER_HEAD, conclusion: "failure" })] },
    },
    "an error looking up the PR": { fail: /\/pulls/ },
    "an error reading a tree": { fail: new RegExp(`commits/${HEAD}$`) },
    "an error reading the runs": { fail: /\/runs\?/ },
  };
  test.each(Object.entries(cases))("%s", (_, input) => {
    const { passed, reason, calls } = ask(input);
    expect(passed).toBe(false);
    expect(reason).toMatch(/^\S[^\n]+$/);
    if (input.event) expect(calls).toEqual([]);
  });
});

// ---- The workflow ----

const yaml = fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", "deploy.yml"), "utf8");
const job = (name) => yaml.split(/^ {2}(?=[a-z-]+:\n)/m).find((part) => part.startsWith(`${name}:\n`));
const needsOf = (name) => /^ {4}needs: \[?([^\]\n]*)\]?$/m.exec(job(name))?.[1].split(",").map((s) => s.trim()) ?? [];

// Whether GitHub would start the job, given each needed job's { result, outputs }. An `if`
// without a status function also requires every needed job to have succeeded.
function starts(name, needs, { cancelled = false } = {}) {
  const block = /^ {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/m.exec(job(name));
  const text = (block?.[1] ?? block?.[2] ?? "success()").replace(/^\s*\$\{\{|\}\}\s*$/g, "").trim();
  const scoped = Object.fromEntries(needsOf(name).map((need) => [need, needs[need]]));
  const success = () => !cancelled && Object.values(scoped).every((need) => need.result === "success");
  const evaluate = new Function("needs", "cancelled", "always", "success", `return Boolean(${text});`);
  const implicit = /\b(?:cancelled|always|success|failure)\(\)/.test(text) || success();
  return implicit && evaluate(scoped, () => cancelled, () => true, success);
}

const RESULTS = ["success", "failure", "cancelled", "skipped"];
const answered = (result, passed) => ({ result, outputs: passed === undefined ? {} : { passed } });
const yes = answered("success", "true");
const no = answered("success", "false");

describe("deploy.yml: only a yes replaces the tests", () => {
  test("the tests are skipped on a yes, and run on a no, on no answer and when the check itself failed", () => {
    expect(starts("test", { tested: yes })).toBe(false);
    expect(starts("test", { tested: no })).toBe(true);
    for (const result of RESULTS) expect(starts("test", { tested: answered(result) }), result).toBe(true);
    expect(starts("test", { tested: no }, { cancelled: true })).toBe(false);
  });

  test("deploy needs a successful build, and tests that passed or were skipped because of a yes", () => {
    const wrong = [];
    let deployed = 0;
    for (const tested of [yes, no, ...RESULTS.map((result) => answered(result))]) {
      for (const test of RESULTS) {
        for (const build of RESULTS) {
          const expected = build === "success" && (test === "success" || (test === "skipped" && tested === yes));
          const needs = { tested, test: { result: test }, build: { result: build } };
          if (starts("deploy", needs) !== expected) wrong.push(JSON.stringify(needs));
          if (starts("deploy", needs, { cancelled: true })) wrong.push(`cancelled: ${JSON.stringify(needs)}`);
          deployed += expected;
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(deployed).toBe(7);
  });

  test("the check always runs, so that a manual run gets a no rather than a skipped check", () => {
    expect(needsOf("tested")).toEqual([]);
    expect(job("tested")).not.toMatch(/^ {4}if:/m);
  });

  test("a check that breaks neither fails the run nor blocks the tests", () => {
    expect(job("tested")).toMatch(/^ {4}continue-on-error: true$/m);
    expect(job("tested")).toMatch(/^ {4}timeout-minutes: \d$/m);
  });

  test("the check only reads, and its output is the script's answer", () => {
    const permissions = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(job("tested"))[1];
    expect(permissions.trim().split(/\s*\n\s*/).sort()).toEqual(["actions: read", "contents: read", "pull-requests: read"]);
    expect(job("tested")).toMatch(/^ {6}passed: \$\{\{ steps\.tree\.outputs\.passed \}\}$/m);
    expect(job("tested")).toMatch(/- id: tree\n(?: {8}.*\n)*? {8}run: node scripts\/tested-tree\.mjs\n/);
  });
});

describe("ci-status.mjs on a run without its tests", () => {
  test("a skipped test job is no failure, and a failed deployment still is", () => {
    const done = (name, conclusion) => ({ id: name, name, status: "completed", conclusion, steps: [] });
    const jobs = [done("tested", "success"), done("test", "skipped"), done("build", "success")];
    expect(pickFailures([...jobs, done("deploy", "success")])).toEqual([]);
    expect(pickFailures([...jobs, done("deploy", "failure")]).map((failure) => failure.name)).toEqual(["deploy"]);
    expect(runMark({ status: "completed", conclusion: "success" }).trim()).toBe("OK");
  });
});
