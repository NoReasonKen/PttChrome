// The Git reading that the content scans share: staged or tracked files, and what a push publishes.
import { execFileSync } from "node:child_process";

export const LINK = "120000";
const SUBMODULE = "160000";
const NONE = /^0+$/;

export function git(args, input = "") {
  return execFileSync("git", args, { input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1024 * 1024 * 1024 });
}

export const fields = (buffer, separator) => buffer.toString("utf8").split(separator).filter(Boolean);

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

// entries: [{ file, mode, id, ...extra }]. Returns those that are files, each with its content.
export function readFiles(entries) {
  const files = entries.filter(({ mode }) => mode !== SUBMODULE);
  const contents = new Map();
  for (const { id, content } of readObjects([...new Set(files.map(({ id }) => id))])) {
    if (content === null) throw new Error("missing object");
    contents.set(id, content);
  }
  return files.map(entry => ({ ...entry, content: contents.get(entry.id) }));
}

// Raw diff records, each after the commit line (if any) it belongs to. A merge has one mode
// and one object per parent before its own, and lists only files that differ from every parent.
export function rawEntries(buffer) {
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

const messageOf = object => object.content.slice(object.content.indexOf("\n\n") + 2);

// Only what the commit adds: a finding whose lines one of its parents has was judged with that
// parent. A finding is { line, end? }, end for a match that spans lines.
function addedFindings({ mode, content, before }, findings) {
  if (mode === LINK || !findings.length) return findings;
  const parents = [...readObjects(before.filter(id => !NONE.test(id)))];
  const old = new Set(parents.flatMap(object => (object.content ?? "").split("\n")));
  const lines = content.split("\n");
  return findings.filter(({ line, end = line }) => lines.slice(line - 1, end).some(text => !old.has(text)));
}

// input: the ref lines Git gives pre-push on stdin. Returns every annotated tag and commit the
// push publishes, one by one, since what a later commit removes is still published with the
// earlier one: [{ name, message, files }]. A file is one that the commit adds or changes
// (for a merge, against every parent): { file, mode, content, isNew, added(findings) }.
export function readPush(input) {
  const updates = input.split("\n").filter(Boolean).map(line => line.split(" "));
  const pushed = [...new Set(updates.map(([, local]) => local).filter(id => !NONE.test(id)))];
  if (!pushed.length) return [];

  const publications = [];
  const tips = [];
  for (let queue = pushed; queue.length;) {
    const next = [];
    for (const object of readObjects(queue)) {
      if (object.type === "commit") tips.push(object.id);
      else if (object.type === "tag") {
        publications.push({ name: `tag ${object.id.slice(0, 12)}`, message: messageOf(object), files: [] });
        next.push(/^object (\S+)/.exec(object.content)[1]);
      } else throw new Error("only commits and tags can be checked");
    }
    queue = next;
  }

  // The remote's own tips too: a push to a URL has no remote-tracking branches.
  const remote = [...new Set(updates.map(([, , , id]) => id).filter(id => id && !NONE.test(id)))];
  const known = [...readObjects(remote)].filter(({ type }) => type).map(({ id }) => id);
  const commits = fields(git(["rev-list", "--reverse", "--topo-order", ...tips, "--not", "--remotes", ...known]), "\n");
  if (!commits.length) return publications;

  const byCommit = new Map();
  for (const object of readObjects(commits)) {
    byCommit.set(object.id, { name: `commit ${object.id.slice(0, 12)}`, message: messageOf(object), files: [] });
  }
  const diffTree = ["diff-tree", "--stdin", "-r", "-c", "--root", "--no-renames", "--raw", "--no-abbrev", "-z"];
  for (const entry of readFiles(rawEntries(git(diffTree, commits.join("\n") + "\n")))) {
    const { commit, file, mode, content, before } = entry;
    byCommit.get(commit).files.push({
      file, mode, content,
      isNew: before.every(id => NONE.test(id)),
      added: findings => addedFindings(entry, findings),
    });
  }
  return [...publications, ...byCommit.values()];
}
