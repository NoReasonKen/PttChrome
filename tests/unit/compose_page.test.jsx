// @unit-env browser
// The writing page for replies and posts (src/components/ComposePage), against
// a fake compose session: it only receives onSend / onCancel.
import mantineCss from "@mantine/core/styles.css?raw";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import ComposePage from "../../src/components/ComposePage";
import { setupI18n, i18n } from "../../src/js/i18n";
import { composeDraftKey, readComposeDraft, writeComposeDraft } from "../../src/js/compose_draft";
import { MessageInbox } from "../../src/js/message_inbox";

beforeAll(() => {
  loadBig5Tables();
  setupI18n();
  const style = document.createElement("style");
  style.textContent = mantineCss;
  document.head.appendChild(style);
});

beforeEach(() => localStorage.clear());

// PTT's own quote as the compose controller fetched it (snapshot().quote).
const QUOTE = "※ 引述《someone (Some One)》之銘言：\n: first line\n";
const IDLE = { status: "idle", text: "", message: "" };
const quoteState = (quote, all = IDLE) => ({ quote, all });
const READY = quoteState({ status: "ready", text: QUOTE, message: "" });
const LOADING = quoteState({ status: "loading", text: "", message: "" });

const REPLY = {
  kind: "reply",
  board: "Test",
  aid: "#1AbCdEfG",
  title: "[測試] Hello World",
  mailAllowed: true,
};
const POST = { kind: "post", board: "Test", categories: ["問題", "建議", "公告"] };

const renderPage = (request, props = {}) => {
  const onSend = vi.fn();
  const onCancel = vi.fn();
  const tree = (show, more) => (
    <MantineProvider>
      <ComposePage
        show={show}
        request={request}
        onSend={onSend}
        onCancel={onCancel}
        {...props}
        {...more}
      />
    </MantineProvider>
  );
  const utils = render(tree(true));
  return {
    ...utils,
    onSend,
    onCancel,
    show: (v) => utils.rerender(tree(v)),
    // New props on the open page (the controller's next snapshot).
    props: (more) => utils.rerender(tree(true, more)),
  };
};

// The quote control is one menu button; choosing an item opens it first, then clicks the item.
const chooseQuote = async (key = "composePage_insertQuote") => {
  fireEvent.click(screen.getByTestId("composeQuoteMenu"));
  fireEvent.click(await screen.findByRole("menuitem", { name: i18n(key) }));
};
const field = (name) => document.querySelector(`[name="${name}"]`);
const type = (name, value) => fireEvent.change(field(name), { target: { value } });
const sendButton = () => screen.getByRole("button", { name: i18n("composePage_send") });
const submit = () => fireEvent.submit(field("composeText").closest("form"));
// Sending opens the options step first; its confirm button hands the page to onSend.
const confirmSend = async () =>
  fireEvent.click(await screen.findByRole("button", { name: i18n("composePage_sendConfirm") }));
const sendStep = () => screen.findByTestId("composeSendStep");
const sendStepGone = () => waitFor(() => expect(screen.queryByTestId("composeSendStep")).toBe(null));

describe("reply", () => {
  test("opens with no quote and no question; the quote menu inserts PTT's quote at once", async () => {
    const { onSend } = renderPage(REPLY, { quote: READY });
    expect(screen.queryByTestId("composeQuoteAsk")).toBe(null);
    expect(field("composeText").value).toBe("");
    expect(field("composeTitle").value).toBe("Re: [測試] Hello World");
    field("composeText").focus();
    await chooseQuote();
    // The menu does not take the text box's focus (the phone keyboard stays up).
    expect(document.activeElement).toBe(field("composeText"));
    expect(field("composeText").value).toBe(
      "※ 引述《someone (Some One)》之銘言：\n: first line\n",
    );
    type("composeText", field("composeText").value + "my answer");
    submit();
    await confirmSend();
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

  test("an empty text cannot be sent", () => {
    renderPage(REPLY);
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
    expect(field("composeText").value).toBe("");
    expect(screen.queryByTestId("composeQuoteAsk")).toBe(null);
  });

  test("mailbox as well, chosen in the send step, only when PTT offers it", async () => {
    const { onSend } = renderPage(REPLY);
    type("composeText", "x");
    submit();
    await sendStep();
    fireEvent.click(document.querySelector('input[name="composeDestination"][value="both"]'));
    await confirmSend();
    expect(onSend.mock.calls[0][0].destination).toBe("both");
    expect(readComposeDraft("reply:test:#1AbCdEfG").destination).toBe("both");
  });

  test("the send step preselects the saved destination and signature", async () => {
    writeComposeDraft({
      key: "reply:test:#1AbCdEfG",
      kind: "reply",
      title: "Re: t",
      text: "kept",
      destination: "both",
      signature: "3",
    });
    const { onSend } = renderPage(REPLY);
    submit();
    await sendStep();
    expect(document.querySelector('input[name="composeDestination"][value="both"]').checked).toBe(true);
    expect(field("composeSignature").value).toBe("3");
    expect(field("composeCategory")).toBe(null);
    await confirmSend();
    expect(onSend.mock.calls[0][0]).toMatchObject({ destination: "both", signature: "3", category: "0" });
  });

  test("without mail permission there is no destination choice", async () => {
    renderPage({ ...REPLY, mailAllowed: false });
    type("composeText", "x");
    submit();
    await sendStep();
    expect(document.querySelector('input[name="composeDestination"]')).toBe(null);
  });
});

describe("the author's mailbox only (#324)", () => {
  const destination = (value) =>
    document.querySelector(`input[name="composeDestination"][value="${value}"]`);

  test("a third destination in the send step, with keep a copy for the mail", async () => {
    const { onSend } = renderPage(REPLY);
    type("composeText", "x");
    submit();
    await sendStep();
    // PTT's own order: board (F), author's mailbox (M), both (B).
    const values = Array.from(document.querySelectorAll('input[name="composeDestination"]')).map(
      (el) => el.value,
    );
    expect(values).toEqual(["board", "mail", "both"]);
    expect(screen.getByText(i18n("composePage_destMail"))).toBeTruthy();
    // Keep a copy is a mail's question: not asked for a reply to the board.
    expect(field("composeKeepCopy")).toBe(null);
    fireEvent.click(destination("mail"));
    fireEvent.click(field("composeKeepCopy"));
    await confirmSend();
    expect(onSend.mock.calls[0][0]).toMatchObject({ kind: "reply", destination: "mail", keepCopy: true });
    expect(readComposeDraft("reply:test:#1AbCdEfG")).toMatchObject({ destination: "mail", keepCopy: true });
  });

  test("a saved mailbox destination is preselected only while PTT offers the mailbox", async () => {
    writeComposeDraft({ key: "reply:test:#1AbCdEfG", kind: "reply", title: "Re: t", text: "kept", destination: "mail" });
    const { onSend, unmount } = renderPage(REPLY);
    submit();
    await sendStep();
    expect(destination("mail").checked).toBe(true);
    await confirmSend();
    expect(onSend.mock.calls[0][0].destination).toBe("mail");
    unmount();
    const other = renderPage({ ...REPLY, mailAllowed: false });
    submit();
    await confirmSend();
    expect(other.onSend.mock.calls[0][0].destination).toBe("board");
  });

  test.each([
    ["noReply", "composePage_mailOnly_noReply"],
    ["boardBlocked", "composePage_mailOnly_boardBlocked"],
  ])("a board that takes no reply (%s): the page says why, and sending can only mail the author", async (why, key) => {
    const { onSend } = renderPage({ ...REPLY, author: "someone", mailOnly: why });
    const note = screen.getByTestId("composeMailOnlyNote");
    expect(note.textContent).toContain(i18n(key).replace("#author#", "someone"));
    // The reply still quotes and keeps its Re: title.
    expect(field("composeTitle").value).toBe("Re: [測試] Hello World");
    expect(screen.getByTestId("composeQuoteMenu")).toBeTruthy();
    type("composeText", "x");
    submit();
    await sendStep();
    // No choice: the destination is fixed and named.
    expect(document.querySelector('input[name="composeDestination"]')).toBe(null);
    expect(screen.getByTestId("composeDestinationFixed").textContent).toContain(i18n("composePage_destMail"));
    expect(field("composeKeepCopy")).not.toBe(null);
    await confirmSend();
    expect(onSend.mock.calls[0][0]).toMatchObject({ kind: "reply", destination: "mail", keepCopy: false });
  });

  test("a draft saved for the board goes to the mailbox on a board that takes no reply", async () => {
    writeComposeDraft({ key: "reply:test:#1AbCdEfG", kind: "reply", title: "Re: t", text: "kept", destination: "both" });
    const { onSend } = renderPage({ ...REPLY, mailOnly: "noReply" });
    submit();
    await confirmSend();
    expect(onSend.mock.calls[0][0].destination).toBe("mail");
  });

  test("an ordinary reply shows no note", () => {
    renderPage(REPLY);
    expect(screen.queryByTestId("composeMailOnlyNote")).toBe(null);
  });
});

describe("PTT's quote on its way", () => {
  test("a quote button pressed before it arrives says so; it goes in at the caret, then Send is on", async () => {
    const onQuote = vi.fn();
    const page = renderPage(REPLY, { quote: LOADING, onQuote });
    expect(sendButton()).toBeDisabled();
    await chooseQuote();
    expect(onQuote).toHaveBeenCalledWith("quote");
    expect(screen.getByTestId("composeQuoteLoading")).toHaveTextContent(i18n("composePage_quoteLoading"));
    // The reader writes meanwhile; Send waits for the quote.
    const text = field("composeText");
    text.focus();
    type("composeText", "my answer");
    text.setSelectionRange(3, 3);
    expect(sendButton()).toBeDisabled();
    page.props({ quote: READY, onQuote });
    expect(field("composeText").value).toBe("my " + QUOTE + "answer");
    expect(screen.queryByTestId("composeQuoteLoading")).toBe(null);
    expect(sendButton()).toBeEnabled();
  });

  test("a failed fetch says why, and offers to try again or go without", async () => {
    const onQuote = vi.fn();
    const failed = quoteState({ status: "failed", text: "", message: "PTT 沒有回應。" });
    renderPage(REPLY, { quote: failed, onQuote });
    await chooseQuote();
    const alert = screen.getByTestId("composeQuoteFailed");
    expect(alert).toHaveTextContent(i18n("composePage_quoteFailed"));
    expect(alert).toHaveTextContent("PTT 沒有回應。");
    onQuote.mockClear();
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_quoteRetry") }));
    expect(onQuote).toHaveBeenCalledWith("quote");
    type("composeText", "my answer");
    expect(sendButton()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_quoteNone") }));
    expect(screen.queryByTestId("composeQuoteFailed")).toBe(null);
    expect(field("composeText").value).toBe("my answer");
    expect(sendButton()).toBeEnabled();
  });

  test("the quote menu uses PTT's quote, All fetched on request", async () => {
    const onQuote = vi.fn();
    const page = renderPage(REPLY, { quote: READY, onQuote });
    await chooseQuote();
    expect(field("composeText").value).toBe(QUOTE);
    expect(onQuote).not.toHaveBeenCalled();
    await chooseQuote("composePage_insertQuoteAll");
    expect(onQuote).toHaveBeenCalledWith("all");
    expect(screen.getByTestId("composeQuoteLoading")).toBeTruthy();
    page.props({ quote: quoteState(READY.quote, { status: "ready", text: "all\n", message: "" }), onQuote });
    expect(field("composeText").value).toBe(QUOTE + "all\n");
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

  test("colour marks are sent as ESC", async () => {
    const { onSend } = renderPage(POST);
    type("composeTitle", "Hello");
    type("composeText", "␛[1;31m紅␛[m");
    submit();
    await confirmSend();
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

  test("Ctrl+Enter opens the send step; its confirm sends", async () => {
    const { onSend } = renderPage(POST);
    type("composeTitle", "Hello");
    type("composeText", "body");
    fireEvent.keyDown(field("composeText"), { key: "Enter", ctrlKey: true });
    await sendStep();
    expect(onSend).not.toHaveBeenCalled();
    await confirmSend();
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  test("the send step holds category and signature; they are sent and saved", async () => {
    writeComposeDraft({
      key: "post:test",
      kind: "post",
      title: "Hello",
      text: "body",
      category: "2",
      signature: "x",
    });
    const { onSend } = renderPage(POST);
    expect(screen.queryByText("更多選項")).toBe(null);
    expect(field("composeCategory")).toBe(null);
    submit();
    await sendStep();
    expect(field("composeCategory").value).toBe("2");
    expect(field("composeSignature").value).toBe("x");
    expect(document.querySelector('input[name="composeDestination"]')).toBe(null);
    await confirmSend();
    expect(onSend).toHaveBeenCalledWith({
      kind: "post",
      draftKey: "post:test",
      title: "Hello",
      text: "body",
      category: "2",
      destination: "board",
      signature: "x",
    });
  });

  test("return to editing closes the step and sends nothing", async () => {
    const { onSend } = renderPage(POST);
    type("composeTitle", "Hello");
    type("composeText", "body");
    submit();
    await sendStep();
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_backToEdit") }));
    await sendStepGone();
    expect(onSend).not.toHaveBeenCalled();
    expect(field("composeText").value).toBe("body");
  });

  test("a failed check never opens the step", async () => {
    renderPage(POST);
    type("composeText", "body");
    submit();
    fireEvent.keyDown(field("composeText"), { key: "Enter", ctrlKey: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("composeSendStep")).toBe(null);
  });

  test("an empty post opens on the title; a restored title opens on the text", async () => {
    const first = renderPage(POST);
    await waitFor(() => expect(document.activeElement).toBe(field("composeTitle")));
    first.unmount();
    writeComposeDraft({ key: "post:test", kind: "post", title: "Hello", text: "body" });
    renderPage(POST);
    await waitFor(() => expect(document.activeElement).toBe(field("composeText")));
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

  // A tap elsewhere that leaves the page first (the inbox's new-mail item,
  // #325): the controller's leaveAsked runs the page's own cancel.
  test("a leave asked of the page runs its cancel: an empty page closes at once", () => {
    const { onCancel, props } = renderPage(POST, { leaveAsked: 0 });
    expect(onCancel).not.toHaveBeenCalled();
    props({ leaveAsked: 1 });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  test("a leave asked of a page with text asks; keep editing tells the controller", async () => {
    const onKeepEditing = vi.fn();
    const { onCancel, props } = renderPage(POST, { leaveAsked: 0, onKeepEditing });
    type("composeText", "body");
    props({ leaveAsked: 1, onKeepEditing });
    fireEvent.click(await confirmButton("composePage_continueEditing"));
    expect(onKeepEditing).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    expect(field("composeText").value).toBe("body");
    await waitFor(() => expect(screen.queryByTestId("composeConfirm")).toBe(null));
    // The same count again asks nothing.
    props({ leaveAsked: 1, onKeepEditing });
    expect(screen.queryByTestId("composeConfirm")).toBe(null);
  });

  // #325: the writing page's own bell shows only with something new.
  test("the inbox bell appears only with new mail or unread water balls, icon only", () => {
    const messageInbox = new MessageInbox({});
    const pttchrome = { messageInbox, mobile: true, registerSheetDismiss: () => () => {} };
    renderPage(POST, { pttchrome });
    const bell = () => document.querySelector("[data-inbox-bell]");
    expect(bell()).toBeNull();
    act(() =>
      messageInbox.noteScreen("【主功能表】    你有新信件    批踢踢實業坊", 1),
    );
    expect(bell()).not.toBeNull();
    expect(bell().hasAttribute("data-new-mail")).toBe(true);
    expect(bell().textContent).toBe("");
    expect(bell().getAttribute("aria-label")).toContain(i18n("mobileAppBar_newMail"));
    act(() => messageInbox.setOpen(true));
    // Open stays (it is being read), then the read list goes quiet again.
    act(() => messageInbox.noteScreen("【主功能表】        你有新信件        批踢踢實業坊", 1));
    expect(bell()).not.toBeNull();
    act(() => messageInbox.setOpen(false));
    expect(bell()).not.toBeNull();
    // The new mail read, its item goes (#325), and with it the bell.
    act(() => messageInbox.noteScreen("【主功能表】                    批踢踢實業坊", 1));
    expect(bell()).toBeNull();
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

// real-input: tests/e2e/offline/mobile_compose.offline.spec.js
describe("colour helper", () => {
  const open = (props) => {
    const utils = renderPage(POST, props);
    fireEvent.click(
      screen.getByRole("button", {
        name: i18n(props && props.mobile ? "composePage_colorsOnly" : "composePage_colors"),
      }),
    );
    return utils;
  };
  const swatch = (n) => screen.getByRole("button", { name: i18n("composePage_helperSwatch").replace("#n#", n) });

  test("on the phone a docked panel inserts the codes and the text keeps the focus", async () => {
    open({ mobile: true });
    const helper = screen.getByTestId("composeColorHelper");
    // What ␛ means is said in the panel itself, not under the text.
    expect(helper.textContent).toContain(i18n("composePage_colorNote"));
    expect(screen.getAllByText(i18n("composePage_colorNote"))).toHaveLength(1);
    const text = field("composeText");
    type("composeText", "ab");
    text.focus();
    text.setSelectionRange(1, 1);
    // A press on the panel must not take the focus from the text.
    expect(fireEvent.mouseDown(swatch(1))).toBe(false);
    expect(fireEvent.pointerDown(swatch(1))).toBe(false);
    fireEvent.click(swatch(1));
    expect(text.value).toBe("a␛[0;31mb");
    expect(document.activeElement).toBe(text);
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_helperBold") }));
    fireEvent.click(swatch(2));
    expect(text.value).toContain("␛[1;32m");
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_helperBold") }));
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_helperBlink") }));
    fireEvent.click(swatch(3));
    expect(text.value).toContain("␛[0;5;33m");
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_helperBg") }));
    expect(swatch(9)).toBeDisabled();
    fireEvent.click(swatch(4));
    expect(text.value).toContain("␛[44m");
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_helperReset") }));
    expect(text.value).toContain("␛[m");
    expect(document.activeElement).toBe(text);
  });

  test("on the phone the panel also inserts symbols and emoticons by group", () => {
    open({ mobile: true });
    const text = field("composeText");
    text.focus();
    fireEvent.click(screen.getByRole("button", { name: i18n("symTitle") }));
    // The colour switches give way to the symbol groups.
    expect(screen.queryByRole("button", { name: i18n("composePage_helperBold") })).toBe(null);
    fireEvent.click(screen.getByRole("button", { name: i18n("symTitle_general") }));
    const items = screen.getByTestId("composeHelperItems");
    const first = items.querySelector("button");
    expect(fireEvent.pointerDown(first)).toBe(false);
    fireEvent.click(first);
    expect(text.value).toBe(first.textContent);
    expect(document.activeElement).toBe(text);
    fireEvent.click(screen.getByRole("button", { name: i18n("emoTitle") }));
    const emoticon = screen.getByTestId("composeHelperItems").querySelector("button");
    fireEvent.click(emoticon);
    expect(text.value).toBe(first.textContent + emoticon.textContent);
  });

  test("the close button hides the panel", () => {
    open({ mobile: true });
    fireEvent.click(screen.getByRole("button", { name: i18n("composePage_helperClose") }));
    expect(screen.queryByTestId("composeColorHelper")).toBe(null);
  });

  test("desktop keeps the floating input helper", async () => {
    open();
    expect((await screen.findAllByText(i18n("colorTitle"))).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("composeColorHelper")).toBe(null);
  });
});

describe("mail", () => {
  const MAIL = { kind: "mail", recipient: "" };
  const MAIL_REPLY = { kind: "mailReply", recipient: "someone", title: "Hello mail" };
  const fillMail = (recipient = "friend") => {
    type("composeRecipient", recipient);
    type("composeTitle", "Hi");
    type("composeText", "body");
  };

  test("a new mail asks for the recipient above the title and sends it with keepCopy", async () => {
    const { onSend } = renderPage(MAIL);
    expect(screen.getByText(i18n("composePage_titleMail"))).toBeTruthy();
    expect(field("composeRecipient").value).toBe("");
    expect(screen.queryByTestId("composeQuoteAsk")).toBe(null);
    expect(field("composeCategory")).toBe(null);
    fillMail();
    expect(screen.getByText(i18n("composePage_titleMail") + " · friend")).toBeTruthy();
    submit();
    await sendStep();
    expect(field("composeCategory")).toBe(null);
    expect(document.querySelector('input[name="composeDestination"]')).toBe(null);
    expect(field("composeKeepCopy").checked).toBe(false);
    fireEvent.click(field("composeKeepCopy"));
    await confirmSend();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toMatchObject({
      kind: "mail",
      title: "Hi",
      text: "body",
      signature: "default",
      recipient: "friend",
      keepCopy: true,
    });
    const draft = readComposeDraft(onSend.mock.calls[0][0].draftKey);
    expect(draft).toMatchObject({ recipient: "friend", keepCopy: true });
  });

  test.each(["", "a", "1abc", "abc-def", "abcdefghijklm"])("recipient %j blocks sending", (value) => {
    renderPage(MAIL);
    fillMail(value);
    expect(sendButton()).toBeDisabled();
    if (value) expect(screen.getByText(i18n("composePage_recipientInvalid"))).toBeTruthy();
  });

  test("a valid recipient (letter, then 1-11 letters or digits) is accepted", () => {
    renderPage(MAIL);
    fillMail("ab");
    expect(sendButton()).toBeEnabled();
    type("composeRecipient", "A1234567890b");
    expect(sendButton()).toBeEnabled();
  });

  test("focus: recipient when empty, then title, then text", async () => {
    const first = renderPage(MAIL);
    await waitFor(() => expect(document.activeElement).toBe(field("composeRecipient")));
    first.unmount();
    const second = renderPage({ kind: "mail", recipient: "friend" });
    await waitFor(() => expect(document.activeElement).toBe(field("composeTitle")));
    second.unmount();
    writeComposeDraft({
      key: composeDraftKey({ kind: "mail" }),
      kind: "mail",
      recipient: "friend",
      title: "T",
      text: "kept",
      keepCopy: true,
    });
    const { onSend } = renderPage(MAIL);
    await waitFor(() => expect(document.activeElement).toBe(field("composeText")));
    expect(field("composeRecipient").value).toBe("friend");
    submit();
    await sendStep();
    expect(field("composeKeepCopy").checked).toBe(true);
    await confirmSend();
    expect(onSend.mock.calls[0][0]).toMatchObject({ recipient: "friend", keepCopy: true });
  });

  test("a mail reply shows the recipient read-only, opens with no quote and focuses the text", async () => {
    const { onSend } = renderPage(MAIL_REPLY, { quote: READY });
    expect(screen.getByText(i18n("composePage_titleMailReply") + " · someone")).toBeTruthy();
    expect(screen.queryByTestId("composeQuoteAsk")).toBe(null);
    expect(field("composeText").value).toBe("");
    await chooseQuote();
    expect(field("composeRecipient").readOnly).toBe(true);
    expect(field("composeRecipient").value).toBe("someone");
    expect(field("composeTitle").value).toBe("Re: Hello mail");
    expect(field("composeText").value).toBe(QUOTE);
    await waitFor(() => expect(document.activeElement).toBe(field("composeText")));
    type("composeText", QUOTE + "thanks");
    submit();
    await sendStep();
    expect(document.querySelector('input[name="composeDestination"]')).toBe(null);
    await confirmSend();
    expect(onSend.mock.calls[0][0]).toMatchObject({
      kind: "mailReply",
      title: "Re: Hello mail",
      recipient: "someone",
      keepCopy: false,
      category: "0",
      destination: "board",
    });
  });

  test("board payloads carry no recipient or keepCopy", async () => {
    const { onSend } = renderPage(POST);
    type("composeTitle", "t");
    type("composeText", "x");
    submit();
    await confirmSend();
    expect(onSend.mock.calls[0][0]).not.toHaveProperty("recipient");
    expect(onSend.mock.calls[0][0]).not.toHaveProperty("keepCopy");
  });
});
