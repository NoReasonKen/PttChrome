// Is the daily PTT source check (.github/workflows/ptt-src-screens.yml) failing, and who has its
// issues? Information for the leftovers report (cleanup-status.mjs) and other local tools.
//
//   node scripts/ptt-source-check-status.mjs    print the lines; nothing when all is well
//
// sourceCheckLines({ runs, issues }) -> string[]  pure. runs: `gh run list --json
//   conclusion,createdAt,url` of the scheduled runs on dev; issues: the open ones of the
//   workflow's labels, `gh issue list --json number,title,assignees`.
// readSourceCheckStatus({ run }) -> string[]      reads both through run(command, args) -> stdout
//   (synchronous), then sourceCheckLines. Throws when a query fails.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHANGED_LABEL, ISSUE_LABEL, LOGIN_LABEL } from "./ptt-src-screens-report.mjs";

const REPO = "NoReasonKen/PttChrome";
const RUN_LIMIT = 30;
// Conclusions that say nothing about the check. An unfinished run has an empty one.
const IGNORED = new Set(["", "cancelled", "skipped"]);

const taiwanDate = (iso) => new Date(Date.parse(iso) + 8 * 3600 * 1000).toISOString().slice(0, 10);

export function sourceCheckLines({ runs, issues }) {
  const finished = runs
    .filter((r) => !IGNORED.has(r.conclusion || ""))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const passed = finished.findIndex((r) => r.conclusion === "success");
  const failed = passed < 0 ? finished : finished.slice(0, passed);
  const lines = [];
  if (failed.length) {
    const count = `${passed < 0 ? "at least " : ""}${failed.length} run${failed.length > 1 ? "s" : ""}`;
    lines.push(
      `Daily PTT source check is failing: ${count} in a row since ${taiwanDate(failed.at(-1).createdAt)}, latest ${failed[0].url}`,
    );
  }
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    const who = (issue.assignees || []).map((a) => a.login).join(", ");
    lines.push(
      `Open issue #${issue.number} "${issue.title}": ${who ? `assigned to ${who}` : "nobody assigned: the owner assigns a session"}`,
    );
  }
  return lines;
}

export function readSourceCheckStatus({ run }) {
  const json = (...args) => JSON.parse(run("gh", args));
  const runs = json(
    "run", "list", "--repo", REPO, "--workflow", "ptt-src-screens.yml", "--branch", "dev",
    "--event", "schedule", "--limit", String(RUN_LIMIT), "--json", "conclusion,createdAt,url",
  );
  const issues = new Map();
  for (const label of [ISSUE_LABEL, CHANGED_LABEL, LOGIN_LABEL])
    for (const issue of json(
      "issue", "list", "--repo", REPO, "--label", label, "--state", "open", "--json", "number,title,assignees",
    ))
      issues.set(issue.number, issue);
  return sourceCheckLines({ runs, issues: [...issues.values()] });
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  try {
    const run = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    for (const line of readSourceCheckStatus({ run })) console.log(line);
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 2;
  }
}
