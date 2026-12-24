// The pre-push hook's credential check: every commit and tag message a push publishes.
import fs from "node:fs";
import path from "node:path";
import { ROOT, MACHINE, clone, commit, git, published, removeFolders, run, write } from "./helpers/hooked_repository.mjs";

// Assembled at run time, so that this file passes the checks it tests.
const TOKEN = "gh" + "p_" + "C".repeat(36);
const SECRET = "G".repeat(30);
const KEY = "client_" + "secret";
const HOME_PATH = `${MACHINE}/notes`;

afterEach(removeFolders);

const push = (cwd, ...refs) => run(cwd, "git", ["push", "origin", ...refs]);
const short = id => id.slice(0, 12);
const publish = cwd => git(cwd, "-c", "core.hooksPath=/dev/null", "push", "--quiet", "origin", "dev");

function expectBlocked(result, ...parts) {
  expect(result.output).toContain("Credential check blocked this push");
  expect(result.output).toContain("revoke");
  expect(result.status).not.toBe(0);
  for (const part of parts) expect(result.output).toContain(part);
  expect(result.output).not.toContain(TOKEN);
  expect(result.output).not.toContain(SECRET);
}

function topic() {
  const repo = clone();
  git(repo.cwd, "switch", "--quiet", "-c", "topic");
  return repo;
}

test("a credential committed with --no-verify is blocked before it is pushed", () => {
  const { cwd, remote } = clone(["pre-commit", "commit-msg", "pre-push"]);
  write(cwd, "a.js", `// one\nconst value = "${TOKEN}";\n`);
  git(cwd, "add", "-A");
  expect(run(cwd, "git", ["commit", "-m", "wip"]).output).toContain("github-token");
  git(cwd, "commit", "--quiet", "--no-verify", "-m", "wip");
  const skipped = git(cwd, "rev-parse", "HEAD");
  expectBlocked(push(cwd, "HEAD:refs/heads/topic"), `commit ${short(skipped)} "a.js":2: github-token`);
  expect(published(remote)).toEqual(["dev"]);
});

test.each(["new", "existing"])("a credential added and removed again is still blocked on a %s branch", kind => {
  const { cwd, remote } = topic();
  if (kind === "existing") git(cwd, "push", "--quiet", "origin", "topic");
  const added = commit(cwd, "Add", { "a.txt": TOKEN });
  const removed = commit(cwd, "Remove", { "a.txt": "clean\n" });
  const result = push(cwd, "topic");
  expectBlocked(result, `commit ${short(added)} "a.txt":1: github-token`);
  expect(result.output).not.toContain(short(removed));
  if (kind === "new") expect(published(remote)).toEqual(["dev"]);
  else expect(git(remote, "rev-parse", "topic")).toBe(git(cwd, "rev-parse", "origin/dev"));
});

test("a credential in a commit message or a tag message is blocked", () => {
  const { cwd } = clone();
  git(cwd, "tag", "-a", "bad", "-m", "Release", "-m", `Built with ${TOKEN}`);
  expectBlocked(push(cwd, "bad"), "tag ", "message:3: github-token");
  const id = commit(cwd, `Use ${TOKEN}`);
  expectBlocked(push(cwd, "dev"), `commit ${short(id)} message:1: github-token`);
});

test("a credential file is blocked by its name, also when a public one changes", () => {
  const { cwd } = topic();
  const added = commit(cwd, "Add", {
    ".env.local": "A=1\n", "android/release.p12": Buffer.from([0, 1, 2]), ".env.example": "A=\n",
  });
  const result = push(cwd, "topic");
  expectBlocked(result, `commit ${short(added)} ".env.local":1: credential-file`,
    `commit ${short(added)} "android/release.p12":1: credential-file`);
  expect(result.output).not.toContain(".env.example");

  git(cwd, "-c", "core.hooksPath=/dev/null", "push", "--quiet", "origin", "topic");
  const changed = commit(cwd, "Change", { ".env.local": "A=2\n" });
  expectBlocked(push(cwd, "topic"), `commit ${short(changed)} ".env.local":1: credential-file`);
  git(cwd, "reset", "--quiet", "--hard", added);
  git(cwd, "rm", "--quiet", ".env.local", "android/release.p12");
  commit(cwd, "Delete");
  expect(push(cwd, "topic").status).toBe(0);
});

test("a merge is judged by what it adds itself", () => {
  const { cwd } = topic();
  commit(cwd, "Topic", { "topic.txt": "t\n" });
  git(cwd, "switch", "--quiet", "dev");
  commit(cwd, "Dev", { "dev.txt": `${TOKEN}\n` });
  publish(cwd);
  git(cwd, "switch", "--quiet", "topic");
  git(cwd, "merge", "--quiet", "--no-commit", "--no-ff", "dev");
  commit(cwd, "Merge dev");
  expect(push(cwd, "topic").status).toBe(0);

  git(cwd, "switch", "--quiet", "dev");
  commit(cwd, "Dev again", { "dev2.txt": "d\n" });
  git(cwd, "switch", "--quiet", "topic");
  git(cwd, "merge", "--quiet", "--no-commit", "--no-ff", "dev");
  const evil = commit(cwd, "Merge dev again", { "resolved.txt": `r\n${TOKEN}\n` });
  expectBlocked(push(cwd, "topic"), `commit ${short(evil)} "resolved.txt":2: github-token`);
});

test("a credential that is already public does not block a later change of its file", () => {
  const { cwd } = clone();
  commit(cwd, "Old", { "a.txt": `${KEY}: "${SECRET}"\nb\n` });
  publish(cwd);
  commit(cwd, "New", { "a.txt": `${KEY}: "${SECRET}"\nc\n` });
  expect(push(cwd, "dev").status).toBe(0);
});

test("a value added under a field name that is already public is blocked", () => {
  const { cwd } = clone();
  commit(cwd, "Field", { "a.js": `const a = {\n  ${KEY}:\n    "",\n};\n` });
  expect(push(cwd, "dev").status).toBe(0);
  const id = commit(cwd, "Value", { "a.js": `const a = {\n  ${KEY}:\n    "${SECRET}",\n};\n` });
  expectBlocked(push(cwd, "dev"), `commit ${short(id)} "a.js":2: credential-assignment`);
});

test("a clean push and a branch deletion pass", () => {
  const { cwd, remote } = topic();
  commit(cwd, "One", { "a.js": "const access_token = process.env.APPLICATION_ACCESS_TOKEN;\n" });
  expect(push(cwd, "topic").status).toBe(0);
  expect(push(cwd, ":topic").status).toBe(0);
  expect(published(remote)).toEqual(["dev"]);
});

test("a push with a local path and a credential reports both, without either value", () => {
  const { cwd } = clone();
  const id = commit(cwd, "Both", { "a.txt": `${HOME_PATH}\n${TOKEN}\n`, [`${TOKEN}.txt`]: `${TOKEN}\n` });
  const result = push(cwd, "dev");
  expectBlocked(result, "Local path check blocked",
    `commit ${short(id)} "a.txt":1: this-machine-home`, `commit ${short(id)} "a.txt":2: github-token`,
    `"[REDACTED].txt":1: github-token`);
  expect(result.output).not.toContain(HOME_PATH);
});

test("the hook runs both checks in one process, which reads Git's ref list once", () => {
  expect(fs.readFileSync(path.join(ROOT, ".husky/pre-push"), "utf8").trim()).toBe("node scripts/scan-push.mjs");
});
