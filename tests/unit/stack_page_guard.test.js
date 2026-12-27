// Every page change stacks: with easy reading on, a page opened from another
// keeps the page left as a live layer under it, and Back or an edge swipe
// reveals that layer at once. So every page must itself be able to stay alive
// under a page opened from it: it is a page of the navigation stack
// (navigation_stack.js, stack_entry.js, article_gestures.js).
//
// A page over easy reading (over_list_page.js) is not one: what is under it
// stays held, but it cannot be kept under another page. The modules that still
// build one are exceptions, each with the issue that moves it onto the stack.
//
// This static guard reads the page-stack table
// (docs/article-swipe-drawer-spec.md, "Pages in the stack") and the live source
// (the dormant src/js/board_poll_prompt/ is never imported), and fails on:
// 1. a row whose "Kept alive under" is "Nothing" and links no issue;
// 2. a module outside the exceptions that builds an OverListPage, an exception
//    that names no issue, or one that no longer builds it;
// 3. a kind of page of PTT's own screen (screen_page.js) that holds something
//    other than the article list or the article (`under`);
// 4. a page the App Bar and the keys go to (input_page.js screenPages) that is
//    not a page of PTT's own screen.
//
// The App Bar moves with every page built on OverListPage (over_list_motion.js,
// #451): tests/unit/over_list_page.test.js and
// tests/e2e/offline/mobile_over_list_app_bar.offline.spec.js.
import fs from "node:fs";
import path from "node:path";
import { screenPages } from "../../src/js/input_page";

const ROOT = path.resolve(__dirname, "../..");
const SRC = "src";
const DORMANT = "src/js/board_poll_prompt";
const APP = "src/js/pttchrome.jsx";
const TABLE_DOC = "docs/article-swipe-drawer-spec.md";
const TABLE_HEADING = "## Pages in the stack";

// The exceptions: the modules that still build a page over easy reading, and
// the issues that move their pages onto the navigation stack. Only remove
// entries.
const OVER_PAGE_SHELLS = {
  // 進板畫面 and 動畫 (#547).
  "src/js/screen_page.js": ["#547"],
  // 查詢作者 and 查詢網友.
  "src/js/user_query.js": ["#553"],
};

// What a page of PTT's own screen may hold underneath: a live page.
const LIVE_UNDER = {
  LIST_UNDER: "the article list, held on screen (screen_page.js)",
  ARTICLE_UNDER: "the article, held under its copy (article_movie.js)",
};

const RULE =
  "Make the page a page of the navigation stack, so that it stays alive under a page opened from " +
  "it (principle: every page change stacks). An exception needs an issue that will fix it, linked " +
  "in the table cell or named in OVER_PAGE_SHELLS.";

function liveSources() {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (rel !== DORMANT) walk(rel);
      } else if (/\.(m?js|jsx)$/.test(entry.name)) {
        out[rel] = fs.readFileSync(path.join(ROOT, rel), "utf8");
      }
    }
  };
  walk(SRC);
  return out;
}

// Source text without comments, so a comment naming a class builds nothing.
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`\\])\/\/.*$/gm, "$1");
}

// Rule 1: every module that builds an OverListPage is a reviewed shell.
function unreviewedShells(sources, shells = OVER_PAGE_SHELLS) {
  return Object.keys(sources)
    .filter((file) => /\bnew\s+OverListPage\s*\(/.test(code(sources[file])))
    .filter((file) => !(file in shells))
    .map((file) => `${file} builds a page over easy reading (new OverListPage) that no review placed in the page stack`);
}

// Rule 2, the list itself: every exception names the issue that ends it.
function shellsWithoutIssue(shells = OVER_PAGE_SHELLS) {
  return Object.entries(shells)
    .filter(([, issues]) => !issues.length || !issues.every((issue) => /^#\d+$/.test(issue)))
    .map(([file]) => `${file} is an exception that names no issue`);
}

// Rule 2, the list shrinks: an exception whose module builds no such page.
function staleShells(sources, shells = OVER_PAGE_SHELLS) {
  return Object.keys(shells)
    .filter((file) => !sources[file] || !/\bnew\s+OverListPage\s*\(/.test(code(sources[file])))
    .map((file) => `${file} builds no OverListPage any more: remove it from OVER_PAGE_SHELLS`);
}

// A cell that says nothing keeps the page alive, however it is written.
const KEPT_UNDER_NOTHING = /^(?:(?:nothing|none|no page)\b|[-–—])/i;

// Rule 1: a row of the page-stack table that keeps its page alive under
// nothing links the issue that will fix it. The columns are found by their
// header names; a table that cannot be read is a finding, never a pass.
function unkeptRows(doc) {
  const start = doc.indexOf(`\n${TABLE_HEADING}\n`);
  if (start < 0) return [`${TABLE_DOC} has no "${TABLE_HEADING}" section`];
  const section = doc.slice(start + TABLE_HEADING.length + 2).split(/\n## /)[0];
  const table = section.match(/(?:^\|.*\n?)+/m);
  if (!table) return [`${TABLE_DOC} has no table under "${TABLE_HEADING}"`];
  const [header, , ...rows] = table[0].trim().split("\n")
    .map((line) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim()));
  const page = header.indexOf("Page");
  const kept = header.indexOf("Kept alive under");
  if (page < 0 || kept < 0) return ['the page-stack table lacks the column "Page" or "Kept alive under"'];
  if (!rows.length) return ["the page-stack table has no rows"];
  const issue = /\[#(\d+)\]\(https:\/\/github\.com\/NoReasonKen\/PttChrome\/issues\/\1\)/;
  return rows.flatMap((cells) => {
    if (cells.length !== header.length) return [`the page-stack table has a row with ${cells.length} cells: ${cells[page]}`];
    if (!cells[kept]) return [`the row "${cells[page]}" leaves "Kept alive under" empty`];
    if (!KEPT_UNDER_NOTHING.test(cells[kept]) || issue.test(cells[kept])) return [];
    return [`the row "${cells[page]}" is kept alive under nothing and links no issue`];
  });
}

// Rule 3: every kind of page of PTT's own screen holds a live page.
function unheldKinds(sources, live = LIVE_UNDER) {
  const out = [];
  for (const [file, text] of Object.entries(sources)) {
    const body = code(text);
    if (!/\bScreenPage\b/.test(body)) continue;
    for (const m of body.matchAll(/\bunder\s*:\s*([A-Za-z_$][\w$]*)/g)) {
      if (!(m[1] in live)) {
        out.push(`${file}: a page of PTT's own screen holds \`${m[1]}\` underneath, not the article list or the article`);
      }
    }
  }
  return out;
}

// Rule 4: every page the App Bar and the keys go to (input_page.js
// screenPages) is a page of PTT's own screen, or one the app holds itself, which is a
// page of the stack (local_page.js). `names` are its App fields.
function strayScreenPages(sources, names) {
  const app = code(sources[APP] || "");
  const subclasses = new Set();
  for (const text of Object.values(sources)) {
    for (const m of code(text).matchAll(/\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+(?:ScreenPage|LocalPage)\b/g)) subclasses.add(m[1]);
  }
  const out = [];
  for (const name of names) {
    const made = app.match(new RegExp(`\\bthis\\.${name}\\s*=\\s*new\\s+([A-Za-z_$][\\w$]*)\\s*\\(`));
    if (!made) out.push(`${APP} builds no page for screenPages' \`${name}\``);
    else if (!subclasses.has(made[1])) {
      out.push(`screenPages' \`${name}\` (${made[1]}) takes the App Bar and the keys as a page over easy reading but is no ScreenPage holding a live page and no LocalPage`);
    }
  }
  return out;
}

// The App fields input_page.js#screenPages reads.
function screenPageNames() {
  const names = [];
  const core = new Proxy({}, { get: (_, name) => (typeof name === "string" && names.push(name), undefined) });
  screenPages(core);
  return names;
}

const fail = (found) => (found.length ? `${found.join("\n")}\n\n${RULE}` : "");

describe("every page change stacks: every page is a live layer", () => {
  const sources = liveSources();
  const doc = fs.readFileSync(path.join(ROOT, TABLE_DOC), "utf8");

  test("every page of the page-stack table stays alive under another, or links its issue", () => {
    expect(fail(unkeptRows(doc))).toBe("");
  });

  test("only the exceptions build a page over easy reading", () => {
    expect(fail(unreviewedShells(sources))).toBe("");
  });

  test("each exception names its issue", () => {
    expect(fail(shellsWithoutIssue())).toBe("");
  });

  test("each exception still builds its page (no stale entry)", () => {
    expect(fail(staleShells(sources))).toBe("");
  });

  test("every kind of page of PTT's own screen holds the article list or the article", () => {
    expect(fail(unheldKinds(sources))).toBe("");
    // The guard still sees the kinds it guards.
    const held = Object.values(sources).flatMap((t) => [...code(t).matchAll(/\bunder\s*:\s*(\w+)/g)].map((m) => m[1]));
    expect(new Set(held)).toEqual(new Set(Object.keys(LIVE_UNDER)));
  });

  test("every page the App Bar and the keys go to is a page of PTT's own screen or one the app holds itself", () => {
    const names = screenPageNames();
    expect(names.length).toBeGreaterThan(0);
    expect(fail(strayScreenPages(sources, names))).toBe("");
  });
});

// The rules on an invented page: a prompt over a loading page, with its own
// shell, its own kind of what is underneath, and registered as an over page.
describe("the guard on an invented page with nothing live under it", () => {
  const sources = {
    [APP]: "this.boardNotes = new BoardNotes(this);\nthis.fakePrompt = new FakePrompt(this);",
    "src/js/board_notes.js": "export class BoardNotes extends ScreenPage {}\nconst K = { under: LIST_UNDER };",
    "src/js/screen_page.js": "const shell = new OverListPage(view, {});",
    "src/js/fake_prompt.js": [
      "// new OverListPage( in a comment builds nothing",
      "const shell = new OverListPage(view, { wide: true });",
      "export class FakeVote extends ScreenPage {}",
      "const KIND = { under: LOADING_UNDER };",
      "export class FakePrompt {}",
    ].join("\n"),
  };

  test("rule 1 names the prompt's shell", () => {
    expect(unreviewedShells(sources)).toEqual([
      "src/js/fake_prompt.js builds a page over easy reading (new OverListPage) that no review placed in the page stack",
    ]);
  });

  test("rule 2 names the kind holding the loading page", () => {
    expect(unheldKinds(sources)).toEqual([
      "src/js/fake_prompt.js: a page of PTT's own screen holds `LOADING_UNDER` underneath, not the article list or the article",
    ]);
  });

  test("rule 3 names the over page that is no ScreenPage", () => {
    expect(strayScreenPages(sources, ["boardNotes", "fakePrompt"])).toEqual([
      "screenPages' `fakePrompt` (FakePrompt) takes the App Bar and the keys as a page over easy reading but is no ScreenPage holding a live page and no LocalPage",
    ]);
  });
});

// Rules 1 and 2 on changed copies of the real table and of a real module.
describe("the guard on changed copies of the table and the source", () => {
  const doc = fs.readFileSync(path.join(ROOT, TABLE_DOC), "utf8");
  const sources = liveSources();
  const changed = (from, to) => {
    expect(doc).toContain(from);
    return doc.replace(from, to);
  };
  const header = "| Page | Right swipe | Left swipe | Back and right swipe reveal | Kept alive under |";
  // A table of its own, so that the cases do not depend on the real rows.
  const table = (kept, columns = "| Page | Kept alive under |") =>
    `# Spec\n\n${TABLE_HEADING}\n\n${columns}\n| --- | --- |\n| New page | ${kept} |\n`;

  test("a row kept alive under nothing without a link to its issue fails", () => {
    const named = ['the row "New page" is kept alive under nothing and links no issue'];
    expect(unkeptRows(table("Nothing"))).toEqual(named);
    expect(unkeptRows(table("Nothing (#12)"))).toEqual(named);
    expect(unkeptRows(table("Nothing (#TBD)"))).toEqual(named);
    for (const cell of ["None", "No page", "-", "–", "—"]) expect(unkeptRows(table(cell))).toEqual(named);
    expect(unkeptRows(table("Nothing ([#12](https://github.com/NoReasonKen/PttChrome/issues/12))"))).toEqual([]);
    expect(unkeptRows(table("Its mails", "| Kept alive under | Page |"))).toEqual([]);
    // A real row changed to keep nothing.
    expect(unkeptRows(changed("| Its mails |", "| Nothing |")).join()).toContain('the row "Easy-reading mail list');
  });

  test("a table that cannot be read fails", () => {
    expect(unkeptRows(changed(TABLE_HEADING, "## Pages"))).toEqual([`${TABLE_DOC} has no "${TABLE_HEADING}" section`]);
    expect(unkeptRows(`\n${TABLE_HEADING}\n\nNo table.\n\n## Next\n\n| Page |\n`)).toEqual([
      `${TABLE_DOC} has no table under "${TABLE_HEADING}"`,
    ]);
    expect(unkeptRows(changed(header, header.replace("Kept alive under", "Kept under")))).toEqual([
      'the page-stack table lacks the column "Page" or "Kept alive under"',
    ]);
    expect(unkeptRows(`\n${TABLE_HEADING}\n\n| Page | Kept alive under |\n| --- | --- |\n`)).toEqual([
      "the page-stack table has no rows",
    ]);
  });

  test("a new shell, a shell that is gone and an exception without an issue fail", () => {
    const file = "src/js/post_info.js";
    expect(sources[file]).toBeDefined();
    const copy = { ...sources, [file]: `${sources[file]}\nconst shell = new OverListPage(view, {});\n` };
    expect(unreviewedShells(copy)).toEqual([
      `${file} builds a page over easy reading (new OverListPage) that no review placed in the page stack`,
    ]);
    const gone = "src/js/user_query.js";
    const without = { ...sources, [gone]: sources[gone].replace(/new OverListPage\(/g, "stackPage(") };
    expect(staleShells(without)).toEqual([`${gone} builds no OverListPage any more: remove it from OVER_PAGE_SHELLS`]);
    expect(shellsWithoutIssue({ a: [], b: ["#TBD"], c: ["#1", "later"], d: ["#1"] })).toEqual(
      ["a", "b", "c"].map((name) => `${name} is an exception that names no issue`));
  });
});
