// core.test.js 和 store.test.js 共用的假 ptt.cc 與時鐘。
import { expect } from "vitest";
import { tick } from "../src/core.js";

// ---- 假 ptt.cc 頁面（結構照 2026-11-29 實抓的 HTML） ----

export const hotHtml = (boards) =>
  boards
    .map(
      ([b, n]) => `<div class="b-ent">
            <a class="board" href="/bbs/${b}/index.html">
                <div class="board-name">${b}</div>
                <div class="board-nuser"><span class="hl f4">${n}</span></div>
                <div class="board-class">綜合</div>
                <div class="board-title">&#9678;${b} 板</div>
            </a>
        </div>`,
    )
    .join("\n");

const nrecSpan = (n) => (n === 0 ? "" : `<span class="hl f3">${n >= 100 ? "爆" : n}</span>`);

export const searchHtml = (board, rows, { older = false } = {}) => `
<div class="btn-group btn-group-paging">
  ${older ? `<a class="btn wide" href="/bbs/${board}/search?page=2&amp;q=recommend%3A2">&lsaquo; 上頁</a>` : `<a class="btn wide disabled">&lsaquo; 上頁</a>`}
</div>
<div class="r-list-container action-bar-margin bbs-screen">
${rows
  .map((r) =>
    r.deleted
      ? `<div class="r-ent"><div class="nrec"></div><div class="title">(本文已被刪除) [x]</div></div>`
      : `<div class="r-ent">
			<div class="nrec">${nrecSpan(r.nrec)}</div>
			<div class="title">
				<a href="/bbs/${board}/${r.file}.html">${r.title}</a>
			</div>
			<div class="meta">
				<div class="author">${r.author ?? "someone"}</div>
				<div class="date">11/29</div>
			</div>
		</div>`,
  )
  .join("\n")}
</div>`;

// 真的 ptt.cc 搜尋結果頁（2026-12-14 抓 Gossiping 的 search?page=1&q=recommend%3A99），只留分頁按鈕、列表容器和
// 第一列；作者、標題和「搜尋同標題／作者」的連結換成假的。
export const realSearchSample = `<div id="action-bar-container">
		<div class="action-bar">
			<div class="btn-group btn-group-dir">
				<a class="btn" href="/bbs/Gossiping/index.html">&lsaquo; 看板</a>
				<a class="btn" href="/man/Gossiping/index.html">精華區</a>
			</div>
			<div class="btn-group btn-group-paging">
				<a class="btn wide" href="/bbs/Gossiping/search?page=1108&amp;q=recommend%3A99">最舊</a>
				<a class="btn wide" href="/bbs/Gossiping/search?page=2&amp;q=recommend%3A99">&lsaquo; 上頁</a>
				<a class="btn wide disabled">下頁 &rsaquo;</a>
				<a class="btn wide" href="/bbs/Gossiping/search?page=1&amp;q=recommend%3A99">最新</a>
			</div>
		</div>
	</div>

	<div class="r-list-container action-bar-margin bbs-screen">
		<div class="search-bar">
			<form type="get" action="search" id="search-bar">
				<input class="query" type="text" name="q" value="recommend:99" placeholder="搜尋文章&#x22ef;">
			</form>
		</div>

		<div class="r-ent">
			<div class="nrec"><span class="hl f1">爆</span></div>
			<div class="title">
			
				<a href="/bbs/Gossiping/M.1797179301.A.6EB.html">[問卦] 範例標題</a>
			
			</div>
			<div class="meta">
				<div class="author">someone</div>
				<div class="article-menu">
					
					<div class="trigger">&#x22ef;</div>
					<div class="dropdown">
						<div class="item"><a href="/bbs/Gossiping/search?q=thread%3A">搜尋同標題文章</a></div>
						
						<div class="item"><a href="/bbs/Gossiping/search?q=author%3Asomeone">搜尋看板內 someone 的文章</a></div>
						
					</div>
					
				</div>
				<div class="date">12/14</div>
				<div class="mark"></div>
			</div>
		</div>
	</div>`;

const pushes = ({ push = 0, boo = 0, arrow = 0 }) =>
  [
    ...Array(push).fill('<div class="push"><span class="hl push-tag">推 </span></div>'),
    ...Array(boo).fill('<div class="push"><span class="f1 hl push-tag">噓 </span></div>'),
    ...Array(arrow).fill('<div class="push"><span class="f1 hl push-tag">→ </span></div>'),
  ].join("\n");

// pttweb 的跳脫（Go 的 html.EscapeString 和內文的 fastWriteHtmlEscapedRune）。
const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&#34;", "'": "&#39;" })[c]);

// 內文和推文裡的網址（pttweb article/render.go makeExternalUrlLink）。
export const linkHtml = (url) => `<a href="${escapeHtml(url)}" target="_blank" rel="nofollow">${escapeHtml(url)}</a>`;

export const SIGNATURE_HTML =
  '<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)\n</span><span class="f2">※ 文章網址: <a href="https://www.ptt.cc/bbs/Stock/M.1.A.001.html" target="_blank" rel="nofollow">https://www.ptt.cc/bbs/Stock/M.1.A.001.html</a>\n</span>';

// 只給推文數 ⇒ 只有推文。給了 body（內文的網址，依序）⇒ 照 pttweb 的結構組整頁：標頭、內文（圖片網址後面還有
// richcontent 的預覽）、簽名行、推文。comments：推文裡的網址。signature: false ⇒ 沒有簽名行。
export const articleHtml = ({ push = 0, boo = 0, arrow = 0, body, comments = [], signature = true }) => {
  if (!body) return pushes({ push, boo, arrow });
  return [
    '<a class="board" href="/bbs/Stock/index.html">看板 Stock</a>',
    '<div id="main-content" class="bbs-screen bbs-content"><div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">範例</span></div>',
    ...body.map((u) => `看這個 ${linkHtml(u)}\n<div class="richcontent"><img src="//cache.ptt.cc/c/https/example.com/x.jpg" alt="" /></div>`),
    "--",
    signature ? SIGNATURE_HTML : "",
    ...comments.map((u) => `<div class="push"><span class="hl push-tag">推 </span><span class="f3 push-content">: ${linkHtml(u)}</span></div>`),
    pushes({ push: push - comments.length, boo, arrow }),
    "</div>",
  ].join("\n");
};

export const file = (ts, hex = "ABC") => `M.${ts}.A.${hex}`;

// 搜尋網址 → { board, page, min }（recommend:min），不是搜尋網址 ⇒ null。
export function parseSearchUrl(u) {
  const m = /\/bbs\/(\w+)\/search\?page=(\d+)&q=recommend%3A(-?\d+)$/.exec(u);
  return m && { board: m[1], page: Number(m[2]), min: Number(m[3]) };
}

// ---- tick：用假 ptt.cc 跑完整一輪 ----

// web：其他網站（內文連到的頁）的假回應 (網址, init) => HTML 字串｜Response；沒有回傳 ⇒ 404，可以丟錯。
// calls 只記 ptt.cc 的請求，其他網站的記在 webCalls。
export function fakePtt(site, { failOnce = new Set(), web = () => undefined } = {}) {
  const calls = [];
  const webCalls = [];
  const fetch = async (url, init) => {
    const u = String(url);
    if (!u.startsWith("https://www.ptt.cc/")) {
      webCalls.push(u);
      expect(init.headers).not.toHaveProperty("cookie");
      const r = await web(u, init);
      return typeof r === "string" ? new Response(r, { headers: { "content-type": "text/html" } }) : (r ?? new Response("Not Found", { status: 404 }));
    }
    calls.push(u);
    expect(init.headers.cookie).toBe("over18=1");
    if (failOnce.has(u)) {
      failOnce.delete(u);
      return new Response("bad gateway", { status: 520 });
    }
    const body = site(u);
    return body === undefined ? new Response("Not Found", { status: 404 }) : new Response(body);
  };
  return { fetch, calls, webCalls };
}

// 一個有預覽圖的網頁。
export const previewHtml = (img) => `<!DOCTYPE html><html><head><meta property="og:image" content="${img}"></head><body></body></html>`;

export function clockSleep(start) {
  let t = start;
  const sleeps = [];
  return {
    clock: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    advance: (ms) => (t += ms),
    sleeps,
  };
}

export const T0 = Date.UTC(2026, 10, 29, 14, 0, 30); // 22:00:30 台灣
export const NOW = Math.floor(T0 / 1000);

// links：{ 文章代號（"001"…）: 內文的網址 }，沒列的照舊只有推文。
export function siteFor(links = {}) {
  // Stock：爆文 1 篇、普通 3 篇、一篇超過 24h（第二頁）；Small：1 篇。
  const stock1 = [
    { file: file(NOW - 1800, "001"), nrec: 100, title: "爆文" },
    { file: file(NOW - 3600, "002"), nrec: 40, title: "四十" },
    { file: file(NOW - 7200, "003"), nrec: 15, title: "十五" },
  ];
  const stock2 = [
    { file: file(NOW - 20 * 3600, "004"), nrec: 60, title: "二十小時" },
    { file: file(NOW - 30 * 3600, "005"), nrec: 90, title: "超過一天" },
  ];
  const counts = {
    "001": { push: 300, boo: 10, arrow: 100 },
    "002": { push: 45, boo: 5, arrow: 20 },
    "003": { push: 16, boo: 1, arrow: 3 },
    "004": { push: 70, boo: 10, arrow: 5 },
    "006": { push: 20, boo: 0, arrow: 0 },
  };
  // 搜尋照 ptt.cc：只回傳列表推文分數 ≥ recommend:T 的列（這裡保留原本的分頁，不重排）。
  // Stock 每頁都有「上頁」（第二頁之後還有更舊的，沒列出來），Small 只有一頁。
  const pages = { Stock: [stock1, stock2], Small: [[{ file: file(NOW - 600, "006"), nrec: 20, title: "小板" }]] };
  return (u) => {
    if (u === "https://www.ptt.cc/bbs/hotboards.html") return hotHtml([["Stock", 4437], ["Small", 140], ["Tiny", 30]]);
    const q = parseSearchUrl(u);
    const list = q && pages[q.board]?.[q.page - 1];
    if (list) return searchHtml(q.board, list.filter((r) => r.nrec >= q.min), { older: q.board === "Stock" });
    const m = /\/bbs\/\w+\/M\.\d+\.A\.(\w+)\.html$/.exec(u);
    if (m && counts[m[1]]) return articleHtml({ ...counts[m[1]], body: links[m[1]] });
    return undefined;
  };
}

// ---- 假 JPTT（coverStory 的回應；段落的形狀照 2026-12 實際的回應，內容是假的） ----

// lists：{ 板: 文章數 }。前後各有一段沒要的；每板第 3 篇起放在 expandableItem 裡。
export function coverStory(lists) {
  const art = (b, i, itemType = "article") => ({ itemType, board: b, aid: `1${b.slice(0, 3)}000${i}`, title: `${b} 的第 ${i} 篇`, push: i * 10, createdAt: "2026-11-29T13:00:00.000Z", extra: "x" });
  const section = (b, n) => {
    const all = Array.from({ length: n }, (_, i) => art(b, i + 1, i ? "articleSmall" : "article"));
    return [{ itemType: "title", itemKey: `${b.toLowerCase()}Hot`, title: b }, ...all.slice(0, 2), ...(n > 2 ? [{ itemType: "expandableItem", items: [{ itemType: "ad" }, ...all.slice(2)] }] : []), { itemType: "ad" }];
  };
  return [...section("Unasked", 2), ...Object.entries(lists).flatMap(([b, n]) => section(b, n)), { itemType: "title", title: "沒有 itemKey" }, art("Other", 1)];
}

export async function runRound(store, ptt, cs, opts = {}) {
  const results = [];
  for (let i = 0; i < 50; i++) {
    const r = await tick({ fetch: ptt.fetch, store, clock: cs.clock, sleep: cs.sleep, ...opts });
    results.push(r);
    if (r.idle || r.job?.finishedAt) return results;
    cs.advance(60_000);
  }
  throw new Error("一輪跑不完");
}
