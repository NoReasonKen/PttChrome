// One module says where an article stands in a list
// (src/js/article_position.js). A caller that matches rows itself guesses by
// the header's title or a row's number, and marks or opens another article.
// So the parts such a match is made of are used only by the files below,
// each for another question than "which row is this article?".
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");

const ALLOWED = {
  "src/js/article_position.js": "the module that answers",
  "src/js/twin_rows.js": "its comparison of the articles around a row",
  "src/js/row_identity.js": "defines the row identity",
  "src/js/long_push_anchor.js": "defines the subject comparison and the long push's own anchor",
  "src/js/long_push_session.js": "the anchor of the article being pushed, checked under PTT's cursor before each key",
  "src/js/list_session.js": "that anchor again, under PTT's cursor",
  "src/js/new_comments.js": "which comment records are the same article's",
  "src/js/repeat_search.js": "whether PTT's cursor row is of a thread, not which article it is",
  "src/js/page_route.js": "whether the row under PTT's cursor, already chosen, is the article",
  "src/js/thread_jump.js": "whether the row under PTT's cursor is the jump's source article"
};

const FORBIDDEN = [
  [/from\s+['"][^'"]*\/twin_rows['"]/, "imports twin_rows.js"],
  [/\bsameRow\s*\(/, "compares a row identity (sameRow)"],
  [/\bsubjectMatches\s*\(/, "matches a row by its title (subjectMatches)"],
  [/\b(?:checkCursorAnchor|findAnchorRowNum)\s*\(/, "looks for a row by the long push's anchor"],
  [/\b(?:rowsMatching|pickTwin|articleRow|identityRows|findCurrentNum)\s*\(/, "finds an article's row itself"]
];

const code = source => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

function violations(source) {
  return FORBIDDEN.filter(([pattern]) => pattern.test(code(source))).map(([, what]) => what);
}

function sources(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(file);
    return /\.[jt]sx?$/.test(entry.name) ? [file] : [];
  });
}

test("only article_position.js finds the row of an article", () => {
  const found = sources("src").filter(file => !ALLOWED[file])
    .flatMap(file => violations(fs.readFileSync(path.join(ROOT, file), "utf8")).map(what => `${file} ${what}`));
  expect(
    found,
    "Ask src/js/article_position.js (findOnPttPage, findInShownList) instead: CONCEPTS.md, \"An article's place is proven, or left alone\"."
  ).toEqual([]);
});

test("every file allowed to compare rows still does", () => {
  const idle = Object.keys(ALLOWED).filter(file => !violations(fs.readFileSync(path.join(ROOT, file), "utf8")).length);
  expect(idle).toEqual([]);
});

test.each([
  ["import { pickTwin } from './twin_rows';", 1],
  ["if (sameRow(want, text) === 'same') found.push(y);", 1],
  ["entries.filter(e => subjectMatches(e.subject, subject))", 1],
  ["// as sameRow(want, text) does\nconst sameRow = row === other;", 0]
])("tells a row match in code from a mention: %s", (source, count) => {
  expect(violations(source)).toHaveLength(count);
});
