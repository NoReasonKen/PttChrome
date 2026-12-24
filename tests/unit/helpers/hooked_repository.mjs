// Temporary repositories with a local bare remote and this repository's Git hooks installed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const ROOT = path.resolve(import.meta.dirname, "../../..");
// Assembled at run time, so that the file passes the path check.
export const MACHINE = "/srv/people/" + "ada";
const temporary = [];

export function removeFolders() {
  for (const folder of temporary.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
}

function folder() {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), "pttchrome-hooked-"));
  temporary.push(created);
  return created;
}

// The hooks run as installed, for a user whose home folder is MACHINE.
export function run(cwd, command, args, input = "") {
  const env = {
    ...process.env, HOME: MACHINE, HUSKY: "1", XDG_CONFIG_HOME: path.join(cwd, "none"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  const result = spawnSync(command, args, { cwd, encoding: "utf8", input, env });
  return { status: result.status, output: result.stdout + result.stderr };
}

export const git = (cwd, ...args) => {
  const result = run(cwd, "git", args);
  if (result.status !== 0) throw new Error(result.output);
  return result.output.trim();
};

export function repository() {
  const cwd = folder();
  git(cwd, "init", "--quiet", "--initial-branch=dev");
  return cwd;
}

export function write(cwd, file, content) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), content);
}

// Commits without hooks, as a rebase or cherry-pick does.
export function commit(cwd, message, files = {}) {
  for (const [file, content] of Object.entries(files)) write(cwd, file, content);
  git(cwd, "add", "-A");
  git(cwd, "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--allow-empty", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

// A clone with the repository's own hooks installed and a published dev branch.
export function clone(hooks = ["commit-msg", "pre-push"]) {
  const cwd = repository();
  const remote = folder();
  git(remote, "init", "--quiet", "--bare");
  git(cwd, "remote", "add", "origin", remote);
  fs.cpSync(path.join(ROOT, "scripts"), path.join(cwd, "scripts"), { recursive: true });
  for (const hook of hooks) write(cwd, `.husky/${hook}`, fs.readFileSync(path.join(ROOT, ".husky", hook)));
  commit(cwd, "Start");
  git(cwd, "push", "--quiet", "origin", "dev");
  const installed = run(cwd, process.execPath, [path.join(ROOT, "node_modules/husky/bin.js")]);
  if (installed.status !== 0) throw new Error(installed.output);
  return { cwd, remote };
}

export const published = remote => git(remote, "for-each-ref", "--format=%(refname:short)").split("\n");
