// PTT 看板頭條：每 30 分鐘從 ptt.cc 網頁版算出熱門看板的近期熱門文章。
// 由本目錄的 Cloudflare Worker 每分鐘 cron 推進（src/index.js），進度存在 D1（src/store.js）。
// 設計、限制與部署見 docs/ptt-headlines.md。
//
// 一輪（round）的流程，全部分數用同一個「本輪時間」now：
//   1. 抓 hotboards.html，看板人氣 ≥ 1000（PTT 顯示「爆!」）→ 頭條 25 篇，
//      否則 人氣/100 四捨五入（< 50 ⇒ 0 篇，不處理）。人氣高的板先處理。
//   2. 每板搜尋 recommend:11（推文分數 > 10），往舊翻到超過 24 小時為止。
//   3. 爆文全部 ＋ 其餘依列表分數取前 40 篇，抓內文頁數 推／噓／→。
//   4. 分子：有內文 ⇒ 推 + 0.5→ − 0.5噓 − 2；沒有 ⇒ 列表推文分數 − 2。
//      分數 ＝ 分子 / (小時 + 1)^1.5。
//   5. 上一輪頭條裡超過 24 小時的文章沿用快取的分子、用新的 now 重算；24 小時內的
//      一律以本輪搜尋結果為準（搜不到 ⇒ 推文分數已 ≤ 10 或被刪，移出頭條）。
//   6. 本輪沒處理到的看板（人氣掉到 50 以下）移除頭條。
//
// Workers 免費方案限制：一次執行最多 50 個 subrequest（ptt.cc 的 fetch 和 D1 呼叫都算，
// 一個 db.batch 算 1 個）、CPU 10ms。所以一輪拆成一串 task 存在 job 裡，每次 tick 只做
// 一小段（subrequestLimit、byteBudget、wallMs 內），每 flushEvery 個 task 寫一次 D1，被中斷最多重做幾個 task。
// CPU 幾乎全花在內文頁：2026-11-30 第一輪 Gossiping 的爆文頁 50–350 KB，一次 tick 抓 25 篇、
// 用 text()＋字串 indexOf 數標籤 ⇒ 35–54ms。所以內文頁不轉字串、直接在 bytes 上找
// （Buffer.indexOf 是原生的），每次 tick 限讀取量，超過 6 小時的文章內文 1 小時內不重抓。
//
// 這個檔只用 Web 標準 API ＋ node:buffer（Worker 開 nodejs_compat），不 import 其他模組：
// wrangler 會把它打包進 Worker，unit test 用 test/memory-store.js 代替 D1。
import { Buffer } from "node:buffer";

export const PTT = "https://www.ptt.cc";
export const HOT_URL = `${PTT}/bbs/hotboards.html`;
export const MIN_RECOMMEND = 11;
export const WINDOW_SEC = 24 * 3600;
export const DETAIL_TOP = 40;
export const ROUND_SEC = 30 * 60;
export const GAP_MS = 1000;
export const MAX_TRIES = 3;
// 內文計數的有效期：這段時間內抓過的推／噓／→ 可以直接用。
export const REUSE_SEC = 3600;
// 發文超過這麼久的文章，有效期內的內文計數不重抓（推文增加得慢，排名幾乎不受影響）。
export const STABLE_AGE_SEC = 6 * 3600;
const MAX_SEARCH_PAGES = 30;
const FETCH_TIMEOUT_MS = 15000;

// ---- 純函式 ----

export function headlineSize(nuser) {
  return nuser >= 1000 ? 25 : Math.floor(nuser / 100 + 0.5);
}

export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

// M.1795953937.A.CA1 → JPTT／PTT 的 8 碼 AID（(秒數 << 12) | hex，base64）。
export function fileToAid(file) {
  const m = /^M\.(\d+)\.A\.([0-9A-F]{3})$/.exec(file);
  if (!m) return null;
  let v = Number(m[1]) * 4096 + parseInt(m[2], 16);
  let s = "";
  for (let i = 0; i < 8; i++) {
    s = B64[v % 64] + s;
    v = Math.floor(v / 64);
  }
  return s;
}

// 列表的推文分數：空白 0、爆 100、X1–X9 負十位、XX −100。
export function parseNrec(text) {
  const t = text.trim();
  if (!t) return 0;
  if (t === "爆") return 100;
  if (t === "XX") return -100;
  if (/^X\d$/.test(t)) return -10 * Number(t[1]);
  const n = Number(t);
  return Number.isFinite(n) ? n : 0;
}

const HOT_ROW =
  /<a class="board" href="\/bbs\/([^/"]+)\/index\.html">[\s\S]*?board-nuser"><span[^>]*>([^<]*)<\/span>[\s\S]*?board-class">([^<]*)<\/div>[\s\S]*?board-title">([^<]*)<\/div>/g;

export function parseHotboards(html) {
  const out = [];
  for (const m of html.matchAll(HOT_ROW)) {
    const nuser = Number(m[2].trim());
    if (!Number.isFinite(nuser)) continue;
    out.push({ board: m[1], nuser, cls: decodeEntities(m[3]).trim(), title: decodeEntities(m[4]).trim() });
  }
  return out;
}

const ROW_LINK = /<a href="\/bbs\/[^/"]+\/(M\.\d+\.A\.[0-9A-F]{3})\.html">([\s\S]*?)<\/a>/;
const ROW_NREC = /<div class="nrec">(?:<span[^>]*>([^<]*)<\/span>)?/;
const ROW_AUTHOR = /<div class="author">([^<]*)<\/div>/;
const OLDER_LINK = /<a class="btn wide" href="[^"]*search\?page=\d+[^"]*">&lsaquo; 上頁<\/a>/;

// 搜尋結果頁 → 文章（被刪的列沒有連結，略過）＋ 是否還有更舊的一頁。
export function parseSearch(html) {
  const rows = [];
  for (const chunk of html.split('<div class="r-ent">').slice(1)) {
    const link = ROW_LINK.exec(chunk);
    if (!link) continue;
    const nrec = ROW_NREC.exec(chunk);
    const author = ROW_AUTHOR.exec(chunk);
    rows.push({
      file: link[1],
      title: decodeEntities(link[2]).trim(),
      author: author ? author[1].trim() : "",
      nrec: parseNrec(nrec?.[1] ?? ""),
      posted: Number(link[1].split(".")[1]),
    });
  }
  return { rows, hasOlder: OLDER_LINK.test(html) };
}

// 數內文頁（UTF-8 bytes）的推文標籤。不解碼成字串：解碼是 CPU 的大宗。
const TAG_KEY = Buffer.from('push-tag">');
export function countTags(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const counts = { push: 0, boo: 0, arrow: 0 };
  const n = TAG_KEY.length;
  for (let i = b.indexOf(TAG_KEY); i !== -1; i = b.indexOf(TAG_KEY, i + n)) {
    const x = b[i + n];
    const y = b[i + n + 1];
    const z = b[i + n + 2];
    if (x === 0xe6 && y === 0x8e && z === 0xa8) counts.push++; // 推
    else if (x === 0xe5 && y === 0x99 && z === 0x93) counts.boo++; // 噓
    else if (x === 0xe2 && y === 0x86 && z === 0x92) counts.arrow++; // →
  }
  return counts;
}

// 這篇的內文計數在 round 時還能不能用。
export const detailFresh = (detailRound, round) => detailRound != null && round - detailRound <= REUSE_SEC;

// 公式集中在這裡，調演算法只改這三個函式。
export function detailNumerator({ push, boo, arrow }) {
  return push + 0.5 * arrow - 0.5 * boo - 2;
}

export function listNumerator(nrec) {
  return nrec - 2;
}

export function score(num, posted, now) {
  const h = Math.max(0, now - posted) / 3600;
  return num / Math.pow(h + 1, 1.5);
}

// 要抓內文的文章：爆文全部，其餘依列表分數取前 DETAIL_TOP；
// 發文超過 STABLE_AGE_SEC 且內文計數還有效的不重抓。
export function pickDetail(rows, now, round, top = DETAIL_TOP) {
  const bao = rows.filter((r) => r.nrec >= 100);
  const rest = rows
    .filter((r) => r.nrec < 100)
    .map((r) => ({ r, s: score(listNumerator(r.nrec), r.posted, now) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, top)
    .map((x) => x.r);
  return [...bao, ...rest]
    .filter((r) => !(now - r.posted >= STABLE_AGE_SEC && detailFresh(r.detailRound, round)))
    .map((r) => r.file);
}

// cands：本輪搜尋到的文章（detailRound 在 REUSE_SEC 內 ⇒ 用內文計數）。
// prev：上一輪的頭條 items。回傳排好、截到 size 的 items。
export function buildHeadline({ cands, prev = [], size, now, round }) {
  const items = cands.map((c) => {
    const detailed = detailFresh(c.detailRound, round);
    return {
      file: c.file,
      aid: fileToAid(c.file),
      title: c.title,
      author: c.author,
      posted: c.posted,
      nrec: c.nrec,
      push: detailed ? c.push : null,
      boo: detailed ? c.boo : null,
      arrow: detailed ? c.arrow : null,
      num: detailed ? detailNumerator(c) : listNumerator(c.nrec),
      detailed,
    };
  });
  const seen = new Set(items.map((i) => i.file));
  for (const p of prev) {
    if (!seen.has(p.file) && now - p.posted >= WINDOW_SEC) items.push({ ...p, cached: true });
  }
  return items
    .map((i) => ({ ...i, score: score(i.num, i.posted, now) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, size)
    .map((i, n) => ({ ...i, rank: n + 1 }));
}

export const searchUrl = (board, page) =>
  `${PTT}/bbs/${board}/search?page=${page}&q=recommend%3A${MIN_RECOMMEND}`;
export const articleUrl = (board, file) => `${PTT}/bbs/${board}/${file}.html`;

// ---- task ----
// 每個 handler 回傳 { ops, next, append }：ops 交給 store.commit，next 放到 queue 最前面
// （同一板的後續步驟先做完），append 放到最後。handler 不直接改 job.queue，失敗時才能原樣重試。

export class HttpError extends Error {
  constructor(url, status) {
    super(`HTTP ${status} ${url}`);
    this.status = status;
  }
}

const HANDLERS = {
  async hot(_task, { get, job }) {
    const res = await get(HOT_URL);
    if (!res.ok) throw new HttpError(HOT_URL, res.status);
    const boards = parseHotboards(await res.text())
      .map((b) => ({ ...b, size: headlineSize(b.nuser) }))
      .filter((b) => b.size > 0)
      .sort((a, b) => b.nuser - a.nuser);
    if (!boards.length) throw new Error("hotboards.html 解析不到看板");
    job.boards = Object.fromEntries(boards.map((b) => [b.board, { nuser: b.nuser, size: b.size, cls: b.cls, title: b.title }]));
    return {
      append: [...boards.map((b) => ({ t: "search", b: b.board, p: 1 })), { t: "publish" }],
    };
  },

  async search({ b, p }, { get, job, read }) {
    const url = searchUrl(b, p);
    const res = await get(url);
    if (res.status === 404) return { next: [{ t: "pick", b }] };
    if (!res.ok) throw new HttpError(url, res.status);
    const html = await res.text();
    read(html.length * 2);
    const { rows, hasOlder } = parseSearch(html);
    const cutoff = job.now - WINDOW_SEC;
    const fresh = rows.filter((r) => r.posted > cutoff);
    const more = hasOlder && rows.length > 0 && fresh.length === rows.length && p < MAX_SEARCH_PAGES;
    return {
      ops: fresh.length ? [{ type: "seen", board: b, round: job.slot, rows: fresh }] : [],
      next: [more ? { t: "search", b, p: p + 1 } : { t: "pick", b }],
    };
  },

  async pick({ b }, { store, job }) {
    const rows = await store.candidates(b, job.slot);
    const files = pickDetail(rows, job.now, job.slot);
    return { next: [...files.map((f) => ({ t: "detail", b, f })), { t: "finish", b }] };
  },

  async detail({ b, f }, { get, job, read }) {
    const url = articleUrl(b, f);
    const res = await get(url);
    if (res.status === 404) return { ops: [{ type: "gone", board: b, file: f }] };
    if (!res.ok) throw new HttpError(url, res.status);
    const bytes = new Uint8Array(await res.arrayBuffer());
    read(bytes.byteLength);
    return { ops: [{ type: "detail", board: b, file: f, round: job.slot, counts: countTags(bytes) }] };
  },

  async finish({ b }, { store, job }) {
    const info = job.boards[b];
    const cands = await store.candidates(b, job.slot);
    const prev = (await store.headline(b))?.items ?? [];
    const items = buildHeadline({ cands, prev, size: info.size, now: job.now, round: job.slot });
    return {
      ops: [
        items.length
          ? { type: "headline", board: b, ...info, round: job.slot, updated: job.now, items }
          : { type: "dropHeadline", board: b },
      ],
    };
  },

  async publish(_task, { job }) {
    return { ops: [{ type: "prune", round: job.slot, before: job.now - 2 * WINDOW_SEC }] };
  },
};

// 某個 task 重試 MAX_TRIES 次仍失敗時：search 用已搜到的部分繼續；其他直接略過
// （detail 略過 ⇒ 該篇用列表分數；hot 失敗 ⇒ 本輪結束，保留上一輪頭條）。
function giveUp(task) {
  return task.t === "search" ? [{ t: "pick", b: task.b }] : [];
}

const FETCHING = new Set(["hot", "search", "detail"]);

// 一次 cron tick。fetch／store／clock／sleep 都由呼叫端注入。
export async function tick({
  fetch,
  store,
  clock = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = () => {},
  subrequestLimit = 45,
  // 每次 tick 最多讀多少 bytes 的 ptt.cc 回應（CPU 跟讀取量成正比；搜尋頁以字串長度×2 估）。
  byteBudget = 1_500_000,
  wallMs = 40000,
  flushEvery = 5,
}) {
  const t0 = clock();
  // store 的每次呼叫都是一個 D1 subrequest，跟 fetch 一起算預算。
  let storeCalls = 0;
  const raw = store;
  store = new Proxy(raw, {
    get(t, k) {
      const v = t[k];
      return typeof v === "function" ? (...a) => (storeCalls++, v.apply(t, a)) : v;
    },
  });
  const lease = t0 + wallMs + FETCH_TIMEOUT_MS + 5000;
  if (!(await store.acquire(t0, lease))) {
    log("上一個 tick 還沒結束，跳過");
    return { skipped: true };
  }
  try {
    let job = await store.loadJob();
    const slot = Math.floor(t0 / 1000 / ROUND_SEC) * ROUND_SEC;
    let dirty = false;
    if (!job || (job.finishedAt && job.slot < slot)) {
      job = { slot, now: Math.floor(t0 / 1000), startedAt: t0, queue: [{ t: "hot" }], boards: {}, fetches: 0, done: 0, errors: [] };
      dirty = true;
      log(`開始新一輪 ${new Date(t0).toISOString()}`);
    }
    if (job.finishedAt) return { idle: true, job };

    let pending = [];
    let fetches = 0;
    let bytes = 0;
    let lastFetch = 0;
    let sinceFlush = 0;
    const flush = async () => {
      if (!pending.length && !dirty) return;
      await store.commit([...pending, { type: "job", job }]);
      pending = [];
      sinceFlush = 0;
      dirty = false;
    };
    const get = async (url) => {
      const wait = lastFetch + GAP_MS - clock();
      if (lastFetch && wait > 0) await sleep(wait);
      fetches++;
      job.fetches++;
      lastFetch = clock();
      return fetch(url, { headers: { cookie: "over18=1" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    };
    const ctx = { get, store, job, read: (n) => (bytes += n) };

    // 保留：最後一次 flush ＋ release ＋ pick／finish 自己的讀取。
    const RESERVE = 5;
    while (job.queue.length) {
      const task = job.queue[0];
      if (fetches + storeCalls + RESERVE >= subrequestLimit || bytes >= byteBudget || clock() - t0 > wallMs) break;
      if (!FETCHING.has(task.t)) await flush(); // pick／finish 要讀到前面寫進 store 的資料
      job.queue.shift();
      dirty = true;
      try {
        const r = await HANDLERS[task.t](task, ctx);
        job.queue.unshift(...(r.next ?? []));
        job.queue.push(...(r.append ?? []));
        pending.push(...(r.ops ?? []));
        job.done++;
      } catch (e) {
        const tries = (task.tries ?? 0) + 1;
        log(`${task.t} ${task.b ?? ""} ${task.p ?? task.f ?? ""} 失敗（第 ${tries} 次）：${e.message}`);
        if (tries < MAX_TRIES) {
          job.queue.unshift({ ...task, tries });
          break; // ptt.cc 不穩時不要連打，下一個 tick 再試
        }
        job.errors.push({ task, error: e.message, at: clock() });
        job.queue.unshift(...giveUp(task));
      }
      if (++sinceFlush >= flushEvery) await flush();
    }
    if (!job.queue.length) {
      job.finishedAt = clock();
      dirty = true;
      log(`本輪完成：${job.fetches} 個請求，${Object.keys(job.boards).length} 個看板`);
    }
    await flush();
    return { job, fetches, storeCalls, bytes };
  } finally {
    await store.release(lease);
  }
}
