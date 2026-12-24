// Journey 9: enter a board from the home dashboard (好讀首頁), then Back.
//
// The reader is on the home dashboard, which shows 好讀我的最愛 (the
// dashboard's favorites block, one button per board, read from PTT's
// 原生我的最愛 the way it does on the phone). They enter a board two ways:
// by the dashboard's search (the toolbar's search, typing the board's name)
// and, after scrolling the dashboard, by tapping a 好讀我的最愛 button. Then
// they press Android's Back.
//
// What the reader must see (usage-journey draft, B1 and B2; CONCEPTS.md
// "Every page change stacks", "Easy reading is one switch", "A page changes
// only when the reader refreshes"):
// - the board's article list slides in over the dashboard and shows its
//   rows within the open bound;
// - Back shows the dashboard at once, without waiting for PTT, scrolled
//   where the reader left it, the same buttons; nothing moves once PTT
//   answers.
// Tapped while the dashboard reads 好讀我的最愛 (「更新中」, #472), a button or
// 開信箱 stops that read and opens its page; Back shows the buttons of before
// the read, without 「更新中」, until the reader asks for 更新.
// A link to an article opened from outside the app keeps the dashboard until
// the article shows (#464): the board's article list, which PTT passes on the
// way, never does.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, homeSees, tapAt, androidBack, holdPtt, releasePtt, heldAnswers, watchFor, watched, pttWhere, quiet, setFavorites, setLatency, pageSees
} = require('../helpers/phone_ptt');
const { watchPages, pagesSeen } = require('../helpers/painted_pages');
const { touchDrag } = require('../helpers/real_input');
const { waitScrollStable } = require('../helpers/layout');
const { openSearchField } = require('../helpers/search_sheet');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { articleRowPattern, expectArticleList } = require('./article_journeys');
const { readerHasRowMatching, homeTopBoardIs } = require('./page_predicates');

const FAVORITES = Array.from({ length: 40 }, (_, i) => `Fav${String(i + 1).padStart(2, '0')}`);
const WORLD = { home: { favorites: FAVORITES }, boardSize: 30, boards: { Found: { size: 2000 } }, latency: LATENCY_MS };

// Back from the board with PTT not answering: the dashboard shows within the
// Back bound as the reader left it; once PTT answers, nothing moves.
async function backHome(page, left) {
  await holdPtt(page);
  await watchFor(page, 'home', homeTopBoardIs, { arg: left.boards[0], max: 10000 });
  await androidBack(page);
  const ms = await watched(page, 'home');
  expectBackShown(ms, `Back shows the home dashboard within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`);
  const shown = await homeSees(page);
  expect(shown.boards, 'the 好讀我的最愛 buttons the reader left').toEqual(left.boards);
  expect(shown.firstOffset, 'scrolled where the reader left it').toBe(left.firstOffset);
  await expect.poll(() => heldAnswers(page), 'PTT\'s answer to Back is held').toBeGreaterThan(0);

  await releasePtt(page);
  await quiet(page);
  await expect.poll(() => pttWhere(page), 'PTT is back on the main menu').toMatchObject({ surface: 'menu' });
  const settled = await homeSees(page);
  expect(settled?.boards, 'once PTT answers, the same buttons').toEqual(left.boards);
  expect(settled.firstOffset, 'at the same place').toBe(left.firstOffset);
}

test('the dashboard\'s search: a board typed by name opens, and Back shows the dashboard at once', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  const left = await homeSees(page);
  expect(left.boards.length, '好讀我的最愛 shows').toBeGreaterThan(2);

  await openSearchField(page);
  await page.keyboard.type('Found');
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern('Found', 2000), max: BOUNDS.OPEN_MS + 5000 });
  await page.keyboard.press('Enter');
  await expectArticleList(page, 'Found', 2000);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: 'Found' });

  await backHome(page, left);
  await quiet(page);
});

test('a 好讀我的最愛 button, the dashboard scrolled: the board opens, and Back shows the dashboard where it was', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  // Scroll the dashboard down with a finger.
  const box = await page.locator('#homeDashboard').boundingBox();
  const x = box.x + box.width / 2;
  await touchDrag(page, { x, y: box.y + box.height - 60 }, { x, y: box.y + box.height - 360 }, 12);
  expect(await waitScrollStable(page, '#homeDashboard'), 'the dashboard scrolled').toBeGreaterThan(0);
  await quiet(page);
  const left = await homeSees(page);
  expect(left.boards[0], 'the dashboard has scrolled past its first buttons').not.toBe(FAVORITES[0]);
  const board = left.boards[Math.floor(left.boards.length / 2)];

  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(board, 30), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${board}"]`));
  await expectArticleList(page, board, 30);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board });

  await backHome(page, left);
  await quiet(page);
});

const UPDATING = /更新中|Updating/;
const status = page => page.locator('#homeDashboard [data-home-status]');
for (const [what, { button, at, row }] of Object.entries({
  'a 好讀我的最愛 button': { button: '[data-home-board="Fav02"]', at: { surface: 'articleList', board: 'Fav02' }, row: articleRowPattern('Fav02', 30) },
  '開信箱': { button: '[data-home-mail]', at: { surface: 'mailList' }, row: '.' }
}))
  test(`${what} during 「更新中」: its page opens, Back shows the dashboard as before, and 更新 reads again`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    const left = await homeSees(page);
    await setFavorites(page, ['Added', ...FAVORITES]);
    await tapAt(page, page.locator('#homeDashboard [data-home-refresh]'));
    await expect(status(page)).toHaveText(UPDATING);

    await watchFor(page, 'opened', readerHasRowMatching, { arg: row, max: BOUNDS.OPEN_MS + 5000 });
    await tapAt(page, page.locator(`#homeDashboard ${button}`));
    // The read's way back to PTT's main menu comes before the open's own keys.
    expect(await watched(page, 'opened'), `the page shows within ${BOUNDS.OPEN_MS} ms`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
    await quiet(page);
    expect(await pttWhere(page)).toMatchObject(at);

    await backHome(page, left);
    await expect(status(page)).not.toHaveText(UPDATING);
    await quiet(page);
    expect((await homeSees(page)).boards, 'nothing reads again by itself').toEqual(left.boards);

    await tapAt(page, page.locator('#homeDashboard [data-home-refresh]'));
    await expect(page.locator('#homeDashboard [data-home-board="Added"]')).toBeVisible();
    await quiet(page);
  });

test('a link to an article, PTT slow: the dashboard shows until the article does', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await setLatency(page, 1000);
  const aid = await page.evaluate(() => {
    const p = window.__phonePtt;
    return p.aidOf(p.boardOf('Fav02'), p.boardOf('Fav02').articles[6]);
  });
  await watchPages(page);
  await page.evaluate(hash => { window.location.hash = hash; }, `#Fav02/${aid}`);
  await expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 20000 }).toBe('article');
  await quiet(page);
  expect(await pageSees(page)).toContain('Body of article 7 by');
  expect((await pagesSeen(page)).filter(p => !['home', 'loading', 'article'].includes(p)), 'no other page on the way').toEqual([]);
});
