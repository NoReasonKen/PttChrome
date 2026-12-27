import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { collectTrial, routeTrial, runTrial, specWeights, splitTrial, TrialUnavailable } from "./trial-run.mjs";

const instruction = "Stage the intended changes, then run yarn verify:commit --check build before committing.";
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
// Source-to-spec groups: a staged change to one of a group's sources requires all its specs.
// One file per group and one sorted path per line, so that parallel branches rarely edit the
// same line: docs/local-validation.md, "Source-to-spec groups".
const offlineSpecGroupFolder = path.join(import.meta.dirname, "offline-spec-groups");
const offlineSpecDirectory = "tests/e2e/offline/";
const selectionKey = selection => `${selection.project}:${selection.spec}`;
const uniqueSelections = selections => [...new Map(selections.map(selection => [selectionKey(selection), selection])).values()];
const topLevelOfflineSpec = /^tests\/e2e\/offline\/[a-zA-Z0-9_.-]+\.offline\.spec\.js$/;
const offlineProject = spec => path.posix.basename(spec).startsWith("mobile_") ? "offline-mobile" : "offline";
const scriptExtension = /\.(?:[cm]?js|jsx?|ts)$/;
const relativeLiteral = /(['"`])(\.{1,2}\/[^'"`\n$]+)\1/g;

// Repo paths named by relative string literals in `source` (require, import, readFileSync, path.join parts).
function relativeReferences(file, source) {
  return [...source.matchAll(relativeLiteral)].map(match => path.posix.join(path.posix.dirname(file), match[2]));
}

// Ordinary offline specs that read a staged data file (not a script) directly or through one helper.
// A reference names the file or its immediate directory (file names built at run time).
// `read(repoPath)` returns a file's text or null; `specs` lists tests/e2e/offline/*.offline.spec.js paths.
export function fixtureOfflineSpecs(staged, specs, read) {
  const data = staged.filter(file => file.startsWith("tests/") && !scriptExtension.test(file));
  if (!data.length) return [];
  const named = new Set(data.flatMap(file => [file, path.posix.dirname(file)]));
  const hits = ref => named.has(ref.replace(/\/+$/, ""));
  const helperText = new Map();
  const readHelper = ref => {
    for (const candidate of [ref, `${ref}.js`, `${ref}/index.js`]) {
      if (!candidate.startsWith("tests/e2e/helpers/") || !scriptExtension.test(candidate)) continue;
      if (!helperText.has(candidate)) helperText.set(candidate, read(candidate));
      if (helperText.get(candidate) != null) return [candidate, helperText.get(candidate)];
    }
    return null;
  };
  const selected = [];
  for (const spec of specs) {
    const source = read(spec);
    if (source == null) continue;
    const refs = relativeReferences(spec, source);
    const viaHelper = refs.some(ref => {
      const helper = readHelper(ref);
      return helper && relativeReferences(helper[0], helper[1]).some(hits);
    });
    if (refs.some(hits) || viaHelper) selected.push({ project: offlineProject(spec), spec });
  }
  return selected;
}

export function assertOfflineSpecs(root, selections) {
  if (!Array.isArray(selections)) throw new Error("Offline specs must be a list of project/spec selections.");
  for (const selection of selections) {
    const { project, spec } = selection || {};
    if (typeof spec === "string" && spec.startsWith("tests/e2e/usage/")) {
      throw new Error(`${spec} is a usage spec, not an offline one: use --check test:e2e:usage, which runs every usage spec.`);
    }
    if (!["offline", "offline-mobile", "offline-firefox"].includes(project) ||
        typeof spec !== "string" || !/^tests\/e2e\/offline\/[a-zA-Z0-9_./-]+\.offline\.spec\.js$/.test(spec) ||
        spec.split("/").some(part => part === "." || part === "..")) {
      throw new Error("Select an ordinary offline project and an exact tests/e2e/offline/*.offline.spec.js file.");
    }
    const mobile = path.posix.basename(spec).startsWith("mobile_");
    if ((project === "offline-mobile") !== mobile ||
        (project === "offline-firefox" && spec !== "tests/e2e/offline/selection.offline.spec.js")) {
      throw new Error(`Offline project ${project} does not select ${spec}.`);
    }
    let actual;
    try { actual = fs.realpathSync(path.join(root, spec)); }
    catch { throw new Error(`Offline spec does not exist: ${spec}.`); }
    const relative = path.relative(path.join(fs.realpathSync(root), "tests", "e2e", "offline"), actual);
    if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !fs.statSync(actual).isFile()) {
      throw new Error(`Offline spec escapes tests/e2e/offline: ${spec}.`);
    }
  }
}

// Returns { name, files, prefixes, specs } for each group file in `folder`, in file name order.
export function loadOfflineSpecGroups(folder = offlineSpecGroupFolder) {
  const names = fs.readdirSync(folder).sort();
  if (!names.length) throw new Error(`No offline spec group in ${folder}.`);
  return names.map(file => {
    const invalid = reason => new Error(`Offline spec group scripts/offline-spec-groups/${file} ${reason}`);
    if (!file.endsWith(".txt")) throw invalid("is not a .txt file.");
    const lines = fs.readFileSync(path.join(folder, file), "utf8").split("\n").filter(line => line && !line.startsWith("#"));
    const isSpec = line => line.startsWith("tests/");
    const wrong = lines.find(line => (isSpec(line) ? !topLevelOfflineSpec.test(line) : !/^[\w.-]+(?:\/[\w.-]+)*\/?$/.test(line)));
    if (wrong !== undefined) throw invalid(`has a line that is neither a source nor an offline spec: ${JSON.stringify(wrong)}.`);
    const sources = lines.filter(line => !isSpec(line));
    const specs = lines.filter(isSpec).map(spec => ({ project: offlineProject(spec), spec }));
    if (!sources.length || !specs.length) throw invalid("needs at least one source and one offline spec.");
    return {
      name: path.basename(file, ".txt"),
      files: new Set(sources.filter(source => !source.endsWith("/"))),
      prefixes: sources.filter(source => source.endsWith("/")),
      specs,
    };
  });
}

const stagedFiles = root => git(root, "diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean);
const groupMatches = (group, file) => group.files.has(file) || group.prefixes.some(prefix => file.startsWith(prefix));

export function requiredOfflineSpecs(root) {
  const changed = stagedFiles(root);
  const matches = group => changed.some(file => groupMatches(group, file));
  const grouped = loadOfflineSpecGroups().filter(matches).flatMap(group => group.specs);
  const specDirectory = path.join(root, offlineSpecDirectory);
  const specs = fs.existsSync(specDirectory)
    ? fs.readdirSync(specDirectory).filter(name => name.endsWith(".offline.spec.js")).sort().map(name => offlineSpecDirectory + name)
    : [];
  const read = file => { try { return fs.readFileSync(path.join(root, file), "utf8"); } catch { return null; } };
  const all = [...grouped, ...fixtureOfflineSpecs(changed, specs, read)];
  return uniqueSelections(all);
}

// A new or changed offline spec runs pinned to one core, as on a loaded CI runner, a few times
// without retries before it can be committed: the same pin, workers and retries that
// scripts/stress-spec.local.sh and the queue's PIN=0 use (taskset -c <cpu>).
// Only the touched spec files are stressed, not specs that depend on a touched helper.
// The time limit grows with the file: `secondsPerTest` of wall time for each test x repeat,
// with `timeoutMinutes` as the floor. On a slow GitHub runner a test took up to 8.8 s of it
// (mostly 5 to 6 s; trial runs 51906325087 and 51925987019). `fallbackMinutes` is the limit
// when Playwright cannot list the tests.
export const specStress = {
  cpu: "0", workers: 4, repeatEach: 3, maxSpecs: 5, timeoutMinutes: 20, secondsPerTest: 12, fallbackMinutes: 60,
};
const listTimeoutMs = 2 * 60_000;
// How long after Playwright's own limit a run that did not stop is killed.
export const stressKillGraceMs = 3 * 60_000;
const progressReporter = path.join(import.meta.dirname, "stress-progress-reporter.cjs");
const { timeLimitMessage } = createRequire(import.meta.url)(progressReporter);

export const stressLimitMinutes = (tests, stress) => (tests
  ? Math.max(stress.timeoutMinutes, Math.ceil(tests * stress.secondsPerTest / 60))
  : stress.fallbackMinutes);
const changeKinds = { A: "added", C: "copied", M: "changed", R: "renamed" };

// `entries` are { status, file } pairs from the staged diff (A, C, M or R, the new path).
// Returns the specs to stress (sorted, at most `maxSpecs`) and the touched specs over the cap.
export function stressPlan(entries, maxSpecs = specStress.maxSpecs) {
  const touched = new Map();
  for (const { status, file } of entries) {
    const kind = changeKinds[status[0]];
    if (kind && topLevelOfflineSpec.test(file)) touched.set(file, kind);
  }
  const specs = [...touched.keys()].sort().map(spec => ({ project: offlineProject(spec), spec, reason: touched.get(spec) }));
  return { stressed: specs.slice(0, maxSpecs), overCap: specs.slice(maxSpecs) };
}

function stagedChanges(root) {
  const fields = git(root, "diff", "--cached", "--name-status", "--diff-filter=ACMR", "-z").split("\0");
  const entries = [];
  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index++];
    if (!status) continue;
    if (/^[RC]/.test(status)) index++; // skip the old path of a rename or copy
    entries.push({ status, file: fields[index++] });
  }
  return entries;
}

export const stressedOfflineSpecs = root => stressPlan(stagedChanges(root));
const stressCpu = () => (process.platform === "linux" ? specStress.cpu : null);

export function stressPlanMessage(plan, cpu = stressCpu()) {
  if (!plan.stressed.length) return "";
  const pin = cpu === null ? "unpinned: CPU pinning needs Linux taskset" : `pinned to CPU ${cpu}`;
  const lines = [`Stress (new or changed offline spec; ${pin}, ${specStress.workers} workers, ` +
    `${specStress.repeatEach} repeats, no retries):`];
  for (const selection of plan.stressed) lines.push(`  ${selectionKey(selection)} - ${selection.reason} in the staged diff`);
  if (plan.overCap.length) {
    lines.push(`Not stressed (over the ${specStress.maxSpecs}-spec cap; each runs once):`);
    for (const selection of plan.overCap) lines.push(`  ${selectionKey(selection)} - ${selection.reason} in the staged diff`);
  }
  return lines.join("\n");
}

// src/js files of texts only: no screen test is chosen for a changed message.
const messageFiles = new Set(["src/js/en_US_messages.js", "src/js/zh_TW_messages.js"]);

// The src/js scripts that no group covers (they select no offline spec).
export function uncoveredSources(files, groups = loadOfflineSpecGroups()) {
  return files.filter(file => file.startsWith("src/js/") && scriptExtension.test(file) && !messageFiles.has(file) &&
    !groups.some(group => groupMatches(group, file)));
}

const screenCheck = /^test:e2e:(?:usage|offline(?::[\w-]+)?)$/;

// The staged files the author answers for, deleted ones aside. While a merge is in progress, those
// that differ from both sides (what the merge itself changed, such as a resolved conflict): the
// other side's files are not the author's, and the branch's own were asked about at their commit.
function authoredFiles(root) {
  const stagedAgainst = commit => git(root, "diff", "--cached", "--name-only", "--no-renames", "--diff-filter=d", "-z", commit)
    .split("\0").filter(Boolean);
  const ours = stagedAgainst("HEAD");
  if (!fs.existsSync(path.resolve(root, git(root, "rev-parse", "--git-path", "MERGE_HEAD")))) return ours;
  const notTheirs = new Set(stagedAgainst("MERGE_HEAD"));
  return ours.filter(file => notTheirs.has(file));
}

// Stops a validation whose author chose no screen test for a source that selects none.
// Deleted files have nothing left to test.
function assertScreenTestChosen(root, checks, { offlineSpecs = [], noOfflineSpec }) {
  if (offlineSpecs.length || noOfflineSpec || checks.some(check => screenCheck.test(check))) return;
  const uncovered = uncoveredSources(authoredFiles(root));
  if (!uncovered.length) return;
  throw new Error([`No offline spec group covers: ${uncovered.join(", ")}`,
    "Nothing ran. Choose one, then run again:",
    "  - add the file to a group in scripts/offline-spec-groups/ and stage it (best: it covers the next change too)",
    "  - --offline-spec <project>:<spec> for each spec the change can break",
    "  - --check test:e2e:usage or --check test:e2e:offline",
    '  - --no-offline-spec "<reason>" when no screen test applies (the reason is saved in the receipt)',
  ].join("\n"));
}

// The owner is asked to walk on the phone only what a passing usage test walks first.
export function usageTestWarning(files) {
  const source = files.some(file => file.startsWith("src/js/") || file.startsWith("src/components/"));
  return source && !files.some(file => file.startsWith("tests/e2e/usage/"))
    ? "No usage test changed: each phone step handed to the owner needs a passing usage test (tests/e2e/usage/)."
    : "";
}

export function selectOfflineSpecs(root, requested = []) {
  assertOfflineSpecs(root, requested);
  const selected = [...requiredOfflineSpecs(root), ...requested];
  assertOfflineSpecs(root, selected);
  return uniqueSelections(selected);
}

export function parseOptions(args) {
  const checks = [];
  const offlineSpecs = [];
  let where = "auto";
  let noOfflineSpec;
  for (let index = 0; index < args.length; index += 2) {
    const value = args[index + 1];
    if (args[index] === "--no-offline-spec" && !value) throw new Error('Use --no-offline-spec "<reason>" with a non-empty reason.');
    if (!value) throw new Error("Use --check <package-script> or --offline-spec <project>:<spec>.");
    if (args[index] === "--check") checks.push(value);
    else if (args[index] === "--where") {
      if (!["local", "github", "auto"].includes(value)) throw new Error("Use --where local, github or auto.");
      where = value;
    }
    else if (args[index] === "--no-offline-spec") {
      noOfflineSpec = value.trim();
      if (!noOfflineSpec || noOfflineSpec.startsWith("--")) throw new Error('Use --no-offline-spec "<reason>" with a non-empty reason.');
    }
    else if (args[index] === "--offline-spec") {
      const match = /^([^:]+):(.+)$/.exec(value);
      if (!match) throw new Error("Use --offline-spec <project>:<spec>.");
      offlineSpecs.push({ project: match[1], spec: match[2] });
    } else throw new Error("Use --check <package-script> or --offline-spec <project>:<spec>.");
  }
  return { checks, offlineSpecs, where, noOfflineSpec };
}

// Two git processes: a validation takes a snapshot before every step and after the last one.
export function snapshot(root) {
  const status = git(root, "status", "--porcelain=v2", "--branch", "--no-ahead-behind", "--no-renames", "--untracked-files=normal").split("\n");
  // "? path" is untracked, "u ..." unmerged; "1 XY ..." has a "." for Y when the file is as staged.
  if (status.some(line => /^(?:\?|u|1 .[^.]) /.test(line))) {
    throw new Error(`Unstaged or untracked project files would make the tested content differ from the commit. ${instruction}`);
  }
  const head = status.find(line => line.startsWith("# branch.oid ")).slice("# branch.oid ".length);
  return { head, tree: git(root, "write-tree") };
}

export function receiptPath(root) {
  return path.join(git(root, "rev-parse", "--absolute-git-dir"), "verification", "commit.json");
}

export function assertChecks(root, checks) {
  const scripts = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).scripts || {};
  for (const check of checks) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(check) || !Object.hasOwn(scripts, check) ||
        !/^(?:build|check:[\w:-]+|test:[\w:-]+)$/.test(check) ||
        check === "test:unit" || /^test:e2e(?::(?:headed|ui|live))?$/.test(check)) {
      throw new Error(`Unsupported additional check: ${check}. Select a build/check/non-live test script; live tests and recordings require their separate owner-authorized flow.`);
    }
  }
}

export function verifyReceipt(root) {
  const current = snapshot(root);
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(receiptPath(root), "utf8")); }
  catch { throw new Error(`No successful validation receipt. ${instruction}`); }
  if (receipt.schemaVersion !== 1 || receipt.unitPassed !== true ||
      receipt.head !== current.head || receipt.tree !== current.tree ||
      !Array.isArray(receipt.checks) || !Number.isFinite(Date.parse(receipt.completedAt))) {
    throw new Error(`Validation receipt is stale or invalid. ${instruction}`);
  }
  if (receipt.where === "github" && !Number.isInteger(receipt.trial?.runId)) {
    throw new Error(`Validation receipt names no GitHub run. ${instruction}`);
  }
  assertChecks(root, receipt.checks);
  const offlineSpecs = receipt.offlineSpecs === undefined ? [] : receipt.offlineSpecs;
  assertOfflineSpecs(root, offlineSpecs);
  const stressedSpecs = receipt.stressedSpecs === undefined ? [] : receipt.stressedSpecs;
  assertOfflineSpecs(root, stressedSpecs);
  const completed = new Set(offlineSpecs.map(selectionKey));
  const stressed = new Set(stressedSpecs.filter(selection => selection.repeatEach >= specStress.repeatEach).map(selectionKey));
  const plan = stressedOfflineSpecs(root);
  if ([...requiredOfflineSpecs(root), ...plan.stressed, ...plan.overCap].some(selection => !completed.has(selectionKey(selection)))) {
    throw new Error(`Validation receipt lacks required offline coverage. ${instruction}`);
  }
  if (plan.stressed.some(selection => !stressed.has(selectionKey(selection)))) {
    throw new Error(`Validation receipt lacks the stress run of a new or changed offline spec. ${instruction}`);
  }
  return receipt;
}

// A step of a validation that ran and failed. Any other error (a missing command, an interrupt,
// changed content) tells nothing about the change and ends the validation at once.
export class StepFailed extends Error {}

// Throws unless the spawned `command` passed. Shells and Yarn exit with 126 or 127 for a command
// that did not start, and with 128 plus the signal for one that was stopped.
export function assertPassed({ error, signal, status }, command, detail = "") {
  if (error) throw error;
  if (signal || status === null || status > 125) throw new Error(`${command} was stopped or could not start (${signal || `exit ${status}`}).`);
  if (status !== 0) throw new StepFailed(`${command} failed (exit ${status}). ${detail}`.trim());
}

// The steps of a validation in the order they run, on this machine and in a GitHub job:
// { name, args, needsApp }, with `args` as execute() takes them.
export function validationSteps({ unit, checks = [], offlineSpecs = [], stressedSpecs = [] }) {
  return [
    ...[...(unit ? ["test:unit"] : []), ...checks].map(script => ({ name: script, args: [script], needsApp: script.startsWith("test:e2e") })),
    ...offlineSpecs.map(selection => ({ name: selectionKey(selection), args: ["offline-spec", selection.project, selection.spec], needsApp: true })),
    ...stressedSpecs.map(selection => ({ name: `stress ${selectionKey(selection)}`, args: ["stress-spec", selection.project, selection.spec], needsApp: true })),
  ];
}

// A failing local run keeps the shared queue from the other sessions: this long after its first
// failure it starts no further step.
export const failureLimitMinutes = 15;

// Runs `run(step)` for every step, the later ones after a failed one too, so that one run shows
// everything to fix. Browser steps use the dev server, not the build's output, but in an app that
// does not build each of their tests only waits for its time limit: they are skipped.
// No step starts more than `limitMinutes` after the first failure; one that runs is left to finish.
// `now` is in milliseconds, by default from a clock that does not jump as the wall clock can on WSL.
// Returns { failed: [{ step, error }], skipped: [step], late: [step],
// stopped: null or { step, error, left: [step] } }.
export function runSteps(steps, run, { limitMinutes = Infinity, now = () => performance.now() } = {}) {
  const failed = [];
  const skipped = [];
  const late = [];
  let deadline = Infinity;
  for (const step of steps) {
    if (step.needsApp && failed.some(item => item.step.name === "build")) {
      skipped.push(step);
      continue;
    }
    if (now() > deadline) {
      late.push(step);
      continue;
    }
    try { run(step); }
    catch (error) {
      if (!(error instanceof StepFailed)) return { failed, skipped, late, stopped: { step, error, left: steps.slice(steps.indexOf(step) + 1) } };
      if (!failed.length) deadline = now() + limitMinutes * 60_000;
      failed.push({ step, error });
    }
  }
  return { failed, skipped, late, stopped: null };
}

const playwrightOptions = (project, stress) => [`--project=${project}`, "--retries=0",
  ...(stress ? [`--workers=${stress.workers}`, `--repeat-each=${stress.repeatEach}`] : [])];

// How many tests Playwright would run, repeats included, or null when it cannot tell.
function countTests(root, env, args, spawn) {
  const result = spawn(process.execPath, [...args, "--list", "--reporter=list"], {
    cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: listTimeoutMs, maxBuffer: 64 * 1024 * 1024,
  });
  const total = result.status === 0 && /^Total: (\d+) tests? in \d+ files?/m.exec(result.stdout || "");
  return total ? Number(total[1]) || null : null;
}

const readProgress = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };

// `stress` (specStress with its `cpu`, null: unpinned) repeats the spec pinned to one CPU.
// `reporters` replaces the reporters of playwright.config.js.
export function runOfflineSpec(root, selection, spawn = spawnSync, environment = process.env, stress = null, reporters = null) {
  assertOfflineSpecs(root, [selection]);
  const env = { ...environment, PTT_E2E_FRESH_SERVER: "1" };
  // playwright.config.js and tests/e2e/global-setup.js: the dev server runs outside the pin
  // and has the app loaded once, so the first repeats do not time a cold server.
  if (stress) env.PTT_E2E_STRESS = "1";
  // Only the real shared queue authorizes a linked checkout to use port 8080.
  if (queueScript(root) && env.WHEN_IDLE_HELD === "1") env.ALLOW_WORKTREE_E2E = "1";
  const invoke = (args, pinned = null, options = {}) => {
    const [command, commandArgs] = pinned === null ? [process.execPath, args] : ["taskset", ["-c", pinned, process.execPath, ...args]];
    const result = spawn(command, commandArgs, { cwd: root, env: options.env || env, stdio: "inherit", timeout: options.timeout, killSignal: "SIGKILL" });
    options.after?.(result);
    if (result.error?.code === "ENOENT" && command === "taskset") {
      throw new Error("taskset (util-linux) is required to pin the offline stress run to one CPU.");
    }
    assertPassed(result, "Offline validation command");
  };
  const cleanup = () => {
    try { invoke([path.join(root, "scripts", "kill-dev-server.js"), "--own"]); }
    catch (error) { throw new Error(`Could not stop this checkout's development server: ${error.message}`, { cause: error }); }
  };
  // Playwright treats positional file filters as regexes, so escape the exact path.
  const file = path.resolve(root, selection.spec).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const args = [path.join(root, "node_modules", "@playwright", "test", "cli.js"),
    "test", `^${file}$`, ...playwrightOptions(selection.project, stress)];
  cleanup();
  try {
    if (stress) runStress(root, selection, { env, args, stress, reporters: reporters || ["list"], spawn, invoke });
    else invoke(reporters ? [...args, `--reporter=${reporters.join(",")}`] : args);
  } finally { cleanup(); }
}

// Playwright stops itself at the limit (--global-timeout): it ends its workers before the dev
// server, so no test fails for a missing server. The kill is for a run that does not stop.
function runStress(root, selection, { env, args, stress, reporters, spawn, invoke }) {
  const tests = countTests(root, env, args, spawn);
  const limit = stressLimitMinutes(tests, stress);
  console.log(tests
    ? `Time limit of the stress run: ${limit} min for ${tests} tests.`
    : `Could not count the tests of ${selection.spec}; the time limit of its stress run is ${limit} min.`);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "stress-progress-"));
  const progressFile = path.join(folder, "progress.json");
  const started = performance.now();
  try {
    invoke([...args, `--global-timeout=${limit * 60_000}`, `--reporter=${[progressReporter, ...reporters].join(",")}`], stress.cpu, {
      timeout: limit * 60_000 + stressKillGraceMs,
      env: { ...env, PTT_E2E_PROGRESS: progressFile, PTT_E2E_PROGRESS_SPEC: selection.spec, PTT_E2E_PROGRESS_LIMIT: String(limit) },
      after: result => {
        const progress = readProgress(progressFile);
        const announced = progress.status === "timedout";
        if (!announced && result.error?.code !== "ETIMEDOUT") return;
        const minutes = (performance.now() - started) / 60_000;
        const error = new StepFailed(timeLimitMessage({ ...progress, spec: selection.spec, limit, minutes }));
        // `announced`: the reporter printed it, as an annotation on GitHub.
        throw Object.assign(error, { timeLimit: true, announced });
      },
    });
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

function execute(root, args) {
  if (args[0] === "offline-spec") return runOfflineSpec(root, { project: args[1], spec: args[2] });
  if (args[0] === "stress-spec") {
    return runOfflineSpec(root, { project: args[1], spec: args[2] }, spawnSync, process.env, { ...specStress, cpu: stressCpu() });
  }
  const result = spawnSync("yarn", args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  assertPassed(result, `yarn ${args.join(" ")}`);
}

// The shell command that runs one step again, through this machine's queue when it has one.
function rerunCommand(root, [script, project, spec]) {
  const queue = process.platform !== "win32" && queueScript(root);
  const stress = script === "stress-spec" ? specStress : null;
  const pin = stress && stressCpu();
  return [
    queue && "WAIT=1800",
    queue && spec && "ALLOW_WORKTREE_E2E=1",
    stress && "PTT_E2E_STRESS=1",
    queue && `bash "${queue}"`,
    pin && `taskset -c ${pin}`,
    spec ? `yarn playwright test ${spec} ${playwrightOptions(project, stress).join(" ")}` : `yarn ${script}`,
  ].filter(Boolean).join(" ");
}

function failureReport(root, { failed, skipped, late, stopped }) {
  const names = list => list.map(step => step.name).join(", ");
  // A stopped stress run first: the failures printed after its stop are no results.
  const lines = failed.filter(({ error }) => error.timeLimit).map(({ error }) => error.message);
  if (stopped) {
    lines.push(`Validation stopped at ${stopped.step.name}: ${stopped.error.message}`);
    if (stopped.left.length) lines.push(`Not run: ${names(stopped.left)}`);
  }
  if (skipped.length) lines.push(`Skipped, because the app does not build: ${names(skipped)}`);
  if (late.length) lines.push(`Not run (time limit after a failure): ${names(late)}`);
  if (failed.length) lines.push("Validation failed; no receipt was saved. Failed steps, each with the command that reruns it:");
  for (const { step, error } of failed) lines.push(`  ${step.name}: ${error.message}`, `    ${rerunCommand(root, step.args)}`);
  return lines.join("\n");
}

// What a validation runs, wherever it runs: `onceSpecs` once, `plan.stressed` repeatedly.
function selectCoverage(root, checks, options) {
  assertChecks(root, checks);
  assertScreenTestChosen(root, checks, options);
  const plan = stressedOfflineSpecs(root);
  const touchedOverCap = plan.overCap.map(({ project, spec }) => ({ project, spec }));
  assertOfflineSpecs(root, [...plan.stressed, ...touchedOverCap]);
  const stressedKeys = new Set(plan.stressed.map(selectionKey));
  // A stressed spec's repeats replace its single run; a touched spec over the cap still runs once.
  const onceSpecs = uniqueSelections([...selectOfflineSpecs(root, options.offlineSpecs), ...touchedOverCap])
    .filter(selection => !stressedKeys.has(selectionKey(selection)));
  return { plan, onceSpecs };
}

// The steps before any test, for a local and a GitHub run alike: format the staged files,
// fix the content under test and print the warnings and the plan.
function prepareValidation(root, checks, run, options) {
  const { plan, onceSpecs } = selectCoverage(root, checks, options);
  snapshot(root);
  const destination = receiptPath(root);
  fs.rmSync(destination, { force: true });
  run(["lint-staged"]);
  const before = snapshot(root);
  const warning = usageTestWarning(stagedFiles(root));
  if (warning) console.warn(`Warning: ${warning}`);
  const { noOfflineSpec } = options;
  if (noOfflineSpec) console.log(`No offline spec chosen: ${noOfflineSpec}`);
  if (onceSpecs.length) console.log(`Offline specs: ${onceSpecs.map(selectionKey).join(", ")}`);
  const stressMessage = stressPlanMessage(plan);
  if (stressMessage) console.log(stressMessage);
  return { before, plan, onceSpecs, noOfflineSpec };
}

export function validate(root, checks, run = args => execute(root, args), options = {}) {
  const prepared = prepareValidation(root, checks, run, options);
  const { before, plan, onceSpecs } = prepared;
  const steps = validationSteps({ unit: true, checks, offlineSpecs: onceSpecs, stressedSpecs: plan.stressed });
  const outcome = runSteps(steps, step => {
    // Whoever saw a failure may already be fixing it: the later steps would test other content.
    assertUnchanged(root, before);
    run(step.args);
  }, { limitMinutes: failureLimitMinutes, now: options.now });
  if (outcome.stopped || outcome.failed.length) throw new Error(failureReport(root, outcome));
  return saveReceipt(root, checks, prepared, { where: "local" }, stressCpu());
}

// Nothing is pushed to the public repository before these pass on exactly the staged tree.
// The tracked scans cover the task branch's unpublished commits, which the tree contains too.
function assertPublishable(root) {
  for (const [script, mode] of [["edit-guard", "--staged"], ["scan-credentials", "--staged"], ["scan-credentials", "--tracked"],
    ["scan-local-paths", "--tracked"]]) {
    const result = spawnSync(process.execPath, [path.join(root, "scripts", `${script}.mjs`), mode], { cwd: root, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${script} ${mode} rejected the staged content; nothing was pushed.`);
  }
}

const trialPlan = (root, tree, checks, { plan, onceSpecs }) => ({
  slug: git(root, "branch", "--show-current"), tree, checks, offlineSpecs: onceSpecs,
  stressedSpecs: plan.stressed.map(({ project, spec }) => ({ project, spec })),
});

// The same validation with the tests run by GitHub Actions.
export async function validateOnGithub(root, checks, options = {},
  { run = args => execute(root, args), guard = assertPublishable, trial = runTrial } = {}) {
  const prepared = prepareValidation(root, checks, run, options);
  guard(root);
  const plan = trialPlan(root, prepared.before.tree, checks, prepared);
  const { runId, url } = await trial(root, plan, splitTrial(plan, specWeights(root)));
  return saveReceipt(root, checks, prepared, { where: "github", trial: { runId, url } }, specStress.cpu);
}

function assertUnchanged(root, before) {
  const after = snapshot(root);
  if (before.head !== after.head || before.tree !== after.tree) {
    throw new Error(`Content changed during validation; no receipt was saved. ${instruction}`);
  }
}

function saveReceipt(root, checks, { before, plan, onceSpecs, noOfflineSpec }, origin, cpu) {
  const destination = receiptPath(root);
  const offlineSpecs = [...onceSpecs, ...plan.stressed.map(({ project, spec }) => ({ project, spec }))];
  const stressedSpecs = plan.stressed.map(({ project, spec }) =>
    ({ project, spec, repeatEach: specStress.repeatEach, workers: specStress.workers, cpu }));
  assertUnchanged(root, before);
  const receipt = { schemaVersion: 1, ...before, unitPassed: true, checks, offlineSpecs, stressedSpecs, ...origin, noOfflineSpec,
    completedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(receipt, null, 2) + "\n");
  fs.renameSync(temporary, destination);
  return receipt;
}

export function queueScript(root) {
  const primary = git(root, "worktree", "list", "--porcelain").split("\n").find(line => line.startsWith("worktree "))?.slice(9);
  const candidate = primary && path.join(primary, "scripts", "when-idle.local.sh");
  return candidate && fs.existsSync(candidate) ? candidate : null;
}

// Runs the validation on GitHub when that is expected to finish first (or was asked for).
// Otherwise returns { seconds }, the expected time of the local run.
async function tryGithub(root, checks, options, queue) {
  const { place, seconds } = routeTrial(root, trialPlan(root, "", checks, selectCoverage(root, checks, options)), { where: options.where, queue });
  if (place === "local") return { seconds };
  try { return { receipt: await validateOnGithub(root, checks, options) }; }
  catch (error) {
    if (!(error instanceof TrialUnavailable) || options.where === "github") throw error;
    console.log(`GitHub is unavailable (${error.message}); running locally.`);
    return { seconds };
  }
}

export async function main(args = process.argv.slice(2), root = process.cwd()) {
  if (args[0] === "--collect") {
    if (args.length !== 2) throw new Error("Use --collect <run id> with no other option.");
    await collectTrial(root, args[1]);
    return 0;
  }
  const verifyOnly = args.length === 1 && args[0] === "--verify-only";
  const options = verifyOnly ? {} : parseOptions(args);
  const checks = options.checks || [];
  let receipt;
  if (!verifyOnly) {
    assertChecks(root, checks);
    assertOfflineSpecs(root, options.offlineSpecs);
    const queue = process.platform !== "win32" && queueScript(root);
    const held = process.env.WHEN_IDLE_HELD === "1"; // already this machine's turn
    let seconds;
    if (options.where === "github" || !held) ({ receipt, seconds } = await tryGithub(root, checks, options, queue));
    if (queue && !held && !receipt) {
      const localArgs = args.filter((arg, index) => arg !== "--where" && args[index - 1] !== "--where");
      const result = spawnSync("bash", [queue, process.execPath, path.resolve(process.argv[1]), ...localArgs, "--where", "local"], {
        cwd: root, env: { ...process.env, WAIT: process.env.WAIT || "1800", WHEN_IDLE_ESTIMATE: String(seconds) }, stdio: "inherit",
      });
      if (result.error) throw result.error;
      return result.status ?? 1;
    }
  }
  receipt ||= verifyOnly ? verifyReceipt(root) : validate(root, checks, undefined, options);
  console.log(`Validation ${verifyOnly ? "receipt accepted" : "completed"} for staged tree ${receipt.tree.slice(0, 12)}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.exitCode = await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
