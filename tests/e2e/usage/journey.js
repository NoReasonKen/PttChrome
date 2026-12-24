// Shared parts of the usage journeys (tests/e2e/usage/README.md): the bounds
// a journey holds the app to, and the board lists of the controlled PTT
// (helpers/phone_ptt.js) the journeys walk through.

// How soon the reader must see each thing. Each bound names its basis; a
// value marked "draft" comes from the owner-reviewed journey draft and waits
// for the owner's final number.
const BOUNDS = {
  // A tapped board-list row (a class, a group, a board) shows its page's
  // rows, PTT answering every key after `LATENCY_MS`: draft C2 "N=3 秒內出現
  // 內容" (draft; the phone recordings showed 0.1 to 0.3 s from tap to App Bar).
  OPEN_MS: 3000,
  // Back shows the page left: CONCEPTS.md "Every page change stacks"
  // requires it at once, without PTT. The journey also holds PTT's answers,
  // so the page cannot come from PTT; the bound is the 180 ms slide
  // (docs/article-swipe-drawer-spec.md) plus margin for a loaded machine.
  // Timed to the first frame the page shows: for the right swipe from the
  // finger lifting (helpers/phone_ptt.js#swipeBack), for Android's Back from
  // before it is pressed.
  BACK_SHOWN_MS: 1000,
  // A tapped article card shows the article's body: draft D2 "N=5 秒內顯示
  // 文章本文" (draft).
  ARTICLE_MS: 5000,
  // With the network off, an action that needs PTT, made after the reader
  // closed the connection alert, tries to reconnect at once and the alert
  // shows again (#469). The issue gives no number; "at once" is held to the
  // bound Back has for it.
  ALERT_AGAIN_MS: 1000,
  // The finger's travel the list may lag behind during a drag: the browser's
  // touch slop (about 15 CSS px before a scroll starts) plus one move step of
  // rounding at DPR 2.625.
  FOLLOW_SLACK_PX: 32,
  // Rounding of fractional card heights at a 2.625 device pixel ratio.
  EDGE_SLACK_PX: 2,
};

// PTT's normal round trip (docs/easy-reading-list.md "fast-fail budget":
// about 90 ms).
const LATENCY_MS = 90;

const pad3 = n => String(n).padStart(3, '0');

// 分類看板: twelve classes; the third opens a long class list.
const CLASSES = Array.from({ length: 12 }, (_, i) => `Group${pad3(i + 1)} 分類${pad3(i + 1)}`);
const LONG_CLASS = CLASSES[2];

// A class's 看板列表 of `size` rows: boards BoardNNN, a group board Σ:Chat at
// row 8 (on the first screen), a separator at row 40.
function classList(size, { prefix = 'Board' } = {}) {
  return Array.from({ length: size }, (_, i) => (i === 7 ? 'Σ:Chat' : i === 39 ? '------' : `${prefix}${pad3(i + 1)}`));
}

// The group Chat: `size` boards ChatNNN.
const chatGroup = size => Array.from({ length: size }, (_, i) => `Chat${pad3(i + 1)}`);

module.exports = { BOUNDS, LATENCY_MS, CLASSES, LONG_CLASS, classList, chatGroup };
