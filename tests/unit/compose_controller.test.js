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

// on: 'article' (an easy-reading article of board Test) or 'list' (Test's
// easy-reading article list).
function setup({ on = "article", layer = true } = {}) {
  const session = fakeSession();
  const listSession = {
    aidJumpBoard: vi.fn(() => (on === "list" ? "Test" : null)),
    isUserList: vi.fn(() => false),
    isDigestList: vi.fn(() => false),
    isMailList: vi.fn(() => false),
  };
  const core = {
    view: {
      useEasyReadingMode: true,
      _articleTitle: "[問題] Hello",
      _articleAuthor: "someone",
      flashListHint: vi.fn(),
    },
    buf: {
      startedEasyReading: true,
      pageState: on === "article" ? 3 : 2,
      easyReadingFunctionMode: false,
      rows: 24,
      cols: 80,
      pageLines: ARTICLE.map((t) => ({ t })),
      getRowText: (r, c0, c1, acc) => (acc ? acc[r].t : ""),
    },
    easyReading: { _readingMail: vi.fn(() => false) },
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

function writing(opts) {
  const t = setup(opts);
  t.ctrl.open(opts && opts.on === "list" ? "post" : "reply");
  t.session.answer(
    opts && opts.on === "list"
      ? { blocked: false, categories: ["問題", "建議"] }
      : { blocked: false, mail: true },
  );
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
      articleRows: ARTICLE,
      categories: [],
      mailAllowed: true,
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
      largeBoard: false,
    });
  });

  test.each([
    ["no compose layer mounted", { layer: false }, () => {}],
    ["a mail (#196)", {}, (core) => core.easyReading._readingMail.mockReturnValue(true)],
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
    ["the mailbox", (core) => core.listSession.isMailList.mockReturnValue(true)],
    ["the digest list", (core) => core.listSession.isDigestList.mockReturnValue(true)],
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

  test("a reply over a mail stays with the caller even while the wire is busy", () => {
    const { ctrl, core, session } = setup();
    core.easyReading._readingMail.mockReturnValue(true);
    core.compose.active = true;
    expect(ctrl.open("reply")).toBe(false);
    expect(core.view.flashListHint).not.toHaveBeenCalled();
    expect(session.probe).not.toHaveBeenCalled();
  });

  test.each([
    ["an article", "reply", { on: "article" }],
    ["a post list", "post", { on: "list" }],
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
