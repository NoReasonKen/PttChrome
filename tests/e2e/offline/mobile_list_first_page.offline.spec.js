// The first page of an article list is short (#569). PTT opens a board at the
// place it kept there, near the board's end often a page of only a few
// articles: 5 cards on a phone that shows 16. The page
// before it is asked for once, before the list shows, so that the reader sees:
//   - the list once, over the whole height of the screen, from the first frame it
//     shows in, and no card moves after that;
//   - PTT's cursor row selected (first_page.js; docs/easy-reading-list.md, 17).
// A full first page, and a list that has no more articles, show at once and ask
// for nothing first.
//
// PTT is the controlled PTT of helpers/phone_ptt.js: 41 rows a page on this phone,
// its last page starting at a multiple of 41, so 2957 articles leave 5 on it and
// 2993 fill it. No live PTT. The native grid guard is on (offline-mobile).
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, readerSees, homeSees, pageSees, boardCard, cardWith, tapCard, tapAt, shownRows, topRow, pttWhere, quiet, listRests, scrollTop,
  pullToRefresh, reconnectPhonePtt, androidBack, setLatency, holdFrom, heldAnswers, releasePtt, stopLimits, expectContiguous
} = require('../helpers/phone_ptt');
const { applyPrefs } = require('../helpers/ptt');
const { openSearchField } = require('../helpers/search_sheet');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { PAGE_UP, watchLists, watch, listsSeen, pageUps, moved, STILL, printTime } = require('../helpers/list_frames');

const STARS = ['[公告] rules', '[公告] index'];
const BOARDS = {
  Short: { size: 2957 },
  ShortStars: { size: 2957, pinned: STARS },
  Full: { size: 2993 },
  Whole: { size: 5 },
  // Its search for "topic 1" finds 1111 articles: 4 on PTT's last page.
  Plain: { size: 2993 }
};
const NAMES = Object.keys(BOARDS);
const HOME = { home: { favorites: NAMES }, boards: BOARDS };
const CLASS = { kind: 'class', rows: NAMES, boards: BOARDS };
const TIMEOUT_TEXT = /前面的文章還沒讀到|articles before these/;

test.describe.configure({ timeout: 90000 });

const firstHeld = async page => Number((await shownRows(page)).find(r => r.num).num);
const openFrom = {
  home: (page, board) => tapAt(page, page.locator(`#homeDashboard [data-home-board="${board}"]`)),
  class: (page, board) => tapCard(page, boardCard(page, board))
};

// The toolbar's refresh. A pull reaches it only at the list's very top.
const refresh = page => tapAt(page, page.locator('[data-key="__refresh"]'));
const systemBack = page => page.evaluate(() => window.pttHostBack());

// The list of `title` shows, and everything the reader saw of it from the first
// frame on was one full screen whose cards stood still.
async function showsFullOnce(page, title, { newest = '2957', from = null } = {}) {
  await expect.poll(async () => (await listsSeen(page)).some(l => l.title === title), { message: `the list of ${title} shows`, timeout: 45000 }).toBe(true);
  await listRests(page);
  const seen = (await listsSeen(page)).filter(l => l.title === title);
  if (from) printTime(seen[0].at - from.at);
  expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space above or below the cards').toEqual([]);
  expect([...new Set(seen.map(l => l.newest))], 'the newest article').toEqual([newest]);
  expect(moved(seen), 'px the cards moved after the list showed').toBeLessThanOrEqual(STILL);
  expect([...new Set(seen.map(l => l.selected))], "PTT's cursor row, selected").toEqual([newest]);
  expectContiguous(await shownRows(page));
  return seen;
}

for (const [entry, world] of Object.entries({ home: HOME, class: CLASS })) {
  const place = entry === 'home' ? 'the home dashboard' : 'a board list';
  for (const latency of [60, 300, 1000, 2000, 3000]) for (const notes of [false, true])
    test(`from ${place}, PTT ${latency} ms away${notes ? ', board notes first' : ''}: a short last page shows as a full screen, once`, async ({ page }) => {
      await bootPhonePtt(page, { ...world, notes: notes ? ['Short'] : [] });
      await setLatency(page, latency);
      const from = await watch(page);
      await openFrom[entry](page, 'Short');
      await showsFullOnce(page, 'Short', { from });
    });

  test(`from ${place}, ★ rows after the newest article: a full screen, once`, async ({ page }) => {
    await bootPhonePtt(page, world);
    await watch(page);
    await openFrom[entry](page, 'ShortStars');
    await showsFullOnce(page, 'ShortStars');
    expect((await shownRows(page)).slice(-2).map(r => r.title)).toEqual(STARS.map(t => expect.stringContaining(t.slice(5))));
  });

  // What the reader does not scroll for: PTT is asked for older articles while
  // the list stands still.
  for (const board of ['Short', 'Full'])
    test(`from ${place}, older articles of ${board} load without a scroll`, async ({ page }) => {
      await bootPhonePtt(page, world);
      await openFrom[entry](page, board);
      await expect(cardWith(page, `${board} topic ${BOARDS[board].size}`)).toBeVisible();
      await quiet(page);
      expect(await firstHeld(page), 'two pages before the first one').toBeLessThanOrEqual(2912 - 41);
    });

  for (const board of ['Full', 'Whole'])
    test(`from ${place}, ${board === 'Full' ? 'a full last page' : 'a board of 5 articles'} shows at once, nothing asked for first`, async ({ page }) => {
      await bootPhonePtt(page, world);
      const from = await watch(page);
      await stopLimits(page);
      // PTT's answers to anything sent once it is on the board's list are held.
      await page.evaluate(() => {
        const send = window.__stubWSSent;
        window.__stubWSSent = bytes => {
          if (window.__phonePtt.state.surface === 'articleList') window.__phonePtt.state.hold = true;
          send(bytes);
        };
      });
      await openFrom[entry](page, board);
      await expect.poll(async () => (await listsSeen(page)).some(l => l.title === board), { timeout: 15000 }).toBe(true);
      if (board === 'Whole') expect(await pageUps(page, from), 'the whole list is on its first page').toBe(0);
      expect((await shownRows(page)).at(-1).num).toBe(String(BOARDS[board].size));
      await releasePtt(page);
      await quiet(page);
    });
}

test('the app starts with PTT on the list: a full screen, once', async ({ page }) => {
  await page.addInitScript(watchLists);
  await bootPhonePtt(page, { board: 'Short', boards: BOARDS });
  await showsFullOnce(page, 'Short');
});

test("the dashboard's search for a board by name: a full screen, once", async ({ page }) => {
  await bootPhonePtt(page, HOME);
  await openSearchField(page);
  await watch(page);
  await page.keyboard.type('Short');
  await page.keyboard.press('Enter');
  await showsFullOnce(page, 'Short');
});

test('a title search whose last page is short: a full screen, once', async ({ page }) => {
  await bootPhonePtt(page, { board: 'Plain', boards: BOARDS });
  await quiet(page);
  const input = await openSearchField(page);
  await input.fill('topic 1');
  await watch(page);
  await input.press('Enter');
  await expect.poll(async () => (await listsSeen(page)).some(l => l.newest === '1111'), { timeout: 15000 }).toBe(true);
  await listRests(page);
  const seen = (await listsSeen(page)).filter(l => l.newest === '1111');
  expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
  expect(moved(seen), 'the newest result stands still').toBeLessThanOrEqual(STILL);
});

for (const latency of [60, 1000])
  test(`refresh, PTT ${latency} ms away: the list stays full until the new one, full too`, async ({ page }) => {
    await bootPhonePtt(page, { board: 'Short', boards: BOARDS });
    await applyPrefs(page, { refreshMinIntervalSec: 0 });
    await listRests(page);
    // Three new articles: PTT's last page holds 8.
    await page.evaluate(() => {
      const b = window.__phonePtt.boardOf('Short');
      for (let i = 0; i < 3; i++) b.articles.push(b.make());
      b.cursor = b.articles.length;
    });
    await setLatency(page, latency);
    await watch(page);
    await refresh(page);
    await expect.poll(async () => (await listsSeen(page)).at(-1)?.newest, { timeout: 30000 }).toBe('2960');
    await listRests(page);
    const seen = await listsSeen(page);
    expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
    const fresh = seen.filter(l => l.newest === '2960');
    expect(moved(fresh), 'the new list stands still').toBeLessThanOrEqual(STILL);
    expectContiguous(await shownRows(page));
  });

test('a jump by number into the short last page: the list stays full until the page jumped to, full too', async ({ page }) => {
  await bootPhonePtt(page, { board: 'Short', boards: BOARDS });
  await listRests(page);
  // Far from the end, so that the rows of the last page are not held.
  await page.keyboard.type('200');
  await page.keyboard.press('Enter');
  await expect(cardWith(page, 'Short topic 200')).toBeVisible({ timeout: 15000 });
  await listRests(page);
  await watch(page);
  await page.keyboard.type('2955');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await listsSeen(page)).at(-1)?.selected, { timeout: 15000 }).toBe('2955');
  await listRests(page);
  const seen = await listsSeen(page);
  expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
  const landed = seen.filter(l => l.selected === '2955');
  expect(moved(landed), 'the cards stand still').toBeLessThanOrEqual(STILL);
});

test('a board opened after a reconnect: a full screen, once', async ({ page }) => {
  await bootPhonePtt(page, HOME);
  await reconnectPhonePtt(page);
  await expect.poll(async () => (await homeSees(page))?.boards?.length ?? 0, { timeout: 30000 }).toBeGreaterThan(0);
  await quiet(page);
  await watch(page);
  await openFrom.home(page, 'Short');
  await showsFullOnce(page, 'Short');
});

test('the connection drops on the list and comes back: its list is full again', async ({ page }) => {
  await bootPhonePtt(page, HOME);
  await openFrom.home(page, 'Short');
  await expect(cardWith(page, 'Short topic 2957')).toBeVisible({ timeout: 15000 });
  await listRests(page);
  await watch(page);
  await reconnectPhonePtt(page);
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 30000 }).toBe('articleList');
  await listRests(page);
  const seen = (await listsSeen(page)).filter(l => l.title === 'Short');
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
});

test('a link to an article of the last page, then Back: its list is a full screen, once', async ({ page }) => {
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await bootPhonePtt(page, HOME);
  const aid = await page.evaluate(() => {
    const b = window.__phonePtt.boardOf('Short');
    return window.__phonePtt.aidOf(b, b.articles[2956]);
  });
  await page.evaluate(aid => { window.location.replace('#Short/' + aid); }, aid);
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 2957 by');
  await quiet(page);
  await watch(page);
  await systemBack(page);
  await expect.poll(async () => (await listsSeen(page)).length, { timeout: 15000 }).toBeGreaterThan(0);
  await listRests(page);
  const seen = await listsSeen(page);
  expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
  expect(moved(seen), 'the cards stand still').toBeLessThanOrEqual(STILL);
});

test('a link to a missing article of such a board: its list, full, and Back reveals the dashboard', async ({ page }) => {
  await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });
  await bootPhonePtt(page, HOME);
  const aid = await page.evaluate(() => {
    const b = window.__phonePtt.boardOf('Short');
    const gone = window.__phonePtt.aidOf(b, b.articles[2956]);
    b.articles.pop();
    return gone;
  });
  await watch(page);
  await page.evaluate(aid => { window.location.replace('#Short/' + aid); }, aid);
  await expect.poll(async () => (await listsSeen(page)).at(-1)?.newest, { timeout: 15000 }).toBe('2956');
  await quiet(page);
  await listRests(page);
  const seen = await listsSeen(page);
  expect(seen.at(-1).above + seen.at(-1).below, 'the list is full').toBeLessThanOrEqual(1);
  expectContiguous(await shownRows(page));
  await systemBack(page);
  await expect.poll(async () => (await homeSees(page))?.boards, { timeout: 5000 }).toEqual(NAMES);
});

test('an article tapped at once, then Back: the list is as it was, full, and no card is added in sight', async ({ page }) => {
  await bootPhonePtt(page, CLASS);
  await setLatency(page, 300);
  await watch(page);
  await openFrom.class(page, 'Short');
  await expect.poll(async () => (await listsSeen(page)).some(l => l.title === 'Short'), { timeout: 15000 }).toBe(true);
  const rows = (await readerSees(page)).rows;
  const top = await topRow(page);
  await tapCard(page, cardWith(page, 'Short topic 2955'));
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 2955 by');
  await watch(page);
  await androidBack(page);
  await expect.poll(async () => (await listsSeen(page)).length, { timeout: 15000 }).toBeGreaterThan(0);
  await listRests(page);
  const seen = await listsSeen(page);
  expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
  expect(moved(seen), 'the cards stand still').toBeLessThanOrEqual(STILL);
  expect((await topRow(page)).num).toBe(top.num);
  expect((await readerSees(page)).rows.map(r => /topic \d+/.exec(r)[0])).toEqual(rows.map(r => /topic \d+/.exec(r)[0]));
});

test('an article deleted between the two pages: no article twice and none missing', async ({ page }) => {
  await bootPhonePtt(page, CLASS);
  await page.evaluate(up => {
    const send = window.__stubWSSent;
    window.__stubWSSent = bytes => {
      if (bytes.includes(up)) {
        window.__stubWSSent = send;
        window.__phonePtt.boardOf('Short').articles.splice(1999, 1);
      }
      send(bytes);
    };
  }, PAGE_UP);
  await watch(page);
  await openFrom.class(page, 'Short');
  await expect.poll(async () => (await listsSeen(page)).some(l => l.title === 'Short'), { timeout: 15000 }).toBe(true);
  await listRests(page);
  const seen = (await listsSeen(page)).filter(l => l.title === 'Short');
  expect(seen.filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
  const ids = (await shownRows(page)).map(r => Number(/topic (\d+)/.exec(r.title)[1]));
  expect(ids.at(-1)).toBe(2957);
  expect(ids).toEqual(ids.map((id, i) => ids[0] + i));
});

test.describe('PTT silent at the page before', () => {
  for (const [entry, world] of Object.entries({ home: HOME, class: CLASS }))
    test(`opened from ${entry === 'home' ? 'the home dashboard' : 'a board list'}: the articles read show with a message, and pull to refresh fills the list`, async ({ page }) => {
      await bootPhonePtt(page, world);
      await recordHints(page);
      await holdFrom(page, { sent: '\\x1b\\[5~' });
      const from = await watch(page);
      await openFrom[entry](page, 'Short');
      await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
      expect((await listsSeen(page)).filter(l => l.title === 'Short'), 'no list while PTT may still answer').toEqual([]);
      await expect.poll(async () => (await recordedHints(page)).some(h => TIMEOUT_TEXT.test(h.text ?? h)), { timeout: 15000 }).toBe(true);
      expect((await readerSees(page)).rows.map(r => /topic \d+/.exec(r)[0]), 'the articles read')
        .toEqual([2953, 2954, 2955, 2956, 2957].map(n => `topic ${n}`));
      await page.waitForTimeout(1500); // sleep-ok: proves nothing more is asked for
      expect(await pageUps(page, from), 'asked for once').toBe(1);
      // PTT answers again: what comes late is no answer to anything.
      await releasePtt(page);
      await quiet(page);
      await pullToRefresh(page);
      await expect.poll(async () => (await listsSeen(page)).at(-1).above + (await listsSeen(page)).at(-1).below, { timeout: 15000 }).toBeLessThanOrEqual(1);
      await listRests(page);
      expectContiguous(await shownRows(page));
    });
});

test.describe('the reader does something else while the page before is on its way', () => {
  test('Back on the loading page: the board list at once, and PTT follows', async ({ page }) => {
    await bootPhonePtt(page, CLASS);
    const left = (await readerSees(page)).rows;
    await stopLimits(page);
    await holdFrom(page, { sent: '\\x1b\\[5~' });
    await openFrom.class(page, 'Short');
    await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    const at = Date.now();
    await androidBack(page);
    await expect.poll(async () => (await readerSees(page)).rows, { timeout: 5000 }).toEqual(left);
    expect(Date.now() - at, 'ms to the page left').toBeLessThan(2000);
    await releasePtt(page);
    await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 15000 }).toBe('boardList');
    await quiet(page);
    await openFrom.class(page, 'Full');
    await expect(cardWith(page, 'Full topic 2993')).toBeVisible({ timeout: 15000 });
  });

  test('Back twice in a row on the loading page: the page under the board list, at once', async ({ page }) => {
    await bootPhonePtt(page, { kind: 'class', rows: ['Σ:Sub', 'Other'], lists: { Sub: NAMES }, boards: BOARDS });
    const left = (await readerSees(page)).rows;
    await openFrom.class(page, 'Sub');
    await expect(boardCard(page, 'Short')).toBeVisible({ timeout: 15000 });
    await quiet(page);
    await stopLimits(page);
    await holdFrom(page, { sent: '\\x1b\\[5~' });
    await openFrom.class(page, 'Short');
    await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    await androidBack(page);
    await androidBack(page);
    await expect.poll(async () => (await readerSees(page)).rows, { timeout: 5000 }).toEqual(left);
    await releasePtt(page);
    await expect.poll(async () => (await pttWhere(page)).depth, { timeout: 15000 }).toBe(1);
    await quiet(page);
    expect((await readerSees(page)).rows, 'late answers change nothing').toEqual(left);
  });

  test('Back on a title search, no loading page: the list searched, at once', async ({ page }) => {
    await bootPhonePtt(page, { board: 'Plain', boards: BOARDS });
    await quiet(page);
    // The unread mark of the row PTT's cursor returns to is not looked at.
    const titles = async () => (await readerSees(page)).rows.map(r => /topic \d+/.exec(r)?.[0]);
    const left = await titles();
    const input = await openSearchField(page);
    await input.fill('topic 1');
    await stopLimits(page);
    await holdFrom(page, { sent: '\\x1b\\[5~' });
    await input.press('Enter');
    await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    await androidBack(page);
    await expect.poll(titles, { timeout: 5000 }).toEqual(left);
    await releasePtt(page);
    await quiet(page);
    await listRests(page);
    expect(await titles(), 'once PTT answers, the same rows').toEqual(left);
  });

  test('a card of the list searched, tapped while the results wait: they show at once, and the reader is told the tap did not run', async ({ page }) => {
    await bootPhonePtt(page, { board: 'Plain', boards: BOARDS });
    await quiet(page);
    await recordHints(page);
    const input = await openSearchField(page);
    await input.fill('topic 1');
    await stopLimits(page);
    await holdFrom(page, { sent: '\\x1b\\[5~' });
    await input.press('Enter');
    await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    await tapCard(page, cardWith(page, 'Plain topic 2990'));
    await expect.poll(async () => /topic \d+/.exec((await readerSees(page)).rows.at(-1))?.[0], { timeout: 5000 }).toBe('topic 1999');
    expect((await recordedHints(page)).some(h => /操作未執行|was not run/.test(h.text ?? h)), 'the hint').toBe(true);
    await releasePtt(page);
    await quiet(page);
    await listRests(page);
    expectContiguous(await shownRows(page));
    expect((await shownRows(page)).length, 'the results fill the screen').toBeGreaterThan(14);
  });

  test('a card tapped on the list a refresh is about to replace: its article opens', async ({ page }) => {
    await bootPhonePtt(page, { board: 'Short', boards: BOARDS });
    await applyPrefs(page, { refreshMinIntervalSec: 0 });
    await listRests(page);
    await stopLimits(page);
    await holdFrom(page, { sent: '\\x1b\\[5~' });
    await refresh(page);
    await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    await expect.poll(async () => (await readerSees(page)).rows.length, 'the list stays').toBeGreaterThan(10);
    await tapCard(page, cardWith(page, 'Short topic 2955'));
    await releasePtt(page);
    await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 2955 by');
  });

  test('the list scrolled while a refresh waits for the page before: the new list shows, full', async ({ page }) => {
    await bootPhonePtt(page, { board: 'Short', boards: BOARDS });
    await applyPrefs(page, { refreshMinIntervalSec: 0 });
    await listRests(page);
    await stopLimits(page);
    await holdFrom(page, { sent: '\\x1b\\[5~' });
    await refresh(page);
    await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    const before = await scrollTop(page);
    await require('../helpers/phone_ptt').swipeList(page, 200, { restMs: 100 });
    expect(await scrollTop(page), 'the list scrolls').toBeLessThan(before);
    await releasePtt(page);
    await listRests(page);
    expectContiguous(await shownRows(page));
  });
});
