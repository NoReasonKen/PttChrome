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
// "Every page change stacks", "Easy reading is one switch"):
// - the board's article list slides in over the dashboard and shows its
//   rows within the open bound;
// - Back shows the dashboard at once, without waiting for PTT, scrolled
//   where the reader left it, the same buttons; nothing moves once PTT
//   answers.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, homeSees, tapAt, androidBack, holdPtt, releasePtt, heldAnswers, watchFor, watched, pttWhere, quiet
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { waitScrollStable, waitRectStable } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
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
  expect(ms, `Back shows the home dashboard within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`).toBeLessThanOrEqual(BOUNDS.BACK_SHOWN_MS);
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

  await tapAt(page, page.locator('[data-key="__search"]'));
  const input = page.locator('input[name="searchKeyword"]');
  // The search sheet slides up; the reader taps its field once it is there.
  await input.waitFor();
  await waitRectStable(page, 'input[name="searchKeyword"]');
  await tapAt(page, input);
  await expect(input).toBeFocused();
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
