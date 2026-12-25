// Journey: pull on to the next article, go back while it opens, and tap
// another row.
//
// The reader has opened an article from a large board's article list and
// pulls past the next-article card at its end. Before the next article
// shows, they change their mind: Android's Back, then another row of the
// list tapped while PTT is still busy with the open: either still on its way
// to the next article, or with the next article already open on PTT's side.
//
// What the reader must see (#454; CONCEPTS.md "Every page change stacks",
// "Every action assumes PTT has moved": PTT catching up behind a page never
// blocks the reader's input; docs/next-article.md "Back during the open"):
// - the list shows again within the Back bound, without waiting for PTT,
//   the rows the reader left;
// - the list takes the tap while PTT has not caught up, and once PTT has,
//   the row tapped opens its article within the article bound; the next
//   article never shows.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, bootPhonePtt, swipeList, listRests, androidBack, holdPtt, holdFrom, releasePtt, heldAnswers, watchFor, tapCardPart, quiet
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { readingRect } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { openArticle, expectArticle, articleBodyText, articleCard, articlesInView, leaving, backToList, articleTitle } = require('./article_journeys');
const { pageShows } = require('./page_predicates');

const BOARD = 'Large';
const WORLD = { board: BOARD, boards: { [BOARD]: { size: 3000 } }, latency: LATENCY_MS };
const card = page => page.locator('#nextArticleCard');

// Where PTT is when the reader goes back: its answers held from then on.
const MOMENTS = {
  // The open's first key has reached PTT, its answer held.
  'PTT still on its way to the next article': page => holdPtt(page),
  // PTT has opened the next article (its Enter), the article held. Held for
  // seconds, the open's wait for it may time out: the app then cannot tell
  // from the screen it last saw (the list) where PTT is, and brings PTT back
  // by the list's address (#454).
  'the next article already open on PTT\'s side': page => holdFrom(page, { surface: 'article', sent: '\\r' })
};

for (const [moment, hold] of Object.entries(MOMENTS)) {
  test(`Back while the next article opens, ${moment}, then another row tapped before PTT has caught up`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    // swipes-ok: only a scrolled list to come back to, however far.
    for (let i = 0; i < 2; i++) {
      await swipeList(page, 500);
      await listRests(page);
    }
    const ids = await articlesInView(page);
    expect(ids.length, 'articles show on the list').toBeGreaterThan(4);
    const mid = Math.floor(ids.length / 2);
    const opened = ids[mid];
    const other = ids[mid - 2];
    const left = await leaving(page);
    await openArticle(page, BOARD, opened, '.listCardTitleText');
    await quiet(page);
    await expect(card(page), 'the article offers the next one').toContainText(articleTitle(BOARD, opened + 1));

    // The pull past the card at the article's end.
    await hold(page);
    const reading = await readingRect(page, MAIN);
    const x = reading.left + reading.width / 2;
    const from = reading.top + reading.height - 20;
    await touchDrag(page, { x, y: from }, { x, y: from - 260 });
    await expect.poll(() => heldAnswers(page), 'PTT\'s answer to the open is held').toBeGreaterThan(0);

    // Back: the list the reader left, PTT not answering.
    await backToList(page, left, androidBack, { release: false, read: opened });
    // The reader taps another row once the list stands still, PTT still busy.
    const row = articleCard(page, other);
    await row.locator('.listCardTitleText').first().tap({ trial: true });
    await watchFor(page, 'article', pageShows, { arg: articleBodyText(other), max: BOUNDS.ARTICLE_MS + 5000 });
    await tapCardPart(page, row, '.listCardTitleText');
    expect(await heldAnswers(page), 'PTT has not caught up yet').toBeGreaterThan(0);
    await releasePtt(page);
    await expectArticle(page, BOARD, other);
    await quiet(page);
    expect(await page.locator(MAIN).innerText(), 'the next article never shows').not.toContain(articleBodyText(opened + 1));
  });
}
