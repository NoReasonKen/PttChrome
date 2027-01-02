// A pull refreshes only at the very top of a page, so a text that asks for a
// refresh never names a pull direction: a reader in the middle of an article or
// at the end of a list has to think of the toolbar's refresh button.
import fs from "fs";
import path from "path";
import { parseSync } from "vite";
import { zh_TW } from "../../src/js/zh_TW_messages";
import { en_US } from "../../src/js/en_US_messages";

const SRC = path.join(__dirname, "..", "..", "src");

// A pull gesture. 下拉選單 and friends are dropdowns, not gestures.
const PULL_ZH = /[下上]拉(?!選單|式|清單|框)/;
const PULL_EN = /\bpull(s|ing)?( (down|up))?( again)? to\b|\bpull(s|ing)? (down|up)\b/i;
// What the pull would be for.
const REFRESH_ZH = /重新整理|重整|更新|重試|繼續/;
const REFRESH_EN = /\b(refresh|reload|retry|try again|continue)\b/i;

const asksToPull = (text) =>
  (PULL_ZH.test(text) && REFRESH_ZH.test(text)) || (PULL_EN.test(text) && REFRESH_EN.test(text));

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return /\.(js|jsx)$/.test(entry.name) && !entry.name.endsWith("_messages.js") ? [file] : [];
  });
}

// The text a node builds, `…` standing for what is only known at run time;
// null when the node is not a piece of text.
function textOf(node) {
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node.type === "JSXText") return node.value;
  if (node.type === "TemplateLiteral") {
    return node.quasis.map((q) => q.value.cooked).join("…");
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = textOf(node.left);
    const right = textOf(node.right);
    return left === null && right === null ? null : (left ?? "…") + (right ?? "…");
  }
  return null;
}

// Every string of a source file, concatenations read as one text.
function textsIn(file, code) {
  const { program, errors } = parseSync(file, code, { lang: "jsx" });
  expect(errors).toEqual([]);
  const out = [];
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const text = typeof node.type === "string" ? textOf(node) : null;
    if (text !== null) out.push(text);
    Object.values(node).forEach(visit);
  };
  visit(program);
  return out;
}

const catalogs = { zh_TW, en_US };

describe("Texts that ask for a refresh", () => {
  test("the check tells a pull-to-refresh request from a dropdown and the next-article gesture", () => {
    expect(asksToPull("操作逾時，下拉重新整理以重試")).toBe(true);
    expect(asksToPull("下拉更新可重試")).toBe(true);
    expect(asksToPull("往上拉以繼續讀")).toBe(true);
    expect(asksToPull("Pull down to refresh and retry.")).toBe(true);
    expect(asksToPull("Pull to refresh to retry")).toBe(true);
    expect(asksToPull("從下拉選單選擇後重試")).toBe(false);
    expect(asksToPull("下一篇・再往上拉")).toBe(false);
    expect(asksToPull("Next post · keep pulling up")).toBe(false);
    expect(textsIn("a.js", "const a = x + '，下拉' + '重新整理';").some(asksToPull)).toBe(true);
  });

  test.each(Object.entries(catalogs))("no %s message asks for a pull", (_, catalog) => {
    const offenders = Object.keys(catalog).filter((key) => asksToPull(catalog[key].message));
    expect(offenders).toEqual([]);
  });

  test.each(Object.entries(catalogs))("the next-article gesture and the empty headline page are the only pulls %s names", (_, catalog) => {
    const named = Object.keys(catalog).filter((key) => {
      const text = catalog[key].message;
      return PULL_ZH.test(text) || PULL_EN.test(text) || /\bpulling\b/i.test(text);
    });
    // The headline page without a list is always at its top, where a pull works.
    expect(named.filter((key) => key !== "headlines_failed")).toEqual(["next_article_pull"]);
  });

  test("no string in the source asks for a pull", () => {
    const offenders = sourceFiles(SRC).flatMap((file) =>
      textsIn(file, fs.readFileSync(file, "utf8"))
        .filter(asksToPull)
        .map((text) => `${path.relative(SRC, file)}: ${text}`),
    );
    expect([...new Set(offenders)]).toEqual([]);
  });
});
