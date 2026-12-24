// Tapping the search sheet's field by hand misses while the sheet still slides
// up: the slide is on the sheet, so the field reports no animation. Open the
// search with tests/e2e/helpers/search_sheet.js#openSearchField. A spec that
// types with fill() does not tap the field and needs no helper.
import fs from "fs";
import path from "path";
import { offlineSpecFiles, e2eProjectFiles, E2E_DIR } from "../../scripts/e2e-project-files.mjs";

const HELPER = "helpers/search_sheet.js";
const files = [
  ...offlineSpecFiles().map((f) => `offline/${f}`),
  ...e2eProjectFiles("offline-usage"),
  ...["usage", "helpers"].flatMap((dir) =>
    fs.readdirSync(path.join(E2E_DIR, dir)).filter((f) => f.endsWith(".js")).map((f) => `${dir}/${f}`)),
].filter((f) => f !== HELPER);

// 1-based line numbers where a file that opens the search sheet by its toolbar
// key taps the field itself, named directly or through a `const`.
function handTaps(src) {
  if (!/__search\b/.test(src)) return [];
  const names = [...src.matchAll(/const (\w+) = [^;\n]*searchKeyword/g)].map((m) => m[1]);
  const named = names.map((n) => `\\b${n}(?:\\([\\w.]*\\))?`);
  const patterns = [
    /searchKeyword[^;\n]*\)\s*\.(?:tap|click)\(/g,
    /\btapAt\([^;\n]*searchKeyword/g,
    ...named.flatMap((n) => [new RegExp(`${n}\\.(?:tap|click)\\(`, "g"), new RegExp(`\\btapAt\\(\\w+,\\s*${n}\\s*\\)`, "g")]),
  ];
  const lines = patterns.flatMap((p) => [...src.matchAll(p)].map((m) => src.slice(0, m.index).split("\n").length));
  return [...new Set(lines)].sort((a, b) => a - b);
}

describe("the search sheet's field is tapped through openSearchField", () => {
  test("the scan covers the specs and the helper exists", () => {
    expect(files.filter((f) => f.startsWith("offline/")).length).toBeGreaterThanOrEqual(25);
    expect(fs.readFileSync(path.join(E2E_DIR, HELPER), "utf8")).toContain("openSearchField");
  });

  test("the scanner flags hand taps only", () => {
    const open = "await page.locator('[data-key=\"__search\"]').tap();\n";
    const input = "const input = page.locator('input[name=\"searchKeyword\"]');\n";
    expect(handTaps(`${open}${input}await tapAt(page, input);`)).toEqual([3]);
    expect(handTaps(`${open}${input}await input.tap();`)).toEqual([3]);
    expect(handTaps(`${open}await sheet.locator('input[name="searchKeyword"]').click();`)).toEqual([2]);
    expect(handTaps(`${open}await tapAt(page, page.locator('input[name="searchKeyword"]'));`)).toEqual([2]);
    expect(handTaps(`${open}const input = (page) => page.locator('[name="searchKeyword"]');\nawait input(page).tap();`)).toEqual([3]);
    expect(handTaps(`${open}${input}await input.fill('a');`)).toEqual([]);
    expect(handTaps(`${input}await input.tap();`)).toEqual([]);
    expect(handTaps("await openSearchField(page);")).toEqual([]);
  });

  test("no spec taps the field by hand", () => {
    const offenders = [];
    for (const f of new Set(files)) {
      const src = fs.readFileSync(path.join(E2E_DIR, f), "utf8");
      for (const n of handTaps(src)) offenders.push(`${f}:${n}`);
    }
    expect(offenders).toEqual([]);
  });
});
