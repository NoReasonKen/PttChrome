const { expect } = require('@playwright/test');
const { bootImageArticle } = require('./image_viewer');
const { cdp, nextFrames } = require('./real_input');
const { waitRectStable } = require('./layout');

const DRAWER = '[data-article-drawer]';
const PANEL = `${DRAWER} [role="dialog"]`;

async function bootGestureArticle(page, options = {}) {
  await bootImageArticle(page, options);
  await expect(page.locator('.main')).toHaveClass(/articleHorizontalGestures/);
  await page.evaluate(() => {
    window.__gestureSent = [];
    window.__stubWSSent = bytes => window.__gestureSent.push(bytes);
  });
}

// Steps of the virtual clock (see `virtualClock` below): a phone's touchscreen
// reports about every 16 ms.
const VIRTUAL_STEP_S = 0.016;
// Longer than the fling window (ARTICLE_FLING_WINDOW_MS), so a held release is no fling.
const VIRTUAL_HOLD_S = 0.13;

// `virtualClock: true` stamps every touch event with its own time (start, then
// +16 ms per move), which Chrome takes as the pointer event's `timeStamp`. The
// gesture classifier (a long press after 450 ms without 16 px, the fling
// window) reads that time, so with it the harness's own latency (CDP round
// trips, frame waits, reads between moves) cannot turn a slow test run into a
// long press. Without it the events carry the real time, as before.
async function beginArticleTouch(page, point, { virtualClock = false } = {}) {
  const session = await cdp(page);
  const points = point => [{ id: 0, x: point.x, y: point.y }];
  let now = Date.now() / 1000;
  const stamp = (advance = VIRTUAL_STEP_S) => (virtualClock ? { timestamp: (now += advance) } : {});
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(point), ...(virtualClock ? { timestamp: now } : {}) });
  return {
    async move(point) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(point), ...stamp() });
      await nextFrames(page);
    },
    async release({ cancel = false, pause = true } = {}) {
      // Hold still past the velocity window to test distance without a fling.
      let hold = {};
      if (pause && virtualClock) hold = stamp(VIRTUAL_HOLD_S);
      else if (pause) await page.evaluate(async () => {
        const start = performance.now();
        while (performance.now() - start < 130) await new Promise(requestAnimationFrame);
      });
      await session.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [], ...(virtualClock && !pause ? stamp() : hold) });
      await nextFrames(page);
    },
    async second(point) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ id: 0, ...point }, { id: 1, x: point.x + 30, y: point.y + 30 }],
        ...stamp()
      });
      await nextFrames(page);
    }
  };
}

async function revealArticleDrawer(page, { virtualClock = false } = {}) {
  const width = page.viewportSize().width;
  const main = await waitRectStable(page, '.main');
  let y = main.top + Math.min(100, main.height / 2);
  // A short article puts the next-article card near the top; a swipe that starts on the
  // card does not open the drawer, so start above it.
  const cardTop = await page.evaluate(() => {
    const card = document.getElementById('nextArticleCard');
    const r = card && !card.hidden ? card.getBoundingClientRect() : null;
    return r && r.height ? r.top : null;
  });
  if (cardTop != null && y > cardTop - 8) y = Math.max(main.top + 16, cardTop - 16);
  const contact = await beginArticleTouch(page, { x: width - 24, y }, { virtualClock });
  await contact.move({ x: width - 40, y });
  await contact.move({ x: 12, y });
  await contact.release();
  await expect(page.locator(DRAWER)).toHaveAttribute('data-state', 'open');
  return waitRectStable(page, PANEL);
}

const gestureSent = page => page.evaluate(() => (window.__gestureSent || []).join(''));

module.exports = { DRAWER, PANEL, bootGestureArticle, beginArticleTouch, revealArticleDrawer, gestureSent };
