// Easy reading turns an article's pages at PTT in the background: the next
// page while it is read in, or the pages compared with a kept copy. Once Back
// has asked PTT to leave the article, none of those keys may still go out (#522):
// PTT would take them on the page it goes to. PTT's answers are held here one by
// one, as a slow PTT gives them, so nothing depends on how fast the machine is.
// The controlled PTT board is helpers/article_shortcut_search.js; the app, touch
// input and Back are real.
const { test, expect } = require('@playwright/test');
const { bootNestedShortcutSearch, nativeBack, waitArticle, waitList, tapShortcut, tapCard } = require('../helpers/article_shortcut_search');
const ptt = require('../helpers/ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { stopLimits, swipeBack } = require('../helpers/phone_ptt');

const BACK = '\x1b[D';
const FULL_LIST = { has: ['Alpha topic', 'Delta topic'] };
const AUTHOR_RESULTS = { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] };
const LIST_LAYER = page => page.locator('[data-stack-layer="articleList"]:not([data-stack-parked])');
const WAYS = {
  'the Back key': page => ptt.sendKey(page, 'ArrowLeft'),
  'Android Back': nativeBack,
  'a swipe': swipeBack
};

const settled = page => page.waitForFunction(() => {
  const app = window.__app;
  return !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]') && app.commandQueue.idle &&
    !app.buf._settleTimer && (app.buf.pageState !== 2 || app.listSession.state === 'active');
});

// The board's list, with Alpha 300 lines long on it.
async function longAlphaOnList(page) {
  await bootNestedShortcutSearch(page, { alphaLines: 300 });
  await ptt.sendKey(page, 'ArrowLeft');
  await waitList(page, FULL_LIST);
  await settled(page);
}

// From PTT's first article page starting at `line` or later, its answers wait:
// answerNext() gives the oldest, answerAll() every one and no longer holds.
async function holdAnswersFrom(page, line) {
  await page.evaluate(line => {
    const app = window.__app;
    const { state } = window.__shortcutServer;
    const onData = app.onData.bind(app);
    const held = [];
    let holding = false;
    app.onData = data => {
      holding ||= state.surface === 'article' && state.line >= line;
      if (holding) held.push(data);
      else onData(data);
    };
    window.__heldAnswers = held;
    window.__answerNext = () => onData(held.shift());
    window.__answerAll = () => {
      app.onData = onData;
      window.__startLimits?.();
      for (const data of held.splice(0)) onData(data);
    };
  }, line);
}
const answerHeld = page => expect.poll(() => page.evaluate(() => window.__heldAnswers.length)).toBeGreaterThan(0);
const answerAll = page => page.evaluate(() => window.__answerAll());

// The answer has been taken in: the screen settled after it.
async function answerNext(page) {
  await page.evaluate(() => {
    window.__settledAfter = false;
    window.__app.buf.addEventListener('screenSettled', () => { window.__settledAfter = true; }, { once: true });
    window.__answerNext();
  });
  await page.waitForFunction(() => window.__settledAfter && !window.__app.buf._settleTimer);
}

// Easy reading has no key left to send again for want of an answer: it sends a
// page key once more 620 ms after the first, and gives up after another 620 ms.
const noResendDue = page => page.waitForFunction(() => window.__app.easyReading._watchdogTimer == null);

const sentCount = page => page.evaluate(() => window.__gestureSent.length);
const sentSince = (page, from) => page.evaluate(from => window.__gestureSent.slice(from), from);

// Alpha is open from the list shown, its second page asked for and not answered.
async function openStillReading(page) {
  await holdAnswersFrom(page, 20);
  await tapCard(page, '[Talk] Alpha topic');
  await answerHeld(page);
  await page.waitForFunction(() => window.__app.articleGestures.entry == null);
}

// What went out from the leave on, through PTT's late answer to the page asked
// for before it, until PTT answers the leave.
async function sentUntilLeaveAnswered(page, back) {
  await stopLimits(page);
  const before = await sentCount(page);
  await back(page);
  await expect.poll(async () => (await sentSince(page, before)).includes(BACK)).toBe(true);
  // A page key sent again before the Back had gone out is the article's own.
  const from = before + (await sentSince(page, before)).indexOf(BACK);
  await noResendDue(page);
  await answerNext(page);
  await noResendDue(page);
  return sentSince(page, from);
}

for (const [way, back] of Object.entries(WAYS)) {
  test(`${way} from an article still being read in sends PTT only the leave`, async ({ page }) => {
    await longAlphaOnList(page);
    await openStillReading(page);
    expect(await sentUntilLeaveAnswered(page, back)).toEqual([BACK]);
    await answerAll(page);
    await waitList(page, FULL_LIST);
  });

  test(`${way} during an article's page comparison sends PTT only the leave`, async ({ page }) => {
    await longAlphaOnList(page);
    await tapCard(page, '[Talk] Alpha topic');
    await waitArticle(page, 'Alpha');
    await expect.poll(() => page.evaluate(() => window.__app.easyReading.easyReadingReachedPageEnd)).toBe(true);
    // Read well before the end, so the comparison goes on after Alpha is back.
    await ptt.sendKey(page, 'Home');
    await ptt.sendKey(page, 'PageDown');
    await settled(page);
    await tapShortcut(page, 'author');
    await waitList(page, AUTHOR_RESULTS);
    await settled(page);
    await stopLimits(page);
    await holdAnswersFrom(page, 160);
    await nativeBack(page);
    await answerHeld(page);
    await expect(page.locator('[data-stack-layer="article"]')).toHaveCount(0);

    const from = await sentCount(page);
    await back(page);
    await expect(LIST_LAYER(page)).toBeVisible();
    // The leave waits for the page being compared.
    await page.waitForFunction(() => window.__app.articleComparison?.deferred.length === 1);
    expect(await sentSince(page, from)).toEqual([]);
    await answerNext(page);
    await expect.poll(() => sentSince(page, from)).toContain(BACK);
    await noResendDue(page);
    expect(await sentSince(page, from)).toEqual([BACK]);
    await answerAll(page);
    await waitList(page, FULL_LIST);
  });
}

test('Back to search results from an article still being read in sends PTT only the leave', async ({ page }) => {
  await longAlphaOnList(page);
  // Alice's other article, not the reply to it.
  await page.locator('.main:not([data-stack-layer]) .listCard', { hasText: '[Talk] Beta topic', hasNotText: 'Re:' }).locator('.listCardBody').tap();
  await waitArticle(page, 'Beta');
  await tapShortcut(page, 'author');
  await waitList(page, AUTHOR_RESULTS);
  await settled(page);
  await openStillReading(page);
  expect(await sentUntilLeaveAnswered(page, nativeBack)).toEqual([BACK]);
  await answerAll(page);
  await waitList(page, AUTHOR_RESULTS);
});

test('a card tapped on the list Back revealed opens right after the leave', async ({ page }) => {
  await longAlphaOnList(page);
  await openStillReading(page);
  await stopLimits(page);
  const from = await sentCount(page);
  await nativeBack(page);
  await expect(LIST_LAYER(page)).toBeVisible();
  await LIST_LAYER(page).locator('.listCard', { hasText: '[Talk] Delta topic' }).locator('.listCardBody').tap();
  await noResendDue(page);
  await answerNext(page);
  await noResendDue(page);
  await answerAll(page);
  await waitArticle(page, 'Delta');
  // Delta is the list's fourth article: its number, then Enter.
  const keys = (await sentSince(page, from)).map(k => k.replace(/\f/g, '')).filter(Boolean);
  const leave = keys.indexOf(BACK);
  expect(keys.slice(leave, keys.indexOf('\r') + 1)).toEqual([BACK, '104\r', '\r']);
});

test('PTT\'s message before the list shows as a notice, not lost to a page key of the article left', async ({ page }) => {
  await longAlphaOnList(page);
  await openStillReading(page);
  await recordHints(page);
  await page.evaluate(() => { window.__shortcutServer.state.backPause = { kind: 'pause', message: '此文章已被刪除' }; });
  await nativeBack(page);
  await expect(LIST_LAYER(page)).toBeVisible();
  await noResendDue(page);
  await answerAll(page);
  await waitList(page, FULL_LIST);
  expect(await recordedHints(page)).toContain('此文章已被刪除');
});

// A jump leaves by the app's own checked steps; easy reading waits for all of them.
for (const jump of ['a shortcut search', 'an article code']) {
  test(`${jump} from an article still being read in gets no page key of the article left`, async ({ page }) => {
    await longAlphaOnList(page);
    await page.evaluate(() => {
      const app = window.__app;
      const send = app.sendMachineBytes.bind(app);
      window.__pageKeys = [];
      app.sendMachineBytes = bytes => {
        window.__pageKeys.push(window.__gestureSent.length);
        return send(bytes);
      };
    });
    // 300 ms an answer, in order: the reader jumps with a page still on its way.
    await page.evaluate(() => {
      const app = window.__app;
      const onData = app.onData.bind(app);
      let at = 0;
      app.onData = data => {
        at = Math.max(at, performance.now() + 300);
        setTimeout(() => onData(data), at - performance.now());
      };
    });
    await tapCard(page, '[Talk] Alpha topic');
    await expect.poll(() => page.evaluate(() => window.__pageKeys.length)).toBeGreaterThan(0);
    await page.waitForFunction(() => window.__app.articleGestures.entry == null);
    if (jump === 'an article code') await page.evaluate(() => window.__app.aidNavigation.start('1gIeu-3D', 'Test'));
    else await tapShortcut(page, 'author');
    if (jump === 'an article code') await waitArticle(page, 'Delta');
    else await waitList(page, AUTHOR_RESULTS);
    await settled(page);
    // The jump first asks PTT for the article's code (Q), then leaves it.
    const asked = await page.evaluate(() => window.__gestureSent.indexOf('Q'));
    expect(asked).toBeGreaterThan(0);
    expect(await page.evaluate(asked => window.__pageKeys.filter(at => at > asked), asked)).toEqual([]);
  });
}
