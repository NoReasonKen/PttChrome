// @unit-env browser
// The writing page for replies and posts (src/components/ComposePage), against
// a fake compose session: it only receives onSend / onCancel.
import mantineCss from "@mantine/core/styles.css?raw";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import ComposePage from "../../src/components/ComposePage";
import { setupI18n, i18n } from "../../src/js/i18n";
import { readComposeDraft, writeComposeDraft } from "../../src/js/compose_draft";

beforeAll(() => {
  loadBig5Tables();
  setupI18n();
  const style = document.createElement("style");
  style.textContent = mantineCss;
  document.head.appendChild(style);
});

beforeEach(() => localStorage.clear());

const ARTICLE = [
  " 作者  someone (Some One)                                    看板  Test",
  " 標題  [測試] Hello World",
  " 時間  Mon Nov 23 21:00:00 2026",
  "─".repeat(39),
  "first line",
  "--",
  "※ 發信站: 批踢踢實業坊(ptt.cc)",
];

const REPLY = {
  kind: "reply",
  board: "Test",
  aid: "#1AbCdEfG",
  title: "[測試] Hello World",
  articleRows: ARTICLE,
  mailAllowed: true,
};
const POST = { kind: "post", board: "Test", categories: ["問題", "建議", "公告"] };

const renderPage = (request, props = {}) => {
  const onSend = vi.fn();
  const onCancel = vi.fn();
  const tree = (show) => (
    <MantineProvider>
      <ComposePage
        show={show}
        request={request}
        onSend={onSend}
        onCancel={onCancel}
        {...props}
      />
    </MantineProvider>
  );
  const utils = render(tree(true));
  return { ...utils, onSend, onCancel, show: (v) => utils.rerender(tree(v)) };
};

const field = (name) => document.querySelector(`[name="${name}"]`);
const type = (name, value) => fireEvent.change(field(name), { target: { value } });
const sendButton = () => screen.getByRole("button", { name: i18n("composePage_send") });
const submit = () => fireEvent.submit(field("composeText").closest("form"));

describe("reply", () => {
  test("asks for the quote first; quoting puts PTT's quote into the text", () => {
    const { onSend } = renderPage(REPLY);
    expect(screen.getByTestId("composeQuoteAsk")).toBeTruthy();
    expect(field("composeText")).toBe(null);
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_quote") }));
    expect(field("composeTitle").value).toBe("Re: [測試] Hello World");
    expect(field("composeText").value).toBe(
      "※ 引述《someone (Some One)》之銘言：\n: first line\n",
    );
    type("composeText", field("composeText").value + "my answer");
    submit();
    expect(onSend).toHaveBeenCalledWith({
      kind: "reply",
      draftKey: "reply:test:#1AbCdEfG",
      title: "Re: [測試] Hello World",
      text: "※ 引述《someone (Some One)》之銘言：\n: first line\nmy answer",
      category: "0",
      destination: "board",
      signature: "default",
    });
  });

  test("no quote leaves the text empty, and an empty text cannot be sent", () => {
    renderPage(REPLY);
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_quoteNone") }));
    expect(field("composeText").value).toBe("");
    expect(sendButton()).toBeDisabled();
  });

  test("a saved draft opens as it was, with a note and a way to discard it", () => {
    writeComposeDraft({
      key: "reply:test:#1AbCdEfG",
      kind: "reply",
      title: "Re: changed",
      text: "kept",
      destination: "both",
    });
    renderPage(REPLY);
    expect(screen.queryByTestId("composeQuoteAsk")).toBe(null);
    expect(field("composeText").value).toBe("kept");
    expect(field("composeTitle").value).toBe("Re: changed");
    expect(screen.getByTestId("composeDraftNote")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_draftDiscard") }));
    expect(readComposeDraft("reply:test:#1AbCdEfG")).toBe(null);
    expect(screen.getByTestId("composeQuoteAsk")).toBeTruthy();
  });

  test("mailbox as well, only when PTT offers it", () => {
    const { onSend } = renderPage(REPLY);
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_quoteNone") }));
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_more") }));
    fireEvent.click(document.querySelector('input[name="composeDestination"][value="both"]'));
    type("composeText", "x");
    submit();
    expect(onSend.mock.calls[0][0].destination).toBe("both");
  });

  test("without mail permission there is no destination choice", () => {
    renderPage({ ...REPLY, mailAllowed: false });
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_quoteNone") }));
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_more") }));
    expect(document.querySelector('input[name="composeDestination"]')).toBe(null);
  });
});

describe("post", () => {
  test("every change is saved as a draft at once; cancelling keeps it", async () => {
    const { onCancel } = renderPage(POST);
    type("composeTitle", "Hello");
    type("composeText", "body");
    expect(readComposeDraft("post:test")).toMatchObject({ title: "Hello", text: "body" });
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_cancel") }));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(await confirmButton("composePage_keepDraft"));
    expect(onCancel).toHaveBeenCalled();
    expect(readComposeDraft("post:test")).toMatchObject({ text: "body" });
  });

  test("a title is required", () => {
    renderPage(POST);
    type("composeText", "body");
    expect(sendButton()).toBeDisabled();
    type("composeTitle", "Hello");
    expect(sendButton()).not.toBeDisabled();
  });

  test("colour marks are sent as ESC", () => {
    const { onSend } = renderPage(POST);
    type("composeTitle", "Hello");
    type("composeText", "␛[1;31m紅␛[m");
    submit();
    expect(onSend.mock.calls[0][0].text).toBe("\x1b[1;31m紅\x1b[m");
  });

  test("characters PTT cannot show are named before sending", () => {
    renderPage(POST);
    type("composeText", "好耶🎉");
    expect(screen.getByTestId("composeDropped").textContent).toContain("🎉");
  });

  test("too many lines for the board blocks sending", () => {
    renderPage(POST);
    type("composeTitle", "Hello");
    type("composeText", "x\n".repeat(2048));
    expect(screen.getByTestId("composeTooManyLines")).toBeTruthy();
    expect(sendButton()).toBeDisabled();
  });

  test("Ctrl+Enter sends", () => {
    const { onSend } = renderPage(POST);
    type("composeTitle", "Hello");
    type("composeText", "body");
    fireEvent.keyDown(field("composeText"), { key: "Enter", ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

const cancelButton = () => screen.getByRole("button", { name: i18n("composePage_cancel") });
const confirmButton = (key) => screen.findByRole("button", { name: i18n(key) });

describe("cancel confirmation", () => {
  test("empty text closes at once, with no dialog", () => {
    const { onCancel } = renderPage(POST);
    fireEvent.click(cancelButton());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("composeConfirm")).toBe(null);
  });

  test("discard clears the draft and closes", async () => {
    const { onCancel } = renderPage(POST);
    type("composeText", "body");
    fireEvent.click(cancelButton());
    fireEvent.click(await confirmButton("composePage_discardDraft"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(readComposeDraft("post:test")).toBe(null);
  });

  test("keep editing closes only the dialog", async () => {
    const { onCancel } = renderPage(POST);
    type("composeText", "body");
    fireEvent.click(cancelButton());
    fireEvent.click(await confirmButton("composePage_continueEditing"));
    expect(onCancel).not.toHaveBeenCalled();
    expect(readComposeDraft("post:test")).toMatchObject({ text: "body" });
    expect(field("composeText").value).toBe("body");
  });

  test("Back asks, a second Back continues editing", async () => {
    const dismissers = [];
    const pttchrome = {
      registerSheetDismiss: (fn) => {
        dismissers.push(fn);
        return () => dismissers.splice(dismissers.indexOf(fn), 1);
      },
    };
    const { onCancel } = renderPage(POST, { pttchrome });
    type("composeText", "body");
    act(() => dismissers[dismissers.length - 1]());
    expect(await screen.findByTestId("composeConfirm")).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
    act(() => dismissers[dismissers.length - 1]());
    await waitFor(() => expect(screen.queryByTestId("composeConfirm")).toBe(null));
    expect(onCancel).not.toHaveBeenCalled();
  });

  test("Escape asks; Escape in the dialog continues editing", async () => {
    const { onCancel } = renderPage(POST);
    type("composeText", "body");
    fireEvent.keyDown(document.activeElement || document.body, { key: "Escape" });
    expect(await screen.findByTestId("composeConfirm")).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement || document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("composeConfirm")).toBe(null));
    expect(onCancel).not.toHaveBeenCalled();
  });
});

// real-input: tests/e2e/offline/mobile_compose.offline.spec.js
describe("mobile keyboard", () => {
  afterEach(() => document.documentElement.style.removeProperty("--vv-kb-inset"));

  test("the page is the area above the keyboard; fields fold while typing", async () => {
    renderPage(POST, { mobile: true });
    const content = document.querySelector('[role="dialog"]');
    expect(content.style.height).toContain("var(--vv-kb-inset");
    expect(content.style.height).toContain("100dvh");
    expect(field("composeText").getAttribute("style") || "").not.toContain("max-height");
    const hidden = () => field("composeTitle").closest('[style*="display: none"]');
    expect(hidden()).toBe(null);
    fireEvent.focus(field("composeText"));
    expect(hidden()).toBe(null);
    act(() => document.documentElement.style.setProperty("--vv-kb-inset", "300px"));
    await waitFor(() => expect(hidden()).not.toBe(null));
    fireEvent.blur(field("composeText"));
    await waitFor(() => expect(hidden()).toBe(null));
    fireEvent.focus(field("composeText"));
    await waitFor(() => expect(hidden()).not.toBe(null));
    act(() => document.documentElement.style.setProperty("--vv-kb-inset", "0px"));
    await waitFor(() => expect(hidden()).toBe(null));
  });

  test("the desktop page ignores the keyboard variable", async () => {
    renderPage(POST);
    act(() => document.documentElement.style.setProperty("--vv-kb-inset", "300px"));
    fireEvent.focus(field("composeText"));
    await new Promise((r) => setTimeout(r, 20));
    expect(field("composeTitle").closest('[style*="display: none"]')).toBe(null);
  });
});
