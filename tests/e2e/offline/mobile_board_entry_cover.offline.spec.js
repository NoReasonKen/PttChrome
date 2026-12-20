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
  bootPhonePtt, reconnectPhonePtt, cardWith, tapCard, tapAt, pttWhere, pttPolls, quiet, readerSees, homeSees, androidBack, appBar
} = require('../helpers/phone_ptt');

const SIZE = 30;
const WORLD = { home: { favorites: ['Polled', 'Other'] }, boardSize: SIZE, notes: ['Polled'], latency: 30 };
const HOME_BUTTON = board => `#homeDashboard [data-home-board="${board}"]`;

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

const hints = page => page.evaluate(() => window.__hints);
const clearHints = page => page.evaluate(() => { window.__hints.length = 0; window.__hintLog.length = 0; });
// The route's own hint, then the poll hint after it, each for its time: the
// poll hint never cuts the route's short.
async function routeHintThenPollHint(page, routeHint, routeMs) {
  const running = await page.evaluate(() => window.__i18n('boardPoll_running'));
  await expect.poll(() => page.evaluate(() => window.__hintLog.length), { timeout: 15000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await page.evaluate(() => window.__hintLog)).some(h => h.t === running), { timeout: 15000 }).toBe(true);
  const log = await page.evaluate(() => window.__hintLog);
  const own = log.findIndex(h => h.t.startsWith(routeHint));
  const poll = log.findIndex(h => h.t === running);
  expect(own, 'the route\'s own hint shows first').toBeGreaterThanOrEqual(0);
  expect(poll, 'then the poll hint').toBeGreaterThan(own);
  expect(log[poll].at - log[own].at, 'the poll hint waits out the route\'s hint').toBeGreaterThanOrEqual(routeMs - 100);
  expect(log[poll].ms, 'and shows about 4 s').toBe(4000);
  expect(log.filter(h => h.t === running), 'once').toHaveLength(1);
}

const pollHints = async page => {
  const running = await page.evaluate(() => window.__i18n('boardPoll_running'));
  return (await hints(page)).filter(h => h === running).length;
};
const routeIdle = page => expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active && window.__app.commandQueue.idle), { timeout: 15000 }).toBe(true);

// From now on PTT took the question's answer `times` times: Ctrl-C, no other
// key (nothing typed into the field but the home batch's backtick), nothing
// voted, and the reader never saw the question.
async function declined(page, board, times) {
  const polls = await pttPolls(page);
  expect(polls.answers, 'PTT took 晚點再說').toEqual(Array(times).fill({ board, answer: '' }));
  expect(polls.keys.filter(k => k !== '`'), 'the key sent on the question is one Ctrl-C each').toEqual(Array(times).fill('\x03'));
  expect(polls.votes, 'nothing voted').toEqual([]);
  expect(await page.evaluate(() => window.__questionShown), 'the question never showed').toBe(false);
  const failed = (await hints(page)).filter(h => /失敗|failed|沒有跟著|did not follow/i.test(h));
  expect(failed, 'no failure message').toEqual([]);
}

async function pttOn(page, surface, board) {
  await expect.poll(async () => { const w = await pttWhere(page); return [w.surface, w.board]; }, { timeout: 15000 }).toEqual([surface, board]);
}

async function openLatest(page, board) {
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes(`${board} topic ${SIZE}`)), { timeout: 10000 }).toBe(true);
  await tapCard(page, cardWith(page, `${board} topic ${SIZE}`));
  await pttOn(page, 'article', board);
  await quiet(page);
}

const aidOfArticle = (page, board, n) => page.evaluate(([board, n]) => {
  const p = window.__phonePtt;
  return p.aidOf(p.boardOf(board), p.boardOf(board).articles[n - 1]);
}, [board, n]);

// The agent tool's board entry (agent_tools.js, aidNavigation.startBoard) runs
// from the dashboard here, so the main menu it passes is painted on the grid,
// which the guard reports. The route is what the test checks, so the guard is
// off while it runs.
const guardOff = page => page.evaluate(() => { window.__nativeGridGuard.loggedIn = false; });
const guardOn = page => page.evaluate(() => { window.__nativeGridGuard.loggedIn = true; window.__nativeGridGuard.reset(); });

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
