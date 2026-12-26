// Journey 10: return from an article and tap another row.
//
// The reader has scrolled a large board's article list back to older
// articles, opened one, and returns to the list with Android's Back or with
// the right swipe that leaves an article; then taps another row. Either once
// PTT has caught up with the list, or at once, while PTT has not yet
// answered the return (the handoff).
//
// What the reader must see (usage-journey draft, D3; CONCEPTS.md "Every page
// change stacks", "Every action assumes PTT has moved"; GLOSSARY "Live
// layer"):
// - the list shows again within the Back bound, without waiting for PTT,
//   the rows the reader left at the same place, and nothing moves when PTT
//   answers;
// - another row tapped then opens its article within the article bound,
//   the article tapped; a tap during the handoff is neither lost nor
//   refused.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, swipeList, listRests, androidBack, swipeBack, releasePtt, watchFor, tapCardPart, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { openArticle, expectArticle, articleBodyText, articleCard, articlesInView, leaving, backToList } = require('./article_journeys');
const { pageShows } = require('./page_predicates');

const BOARD = 'Large';
const SIZE = 3000;
const WORLD = { board: BOARD, boards: { [BOARD]: { size: SIZE } }, latency: LATENCY_MS };

const WAYS = [
  { name: 'Android\'s Back', back: androidBack },
  { name: 'the right swipe', back: swipeBack }
];

// Scroll back to older articles and open the one in the middle: what the
// reader left on the list, and the articles they could tap next.
async function readOne(page) {
  // swipes-ok: only a scrolled list to come back to, however far.
  for (let i = 0; i < 2; i++) {
    await swipeList(page, 500);
    await listRests(page);
  }
  const ids = await articlesInView(page);
  expect(ids.length, 'articles show on the list').toBeGreaterThan(4);
  const opened = ids[Math.floor(ids.length / 2)];
  const left = await leaving(page);
  await openArticle(page, BOARD, opened, '.listCardTitleText');
  // The next row a reader taps: two rows above the one read.
  return { left, opened, next: ids[Math.floor(ids.length / 2) - 2] };
}

for (const way of WAYS) {
  test(`${way.name} from an article shows the list where it was, and another row opens`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    const { left, opened, next } = await readOne(page);
    await backToList(page, left, way.back, { read: opened });
    await openArticle(page, BOARD, next, '.listCardTitleText');
    await quiet(page);
  });

  test(`${way.name} from an article, then another row tapped before PTT has answered the return`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    const { left, opened, next } = await readOne(page);
    await backToList(page, left, way.back, { release: false, read: opened });
    // The reader taps while PTT's answer to the return is still on its way.
    await watchFor(page, 'article', pageShows, { arg: articleBodyText(next), max: BOUNDS.ARTICLE_MS + 5000 });
    await tapCardPart(page, articleCard(page, next), '.listCardTitleText');
    await releasePtt(page);
    await expectArticle(page, BOARD, next);
    await quiet(page);
  });
}
