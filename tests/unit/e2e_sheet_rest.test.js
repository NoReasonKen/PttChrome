// Every offline and usage test's tap in a bottom sheet waits until the sheet has
// slid in (tests/e2e/helpers/sheet_rest.js), because the configuration attaches
// that wait before any spec loads. What the wait does is tested in a browser:
// offline/mobile_sheet_rest.offline.spec.js. A touch at measured coordinates is
// not covered: in the specs that make one, nearly all go beside the sheet or wait
// on their own, which a scan cannot tell from a careless one.
import fs from "fs";
import path from "path";
import { E2E_DIR } from "../../scripts/e2e-project-files.mjs";

const read = (f) => fs.readFileSync(path.join(E2E_DIR, f), "utf8");

const ATTACHED = /^if \(!process\.env\.VITEST\) require\('\.\/tests\/e2e\/helpers\/sheet_rest'\)\.attachSheetRest\(\);$/m;

describe("a tap in a bottom sheet waits until the sheet has slid in", () => {
  test("the configuration attaches the wait before any spec loads", () => {
    expect("if (!process.env.VITEST) require('./tests/e2e/helpers/sheet_rest').attachSheetRest();").toMatch(ATTACHED);
    expect("// if (!process.env.VITEST) require('./tests/e2e/helpers/sheet_rest').attachSheetRest();").not.toMatch(ATTACHED);
    expect(read("../../playwright.config.js")).toMatch(ATTACHED);
  });

  test("tapAt has it too", () => {
    const body = read("helpers/phone_ptt.js").match(/async function tapAt\([^]*?\n}/)[0];
    expect(body.indexOf("sheetAtRest(locator)")).toBeGreaterThan(0);
    expect(body.indexOf("sheetAtRest(locator)")).toBeLessThan(body.indexOf("boundingBox()"));
  });
});
