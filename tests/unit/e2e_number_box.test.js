// Static guard: a test must not write text into the list's number box itself.
//
// Typing a digit on an easy-reading list opens `[data-list-input]` with that
// digit, and a timer of the app then focuses it and moves the caret to the end.
// A test that fills at once can have the caret moved between fill()'s select and
// insert, so `50` becomes `550`. tests/e2e/helpers/ptt.js#jumpToNumber waits
// for the focus first, so it is the one place that fills the box.
//
// Reading the box and pressing keys in it stay allowed. A write that is safe for
// another reason is a named exemption: `number-box-ok: <reason>` on the same line
// or in the comment block right above.
//
// A pure scan of the files, so it lives in unit (like e2e_no_bare_sleep.test.js).
// It parses them, so a variable holding the box's locator is followed within its
// scope. It does not follow a locator passed to or returned by another function,
// or kept in an object property.
import fs from "fs";
import path from "path";
import { parseAst } from "vite";
import { offlineSpecFiles, e2eProjectFiles, E2E_DIR } from "../../scripts/e2e-project-files.mjs";

const HELPER = "helpers/ptt.js"; // jumpToNumber lives here
const js = (dir) =>
  fs
    .readdirSync(path.join(E2E_DIR, dir), { recursive: true })
    .map((f) => `${dir}/${f.split(path.sep).join("/")}`)
    .filter((f) => f.endsWith(".js"));
// Offline specs, usage tests, and the helpers both are built from.
const scanned = [
  ...new Set([
    ...offlineSpecFiles().map((f) => `offline/${f}`),
    ...e2eProjectFiles("offline-usage"),
    ...js("usage"),
    ...js("helpers"),
  ]),
].filter((f) => f !== HELPER);

const MESSAGE =
  "Do not write into [data-list-input] in a test: the app focuses that box on a timer, " +
  "which can turn 50 into 550. Use jumpToNumber(page, number) from tests/e2e/helpers/ptt.js.";

// Calls whose result is still the box (or finds it from its selector). Anything
// else, such as inputValue(), gives a value read from it.
const FINDS = new Set([
  "locator", "first", "last", "nth", "filter", "and", "or",
  "$", "waitForSelector", "elementHandle", "querySelector",
]);
const WRITES = new Set(["fill", "pressSequentially", "type", "clear", "setRangeText"]);
const EVALUATES = new Set(["evaluate", "evaluateHandle", "$eval"]);

const methodOf = (call) =>
  call.callee.type === "MemberExpression" ? call.callee.property.name : undefined;

// 1-based lines that write into the number box without an exemption.
function boxWrites(src) {
  const lines = src.split("\n");
  const lineAt = (offset) => src.slice(0, offset).split("\n").length - 1;
  const found = new Set();

  const holds = (node, scope) => {
    if (!node) return false;
    switch (node.type) {
      case "Literal":
        return typeof node.value === "string" && node.value.includes("data-list-input");
      case "TemplateLiteral":
        return node.quasis.some((q) => q.value.raw.includes("data-list-input"));
      case "Identifier":
        for (let s = scope; s; s = s.parent) {
          if (s.names.has(node.name)) return s.names.get(node.name);
        }
        return false;
      case "AwaitExpression":
        return holds(node.argument, scope);
      case "CallExpression":
        return (
          FINDS.has(methodOf(node)) &&
          (holds(node.callee.object, scope) || node.arguments.some((a) => holds(a, scope)))
        );
      default:
        return false;
    }
  };

  const report = (node, at) => {
    const first = lineAt(node.start);
    const last = lineAt(at.start);
    const exempt = (line) => /number-box-ok:\s*\S/.test(line);
    if (lines.slice(first, last + 1).some(exempt)) return;
    for (let i = first - 1; i >= 0 && lines[i].trim().startsWith("//"); i--) {
      if (exempt(lines[i])) return;
    }
    found.add(last + 1);
  };

  // `boxParam`: the callback of box.evaluate(), whose first parameter is the box.
  const visit = (node, scope, boxParam) => {
    if (Array.isArray(node)) return node.forEach((n) => visit(n, scope));
    if (!node || typeof node.type !== "string") return;
    if (/Function|^BlockStatement$|^For/.test(node.type)) {
      scope = { parent: scope, names: new Map() };
      (node.params || []).forEach((p, i) => {
        if (p.type === "Identifier") scope.names.set(p.name, i === 0 && !!boxParam);
      });
    }
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier") {
      scope.names.set(node.id.name, holds(node.init, scope));
    } else if (node.type === "AssignmentExpression") {
      const { left, right } = node;
      if (left.type === "Identifier") {
        let s = scope;
        while (s.parent && !s.names.has(left.name)) s = s.parent;
        s.names.set(left.name, holds(right, scope));
      } else if (
        left.type === "MemberExpression" &&
        (left.property.name ?? left.property.value) === "value" &&
        holds(left.object, scope)
      ) {
        report(node, left.property);
      }
    } else if (node.type === "CallExpression") {
      const method = methodOf(node);
      const [selector] = node.arguments;
      // box.fill(text), or page.fill(selector, text).
      const onBox =
        method &&
        (holds(node.callee.object, scope) ||
          (node.arguments.length > 1 && holds(selector, scope)));
      if (WRITES.has(method) && onBox) report(node, node.callee.property);
      if (EVALUATES.has(method) && onBox) {
        visit(node.callee, scope);
        node.arguments.forEach((a) => visit(a, scope, /Function/.test(a.type)));
        return;
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === "object") visit(value, scope);
    }
  };

  visit(parseAst(src), { parent: null, names: new Map() });
  return [...found].sort((a, b) => a - b);
}

// The body of a test, so snippets can use await.
const inTest = (...body) => ["test('t', async ({ page }) => {", ...body, "});"].join("\n");

describe("tests write into the list's number box only through jumpToNumber", () => {
  test("the scan is not empty", () => {
    expect(scanned.filter((f) => f.startsWith("offline/")).length).toBeGreaterThanOrEqual(25);
    expect(scanned.some((f) => f.startsWith("usage/"))).toBe(true);
    expect(scanned).toContain("helpers/phone_ptt.js");
    expect(fs.existsSync(path.join(E2E_DIR, HELPER))).toBe(true);
  });

  test("the scanner catches the fill that did not wait for the focus", () => {
    expect(
      boxWrites(
        inTest(
          "await ptt.sendKey(page, '5');",
          "await page.locator('[data-list-input]').fill('50');",
          "await page.locator('[data-list-input]').press('Enter');",
        ),
      ),
    ).toEqual([3]);
    expect(
      boxWrites(
        inTest(
          "const input = page.locator('[data-list-input]');",
          "await ptt.sendKey(page, '5');",
          "await input.fill('50');",
          "await input.press('Enter');",
        ),
      ),
    ).toEqual([4]);
  });

  test("the scanner catches the other ways to write", () => {
    for (const write of [
      "await box.first().pressSequentially('50');",
      "await box.type('50');",
      "await box.clear();",
      "await page\n.locator(`input[data-list-input]`)\n.fill('50');",
      "await page.fill('[data-list-input]', '50');",
      "await page.type(SELECTOR, '50');",
      "await box.evaluate((el) => { el.value = '50'; });",
      "await page.$eval(SELECTOR, (el) => (el.value = '50'));",
      "await page.evaluate(() => { document.querySelector('[data-list-input]').value = '50'; });",
      "const handle = await page.$(SELECTOR);\nawait handle.fill('50');",
      "let later;\nlater = box.nth(0);\nawait later.fill('50');",
    ]) {
      const src = inTest(
        "const SELECTOR = '[data-list-input]';",
        "const box = page.locator(SELECTOR);",
        write,
      );
      expect(boxWrites(src), write).toEqual([src.split("\n").length - 1]);
    }
  });

  test("the scanner allows reading the box and pressing keys in it", () => {
    for (const use of [
      // mobile_stack_tap: waits for the focus, types as keys.
      "await expect(input).toBeFocused();\nawait page.keyboard.press('2');\nawait input.press('Escape');",
      // mobile_run_page_bars: waits for the value, only presses Enter.
      "await expect(input).toHaveValue('5');\nawait page.locator('[data-list-input]').press('Enter');",
      // mobile_user_list: typed as a phone does, into the focused box.
      "await input.focus();\nawait page.keyboard.insertText('9');\nawait page.keyboard.type('9');",
      "const value = await input.inputValue();\nvalue.type('x');",
      "await input.evaluate((el) => el.value);",
    ]) {
      expect(boxWrites(inTest("const input = page.locator('[data-list-input]');", use)), use).toEqual([]);
    }
  });

  test("the scanner keeps to this box, within the variable's scope", () => {
    expect(boxWrites(inTest("await page.locator('#search').fill('50');"))).toEqual([]);
    expect(
      boxWrites(
        [
          inTest("const input = page.locator('[data-list-input]');"),
          inTest("const input = page.locator('#search');", "await input.fill('50');"),
          "const typeInto = (input) => input.fill('50');",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  test("the scanner takes a named exemption, not an empty one", () => {
    const fill = "await page.locator('[data-list-input]').fill('a');";
    expect(boxWrites(inTest(`${fill} // number-box-ok: keyword box`))).toEqual([]);
    expect(boxWrites(inTest("// number-box-ok: keyword box", "// more", fill))).toEqual([]);
    expect(boxWrites(inTest("// number-box-ok:", fill))).toEqual([3]);
    expect(boxWrites(inTest("// number-box-ok: keyword box", "foo();", fill))).toEqual([4]);
  });

  test("no offline spec, usage test or helper writes into the number box", () => {
    const offenders = scanned.flatMap((f) =>
      boxWrites(fs.readFileSync(path.join(E2E_DIR, f), "utf8")).map((n) => `${f}:${n}`),
    );
    expect(offenders, MESSAGE).toEqual([]);
  });
});
