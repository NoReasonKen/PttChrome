// Journey: ask where the board is (更多 → 我在哪) on every list that offers it.
//
// The reader asks on a board's article list, on search results, in the board's
// digest and in a directory of the digest.
//
// What the reader must see (#426: the item is offered only where PTT answers):
// - the item is in More, and the sheet with every level shows;
// - with the sheet closed, the same list;
// - no "cannot" notice anywhere (the reader-visible invariants,
//   helpers/reader_invariants.js, hold throughout).
// PTT answers Ctrl-W on a board's list, its search results (bbs.c#whereami,
// which ignores it only with no board: the mailbox, where the app does not
// offer it) and in the digest (gem.c#announce_cmd_whereami).
const { test, expect } = require('./fixtures');
const ptt = require('../helpers/ptt');
const {
  bootNestedShortcutSearch, waitList, waitArticle, searchAuthor, tapCard
} = require('../helpers/article_shortcut_search');
const { recordHints } = require('../helpers/stack_routes');

const sheet = page => page.locator('[data-sheet="whereAmI"]');
const idle = page => expect.poll(() => page.evaluate(() =>
  window.__app.listSession.state === 'active' && !window.__app.whereAmI.busy &&
  !window.__app.searchInFlight && window.__app.commandQueue.idle)).toBe(true);
const surface = page => page.evaluate(() => window.__shortcutServer.state.surface);
const titles = page => page.locator('.main:not([data-stack-layer]) .listCard[data-list-title]')
  .evaluateAll(cards => cards.map(card => card.dataset.listTitle));

async function more(page, key) {
  await page.locator('[data-key="__more"]').tap();
  await page.locator(`[data-key="${key}"]`).tap();
}

// Asks on the list shown: the sheet with PTT's levels, then the same list.
async function ask(page, what) {
  await idle(page);
  const before = await titles(page);
  const on = await surface(page);
  await more(page, '__whereAmI');
  await expect(sheet(page), `${what}: the sheet shows`).toBeVisible();
  await expect(sheet(page).locator('[data-whereami-level]').first()).toBeVisible();
  await idle(page);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await idle(page);
  expect(await surface(page), `${what}: PTT is on the list again`).toBe(on);
  expect(await titles(page), `${what}: the same list`).toEqual(before);
}

test('我在哪 answers on a board\'s list, its search results, its digest and a digest directory', async ({ page }) => {
  await bootNestedShortcutSearch(page, { startAtMain: true, dynamicRows: true });
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await recordHints(page);
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3A' }] }];
    server.state.surface = 'list';
    window.__app.onData(server.frame(true));
  });
  await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
  await ask(page, 'the board\'s article list');

  await tapCard(page, 'Alpha topic');
  await waitArticle(page, 'Alpha');
  await searchAuthor(page);
  // The author's articles only.
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await ask(page, 'search results');
  await page.goBack();
  await waitArticle(page, 'Alpha');
  await page.goBack();
  await waitList(page, { has: ['Delta topic'] });

  await idle(page);
  await more(page, '__digest');
  await expect.poll(() => surface(page)).toBe('gem');
  await ask(page, 'the digest');
  await tapCard(page, '[收藏] Kept');
  await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
  await ask(page, 'a directory of the digest');
});
