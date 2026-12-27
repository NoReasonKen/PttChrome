import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { assertChecks, failureLimitMinutes, fixtureOfflineSpecs, assertOfflineSpecs, loadOfflineSpecGroups, parseOptions,
  receiptPath, requiredOfflineSpecs, runOfflineSpec, selectOfflineSpecs, snapshot, specStress, StepFailed, stressedOfflineSpecs,
  stressPlan, stressPlanMessage, stressKillGraceMs, uncoveredSources, usageTestWarning, validate, validateOnGithub, verifyReceipt } from "../../scripts/verify-commit.mjs";

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
// Every test gets a copy of one repository, built once: the git processes that build it cost
// more than most tests do.
const temporaryDirectory = () => fs.mkdtempSync(path.join(os.tmpdir(), "commit-validation-"));
let template;
let root;
beforeAll(() => {
  template = temporaryDirectory();
  git(template, "init", "-q");
  git(template, "config", "user.name", "Validation Test");
  git(template, "config", "user.email", "validation@example.invalid");
  fs.mkdirSync(path.join(template, ".git", "empty-hooks"));
  git(template, "config", "core.hooksPath", ".git/empty-hooks"); // relative: each copy has its own
  fs.writeFileSync(path.join(template, "package.json"), JSON.stringify({ scripts: { build: "example", "test:unit": "example", "test:e2e": "example", "test:e2e:offline": "example", "test:e2e:offline:firefox": "example", "test:e2e:usage": "example", "record:scenarios": "example" } }));
  fs.writeFileSync(path.join(template, "source.txt"), "initial\n");
  git(template, "add", ".");
  git(template, "commit", "-qm", "Initial fixture");
  fs.writeFileSync(path.join(template, "source.txt"), "changed\n");
  git(template, "add", "source.txt");
});
beforeEach(() => {
  root = temporaryDirectory();
  fs.cpSync(template, root, { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
afterAll(() => fs.rmSync(template, { recursive: true, force: true }));

// The receipt's place ("receipts belong to the individual checkout's Git directory"), without
// asking git for it each time.
const receiptFile = () => path.join(root, ".git", "verification", "commit.json");
const writeReceipt = receipt => fs.writeFileSync(receiptFile(), JSON.stringify(receipt));
// A receipt of an earlier run, for the tests of a validation that must remove it.
function leaveReceipt() {
  fs.mkdirSync(path.dirname(receiptFile()), { recursive: true });
  writeReceipt({});
}

const trialRun = { runId: 77, url: "https://example.invalid/77" };
const onGithub = (options, seams = {}) =>
  validateOnGithub(root, [], options, { run: () => {}, guard: () => {}, trial: async () => trialRun, ...seams });

// Offline specs are committed, as existing specs are: a staged spec would also be stressed.
// `stageSpec` stages a new or changed one instead.
function addFixture(file) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), "fixture\n");
  git(root, "add", file);
  if (file.endsWith(".offline.spec.js")) git(root, "commit", "-qm", "Existing spec", "--", file);
  return file;
}

// Spec files that exist but are neither committed nor staged: enough to select from, not to validate.
function writeSpecs(specs) {
  const files = [...new Set(specs.map(({ spec }) => spec))];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "fixture\n");
  }
  return files;
}

// Existing specs, in one commit.
function addSpecs(specs) {
  const files = writeSpecs(specs);
  git(root, "add", ...files);
  git(root, "commit", "-qm", "Existing specs", "--", ...files);
}

function stageSpecs(files) {
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "changed\n");
  }
  git(root, "add", ...files);
}

function stageSpec(file) {
  stageSpecs([file]);
  return file;
}

const lights = { project: "offline", spec: "tests/e2e/offline/lights_on.offline.spec.js" };
function addToolFixtures() {
  addSpecs(["debug_record", "lights_on", "mobile_debug_home", "mobile_float_tools"]
    .map(name => ({ spec: `tests/e2e/offline/${name}.offline.spec.js` })));
  addFixture("src/render/merge_buttons.js");
}

test("formats first and validates the formatted staged content before issuing a receipt", () => {
  const calls = [];
  const before = snapshot(root).tree;
  validate(root, ["build"], args => {
    calls.push(args);
    if (args[0] === "lint-staged") {
      fs.writeFileSync(path.join(root, "source.txt"), "formatted\n");
      git(root, "add", "source.txt");
    }
  });
  expect(calls).toEqual([["lint-staged"], ["test:unit"], ["build"]]);
  expect(verifyReceipt(root).tree).not.toBe(before);
  expect(git(root, "log", "--format=%s")).toBe("Initial fixture");
});

test("a failure removes any old receipt and never authorizes a commit", () => {
  validate(root, [], () => {});
  expect(() => validate(root, ["build"], args => {
    if (args[0] === "build") throw new Error("Build failed");
  })).toThrow("Build failed");
  expect(fs.existsSync(receiptPath(root))).toBe(false);
  expect(() => verifyReceipt(root)).toThrow("No successful validation receipt");
});

test("staged changes during validation invalidate the entire run", () => {
  expect(() => validate(root, [], args => {
    if (args[0] === "test:unit") {
      fs.writeFileSync(path.join(root, "source.txt"), "edited during unit run\n");
      git(root, "add", "source.txt");
    }
  })).toThrow("Content changed during validation");
  expect(fs.existsSync(receiptPath(root))).toBe(false);
});

test.each(["staged", "unstaged", "deleted", "untracked", "untracked but hidden from git status", "head"])("a %s change after validation prevents receipt reuse", kind => {
  validate(root, [], () => {});
  if (kind === "head") {
    git(root, "commit", "-qm", "Validated fixture commit");
  } else if (kind === "deleted") {
    fs.rmSync(path.join(root, "source.txt"));
  } else if (kind.startsWith("untracked")) {
    if (kind !== "untracked") git(root, "config", "status.showUntrackedFiles", "no");
    fs.writeFileSync(path.join(root, "new.txt"), "untracked\n");
  } else {
    fs.writeFileSync(path.join(root, "source.txt"), "changed again\n");
    if (kind === "staged") git(root, "add", "source.txt");
  }
  expect(() => verifyReceipt(root)).toThrow(/stale|Unstaged or untracked/);
});

test("unstaged work is rejected before formatting without stashing or staging it", () => {
  fs.writeFileSync(path.join(root, "source.txt"), "unrelated unstaged edit\n");
  const run = vi.fn();
  expect(() => validate(root, [], run)).toThrow("Unstaged or untracked");
  expect(run).not.toHaveBeenCalled();
  expect(fs.readFileSync(path.join(root, "source.txt"), "utf8")).toBe("unrelated unstaged edit\n");
});

test.each(["offline", "offline-mobile"])("a usage spec given to %s --offline-spec is pointed to its check", project => {
  expect(() => assertOfflineSpecs(root, [{ project, spec: "tests/e2e/usage/list_help.usage.spec.js" }]))
    .toThrow("--check test:e2e:usage");
});

test.each(["test:e2e", "record:scenarios", "build;echo", "unknown", "test:unit"])("additional check %s is rejected before execution", check => {
  expect(() => assertChecks(root, [check])).toThrow("Unsupported additional check");
});

test("receipts belong to the individual checkout's Git directory", () => {
  validate(root, [], () => {});
  expect(receiptPath(root)).toBe(path.join(root, ".git", "verification", "commit.json"));
  expect(verifyReceipt(root).unitPassed).toBe(true);
});

test("explicit offline selections run after unit/check coverage and are recorded exactly once", () => {
  addFixture(lights.spec);
  const calls = [];
  const options = parseOptions(["--check", "build", "--offline-spec", `${lights.project}:${lights.spec}`,
    "--offline-spec", `${lights.project}:${lights.spec}`]);
  validate(root, options.checks, args => calls.push(args), options);
  expect(calls).toEqual([["lint-staged"], ["test:unit"], ["build"], ["offline-spec", lights.project, lights.spec]]);
  expect(verifyReceipt(root).offlineSpecs).toEqual([lights]);
});

test("shared tools select desktop and mobile consumer regressions without selecting the whole suite", () => {
  addToolFixtures();
  expect(requiredOfflineSpecs(root)).toEqual([
    { project: "offline", spec: "tests/e2e/offline/debug_record.offline.spec.js" },
    lights,
    { project: "offline-mobile", spec: "tests/e2e/offline/mobile_debug_home.offline.spec.js" },
    { project: "offline-mobile", spec: "tests/e2e/offline/mobile_float_tools.offline.spec.js" },
  ]);
  const calls = [];
  validate(root, [], args => calls.push(args));
  expect(calls.filter(args => args[0] === "offline-spec")).toHaveLength(4);
  expect(verifyReceipt(root).offlineSpecs).toEqual(requiredOfflineSpecs(root));
  writeReceipt({ ...JSON.parse(fs.readFileSync(receiptFile(), "utf8")), offlineSpecs: [lights] });
  expect(() => verifyReceipt(root)).toThrow("lacks required offline coverage");
});

const mobileKeyboard = ["mobile_prepared_list", "mobile_toolbar"].map(name => ({
  project: "offline-mobile", spec: `tests/e2e/offline/${name}.offline.spec.js`,
}));

test.each(["src/js/mobile_layout.js", "src/components/MobileToolbar/index.jsx", "src/components/MobileToolbar/nested/control.js"])(
  "%s selects both mobile keyboard consumer specs", source => {
    writeSpecs(mobileKeyboard);
    addFixture(source);
    expect(selectOfflineSpecs(root)).toEqual(mobileKeyboard);
  },
);

test("a receipt that lacks any one of the selected specs is rejected", () => {
  addSpecs(mobileKeyboard);
  addFixture("src/js/mobile_layout.js");
  validate(root, [], () => {});
  const receipt = verifyReceipt(root);
  expect(receipt.offlineSpecs).toEqual(mobileKeyboard);
  for (const missing of mobileKeyboard) {
    writeReceipt({ ...receipt, offlineSpecs: mobileKeyboard.filter(selection => selection !== missing) });
    expect(() => verifyReceipt(root)).toThrow("lacks required offline coverage");
  }
});

test.each(["src/css/main.css", "src/js/stack_layer.js", "src/js/stack_list_layer.js", "src/js/stack_motion.js", "src/css/article_gestures.css"])(
  "%s selects the stack geometry specs", source => {
    const geometry = ["mobile_prepared_list", "mobile_article_exit", "mobile_article_scrollbar_gutter"].map(name => ({
      project: "offline-mobile", spec: `tests/e2e/offline/${name}.offline.spec.js`,
    }));
    writeSpecs(geometry);
    addFixture(source);
    expect(requiredOfflineSpecs(root)).toEqual(expect.arrayContaining(geometry));
  },
);

test("unrelated sources do not select mobile keyboard specs", () => {
  addFixture("src/js/android_bridge.js");
  addFixture("src/components/MobileToolbarExtra/control.js");
  expect(requiredOfflineSpecs(root)).toEqual([]);
});

test("mixed source groups and explicit selections run each required spec once", () => {
  addToolFixtures();
  addSpecs(mobileKeyboard);
  addFixture("src/js/mobile_layout.js");
  const calls = [];
  validate(root, [], args => calls.push(args), { offlineSpecs: [lights, mobileKeyboard[0], mobileKeyboard[0]] });
  const required = requiredOfflineSpecs(root);
  expect(required).toHaveLength(6);
  expect(calls.filter(args => args[0] === "offline-spec")).toEqual(
    required.map(({ project, spec }) => ["offline-spec", project, spec]),
  );
  expect(verifyReceipt(root).offlineSpecs).toEqual(required);
});

const mobileSpecs = names => names.map(name => ({
  project: "offline-mobile", spec: `tests/e2e/offline/${name}.offline.spec.js`,
}));

// The features a break in each source shows in. The groups may add more specs.
test.each([
  ["article_search", ["mobile_article_shortcut_search", "mobile_home_open_back", "mobile_list_search_filters", "mobile_stack_list_search"]],
  ["article_shortcut_search", ["mobile_article_nested_search", "mobile_article_search_recovery", "mobile_article_shortcut_search",
    "mobile_stack_search_results", "mobile_stack_search_source"]],
  ["list_session", ["mobile_list_failures", "mobile_list_held_rows", "mobile_list_slow_ptt", "mobile_row_locate", "mobile_stack_list_kept",
    "mobile_stack_list_search"]],
  ["board_list_session", ["mobile_board_groups", "mobile_board_open_back", "mobile_list_help_kept", "mobile_stack_board_reveal"]],
  ["navigation_stack", ["mobile_article_exit", "mobile_stack_back_slide_input", "mobile_stack_list_kept", "mobile_stack_reconnect",
    "mobile_stack_search_results", "mobile_stack_tap"]],
  ["stack_handoff", ["mobile_article_exit", "mobile_stack_back_queue", "mobile_stack_back_slide_input", "mobile_stack_not_followed",
    "mobile_stack_reconnect", "mobile_stack_tap"]],
  ...["held_list", "row_identity", "stack_list_layer"].map(name => [name, ["mobile_compose_post_return", "mobile_list_repost_rows",
    "mobile_pinned_only_page", "mobile_row_locate", "mobile_stack_reconnect", "mobile_twin_articles"]]),
  ["page_route", ["mobile_article_open_locate", "mobile_list_held_rows", "mobile_row_locate", "mobile_twin_articles"]],
  ...["article_position", "twin_rows", "shown_list", "stack_list_page"].map(name => [name, ["mobile_article_open_locate",
    "mobile_list_held_rows", "mobile_next_article", "mobile_read_marks", "mobile_row_locate", "mobile_twin_articles"]]),
  ["aid_navigation", ["mobile_aid_miss_box", "mobile_gem_digest", "mobile_jump_list_unread", "mobile_next_article", "mobile_pinned_only_page"]],
  ["command_queue", ["mobile_article_shortcut_search", "mobile_home_open_during_read", "mobile_list_help_kept", "mobile_list_slow_ptt",
    "mobile_stack_back_queue", "mobile_thread_jump"]],
  ...["board_list_session", "command_queue", "list_session"].map(name => [name, ["mobile_article_list_back_slow_ptt",
    "mobile_board_list_back_slow_ptt"]]),
  ...["ansi_parser", "wire_charset", "telnet"].map(name => [name, ["mobile_compose", "mobile_mail_compose"]]),
  ["pttchrome.jsx", ["mobile_alert_close", "mobile_layout", "mobile_stack_reconnect", "mobile_toolbar"]],
])("src/js/%s selects %s", (name, expected) => {
  addFixture(name.includes(".") ? `src/js/${name}` : `src/js/${name}.js`);
  expect(requiredOfflineSpecs(root)).toEqual(expect.arrayContaining(mobileSpecs(expected)));
});

test.each([
  ["term_buf", ["board_list", "easy-reading", "easy-reading-list", "harness", "utf8_wire"]],
  ["command_queue", ["aid_jump", "article_search", "board_list", "next_article"]],
  ["ansi_parser", ["harness", "utf8_wire"]],
])("src/js/%s.js selects the desktop specs %s", (name, expected) => {
  addFixture(`src/js/${name}.js`);
  expect(requiredOfflineSpecs(root)).toEqual(expect.arrayContaining(
    expected.map(spec => ({ project: "offline", spec: `tests/e2e/offline/${spec}.offline.spec.js` }))));
});

const loadingSwipe = ["mobile_board_open_back", "mobile_held_article_back_late_frame", "mobile_home_open_back",
  "mobile_home_page_open_back", "mobile_list_open_back", "mobile_loading_swipe_back", "mobile_next_article_back"].map(name => ({
  project: "offline-mobile", spec: `tests/e2e/offline/${name}.offline.spec.js`,
}));

test.each(["article_gestures", "stack_entry", "sliding_page", "opening_page"])(
  "src/js/%s.js selects the loading page swipe specs", name => {
    addFixture(`src/js/${name}.js`);
    expect(requiredOfflineSpecs(root)).toEqual(expect.arrayContaining(loadingSwipe));
  },
);

const homeOverRoutes = [
  { project: "offline", spec: "tests/e2e/offline/home_dashboard.offline.spec.js" },
  ...["mobile_board_entry_cover", "mobile_home_dashboard", "mobile_home_open_during_read", "mobile_home_page_open_back",
    "mobile_home_routes", "mobile_poll_app_routed"].map(name => ({
    project: "offline-mobile", spec: `tests/e2e/offline/${name}.offline.spec.js`,
  })),
];
const pollSpec = homeOverRoutes.at(-1);

test("src/js/home_dashboard.js selects the home dashboard over routes specs", () => {
  addFixture("src/js/home_dashboard.js");
  expect(requiredOfflineSpecs(root)).toEqual(expect.arrayContaining(homeOverRoutes));
});

test("src/js/term_view.js selects the floating tools specs and the poll hint spec", () => {
  addFixture("src/js/term_view.js");
  expect(requiredOfflineSpecs(root)).toEqual(expect.arrayContaining([lights, pollSpec]));
});

test("changed sources select the specs of every group that names one of them, each once, and no others", () => {
  const sources = ["src/js/navigation_stack.js", "src/js/mobile_layout.js"];
  const groups = loadOfflineSpecGroups().filter(({ files }) => sources.some(source => files.has(source)));
  expect(groups.length).toBeGreaterThan(sources.length);
  const specs = groups.flatMap(group => group.specs);
  const expected = [...new Set(specs.map(({ spec }) => spec))].sort();
  expect(expected.length).toBeLessThan(specs.length);
  writeSpecs(specs);
  sources.forEach(addFixture);
  const required = requiredOfflineSpecs(root);
  expect(required.map(({ spec }) => spec).sort()).toEqual(expected);
  expect(selectOfflineSpecs(root, [specs[0]])).toEqual(required);
});

test("existing receipts without offline selections remain valid for unrelated changes", () => {
  validate(root, [], () => {});
  const receipt = JSON.parse(fs.readFileSync(receiptPath(root), "utf8"));
  delete receipt.offlineSpecs;
  fs.writeFileSync(receiptPath(root), JSON.stringify(receipt));
  expect(verifyReceipt(root).unitPassed).toBe(true);
  expect(requiredOfflineSpecs(root)).toEqual([]);
});

test.each([
  { project: "live", spec: lights.spec },
  { project: "offline-triage", spec: lights.spec },
  { project: "offline", spec: "tests/e2e/core.spec.js" },
  { project: "offline", spec: "tests/e2e/offline/../../../outside.offline.spec.js" },
  { project: "offline", spec: "tests/e2e/offline/*.offline.spec.js" },
  { project: "offline", spec: `${lights.spec};echo` },
  { project: "offline", spec: "--project=live" },
  { project: "offline-mobile", spec: lights.spec },
  { project: "offline-firefox", spec: lights.spec },
])("offline selection $project:$spec is rejected before any execution", selection => {
  addFixture(lights.spec);
  const run = vi.fn();
  expect(() => validate(root, [], run, { offlineSpecs: [selection] })).toThrow(/ordinary offline|does not select/);
  expect(run).not.toHaveBeenCalled();
});

test("a symlink cannot select a spec outside the offline directory", () => {
  fs.mkdirSync(path.join(root, "tests/e2e/offline"), { recursive: true });
  fs.symlinkSync(path.join(root, "source.txt"), path.join(root, lights.spec));
  expect(() => assertOfflineSpecs(root, [lights])).toThrow("escapes tests/e2e/offline");
});

test("a symlinked offline directory cannot make an external spec eligible", () => {
  const external = fs.mkdtempSync(path.join(os.tmpdir(), "outside-offline-"));
  try {
    fs.writeFileSync(path.join(external, "lights_on.offline.spec.js"), "fixture\n");
    fs.mkdirSync(path.join(root, "tests/e2e"), { recursive: true });
    fs.symlinkSync(external, path.join(root, "tests/e2e/offline"), "junction");
    expect(() => assertOfflineSpecs(root, [lights])).toThrow("escapes tests/e2e/offline");
  } finally { fs.rmSync(external, { recursive: true, force: true }); }
});

test("missing files and malformed selection lists fail without running tests", () => {
  expect(() => assertOfflineSpecs(root, [lights])).toThrow("does not exist");
  expect(() => assertOfflineSpecs(root, null)).toThrow("must be a list");
  expect(() => parseOptions(["--offline-spec", "offline"])).toThrow("<project>:<spec>");
  expect(() => parseOptions(["--project", "live"])).toThrow("Use --check");
});

test("mobile and Firefox selections follow their actual project file contracts", () => {
  const mobile = { project: "offline-mobile", spec: addFixture("tests/e2e/offline/mobile_float_tools.offline.spec.js") };
  const firefox = { project: "offline-firefox", spec: addFixture("tests/e2e/offline/selection.offline.spec.js") };
  expect(selectOfflineSpecs(root, [mobile, firefox])).toEqual([mobile, firefox]);
  expect(() => assertOfflineSpecs(root, [{ ...mobile, project: "offline" }])).toThrow("does not select");
});

describe("a validation with failing steps", () => {
  const validateFailing = (failing, { checks = ["build"], offlineSpecs = [lights], error = name => new StepFailed(`${name} failed (exit 1).`) } = {}) => {
    const calls = [];
    let message = "";
    try {
      validate(root, checks, args => {
        const name = args.join(" ");
        calls.push(name);
        if (failing.includes(args[0])) throw error(name);
      }, { offlineSpecs });
    } catch (caught) { ({ message } = caught); }
    return { calls, lines: message.split("\n") };
  };
  const spec = `offline-spec offline ${lights.spec}`;

  it("runs every step, saves no receipt and ends with each failed step and its rerun command", () => {
    addFixture(lights.spec);
    const poll = stageSpec("tests/e2e/offline/mobile_poll.offline.spec.js");
    leaveReceipt();
    const { calls, lines } = validateFailing(["test:unit", "offline-spec", "stress-spec"]);
    expect(calls).toEqual(["lint-staged", "test:unit", "build", spec, `stress-spec offline-mobile ${poll}`]);
    const pin = process.platform === "linux" ? "taskset -c 0 " : "";
    expect(lines).toEqual([
      "Validation failed; no receipt was saved. Failed steps, each with the command that reruns it:",
      "  test:unit: test:unit failed (exit 1).",
      "    yarn test:unit",
      `  offline:${lights.spec}: ${spec} failed (exit 1).`,
      `    yarn playwright test ${lights.spec} --project=offline --retries=0`,
      `  stress offline-mobile:${poll}: stress-spec offline-mobile ${poll} failed (exit 1).`,
      `    PTT_E2E_STRESS=1 ${pin}yarn playwright test ${poll} --project=offline-mobile --retries=0 --workers=4 --repeat-each=3`,
    ]);
    expect(fs.existsSync(receiptFile())).toBe(false);
  });

  it("the rerun command goes through this machine's queue", () => {
    addFixture(lights.spec);
    const queue = addFixture("scripts/when-idle.local.sh");
    const { lines } = validateFailing(["build"]);
    expect(lines.at(-1)).toBe(`    WAIT=1800 bash "${path.join(fs.realpathSync(root), queue)}" yarn build`);
    expect(validateFailing(["offline-spec"]).lines.at(-1)).toContain(`WAIT=1800 ALLOW_WORKTREE_E2E=1 bash "`);
  });

  it("skips the browser steps, by name, once the app does not build", () => {
    addFixture(lights.spec);
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { build: "x", "check:credentials": "x", "test:e2e:usage": "x" } }));
    git(root, "add", "package.json");
    const { calls, lines } = validateFailing(["build"], { checks: ["build", "test:e2e:usage", "check:credentials"] });
    expect(calls).toEqual(["lint-staged", "test:unit", "build", "check:credentials"]);
    expect(lines).toEqual([
      `Skipped, because the app does not build: test:e2e:usage, offline:${lights.spec}`,
      "Validation failed; no receipt was saved. Failed steps, each with the command that reruns it:",
      "  build: build failed (exit 1).",
      "    yarn build",
    ]);
  });

  it("an error that is no test result stops at once and still names the earlier failures", () => {
    addFixture(lights.spec);
    const { calls, lines } = validateFailing(["test:unit", "build"], {
      error: name => (name === "build" ? new Error("yarn is missing") : new StepFailed(`${name} failed (exit 1).`)),
    });
    expect(calls).toEqual(["lint-staged", "test:unit", "build"]);
    expect(lines).toEqual([
      "Validation stopped at build: yarn is missing",
      `Not run: offline:${lights.spec}`,
      "Validation failed; no receipt was saved. Failed steps, each with the command that reruns it:",
      "  test:unit: test:unit failed (exit 1).",
      "    yarn test:unit",
    ]);
  });

  describe("the time limit after a failure", () => {
    // Every step takes `minutes` on the injected clock; those in `failing` fail.
    const validateSlowly = (minutes, failing) => {
      const poll = addFixture("tests/e2e/offline/mobile_poll.offline.spec.js");
      addFixture(lights.spec);
      let clock = 0;
      const calls = [];
      const run = () => validate(root, ["build"], args => {
        calls.push(args.at(-1));
        clock += minutes * 60_000;
        if (failing.includes(args.at(-1))) throw new StepFailed("failed (exit 1).");
      }, { offlineSpecs: [lights, { project: "offline-mobile", spec: poll }], now: () => clock });
      return { calls, run, poll };
    };

    it("starts no step once it has passed since the first failure, and names those left", () => {
      const { calls, run, poll } = validateSlowly(failureLimitMinutes / 2 + 1, ["test:unit", lights.spec]);
      let message = "";
      try { run(); } catch (error) { ({ message } = error); }
      // The step that passes the limit is left to finish.
      expect(calls).toEqual(["lint-staged", "test:unit", "build", lights.spec]);
      expect(message.split("\n")).toEqual([
        `Not run (time limit after a failure): offline-mobile:${poll}`,
        "Validation failed; no receipt was saved. Failed steps, each with the command that reruns it:",
        "  test:unit: failed (exit 1).",
        "    yarn test:unit",
        `  offline:${lights.spec}: failed (exit 1).`,
        `    yarn playwright test ${lights.spec} --project=offline --retries=0`,
      ]);
      expect(fs.existsSync(receiptPath(root))).toBe(false);
    });

    it("still starts a step exactly at the limit", () => {
      const { calls, run, poll } = validateSlowly(failureLimitMinutes / 2, ["test:unit"]);
      expect(run).toThrow(/^Validation failed/);
      expect(calls).toEqual(["lint-staged", "test:unit", "build", lights.spec, poll]);
    });

    it("does not apply without a failure", () => {
      const { calls, run } = validateSlowly(10 * failureLimitMinutes, []);
      run();
      expect(calls).toHaveLength(5);
      expect(verifyReceipt(root).unitPassed).toBe(true);
    });
  });

  it("an edit while it goes on after a failure stops it", () => {
    const calls = [];
    expect(() => validate(root, ["build"], args => {
      calls.push(args[0]);
      if (args[0] !== "test:unit") return;
      fs.writeFileSync(path.join(root, "source.txt"), "a first fix\n");
      git(root, "add", "source.txt");
      throw new StepFailed("yarn test:unit failed (exit 1).");
    })).toThrow(/^Validation stopped at build: Content changed during validation[^]*yarn test:unit failed/);
    expect(calls).toEqual(["lint-staged", "test:unit"]);
  });

  it("a failed test exits 1; a missing command, a signal and an interrupt are no test result", () => {
    addFixture(lights.spec);
    const failure = result => {
      try { runOfflineSpec(root, lights, (_, args) => (args.includes("test") ? result : { status: 0 }), {}); }
      catch (error) { return error; }
      return null;
    };
    expect(failure({ status: 1 })).toBeInstanceOf(StepFailed);
    for (const result of [{ status: 127 }, { status: 130 }, { status: null, signal: "SIGTERM" }, { error: new Error("ENOENT") }]) {
      expect(failure(result)).toBeInstanceOf(Error);
      expect(failure(result)).not.toBeInstanceOf(StepFailed);
    }
    // A server that cannot be stopped would fail every later spec too.
    const stuck = () => runOfflineSpec(root, lights, () => ({ status: 1 }), {});
    expect(stuck).toThrow("Could not stop this checkout's development server");
    try { stuck(); } catch (error) { expect(error).not.toBeInstanceOf(StepFailed); }
  });
});

test("an offline failure invalidates the previous receipt", () => {
  addFixture(lights.spec);
  validate(root, [], () => {});
  expect(() => validate(root, [], args => {
    if (args[0] === "offline-spec") throw new Error("Offline failed");
  }, { offlineSpecs: [lights] })).toThrow("Offline failed");
  expect(fs.existsSync(receiptPath(root))).toBe(false);
});

test("the offline runner selects this checkout's CLI and cleans up on both success and failure", () => {
  addFixture(lights.spec);
  for (const exit of [0, 1]) {
    const spawn = vi.fn((_file, args) => ({ status: args.includes("test") ? exit : 0 }));
    if (exit) expect(() => runOfflineSpec(root, lights, spawn, {})).toThrow("Offline validation command failed");
    else runOfflineSpec(root, lights, spawn, {});
    const [before, testRun, after] = spawn.mock.calls;
    expect(before[1]).toEqual([path.join(root, "scripts", "kill-dev-server.js"), "--own"]);
    expect(after[1]).toEqual(before[1]);
    expect(testRun[0]).toBe(process.execPath);
    expect(testRun[1][0]).toBe(path.join(root, "node_modules", "@playwright", "test", "cli.js"));
    expect(new RegExp(testRun[1][2]).test(path.resolve(root, lights.spec))).toBe(true);
    expect(new RegExp(testRun[1][2]).test(path.resolve(root, lights.spec) + ".other")).toBe(false);
    expect(testRun[1]).toContain("--project=offline");
    expect(testRun[2].env.PTT_E2E_FRESH_SERVER).toBe("1");
    expect(testRun[2].env.ALLOW_WORKTREE_E2E).toBeUndefined();
  }
});

test("only the existing shared queue authorizes the runner's worktree override", () => {
  addFixture(lights.spec);
  const spawn = vi.fn(() => ({ status: 0 }));
  runOfflineSpec(root, lights, spawn, { CI: "true", WHEN_IDLE_HELD: "1" });
  expect(spawn.mock.calls[1][2].env.ALLOW_WORKTREE_E2E).toBeUndefined();
  addFixture("scripts/when-idle.local.sh");
  spawn.mockClear();
  runOfflineSpec(root, lights, spawn, { WHEN_IDLE_HELD: "1" });
  expect(spawn.mock.calls[1][2].env.ALLOW_WORKTREE_E2E).toBe("1");
});

test("commit validation requests a fresh server while ordinary Playwright use retains its default", () => {
  const require = createRequire(import.meta.url);
  const configPath = require.resolve("../../playwright.config.js");
  try {
    for (const [flag, expected] of [["1", false], ["0", true]]) {
      vi.stubEnv("VITEST", "true");
      vi.stubEnv("PTT_E2E_FRESH_SERVER", flag);
      delete require.cache[configPath];
      expect(require(configPath).webServer.reuseExistingServer).toBe(expected);
    }
  } finally {
    delete require.cache[configPath];
    vi.unstubAllEnvs();
  }
});

test("a stress run frees only the dev server from its CPU pin", () => {
  const require = createRequire(import.meta.url);
  const configPath = require.resolve("../../playwright.config.js");
  const command = flag => {
    vi.stubEnv("VITEST", "true");
    vi.stubEnv("PTT_E2E_STRESS", flag);
    delete require.cache[configPath];
    return require(configPath).webServer.command;
  };
  try {
    const plain = "node node_modules/vite/bin/vite.js";
    expect(command("")).toBe(plain);
    expect(command("1")).toBe(process.platform === "linux" ? `taskset -c 0-${os.cpus().length - 1} ${plain}` : plain);
  } finally {
    delete require.cache[configPath];
    vi.unstubAllEnvs();
  }
});

describe("offline spec groups", () => {
  const repo = path.resolve(import.meta.dirname, "../..");
  const folder = path.join(repo, "scripts/offline-spec-groups");
  const spec = "tests/e2e/offline/lights_on.offline.spec.js";
  const load = files => {
    const groups = path.join(root, "groups");
    fs.mkdirSync(groups);
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(groups, name), text);
    return loadOfflineSpecGroups(groups);
  };

  it("reads files, folders and specs from one file per group", () => {
    expect(load({ "b.txt": `src/js/b.js\n${spec}\n`, "a-group.txt": `# Why.\nindex.html\nsrc/js/part/\n\n${mobileKeyboard[0].spec}\n` })).toEqual([
      { name: "a-group", files: new Set(["index.html"]), prefixes: ["src/js/part/"], specs: [mobileKeyboard[0]] },
      { name: "b", files: new Set(["src/js/b.js"]), prefixes: [], specs: [lights] },
    ]);
  });

  it.each([
    ["is empty", ""],
    ["has only a comment", "# src/js/a.js\n"],
    ["has no spec", "src/js/a.js\n"],
    ["has no source", `${spec}\n`],
    ["has two paths on a line", `src/js/a.js src/js/b.js\n${spec}\n`],
    ["has a comma", `src/js/a.js,\n${spec}\n`],
    ["has a merge marker", `src/js/a.js\n=======\n${spec}\n`],
    ["has a test that is no offline spec", `src/js/a.js\ntests/e2e/core.spec.js\n${spec}\n`],
  ])("a group file that %s fails with its name", (_, text) => {
    expect(() => load({ "good.txt": `src/js/a.js\n${spec}\n`, "wrong-one.txt": text })).toThrow("wrong-one.txt");
  });

  it("a stray file and an empty folder fail", () => {
    expect(() => load({ "group.txt.orig": `src/js/a.js\n${spec}\n` })).toThrow("group.txt.orig");
    expect(() => loadOfflineSpecGroups(path.join(root, ".git/empty-hooks"))).toThrow("empty-hooks");
  });

  // Sorted lines let two branches add to one group without a merge conflict.
  it.each(fs.readdirSync(folder))("%s lists sorted, existing sources, then sorted, existing specs", file => {
    const lines = fs.readFileSync(path.join(folder, file), "utf8").split("\n").filter(line => line && !line.startsWith("#"));
    const specs = lines.filter(line => line.startsWith("tests/"));
    const sources = lines.filter(line => !line.startsWith("tests/"));
    expect(lines).toEqual([...new Set(sources)].sort().concat([...new Set(specs)].sort()));
    expect(lines.filter(line => !fs.existsSync(path.join(repo, line)))).toEqual([]);
    assertOfflineSpecs(repo, loadOfflineSpecGroups().find(({ name }) => `${name}.txt` === file).specs);
  });
});

describe("staged sources that no offline spec group covers", () => {
  const uncovered = "src/js/zz_unlisted_module.js";
  const stops = `No offline spec group covers: ${uncovered}`;
  let log;
  beforeEach(() => { log = vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());

  it("are the src/js scripts outside every group, message files aside", () => {
    expect(uncoveredSources(["src/js/page_route.js", uncovered, "README.md", "src/css/other.css",
      "src/js/en_US_messages.js", "src/js/zh_TW_messages.js", "src/js/zz_notes.txt", "src/js/zz/part.css"]))
      .toEqual([uncovered]);
  });

  it("stop the validation before anything runs, naming the ways out, a group file first", () => {
    addFixture(uncovered);
    leaveReceipt();
    const calls = [];
    let message = "";
    try { validate(root, ["build"], args => calls.push(args)); }
    catch (error) { message = error.message; }
    expect(message).toContain(stops);
    const ways = ["scripts/offline-spec-groups/", "--offline-spec", "test:e2e:usage", "--no-offline-spec"].map(way => message.indexOf(way));
    expect(ways.every((at, index) => at > (ways[index - 1] ?? 0))).toBe(true);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an offline spec", [], { offlineSpecs: [lights] }],
    ["the usage suite", ["test:e2e:usage"], {}],
    ["the offline suite", ["test:e2e:offline"], {}],
    ["an offline suite variant", ["test:e2e:offline:firefox"], {}],
  ])("run once the author chose %s", (_, checks, options) => {
    addSpecs([lights]);
    addFixture(uncovered);
    expect(validate(root, checks, () => {}, options).noOfflineSpec).toBeUndefined();
  });

  it("run with --no-offline-spec, whose reason is printed and kept in the receipt", () => {
    addFixture(uncovered);
    const options = parseOptions(["--no-offline-spec", " nothing on screen changes "]);
    expect(validate(root, [], () => {}, options).noOfflineSpec).toBe("nothing on screen changes");
    expect(log.mock.calls.join("\n")).toContain("No offline spec chosen: nothing on screen changes");
    expect(verifyReceipt(root).noOfflineSpec).toBe("nothing on screen changes");
  });

  it.each([[""], ["   "], ["--check"]])("--no-offline-spec refuses the reason %j", reason => {
    expect(() => parseOptions(["--no-offline-spec", reason])).toThrow("non-empty reason");
  });

  it("stop a GitHub trial before the push, unless a reason is given", async () => {
    addFixture(uncovered);
    const guard = vi.fn();
    const trial = vi.fn(async () => trialRun);
    await expect(onGithub({}, { guard, trial })).rejects.toThrow(stops);
    expect([guard.mock.calls, trial.mock.calls]).toEqual([[], []]);
    expect((await onGithub({ noOfflineSpec: "no screen" }, { guard, trial })).noOfflineSpec).toBe("no screen");
  });

  it("do not include a deleted file", () => {
    addFixture(uncovered);
    git(root, "commit", "-qm", "Existing module");
    git(root, "rm", "-q", uncovered);
    expect(() => validate(root, [], () => {})).not.toThrow();
  });

  describe("while a merge is in progress", () => {
    const shared = "src/js/zz_shared.js";
    const write = (file, content) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
      git(root, "add", file);
    };
    const commit = message => git(root, "commit", "-qm", message);
    // The branch and the other side each commit on top of a shared start, then merge without committing.
    function merge(theirs) {
      write(shared, "start\n");
      commit("Start");
      git(root, "switch", "-qc", "other");
      for (const [file, content] of Object.entries(theirs)) write(file, content);
      commit("Their work");
      git(root, "switch", "-q", "-");
      write("src/js/zz_ours.js", "ours\n");
      write(shared, "our line\n");
      commit("Our work");
      spawnSync("git", ["merge", "--no-commit", "--no-ff", "other"], { cwd: root });
      expect(git(root, "rev-parse", "--verify", "MERGE_HEAD")).toBeTruthy();
    }

    it("a file only the other side changed does not stop it", () => {
      merge({ "src/js/zz_theirs.js": "theirs\n" });
      expect(() => validate(root, [], () => {})).not.toThrow();
    });

    it("an uncovered file resolved by hand does, and it alone is named", () => {
      merge({ "src/js/zz_theirs.js": "theirs\n", [shared]: "their line\n" });
      write(shared, "both lines\n");
      expect(() => validate(root, [], () => {})).toThrow(`No offline spec group covers: ${shared}\n`);
    });
  });

  it("stop the command before it runs or queues anything; the reason survives the restart in the queue", () => {
    addFixture(uncovered);
    fs.mkdirSync(path.join(root, "scripts"));
    fs.writeFileSync(path.join(root, "scripts", "when-idle.local.sh"), [
      'if [ "$1" = --status ]; then echo \'{"version":1,"holder":null,"waiting":[],"busy":null}\'; exit 0; fi',
      'shift 2; printf "[%s]" "$@"; exit 5'].join("\n"));
    const entry = path.join(__dirname, "..", "..", "scripts", "verify-commit.mjs");
    const env = { ...process.env };
    delete env.WHEN_IDLE_HELD;
    const run = (...args) => spawnSync(process.execPath, [entry, ...args], { cwd: root, env, encoding: "utf8" });
    for (const where of ["local", "github", "auto"]) {
      const stopped = run("--where", where, "--check", "build");
      expect([stopped.status, stopped.stdout]).toEqual([1, ""]);
      expect(stopped.stderr).toContain(stops);
    }
    const chosen = run("--no-offline-spec", "no screen changes", "--where", "local");
    expect([chosen.status, chosen.stdout]).toEqual([5, "[--no-offline-spec][no screen changes][--where][local]"]);
  });

  it("are none when every staged source is covered", () => {
    expect(uncoveredSources(["src/js/page_route.js", "docs/local-validation.md"])).toEqual([]);
  });

  it.each(["page_route.js", "twin_rows.js", "list_session.js", "board_list_session.js", "held_list.js", "aid_navigation.js",
    "next_article.js", "home_dashboard.js", "command_queue.js", "term_buf.js", "pttchrome.jsx"])(
    "covers core module %s by at least one group", name => {
      expect(uncoveredSources([`src/js/${name}`])).toEqual([]);
    });
});

describe("fixture-reading offline specs", () => {
  const specs = ["tests/e2e/offline/a.offline.spec.js", "tests/e2e/offline/mobile_b.offline.spec.js", "tests/e2e/offline/c.offline.spec.js"];
  const files = {
    [specs[0]]: "const fx = require('../../unit/fixtures/x/one.json');",
    [specs[1]]: "const { load } = require('../helpers/loader');",
    [specs[2]]: "require('../helpers/other'); const t = `./nothing`;",
    "tests/e2e/helpers/loader.js": "module.exports.load = () => fs.readFileSync(path.join(__dirname, '../../unit/fixtures/x/two.json'));\nrequire('../../unit/fixtures/x/two.json');",
    "tests/e2e/helpers/other.js": "module.exports = 1;",
  };
  const read = file => files[file] ?? null;

  it("selects specs that require a staged fixture directly or through one helper", () => {
    expect(fixtureOfflineSpecs(["tests/unit/fixtures/x/one.json"], specs, read))
      .toEqual([{ project: "offline", spec: specs[0] }]);
    expect(fixtureOfflineSpecs(["tests/unit/fixtures/x/two.json"], specs, read))
      .toEqual([{ project: "offline-mobile", spec: specs[1] }]);
  });

  it("selects nothing for an unreferenced fixture, a staged script or no staged test file", () => {
    expect(fixtureOfflineSpecs(["tests/unit/fixtures/x/zzz.json"], specs, read)).toEqual([]);
    expect(fixtureOfflineSpecs(["tests/e2e/helpers/loader.js", "src/js/a.js"], specs, read)).toEqual([]);
  });

  it("selects specs that name the directory directly holding a staged fixture, not a higher ancestor", () => {
    const byDirectory = {
      [specs[0]]: "require('../helpers/scene');",
      [specs[1]]: "const dir = path.join(__dirname, '../../unit/fixtures/x/');",
      [specs[2]]: "require('../helpers/wide');",
      "tests/e2e/helpers/scene.js": "const DIR = path.join(__dirname, '../../unit/fixtures/x');",
      "tests/e2e/helpers/wide.js": "path.join(__dirname, '../../unit/fixtures'); path.join(__dirname, '../../unit'); require('../..');",
    };
    expect(fixtureOfflineSpecs(["tests/unit/fixtures/x/one.json"], specs, file => byDirectory[file] ?? null))
      .toEqual([{ project: "offline", spec: specs[0] }, { project: "offline-mobile", spec: specs[1] }]);
  });

  it("selects the real message inbox spec for a staged waterball fixture and dedupes with the table", () => {
    const repo = path.resolve(import.meta.dirname, "../..");
    const spec = "tests/e2e/offline/message_inbox.offline.spec.js";
    const fixture = "tests/unit/fixtures/ptt_src_screens/waterball_chat_replies.json";
    git(root, "init");
    fs.mkdirSync(path.join(root, "tests/e2e/offline"), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(root, fixture)), { recursive: true });
    fs.copyFileSync(path.join(repo, spec), path.join(root, spec));
    fs.writeFileSync(path.join(root, fixture), "{}");
    git(root, "add", "-A");
    expect(requiredOfflineSpecs(root)).toEqual([{ project: "offline", spec }]);
    fs.mkdirSync(path.join(root, "src/js"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/js/waterball_reply.js"), "");
    git(root, "add", "-A");
    expect(requiredOfflineSpecs(root)).toEqual([{ project: "offline", spec }]);
  });

  it("maps message_inbox.js and waterball_reply.js to the message inbox spec", () => {
    expect(uncoveredSources(["src/js/message_inbox.js", "src/js/waterball_reply.js"])).toEqual([]);
  });
});

describe("stress runs of new or changed offline specs", () => {
  const spec = name => `tests/e2e/offline/${name}.offline.spec.js`;
  const poll = { project: "offline-mobile", spec: spec("mobile_board_poll") };

  it("selects added, changed and renamed top-level offline specs with the reason", () => {
    const plan = stressPlan([
      { status: "M", file: spec("lights_on") },
      { status: "A", file: spec("mobile_board_poll") },
      { status: "R087", file: spec("renamed") },
      { status: "M", file: "tests/e2e/helpers/fixtures.js" },
      { status: "A", file: "tests/e2e/offline/nested/x.offline.spec.js" },
      { status: "A", file: "tests/e2e/core.spec.js" },
      { status: "D", file: spec("deleted") },
    ]);
    expect(plan).toEqual({
      stressed: [
        { project: "offline", spec: spec("lights_on"), reason: "changed" },
        { ...poll, reason: "added" },
        { project: "offline", spec: spec("renamed"), reason: "renamed" },
      ],
      overCap: [],
    });
  });

  it("stresses at most the cap and leaves the rest to one plain run", () => {
    const entries = ["a", "b", "c", "d", "e", "f", "g"].map(name => ({ status: "M", file: spec(name) }));
    const plan = stressPlan(entries, 5);
    expect(plan.stressed.map(selection => selection.spec)).toEqual(["a", "b", "c", "d", "e"].map(spec));
    expect(plan.overCap.map(selection => selection.spec)).toEqual(["f", "g"].map(spec));
    const message = stressPlanMessage(plan, "0");
    expect(message).toContain("pinned to CPU 0, 4 workers, 3 repeats, no retries");
    expect(message).toContain(`offline:${spec("a")} - changed in the staged diff`);
    expect(message).toContain(`Not stressed (over the ${specStress.maxSpecs}-spec cap; each runs once):`);
    expect(stressPlanMessage({ stressed: [], overCap: [] })).toBe("");
  });

  it("reads the staged diff: renames by their new path, deletions and unstaged edits ignored", () => {
    addFixture(lights.spec);
    addFixture(spec("old_name"));
    addFixture(spec("gone"));
    git(root, "mv", spec("old_name"), spec("new_name"));
    git(root, "rm", "-q", spec("gone"));
    stageSpec(poll.spec);
    fs.writeFileSync(path.join(root, lights.spec), "unstaged edit\n");
    expect(stressedOfflineSpecs(root).stressed).toEqual([
      { ...poll, reason: "added" },
      { project: "offline", spec: spec("new_name"), reason: "renamed" },
    ]);
  });

  // A staged changed spec that is also selected, and a staged new one.
  const validateStaged = (checks = [], run = () => {}) => {
    addFixture(lights.spec);
    stageSpecs([lights.spec, poll.spec]);
    validate(root, checks, run, { offlineSpecs: [lights] });
    return verifyReceipt(root);
  };

  it("runs a staged spec pinned and repeated in place of its single run and records it", () => {
    const calls = [];
    const receipt = validateStaged(["build"], args => calls.push(args));
    expect(calls).toEqual([["lint-staged"], ["test:unit"], ["build"],
      ["stress-spec", lights.project, lights.spec], ["stress-spec", poll.project, poll.spec]]);
    expect(receipt.offlineSpecs).toEqual([lights, poll]);
    expect(receipt.stressedSpecs.map(({ project, spec: file, repeatEach, workers }) => ({ project, spec: file, repeatEach, workers })))
      .toEqual([lights, poll].map(selection => ({ ...selection, repeatEach: 3, workers: 4 })));
  });

  it.each([
    ["without one spec's stress run", receipt => ({ stressedSpecs: [receipt.stressedSpecs[0]] }), "lacks the stress run"],
    ["without any stress run", () => ({ stressedSpecs: undefined }), "lacks the stress run"],
    ["with too few repeats", receipt => ({ stressedSpecs: receipt.stressedSpecs.map(entry => ({ ...entry, repeatEach: 1 })) }), "lacks the stress run"],
    ["without a stressed spec among its specs", () => ({ offlineSpecs: [lights] }), "lacks required offline coverage"],
  ])("a receipt %s is rejected", (_, change, message) => {
    const receipt = validateStaged();
    writeReceipt({ ...receipt, ...change(receipt) });
    expect(() => verifyReceipt(root)).toThrow(message);
  });

  it("a failing stress run saves no receipt", () => {
    leaveReceipt();
    stageSpec(poll.spec);
    expect(() => validate(root, [], args => {
      if (args[0] === "stress-spec") throw new Error("Offline validation command failed (exit 1).");
    })).toThrow("exit 1");
    expect(fs.existsSync(receiptFile())).toBe(false);
  });

  it("touched specs over the cap still run once and are required in the receipt", () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    stageSpecs(names.map(spec));
    const calls = [];
    validate(root, [], args => calls.push(args));
    expect(calls.filter(args => args[0] === "stress-spec")).toHaveLength(specStress.maxSpecs);
    expect(calls.filter(args => args[0] === "offline-spec")).toEqual([["offline-spec", "offline", spec("f")]]);
    const receipt = verifyReceipt(root);
    writeReceipt({ ...receipt, offlineSpecs: receipt.offlineSpecs.slice(1) });
    expect(() => verifyReceipt(root)).toThrow("lacks required offline coverage");
  });

  it("the stress runner pins the Playwright CLI with taskset, repeats without retries and bounds the time", () => {
    addFixture(poll.spec);
    const stress = { ...specStress, cpu: "0" };
    const spawn = vi.fn(() => ({ status: 0, stdout: "Total: 6 tests in 1 file\n" }));
    runOfflineSpec(root, poll, spawn, {}, stress);
    const [before, , testRun, after] = spawn.mock.calls;
    expect(before[0]).toBe(process.execPath);
    expect(after[0]).toBe(process.execPath);
    expect(testRun[0]).toBe("taskset");
    expect(testRun[1].slice(0, 4)).toEqual(["-c", "0", process.execPath,
      path.join(root, "node_modules", "@playwright", "test", "cli.js")]);
    expect(testRun[1]).toEqual(expect.arrayContaining(["--project=offline-mobile", "--retries=0", "--workers=4", "--repeat-each=3"]));
    expect(testRun[1]).toContain(`--global-timeout=${20 * 60 * 1000}`);
    expect(testRun[2].timeout).toBe(20 * 60 * 1000 + stressKillGraceMs);
    expect(testRun[2].killSignal).toBe("SIGKILL");
    expect(testRun[2].env.PTT_E2E_FRESH_SERVER).toBe("1");
    expect(testRun[2].env.PTT_E2E_STRESS).toBe("1");

    spawn.mockClear();
    runOfflineSpec(root, poll, spawn, {});
    expect(spawn.mock.calls[1][2].env.PTT_E2E_STRESS).toBeUndefined();

    spawn.mockClear();
    runOfflineSpec(root, poll, spawn, {}, { ...stress, cpu: null });
    expect(spawn.mock.calls[2][0]).toBe(process.execPath);
    expect(spawn.mock.calls[2][1]).toContain("--repeat-each=3");

    for (const [code, message] of [["ETIMEDOUT", "Time limit reached"], ["ENOENT", "taskset (util-linux) is required"]]) {
      const failing = vi.fn((command) => (command === "taskset" ? { error: Object.assign(new Error(code), { code }) } : { status: 0 }));
      expect(() => runOfflineSpec(root, poll, failing, {}, stress)).toThrow(message);
      // A stress run over its time is a result; a missing taskset is not.
      try { runOfflineSpec(root, poll, failing, {}, stress); } catch (error) { expect(error instanceof StepFailed).toBe(code === "ETIMEDOUT"); }
      expect(failing).toHaveBeenCalledTimes(8);
    }
  });

  // Stands in for Playwright: lists `tests` tests, then runs as `run(env)` does.
  const playwright = (tests, run = () => ({ status: 0 })) => vi.fn((_command, args, options) => {
    if (args.includes("--list")) {
      return tests === null ? { status: 1, stdout: "" } : { status: 0, stdout: `Listing tests:\nTotal: ${tests} tests in 1 file\n` };
    }
    return args.includes("test") ? run(options.env) : { status: 0 };
  });
  const testRunOf = spawn => spawn.mock.calls.find(([, args]) => args.includes("test") && !args.includes("--list"));

  it.each([
    ["a small spec keeps the floor", 6, 20],
    ["222 tests with repeats get 12 seconds each", 222, 45],
    ["a failed listing falls back to a long limit", null, 60],
  ])("the time limit: %s", (_, tests, minutes) => {
    addFixture(poll.spec);
    const spawn = playwright(tests);
    runOfflineSpec(root, poll, spawn, {}, { ...specStress, cpu: "0" });
    const list = spawn.mock.calls.find(([, args]) => args.includes("--list"));
    expect(list[1]).toEqual(expect.arrayContaining(["--project=offline-mobile", "--repeat-each=3"]));
    expect(testRunOf(spawn)[1]).toContain(`--global-timeout=${minutes * 60_000}`);
    expect(testRunOf(spawn)[2].timeout).toBe(minutes * 60_000 + stressKillGraceMs);
  });

  it("a run stopped at its limit says so, with the spec, the time and the finished tests", () => {
    addFixture(poll.spec);
    const stopped = failed => playwright(222, env => {
      fs.writeFileSync(env.PTT_E2E_PROGRESS, JSON.stringify({ status: "timedout", total: 222, finished: 150, failed }));
      return { status: 1 };
    });
    const run = spawn => {
      try { runOfflineSpec(root, poll, spawn, {}, { ...specStress, cpu: null }); } catch (error) { return error; }
      return null;
    };
    const error = run(stopped(3));
    expect(error).toBeInstanceOf(StepFailed);
    expect(error.timeLimit).toBe(true);
    expect(error.message).toMatch(new RegExp(`^Time limit reached \\(45 min\\): ${poll.spec} was stopped after \\d+\\.\\d min ` +
      "with 150 of 222 tests finished\\. 3 failed before the stop: real failures\\. Failures from the stop on are its result\\.$"));
    expect(run(stopped(0)).message).not.toContain("failed before the stop");
    // A run that had to be killed left no count.
    const killed = run(playwright(222, () => ({ error: Object.assign(new Error("t"), { code: "ETIMEDOUT" }) })));
    expect(killed.message).toContain("with an unknown number of tests finished");
    // A failed test within the limit stays an ordinary failure.
    expect(run(playwright(222, () => ({ status: 1 }))).message).toContain("Offline validation command failed");
  });

  it("the failure report of a stopped stress run starts with the time limit", () => {
    stageSpecs([poll.spec]);
    let message = "";
    try {
      validate(root, [], args => {
        if (args[0] !== "stress-spec") return;
        throw Object.assign(new StepFailed("Time limit reached (45 min): stopped."), { timeLimit: true });
      });
    } catch (error) { message = error.message; }
    expect(message.split("\n")[0]).toBe("Time limit reached (45 min): stopped.");
  });
});

describe("a trial run on GitHub", () => {
  const poll = { project: "offline-mobile", spec: "tests/e2e/offline/mobile_poll.offline.spec.js" };
  const change = (file, content) => {
    fs.writeFileSync(path.join(root, file), content);
    git(root, "add", file);
  };

  it("formats and guards first, sends exactly the staged tree and coverage, and saves where it ran", async () => {
    addToolFixtures();
    stageSpec(poll.spec);
    const steps = [];
    const receipt = await validateOnGithub(root, ["build"], {}, {
      run: args => { steps.push(args[0]); change("source.txt", "formatted\n"); },
      guard: () => steps.push("guard"),
      trial: async (_, plan, jobs) => { steps.push("trial", plan, jobs.map(job => job.name)); return trialRun; },
    });
    const { tree } = snapshot(root);
    expect(steps).toEqual(["lint-staged", "guard", "trial", {
      slug: git(root, "branch", "--show-current"), tree, checks: ["build"], offlineSpecs: requiredOfflineSpecs(root), stressedSpecs: [poll],
    }, ["unit", "checks", "offline-1", "stress-1"]]);
    expect(receipt).toEqual(expect.objectContaining({ where: "github", trial: trialRun, tree, unitPassed: true, checks: ["build"] }));
    expect(receipt.stressedSpecs).toEqual([{ ...poll, repeatEach: 3, workers: 4, cpu: "0" }]);
    expect(verifyReceipt(root)).toEqual(receipt);
  });

  it("the receipt authorizes only the same HEAD and staged tree", async () => {
    await onGithub();
    change("source.txt", "edited later\n");
    expect(() => verifyReceipt(root)).toThrow("stale or invalid");
    await onGithub();
    git(root, "commit", "-qm", "Same tree, new HEAD");
    expect(() => verifyReceipt(root)).toThrow("stale or invalid");
  });

  it.each([
    ["every required spec", receipt => ({ offlineSpecs: receipt.offlineSpecs.slice(1) }), "lacks required offline coverage"],
    ["the stress run", () => ({ stressedSpecs: [] }), "lacks the stress run"],
    ["a run id", () => ({ trial: {} }), "names no GitHub run"],
  ])("the receipt still needs %s", async (_, change, message) => {
    addToolFixtures();
    stageSpec(poll.spec);
    const receipt = await onGithub();
    writeReceipt(receipt);
    expect(() => verifyReceipt(root)).not.toThrow();
    writeReceipt({ ...receipt, ...change(receipt) });
    expect(() => verifyReceipt(root)).toThrow(message);
  });

  it("a failed run or guard, and content staged meanwhile, leave no receipt", async () => {
    leaveReceipt();
    await expect(onGithub({}, { trial: async () => { throw new Error("unit: failed"); } })).rejects.toThrow("unit: failed");
    expect(fs.existsSync(receiptFile())).toBe(false);
    const trial = vi.fn();
    await expect(onGithub({}, { guard: () => { throw new Error("credential"); }, trial })).rejects.toThrow("credential");
    expect(trial).not.toHaveBeenCalled();
    await expect(onGithub({}, { trial: async () => { change("source.txt", "meanwhile\n"); return trialRun; } })).rejects.toThrow("Content changed");
    expect(fs.existsSync(receiptFile())).toBe(false);
  });

  it("--where takes local, github or auto, and defaults to auto", () => {
    expect(parseOptions(["--check", "build"]).where).toBe("auto");
    expect(parseOptions(["--where", "github"]).where).toBe("github");
    expect(() => parseOptions(["--where", "cloud"])).toThrow("--where local, github or auto");
  });

  it("without GitHub the entry waits in the local queue, telling it how long the run takes", () => {
    fs.mkdirSync(path.join(root, "scripts"));
    fs.writeFileSync(path.join(root, "scripts", "when-idle.local.sh"), [
      'if [ "$1" = --status ]; then echo \'{"version":1,"holder":null,"waiting":[],"busy":null}\'; exit 0; fi',
      'shift 2; echo "queued $WHEN_IDLE_ESTIMATE $*"; exit 5'].join("\n"));
    const entry = path.join(__dirname, "..", "..", "scripts", "verify-commit.mjs");
    const env = { ...process.env };
    delete env.WHEN_IDLE_HELD;
    // This repository has no origin, so GitHub is out of reach.
    const run = (...args) => spawnSync(process.execPath, [entry, ...args], { cwd: root, env, encoding: "utf8" });
    const auto = run("--where", "auto", "--check", "build");
    expect(auto.status).toBe(5);
    expect(auto.stdout).toMatch(/GitHub cannot be reached\.\nRunning locally\.\nqueued 178 --check build --where local\n$/);
    expect(run("--where", "local").stdout).toBe("queued 168 --where local\n");
    const github = run("--where", "github");
    expect([github.status, github.stdout, github.stderr]).toEqual([1, "", "GitHub cannot be reached. Use --where local.\n"]);
  });

  it("--collect needs no staged files, leaves the index alone and takes only a run id", () => {
    const entry = path.join(__dirname, "..", "..", "scripts", "verify-commit.mjs");
    fs.writeFileSync(path.join(root, "source.txt"), "unstaged\n");
    const before = git(root, "status", "--porcelain");
    for (const args of [["--collect", "abc"], ["--collect", "77", "--check"]]) {
      const result = spawnSync(process.execPath, [entry, ...args], { cwd: root, encoding: "utf8" });
      expect([result.status, result.stderr]).toEqual([1, expect.stringContaining("--collect <run id>")]);
    }
    expect(git(root, "status", "--porcelain")).toBe(before);
  });

  it("a local receipt says so", () => {
    expect(validate(root, [], () => {}).where).toBe("local");
  });
});

describe("usage test warning", () => {
  it.each(["src/js/page_route.js", "src/components/MobileToolbar/index.jsx"])("warns for %s without a usage test", file => {
    expect(usageTestWarning([file])).toContain("No usage test changed");
    expect(usageTestWarning([file, "tests/e2e/usage/home_open_board.usage.spec.js"])).toBe("");
  });

  it("stays quiet for other files", () => {
    expect(usageTestWarning(["src/css/main.css", "scripts/ci-status.mjs"])).toBe("");
  });

  it("is printed by validation without failing it", () => {
    addFixture("src/js/zz_new.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    validate(root, [], () => {}, { noOfflineSpec: "a new file nothing uses" });
    expect(warn.mock.calls.join("\n")).toContain("No usage test changed");
    expect(verifyReceipt(root).tree).toBeTruthy();
    warn.mockRestore();
    log.mockRestore();
  });
});
