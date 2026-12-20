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
const ptt = require('../helpers/ptt');
const {
  bootPhonePtt, reconnectPhonePtt, cardWith, tapCard, tapAt, pttWhere, pttPolls, quiet, readerSees, homeSees, androidBack, appBar
} = require('../helpers/phone_ptt');

const SIZE = 30;
const WORLD = { home: { favorites: ['Polled', 'Other'] }, boardSize: SIZE, polls: ['Polled'], latency: 30 };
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
async function declined(page, board, times, { failureExpected = false, native = false } = {}) {
  const polls = await pttPolls(page);
  expect(polls.answers, 'PTT took 晚點再說').toEqual(Array(times).fill({ board, answer: '' }));
  expect(polls.keys.filter(k => k !== '`'), 'the key sent on the question is one Ctrl-C each').toEqual(Array(times).fill('\x03'));
  expect(polls.votes, 'nothing voted').toEqual([]);
  // With easy reading off the grid is the reader's screen, so the question does paint there.
  if (!native) expect(await page.evaluate(() => window.__questionShown), 'the question never showed').toBe(false);
  if (failureExpected) return;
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

test('the agent tool\'s board entry (nothing in the app screens starts it) ends on the list with the hint, one Ctrl-C', async ({ page }) => {
  await startOnDashboard(page);
  await guardOff(page);
  await page.evaluate(() => { window.__done = null; window.__app.aidNavigation.startBoard('Polled', {}, r => { window.__done = r; }); });
  await expect.poll(() => page.evaluate(() => window.__done)).toEqual({ ok: true });
  await pttOn(page, 'articleList', 'Polled');
  await routeHintThenPollHint(page, '已進入 Polled', 1200);
  await declined(page, 'Polled', 1);
  await guardOn(page);
});

// With easy reading off the reader is on PTT's own screens already: the hint
// is the short text, without the advice on how to vote. The same board entry,
// after the preference is turned off.
test('the board entry with easy reading off: one Ctrl-C, the short poll hint only', async ({ page }) => {
  await startOnDashboard(page);
  await ptt.applyPrefs(page, { enableEasyReading: false });
  // Native screens are expected with easy reading off: the guard does not apply.
  await guardOff(page);
  await page.evaluate(() => { window.__done = null; window.__app.aidNavigation.startBoard('Polled', {}, r => { window.__done = r; }); });
  await expect.poll(() => page.evaluate(() => window.__done)).toEqual({ ok: true });
  await pttOn(page, 'articleList', 'Polled');
  const [short, long] = await page.evaluate(() => [window.__i18n('boardPoll_runningNative'), window.__i18n('boardPoll_running')]);
  expect(short).not.toBe(long);
  await expect.poll(async () => (await hints(page)).includes(short), { timeout: 15000 }).toBe(true);
  await routeIdle(page);
  const poll = (await hints(page)).filter(h => h === short || h === long);
  expect(poll, 'the short text once, never the long one').toEqual([short]);
  await declined(page, 'Polled', 1, { native: true });
});

test('Back from an article of another board brings PTT to the board\'s list: the hint, one Ctrl-C', async ({ page }) => {
  // Two routes after the boot, then the poll hint waits out the route's 6 s
  // hint: about 18 s past a boot that takes up to 40 s on a loaded one-core
  // runner, past the default 60 s.
  test.setTimeout(90000);
  await startOnDashboard(page);
  await tapAt(page, page.locator(HOME_BUTTON('Polled')));
  await pttOn(page, 'articleList', 'Polled');
  await quiet(page);
  await clearHints(page);
  const aid = await aidOfArticle(page, 'Other', 7);
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__aidJump"]').tap();
  const input = page.locator('input[name="aidCode"]');
  await input.fill(`Other #${aid}`);
  await input.press('Enter');
  await pttOn(page, 'article', 'Other');
  await routeIdle(page);
  await quiet(page);
  await androidBack(page);
  await pttOn(page, 'articleList', 'Polled');
  await routeIdle(page);
  await quiet(page);
  expect((await appBar(page)).title, 'the App Bar names the board').toBe('Polled');
  await routeHintThenPollHint(page, '已回到 Polled', 6000);
  // The first entry (the reader's tap) and the Back's route each answered once.
  await declined(page, 'Polled', 2);
});

// The deep link a cold start or an open tab receives (deep_link_controller):
// the page's hash names the board and the article.
test('a deep link to an article of the board, from the main menu: lands in the article, no hint', async ({ page }) => {
  await startOnDashboard(page);
  const aid = await aidOfArticle(page, 'Polled', 7);
  await page.evaluate(([aid]) => { window.location.hash = '#Polled/' + aid; }, [aid]);
  await pttOn(page, 'article', 'Polled');
  await routeIdle(page);
  await quiet(page);
  expect(await pollHints(page), 'no hint in an article').toBe(0);
  await declined(page, 'Polled', 1);
});

// The article is gone: the route closes PTT's message box and stops on the
// board's list, shown as easy reading (#461), and the poll hint follows the
// failure notice.
test('a deep link to an article that is not there: the failure notice, then the poll hint', async ({ page }) => {
  await startOnDashboard(page);
  const aid = await aidOfArticle(page, 'Polled', 7);
  const missing = aid.slice(0, 7) + (aid[7] === 'A' ? 'B' : 'A');
  await page.evaluate(([aid]) => { window.location.hash = '#Polled/' + aid; }, [missing]);
  await pttOn(page, 'articleList', 'Polled');
  await routeIdle(page);
  const running = await page.evaluate(() => window.__i18n('boardPoll_running'));
  await expect.poll(async () => (await page.evaluate(() => window.__hintLog)).some(h => h.t === running), { timeout: 15000 }).toBe(true);
  const log = await page.evaluate(() => window.__hintLog);
  const notice = log.findIndex(h => h.t.includes('找不到文章'));
  const poll = log.findIndex(h => h.t === running);
  expect(notice, 'the failure notice shows first').toBeGreaterThanOrEqual(0);
  expect(poll, 'then the poll hint').toBeGreaterThan(notice);
  expect(log[poll].at - log[notice].at, 'the poll hint waits out the notice').toBeGreaterThanOrEqual(log[notice].ms - 100);
  expect(log.filter(h => h.t === running), 'once').toHaveLength(1);
  await declined(page, 'Polled', 1, { failureExpected: true });
});

// The same missing article with easy reading off (the phone's native mode):
// PTT's box stays as PTT shows it, the failure notice, then the short poll
// hint, never the long one.
test('a deep link to an article that is not there, easy reading off: the failure notice, then the short poll hint', async ({ page }) => {
  await startOnDashboard(page);
  await ptt.applyPrefs(page, { enableEasyReading: false });
  const aid = await aidOfArticle(page, 'Polled', 7);
  const missing = aid.slice(0, 7) + (aid[7] === 'A' ? 'B' : 'A');
  await page.evaluate(([aid]) => { window.location.hash = '#Polled/' + aid; }, [missing]);
  await pttOn(page, 'listBox', 'Polled');
  await routeIdle(page);
  const [short, long] = await page.evaluate(() => [window.__i18n('boardPoll_runningNative'), window.__i18n('boardPoll_running')]);
  expect(short).not.toBe(long);
  await expect.poll(async () => (await page.evaluate(() => window.__hintLog)).some(h => h.t === short), { timeout: 15000 }).toBe(true);
  const log = await page.evaluate(() => window.__hintLog);
  const notice = log.findIndex(h => h.t.includes('找不到文章'));
  const poll = log.findIndex(h => h.t === short);
  expect(notice, 'the failure notice shows first').toBeGreaterThanOrEqual(0);
  expect(poll, 'then the short poll hint').toBeGreaterThan(notice);
  expect(log[poll].at - log[notice].at, 'the poll hint waits out the notice').toBeGreaterThanOrEqual(log[notice].ms - 100);
  expect(log.filter(h => h.t === short), 'once').toHaveLength(1);
  expect(log.filter(h => h.t === long), 'never the long text').toHaveLength(0);
  await declined(page, 'Polled', 1, { failureExpected: true, native: true });
});

test('an article-code jump from inside an article lands in the article, no hint', async ({ page }) => {
  await startOnDashboard(page);
  await tapAt(page, page.locator(HOME_BUTTON('Other')));
  await openLatest(page, 'Other');
  const aid = await aidOfArticle(page, 'Polled', 7);
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__aidJump"]').tap();
  const input = page.locator('input[name="aidCode"]');
  await input.fill(`Polled #${aid}`);
  await input.press('Enter');
  await pttOn(page, 'article', 'Polled');
  await routeIdle(page);
  await quiet(page);
  expect(await pollHints(page), 'no hint in an article').toBe(0);
  await declined(page, 'Polled', 1);
});

test('a reconnect resuming on the board\'s list: declined, the list again, no hint', async ({ page }) => {
  await startOnDashboard(page);
  await tapAt(page, page.locator(HOME_BUTTON('Polled')));
  await pttOn(page, 'articleList', 'Polled');
  await expect.poll(() => pollHints(page)).toBe(1);
  await quiet(page);
  await clearHints(page);
  await page.evaluate(() => { window.__phonePtt.state.pollAnswers.length = 0; window.__phonePtt.state.pollKeys.length = 0; });
  await reconnectPhonePtt(page);
  await pttOn(page, 'articleList', 'Polled');
  await routeIdle(page);
  await quiet(page);
  expect(await pollHints(page), 'no hint on a resume').toBe(0);
  await declined(page, 'Polled', 1);
});

test('a reconnect resuming on an article of the board: declined, the article again, no hint', async ({ page }) => {
  await startOnDashboard(page);
  await tapAt(page, page.locator(HOME_BUTTON('Polled')));
  await openLatest(page, 'Polled');
  await clearHints(page);
  await page.evaluate(() => { window.__phonePtt.state.pollAnswers.length = 0; window.__phonePtt.state.pollKeys.length = 0; });
  await reconnectPhonePtt(page);
  await pttOn(page, 'article', 'Polled');
  await routeIdle(page);
  await quiet(page);
  expect(await pollHints(page), 'no hint on a resume').toBe(0);
  await declined(page, 'Polled', 1);
});
