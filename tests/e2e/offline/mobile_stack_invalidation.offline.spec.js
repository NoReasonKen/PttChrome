// The stack never reveals a page that is no longer the way back (#35). The
// controlled PTT board is helpers/article_shortcut_search.js; the app, touch
// input and Back are real.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootNestedShortcutSearch, waitArticle, waitList, tapShortcut, tapCard
} = require('../helpers/article_shortcut_search');
const { loadCassette, waitScreenSettled, feedRaw } = require('../helpers/replay');
const {
  MAIN, dashboardVisible, bootDashboard, boardOpened, holdLeaves, heldLeaves, releaseLeave, sentLeaves, articleRead,
  watchReveals, revealedSinceWatch, holdBackReply, heldBack, boardList, boardListEngaged
} = require('../helpers/stack_routes');

const RESULTS = { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] };
const BOARD = { has: ['Alpha topic', 'Delta topic'] };

const pressBack = page => ptt.sendKey(page, 'ArrowLeft');

// Dashboard → board → Alpha, each page alive under the next.
async function openAlphaFromDashboard(page) {
  await bootNestedShortcutSearch(page, { loggedIn: true, homeMenu: true });
  // Favorites already fetched: the dashboard fetches nothing from this board.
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
  await tapCard(page, '[Talk] Alpha topic');
  await waitArticle(page, 'Alpha');
}

test('Back from an article reopened by search backtracking reveals its list, not the dashboard below it', async ({ page }) => {
  await openAlphaFromDashboard(page);
  await tapShortcut(page, 'author');
  await waitList(page, RESULTS);
  await tapCard(page, '[Talk] Beta topic');
  await waitArticle(page, 'Beta');
  await pressBack(page);
  await waitList(page, RESULTS);
  await pressBack(page);
  await waitArticle(page, 'Alpha');
  await expect(page.locator('[data-stack-layer]:not([data-stack-parked])')).toHaveCount(0, { timeout: 10000 });
  await articleRead(page);
  // Alpha stayed alive under its results and was reopened by its code (#49):
  // Back from it reveals the list it was opened from, and only that list.
  await holdLeaves(page);
  await pressBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  expect(await sentLeaves(page)).toEqual([['articleList']]);
  await releaseLeave(page);
  await waitList(page, BOARD);
  expect(await page.evaluate(() => window.__app.homeDashboard.state.visible)).toBe(false);
});

test('after a Back that lands somewhere unexpected, the next Back reveals nothing from before', async ({ page }) => {
  await openAlphaFromDashboard(page);
  // PTT answers the Back from Alpha with a pause; a key then shows the list.
  // The app dismisses the pause itself, behind the revealed list (#189).
  await page.evaluate(() => {
    const send = window.__stubWSSent;
    let answered = false;
    window.__stubWSSent = data => {
      if (answered || !data.includes('\x1b[D')) return send(data);
      answered = true;
      window.__shortcutServer.state.surface = 'list';
      setTimeout(() => window.__app.onData('\x1b[H\x1b[2J\x1b[24;1H\x1b[1;37;44m 請按任意鍵繼續 \x1b[m'), 300);
    };
  });
  await pressBack(page);
  await waitList(page, BOARD);
  await watchReveals(page);
  await pressBack(page);
  await waitScreenSettled(page, { 0: '主功能表' });
  expect(await revealedSinceWatch(page)).toBe(false);
});

test('a Back answered with another page than the revealed one keeps the revealed page, and the next Back lets PTT\'s page take over', async ({ page }) => {
  await bootDashboard(page);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await page.locator('#homeDashboard [data-home-board="C_Chat"]').tap();
  await boardOpened(page);
  await holdBackReply(page);
  await pressBack(page);
  await heldBack(page);
  await expect(page.locator('[data-stack-layer="home"][data-main-view-page="home"]')).toBeVisible();
  // PTT answers with a board list instead of the main menu.
  await feedRaw(page, Buffer.from(boardList.steps[0].recv, 'base64').toString('latin1'));
  await boardListEngaged(page);
  // PTT did not follow (#346): the dashboard stays shown with a message.
  await expect(page.locator('.ListHint')).toContainText(/PTT 沒有跟著回到這一頁|PTT did not follow/);
  await expect(page.locator('[data-stack-layer="home"][data-main-view-page="home"]')).toBeVisible();
  // Nothing below it: Back lets PTT's own page take over. Well inside the
  // handoff's 5 s bound (page_stack.js#HANDOFF_TIMEOUT_MS).
  await pressBack(page);
  await expect(page.locator('[data-stack-layer]')).toHaveCount(0, { timeout: 3000 });
  expect(await page.evaluate(() => window.__app.articleGestures.stack.stack.pages.length)).toBeLessThanOrEqual(1);
});

// The first card at the top of an article list's viewport.
const topCardTitle = (page, root) => page.locator(root).evaluate(el => {
  const top = el.getBoundingClientRect().top;
  const card = [...el.querySelectorAll('.listCard')].find(c => c.getBoundingClientRect().bottom > top + 1);
  return card?.dataset.listTitle || null;
});

test('after a width change, the revealed list fits the new width at the same entry', async ({ page }) => {
  await bootDashboard(page, loadCassette('scn-stack-home-article-back'));
  await page.locator('#homeDashboard [data-home-board="C_Chat"]').tap();
  await boardOpened(page);
  const entry = await topCardTitle(page, MAIN);
  for (let i = 0; i < 2; i++) await ptt.sendKey(page, 'ArrowUp');
  await ptt.sendKey(page, 'Enter');
  await articleRead(page);
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: width - 60, height });
  // The app lays the screen out again once the resize settles.
  await expect.poll(async () => (await page.locator(MAIN).boundingBox()).width).toBeCloseTo(width - 60, 0);

  await holdLeaves(page);
  await pressBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  const layer = page.locator('[data-stack-layer="articleList"]:not([data-stack-parked])');
  await expect(layer).toBeVisible();
  const fit = await layer.evaluate(el => ({ width: el.getBoundingClientRect().width, overflow: el.scrollWidth - el.clientWidth }));
  expect(fit.width).toBeCloseTo(width - 60, 0);
  expect(fit.overflow).toBeLessThanOrEqual(0);
  expect(await topCardTitle(page, '[data-stack-layer="articleList"]:not([data-stack-parked])')).toBe(entry);

  // The dashboard below follows the new width too.
  await releaseLeave(page);
  await expect(layer).toHaveCount(0, { timeout: 10000 });
  await holdLeaves(page);
  await pressBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  const home = page.locator('[data-stack-layer="home"][data-main-view-page="home"]');
  await expect(home).toBeVisible();
  expect((await home.boundingBox()).width).toBeCloseTo(width - 60, 0);
});
