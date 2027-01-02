// Journey: tap 分組討論區, 開信箱 or 線上使用者 on the home dashboard, change
// your mind before the page appears, and open something else.
//
// The reader taps the button. 分組討論區 slides its loading page in; for
// 開信箱 and 線上使用者 the dashboard stays until PTT shows the page. Before that
// they press Android's Back, or swipe 分組討論區's page to the right. Then they
// tap another button of the dashboard. Or their mailbox is empty.
//
// What the reader must see (#474; CONCEPTS.md "Every page change stacks",
// "Every action assumes PTT has moved"):
// - the dashboard shows again within the Back bound, PTT not answering, as the
//   reader left it; what they tap on it then opens once PTT has caught up, and
//   Back from it shows the dashboard again;
// - with an empty mailbox the dashboard stays and says 「信箱裡沒有信」.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, homeSees, readerSees, tapAt, androidBack, swipeBack, holdFrom, releasePtt, heldAnswers, stopLimits, watchFor, watched, pttWhere, quiet
} = require('../helpers/phone_ptt');
const { scrollIntoViewStable } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { homeTopBoardIs } = require('./page_predicates');

const WORLD = {
  home: { favorites: ['Fav01', 'Fav02', 'Fav03', 'Fav04'] }, boardSize: 30, latency: LATENCY_MS,
  lists: { 'Group001 分類001': ['Fav01'], 'Group002 分類002': ['Fav02'] }
};
const PAGES = {
  '分組討論區': { button: '[data-home-board-groups]', key: '\\x1ac', surface: 'boardList', loads: true },
  '開信箱': { button: '[data-home-mail]', key: '\\x1am', surface: 'mailList' },
  '線上使用者': { button: '[data-home-users]', key: '\\x1au', surface: 'userList' }
};
const NAMES = Object.keys(PAGES);
const button = (page, name, on = '#homeDashboard') => page.locator(`${on} ${PAGES[name].button}`).first();

async function backShows(page, back, left, what) {
  await watchFor(page, 'home', homeTopBoardIs, { arg: left.boards[0], max: 10000 });
  await back(page);
  expectBackShown(await watched(page, 'home'), `${what} shows the home dashboard within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`);
  const shown = await homeSees(page);
  expect(shown.boards, 'the buttons the reader left').toEqual(left.boards);
  expect(shown.firstOffset, 'scrolled where the reader left it').toBe(left.firstOffset);
}

for (const [i, name] of NAMES.entries())
  for (const [what, back] of Object.entries({ 'Android\'s Back': androidBack, ...(PAGES[name].loads && { 'a swipe right': swipeBack }) }))
    test(`${name}, ${what} before it appears: the dashboard at once, and the button tapped next opens`, async ({ page }) => {
      const next = NAMES[(i + 1) % NAMES.length];
      await bootPhonePtt(page, WORLD);
      await scrollIntoViewStable(page, `#homeDashboard ${PAGES[name].button}`);
      const left = await homeSees(page);
      await holdFrom(page, { sent: PAGES[name].key });
      await stopLimits(page);
      await tapAt(page, button(page, name));
      await expect.poll(() => heldAnswers(page), 'PTT\'s answer is held').toBeGreaterThan(0);
      if (PAGES[name].loads) {
        await expect.poll(async () => (await readerSees(page)).blank, 'the loading page shows').toBe(true);
        // The reader swipes a page that has slid into its place.
        await expect.poll(() => page.evaluate(() => Math.abs(document.querySelector('.main').getBoundingClientRect().left) < 3), 'the loading page is in its place').toBe(true);
      }
      else expect((await homeSees(page))?.boards, 'the dashboard stays meanwhile').toEqual(left.boards);
      await backShows(page, back, left, what);

      // The dashboard takes taps once the page left is off the screen.
      if (PAGES[name].loads) await expect.poll(() => page.evaluate(() => {
        const { handoff } = window.__app.navigationStack;
        return !!handoff && !handoff.leavingBar;
      })).toBe(true);
      await tapAt(page, button(page, next, PAGES[name].loads ? '[data-stack-layer="home"][data-main-view-page="home"]' : '#homeDashboard'));
      await releasePtt(page);
      await expect.poll(() => pttWhere(page), { message: `${next} opens`, timeout: 15000 }).toMatchObject({ surface: PAGES[next].surface });
      await expect.poll(async () => (await readerSees(page)).rows.length, `${next} shows its rows`).toBeGreaterThan(0);
      await quiet(page);

      await backShows(page, androidBack, left, 'Back');
      await expect.poll(() => pttWhere(page), 'PTT is back on the main menu').toMatchObject({ surface: 'menu' });
      await quiet(page);
    });

test('開信箱 with an empty mailbox: the dashboard stays and says so', async ({ page }) => {
  await bootPhonePtt(page, { ...WORLD, home: { ...WORLD.home, noMail: true } });
  await scrollIntoViewStable(page, `#homeDashboard ${PAGES['開信箱'].button}`);
  const left = await homeSees(page);
  await tapAt(page, button(page, '開信箱'));
  await expect(page.locator('.ListHint')).toHaveText('信箱裡沒有信');
  await quiet(page);
  expect(await homeSees(page), 'the dashboard as the reader left it').toEqual(left);
  expect(await pttWhere(page)).toMatchObject({ surface: 'menu' });
});
