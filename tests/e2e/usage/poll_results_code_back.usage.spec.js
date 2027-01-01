// Journey: read a board's poll results (投票結果) while PTT is slow, follow an article
// code in them before they are read to their end, and go back out (#546); then the same
// with the board's entry screen (進板畫面, #547), which is whole at once.
//
// What the reader must see:
// - the results slide in as a page, its App Bar naming them and the board, and more of
//   them comes in at the end while the reader scrolls;
// - a code tapped meanwhile, and looked for on this board, opens its article over that
//   page;
// - Back shows the page at once at the line it was left at, before PTT answers, and it
//   goes on by itself;
// - Back again shows the list at once, where it was, and a tap on a row there opens
//   that article;
// - the entry screen does the same: its text as an article's, its code's article over
//   it, Back to its line and Back to the list before PTT answers.
const { test, expect } = require('./fixtures');
const { androidBack, holdPtt, releasePtt, heldAnswers, quiet, setLatency, tapAt, watchFor, watched } = require('../helpers/phone_ptt');
const notes = require('../helpers/notes_page');
const {
  PAGE, BOARD, OTHER, bootAtList, listPlace, openFromMore, pageShown, pageRows, layout, place, readWhole, settled, swipePage, tapListCard
} = require('../helpers/poll_page');
const { expectBackShown } = require('./back_shown');
const { articleBodyText } = require('./article_journeys');
const { reviewShot } = require('../helpers/shots');
const { pageShows, readerTopRowIs } = require('./page_predicates');

const SLOW_MS = 700;
// The article the first poll's comment names.
const NAMED = 12;

test('poll results, then the entry screen, on a slow line: a code opened from each, Back to it, Back to the list, a row opened', async ({ page }) => {
  await bootAtList(page, undefined, { topics: { entryScreen: notes.TEXT } });
  const list = await listPlace(page);
  const listTop = await page.evaluate(() => window.__readerSees().rows[0]);
  await setLatency(page, SLOW_MS);

  // The results open, and the reader scrolls to the first comment.
  await openFromMore(page);
  await pageShown(page);
  const code = page.locator(`${PAGE} a.aidLink`).first();
  await expect(code).toHaveText(/#/);
  await swipePage(page, -120, () => code.evaluate(el => {
    const box = el.closest('.main').getBoundingClientRect();
    return el.getBoundingClientRect().bottom < box.bottom - 60;
  }));
  const at = await place(page);
  const read = await pageRows(page);
  const drawn = await layout(page);

  // The code, before the last page is there. It names no board: this one is chosen.
  await tapAt(page, code);
  const thisBoard = page.locator('[data-aid-choice="current"]');
  await expect(thisBoard).toBeVisible();
  await watchFor(page, 'article', pageShows, { arg: articleBodyText(NAMED), max: 20000 });
  await thisBoard.tap();
  expect(await watched(page, 'article'), 'the article the code names shows').toBeLessThan(20000);
  await settled(page);
  await quiet(page);

  // Back, PTT not answering: the page at its line.
  await holdPtt(page);
  await watchFor(page, 'poll', pageShows, { arg: read[at.srow].trim(), max: 10000 });
  await androidBack(page);
  expectBackShown(await watched(page, 'poll'), 'the poll results show at once');
  expect(await place(page)).toEqual(at);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await releasePtt(page);
  await readWhole(page);
  expect(await layout(page), 'the page as large as it was').toEqual(drawn);
  expect(await place(page), 'reading on moves nothing').toEqual(at);
  expect((await pageRows(page)).slice(0, read.length)).toEqual(read);
  expect((await pageRows(page)).length).toBeGreaterThan(read.length);

  await reviewShot(page, 'poll-results-back-usage');

  // Back again: the list where it was, and a row of it opens.
  await holdPtt(page);
  await watchFor(page, 'list', readerTopRowIs, { arg: listTop, max: 10000 });
  await androidBack(page);
  expectBackShown(await watched(page, 'list'), 'the list shows at once');
  await expect.poll(() => listPlace(page), 'the list, once it takes over from its layer').toEqual(list);
  const id = Number(list.top) + 2;
  await watchFor(page, 'row', pageShows, { arg: articleBodyText(id), max: 20000 });
  await tapListCard(page, id);
  await releasePtt(page);
  expect(await watched(page, 'row'), 'the row tapped opens').toBeLessThan(20000);
  await expect(page.locator('#mobileAppBar')).toContainText(`${BOARD} topic ${id}`);
  await settled(page);
  await quiet(page);
  await androidBack(page);
  await settled(page);
  await quiet(page);

  // The entry screen, and the article of the other board its second code names.
  const left = await listPlace(page);
  await notes.openFromMore(page);
  await notes.pageShown(page);
  const rule = (await notes.pageRows(page)).find(row => row.includes('The rules')).trim();
  const line = await notes.place(page);
  await watchFor(page, 'named', pageShows, { arg: articleBodyText(7), max: 20000 });
  await notes.tapCode(page, 1);
  expect(await watched(page, 'named'), `the article of ${OTHER} shows`).toBeLessThan(20000);
  await settled(page);
  await quiet(page);

  await holdPtt(page);
  await watchFor(page, 'notes', pageShows, { arg: rule, max: 10000 });
  await androidBack(page);
  expectBackShown(await watched(page, 'notes'), 'the entry screen shows at once');
  expect(await notes.place(page)).toEqual(line);
  await reviewShot(page, 'entry-screen-back-usage');
  await watchFor(page, 'again', readerTopRowIs, { arg: listTop, max: 10000 });
  await androidBack(page);
  expectBackShown(await watched(page, 'again'), 'the list shows at once again');
  await expect.poll(() => listPlace(page)).toEqual(left);
  const next = id + 1;
  await watchFor(page, 'next', pageShows, { arg: articleBodyText(next), max: 20000 });
  await tapListCard(page, next);
  await releasePtt(page);
  expect(await watched(page, 'next'), 'the row tapped opens').toBeLessThan(20000);
  await expect(page.locator('#mobileAppBar')).toContainText(`${BOARD} topic ${next}`);
});
