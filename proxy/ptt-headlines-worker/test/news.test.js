// 連到的網頁的預覽圖（src/news.js）：在頁面 bytes 裡找圖、一個 news task 的讀取。都是假的網頁，不連外面。
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { findPreview, lookupPictures, publicUrl, PAGE_CAP, NEWS_MS, SITE_GAP_MS, MAX_REDIRECTS, PAGE_MS, STEP_REQUESTS, STEP_BYTES } from "../src/news.js";

const enc = (s) => new TextEncoder().encode(s);
const PAGE = "https://news.example.com/a/1";
const IMG = "https://cdn.example.com/1.jpg";
const meta = (name, content, attr = "property") => `<meta ${attr}="${name}" content="${content}" />`;
const html = (...head) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>標題</title>${head.join("\n")}</head><body><p>內文</p></body></html>`;

describe("網頁的預覽圖：findPreview（頁面的 bytes）", () => {
  const find = (...head) => findPreview(enc(html(...head)), PAGE);

  test("og:image；沒有就 twitter:image；都沒有 ⇒ null", () => {
    expect(find(meta("og:image", IMG))).toBe(IMG);
    expect(find(meta("twitter:image", IMG, "name"))).toBe(IMG);
    expect(find(meta("twitter:image:src", IMG, "name"))).toBe(IMG);
    expect(find(meta("twitter:image", "https://cdn.example.com/t.jpg", "name"), meta("og:image", IMG))).toBe(IMG);
    expect(find(meta("og:title", "x"))).toBeNull();
    expect(findPreview(enc(""), PAGE)).toBeNull();
  });

  test("標籤的各種寫法：屬性順序、單引號、沒有引號、換行、大寫、name 代替 property", () => {
    for (const tag of [
      `<meta content="${IMG}" property="og:image">`,
      `<meta property='og:image' content='${IMG}'>`,
      `<meta property=og:image content=${IMG}>`,
      `<meta\n  data-rh="true"\n  property = "og:image"\n  content = "${IMG}"\n/>`,
      `<META PROPERTY="og:image" CONTENT="${IMG}">`,
      `<meta name="og:image" content="${IMG}">`,
    ])
      expect(find(tag), tag).toBe(IMG);
  });

  test("只認 meta 標籤，不認 og:image:width 這類、內文或 script 裡的字", () => {
    expect(find(meta("og:image:width", "1200"), meta("og:image:alt", IMG))).toBeNull();
    expect(find(`<script>var a = {"og:image":"https://x.example.com/no.jpg"}</script>`, meta("og:image", IMG))).toBe(IMG);
    expect(find(`<link rel="og:image" content="https://x.example.com/no.jpg">`)).toBeNull();
  });

  test("亂寫的 entity 不會讓整頁失敗", () => {
    expect(find(meta("og:image", "https://cdn.example.com/&#x110000;&#99999999999;.jpg"), meta("twitter:image", IMG, "name"))).not.toBeNull();
  });

  test("空的內容略過，往下找", () => {
    expect(find(meta("og:image", ""), meta("og:image", "  "), meta("og:image", IMG))).toBe(IMG);
  });

  test("相對網址依頁面網址解開，HTML entity 解回來，中文變成 percent-encoding", () => {
    expect(find(meta("og:image", "/img/1.jpg"))).toBe("https://news.example.com/img/1.jpg");
    expect(find(meta("og:image", "//cdn.example.com/1.jpg"))).toBe(IMG);
    expect(find(meta("og:image", "2.jpg"))).toBe("https://news.example.com/a/2.jpg");
    expect(find(meta("og:image", `${IMG}?w=1&amp;h=2&#x26;q=3`))).toBe(`${IMG}?w=1&h=2&q=3`);
    expect(find(meta("og:image", "/圖.jpg"))).toBe("https://news.example.com/%E5%9C%96.jpg");
  });

  test("有 https 的就用 https 的：secure_url 或 twitter:image；都只有 http 就用 og:image", () => {
    const http = "http://cdn.example.com/1.jpg";
    expect(find(meta("og:image", http), meta("og:image:secure_url", IMG))).toBe(IMG);
    expect(find(meta("og:image", http), meta("twitter:image", IMG, "name"))).toBe(IMG);
    expect(find(meta("twitter:image", "http://cdn.example.com/t.jpg", "name"), meta("og:image", http))).toBe(http);
  });

  test("不能用的網址略過：不是 http(s)、太長、手機不該連的主機", () => {
    const long = (n) => `https://cdn.example.com/${"a".repeat(n - "https://cdn.example.com/".length)}`;
    for (const u of ["data:image/png;base64,AAAA", "javascript:alert(1)", "http://192.168.0.1/a.jpg", "https://localhost/a.jpg", "https://", long(301)])
      expect(find(meta("og:image", u)), u.slice(0, 40)).toBeNull();
    expect(find(meta("og:image", long(301)), meta("og:image", IMG))).toBe(IMG);
    expect(find(meta("og:image", long(300)))).toHaveLength(300);
  });

  test("Big5 的頁面、標籤放在 </head> 之後的頁面也找得到", () => {
    const big5 = Uint8Array.from([0xa4, 0xa4, 0xa4, 0xe5, 0xb3, 0x5c, 0xa5, 0x5c]); // 中文許功（第二個 byte 是反斜線）
    const page = Buffer.concat([enc("<html><head><title>"), big5, enc("</title>"), enc('<meta property="og:title" content="'), big5, enc('">'), enc(meta("og:image", IMG))]);
    expect(findPreview(page, PAGE)).toBe(IMG);
    expect(findPreview(enc(`<html><head></head><body>${meta("og:image", IMG)}</body></html>`), PAGE)).toBe(IMG);
  });

  test("subarray（不從 buffer 開頭）也要對；標籤被切斷 ⇒ 不算", () => {
    const bytes = enc(html(meta("og:image", IMG)));
    const padded = new Uint8Array(bytes.length + 7);
    padded.set(bytes, 7);
    expect(findPreview(padded.subarray(7), PAGE)).toBe(IMG);
    expect(findPreview(enc(`<head><meta property="og:image" content="https://cdn.example.com/1.j`), PAGE)).toBeNull();
  });

  test("塞滿 og:image 字樣的頁面只看前面一些，不會一直算下去", () => {
    const t = performance.now();
    expect(findPreview(enc("og:image ".repeat(28_000) + meta("og:image", IMG)), PAGE)).toBeNull();
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe("可以連的網址：publicUrl", () => {
  test("公開的 http(s) 網址照用（不帶 #…）", () => {
    expect(publicUrl("https://news.example.com/a?b=1#c")?.href).toBe("https://news.example.com/a?b=1");
    expect(publicUrl("http://example.com:80/")?.href).toBe("http://example.com/");
    expect(publicUrl("/x", "https://example.com/a/b")?.href).toBe("https://example.com/x");
  });

  test("拒絕 IP、本機和內部名稱、別的 port、帶帳密、不是 http(s)、ptt.cc", () => {
    for (const u of [
      "http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://10.0.0.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
      "http://localhost/", "http://localhost./", "http://a.localhost/", "http://printer.local/", "http://db.internal/", "http://db.internal./", "http://nas.home.arpa/", "http://intranet/",
      "https://example.com:8443/", "http://example.com:443/", "https://user:pw@example.com/", "https://user@example.com/",
      "ftp://example.com/", "javascript:alert(1)", "not a url",
      "https://www.ptt.cc/bbs/Stock/M.1.A.001.html", "https://ptt.cc/", "https://WWW.PTT.CC./",
    ])
      expect(publicUrl(u), u).toBeNull();
    expect(publicUrl("https://notptt.cc/")?.hostname).toBe("notptt.cc");
  });
});

// 假的其他網站，用假的計時器跑：routes 是 { 網址: 回應的函式或 HTML 字串 }；沒列的 ⇒ 404。sent：每個請求 [開始後幾毫秒, 網址]。
describe("讀連到的網頁：lookupPictures", () => {
  const T = 1_800_000_000_000;
  let sent;
  let inits;
  beforeEach(() => {
    vi.useFakeTimers({ now: T });
    // AbortSignal.timeout 不受假計時器控制，換成照假時間的。
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms);
      return c.signal;
    });
    sent = [];
    inits = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const wait = (ms, signal) =>
    new Promise((ok, no) => {
      setTimeout(ok, ms);
      signal?.addEventListener("abort", () => no(signal.reason));
    });
  const page = (body, init = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });
  const redirect = (location, status = 302) => new Response("moved", { status, headers: { location } });
  // 每個網址一篇文章。
  const run = async (urls, routes, opts) => {
    const r = await runArticles(urls.map((u) => [u]), routes, opts);
    return { ...r, results: r.results.map(([page]) => page) };
  };
  // 只看結果和最後的 host，不看時間和大小。
  const brief = (page) => page && Object.fromEntries(Object.entries(page).filter(([k]) => !["ms", "bytes"].includes(k)));
  const what = (r) => r.results.map(brief);
  const runArticles = async (articles, routes, { ms = 100, ...opts } = {}) => {
    const fetch = async (u, init) => {
      sent.push([Date.now() - T, String(u)]);
      inits.push(init);
      await wait(ms, init.signal);
      const r = routes[u];
      if (r === undefined) return new Response("nope", { status: 404 });
      return typeof r === "string" ? page(r) : r(init);
    };
    let out;
    const p = lookupPictures({ articles, fetch, ...opts }).then((r) => (out = { ...r, took: Date.now() - T }));
    await vi.runAllTimersAsync();
    await p;
    return out;
  };
  const withImg = (img = IMG) => html(meta("og:image", img));
  const A = "https://a.example.com/1";
  const B = "https://b.example.com/1";

  test("找到、讀到了但沒有圖、HTTP 錯誤、連不上：四種結果分得開", async () => {
    const r = await run([A, B, "https://c.example.com/", "https://d.example.com/"], {
      [A]: withImg(),
      [B]: html(),
      "https://d.example.com/": () => Promise.reject(new TypeError("Network connection lost.")),
    });
    expect(what(r)).toEqual([{ picture: IMG }, { why: "none" }, { error: "HTTP 404" }, { error: "Network connection lost." }]);
  });

  test("不同的網站同時讀；同一個網站的請求隔 SITE_GAP_MS", async () => {
    const r = await run([A, B, "https://a.example.com/2", "https://a.example.com/3"], { [A]: withImg(), [B]: withImg(), "https://a.example.com/2": withImg(), "https://a.example.com/3": withImg() });
    expect(sent).toEqual([[0, A], [0, B], [SITE_GAP_MS, "https://a.example.com/2"], [2 * SITE_GAP_MS, "https://a.example.com/3"]]);
    expect(SITE_GAP_MS).toBeGreaterThanOrEqual(1000);
    expect(r.results.every((x) => x.picture === IMG)).toBe(true);
    expect(r.took).toBe(2 * SITE_GAP_MS + 100);
  });

  test("上一個 child 剛讀過的網站（sites）也隔開；sites 記下這次的時間，過了間隔的不留", async () => {
    const sites = { "a.example.com": T - 300, "old.example.com": T - 60_000 };
    await run([A, B], { [A]: withImg(), [B]: withImg() }, { sites, ms: 10 });
    expect(sent).toEqual([[0, B], [SITE_GAP_MS - 300, A]]);
    expect(sites).toEqual({ "a.example.com": T + SITE_GAP_MS - 300, "b.example.com": T });
  });

  test("短網址：跟著轉址，相對圖片依最後的網址解開；最後的網站也算同一個網站，要隔開", async () => {
    const r = await run(["https://s.example.net/x", "https://t.example.net/y"], {
      "https://s.example.net/x": () => redirect(A),
      "https://t.example.net/y": () => redirect("https://a.example.com/2", 301),
      [A]: withImg("/p.jpg"),
      "https://a.example.com/2": withImg(),
    });
    expect(what(r)).toEqual([{ picture: "https://a.example.com/p.jpg", host: "a.example.com" }, { picture: IMG, host: "a.example.com" }]);
    expect(sent.slice(2)).toEqual([[100, A], [100 + SITE_GAP_MS, "https://a.example.com/2"]]);
    expect(r.requests).toBe(4);
  });

  test("相對的轉址；轉址太多次 ⇒ 失敗，請求數有上限", async () => {
    expect(what(await run([A], { [A]: () => redirect("/2"), "https://a.example.com/2": withImg() }))).toEqual([{ picture: IMG }]);
    sent = [];
    const loop = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`https://h${i}.example.com/`, () => redirect(`https://h${i + 1}.example.com/`)]));
    const r = await run(["https://h0.example.com/"], loop);
    expect(what(r)).toEqual([{ error: "too many redirects", host: `h${MAX_REDIRECTS}.example.com` }]);
    expect(sent).toHaveLength(MAX_REDIRECTS + 1);
  });

  test("不該連的網址不連，轉址過去的也不連：當作沒有圖，不必再試", async () => {
    const r = await run(["http://127.0.0.1/", "https://www.ptt.cc/bbs/Stock/M.1.A.001.html", A, B], { [A]: () => redirect("http://169.254.169.254/latest"), [B]: () => redirect("https://www.ptt.cc/") });
    expect(what(r)).toEqual(Array(4).fill({ why: "refused" }));
    expect(sent.map(([, u]) => u)).toEqual([A, B]);
  });

  test("請求不帶 cookie、帳密、referrer；自己處理轉址", async () => {
    await run([A], { [A]: withImg() });
    const { headers, redirect: mode, ...rest } = inits[0];
    expect(Object.keys(headers).sort()).toEqual(["accept", "user-agent"]);
    expect(mode).toBe("manual");
    expect(Object.keys(rest)).toEqual(["signal"]);
  });

  const hang = (init) => page(new ReadableStream({ start: (c) => (c.enqueue(enc("<html><head>")), init.signal.addEventListener("abort", () => c.error(init.signal.reason))) }));

  test("每一頁記下花多久、讀多少、轉到哪個網站", async () => {
    const body = html("x".repeat(3000));
    const r = await run([A, B], { [A]: () => redirect("https://b.example.com/2"), "https://b.example.com/2": body, [B]: () => new Response("", { status: 403 }) });
    // b 的第二個請求要跟第一個隔開，等的時間也算
    expect(r.results).toEqual([{ why: "none", ms: SITE_GAP_MS + 100, bytes: enc(body).length, host: "b.example.com" }, { error: "HTTP 403", ms: 100, bytes: 0 }]);
  });

  test("一篇很多連結：不限頁數，開到有圖為止", async () => {
    const urls = Array.from({ length: 12 }, (_, i) => `https://s${i}.example.com/`);
    const r = await runArticles([urls], Object.fromEntries(urls.map((u, i) => [u, i < 9 ? html() : withImg()])));
    expect(sent.map(([, u]) => u)).toEqual(urls.slice(0, 10));
    expect(r.results[0].map((x) => x.picture ?? x.why)).toEqual([...Array(9).fill("none"), IMG]);
  });

  test("已經知道結果的網址（known）不開：有圖就停、沒有圖和失敗的往下一個", async () => {
    const known = { [A]: { why: "none" }, [B]: { error: "timeout" }, "https://k.example.com/": { picture: IMG } };
    const r = await runArticles([[A, B, "https://c.example.com/"], ["https://k.example.com/", A]], { "https://c.example.com/": withImg("https://cdn.example.com/c.jpg") }, { known: (u) => known[u] });
    expect(sent.map(([, u]) => u)).toEqual(["https://c.example.com/"]);
    expect(r.results.map((read) => read.map(brief))).toEqual([
      [{ why: "none", reused: true }, { error: "timeout", reused: true }, { picture: "https://cdn.example.com/c.jpg" }],
      [{ picture: IMG, reused: true }],
    ]);
  });

  test("一篇好幾個連結：照順序一個一個讀，第一頁有圖就停；沒有圖和失敗的往下一個", async () => {
    const [C, D] = ["https://c.example.com/1", "https://d.example.com/1"];
    const r = await runArticles([[A, B, C, D], [D]], { [A]: html(), [C]: withImg(), [D]: withImg("https://cdn.example.com/d.jpg") });
    expect(r.results.map((read) => read.map(brief))).toEqual([[{ why: "none" }, { error: "HTTP 404" }, { picture: IMG }], [{ picture: "https://cdn.example.com/d.jpg" }]]);
    expect(sent).toEqual([[0, A], [0, D], [100, B], [200, C]]);
  });

  test("很慢的網站：一頁最多等 PAGE_MS，同一篇的下一個還有時間讀；全部加起來最多 NEWS_MS，其他文章的結果照樣有", async () => {
    const slow = (init) => wait(60_000, init.signal);
    const E = "https://e.example.com/1";
    const r = await runArticles([[A], [B, A], ["https://c.example.com/", E, A]], { [A]: withImg(), [B]: slow, "https://c.example.com/": hang, [E]: slow });
    const short = r.results.map((read) => read.map((x) => x.error ?? x.picture));
    expect(short).toEqual([[IMG], ["timeout", IMG], ["timeout", "timeout"].concat(IMG)]);
    expect(sent).toEqual([[0, A], [0, B], [0, "https://c.example.com/"], [PAGE_MS, E]]);
    expect(r.took).toBe(NEWS_MS);
  });

  test("時間用完還沒輪到的（同一個網站太多篇）不送請求、不算讀過，不超過 NEWS_MS", async () => {
    const urls = Array.from({ length: 8 }, (_, i) => `https://a.example.com/${i}`);
    const r = await run(urls, Object.fromEntries(urls.map((u) => [u, withImg()])));
    const n = Math.ceil(NEWS_MS / SITE_GAP_MS);
    expect(sent).toHaveLength(n);
    expect(r.results.slice(0, n).every((x) => x.picture === IMG)).toBe(true);
    expect(r.results.slice(n)).toEqual(Array(8 - n).fill(undefined));
    expect(r.took).toBeLessThanOrEqual(NEWS_MS);
  });

  test("一次的請求數和 bytes 有上限：用完就不再開新的一頁", async () => {
    // 每頁都轉址 MAX_REDIRECTS 次、都沒有圖。
    const routes = {};
    const chain = (n) => Array.from({ length: MAX_REDIRECTS + 1 }, (_, i) => `https://p${n}-${i}.example.com/`);
    for (let n = 0; n < 30; n++) chain(n).forEach((u, i, all) => (routes[u] = i < MAX_REDIRECTS ? () => redirect(all[i + 1]) : html()));
    const articles = [0, 1, 2].map((a) => Array.from({ length: 10 }, (_, i) => chain(a * 10 + i)[0]));
    const r = await runArticles(articles, routes, { ms: 10 });
    expect(r.requests).toBeGreaterThanOrEqual(STEP_REQUESTS);
    expect(r.requests).toBeLessThan(STEP_REQUESTS + 3 * (MAX_REDIRECTS + 1));
    expect(r.requests).toBeLessThan(45);

    const big = Array.from({ length: 9 }, (_, i) => `https://big${i}.example.com/`);
    const heavy = await runArticles([big.slice(0, 3), big.slice(3, 6), big.slice(6)], Object.fromEntries(big.map((u) => [u, html("x".repeat(PAGE_CAP))])), { ms: 10 });
    expect(heavy.results.flat().length).toBeLessThan(9);
    expect(heavy.bytes).toBeLessThan(STEP_BYTES + 3 * (PAGE_CAP + 65536) + 1);
  });

  test("同一個網址兩篇文章：只讀一次，兩篇都有結果", async () => {
    const r = await run([A, A], { [A]: withImg() });
    expect(what(r)).toEqual([{ picture: IMG }, { picture: IMG, reused: true }]);
    expect(sent).toHaveLength(1);
  });

  // 每 4 KB 給一段（workerd 就是這樣），記下讀了幾 bytes、有沒有取消。
  const streamed = (bytes) => {
    const log = { sent: 0, cancelled: false };
    const body = new ReadableStream(
      {
        pull(c) {
          if (log.sent >= bytes.length) return c.close();
          c.enqueue(bytes.slice(log.sent, (log.sent += 4096)));
        },
        cancel: () => void (log.cancelled = true),
      },
      { highWaterMark: 0 },
    );
    return [() => page(body), log];
  };

  test("找到就停止讀取；標籤被切在兩段之間也找得到", async () => {
    for (const pad of [4000, 4050, 4090, 8100]) {
      const [res, log] = streamed(enc(`<html><head>${" ".repeat(pad)}${meta("og:image", IMG)}</head>${"x".repeat(500_000)}`));
      expect(what(await run([A], { [A]: res })), `${pad}`).toEqual([{ picture: IMG }]);
      expect(log.sent).toBeLessThanOrEqual(3 * 4096);
      expect(log.cancelled).toBe(true);
    }
  });

  test("只有 twitter:image：讀到 </head> 為止，不讀整頁", async () => {
    const [res, log] = streamed(enc(`<html><head>${meta("twitter:image", IMG, "name")}${" ".repeat(10_000)}</head>${"x".repeat(500_000)}`));
    expect(what(await run([A], { [A]: res }))).toEqual([{ picture: IMG }]);
    expect(log.sent).toBeLessThanOrEqual(4 * 4096);
  });

  test("很大的頁面：最多讀 PAGE_CAP，超過的部分當沒有圖", async () => {
    const [res, log] = streamed(enc(`<html><head>${" ".repeat(PAGE_CAP)}${meta("og:image", IMG)}`));
    const r = await run([A], { [A]: res });
    expect(what(r)).toEqual([{ why: "too large" }]);
    expect(log.sent).toBeLessThanOrEqual(PAGE_CAP + 4096);
    expect(log.cancelled).toBe(true);
    expect(r.bytes).toBe(log.sent);
  });

  test("不是網頁的（PDF、影片）：不讀內容，當沒有圖", async () => {
    let cancelled = false;
    const body = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(4096)), cancel: () => void (cancelled = true) });
    const r = await run([A], { [A]: () => new Response(body, { headers: { "content-type": "application/pdf" } }) });
    expect(what(r)).toEqual([{ why: "not html" }]);
    expect(cancelled).toBe(true);
    expect(r.bytes).toBe(0);
  });
});
