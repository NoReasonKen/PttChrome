// PTT 看板頭條的 Cloudflare Worker 殼。邏輯在 core.js，D1 存取在 store.js。
//
// - scheduled：每分鐘一次，推進目前這一輪（一輪約 15–20 分鐘、每 30 分鐘開新一輪）。
// - fetch（唯讀、公開）：
//     GET /                      網頁版頭條
//     GET /api/headlines?boards=Stock,C_Chat   JSON（boards 不分大小寫，省略＝全部）
//     GET /api/status            本輪進度
import { tick, articleUrl, ROUND_SEC } from "./core.js";
import { D1Store } from "./store.js";

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      tick({ fetch, store: new D1Store(env.DB), log: (m) => console.log(m) }).then((r) => {
        if (r.fetches !== undefined) console.log(`tick：${r.fetches} 個 ptt.cc 請求（${Math.round(r.bytes / 1000)} KB）、${r.storeCalls} 次 D1，剩 ${r.job.queue.length} 個 task`);
      }),
    );
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    const store = new D1Store(env.DB);
    if (url.pathname === "/api/headlines") {
      const want = url.searchParams.get("boards");
      const set = want ? new Set(want.split(",").map((b) => b.trim().toLowerCase())) : null;
      const boards = (await store.headlines()).filter((h) => !set || set.has(h.board.toLowerCase()));
      return json({ boards: boards.map(publicBoard) });
    }
    if (url.pathname === "/api/status") {
      const job = await store.loadJob();
      return json(job && statusOf(job), 200, "no-store");
    }
    if (url.pathname === "/") {
      const [boards, job] = await Promise.all([store.headlines(), store.loadJob()]);
      return new Response(renderPage(boards, job), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" },
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};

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
    nuser: h.nuser,
    size: h.size,
    updated: new Date(h.updated * 1000).toISOString(),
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
<span class="m">${esc(i.author)}・${ageText(now, i.posted)}前${i.cached ? "・快取" : ""}</span></li>`,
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
.m{color:var(--muted);font-size:12px;margin-left:6px}
</style></head><body>
<header><h1>PTT 看板頭條</h1><p>${esc(status)}</p><nav>${nav}</nav></header>
${sections || "<p>還沒有頭條。</p>"}
</body></html>`;
}

function fmtTime(sec) {
  return new Date(sec * 1000).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
