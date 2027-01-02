const { test, expect } = require('@playwright/test');
const { gestureSent } = require('../helpers/article_gestures');
const {
  bootNestedShortcutSearch, nestedSessionAfterLogin, nativeBack, visibleText, waitArticle, waitList, readToMiddle, topLine, tapShortcut,
  tapCard, disconnectAndReconnect, hinted
} = require('../helpers/article_shortcut_search');
const { waitConnected } = require('../helpers/replay');
const { pauseClockNow } = require('../helpers/clock');
const { MAIN, watchReveals, revealedSinceWatch, recordHints } = require('../helpers/stack_routes');
const ptt = require('../helpers/ptt');

// Search trail through interruption (docs/article-swipe-drawer-spec.md): the
// complete app with real touch, a controlled PTT board, a real socket close
// and reconnect, and a real page reload with the state the app stored.

const RESTORED = 'Search trail restored';
const INACTIVE = 'The search trail was not restored';
const RESUME_FAILED = 'The previous search results could not be restored';
const bodyText = page => page.locator('body').innerText();

// Use one advancing clock across documents: expiry and idle budgets both depend
// on Date.now(), so freezing Date while timers run would invalidate the fixture.
test.beforeEach(async ({ page }) => {
  // Each test logs in once more, several search again: near a minute on a loaded machine.
  test.setTimeout(120000);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
});

async function reloadForRecovery(page) {
  // Keep the save/read boundary at one clock time. Renderer-local advancing
  // clocks can otherwise replay a newly saved timestamp slightly in the future.
  await pauseClockNow(page);
  await page.reload();
  await page.clock.resume();
  await waitConnected(page);
}

async function reloadAndLogin(page, session = {}) {
  await reloadForRecovery(page);
  await nestedSessionAfterLogin(page, session);
}

// After a reload the browser's Back traverses history entries the previous
// page left behind, which the back guard does not own; use the keyboard Back.
const keyboardBack = page => ptt.sendKey(page, 'ArrowLeft');

// Native search results show before the list returns to easy reading. Until
// then the reading record holds the list as it was when the native screen
// started, so a reload in between restores the newest results instead.
const easyReadingList = page => expect.poll(() => page.evaluate(() => window.__app.listSession.state)).toBe('active');

test('ordinary article recovery without searches restores a known article and reading position', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  // Set up a verified article identity through the actual navigation owner;
  // unlike shortcut tests, no search or search trail is involved.
  await page.evaluate(() => window.__app.aidNavigation.startResume({
    kind: 'article', board: 'Test', aid: '1gIeu-3A'
  }));
  await waitArticle(page, 'Alpha');
  const position = await readToMiddle(page);
  await disconnectAndReconnect(page);
  await waitArticle(page, 'Alpha');
  await expect.poll(() => topLine(page)).toBe(position);
});

test('ordinary list recovery without searches restores its board and selection', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await keyboardBack(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await ptt.sendKey(page, 'Home');
  await expect.poll(() => page.evaluate(() => window.__app.listSession.readingPosition()?.cursorNum)).toBe(1);
  await disconnectAndReconnect(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await expect.poll(() => page.evaluate(() => window.__app.listSession.readingPosition()?.cursorNum)).toBe(1);
});

// PTT cannot be brought back to an article whose code it never showed (#587): the
// article stays with its list below it, and only the Back sends PTT to the board.
test('an article without a known identity stays over the reconnect, and Back shows its list without searches', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await keyboardBack(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await tapCard(page, '[Talk] Alpha topic');
  await waitArticle(page, 'Alpha');
  await recordHints(page);
  await disconnectAndReconnect(page);
  const kept = page.locator('[data-stack-layer]:not([data-stack-parked])');
  await expect(kept).toContainText('Alpha line 04:');
  await expect.poll(() => hinted(page, 'PTT is no longer on this article; go back and open it again')).toBe(true);
  // What the new login sent: the record of keys starts again with it.
  expect(await gestureSent(page)).not.toContain('sTest\r');
  await nativeBack(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await expect(kept).toHaveCount(0);
  const sent = await gestureSent(page);
  expect(sent).toContain('sTest\r');
  // No search was made for it: neither by author nor by title.
  expect(sent).not.toMatch(/sTest\r[^]*[aZ?\/]/);
});

test('ordinary article recovery on reopening shows the countdown and restores the known article', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await page.evaluate(() => window.__app.aidNavigation.startResume({
    kind: 'article', board: 'Test', aid: '1gIeu-3A'
  }));
  await waitArticle(page, 'Alpha');
  const position = await readToMiddle(page);
  await reloadAndLogin(page);
  await expect(page.locator('#resumeLastPlace')).toBeVisible();
  await expect(page.locator('#resumeLastPlace')).toContainText('Test');
  await waitArticle(page, 'Alpha');
  await expect.poll(() => topLine(page)).toBe(position);
});

test('a page torn down without lifecycle events reopens at the position scrolled to', async ({ page }) => {
  // Android can discard the WebView without pagehide, visibilitychange or
  // beforeunload; the app's own listeners for them never run.
  await page.addInitScript(() => {
    for (const type of ['pagehide', 'visibilitychange', 'beforeunload'])
      window.addEventListener(type, event => event.stopImmediatePropagation(), true);
  });
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await page.evaluate(() => window.__app.aidNavigation.startResume({
    kind: 'article', board: 'Test', aid: '1gIeu-3A'
  }));
  await waitArticle(page, 'Alpha');
  const position = await readToMiddle(page);
  // Past the scroll checkpoint's bounded delay.
  await page.clock.runFor(1000);
  await reloadAndLogin(page);
  await waitArticle(page, 'Alpha');
  await expect.poll(() => topLine(page)).toBe(position);
});

test('ordinary list recovery on reopening shows the countdown and restores the board', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await keyboardBack(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await reloadAndLogin(page);
  await expect(page.locator('#resumeLastPlace')).toBeVisible();
  await expect(page.locator('#resumeLastPlace')).toContainText('Test');
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
});

for (const kind of ['author', 'thread']) {
  test(`reopening from ${kind} shortcut results reconstructs them without Back`, async ({ page }) => {
    await bootNestedShortcutSearch(page, { loggedIn: true });
    const position = await readToMiddle(page);
    await tapShortcut(page, kind);
    await waitList(page, { has: ['Alpha topic'], lacks: ['Delta topic'] });
    await easyReadingList(page);

    await reloadAndLogin(page);
    await waitList(page, { has: ['Alpha topic'], lacks: ['Delta topic'] });
    if (kind === 'author') await page.screenshot({ path: test.info().outputPath('restored-author-results.png') });
    // The list returning to easy reading keeps explaining the recovery rather
    // than replacing it with its generic notice.
    await easyReadingList(page);
    await expect(page.locator('.ListHint')).toContainText(RESTORED);
    await keyboardBack(page);
    await waitArticle(page, 'Alpha');
    await expect.poll(() => topLine(page)).toBe(position);
  });
}

for (const legacyCaptions of [false, true]) {
  test(`reopening ordinary title and author results reapplies every filter without Back (legacy: ${legacyCaptions})`, async ({ page }) => {
    await bootNestedShortcutSearch(page, { loggedIn: true, legacyCaptions });
    await keyboardBack(page);
    await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
    for (const [key, value] of [['/', 'Beta'], ['a', 'bob']]) {
      await ptt.sendKey(page, key);
      const input = page.locator('input[name="searchKeyword"]');
      await input.fill(value);
      await input.press('Enter');
      await expect.poll(() => page.evaluate(() => !window.__app.searchInFlight)).toBe(true);
    }
    await waitList(page, { has: ['Re: [Talk] Beta topic'], lacks: ['alice', 'Alpha topic', 'Delta topic'] });

    await reloadAndLogin(page, { legacyCaptions });
    await waitList(page, { has: ['Re: [Talk] Beta topic'], lacks: ['alice', 'Alpha topic', 'Delta topic'] });
    // Ordinary results have no source article to restore.
    await keyboardBack(page);
    await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  });
}

// Inspect the rendered card relative to the real scrolling viewport as well as
// the owner's logical position; a restored cursor alone is not viewport proof.
// The results are the live page; the full list stays below them as a parked
// live layer (#303).
const RESULTS_VIEW = `${MAIN} .listBodyView`;
const resultViewport = (page, title) => page.locator(RESULTS_VIEW).evaluate((viewport, title) => {
  const card = [...viewport.querySelectorAll('.listCard')].find(node => node.textContent.includes(title));
  return {
    position: window.__app.listSession.readingPosition(),
    offset: card ? card.getBoundingClientRect().top - viewport.getBoundingClientRect().top : null
  };
}, title);

for (const removedBeforeAnchor of [false, true]) {
  test(`reopening long search results restores the visible card and within-row offset (earlier deletion: ${removedBeforeAnchor})`, async ({ page }) => {
    const extraArticles = 40;
    const title = '[Talk] Extra topic 12';
    await bootNestedShortcutSearch(page, { loggedIn: true, extraArticles });
    await keyboardBack(page);
    await waitList(page, { has: ['Alpha topic'] });
    // This initial list starts at its oldest entry; background fill only goes
    // toward older rows. The search below starts at the newest matching entry.
    await ptt.sendKey(page, '/');
    const input = page.locator('input[name="searchKeyword"]');
    await input.fill('topic');
    await input.press('Enter');
    await waitList(page, { has: [title] });
    await expect.poll(() => page.evaluate(() => window.__app.buf.listLineNums.length)).toBe(44);
    const viewport = page.locator(RESULTS_VIEW);
    await viewport.evaluate((element, title) => {
      const card = [...element.querySelectorAll('.listCard')].find(node => node.textContent.includes(title));
      const bounds = card.getBoundingClientRect();
      element.scrollTop += bounds.top - element.getBoundingClientRect().top + bounds.height / 4;
    }, title);
    await expect.poll(async () => (await resultViewport(page, title)).position.topNum).toBe(16);
    const before = await resultViewport(page, title);
    expect(before.position.scrollFrac).toBeGreaterThan(1);
    expect(before.offset).toBeLessThan(-1);
    await expect.poll(() => page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('pttchrome.rendererResume.v1'));
      return saved?.plan.searchPosition?.num;
    })).toBe(16);

    await reloadAndLogin(page, {
      extraArticles,
      deleted: removedBeforeAnchor ? ['1gIeu-3B'] : []
    });
    await waitList(page, { has: [title] });
    const restoredNum = removedBeforeAnchor ? 15 : 16;
    await expect.poll(async () => (await resultViewport(page, title)).position.topNum, { timeout: 15000 }).toBe(restoredNum);
    await expect.poll(async () => Math.abs((await resultViewport(page, title)).position.scrollFrac - before.position.scrollFrac)).toBeLessThan(1);
    await expect.poll(async () => Math.abs((await resultViewport(page, title)).offset - before.offset)).toBeLessThan(2);
  });
}

test('disconnecting from shortcut results reconstructs them before reactivating Back', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  const position = await readToMiddle(page);
  await tapShortcut(page, 'author');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await disconnectAndReconnect(page);
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await nativeBack(page);
  await waitArticle(page, 'Alpha');
  await expect.poll(() => topLine(page)).toBe(position);
});

test('ordinary recommendation search resumes without using old result numbers', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await keyboardBack(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await ptt.sendKey(page, 'Z');
  const input = page.locator('input[name="searchKeyword"]');
  await input.fill('25');
  await input.press('Enter');
  await waitList(page, { has: ['Re: [Talk] Beta topic', 'Delta topic'], lacks: ['alice', 'Alpha topic'] });
  await reloadAndLogin(page);
  await waitList(page, { has: ['Re: [Talk] Beta topic', 'Delta topic'], lacks: ['alice', 'Alpha topic'] });
});

test('reopening nested thread results preserves the parent results and source position', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  const position = await readToMiddle(page);
  await tapShortcut(page, 'author');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await tapCard(page, '[Talk] Beta topic');
  await waitArticle(page, 'Beta');
  await tapShortcut(page, 'thread');
  await waitList(page, { has: ['Re: [Talk] Beta topic'], lacks: ['Alpha topic'] });
  await reloadAndLogin(page);
  await waitList(page, { has: ['Re: [Talk] Beta topic'], lacks: ['Alpha topic'] });
  await keyboardBack(page);
  await waitArticle(page, 'Beta');
  await keyboardBack(page);
  await waitList(page, { has: ['Alpha topic', '□ [Talk] Beta topic'], lacks: ['Re: [Talk] Beta topic'] });
  await keyboardBack(page);
  await waitArticle(page, 'Alpha');
  await expect.poll(() => topLine(page)).toBe(position);
});

for (const kind of ['author', 'thread']) {
  test(`unavailable ${kind} recovery stops without activating stale history or retrying`, async ({ page }) => {
    await bootNestedShortcutSearch(page, { loggedIn: true });
    await tapShortcut(page, kind);
    await waitList(page, { has: ['Alpha topic'], lacks: ['Delta topic'] });
    await reloadAndLogin(page, { deleted: kind === 'author' ? ['1gIeu-3A', '1gIeu-3B'] : ['1gIeu-3A'] });
    await expect.poll(() => bodyText(page)).toContain(RESUME_FAILED);
    await waitList(page, { has: ['Delta topic'], lacks: ['Alpha topic'] });
    const sent = await gestureSent(page);
    expect(sent.match(kind === 'author' ? /alice\r/g : /#1gIeu-3A\r/g)).toHaveLength(1);
    if (kind === 'thread') expect(sent).not.toContain('S');
    await keyboardBack(page);
    await expect.poll(() => visibleText(page)).toContain('主功能表');
  });
}

// A -> same author -> B -> same thread -> B's results -> Back reopens B by AID.
async function reopenNestedSource(page) {
  await tapShortcut(page, 'author');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await tapCard(page, '[Talk] Beta topic');
  await waitArticle(page, 'Beta');
  await tapShortcut(page, 'thread');
  await waitList(page, { has: ['Re: [Talk] Beta topic'], lacks: ['Alpha topic'] });
  await nativeBack(page);
  await waitArticle(page, 'Beta');
}

test('disconnection in a result article keeps the trail through login and returns to the source position', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  const position = await readToMiddle(page);
  await tapShortcut(page, 'author');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await tapCard(page, '[Talk] Beta topic');
  await waitArticle(page, 'Beta');

  // The result article has no free identity, so recovery returns to the full
  // board list; passing the main menu and board entry does not clear the trail.
  await disconnectAndReconnect(page);
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await expect.poll(() => bodyText(page)).toContain(RESTORED);

  await nativeBack(page);
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  await nativeBack(page);
  await waitArticle(page, 'Alpha');
  await expect.poll(() => topLine(page)).toBe(position);
});

test('a reload in a reopened nested source restores it by AID and keeps unwinding', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  const position = await readToMiddle(page);
  await reopenNestedSource(page);

  await reloadAndLogin(page);
  await expect(page.locator('#resumeLastPlace')).toBeVisible();
  await waitArticle(page, 'Beta');
  await expect.poll(() => bodyText(page)).toContain(RESTORED);

  // The page stack is not saved: no page from before the reload is revealed,
  // and each Back waits for PTT as without a stack (#35).
  await watchReveals(page);
  await keyboardBack(page);
  await waitList(page, { has: ['Alpha topic', '□ [Talk] Beta topic'], lacks: ['Re: [Talk] Beta topic', 'Delta topic'] });
  await keyboardBack(page);
  await waitArticle(page, 'Alpha');
  await expect.poll(() => topLine(page)).toBe(position);
  expect(await revealedSinceWatch(page)).toBe(false);
});

test('a source deleted while disconnected stops on its board list and leaves the trail inactive', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await reopenNestedSource(page);

  await disconnectAndReconnect(page, { deleted: ['1gIeu-3B'] });
  await expect.poll(() => bodyText(page), { timeout: 15000 }).toContain(INACTIVE);
  await waitList(page, { has: ['Alpha topic', 'Re: [Talk] Beta topic'] });

  // No retry and no trail: Back is the ordinary list exit.
  const sent = (await gestureSent(page)).length;
  await nativeBack(page);
  await expect.poll(async () => (await gestureSent(page)).slice(sent)).toBe('\x1b[D');
  await expect.poll(() => visibleText(page)).toContain('主功能表');
  expect((await gestureSent(page)).slice(sent)).toBe('\x1b[D');
});

test('canceling the resume after a reload drops the trail without a notice', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await tapShortcut(page, 'author');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });

  // Hold the clock while the open-resume countdown is showing, so a loaded
  // machine cannot let it expire before the reader's tap.
  await reloadForRecovery(page);
  await pauseClockNow(page);
  await nestedSessionAfterLogin(page);
  // Past the main menu's settle, well inside the 3 s countdown. Without My
  // Favorites there is no home: the reader taps the app bar's title instead.
  await page.clock.runFor(1500);
  await expect(page.locator('#resumeLastPlace')).toBeVisible();
  await page.locator('#mobileAppBar .mobileAppBarTitle').tap();
  await expect(page.locator('#resumeLastPlace')).toBeHidden();
  await page.clock.resume();
  // Past the countdown: the reader chose to stay, so nothing explains the trail.
  await page.clock.runFor(5000);
  expect(await page.evaluate(() => window.__app.reconnectResume.hasPending())).toBe(false);
  expect(await bodyText(page)).not.toContain(INACTIVE);
  expect(await bodyText(page)).not.toContain(RESTORED);
  expect(await gestureSent(page)).not.toContain('sTest');
});

// The easy-reading list names its board in the app bar.
const APP_BAR_TITLE = '#mobileAppBar .mobileAppBarTitle';

test('a user board switch clears the stored trail before a reload', async ({ page }) => {
  await bootNestedShortcutSearch(page, { loggedIn: true });
  await tapShortcut(page, 'author');
  await waitList(page, { has: ['Alpha topic', 'Beta topic'], lacks: ['Delta topic'] });
  // The reader moves to another board.
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.board = 'Other';
    server.state.filter = null;
    window.__app.onData(server.frame());
  });
  await expect(page.locator(APP_BAR_TITLE)).toHaveText('Other');

  await reloadAndLogin(page);
  await expect(page.locator(APP_BAR_TITLE)).toHaveText('Other');
  await expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active)).toBe(true);
  const text = await bodyText(page);
  expect(text).not.toContain(RESTORED);
  expect(text).not.toContain(INACTIVE);
  // The restored board shows natively at first; after a quiet moment list easy
  // reading takes it back with jumps and fills of its own. Wait for that, or on
  // a slow machine they land in the bytes measured for Back (#174).
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    return app.listSession.state === 'active' && app.commandQueue.idle && !app.buf._settleTimer;
  })).toBe(true);
  const selected = await page.evaluate(() => window.__app.listSession._selectedNum);
  const sent = (await gestureSent(page)).length;
  await keyboardBack(page);
  await expect.poll(() => visibleText(page)).toContain('主功能表');
  // Back is the ordinary list exit: at most the leave's jump that parks PTT's
  // cursor on the selected article, then ←.
  expect(['\x1b[D', `${selected}\r\f\x1b[D`]).toContain((await gestureSent(page)).slice(sent));
});
