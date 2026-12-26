// The inbox's new-mail item (src/js/mail_jump.js, #325): which pages open the
// mailbox list and how, against a fake core. The keys' answer and the page
// stack are covered end to end by
// tests/e2e/offline/mobile_inbox_mail_jump.offline.spec.js.

// Only what mail_jump takes from them: their real graphs import each other.
vi.mock("../../src/js/article_search", () => ({
  submitSerializedSteps: vi.fn(),
  beginBoardSearchHold: vi.fn(),
  searchGateFacts: vi.fn(),
}));
vi.mock("../../src/js/article_hold", () => ({ articlePresented: vi.fn() }));
vi.mock("../../src/js/reading_record", () => ({ recordFor: vi.fn() }));

import { openMailbox, openFromScreen, mailJumpBusy, LEAVE_SETTLE_MS } from "../../src/js/mail_jump";
import { submitSerializedSteps, beginBoardSearchHold, searchGateFacts } from "../../src/js/article_search";
import { articlePresented } from "../../src/js/article_hold";
import { recordFor } from "../../src/js/reading_record";
import { HINT_ERROR } from "../../src/js/status_hint";
import { setupI18n, i18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

const BUSY = "指令處理中，請稍候再試";
const FAIL = "開不了信箱";
const PLAIN_LIST = { list: { mode: "plain", board: "Test" } };

// on: 'list' (Test's full article list), 'article' (an easy-reading article of
// Test), 'mail' (a mail read from the mailbox), 'mailbox', 'home' or 'prompt'.
function setup({ on = "list", compose = null, bookmark = PLAIN_LIST } = {}) {
  const hold = { land: vi.fn(), release: vi.fn(), opened: vi.fn(), holding: false };
  beginBoardSearchHold.mockReturnValue(hold);
  searchGateFacts.mockReturnValue({ inputField: false, rowTexts: [] });
  articlePresented.mockReturnValue(on === "article" || on === "mail");
  const record = { begin: vi.fn(() => bookmark), end: vi.fn() };
  recordFor.mockReturnValue(record);
  submitSerializedSteps.mockReset();
  submitSerializedSteps.mockReturnValue(true);
  // A list's caption proves it Test's full list (NavigationStack.captureMailbox).
  const left = on === "article" ? { kind: "article" } : { kind: "articleList", board: "Test", fullList: true };
  const core = {
    buf: {
      pageState: { list: 2, mailbox: 2, article: 3, mail: 3, home: 1, prompt: 5 }[on],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    view: { flashListHint: vi.fn() },
    listSession: { state: "active", _renderMode: "buffer", isMailList: () => on === "mailbox" },
    easyReading: { _readingMail: () => on === "mail" },
    aidNavigation: {
      readingBoard: () => "Test",
      currentPostAid: () => ({ board: "Test", aid: "1gIeu-3A" }),
      back: vi.fn(),
    },
    articleGestures: {
      holdsInput: () => false,
      captureMailboxLayer: vi.fn(() => left),
      mailboxEnded: vi.fn(),
      dropPendingLayer: vi.fn(),
    },
    navigationStack: { handingOff: false },
    homeDashboard: { state: { visible: on === "home", fetching: false }, openMail: vi.fn(() => true) },
    commandQueue: { idle: true, enqueue: vi.fn() },
    sendNavKeyAsUser: vi.fn(() => true),
    composeController: compose,
  };
  return { core, hold, record, left };
}

const hints = (core) => core.view.flashListHint.mock.calls.map((c) => [c[0], c[2]]);
const stepOf = () => submitSerializedSteps.mock.calls[0][1][0];

describe("from a page PTT's Ctrl+Z answers on", () => {
  // The wait for the mailbox list to be presented never runs out here.
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("a board's full list sends Ctrl+Z m and keeps the list under the mailbox", () => {
    const { core, hold, left } = setup();
    expect(openMailbox(core)).toBe(true);
    expect(submitSerializedSteps).toHaveBeenCalledWith(core, expect.any(Array), { kind: "mail-jump" });
    expect(stepOf().keys).toBe("\x1am");
    expect(core.articleGestures.captureMailboxLayer).toHaveBeenCalled();
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, expect.objectContaining({ kind: "board", board: "Test" }));
    expect(hold.land).toHaveBeenCalled();
    expect(hints(core)).toEqual([]);
  });

  test("an article is left for its list in the same send; its route back is its code", () => {
    const { core, left } = setup({ on: "article" });
    expect(openMailbox(core)).toBe(true);
    expect(stepOf().keys).toBe("\x1b[D\x1am");
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, expect.objectContaining({ kind: "aid", board: "Test", aid: "1gIeu-3A" }));
  });

  // A gem directory (#325) answers Ctrl+Z itself (gem.c#a_menu_rec takes
  // bbs_global_cmds): nothing is counted from what the stack believes.
  test("a gem directory sends Ctrl+Z m at once, however deep", () => {
    const { core, left } = setup();
    core.listSession.isGemList = () => true;
    left.listRoute = { kind: "gem", board: "Test", address: { kind: "digest", board: "Test", path: ["A", "B"], item: null } };
    expect(openMailbox(core)).toBe(true);
    expect(stepOf().keys).toBe("\x1am");
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, left.listRoute);
  });

  // gem.c's pager answers ← with the directory the item was read from: that
  // is checked before Ctrl+Z m goes out.
  test("a gem item is left for its directory by ← as a step of its own; its route back is its digest address", () => {
    const { core, left } = setup({ on: "article" });
    core.listSession.gemArticleShown = () => true;
    core.aidNavigation.currentPostAid = () => null;
    const origin = { kind: "gem", board: "Test", address: { kind: "digest", board: "Test", path: ["A"], item: "x" } };
    core.navigationStack.gemOrigin = () => origin;
    expect(openMailbox(core)).toBe(true);
    const [leave, mail] = submitSerializedSteps.mock.calls[0][1];
    expect(leave.keys).toBe("\x1b[D");
    expect(leave.expect(null, { kind: "clean-list", boardName: "【精華文章】Test ◆ A" })).toBeTruthy();
    expect(leave.expect(null, { kind: "article", boardName: null })).toBeFalsy();
    expect(leave.expect(null, { kind: "clean-list", boardName: "Test" })).toBeFalsy();
    expect(mail.keys).toBe("\x1am");
    leave.onDone?.(true);
    mail.onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, origin);
  });

  // pttbbs master's gem.c#a_menu_rec takes Ctrl+Z (bbs_global_cmds); the
  // production server is not proven to: a mailbox that does not appear from
  // a gem directory is logged.
  test("a gem directory whose Ctrl+Z m shows no mailbox logs a bug", () => {
    const { core } = setup();
    core.listSession.isGemList = () => true;
    core.debugRecorder = { log: vi.fn() };
    openMailbox(core);
    stepOf().onFail();
    expect(core.debugRecorder.log).toHaveBeenCalledWith("bug", expect.objectContaining({ source: "mailJump", reason: "gemDirectoryMailboxNotShown" }));
  });

  test("a gem item's Ctrl+Z m that shows no mailbox, once ← showed the directory, logs the same bug", () => {
    const { core } = setup({ on: "article" });
    core.listSession.gemArticleShown = () => true;
    core.aidNavigation.currentPostAid = () => null;
    core.navigationStack.gemOrigin = () => null;
    core.debugRecorder = { log: vi.fn() };
    openMailbox(core);
    const [leave, mail] = submitSerializedSteps.mock.calls[0][1];
    mail.onFail();
    expect(core.debugRecorder.log).toHaveBeenCalledWith("bug", expect.objectContaining({ source: "mailJump", reason: "gemDirectoryMailboxNotShown" }));
    core.debugRecorder.log.mockClear();
    leave.onFail();
    expect(core.debugRecorder.log).not.toHaveBeenCalledWith("bug", expect.objectContaining({ reason: "gemDirectoryMailboxNotShown" }));
  });

  // A disconnect flushes the step: no answer of PTT's to judge.
  test("a gem directory's Ctrl+Z m cut by a disconnect logs no bug", () => {
    const { core } = setup();
    core.listSession.isGemList = () => true;
    core.debugRecorder = { log: vi.fn() };
    openMailbox(core);
    stepOf().onFlushed();
    expect(core.debugRecorder.log).not.toHaveBeenCalled();
  });

  test("a list's mailbox that does not appear logs no gem bug", () => {
    const { core } = setup();
    core.debugRecorder = { log: vi.fn() };
    openMailbox(core);
    stepOf().onFail();
    expect(core.debugRecorder.log).not.toHaveBeenCalled();
  });

  // A list whose caption cannot prove it the full list (NavigationStack
  // .captureMailbox's noRoute) gets no route from the reading record.
  test("a list kept with no route back stays under the mailbox with none, whatever the reading record says", () => {
    const { core, left } = setup();
    left.noRoute = true;
    openMailbox(core);
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, null);
  });

  // The reading record may not know the list's mode (reading_record's list
  // mode null): the caption the page was kept with proves the full list.
  test("a list its caption proves the full list comes back by its board, whatever mode the reading record has", () => {
    const record = { list: { mode: null, board: "Test", topNum: 40 } };
    const { core, left } = setup({ bookmark: record });
    openMailbox(core);
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, expect.objectContaining({ kind: "board", board: "Test", list: record.list }));
  });

  test("results kept with a search to run again come back by their board", () => {
    const { core, left } = setup({ bookmark: { list: { mode: "select", board: "Test" } } });
    Object.assign(left, { board: "Test", fullList: false, layer: { listPage: { search: { board: "Test", filters: [{ kind: "title", value: "Beta" }] } } } });
    expect(openMailbox(core)).toBe(true);
    expect(core.articleGestures.captureMailboxLayer).toHaveBeenCalled();
    expect(core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, expect.objectContaining({ kind: "board", board: "Test", list: null }));
  });

  // A page with no address stays under the mailbox all the same (#325):
  // Back reveals it as a page PTT cannot follow (NavigationStack.mailboxEnded).
  test("a list with no route back (results whose search cannot run again) stays under the mailbox with no route", () => {
    const { core, left } = setup({ bookmark: { list: { mode: "select", board: "Test" } } });
    left.fullList = false;
    expect(openMailbox(core)).toBe(true);
    expect(core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, null);
  });

  test("an article whose code is not known stays under the mailbox with no route", () => {
    const { core, left } = setup({ on: "article" });
    core.aidNavigation.currentPostAid = () => null;
    expect(openMailbox(core)).toBe(true);
    expect(core.articleGestures.captureMailboxLayer).toHaveBeenCalled();
    stepOf().onDone(true);
    expect(core.articleGestures.mailboxEnded).toHaveBeenCalledWith(left, null);
  });

  // Rule 4: a failure stays on the reader's page. The article is held, as
  // after any failed run over an article, not released onto PTT's list.
  test("PTT not showing the mailbox from an article holds the article with a pull-to-retry message", () => {
    const { core, hold, record } = setup({ on: "article" });
    core.articleHold = { hold: vi.fn() };
    openMailbox(core);
    stepOf().onFail();
    expect(core.articleHold.hold).toHaveBeenCalledWith(expect.objectContaining({
      source: "mailJump", text: FAIL + "，下拉重新整理以重試。"
    }));
    expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
    expect(core.articleHold.hold.mock.invocationCallOrder[0]).toBeLessThan(hold.release.mock.invocationCallOrder[0]);
    expect(record.end).toHaveBeenCalledWith(expect.anything(), "fail");
    expect(hints(core)).toEqual([]);
  });

  test("PTT not showing the mailbox from a list fails with a hint and drops the page kept", () => {
    const { core, hold, record } = setup();
    openMailbox(core);
    stepOf().onFail();
    expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
    expect(hold.release).toHaveBeenCalled();
    expect(record.end).toHaveBeenCalledWith(expect.anything(), "fail");
    expect(hints(core)).toEqual([[FAIL, HINT_ERROR]]);
  });

  test("a send the wire refuses drops the page kept and gives the busy hint", () => {
    const { core, hold } = setup();
    submitSerializedSteps.mockReturnValue(false);
    expect(openMailbox(core)).toBe(false);
    expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
    expect(hold.release).toHaveBeenCalled();
    expect(hints(core)).toEqual([[BUSY, undefined]]);
  });

  test("an empty mailbox clears PTT's notice and goes back to the page by its route", () => {
    const { core, hold } = setup();
    openMailbox(core);
    stepOf().onDone({ empty: true });
    expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
    const clear = core.commandQueue.enqueue.mock.calls[0][0];
    expect(clear.keys).toBe(" ");
    clear.onDone();
    expect(hold.land).toHaveBeenCalled();
    expect(hints(core)).toEqual([["信箱裡沒有信", undefined]]);
    expect(core.aidNavigation.back).toHaveBeenCalledWith(null, { origin: expect.objectContaining({ kind: "board", board: "Test" }) });
  });

  // A page with no route back (#325) stays on screen over PTT's main menu as
  // the page PTT did not follow that a Back from the mailbox would reveal
  // (ArticleGestures.keepUnrouted): nothing is sent for it.
  const emptyOver = (opts, tweak) => {
    const set = setup(opts);
    tweak?.(set);
    openMailbox(set.core);
    stepOf().onDone({ empty: true });
    const clear = set.core.commandQueue.enqueue.mock.calls[0][0];
    expect(clear.keys).toBe(" ");
    expect(set.core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
    clear.onDone();
    return set;
  };

  test.each([
    ["a list that cannot prove it is the full list", {}, ({ left }) => { left.noRoute = true; }],
    ["results whose search cannot run again", { bookmark: { list: { mode: "select", board: "Test" } } }, ({ left }) => { left.fullList = false; }],
    ["a board list reached by PTT's own keys", { bookmark: null }, ({ left }) => { Object.assign(left, { kind: "boardList", board: null, fullList: false }); }],
    ["an article whose code is not known", { on: "article" }, ({ core }) => { core.aidNavigation.currentPostAid = () => null; }]
  ])("an empty mailbox over %s keeps that page where it is", (_, opts, tweak) => {
    const { core, hold, left } = emptyOver(opts, (set) => {
      set.core.articleGestures.keepUnrouted = vi.fn(() => true);
      set.core.articleHold = { hold: vi.fn() };
      tweak?.(set);
    });
    // The empty mailbox's message is the page's one not-followed message.
    expect(core.articleGestures.keepUnrouted).toHaveBeenCalledWith(left, "mailJump_emptyNoRoute");
    expect(core.articleGestures.dropPendingLayer).not.toHaveBeenCalled();
    expect(core.articleHold.hold).not.toHaveBeenCalled();
    expect(core.aidNavigation.back).not.toHaveBeenCalled();
    expect(hold.land).not.toHaveBeenCalled();
    expect(hold.release).toHaveBeenCalled();
    expect(hints(core)).toEqual([]);
  });

  // Without its layer the article stays held as when PTT does not show the
  // mailbox (rule 4), over PTT's main menu.
  test("an empty mailbox over an article with no route back and no layer keeps the article held", () => {
    const { core, hold } = emptyOver({ on: "article" }, ({ core }) => {
      core.aidNavigation.currentPostAid = () => null;
      core.articleGestures.keepUnrouted = vi.fn(() => false);
      core.articleHold = { hold: vi.fn() };
    });
    expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
    // By design, no bug; its message offers no retry.
    expect(core.articleHold.hold).toHaveBeenCalledWith(expect.objectContaining({
      source: "mailJump", message: "mailJump_emptyNotReturned", bug: false
    }));
    expect(i18n("mailJump_emptyNotReturned")).not.toMatch(/retry|重試/i);
    expect(hold.release).toHaveBeenCalled();
    expect(hold.land).not.toHaveBeenCalled();
    expect(core.aidNavigation.back).not.toHaveBeenCalled();
    expect(hints(core)).toEqual([]);
  });

  test("an empty mailbox over a list with no route back and no layer gives PTT's page", () => {
    const { core, hold } = emptyOver({}, ({ core, left }) => {
      left.noRoute = true;
      core.articleGestures.keepUnrouted = vi.fn(() => false);
    });
    expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
    expect(hold.land).toHaveBeenCalled();
    expect(core.aidNavigation.back).not.toHaveBeenCalled();
    expect(hints(core)).toEqual([["信箱裡沒有信", undefined]]);
  });

  test("an empty mailbox from a list reached by ZA takes that list's route, with the page held until it ends", () => {
    const { core, hold, left } = setup();
    const route = { kind: "userList", root: "\x1au", view: "friends", label: "" };
    left.listRoute = route;
    core.listRoute = { run: vi.fn(() => true) };
    openMailbox(core);
    stepOf().onDone({ empty: true });
    core.commandQueue.enqueue.mock.calls[0][0].onDone();
    expect(core.aidNavigation.back).not.toHaveBeenCalled();
    expect(core.listRoute.run).toHaveBeenCalledWith(route, expect.any(Function));
    expect(hold.land).not.toHaveBeenCalled();
    core.listRoute.run.mock.calls[0][1]({ ok: true });
    expect(hold.land).toHaveBeenCalled();
  });
});

describe("other pages", () => {
  test("the home dashboard opens it as its mailbox button does", () => {
    const { core } = setup({ on: "home" });
    expect(openMailbox(core)).toBe(true);
    expect(core.homeDashboard.openMail).toHaveBeenCalled();
    expect(submitSerializedSteps).not.toHaveBeenCalled();
  });

  // The dashboard brings PTT back to the main menu itself (home_dashboard.js).
  test("the home dashboard held after an open PTT lost opens it too; while PTT is on its way through the favorites the tap is refused", () => {
    const { core } = setup({ on: "home" });
    Object.assign(core.homeDashboard, { passesFavorites: () => true, restsHeld: () => false });
    expect(openMailbox(core)).toBe(false);
    expect(core.homeDashboard.openMail).not.toHaveBeenCalled();
    expect(hints(core).map(([text]) => text)).toEqual([BUSY]);
    core.homeDashboard.restsHeld = () => true;
    expect(openMailbox(core)).toBe(true);
    expect(core.homeDashboard.openMail).toHaveBeenCalledTimes(1);
    expect(hints(core)).toHaveLength(1);
  });

  test("the mailbox list shown already sends nothing; a mail read from it goes back to the list", () => {
    const shown = setup({ on: "mailbox" });
    expect(openMailbox(shown.core)).toBe(true);
    expect(submitSerializedSteps).not.toHaveBeenCalled();
    const mail = setup({ on: "mail" });
    expect(openMailbox(mail.core)).toBe(true);
    expect(mail.core.sendNavKeyAsUser).toHaveBeenCalledWith("ArrowLeft");
    expect(submitSerializedSteps).not.toHaveBeenCalled();
  });

  test("a prompt or a screen Ctrl+Z does not answer on sends nothing and says so", () => {
    const { core } = setup({ on: "prompt" });
    expect(openMailbox(core)).toBe(false);
    expect(submitSerializedSteps).not.toHaveBeenCalled();
    expect(hints(core)).toEqual([[FAIL, HINT_ERROR]]);
  });

  test("another PTT sequence running refuses the tap with its own hint", () => {
    const { core } = setup();
    core.articleHold = { held: true };
    expect(mailJumpBusy(core)).toBeTruthy();
    expect(openMailbox(core)).toBe(false);
    expect(submitSerializedSteps).not.toHaveBeenCalled();
    expect(hints(core)).toHaveLength(1);
    const handoff = setup();
    handoff.core.navigationStack.handingOff = true;
    expect(openFromScreen(handoff.core)).toBe(false);
    expect(hints(handoff.core)).toEqual([[BUSY, undefined]]);
  });
});

describe("from the writing page", () => {
  afterEach(() => vi.useRealTimers());

  const composeAt = (mode) => {
    const c = { mode, shown: true, leaveThen: vi.fn((next) => { c.next = next; return true; }) };
    return c;
  };

  test("the page is left first; the mailbox opens from the page it was opened from once that is back", () => {
    vi.useFakeTimers();
    const compose = composeAt("writing");
    const { core } = setup({ compose });
    expect(openMailbox(core)).toBe(true);
    expect(compose.leaveThen).toHaveBeenCalled();
    expect(submitSerializedSteps).not.toHaveBeenCalled();
    // The page closed, but PTT's list is not back yet.
    compose.shown = false;
    core.commandQueue.idle = false;
    compose.next();
    vi.advanceTimersByTime(200);
    expect(submitSerializedSteps).not.toHaveBeenCalled();
    core.commandQueue.idle = true;
    vi.advanceTimersByTime(100);
    expect(submitSerializedSteps).toHaveBeenCalledTimes(1);
    expect(stepOf().keys).toBe("\x1am");
  });

  test("a screen that never settles is tried as it is after LEAVE_SETTLE_MS", () => {
    vi.useFakeTimers();
    const compose = composeAt("writing");
    const { core } = setup({ compose });
    openMailbox(core);
    compose.shown = false;
    core.buf._settleTimer = 1;
    compose.next();
    vi.advanceTimersByTime(LEAVE_SETTLE_MS - 100);
    expect(submitSerializedSteps).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(submitSerializedSteps).toHaveBeenCalledTimes(1);
  });

  test("a compose screen other than the writing page refuses the tap", () => {
    const compose = composeAt("sending");
    const { core } = setup({ compose });
    expect(openMailbox(core)).toBe(false);
    expect(compose.leaveThen).not.toHaveBeenCalled();
    expect(hints(core)).toEqual([[BUSY, undefined]]);
  });
});
