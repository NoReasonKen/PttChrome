// Back while the next article opens (#361, docs/next-article.md "Back during
// the open"): a pull past the card's threshold starts the open under the
// veil, and a Back made at any point of it, before PTT answers a key, while
// the row is located, after the article arrived, while the veil fades, ends
// on the list the reader came from, at once. The open still in flight never
// replaces that list afterwards, and PTT follows to it.
//
// The controlled PTT of helpers/thread_jump.js; its answers are held back
// (holdReplies), so that a Back lands between any two of them.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive, watchScreen, stopWatching } = require('../helpers/thread_jump');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { startTrace, attachTrace } = require('../helpers/debug_trace');

const MAIN = '.main:not([data-stack-layer])';
const NOT_FOLLOWED = /PTT 沒有跟著|PTT did not follow/;
const card = page => page.locator('#nextArticleCard');
const listCards = page => page.locator(`${MAIN} .listCard`);
const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active)).toBe(true);

// The lists the card reads from: the full list, with article 600 read to its
// end (the card offers 601), and dave's author results, with his article
// 1185 read (the card offers 1190).
const DAVE = Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  return { num, author: 'dave', title: '[Talk] Dave post ' + num, date: '11/20' };
});
const LISTS = {
  'the full list': {
    async read(page) {
      await bootThreadBoard(page, { open: 600, fromList: true, nextArticle: true });
      await expect(card(page)).toContainText('[Talk] Filler 601');
    },
    // The row the reader opened the article from, and the next article's body.
    row: '[Talk] Far topic',
    next: 'Body of article 601 by filler',
    server: { surface: 'list', byAuthor: null }
  },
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
    next: 'Body of article 1190 by dave',
    server: { surface: 'list', byAuthor: 'dave' }
  }
};

const BACKS = {
  'Android Back': page => page.goBack(),
  'the Android host Back': page => page.evaluate(() => window.pttHostBack()),
  'a Back key': page => ptt.sendKey(page, 'ArrowLeft')
};
const ANDROID_HOST = page => page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });

// PTT's answers are held back from now on: each key still reaches the
// controlled PTT at once, the screen it answers with waits in
// window.__replyGate until released, oldest first.
const holdReplies = page => page.evaluate(() => {
  const app = window.__app;
  const deliver = app.onData.bind(app);
  const gate = window.__replyGate = { held: [], open: false };
  app.onData = data => {
    if (gate.open) deliver(data);
    else {
      gate.held.push(data);
      window.__traceAdd?.('frame.held', { held: gate.held.length });
    }
  };
  gate.release = () => {
    if (gate.held.length) {
      deliver(gate.held.shift());
      window.__traceAdd?.('frame.released', { held: gate.held.length });
    }
  };
  gate.openAll = () => {
    gate.open = true;
    while (gate.held.length) gate.release();
  };
});
// PTT has answered the open's last key, or holds an answer back: the open
// waits for it. Returns whether one is held.
async function replyWaiting(page) {
  await page.waitForFunction(() => window.__replyGate.held.length > 0 || !window.__app.aidNavigation.active);
  return page.evaluate(() => window.__replyGate.held.length > 0);
}
const releaseAll = page => page.evaluate(() => window.__replyGate.openAll());

// The open's veil has started to fade over the new article: its end is held
// (the fade's timer stopped), so the Back lands while it still shows.
const holdVeilFade = page => page.evaluate(() => new Promise(resolve => {
  const step = () => {
    const veil = document.getElementById('nextArticleVeil');
    if (veil && !veil.hidden && veil.hasAttribute('data-leaving')) {
      clearTimeout(window.__app.nextArticle._veilFade);
      return resolve(true);
    }
    requestAnimationFrame(step);
  };
  step();
}));

// When the Back is made: after `n` of PTT's answers to the open, or once
// the new article is shown and its veil fades.
const MOMENTS = {
  'before PTT answers the first key': { replies: 0 },
  'after PTT answered one key': { replies: 1 },
  'after PTT answered two keys': { replies: 2 },
  'after PTT answered three keys': { replies: 3 },
  'as the article arrives': { arrived: true },
  'while the veil fades': { fading: true }
};

test.afterEach(({ page }, testInfo) => attachTrace(page, testInfo));

async function openThenBack(page, list, moment, back) {
  await list.read(page);
  await idle(page);
  await recordHints(page);
  await startTrace(page);
  await holdReplies(page);
  // The pull's open (pull_next_article: a release past the threshold).
  expect(await page.evaluate(() => window.__app.nextArticle.openFromPull())).toBe(true);
  if (moment.replies != null) {
    for (let i = 0; i < moment.replies; i++) {
      if (!(await replyWaiting(page))) break;
      await page.evaluate(() => window.__replyGate.release());
    }
    await replyWaiting(page);
  } else {
    await releaseAll(page);
    if (moment.arrived) await page.waitForFunction(() => !window.__app.aidNavigation.active, null, { polling: 'raf' });
    else expect(await holdVeilFade(page)).toBe(true);
  }
  await watchScreen(page);
  await back(page);
  await releaseAll(page);
}

// The list the reader came from shows from the Back on: once revealed, no
// frame shows the next article again, the real list takes over with the
// rows the reader saw, and PTT follows to that list.
async function endsOnList(page, list) {
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active &&
    !window.__app.articleGestures.stack.handingOff && !window.__app.articleHold.held &&
    !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]'))).toBe(true);
  await expect(listCards(page).filter({ hasText: list.row })).toHaveCount(1);
  const seen = await stopWatching(page);
  const revealed = seen.findIndex(e => e.layer || e.cards);
  expect(revealed).toBeGreaterThanOrEqual(0);
  expect(seen.slice(revealed).filter(e => e.screen.includes(list.next))).toEqual([]);
  expect(seen[seen.length - 1].cards).toBe(true);
  expect(await page.locator(MAIN).innerText()).not.toContain(list.next);
  expect(await page.evaluate(() => window.__threadServer.state)).toMatchObject(list.server);
  expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
}

for (const [listName, list] of Object.entries(LISTS)) {
  test.describe(`Back while the next article opens from ${listName}`, () => {
    for (const [backName, back] of Object.entries(BACKS)) {
      if (listName !== 'the full list' && backName === 'the Android host Back') continue;
      for (const [momentName, moment] of Object.entries(MOMENTS)) {
        test(`${backName} ${momentName} ends on the list`, async ({ page }) => {
          if (backName === 'the Android host Back') await ANDROID_HOST(page);
          await openThenBack(page, list, moment, back);
          await endsOnList(page, list);
        });
      }
    }
  });
}
