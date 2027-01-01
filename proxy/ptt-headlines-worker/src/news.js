// 連到的網頁的預覽圖：文章的其他連結照順序一個一個開，用第一個有 og:image（或 twitter:image）的那一頁的。
// core.js 的 news task 用 lookupPictures 讀；為什麼放在那裡、各個上限的理由見 docs/ptt-headlines.md「連到的網頁的圖片」。
// 對方的網站不能信任：網址、轉址、頁面內容都先檢查，讀到的東西只拿來找一個圖片網址。
import { Buffer } from "node:buffer";
import { decodeEntities } from "./html.js";

// 存的圖片網址最長幾個字元：更長的當沒有（job、detail_board、頭條都帶著它）。
export const MAX_PICTURE_URL = 300;

// 不連的主機名稱：本機、內部網路用的，和 ptt.cc（網頁沒有預覽圖，請求間隔也不能被這裡打亂）。
const PRIVATE_HOST = /(?:^|\.)(?:localhost|local|internal|home\.arpa|ptt\.cc)$/;
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

// 可以連的網址（URL 物件，去掉 #…）；不能 ⇒ null。連結、每一次轉址和找到的圖片都要過這一關：圖片由每個讀者的裝置載入，
// 一樣不能指到內部網路。URL 已經把十六進位、十進位的 IPv4 寫成四段；IPv6 有 []，沒有點的名稱不是公開的。
export function publicUrl(href, base) {
  let url;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.port || url.username || url.password) return null;
  const host = url.hostname.replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[") || IPV4.test(host) || PRIVATE_HOST.test(host)) return null;
  url.hash = "";
  return url;
}

const KEYS = [Buffer.from("og:image"), Buffer.from("twitter:image")];
const HEAD_END = Buffer.from("</head>");
// 哪些標籤算預覽圖，og 優先。值要完全一樣：og:image:width、og:image:alt 不是圖。
const NAMES = new Map([["og:image", 0], ["og:image:url", 0], ["og:image:secure_url", 0], ["twitter:image", 1], ["twitter:image:src", 1]]);
// 一個 meta 標籤最長幾 bytes；一頁最多看幾個「og:image」字樣（塞滿這個字的頁面不能把 CPU 用完）。
const MAX_TAG = 2000;
const MAX_HITS = 200;
const ATTR = /([^\s"'>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const PARTIAL = Symbol("標籤還沒讀完");

// page[at] 所在的 <meta …> 標籤的內容；不在 meta 標籤裡 ⇒ null；結尾還沒讀到 ⇒ PARTIAL。
function metaTag(page, at) {
  const from = Math.max(0, at - MAX_TAG);
  const start = from + page.subarray(from, at).lastIndexOf(60); // <
  if (start < from || !/^<meta\s$/i.test(page.toString("latin1", start, start + 6))) return null;
  const end = page.subarray(at, start + MAX_TAG).indexOf(62); // >
  if (end !== -1) return page.toString("utf8", start + 5, at + end);
  return page.length < start + MAX_TAG ? PARTIAL : null;
}

// 一頁的預覽圖，可以邊讀邊找：scan(到目前為止的 bytes) 接著上次的位置找，回 true ＝不用再讀了。
// 好壞：https 先於 http，再來 og:image 先於 twitter:image，一樣就用先出現的。最好的（https 的 og:image）一找到就停；
// 有次好的 ⇒ 看到 </head> 為止；都沒有 ⇒ 繼續讀（有的網站把標籤放在後面）。
function previewScanner(pageUrl) {
  const next = [0, 0];
  let head = 0;
  let hits = 0;
  let rank = Infinity;
  let picture = null;
  const consider = (tag) => {
    const attrs = {};
    for (const m of tag.matchAll(ATTR)) attrs[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4];
    const kind = NAMES.get(attrs.property) ?? NAMES.get(attrs.name);
    const content = decodeEntities(attrs.content ?? "").trim();
    // 解不開的字元（不是 UTF-8 的非 ASCII 網址）：不知道原本是什麼，當沒有。
    if (kind === undefined || !content || content.includes("\ufffd")) return;
    const url = publicUrl(content, pageUrl);
    if (!url || url.href.length > MAX_PICTURE_URL) return;
    const r = (url.protocol === "https:" ? 0 : 2) + kind;
    if (r < rank) {
      rank = r;
      picture = url.href;
    }
  };
  return {
    scan(page) {
      KEYS.forEach((key, k) => {
        for (;;) {
          const at = page.indexOf(key, next[k]);
          if (at === -1) {
            next[k] = Math.max(next[k], page.length - key.length + 1);
            return;
          }
          const tag = metaTag(page, at);
          // 等讀到標籤的結尾，下次從這裡再找。
          if (tag === PARTIAL) return;
          next[k] = at + key.length;
          if (tag !== null) consider(tag);
          if (rank === 0 || ++hits >= MAX_HITS) return;
        }
      });
      if (rank === 0 || hits >= MAX_HITS) return true;
      if (picture === null) return false;
      const end = page.indexOf(HEAD_END, head);
      head = Math.max(head, page.length - HEAD_END.length + 1);
      return end !== -1;
    },
    get picture() {
      return picture;
    },
  };
}

// 整頁的 bytes（任何跟 ASCII 相容的編碼，Big5 也可以：它的第二個 byte 不會是 < > 或引號）→ 預覽圖的網址，沒有 ⇒ null。
export function findPreview(bytes, pageUrl) {
  const s = previewScanner(pageUrl);
  s.scan(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return s.picture;
}

// 一次 lookupPictures 全部加起來（含同一個網站的間隔）最多等多久：對方再慢，這板的頭條也只晚這麼久。
export const NEWS_MS = 5000;
// 一頁（含轉址）最多等多久：同一篇的下一個連結還有時間讀。
export const PAGE_MS = 3000;
// 同一個網站（host）兩次請求開始時間的間隔。比 ptt.cc 的 1 秒多 50 ms：上一次可能是另一台機器的時鐘。
export const SITE_GAP_MS = 1050;
// 短網址可能轉好幾次；每一次都算一個 subrequest。
export const MAX_REDIRECTS = 4;
// 一頁最多讀幾 bytes（解壓縮後）。
export const PAGE_CAP = 256 * 1024;
// 一次 lookupPictures 用掉這麼多請求或 bytes 之後，不再開新的一頁：最多再多 3 篇正在讀的（3 × 5 個請求、3 × PAGE_CAP），
// 請求低於一個 child 的 50 個 subrequest，CPU 低於 10 ms。
export const STEP_REQUESTS = 25;
export const STEP_BYTES = 2 * PAGE_CAP;
// 一般的名稱，不帶任何個人或聯絡資料；不帶 cookie、referrer。
const HEADERS = { accept: "text/html,application/xhtml+xml", "user-agent": "Mozilla/5.0 (compatible; LinkPreview/1.0)" };

// 不讀的回應要取消，連線才會放掉。
const drop = (res) => void res.body?.cancel().catch(() => {});

// 讀到找到圖或 PAGE_CAP 為止。read：回報讀了幾 bytes。中途斷掉但已經有次好的圖 ⇒ 用它。
async function readPicture(res, pageUrl, read) {
  const type = res.headers.get("content-type");
  if (!res.body || (type && !/html/i.test(type))) {
    drop(res);
    return { why: "not html" };
  }
  const scanner = previewScanner(pageUrl);
  const reader = res.body.getReader();
  let page = Buffer.allocUnsafe(PAGE_CAP / 8);
  let size = 0;
  try {
    while (size < PAGE_CAP) {
      const { done, value } = await reader.read();
      if (done) break;
      read(value.length);
      const chunk = value.subarray(0, PAGE_CAP - size);
      if (size + chunk.length > page.length) {
        const bigger = Buffer.allocUnsafe(Math.min(PAGE_CAP, Math.max(page.length * 2, size + chunk.length)));
        page.copy(bigger, 0, 0, size);
        page = bigger;
      }
      page.set(chunk, size);
      size += chunk.length;
      if (scanner.scan(page.subarray(0, size))) break;
    }
  } catch (e) {
    if (!scanner.picture) throw e;
  } finally {
    reader.cancel().catch(() => {});
  }
  return scanner.picture ? { picture: scanner.picture } : { why: size >= PAGE_CAP ? "too large" : "none" };
}

// 每篇文章照順序讀它的連結，第一頁有預覽圖的就停，不限頁數。articles：[[網址, …], …]。各篇同時讀；同一個 host 的請求（含轉址後的）
// 隔 SITE_GAP_MS；全部最多 NEWS_MS。不會丟錯。
// sites：{ host: 上次請求的時間 }，會原地更新、只留還在間隔裡的（下一個 child 接著用）。
// known(網址)：已經知道的結果（{ picture }｜{ error }｜{ why }），有就不開。
// 回傳 { results, requests, bytes }。results[篇] 是讀過的頁，跟它的連結同樣的順序，每個是
// { picture | error | why, ms, bytes, host?, reused? }：
// - picture：圖片網址。error：這次沒讀到（timeout、HTTP 503…），值得再試。why：不必再試，"none" 沒有預覽圖、"too large" 讀到
//   PAGE_CAP 還沒有、"not html"、"refused" 不能連（轉址到不能連的網址）。
// - host：轉址後的 host，跟網址的不同才有。reused：用 known 或同一次別篇的結果，沒有另外開。
// 找到圖之後的、和時間／請求／bytes 用完而沒開的頁不在 results 裡。
export async function lookupPictures({ articles, known = () => undefined, fetch, clock = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), sites = {} }) {
  const until = clock() + NEWS_MS;
  let requests = 0;
  let bytes = 0;
  // 排同一個網站的下一個時間，回傳要等幾毫秒；排不到 ⇒ null。先記下排到的時間再等：同時在排的下一個排在它後面。
  const reserve = (host, before) => {
    const at = Math.max(clock(), (sites[host] ?? -Infinity) + SITE_GAP_MS);
    if (at >= before) return null;
    sites[host] = at;
    return at - clock();
  };
  // 一頁的結果；還沒送出請求就輪不到 ⇒ null。
  const open = async (href) => {
    let url = publicUrl(href);
    if (!url) return { why: "refused", ms: 0, bytes: 0 };
    if (requests >= STEP_REQUESTS || bytes >= STEP_BYTES) return null;
    let wait = reserve(url.hostname, until);
    if (wait === null) return null;
    if (wait) await sleep(wait);
    const asked = url.hostname;
    const start = clock();
    const end = Math.min(until, start + PAGE_MS);
    let size = 0;
    const done = (r) => ({ ...r, ms: clock() - start, bytes: size, ...(url && url.hostname !== asked && { host: url.hostname }) });
    try {
      const signal = AbortSignal.timeout(Math.max(1, end - start));
      for (let hop = 0; ; hop++) {
        requests++;
        const res = await fetch(url.href, { redirect: "manual", headers: HEADERS, signal });
        const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (!location) {
          if (!res.ok) {
            drop(res);
            throw new Error(`HTTP ${res.status}`);
          }
          return done(await readPicture(res, url, (n) => ((bytes += n), (size += n))));
        }
        drop(res);
        const next = publicUrl(location, url);
        if (!next) return done({ why: "refused" });
        if (hop === MAX_REDIRECTS) throw new Error("too many redirects");
        url = next;
        wait = reserve(url.hostname, end);
        if (wait === null) throw new Error("timeout");
        if (wait) await sleep(wait);
      }
    } catch (e) {
      return done({ error: e?.name === "TimeoutError" || e?.name === "AbortError" ? "timeout" : String(e?.message ?? e).slice(0, 60) });
    }
  };
  const pages = new Map();
  const results = await Promise.all(
    articles.map(async (urls) => {
      const read = [];
      for (const url of urls) {
        // 兩篇連到同一頁：只讀一次。
        const before = known(url);
        const reused = !!before || pages.has(url);
        if (!reused) pages.set(url, open(url));
        const r = before ?? (await pages.get(url));
        if (!r) break;
        read.push(reused ? { ...r, reused } : r);
        if (r.picture) break;
      }
      return read;
    }),
  );
  for (const [host, at] of Object.entries(sites)) if (at + SITE_GAP_MS <= clock()) delete sites[host];
  return { results, requests, bytes };
}
