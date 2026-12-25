// Closing the connection alert (×) only puts it away (#469). With the network
// off, the page kept over the disconnect stays usable (a link in the article
// opens) and nothing reconnects by itself; the reader's own action that needs
// PTT (pull-to-refresh, a tap on a row) reconnects at once, shows the alert
// again when that fails, and logs in over the kept page once the network is
// back. The action itself is never replayed. The controlled PTT board is
// helpers/article_shortcut_search.js; the app, touch input and Back are real.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootNestedShortcutSearch, nestedSessionAfterLogin, waitArticle, waitList, waitIdle, tapCard
} = require('../helpers/article_shortcut_search');
const { waitScreenSettled, waitConnected } = require('../helpers/replay');
const { dashboardVisible } = require('../helpers/stack_routes');
const { touchDrag } = require('../helpers/real_input');
const { waitRectStable } = require('../helpers/layout');

const BOARD = { has: ['Alpha topic', 'Delta topic'] };
const SHOWN = kind => `[data-stack-layer="${kind}"]:not([data-stack-parked])`;
const ANY_LAYER = '[data-stack-layer]:not([data-stack-parked])';
const ALERT = '#reactAlert .PageTopAlert';
const CLOSE = '#reactAlert .mantine-Alert-closeButton';
const RECONNECT = '#reactAlert button';
const LINK = 'a[href^="https://www.ptt.cc/bbs/Test/"]';

const pressBack = page => ptt.sendKey(page, 'ArrowLeft');
const opened = page => page.evaluate(() => window.__shortcutServer.state.open.body);
const surface = page => page.evaluate(() => window.__shortcutServer.state.surface);
// Each connection the app starts from here on.
const countConnects = page => page.evaluate(() => {
  const app = window.__app;
  window.__connects = 0;
  const connect = app.connect;
  app.connect = function (...args) {
    window.__connects++;
    return connect.apply(this, args);
  };
});
const connects = page => page.evaluate(() => window.__connects);
const state = page => page.evaluate(() => ({
  connectState: window.__app.connectState, kept: window.__app.articleGestures.stack.keptOffline()
}));

// Dashboard → board (→ Alpha), each page alive under the next. Articles end
// with their URL line, a link the reader can open.
async function openBoardFromDashboard(page) {
  await bootNestedShortcutSearch(page, { loggedIn: true, homeMenu: true, urls: true });
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await page.evaluate(() => {
    const home = window.__app.homeDashboard;
    home._state.fetchedAt = Date.now();
    home._set({ boards: [{ name: 'Test', desc: 'controlled' }] });
  });
  await pressBack(page);
  await waitList(page, BOARD);
  await pressBack(page);
  await waitScreenSettled(page, { 0: '主功能表' });
  await dashboardVisible(page);
  await page.locator('#homeDashboard [data-home-board="Test"]').tap();
  await waitList(page, BOARD);
}

// The network goes off and the connection drops: the alert shows over the
// page kept, and every connection from now on fails.
async function networkOffAndDrop(page, kind) {
  await page.evaluate(() => { window.__stubWSNeverOpen = true; });
  await countConnects(page);
  await page.evaluate(() => window.__stubWS.close());
  await expect(page.locator(ALERT)).toBeVisible();
  await expect(page.locator(SHOWN(kind))).toBeVisible();
  expect(await state(page)).toEqual({ connectState: 2, kept: true });
}

// × puts the alert away; nothing reconnects (`made` connections so far).
async function closeAlert(page, made = 0) {
  await page.locator(CLOSE).tap();
  await expect(page.locator(ALERT)).toHaveCount(0);
  expect(await connects(page)).toBe(made);
  expect(await page.evaluate(() => window.__app.alertClosedOffline)).toBe(true);
}

// Back to the top of the page kept. How the page scrolls is not what this
// spec checks: a finger swipe under the CPU-pinned stress run can fall short.
async function scrollToTop(page, kind) {
  const layer = page.locator(SHOWN(kind));
  await layer.evaluate(el => { el.scrollTop = 0; });
  await expect.poll(() => layer.evaluate(el => el.scrollTop)).toBe(0);
}

// A pull from the top of the page kept.
async function pullDown(page, kind) {
  const r = await waitRectStable(page, SHOWN(kind));
  const x = r.left + r.width / 2;
  const y = r.top + 40;
  await touchDrag(page, { x, y }, { x, y: y + 260 }, 10);
}

// Every layer is real again: no layer shown, no handoff.
async function layersGone(page) {
  await expect(page.locator(ANY_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(false);
  await waitIdle(page);
}

test('× keeps the alert closed and the article usable; pull-to-refresh reconnects, shows the alert while the network is off, and logs in over the kept page once it is back', async ({ page }) => {
  // Booting at home, opening two windows and logging in again on one pinned
  // CPU of the stress run exceeds the default 60 s.
  test.setTimeout(120000);
  await openBoardFromDashboard(page);
  await tapCard(page, '[Talk] Alpha topic');
  await waitArticle(page, 'Alpha');
  await networkOffAndDrop(page, 'article');
  const link = page.locator(SHOWN('article')).locator(LINK).first();
  await expect(link).toBeVisible();
  // The article's link opens in a new window, as on a connected page (the
  // test serves that window a blank page).
  await page.context().route('https://www.ptt.cc/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><title>link</title>' }));
  // A click: a tap under the CPU-pinned stress run can turn into a long press.
  const openLink = async () => {
    const [popup] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
    await popup.waitForLoadState();
    expect(popup.url()).toMatch(/^https:\/\/www\.ptt\.cc\/bbs\/Test\//);
    await popup.close();
  };
  // The alert is a banner at the top: the link below it opens already.
  await openLink();
  await expect(page.locator(ALERT)).toBeVisible();
  expect(await connects(page)).toBe(0);

  await closeAlert(page);
  await openLink();
  // Still nothing reconnected, the alert stays closed, the page stays.
  expect(await connects(page)).toBe(0);
  await expect(page.locator(ALERT)).toHaveCount(0);
  expect(await state(page)).toEqual({ connectState: 2, kept: true });

  // Back to the article's top, where a pull starts (opening the link scrolled
  // to it).
  await scrollToTop(page, 'article');
  expect(await connects(page)).toBe(0);
  // Pull-to-refresh needs PTT: it reconnects at once, which fails while the
  // network is off, and the alert shows again over the same page.
  await pullDown(page, 'article');
  await expect(page.locator(ALERT)).toBeVisible();
  expect(await connects(page)).toBe(1);
  expect(await state(page)).toEqual({ connectState: 2, kept: true });
  await expect(page.locator(SHOWN('article'))).toContainText('Alpha line 04:');

  // × again, the network comes back, and a pull logs in over the kept page.
  await closeAlert(page, 1);
  await page.evaluate(() => { window.__stubWSNeverOpen = false; });
  await pullDown(page, 'article');
  await waitConnected(page);
  await nestedSessionAfterLogin(page, { homeMenu: true, urls: true });
  expect(await connects(page)).toBe(2);
  // PTT is brought back to Alpha behind its page, which then takes over.
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  expect(await opened(page)).toBe('Alpha');
  await expect(page.locator(ALERT)).toHaveCount(0);
});

test('after ×, a tap on a row reconnects instead of opening it; the row is not opened after the login', async ({ page }) => {
  // Booting at home and logging in again on one pinned CPU of the stress run
  // exceeds the default 60 s.
  test.setTimeout(120000);
  await openBoardFromDashboard(page);
  await networkOffAndDrop(page, 'articleList');
  await closeAlert(page);

  await page.locator(SHOWN('articleList')).locator('.listCard', { hasText: '[Talk] Alpha topic' })
    .locator('.listCardBody').tap();
  await expect(page.locator(ALERT)).toBeVisible();
  expect(await connects(page)).toBe(1);
  await expect(page.locator(SHOWN('articleList'))).toBeVisible();

  // Reconnect from the alert with the network back: the list is shown again
  // and the tapped article was not opened.
  await page.evaluate(() => { window.__stubWSNeverOpen = false; });
  await page.locator(RECONNECT, { hasText: 'Reconnect' }).tap();
  await waitConnected(page);
  await nestedSessionAfterLogin(page, { homeMenu: true, urls: true });
  await layersGone(page);
  await waitList(page, BOARD);
  expect(await surface(page)).toBe('list');
  await expect(page.locator(SHOWN('article'))).toHaveCount(0);
});

// A comment cannot be sent without a connection: the bar, always open here,
// goes with it and comes back with the text typed.
test('the comment bar goes while the connection is lost, and is back with the text typed once the article is PTT\'s again', async ({ page }) => {
  test.setTimeout(120000);
  await openBoardFromDashboard(page);
  await ptt.applyPrefs(page, { mobileCommentBarFold: false });
  await tapCard(page, '[Talk] Alpha topic');
  await waitArticle(page, 'Alpha');
  const input = page.locator('#commentBar [name="commentBarText"]');
  await input.fill('hello');
  await networkOffAndDrop(page, 'article');
  await expect(input).toHaveCount(0);
  await closeAlert(page);
  await expect(input).toHaveCount(0);

  // The toolbar's push button needs PTT, as any action: it reconnects.
  await page.evaluate(() => { window.__stubWSNeverOpen = false; });
  await page.locator('[data-key="X"]').tap();
  await waitConnected(page);
  expect(await connects(page)).toBe(1);
  await nestedSessionAfterLogin(page, { homeMenu: true, urls: true });
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue('hello');
});
