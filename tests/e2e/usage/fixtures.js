// Every usage test (tests/e2e/usage/README.md) takes `test` from here: the
// reader-visible invariant checker (helpers/reader_invariants.js) runs
// through the whole journey, and anything it finds fails the test.
const base = require('@playwright/test');
const { readerInvariantsFixture } = require('../helpers/reader_invariants');

const test = base.test.extend({ readerInvariants: readerInvariantsFixture({ fail: true }) });

module.exports = { test, expect: base.expect };
