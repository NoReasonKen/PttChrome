// The compose kinds (#208, #230) and what each one is: one table for the
// session, the flow, the controller and the writing page.
//
//   reply      a reply to a board's article (bbs.c#do_reply)
//   post       a new post on a board (bbs.c#do_post_article)
//   mail       a new mail from the mailbox list (mail.c#m_send)
//   mailReply  a reply to a mail read from the mailbox (mail.c#mail_reply)
//
// isReply: the kind starts on the open article or mail and PTT's flow ends on
// the list it was opened from (the article is opened again); the others start
// and end on a list. isMail: the kind is a mail (a recipient, the keep-a-copy
// question, no category or reply destination).
//
// The i18n keys name the writing page and its progress overlay (title), the
// notice after a probe PTT refused (refused) or a failed send (failed), and
// the hint once the text is sent (done).

const KINDS = Object.freeze({
  reply: Object.freeze({
    isReply: true,
    isMail: false,
    title: 'composePage_titleReply',
    refused: 'composePage_refusedReply',
    failed: 'composePage_failedReply',
    done: 'composePage_doneReply'
  }),
  post: Object.freeze({
    isReply: false,
    isMail: false,
    title: 'composePage_titlePost',
    refused: 'composePage_refusedPost',
    failed: 'composePage_failedPost',
    done: 'composePage_donePost'
  }),
  mail: Object.freeze({
    isReply: false,
    isMail: true,
    title: 'composePage_titleMail',
    refused: 'composePage_refusedMail',
    failed: 'composePage_failedMail',
    done: 'composePage_doneMail'
  }),
  mailReply: Object.freeze({
    isReply: true,
    isMail: true,
    title: 'composePage_titleMailReply',
    refused: 'composePage_refusedMailReply',
    failed: 'composePage_failedMailReply',
    done: 'composePage_doneMailReply'
  })
});

export const COMPOSE_KINDS = Object.freeze(Object.keys(KINDS));

// The kind's entry; an unknown kind is a post (as compose_flow.composePlan
// reads one).
export function composeKind(kind) {
  return KINDS[kind] || KINDS.post;
}

export const isReplyKind = (kind) => !!KINDS[kind]?.isReply;
export const isMailKind = (kind) => !!KINDS[kind]?.isMail;

// The i18n key of the kind's text for `what`: 'title', 'refused', 'failed'
// or 'done'.
export const composeKindKey = (kind, what) => composeKind(kind)[what];
