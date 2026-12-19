// A board with a running poll (#416): PTT asks its poll question on entering
// the board (poll.c#b_notes_poll), and again after 進板畫面 (`b`,
// bbs.c#b_notes). The owner's decision (2026-12-18): easy reading declines it
// for the reader with 晚點再說 (Ctrl-C), as it skips the board's entry screen.
// From every entrance the reader sees the board's article list open as on
// any board, no question shown, and the list's hint says the board runs a
// poll; Back from the list reveals the page it was opened from at once.
//
// PTT is the controlled PTT of helpers/phone_ptt.js, built from pttbbs's
// poll.c, bbs.c and vtuikit.c; no live PTT.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, boardCard, tapCard, tapAt, androidBack, pttWhere, pttPolls, quiet, holdPtt, releasePtt,
  readerSees, appBar, homeSees
} = require('../helpers/phone_ptt');

const SIZE = 30;
const ROWS = ['Polled', 'Other', 'Noted', 'Polls'];
const WORLD = {
  kind: 'class', rows: ROWS, boardSize: SIZE, polls: ['Polled'], latency: 30,
  pollNotes: ['Noted'],
  pollSets: {
    Noted: [{ title: 'Noted 板規修訂意見調查' }],
    Polls: [{ title: '板主選舉' }, { title: '看板改名', status: 'voted' }, { title: '活動票選' }]
  }
};
const HOME_WORLD = { home: { favorites: ['Polled', 'Other'] }, boardSize: SIZE, polls: ['Polled'], latency: 30 };
const HOME_BUTTON = '#homeDashboard [data-home-board="Polled"]';

// Every hint the list shows, from now on.
async function watchHints(page) {
  await page.evaluate(() => {
    window.__hints = [];
    const flash = window.__app.view.flashListHint.bind(window.__app.view);
    window.__app.view.flashListHint = (t, ...rest) => { window.__hints.push(t); return flash(t, ...rest); };
  });
}

// The board's article list as the reader sees it, PTT on it.
async function listShown(page, board) {
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('articleList');
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes(`${board} topic ${SIZE}`)), { timeout: 10000 }).toBe(true);
}

// The board's article list, PTT on it, with the hint that the board runs a
// poll; PTT took 晚點再說 (Ctrl-C) on the question `times` times and nothing
// else (the home batch's backtick, typed ahead into its field, aside), and
// easy reading never showed the question.
async function declinedToList(page, board, times = 1) {
  await listShown(page, board);
  expect((await appBar(page)).title, 'the App Bar names the board').toBe(board);
  const running = await page.evaluate(() => window.__i18n('boardPoll_running'));
  await expect.poll(() => page.evaluate(() => window.__hints), 'the hint says the board runs a poll').toEqual(Array(times).fill(running));
  const polls = await pttPolls(page);
  expect(polls.answers, 'PTT took 晚點再說').toEqual(Array(times).fill({ board, answer: '' }));
  expect(polls.keys.filter(k => k !== '`'), 'the key sent on the question is Ctrl-C').toEqual(Array(times).fill('\x03'));
  expect(polls.votes, 'nothing voted').toEqual([]);
  expect(await page.evaluate(() => window.__questionShown), 'the question never showed').toBe(false);
  await quiet(page);
}

// From now on, whether any painted frame showed PTT's question (its heading
// visible anywhere on the page).
async function watchQuestion(page) {
  await page.evaluate(() => {
    window.__questionShown = false;
    const look = () => {
      if (document.body.innerText.includes('本看板正在進行以下投票')) window.__questionShown = true;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

// Back from the article list reveals `shown` at once, PTT not answering, then
// PTT goes back to `surface`.
async function backReveals(page, shown, surface) {
  await holdPtt(page);
  await androidBack(page);
  await shown();
  await releasePtt(page);
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe(surface);
  await quiet(page);
}

const boardListShown = page => () => expect.poll(async () => {
  const sees = await readerSees(page);
  return !sees.blank && sees.rows.some(r => r.includes('Other'));
}, { timeout: 1500 }).toBe(true);
// The dashboard as the reader left it, its 好讀我的最愛 buttons showing.
const dashboardShown = page => () => expect.poll(async () => (await homeSees(page))?.boards, { timeout: 1500 }).toEqual(['Polled', 'Other']);

async function boot(page, world) {
  await bootPhonePtt(page, world);
  await watchHints(page);
  await watchQuestion(page);
}

test('a board list tap: the article list opens with the hint, and Back reveals the board list at once', async ({ page }) => {
  await boot(page, WORLD);
  await tapCard(page, boardCard(page, 'Polled'));
  await declinedToList(page, 'Polled');
  await backReveals(page, boardListShown(page), 'boardList');
});

test('several polls, one voted in: Ctrl-C declines them all', async ({ page }) => {
  await boot(page, WORLD);
  await tapCard(page, boardCard(page, 'Polls'));
  await declinedToList(page, 'Polls');
});

test('a long note before the question: the note skipped, then the question declined', async ({ page }) => {
  await boot(page, WORLD);
  await tapCard(page, boardCard(page, 'Noted'));
  await declinedToList(page, 'Noted');
});

test('entering again: PTT asks again, and it is declined again', async ({ page }) => {
  await boot(page, WORLD);
  await tapCard(page, boardCard(page, 'Polled'));
  await declinedToList(page, 'Polled');
  await backReveals(page, boardListShown(page), 'boardList');
  // PTT asks once per board entered in a row: another board between.
  // Back from its article list once the reader sees it, as from Polled's.
  await tapCard(page, boardCard(page, 'Other'));
  await listShown(page, 'Other');
  await quiet(page);
  await backReveals(page, boardListShown(page), 'boardList');
  await tapCard(page, boardCard(page, 'Polled'));
  await declinedToList(page, 'Polled', 2);
});

// 進板畫面 from the More sheet (PTT's `b`): PTT draws the board's notes and
// asks the question again at once; it is declined, and the list comes back.
test('進板畫面: the question is declined, and the article list comes back with the hint', async ({ page }) => {
  await boot(page, WORLD);
  await tapCard(page, boardCard(page, 'Polled'));
  await declinedToList(page, 'Polled');
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__boardNotes"]').tap();
  await declinedToList(page, 'Polled', 2);
  await backReveals(page, boardListShown(page), 'boardList');
});

test.describe('from the home dashboard', () => {
  test.use({ viewport: { width: 411, height: 840 } });

  test('a 好讀我的最愛 button: the article list opens with the hint, and Back reveals the dashboard at once', async ({ page }) => {
    await boot(page, HOME_WORLD);
    await tapAt(page, page.locator(HOME_BUTTON));
    await declinedToList(page, 'Polled');
    await backReveals(page, dashboardShown(page), 'menu');
  });

  test('a 最近看板 button: the article list opens with the hint, and Back reveals the dashboard at once', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('pttchrome.homeRecentBoards.v2', JSON.stringify({ pinned: [], recent: [{ text: 'Polled', uses: 1 }] })));
    await boot(page, HOME_WORLD);
    const recent = page.locator('#homeDashboard [data-home-recent="Polled"]');
    await expect(recent).toBeVisible();
    await tapAt(page, recent);
    await declinedToList(page, 'Polled');
    await backReveals(page, dashboardShown(page), 'menu');
  });

  test('the dashboard\'s search: the article list opens with the hint, and Back reveals the dashboard at once', async ({ page }) => {
    await boot(page, HOME_WORLD);
    await tapAt(page, page.locator('[data-key="__search"]'));
    const input = page.locator('input[name="searchKeyword"]');
    await input.waitFor();
    await expect.poll(() => input.evaluate(el => el.getAnimations({ subtree: false }).length + (el.closest('[class]')?.getAnimations?.().length || 0))).toBe(0);
    await tapAt(page, input);
    await page.keyboard.type('Polled');
    await page.keyboard.press('Enter');
    await declinedToList(page, 'Polled');
    await backReveals(page, dashboardShown(page), 'menu');
  });
});
