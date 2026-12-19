// An entry the app routes itself meets PTT's poll question (#430): the
// 進板畫面 predicates recognise it first, and the dismiss round answers it with
// 晚點再說 (Ctrl-C), never ←, which would land in the vote field.
import { POLL_DECLINE } from "../../src/js/board_poll";
import {
  KEY_LEFT, boardEntryScreen, entryDismiss, entryDismissKey, menuBoardLanding
} from "../../src/js/page_route";

const ROWS = 24;
const ONE_PROMPT = "現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : ";

function question(over = {}) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "本看板正在進行以下投票：";
  rowTexts[2] = "(1) Test 板規修訂意見調查";
  rowTexts[ROWS - 2] = ONE_PROMPT;
  return { kind: "prompt", boardName: null, rows: ROWS, rowTexts, curX: 48, curY: ROWS - 2, ...over };
}

describe("the poll question on a route's board entry", () => {
  test("menuBoardLanding reads it as an entry to decline, not a landing", () => {
    expect(menuBoardLanding(question(), "test")).toEqual({ dismiss: true, poll: true });
  });

  test("whatever kind the screen is classified as", () => {
    expect(menuBoardLanding(question({ kind: "article" }), "test")).toEqual({ dismiss: true, poll: true });
  });

  test("boardEntryScreen (the jump from an article) knows it", () => {
    expect(boardEntryScreen(question())).toBe(true);
    expect(entryDismiss(question())).toEqual({ dismiss: true, poll: true });
  });

  test("a screen that only resembles it is not declined", () => {
    const f = question();
    f.rowTexts[0] = "【主功能表】";
    expect(menuBoardLanding(f, "test")).toBe(false);
    expect(entryDismiss(f)).toBe(false);
  });

  test("a plain 進板畫面 still answers with ←, the poll question with Ctrl-C", () => {
    expect(entryDismissKey({ dismiss: true })).toBe(KEY_LEFT);
    expect(entryDismissKey({ dismiss: true, poll: true })).toBe(POLL_DECLINE);
  });
});
