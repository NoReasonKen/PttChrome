// The native grid guard installed by installReplay (tests/e2e/helpers/native_grid_guard.js):
// with easy reading on and past login, a frame drawn on PTT's grid is a hit;
// before login or with easy reading off, the grid is the expected presentation.
// The first three read the page's record, so the guard records without failing.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { nativeGridJudged, installNativeGridGuard, allowedIssue } = require('../helpers/native_grid_guard');
const { drawMainMenu, drawPressAnyKey } = require('../helpers/main_menu');

const hits = (page) => page.evaluate(() => window.__nativeGridGuard.hits);

test.describe('native grid guard', () => {
  test('a pause screen after the main menu under easy reading is a hit', async ({ page }) => {
    await bootOffline(page, ptt, { nativeGridGuard: 'off' });
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await drawMainMenu(page);
    await expect.poll(() => page.evaluate(() => window.__app.homeDashboard.state.visible)).toBe(true);
    // The main menu's first frame paints before the dashboard covers it (an
    // inventory finding of #186); this test checks the guard's own judgement.
    await page.evaluate(() => window.__nativeGridGuard.reset());

    await drawPressAnyKey(page);
    await expect.poll(() => hits(page)).toEqual([
      expect.objectContaining({ surface: 'grid', pageState: 5, title: 'some screen' }),
    ]);
    expect((await hits(page))[0].diagnostics).toBeUndefined();
  });

  test('opt-in diagnostics freeze a bounded paint timeline and hit geometry', async ({ page }) => {
    await installNativeGridGuard(page, { mode: 'off', diagnostics: true });
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await drawMainMenu(page);
    await expect.poll(() => page.evaluate(() => window.__app.homeDashboard.state.visible)).toBe(true);
    await page.evaluate(() => window.__nativeGridGuard.reset());
    await page.keyboard.press('ArrowLeft');
    await drawPressAnyKey(page);
    await expect.poll(() => hits(page)).toEqual([
      expect.objectContaining({ surface: 'grid', pageState: 5, title: 'some screen' }),
    ]);
    const [hit] = await hits(page);
    expect(hit.diagnostics.timeline.length).toBeLessThanOrEqual(80);
    expect(hit.diagnostics.timeline.some(entry => entry.event === 'key' && entry.key === 'ArrowLeft')).toBe(true);
    const paint = hit.diagnostics.timeline.at(-1);
    expect(paint.event).toBe('paint');
    expect(paint.grid).toBe(true);
    expect(paint.listScroll).toBe(false);
    expect(paint.main.visible).toBe(true);
    expect(paint.targets).toHaveLength(3);
    expect(paint.queue).toHaveProperty('idle');
    expect(paint.stack).toHaveProperty('pages');
  });

  // The guard judges the frame that was painted, not the terminal buffer a
  // later frame has begun to fill: PTT's next data can land before the guard's
  // tick (mobile_article_open_locate's agent tool injects PTT's list right
  // after the fixture main menu paints).
  test('a frame is judged by the screen it painted, not by data that arrived after it', async ({ page }) => {
    await bootOffline(page, ptt, { nativeGridGuard: 'off' });
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await page.evaluate(() => new Promise((resolve) => {
      const app = window.__app;
      const big5 = (text) => [...text].map((ch) => {
        const c = ch.charCodeAt(0);
        return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
      }).join('');
      // PTT's next screen lands in the buffer, undecoded and not notified,
      // in the same task that painted the main menu, before the guard's tick.
      // The buffer would draw it on its own update timer (30 ms), which a
      // loaded runner fires before the guard's tick: the list frame would then
      // replace the menu frame before it was judged. Its draw is held until the
      // guard has judged the menu frame.
      const render = app.view._renderScreenLines;
      app.view._renderScreenLines = function () {
        const result = render.apply(this, arguments);
        app.view._renderScreenLines = render;
        const notify = app.buf.notify;
        app.buf.notify = () => {};
        window.__drawHeldList = () => {
          app.buf.notify = notify;
          app.buf.notify();
        };
        app.onData('\x1b[2J\x1b[1;1H' + big5('【文章列表】') + '\x1b[24;1H');
        resolve();
        return result;
      };
      // A main menu without My Favorites stays native by design (fixture).
      app.onData('\x1b[2J\x1b[1;1H' + big5('【主功能表】                          批踢踢實業坊') + '\x1b[24;1H');
      app.buf.notify();
    }));
    await expect.poll(async () => (await hits(page)).length).toBeGreaterThan(0);
    // The main menu frame, judged while the list's data sat in the buffer,
    // reports the screen it painted.
    const [first] = await hits(page);
    expect(first.title).toContain('主功能表');
    expect(allowedIssue(first)).toBe('fixture');
    // The list frame, drawn once released, is its own hit.
    await page.evaluate(() => window.__drawHeldList());
    await expect.poll(async () => (await hits(page)).map((hit) => hit.title)).toEqual([first.title, '【文章列表】']);
  });

  test('the same screen with easy reading off is not a hit', async ({ page }) => {
    await bootOffline(page, ptt, { nativeGridGuard: 'off' });
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawMainMenu(page);
    await drawPressAnyKey(page);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await hits(page)).toEqual([]);
  });

  test('a grid screen before login is not a hit', async ({ page }) => {
    await bootOffline(page, ptt, { nativeGridGuard: 'off' });
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await drawPressAnyKey(page);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await page.evaluate(() => window.__nativeGridGuard.loggedIn)).toBe(false);
    expect(await hits(page)).toEqual([]);
  });

  // The default on offline-mobile: a hit outside the allowed list fails the test.
  test('an unallowed hit fails the test', async ({ page }) => {
    test.fail();
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await drawMainMenu(page);
    await expect.poll(() => page.evaluate(() => window.__app.homeDashboard.state.visible)).toBe(true);
    const judged = nativeGridJudged(page, (hit) => hit.title === 'some screen');
    await drawPressAnyKey(page);
    await judged;
  });
});
