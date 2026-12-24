// Every route the reader can start from the home dashboard (#464), with PTT
// slow (about 1 s an answer), and some of them with PTT silent for 3 s after
// the route's first key: the dashboard, or the blank page that slides in over
// it, is what every painted frame shows until the target page is drawn. PTT's
// main menu, under the dashboard all the while, is never painted, nor is any
// other PTT screen; and a route to an article does not show the board's
// article list it passes.
//
// Two checks watch the whole run: the native grid guard
// (helpers/native_grid_guard.js, on in this project) and `watchPages`
// (helpers/painted_pages.js), which records every painted frame.
//
// The controlled PTT of helpers/phone_ptt.js; no live PTT.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, reconnectPhonePtt, tapAt, pttWhere, quiet, homeSees, holdFrom, heldAnswers, releasePtt
} = require('../helpers/phone_ptt');
const { openSearchField } = require('../helpers/search_sheet');
const { watchPages, pagesSeen } = require('../helpers/painted_pages');
const { waitConnected } = require('../helpers/replay');

const FAVORITES = ['Noted', 'Polled', 'Plain'];
const WORLD = {
  home: { favorites: FAVORITES }, notes: ['Noted'], polls: ['Polled'], boardSize: 30,
  lists: { 'Group001 分類001': ['Other'], 'Group002 分類002': ['Another'] }
};

const articleAt = (page, board, n) => page.evaluate(([board, n]) => {
  const p = window.__phonePtt;
  return p.aidOf(p.boardOf(board), p.boardOf(board).articles[n - 1]);
}, [board, n]);

const button = name => page => tapAt(page, page.locator(`#homeDashboard ${name}`));
const link = board => async page => {
  const aid = await articleAt(page, board, 7);
  await page.evaluate(hash => { window.location.hash = hash; }, `#${board}/${aid}`);
};
async function palette(page, text) {
  await page.keyboard.press('F4');
  const input = page.locator('[data-command-palette] input');
  await expect(input).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}
const startBoard = board => page => page.evaluate(b => { window.__app.aidNavigation.startBoard(b, {}, () => {}); }, board);

// Each route: how the reader starts it, and where PTT ends (`at`).
const ROUTES = {
  'a 好讀我的最愛 button, a board with an entry note': { start: button('[data-home-board="Noted"]'), at: ['articleList', 'Noted'] },
  'a 好讀我的最愛 button, a board with a poll': { start: button('[data-home-board="Polled"]'), at: ['articleList', 'Polled'] },
  'a 最近看板 button': { recent: 'Plain', start: button('[data-home-recent="Plain"]'), at: ['articleList', 'Plain'] },
  '開信箱': { start: button('[data-home-mail]'), at: ['mailList', null] },
  '線上使用者': { start: button('[data-home-users]'), at: ['userList', null] },
  '分組討論區': { start: button('[data-home-board-groups]'), at: ['boardList', null] },
  'a board typed in the search sheet': {
    start: async page => { await openSearchField(page); await page.keyboard.type('Plain'); await quiet(page); await page.keyboard.press('Enter'); },
    at: ['articleList', 'Plain']
  },
  'a link from outside the app': { start: link('Plain'), at: ['article', 'Plain'] },
  'a link to a board with an entry note': { start: link('Noted'), at: ['article', 'Noted'] },
  'a link to a board with a poll': { start: link('Polled'), at: ['article', 'Polled'] },
  'the command palette, a board': { start: page => palette(page, 'Plain'), at: ['articleList', 'Plain'] },
  'the command palette, an article code': {
    start: async page => palette(page, `#${await articleAt(page, 'Plain', 7)} (Plain)`), at: ['article', 'Plain']
  },
  'the board entry of the agent tool (startBoard)': { start: startBoard('Plain'), at: ['articleList', 'Plain'] },
  'the board entry of the agent tool (startBoard), a board with a poll': { start: startBoard('Polled'), at: ['articleList', 'Polled'] }
};
// The routes tried with PTT silent, one of each kind. A link is not among them:
// its jump gives the board up after 2.2 s without an answer (aid_navigation.js,
// BOARD_PROBE_AFTER_MS and STEP_PROBE_WINDOW_MS), with a notice.
const SILENT = ['a 好讀我的最愛 button, a board with an entry note', '開信箱', 'the board entry of the agent tool (startBoard)'];
const PACES = {
  'PTT slow, 1 s an answer': { latency: 1000, routes: Object.keys(ROUTES) },
  'PTT silent 3 s': { latency: 30, silent: 3000, routes: SILENT }
};

async function arrived(page, [surface, board], from) {
  await expect.poll(async () => { const w = await pttWhere(page); return [w.surface, board && w.board]; }, { timeout: 60000 }).toEqual([surface, board]);
  await quiet(page);
  const target = surface === 'article' ? 'article' : 'list';
  await expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 20000 }).toBe(target);
  const pages = await pagesSeen(page);
  const waiting = pages.slice(0, -1);
  expect(pages[0]).toBe(from);
  expect(waiting.filter(p => !['home', 'loading', 'sheet'].includes(p)),
    `painted before the target page, of: ${pages.join(' > ')}`).toEqual([]);
}

for (const [pace, { latency, silent, routes }] of Object.entries(PACES)) {
  for (const name of routes) {
    test(`${pace}, ${name}: no other page shows on the way`, async ({ page }) => {
      test.setTimeout(90000);
      const route = ROUTES[name];
      if (route.recent) await page.addInitScript(value => localStorage.setItem('pttchrome.homeRecentBoards.v2', value),
        JSON.stringify({ pinned: [], recent: [{ text: route.recent, uses: 1 }] }));
      await bootPhonePtt(page, { ...WORLD, latency });
      expect((await homeSees(page)).boards).toEqual(FAVORITES);
      if (silent) await holdFrom(page, {});
      await watchPages(page);
      await route.start(page);
      if (silent) {
        await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
        // sleep-ok: PTT's silence itself, while watchPages records each frame.
        await page.waitForTimeout(silent);
        await releasePtt(page);
      }
      await arrived(page, route.at, 'home');
    });
  }
}

// The connection is lost on the dashboard, and the link comes before the
// login: its route leaves from the main menu the login reaches.
test('a link that waits for the login: no other page shows once logged in', async ({ page }) => {
  test.setTimeout(90000);
  await bootPhonePtt(page, { ...WORLD, latency: 1000 });
  const aid = await articleAt(page, 'Plain', 7);
  await page.evaluate(() => window.__stubWS.close());
  await page.locator('#reactAlert button', { hasText: 'Reconnect' }).tap();
  await waitConnected(page);
  await page.evaluate(hash => { window.location.hash = hash; }, `#Plain/${aid}`);
  await watchPages(page);
  await page.evaluate(() => window.__phonePtt.newSession());
  await arrived(page, ['article', 'Plain'], 'home');
});

test('a reconnect on the dashboard: the dashboard stays', async ({ page }) => {
  await bootPhonePtt(page, { ...WORLD, latency: 1000 });
  await watchPages(page);
  await reconnectPhonePtt(page);
  await quiet(page);
  await expect.poll(async () => (await pagesSeen(page)).at(-1)).toBe('home');
  expect((await pagesSeen(page)).filter(p => !['home', 'updating'].includes(p))).toEqual([]);
});
