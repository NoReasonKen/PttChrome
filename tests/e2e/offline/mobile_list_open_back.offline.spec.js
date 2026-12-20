// Back while an article opens from an article list (#453): a tap on an
// article card (the full list, title search results, or a pinned ★ row)
// slides the article's page in, blank until PTT answers. A Back made then,
// while PTT has not answered the jump that finds the row or the Enter that
// opens it, shows the article list again at once, as a live page: its rows
// and top row as the reader left them, no busy hint over it. PTT follows
// once the open settles, with keys checked against its screen only: no
// Enter after the Back (PTT's cursor may rest on the row, which the list
// does not show), or PTT's own Back from the article once it is shown.
//
// The controlled PTT of helpers/phone_ptt.js; its answers are held from a
// chosen key on (holdFrom), so that the Back lands at that moment.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootPhonePtt, boardCard, cardWith, tapCard, pttWhere, holdFrom, releasePtt, heldAnswers, sentCount, sentSince,
  quiet, readerSees, topRow, shownRows, watchFor, watched, androidBack, MAIN, ANY_LAYER
} = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const BOARD = 'Topics';
const PINNED = ['[公告] Topics 板規', '[公告] 置底活動'];
// "topic 2" matches articles 2 and 20 to 29: eleven results.
const WORDS = 'topic 2';
const WORLD = {
  kind: 'class', rows: [BOARD, 'Other'],
  boards: { [BOARD]: { size: 30, pinned: PINNED } }, latency: 30
};
// Hints that must never show over the list a Back revealed: the list's busy
// and failure messages, the leave-site hint and the stack's not-followed
// message.
const FORBIDDEN = /開啟文章中|指令處理中|指令逾時|開啟文章失敗|離開本站|PTT 沒有跟著|PTT did not follow/;
const NOT_FOLLOWED = /PTT 沒有跟著|PTT did not follow/;
const LEFT = '\x1b[D';
const ENTER = '\r';

const BACKS = {
  'Android Back': page => androidBack(page),
  'the Android host Back': page => page.evaluate(() => window.pttHostBack()),
  'a Back key': page => ptt.sendKey(page, 'ArrowLeft')
};
const ANDROID_HOST = page => page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });

// In the page: the reader sees the list rows `rows` (readerSees), as a page
// and not the blank page sliding in.
function seesRows(rows) {
  const s = window.__readerSees();
  return !s.blank && JSON.stringify(s.rows) === JSON.stringify(rows);
}
// In the page: the reader sees the class's board list.
function seesBoards(names) {
  const s = window.__readerSees();
  return !s.blank && names.every(name => s.rows.some(r => r.includes(name)));
}

// The card of article `title` on the list on top: the real list, or the
// list a Back revealed while PTT has not answered yet.
const articleCard = (page, title) => page.locator(`${MAIN} .listCard, ${ANY_LAYER} .listCard`).filter({ hasText: title }).first();
const topic = id => `${BOARD} topic ${id}`;

// The board's article list, opened from the class's board list, which stays
// below it as a live layer.
async function bootOnList(page) {
  await bootPhonePtt(page, WORLD);
  await tapCard(page, boardCard(page, BOARD));
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes(topic(30)))).toBe(true);
  await settledOnList(page);
}

// The title search's results, from the toolbar's search sheet.
async function search(page) {
  await page.locator('#mobileToolbar [data-key="__search"]').tap();
  const sheet = page.locator('[data-sheet="search"]');
  await expect(sheet).toBeVisible();
  await sheet.locator('.searchKindItem:has(input[value="title"]) label').tap();
  await sheet.locator('input[name="searchKeyword"]').fill(WORDS);
  await sheet.getByRole('button', { name: await page.evaluate(() => window.__i18n('searchModal_confirm')), exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(async () => {
    const rows = (await readerSees(page)).rows;
    return rows.length > 3 && rows.every(r => /topic 2/.test(r));
  }).toBe(true);
  await settledOnList(page);
}

// The app and PTT are back on the article list: no Back is still under way.
async function settledOnList(page) {
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: BOARD }));
  await quiet(page);
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    return !app.navigationStack.handoff && !document.querySelector('[data-article-exit-underlay]') &&
      app.listSession.state === 'active' && app.buf.pageState === 2;
  })).toBe(true);
}

// What the reader left on the list: the rows they see, the rows loaded and
// the top row's place.
const leaving = async page => ({ sees: (await readerSees(page)).rows, rows: await shownRows(page), top: await topRow(page) });

// The list a Back revealed stays as the reader left it, even when PTT
// opened the article all the same (the Enter already sent): its row keeps
// its unread mark until the reader refreshes (CONCEPTS.md, "A page changes
// only when the reader refreshes").
async function expectListAsLeft(page, left) {
  await expect.poll(() => page.evaluate(seesRows, left.sees), 'the rows the reader left').toBe(true);
  expect(await shownRows(page), 'the rows loaded').toEqual(left.rows);
  expect(await topRow(page), 'at the same place').toEqual(left.top);
}

// The reader's pull to refresh (its entry point).
const pull = page => page.evaluate(() => window.__app.screenRefresh.refresh('pull'));

// Each open: how the list is reached, the card tapped, and the moments of
// the open: the send from which PTT's answers are held, and whether the
// Enter went out before the Back.
const OPENS = {
  'the full list': { card: topic(25), id: 25 },
  'search results': { setup: search, card: topic(24), id: 24 },
  'a pinned row': { card: PINNED[0], id: 31 }
};
const MOMENTS = {
  'before PTT answered the jump to the row': { hold: { sent: '^\\d+\\r' }, entered: false },
  'before PTT answered the Enter': { hold: { surface: 'article' }, entered: true }
};

for (const [openName, o] of Object.entries(OPENS)) {
  for (const [moment, m] of Object.entries(MOMENTS)) {
    // Every form of Back on the full list; Android's Back elsewhere.
    const backs = openName === 'the full list' ? Object.entries(BACKS) : [['Android Back', BACKS['Android Back']]];
    for (const [backName, back] of backs) {
      test(`${backName} on ${openName} ${moment} shows the list at once, and PTT follows`, async ({ page }) => {
        if (backName === 'the Android host Back') await ANDROID_HOST(page);
        await bootOnList(page);
        if (o.setup) await o.setup(page);
        await recordHints(page);
        const left = await leaving(page);
        const pttRowsBefore = await page.evaluate(() => window.__phonePtt.rows());
        await holdFrom(page, m.hold);
        await tapCard(page, cardWith(page, o.card));
        await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
        // The article's page covers the list, blank.
        await expect.poll(async () => (await readerSees(page)).blank).toBe(true);
        const before = await sentCount(page);
        // Timed from just before the Back, as the reader would.
        await watchFor(page, 'revealed', seesRows, { arg: left.sees, max: 5000 });
        await back(page);
        expect(await watched(page, 'revealed'), 'the list shows within a second').toBeLessThan(1000);
        // PTT is still held: nothing more went out, the Enter least of all.
        expect(await sentSince(page, before)).toEqual([]);
        await releasePtt(page);
        await settledOnList(page);
        const sent = await sentSince(page, before);
        if (m.entered) {
          expect(sent.filter(k => k === LEFT).length, 'PTT\'s one Back from the article it opened').toBe(1);
          expect(await page.evaluate(() => window.__phonePtt.state.open?.id), 'PTT opened the article tapped').toBe(o.id);
        } else {
          expect(sent.filter(k => k === ENTER || k === LEFT), 'no Enter, no Back').toEqual([]);
        }
        expect(await page.evaluate(() => window.__phonePtt.rows()), 'PTT is on the same list').toEqual(pttRowsBefore);
        await expectListAsLeft(page, left);
        expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
      });
    }
  }
}

test('a Back as the article arrives shows the list at once, and PTT follows', async ({ page }) => {
  await bootOnList(page);
  await recordHints(page);
  const left = await leaving(page);
  await holdFrom(page, { surface: 'article' });
  await tapCard(page, cardWith(page, topic(25)));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  // Whether the Back left the article's page while it loaded, or came once
  // the article showed (then an ordinary Back from an article read).
  await page.evaluate(() => {
    const stack = window.__app.navigationStack;
    const enter = stack.enterAbandoned.bind(stack);
    stack.enterAbandoned = kind => (window.__leftLoading = true, enter(kind));
  });
  await releasePtt(page);
  await androidBack(page);
  await settledOnList(page);
  if (await page.evaluate(() => !!window.__leftLoading)) await expectListAsLeft(page, left);
  else await expectListAsLeft(page, { ...left, sees: left.sees.map(r => (r.includes(topic(25) + ' ') ? r.replace(/ \+(\d+\/\d+)$/, ' $1') : r)) });
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
});

test('after a Back from an article PTT opened all the same, a refresh shows the article read, as PTT lists it', async ({ page }) => {
  await bootOnList(page);
  const unread = row => / \+\d+\/\d+$/.test(row);
  const row25 = async () => (await readerSees(page)).rows.find(r => r.includes(topic(25) + ' '));
  expect(unread(await row25()), 'unread before').toBe(true);
  await holdFrom(page, { surface: 'article' });
  await tapCard(page, cardWith(page, topic(25)));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await expect.poll(async () => (await readerSees(page)).blank).toBe(true);
  await androidBack(page);
  await releasePtt(page);
  await settledOnList(page);
  expect(unread(await row25()), 'unread until the reader refreshes').toBe(true);
  await pull(page);
  await expect.poll(async () => unread(await row25()), 'read, as PTT lists it').toBe(false);
});

// Held after the Enter, the open cannot settle before the tap: the tap is
// made on the revealed list while PTT still has to answer, and waits for it.
test('a tap on the list a Back showed before PTT answered the Enter opens the article tapped once PTT is back', async ({ page }) => {
  await bootOnList(page);
  await recordHints(page);
  await holdFrom(page, { surface: 'article' });
  await tapCard(page, cardWith(page, topic(25)));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await androidBack(page);
  const layerCard = page.locator(`${ANY_LAYER} .listCard`).filter({ hasText: topic(22) }).first();
  await expect(layerCard).toBeVisible();
  // Once the slide has ended, as for any Back: the stack takes the revealed
  // list's taps from then on.
  await expect.poll(() => page.evaluate(() => !!window.__app.navigationStack.handoff)).toBe(true);
  await layerCard.locator('.listCardBody').tap();
  await releasePtt(page);
  // PTT opened article 25 meanwhile and is brought back; the tap opens 22.
  await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id), { timeout: 15000 }).toBe(22);
  await expect.poll(() => pttWhere(page)).toEqual(expect.objectContaining({ surface: 'article' }));
  await expect.poll(async () => (await page.locator(MAIN).innerText()).includes('Body of article 22 by')).toBe(true);
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
});

test('two Backs while an article opens show the board list below, and PTT follows to it', async ({ page }) => {
  await bootOnList(page);
  await recordHints(page);
  await holdFrom(page, { surface: 'article' });
  await tapCard(page, cardWith(page, topic(25)));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await watchFor(page, 'deeper', seesBoards, { arg: [BOARD, 'Other'], max: 5000 });
  await androidBack(page);
  await androidBack(page);
  expect(await watched(page, 'deeper'), 'the board list shows within a second').toBeLessThan(1000);
  await releasePtt(page);
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'boardList' }));
  await quiet(page);
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    return !app.navigationStack.handoff && app.boardListSession.state === 'active';
  })).toBe(true);
  await expect.poll(() => page.evaluate(seesBoards, [BOARD, 'Other'])).toBe(true);
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
});

// After the Enter PTT may be on the article or still on the list: nothing is
// guessed. (Silent before the Enter, PTT is still on the list, its cursor
// maybe on the row: the open is left, as the tests above show.)
test('PTT silent after the Enter: the list stays, says PTT did not follow, sends nothing, and a further Back still goes deeper', async ({ page }) => {
  await bootOnList(page);
  await recordHints(page);
  const left = await leaving(page);
  await holdFrom(page, { surface: 'article' });
  await tapCard(page, cardWith(page, topic(25)));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  const before = await sentCount(page);
  await androidBack(page);
  await expect.poll(() => page.evaluate(seesRows, left.sees)).toBe(true);
  await expect.poll(async () => (await recordedHints(page)).some(h => NOT_FOLLOWED.test(h)), { timeout: 15000 }).toBe(true);
  expect(await sentSince(page, before), 'nothing guessed is sent').toEqual([]);
  expect(await page.evaluate(seesRows, left.sees), 'the list stays as the reader left it').toBe(true);
  await watchFor(page, 'deeper', seesBoards, { arg: [BOARD, 'Other'], max: 5000 });
  await androidBack(page);
  expect(await watched(page, 'deeper'), 'the board list shows within a second').toBeLessThan(1000);
});
