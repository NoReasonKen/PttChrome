// An inline text or JSON attachment is lost when CI fails: the log prints its
// first lines only and the uploaded artifact does not hold it. Write a file
// under the test's output directory and attach it by path
// (tests/e2e/helpers/attach_json.js). Images may stay inline. The Android
// layer is out of scope.
import fs from "fs";
import path from "path";
import { offlineSpecFiles, e2eProjectFiles, E2E_DIR } from "../../scripts/e2e-project-files.mjs";

const files = [
  ...offlineSpecFiles().map((f) => `offline/${f}`),
  ...e2eProjectFiles("offline-usage"),
  ...["usage", "helpers"].flatMap((dir) =>
    fs.readdirSync(path.join(E2E_DIR, dir)).filter((f) => f.endsWith(".js")).map((f) => `${dir}/${f}`)),
];

// 1-based line numbers of attach() calls with an inline `body` whose
// contentType is not written as an image type.
function inlineAttachments(src) {
  const out = [];
  for (const match of src.matchAll(/\battach\(/g)) {
    let depth = 1;
    let end = match.index + match[0].length;
    for (; end < src.length && depth; end++) {
      if (src[end] === "(") depth++;
      else if (src[end] === ")") depth--;
    }
    const call = src.slice(match.index, end);
    if (!/[{,]\s*body\s*[:,}]/.test(call) || /contentType:\s*['"`]image\//.test(call)) continue;
    out.push(src.slice(0, match.index).split("\n").length);
  }
  return out;
}

describe("e2e diagnostics are attached as files", () => {
  test("the scan covers the specs and helpers", () => {
    expect(files).toContain("helpers/debug_trace.js");
    expect(files.filter((f) => f.startsWith("offline/")).length).toBeGreaterThanOrEqual(25);
    expect(files.filter((f) => f.startsWith("usage/")).length).toBeGreaterThan(0);
  });

  test("the scanner flags inline non-image bodies only", () => {
    expect(inlineAttachments("await info.attach('a', { body: JSON.stringify(x), contentType: 'application/json' });")).toEqual([1]);
    expect(inlineAttachments("\nawait test.info().attach('a', {\n  body: log, contentType: 'text/plain',\n});")).toEqual([2]);
    expect(inlineAttachments("await info.attach('a', { body });")).toEqual([1]);
    expect(inlineAttachments("await info.attach('a', { contentType: 'text/plain', body });")).toEqual([1]);
    expect(inlineAttachments("await info.attach('a', { body: await page.screenshot(), contentType: 'image/png' });")).toEqual([]);
    expect(inlineAttachments("await info.attach('a', { path: file, contentType: 'application/json' });")).toEqual([]);
    expect(inlineAttachments("gestures.attach(document.body);")).toEqual([]);
  });

  test("no inline text or JSON attachment", () => {
    const offenders = [];
    for (const f of new Set(files)) {
      const src = fs.readFileSync(path.join(E2E_DIR, f), "utf8");
      for (const n of inlineAttachments(src)) offenders.push(`${f}:${n}`);
    }
    expect(offenders).toEqual([]);
  });
});
