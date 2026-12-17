// Journey: read search results, follow an article code, come back and read on.
//
// The reader searches a board's article list by title, opens a result
// (article A), taps an article code in A's comments to read the article it
// names (B, another result), goes back to A with the right swipe, and pulls
// past A's next-article card to read the next result; then goes back to the
// results. The code jump takes PTT through the board's full list (it leaves
// the results), and comes back to A by its code there.
//
// What the reader must see (CONCEPTS.md "Every page change stacks", "A page
// changes only when the reader refreshes"; docs/next-article.md "No card on
// an article reached by its code", "The next article comes from the list the
// reader saw", "Switching uses native keys and opens the row on the card"):
// - the results within the open bound, only the articles whose title holds
//   the words;
// - A, then B, each within the article bound, the App Bar naming it;
// - no next-article card on B: it was reached by its code, not from a list;
// - Back from B shows A within the Back bound, PTT not answering, and A's
//   card offers the result after A;
// - the pull past the card opens that result within the article bound, its
//   body shown, with no error notice (no hold, no "failed");
// - Back from it shows the results within the Back bound, PTT not
//   answering, the rows the reader left; once PTT answers, it shows the
//   same results and nothing moves.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, bootPhonePtt, cardWith, tapCardPart, tapAt, swipeBack, androidBack, holdPtt, releasePtt, heldAnswers,
  watchFor, watched, readerSees, pageSees, appBar, listRests, quiet
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { readingRect } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { articleTitle, articleBodyText, expectArticle } = require('./article_journeys');
const { pageShows } = require('./page_predicates');

const BOARD = 'Topics';
// "topic 2" matches articles 2 and 20 to 29: eleven results, numbered 1 to
// 11 by the results themselves.
const WORDS = 'topic 2';
const RESULTS = [2, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29];
const A = 24;
const B = 27;
const NEXT = 25;
const WORLD = {
  board: BOARD,
  boards: { [BOARD]: { size: 30, comments: { [A]: [`推 bob: 同一系列的下一段在這 {aid:${B}}`] } } },
  latency: LATENCY_MS
};

const topicOf = row => Number(/topic (\d+)/.exec(row)?.[1]);
// In the page: the reader sees the results, every row one of them, in
// their order, down to the last (the results open at their end, PTT's cursor
// on the last, read.c#select_read).
const resultsShow = all => {
  const s = window.__readerSees();
  const ids = s.rows.map(r => Number(/topic (\d+)/.exec(r)?.[1]));
  return !s.blank && ids.length >= 4 && ids.at(-1) === all.at(-1) && JSON.stringify(ids) === JSON.stringify(all.slice(-ids.length));
};

// Every error notice the reader sees from now on (the status hint at the
// bottom, shown at its error level).
const watchErrors = page => page.evaluate(() => {
  window.__errorsSeen = [];
  const note = () => {
    const el = document.querySelector('.ListHint');
    if (el && el.dataset.level === 'error' && el.style.opacity === '1' && !window.__errorsSeen.includes(el.textContent))
      window.__errorsSeen.push(el.textContent);
  };
  new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
});
const errorsSeen = page => page.evaluate(() => window.__errorsSeen);

const card = page => page.locator('#nextArticleCard');

test('search results: an article code followed from a result and back, then the next result read on, and Back to the results', async ({ page }) => {
  await bootPhonePtt(page, WORLD);

  // Title search from the toolbar's search sheet.
  await tapAt(page, page.locator('#mobileToolbar [data-key="__search"]'));
  const sheet = page.locator('[data-sheet="search"]');
  await expect(sheet).toBeVisible();
  // The sheet slides up: a finger taps its controls once they stand still
  // (Playwright's tap waits for that, then taps with the touchscreen).
  await sheet.locator('.searchKindItem:has(input[value="title"]) label').tap();
  await sheet.locator('input[name="searchKeyword"]').fill(WORDS);
  await watchFor(page, 'results', resultsShow, { arg: RESULTS, max: BOUNDS.OPEN_MS + 5000 });
  await sheet.getByRole('button', { name: await page.evaluate(() => window.__i18n('searchModal_confirm')), exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  const resultsMs = await watched(page, 'results');
  expect(resultsMs, `the results show within ${BOUNDS.OPEN_MS} ms of the search`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await listRests(page);
  await quiet(page);
  const results = await readerSees(page);

  // A, opened from the results.
  await watchFor(page, 'article', pageShows, { arg: articleBodyText(A), max: BOUNDS.ARTICLE_MS + 5000 });
  await tapCardPart(page, cardWith(page, articleTitle(BOARD, A)), '.listCardTitleText');
  await expectArticle(page, BOARD, A);
  await quiet(page);
  await expect(card(page), 'A, opened from the results, offers the result after it').toContainText(articleTitle(BOARD, NEXT));

  // B, by the article code in A's comments.
  const code = page.locator(`${MAIN} a.aidLink`);
  await expect(code, 'A\'s comment shows the article code as a link').toHaveCount(1);
  await watchFor(page, 'article', pageShows, { arg: articleBodyText(B), max: BOUNDS.ARTICLE_MS + 5000 });
  await tapAt(page, code);
  await expectArticle(page, BOARD, B);
  await quiet(page);
  expect(await pageSees(page), 'B shows its body').toContain(`Body of article ${B} by`);
  await expect(card(page), 'B was reached by its code: no next-article card').toBeHidden();

  // Back to A with the right swipe, PTT not answering.
  await holdPtt(page);
  await watchFor(page, 'back', pageShows, { arg: articleBodyText(A), max: 10000 });
  await swipeBack(page);
  const backMs = await watched(page, 'back');
  expect(backMs, `A shows within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`).toBeLessThanOrEqual(BOUNDS.BACK_SHOWN_MS);
  expect((await appBar(page)).title, 'the App Bar names A again').toContain(articleTitle(BOARD, A));
  await expect.poll(() => heldAnswers(page), 'PTT\'s answer to Back is held').toBeGreaterThan(0);
  await releasePtt(page);
  await quiet(page);
  await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id), 'PTT follows back to A').toBe(A);
  expect(await pageSees(page), 'once PTT answers, A still').toContain(`Body of article ${A} by`);
  await expect(card(page), 'A\'s card offers the result after it again').toContainText(articleTitle(BOARD, NEXT));

  // Pull up past the card at A's end: the next result opens.
  await watchErrors(page);
  const reading = await readingRect(page, MAIN);
  const x = reading.left + reading.width / 2;
  const from = reading.top + reading.height - 20;
  await watchFor(page, 'article', pageShows, { arg: articleBodyText(NEXT), max: BOUNDS.ARTICLE_MS + 5000 });
  await touchDrag(page, { x, y: from }, { x, y: from - 260 });
  await expectArticle(page, BOARD, NEXT);
  await quiet(page);
  expect(await pageSees(page), 'the next result shows its body').toContain(`Body of article ${NEXT} by`);
  expect(await errorsSeen(page), 'no error notice: the article was not held').toEqual([]);
  await expect(card(page), 'and offers the result after it').toContainText(articleTitle(BOARD, NEXT + 1));

  // Back to the results, PTT not answering: the rows the reader left.
  await holdPtt(page);
  await watchFor(page, 'back', resultsShow, { arg: RESULTS, max: 10000 });
  await androidBack(page);
  const resultsBackMs = await watched(page, 'back');
  expect(resultsBackMs, `the results show within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`).toBeLessThanOrEqual(BOUNDS.BACK_SHOWN_MS);
  const shown = await readerSees(page);
  expect(shown.rows.map(topicOf), 'the results the reader left').toEqual(results.rows.map(topicOf));
  expect(shown.title, 'the App Bar is the results\' again').toBe(results.title);
  await expect.poll(() => heldAnswers(page), 'PTT\'s answer to Back is held').toBeGreaterThan(0);
  await releasePtt(page);
  await listRests(page);
  await quiet(page);
  const settled = await readerSees(page);
  expect(settled.rows.map(topicOf), 'once PTT answers, the same results').toEqual(results.rows.map(topicOf));
  expect(await page.evaluate(() => window.__phonePtt.rows()), 'PTT shows the results too').toEqual(RESULTS);
  expect(await errorsSeen(page), 'no error notice on the way back').toEqual([]);
});
