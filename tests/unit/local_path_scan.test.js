import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { linkLeavesRepository, localPathFindings, redactLocalPaths } from "../../scripts/local-path-patterns.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const script = path.join(ROOT, "scripts/scan-local-paths.mjs");
const temporary = [];

// Assembled at run time, so that this file passes the check it tests.
const LINUX = "/ho" + "me/";
const MAC = "/Us" + "ers/";
const WINDOWS = "C:\\Us" + "ers\\";
const ADA = `${LINUX}ada`;
const MACHINE = "/srv/people/" + "ada";
const NEW = "0".repeat(40);

afterEach(() => {
  for (const folder of temporary.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

function folder() {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), "pttchrome-local-paths-"));
  temporary.push(created);
  return created;
}

// The hooks run as installed, for a user whose home folder is MACHINE.
function run(cwd, command, args, input = "") {
  const env = {
    ...process.env, HOME: MACHINE, HUSKY: "1", XDG_CONFIG_HOME: path.join(cwd, "none"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  const result = spawnSync(command, args, { cwd, encoding: "utf8", input, env });
  return { status: result.status, output: result.stdout + result.stderr };
}
const git = (cwd, ...args) => {
  const result = run(cwd, "git", args);
  if (result.status !== 0) throw new Error(result.output);
  return result.output.trim();
};
const scan = (cwd, args, input) => run(cwd, process.execPath, [script, ...args], input);

function repository() {
  const cwd = folder();
  git(cwd, "init", "--quiet", "--initial-branch=dev");
  return cwd;
}

function write(cwd, file, content) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), content);
}

// Commits without hooks, as a rebase or cherry-pick does.
function commit(cwd, message, files = {}) {
  for (const [file, content] of Object.entries(files)) write(cwd, file, content);
  git(cwd, "add", "-A");
  git(cwd, "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--allow-empty", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

// A clone with the repository's own hooks installed and a published dev branch.
function clone(hooks = ["commit-msg", "pre-push"]) {
  const cwd = repository();
  const remote = folder();
  git(remote, "init", "--quiet", "--bare");
  git(cwd, "remote", "add", "origin", remote);
  for (const file of ["scan-local-paths.mjs", "local-path-patterns.mjs", "edit-guard.mjs", "scan-credentials.mjs", "credential-patterns.mjs"]) {
    write(cwd, `scripts/${file}`, fs.readFileSync(path.join(ROOT, "scripts", file)));
  }
  for (const hook of hooks) write(cwd, `.husky/${hook}`, fs.readFileSync(path.join(ROOT, ".husky", hook)));
  commit(cwd, "Start");
  git(cwd, "push", "--quiet", "origin", "dev");
  expect(run(cwd, process.execPath, [path.join(ROOT, "node_modules/husky/bin.js")]).status).toBe(0);
  return { cwd, remote };
}
const published = remote => git(remote, "for-each-ref", "--format=%(refname:short)").split("\n");

function expectBlocked(result, ...parts) {
  expect(result.output).toContain("Local path check blocked");
  expect(result.status).not.toBe(0);
  for (const part of parts) expect(result.output).toContain(part);
  expect(result.output).not.toMatch(/\bada\b/);
}

describe("rules", () => {
  const rules = (text, home = "") => localPathFindings(text, home).map(({ rule }) => rule);

  test.each([
    [`${LINUX}ada/project/a.js`], [`cd ${LINUX}ada`], [`"\\n${LINUX}ada/a"`], [`file://${LINUX}ada/a`],
    [`${LINUX.replaceAll("/", "\\/")}ada\\/a`], [`${MAC}ada/Library`], [`${WINDOWS}ada\\a`],
    [`${WINDOWS.replaceAll("\\", "\\\\")}ada\\\\a`], [`${WINDOWS.replaceAll("\\", "/").toLowerCase()}ada/a`],
    [`/mnt/c${MAC}ada/a`], [`/c${MAC}ada/a`], [`\\\\wsl$\\Ubuntu${LINUX.replaceAll("/", "\\")}ada`],
    [`${WINDOWS}小明\\a`],
  ])("blocks a home folder: %#", text => expect(rules(text)).toEqual(["home-folder"]));

  test.each([
    `${LINUX}node/app`, `${LINUX}runner/work`, `${LINUX}someone/`, `${LINUX}<user>/a`, `${LINUX}$USER/a`, `${LINUX}\${name}/a`,
    `${LINUX}*/a`, `${LINUX}.../a`, `${MAC}Shared/a`, `${WINDOWS}Public\\a`, `${WINDOWS}<name>\\a`, "~/project",
    `pgup/pgdn${LINUX}end`, `https://example.org${LINUX}news/`, "https://api.github.com/users/ada/repos", "src/home/list.js",
  ])("passes %s", text => expect(rules(text, MACHINE)).toEqual([]));

  test("finds this machine's home folder outside the usual places and in derived names", () => {
    for (const text of [`${MACHINE}/a`, `cache/${MACHINE.replaceAll("/", "-")}-project`, encodeURIComponent(MACHINE), MACHINE.slice(1)]) {
      expect(rules(text, MACHINE)).toEqual(["this-machine-home"]);
    }
    expect(rules(`${MACHINE}m/a`, MACHINE)).toEqual([]);
    expect(rules("/github/home/a", "/github/home")).toEqual([]);
    expect(rules("/root/a", "/root")).toEqual([]);
  });

  test("reports each line once and can remove the path from a label", () => {
    expect(localPathFindings(`a\n${ADA}/x ${ADA}/y\n\n${ADA}`, ADA)).toEqual([
      { rule: "home-folder", line: 2 }, { rule: "home-folder", line: 4 },
    ]);
    expect(redactLocalPaths(`x${MACHINE.replaceAll("/", "-")}.txt`, MACHINE)).not.toContain("ada");
  });

  test.each([
    ["docs/a.md", "/opt/a.md", true], ["docs/a.md", "D:\\a.md", true], ["docs/a.md", "../../a.md", true],
    ["a.md", "docs/../../a.md", true], ["docs/a.md", "../README.md", false], ["docs/a.md", "b.md", false],
  ])("a link at %s to %s leaves the repository: %s", (file, target, leaves) => {
    expect(linkLeavesRepository(file, target)).toBe(leaves);
  });
});

describe("index", () => {
  test("blocks a link into a home folder, also when it replaces a tracked file", () => {
    const cwd = repository();
    commit(cwd, "Start", { "docs/api.md": "text\n" });
    fs.rmSync(path.join(cwd, "docs/api.md"));
    fs.symlinkSync(`${ADA}/checkout/docs/api.md`, path.join(cwd, "docs/api.md"));
    git(cwd, "add", "-A");
    for (const mode of ["--staged", "--tracked"]) {
      expectBlocked(scan(cwd, [mode]), '"docs/api.md":1: symlink-outside-repository', "git rm --cached");
    }
  });

  test("judges the staged content, not the working copy", () => {
    const cwd = repository();
    write(cwd, "a.txt", `one\n${ADA}/x\n`);
    git(cwd, "add", "-A");
    write(cwd, "a.txt", "clean\n");
    expectBlocked(scan(cwd, ["--staged"]), '"a.txt":2: home-folder');
    git(cwd, "add", "-A");
    write(cwd, "a.txt", `${ADA}/x\n`);
    expect(scan(cwd, ["--staged"]).status).toBe(0);
  });

  test("--tracked also sees unchanged files, --staged ignores deletions", () => {
    const cwd = repository();
    commit(cwd, "Start", { "a.txt": `${ADA}/x\n`, [`b${MACHINE.replaceAll("/", "-")}.txt`]: "b\n" });
    expect(scan(cwd, ["--staged"]).status).toBe(0);
    expectBlocked(scan(cwd, ["--tracked"]), '"a.txt":1: home-folder', "this-machine-home (file name)");
    git(cwd, "rm", "--quiet", "-r", ".");
    expect(scan(cwd, ["--staged"]).status).toBe(0);
  });

  test("fails closed on a wrong invocation or unreadable Git data", () => {
    const cwd = repository();
    expect(scan(cwd, ["--other"]).status).toBe(2);
    expect(scan(cwd, ["--message"]).status).toBe(2);
    expect(scan(cwd, ["--pre-push"], `refs/heads/dev ${"1".repeat(40)} refs/heads/dev ${NEW}\n`).status).toBe(2);
    fs.rmSync(path.join(cwd, ".git"), { recursive: true });
    expect(scan(cwd, ["--staged"]).status).toBe(2);
  });

  test("CI and the pre-push trial run use the same check", () => {
    const read = file => fs.readFileSync(path.join(ROOT, file), "utf8");
    expect(JSON.parse(read("package.json")).scripts["check:local-paths"]).toBe("node scripts/scan-local-paths.mjs --tracked");
    expect(read(".github/workflows/test.yml")).toMatch(/yarn check:local-paths\s+yarn check:credentials\s+yarn test:unit/);
    expect(read("scripts/verify-commit.mjs")).toContain('["scan-local-paths", "--tracked"]');
  });
});

describe("installed hooks", () => {
  test("pre-commit stops the commit", () => {
    const { cwd } = clone(["pre-commit"]);
    fs.mkdirSync(path.join(cwd, "docs"));
    fs.symlinkSync(`${ADA}/checkout/docs/api.md`, path.join(cwd, "docs/api.md"));
    git(cwd, "add", "-A");
    const before = git(cwd, "rev-parse", "HEAD");
    expectBlocked(run(cwd, "git", ["commit", "-m", "Add docs"]), "symlink-outside-repository");
    expect(git(cwd, "rev-parse", "HEAD")).toBe(before);
  });

  test("commit-msg stops a message with a path and passes a clean one", () => {
    const { cwd } = clone();
    expectBlocked(run(cwd, "git", ["commit", "--allow-empty", "-m", "Fix", "-m", `Seen in ${ADA}/log`]), "message:3: home-folder");
    expect(run(cwd, "git", ["commit", "--allow-empty", "-m", `Fix the container's ${LINUX}node/app`]).status).toBe(0);
  });

  test("a clean push of a new branch, an existing branch and a deletion pass", () => {
    const { cwd, remote } = clone();
    git(cwd, "switch", "--quiet", "-c", "topic");
    commit(cwd, "One", { "a.txt": `${LINUX}<user>/x\n` });
    expect(run(cwd, "git", ["push", "origin", "topic"]).status).toBe(0);
    commit(cwd, "Two", { "a.txt": "b\n" });
    expect(run(cwd, "git", ["push", "origin", "topic"]).status).toBe(0);
    expect(published(remote)).toEqual(["dev", "topic"]);
    expect(run(cwd, "git", ["push", "origin", ":topic"]).status).toBe(0);
    expect(published(remote)).toEqual(["dev"]);
  });

  test.each(["new", "existing"])("a path added and removed again is still blocked on a %s branch", kind => {
    const { cwd, remote } = clone();
    git(cwd, "switch", "--quiet", "-c", "topic");
    if (kind === "existing") git(cwd, "push", "--quiet", "origin", "topic");
    const added = commit(cwd, "Add", { "a.txt": `one\n${ADA}/x\n` });
    const removed = commit(cwd, "Remove", { "a.txt": "one\n" });
    const result = run(cwd, "git", ["push", "origin", "topic"]);
    expectBlocked(result, `commit ${added.slice(0, 12)} "a.txt":2: home-folder`);
    expect(result.output).not.toContain(removed.slice(0, 12));
    if (kind === "new") expect(published(remote)).toEqual(["dev"]);
    else expect(git(remote, "rev-parse", "topic")).toBe(git(cwd, "rev-parse", "origin/dev"));
  });

  test("a link and a message that skipped the commit hooks are blocked", () => {
    const { cwd } = clone();
    fs.symlinkSync(`${ADA}/x`, path.join(cwd, "link"));
    const link = commit(cwd, "Link");
    const message = commit(cwd, `Seen in ${ADA}/log`);
    expectBlocked(run(cwd, "git", ["push", "origin", "dev"]),
      `commit ${link.slice(0, 12)} "link":1: symlink-outside-repository`, `commit ${message.slice(0, 12)} message:1: home-folder`);
  });

  test("a commit made with --no-verify is still judged before it is pushed", () => {
    const { cwd, remote } = clone(["pre-commit", "commit-msg", "pre-push"]);
    write(cwd, "a.txt", `${ADA}/x\n`);
    git(cwd, "add", "-A");
    expectBlocked(run(cwd, "git", ["commit", "-m", "wip"]), '"a.txt":1: home-folder');
    git(cwd, "commit", "--quiet", "--no-verify", "-m", "wip");
    const skipped = git(cwd, "rev-parse", "HEAD");
    expectBlocked(run(cwd, "git", ["push", "origin", "HEAD:refs/heads/topic"]), `commit ${skipped.slice(0, 12)} "a.txt":1: home-folder`);
    expect(published(remote)).toEqual(["dev"]);
  });

  test("a merge is judged by what it adds itself", () => {
    const { cwd } = clone();
    git(cwd, "switch", "--quiet", "-c", "topic");
    commit(cwd, "Topic", { "topic.txt": "t\n" });
    git(cwd, "switch", "--quiet", "dev");
    commit(cwd, "Dev", { "dev.txt": "d\n" });
    git(cwd, "merge", "--quiet", "--no-commit", "--no-ff", "topic");
    const clean = commit(cwd, "Merge topic");
    expect(git(cwd, "rev-list", "--parents", "-1", clean).split(" ")).toHaveLength(3);
    expect(run(cwd, "git", ["push", "origin", "dev"]).status).toBe(0);

    git(cwd, "switch", "--quiet", "topic");
    commit(cwd, "Topic again", { "topic.txt": "t2\n" });
    git(cwd, "switch", "--quiet", "dev");
    commit(cwd, "Dev again", { "dev.txt": "d2\n" });
    git(cwd, "merge", "--quiet", "--no-commit", "--no-ff", "topic");
    const evil = commit(cwd, "Merge topic again", { "resolved.txt": `r\n${ADA}/x\n` });
    expectBlocked(run(cwd, "git", ["push", "origin", "dev"]), `commit ${evil.slice(0, 12)} "resolved.txt":2: home-folder`);
  });

  test("a line that is already public does not block a later change of its file", () => {
    const { cwd } = clone();
    commit(cwd, "Old", { "a.txt": `${ADA}/x\nb\n` });
    git(cwd, "-c", "core.hooksPath=/dev/null", "push", "--quiet", "origin", "dev");
    commit(cwd, "New", { "a.txt": `${ADA}/x\nc\n` });
    expect(run(cwd, "git", ["push", "origin", "dev"]).status).toBe(0);
  });

  test("a push to a URL compares with the remote's own branch", () => {
    const { cwd, remote } = clone();
    commit(cwd, "Old", { "a.txt": `${ADA}/x\n` });
    git(cwd, "-c", "core.hooksPath=/dev/null", "push", "--quiet", remote, "dev");
    commit(cwd, "New", { "b.txt": "b\n" });
    expect(run(cwd, "git", ["push", remote, "dev"]).status).toBe(0);
  });

  test("a tag's message is judged, and deleting a tag passes", () => {
    const { cwd } = clone();
    git(cwd, "tag", "-a", "good", "-m", "Release");
    expect(run(cwd, "git", ["push", "origin", "good"]).status).toBe(0);
    git(cwd, "tag", "-a", "bad", "-m", `Built in ${ADA}/x`);
    expectBlocked(run(cwd, "git", ["push", "origin", "bad"]), "tag ", "message:1: home-folder");
    expect(run(cwd, "git", ["push", "origin", ":good"]).status).toBe(0);
  });
});
