// Keeps local machine paths out of this public repository. Used by the Git hooks in .husky/,
// verify-commit.mjs and CI; docs/run-local.md describes the rules.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { linkLeavesRepository, localPathFindings, redactLocalPaths } from "./local-path-patterns.mjs";

const USAGE = "Usage: node scripts/scan-local-paths.mjs --staged|--tracked|--message <file>|--pre-push";
const LINK = "120000";
const SUBMODULE = "160000";
const NONE = /^0+$/;

function git(args, input = "") {
  return execFileSync("git", args, { input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1024 * 1024 * 1024 });
}

const fields = (buffer, separator) => buffer.toString("utf8").split(separator).filter(Boolean);

// One git process for any number of objects. Yields { id, type, content }; content is null for
// an object this clone lacks.
function* readObjects(ids) {
  if (!ids.length) return;
  const output = git(["cat-file", "--batch"], ids.join("\n") + "\n");
  let offset = 0;
  for (const id of ids) {
    const end = output.indexOf(10, offset);
    const [, type, size] = output.toString("utf8", offset, end).split(" ");
    offset = end + 1;
    if (size === undefined) { yield { id, type: null, content: null }; continue; }
    yield { id, type, content: output.toString("utf8", offset, offset + Number(size)) };
    offset += Number(size) + 1;
  }
}

const fileFindings = (file, mode, content) => [
  ...localPathFindings(file).map(({ rule }) => ({ rule: `${rule} (file name)`, line: 1, name: true })),
  ...(mode === LINK && linkLeavesRepository(file, content) ? [{ rule: "symlink-outside-repository", line: 1 }]
    : localPathFindings(content)),
];

const located = (file, { line, rule }) => `${redactLocalPaths(JSON.stringify(file))}:${line}: ${rule}`;

// entries: [{ file, mode, id, ...extra }]. Yields each entry with its findings.
function* inspectFiles(entries) {
  const files = entries.filter(({ mode }) => mode !== SUBMODULE);
  const contents = new Map();
  for (const { id, content } of readObjects([...new Set(files.map(({ id }) => id))])) {
    if (content === null) throw new Error("missing object");
    contents.set(id, content);
  }
  for (const entry of files) {
    const content = contents.get(entry.id);
    yield { ...entry, content, findings: fileFindings(entry.file, entry.mode, content) };
  }
}

// Read the index, never the working copy: partial staging must be safe.
function indexEntries(mode) {
  if (mode === "--tracked") {
    return fields(git(["ls-files", "-s", "-z"]), "\0").map(record => {
      const [info, file] = [record.slice(0, record.indexOf("\t")), record.slice(record.indexOf("\t") + 1)];
      const [fileMode, id] = info.split(" ");
      return { file, mode: fileMode, id };
    });
  }
  // Every status but a deletion: a file that turns into a link is a type change.
  return rawEntries(git(["diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", "--diff-filter=d"]));
}

// Raw diff records, each after the commit line (if any) it belongs to. A merge has one mode
// and one object per parent before its own, and lists only files that differ from every parent.
function rawEntries(buffer) {
  const entries = [];
  const tokens = fields(buffer, "\0");
  let commit;
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i].startsWith(":")) { commit = tokens[i]; continue; }
    const parents = /^:+/.exec(tokens[i])[0].length;
    const info = tokens[i].slice(parents).split(" ");
    const [mode, id] = [info[parents], info[2 * parents + 1]];
    const file = tokens[++i];
    if (!NONE.test(mode)) entries.push({ commit, file, mode, id, before: info.slice(parents + 1, 2 * parents + 1) });
  }
  return entries;
}

function scanIndex(mode) {
  const findings = [];
  for (const { file, findings: found } of inspectFiles(indexEntries(mode))) {
    findings.push(...found.map(finding => located(file, finding)));
  }
  return findings;
}

const messageFindings = message => localPathFindings(message).map(({ rule, line }) => `message:${line}: ${rule}`);

function scanMessageFile(file) {
  // Git drops everything below the scissors line of "git commit --verbose".
  return messageFindings(fs.readFileSync(file, "utf8").split(/^. -+ >8 -+$/m)[0]);
}

const messageOf = object => object.content.slice(object.content.indexOf("\n\n") + 2);

// Every commit the push publishes, one by one: a path that a later commit removes is still
// published with the earlier one.
function scanPush(input) {
  const updates = input.split("\n").filter(Boolean).map(line => line.split(" "));
  const pushed = [...new Set(updates.map(([, local]) => local).filter(id => !NONE.test(id)))];
  if (!pushed.length) return [];

  const findings = [];
  const tips = [];
  for (let queue = pushed; queue.length;) {
    const next = [];
    for (const object of readObjects(queue)) {
      if (object.type === "commit") tips.push(object.id);
      else if (object.type === "tag") {
        findings.push(...messageFindings(messageOf(object)).map(found => `tag ${object.id.slice(0, 12)} ${found}`));
        next.push(/^object (\S+)/.exec(object.content)[1]);
      } else throw new Error("only commits and tags can be checked");
    }
    queue = next;
  }

  // The remote's own tips too: a push to a URL has no remote-tracking branches.
  const remote = [...new Set(updates.map(([, , , id]) => id).filter(id => id && !NONE.test(id)))];
  const known = [...readObjects(remote)].filter(({ type }) => type).map(({ id }) => id);
  const commits = fields(git(["rev-list", "--reverse", "--topo-order", ...tips, "--not", "--remotes", ...known]), "\n");
  if (!commits.length) return findings;

  const byCommit = new Map(commits.map(id => [id, []]));
  for (const object of readObjects(commits)) byCommit.get(object.id).push(...messageFindings(messageOf(object)));
  const diffTree = ["diff-tree", "--stdin", "-r", "-c", "--root", "--no-renames", "--raw", "--no-abbrev", "-z"];
  const entries = rawEntries(git(diffTree, commits.join("\n") + "\n"));
  for (const { commit, file, content, mode, before, findings: found } of inspectFiles(entries)) {
    if (!found.length) continue;
    // Only what the commit adds: a line that one of its parents has was judged with that parent.
    const parents = [...readObjects(before.filter(id => !NONE.test(id)))];
    const old = new Set(parents.flatMap(object => (object.content ?? "").split("\n")));
    const lines = content.split("\n");
    const added = found.filter(({ line, name }) => name ? !parents.length : mode === LINK || !old.has(lines[line - 1]));
    byCommit.get(commit).push(...added.map(finding => located(file, finding)));
  }
  for (const [commit, list] of byCommit) findings.push(...list.map(found => `commit ${commit.slice(0, 12)} ${found}`));
  return findings;
}

const FIX = {
  "--staged": "Replace each path with a relative path or a placeholder such as <checkout>, unstage a link that should not be tracked (git rm --cached <link>), then stage the fix.",
  "--tracked": "Replace each path with a relative path or a placeholder such as <checkout>, and untrack a link that should not be tracked (git rm --cached <link>).",
  "--message": "Reword the message with a relative path or a placeholder such as <checkout>, then commit again.",
  "--pre-push": "Rewrite each named commit before pushing, because a later commit that removes the path still publishes it: amend the last commit, or git reset --soft to before the first one named and commit again.",
};

export function scanLocalPaths([mode, file]) {
  if (!FIX[mode] || (mode === "--message" && !file)) {
    console.error(USAGE);
    return 2;
  }
  try {
    const findings = mode === "--message" ? scanMessageFile(file)
      : mode === "--pre-push" ? scanPush(fs.readFileSync(0, "utf8")) : scanIndex(mode);
    if (!findings.length) {
      if (mode === "--staged" || mode === "--tracked") console.log(`Local path check passed (${mode.slice(2)} snapshot).`);
      return 0;
    }
    console.error(`Local path check blocked this (paths withheld):\n${findings.join("\n")}\n${FIX[mode]}\n` +
      "This repository is public. Rules and generic accounts: scripts/local-path-patterns.mjs.");
    return 1;
  } catch {
    // Git errors can include source data; fail closed without echoing them.
    console.error("Local path check could not read the Git data. Resolve Git errors (try git fsck, git fetch) and rerun.");
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = scanLocalPaths(process.argv.slice(2));
}
