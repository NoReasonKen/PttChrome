// PTT 看板頭條的 Cloudflare Worker 殼。邏輯在 core.js，D1 存取在 store.js。
//
// - scheduled：每分鐘一次（core.js cronMinute）：拿這一分鐘的 lease，用 fanOut 呼叫 Ticker.run 最多 14 次（到第 27 秒）
//   推進目前這一輪（每 30 分鐘開新一輪），再呼叫 Ticker.relay 接著叫最多 15 次（到第 55 秒），最後放 lease。
//   每次呼叫是獨立的 invocation，各自算 CPU 10ms。
// - Ticker：named entrypoint，只能從 service binding（wrangler.jsonc 的 TICKER，綁自己）呼叫，
//   workers.dev 上連不到。run 是 child（做 task），relay 是一分鐘的後半（只叫 child）。
// - fetch（唯讀、公開）：
//     GET /                      網頁版頭條
//     GET /api/headlines?boards=Stock,C_Chat   JSON（boards 不分大小寫，省略＝全部）
//                                boards ＝名單上的每一板（人氣高的在前；目前沒有頭條的板 items 是空的），retired ＝移除的板 [{ board, title }]（不受 boards 參數影響）
//     GET /api/review            最近一次每月檢討的結果（core.js reviewBoards），還沒有 ⇒ null
//     GET /api/status            本輪進度
import { WorkerEntrypoint } from "cloudflare:workers";
import { runTick, childLog, cronMinute, relayHalf, articleUrl, ROUND_SEC } from "./core.js";
import { D1Store } from "./store.js";

// 這個 isolate 被呼叫了幾次（cron、網頁、Ticker.run 都算）：child 的 log 帶著它，tick 用它判斷 isolate 是不是剛起來
// （core.js 的 YOUNG_INVOCATIONS）。
let invocations = 0;

export class Ticker extends WorkerEntrypoint {
  // first：fanOut 的第一次呼叫（cron 的第一個 child）。只看 true。
  // lease：{ token, careful }，parent 拿到的 lease 的 until 和要不要用小心模式（core.js tick）。
  // 沒有 token ＝舊版的 parent（child 自己拿 lease 的版本）：不做，回 skipped（那個 parent 就停；runTick）。
  // tick 丟錯（例如 D1 呼叫失敗）由 runTick 接住、回 { error }：RPC 失敗只會是 child 被中止。
  async run(cpuBudgetMs, first, lease) {
    const invocation = ++invocations;
    const s = await runTick({
      fetch,
      cpuBudgetMs,
      first: first === true,
      invocation,
      lease: lease?.token,
      careful: lease?.careful === true,
      jpttKey: this.env.JPTT_KEY,
      store: new D1Store(this.env.DB, (m) => console.log(m)),
      log: (m) => console.log(m),
    });
    // 暖機（cron 的第一個 child 落在剛起來的 isolate）也記一行，數得到有幾次。
    if (s.tasks || s.warmup) console.log(childLog(s, invocation));
    return s;
  }

  // 一分鐘的後半（core.js relayHalf）：lease ＝ { token, careful, t0 }。回傳 { results, careful, stop }（cron 的 log 和放 lease 用）。
  // 自己記一行「relay：」（本機的 telemetry 工具靠它把這個 invocation 排除在 child 之外）。
  async relay(lease) {
    invocations++;
    const m = await relayHalf({ ...lease, run: (budget, first, l) => this.env.TICKER.run(budget, first, l) });
    console.log(`relay：${calls(m.results)}`);
    return m;
  }
}

export default {
  async scheduled(_event, env, ctx) {
    invocations++;
    ctx.waitUntil(
      cronMinute({
        store: new D1Store(env.DB),
        run: (budget, first, lease) => env.TICKER.run(budget, first, lease),
        relay: (lease) => env.TICKER.relay(lease),
      }).then((m) => console.log(cronLog(m))),
    );
  },

  async fetch(request, env) {
    invocations++;
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    const store = new D1Store(env.DB);
    if (url.pathname === "/api/headlines") {
      const want = url.searchParams.get("boards");
      const set = want ? new Set(want.split(",").map((b) => b.trim().toLowerCase())) : null;
      const [all, retired] = await Promise.all([store.headlines(), store.retired()]);
      return json({ boards: all.filter((h) => !set || set.has(h.board.toLowerCase())).map(publicBoard), retired });
    }
    if (url.pathname === "/api/review") return json(await store.latestReview());
    if (url.pathname === "/api/status") {
      const job = await store.loadJob();
      return json(job && statusOf(job), 200, "no-store");
    }
    if (url.pathname === "/") {
      const [boards, job] = await Promise.all([store.headlines(), store.loadJob()]);
      // 沒有頭條的板不顯示。
      return new Response(renderPage(boards.filter((h) => h.items.length), job), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" },
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};

// 為什麼停（fanOut 最後一個結果）。
function why(rs) {
  const last = rs.at(-1) ?? {};
  return last.died
    ? `被中止 ${last.error}`
    : last.error
      ? `錯誤 ${last.error}`
      : last.skipped
        ? "skipped"
        : last.lost
          ? "lease 被拿走"
          : last.idle
            ? "idle"
            : last.finished
              ? "finished"
              : last.retry
                ? "retry"
                : "上限";
}

// relay 的一行 log：「relay：N 次 child（為什麼停），M 個 task、K 個 ptt.cc 請求」。
function calls(rs) {
  const sum = (k) => rs.reduce((n, r) => n + (r[k] ?? 0), 0);
  return `${rs.length} 次 child（${why(rs)}），${sum("tasks")} 個 task、${sum("fetches")} 個 ptt.cc 請求`;
}

// cron 的一行 log（每分鐘一行，「cron：」開頭；本機的 telemetry 工具數這一行）。數字是整分鐘的（parent 和 relay 叫的
// child 合起來）；relay 叫了其中幾次、relay 失敗、等 lease 等了多久另外寫。
function cronLog(m) {
  const waited = m.waited >= 1000 ? `，等 lease ${Math.round(m.waited / 1000)} 秒` : "";
  if (m.status !== "got") return `cron：0 次 child（${m.status === "idle" ? "idle" : "lease 被占用"}${waited}）`;
  const rs = m.results;
  const last = rs.at(-1) ?? {};
  const sum = (k) => rs.reduce((n, r) => n + (r[k] ?? 0), 0);
  const died = rs.filter((r) => r.died).length;
  const relay = m.relayError != null ? `，relay 失敗 ${m.relayError}` : m.relayCalls ? `，relay 叫了其中 ${m.relayCalls} 次` : "";
  return (
    `cron：${rs.length} 次 child（${why(rs)}${rs[0]?.warmup ? "，第一個只暖機" : ""}${m.interrupted ? "，接手被中止的上一分鐘" : ""}` +
    `${died ? `，${died} 個被中止` : ""}${relay}${waited}），${sum("tasks")} 個 task、${sum("fetches")} 個 ptt.cc 請求、${sum("storeCalls")} 次 D1，` +
    `估計 CPU ${rs.map((r) => r.cpuEst ?? "-").join("/")} ms，剩 ${last.left ?? "-"} 個 task`
  );
}

const json = (v, status = 200, cache = "public, max-age=60") =>
  new Response(JSON.stringify(v), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": cache,
    },
  });

function publicBoard(h) {
  return {
    board: h.board,
    // PTT 的看板標題，照 hotboards.html 的原樣（開頭的 ◎ 和 [分類] 由 App 處理）；沒抓過 ⇒ null。
    title: h.title ?? null,
    nuser: h.nuser,
    size: h.size,
    // 剛加入名單、還沒處理過的板 ⇒ null。
    updated: h.updated == null ? null : new Date(h.updated * 1000).toISOString(),
    items: h.items.map((i) => ({
      rank: i.rank,
      aid: i.aid,
      url: articleUrl(h.board, i.file),
      title: i.title,
      author: i.author,
      createdAt: new Date(i.posted * 1000).toISOString(),
      nrec: i.nrec,
      push: i.push,
      boo: i.boo,
      arrow: i.arrow,
      numerator: i.num,
      score: Number(i.score.toPrecision(4)),
      detailed: i.detailed,
      cached: !!i.cached,
      picture: i.picture ?? null,
    })),
  };
}

function statusOf(job) {
  return {
    round: new Date(job.slot * 1000).toISOString(),
    now: new Date(job.now * 1000).toISOString(),
    startedAt: new Date(job.startedAt).toISOString(),
    finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
    boards: Object.keys(job.boards).length,
    fetches: job.fetches,
    tasksDone: job.done,
    tasksLeft: job.queue.length,
    next: job.queue.slice(0, 3),
    errors: job.errors.slice(-10),
  };
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function ageText(now, posted) {
  const h = (now - posted) / 3600;
  return h < 1 ? `${Math.round(h * 60)} 分` : `${h.toFixed(1)} 時`;
}

// 分數跨好幾個數量級（大板爆文上百、24 小時前的文章不到 1）：三位有效數字，大數不留小數。
function fmtNum(x) {
  if (!Number.isFinite(x)) return "—";
  return Math.abs(x) >= 100 ? String(Math.round(x)) : String(Number(x.toPrecision(3)));
}

function renderPage(boards, job) {
  const now = Date.now() / 1000;
  const status = job
    ? job.finishedAt
      ? `本輪 ${fmtTime(job.now)} 完成，下一輪約 ${fmtTime(job.slot + ROUND_SEC)}`
      : `本輪 ${fmtTime(job.now)} 進行中，剩 ${job.queue.length} 個步驟`
    : "還沒跑過";
  const nav = boards.map((h) => `<a href="#${esc(h.board)}">${esc(h.board)}</a>`).join(" ");
  const sections = boards
    .map(
      (h) => `<section id="${esc(h.board)}">
<h2>${esc(h.board)} <small>人氣 ${h.nuser}・${h.items.length}/${h.size} 篇</small></h2>
<ol>${h.items
        .map(
          (i) => `<li><span class="n">${i.detailed ? `${i.push}推 ${i.boo}噓 ${i.arrow}→` : `${i.nrec >= 100 ? "爆" : i.nrec} 分`}</span>
<a href="${esc(articleUrl(h.board, i.file))}">${esc(i.title)}</a>
<span class="m">${esc(i.author)}・${ageText(now, i.posted)}前・<span class="s" title="分子 ${fmtNum(i.num)}，本輪開始時的分數">分數 ${fmtNum(i.score)}</span>${i.cached ? "・快取" : ""}</span></li>`,
        )
        .join("")}</ol></section>`,
    )
    .join("\n");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PTT 看板頭條</title>
<style>
:root{--bg:#fff;--fg:#1b1b1b;--muted:#6b6b6b;--line:#e3e3e3;--link:#0b57d0}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#e8e8e8;--muted:#9a9a9a;--line:#2c2c2c;--link:#8ab4f8}}
body{margin:0 auto;max-width:860px;padding:0 16px 48px;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
header p{color:var(--muted);margin:4px 0}nav{line-height:1.9;word-spacing:6px}
h2{font-size:18px;margin:28px 0 6px;border-bottom:1px solid var(--line);padding-bottom:4px}
h2 small{color:var(--muted);font-weight:normal;font-size:13px}
ol{margin:0;padding-left:28px}li{margin:4px 0}
.n{display:inline-block;min-width:8.5em;color:var(--muted);font-variant-numeric:tabular-nums;font-size:13px}
.m{color:var(--muted);font-size:12px;margin-left:6px}.s{font-variant-numeric:tabular-nums}
</style></head><body>
<header><h1>PTT 看板頭條</h1><p>${esc(status)}</p><nav>${nav}</nav></header>
${sections || "<p>還沒有頭條。</p>"}
</body></html>`;
}

function fmtTime(sec) {
  return new Date(sec * 1000).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
