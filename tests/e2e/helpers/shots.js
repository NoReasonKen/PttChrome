// Opt-in review screenshots. When a run sets E2E_ARTIFACT_DIR (docs/test-reproduction-tools.md,
// "Preserve images for visual review"), scripts/e2e-artifacts-reporter.cjs copies every image a
// test attaches into that directory. reviewShot attaches one; without the variable it does
// nothing, so normal runs and CI pay no screenshot cost.
const { test } = require('@playwright/test');

// target: a Page or a Locator (element screenshot). Returns true when it attached an image.
async function reviewShot(target, name) {
  if (!process.env.E2E_ARTIFACT_DIR) return false;
  const body = await target.screenshot();
  await test.info().attach(name, { body, contentType: 'image/png' });
  return true;
}

module.exports = { reviewShot };
