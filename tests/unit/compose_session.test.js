// @unit-env browser
// The compose session (src/js/compose_session.js) against upstream pttbbs
// screens: a fake queue answers each key sequence with the scene's next frame
// when the keys are the ones the scene sent, so a session that sends anything
// else gets no answer.

import { loadBig5Tables } from "./helpers/load_big5_tables";
import { screenAt } from "./helpers/src_screens";
import { ComposeSession, COMPOSE_FAIL } from "../../src/js/compose_session";
import { classifyComposeScreen } from "../../src/js/compose_screen";
import { classifyListScreen } from "../../src/js/list_session";
import { listHeaderReversed } from "../../src/js/screen_titles";
import postFx from "./fixtures/ptt_src_screens/compose_flow_post.json";
import replyFx from "./fixtures/ptt_src_screens/compose_flow_reply.json";
import abortFx from "./fixtures/ptt_src_screens/compose_flow_abort.json";
import reservedFx from "./fixtures/ptt_src_screens/compose_post_reserved.json";
import replyCancelFx from "./fixtures/ptt_src_screens/compose_flow_reply_cancel.json";
import quoteFx from "./fixtures/ptt_src_screens/compose_quote_reply.json";
import quoteAllFx from "./fixtures/ptt_src_screens/compose_quote_all.json";
import quoteLongFx from "./fixtures/ptt_src_screens/compose_quote_long.json";
import quoteWideFx from "./fixtures/ptt_src_screens/compose_quote_wide.json";
import mailNewFx from "./fixtures/ptt_src_screens/compose_mail_new.json";
import mailNewAbortFx from "./fixtures/ptt_src_screens/compose_mail_new_abort.json";
import mailReplyFx from "./fixtures/ptt_src_screens/compose_mail_reply.json";
import mailReplyAbortFx from "./fixtures/ptt_src_screens/compose_mail_reply_abort.json";
import mailQuoteFx from "./fixtures/ptt_src_screens/compose_mail_quote.json";
import replyAuthorFx from "./fixtures/ptt_src_screens/compose_reply_author.json";
import noReplyFx from "./fixtures/ptt_src_screens/compose_noreply.json";
import { u2b } from "../../src/js/string_util";
import { marksToEsc, toEditorKeys } from "../../src/js/compose_text";

beforeAll(() => loadBig5Tables());

// PTT replaying a scene from the frame named `from`. holdBefore: the frame
// whose answer waits until release() (keys on the wire, no answer yet).
function replay(fx, from, { holdBefore } = {}) {
  let at = fx.frames.findIndex((f) => f.name === from);
  let shown = screenAt(fx, at);
  const sent = [];
  let pending = null;
  let held = null;
  // The list header check the app makes (the mailbox's capacity tag is drawn
  // on another colour at the bar's right end).
  const facts = () => {
    const f = { ...shown.facts, row2Reversed: listHeaderReversed(shown.buf) };
    return { ...f, kind: classifyListScreen(f).kind };
  };
  // The scene's real TermBuf for what the session reads cell by cell (the
  // quote in PTT's editor).
  const buf = {
    rows: fx.rows,
    cols: fx.cols,
    getRowText: (i, a = 0, b = fx.cols) => shown.buf.getRowText(i, a, b),
    get lines() {
      return shown.buf.lines;
    },
    get pageState() {
      return facts().kind === "article" ? 3 : 2;
    },
  };
  const answer = (cmd) => {
    at += 1;
    shown = screenAt(fx, at);
    const result = cmd.expect(null, facts());
    if (result) cmd.onDone(result);
    else cmd.onFail("timeout");
  };
  const queue = {
    enqueue(cmd) {
      sent.push(cmd.keys);
      const next = fx.frames[at + 1];
      if (!next) return cmd.onFail("timeout");
      if (next.keys !== cmd.keys) {
        pending = cmd;
        return;
      }
      if (next.name === holdBefore && !held) {
        held = cmd;
        return;
      }
      answer(cmd);
    },
    flush() {
      const cmd = pending;
      pending = null;
      if (cmd && cmd.onFlushed) cmd.onFlushed();
    },
  };
  const release = () => answer(held);
  const core = { buf };
  return { core, buf, queue, sent, release, frame: () => fx.frames[at].name };
}

const sessionOn = (ptt) => new ComposeSession(ptt.core, null, ptt.buf, ptt.queue);

test("a post goes through every screen to the list", () => {
  const ptt = replay(postFx, "list");
  const onResult = vi.fn();
  const labels = classifyComposeScreen(screenAt(postFx, "category").rowTexts).labels;
  const session = sessionOn(ptt);
  session.start(
    { kind: "post", title: "Hello", text: "line one\nline two", category: "1" },
    { categories: labels },
    onResult,
  );
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  expect(ptt.frame()).toBe("list-after");
  expect(session.active).toBe(false);
});

test("a post holds PTT's frames under the list until it is back", () => {
  const ptt = replay(postFx, "list", { holdBefore: "category" });
  ptt.core.view = { navigationEnded: vi.fn() };
  const labels = classifyComposeScreen(screenAt(postFx, "category").rowTexts).labels;
  const session = sessionOn(ptt);
  session.start(
    { kind: "post", title: "Hello", text: "line one\nline two", category: "1" },
    { categories: labels },
    () => {},
  );
  expect(session.holding).toBe(true);
  expect(ptt.core.view.navigationEnded).not.toHaveBeenCalled();
  ptt.release();
  expect(ptt.frame()).toBe("list-after");
  expect(session.holding).toBe(false);
  expect(ptt.core.view.navigationEnded).toHaveBeenCalledTimes(1);
});

test("a reply holds nothing itself: the article hold keeps the article", () => {
  const ptt = replay(replyFx, "article", { holdBefore: replyFx.frames[1].name });
  const session = sessionOn(ptt);
  session.start({ kind: "reply", title: "Re: x", text: "answer", destination: "board" }, {}, () => {});
  expect(session.active).toBe(true);
  expect(session.holding).toBe(false);
});

test("a reply from the article goes to the board", () => {
  const ptt = replay(replyFx, "article");
  const onResult = vi.fn();
  sessionOn(ptt).start(
    { kind: "reply", title: "Re: [問題] 第一篇測試文章", text: "answer", destination: "board" },
    {},
    onResult,
  );
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  expect(ptt.frame()).toBe("list-after");
});

test("the probe reads the board's categories and leaves PTT's flow", () => {
  const ptt = replay(abortFx, "list");
  const onAnswer = vi.fn();
  sessionOn(ptt).probe("post", onAnswer);
  expect(ptt.sent).toEqual(["\x10", "\x03", "\x03"]);
  expect(onAnswer).toHaveBeenCalledWith({
    blocked: false,
    categories: ["問題", "建議", "討論", "心得", "閒聊", "請益", "情報", "公告"],
  });
  expect(ptt.frame()).toBe("post-left");
});

test("PTT's refusal is passed on in its own words, after leaving", () => {
  const ptt = replay(reservedFx, "list");
  const onResult = vi.fn();
  sessionOn(ptt).start(
    { kind: "post", title: "x", text: "x", category: "8" },
    { categories: ["問題", "建議", "討論", "心得", "閒聊", "請益", "情報", "公告"] },
    onResult,
  );
  expect(ptt.sent).toEqual(["\x10", "8\r", "\x03"]);
  expect(onResult).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "fail", source: "ptt", reason: "reservedCategory" }),
  );
});

test("cancel before PTT answers leaves from the screen shown", () => {
  const ptt = replay(abortFx, "list");
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.start({ kind: "post", title: "x", text: "x", category: "1" }, { categories: ["問題"] }, onResult);
  // PTT shows the category; the answer to "1⏎" has not come.
  expect(ptt.sent).toEqual(["\x10", "1\r"]);
  expect(session.active).toBe(true);
  session.cancel();
  expect(ptt.sent).toEqual(["\x10", "1\r", "\x03", "\x03"]);
  expect(onResult).toHaveBeenCalledWith({
    kind: "cancel",
    source: "client",
    reason: COMPOSE_FAIL.cancelled,
    message: "",
  });
  expect(session.active).toBe(false);
});

test("a second start while one runs is refused", () => {
  const ptt = replay(abortFx, "list");
  const session = sessionOn(ptt);
  session.start({ kind: "post", title: "x", text: "x" }, {}, () => {});
  expect(session.start({ kind: "post", title: "y", text: "y" }, {}, () => {})).toBe(false);
  expect(session.probe("post", () => {})).toBe(false);
});

test("the reply probe reads the destinations and opens the article again", () => {
  const ptt = replay(abortFx, "article");
  const onAnswer = vi.fn();
  const session = sessionOn(ptt);
  session.probe("reply", onAnswer);
  expect(ptt.sent).toEqual(["y", "q\r", "\r"]);
  expect(onAnswer).toHaveBeenCalledWith({ blocked: false, mail: true });
  expect(ptt.frame()).toBe("reopened");
  expect(session.active).toBe(false);
});

test("a reply cancelled in the editor leaves PTT's flow and opens the article again", () => {
  const ptt = replay(replyCancelFx, "article");
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.start(
    { kind: "reply", title: "Re: [問題] 第一篇測試文章", text: "answer", destination: "board" },
    {},
    onResult,
  );
  // The text is in; the save (^X) has no answer yet.
  expect(ptt.sent.slice(-2)).toEqual(["answer", "\x18"]);
  session.cancel();
  expect(ptt.sent.slice(-4)).toEqual(["\x11", "y", " ", "\r"]);
  expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ kind: "cancel" }));
  expect(ptt.frame()).toBe("reopened");
});

test("a reply is only started in an article", () => {
  const ptt = replay(abortFx, "list");
  expect(sessionOn(ptt).probe("reply", () => {})).toBe(false);
  expect(ptt.sent).toEqual([]);
});

test("a reset on disconnect drops the run without a key, a hold or a report", () => {
  const ptt = replay(abortFx, "list");
  ptt.core.articleHold = { run: vi.fn(), done: vi.fn(), fail: vi.fn() };
  const onResult = vi.fn();
  const onChange = vi.fn();
  const session = sessionOn(ptt);
  session.onChange = onChange;
  session.start({ kind: "post", title: "x", text: "x", category: "1" }, { categories: ["問題"] }, onResult);
  expect(ptt.sent).toEqual(["\x10", "1\r"]);
  session.reset();
  expect(session.active).toBe(false);
  expect(onChange).toHaveBeenLastCalledWith(null);
  // The App flushes the queue after the reset: the step in flight gives way.
  ptt.queue.flush();
  expect(ptt.sent).toEqual(["\x10", "1\r"]);
  expect(onResult).not.toHaveBeenCalled();
  expect(ptt.core.articleHold.fail).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------------------
// The quote fetch (stage 2): PTT's own quote, read from PTT's editor
// ---------------------------------------------------------------------------

const RIGHT = "\x1b[C";
const DOWN = "\x1b[B";
// Up to the editor, then out without saving and into the article again.
const TO_EDITOR = (answer) => ["y", "f\r", "y\r", answer];
const LEAVE = ["\x11", "y", " ", "\r"];

test("a quote fetch reads PTT's Y quote and opens the article again", () => {
  const ptt = replay(quoteFx, "article");
  ptt.core.articleHold = { run: vi.fn(), done: vi.fn(), fail: vi.fn() };
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  expect(session.fetchQuote("quote", onResult)).toBe(true);
  expect(ptt.sent).toEqual([...TO_EDITOR("y\r"), ...LEAVE]);
  expect(onResult).toHaveBeenCalledWith({
    kind: "done",
    mode: "quote",
    text: "※ 引述《alice (alice)》之銘言：\n: body\n",
  });
  expect(ptt.frame()).toBe("reopened");
  expect(session.active).toBe(false);
  // The article is held while PTT's flow is on screen, as for the probe.
  expect(ptt.core.articleHold.run).toHaveBeenCalledWith("compose");
  expect(ptt.core.articleHold.done).toHaveBeenCalledWith("compose");
});

test("a quote fetch answers PTT's All for the whole article", () => {
  const ptt = replay(quoteAllFx, "article");
  const onResult = vi.fn();
  sessionOn(ptt).fetchQuote("all", onResult);
  expect(ptt.sent).toEqual([...TO_EDITOR("a\r"), ...LEAVE]);
  expect(onResult).toHaveBeenCalledWith({
    kind: "done",
    mode: "all",
    text:
      "※ 引述《alice (alice)》之銘言：\n" +
      ": 標題: [問題] 第一篇測試文章\n" +
      ": 時間: Sun Sep 27 12:00:00 2026\n" +
      ":\n" +
      ": body\n",
  });
});

test("a quote longer than the editor window is read page by page", () => {
  const ptt = replay(quoteLongFx, "article");
  const onResult = vi.fn();
  sessionOn(ptt).fetchQuote("quote", onResult);
  expect(ptt.sent).toEqual([...TO_EDITOR("y\r"), "\x01\x06", "\x01\x06", ...LEAVE]);
  // PTT's own rules: the blank line and the quote two levels up are dropped,
  // the signature is cut at "--".
  const lines = ["※ 引述《quinn (quinn)》之銘言："];
  for (let n = 1; n <= 50; ++n) {
    if (n === 10 || n === 21) continue;
    lines.push(n === 20 ? ": : an earlier quote" : `: 第 ${n} 行：引文要一字不差。`);
  }
  expect(onResult).toHaveBeenCalledWith({ kind: "done", mode: "quote", text: lines.join("\n") + "\n" });
  expect(ptt.frame()).toBe("reopened");
});

test("quote lines wider than the screen are read margin by margin", () => {
  const ptt = replay(quoteWideFx, "article");
  const onResult = vi.fn();
  sessionOn(ptt).fetchQuote("quote", onResult);
  expect(ptt.sent).toEqual([
    ...TO_EDITOR("y\r"),
    "\x01" + DOWN.repeat(2) + RIGHT.repeat(79),
    "\x01" + DOWN.repeat(4) + RIGHT.repeat(144),
    ...LEAVE,
  ]);
  expect(onResult).toHaveBeenCalledWith({
    kind: "done",
    mode: "quote",
    text: [
      "※ 引述《quinn (quinn)》之銘言：",
      ": wide lines",
      ": " + "0123456789".repeat(10),
      ": " + "b".repeat(76) + "中文寬字跨過畫面右緣的一行",
      ": " + "c".repeat(69) + "中文跨過第七十二欄的邊界還要再長一點才會超過八十欄",
      ": " + "d".repeat(76) + " a space at the edge and more words after it",
      ": " + "f".repeat(141) + "長".repeat(28),
      ": the end",
      "",
    ].join("\n"),
  });
});

test("a cancel during a quote fetch is taken at PTT's next frame, then PTT's flow is left", () => {
  const ptt = replay(quoteFx, "article", { holdBefore: "editor" });
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.fetchQuote("quote", onResult);
  // The quote prompt's answer is on the wire; PTT has not drawn the editor.
  expect(ptt.sent).toEqual(TO_EDITOR("y\r"));
  session.cancel();
  expect(ptt.sent).toEqual(TO_EDITOR("y\r"));
  expect(onResult).not.toHaveBeenCalled();
  ptt.release();
  // Left from the editor PTT then showed, not from the quote prompt.
  expect(ptt.sent).toEqual([...TO_EDITOR("y\r"), ...LEAVE]);
  expect(onResult).toHaveBeenCalledWith({
    kind: "cancel",
    source: "client",
    reason: COMPOSE_FAIL.cancelled,
    message: "",
  });
  expect(ptt.frame()).toBe("reopened");
  expect(session.active).toBe(false);
});

test("a quote fetch reports before easy reading's idle pass", () => {
  const ptt = replay(quoteFx, "article");
  const onWireIdle = vi.fn();
  ptt.core.easyReading = { onWireIdle, _enterFunctionMode: vi.fn() };
  const idleAtReport = [];
  sessionOn(ptt).fetchQuote("quote", () => idleAtReport.push(onWireIdle.mock.calls.length));
  expect(idleAtReport).toEqual([0]);
  expect(onWireIdle).toHaveBeenCalledWith({ force: true });
});

test("a quote fetch needs a mode PTT's quote prompt offers", () => {
  const ptt = replay(quoteFx, "article");
  expect(sessionOn(ptt).fetchQuote("none", () => {})).toBe(false);
  expect(ptt.sent).toEqual([]);
});

// ---------------------------------------------------------------------------
// Mail (#230): a new mail from the mailbox list, a reply from an open mail
// ---------------------------------------------------------------------------

test("a new mail goes from the mailbox through every screen to the mailbox", () => {
  const ptt = replay(mailNewFx, "list");
  ptt.core.view = { navigationEnded: vi.fn() };
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.start(
    { kind: "mail", recipient: "alice", title: "Hello mail", text: "answer", keepCopy: false },
    {},
    onResult,
  );
  expect(ptt.sent).toEqual(["\x10", "alice", "\r", "\x19Hello mail", "\r", "answer", "\x18", "s\r", "n\r", " "]);
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  expect(ptt.frame()).toBe("list-after");
  // Held under the mailbox list like a post, and handed back to it.
  expect(ptt.core.view.navigationEnded).toHaveBeenCalledTimes(1);
  expect(session.active).toBe(false);
});

test("a new mail holds PTT's frames under the mailbox list", () => {
  const ptt = replay(mailNewFx, "list", { holdBefore: "recipient" });
  const session = sessionOn(ptt);
  session.start({ kind: "mail", recipient: "alice", title: "x", text: "x" }, {}, () => {});
  expect(session.holding).toBe(true);
});

test("the new-mail probe finds the recipient field and leaves it empty", () => {
  const ptt = replay(mailNewAbortFx, "list");
  const onAnswer = vi.fn();
  sessionOn(ptt).probe("mail", onAnswer);
  expect(ptt.sent).toEqual(["\x10", "\x03"]);
  expect(onAnswer).toHaveBeenCalledWith({ blocked: false });
  expect(ptt.frame()).toBe("cancelled");
});

test("a recipient PTT does not know ends with PTT's words, back on the mailbox", () => {
  const ptt = replay(mailNewAbortFx, "cancelled");
  const onResult = vi.fn();
  sessionOn(ptt).start({ kind: "mail", recipient: "nobody", title: "x", text: "x" }, {}, onResult);
  expect(ptt.sent).toEqual(["\x10", "nobody", "\r", " "]);
  expect(onResult).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "fail", source: "ptt", reason: "refused" }),
  );
  expect(onResult.mock.calls[0][0].message).toContain("這裡沒有這個人");
  expect(ptt.frame()).toBe("list-after");
});

test("a mail reply goes from the open mail to the mailbox, a copy kept", () => {
  const ptt = replay(mailReplyFx, "mail");
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.start(
    { kind: "mailReply", title: "Re: [問題] 想請教一件事", text: "answer", keepCopy: true },
    {},
    onResult,
  );
  expect(ptt.sent).toEqual(["y", "y\r", "n\r", "answer", "\x18", "s\r", "y\r", " "]);
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  // Out: no reopen, the reader stays on the mailbox list.
  expect(ptt.frame()).toBe("list-after");
  expect(session.holding).toBe(false);
});

test("a mail reply is only started in a mail", () => {
  const ptt = replay(mailReplyFx, "list");
  expect(sessionOn(ptt).probe("mailReply", () => {})).toBe(false);
  expect(ptt.sent).toEqual([]);
});

test("the mail reply probe reaches the title question, leaves screen by screen and opens the mail again", () => {
  const ptt = replay(mailReplyAbortFx, "mail");
  const onAnswer = vi.fn();
  const session = sessionOn(ptt);
  session.probe("mailReply", onAnswer);
  // Ctrl-C at the title question, Ctrl-C at the quote question, then the
  // editor left without saving, PTT's banner, Enter on the mailbox.
  expect(ptt.sent).toEqual(["y", "\x03", "\x03", "\x11", "y", " ", "\r"]);
  expect(onAnswer).toHaveBeenCalledWith({ blocked: false });
  expect(ptt.frame()).toBe("reopened");
  expect(session.active).toBe(false);
});

test("a mail reply cancelled before PTT answers is left the same way, the mail opened again", () => {
  const ptt = replay(mailReplyAbortFx, "mail", { holdBefore: "keep-title" });
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.start({ kind: "mailReply", title: "Re: [問題] 想請教一件事", text: "answer" }, {}, onResult);
  expect(ptt.sent).toEqual(["y"]);
  ptt.release();
  // keepTitle answered y⏎: the scene left with Ctrl-C there, so no answer.
  expect(ptt.sent).toEqual(["y", "y\r"]);
  session.cancel();
  expect(ptt.sent).toEqual(["y", "y\r", "\x03", "\x03", "\x11", "y", " ", "\r"]);
  expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ kind: "cancel" }));
  expect(ptt.frame()).toBe("reopened");
});

test("the reopened mail must be the one answered", () => {
  const ptt = replay(mailReplyAbortFx, "mail");
  const session = sessionOn(ptt);
  const onAnswer = vi.fn();
  // Another mail's header in the rows the session read its identity from.
  const rows = ptt.buf.getRowText;
  ptt.buf.getRowText = (i, a, b) => (i === 0 && ptt.frame() === "mail" ? " 作者  bob (Bob)" : rows(i, a, b));
  session.probe("mailReply", onAnswer);
  expect(ptt.frame()).toBe("reopened");
  expect(onAnswer).toHaveBeenCalledWith(
    expect.objectContaining({ blocked: true, reason: COMPOSE_FAIL.articleMoved }),
  );
});

test("a quote fetch over a mail reads PTT's quote and opens the mail again", () => {
  const ptt = replay(mailQuoteFx, "mail");
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  expect(session.fetchQuote("quote", onResult, "mailReply")).toBe(true);
  expect(ptt.sent).toEqual(["y", "y\r", "y\r", "\x11", "y", " ", "\r"]);
  expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ kind: "done", mode: "quote" }));
  expect(onResult.mock.calls[0][0].text).toContain("想請教一件事，謝謝。");
  expect(ptt.frame()).toBe("reopened");
});

test("a quote fetch needs a reply kind", () => {
  const ptt = replay(mailQuoteFx, "mail");
  expect(sessionOn(ptt).fetchQuote("quote", () => {}, "mail")).toBe(false);
  expect(ptt.sent).toEqual([]);
});

// ---------------------------------------------------------------------------
// A board reply to the author's mailbox only (#324): PTT's (M) answer, and a
// board that takes no reply, where mailing the author is all PTT offers
// ---------------------------------------------------------------------------

const MAIL_TO_AUTHOR = ["y\r", "n\r", "answer", "\x18", "s\r", "n\r", " "];

test("a reply to the author's mailbox answers m, then mail_reply's own screens, to the article list", () => {
  const ptt = replay(replyAuthorFx, "article");
  const onResult = vi.fn();
  sessionOn(ptt).start(
    { kind: "reply", title: "Re: [問題] 第一篇測試文章", text: "answer", destination: "mail", keepCopy: false },
    {},
    onResult,
  );
  expect(ptt.sent).toEqual(["y", "m\r", ...MAIL_TO_AUTHOR]);
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  // Out: PTT's article list, as for a reply to the board.
  expect(ptt.frame()).toBe("list-after");
});

test("on a board with replies closed the probe opens the page for the author's mailbox", () => {
  const ptt = replay(noReplyFx, "article");
  const onAnswer = vi.fn();
  const session = sessionOn(ptt);
  session.probe("reply", onAnswer);
  // PTT's offer to mail the author is declined for now (n), then the article again.
  expect(ptt.sent).toEqual(["y", "n\r", "\r"]);
  expect(onAnswer).toHaveBeenCalledWith({ blocked: false, mail: true, mailOnly: "noReply" });
  expect(ptt.frame()).toBe("reopened");
  expect(session.active).toBe(false);
});

test("on a board with replies closed the quote is fetched through the mail to the author", () => {
  const ptt = replay(noReplyFx, "reopened");
  const onResult = vi.fn();
  sessionOn(ptt).fetchQuote("quote", onResult);
  // y takes PTT's offer, the title kept, quote y, then ^Q y, 取消。, the article again.
  expect(ptt.sent).toEqual(["y", "y\r", "y\r", "y\r", "\x11", "y", " ", "\r"]);
  expect(onResult).toHaveBeenCalledWith({
    kind: "done",
    mode: "quote",
    text: "※ 引述《alice (alice)》之銘言：\n: body\n",
  });
  expect(ptt.frame()).toBe("quote-reopened");
});

test("on a board with replies closed the text is mailed to the author", () => {
  const ptt = replay(noReplyFx, "quote-reopened");
  const onResult = vi.fn();
  sessionOn(ptt).start(
    { kind: "reply", title: "Re: [問題] 不開放回覆的文章", text: "answer", destination: "mail" },
    {},
    onResult,
  );
  // y⏎ takes PTT's offer to mail the author, then mail_reply's screens.
  expect(ptt.sent).toEqual(["y", "y\r", ...MAIL_TO_AUTHOR]);
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  expect(ptt.frame()).toBe("list-after");
});

test("a board the reader may not post on, where PTT offers only the mailbox, opens the page too", () => {
  // do_generalboardreply without the post permission: the same scene with
  // its mail-or-quit prompt, left with q.
  const blocked = u2b("▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q] ");
  const fx = {
    ...noReplyFx,
    frames: noReplyFx.frames.map((f) =>
      f.name === "no-reply"
        ? { ...f, bytes: "\x1b[23;1H\x1b[K" + blocked }
        : f.name === "list-left"
          ? // PTT's list redraw clears the prompt's row (b_lines - 1).
            { ...f, keys: "q\r", bytes: "\x1b[23;1H\x1b[K" + f.bytes }
          : f,
    ),
  };
  const ptt = replay(fx, "article");
  const onAnswer = vi.fn();
  sessionOn(ptt).probe("reply", onAnswer);
  expect(ptt.sent).toEqual(["y", "q\r", "\r"]);
  expect(onAnswer).toHaveBeenCalledWith({ blocked: false, mail: true, mailOnly: "boardBlocked" });
});

// #366: a post or a new mail starts with PTT's cursor parked on the row the
// reader had selected, and the list returns to that row and viewport when PTT
// hands it back, whether the post went out or not.
describe("the list a post or a new mail returns to", () => {
  const listAt = { kind: "list", board: "Test", mode: "plain", topNum: 110, topPinnedKey: null, scrollFrac: 0, cursorNum: 115 };
  const withList = (ptt) => {
    const ls = {
      state: "active",
      parkPosition: vi.fn(() => ({ ...listAt })),
      beginExternalNavigation: vi.fn(function () {
        this.state = "functionMode";
      }),
      endExternalNavigation: vi.fn(),
      requestViewportRestore: vi.fn(),
    };
    ptt.core.listSession = ls;
    return ls;
  };
  const post = { kind: "post", title: "Hello", text: "line one\nline two", category: "1" };

  test("a post that is out returns to the selection and viewport the reader left", () => {
    const ptt = replay(postFx, "list");
    const ls = withList(ptt);
    const labels = classifyComposeScreen(screenAt(postFx, "category").rowTexts).labels;
    const onResult = vi.fn();
    sessionOn(ptt).start(post, { categories: labels }, onResult);
    expect(onResult).toHaveBeenCalledWith({ kind: "done" });
    expect(ls.beginExternalNavigation).toHaveBeenCalledWith({ park: true });
    expect(ls.requestViewportRestore).toHaveBeenCalledTimes(1);
    expect(ls.requestViewportRestore.mock.calls[0][0]).toMatchObject({ topNum: 110, cursorNum: 115 });
  });

  test("a probe left again returns to the same place", () => {
    const ptt = replay(abortFx, "list");
    const ls = withList(ptt);
    sessionOn(ptt).probe("post", () => {});
    expect(ls.beginExternalNavigation).toHaveBeenCalledWith({ park: true });
    expect(ls.requestViewportRestore.mock.calls[0][0]).toMatchObject({ topNum: 110, cursorNum: 115 });
  });

  test("a new mail that is out returns to the mailbox row the reader left", () => {
    const ptt = replay(mailNewFx, "list");
    const ls = withList(ptt);
    const onResult = vi.fn();
    sessionOn(ptt).start({ kind: "mail", recipient: "alice", title: "Hello mail", text: "answer", keepCopy: false }, {}, onResult);
    expect(onResult).toHaveBeenCalledWith({ kind: "done" });
    expect(ls.beginExternalNavigation).toHaveBeenCalledWith({ park: true });
    expect(ls.requestViewportRestore.mock.calls[0][0]).toMatchObject({ topNum: 110, cursorNum: 115 });
  });

  test("a reply parks nothing: PTT's cursor is already on the article replied to", () => {
    const ptt = replay(replyFx, "article");
    const ls = withList(ptt);
    sessionOn(ptt).start({ kind: "reply", title: "Re: [問題] 第一篇測試文章", text: "answer", destination: "board" }, {}, () => {});
    expect(ls.parkPosition).not.toHaveBeenCalled();
    expect(ls.beginExternalNavigation.mock.calls[0][0]).toBeUndefined();
  });
});

// What is typed into PTT's editor for a post with this text: the scene stops
// answering there, as the keys are not the ones it recorded.
function typedBody(text) {
  const ptt = replay(postFx, "list");
  const labels = classifyComposeScreen(screenAt(postFx, "category").rowTexts).labels;
  sessionOn(ptt).start(
    { kind: "post", title: "Hello", text, category: "1" },
    { categories: labels },
    () => {},
  );
  expect(ptt.frame()).toBe("editor");
  return ptt.sent.at(-1);
}

// Two-colour characters pasted into the writing page (#628), held there with
// ESC marks. × is wide on PTT but below 0x100 in Unicode.
test("a two-colour character is typed as SGR 66 before the whole character", () => {
  const page = "␛[31m␛[32;50m中␛[;1;44;50m×␛[m\nplain";
  const sent = typedBody(marksToEsc(page));
  expect(sent).toBe(
    "\x15[31m\x15[66;32m" + u2b("中") + "\x15[66;;1;44m" + u2b("×") + "\x15[m\rplain",
  );
  // As long as the clipboard form: PTT's wrap and the line count still hold.
  expect(sent.length).toBe(u2b(toEditorKeys(marksToEsc(page)).keys).length);
});

test("text without a two-colour character is typed unchanged", () => {
  const text = marksToEsc("␛[1;31m紅×␛[m 50m;50m\nplain");
  expect(typedBody(text)).toBe(u2b(toEditorKeys(text).keys));
});
