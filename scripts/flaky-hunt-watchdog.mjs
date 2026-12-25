// Flaky Hunt（.github/workflows/flaky-hunt.yml）的 watchdog job：「Nightly flaky hunt 失敗」issue
// 開太久就 @ repo owner 一次。由 watchdog job 執行：`node scripts/flaky-hunt-watchdog.mjs`。
//
// Why: nobody is started automatically for a tracker, so it can sit open while the nightly
// only comments on it. `actions/stale` measures inactivity, which those comments keep
// resetting; this looks at createdAt. It runs on every run, green or red: with a low flake
// rate the nightly can be green for days and the report job never runs. The label
// `flaky-stalled` limits the reminder to once.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gh, listFlakyIssues } from "./flaky-hunt-report.mjs";

export const STALLED_LABEL = "flaky-stalled";
export const STALL_DAYS = 3;

// issues：`gh issue list --json number,title,state,createdAt,labels`。回傳要提醒的 issue number。
export function decideWatchdog({ issues, now, days = STALL_DAYS }) {
  const cutoff = new Date(now).getTime() - days * 24 * 60 * 60 * 1000;
  return (issues || [])
    .filter((i) => String(i.state).toLowerCase() === "open")
    .filter((i) => new Date(i.createdAt).getTime() <= cutoff)
    .filter((i) => !(i.labels || []).some((l) => l.name === STALLED_LABEL))
    .map((i) => i.number)
    .sort((a, b) => a - b);
}

export function renderStalledComment({ owner, days = STALL_DAYS, runUrl }) {
  return [
    `@${owner} this tracker has been open for more than ${days} days.`,
    "Nobody is started automatically for it: ask a session to work through the unresolved list at the top of this issue (or the comments, when there is no list).",
    "",
    `- Seen by run: ${runUrl}`,
    `- Label \`${STALLED_LABEL}\` added: this reminder is not repeated.`,
  ].join("\n");
}

function main(env) {
  const issues = listFlakyIssues({ state: "open", fields: "number,title,state,createdAt,labels" });
  const stalled = decideWatchdog({ issues, now: new Date() });
  if (!stalled.length) {
    console.log("沒有卡住的 issue。");
    return;
  }
  gh(["label", "create", STALLED_LABEL, "--force", "--color", "b60205", "--description", "Flaky hunt issue 開太久，需要人接手"]);
  for (const number of stalled) {
    gh(["issue", "edit", String(number), "--add-label", STALLED_LABEL]);
    gh(["issue", "comment", String(number), "--body", renderStalledComment({ owner: env.REPO_OWNER, runUrl: env.RUN_URL })]);
    console.log(`#${number} 已標 ${STALLED_LABEL} 並通知 @${env.REPO_OWNER}`);
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main(process.env);
