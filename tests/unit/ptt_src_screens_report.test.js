// PTT Source Screens 之後的 issue 決策（scripts/ptt-src-screens-report.mjs）＋workflow 的
// 幾個「看起來多餘」的設定（.github/workflows/ptt-src-screens.yml）。
import fs from "node:fs";
import path from "node:path";
import {
  decideReport,
  decideChanged,
  failedStage,
  renderBody,
  renderChangedBody,
  renderLoginBody,
  renderLogBlock,
  ISSUE_TITLE,
  ISSUE_LABEL,
  CHANGED_TITLE,
  CHANGED_LABEL,
  LOGIN_TITLE,
  LOGIN_LABEL,
} from "../../scripts/ptt-src-screens-report.mjs";
import { ISSUE_TITLE as FLAKY_TITLE, ISSUE_LABEL as FLAKY_LABEL } from "../../scripts/flaky-hunt-report.mjs";

const open = (number, title = ISSUE_TITLE) => ({ number, title, state: "OPEN" });
const closed = (number, closedAt, title = ISSUE_TITLE) => ({ number, title, state: "CLOSED", closedAt });

describe("decideReport（失敗 issue：一個問題只有一個追蹤 issue）", () => {
  test("schedule、沒有 open issue、跑的是 dev HEAD ⇒ 新開", () => {
    expect(decideReport({ event: "schedule", issues: [], sha: "a", headSha: "a" })).toEqual({ kind: "create" });
  });

  test("已有 open issue ⇒ 只留言（upstream 沒修好前每天紅，不洗出一排 issue）", () => {
    for (const event of ["schedule", "workflow_dispatch"]) {
      expect(decideReport({ event, issues: [open(12), open(9)] })).toEqual({ kind: "comment", number: 9 });
    }
  });

  test("別的標題的 open issue 不算", () => {
    expect(decideReport({ event: "schedule", issues: [open(3, FLAKY_TITLE)] })).toEqual({ kind: "create" });
  });

  test("dispatch 不新開：修復 PR 的 Fixes #N 已關 issue、驗證又紅 ⇒ 留言在最近關掉的，不另開追蹤同一件事的 issue", () => {
    const issues = [closed(5, "2026-10-01T00:00:00Z"), closed(8, "2026-10-10T00:00:00Z")];
    expect(decideReport({ event: "workflow_dispatch", issues })).toEqual({ kind: "comment", number: 8 });
    expect(decideReport({ event: "workflow_dispatch", issues: [] })).toEqual({ kind: "none" });
  });

  test("過時紅（跑的 commit 已非 dev HEAD）不新開", () => {
    expect(decideReport({ event: "schedule", issues: [], sha: "old", headSha: "new" })).toEqual({ kind: "none" });
    expect(
      decideReport({ event: "schedule", issues: [closed(4, "2026-10-01T00:00:00Z")], sha: "old", headSha: "new" }),
    ).toEqual({ kind: "comment", number: 4 });
  });
});

describe("decideChanged（畫面有變動：同一份畫面只講一次）", () => {
  const mark = (h) => `<!-- ptt-src-screens-hash: ${h} -->`;
  const ch = (i) => ({ ...i, title: CHANGED_TITLE });

  test("沒有任何 issue ⇒ 新開", () => {
    expect(decideChanged({ issues: [], hash: "h1" })).toEqual({ kind: "create" });
  });

  test("open 的已講過這份畫面 ⇒ 不寫；畫面又變了 ⇒ 留言", () => {
    const issue = ch({ ...open(7), texts: ["body " + mark("h1")] });
    expect(decideChanged({ issues: [issue], hash: "h1" })).toEqual({ kind: "none" });
    expect(decideChanged({ issues: [issue], hash: "h2" })).toEqual({ kind: "comment", number: 7 });
  });

  test("留言裡講過也算", () => {
    const issue = ch({ ...open(7), texts: ["body " + mark("h1"), "comment " + mark("h2")] });
    expect(decideChanged({ issues: [issue], hash: "h2" })).toEqual({ kind: "none" });
  });

  test("最近關掉的講過這份畫面（人看過、決定不更新）⇒ 不再開", () => {
    const issue = ch({ ...closed(3, "2026-10-01T00:00:00Z"), texts: [mark("h1")] });
    expect(decideChanged({ issues: [issue], hash: "h1" })).toEqual({ kind: "none" });
    expect(decideChanged({ issues: [issue], hash: "h2" })).toEqual({ kind: "create" });
  });

  test("失敗 issue 不算", () => {
    expect(decideChanged({ issues: [{ ...open(1), texts: [mark("h1")] }], hash: "h1" })).toEqual({ kind: "create" });
  });

  test("body 帶 marker、變動場景與處置", () => {
    const body = renderChangedBody({ event: "schedule", date: "2026-10-20", runUrl: "u", pttbbsSha: "abc", changed: "help_menu", hash: "h9" });
    expect(body).toContain(mark("h9"));
    expect(body).toContain("help_menu");
    expect(body).toContain("generate.sh");
  });
});

test("三種 issue 的標題互不包含、label 不同，也和 flaky hunt 不同（搜尋標題時不能混在一起）", () => {
  const titles = [ISSUE_TITLE, CHANGED_TITLE, LOGIN_TITLE];
  for (const a of titles) for (const b of titles) if (a !== b) expect(a.includes(b)).toBe(false);
  expect(new Set([ISSUE_LABEL, CHANGED_LABEL, LOGIN_LABEL, FLAKY_LABEL]).size).toBe(4);
  expect(new Set([...titles, FLAKY_TITLE]).size).toBe(4);
});

describe("登入訊息有變動的 issue", () => {
  const mark = "<!-- ptt-src-screens-hash: h1 -->";
  const issue = (title) => ({ ...open(7, title), texts: [mark] });

  test("同一份差異只講一次；別種 issue 的 marker 不算", () => {
    expect(decideChanged({ issues: [issue(LOGIN_TITLE)], hash: "h1", title: LOGIN_TITLE })).toEqual({ kind: "none" });
    expect(decideChanged({ issues: [issue(LOGIN_TITLE)], hash: "h2", title: LOGIN_TITLE })).toEqual({
      kind: "comment",
      number: 7,
    });
    expect(decideChanged({ issues: [issue(CHANGED_TITLE)], hash: "h1", title: LOGIN_TITLE })).toEqual({
      kind: "create",
    });
  });

  test("body 帶差異、marker、要做什麼與要由 owner 指派", () => {
    const body = renderLoginBody({
      event: "schedule",
      date: "2027-01-02",
      runUrl: "https://example.test/run/1",
      pttbbsSha: "abc",
      report: "### 修改 `A_MSG`",
      hash: "h1",
    });
    for (const part of [
      "### 修改 `A_MSG`",
      mark,
      "https://github.com/ptt/pttbbs/commit/abc",
      "tests/e2e/helpers/login_flow.js",
      "src/js/auto_login.js",
      "node scripts/ptt-login-messages.mjs --write 3rd_script/pttbbs",
      "tests/unit/ptt_login_messages.test.js",
      "要由 owner 指派",
    ])
      expect(body).toContain(part);
  });
});

describe("failedStage／renderBody：分清楚是環境紅還是解析器紅", () => {
  test("generate 沒成功 ⇒ generate（check 會是 skipped）", () => {
    expect(failedStage({ generate: "failure", check: "skipped" })).toBe("generate");
    expect(failedStage({ generate: "success", check: "failure" })).toBe("check");
    expect(failedStage({ generate: "success", check: "success" })).toBe(null);
  });

  test("body 帶 run、upstream commit、紅在哪一段與變動場景", () => {
    const body = renderBody({
      event: "schedule",
      date: "2026-10-20",
      runUrl: "https://example.test/run/1",
      sha: "abc",
      headSha: "abc",
      pttbbsSha: "3b8596b950c1e0421f24e2e38078837095a9e543",
      generate: "success",
      check: "failure",
      changed: "article help_menu",
    });
    expect(body).toContain("紅在 check");
    expect(body).toContain("https://example.test/run/1");
    expect(body).toContain("https://github.com/ptt/pttbbs/commit/3b8596b950c1e0421f24e2e38078837095a9e543");
    expect(body).toContain("article help_menu");
    expect(body).not.toContain("已非 dev HEAD");
    expect(renderBody({ event: "schedule", generate: "failure", check: "skipped" })).toContain("紅在 generate");
    expect(body).toContain("沒有 session 會自動處理");
    expect(body).toContain("要由 owner 指派");
  });

  test("過時紅／手動觸發在 body 寫明為什麼沒開新 issue", () => {
    expect(renderBody({ event: "schedule", sha: "a", headSha: "b", generate: "success", check: "failure" })).toContain(
      "已非 dev HEAD",
    );
    expect(renderBody({ event: "workflow_dispatch", sha: "a", headSha: "a", generate: "success", check: "failure" })).toContain(
      "不開新 issue",
    );
  });
});

describe("ptt-src-screens.yml", () => {
  const yml = fs.readFileSync(path.join(__dirname, "../../.github/workflows/ptt-src-screens.yml"), "utf8");

  test("有排程與手動觸發", () => {
    expect(yml).toMatch(/^\s+schedule:\s*\n\s+- cron: "\d+ \d+ \* \* \*"/m);
    expect(yml).toMatch(/^\s+workflow_dispatch:/m);
  });

  test("report／changed／login-report job 只 sparse-checkout 自己那支，所以它不准 import 任何本地檔案（否則只在真的觸發時才炸）", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../scripts/ptt-src-screens-report.mjs"), "utf8");
    expect(src).not.toMatch(/^\s*import\b[^;]*from\s+["']\.{1,2}\//m);
    expect(yml.match(/sparse-checkout: scripts\/ptt-src-screens-report\.mjs\s*$/gm)).toHaveLength(3);
  });

  test("report 只在 dev 上的紅執行（PR 驗證紅不開 issue），changed 只在 dev 上全綠且有變動時執行", () => {
    expect(yml).toMatch(/if: failure\(\) && github\.ref == 'refs\/heads\/dev'/);
    expect(yml).toContain("node scripts/ptt-src-screens-report.mjs failure");
    expect(yml).toMatch(/if: success\(\) && needs\.generate\.outputs\.changed != '' && github\.ref == 'refs\/heads\/dev'/);
    expect(yml).toContain("node scripts/ptt-src-screens-report.mjs changed");
  });

  const job = (name) => yml.match(new RegExp(`^  ${name}:\\n((?:    .*\\n|\\s*\\n)*)`, "m"))[1];

  test("login-messages 自己 clone、不靠 generate，畫面產生壞掉時照樣比對", () => {
    expect(job("login-messages")).not.toMatch(/^\s+needs:/m);
    expect(job("login-messages")).toContain("git clone --depth 1 https://github.com/ptt/pttbbs.git");
    expect(job("login-messages")).toContain("node scripts/ptt-login-messages.mjs 3rd_script/pttbbs");
    expect(job("login-messages")).not.toContain("issues: write");
  });

  test("只有 dev 上有差異時 login-report 寫 issue，上游文字走 env", () => {
    const report = job("login-report");
    expect(report).toContain("needs: [login-messages]");
    expect(report).toContain("if: needs.login-messages.outputs.changed == 'true' && github.ref == 'refs/heads/dev'");
    expect(report).toContain("issues: write");
    expect(report).toContain("REPORT: ${{ needs.login-messages.outputs.report }}");
    expect(report).toContain("run: node scripts/ptt-src-screens-report.mjs login");
  });

  test("畫面失敗的 report 不管 login-messages（否則會誤報 generate／check 紅）", () => {
    expect(job("report")).toContain("needs: [generate, check]\n");
  });

  test("變動偵測把新產生（未追蹤）的 fixture 也算進去", () => {
    expect(yml).toContain('git add -N "$d"');
  });

  test("PR 的 paths 涵蓋這套東西的每個檔案（改它的 PR 一定會自動驗到）", () => {
    for (const p of [
      ".github/workflows/ptt-src-screens.yml",
      "tools/ptt-src-screens/**",
      "scripts/ptt-src-screens-report.mjs",
      "tests/unit/ptt_src_screens.test.js",
      "scripts/ptt-login-messages.mjs",
      "tests/unit/ptt_login_messages.test.js",
      "tests/unit/fixtures/ptt_login_messages.json",
    ]) {
      expect(yml).toContain(`"${p}"`);
    }
  });
});

describe("tools/ptt-src-screens", () => {
  const dir = path.join(__dirname, "../../tools/ptt-src-screens");
  const gen = fs.readFileSync(path.join(dir, "generate.sh"), "utf8");

  test("conf 補上 PTT 實跑的 pfterm 與 pmore（少了 pmore，文章狀態列是 minimore 的「瀏覽 P.1」）", () => {
    expect(gen).toMatch(/#define USE_PFTERM\\n#define USE_PMORE/);
  });

  test("自帶 main 的物件檔自動排除（upstream 新增小程式時 generate 不會紅在重複的 main）", () => {
    expect(gen).toContain("nm \"$o\"");
    expect(gen).toContain("' T main$'");
  });

  test("按鍵等 driver 回到等鍵才送（不准固定睡）", () => {
    expect(gen).not.toMatch(/\bsleep\b/);
    expect(gen).toContain("capture.mjs");
  });
});

describe("generate 紅：附輸出尾段，且不斷言是環境問題（#311）", () => {
  // 2026-11-28 的真實 log：upstream 刪掉 struct fileheader_t 的 score 欄位，driver.c 編不過。
  const log = [
    "driver.c:217:30: error: no member named 'score' in 'struct fileheader_t'",
    "  217 |     fh.score = 0;",
    "      |     ~~ ^",
    "1 error generated.",
  ].join("\n");

  test("body 附 generate 輸出的 fenced block，並說明可能是 upstream 原始碼改了", () => {
    const body = renderBody({ event: "schedule", generate: "failure", check: "skipped", generateLog: log });
    expect(body).toContain("紅在 generate");
    expect(body).toContain("不一定是環境問題");
    expect(body).not.toContain("環境問題，還沒檢查");
    expect(body).toContain("```\ndriver.c:217:30: error: no member named 'score' in 'struct fileheader_t'");
    expect(body).toContain("1 error generated.\n```");
  });

  test("只留最後 40 行、去 ANSI 與尾端空行", () => {
    const many = Array.from({ length: 100 }, (_, i) => `\x1b[31mline ${i}\x1b[0m`).join("\n") + "\n\n";
    const block = renderLogBlock(many).join("\n");
    expect(block).toContain("line 99");
    expect(block).toContain("line 60");
    expect(block).not.toContain("line 59\n");
    expect(block).not.toContain("\x1b");
    expect(block).toContain("最後 40 行");
  });

  test("內容含 ``` 時 fence 比它長，block 關不掉", () => {
    const block = renderLogBlock("a\n```\nb");
    expect(block[2]).toBe("````");
    expect(block.at(-1)).toBe("````");
  });

  test("沒有 log（步驟在輸出前就被取消）⇒ 不寫空 block；check 紅不附 generate log", () => {
    expect(renderLogBlock("")).toEqual([]);
    expect(renderLogBlock(undefined)).toEqual([]);
    expect(renderBody({ event: "schedule", generate: "failure", check: "skipped" })).not.toContain("```");
    expect(renderBody({ event: "schedule", generate: "success", check: "failure", generateLog: log })).not.toContain("```");
  });

  test("workflow：generate 步驟把輸出尾段放進 job output 交給 report", () => {
    const yml = fs.readFileSync(path.join(__dirname, "../../.github/workflows/ptt-src-screens.yml"), "utf8");
    expect(yml).toContain("generate-log: ${{ steps.gen.outputs.log }}");
    expect(yml).toContain("GENERATE_LOG: ${{ needs.generate.outputs.generate-log }}");
    expect(yml).toMatch(/id: gen\n\s+name: Generate screens/);
    expect(yml).toContain('tail -n 40 "$RUNNER_TEMP/generate.log"');
  });
});
