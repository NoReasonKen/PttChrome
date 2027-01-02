// The poll results' page (#546) as a page of the stack on the phone: articles opened
// from it by their code stack over it, Back shows it in the first frame, before PTT
// answers, and PTT itself never goes back into its pager for that. The page itself is
// in mobile_poll_results.offline.spec.js.
const { test, expect } = require('@playwright/test');
const {
  androidBack, quiet, articleListQuiet, holdPtt, releasePtt, heldAnswers, pttWhere, setLatency, reconnectPhonePtt, keysOnMenu, sentCount
} = require('../helpers/phone_ptt');
const { recordSends, markStep, sendsSince } = require('../helpers/step_sends');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const {
  PAGE, LAYER, BOARD, OTHER, bootAtList, listPlace, openFromMore, readPages, pageShown, pageRows, endLine, readWhole, place, atEnd, settled, allRows,
  watchFrames, framesSeen, swipePage, tapListCard, guardHits, tapCode, articleShown, backShowsPage
} = require('../helpers/poll_page');
const { openSearchField } = require('../helpers/search_sheet');
const { revealArticleDrawer } = require('../helpers/article_gestures');

const keysSince = async (page, mark) => (await sendsSince(page, mark)).map(bytes => bytes.replace(/\f/g, '')).filter(Boolean);
async function start(page, more) {
  await bootAtList(page, undefined, more);
  await recordSends(page);
  await recordHints(page);
  await watchFrames(page);
}

// The article shown, scrolled to the end PTT has sent.
async function readToEnd(page) {
  await page.waitForFunction(() => window.__app.easyReading.easyReadingReachedPageEnd);
  await page.locator('[data-key="__end"]').tap();
  await quiet(page);
}

test.describe('the poll results under other pages', () => {
  test('a code, then the next article of its thread, then nothing later: Back shows the page, then the list; no next-article card on the way', async ({ page }) => {
    await start(page, { other: { titles: { 7: '[問題] Trip', 9: 'Re: [問題] Trip' } } });
    const list = await listPlace(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    const nextInThread = async () => {
      await revealArticleDrawer(page);
      await page.locator('[data-article-shortcut="]"]').tap();
    };
    for (const last of [false, true]) {
      await tapCode(page, 1);
      await articleShown(page, `${OTHER} 7`);
      await expect(page.locator('#nextArticleCard')).toBeHidden();
      await nextInThread();
      await articleShown(page, `${OTHER} 9`);
      await expect(page.locator('#nextArticleCard')).toBeHidden();
      if (last) {
        await nextInThread();
        await expect.poll(async () => (await recordedHints(page)).at(-1)).toBe(await page.evaluate(() => window.__i18n('threadJump_noLater')));
        await quiet(page);
      }
      await watchFrames(page);
      await holdPtt(page);
      await androidBack(page);
      await expect.poll(async () => (await framesSeen(page)).at(-1)).toBe('pollLayer');
      expect((await framesSeen(page)).filter(kind => !/^(article|pollLayer)/.test(kind))).toEqual([]);
      await releasePtt(page);
      await settled(page);
      await quiet(page);
      await pageShown(page);
    }
    await androidBack(page);
    await settled(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(list);
  });

  test('a code opens its article over the page; Back shows the page, then the list with no key; a row opens from there', async ({ page }) => {
    await start(page);
    const list = await listPlace(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    // The code names its board, so it is asked for at once.
    await tapCode(page, 1);
    await articleShown(page, `${OTHER} 7`);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    const at = await place(page);

    await tapCode(page, 1);
    await articleShown(page, `${OTHER} 7`);
    const first = await markStep(page);
    await backShowsPage(page, at);
    await releasePtt(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    expect(await place(page)).toEqual(at);
    // The route to the board's list, never into the results.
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

  test('a code tapped while the page is read: Back shows what was read, and the rest is read by itself', async ({ page }) => {
    await start(page);
    await readPages(page, 2);
    await setLatency(page, 60);
    await tapCode(page, 1);
    const at = await place(page);
    const rows = await pageRows(page);
    await releasePtt(page);
    await articleShown(page, `${OTHER} 7`);
    await backShowsPage(page, at);
    // The page PTT was sending is on it too; none was asked for after the tap.
    const read = await pageRows(page, LAYER);
    expect(read.slice(0, rows.length)).toEqual(rows);
    expect(read.length).toBeLessThan((await allRows(page)).length);
    await setLatency(page, 300);
    await releasePtt(page);
    await pageShown(page);
    await expect.poll(async () => (await pageRows(page)).length).toBeGreaterThan(read.length);
    expect(await place(page)).toEqual(at);
    await setLatency(page, 30);
    await readWhole(page);
    expect(await place(page)).toEqual(at);
    expect(await pageRows(page)).toEqual(await allRows(page));
    expect(await endLine(page)).toBe('');
    expect(await guardHits(page)).toEqual([]);
  });

  test('a code tapped while a refresh waits for PTT: its article opens once PTT has left the results, and Back shows the page, then the list', async ({ page }) => {
    await start(page);
    const list = await listPlace(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    const rows = await pageRows(page);
    const mark = await markStep(page);
    await watchFrames(page);
    await holdPtt(page);
    await page.locator('[data-key="__refresh"]').tap();
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await tapCode(page, 1);
    await releasePtt(page);
    await articleShown(page, `${OTHER} 7`);
    // The results PTT was sending are left before anything else is asked.
    expect((await keysSince(page, mark)).slice(0, 2)).toEqual(['R', '\x1b[D']);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    expect(await pageRows(page)).toEqual(rows);
    await androidBack(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(list);
    expect(await framesSeen(page)).not.toContain('ptt');
    expect(await guardHits(page)).toEqual([]);
  });

  test('到底 on the page Back shows while PTT is on its way: the end at once, and the true end once the rest is read', async ({ page }) => {
    await start(page);
    const list = await listPlace(page);
    await readPages(page, 2);
    await setLatency(page, 60);
    await tapCode(page, 1);
    const at = await place(page);
    await releasePtt(page);
    await articleShown(page, `${OTHER} 7`);
    await backShowsPage(page, at);
    const end = page.locator('[data-key="__end"]');
    await expect(end).toBeEnabled();
    await end.tap();
    await expect.poll(() => atEnd(page)).toBe(true);
    await expect(page.locator(LAYER)).toBeVisible();
    const read = await pageRows(page, LAYER);
    expect(read.length).toBeLessThan((await allRows(page)).length);
    await releasePtt(page);
    await settled(page);
    await pageShown(page);
    await readWhole(page);
    expect(await pageRows(page)).toEqual(await allRows(page));
    await expect.poll(() => atEnd(page)).toBe(true);
    await quiet(page);
    await androidBack(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toEqual(list);
    expect(await guardHits(page)).toEqual([]);
  });

  // docs/next-article.md, "No card on an article reached by its code".
  test('an article opened by its code has no next-article card; the list\'s own articles keep theirs', async ({ page }) => {
    const card = page.locator('#nextArticleCard');
    await start(page);
    const list = await listPlace(page);
    const id = Number(list.top) + 2;
    // The card of the row, read to its end from the list.
    const cardFromList = async () => {
      await tapListCard(page, id);
      await articleShown(page, `${BOARD} ${id}`);
      await readToEnd(page);
      await expect(card).toBeVisible();
      return card.textContent();
    };
    const next = await cardFromList();
    await androidBack(page);
    await settled(page);
    await articleListQuiet(page);

    await page.evaluate(([board, id]) => window.__phonePtt.setPollLines(board,
      ['The rules', 'of the next poll', 'are in the article', 'named below:', '', `see {aid:${id}@${board}} first`]), [BOARD, id]);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    await tapCode(page, 0);
    await articleShown(page, `${BOARD} ${id}`);
    await readToEnd(page);
    await expect(card).toBeHidden();
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    await androidBack(page);
    await settled(page);
    await articleListQuiet(page);
    expect(await listPlace(page)).toMatchObject({ top: list.top, offset: list.offset });
    expect(await cardFromList()).toBe(next);
    expect(await guardHits(page)).toEqual([]);
  });

  test('a code without a board is asked for as in an article: this board, or one looked up', async ({ page }) => {
    await start(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    await tapCode(page, 0);
    const choice = page.locator('[data-sheet="aidBoardChoice"]');
    await expect(choice.locator('[data-aid-choice="current"]')).toContainText(BOARD);
    await choice.locator('[data-aid-choice="current"]').tap();
    await articleShown(page, `${BOARD} 12`);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    const at = await place(page);

    await tapCode(page, 0);
    await choice.locator('[data-aid-choice="pick"]').tap();
    const picker = page.locator('[data-sheet="search"]');
    await expect(picker).toBeVisible();
    await picker.locator('input').first().fill(OTHER);
    await picker.locator('input').first().press('Enter');
    // No article of that code there: the page stays, usable, with the message.
    await expect.poll(() => recordedHints(page)).toContainEqual(expect.stringContaining('找不到文章'));
    await settled(page);
    await quiet(page);
    await pageShown(page);
    expect(await place(page)).toEqual(at);
    // Nothing is said of the list, which the reader does not see.
    expect((await recordedHints(page)).at(-1)).toContain('找不到文章');
    await androidBack(page);
    await articleListQuiet(page);
    expect(await guardHits(page)).toEqual([]);
  });

  test('two Backs in a row from the article go to the list', async ({ page }) => {
    await start(page);
    const list = await listPlace(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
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

  test('a line lost under the page or under an article over it: both stay, and the unread end is read after the reconnect', async ({ page }) => {
    await start(page, { world: { home: { favorites: [BOARD, OTHER] } } });
    await readPages(page, 2);
    await swipePage(page, -300, async () => (await place(page)).srow > 8);
    const at = await place(page);
    const rows = await pageRows(page);
    await setLatency(page, 60);
    await reconnectPhonePtt(page, async () => {
      expect(await place(page)).toEqual(at);
      expect(await pageRows(page)).toEqual(rows);
      await releasePtt(page);
    });
    await readWhole(page);
    expect(await place(page)).toEqual(at);
    expect((await pageRows(page)).length).toBeGreaterThan(rows.length);
    expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });

    await tapCode(page, 1);
    await articleShown(page, `${OTHER} 7`);
    await reconnectPhonePtt(page);
    await articleShown(page, `${OTHER} 7`);
    await androidBack(page);
    await settled(page);
    await quiet(page);
    await pageShown(page);
    await androidBack(page);
    await articleListQuiet(page);
    expect(await guardHits(page)).toEqual([]);
  });

  test('the results change while an article is over them: Back shows what was read, its last line says so, and a refresh reads the new ones', async ({ page }) => {
    await start(page);
    await readPages(page, 2);
    await setLatency(page, 60);
    await tapCode(page, 1);
    const at = await place(page);
    await releasePtt(page);
    await articleShown(page, `${OTHER} 7`);
    await page.evaluate(board => window.__phonePtt.setPollLines(board, ['◆ 投票名稱: Brand new']), BOARD);
    await androidBack(page);
    await settled(page);
    await pageShown(page);
    const changed = await page.evaluate(() => window.__i18n('localPage_changed'));
    await expect.poll(() => endLine(page)).toBe(changed);
    await quiet(page);
    expect(await place(page)).toEqual(at);
    expect((await pageRows(page)).length).toBeGreaterThan(48);
    expect((await pttWhere(page)).surface).toBe('articleList');
    await page.locator('[data-key="__refresh"]').tap();
    await expect.poll(() => pageRows(page)).toEqual(['◆ 投票名稱: Brand new']);
    await expect.poll(() => endLine(page)).toBe('');
    expect(await guardHits(page)).toEqual([]);
  });

  test('PTT shows another screen while the page is read: it says so and sends no key; a refresh reads on', async ({ page }) => {
    await start(page, { world: { home: { favorites: [BOARD, OTHER] } } });
    await readPages(page, 2);
    const rows = await pageRows(page);
    const mark = await markStep(page);
    // The next page key meets 原生我的最愛.
    await page.evaluate(rows => {
      Object.assign(window.__phonePtt.state, { stack: [{ kind: 'fav', rows, cursor: 1, counts: false }], surface: 'boardList' });
    }, [BOARD, OTHER]);
    await releasePtt(page);
    const unexpected = await page.evaluate(() => window.__i18n('localPage_unexpected'));
    await expect.poll(() => endLine(page)).toBe(unexpected);
    await quiet(page);
    expect((await pageRows(page)).slice(0, rows.length)).toEqual(rows);
    expect((await keysSince(page, mark)).filter(key => key !== '\x1b[6~')).toEqual([]);
    await page.locator('[data-key="__refresh"]').tap();
    await readWhole(page);
    expect(await pageRows(page)).toEqual(await allRows(page));
    expect(await guardHits(page)).toEqual([]);
  });

  // PTT is on its main menu though nothing asked it: the reader sees it in nothing.
  for (const refresh of [false, true]) {
    test(`PTT thrown to its main menu behind the page: the page stays${refresh ? ', a refresh reads it again' : ''}, and Back shows the list, usable`, async ({ page }) => {
      await start(page, { world: { home: { favorites: [BOARD, OTHER] } } });
      const list = await listPlace(page);
      await openFromMore(page);
      await pageShown(page);
      await readWhole(page);
      const rows = await pageRows(page);
      await page.evaluate(() => window.__phonePtt.newSession());
      await quiet(page);
      expect(await pageRows(page)).toEqual(rows);
      if (refresh) {
        await page.locator('[data-key="__refresh"]').tap();
        await readWhole(page);
        expect((await pttWhere(page)).surface).toBe('articleList');
      }
      await androidBack(page);
      await expect.poll(() => listPlace(page)).toEqual(list);
      await settled(page);
      await articleListQuiet(page);
      const id = Number(list.top) + 2;
      await tapListCard(page, id);
      await articleShown(page, `${BOARD} ${id}`);
      expect(await framesSeen(page)).not.toContain('ptt');
      expect(await guardHits(page)).toEqual([]);
    });
  }

  // A screen that waits for a key is none a Back sends ← to: this Back is the page's.
  test('PTT waits for a key behind the page: Back shows the list, usable', async ({ page }) => {
    await start(page, { world: { home: { favorites: [BOARD, OTHER] } } });
    const list = await listPlace(page);
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
    await page.evaluate(() => window.__phonePtt.say('  PTT has something to say'));
    await page.waitForFunction(() => window.__app.buf.pageState === 5);
    await quiet(page);
    await androidBack(page);
    await expect(page.locator(PAGE)).toHaveCount(0);
    await expect.poll(() => listPlace(page)).toEqual(list);
    await settled(page);
    await articleListQuiet(page);
    expect(await recordedHints(page)).toEqual([]);
    const id = Number(list.top) + 2;
    await tapListCard(page, id);
    await articleShown(page, `${BOARD} ${id}`);
    expect(await framesSeen(page)).not.toContain('ptt');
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
    await openFromMore(page);
    await pageShown(page);
    await readWhole(page);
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
});
