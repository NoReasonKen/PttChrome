// Where a pre-commit trial run (yarn verify:commit) happens: the shared local queue or
// GitHub Actions, whichever is expected to finish first, and the GitHub run itself.
// scripts/verify-commit.mjs selects what runs and writes the receipt;
// .github/workflows/trial.yml and scripts/trial-job.mjs run it there. docs/local-validation.md.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseRepoFromRemote } from "./ci-status.mjs";

// Seconds, unless named otherwise. Measured in December 2026.
export const trialTiming = {
  localUnit: 168, // yarn test:unit in a linked worktree (2 workers) on the shared machine
  githubUnit: 173, // PR Test 51130247223: the unit step with its yarn install
  githubPlan: 25, // the plan job, before the others start
  githubSetup: 45, // the same run: job time outside the test step was 41-49 s
  // A spec runs alone with its own dev server. In that run 1,408 `test(` calls took 13,082
  // test-seconds on 4 workers, 2.3 s each. Locally 8 mobile specs (146 cases) took 5.4 min.
  specStart: 8,
  specCase: 2.3,
  // 3 repeats on one CPU: five specs took 5 to 7 times this formula's plain run in trial run
  // 51371292063.
  stressFactor: 6,
  checks: { build: 10, "check:credentials": 10, "test:e2e:usage": 160, "test:e2e:offline": 3300, "test:e2e:offline:adverse": 900 },
  otherCheck: 180,
  // A queued run that gives no estimate: a validation, or a targeted run.
  unknownValidationSeconds: 480,
  unknownRunSeconds: 180,
  overrunSeconds: 30, // what is left of a run that passed its estimate
  // The account runs 20 jobs at once (docs/ci-test-splitting.md). Trial runs 51362630123 and
  // 51364185066 waited 147 s and 202 s with 16 and 21 jobs over that: about 10 s for each.
  githubJobs: 20,
  githubSlot: 10,
  pollMs: 20_000,
  appearMs: 3 * 60_000,
  // Above the longest job timeout of trial.yml (120 min, the stress jobs), plus its start.
  deadlineMs: 135 * 60_000,
};
const maxJobs = 5;
const maxOfflineJobs = 3;
const maxFailedPolls = 15;
const baseBranch = "origin/dev";
// These need Docker or an emulator, which the trial workflow does not set up.
const localOnlyChecks = /^test:(?:integration|e2e:android)$/;

// GitHub, the network or the push cannot be used: the trial can still run locally.
export class TrialUnavailable extends Error {}

export const specSeconds = source =>
  trialTiming.specStart + trialTiming.specCase * Math.max(1, (source.match(/^\s*test\(/gm) || []).length);
// One run of each spec of a checkout, in seconds.
export const specWeights = root => ({ spec }) => specSeconds(fs.readFileSync(path.join(root, spec), "utf8"));

const checkSeconds = checks => checks.reduce((sum, check) => sum + (trialTiming.checks[check] ?? trialTiming.otherCheck), 0);
const total = (selections, weigh) => selections.reduce((sum, selection) => sum + weigh(selection), 0);
const stressSeconds = weigh => selection => trialTiming.stressFactor * weigh(selection);

// A plan is { slug, tree, checks, offlineSpecs, stressedSpecs }; `weigh(selection)` gives one
// run of a spec in seconds. A local run executes everything in turn.
export const planSeconds = (plan, weigh) => Math.round(trialTiming.localUnit + checkSeconds(plan.checks) +
  total(plan.offlineSpecs, weigh) + total(plan.stressedSpecs, stressSeconds(weigh)));

function lanes(selections, count, weigh) {
  const result = Array.from({ length: count }, () => ({ seconds: 0, selections: [] }));
  for (const selection of [...selections].sort((a, b) => weigh(b) - weigh(a))) {
    const lane = result.reduce((least, other) => (other.seconds < least.seconds ? other : least));
    lane.selections.push(selection);
    lane.seconds += weigh(selection);
  }
  return result;
}

// The GitHub jobs of a plan, at most five, each { name, seconds } with exactly one of `unit`,
// `checks`, `offlineSpecs` or `stressedSpecs`. Another job is worth its slot only when it
// ends the whole run at least a job setup earlier.
export function splitTrial(plan, weigh) {
  const fixed = [{ name: "unit", unit: true, seconds: trialTiming.githubUnit }];
  if (plan.checks.length) fixed.push({ name: "checks", checks: plan.checks, seconds: checkSeconds(plan.checks) });
  const room = maxJobs - fixed.length;
  const { offlineSpecs, stressedSpecs } = plan;
  const named = (kind, name, found) => found.map((lane, index) =>
    ({ name: `${name}-${index + 1}`, [kind]: lane.selections, seconds: Math.round(lane.seconds) }));
  let best;
  for (let once = Math.min(1, offlineSpecs.length); once <= Math.min(maxOfflineJobs, offlineSpecs.length); once++) {
    for (let stress = Math.min(1, stressedSpecs.length); stress <= Math.min(room - once, stressedSpecs.length); stress++) {
      const jobs = [...fixed, ...named("offlineSpecs", "offline", lanes(offlineSpecs, once, weigh)),
        ...named("stressedSpecs", "stress", lanes(stressedSpecs, stress, stressSeconds(weigh)))];
      const longest = Math.max(...jobs.map(job => job.seconds));
      if (!best || longest <= best.longest - trialTiming.githubSetup) best = { jobs, longest };
    }
  }
  return best.jobs;
}

export function githubSeconds(jobs, activeJobs) {
  const excess = Math.max(0, activeJobs + jobs.length - trialTiming.githubJobs);
  return trialTiming.githubPlan + trialTiming.githubSetup + Math.max(...jobs.map(job => job.seconds)) + excess * trialTiming.githubSlot;
}

// The queue as `when-idle.local.sh --status` prints it. A script from before that option
// takes it for a command: exit 3 when the machine is busy, 127 when it was free to run it.
export function readQueue(script, spawn = spawnSync) {
  const idle = { holder: null, waiting: [], busy: null };
  if (!script) return idle;
  const result = spawn("bash", [script, "--status"], { encoding: "utf8", env: { ...process.env, WAIT: "0" }, timeout: 30_000 });
  try {
    const { holder, waiting, busy } = JSON.parse(result.stdout);
    if (Array.isArray(waiting)) return { holder, waiting, busy };
  } catch { /* no status */ }
  return result.status === 127 ? idle : { ...idle, busy: "queue status unavailable" };
}

export function queueWait({ holder, waiting, busy }, now = Date.now()) {
  const expected = run => run.estimate ??
    (/verify-commit/.test(run.label) ? trialTiming.unknownValidationSeconds : trialTiming.unknownRunSeconds);
  let current = busy ? trialTiming.unknownRunSeconds : 0;
  if (holder) {
    const elapsed = holder.started ? now / 1000 - holder.started : 0;
    current = Math.max(trialTiming.overrunSeconds, expected(holder) - elapsed);
  }
  return {
    seconds: Math.round(waiting.reduce((sum, run) => sum + expected(run), current)),
    runs: waiting.length + (holder || busy ? 1 : 0),
  };
}

export function choosePlace(where, local, github) {
  if (where !== "auto") return where;
  return github !== null && github < local ? "github" : "local";
}

// Git and GitHub CLI access, replaced by a fake in tests.
export const trialIo = {
  run(command, args, { input, env, cwd } = {}) {
    const result = spawnSync(command, args, {
      cwd, input, encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...env },
    });
    return { status: result.status ?? 1, stdout: result.stdout || "", stderr: result.error?.message || result.stderr || "" };
  },
  wait: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  now: () => performance.now(), // the wall clock can jump on WSL
  log: line => console.log(line),
  signals: process,
  exit: code => process.exit(code),
};

const firstLine = text => text.split("\n").map(line => line.trim()).find(Boolean) || "";
// Playwright's annotation starts with the numbered test title, which the title field has too.
const firstError = message => firstLine(message.replace(/^\s*\d+\) \[.*\n/, ""));

function originRepo(root, io) {
  const repo = parseRepoFromRemote(io.run("git", ["remote", "get-url", "origin"], { cwd: root }).stdout);
  if (!repo) throw new TrialUnavailable("origin is not a GitHub repository");
  return repo;
}

// Running and queued jobs of the repository, or null when GitHub cannot tell.
export function repositoryJobs(repo, io = trialIo) {
  const list = (query, jq) => {
    const result = io.run("gh", ["api", `repos/${repo}/actions/${query}`, "--jq", jq]);
    if (result.status !== 0) throw new Error(firstLine(result.stderr));
    return result.stdout.split("\n").filter(Boolean);
  };
  try {
    const runs = ["in_progress", "queued"].flatMap(status => list(`runs?status=${status}&per_page=50`, ".workflow_runs[].id"));
    return runs.flatMap(run => list(`runs/${run}/jobs?per_page=100`, ".jobs[].status")).filter(status => status !== "completed").length;
  } catch { return null; }
}

const minutes = seconds => `${(seconds / 60).toFixed(1)} min`;

// Decides where a plan runs and prints both estimates with the choice.
// Returns { place, seconds }: the place and the plan's own local time.
export function routeTrial(root, plan, { where = "auto", queue = null, io = trialIo, spawn = spawnSync } = {}) {
  const weigh = specWeights(root);
  const own = planSeconds(plan, weigh);
  if (where === "local") return { place: "local", seconds: own };
  const jobs = splitTrial(plan, weigh);
  let github = null;
  let detail = "cannot be reached";
  const localOnly = plan.checks.filter(check => localOnlyChecks.test(check));
  if (localOnly.length) detail = `cannot run ${localOnly.join(", ")}`;
  else if (!plan.slug) detail = "needs a checked-out branch";
  else {
    let active = null;
    try { active = repositoryJobs(originRepo(root, io), io); } catch { /* origin is elsewhere */ }
    if (active !== null) {
      github = githubSeconds(jobs, active);
      detail = `about ${minutes(github)} (jobs: ${jobs.length} new, ${active} active)`;
    }
  }
  if (where === "github" && github === null) throw new Error(`GitHub ${detail}. Use --where local.`);
  const wait = queueWait(readQueue(queue, spawn));
  const place = choosePlace(where, wait.seconds + own, github);
  io.log(`Trial run: local about ${minutes(wait.seconds + own)} (runs ahead: ${wait.runs}, ${minutes(wait.seconds)}; own ${minutes(own)}); GitHub ${detail}.`);
  io.log(`Running ${place === "github" ? "on GitHub" : "locally"}${where === "auto" ? "" : " (--where)"}.`);
  return { place, seconds: own };
}

// The branch name stays as it is, so two branches never share a ref.
const refPrefix = slug => `trial/${slug}-`;
export const trialRef = (slug, tree) => refPrefix(slug) + tree.slice(0, 12);
export const staleTrialRefs = (refs, slug) => refs.filter(ref =>
  ref.startsWith(refPrefix(slug)) && /^[0-9a-f]{12}$/.test(ref.slice(refPrefix(slug).length)));

// The workflow reads the whole message as JSON: its concurrency group needs the slug.
export const trialMessage = ({ slug, tree, checks, offlineSpecs, stressedSpecs }) =>
  JSON.stringify({ version: 1, slug, tree, checks, offlineSpecs, stressedSpecs });

const trialWorkflow = ".github/workflows/trial.yml";
const failureHeading = "Trial run failed on GitHub; no validation receipt was saved.";
const collectCommand = runId => `yarn verify:commit --collect ${runId}`;
const finished = conclusion => conclusion === "success" || conclusion === "skipped";
// A job that has ended and failed, whether or not its run has ended. A cancelled one does not
// count: a newer trial is replacing the run, or the job's time limit ran out; the whole run says which.
const jobFailed = job => job.status === "completed" && !finished(job.conclusion) && job.conclusion !== "cancelled";

// The answer of `gh api`, or null when GitHub cannot tell.
function apiQuery(root, resource, io) {
  const result = io.run("gh", ["api", resource], { cwd: root });
  try { return result.status === 0 ? JSON.parse(result.stdout) : null; } catch { return null; }
}
const listJobs = (root, repo, runId, io) => apiQuery(root, `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, io)?.jobs || null;

// One line for each failed test of the jobs, or for the step that failed when there is none.
function jobFailures(repo, failed, io) {
  const lines = [];
  for (const job of failed) {
    const answer = io.run("gh", ["api", `repos/${repo}/check-runs/${job.id}/annotations?per_page=50`]);
    let errors = [];
    try { errors = JSON.parse(answer.stdout); } catch { /* only the step is known */ }
    errors = errors.filter(item => item.annotation_level === "failure" && !/^Process completed with exit code/.test(item.message));
    // A stress run stopped at its time limit first: it explains what failed around it.
    errors.sort((a, b) => /^Time limit reached/.test(b.message) - /^Time limit reached/.test(a.message));
    for (const { title, message } of errors.slice(0, 10)) {
      lines.push(`${job.name}: ${title ? `${title} - ` : ""}${firstError(message)}`.slice(0, 300));
    }
    if (!errors.length) {
      const step = job.steps?.find(item => item.conclusion && !finished(item.conclusion));
      lines.push(`${job.name}: ${job.conclusion}${step ? ` at step "${step.name}"` : ""}`);
    }
  }
  return lines.map(line => `  ${line}`);
}

// The report of an ended run. `expected` are the jobs that had to run.
function failureMessage(repo, trial, found, expected, io) {
  const missing = expected.filter(({ name }) => !found.some(job => job.name === name)).map(({ name }) => `  ${name}: did not run`);
  // A skipped job that nothing expected, such as the matrix of an empty selection, is no failure.
  const failed = found.filter(job => job.conclusion !== "success" &&
    (job.conclusion !== "skipped" || expected.some(({ name }) => name === job.name)));
  const cancelled = trial.conclusion === "cancelled"
    ? ["  The run was cancelled; a newer trial of the same branch replaces an older one."] : [];
  return [failureHeading, ...missing, ...jobFailures(repo, failed, io), ...cancelled,
    `Logs: gh run view ${trial.id} --repo ${repo} --log-failed`].join("\n");
}

// The report of a run that goes on after a job failed. `gh run view --log-failed` refuses until
// the run ends; the log and the artifact of an ended job can be read before.
function earlyFailureMessage(root, repo, trial, failed, running, io) {
  const uploaded = apiQuery(root, `repos/${repo}/actions/runs/${trial.id}/artifacts?per_page=100`, io)?.artifacts || [];
  const help = failed.flatMap(job => {
    const artifact = `trial-${job.name}-attempt-${trial.run_attempt || 1}`;
    return [`Log of ${job.name}: gh api --allow-escape-sequences repos/${repo}/actions/jobs/${job.id}/logs > trial-${job.id}.log`,
      ...(uploaded.some(item => item.name === artifact)
        ? [`Artifact of ${job.name}: gh run download ${trial.id} --repo ${repo} -n ${artifact} -D trial-${job.id}`] : [])];
  });
  return [failureHeading, ...jobFailures(repo, failed, io),
    `Still running: ${running.join(", ")}. The run goes on: ${trial.html_url}`,
    ...help,
    `Every failure, once the run ends (this also deletes the trial ref): ${collectCommand(trial.id)}`,
    "A new trial of this branch on GitHub cancels the jobs still running and needs no collecting first. A local run does neither: collect this one then."].join("\n");
}

// Waits for the next answer about a run that has not ended, until `deadline` (io.now()).
// `failures` counts the polls in a row that GitHub did not answer. `gaveUp` ends the message.
async function pollRun(root, repo, trial, { deadline, failures, gaveUp }, io) {
  if (io.now() > deadline) {
    throw new Error(`The trial run did not finish within ${trialTiming.deadlineMs / 60_000} minutes: ${trial.html_url}. ${gaveUp}`);
  }
  const latest = apiQuery(root, `repos/${repo}/actions/runs/${trial.id}`, io);
  const count = latest ? 0 : failures + 1;
  if (count > maxFailedPolls) throw new Error(`GitHub stopped answering about ${trial.html_url}. ${gaveUp}`);
  return { trial: latest ? { ...trial, ...latest } : trial, answered: Boolean(latest), failures: count };
}

// Deletes a trial's ref while it still holds that trial's commit: a newer trial of the same tree
// pushes another commit under the same name, and its jobs still have to check that out.
function deleteTrialRef(root, branch, sha, io) {
  const ref = `refs/heads/${branch}`;
  let result = io.run("git", ["ls-remote", "--heads", "origin", ref], { cwd: root });
  if (result.status === 0) {
    if (result.stdout.split(/\s/)[0] !== sha) return;
    result = io.run("git", ["push", "--no-follow-tags", "origin", "--delete", ref], { cwd: root });
  }
  if (result.status !== 0 && !/remote ref does not exist/.test(result.stderr)) {
    io.log(`Could not delete ${branch} on origin; the next trial of this branch does.`);
  }
}

// Runs the plan's staged tree on GitHub: one neutral commit on the published base, pushed to a
// temporary ref. Resolves with { runId, url } once every job in `jobs` succeeded.
// A job that fails while others have not ended is reported at once: the run and its ref are then
// left for them, and collectTrial (or the next trial of the branch) deletes the ref. Every other
// way out, a closed terminal or an interrupt included, deletes the ref and cancels an unfinished run.
export async function runTrial(root, plan, jobs, io = trialIo) {
  const run = (command, args, options) => io.run(command, args, { cwd: root, ...options });
  const need = (command, args, options) => {
    const result = run(command, args, options);
    if (result.status !== 0) throw new TrialUnavailable(`${command} ${args[0]} failed: ${firstLine(result.stderr)}`);
    return result.stdout.trim();
  };
  const push = (...args) => ["push", "--no-follow-tags", "origin", ...args];
  const repo = originRepo(root, io);
  const base = need("git", ["merge-base", "HEAD", baseBranch]);
  const refs = need("git", ["ls-remote", "--heads", "origin", "refs/heads/trial/*"]).split("\n")
    .map(line => (line.split("\t")[1] || "").replace("refs/heads/", ""));
  const stale = staleTrialRefs(refs, plan.slug);
  if (stale.length) run("git", push("--delete", ...stale.map(ref => `refs/heads/${ref}`)));

  // The configured name, email and time zone are personal; this commit is public.
  const identity = { NAME: "Trial run", EMAIL: "trial-run@example.invalid", DATE: `${Math.floor(Date.now() / 1000)} +0000` };
  const env = Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap(role =>
    Object.entries(identity).map(([key, value]) => [`GIT_${role}_${key}`, value])));
  const commit = need("git", ["commit-tree", plan.tree, "-p", base, "-F", "-"], { input: trialMessage(plan), env });
  const ref = trialRef(plan.slug, plan.tree);

  let trial = null;
  const findRun = () => apiQuery(root, `repos/${repo}/actions/runs?head_sha=${commit}`, io)?.workflow_runs
    ?.find(item => item.path === trialWorkflow) || null;
  let cleaned = false;
  const cleanUp = () => {
    if (cleaned) return;
    cleaned = true;
    trial ||= findRun();
    if (trial && trial.status !== "completed") run("gh", ["run", "cancel", String(trial.id), "--repo", repo]);
    deleteTrialRef(root, ref, commit, io);
  };
  const interrupted = Object.entries({ SIGHUP: 129, SIGINT: 130, SIGTERM: 143 })
    .map(([signal, code]) => [signal, () => { cleanUp(); io.exit(code); }]);
  for (const [signal, handler] of interrupted) io.signals.on(signal, handler);
  try {
    need("git", push(`${commit}:refs/heads/${ref}`));
    const started = io.now();
    let failures = 0;
    while (trial?.status !== "completed") {
      if (!trial) {
        trial = findRun();
        if (trial) io.log(`Trial run on GitHub: ${trial.html_url}`);
        else if (io.now() - started > trialTiming.appearMs) throw new TrialUnavailable("no trial workflow run started");
      } else {
        const poll = await pollRun(root, repo, trial,
          { deadline: started + trialTiming.deadlineMs, failures, gaveUp: "No validation receipt was saved." }, io);
        ({ trial, failures } = poll);
        if (poll.answered && trial.status !== "completed") {
          const found = listJobs(root, repo, trial.id, io) || [];
          const failed = found.filter(jobFailed);
          const unfinished = found.filter(job => job.status !== "completed").map(job => job.name);
          // With nothing left to run, the run ends by itself and is reported as a whole below.
          if (failed.length && unfinished.length) {
            const listed = jobs.map(({ name }) => name).filter(name => !found.some(job => job.name === name));
            const message = earlyFailureMessage(root, repo, trial, failed, [...unfinished, ...listed], io);
            cleaned = true; // the jobs still to start check out the ref
            throw new Error(message);
          }
        }
      }
      if (trial?.status !== "completed") await io.wait(trialTiming.pollMs);
    }
    // A run passes with a skipped job, so each expected job must have succeeded itself.
    const found = listJobs(root, repo, trial.id, io) || [];
    const passed = trial.conclusion === "success" &&
      jobs.every(({ name }) => found.some(job => job.name === name && job.conclusion === "success"));
    if (!passed) throw new Error(failureMessage(repo, trial, found, jobs, io));
    return { runId: trial.id, url: trial.html_url };
  } finally {
    cleanUp();
    for (const [signal, handler] of interrupted) io.signals.off(signal, handler);
  }
}

// Waits for a run that runTrial left going and reports every failed job of it. It reads nothing
// of the checkout's content and saves no receipt. An interrupt leaves the run and its ref alone.
export async function collectTrial(root, runId, io = trialIo) {
  if (!/^[1-9]\d*$/.test(runId || "")) throw new Error("Use --collect <run id>, with the numeric id of a trial run.");
  const repo = originRepo(root, io);
  let trial = apiQuery(root, `repos/${repo}/actions/runs/${runId}`, io);
  if (!trial) throw new Error(`GitHub shows no run ${runId} in ${repo}: check the id and the connection.`);
  if (trial.path !== trialWorkflow || !trial.head_branch?.startsWith("trial/")) {
    throw new Error(`Run ${runId} is not a trial run of ${repo}.`);
  }
  const again = `The run is left as it is; collect again: ${collectCommand(trial.id)}`;
  const deadline = io.now() + trialTiming.deadlineMs;
  let failures = 0;
  while (trial.status !== "completed") {
    await io.wait(trialTiming.pollMs);
    ({ trial, failures } = await pollRun(root, repo, trial, { deadline, failures, gaveUp: again }, io));
  }
  const found = listJobs(root, repo, trial.id, io);
  if (!found) throw new Error(`GitHub did not list the jobs of ${trial.html_url}. ${again}`);
  const passed = trial.conclusion === "success" && found.every(job => finished(job.conclusion));
  const message = passed ? null : failureMessage(repo, trial, found, [], io);
  deleteTrialRef(root, trial.head_branch, trial.head_sha, io);
  if (message) throw new Error(message);
  io.log(`Every job of ${trial.html_url} passed. No validation receipt was saved: run yarn verify:commit again for one.`);
}
