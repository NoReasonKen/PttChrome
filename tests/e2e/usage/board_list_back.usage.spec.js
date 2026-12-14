// Journey 2: Back from an article list to the board list it was opened from.
//
// The reader scrolls a board list to its middle, taps a board, sees its
// article list, then presses Android's Back. CONCEPTS.md "Every page change
// stacks": Back shows the page left at once, as the reader left it, without
// waiting for PTT and without a rebuild; the usage-journey draft, C3.
//
// Each test holds PTT's answers from the tap on Back until the board list is
// back on screen, so what the reader sees then cannot come from PTT. Then it
// lets PTT answer, and the list must stay as it was: the same rows at the
// same place, no row twice, no gap. The reader-visible invariants
// (helpers/reader_invariants.js) hold throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, bootPhonePtt, readerSees, shownRows, topRow, appBar, boardCard, cardWith, tapCard,
  swipeList, scrollTop, listRests, androidBack, holdPtt, releasePtt, heldAnswers, watchFor, watched,
  expectContiguous, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS, classList, chatGroup } = require('./journey');

const CLASS_ROWS = classList(260);
const CHAT_ROWS = chatGroup(90);

// Scroll the list down with two slow drags, so the reader is in its middle.
async function scrollToMiddle(page) {
  await swipeList(page, -400);
  await listRests(page);
  await swipeList(page, -400);
  await listRests(page);
  expect(await scrollTop(page), 'the list has moved off its first rows').toBeGreaterThan(300);
}

// The board in the middle of what the reader sees on the list.
async function boardInView(page) {
  const names = await page.locator(MAIN).first().evaluate(main => {
    const view = main.querySelector('.listBodyView');
    const r = view.getBoundingClientRect();
    return [...view.querySelectorAll(':scope > .listCard[data-list-board]')].filter(c => {
      const b = c.getBoundingClientRect();
      return b.top >= r.top && b.bottom <= r.bottom && !/[目錄Σ]/.test(c.textContent);
    }).map(c => c.getAttribute('data-list-board'));
  });
  expect(names.length, 'boards show on the list').toBeGreaterThan(2);
  return names[Math.floor(names.length / 2)];
}

// The reader taps `board` on the list they see: its article list slides in
// and shows the board's articles within the open bound, the App Bar naming
// the board.
async function openBoard(page, board) {
  await watchFor(page, 'articles', `(() => { const s = window.__readerSees(); return !s.blank && s.rows.some(r => r.includes(${JSON.stringify(`${board} topic`)})); })()`);
  await tapCard(page, boardCard(page, board));
  const ms = await watched(page, 'articles');
  expect(ms, `${board}'s articles show within ${BOUNDS.OPEN_MS} ms of the tap`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await listRests(page);
  expect((await appBar(page)).title, 'the App Bar names the board').toBe(board);
}

// The reader presses Back with PTT not answering: the board list shows
// again within the Back bound, the same rows at the same place, the App Bar
// as it was. Then PTT answers, and nothing moves.
async function backToList(page, left) {
  await holdPtt(page);
  await watchFor(page, 'back', `(() => { const s = window.__readerSees(); return !s.blank && s.rows.length > 0 && s.rows[0] === ${JSON.stringify(left.sees.rows[0])}; })()`);
  await androidBack(page);
  const ms = await watched(page, 'back');
  expect(ms, `Back shows the board list within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`).toBeLessThanOrEqual(BOUNDS.BACK_SHOWN_MS);
  const shown = await readerSees(page);
  expect(shown.rows, 'Back shows the rows the reader left').toEqual(left.sees.rows);
  // Back did reach PTT, whose answer is still held: the list came from the app.
  await expect.poll(() => heldAnswers(page), 'PTT\'s answer to Back is held').toBeGreaterThan(0);
  expect(shown.title, 'the App Bar is the board list\'s again').toBe(left.sees.title);

  await releasePtt(page);
  await listRests(page);
  expect(await heldAnswers(page)).toBe(0);
  const settled = await readerSees(page);
  expect(settled.rows, 'once PTT answers, the list shows the same rows').toEqual(left.sees.rows);
  expect(await topRow(page), 'at the same place').toEqual(left.top);
  const rows = await shownRows(page);
  expect(new Set(rows.map(r => r.name)).size, 'no row shows twice').toBe(rows.length);
  expectContiguous(rows);
}

// What the reader left: the rows they see and the top row's place.
const leaving = async page => ({ sees: await readerSees(page), top: await topRow(page) });

test('a class\'s 看板列表: Back from a board shows the list where the reader left it', async ({ page }) => {
  await bootPhonePtt(page, { kind: 'class', rows: CLASS_ROWS, latency: LATENCY_MS });
  await scrollToMiddle(page);
  const board = await boardInView(page);
  const left = await leaving(page);
  await openBoard(page, board);
  await backToList(page, left);
  await quiet(page);
});

test('a group board in a class\'s 看板列表: Back from a board shows the group, Back again the class', async ({ page }) => {
  await bootPhonePtt(page, { kind: 'class', rows: CLASS_ROWS, lists: { Chat: CHAT_ROWS }, latency: LATENCY_MS });
  // The class list, at its group board Chat.
  await expect(boardCard(page, 'Chat')).toBeVisible();
  const classLeft = await leaving(page);
  await watchFor(page, 'group', `(() => { const s = window.__readerSees(); return !s.blank && s.rows.some(r => r.includes('Chat001')); })()`);
  await tapCard(page, boardCard(page, 'Chat'));
  expect(await watched(page, 'group'), `the group shows its boards within ${BOUNDS.OPEN_MS} ms`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await listRests(page);

  // The group, scrolled to its middle: a board and Back.
  await scrollToMiddle(page);
  const board = await boardInView(page);
  const groupLeft = await leaving(page);
  await openBoard(page, board);
  await backToList(page, groupLeft);

  // Back again: the class list, where the reader left it.
  await backToList(page, classLeft);
  await quiet(page);
});

test('原生我的最愛 with a 目錄 folder: Back from a board shows the favorites where the reader left them', async ({ page }) => {
  const favorites = ['目錄:Reading', ...Array.from({ length: 79 }, (_, i) => `Fav${String(i + 1).padStart(3, '0')}`)];
  await bootPhonePtt(page, { kind: 'fav', rows: favorites, latency: LATENCY_MS });
  await expect(cardWith(page, 'Reading')).toBeVisible();
  await scrollToMiddle(page);
  const board = await boardInView(page);
  const left = await leaving(page);
  await openBoard(page, board);
  await backToList(page, left);
  await quiet(page);
});
