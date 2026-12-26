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

// Steps of a contact's own clock (see `beginArticleTouch`): a phone's
// touchscreen reports about every 16 ms.
const STEP_MS = 16;
// Longer than the fling window (ARTICLE_FLING_WINDOW_MS), so a held release is no fling.
const HOLD_MS = 130;

// One finger down at `point`. Each touch event is dated by the contact's own
// clock (the start, then +16 ms per move), which Chrome takes as the event's
// `timeStamp`. The gesture classifier (a long press after 450 ms without
// 16 px, the fling window) and Chrome's own fling read that time, so a busy
// machine (CDP round trips, frame waits, reads between moves) cannot turn a
// swipe into a long press or a slow drag.
//
// `realTime: true` dates each event when it is sent. It is for a contact whose
// elapsed time is what the test is about: a long press, or a finger resting
// between moves that must not count as a quick flick.
//
// Under `page.clock` Playwright replaces `Event.timeStamp` with the page
// clock's time when the event is read: there the app sees the time that really
// passed either way, and a held release may still count as a fling.
async function beginArticleTouch(page, point, { realTime = false } = {}) {
  const session = await cdp(page);
  const points = point => [{ id: 0, x: point.x, y: point.y }];
  let now = Date.now();
  const stamp = (advance = STEP_MS) => (realTime ? {} : { timestamp: (now += advance) / 1000 });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(point), ...stamp(0) });
  return {
    async move(point) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(point), ...stamp() });
      await nextFrames(page);
    },
    async release({ cancel = false, pause = true } = {}) {
      // Hold still past the velocity window to test distance without a fling.
      if (pause && realTime) await page.evaluate(async hold => {
        const start = performance.now();
        while (performance.now() - start < hold) await new Promise(requestAnimationFrame);
      }, HOLD_MS);
      const end = stamp(pause ? HOLD_MS : STEP_MS);
      // On a fast machine the contact's clock is ahead of the real one: lift the
      // finger once that time has come, so whatever input follows is dated later.
      if (!realTime) await new Promise(resolve => setTimeout(resolve, Math.max(0, now - Date.now())));
      await session.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [], ...end });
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

async function revealArticleDrawer(page) {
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
  const contact = await beginArticleTouch(page, { x: width - 24, y });
  await contact.move({ x: width - 40, y });
  await contact.move({ x: 12, y });
  await contact.release();
  await expect(page.locator(DRAWER)).toHaveAttribute('data-state', 'open');
  return waitRectStable(page, PANEL);
}

const gestureSent = page => page.evaluate(() => (window.__gestureSent || []).join(''));

// Puts what the article gestures hold as an exit slide ends, before and after,
// into the failure trace (helpers/ptt_trace.js), which takes what the app's
// debug recorder is told (#433).
const noteSlideEnds = page => page.evaluate(() => {
  const app = window.__app;
  const gestures = app.articleGestures;
  const afterSlide = gestures._afterSlide;
  const screen = () => ({ pageState: app.buf.pageState, row0: app.buf.getRowText(0, 0, app.buf.cols).trim() });
  gestures._afterSlide = function (...args) {
    app.debugRecorder?.log('afterSlide.before', { exitHeld: this.exitHeld, listBelow: !!app.articleHold?.listBelow(), ...screen() });
    const result = afterSlide.apply(this, args);
    app.debugRecorder?.log('afterSlide.after', { exitHeldOnList: this.exitHeldOnList, hasBox: !!this.exitHeldBox, handingOff: !!this.stack.handingOff, ...screen() });
    return result;
  };
});

module.exports = { DRAWER, PANEL, bootGestureArticle, beginArticleTouch, revealArticleDrawer, gestureSent, noteSlideEnds };
