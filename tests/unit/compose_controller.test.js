// @unit-env browser
// The reply and post entrance (src/js/compose_controller.js): core.openCompose
// against a fake compose session and a fake core that presents an
// easy-reading article or article list.

import {
  ComposeController,
  composeMessage,
  DISCONNECTED,
} from "../../src/js/compose_controller";
import { HINT_ERROR } from "../../src/js/status_hint";
import { COMPOSE_FAIL } from "../../src/js/compose_session";
import { FLOW_FAIL } from "../../src/js/compose_flow";
import { QUOTE_FAIL } from "../../src/js/compose_quote";
import { setupI18n, i18n } from "../../src/js/i18n";
import { zh_TW as zh } from "../../src/js/zh_TW_messages";
import { en_US as en } from "../../src/js/en_US_messages";
import { writeComposeDraft, readComposeDraft } from "../../src/js/compose_draft";

beforeAll(() => setupI18n());
beforeEach(() => localStorage.clear());

const ARTICLE = [
  " 作者  someone (Some One)                                    看板  Test",
  " 標題  [問題] Hello",
  " 時間  Mon Nov 23 21:00:00 2026",
  "─".repeat(39),
  "first line",
];

// A session that records what it was asked and answers when the test says.
function fakeSession() {
  const s = {
    active: false,
    onChange: null,
    report: null,
    get busy() {
      return this.active;
    },
    probe: vi.fn((kind, onAnswer) => s._begin("probe", onAnswer)),
    start: vi.fn((payload, request, onResult) => s._begin("sending", onResult)),
    fetchQuote: vi.fn((mode, onResult) => s._begin("quote", onResult)),
    cancel: vi.fn(),
    _begin(phase, report) {
      if (s.active) return false;
      s.active = true;
      s.report = report;
      if (s.onChange) s.onChange({ phase, screen: null });
      return true;
    },
    progress(p) {
      if (s.onChange) s.onChange(p);
    },
    answer(outcome) {
      s.active = false;
      if (s.onChange) s.onChange(null);
      const report = s.report;
      s.report = null;
      report(outcome);
    },
  };
  return s;
}

// A mail from alice as easy reading holds it (#230).
const MAIL = [
  " 作者  Alice (Alice A.)",
  " 標題  [問題] 想請教一件事",
  " 時間  Mon Nov 23 21:00:00 2026",
  "─".repeat(39),
  "哈囉，",
];

// on: 'article' (an easy-reading article of board Test), 'list' (Test's
// easy-reading article list), 'mail' (a mail open over the suspended mailbox)
// or 'mailbox' (the easy-reading mailbox list).
function setup({ on = "article", layer = true } = {}) {
  const session = fakeSession();
  const mailbox = on === "mail" || on === "mailbox";
  const listSession = {
    aidJumpBoard: vi.fn(() => (on === "list" ? "Test" : null)),
    isUserList: vi.fn(() => false),
    isGemList: vi.fn(() => false),
    isMailList: vi.fn(() => mailbox),
    mailboxPresented: vi.fn(() => on === "mailbox"),
  };
  const core = {
    view: {
      useEasyReadingMode: true,
      _articleTitle: on === "mail" ? "[問題] 想請教一件事" : "[問題] Hello",
      _articleAuthor: on === "mail" ? "alice" : "someone",
      flashListHint: vi.fn(),
    },
    buf: {
      startedEasyReading: true,
      pageState: on === "article" || on === "mail" ? 3 : 2,
      easyReadingFunctionMode: false,
      rows: 24,
      cols: 80,
      pageLines: (on === "mail" ? MAIL : ARTICLE).map((t) => ({ t })),
      getRowText: (r, c0, c1, acc) => (acc ? acc[r].t : ""),
    },
    easyReading: { _readingMail: vi.fn(() => on === "mail") },
    aidNavigation: {
      readingBoard: vi.fn(() => (on === "article" ? "Test" : null)),
      currentPostAid: vi.fn(() => ({ aid: "1AbCdEfG", board: "test" })),
    },
    listSession,
    activeListSession: () => listSession,
    setModalOpen: vi.fn(),
    compose: session,
  };
  const ctrl = new ComposeController(core);
  core.composeController = ctrl;
  const snaps = [];
  if (layer) ctrl.subscribe((snap) => snaps.push(snap));
  return { core, ctrl, session, snaps };
}

const lastModal = (core) => core.setModalOpen.mock.calls.at(-1);
const REPLY_PAYLOAD = {
  kind: "reply",
  draftKey: "reply:test:1AbCdEfG",
  title: "Re: [問題] Hello",
  text: "answer",
  category: "0",
  destination: "board",
  signature: "default",
};

const QUOTE = "※ 引述《someone (Some One)》之銘言：\n: first line\n";

// The writing page open. A new reply's page starts with PTT's quote on its
// way (fetchQuote): quote 'fetching' leaves that fetch running, otherwise it
// is answered with QUOTE.
function writing(opts) {
  const t = setup(opts);
  const on = opts && opts.on;
  const post = on === "list" || on === "mailbox";
  t.ctrl.open(post ? "post" : "reply");
  t.session.answer(
    on === "list"
      ? { blocked: false, categories: ["問題", "建議"] }
      : on === "mail" || on === "mailbox"
        ? { blocked: false }
        : { blocked: false, mail: true },
  );
  if (!post && !(opts && opts.quote === "fetching"))
    t.session.answer({ kind: "done", mode: "quote", text: QUOTE });
  return t;
}

describe("openCompose", () => {
  test("a reply asks PTT, then opens the page with the article easy reading holds", () => {
    const { ctrl, session, core } = setup();
    expect(ctrl.open("reply")).toBe(true);
    expect(session.probe).toHaveBeenCalledWith("reply", expect.any(Function));
    expect(ctrl.snapshot()).toMatchObject({ mode: "probe", progress: { phase: "probe" } });
    expect(lastModal(core)).toEqual(["compose", true]);

    session.answer({ blocked: false, mail: true });
    const snap = ctrl.snapshot();
    expect(snap.mode).toBe("writing");
    expect(snap.request).toEqual({
      kind: "reply",
      board: "Test",
      aid: "1AbCdEfG",
      title: "[問題] Hello",
      author: "someone",
      categories: [],
      mailAllowed: true,
      mailOnly: null,
      largeBoard: false,
    });
    expect(lastModal(core)).toEqual(["compose", true]);
  });

  test("a post from the article list takes the board's categories from the probe", () => {
    const { ctrl, session } = setup({ on: "list" });
    expect(ctrl.open("post")).toBe(true);
    expect(session.probe).toHaveBeenCalledWith("post", expect.any(Function));
    session.answer({ blocked: false, categories: ["問題", "建議"] });
    expect(ctrl.snapshot().request).toEqual({
      kind: "post",
      board: "Test",
      categories: ["問題", "建議"],
      mailAllowed: false,
      mailOnly: null,
      largeBoard: false,
    });
  });

  test.each([
    ["no compose layer mounted", { layer: false }, () => {}],
    ["a native pager", {}, (core) => (core.buf.startedEasyReading = false)],
    ["a mirrored native prompt", {}, (core) => (core.buf.easyReadingFunctionMode = true)],
    ["the digest or no READING state", {}, (core) => core.aidNavigation.readingBoard.mockReturnValue(null)],
    ["the article list", {}, (core) => (core.buf.pageState = 2)],
  ])("a reply does nothing over %s", (_, opts, arrange) => {
    const { ctrl, core, session } = setup(opts);
    arrange(core);
    expect(ctrl.open("reply")).toBe(false);
    expect(session.probe).not.toHaveBeenCalled();
    expect(ctrl.mode).toBe("idle");
    expect(core.setModalOpen).not.toHaveBeenCalled();
  });

  test.each([
    ["a gem directory", (core) => core.listSession.isGemList.mockReturnValue(true)],
    ["the user list", (core) => core.listSession.isUserList.mockReturnValue(true)],
    ["search results or a busy list", (core) => core.listSession.aidJumpBoard.mockReturnValue(null)],
    ["another list session", (core) => (core.activeListSession = () => ({}))],
    [
      "a list with easy reading switched off",
      () => localStorage.setItem("pttchrome.pref.v1", JSON.stringify({ values: { enableEasyReading: false } })),
    ],
  ])("a post does nothing over %s", (_, arrange) => {
    const { ctrl, core, session } = setup({ on: "list" });
    arrange(core);
    expect(ctrl.open("post")).toBe(false);
    expect(session.probe).not.toHaveBeenCalled();
  });

  test("a post over search results stays with the caller even while the wire is busy", () => {
    const { ctrl, core, session } = setup({ on: "list" });
    core.listSession.aidJumpBoard.mockReturnValue(null);
    core.logout = { active: true };
    expect(ctrl.open("post")).toBe(false);
    expect(core.view.flashListHint).not.toHaveBeenCalled();
    expect(session.probe).not.toHaveBeenCalled();
  });

  test("a post over a mailbox easy reading does not present stays with the caller", () => {
    const { ctrl, core, session } = setup({ on: "mailbox" });
    core.listSession.mailboxPresented.mockReturnValue(false);
    expect(ctrl.open("post")).toBe(false);
    expect(session.probe).not.toHaveBeenCalled();
  });

  test.each([
    ["an article", "reply", { on: "article" }],
    ["a post list", "post", { on: "list" }],
    ["a mail", "reply", { on: "mail" }],
    ["the mailbox", "post", { on: "mailbox" }],
  ])("a busy wire over %s is handled here with the hint, nothing sent", (_, kind, opts) => {
    const t = setup(opts);
    t.core.logout = { active: true };
    expect(t.ctrl.open(kind)).toBe(true);
    expect(t.core.view.flashListHint).toHaveBeenCalledTimes(1);
    expect(t.core.view.flashListHint.mock.calls[0][0]).toBeTruthy();
    expect(t.core.view.flashListHint.mock.calls[0][2]).toBe(HINT_ERROR);
    expect(t.session.probe).not.toHaveBeenCalled();
    expect(t.ctrl.mode).toBe("idle");
    expect(t.core.setModalOpen).not.toHaveBeenCalled();
  });

  test("a running compose session without another sequence shows the busy message", () => {
    const { ctrl, core, session } = setup();
    core.compose.active = true;
    expect(ctrl.open("reply")).toBe(true);
    expect(core.view.flashListHint).toHaveBeenCalledWith(i18n("composePage_busy"), expect.any(Number), HINT_ERROR);
    expect(session.probe).not.toHaveBeenCalled();
  });

  test("a post list whose title has no board name is refused with a hint, nothing sent", () => {
    const { ctrl, core, session } = setup({ on: "list" });
    core.listSession.aidJumpBoard.mockReturnValue("【板主：someone】");
    expect(ctrl.open("post")).toBe(true);
    expect(core.view.flashListHint).toHaveBeenCalledWith(
      i18n("composePage_noBoardName"),
      expect.any(Number),
      HINT_ERROR,
    );
    expect(session.probe).not.toHaveBeenCalled();
    expect(ctrl.mode).toBe("idle");
  });

  test("a post from a list reached before any article opened in easy reading", () => {
    // view.useEasyReadingMode is set when an article opens and stays latched
    // afterwards; a fresh list has it false.
    const { ctrl, core, session } = setup({ on: "list" });
    core.view.useEasyReadingMode = false;
    expect(ctrl.open("post")).toBe(true);
    expect(session.probe).toHaveBeenCalledWith("post", expect.any(Function));
  });

  test("an unknown kind, or the page already open, does nothing", () => {
    const { ctrl, session } = writing();
    expect(ctrl.open("mail")).toBe(false);
    expect(ctrl.open("reply")).toBe(false);
    expect(session.probe).toHaveBeenCalledTimes(1);
  });

  test("a probe the session does not start leaves nothing shown", () => {
    const { ctrl, core, session } = setup();
    session.probe.mockReturnValue(false);
    expect(ctrl.open("reply")).toBe(false);
    expect(ctrl.mode).toBe("idle");
    expect(lastModal(core)).toEqual(["compose", false]);
  });
});

describe("mail (#230)", () => {
  test("a reply over an open mail is a mail reply to its author", () => {
    const { ctrl, session } = setup({ on: "mail" });
    expect(ctrl.open("reply")).toBe(true);
    expect(session.probe).toHaveBeenCalledWith("mailReply", expect.any(Function));
    expect(ctrl.snapshot().kind).toBe("mailReply");
    session.answer({ blocked: false });
    expect(ctrl.snapshot().request).toEqual({
      kind: "mailReply",
      recipient: "Alice",
      author: "Alice",
      title: "[問題] 想請教一件事",
      categories: [],
      mailAllowed: false,
      mailOnly: null,
      largeBoard: false,
    });
    // PTT's quote of the mail is on its way.
    expect(session.fetchQuote).toHaveBeenCalledWith("quote", expect.any(Function), "mailReply");
  });

  test("a post over the mailbox list is a new mail", () => {
    const { ctrl, session } = setup({ on: "mailbox" });
    expect(ctrl.open("post")).toBe(true);
    expect(session.probe).toHaveBeenCalledWith("mail", expect.any(Function));
    session.answer({ blocked: false });
    expect(ctrl.snapshot().request).toEqual({
      kind: "mail",
      recipient: "",
      categories: [],
      mailAllowed: false,
      mailOnly: null,
      largeBoard: false,
    });
    expect(session.fetchQuote).not.toHaveBeenCalled();
  });

  test.each([
    ["mail", "reply", "composePage_refusedMailReply"],
    ["mailbox", "post", "composePage_refusedMail"],
  ])("a refusal over the %s is titled for mail", (on, kind, title) => {
    const { ctrl, session } = setup({ on });
    ctrl.open(kind);
    session.answer({ blocked: true, source: "ptt", reason: "refused", message: "無法回信。" });
    expect(ctrl.snapshot().notice).toMatchObject({ title: i18n(title), message: "無法回信。", source: "ptt" });
  });

  test("a sent mail clears its draft and says so", () => {
    const { ctrl, session, core } = writing({ on: "mailbox" });
    const payload = { kind: "mail", draftKey: "mail:", recipient: "bob", title: "Hi", text: "x", keepCopy: false };
    writeComposeDraft({ key: "mail:", kind: "mail", text: "x" });
    expect(ctrl.send(payload)).toBe(true);
    session.answer({ kind: "done" });
    expect(readComposeDraft("mail:")).toBeNull();
    expect(core.view.flashListHint).toHaveBeenCalledWith(i18n("composePage_doneMail"), expect.any(Number), undefined);
  });

  test("a failed mail reply keeps the page and is titled for mail", () => {
    const { ctrl, session } = writing({ on: "mail" });
    const payload = { kind: "mailReply", draftKey: "mail-reply:Alice:[問題] 想請教一件事", title: "Re: x", text: "x" };
    ctrl.send(payload);
    session.answer({ kind: "fail", source: "client", reason: COMPOSE_FAIL.articleMoved, message: "" });
    expect(ctrl.snapshot().notice).toMatchObject({ title: i18n("composePage_failedMailReply"), editable: true });
  });

  test("a mail reply is sent only while that mail is still shown", () => {
    const { ctrl, session, core } = writing({ on: "mail" });
    core.easyReading._readingMail.mockReturnValue(false);
    expect(ctrl.send({ kind: "mailReply", title: "Re: x", text: "x" })).toBe(false);
    expect(session.start).not.toHaveBeenCalled();
  });

  // The same mail: its author (any case) and its title.
  test("a mail reply is sent only to the mail it was written for", () => {
    const sent = (change) => {
      const { ctrl, session, core } = writing({ on: "mail" });
      change(core);
      const ok = ctrl.send({ kind: "mailReply", title: "Re: x", text: "x" });
      return { ok, started: session.start.mock.calls.length };
    };
    expect(sent(() => {})).toEqual({ ok: true, started: 1 });
    // Another mail from the same author.
    expect(sent((core) => (core.view._articleTitle = "[問題] 另一封"))).toEqual({ ok: false, started: 0 });
    // Another author: the header's id read again.
    expect(
      sent((core) => (core.buf.pageLines = core.buf.pageLines.map(({ t }) => ({ t: t.replace("Alice", "bob") })))),
    ).toEqual({ ok: false, started: 0 });
    // The same author written in another case is the same id.
    expect(
      sent((core) => (core.buf.pageLines = core.buf.pageLines.map(({ t }) => ({ t: t.replace("Alice", "ALICE") })))),
    ).toEqual({ ok: true, started: 1 });
  });

  test("a new mail is sent only while the mailbox is still shown", () => {
    const { ctrl, session, core } = writing({ on: "mailbox" });
    core.listSession.mailboxPresented.mockReturnValue(false);
    expect(ctrl.send({ kind: "mail", recipient: "bob", title: "x", text: "x" })).toBe(false);
    expect(session.start).not.toHaveBeenCalled();
  });

  test.each(["keepCopy", "mailSent"])("no cancel once PTT sent the mail (%s)", (screen) => {
    const { ctrl, session } = writing({ on: "mailbox" });
    ctrl.send({ kind: "mail", recipient: "bob", title: "x", text: "x" });
    session.progress({ phase: "sending", screen });
    expect(ctrl.snapshot().canCancel).toBe(false);
  });

  test("a disconnect while writing a mail is titled for mail", () => {
    const { ctrl } = writing({ on: "mailbox" });
    ctrl.reset();
    expect(ctrl.snapshot().notice.title).toBe(i18n("composePage_failedMail"));
  });
});

describe("the author's mailbox only (#324)", () => {
  test.each(["noReply", "boardBlocked"])(
    "a board that takes no reply (%s) opens the page for the author's mailbox, with PTT's quote on its way",
    (why) => {
      const { ctrl, session } = setup();
      ctrl.open("reply");
      session.answer({ blocked: false, mail: true, mailOnly: why });
      expect(ctrl.snapshot()).toMatchObject({
        mode: "writing",
        request: { kind: "reply", board: "Test", author: "someone", mailAllowed: true, mailOnly: why },
      });
      expect(session.fetchQuote).toHaveBeenCalledWith("quote", expect.any(Function), "reply");
    },
  );

  test("a reply mailed to the author says it was mailed", () => {
    const { ctrl, session, core } = writing();
    writeComposeDraft({ key: REPLY_PAYLOAD.draftKey, kind: "reply", text: "answer" });
    expect(ctrl.send({ ...REPLY_PAYLOAD, destination: "mail" })).toBe(true);
    expect(session.start).toHaveBeenCalledWith(
      expect.objectContaining({ destination: "mail" }),
      expect.objectContaining({ kind: "reply" }),
      expect.any(Function),
    );
    session.answer({ kind: "done" });
    expect(readComposeDraft(REPLY_PAYLOAD.draftKey)).toBeNull();
    expect(core.view.flashListHint).toHaveBeenCalledWith(
      i18n("composePage_doneMailReply"),
      expect.any(Number),
      undefined,
    );
  });

  test("a reply to the author's mailbox that failed is titled for mail", () => {
    const { ctrl, session } = writing();
    ctrl.send({ ...REPLY_PAYLOAD, destination: "mail" });
    session.answer({ kind: "fail", source: "ptt", reason: "refused", message: "放棄寄信。" });
    expect(ctrl.snapshot().notice).toMatchObject({
      title: i18n("composePage_failedMailReply"),
      message: "放棄寄信。",
      editable: true,
    });
  });
});

describe("a refused probe", () => {
  test("PTT's refusal is shown in its own words; closing it shows nothing", () => {
    const { ctrl, session, core } = setup();
    ctrl.open("reply");
    session.answer({ blocked: true, source: "ptt", reason: "refused", message: "你沒有發文權限" });
    expect(ctrl.snapshot()).toMatchObject({
      mode: "notice",
      request: null,
      notice: {
        title: i18n("composePage_refusedReply"),
        message: "你沒有發文權限",
        source: "ptt",
        editable: false,
      },
    });
    ctrl.closeNotice(true);
    expect(ctrl.mode).toBe("idle");
    expect(lastModal(core)).toEqual(["compose", false]);
  });

  test("the client's reason is worded by the client", () => {
    const { ctrl, session } = setup({ on: "list" });
    ctrl.open("post");
    session.answer({ blocked: true, source: "client", reason: COMPOSE_FAIL.notAllowed, message: "" });
    expect(ctrl.snapshot().notice).toMatchObject({
      title: i18n("composePage_refusedPost"),
      message: i18n("composePage_reason_notAllowed"),
      source: "client",
    });
  });

  test("a probe the reader stopped closes quietly", () => {
    const { ctrl, session } = setup();
    ctrl.open("reply");
    expect(ctrl.snapshot().canCancel).toBe(true);
    ctrl.cancelRun();
    expect(session.cancel).toHaveBeenCalled();
    session.answer({ kind: "cancel", source: "client", reason: COMPOSE_FAIL.cancelled, message: "" });
    expect(ctrl.mode).toBe("idle");
  });
});

describe("the writing page", () => {
  test("cancel sends nothing and keeps the draft", () => {
    const { ctrl, session } = writing();
    writeComposeDraft({ key: REPLY_PAYLOAD.draftKey, kind: "reply", text: "kept" });
    ctrl.cancelPage();
    expect(ctrl.mode).toBe("idle");
    expect(session.start).not.toHaveBeenCalled();
    expect(readComposeDraft(REPLY_PAYLOAD.draftKey)).not.toBeNull();
  });

  test("a sent reply clears its draft, closes the page and says so", () => {
    const { ctrl, session, core } = writing();
    writeComposeDraft({ key: REPLY_PAYLOAD.draftKey, kind: "reply", text: "answer" });
    expect(ctrl.send(REPLY_PAYLOAD)).toBe(true);
    expect(session.start).toHaveBeenCalledWith(REPLY_PAYLOAD, ctrl.snapshot().request, expect.any(Function));
    expect(ctrl.snapshot()).toMatchObject({ mode: "sending", progress: { phase: "sending" } });
    session.progress({ phase: "sending", screen: "editor" });
    expect(ctrl.snapshot().progress).toEqual({ phase: "sending", screen: "editor" });

    session.answer({ kind: "done" });
    expect(ctrl.mode).toBe("idle");
    expect(ctrl.snapshot().request).toBeNull();
    expect(readComposeDraft(REPLY_PAYLOAD.draftKey)).toBeNull();
    expect(core.view.flashListHint).toHaveBeenCalledWith(i18n("composePage_doneReply"), expect.any(Number), undefined);
    expect(lastModal(core)).toEqual(["compose", false]);
  });

  test("the modal source stays held from the page through the overlay", () => {
    const { ctrl, core } = writing();
    ctrl.send(REPLY_PAYLOAD);
    expect(core.setModalOpen.mock.calls.every(([, open]) => open)).toBe(true);
  });

  test("a failed send keeps the draft, says why, and offers the page again", () => {
    const { ctrl, session } = writing({ on: "list" });
    const payload = { ...REPLY_PAYLOAD, kind: "post", draftKey: "post:test" };
    writeComposeDraft({ key: "post:test", kind: "post", text: "body" });
    ctrl.send(payload);
    session.answer({ kind: "fail", source: "client", reason: FLOW_FAIL.titleRefused, message: "" });
    expect(ctrl.snapshot()).toMatchObject({
      mode: "notice",
      notice: {
        title: i18n("composePage_failedPost"),
        message: i18n("composePage_reason_titleRefused"),
        source: "client",
        editable: true,
      },
    });
    expect(readComposeDraft("post:test")).not.toBeNull();
    const request = ctrl.snapshot().request;
    ctrl.closeNotice(true);
    expect(ctrl.snapshot()).toMatchObject({ mode: "writing", request, notice: null });
  });

  test("a send the reader stopped goes back to the page", () => {
    const { ctrl, session, core } = writing();
    ctrl.send(REPLY_PAYLOAD);
    session.progress({ phase: "sending", screen: "editor" });
    ctrl.cancelRun();
    expect(session.cancel).toHaveBeenCalled();
    session.answer({ kind: "cancel", source: "client", reason: COMPOSE_FAIL.cancelled, message: "" });
    expect(ctrl.mode).toBe("writing");
    expect(core.view.flashListHint).toHaveBeenCalledWith(i18n("composePage_stopped"), expect.any(Number), undefined);
  });

  test.each(["saveMenu", "signature", "posted", "pause"])(
    "no cancel once PTT saved (%s)",
    (screen) => {
      const { ctrl, session } = writing();
      ctrl.send(REPLY_PAYLOAD);
      session.progress({ phase: "sending", screen });
      expect(ctrl.snapshot().canCancel).toBe(false);
      ctrl.cancelRun();
      expect(session.cancel).not.toHaveBeenCalled();
    },
  );

  test("no cancel while leaving PTT's flow", () => {
    const { ctrl, session } = writing();
    ctrl.send(REPLY_PAYLOAD);
    session.progress({ phase: "leaving", screen: "editor" });
    expect(ctrl.snapshot().canCancel).toBe(false);
  });

  test("a send while the wire is busy stays on the page with the hint", () => {
    const { ctrl, session, core } = writing();
    core.articleHold = { held: true };
    expect(ctrl.send(REPLY_PAYLOAD)).toBe(false);
    expect(session.start).not.toHaveBeenCalled();
    expect(ctrl.mode).toBe("writing");
    expect(core.view.flashListHint).toHaveBeenCalledWith(i18n("articleHold_keys"), expect.any(Number), "error");
  });

  test("a send away from the page it started from stays on the page", () => {
    const { ctrl, session, core } = writing();
    core.aidNavigation.readingBoard.mockReturnValue("Other");
    expect(ctrl.send(REPLY_PAYLOAD)).toBe(false);
    expect(session.start).not.toHaveBeenCalled();
    expect(ctrl.mode).toBe("writing");
    expect(core.view.flashListHint).toHaveBeenCalledWith(i18n("composePage_notReady"), expect.any(Number), "error");
  });

  test("a send the session does not start goes back to the page", () => {
    const { ctrl, session } = writing();
    session.start.mockReturnValue(false);
    expect(ctrl.send(REPLY_PAYLOAD)).toBe(false);
    expect(ctrl.mode).toBe("writing");
  });
});

describe("PTT's quote (stage 2)", () => {
  test("a new reply's page opens with PTT's Y quote on its way, then has it", () => {
    const { ctrl, session } = writing({ quote: "fetching" });
    expect(session.fetchQuote).toHaveBeenCalledWith("quote", expect.any(Function), "reply");
    expect(ctrl.snapshot()).toMatchObject({
      mode: "writing",
      quote: { quote: { status: "loading" }, all: { status: "idle" } },
    });
    // The fetch runs under the page: its progress is not the overlay's.
    session.progress({ phase: "quote", screen: "editor" });
    expect(ctrl.snapshot().progress).toBeNull();
    session.answer({ kind: "done", mode: "quote", text: QUOTE });
    expect(ctrl.snapshot().quote.quote).toEqual({ status: "ready", text: QUOTE, message: "" });
    expect(ctrl.mode).toBe("writing");
  });

  test("a reply with a draft fetches nothing as it opens", () => {
    const t = setup();
    writeComposeDraft({ key: REPLY_PAYLOAD.draftKey, kind: "reply", text: "kept" });
    t.ctrl.open("reply");
    t.session.answer({ blocked: false, mail: true });
    expect(t.session.fetchQuote).not.toHaveBeenCalled();
    expect(t.ctrl.snapshot().quote.quote.status).toBe("idle");
  });

  test("a post fetches no quote", () => {
    const { session } = writing({ on: "list" });
    expect(session.fetchQuote).not.toHaveBeenCalled();
  });

  test("All is fetched on request, after the fetch on the wire", () => {
    const { ctrl, session } = writing({ quote: "fetching" });
    ctrl.fetchQuote("all");
    expect(ctrl.snapshot().quote.all.status).toBe("loading");
    expect(session.fetchQuote).toHaveBeenCalledTimes(1);
    session.answer({ kind: "done", mode: "quote", text: QUOTE });
    expect(session.fetchQuote).toHaveBeenLastCalledWith("all", expect.any(Function), "reply");
    session.answer({ kind: "done", mode: "all", text: "all of it\n" });
    expect(ctrl.snapshot().quote.all).toMatchObject({ status: "ready", text: "all of it\n" });
    // A mode fetched once is not fetched again.
    ctrl.fetchQuote("all");
    expect(session.fetchQuote).toHaveBeenCalledTimes(2);
  });

  test("a failed fetch says why and is fetched again on request", () => {
    const { ctrl, session } = writing({ quote: "fetching" });
    session.answer({ kind: "fail", source: "client", reason: QUOTE_FAIL.unreadable, message: "" });
    expect(ctrl.snapshot().quote.quote).toEqual({
      status: "failed",
      text: "",
      message: i18n("composePage_reason_quoteUnreadable"),
    });
    ctrl.fetchQuote("quote");
    expect(session.fetchQuote).toHaveBeenCalledTimes(2);
    expect(ctrl.snapshot().quote.quote.status).toBe("loading");
  });

  test("a fetch the wire is too busy for fails at once with the hint", () => {
    const { ctrl, session, core } = writing();
    core.articleHold = { held: true };
    ctrl.fetchQuote("all");
    expect(session.fetchQuote).toHaveBeenCalledTimes(1);
    expect(ctrl.snapshot().quote.all).toMatchObject({ status: "failed", message: i18n("articleHold_keys") });
  });

  test("cancelling the page during a fetch leaves PTT's editor first, then closes", () => {
    const { ctrl, session, core } = writing({ quote: "fetching" });
    ctrl.cancelPage();
    expect(session.cancel).toHaveBeenCalled();
    expect(ctrl.snapshot()).toMatchObject({ mode: "leaving", progress: { phase: "leaving" }, canCancel: false });
    expect(lastModal(core)).toEqual(["compose", true]);
    session.answer({ kind: "cancel", source: "client", reason: COMPOSE_FAIL.cancelled, message: "" });
    expect(ctrl.mode).toBe("idle");
    expect(lastModal(core)).toEqual(["compose", false]);
  });

  test("a send during a fetch stops the fetch, then sends", () => {
    const { ctrl, session } = writing({ quote: "fetching" });
    expect(ctrl.send(REPLY_PAYLOAD)).toBe(true);
    expect(session.cancel).toHaveBeenCalled();
    expect(session.start).not.toHaveBeenCalled();
    expect(ctrl.snapshot()).toMatchObject({ mode: "sending", progress: { phase: "sending" } });
    session.answer({ kind: "cancel", source: "client", reason: COMPOSE_FAIL.cancelled, message: "" });
    expect(session.start).toHaveBeenCalledWith(REPLY_PAYLOAD, ctrl.snapshot().request, expect.any(Function));
    expect(ctrl.snapshot().quote.quote.status).toBe("idle");
    session.answer({ kind: "done" });
    expect(ctrl.mode).toBe("idle");
  });

  test("a send waiting for the fetch can be stopped: back to the page, nothing sent", () => {
    const { ctrl, session } = writing({ quote: "fetching" });
    ctrl.send(REPLY_PAYLOAD);
    ctrl.cancelRun();
    expect(ctrl.mode).toBe("writing");
    session.answer({ kind: "cancel", source: "client", reason: COMPOSE_FAIL.cancelled, message: "" });
    expect(session.start).not.toHaveBeenCalled();
    expect(ctrl.mode).toBe("writing");
  });

  test("a disconnect during a fetch keeps the text in its draft and tells the reader", () => {
    const { ctrl } = writing({ quote: "fetching" });
    ctrl.reset();
    expect(ctrl.snapshot()).toMatchObject({
      mode: "notice",
      notice: { message: i18n("composePage_reason_disconnected"), editable: false },
    });
  });
});

describe("disconnect", () => {
  test("a probe goes quietly", () => {
    const { ctrl, core } = setup();
    ctrl.open("reply");
    ctrl.reset();
    expect(ctrl.mode).toBe("idle");
    expect(lastModal(core)).toEqual(["compose", false]);
  });

  test("a text being written or sent stays in its draft, and the reader is told", () => {
    const { ctrl } = writing();
    ctrl.send(REPLY_PAYLOAD);
    ctrl.reset();
    expect(ctrl.snapshot()).toMatchObject({
      mode: "notice",
      request: null,
      notice: { message: i18n("composePage_reason_disconnected"), editable: false },
    });
  });

  test("idle stays idle", () => {
    const { ctrl, core } = setup();
    ctrl.reset();
    expect(ctrl.mode).toBe("idle");
    expect(core.setModalOpen).not.toHaveBeenCalled();
  });
});

describe("leaving the page for a tap elsewhere (#325)", () => {
  test("the page is asked to leave; once it closes, the tap runs", () => {
    const { ctrl, snaps } = writing();
    const next = vi.fn();
    expect(ctrl.leaveThen(next)).toBe(true);
    expect(ctrl.mode).toBe("writing");
    expect(snaps.at(-1).leaveAsked).toBe(1);
    expect(next).not.toHaveBeenCalled();
    ctrl.cancelPage();
    expect(ctrl.mode).toBe("idle");
    expect(next).toHaveBeenCalledTimes(1);
  });

  test("a quote fetch in PTT's editor is left first: the tap waits for it", () => {
    const { ctrl, session } = writing({ quote: "fetching" });
    const next = vi.fn();
    ctrl.leaveThen(next);
    ctrl.cancelPage();
    expect(ctrl.mode).toBe("leaving");
    expect(next).not.toHaveBeenCalled();
    session.answer({ kind: "cancel", source: "client", reason: COMPOSE_FAIL.cancelled, message: "" });
    expect(ctrl.mode).toBe("idle");
    expect(next).toHaveBeenCalledTimes(1);
  });

  test("keeping on editing drops the tap; a later cancel runs nothing", () => {
    const { ctrl } = writing();
    const next = vi.fn();
    ctrl.leaveThen(next);
    ctrl.keepEditing();
    ctrl.cancelPage();
    expect(ctrl.mode).toBe("idle");
    expect(next).not.toHaveBeenCalled();
  });

  test("a send or a disconnect instead of the leave drops the tap", () => {
    const sent = writing();
    const next = vi.fn();
    sent.ctrl.leaveThen(next);
    sent.ctrl.send(REPLY_PAYLOAD);
    sent.session.answer({ kind: "done" });
    expect(sent.ctrl.mode).toBe("idle");
    const gone = writing({ quote: "fetching" });
    gone.ctrl.leaveThen(next);
    gone.ctrl.reset();
    expect(next).not.toHaveBeenCalled();
  });

  test("only the writing page can be asked", () => {
    const { ctrl } = setup();
    expect(ctrl.leaveThen(() => {})).toBe(false);
    ctrl.open("reply");
    expect(ctrl.mode).toBe("probe");
    expect(ctrl.leaveThen(() => {})).toBe(false);
    expect(ctrl.snapshot().leaveAsked || 0).toBe(0);
  });
});

describe("composeMessage", () => {
  test("PTT's words pass through as they are", () => {
    expect(composeMessage({ source: "ptt", reason: "refused", message: "  原文  " })).toBe("  原文  ");
  });

  test("PTT's refusal without words, and an unknown reason, are worded by the client", () => {
    expect(composeMessage({ source: "ptt", reason: "noReply", message: "" })).toBe(i18n("composePage_reason_noReply"));
    expect(composeMessage({ source: "client", reason: "somethingNew" })).toBe(i18n("composePage_reason_unknown"));
  });

  test("every reason the session reports has a sentence in both languages", () => {
    const reasons = [
      ...Object.values(COMPOSE_FAIL),
      ...Object.values(FLOW_FAIL),
      ...Object.values(QUOTE_FAIL),
      "noReply",
      "closedReply",
      "reservedCategory",
      "refused",
      DISCONNECTED,
      "unknown",
    ];
    for (const r of reasons) {
      expect(zh["composePage_reason_" + r], r).toBeTruthy();
      expect(en["composePage_reason_" + r], r).toBeTruthy();
    }
  });
});
