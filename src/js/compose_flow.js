// What to type at each of PTT's reply, post and mail screens (#208, #230). Pure: the
// compose session classifies each settled frame (compose_screen.js), asks
// here, sends the keys returned and waits for the next frame. Nothing is sent
// on a screen this module does not expect: the answer is a failure, and the
// session leaves PTT's flow with abortKeys.
//
// Every answer is explicit (no Enter for a default): PTT's defaults depend on
// the reader's last choices (the signature) or on the board.
//
// Sources: upstream pttbbs bbs.c (do_reply, do_post_article), edit.c
// (do_quote, write_file, check_quote, addsignature, edit_cmd_abort) and
// vtuikit.c#vgetstring (Ctrl-Y clears a field, Ctrl-C leaves it empty); mail:
// mbbsd/mail.c (m_send, mail_reply, mailbox_reply, hold_mail_prompt,
// mail_ui_send).

import { toEditorKeys } from './compose_text';
import { COMPOSE_KINDS, isMailKind } from './compose_kind';

const ENTER = '\r';
const CLEAR_FIELD = '\x19'; // Ctrl-Y
const ABORT_FIELD = '\x03'; // Ctrl-C: the field comes back empty
const EDITOR_SAVE = '\x18'; // Ctrl-X
const EDITOR_ABORT = '\x11'; // Ctrl-Q
const ANY_KEY = ' ';

// Failures the client names itself; PTT's own words are passed through as they
// are (source 'ptt').
export const FLOW_FAIL = {
  mailNotOffered: 'mailNotOffered',
  boardBlocked: 'boardBlocked',
  titleRefused: 'titleRefused',
  recipientRefused: 'recipientRefused',
  editorNotReady: 'editorNotReady',
  textIncomplete: 'textIncomplete',
  wrongTarget: 'wrongTarget',
  tooMuchQuote: 'tooMuchQuote',
  unknownScreen: 'unknownScreen'
};

// A board reply's destinations, as PTT's prompt offers them (bbs.c#do_reply):
// the board (F), the author's mailbox only (M, mail.c#mail_reply, #324) or
// both (B).
const REPLY_DESTINATIONS = ['board', 'mail', 'both'];

// payload: the writing page's onSend; categories: the board's labels (post).
// kind: 'reply' | 'post' (boards), 'mail' | 'mailReply' (mail, #230).
export function composePlan(payload, categories) {
  const p = payload || {};
  const kind = COMPOSE_KINDS.includes(p.kind) ? p.kind : 'post';
  const reply = kind === 'reply';
  const n = parseInt(p.category, 10);
  const label = kind === 'post' && n > 0 && categories ? categories[n - 1] : null;
  const destination = reply && REPLY_DESTINATIONS.includes(p.destination) ? p.destination : 'board';
  return {
    kind,
    // The new mail's recipient (a mail reply's is PTT's own: the author).
    recipient: kind === 'mail' ? String(p.recipient || '').trim() : '',
    // Keep a copy in the sender's mailbox (hold_mail_prompt): a mail, or a
    // board reply sent to the author's mailbox only (mail_reply asks it too).
    keepCopy: (isMailKind(kind) || destination === 'mail') && !!p.keepCopy,
    destination,
    category: label ? String(n) : '',
    // What PTT's title field holds once the title is typed: the category's
    // prefix (do_post_article prefills `[label] `), then the title.
    title: (label ? '[' + label + '] ' : '') + String(p.title || '').trim(),
    editor: toEditorKeys(p.text),
    signature: p.signature || 'default'
  };
}

// The state the session keeps between frames; each answer returns the next.
export function initialProgress() {
  return { titleTyped: false, recipientTyped: false, typed: false, saved: false, posted: false };
}

// m_send's recipient field: Enter keeps the typed id, an empty Enter leaves.
function answerRecipient(plan, screen, progress) {
  if (plan.kind !== 'mail') return fail(FLOW_FAIL.unknownScreen);
  if (!plan.recipient) return fail(FLOW_FAIL.recipientRefused);
  if (screen.value === plan.recipient) return keys(ENTER, progress);
  // Typed once and the field still differs: PTT cut it or the field is not
  // the one expected. Typing again would loop.
  if (screen.value !== '' || progress.recipientTyped) return fail(FLOW_FAIL.recipientRefused);
  return keys(plan.recipient, progress, { recipientTyped: true });
}

// The editor holds nothing yet: every row above the status line is empty or
// the `~` PTT draws past the end of the text.
function editorEmpty(rowTexts) {
  const rows = rowTexts || [];
  for (let i = 0; i < rows.length - 1; ++i) {
    const t = String(rows[i] || '').trim();
    if (t && t !== '~') return false;
  }
  return true;
}

const keys = (k, progress, patch) => ({ keys: k, progress: { ...progress, ...patch } });
const fail = (reason, source, message) => ({
  fail: { reason, source: source || 'client', message: message || '' }
});

function answerTitle(plan, screen, progress) {
  if (screen.value === plan.title) return keys(ENTER, progress, { titleTyped: false });
  // Typed once and still not what was asked: PTT cut it (too long) or
  // refused it (a moderator-only prefix). Typing again would loop.
  if (progress.titleTyped) return fail(FLOW_FAIL.titleRefused);
  return keys(CLEAR_FIELD + plan.title, progress, { titleTyped: true });
}

// The answer at this screen: { keys, progress } to send, { done: true } when
// the post is on the board and PTT is back on a list, or { fail }.
//   screen    compose_screen.classifyComposeScreen of the settled frame
//   rowTexts  that frame's rows (the editor's emptiness is read from them)
export function nextComposeKeys(plan, screen, progress, rowTexts) {
  const s = screen || { kind: 'other' };
  const p = progress || initialProgress();
  switch (s.kind) {
    case 'recipient':
      return answerRecipient(plan, s, p);
    case 'groupReply':
      // Reply to the original sender only; group sending is out of scope.
      return plan.kind === 'mailReply' ? keys('r' + ENTER, p) : fail(FLOW_FAIL.unknownScreen);
    case 'confirmRecipient':
    case 'mailFee':
      return fail('refused', 'ptt', s.message || '');
    case 'replyDestination':
      if (plan.kind !== 'reply') return fail(FLOW_FAIL.unknownScreen);
      if (plan.destination === 'both')
        return s.both ? keys('b' + ENTER, p) : fail(FLOW_FAIL.mailNotOffered);
      // The author's mailbox only: also the one choice of the prompt PTT shows
      // a reader who may not post on the board (do_generalboardreply).
      if (plan.destination === 'mail')
        return s.mail ? keys('m' + ENTER, p) : fail(FLOW_FAIL.mailNotOffered);
      return s.board ? keys('f' + ENTER, p) : fail(FLOW_FAIL.boardBlocked);
    case 'noReply':
      // BRD_NOREPLY: PTT offers to mail the author instead (do_reply →
      // mail_reply), which is what a reply to the author's mailbox wants.
      if (plan.kind === 'reply' && plan.destination === 'mail') return keys('y' + ENTER, p);
      return fail(s.kind, 'ptt', s.message || '');
    case 'closedReply':
    case 'reservedCategory':
    case 'refused':
      return fail(s.kind, 'ptt', s.message || '');
    case 'category':
      if (plan.kind !== 'post') return fail(FLOW_FAIL.unknownScreen);
      return keys(plan.category + ENTER, p);
    case 'title':
    case 'newTitle':
      return answerTitle(plan, s, p);
    case 'keepTitle':
      return keys((s.original === plan.title ? 'y' : 'n') + ENTER, p);
    case 'quote':
      // The quote is in the text already when the reader wanted one.
      return keys('n' + ENTER, p);
    case 'editor':
      if (!p.typed) {
        // Insert mode, no auto-indent, an empty text at 1:1: anything else
        // would shift or mix the typed lines.
        if (!s.insert || s.autoIndent || s.line !== 1 || s.col !== 1 || !editorEmpty(rowTexts))
          return fail(FLOW_FAIL.editorNotReady);
        return keys(plan.editor.keys, p, { typed: true });
      }
      if (p.saved) return fail(FLOW_FAIL.unknownScreen);
      // PTT wraps a line past its margin, so the text can take more lines.
      if (s.line < plan.editor.lines.length) return fail(FLOW_FAIL.textIncomplete);
      return keys(EDITOR_SAVE, p);
    case 'saveMenu': {
      const want = isMailKind(plan.kind) || plan.destination === 'mail'
        ? 'mail'
        : plan.kind === 'post'
          ? 'post'
          : plan.destination === 'both'
            ? 'replyAndMail'
            : 'reply';
      if (!p.typed || s.target !== want) return fail(FLOW_FAIL.wrongTarget);
      return keys('s' + ENTER, p, { saved: true });
    }
    case 'quoteRatio':
      return fail(FLOW_FAIL.tooMuchQuote);
    case 'signature': {
      if (!p.saved) return fail(FLOW_FAIL.unknownScreen);
      const choice = plan.signature === 'default' ? s.defaultChoice : plan.signature;
      return keys(choice + ENTER, p);
    }
    case 'posted':
      return keys(ANY_KEY, p, { posted: true });
    case 'keepCopy':
      // Answered explicitly: the default follows the reader's own flag.
      if (!isMailKind(plan.kind) && plan.destination !== 'mail') return fail(FLOW_FAIL.unknownScreen);
      return keys((plan.keepCopy ? 'y' : 'n') + ENTER, p);
    case 'mailSent':
      return keys(ANY_KEY, p, { posted: true });
    case 'pause':
      // The pause after the result was drawn over by a later frame.
      return p.posted ? keys(ANY_KEY, p) : fail(FLOW_FAIL.unknownScreen);
    default:
      if (p.posted) return { done: true };
      return fail(FLOW_FAIL.unknownScreen);
  }
}

// The keys that leave PTT's flow from this screen without posting, or null
// when there is nothing to leave (back on a list or article, or a screen this
// module does not know: the session stops there and leaves it to the reader).
// Leaving can take several screens; the session asks again at each.
export function abortKeys(screen) {
  switch ((screen || {}).kind) {
    case 'replyDestination':
      return 'q' + ENTER;
    case 'noReply':
      return 'n' + ENTER;
    case 'closedReply':
      return 'n';
    case 'category':
    case 'reservedCategory':
    case 'title':
    case 'newTitle':
    case 'recipient':
      // An empty category is none; an empty title ends do_post_article; an
      // empty recipient ends m_send.
      return ABORT_FIELD;
    case 'groupReply':
      return 'q' + ENTER;
    case 'confirmRecipient':
    case 'mailFee':
    case 'keepCopy':
      // Anything but y declines (the copy is not kept).
      return 'n' + ENTER;
    case 'keepTitle':
    case 'quote':
      // Both lead on to the editor, which is left with Ctrl-Q.
      return ABORT_FIELD;
    case 'editor':
      return EDITOR_ABORT;
    case 'abortConfirm':
      return 'y';
    case 'saveMenu':
      return 'a' + ENTER;
    case 'quoteRatio':
      return 'e' + ENTER;
    case 'refused':
    case 'notSaved':
    case 'pause':
    case 'posted':
    case 'mailSent':
      return ANY_KEY;
    default:
      return null;
  }
}
