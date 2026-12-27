// The main view (主畫面, #596): the home dashboard with another tab beside it.
//
// The reader goes between the two by swiping and by the strip in the App Bar, comes
// back to the dashboard with Back, refreshes the tab they are on, and opens a board
// from the dashboard and comes back.
//
// What the reader must see (CONCEPTS.md "Every page change stacks", "One smooth
// gesture model", "A page changes only when the reader refreshes"):
// - the next tab follows the finger, and stays once it has passed the middle or was
//   flung; a short or mostly vertical drag leaves the tab where it was;
// - each tab is where the reader left it;
// - Back on another tab shows the dashboard, and PTT is sent nothing;
// - a pull and the toolbar's refresh reach the tab shown only;
// - the page a Back reveals is the main view on the tab left, usable at once.
// The second tab is registered by the test (helpers/main_view.js). The reader-visible
// invariants (helpers/reader_invariants.js) hold throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, reconnectPhonePtt, tapAt, androidBack, holdPtt, releasePtt, heldAnswers, watchFor, watched, pttWhere, sentCount, quiet
} = require('../helpers/phone_ptt');
const ptt = require('../helpers/ptt');
const { cdp, nextFrames, touchDrag } = require('../helpers/real_input');
const { waitScrollStable } = require('../helpers/layout');
const { TAB, addTab, mainViewSees, swipeAcross, tabCalls, stripTab } = require('../helpers/main_view');
const { reviewShot } = require('../helpers/shots');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { articleRowPattern, expectArticleList } = require('./article_journeys');
const { readerHasRowMatching } = require('./page_predicates');

const FAVORITES = Array.from({ length: 40 }, (_, i) => `Fav${String(i + 1).padStart(2, '0')}`);
const WORLD = { home: { favorites: FAVORITES }, boardSize: 30, latency: LATENCY_MS };

async function bootTabs(page) {
  await bootPhonePtt(page, WORLD);
  await addTab(page);
  await expect(stripTab(page, TAB)).toBeVisible();
}

const expectTab = (page, tab, more = {}) => expect.poll(() => mainViewSees(page), `the ${tab} tab is shown`)
  .toMatchObject({ tab, current: tab, left: 0, resting: true, ...more });

async function scrollTab(page, tab, dy) {
  await touchDrag(page, { x: 200, y: 600 }, { x: 200, y: 600 - dy }, 12, { restMs: 120 });
  await waitScrollStable(page, `[data-main-view-page="${tab}"]:not([data-stack-layer])`);
}

test('swiping goes to the next tab and back, each tab where it was left, and PTT is sent nothing', async ({ page }) => {
  await bootTabs(page);
  await expectTab(page, 'home', { first: 'Fav01' });
  await reviewShot(page, 'main-view-home');
  const sent = await sentCount(page);
  await scrollTab(page, 'home', 260);
  const home = await mainViewSees(page);
  expect(home.offset, 'the dashboard scrolled').not.toBeNull();
  expect(home.first).not.toBe('Fav01');

  await swipeAcross(page, -280);
  await expectTab(page, TAB, { first: '1' });
  await reviewShot(page, 'main-view-second-tab');
  await scrollTab(page, TAB, 300);
  const second = await mainViewSees(page);
  expect(second.first).not.toBe('1');

  await swipeAcross(page, 280);
  await expectTab(page, 'home', { first: home.first, offset: home.offset });
  await swipeAcross(page, -280);
  await expectTab(page, TAB, { first: second.first, offset: second.offset });
  expect(await sentCount(page), 'PTT was sent nothing').toBe(sent);
  expect((await tabCalls(page)).entered, 'the tab was entered twice').toBe(2);
});

test('the next tab follows the finger past three quarters of the screen, and stops at the ends', async ({ page }) => {
  await bootTabs(page);
  const session = await cdp(page);
  const touch = (type, x) => session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 420 }] });
  const leftOf = tab => page.evaluate(tab => document.querySelector(`[data-main-view-page="${tab}"]`).getBoundingClientRect().left, tab);

  await touch('touchStart', 400);
  await touch('touchMove', 380);
  for (const x of [300, 200, 100, 20]) {
    await touch('touchMove', x);
    await nextFrames(page, 2);
    expect(Math.abs((await leftOf(TAB)) - (411 - (380 - x))), `under a finger at ${x}`).toBeLessThanOrEqual(1);
    expect(Math.abs((await leftOf('home')) + (380 - x))).toBeLessThanOrEqual(1);
  }
  await reviewShot(page, 'main-view-under-the-finger');
  await touch('touchEnd');
  await expectTab(page, TAB);

  // The last tab, and then the first, does not move past its end.
  for (const [tab, dx] of [[TAB, -1], ['home', 1]]) {
    if (tab === 'home') {
      await swipeAcross(page, 280);
      await expectTab(page, 'home');
    }
    await touch('touchStart', 205);
    for (let i = 1; i <= 6; i++) await touch('touchMove', 205 + dx * i * 30);
    await nextFrames(page, 2);
    expect(await leftOf(tab), `${tab} stays`).toBe(0);
    await touch('touchEnd');
    await expectTab(page, tab);
  }
});

test('a short drag settles back, and a mostly vertical one scrolls the tab', async ({ page }) => {
  await bootTabs(page);
  await swipeAcross(page, -140, { restMs: 200 });
  await expectTab(page, 'home', { first: 'Fav01' });
  await touchDrag(page, { x: 300, y: 640 }, { x: 200, y: 380 }, 12, { restMs: 120 });
  await waitScrollStable(page, '#homeDashboard');
  await expectTab(page, 'home');
  expect((await mainViewSees(page)).first, 'the dashboard scrolled').not.toBe('Fav01');
  expect((await pttWhere(page)).surface, 'no card under the finger opened').toBe('menu');
});

test('tapping the strip switches, a tap on the shown tab goes to its top, and Back shows the dashboard', async ({ page }) => {
  await bootTabs(page);
  await quiet(page);
  const sent = await sentCount(page);
  await tapAt(page, stripTab(page, TAB));
  await expectTab(page, TAB);
  await scrollTab(page, TAB, 300);
  await tapAt(page, stripTab(page, TAB));
  await expectTab(page, TAB, { first: '1', offset: 0 });
  await page.touchscreen.tap(200, 300);
  await expect.poll(async () => (await tabCalls(page)).taps.length, 'a tap on a row is the tab\'s').toBe(1);

  await androidBack(page);
  await expectTab(page, 'home');
  await tapAt(page, stripTab(page, TAB));
  await expectTab(page, TAB);
  await page.keyboard.press('ArrowLeft');
  await expectTab(page, 'home');
  expect(await sentCount(page), 'PTT was sent nothing').toBe(sent);
});

test('a pull and the toolbar\'s refresh act on the tab shown, never on the other', async ({ page }) => {
  await bootTabs(page);
  const pull = () => touchDrag(page, { x: 200, y: 200 }, { x: 200, y: 480 }, 10);
  await pull();
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.homeDashboard.state.fetching)).toBe(true);
  await quiet(page);
  expect((await tabCalls(page)).refreshes, 'the dashboard\'s pull is not the other tab\'s').toEqual([]);

  await swipeAcross(page, -280);
  await expectTab(page, TAB);
  const sent = await sentCount(page);
  await pull();
  await tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));
  expect((await tabCalls(page)).refreshes).toEqual(['pull', 'toolbar']);
  expect(await sentCount(page), 'PTT was sent nothing').toBe(sent);

  // Without a connection, its alert closed: the tab needs none.
  await page.evaluate(() => window.__stubWS.close());
  await tapAt(page, page.locator('#reactAlert .mantine-Alert-closeButton'));
  await pull();
  await tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));
  expect((await tabCalls(page)).refreshes.slice(2)).toEqual(['pull', 'toolbar']);
  await expectTab(page, TAB);
});

test('a board opened from the dashboard: Back shows the main view at once, usable while PTT is slow', async ({ page }) => {
  await bootTabs(page);
  // The second tab has been read, too.
  await swipeAcross(page, -280);
  await expectTab(page, TAB);
  await scrollTab(page, TAB, 300);
  const second = await mainViewSees(page);
  await swipeAcross(page, 280);
  await expectTab(page, 'home');
  await scrollTab(page, 'home', 260);
  const home = await mainViewSees(page);

  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(home.first, 30), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${home.first}"]`));
  await expectArticleList(page, home.first, 30);

  await holdPtt(page);
  await watchFor(page, 'home', first => {
    const shown = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-main-view-page="home"]');
    return !!shown && window.__homeSees().boards[0] === first;
  }, { arg: home.first, max: 10000 });
  await androidBack(page);
  expectBackShown(await watched(page, 'home'), 'Back shows the dashboard tab, PTT not answering');
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await expectTab(page, 'home', { layer: true, first: home.first, offset: home.offset });
  await reviewShot(page, 'main-view-live-copy');

  // PTT has not followed: the strip, a swipe, a refresh and Back work on the copy.
  await tapAt(page, page.locator(`[data-stack-layer="home"] [data-main-view-tab="${TAB}"]`));
  await expectTab(page, TAB, { layer: true, first: second.first, offset: second.offset });
  await androidBack(page);
  await expectTab(page, 'home', { layer: true });
  await swipeAcross(page, -280);
  await expectTab(page, TAB, { layer: true });
  await tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));
  expect((await tabCalls(page)).refreshes).toEqual(['toolbar']);

  await releasePtt(page);
  await quiet(page);
  await expect.poll(() => pttWhere(page), 'PTT is back on the main menu').toMatchObject({ surface: 'menu' });
  await expectTab(page, TAB, { layer: false, first: second.first, offset: second.offset });
  await androidBack(page);
  await expectTab(page, 'home', { first: home.first, offset: home.offset });
});

test('easy reading off shows PTT\'s own menu, and on again the tab left; so does a reconnect', async ({ page }) => {
  await bootTabs(page);
  await swipeAcross(page, -280);
  await expectTab(page, TAB);
  await scrollTab(page, TAB, 300);
  const left = await mainViewSees(page);
  const easy = on => ptt.applyPrefs(page, { enableEasyReading: on });
  await easy(false);
  await expect.poll(() => mainViewSees(page)).toBeNull();
  await expect(page.locator('.mainViewTabs')).toHaveCount(0);
  await easy(true);
  await expectTab(page, TAB, { first: left.first, offset: left.offset });

  await reconnectPhonePtt(page);
  await expectTab(page, TAB, { first: left.first, offset: left.offset });
  await quiet(page);
});

test('a turned phone and reduced motion: the tab stays, and switching needs no motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await bootTabs(page);
  await swipeAcross(page, -280);
  await expectTab(page, TAB);
  await page.setViewportSize({ width: 840, height: 411 });
  await expect.poll(() => mainViewSees(page)).toMatchObject({ tab: TAB, left: 0, resting: true });
  await page.setViewportSize({ width: 411, height: 840 });
  await expectTab(page, TAB);
  await tapAt(page, stripTab(page, 'home'));
  await expectTab(page, 'home');
});
