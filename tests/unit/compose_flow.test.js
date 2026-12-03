// @unit-env browser
// The keys for each reply and post screen (src/js/compose_flow.js), on screens
// upstream does not draw in tests/unit/ptt_src_screens.test.js: signatures,
// mail, refusals. Names are invented.

import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  composePlan,
  initialProgress,
  nextComposeKeys,
  abortKeys,
  FLOW_FAIL,
} from "../../src/js/compose_flow";

beforeAll(() => loadBig5Tables());

const reply = (over) =>
  composePlan({ kind: "reply", title: "Re: x", text: "a\nb", destination: "board", ...over });
const saved = { ...initialProgress(), typed: true, saved: true };

describe("composePlan", () => {
  test("a post without a category has no prefix and answers the category with Enter", () => {
    const plan = composePlan({ kind: "post", title: " Hello ", text: "x", category: "0" }, ["a"]);
    expect(plan).toMatchObject({ kind: "post", category: "", title: "Hello" });
  });

  test("a category outside the board's list is none", () => {
    expect(composePlan({ kind: "post", title: "t", category: "5" }, ["a"]).category).toBe("");
  });
});

describe("nextComposeKeys", () => {
  test("reply to board and mailbox", () => {
    const both = { kind: "replyDestination", board: true, mail: true, both: true };
    expect(nextComposeKeys(reply({ destination: "both" }), both).keys).toBe("b\r");
    const noMail = { kind: "replyDestination", board: true, mail: false, both: false };
    expect(nextComposeKeys(reply({ destination: "both" }), noMail).fail.reason).toBe(
      FLOW_FAIL.mailNotOffered,
    );
    const blocked = { kind: "replyDestination", board: false, mail: true, both: false };
    expect(nextComposeKeys(reply(), blocked).fail.reason).toBe(FLOW_FAIL.boardBlocked);
  });

  test("a changed reply title: n at keep-title, then the new one typed", () => {
    expect(nextComposeKeys(reply(), { kind: "keepTitle", original: "Re: y" }).keys).toBe("n\r");
    const typed = nextComposeKeys(reply(), { kind: "newTitle", value: "Re: y" });
    expect(typed.keys).toBe("\x19Re: x");
    expect(nextComposeKeys(reply(), { kind: "newTitle", value: "Re: x" }, typed.progress).keys).toBe(
      "\r",
    );
  });

  test("the text is saved only once every line is in", () => {
    const typed = { ...initialProgress(), typed: true };
    const editor = (line) => ({ kind: "editor", insert: true, line, col: 2 });
    expect(nextComposeKeys(reply(), editor(1), typed).fail.reason).toBe(FLOW_FAIL.textIncomplete);
    expect(nextComposeKeys(reply(), editor(2), typed).keys).toBe("\x18");
  });

  test("an editor in replace mode is not typed into", () => {
    const editor = { kind: "editor", insert: false, autoIndent: false, line: 1, col: 1 };
    expect(nextComposeKeys(reply(), editor, initialProgress(), ["~", ""]).fail.reason).toBe(
      FLOW_FAIL.editorNotReady,
    );
  });

  test("the save menu must name what was asked for", () => {
    const typed = { ...initialProgress(), typed: true };
    const menu = (target) => ({ kind: "saveMenu", target });
    expect(nextComposeKeys(reply(), menu("reply"), typed).keys).toBe("s\r");
    expect(nextComposeKeys(reply(), menu("replyAndMail"), typed).fail.reason).toBe(
      FLOW_FAIL.wrongTarget,
    );
    expect(
      nextComposeKeys(reply({ destination: "both" }), menu("replyAndMail"), typed).keys,
    ).toBe("s\r");
  });

  test("signature: PTT's default or the reader's choice, always typed", () => {
    const sig = { kind: "signature", defaultChoice: "2" };
    expect(nextComposeKeys(reply(), sig, saved).keys).toBe("2\r");
    expect(nextComposeKeys(reply({ signature: "0" }), sig, saved).keys).toBe("0\r");
    expect(nextComposeKeys(reply(), sig, initialProgress()).fail.reason).toBe(
      FLOW_FAIL.unknownScreen,
    );
  });

  test("too much quote and PTT's refusals stop the flow", () => {
    expect(nextComposeKeys(reply(), { kind: "quoteRatio" }, saved).fail.reason).toBe(
      FLOW_FAIL.tooMuchQuote,
    );
    expect(
      nextComposeKeys(reply(), { kind: "refused", message: "無法發文: 看板唯讀" }).fail,
    ).toEqual({ reason: "refused", source: "ptt", message: "無法發文: 看板唯讀" });
  });

  test("an unknown screen stops the flow until the post is out", () => {
    expect(nextComposeKeys(reply(), { kind: "other" }).fail.reason).toBe(FLOW_FAIL.unknownScreen);
    expect(nextComposeKeys(reply(), { kind: "posted" }, saved).keys).toBe(" ");
    expect(
      nextComposeKeys(reply(), { kind: "other" }, { ...saved, posted: true }),
    ).toEqual({ done: true });
  });
});

describe("a board reply to the author's mailbox only (#324)", () => {
  const author = (over) => reply({ destination: "mail", ...over });
  const typed = { ...initialProgress(), typed: true };

  test("the plan keeps the destination and the reader's keep-a-copy choice", () => {
    expect(author({ keepCopy: true })).toMatchObject({ destination: "mail", keepCopy: true });
    expect(author()).toMatchObject({ destination: "mail", keepCopy: false });
    // Keep a copy is a mail's question: a board reply never answers it.
    expect(reply({ keepCopy: true }).keepCopy).toBe(false);
    expect(reply({ destination: "nowhere" }).destination).toBe("board");
  });

  test("m at the destination prompt, whenever PTT offers the mailbox", () => {
    const full = { kind: "replyDestination", board: true, mail: true, both: true };
    expect(nextComposeKeys(author(), full).keys).toBe("m\r");
    // do_generalboardreply when the reader may not post here: mail or quit.
    const blocked = { kind: "replyDestination", board: false, mail: true, both: false, boardBlocked: true };
    expect(nextComposeKeys(author(), blocked).keys).toBe("m\r");
    const boardOnly = { kind: "replyDestination", board: true, mail: false, both: false };
    expect(nextComposeKeys(author(), boardOnly).fail.reason).toBe(FLOW_FAIL.mailNotOffered);
  });

  test("y at a board with replies closed, which offers to mail the author", () => {
    expect(nextComposeKeys(author(), { kind: "noReply" }).keys).toBe("y\r");
    // Any other destination is PTT's refusal, in its words.
    expect(nextComposeKeys(reply(), { kind: "noReply", message: "本板不開放回覆文章" }).fail).toEqual({
      reason: "noReply",
      source: "ptt",
      message: "本板不開放回覆文章",
    });
  });

  test("mail_reply's own screens: the save menu says mail, keep a copy is answered", () => {
    const menu = (target) => ({ kind: "saveMenu", target });
    expect(nextComposeKeys(author(), menu("mail"), typed).keys).toBe("s\r");
    expect(nextComposeKeys(author(), menu("reply"), typed).fail.reason).toBe(FLOW_FAIL.wrongTarget);
    const copy = { kind: "keepCopy", defaultChoice: "Y" };
    expect(nextComposeKeys(author(), copy, saved).keys).toBe("n\r");
    expect(nextComposeKeys(author({ keepCopy: true }), copy, saved).keys).toBe("y\r");
    expect(nextComposeKeys(reply(), copy, saved).fail.reason).toBe(FLOW_FAIL.unknownScreen);
    const sent = nextComposeKeys(author(), { kind: "mailSent" }, saved);
    expect(sent.keys).toBe(" ");
    expect(nextComposeKeys(author(), { kind: "other" }, sent.progress)).toEqual({ done: true });
  });
});

describe("abortKeys", () => {
  test.each([
    ["noReply", "n\r"],
    ["closedReply", "n"],
    ["keepTitle", "\x03"],
    ["quote", "\x03"],
    ["saveMenu", "a\r"],
    ["quoteRatio", "e\r"],
    ["refused", " "],
    ["notSaved", " "],
    ["other", null],
  ])("%s → %j", (kind, keys) => {
    expect(abortKeys({ kind })).toBe(keys);
  });
});

describe("mail (#230)", () => {
  const mail = (over) =>
    composePlan({ kind: "mail", recipient: " alice ", title: " Hi ", text: "a\nb", keepCopy: true, ...over });
  const mailReply = (over) =>
    composePlan({ kind: "mailReply", recipient: "alice", title: "Re: x", text: "a", ...over });
  const typed = { ...initialProgress(), typed: true };

  test("the plan: trimmed recipient, keepCopy, no category prefix", () => {
    expect(mail()).toMatchObject({ kind: "mail", recipient: "alice", title: "Hi", keepCopy: true, category: "" });
    expect(mail({ category: "1", keepCopy: undefined })).toMatchObject({
      title: "Hi",
      keepCopy: false,
    });
    expect(mailReply()).toMatchObject({ kind: "mailReply", recipient: "", keepCopy: false });
    expect(reply().keepCopy).toBe(false);
  });

  test("recipient: Enter once the field reads it, typed first when empty", () => {
    const empty = nextComposeKeys(mail(), { kind: "recipient", value: "" });
    expect(empty.keys).toBe("alice");
    expect(empty.progress.recipientTyped).toBe(true);
    expect(nextComposeKeys(mail(), { kind: "recipient", value: "alice" }, empty.progress).keys).toBe("\r");
  });

  test("recipient: anything else, or empty after typing, is refused", () => {
    expect(nextComposeKeys(mail(), { kind: "recipient", value: "bob" }).fail.reason).toBe(
      FLOW_FAIL.recipientRefused,
    );
    const again = { ...initialProgress(), recipientTyped: true };
    expect(nextComposeKeys(mail(), { kind: "recipient", value: "" }, again).fail.reason).toBe(
      FLOW_FAIL.recipientRefused,
    );
    expect(
      nextComposeKeys(mail({ recipient: "" }), { kind: "recipient", value: "" }).fail.reason,
    ).toBe(FLOW_FAIL.recipientRefused);
    expect(nextComposeKeys(reply(), { kind: "recipient", value: "" }).fail.reason).toBe(
      FLOW_FAIL.unknownScreen,
    );
  });

  test("mail title: cleared and typed, then Enter", () => {
    const first = nextComposeKeys(mail(), { kind: "title", value: "" });
    expect(first.keys).toBe("\x19Hi");
    expect(nextComposeKeys(mail(), { kind: "title", value: "Hi" }, first.progress).keys).toBe("\r");
  });

  test("mail reply: group reply answers r, title and quote as a board reply", () => {
    expect(nextComposeKeys(mailReply(), { kind: "groupReply" }).keys).toBe("r\r");
    expect(nextComposeKeys(mail(), { kind: "groupReply" }).fail.reason).toBe(FLOW_FAIL.unknownScreen);
    expect(nextComposeKeys(mailReply(), { kind: "keepTitle", original: "Re: x" }).keys).toBe("y\r");
    expect(nextComposeKeys(mailReply(), { kind: "keepTitle", original: "Re: y" }).keys).toBe("n\r");
    expect(nextComposeKeys(mailReply(), { kind: "quote" }).keys).toBe("n\r");
  });

  test("a board reply destination or category is not a mail screen", () => {
    expect(
      nextComposeKeys(mailReply(), { kind: "replyDestination", board: true }).fail.reason,
    ).toBe(FLOW_FAIL.unknownScreen);
    expect(nextComposeKeys(mail(), { kind: "category", labels: ["a"] }).fail.reason).toBe(
      FLOW_FAIL.unknownScreen,
    );
  });

  test("recipient confirmation and the fee stop the flow with PTT's words", () => {
    expect(
      nextComposeKeys(mailReply(), { kind: "confirmRecipient", message: "警告\n確定?" }).fail,
    ).toEqual({ reason: "refused", source: "ptt", message: "警告\n確定?" });
    expect(nextComposeKeys(mail(), { kind: "mailFee", message: "確定繼續？[y/N]" }).fail).toEqual({
      reason: "refused",
      source: "ptt",
      message: "確定繼續？[y/N]",
    });
  });

  test("the save menu must say mail for both mail kinds", () => {
    const menu = (target) => ({ kind: "saveMenu", target });
    expect(nextComposeKeys(mail(), menu("mail"), typed).keys).toBe("s\r");
    expect(nextComposeKeys(mailReply(), menu("mail"), typed).keys).toBe("s\r");
    expect(nextComposeKeys(mail(), menu("post"), typed).fail.reason).toBe(FLOW_FAIL.wrongTarget);
    expect(nextComposeKeys(mailReply(), menu("reply"), typed).fail.reason).toBe(
      FLOW_FAIL.wrongTarget,
    );
  });

  test("keep a copy: answered explicitly, whatever PTT's default", () => {
    const screen = { kind: "keepCopy", defaultChoice: "N" };
    expect(nextComposeKeys(mail(), screen, saved).keys).toBe("y\r");
    expect(nextComposeKeys(mail({ keepCopy: false }), { ...screen, defaultChoice: "Y" }, saved).keys).toBe(
      "n\r",
    );
  });

  test("mail sent: any key, then back on the list is done", () => {
    const sent = nextComposeKeys(mail(), { kind: "mailSent" }, saved);
    expect(sent.keys).toBe(" ");
    expect(sent.progress.posted).toBe(true);
    expect(nextComposeKeys(mail(), { kind: "other" }, sent.progress)).toEqual({ done: true });
  });

  test("abort keys for the mail screens", () => {
    expect(abortKeys({ kind: "recipient" })).toBe("\x03");
    expect(abortKeys({ kind: "groupReply" })).toBe("q\r");
    expect(abortKeys({ kind: "confirmRecipient" })).toBe("n\r");
    expect(abortKeys({ kind: "mailFee" })).toBe("n\r");
    expect(abortKeys({ kind: "keepCopy" })).toBe("n\r");
    expect(abortKeys({ kind: "mailSent" })).toBe(" ");
  });
});
