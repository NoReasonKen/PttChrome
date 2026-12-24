// The usage journeys' Back check, shared so that every Back time is recorded,
// pass or fail: a passing run leaves no other trace of how long Back took, and
// without it a real slowdown cannot be told from a flake. The record is a
// test annotation, which scripts/back-times-reporter.cjs summarizes when the
// run ends. Guard: tests/unit/back_times.test.js.
const { test, expect } = require('@playwright/test');
const { BOUNDS } = require('./journey');
const { ANNOTATION } = require('../../../scripts/back-times-reporter.cjs');

// `ms`: what `watched` gave for the page Back shows (Infinity: never shown):
// after a `swipeBack` counted from the finger lifting, after Android's Back
// from before it was pressed.
// No I/O here: the journey's timing stays as it was.
function expectBackShown(ms, message) {
  test.info().annotations.push({ type: ANNOTATION, description: `${ms} ${BOUNDS.BACK_SHOWN_MS}` });
  expect(ms, message).toBeLessThanOrEqual(BOUNDS.BACK_SHOWN_MS);
}

module.exports = { expectBackShown };
