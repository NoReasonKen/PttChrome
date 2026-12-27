// Worker 殼（src/index.js）：用本機 D1 跑 Ticker.run 和公開的 API，確認每輪紀錄和 JPTT 的金鑰都不會外流。
import { describe, test, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { JPTT_EVERY_SEC } from "../src/core.js";
import { D1Store } from "../src/store.js";
import { coverStory, file, articleHtml, previewHtml } from "./fixtures.js";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class {
    constructor(ctx, env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const KEY = "sEcReT-key-123";
let mf;
let db;
beforeAll(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: { DB: "test" } }));
  db = await mf.getD1Database("DB");
  const sql = readFileSync(new URL("../schema.sql", import.meta.url), "utf8").replace(/^--.*$/gm, "");
  for (const s of sql.split(";").map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
}, 60_000);
afterAll(() => mf?.dispose());
afterEach(() => vi.restoreAllMocks());

describe("Worker 殼", () => {
  test("Ticker.run 把 env.JPTT_KEY 交給 JPTT 的請求；金鑰不在 log、D1、API；API 讀不到每輪紀錄", async () => {
    const { default: worker, Ticker } = await import("../src/index.js");
    const env = { DB: db, JPTT_KEY: KEY };
    const now = Math.floor(Date.now() / 1000);
    // 整點的一輪才抓 JPTT。
    const slot = Math.floor(now / JPTT_EVERY_SEC) * JPTT_EVERY_SEC;
    const lease = Date.now() + 90_000;
    const posted = now - 3600;
    await db.prepare("UPDATE lease SET until = ?1 WHERE id = 1").bind(lease).run();
    await new D1Store(db).commit([
      { type: "seen", board: "Stock", page: 1, round: slot, rows: [{ file: file(posted), title: "頭條文章", author: "someone", posted, nrec: 30 }, { file: file(posted - 60, "DEF"), title: "只在紀錄裡的候選", author: "someone", posted: posted - 60, nrec: 5 }] },
      { type: "job", job: { slot, now, startedAt: Date.now(), queue: [{ t: "finish", b: "Stock", n: 2 }, { t: "publish" }], boards: { Stock: { nuser: 100, size: 1, s: 0 } }, fetches: 1, done: 99, errors: [] } },
    ]);
    const logs = [];
    vi.spyOn(console, "log").mockImplementation((m) => logs.push(m));
    const sent = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => (sent.push([String(u), init.headers]), Response.json(coverStory({ Stock: 2 }))));
    const ticker = new Ticker({}, env);
    let s;
    for (let i = 0; i < 5 && !s?.finished; i++) s = await ticker.run(3.6, false, { token: lease, careful: false });
    expect(s.finished).toBe(true);
    expect(sent).toEqual([["https://api.jpttapp.com/apiv1/coverStory?boards=stock&androidAppVersion=315", { key: KEY }]]);

    const all = async (t) => JSON.stringify((await db.prepare(`SELECT * FROM ${t}`).all()).results);
    expect(await all("history")).toContain("只在紀錄裡的候選");
    expect(await all("history_jptt")).toContain("Stock 的第 2 篇");
    for (const t of ["job", "headline", "history", "history_jptt", "seen", "detail_board", "lease", "popularity"]) expect(await all(t)).not.toContain(KEY);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(KEY);

    const get = async (path) => {
      const r = await worker.fetch(new Request(`https://worker.example${path}`), env);
      return [r.status, await r.text()];
    };
    for (const path of ["/", "/api/headlines", "/api/status"]) {
      const [status, body] = await get(path);
      expect(status).toBe(200);
      expect(body).not.toContain(KEY);
      expect(body).not.toContain("只在紀錄裡的候選");
      expect(body).not.toContain("Stock 的第 2 篇");
    }
    expect((await get("/api/headlines"))[1]).toContain("頭條文章");
    for (const path of ["/api/history", "/api/history_jptt", "/history"]) expect((await get(path))[0]).toBe(404);
  }, 60_000);

  test("/api/headlines 帶 PTT 的看板標題（照 PTT 的原樣）和每篇的圖片網址（沒有 ⇒ null）", async () => {
    const { default: worker } = await import("../src/index.js");
    const posted = 1_800_000_000;
    const item = (rank, extra) => ({ file: file(posted, `00${rank}`), aid: "a", title: "t", author: "x", posted, nrec: 1, push: null, boo: null, arrow: null, num: 1, detailed: false, score: 1, rank, ...extra });
    await new D1Store(db).commit([
      { type: "headline", board: "Pic", nuser: 100, size: 2, cls: "綜合", title: "◎[股板] 範例", round: posted, updated: posted, items: [item(1, { picture: "https://i.imgur.com/a.jpg" }), item(2)] },
      { type: "headline", board: "NoTitle", nuser: 90, size: 1, round: posted, updated: posted, items: [] },
    ]);
    const r = await worker.fetch(new Request("https://worker.example/api/headlines?boards=Pic,NoTitle"), { DB: db });
    const { boards } = await r.json();
    expect(boards.map((b) => [b.board, b.title])).toEqual([["Pic", "◎[股板] 範例"], ["NoTitle", null]]);
    expect(boards[0].items.map((i) => i.picture)).toEqual(["https://i.imgur.com/a.jpg", null]);
  });

  test("連到的網頁的圖片：Ticker 讀到的在 API 的 picture；連結和試過幾次不外流；讀其他網站的請求不帶 cookie", async () => {
    const { default: worker, Ticker } = await import("../src/index.js");
    const env = { DB: db };
    const now = Math.floor(Date.now() / 1000);
    const slot = Math.floor(now / 1800) * 1800;
    const lease = Date.now() + 90_000;
    const [a, b] = [file(now - 3600), file(now - 3700, "DEF")];
    const row = (f, title) => ({ file: f, title, author: "someone", posted: Number(f.slice(2, 12)), nrec: 30 });
    await db.prepare("UPDATE lease SET until = ?1 WHERE id = 1").bind(lease).run();
    await new D1Store(db).commit([
      { type: "seen", board: "News", page: 1, round: slot, rows: [row(a, "有圖"), row(b, "失敗")] },
      { type: "job", job: { slot, now, startedAt: Date.now(), queue: [{ t: "detail", b: "News", f: a }, { t: "detail", b: "News", f: b }, { t: "finish", b: "News", n: 2 }, { t: "publish" }], boards: { News: { nuser: 100, size: 2, s: 0 } }, fetches: 0, done: 99, errors: [] } },
    ]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const other = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      const url = String(u);
      if (url.startsWith("https://www.ptt.cc/")) return new Response(articleHtml({ push: 9, body: [url.includes(a) ? "https://news.example.com/ok" : "https://news.example.org/busy"] }));
      other.push(init.headers);
      return url.endsWith("/ok") ? new Response(previewHtml("/a.jpg"), { headers: { "content-type": "text/html" } }) : new Response("", { status: 503 });
    });
    const ticker = new Ticker({}, env);
    let s;
    for (let i = 0; i < 9 && !s?.finished; i++) s = await ticker.run(3.6, false, { token: lease, careful: false });
    expect(s.finished).toBe(true);
    expect(other).toHaveLength(2);
    for (const h of other) expect(Object.keys(h).sort()).toEqual(["accept", "user-agent"]);
    const text = await (await worker.fetch(new Request("https://worker.example/api/headlines?boards=News"), env)).text();
    expect(JSON.parse(text).boards[0].items.map((i) => [i.title, i.picture])).toEqual([["有圖", "https://news.example.com/a.jpg"], ["失敗", null]]);
    expect(text).not.toContain("example.org");
  }, 60_000);
});
