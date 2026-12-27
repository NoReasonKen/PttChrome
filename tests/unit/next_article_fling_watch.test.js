// @unit-env browser
// A strong pull's fling after the next article opened (src/js/next_article.js,
// "Stopping the fling"; docs/next-article.md). On Android the fling outlives
// `.main`'s lock and, once the lock lifts, carries the new article down from
// its top. After a pull the lock holds on, the article at its top, until the
// reader's own input (a touch, a click, the wheel, a key) or the fling budget
// after the release; a watch then puts the lock back each time `.main`
// scrolls down with no input of the reader's, for _flingWatchMs.
// real-input: tests/e2e/offline/mobile_next_article_fling.offline.spec.js
import {
  NextArticle,
  NEXT_ARTICLE_ID,
  NEXT_ARTICLE_VEIL_ID,
} from "../../src/js/next_article";
import { keepShownList } from "./helpers/shown_list_fake";
import { stillLine } from "./helpers/ptt_line";
import mainCss from "../../src/css/main.css?raw";
import { setupI18n } from "../../src/js/i18n";

const ROWS = 24;
const listRow = (num, author, title) =>
  String(num).padStart(7) +
  "    " +
  " 9/01 " +
  author.padEnd(13) +
  "□ " +
  title;

let host;
let style;
let next;
beforeAll(() => setupI18n());
beforeEach(() => {
  style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
});
afterEach(() => {
  vi.useRealTimers();
  if (next) next._endFlingWatch();
  next = null;
  host.remove();
  style.remove();
  for (const el of document.querySelectorAll("#" + NEXT_ARTICLE_VEIL_ID))
    el.remove();
});

// An easy-reading article read to its end over a seen list, as next_article_dom.test.js.
function setup() {
  host = document.createElement("div");
  document.body.appendChild(host);
  const main = document.createElement("div");
  main.className = "main";
  main.style.cssText = "height:200px;overflow-y:auto";
  const screenRoot = document.createElement("div");
  screenRoot.id = "screenRoot";
  const mc = document.createElement("div");
  mc.id = "mainContainer";
  mc.style.height = "1000px";
  screenRoot.appendChild(mc);
  main.appendChild(screenRoot);
  host.appendChild(main);
  const list = Array.from({ length: ROWS }, () => "");
  list[0] = "【板主:someone】                  看板《C_Chat》";
  list[3] = listRow(101, "alice", "[閒聊] 第一篇");
  list[4] = listRow(102, "bob", "[問題] 第二篇");
  list[ROWS - 1] =
    " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";
  const article = Array.from({ length: ROWS }, () => "");
  article[ROWS - 1] =
    "  瀏覽 第 3/3 頁 (100%)  目前顯示: 第 45~66 行  (y)回應(X%)推文(h)說明(←)離開 ";
  let frame = { t: list, pageState: 2 };
  let settled = null;
  const starts = [];
  const core = {
    pttLine: stillLine(),
    easyReading: {
      _enabled: true,
      _functionMode: false,
      _reverse: null,
      easyReadingReachedPageEnd: true,
    },
    buf: {
      rows: ROWS,
      cols: 80,
      cur_y: 3,
      pageLines: [],
      get pageState() {
        return frame.pageState;
      },
      getRowText: (r) => frame.t[r],
      addEventListener: (name, fn) =>
        name === "screenSettled" && (settled = fn),
    },
    view: {
      mainDisplay: main,
      screenRoot,
      chh: 20,
      _articleBoard: null,
      currentLineIndex: () => 40,
    },
    commandQueue: { idle: true },
    aidNavigation: {
      openRow(board, row, onEnd) {
        starts.push(onEnd);
        return true;
      },
    },
  };
  keepShownList(core, [list[3], list[4]]);
  next = new NextArticle(core);
  settled();
  frame = { t: article, pageState: 3 };
  core.buf.pageLines = [[]];
  Object.assign(core.view, {
    _articleBoard: "C_Chat",
    _articleAuthor: "alice",
    _articleTitle: "[閒聊] 第一篇",
  });
  settled();
  return { core, main, starts, settled };
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const locked = (main) => main.classList.contains("nextArticleStill");

// The next article opens and easy reading paints it: the veil drops and
// `.main` is at its top. `pull`: opened by a pull's release (openFromPull),
// else by a tap on the card.
async function openNext({ pull = true, budget } = {}) {
  const t = setup();
  if (budget != null) next._flingBudgetMs = budget;
  t.main.scrollTop = 800;
  if (pull) expect(next.openFromPull()).toBe(true);
  else
    document
      .getElementById(NEXT_ARTICLE_ID)
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(locked(t.main)).toBe(true);
  t.core.easyReading.easyReadingReachedPageEnd = false;
  t.starts[0]({ ok: true });
  await nextFrame();
  await nextFrame();
  expect(t.main.scrollTop).toBe(0);
  return t;
}

// `.main` moves down (the fling's tail, or a scroll the app makes), and its
// scroll event arrives.
async function drift(main, px) {
  const seen = new Promise((r) =>
    main.addEventListener("scroll", r, { once: true }),
  );
  main.scrollTop = px;
  await seen;
}

// Only the hold's and the watch's timers are faked: frames and scroll events
// stay real.
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

const INPUTS = [
  ["手指放上去", () => new TouchEvent("touchstart", { bubbles: true })],
  ["滑鼠按下", () => new PointerEvent("pointerdown", { bubbles: true })],
  ["轉滾輪", () => new WheelEvent("wheel", { bubbles: true, deltaY: 100 })],
  [
    "按鍵",
    () => new KeyboardEvent("keydown", { bubbles: true, key: "PageDown" }),
  ],
];

test("拉的放手開好 ⇒ 停在頂端鎖著，直到甩動的時間用完才放開，放開時不跳", async () => {
  fakeTimers();
  const { main } = await openNext({ budget: 2500 });
  expect(locked(main)).toBe(true);
  vi.advanceTimersByTime(2000);
  expect(locked(main)).toBe(true);
  expect(main.scrollTop).toBe(0);
  vi.advanceTimersByTime(500);
  expect(locked(main)).toBe(false);
  expect(main.scrollTop).toBe(0);
});

test("鎖著的時候程式捲動（好讀翻頁、還原位置）照樣有效", async () => {
  const { main } = await openNext();
  expect(locked(main)).toBe(true);
  await drift(main, 300);
  expect(main.scrollTop).toBe(300);
  expect(locked(main)).toBe(true);
});

for (const [name, event] of INPUTS) {
  test(`鎖著的時候讀者自己動了（${name}）⇒ 馬上放開，之後的捲動是讀者的`, async () => {
    const { main } = await openNext();
    expect(locked(main)).toBe(true);
    // The reader's input reaches document from wherever it lands.
    main.dispatchEvent(event());
    expect(locked(main)).toBe(false);
    expect(next._flingWatch).toBeFalsy();
    await drift(main, 120);
    expect(locked(main)).toBe(false);
    expect(main.scrollTop).toBe(120);
  });
}

test("點卡片開的（沒有甩動）⇒ 開好就放開，不鎖也不看", async () => {
  const { main } = await openNext({ pull: false });
  expect(locked(main)).toBe(false);
  expect(next._flingWatch).toBeFalsy();
  await drift(main, 120);
  expect(main.scrollTop).toBe(120);
});

test("甩動比預算還長，放開後又把新文章往下帶 ⇒ 鎖回去、回到頂端，過一下再放開；又被帶 ⇒ 鎖得更久", async () => {
  fakeTimers();
  const { main } = await openNext({ budget: 0 });
  expect(locked(main)).toBe(false);
  await drift(main, 6);
  expect(locked(main)).toBe(true);
  expect(main.scrollTop).toBe(0);
  vi.advanceTimersByTime(79);
  expect(locked(main)).toBe(true);
  vi.advanceTimersByTime(1);
  expect(locked(main)).toBe(false);
  await drift(main, 3);
  expect(locked(main)).toBe(true);
  expect(main.scrollTop).toBe(0);
  vi.advanceTimersByTime(159);
  expect(locked(main)).toBe(true);
  vi.advanceTimersByTime(1);
  expect(locked(main)).toBe(false);
});

for (const [name, event] of INPUTS) {
  test(`看著甩動的時候讀者自己動了（${name}）⇒ 不再管；鎖回去的話馬上放開`, async () => {
    const { main } = await openNext({ budget: 0 });
    await drift(main, 6);
    expect(locked(main)).toBe(true);
    main.dispatchEvent(event());
    expect(locked(main)).toBe(false);
    await drift(main, 120);
    expect(locked(main)).toBe(false);
    expect(main.scrollTop).toBe(120);
  });
}

test("預算用完後再看 3 秒，之後不再管", async () => {
  fakeTimers();
  const { main } = await openNext({ budget: 2500 });
  vi.advanceTimersByTime(2500 + 3000);
  expect(next._flingWatch).toBeFalsy();
  await drift(main, 120);
  expect(locked(main)).toBe(false);
  expect(main.scrollTop).toBe(120);
});

test("看著的時候已經換成別篇（返回）⇒ 那邊的捲動不是甩動，不管", async () => {
  const { core, main } = await openNext({ budget: 0 });
  core.view._articleTitle = "[閒聊] 返回的那篇";
  await drift(main, 120);
  expect(locked(main)).toBe(false);
  expect(main.scrollTop).toBe(120);
  expect(next._flingWatch).toBeFalsy();
});

test("拉了但開失敗 ⇒ 留在原位，不鎖也不看", async () => {
  const { main, starts } = setup();
  main.scrollTop = 500;
  expect(next.openFromPull()).toBe(true);
  starts[0]({ ok: false });
  expect(locked(main)).toBe(false);
  expect(main.scrollTop).toBe(500);
  expect(next._flingWatch).toBeFalsy();
  await drift(main, 520);
  expect(locked(main)).toBe(false);
  expect(main.scrollTop).toBe(520);
});

test("鎖著的時候又開下一篇（點卡片）⇒ 舊的鎖不再管，開好就放開", async () => {
  const { main } = await openNext();
  next._still();
  expect(next._flingWatch).toBeFalsy();
  expect(locked(main)).toBe(true);
  next._unstill(true);
  expect(locked(main)).toBe(false);
  expect(next._flingWatch).toBeFalsy();
});
