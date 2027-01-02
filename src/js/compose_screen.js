// Screen recognition for PTT's reply, post and mail flow (#208, #230). Pure:
// rows of plain text in, one classification out; no DOM, no keys sent. The
// compose session decides what to send from the kind returned here, and sends
// nothing on 'other'.
//
// Sources: upstream pttbbs (bbs.c#do_reply / do_post_article, edit.c#vedit2 /
// write_file / check_quote, vtuikit.c#vshowmsg; mail: mbbsd/mail.c#m_send,
// mail_reply, mailbox_reply, hold_mail_prompt, mail_ui_send), confirmed by
// owner recordings of one post and one reply on an 80x45 terminal
// (2026-11-23). Function names are the anchors; line numbers drift.
//
// Prompts sit at fixed rows (title steps on rows 19-22) or at b_lines-1 / b_lines,
// so on a tall terminal they are not on the last row. Each prompt is matched only
// in its own rows: the article or board note shown above it can contain any text.

import { parseVmsgText } from './push_screen';

// do_reply: `▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F] `, with the
// board or mail option missing when the reader lacks that permission.
const DESTINATION = '回應至 ';
// do_reply on a board that cannot be replied to but allows mail.
const BOARD_BLOCKED = '無法回應至看板';
// BRD_NOREPLY: `很抱歉, 本板不開放回覆文章，要改回信給作者嗎？ [y/N]: `.
const NO_REPLY = '本板不開放回覆文章';
// do_reply on a solved and marked post: vmsg asking to confirm.
const CLOSED_REPLY = '此篇文章已結案';

// do_post_article: rows 19-22 (post note above, then board line, category, title).
const TITLE_ROWS = [19, 20, 21, 22];
const CATEGORY = '種類：';
const CATEGORY_TAIL = /\s*\(1-\d或不選\).*$/;
const RESERVED_CATEGORY = '保留給板主使用';
const TITLE = '標題：';
// do_reply_title: `原標題: Re: …` then `採用原標題[Y/n]? `; `n` asks `新標題：`.
const ORIGINAL_TITLE = '原標題: ';
const KEEP_TITLE = '採用原標題[Y/n]?';
const NEW_TITLE = '新標題：';

// mail.c#m_send: `【站內寄信】` (vs_hdr), row 1 MSG_UID plus the typed id (the
// completion list draws below), row 2 `主題：`.
const MAIL_HEADER = '【站內寄信】';
const RECIPIENT = '請輸入使用者代號:';
const MAIL_TITLE = '主題：';
// mail.c#mail_reply: vs_hdr `【回  信】`, `原標題: ` on row 3, `採用原標題[Y/n]? `
// (bbs.c#do_reply_title) on row 4, then `新標題：` there after `n`.
const REPLY_HEADER = '【回  信】';
const REPLY_TITLE_ROWS = [3, 4];
// mail.c#mailbox_reply, FILE_MULTI mails: vs_hdr `【群組信件】` and the r/a/q
// choice on row 2 (the wording of the question differs between versions).
const GROUP_HEADER = '【群組信件】';
const GROUP_CHOICE = '[r/a/q]';
const GROUP_QUESTION = '請問要回信給原發信';
// mail.c#mail_reply: the author's id was re-registered; warning rows from row
// 2, the question on row 7 (`對方` today, `此人` in older wording).
const CONFIRM_RECIPIENT = '確定仍然要寄信給';
const CONFIRM_ROWS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
// mail.c#mail_ui_send: the fee question on b_lines-1, under the mail's own
// header (【站內寄信】 or 【回  信】: it follows the recipient and title steps).
const MAIL_FEE = '今日免費額度';
const MAIL_FEE_ASK = '確定繼續？';
const MAIL_FEE_HEADERS = [MAIL_HEADER, REPLY_HEADER];
// mail.c#hold_mail_prompt on b_lines-1: `已順利寄出，是否自存底稿(Y/N)？[N] `,
// on a cleared screen (the save menu and the editor are gone; the
// compose_mail_* scenes). A reader with signature files may still have
// edit.c#showsignature's screen above it (unrecorded).
const KEEP_COPY = /是否自存底稿\(Y\/N\)？\[([YN])\]/;
// mail.c#m_send, mail_ui_send_result: vmsg after the whole mail flow.
const MAIL_SENT = '信件已寄出';

// edit.c#do_quote on b_lines-1.
const QUOTE = '請問要引用原文嗎(Y/N/All/Repost)';

// edit.c status line on b_lines: ` 編輯文章 … ║插入│aipr║  1:  1`. Flags are
// upper case when on: A ANSI display, I auto-indent, P phone mode, and a fourth
// that was R raw mode until pttbbs 803c4c33 dropped it for M, a Markdown article.
const EDITOR_STATUS = /║(插入|取代)│([AaIiPpRrMm]{4})║\s*(\d+):\s*(\d+)\s*$/;
// edit.c#edit_cmd_abort vmsg.
const ABORT_CONFIRM = '結束但不儲存';

// edit.c#write_file save menu.
const SAVE_HEADER = '檔案處理';
const SAVE_PROMPT = '確定要儲存檔案嗎？';
const SAVE_ACTION = /\[S\/V\](發文|發信|儲存)/;
const SAVE_TARGETS = [
  ['回信給原作者 並同時 回覆文章至看板上', 'replyAndMail'],
  ['回覆 文章至看板上', 'reply'],
  ['發表 新文章至看板上', 'post'],
  ['寄出 私人信件', 'mail']
];
const NO_SELF_DELETE = '此看板禁止自刪文章';
// edit.c#check_quote.
const QUOTE_RATIO = '引言比例超過';

// edit.c#showsignature: row 0 prompt, `【 簽名檔.N 】` blocks below it. The
// default is the reader's last choice, so a sender always answers explicitly.
const SIGNATURE = /^請選擇簽名檔 \(1-9, 0=不加 (n=翻頁 )?x=隨機\)\[([0-9x])\]:/;
const SIGNATURE_FILE = /【 簽名檔\.(\d) 】/;

// bbs.c#do_post_article result, before pressanykey.
const POSTED = '順利貼出佈告';
const NOT_CREDITED = '不列入記錄';
const NOT_SAVED = '文章 沒有 存入';
// vtuikit.c#vshowmsg(NULL): the pause bar on b_lines.
const PAUSE = '請按任意鍵繼續';

// Rows near the top a full-screen step writes to (save menu, signature, result).
const TOP_ROWS = 6;

const text = (rows, i) => String((rows && rows[i]) || '');
const findRow = (rows, indices, predicate) => {
  for (const i of indices) if (predicate(text(rows, i))) return i;
  return -1;
};
const range = (from, to) => {
  const out = [];
  for (let i = from; i < to; ++i) out.push(i);
  return out;
};

// '1.測試 2.色彩 … 8.公告 (1-8或不選)1' → ['測試', '色彩', …, '公告'].
export function parseCategories(row) {
  const at = row.indexOf(CATEGORY);
  if (at < 0) return null;
  const list = row.slice(at + CATEGORY.length).replace(CATEGORY_TAIL, '');
  const labels = list
    .split(/\s+(?=\d\.)/)
    .map((s) => /^(\d)\.(.*)$/.exec(s.trim()))
    .filter(Boolean)
    .map((m) => m[2].trim());
  return labels.length ? labels : null;
}

function classifyEditor(last) {
  const m = EDITOR_STATUS.exec(last);
  if (!m || last.indexOf('(^X)存檔') < 0) return null;
  const flags = m[2];
  return {
    kind: 'editor',
    insert: m[1] === '插入',
    ansi: flags[0] === 'A',
    autoIndent: flags[1] === 'I',
    phone: flags[2] === 'P',
    raw: flags[3] === 'R',
    line: parseInt(m[3], 10),
    col: parseInt(m[4], 10)
  };
}

function classifySaveMenu(rows) {
  const top = range(0, Math.min(TOP_ROWS, rows.length));
  if (findRow(rows, top, (t) => t.indexOf(SAVE_HEADER) >= 0) < 0) return null;
  if (findRow(rows, top, (t) => t.indexOf(SAVE_PROMPT) >= 0) < 0) return null;
  const menu = text(rows, findRow(rows, top, (t) => SAVE_ACTION.test(t)));
  const action = (SAVE_ACTION.exec(menu) || [])[1] || null;
  const notice = top.map((i) => text(rows, i)).join('\n');
  const hit = SAVE_TARGETS.find(([needle]) => notice.indexOf(needle) >= 0);
  return {
    kind: 'saveMenu',
    action,
    target: hit ? hit[1] : null,
    canChangeTitle: menu.indexOf('(T)改標題') >= 0,
    noSelfDelete: rows.some((t) => String(t || '').indexOf(NO_SELF_DELETE) >= 0)
  };
}

function classifySignature(rows) {
  const m = SIGNATURE.exec(text(rows, 0));
  if (!m) return null;
  const files = [];
  for (const row of rows) {
    const f = SIGNATURE_FILE.exec(String(row || ''));
    if (f) files.push(parseInt(f[1], 10));
  }
  return { kind: 'signature', defaultChoice: m[2], paged: !!m[1], files };
}

function classifyMailSteps(rows) {
  const header = text(rows, 0);
  if (header.indexOf(MAIL_HEADER) >= 0) {
    const row = text(rows, 2);
    if (row.indexOf(MAIL_TITLE) === 0)
      return { kind: 'title', value: row.slice(MAIL_TITLE.length).trim() };
    const uid = text(rows, 1);
    const i = uid.indexOf(RECIPIENT);
    if (i >= 0) return { kind: 'recipient', value: uid.slice(i + RECIPIENT.length).trim() };
  }
  if (
    header.indexOf(GROUP_HEADER) >= 0 &&
    (text(rows, 2).indexOf(GROUP_CHOICE) >= 0 || text(rows, 2).indexOf(GROUP_QUESTION) >= 0)
  )
    return { kind: 'groupReply' };
  const at = findRow(rows, CONFIRM_ROWS, (t) => t.indexOf(CONFIRM_RECIPIENT) >= 0);
  if (at >= 0) {
    const lines = range(CONFIRM_ROWS[0], at + 1)
      .map((i) => text(rows, i).trim())
      .filter(Boolean);
    return { kind: 'confirmRecipient', message: lines.join('\n') };
  }
  return null;
}

// The two mail questions on b_lines-1. Each is matched only on its own
// screen, so text above it (a mail read in the pager, PTT's quote) cannot
// fake one: the keep-a-copy question has every row above it empty, or the
// signature prompt on row 0; the fee question the mail's header on row 0.
function classifyMailBottom(rows) {
  const at = rows.length - 2;
  const row = text(rows, at);
  const copy = KEEP_COPY.exec(row);
  const cleared = () => SIGNATURE.test(text(rows, 0)) || range(0, at).every((i) => !text(rows, i).trim());
  if (copy && cleared()) return { kind: 'keepCopy', defaultChoice: copy[1] };
  if (
    row.indexOf(MAIL_FEE) >= 0 &&
    row.indexOf(MAIL_FEE_ASK) >= 0 &&
    MAIL_FEE_HEADERS.some((h) => text(rows, 0).indexOf(h) >= 0)
  )
    return { kind: 'mailFee', message: row.trim() };
  return null;
}

function classifyTitleSteps(rows) {
  // Under the mail reply header the title steps sit on rows 3-4; no board
  // step is drawn there.
  const titleRows = text(rows, 0).indexOf(REPLY_HEADER) >= 0 ? REPLY_TITLE_ROWS : TITLE_ROWS;
  const at = (needle) => findRow(rows, titleRows, (t) => t.indexOf(needle) >= 0);
  const fresh = at(NEW_TITLE);
  if (fresh >= 0) {
    const row = text(rows, fresh);
    return { kind: 'newTitle', value: row.slice(row.indexOf(NEW_TITLE) + NEW_TITLE.length).trim() };
  }
  if (at(KEEP_TITLE) >= 0) {
    const row = text(rows, at(ORIGINAL_TITLE));
    const i = row.indexOf(ORIGINAL_TITLE);
    return { kind: 'keepTitle', original: i >= 0 ? row.slice(i + ORIGINAL_TITLE.length).trim() : null };
  }
  if (titleRows === REPLY_TITLE_ROWS) return null;
  const title = findRow(rows, TITLE_ROWS, (t) => t.indexOf(TITLE) === 0);
  if (title >= 0)
    return { kind: 'title', value: text(rows, title).slice(TITLE.length).trim() };
  if (at(RESERVED_CATEGORY) >= 0) return { kind: 'reservedCategory' };
  const category = at(CATEGORY);
  if (category >= 0) {
    const labels = parseCategories(text(rows, category));
    if (labels) return { kind: 'category', labels };
  }
  return null;
}

function classifyDestination(prompt) {
  if (prompt.indexOf(NO_REPLY) >= 0) return { kind: 'noReply' };
  if (prompt.indexOf(DESTINATION) < 0) return null;
  return {
    kind: 'replyDestination',
    board: prompt.indexOf('(F)看板') >= 0,
    mail: prompt.indexOf('(M)作者信箱') >= 0,
    both: prompt.indexOf('(B)二者皆是') >= 0,
    boardBlocked: prompt.indexOf(BOARD_BLOCKED) >= 0
  };
}

// What is PTT waiting for in this frame? rowTexts: every terminal row as plain
// text (facts.rowTexts), any height. Returns { kind, ... }:
//   replyDestination  board / mail / both offered (boardBlocked: only mail left)
//   noReply           the board takes no replies; PTT offers mail instead
//   closedReply       the post is closed; PTT asks to confirm
//   category          labels: the board's own categories, in order
//   reservedCategory  the chosen category is for moderators only
//   title             the title field (value: what it holds now); a mail's too
//                     (`主題：` on row 2 under 【站內寄信】)
//   keepTitle         keep the reply title? (original: the title PTT proposes)
//   newTitle          the new-title field (value: what it holds now)
//   quote             quote the original? (Y/N/All/Repost)
//   editor            insert, ansi, autoIndent, phone, raw, line, col
//   abortConfirm      leave without saving?
//   saveMenu          action (發文 / 發信 / 儲存), target (post / reply /
//                     replyAndMail / mail), canChangeTitle, noSelfDelete
//   quoteRatio        too much quoted text; PTT asks to edit or force
//   signature         defaultChoice ('0'-'9' or 'x'), paged, files (numbers listed)
//   posted            credited: whether the post counts
//   notSaved          the editor was left without saving
//   recipient         the mail recipient field (value: the id typed so far)
//   groupReply        reply to the sender (r) or the group (a)? (FILE_MULTI mail)
//   confirmRecipient  the author's account was re-registered; PTT asks to
//                     confirm (message: the warning and the question)
//   mailFee           the daily free mail quota is used; PTT asks to pay
//                     (message: PTT's question)
//   keepCopy          keep a copy in the sender's mailbox? (defaultChoice Y/N)
//   mailSent          the mail went out (vmsg 信件已寄出)
//   refused           a vmsg banner (message: PTT's own words)
//   pause             a bare press-any-key bar
//   other             none of these: send nothing
export function classifyComposeScreen(rowTexts) {
  const rows = rowTexts || [];
  const n = rows.length;
  if (!n) return { kind: 'other' };
  const last = text(rows, n - 1);
  const top = range(0, Math.min(TOP_ROWS, n));

  // The editor first: its text is the reader's own and may contain anything.
  const editor = classifyEditor(last);
  if (editor) return editor;

  const posted = findRow(rows, top, (t) => t.indexOf(POSTED) >= 0);
  if (posted >= 0)
    return {
      kind: 'posted',
      credited: !top.some((i) => text(rows, i).indexOf(NOT_CREDITED) >= 0)
    };
  if (findRow(rows, top, (t) => t.indexOf(NOT_SAVED) >= 0) >= 0) return { kind: 'notSaved' };

  const vmsg = parseVmsgText(last);
  if (vmsg !== null) {
    if (vmsg.indexOf(MAIL_SENT) >= 0) return { kind: 'mailSent' };
    if (vmsg.indexOf(ABORT_CONFIRM) >= 0) return { kind: 'abortConfirm' };
    if (vmsg.indexOf(CLOSED_REPLY) >= 0) return { kind: 'closedReply', message: vmsg };
    return { kind: 'refused', message: vmsg };
  }

  // check_quote draws over the save menu, whose top rows stay on screen.
  if (rows.some((t) => String(t || '').indexOf(QUOTE_RATIO) >= 0)) return { kind: 'quoteRatio' };
  const save = classifySaveMenu(rows);
  if (save) return save;
  // hold_mail_prompt and the fee question on b_lines-1, each gated on its own
  // screen: the keep-a-copy question over the signature prompt, the fee
  // question under the recipient and title rows the mail steps read.
  const mailBottom = classifyMailBottom(rows);
  if (mailBottom) return mailBottom;
  const signature = classifySignature(rows);
  if (signature) return signature;

  const bottom = [n - 1, n - 2];
  if (findRow(rows, bottom, (t) => t.indexOf(QUOTE) >= 0) >= 0) return { kind: 'quote' };
  for (const i of bottom) {
    const destination = classifyDestination(text(rows, i));
    if (destination) return destination;
  }

  const mailStep = classifyMailSteps(rows);
  if (mailStep) return mailStep;

  const titleStep = classifyTitleSteps(rows);
  if (titleStep) return titleStep;

  if (last.indexOf(PAUSE) >= 0) return { kind: 'pause' };
  return { kind: 'other' };
}
