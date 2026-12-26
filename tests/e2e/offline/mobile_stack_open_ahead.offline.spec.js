// An open tapped on a page Back revealed, while PTT is still following that
// Back (#540). The page it opens slides in at the tap, blank, as it does when
// PTT is there already; PTT then follows the Back, opens the row, and the page
// fills in without having moved again. A Back meanwhile gives the open up.
// What opens no page the reader can expect, or nothing, has no such page.
//
// PTT is the controlled one of helpers/phone_ptt.js; its answer to the Back is
// held, so each step lands while it is still catching up on any machine.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, boardCard, cardWith, tapCard, tapAt, pttWhere, holdPtt, stopLimits, stopHandoffLimit, releasePtt, heldAnswers, sentCount, sentSince,
  reconnectPhonePtt, quiet, androidBack, swipeBack, MAIN, ANY_LAYER
} = require('../helpers/phone_ptt');
const { installPaintedFrameProbe } = require('../helpers/layout');
const { holdSlides, slideHeld, releaseSlides } = require('../helpers/held_slide');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const BOARD = 'Topics';
const WORLD = {
  kind: 'class', rows: [BOARD, 'Other', 'Third'], latency: 30, boardSize: 30,
  boards: { [BOARD]: { size: 30, comments: { 25: ['推 bob: {aid:27}'] } } }
};
const HOME = { home: { favorites: ['Plain', 'Other', 'Third'] }, boardSize: 30, latency: 30 };
const topic = (id, board = BOARD) => `${board} topic ${id}`;
const body = id => `Body of article ${id} by`;
// What the messages say of PTT not following, and of an action given up. A
// list PTT is slow to leave has its own message meanwhile (#446).
const LEAVE_SLOW = /^離開列表逾時/;
const NOT_FOLLOWED = /PTT 沒有跟著|PTT did not follow/;
const SILENT = /PTT 沒有回應，剛才的操作未執行|PTT did not answer; your last action was not run/;
const NOT_RUN = /操作未執行|the action was not run/;
const MARK_READ_LOST = /標記已讀未執行|nothing was marked read/;

const stackIdle = page => expect.poll(() => page.evaluate(() => {
  const app = window.__app;
  return !app.navigationStack.handoff && !app.articleGestures.entry && !app.articleHold.held &&
    !document.querySelector('.stackUnderlay, .stackMoving, .stackEntryLoading') && app.commandQueue.idle && !app.aidNavigation.active;
}), { message: 'no page is moving and nothing is under way', timeout: 20000 }).toBe(true);
const settled = async page => { await quiet(page); await stackIdle(page); };

// The page the reader sees in the middle of the reading area: 'home', 'boards',
// 'articles' or 'article', 'loading' for one still blank, null while a page is
// between two contents.
test.beforeEach(({ page }) => page.addInitScript(() => {
  window.__pageShown = () => {
    if (window.__homeSees()) return 'home';
    const sees = window.__readerSees();
    if (sees.blank) return sees.page === 'main' ? 'loading' : null;
    if (sees.rows.length) return sees.rows.some(row => / topic \d/.test(row)) ? 'articles' : 'boards';
    return /Body of article/.test(window.__pageSees()) ? 'article' : null;
  };
}));
const pageShown = page => page.evaluate(() => window.__pageShown());
const shows = (page, name, message = `the reader sees: ${name}`) => expect.poll(() => pageShown(page), { message, timeout: 15000 }).toBe(name);
// Every page shown from now on, in order, a painted frame at a time.
async function recordPages(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    window.__pagesShown = [];
    window.__paintedFrame.add(() => {
      const now = window.__pageShown();
      if (now && now !== window.__pagesShown.at(-1)) window.__pagesShown.push(now);
    });
  });
}
const pagesShown = page => page.evaluate(() => window.__pagesShown);

const middle = async card => {
  const box = await card.boundingBox();
  return { x: Math.round(box.x + 70), y: Math.round(box.y + box.height / 2) };
};
const listShows = (page, text) => expect(page.locator(`${MAIN} .listCard`).filter({ hasText: text })).toHaveCount(1);
async function openTopic(page, id) {
  await tapCard(page, cardWith(page, topic(id)));
  await expect(page.locator(MAIN)).toContainText(body(id));
  await settled(page);
}
async function openBoard(page, name) {
  await settled(page);
  await tapCard(page, boardCard(page, name));
  await listShows(page, topic(30, name));
  await settled(page);
}
const onArticle = async (page, id) => {
  await expect(page.locator(MAIN)).toContainText(body(id), { timeout: 15000 });
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'article', board: BOARD });
};
const onBoard = async (page, name) => {
  await expect(page.locator(`${MAIN} .listCard`).filter({ hasText: topic(30, name) })).toHaveCount(1, { timeout: 15000 });
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: name });
};

// Each page Back reveals. `boot` ends on the page above it and returns where
// the reader taps on the page revealed; `opens`: the page that tap opens;
// `stays`: PTT and the app back on the page revealed, nothing opened.
const REVEALED = {
  articles: {
    opens: 'article',
    async boot(page) {
      await bootPhonePtt(page, WORLD);
      await openBoard(page, BOARD);
      const at = await middle(cardWith(page, topic(28)));
      await openTopic(page, 25);
      return at;
    },
    opened: page => onArticle(page, 28),
    stays: { surface: 'articleList', board: BOARD }
  },
  boards: {
    opens: 'articles',
    async boot(page) {
      await bootPhonePtt(page, WORLD);
      const at = await middle(boardCard(page, 'Other'));
      await openBoard(page, BOARD);
      return at;
    },
    opened: page => onBoard(page, 'Other'),
    stays: { surface: 'boardList', depth: 1 }
  },
  home: {
    opens: 'articles',
    async boot(page) {
      await bootPhonePtt(page, HOME);
      const at = await middle(page.locator('#homeDashboard [data-home-board="Plain"]'));
      await tapAt(page, page.locator('#homeDashboard [data-home-board="Other"]'));
      await listShows(page, topic(30, 'Other'));
      await settled(page);
      return at;
    },
    opened: page => onBoard(page, 'Plain'),
    stays: { surface: 'menu' }
  }
};

// Back from the page above, PTT holding its answer for as long as the test
// takes (`limits`: PTT's time to answer runs out as on the phone).
async function reveal(page, name, { limits = false } = {}) {
  await recordHints(page);
  if (!limits) {
    await stopLimits(page);
    await stopHandoffLimit(page);
  }
  await holdPtt(page);
  await androidBack(page);
  await shows(page, name);
  await expect.poll(() => heldAnswers(page), 'PTT was sent the Back').toBeGreaterThan(0);
  // The page left has slid out.
  await expect.poll(() => page.evaluate(() => !!window.__app.articleGestures.exitSlide)).toBe(false);
}
const tap = (page, at) => page.touchscreen.tap(at.x, at.y);

for (const [name, revealed] of Object.entries(REVEALED)) {
  const { opens } = revealed;
  test.describe(`${name} revealed`, () => {
    test('the page opened slides in at the tap, and fills in once PTT is there, without moving again', async ({ page }) => {
      const at = await revealed.boot(page);
      await reveal(page, name);
      await recordPages(page);
      const before = await sentCount(page);
      await tap(page, at);
      await shows(page, 'loading', 'the page comes in though PTT has not answered the Back');
      expect(await sentSince(page, before), 'PTT gets nothing for it yet').toEqual([]);
      await releasePtt(page);
      await revealed.opened(page);
      expect(await pagesShown(page)).toEqual([name, 'loading', opens]);
      expect(await recordedHints(page)).toEqual([]);
      // The page it was opened from is under it, as under any other.
      await androidBack(page);
      await shows(page, name);
    });

    for (const [how, back] of Object.entries({ 'Android\'s Back': androidBack, 'a swipe right': swipeBack })) {
      test(`${how} on the page still blank shows the page below as it was, and opens nothing`, async ({ page }) => {
        const at = await revealed.boot(page);
        await reveal(page, name);
        const left = await page.evaluate(() => window.__homeSees() || window.__readerSees().rows);
        const before = await sentCount(page);
        await tap(page, at);
        await shows(page, 'loading');
        await back(page);
        await shows(page, name);
        expect(await page.evaluate(() => window.__homeSees() || window.__readerSees().rows)).toEqual(left);
        expect(await sentSince(page, before)).toEqual([]);
        await recordPages(page);
        await releasePtt(page);
        await settled(page);
        expect(await pagesShown(page), 'the page stays').toEqual([name]);
        expect(await pttWhere(page)).toMatchObject(revealed.stays);
        expect(await recordedHints(page)).toEqual([]);
      });
    }

    test('PTT never answers the Back: the page slides back out, and one message says why', async ({ page }) => {
      const at = await revealed.boot(page);
      await reveal(page, name, { limits: true });
      await tap(page, at);
      await shows(page, 'loading');
      const hints = async () => (await recordedHints(page)).filter(hint => !LEAVE_SLOW.test(hint));
      await expect.poll(hints, { timeout: 12000 }).not.toEqual([]);
      await shows(page, name);
      expect(await hints()).toEqual([expect.stringMatching(SILENT)]);
      // The page PTT did not follow opens none: its message only.
      await recordPages(page);
      await tap(page, at);
      await expect.poll(async () => (await hints()).slice(1)).toEqual([expect.stringMatching(NOT_FOLLOWED)]);
      expect(await pagesShown(page)).toEqual([name]);
    });
  });
}

for (const [name, below] of [['articles', 'boards'], ['boards', 'home']]) {
  test(`a second Back leaves ${name} too, the page given up still sliding out`, async ({ page }) => {
    let at;
    if (name === 'articles') at = await REVEALED.articles.boot(page);
    else {
      // The dashboard's 分組討論區, a class of it, and Back to 分組討論區.
      await bootPhonePtt(page, { ...HOME, lists: { 'Group001 分類001': [BOARD, 'Other'], 'Group002 分類002': ['Third'] } });
      await tapAt(page, page.locator('[data-home-board-groups]'));
      await shows(page, 'boards');
      await settled(page);
      const rows = page.locator(`${MAIN} .listCard`);
      at = await middle(rows.nth(1));
      await tapCard(page, rows.nth(0));
      await expect.poll(async () => (await pttWhere(page)).depth).toBe(2);
      await settled(page);
    }
    await reveal(page, name);
    const before = await sentCount(page);
    await tap(page, at);
    await shows(page, 'loading');
    await holdSlides(page);
    await androidBack(page);
    await slideHeld(page);
    await androidBack(page);
    await releaseSlides(page);
    await shows(page, below);
    expect(await sentSince(page, before)).toEqual([]);
    await releasePtt(page);
    await settled(page);
    await shows(page, below);
    expect(await recordedHints(page)).toEqual([]);
  });
}

test('the article tapped was deleted meanwhile: its page slides back out, with the notice', async ({ page }) => {
  const at = await REVEALED.articles.boot(page);
  await reveal(page, 'articles');
  await tap(page, at);
  await shows(page, 'loading');
  await page.evaluate(name => {
    const board = window.__phonePtt.boardOf(name);
    board.articles = board.articles.filter(a => a.id !== 28);
  }, BOARD);
  await releasePtt(page);
  await expect.poll(() => recordedHints(page)).toHaveLength(1);
  await shows(page, 'articles');
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
});

test('the article tapped has another number by then: the page shows that article', async ({ page }) => {
  const at = await REVEALED.articles.boot(page);
  await reveal(page, 'articles');
  await tap(page, at);
  await shows(page, 'loading');
  await page.evaluate(name => window.__phonePtt.boardOf(name).articles.splice(9, 1), BOARD);
  await releasePtt(page);
  await onArticle(page, 28);
  expect(await recordedHints(page)).toEqual([]);
});

test('PTT two pages behind: one page stays until it has followed both', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  const at = await middle(boardCard(page, 'Other'));
  await openBoard(page, BOARD);
  await openTopic(page, 25);
  await reveal(page, 'articles');
  await androidBack(page);
  await shows(page, 'boards');
  await recordPages(page);
  await tap(page, at);
  await shows(page, 'loading');
  // The first Back followed, the second not yet.
  await releasePtt(page, { thenHold: true });
  await expect.poll(async () => (await pttWhere(page)).surface).toBe('boardList');
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  expect(await pageShown(page)).toBe('loading');
  await releasePtt(page);
  await onBoard(page, 'Other');
  expect(await pagesShown(page)).toEqual(['boards', 'loading', 'articles']);
});

test('a tap while the page left still slides away: that page leaves, then the page opened comes in', async ({ page }) => {
  const at = await REVEALED.articles.boot(page);
  await recordHints(page);
  await stopLimits(page);
  await stopHandoffLimit(page);
  await holdPtt(page);
  await holdSlides(page);
  await androidBack(page);
  await slideHeld(page);
  await tap(page, at);
  await expect(page.locator('.stackEntryLoading'), 'the page left keeps its content').toHaveCount(0);
  await releaseSlides(page);
  await shows(page, 'loading');
  await expect.poll(() => heldAnswers(page), 'PTT was sent the Back meanwhile').toBeGreaterThan(0);
  await releasePtt(page);
  await onArticle(page, 28);
  expect(await recordedHints(page)).toEqual([]);
});

test('the connection lost: the page slides back out, and nothing opens after the reconnect', async ({ page }) => {
  // Over the dashboard, whose main menu a new connection starts on.
  await bootPhonePtt(page, HOME);
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Other"]'));
  await listShows(page, topic(30, 'Other'));
  await settled(page);
  const at = await middle(cardWith(page, topic(28, 'Other')));
  await tapCard(page, cardWith(page, topic(25, 'Other')));
  await expect(page.locator(MAIN)).toContainText(body(25));
  await settled(page);
  await reveal(page, 'articles');
  await tap(page, at);
  await shows(page, 'loading');
  await page.evaluate(() => window.__startLimits());
  await reconnectPhonePtt(page);
  await shows(page, 'articles');
  await expect.poll(() => pttWhere(page), { timeout: 20000 }).toMatchObject({ surface: 'articleList', board: 'Other' });
  await settled(page);
  await shows(page, 'articles');
  const hints = await recordedHints(page);
  expect(hints.filter(hint => NOT_RUN.test(hint))).toHaveLength(1);
});

test('a code link has no page of its own while PTT follows; a Back gives it up and stays on the article', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await openBoard(page, BOARD);
  await openTopic(page, 25);
  await page.locator(`${MAIN} a.aidLink`).first().tap();
  await onArticle(page, 27);
  await reveal(page, 'article');
  await recordPages(page);
  await tapAt(page, page.locator('[data-stack-layer="article"]:not([data-stack-parked]) a.aidLink').first());
  await androidBack(page);
  await releasePtt(page);
  await onArticle(page, 25);
  expect(await pagesShown(page)).toEqual(['article']);
  // Only what a Back from a code link says by itself.
  expect((await recordedHints(page)).filter(hint => !/^已?返回 #/.test(hint))).toEqual([]);
});

// An action kept that opens nothing does not hold the reader on the page.
const longPress = (page, num) => page.locator(`${ANY_LAYER} .listCard`)
  .filter({ has: page.locator('.listCardNum', { hasText: new RegExp(`^${num}$`) }) }).locator('.listCardBody').evaluate(el => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('contextmenu', {
      bubbles: true, cancelable: true, pointerType: 'touch', clientX: r.left + 20, clientY: r.top + r.height / 2
    }));
  });
const KEPT = {
  'a refresh': { act: page => page.locator('#mobileToolbar [data-key="__refresh"]').tap(), says: [] },
  'a mark read': {
    act: async page => {
      await longPress(page, 28);
      await page.locator('[data-sheet="context"] [data-cmenu="markReadUnread"]').tap();
    },
    says: [MARK_READ_LOST]
  }
};
for (const [what, { act, says }] of Object.entries(KEPT)) {
  test(`a Back after ${what} leaves the page${says.length ? ', and says it did not run' : ' without a word'}`, async ({ page }) => {
    await REVEALED.articles.boot(page);
    await reveal(page, 'articles');
    await act(page);
    await expect(page.locator('.ListLoadingHint')).toBeVisible();
    await androidBack(page);
    await shows(page, 'boards');
    const hints = await recordedHints(page);
    expect(hints).toHaveLength(says.length);
    says.forEach((text, i) => expect(hints[i]).toMatch(text));
    await releasePtt(page);
    await settled(page);
    expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  });
}
