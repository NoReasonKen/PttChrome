// An animated board entry screen on the desktop (#292): `b` and 進板畫面 in the
// context menu of the easy-reading article list. Either sends PTT's `b`
// (bbs.c#b_notes: more(notes, NA), then pressanykey), and PTT's own screen shows on a
// page that slides over the list, drawn live by a second instance of the screen
// renderer. Keys on the page reach PTT as typed; ←, Esc and q leave, and leaving sends
// what PTT waits for (q while it plays, then one key for pressanykey), each after PTT
// answered the one before. The list comes back with its selection and the next key goes
// to it. The phone: mobile_board_movie.offline.spec.js; a still one:
// board_notes.offline.spec.js.
//
// The list is the controlled PTT of helpers/article_shortcut_search.js, whose
// `b` follows b_notes and pmore's movie footers.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootNestedShortcutSearch, waitList } = require('../helpers/article_shortcut_search');
const { recordHints } = require('../helpers/stack_routes');

const notesPage = (page) => page.locator('[data-board-notes-page]');
const markSent = (page) => page.evaluate(() => { window.__sentMark = window.__gestureSent.length; });
const sentSinceMark = (page) => page.evaluate(() =>
  window.__gestureSent.slice(window.__sentMark).map((s) => s.replace(/\f/g, '')).filter(Boolean));
const selectedNum = (page) => page.evaluate(() => window.__app.listSession._selectedNum);
const serverSurface = (page) => page.evaluate(() => window.__shortcutServer.state.surface);
const setNotes = (page, fields) => page.evaluate((f) => Object.assign(window.__shortcutServer.state, f), fields);
const tickNotes = (page) => page.evaluate(() => window.__shortcutServer.tickNotes());
// This frame alone: "Movie frame 3" is also the start of "Movie frame 30".
const movieFrame = (n) => new RegExp(`Movie frame ${n}(?!\\d)`);
const listActive = (page) => expect.poll(() => page.evaluate(() =>
  window.__app.listSession.state === 'active' && !window.__app.boardMovie.busy)).toBe(true);

async function openList(page) {
  await bootNestedShortcutSearch(page, { startAtMain: true });
  // No background reads: the keys sent are the entry screen's alone.
  await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0 });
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
}

// The page shows PTT's screen and has finished sliding in.
async function pageShown(page) {
  await expect(notesPage(page)).toBeVisible();
  await page.waitForFunction(() => window.__app.boardMovie.phase === 'shown' &&
    document.querySelector('[data-board-notes-page]').getAnimations().length === 0);
}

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

test.describe('an animated board entry screen on the desktop', () => {
  test('a movie plays on the page frame by frame; ← stops it with q, then one key for pressanykey', async ({ page }) => {
    await openList(page);
    await setNotes(page, { notes: 'movie', notesFrames: 30, notesManual: true });
    await markSent(page);
    await page.keyboard.press('b');
    await pageShown(page);
    await expect(notesPage(page)).toContainText('動畫播放中');
    await expect(notesPage(page)).toContainText(movieFrame(1));
    await tickNotes(page);
    await expect(notesPage(page)).toContainText(movieFrame(2));
    await tickNotes(page);
    await expect(notesPage(page)).toContainText(movieFrame(3));
    await page.keyboard.press('ArrowLeft');
    await expect(notesPage(page)).toHaveCount(0);
    await listActive(page);
    expect(await sentSinceMark(page)).toEqual(['b', 'q', ' ']);
    await backOnList(page, 1);
  });

  test('a movie that ends waits on its last frame until the reader leaves; any key then leaves', async ({ page }) => {
    await openList(page);
    await setNotes(page, { notes: 'movie', notesFrames: 3, notesFrameMs: 200 });
    await markSent(page);
    await page.keyboard.press('b');
    await pageShown(page);
    await expect(notesPage(page)).toContainText('請按任意鍵繼續');
    await expect(notesPage(page)).toContainText(movieFrame(3));
    expect(await serverSurface(page)).toBe('notesPause');
    // It stays: nothing more is sent until the reader leaves.
    await page.waitForFunction(() => window.__app.commandQueue.idle && !window.__app.buf._settleTimer);
    await expect(notesPage(page)).toBeVisible();
    expect(await page.evaluate(() => window.__app.boardMovie.phase)).toBe('shown');
    expect(await sentSinceMark(page)).toEqual(['b']);
    await page.keyboard.press('x');
    await listActive(page);
    expect(await sentSinceMark(page)).toEqual(['b', ' ']);
    await backOnList(page, 1);
  });

  test('a key typed during a plain movie reaches PTT and stops it; the page follows to pressanykey', async ({ page }) => {
    await openList(page);
    await setNotes(page, { notes: 'movie', notesFrames: 30, notesManual: true });
    await markSent(page);
    await page.keyboard.press('b');
    await pageShown(page);
    await tickNotes(page);
    await expect(notesPage(page)).toContainText(movieFrame(2));
    await page.keyboard.press('x');
    await expect(notesPage(page)).toContainText('請按任意鍵繼續');
    expect(await sentSinceMark(page)).toEqual(['b', 'x']);
    await page.keyboard.press('Escape');
    await listActive(page);
    expect(await sentSinceMark(page)).toEqual(['b', 'x', ' ']);
    await backOnList(page, 1);
  });

  test('an interactive movie takes the reader\'s keys as typed; Esc leaves with q', async ({ page }) => {
    await openList(page);
    await setNotes(page, { notes: 'interactive', notesFrames: 60, notesManual: true });
    await markSent(page);
    await page.keyboard.press('b');
    await pageShown(page);
    await expect(notesPage(page)).toContainText('互動式動畫播放中');
    await page.keyboard.press('1');
    await page.keyboard.press('ArrowDown');
    await expect(notesPage(page)).toContainText('Choices made: 2');
    await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.notesChoices)).toEqual(['1', '\x1b[B']);
    expect(await page.evaluate(() => window.__app.boardMovie.phase)).toBe('shown');
    await page.keyboard.press('Escape');
    await listActive(page);
    expect(await sentSinceMark(page)).toEqual(['b', '1', '\x1b[B', 'q', ' ']);
    await backOnList(page, 1);
  });

  test('PTT draws the list when a key stops the movie: the page keeps the last frame, leaving sends nothing', async ({ page }) => {
    await openList(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => selectedNum(page)).toBe(2);
    await setNotes(page, { notes: 'movie', notesFrames: 30, notesManual: true, notesStop: 'list' });
    await markSent(page);
    await page.keyboard.press('b');
    await pageShown(page);
    await tickNotes(page);
    await expect(notesPage(page)).toContainText(movieFrame(2));
    await page.keyboard.press('x');
    await expect.poll(() => page.evaluate(() => window.__app.boardMovie.phase)).toBe('ended');
    await expect(notesPage(page)).toContainText('動畫播放中');
    await expect.poll(() => page.evaluate(() => window.__app.listSession.state)).toBe('active');
    await page.keyboard.press('Escape');
    await expect(notesPage(page)).toHaveCount(0);
    await listActive(page);
    expect(await sentSinceMark(page)).toEqual(['b', 'x']);
    await backOnList(page, 2);
  });

  test('a click leaves on pressanykey; during a movie it does nothing', async ({ page }) => {
    await openList(page);
    await setNotes(page, { notes: 'movie', notesFrames: 8, notesManual: true });
    await markSent(page);
    await page.keyboard.press('b');
    await pageShown(page);
    await expect(notesPage(page)).toContainText('動畫播放中');
    await notesPage(page).click();
    expect(await page.evaluate(() => window.__app.boardMovie.phase)).toBe('shown');
    // The movie ends in pressanykey; nothing was sent for the click.
    for (let i = 0; i < 8; i++) await tickNotes(page);
    await expect(notesPage(page)).toContainText('請按任意鍵繼續');
    expect(await sentSinceMark(page)).toEqual(['b']);
    await notesPage(page).click();
    await expect(notesPage(page)).toHaveCount(0);
    await listActive(page);
    expect(await sentSinceMark(page)).toEqual(['b', ' ']);
    await backOnList(page, 1);
  });
});
