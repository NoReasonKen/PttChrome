// The next-article card on an article opened from search results, after a
// jump by article code (AID) from it and Back. The jump goes through the
// board's full list (s<board>⏎ #AID⏎ ⏎), so PTT has left the results, and
// Back brings PTT to the article by its code over that full list while the
// article's layer is revealed over the results layer. The card still offers
// the next result of the list the reader saw: ← from the article lands on the
// full list, the results' search runs again there (as Back does for a
// results layer), the row is found among the results by its identity and
// opened; Back then reveals the results. When PTT turns the search down, the
// article stays held with a switch-article notice, and Back and a pull work
// from the full list. The article reached by its code was opened from no
// list: no card shows on it.
//
// The controlled PTT of helpers/thread_jump.js: a 1200-article board 'Test'
// whose articles 1100, 1105, …, 1195 match the title search 'Hot'.
const { test, expect } = require('@playwright/test');
const { bootThreadBoard, listActive } = require('../helpers/thread_jump');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { waitForSheetSettled } = require('../helpers/layout');

const MAIN = '.main:not([data-stack-layer])';
const RESULT_NUMS = Array.from({ length: 20 }, (_, i) => 1100 + 5 * i);
// Each ends with its URL line, so the jump reads the code of the article left
// from the article itself.
const HOT = RESULT_NUMS.map(num => ({ num, author: 'poster', date: '11/20', title: `[Talk] Hot topic ${num}`, url: true }));
// A: opened from the results; B: reached from A by its code, a result too.
const OPEN = 1165;
const JUMPED = 1185;
const NEXT = 1170;
// PTT did not follow the Back: the layer would stay up with this notice.
const NOT_FOLLOWED = /did not follow/;

const card = page => page.locator('#nextArticleCard');
const listCards = page => page.locator(`${MAIN} .listCard`);
const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active)).toBe(true);
const opened = page => page.evaluate(() => {
  const { state } = window.__threadServer;
  return { surface: state.surface, title: state.open.title };
});
// Which list PTT keeps, whatever screen it shows.
const pttList = page => page.evaluate(() => {
  const { state } = window.__threadServer;
  return state.filter != null || state.byAuthor != null || state.preds.length ? 'results' : 'full';
});
const held = page => page.evaluate(() => window.__app.articleHold.held);
const body = num => `Body of article ${num} by poster`;
const pull = page => page.evaluate(() => window.__app.screenRefresh.refresh('pull'));
const refuseSearch = (page, on) => page.evaluate(on => { window.__threadServer.state.refuseSearch = on; }, on);

async function titleSearch(page, value) {
  const sheet = page.locator('[data-sheet="search"]');
  await page.locator('[data-key="__search"]').tap();
  await waitForSheetSettled(page, 'search');
  await sheet.locator('.searchKindItem:has(input[value="title"]) label').tap();
  await sheet.locator('input[name="searchKeyword"]').fill(value);
  await sheet.getByRole('button', { name: await page.evaluate(() => window.__i18n('searchModal_confirm')) }).tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => pttList(page)).toBe('results');
  await listActive(page);
}

// The article opened by its code from the article's More sheet.
async function jumpByCode(page, num) {
  const code = await page.evaluate(num => window.__threadServer.aidOf(window.__threadServer.articles[num - 1]), num);
  await page.locator('#mobileToolbar [data-key="__more"]').tap();
  await page.locator('[data-key="__aidJump"]').tap();
  const sheet = page.locator('[data-sheet="aidJump"]');
  await expect(sheet).toBeVisible();
  await page.locator('input[name="aidCode"]').fill(code);
  await page.locator('input[name="aidCode"]').press('Enter');
  await expect(sheet).toHaveCount(0);
}

// Article A read to its end from the title results; B reached from it by its
// code; then Back to A, the card offering the next result.
async function backToCardAfterJump(page) {
  await bootThreadBoard(page, { open: OPEN, fromList: true, stayOnList: true, nextArticle: true, thread: HOT });
  await titleSearch(page, 'Hot');
  await listCards(page).filter({ hasText: `Hot topic ${OPEN}` }).tap();
  await expect.poll(() => page.locator(MAIN).innerText()).toContain(body(OPEN));
  await expect(card(page)).toContainText(`Hot topic ${NEXT}`);
  await idle(page);
  await jumpByCode(page, JUMPED);
  await expect.poll(() => opened(page)).toEqual({ surface: 'article', title: `[Talk] Hot topic ${JUMPED}` });
  await expect.poll(() => page.locator(MAIN).innerText()).toContain(body(JUMPED));
  await idle(page);
  // PTT left the results on the way.
  expect(await pttList(page)).toBe('full');
  await page.goBack();
  await expect.poll(() => opened(page)).toEqual({ surface: 'article', title: `[Talk] Hot topic ${OPEN}` });
  await expect.poll(() => page.evaluate(() => !document.querySelector('[data-stack-layer]:not([data-stack-parked])'))).toBe(true);
  await expect.poll(() => page.locator(MAIN).innerText()).toContain(body(OPEN));
  await idle(page);
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(`Hot topic ${NEXT}`);
  expect(await pttList(page)).toBe('full');
  await recordHints(page);
}

// Back reveals the title results at once as a live layer (never the dark
// fallback), and PTT follows behind them, to the results.
async function backRevealsResults(page) {
  await page.evaluate(() => {
    window.__reveals = { layer: false, fallback: false };
    const has = (node, selector) => node.nodeType === 1 && (node.matches(selector) || !!node.querySelector(selector));
    window.__revealWatch = new MutationObserver(records => {
      if (document.querySelector('[data-stack-layer="articleList"]:not([data-stack-parked])')) window.__reveals.layer = true;
      records.forEach(record => record.addedNodes.forEach(node => {
        if (has(node, '[data-article-exit-underlay][data-preview="fallback"]')) window.__reveals.fallback = true;
      }));
    });
    window.__revealWatch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-stack-parked'] });
  });
  await page.goBack();
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.articleGestures.stack.handingOff &&
    !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]'))).toBe(true);
  expect(await page.evaluate(() => { window.__revealWatch.disconnect(); return window.__reveals; })).toEqual({ layer: true, fallback: false });
  await idle(page);
  expect(await opened(page)).toMatchObject({ surface: 'list' });
  expect(await pttList(page)).toBe('results');
  await expect(listCards(page).filter({ hasText: `Hot topic ${NEXT}` })).toHaveCount(1);
  // Only results: no article of the full list.
  await expect(listCards(page).filter({ hasText: 'Filler' })).toHaveCount(0);
  expect(await held(page)).toBe(false);
  expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
}

test.describe('the next-article card after a jump by article code', () => {
  test('the article reached by its code shows no card', async ({ page }) => {
    await bootThreadBoard(page, { open: OPEN, fromList: true, stayOnList: true, nextArticle: true, thread: HOT });
    await titleSearch(page, 'Hot');
    await listCards(page).filter({ hasText: `Hot topic ${OPEN}` }).tap();
    await expect(card(page)).toContainText(`Hot topic ${NEXT}`);
    await idle(page);
    await jumpByCode(page, JUMPED);
    await expect.poll(() => page.locator(MAIN).innerText()).toContain(body(JUMPED));
    await idle(page);
    // Read to its end, as the card needs.
    await expect.poll(() => page.evaluate(() => window.__app.easyReading.easyReadingReachedPageEnd)).toBe(true);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(card(page)).toBeHidden();
  });

  test('back on the article left, the card opens the next result: the search runs again, and Back reveals the results', async ({ page }) => {
    await backToCardAfterJump(page);
    await card(page).tap();
    await expect.poll(() => opened(page)).toEqual({ surface: 'article', title: `[Talk] Hot topic ${NEXT}` });
    await expect.poll(() => page.locator(MAIN).innerText()).toContain(body(NEXT));
    await idle(page);
    expect(await held(page)).toBe(false);
    expect(await pttList(page)).toBe('results');
    // Its card offers the result after it.
    await expect(card(page)).toContainText(`Hot topic ${NEXT + 5}`);
    await backRevealsResults(page);
  });

  test('PTT turns the search down: the article stays held with the switch notice; Back reveals the results and PTT follows', async ({ page }) => {
    await backToCardAfterJump(page);
    await refuseSearch(page, true);
    await card(page).tap();
    const notice = await page.evaluate(() => window.__i18n('openRow_searchNotRepeated'));
    await expect.poll(() => recordedHints(page)).toContain(notice);
    await idle(page);
    expect(await held(page)).toBe(true);
    // Stopped on the verified full list, A still shown over the results layer.
    expect(await opened(page)).toMatchObject({ surface: 'list' });
    expect(await pttList(page)).toBe('full');
    await expect(page.locator('[data-stack-layer]').filter({ hasText: body(OPEN) })).toBeVisible();
    expect((await recordedHints(page)).filter(h => /AID/.test(h))).toEqual([]);
    await refuseSearch(page, false);
    await backRevealsResults(page);
  });

  test('PTT turns the search down, then a pull reads the article again from the results, and Back reveals them', async ({ page }) => {
    await backToCardAfterJump(page);
    await refuseSearch(page, true);
    await card(page).tap();
    await expect.poll(() => recordedHints(page)).toContain(await page.evaluate(() => window.__i18n('openRow_searchNotRepeated')));
    await idle(page);
    expect(await held(page)).toBe(true);
    await refuseSearch(page, false);
    await pull(page);
    await expect.poll(() => opened(page)).toEqual({ surface: 'article', title: `[Talk] Hot topic ${OPEN}` });
    await expect.poll(() => page.locator(MAIN).innerText()).toContain(body(OPEN));
    await idle(page);
    expect(await held(page)).toBe(false);
    expect(await pttList(page)).toBe('results');
    await expect(card(page)).toContainText(`Hot topic ${NEXT}`);
    await backRevealsResults(page);
  });
});
