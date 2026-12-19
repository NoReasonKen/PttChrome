#!/usr/bin/env node
// Bring every open, auto-merge-armed PR that targets dev up to date with dev.
//
// dev's branch protection requires up-to-date branches, so a PR with auto-merge on stalls
// whenever dev advances. This runs on each push to dev (.github/workflows/update-pr-branches.yml)
// and calls the update-branch API, which merges dev into the PR branch on the server and
// never resolves conflicts. On a conflict nothing is pushed: the PR gets one marker comment.
//
// Usage: node scripts/update-pr-branches.mjs [--dry-run] [--repo owner/name]
// Environment: GH_TOKEN (the workflow passes a GitHub App installation token). Without a token the script prints a
// notice and exits 0. --dry-run makes read-only calls and prints what it would do.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const BASE_BRANCH = 'dev';
export const CONFLICT_MARKER = '<!-- auto-update-pr-branches:conflict -->';

export function conflictComment() {
  return [
    CONFLICT_MARKER,
    `This branch conflicts with \`${BASE_BRANCH}\`, so it could not be updated automatically and auto-merge is waiting.`,
    '',
    `Merge \`${BASE_BRANCH}\` into the branch locally, resolve the conflicts, validate and push. This comment is posted once per PR.`,
  ].join('\n');
}

// Decide whether an open PR should be updated; returns null or a skip reason.
export function skipReason(pr, { repo, base = BASE_BRANCH } = {}) {
  if (pr.base?.ref !== base) return `targets ${pr.base?.ref}, not ${base}`;
  if (pr.draft) return 'draft';
  if (!pr.auto_merge) return 'auto-merge is not enabled';
  // head.repo.fork is true for every PR here (this repo is itself a fork): compare names instead.
  if (!pr.head?.repo || pr.head.repo.full_name !== repo) return 'from a fork';
  return null;
}

// GitHub refuses an App push that touches .github/workflows/ without the Workflows permission.
export function isWorkflowPermissionError(message) {
  return /workflows?`? permission/i.test(message || '');
}

// update-branch answers 422 with a "merge conflict" message when dev cannot merge cleanly.
export function isConflictError(message) {
  return /merge conflict/i.test(message || '');
}

function gh(args, { token, input } = {}) {
  return execFileSync('gh', ['api', ...args], {
    encoding: 'utf8',
    input,
    env: { ...process.env, ...(token ? { GH_TOKEN: token } : {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function ghJson(args, opts) {
  const out = gh(args, opts).trim();
  return out ? JSON.parse(out) : null;
}

function errorText(e) {
  return `${e.stderr || ''}${e.stdout || ''}${e.message || ''}`;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const dryRun = argv.includes('--dry-run');
  const repoIdx = argv.indexOf('--repo');
  const repo = repoIdx >= 0 ? argv[repoIdx + 1] : env.GITHUB_REPOSITORY;
  const token = env.GH_TOKEN;
  if (!token && !dryRun) {
    console.log('::notice title=PR branch update skipped::Actions secrets AUTOMERGE_APP_CLIENT_ID / AUTOMERGE_APP_PRIVATE_KEY are not both set. ' +
      'Without the App token a pushed update would not trigger CI, so no PR branch was updated. See docs/ci-troubleshooting.md.');
    return 0;
  }
  if (!repo) throw new Error('repository unknown: pass --repo owner/name or set GITHUB_REPOSITORY');
  const opts = {};
  const verb = (text) => (dryRun ? `[dry-run] would ${text}` : text);

  const prs = ghJson(['--paginate', '--slurp', `repos/${repo}/pulls?state=open&base=${BASE_BRANCH}&per_page=100`], opts).flat();
  console.log(`${prs.length} open PR(s) targeting ${BASE_BRANCH}`);
  let failures = 0;
  for (const pr of prs) {
    const tag = `#${pr.number}`;
    const skip = skipReason(pr, { repo });
    if (skip) { console.log(`${tag}: skip (${skip})`); continue; }
    try {
      const cmp = ghJson([`repos/${repo}/compare/${BASE_BRANCH}...${pr.head.sha}`], opts);
      if (!cmp.behind_by) { console.log(`${tag}: up to date`); continue; }
      console.log(`${tag}: behind ${BASE_BRANCH} by ${cmp.behind_by}`);
      if (dryRun) { console.log(verb(`PUT pulls/${pr.number}/update-branch expected_head_sha=${pr.head.sha}`)); continue; }
      try {
        gh(['--method', 'PUT', `repos/${repo}/pulls/${pr.number}/update-branch`, '-f', `expected_head_sha=${pr.head.sha}`], opts);
        console.log(`${tag}: update-branch accepted`);
      } catch (e) {
        const text = errorText(e);
        if (isWorkflowPermissionError(text)) {
          failures++;
          console.log(`::warning title=PR ${tag} not updated::dev changed .github/workflows/ and the GitHub App lacks the Workflows: write permission; add it to the App.`);
          continue;
        }
        if (!isConflictError(text)) throw e;
        console.log(`${tag}: conflicts with ${BASE_BRANCH}; nothing pushed`);
        const comments = ghJson(['--paginate', '--slurp', `repos/${repo}/issues/${pr.number}/comments?per_page=100`], opts).flat();
        if (comments.some((c) => c.body?.includes(CONFLICT_MARKER))) { console.log(`${tag}: conflict comment already present`); continue; }
        gh(['--method', 'POST', `repos/${repo}/issues/${pr.number}/comments`, '-f', `body=${conflictComment()}`], opts);
        console.log(`${tag}: posted conflict comment`);
      }
    } catch (e) {
      failures++;
      console.log(`::warning title=PR ${tag} not updated::${errorText(e).trim().split('\n')[0]}`);
    }
  }
  return failures ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(2); });
}
