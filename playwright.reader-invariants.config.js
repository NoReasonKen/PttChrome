// The same Playwright configuration, with the reader-visible invariants of
// tests/e2e/helpers/reader_invariants.js checked in every test: pass
// `--config playwright.reader-invariants.config.js` to any offline run, e.g.
//   npx playwright test --config playwright.reader-invariants.config.js --project offline-mobile
// Violations are recorded on each test (annotation `reader-invariant`) and,
// with E2E_READER_INVARIANTS_LOG=<file>, one JSON line per test. With
// E2E_READER_INVARIANTS=fail a violation fails its test.
require('./tests/e2e/helpers/reader_invariants').attachReaderInvariantsToAllTests();
module.exports = require('./playwright.config');
