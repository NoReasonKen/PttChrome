// Twin articles (src/js/twin_rows.js): two articles of one list share their
// author, date and title, such as an accidental double post. A tap on either
// opens the tapped one, told apart from its twin by the articles around it in
// the list the reader saw, even after PTT renumbered its search results; only
// when nothing tells them apart does the list say so and open nothing.
//
// The results are author-search results of the controlled PTT of
// helpers/thread_jump.js: dave's articles, one in every five of the board,
// results 1-120 for articles 600, 605, …, 1195. PTT renumbers them when
// fillers become dave's (more results above).
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive, sent } = require('../helpers/thread_jump');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const MAIN = '.main:not([data-stack-layer])';
const UNDERLAY = '[data-article-exit-underlay]';
const TWINS_NOTICE = "Two articles have the same author and title; can't tell which one this is";
const NOT_LOCATED = "Couldn't find this article in PTT's list right now. Pull down to refresh to retry";

// dave's 120 articles, each with a title of its own except the `twins`,
// which repeat the title of the first of them.
const dave = twins => Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  const title = '[Talk] Dave post ' + (twins.includes(num) ? twins[0] : num);
  return { num, author: 'dave', title, date: '11/20' };
});

const cards = page => page.locator(MAIN).evaluate(el => [...el.querySelectorAll('.listCard')].map(card => {
  const text = cls => card.querySelector('.' + cls)?.textContent ?? '';
  return { num: text('listCardNum'), author: text('listCardAuthor'), title: text('listCardTitleText'), mark: text('listCardMark') };
}));
const cardOf = (page, num) => page.locator(`${MAIN} .listCard`).filter({ has: page.locator('.listCardNum', { hasText: new RegExp(`^${num}$`) }) });
// The keys the open of result `shown` sent since `from`: from its first number
// jump on, a repaint (\f) the locate's first step asks for aside. A read of
// the rows above that the list started as the card scrolled into view may
// still go out before it.
const openKeys = (keys, from, shown) => {
  const sinceTap = keys.slice(from).filter(k => k !== '\f');
  return sinceTap.slice(sinceTap.indexOf(shown + '\r\f'));
};
const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle)).toBe(true);

async function bootResults(page, twins) {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, thread: dave(twins) });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="author"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await listActive(page);
  await expect(cardOf(page, 120)).toHaveCount(1);
  await listActive(page);
}

// Fillers `nums` become dave's, as articles reaching a push-count search's
// threshold join its results: every result after them moves down.
const join = (page, nums) => page.evaluate(nums => {
  for (const num of nums) window.__threadServer.articles[num - 1].author = 'dave';
}, nums);

async function back(page) {
  await ptt.sendKey(page, 'ArrowLeft');
  await expect(page.locator(UNDERLAY)).toHaveCount(0, { timeout: 10000 });
  await listActive(page);
  await expect.poll(() => page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(false);
}

// Taps result `shown` and expects article `article` to open, then Back shows
// the list as the reader left it, the tapped card selected. Returns the keys
// the tap sent.
async function tapOpens(page, shown, article) {
  await cardOf(page, shown).scrollIntoViewIfNeeded();
  await listActive(page);
  await idle(page);
  const before = await cards(page);
  await recordHints(page);
  const from = (await sent(page)).length;
  await cardOf(page, shown).tap({ scroll: 'none' });
  await expect.poll(() => page.locator(MAIN).first().innerText()).toContain(`Body of article ${article} by dave`);
  await idle(page);
  const keys = openKeys(await sent(page), from, shown);
  // One Enter, the last key: nothing opened before the tapped article.
  expect(keys.filter(k => k === '\r')).toEqual(['\r']);
  expect(await recordedHints(page)).not.toContain(TWINS_NOTICE);
  expect(await recordedHints(page)).not.toContain(NOT_LOCATED);
  await back(page);
  expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(shown);
  const unread = c => (c.num === String(shown) ? { ...c, mark: '' } : c);
  expect((await cards(page)).map(unread)).toEqual(before.map(unread));
  return keys;
}

test('a tap on either of two twin articles opens the tapped one, and Back shows the list', async ({ page }) => {
  // Results 102 and 107 (articles 1105 and 1130) share author, date and title.
  await bootResults(page, [1105, 1130]);
  const titles = (await cards(page)).filter(c => c.num === '102' || c.num === '107').map(c => c.title);
  expect(titles[0]).toBe(titles[1]);
  expect(await tapOpens(page, 107, 1130)).toEqual(['107\r\f', '\r']);
  expect(await tapOpens(page, 102, 1105)).toEqual(['102\r\f', '\r']);
});

test('a tap on a twin whose number now holds the other twin opens the tapped one', async ({ page }) => {
  await bootResults(page, [1105, 1130]);
  // Five articles joined above the first twin and one between the twins:
  // PTT's result 107 is now the first twin (1105), the tapped 1130 is 113.
  await join(page, [1099, 1101, 1102, 1103, 1104, 1111]);
  const keys = await tapOpens(page, 107, 1130);
  expect(keys).toEqual(['107\r\f', '113\r\f', '\r']);
});

test('a tap on a twin pushed to the next PTT page skips the other twin and opens the tapped one', async ({ page }) => {
  // Results 111 and 118 (articles 1150 and 1185) on one PTT page of 20.
  await bootResults(page, [1150, 1185]);
  // Four articles joined between the twins: the tapped 1185 is result 122,
  // on PTT's next page; PTT's page at 118 shows only the other twin.
  await join(page, [1151, 1152, 1153, 1154]);
  const keys = await tapOpens(page, 118, 1185);
  // The other twin is not opened: the scan goes on to the next page (the
  // higher numbers first in results) and the cursor goes to the tapped one.
  expect(keys).toEqual(['118\r\f', '138\r\f', '122\r\f', '\r']);
});

test('twin articles nothing tells apart open nothing, and the list says so', async ({ page }) => {
  // Results 101 and 102 (articles 1100 and 1105), next to each other.
  await bootResults(page, [1100, 1105]);
  await cardOf(page, 102).scrollIntoViewIfNeeded();
  await listActive(page);
  const before = await cards(page);
  // A third twin joins right after them: PTT shows three, the list two.
  await page.evaluate(() => Object.assign(window.__threadServer.articles[1105], { author: 'dave', title: '[Talk] Dave post 1100', date: '11/20' }));
  await recordHints(page);
  const from = (await sent(page)).length;
  await cardOf(page, 102).tap({ scroll: 'none' });
  await expect.poll(() => recordedHints(page)).toContain(TWINS_NOTICE);
  await listActive(page);
  expect(await page.evaluate(() => window.__threadServer.state.surface)).toBe('list');
  // Only the number jump went out: no Enter.
  expect(openKeys(await sent(page), from, 102)).toEqual(['102\r\f']);
  expect((await sent(page)).slice(from)).not.toContain('\r');
  expect(await cards(page)).toEqual(before);
  expect(await page.evaluate(() => window.__app.listSession._selectedNum)).toBe(102);
});
