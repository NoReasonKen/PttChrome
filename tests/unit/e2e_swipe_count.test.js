// A guard against "swipe three times, then expect the list to have read on": a
// swipe's length depends on the machine, so a counted number of swipes can stop
// short of the result on a slow one. A test that waits for a result uses
// helpers/phone_ptt.js#swipeUntil. A loop with a written-out count around
// swipeList or flingList states what the test needs instead, on the loop's line
// or in the comment right above it: `swipes-ok: <what the test needs>`.
//
// A static scan, like e2e_no_bare_sleep.test.js.
import fs from "fs";
import path from "path";
import { offlineSpecFiles, e2eProjectFiles, E2E_DIR } from "../../scripts/e2e-project-files.mjs";

const files = [
  ...offlineSpecFiles().map((f) => `offline/${f}`),
  ...e2eProjectFiles("offline-usage"),
  ...fs.readdirSync(path.join(E2E_DIR, "usage")).filter((f) => f.endsWith(".js")).map((f) => `usage/${f}`),
  "helpers/phone_ptt.js",
];

const LOOP = /\b(for|while)\s*\(/g;
// `i < 3`, `i++ <= 3`, or a list of numbers written in place.
const COUNTED = /\b[A-Za-z_]\w*(\+\+)?\s*<=?\s*\d|\bof\s*\[\s*-?\d/;
const SWIPES = /\b(swipeList|flingList)\s*\(/;
// A loop that declares tests (one per latency, say) does not count its swipes.
const DECLARES_TESTS = /\btest(\.describe)?\s*\(/;

// The index after the bracket closing the one at `open`, or the text's end.
function closing(src, open) {
  const [from, to] = src[open] === "(" ? ["(", ")"] : ["{", "}"];
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === from) depth++;
    else if (src[i] === to && --depth === 0) return i + 1;
  }
  return src.length;
}

function reasonAt(lines, i) {
  const reason = /swipes-ok:\s*\S/;
  if (reason.test(lines[i])) return true;
  for (let j = i - 1; j >= 0 && lines[j].trim().startsWith("//"); j--) {
    if (reason.test(lines[j])) return true;
  }
  return false;
}

// The lines (1-based) of counted swipe loops that give no reason.
function countedSwipes(src) {
  const lines = src.split("\n");
  // Comment lines emptied, so their words and brackets are not read as code.
  const code = lines.map((l) => (l.trim().startsWith("//") ? "" : l)).join("\n");
  const out = [];
  for (const loop of code.matchAll(LOOP)) {
    const open = loop.index + loop[0].length - 1;
    const end = closing(code, open);
    if (!COUNTED.test(code.slice(open, end))) continue;
    const start = end + code.slice(end).search(/\S/);
    const body = code[start] === "{" ? code.slice(start, closing(code, start)) : code.slice(start).split(";")[0];
    if (!SWIPES.test(body) || DECLARES_TESTS.test(body)) continue;
    const line = code.slice(0, loop.index).split("\n").length - 1;
    if (!reasonAt(lines, line)) out.push(line + 1);
  }
  return out;
}

describe("offline and usage tests do not swipe a counted number of times", () => {
  test("the scan has files to read", () => {
    expect(files.length).toBeGreaterThanOrEqual(25);
  });

  test("the scanner: counted loops need a reason on the line or right above", () => {
    expect(countedSwipes("for (let i = 0; i < 3; i++) await swipeList(page, 1);")).toEqual([1]);
    expect(countedSwipes("for (let i = 0; i < 3; i++) {\n  await quiet(page);\n  await flingList(page, 1);\n}")).toEqual([1]);
    expect(countedSwipes("for (const dy of [500, 500]) await swipeList(page, dy);")).toEqual([1]);
    expect(countedSwipes("let i = 0;\nwhile (i++ < 3) await swipeList(page, 1);")).toEqual([2]);
    expect(countedSwipes("for (let i = 0; i < 20 && more; i++) await swipeList(page, 1);")).toEqual([1]);
    expect(countedSwipes("// swipes-ok: only a scrolled list\n// to come back to\nfor (let i = 0; i < 2; i++) await swipeList(page, 1);")).toEqual([]);
    expect(countedSwipes("for (let i = 0; i < 2; i++) await swipeList(page, 1); // swipes-ok: a scrolled list")).toEqual([]);
    expect(countedSwipes("// swipes-ok:\nfor (let i = 0; i < 2; i++) await swipeList(page, 1);")).toEqual([2]);
    expect(countedSwipes("// swipes-ok: a scrolled list\nfoo();\nfor (let i = 0; i < 2; i++) await swipeList(page, 1);")).toEqual([3]);
    // Not counted: a bound named by the caller, a loop without swipes, a loop
    // that declares tests.
    expect(countedSwipes("for (const ms of [300, 400]) {\n  test('a', async () => { await swipeList(page, 1); });\n}")).toEqual([]);
    expect(countedSwipes("for (let i = 0; i < max; i++) await flingList(page, 1);")).toEqual([]);
    expect(countedSwipes("for (let i = 0; i < 3; i++) await flingFast(page, 1);\nawait swipeList(page, 1);")).toEqual([]);
  });

  test("every counted swipe loop says why a count is enough", () => {
    const offenders = [];
    for (const f of new Set(files)) {
      const src = fs.readFileSync(path.join(E2E_DIR, f), "utf8");
      for (const n of countedSwipes(src)) offenders.push(`${f}:${n}`);
    }
    expect(offenders).toEqual([]);
  });
});
