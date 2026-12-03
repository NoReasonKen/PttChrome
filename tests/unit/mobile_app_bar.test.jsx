// @unit-env browser
// real-input: tests/e2e/offline/mobile_app_bar.offline.spec.js
//   （touchscreen.tap；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 手機頂部 App Bar（src/components/MobileAppBar）。鎖：
//  1. 只在手機模式渲染；標題跟 App.onScreenContextChange 的 appBar 走；
//  2. 沒有返回鍵（返回交給系統手勢，history_back_guard）；
//  3. mousedown preventDefault（不搶 #t 焦點）、滑鼠事件不外洩到 window；
//  4. 高度 ＝ MOBILE_APPBAR_PX（終端機列數扣的就是它）。
import { render, fireEvent, act } from "@testing-library/react";
import { MobileAppBar } from "../../src/components/MobileAppBar";
import { MOBILE_APPBAR_PX } from "../../src/js/mobile_layout";
import { setupI18n, i18n } from "../../src/js/i18n";
import appBarCss from "../../src/components/MobileAppBar/MobileAppBar.css?raw";
import inboxCss from "../../src/components/MessageInbox/MessageInbox.css?raw";
import { MessageInbox } from "../../src/js/message_inbox";
import { DEFAULT_PREFS, writeValues } from "../../src/js/pref_storage";

beforeAll(() => {
  setupI18n();
});

function makeCore({ mobile = true, appBar } = {}) {
  const listeners = new Set();
  const ctxListeners = new Set();
  let ctx = { push: false, search: [], appBar: appBar || { kind: "menu", title: "主功能表", subtitle: "" } };
  return {
    mobile,
    onMobileChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onScreenContextChange: (fn) => {
      ctxListeners.add(fn);
      fn(ctx);
      return () => ctxListeners.delete(fn);
    },
    emit(m) {
      this.mobile = m;
      listeners.forEach((fn) => fn(m));
    },
    setAppBar(next) {
      ctx = { ...ctx, appBar: next };
      ctxListeners.forEach((fn) => fn(ctx));
    },
  };
}

const bar = () => document.getElementById("mobileAppBar");

test("非手機不渲染；mobile 變化時跟著出現／消失", () => {
  const core = makeCore({ mobile: false });
  render(<MobileAppBar pttchrome={core} />);
  expect(bar()).toBeNull();
  act(() => core.emit(true));
  expect(bar()).not.toBeNull();
  act(() => core.emit(false));
  expect(bar()).toBeNull();
});

test("標題／副標跟著畫面走；空標題顯示預設名", () => {
  const core = makeCore();
  render(<MobileAppBar pttchrome={core} />);
  expect(bar().querySelector('[data-key="__title"]').textContent).toBe("主功能表");
  expect(bar().querySelector('[data-key="__subtitle"]')).toBeNull();
  act(() => core.setAppBar({ kind: "article", title: "[問卦] 測試", subtitle: "Gossiping" }));
  expect(bar().dataset.kind).toBe("article");
  expect(bar().querySelector('[data-key="__title"]').textContent).toBe("[問卦] 測試");
  expect(bar().querySelector('[data-key="__subtitle"]').textContent).toBe("Gossiping");
  expect(bar().querySelector('[data-key="__time"]')).toBeNull();
  expect(bar().querySelector('[data-key="__byline"]')).toBeNull();
  act(() => core.setAppBar({ kind: "menu", title: "", subtitle: "" }));
  expect(bar().querySelector('[data-key="__title"]').textContent).toBe(i18n("mobileAppBar_defaultTitle"));
});

// #325 F: the new-mail hint is the inbox's mail state, live, whatever the
// screen context (a revealed page's copy of the App Bar) says.
describe("the new-mail hint", () => {
  const MENU = "【主功能表】                    批踢踢實業坊";
  const MENU_MAIL = "【主功能表】        你有新信件        批踢踢實業坊";
  afterEach(() => window.localStorage.removeItem("pttchrome.pref.v1"));

  function withInbox() {
    const core = makeCore();
    core.messageInbox = new MessageInbox(core);
    return core;
  }

  test("follows the inbox's mail state, not the App Bar of the screen context", () => {
    const core = withInbox();
    render(<MobileAppBar pttchrome={core} />);
    const hint = () => bar().querySelector("[data-inbox-bell][data-new-mail]");
    expect(hint()).toBeNull();
    act(() => core.messageInbox.noteScreen(MENU_MAIL, 1));
    // The bell alone says it: no text badge, the name keeps the words.
    expect(bar().querySelector(".mobileAppBarBadge")).toBeNull();
    expect(bar().querySelector('[data-key="__newMail"]')).toBeNull();
    expect(hint().textContent).not.toContain(i18n("mobileAppBar_newMail"));
    expect(hint().getAttribute("aria-label")).toContain(i18n("mobileAppBar_newMail"));
    // A page's own copy of the App Bar, as a revealed live layer shows it.
    act(() => core.setAppBar({ kind: "list", title: "Test", subtitle: "", newMail: false }));
    expect(hint()).not.toBeNull();
    // An article has no title row: what was known stays.
    act(() => core.messageInbox.noteScreen("作者  someone 看板 Test", 3));
    expect(hint()).not.toBeNull();
    act(() => core.messageInbox.noteScreen(MENU, 1));
    expect(hint()).toBeNull();
  });

  test("shows with the message inbox turned off", () => {
    writeValues({ ...DEFAULT_PREFS, enableMessageInbox: false });
    const core = withInbox();
    render(<MobileAppBar pttchrome={core} />);
    act(() => core.messageInbox.noteScreen(MENU_MAIL, 1));
    expect(bar().querySelector("[data-inbox-bell][data-new-mail]")).not.toBeNull();
    expect(core.messageInbox.state.items).toEqual([]);
  });
});

// #66: an article's App Bar has three lines: title; author; board left, time right.
test("文章三行：標題／作者帶暱稱／看板與時間同一行（時間靠右）", () => {
  const core = makeCore({
    appBar: {
      kind: "article",
      title: "[閒聊] 測試",
      subtitle: "C_Chat",
      time: "Thu Oct 29 23:10:05 2026",
      byline: "wowBenny (阿 B)",
    },
  });
  render(<MobileAppBar pttchrome={core} />);
  const sub = bar().querySelector('[data-key="__subtitle"]');
  const time = bar().querySelector('[data-key="__time"]');
  expect(sub.textContent).toBe("C_Chat");
  expect(time.textContent).toBe("Thu Oct 29 23:10:05 2026");
  expect(sub.parentElement).toBe(time.parentElement);
  const byline = bar().querySelector('[data-key="__byline"]');
  expect(byline.textContent).toBe("wowBenny (阿 B)");
  expect(byline.nextElementSibling).toBe(sub.parentElement);
});

test("沒有返回鍵（返回交給系統手勢）：沒有任何按鈕", () => {
  render(<MobileAppBar pttchrome={makeCore()} />);
  expect(bar().querySelectorAll("button")).toHaveLength(0);
});

// 首頁儀表板開著：標題換成「首頁」（不是 row 0 的「主功能表」）；沒有切回原生主選單的按鈕
// （#191：好讀開著時沒有任何控制項會顯示原生畫面）。面板收起 ⇒ 標題回到原本的樣子。
test("首頁儀表板開著 ⇒ 標題＝首頁、沒有「原生主選單」鈕", () => {
  const core = makeCore();
  const homeListeners = new Set();
  core.homeDashboard = {
    onChange(fn) {
      homeListeners.add(fn);
      fn({ visible: true });
      return () => homeListeners.delete(fn);
    },
  };
  render(<MobileAppBar pttchrome={core} />);
  expect(bar().querySelector('[data-key="__title"]').textContent).toBe(i18n("home_title"));
  expect(bar().getAttribute("data-kind")).toBe("home");
  expect(bar().querySelector('[data-key="__homeNative"]')).toBeNull();
  expect(bar().querySelectorAll("button")).toHaveLength(0);
  act(() => homeListeners.forEach((fn) => fn({ visible: false })));
  expect(bar().querySelector('[data-key="__title"]').textContent).toBe("主功能表");
  expect(bar().querySelectorAll("button")).toHaveLength(0);
});

test("mousedown 被 preventDefault；mousedown／mouseup／click 不外洩到 window", () => {
  render(<MobileAppBar pttchrome={makeCore()} />);
  const leaked = vi.fn();
  window.addEventListener("mousedown", leaked);
  window.addEventListener("mouseup", leaked);
  window.addEventListener("click", leaked);
  try {
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    bar().dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.mouseUp(bar());
    fireEvent.click(bar());
    expect(leaked).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("mousedown", leaked);
    window.removeEventListener("mouseup", leaked);
    window.removeEventListener("click", leaked);
  }
});

test("CSS 高度 ＝ MOBILE_APPBAR_PX（終端機列數扣的就是它）", () => {
  const style = document.createElement("style");
  style.textContent = appBarCss;
  document.head.appendChild(style);
  try {
    render(<MobileAppBar pttchrome={makeCore()} />);
    expect(bar().getBoundingClientRect().height).toBe(MOBILE_APPBAR_PX);
    expect(getComputedStyle(bar()).position).toBe("fixed");
  } finally {
    style.remove();
  }
});

// #66: three lines at the current sizes: 22 + 16 + 16 plus 5px above and below.
test("三行放得下：App Bar 高 64px，文字區不超出", () => {
  const style = document.createElement("style");
  style.textContent = appBarCss;
  document.head.appendChild(style);
  try {
    render(
      <MobileAppBar
        pttchrome={makeCore({
          appBar: { kind: "article", title: "t", subtitle: "b", time: "x", byline: "a (n)" },
        })}
      />,
    );
    expect(MOBILE_APPBAR_PX).toBe(64);
    const box = bar().getBoundingClientRect();
    const text = bar().querySelector(".mobileAppBarText").getBoundingClientRect();
    expect(text.height).toBe(54);
    expect(text.top).toBeGreaterThanOrEqual(box.top);
    expect(text.bottom).toBeLessThanOrEqual(box.bottom);
  } finally {
    style.remove();
  }
});

// #325: the bell flashes (and holds a steady colour under reduced motion).
test("the new-mail bell flashes; reduced motion holds it steady yellow", () => {
  const css = inboxCss;
  expect(css).toMatch(/\.inboxBell\[data-new-mail\][^}]*animation: inboxBellFlash/);
  const reduced = css.slice(css.indexOf("prefers-reduced-motion", css.indexOf("inboxBellFlash {")));
  expect(reduced).toMatch(/\.inboxBell\[data-new-mail\][^}]*animation: none;[^}]*color: #ffe033/);
});
