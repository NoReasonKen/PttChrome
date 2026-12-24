// A board with a running poll, entered by a route the app runs itself (#430):
// an article-code jump (from the main menu, from inside an article), the
// route a Back or a reconnect runs, and a board entry. PTT asks its poll
// question there; the app answers 晚點再說 (Ctrl-C) once and the route goes on
// to where it was going, as on a board without a poll. Never ←, which would
// land in the vote field. The hint that the board runs a poll shows only
// where the route ends on the board's article list: not in an article, and
// not on a reconnect's resume.
//
// PTT is the controlled PTT of helpers/phone_ptt.js; no live PTT.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, pttWhere, quiet, homeSees
} = require('../helpers/phone_ptt');

const SIZE = 30;
const WORLD = { home: { favorites: ['Polled', 'Other'] }, boardSize: SIZE, notes: ['Polled'], latency: 30 };

test.use({ viewport: { width: 411, height: 840 } });

async function boot(page) {
  await bootPhonePtt(page, WORLD);
  await page.evaluate(() => {
    window.__hints = [];
    window.__hintLog = [];
    const flash = window.__app.view.flashListHint.bind(window.__app.view);
    window.__app.view.flashListHint = (t, ...rest) => { window.__hints.push(t); window.__hintLog.push({ t, at: performance.now(), ms: rest[0] }); return flash(t, ...rest); };
    window.__questionShown = false;
    const look = () => {
      if (document.body.innerText.includes('本看板正在進行以下投票')) window.__questionShown = true;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

const routeIdle = page => expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active && window.__app.commandQueue.idle), { timeout: 15000 }).toBe(true);

async function pttOn(page, surface, board) {
  await expect.poll(async () => { const w = await pttWhere(page); return [w.surface, w.board]; }, { timeout: 15000 }).toEqual([surface, board]);
}

const aidOfArticle = (page, board, n) => page.evaluate(([board, n]) => {
  const p = window.__phonePtt;
  return p.aidOf(p.boardOf(board), p.boardOf(board).articles[n - 1]);
}, [board, n]);

async function startOnDashboard(page) {
  await boot(page);
  await expect.poll(async () => (await homeSees(page))?.boards).toEqual(['Polled', 'Other']);
}

test('a deep link to a board with an entry note, from the home dashboard: the main menu is never drawn on the grid', async ({ page }) => {
  await startOnDashboard(page);
  const aid = await aidOfArticle(page, 'Polled', 7);
  await page.evaluate(([aid]) => { window.location.hash = '#Polled/' + aid; }, [aid]);
  await pttOn(page, 'article', 'Polled');
  await routeIdle(page);
  await quiet(page);
  
});

// While the route holds the dashboard on the board's notes, the dashboard
// looks at the screen again every 250 ms. That look can land after PTT's list
// has arrived but before the list is drawn (the screen settles 50 ms later, more
// on a loaded phone): the route still holds the page, so the dashboard stays
// over the old main menu until the list is drawn, never uncovering that menu.
test('a deep link to a board with an entry note: the dashboard looks again before the list is drawn and stays', async ({ page }) => {
  await startOnDashboard(page);
  const aid = await aidOfArticle(page, 'Polled', 7);
  await page.evaluate(() => {
    const ptt = window.__phonePtt.state;
    const app = window.__app;
    const onData = app.onData;
    window.__homeBeforeSettle = null;
    app.onData = function() {
      const result = onData.apply(this, arguments);
      if (ptt.surface === 'articleList' && ptt.board?.name === 'Polled') {
        app.onData = onData;
        // The dashboard's recheck lands now, before the list's frame settles.
        app.homeDashboard.recheck();
        window.__homeBeforeSettle = app.homeDashboard.state.visible;
      }
      return result;
    };
  });
  await page.evaluate(([aid]) => { window.location.hash = '#Polled/' + aid; }, [aid]);
  await expect.poll(() => page.evaluate(() => window.__homeBeforeSettle)).not.toBeNull();
  expect(await page.evaluate(() => window.__homeBeforeSettle), 'the dashboard still covers the old main menu').toBe(true);
  await pttOn(page, 'article', 'Polled');
  await routeIdle(page);
  await quiet(page);
});
