// Journey: come back to an article and use what is in it at once, PTT slow.
//
// The reader opens article A from its board's list and taps an article code
// in A's comments (article B). Back shows A again while PTT has not answered.
// They tap A's picture, look at it, close it with Back, and tap the other
// article code (article C). PTT answers, C opens, and Back returns to A.
//
// What the reader must see (#471; CONCEPTS.md "PTT catching up never blocks
// the reader's input", "Every page change stacks"; docs/article-swipe-drawer-spec.md
// "Local reactions on a revealed page never wait for PTT"):
// - A within the Back bound, PTT not answering;
// - the picture in the viewer before PTT answers, and A as it was after it;
// - C once PTT has answered, with no notice that anything failed;
// - A again within the Back bound on Back from C.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, ANY_LAYER, bootPhonePtt, tapCardPart, cardWith, tapAt, androidBack, holdPtt, releasePtt, heldAnswers, stopLimits, stopHandoffLimit,
  watchFor, watched, pageSees, pttWhere, quiet
} = require('../helpers/phone_ptt');
const { VIEWER, VIEWER_IMAGE } = require('../helpers/image_viewer');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const ptt = require('../helpers/ptt');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { articleTitle, articleBodyText, expectArticle } = require('./article_journeys');
const { pageShows } = require('./page_predicates');

const BOARD = 'Topics';
const A = 25;
const B = 27;
const C = 28;
const PICTURE = 'https://i.urusai.cc/viewer-one.png';
const WORLD = {
  board: BOARD,
  boards: { [BOARD]: { size: 30, comments: { [A]: [`推 bob: {aid:${B}}`, `推 bob: {aid:${C}}`, `推 bob: ${PICTURE}`] } } },
  latency: LATENCY_MS
};
// Notices of an action refused, dropped or failed.
const FAILED = /處理中|尚未就緒|was not ready|沒有跟著|did not follow|逾時|失敗|找不到/;
const codes = (page, root) => page.locator(`${root} a.aidLink`);

async function backShowsA(page, what) {
  await watchFor(page, 'back', pageShows, { arg: articleBodyText(A), max: 10000 });
  await androidBack(page);
  expectBackShown(await watched(page, 'back'), `${what} shows A within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`);
}

test('an article Back shows again: its picture opens before PTT answers, and the code tapped next opens its article', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await ptt.applyPrefs(page, { enablePicPreview: true });
  await watchFor(page, 'article', pageShows, { arg: articleBodyText(A), max: BOUNDS.ARTICLE_MS + 5000 });
  await tapCardPart(page, cardWith(page, articleTitle(BOARD, A)), '.listCardTitleText');
  await expectArticle(page, BOARD, A);
  await quiet(page);

  await watchFor(page, 'article', pageShows, { arg: articleBodyText(B), max: BOUNDS.ARTICLE_MS + 5000 });
  await tapAt(page, codes(page, MAIN).nth(0));
  await expectArticle(page, BOARD, B);
  await quiet(page);
  await recordHints(page);

  // Back, PTT silent for as long as the reader looks around.
  await stopLimits(page);
  await stopHandoffLimit(page);
  await holdPtt(page);
  await backShowsA(page, 'Back');
  await expect.poll(() => heldAnswers(page), 'PTT\'s answer to Back is held').toBeGreaterThan(0);

  const picture = page.locator(`${ANY_LAYER} img.hyperLinkPreview`).first();
  await expect.poll(() => picture.evaluate(img => img.naturalWidth), 'A\'s picture is drawn').toBeGreaterThan(0);
  await tapAt(page, picture);
  await expect(page.locator(VIEWER_IMAGE), 'the picture opens in the viewer').toHaveAttribute('src', PICTURE);
  await androidBack(page);
  await expect(page.locator(VIEWER)).toHaveCount(0);
  expect(await pageSees(page), 'A as before').toContain(articleBodyText(A));

  await tapAt(page, codes(page, ANY_LAYER).nth(1));
  await releasePtt(page);
  await expect.poll(() => pageSees(page), { message: 'C opens once PTT has answered', timeout: 15000 }).toContain(articleBodyText(C));
  await quiet(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'article', board: BOARD });
  expect((await recordedHints(page)).filter(hint => FAILED.test(hint)), 'nothing said to have failed').toEqual([]);

  await holdPtt(page);
  await backShowsA(page, 'Back from C');
  await releasePtt(page);
  await quiet(page);
  expect(await pageSees(page), 'once PTT answers, A still').toContain(articleBodyText(A));
});
