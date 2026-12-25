// Every offline and usage test keeps what the app did and leaves it in
// ptt-trace.txt when it fails (tests/e2e/helpers/ptt_trace.js,
// docs/test-reproduction-tools.md), and no test that may meet the real PTT
// does: its keys would include a password. Static scan, like
// tests/unit/e2e_no_bare_sleep.test.js.
import fs from "fs";
import path from "path";
import { offlineSpecFiles, e2eProjectFiles, E2E_DIR } from "../../scripts/e2e-project-files.mjs";
import config from "../../playwright.config.js";
import { TRACED, Trace } from "../e2e/helpers/ptt_trace.js";

const HELPER = "helpers/ptt_trace.js";
const files = [...new Set([
  ...offlineSpecFiles().map((f) => `offline/${f}`),
  ...e2eProjectFiles("offline-usage"),
  ...["usage", "helpers"].flatMap((dir) =>
    fs.readdirSync(path.join(E2E_DIR, dir)).filter((f) => f.endsWith(".js")).map((f) => `${dir}/${f}`)),
])].filter((f) => f !== HELPER);

const RULES = {
  "opens a context the trace does not see: traceContext(await browser.newContext(...), testInfo)": (src) =>
    src.split(/\bbrowser\.newContext\(/).slice(0, -1).some((before) => !/\btraceContext\(\s*await\s+$/.test(before)),
  "replaces the trace": (src) => /__pttTrace\s*=[^=]/.test(src),
  "keeps a log of its own for a failure: the trace has it, and traceNote() adds to it": (src) =>
    /\b(startTrace|recordSearchTaps)\b/.test(src) || attachesOwnLog(src),
};

// An attach() of anything but an image.
function attachesOwnLog(src) {
  return [...src.matchAll(/\b(?:info|testInfo|test\.info\(\))\.attach\(/g)]
    .some((match) => !/contentType:\s*['"`]image\//.test(src.slice(match.index, src.indexOf(");", match.index))));
}

const STEP_C = "written before the trace; to be replaced by it once the branches that change these files are merged";
const EXCEPTIONS = {
  "helpers/fixtures.js": "the one login of the live suite, which is never traced",
  "helpers/attach_json.js": "attaches what a test measured, not what the app did",
  "helpers/native_grid_guard.js": "attaches the grid cells it measured, which the trace does not hold",
  "offline/easy-reading.offline.spec.js": "attaches the caller of each paging request, which the trace does not hold",
  "helpers/debug_trace.js": STEP_C,
  "offline/mobile_next_article_back.offline.spec.js": STEP_C,
  "offline/mobile_held_article_back_late_frame.offline.spec.js": STEP_C,
  "offline/mobile_list_slow_ptt.offline.spec.js": STEP_C,
  "helpers/search_tap_diagnostics.js": STEP_C,
  "offline/mobile_article_list_tap.offline.spec.js": STEP_C,
  "offline/mobile_article_nested_search.offline.spec.js": STEP_C,
  "offline/mobile_article_search_recovery.offline.spec.js": STEP_C,
};

const broken = (src) => Object.keys(RULES).filter((rule) => RULES[rule](src));
const read = (f) => fs.readFileSync(path.join(E2E_DIR, f), "utf8");

describe("every offline and usage test leaves a trace when it fails", () => {
  test("the traced projects are exactly these, and all of them exist", () => {
    expect(TRACED).toEqual([
      "offline", "offline-mobile", "offline-usage", "offline-firefox",
      "offline-slow", "offline-broken", "offline-mixed", "offline-new-mail", "offline-mobile-new-mail",
    ]);
    // A new project is traced, or named here with why it is not.
    expect(config.projects.map((p) => p.name).filter((name) => !TRACED.includes(name)).sort()).toEqual([
      "android", // a real device's browser
      "live", "preflight", "record", // the real PTT
      "offline-measure", "offline-triage", // tools, which measure or read recordings
    ].sort());
    expect(config.projects.map((p) => p.name)).toEqual(expect.arrayContaining(TRACED));
  });

  test("the configuration attaches it before any spec loads", () => {
    const src = fs.readFileSync(path.join(E2E_DIR, "../../playwright.config.js"), "utf8");
    expect(src).toMatch(/^if \(!process\.env\.VITEST\) require\('\.\/tests\/e2e\/helpers\/ptt_trace'\)\.attachTraceToAllTests\(\);$/m);
  });

  test("the scan covers the specs and helpers, and tells a broken rule", () => {
    expect(files).toContain("offline/deep_link.offline.spec.js");
    expect(files).toContain("helpers/phone_ptt.js");
    expect(files.filter((f) => f.startsWith("usage/")).length).toBeGreaterThan(2);
    const [context, replaced, own] = Object.keys(RULES);
    expect(broken("const c = await browser.newContext({ a: 1 });")).toEqual([context]);
    expect(broken("const c = await traceContext(await browser.newContext(), testInfo);\nbrowser.newContext();")).toEqual([context]);
    expect(broken("const c = await traceContext(await browser.newContext(), testInfo);")).toEqual([]);
    expect(broken("window.__pttTrace = {};")).toEqual([replaced]);
    expect(broken("if (window.__pttTrace === undefined) window.__pttTrace?.flush();")).toEqual([]);
    expect(broken("await startTrace(page);")).toEqual([own]);
    expect(broken("await testInfo.attach('keys', { path, contentType: 'application/json' });")).toEqual([own]);
    expect(broken("await test.info().attach('screen', { body: await page.screenshot(), contentType: 'image/png' });")).toEqual([]);
  });

  test("no file goes around it", () => {
    const offenders = files.filter((f) => !EXCEPTIONS[f])
      .flatMap((f) => broken(read(f)).map((rule) => `${f}: ${rule}`));
    expect(offenders).toEqual([]);
  });

  test("every exception is still needed and says why", () => {
    expect(Object.keys(EXCEPTIONS).filter((f) => !files.includes(f) || !broken(read(f)).length)).toEqual([]);
    expect(Object.values(EXCEPTIONS).filter((reason) => !reason.trim())).toEqual([]);
  });
});

describe("the trace of one test", () => {
  const page = {};
  const filled = (n) => {
    const trace = new Trace();
    trace.start = 0;
    for (let i = 0; i < n; i++) trace.add(page, i, "tag", `"${i}"`);
    return trace.lines();
  };

  test("is in the order of time, whichever page or batch a line came with", () => {
    const trace = new Trace();
    trace.start = 1000;
    trace.add(page, 1300, "note");
    trace.add({}, 1100, "sent", '{"keys":"a"}');
    trace.add(page, 1100, "data", "{}");
    expect(trace.lines()).toEqual(["    100 p2 sent {\"keys\":\"a\"}", "    100 p1 data {}", "    300 p1 note"]);
  });

  test("keeps its first 500 and last 4500 lines and says how many are left out", () => {
    expect(filled(5000)).toHaveLength(5000);
    for (const n of [5001, 9499, 9500, 20000]) {
      const lines = filled(n);
      expect(lines).toHaveLength(5001);
      expect(lines[499]).toMatch(/"499"$/);
      expect(lines[500]).toContain(`${n - 5000} lines left out`);
      expect(lines[501]).toMatch(new RegExp(`"${n - 4500}"$`));
      expect(lines.at(-1)).toMatch(new RegExp(`"${n - 1}"$`));
    }
  });
});
