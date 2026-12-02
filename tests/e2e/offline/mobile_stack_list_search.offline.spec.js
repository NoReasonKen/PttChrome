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
const { waitRectStable, waitScrollStable, installPaintedFrameProbe } = require('../helpers/layout');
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
  window.__app.navigationStack.stack.pages.map((p) => p.kind + (p.digest ? ':digest' : '') + (p.results ? ':results' : '')));
const ptState = (page) => page.evaluate(() => {
  const server = window.__shortcutServer.state;
  if (server.digest) return server.filter ? 'digest+results' : 'digest';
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

// A search from the sheet; a kind that asks for no text is confirmed.
async function search(page, kind, text) {
  await page.locator('[data-key="__search"]').tap();
  await expect(sheet(page)).toBeVisible();
  await chip(page, kind).locator('label').tap();
  if (text == null) {
    const confirm = await page.evaluate(() => window.__i18n('searchModal_confirm'));
    await sheet(page).getByRole('button', { name: confirm }).tap();
  } else {
    await sheet(page).locator('input[name="searchKeyword"]').fill(text);
    await sheet(page).locator('input[name="searchKeyword"]').press('Enter');
  }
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

// The card at the top of the easy-reading list and its offset, sampled just
// before each paint (helpers/layout.js#installPaintedFrameProbe) until stopped.
async function sampleTopCard(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate((root) => {
    const samples = [];
    const sample = () => {
      const view = document.querySelector(root);
      const top = view?.getBoundingClientRect().top;
      const card = view && [...view.querySelectorAll('.listCard')].find(node => node.getBoundingClientRect().bottom > top + 1);
      samples.push(card ? `${card.dataset.listTitle} @${Math.round(card.getBoundingClientRect().top - top)}` : null);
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

// Scrolls the easy-reading list so the card titled `title` is at its top.
// Scrolling moves no PTT cursor.
async function scrollToCard(page, title) {
  await page.evaluate(([root, title]) => {
    const view = document.querySelector(root);
    const card = [...view.querySelectorAll('.listCard')].find(node => node.dataset.listTitle.includes(title));
    view.scrollTop += card.getBoundingClientRect().top - view.getBoundingClientRect().top;
  }, [`${MAIN} .listBodyView`, title]);
  await waitScrollStable(page, `${MAIN} .listBodyView`);
  await listActive(page);
}

const VIEW = `${MAIN} .listBodyView`;
const position = page => page.evaluate((root) => {
  const session = window.__app.listSession;
  const view = document.querySelector(root);
  return { topNum: session.readingPosition().topNum, selected: session._selectedNum, scrollTop: Math.round(view.scrollTop) };
}, VIEW);

// PTT dismisses its 找不到符合條件的文章 notice onto the page it showed before:
// the list stays where the reader left it, every frame (#206), wherever PTT's
// own cursor is.
for (const [where, place] of [
  ['at its newest end', async () => {}],
  ['scrolled up to its middle', async (page) => scrollToCard(page, 'Extra topic 25')],
  ['scrolled away from an article opened in its middle', async (page) => {
    await scrollToCard(page, 'Extra topic 24');
    await tapCard(page, 'Extra topic 27');
    await waitArticle(page, 'Extra 27');
    await nativeBack(page);
    await waitList(page, { has: ['Extra topic 27'] });
    await listActive(page);
    await scrollToCard(page, 'Extra topic 23');
  }]
]) {
  test(`a search that finds nothing pushes no page and leaves the list ${where} where it was`, async ({ page }) => {
    await openList(page, { extraArticles: 40 });
    await ptt.sendKey(page, 'End');
    await listActive(page);
    await waitScrollStable(page, VIEW);
    await listActive(page);
    await place(page);
    const before = await position(page);

    await sampleTopCard(page);
    await search(page, 'title', 'Nothing here');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.surface)).toBe('list');
    await listActive(page);
    await waitRectStable(page, VIEW);
    await listActive(page);
    const samples = await topCards(page);
    expect(samples.length).toBeGreaterThan(10);
    expect([...new Set(samples)]).toEqual([samples[0]]);
    expect(await position(page)).toEqual(before);
    expect(await pages(page)).toEqual(['articleList']);
    await expect.poll(() => page.evaluate(() => window.__app.navigationStack.pending)).toBeNull();
  });
}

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
// Dashboard → board Test, the board's full list alive over the dashboard.
async function boardFromDashboard(page) {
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
}

// Dashboard → board Test → title "Alpha" → Alpha → author shortcut →
// condition title "Beta". Returns the shortcut results' cards.
async function conditionOnShortcutResults(page) {
  await boardFromDashboard(page);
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
  return shortcut;
}

for (const [how, back] of [['Back', nativeBack], ['swipe', swipeRight]]) {
  test(`a condition added to shortcut search results unwinds one page per ${how}, each shown at once`, async ({ page }) => {
    const shortcut = await conditionOnShortcutResults(page);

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

// The pages of that route, top first: how each shows once it is the real page.
const ROUTE = [
  { name: 'the added condition', kinds: 6 },
  { name: 'the shortcut results', kinds: 5, shown: async (page) => {
    await waitList(page, AUTHOR_RESULTS);
    expect(await ptState(page)).toBe('results');
  } },
  { name: 'the source article', kinds: 4, shown: page => waitArticle(page, 'Alpha') },
  { name: 'the first results', kinds: 3, shown: async (page) => {
    await waitList(page, TITLE_RESULTS);
    expect(await ptState(page)).toBe('results');
  } },
  { name: 'the full list', kinds: 2, shown: async (page) => {
    await waitList(page, FULL_LIST);
    expect(await ptState(page)).toBe('full');
  } },
  { name: 'the home dashboard', kinds: 1, shown: page => dashboardVisible(page) }
];
const ROUTE_KINDS = ['home', 'articleList', 'articleList:results', 'article', 'articleList:results', 'articleList:results'];

// Just before each paint from now on: whether the home dashboard shows, and
// whether Back shows the dark fallback instead of a page.
async function watchShown(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    const seen = { home: 0, dark: 0 };
    const sample = () => {
      const app = window.__app;
      if (app.homeDashboard.state.visible) seen.home++;
      const handoff = app.navigationStack.handoff;
      if (handoff && !handoff.layer && handoff.target) seen.dark++;
    };
    window.__shown = { seen, sample };
    window.__paintedFrame.add(sample);
  });
}
const shownSince = page => page.evaluate(() => {
  const { seen, sample } = window.__shown;
  window.__paintedFrame.remove(sample);
  return seen;
});

// A system Back, as soon as the app's history guard can take it: the guard
// steps forward onto its own entry again after each Back (history_back_guard.js).
async function quickBack(page) {
  await page.goBack();
  await page.waitForFunction(() => !!history.state?.pttchromeBackGuard);
}

// A quick run of Backs is answered as that many single Backs: it lands that
// many pages down the route, showing a real page of it on the way.
for (const [from, count] of [[0, 2], [1, 2], [2, 2], [3, 2], [0, 3]]) {
  test(`${count} quick Backs from ${ROUTE[from].name} land on ${ROUTE[from + count].name}`, async ({ page }) => {
    await conditionOnShortcutResults(page);
    for (let i = 1; i <= from; i++) {
      await nativeBack(page);
      await settled(page);
      await ROUTE[i].shown(page);
      await settled(page);
    }
    const to = ROUTE[from + count];
    await watchShown(page);
    for (let i = 0; i < count; i++) await quickBack(page);
    await to.shown(page);
    if (to.kinds > 1) await settled(page);
    expect(await pages(page)).toEqual(ROUTE_KINDS.slice(0, to.kinds));
    const seen = await shownSince(page);
    expect(seen.dark).toBe(0);
    if (to.kinds > 1) expect(seen.home).toBe(0);
  });
}

// Every Left the app sends from now on.
const countLefts = page => page.evaluate(() => {
  const send = window.__stubWSSent;
  window.__lefts = 0;
  window.__stubWSSent = data => {
    window.__lefts += data.split('\x1b[D').length - 1;
    return send(data);
  };
});
const lefts = page => page.evaluate(() => window.__lefts);
const HOME_LAYER = '[data-stack-layer="home"]';

// Results whose search cannot be shown again give way to PTT's full list:
// Back from a condition added to them lands on the full list as the real
// page, Back from it shows the dashboard at once, and a new condition stacks
// as on any full list (#303). A same-title search is not one of them: it is
// kept as its article code and runs again (#328, below).
for (const [what, first] of [
  ['a search PTT finds nothing for when it runs again', async (page) => {
    await search(page, 'title', 'Alpha');
    await waitList(page, TITLE_RESULTS);
    await listActive(page);
    await search(page, 'author', 'alice');
    await waitList(page, TITLE_RESULTS);
    // Alpha is deleted meanwhile: its title search finds nothing now.
    await page.evaluate(() => window.__shortcutServer.state.deleted.add('1gIeu-3A'));
  }]
]) {
  test(`Back from a condition added to ${what} lands on the full list, and Back from it shows the dashboard at once`, async ({ page }) => {
    await boardFromDashboard(page);
    await first(page);
    await settled(page);
    expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:results', 'articleList:results']);
    await countLefts(page);

    await nativeBack(page);
    await settled(page);
    await waitList(page, { has: ['Beta topic', 'Delta topic'] });
    expect(await ptState(page)).toBe('full');
    expect(await pages(page)).toEqual(['home', 'articleList']);

    await holdSends(page);
    await nativeBack(page);
    await expect(page.locator(HOME_LAYER)).toBeVisible();
    await releaseSends(page);
    await dashboardVisible(page);
    expect(await lefts(page)).toBe(2);
  });
}

// A same-title search (S) is remembered as the article it ran on (its code, read
// with Q) and runs again as `#AID` then S, so Back from a condition added on its
// results shows the S results at once and keeps them: the full list never shows
// (#328).
test('Back from a condition added to a same-title search shows the S results at once and keeps them, with no flash of the full list', async ({ page }) => {
  await boardFromDashboard(page);
  await ptt.sendKey(page, 'Home');
  await listActive(page);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
  await search(page, 'sameTitle');
  await waitList(page, { has: ['Beta topic', 'Re: [Talk] Beta topic'], lacks: ['Alpha topic', 'Delta topic'] });
  await listActive(page);
  const sameTitle = await cards(page, `${MAIN} .listBodyView`);
  await search(page, 'title', 'Re:');
  await waitList(page, { has: ['Re: [Talk] Beta topic'], lacks: ['□ [Talk] Beta topic', 'Alpha topic', 'Delta topic'] });
  await listActive(page);
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:results', 'articleList:results']);

  // Every frame painted from now on that shows an article only the full list has.
  await installPaintedFrameProbe(page);
  await page.evaluate((main) => {
    const seen = { full: 0 };
    const sample = () => {
      // Visible cards of the page shown: a layer parked below keeps its own.
      const titles = [...document.querySelectorAll(`${main} .listBodyView .listCard`)]
        .filter((card) => card.offsetParent).map((card) => card.dataset.listTitle || '');
      const layer = document.querySelector('[data-stack-layer="articleList"]:not([data-stack-parked])');
      if (layer && layer.offsetParent) titles.push(...[...layer.querySelectorAll('.listCard')].map((card) => card.dataset.listTitle || ''));
      if (titles.some((title) => title.includes('Alpha topic') || title.includes('Delta topic'))) seen.full++;
    };
    window.__fullSeen = { seen, sample };
    window.__paintedFrame.add(sample);
  }, MAIN);
  await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  // PTT has not answered: the S results are shown from the layer.
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(sameTitle);
  await releaseLeave(page);
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, { has: ['Beta topic', 'Re: [Talk] Beta topic'], lacks: ['Alpha topic', 'Delta topic'] });
  await listActive(page);
  expect(await ptState(page)).toBe('results');
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:results']);
  const flash = await page.evaluate(() => {
    const { seen, sample } = window.__fullSeen;
    window.__paintedFrame.remove(sample);
    return seen.full;
  });
  expect(flash).toBe(0);
});

test('a condition made on the full list shown after results that could not run again stacks over it', async ({ page }) => {
  await boardFromDashboard(page);
  await search(page, 'title', 'Alpha');
  await waitList(page, TITLE_RESULTS);
  await listActive(page);
  await search(page, 'author', 'alice');
  await waitList(page, TITLE_RESULTS);
  await page.evaluate(() => window.__shortcutServer.state.deleted.add('1gIeu-3A'));
  await settled(page);
  await nativeBack(page);
  await settled(page);
  await waitList(page, { has: ['Beta topic', 'Delta topic'] });
  expect(await pages(page)).toEqual(['home', 'articleList']);

  await search(page, 'title', 'Delta');
  await waitList(page, { has: ['Delta topic'], lacks: ['Beta topic'] });
  await settled(page);
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:results']);
});

// The keypad's ← and the keyboard's ArrowLeft leave search results as Back
// does: the full list's live layer shows at once, before PTT answers (#303).
for (const [what, left] of [
  ['the keypad\'s ←', async (page) => {
    await page.locator('#mobileToolbar [data-key="__keys"]').tap();
    await page.locator('#mobileKeypad [data-key="ArrowLeft"]').tap();
  }],
  ['the keyboard\'s ArrowLeft', page => page.keyboard.press('ArrowLeft')]
]) {
  test(`${what} on title results shows the full list at once, before PTT answers`, async ({ page }) => {
    await openList(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
    const before = await cards(page, VIEW);
    await search(page, 'title', 'Beta');
    await waitList(page, { has: ['Beta topic'], lacks: ['Alpha topic', 'Delta topic'] });
    await settled(page);
    expect(await pages(page)).toEqual(['articleList', 'articleList:results']);

    await holdLeaves(page);
    await left(page);
    await expect.poll(() => heldLeaves(page)).toBe(1);
    await expect(page.locator(LAYER)).toBeVisible();
    expect(await cards(page, LAYER)).toEqual(before);
    expect(await ptState(page)).toBe('results');

    await releaseLeave(page);
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await waitList(page, FULL_LIST);
    await settled(page);
    expect(await cards(page, VIEW)).toEqual(before);
    expect(await ptState(page)).toBe('full');
    expect(await pages(page)).toEqual(['articleList']);
  });
}

// Back from results and from an added condition, revealing the page below at
// once while PTT's Left is held.
async function backRevealing(page, below, server) {
  if (!await page.evaluate(() => !!window.__heldLeaves)) await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(below);
  await releaseLeave(page);
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await settled(page);
  expect(await cards(page, VIEW)).toEqual(below);
  expect(await ptState(page)).toBe(server);
}

// The search kinds besides the four with their own prompt: a key that runs
// at once (Backspace), a key that opens its sheet kind (A), the sheet's own
// kind (G's marks) and `!` adding an excluded title to results. Each pushes a
// results page; Back unwinds it (#303).
const PRICE_RESULTS = { has: ['Beta topic', 'Delta topic'], lacks: ['Alpha topic'] };
for (const [what, run, results] of [
  ['thread starters by the Backspace key', page => page.keyboard.press('Backspace'),
    { has: ['Alpha topic', 'Delta topic'], lacks: ['Re: [Talk] Beta topic'] }],
  ['price by the A key', async (page) => {
    await page.keyboard.press('A');
    await expect(chip(page, 'price').locator('input')).toBeChecked();
    await sheet(page).locator('input[name="searchKeyword"]').fill('150');
    await sheet(page).locator('input[name="searchKeyword"]').press('Enter');
    await expect(sheet(page)).toHaveCount(0);
  }, PRICE_RESULTS],
  ['marks from the sheet', async (page) => {
    await page.locator('[data-key="__search"]').tap();
    await chip(page, 'mark').locator('label').tap();
    const solved = await page.evaluate(() => window.__i18n('searchModal_markS'));
    await sheet(page).locator('label', { hasText: solved }).tap();
    await sheet(page).getByRole('button', { name: await page.evaluate(() => window.__i18n('searchModal_confirm')) }).tap();
    await expect(sheet(page)).toHaveCount(0);
  }, { has: ['Delta topic'], lacks: ['Alpha topic', 'Beta topic'] }]
]) {
  test(`${what} pushes a results page, and Back unwinds it at once`, async ({ page }) => {
    await openList(page);
    const full = await cards(page, VIEW);
    await run(page);
    await waitList(page, results);
    await settled(page);
    expect(await pages(page)).toEqual(['articleList', 'articleList:results']);
    await backRevealing(page, full, 'full');
    expect(await pages(page)).toEqual(['articleList']);
  });
}

test('the ! key adds an excluded title to price results as a page; Back unwinds one page at a time', async ({ page }) => {
  await openList(page);
  const full = await cards(page, VIEW);
  await search(page, 'price', '100');
  await waitList(page, PRICE_RESULTS);
  await settled(page);
  const price = await cards(page, VIEW);
  await page.keyboard.press('!');
  await expect(sheet(page).getByRole('checkbox')).toBeChecked();
  await sheet(page).locator('input[name="searchKeyword"]').fill('Beta');
  await sheet(page).locator('input[name="searchKeyword"]').press('Enter');
  await expect(sheet(page)).toHaveCount(0);
  await waitList(page, { has: ['Delta topic'], lacks: ['Alpha topic', 'Beta topic'] });
  await settled(page);
  expect(await pages(page)).toEqual(['articleList', 'articleList:results', 'articleList:results']);

  await backRevealing(page, price, 'results');
  expect(await pages(page)).toEqual(['articleList', 'articleList:results']);
  await backRevealing(page, full, 'full');
  expect(await pages(page)).toEqual(['articleList']);
});

// PTT turns a search down with a notice on the page it showed: the search
// condition limit, or its search service failing. No page is pushed, and the
// list stays as the reader left it (#303).
// The limit answers the search key; a service failure, the keyword.
for (const [what, notice, trigger] of [
  ['the search condition limit', ' ◆ 抱歉，已達搜尋條件上限。 [按任意鍵繼續]', '/'],
  ['a search service failure', ' ◆ 搜尋服務異常，請稍後再試。 [按任意鍵繼續]', 'Never']
]) {
  const onResults = trigger === '/';
  test(`${what} pushes no page and leaves the list where it was`, async ({ page }) => {
    await openList(page, onResults ? {} : { extraArticles: 40 });
    if (onResults) {
      await search(page, 'author', 'alice');
      await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
      await settled(page);
    } else {
      // Scrolled away from an article opened in the list's middle.
      await ptt.sendKey(page, 'End');
      await listActive(page);
      await waitScrollStable(page, VIEW);
      await listActive(page);
      await scrollToCard(page, 'Extra topic 24');
      await tapCard(page, 'Extra topic 27');
      await waitArticle(page, 'Extra 27');
      await nativeBack(page);
      await waitList(page, { has: ['Extra topic 27'] });
      await listActive(page);
      await scrollToCard(page, 'Extra topic 23');
    }
    const kinds = await pages(page);
    const before = await position(page);
    const shown = await cards(page, VIEW);
    // The notice replaces PTT's prompt for the search key; the key that
    // dismisses it shows the page again.
    await page.evaluate(([notice, trigger]) => {
      const app = window.__app;
      const server = window.__shortcutServer;
      const send = window.__stubWSSent;
      const encode = text => [...text].map(ch => {
        const c = ch.charCodeAt(0);
        return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
      }).join('');
      window.__noticeShown = false;
      window.__noticeDismissed = false;
      window.__stubWSSent = bytes => {
        if (bytes.includes(trigger) && !window.__noticeShown) {
          window.__noticeShown = true;
          // The notice is drawn over the list PTT shows again.
          server.state.surface = 'list';
          server.state.prompt = null;
          app.onData(server.frame() + `\x1b[${app.buf.rows};1H\x1b[2K${encode(notice)}\x1b[${app.buf.rows};1H`);
        } else if (window.__noticeShown && bytes.includes(' ')) {
          window.__stubWSSent = send;
          window.__noticeDismissed = true;
          app.onData(server.frame());
        } else send(bytes);
      };
    }, [notice, trigger]);
    await search(page, 'title', 'Never');
    await expect.poll(() => page.evaluate(() => window.__noticeShown)).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__noticeDismissed && !window.__app.searchInFlight)).toBe(true);
    await settled(page);
    expect(await pages(page)).toEqual(kinds);
    expect(await cards(page, VIEW)).toEqual(shown);
    expect(await position(page)).toEqual(before);
  });
}

// The digest (Tab, #298) is a state of the board's list, not a page opened
// from it: entering it slides nothing. The full list shown on Tab stays alive
// under it, so Back from the digest shows that list at once, at its rows,
// scroll and selection, while PTT's Left follows (#328).
const DIGEST = { has: ['Beta topic', 'Delta topic'], lacks: ['Alpha topic'] };
const more = async (page, key) => {
  await page.locator('[data-key="__more"]').tap();
  const entry = page.locator(`[data-key="${key}"]`);
  await expect(entry).toBeVisible();
  await entry.tap();
};
// How each handoff ends from now on.
const watchEnds = page => page.evaluate(() => {
  const stack = window.__app.navigationStack;
  const end = stack._end.bind(stack);
  window.__ends = [];
  stack._end = (how) => {
    window.__ends.push(how);
    return end(how);
  };
});
const ends = page => page.evaluate(() => window.__ends);

test('Back from the digest shows the full list at once, at its rows, scroll and selection; Back from it shows the dashboard', async ({ page }) => {
  await boardFromDashboard(page);
  await page.keyboard.press('ArrowUp');
  await listActive(page);
  const full = await cards(page, VIEW);
  const at = await position(page);
  expect(full.selected).toBeTruthy();

  await more(page, '__digest');
  await waitList(page, DIGEST);
  await settled(page);
  expect(await ptState(page)).toBe('digest');
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest']);

  await watchEnds(page);
  await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  // PTT has not answered: the layer is the full list as the reader left it.
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(full);
  expect(await ptState(page)).toBe('digest');

  await releaseLeave(page);
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, FULL_LIST);
  await settled(page);
  expect(await cards(page, VIEW)).toEqual(full);
  expect(await position(page)).toEqual(at);
  expect(await ptState(page)).toBe('full');
  expect(await pages(page)).toEqual(['home', 'articleList']);
  expect(await ends(page)).toEqual(['presented']);

  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await expect(page.locator(HOME_LAYER)).toBeVisible();
  await releaseLeave(page);
  await dashboardVisible(page);
});

// A search typed straight into PTT inside the digest is not told to the stack
// (#33): Back still reveals the full list kept under the digest, but PTT's
// Left only leaves that search and stays in the digest. The real page is
// PTT's digest then, not the full list's rows over it (#328). The digest
// shown does not take PTT's results: a shown list changes only when the
// reader refreshes it (#359).
test('Back from a search typed straight into PTT inside the digest lands on PTT\'s digest, not the full list', async ({ page }) => {
  await boardFromDashboard(page);
  await more(page, '__digest');
  await waitList(page, DIGEST);
  await settled(page);
  const digest = await cards(page, VIEW);
  await page.evaluate(() => window.__app.conn.send('/Delta\r'));
  await expect.poll(() => ptState(page)).toBe('digest+results');
  await settled(page);
  expect(await cards(page, VIEW)).toEqual(digest);

  await watchEnds(page);
  await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await releaseLeave(page);
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, DIGEST);
  await settled(page);
  expect(await ptState(page)).toBe('digest');
  expect(await cards(page, VIEW)).toEqual(digest);
  expect((await pages(page)).at(-1)).toBe('articleList:digest');
  expect(await ends(page)).not.toContain('timeout');
});

// Searches inside the digest stack as pages over it, as on the full list.
// PTT's Left from them leaves every condition but stays in the digest, whose
// 文摘列表 caption is the searches' too (#328).
const DIGEST_ALL = { has: ['Beta topic', 'Delta topic', 'Echo topic'], lacks: ['Alpha topic'] };
const DIGEST_ALICE = { has: ['Beta topic', 'Echo topic'], lacks: ['Alpha topic', 'Delta topic'] };
const DIGEST_ECHO = { has: ['Echo topic'], lacks: ['Alpha topic', 'Beta topic', 'Delta topic'] };

// Dashboard → board Test → 文摘 → author alice → condition title Echo.
// Returns the cards of each list on the way.
async function conditionInDigest(page) {
  await boardFromDashboard(page);
  await page.evaluate(() => window.__shortcutServer.post({
    aid: '1gIeu-3E', author: 'alice', title: '[Talk] Echo topic', body: 'Echo', digest: true
  }));
  const full = await cards(page, VIEW);
  await more(page, '__digest');
  await waitList(page, DIGEST_ALL);
  await settled(page);
  const digest = await cards(page, VIEW);
  await search(page, 'author', 'alice');
  await waitList(page, DIGEST_ALICE);
  await settled(page);
  expect(await ptState(page)).toBe('digest+results');
  const alice = await cards(page, VIEW);
  await search(page, 'title', 'Echo');
  await waitList(page, DIGEST_ECHO);
  await settled(page);
  expect(await ptState(page)).toBe('digest+results');
  expect(await pages(page)).toEqual(
    ['home', 'articleList', 'articleList:digest', 'articleList:digest:results', 'articleList:digest:results']);
  return { full, digest, alice };
}

test('searches inside the digest unwind one page per Back, each shown at once, to the digest and its full list', async ({ page }) => {
  const { full, digest, alice } = await conditionInDigest(page);
  await watchEnds(page);
  await holdLeaves(page);
  const step = async (below, list, state, kinds) => {
    await nativeBack(page);
    await expect.poll(() => heldLeaves(page)).toBe(1);
    await expect(page.locator(LAYER)).toBeVisible();
    expect(await cards(page, LAYER)).toEqual(below);
    await releaseLeave(page);
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await waitList(page, list);
    await settled(page);
    expect(await ptState(page)).toBe(state);
    expect(await pages(page)).toEqual(kinds);
  };

  // PTT left both conditions for the digest; the author search runs again there.
  await step(alice, DIGEST_ALICE, 'digest+results', ['home', 'articleList', 'articleList:digest', 'articleList:digest:results']);
  expect(await cards(page, VIEW)).toEqual(alice);
  await step(digest, DIGEST_ALL, 'digest', ['home', 'articleList', 'articleList:digest']);
  expect(await cards(page, VIEW)).toEqual(digest);
  await step(full, FULL_LIST, 'full', ['home', 'articleList']);
  expect(await ends(page)).not.toContain('timeout');

  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await expect(page.locator(HOME_LAYER)).toBeVisible();
  await releaseLeave(page);
  await dashboardVisible(page);
});

// PTT's one Left from the condition already left both searches for the
// digest, so the second quick Back sends none: it would leave the digest.
test('two quick Backs from a condition inside the digest stop on the digest, with one Left', async ({ page }) => {
  const { digest } = await conditionInDigest(page);
  await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  await nativeBack(page);
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(digest);
  await releaseLeave(page);

  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, DIGEST_ALL);
  await settled(page);
  expect(await sentLeaves(page)).toHaveLength(1);
  expect(await ptState(page)).toBe('digest');
  expect(await cards(page, VIEW)).toEqual(digest);
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest']);
});

// A same-title search (S) inside the digest cannot select its article by its
// code (`#AID` selects no row there): it is remembered by its digest row and
// title, and runs again as that row's number, then S once the row still has
// that subject. Back from a condition added on its results shows them at once
// and keeps them, instead of PTT's digest (#328).
test('Back from a condition added to a same-title search inside the digest shows the S results at once and keeps them', async ({ page }) => {
  await boardFromDashboard(page);
  await page.evaluate(() => window.__shortcutServer.post({
    aid: '1gIeu-3E', author: 'carol', title: 'Re: [Talk] Beta topic', body: 'Echo', digest: true
  }));
  await more(page, '__digest');
  await waitList(page, { has: ['Beta topic', 'Delta topic', 'Re: [Talk] Beta topic'], lacks: ['Alpha topic'] });
  await settled(page);
  // The first digest row, away from the newest one PTT's cursor sits on.
  await ptt.sendKey(page, 'Home');
  await listActive(page);
  await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(1);
  await search(page, 'sameTitle');
  await waitList(page, { has: ['Beta topic', 'Re: [Talk] Beta topic'], lacks: ['Alpha topic', 'Delta topic'] });
  await settled(page);
  expect(await ptState(page)).toBe('digest+results');
  const sameTitle = await cards(page, VIEW);
  await search(page, 'title', 'Re:');
  await waitList(page, { has: ['Re: [Talk] Beta topic'], lacks: ['□ [Talk] Beta topic', 'Alpha topic', 'Delta topic'] });
  await settled(page);
  expect(await pages(page)).toEqual(
    ['home', 'articleList', 'articleList:digest', 'articleList:digest:results', 'articleList:digest:results']);

  await watchEnds(page);
  await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
  // PTT has not answered: the S results are shown from the layer.
  await expect(page.locator(LAYER)).toBeVisible();
  expect(await cards(page, LAYER)).toEqual(sameTitle);
  await releaseLeave(page);
  await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, { has: ['Beta topic', 'Re: [Talk] Beta topic'], lacks: ['Alpha topic', 'Delta topic'] });
  await settled(page);
  expect(await ptState(page)).toBe('digest+results');
  expect(await cards(page, VIEW)).toEqual(sameTitle);
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest', 'articleList:digest:results']);
  expect(await ends(page)).not.toContain('timeout');
});

// The author shortcut from an article opened in the digest searches the
// digest, as the search sheet does there: PTT's `a` works inside the digest
// (read_common_cmds), so the app never leaves it for the board's full list.
// The results stack over their source article over the digest; Back reopens
// the source inside the digest, and the next Back shows the digest.
const DIGEST_BY_ALICE = { has: ['Beta topic'], lacks: ['Alpha topic', 'Delta topic'] };
const serverOn = page => page.evaluate(() => {
  const { surface, digest, filter } = window.__shortcutServer.state;
  return { surface, digest, results: !!filter };
});
test('the author shortcut from an article opened in the digest searches the digest, and Back returns through its source to the digest', async ({ page }) => {
  await boardFromDashboard(page);
  await more(page, '__digest');
  await waitList(page, DIGEST);
  await settled(page);
  const digest = await cards(page, VIEW);
  await tapCard(page, '[Talk] Beta topic');
  await waitArticle(page, 'Beta');
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest', 'article']);

  await tapShortcut(page, 'author');
  await waitList(page, DIGEST_BY_ALICE);
  await settled(page);
  expect(await serverOn(page)).toEqual({ surface: 'list', digest: true, results: true });
  expect(await pages(page)).toEqual(
    ['home', 'articleList', 'articleList:digest', 'article', 'articleList:digest:results']);

  await nativeBack(page);
  await waitArticle(page, 'Beta');
  await settled(page);
  expect(await serverOn(page)).toEqual({ surface: 'article', digest: true, results: false });
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest', 'article']);

  await nativeBack(page);
  await waitList(page, DIGEST);
  await settled(page);
  expect(await serverOn(page)).toEqual({ surface: 'list', digest: true, results: false });
  expect((await cards(page, VIEW)).titles).toEqual(digest.titles);
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest']);
});

// The source reopened inside the digest is still an article opened from the
// digest: a second author search from it, made without leaving it, searches
// the digest again, and Back from it shows the source with the digest's next
// article, then the digest (#328). In the full list Beta's author also wrote
// Alpha, and the next article after Beta is its reply.
test('a second author shortcut from the source reopened inside the digest searches the digest again', async ({ page }) => {
  await boardFromDashboard(page);
  await more(page, '__digest');
  await waitList(page, DIGEST);
  await settled(page);
  const digest = await cards(page, VIEW);
  await tapCard(page, '[Talk] Beta topic');
  await waitArticle(page, 'Beta');
  await tapShortcut(page, 'author');
  await waitList(page, DIGEST_BY_ALICE);
  await settled(page);
  await nativeBack(page);
  await waitArticle(page, 'Beta');
  await settled(page);
  expect(await serverOn(page)).toEqual({ surface: 'article', digest: true, results: false });
  await expect(page.locator('#nextArticleCard')).toContainText('Delta topic');

  await tapShortcut(page, 'author');
  await waitList(page, DIGEST_BY_ALICE);
  await settled(page);
  expect(await serverOn(page)).toEqual({ surface: 'list', digest: true, results: true });
  expect(await pages(page)).toEqual(
    ['home', 'articleList', 'articleList:digest', 'article', 'articleList:digest:results']);

  await nativeBack(page);
  await waitArticle(page, 'Beta');
  await settled(page);
  expect(await serverOn(page)).toEqual({ surface: 'article', digest: true, results: false });
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest', 'article']);
  await expect(page.locator('#nextArticleCard')).toContainText('Delta topic');

  await nativeBack(page);
  await waitList(page, DIGEST);
  await settled(page);
  expect(await serverOn(page)).toEqual({ surface: 'list', digest: true, results: false });
  expect((await cards(page, VIEW)).titles).toEqual(digest.titles);
  expect(await pages(page)).toEqual(['home', 'articleList', 'articleList:digest']);
});
