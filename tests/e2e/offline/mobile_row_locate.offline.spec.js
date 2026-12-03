// Row locating (#357, src/js/page_route.js PageRoute.locate): PTT's cursor is
// brought to the article a shown row stands for, by the row's identity, even
// after PTT renumbered its list. The shown list does not change meanwhile.
//
// The controlled PTT of helpers/thread_jump.js: dave's author-search results
// (one article in every five of the board) and the board's full list. PTT
// renumbers the results when fillers become dave's (more results above).
const { test, expect } = require('@playwright/test');
const { bootThreadBoard, listActive } = require('../helpers/thread_jump');
const { revealArticleDrawer } = require('../helpers/article_gestures');

const MAIN = '.main:not([data-stack-layer])';

// dave's 120 articles: 600, 605, …, 1195, each with a title of its own.
const DAVE = Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  return { num, author: 'dave', title: '[Talk] Dave post ' + num, date: '11/20' };
});

const cards = page => page.locator(MAIN).evaluate(el => [...el.querySelectorAll('.listCard')].map(card => card.textContent));

async function bootResults(page) {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, thread: DAVE });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="author"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await listActive(page);
  await idle(page);
}

const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle)).toBe(true);

// Locates the row PTT drew for article `articleNum` as its `index`th entry,
// with the article code `code` if given, and returns how it ended and the
// keys it sent.
const locate = (page, { list, articleNum, index, lastNum, code }) => page.evaluate(async ({ list, articleNum, index, lastNum, code }) => {
  const { rowIdentity } = await import('/src/js/row_identity.js');
  const server = window.__threadServer;
  const row = { ...rowIdentity(server.row(server.articles[articleNum - 1], index)), ...(code && { code }) };
  const from = window.__threadSent.length;
  const ended = await new Promise(resolve => {
    if (!window.__app.pageRoute.locate({ board: 'Test', list, row, lastNum }, resolve)) resolve({ started: false });
  });
  return { ended, sent: window.__threadSent.slice(from).join(''), cursor: server.state.cursor, surface: server.state.surface };
}, { list, articleNum, index, lastNum, code });

test('a result renumbered since its row was drawn is found under its new number, the shown list kept', async ({ page }) => {
  await bootResults(page);
  const before = await cards(page);
  // Article 1185 was result 118. Four fillers just above it become results:
  // it is result 122 now, on PTT's next page.
  const text = await page.evaluate(() => window.__threadServer.row(window.__threadServer.articles[1184], 118));
  await page.evaluate(() => { for (const num of [1181, 1182, 1183, 1184]) window.__threadServer.articles[num - 1].author = 'dave'; });
  const { ended, sent, cursor, surface } = await locate(page, { list: 'results', articleNum: 1185, index: 118, lastNum: 118 });
  expect(text).toContain('Dave post 1185');
  expect(ended).toEqual({ arrived: true, num: 122, pinned: false, acted: null });
  expect(cursor).toBe(122);
  expect(surface).toBe('list');
  // Never # (refused in the results) and never ← (leaves them).
  expect(sent).not.toContain('#');
  expect(sent).not.toContain('\x1b[D');
  await idle(page);
  expect(await cards(page)).toEqual(before);
});

test('a deleted article is gone: no page near its number shows it', async ({ page }) => {
  await bootResults(page);
  // Article 1185 stops being dave's (deleted from his results).
  await page.evaluate(() => { window.__threadServer.articles[1184].author = 'gone'; });
  const { ended, surface } = await locate(page, { list: 'results', articleNum: 1185, index: 118, lastNum: 118 });
  expect(ended).toEqual({ arrived: false, reason: 'gone', stoppedAt: 'scan' });
  expect(surface).toBe('list');
});

test('the full list goes by the article code', async ({ page }) => {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, stayOnList: true, thread: DAVE });
  await idle(page);
  const code = await page.evaluate(() => window.__threadServer.aidOf(window.__threadServer.articles[899]));
  const { ended, sent, cursor } = await locate(page, { list: 'full', articleNum: 900, index: 900, lastNum: 880, code });
  expect(ended).toEqual({ arrived: true, num: 900, pinned: false, acted: null });
  expect(sent).toContain('#' + code + '\r');
  expect(cursor).toBe(900);
});

test('a code PTT does not find is gone, and its box is closed', async ({ page }) => {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, stayOnList: true, thread: DAVE });
  await idle(page);
  const code = await page.evaluate(() => window.__threadServer.aidOf({ num: 5000 }));
  const { ended, sent, surface } = await locate(page, { list: 'full', articleNum: 900, index: 900, lastNum: 900, code });
  expect(ended).toEqual({ arrived: false, reason: 'gone', stoppedAt: 'article-code' });
  expect(sent).toContain('#' + code + '\r');
  expect(surface).toBe('list');
  await listActive(page);
});
