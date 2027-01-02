// 頭條看板每月檢討的通知 issue（scripts/headline-review-report.mjs）＋ workflow 的權限和排程
// （.github/workflows/headline-review.yml）。檢討本身的測試在 proxy/ptt-headlines-worker/test/。
import fs from "node:fs";
import path from "node:path";
import {
  plan,
  expectedMonth,
  readReview,
  resultMark,
  noResultMark,
  FIRST_REVIEW,
  REVIEW_DAYS,
  REVIEW_URL,
  LABEL,
  ATTENTION_LABEL,
} from "../../scripts/headline-review-report.mjs";

const root = path.join(__dirname, "../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const at = (iso) => Date.parse(`${iso}+08:00`);
const review = (extra) => ({ month: "2027-01", at: 1, days: 30, daysInMonth: 31, state: "unchanged", size: 40, in: [], out: [], ...extra });
const into = [{ board: "EAseries", days: 24, top: 312 }];
const out = [{ board: "AI", days: 13, top: 88 }];
const run = (extra) => plan({ now: at("2027-02-01T09:23"), answer: { review: review() }, issues: [], runUrl: "https://example.test/run/1", ...extra });

test("該有的是台灣時間的上個月", () => {
  expect(["2027-02-01T00:00", "2027-02-28T23:59", "2027-03-01T00:00", "2028-01-05T09:00"].map((t) => expectedMonth(at(t)))).toEqual(["2027-01", "2027-01", "2027-02", "2027-12"]);
});

describe("結果的 issue", () => {
  test("有變動：標題寫幾個，內文列出看板、天數、最高人氣和名單的大小", () => {
    const r = run({ answer: { review: review({ state: "applied", size: 40, in: into, out }) } });
    expect(r.title).toBe("頭條看板 2027 年 1 月檢討：新增 1 個、移除 1 個");
    expect(r.labels).toEqual([LABEL]);
    expect(r.body).toContain("1 月有 31 天，其中 30 天資料完整。名單已自動更新，從 40 個變成 40 個。");
    expect(r.body).toContain("- `EAseries`：30 天中有 24 天最高人氣達到 60，當月最高 312");
    expect(r.body).toContain("- `AI`：30 天中只有 13 天最高人氣達到 50，當月最高 88");
    expect(r.body).toContain(resultMark("2027-01"));
    expect(run({ answer: { review: review({ state: "applied", size: 41, in: into }) } })).toMatchObject({
      title: "頭條看板 2027 年 1 月檢討：新增 1 個",
      body: expect.stringContaining("從 40 個變成 41 個"),
    });
    expect(run({ answer: { review: review({ state: "applied", size: 39, out }) } })).toMatchObject({
      title: "頭條看板 2027 年 1 月檢討：移除 1 個",
      body: expect.not.stringContaining("**新增**"),
    });
  });

  test("沒有變動也開", () => {
    expect(run()).toMatchObject({ title: "頭條看板 2027 年 1 月檢討：沒有變動", labels: [LABEL], body: expect.stringContaining("名單維持 40 個看板") });
  });

  test("變動太多：說本來會怎麼變、可以要求套用，不提資料庫的指令", () => {
    const r = run({ answer: { review: review({ state: "held", in: into, out }) } });
    expect(r.title).toBe("頭條看板 2027 年 1 月檢討：變動太多，沒有套用");
    expect(r.labels).toEqual([LABEL, ATTENTION_LABEL]);
    for (const s of ["本來會新增", "EAseries", "本來會移除", "AI", "可以要求套用", "維持 40 個看板"]) expect(r.body).toContain(s);
    expect(r.body).not.toMatch(/SQL|wrangler|D1/i);
  });

  test("資料不足：幾天、要幾天", () => {
    const r = run({ answer: { review: review({ state: "short", days: 20 }) } });
    expect(r).toMatchObject({ title: "頭條看板 2027 年 1 月檢討：資料不足，沒有變動", labels: [LABEL, ATTENTION_LABEL] });
    expect(r.body).toContain("其中 20 天資料完整。至少要 21 天才檢討");
  });

  test("這個月寫過（open 或 closed）就不再寫；別的月份、沒有結果的 issue 不算", () => {
    expect(run({ issues: [{ number: 7, body: `x\n${resultMark("2027-01")}` }] }).skip).toContain("#7");
    for (const body of [resultMark("2026-12"), noResultMark("2027-01"), "", null]) expect(run({ issues: [{ number: 7, body }] }).title).toContain("沒有變動");
  });
});

describe("沒有結果", () => {
  const bad = [
    { error: "服務回答 HTTP 404" },
    { review: null },
    { review: review({ month: "2026-12" }) },
    { review: { month: "2027-01" } },
  ];
  test("1、2 日不出聲，3 日起開一個，要人看；同一個月只開一次", () => {
    for (const answer of bad) {
      expect(run({ answer }).skip).toBeTruthy();
      expect(run({ answer, now: at("2027-02-02T23:59") }).skip).toBeTruthy();
      const r = run({ answer, now: at("2027-02-03T00:00") });
      expect(r.title).toBe("頭條看板 2027 年 1 月檢討：還沒有結果");
      expect(r.labels).toEqual([LABEL, ATTENTION_LABEL]);
      expect(r.body).toContain("https://example.test/run/1");
      expect(run({ answer, now: at("2027-02-04T09:23"), issues: [{ number: 8, body: r.body }] }).skip).toContain("#8");
    }
    expect(run({ answer: bad[0], now: at("2027-02-03T00:00") }).body).toContain("HTTP 404");
  });

  test("之後有了結果照樣開結果的 issue", () => {
    expect(run({ now: at("2027-02-05T09:23"), issues: [{ number: 8, body: noResultMark("2027-01") }] }).title).toContain("沒有變動");
  });

  test("部署的那個月（上個月還沒有檢討）：不管服務怎麼回答、哪一天、手動或排程，都不寫", () => {
    for (const answer of [...bad, { review: review({ month: "2026-12" }) }])
      for (const day of ["01", "03", "07", "31"]) expect(run({ answer, now: at(`2027-01-${day}T09:23`) }).skip).toContain(FIRST_REVIEW);
  });
});

test("readReview：錯誤碼、連不上都變成一句原因，不丟錯", async () => {
  const asked = [];
  expect(await readReview(async (u) => (asked.push(u), Response.json(review())))).toEqual({ review: review() });
  expect(asked).toEqual([REVIEW_URL]);
  expect(await readReview(async () => Response.json(null))).toEqual({ review: null });
  expect(await readReview(async () => new Response("x", { status: 404 }))).toEqual({ error: "服務回答 HTTP 404" });
  expect(await readReview(async () => new Response("<html>"))).toEqual({ error: "讀不到服務的回答（SyntaxError）" });
  expect(await readReview(async () => { throw new TypeError("fetch failed"); })).toEqual({ error: "讀不到服務的回答（TypeError）" });
});

test("跟服務的規則一樣：第一個月份、天數、上限、兩個人氣門檻", () => {
  const core = read("proxy/ptt-headlines-worker/src/core.js");
  const constant = (name) => new RegExp(`^export const ${name} = (.+);$`, "m").exec(core)[1];
  expect(constant("FIRST_REVIEW")).toBe(JSON.stringify(FIRST_REVIEW));
  expect(Number(constant("REVIEW_DAYS"))).toBe(REVIEW_DAYS);
  // 寫在 issue 的句子裡的數字。
  const script = read("scripts/headline-review-report.mjs");
  expect(script).toContain(`一次最多 ${constant("REVIEW_LIMIT")} 個`);
  expect(script).toContain(`天最高人氣達到 ${constant("ENTER_PEAK")}`);
  expect(script).toContain(`天最高人氣達到 ${constant("STAY_PEAK")}`);
});

describe("workflow", () => {
  const yml = read(".github/workflows/headline-review.yml");
  test("1–7 日、兩個非整點的排程，可以手動；只在 dev、只有 issue 的寫入權、不用別的 secret", () => {
    const crons = [...yml.matchAll(/cron: "(\d+) (\d+) (\S+) \* \*"/g)].map((m) => m.slice(1));
    expect(crons).toHaveLength(2);
    for (const [minute, , days] of crons) expect([Number(minute) > 0, days]).toEqual([true, "1-7"]);
    expect(yml).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(yml).not.toMatch(/pull_request|push:/);
    expect(yml).toContain("if: github.ref == 'refs/heads/dev'");
    expect([...yml.matchAll(/^ +(\S+): write$/gm)].map((m) => m[1])).toEqual(["issues"]);
    expect([...yml.matchAll(/secrets\.(\w+)/g)].map((m) => m[1])).toEqual(["GITHUB_TOKEN"]);
    expect(yml).toContain("cancel-in-progress: false");
  });

  test("只 checkout 那一支 ⇒ 它不能 import 本地檔案", () => {
    expect(yml).toContain("sparse-checkout: scripts/headline-review-report.mjs");
    const imports = [...read("scripts/headline-review-report.mjs").matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
    expect(imports.every((m) => m.startsWith("node:"))).toBe(true);
  });
});
