// The poll results on the desktop (#301, #546): `R` and 投票結果 in the context menu
// of the easy-reading article list. Either sends PTT's `R` (bbs.c
// #bbs_cmd_poll_results → poll.c#poll_results: more(results, YEA), a pmore page with
// its footer prompt); the app reads the pages and shows them as one text, a page of
// its own, 80 columns at the reader's size. PTT's pager never shows. A board without
// results makes PTT wait in a vmsg banner over the list: its message is the hint, and
// no page shows. The shapes are derived from the pttbbs source; no real result screen
// has been seen. The phone is in mobile_poll_results.offline.spec.js.
//
// The list is the controlled PTT of helpers/article_shortcut_search.js, its pager
// helpers/poll_pager.js.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootNestedShortcutSearch, waitList, waitArticle, hinted } = require('../helpers/article_shortcut_search');
const { recordHints } = require('../helpers/stack_routes');
const { installPaintedFrameProbe } = require('../helpers/layout');
const { rightClickElement } = require('../helpers/real_input');
const { reviewShot } = require('../helpers/shots');

const LEFT = '\x1b[D';
const PGDN = '\x1b[6~';
const text = (page, key) => page.evaluate((k) => window.__i18n(k), key);
const pollPage = (page) => page.locator('[data-local-page="polls"]');
const markSent = (page) => page.evaluate(() => { window.__sentMark = window.__gestureSent.length; });
const sentSinceMark = (page) => page.evaluate(() =>
  window.__gestureSent.slice(window.__sentMark).map((s) => s.replace(/\f/g, '')).filter(Boolean));
const selectedNum = (page) => page.evaluate(() => window.__app.listSession._selectedNum);
const serverSurface = (page) => page.evaluate(() => window.__shortcutServer.state.surface);
const setPtt = (page, fields) => page.evaluate((f) => Object.assign(window.__shortcutServer.state, f), fields);
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
const listActive = (page) => expect.poll(() => page.evaluate(() =>
  window.__app.listSession.state === 'active' && !window.__app.pollResults.busy)).toBe(true);
const menuItem = (page, label) =>
  page.locator('.DropdownMenu').first().getByRole('menuitem').filter({ hasText: label });
// The rows the page holds, those of the whole report, and the app's line under them.
const pageRows = (page) => pollPage(page).evaluate((el) =>
  [...el.querySelectorAll('[type="bbsrow"][srow]')].map((row) => row.textContent.trimEnd()));
const allRows = (page) => page.evaluate(() => {
  const rows = window.__shortcutServer.state.pollPager.allRows().map((row) => row.trimEnd());
  return rows.slice(0, rows.findLastIndex((row) => row) + 1);
});
const endLine = (page) => pollPage(page).evaluate((el) => {
  const line = [...el.querySelectorAll('.stopLine')].find((l) => l.getClientRects().length);
  return line ? line.textContent : '';
});
const readWhole = (page) => expect.poll(async () => await serverSurface(page) === 'list' && await endLine(page) === '',
  { timeout: 20000 }).toBe(true);

async function openList(page) {
  await bootNestedShortcutSearch(page, { startAtMain: true, extraArticles: 10 });
  // No background reads: the keys sent are the results' alone.
  await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0, refreshMinIntervalSec: 0 });
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.surface = 'list';
    window.__app.onData(server.frame(true));
  });
  await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
  await listActive(page);
  let last = -1;
  await expect.poll(async () => {
    const n = await page.evaluate(() => window.__app.commandQueue.idle ? window.__gestureSent.length : -1);
    const quiet = n >= 0 && n === last;
    last = n;
    return quiet;
  }, { intervals: [400] }).toBe(true);
  await recordHints(page);
  await watchFrames(page);
}

// What each painted frame shows in the middle of the screen, repeated ones once.
async function watchFrames(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    const seen = window.__seen = [];
    window.__paintedFrame.add(() => {
      const main = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.main');
      if (!main) return;
      const kind = main.matches('.localPage') ? 'poll' : /瀏覽 第|任意鍵/.test(main.textContent) ? 'ptt' : 'other';
      if (seen.at(-1) !== kind) seen.push(kind);
    });
  });
}
const pttShown = (page) => page.evaluate(() => window.__seen.includes('ptt'));

// Back on the list: the page is gone, PTT shows the list, the selection is
// where it was and the next key goes to the list.
async function backOnList(page, num) {
  await expect(pollPage(page)).toHaveCount(0);
  await listActive(page);
  expect(await serverSurface(page)).toBe('list');
  expect(await selectedNum(page)).toBe(num);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => selectedNum(page)).toBe(num + 1);
}

test.describe('the poll results on the desktop', () => {
  test('R shows the results as one text; keys scroll it; Esc leaves with no key', async ({ page }) => {
    await openList(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => selectedNum(page)).toBe(103);
    await markSent(page);
    await page.keyboard.press('R');
    await expect(pollPage(page)).toBeVisible();
    await readWhole(page);
    expect(await pageRows(page)).toEqual(await allRows(page));
    const sent = await sentSinceMark(page);
    expect([sent[0], sent.at(-1)]).toEqual(['R', LEFT]);
    expect(new Set(sent.slice(1, -1))).toEqual(new Set([PGDN]));
    // Nothing of PTT's pager on it.
    await expect(pollPage(page)).not.toContainText('瀏覽 第');
    await expect(pollPage(page)).not.toContainText('請按');
    await reviewShot(page, 'poll-page-desktop');
    // The keys of an article read it: none reaches PTT.
    await markSent(page);
    const top = () => pollPage(page).evaluate((el) => el.scrollTop);
    await page.keyboard.press('PageDown');
    await expect.poll(top).toBeGreaterThan(0);
    await page.keyboard.press('End');
    await expect(pollPage(page).locator('[srow]').last()).toBeInViewport();
    await page.keyboard.press('Home');
    await expect.poll(top).toBe(0);
    await page.keyboard.press('Escape');
    await expect(pollPage(page)).toHaveCount(0);
    expect(await sentSinceMark(page)).toEqual([]);
    expect(await pttShown(page)).toBe(false);
    await backOnList(page, 103);
  });

  test('a board without results: PTT\'s message is the hint, the banner is answered, no page shows', async ({ page }) => {
    await openList(page);
    await setPtt(page, { pollLines: null });
    await markSent(page);
    await page.keyboard.press('R');
    await expect.poll(async () => hinted(page, '目前沒有任何投票的結果。')).toBe(true);
    await listActive(page);
    await expect(pollPage(page)).toHaveCount(0);
    expect(await sentSinceMark(page)).toEqual(['R', ' ']);
    expect(await pttShown(page)).toBe(false);
    await backOnList(page, 101);
  });

  for (const [what, count] of [['one short page', 5], ['exactly one full page', 23]]) {
    test(`${what} is complete at once`, async ({ page }) => {
      await openList(page);
      await setPtt(page, { pollLines: lines(count) });
      await markSent(page);
      await page.keyboard.press('R');
      await expect(pollPage(page)).toBeVisible();
      await readWhole(page);
      expect(await pageRows(page)).toEqual(lines(count));
      expect(await sentSinceMark(page)).toEqual(['R', LEFT]);
    });
  }

  test('slow: the results show from their first page, and say that the rest is read; q leaves in the middle', async ({ page }) => {
    await openList(page);
    await setPtt(page, { replyDelayMs: 700 });
    await markSent(page);
    await page.keyboard.press('R');
    await expect(pollPage(page)).toBeVisible();
    expect(await endLine(page)).toBe(await text(page, 'localPage_reading'));
    const first = await pageRows(page);
    await expect.poll(async () => (await pageRows(page)).length).toBeGreaterThan(first.length);
    expect((await pageRows(page)).slice(0, first.length)).toEqual(first);
    await page.keyboard.press('q');
    await expect(pollPage(page)).toHaveCount(0);
    await setPtt(page, { replyDelayMs: 0 });
    await listActive(page);
    // PTT leaves its pager by itself, once.
    expect((await sentSinceMark(page)).filter((key) => key === LEFT)).toHaveLength(1);
    expect(await pttShown(page)).toBe(false);
    await backOnList(page, 101);
  });

  test('PTT silent while it reads: the last line says so, and F5 reads on', async ({ page }) => {
    await openList(page);
    await setPtt(page, { replyDelayMs: 500 });
    await page.keyboard.press('R');
    await expect(pollPage(page)).toBeVisible();
    await page.evaluate(() => {
      const send = window.__stubWSSent;
      window.__late = [];
      window.__stubWSSent = (bytes) => { window.__late.push(bytes); };
      window.__pttAnswers = () => { window.__stubWSSent = send; };
    });
    await expect.poll(() => endLine(page), { timeout: 15000 }).toBe(await text(page, 'reading_stopped'));
    const rows = await pageRows(page);
    await page.evaluate(() => window.__pttAnswers());
    await setPtt(page, { replyDelayMs: 0 });
    await markSent(page);
    await page.keyboard.press('F5');
    await readWhole(page);
    expect(await pageRows(page)).toEqual(await allRows(page));
    expect((await pageRows(page)).slice(0, rows.length)).toEqual(rows);
    // It goes on by line, not by a second page key.
    expect((await sentSinceMark(page))[0]).toMatch(/^:\d+\r$/);
  });

  test('投票結果 in the context menu; its text is an article\'s, 80 columns wide, and a code opens its article', async ({ page }) => {
    await openList(page);
    await rightClickElement(page, 'span[type="bbsrow"][data-list-title*="Delta topic"]');
    const item = menuItem(page, await text(page, 'pollResults_title'));
    await expect(item).toBeVisible();
    await item.click();
    await expect(pollPage(page)).toBeVisible();
    await readWhole(page);
    // The board's results, not the row's: the selection did not move.
    expect(await selectedNum(page)).toBe(101);
    const seen = await pollPage(page).evaluate((el) => {
      const row = [...el.querySelectorAll('[type="bbsrow"][srow]')].find((r) => r.textContent.includes('Where the group eats'));
      return { size: parseFloat(getComputedStyle(row).fontSize), reflow: el.classList.contains('mobileReflow') };
    });
    const code = pollPage(page).locator('a.aidLink').first();
    await code.click();
    await expect(pollPage(page)).toHaveCount(0);
    await waitArticle(page, 'Beta');
    const size = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.main [type="bbsrow"]')].find((r) => r.textContent.includes('Beta line'));
      return parseFloat(getComputedStyle(row).fontSize);
    });
    expect(seen).toEqual({ size, reflow: false });
    // The article offers the way back to the list, as one opened by a code does.
    await page.keyboard.press('ArrowLeft');
    await listActive(page);
    expect(await serverSurface(page)).toBe('list');
    expect(await pttShown(page)).toBe(false);
  });
});
