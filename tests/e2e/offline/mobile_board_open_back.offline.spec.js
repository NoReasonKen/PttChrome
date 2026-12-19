// Back while a board opens from a board list (#450): a tap on a board card
// slides the board's page in, blank until PTT answers. A Back made then, at
// any point of the open (PTT's cursor still moving to the row, the Enter
// unanswered, the board's notes or its poll question being answered, the
// article list arriving), shows the board list again at once, as a live page:
// its rows as the reader left them, taps on it remembered and a further Back
// going deeper. PTT follows once the open settles, with keys checked against
// its screen only: none before the Enter is answered, then the board entry's
// own keys, then PTT's Back from the article list once that list is shown.
// Nothing flashes over the board list meanwhile, and the board's article list
// never shows again.
//
// The controlled PTT of helpers/phone_ptt.js; its answers are held from a
// chosen key on (holdFrom), so that the Back lands at that moment.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootPhonePtt, boardCard, cardWith, tapCard, pttWhere, holdFrom, releasePtt, heldAnswers, sentCount, sentSince,
  quiet, readerSees, topRow, shownRows, watchFor, watched, androidBack, BOARD_LAYER
} = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const WORLD = {
  kind: 'class', rows: ['Polled', 'Other', 'Noted', 'Σ:Group'], notes: ['Noted'], polls: ['Polled'],
  lists: { Group: ['InGroup', 'Second'] }, latency: 30
};
// Hints that must never show over the board list a Back revealed: the board
// list's busy and timeout messages, the leave-site hint, the stack's
// not-followed message and the poll hint of the board left.
const FORBIDDEN = /指令處理中|指令逾時|離開本站|PTT 沒有跟著|PTT did not follow|正在進行投票/;
const NOT_FOLLOWED = /PTT 沒有跟著|PTT did not follow/;
const LEFT = '\x1b[D';

const BACKS = {
  'Android Back': page => androidBack(page),
  'the Android host Back': page => page.evaluate(() => window.pttHostBack()),
  'a Back key': page => ptt.sendKey(page, 'ArrowLeft')
};
const ANDROID_HOST = page => page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });

// Whether the reader sees the board list `rows` (board names), as a page and
// not the blank page sliding in. Runs in the page.
function seesBoards(rows) {
  const s = window.__readerSees();
  return !s.blank && rows.every(name => s.rows.some(r => r.includes(name)));
}
const CLASS_ROWS = ['Polled', 'Other', 'Noted'];
const GROUP_ROWS = ['InGroup', 'Second'];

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

// The app and PTT are back on the board list: no Back is still under way.
async function settledOnBoardList(page, depth, rows) {
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'boardList', depth }));
  await quiet(page);
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    return !app.navigationStack.handoff && !document.querySelector('[data-article-exit-underlay]') &&
      app.boardListSession.state === 'active';
  })).toBe(true);
  await expect.poll(() => page.evaluate(seesBoards, rows)).toBe(true);
}

// Each moment of the open: the card tapped, the send from which PTT's
// answers are held, and what PTT is doing then.
const MOMENTS = {
  // PTT's cursor is on the first row: the tap on the second moves it there
  // first, and the Back comes before that move is answered.
  'before PTT moved its cursor to the row': {
    card: 'Other', hold: { sent: '^\\d+\\r' }, enterSent: false
  },
  'before PTT answered the Enter': {
    card: 'Other', hold: { surface: 'articleList' }
  },
  'while the board\'s notes are answered': {
    card: 'Noted', hold: { surface: 'articleList' }
  },
  'while the board\'s poll question is answered': {
    card: 'Polled', hold: { surface: 'articleList' }
  },
  'before PTT answered the Enter on a class group': {
    card: 'Group', hold: { depth: 2 }
  }
};

for (const [name, back] of Object.entries(BACKS)) {
  for (const [moment, m] of Object.entries(MOMENTS)) {
    test(`${name} ${moment} shows the board list at once, and PTT follows`, async ({ page }) => {
      if (name === 'the Android host Back') await ANDROID_HOST(page);
      await bootPhonePtt(page, WORLD);
      await recordHints(page);
      const top = await topRow(page);
      const rows = await shownRows(page);
      await holdFrom(page, m.hold);
      const card = m.card === 'Group' ? cardWith(page, 'Group') : boardCard(page, m.card);
      await tapCard(page, card);
      await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
      const before = await sentCount(page);
      await watchArticles(page);
      // Timed from just before the Back, as the reader would.
      await watchFor(page, 'revealed', seesBoards, { arg: CLASS_ROWS, max: 5000 });
      await back(page);
      expect(await watched(page, 'revealed'), 'the board list shows within a second').toBeLessThan(1000);
      // PTT is still held: nothing more went out, the Enter least of all.
      expect(await sentSince(page, before)).toEqual([]);
      await releasePtt(page);
      await settledOnBoardList(page, 1, CLASS_ROWS);
      const sent = await sentSince(page, before);
      if (m.enterSent === false) expect(sent.filter(k => k === '\r' || k === LEFT), 'no Enter, no Back').toEqual([]);
      else expect(sent.filter(k => k === LEFT).length, 'PTT\'s one Back from the page it opened').toBe(1);
      expect(await sawArticles(page), 'the article list never shows').toBe(false);
      expect(await topRow(page)).toEqual(top);
      expect(await shownRows(page)).toEqual(rows);
      expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
    });
  }

  test(`${name} as the article list arrives shows the board list at once, and PTT follows`, async ({ page }) => {
    if (name === 'the Android host Back') await ANDROID_HOST(page);
    await bootPhonePtt(page, WORLD);
    await recordHints(page);
    const rows = await shownRows(page);
    await holdFrom(page, { surface: 'articleList' });
    await tapCard(page, boardCard(page, 'Other'));
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await releasePtt(page);
    await back(page);
    await settledOnBoardList(page, 1, CLASS_ROWS);
    expect(await shownRows(page)).toEqual(rows);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
  });
}

// Inside a class group opened from the class list: the board list below it
// is a live layer too.
async function bootInGroup(page) {
  await bootPhonePtt(page, WORLD);
  await tapCard(page, cardWith(page, 'Group'));
  await expect.poll(() => page.evaluate(seesBoards, GROUP_ROWS)).toBe(true);
  await quiet(page);
  await recordHints(page);
}

test('two Backs while a board opens show the board list below, and PTT follows to it', async ({ page }) => {
  await bootInGroup(page);
  await holdFrom(page, { surface: 'articleList' });
  await tapCard(page, boardCard(page, 'InGroup'));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await watchFor(page, 'deeper', seesBoards, { arg: CLASS_ROWS, max: 5000 });
  // As the Android shell does: a Back goes to the page's history only while
  // the history guard's entry is there; page.goBack() issued before the guard
  // has restored it after the first Back does nothing.
  await androidBack(page);
  await androidBack(page);
  expect(await watched(page, 'deeper'), 'the class list shows within a second').toBeLessThan(1000);
  await releasePtt(page);
  await settledOnBoardList(page, 1, CLASS_ROWS);
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
});

test('a tap on the board list a Back showed while a board opened opens that board once PTT is back', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await recordHints(page);
  await holdFrom(page, { surface: 'articleList' });
  await tapCard(page, boardCard(page, 'Other'));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await androidBack(page);
  const layerCard = page.locator(`${BOARD_LAYER} .listCard[data-list-board="Noted"]`).first();
  await expect(layerCard).toBeVisible();
  // Once the slide has ended, as for any Back (mobile_stack_board_reveal):
  // the stack takes the revealed list's taps from then on.
  await expect.poll(() => page.evaluate(() => !!window.__app.navigationStack.handoff)).toBe(true);
  await layerCard.locator('.listCardBody').tap();
  await releasePtt(page);
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: 'Noted' }));
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Noted topic'))).toBe(true);
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
});

test('PTT silent after the Enter: the board list stays, says PTT did not follow, and a further Back still goes deeper', async ({ page }) => {
  await bootInGroup(page);
  await holdFrom(page, { surface: 'articleList' });
  await tapCard(page, boardCard(page, 'InGroup'));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await androidBack(page);
  await expect.poll(() => page.evaluate(seesBoards, GROUP_ROWS)).toBe(true);
  await expect.poll(async () => (await recordedHints(page)).some(h => NOT_FOLLOWED.test(h)), { timeout: 15000 }).toBe(true);
  await watchFor(page, 'deeper', seesBoards, { arg: CLASS_ROWS, max: 5000 });
  await androidBack(page);
  expect(await watched(page, 'deeper'), 'the class list shows within a second').toBeLessThan(1000);
});
