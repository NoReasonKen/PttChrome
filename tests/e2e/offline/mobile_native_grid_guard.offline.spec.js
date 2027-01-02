// The native grid guard installed by installReplay (tests/e2e/helpers/native_grid_guard.js):
// with easy reading on and past login, a frame drawn on PTT's grid is a hit;
// before login or with easy reading off, the grid is the expected presentation.
// A page that shows PTT's own screen over easy reading is a hit too.
// The first three read the page's record, so the guard records without failing.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { nativeGridJudged, installNativeGridGuard, allowedIssue } = require('../helpers/native_grid_guard');
const { drawMainMenu, drawPressAnyKey } = require('../helpers/main_menu');
const { bootNestedShortcutSearch, waitList, waitArticle, tapCard } = require('../helpers/article_shortcut_search');
const { beginArticleTouch } = require('../helpers/article_gestures');
const { nextFrames } = require('../helpers/real_input');
const { bootPhonePtt } = require('../helpers/phone_ptt');

const hits = (page) => page.evaluate(() => window.__nativeGridGuard.hits);

// The dashboard over the main menu, past login, with nothing recorded yet.
async function atHome(page, options) {
  await bootOffline(page, ptt, options);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await drawMainMenu(page);
  await expect.poll(() => page.evaluate(() => window.__app.homeDashboard.state.visible)).toBe(true);
  await page.evaluate(() => window.__nativeGridGuard.reset());
}

// A page the guard has never heard of draws PTT's rows with the shared
// renderer, over everything. `covered`: under a sheet of its own.
// `terminalFrame`: it copies the frame the terminal drew last, as a stack layer
// does (stack_layer.js), instead of drawing PTT's screen itself.
const showNewPage = (page, { covered = false, terminalFrame = false } = {}) => page.evaluate(async (opts) => {
  const { renderScreen } = await import('/src/js/term_ui.js');
  const { cloneRow } = await import('/src/js/comment_parse.js');
  const { view, buf } = window.__app;
  const over = (el, zIndex) => {
    Object.assign(el.style, { position: 'fixed', inset: '0', margin: '0', zIndex, background: 'black' });
    document.body.appendChild(el);
  };
  const root = document.createElement('div');
  root.className = 'main';
  root.setAttribute('data-stack-layer', 'brandNewPage');
  if (opts.covered) {
    window.__pageCover = document.createElement('div');
    over(window.__pageCover, '100001');
  }
  over(root, '100000');
  renderScreen(buf.lines.map(cloneRow), view.chh, false, false, root,
    opts.terminalFrame ? { ...view.componentScreen.props.enhance, debugRecordButton: false } : { pageState: 0 });
}, { covered, terminalFrame });

// The easy-reading article list of the controlled PTT, at rest; Alpha is an
// article PTT takes for an animation.
async function atList(page) {
  await bootNestedShortcutSearch(page, { startAtMain: true, movies: ['Alpha'] });
  await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0 });
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.surface = 'list';
    window.__app.onData(server.frame(true));
  });
  await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
  await expect.poll(() => page.evaluate(() => window.__app.listSession.state === 'active' && window.__app.commandQueue.idle)).toBe(true);
  await page.evaluate(() => window.__nativeGridGuard.reset());
}

async function openFromMore(page, key) {
  await page.locator('[data-key="__more"]').tap();
  await page.locator(`[data-key="${key}"]`).tap();
}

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

  // A spec can start on a board list, which no reader sees before the login.
  test('a screen after a board list, with no main menu before it, is a hit', async ({ page }) => {
    await bootPhonePtt(page, { kind: 'class', rows: ['Plain'], boardSize: 30, nativeGridGuard: 'off' });
    expect(await hits(page)).toEqual([]);
    // A list that has just come up takes a screen of another kind for a leftover
    // of PTT's and keeps showing its rows (RESUME_GRACE_MS, board_list_session.js):
    // nothing is painted on the grid then, and the guard has nothing to see.
    await page.waitForFunction(() => {
      const list = window.__app.boardListSession;
      return !list._settleEvent(list._collectFacts(null), null).withinResumeGrace;
    });
    await page.evaluate(() => window.__app.onData('\x1b[2J\x1b[Hsome screen\x1b[24;1Hpress a key'));
    await expect.poll(() => hits(page)).toEqual([expect.objectContaining({ surface: 'grid', title: 'some screen' })]);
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

  // The pages known to show PTT's own screen, each with the issue that gives
  // its content an easy-reading presentation. Fixing one removes its ALLOWED
  // entry and its case here.
  const KNOWN_PAGES = [
    { name: 'an animated board entry screen', key: '__boardNotes', kind: 'boardNotes', issue: '#547', state: { notes: 'movie' } },
    { name: "an article's animation", key: '__articleMovie', kind: 'articleMovie', issue: '#547', article: true },
  ];
  for (const { name, key, kind, issue, article, state } of KNOWN_PAGES) {
    test(`${name} opened from More is a hit that waits on ${issue}`, async ({ page }) => {
      await atList(page);
      if (article) {
        await tapCard(page, 'Alpha topic');
        await waitArticle(page, 'Alpha');
        await page.waitForFunction(() => window.__app.articleMovie.offered());
      }
      if (state) await page.evaluate((s) => Object.assign(window.__shortcutServer.state, s), state);
      expect(await hits(page)).toEqual([]);
      await openFromMore(page, key);
      await expect.poll(() => hits(page)).toEqual([expect.objectContaining({ surface: 'page', page: kind })]);
      const [hit] = await hits(page);
      expect(hit.label).toBe(await page.evaluate((k) => window.__i18n(k + '_title'), kind));
      expect(hit.title).not.toBe('');
      expect(allowedIssue(hit)).toBe(issue);
    });
  }

  test("a new page showing PTT's screen is a hit no issue allows, once nothing covers it", async ({ page }) => {
    await atHome(page, { nativeGridGuard: 'off' });
    await showNewPage(page, { covered: true });
    await nextFrames(page, 4);
    expect(await hits(page)).toEqual([]);
    await page.evaluate(() => window.__pageCover.remove());
    await expect.poll(() => hits(page)).toEqual([expect.objectContaining({ surface: 'page', page: 'brandNewPage' })]);
    expect(allowedIssue((await hits(page))[0])).toBeNull();
  });

  test('the same new page with easy reading off is not a hit', async ({ page }) => {
    await atHome(page, { nativeGridGuard: 'off' });
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await showNewPage(page);
    await nextFrames(page, 4);
    expect(await hits(page)).toEqual([]);
  });

  test('an unallowed page fails the test', async ({ page }) => {
    test.fail();
    await atHome(page);
    const judged = nativeGridJudged(page, (hit) => hit.page === 'brandNewPage');
    await showNewPage(page);
    // A guard that does not see the page must not count as the failure this
    // test expects: the test then ends without one, which reports it.
    const seen = await page.waitForFunction(() => window.__nativeGridGuard.hits.length > 0, null, { timeout: 5000 })
      .catch(() => null);
    if (seen) await judged;
  });

  // A stack layer that copies a grid frame is that frame, judged when the
  // terminal drew it: no second hit, and none for a login screen kept past
  // the login (article_gestures.js#_freezeLogin).
  test("a layer's copy of a grid frame is judged as the frame the terminal drew", async ({ page }) => {
    await atHome(page, { nativeGridGuard: 'off' });
    await drawPressAnyKey(page);
    const terminal = [expect.objectContaining({ surface: 'grid', title: 'some screen' })];
    await expect.poll(() => hits(page)).toEqual(terminal);
    await showNewPage(page, { terminalFrame: true });
    await nextFrames(page, 4);
    expect(await hits(page)).toEqual(terminal);
  });

  test("a layer's copy of a screen from before the login is not a hit after it", async ({ page }) => {
    await bootOffline(page, ptt, { nativeGridGuard: 'off' });
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await drawPressAnyKey(page);
    await nextFrames(page, 4);
    await page.evaluate(() => { window.__nativeGridGuard.loggedIn = true; });
    await showNewPage(page, { terminalFrame: true });
    await nextFrames(page, 4);
    expect(await hits(page)).toEqual([]);
  });

  // The list's live layer under a Back swipe is a copy too, of an easy-reading
  // screen. PTT's answer is held, so the layer stays up, usable, for the guard
  // to judge.
  test('an easy-reading article over its list, and the list revealed by a Back swipe, are no hit', async ({ page }) => {
    await atList(page);
    await tapCard(page, 'Alpha topic');
    await waitArticle(page, 'Alpha');
    await page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
    const box = await page.locator('.main:not([data-stack-layer])').boundingBox();
    const y = box.y + box.height / 2;
    const layer = page.locator('[data-stack-layer="articleList"]:not([data-stack-parked])');
    const contact = await beginArticleTouch(page, { x: box.x + 20, y });
    await contact.move({ x: box.x + 36, y });
    await contact.move({ x: box.x + 200, y });
    await expect(layer).toBeVisible();
    await contact.move({ x: box.x + box.width - 20, y });
    await contact.release();
    await expect(layer).not.toHaveAttribute('aria-hidden');
    await nextFrames(page, 4);
    await expect(layer).toBeVisible();
    expect(await hits(page)).toEqual([]);
    await page.evaluate(() => window.__shortcutServer.releaseResponses());
    await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
    await expect(layer).toHaveCount(0);
    expect(await hits(page)).toEqual([]);
  });
});
