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
