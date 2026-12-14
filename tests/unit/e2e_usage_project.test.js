// Usage tests (tests/e2e/usage/README.md) run in their own Playwright
// project, offline-usage, and every one of them runs under the
// reader-invariant checker in its failing mode. Both hold only if each usage
// spec takes `test` from tests/e2e/usage/fixtures.js: a spec that takes it
// from @playwright/test would run unchecked and stay green. Static scan,
// like tests/unit/e2e_no_bare_sleep.test.js.
import fs from "fs";
import path from "path";
import { e2eProjectFiles, E2E_DIR } from "../../scripts/e2e-project-files.mjs";
import config from "../../playwright.config.js";

const usageSpecs = e2eProjectFiles("offline-usage");

describe("usage tests", () => {
  test("the project finds the usage specs, and only them", () => {
    expect(usageSpecs.length).toBeGreaterThanOrEqual(2);
    for (const f of usageSpecs) expect(f).toMatch(/^usage\/.+\.usage\.spec\.js$/);
  });

  test("no other project runs a usage spec", () => {
    for (const p of config.projects.filter((p) => p.name !== "offline-usage")) {
      const files = e2eProjectFiles(p.name);
      expect(files.filter((f) => f.startsWith("usage/"))).toEqual([]);
    }
  });

  test("every usage spec takes `test` from usage/fixtures.js", () => {
    const offenders = usageSpecs.filter((f) => {
      const src = fs.readFileSync(path.join(E2E_DIR, f), "utf8");
      return !/require\(['"]\.\/fixtures['"]\)/.test(src) || /require\(['"]@playwright\/test['"]\)/.test(src);
    });
    expect(offenders).toEqual([]);
  });
});
