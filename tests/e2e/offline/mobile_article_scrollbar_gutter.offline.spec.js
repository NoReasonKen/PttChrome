// #321: the article's custom 10px scrollbar takes layout width. A right swipe freezes
// `.main` with `overflow: hidden` (#119 fling stop), the bar disappears and the wrapped rows
// reflow. `scrollbar-gutter: stable` on `.main.mobileReflow` keeps the width.
//
// Playwright's headless Chromium hides scrollbars by default (width 0), which would hide
// the bug; same launch option as mouse_scrollbar.offline.spec.js.
const { test, expect } = require('@playwright/test');
const { waitRectStable } = require('../helpers/layout');
const { nextFrames } = require('../helpers/real_input');
const { bootGestureArticle, beginArticleTouch, gestureSent } = require('../helpers/article_gestures');

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

// The content box width and every row's height: a re-wrap changes at least one of them.
const layout = page => page.evaluate(() => {
  const main = document.querySelector('.main');
  return {
    clientWidth: main.clientWidth,
    scrollbar: main.offsetWidth - main.clientWidth,
    rows: [...main.querySelectorAll('#mainContainer span[type="bbsrow"]')]
      .map(row => row.getBoundingClientRect().height),
  };
});

async function bootWithBar(page) {
  await bootGestureArticle(page);
  await waitRectStable(page, '.main');
  const before = await layout(page);
  // Without a visible bar this test proves nothing.
  expect(before.scrollbar).toBeGreaterThan(0);
  expect(before.rows.length).toBeGreaterThan(10);
  return before;
}

test('a right drag past the threshold and its cancel keep the article width and row heights', async ({ page }) => {
  const before = await bootWithBar(page);
  const main = await waitRectStable(page, '.main');
  const y = main.top + 100;
  const contact = await beginArticleTouch(page, { x: 20, y });
  await contact.move({ x: 36, y });
  await contact.move({ x: 156, y });
  await expect(page.locator('[data-article-exit-underlay]')).toHaveCount(1);
  expect(await layout(page)).toEqual(before);
  await contact.release({ cancel: true });
  await expect(page.locator('[data-article-exit-underlay]')).toHaveCount(0);
  await nextFrames(page, 5);
  expect(await layout(page)).toEqual(before);
});

test('a completed right swipe does not reflow the article while it animates out', async ({ page }) => {
  const before = await bootWithBar(page);
  const main = await waitRectStable(page, '.main');
  const y = main.top + 100;
  await page.evaluate(() => {
    const el = document.querySelector('.main');
    window.__widths = [];
    const tick = () => {
      window.__widths.push(el.clientWidth);
      window.__widthTimer = requestAnimationFrame(tick);
    };
    tick();
  });
  const contact = await beginArticleTouch(page, { x: 20, y });
  await contact.move({ x: 36, y });
  await contact.move({ x: page.viewportSize().width - 20, y });
  await contact.release();
  await expect.poll(() => gestureSent(page)).toBe('\x1b[D');
  const widths = await page.evaluate(() => {
    cancelAnimationFrame(window.__widthTimer);
    return window.__widths;
  });
  expect(widths.length).toBeGreaterThan(5);
  expect(new Set(widths)).toEqual(new Set([before.clientWidth]));
});
