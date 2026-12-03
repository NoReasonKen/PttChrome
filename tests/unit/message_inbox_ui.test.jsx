// @unit-env browser
// real-input: tests/e2e/offline/message_inbox.offline.spec.js
//   （page.mouse；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 水球收件匣的外殼（src/components/MessageInbox）。鎖：
//  1. 還沒收到任何一則就不畫；收到後鈴鐺帶未讀數，點開列出（新的在前）、未讀清零；
//  2. mousedown preventDefault（不搶 #t 焦點）、滑鼠事件不外洩到 window；
//  3. 點清單外面收起、清空鈕把鈴鐺一起收掉；
//  4. 桌機浮動版／手機 App Bar 內嵌版只畫其中一個；文章工具側欄展開時讓到它左邊。
import { render, fireEvent, act } from "@testing-library/react";
import { MessageInbox as InboxView } from "../../src/components/MessageInbox";
import {
  MessageInbox,
  MESSAGE_INBOX_ID,
  isMessageInboxTarget
} from "../../src/js/message_inbox";
import { u2b } from "../../src/js/string_util";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import { zh_TW } from "../../src/js/zh_TW_messages";
import { en_US } from "../../src/js/en_US_messages";

beforeAll(() => {
  loadBig5Tables();
  setupI18n();
});

const wire = (from, msg) =>
  u2b("\x1b[1;33;46m★" + from + "\x1b[0;1;37;45m " + msg + " \x1b[m");
const root = () => document.getElementById(MESSAGE_INBOX_ID);
const q = (sel) => document.querySelector(sel);

function fakeApp(extra) {
  return { messageInbox: new MessageInbox({}), mobile: false, ...extra };
}

test("沒收到就不畫；收到後鈴鐺帶未讀數，點開列出、未讀清零", () => {
  const app = fakeApp();
  render(<InboxView pttchrome={app} />);
  expect(root()).toBeNull();
  act(() => {
    app.messageInbox.noteData(wire("aaa", "第一則"));
    app.messageInbox.noteData(wire("bbb", "第二則"));
  });
  expect(root()).not.toBeNull();
  expect(q("[data-inbox-unread]").textContent).toBe("2");
  expect(q(".inboxPanel")).toBeNull();
  fireEvent.click(q("[data-inbox-bell]"));
  const items = [...document.querySelectorAll(".inboxItem")];
  expect(items.map((li) => li.querySelector(".inboxFrom").textContent)).toEqual([
    "bbb",
    "aaa"
  ]);
  expect(items[0].querySelector(".inboxText").textContent).toBe("第二則");
  expect(q("[data-inbox-unread]")).toBeNull();
});

test("新信提示：寄件人欄寫「信箱」、沒有回覆鈕", () => {
  const app = fakeApp();
  render(<InboxView pttchrome={app} />);
  act(() => {
    app.messageInbox.noteData(wire("aaa", "嗨"));
    app.messageInbox.noteScreen("【主功能表】    你有新信件    批踢踢實業坊", 1);
  });
  fireEvent.click(q("[data-inbox-bell]"));
  const mail = q('.inboxItem[data-inbox-kind="mail"]');
  expect(mail.querySelector(".inboxFrom").textContent).toBe(i18n("inbox_mail"));
  expect(mail.querySelector(".inboxText").textContent).toBe(i18n("inbox_newMail"));
  expect(mail.querySelector("[data-inbox-reply]")).toBeNull();
  // 水球那則照舊可以回。
  expect(q('.inboxItem[data-inbox-kind="waterball"] [data-inbox-reply]')).not.toBeNull();
});

test("the panel is named 通知 (Notifications); the new-mail item adds the newest mails' unread count once known (#325)", () => {
  for (const [key, zh, en] of [
    ["inbox_title", "通知", "Notifications"],
    ["options_enableMessageInbox", "通知", "Notifications"],
    ["inbox_open", "通知（{count} 則未讀）", "Notifications ({count} unread)"],
    ["inbox_newMailRecent", "最近 {range} 封有 {count} 封未讀", "{count} of the latest {range} unread"],
  ]) {
    expect(zh_TW[key].message).toBe(zh);
    expect(en_US[key].message).toBe(en);
  }
  const app = fakeApp();
  render(<InboxView pttchrome={app} />);
  act(() => app.messageInbox.noteScreen("【主功能表】    你有新信件    批踢踢實業坊", 1));
  expect(q("[data-inbox-bell]").getAttribute("aria-label")).toContain(i18n("inbox_title"));
  fireEvent.click(q("[data-inbox-bell]"));
  expect(q(".inboxTitle").textContent).toBe(i18n("inbox_title"));
  const mail = () => q('.inboxItem[data-inbox-kind="mail"]');
  expect(mail().querySelector(".inboxText").textContent).toBe(i18n("inbox_newMail"));
  expect(mail().querySelector("[data-inbox-recent]")).toBeNull();
  const TITLE = "【郵件選單】              你有新信件            看板《Test》";
  const rows = { 0: TITLE, 2: "  編號   日 期 作 者          信  件  標  題          [外信:開] (容量:3/200篇) ",
    3: "     1   11/12 erin           ◇ 標題", 4: "     2 + 11/12 erin           ◇ 標題", 5: ">    3 + 11/12 erin           ◇ 標題" };
  const buf = { rows: 24, getRowText: (r) => rows[r] || "", lines: Array.from({ length: 24 }, (_, r) => [...(rows[r] || "")].map((ch) => ({ ch }))) };
  act(() => app.messageInbox.noteScreen(TITLE, 2, buf));
  expect(document.querySelectorAll('.inboxItem[data-inbox-kind="mail"]')).toHaveLength(1);
  expect(mail().querySelector("[data-inbox-recent]").textContent)
    .toBe(i18n("inbox_newMailRecent").replace("{range}", "3").replace("{count}", "2"));
});

test("清空 is not offered when the new-mail item is all there is, and leaves it otherwise (#325)", () => {
  const app = fakeApp();
  render(<InboxView pttchrome={app} />);
  act(() => app.messageInbox.noteScreen("【主功能表】    你有新信件    批踢踢實業坊", 1));
  fireEvent.click(q("[data-inbox-bell]"));
  expect(q("[data-inbox-clear]")).toBeNull();
  act(() => app.messageInbox.noteData(wire("aaa", "嗨")));
  fireEvent.click(q("[data-inbox-clear]"));
  expect(root()).not.toBeNull();
  fireEvent.click(q("[data-inbox-bell]"));
  expect([...document.querySelectorAll(".inboxItem")].map((li) => li.getAttribute("data-inbox-kind"))).toEqual(["mail"]);
});

test("新信那一則點了（或 Enter）開信箱（#325）", () => {
  const app = fakeApp();
  const openMail = vi.spyOn(app.messageInbox, "openMail").mockReturnValue(true);
  render(<InboxView pttchrome={app} />);
  act(() => app.messageInbox.noteScreen("【主功能表】    你有新信件    批踢踢實業坊", 1));
  fireEvent.click(q("[data-inbox-bell]"));
  const item = q("[data-inbox-open-mail]");
  expect(item.getAttribute("role")).toBe("button");
  expect(item.getAttribute("title")).toBe(i18n("inbox_openMail_title"));
  expect(item.querySelector(".inboxAction").textContent).toBe(i18n("inbox_openMail"));
  fireEvent.click(item);
  expect(openMail).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(item, { key: "Enter" });
  expect(openMail).toHaveBeenCalledTimes(2);
  // A water ball is no mail: tapping it opens nothing.
  act(() => app.messageInbox.noteData(wire("aaa", "嗨")));
  fireEvent.click(q('.inboxItem[data-inbox-kind="waterball"] .inboxText'));
  expect(openMail).toHaveBeenCalledTimes(2);
});

test("寫文頁自己的鈴鐺（placement compose）：桌機手機都畫，被收件匣的點擊判定認得", () => {
  for (const mobile of [false, true]) {
    const app = fakeApp({ mobile });
    const view = render(<InboxView pttchrome={app} placement="compose" />);
    act(() => app.messageInbox.noteData(wire("aaa", "嗨")));
    const box = q(".messageInboxCompose");
    expect(box).not.toBeNull();
    expect(box.id).toBe("");
    fireEvent.click(box.querySelector("[data-inbox-bell]"));
    expect(isMessageInboxTarget(box.querySelector(".inboxText"))).toBe(true);
    view.unmount();
  }
});

test("不搶焦點、滑鼠事件不外洩；#messageInbox 被 App 的滑鼠入口認得", () => {
  const app = fakeApp();
  render(<InboxView pttchrome={app} />);
  act(() => app.messageInbox.noteData(wire("aaa", "嗨")));
  const onWindow = vi.fn();
  window.addEventListener("mousedown", onWindow);
  window.addEventListener("click", onWindow);
  try {
    const bell = q("[data-inbox-bell]");
    const down = fireEvent.mouseDown(bell);
    expect(down).toBe(false); // preventDefault
    fireEvent.click(bell);
    expect(onWindow).not.toHaveBeenCalled();
    expect(isMessageInboxTarget(q(".inboxText"))).toBe(true);
    expect(isMessageInboxTarget(document.body)).toBe(false);
  } finally {
    window.removeEventListener("mousedown", onWindow);
    window.removeEventListener("click", onWindow);
  }
});

test("點外面收起；清空把鈴鐺一起收掉", () => {
  const app = fakeApp();
  render(<InboxView pttchrome={app} />);
  act(() => app.messageInbox.noteData(wire("aaa", "嗨")));
  fireEvent.click(q("[data-inbox-bell]"));
  expect(q(".inboxPanel")).not.toBeNull();
  fireEvent.mouseDown(document.body);
  expect(q(".inboxPanel")).toBeNull();
  fireEvent.click(q("[data-inbox-bell]"));
  fireEvent.click(q("[data-inbox-clear]"));
  expect(root()).toBeNull();
});

test("面板沒有關閉鈕（#325）；鈴鐺再點一下收起", () => {
  const app = fakeApp();
  render(<InboxView pttchrome={app} />);
  act(() => app.messageInbox.noteData(wire("aaa", "嗨")));
  fireEvent.click(q("[data-inbox-bell]"));
  expect(q(".inboxPanel")).not.toBeNull();
  expect(q("[data-inbox-close]")).toBeNull();
  expect(q("[data-inbox-clear]")).not.toBeNull();
  fireEvent.click(q("[data-inbox-bell]"));
  expect(q(".inboxPanel")).toBeNull();
});

test("桌機只畫浮動版、手機只畫 App Bar 內嵌版", () => {
  const desk = fakeApp();
  const a = render(
    <>
      <InboxView pttchrome={desk} />
      <InboxView pttchrome={desk} inline />
    </>
  );
  act(() => desk.messageInbox.noteData(wire("aaa", "嗨")));
  expect(document.querySelectorAll("#" + MESSAGE_INBOX_ID)).toHaveLength(1);
  expect(root().classList.contains("messageInboxInline")).toBe(false);
  a.unmount();

  const phone = fakeApp({ mobile: true });
  render(
    <>
      <InboxView pttchrome={phone} />
      <InboxView pttchrome={phone} inline />
    </>
  );
  act(() => phone.messageInbox.noteData(wire("aaa", "嗨")));
  expect(document.querySelectorAll("#" + MESSAGE_INBOX_ID)).toHaveLength(1);
  expect(root().classList.contains("messageInboxInline")).toBe(true);
});

test("每則水球都有「回覆」；最新一位寄件人點了只送一下 Ctrl+R", () => {
  const sent = [];
  const app = {
    mobile: false,
    messageInbox: new MessageInbox({
      view: { sendKeyAsUser: (k, m) => sent.push([k, m]) }
    })
  };
  render(<InboxView pttchrome={app} />);
  act(() => {
    app.messageInbox.noteData(wire("aaa", "一"));
    app.messageInbox.noteData(wire("bbb", "二"));
  });
  fireEvent.click(q("[data-inbox-bell]"));
  const replies = document.querySelectorAll("[data-inbox-reply]");
  expect(replies).toHaveLength(2);
  expect(replies[0].closest(".inboxItem").querySelector(".inboxFrom").textContent).toBe("bbb");
  expect(fireEvent.mouseDown(replies[0])).toBe(false); // 不搶 #t 焦點
  fireEvent.click(replies[0]);
  expect(sent).toEqual([["r", { ctrlKey: true }]]);
  expect(q(".inboxPanel")).toBeNull();
});

test("文章工具側欄展開時讓到它左邊", () => {
  let toolsFn = null;
  const app = fakeApp({
    articleTools: {
      onChange(fn) {
        toolsFn = fn;
        fn({ visible: false, width: 0, collapsed: false });
        return () => {};
      }
    }
  });
  render(<InboxView pttchrome={app} />);
  act(() => app.messageInbox.noteData(wire("aaa", "嗨")));
  expect(root().style.right).toBe("8px");
  act(() => toolsFn({ visible: true, width: 300, collapsed: false }));
  expect(root().style.right).toBe("308px");
  act(() => toolsFn({ visible: true, width: 300, collapsed: true }));
  expect(root().style.right).toBe("8px");
});
