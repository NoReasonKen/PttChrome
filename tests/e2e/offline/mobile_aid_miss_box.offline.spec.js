// A route to an article code PTT no longer has (#461). PTT searches the code
// on the board's list and answers with its message box (read.c#search_aid:
// vmsg, then FULLUPDATE once the box's own key is pressed). With easy reading
// on the app closes the box with the key the box names, verified on screen.
// A deep link (here while the home dashboard shows) ends on the board's
// article list as easy reading, with the failure notice; on a board with a
// poll, the poll hint follows (#430); the list stacks over the page the link
// came to, which Back reveals at once. A jump the reader makes from a page
// (an article-code jump from a board's list or from an article) stays on that
// page with the notice, and PTT is walked back to it by the jump's route back
// as under a Back: the page stays usable, and what the reader does meanwhile
// runs once PTT is back. When no box shows (PTT does not answer the search),
// nothing is sent and the failure stays as it was.
//
// PTT is the controlled PTT of helpers/phone_ptt.js; no live PTT. The native
// grid guard is on (offline-mobile): no native frame may show.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, readerSees, pageSees, homeSees, androidBack, appBar, tapAt, tapCard, cardWith, pttWhere, quiet, holdFrom, heldAnswers,
  releasePtt, pullToRefresh, pollHintText, POLL_HINT, ANY_LAYER, MAIN
} = require('../helpers/phone_ptt');
const { recordSends, markStep, sendsSince } = require('../helpers/step_sends');

const SIZE = 30;
const WORLD = { home: { favorites: ['Plain', 'Other', 'Polled', 'Voting'] }, boardSize: SIZE, polls: ['Polled', 'Voting'], latency: 30 };
const HOME_BUTTON = board => `#homeDashboard [data-home-board="${board}"]`;

test.use({ viewport: { width: 411, height: 840 } });

async function boot(page) {
  await bootPhonePtt(page, WORLD);
  await expect.poll(async () => (await homeSees(page))?.boards).toEqual(['Plain', 'Other', 'Polled', 'Voting']);
  await page.evaluate(() => {
    window.__hintLog = [];
    const flash = window.__app.view.flashListHint.bind(window.__app.view);
    window.__app.view.flashListHint = (t, ...rest) => { window.__hintLog.push({ t, at: performance.now(), ms: rest[0] }); return flash(t, ...rest); };
  });
}

const hintLog = page => page.evaluate(() => window.__hintLog);
const guardHits = page => page.evaluate(() => window.__nativeGridGuard.hits.length);
const routeIdle = page => expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active && window.__app.commandQueue.idle), { timeout: 15000 }).toBe(true);

async function pttOn(page, surface, board) {
  await expect.poll(async () => { const w = await pttWhere(page); return [w.surface, w.board]; }, { timeout: 15000 }).toEqual([surface, board]);
}

// A code the board does not have: one of its articles' codes with the last
// letter changed.
const missingOn = (page, board) => page.evaluate(([board]) => {
  const p = window.__phonePtt;
  const aid = p.aidOf(p.boardOf(board), p.boardOf(board).articles[6]);
  return aid.slice(0, 7) + (aid[7] === 'A' ? 'B' : 'A');
}, [board]);

// The reader sees `board`'s article list as easy reading: its rows, its name
// on the App Bar.
async function seesList(page, board) {
  await expect.poll(async () => {
    const seen = await readerSees(page);
    return !seen.blank && seen.rows.some(r => r.includes(`${board} topic`));
  }, { timeout: 15000 }).toBe(true);
  expect((await appBar(page)).title, 'the App Bar names the board').toBe(board);
}

// The failure notice says the article is not there, and nothing of a native
// screen.
async function missNotice(page, aid) {
  await expect.poll(async () => (await hintLog(page)).some(h => h.t.includes('找不到文章 #' + aid)), { timeout: 15000 }).toBe(true);
  const log = await hintLog(page);
  expect(log.filter(h => h.t.includes('已停在原生畫面')), 'no word of a native screen').toEqual([]);
  return log.findIndex(h => h.t.includes('找不到文章 #' + aid));
}

// A ptt.cc link opened while the app runs: the app shell replaces the page's
// fragment (DeepLink.hashNavigationJs), so the history keeps no extra entry.
async function deepLink(page, board, aid) {
  await page.evaluate(([board, aid]) => { window.location.replace('#' + board + '/' + aid); }, [board, aid]);
}

async function jumpByCode(page, text) {
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__aidJump"]').tap();
  const input = page.locator('input[name="aidCode"]');
  await input.fill(text);
  await input.press('Enter');
}

async function openFromHome(page, board) {
  await tapAt(page, page.locator(HOME_BUTTON(board)));
  await pttOn(page, 'articleList', board);
  await seesList(page, board);
  await routeIdle(page);
  await quiet(page);
}

test('a deep link from the home dashboard to a missing article ends on the board\'s list; Back reveals the dashboard', async ({ page }) => {
  // The app shell, which takes the system Back (pttHostBack below).
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await boot(page);
  const aid = await missingOn(page, 'Other');
  await deepLink(page, 'Other', aid);
  await pttOn(page, 'articleList', 'Other');
  await routeIdle(page);
  await seesList(page, 'Other');
  await missNotice(page, aid);
  await quiet(page);
  expect(await guardHits(page), 'no native frame').toBe(0);
  // The link opened the app before any touch: the page has no history entry
  // of its own yet, so the app shell hands the system Back to the page.
  expect(await page.evaluate(() => window.pttHostBack())).toBe(true);
  await expect.poll(async () => (await homeSees(page))?.boards, { timeout: 5000 }).toEqual(['Plain', 'Other', 'Polled', 'Voting']);
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 15000 }).toBe('menu');
  await quiet(page);
  expect(await homeSees(page), 'the dashboard stays').not.toBeNull();
  expect(await guardHits(page), 'no native frame').toBe(0);
});

test('the same deep link to a board with a poll: the failure notice, then the poll hint', async ({ page }) => {
  await boot(page);
  const aid = await missingOn(page, 'Polled');
  await deepLink(page, 'Polled', aid);
  await pttOn(page, 'articleList', 'Polled');
  await routeIdle(page);
  await seesList(page, 'Polled');
  const notice = await missNotice(page, aid);
  const running = await pollHintText(page, 'Polled');
  await expect.poll(async () => (await hintLog(page)).some(h => h.t === running), { timeout: 15000 }).toBe(true);
  const log = await hintLog(page);
  const poll = log.findIndex(h => h.t === running);
  expect(poll, 'the poll hint follows the notice').toBeGreaterThan(notice);
  expect(log[poll].at - log[notice].at, 'the poll hint waits out the notice').toBeGreaterThanOrEqual(log[notice].ms - 100);
  expect(log.filter(h => h.t === running), 'once').toHaveLength(1);
  expect(await guardHits(page), 'no native frame').toBe(0);
});

// The reader's page while PTT is walked back to it: its own rows or its
// article, under its own name, with the failure notice and never a word of
// what PTT showed on the way.
async function staysOn(page, aid, sees) {
  await missNotice(page, aid);
  await sees();
  const log = await hintLog(page);
  expect(log.filter(h => /已回到|返回 |沒有跟著|did not follow/.test(h.t)), 'nothing of the walk back is told').toEqual([]);
  expect(await guardHits(page), 'no native frame').toBe(0);
}

const layerCard = (page, text) => page.locator(`${ANY_LAYER} .listCard`).filter({ hasText: text }).first();

test('an article-code jump from a board\'s list to a missing article of another board stays on the list; a tap made while PTT is walked back opens once PTT is back', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Plain');
  const left = (await readerSees(page)).rows;
  const aid = await missingOn(page, 'Other');
  // PTT's answers to the walk back are held: the list stays usable meanwhile.
  await holdFrom(page, { sent: 'Plain' });
  await jumpByCode(page, `Other #${aid}`);
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  await staysOn(page, aid, async () => {
    expect((await readerSees(page)).rows, 'the list left, as it was').toEqual(left);
    expect((await appBar(page)).title).toBe('Plain');
  });
  await layerCard(page, `Plain topic ${SIZE - 8}`).locator('.listCardBody').tap();
  await releasePtt(page);
  await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id), { timeout: 15000 }).toBe(SIZE - 8);
  await pttOn(page, 'article', 'Plain');
  await expect.poll(() => pageSees(page), { timeout: 10000 }).toContain(`Body of article ${SIZE - 8}`);
  await routeIdle(page);
  await quiet(page);
  expect(await guardHits(page), 'no native frame').toBe(0);
});

test('the jump from a board\'s list to a missing article of a board with a poll stays on the list: the notice, then the hint that names the poll\'s board', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Plain');
  const left = (await readerSees(page)).rows;
  await page.evaluate(() => { window.__hintLog.length = 0; });
  const aid = await missingOn(page, 'Polled');
  await jumpByCode(page, `Polled #${aid}`);
  await missNotice(page, aid);
  await pttOn(page, 'articleList', 'Plain');
  await routeIdle(page);
  await quiet(page);
  await staysOn(page, aid, async () => {
    expect((await readerSees(page)).rows, 'the list left, as it was').toEqual(left);
    expect((await appBar(page)).title).toBe('Plain');
  });
  const notice = await missNotice(page, aid);
  const running = await pollHintText(page, 'Polled');
  await expect.poll(async () => (await hintLog(page)).some(h => h.t === running), { timeout: 15000 }).toBe(true);
  const log = await hintLog(page);
  expect(log.findIndex(h => h.t === running), 'the poll hint follows the notice').toBeGreaterThan(notice);
  expect(log.filter(h => POLL_HINT.test(h.t)).map(h => h.t), 'the jump\'s board is the one named, once').toEqual([running]);
  expect(await guardHits(page), 'no native frame').toBe(0);
});

// PTT asks both boards' poll questions, the jump's and, on the walk back, the
// list's own. The reader never left that list: only the jump's board is named.
test('the same jump from the list of a board with a poll of its own: only the jump\'s board is named', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Voting');
  const [voting, polled] = [await pollHintText(page, 'Voting'), await pollHintText(page, 'Polled')];
  await expect.poll(async () => (await hintLog(page)).some(h => h.t === voting), { timeout: 15000 }).toBe(true);
  await quiet(page);
  await page.evaluate(() => { window.__hintLog.length = 0; });
  const aid = await missingOn(page, 'Polled');
  await jumpByCode(page, `Polled #${aid}`);
  await missNotice(page, aid);
  await pttOn(page, 'articleList', 'Voting');
  await routeIdle(page);
  await quiet(page);
  await expect.poll(async () => (await hintLog(page)).filter(h => POLL_HINT.test(h.t)).map(h => h.t), { timeout: 15000 }).toEqual([polled]);
  // Nothing waits behind it: hints show in turn (flashListHintNext).
  expect(await page.evaluate(() => (window.__app.view._nextHints || []).map(h => h.msg)), 'no word of the poll of the board the reader stayed on').toEqual([]);
  await seesList(page, 'Voting');
  expect(await guardHits(page), 'no native frame').toBe(0);
});

test('a jump from an easy-reading article to a missing article of another board stays on the article; a Back made while PTT is walked back reveals the list, and PTT follows', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Plain');
  await tapCard(page, cardWith(page, `Plain topic ${SIZE}`));
  await pttOn(page, 'article', 'Plain');
  await expect.poll(() => pageSees(page), { timeout: 10000 }).toContain(`Body of article ${SIZE}`);
  await routeIdle(page);
  await quiet(page);
  const aid = await missingOn(page, 'Other');
  await holdFrom(page, { sent: 'Plain' });
  await jumpByCode(page, `Other #${aid}`);
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  await staysOn(page, aid, async () => {
    expect(await pageSees(page), 'the article left').toContain(`Body of article ${SIZE}`);
  });
  await androidBack(page);
  // The list below the article shows at once.
  await seesList(page, 'Plain');
  await releasePtt(page);
  await pttOn(page, 'articleList', 'Plain');
  await routeIdle(page);
  await quiet(page);
  await seesList(page, 'Plain');
  expect(await guardHits(page), 'no native frame').toBe(0);
});

// PTT never answers the walk back: the page is one PTT did not follow, as
// after any Back (#346), and pull to refresh brings PTT there again (#347).
test('PTT silent on the walk back: the list stays and says PTT did not follow; pull to refresh brings PTT back', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Plain');
  const left = (await readerSees(page)).rows;
  const aid = await missingOn(page, 'Other');
  await holdFrom(page, { sent: 'Plain' });
  await jumpByCode(page, `Other #${aid}`);
  await missNotice(page, aid);
  const notFollowed = await page.evaluate(() => window.__i18n('stack_pttNotFollowing'));
  await expect.poll(async () => (await hintLog(page)).some(h => h.t === notFollowed), { timeout: 20000 }).toBe(true);
  expect((await readerSees(page)).rows, 'the list left, as it was').toEqual(left);
  await releasePtt(page);
  await routeIdle(page);
  await pullToRefresh(page);
  await expect(page.locator(ANY_LAYER), 'the real list takes over').toHaveCount(0, { timeout: 15000 });
  await pttOn(page, 'articleList', 'Plain');
  await routeIdle(page);
  await quiet(page);
  await seesList(page, 'Plain');
  await tapCard(page, cardWith(page, `Plain topic ${SIZE - 8}`));
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain(`Body of article ${SIZE - 8}`);
  expect(await guardHits(page), 'no native frame').toBe(0);
});

test('an article-code link in an article to a missing article of the same board stays on the article, and PTT is back on it', async ({ page }) => {
  await boot(page);
  const aid = await missingOn(page, 'Plain');
  await page.evaluate(([aid, id]) => { window.__phonePtt.boardOf('Plain').comments[id] = [`#${aid} (Plain)`]; }, [aid, SIZE]);
  await openFromHome(page, 'Plain');
  await tapCard(page, cardWith(page, `Plain topic ${SIZE}`));
  await pttOn(page, 'article', 'Plain');
  await expect.poll(() => pageSees(page), { timeout: 10000 }).toContain(`Body of article ${SIZE}`);
  await routeIdle(page);
  await quiet(page);
  await page.locator(MAIN).getByText(`#${aid}`).last().tap();
  await missNotice(page, aid);
  await pttOn(page, 'article', 'Plain');
  await routeIdle(page);
  await quiet(page);
  await staysOn(page, aid, async () => {
    expect(await pageSees(page), 'the article left').toContain(`Body of article ${SIZE}`);
  });
  await androidBack(page);
  await seesList(page, 'Plain');
  await pttOn(page, 'articleList', 'Plain');
});

// The board's own list is the list the link ends on: it stays as it was, and
// one Back leaves it (#478).
test('a link to a missing article of the board whose list shows stays on that list; one Back reveals the dashboard', async ({ page }) => {
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await boot(page);
  await openFromHome(page, 'Plain');
  const left = (await readerSees(page)).rows;
  const aid = await missingOn(page, 'Plain');
  await deepLink(page, 'Plain', aid);
  await missNotice(page, aid);
  await routeIdle(page);
  await pttOn(page, 'articleList', 'Plain');
  await quiet(page);
  await staysOn(page, aid, async () => {
    expect((await readerSees(page)).rows, 'the list left, as it was').toEqual(left);
  });
  expect(await page.evaluate(() => window.pttHostBack())).toBe(true);
  await expect.poll(async () => (await homeSees(page))?.boards, { timeout: 5000 }).toEqual(['Plain', 'Other', 'Polled', 'Voting']);
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 15000 }).toBe('menu');
  expect(await guardHits(page), 'no native frame').toBe(0);
});

// PTT never answers the search: no box is on screen to close, so no key
// follows the search, and the list the code was typed on stays with a message
// (#495; mobile_jump_waits.offline.spec.js covers what comes after).
test('no answer to the search: nothing more is sent, and the list stays with a message', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Plain');
  const aid = await missingOn(page, 'Other');
  const left = (await readerSees(page)).rows;
  await recordSends(page);
  await holdFrom(page, { sent: '^#' });
  const from = await markStep(page);
  await jumpByCode(page, `Other #${aid}`);
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  const notice = await page.evaluate(aid => window.__i18n('aidJump_unanswered').replace('{0}', '#' + aid), aid);
  await expect.poll(async () => (await hintLog(page)).some(h => h.t === notice), { timeout: 15000 }).toBe(true);
  await routeIdle(page);
  const sent = (await sendsSince(page, from)).map(k => k.replace(/\f/g, '')).filter(Boolean);
  const search = sent.findIndex(k => k.startsWith('#' + aid));
  expect(search, 'the search went out').toBeGreaterThanOrEqual(0);
  expect(sent.slice(search + 1), 'no key after the search').toEqual([]);
  expect((await readerSees(page)).rows, 'the list left, as it was').toEqual(left);
  expect(await guardHits(page), 'no native frame').toBe(0);
});
