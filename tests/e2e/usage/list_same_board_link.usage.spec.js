// Journey: while a board's article list shows, a link in another app opens an
// older article of the same board; read it and go back.
//
// The reader has PttChrome on board A's article list, switches to another app
// (a browser, a chat), taps a ptt.cc link to an article of A, and PttChrome
// comes back to the front.
//
// What the reader must see (#478; CONCEPTS.md "Every page change stacks";
// docs/easy-reading-list.md):
// - the article the link names, within the article bound;
// - A's name on the App Bar until the article's title takes its place;
// - Back shows A's list within the Back bound, PTT not answering: the rows,
//   the place and the unread marks it had; once PTT answers, nothing moves.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const { bootPhonePtt, tapAt, swipeList, listRests, watchFor, quiet } = require('../helpers/phone_ptt');
const { recordBars, expectBarsPassTo } = require('../helpers/page_bars');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { articleRowPattern, articleBodyText, articleTitle, expectArticleList, expectArticle, leaving, backToList } = require('./article_journeys');
const { readerHasRowMatching, pageShows } = require('./page_predicates');

const BOARD = 'Topics';
const NEWEST = 60;
const OLDER = 7;
const WORLD = { home: { favorites: [BOARD, 'Other'] }, boardSize: NEWEST, latency: LATENCY_MS };

// The app shell hands the link over by replacing the page's fragment
// (DeepLink.hashNavigationJs), and the system Back through pttHostBack.
const linkFromAnotherApp = (page, board, id) => page.evaluate(([board, id]) => {
  const p = window.__phonePtt;
  const code = p.aidOf(p.boardOf(board), p.boardOf(board).articles.find(a => a.id === id));
  window.location.replace(`#${board}/${code}`);
}, [board, id]);
const systemBack = async page => expect(await page.evaluate(() => window.pttHostBack()), 'the page takes the system Back').toBe(true);

test('a link to an older article of the board whose list shows, then Back: the list as it was', async ({ page }) => {
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await bootPhonePtt(page, WORLD);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(BOARD, NEWEST), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${BOARD}"]`));
  await expectArticleList(page, BOARD, NEWEST);
  await swipeList(page, 260);
  await listRests(page);
  const left = await leaving(page);
  expect(left.sees.rows.some(r => / \+\d{1,2}\/\d{2}$/.test(r)), 'unread articles show').toBe(true);

  await watchFor(page, 'article', pageShows, { arg: articleBodyText(OLDER), max: BOUNDS.ARTICLE_MS + 5000 });
  await recordBars(page);
  await linkFromAnotherApp(page, BOARD, OLDER);
  await expectArticle(page, BOARD, OLDER);
  await expectBarsPassTo(page, articleTitle(BOARD, OLDER), 'from the link to its article');
  await quiet(page);
  await backToList(page, left, systemBack);
  await quiet(page);
});
