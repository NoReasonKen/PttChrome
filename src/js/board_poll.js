// PTT's poll question on entering a board (#416): what it is, and the key
// that declines it for the reader. Pure: no DOM, no core.
//
// Easy reading declines the question on its own, as it skips the board's
// entry screen (board_note_skip.js), and says the board runs a poll. The
// prompt that let the reader answer and vote, with the vote's screens, is
// dormant in src/js/board_poll_prompt/ (docs/board-poll-prompt.md).
//
// ---- pttbbs facts (ptt/pttbbs mbbsd/poll.c, bbs.c, vtuikit.c; protocol doc,
// "The poll question on board entry") ----
// 1. bbs.c#Read shows a board's notes once per connection per board
//    (bnote_lastbid), then asks poll.c#b_notes_poll instead of pressanykey:
//      else if (!b_notes_poll() && mr != READ_NEXT) pressanykey();
//    `b` (bbs.c#b_notes) asks it the same way after the notes. Only a board
//    with notes asks, and only while the reader has a poll not voted in.
// 2. poll_list: clear(), 「本看板正在進行以下投票：」 on row 0, a blank row, then
//    one row per open poll: 「(%d) %s%s」 with 「 [已投票]」 or 「 [不再詢問]」.
// 3. One poll: getdata(b_lines - 1) 「現在可以投票嗎？ (y)投票 (s)不要再問
//    [N]晚點再說 : 」 (LCECHO, 3 characters). 'y' or 1 votes, 's' skips every
//    poll not voted in (pollsvc_skip), anything else, Enter alone included,
//    is 晚點再說. Several: poll_choose(n, 1) 「請輸入要投的項目，(s)不要再問，或是
//    [N]離開。 」: a number votes in that poll, 's' skips, anything else leaves.
//    Then b_notes_poll returns 1 and Read() draws the article list with no
//    pressanykey (a vote first runs poll_svc_vote_one).
// 4. vgetstring: Ctrl-Y clears the field, Ctrl-C ends it empty, whatever it
//    already holds (the home dashboard's backtick, sent with a known-board
//    entry for a pressanykey that b_notes_poll replaced).
const HEADING = '本看板正在進行以下投票';
const ONE_POLL_PROMPT = '現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 :';
const POLLS_PROMPT = '請輸入要投的項目，(s)不要再問，或是 [N]離開。';
const POLL_ROW = /^\((\d+)\) (.*?)(?: \[(已投票|不再詢問)\])?$/;
const STATUS = { 已投票: 'voted', 不再詢問: 'skipped' };

// The reader's answer easy reading sends: 晚點再說. Ctrl-C ends PTT's field
// empty, whatever it holds (a backtick the home batch typed), for one poll or
// several (fact 3), and nothing is recorded: the board asks again next time.
export const POLL_DECLINE = '\x03';

// The poll question PTT shows, or null when the screen is not it:
// { polls: [{ num, title, status: 'voted' | 'skipped' | null }], multi }.
// The heading on row 0, the polls in order from row 1 and PTT's prompt on the
// cursor's row, nothing else; the field may hold a key already.
export function pollQuestion(facts) {
  const f = facts || {};
  const rows = f.rowTexts || [];
  const y = f.curY;
  if (!(rows[0] || '').startsWith(HEADING)) return null;
  if (!Number.isInteger(y) || y < 2 || y >= rows.length) return null;
  const prompt = rows[y] || '';
  const multi = prompt.startsWith(POLLS_PROMPT);
  if (!multi && !prompt.startsWith(ONE_POLL_PROMPT)) return null;
  const polls = [];
  for (let r = 1; r < y; r++) {
    const text = (rows[r] || '').trimEnd();
    if (!text) continue;
    const m = POLL_ROW.exec(text);
    if (!m || Number(m[1]) !== polls.length + 1) return null;
    polls.push({ num: polls.length + 1, title: m[2], status: STATUS[m[3]] || null });
  }
  for (let r = y + 1; r < rows.length; r++) if ((rows[r] || '').trim()) return null;
  if (!polls.length || multi !== polls.length > 1) return null;
  return { polls, multi };
}

