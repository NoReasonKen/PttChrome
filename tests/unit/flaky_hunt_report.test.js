// Flaky Hunt 紅了之後對 issue 的決策（scripts/flaky-hunt-report.mjs）。
//
//
// One tracker, not several: only a schedule run on the head of dev, with none open, opens one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  decideReport,
  renderBody,
  renderFailures,
  loadFailures,
  mergeIssues,
  findCutOffJobs,
  jobLabel,
  nightOf,
  testEntries,
  recordNight,
  fitList,
  parseList,
  renderList,
  fixPrsToCheck,
  updateIssueBody,
  newIssueBody,
  LIST_START,
  LIST_END,
  MAX_BODY,
  ISSUE_TITLE,
} from "../../scripts/flaky-hunt-report.mjs";

const open = (number) => ({ number, title: ISSUE_TITLE, state: "OPEN", closedAt: null });
const closed = (number, closedAt) => ({ number, title: ISSUE_TITLE, state: "CLOSED", closedAt });

describe("decideReport", () => {
  test("schedule、沒有 open issue ⇒ 新開", () => {
    expect(decideReport({ event: "schedule", issues: [] })).toEqual({ kind: "create" });
    expect(decideReport({ event: "schedule", issues: [closed(7, "2026-10-12T00:00:00Z")] })).toEqual({
      kind: "create",
    });
  });

  test("已有 open issue ⇒ 只留言（schedule／dispatch 皆同）", () => {
    for (const event of ["schedule", "workflow_dispatch"]) {
      expect(decideReport({ event, issues: [open(9), closed(7, "2026-10-12T00:00:00Z")] })).toEqual({
        kind: "comment",
        number: 9,
      });
    }
  });

  test("連鎖情境：issue 已被 Fixes #N 關掉，驗證 dispatch 仍紅 ⇒ 留言在最近關的那個，不新開", () => {
    const issues = [closed(3, "2026-10-01T00:00:00Z"), closed(9, "2026-10-13T04:00:00Z")];
    expect(decideReport({ event: "workflow_dispatch", issues })).toEqual({ kind: "comment", number: 9 });
  });

  test("dispatch 且從沒有過 issue ⇒ 什麼都不寫", () => {
    expect(decideReport({ event: "workflow_dispatch", issues: [] })).toEqual({ kind: "none" });
  });

  test("過時紅：跑的 commit 已非 dev HEAD ⇒ 不新開，留言在最近關的那個", () => {
    // 情境：nightly 晚 3～5h 才開跑，跑的期間 session 已 merge 修正並關掉 issue。
    const issues = [closed(9, "2026-10-13T04:00:00Z")];
    expect(decideReport({ event: "schedule", issues, sha: "old", headSha: "new" })).toEqual({
      kind: "comment",
      number: 9,
    });
    expect(decideReport({ event: "schedule", issues: [], sha: "old", headSha: "new" })).toEqual({ kind: "none" });
  });

  test("過時紅但還有 open issue ⇒ 留言在 open 的", () => {
    const issues = [open(11), closed(9, "2026-10-13T04:00:00Z")];
    expect(decideReport({ event: "schedule", issues, sha: "old", headSha: "new" })).toEqual({
      kind: "comment",
      number: 11,
    });
  });

  test("跑的就是 dev HEAD ⇒ schedule 照常新開", () => {
    expect(decideReport({ event: "schedule", issues: [], sha: "abc", headSha: "abc" })).toEqual({ kind: "create" });
  });

  test("搜尋是模糊比對：標題不完全相同的不算", () => {
    const other = { number: 5, title: `${ISSUE_TITLE}（舊）`, state: "OPEN", closedAt: null };
    expect(decideReport({ event: "workflow_dispatch", issues: [other] })).toEqual({ kind: "none" });
    expect(decideReport({ event: "schedule", issues: [other] })).toEqual({ kind: "create" });
  });
});

test("dispatch 的留言講明沒開新 issue 的理由", () => {
  const body = renderBody({ event: "workflow_dispatch", date: "2026-10-13", runUrl: "u", sha: "s", results: "r", repeat: "10" });
  expect(body).toContain("不開新 issue");
  expect(body).toContain("- run: u");
});

test("body 帶 ref 一行（看得出是不是 dev 不用點進 run）", () => {
  const body = renderBody({ event: "schedule", date: "d", runUrl: "u", sha: "s", headSha: "s", ref: "refs/heads/dev", results: "r", repeat: "10" });
  expect(body).toContain("- ref: refs/heads/dev");
  expect(body).not.toContain("已非 dev HEAD");
});

test("過時紅的留言標註 commit 已非 dev HEAD", () => {
  const body = renderBody({ event: "schedule", date: "d", runUrl: "u", sha: "old", headSha: "new", ref: "refs/heads/dev", results: "r", repeat: "10" });
  expect(body).toContain("此 run 的 commit 已非 dev HEAD");
  expect(body).toContain("new");
});

test("mergeIssues：label 與搜尋兩路結果依 number 去重", () => {
  const merged = mergeIssues([open(3), open(4)], [open(4), closed(2, "x")]);
  expect(merged.map((i) => i.number).sort()).toEqual([2, 3, 4]);
});

test("workflow 的 report job 交給 scripts/flaky-hunt-report.mjs，不再自己 gh issue create", () => {
  const yaml = fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", "flaky-hunt.yml"), "utf8");
  const report = yaml.slice(yaml.indexOf("\n  report:"));
  expect(report).toContain("node scripts/flaky-hunt-report.mjs");
  expect(report).toContain("sparse-checkout: scripts/flaky-hunt-report.mjs");
  expect(yaml).not.toContain("gh issue create");
});

test("report 新開 issue 掛 label、查詢走 label（搜尋索引查不到剛建立的 issue）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "scripts", "flaky-hunt-report.mjs"), "utf8");
  expect(src).toMatch(/"issue", "create",[^\n]*"--label", ISSUE_LABEL/);
  expect(src).toContain('"--label", ISSUE_LABEL])');
});

describe("留言帶失敗的 test（不必下載 job log）", () => {
  const pw = (n, shard = "7/8") => ({
    kind: "playwright",
    suite: "e2e-offline",
    project: "offline-mobile",
    file: `tests/e2e/offline/x${n}.offline.spec.js`,
    line: 90,
    title: "the entrance › sends `Ctrl+Z`",
    error: "Test timeout of 60000ms exceeded.",
    where: `shard ${shard}`,
  });
  const vt = (round) => ({
    kind: "vitest",
    suite: "unit",
    project: "unit-browser (chromium)",
    file: "tests/unit/lazy_inline_preview.test.js",
    title: "延遲載入佔位盒 > 替身盒",
    error: "AssertionError: expected null not to be null",
    where: `round ${round}`,
  });

  test("Playwright：project › file:line › title；vitest：file › describe › test；各帶第一行錯誤", () => {
    const text = renderFailures([pw(1), vt(6)]).join("\n");
    expect(text).toContain("e2e-offline：`offline-mobile › tests/e2e/offline/x1.offline.spec.js:90 › the entrance › sends 'Ctrl+Z'`（shard 7/8）");
    expect(text).toContain("  - `Test timeout of 60000ms exceeded.`");
    expect(text).toContain("unit：`tests/unit/lazy_inline_preview.test.js › 延遲載入佔位盒 › 替身盒`（round 6）");
  });

  test("同一條 test 合併成次數與 round 清單", () => {
    const text = renderFailures([vt(6), vt(9)]).join("\n");
    expect(text).toContain("（1 條、共 2 次）");
    expect(text).toContain("×2（round 6、round 9）");
  });

  test("最多列 20 條，其餘只講數量", () => {
    const text = renderFailures(Array.from({ length: 25 }, (_, i) => pw(i))).join("\n");
    expect(text.match(/^- e2e-offline：/gm)).toHaveLength(20);
    expect(text).toContain("另有 5 條沒列出");
  });

  test("沒有失敗清單（job 沒留下）⇒ body 與舊版相同", () => {
    const args = { event: "schedule", date: "d", runUrl: "u", sha: "s", headSha: "s", ref: "r", results: "x", repeat: "10" };
    expect(renderBody({ ...args, failures: [] })).toBe(renderBody(args));
    expect(renderBody({ ...args, failures: [vt(6)] })).toContain("**失敗的測試**");
  });

  test("loadFailures：讀目錄下所有 ndjson、壞行略過、目錄不存在回空", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flaky-"));
    fs.writeFileSync(path.join(dir, "a.ndjson"), `${JSON.stringify(vt(6))}\nnot json\n`);
    fs.writeFileSync(path.join(dir, "b.ndjson"), `${JSON.stringify(pw(1))}\n`);
    fs.writeFileSync(path.join(dir, "ignore.txt"), "x");
    expect(loadFailures(dir).map((f) => f.kind)).toEqual(["vitest", "playwright"]);
    expect(loadFailures(path.join(dir, "nope"))).toEqual([]);
    expect(loadFailures(undefined)).toEqual([]);
    fs.rmSync(dir, { recursive: true });
  });

  test("workflow：每個重複 job 紅時上傳 flaky-failures-*，report 下載後交給腳本", () => {
    const yaml = fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", "flaky-hunt.yml"), "utf8");
    for (const suite of ["unit", "integration", "e2e-offline", "e2e-adverse", "e2e-usage"]) expect(yaml).toContain(`--suite=${suite}`);
    expect(yaml.match(/name: flaky-failures-/g)).toHaveLength(5);
    const report = yaml.slice(yaml.indexOf("\n  report:"), yaml.indexOf("\n  watchdog:"));
    expect(report).toContain("pattern: flaky-failures-*");
    expect(report).toContain("FAILURES_DIR: flaky-failures");
    expect(report).toContain("continue-on-error: true");
  });
});

describe("a job cut off by its time limit", () => {
  const job = (name, conclusion) => ({ id: name, name, conclusion });
  const timeout = [{ message: "The job has exceeded the maximum execution time of 2h0m0s" }];
  const cancelled = [{ message: "The operation was canceled." }];

  test("only the timeout annotation counts; a job a person cancelled does not", () => {
    const jobs = [
      job("gate", "success"),
      job("e2e-offline-repeat (2, 12)", "cancelled"),
      job("e2e-offline-repeat (3, 12)", "cancelled"),
      job("unit-repeat", "failure"),
    ];
    const annotations = { "e2e-offline-repeat (2, 12)": [...timeout, ...cancelled], "e2e-offline-repeat (3, 12)": cancelled };
    expect(findCutOffJobs(jobs, (j) => annotations[j.id] || [])).toEqual(["e2e-offline shard 2/12"]);
  });

  test("labels name the suite and shard", () => {
    expect(jobLabel("e2e-adverse-repeat (offline-slow, 8, 1, 2)")).toBe("e2e-adverse offline-slow shard 1/2");
    expect(jobLabel("e2e-usage-repeat (1, 1)")).toBe("e2e-usage shard 1/1");
    expect(jobLabel("android-repeat (chrome)")).toBe("android chrome");
    expect(jobLabel("integration-repeat")).toBe("integration");
  });

  const args = { event: "schedule", date: "d", runUrl: "u", sha: "s", headSha: "s", ref: "r", results: "x", repeat: "10" };

  test("the comment names it and does not call it a test failure", () => {
    const body = renderBody({ ...args, cutOff: ["e2e-offline shard 2/12"], failed: false });
    expect(body).toContain("- e2e-offline shard 2/12");
    expect(body).toContain("not a test failure");
    expect(body).toContain("No test is known to have failed.");
    expect(body).not.toContain("偶發紅");
  });

  test("with failures from the cut-off shard, they are listed too", () => {
    const failures = [{ kind: "playwright", suite: "e2e-offline", project: "offline", file: "a.spec.js", line: 1, title: "t" }];
    const body = renderBody({ ...args, cutOff: ["e2e-offline shard 2/12"], failed: false, failures });
    expect(body).toContain("**失敗的測試**");
    expect(body).not.toContain("No test is known to have failed.");
  });
});

describe("unresolved list in the tracker body", () => {
  const failure = (title, over = {}) => ({
    kind: "playwright",
    suite: "e2e-offline",
    project: "offline",
    file: "tests/e2e/offline/a.offline.spec.js",
    line: 10,
    title,
    ...over,
  });
  const entries = (...titles) => testEntries(titles.map((t) => failure(t)));
  const night = (n, run = `https://x/runs/${n}`) => ({ night: n, runUrl: run });
  const bodyWith = (rows, { before = "Owner notes\r\n\r\n", after = "\r\n\r\n## Decisions  \r\nkept\r\n" } = {}) =>
    before + renderList({ preamble: ["## Unresolved flaky tests", ""], rows, omitted: 0 }, "\r\n") + after;
  const rowsOf = (body) =>
    parseList(body.slice(body.indexOf(LIST_START) + LIST_START.length + 2, body.indexOf(LIST_END) - 2)).rows;
  const rows = (...titles) => recordNight([], entries(...titles), night("2026-12-01"));

  test("nights are named after the UTC 21:00 window", () => {
    expect(nightOf("2026-12-10T21:17:00Z")).toBe("2026-12-11");
    expect(nightOf("2026-12-11T09:17:00Z")).toBe("2026-12-11");
  });

  test("one entry per test, without its line number", () => {
    expect(testEntries([failure("g › t"), failure("g › t", { line: 99 })])).toHaveLength(1);
    expect(testEntries([failure("g > t", { kind: "vitest", project: "" })])[0]).toMatchObject({ project: "-", title: "g › t" });
  });

  test("outside the block every byte is kept", () => {
    const body = bodyWith(rows("one"));
    const { body: next } = updateIssueBody(body, entries("two"), night("2026-12-02"));
    expect(next.slice(0, next.indexOf(LIST_START))).toBe("Owner notes\r\n\r\n");
    expect(next.slice(next.indexOf(LIST_END) + LIST_END.length)).toBe("\r\n\r\n## Decisions  \r\nkept\r\n");
    expect(next).not.toMatch(/[^\r]\n/);
    expect(rowsOf(next).map((r) => r.title)).toEqual(["one", "two"]);
  });

  test("the same night counts once; a later night counts and moves the link", () => {
    const body = bodyWith(rows("one"));
    const same = updateIssueBody(body, entries("one"), night("2026-12-01", "https://x/runs/again")).body;
    expect(rowsOf(same)[0]).toMatchObject({ nights: 1, run: "https://x/runs/again" });
    const later = updateIssueBody(same, entries("one"), night("2026-12-05")).body;
    expect(rowsOf(later)[0]).toMatchObject({ nights: 2, first: "2026-12-01", last: "2026-12-05", run: "https://x/runs/2026-12-05" });
  });

  test("a person's notes under a row and the fix PR survive", () => {
    const body = bodyWith([{ ...rows("one")[0], done: true, note: " fix #12", extra: ["  - cause: a race"] }]);
    const next = updateIssueBody(body, entries("two"), night("2026-12-02")).body;
    expect(next).toContain("fix #12\r\n  - cause: a race\r\n- [ ] ");
  });

  test.each([
    ["the fix is in the commit", true, false],
    ["it cannot be told", null, false],
    ["the fix is not in the commit", false, true],
  ])("a ticked test that fails again when %s", (_, has, staysTicked) => {
    const body = bodyWith([{ ...rows("one")[0], done: true, note: " fix #12" }]);
    expect(fixPrsToCheck(body, entries("one"))).toEqual([12]);
    const hasFix = vi.fn(() => has);
    const [row] = rowsOf(updateIssueBody(body, entries("one"), { ...night("2026-12-09"), hasFix }).body);
    expect(hasFix).toHaveBeenCalledWith(12);
    expect(row).toMatchObject({ done: staysTicked, last: "2026-12-09", nights: 2 });
    expect(row.note).toBe(staysTicked ? " fix #12" : " fix #12 (seen again 2026-12-09)");
  });

  test("ticked without a fix PR ⇒ unticked", () => {
    const [row] = recordNight([{ ...rows("one")[0], done: true }], entries("one"), { ...night("2026-12-09"), hasFix: () => false });
    expect(row.done).toBe(false);
  });

  test.each([
    ["no markers", "plain body"],
    ["a marker missing", `${LIST_START}\nx`],
    ["markers in the wrong order", `${LIST_END}\n${LIST_START}`],
    ["two blocks", `${LIST_START}\n${LIST_END}\n${LIST_START}\n${LIST_END}`],
    ["a task line that is not a row", `${LIST_START}\n- [ ] edited by hand\n${LIST_END}`],
  ])("leaves the body alone: %s", (_, body) => {
    const update = updateIssueBody(body, entries("one"), night("2026-12-02"));
    expect(update.body).toBeUndefined();
    expect(update.problem).toBeTruthy();
  });

  test("a marker quoted in prose is not a marker", () => {
    const body = bodyWith(rows("one"), { before: `The block sits between \`${LIST_START}\` markers.\r\n` });
    expect(updateIssueBody(body, entries("one"), night("2026-12-02")).body).toContain("markers.\r\n");
  });

  test("over the size limit: oldest ticked rows go first, then unticked ones with a count", () => {
    const row = (title, last, done) => ({ ...rows(title)[0], last, done });
    const list = { preamble: [], omitted: 0, rows: [row("open-old", "2026-12-01", false), row("done-new", "2026-12-05", true), row("done-old", "2026-12-02", true), row("open-new", "2026-12-06", false)] };
    const full = renderList(list).length;
    const oneLess = fitList(list, full - 1);
    expect(oneLess).not.toContain("done-old");
    expect(oneLess).toContain("done-new");
    expect(oneLess).not.toContain("not listed");
    const tight = fitList(list, renderList({ ...list, rows: [list.rows[3]], omitted: 1 }).length);
    expect(tight).not.toContain("done-");
    expect(tight).not.toContain("open-old");
    expect(tight).toContain("open-new");
    expect(tight).toContain("_1 unticked test is not listed");
    expect(parseList(tight.slice(LIST_START.length + 1, -LIST_END.length - 1)).omitted).toBe(1);
    expect(fitList(list, 10)).toBeNull();
  });

  test("an update stays under GitHub's limit, or leaves the body alone", () => {
    const many = entries(...Array.from({ length: 400 }, (_, i) => `test ${i} ${"x".repeat(100)}`));
    const { body } = updateIssueBody(bodyWith([]), many, night("2026-12-02"));
    expect(body.length).toBeLessThanOrEqual(MAX_BODY);
    expect(body).toContain("not listed");
    expect(updateIssueBody(bodyWith([], { after: "y".repeat(MAX_BODY) }), many, night("2026-12-02")).problem).toBeTruthy();
  });

  test("a new tracker gets the block first", () => {
    const body = newIssueBody("comment text", entries("one"), night("2026-12-02"));
    expect(body.startsWith(`${LIST_START}\n## Unresolved flaky tests`)).toBe(true);
    expect(body.endsWith(`${LIST_END}\n\ncomment text`)).toBe(true);
    expect(updateIssueBody(body, entries("one"), night("2026-12-03")).body).toContain("nights 2");
  });
});
