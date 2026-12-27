// @unit-env browser
// 讀完接著讀下一篇的標題卡 DOM（src/js/next_article.js）：住在 .main 裡 #screenRoot 後面（不寫
// #mainContainer）、點擊不外洩到 App 在 window 的滑鼠入口、「捲到文末了沒」扣掉卡片的高度
// （reading_record.trailingPx）。
// real-input: tests/e2e/offline/next_article.offline.spec.js
import { NextArticle, NEXT_ARTICLE_ID, NEXT_ARTICLE_VEIL_ID, isNextArticleTarget } from "../../src/js/next_article";
import { keepShownList, heldPage } from "./helpers/shown_list_fake";
import mainCss from "../../src/css/main.css?raw";
import { ReadingRecord, trailingPx } from "../../src/js/reading_record";
import { setupI18n, i18n } from "../../src/js/i18n";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { pttAnswers } from "./helpers/ptt_line";

const ROWS = 24;
function listRow(num, author, title) {
  return String(num).padStart(7) + "    " + " 9/01 " + author.padEnd(13) + "□ " + title;
}
function listScreen() {
  const t = Array.from({ length: ROWS }, () => "");
  t[0] = "【板主:someone】                  看板《C_Chat》";
  t[3] = listRow(101, "alice", "[閒聊] 第一篇");
  t[4] = listRow(102, "bob", "[問題] 第二篇");
  t[ROWS - 1] = " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";
  return { t, pageState: 2 };
}
function articleScreen() {
  const t = Array.from({ length: ROWS }, () => "");
  t[ROWS - 1] = "  瀏覽 第 3/3 頁 (100%)  目前顯示: 第 45~66 行  (y)回應(X%)推文(h)說明(←)離開 ";
  return { t, pageState: 3 };
}

let host;
beforeAll(() => setupI18n());
afterEach(() => {
  if (host) host.remove();
  // 遮罩掛在 body（不在 host 裡），每個 NextArticle 一份。
  for (const el of document.querySelectorAll("#" + NEXT_ARTICLE_VEIL_ID)) el.remove();
});

const READ_ALICE = { _articleBoard: "C_Chat", _articleAuthor: "alice", _articleTitle: "[閒聊] 第一篇" };

function setup(read = READ_ALICE) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const main = document.createElement("div");
  main.className = "main";
  main.style.cssText = "height:200px;overflow-y:auto;font-size:20px";
  const screenRoot = document.createElement("div");
  screenRoot.id = "screenRoot";
  const mc = document.createElement("div");
  mc.id = "mainContainer";
  mc.style.height = "1000px";
  screenRoot.appendChild(mc);
  const cursor = document.createElement("div");
  cursor.id = "cursor";
  main.append(screenRoot, cursor);
  host.appendChild(main);

  let frame = listScreen();
  let settled = null;
  const starts = [];
  const core = {
    pttLine: new PttLine(),
    easyReading: { _enabled: true, _functionMode: false, _reverse: null, easyReadingReachedPageEnd: true },
    buf: {
      rows: ROWS,
      cols: 80,
      cur_y: 3,
      pageLines: [],
      get pageState() {
        return frame.pageState;
      },
      getRowText: (r) => frame.t[r],
      addEventListener: (name, fn) => name === "screenSettled" && (settled = fn),
      whenSettled: (fn) => fn(),
    },
    view: { mainDisplay: main, screenRoot, chh: 20, _articleBoard: null, currentLineIndex: () => 40 },
    commandQueue: { idle: true },
    aidNavigation: {
      openRow(board, row, onEnd) {
        starts.push({ board, num: row.num, row, onEnd });
        return true;
      },
    },
  };
  keepShownList(core, [frame.t[3], frame.t[4]]);
  const next = new NextArticle(core);
  settled();
  frame = articleScreen();
  core.buf.pageLines = [[]];
  Object.assign(core.view, read);
  settled();
  return { core, next, main, screenRoot, mc, starts, settled };
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("卡片放在 .main 裡 #screenRoot 後面，不進 #mainContainer；內容取自快照", () => {
  const { next, main, screenRoot, mc } = setup();
  expect(next.state.visible).toBe(true);
  const el = document.getElementById(NEXT_ARTICLE_ID);
  expect(el.parentNode).toBe(main);
  expect(screenRoot.nextSibling).toBe(el);
  expect(mc.contains(el)).toBe(false);
  expect(el.hidden).toBe(false);
  expect(el.textContent).toContain("[問題] 第二篇");
  expect(el.textContent).toContain("bob");
  expect(isNextArticleTarget(el.lastChild)).toBe(true);
});

test("點卡片：送 openRow、滑鼠事件不外洩到 window、不搶焦點", () => {
  const { starts } = setup();
  const el = document.getElementById(NEXT_ARTICLE_ID);
  const seen = [];
  const spy = (e) => seen.push(e.type);
  for (const t of ["mousedown", "mouseup", "click"]) window.addEventListener(t, spy);
  try {
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    el.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  } finally {
    for (const t of ["mousedown", "mouseup", "click"]) window.removeEventListener(t, spy);
  }
  expect(seen).toEqual([]);
  expect(starts).toEqual([expect.objectContaining({ board: "C_Chat", num: 102 })]);
  expect(el.hasAttribute("data-pending")).toBe(true);
});

test("離開文章 ⇒ 卡片藏起來", () => {
  const { core, next } = setup();
  core.easyReading.easyReadingReachedPageEnd = false;
  next._onSettled();
  expect(document.getElementById(NEXT_ARTICLE_ID).hidden).toBe(true);
});

test("捲到最後一則推文（卡片還在視窗下面）也算在文末", () => {
  const { core, main } = setup();
  const el = document.getElementById(NEXT_ARTICLE_ID);
  el.style.margin = "30px 0 40px";
  el.style.height = "60px";
  expect(trailingPx(core.view)).toBe(130);
  // 內容 1000px、視窗 200px ⇒ 最後一則推文在 800 就捲到了，卡片在下面。
  main.scrollTop = 800;
  expect(new ReadingRecord(core).current().article.atBottom).toBe(true);
  main.scrollTop = 600;
  expect(new ReadingRecord(core).current().article.atBottom).toBe(false);
  el.hidden = true;
  expect(trailingPx(core.view)).toBe(0);
});

// ── 沒有下一篇：終點卡 ─────────────────────────────────────────────────────
test("最後一篇 ⇒ 卡片寫「已無下一篇」、標成不能點；點了不送鍵", () => {
  const { starts } = setup({ _articleBoard: "C_Chat", _articleAuthor: "bob", _articleTitle: "[問題] 第二篇" });
  const el = document.getElementById(NEXT_ARTICLE_ID);
  expect(el.hidden).toBe(false);
  expect(el.getAttribute("data-end")).toBe("last");
  expect(el.getAttribute("aria-disabled")).toBe("true");
  expect(el.querySelector(".nextArticleTitle").textContent).toBe(i18n("next_article_last"));
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(starts).toEqual([]);
  expect(document.getElementById(NEXT_ARTICLE_VEIL_ID)).toBeNull();
});

test("終點卡之後讀到有下一篇的文章 ⇒ 卡片換回一般樣子", () => {
  const { core, next } = setup({ _articleBoard: "C_Chat", _articleAuthor: "bob", _articleTitle: "[問題] 第二篇" });
  Object.assign(core.view, READ_ALICE);
  next._onSettled();
  const el = document.getElementById(NEXT_ARTICLE_ID);
  expect(el.hasAttribute("data-end")).toBe(false);
  expect(el.hasAttribute("aria-disabled")).toBe(false);
  expect(el.textContent).toContain("[問題] 第二篇");
});

// ── 換文遮罩：換文途中不閃原生畫面 ─────────────────────────────────────────
// 使用者回報：開下一篇的過程會短暫切回原生（aid_navigation 讓好讀進 functionMode 鏡像原生）。
test("點卡片 ⇒ 在 start 之前就蓋上遮罩：對齊 .main、不在 #mainContainer／.main 裡、寫著下一篇", () => {
  const { core, main, mc } = setup();
  let veilAtStart = null;
  core.aidNavigation.openRow = () => {
    const v = document.getElementById(NEXT_ARTICLE_VEIL_ID);
    veilAtStart = !!v && !v.hidden;
    return true;
  };
  document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(veilAtStart).toBe(true);
  const veil = document.getElementById(NEXT_ARTICLE_VEIL_ID);
  expect(veil.parentNode).toBe(document.body);
  expect(main.contains(veil)).toBe(false);
  expect(mc.contains(veil)).toBe(false);
  const r = main.getBoundingClientRect();
  expect(parseFloat(veil.style.top)).toBeCloseTo(r.top);
  expect(parseFloat(veil.style.left)).toBeCloseTo(r.left);
  expect(parseFloat(veil.style.width)).toBeCloseTo(r.width);
  expect(parseFloat(veil.style.height)).toBeCloseTo(r.height);
  expect(veil.textContent).toContain("[問題] 第二篇");
  expect(isNextArticleTarget(veil.firstChild)).toBe(true);
});

test("換文失敗 ⇒ 遮罩馬上拿掉（底下是留在原地的這篇與提示）", () => {
  const { starts } = setup();
  document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const veil = document.getElementById(NEXT_ARTICLE_VEIL_ID);
  expect(veil.hidden).toBe(false);
  starts[0].onEnd({ ok: false });
  expect(veil.hidden).toBe(true);
});

test("start 沒接（線路忙等）⇒ 遮罩不留", () => {
  const { core } = setup();
  core.aidNavigation.openRow = () => false;
  document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(document.getElementById(NEXT_ARTICLE_VEIL_ID).hidden).toBe(true);
});

test("換文成功 ⇒ 等好讀接手新文章才淡出（還在鏡像原生就繼續蓋著）", async () => {
  const { core, starts, settled } = setup();
  document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const veil = document.getElementById(NEXT_ARTICLE_VEIL_ID);
  core.easyReading._functionMode = true; // 落地那一刻好讀還沒接手
  starts[0].onEnd({ ok: true });
  await nextFrame();
  await nextFrame();
  expect(veil.hidden).toBe(false);
  expect(veil.hasAttribute("data-leaving")).toBe(false);
  core.easyReading._functionMode = false; // 下一次 settle：好讀畫好新文章
  core.easyReading.easyReadingReachedPageEnd = false;
  settled();
  await nextFrame();
  await nextFrame();
  expect(veil.hasAttribute("data-leaving")).toBe(true);
  await sleep(400);
  expect(veil.hidden).toBe(true);
});

test("好讀還沒接手 ⇒ 遮罩蓋著，PTT 沒有回應才拿掉", () => {
  vi.useFakeTimers();
  try {
    const { core, starts } = setup();
    document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const veil = document.getElementById(NEXT_ARTICLE_VEIL_ID);
    core.easyReading._functionMode = true;
    starts[0].onEnd({ ok: true });
    pttAnswers(core.pttLine, 12000);
    expect(veil.hasAttribute("data-leaving")).toBe(false);
    vi.advanceTimersByTime(SILENCE_MS);
    expect(veil.hasAttribute("data-leaving")).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("遮罩上的滑鼠事件不外洩到 window、不搶焦點", () => {
  setup();
  document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const veil = document.getElementById(NEXT_ARTICLE_VEIL_ID);
  const seen = [];
  const spy = (e) => seen.push(e.type);
  for (const t of ["mousedown", "mouseup", "click"]) window.addEventListener(t, spy);
  try {
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    veil.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    veil.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    veil.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  } finally {
    for (const t of ["mousedown", "mouseup", "click"]) window.removeEventListener(t, spy);
  }
  expect(seen).toEqual([]);
});

// ── A strong pull's fling ──────────────────────────────────────────────────
// Owner report: a strong pull opened the next article scrolled down a little.
// open() runs from the touchend while `.main` still flings; writing scrollTop
// does not stop a fling, a scroller that cannot scroll does. No fling is made
// here, so this checks the sequence: `.main` stops scrolling as the open
// starts and scrolls again once it ends. After a pull the lock holds on past
// the open: next_article_fling_watch.test.js. A real fling (CDP
// dispatchTouchEvent with the touches' timestamps; synthesizeScrollGesture
// does not fling) and the Android fling that outlives the lock:
// tests/e2e/offline/mobile_next_article_fling.offline.spec.js.
describe("開下一篇的途中 .main 不捲（停住慣性捲動）", () => {
  let style;
  beforeEach(() => {
    style = document.createElement("style");
    style.textContent = mainCss;
    document.head.appendChild(style);
  });
  afterEach(() => style.remove());

  test("開始就停住；新文章畫好、遮罩拿掉時恢復，從頂端開始", async () => {
    const { core, main, starts, settled } = setup();
    main.scrollTop = 500;
    document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(main.classList.contains("nextArticleStill")).toBe(true);
    expect(getComputedStyle(main).overflowY).toBe("hidden");
    core.easyReading._functionMode = true;
    starts[0].onEnd({ ok: true });
    expect(main.classList.contains("nextArticleStill")).toBe(true);
    core.easyReading._functionMode = false;
    core.easyReading.easyReadingReachedPageEnd = false;
    settled();
    await nextFrame();
    await nextFrame();
    expect(main.classList.contains("nextArticleStill")).toBe(false);
    expect(getComputedStyle(main).overflowY).toBe("auto");
    expect(main.scrollTop).toBe(0);
  });

  test("失敗、取消 ⇒ 馬上恢復，留在原來的位置", () => {
    for (const end of ["fail", "cancel"]) {
      const { core, main, starts } = setup();
      main.scrollTop = 500;
      if (end === "cancel") core.aidNavigation.openRow = () => false;
      document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      if (end === "fail") starts[0].onEnd({ ok: false });
      expect(main.classList.contains("nextArticleStill")).toBe(false);
      expect(main.scrollTop).toBe(500);
      host.remove();
      for (const el of document.querySelectorAll("#" + NEXT_ARTICLE_VEIL_ID)) el.remove();
    }
  });
});

// ── Touches once the article is drawn (#361) ───────────────────────────────
// A swipe whose finger landed on the veil fading over the new article was
// lost: the veil, a fixed layer over `.main`, took the touch. From the moment
// easy reading draws the article, the veil lets every touch through, and
// `.main` scrolls again (a touch unlocks a pull's fling hold).
// real-input: tests/e2e/offline/mobile_next_article_fling.offline.spec.js
describe("新文章畫好之後，遮罩不再擋觸控", () => {
  let style;
  beforeEach(() => {
    style = document.createElement("style");
    style.textContent = mainCss;
    document.head.appendChild(style);
  });
  afterEach(() => style.remove());

  test("開文途中遮罩擋觸控；畫好的那一刻起（還沒淡出、淡出中）都讓觸控穿過", async () => {
    const { core, next, main, starts, settled } = setup();
    document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const veil = document.getElementById(NEXT_ARTICLE_VEIL_ID);
    expect(getComputedStyle(veil).pointerEvents).toBe("auto");
    core.easyReading._functionMode = true;
    starts[0].onEnd({ ok: true });
    expect(getComputedStyle(veil).pointerEvents).toBe("auto");
    core.easyReading._functionMode = false;
    core.easyReading.easyReadingReachedPageEnd = false;
    settled();
    // Drawn: the veil still covers the article for a frame, letting touches through.
    expect(veil.hidden).toBe(false);
    expect(veil.hasAttribute("data-leaving")).toBe(false);
    expect(getComputedStyle(veil).pointerEvents).toBe("none");
    expect(main.classList.contains("nextArticleStill")).toBe(false);
    expect(main.scrollTop).toBe(0);
    await nextFrame();
    await nextFrame();
    expect(veil.hasAttribute("data-leaving")).toBe(true);
    expect(getComputedStyle(veil).pointerEvents).toBe("none");
    await sleep(400);
    expect(veil.hidden).toBe(true);
    // The next open's veil takes touches again.
    next._showVeil({ title: "[閒聊] 第三篇", author: "carol" }, false);
    expect(veil.hidden).toBe(false);
    expect(getComputedStyle(veil).pointerEvents).toBe("auto");
  });
});

// ── Back after the open landed, before the article is drawn (#361) ─────────
// The open has ended with the article, which easy reading has not drawn yet:
// a Back holds the article the reader sees, keeps the veil until the exit
// slides it away, and brings PTT back to the list with ←.
// real-input: tests/e2e/offline/mobile_next_article_back.offline.spec.js
test("開好了、還沒畫出來時按返回 ⇒ hold 住、送 ← 回列表，之後不再淡出、不再開", async () => {
  const { core, next, starts, settled } = setup();
  const below = { layer: {}, board: "C_Chat", list: "full" };
  const backs = [];
  core.articleHold = {
    held: false,
    hold: vi.fn((o) => Object.assign(core.articleHold, { held: true, opts: o })),
    layerBelow: () => (core.articleHold.held ? below : null),
    listBelow: (b) => b,
    backToList: vi.fn((b, onList) => backs.push(onList)),
  };
  document.getElementById(NEXT_ARTICLE_ID).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  core.easyReading._functionMode = true;
  starts[0].onEnd({ ok: true });
  expect(next.opening).toBe(true);
  expect(next.abandon()).toBeTruthy();
  expect(next.opening).toBe(false);
  expect(core.articleHold.opts).toMatchObject({ source: "nextArticle", bug: false, quiet: true, parked: false });
  expect(core.articleHold.backToList).toHaveBeenCalledWith(below, expect.any(Function), expect.any(Function));
  const after = vi.fn();
  expect(next.whenAbandonSettled(after)).toBe(true);
  // The veil stays for the exit, which slides it away.
  expect(next.veilShown()).not.toBeNull();
  core.easyReading._functionMode = false;
  settled();
  await nextFrame();
  await nextFrame();
  expect(document.getElementById(NEXT_ARTICLE_VEIL_ID).hasAttribute("data-leaving")).toBe(false);
  backs[0]();
  expect(after).toHaveBeenCalledWith({ on: "left" });
  expect(next.whenAbandonSettled(() => {})).toBe(false);
  next.releaseVeil();
  expect(next.veilShown()).toBeNull();
});

// ── A row PTT no longer lists ──────────────────────────────────────────────
// aid_navigation holds the article (a copy of it, the cover, over `.main`)
// quietly; the veil stays up and the row after the gone one opens at once.
// When nothing follows, the card stays on the cover with the notice.
describe("卡片那一列 PTT 已經沒有了：略過，開下一列", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function goneSetup() {
    const t = setup();
    const rows = [
      [101, listRow(101, "alice", "[閒聊] 第一篇")],
      [102, listRow(102, "bob", "[問題] 第二篇")],
      [103, listRow(103, "carol", "[閒聊] 第三篇")],
    ];
    const page = heldPage(rows, { selectedNum: 101, edgeDown: true });
    t.core.navigationStack.articleListLayer = () => ({ listPage: { session: page } });
    t.next._onSettled();
    const hold = { held: false, cover: null, recovered: vi.fn(() => Object.assign(hold, { held: false, cover: null })) };
    t.core.articleHold = hold;
    const card = document.getElementById(NEXT_ARTICLE_ID);
    // aid_navigation._fail: the article is held under a new cover, then the run ends.
    const gone = (i) => {
      const coverEl = document.createElement("div");
      coverEl.className = "main";
      const spacer = document.createElement("div");
      coverEl.appendChild(spacer);
      host.appendChild(coverEl);
      const cover = { el: coverEl, spacer, appendEnd: (el) => coverEl.insertBefore(el, spacer) };
      Object.assign(hold, { held: true, cover });
      t.starts[i].onEnd({ ok: false, missed: true });
      return cover;
    };
    card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return { ...t, card, hold, gone };
  }
  const veil = () => document.getElementById(NEXT_ARTICLE_VEIL_ID);

  test("遮罩不拿掉、.main 照樣停住，下一列馬上開：遮罩上換成它的標題，卡片回到 .main", () => {
    const { card, hold, main, starts, gone } = goneSetup();
    gone(0);
    expect(veil().hidden).toBe(false);
    expect(main.classList.contains("nextArticleStill")).toBe(true);
    vi.advanceTimersByTime(0);
    expect(starts[1]).toMatchObject({ num: 103 });
    expect(hold.recovered).toHaveBeenCalledTimes(1);
    expect(card.parentNode).toBe(main);
    expect(veil().hidden).toBe(false);
    expect(veil().querySelector(".nextArticleTitle").textContent).toBe("[閒聊] 第三篇");
  });

  test("下一列也沒了、列表到底 ⇒ 遮罩拿掉，終點卡在留下來的文章（覆蓋層）尾端", () => {
    const { card, main, starts, gone } = goneSetup();
    gone(0);
    vi.advanceTimersByTime(0);
    const cover = gone(1);
    vi.advanceTimersByTime(0);
    expect(starts).toHaveLength(2);
    expect(veil().hidden).toBe(true);
    expect(main.classList.contains("nextArticleStill")).toBe(false);
    expect(card.parentNode).toBe(cover.el);
    expect(card.nextSibling).toBe(cover.spacer);
    expect(card.getAttribute("data-end")).toBe("last");
  });

  test("hold 被重新整理放掉（覆蓋層連卡片一起拿掉）⇒ 下一次畫卡片時回到 .main", () => {
    const { card, hold, main, core, next, gone } = goneSetup();
    gone(0);
    vi.advanceTimersByTime(0);
    const cover = gone(1);
    vi.advanceTimersByTime(0);
    Object.assign(hold, { held: false, cover: null });
    cover.el.remove();
    next._onSettled();
    expect(card.parentNode).toBe(main);
    expect(core.view.nextArticleCard).toBe(card);
  });
});
