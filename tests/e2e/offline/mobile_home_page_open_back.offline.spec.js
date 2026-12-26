// Back while 分組討論區, 開信箱 or 線上使用者 opens from the home dashboard
// (#474), as for a board (mobile_home_open_back.offline.spec.js, #452): the
// dashboard as the reader left it, no busy hint, no leave-site hint, and a tap
// on it meanwhile runs once PTT is back, the last one winning.
//
// - 分組討論區 slides its loading page in at the tap; the Back, or a swipe,
//   shows the dashboard again at once.
// - 開信箱 and 線上使用者 keep the dashboard until PTT shows the page, which
//   then slides in; the Back cancels the open and the dashboard stays, a swipe
//   moves nothing, and a further Back is a Back on the dashboard.
//
// PTT took the open's keys (Ctrl-Z and a letter) at the tap, so it shows the
// page and is brought back with its own Back from there. It is on the main
// menu without one when the reader left before the keys went out (the
// favorites read still being brought back, #472), when it refuses a guest the
// user list, and when the mailbox is empty, whose notice takes one key.
//
// The controlled PTT of helpers/phone_ptt.js: its answers held from a chosen
// key on (holdFrom), or late by a second. The native grid guard is on, and
// `watchPages` records every painted frame.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootPhonePtt, setLatency, setFavorites, tapAt, holdFrom, releasePtt, heldAnswers, sentCount, sentSince, pttWhere,
  homeSees, readerSees, watchFor, watched, androidBack, swipeBack, stopLimits, quiet
} = require('../helpers/phone_ptt');
const { scrollIntoViewStable } = require('../helpers/layout');
const { watchPages, pagesSeen } = require('../helpers/painted_pages');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const HOME = { favorites: ['Other', 'Plain', 'Noted'] };
const WORLD = {
  home: HOME, boardSize: 30, latency: 30,
  lists: { 'Group001 分類001': ['Other'], 'Group002 分類002': ['Another'] }
};
const LEFT = '\x1b[D';
const FORBIDDEN = /處理中|A command is in progress|逾時|搜尋中|離開本站|開不了|Could not open|PTT 沒有跟著|did not follow|信箱裡沒有信/;
const NOT_FOLLOWED = /PTT 沒有跟著|did not follow/;
const LEAVE_SITE = /離開本站/;

// Each entry: its button, the keys it sends PTT, where PTT then is, and
// whether a loading page slides in at the tap.
const OPENS = {
  '分組討論區': { button: '[data-home-board-groups]', keys: '\x1ac', surface: 'boardList', loads: true },
  '開信箱': { button: '[data-home-mail]', keys: '\x1am', surface: 'mailList' },
  '線上使用者': { button: '[data-home-users]', keys: '\x1au', surface: 'userList' }
};
const BACKS = {
  'Android Back': page => androidBack(page),
  'the Android host Back': page => page.evaluate(() => window.pttHostBack()),
  'a Back key': page => ptt.sendKey(page, 'ArrowLeft'),
  'a swipe': page => swipeBack(page)
};
const backsOf = how => Object.entries(BACKS).filter(([kind]) => OPENS[how].loads || kind !== 'a swipe');
const real = selector => `#homeDashboard ${selector}`;
const revealed = selector => `[data-stack-layer="home"] ${selector}`;
const heldFrom = (page, keys) => holdFrom(page, { sent: keys.replace('\x1a', '\\x1a') });

async function boot(page, how, home = {}) {
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await bootPhonePtt(page, { ...WORLD, home: { ...HOME, ...home } });
  await recordHints(page);
  await scrollIntoViewStable(page, real(OPENS[how].button));
  return homeSees(page);
}
const tap = (page, how) => tapAt(page, page.locator(real(OPENS[how].button)));
// The open is under way: its page loads, or the dashboard waits for it.
const opening = (page, how) => expect.poll(async () => {
  const home = await homeSees(page);
  return OPENS[how].loads ? (await readerSees(page)).blank && !home : home?.layer === 'live';
}, 'the open is under way').toBe(true);

// The reader taps `how`, whose answer PTT holds.
async function openHeld(page, how) {
  await heldFrom(page, OPENS[how].keys);
  await stopLimits(page);
  await watchPages(page);
  await tap(page, how);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await opening(page, how);
}

// A loading page has slid into its place: before that, a finger at the left
// edge touches the dashboard still showing there.
const inPlace = (page, how) => !OPENS[how].loads ? null : expect.poll(() => page.evaluate(() =>
  Math.abs(document.querySelector('.main').getBoundingClientRect().left) < 3), 'the loading page is in its place').toBe(true);

// The Back shows the dashboard within a second, as the reader left it.
async function backReveals(page, back, left) {
  await watchFor(page, 'home', () => !!window.__homeSees(), { max: 5000 });
  await back(page);
  expect(await watched(page, 'home'), 'the dashboard shows within a second').toBeLessThan(1000);
  const shown = await homeSees(page);
  expect(shown.boards, 'the 好讀我的最愛 buttons the reader left').toEqual(left.boards);
  expect(shown.firstOffset, 'where the reader left it').toBe(left.firstOffset);
}

// The dashboard shown after the Back takes taps: the live one, or the stack's
// layer from the end of the slide on.
const takesTaps = (page, how) => !OPENS[how].loads ? null : expect.poll(() => page.evaluate(() => {
  const { handoff } = window.__app.navigationStack;
  return !!handoff && !handoff.leavingBar;
})).toBe(true);
const tapShown = (page, how, selector) => tapAt(page, page.locator(OPENS[how].loads ? revealed(selector) : real(selector)).first());

// A board tapped on the revealed dashboard has its loading page in at once
// (#540): the reader gives it up before choosing something else. The other
// entries' Backs end on the real dashboard, which has no such page.
async function giveUpBoard(page, how) {
  if (!OPENS[how].loads) return;
  await expect.poll(() => page.evaluate(() => window.__readerSees().blank), 'the board\'s page is in').toBe(true);
  await androidBack(page);
  await takesTaps(page, how);
}

// PTT is back on its main menu with the real dashboard over it, as left, and
// a further Back is a Back from the dashboard: nothing goes to PTT.
async function settledAtHome(page, left) {
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    return window.__phonePtt.state.surface === 'menu' && !app.navigationStack.handoff && !document.querySelector('[data-article-exit-underlay]') &&
      app.homeDashboard.state.visible && window.__homeSees()?.layer === 'live';
  }), { timeout: 20000 }).toBe(true);
  await quiet(page);
  const shown = await homeSees(page);
  expect(shown.boards, 'the 好讀我的最愛 buttons the reader left').toEqual(left.boards);
  expect(shown.firstOffset, 'where the reader left it').toBe(left.firstOffset);
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
  const before = await sentCount(page);
  await androidBack(page);
  await expect.poll(async () => (await recordedHints(page)).some(h => LEAVE_SITE.test(h))).toBe(true);
  expect(await sentSince(page, before), 'nothing sent to PTT').toEqual([]);
}
// Neither the page left nor a PTT screen in any painted frame, nor a loading
// page for an open that shows none.
const onlyHome = async (page, how) => {
  const pages = await pagesSeen(page);
  expect(pages.filter(p => p !== 'home' && !(OPENS[how].loads && p === 'loading')), pages.join(' > ')).toEqual([]);
};
const backKeys = keys => keys.filter(k => k.includes(LEFT));

for (const [how, open] of Object.entries(OPENS)) {
  for (const [kind, back] of backsOf(how))
    test(`${how}: ${kind} before PTT answered shows the dashboard at once, and PTT follows`, async ({ page }) => {
      const left = await boot(page, how);
      await openHeld(page, how);
      if (kind === 'a swipe') await inPlace(page, how);
      const before = await sentCount(page);
      await backReveals(page, back, left);
      expect(await sentSince(page, before), 'no key while PTT is silent').toEqual([]);
      await releasePtt(page);
      await expect.poll(async () => backKeys(await sentSince(page, before)), { message: 'PTT\'s one Back, from the page it opened' }).toEqual([LEFT]);
      await settledAtHome(page, left);
      expect(backKeys(await sentSince(page, before))).toEqual([LEFT]);
      await onlyHome(page, how);
    });

  test(`${how}, PTT 1 s an answer: Back right after the tap shows the dashboard at once, and PTT follows`, async ({ page }) => {
    const left = await boot(page, how);
    await setLatency(page, 1000);
    await watchPages(page);
    const before = await sentCount(page);
    await tap(page, how);
    await opening(page, how);
    await backReveals(page, BACKS['Android Back'], left);
    await settledAtHome(page, left);
    expect(backKeys(await sentSince(page, before))).toEqual([LEFT]);
    await onlyHome(page, how);
  });

  test(`${how}, PTT quick: Back right after the tap ends on the dashboard, PTT on its main menu`, async ({ page }) => {
    const left = await boot(page, how);
    const before = await sentCount(page);
    await tap(page, how);
    // The Back races the page's arrival: it leaves the page loading or shown.
    await androidBack(page);
    await expect.poll(async () => !!(await homeSees(page))).toBe(true);
    await settledAtHome(page, left);
    expect(backKeys(await sentSince(page, before))).toEqual([LEFT]);
  });

  test(`${how}, PTT quick, no Back: the page slides in once, as a board does`, async ({ page }) => {
    await boot(page, how);
    await watchPages(page);
    await tap(page, how);
    await expect.poll(async () => (await pagesSeen(page)).at(-1)).toBe('list');
    await quiet(page);
    // PTT may answer before the loading page has covered the reading area.
    const pages = await pagesSeen(page);
    expect(pages.filter(p => p !== 'loading'), pages.join(' > ')).toEqual(['home', 'list']);
    expect(pages.filter(p => p === 'loading').length, pages.join(' > ')).toBeLessThanOrEqual(open.loads ? 1 : 0);
  });

  test(`${how}, PTT silent after a Back: the dashboard stays, says PTT did not follow, and nothing more is sent`, async ({ page }) => {
    const left = await boot(page, how);
    await heldFrom(page, open.keys);
    await tap(page, how);
    await opening(page, how);
    const before = await sentCount(page);
    await backReveals(page, BACKS['Android Back'], left);
    await expect.poll(async () => (await recordedHints(page)).some(h => NOT_FOLLOWED.test(h)), { timeout: 20000 }).toBe(true);
    expect(await sentSince(page, before), 'no key guessed').toEqual([]);
    expect((await homeSees(page))?.boards, 'the dashboard stays').toEqual(left.boards);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h) && !NOT_FOLLOWED.test(h))).toEqual([]);
  });

  test(`${how}: Back, then two boards tapped on the dashboard before PTT answers: the last one opens`, async ({ page }) => {
    await boot(page, how);
    await openHeld(page, how);
    await androidBack(page);
    await takesTaps(page, how);
    await tapShown(page, how, '[data-home-board="Noted"]');
    await giveUpBoard(page, how);
    await tapShown(page, how, '[data-home-board="Plain"]');
    await releasePtt(page);
    await expect.poll(() => pttWhere(page), { timeout: 20000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: 'Plain' }));
    await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Plain topic'))).toBe(true);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
  });

  test(`${how}: Back, then a board and an entry tapped on the dashboard before PTT answers: the entry opens`, async ({ page }) => {
    const names = Object.keys(OPENS);
    const next = names[(names.indexOf(how) + 1) % names.length];
    await boot(page, how);
    await openHeld(page, how);
    await androidBack(page);
    await takesTaps(page, how);
    await tapShown(page, how, '[data-home-board="Plain"]');
    await giveUpBoard(page, how);
    await tapShown(page, how, OPENS[next].button);
    await releasePtt(page);
    await expect.poll(() => pttWhere(page), { timeout: 20000 }).toEqual(expect.objectContaining({ surface: OPENS[next].surface }));
    await expect.poll(async () => (await readerSees(page)).rows.length).toBeGreaterThan(0);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
  });

  test(`${how} during 「更新中」: Back before PTT is back from its favorites shows the dashboard at once, and nothing opens`, async ({ page }) => {
    await boot(page, how);
    await setFavorites(page, ['Added', ...HOME.favorites]);
    await heldFrom(page, '\x1af');
    await scrollIntoViewStable(page, real('[data-home-refresh]'));
    await tapAt(page, page.locator(real('[data-home-refresh]')));
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await scrollIntoViewStable(page, real(open.button));
    const left = await homeSees(page);
    await tap(page, how);
    await opening(page, how);
    await watchPages(page);
    const before = await sentCount(page);
    await backReveals(page, BACKS['Android Back'], left);
    await releasePtt(page);
    await settledAtHome(page, left);
    expect(await sentSince(page, before), 'only the key that leaves the favorites').toEqual(['q']);
    await onlyHome(page, how);
  });
}

// ---- The dashboard waiting for PTT ---------------------------------------------

for (const how of ['開信箱', '線上使用者']) {
  const open = OPENS[how];
  test(`${how}: a swipe on the waiting dashboard moves nothing, and the page opens`, async ({ page }) => {
    await boot(page, how);
    await openHeld(page, how);
    await swipeBack(page);
    await releasePtt(page);
    await expect.poll(async () => (await pagesSeen(page)).at(-1)).toBe('list');
    await quiet(page);
    expect(await pagesSeen(page)).toEqual(['home', 'list']);
    expect(await pttWhere(page)).toEqual(expect.objectContaining({ surface: open.surface }));
  });

  for (const kind of ['Android Back', 'the Android host Back', 'a Back key'])
    test(`${how}: ${kind} twice, PTT silent: the second is a Back on the dashboard, and reaches neither PTT nor another app`, async ({ page }) => {
      const left = await boot(page, how);
      await openHeld(page, how);
      const before = await sentCount(page);
      await BACKS[kind](page);
      await BACKS[kind](page);
      const answer = kind === 'a Back key' ? /不支援|not supported/i : LEAVE_SITE;
      await expect.poll(async () => (await recordedHints(page)).filter(h => h).length).toBe(1);
      expect((await recordedHints(page))[0]).toMatch(answer);
      expect(await sentSince(page, before)).toEqual([]);
      await releasePtt(page);
      await expect.poll(async () => backKeys(await sentSince(page, before))).toEqual([LEFT]);
      await expect.poll(() => pttWhere(page)).toEqual(expect.objectContaining({ surface: 'menu' }));
      await quiet(page);
      expect(await homeSees(page)).toEqual({ ...left, layer: 'live' });
      expect(backKeys(await sentSince(page, before))).toEqual([LEFT]);
      await onlyHome(page, how);
    });

  test(`${how}, PTT silent past the wait after a Back: its page, arriving late, is not shown, and the next tap finds PTT there`, async ({ page }) => {
    const left = await boot(page, how);
    await heldFrom(page, open.keys);
    await watchPages(page);
    await tap(page, how);
    await opening(page, how);
    await androidBack(page);
    await expect.poll(async () => (await recordedHints(page)).some(h => NOT_FOLLOWED.test(h)), { timeout: 20000 }).toBe(true);
    await releasePtt(page);
    await expect.poll(() => pttWhere(page)).toEqual(expect.objectContaining({ surface: open.surface }));
    await quiet(page);
    expect(await homeSees(page)).toEqual({ ...left, layer: 'live' });
    await onlyHome(page, how);
    await tapAt(page, page.locator(real('[data-home-board="Plain"]')));
    await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Plain topic')), { timeout: 20000 }).toBe(true);
    expect(await pttWhere(page)).toEqual(expect.objectContaining({ surface: 'articleList', board: 'Plain' }));
  });
}

// ---- No page to open ---------------------------------------------------------

// The live dashboard, any loading page slid out, says why: the notice is readable
// there, wholly on the screen, over the dashboard.
async function noticeOnDashboard(page, text, left) {
  await expect.poll(() => page.evaluate(([source]) => {
    const hint = [...document.querySelectorAll('.ListHint')].find(e => new RegExp(source).test(e.textContent));
    if (!hint || window.__homeSees()?.layer !== 'live') return false;
    const box = hint.getBoundingClientRect();
    const on = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const above = on.indexOf(hint) >= 0 ? on.indexOf(hint) : on.findIndex(e => hint.contains(e));
    const seen = above >= 0 ? above < on.findIndex(e => e.closest('#homeDashboard')) : getComputedStyle(hint).pointerEvents === 'none';
    return seen && box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
      !document.querySelector('.stackEntryLoading, [data-stack-entry-underlay]');
  }, [text.source]), { message: 'the notice, on the dashboard', timeout: 20000, intervals: [50] }).toBe(true);
  expect(await homeSees(page), 'the dashboard the reader left').toEqual({ ...left, layer: 'live' });
}

for (const latency of [30, 1000]) {
  test(`an empty mailbox, PTT ${latency} ms an answer: the dashboard says so`, async ({ page }) => {
    const left = await boot(page, '開信箱', { noMail: true });
    await setLatency(page, latency);
    await watchPages(page);
    const before = await sentCount(page);
    await tap(page, '開信箱');
    await noticeOnDashboard(page, /信箱裡沒有信/, left);
    await quiet(page);
    expect(await pttWhere(page)).toEqual(expect.objectContaining({ surface: 'menu' }));
    expect(await sentSince(page, before), 'one key clears PTT\'s notice').toEqual([OPENS['開信箱'].keys, ' ']);
    await onlyHome(page, '開信箱');
  });

  test(`線上使用者 as a guest, PTT ${latency} ms an answer: the dashboard says so`, async ({ page }) => {
    const left = await boot(page, '線上使用者', { guest: true });
    await setLatency(page, latency);
    await watchPages(page);
    const before = await sentCount(page);
    await tap(page, '線上使用者');
    await noticeOnDashboard(page, /開不了|Could not open/, left);
    await quiet(page);
    expect(await sentSince(page, before)).toEqual([OPENS['線上使用者'].keys]);
    await onlyHome(page, '線上使用者');
  });
}

for (const [how, open] of Object.entries(OPENS))
  test(`${how}, PTT silent, no Back: the dashboard says so`, async ({ page }) => {
    const left = await boot(page, how);
    await heldFrom(page, open.keys);
    await watchPages(page);
    await tap(page, how);
    await opening(page, how);
    await noticeOnDashboard(page, /開不了|Could not open/, left);
    await onlyHome(page, how);
  });

test('an empty mailbox, Back before PTT answered: PTT\'s notice is cleared, and the dashboard stays', async ({ page }) => {
  const left = await boot(page, '開信箱', { noMail: true });
  await openHeld(page, '開信箱');
  const before = await sentCount(page);
  await backReveals(page, BACKS['Android Back'], left);
  await releasePtt(page);
  await settledAtHome(page, left);
  expect(await sentSince(page, before), 'one key, on PTT\'s notice').toEqual([' ']);
  await onlyHome(page, '開信箱');
});

test('線上使用者 as a guest, Back before PTT answered: PTT never left its main menu, and no key goes out', async ({ page }) => {
  const left = await boot(page, '線上使用者', { guest: true });
  await openHeld(page, '線上使用者');
  const before = await sentCount(page);
  await backReveals(page, BACKS['Android Back'], left);
  await releasePtt(page);
  await settledAtHome(page, left);
  expect(await sentSince(page, before)).toEqual([]);
  await onlyHome(page, '線上使用者');
});
