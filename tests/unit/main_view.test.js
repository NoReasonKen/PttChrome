// @unit-env browser
// real-input: tests/e2e/usage/main_view_tabs.usage.spec.js
// The main view's controller (src/js/main_view.js, docs/home-dashboard.md "Main view"):
// tabs side by side, the home dashboard first. It answers which tab is shown, what lies
// beside it, where Back goes and what a refresh acts on, on the real page as on its live copy.
import { MainView, isMainViewTarget } from "../../src/js/main_view";

const tabOf = (id, more) => ({ id, title: id + "_title", icon: "M0 0h24v24H0z", View: () => null, refresh: vi.fn(() => true), ...more });

function fakeCore({ mobile = true, visible = true } = {}) {
  const listeners = new Set();
  const home = {
    state: { visible },
    root: null,
    onChange(fn) {
      listeners.add(fn);
      fn(home.state);
      return () => listeners.delete(fn);
    },
    show(visible) {
      home.state = { visible };
      listeners.forEach((fn) => fn(home.state));
    },
    rootElement: () => home.root,
    ownsInput: () => home.state.visible,
  };
  const core = {
    mobile,
    homeDashboard: home,
    layer: null,
    released: 0,
    navigationStack: {
      shownLayer: () => core.layer,
      holdSwap: () => () => ++core.released,
    },
  };
  return core;
}

function mainView(tabs = [], opts) {
  const core = fakeCore(opts);
  const view = new MainView(core);
  tabs.forEach((tab) => view.register(tab));
  return { core, view };
}

afterEach(() => {
  document.body.innerHTML = "";
});

// The pages a renderer would draw, for the motion between them.
function drawPages(core, view, ids) {
  const page = () => {
    const el = document.createElement("div");
    el.style.cssText = "position:fixed;inset:0;overflow:auto";
    document.body.appendChild(el);
    return el;
  };
  core.homeDashboard.root = page();
  const pages = { home: core.homeDashboard.root };
  for (const id of ids) view.attachPage(id, (pages[id] = page()));
  return pages;
}

const slidOver = (el) => vi.waitFor(() => expect(el.style.translate).toBe(""), 2000);

test("the home dashboard is the first tab, shown at the start", () => {
  const { view } = mainView();
  expect(view.state.tabs.map((t) => t.id)).toEqual(["home"]);
  expect(view.state).toMatchObject({ shown: "home", visible: true });
  expect(view.tabbed).toBe(false);
});

test("tabs stand in the order they were registered; an id registers once", () => {
  const { view } = mainView([tabOf("news"), tabOf("third")]);
  expect(view.state.tabs.map((t) => t.id)).toEqual(["home", "news", "third"]);
  expect(view.tabbed).toBe(true);
  expect(() => view.register(tabOf("news"))).toThrow(/news/);
});

test("switching tells who listens; the shown or an unknown tab changes nothing", () => {
  const { view } = mainView([tabOf("news")]);
  const seen = [];
  view.onChange((s) => seen.push(s.shown));
  expect(view.switchTo("news")).toBe(true);
  expect(view.switchTo("news")).toBe(false);
  expect(view.switchTo("nowhere")).toBe(false);
  expect(seen).toEqual(["home", "news"]);
});

test("a tab hears how the reader came to it: by a switch, or with the main view shown again", () => {
  const how = [];
  const news = tabOf("news", { entered: (h) => how.push(h) });
  const { core, view } = mainView([news, tabOf("third")]);
  view.switchTo("news");
  expect(how).toEqual(["switch"]);
  // An article opened from the tab, and the way back from it.
  core.homeDashboard.show(false);
  core.homeDashboard.show(true);
  expect(how).toEqual(["switch", "shown"]);
  view.switchTo("third");
  view.switchTo("news");
  expect(how).toEqual(["switch", "shown", "switch"]);
  // On the live copy a Back revealed.
  core.homeDashboard.show(false);
  core.layer = { mainViewPage: () => null };
  view.switchTo("third");
  view.switchTo("news");
  expect(how).toEqual(["switch", "shown", "switch", "switch"]);
});

test("nothing lies beside the first tab on the left or the last one on the right", () => {
  const { view } = mainView([tabOf("news"), tabOf("third")]);
  const beside = () => [view.neighbour(-1)?.id ?? null, view.neighbour(1)?.id ?? null];
  expect(beside()).toEqual([null, "news"]);
  view.switchTo("news");
  expect(beside()).toEqual(["home", "third"]);
  view.switchTo("third");
  expect(beside()).toEqual(["news", null]);
});

test("Back goes to the first tab from any other, and is not taken on the first", () => {
  const { view } = mainView([tabOf("news"), tabOf("third")]);
  expect(view.back()).toBe(false);
  view.switchTo("third");
  expect(view.back()).toBe(true);
  expect(view.state.shown).toBe("home");
  expect(view.back()).toBe(false);
});

test("off the screen, Back and a refresh are not the main view's; the tab stays for its return", () => {
  const news = tabOf("news");
  const { core, view } = mainView([news]);
  view.switchTo("news");
  core.homeDashboard.show(false);
  expect(view.state.visible).toBe(false);
  expect(view.back()).toBe(false);
  expect(view.refreshTarget()).toBeNull();
  core.homeDashboard.show(true);
  expect(view.state).toMatchObject({ visible: true, shown: "news" });
});

test("a refresh is the shown tab's; the dashboard keeps its own", () => {
  const news = tabOf("news");
  const { view } = mainView([news]);
  expect(view.refreshTarget()).toBeNull();
  view.switchTo("news");
  expect(view.refreshTarget()).toBe(news);
});

test("on the live copy under a page left, the tabs answer as on the real page", () => {
  const news = tabOf("news");
  const { core, view } = mainView([news]);
  view.switchTo("news");
  core.homeDashboard.show(false);
  const copy = document.createElement("div");
  core.layer = { mainViewPage: () => copy };
  expect(view.refreshTarget()).toBe(news);
  expect(view.back()).toBe(true);
  expect(view.state.shown).toBe("home");
  // Another page's layer is not the main view.
  view.switchTo("news");
  core.layer = {};
  expect(view.refreshTarget()).toBeNull();
  expect(view.back()).toBe(false);
});

test("a finger moves both pages; let go far enough, the next tab stays, else the shown one", async () => {
  const { core, view } = mainView([tabOf("news")]);
  const { home, news } = drawPages(core, view, ["news"]);
  const width = window.innerWidth;
  expect(view.swipe(home)).toEqual({ prev: false, next: true });
  view.drag(1, 100);
  expect(home.style.translate).toBe("-100px");
  expect(news.style.translate).toBe(width - 100 + "px");
  view.release(false);
  expect(view.state.shown).toBe("home");
  await slidOver(news);

  view.drag(1, 300);
  view.release(true);
  expect(view.state.shown).toBe("news");
  await slidOver(news);
  expect(home.style.translate).toBe("");
  expect(view.swipe(news)).toEqual({ prev: true, next: false });
  expect(core.released).toBe(2);
});

test("past the first or last tab a drag moves nothing", () => {
  const { core, view } = mainView([tabOf("news")]);
  const { home } = drawPages(core, view, ["news"]);
  view.drag(-1, 100);
  expect(home.style.translate).toBe("");
  view.release(true);
  expect(view.state.shown).toBe("home");
});

test("a new touch lands a slide under way at once", () => {
  const { core, view } = mainView([tabOf("news")]);
  const { home, news } = drawPages(core, view, ["news"]);
  view.drag(1, 300);
  view.release(true);
  view.land();
  expect([home.style.translate, news.style.translate]).toEqual(["", ""]);
  expect(view.state.shown).toBe("news");
});

test("only the shown page takes a swipe, and none with one tab or on a desktop", () => {
  const { core, view } = mainView([tabOf("news")]);
  const { home, news } = drawPages(core, view, ["news"]);
  expect(view.swipe(news)).toBeNull();
  expect(view.swipe(document.body)).toBeNull();
  core.mobile = false;
  expect(view.swipe(home)).toBeNull();
  const single = mainView();
  drawPages(single.core, single.view, []);
  expect(single.view.swipe(single.core.homeDashboard.root)).toBeNull();
});

test("the shown page's element is what the App Bar scrolls to the top", () => {
  const { core, view } = mainView([tabOf("news")]);
  const { home, news } = drawPages(core, view, ["news"]);
  expect(view.rootElement()).toBe(home);
  view.switchTo("news");
  expect(view.rootElement()).toBe(news);
  view.detachPage("news", news);
  expect(view.rootElement()).toBeNull();
});

test("the dashboard, another tab's page and the strip are the main view's, the terminal is not", () => {
  document.body.innerHTML =
    '<div id="homeDashboard"><i></i></div><div class="mainViewPage"><i></i></div><div class="mainViewTabs"><i></i></div><p><i></i></p>';
  expect([...document.querySelectorAll("i")].map(isMainViewTarget)).toEqual([true, true, true, false]);
  expect(isMainViewTarget(null)).toBe(false);
});
