// The pre-push hook (.husky/pre-push): runs every content check on what a push publishes, in
// one process, because Git gives the ref list on stdin once. docs/run-local.md has the rules.
import fs from "node:fs";
import { redactCredentials } from "./credential-patterns.mjs";
import { readPush } from "./git-publication.mjs";
import { redactLocalPaths } from "./local-path-patterns.mjs";
import { credentialPushCheck } from "./scan-credentials.mjs";
import { localPathPushCheck } from "./scan-local-paths.mjs";

// A check: message(text) and file(published file) give [{ rule, line }]; report(lines) words them.
const CHECKS = [localPathPushCheck, credentialPushCheck];

// A file name can hold what either check withholds.
const label = file => redactLocalPaths(redactCredentials(JSON.stringify(file)));

function scanPush(input) {
  const publications = readPush(input);
  return CHECKS.flatMap(check => {
    const lines = publications.flatMap(({ name, message, files }) => [
      ...check.message(message).map(({ rule, line }) => `${name} message:${line}: ${rule}`),
      ...files.flatMap(file => check.file(file).map(({ rule, line }) => `${name} ${label(file.file)}:${line}: ${rule}`)),
    ]);
    return lines.length ? [check.report(lines)] : [];
  });
}

try {
  const reports = scanPush(fs.readFileSync(0, "utf8"));
  if (reports.length) {
    console.error(reports.join("\n\n"));
    process.exitCode = 1;
  }
} catch {
  // Git errors can include source data; fail closed without echoing them.
  console.error("Push check could not read the Git data. Resolve Git errors (try git fsck, git fetch) and rerun.");
  process.exitCode = 2;
}
