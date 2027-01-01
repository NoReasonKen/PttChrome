// The headline page's data (docs/home-dashboard.md, "Headline page"): what the app takes
// from the headline service's answer (docs/ptt-headlines.md), and what a card says of it.
// Pure: no request, no clock, no DOM.
import { BOARD_RE, isAidc } from './aid_codec';

const MINUTE = 60e3;
// The service starts a round at :00 and :30. The slowest one measured took 10.1 minutes.
const ROUND_MS = 30 * MINUTE;
const ROUND_DONE_MS = 12 * MINUTE;

// Articles a section shows before the reader expands it: the first sections more.
const LONG_SECTIONS = 5;
const LONG = 5;
const SHORT = 3;
// The first articles of a section are large cards.
export const LARGE_CARDS = 3;

const text = value => (typeof value === 'string' ? value.trim() : '');

function timeOf(value) {
  const time = typeof value === 'string' || typeof value === 'number' ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? time : null;
}

function pictureOf(value) {
  try {
    const { protocol, href } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? href : null;
  } catch {
    return null;
  }
}

// The first of each key, in order.
function distinct(list, keyOf) {
  const seen = new Set();
  return list.filter(value => {
    const key = keyOf(value);
    return !seen.has(key) && seen.add(key);
  });
}

function itemsOf(items) {
  const valid = (Array.isArray(items) ? items : []).filter(item => isAidc(item?.aid));
  return distinct(valid, item => item.aid).map(item => ({
    aid: item.aid,
    title: text(item.title),
    author: text(item.author),
    createdAt: timeOf(item.createdAt),
    nrec: Number.isFinite(item.nrec) ? item.nrec : 0,
    picture: pictureOf(item.picture)
  }));
}

// The round most boards carry, the older one of two equals: while a round runs its boards
// are published one by one.
function roundOf(boards) {
  const count = new Map();
  for (const { updated } of boards) {
    if (updated === null) continue;
    const round = Math.floor(updated / ROUND_MS) * ROUND_MS;
    count.set(round, (count.get(round) || 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
}

// The list in an answer of the service, or in one stored on the device; null when it
// holds no board. Boards come most popular first. `round` is the half hour the list is of,
// `at` the time of its newest board, both by the service's clock.
export function parseHeadlines(answer) {
  if (!Array.isArray(answer?.boards)) return null;
  const valid = answer.boards.filter(b => typeof b?.board === 'string' && BOARD_RE.test(b.board));
  const boards = distinct(valid, b => b.board.toLowerCase()).map(b => ({
    board: b.board,
    title: text(text(b.title).replace(/^◎/, '')),
    updated: timeOf(b.updated),
    items: itemsOf(b.items)
  }));
  if (!boards.length) return null;
  return { boards, round: roundOf(boards), at: Math.max(...boards.map(b => b.updated ?? -Infinity)) };
}

// The newest round finished at `time`, as a number that grows by one per round.
export function finishedRound(time) {
  return Math.floor((time - ROUND_DONE_MS) / ROUND_MS);
}

// The bracketed prefix of PTT's board title as it is now (「[八翻] …」), or ''.
export function shortNameOf(title) {
  return /^\s*\[([^\]]+)\]/.exec(title)?.[1].trim() || '';
}

const COLORS = new Map(Object.entries({
  '#3f51b5': ['gossiping', 'nba'],
  '#ff9800': ['c_chat'],
  '#f44336': ['stock', 'nswitch'],
  '#607d8b': ['baseball', 'car', 'mobilecomm'],
  '#2196f3': ['lol'],
  '#ffa000': ['movie'],
  '#e91e63': ['beauty', 'sex'],
  '#009688': ['womentalk']
}).flatMap(([color, boards]) => boards.map(board => [board, color])));

export function boardColor(board) {
  return COLORS.get(board.toLowerCase()) || '#616161';
}

// PTT's own column of an article list, with its colour's class (color.css): pttbbs
// mbbsd/bbs.c#readdoent. Nothing for 0.
export function scoreOf(nrec) {
  if (nrec >= 100) return { text: '爆', color: 'q9' };
  if (nrec > 9) return { text: String(nrec), color: 'q11' };
  if (nrec > 0) return { text: String(nrec), color: 'q10' };
  if (nrec <= -100) return { text: 'XX', color: 'q8' };
  if (nrec < -10) return { text: 'X' + Math.floor(-nrec / 10), color: 'q8' };
  return { text: '', color: '' };
}

// How long before `at` an article was posted, as an i18n key and its number, or null.
// Against the list's own time, so it stays as it is while the page does, and a device
// clock that is wrong does not show in it.
export function ageOf(createdAt, at) {
  if (createdAt === null || !Number.isFinite(at)) return null;
  const minutes = Math.floor((at - createdAt) / MINUTE);
  if (minutes < 1) return { key: 'headlines_justNow', n: 0 };
  if (minutes < 60) return { key: 'headlines_minutesAgo', n: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { key: 'headlines_hoursAgo', n: hours };
  return { key: 'headlines_daysAgo', n: Math.floor(hours / 24) };
}

// The page's sections: the boards `names` in their order, each with the articles shown and,
// in `more`, how many there are in all when some are hidden. `expanded` holds board names
// in lower case.
export function sectionsOf(list, names, expanded) {
  const byName = new Map(list.boards.map(b => [b.board.toLowerCase(), b]));
  return names.map((name, at) => {
    const { board, title, items } = byName.get(name.toLowerCase()) || { board: name, title: '', items: [] };
    const shown = expanded.has(name.toLowerCase()) ? items.length : at < LONG_SECTIONS ? LONG : SHORT;
    return { board, title, items: items.slice(0, shown), more: items.length > shown ? items.length : 0 };
  });
}
