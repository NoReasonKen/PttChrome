// Journey: scroll up a large board's article list while PTT answers slowly.
//
// PTT takes 350 ms to answer (a poor mobile connection). On a board list the
// reader opens a large board and scrolls up, again and again, through several
// pages of older articles, reads the newest ones again, and goes Back.
//
// What the reader must see (CONCEPTS.md "Every page change stacks";
// docs/easy-reading-list.md, the prefetch and its ends):
// - the board opens at its newest article, within the open bound;
// - every scroll up goes on to older articles: the list does not end before
//   the board's first article, and holds every number once, in order;
// - scrolled back down, the newest article is still the last one;
// - Back shows the board list again within the Back bound.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, boardCard, swipeList, listRests, scrollToEnd, topRow, shownRows, expectContiguous, quiet
} = require('../helpers/phone_ptt');
const { openBoard, leaving } = require('./article_journeys');
const { backTo } = require('./board_journeys');

const SLOW_MS = 350;
const BOARD = 'Large';
const SIZE = 3000;
const PAGES = 5;
const PAGE_ROWS = 20;

test('slow PTT: older articles keep coming as the reader scrolls up a large board', async ({ page }) => {
  test.setTimeout(120000);
  await bootPhonePtt(page, { rows: [BOARD, 'Other'], boards: { [BOARD]: { size: SIZE } }, latency: SLOW_MS });
  const left = await leaving(page);
  await openBoard(page, boardCard(page, BOARD), BOARD, SIZE);

  for (let i = 1; i <= PAGES; i++) {
    const until = SIZE - i * PAGE_ROWS;
    await expect.poll(async () => {
      await swipeList(page, 500);
      await listRests(page);
      return Number((await topRow(page)).num);
    }, { message: `scrolling up reaches article ${until}`, timeout: 20000 }).toBeLessThan(until);
    expectContiguous(await shownRows(page));
  }

  await scrollToEnd(page);
  expect((await shownRows(page)).at(-1).num, 'the newest article is still the last').toBe(String(SIZE));
  await quiet(page);
  await backTo(page, left, 'the board list');
  await quiet(page);
});
