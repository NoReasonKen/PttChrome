// Journey: go back and tap at once, without waiting for the page left to
// finish sliding away.
//
// PTT answers slowly, as it often does, unless a case says otherwise. The
// reader leaves an article or a board with Android's Back or the right swipe,
// and taps a row of the page shown again as soon as it shows beside the page
// sliding away.
//
// What the reader must see (CONCEPTS.md "Every page change stacks", "Every
// action assumes PTT has moved"; GLOSSARY "Live layer";
// docs/article-swipe-drawer-spec.md, input from the moment Back is made): the
// row tapped opens, the tap neither lost nor taken for another row.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, boardCard, homeSees, tapAt, androidBack, swipeBack, listRests, watchFor, watched, pttWhere, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { openArticle, expectArticle, openBoard, expectArticleList, articleBodyText, articleRowPattern, articleCard, articlesInView } = require('./article_journeys');
const { boardInView } = require('./board_journeys');
const { pageShows, readerHasRowMatching, layerAt } = require('./page_predicates');

test.describe.configure({ timeout: 120000 });

// About as slow as an open from a list bears: past 850 ms per answer it fails
// with or without a Back before it (#446, which raises this).
const SLOW_MS = 700;
// The open bound is for a PTT that answers in LATENCY_MS. A tap made as Back
// begins waits for four answers one after another: PTT's own way back (the
// list's cursor, then ←), the board asked for, and its page.
const SLOW_OPEN_MS = BOUNDS.OPEN_MS + 4 * (SLOW_MS - LATENCY_MS);
const SIZE = 30;

const WAYS = [
  { name: 'Android\'s Back', back: androidBack },
  { name: 'the right swipe', back: swipeBack }
];

// Where a finger taps `locator`: near the left, which the page sliding away
// to the right uncovers first.
async function spotOn(locator) {
  const box = await locator.boundingBox();
  return { x: box.x + Math.min(box.width / 2, 24), y: box.y + box.height / 2 };
}

// The reader goes back `times` and taps `spot` as soon as the page revealed
// shows there.
async function backAndTap(page, back, spot, times = 1) {
  for (let i = 1; i < times; i++) await back(page);
  await watchFor(page, 'revealed', layerAt, { arg: spot });
  await back(page);
  expectBackShown(await watched(page, 'revealed'), `the page below shows within ${BOUNDS.BACK_SHOWN_MS} ms`);
  await page.touchscreen.tap(spot.x, spot.y);
}

for (const way of WAYS) {
  test(`${way.name} from an article, and another row tapped at once: that article opens`, async ({ page }) => {
    await bootPhonePtt(page, { board: 'Large', boards: { Large: { size: 3000 } }, latency: SLOW_MS });
    const ids = await articlesInView(page);
    const [opened, next] = [ids[4], ids[2]];
    const spot = await spotOn(articleCard(page, next).locator('.listCardTitleText'));
    await openArticle(page, 'Large', opened, '.listCardTitleText');
    await quiet(page);

    await watchFor(page, 'article', pageShows, { arg: articleBodyText(next), max: BOUNDS.ARTICLE_MS + 5000 });
    await backAndTap(page, way.back, spot);
    await expectArticle(page, 'Large', next);
    await quiet(page);
  });

  const anotherBoard = async (page, latency, within) => {
    const rows = Array.from({ length: 30 }, (_, i) => `Board${String(i + 1).padStart(3, '0')}`);
    await bootPhonePtt(page, { kind: 'class', rows, boardSize: SIZE, latency });
    const opened = await boardInView(page);
    const next = rows[rows.indexOf(opened) - 2];
    const spot = await spotOn(boardCard(page, next).locator('.listCardTitleText'));
    await openBoard(page, boardCard(page, opened), opened, SIZE);
    await quiet(page);

    await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(next, SIZE), max: SLOW_OPEN_MS + 5000 });
    await backAndTap(page, way.back, spot);
    await expectArticleList(page, next, SIZE, { within });
    expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: next });
    await quiet(page);
  };
  test(`${way.name} from a board, and another board tapped at once: that board opens`, async ({ page }) => {
    await anotherBoard(page, LATENCY_MS, BOUNDS.OPEN_MS);
  });
  test(`the same, PTT slow: ${way.name} from a board, and another board tapped at once`, async ({ page }) => {
    // Known bug, part of #446: opening a board from a board list, the app asks
    // PTT for its cursor's page a second time after 250 ms, and takes that late
    // redraw for the board's own page. The board list is then kept as the page
    // on screen and never becomes the page below, so Back has none to show.
    // Fails at "the page below shows within 1000 ms" until a late
    // redraw no longer ends the open; then remove this mark.
    test.fail();
    await anotherBoard(page, SLOW_MS, SLOW_OPEN_MS);
  });
}

test.describe('back to the home dashboard', () => {
  const favorites = Array.from({ length: 12 }, (_, i) => `Fav${String(i + 1).padStart(2, '0')}`);
  const button = (page, board) => page.locator(`#homeDashboard [data-home-board="${board}"]`);

  // The reader opens a 好讀我的最愛 button; returns where another one is.
  async function openFavorite(page) {
    await bootPhonePtt(page, { home: { favorites }, boardSize: SIZE, latency: SLOW_MS });
    expect((await homeSees(page)).boards).toContain('Fav04');
    const spot = await spotOn(button(page, 'Fav02'));
    await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern('Fav04', SIZE), max: SLOW_OPEN_MS + 5000 });
    await tapAt(page, button(page, 'Fav04'));
    await expectArticleList(page, 'Fav04', SIZE, { within: SLOW_OPEN_MS });
    await quiet(page);
    return spot;
  }

  const opensOther = page => watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern('Fav02', SIZE), max: SLOW_OPEN_MS + 5000 });

  for (const way of WAYS) {
    test(`${way.name} from a board, and another button tapped at once: that board opens`, async ({ page }) => {
      const spot = await openFavorite(page);
      await opensOther(page);
      await backAndTap(page, way.back, spot);
      await expectArticleList(page, 'Fav02', SIZE, { within: SLOW_OPEN_MS });
      await quiet(page);
    });
  }

  test('two quick Backs from an article, and another button tapped at once: that board opens', async ({ page }) => {
    const spot = await openFavorite(page);
    const ids = await articlesInView(page);
    await openArticle(page, 'Fav04', ids[3], '.listCardTitleText');
    await quiet(page);
    await opensOther(page);
    await backAndTap(page, androidBack, spot, 2);
    await expectArticleList(page, 'Fav02', SIZE, { within: SLOW_OPEN_MS });
    await listRests(page);
    await quiet(page);
  });
});
