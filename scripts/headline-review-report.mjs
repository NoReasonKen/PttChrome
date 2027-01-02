// 頭條看板的每月檢討 → 一個 GitHub issue（.github/workflows/headline-review.yml 執行）。
// 檢討本身由頭條服務自己做、自己改名單（proxy/ptt-headlines-worker，docs/ptt-headlines.md「看板名單」）；
// 這支只讀它公開的結果（GET /api/review），寫 issue 通知，沒有任何東西等這個 issue。
// workflow 只 sparse-checkout 這一支 ⇒ **不准 import 任何本地檔案**。
//
// - 一個月的結果一個 issue，沒有變動也開。body 裡的 marker 認得寫過的（open、closed 都找）。
// - 服務沒有回應、或還沒有上個月的結果：每月 1、2 日不出聲（等下一次排程），3 日起開另一種 issue，也是一個月一個；
//   之後有了結果照樣開結果的 issue。
// - FIRST_REVIEW 之前的月份沒有檢討：只印服務的回答，不寫 issue。
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REVIEW_URL = "https://ptt-headlines.ptt-headlines-worker.workers.dev/api/review";
export const LABEL = "headline-boards";
// 要看一下的（變動太多沒套用、資料不足、沒有結果）另外加的 label。
export const ATTENTION_LABEL = "ready-for-human";
// 第一個檢討的月份，跟 proxy/ptt-headlines-worker/src/core.js 的同名常數一樣（unit test 檢查）。
export const FIRST_REVIEW = "2027-01";
// 每月幾日起，沒有結果才開 issue。
export const NO_RESULT_FROM_DAY = 3;
// 算得上的天數少於這個就不檢討（core.js REVIEW_DAYS，unit test 檢查）。
export const REVIEW_DAYS = 21;

const taiwan = (now) => new Date(now + 8 * 3600e3);

// 現在該有哪個月的結果：台灣時間的上個月（YYYY-MM）。
export function expectedMonth(now) {
  const t = taiwan(now);
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1)).toISOString().slice(0, 7);
}

export const resultMark = (month) => `<!-- headline-review:${month} -->`;
export const noResultMark = (month) => `<!-- headline-review:${month}:no-result -->`;

const STATES = ["applied", "unchanged", "held", "short"];

// 服務的回答能不能用。回傳問題（字串），沒問題 ⇒ null。
export function problemOf(review, month) {
  if (!review) return "服務說還沒有任何檢討結果";
  if (review.month !== month) return `服務最近一次的檢討是 ${review.month}，不是 ${month}`;
  if (!STATES.includes(review.state) || !Array.isArray(review.in) || !Array.isArray(review.out)) return "看不懂服務回答的格式";
  return null;
}

const inYear = (month) => `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5))} 月`;

export function renderReview(v) {
  const head = `頭條看板 ${inYear(v.month)}檢討：`;
  const held = v.state === "held";
  const body = [`${Number(v.month.slice(5))} 月有 ${v.daysInMonth} 天，其中 ${v.days} 天資料完整。`];
  const list = (title, rows, line) => rows.length && body.push("", `**${title}**`, "", ...rows.map((r) => `- \`${r.board}\`：${line(r)}，當月最高 ${r.top}`));
  const came = (r) => `${v.days} 天中有 ${r.days} 天最高人氣達到 60`;
  const went = (r) => `${v.days} 天中只有 ${r.days} 天最高人氣達到 50`;
  let title;
  if (v.state === "applied") {
    title = `${head}${[v.in.length && `新增 ${v.in.length} 個`, v.out.length && `移除 ${v.out.length} 個`].filter(Boolean).join("、")}`;
    body[0] += `名單已自動更新，從 ${v.size - v.in.length + v.out.length} 個變成 ${v.size} 個。`;
    list("新增", v.in, came);
    list("移除", v.out, went);
    if (v.out.length) body.push("", "移除的看板頭條已經消失；之後人氣回來會自動加回名單。");
  } else if (v.state === "unchanged") {
    title = `${head}沒有變動`;
    body[0] += `名單維持 ${v.size} 個看板。`;
  } else if (held) {
    title = `${head}變動太多，沒有套用`;
    body[0] += `這次算出 ${v.in.length + v.out.length} 個變動，超過一次最多 10 個的上限，所以名單沒有改，維持 ${v.size} 個看板。`;
    list("本來會新增", v.in, came);
    list("本來會移除", v.out, went);
    body.push("", "如果你看過覺得合理，可以要求套用這些變動；不處理的話，名單維持現在這樣，下個月照常檢討。");
  } else {
    title = `${head}資料不足，沒有變動`;
    body[0] += `至少要 ${REVIEW_DAYS} 天才檢討，所以名單沒有改，維持 ${v.size} 個看板。下個月照常檢討。`;
  }
  const attention = held || v.state === "short";
  return { title, body: [...body, "", resultMark(v.month)].join("\n"), labels: attention ? [LABEL, ATTENTION_LABEL] : [LABEL] };
}

export function renderNoResult({ month, problem, runUrl }) {
  return {
    title: `頭條看板 ${inYear(month)}檢討：還沒有結果`,
    body: [
      `頭條服務應該在這個月 1 日檢討 ${inYear(month)}的看板名單，但是到現在還拿不到結果。名單可能還沒更新，頭條本身不一定有問題。`,
      "",
      `- 原因：${problem}`,
      `- 檢查的網址：${REVIEW_URL}`,
      `- 這次檢查：${runUrl}`,
      "",
      "這個月 7 日以前每天還會再檢查，有結果會另外開一個 issue。",
      "",
      noResultMark(month),
    ].join("\n"),
    labels: [LABEL, ATTENTION_LABEL],
  };
}

// 要開的 issue { title, body, labels }，不用開 ⇒ { skip: 原因 }。
// answer：{ review } 或 { error }（沒有回應）；issues：有 LABEL 的 issue（open 和 closed）[{ number, body }]。
export function plan({ now, answer, issues, runUrl }) {
  const month = expectedMonth(now);
  if (month < FIRST_REVIEW) return { skip: `${month} 沒有檢討（從 ${FIRST_REVIEW} 開始）` };
  const written = (mark) => issues.find((i) => String(i.body ?? "").includes(mark));
  const done = written(resultMark(month));
  if (done) return { skip: `${month} 的結果已經寫在 #${done.number}` };
  const problem = answer.error ?? problemOf(answer.review, month);
  if (!problem) return renderReview(answer.review);
  if (taiwan(now).getUTCDate() < NO_RESULT_FROM_DAY) return { skip: `還沒有結果（${problem}），${NO_RESULT_FROM_DAY} 日起才通知` };
  const told = written(noResultMark(month));
  return told ? { skip: `還沒有結果（${problem}），已經寫在 #${told.number}` } : renderNoResult({ month, problem, runUrl });
}

export async function readReview(fetchFn = fetch) {
  try {
    const r = await fetchFn(REVIEW_URL, { signal: AbortSignal.timeout(20_000) });
    return r.ok ? { review: await r.json() } : { error: `服務回答 HTTP ${r.status}` };
  } catch (e) {
    return { error: `讀不到服務的回答（${e.name}）` };
  }
}

const LABELS = {
  [LABEL]: ["0e8a16", "頭條看板每月檢討的結果（自動開）"],
};

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8" });
}

async function main(env) {
  const answer = await readReview();
  console.log(`服務的回答：${JSON.stringify(answer)}`);
  const issues = JSON.parse(gh(["issue", "list", "--state", "all", "--label", LABEL, "--limit", "200", "--json", "number,body"]));
  const todo = plan({ now: Date.now(), answer, issues, runUrl: env.RUN_URL });
  if (todo.skip) return console.log(`不開 issue：${todo.skip}`);
  for (const [name, [color, description]] of Object.entries(LABELS)) gh(["label", "create", name, "--force", "--color", color, "--description", description]);
  console.log(gh(["issue", "create", "--title", todo.title, "--body", todo.body, ...todo.labels.flatMap((l) => ["--label", l])]).trim());
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) await main(process.env);
