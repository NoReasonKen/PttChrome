import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { routeTrial, runTrial, specWeights, splitTrial, TrialUnavailable } from "./trial-run.mjs";

const instruction = "Stage the intended changes, then run yarn verify:commit --check build before committing.";
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const mobileSpecs = names => names.map(name => ({ project: "offline-mobile", spec: `tests/e2e/offline/${name}.offline.spec.js` }));
// Source-to-spec rules: a staged change matching `files` (exact paths) or `prefixes` requires `specs`.
// Add a group here when a shared module has consumers that its own tests do not cover.
const offlineSpecGroups = [
  {
    name: "floating tools",
    files: new Set([
      "index.html", "src/css/main.css", "src/js/stack_layer.js", "src/js/term_ui.js",
      "src/js/term_view.js", "src/render/screen.js", "src/render/merge_buttons.js",
    ]),
    prefixes: [],
    specs: [
      { project: "offline", spec: "tests/e2e/offline/debug_record.offline.spec.js" },
      { project: "offline", spec: "tests/e2e/offline/lights_on.offline.spec.js" },
      ...mobileSpecs(["mobile_debug_home", "mobile_float_tools"]),
    ],
  },
  {
    name: "mobile keyboard",
    files: new Set(["src/js/mobile_layout.js"]),
    prefixes: ["src/components/MobileToolbar/"],
    specs: mobileSpecs(["mobile_toolbar", "mobile_prepared_list"]),
  },
  {
    name: "stack layer geometry",
    files: new Set([
      "src/css/main.css", "src/js/stack_layer.js", "src/js/stack_list_layer.js",
      "src/js/stack_motion.js", "src/css/article_gestures.css",
    ]),
    prefixes: [],
    specs: mobileSpecs(["mobile_prepared_list", "mobile_article_exit", "mobile_article_scrollbar_gutter"]),
  },
  {
    name: "list page stack and search",
    files: new Set([
      "src/js/list_session.js", "src/js/navigation_stack.js", "src/js/stack_handoff.js",
      "src/js/article_search.js", "src/js/article_shortcut_search.js",
    ]),
    prefixes: [],
    specs: mobileSpecs([
      "mobile_stack_list_search", "mobile_article_nested_search", "mobile_article_shortcut_search",
      "mobile_stack_search_source", "mobile_stack_list_kept", "mobile_stack_back_queue",
      "mobile_stack_search_results", "mobile_list_search_filters", "mobile_article_search_recovery",
      "mobile_list_rotation",
    ]),
  },
  {
    name: "held list and row actions",
    files: new Set([
      "src/js/held_list.js", "src/js/row_identity.js", "src/js/stack_list_layer.js",
      "src/js/list_session.js", "src/js/navigation_stack.js", "src/js/stack_handoff.js",
    ]),
    prefixes: [],
    specs: mobileSpecs([
      "mobile_stack_reconnect", "mobile_list_repost_rows", "mobile_compose_post_return", "mobile_row_locate",
      "mobile_twin_articles", "mobile_pinned_only_page",
    ]),
  },
  {
    name: "row locating",
    files: new Set(["src/js/page_route.js"]),
    prefixes: [],
    specs: mobileSpecs([
      "mobile_row_locate", "mobile_twin_articles", "mobile_list_held_rows", "mobile_article_open_locate",
    ]),
  },
  {
    // Which row an article stands on: the row opened on PTT, the row shown read in the kept list,
    // and the row the next article follows.
    name: "article position",
    files: new Set([
      "src/js/article_position.js", "src/js/twin_rows.js", "src/js/shown_list.js", "src/js/stack_list_page.js",
    ]),
    prefixes: [],
    specs: [
      ...mobileSpecs([
        "mobile_row_locate", "mobile_twin_articles", "mobile_list_held_rows", "mobile_article_open_locate",
        "mobile_read_marks", "mobile_next_article",
      ]),
      { project: "offline", spec: "tests/e2e/offline/next_article.offline.spec.js" },
    ],
  },
  {
    name: "next article and jump by code",
    files: new Set([
      "src/js/next_article.js", "src/js/aid_navigation.js", "src/js/article_hold.js",
    ]),
    prefixes: [],
    specs: [
      ...mobileSpecs([
        "mobile_next_article", "mobile_next_article_back", "mobile_held_article_back_late_frame",
        "mobile_next_article_after_aid_jump",
        "mobile_article_aid_jump", "mobile_article_open_locate", "mobile_gem_digest", "mobile_aid_miss_box",
        "mobile_jump_list_unread", "mobile_pinned_only_page",
      ]),
      { project: "offline", spec: "tests/e2e/offline/next_article.offline.spec.js" },
      { project: "offline", spec: "tests/e2e/offline/aid_jump.offline.spec.js" },
    ],
  },
  {
    name: "swipe on a loading page",
    files: new Set([
      "src/js/stack_entry.js", "src/js/sliding_page.js", "src/js/opening_page.js", "src/js/article_gestures.js",
    ]),
    prefixes: [],
    specs: mobileSpecs([
      "mobile_loading_swipe_back", "mobile_board_open_back", "mobile_list_open_back", "mobile_home_open_back",
      "mobile_next_article_back", "mobile_held_article_back_late_frame",
    ]),
  },
  {
    // The dashboard judges each screen a route from home passes (a board's notes, its poll
    // question, its list) and the view's held grid under it.
    name: "home dashboard over routes",
    files: new Set(["src/js/home_dashboard.js"]),
    prefixes: [],
    specs: [
      { project: "offline", spec: "tests/e2e/offline/home_dashboard.offline.spec.js" },
      ...mobileSpecs(["mobile_board_entry_cover", "mobile_home_dashboard", "mobile_poll_app_routed"]),
    ],
  },
  {
    // A route's hint, then the poll hint queued after it (flashListHintNext).
    name: "hint queue",
    files: new Set(["src/js/term_view.js"]),
    prefixes: [],
    specs: mobileSpecs(["mobile_poll_app_routed"]),
  },
  {
    name: "message inbox",
    files: new Set(["src/js/message_inbox.js", "src/js/waterball_reply.js"]),
    prefixes: [],
    specs: [{ project: "offline", spec: "tests/e2e/offline/message_inbox.offline.spec.js" }],
  },
  {
    // Bytes to and from PTT: charset, terminal parsing and replies.
    name: "terminal wire",
    files: new Set(["src/js/ansi_parser.js", "src/js/wire_charset.js", "src/js/telnet.js"]),
    prefixes: [],
    specs: [
      { project: "offline", spec: "tests/e2e/offline/utf8_wire.offline.spec.js" },
      ...mobileSpecs(["mobile_compose", "mobile_mail_compose"]),
    ],
  },
];

const offlineSpecDirectory = "tests/e2e/offline/";
const selectionKey = selection => `${selection.project}:${selection.spec}`;
const uniqueSelections = selections => [...new Map(selections.map(selection => [selectionKey(selection), selection])).values()];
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

const stagedFiles = root => git(root, "diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean);
const groupMatches = (group, file) => group.files.has(file) || group.prefixes.some(prefix => file.startsWith(prefix));

export function requiredOfflineSpecs(root) {
  const changed = stagedFiles(root);
  const matches = group => changed.some(file => groupMatches(group, file));
  const grouped = offlineSpecGroups.filter(matches).flatMap(group => group.specs).map(selection => ({ ...selection }));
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
export const specStress = { cpu: "0", workers: 4, repeatEach: 3, maxSpecs: 5, timeoutMinutes: 20 };
const topLevelOfflineSpec = /^tests\/e2e\/offline\/[a-zA-Z0-9_.-]+\.offline\.spec\.js$/;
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

// Staged src/js files that no offlineSpecGroups entry covers (they select no offline spec).
export function uncoveredSources(files, groups = offlineSpecGroups) {
  return files.filter(file => file.startsWith("src/js/") && !groups.some(group => groupMatches(group, file)));
}

export function uncoveredSourceWarning(files, groups = offlineSpecGroups) {
  const uncovered = uncoveredSources(files, groups);
  return uncovered.length
    ? `No offline spec group covers: ${uncovered.join(", ")} - consider --offline-spec or adding a group to offlineSpecGroups`
    : "";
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
  for (let index = 0; index < args.length; index += 2) {
    const value = args[index + 1];
    if (!value) throw new Error("Use --check <package-script> or --offline-spec <project>:<spec>.");
    if (args[index] === "--check") checks.push(value);
    else if (args[index] === "--where") {
      if (!["local", "github", "auto"].includes(value)) throw new Error("Use --where local, github or auto.");
      where = value;
    }
    else if (args[index] === "--offline-spec") {
      const match = /^([^:]+):(.+)$/.exec(value);
      if (!match) throw new Error("Use --offline-spec <project>:<spec>.");
      offlineSpecs.push({ project: match[1], spec: match[2] });
    } else throw new Error("Use --check <package-script> or --offline-spec <project>:<spec>.");
  }
  return { checks, offlineSpecs, where };
}

export function snapshot(root) {
  if (git(root, "diff", "--name-only") || git(root, "ls-files", "--others", "--exclude-standard")) {
    throw new Error(`Unstaged or untracked project files would make the tested content differ from the commit. ${instruction}`);
  }
  return { head: git(root, "rev-parse", "HEAD"), tree: git(root, "write-tree") };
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

// `stress` ({ cpu, workers, repeatEach, timeoutMinutes }) repeats the spec pinned to `cpu` (null: unpinned).
export function runOfflineSpec(root, selection, spawn = spawnSync, environment = process.env, stress = null) {
  assertOfflineSpecs(root, [selection]);
  const env = { ...environment, PTT_E2E_FRESH_SERVER: "1" };
  // playwright.config.js and tests/e2e/global-setup.js: the dev server runs outside the pin
  // and has the app loaded once, so the first repeats do not time a cold server.
  if (stress) env.PTT_E2E_STRESS = "1";
  // Only the real shared queue authorizes a linked checkout to use port 8080.
  if (queueScript(root) && env.WHEN_IDLE_HELD === "1") env.ALLOW_WORKTREE_E2E = "1";
  const invoke = (args, pinned = null, timeout = undefined) => {
    const [command, commandArgs] = pinned === null ? [process.execPath, args] : ["taskset", ["-c", pinned, process.execPath, ...args]];
    const result = spawn(command, commandArgs, { cwd: root, env, stdio: "inherit", timeout, killSignal: "SIGTERM" });
    if (result.error?.code === "ETIMEDOUT") {
      throw new Error(`Offline stress run of ${selection.spec} exceeded ${stress.timeoutMinutes} minutes.`);
    }
    if (result.error?.code === "ENOENT" && command === "taskset") {
      throw new Error("taskset (util-linux) is required to pin the offline stress run to one CPU.");
    }
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Offline validation command failed (exit ${result.status ?? "unknown"}).`);
  };
  const cleanup = () => invoke([path.join(root, "scripts", "kill-dev-server.js"), "--own"]);
  // Playwright treats positional file filters as regexes, so escape the exact path.
  const file = path.resolve(root, selection.spec).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const args = [path.join(root, "node_modules", "@playwright", "test", "cli.js"),
    "test", `^${file}$`, `--project=${selection.project}`, "--retries=0"];
  if (stress) args.push(`--workers=${stress.workers}`, `--repeat-each=${stress.repeatEach}`);
  cleanup();
  try {
    if (stress) invoke(args, stress.cpu, stress.timeoutMinutes * 60 * 1000);
    else invoke(args);
  } finally { cleanup(); }
}

function execute(root, args) {
  if (args[0] === "offline-spec") return runOfflineSpec(root, { project: args[1], spec: args[2] });
  if (args[0] === "stress-spec") {
    return runOfflineSpec(root, { project: args[1], spec: args[2] }, spawnSync, process.env, { ...specStress, cpu: stressCpu() });
  }
  const result = spawnSync("yarn", args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`yarn ${args.join(" ")} failed; no validation receipt was saved.`);
}

// What a validation runs, wherever it runs: `onceSpecs` once, `plan.stressed` repeatedly.
function selectCoverage(root, checks, options) {
  assertChecks(root, checks);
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
  const files = stagedFiles(root);
  for (const warning of [uncoveredSourceWarning(files), usageTestWarning(files)]) {
    if (warning) console.warn(`Warning: ${warning}`);
  }
  if (onceSpecs.length) console.log(`Offline specs: ${onceSpecs.map(selectionKey).join(", ")}`);
  const stressMessage = stressPlanMessage(plan);
  if (stressMessage) console.log(stressMessage);
  return { before, plan, onceSpecs };
}

export function validate(root, checks, run = args => execute(root, args), options = {}) {
  const prepared = prepareValidation(root, checks, run, options);
  const { plan, onceSpecs } = prepared;
  run(["test:unit"]);
  for (const check of checks) run([check]);
  for (const selection of onceSpecs) run(["offline-spec", selection.project, selection.spec]);
  for (const selection of plan.stressed) run(["stress-spec", selection.project, selection.spec]);
  return saveReceipt(root, checks, prepared, { where: "local" }, stressCpu());
}

// Nothing is pushed to the public repository before these pass on exactly the staged tree.
// The tracked scan covers the task branch's unpublished commits, which the tree contains too.
function assertPublishable(root) {
  for (const [script, mode] of [["edit-guard", "--staged"], ["scan-credentials", "--staged"], ["scan-credentials", "--tracked"]]) {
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

function saveReceipt(root, checks, { before, plan, onceSpecs }, origin, cpu) {
  const destination = receiptPath(root);
  const offlineSpecs = [...onceSpecs, ...plan.stressed.map(({ project, spec }) => ({ project, spec }))];
  const stressedSpecs = plan.stressed.map(({ project, spec }) =>
    ({ project, spec, repeatEach: specStress.repeatEach, workers: specStress.workers, cpu }));
  const after = snapshot(root);
  if (before.head !== after.head || before.tree !== after.tree) {
    throw new Error(`Content changed during validation; no receipt was saved. ${instruction}`);
  }
  const receipt = { schemaVersion: 1, ...after, unitPassed: true, checks, offlineSpecs, stressedSpecs, ...origin,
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
