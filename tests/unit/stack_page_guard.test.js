// Every page change stacks (CONCEPTS.md): with easy reading on, a page opened
// from another keeps the page left as a live layer under it, and Back or an
// edge swipe reveals that layer at once. A page with nothing live under it
// uncovers a dark backdrop or a loading page instead (the poll prompt, #416:
// docs/board-poll-prompt.md, "Unfinished").
//
// A page is stacked one of two ways today:
// - a page of the navigation stack (navigation_stack.js, stack_entry.js,
//   article_gestures.js): it slides in over the live layer of the page left,
//   and its exit reveals that layer;
// - a page over easy reading (over_list_page.js): it opens over the article
//   list or the article, which stays on screen, held, and shows at once when
//   the page leaves. Only the reviewed shells below build one, and a page of
//   PTT's own screen (screen_page.js) holds what its kind's `under` names.
//
// This static guard walks the live source (the dormant src/js/board_poll_prompt/
// is never imported) and fails on a page over easy reading that holds no live
// page under it, or that no review has placed in the page stack:
// 1. a module other than the reviewed shells builds an OverListPage;
// 2. a kind of page of PTT's own screen holds something other than the
//    article list or the article (`under`);
// 3. a page the App Bar and the keys go to (input_page.js screenPages) is not
//    a page of PTT's own screen.
// A new page passes once it stacks: Back and an edge swipe reveal the page
// left at once, and it has its row in the page-stack table
// (docs/article-swipe-drawer-spec.md, "Pages in the stack"). Then add it to the
// lists below with what it holds underneath.
//
// The App Bar moves with every page built on OverListPage (over_list_motion.js,
// #451): tests/unit/over_list_page.test.js and
// tests/e2e/offline/mobile_over_list_app_bar.offline.spec.js.
import fs from "node:fs";
import path from "node:path";
import { screenPages } from "../../src/js/input_page";

const ROOT = path.resolve(__dirname, "../..");
const SRC = "src/js";
const DORMANT = "src/js/board_poll_prompt";
const APP = "src/js/pttchrome.jsx";

// The modules that build a page over easy reading, and what each holds under it.
const OVER_PAGE_SHELLS = {
  "src/js/screen_page.js": "a page of PTT's own screen, over what its kind's `under` holds (rule 2)",
  "src/js/user_query.js": "the user query page, over the user list or the article list it holds",
};

// What a page of PTT's own screen may hold underneath: a live page.
const LIVE_UNDER = {
  LIST_UNDER: "the article list, held on screen (screen_page.js)",
  ARTICLE_UNDER: "the article, held under its copy (article_movie.js)",
};

const RULE =
  'CONCEPTS.md "Every page change stacks": a page opened from another keeps the page left as a ' +
  "live layer under it, which Back and an edge swipe reveal at once. Make the page a stack page, " +
  "give it its row in the page-stack table (docs/article-swipe-drawer-spec.md, \"Pages in the " +
  'stack"), then list it in tests/unit/stack_page_guard.test.js with what it holds underneath.';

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

// Rule 2: every kind of page of PTT's own screen holds a live page.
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

// Rule 3: every page the App Bar and the keys go to (input_page.js
// screenPages) is a page of PTT's own screen. `names` are its App fields.
function strayScreenPages(sources, names) {
  const app = code(sources[APP] || "");
  const subclasses = new Set();
  for (const text of Object.values(sources)) {
    for (const m of code(text).matchAll(/\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+ScreenPage\b/g)) subclasses.add(m[1]);
  }
  const out = [];
  for (const name of names) {
    const made = app.match(new RegExp(`\\bthis\\.${name}\\s*=\\s*new\\s+([A-Za-z_$][\\w$]*)\\s*\\(`));
    if (!made) out.push(`${APP} builds no page for screenPages' \`${name}\``);
    else if (!subclasses.has(made[1])) {
      out.push(`screenPages' \`${name}\` (${made[1]}) takes the App Bar and the keys as a page over easy reading but is no ScreenPage holding a live page`);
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

describe("every page change stacks: pages over easy reading", () => {
  const sources = liveSources();

  test("only the reviewed shells build a page over easy reading", () => {
    expect(fail(unreviewedShells(sources))).toBe("");
  });

  test("each reviewed shell still builds one (no stale entry)", () => {
    const stale = Object.keys(OVER_PAGE_SHELLS)
      .filter((file) => !sources[file] || !/\bnew\s+OverListPage\s*\(/.test(code(sources[file])));
    expect(stale).toEqual([]);
  });

  test("every kind of page of PTT's own screen holds the article list or the article", () => {
    expect(fail(unheldKinds(sources))).toBe("");
    // The guard still sees the kinds it guards.
    const held = Object.values(sources).flatMap((t) => [...code(t).matchAll(/\bunder\s*:\s*(\w+)/g)].map((m) => m[1]));
    expect(new Set(held)).toEqual(new Set(Object.keys(LIVE_UNDER)));
  });

  test("every page the App Bar and the keys go to is a page of PTT's own screen", () => {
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
      "screenPages' `fakePrompt` (FakePrompt) takes the App Bar and the keys as a page over easy reading but is no ScreenPage holding a live page",
    ]);
  });
});
