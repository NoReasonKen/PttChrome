// Switch board from an article list, then search the new board at once (#592).
//
// The reader opens a board from the home dashboard, takes 更多 > 跳至看板…,
// types another board's name and submits. As soon as its list shows they open
// 搜尋, type a title and submit. They press Android's Back, then open
// 跳至看板… again.
//
// What the reader must see:
// - the other board's article list, then the search's results (docs/article-search.md);
// - Back shows that list at once, as it was left, without waiting for PTT
//   (CONCEPTS.md "Every page change stacks");
// - the board sheet opens again with PTT's completion: the boards matching what
//   is typed, and 取消 leaves the list as it was (docs/article-search.md).
// Back is not pressed past the switched board's list (#573).
//
// Known bug, no issue yet: a list left by a search shows its selected row as
// read once PTT answers the Back, though nothing was opened (stack_list_page.js
// readRows). The journeys set that one mark aside and require it; the last test
// isolates it.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, tapAt, quiet, readerSees, topRow, setLatency, watchFor, androidBack, releasePtt
} = require('../helpers/phone_ptt');
const { openSearchField } = require('../helpers/search_sheet');
const { waitForSheetSettled } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { articleRowPattern, expectArticleList, rowIs, leaving, backToList } = require('./article_journeys');
const { readerHasRowMatching } = require('./page_predicates');

const SIZE = 60;
const WORLD = {
  home: { favorites: ['Plain', 'Other'] }, boards: { Plain: { size: SIZE }, Other: { size: SIZE } }, latency: LATENCY_MS
};
// The board jump and its completion take several answers one after another.
const SLOW_MS = 1000;
const SLOW_WITHIN = 15000;

// `rows` with the unread mark of article `id` of `board` gone.
const shownRead = (rows, board, id) =>
  rows.map(row => (rowIs(board, id).test(row) ? row.replace(/ \+(?=\d{1,2}\/\d{2}$)/, ' ') : row));

// Title search on the list shown, until its results show.
async function searchFor(page, board, id, within) {
  const field = await openSearchField(page);
  await page.keyboard.type(`topic ${id}`);
  await expect(field).toHaveValue(`topic ${id}`);
  await tapAt(page, page.locator('.mobileSheet[data-sheet="search"] button[type="submit"]'));
  await expect.poll(async () => {
    const { rows, blank } = await readerSees(page);
    return !blank && rows.length < 5 && rows.some(row => rowIs(board, id).test(row));
  }, { message: 'the search results show', timeout: within }).toBe(true);
  await quiet(page);
}

// Back with PTT not answering shows the list left at once; then PTT answers.
async function backThenAnswer(page, left) {
  await backToList(page, left, androidBack, { release: false });
  await releasePtt(page);
  await quiet(page);
}

async function openPlain(page) {
  await bootPhonePtt(page, WORLD);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern('Plain', SIZE), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
  await expectArticleList(page, 'Plain', SIZE);
  await quiet(page);
}

async function openBoardJump(page) {
  await tapAt(page, page.locator('#mobileToolbar [data-key="__more"]'));
  await tapAt(page, page.locator('[data-key="__boardJump"]'));
  await waitForSheetSettled(page, 'search');
  const sheet = page.locator('.mobileSheet[data-sheet="search"]');
  const input = sheet.locator('input[name="searchKeyword"]');
  await tapAt(page, input);
  await expect(input).toBeFocused();
  return sheet;
}

for (const [speed, latency] of [['at its usual speed', LATENCY_MS], ['taking 1 s for each answer', SLOW_MS]]) {
  test(`switch board, search it at once, and Back, PTT ${speed}`, async ({ page }) => {
    test.setTimeout(120000);
    const within = latency === SLOW_MS ? SLOW_WITHIN : BOUNDS.OPEN_MS;
    await openPlain(page);
    await setLatency(page, latency);

    let sheet = await openBoardJump(page);
    await page.keyboard.type('Other');
    await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern('Other', SIZE), max: within + 5000 });
    await tapAt(page, sheet.locator('button[type="submit"]'));
    await expectArticleList(page, 'Other', SIZE, { within });
    const left = await leaving(page);

    await searchFor(page, 'Other', 8, within);

    await backThenAnswer(page, left);
    const settled = shownRead(left.sees.rows, 'Other', SIZE);
    expect((await readerSees(page)).rows, 'the list as it was left, but for the known mark').toEqual(settled);
    expect(await topRow(page), 'at the same place').toEqual(left.top);

    sheet = await openBoardJump(page);
    await page.keyboard.type('Pl');
    await expect(sheet.locator('[data-board-candidate="Plain"]'), 'PTT completes the board name').toBeVisible({ timeout: within });
    await tapAt(page, sheet.getByRole('button', { name: /^(取消|Cancel)$/ }));
    await expect(page.locator('.mobileSheet[data-sheet="search"]')).toHaveCount(0);
    await quiet(page);
    // Cancel takes the rows from PTT again, which lists the newest as unread.
    expect((await readerSees(page)).rows, 'the list of that board still').toEqual(left.sees.rows);
  });
}

// Known bug, no issue yet (see the top): remove this test and `shownRead` above
// once it is fixed.
test('Back from a search keeps the selected row unread', async ({ page }) => {
  test.fail();
  await openPlain(page);
  const left = await leaving(page);
  await searchFor(page, 'Plain', 8, BOUNDS.OPEN_MS);
  await backThenAnswer(page, left);
  expect((await readerSees(page)).rows).toEqual(left.sees.rows);
});
