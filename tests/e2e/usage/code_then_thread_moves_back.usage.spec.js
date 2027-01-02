// Journey: follow an article code, read on through that thread, and go back out (#587).
//
// The reader has opened an article from a board's list and taps a code in its
// comments. In the article it opens they swipe to the right drawer and tap 「同主題
// 下篇」 twice, the second time with nothing later in the thread, and go back twice:
// by the return button under the App Bar, then by the system's Back.
//
// What the reader must see:
// - each article shows in place of the one before, with no next-article card at its
//   end: the card belongs to the list an article was opened from;
// - the return button shows on each of them, also once nothing later is left, and on
//   no other article;
// - with nothing later the article stays and a message says so;
// - the button, as Back does, shows the article the code was tapped in, before PTT
//   answers, at the line it was left at, its own next-article card at its end;
// - Back again shows the list at once, where it was, and a tap on a row there opens
//   that article.
const { test, expect } = require('./fixtures');
const {
  MAIN, bootPhonePtt, swipeList, listRests, androidBack, holdPtt, releasePtt, heldAnswers, tapAt, watchFor, watched, quiet
} = require('../helpers/phone_ptt');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { openArticle, articleBodyText, articlesInView, leaving, backToList, articleTitle } = require('./article_journeys');
const { pageShows } = require('./page_predicates');
const { expectBackShown } = require('./back_shown');
const { reviewShot } = require('../helpers/shots');

const BOARD = 'Large';
const thread = { 21: '[問題] Trip', 26: 'Re: [問題] Trip' };
const WORLD = {
  board: BOARD, latency: LATENCY_MS, boards: { [BOARD]: { size: 300 }, Other: { size: 60, titles: thread } }
};
const card = page => page.locator('#nextArticleCard');
const returnButton = page => page.locator('#aidBackButton');

async function nextInThread(page) {
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="]"]').tap();
}

test('a code, the next articles of its thread, Back to the article, Back to the list, a row opened', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await swipeList(page, 500);
  await listRests(page);
  const ids = await articlesInView(page);
  const mid = Math.floor(ids.length / 2);
  const opened = ids[mid];
  const other = ids[mid - 2];
  await page.evaluate(id => {
    window.__phonePtt.boardOf('Large').comments[id] = ['this one {aid:21@Other}'];
  }, opened);
  const left = await leaving(page);
  await openArticle(page, BOARD, opened, '.listCardTitleText');
  await quiet(page);
  await expect(card(page)).toContainText(articleTitle(BOARD, opened + 1));
  await expect(returnButton(page)).toBeHidden();
  await recordHints(page);

  // The code, then the next article of its thread.
  await watchFor(page, 'code', pageShows, { arg: articleBodyText(21), max: 20000 });
  await tapAt(page, page.locator(`${MAIN} a.aidLink`));
  expect(await watched(page, 'code'), 'the article the code names shows').toBeLessThan(20000);
  await quiet(page);
  await expect(card(page)).toBeHidden();
  await expect(returnButton(page)).toBeVisible();
  await watchFor(page, 'next', pageShows, { arg: articleBodyText(26), max: BOUNDS.ARTICLE_MS + 5000 });
  await nextInThread(page);
  expect(await watched(page, 'next'), 'the next article of the thread').toBeLessThanOrEqual(BOUNDS.ARTICLE_MS);
  await quiet(page);
  await expect(card(page)).toBeHidden();
  await expect(returnButton(page)).toBeVisible();

  // Nothing later: it stays, and the reader is told.
  await nextInThread(page);
  await expect.poll(async () => (await recordedHints(page)).at(-1)).toBe(await page.evaluate(() => window.__i18n('threadJump_noLater')));
  await quiet(page);
  expect(await page.evaluate(() => window.__pageSees())).toContain(articleBodyText(26));
  await expect(returnButton(page)).toBeVisible();
  await reviewShot(page, 'thread-no-later');

  // The return button, PTT not answering: the article the code was tapped in.
  await holdPtt(page);
  await watchFor(page, 'article-back', pageShows, { arg: articleBodyText(opened), max: 10000 });
  await returnButton(page).tap();
  expectBackShown(await watched(page, 'article-back'), 'the article the code was tapped in shows at once');
  await expect(returnButton(page)).toBeHidden();
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await releasePtt(page);
  await quiet(page);
  await expect(card(page)).toContainText(articleTitle(BOARD, opened + 1));

  // Back again: the list, and another row.
  await backToList(page, left, androidBack, { read: opened });
  await openArticle(page, BOARD, other, '.listCardTitleText');
});
