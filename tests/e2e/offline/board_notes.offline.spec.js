// The board entry screen on the desktop (#292, #547): `b` and 進板畫面 in the context
// menu of the easy-reading article list. Either sends PTT's `b` (bbs.c#b_notes:
// more(notes, NA), then pressanykey); the app shows the still screen PTT answers with
// as a text on a page of its own, 80 columns at the reader's size, and gives PTT the
// key it waits for at once. PTT's screen and its footer never show. The phone:
// mobile_board_notes.offline.spec.js; an animated one: board_movie.offline.spec.js.
//
// The list is the controlled PTT of helpers/article_shortcut_search.js.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootNestedShortcutSearch, waitList, waitArticle, hinted } = require('../helpers/article_shortcut_search');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { installPaintedFrameProbe, waitRectStable } = require('../helpers/layout');
const { rightClickElement } = require('../helpers/real_input');
const { reviewShot } = require('../helpers/shots');

const text = (page, key) => page.evaluate((k) => window.__i18n(k), key);
const notesPage = (page) => page.locator('[data-local-page="notes"]');
const markSent = (page) => page.evaluate(() => { window.__sentMark = window.__gestureSent.length; });
const sentSinceMark = (page) => page.evaluate(() =>
  window.__gestureSent.slice(window.__sentMark).map((s) => s.replace(/\f/g, '')).filter(Boolean));
const selectedNum = (page) => page.evaluate(() => window.__app.listSession._selectedNum);
const serverSurface = (page) => page.evaluate(() => window.__shortcutServer.state.surface);
const setPtt = (page, fields) => page.evaluate((f) => Object.assign(window.__shortcutServer.state, f), fields);
const listActive = (page) => expect.poll(() => page.evaluate(() =>
  window.__app.listSession.state === 'active' && !window.__app.boardNotes.busy)).toBe(true);
const menuItem = (page, label) =>
  page.locator('.DropdownMenu').first().getByRole('menuitem').filter({ hasText: label });
const pageRows = (page) => notesPage(page).evaluate((el) =>
  [...el.querySelectorAll('[type="bbsrow"][srow]')].map((row) => row.textContent.trimEnd()));
const PLAIN = ['', '', '  Welcome to the Test board', '', '  Please read the board rules first', '', '  A red notice line'];

async function openList(page) {
  await bootNestedShortcutSearch(page, { startAtMain: true });
  // No background reads: the keys sent are the entry screen's alone.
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
  await installPaintedFrameProbe(page);
  // Whether a painted frame showed PTT's own screen.
  await page.evaluate(() => {
    window.__pttShown = false;
    window.__paintedFrame.add(() => {
      const main = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.main');
      if (main && /任意鍵|現在可以投票/.test(main.textContent)) window.__pttShown = true;
    });
  });
}
const pttShown = (page) => page.evaluate(() => window.__pttShown);

// Back on the list: the page is gone, PTT shows the list, the selection is
// where it was and the next key goes to the list.
async function backOnList(page, num) {
  await expect(notesPage(page)).toHaveCount(0);
  await listActive(page);
  expect(await serverSurface(page)).toBe('list');
  expect(await selectedNum(page)).toBe(num);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => selectedNum(page)).toBe(num + 1);
}

test.describe('the board entry screen on the desktop', () => {
  test('b shows it as a coloured text over the list; Esc leaves with no key', async ({ page }) => {
    await openList(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => selectedNum(page)).toBe(3);
    await markSent(page);
    await page.keyboard.press('b');
    await expect(notesPage(page)).toBeVisible();
    expect(await pageRows(page)).toEqual(PLAIN);
    await expect(notesPage(page).locator('.q11', { hasText: 'Welcome to the Test board' })).toBeVisible();
    await expect(notesPage(page).locator('.q9', { hasText: 'A red notice line' })).toBeVisible();
    await expect.poll(() => serverSurface(page)).toBe('list');
    expect(await sentSinceMark(page)).toEqual(['b', ' ']);
    // The page covers the list's area.
    const list = await waitRectStable(page, '.main:not([data-stack-layer]):not(.localPage)', { fullRect: true });
    const box = await waitRectStable(page, '[data-local-page="notes"]', { fullRect: true });
    expect(Math.abs(box.left - list.left)).toBeLessThan(2);
    expect(Math.abs(box.width - list.width)).toBeLessThan(2);
    await reviewShot(page, 'entry-screen-desktop');
    await markSent(page);
    await page.keyboard.press('Escape');
    await expect(notesPage(page)).toHaveCount(0);
    expect(await sentSinceMark(page)).toEqual([]);
    expect(await pttShown(page)).toBe(false);
    await backOnList(page, 3);
  });

  test('longer than PTT\'s screen: the rows PTT sends; End and Home read it with no key; q leaves', async ({ page }) => {
    await openList(page);
    const lines = Array.from({ length: 40 }, (_, i) => `rule ${i + 1}`);
    await setPtt(page, { notesLines: lines });
    await page.keyboard.press('b');
    await expect(notesPage(page)).toBeVisible();
    expect(await pageRows(page)).toEqual(lines.slice(0, 23));
    await expect.poll(() => serverSurface(page)).toBe('list');
    await markSent(page);
    await page.keyboard.press('End');
    await expect(notesPage(page).locator('[srow]').last()).toBeInViewport();
    await page.keyboard.press('Home');
    await expect(notesPage(page).locator('[srow]').first()).toBeInViewport();
    await page.keyboard.press('q');
    await expect(notesPage(page)).toHaveCount(0);
    expect(await sentSinceMark(page)).toEqual([]);
    await backOnList(page, 1);
  });

  test('F5 that finds an animation plays it on the page; a typed key goes to PTT, Esc leaves with q', async ({ page }) => {
    await openList(page);
    await page.keyboard.press('b');
    await expect(notesPage(page)).toBeVisible();
    await expect.poll(() => serverSurface(page)).toBe('list');
    await setPtt(page, { notes: 'interactive', notesFrames: 80, notesManual: true });
    await markSent(page);
    await page.keyboard.press('F5');
    const screen = notesPage(page).locator('.screenPageScreen');
    await expect(screen).toContainText(/Movie frame 1(?!\d)/);
    await page.evaluate(() => window.__shortcutServer.tickNotes());
    await expect(screen).toContainText(/Movie frame 2(?!\d)/);
    await expect(notesPage(page).getByText('Welcome to the Test board')).toBeHidden();
    await page.keyboard.press('1');
    await expect(screen).toContainText('Choices made: 1');
    await page.keyboard.press('Escape');
    await expect(notesPage(page)).toHaveCount(0);
    await backOnList(page, 1);
    expect((await sentSinceMark(page)).slice(0, 4)).toEqual(['b', '1', 'q', ' ']);
  });

  test('a board without one: the hint, and no page', async ({ page }) => {
    await openList(page);
    await setPtt(page, { notes: 'none' });
    await markSent(page);
    await page.keyboard.press('b');
    const none = await text(page, 'boardNotes_none');
    await expect.poll(async () => hinted(page, none)).toBe(true);
    await listActive(page);
    await expect(notesPage(page)).toHaveCount(0);
    expect(await sentSinceMark(page)).toEqual(['b', ' ']);
    expect(await pttShown(page)).toBe(false);
    await backOnList(page, 1);
  });

  test('left with Esc while PTT is asked: no page comes, PTT leaves by itself, and nothing is said', async ({ page }) => {
    await openList(page);
    await setPtt(page, { holdResponses: true });
    await markSent(page);
    await page.keyboard.press('b');
    await expect.poll(() => page.evaluate(() => window.__app.boardNotes.phase)).toBe('asking');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => window.__app.boardNotes.phase)).not.toBe('asking');
    await page.evaluate(() => window.__shortcutServer.releaseResponses());
    await expect.poll(() => sentSinceMark(page)).toEqual(['b', ' ']);
    await backOnList(page, 1);
    expect(await recordedHints(page)).toEqual([]);
    expect(await pttShown(page)).toBe(false);
  });

  test('進板畫面 in the list\'s context menu shows it; a code in it opens its article', async ({ page }) => {
    await openList(page);
    const aid = await page.evaluate(() => window.__shortcutServer.state.pollLines.join('\n').match(/#[\w-]{8}(?: \(\w+\))?/)[0]);
    await setPtt(page, { notesLines: ['  The rules:', `  ${aid}`] });
    await rightClickElement(page, 'span[type="bbsrow"][data-list-title*="Delta topic"]');
    const item = menuItem(page, await text(page, 'boardNotes_title'));
    await expect(item).toBeVisible();
    await markSent(page);
    await item.click();
    await expect(notesPage(page)).toContainText('The rules:');
    expect((await sentSinceMark(page))[0]).toBe('b');
    // The board's entry screen, not the row's: the selection did not move.
    expect(await selectedNum(page)).toBe(1);
    await expect.poll(() => serverSurface(page)).toBe('list');
    await notesPage(page).locator('a.aidLink').first().click();
    await expect(notesPage(page)).toHaveCount(0);
    await waitArticle(page, 'Beta');
    await page.keyboard.press('ArrowLeft');
    await listActive(page);
    expect(await serverSurface(page)).toBe('list');
    expect(await pttShown(page)).toBe(false);
  });
});
