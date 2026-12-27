// A board whose last page holds only its ★ rows (置底文), with no numbered
// article (#481; read.c#i_read: the ★ rows follow the newest article, so they
// stand alone when the articles end on a page boundary). PTT is on that page
// after the list has read on to its end, after a ★ article is left, or on
// entry, when it kept its place there (getkeep). The easy-reading list never
// gives way to PTT's native screen:
//   - a list the app holds stays as the reader left it (rows, place, unread
//     marks, selected row) after a jump to a missing article, by a bare code
//     or by `Board #code`, and under a Back;
//   - with nothing held (entering the board, a link), the list starts from the
//     page before, asked for once, under the loading page;
//   - a board with ★ rows only shows them as its whole list.
// After each, a tap opens its article, both ends of the list read in, and pull
// to refresh works.
//
// PTT is the controlled PTT of helpers/phone_ptt.js; no live PTT. The native
// grid guard is on (offline-mobile) and read over the whole run.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, readerSees, pageSees, homeSees, appBar, tapAt, tapCard, cardWith, pttWhere, quiet, swipeList, listRests, scrollToEnd, scrollToTop,
  topRow, shownRows, pullToRefresh, holdFrom, stopLimits, heldAnswers, releasePtt, ANY_LAYER, ON_TOP, MAIN
} = require('../helpers/phone_ptt');
const { recordSends, markStep, sendsSince } = require('../helpers/step_sends');

const STARS = ['[公告] rules', '[公告] index', '[公告] contact'];
const BOARDS = ['Full', 'Kept', 'Stars', 'Plain'];
const WORLD = {
  home: { favorites: BOARDS },
  boards: {
    // Scrolled back a little from its end, the list must not read ahead at its
    // top (within two pages of the first row held), which would take PTT away
    // from the ★ rows: it is entered three pages and more before its end, so
    // the page entered alone is far enough, whatever was read in since.
    Full: { pages: 5, pinned: STARS, kept: -140 },
    Kept: { pages: 2, pinned: STARS, kept: 1 },
    Stars: { size: 0, pinned: STARS }
  },
  boardSize: 30,
  latency: 30
};
const PAGE_UP = '\x1b[5~';

test.use({ viewport: { width: 411, height: 840 } });
// Each test scrolls a list of some two hundred articles to its end: about
// 10 s alone, several times that on a loaded machine.
test.describe.configure({ timeout: 180000 });

async function boot(page) {
  // The app shell, which hands the system Back to the page (pttHostBack).
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await bootPhonePtt(page, WORLD);
  await expect.poll(async () => (await homeSees(page))?.boards).toEqual(BOARDS);
  await page.evaluate(() => {
    window.__hintLog = [];
    const flash = window.__app.view.flashListHint.bind(window.__app.view);
    window.__app.view.flashListHint = (t, ...rest) => { window.__hintLog.push(t); return flash(t, ...rest); };
  });
}

// No native frame since the boot; the guard is read after every test too, so
// a step that leaves the native screen again by its end still counts.
const guardHits = page => page.evaluate(() => window.__nativeGridGuard.hits.length);
test.afterEach(async ({ page }) => {
  expect(await guardHits(page), 'no native frame in the whole run').toBe(0);
});

const routeIdle = page => expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active && window.__app.commandQueue.idle), { timeout: 15000 }).toBe(true);
async function settled(page) {
  await routeIdle(page);
  await quiet(page);
}
async function pttOn(page, surface, board) {
  await expect.poll(async () => { const w = await pttWhere(page); return [w.surface, w.board]; }, { timeout: 15000 }).toEqual([surface, board]);
}

// PTT's page is `board`'s last one, ★ rows only.
const pttOnStars = async (page, board) => {
  await pttOn(page, 'articleList', board);
  expect(await page.evaluate(() => {
    const s = window.__phonePtt.state;
    const n = s.board.articles.length;
    return { stars: s.board.cursor > n, over: n % (window.__app.buf.rows - 4) };
  }), 'PTT shows the page of ★ rows only').toEqual({ stars: true, over: 0 });
};

const codeOf = (page, board, id) => page.evaluate(([board, id]) => {
  const p = window.__phonePtt;
  const b = p.boardOf(board);
  return p.aidOf(b, [...b.articles, ...b.pinned].find(a => a.id === id));
}, [board, id]);
const missingOn = async (page, board) => {
  const aid = await codeOf(page, board, 7);
  return aid.slice(0, 7) + (aid[7] === 'A' ? 'B' : 'A');
};
const firstStar = page => page.evaluate(() => window.__phonePtt.boardOf('Full').pinned[0].id);
const sizeOf = (page, board) => page.evaluate(board => window.__phonePtt.boardOf(board).articles.length, board);

const deepLink = (page, board, aid) => page.evaluate(([board, aid]) => { window.location.replace('#' + board + '/' + aid); }, [board, aid]);
async function jumpByCode(page, text) {
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__aidJump"]').tap();
  const input = page.locator('input[name="aidCode"]');
  await input.fill(text);
  await input.press('Enter');
}
// The notice: a jump's from a list or an article, in the app's language, or a
// link's.
const isMiss = (text, aid) => text.includes(aid) && /找不到|not found|no article|no longer|isn't|is not/i.test(text);
async function missNotice(page, aid) {
  await expect.poll(async () => (await page.evaluate(() => window.__hintLog)).find(t => isMiss(t, aid)) ?? null, { timeout: 15000 }).not.toBeNull();
  expect((await page.evaluate(() => window.__hintLog)).filter(t => t.includes('原生')), 'no word of a native screen').toEqual([]);
}

// The list the reader sees: its rows with their unread marks, the first row
// and how far it is scrolled, and the row marked as selected.
async function listSeen(page) {
  const { rows, title, blank } = await readerSees(page);
  const selected = await page.locator(ON_TOP).evaluateAll((roots, layer) => {
    const list = roots.find(el => el.matches(layer)) || roots[0];
    return [...list.querySelectorAll('.listCard')].filter(c => c.querySelector('.listCardCursor')?.textContent.includes('>')).map(c => c.innerText);
  }, ANY_LAYER);
  return { rows, title, blank, top: await topRow(page, ON_TOP), selected: selected.map(t => t.replace(/\s+/g, ' ')) };
}
async function seesList(page, board, text = `${board} topic`) {
  await expect.poll(async () => {
    const seen = await readerSees(page);
    return !seen.blank && seen.title === board && seen.rows.some(r => r.includes(text));
  }, { timeout: 15000 }).toBe(true);
}
const systemBack = async page => expect(await page.evaluate(() => window.pttHostBack())).toBe(true);

// The keys PTT got since `from`, repaint requests aside.
const keysSince = async (page, from) => (await sendsSince(page, from)).map(k => k.replace(/\f/g, '')).filter(Boolean);

async function openFromHome(page, board) {
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${board}"]`));
  await pttOn(page, 'articleList', board);
}

// Full's list, entered among its older articles and read on to its end (the
// last page read in is the ★ rows alone), then scrolled back a little.
async function leaveFullOnStars(page) {
  await openFromHome(page, 'Full');
  await seesList(page, 'Full');
  await settled(page);
  await scrollToEnd(page);
  await swipeList(page, 260);
  await listRests(page);
  await settled(page);
  await pttOnStars(page, 'Full');
  const left = await listSeen(page);
  expect(left.rows.some(r => / \+\d+\/\d+$/.test(r)), 'unread rows before the jump').toBe(true);
  return left;
}

// A row of the page opens its article, and Back comes back to the list.
async function opensAndReturns(page, board) {
  const row = (await readerSees(page)).rows.find(r => r.includes(`${board} topic`));
  const id = Number(/topic (\d+)/.exec(row)[1]);
  await page.locator(`${MAIN} .listCard, ${ANY_LAYER} .listCard`).filter({ hasText: new RegExp(`topic ${id}(?!\\d)`) }).first().locator('.listCardBody').tap();
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toMatch(new RegExp(`Body of article ${id}\\b`));
  await pttOn(page, 'article', board);
  await settled(page);
  await systemBack(page);
  await seesList(page, board);
  await pttOn(page, 'articleList', board);
  await settled(page);
  await expect(page.locator(ANY_LAYER), 'the real list takes over').toHaveCount(0, { timeout: 15000 });
}

// Both ends of the list read in, and pull to refresh reads it again.
async function readsOn(page, board) {
  await scrollToTop(page);
  expect((await topRow(page)).num, 'the oldest article').toBe('1');
  await pullToRefresh(page);
  await settled(page);
  await seesList(page, board);
  await scrollToEnd(page);
  expect((await readerSees(page)).rows.at(-1), 'the last ★ row').toContain(STARS[2]);
}

const JUMPS = [
  { name: 'a bare code', text: aid => `#${aid}`, on: 'Full' },
  { name: '`Board #code` of the same board', text: aid => `Full #${aid}`, on: 'Full' },
  { name: '`Board #code` of another board', text: aid => `Plain #${aid}`, on: 'Plain' }
];

for (const { name, text, on } of JUMPS) {
  test(`a list left on the page of ★ rows stays as it was after a jump to a missing article: ${name}`, async ({ page }) => {
    await boot(page);
    const left = await leaveFullOnStars(page);
    const aid = await missingOn(page, on);
    await jumpByCode(page, text(aid));
    await missNotice(page, aid);
    await settled(page);
    await pttOn(page, 'articleList', 'Full');
    expect(await listSeen(page), 'the list as it was left').toEqual(left);
    await opensAndReturns(page, 'Full');
  });

  test(`the list kept by such a jump still reads in at both ends and refreshes: ${name}`, async ({ page }) => {
    await boot(page);
    await leaveFullOnStars(page);
    const aid = await missingOn(page, on);
    await jumpByCode(page, text(aid));
    await missNotice(page, aid);
    await settled(page);
    await readsOn(page, 'Full');
  });

  test(`the same jump from a ★ article stays on the article, and Back shows the list as it was: ${name}`, async ({ page }) => {
    await boot(page);
    await openFromHome(page, 'Full');
    await seesList(page, 'Full');
    await settled(page);
    await scrollToEnd(page);
    await tapCard(page, cardWith(page, STARS[0]));
    const star = `Body of article ${await firstStar(page)}`;
    await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain(star);
    await settled(page);
    const aid = await missingOn(page, on);
    await jumpByCode(page, text(aid));
    await missNotice(page, aid);
    await settled(page);
    expect(await pageSees(page), 'the article stays').toContain(star);
    await systemBack(page);
    await seesList(page, 'Full');
    await pttOn(page, 'articleList', 'Full');
    await settled(page);
    await seesList(page, 'Full');
    await opensAndReturns(page, 'Full');
  });
}

test('Back from a ★ article lands on the page of ★ rows: the list is as it was left', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Full');
  await seesList(page, 'Full');
  await settled(page);
  await scrollToEnd(page);
  const left = (await listSeen(page)).rows;
  await tapCard(page, cardWith(page, STARS[1]));
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article');
  await settled(page);
  await systemBack(page);
  await seesList(page, 'Full');
  await settled(page);
  await pttOnStars(page, 'Full');
  await expect(page.locator(ANY_LAYER), 'the real list takes over').toHaveCount(0, { timeout: 15000 });
  const unmarked = rows => rows.map(r => r.replace(/ \+(\d+\/\d+)$/, ' $1'));
  expect(unmarked((await listSeen(page)).rows)).toEqual(unmarked(left));
  await opensAndReturns(page, 'Full');
});

test('entering a board PTT kept on the page of ★ rows: the loading page, one page asked for, then its list', async ({ page }) => {
  await boot(page);
  await recordSends(page);
  const from = await markStep(page);
  await stopLimits(page);
  await holdFrom(page, { sent: '\\x1b\\[5~' });
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Kept"]'));
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  await pttOn(page, 'articleList', 'Kept');
  expect((await readerSees(page)).rows, 'no row before the list can start').toEqual([]);
  expect((await sendsSince(page, from)).filter(k => k.includes(PAGE_UP)), 'asked for once').toHaveLength(1);
  await releasePtt(page);
  await seesList(page, 'Kept');
  await settled(page);
  expect((await appBar(page)).title).toBe('Kept');
  await opensAndReturns(page, 'Kept');
  await readsOn(page, 'Kept');
});

// PTT may take seconds to answer: the reader's Back never waits for it, and
// no key of theirs reaches PTT between the Page Up and its answer. The app's
// own limit on the Page Up (under a second) waits too (stopLimits): past it
// the Back goes to PTT.
test('Back while the page before is on its way, entering from the dashboard: the dashboard at once, and PTT follows once it answers', async ({ page }) => {
  await boot(page);
  await recordSends(page);
  await stopLimits(page);
  await holdFrom(page, { sent: '\\x1b\\[5~' });
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Kept"]'));
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  const from = await markStep(page);
  await systemBack(page);
  await expect.poll(async () => (await homeSees(page))?.boards, { timeout: 5000 }).toEqual(BOARDS);
  expect(await keysSince(page, from), 'nothing to PTT before it answers').toEqual([]);
  await releasePtt(page);
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 15000 }).toBe('menu');
  await settled(page);
  expect((await homeSees(page))?.boards, 'the late answer leaves the dashboard as it is').toEqual(BOARDS);
  await openFromHome(page, 'Plain');
  await seesList(page, 'Plain');
});

for (const act of ['Back', 'a key'])
  test(`${act} while the page before is on its way, no list held: the list shows for it at once`, async ({ page }) => {
    await boot(page);
    const id = await firstStar(page);
    await deepLink(page, 'Full', await codeOf(page, 'Full', id));
    await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain(`Body of article ${id}`);
    await settled(page);
    await recordSends(page);
    await stopLimits(page);
    await holdFrom(page, { sent: '\\x1b\\[5~' });
    await systemBack(page);
    await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    const from = await markStep(page);
    if (act === 'Back') {
      // A link opened the article, so no page is kept under the list: leaving
      // it takes PTT, and the reader's one Back goes on once PTT answers.
      await systemBack(page);
      await expect.poll(async () => (await shownRows(page)).length, { timeout: 5000 }).toBe(3);
      await releasePtt(page);
      await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 15000 }).toBe('menu');
      await settled(page);
      await expect.poll(async () => (await homeSees(page))?.boards, { timeout: 5000 }).toEqual(BOARDS);
      return;
    }
    await page.keyboard.press('v');
    await expect(page.locator('[data-mark-read="cancel"]')).toBeVisible();
    expect(await keysSince(page, from), 'nothing to PTT before it answers').toEqual([]);
    await page.locator('[data-mark-read="cancel"]').tap();
    await releasePtt(page);
    await settled(page);
    await seesList(page, 'Full');
    await opensAndReturns(page, 'Full');
  });

test('a link to a missing article of such a board, nothing held: the board\'s list with the notice; Back reveals the dashboard', async ({ page }) => {
  await boot(page);
  const aid = await missingOn(page, 'Kept');
  await deepLink(page, 'Kept', aid);
  await missNotice(page, aid);
  await settled(page);
  await seesList(page, 'Kept');
  await opensAndReturns(page, 'Kept');
  await systemBack(page);
  await expect.poll(async () => (await homeSees(page))?.boards, { timeout: 5000 }).toEqual(BOARDS);
});

test('Back from a ★ article a link opened, nothing held: the board\'s list', async ({ page }) => {
  await boot(page);
  const id = await firstStar(page);
  await deepLink(page, 'Full', await codeOf(page, 'Full', id));
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain(`Body of article ${id}`);
  await settled(page);
  await systemBack(page);
  await seesList(page, 'Full');
  await settled(page);
  await opensAndReturns(page, 'Full');
  await readsOn(page, 'Full');
});

test('a board with ★ rows only shows them as its list: a tap opens one, Back comes back, a missing code and pull to refresh keep them', async ({ page }) => {
  await boot(page);
  await openFromHome(page, 'Stars');
  await seesList(page, 'Stars', STARS[0]);
  await settled(page);
  const rows = (await readerSees(page)).rows;
  expect(rows, 'the ★ rows, and nothing else').toHaveLength(STARS.length);
  STARS.forEach((title, i) => expect(rows[i]).toContain(title));
  const titles = async () => (await readerSees(page)).rows.map(r => STARS.find(t => r.includes(t)));
  expect(await sizeOf(page, 'Stars')).toBe(0);

  await tapCard(page, cardWith(page, STARS[1]));
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 2');
  await settled(page);
  await systemBack(page);
  await settled(page);
  expect(await titles()).toEqual(STARS);

  await jumpByCode(page, '#1abcdefg');
  await missNotice(page, '1abcdefg');
  await settled(page);
  expect(await titles()).toEqual(STARS);

  await pullToRefresh(page);
  await settled(page);
  expect(await titles()).toEqual(STARS);
  await tapCard(page, cardWith(page, STARS[2]));
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 3');
});
