// The poll prompt is dormant (#416, docs/board-poll-prompt.md): easy reading
// declines PTT's poll question on its own, and nothing the app runs may reach
// the prompt's code. Locks: no module outside src/js/board_poll_prompt/
// imports from it, and no stylesheet or test spec that runs does either.
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const DORMANT = "src/js/board_poll_prompt";

function files(dir, keep) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") out.push(...files(rel, keep));
    } else if (keep(rel)) out.push(rel);
  }
  return out;
}

// An import, require, CSS @import or bundler path naming the dormant folder.
const NAMES_IT = /board_poll_prompt\//;

describe("the dormant poll prompt", () => {
  test("its folder holds the prompt", () => {
    expect(fs.existsSync(path.join(ROOT, DORMANT, "board_poll_page.js"))).toBe(true);
  });

  test("no module outside its folder imports it", () => {
    const users = files("src", (f) => /\.(m?js|jsx|ts|tsx|css|scss)$/.test(f))
      .filter((f) => !f.startsWith(DORMANT + path.sep))
      .filter((f) => fs.readFileSync(path.join(ROOT, f), "utf8").split("\n")
        .some((line) => /\b(import|require|from|@import)\b/.test(line) && NAMES_IT.test(line)));
    expect(users).toEqual([]);
  });

  test("no spec that runs imports it", () => {
    const specs = files("tests/e2e", (f) => /\.spec\.js$/.test(f))
      .filter((f) => NAMES_IT.test(fs.readFileSync(path.join(ROOT, f), "utf8")));
    expect(specs).toEqual([]);
  });
});
