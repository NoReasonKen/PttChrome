// Whether the content of a dev push already passed PR Test, so that deploy.yml can deploy it
// without running the same tests again. The `tested` job runs `node scripts/tested-tree.mjs`,
// which writes passed=true|false to $GITHUB_OUTPUT and prints one line with the reason.
//
// Commits differ after a merge, so the comparison is by git tree: the hash of all files.
// dev takes only up-to-date PRs, so a PR's head already contains dev's tip, PR Test ran on
// the head's tree, and the merge commit has that tree too.
//
// It answers yes only on complete evidence. Anything missing, contradictory or failing is a
// no, and a no costs only a test run. Guard: tests/unit/tested_tree.test.js.
import { execFileSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const no = (reason) => ({ passed: false, reason });

// `api` answers a GitHub REST path with the parsed body, and may throw.
export function testedTree({ event, repo, sha, api }) {
  if (event !== "push") return no(`a ${event} run always tests`);
  try {
    const merged = api(`repos/${repo}/commits/${sha}/pulls?per_page=100`).filter(
      (pr) =>
        pr.merged_at && pr.merge_commit_sha === sha && pr.base.ref === "dev" && pr.base.repo.full_name === repo,
    );
    if (!merged.length) return no(`${sha} is not the merge commit of a PR into dev`);
    const treeOf = (commit) => api(`repos/${repo}/commits/${commit}`).commit.tree.sha;
    const tree = treeOf(sha);
    // GitHub links one PR to a merge commit. Should it ever name more, each must agree.
    const answers = merged.map((pr) => prPassed({ pr, tree, repo, treeOf, api }));
    return answers.find((answer) => !answer.passed) ?? answers[0];
  } catch (error) {
    return no(`could not check: ${String(error.message).split("\n")[0]}`);
  }
}

function prPassed({ pr, tree, repo, treeOf, api }) {
  const head = pr.head.sha;
  const headTree = treeOf(head);
  if (!tree || headTree !== tree) return no(`the head of PR #${pr.number} has tree ${headTree}, not ${tree}`);
  // A rerun keeps its run, whose status and conclusion are those of the latest attempt.
  const [latest] = api(`repos/${repo}/actions/workflows/pr.yml/runs?event=pull_request&head_sha=${head}&per_page=100`)
    .workflow_runs.filter(
      (run) => run.path === ".github/workflows/pr.yml" && run.event === "pull_request" && run.head_sha === head,
    )
    .sort((a, b) => b.run_number - a.run_number);
  if (!latest) return no(`PR #${pr.number} has no PR Test run for ${head}`);
  const run = `PR Test of PR #${pr.number} (${latest.html_url})`;
  if (latest.status !== "completed" || latest.conclusion !== "success") {
    return no(`${run} is ${latest.conclusion ?? latest.status}`);
  }
  return { passed: true, reason: `${run} passed on tree ${tree}` };
}

function main(env) {
  const { passed, reason } = testedTree({
    event: env.GITHUB_EVENT_NAME,
    repo: env.GITHUB_REPOSITORY,
    sha: env.GITHUB_SHA,
    api: (url) => JSON.parse(execFileSync("gh", ["api", url], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })),
  });
  console.log(`passed=${passed}: ${reason}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `passed=${passed}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.env);
