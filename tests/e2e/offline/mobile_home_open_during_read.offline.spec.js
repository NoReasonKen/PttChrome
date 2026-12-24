// A button of the home dashboard tapped while the dashboard reads 好讀我的最愛
// (「更新中」, #472): the read stops and that page opens at once. The dashboard
// keeps the contents of before the read, what the read had is discarded, and
// nothing reads again until 更新. Back shows the dashboard as it was left,
// without 「更新中」.
//
// The read drives PTT through its own favorites list (Ctrl-Z f, a page at a
// time, PTT's cursor put back where it was, q). The step whose answer is on
// its way when the reader taps keeps that answer; PTT is then walked back to
// the main menu, each key sent on the screen it is meant for, and only then
// does the open send its first key.
//
// The controlled PTT of helpers/phone_ptt.js; its answers are held from a
// chosen key of the read on (holdFrom), so that the tap lands at that moment.
// The native grid guard is on, and `watchPages` records every painted frame.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, setLatency, setFavorites, tapAt, holdFrom, releasePtt, heldAnswers, sentCount, sentSince, pttWhere, homeSees,
  readerSees, watchFor, watched, androidBack, quiet
} = require('../helpers/phone_ptt');
const { scrollIntoViewStable, waitRectStable } = require('../helpers/layout');
const { watchPages, pagesSeen } = require('../helpers/painted_pages');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

// More of 原生我的最愛 than a phone's page of PTT, PTT's cursor near the end: the
// read jumps to the first page, reads on from there, and puts the cursor back.
const FAVORITES = Array.from({ length: 80 }, (_, i) => `Fav${String(i + 1).padStart(2, '0')}`);
const CURSOR = 75;
const WORLD = {
  home: { favorites: FAVORITES, cursor: CURSOR }, boardSize: 30,
  lists: { 'Group001 分類001': ['Other'], 'Group002 分類002': ['Another'] }
};
const SLOW = 1000;
const RECENT = JSON.stringify({ pinned: [], recent: [{ text: 'Recent', uses: 1 }] });
const READ = '\x1af';
const UPDATING = /更新中|Updating/;
const BUSY = /處理中|A command is in progress/;

const OPENS = {
  'a 好讀我的最愛 button': { button: '[data-home-board="Fav03"]', at: { surface: 'articleList', board: 'Fav03' }, keys: /^sFav03\r/ },
  'a 最近看板 button': { button: '[data-home-recent="Recent"]', at: { surface: 'articleList', board: 'Recent' }, keys: /^sRecent\r/ },
  '開信箱': { button: '[data-home-mail]', at: { surface: 'mailList' }, keys: /^\x1am/ },
  '線上使用者': { button: '[data-home-users]', at: { surface: 'userList' }, keys: /^\x1au/ },
  '分組討論區': { button: '[data-home-board-groups]', at: { surface: 'boardList' }, keys: /^\x1ac/ }
};
// The read's steps: the key whose answer is on its way at the tap, and the
// keys that bring PTT back to the main menu once it is there.
const RESTORE = `${CURSOR}\r`;
const STAGES = {
  'the first screen': { sent: '\x1af', back: ['q'] },
  'the jump to the first page': { sent: '^\f?1\r', back: [RESTORE, 'q'] },
  'the second page': { sent: `^\f?(?!1\r|${CURSOR}\r)\\d+\r`, back: [RESTORE, 'q'] },
  'the cursor put back': { sent: `^\f?${CURSOR}\r`, back: ['q'] },
  'the main menu': { sent: '^\f?q', back: [] }
};

const dashboard = selector => `#homeDashboard ${selector}`;
const tap = (page, how) => tapAt(page, page.locator(dashboard(OPENS[how].button)));
// The reader scrolls the dashboard to `how`'s button; what it shows there.
async function scrollTo(page, how) {
  await scrollIntoViewStable(page, dashboard(OPENS[how].button));
  return homeSees(page);
}
async function tapRefresh(page) {
  const refresh = dashboard('[data-home-refresh]');
  await scrollIntoViewStable(page, refresh);
  await tapAt(page, page.locator(refresh));
}
const bare = keys => keys.map(k => k.replace(/\f/g, '')).filter(Boolean);
const favCursor = page => page.evaluate(() => window.__phonePtt.state.favCursor);
const updating = page => page.evaluate(() => window.__app.homeDashboard.state.fetching);

// On the dashboard, its 好讀我的最愛 read before; PTT's list has changed since.
async function boot(page, latency = SLOW) {
  await page.addInitScript(value => localStorage.setItem('pttchrome.homeRecentBoards.v2', value), RECENT);
  await bootPhonePtt(page, WORLD);
  await recordHints(page);
  await setFavorites(page, ['Added', ...FAVORITES]);
  await setLatency(page, latency);
  return homeSees(page);
}

// The dashboard reads again, asked by the reader, and PTT's answer to the
// read's key `sent` is held.
async function readHeld(page, sent) {
  await holdFrom(page, { sent });
  await tapRefresh(page);
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  await expect(page.locator('#homeDashboard [data-home-status]')).toHaveText(UPDATING);
}

async function opened(page, how) {
  await expect.poll(() => pttWhere(page), { timeout: 20000 }).toEqual(expect.objectContaining(OPENS[how].at));
  await expect.poll(async () => (await readerSees(page)).rows.length, { timeout: 10000 }).toBeGreaterThan(0);
  await quiet(page);
}

// The real dashboard as the reader left it, over PTT's main menu, and no read
// starting by itself.
async function homeAsLeft(page, left) {
  await expect.poll(() => pttWhere(page), { timeout: 20000 }).toEqual(expect.objectContaining({ surface: 'menu' }));
  await quiet(page);
  await expect.poll(async () => (await homeSees(page))?.layer).toBe('live');
  const before = await sentCount(page);
  // sleep-ok: a read the dashboard starts by itself comes 600 ms after the main menu.
  await page.waitForTimeout(1200);
  expect(await sentSince(page, before), 'nothing reads again').toEqual([]);
  const shown = await homeSees(page);
  expect(shown.boards, 'the contents of before the read').toEqual(left.boards);
  expect(shown.firstOffset, 'where the reader left it').toBe(left.firstOffset);
}

// 更新 reads PTT's list as it is now.
async function refreshReads(page) {
  await setLatency(page, 30);
  const before = await sentCount(page);
  await tapRefresh(page);
  await expect(page.locator('#homeDashboard [data-home-board="Added"]')).toBeVisible({ timeout: 15000 });
  expect(bare(await sentSince(page, before))[0]).toBe(READ);
}

for (const how of Object.keys(OPENS)) {
  test(`${how} during 「更新中」, PTT slow: the page opens, Back shows the dashboard as before the read, 更新 reads again`, async ({ page }) => {
    test.setTimeout(90000);
    await boot(page);
    await tapRefresh(page);
    await expect.poll(() => updating(page)).toBe(true);
    const left = await scrollTo(page, how);
    await watchPages(page);
    const before = await sentCount(page);
    await tap(page, how);
    await opened(page, how);
    const sent = bare(await sentSince(page, before));
    // Which step of the read the tap meets depends on the machine; the tests
    // below hold each one. Whichever it is, PTT leaves its favorites last.
    const opens = sent.flatMap((keys, i) => (OPENS[how].keys.test(keys) ? [i] : []));
    expect(opens, `one open, of: ${JSON.stringify(sent)}`).toHaveLength(1);
    expect(sent[opens[0] - 1], 'PTT leaves its favorites, then the open').toBe('q');
    const pages = await pagesSeen(page);
    expect(pages[0]).toBe('updating');
    expect(pages.slice(1).filter(p => !['home', 'loading', 'list'].includes(p)), pages.join(' > ')).toEqual([]);
    expect(pages.at(-1)).toBe('list');

    // Leaving 分組討論區 while PTT is slow ends in the notice that PTT did not
    // follow, with or without a read before it: Back is tried on a quick PTT.
    if (how === '分組討論區') await setLatency(page, 30);
    await watchPages(page);
    await watchFor(page, 'home', () => !!window.__homeSees(), { max: 5000 });
    await androidBack(page);
    expect(await watched(page, 'home'), 'the dashboard shows at once').toBeLessThan(1000);
    await homeAsLeft(page, left);
    expect((await pagesSeen(page)).filter(p => !['home', 'list'].includes(p)), 'no 「更新中」, no PTT screen').toEqual([]);
    await refreshReads(page);
  });
}

for (const [stage, { sent, back }] of Object.entries(STAGES)) {
  test(`a 好讀我的最愛 button while the read waits for ${stage}: no key goes out before that answer, and each next one on its own screen`, async ({ page }) => {
    await boot(page, 30);
    await readHeld(page, sent);
    await watchPages(page);
    const before = await sentCount(page);
    await tap(page, 'a 好讀我的最愛 button');
    await expect.poll(async () => (await pagesSeen(page)).at(-1), 'the board\'s page loads').toBe('loading');
    expect(await sentSince(page, before), 'no key before PTT\'s answer').toEqual([]);
    await releasePtt(page);
    await opened(page, 'a 好讀我的最愛 button');
    const keys = bare(await sentSince(page, before));
    expect(keys.slice(0, back.length + 1)).toEqual([...back, expect.stringMatching(OPENS['a 好讀我的最愛 button'].keys)]);
    expect(await favCursor(page), 'PTT\'s cursor in its favorites').toBe(CURSOR);
    const pages = await pagesSeen(page);
    expect(pages.filter(p => !['updating', 'home', 'loading', 'list'].includes(p)), pages.join(' > ')).toEqual([]);
  });
}

for (const how of Object.keys(OPENS).slice(1)) {
  test(`${how} on a first visit, nothing read yet: the page opens, and Back shows the dashboard offering to read`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('pttchrome.homeRecentBoards.v2', value), RECENT);
    await bootPhonePtt(page, { ...WORLD, holdFirstRead: true });
    await expect(page.locator('#homeDashboard [data-home-status]')).toHaveText(UPDATING);
    await watchPages(page);
    await tap(page, how);
    await releasePtt(page);
    await opened(page, how);
    await androidBack(page);
    await homeAsLeft(page, { boards: [], firstOffset: null });
    const pages = await pagesSeen(page);
    expect(pages.slice(1).filter(p => !['home', 'loading', 'list'].includes(p)), pages.join(' > ')).toEqual([]);
    await tapRefresh(page);
    await expect(page.locator('#homeDashboard [data-home-board="Fav03"]')).toBeVisible({ timeout: 15000 });
  });
}

test('a second tap right after 開信箱: the mailbox opens, and the second button says PTT is busy', async ({ page }) => {
  await boot(page, 30);
  await readHeld(page, READ);
  const before = await sentCount(page);
  await tap(page, '開信箱');
  await tap(page, 'a 好讀我的最愛 button');
  await tap(page, '開信箱');
  expect((await recordedHints(page)).filter(h => BUSY.test(h))).toHaveLength(2);
  await releasePtt(page);
  await opened(page, '開信箱');
  const keys = bare(await sentSince(page, before));
  expect(keys.filter(k => /^\x1am/.test(k)), 'one open').toHaveLength(1);
  expect(keys.filter(k => /^s/.test(k))).toEqual([]);
});

test('two quick taps on a 好讀我的最愛 button: one open', async ({ page }) => {
  await boot(page, 30);
  await readHeld(page, READ);
  const before = await sentCount(page);
  const box = await waitRectStable(page, dashboard(OPENS['a 好讀我的最愛 button'].button));
  const at = [box.left + box.width / 2, box.top + box.height / 2];
  await page.touchscreen.tap(...at);
  await page.touchscreen.tap(...at);
  await releasePtt(page);
  await opened(page, 'a 好讀我的最愛 button');
  expect(bare(await sentSince(page, before)).filter(k => /^s/.test(k))).toHaveLength(1);
});

test('Back before the board\'s page appears: the dashboard at once, PTT goes to its main menu, and no board is entered', async ({ page }) => {
  const left = await boot(page, 30);
  await readHeld(page, READ);
  await tap(page, 'a 好讀我的最愛 button');
  await expect.poll(async () => (await readerSees(page)).blank, 'the board\'s page loads').toBe(true);
  await watchPages(page);
  const before = await sentCount(page);
  await watchFor(page, 'home', () => !!window.__homeSees(), { max: 5000 });
  await androidBack(page);
  expect(await watched(page, 'home'), 'the dashboard shows at once').toBeLessThan(1000);
  await releasePtt(page);
  await homeAsLeft(page, left);
  expect(bare(await sentSince(page, before))).toEqual(['q']);
  expect((await pagesSeen(page)).filter(p => !['loading', 'home'].includes(p)), 'neither 「更新中」 nor a PTT screen').toEqual([]);
  expect((await recordedHints(page)).filter(h => /處理中|A command is in progress|開不了|Could not open|沒有跟著|did not follow|正在更新/.test(h))).toEqual([]);
  await refreshReads(page);
});

test('Back twice before PTT answers: the dashboard stays, and no key but the one leaving the favorites goes out', async ({ page }) => {
  const left = await boot(page, 30);
  await readHeld(page, READ);
  await tap(page, 'a 好讀我的最愛 button');
  await expect.poll(async () => (await readerSees(page)).blank, 'the board\'s page loads').toBe(true);
  await watchPages(page);
  const before = await sentCount(page);
  await androidBack(page);
  await androidBack(page);
  await releasePtt(page);
  await homeAsLeft(page, left);
  expect(bare(await sentSince(page, before))).toEqual(['q']);
  expect((await pagesSeen(page)).filter(p => !['loading', 'home'].includes(p))).toEqual([]);
});

test('Back before the board\'s page appears, then another board on the dashboard: that board opens', async ({ page }) => {
  await boot(page, 30);
  await readHeld(page, READ);
  await tap(page, 'a 好讀我的最愛 button');
  await expect.poll(async () => (await readerSees(page)).blank).toBe(true);
  await androidBack(page);
  await expect.poll(() => page.evaluate(() => !!window.__app.navigationStack.handoff)).toBe(true);
  await tapAt(page, page.locator('[data-stack-layer="home"] [data-home-board="Fav05"]').first());
  await releasePtt(page);
  await expect.poll(() => pttWhere(page), { timeout: 20000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: 'Fav05' }));
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Fav05 topic'))).toBe(true);
});

for (const how of ['a 好讀我的最愛 button', '開信箱', '分組討論區']) {
  test(`${how}, PTT silent: the dashboard says so and stays; once PTT answers, the button opens the page`, async ({ page }) => {
    test.setTimeout(90000);
    await boot(page, 30);
    await readHeld(page, READ);
    const left = await scrollTo(page, how);
    await watchPages(page);
    const before = await sentCount(page);
    await tap(page, how);
    await expect.poll(async () => (await recordedHints(page)).some(h => /開不了|Could not open/.test(h)), { timeout: 15000 }).toBe(true);
    expect(bare(await sentSince(page, before)), 'no key guessed').toEqual([]);
    await expect.poll(async () => (await pagesSeen(page)).at(-1)).toBe('home');
    await releasePtt(page);
    // PTT shows its favorites now; the dashboard stays.
    await expect.poll(() => pttWhere(page)).toEqual(expect.objectContaining({ surface: 'boardList' }));
    await quiet(page);
    expect((await homeSees(page)).boards).toEqual(left.boards);
    await tap(page, how);
    await opened(page, how);
    const pages = await pagesSeen(page);
    expect(pages.slice(1).filter(p => !['home', 'loading', 'list'].includes(p)), pages.join(' > ')).toEqual([]);
    await androidBack(page);
    await homeAsLeft(page, left);
    await refreshReads(page);
  });
}

test('PTT silent for 3 s with the board\'s page loading: the page waits, and the board opens', async ({ page }) => {
  await boot(page, 30);
  await readHeld(page, READ);
  await watchPages(page);
  await tap(page, 'a 好讀我的最愛 button');
  // sleep-ok: PTT's silence itself, while watchPages records each frame.
  await page.waitForTimeout(3000);
  await setLatency(page, 1500);
  await releasePtt(page);
  await opened(page, 'a 好讀我的最愛 button');
  const pages = await pagesSeen(page);
  expect(pages, pages.join(' > ')).toEqual(['updating', 'home', 'loading', 'list']);
});
