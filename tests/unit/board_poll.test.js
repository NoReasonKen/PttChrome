// PTT's poll question on board entry and the screens of a vote (#416,
// src/js/board_poll.js). Locks:
//   - the question is recognised only as poll.c draws it (heading, polls in
//     order, PTT's prompt on the cursor's row), with a key already typed in
//     its field (the home dashboard's backtick);
//   - each answer clears the field first and sends PTT's own key;
//   - two questions are the same only with the same polls and marks;
//   - the vote's screens are judged for leaving: banner and pressanykey any
//     key, the notice before the poll's text any key (and it is no banner:
//     it does not end the vote), the poll's text ←, the code check an empty
//     code, the ballot its cancel, the comment question held
//     for the reader's answer on the comment page;
//   - a comment goes to PTT's editor as its lines, within three rows.
import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  pollQuestion,
  samePoll,
  votablePolls,
  pollAnswerKeys,
  pollVoteDecision,
  voteScreen,
  voteBanner,
  voteResult,
  commentKeys,
  VOTE_CANCEL,
  KEY_LEFT,
} from "../../src/js/board_poll";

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

  test("the same question: same polls, same marks", () => {
    expect(samePoll(pollQuestion(ONE), pollQuestion(ONE))).toBe(true);
    expect(samePoll(pollQuestion(MANY), pollQuestion(ONE))).toBe(false);
    const marked = { ...MANY, rowTexts: MANY.rowTexts.slice() };
    marked.rowTexts[2] = "(1) 板主選舉 [已投票]";
    expect(samePoll(pollQuestion(marked), pollQuestion(MANY))).toBe(false);
    expect(samePoll(null, pollQuestion(ONE))).toBe(false);
  });
});

describe("the answers", () => {
  const one = pollQuestion(ONE);
  const many = pollQuestion(MANY);

  test("one poll: y, s, and Ctrl-C for 晚點再說, each after clearing the field", () => {
    expect(pollAnswerKeys("vote", one)).toBe("\x19y\r");
    expect(pollAnswerKeys("skip", one)).toBe("\x19s\r");
    expect(pollAnswerKeys("later", one)).toBe("\x03");
  });

  test("several polls: the poll's number; a voted poll has no 投票", () => {
    expect(votablePolls(many).map((p) => p.num)).toEqual([1, 3]);
    expect(pollAnswerKeys("vote", many, 1)).toBe("\x191\r");
    expect(pollAnswerKeys("vote", many, 3)).toBe("\x193\r");
    expect(pollAnswerKeys("vote", many, 2)).toBe(null);
    expect(pollAnswerKeys("vote", many, 4)).toBe(null);
    expect(pollAnswerKeys("skip", many)).toBe("\x19s\r");
    expect(pollAnswerKeys("later", many)).toBe("\x03");
  });

  test("no question, no keys", () => {
    expect(pollAnswerKeys("later", null)).toBe(null);
    expect(pollAnswerKeys("other", one)).toBe(null);
  });
});

describe("the vote's screens", () => {
  const body = facts(
    { 0: "投票主題", 5: "請大家踴躍投票", 23: "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~06 行  (←)離開 " },
    23,
    79
  );
  const ballot = facts(
    {
      0: "【投票箱】",
      1: "投票方式：確定好您的選擇後，輸入其代碼(A, B, C...)即可。",
      2: "此次投票你可以投 1 票。按 0 取消投票, 1 完成投票, > 下一頁, < 上一頁",
      5: " A) 同意",
      6: " B) 不同意",
      20: "輸入您的選擇: ",
      22: "你還可以投  1 票   [ 目前所在頁數  1 / 共  1 頁 (可輸入 '<' '>' 換頁) ]",
    },
    20,
    14
  );
  // vans asks on the last row over the ballot, which stays drawn.
  const comment = { ...ballot, rowTexts: ballot.rowTexts.slice(), curY: 23, curX: 40 };
  comment.rowTexts[20] = "輸入您的選擇: 1";
  comment.rowTexts[23] = "您對這次投票有什麼寶貴的意見嗎？(y/N)[N]: ";
  // vtextarea from the bottom: its prompt, its rows, its caption on the last row.
  const editor = facts({ 19: "請問您對這次投票有什麼寶貴的意見？(最多三行) (Enter換行, ^Y刪行, ^X送出)", 20: "  ", 23: " 投票意見 " }, 20, 2);
  const confirm = { ...editor, rowTexts: editor.rowTexts.slice(), curY: 23, curX: 50 };
  confirm.rowTexts[20] = "  好";
  confirm.rowTexts[23] = "確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ";
  const done = facts({ 22: "已完成投票！", 23: " ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄" }, 23);
  const banner = facts({ 23: " ◆ 此次投票，你已投過了！                        [按任意鍵繼續]" }, 23);
  // poll.c#poll_logconf_print, as PTT draws it: a vmsg ends it.
  const notice = facts(
    {
      10: " 請詳細閱讀本次投票將記錄並公開之資訊，若不同意請取消投票。",
      11: " 若您完成投票即代表您同意將您本次投票的以下資訊公開。",
      18: "     本次投票將 不會 記錄並公開您的 帳號 (ID)",
      23: " ◆ 詳閱完畢後請按任意鍵繼續                                    [按任意鍵繼續]",
    },
    23,
    79
  );
  // captcha.c#remote_captcha.
  const captcha = facts(
    { 0: "【取得驗證碼】", 2: "請先至以下連結取得認證碼:", 3: "https://www.ptt.cc/captcha?handle=TestHandle", 5: "請輸入驗證碼:" },
    5,
    14
  );
  const captchaAgain = { ...captcha, rowTexts: captcha.rowTexts.slice() };
  captchaAgain.rowTexts[6] = "驗證碼錯誤, 您還有 2 次機會.";

  test("each screen", () => {
    expect(voteScreen(body)).toBe("pager");
    expect(voteScreen(ballot)).toBe("ballot");
    expect(voteScreen(comment)).toBe("comment");
    expect(voteScreen(editor)).toBe("commentEditor");
    expect(voteScreen(confirm)).toBe("commentConfirm");
    expect(voteScreen(done)).toBe("pause");
    expect(voteScreen(banner)).toBe("banner");
    expect(voteScreen(notice)).toBe("notice");
    expect(voteBanner(notice)).toBe(null);
    expect(voteScreen(captcha)).toBe("captcha");
    expect(voteScreen(captchaAgain)).toBe("captcha");
    expect(voteBanner(banner)).toBe("此次投票，你已投過了！");
    expect(voteScreen(facts({ 3: "半繪" }, 3))).toBe(null);
  });

  test("leaving: ← out of the text, the ballot's cancel, any key on a pause", () => {
    expect(pollVoteDecision(body)).toEqual({ action: "skip", key: KEY_LEFT, shape: "pager" });
    expect(pollVoteDecision(ballot)).toEqual({ action: "skip", key: VOTE_CANCEL, shape: "input" });
    expect(VOTE_CANCEL).toBe("\x190\r");
    expect(pollVoteDecision(done)).toEqual({ action: "skip", key: " ", shape: "pause", hint: "已完成投票！" });
    expect(voteResult(done)).toBe("已完成投票！");
    expect(pollVoteDecision(banner)).toEqual({ action: "skip", key: " ", shape: "pause" });
  });

  // The notice is on the way to the poll's text: no pause that ends the
  // vote's page. The code check: an empty code is a wrong one (three end the
  // vote, nothing cast).
  test("leaving: any key on the notice, an empty code on the code check", () => {
    expect(pollVoteDecision(notice)).toEqual({ action: "skip", key: " ", shape: "notice" });
    expect(pollVoteDecision(captcha)).toEqual({ action: "skip", key: "\r", shape: "input" });
  });

  // Leaving the comment question is the reader's choice on the comment page
  // (owner decision C, #416): no key is guessed here.
  test("the comment question and its editor are held: no key is guessed", () => {
    expect(pollVoteDecision(comment)).toEqual({ action: "wait", hold: "comment" });
    expect(pollVoteDecision(editor)).toEqual({ action: "wait" });
    expect(pollVoteDecision(confirm)).toEqual({ action: "wait" });
  });
});

describe("a comment for PTT's editor", () => {
  beforeAll(() => loadBig5Tables());

  test("lines joined by Enter, blank edges and trailing spaces dropped, rows counted", () => {
    expect(commentKeys("")).toBe(null);
    expect(commentKeys("  \n \n")).toBe(null);
    expect(commentKeys("\n好  \n第二行\n")).toMatchObject({ keys: "好\r第二行", rows: 2 });
    // 38 wide characters fill one row of 76 columns; one more wraps.
    expect(commentKeys("好".repeat(38)).rows).toBe(1);
    expect(commentKeys("好".repeat(39)).rows).toBe(2);
    expect(commentKeys("a\nb\nc\nd").rows).toBe(4);
  });
});
