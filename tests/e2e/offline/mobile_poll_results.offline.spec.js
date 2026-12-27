// The poll results on the phone (#301, #546): 投票結果 in the More sheet of the
// easy-reading article list. The app reads what PTT's `R` shows (bbs.c
// #bbs_cmd_poll_results → more(results, YEA)) and shows it as a page of its own, a
// live layer over the list like any page: PTT's pager never shows, on the way in,
// while it reads or on the way back.
//
// The controlled PTT is helpers/phone_ptt.js, its pager helpers/poll_pager.js. The
// report's shape is derived from the pttbbs source; no real result has been seen.
// The desktop is in poll_results.offline.spec.js.
const { test, expect } = require('@playwright/test');
const {
  androidBack, quiet, swipeBack, articleListQuiet, holdPtt, releasePtt, stopLimits, heldAnswers, pttWhere, setLatency, homeQuiet, homeSees,
  pullToRefresh, scrollToTop
} = require('../helpers/phone_ptt');
const { recordSends, markStep, sendsSince } = require('../helpers/step_sends');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { hinted } = require('../helpers/article_shortcut_search');
const { reviewShot } = require('../helpers/shots');
const {
  PAGE, BOARD, OTHER, results, bootAtList, listPlace, openFromMore, readPages, pageShown, pageRows, endLine, readWhole, place, atEnd, settled, allRows,
  watchFrames, framesSeen, swipePage, pullPage, dragList, tapListCard, guardHits
} = require('../helpers/poll_page');

const LEFT = '\x1b[D';
const PGDN = '\x1b[6~';
const tapRefresh = page => page.locator('[data-key="__refresh"]').tap();
async function tapEnd(page) {
  const end = page.locator('[data-key="__end"]');
  await expect(end).toBeEnabled();
  await end.tap();
}
const text = (page, key) => page.evaluate(k => window.__i18n(k), key);

async function start(page, pollResults, more) {
  await bootAtList(page, pollResults, more);
  await recordSends(page);
  await recordHints(page);
  await watchFrames(page);
}
const keysSince = async (page, mark) => (await sendsSince(page, mark)).map(bytes => bytes.replace(/\f/g, '')).filter(Boolean);

test.describe('the poll results on the phone', () => {
  test('More opens the results as a page read to its end; Back shows the list where it was, with no key', async ({ page }) => {
    await start(page);
    const before = await listPlace(page);
    const mark = await markStep(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    expect(await pageRows(page)).toEqual(await allRows(page));
    expect(await endLine(page)).toBe('');
    const pages = Math.ceil((await allRows(page)).length / 48);
    const keys = await keysSince(page, mark);
    expect(keys[0]).toBe('R');
    expect(keys.at(-1)).toBe(LEFT);
    expect(keys.slice(1, -1).every(key => key === PGDN)).toBe(true);
    expect(keys.length).toBeGreaterThan(pages);
    expect(await framesSeen(page)).toEqual(['list', 'poll']);
    // Nothing of PTT's own rows shows on it.
    await expect(page.locator(PAGE)).not.toContainText('瀏覽 第');
    await expect(page.locator(PAGE)).not.toContainText('請按');

    await watchFrames(page);
    const back = await markStep(page);
    await holdPtt(page);
    await androidBack(page);
    await expect.poll(() => framesSeen(page)).toContain('listLayer');
    expect(await listPlace(page)).toEqual(before);
    await releasePtt(page);
    await articleListQuiet(page);
    await quiet(page);
    expect(await keysSince(page, back)).toEqual([]);
    expect(await listPlace(page)).toEqual(before);
    expect(await guardHits(page)).toEqual([]);
  });

  // Back while PTT has not shown the results: nothing opens, then or later.
  for (const [how, leave] of [['Back', androidBack], ['a swipe right', swipeBack]]) {
    test(`${how} while PTT is asked: the list stays usable, no page comes, a row tapped meanwhile opens`, async ({ page }) => {
      await start(page);
      const mark = await markStep(page);
      await holdPtt(page);
      await openFromMore(page);
      await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
      // The list can be read on meanwhile.
      const before = await listPlace(page);
      await dragList(page, 160);
      const scrolled = await listPlace(page);
      expect(Number(scrolled.top)).toBeLessThan(Number(before.top));
      await leave(page);
      await expect.poll(() => page.evaluate(() => window.__app.pollResults.busy)).toBe(false);
      expect(await listPlace(page)).toEqual(scrolled);
      await dragList(page, 120);
      const id = Number((await listPlace(page)).top) + 2;
      await tapListCard(page, id);
      expect(await keysSince(page, mark)).toEqual(['R']);
      await releasePtt(page);
      await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id)).toBe(id);
      await settled(page);
      await quiet(page);
      await expect(page.locator(PAGE)).toHaveCount(0);
      expect(await keysSince(page, mark)).toEqual(['R', LEFT, `${id}\r`, '\r']);
      expect(await framesSeen(page)).not.toContain('poll');
      expect(await framesSeen(page)).not.toContain('ptt');
      expect(await guardHits(page)).toEqual([]);
    });
  }

  // PTT shows fewer pages than several, or none, only after the reader left.
  for (const [what, lines, leaves] of [['one page', results(1).slice(0, 12), LEFT], ['none', null, ' ']]) {
    test(`Back while PTT is asked, and it shows ${what} late: it leaves by its own key, and nothing is said`, async ({ page }) => {
      await start(page, lines);
      const before = await listPlace(page);
      const mark = await markStep(page);
      await holdPtt(page);
      await openFromMore(page);
      await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
      await androidBack(page);
      await releasePtt(page);
      await articleListQuiet(page);
      await quiet(page);
      expect(await keysSince(page, mark)).toEqual(['R', leaves]);
      expect(await listPlace(page)).toEqual(before);
      await expect(page.locator(PAGE)).toHaveCount(0);
      expect(await recordedHints(page)).toEqual([]);
      // The list, or the list as the page a Back shows.
      expect((await framesSeen(page)).filter(frame => !frame.startsWith('list'))).toEqual([]);
      expect(await guardHits(page)).toEqual([]);
    });
  }

  test('Back twice while PTT is asked: the home dashboard at once, and PTT comes to it', async ({ page }) => {
    await start(page, undefined, { world: { home: { favorites: [BOARD, OTHER] } } });
    await holdPtt(page);
    await openFromMore(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await androidBack(page);
    await expect.poll(() => page.evaluate(() => window.__app.pollResults.phase)).not.toBe('asking');
    await androidBack(page);
    await expect.poll(async () => (await homeSees(page))?.boards).toEqual([BOARD, OTHER]);
    await releasePtt(page);
    await homeQuiet(page, 2);
    expect(await pttWhere(page)).toMatchObject({ surface: 'menu' });
    await expect(page.locator(PAGE)).toHaveCount(0);
    expect(await framesSeen(page)).not.toContain('poll');
    expect(await guardHits(page)).toEqual([]);
  });

  // PTT never answers the asking key, whether the reader waits or has left. Its late
  // answer moves nothing: the reader's refresh does.
  for (const [who, leave, message] of [
    ['the reader waiting', async () => {}, 'pollResults_failed'], ['the reader gone back', androidBack, 'stack_pttNotFollowing']
  ]) {
    for (const [how, refresh] of [['the toolbar\'s 重整', tapRefresh], ['a pull on the list', pullToRefresh]]) {
      test(`PTT silent when asked, ${who}: the list stays with a message, and ${how} brings PTT back to it`, async ({ page }) => {
        await start(page);
        await holdPtt(page);
        await openFromMore(page);
        await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
        await leave(page);
        const failed = await text(page, message);
        await expect.poll(async () => (await recordedHints(page)).filter(hint => hint === failed).length, { timeout: 15000 }).toBe(1);
        const mark = await markStep(page);
        await releasePtt(page);
        await quiet(page);
        expect(await keysSince(page, mark)).toEqual([]);
        await expect(page.locator(PAGE)).toHaveCount(0);
        // On the live layer Back shows, the finger's own drags, or the terminal's list.
        if (how.includes('pull') && leave !== androidBack) await scrollToTop(page);
        else if (how.includes('pull')) {
          const atTop = async () => {
            const { top, offset } = await listPlace(page);
            return top === '1' && offset === 0;
          };
          for (let i = 0; i < 30 && !await atTop(); i++) await dragList(page, 300);
        }
        const from = await markStep(page);
        if (how.includes('pull') && leave === androidBack) await dragList(page, 300);
        else await refresh(page);
        await articleListQuiet(page);
        await quiet(page);
        expect((await keysSince(page, from))[0]).toBe(LEFT);
        expect((await pttWhere(page)).surface).toBe('articleList');
        await tapListCard(page, Number((await listPlace(page)).top) + 2);
        await expect.poll(async () => (await pttWhere(page)).surface).toBe('article');
        expect(await framesSeen(page)).not.toContain('ptt');
        expect(await framesSeen(page)).not.toContain('poll');
        expect(await guardHits(page)).toEqual([]);
      });
    }
  }

  test('Back while the results are read: the list at once, and PTT leaves the pager with one ←', async ({ page }) => {
    await start(page);
    const before = await listPlace(page);
    await stopLimits(page);
    await readPages(page, 2);
    expect(await endLine(page)).toBe(await text(page, 'localPage_reading'));
    await swipePage(page, -300, async () => (await place(page)).srow > 10);
    await watchFrames(page);
    const mark = await markStep(page);
    await androidBack(page);
    await expect.poll(() => framesSeen(page)).toContain('listLayer');
    expect(await listPlace(page)).toEqual(before);
    const id = Number(before.top) + 2;
    await tapListCard(page, id);
    await releasePtt(page);
    await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id)).toBe(id);
    await quiet(page);
    expect(await keysSince(page, mark)).toEqual([LEFT, `${id}\r`, '\r']);
    expect(await guardHits(page)).toEqual([]);
  });

  test('reading on never moves the reader; the last line says it reads', async ({ page }) => {
    await start(page);
    await stopLimits(page);
    await readPages(page, 2);
    expect(await endLine(page)).toBe(await text(page, 'localPage_reading'));
    await swipePage(page, -200, async () => (await place(page)).srow > 5);
    const at = await place(page);
    const rows = (await pageRows(page)).length;
    await releasePtt(page, { thenHold: true });
    await expect.poll(async () => (await pageRows(page)).length).toBeGreaterThan(rows);
    expect(await place(page)).toEqual(at);
    await releasePtt(page);
    await readWhole(page);
    expect(await place(page)).toEqual(at);
    expect(await pageRows(page)).toEqual(await allRows(page));
    expect(await endLine(page)).toBe('');
  });

  test('到底 shows the end of the results, with no key; a refresh and Back go on as before', async ({ page }) => {
    await start(page);
    const before = await listPlace(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    expect(await atEnd(page)).toBe(false);
    const mark = await markStep(page);
    await tapEnd(page);
    await expect.poll(() => atEnd(page)).toBe(true);
    await quiet(page);
    expect(await keysSince(page, mark)).toEqual([]);
    await tapRefresh(page);
    await expect.poll(async () => (await keysSince(page, mark))[0]).toBe('R');
    await readWhole(page);
    await quiet(page);
    expect(await atEnd(page)).toBe(true);
    await androidBack(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(before);
    expect(await framesSeen(page)).not.toContain('ptt');
    expect(await guardHits(page)).toEqual([]);
  });

  test('到底 while the results are read: the end stays in sight until the true one', async ({ page }) => {
    await start(page);
    await stopLimits(page);
    await readPages(page, 2);
    await tapEnd(page);
    await expect.poll(() => atEnd(page)).toBe(true);
    const rows = (await pageRows(page)).length;
    await releasePtt(page, { thenHold: true });
    await expect.poll(async () => (await pageRows(page)).length).toBeGreaterThan(rows);
    await expect.poll(() => atEnd(page)).toBe(true);
    await releasePtt(page);
    await readWhole(page);
    await expect.poll(() => atEnd(page)).toBe(true);
    expect(await pageRows(page)).toEqual(await allRows(page));
    expect(await guardHits(page)).toEqual([]);
  });

  test('到底 while the results are read, then a swipe: the reader stays where the finger left the page', async ({ page }) => {
    await start(page);
    await stopLimits(page);
    await readPages(page, 2);
    await tapEnd(page);
    await expect.poll(() => atEnd(page)).toBe(true);
    await swipePage(page, 220, async () => !await atEnd(page));
    const at = await place(page);
    const rows = (await pageRows(page)).length;
    await releasePtt(page);
    await readWhole(page);
    expect((await pageRows(page)).length).toBeGreaterThan(rows);
    expect(await place(page)).toEqual(at);
  });

  test('a board without results: PTT\'s message is the hint, no page shows, the list stays', async ({ page }) => {
    await start(page, null);
    const before = await listPlace(page);
    const mark = await markStep(page);
    await openFromMore(page);
    await expect.poll(() => hinted(page, '目前沒有任何投票的結果。')).toBe(true);
    await articleListQuiet(page);
    await quiet(page);
    await expect(page.locator(PAGE)).toHaveCount(0);
    expect(await keysSince(page, mark)).toEqual(['R', ' ']);
    expect(await listPlace(page)).toEqual(before);
    expect(await framesSeen(page)).toEqual(['list']);
    expect(await guardHits(page)).toEqual([]);
  });

  // PTT's page holds the terminal's rows less its status row.
  for (const [what, lines] of [['one short page', () => 12], ['exactly one full page', rows => rows - 1]]) {
    test(`${what} is complete at once`, async ({ page }) => {
      await start(page, results(9));
      const rows = await page.evaluate(() => window.__app.buf.rows);
      await page.evaluate(n => window.__phonePtt.setPollLines('Topics', Array.from({ length: n }, (_, i) => `line ${i + 1}`)), lines(rows));
      const mark = await markStep(page);
      await openFromMore(page);
      await pageShown(page);
      await readWhole(page);
      expect(await pageRows(page)).toEqual(Array.from({ length: lines(rows) }, (_, i) => `line ${i + 1}`));
      expect(await endLine(page)).toBe('');
      expect(await keysSince(page, mark)).toEqual(['R', LEFT]);
    });
  }

  for (const [how, refresh] of [
    ['the toolbar\'s 重整', tapRefresh],
    ['a pull at the top', pullPage]
  ]) {
    test(`PTT silent while it reads: the last line says so and nothing comes by itself; ${how} reads on`, async ({ page }) => {
      await start(page);
      await readPages(page, 2);
      await swipePage(page, -300, async () => (await place(page)).srow > 8);
      const at = await place(page);
      const rows = await pageRows(page);
      await expect.poll(() => endLine(page), { timeout: 15000 }).toBe(await text(page, 'reading_stopped'));
      expect(await place(page)).toEqual(at);
      await reviewShot(page, `poll-page-silent-${how.includes('pull') ? 'pull' : 'toolbar'}`);
      // The late answer adds nothing; a tap on the line does nothing.
      const mark = await markStep(page);
      await releasePtt(page);
      await quiet(page);
      expect(await pageRows(page)).toEqual(rows);
      expect(await keysSince(page, mark)).toEqual([]);
      await refresh(page);
      await readWhole(page);
      expect(await pageRows(page)).toEqual(await allRows(page));
      expect(await endLine(page)).toBe('');
      expect((await pttWhere(page)).surface).toBe('articleList');
      expect(await guardHits(page)).toEqual([]);
    });
  }

  test('a refresh of results read whole keeps the page and the reader\'s place; new results show', async ({ page }) => {
    await start(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    await swipePage(page, -400, async () => (await place(page)).srow > 60);
    const at = await place(page);
    let mark = await markStep(page);
    await page.locator('[data-key="__refresh"]').tap();
    await expect.poll(async () => (await keysSince(page, mark))[0]).toBe('R');
    await readWhole(page);
    expect(await place(page)).toEqual(at);
    // A poll closed meanwhile stands on top of the results.
    await page.evaluate(() => window.__phonePtt.state.pollPager.prepend(['◆ 投票名稱: Brand new', '']));
    await setLatency(page, 400);
    mark = await markStep(page);
    await watchFrames(page);
    await page.locator('[data-key="__refresh"]').tap();
    await expect.poll(async () => (await pageRows(page))[0]).toBe('◆ 投票名稱: Brand new');
    await readWhole(page);
    expect(await pageRows(page)).toEqual(await allRows(page));
    expect(await framesSeen(page)).toEqual(['poll']);
  });

  test('its text is an article\'s: the reader\'s size, wrapped rows, colours, the option table drawn as one block', async ({ page }) => {
    await start(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    const seen = await page.locator(PAGE).evaluate(el => {
      const row = [...el.querySelectorAll('[type="bbsrow"][srow]')].find(r => r.textContent.includes('Where the group eats'));
      const comment = [...el.querySelectorAll('[type="bbsrow"][srow]')].find(r => r.textContent.includes('○使用者'));
      const option = [...el.querySelectorAll('[type="bbsrow"][srow]')].find(r => r.textContent.includes('A noodle shop'));
      return {
        size: parseFloat(getComputedStyle(row).fontSize), reflow: el.classList.contains('mobileReflow'), wide: el.scrollWidth <= el.clientWidth + 1,
        colour: !!comment.querySelector('.q6, .q14'), drawing: !!option.closest('.drawingRow')
      };
    });
    await reviewShot(page, 'poll-page-top');
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await tapListCard(page, Number((await listPlace(page)).top) + 2);
    await expect.poll(() => page.evaluate(() => window.__phonePtt.state.surface)).toBe('article');
    await settled(page);
    await quiet(page);
    const article = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.main:not([data-stack-layer]) [type="bbsrow"]')].find(r => r.textContent.includes('Body of article'));
      return parseFloat(getComputedStyle(el).fontSize);
    });
    expect(seen).toEqual({ size: article, reflow: true, wide: true, colour: true, drawing: true });
  });
});
