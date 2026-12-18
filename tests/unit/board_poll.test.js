// PTT's poll question on board entry (#416, src/js/board_poll.js). Locks:
//   - the question is recognised only as poll.c draws it (heading, polls in
//     order, PTT's prompt on the cursor's row), with a key already typed in
//     its field (the home dashboard's backtick);
//   - easy reading's decline is 晚點再說, Ctrl-C, whatever the field holds.
import { pollQuestion, POLL_DECLINE } from "../../src/js/board_poll";

const ROWS = 24;
const ONE_PROMPT = "現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : ";
const MANY_PROMPT = "請輸入要投的項目，(s)不要再問，或是 [N]離開。 ";

function facts(rows, curY, curX = 0) {
  const rowTexts = Array.from({ length: ROWS }, (_, i) => rows[i] || "");
  return { rowTexts, rows: ROWS, curY, curX };
}

const ONE = facts({ 0: "本看板正在進行以下投票：", 2: "(1) Test 板規修訂意見調查", 22: ONE_PROMPT }, 22, 48);
const MANY = facts(
  {
    0: "本看板正在進行以下投票：",
    2: "(1) 板主選舉",
    3: "(2) 板規修訂 [已投票]",
    4: "(3) 活動調查 [不再詢問]",
    22: MANY_PROMPT,
  },
  22
);

describe("the poll question", () => {
  test("one poll", () => {
    expect(pollQuestion(ONE)).toEqual({
      multi: false,
      polls: [{ num: 1, title: "Test 板規修訂意見調查", status: null }],
    });
  });

  test("several polls, with their marks", () => {
    expect(pollQuestion(MANY)).toEqual({
      multi: true,
      polls: [
        { num: 1, title: "板主選舉", status: null },
        { num: 2, title: "板規修訂", status: "voted" },
        { num: 3, title: "活動調查", status: "skipped" },
      ],
    });
  });

  test("a key already typed in the field (the home dashboard's backtick)", () => {
    const f = facts({ ...Object.fromEntries(ONE.rowTexts.map((t, i) => [i, t])), 22: ONE_PROMPT + "`" }, 22);
    expect(pollQuestion(f)).toEqual(pollQuestion(ONE));
  });

  test.each([
    ["no heading", (f) => (f.rowTexts[0] = "【板主:x】 看板《Test》")],
    ["the cursor off the prompt", (f) => (f.curY = 23)],
    ["the prompt of `V` (no (s))", (f) => (f.rowTexts[22] = "請輸入要投的項目，或是 [N]離開。 ")],
    ["a row that is no poll", (f) => (f.rowTexts[5] = "雜訊")],
    ["polls out of order", (f) => (f.rowTexts[2] = "(2) Test")],
    ["something under the prompt", (f) => (f.rowTexts[23] = " ◆ 訊息 [按任意鍵繼續]")],
    ["several polls under the one-poll prompt", (f) => (f.rowTexts[3] = "(2) 另一個")],
  ])("%s → not the question", (_name, mutate) => {
    const f = { ...ONE, rowTexts: ONE.rowTexts.slice() };
    mutate(f);
    expect(pollQuestion(f)).toBe(null);
  });

  test("one poll under the several-polls prompt is not the question", () => {
    const f = { ...ONE, rowTexts: ONE.rowTexts.slice() };
    f.rowTexts[22] = MANY_PROMPT;
    expect(pollQuestion(f)).toBe(null);
  });

});

describe("the decline", () => {
  test("晚點再說: Ctrl-C ends PTT's field empty, for one poll or several", () => {
    expect(POLL_DECLINE).toBe("\x03");
  });
});
