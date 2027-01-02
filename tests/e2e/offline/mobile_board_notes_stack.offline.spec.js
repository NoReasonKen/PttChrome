// The board entry screen's page (#547) as a page of the stack on the phone: articles
// opened from it by their code stack over it, Back shows it in the first frame, before
// PTT answers, and PTT itself is brought to the board's list, never into the entry
// screen again. The page itself: mobile_board_notes.offline.spec.js.
const { test, expect } = require('@playwright/test');
const {
  androidBack, quiet, articleListQuiet, holdPtt, releasePtt, heldAnswers, pttWhere, reconnectPhonePtt, keysOnMenu, sentCount
} = require('../helpers/phone_ptt');
const { recordSends, markStep, sendsSince } = require('../helpers/step_sends');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const {
  PAGE, LAYER, BOARD, OTHER, LONG, TEXT, bootAtList, listPlace, openFromMore, pageShown, pageRows, readWhole, place, atEnd, settled,
  watchFrames, framesSeen, swipePage, tapListCard, guardHits, tapCode, articleShown, backShowsPage,
  MOVIE, setEntryScreen, nextFrame, moviePlays, gridHits
} = require('../helpers/notes_page');
const { openSearchField } = require('../helpers/search_sheet');

const keysSince = async (page, mark) => (await sendsSince(page, mark)).map(bytes => bytes.replace(/\f/g, '')).filter(Boolean);
const CODE_ROW = 30;
// A long one with a code that names its board in the middle.
const LINES = LONG.toSpliced(CODE_ROW, 1, '  See {aid:9@Other} as well.');
async function start(page, entryScreen = TEXT, more) {
  await bootAtList(page, entryScreen, more);
  await recordSends(page);
  await recordHints(page);
  await watchFrames(page);
}
const tapRefresh = page => page.locator('[data-key="__refresh"]').tap();
async function openWhole(page) {
  await openFromMore(page);
  await pageShown(page);
  await readWhole(page);
}

test.describe('the board entry screen under other pages', () => {
  test('a code opens its article over the page; Back shows the page where it was, then the list with no key; a row opens from there', async ({ page }) => {
    await start(page, LINES);
    const list = await listPlace(page);
    await openWhole(page);
    const rows = await pageRows(page);
    await swipePage(page, -250, async () => (await place(page)).srow > 12);
    await tapCode(page, 2);
    const at = await place(page);
    expect(at.srow).toBeGreaterThan(0);
    await articleShown(page, `${OTHER} 9`);
    const first = await markStep(page);
    await backShowsPage(page, at);
    expect(await pageRows(page, LAYER)).toEqual(rows);
    await releasePtt(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    expect(await place(page)).toEqual(at);
    expect(await pageRows(page)).toEqual(rows);
    // The route to the board's list, never `b` again.
    expect(await keysSince(page, first)).toEqual([`s${BOARD}\r`]);
    expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });

    const second = await markStep(page);
    await androidBack(page);
    await settled(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(list);
    expect(await keysSince(page, second)).toEqual([]);
    const sent = await sentCount(page);
    const id = Number(list.top) + 2;
    await tapListCard(page, id);
    await articleShown(page, `${BOARD} ${id}`);
    expect(await keysOnMenu(page, sent)).toEqual([]);
    expect(await keysSince(page, second)).toEqual([`${id}\r`, '\r']);
    expect(await guardHits(page)).toEqual([]);
  });

  test('a code without a board, opened on this board; 到底 on the page Back shows, before PTT answers', async ({ page }) => {
    await start(page, LINES);
    await openWhole(page);
    await tapCode(page, 0);
    const at = await place(page);
    await page.locator('[data-sheet="aidBoardChoice"] [data-aid-choice="current"]').tap();
    await articleShown(page, `${BOARD} 12`);
    await backShowsPage(page, at);
    const end = page.locator('[data-key="__end"]');
    await expect(end).toBeEnabled();
    await end.tap();
    await expect.poll(() => atEnd(page)).toBe(true);
    await expect(page.locator(LAYER)).toBeVisible();
    await releasePtt(page);
    await settled(page);
    await pageShown(page);
    await quiet(page);
    expect(await atEnd(page)).toBe(true);
    expect(await guardHits(page)).toEqual([]);
  });

  test('two Backs in a row from the article go to the list', async ({ page }) => {
    await start(page);
    const list = await listPlace(page);
    await openWhole(page);
    await tapCode(page, 1);
    await articleShown(page, `${OTHER} 7`);
    await watchFrames(page);
    await holdPtt(page);
    await androidBack(page);
    await expect(page.locator(LAYER)).toBeVisible();
    await androidBack(page);
    await expect.poll(async () => (await framesSeen(page)).at(-1)).toBe('listLayer');
    expect(await listPlace(page)).toEqual(list);
    await releasePtt(page);
    await settled(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(list);
    expect(await framesSeen(page)).not.toContain('ptt');
    expect(await guardHits(page)).toEqual([]);
  });

  test('a line lost on the page, then under an article over it: both stay, and Back goes on as before', async ({ page }) => {
    await start(page, LINES, { world: { home: { favorites: [BOARD, OTHER] } } });
    const list = await listPlace(page);
    await openWhole(page);
    await swipePage(page, -250, async () => (await place(page)).srow > 5);
    const at = await place(page);
    const rows = await pageRows(page);
    await reconnectPhonePtt(page, async () => {
      expect(await place(page)).toEqual(at);
      expect(await pageRows(page)).toEqual(rows);
    });
    await quiet(page);
    await pageShown(page);
    expect(await place(page)).toEqual(at);
    expect(await pageRows(page)).toEqual(rows);

    await tapCode(page, 1);
    await articleShown(page, `${OTHER} 7`);
    await reconnectPhonePtt(page);
    await articleShown(page, `${OTHER} 7`);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    expect(await pageRows(page)).toEqual(rows);
    await androidBack(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toMatchObject({ top: list.top, offset: list.offset });
    const id = Number(list.top) + 2;
    await tapListCard(page, id);
    await articleShown(page, `${BOARD} ${id}`);
    expect(await guardHits(page)).toEqual([]);
  });

  test('asked from search results: Back from the page, also after an article over it, shows the results', async ({ page }) => {
    await start(page);
    const input = await openSearchField(page);
    await input.fill('topic');
    await input.press('Enter');
    const words = () => page.evaluate(() => window.__phonePtt.state.board?.words || []);
    await expect.poll(words).toEqual(['topic']);
    await articleListQuiet(page);
    await quiet(page);
    const list = await listPlace(page);
    await openWhole(page);
    await tapCode(page, 1);
    await articleShown(page, `${OTHER} 7`);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    await watchFrames(page);
    await androidBack(page);
    await expect.poll(() => listPlace(page)).toEqual(list);
    await settled(page);
    await articleListQuiet(page);
    await quiet(page);
    expect(await words()).toEqual(['topic']);
    expect(await framesSeen(page)).not.toContain('ptt');
    expect(await guardHits(page)).toEqual([]);
  });

  test('an article opened from the page while a refresh is under way that finds an animation: the movie is only stopped, and Back shows the text', async ({ page }) => {
    await start(page);
    await openWhole(page);
    const rows = await pageRows(page);
    await setEntryScreen(page, MOVIE);
    const mark = await markStep(page);
    await watchFrames(page);
    await holdPtt(page);
    await tapRefresh(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await tapCode(page, 1);
    await releasePtt(page);
    await articleShown(page, `${OTHER} 7`);
    expect((await keysSince(page, mark)).slice(0, 3)).toEqual(['b', 'q', ' ']);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    expect(await pageRows(page)).toEqual(rows);
    expect((await recordedHints(page)).filter(hint => hint.includes('進板畫面'))).toEqual([]);
    const frames = await framesSeen(page);
    for (const kind of ['movie', 'ptt']) expect(frames).not.toContain(kind);
    expect(await guardHits(page)).toEqual([]);
  });

  test('over search results, after an article: an animation a refresh finds plays there, and Back shows the results', async ({ page }) => {
    await start(page);
    const input = await openSearchField(page);
    await input.fill('topic');
    await input.press('Enter');
    const words = () => page.evaluate(() => window.__phonePtt.state.board?.words || []);
    await expect.poll(words).toEqual(['topic']);
    await articleListQuiet(page);
    await quiet(page);
    const list = await listPlace(page);
    await openWhole(page);
    await tapCode(page, 1);
    await articleShown(page, `${OTHER} 7`);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    await setEntryScreen(page, MOVIE);
    await watchFrames(page);
    await tapRefresh(page);
    await moviePlays(page, 1);
    await androidBack(page);
    await expect.poll(() => listPlace(page)).toEqual(list);
    await settled(page);
    await articleListQuiet(page);
    await quiet(page);
    expect(await words()).toEqual(['topic']);
    expect(await framesSeen(page)).not.toContain('ptt');
    expect(await gridHits(page)).toEqual([]);
  });

  test('a line lost while an animation plays on the page: the text it came for shows again, and Back goes on as before', async ({ page }) => {
    await start(page, LINES, { world: { home: { favorites: [BOARD, OTHER] } } });
    const list = await listPlace(page);
    await openWhole(page);
    await swipePage(page, -250, async () => (await place(page)).srow > 5);
    const at = await place(page);
    const rows = await pageRows(page);
    await setEntryScreen(page, MOVIE);
    await tapRefresh(page);
    await moviePlays(page, 1);
    await nextFrame(page);
    await reconnectPhonePtt(page, async () => {
      expect(await pageRows(page)).toEqual(rows);
      expect(await place(page)).toEqual(at);
    });
    const mark = await markStep(page);
    await quiet(page);
    await pageShown(page);
    expect(await pageRows(page)).toEqual(rows);
    expect(await place(page)).toEqual(at);
    expect(await keysSince(page, mark)).not.toContain('b');
    await androidBack(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toMatchObject({ top: list.top, offset: list.offset });
    expect(await gridHits(page)).toEqual([]);
  });

  test('not offered over an article', async ({ page }) => {
    await start(page);
    const id = Number((await listPlace(page)).top) + 2;
    await tapListCard(page, id);
    await articleShown(page, `${BOARD} ${id}`);
    await page.locator('[data-key="__more"]').tap();
    await expect(page.locator('[data-key="__share"]')).toBeVisible();
    await expect(page.locator('[data-key="__boardNotes"]')).toHaveCount(0);
    await expect(page.locator(PAGE)).toHaveCount(0);
  });
});
