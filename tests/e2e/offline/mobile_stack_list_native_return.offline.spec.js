// Back to an article list whose session a route left in the native mirror
// shows the list's live layer as it was left (#358). A same-thread jump past
// the last article returns to the list while PTT's own list changed meanwhile;
// the real list that takes over is the layer, not a list rebuilt from PTT.
const { test, expect } = require('@playwright/test');
const { bootThreadBoard, listActive } = require('../helpers/thread_jump');
const { revealArticleDrawer } = require('../helpers/article_gestures');

const MAIN = '.main:not([data-stack-layer])';
const OPEN = 1150;

async function jump(page, key) {
  await revealArticleDrawer(page);
  await page.locator(`[data-article-shortcut="${key}"]`).tap();
}

const cards = page => page.locator(MAIN).evaluate(el => [...el.querySelectorAll('.listCard')].map(card => {
  const text = cls => card.querySelector('.' + cls)?.textContent ?? '';
  return { num: text('listCardNum'), author: text('listCardAuthor'), push: text('listCardPush'), mark: text('listCardMark') };
}));

const topEntry = page => page.locator(`${MAIN} .listBodyView`).evaluate(el => {
  const top = el.getBoundingClientRect().top;
  const card = [...el.querySelectorAll('.listCard')].find(c => c.getBoundingClientRect().bottom > top + 1);
  return { num: card.querySelector('.listCardNum').textContent, offset: Math.round(card.getBoundingClientRect().top - top) };
});

// What the session does from now on: every rebuild from PTT's rows, every
// landing on a layer, and how long it sat in the native mirror.
async function watchSession(page) {
  await page.evaluate(() => {
    const ls = window.__app.listSession;
    const log = window.__sessionLog = { rebuilds: 0, layers: 0, nativeMs: 0, quietProbes: 0, landedTakeovers: 0, settlesInNative: 0, rows: new Set() };
    const native = () => ls.state === 'functionMode' && ls._holdReason === 'passthrough';
    // Waiting for PTT is arming the idle probe (it measures once the screen
    // has been quiet) or a PTT frame settling during the hold; a timer that
    // is merely late on a busy machine is not.
    const schedule = ls._scheduleResumeProbe;
    ls._scheduleResumeProbe = function(...args) {
      if (native() && args[0] == null) log.quietProbes++;
      return schedule.apply(this, args);
    };
    const probe = ls._tryResumeProbe;
    ls._tryResumeProbe = function(...args) {
      if (native() && args[0] === true) log.landedTakeovers++;
      return probe.apply(this, args);
    };
    window.__app.buf.addEventListener('screenSettled', () => { if (native()) log.settlesInNative++; });
    for (const [name, key] of [['_rebuild', 'rebuilds'], ['_resumeFromLayer', 'layers']]) {
      const original = ls[name];
      ls[name] = function(...args) {
        log[key]++;
        return original.apply(this, args);
      };
    }
    let since = null;
    const sample = () => {
      const native = ls.state === 'functionMode' && ls._holdReason === 'passthrough';
      const now = performance.now();
      if (native && since == null) since = now;
      if (!native && since != null) { log.nativeMs = Math.max(log.nativeMs, now - since); since = null; }
      log.rows.add((ls._termBuf.listLineNums || []).length + ':' + (ls._termBuf.listLineNums || [])[0]);
      if (!window.__sessionLogStop) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

test('a jump past the last article returns to the list layer as it was shown, with no wait', async ({ page }) => {
  let before = null;
  await bootThreadBoard(page, {
    open: OPEN, fromList: true,
    beforeOpen: async page => { before = { cards: await cards(page), top: await topEntry(page) }; }
  });
  // PTT's list moves while the article is read: scores change on every row.
  await page.evaluate(() => {
    for (const article of window.__threadServer.articles) article.score = 20;
  });
  await watchSession(page);
  await jump(page, ']');
  await listActive(page);
  await expect(page.locator('[data-stack-layer]')).toHaveCount(0);
  const log = await page.evaluate(() => {
    window.__sessionLogStop = true;
    return { ...window.__sessionLog, rows: [...window.__sessionLog.rows] };
  });
  // The article just read reads as read; nothing else changes.
  const asLeft = before.cards.map(card => card.num === String(OPEN) ? { ...card, mark: '' } : card);
  expect(await cards(page)).toEqual(asLeft);
  expect(await topEntry(page)).toEqual(before.top);
  expect(log.rebuilds).toBe(0);
  expect(log.layers).toBe(1);
  // No wait for PTT's screen to be quiet (the idle probe's 0.25 s): the layer
  // is taken over by the route's own landing, with no idle probe armed and no
  // PTT frame awaited. How long a busy runner takes to run the takeover is not
  // a wait for PTT, so the time only has a loose bound.
  expect(log.quietProbes).toBe(0);
  expect(log.settlesInNative).toBe(0);
  expect(log.landedTakeovers).toBe(1);
  expect(log.nativeMs).toBeLessThan(2000);
  expect(log.rows).toEqual([before.cards.length + ':' + before.cards[0].num]);
});
