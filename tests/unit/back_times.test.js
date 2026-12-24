// The usage journeys' Back times: tests/e2e/usage/back_shown.js records each
// Back check, scripts/back-times-reporter.cjs summarizes them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BackTimesReporter, { ANNOTATION, renderMarkdown, summarize } from "../../scripts/back-times-reporter.cjs";

const usageDir = path.join(__dirname, "..", "e2e", "usage");
const record = (test, ms, bound = 1000) => ({ test, ms, bound });
const playwrightTest = (title) => ({ titlePath: () => ["", "offline-usage", "a.usage.spec.js", title], repeatEachIndex: 2 });
const backs = (...values) => ({
  status: "failed",
  annotations: [...values.map((ms) => ({ type: ANNOTATION, description: `${ms} 1000` })), { type: "other", description: "x" }],
});

afterEach(() => vi.restoreAllMocks());

test("summarize: count, median, p90, max and the Backs over the bound, slowest test first", () => {
  const rows = summarize([
    ...[100, 200, 300, 400, 500, 600, 700, 800, 900, 1001].map((ms) => record("slow", ms)),
    record("fast", 20),
    record("fast", 10),
  ]);
  expect(rows).toEqual([
    { test: "slow", count: 10, median: 500, p90: 900, max: 1001, over: 1, bound: 1000 },
    { test: "fast", count: 2, median: 10, p90: 20, max: 20, over: 0, bound: 1000 },
  ]);
});

test("a page that never showed reads as never, over the bound", () => {
  const rows = summarize([record("a | b", Infinity)]);
  expect(rows[0]).toMatchObject({ max: Infinity, over: 1 });
  expect(renderMarkdown(rows)).toContain("| 1 | never | never | never | 1 | a \\| b |");
});

test("a title with a backslash before a pipe stays in its table cell", () => {
  const rows = summarize([record(String.raw`a \| b`, 10)]);
  expect(renderMarkdown(rows)).toContain(String.raw`| 1 | 10 | 10 | 10 | 0 | a \\\| b |`);
});

test("the reporter prints the table, appends the job summary and keeps the raw values", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "back-times-"));
  try {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = { BACK_TIMES_FILE: path.join(dir, "raw", "t.ndjson"), GITHUB_STEP_SUMMARY: path.join(dir, "summary.md") };
    const reporter = new BackTimesReporter({ env });
    reporter.onTestEnd(playwrightTest("back"), backs(120, Infinity));
    reporter.onEnd();
    const raw = fs.readFileSync(env.BACK_TIMES_FILE, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(raw).toEqual([
      { test: "a.usage.spec.js › back", ms: 120, bound: 1000, status: "failed", repeat: 2 },
      { test: "a.usage.spec.js › back", ms: "never", bound: 1000, status: "failed", repeat: 2 },
    ]);
    expect(log.mock.calls[0][0]).toContain("bound 1000: 2 Backs in 1 tests");
    expect(fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8")).toContain("| 2 | 120 | never | never | 1 | a.usage.spec.js › back |");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a run without Back checks prints and writes nothing", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const reporter = new BackTimesReporter({ env: { BACK_TIMES_FILE: "never-written", GITHUB_STEP_SUMMARY: "never-written" } });
  reporter.onTestEnd(playwrightTest("no back"), backs());
  reporter.onEnd();
  expect(log).not.toHaveBeenCalled();
  expect(fs.existsSync("never-written")).toBe(false);
});

test("every check against the Back bound goes through expectBackShown, so its time is recorded", () => {
  const direct = fs.readdirSync(usageDir)
    .filter((name) => name.endsWith(".js") && name !== "back_shown.js")
    .filter((name) => /\(BOUNDS\.BACK_SHOWN_MS\)/.test(fs.readFileSync(path.join(usageDir, name), "utf8")));
  expect(direct).toEqual([]);
});
