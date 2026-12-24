// Playwright reporter for the usage journeys' Back times
// (tests/e2e/usage/back_shown.js): from the finger lifting for the right swipe,
// from before it is pressed for Android's Back. When a run that recorded any
// ends, it prints one line per test (count, median, p90, max, over the bound),
// appends the same table to the job summary on GitHub Actions, and writes the
// raw values to $BACK_TIMES_FILE when set (Flaky Hunt uploads it to compare
// nights).
// A run without Back checks prints and writes nothing. It never changes the
// run's result.
const fs = require('node:fs');
const path = require('node:path');

const ANNOTATION = 'back-shown';

// Nearest rank, over ascending values.
const percentile = (sorted, q) => sorted[Math.ceil(q * sorted.length) - 1];

// One row per test, the slowest first.
function summarize(records) {
  const byTest = new Map();
  for (const record of records) {
    if (!byTest.has(record.test)) byTest.set(record.test, []);
    byTest.get(record.test).push(record);
  }
  return [...byTest].map(([test, list]) => {
    const sorted = list.map((r) => r.ms).sort((a, b) => a - b);
    return {
      test,
      count: sorted.length,
      median: percentile(sorted, 0.5),
      p90: percentile(sorted, 0.9),
      max: sorted[sorted.length - 1],
      over: list.filter((r) => r.ms > r.bound).length,
      bound: list[0].bound,
    };
  }).sort((a, b) => (a.max === b.max ? a.test.localeCompare(b.test) : b.max - a.max));
}

// Infinity: the page Back should show never showed while watched.
const shown = (ms) => (ms === Infinity ? 'never' : String(ms));
const cells = (row) => [row.count, shown(row.median), shown(row.p90), shown(row.max), row.over];
const heading = (rows) => {
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  return `Back times in ms (swipe: from the finger lifting; Android's Back: from before the press), bound ${rows[0].bound}: ${count} Backs in ${rows.length} tests, slowest first`;
};

function renderText(rows) {
  const line = (values, last) => `${values.map((v) => String(v).padStart(6)).join(' ')}  ${last}`;
  return [
    heading(rows),
    line(['n', 'median', 'p90', 'max', 'over'], 'test'),
    ...rows.map((row) => line(cells(row), row.test)),
  ].join('\n');
}

function renderMarkdown(rows) {
  return [
    `### ${heading(rows)}`,
    '',
    '| n | median | p90 | max | over | test |',
    '| ---: | ---: | ---: | ---: | ---: | :--- |',
    ...rows.map((row) => `| ${cells(row).join(' | ')} | ${row.test.replace(/[\\|]/g, '\\$&')} |`),
    '',
  ].join('\n');
}

class BackTimesReporter {
  constructor(options = {}) {
    this.env = options.env || process.env;
    this.records = [];
  }

  onTestEnd(test, result) {
    for (const { type, description } of result.annotations || []) {
      if (type !== ANNOTATION) continue;
      const [ms, bound] = description.split(' ').map(Number);
      // titlePath: root, project, file, describes, title.
      this.records.push({ test: test.titlePath().slice(2).join(' › '), ms, bound, status: result.status, repeat: test.repeatEachIndex });
    }
  }

  onEnd() {
    if (!this.records.length) return;
    const rows = summarize(this.records);
    console.log(`\n${renderText(rows)}`);
    try {
      const raw = this.env.BACK_TIMES_FILE;
      if (raw) {
        fs.mkdirSync(path.dirname(path.resolve(raw)), { recursive: true });
        // JSON has no Infinity: "never" keeps it apart from a missing value.
        fs.writeFileSync(raw, this.records.map((r) => `${JSON.stringify({ ...r, ms: r.ms === Infinity ? 'never' : r.ms })}\n`).join(''));
      }
      if (this.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(this.env.GITHUB_STEP_SUMMARY, renderMarkdown(rows));
    } catch (error) {
      console.error(`Back times not written: ${error}`);
    }
  }
}

module.exports = BackTimesReporter;
Object.assign(module.exports, { ANNOTATION, summarize, renderText, renderMarkdown });
