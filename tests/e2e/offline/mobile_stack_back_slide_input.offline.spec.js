// Input made while the page left by Back is still sliding away (#459). The
// page Back revealed is live from the moment Back is made: what the reader
// does on the part of it that shows is done, or remembered until PTT has
// followed, exactly as after the slide. The page sliding away takes nothing.
//
// The slide is held on its way (helpers/held_slide.js), so each input lands
// during it on any machine. PTT is the controlled one of helpers/phone_ptt.js.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, boardCard, cardWith, tapCard, tapAt, pttWhere, holdPtt, holdFrom, setLatency, stopLimits, releasePtt, heldAnswers, sentCount, sentSince,
  quiet, androidBack, swipeBack, MAIN
} = require('../helpers/phone_ptt');
const { beginArticleTouch, revealArticleDrawer } = require('../helpers/article_gestures');
const { installPaintedFrameProbe } = require('../helpers/layout');
const { SLIDE_MS, holdSlides, slideHeld, releaseSlides } = require('../helpers/held_slide');
const { recordHints, recordedHints, recordKeys } = require('../helpers/stack_routes');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive } = require('../helpers/thread_jump');
const { lateSlides, lateSlideCount } = require('../helpers/late_slide');

const BOARD = 'Topics';
const WORLD = { kind: 'class', rows: [BOARD, 'Other', 'Third'], boardSize: 30, latency: 30 };
const HOME = { home: { favorites: ['Plain', 'Other', 'Third'] }, boardSize: 30, latency: 30 };
const topic = id => `${BOARD} topic ${id}`;
const body = id => `Body of article ${id} by`;
const LEFT = '\x1b[D';
const FORBIDDEN = /開啟文章中|處理中|逾時|開啟文章失敗|離開本站|開不了看板|沒有開出|PTT 沒有跟著|PTT did not follow|PTT 尚未就緒|PTT was not ready/;
const NOT_FOLLOWED = /PTT 沒有跟著回到這一頁|PTT did not follow/;
const SILENT = /PTT 沒有回應，剛才的操作未執行|PTT did not answer; your last action was not run/;

const stackIdle = page => expect.poll(() => page.evaluate(() => {
  const app = window.__app;
  return !app.navigationStack.handoff && !app.articleGestures.entry && !app.articleHold.held &&
    !document.querySelector('.stackUnderlay, .stackMoving') && app.commandQueue.idle && !app.aidNavigation.active;
}), 'no page is moving and nothing is under way', { timeout: 15000 }).toBe(true);
const settled = async page => { await quiet(page); await stackIdle(page); };

// Where a finger taps `card`, in the left half of the screen: the page left
// has slid clear of there by the time the slide is held.
async function leftPart(page, card) {
  const box = await card.boundingBox();
  expect(box.x + 70, 'the card is clear of the page left').toBeLessThan(page.viewportSize().width / 2);
  return { x: Math.round(box.x + 70), y: Math.round(box.y + box.height / 2) };
}
const listShows = (page, text) => expect(page.locator(`${MAIN} .listCard`).filter({ hasText: text })).toHaveCount(1);

async function openTopic(page, id) {
  await tapCard(page, cardWith(page, topic(id)));
  await expect(page.locator(MAIN)).toContainText(body(id));
  await settled(page);
}
async function openBoard(page, name) {
  await tapCard(page, boardCard(page, name));
  await listShows(page, `${name} topic 30`);
  await settled(page);
}

// Each kind of page Back reveals. `boot` ends on the page above it and
// returns where on the revealed page the reader taps; `level`: where PTT is
// before Back; `opened`: the page that tap opens; `leave`: the first key a
// Back from the page above sends; `slow`: PTT's time to answer, in ms. An open
// from a list fails past 850 ms, with or without a Back before it (#446).
const REVEALED = {
  'an article list': {
    layer: 'articleList',
    level: { surface: 'article' },
    leave: LEFT,
    slow: 700,
    async boot(page) {
      await bootPhonePtt(page, WORLD);
      await openBoard(page, BOARD);
      const at = await leftPart(page, cardWith(page, topic(28)));
      await openTopic(page, 25);
      return at;
    },
    async opened(page) {
      await expect(page.locator(MAIN)).toContainText(body(28), { timeout: 15000 });
      await settled(page);
      expect(await pttWhere(page)).toMatchObject({ surface: 'article', board: BOARD });
    }
  },
  'a board list': {
    layer: 'boardList',
    level: { surface: 'articleList', board: BOARD },
    leave: LEFT,
    slow: 700,
    async boot(page) {
      await bootPhonePtt(page, WORLD);
      const at = await leftPart(page, boardCard(page, 'Other'));
      await openBoard(page, BOARD);
      return at;
    },
    async opened(page) {
      await expect(page.locator(`${MAIN} .listCard`).filter({ hasText: 'Other topic 30' })).toHaveCount(1, { timeout: 15000 });
      await settled(page);
      expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: 'Other' });
    }
  },
  'the home dashboard': {
    layer: 'home',
    level: { surface: 'articleList', board: 'Other' },
    // The list puts PTT's cursor on its selected row before it leaves.
    leave: '30\r',
    slow: 1000,
    async boot(page) {
      await bootPhonePtt(page, HOME);
      const at = await leftPart(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
      await tapAt(page, page.locator('#homeDashboard [data-home-board="Other"]'));
      await listShows(page, 'Other topic 30');
      await settled(page);
      return at;
    },
    async opened(page) {
      await expect(page.locator(`${MAIN} .listCard`).filter({ hasText: 'Plain topic 30' })).toHaveCount(1, { timeout: 15000 });
      await settled(page);
      expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: 'Plain' });
    }
  }
};
const LIST = REVEALED['an article list'];

// Android's edge gesture and its Back button both reach the page as the
// history's Back (history_back_guard.js).
const BACKS = {
  'Android\'s Back': androidBack,
  'the ← key': page => page.keyboard.press('ArrowLeft'),
  'a swipe right': swipeBack
};

// Back, held on its slide, PTT silent unless `silent` is off.
async function backHeld(page, back = androidBack, { silent = true } = {}) {
  await recordHints(page);
  await stopLimits(page);
  if (silent) await holdPtt(page);
  await holdSlides(page);
  await back(page);
  await slideHeld(page);
}
// The main view's copy has a page per tab and the strip: its tab in view.
const shownLayer = (page, kind) => page.locator(`[data-stack-layer="${kind}"]:not([data-stack-parked]):not(.mainViewTabs, .mainViewPage[inert])`);
const noHints = async page => expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h)), 'no message').toEqual([]);

for (const [name, revealed] of Object.entries(REVEALED)) {
  test.describe(`${name} revealed`, () => {
    for (const [how, back] of Object.entries(BACKS)) {
      test(`a tap during the slide after ${how} opens what it touched, once PTT has followed`, async ({ page }) => {
        const at = await revealed.boot(page);
        await backHeld(page, back);
        const before = await sentCount(page);
        await page.touchscreen.tap(at.x, at.y);
        expect(await sentSince(page, before), 'PTT gets nothing during the slide').toEqual([]);
        await releaseSlides(page);
        await expect(shownLayer(page, revealed.layer)).toBeVisible();
        await expect.poll(() => heldAnswers(page), 'PTT was sent the Back').toBeGreaterThan(0);
        expect(await sentSince(page, before), 'and nothing else').toEqual([revealed.leave]);
        await releasePtt(page);
        await revealed.opened(page);
        await noHints(page);
      });
    }

    for (const [speed, latency] of [['quickly', 10], ['slowly', revealed.slow]]) {
      test(`a tap during the slide, PTT answering ${speed}`, async ({ page }) => {
        const at = await revealed.boot(page);
        await setLatency(page, latency);
        await backHeld(page, androidBack, { silent: false });
        await page.touchscreen.tap(at.x, at.y);
        await releaseSlides(page);
        await releasePtt(page);
        await revealed.opened(page);
        await noHints(page);
      });
    }
  });
}

test('PTT never answers the Back: the tap made during the slide is not run, with the message, and the page stays', async ({ page }) => {
  const at = await LIST.boot(page);
  await recordHints(page);
  await holdPtt(page);
  await holdSlides(page);
  await androidBack(page);
  await slideHeld(page);
  await page.touchscreen.tap(at.x, at.y);
  await releaseSlides(page);
  await expect.poll(async () => (await recordedHints(page)).length, { timeout: 12000 }).toBeGreaterThan(0);
  expect(await recordedHints(page), 'one message says both').toEqual([expect.stringMatching(SILENT)]);
  await expect(shownLayer(page, 'articleList')).toBeVisible();
});

test('a finger down during the slide and up after it acts on the row it went down on', async ({ page }) => {
  const at = await LIST.boot(page);
  await backHeld(page);
  const contact = await beginArticleTouch(page, at);
  await releaseSlides(page);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await releasePtt(page);
  await quiet(page);
  await expect(shownLayer(page, 'articleList'), 'the page stays under the finger').toBeVisible();
  await contact.release({ pause: false });
  await LIST.opened(page);
  await noHints(page);
});

test('a tap on the page sliding away does nothing, there or on the page under it', async ({ page }) => {
  const at = await LIST.boot(page);
  const far = { x: page.viewportSize().width - 20, y: at.y };
  await backHeld(page);
  await page.touchscreen.tap(far.x, far.y);
  // One that lands on it and lifts once it is gone, over a row.
  const contact = await beginArticleTouch(page, far);
  await releaseSlides(page);
  await expect.poll(() => page.locator(MAIN).evaluate(main => main.getBoundingClientRect().left - innerWidth), 'the page left is gone').toBeGreaterThan(-1);
  await contact.release({ pause: false });
  const before = await sentCount(page);
  await releasePtt(page);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
  expect((await sentSince(page, before)).filter(k => k.includes('\r'))).toEqual([]);
  await noHints(page);
});

// Desktop Chromium's touch hold sends no contextmenu (mobile_list_cards), so
// the event the phone sends is made on what the finger is on.
const longPressAt = (page, at) => page.evaluate(({ x, y }) => {
  const under = document.elementFromPoint(x, y);
  under.dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'touch', clientX: x, clientY: y }));
}, at);
const MENU = '[data-sheet="context"] [data-cmenu="markReadUnread"]';

test('a long press during the slide opens the menu of the row under the finger', async ({ page }) => {
  const at = await LIST.boot(page);
  await backHeld(page);
  await longPressAt(page, at);
  await expect(page.locator(MENU)).toBeVisible();
  await releaseSlides(page);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await expect(page.locator(MENU), 'the menu stays').toBeVisible();
  await releasePtt(page);
  await quiet(page);
  await expect(page.locator(MENU)).toBeVisible();
  await noHints(page);
});

test('a long press on the page sliding away opens no menu', async ({ page }) => {
  const at = await LIST.boot(page);
  await backHeld(page);
  const far = { x: page.viewportSize().width - 20, y: at.y };
  const contact = await beginArticleTouch(page, far);
  await longPressAt(page, far);
  await releaseSlides(page);
  await contact.release({ pause: false });
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await expect(page.locator('[data-sheet="context"]')).toHaveCount(0);
});

// The number of the article the list has selected.
const cursorOn = page => page.locator(`${MAIN} .listCard`).filter({ has: page.locator('.listCardCursor', { hasText: /\S/ }) }).locator('.listCardNum').allTextContents()
  .then(nums => nums.map(num => Number(/\d+/.exec(num)?.[0])));

test('keys during the slide, from the keyboard and the toolbar, reach PTT in the order made', async ({ page }) => {
  await LIST.boot(page);
  await page.locator('#mobileToolbar [data-key="__keys"]').tap();
  await backHeld(page, page => page.locator('.mobileKeypadKey[data-key="ArrowLeft"]').tap());
  await recordKeys(page);
  await expect(page.locator('#mobileToolbar [data-key="__end"]'), 'the toolbar is the revealed list\'s').toBeEnabled();
  await page.keyboard.press('ArrowUp');
  await page.locator('.mobileKeypadKey[data-key="ArrowUp"]').tap();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowDown');
  await releaseSlides(page);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await releasePtt(page);
  await expect.poll(() => page.evaluate(() => window.__keys.filter(([, waiting]) => !waiting).map(([key]) => key)))
    .toEqual(['ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowDown']);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
  // From the article left, 25: three up, one down.
  await expect.poll(() => cursorOn(page), 'each key moved the selection').toEqual([23]);
  await noHints(page);
});

const refreshes = page => page.evaluate(() => {
  const { screenRefresh } = window.__app;
  const run = screenRefresh.refresh;
  window.__refreshes = [];
  screenRefresh.refresh = function (how) {
    window.__refreshes.push([how, this.target()?.kind]);
    return run.call(this, how);
  };
});

test('a pull during the slide refreshes the revealed list, once PTT has followed', async ({ page }) => {
  const at = await REVEALED['a board list'].boot(page);
  await refreshes(page);
  await backHeld(page);
  const contact = await beginArticleTouch(page, at);
  for (let dy = 40; dy <= 280; dy += 40) await contact.move({ x: at.x, y: at.y + dy });
  await contact.release();
  expect(await page.evaluate(() => window.__refreshes)).toEqual([['pull', 'revealed']]);
  await releaseSlides(page);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  const before = await sentCount(page);
  await releasePtt(page);
  await settled(page);
  expect((await sentSince(page, before)).length, 'the list is read again').toBeGreaterThan(0);
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  await noHints(page);
});

// Class list, article list, article: three pages stacked.
const TOPS = { list: `${MAIN} .listCard[data-list-board="Other"]` };

test('a second Back during the slide shows the page below at once, and PTT follows both', async ({ page }) => {
  await LIST.boot(page);
  await backHeld(page);
  await androidBack(page);
  await expect(shownLayer(page, 'boardList'), 'the class list shows during the slide').toBeVisible();
  await releaseSlides(page);
  await releasePtt(page);
  await settled(page);
  await expect(page.locator(TOPS.list)).toBeVisible();
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  await noHints(page);
});

test('a swipe right on the revealed page during the slide leaves it too', async ({ page }) => {
  const at = await LIST.boot(page);
  await backHeld(page, swipeBack);
  const contact = await beginArticleTouch(page, { x: 20, y: at.y });
  await contact.move({ x: 60, y: at.y });
  await contact.move({ x: 200, y: at.y });
  await expect(shownLayer(page, 'boardList'), 'the class list shows under the finger').toBeVisible();
  await contact.move({ x: page.viewportSize().width - 20, y: at.y });
  await contact.release();
  await releaseSlides(page);
  await releasePtt(page);
  await settled(page);
  await expect(page.locator(TOPS.list)).toBeVisible();
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  await noHints(page);
});

test('two Backs, then a tap, all during the slide: the tap opens its row on the last page shown', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  const at = await leftPart(page, boardCard(page, 'Other'));
  await openBoard(page, BOARD);
  await openTopic(page, 25);
  await backHeld(page);
  await androidBack(page);
  await page.touchscreen.tap(at.x, at.y);
  await releaseSlides(page);
  await releasePtt(page);
  await REVEALED['a board list'].opened(page);
  await noHints(page);
});

// Each title painted on the App Bar on its way, with how much of it showed.
async function recordSlidingBars(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    const seen = window.__bars = {};
    window.__paintedFrame.add(() => {
      const bar = document.getElementById('mobileAppBar');
      if (!bar?.classList.contains('stackMoving') || !document.querySelector('.stackUnderlay')) return;
      const title = bar.querySelector('.mobileAppBarTitle');
      const shows = Math.round(innerWidth - title.getBoundingClientRect().left);
      if (shows > 0) seen[title.textContent] = Math.max(seen[title.textContent] || 0, shows);
    });
  });
}
const slidingBars = page => page.evaluate(() => window.__bars);

test('the App Bar sliding away stays the one of the page left; the toolbar is the revealed page\'s', async ({ page }) => {
  await LIST.boot(page);
  const bar = page.locator('#mobileAppBar .mobileAppBarTitle');
  const left = await bar.textContent();
  await recordSlidingBars(page);
  await backHeld(page);
  await expect(page.locator('#mobileToolbar [data-key="__end"]')).toBeEnabled();
  await expect(page.locator('.stackUnderlayTitle')).toContainText(BOARD);
  await releaseSlides(page);
  await releasePtt(page);
  await settled(page);
  expect(await slidingBars(page)).toEqual({ [left]: expect.any(Number) });
  await expect(bar).toContainText(BOARD);
});

test('the slide ends late, as on a busy phone: the App Bar stays the one of the page left until it is gone', async ({ page }) => {
  await LIST.boot(page);
  const bar = page.locator('#mobileAppBar .mobileAppBarTitle');
  const left = await bar.textContent();
  await recordSlidingBars(page);
  await lateSlides(page);
  await androidBack(page);
  await expect(bar).toContainText(BOARD);
  await settled(page);
  expect(await lateSlideCount(page), 'the slide came late').toBeGreaterThan(0);
  expect(await slidingBars(page)).toEqual({ [left]: expect.any(Number) });
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
});

test('a comment bar always open under the article goes as Back is made: the row it covered takes the tap', async ({ page }) => {
  await LIST.boot(page);
  await ptt.applyPrefs(page, { mobileCommentBarFold: false });
  const bar = page.locator('#commentBar');
  await expect(bar).toBeVisible();
  await settled(page);
  const box = await bar.boundingBox();
  const at = { x: Math.round(box.x + 70), y: Math.round(box.y + box.height / 2) };
  await backHeld(page);
  await expect(bar).toHaveCount(0);
  const id = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).closest('[data-stack-layer] .listCard')?.textContent.match(/ topic (\d+)/)?.[1], at);
  expect(id, 'a row of the revealed list lies where the bar was').toBeTruthy();
  await page.touchscreen.tap(at.x, at.y);
  await releaseSlides(page);
  await expect.poll(() => heldAnswers(page), 'PTT was sent the Back').toBeGreaterThan(0);
  await expect(bar, 'PTT still shows the article').toHaveCount(0);
  await releasePtt(page);
  await expect(page.locator(MAIN)).toContainText(body(id), { timeout: 15000 });
  await expect(bar).toBeVisible();
  await settled(page);
  await noHints(page);
});

test('the screen widens during the slide: the Back goes on, and the page left ends clear of it', async ({ page }) => {
  await LIST.boot(page);
  await backHeld(page);
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: width + 200, height });
  await releaseSlides(page);
  await expect.poll(() => heldAnswers(page), 'PTT was sent the Back').toBeGreaterThan(0);
  await expect.poll(() => page.locator(MAIN).evaluate(main => main.getBoundingClientRect().left - innerWidth)).toBeGreaterThan(-1);
  await expect(shownLayer(page, 'articleList')).toBeVisible();
  await releasePtt(page);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
});

test('PTT changes its screen during the slide: the revealed page stays, with the message, and a pull brings PTT there', async ({ page }) => {
  // Over the home dashboard, whose main menu this PTT goes back to.
  await REVEALED['the home dashboard'].boot(page);
  await tapCard(page, cardWith(page, 'Other topic 25'));
  await expect(page.locator(MAIN)).toContainText(body(25));
  await settled(page);
  await backHeld(page, androidBack, { silent: false });
  const before = await sentCount(page);
  await page.evaluate(() => window.__phonePtt.newSession());
  await quiet(page);
  await releaseSlides(page);
  await expect.poll(async () => (await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h)).length).toBe(1);
  await expect(shownLayer(page, 'articleList')).toBeVisible();
  expect(await sentSince(page, before), 'no key is guessed').toEqual([]);
  await page.evaluate(() => window.__startLimits?.());
  await page.evaluate(() => window.__app.screenRefresh.refresh('pull'));
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: 'Other' });
  await listShows(page, 'Other topic 30');
});

// ---- An article as the revealed page -----------------------------------------

// An article, the search for its author's others from its drawer, and Back
// from those results: search backtracking opens the article again behind it.
const DAVE = Array.from({ length: 6 }, (_, i) => ({ num: 1170 + i * 5, author: 'dave', title: `[Talk] Dave post ${1170 + i * 5}`, date: '11/30' }));
async function bootOnResults(page) {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, thread: DAVE });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="author"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await listActive(page);
  await stackIdle(page);
}

test('an article revealed: its drawer opens during the slide, and stays as the slide ends', async ({ page }) => {
  await bootOnResults(page);
  await recordHints(page);
  await holdSlides(page);
  await androidBack(page);
  await slideHeld(page);
  const contact = await beginArticleTouch(page, { x: 250, y: 300 });
  await contact.move({ x: 230, y: 300 });
  await contact.move({ x: 10, y: 300 });
  await contact.release();
  await expect(page.locator('[data-article-drawer]')).toHaveCount(1);
  await releaseSlides(page);
  await expect(page.locator('[data-article-drawer]')).toHaveAttribute('data-state', 'open');
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.surface), { timeout: 15000 }).toBe('article');
  await expect(page.locator('[data-article-drawer]')).toHaveAttribute('data-state', 'open');
  await noHints(page);
});

test('an article revealed: keys during the slide run on it once it is back', async ({ page }) => {
  await bootOnResults(page);
  await recordHints(page);
  await holdSlides(page);
  await androidBack(page);
  await slideHeld(page);
  await recordKeys(page);
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageUp');
  await releaseSlides(page);
  await expect.poll(() => page.evaluate(() => window.__keys.filter(([key, waiting]) => !waiting && key !== 'ArrowLeft').map(([key]) => key)), { timeout: 15000 })
    .toEqual(['PageDown', 'PageUp']);
  await stackIdle(page);
  expect(await page.evaluate(() => window.__threadServer.state.surface)).toBe('article');
  await noHints(page);
});

// ---- A page still sliding back into place ------------------------------------

// A swipe right released short, its page held as it slides back.
async function shortSwipe(page, y) {
  const contact = await beginArticleTouch(page, { x: 20, y });
  await contact.move({ x: 60, y });
  await contact.move({ x: 140, y });
  await holdSlides(page);
  await contact.release();
  await slideHeld(page);
}
async function longSwipe(page, y) {
  const contact = await beginArticleTouch(page, { x: 20, y });
  await contact.move({ x: 60, y });
  await contact.move({ x: page.viewportSize().width - 20, y });
  await contact.release();
}

test('a swipe right started while the page of a short one still slides back leaves the page', async ({ page }) => {
  const at = await LIST.boot(page);
  await recordHints(page);
  await shortSwipe(page, at.y);
  await longSwipe(page, at.y);
  await releaseSlides(page);
  await expect(page.locator(`${MAIN} .listCard`).filter({ hasText: topic(28) })).toHaveCount(1);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
  await noHints(page);
});

test('the same on a page Back revealed, PTT still silent', async ({ page }) => {
  const at = await LIST.boot(page);
  await recordHints(page);
  await stopLimits(page);
  await holdPtt(page);
  await androidBack(page);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await shortSwipe(page, at.y);
  await longSwipe(page, at.y);
  await releaseSlides(page);
  await expect(shownLayer(page, 'boardList')).toBeVisible();
  await releasePtt(page);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  await noHints(page);
});

test('a tap while the page of a short swipe still slides back acts on that page', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await openBoard(page, BOARD);
  const at = await leftPart(page, cardWith(page, topic(28)));
  await recordHints(page);
  await shortSwipe(page, at.y);
  await page.touchscreen.tap(at.x + 100, at.y);
  await releaseSlides(page);
  await LIST.opened(page);
  await noHints(page);
});

// ---- A page whose open failed, sliding back out ------------------------------

// PTT does not answer the open: the loading page slides back out, held.
async function failedOpenHeld(page) {
  await bootPhonePtt(page, WORLD);
  await openBoard(page, BOARD);
  const at = await leftPart(page, cardWith(page, topic(28)));
  await recordHints(page);
  await holdFrom(page, { surface: 'article' });
  await tapCard(page, cardWith(page, topic(25)));
  await expect(page.locator('.main.stackEntryLoading')).toBeVisible();
  await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.main')).translate) || 0)).toBe(0);
  await holdSlides(page);
  await slideHeld(page);
  // PTT has stayed on the list: the late answer is that list's.
  await page.evaluate(() => { const s = window.__phonePtt.state; s.surface = 'articleList'; s.held = []; s.hold = false; });
  return at;
}

// The list is held then, until a pull to refresh (#446): it says so to a tap,
// during the slide as after it.
test('a tap while a failed open\'s page slides back out is answered by the list under it', async ({ page }) => {
  const at = await failedOpenHeld(page);
  await page.touchscreen.tap(at.x, at.y);
  await expect.poll(async () => (await recordedHints(page)).filter(h => /處理中/.test(h)).length).toBe(1);
  await releaseSlides(page);
});

test('a pull there refreshes that list, and its rows open again', async ({ page }) => {
  const at = await failedOpenHeld(page);
  const contact = await beginArticleTouch(page, { x: at.x, y: 160 });
  for (let dy = 40; dy <= 280; dy += 40) await contact.move({ x: at.x, y: 160 + dy });
  await contact.release();
  await releaseSlides(page);
  await expect.poll(() => page.evaluate(() => window.__app.listSession.state), { timeout: 15000 }).toBe('active');
  await settled(page);
  await tapCard(page, cardWith(page, topic(28)));
  await LIST.opened(page);
});

test('a tap on the home dashboard while a failed open\'s page slides back out opens the board it touched', async ({ page }) => {
  await bootPhonePtt(page, HOME);
  const at = await leftPart(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
  await holdPtt(page);
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Other"]'));
  await expect(page.locator('.stackEntryLoading').first()).toBeVisible();
  await holdSlides(page);
  await expect.poll(() => page.evaluate(() => window.__app.articleGestures.entry?.state), { timeout: 15000 }).toBe('failed');
  await slideHeld(page);
  // PTT never got the open.
  await page.evaluate(() => { const s = window.__phonePtt.state; s.surface = 'menu'; s.held = []; s.hold = false; });
  await page.touchscreen.tap(at.x, at.y);
  await releaseSlides(page);
  await REVEALED['the home dashboard'].opened(page);
});

// The time left on that clock is any number of ms, a slide's length too: the
// timer is one for all of the app's waits, and held it would end none of them.
test('a held slide leaves the clock running that finds PTT silent', async ({ page }) => {
  await bootPhonePtt(page, HOME);
  await holdSlides(page);
  await page.evaluate(ms => {
    window.__app.pttLine.whenElapsed(() => { window.__clockRan = true; }, ms);
  }, SLIDE_MS);
  await expect.poll(() => page.evaluate(() => !!window.__clockRan)).toBe(true);
  await releaseSlides(page);
});

// ---- A page still sliding in --------------------------------------------------

// The finger comes down where the page has yet to arrive, on the strip that
// still shows the page below: the swipe is on the page sliding in all the same.
const EDGE_Y = 300;
const entryState = page => page.evaluate(() => window.__app.articleGestures.entry?.state || null);
async function slidingIn(page, state) {
  await expect.poll(() => entryState(page)).toBe(state);
  await slideHeld(page);
  const left = await page.locator(MAIN).evaluate(main => main.getBoundingClientRect().left);
  expect(left, 'the finger comes down beside the page').toBeGreaterThan(40);
}

test('a swipe right begun beside an article PTT has answered, still sliding in from the list, leaves it', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await openBoard(page, BOARD);
  await recordHints(page);
  await holdSlides(page);
  await tapCard(page, cardWith(page, topic(25)));
  await slidingIn(page, 'answered');
  await longSwipe(page, EDGE_Y);
  await releaseSlides(page);
  await listShows(page, topic(28));
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
  await noHints(page);
});

test('a swipe right begun beside an article a code jump found, still sliding in, shows the article left', async ({ page }) => {
  await bootPhonePtt(page, HOME);
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
  await listShows(page, 'Plain topic 30');
  await settled(page);
  await tapCard(page, cardWith(page, 'Plain topic 25'));
  await expect(page.locator(MAIN)).toContainText(body(25));
  await settled(page);
  await recordHints(page);
  const code = await page.evaluate(() => { const p = window.__phonePtt; return p.aidOf(p.boardOf('Other'), p.boardOf('Other').articles[6]); });
  await holdSlides(page);
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__aidJump"]').tap();
  const input = page.locator('input[name="aidCode"]');
  await input.fill(`Other #${code}`);
  await input.press('Enter');
  await expect.poll(() => page.locator(MAIN).innerText(), { timeout: 15000 }).toContain(body(7));
  await slidingIn(page, 'answered');
  await longSwipe(page, EDGE_Y);
  await releaseSlides(page);
  await expect(page.locator(MAIN)).toContainText(body(25), { timeout: 15000 });
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'article', board: 'Plain' });
  await noHints(page);
});

const LOADING = {
  'an article opened from its list': {
    async open(page) {
      await bootPhonePtt(page, WORLD);
      await openBoard(page, BOARD);
      await stopLimits(page);
      await holdFrom(page, { surface: 'article' });
      await holdSlides(page);
      await tapCard(page, cardWith(page, topic(25)));
    },
    layer: 'articleList',
    left: { surface: 'articleList', board: BOARD }
  },
  'a board opened from the home dashboard': {
    async open(page) {
      await bootPhonePtt(page, HOME);
      await stopLimits(page);
      await holdPtt(page);
      await holdSlides(page);
      await tapAt(page, page.locator('#homeDashboard [data-home-board="Other"]'));
    },
    layer: 'home',
    left: { surface: 'menu' }
  }
};
for (const [name, { open, layer, left }] of Object.entries(LOADING)) {
  test(`a swipe right begun beside ${name}, loading and still sliding in, leaves it`, async ({ page }) => {
    await open(page);
    await recordHints(page);
    await slidingIn(page, 'loading');
    await longSwipe(page, EDGE_Y);
    await releaseSlides(page);
    await expect(shownLayer(page, layer)).toBeVisible();
    await expect.poll(() => entryState(page)).toBe(null);
    await releasePtt(page);
    await settled(page);
    expect(await pttWhere(page)).toMatchObject(left);
    await noHints(page);
  });
}
