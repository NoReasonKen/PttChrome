// Drafts of replies, posts and mail (#208, #230): local drafts replace PTT's temporary
// files, and are saved automatically while the reader writes.
//
// Kept under their own localStorage key, outside pttchrome.pref.v1, for the
// same reason as long_push_draft.js: drafts are what the reader wrote, not
// preferences, and must not travel with cloud sync or a settings export.
//
// One draft per target: a reply belongs to its article (board and AID, or
// the title when the AID is unknown), a post to its board. A draft is cleared
// only when it was sent; cancelling or a failed send keeps it.

const STORE_KEY = 'pttchrome.compose.drafts.v1';
// The most recent drafts kept; older ones are dropped.
export const MAX_DRAFTS = 20;

// reply: { kind: 'reply', board, aid, title }; post: { kind: 'post', board };
// mail: { kind: 'mail' } (one new-mail draft; its recipient is in the draft);
// mailReply: { kind: 'mailReply', recipient, title }.
export function composeDraftKey(target) {
  const t = target || {};
  if (t.kind === 'mail') return 'mail:';
  if (t.kind === 'mailReply') return 'mail-reply:' + (t.recipient || '') + ':' + (t.title || '');
  const board = String(t.board || '').toLowerCase();
  if (t.kind === 'post') return 'post:' + board;
  return 'reply:' + board + ':' + (t.aid || t.title || '');
}

// Storage that is unreadable, blocked or holds something else reads as empty:
// drafts are a convenience and must never break the writing page.
function load() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return data && Array.isArray(data.drafts) ? data.drafts.filter((d) => d && d.key) : [];
  } catch (e) {
    return [];
  }
}

function save(drafts) {
  try {
    if (drafts.length) localStorage.setItem(STORE_KEY, JSON.stringify({ drafts }));
    else localStorage.removeItem(STORE_KEY);
  } catch (e) {
    /* the page keeps working without a saved draft */
  }
}

// The drafts, most recent first.
export function listComposeDrafts() {
  return load();
}

export function readComposeDraft(key) {
  return load().find((d) => d.key === key) || null;
}

// draft: { key, kind, board, title, text, ... } — any further fields the page
// keeps (quote mode, destination, category, signature, a mail's recipient and
// keepCopy) are stored as given. A
// draft without text is removed instead: a title alone (a reply's is always
// filled in) is not worth keeping.
export function writeComposeDraft(draft, now = Date.now()) {
  if (!draft || !draft.key) return;
  const rest = load().filter((d) => d.key !== draft.key);
  if (!String(draft.text || '').trim()) {
    save(rest);
    return;
  }
  save([{ ...draft, savedAt: now }, ...rest].slice(0, MAX_DRAFTS));
}

export function clearComposeDraft(key) {
  save(load().filter((d) => d.key !== key));
}
