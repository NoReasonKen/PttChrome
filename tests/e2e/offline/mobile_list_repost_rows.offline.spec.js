// A board where one author posts one title twice on one day (a test board's
// reposts): the list loaded with the later post, then the earlier post read
// in as the reader scrolls (or as the list fills its first screen), is two
// articles, not one article PTT renumbered. The list numbers every article as
// PTT does, misses none, and tells of no new article: nothing is new (#359,
// CONCEPTS.md "A page changes only when the reader refreshes").
const { test, expect } = require('@playwright/test');
const { bootThreadBoard, listActive } = require('../helpers/thread_jump');

const MAIN = '.main:not([data-stack-layer])';
const NEW_ARTICLES = 'New articles';
const SIZE = 60;
const REPOST = { author: 'poster', title: '[Talk] Same title', date: '10/01' };
// The earlier post twelve articles above the later one, a deleted article
// just above it, as PTT lists them.
const BOARD = [
  { num: 39, author: '-', title: '(本文已被刪除) [gone]', date: '10/01', mark: ' ' },
  { num: 40, ...REPOST },
  { num: 52, ...REPOST }
];

const cards = page => page.locator(MAIN).evaluate(el => [...el.querySelectorAll('.listCard')].map(card => ({
  num: card.querySelector('.listCardNum')?.textContent ?? '',
  author: card.querySelector('.listCardAuthor')?.textContent ?? ''
})));

// Every hint shown from the first paint on.
const recordHintsFromBoot = page => page.addInitScript(() => {
  window.__hints = [];
  const hook = () => {
    const view = window.__app?.view;
    if (!view?.flashListHint) return void setTimeout(hook, 5);
    const flash = view.flashListHint.bind(view);
    view.flashListHint = (text, ...rest) => { window.__hints.push(text); return flash(text, ...rest); };
  };
  hook();
});
const hints = page => page.evaluate(() => window.__hints);

// The list read in up to the earlier post and the rows above it.
async function readInPastRepost(page) {
  const view = page.locator(`${MAIN} .listBodyView`);
  for (let i = 0; i < 10 && !(await cards(page)).some(c => Number(c.num) <= 30); i++) {
    await view.evaluate(el => { el.scrollTop = 0; });
    await listActive(page);
  }
  await listActive(page);
}

function expectBoardAsPtt(list) {
  const nums = list.map(c => Number(c.num));
  const lowest = Math.min(...nums);
  expect(lowest).toBeLessThanOrEqual(30);
  // Every article once, in order, at PTT's number.
  expect(nums).toEqual(Array.from({ length: SIZE - lowest + 1 }, (_, i) => lowest + i));
  for (const c of list) {
    const want = BOARD.find(a => a.num === Number(c.num))?.author ?? 'filler';
    expect(c.author, `article ${c.num}`).toBe(want);
  }
}

test('reading in an earlier post of a title held keeps every article at its number and tells of no new article, before and after a refresh', async ({ page }) => {
  await recordHintsFromBoot(page);
  await bootThreadBoard(page, { open: SIZE, size: SIZE, fromList: true, stayOnList: true, thread: BOARD });
  await readInPastRepost(page);
  expect(await hints(page)).not.toContain(NEW_ARTICLES);
  expectBoardAsPtt(await cards(page));

  await page.locator('[data-key="__refresh"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadSent.join('')), { timeout: 10000 }).toContain('Test\r');
  await listActive(page);
  await readInPastRepost(page);
  expect(await hints(page)).not.toContain(NEW_ARTICLES);
  expectBoardAsPtt(await cards(page));
});
