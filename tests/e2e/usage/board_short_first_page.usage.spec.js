// Journey: a board whose newest articles do not fill a page of PTT's, read and
// left (#569).
//
// The reader taps a board on the home dashboard. PTT opens its article list on
// the last page, which holds 5 articles while the phone shows 16. They tap an
// article as soon as the list shows, go back to the list and on to the dashboard.
//
// What the reader must see (docs/easy-reading-list.md, invariant 17; CONCEPTS.md
// "A page changes only when the reader refreshes", "Every page change stacks"):
// - the list shows within the open bound, over the whole height of the screen
//   from the first frame on, the newest article last, and no card moves;
// - the article tapped at once opens, not another one;
// - Back shows the list as it was left, and Back again the dashboard, both
//   without waiting for PTT.
// The reader-visible invariants (helpers/reader_invariants.js) hold throughout.
const { test, expect } = require('./fixtures');
const { bootPhonePtt, homeSees, tapAt, androidBack, quiet, watchFor, watched } = require('../helpers/phone_ptt');
const { watch, listsSeen, moved, STILL } = require('../helpers/list_frames');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { articleRowPattern, expectArticleList, articlesInView, openArticle, leaving, backToList } = require('./article_journeys');
const { readerHasRowMatching, homeTopBoardIs } = require('./page_predicates');

const BOARD = 'Short';
const SIZE = 2957;
const WORLD = { home: { favorites: ['Plain', BOARD] }, boards: { [BOARD]: { size: SIZE } }, latency: LATENCY_MS };

test('a board with a short last page: its list shows once and full, an article tapped at once opens, and Back twice', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  const home = await homeSees(page);
  await watch(page);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(BOARD, SIZE), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${BOARD}"]`));
  await expectArticleList(page, BOARD, SIZE);
  const seen = (await listsSeen(page)).filter(l => l.title === BOARD);
  expect(seen.filter(l => l.above > BOUNDS.EDGE_SLACK_PX || l.below > BOUNDS.EDGE_SLACK_PX), 'frames with empty space').toEqual([]);
  expect(moved(seen), 'px the cards moved').toBeLessThanOrEqual(STILL);

  const id = (await articlesInView(page))[2];
  const left = await leaving(page);
  await openArticle(page, BOARD, id);
  await backToList(page, left, () => androidBack(page), { read: id });
  await quiet(page);

  await watchFor(page, 'home', homeTopBoardIs, { arg: home.boards[0], max: 10000 });
  await androidBack(page);
  expectBackShown(await watched(page, 'home'), 'Back shows the dashboard at once');
  expect((await homeSees(page)).boards).toEqual(home.boards);
  await quiet(page);
});
