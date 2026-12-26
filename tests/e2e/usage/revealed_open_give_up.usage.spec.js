// Journey: back from an article on a slow PTT, open another, change your mind.
//
// The reader leaves an article for its board's list, taps another article
// before PTT has followed them back, sees 讀取中, goes back, and taps a third
// article instead. PTT answers only then.
//
// What the reader must see (#540; CONCEPTS.md "A loading page is for an
// expected result", "Every page change stacks";
// docs/article-swipe-drawer-spec.md, "A page opened before PTT has followed"):
// - the tap slides the loading page in at once, PTT not answering;
// - Back shows the list as the reader left it, within the Back bound;
// - the article tapped last opens once PTT answers, and the one given up
//   never shows.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, ANY_LAYER, bootPhonePtt, swipeList, listRests, stopLimits, releasePtt, heldAnswers, watchFor, watched, tapCardPart, androidBack, quiet,
  readerSees, swipeBack
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { openArticle, expectArticle, articleBodyText, articlesInView, leaving, backToList } = require('./article_journeys');
const { pageShows, readerTopRowIs } = require('./page_predicates');

const BOARD = 'Large';
const WORLD = { board: BOARD, boards: { [BOARD]: { size: 3000 } }, latency: LATENCY_MS };

// Runs in the page: the page on top is a loading page.
const loadingPageOn = () => window.__readerSees().blank;

const revealedCard = (page, id) => page.locator(`${ANY_LAYER} .listCard`)
  .filter({ has: page.locator('.listCardNum', { hasText: new RegExp(`^\\s*>?\\s*${id}\\s*$`) }) }).first();

async function tapRevealed(page, id) {
  const card = revealedCard(page, id);
  // Once the list stands still.
  await card.locator('.listCardTitleText').first().tap({ trial: true });
  await watchFor(page, 'loading', loadingPageOn, { max: 10000 });
  await tapCardPart(page, card, '.listCardTitleText');
  expectBackShown(await watched(page, 'loading'), `the loading page is in within ${BOUNDS.BACK_SHOWN_MS} ms of the tap, PTT not answering`);
}

for (const [name, back] of Object.entries({ 'Android\'s Back': androidBack, 'a swipe right': swipeBack })) {
  test(`an article tapped before PTT has followed, given up by ${name}, and another opened instead`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    // swipes-ok: only a scrolled list to come back to, however far.
    for (let i = 0; i < 2; i++) {
      await swipeList(page, 500);
      await listRests(page);
    }
    const ids = await articlesInView(page);
    expect(ids.length, 'articles show on the list').toBeGreaterThan(4);
    const mid = Math.floor(ids.length / 2);
    const [read, givenUp, wanted] = [ids[mid], ids[mid - 1], ids[mid + 1]];
    const left = await leaving(page);
    await openArticle(page, BOARD, read, '.listCardTitleText');
    await quiet(page);

    await stopLimits(page);
    await backToList(page, left, androidBack, { release: false, read });
    const list = await readerSees(page);
    const place = () => revealedCard(page, wanted).boundingBox();
    const at = await place();

    await tapRevealed(page, givenUp);
    await expect.poll(() => page.evaluate(MAIN => Math.abs(document.querySelector(MAIN).getBoundingClientRect().left), MAIN), 'the loading page is in place').toBeLessThan(3);

    await watchFor(page, 'list', readerTopRowIs, { arg: list.rows[0], max: 10000 });
    await back(page);
    expectBackShown(await watched(page, 'list'), `the list shows within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`);
    expect((await readerSees(page)).rows, 'the rows the reader left').toEqual(list.rows);
    await expect.poll(place, 'where the reader left them').toEqual(at);

    await tapRevealed(page, wanted);
    expect(await heldAnswers(page), 'PTT has not caught up yet').toBeGreaterThan(0);
    await watchFor(page, 'article', pageShows, { arg: articleBodyText(wanted), max: BOUNDS.ARTICLE_MS + 5000 });
    await releasePtt(page);
    await expectArticle(page, BOARD, wanted);
    await quiet(page);
    expect(await page.locator(MAIN).innerText(), 'the article given up never shows').not.toContain(articleBodyText(givenUp));
  });
}
