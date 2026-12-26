// The reporter of a stress run (scripts/stress-progress-reporter.cjs): the count it leaves for
// verify-commit.mjs, and its line when Playwright stops at the run's time limit.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import StressProgressReporter from "../../scripts/stress-progress-reporter.cjs";

let folder;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "stress-reporter-"));
  vi.stubEnv("PTT_E2E_PROGRESS", path.join(folder, "progress.json"));
  vi.stubEnv("PTT_E2E_PROGRESS_SPEC", "tests/e2e/offline/a.offline.spec.js");
  vi.stubEnv("PTT_E2E_PROGRESS_LIMIT", "45");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(folder, { recursive: true, force: true });
});

// Six tests: a pass, a failure, an expected failure, a skip and two that the end cuts off.
function run(status, github) {
  vi.stubEnv("GITHUB_ACTIONS", github);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const reporter = new StressProgressReporter();
  reporter.onBegin({}, { allTests: () => Array(6) });
  for (const [expectedStatus, result] of [["passed", "passed"], ["passed", "failed"], ["failed", "failed"],
    ["skipped", "skipped"], ["passed", "interrupted"]]) {
    reporter.onTestEnd({ expectedStatus }, { status: result });
  }
  reporter.onEnd({ status });
  const progress = JSON.parse(fs.readFileSync(process.env.PTT_E2E_PROGRESS, "utf8"));
  return { progress, printed: log.mock.calls.map(([line]) => line) };
}

test("counts the finished tests; a cut-off one is neither finished nor failed", () => {
  const { progress, printed } = run("failed", "");
  expect(progress).toEqual({ status: "failed", total: 6, finished: 4, failed: 1 });
  expect(printed).toEqual([]);
});

test.each([["", ""], ["true", "::error::"]])("says that the time limit was reached (GitHub: %s)", (github, prefix) => {
  const { printed } = run("timedout", github);
  expect(printed).toHaveLength(1);
  expect(printed[0]).toMatch(new RegExp(`^\\n${prefix}Time limit reached \\(45 min\\): tests/e2e/offline/a.offline.spec.js ` +
    "was stopped after \\d+\\.\\d min with 4 of 6 tests finished\\. 1 failed before the stop: real failures\\."));
});
