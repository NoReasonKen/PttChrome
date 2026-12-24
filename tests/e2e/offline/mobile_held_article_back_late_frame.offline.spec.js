// PTT redraws while the article a Back leaves slides away (#433,
// docs/next-article.md "Back during the open"). The app looks for the row to
// open with a jump, and asks PTT to draw the screen again when no answer has
// come for a moment (command_queue.js, the probe): on a slow line both answers
// arrive, one after the other. The first ends the open the reader left; the
// second may arrive just as the slide ends, when the app reads which list PTT
// shows. PTT is on the list the reader came from all along, so the list takes
// over, PTT is asked for no page and no "PTT did not follow" message shows.
//
// The controlled PTT of helpers/thread_jump.js, its answers held back. The late
// answer is delivered in the task that ends the slide, before the app reads
// PTT's screen: the screen's new rows are written and not drawn yet.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive, sent } = require('../helpers/thread_jump');
const { revealArticleDrawer, beginArticleTouch } = require('../helpers/article_gestures');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { startTrace, attachTrace } = require('../helpers/debug_trace');

const MAIN = '.main:not([data-stack-layer])';
const NOT_FOLLOWED = /PTT 沒有跟著|PTT did not follow/;
const card = page => page.locator('#nextArticleCard');

const DAVE = Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  return { num, author: 'dave', title: '[Talk] Dave post ' + num, date: '11/20' };
});
// `row`: the row the reader opened the article from; `state`: PTT's list.
const LISTS = {
  'the full list': {
    async read(page) {
      await bootThreadBoard(page, { open: 600, fromList: true, nextArticle: true });
      await expect(card(page)).toContainText('[Talk] Filler 601');
    },
    row: '[Talk] Far topic',
    state: { surface: 'list', byAuthor: null }
  },
  // Search results have no page address: a list the app wrongly takes PTT to
  // have left cannot be brought back, and the reader sees the message.
  'author search results': {
    async read(page) {
      await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, nextArticle: true, thread: DAVE });
      await revealArticleDrawer(page);
      await page.locator('[data-article-shortcut="author"]').tap();
      await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
      await listActive(page);
      await ptt.sendKey(page, 'ArrowUp');
      await ptt.sendKey(page, 'ArrowUp');
      await ptt.sendKey(page, 'Enter');
      await expect(card(page)).toContainText('[Talk] Dave post 1190');
    },
    row: 'Dave post 1185',
    state: { surface: 'list', byAuthor: 'dave' }
  }
};

const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active)).toBe(true);

// `late()` runs as the slide ends, before the app reads PTT's screen.
const asSlideEnds = page => page.evaluate(() => {
  const gestures = window.__app.articleGestures;
  const ended = gestures._afterSlide;
  gestures._afterSlide = function (...args) {
    gestures._afterSlide = ended;
    window.__late();
    window.__lateArrived = true;
    return ended.apply(this, args);
  };
});

async function endsOnList(page, list, sentBefore) {
  await expect.poll(() => page.evaluate(() => window.__lateArrived && window.__app.commandQueue.idle && !window.__app.aidNavigation.active &&
    !window.__app.articleGestures.stack.handingOff && !window.__app.articleHold.held &&
    !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]'))).toBe(true);
  await expect(page.locator(`${MAIN} .listCard`).filter({ hasText: list.row })).toHaveCount(1);
  expect(await page.evaluate(() => window.__threadServer.state)).toMatchObject(list.state);
  // No page change is asked of PTT (the board's name, ←, → or Enter). Once
  // the list is PTT's again its session may move the cursor or read more rows.
  expect((await sent(page)).slice(sentBefore).filter(k => /^s|^\r|\x1b\[[CD]/.test(k))).toEqual([]);
  expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
}

// Reading the board, an article and its author's results takes most of the
// default minute on a loaded runner, before the Back these cases are about.
test.describe.configure({ timeout: 120000 });
test.afterEach(({ page }, testInfo) => attachTrace(page, testInfo));

for (const [listName, list] of Object.entries(LISTS)) {
  test(`Back while the next article opens from ${listName}: PTT's second answer arrives as the slide ends`, async ({ page }) => {
    await list.read(page);
    await idle(page);
    await recordHints(page);
    await startTrace(page);
    await asSlideEnds(page);
    // One step in the page, as the open gives up on a key about a second after
    // sending it: PTT's answers are let through until the row's jump, and that
    // one and the redraw asked for after it are held; then the Back, the jump's
    // answer, and the redraw as the slide ends.
    const sentBefore = await page.evaluate(async () => {
      const app = window.__app;
      const deliver = app.onData.bind(app);
      const held = [];
      const keys = window.__threadSent;
      const from = keys.length;
      const jumped = () => keys.slice(from).findIndex(k => /^\d+\r/.test(k));
      app.onData = data => (jumped() < 0 ? deliver(data) : held.push(data));
      window.__late = () => { while (held.length) deliver(held.shift()); };
      app.nextArticle.openFromPull();
      const until = async met => { while (!met()) await new Promise(resolve => requestAnimationFrame(resolve)); };
      await until(() => held.length === 2);
      if (keys[keys.length - 1] !== '\f') throw new Error('no redraw was asked for: ' + JSON.stringify(keys.slice(from)));
      window.history.back();
      await until(() => app.articleGestures.exitUnderlay);
      app.onData = deliver;
      deliver(held.shift());
      return keys.length;
    });
    await endsOnList(page, list, sentBefore);
  });
}

// The Back by a swipe right on the next article's veil (#455): the finger is
// on the page while the open waits, PTT's answers held, and lifts past half
// the screen; the jump's answer arrives as the page slides away, the redraw
// as the slide ends.
test('a swipe right on the next article\'s veil: PTT\'s second answer arrives as the slide ends', async ({ page }) => {
  const list = LISTS['author search results'];
  await list.read(page);
  await idle(page);
  await recordHints(page);
  await startTrace(page);
  await asSlideEnds(page);
  const sentBefore = await page.evaluate(async () => {
    const app = window.__app;
    const deliver = app.onData.bind(app);
    const held = [];
    const keys = window.__threadSent;
    const from = keys.length;
    const jumped = () => keys.slice(from).findIndex(k => /^\d+\r/.test(k));
    app.onData = data => (jumped() < 0 ? deliver(data) : held.push(data));
    window.__late = () => { app.onData = deliver; while (held.length) deliver(held.shift()); };
    app.nextArticle.openFromPull();
    while (held.length < 2) await new Promise(resolve => requestAnimationFrame(resolve));
    const leaving = () => {
      if (!app.articleGestures.exitUnderlay) return void requestAnimationFrame(leaving);
      deliver(held.shift());
    };
    requestAnimationFrame(leaving);
    return keys.length;
  });
  const { width, height } = page.viewportSize();
  const y = Math.round(height / 2);
  const contact = await beginArticleTouch(page, { x: 40, y }, { virtualClock: true });
  for (const share of [0.1, 0.4, 0.8]) await contact.move({ x: 40 + Math.round(width * share), y });
  await contact.release();
  await endsOnList(page, list, sentBefore);
});

// The other way an article is held over its list: the open failed.
test('Back from an article held after its next one was gone: a redraw arrives as the slide ends', async ({ page }) => {
  const list = LISTS['author search results'];
  await list.read(page);
  await idle(page);
  // Every result after the article read left the results.
  await page.evaluate(() => {
    for (const a of window.__threadServer.articles) if (a.num > 1185) a.author = 'erin';
  });
  await recordHints(page);
  await startTrace(page);
  await asSlideEnds(page);
  await page.evaluate(() => { window.__app.nextArticle.openFromPull(); });
  await expect.poll(() => page.evaluate(() => window.__app.articleHold.held && !window.__app.nextArticle.opening)).toBe(true);
  await idle(page);
  const sentBefore = (await sent(page)).length;
  await page.evaluate(() => {
    window.__late = () => window.__app.onData(window.__threadServer.frame());
    window.history.back();
  });
  await endsOnList(page, list, sentBefore);
});
