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
const {
  bootNestedShortcutSearch, waitList, waitArticle, nativeBack, tapCard, tapShortcut
} = require('../helpers/article_shortcut_search');
const { beginArticleTouch } = require('../helpers/article_gestures');
const { waitRectStable, installPaintedFrameProbe } = require('../helpers/layout');
const { waitScreenSettled } = require('../helpers/replay');
const {
  MAIN, holdLeaves, heldLeaves, releaseLeave, sentLeaves, dashboardVisible, recordHints, recordedHints
} = require('../helpers/stack_routes');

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

async function openList(page, options = {}) {
  await bootNestedShortcutSearch(page, { startAtMain: true, ...options });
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

// Back from results reveals the full list as it was; PTT's full list that
// answers lists an article posted meanwhile, so a brief notice says so, as for
// any full list shown again (#128).
test('Back from results to a full list PTT shows with a newer article tells of it', async ({ page }) => {
  await openList(page);
  await search(page, 'title', 'Beta');
  await waitList(page, { has: ['Beta topic'], lacks: ['Alpha topic', 'Delta topic'] });
  await listActive(page);
  await recordHints(page);
  await page.evaluate(() => window.__shortcutServer.post({
    aid: '1gIeu-3E', author: 'carol', title: '[Talk] Echo topic', body: 'Echo'
  }));

  await nativeBack(page);
  await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
  await listActive(page);
  expect(await ptState(page)).toBe('full');
  await expect.poll(() => recordedHints(page)).toContain('New articles');
  expect((await recordedHints(page)).filter(text => text === 'New articles')).toHaveLength(1);
});

// The title of the card at the top of the easy-reading list, sampled just
// before each paint (helpers/layout.js#installPaintedFrameProbe) until stopped.
async function sampleTopCard(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate((root) => {
    const samples = [];
    const sample = () => {
      const view = document.querySelector(root);
      const top = view?.getBoundingClientRect().top;
      const card = view && [...view.querySelectorAll('.listCard')].find(node => node.getBoundingClientRect().bottom > top + 1);
      samples.push(card?.dataset.listTitle || null);
    };
    window.__topCards = { samples, sample };
    window.__paintedFrame.add(sample);
  }, `${MAIN} .listBodyView`);
}
const topCards = page => page.evaluate(() => {
  const { samples, sample } = window.__topCards;
  window.__paintedFrame.remove(sample);
  window.__topCards = null;
  return samples;
});

// PTT dismisses its 找不到符合條件的文章 notice onto the page it showed before:
// the list stays where the reader left it, every frame (#206).
test('a search that finds nothing pushes no page and leaves the list where it was', async ({ page }) => {
  await openList(page, { extraArticles: 40 });
  await ptt.sendKey(page, 'End');
  await listActive(page);
  await waitRectStable(page, `${MAIN} .listBodyView`);
  await listActive(page);
  const before = await page.evaluate(() => window.__app.listSession.readingPosition().topNum);
  expect(before).toBeGreaterThan(120);

  await sampleTopCard(page);
  await search(page, 'title', 'Nothing here');
  await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.surface)).toBe('list');
  await listActive(page);
  await waitRectStable(page, `${MAIN} .listBodyView`);
  const samples = await topCards(page);
  expect(samples.length).toBeGreaterThan(10);
  expect([...new Set(samples)]).toEqual([samples[0]]);
  expect(await page.evaluate(() => window.__app.listSession.readingPosition().topNum)).toBe(before);
  expect(await pages(page)).toEqual(['articleList']);
  await expect.poll(() => page.evaluate(() => window.__app.navigationStack.pending)).toBeNull();
});

// Every key the app sends is held until released.
const holdSends = page => page.evaluate(() => {
  const send = window.__stubWSSent;
  window.__heldSends = [];
  window.__stubWSSent = data => { window.__heldSends.push(() => send(data)); };
  window.__releaseSends = () => {
    window.__stubWSSent = send;
    window.__heldSends.splice(0).forEach(sendHeld => sendHeld());
  };
});
const releaseSends = page => page.evaluate(() => window.__releaseSends());
const settled = page => page.waitForFunction(() => {
  const app = window.__app;
  return !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]') && app.commandQueue.idle &&
    !app.buf._settleTimer && !app.searchInFlight && (app.buf.pageState !== 2 || app.listSession.state === 'active');
});
async function swipeRight(page) {
  const box = await waitRectStable(page, MAIN);
  const y = box.top + box.height / 2;
  const contact = await beginArticleTouch(page, { x: box.left + 20, y });
  await contact.move({ x: box.left + 140, y });
  await contact.move({ x: box.left + box.width - 20, y });
  await contact.release();
}

const FULL_LIST = { has: ['Alpha topic', 'Beta topic', 'Delta topic'] };
const TITLE_RESULTS = { has: ['Alpha topic'], lacks: ['Beta topic', 'Delta topic'] };
const AUTHOR_RESULTS = { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic', 'Re: [Talk] Beta topic'] };
const ADDED_RESULTS = { has: ['Beta topic'], lacks: ['Alpha topic', 'Delta topic', 'Re: [Talk] Beta topic'] };

// Shortcut search results are a live page like any search results: a
// condition added on them stacks one more results page, and Back unwinds it
// to them before their own route back to the source article (#49, #83).
for (const [how, back] of [['Back', nativeBack], ['swipe', swipeRight]]) {
  test(`a condition added to shortcut search results unwinds one page per ${how}, each shown at once`, async ({ page }) => {
    await bootNestedShortcutSearch(page, { loggedIn: true, homeMenu: true, ptList: true });
    await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0 });
    // Favorites already fetched: the dashboard fetches nothing from this board.
    await page.evaluate(() => {
      const home = window.__app.homeDashboard;
      home._state.fetchedAt = Date.now();
      home._set({ boards: [{ name: 'Test', desc: 'controlled' }] });
    });
    await ptt.sendKey(page, 'ArrowLeft');
    await waitList(page, FULL_LIST);
    await ptt.sendKey(page, 'ArrowLeft');
    await waitScreenSettled(page, { 0: '主功能表' });
    await dashboardVisible(page);
    await page.locator('#homeDashboard [data-home-board="Test"]').tap();
    await waitList(page, FULL_LIST);
    await listActive(page);
    await search(page, 'title', 'Alpha');
    await waitList(page, TITLE_RESULTS);
    await listActive(page);
    await tapCard(page, '[Talk] Alpha topic');
    await waitArticle(page, 'Alpha');
    await tapShortcut(page, 'author');
    await waitList(page, AUTHOR_RESULTS);
    await listActive(page);
    const shortcut = await cards(page, `${MAIN} .listBodyView`);
    await search(page, 'title', 'Beta');
    await waitList(page, ADDED_RESULTS);
    await settled(page);
    expect(await pages(page)).toEqual(
      ['home', 'articleList', 'articleList:results', 'article', 'articleList:results', 'articleList:results']);

    // Each step shows the page below at once, before PTT has answered.
    const step = async (layer) => {
      await holdSends(page);
      await back(page);
      await expect(page.locator(`[data-stack-layer="${layer}"]:not([data-stack-parked])`)).toBeVisible();
      return layer;
    };

    await step('articleList');
    expect(await cards(page, LAYER)).toEqual(shortcut);
    await releaseSends(page);
    // PTT left both conditions; the author search runs again behind the layer.
    await settled(page);
    await waitList(page, AUTHOR_RESULTS);
    expect(await ptState(page)).toBe('results');
    expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:results', 'article', 'articleList:results']);

    await step('article');
    await releaseSends(page);
    await settled(page);
    await waitArticle(page, 'Alpha');
    expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:results', 'article']);

    await step('articleList');
    await releaseSends(page);
    await settled(page);
    await waitList(page, TITLE_RESULTS);
    expect(await ptState(page)).toBe('results');
    expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:results']);

    await step('articleList');
    await releaseSends(page);
    await settled(page);
    await waitList(page, FULL_LIST);
    expect(await ptState(page)).toBe('full');
    expect(await pages(page)).toEqual(['home', 'articleList']);

    await step('home');
    await releaseSends(page);
    await dashboardVisible(page);
    await expect(page.locator('#homeDashboard')).toBeVisible();
  });
}
