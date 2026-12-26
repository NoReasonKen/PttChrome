// Journey: jump to an article code the board does not have, from a board's
// article list and from an article, on a board whose last page holds only its
// ★ rows (置底文).
//
// The reader opens a board from the home dashboard, reads on to the end of
// its list and scrolls back a little. From More they jump to an article code
// typed alone, with the board's name before it (`Board #code`), or on another
// board; PTT no longer has the article. They tap an article of the list right
// away and go back. Another time they make the jump from a ★ article. They also
// enter such a board where PTT kept their place among its ★ rows.
//
// What the reader must see (#461, #481; CONCEPTS.md "A failure stays on the
// page", "Every page change stacks"; docs/easy-reading-list.md invariant 17):
// - the notice that the article is not there, naming its code, over the page
//   the jump was made from: the list with the rows, place and unread marks it
//   had, or the article;
// - the list takes a tap as soon as the notice shows, and the article tapped
//   opens within the article bound;
// - Back shows the list within the Back bound, PTT not answering;
// - the board entered shows its newest articles within the open bound, though
//   PTT shows its ★ rows only;
// - the page's own App Bar title and toolbar entries all the way, never a
//   title of PTT's screens in between (docs/mobile.md);
// - never PTT's native screen.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, ANY_LAYER, bootPhonePtt, tapAt, tapCardPart, cardWith, readerSees, pageSees, topRow, appBar, swipeList, listRests, scrollToEnd,
  androidBack, watchFor, watched, quiet
} = require('../helpers/phone_ptt');
const { recordBars, expectBarsKept } = require('../helpers/page_bars');
const { waitForSheetSettled } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { articleRowPattern, articleBodyText, expectArticleList, expectArticle, openArticle, leaving, backToList } = require('./article_journeys');
const { readerHasRowMatching, hintSays, pageShows } = require('./page_predicates');

const BOARD = 'Large';
const OTHER = 'Other';
const KEPT = 'Kept';
const STARS = ['[公告] rules', '[公告] index', '[公告] contact'];
const WORLD = {
  home: { favorites: [BOARD, OTHER, KEPT] },
  // Five full pages of articles: the ★ rows stand alone on the last one.
  // In Kept, PTT's cursor was left on the first ★ row.
  boards: { [BOARD]: { pages: 5, pinned: STARS }, [KEPT]: { pages: 5, pinned: STARS, kept: 1 } },
  latency: LATENCY_MS
};
// What the reader types for a code the board named `on` does not have.
const JUMPS = [
  { name: 'the code alone', on: BOARD, typed: code => `#${code}` },
  { name: 'the board\'s name and the code', on: BOARD, typed: code => `${BOARD} #${code}` },
  { name: 'another board\'s name and the code', on: OTHER, typed: code => `${OTHER} #${code}` }
];

// The code of one of `board`'s articles with its last letter changed.
const missingCode = (page, board) => page.evaluate(board => {
  const p = window.__phonePtt;
  const code = p.aidOf(p.boardOf(board), p.boardOf(board).articles[6]);
  return code.slice(0, 7) + (code[7] === 'A' ? 'B' : 'A');
}, board);

// The notice, in the app's language for a jump on the same board; the hint
// shown while PTT searches names the code too, so the whole text is awaited.
const notFound = (page, on, code, key) => (on === BOARD
  ? page.evaluate(({ key, code }) => window.__i18n(key).replace('{0}', `#${code}`), { key, code })
  : `找不到文章 #${code}`);

test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => window.__nativeGridGuard.hits.length), 'PTT\'s native screen never shows').toBe(0);
});

// The board opens from the home dashboard, at its newest article.
async function openFromHome(page, board) {
  await bootPhonePtt(page, WORLD);
  const newest = await page.evaluate(board => window.__phonePtt.boardOf(board).articles.length, board);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(board, newest), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${board}"]`));
  await expectArticleList(page, board, newest);
  return newest;
}

async function openAndReadToEnd(page) {
  await openFromHome(page, BOARD);
  await scrollToEnd(page);
  expect((await readerSees(page)).rows.at(-1), 'the list ends with its ★ rows').toContain(STARS.at(-1));
}

// More, then 跳至文章代碼, then the text and the sheet's button.
async function jumpByCode(page, text) {
  await recordBars(page);
  await tapAt(page, page.locator('#mobileToolbar [data-key="__more"]'));
  await page.locator('[data-key="__aidJump"]').tap();
  await waitForSheetSettled(page, 'aidJump');
  const input = page.locator('input[name="aidCode"]');
  await input.fill(text);
  await page.getByRole('button', { name: await page.evaluate(() => window.__i18n('aidJump_confirm')), exact: true }).tap();
}

for (const { name, on, typed } of JUMPS) {
  test(`${name}, from the list: the notice over the list as it was, a tap right away opens its article, and Back`, async ({ page }) => {
    await openAndReadToEnd(page);
    await swipeList(page, 260);
    await listRests(page);
    const left = await leaving(page);
    expect(left.sees.rows.some(r => / \+\d{1,2}\/\d{2}$/.test(r)), 'unread articles show').toBe(true);

    const code = await missingCode(page, on);
    await watchFor(page, 'notice', hintSays, { arg: await notFound(page, on, code, 'aidJump_notFound') });
    await jumpByCode(page, typed(code));
    expect(await watched(page, 'notice'), 'the notice names the code').toBeLessThan(Infinity);
    expect(await readerSees(page), 'the list as the reader left it').toMatchObject({ blank: false, rows: left.sees.rows, title: BOARD });
    await expectBarsKept(page, 'from the jump to the notice');
    const onLayer = await page.locator(ANY_LAYER).count() > 0;
    expect(await topRow(page, onLayer ? ANY_LAYER : MAIN), 'at the same place').toEqual(left.top);

    // A row in the middle of the screen, tapped without waiting for PTT.
    const ids = left.sees.rows.map(r => Number(/topic (\d+)/.exec(r)?.[1])).filter(Boolean);
    const id = ids[Math.floor(ids.length / 2)];
    await watchFor(page, 'article', pageShows, { arg: articleBodyText(id), max: BOUNDS.ARTICLE_MS + 5000 });
    const row = page.locator(`${onLayer ? ANY_LAYER : MAIN} .listCard`).filter({ hasText: new RegExp(`topic ${id}(?!\\d)`) }).first();
    await tapCardPart(page, row, '.listCardTitleText');
    await expectArticle(page, BOARD, id);
    await quiet(page);
    await backToList(page, left, androidBack, { read: id });
    await quiet(page);
  });

  test(`${name}, from a ★ article: the notice over the article, and Back shows the list as it was`, async ({ page }) => {
    await openAndReadToEnd(page);
    const left = await leaving(page);
    const star = await page.evaluate(board => window.__phonePtt.boardOf(board).pinned[0].id, BOARD);
    await watchFor(page, 'article', pageShows, { arg: articleBodyText(star), max: BOUNDS.ARTICLE_MS + 5000 });
    await tapCardPart(page, cardWith(page, STARS[0]), '.listCardTitleText');
    expect(await watched(page, 'article'), `the ★ article shows within ${BOUNDS.ARTICLE_MS} ms`).toBeLessThanOrEqual(BOUNDS.ARTICLE_MS);
    await quiet(page);
    const title = (await appBar(page)).title;

    const code = await missingCode(page, on);
    await watchFor(page, 'notice', hintSays, { arg: await notFound(page, on, code, 'aidJump_notFoundArticle') });
    await jumpByCode(page, typed(code));
    expect(await watched(page, 'notice'), 'the notice names the code').toBeLessThan(Infinity);
    expect(await pageSees(page), 'the article stays').toContain(articleBodyText(star));
    await quiet(page);
    expect(await pageSees(page), 'and still once PTT is back on it').toContain(articleBodyText(star));
    expect((await appBar(page)).title, 'under its own title').toBe(title);
    await expectBarsKept(page, 'from the jump until PTT is back on the article');

    // The ★ article is read now; every other row is as it was.
    const rows = left.sees.rows.map(r => (r.includes(STARS[0]) ? r.replace(/ \+(?=\d{1,2}\/\d{2}$)/, ' ') : r));
    await backToList(page, { ...left, sees: { ...left.sees, rows } }, androidBack);
    await quiet(page);
  });
}

test('a board entered on its page of ★ rows: its newest articles, one opened, and Back', async ({ page }) => {
  const newest = await openFromHome(page, KEPT);
  const left = await leaving(page);
  await openArticle(page, KEPT, newest, '.listCardTitleText');
  await quiet(page);
  await backToList(page, left, androidBack, { read: newest });
  await quiet(page);
});
