// Journey: jump to an article's code while PTT answers slowly, or not at all.
//
// The reader opens a board from the home dashboard, scrolls back in its list,
// and from More types the code of an article on another board.
//
// What the reader must see (#446, #495; CONCEPTS.md "A failure stays on the
// page", "Every page change stacks"; docs/deep-link.md):
// - PTT needing 2 s for each answer: the list stays until the article shows,
//   and Back shows the list at once, as it was;
// - PTT saying nothing any more: the list stays as it was, with a message
//   that names the code; what PTT says later changes nothing;
// - pull-to-refresh, once PTT answers again, keeps the list, and the same code
//   opens its article within the article bound;
// - never PTT's native screen, nor a list the reader did not ask for.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, tapAt, readerSees, swipeList, listRests, androidBack, setSerial, holdFrom, releasePtt, articleListQuiet,
  watchFor, watched, quiet
} = require('../helpers/phone_ptt');
const { waitForSheetSettled } = require('../helpers/layout');
const { recordPages, pagesSeen, told, toldOnce, pullPage } = require('../helpers/page_journey');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { articleRowPattern, articleBodyText, expectArticleList, expectArticle, leaving, backToList } = require('./article_journeys');
const { readerHasRowMatching, pageShows } = require('./page_predicates');

const BOARD = 'Plain';
// Its list fits the screen, so a pull anywhere on it refreshes.
const SMALL = 'Small';
const SMALL_SIZE = 8;
const OTHER = 'Other';
const SIZE = 60;
const TARGET = 5;
const BOARDS = [BOARD, SMALL, OTHER];
const WORLD = { home: { favorites: BOARDS }, boards: { [BOARD]: { size: SIZE }, [SMALL]: { size: SMALL_SIZE }, [OTHER]: { size: SIZE } }, latency: LATENCY_MS };
const SLOW_MS = 2000;

const ARTICLE = `article ${OTHER} ${TARGET}`;

async function openFromHome(page, board, size) {
  await bootPhonePtt(page, WORLD);
  await quiet(page);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(board, size), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${board}"]`));
  await expectArticleList(page, board, size);
  await articleListQuiet(page);
  await quiet(page);
  await recordPages(page, { boards: BOARDS });
}
test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => window.__nativeGridGuard.hits.length), 'PTT\'s native screen never shows').toBe(0);
});

const codeOf = page => page.evaluate(({ board, id }) => {
  const { boardOf, aidOf } = window.__phonePtt;
  return aidOf(boardOf(board), boardOf(board).articles[id - 1]);
}, { board: OTHER, id: TARGET });

// More, then 跳至文章代碼, then the text and the sheet's button.
async function jump(page, code) {
  await tapAt(page, page.locator('#mobileToolbar [data-key="__more"]'));
  await page.locator('[data-key="__aidJump"]').tap();
  await waitForSheetSettled(page, 'aidJump');
  await page.locator('input[name="aidCode"]').fill(`${OTHER} #${code}`);
  await page.getByRole('button', { name: await page.evaluate(() => window.__i18n('aidJump_confirm')), exact: true }).tap();
}

const watchArticle = (page, max) => watchFor(page, 'article', pageShows, { arg: articleBodyText(TARGET), max });

test('PTT needing 2 s for each answer: the list stays until the article shows, and Back', async ({ page }) => {
  test.setTimeout(120000);
  await openFromHome(page, BOARD, SIZE);
  await swipeList(page, 260);
  await listRests(page);
  await quiet(page);
  const left = await leaving(page);
  await setSerial(page, SLOW_MS);
  await watchArticle(page, 60000);
  await jump(page, await codeOf(page));
  expect(await watched(page, 'article'), 'the article shows').toBeLessThan(60000);
  expect((await pagesSeen(page)).filter(p => p !== 'loading'), 'nothing else on the way').toEqual([`list ${BOARD}`, ARTICLE]);
  await setSerial(page, 0);
  await quiet(page);
  await backToList(page, left, androidBack);
  await quiet(page);
});

test('PTT silent on the way: the list as it was, with a message, a refresh, and the code again', async ({ page }) => {
  test.setTimeout(120000);
  await openFromHome(page, SMALL, SMALL_SIZE);
  const left = await readerSees(page);
  const code = await codeOf(page);
  await holdFrom(page, { surface: 'articleList' });
  await jump(page, code);
  const lost = await page.evaluate(code => window.__i18n('aidJump_unanswered').replace('{0}', `#${code}`), code);
  await toldOnce(page, new RegExp(lost.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  expect(await readerSees(page), 'the list as the reader left it').toMatchObject({ blank: false, rows: left.rows, title: SMALL });
  const messages = await told(page);
  await releasePtt(page);
  await quiet(page);
  expect(await pagesSeen(page), "PTT's late answer changes nothing").toEqual([`list ${SMALL}`]);
  expect(await told(page)).toEqual(messages);

  await pullPage(page);
  await articleListQuiet(page);
  await quiet(page);
  expect((await readerSees(page)).title, 'still that list').toBe(SMALL);
  await watchArticle(page, BOUNDS.ARTICLE_MS + 5000);
  await jump(page, code);
  await expectArticle(page, OTHER, TARGET);
  await quiet(page);
  expect((await pagesSeen(page)).filter(p => p !== 'loading')).toEqual([`list ${SMALL}`, ARTICLE]);
});
