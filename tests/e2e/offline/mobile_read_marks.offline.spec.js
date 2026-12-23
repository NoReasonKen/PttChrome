// Read marks of the easy-reading article list on the phone. The reader opens
// an article from the list, reads on with the next-article card (the pull past
// the article's end offers it), and presses Back. Every article read that way
// shows read on the list the Back reveals, right as it is revealed and after
// PTT has caught up behind it; no row the reader did not read shows read.
//
// The app marks the row of the article read, never a guess from the article
// header: PTT's title edit (bbs.c edit_title) changes only the list's title,
// not the title in the article's header; an article PTT deleted leaves its
// number to the rows after it; a deleted and posted again article is a new
// article at the end of the results.
//
// The controlled PTT of helpers/thread_jump.js. Its list is the board 'Test':
// the full list of 300 articles, or dave's author-search results, one article
// in every five of a 1200-article board, result 100 being article 1095.
// PTT marks an article read when it is opened (bbs.c read_post calls
// brc_addlist).
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive } = require('../helpers/thread_jump');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { holdBackReply, heldBack } = require('../helpers/stack_routes');
const { touchDrag } = require('../helpers/real_input');
const { waitRectStable } = require('../helpers/layout');

const MAIN = '.main:not([data-stack-layer])';
const LAYER = '[data-stack-layer="articleList"]:not([data-stack-parked])';
const UNDERLAY = '[data-article-exit-underlay]';

const card = page => page.locator('#nextArticleCard');
const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active)).toBe(true);
const cardOf = (page, num) => page.locator(`${MAIN} .listCard`).filter({ has: page.locator('.listCardNum', { hasText: new RegExp(`^\\s*${num}$`) }) });

// The read mark of every card of the list in `root`, by the number it shows.
const marks = (page, root = MAIN) => page.locator(root).evaluate(el => Object.fromEntries(
  [...el.querySelectorAll('.listCard')].map(c => [c.querySelector('.listCardNum')?.textContent.trim(), c.querySelector('.listCardMark')?.textContent ?? ''])));

// dave's results: result r is article 595 + 5r; `changes` per article number.
const dave = (changes = {}) => Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  return { num, author: 'dave', title: '[Talk] Dave post ' + num, date: '11/20', ...changes[num] };
});
const result = num => (num - 595) / 5;
const body = (num, author = 'dave') => `Body of article ${num} by ${author}`;

async function bootResults(page, thread) {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, nextArticle: true, thread });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="author"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await listActive(page);
  await expect(cardOf(page, 120)).toHaveCount(1);
  await listActive(page);
}

async function bootFullList(page, thread) {
  await bootThreadBoard(page, { open: 100, size: 300, fromList: true, stayOnList: true, nextArticle: true, thread });
}

// PTT's rows change while the reader's list is shown.
const joinAbove = (page, nums) => page.evaluate(nums => {
  for (const num of nums) window.__threadServer.articles[num - 1].author = 'dave';
}, nums);
const deleteArticle = (page, num) => page.evaluate(num => {
  const { articles } = window.__threadServer;
  articles.splice(articles.findIndex(a => a.num === num), 1);
}, num);
const postAgain = (page, article) => page.evaluate(article => window.__threadServer.articles.push(article), article);

// A tap on the row opens its article; the next-article card then offers `next`.
async function openFromList(page, shown, article, next, author) {
  await cardOf(page, shown).scrollIntoViewIfNeeded();
  await listActive(page);
  await idle(page);
  await cardOf(page, shown).tap({ scroll: 'none' });
  await expect.poll(() => page.locator(MAIN).first().innerText()).toContain(body(article, author));
  await idle(page);
  if (next) await expect(card(page)).toContainText(next);
}

// The card's open: the article that opens, and the card of the one after it.
async function readOn(page, article, next, author) {
  await expect(card(page)).toBeVisible();
  await card(page).tap();
  await expect.poll(() => page.locator(MAIN).first().innerText()).toContain(body(article, author));
  await idle(page);
  if (next) await expect(card(page)).toContainText(next);
}

// Back with PTT's reply held: the list's live layer shows first, then PTT has
// caught up behind it and the real list takes over. Returns the marks of both.
async function backToList(page) {
  const release = await holdBackReply(page);
  await ptt.sendKey(page, 'ArrowLeft');
  await heldBack(page);
  await expect(page.locator(LAYER)).toBeVisible();
  const revealed = await marks(page, LAYER);
  await release();
  await expect(page.locator(UNDERLAY)).toHaveCount(0, { timeout: 10000 });
  await listActive(page);
  await expect.poll(() => page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(false);
  return { revealed, caughtUp: await marks(page) };
}

// The marks as they were, except `read` rows, which show read (no mark).
const expectedMarks = (before, read) => Object.fromEntries(Object.entries(before).map(([num, mark]) => [num, read.includes(Number(num)) ? '' : mark]));

// Both lists show the rows they have; each row of them is as expected.
async function expectReadMarks(page, before, read, backed) {
  const want = expectedMarks(before, read);
  for (const [when, got] of [['as Back reveals the list', backed.revealed], ['after PTT caught up', backed.caughtUp]]) {
    const shown = Object.keys(got).filter(num => num in want);
    expect(shown.length, when).toBeGreaterThan(0);
    expect.soft(Object.fromEntries(shown.map(num => [num, got[num]])), when).toEqual(Object.fromEntries(shown.map(num => [num, want[num]])));
  }
}

test.describe('read marks of the article list after the next-article card', () => {
  test('three articles read on, the second retitled on PTT: every opened row reads, no other does', async ({ page }) => {
    // Article 101's list title lacks a word its header has.
    await bootFullList(page, [{ num: 101, author: 'filler', title: '[Talk] Filler 101', headerTitle: '[Talk] Filler old 101', date: '10/01' }]);
    const before = await marks(page);
    expect(before['100']).toBe('+');
    await openFromList(page, 100, 100, 'Filler 101', 'filler');
    await readOn(page, 101, 'Filler 102', 'filler');
    await readOn(page, 102, 'Filler 103', 'filler');
    await expectReadMarks(page, before, [100, 101, 102], await backToList(page));
  });

  test('the same in author results that gained articles above meanwhile, which PTT renumbered', async ({ page }) => {
    await bootResults(page, dave({ 1100: { headerTitle: '[Talk] Dave old post 1100' } }));
    const before = await marks(page);
    await cardOf(page, result(1095)).scrollIntoViewIfNeeded();
    // Three fillers became dave's above the rows read: results 100-102 are now 103-105.
    await joinAbove(page, [1001, 1002, 1003]);
    await openFromList(page, 100, 1095, 'Dave post 1100');
    await readOn(page, 1100, 'Dave post 1105');
    await readOn(page, 1105, 'Dave post 1110');
    await expectReadMarks(page, before, [100, 101, 102], await backToList(page));
  });

  test('the next row deleted on PTT, a later row of its author and title kept: the card skips it, and the gone row is not shown read', async ({ page }) => {
    // Result 106 (article 1125) has the author and title of result 104 (1115).
    await bootResults(page, dave({ 1125: { title: '[Talk] Dave post 1115' } }));
    const before = await marks(page);
    await openFromList(page, 103, 1110, 'Dave post 1115');
    await deleteArticle(page, 1115);
    // Article 1120 follows the gone row, not its namesake 1125.
    await readOn(page, 1120, 'Dave post 1115');
    await expectReadMarks(page, before, [103, 105], await backToList(page));
  });

  test('a retitled article whose header title is another post of its author: only the article opened reads', async ({ page }) => {
    // Result 101 (1100) has the header title of result 111 (1150), dave's too.
    await bootResults(page, dave({ 1100: { headerTitle: '[Talk] Dave post 1150' } }));
    const before = await marks(page);
    await openFromList(page, 100, 1095, 'Dave post 1100');
    await readOn(page, 1100, 'Dave post 1105');
    await expectReadMarks(page, before, [100, 101], await backToList(page));
  });

  test('the next row deleted and posted again at the end of the results: the card skips it, opens no repost, and the row stays unread', async ({ page }) => {
    await bootResults(page, dave());
    const before = await marks(page);
    await openFromList(page, 100, 1095, 'Dave post 1100');
    await deleteArticle(page, 1100);
    await postAgain(page, { num: 1300, author: 'dave', title: '[Talk] Dave post 1100', date: '11/20' });
    await readOn(page, 1105, 'Dave post 1110');
    await expectReadMarks(page, before, [100, 102], await backToList(page));
  });

  test.describe('two adjacent articles of one author, date and title, one deleted since the list was drawn', () => {
    // Results 101 and 102 (articles 1100 and 1105) are twins; 1100 is deleted.
    const twins = { 1105: { title: '[Talk] Dave post 1100' } };

    test('the next article opens the one left, and neither row reads', async ({ page }) => {
      await bootResults(page, dave(twins));
      const before = await marks(page);
      await openFromList(page, 100, 1095, 'Dave post 1100');
      await deleteArticle(page, 1100);
      // Result 102 may be the article just read: the card offers the row after both.
      await readOn(page, 1105, 'Dave post 1110');
      await expectReadMarks(page, before, [100], await backToList(page));
    });

    for (const shown of [101, 102]) {
      test(`a tap on result ${shown} opens the one left, and neither row reads`, async ({ page }) => {
        await bootResults(page, dave(twins));
        const before = await marks(page);
        await cardOf(page, shown).scrollIntoViewIfNeeded();
        await deleteArticle(page, 1100);
        await openFromList(page, shown, 1105);
        await expectReadMarks(page, before, [], await backToList(page));
      });
    }
  });

  test('after the retitled articles were read on, a pull to refresh shows PTT\'s own marks', async ({ page }) => {
    await bootFullList(page, [{ num: 101, author: 'filler', title: '[Talk] Filler 101', headerTitle: '[Talk] Filler old 101', date: '10/01' }]);
    await ptt.applyPrefs(page, { refreshMinIntervalSec: 0 });
    await openFromList(page, 100, 100, 'Filler 101', 'filler');
    await readOn(page, 101, 'Filler 102', 'filler');
    await readOn(page, 102, 'Filler 103', 'filler');
    await backToList(page);
    // The list read in up to its first row, then the pull down from it: a pull
    // higher up only reads in older rows.
    await expect.poll(async () => {
      await page.locator(`${MAIN} .listBodyView`).evaluate(el => { el.scrollTop = 0; });
      await listActive(page);
      return page.evaluate(() => ({ top: window.__app.listSession._edgeUp && window.__app.screenRefresh.topShown(),
        at: Math.round(document.querySelector('.main:not([data-stack-layer]) .listBodyView').scrollTop) }));
    }, { timeout: 20000 }).toEqual({ top: true, at: 0 });
    expect(Object.keys(await marks(page))[0]).toBe('1');
    await idle(page);
    const view = await waitRectStable(page, `${MAIN} .listBodyView`);
    const sent = await page.evaluate(() => window.__threadSent.length);
    await touchDrag(page, { x: view.left + view.width / 2, y: view.top + 40 }, { x: view.left + view.width / 2, y: view.top + 300 });
    // The refresh goes through the board's list again (s<board>).
    await expect.poll(() => page.evaluate(sent => window.__threadSent.slice(sent).join(''), sent)).toContain('Test\r');
    await idle(page);
    await listActive(page);
    // The rows around the ones read, on PTT's page as it is now.
    await expect.poll(async () => {
      await page.locator(`${MAIN} .listBodyView`).evaluate(el => { el.scrollTop = el.scrollHeight; });
      await listActive(page);
      return Object.keys(await marks(page));
    }, { timeout: 20000 }).toContain('103');
    // PTT's own marks: the articles it opened read, every other unread.
    const pttMarks = () => page.evaluate(() => Object.fromEntries(window.__threadServer.articles.map(a => [String(a.num), a.mark === '+' || a.mark == null ? '+' : ''])));
    expect((await pttMarks())['101']).toBe('');
    await expect.poll(async () => {
      const own = await pttMarks();
      return Object.entries(await marks(page)).filter(([num, mark]) => own[num] !== mark);
    }).toEqual([]);
  });
});
