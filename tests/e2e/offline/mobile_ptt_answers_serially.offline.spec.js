// A slow PTT is not a failure (#446). PTT here answers one send after the
// other, 1 s or 3 s each, or goes silent for a while; the app's own limits run
// as they are (no stopLimits). What the reader asked for arrives, however long
// it takes in all, and nothing says it failed. Only PTT's silence ends a wait
// (src/js/ptt_line.js). After 1.5 s of it a plain hint says that PTT is slow,
// once, until what the reader asked for is there (src/js/slow_hint.js).
const { test, expect } = require('@playwright/test');
const { waitRectStable } = require('../helpers/layout');
const { startTrace, attachTrace } = require('../helpers/debug_trace');
const {
  MAIN, bootPhonePtt, homeQuiet, cardWith, boardCard, tapCard, tapAt, swipeList, swipeUntil, scrollToEnd, topRow, shownRows,
  appBar, quiet, androidBack, stopHandoffLimit, setLatency, setSerial, setDelivery, visibleRows, holdPtt, releasePtt, sentCount, sentSince, pttWhere, readerSees, expectContiguous
} = require('../helpers/phone_ptt');
const { openSearchField } = require('../helpers/search_sheet');

const PINNED = ['[公告] pinned one', '[公告] pinned two'];
const LARGE = { board: 'Large', boards: { Large: { size: 3000, pinned: PINNED } } };
const LISTED = { rows: ['Large', 'Other'], boards: { Large: { size: 3000 }, Other: { size: 60 } } };
const CLASSES = {
  kind: 'classroot', rows: ['Group001 分類001'],
  lists: { 'Group001 分類001': Array.from({ length: 200 }, (_, i) => `Board${String(i + 1).padStart(3, '0')}`) }
};
const HOME = { home: { favorites: ['Plain', 'Other'] }, boardSize: 30 };

// Every message the app shows over a page from now on.
const noteHints = page => page.evaluate(() => {
  const hints = window.__hints = [];
  const view = window.__app.view;
  const flash = view.flashListHint;
  view.flashListHint = function(text, ...rest) {
    if (text) hints.push(text);
    return flash.call(this, text, ...rest);
  };
  // What the reader sees in the messages' place, each change of it: a text, or
  // null once it is gone.
  const seen = window.__seen = [];
  new MutationObserver(() => {
    const el = document.querySelector('.ListHint');
    const now = el?.style.opacity === '1' ? el.textContent : null;
    if (now !== (seen.at(-1) ?? null)) seen.push(now);
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
});
const hints = page => page.evaluate(() => window.__hints);
const seen = page => page.evaluate(() => window.__seen);
const slowHint = page => page.evaluate(() => window.__i18n('ptt_slow'));
// The hint of a slow PTT came once, stayed and went; nothing else was said.
async function toldOnceSlow(page) {
  const slow = await slowHint(page);
  await expect.poll(() => seen(page), { message: 'one hint, gone again' }).toEqual([slow, null]);
}
// PTT, silent from now on, answers again `ms` after the hint of a slow PTT
// shows. Timed in the page: on a loaded machine the test's own steps would
// outlast the 4.5 s after which the app gives up.
const silentUntilTold = (page, ms) => page.evaluate(ms => {
  const { state } = window.__phonePtt;
  state.hold = true;
  const slow = window.__i18n('ptt_slow');
  const watch = new MutationObserver(() => {
    const el = document.querySelector('.ListHint');
    if (el?.style.opacity !== '1' || el.textContent !== slow) return;
    watch.disconnect();
    const { left, top, right, bottom } = el.getBoundingClientRect();
    window.__toldOnScreen = right > left && left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
    setTimeout(() => {
      state.hold = false;
      for (const answer of state.held.splice(0)) window.__app.onData(answer);
    }, ms);
  });
  watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
}, ms);
const toldOnScreen = page => page.evaluate(() => window.__toldOnScreen);
// The list's top row where it was, but for the rounding of a part of a pixel.
function expectSameTop(now, left, why) {
  expect({ ...now, offset: 0 }, why).toEqual({ ...left, offset: 0 });
  expect(Math.abs(now.offset - left.offset), `${why}: ${now.offset} px, was ${left.offset} px`).toBeLessThanOrEqual(1);
}
const homeBoard = (page, name) => page.locator(`#homeDashboard [data-home-board="${name}"]`);
const articleShows = (page, id) =>
  expect(page.locator(MAIN).first()).toContainText(`Body of article ${id} by`, { timeout: 25000 });

test.beforeEach(({}, testInfo) => testInfo.setTimeout(120000));
test.afterEach(({ page }, testInfo) => attachTrace(page, testInfo));

async function boot(page, world, serial) {
  await bootPhonePtt(page, world);
  if (world.home) await homeQuiet(page, world.home.favorites.length);
  await quiet(page);
  await startTrace(page);
  await noteHints(page);
  if (serial) await setSerial(page, serial);
}

for (const serial of [1000, 3000]) {
  test.describe(`PTT takes ${serial / 1000} s for each answer`, () => {
    test('an article opens', async ({ page }) => {
      await boot(page, LARGE, serial);
      await tapCard(page, cardWith(page, 'Large topic 2998'));
      await articleShows(page, 2998);
      expect(await hints(page)).toEqual([]);
      if (serial > 1500) await toldOnceSlow(page);
      else expect(await seen(page)).toEqual([]);
    });

    test('a pinned article opens', async ({ page }) => {
      await boot(page, LARGE);
      await scrollToEnd(page);
      await setSerial(page, serial);
      await tapCard(page, cardWith(page, 'pinned one'));
      await articleShows(page, 3001);
      expect(await hints(page)).toEqual([]);
    });

    test('older articles load as the reader scrolls up', async ({ page }) => {
      await boot(page, LARGE, serial);
      const held = Number((await shownRows(page))[0].num);
      const before = await sentCount(page);
      await swipeUntil(page, 600, async () => (await sentCount(page)) > before, 'the list reads on');
      await expect.poll(async () => Number((await shownRows(page))[0].num), { message: 'older articles are in the list', timeout: 25000 })
        .toBeLessThan(held);
      expectContiguous(await shownRows(page));
      expect(await hints(page)).toEqual([]);
    });

    test('a board opens from the home dashboard', async ({ page }) => {
      await boot(page, HOME, serial);
      await tapAt(page, homeBoard(page, 'Plain'));
      await expect(cardWith(page, 'Plain topic 30')).toBeVisible({ timeout: 25000 });
      await quiet(page);
      expect(await hints(page)).toEqual([]);
      if (serial > 1500) await toldOnceSlow(page);
      else expect(await seen(page)).toEqual([]);
    });
  });
}

test('PTT takes 1 s for each answer: a board opens from a board list, and PTT follows the Back from it', async ({ page }) => {
  await boot(page, LISTED, 1000);
  await tapCard(page, boardCard(page, 'Large'));
  await expect(cardWith(page, 'Large topic 3000')).toBeVisible({ timeout: 25000 });
  await quiet(page);
  await androidBack(page);
  await expect(boardCard(page, 'Other')).toBeVisible();
  await quiet(page);
  expect((await pttWhere(page)).surface).toBe('boardList');
  expect((await appBar(page)).title).not.toBe('Large');
  expect(await hints(page)).toEqual([]);
});

// A phone's Wi-Fi asleep between beacons: PTT answers at once, but its data
// reaches the phone about once a second, all that came since together.
const BEACONS = [1024, 1024, 922];
const queueKind = page => page.evaluate(() => window.__app.commandQueue.inFlightKind);
const failedSteps = page => page.evaluate(() => window.__trace.filter(({ tag }) => tag === 'queue.fail' || tag === 'pttLine.gaveUp'));

test('data reaches the phone once a second: an article tapped while older ones load opens, and Back shows the list as left', async ({ page }) => {
  await boot(page, LARGE);
  await setDelivery(page, BEACONS);
  // A short swipe back stops the list moving, while the load goes on.
  await expect.poll(async () => {
    await swipeList(page, 600);
    if (!await queueKind(page)) return null;
    await swipeList(page, -40);
    await waitRectStable(page, `${MAIN} .listBodyView > .listCard`);
    return queueKind(page);
  }, { message: 'the list is still while older articles load', intervals: [0], timeout: 60000 }).toMatch(/^prefetch/);
  const rows = await visibleRows(page);
  const id = Number(/Large topic (\d+)/.exec(rows[Math.floor(rows.length / 2)])[1]);
  const left = await topRow(page);
  await tapCard(page, cardWith(page, `Large topic ${id}`));
  await articleShows(page, id);
  await quiet(page);
  // The Back takes several beacons; on a loaded machine they pass the 5 s in all
  // (page_stack.js#HANDOFF_TIMEOUT_MS), which is not what this case is about.
  await stopHandoffLimit(page);
  await androidBack(page);
  await expect(cardWith(page, `Large topic ${id}`)).toBeVisible();
  expectSameTop(await topRow(page), left, 'the list is where the reader left it');
  await quiet(page);
  expectSameTop(await topRow(page), left, 'it stays there once PTT has followed');
  expectContiguous(await shownRows(page));
  expect(await hints(page)).toEqual([]);
  expect(await seen(page)).toEqual([]);
  expect(await failedSteps(page)).toEqual([]);
});

test('data reaches the phone once a second: scrolling up and down keeps loading older articles', async ({ page }) => {
  await boot(page, LARGE);
  await setDelivery(page, BEACONS);
  // swipes-ok: three loads, each awaited; the swipes go on while one is on its way
  for (let load = 1; load <= 3; load++) {
    const oldest = Number((await shownRows(page))[0].num);
    await expect.poll(async () => {
      await swipeList(page, 600);
      await swipeList(page, -100);
      return Number((await shownRows(page))[0].num);
    }, { message: 'older articles are in the list', intervals: [0], timeout: 25000 }).toBeLessThan(oldest);
  }
  await quiet(page);
  expectContiguous(await shownRows(page));
  expect(await hints(page)).toEqual([]);
  expect(await seen(page)).toEqual([]);
  expect(await failedSteps(page)).toEqual([]);
});

// A far-away PTT: 3 s for each answer, however many are on the way. A Back from
// a scrolled list is two of them, PTT's cursor and then ←.
for (const [name, world, open, inside] of [
  ['an article list', LISTED, 'Large', page => cardWith(page, 'Large topic 3000')],
  ['a board list', CLASSES, 'Group001', page => boardCard(page, 'Board001')]
]) {
  test(`PTT 3 s for each answer: it follows the Back from ${name}`, async ({ page }) => {
    await boot(page, world);
    await tapCard(page, cardWith(page, open));
    await expect(inside(page)).toBeVisible();
    await quiet(page);
    await swipeList(page, name === 'a board list' ? -300 : 600);
    await quiet(page);
    await setLatency(page, 3000);
    await androidBack(page);
    expect((await readerSees(page)).rows.join(' '), 'the page below shows').toContain(open);
    await page.waitForFunction(() => !window.__app.navigationStack.handingOff, null, { timeout: 15000 });
    expect(await hints(page)).toEqual([]);
    expect(await seen(page), 'the page below is live: the reader waits for nothing').toEqual([]);
    await expect(cardWith(page, open)).toBeVisible();
  });
}

test('PTT takes more than 5 s for a board name searched at home, sending bells meanwhile: its own screen never shows', async ({ page }) => {
  await boot(page, { home: { favorites: ['Plain', 'Other'] }, boards: { Noted: { size: 60 } }, notes: ['Noted'] });
  const input = await openSearchField(page);
  await expect(page.locator('[data-sheet="search"] [data-board-suggest="ready"]')).toHaveCount(1);
  // PTT answers once the loading page has met its 5 s limit (stack_entry.js).
  await page.evaluate(() => {
    const { state } = window.__phonePtt;
    const main = window.__app.view.mainDisplay;
    state.hold = true;
    const bells = setInterval(() => window.__app.onData('\x07'), 1000);
    let loading = false;
    new MutationObserver((_, watch) => {
      const now = main.classList.contains('stackEntryLoading');
      if (loading && !now) {
        watch.disconnect();
        clearInterval(bells);
        window.__loadingEnded = !!state.held.length;
        setTimeout(() => {
          state.hold = false;
          for (const answer of state.held.splice(0)) window.__app.onData(answer);
        }, 500);
      }
      loading = now;
    }).observe(main, { attributes: true, attributeFilter: ['class'] });
  });
  await input.pressSequentially('Noted');
  await input.press('Enter');
  await expect(cardWith(page, 'Noted topic 60')).toBeVisible({ timeout: 30000 });
  expect(await page.evaluate(() => window.__loadingEnded), 'the page met its limit before PTT answered').toBe(true);
  expect(await page.evaluate(() => window.__nativeGridGuard.log.length), "PTT's own screen shown").toBe(0);
  expect(await hints(page)).toEqual([]);
  expect(await seen(page), 'never 1.5 s of silence').toEqual([]);
});

test('PTT says nothing for 3 s and then answers: the hint of a slow PTT, then the article opens', async ({ page }) => {
  await boot(page, LARGE);
  await silentUntilTold(page, 1500);
  await tapCard(page, cardWith(page, 'Large topic 2998'));
  await articleShows(page, 2998);
  expect(await hints(page)).toEqual([]);
  await toldOnceSlow(page);
});

test('PTT takes 2 s for each answer: one hint through the whole open, without blinking', async ({ page }) => {
  await boot(page, LARGE);
  await scrollToEnd(page);
  await quiet(page);
  await setSerial(page, 2000);
  await tapCard(page, cardWith(page, 'pinned one'));
  await articleShows(page, 3001);
  await toldOnceSlow(page);
  expect(await hints(page)).toEqual([]);
});

test('PTT says nothing while the list loads ahead: no hint', async ({ page }) => {
  await boot(page, LARGE);
  await holdPtt(page);
  const before = await sentCount(page);
  await swipeUntil(page, 300, async () => (await sentCount(page)) > before, 'the list reads on');
  // The swipe rests only once the app stops waiting: the whole silence passed.
  await expect.poll(() => page.evaluate(() => window.__trace
    .filter(({ tag }) => tag === 'pttLine.gaveUp').map(({ step }) => step)))
    .toEqual([expect.stringMatching(/^prefetch/)]);
  expect((await topRow(page)).num, 'the reader has not reached its end').not.toBe((await shownRows(page))[0].num);
  expect(await seen(page)).toEqual([]);
  await releasePtt(page);
});

// Every page with something to wait for shows the hint in the same place.
const REFRESH = page => tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));
for (const [name, world, enter, ask] of [
  ['the home dashboard, refreshing', HOME, null, REFRESH],
  ['a board list, refreshing', LISTED, null, REFRESH],
  ['an article list, refreshing', LARGE, null, REFRESH],
  ['an article list, searching', LARGE, null, async page => {
    const input = await openSearchField(page);
    await input.fill('topic');
    await input.press('Enter');
  }],
  ['an article, refreshing', LARGE, async page => {
    await tapCard(page, cardWith(page, 'Large topic 2998'));
    await articleShows(page, 2998);
  }, REFRESH]
]) {
  test(`PTT says nothing for 3 s: the hint shows on ${name}`, async ({ page }) => {
    await boot(page, world);
    if (enter) await enter(page);
    await quiet(page);
    // What PTT still sends once the page is there (a list fills its window)
    // outlasts the message that it is there: the hint does not come back.
    await setSerial(page, 1000);
    await silentUntilTold(page, 1500);
    await ask(page);
    await expect.poll(() => toldOnScreen(page), { message: 'the hint, on the screen', timeout: 20000 }).toBe(true);
    await quiet(page);
    await expect.poll(async () => (await seen(page)).at(-1), { message: 'the hint goes once PTT has answered' }).toBeNull();
    const told = await slowHint(page);
    expect((await seen(page)).filter(text => text === told)).toHaveLength(1);
    expect(await failedSteps(page)).toEqual([]);
  });
}

test('PTT says nothing at all: one message after 4.5 s, the step and the silence in the debug log', async ({ page }) => {
  await boot(page, LARGE);
  await holdPtt(page);
  const before = await sentCount(page);
  const row = await topRow(page);
  await tapCard(page, cardWith(page, 'Large topic 2998'));
  await expect.poll(async () => (await hints(page)).length, { timeout: 15000 }).toBe(1);
  // The wait asked PTT for nothing more: PTT still has the keys to read.
  expect(await sentSince(page, before)).toHaveLength(1);
  const gaveUp = await page.evaluate(() => window.__trace.filter(({ tag }) => tag === 'pttLine.gaveUp'));
  expect(gaveUp).toHaveLength(1);
  expect(gaveUp[0].step).toBeTruthy();
  expect(gaveUp[0].silentMs).toBeGreaterThanOrEqual(4400);
  expect(await topRow(page), 'the list stays where it was').toEqual(row);
  await page.waitForTimeout(6000); // sleep-ok: every limit still running after the message has ended
  const [failure, ...more] = await hints(page);
  expect(more).toEqual([]);
  expect(await seen(page), 'the failure takes the place of the slow hint').toEqual([await slowHint(page), failure, null]);
});

test('PTT says nothing at all after a Back from a scrolled board: one message', async ({ page }) => {
  await boot(page, LISTED);
  await tapCard(page, boardCard(page, 'Large'));
  await expect(cardWith(page, 'Large topic 3000')).toBeVisible();
  await quiet(page);
  await swipeList(page, 600);
  await quiet(page);
  await holdPtt(page);
  await androidBack(page);
  expect((await readerSees(page)).rows.join(' '), 'the page below shows').toContain('Other');
  await expect.poll(async () => (await hints(page)).length, { timeout: 15000 }).toBeGreaterThan(0);
  await page.waitForTimeout(6000); // sleep-ok: every limit still running after the message has ended
  const [failure, ...more] = await hints(page);
  expect(more).toEqual([]);
  expect((await seen(page)).filter(Boolean), 'the page below is live: the failure alone').toEqual([failure]);
});
