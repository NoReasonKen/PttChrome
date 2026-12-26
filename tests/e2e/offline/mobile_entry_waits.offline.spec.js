// A board that opens over a slow PTT (#446, #494), with the app's limits as
// they are (no stopLimits): from a board list, from a button of the home
// dashboard and from a search there. PTT needing 2, 3 or 4 s for each answer
// is not a failure: the loading page stays until the board shows, and the page
// below never comes back in between. Only a PTT that says nothing for 4.5 s
// ends the open: the reader is back on the page it was made on, with a message,
// and PTT's late answer changes nothing there. PTT's own screens on the way, a
// board's notes and its poll question above all, never show.
const { test, expect } = require('@playwright/test');
const {
  MAIN, bootPhonePtt, homeQuiet, boardListQuiet, boardCard, cardWith, tapCard, tapCardPart, tapAt, androidBack, quiet,
  setSerial, holdPtt, holdFrom, releasePtt, heldAnswers, pullToRefresh, pttWhere, closeHelp, POLL_HINT
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { openSearchField } = require('../helpers/search_sheet');
const { ITEMS: HELP_ITEMS } = require('../helpers/help_menu');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { installPaintedFrameProbe } = require('../helpers/layout');

// Noted shows its notes and waits for a key; Polled asks its poll question;
// Both shows long notes first, then the question.
const BOARDS = ['Plain', 'Other', 'Noted', 'Polled', 'Both'];
const BOARD_SCREENS = { notes: ['Noted'], polls: ['Polled', 'Both'], pollNotes: ['Both'] };
const LISTED = { kind: 'class', rows: BOARDS, boardSize: 30, ...BOARD_SCREENS };
const HOME = { home: { favorites: BOARDS }, boardSize: 30, ...BOARD_SCREENS };

const homeButton = (page, board) => page.locator(`#homeDashboard [data-home-board="${board}"]`);
const search = async (page, board) => {
  const input = await openSearchField(page);
  await input.pressSequentially(board);
  await input.press('Enter');
};
// Pull to refresh from a button of the dashboard.
const pullHome = async page => {
  const r = await homeButton(page, 'Plain').boundingBox();
  const x = r.x + r.width / 2;
  await touchDrag(page, { x, y: r.y + 10 }, { x, y: r.y + 290 }, 10);
};
// `open` taps the board on the real page, `openRevealed` on the page Back has
// just revealed.
const WAYS = {
  'a board list': {
    world: LISTED, origin: 'boards', failed: /進入看板逾時/,
    open: (page, board) => tapCard(page, boardCard(page, board)),
    openRevealed: (page, board) => tapCardPart(page,
      page.locator(`[data-stack-layer]:not([data-stack-parked]) .listCard[data-list-board="${board}"]`).first(), '.listCardBody')
  },
  'the home dashboard': {
    world: HOME, origin: 'home', failed: /Could not open|開不了看板/,
    open: (page, board) => tapAt(page, homeButton(page, board)),
    openRevealed: (page, board) => tapAt(page, page.locator(`[data-stack-layer="home"] [data-home-board="${board}"]`).first())
  },
  'a search on the home dashboard': {
    world: HOME, origin: 'home', failed: /Could not open|開不了看板/,
    open: search, openRevealed: search
  }
};

// Every page the reader sees from now on, in order, sheets aside: 'home', 'boards', 'board
// <name>', 'loading', or what else stands on the screen.
async function recordJourney(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(boards => {
    const journey = window.__journey = [];
    window.__paintedFrame.add(() => {
      const seen = window.__readerSees();
      // The search sheet is over the page.
      if (!seen.page && !window.__homeSees()) return;
      const text = seen.rows.join(' ');
      const board = /(\w+) topic \d+/.exec(text)?.[1];
      const now = window.__homeSees() ? 'home' : seen.blank ? 'loading' : board ? `board ${board}`
        : boards.every(name => text.includes(name)) ? 'boards' : `other: ${seen.rows.slice(0, 2).join(' / ')}`;
      if (now !== journey.at(-1)) journey.push(now);
    });
  }, BOARDS);
}
const journey = page => page.evaluate(() => window.__journey);
const opened = (page, board) => expect(cardWith(page, `${board} topic 30`)).toBeVisible({ timeout: 60000 });
// After a lost open, the same open again leads to the board. Its loading page
// counts as seen or not: with PTT quick again, the board can be there before
// the search sheet has slid away.
const reopened = (page, origin, board) => expect.poll(async () => {
  const seen = await journey(page);
  return [...seen.slice(0, 3), ...seen.slice(3).filter(now => now !== 'loading')];
}).toEqual([origin, 'loading', origin, `board ${board}`]);
// The page Back revealed takes taps: the page left has slid away.
const takesTaps = page => expect.poll(() => page.evaluate(() => {
  const { handoff } = window.__app.navigationStack;
  return !!handoff && !handoff.leavingBar;
})).toBe(true);
// What the app told the reader of the open: a board's poll is not about it.
const told = async page => (await recordedHints(page)).filter(hint => !POLL_HINT.test(hint));

for (const [from, way] of Object.entries(WAYS)) {
  const { world, origin, failed, open, openRevealed } = way;
  test.describe(`a board opened from ${from}`, () => {
    test.beforeEach(async ({ page }, info) => {
      info.setTimeout(150000);
      await bootPhonePtt(page, world);
      await quiet(page);
      await recordHints(page);
      await recordJourney(page);
    });

    for (const s of [2, 3, 4]) {
      test(`PTT takes ${s} s for each answer: it loads until it shows`, async ({ page }) => {
        await setSerial(page, s * 1000);
        await open(page, 'Both');
        await opened(page, 'Both');
        await expect.poll(() => journey(page)).toEqual([origin, 'loading', 'board Both']);
        expect(await told(page)).toEqual([]);
      });
    }

    // 2 s only: slower, the Back itself still ends 5 s after its last key
    // (page_stack.js#HANDOFF_TIMEOUT_MS) and drops the tap with a message.
    test('PTT takes 2 s for each answer: a board opened right after a Back loads until it shows', async ({ page }) => {
      await open(page, 'Both');
      await opened(page, 'Both');
      await quiet(page);
      await setSerial(page, 2000);
      await androidBack(page);
      await takesTaps(page);
      await openRevealed(page, 'Other');
      await opened(page, 'Other');
      await expect.poll(() => journey(page)).toEqual([origin, 'loading', 'board Both', origin, 'loading', 'board Other']);
      expect(await told(page)).toEqual([]);
    });

    // `hold`: from when on PTT says nothing. The reader is back where the open
    // was made, told once; what PTT says afterwards changes nothing.
    async function openLost(page, board, hold) {
      await hold();
      await open(page, board);
      await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
      await expect.poll(async () => (await told(page)).length, { message: 'the reader is told', timeout: 20000 }).toBe(1);
      expect((await told(page))[0]).toMatch(failed);
      expect((await told(page))[0], 'the reader is not on PTT\'s own screen').not.toMatch(/own screen|原生畫面/);
      await expect.poll(() => journey(page)).toEqual([origin, 'loading', origin]);
      await releasePtt(page);
      await quiet(page);
      expect(await journey(page), "PTT's late answer changes nothing").toEqual([origin, 'loading', origin]);
      expect(await told(page)).toHaveLength(1);
    }

    test('PTT says nothing from the start: back with a message, and a refresh and a tap open it', async ({ page }) => {
      await openLost(page, 'Other', () => holdPtt(page));
      if (origin === 'home') {
        await pullHome(page);
        await homeQuiet(page, BOARDS.length);
      } else {
        await pullToRefresh(page);
        await boardListQuiet(page);
      }
      await quiet(page);
      await open(page, 'Other');
      await opened(page, 'Other');
      await reopened(page, origin, 'Other');
    });

    // Where PTT falls silent: on the entry key, on the key that leaves the
    // notes, or on the one that leaves long notes for the poll question.
    for (const [board, surface] of from === 'a search on the home dashboard' ? [['Both', 'poll']]
      : [['Noted', 'articleList'], ['Polled', 'poll'], ['Both', 'poll']]) {
      test(`PTT falls silent inside ${board}: back with a message, and trying again opens it`, async ({ page }) => {
        await openLost(page, board, () => holdFrom(page, { surface }));
        if (origin === 'home') await open(page, board);
        else await pullToRefresh(page);
        await opened(page, board);
        await quiet(page);
        await reopened(page, origin, board);
      });
    }

    test('a Back while PTT is silent inside the board shows the page at once, and PTT follows once it answers', async ({ page }) => {
      await holdFrom(page, { surface: 'poll' });
      await open(page, 'Both');
      await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
      await androidBack(page);
      await expect.poll(() => journey(page), { timeout: 1500 }).toEqual([origin, 'loading', origin]);
      await releasePtt(page);
      await expect.poll(() => page.evaluate(() => !!window.__app.navigationStack.handoff), { timeout: 20000 }).toBe(false);
      await quiet(page);
      await expect.poll(() => journey(page)).toEqual([origin, 'loading', origin]);
      await expect(page.locator(MAIN)).toHaveCount(1);
      expect(await told(page)).toEqual([]);
    });
  });
}

// The favorites read passes PTT through 原生我的最愛, where it may still stand
// once the read was given up: a board tapped then opens from the main menu all
// the same, and Back from it leads home.
test('a board tapped after a favorites update PTT did not answer opens once PTT answers, and Back from it shows the dashboard', async ({ page }) => {
  await bootPhonePtt(page, HOME);
  await quiet(page);
  await recordHints(page);
  await recordJourney(page);
  await holdPtt(page);
  await tapAt(page, page.locator('[data-home-refresh]'));
  await expect.poll(async () => (await told(page)).length, { message: 'the reader is told', timeout: 20000 }).toBe(1);
  const before = await heldAnswers(page);
  await tapAt(page, homeButton(page, 'Other'));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(before);
  await releasePtt(page);
  await opened(page, 'Other');
  await quiet(page);
  await androidBack(page);
  await homeQuiet(page, BOARDS.length);
  await expect(page.locator(MAIN)).toHaveCount(1);
  expect(await journey(page)).toEqual(['home', 'loading', 'board Other', 'home']);
  expect(await told(page), 'nothing but the update failed').toHaveLength(1);
});

// The dashboard given back after such an open, with PTT answering again but
// standing inside the board: what the reader asks of it brings PTT to its main
// menu first, and the message names what happened, never that PTT is busy or
// the key unknown.
test.describe('the home dashboard after a board PTT did not open', () => {
  // `open` is lost, and PTT answers again.
  async function lost(page, open) {
    await quiet(page);
    await recordHints(page);
    await recordJourney(page);
    await holdPtt(page);
    await open();
    await expect.poll(async () => (await told(page)).length, { message: 'the reader is told', timeout: 20000 }).toBe(1);
    await releasePtt(page);
    await quiet(page);
  }

  async function lostInside(page) {
    await lost(page, () => tapAt(page, homeButton(page, 'Noted')));
    expect((await pttWhere(page)).surface, 'PTT is inside the board').not.toBe('menu');
    expect(await journey(page)).toEqual(['home', 'loading', 'home']);
  }

  test.beforeEach(async ({ page }) => {
    await bootPhonePtt(page, { ...HOME, home: { ...HOME.home, newMail: true }, lists: { 'Group001 分類001': BOARDS } });
  });

  // A link to an article of Other, handed over by another tab.
  const handLink = page => page.evaluate(() => {
    const { boardOf, aidOf } = window.__phonePtt;
    const board = boardOf('Other');
    window.__app.deepLinkController.request({ board: 'Other', aid: aidOf(board, board.articles[4]) }, { source: 'handoff' });
  });
  const linkOpened = page => expect(page.locator('.mobileAppBarText').filter({ hasText: 'Other topic 5' })).toBeVisible({ timeout: 20000 });
  // What a tap leaves PTT at: a board's notes, or the prompt that asks for a
  // board name.
  for (const [at, open] of [['inside the board', page => tapAt(page, homeButton(page, 'Noted'))],
    ['at the board-name prompt', page => search(page, 'Noted')]]) {
    test(`a link handed over with PTT ${at} opens its article, and Back leads to the dashboard`, async ({ page }) => {
      await lost(page, () => open(page));
      expect((await journey(page)).at(-1)).toBe('home');
      await handLink(page);
      await linkOpened(page);
      await quiet(page);
      await androidBack(page);
      await opened(page, 'Other');
      await quiet(page);
      await androidBack(page);
      await homeQuiet(page, BOARDS.length);
      expect((await journey(page)).slice(-2)).toEqual(['board Other', 'home']);
      expect((await told(page)).filter(hint => /not|無法|沒有/i.test(hint)), 'nothing but the board failed').toHaveLength(1);
    });
  }

  test('new mail in the notifications opens the mailbox, and Back shows the dashboard', async ({ page }) => {
    await lostInside(page);
    await page.locator('.messageInboxInline [data-inbox-bell]').tap();
    await page.locator('.messageInboxInline [data-inbox-open-mail]').tap();
    await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 20000 }).toBe('mailList');
    await expect.poll(async () => (await journey(page)).at(-1), { message: 'the mailbox shows' }).toMatch(/^other/);
    await quiet(page);
    await androidBack(page);
    await homeQuiet(page, BOARDS.length);
    expect((await journey(page)).at(-1)).toBe('home');
    expect((await pttWhere(page)).surface).toBe('menu');
    expect(await told(page), 'nothing but the board failed').toHaveLength(1);
  });

  test('the help key opens the help sheet, and closing it shows the dashboard', async ({ page }) => {
    await lostInside(page);
    await page.keyboard.press('h');
    await expect(page.locator('[data-sheet="help"] [data-help-item]')).toHaveCount(HELP_ITEMS.length, { timeout: 20000 });
    await expect.poll(async () => (await pttWhere(page)).surface).toBe('menu');
    await closeHelp(page);
    await homeQuiet(page, BOARDS.length);
    expect(await journey(page)).toEqual(['home', 'loading', 'home']);
    expect(await told(page), 'nothing but the board failed').toHaveLength(1);
  });

  // The board list keeps the page until a refresh, which goes on into the board.
  test('a link handed over a board list held after such an open asks for a refresh first, and opens after it', async ({ page }) => {
    await tapAt(page, page.locator('[data-home-board-groups]'));
    await boardListQuiet(page);
    await tapCard(page, page.locator('.listCard').first());
    await expect(boardCard(page, 'Both')).toBeVisible();
    await boardListQuiet(page);
    await lost(page, () => tapCard(page, boardCard(page, 'Both')));
    await handLink(page);
    const refresh = await page.evaluate(() => window.__i18n('deepLink_heldList'));
    await expect.poll(() => told(page)).toContain(refresh);
    await quiet(page);
    expect(await journey(page)).toEqual(['boards', 'loading', 'boards']);
    await pullToRefresh(page);
    await opened(page, 'Both');
    await quiet(page);
    await handLink(page);
    await linkOpened(page);
  });
});
