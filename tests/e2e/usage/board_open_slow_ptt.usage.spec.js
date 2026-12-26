// Journey: open a board while PTT answers very slowly, or not at all.
//
// The reader taps a board on a 看板列表, or a 好讀我的最愛 button of the home
// dashboard. The board shows its notes first and then asks PTT's poll
// question, so PTT answers several times before its article list.
//
// What the reader must see (#446, #494; CONCEPTS.md "A loading page is for an
// expected result", "Every page change stacks"; docs/board-note-skip.md):
// - PTT needing 2 or 2.5 s for each answer: the loading page stays until the
//   article list shows, right after PTT sent it, and Back shows the page left at once;
// - PTT saying nothing any more: the page left is back, as it was, with a
//   message, never a screen of PTT's; what PTT says later changes nothing;
// - once PTT answers again, the same button (on a board list
//   pull-to-refresh) opens the board.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, readerSees, homeSees, boardCard, tapCardPart, tapAt, androidBack, pullToRefresh, setSerial, firstArrival, holdFrom, releasePtt, watchFor, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS: { BLANK_AFTER_ANSWER_MS } } = require('../helpers/reader_invariants');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { articleRowPattern, expectArticleList } = require('./article_journeys');
const { readerHasRowMatching } = require('./page_predicates');

const BOARD = 'Both';
const SIZE = 30;
const BOARDS = ['Plain', BOARD, 'Other'];
const SCREENS = { boardSize: SIZE, latency: LATENCY_MS, notes: [BOARD], polls: [BOARD], pollNotes: [BOARD] };
// On both sides of the 2 s after which the app asks PTT for its screen again:
// past it, PTT always owes two answers at once.
const SLOW_MS = [2000, 2500];
const LOST = /進入看板逾時|開不了看板|Could not open/;

const FROM = {
  'a 看板列表': {
    world: { kind: 'class', rows: BOARDS, ...SCREENS },
    sees: async page => (await readerSees(page)).rows,
    tap: page => tapCardPart(page, boardCard(page, BOARD), '.listCardBoard'),
    // The pull finds PTT inside the board and goes on opening it.
    again: page => pullToRefresh(page)
  },
  'the home dashboard': {
    world: { home: { favorites: BOARDS }, ...SCREENS },
    sees: async page => (await homeSees(page))?.boards,
    tap: page => tapAt(page, page.locator(`#homeDashboard [data-home-board="${BOARD}"]`)),
    again: page => FROM['the home dashboard'].tap(page)
  }
};

for (const [name, { world, sees, tap, again }] of Object.entries(FROM)) {
  const watchBoard = (page, max) => watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(BOARD, SIZE), max });

  for (const slowMs of SLOW_MS) test(`a board opened from ${name}, PTT needing ${slowMs / 1000} s for each answer: it loads until it shows, and Back`, async ({ page }) => {
    test.setTimeout(90000);
    await bootPhonePtt(page, world);
    await quiet(page);
    const left = await sees(page);
    await setSerial(page, slowMs);
    const from = await page.evaluate(() => performance.now());
    await watchBoard(page, 40000);
    await tap(page);
    // Its notes, two keys and the list: PTT's answers alone take this long.
    const ms = await expectArticleList(page, BOARD, SIZE, { within: 30000 });
    // The app asks for more of the list at once, so PTT owes an answer again and
    // the invariants cannot hold a late list against the app: timed here.
    const late = from + ms - await firstArrival(page, 'articleList');
    expect(late, "ms from PTT's article list to the reader seeing it").toBeLessThanOrEqual(BLANK_AFTER_ANSWER_MS);
    await quiet(page);
    await setSerial(page, 0);
    await androidBack(page);
    await quiet(page);
    expect(await sees(page), 'the page left').toEqual(left);
  });

  test(`a board opened from ${name}, PTT silent on the way: the page left with a message, and opening it again works`, async ({ page }) => {
    test.setTimeout(90000);
    await bootPhonePtt(page, world);
    await quiet(page);
    const left = await sees(page);
    await recordHints(page);
    await holdFrom(page, { surface: 'poll' });
    await tap(page);
    await expect.poll(async () => (await recordedHints(page)).filter(h => LOST.test(h)).length, { message: 'the reader is told', timeout: 20000 }).toBe(1);
    await expect.poll(() => sees(page), 'the page left').toEqual(left);
    await releasePtt(page);
    await quiet(page);
    expect(await sees(page), "PTT's late answer changes nothing").toEqual(left);

    await watchBoard(page, BOUNDS.OPEN_MS + 5000);
    await again(page);
    await expectArticleList(page, BOARD, SIZE);
    await quiet(page);
  });
}
