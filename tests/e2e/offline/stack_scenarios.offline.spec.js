// Stacked-page navigation routes (#25), replayed from real PTT recordings
// (tests/e2e/cassettes/scn-stack-*.json, yarn record:scenarios). These smoke
// tests prove each route replays end to end with today's behavior; the
// stacked-page tickets build on the same material.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootScenario, waitFed } = require('../helpers/replay');
const { fedBefore, openNextArticle } = require('../helpers/stack_routes');

const reopen = loadCassette('scn-stack-article-reopen');
const boardList = loadCassette('scn-stack-boardlist-board');
const homeBoard = loadCassette('scn-stack-home-board');
const homeSearch = loadCassette('scn-stack-home-search');
const homeNext = loadCassette('scn-stack-home-next');
const homeArticle = loadCassette('scn-stack-home-article-back');

// Each action waits for the product state the recorder waited for, and for the
// wire to be quiet, as the recording discipline requires.
const listActive = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.pageState === 2 && app.listSession.state === 'active' && app.commandQueue.idle && !app.buf._settleTimer;
});

const articleRead = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.pageState === 3 && app.easyReading.easyReadingReachedPageEnd && app.commandQueue.idle && !app.buf._settleTimer;
});

const dashboardVisible = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.homeDashboard.state.visible === true && app.commandQueue.idle && !app.buf._settleTimer;
});

const boardListEngaged = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.listRenderOwner === 'board-list' && app.commandQueue.idle && !app.buf._settleTimer;
});

test('article list → article → back → the same article again replays end to end', async ({ page }) => {
  await bootScenario(page, ptt, reopen);
  await listActive(page);
  for (let round = 0; round < 2; round++) {
    await ptt.sendKey(page, 'Enter');
    await articleRead(page);
    await ptt.sendKey(page, 'ArrowLeft');
    await listActive(page);
  }
  await waitFed(page, reopen.steps.length);
});

test('board list → board → back replays end to end', async ({ page }) => {
  // Easy reading is on from the first frame, so the board list takes it over.
  // Background loading is off: the recording has no page of the board above
  // the one it opened on.
  await bootScenario(page, ptt, boardList, { prefs: { easyReadingListPrefetchCount: 0 } });
  await boardListEngaged(page);
  await ptt.sendKey(page, 'Enter');
  await listActive(page);
  await ptt.sendKey(page, 'ArrowLeft');
  await boardListEngaged(page);
  await waitFed(page, boardList.steps.length);
  expect(await page.evaluate(() => window.__app.buf.listRenderOwner)).toBe('board-list');
});

// Replay `cassette` from the home dashboard into C_Chat's list easy reading.
async function openBoardFromDashboard(page, cassette) {
  await bootScenario(page, ptt, cassette);
  // As in the recording: the dashboard's board data counts as fresh, so it
  // does not fetch, and a redraw gives it the settle it shows itself on.
  await page.evaluate(() => { window.__app.homeDashboard._state.fetchedAt = Date.now(); });
  await ptt.applyPrefs(page, cassette.meta.prefs);
  await page.evaluate(() => window.__app.onData('\x1b[H'));
  await dashboardVisible(page);
  await page.evaluate(() => window.__app.homeDashboard.openBoard('C_Chat'));
  // The board's entry screen is skipped by the app (an easy-reading behaviour), as
  // in the recording. A Space of our own could land on the list once it shows
  // and move the selection off the recorded row.
  await listActive(page);
}

test('home dashboard → board → back replays end to end', async ({ page }) => {
  await openBoardFromDashboard(page, homeBoard);
  await ptt.sendKey(page, 'ArrowLeft');
  await dashboardVisible(page);
  await waitFed(page, homeBoard.steps.length);
});

// The recording goes on with a second Back to the dashboard. In between, the
// list asked PTT for the page below the board list it came back to: a deleted
// article on that page was hidden, so the page did not fill the screen. Since
// the list shows deleted articles (#366) the page fills it, the list asks for
// a page above instead, and the recording has no answer for that: the replay
// ends at the board list.
test('home dashboard → board → title search → back replays end to end', async ({ page }) => {
  await openBoardFromDashboard(page, homeSearch);
  // `/` opens the search modal, which sends "/ → wait for the prompt → keyword".
  await ptt.sendKey(page, 'Slash');
  const box = page.locator('input[name="searchKeyword"]');
  await box.fill(homeSearch.meta.keyword);
  await box.press('Enter');
  await page.waitForFunction(() => window.__app.searchInFlight === false);
  await waitFed(page, fedBefore(homeSearch, 'back', 1));
  await listActive(page);
  const back = homeSearch.steps.findIndex(step => step.on === 'back');
  await ptt.sendKey(page, 'ArrowLeft');
  await waitFed(page, back + 1);
  // The board list again, at the article the reader left it on.
  await expect.poll(() => page.evaluate(() => window.__app.listSession._selectedNum))
    .toBe(homeSearch.steps[back + 1].num);
});

// The list kept behind a next-article pull only moves PTT's selection back to
// the article opened from it (#123): Back sends no rebuild.
test('home dashboard → board → article → next article → back → back replays end to end', async ({ page }) => {
  await openBoardFromDashboard(page, homeNext);
  // Up past the deleted article above PTT's cursor (the list shows it, #366)
  // to the article the recording opens.
  for (let i = 0; i < 3; i++) await ptt.sendKey(page, 'ArrowUp');
  await ptt.sendKey(page, 'Enter');
  await articleRead(page);
  await openNextArticle(page, homeNext);
  await articleRead(page);
  await ptt.sendKey(page, 'ArrowLeft');
  await waitFed(page, fedBefore(homeNext, 'back', 2));
  await listActive(page);
  await ptt.sendKey(page, 'ArrowLeft');
  await dashboardVisible(page);
  await waitFed(page, homeNext.steps.length);
});

test('home dashboard → board → article → back → back replays end to end', async ({ page }) => {
  await openBoardFromDashboard(page, homeArticle);
  for (let i = 0; i < 2; i++) await ptt.sendKey(page, 'ArrowUp');
  await ptt.sendKey(page, 'Enter');
  await articleRead(page);
  await ptt.sendKey(page, 'ArrowLeft');
  await waitFed(page, fedBefore(homeArticle, 'back', 2));
  await listActive(page);
  await ptt.sendKey(page, 'ArrowLeft');
  await dashboardVisible(page);
  await waitFed(page, homeArticle.steps.length);
});
