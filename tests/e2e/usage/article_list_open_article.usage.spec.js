// Journey 8: tap an article card to open the article.
//
// The reader is on a large board's article list (thousands of articles),
// at its newest articles or after scrolling back to older ones, and taps an
// article card: on its title, on its number and author line, on its date at
// the right end.
//
// What the reader must see (usage-journey draft, D2; CONCEPTS.md "Every
// page change stacks", "Every action assumes PTT has moved"):
// - the article slides in and shows its body within the article bound;
// - it is the article tapped: its title and body, and PTT opened that one.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const { bootPhonePtt, swipeList, swipeUntil, listRests, quiet } = require('../helpers/phone_ptt');
const { LATENCY_MS } = require('./journey');
const { openArticle, articlesInView } = require('./article_journeys');

const BOARD = 'Large';
const SIZE = 3000;
const WORLD = { board: BOARD, boards: { [BOARD]: { size: SIZE } }, latency: LATENCY_MS };

// The article in the middle of the list the reader sees.
async function articleInView(page) {
  const ids = await articlesInView(page);
  expect(ids.length, 'articles show on the list').toBeGreaterThan(2);
  return ids[Math.floor(ids.length / 2)];
}

test('the newest articles: an article tapped on its title opens', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await openArticle(page, BOARD, await articleInView(page), '.listCardTitleText');
  await quiet(page);
});

test('after scrolling back to older articles: an article tapped on its number and author opens', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await swipeUntil(page, 500, async () => {
    await quiet(page);
    return await articleInView(page) < SIZE - 20;
  }, 'the list shows older articles than the first screen');
  const id = await articleInView(page);
  await openArticle(page, BOARD, id, '.listCardAuthor');
  await quiet(page);
});

test('an article tapped on its date at the right end of the card opens', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await swipeList(page, 300);
  await listRests(page);
  await openArticle(page, BOARD, await articleInView(page), '.listCardDate');
  await quiet(page);
});
