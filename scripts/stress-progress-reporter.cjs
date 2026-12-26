// A Playwright reporter for the stress run of scripts/verify-commit.mjs: it keeps the count of
// finished tests in a file and, when the run is stopped at its time limit, says so before the
// other reporters print their failures. The run's settings come from the environment:
// PTT_E2E_PROGRESS (the file), PTT_E2E_PROGRESS_SPEC and PTT_E2E_PROGRESS_LIMIT (minutes).
const fs = require("node:fs");

// The one sentence of a stopped run, here and in verify-commit.mjs. It fits in the 300
// characters a trial run prints of an annotation. `finished` is undefined when unknown.
function timeLimitMessage({ spec, limit, minutes, finished, total, failed }) {
  const count = finished === undefined ? "an unknown number of tests" : `${finished} of ${total} tests`;
  const before = failed ? ` ${failed} failed before the stop: real failures.` : "";
  return `Time limit reached (${limit} min): ${spec} was stopped after ${minutes.toFixed(1)} min with ${count} finished.` +
    `${before} Failures from the stop on are its result.`;
}

class StressProgressReporter {
  constructor() {
    this.started = Date.now();
    this.progress = { status: "running", total: 0, finished: 0, failed: 0 };
  }

  save() {
    fs.writeFileSync(process.env.PTT_E2E_PROGRESS, JSON.stringify(this.progress));
  }

  onBegin(config, suite) {
    this.progress.total = suite.allTests().length;
    this.save();
  }

  onTestEnd(test, result) {
    // A test the stop cuts off has not finished and is no failure of its own.
    if (result.status === "interrupted") return;
    this.progress.finished++;
    if (result.status !== "skipped" && result.status !== test.expectedStatus) this.progress.failed++;
    this.save();
  }

  onEnd({ status }) {
    this.progress.status = status;
    this.save();
    if (status !== "timedout") return;
    const message = timeLimitMessage({
      ...this.progress, spec: process.env.PTT_E2E_PROGRESS_SPEC,
      limit: Number(process.env.PTT_E2E_PROGRESS_LIMIT), minutes: (Date.now() - this.started) / 60_000,
    });
    console.log(`\n${process.env.GITHUB_ACTIONS ? "::error::" : ""}${message}`);
  }

  printsToStdio() {
    return false;
  }
}

module.exports = StressProgressReporter;
module.exports.timeLimitMessage = timeLimitMessage;
