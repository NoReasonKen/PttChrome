// PTT's poll question on entering a board (#416), and the screens of a vote:
// what they are and the keys that answer them. Pure: no DOM, no core.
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
// 4. vgetstring: Ctrl-Y clears the field, Ctrl-C ends it empty. A key the
//    field already holds (the home dashboard's backtick, sent with a
//    known-board entry for a pressanykey that b_notes_poll replaced) is
//    cleared first, so each answer starts with Ctrl-Y.
// 5. A vote (poll.c#poll_svc_vote_one): a vmsg banner instead when it cannot
//    run (已投過, 已取消或無效, 未達投票資格限制, 系統暫時無法使用, a private
//    poll); otherwise a red notice, the poll's text in pmore with its footer
//    (more(YEA): ← leaves it), the ballot 「投票箱」 with 「輸入您的選擇: 」
//    (getdata on t_lines - 4; '0' cancels: 「記得再來投喔!!」 and pressanykey),
//    after 1 the comment question 「您對這次投票有什麼寶貴的意見嗎？(y/N)[N]: 」
//    (vans: one key and Enter), 'y\r' opening a three-line editor (vtextarea:
//    Enter starts a line, Ctrl-X asks 「確定要送出嗎? (Y/S)送出 [N/E]繼續編輯
//    (Q/A)放棄: 」 unless the text is blank), then the result on b_lines - 1
//    and pressanykey. The ballot is cast whatever the comment. Then the
//    article list.
import { parseVmsgText } from './push_screen';
import { charCells, parseStatusRow } from './string_util';
import { toEditorKeys } from './compose_text';

const HEADING = '本看板正在進行以下投票';
const ONE_POLL_PROMPT = '現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 :';
const POLLS_PROMPT = '請輸入要投的項目，(s)不要再問，或是 [N]離開。';
const POLL_ROW = /^\((\d+)\) (.*?)(?: \[(已投票|不再詢問)\])?$/;
const STATUS = { 已投票: 'voted', 不再詢問: 'skipped' };

// Ctrl-Y clears whatever the field holds; Ctrl-C ends it empty.
const CLEAR_FIELD = '\x19';
const ABORT_FIELD = '\x03';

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

// Whether two poll questions are the same question.
export function samePoll(a, b) {
  if (!a || !b || a.multi !== b.multi || a.polls.length !== b.polls.length) return false;
  return a.polls.every((p, i) => {
    const q = b.polls[i];
    return p.num === q.num && p.title === q.title && p.status === q.status;
  });
}

// The polls of a question the reader can vote in from it: one 投票 per poll
// not voted in yet (PTT answers a voted one with 「此次投票，你已投過了！」).
export function votablePolls(question) {
  if (!question) return [];
  return question.multi ? question.polls.filter((p) => p.status !== 'voted') : question.polls;
}

// The keys answering `question` with `choice` ('vote', 'skip', 'later');
// `num` is the poll voted in when there are several. null when the choice
// does not answer this question.
export function pollAnswerKeys(choice, question, num) {
  if (!question) return null;
  if (choice === 'later') return ABORT_FIELD;
  if (choice === 'skip') return CLEAR_FIELD + 's\r';
  if (choice !== 'vote') return null;
  if (!question.multi) return CLEAR_FIELD + 'y\r';
  return votablePolls(question).some((p) => p.num === num) ? CLEAR_FIELD + num + '\r' : null;
}

// ---- The vote's screens ----

export const KEY_LEFT = '\x1b[D';
export const KEY_ANY = ' ';
// Ctrl-Y, then 0: the ballot cancels whatever was typed in its field.
export const VOTE_CANCEL = CLEAR_FIELD + '0\r';
const PRESS_ANY_KEY_RE = /請按任意鍵繼續|請按 空白鍵 繼續/;
const BANNER_FLOAT = /\[按任意鍵繼續\]/;
const BALLOT_FIELD = '輸入您的選擇:';
const BALLOT_HELP = '按 0 取消投票';
const COMMENT_QUESTION = '您對這次投票有什麼寶貴的意見嗎？';
const COMMENT_EDITOR = /請問您對這次投票有什麼寶貴的意見|投票意見/;
const COMMENT_CONFIRM = '確定要送出嗎?';
// poll.c#poll_logconf_print: before the poll's text, what the vote records
// and makes public, ended by a vmsg (no message of the vote's end).
const NOTICE_HEAD = '請詳細閱讀本次投票將記錄並公開之資訊';
const NOTICE_END = '詳閱完畢後請按任意鍵繼續';
// captcha.c#remote_captcha (USE_VOTE_CAPTCHA): after the poll's text, the
// code from the link on row 3, asked on row 5; three wrong ones end the vote
// with a vmsg.
const CAPTCHA_TITLE = '取得驗證碼';
const CAPTCHA_FIELD = '請輸入驗證碼';
const RESULT_RE = /已完成投票！|重複投票! 不予計票。|抱歉，此投票已結束。|系統錯誤，投票未完成，請稍後再試。/;
// vtextarea's text width: 80 columns less its two-column margin and two more.
export const COMMENT_WIDTH = 76;
export const COMMENT_ROWS = 3;
export const KEY_SEND_COMMENT = '\x18';
export const ANSWER_YES = 'y\r';
export const ANSWER_NO = 'n\r';

// The message of a vmsg banner on PTT's last row, or null. The notice before
// the poll's text ends in one too, and is no banner.
export function voteBanner(facts) {
  const last = facts.rowTexts[facts.rows - 1] || '';
  if (isVoteNotice(facts)) return null;
  return BANNER_FLOAT.test(last) ? parseVmsgText(last) : null;
}

function isVoteNotice(facts) {
  const rows = facts.rowTexts || [];
  return (rows[facts.rows - 1] || '').includes(NOTICE_END) || rows.some((r) => r.includes(NOTICE_HEAD));
}

// Which screen of a vote PTT shows: 'notice' (what the vote records, before
// the poll's text), 'banner', 'pause', 'captcha' (the code check), 'ballot',
// 'comment' (the comment question), 'commentEditor', 'commentConfirm' (the
// editor's send question), 'pager' (the poll's text), or null.
export function voteScreen(facts) {
  const rows = facts.rowTexts || [];
  const last = rows[facts.rows - 1] || '';
  const cursorRow = rows[facts.curY] || '';
  if (isVoteNotice(facts)) return 'notice';
  if (voteBanner(facts) != null) return 'banner';
  if (cursorRow.startsWith(CAPTCHA_FIELD) && rows.some((r) => r.includes(CAPTCHA_TITLE))) return 'captcha';
  if (PRESS_ANY_KEY_RE.test(last)) return 'pause';
  if (cursorRow.includes(BALLOT_FIELD) && rows.some((r) => r.includes(BALLOT_HELP))) return 'ballot';
  if (cursorRow.startsWith(COMMENT_QUESTION)) return 'comment';
  if (rows.some((r) => COMMENT_EDITOR.test(r))) return cursorRow.startsWith(COMMENT_CONFIRM) ? 'commentConfirm' : 'commentEditor';
  if (parseStatusRow(last)) return 'pager';
  return null;
}

// The vote's result PTT wrote over its pressanykey, or null.
export function voteResult(facts) {
  const rows = facts.rowTexts || [];
  for (const r of rows) {
    const m = RESULT_RE.exec(r);
    if (m) return m[0];
  }
  return null;
}

// How many of the editor's rows a comment takes: each line at least one,
// wrapped at COMMENT_WIDTH columns (`cells(line)` counts a line's columns).
export function commentRows(lines, cells) {
  return lines.reduce((n, line) => n + Math.max(1, Math.ceil(cells(line) / COMMENT_WIDTH)), 0);
}

// What a vote's screen waits for, for leaving it (screen_page.js decide):
// a banner and pressanykey any key, the notice any key (on to the poll's
// text), the poll's text ←, the code check an empty code (each counts as a
// wrong one; the third ends the vote), the ballot its cancel. Leaving is a
// cancel until the ballot is cast. The notice is no pause: a key or a tap
// on it goes on to the next screen on the page (PollVote).
export function pollVoteDecision(facts) {
  switch (voteScreen(facts)) {
    case 'notice':
      return { action: 'skip', key: KEY_ANY, shape: 'notice' };
    case 'captcha':
      return { action: 'skip', key: '\r', shape: 'input' };
    case 'banner':
      return { action: 'skip', key: KEY_ANY, shape: 'pause' };
    case 'pause': {
      const hint = voteResult(facts);
      return hint ? { action: 'skip', key: KEY_ANY, shape: 'pause', hint } : { action: 'skip', key: KEY_ANY, shape: 'pause' };
    }
    case 'pager':
      return { action: 'skip', key: KEY_LEFT, shape: 'pager' };
    case 'ballot':
      return { action: 'skip', key: VOTE_CANCEL, shape: 'input' };
    case 'comment':
      // The ballot is chosen and is cast whatever the answer: leaving is the
      // reader's choice on the comment page (PollVote), never a key here.
      return { action: 'wait', hold: 'comment' };
    default:
      return { action: 'wait' };
  }
}

// A comment as PTT's editor takes it: its lines (Enter between them), the
// characters PTT cannot draw left out, and the rows it takes. null when it is
// blank (PTT sends no comment then).
export function commentKeys(text) {
  const r = toEditorKeys(text);
  // The editor drops control characters: ESC (typed as Ctrl-U) is none of
  // its text.
  const lines = r.lines.map((line) => line.split('\x1b').join('').replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  while (lines.length && !lines[0]) lines.shift();
  if (!lines.length) return null;
  const cells = (line) => [...line].reduce((n, ch) => n + charCells(ch), 0);
  return { keys: lines.join('\r'), rows: commentRows(lines, cells), dropped: r.dropped };
}
