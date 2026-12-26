// A board's digest in easy reading on the phone (#325). Since pttbbs c0ce95bf
// the digest is a directory of the board's gem area (bbs.c#enter_digest →
// gem.c#a_menu): easy reading presents it as a list of cards under the App
// Bar's 「文摘」, its items open read-only copies of posts, 「到原文」 jumps to
// the post on its board, and a title search moves the selection to the match.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootNestedShortcutSearch, waitList, waitArticle, hinted, tapCard, nativeBack, waitListAtRest
} = require('../helpers/article_shortcut_search');
const {
  recordHints, recordedHints, holdLeaves, heldLeaves, releaseLeave, holdBackReply, heldBack: heldBackReply
} = require('../helpers/stack_routes');
const { reviewShot } = require('../helpers/shots');
const { installPaintedFrameProbe, waitForSheetSettled, waitRectStable, waitScrollStable } = require('../helpers/layout');

const SCREEN = '#mainContainer';
// The live screen: a page stacked under it keeps a copy of its own.
const LIVE_SCREEN = `${SCREEN}:not([data-stack-layer] *)`;
// The cards of the items: a short list pads the page with blank cards.
// The live list's cards: a page stacked under it keeps its own copy.
const CARDS = `${SCREEN} .listCard[data-list-title]:not([data-stack-layer] *)`;
const text = (page, key) => page.evaluate((k) => window.__i18n(k), key);
const markSent = (page) => page.evaluate(() => { window.__sentMark = window.__gestureSent.length; });
// What was sent, without the list's own cursor parking and its reads.
const sentSinceMark = (page) => page.evaluate(() =>
  window.__gestureSent.slice(window.__sentMark).map((s) => s.replace(/\f/g, ''))
    .filter((s) => s && !s.startsWith('\x1b')));
const listActive = (page) => expect.poll(() => page.evaluate(() =>
  window.__app.listSession.state === 'active' && window.__app.commandQueue.idle && !window.__app.searchInFlight)).toBe(true);
const more = async (page, key) => {
  await page.locator('[data-key="__more"]').tap();
  const entry = page.locator(`[data-key="${key}"]`);
  await expect(entry).toBeVisible();
  await entry.tap();
};
// A list kept alive under the page over it (NavigationStack), shown by Back
// before PTT answers.
const LAYER = '[data-stack-layer="articleList"]:not([data-stack-parked])';
const pages = (page) => page.evaluate(() => window.__app.navigationStack.stack.pages.map((p) => p.kind));
// The titles of the item cards under `root`, and the one the cursor is on.
const cardsUnder = (page, root) => page.evaluate((root) => {
  const layer = root.includes('data-stack-layer');
  const all = [...document.querySelectorAll(`${root} .listCard[data-list-title]`)]
    .filter((card) => layer || !card.closest('[data-stack-layer]'));
  const selected = all.find((card) => card.querySelector('.listCardCursor')?.textContent.trim() === '>');
  return { titles: all.map((card) => card.dataset.listTitle), selected: selected?.dataset.listTitle || null };
}, root);
// Back with PTT's Left held: what shows before PTT answers, then PTT's answer.
// The hold is installed once: installed again it would hold its own sends.
async function heldLeave(page) {
  if (!(await page.evaluate(() => Array.isArray(window.__heldLeaves)))) await holdLeaves(page);
  await nativeBack(page);
  await expect.poll(() => heldLeaves(page)).toBe(1);
}
const surface = (page) => page.evaluate(() => window.__shortcutServer.state.surface);
const gemHeld = (page) => page.evaluate(() => {
  const ls = window.__app.listSession;
  return ls.state === 'active' && ls._renderMode === 'buffer' && ls.isGemList();
});

const MAIN = '.main:not([data-stack-layer])';
const VIEW = `${MAIN} .listBodyView`;
const position = (page) => page.evaluate((root) => {
  const session = window.__app.listSession;
  const view = document.querySelector(root);
  return { topNum: session.readingPosition().topNum, selected: session._selectedNum, scrollTop: Math.round(view.scrollTop) };
}, VIEW);
// Scrolls the list so the card titled `title` is at its top; scrolling moves
// no PTT cursor.
async function scrollToCard(page, title) {
  await page.evaluate(([root, title]) => {
    const view = document.querySelector(root);
    const card = [...view.querySelectorAll('.listCard')].find((node) => node.dataset.listTitle.includes(title));
    view.scrollTop += card.getBoundingClientRect().top - view.getBoundingClientRect().top;
  }, [VIEW, title]);
  await waitScrollStable(page, VIEW);
  await listActive(page);
}
// The card at the top of the list shown (a revealed layer's while it shows)
// and its offset from the list's top.
const TOP_CARD = ([main, layer]) => {
  const shown = document.querySelector(layer);
  const view = shown && shown.offsetParent ? shown.querySelector('.listBodyView') || shown : document.querySelector(`${main} .listBodyView`);
  const top = view?.getBoundingClientRect().top;
  const card = view && [...view.querySelectorAll('.listCard')].find((node) => node.getBoundingClientRect().bottom > top + 1);
  return card ? `${card.dataset.listTitle} @${Math.round(card.getBoundingClientRect().top - top)}` : null;
};
const topCard = (page) => page.evaluate(`(${TOP_CARD})(${JSON.stringify([MAIN, LAYER])})`);
// The top card sampled just before each paint from now on, until read.
async function sampleTopCard(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(`(() => {
    const samples = [];
    const sample = () => samples.push((${TOP_CARD})(${JSON.stringify([MAIN, LAYER])}));
    window.__topCards = { samples, sample };
    window.__paintedFrame.add(sample);
  })()`);
}
const sampledTopCards = (page) => page.evaluate(() => {
  const { samples, sample } = window.__topCards;
  window.__paintedFrame.remove(sample);
  window.__topCards = null;
  return samples;
});

async function openList(page, options = {}) {
  await bootNestedShortcutSearch(page, { startAtMain: true, ...options });
  await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0 });
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.surface = 'list';
    window.__app.onData(server.frame(true));
  });
  await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
  await listActive(page);
  await recordHints(page);
}

async function openDigest(page) {
  await more(page, '__digest');
  await expect.poll(() => surface(page)).toBe('gem');
  await expect.poll(() => gemHeld(page)).toBe(true);
  await listActive(page);
}

test.describe('the digest in easy reading', () => {
  test('More\'s 文摘 shows the digest as cards under 文摘 and the board; Back returns to the list where it was', async ({ page }) => {
    await openList(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
    await markSent(page);
    await openDigest(page);
    expect((await sentSinceMark(page)).filter((s) => !/^\d+\r$/.test(s))).toEqual(['\t']);
    const cards = page.locator(CARDS);
    await expect(cards).toHaveCount(2);
    // Number, title without PTT's ◇, author and date.
    await expect(cards.nth(0)).toContainText('Beta topic');
    await expect(cards.nth(0)).toContainText('alice');
    await expect(cards.nth(0)).toContainText('09/01/26');
    await expect(cards.nth(0)).toContainText('1');
    await expect(cards.nth(1)).toContainText('Delta topic');
    await expect(cards.nth(1)).toContainText('bob');
    await expect(page.locator(LIVE_SCREEN)).not.toContainText('◇');
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText(await text(page, 'mobileToolbar_digest'));
    await expect(page.locator('#mobileAppBar [data-key="__subtitle"]')).toContainText('Test');
    await reviewShot(page, 'digest-list');
    await nativeBack(page);
    await expect.poll(() => surface(page)).toBe('list');
    await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
    await listActive(page);
    expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('Tab on the list opens the digest too', async ({ page }) => {
    await openList(page);
    await page.keyboard.press('Tab');
    await expect.poll(() => surface(page)).toBe('gem');
    await expect.poll(() => gemHeld(page)).toBe(true);
    await expect(page.locator(CARDS)).toHaveCount(2);
  });

  test('a board with no digest: the app says so, PTT\'s notice is dismissed and the list stays', async ({ page }) => {
    await openList(page);
    await page.evaluate(() => { window.__shortcutServer.state.noDigest = true; });
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
    await more(page, '__digest');
    const noDigest = await text(page, 'searchModal_noDigest');
    await expect.poll(() => hinted(page, noDigest)).toBe(true);
    await listActive(page);
    expect(await surface(page)).toBe('list');
    await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
    expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
    expect(await hinted(page, '本看板還沒有文摘')).toBe(false);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('a digest item opens read-only: push, reply and thread jumps are greyed, f/b and copy work; Back returns to the digest, then the list', async ({ page }) => {
    await openList(page, { urls: true });
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await expect.poll(() => surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Delta');
    // Six fixed slots: push and reply stay in place, greyed.
    await expect(page.locator('[data-key="X"]')).toBeDisabled();
    await expect(page.locator('[data-key="__reply"]')).toBeDisabled();
    await page.locator('[data-key="__more"]').tap();
    for (const key of ['[', ']', '=']) await expect(page.locator(`[data-key="__threadNav"] [data-key="${key}"]`)).toBeDisabled();
    for (const key of ['b', 'f']) await expect(page.locator(`[data-key="__threadNav"] [data-key="${key}"]`)).toBeEnabled();
    await expect(page.locator('[data-key="__share"]')).toBeEnabled();
    await expect(page.locator('[data-key="__gemOrigin"]')).toBeEnabled();
    // 文章資訊 needs the board's article list: greyed over a digest item.
    await expect(page.locator('[data-key="__postInfo"]')).toBeDisabled();
    // The sheet has slid in before the shot.
    await expect.poll(() => page.evaluate(() => document.getAnimations()
      .every((a) => a.playState !== 'running' && a.playState !== 'pending')), { intervals: [50] }).toBe(true);
    await reviewShot(page, 'digest-article-more');
    await page.locator('[data-key="__threadNav"] [data-key="b"]').tap();
    await waitArticle(page, 'Beta');
    await nativeBack(page);
    await expect.poll(() => surface(page)).toBe('gem');
    await expect.poll(() => gemHeld(page)).toBe(true);
    await expect(page.locator(CARDS)).toHaveCount(2);
    await nativeBack(page);
    await expect.poll(() => surface(page)).toBe('list');
    await waitList(page, { has: ['Alpha topic', 'Beta topic', 'Delta topic'] });
  });

  // A digest item whose file starts with no header: PTT prints its first line
  // (`W作者: …`) as body text, and gem.c's pager has no post info box (Q) to
  // read the item's details from. The item opens as it is, read-only.
  const watchReopen = (page) => page.evaluate(() => {
    const app = window.__app;
    window.__bugs = [];
    window.__reopenStarted = 0;
    app.debugRecorder = { isRecording: true, log: (tag, info) => tag === 'bug' && window.__bugs.push(info) };
    const start = app.headerlessReopen._start.bind(app.headerlessReopen);
    app.headerlessReopen._start = (...args) => {
      window.__reopenStarted++;
      return start(...args);
    };
  });
  async function expectNothingRead(page) {
    expect((await sentSinceMark(page)).filter((s) => s.includes('Q'))).toEqual([]);
    expect(await page.evaluate(() => window.__reopenStarted)).toBe(0);
    expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
    expect(await page.evaluate(() => window.__bugs)).toEqual([]);
    for (const key of ['headerlessReopen_busy', 'headerlessReopen_failed', 'articleHold_unknownScreen'])
      expect(await hinted(page, await text(page, key))).toBe(false);
  }
  async function expectEcho(page) {
    await expect.poll(() => surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Echo');
    await expect(page.locator(LIVE_SCREEN)).toContainText('W作者: carol');
    // Read-only, and not locked.
    await expect(page.locator('[data-key="X"]')).toBeDisabled();
    await expect(page.locator('[data-key="__more"]')).toBeEnabled();
  }
  // Back shows the digest at once, before PTT answers.
  async function backToDigest(page, digest) {
    await heldLeave(page);
    await expect(page.locator(LAYER)).toBeVisible();
    expect((await cardsUnder(page, LAYER)).titles).toEqual(digest.titles);
    expect(await surface(page)).toBe('gemArticle');
    await releaseLeave(page);
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await expect.poll(() => surface(page)).toBe('gem');
    await expect.poll(() => gemHeld(page)).toBe(true);
  }
  async function openHeaderlessDigest(page) {
    await openList(page, { headerlessDigest: true });
    await openDigest(page);
    const digest = await cardsUnder(page, `${SCREEN} .listBodyView`);
    expect(digest.titles).toEqual(['[Talk] Beta topic', '[Talk] Delta topic', '[Talk] Echo topic']);
    await watchReopen(page);
    await markSent(page);
    return digest;
  }
  const appBar = (page) => page.evaluate(() => ['__title', '__subtitle']
    .map((key) => document.querySelector(`#mobileAppBar [data-key="${key}"]`)?.textContent || ''));

  test('a digest item with no header opens as it is under its card\'s title: nothing read, nothing held; Back shows the digest at once', async ({ page }) => {
    const digest = await openHeaderlessDigest(page);
    await tapCard(page, 'Echo topic');
    await expectEcho(page);
    await expect.poll(() => appBar(page)).toEqual(['[Talk] Echo topic', 'Test']);
    await backToDigest(page, digest);
    await expectNothingRead(page);
  });

  test('f from a digest item onto one with no header opens it as it is; b and Back still work', async ({ page }) => {
    const digest = await openHeaderlessDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__threadNav"] [data-key="f"]').tap();
    await expectEcho(page);
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__threadNav"] [data-key="b"]').tap();
    await waitArticle(page, 'Delta');
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__threadNav"] [data-key="f"]').tap();
    await expectEcho(page);
    await backToDigest(page, digest);
    await expectNothingRead(page);
  });

  test('到原文 is greyed for an item with no URL line', async ({ page }) => {
    await openList(page);
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await page.locator('[data-key="__more"]').tap();
    await expect(page.locator('[data-key="__gemOrigin"]')).toBeDisabled();
  });

  test('到原文 opens the post on its board by its code', async ({ page }) => {
    await openList(page, { urls: true });
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    // A digest item takes no push: no comment bar over it; the post has one.
    await expect(page.locator('#commentBar')).toBeHidden();
    await more(page, '__gemOrigin');
    await expect.poll(() => surface(page)).toBe('article');
    await waitArticle(page, 'Delta');
    await expect(page.locator('#commentBar')).toBeVisible();
    expect(await page.evaluate(() => window.__shortcutServer.state.open.aid)).toBe('1gIeu-3D');
    expect(await hinted(page, '操作逾時')).toBe(false);
    // The item only copies the post: PTT is brought back to it by its digest
    // address, the item's title under the digest, never to the post (#353).
    await expect.poll(() => pages(page)).toEqual(['articleList', 'articleList', 'article', 'article']);
    const addresses = await page.evaluate(() => window.__app.navigationStack.stack.pages.map((p) => p.address));
    expect(addresses[1]).toMatchObject({ kind: 'digest', board: 'Test', path: [], item: null });
    expect(addresses[2]).toMatchObject({ kind: 'digest', board: 'Test', path: [], item: '[Talk] Delta topic' });
    expect(addresses[3]).toMatchObject({ kind: 'article', board: 'Test', aid: '1gIeu-3D' });
  });

  test('a title search in the digest moves the selection to the match', async ({ page }) => {
    await openList(page);
    await openDigest(page);
    expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(1);
    await markSent(page);
    await page.locator('[data-key="__search"]').tap();
    const sheet = page.locator('[data-sheet="search"]');
    await expect(sheet).toBeVisible();
    await sheet.locator('input[name="searchKeyword"]').fill('delta');
    await sheet.locator('input[name="searchKeyword"]').press('Enter');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath[0].cursor)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(2);
    await listActive(page);
    expect((await sentSinceMark(page)).filter((s) => !/^\d+\r$/.test(s))).toEqual(['/delta\r']);
    expect(await surface(page)).toBe('gem');
    await expect(page.locator(CARDS)).toHaveCount(2);
  });

  // PTT reads the keyword as bytes: a keyword the reader types in Chinese
  // finds the item only when it is sent in Big5.
  test('a title search in Chinese finds the item', async ({ page }) => {
    await openList(page);
    await page.evaluate(() => window.__shortcutServer.post({
      aid: '1gIeu-5A', author: 'carol', title: '[閒聊] 測試主題', body: 'Chinese', digest: true
    }));
    await openDigest(page);
    await expect(page.locator(CARDS)).toHaveCount(3);
    await markSent(page);
    await page.locator('[data-key="__search"]').tap();
    const sheet = page.locator('[data-sheet="search"]');
    await expect(sheet).toBeVisible();
    await sheet.locator('input[name="searchKeyword"]').fill('測試');
    await sheet.locator('input[name="searchKeyword"]').press('Enter');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath[0].cursor)).toBe(2);
    await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(3);
    await listActive(page);
    expect((await sentSinceMark(page)).filter((s) => !/^\d+\r$/.test(s))).toEqual(['/\xb4\xfa\xb8\xd5\r']);
  });

  // Tab opens the digest over search results too. Back shows the results at
  // once where the reader left them and keeps them there, as Back from an
  // article read from them does: no frame shows them anywhere else.
  test('Back from the digest opened on search results shows them where they were, every frame', async ({ page }) => {
    await openList(page, { extraArticles: 40 });
    await page.locator('[data-key="__search"]').tap();
    const sheet = page.locator('[data-sheet="search"]');
    await waitForSheetSettled(page, 'search');
    await sheet.locator('.searchKindItem:has(input[value="title"]) label').tap();
    await sheet.locator('input[name="searchKeyword"]').fill('Extra');
    await sheet.locator('input[name="searchKeyword"]').press('Enter');
    await expect(sheet).toHaveCount(0);
    await waitList(page, { has: ['Extra topic 40'], lacks: ['Alpha topic', 'Delta topic'] });
    await listActive(page);
    await scrollToCard(page, 'Extra topic 25');
    const before = await position(page);
    const top = await topCard(page);
    expect(top).toMatch(/Extra topic 25 @/);

    await page.keyboard.press('Tab');
    await expect.poll(() => surface(page)).toBe('gem');
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await sampleTopCard(page);
    await nativeBack(page);
    await expect.poll(() => surface(page)).toBe('list');
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await listActive(page);
    await waitRectStable(page, VIEW);
    await listActive(page);
    const samples = await sampledTopCards(page);
    // Frames before Back took effect still show the digest.
    const shown = samples.slice(samples.findIndex((sample) => /Extra/.test(sample || '')));
    expect(shown.length).toBeGreaterThan(5);
    expect([...new Set(shown)]).toEqual([top]);
    expect(await position(page)).toEqual(before);
    expect(await surface(page)).toBe('list');
    expect(await page.evaluate(() => !!window.__shortcutServer.state.filter)).toBe(true);
    expect(await pages(page)).toEqual(['articleList', 'articleList']);
  });

  test('a directory in the digest shows with a folder mark and opens as a page of its own; Back returns to the digest', async ({ page }) => {
    await openList(page);
    await page.evaluate(() => {
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3B' }, { aid: '1gIeu-3D' }, { aid: '1gIeu-3A' }] }];
    });
    await openDigest(page);
    const cards = page.locator(CARDS);
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(2)).toHaveAttribute('data-gem-dir', '');
    await expect(cards.nth(2)).toContainText('[收藏] Kept');
    await expect(page.locator(LIVE_SCREEN)).not.toContainText('◆');
    await reviewShot(page, 'digest-root-directory');
    await tapCard(page, '[收藏] Kept');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(2)).toContainText('Alpha topic');
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText('[收藏] Kept');
    await reviewShot(page, 'digest-directory');
    await tapCard(page, 'Alpha topic');
    await expect.poll(() => surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Alpha');
    await nativeBack(page);
    await expect.poll(() => surface(page)).toBe('gem');
    await expect.poll(() => gemHeld(page)).toBe(true);
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText('[收藏] Kept');
    await nativeBack(page);
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(1);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText(await text(page, 'mobileToolbar_digest'));
    await expect(cards).toHaveCount(3);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  // gem.c binds Ctrl-W / Ctrl-Y to its own 我在哪 (a_where_am_i): the z path
  // and the title of every level down to the item under the cursor. The app
  // reads it into its sheet and answers vmsg's pause; the directory stays.
  test('我在哪 in a directory shows gem.c\'s path: the z path and every level; the directory stays', async ({ page }) => {
    await openList(page);
    await page.evaluate(() => {
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3A' }] }];
    });
    await openDigest(page);
    await tapCard(page, '[收藏] Kept');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await page.evaluate(() => window.__nativeGridGuard.reset());
    await markSent(page);
    await more(page, '__whereAmI');
    const sheet = page.locator('[data-sheet="whereAmI"]');
    await expect(sheet).toBeVisible();
    const levels = sheet.locator('[data-whereami-level]');
    await expect(levels).toHaveCount(3);
    await expect(levels.nth(0)).toHaveText('◆ [文摘]');
    await expect(levels.nth(1)).toHaveText('3. ◆ [收藏] Kept');
    await expect(levels.nth(2)).toContainText('1. ');
    await expect(levels.nth(2)).toContainText('Alpha topic');
    await expect(sheet.locator('[data-whereami-path]')).toHaveText('z-3-1');
    await page.waitForFunction(() => !window.__app.whereAmI.busy && window.__app.commandQueue.idle);
    expect(await sentSinceMark(page)).toEqual(['\x17', ' ']);
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    expect(await surface(page)).toBe('gem');
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText('[收藏] Kept');
    expect(await page.evaluate(() => window.__nativeGridGuard.hits)).toEqual([]);
    expect(await hinted(page, await text(page, 'whereAmI_unavailable'))).toBe(false);
  });

  // Live layers (#325 M2): the digest stacks over the list it was opened
  // from, an item over the digest and a directory over its parent, as an
  // article over its list does; Back shows the page below at once.
  test('Back from a digest item shows the digest at once, and Back from the digest the list, before PTT answers', async ({ page }) => {
    await openList(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
    const list = await cardsUnder(page, `${SCREEN} .listBodyView`);
    await openDigest(page);
    await expect.poll(() => pages(page)).toEqual(['articleList', 'articleList']);
    const digest = await cardsUnder(page, `${SCREEN} .listBodyView`);
    expect(digest.titles).toEqual(['[Talk] Beta topic', '[Talk] Delta topic']);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await expect.poll(() => pages(page)).toEqual(['articleList', 'articleList', 'article']);
    // The previous item replaces the one read, over the same digest.
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__threadNav"] [data-key="b"]').tap();
    await waitArticle(page, 'Beta');
    await expect.poll(() => pages(page)).toEqual(['articleList', 'articleList', 'article']);

    await heldLeave(page);
    await expect(page.locator(LAYER)).toBeVisible();
    expect((await cardsUnder(page, LAYER)).titles).toEqual(digest.titles);
    expect(await surface(page)).toBe('gemArticle');
    await releaseLeave(page);
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await expect.poll(() => surface(page)).toBe('gem');
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    expect(await pages(page)).toEqual(['articleList', 'articleList']);

    await heldLeave(page);
    await expect(page.locator(LAYER)).toBeVisible();
    expect(await cardsUnder(page, LAYER)).toEqual(list);
    expect(await surface(page)).toBe('gem');
    await releaseLeave(page);
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await expect.poll(() => surface(page)).toBe('list');
    await listActive(page);
    expect(await cardsUnder(page, `${SCREEN} .listBodyView`)).toEqual(list);
    expect(await pages(page)).toEqual(['articleList']);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('a directory stacks over its parent: Back shows the parent at once', async ({ page }) => {
    await openList(page);
    await page.evaluate(() => {
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3A' }] }];
    });
    await openDigest(page);
    const digest = await cardsUnder(page, `${SCREEN} .listBodyView`);
    await tapCard(page, '[收藏] Kept');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await expect.poll(() => pages(page)).toEqual(['articleList', 'articleList', 'articleList']);

    await heldLeave(page);
    await expect(page.locator(LAYER)).toBeVisible();
    expect((await cardsUnder(page, LAYER)).titles).toEqual(digest.titles);
    expect(await page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    await releaseLeave(page);
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(1);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    expect(await pages(page)).toEqual(['articleList', 'articleList']);
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText(await text(page, 'mobileToolbar_digest'));
  });

  // Routes back (#325 M2): the mailbox opened from the inbox over a gem page,
  // and 到原文 over a gem item, keep that page alive under them. Back reveals
  // it at once while PTT is brought back to it: the board (`s<board>⏎`), Tab
  // to its digest, then each directory and the item by its number and →.
  const MAILS = [{ from: 'erin', date: '11/12', title: '借書的事情', mark: '+' }];
  const APP_BAR_INBOX = '.messageInboxInline';
  const ARTICLE_LAYER = '[data-stack-layer="article"]';
  const shownLayer = (layer) => `${layer}:not([data-stack-parked]):not([inert])`;
  const sent = (page) => page.evaluate(() => window.__gestureSent.join(''));
  const clearSent = (page) => page.evaluate(() => { window.__gestureSent.length = 0; });
  const stackPages = (page) => page.evaluate(() => window.__app.navigationStack.stack.pages
    .map((p) => [p.kind, p.jumpBack ? p.jumpBack.kind + ':' + (p.jumpBack.aid || p.jumpBack.board) : null]));
  const settled = (page) => page.waitForFunction(() => {
    const app = window.__app;
    return !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]') && app.commandQueue.idle &&
      !app.buf._settleTimer && (app.buf.pageState !== 2 || app.listSession.state === 'active');
  });
  const mailListShown = (page) => page.waitForFunction(() => {
    const app = window.__app;
    const ls = app.listSession;
    return app.buf.pageState === 2 && ls.state === 'active' && ls._renderMode === 'buffer' && ls.isMailList() &&
      app.commandQueue.idle && !app.buf._settleTimer &&
      !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]');
  });
  async function tapNewMail(page) {
    await page.locator(`${APP_BAR_INBOX} [data-inbox-bell]`).tap();
    const item = page.locator(`${APP_BAR_INBOX} [data-inbox-open-mail]`);
    await expect(item).toBeVisible();
    await item.tap();
  }
  async function mailboxList(page, options = {}) {
    await bootNestedShortcutSearch(page, { loggedIn: true, mailbox: MAILS, ...options });
    await ptt.sendKey(page, 'ArrowLeft');
    await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
    await settled(page);
    await expect(page.locator(`${APP_BAR_INBOX} [data-inbox-bell]`)).toBeVisible();
    await recordHints(page);
  }
  // The mailbox over the page shown, then Back: the page's layer shows at
  // once, and PTT is brought back to it.
  async function mailboxAndBack(page, layer) {
    await clearSent(page);
    await tapNewMail(page);
    await mailListShown(page);
    expect(await recordedHints(page)).toEqual([]);
    await clearSent(page);
    const release = await holdBackReply(page);
    await nativeBack(page);
    await heldBackReply(page);
    await expect(page.locator(shownLayer(layer))).toBeVisible();
    await release();
    await expect(page.locator(layer)).toHaveCount(0, { timeout: 10000 });
    await settled(page);
  }

  test('the mailbox over the digest: Back reveals the digest while PTT goes to the board and Tab', async ({ page }) => {
    await mailboxList(page);
    await openDigest(page);
    const digest = await cardsUnder(page, `${SCREEN} .listBodyView`);
    await clearSent(page);
    await tapNewMail(page);
    await mailListShown(page);
    expect(await stackPages(page)).toEqual([['articleList', null], ['articleList', 'gem:Test'], ['articleList', null]]);
    await clearSent(page);
    const release = await holdBackReply(page);
    await nativeBack(page);
    await heldBackReply(page);
    await expect(page.locator(shownLayer(LAYER))).toBeVisible();
    expect((await cardsUnder(page, shownLayer(LAYER))).titles).toEqual(digest.titles);
    await release();
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    await expect.poll(() => gemHeld(page)).toBe(true);
    expect(await surface(page)).toBe('gem');
    expect(await sent(page)).toMatch(/sTest\r[^]*\t/);
    expect((await cardsUnder(page, `${SCREEN} .listBodyView`)).titles).toEqual(digest.titles);
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText(await text(page, 'mobileToolbar_digest'));
    expect(await stackPages(page)).toEqual([['articleList', null], ['articleList', null]]);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('the mailbox over a directory: Back reveals it while PTT goes to the digest, then the directory by its title at its number', async ({ page }) => {
    await mailboxList(page);
    await page.evaluate(() => {
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3A' }] }];
    });
    await openDigest(page);
    await tapCard(page, '[收藏] Kept');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await mailboxAndBack(page, LAYER);
    await expect.poll(() => gemHeld(page)).toBe(true);
    expect(await page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    expect(await sent(page)).toMatch(/sTest\r[^]*\t[^]*3\r[^]*\x1b\[C/);
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText('[收藏] Kept');
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('the mailbox over a digest item: Back reveals the item while PTT opens it again by its title at its number, still read-only', async ({ page }) => {
    await mailboxList(page);
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await settled(page);
    await mailboxAndBack(page, ARTICLE_LAYER);
    expect(await surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Delta');
    expect(await sent(page)).toMatch(/sTest\r[^]*\t[^]*2\r/);
    await expect(page.locator('[data-key="X"]')).toBeDisabled();
    await expect(page.locator('[data-key="__reply"]')).toBeDisabled();
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  // The digest changed while the mailbox was shown (#325): the route goes by
  // the item's title, its old number only where it looks first.
  const NOT_FOLLOWED = /PTT 沒有跟著回到這一頁|PTT did not follow/;
  async function itemThenMailbox(page) {
    await mailboxList(page);
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await settled(page);
    await clearSent(page);
    await tapNewMail(page);
    await mailListShown(page);
  }

  test('the mailbox over a digest item that moved up: Back opens that item again, found by its title', async ({ page }) => {
    await itemThenMailbox(page);
    // Beta left the digest: Delta is item 1 now, and there is no item 2.
    await page.evaluate(() => { window.__shortcutServer.state.deleted.add('1gIeu-3B'); });
    await clearSent(page);
    await nativeBack(page);
    await expect(page.locator(ARTICLE_LAYER)).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    expect(await surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Delta');
    expect(await sent(page)).toMatch(/sTest\r[^]*\t[^]*2\r[^]*1\r[^]*\r/);
    await expect(page.locator('[data-key="__reply"]')).toBeDisabled();
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('the mailbox over a digest item that left the digest: Back keeps the item shown, stalled, and opens nothing', async ({ page }) => {
    await itemThenMailbox(page);
    await page.evaluate(() => { window.__shortcutServer.state.deleted.add('1gIeu-3D'); });
    await clearSent(page);
    await page.evaluate(() => { window.__hints.length = 0; });
    await nativeBack(page);
    // Notices are brief and one replaces another: read what was shown, in order.
    await expect.poll(() => recordedHints(page).then(hints => hints.some(hint => NOT_FOLLOWED.test(hint))), { timeout: 10000 }).toBe(true);
    await expect(page.locator(shownLayer(ARTICLE_LAYER))).toBeVisible();
    // PTT is left on the digest: no item was opened in Delta's place.
    expect(await surface(page)).toBe('gem');
    expect(await sent(page)).toMatch(/sTest\r[^]*\t[^]*2\r/);
    // No → and no ⏎ of its own after the Tab: only the number jump.
    expect(await sent(page)).not.toMatch(/\t[^]*(\x1b\[C|\D\r)/);
    expect(await hinted(page, '原生畫面')).toBe(false);
    // The digest list under the stalled item takes PTT's digest back in easy
    // reading, out of sight. The reader still sees the item, so nothing tells
    // them they are back on the list: the stall's message stays the last word.
    await expect.poll(() => page.evaluate(() => window.__app.listSession.state), { timeout: 10000 }).toBe('active');
    await expect(page.locator(shownLayer(ARTICLE_LAYER))).toBeVisible();
    expect(await page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(true);
    const hints = await recordedHints(page);
    expect(hints.at(-1)).toMatch(NOT_FOLLOWED);
    expect(hints.filter(hint => hint.includes('操作完成'))).toEqual([]);
  });

  // An item read by b has no digest address: the app cannot tell PTT how to
  // reach it again. The mailbox still opens over it, and Back reveals it as
  // a page PTT cannot follow, with nothing sent for it (#325).
  test('the mailbox over a digest item read by b: Back reveals it, stalled, and sends nothing for it', async ({ page }) => {
    await mailboxList(page);
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__threadNav"] [data-key="b"]').tap();
    await waitArticle(page, 'Beta');
    await settled(page);
    await clearSent(page);
    await tapNewMail(page);
    await mailListShown(page);
    expect((await stackPages(page)).slice(-2)).toEqual([['article', 'none:undefined'], ['articleList', null]]);
    await clearSent(page);
    await nativeBack(page);
    await expect(page.locator(shownLayer(ARTICLE_LAYER))).toBeVisible();
    await expect(page.locator('.ListHint')).toContainText(/PTT 沒有跟著回到這一頁，可繼續返回上一頁|PTT did not follow/, { timeout: 10000 });
    expect(await sent(page)).toBe('');
    expect(await surface(page)).toBe('mailList');
    expect(await hinted(page, '原生畫面')).toBe(false);
  });

  // Two quick Backs from the mailbox (#325): the second, made before PTT has
  // answered the first, reveals the page below at once, and PTT ends on that
  // page, with nothing said.
  const DIGEST_LAYER = (title) => page => page.locator(shownLayer(LAYER), { hasText: title });
  async function twoQuickBacks(page, first) {
    await clearSent(page);
    await page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
    await nativeBack(page);
    await expect(first(page)).toBeVisible();
    await nativeBack(page);
    await expect(DIGEST_LAYER('Delta topic')(page)).toBeVisible();
    await expect(first(page)).toHaveCount(0);
    await page.evaluate(() => window.__shortcutServer.releaseResponses());
    await expect(page.locator('[data-stack-layer]:not([data-stack-parked])')).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    await expect.poll(() => gemHeld(page)).toBe(true);
    expect(await surface(page)).toBe('gem');
    expect(await page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(1);
    expect((await cardsUnder(page, `${SCREEN} .listBodyView`)).titles.join(' ')).toContain('Delta topic');
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText(await text(page, 'mobileToolbar_digest'));
    expect(await stackPages(page)).toEqual([['articleList', null], ['articleList', null]]);
    expect(await hinted(page, '操作逾時')).toBe(false);
    expect(await hinted(page, 'PTT 沒有跟著')).toBe(false);
  }

  test('two quick Backs from the mailbox over a directory reveal the directory, then the digest, and PTT ends on the digest', async ({ page }) => {
    await mailboxList(page);
    await page.evaluate(() => {
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3A' }] }];
    });
    await openDigest(page);
    await tapCard(page, '[收藏] Kept');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await tapNewMail(page);
    await mailListShown(page);
    await twoQuickBacks(page, DIGEST_LAYER('Alpha topic'));
  });

  test('two quick Backs from the mailbox over a digest item reveal the item, then the digest, and PTT ends on the digest', async ({ page }) => {
    await itemThenMailbox(page);
    await twoQuickBacks(page, page => page.locator(shownLayer(ARTICLE_LAYER)));
  });

  // A digest item read by b, the page without a route back, then the mailbox.
  async function itemReadByB(page, options) {
    await mailboxList(page, options);
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__threadNav"] [data-key="b"]').tap();
    await waitArticle(page, 'Beta');
    await settled(page);
  }

  test('two quick Backs from the mailbox over a digest item read by b: the item, stalled, then the digest, and PTT ends on the digest', async ({ page }) => {
    await itemReadByB(page);
    await tapNewMail(page);
    await mailListShown(page);
    await twoQuickBacks(page, page => page.locator(shownLayer(ARTICLE_LAYER)));
    // Nothing was sent for the item read by b: PTT went to the digest only.
    expect(await sent(page)).toMatch(/sTest\r[^]*\t/);
  });

  // Three quick Backs from a mail read in the mailbox over the item read by b
  // (#325): the mailbox, the item and the digest are revealed at once. Once
  // PTT is back in the mailbox, the item, which has no route back, is passed:
  // PTT is brought to the digest by its address, as after a first Back to
  // the item, and does not stay in the mailbox.
  test('three quick Backs from a mail over a digest item read by b: PTT ends on the digest', async ({ page }) => {
    await itemReadByB(page);
    await tapNewMail(page);
    await mailListShown(page);
    await tapCard(page, '借書的事情');
    await expect.poll(() => surface(page)).toBe('mailRead');
    await expect.poll(() => page.evaluate(() => !!window.__app.easyReading._readingMail())).toBe(true);
    await settled(page);
    await clearSent(page);
    await page.evaluate(() => { window.__hints.length = 0; window.__shortcutServer.state.holdResponses = true; });
    await nativeBack(page);
    await expect(page.locator(shownLayer(LAYER), { hasText: '借書的事情' })).toBeVisible();
    await nativeBack(page);
    await expect(page.locator(shownLayer(ARTICLE_LAYER))).toBeVisible();
    await nativeBack(page);
    await expect(DIGEST_LAYER('Delta topic')(page)).toBeVisible();
    await page.evaluate(() => window.__shortcutServer.releaseResponses());
    await expect(page.locator('[data-stack-layer]:not([data-stack-parked])')).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    await expect.poll(() => gemHeld(page)).toBe(true);
    expect(await surface(page)).toBe('gem');
    expect(await page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(1);
    expect(await stackPages(page)).toEqual([['articleList', null], ['articleList', null]]);
    // The mail was left by ←, then PTT went to the digest: board, then Tab.
    expect(await sent(page)).toMatch(/^\x1b\[D[^]*sTest\r[^]*\t/);
    expect(await hinted(page, 'PTT 沒有跟著')).toBe(false);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  // The mailbox turned out empty (#325): PTT is left on its main menu. The
  // item read by b has no route back, so it stays on screen, as the page a
  // Back from the mailbox would reveal: stalled, with nothing sent for it.
  test('an empty mailbox over a digest item read by b: the item stays, stalled, and PTT is not sent back to it', async ({ page }) => {
    await itemReadByB(page, { homeMenu: true });
    await page.evaluate(() => { window.__shortcutServer.state.mails = []; });
    await clearSent(page);
    await tapNewMail(page);
    const emptyNoRoute = await text(page, 'mailJump_emptyNoRoute');
    await expect.poll(() => recordedHints(page)).toContain(emptyNoRoute);
    await expect(page.locator(shownLayer(ARTICLE_LAYER))).toBeVisible();
    await expect(page.locator(shownLayer(ARTICLE_LAYER))).toContainText('Beta');
    // The empty mailbox's message is the page's one not-followed message.
    expect((await recordedHints(page)).at(-1)).toBe(emptyNoRoute);
    expect(await recordedHints(page)).not.toContain(await text(page, 'stack_pttNotFollowingNoRetry'));
    expect(await page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(true);
    expect(await page.evaluate(() => window.__app.articleHold?.held || false)).toBe(false);
    expect(await surface(page)).toBe('main');
    expect(await sent(page)).not.toContain('sTest');
    // Back reveals the digest and brings PTT to it.
    await clearSent(page);
    await nativeBack(page);
    await expect(DIGEST_LAYER('Delta topic')(page)).toBeVisible();
    await expect(page.locator('[data-stack-layer]:not([data-stack-parked])')).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    await expect.poll(() => gemHeld(page)).toBe(true);
    expect(await sent(page)).toMatch(/sTest\r[^]*\t/);
    expect(await hinted(page, '原生畫面')).toBe(false);
  });

  // From a digest item, ← shows its directory before Ctrl+Z m: the list the
  // run passes leaves on the same frame as PTT's empty-mailbox notice.
  test('an empty mailbox over a digest item: the item stays while PTT opens it again', async ({ page }) => {
    await mailboxList(page, { homeMenu: true });
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await settled(page);
    await page.evaluate(() => { window.__shortcutServer.state.mails = []; });
    await clearSent(page);
    await tapNewMail(page);
    await expect.poll(() => recordedHints(page)).toContain('信箱裡沒有信');
    await expect(page.locator('[data-stack-layer]:not([data-stack-parked])')).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    await expect.poll(() => surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Delta');
    expect(await sent(page)).toMatch(/\x1b\[D[^]*\x1am[^]* [^]*sTest\r[^]*\t[^]*2\r/);
    await expect(page.locator('[data-key="__reply"]')).toBeDisabled();
    expect(await hinted(page, '開不了信箱')).toBe(false);
  });

  // PTT's digest changed behind the cards (#325): the row at the tapped card's
  // number is another item now. The tap opens nothing and says so.
  test('a digest card tapped after the digest changed: the notice says so, and nothing is opened', async ({ page }) => {
    await openList(page);
    await page.evaluate(() => {
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3A' }] }];
    });
    await openDigest(page);
    // Beta leaves PTT's digest: its item 2 is the directory now.
    await page.evaluate(() => { window.__shortcutServer.state.gemPath[0].items.splice(0, 1); });
    await markSent(page);
    await tapCard(page, 'Delta topic');
    await expect.poll(() => recordedHints(page)).toContainEqual(expect.stringContaining('精華區已更新'));
    await listActive(page);
    expect(await surface(page)).toBe('gem');
    expect(await page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(1);
    // The number jump only: no ⏎ opened what PTT's cursor is on.
    expect((await sentSinceMark(page)).join('')).not.toMatch(/2\r[^]*\r/);
    await expect(page.locator(CARDS, { hasText: 'Delta topic' })).toBeVisible();
    expect(await hinted(page, '原生畫面')).toBe(false);
  });

  // A gem page at a later item: PTT's Tab and → put its cursor on the first
  // item again (gem.c#a_menu); the list Back revealed takes the page back as
  // the reader left it and brings PTT's cursor to its selection.
  const LATER = { extraArticles: 30, digestExtras: true };
  async function laterItem(page) {
    await page.keyboard.press('End');
    await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum)).toBeGreaterThan(20);
    await listActive(page);
    await waitScrollStable(page, VIEW);
    await waitListAtRest(page);
    const before = await position(page);
    expect(before.scrollTop).toBeGreaterThan(0);
    return before;
  }
  const gemCursor = (page) => page.evaluate(() => {
    const path = window.__shortcutServer.state.gemPath;
    return path[path.length - 1].cursor + 1;
  });

  test('the mailbox over the digest at a later item: Back keeps the selection and the view, and PTT\'s cursor on it', async ({ page }) => {
    await mailboxList(page, LATER);
    await openDigest(page);
    const before = await laterItem(page);
    await mailboxAndBack(page, LAYER);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await waitScrollStable(page, VIEW);
    expect(await position(page)).toEqual(before);
    expect(await gemCursor(page)).toBe(before.selected);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('the mailbox over a directory at a later item: Back keeps the selection and the view', async ({ page }) => {
    await mailboxList(page, { extraArticles: 30 });
    await page.evaluate(() => {
      const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      const items = Array.from({ length: 30 }, (_, index) => ({ aid: '1gIeu-4' + alphabet[index] }));
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items }];
    });
    await openDigest(page);
    await tapCard(page, '[收藏] Kept');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    const before = await laterItem(page);
    await mailboxAndBack(page, LAYER);
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await waitScrollStable(page, VIEW);
    expect(await page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
    expect(await position(page)).toEqual(before);
    expect(await gemCursor(page)).toBe(before.selected);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('the mailbox over a later digest item: Back to the item, then Back to the digest where it was', async ({ page }) => {
    await mailboxList(page, LATER);
    await openDigest(page);
    const before = await laterItem(page);
    await tapCard(page, 'Extra topic 30');
    await waitArticle(page, 'Extra 30');
    await settled(page);
    await mailboxAndBack(page, ARTICLE_LAYER);
    expect(await surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Extra 30');
    await nativeBack(page);
    await expect(page.locator(LAYER)).toHaveCount(0, { timeout: 10000 });
    await expect.poll(() => surface(page)).toBe('gem');
    await expect.poll(() => gemHeld(page)).toBe(true);
    await listActive(page);
    await waitScrollStable(page, VIEW);
    expect(await position(page)).toEqual(before);
    expect(await gemCursor(page)).toBe(before.selected);
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  test('Back from the post 到原文 opened shows the digest item at once, and PTT opens it again', async ({ page }) => {
    await openList(page, { urls: true });
    await openDigest(page);
    await tapCard(page, 'Delta topic');
    await waitArticle(page, 'Delta');
    await settled(page);
    await more(page, '__gemOrigin');
    await expect.poll(() => surface(page)).toBe('article');
    await settled(page);
    expect((await stackPages(page)).slice(-2)).toEqual([['article', 'gem:Test'], ['article', null]]);
    await clearSent(page);
    // The post is left by its board (s), not by ←: every send is held.
    await page.evaluate(() => {
      const send = window.__stubWSSent;
      const held = [];
      window.__heldSends = held;
      window.__stubWSSent = (data) => { held.push(data); };
      window.__releaseSends = () => { window.__stubWSSent = send; held.splice(0).forEach(send); };
    });
    await nativeBack(page);
    await expect.poll(() => page.evaluate(() => window.__heldSends.length)).toBeGreaterThan(0);
    await expect(page.locator(shownLayer(ARTICLE_LAYER))).toBeVisible();
    await expect(page.locator('#commentBar')).toBeHidden();
    expect(await surface(page)).toBe('article');
    await page.evaluate(() => window.__releaseSends());
    await expect(page.locator(ARTICLE_LAYER)).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    expect(await surface(page)).toBe('gemArticle');
    expect(await sent(page)).toMatch(/sTest\r[^]*\t[^]*2\r/);
    await waitArticle(page, 'Delta');
    await expect(page.locator('[data-key="X"]')).toBeDisabled();
    await expect(page.locator('#commentBar')).toBeHidden();
    expect(await hinted(page, '操作逾時')).toBe(false);
  });

  // A digest item is no post on the board's list, and the post 到原文 opens
  // is reached by its code (owner decision): nothing follows either, so no
  // next-article card ends the item, the post, or the item after Back.
  test('Back from the post 到原文 opened: neither the post nor the digest item ends with a next article', async ({ page }) => {
    await openList(page, { urls: true });
    await openDigest(page);
    await tapCard(page, 'Beta topic');
    await waitArticle(page, 'Beta');
    await settled(page);
    await expect(page.locator('#nextArticleCard')).toBeHidden();
    await more(page, '__gemOrigin');
    await expect.poll(() => surface(page)).toBe('article');
    await waitArticle(page, 'Beta');
    await settled(page);
    // The post was reached by its code from the item: it has none either.
    await expect(page.locator('#nextArticleCard')).toBeHidden();
    await nativeBack(page);
    await expect(page.locator(ARTICLE_LAYER)).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    expect(await surface(page)).toBe('gemArticle');
    await waitArticle(page, 'Beta');
    await expect(page.locator('#nextArticleCard')).toBeHidden();
    expect(await hinted(page, '操作逾時')).toBe(false);
  });
});
