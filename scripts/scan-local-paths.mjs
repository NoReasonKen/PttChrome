// Keeps local machine paths out of this public repository. Used by the Git hooks in .husky/,
// verify-commit.mjs and CI; docs/run-local.md describes the rules.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LINK, fields, git, rawEntries, readFiles } from "./git-publication.mjs";
import { linkLeavesRepository, localPathFindings, redactLocalPaths } from "./local-path-patterns.mjs";

const USAGE = "Usage: node scripts/scan-local-paths.mjs --staged|--tracked|--message <file>";

const fileFindings = (file, mode, content) => [
  ...localPathFindings(file).map(({ rule }) => ({ rule: `${rule} (file name)`, line: 1, name: true })),
  ...(mode === LINK && linkLeavesRepository(file, content) ? [{ rule: "symlink-outside-repository", line: 1 }]
    : localPathFindings(content)),
];

const located = (file, { line, rule }) => `${redactLocalPaths(JSON.stringify(file))}:${line}: ${rule}`;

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

function scanIndex(mode) {
  const findings = [];
  for (const { file, mode: fileMode, content } of readFiles(indexEntries(mode))) {
    findings.push(...fileFindings(file, fileMode, content).map(finding => located(file, finding)));
  }
  return findings;
}

const messageFindings = message => localPathFindings(message).map(({ rule, line }) => `message:${line}: ${rule}`);

function scanMessageFile(file) {
  // Git drops everything below the scissors line of "git commit --verbose".
  return messageFindings(fs.readFileSync(file, "utf8").split(/^. -+ >8 -+$/m)[0]);
}

const FIX = {
  "--staged": "Replace each path with a relative path or a placeholder such as <checkout>, unstage a link that should not be tracked (git rm --cached <link>), then stage the fix.",
  "--tracked": "Replace each path with a relative path or a placeholder such as <checkout>, and untrack a link that should not be tracked (git rm --cached <link>).",
  "--message": "Reword the message with a relative path or a placeholder such as <checkout>, then commit again.",
};

const blocked = (findings, fix) => `Local path check blocked this (paths withheld):\n${findings.join("\n")}\n${fix}\n` +
  "This repository is public. Rules and generic accounts: scripts/local-path-patterns.mjs.";

// For scan-push.mjs.
export const localPathPushCheck = {
  message: localPathFindings,
  file({ file, mode, content, isNew, added }) {
    const found = fileFindings(file, mode, content);
    return [...found.filter(({ name }) => name && isNew), ...added(found.filter(({ name }) => !name))];
  },
  report: findings => blocked(findings,
    "Rewrite each named commit before pushing, because a later commit that removes the path still publishes it: amend the last commit, or git reset --soft to before the first one named and commit again."),
};

export function scanLocalPaths([mode, file]) {
  if (!FIX[mode] || (mode === "--message" && !file)) {
    console.error(USAGE);
    return 2;
  }
  try {
    const findings = mode === "--message" ? scanMessageFile(file) : scanIndex(mode);
    if (!findings.length) {
      if (mode === "--staged" || mode === "--tracked") console.log(`Local path check passed (${mode.slice(2)} snapshot).`);
      return 0;
    }
    console.error(blocked(findings, FIX[mode]));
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
