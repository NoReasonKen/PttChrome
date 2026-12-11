// vite.config.mjs must keep server.hmr: false.
//
// With HMR on, saving any watched source file makes the dev server broadcast a
// full reload to every open page: an offline e2e page reloads mid-run
// ("Execution context was destroyed", window.__app undefined) and the phone in
// dev-server mode reloads and logs in to PTT again. Developers restart the
// server after edits instead. No e2e test fails when the line is removed, so
// this static scan guards it (loading the config would pull in all of Vite).
import fs from "node:fs";
import path from "node:path";

const CODE = fs
  .readFileSync(path.join(__dirname, "..", "..", "vite.config.mjs"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("vite.config.mjs: no automatic reload on file change", () => {
  test("server.hmr is false", () => {
    expect(CODE).toMatch(/\bhmr\s*:\s*false\b/);
  });

  test("the Vite client socket stays enabled (forwardConsole travels over it)", () => {
    expect(CODE).not.toMatch(/\bws\s*:\s*false\b/);
  });
});
