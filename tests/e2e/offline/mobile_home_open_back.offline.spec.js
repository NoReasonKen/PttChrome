// Back while a board opens from the home dashboard (#452): a 好讀我的最愛
// button, a 最近看板 button or a board chosen in the search sheet slides the
// board's page in, blank (讀取中) until PTT answers. A Back made then shows
// the dashboard again at once, as a live page: its buttons as the reader
// left them, taps on it remembered. No busy hint and no leave-site hint
// shows. PTT follows once the open settles, with keys checked against its
// screen only: the entry's keys went out at once (`s<board>` Enter and the
// entry-screen skip in one send, or the name typed into PTT's prompt), so
// PTT opens the board, answers its notes with their checked keys, and is
// brought back with PTT's own Back once the board's article list is shown;
// a name not typed yet is cancelled on PTT's prompt instead. The board's
// article list never shows, and once PTT is back at the main menu a further
// Back is a Back from the dashboard.
//
// The controlled PTT of helpers/phone_ptt.js; its answers are held from a
// chosen key on (holdFrom), so that the Back lands at that moment.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootPhonePtt, tapAt, holdFrom, releasePtt, heldAnswers, sentCount, sentSince, pttWhere, homeSees, readerSees,
  watchFor, watched, androidBack, quiet
} = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const FAVORITES = ['Other', 'Plain', 'Noted'];
const WORLD = { home: { favorites: FAVORITES }, notes: ['Noted'], boardSize: 30, latency: 30 };
const RECENT = name => ({ pinned: [], recent: [{ text: name, uses: 1 }] });
// Hints that must never show over the dashboard a Back revealed: busy and
// timeout messages, the leave-site hint, the open's failure notices, the
// stack's not-followed message and the poll hint of the board left.
const FORBIDDEN = /處理中|逾時|搜尋中|離開本站|開不了看板|沒有開出|PTT 沒有跟著|PTT did not follow|正在進行投票|找不到/;
const NOT_FOLLOWED = /PTT 沒有跟著|PTT did not follow/;
const LEAVE_SITE = /離開本站/;
const LEFT = '\x1b[D';

const BACKS = {
  'Android Back': page => androidBack(page),
  'the Android host Back': page => page.evaluate(() => window.pttHostBack()),
  'a Back key': page => ptt.sendKey(page, 'ArrowLeft')
};
const ANDROID_HOST = page => page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });

// The search sheet over the dashboard, its field focused, `name` typed. PTT's
// prompt takes the name as it is typed (board_search_bridge.js).
async function typeInSearchSheet(page, name) {
  await tapAt(page, page.locator('[data-key="__search"]'));
  const input = page.locator('input[name="searchKeyword"]');
  await input.waitFor();
  // The sheet has finished sliding up.
  await expect.poll(() => input.evaluate(el => document.getAnimations()
    .filter(a => a.playState === 'running' && a.effect?.target?.contains?.(el)).length)).toBe(0);
  await tapAt(page, input);
  await expect(input).toBeFocused();
  await page.keyboard.type(name);
}

// Each way to open a board from the dashboard: what the reader does before
// booting (`before`), and the open itself (`open`), which ends once the open
// is asked for.
const OPENS = {
  'a 好讀我的最愛 button': {
    open: (page, name) => tapAt(page, page.locator(`#homeDashboard [data-home-board="${name}"]`))
  },
  'a 最近看板 button': {
    before: (page, name) => page.addInitScript(value => localStorage.setItem('pttchrome.homeRecentBoards.v2', value), JSON.stringify(RECENT(name))),
    open: async (page, name) => {
      const recent = page.locator(`#homeDashboard [data-home-recent="${name}"]`);
      await expect(recent).toBeVisible();
      await tapAt(page, recent);
    }
  },
  'a board chosen in the search sheet': {
    open: async (page, name) => {
      await typeInSearchSheet(page, name);
      await quiet(page);
      await page.keyboard.press('Enter');
    }
  }
};

// The dashboard as the reader left it, as a page and not the blank page
// sliding in. Runs in the page.
function homeShown(boards) {
  const s = window.__homeSees();
  return !!s && boards.every(b => s.boards.includes(b));
}

// From now on, whether any painted frame shows an article list (its rows'
// titles), until `sawArticles` reads it.
const watchArticles = page => page.evaluate(() => {
  window.__sawArticles = false;
  const tick = () => {
    if (window.__readerSees().rows.some(r => r.includes('[閒聊]'))) window.__sawArticles = true;
    if (!window.__stopArticles) requestAnimationFrame(tick);
  };
  window.__stopArticles = false;
  requestAnimationFrame(tick);
});
const sawArticles = page => page.evaluate(() => { window.__stopArticles = true; return window.__sawArticles; });

// The app and PTT are back at the dashboard: PTT on the main menu, no Back
// under way, the real dashboard shown with the buttons the reader left.
async function settledAtHome(page, left) {
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'menu' }));
  await quiet(page);
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    return !app.navigationStack.handoff && !document.querySelector('[data-article-exit-underlay]') &&
      app.homeDashboard.state.visible && !!app.homeDashboard.rootElement();
  })).toBe(true);
  const shown = await homeSees(page);
  expect(shown?.layer, 'the real dashboard').toBe('live');
  expect(shown.boards, 'the 好讀我的最愛 buttons the reader left').toEqual(left.boards);
  expect(shown.firstOffset, 'where the reader left it').toBe(left.firstOffset);
}

// A further Back at the dashboard is a Back from the dashboard: nothing goes
// to PTT, and the leave-site hint says how to leave.
async function backFromDashboard(page) {
  const before = await sentCount(page);
  const hints = (await recordedHints(page)).length;
  await androidBack(page);
  await expect.poll(async () => (await recordedHints(page)).slice(hints).some(h => LEAVE_SITE.test(h))).toBe(true);
  expect(await sentSince(page, before), 'nothing sent to PTT').toEqual([]);
  expect(await pttWhere(page)).toEqual(expect.objectContaining({ surface: 'menu' }));
}

// Boots on the dashboard, `name` ready to open the way `how` says.
async function boot(page, how, name) {
  await OPENS[how].before?.(page, name);
  await bootPhonePtt(page, WORLD);
  await recordHints(page);
  return homeSees(page);
}

// The open's keys went out and PTT's answer is held; the board's page is
// blank, loading.
async function openHeld(page, how, name, hold) {
  await holdFrom(page, hold);
  await OPENS[how].open(page, name);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await expect.poll(async () => (await readerSees(page)).blank, 'the board\'s page loads').toBe(true);
}

// Sends `back` and checks that the dashboard shows within a second, with no
// key sent meanwhile.
async function backReveals(page, back, left) {
  const before = await sentCount(page);
  await watchFor(page, 'revealed', homeShown, { arg: left.boards, max: 5000 });
  await back(page);
  expect(await watched(page, 'revealed'), 'the dashboard shows within a second').toBeLessThan(1000);
  // PTT is still held: nothing more went out.
  expect(await sentSince(page, before)).toEqual([]);
  const shown = await homeSees(page);
  expect(shown.boards, 'the 好讀我的最愛 buttons the reader left').toEqual(left.boards);
  expect(shown.firstOffset, 'where the reader left it').toBe(left.firstOffset);
}

// The entry's keys: `s<board>` Enter in one send from a button, the name and
// Enter in PTT's prompt from the search sheet.
const ENTRY = name => `${name}\\r`;

for (const how of Object.keys(OPENS)) {
  for (const [kind, back] of Object.entries(BACKS)) {
    test(`${how}: ${kind} before PTT answered the entry shows the dashboard at once, and PTT follows`, async ({ page }) => {
      if (kind === 'the Android host Back') await ANDROID_HOST(page);
      const left = await boot(page, how, 'Other');
      await openHeld(page, how, 'Other', { sent: ENTRY('Other') });
      const before = await sentCount(page);
      await watchArticles(page);
      await backReveals(page, back, left);
      await releasePtt(page);
      await settledAtHome(page, left);
      const sent = await sentSince(page, before);
      expect(sent.filter(k => k.includes(LEFT)), 'PTT\'s one Back from the article list it opened').toEqual([LEFT]);
      expect(await sawArticles(page), 'the article list never shows').toBe(false);
      expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
      await backFromDashboard(page);
    });
  }

  test(`${how}: Android Back as the board's article list arrives shows the dashboard, and PTT follows`, async ({ page }) => {
    const left = await boot(page, how, 'Other');
    await openHeld(page, how, 'Other', { sent: ENTRY('Other') });
    const before = await sentCount(page);
    await releasePtt(page);
    // The Back races the list's arrival: it lands on the page loading or on
    // the list just shown, and waits behind that list's drawing. The
    // one-second bound is for a Back while the page loads (above); as for
    // #450, this moment checks where the app and PTT end up.
    await androidBack(page);
    await expect.poll(() => page.evaluate(homeShown, left.boards)).toBe(true);
    await settledAtHome(page, left);
    expect((await sentSince(page, before)).filter(k => k.includes(LEFT)), 'PTT\'s one Back from the article list').toEqual([LEFT]);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
    await backFromDashboard(page);
  });

  test(`${how}: PTT silent after the entry: the dashboard stays, says PTT did not follow, and sends nothing more`, async ({ page }) => {
    const left = await boot(page, how, 'Other');
    await openHeld(page, how, 'Other', { sent: ENTRY('Other') });
    const before = await sentCount(page);
    await backReveals(page, BACKS['Android Back'], left);
    await expect.poll(async () => (await recordedHints(page)).some(h => NOT_FOLLOWED.test(h)), { timeout: 15000 }).toBe(true);
    expect(await sentSince(page, before), 'no key guessed').toEqual([]);
    const shown = await homeSees(page);
    expect(shown?.boards, 'the dashboard stays').toEqual(left.boards);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h) && !NOT_FOLLOWED.test(h))).toEqual([]);
  });
}

// A board with an entry note: the note was answered with its checked key,
// and PTT's answer after it is held.
for (const how of ['a 好讀我的最愛 button', 'a board chosen in the search sheet']) {
  test(`${how}: Android Back while the board's notes are answered shows the dashboard at once, and PTT follows`, async ({ page }) => {
    const left = await boot(page, how, 'Noted');
    await openHeld(page, how, 'Noted', { surface: 'articleList' });
    const before = await sentCount(page);
    await watchArticles(page);
    await backReveals(page, BACKS['Android Back'], left);
    await releasePtt(page);
    await settledAtHome(page, left);
    expect((await sentSince(page, before)).filter(k => k.includes(LEFT)), 'PTT\'s one Back from the article list').toEqual([LEFT]);
    expect(await sawArticles(page), 'the article list never shows').toBe(false);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
    await backFromDashboard(page);
  });
}

test('the search sheet: Android Back before the name went out cancels PTT\'s prompt, and nothing opens', async ({ page }) => {
  const left = await boot(page, 'a board chosen in the search sheet', 'Other');
  // PTT's answer to the name typed (its completion list) is held, so the
  // Enter waits behind it.
  await holdFrom(page, { sent: 'Other ' });
  await typeInSearchSheet(page, 'Other');
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  const before = await sentCount(page);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await readerSees(page)).blank, 'the board\'s page loads').toBe(true);
  await watchArticles(page);
  await backReveals(page, BACKS['Android Back'], left);
  await releasePtt(page);
  await settledAtHome(page, left);
  const sent = await sentSince(page, before);
  expect(sent, 'the prompt\'s cancel key, on the prompt').toContain('\x03');
  expect(sent.filter(k => /Other\r/.test(k) || k.includes(LEFT)), 'no name typed, no Back from a board').toEqual([]);
  expect(await sawArticles(page), 'no article list').toBe(false);
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
  await backFromDashboard(page);
});

test('a tap on the dashboard a Back showed while a board opened opens that board once PTT is back', async ({ page }) => {
  await boot(page, 'a 好讀我的最愛 button', 'Other');
  await openHeld(page, 'a 好讀我的最愛 button', 'Other', { sent: ENTRY('Other') });
  await androidBack(page);
  const layerButton = page.locator('[data-stack-layer="home"] [data-home-board="Plain"]').first();
  await expect(layerButton).toBeVisible();
  // Once the slide has ended, as for any Back: the stack takes the revealed
  // dashboard's taps from then on.
  await expect.poll(() => page.evaluate(() => !!window.__app.navigationStack.handoff)).toBe(true);
  await tapAt(page, layerButton);
  await releasePtt(page);
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: 'Plain' }));
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Plain topic'))).toBe(true);
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
});
