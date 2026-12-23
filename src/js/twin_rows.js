// The articles around a row, compared between the list the reader saw and
// PTT's page. Internal to article_position.js, which callers ask instead.
//
// A row identity (author, date and title) does not always name one article.
// Twin articles (GLOSSARY "Twin articles") share it, such as an accidental
// double post, and so does an article deleted and posted again. The order of
// the articles around the tapped row tells twins apart (pickTwin,
// twinLeft), and refuses a row that is another article (rowRefused).
//
// The premise: PTT never reorders a list. Between the reader's view of the
// list and the tap, articles can only join it (search results gain articles
// anywhere, renumbering them within seconds), leave it (a deletion; hot
// boards keep a "(本文已被刪除)" placeholder in its place), or change their
// pushes, read mark or title. The relative order of the articles that stay is
// kept, so the comparison is of ORDER, never of positions or numbers, and it
// tolerates rows that joined, left or changed on either side.
//
// The context comes from the list the reader saw (twinContext, built by the
// caller from its held rows); the page is PTT's page the locate landed on. No
// key is sent for the comparison.
//
// Neighbours never identify a row by themselves: a row's identity stays
// row_identity.js's. They choose only between twins; any other row they can
// only refuse.
import { rowIdentity } from './row_identity';

// Held rows kept on each side of the tapped row: two PTT pages (rows − 4 = 20
// on a 24-row screen), so a twin shown on the same PTT page still lies inside
// the window after rows left the list between the reader's view and the tap.
export const TWIN_CONTEXT_ROWS = 40;
// The most anchors (see pickTwin) the chosen twin may disagree with: one
// identity that repeats outside the window can sit on the wrong side.
export const TWIN_MAX_DISAGREE = 1;
// How many more disagreements every other twin must have than the chosen one,
// so a single misplaced anchor never flips the choice; also how many it takes
// to refuse a single row (rowRefused).
export const TWIN_MARGIN = 2;

// The tapped row's context in the list the reader saw: `rows` the held
// list's numbered rows in list order (pinned rows left out), `at` the tapped
// row's index, `textOf` a row's text. Returns { keys, at }: the row identity
// keys (row_identity.js `key`, null for a row without one, such as a deleted
// article) of at most TWIN_CONTEXT_ROWS rows on each side and the tapped row,
// `at` its index in `keys`; null when the tapped row has no identity.
export function twinContext(rows, at, textOf = text => text, span = TWIN_CONTEXT_ROWS) {
  if (!Array.isArray(rows) || !Number.isSafeInteger(at) || at < 0 || at >= rows.length) return null;
  const from = Math.max(0, at - span);
  const keys = rows.slice(from, at + span + 1).map(row => {
    const id = rowIdentity(textOf(row));
    return id ? id.key : null;
  });
  if (keys[at - from] == null) return null;
  return { keys, at: at - from };
}

// Whether `around` is a context twinContext built for the row of identity
// key `twinKey`.
export function twinContextOf(around, twinKey) {
  if (!around || !Array.isArray(around.keys) || !Number.isSafeInteger(around.at)) return false;
  return !!twinKey && around.keys[around.at] === twinKey;
}

function counts(keys) {
  const out = new Map();
  for (const k of keys) if (k != null) out.set(k, (out.get(k) || 0) + 1);
  return out;
}

// Whether the list the reader saw (`around`, a context of the row of key
// `twinKey`) shows twin articles of that row: its key two or more times.
export function twinsSeen(around, twinKey) {
  return twinContextOf(around, twinKey) && around.keys.filter(k => k === twinKey).length > 1;
}

// The anchors of `around` on PTT's `page` (see pickTwin): { heldBefore,
// heldAt, pageAt } for every identity found exactly once on each side, the
// twins' own excepted.
function anchorsOf(around, page, twinKey) {
  const { keys, at } = around;
  const held = counts(keys);
  const shown = counts(page.map(row => row.key));
  const pageIndex = new Map();
  page.forEach((row, i) => {
    if (row.key != null) pageIndex.set(row.key, i);
  });
  const anchors = [];
  keys.forEach((k, i) => {
    if (k != null && k !== twinKey && held.get(k) === 1 && shown.get(k) === 1)
      anchors.push({ heldBefore: i < at, heldAt: i, pageAt: pageIndex.get(k) });
  });
  return anchors;
}

// How many anchors disagree with PTT's row at page index `i` being the tapped
// row: the context puts them on one side of it, PTT's page on the other.
const disagreements = (anchors, i) => anchors.filter(a => a.pageAt < i !== a.heldBefore).length;

// The page index of PTT's row of `key` when `page` shows exactly one, else -1.
function singleRow(page, key) {
  const at = page.findIndex(row => row.key === key);
  return at >= 0 && !page.some((row, i) => i > at && row.key === key) ? at : -1;
}

// Whether PTT's single row of the identity `key` on `page` is not the row of
// the context `around`: the other of twin articles the reader saw (the tapped
// one may sit on PTT's next page), or the article deleted and posted again,
// which stands where the list put the new post. Refused only on clear
// evidence: the row disagrees with TWIN_MARGIN anchors more than the gap
// between two rows of the page that fits the context best. Compared with that
// gap, not with none: a neighbour posted again disagrees wherever the row
// stands, and says nothing about it. Never refused without anchors, or with
// two or more rows of the identity (pickTwin's case).
export function rowRefused(around, page, key) {
  if (!twinContextOf(around, key)) return false;
  const shown = singleRow(page, key);
  if (shown < 0) return false;
  const anchors = anchorsOf(around, page, key);
  const best = Math.min(...Array.from({ length: page.length + 1 }, (_, gap) => disagreements(anchors, gap)));
  return disagreements(anchors, shown) >= best + TWIN_MARGIN;
}

// Which of the twin articles the reader saw (`around`, twinsSeen) PTT's single
// row of them is, as the articles around it say: 'tapped' when it agrees with
// the tapped twin's place better than with any other twin's, 'other' when it
// agrees better with another's, else null. One article between two twins is
// enough, as PTT keeps the order; adjacent twins have none, so nothing says
// which of them is left.
export function twinLeft(around, page, key) {
  const shown = singleRow(page, key);
  if (shown < 0) return null;
  const anchors = anchorsOf(around, page, key);
  const asTwin = held => anchors.filter(a => a.pageAt < shown !== a.heldAt < held).length;
  const tapped = asTwin(around.at);
  const others = around.keys.flatMap((k, held) => (k === key && held !== around.at ? [asTwin(held)] : []));
  if (others.some(other => other < tapped)) return 'other';
  return others.every(other => other > tapped) ? 'tapped' : null;
}

// Whether PTT's page shows the tapped row's place in the list, empty: the
// nearest anchors before and after it both stand there, in that order, with no
// row of its identity between them. PTT keeps the order, so the row is on no
// other page either. A neighbour that left or changed its title is no anchor:
// the place is then wider, and still holds the row if PTT has it.
export function placeEmpty(around, page, key) {
  if (!twinContextOf(around, key)) return false;
  const anchors = anchorsOf(around, page, key);
  const before = anchors.filter(a => a.heldBefore).at(-1);
  const after = anchors.find(a => !a.heldBefore);
  if (!before || !after || before.pageAt >= after.pageAt) return false;
  return !page.slice(before.pageAt, after.pageAt).some(row => row.key === key);
}

// Which of PTT's twin rows is the tapped one, or null when that cannot be told.
//   around   the tapped row's context (twinContext), or null
//   page     PTT's numbered rows top to bottom: [{ y, num, key }], `key` the
//            row identity key or null (a deleted article)
//   twinKey  the tapped row's identity key
// Returns the chosen element of `page`.
//
// An anchor is an identity that appears exactly once in the context and
// exactly once on PTT's page, and is not the twins' own: a deleted row or a
// row without author or title never is one. The context says on which side
// of the tapped row each anchor lies; PTT's page says on which side of each
// twin it lies. A twin is scored by its disagreements with the context: only
// anchors between the twins tell them apart, those outside agree for all.
//   1. The twin with the fewest disagreements, at most TWIN_MAX_DISAGREE and
//      at least TWIN_MARGIN fewer than every other twin's, is the tapped one.
//   2. Otherwise (typically adjacent twins: no anchor between them) the twins
//      between the tapped row's nearest anchors are counted on both sides: the
//      same count, at least one such anchor, picks the twin of the same
//      ordinal there, provided no other twin has fewer disagreements.
//   3. Otherwise: null (ambiguous).
export function pickTwin(around, page, twinKey) {
  if (!twinContextOf(around, twinKey) || !Array.isArray(page)) return null;
  const anchors = anchorsOf(around, page, twinKey);
  const twins = [];
  page.forEach((row, i) => {
    if (row.key === twinKey) twins.push(i);
  });
  if (twins.length < 1) return null;
  const disagree = twins.map(i => disagreements(anchors, i));
  const least = Math.min(...disagree);
  if (least > TWIN_MAX_DISAGREE) return null;
  const best = disagree.indexOf(least);
  if (disagree.every((d, j) => j === best || d >= least + TWIN_MARGIN)) return page[twins[best]];
  return byOrdinal(around, page, twinKey, anchors, twins, disagree, least);
}

// Step 2 of pickTwin: the twins between the tapped row's nearest anchors.
function byOrdinal(around, page, twinKey, anchors, twins, disagree, least) {
  const { keys, at } = around;
  let low = null;
  let high = null;
  for (const a of anchors) {
    if (a.heldAt < at && (!low || a.heldAt > low.heldAt)) low = a;
    if (a.heldAt > at && (!high || a.heldAt < high.heldAt)) high = a;
  }
  if (!low && !high) return null;
  const heldFrom = low ? low.heldAt : -1;
  const heldTo = high ? high.heldAt : keys.length;
  const pageFrom = low ? low.pageAt : -1;
  const pageTo = high ? high.pageAt : page.length;
  if (pageFrom >= pageTo) return null;
  let ordinal = 0;
  let heldTwins = 0;
  for (let i = heldFrom + 1; i < heldTo; ++i) {
    if (keys[i] !== twinKey) continue;
    if (i < at) ordinal++;
    heldTwins++;
  }
  const between = twins.map((i, j) => ({ i, j })).filter(({ i }) => i > pageFrom && i < pageTo);
  if (between.length !== heldTwins) return null;
  const chosen = between[ordinal];
  if (!chosen || disagree[chosen.j] !== least) return null;
  return page[chosen.i];
}
