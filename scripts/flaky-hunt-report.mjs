// What to do on the tracker issue "Nightly flaky hunt 失敗" after Flaky Hunt
// (.github/workflows/flaky-hunt.yml) failed or ran out of time. Run by the report job:
// `node scripts/flaky-hunt-report.mjs` (env: see main; DRY_RUN=1 prints instead of writing).
//
// Nobody is started automatically by an issue or a comment. The list of unresolved tests at
// the top of the open tracker's body is where a session looks.
//
// A new tracker is opened only when all of these hold, so there is one tracker and not several:
//   1. no tracker with this title is open (otherwise comment there);
//   2. the event is schedule: a manual dispatch verifies a fix or collects evidence;
//   3. the run's commit is still the head of dev. A nightly can start hours late and the fix
//      can merge (and close the tracker) while it runs.
// Otherwise: comment on the open one, else on the last closed one (never reopened), else
// write nothing and leave the result in the run.
//
// The tracker is found by the label `flaky-hunt` (set on creation): `gh issue list --search`
// reads the search index, which may not have a just-created issue yet. The search result is
// still merged in, for trackers older than the label.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ISSUE_TITLE = "Nightly flaky hunt 失敗";
export const ISSUE_LABEL = "flaky-hunt";

// issues：`gh issue list --json number,title,state,closedAt` 的結果（再比全標題）。
// sha／headSha：這輪跑的 commit 與 dev 目前的 HEAD。
// 回傳 { kind: "create" } ／ { kind: "comment", number } ／ { kind: "none" }。
export function decideReport({ event, issues, sha, headSha }) {
  const same = (issues || []).filter((i) => i.title === ISSUE_TITLE);
  const open = same.filter((i) => String(i.state).toLowerCase() === "open").sort((a, b) => a.number - b.number);
  if (open.length) return { kind: "comment", number: open[0].number };
  if (event === "schedule" && !isStale({ sha, headSha })) return { kind: "create" };
  const closed = same
    .filter((i) => String(i.state).toLowerCase() === "closed")
    .sort((a, b) => String(b.closedAt || "").localeCompare(String(a.closedAt || "")) || b.number - a.number);
  if (closed.length) return { kind: "comment", number: closed[0].number };
  return { kind: "none" };
}

export function isStale({ sha, headSha }) {
  return Boolean(sha && headSha && sha !== headSha);
}

export const MAX_FAILURES = 20;

// 各 job 失敗時寫的 ndjson（scripts/flaky-hunt-failures.mjs）→ 陣列。壞行略過：留言少一條勝過 report 掛掉。
export function loadFailures(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ndjson")).sort())
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      try {
        if (line.trim()) out.push(JSON.parse(line));
      } catch {}
    }
  return out;
}

const code = (s) => `\`${String(s).replace(/`/g, "'")}\``;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function testLabel(f) {
  if (f.kind === "playwright") {
    const where = `${f.file}:${f.line}`;
    return [f.project, where, ...String(f.title).split(" › ")].filter(Boolean).join(" › ");
  }
  return [f.file, ...String(f.title || "").split(" > ")].filter(Boolean).join(" › ");
}

// 同一條 test 合併（次數、出現的 shard／round），依次數多到少，最多列 max 條，其餘只講還有幾條。
export function renderFailures(failures, max = MAX_FAILURES) {
  if (!failures || !failures.length) return [];
  const groups = new Map();
  for (const f of failures) {
    const key = `${f.suite}\u0000${testLabel(f)}`;
    const g = groups.get(key) || { suite: f.suite, label: testLabel(f), error: f.error, count: 0, where: [] };
    g.count++;
    if (f.where && !g.where.includes(f.where)) g.where.push(f.where);
    groups.set(key, g);
  }
  const all = [...groups.values()].sort((a, b) => b.count - a.count);
  const lines = ["", `**失敗的測試**（${all.length} 條、共 ${failures.length} 次）：`];
  for (const g of all.slice(0, max)) {
    const times = g.count > 1 ? ` ×${g.count}` : "";
    const where = g.where.length ? `（${g.where.join("、")}）` : "";
    lines.push(`- ${g.suite ? `${g.suite}：` : ""}${code(clip(g.label, 300))}${times}${where}`);
    if (g.error) lines.push(`  - ${code(clip(g.error, 200))}`);
  }
  if (all.length > max) lines.push(`- …另有 ${all.length - max} 條沒列出，見 run 的 log。`);
  return lines;
}

export const TIMEOUT_ANNOTATION = /has exceeded the maximum execution time/i;

// API job name → what the comment calls it. Matrix jobs are "<job> (<matrix values>)".
export function jobLabel(name) {
  const [, job, matrix] = /^(.*?)(?: \((.*)\))?$/.exec(name);
  const suite = job.replace(/-repeat$/, "");
  if (!matrix) return suite;
  const v = matrix.split(", ");
  if (suite === "e2e-adverse" && v.length === 4) return `${suite} ${v[0]} shard ${v[2]}/${v[3]}`;
  if (v.length === 2 && v.every((x) => /^\d+$/.test(x))) return `${suite} shard ${v[0]}/${v[1]}`;
  return `${suite} ${v.join(" ")}`;
}

// jobs: the run's jobs from the API. A job cut off by its time limit and a job a person
// cancelled both conclude "cancelled"; only the annotation tells them apart.
export function findCutOffJobs(jobs, annotationsOf) {
  return (jobs || [])
    .filter((j) => j.conclusion === "cancelled" || j.conclusion === "failure")
    .filter((j) => annotationsOf(j).some((a) => TIMEOUT_ANNOTATION.test(a.message || "")))
    .map((j) => jobLabel(j.name));
}

export function renderCutOff(cutOff) {
  if (!cutOff || !cutOff.length) return [];
  return [
    "",
    "**Ran out of time** (cut off by the job's time limit; this is not a test failure):",
    ...cutOff.map((label) => `- ${label}`),
    "",
    "Tests that had already failed there are listed with the failures. Tests that had not run yet were not checked.",
  ];
}

export function renderBody({ event, date, runUrl, sha, headSha, ref, results, repeat, failures, cutOff, failed = true }) {
  const onlyTimeout = Boolean(cutOff?.length) && !failed && !failures?.length;
  const manual = `${date} 手動觸發（${event}）的 Flaky Hunt`;
  const lines = [
    onlyTimeout
      ? `${date} Flaky Hunt (${event}) did not finish: a job hit its time limit. No test is known to have failed.`
      : event === "schedule"
        ? `${date} 的 nightly 重複測試抓到偶發紅。`
        : `${manual}仍然紅（多半是修正後的驗證 run）。依規則不開新 issue：同一個追蹤串就夠了。`,
  ];
  if (isStale({ sha, headSha })) {
    lines.push(
      "",
      `**此 run 的 commit 已非 dev HEAD**（HEAD 現為 ${headSha}）：可能是修正 merge 前的過時紅，依規則不開新 issue；之後若再紅，回頭參考這則。`,
    );
  }
  lines.push(
    "",
    `- run: ${runUrl}`,
    `- ref: ${ref}`,
    `- commit: ${sha}`,
    `- 結果: ${results}`,
    `- 每個套件重複 ${repeat} 輪；測試框架不 retry，任一輪紅即為 flaky。`,
  );
  lines.push(...renderCutOff(cutOff), ...renderFailures(failures));
  return lines.join("\n");
}

// ---- The list of unresolved tests in the tracker's body ----

export const LIST_START = "<!-- flaky-unresolved:start -->";
export const LIST_END = "<!-- flaky-unresolved:end -->";
// GitHub rejects a longer issue body.
export const MAX_BODY = 65536;

const PREAMBLE = [
  "## Unresolved flaky tests",
  "",
  "Kept by the Flaky Hunt report (`scripts/flaky-hunt-report.mjs`). Nobody is started automatically: a session picks a test from this list. When a test is fixed, tick its box and add the fix PR at the end of its line (`fix #123`). A ticked test that fails again on a commit with that fix is unticked and marked as seen again.",
  "",
];
const ROW =
  /^- \[([ xX])\] `([^`]*)` · `([^`]*)` · `([^`]*)` · `([^`]*)` · first (\d{4}-\d\d-\d\d) · last (\d{4}-\d\d-\d\d) · nights (\d+) · \[last run\]\(([^)\s]+)\)(.*)$/;
const TASK = /^[-*+] \[[ xX]\]/;
const OMITTED = /^_(\d+) unticked tests? (?:is|are) not listed: the body reached GitHub's size limit\._$/;
const SEEN_AGAIN = / *\(seen again \d{4}-\d\d-\d\d\)/g;

// The night a run belongs to: the window that starts at 21:00 UTC is named after the next
// UTC date (flaky-hunt-gate.mjs#windowStart), so the three crons share one night.
export function nightOf(runCreatedAt) {
  return new Date(new Date(runCreatedAt).getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const cell = (s) => clip(String(s).replace(/`/g, "'").replace(/<!--/g, "<! --").replace(/\s+/g, " "), 300);
export const testKey = (t) => [t.suite, t.project, t.file, t.title].join("\u0000");

// Failures → one entry per test. No line number: it moves.
export function testEntries(failures) {
  const out = new Map();
  for (const f of failures || []) {
    const title = String(f.title || "").split(f.kind === "vitest" ? " > " : " › ").join(" › ");
    const entry = { suite: cell(f.suite || "-"), project: cell(f.project || "-"), file: cell(f.file), title: cell(title || "-") };
    out.set(testKey(entry), entry);
  }
  return [...out.values()];
}

// Lines before the first row are the preamble, lines after a row belong to it (a person's
// notes); both are kept as written. Returns null for a task line that is not a readable row.
export function parseList(inner) {
  const list = { preamble: [], rows: [], omitted: 0 };
  for (const line of inner.split(/\r?\n/)) {
    const omitted = OMITTED.exec(line);
    if (omitted) {
      list.omitted += Number(omitted[1]);
      continue;
    }
    const m = ROW.exec(line);
    if (m) {
      const [, box, suite, project, file, title, first, last, nights, run, note] = m;
      list.rows.push({ done: box !== " ", suite, project, file, title, first, last, nights: Number(nights), run, note, extra: [] });
    } else if (TASK.test(line)) return null;
    else (list.rows.length ? list.rows[list.rows.length - 1].extra : list.preamble).push(line);
  }
  return list;
}

const renderRow = (r) =>
  [
    `- [${r.done ? "x" : " "}] \`${r.suite}\` · \`${r.project}\` · \`${r.file}\` · \`${r.title}\` · first ${r.first} · last ${r.last} · nights ${r.nights} · [last run](${r.run})${r.note || ""}`,
    ...(r.extra || []),
  ];

export function renderList({ preamble, rows, omitted }, eol = "\n") {
  const note = omitted
    ? [`_${omitted} unticked ${omitted === 1 ? "test is" : "tests are"} not listed: the body reached GitHub's size limit._`, ""]
    : [];
  const lines = [...preamble, ...note, ...rows.flatMap(renderRow)];
  // parseList gets the text between the marker lines, so the edges are exactly one break each.
  return [LIST_START, ...lines, LIST_END].join(eol);
}

// The fix PR a person added on the row's line (`fix #12` or a pull request link).
export function fixPrOf(row) {
  const found = [...String(row.note || "").matchAll(/(?:#|\/pull\/)(\d+)/g)];
  return found.length ? Number(found[found.length - 1][1]) : null;
}

// hasFix(pr): true / false when the run's commit does / does not contain the PR, null when
// it cannot be told. A ticked test stays ticked only on a definite false.
export function recordNight(rows, entries, { night, runUrl, hasFix = () => null }) {
  const out = rows.map((r) => ({ ...r }));
  const byKey = new Map(out.map((r) => [testKey(r), r]));
  for (const entry of entries) {
    const row = byKey.get(testKey(entry));
    if (!row) {
      out.push({ done: false, ...entry, first: night, last: night, nights: 1, run: runUrl, note: "", extra: [] });
      continue;
    }
    if (night > row.last) {
      row.nights++;
      row.last = night;
      row.run = runUrl;
    } else if (night === row.last) row.run = runUrl;
    else if (night < row.first) {
      row.nights++;
      row.first = night;
    }
    if (row.done) {
      const pr = fixPrOf(row);
      if ((pr === null ? null : hasFix(pr)) !== false) {
        row.done = false;
        row.note = `${row.note.replace(SEEN_AGAIN, "")} (seen again ${night})`;
      }
    }
  }
  return out;
}

// Drops the oldest ticked rows until the block fits, then the oldest unticked ones, which
// the block then counts. Returns null when even an empty list does not fit.
export function fitList(list, budget, eol = "\n") {
  const rows = [...list.rows];
  let { omitted } = list;
  let text = renderList({ ...list, rows, omitted }, eol);
  while (text.length > budget) {
    const pool = rows.some((r) => r.done) ? rows.filter((r) => r.done) : rows;
    if (!pool.length) return null;
    const oldest = pool.reduce((a, b) => (b.last < a.last ? b : a));
    rows.splice(rows.indexOf(oldest), 1);
    if (!oldest.done) omitted++;
    text = renderList({ ...list, rows, omitted }, eol);
  }
  return text;
}

// The block's position, or null unless each marker is on exactly one line of its own, in order.
function findList(body) {
  const find = (marker) => [...body.matchAll(new RegExp(`^${marker}(?=\\r?$)`, "gm"))];
  const starts = find(LIST_START);
  const ends = find(LIST_END);
  if (starts.length !== 1 || ends.length !== 1 || ends[0].index < starts[0].index) return null;
  return { start: starts[0].index, end: ends[0].index + LIST_END.length };
}

// The ticked rows among `entries` that name a fix PR, for the caller to look up.
export function fixPrsToCheck(body, entries) {
  const at = findList(String(body || ""));
  const list = at && parseList(body.slice(at.start + LIST_START.length, at.end - LIST_END.length).replace(/^\r?\n|\r?\n$/g, ""));
  const failed = new Set(entries.map(testKey));
  return [...new Set((list?.rows || []).filter((r) => r.done && failed.has(testKey(r))).map(fixPrOf).filter(Boolean))];
}

// → { body } with only the block changed, or { problem } when the body must be left alone.
export function updateIssueBody(body, entries, options) {
  const at = findList(String(body || ""));
  if (!at) return { problem: "its markers are missing or damaged" };
  const inner = body.slice(at.start + LIST_START.length, at.end - LIST_END.length).replace(/^\r?\n|\r?\n$/g, "");
  const list = parseList(inner);
  if (!list) return { problem: "a task line in it is not a row the report can read" };
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const before = body.slice(0, at.start);
  const after = body.slice(at.end);
  const rows = recordNight(list.rows, entries, options);
  const block = fitList({ ...list, rows }, MAX_BODY - before.length - after.length, eol);
  if (block === null) return { problem: "the body is at GitHub's size limit" };
  return { body: before + block + after };
}

// The first block of a new tracker, placed before `rest`.
export function newIssueBody(rest, entries, options) {
  const list = { preamble: PREAMBLE, rows: recordNight([], entries, options), omitted: 0 };
  const block = fitList(list, MAX_BODY - rest.length - 2);
  return block === null ? rest : `${block}\n\n${rest}`;
}

// 合併 label 與搜尋兩路結果、依 number 去重。
export function mergeIssues(...lists) {
  const byNumber = new Map();
  for (const list of lists) for (const i of list || []) byNumber.set(i.number, i);
  return [...byNumber.values()];
}

export function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8" });
}

export function listFlakyIssues({ state, fields }) {
  const base = ["issue", "list", "--state", state, "--limit", "100", "--json", fields];
  return mergeIssues(
    JSON.parse(gh([...base, "--label", ISSUE_LABEL])),
    JSON.parse(gh([...base, "--search", `in:title "${ISSUE_TITLE}"`])),
  ).filter((i) => i.title === ISSUE_TITLE);
}

const api = (path) => JSON.parse(gh(["api", path]));

// true / false: the merged PR is / is not in `sha`; null: cannot tell.
function commitHasFix(repo, pr, sha) {
  try {
    const pull = api(`repos/${repo}/pulls/${pr}`);
    if (!pull.merged) return null;
    const { status } = api(`repos/${repo}/compare/${pull.merge_commit_sha}...${sha}`);
    return status === "ahead" || status === "identical";
  } catch (e) {
    console.log(`Cannot tell whether ${sha} has #${pr}: ${e.message}`);
    return null;
  }
}

function runJobs(env) {
  const path = `repos/${env.GH_REPO}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
  return api(path).jobs;
}

function main(env) {
  const event = env.GITHUB_EVENT_NAME;
  const sha = env.GITHUB_SHA;
  const jobs = runJobs(env);
  const failed = jobs.some((j) => j.conclusion === "failure");
  const cutOff = findCutOffJobs(jobs, (job) => api(`repos/${env.GH_REPO}/check-runs/${job.id}/annotations`));
  console.log(`Jobs: ${jobs.map((j) => `${j.name}=${j.conclusion}`).join(", ")}`);
  console.log(`Cut off by the time limit: ${cutOff.join(", ") || "none"}`);
  if (!failed && !cutOff.length) {
    console.log("No job failed or ran out of time: nothing to report.");
    return;
  }

  const write = (args, input) => {
    if (env.DRY_RUN) console.log(`[dry run] gh ${args.join(" ")}${input === undefined ? "" : `\n${input}`}`);
    else execFileSync("gh", args, { encoding: "utf8", input });
  };
  const headSha = gh(["api", `repos/${env.GH_REPO}/commits/dev`, "--jq", ".sha"]).trim();
  const issues = listFlakyIssues({ state: "all", fields: "number,title,state,closedAt" });
  const action = decideReport({ event, issues, sha, headSha });
  const failures = loadFailures(env.FAILURES_DIR);
  const entries = testEntries(failures);
  const night = nightOf(api(`repos/${env.GH_REPO}/actions/runs/${env.GITHUB_RUN_ID}`).created_at);
  const listOptions = { night, runUrl: env.RUN_URL };
  let body = renderBody({
    event,
    date: new Date().toISOString().slice(0, 10),
    runUrl: env.RUN_URL,
    sha,
    headSha,
    ref: env.GITHUB_REF,
    results: env.RESULTS,
    repeat: env.REPEAT,
    failures,
    cutOff,
    failed,
  });

  if (action.kind === "create") {
    write(["label", "create", ISSUE_LABEL, "--force", "--color", "d93f0b", "--description", "Nightly flaky hunt 自動開的 issue"]);
    write(["issue", "create", "--title", ISSUE_TITLE, "--label", ISSUE_LABEL, "--body", newIssueBody(body, entries, listOptions)]);
    console.log("Opened a new issue");
    return;
  }
  if (action.kind === "none") {
    console.log(`${event} run (or a commit behind dev) and no tracker: not opening one, read the run itself.`);
    return;
  }
  const number = String(action.number);
  const isOpen = issues.some((i) => i.number === action.number && String(i.state).toLowerCase() === "open");
  if (isOpen && entries.length) {
    let problem;
    try {
      // Read as late as possible: a person may be editing the body.
      const readBody = () => JSON.parse(gh(["issue", "view", number, "--json", "body"])).body;
      const hasFix = new Map(fixPrsToCheck(readBody(), entries).map((pr) => [pr, commitHasFix(env.GH_REPO, pr, sha)]));
      const update = updateIssueBody(readBody(), entries, { ...listOptions, hasFix: (pr) => hasFix.get(pr) ?? null });
      problem = update.problem;
      if (!problem) write(["issue", "edit", number, "--body-file", "-"], update.body);
    } catch (e) {
      console.log(e.message);
      problem = "editing it failed (see the run log)";
    }
    if (problem) body += `\n\nThe unresolved list in the issue body was not updated: ${problem}.`;
  }
  write(["issue", "comment", number, "--body", body]);
  console.log(`Commented on #${number}`);
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main(process.env);
