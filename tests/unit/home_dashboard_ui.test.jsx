// @unit-env browser
// real-input: tests/e2e/offline/home_dashboard.offline.spec.js
//   （page.mouse／keyboard；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 首頁儀表板的外殼（src/components/HomeDashboard）。鎖：
//  1. 只照 homeDashboard.state 畫：不可見就不畫；卡片、未讀標記、狀態文字、新信、最近看板；
//  2. 點卡片／最近看板 → openBoard，「更新」→ fetchFavorites，新信 → openMail；沒有切回原生畫面的按鈕（#191）；
//  3. mousedown preventDefault（不搶 #t 焦點 ⇒ 打字照常送 PTT）、滑鼠事件不外洩到 window；
//  4. #homeDashboard 被 App 的滑鼠入口認得（isMainViewTarget），滾輪才不會變成翻頁；
//  5. 捲動位置是閱讀紀錄的 home 紀錄：點看板離開、回來時捲回同一張卡片（真版面量）。
import { render, fireEvent, act } from "@testing-library/react";
import { HomeDashboard } from "../../src/components/HomeDashboard";
import {
  HOME_DASHBOARD_ID,
  HomeDashboard as HomeController,
  homeAnchorOf,
  applyHomeAnchor,
} from "../../src/js/home_dashboard";
import { MainView } from "../../src/components/MainView";
import { MobileAppBar } from "../../src/components/MobileAppBar";
import { MainView as MainViewController, isMainViewTarget } from "../../src/js/main_view";
import { recordFor } from "../../src/js/reading_record";
import { setupI18n, i18n } from "../../src/js/i18n";

import homeCss from "../../src/components/HomeDashboard/HomeDashboard.css?raw";

beforeAll(() => {
  setupI18n();
});

function fakeHome(state) {
  const listeners = new Set();
  const home = {
    state: {
      visible: true,
      fetching: false,
      boards: null,
      savedAt: null,
      recents: [],
      newMail: false,
      ...state,
    },
    onChange(fn) {
      listeners.add(fn);
      fn(home.state);
      return () => listeners.delete(fn);
    },
    push(patch) {
      home.state = { ...home.state, ...patch };
      listeners.forEach((fn) => fn(home.state));
    },
    openBoard: vi.fn(),
    openMail: vi.fn(),
    openBoardGroups: vi.fn(),
    openUsers: vi.fn(),
    refresh: vi.fn(),
    applyPendingViewport: vi.fn(),
  };
  return home;
}

const root = () => document.getElementById(HOME_DASHBOARD_ID);
const q = (sel) => document.querySelector(sel);

test("不可見就不畫；可見時跟著 state 更新", () => {
  const home = fakeHome({ visible: false });
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  expect(root()).toBeNull();
  act(() => home.push({ visible: true }));
  expect(root()).not.toBeNull();
  expect(q("[data-home-not-loaded]")).not.toBeNull();
  act(() => home.push({ visible: false }));
  expect(root()).toBeNull();
});

test("卡片：板名、敘述、未讀標記；點卡片 → openBoard", () => {
  const home = fakeHome({
    boards: [
      { name: "C_Chat", desc: "[希洽] 閒聊", unread: true },
      { name: "Stock", desc: "", unread: false },
    ],
    savedAt: new Date(2026, 9, 18, 9, 5).getTime(),
  });
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  const cards = document.querySelectorAll("[data-home-board]");
  expect([...cards].map((c) => c.getAttribute("data-home-board"))).toEqual(["C_Chat", "Stock"]);
  expect(cards[0].hasAttribute("data-unread")).toBe(true);
  expect(cards[0].textContent).toContain(i18n("home_unread"));
  expect(cards[1].hasAttribute("data-unread")).toBe(false);
  expect(q("[data-home-status]").textContent).toContain("09:05");
  fireEvent.click(cards[0]);
  expect(home.openBoard).toHaveBeenCalledWith("C_Chat");
});

test("抓過但是空的 ⇒ 空清單提示；更新中 ⇒ 狀態文字、更新鈕反灰", () => {
  const home = fakeHome({ boards: [], fetching: true });
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  expect(root().textContent).toContain(i18n("home_noFavorites"));
  expect(q("[data-home-status]").textContent).toBe(i18n("home_updating"));
  expect(q("[data-home-refresh]").disabled).toBe(true);
});

test("按鈕接到控制器：更新、新信、最近看板", () => {
  const home = fakeHome({ newMail: true, recents: ["Gossiping"] });
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  fireEvent.click(q("[data-home-refresh]"));
  expect(home.refresh).toHaveBeenCalledWith("button");
  fireEvent.click(q("[data-home-mail]"));
  expect(home.openMail).toHaveBeenCalled();
  fireEvent.click(q('[data-home-recent="Gossiping"]'));
  expect(home.openBoard).toHaveBeenCalledWith("Gossiping");
});

// #229: one entrance to the board groups, shown whether favorites are loaded or not.
test("分組討論區鈕 → openBoardGroups", () => {
  const home = fakeHome();
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  const button = q("[data-home-board-groups]");
  expect(button.textContent).toBe(i18n("home_boardGroups"));
  fireEvent.click(button);
  expect(home.openBoardGroups).toHaveBeenCalled();
});

// #199: one entrance to the online user list, beside the board groups.
test("線上使用者鈕 → openUsers", () => {
  const home = fakeHome({ boards: [] });
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  const button = q("[data-home-users]");
  expect(button.textContent).toBe(i18n("home_users"));
  fireEvent.click(button);
  expect(home.openUsers).toHaveBeenCalled();
});

// Easy reading is one switch (#191): no control on the dashboard shows PTT's
// main menu. Keys at home do only what easy reading presents (s, h), so the
// hint names those and never says typing operates the main menu.
test("桌機：沒有「原生主選單」鈕；提示只講 s／h，不說打字會操作主功能表", () => {
  render(<HomeDashboard pttchrome={{ homeDashboard: fakeHome({ newMail: true }) }} />);
  expect(q(".homeHeader")).not.toBeNull();
  expect(q("[data-home-native]")).toBeNull();
  const hint = q(".homeHint").textContent;
  expect(hint).toBe(i18n("home_hint"));
  expect(hint).not.toMatch(/原生|native|主功能表|main menu/i);
  expect(hint).toMatch(/\bs\b/);
  expect(hint).toMatch(/\bh\b/);
});

test("mousedown 不搶焦點、滑鼠事件不外洩到 window", () => {
  const home = fakeHome({ boards: [{ name: "C_Chat", desc: "", unread: false }] });
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  const seen = [];
  const spy = (e) => seen.push(e.type);
  for (const t of ["mousedown", "mouseup", "click"]) window.addEventListener(t, spy);
  try {
    const card = q("[data-home-board]");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    card.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.mouseUp(card);
    fireEvent.click(card);
    // 面板空白處也一樣（點空白不是點終端機）。
    const bg = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    root().dispatchEvent(bg);
    expect(bg.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
  } finally {
    for (const t of ["mousedown", "mouseup", "click"]) window.removeEventListener(t, spy);
  }
});

test("isMainViewTarget：面板裡的節點才算", () => {
  const home = fakeHome({ boards: [{ name: "C_Chat", desc: "", unread: false }] });
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  expect(isMainViewTarget(q("[data-home-board]"))).toBe(true);
  expect(isMainViewTarget(document.body)).toBe(false);
  expect(isMainViewTarget(null)).toBe(false);
});

test("手機：讓開 App Bar 與底部工具列，不顯示桌機打字提示", () => {
  const home = fakeHome({});
  render(<HomeDashboard pttchrome={{ homeDashboard: home, mobile: true }} />);
  expect(root().hasAttribute("data-mobile")).toBe(true);
  expect(root().textContent).not.toContain(i18n("home_hint"));
  const rect = root().getBoundingClientRect();
  expect(rect.top).toBeGreaterThanOrEqual(48);
  expect(window.innerHeight - rect.bottom).toBeGreaterThanOrEqual(48);
});

test("手機：不畫大標題（在 App Bar）；「開信箱」一直都在，有新信時加註", () => {
  const home = fakeHome({});
  const { unmount } = render(<HomeDashboard pttchrome={{ homeDashboard: home, mobile: true }} />);
  expect(root().querySelector(".homeTitle")).toBeNull();
  expect(root().querySelector("[data-home-native]")).toBeNull();
  const mail = root().querySelector(".homeHeader [data-home-mail]");
  expect(mail).not.toBeNull();
  expect(mail.textContent).toBe(i18n("home_openMail"));
  expect(mail.hasAttribute("data-new-mail")).toBe(false);
  fireEvent.click(mail);
  expect(home.openMail).toHaveBeenCalled();
  unmount();
  render(<HomeDashboard pttchrome={{ homeDashboard: fakeHome({ newMail: true }), mobile: true }} />);
  const newMail = root().querySelector(".homeHeader [data-home-mail]");
  expect(newMail.textContent).toBe(i18n("home_openMail"));
  expect(newMail.hasAttribute("data-new-mail")).toBe(true);
  expect(root().querySelector(".homeTitle")).toBeNull();
});

test("桌機：沒有新信也有「開信箱」", () => {
  const home = fakeHome({});
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  fireEvent.click(q(".homeHeader [data-home-mail]"));
  expect(home.openMail).toHaveBeenCalled();
});

// ── 閱讀紀錄：真控制器＋真版面 ─────────────────────────────────────────────────
const ROWS = 24;
function menuFrame() {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【主功能表】     批踢踢實業坊";
  rowTexts[13] = " ".repeat(20) + "> (F)avorite     【 我 的 最愛 】";
  rowTexts[ROWS - 1] = " 主選單   10/9 週五 13:31 | someone ";
  return rowTexts;
}
function listFrame() {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【板主:someone】                  看板《Board30》";
  rowTexts[ROWS - 1] = " 文章選讀  (y)回應(X)推文(^X)轉錄 ";
  return rowTexts;
}
function realHome() {
  let rows = menuFrame();
  let settled = null;
  const core = {
    conn: { isConnected: true },
    buf: {
      rows: ROWS,
      cols: 80,
      cur_x: 20,
      cur_y: 13,
      pageState: 1,
      getRowText: (r) => rows[r],
      isCursorOnInputField: () => false,
      addEventListener: (name, fn) => (settled = fn),
    },
    view: { flashListHint: () => {} },
    commandQueue: { enqueue: () => {}, idle: true },
  };
  const home = new HomeController(core);
  core.homeDashboard = home;
  // 抓過了（TTL 內不自動抓）。
  home._state.fetchedAt = Date.now();
  const show = (r) => act(() => {
    rows = r;
    settled();
  });
  return { core, home, show };
}
const manyBoards = (from, to) => {
  const out = [];
  for (let n = from; n <= to; ++n) out.push({ name: "Board" + n, desc: "看板 " + n, unread: n % 3 === 0 });
  return out;
};
const cardTop = (name) =>
  q('[data-home-board="' + name + '"]').getBoundingClientRect().top - root().getBoundingClientRect().top;

test("閱讀紀錄：捲到中段點看板 → 離開 → 回來時捲回同一張卡片（清單前面多了也一樣）", () => {
  const { home, show } = realHome();
  act(() => home._set({ boards: manyBoards(1, 300) }));
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  show(menuFrame());
  const el = root();
  expect(el.scrollHeight).toBeGreaterThan(el.clientHeight * 2);
  el.scrollTop = q('[data-home-board="Board90"]').offsetTop - 7;
  const before = homeAnchorOf(el);
  expect(before.key).toMatch(/^board:Board/);
  const anchorName = before.key.slice("board:".length);
  const offset = cardTop(anchorName);

  // 點看板：submitSearch 領的 'board-search' 書籤（這裡直接走閱讀紀錄，送鍵在 home_dashboard.test）。
  const bm = recordFor(home._core).begin("board-search");
  show(listFrame());
  expect(root()).toBeNull();
  recordFor(home._core).end(bm, "done");
  // 不在首頁時清單被換掉（例如別處更新了最愛）：前面多了 12 個板。
  act(() => home._set({ boards: manyBoards(-11, 300) }));
  show(menuFrame());
  expect(root()).not.toBeNull();
  expect(Math.abs(cardTop(anchorName) - offset)).toBeLessThanOrEqual(1);
  expect(home._pendingViewport).toBeNull();
});

test("閱讀紀錄：那張卡片不在了 ⇒ 不動（認不出就不還原）；沒捲過 ⇒ 回頂端", () => {
  const { home, show } = realHome();
  act(() => home._set({ boards: manyBoards(1, 300) }));
  render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  show(menuFrame());
  const el = root();
  expect(applyHomeAnchor(el, { kind: "home", key: "board:NoSuch", offset: 0, scrollTop: 500 })).toBe(false);
  expect(el.scrollTop).toBe(0);
  el.scrollTop = 200;
  expect(applyHomeAnchor(el, { kind: "home", key: null, offset: 0, scrollTop: 0 })).toBe(true);
  expect(el.scrollTop).toBe(0);
  expect(homeAnchorOf(el)).toEqual({ kind: "home", key: null, offset: 0, scrollTop: 0 });
});

test("reading position measures the dashboard being shown when another comes earlier in the document", () => {
  // A second dashboard copy (for example a stacked-page layer) earlier in the
  // document must not be mistaken for the real one.
  const decoy = document.createElement("div");
  decoy.id = HOME_DASHBOARD_ID;
  document.body.prepend(decoy);
  const { home, show } = realHome();
  act(() => home._set({ boards: manyBoards(1, 300) }));
  const { container } = render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  show(menuFrame());
  const el = container.querySelector(".homeDashboard");
  el.scrollTop = el.querySelector('[data-home-board="Board90"]').offsetTop - 7;
  expect(home.readingPosition()).toEqual(homeAnchorOf(el));
  expect(home.readingPosition().key).toMatch(/^board:Board/);
  expect(home.rootElement()).toBe(el);
  decoy.remove();
});

test("another dashboard copy unmounting leaves the shown dashboard registered", () => {
  const { home, show } = realHome();
  const { container } = render(<HomeDashboard pttchrome={{ homeDashboard: home }} />);
  show(menuFrame());
  const el = container.querySelector(".homeDashboard");
  const copy = document.createElement("div");
  document.body.append(copy);
  home.detachRoot(copy);
  expect(home.rootElement()).toBe(el);
  copy.remove();
});

test("新信閃動由 data-new-mail 驅動；CSS 有 reduced-motion 時關動畫、留穩定的紅底、沒有紅框或光圈（#325）", () => {
  expect(homeCss).toMatch(/\.homeMail\[data-new-mail\][^}]*animation:\s*homeMailPulse/);
  const reduced = homeCss.match(/prefers-reduced-motion: reduce\) \{[^}]*\}[^}]*\}/)[0];
  expect(reduced).toMatch(/\.homeMail\[data-new-mail\][^}]*animation:\s*none/);
  expect(reduced).toMatch(/background:\s*#d71f1f/);
  expect(reduced).not.toMatch(/box-shadow|border/);
});

// ── The main view (#596): the dashboard is its first tab ─────────────────────
const NEWS_ROWS = Array.from({ length: 80 }, (_, i) => i + 1);
const News = () => (
  <div>
    {NEWS_ROWS.map((n) => (
      <p key={n} data-main-view-row={n} style={{ height: 40, margin: 0 }}>
        {n}
      </p>
    ))}
  </div>
);
function realMainView({ mobile, tabs = [] }) {
  const real = realHome();
  const { core } = real;
  Object.assign(core, {
    mobile,
    onMobileChange: () => () => {},
    onScreenContextChange: () => () => {},
    onBusyChange: () => () => {},
  });
  core.mainView = new MainViewController(core);
  tabs.forEach((tab) => core.mainView.register(tab));
  act(() => real.home._set({ boards: manyBoards(1, 6), savedAt: 0 }));
  const drawn = render(
    <>
      <MainView pttchrome={core} />
      <MobileAppBar pttchrome={core} />
    </>,
  );
  real.show(menuFrame());
  return { ...real, ...drawn, mainView: core.mainView };
}
const newsTab = (more) => ({ id: "news", title: "home_recents", icon: "M0 0h24v24H0z", View: News, refresh: () => true, ...more });
const newsPage = () => q('[data-main-view-page="news"]');
const strip = () => q(".mainViewTabs");
const onScreen = (el) => {
  const r = el.getBoundingClientRect();
  return getComputedStyle(el).visibility === "visible" && r.left < window.innerWidth && r.right > 0;
};

test.each([true, false])("the main view with the dashboard alone is the dashboard, unchanged (mobile: %s)", (mobile) => {
  const { core, container } = realMainView({ mobile });
  const drawn = container.querySelector(".homeDashboard").outerHTML;
  const bare = render(<HomeDashboard pttchrome={core} />);
  expect(drawn).toBe(bare.container.innerHTML);
  expect(container.querySelectorAll(".mainViewTabs, .mainViewPage")).toHaveLength(0);
  if (mobile) {
    expect(q("#mobileAppBar .mobileAppBarText").innerHTML).toBe(
      '<div class="mobileAppBarTitle" data-key="__title">' + i18n("home_title") + "</div>",
    );
  } else expect(root().getBoundingClientRect().top).toBe(0);
});

test("two tabs on the phone: the App Bar holds the strip, the current tab with its name, the other its icon", () => {
  const { mainView } = realMainView({ mobile: true, tabs: [newsTab()] });
  expect(strip().closest("#mobileAppBar")).not.toBeNull();
  const bar = q("#mobileAppBar").getBoundingClientRect();
  expect(bar.height).toBe(64);
  const tabs = () => [...strip().querySelectorAll('[role="tab"]')];
  expect(tabs().map((t) => [t.textContent, t.getAttribute("aria-label"), t.getAttribute("aria-selected")])).toEqual([
    [i18n("home_title"), i18n("home_title"), "true"],
    ["", i18n("home_recents"), "false"],
  ]);
  for (const tab of tabs()) {
    expect(tab.querySelector("svg")).not.toBeNull();
    const box = tab.getBoundingClientRect();
    expect(box.width).toBeGreaterThanOrEqual(64);
    expect(box.bottom).toBeLessThanOrEqual(bar.bottom);
  }
  fireEvent.click(tabs()[1]);
  expect(mainView.state.shown).toBe("news");
  expect(tabs().map((t) => t.textContent)).toEqual(["", i18n("home_recents")]);
});

test("the tab beside the shown one is off the screen and inert, and has the dashboard's box", async () => {
  const { mainView } = realMainView({ mobile: true, tabs: [newsTab()] });
  const box = root().getBoundingClientRect();
  expect([onScreen(root()), onScreen(newsPage())]).toEqual([true, false]);
  expect([root().inert, newsPage().inert]).toEqual([false, true]);
  act(() => void mainView.switchTo("news"));
  await vi.waitFor(() => expect(onScreen(root())).toBe(false));
  expect([root().inert, newsPage().inert]).toEqual([true, false]);
  const { left, top, right, bottom } = newsPage().getBoundingClientRect();
  expect([left, top, right, bottom]).toEqual([box.left, box.top, box.right, box.bottom]);
});

test("each tab keeps its place, also while PTT is away from its main menu", async () => {
  const { home, mainView, show } = realMainView({ mobile: true, tabs: [newsTab()] });
  act(() => home._set({ boards: manyBoards(1, 300) }));
  root().scrollTop = 500;
  act(() => void mainView.switchTo("news"));
  newsPage().scrollTop = 700;
  act(() => void mainView.switchTo("home"));
  expect(root().scrollTop).toBe(500);
  act(() => void mainView.switchTo("news"));
  show(listFrame());
  expect(onScreen(newsPage())).toBe(false);
  expect(newsPage().inert).toBe(true);
  show(menuFrame());
  await vi.waitFor(() => expect(onScreen(newsPage())).toBe(true));
  expect(newsPage().scrollTop).toBe(700);
});

test("two tabs on a desktop: the strip is on top of the page, takes the title's place and switches at once", () => {
  realMainView({ mobile: false, tabs: [newsTab()] });
  expect(strip().closest("#mobileAppBar")).toBeNull();
  const bar = strip().getBoundingClientRect();
  expect([bar.top, bar.height]).toEqual([0, 64]);
  expect(root().getBoundingClientRect().top).toBe(64);
  expect(q(".homeTitle")).toBeNull();
  fireEvent.click(strip().querySelectorAll('[role="tab"]')[1]);
  expect([onScreen(root()), onScreen(newsPage())]).toEqual([false, true]);
  expect(newsPage().getBoundingClientRect().left).toBe(0);
});

test("a click on another tab's page or on the strip stays in the main view and leaves the focus", () => {
  realMainView({ mobile: false, tabs: [newsTab()] });
  const seen = [];
  const spy = (e) => seen.push(e.type);
  const types = ["mousedown", "mouseup", "click"];
  for (const t of types) window.addEventListener(t, spy);
  try {
    for (const el of [strip().querySelector("svg"), newsPage().querySelector("p")]) {
      expect(fireEvent.mouseDown(el)).toBe(false);
      fireEvent.mouseUp(el);
      fireEvent.click(el);
    }
    expect(seen).toEqual([]);
  } finally {
    for (const t of types) window.removeEventListener(t, spy);
  }
});

test("a row of another tab holds the reading position like a board's card", () => {
  const { mainView } = realMainView({ mobile: true, tabs: [newsTab()] });
  act(() => void mainView.switchTo("news"));
  newsPage().scrollTop = 410;
  const at = homeAnchorOf(newsPage());
  expect(at).toMatchObject({ key: "row:11", offset: -10 });
  newsPage().scrollTop = 0;
  expect(applyHomeAnchor(newsPage(), at)).toBe(true);
  expect(newsPage().scrollTop).toBe(410);
});

test("a tab is told when the reader comes to it: a switch, and the main view shown again with it", () => {
  const entered = vi.fn();
  const { mainView, show } = realMainView({ mobile: true, tabs: [newsTab({ entered })] });
  expect(entered).toHaveBeenCalledTimes(0);
  act(() => void mainView.switchTo("news"));
  expect(entered).toHaveBeenCalledTimes(1);
  show(listFrame());
  expect(entered).toHaveBeenCalledTimes(1);
  show(menuFrame());
  expect(entered).toHaveBeenCalledTimes(2);
});
