// A shown article list changes only when the reader refreshes it (#359,
// CONCEPTS.md "A page changes only when the reader refreshes").
//
// PTT's search results move while the reader looks at them: on a busy board
// a push-count search renumbers its results within seconds, as articles reach
// the push count. A tap on a row whose number moved lands PTT on another
// article; the list says so and keeps every row as it was (it used to merge
// PTT's page by number, mixing two generations of results), and Back from an
// article opened afterwards shows the list where the reader left it. Rows
// read in for scrolling past the loaded range join the rows shown by article,
// not by number: no article twice, none missing.
//
// The results are author-search results of the controlled PTT of
// helpers/thread_jump.js: dave's articles, one in every five of the board.
// PTT renumbers them when fillers become dave's (more results above).
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive, sent } = require('../helpers/thread_jump');
const { installPaintedFrameProbe } = require('../helpers/layout');
const { nextFrames } = require('../helpers/real_input');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const MAIN = '.main:not([data-stack-layer])';
const UNDERLAY = '[data-article-exit-underlay]';
const MISMATCH = '列表已更新：這個位置已經不是剛剛點的文章';
const NEW_ARTICLES = 'New articles';
const ARTICLE_GONE = 'That article is no longer in the list';

// dave's 120 articles: 600, 605, …, 1195, each with a title of its own.
const DAVE = Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  return { num, author: 'dave', title: '[Talk] Dave post ' + num, date: '11/20' };
});

// Every card of the real list, in order.
const cards = page => page.locator(MAIN).evaluate(el => [...el.querySelectorAll('.listCard')].map(card => {
  const text = cls => card.querySelector('.' + cls)?.textContent ?? '';
  return { num: text('listCardNum'), author: text('listCardAuthor'), title: text('listCardTitleText'), push: text('listCardPush'), mark: text('listCardMark') };
}));

// The card at the top of the list's view and its offset from that top.
const topEntry = page => page.locator(`${MAIN} .listBodyView`).evaluate(el => {
  const top = el.getBoundingClientRect().top;
  const card = [...el.querySelectorAll('.listCard')].find(c => c.getBoundingClientRect().bottom > top + 1);
  return { num: card.querySelector('.listCardNum').textContent, offset: Math.round(card.getBoundingClientRect().top - top) };
});

// From now on, every painted frame (helpers/layout.js#installPaintedFrameProbe):
// for each list view shown (the live layer Back reveals and the real list),
// the card at its top and that card's offset from the view's top.
async function sampleListFrames(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    const frames = [];
    window.__listFrames = frames;
    const sample = () => {
      if (window.__listFrames !== frames) return window.__paintedFrame.remove(sample);
      for (const view of document.querySelectorAll('.listBodyView')) {
        const r = view.getBoundingClientRect();
        const top = [...view.querySelectorAll('.listCard')].find(c => c.getBoundingClientRect().bottom > r.top + 1);
        if (r.height > 0 && top)
          frames.push({ num: top.querySelector('.listCardNum').textContent, offset: Math.round(top.getBoundingClientRect().top - r.top) });
      }
    };
    window.__paintedFrame.add(sample);
  });
}
const listFrames = page => page.evaluate(() => {
  const frames = window.__listFrames;
  window.__listFrames = null;
  return frames;
});

const cardOf = (page, num) => page.locator(`${MAIN} .listCard`).filter({ has: page.locator('.listCardNum', { hasText: new RegExp(`^${num}$`) }) });

// dave's results, from his last article, read in until the list rests.
async function bootResults(page) {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, thread: DAVE });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="author"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await listActive(page);
  await expect(cardOf(page, 120)).toHaveCount(1);
  await listActive(page);
}

// PTT now also lists the fillers `nums` as dave's: every result after them
// moves down by their count.
const renumber = (page, nums) => page.evaluate(nums => {
  for (const num of nums) window.__threadServer.articles[num - 1].author = 'dave';
}, nums);

async function back(page) {
  await ptt.sendKey(page, 'ArrowLeft');
  await expect(page.locator(UNDERLAY)).toHaveCount(0, { timeout: 10000 });
  await listActive(page);
  await expect.poll(() => page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(false);
}

test('a tap on a renumbered result opens the tapped article, and Back shows the list as it was left', async ({ page }) => {
  await bootResults(page);
  // Result 118 (article 1185) is on screen, near the bottom.
  await cardOf(page, 118).scrollIntoViewIfNeeded();
  await listActive(page);
  const before = { cards: await cards(page), top: await topEntry(page) };
  expect(before.cards.find(c => c.num === '118')?.title).toContain('Dave post 1185');
  // Four fillers just above it become results: PTT's 118th result is now
  // filler 1181, and every result from there on moved down by four.
  await renumber(page, [1181, 1182, 1183, 1184]);
  await recordHints(page);
  const sentBefore = (await sent(page)).length;
  await cardOf(page, 118).tap({ scroll: 'none' });
  // The tapped article opens, found by its row, not by its number.
  await expect.poll(() => page.locator(MAIN).first().innerText()).toContain('Body of article 1185 by dave');
  expect(await page.evaluate(() => window.__threadServer.state.open.title)).toBe('[Talk] Dave post 1185');
  expect(await recordedHints(page)).not.toContain(MISMATCH);
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle)).toBe(true);
  // From PTT's 118th result, number jumps look for the row (it is the 122nd
  // now); the cursor goes there, then Enter, the only one sent.
  const keys = (await sent(page)).slice(sentBefore);
  expect(keys[0]).toBe('118\r\f');
  expect(keys.slice(-2)).toEqual(['122\r\f', '\r']);
  expect(keys.slice(0, -1).every(k => /^\d+\r\f$/.test(k))).toBe(true);
  // Back reveals the list as the reader left it, on every frame, with the
  // tapped card still selected: only its read mark changes.
  await sampleListFrames(page);
  await back(page);
  await nextFrames(page);
  const frames = await listFrames(page);
  expect(frames.length).toBeGreaterThan(0);
  for (const frame of frames) expect(frame).toEqual(before.top);
  expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(118);
  const unread = c => (c.num === '118' ? { ...c, mark: '' } : c);
  expect((await cards(page)).map(unread)).toEqual(before.cards.map(unread));
  expect(await topEntry(page)).toEqual(before.top);
});

test('a tap on a result that did not move sends a number jump and Enter, no more', async ({ page }) => {
  await bootResults(page);
  await cardOf(page, 118).scrollIntoViewIfNeeded();
  await listActive(page);
  const sentBefore = (await sent(page)).length;
  await cardOf(page, 118).tap({ scroll: 'none' });
  await expect.poll(() => page.locator(MAIN).first().innerText()).toContain('Body of article 1185 by dave');
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle)).toBe(true);
  expect((await sent(page)).slice(sentBefore)).toEqual(['118\r\f', '\r']);
});

test('a tap on a result PTT no longer lists says so and opens nothing', async ({ page }) => {
  await bootResults(page);
  await cardOf(page, 118).scrollIntoViewIfNeeded();
  await listActive(page);
  const before = { cards: await cards(page), top: await topEntry(page) };
  // Article 1185 leaves dave's results: every result after it moves up by one.
  await page.evaluate(() => { window.__threadServer.articles[1184].author = 'erin'; });
  await recordHints(page);
  const sentBefore = (await sent(page)).length;
  await cardOf(page, 118).tap({ scroll: 'none' });
  await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
  await listActive(page);
  expect(await page.evaluate(() => window.__threadServer.state.surface)).toBe('list');
  // Only number jumps looked for the row: no Enter went out.
  const keys = (await sent(page)).slice(sentBefore).join('').replace(/\f/g, '');
  expect(keys).toMatch(/^(\d+\r)+$/);
  expect(await cards(page)).toEqual(before.cards);
  expect(await topEntry(page)).toEqual(before.top);
  expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(118);
});

test('scrolling up past the rows loaded on renumbered results shows every result once, in order', async ({ page }) => {
  await bootResults(page);
  const loaded = await cards(page);
  const lowest = Math.min(...loaded.map(c => Number(c.num)));
  expect(lowest).toBeGreaterThan(1);
  // Four fillers above every result become results: each result moves down by four.
  await renumber(page, [1, 2, 3, 4]);
  await recordHints(page);
  const view = page.locator(`${MAIN} .listBodyView`);
  for (let i = 0; i < 40 && !(await cards(page)).some(c => c.num === '1'); i++) {
    await view.evaluate(el => { el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight); });
    await listActive(page);
  }
  await listActive(page);
  const now = await cards(page);
  const titles = now.map(c => c.title);
  // No article twice, none of dave's 120 missing, in the board's order, and
  // numbered 1-120 as the list was when it was loaded.
  expect(new Set(titles).size).toBe(titles.length);
  expect(titles).toEqual(DAVE.map(a => '□ ' + a.title));
  expect(now.map(c => c.num)).toEqual(DAVE.map((_, i) => String(i + 1)));
  // The results held back are new results: search results tell of none.
  expect(await recordedHints(page)).not.toContain(NEW_ARTICLES);
});

test('scrolling down past the rows loaded on renumbered results shows every result once, in order', async ({ page }) => {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, thread: DAVE });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="author"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await listActive(page);
  // A jump to the first result: the first results, with the rows below them
  // still to read in.
  await ptt.sendKey(page, '1');
  await page.locator('[data-list-input]').fill('1');
  await page.locator('[data-list-input]').press('Enter');
  await expect(cardOf(page, 1)).toHaveCount(1);
  await listActive(page);
  const loaded = await cards(page);
  expect(loaded.some(c => c.num === '120')).toBe(false);
  // Four fillers between the first results become results: each result after
  // them moves down by four.
  await renumber(page, [606, 607, 608, 609]);
  const view = page.locator(`${MAIN} .listBodyView`);
  for (let i = 0; i < 40 && !(await cards(page)).some(c => c.num === '120'); i++) {
    await view.evaluate(el => { el.scrollTop += el.clientHeight; });
    await listActive(page);
  }
  await listActive(page);
  const titles = (await cards(page)).map(c => c.title);
  expect(new Set(titles).size).toBe(titles.length);
  expect(titles).toEqual(DAVE.map(a => '□ ' + a.title));
});

// The full board list, with PTT listing `title` as a new article at `at`:
// every article from there on moves down by one.
const insertArticle = (page, at, title) => page.evaluate(({ at, title }) => {
  const articles = window.__threadServer.articles;
  articles.splice(at - 1, 0, { num: at, author: 'newbie', title, date: '10/02' });
  articles.forEach((article, i) => { article.num = i + 1; });
}, { at, title });

test('Back from an article with no live layer of the list shows it read and keeps every other row', async ({ page }) => {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true });
  await back(page);
  await expect(cardOf(page, 1190)).toHaveCount(1);
  // A list with no page to keep keeps no live layer: Back lands on PTT's list.
  await page.evaluate(() => { window.__app.listSession.listPage = () => null; });
  const before = await cards(page);
  expect(before.find(c => c.num === '1190')?.mark).toBe('+');
  await cardOf(page, 1190).tap();
  await expect.poll(() => page.locator(MAIN).first().innerText()).toContain('Body of article 1190 by');
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle)).toBe(true);
  // PTT's list changes while the article is read: the list does not take it.
  await page.evaluate(() => { window.__threadServer.articles[1188].title = '[Talk] Edited while reading'; });
  await ptt.sendKey(page, 'ArrowLeft');
  await expect(page.locator(UNDERLAY)).toHaveCount(0, { timeout: 10000 });
  await listActive(page);
  await expect.poll(async () => (await cards(page)).find(c => c.num === '1190')?.mark).toBe('');
  const after = await cards(page);
  expect(after.map(c => (c.num === '1190' ? { ...c, mark: '+' } : c))).toEqual(before);
});

// The full board list, with article `num` deleted: every article after it
// moves up by one.
const deleteArticle = (page, num) => page.evaluate(num => {
  const articles = window.__threadServer.articles;
  articles.splice(num - 1, 1);
  articles.forEach((article, i) => { article.num = i + 1; });
}, num);

test('a tap on a row of the full list that PTT renumbered opens the tapped article', async ({ page }) => {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true });
  await back(page);
  await expect(cardOf(page, 1190)).toHaveCount(1);
  const before = await cards(page);
  // PTT deletes article 1185: its 1190th article is now Filler 1191.
  await deleteArticle(page, 1185);
  await cardOf(page, 1190).tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.surface)).toBe('article');
  expect(await page.evaluate(() => window.__threadServer.state.open.title)).toBe('[Talk] Filler 1190');
  await expect.poll(() => page.locator(MAIN).first().innerText()).toContain('Body of article 1189 by filler');
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle)).toBe(true);
  await back(page);
  expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(1190);
  const unread = c => (c.num === '1190' ? { ...c, mark: '' } : c);
  expect((await cards(page)).map(unread)).toEqual(before.map(unread));
});

test('scrolling up past an article PTT now lists among the rows shown tells of new articles once and shows none of them', async ({ page }) => {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true });
  await back(page);
  const loaded = await cards(page);
  const lowest = Math.min(...loaded.map(c => Number(c.num)));
  await insertArticle(page, lowest + 5, '[Talk] Brand new');
  await recordHints(page);
  const view = page.locator(`${MAIN} .listBodyView`);
  for (let i = 0; i < 10 && Math.min(...(await cards(page)).map(c => Number(c.num))) >= lowest; i++) {
    await view.evaluate(el => { el.scrollTop = 0; });
    await listActive(page);
  }
  await expect.poll(() => recordedHints(page)).toContain(NEW_ARTICLES);
  const titles = (await cards(page)).map(c => c.title);
  expect(titles).not.toContain('□ [Talk] Brand new');
  expect(new Set(titles).size).toBe(titles.length);
  // Once per list.
  for (let i = 0; i < 3; i++) {
    await view.evaluate(el => { el.scrollTop = 0; });
    await listActive(page);
  }
  expect((await recordedHints(page)).filter(h => h === NEW_ARTICLES)).toHaveLength(1);
});
