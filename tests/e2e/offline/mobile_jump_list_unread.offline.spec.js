// A jump by code that opens an article from a board's article list (#478):
// a Back reveals the list where the reader left it, and PTT follows. The row
// PTT's cursor was on was not opened, so it stays unread (its `+` kept); only
// the article the jump opened shows read, when the list shows it. The jump is
// the list's jump by code to another board (More, then 跳至文章代碼), or a link
// to an article of the same board handed to the app while the list shows.
//
// PTT is the controlled PTT of helpers/phone_ptt.js; no live PTT. The native
// grid guard is on (offline-mobile): no native frame may show.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, readerSees, pageSees, homeSees, appBar, tapAt, pttWhere, quiet
} = require('../helpers/phone_ptt');

const WORLD = { home: { favorites: ['Plain', 'Other'] }, boardSize: 30, latency: 30 };

test.use({ viewport: { width: 411, height: 840 } });

const guardHits = page => page.evaluate(() => window.__nativeGridGuard.hits.length);
const routeIdle = page => expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active && window.__app.commandQueue.idle), { timeout: 15000 }).toBe(true);
const unread = rows => rows.filter(r => / \+\d+\/\d+$/.test(r));

async function pttOn(page, surface, board) {
  await expect.poll(async () => { const w = await pttWhere(page); return [w.surface, w.board]; }, { timeout: 15000 }).toEqual([surface, board]);
}

const existing = (page, board, id) => page.evaluate(([board, id]) => {
  const p = window.__phonePtt;
  return p.aidOf(p.boardOf(board), p.boardOf(board).articles.find(a => a.id === id));
}, [board, id]);

async function openPlain(page) {
  // The app shell, which hands the system Back to the page (pttHostBack).
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await bootPhonePtt(page, WORLD);
  await expect.poll(async () => (await homeSees(page))?.boards).toEqual(['Plain', 'Other']);
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
  await pttOn(page, 'articleList', 'Plain');
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Plain topic')), { timeout: 15000 }).toBe(true);
  await routeIdle(page);
  await quiet(page);
}

// The app shell replaces the page's fragment (DeepLink.hashNavigationJs).
const openLink = (page, aid) => page.evaluate(aid => { window.location.replace('#Plain/' + aid); }, aid);

// Plain's list shows its newest rows: article 25 among them, 7 above them.
const JUMPS = [
  {
    name: 'the list\'s jump by code to another board',
    board: 'Other',
    id: 25,
    jump: async (page, aid) => {
      await page.locator('[data-key="__more"]').tap();
      await page.locator('[data-key="__aidJump"]').tap();
      const input = page.locator('input[name="aidCode"]');
      await input.fill(`Other #${aid}`);
      await input.press('Enter');
    }
  },
  {
    name: 'a link to an older article of the same board',
    board: 'Plain',
    id: 7,
    jump: openLink
  },
  {
    name: 'a link to an article the list shows',
    board: 'Plain',
    id: 25,
    jump: openLink
  }
];

for (const { name, board, id, jump } of JUMPS) {
  test(`${name} opens the article; Back reveals the list as it was left, its selected row unread, and PTT follows`, async ({ page }) => {
    await openPlain(page);
    const left = (await readerSees(page)).rows;
    expect(unread(left).length, 'unread rows before the jump').toBeGreaterThan(0);
    // What the list shows after the jump: the article read, if it is this
    // list's, and nothing else changed.
    const shown = board === 'Plain' && left.some(r => r.includes(`topic ${id} `));
    expect(shown, 'the list shows the article').toBe(board === 'Plain' && id === 25);
    const after = shown ? left.map(r => (r.includes(`topic ${id} `) ? r.replace(/ \+(\d+\/\d+)$/, ' $1') : r)) : left;
    await jump(page, await existing(page, board, id));
    await pttOn(page, 'article', board);
    await expect.poll(() => pageSees(page), { timeout: 10000 }).toContain(`Body of article ${id} `);
    await routeIdle(page);
    await quiet(page);
    expect(await page.evaluate(() => window.pttHostBack())).toBe(true);
    await expect.poll(async () => (await readerSees(page)).rows, { timeout: 5000 }).toEqual(after);
    expect((await appBar(page)).title).toBe('Plain');
    await pttOn(page, 'articleList', 'Plain');
    await routeIdle(page);
    await quiet(page);
    expect((await readerSees(page)).rows, 'the list stays as it was revealed').toEqual(after);
    expect(await guardHits(page), 'no native frame').toBe(0);
  });
}
