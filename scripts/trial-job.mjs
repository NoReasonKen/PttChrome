// The workflow side of a trial run (.github/workflows/trial.yml, docs/local-validation.md).
//   node scripts/trial-job.mjs plan >> "$GITHUB_OUTPUT"   validate the pushed plan and split it
//   JOB=<job from the plan> node scripts/trial-job.mjs run
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { specWeights, splitTrial } from "./trial-run.mjs";
import { assertChecks, assertOfflineSpecs, assertPassed, runOfflineSpec, runSteps, specStress, StepFailed, validationSteps } from "./verify-commit.mjs";

// The plan comes from a commit message: only what verify:commit itself could have selected
// passes, and only for the tree that is checked out.
export function readPlan(root, message, tree) {
  const plan = JSON.parse(message);
  if (plan.version !== 1 || plan.tree !== tree) throw new Error("The trial plan is not for this tree.");
  if (!Array.isArray(plan.checks)) throw new Error("The trial plan has no list of checks.");
  assertChecks(root, plan.checks);
  assertOfflineSpecs(root, plan.offlineSpecs);
  assertOfflineSpecs(root, plan.stressedSpecs);
  return plan;
}

// Runs a spec as the local entry does, with failures as annotations (runTrial reads them)
// and a count of the tests that ran: a spec whose tests are all skipped exits 0.
export function runSpec(root, selection, stress, spawn = spawnSync) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "trial-report-"));
  const report = path.join(folder, "report.json");
  const name = path.basename(selection.spec, ".offline.spec.js");
  const reporting = (command, args, options) => (args.includes("test") && !args.includes("--list")
    ? spawn(command, [...args, `--output=test-results/${name}`],
      { ...options, env: { ...options.env, PLAYWRIGHT_JSON_OUTPUT_FILE: report } })
    : spawn(command, args, options));
  try {
    runOfflineSpec(root, selection, reporting, process.env, stress, ["list", "github", "json"]);
    const { expected = 0, flaky = 0 } = JSON.parse(fs.readFileSync(report, "utf8")).stats;
    if (expected + flaky < (stress ? stress.repeatEach : 1)) throw new StepFailed(`Only ${expected + flaky} tests ran.`);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

function runCheck(root, check) {
  assertChecks(root, [check]);
  const result = spawnSync("yarn", [check], { cwd: root, stdio: ["inherit", "inherit", "pipe"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  process.stderr.write(result.stderr || "");
  assertPassed(result, `yarn ${check}`, (result.stderr || "").split("\n").find(line => /error:? \S/i.test(line)));
}

// Runs every item of a job as a local validation runs its steps (runSteps). Returns the failed items.
export function runJob(root, job, { check = runCheck, spec = runSpec, log = console.log } = {}) {
  const annotate = text => log(`::error::${text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
  const steps = validationSteps(job);
  if (!steps.length) throw new Error("This trial job has nothing to run.");
  const { failed, skipped, stopped } = runSteps(steps, ({ name, args: [script, project, file] }) => {
    const started = Date.now();
    log(`::group::${name}`);
    let error = null;
    try {
      if (file) spec(root, { project, spec: file }, script === "stress-spec" ? specStress : null);
      else check(root, script);
    } catch (caught) { error = caught; }
    log("::endgroup::");
    log(`${error ? "FAILED" : "passed"} ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
    if (!error) return;
    // The stress reporter has already annotated a run it saw stop.
    if (!error.announced) annotate(`${name}: ${error.message}`);
    throw error;
  });
  for (const { name } of skipped) annotate(`${name}: skipped, because the app does not build`);
  if (stopped) {
    for (const { name } of stopped.left) annotate(`${name}: not run`);
    throw stopped.error;
  }
  return failed.map(({ step }) => step.name);
}

function main([mode], root = process.cwd()) {
  if (mode === "plan") {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const plan = readPlan(root, git("log", "-1", "--format=%B"), git("rev-parse", "HEAD^{tree}"));
    const jobs = splitTrial(plan, specWeights(root));
    for (const job of jobs) console.error(`${job.name}: about ${job.seconds} s`);
    if (jobs.length === 1) console.error("No package script or offline spec is selected: only the unit job runs.");
    // The unit suite has its own job in the workflow (another container user).
    console.log(`jobs=${JSON.stringify(jobs.filter(job => !job.unit))}`);
    return 0;
  }
  if (mode === "run") return runJob(root, JSON.parse(process.env.JOB)).length ? 1 : 0;
  throw new Error("Use plan or run.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
