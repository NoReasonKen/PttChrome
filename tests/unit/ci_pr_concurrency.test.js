// pr.yml 的 concurrency 契約：同一個 PR 的新 run 取消舊 run（舊 run 佔 runner slot，
// 新 run 排隊 15 分鐘以上）。群組必須含 PR 編號，否則不同 PR 會互相取消。
// 與 ci_deploy_concurrency.test.js 相反：deploy.yml 不可在 workflow 層級設 concurrency，
// 因為 push dev 的測試不該互相取消；pr.yml 只跑測試，取消舊的是安全的。
import fs from "node:fs";
import path from "node:path";

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", f), "utf8");
const PR = read("pr.yml");

describe("pr.yml：同一個 PR 的新 run 取消舊 run", () => {
  test("workflow 層級 concurrency 以 PR 編號分組並 cancel-in-progress", () => {
    expect(PR).toMatch(
      /^concurrency:\s*\n {2}group: pr-test-\$\{\{ github\.event\.pull_request\.number \}\}\s*\n {2}cancel-in-progress: true\s*$/m,
    );
  });

  test("被呼叫的 test.yml 不自己宣告 concurrency（會在 caller 脈絡下與這組衝突）", () => {
    expect(read("test.yml")).not.toMatch(/^\s*concurrency:/m);
  });
});
