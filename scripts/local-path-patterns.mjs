// Local machine paths that must not reach this public repository, because a home folder
// names its owner. Findings hold a rule and a line, never the matched path.
import os from "node:os";

// Accounts that name nobody: documentation placeholders and the users of common images.
// Settle a false positive by adding its exact account here, never by loosening a pattern.
const GENERIC_ACCOUNTS = new Set([
  "node", "runner", "runneradmin", "root", "home", "ubuntu", "vscode", "codespace", "linuxbrew",
  "user", "username", "someone", "you", "yourname", "your-name", "name", "example",
  "public", "default", "shared",
]);

// A path starts a word, or follows an escaped line break or tab in a string literal.
// "pgup/home/end" and "https://example.org/home/page" are not home folders.
const START = String.raw`(?:(?<![\w.~\\/-])|(?<=\\[nrt]))`;
const SEP = String.raw`[\\/]+`;
const ACCOUNT = String.raw`(?<account>[\p{L}\p{N}_][\p{L}\p{N}_.-]*)`;
const HOME_FOLDERS = [
  new RegExp(`${START}${SEP}(?:home|Users)${SEP}${ACCOUNT}`, "gu"),
  // Windows ignores case; the drive is C:, /mnt/c (WSL) or /c (Git Bash).
  new RegExp(String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrt]))[a-z]:${SEP}Users${SEP}${ACCOUNT}`, "giu"),
  new RegExp(`${START}${SEP}(?:mnt${SEP})?[a-z]${SEP}Users${SEP}${ACCOUNT}`, "giu"),
  new RegExp(String.raw`\bwsl(?:\$|\.localhost)${SEP}[^\\/\s]+${SEP}home${SEP}${ACCOUNT}`, "giu"),
];

const isGeneric = account => GENERIC_ACCOUNTS.has(account.toLowerCase().replace(/[.-]+$/, ""));

// This machine's home folder wherever it is, also as tools write it into one folder or URL
// name: "-srv-people-ada-", "%2Fsrv%2Fpeople%2Fada".
function machineHomePattern(home) {
  const parts = String(home || "").split(/[\\/]+/).filter(Boolean);
  if (!parts.length || isGeneric(parts.at(-1))) return null;
  const names = parts.map(part => part.replace(/[^\p{L}\p{N}]/gu, char => `(?:\\u{${char.codePointAt(0).toString(16)}}|-)`));
  const separator = String.raw`(?:[\\/]+|-|%2F|%5C)`;
  const start = parts.length > 1 ? String.raw`(?:(?<![\p{L}\p{N}])|(?<=\\[nrt]|%2F|%5C))` : separator;
  return new RegExp(`${start}${names.join(separator)}(?![\\p{L}\\p{N}_])`, "giu");
}

function* matches(text, home) {
  for (const pattern of HOME_FOLDERS) {
    for (const match of text.matchAll(pattern)) if (!isGeneric(match.groups.account)) yield ["home-folder", match];
  }
  const machine = machineHomePattern(home);
  if (machine) for (const match of text.matchAll(machine)) yield ["this-machine-home", match];
}

// At most one finding per line, in line order.
export function localPathFindings(text, home = os.homedir()) {
  const lines = new Map();
  for (const [rule, { index }] of matches(text, home)) {
    const line = text.slice(0, index).split("\n").length;
    if (!lines.has(line)) lines.set(line, rule);
  }
  return [...lines].sort(([a], [b]) => a - b).map(([line, rule]) => ({ rule, line }));
}

export function redactLocalPaths(text, home = os.homedir()) {
  let result = String(text);
  for (const [, match] of matches(result, home)) result = result.replaceAll(match[0], "[local path]");
  return result;
}

// A tracked link may point only inside the repository: an absolute target names a folder of
// this machine, and one that climbs out of the repository depends on it.
export function linkLeavesRepository(file, target) {
  if (/^(?:[\\/]|[a-z]:)/i.test(target)) return true;
  let depth = file.split("/").length - 1;
  for (const part of target.split(/[\\/]+/)) {
    if (part === "..") depth -= 1;
    else if (part && part !== ".") depth += 1;
    if (depth < 0) return true;
  }
  return false;
}
