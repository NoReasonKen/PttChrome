// The usage tests wait for things in the page with `watchFor(page, name,
// predicate, { arg })`: a real function plus data. They must never build
// JavaScript from a string (CodeQL js/bad-code-sanitization: a value spliced
// into source text becomes code). This scan keeps it that way:
//   * `watchFor` is called with a function, never a string or template literal;
//   * the usage files build no code with `new Function(`, and helpers/phone_ptt.js
//     does it in exactly one place, inside `watchFor`, from `predicate.toString()`;
//   * the usage files hand page.evaluate / waitForFunction / evaluateHandle
//     a function, not source text.
// Other helpers rebuild functions in the page from `fn.toString()` or load
// repository modules (offline specs); they splice no values and are out of scope.
import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

const E2E = path.join(__dirname, "..", "e2e");
const read = (rel) => fs.readFileSync(path.join(E2E, rel), "utf8");
const walk = (dir) =>
  fs.readdirSync(path.join(E2E, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    return e.isDirectory() ? walk(rel) : e.name.endsWith(".js") ? [rel] : [];
  });

const allFiles = walk(".");
const usageFiles = walk("usage");

describe("e2e builds no code from strings", () => {
  it("passes watchFor a function, never a string or template literal", () => {
    const bad = [];
    for (const rel of allFiles) {
      const src = read(rel);
      // watchFor(page, 'name', <third argument>
      const call = /\bwatchFor\(\s*[\w.]+\s*,\s*(?:'[^']*'|"[^"]*"|`[^`]*`)\s*,\s*(['"`])/g;
      for (const m of src.matchAll(call)) bad.push(`${rel}: ${src.slice(0, m.index).split("\n").length}`);
    }
    expect(bad).toEqual([]);
  });

  it("does not see the scan miss every call (guard sanity)", () => {
    const calls = usageFiles.flatMap((rel) => read(rel).match(/\bwatchFor\(/g) || []);
    expect(calls.length).toBeGreaterThan(10);
  });

  it("builds code with new Function only inside watchFor, from predicate.toString()", () => {
    const offenders = usageFiles.filter((rel) => /new Function\s*\(|\beval\s*\(/.test(read(rel)));
    expect(offenders).toEqual([]);
    const helper = read("helpers/phone_ptt.js");
    expect(helper.match(/new Function\s*\(/g) || []).toHaveLength(1);
    const watchFor = helper.slice(helper.indexOf("async function watchFor("), helper.indexOf("async function watched("));
    expect(watchFor).toMatch(/new Function\('return \(' \+ src \+ '\)'\)\(\)/);
    expect(watchFor).toMatch(/src: predicate\.toString\(\)/);
  });

  it("hands page.evaluate and waitForFunction a function, not source text", () => {
    const bad = [];
    for (const rel of [...usageFiles, "helpers/phone_ptt.js"]) {
      const src = read(rel);
      const call = /\.(?:evaluate|evaluateHandle|waitForFunction)\(\s*['"`]/g;
      for (const m of src.matchAll(call)) bad.push(`${rel}: ${src.slice(0, m.index).split("\n").length}`);
    }
    expect(bad).toEqual([]);
  });
});
