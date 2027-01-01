#!/usr/bin/env node
// 頭條的預覽圖要開其他網頁來找（src/news.js）。這支統計那些紀錄（history 的 p，src/core.js lookupsOf），只讀不寫，回答：
//   1. 一篇文章開到第幾頁才有圖，內文、推文、引文分開；多少頁白開。
//   2. 哪些網站常常沒有圖、失敗（原因），各花多久、讀多少。
//   3. 一篇最多開 N 頁的話，會少掉幾篇的圖、省下幾頁。
//   4. 每一輪開了幾頁、用了幾個 child、頭條晚了多久、還有幾篇沒開完。
//
//   node scripts/lookup-stats.mjs [--from 2026-12-28T00:00Z] [--to …] [--hours 24] [--file rows.json] [--json]
//
// 時間沒寫時區 ⇒ 本機時區；沒有 --from ⇒ --to（沒有 ⇒ 現在）之前的 --hours 小時。
// 在 proxy/ptt-headlines-worker/ 執行，憑證用 `wrangler login` 存的；一次查 6 小時。
// --file：不連線，讀存好的列（[{ round, board, p }, …]）。--json：印統計的原始數字。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const AREAS = { 1: "內文", 2: "推文", 3: "引文" };
const FOUND = 1;
const FAILED = -1;

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const sorted = (xs) => [...xs].sort((a, b) => a - b);
const quantile = (xs, q) => {
  const s = sorted(xs);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : 0;
};
const median = (xs) => {
  const s = sorted(xs);
  const mid = s.length >> 1;
  return s.length ? (s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2) : 0;
};
const count = (o, k) => (o[k] = (o[k] ?? 0) + 1);

// rows：[{ round, board, p }, …]，p 是 lookupsOf 的物件（那板那輪沒有開 ⇒ null）。
export function lookupStats(rows) {
  const all = [...rows].sort((a, b) => a.round - b.round);
  const articles = new Map();
  const sites = new Map();
  const rounds = new Map();
  const areas = Object.fromEntries(Object.keys(AREAS).map((a) => [a, { pages: 0, found: 0 }]));
  const attempts = {};
  const delays = [];
  for (const { round, board, p } of all) {
    if (!rounds.has(round)) rounds.set(round, { round, boards: 0, pages: 0, reused: 0, runs: 0, ms: 0, left: 0 });
    if (!p) continue;
    const r = rounds.get(round);
    r.boards++;
    r.runs += p.runs;
    r.ms += p.ms;
    r.left += p.left;
    if (p.runs) delays.push(p.ms);
    for (const [file, url, area, state, why, attempt, ms, kb, host] of p.l) {
      const key = `${board}/${file}`;
      if (!articles.has(key)) articles.set(key, { urls: new Set(), opened: 0, foundAt: null, before: 0, perUrl: [] });
      const a = articles.get(key);
      a.urls.add(url);
      // 這是這篇的第幾頁（重試的還是原來那一頁）。
      const at = [...a.urls].indexOf(url) + 1;
      a.perUrl.push(at);
      if (state === FOUND && a.foundAt === null) Object.assign(a, { foundAt: at, area, before: a.opened });
      if (state !== FOUND) a.opened++;
      areas[area].pages++;
      if (state === FOUND) areas[area].found++;
      if (ms === undefined) {
        r.reused++;
        continue;
      }
      r.pages++;
      const t = (attempts[attempt] ??= { lookups: 0, answered: 0, found: 0 });
      t.lookups++;
      if (state !== FAILED) t.answered++;
      if (state === FOUND) t.found++;
      const asked = new URL(url).hostname;
      const site = host ? `${asked} → ${host}` : asked;
      if (!sites.has(site)) sites.set(site, { site, lookups: 0, found: 0, none: 0, failed: 0, why: {}, ms: [], kb: [] });
      const s = sites.get(site);
      s.lookups++;
      s[state === FOUND ? "found" : state === FAILED ? "failed" : "none"]++;
      if (state !== FOUND) count(s.why, why);
      s.ms.push(ms);
      s.kb.push(kb);
    }
  }
  const list = [...articles.values()];
  const withPicture = list.filter((a) => a.foundAt !== null);
  const foundAt = { all: {}, ...Object.fromEntries(Object.keys(AREAS).map((a) => [a, {}])) };
  for (const a of withPicture) {
    count(foundAt.all, a.foundAt);
    count(foundAt[a.area], a.foundAt);
  }
  const deepest = Math.max(0, ...list.map((a) => a.urls.size));
  return {
    articles: { total: list.length, found: withPicture.length, never: list.length - withPicture.length },
    foundAt,
    wasted: { beforeFound: sum(withPicture.map((a) => a.before)), neverFound: sum(list.filter((a) => a.foundAt === null).map((a) => a.opened)) },
    areas,
    attempts,
    sites: [...sites.values()]
      .map((s) => ({ ...s, ms: median(s.ms), kb: median(s.kb) }))
      .sort((a, b) => b.lookups - a.lookups || (a.site < b.site ? -1 : 1)),
    caps: Array.from({ length: deepest }, (_, i) => i + 1).map((n) => ({
      n,
      lost: withPicture.filter((a) => a.foundAt > n).length,
      saved: sum(list.map((a) => a.perUrl.filter((at) => at > n).length)),
    })),
    rounds: [...rounds.values()],
    delay: { boards: delays.length, median: median(delays), p90: quantile(delays, 0.9), max: Math.max(0, ...delays) },
  };
}

const pct = (n, of) => (of ? `${Math.round((100 * n) / of)}%` : "–");
const list = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join("、") || "無";
const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
const table = (head, rows) => {
  // 中文字佔兩格。
  const wide = (s) => [...String(s)].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
  const widths = head.map((_, i) => Math.max(...[head, ...rows].map((r) => wide(r[i]))));
  return [head, ...rows].map((r) => r.map((v, i) => String(v) + " ".repeat(widths[i] - wide(v))).join("  ").trimEnd()).join("\n");
};

export function report(s) {
  const { rounds, articles } = s;
  const busy = rounds.filter((r) => r.pages + r.reused);
  const per = (k) => busy.map((r) => r[k]);
  const stat = (k) => `中位數 ${median(per(k))}、最多 ${Math.max(0, ...per(k))}`;
  const pages = sum(rounds.map((r) => r.pages));
  return [
    `${rounds.length} 輪（有開網頁的 ${busy.length} 輪），${articles.total} 篇文章，開了 ${pages} 頁${rounds.length ? `，${new Date(rounds[0].round * 1000).toISOString()} – ${new Date(rounds.at(-1).round * 1000).toISOString()}` : ""}`,
    "",
    "1. 開到第幾頁才有圖",
    `有圖 ${articles.found} 篇（${pct(articles.found, articles.total)}），都沒有 ${articles.never} 篇`,
    table(["圖在哪一區", "第幾頁 → 篇數"], [["全部", list(s.foundAt.all)], ...Object.entries(AREAS).map(([a, name]) => [name, list(s.foundAt[a])])]),
    `沒有圖的頁：${s.wasted.beforeFound} 頁之後找到了，${s.wasted.neverFound} 頁最後也沒有`,
    table(["區", "頁數", "有圖"], Object.entries(AREAS).map(([a, name]) => [name, s.areas[a].pages, `${s.areas[a].found}（${pct(s.areas[a].found, s.areas[a].pages)}）`])),
    table(["第幾次試", "頁數", "有回應", "有圖"], Object.entries(s.attempts).map(([n, a]) => [n, a.lookups, pct(a.answered, a.lookups), pct(a.found, a.lookups)])),
    "",
    "2. 各網站（問的 → 最後的）",
    table(
      ["網站", "頁數", "有圖", "沒有圖", "失敗", "中位數 ms", "中位數 KB", "沒有圖和失敗的原因"],
      s.sites.map((x) => [x.site, x.lookups, pct(x.found, x.lookups), pct(x.none, x.lookups), pct(x.failed, x.lookups), Math.round(x.ms), Math.round(x.kb), list(x.why)]),
    ),
    "",
    "3. 一篇最多開 N 頁",
    table(["N", "少掉圖的文章", "省下的頁數"], s.caps.map((c) => [c.n, `${c.lost}（${pct(c.lost, articles.found)}）`, c.saved])),
    "",
    "4. 每輪的成本（有開網頁的輪次）",
    `開的頁數：${stat("pages")}；沿用同一輪別篇結果的：${stat("reused")}；child：${stat("runs")}`,
    `頭條因此晚多久：一板中位數 ${seconds(s.delay.median)}、第 90 百分位 ${seconds(s.delay.p90)}、最多 ${seconds(s.delay.max)}（${s.delay.boards} 板次）；一輪合計中位數 ${seconds(median(per("ms")))}、最多 ${seconds(Math.max(0, ...per("ms")))}`,
    `寫頭條時還有連結沒開過的文章：${stat("left")}`,
  ].join("\n");
}

const CHUNK_SEC = 6 * 3600;

function readRemote(from, to) {
  const rows = [];
  for (let at = from; at < to; at += CHUNK_SEC) {
    const sql = `SELECT round, board, json_extract(v, '$.p') AS p FROM history WHERE round >= ${at} AND round < ${Math.min(to, at + CHUNK_SEC)}`;
    const out = execFileSync("npx", ["wrangler", "d1", "execute", "ptt-headlines", "--remote", "--json", "--command", sql], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    });
    rows.push(...JSON.parse(out)[0].results);
  }
  return rows;
}

function main() {
  const { values: o } = parseArgs({
    options: { from: { type: "string" }, to: { type: "string" }, hours: { type: "string", default: "24" }, file: { type: "string" }, json: { type: "boolean" } },
  });
  const time = (s) => {
    const t = Date.parse(s);
    if (!Number.isFinite(t)) throw new Error(`看不懂的時間：${s}`);
    return Math.floor(t / 1000);
  };
  const to = o.to ? time(o.to) : Math.floor(Date.now() / 1000) + 1;
  const from = o.from ? time(o.from) : to - Number(o.hours) * 3600;
  if (!(from < to)) throw new Error("--from 要早於 --to，--hours 要大於 0");
  const rows = (o.file ? JSON.parse(readFileSync(o.file, "utf8")) : readRemote(from, to))
    .map((r) => ({ ...r, p: typeof r.p === "string" ? JSON.parse(r.p) : r.p }))
    .filter((r) => !o.file || ((!o.from || r.round >= from) && (!o.to || r.round < to)));
  const stats = lookupStats(rows);
  console.log(o.json ? JSON.stringify(stats, null, 2) : report(stats));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
