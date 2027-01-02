// The board entry screen on the phone (#292, #547): 進板畫面 in the More sheet of the
// easy-reading article list. The app reads what PTT's `b` shows (bbs.c#b_notes) and
// shows it as a page of its own, a live layer over the list like any page: PTT's
// screen and its footer never show. PTT sends a still one's first screen and no more
// (pmore.c, PMORE_AUTOEXIT_FIRSTPAGE), so the page is whole at once, and PTT gets the
// key it waits for while the reader reads.
//
// The controlled PTT is helpers/phone_ptt.js, its entry screen helpers/entry_screen.js.
// Pages over it: mobile_board_notes_stack.offline.spec.js; an animated one:
// mobile_board_movie.offline.spec.js; the desktop: board_notes.offline.spec.js.
const { test, expect } = require('@playwright/test');
const {
  androidBack, quiet, swipeBack, articleListQuiet, holdPtt, releasePtt, heldAnswers, pttWhere, homeQuiet, homeSees, pullToRefresh, scrollToTop
} = require('../helpers/phone_ptt');
const { recordSends, markStep, sendsSince } = require('../helpers/step_sends');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { hinted } = require('../helpers/article_shortcut_search');
const { reviewShot } = require('../helpers/shots');
const { recordedScreen, cellDifferences } = require('../helpers/recorded_drawings');
const { beginArticleTouch } = require('../helpers/article_gestures');
const {
  PAGE, BOARD, OTHER, TEXT, LONG, DRAWING, bootAtList, listPlace, openFromMore, pageShown, pageRows, endLine, readWhole, place, atEnd, settled, sentRows,
  setEntryScreen, watchFrames, framesSeen, swipePage, pullPage, dragList, tapListCard, guardHits, MOVIE, nextFrame, moviePlays, gridHits
} = require('../helpers/notes_page');

const tapRefresh = page => page.locator('[data-key="__refresh"]').tap();
const text = (page, key) => page.evaluate(k => window.__i18n(k), key);
const none = page => text(page, 'boardNotes_none');

async function start(page, entryScreen, more) {
  await bootAtList(page, entryScreen, more);
  await recordSends(page);
  await recordHints(page);
  await watchFrames(page);
}
const keysSince = async (page, mark) => (await sendsSince(page, mark)).map(bytes => bytes.replace(/\f/g, '')).filter(Boolean);
async function openWhole(page) {
  await openFromMore(page);
  await pageShown(page);
  await readWhole(page);
}

test.describe('the board entry screen on the phone', () => {
  for (const [way, leave] of [['Back', androidBack], ['a swipe right', swipeBack]]) {
    test(`More opens it as a page, whole from PTT's first answer; ${way} shows the list where it was, with no key, and a tap opens a row`, async ({ page }) => {
      await start(page);
      const before = await listPlace(page);
      const mark = await markStep(page);
      await holdPtt(page);
      await openFromMore(page);
      await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
      expect(await framesSeen(page)).toEqual(['list']);
      // PTT's next answer, to the key that leaves its screen, is held.
      await releasePtt(page, { thenHold: true });
      await pageShown(page);
      expect(await pageRows(page)).toEqual(await sentRows(page));
      expect((await pageRows(page)).join('\n')).toContain('Welcome to the Topics board');
      expect(await endLine(page)).toBe('');
      expect(await keysSince(page, mark)).toEqual(['b', ' ']);
      await releasePtt(page);
      await readWhole(page);
      expect(await framesSeen(page)).toEqual(['list', 'notes']);
      // Nothing of PTT's footer shows on it.
      await expect(page.locator(PAGE)).not.toContainText('任意鍵');

      await watchFrames(page);
      const back = await markStep(page);
      await holdPtt(page);
      await leave(page);
      await expect.poll(() => framesSeen(page)).toContain('listLayer');
      expect(await listPlace(page)).toEqual(before);
      const id = Number(before.top) + 2;
      await tapListCard(page, id);
      await releasePtt(page);
      await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id)).toBe(id);
      await quiet(page);
      expect(await keysSince(page, back)).toEqual([`${id}\r`, '\r']);
      expect(await framesSeen(page)).not.toContain('ptt');
      expect(await guardHits(page)).toEqual([]);
    });
  }

  test('left before PTT took the key it waits for: the list at once, and a row tapped there opens', async ({ page }) => {
    await start(page);
    const before = await listPlace(page);
    await holdPtt(page);
    await openFromMore(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await releasePtt(page, { thenHold: true });
    await pageShown(page);
    const mark = await markStep(page);
    await androidBack(page);
    await expect.poll(() => framesSeen(page)).toContain('listLayer');
    expect(await listPlace(page)).toEqual(before);
    const id = Number(before.top) + 2;
    await tapListCard(page, id);
    await releasePtt(page);
    await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id)).toBe(id);
    await quiet(page);
    expect(await keysSince(page, mark)).toEqual([`${id}\r`, '\r']);
    expect(await guardHits(page)).toEqual([]);
  });

  test('a long one scrolls to the last row PTT has sent; 到底 shows it too, with no key', async ({ page }) => {
    await start(page, LONG);
    await openWhole(page);
    const rows = await page.evaluate(() => window.__app.buf.rows - 1);
    expect(await pageRows(page)).toHaveLength(rows);
    expect(await pageRows(page)).toEqual(await sentRows(page));
    expect(await endLine(page)).toBe('');
    expect(await atEnd(page)).toBe(false);
    const mark = await markStep(page);
    await swipePage(page, -400, () => atEnd(page));
    await reviewShot(page, 'entry-screen-long-end');
    await swipePage(page, 500, async () => (await place(page)).srow === 0);
    await reviewShot(page, 'entry-screen-long');
    await page.locator('[data-key="__end"]').tap();
    await expect.poll(() => atEnd(page)).toBe(true);
    await quiet(page);
    expect(await keysSince(page, mark)).toEqual([]);
    expect(await guardHits(page)).toEqual([]);
  });

  test('its text is an article\'s: the reader\'s size, wrapped rows, colours; a drawing is drawn as one block', async ({ page }) => {
    await start(page);
    await openWhole(page);
    const read = () => page.locator(PAGE).evaluate(el => {
      const rows = [...el.querySelectorAll('[type="bbsrow"][srow]')];
      const line = rows.find(r => r.textContent.includes('The rules of this board'));
      return { size: parseFloat(getComputedStyle(line).fontSize), fits: el.scrollWidth <= el.clientWidth + 1, drawings: el.querySelectorAll('.drawingRow').length };
    });
    const plain = await read();
    expect(plain).toMatchObject({ fits: true, drawings: 0 });
    await expect(page.locator(PAGE).locator('.q11', { hasText: 'Welcome to the Topics board' })).toBeVisible();
    await reviewShot(page, 'entry-screen-text');
    await androidBack(page);
    await settled(page);
    await articleListQuiet(page);
    await setEntryScreen(page, DRAWING);
    await openWhole(page);
    expect(await pageRows(page)).toEqual(await sentRows(page));
    expect(await read()).toEqual({ ...plain, drawings: 7 });
    await reviewShot(page, 'entry-screen-drawing');
    await androidBack(page);
    await settled(page);
    await articleListQuiet(page);
    await tapListCard(page, Number((await listPlace(page)).top) + 2);
    await expect.poll(async () => (await pttWhere(page)).surface).toBe('article');
    await settled(page);
    await quiet(page);
    const article = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.main:not([data-stack-layer]) [type="bbsrow"]')].find(r => r.textContent.includes('Body of article'));
      return parseFloat(getComputedStyle(el).fontSize);
    });
    expect(plain.size).toBe(article);
  });

  for (const [what, entryScreen, more, keys, hint] of [
    ['a board without one', null, {}, ['b', ' '], none],
    ['an open poll the reader has not answered', undefined, { world: { polls: [BOARD] } }, ['b', '\x03'],
      page => page.evaluate(board => window.__i18n('boardPoll_running').replace('{0}', board), BOARD)]
  ]) {
    test(`${what}: no page, a hint, and the list stays as it was`, async ({ page }) => {
      await start(page, entryScreen, more);
      const before = await listPlace(page);
      const mark = await markStep(page);
      await openFromMore(page);
      const said = await hint(page);
      await expect.poll(() => hinted(page, said)).toBe(true);
      await articleListQuiet(page);
      await quiet(page);
      await expect(page.locator(PAGE)).toHaveCount(0);
      expect(await keysSince(page, mark)).toEqual(keys);
      expect(await listPlace(page)).toEqual(before);
      expect(await framesSeen(page)).toEqual(['list']);
      expect(await guardHits(page)).toEqual([]);
    });
  }

  // Back while PTT has not shown it: nothing opens, then or later.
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
      await expect.poll(() => page.evaluate(() => window.__app.boardNotes.busy)).toBe(false);
      expect(await listPlace(page)).toEqual(scrolled);
      const id = Number(scrolled.top) + 2;
      await tapListCard(page, id);
      expect(await keysSince(page, mark)).toEqual(['b']);
      await releasePtt(page);
      await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id)).toBe(id);
      await settled(page);
      await quiet(page);
      await expect(page.locator(PAGE)).toHaveCount(0);
      expect(await keysSince(page, mark)).toEqual(['b', ' ', `${id}\r`, '\r']);
      expect(await framesSeen(page)).not.toContain('notes');
      expect(await framesSeen(page)).not.toContain('ptt');
      expect(await guardHits(page)).toEqual([]);
    });
  }

  for (const [what, entryScreen, more, leaves] of [
    ['none', null, {}, ' '], ['a poll question', undefined, { world: { polls: [BOARD] } }, '\x03']
  ]) {
    test(`Back while PTT is asked, and it shows ${what} late: it leaves by its own key, and nothing is said`, async ({ page }) => {
      await start(page, entryScreen, more);
      const before = await listPlace(page);
      const mark = await markStep(page);
      await holdPtt(page);
      await openFromMore(page);
      await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
      await androidBack(page);
      await releasePtt(page);
      await articleListQuiet(page);
      await quiet(page);
      expect(await keysSince(page, mark)).toEqual(['b', leaves]);
      expect(await listPlace(page)).toEqual(before);
      await expect(page.locator(PAGE)).toHaveCount(0);
      expect(await recordedHints(page)).toEqual([]);
      expect((await framesSeen(page)).filter(frame => !frame.startsWith('list'))).toEqual([]);
      expect(await guardHits(page)).toEqual([]);
    });
  }

  test('a drawing is PTT\'s own screen, cell by cell: the entry screens of four real boards', async ({ page }) => {
    await start(page);
    for (const cassette of ['scn-stack-home-article-back', 'scn-stack-home-board', 'scn-stack-home-next', 'scn-stack-home-search']) {
      const drawing = await recordedScreen(page, { cassette, upto: 3 });
      await setEntryScreen(page, drawing.lines);
      await openWhole(page);
      // All of it one block, without PTT's last row.
      await expect(page.locator(`${PAGE} .drawingRow`)).toHaveCount(drawing.cells.length);
      expect(await cellDifferences(page, PAGE, drawing.cells), cassette).toEqual([]);
      await androidBack(page);
      await settled(page);
      await articleListQuiet(page);
    }
  });

  test('Back twice while PTT is asked: the home dashboard at once, and PTT comes to it', async ({ page }) => {
    await start(page, TEXT, { world: { home: { favorites: [BOARD, OTHER] } } });
    await holdPtt(page);
    await openFromMore(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await androidBack(page);
    await expect.poll(() => page.evaluate(() => window.__app.boardNotes.phase)).not.toBe('asking');
    await androidBack(page);
    await expect.poll(async () => (await homeSees(page))?.boards).toEqual([BOARD, OTHER]);
    await releasePtt(page);
    await homeQuiet(page, 2);
    expect(await pttWhere(page)).toMatchObject({ surface: 'menu' });
    await expect(page.locator(PAGE)).toHaveCount(0);
    expect(await framesSeen(page)).not.toContain('notes');
    expect(await guardHits(page)).toEqual([]);
  });

  for (const [how, refresh] of [['the toolbar\'s 重整', tapRefresh], ['a pull on the list', pullToRefresh]]) {
    test(`PTT silent when asked: the list stays with a message, and ${how} brings PTT back to it`, async ({ page }) => {
      await start(page);
      await holdPtt(page);
      await openFromMore(page);
      await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
      const failed = await text(page, 'boardNotes_failed');
      await expect.poll(async () => (await recordedHints(page)).filter(hint => hint === failed).length, { timeout: 15000 }).toBe(1);
      const mark = await markStep(page);
      // The late answer moves nothing.
      await releasePtt(page);
      await quiet(page);
      expect(await keysSince(page, mark)).toEqual([]);
      await expect(page.locator(PAGE)).toHaveCount(0);
      if (how.includes('pull')) await scrollToTop(page);
      const from = await markStep(page);
      await refresh(page);
      await articleListQuiet(page);
      await quiet(page);
      expect((await keysSince(page, from))[0]).toBe(' ');
      expect((await pttWhere(page)).surface).toBe('articleList');
      await tapListCard(page, Number((await listPlace(page)).top) + 2);
      await expect.poll(async () => (await pttWhere(page)).surface).toBe('article');
      expect(await framesSeen(page)).not.toContain('ptt');
      expect(await guardHits(page)).toEqual([]);
    });
  }

  for (const [how, refresh] of [['the toolbar\'s 重整', tapRefresh], ['a pull at the top', pullPage]]) {
    test(`${how} asks PTT again: what the board has now replaces the text in place; a board that lost its entry screen keeps what was read`, async ({ page }) => {
      await start(page);
      await openWhole(page);
      await setEntryScreen(page, ['Brand new', ...TEXT]);
      let mark = await markStep(page);
      await watchFrames(page);
      await refresh(page);
      await expect.poll(async () => (await pageRows(page))[0]).toBe('Brand new');
      await readWhole(page);
      expect(await keysSince(page, mark)).toEqual(['b', ' ']);
      const rows = await pageRows(page);
      await setEntryScreen(page, null);
      mark = await markStep(page);
      await refresh(page);
      const said = await none(page);
      await expect.poll(() => hinted(page, said)).toBe(true);
      await readWhole(page);
      expect(await keysSince(page, mark)).toEqual(['b', ' ']);
      expect(await pageRows(page)).toEqual(rows);
      expect(await endLine(page)).toBe('');
      expect(await framesSeen(page)).toEqual(['notes']);
      await androidBack(page);
      await articleListQuiet(page);
      expect(await guardHits(page)).toEqual([]);
    });
  }

  for (const [how, refresh, way, leave] of [
    ['the toolbar\'s 重整', tapRefresh, 'Back', androidBack], ['a pull at the top', pullPage, 'a swipe right', swipeBack]
  ]) {
    test(`${how} that finds an animation plays it in the page's place at once; ${way} shows the list where it was, and a tap opens a row`, async ({ page }) => {
      await start(page);
      const before = await listPlace(page);
      await openWhole(page);
      await setEntryScreen(page, MOVIE);
      const mark = await markStep(page);
      await watchFrames(page);
      await refresh(page);
      await moviePlays(page, 1);
      await pageShown(page);
      await nextFrame(page);
      await moviePlays(page, 2);
      await quiet(page);
      // PTT was asked once and plays on; nothing was shown between the two.
      expect(await keysSince(page, mark)).toEqual(['b']);
      expect(await framesSeen(page)).toEqual(['notes', 'movie']);
      await reviewShot(page, 'entry-screen-refresh-movie');

      await watchFrames(page);
      await holdPtt(page);
      await leave(page);
      await expect.poll(() => framesSeen(page)).toContain('listLayer');
      expect(await listPlace(page)).toEqual(before);
      const id = Number(before.top) + 2;
      await tapListCard(page, id);
      await releasePtt(page);
      await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id)).toBe(id);
      await quiet(page);
      expect(await keysSince(page, mark)).toEqual(['b', 'q', ' ', `${id}\r`, '\r']);
      const frames = await framesSeen(page);
      expect(frames).not.toContain('ptt');
      // The text it took the place of does not come back.
      expect(frames).not.toContain('notes');
      expect(await recordedHints(page)).toEqual([]);
      expect(await gridHits(page)).toEqual([]);
    });
  }

  test('a refresh while the animation plays: asked for again, it plays from the start, and nothing else shows between', async ({ page }) => {
    await start(page);
    const before = await listPlace(page);
    await openWhole(page);
    await setEntryScreen(page, MOVIE);
    await tapRefresh(page);
    await moviePlays(page, 1);
    await nextFrame(page);
    await moviePlays(page, 2);
    await quiet(page);
    const mark = await markStep(page);
    await watchFrames(page);
    await tapRefresh(page);
    await moviePlays(page, 1);
    await nextFrame(page);
    await moviePlays(page, 2);
    await quiet(page);
    expect(await keysSince(page, mark)).toEqual(['q', ' ', 'b']);
    expect(await framesSeen(page)).toEqual(['movie']);
    await androidBack(page);
    await settled(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(before);
    expect(await recordedHints(page)).toEqual([]);
    expect(await gridHits(page)).toEqual([]);
  });

  test('Back while a refresh is under way that finds an animation: the list at once, the movie only stopped', async ({ page }) => {
    await start(page);
    const before = await listPlace(page);
    await openWhole(page);
    await setEntryScreen(page, MOVIE);
    const mark = await markStep(page);
    await watchFrames(page);
    await holdPtt(page);
    await tapRefresh(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await androidBack(page);
    await expect.poll(() => framesSeen(page)).toContain('listLayer');
    await releasePtt(page);
    await settled(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(before);
    expect(await keysSince(page, mark)).toEqual(['b', 'q', ' ']);
    const frames = await framesSeen(page);
    for (const kind of ['movie', 'ptt']) expect(frames).not.toContain(kind);
    expect(await recordedHints(page)).toEqual([]);
    expect(await guardHits(page)).toEqual([]);
  });

  test('an animation that comes while a finger drags the page plays on it; let go short, the page stays, and its end is left by a tap', async ({ page }) => {
    await start(page);
    const before = await listPlace(page);
    await openWhole(page);
    await setEntryScreen(page, MOVIE);
    await holdPtt(page);
    await tapRefresh(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    const box = await page.locator(PAGE).boundingBox();
    const y = box.y + box.height / 2;
    const finger = await beginArticleTouch(page, { x: box.x + 30, y });
    await finger.move({ x: box.x + 60, y });
    await finger.move({ x: box.x + 130, y });
    await releasePtt(page);
    await expect(page.locator(`${PAGE} .screenPageScreen`)).toContainText('Frame 1');
    await finger.move({ x: box.x + 60, y });
    await finger.release();
    await pageShown(page);
    await moviePlays(page, 1);
    for (const n of [2, 3]) {
      await nextFrame(page);
      await moviePlays(page, n);
    }
    await nextFrame(page);
    await expect(page.locator(PAGE)).toContainText('請按任意鍵繼續');
    const mark = await markStep(page);
    await page.locator(PAGE).tap();
    await settled(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(before);
    expect(await keysSince(page, mark)).toEqual([' ']);
    expect(await gridHits(page)).toEqual([]);
  });

  test('PTT silent to a refresh: the page stays with a message, and the next refresh shows what the board has', async ({ page }) => {
    await start(page);
    await openWhole(page);
    const rows = await pageRows(page);
    await setEntryScreen(page, ['Brand new']);
    await holdPtt(page);
    await tapRefresh(page);
    const silent = await text(page, 'reading_stopped');
    await expect.poll(async () => (await recordedHints(page)).filter(hint => hint === silent).length, { timeout: 15000 }).toBe(1);
    expect(await pageRows(page)).toEqual(rows);
    expect(await endLine(page)).toBe(silent);
    const mark = await markStep(page);
    await releasePtt(page);
    await quiet(page);
    expect(await keysSince(page, mark)).toEqual([]);
    expect(await pageRows(page)).toEqual(rows);
    await tapRefresh(page);
    await expect.poll(() => pageRows(page)).toEqual(['Brand new']);
    await readWhole(page);
    // PTT's late answer is what was asked for: it is read, not asked for again.
    expect(await keysSince(page, mark)).toEqual([' ']);
    expect(await guardHits(page)).toEqual([]);
  });
});
