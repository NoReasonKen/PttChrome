// A list search pushes its results as a page above the easy-reading article
// list (#303): the list stays below as a live layer, so Back or a swipe from
// the results reveals it at once, with the same rows and selection, while
// PTT's Left follows in the background. An added condition (增加條件) pushes
// another results page; Back unwinds one condition per step. PTT's Left leaves
// every condition at once (read.c#read_cmd_quit → board_select), so the
// previous results' own search runs again behind their revealed layer. The
// controlled PTT board is helpers/article_shortcut_search.js; the app, touch
// input and Back are real.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootNestedShortcutSearch, waitList, nativeBack } = require('../helpers/article_shortcut_search');
const { beginArticleTouch } = require('../helpers/article_gestures');
const { waitRectStable } = require('../helpers/layout');
const { MAIN, holdLeaves, heldLeaves, releaseLeave, sentLeaves } = require('../helpers/stack_routes');

const LAYER = '[data-stack-layer="articleList"]:not([data-stack-parked])';
const sheet = (page) => page.locator('[data-sheet="search"]');
const chip = (page, kind) => sheet(page).locator(`.searchKindItem:has(input[value="${kind}"])`);
const listActive = (page) => expect.poll(() => page.evaluate(() =>
  window.__app.listSession.state === 'active' && window.__app.commandQueue.idle && !window.__app.searchInFlight)).toBe(true);
const pages = (page) => page.evaluate(() =>
  window.__app.navigationStack.stack.pages.map((p) => p.kind + (p.results ? ':results' : '')));
const ptState = (page) => page.evaluate(() => {
  const server = window.__shortcutServer.state;
  return server.filter ? 'results' : 'full';
});

// The titles of the cards under `root`, and the one the cursor (`>`) is on.
const cards = (page, root) => page.evaluate((root) => {
  const view = document.querySelector(root);
  const all = [...view.querySelectorAll('.listCard')];
  const selected = all.find((card) => card.querySelector('.listCardCursor')?.textContent.trim() === '>');
  return { titles: all.map((card) => card.dataset.listTitle), selected: selected?.dataset.listTitle || null };
}, root);

async function openList(page) {
  await bootNestedShortcutSearch(page, { startAtMain: true });
  await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0 });
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.surface = 'list';
    window.__app.onData(server.frame(true));
  });
  await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
  await listActive(page);
}

async function search(page, kind, text) {
  await page.locator('[data-key="__search"]').tap();
  await expect(sheet(page)).toBeVisible();
  await chip(page, kind).locator('label').tap();
  await sheet(page).locator('input[name="searchKeyword"]').fill(text);
  await sheet(page).locator('input[name="searchKeyword"]').press('Enter');
  await expect(sheet(page)).toHaveCount(0);
}

test('a swipe back from title results shows the full list at once, with the same rows and selection, before PTT answers', async ({ page }) => {
  await openList(page);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
  const before = await cards(page, `${MAIN} .listBodyView`);
  expect(before.selected).toBeTruthy();

  await search(page, 'title', 'Beta');
  await waitList(page, { has: ['Beta topic'], lacks: ['Alpha topic', 'Delta topic'] });
  await listActive(page);
  expect(await pages(page)).toEqual(['articleList', 'articleList:results']);

  await holdLeaves(page);
  const main = await waitRectStable(page, MAIN);
  const y = main.top + main.height / 2;
  const contact = await beginArticleTouch(page, { x: 20, y });
  await contact.move({ x: 36, y });
  await contact.move({ x: page.viewportSize().width - 20, y });
  await contact.release();
  await expect.poll(() => heldLeaves(page)).toBe(1);
  // PTT has not answered: the layer is the list as the reader left it.
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(before);
  expect(await ptState(page)).toBe('results');

  await releaseLeave(page);
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
  await listActive(page);
  expect(await cards(page, `${MAIN} .listBodyView`)).toEqual(before);
  await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
  expect(await ptState(page)).toBe('full');
  expect(await pages(page)).toEqual(['articleList']);
});

test('two stacked conditions unwind one per Back, each shown at once', async ({ page }) => {
  await openList(page);
  const full = await cards(page, `${MAIN} .listBodyView`);
  await search(page, 'author', 'alice');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await listActive(page);
  const first = await cards(page, `${MAIN} .listBodyView`);
  await search(page, 'title', 'Alpha');
  await waitList(page, { has: ['Alpha topic'], lacks: ['Beta topic', 'Delta topic'] });
  await listActive(page);
  expect(await pages(page)).toEqual(['articleList', 'articleList:results', 'articleList:results']);

  await holdLeaves(page);
  // Back from the added condition reveals the first results at once.
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(first);
  await releaseLeave(page);
  // PTT left both conditions; the first one runs again behind the layer.
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await listActive(page);
  expect(await ptState(page)).toBe('results');
  expect(await pages(page)).toEqual(['articleList', 'articleList:results']);

  // Back from the first results reveals the full list at once.
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(full);
  await releaseLeave(page);
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
  await listActive(page);
  expect(await ptState(page)).toBe('full');
  expect(await pages(page)).toEqual(['articleList']);
});

// A Back made while PTT still answers the first one reveals the full list at
// once (#125). PTT's one Left already left both conditions, so no second Left
// goes out: it would leave the board.
test('two quick Backs from an added condition stop on the full list, with one Left', async ({ page }) => {
  await openList(page);
  const full = await cards(page, `${MAIN} .listBodyView`);
  await search(page, 'author', 'alice');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await listActive(page);
  await search(page, 'title', 'Alpha');
  await waitList(page, { has: ['Alpha topic'], lacks: ['Beta topic', 'Delta topic'] });
  await listActive(page);

  await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await nativeBack(page);
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(full);
  await releaseLeave(page);

  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
  await listActive(page);
  expect(await sentLeaves(page)).toHaveLength(1);
  expect(await page.evaluate(() => window.__shortcutServer.state.surface)).toBe('list');
  expect(await ptState(page)).toBe('full');
  expect(await cards(page, `${MAIN} .listBodyView`)).toEqual(full);
  expect(await pages(page)).toEqual(['articleList']);
});

test('a search that finds nothing pushes no page', async ({ page }) => {
  await openList(page);
  await search(page, 'title', 'Nothing here');
  await listActive(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  expect(await pages(page)).toEqual(['articleList']);
  await expect.poll(() => page.evaluate(() => window.__app.navigationStack.pending)).toBeNull();
});
