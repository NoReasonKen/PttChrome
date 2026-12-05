// An article whose author removed its header rows (#77) takes its identity
// from the list row it was opened from and its post time from its AID: the
// App Bar shows that row's title, board and author with the time, and the page
// stack treats it as any other article. The controlled PTT posted article
// `num` at 1790000000 + num hours; the times below are `TZ=Asia/Taipei date`.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { beginArticleTouch, revealArticleDrawer } = require('../helpers/article_gestures');
const { waitRectStable } = require('../helpers/layout');
const { THREAD, FAR_BOARD, bootThreadBoard, listActive, watchScreen, stopWatching, sent, server } = require('../helpers/thread_jump');
const { watchHold, keyCount, sentSince, expectArticleHeld, pullDown } = require('../helpers/article_hold');

const HEADERLESS = FAR_BOARD.map(article => article.num === 600 ? { ...article, headerless: true } : article);
const MAIN = '.main:not([data-stack-layer])';
const bar = page => page.locator('#mobileAppBar').evaluate(el => ({
  title: el.querySelector('.mobileAppBarTitle')?.textContent || '',
  subtitle: el.querySelector('.mobileAppBarSubtitle')?.textContent || '',
  byline: el.querySelector('.mobileAppBarByline')?.textContent || '',
  time: el.querySelector('.mobileAppBarTime')?.textContent || ''
}));
// The App Bar's own title (PTT in English, 批踢踢 in Chinese).
const DEFAULT_TITLE = /^(?:PTT|批踢踢)$/;

const CAROL = { title: 'Re: [Talk] Far topic', subtitle: 'Test', byline: 'carol', time: 'Fri Oct 16 22:13:20 2026' };

async function openFromList(page, author, text) {
  await listActive(page);
  await page.locator(`${MAIN} .listCard[data-list-author="${author}"]`).filter({ hasText: text }).tap();
  await expect.poll(() => page.evaluate(() => window.__app.buf.pageState === 3 && window.__app.commandQueue.idle)).toBe(true);
}

async function backToList(page) {
  await ptt.sendKey(page, 'ArrowLeft');
  await listActive(page);
}

test('an article without a header opened from the easy-reading list shows its list row and post time in the App Bar', async ({ page }) => {
  await bootThreadBoard(page, { open: 600, fromList: true, thread: HEADERLESS });
  await expect.poll(() => bar(page)).toEqual(CAROL);
  await settledOn(page, 600);});

// The article's own AID line gives the time: no post info box.
test('an article without a header that ends with its AID line takes its time from it', async ({ page }) => {
  const thread = FAR_BOARD.map(article => article.num === 600 ? { ...article, headerless: true, url: true } : article);
  await bootThreadBoard(page, { open: 600, fromList: true, thread });
  await expect.poll(() => bar(page)).toEqual(CAROL);
  await settledOn(page, 600);
  expect((await sent(page)).filter(bytes => bytes.includes('Q'))).toEqual([]);
});

test('Back from an article without a header reveals the list it was opened from', async ({ page }) => {
  await bootThreadBoard(page, { open: 600, fromList: true, thread: HEADERLESS });
  await expect.poll(() => bar(page)).toEqual(CAROL);
  await settledOn(page, 600);
  const main = await waitRectStable(page, '.main');
  const contact = await beginArticleTouch(page, { x: 20, y: main.top + 100 });
  await contact.move({ x: 36, y: main.top + 100 });
  await contact.move({ x: page.viewportSize().width - 20, y: main.top + 100 });
  await expect(page.locator('[data-article-exit-underlay]')).toHaveAttribute('data-preview', 'layer');
  await contact.release();
  await listActive(page);
  await expect.poll(() => bar(page)).toMatchObject({ title: 'Test' });
});

test('an article without a header and the next article never show each other\'s identity', async ({ page }) => {
  await bootThreadBoard(page, { open: 600, fromList: true, thread: HEADERLESS });
  await expect.poll(() => bar(page)).toEqual(CAROL);
  await settledOn(page, 600);
  await backToList(page);
  await openFromList(page, 'filler', 'Filler 601');
  await expect.poll(() => bar(page)).toEqual({ title: '[Talk] Filler 601', subtitle: 'Test', byline: 'filler (filler)', time: 'Fri Oct 16 23:13:20 2026 #601' });
  await backToList(page);
  await openFromList(page, 'carol', 'Far topic');
  await expect.poll(() => bar(page)).toEqual(CAROL);
});

const DAN = { title: 'Re: [Talk] Far topic', subtitle: 'Test', byline: 'dan', time: 'Sat Oct 17 08:13:20 2026' };
const withDan = thread => [...thread, { num: 610, author: 'dan', title: 'Re: ' + THREAD, date: '10/21', headerless: true }];

async function nextInThread(page) {
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="]"]').tap();
  await expect(page.locator('.main').first()).toContainText('Body of article 610 by dan');
}

const settledOn = async (page, num) => {
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.headerlessReopen.active)).toBe(true);
  expect(await server(page)).toMatchObject({ surface: 'article', open: num, filter: null });
};

for (const delay of [950, 1350]) {
  test(`opening a headerless article waits for its received list frame for ${delay}ms`, async ({ page }) => {
    const thread = FAR_BOARD.map(article => article.num === 600 ? { ...article, headerless: true, lines: 60 } : article);
    await bootThreadBoard(page, { open: 600, fromList: true, thread, delay: 20 });
    await expect.poll(() => bar(page)).toEqual(CAROL);
    await settledOn(page, 600);
    await backToList(page);
    await expect.poll(() => page.evaluate(() => !window.__app.articleGestures.holdsInput())).toBe(true);
    await page.evaluate(() => {
      const app = window.__app, buf = app.buf;
      const original = buf.notify;
      let delayed = false;
      buf.notify = function(...args) {
        if (delayed) return;
        if (!delayed && app.commandQueue.inFlightKind === 'locate-jump') {
          delayed = true;
          window.__delayedOpenFrame = true;
          window.__releaseOpenFrame = () => { buf.notify = original; original.apply(buf, args); };
          return;
        }
        return original.apply(buf, args);
      };
      window.__openKeysBefore = window.__threadSent.length;
    });
    await ptt.sendKey(page, 'ArrowRight');
    await expect.poll(() => page.evaluate(() => window.__delayedOpenFrame)).toBe(true);
    await page.waitForTimeout(delay); // sleep-ok: keep a received frame pending across the command deadline
    expect(await server(page)).toMatchObject({ surface: 'list', open: 600 });
    expect(await page.evaluate(() => window.__app.commandQueue.inFlightKind)).toBe('locate-jump');
    expect((await sent(page)).slice(await page.evaluate(() => window.__openKeysBefore))).toEqual(['600\r\f']);
    await page.evaluate(() => window.__releaseOpenFrame());
    await expect.poll(() => bar(page)).toEqual(CAROL);
    await settledOn(page, 600);
  });
}

// PTT moves to the next article in the thread without showing a list: the
// first article's row is not the second one's identity, which comes from a
// return to the list out of sight.
test('a next-in-thread move from one article without a header to another shows the second one\'s row', async ({ page }) => {
  await bootThreadBoard(page, { open: 600, fromList: true, thread: withDan(HEADERLESS) });
  await expect.poll(() => bar(page)).toEqual(CAROL);
  await settledOn(page, 600);
  await nextInThread(page);
  await expect.poll(() => bar(page)).toEqual(DAN);
  await settledOn(page, 610);
});

// The reader sees the landed article throughout: never the list on the way.
test('an article without a header reached by a key PTT answers directly takes its row out of sight', async ({ page }) => {
  await bootThreadBoard(page, { open: 600, thread: withDan(FAR_BOARD) });
  await watchScreen(page);
  await nextInThread(page);
  await expect.poll(() => bar(page)).toEqual(DAN);
  await settledOn(page, 610);
  const seen = await stopWatching(page);
  for (const entry of seen) {
    expect(entry.screen.includes('Body of article 600 by') || entry.screen.includes('Body of article 610 by'), JSON.stringify(seen)).toBe(true);
    expect(entry.cards, JSON.stringify(seen)).toBe(false);
  }
  expect(await sent(page)).toEqual([']\f', 'Q', ' \f', '\r\f']);
});

// #193: PTT never shows the post info box. The article stays shown with a
// message and a bug event, nothing more is sent, and pull-to-refresh presents
// the article PTT shows, which reads its identity again.
test('an article without a header whose post info never shows stays held until pull-to-refresh', async ({ page }) => {
  await bootThreadBoard(page, { open: 600, thread: withDan(FAR_BOARD) });
  await watchHold(page);
  await page.evaluate(() => {
    const reply = window.__stubWSSent;
    window.__stubWSSent = data => (data === 'Q' && !window.__answerInfo ? window.__keys.push(data) : reply(data));
  });
  await nextInThread(page);
  await expectArticleHeld(page, { message: ['無法讀取文章資訊，下拉重新整理以重試。', "Could not read the article's details. Pull down to refresh and retry."], source: 'headerlessReopen', text: /Body of article 6[01]0 by/ });
  const before = await keyCount(page);
  await ptt.sendKey(page, 'ArrowDown');
  // The key is answered with the hold's own message, and nothing is sent.
  await expect(page.locator('.ListHint')).toHaveText(/文章操作失敗|The article operation failed/);
  expect(await sentSince(page, before)).toEqual([]);

  await page.evaluate(() => { window.__answerInfo = true; });
  await pullDown(page);
  await expect.poll(() => page.evaluate(() => !window.__app.articleHold.held && window.__app.commandQueue.idle)).toBe(true);
  await expect(page.locator(MAIN)).toContainText('Body of article 610 by');
  await expect.poll(() => page.evaluate(() => window.__app.buf.pageState)).toBe(3);
  // Presented again, the article reads its identity again.
  await expect.poll(() => bar(page)).toEqual(DAN);
  expect(await page.evaluate(() => window.__wentNative)).toBe(false);
});

// Easy reading already runs when the article opens again, and on a link that
// answers within the settle window it reads the next pages before the first
// one settles.
test('a long article without a header opened again from the list takes its row each time', async ({ page }) => {
  const thread = FAR_BOARD.map(article => article.num === 600 ? { ...article, headerless: true, lines: 60 } : article);
  await bootThreadBoard(page, { open: 600, fromList: true, thread, delay: 20 });
  await expect.poll(() => bar(page)).toEqual(CAROL);
  await settledOn(page, 600);
  for (let round = 0; round < 3; round++) {
    await ptt.sendKey(page, 'ArrowLeft');
    // The buffer recognizes the list before its revealed layer hands input
    // back. A hardware key in that interval is still blocked by the exit gate.
    await listActive(page);
    await expect.poll(() => page.evaluate(() => !window.__app.articleGestures.holdsInput())).toBe(true);
    await ptt.sendKey(page, 'ArrowRight');
    await expect.poll(() => bar(page), `round ${round}`).toEqual(CAROL);
    await settledOn(page, 600);
  }
});

// A far same-thread jump lands through the full list (#65): the target's row.
test('a far same-thread jump that lands on an article without a header shows its list row', async ({ page }) => {
  const thread = FAR_BOARD.map(article => article.num === 1150 ? { ...article, headerless: true } : article);
  await bootThreadBoard(page, { open: 600, thread });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="]"]').tap();
  await expect(page.locator('.main').first()).toContainText('Body of article 1150 by dave');
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.threadJump.active)).toBe(true);
  await expect.poll(() => bar(page)).toEqual({ title: 'Re: [Talk] Far topic', subtitle: 'Test', byline: 'dave', time: 'Sun Nov  8 20:13:20 2026' });
});

// Nothing before it was on a board (a notice after login, for example).
test('an article without a header with no board before it keeps the default title', async ({ page }) => {
  await bootThreadBoard(page, { open: 600, thread: HEADERLESS });
  await expect(page.locator('.main').first()).toContainText('Body of article 600 by carol');
  await expect.poll(() => bar(page)).toEqual({ title: expect.stringMatching(DEFAULT_TITLE), subtitle: '', byline: '', time: '' });
});
