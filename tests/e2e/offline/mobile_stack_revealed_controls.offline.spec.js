// The controls of a page Back revealed, while PTT is still catching up (#471).
// What asks PTT nothing acts at once: an image opens the viewer, an external
// link opens its page. What needs the revealed page is remembered as a row's
// tap is, the last one wins, and runs once PTT shows that page: an article
// code (AID) link, a video's cover, the dashboard's 更新.
//
// PTT is the controlled one of helpers/phone_ptt.js; its answer to the Back is
// held, so each tap lands while it is still catching up on any machine.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, cardWith, tapCard, tapAt, pttWhere, holdPtt, stopLimits, stopHandoffLimit, releasePtt, heldAnswers, sentCount, sentSince,
  setFavorites, quiet, androidBack, homeSees, holdFrom, reconnectPhonePtt, MAIN
} = require('../helpers/phone_ptt');
const { holdSlides, slideHeld, releaseSlides } = require('../helpers/held_slide');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { VIEWER, VIEWER_IMAGE } = require('../helpers/image_viewer');
const { waitRectStable } = require('../helpers/layout');
const ptt = require('../helpers/ptt');

const BOARD = 'Topics';
// The article Back reveals, the one its first code link names (left by that
// Back), and the one its second code link names.
const SOURCE = 25;
const LEFT = 27;
const OTHER = 28;
const IMAGES = ['https://i.urusai.cc/viewer-one.png', 'https://i.urusai.cc/viewer-two.png'];
const SITE = 'https://example.com/revealed';
const VIDEO = 'https://youtu.be/dQw4w9WgXcQ';
const WORLD = {
  board: BOARD,
  boards: {
    [BOARD]: {
      size: 30,
      comments: {
        [SOURCE]: [`推 bob: {aid:${LEFT}}`, `推 bob: {aid:${OTHER}}`, `推 bob: ${SITE}`, ...IMAGES.map(url => `推 bob: ${url}`), `推 bob: ${VIDEO}`]
      }
    }
  },
  latency: 30
};
const HOME = { home: { favorites: ['Plain', 'Other', 'Third'] }, boardSize: 30, latency: 30 };
const NOT_FOLLOWED = /PTT 沒有跟著回到這一頁|PTT did not follow/;
const NOT_RUN = /操作未執行/;
const REFUSED = /指令處理中|處理中|PTT 尚未就緒|PTT was not ready|PTT 沒有跟著|PTT did not follow|開啟文章失敗/;
const body = id => `Body of article ${id} by`;

// The page revealed: the page left stays off screen, over a lost connection
// as a layer of its own.
const ARTICLE = '[data-stack-layer="article"]:not([data-stack-parked]):not(.stackMoving)';
const LIST = '[data-stack-layer="articleList"]:not([data-stack-parked]):not(.stackMoving)';
const HOME_LAYER = '[data-stack-layer="home"][data-main-view-page="home"]:not([data-stack-parked]):not(.stackMoving)';
const PLAYER = 'iframe[src*="youtube.com/embed/dQw4w9WgXcQ"]';
const handingOff = page => page.evaluate(() => window.__app.articleGestures.stack.handingOff);

const stackIdle = page => expect.poll(() => page.evaluate(() => {
  const app = window.__app;
  return !app.navigationStack.handoff && !app.articleGestures.entry && !app.articleHold.held &&
    !document.querySelector('.stackUnderlay, .stackMoving') && app.commandQueue.idle && !app.aidNavigation.active;
}), { message: 'no page is moving and nothing is under way', timeout: 20000 }).toBe(true);
const settled = async page => { await quiet(page); await stackIdle(page); };
const onArticle = async (page, id) => {
  await expect(page.locator(MAIN)).toContainText(body(id), { timeout: 20000 });
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'article', board: BOARD });
  expect(await page.evaluate(() => window.__phonePtt.state.open.id)).toBe(id);
};

// The controls of the article in `root` (its layer, or the real page).
const CONTROLS = {
  'the first code link': root => `${root} a.aidLink >> nth=0`,
  'the second code link': root => `${root} a.aidLink >> nth=1`,
  'the external link': root => `${root} a[href="${SITE}"]`,
  'the second image': root => `${root} img.hyperLinkPreview >> nth=1`,
  'the video': root => `${root} .embedCover`
};

// `control` in the middle of the reading area, its preview loaded, at rest.
async function shown(page, root, control) {
  const at = page.locator(CONTROLS[control](root)).first();
  await expect(at).toBeAttached({ timeout: 15000 });
  await expect(async () => {
    if (control === 'the second image') expect(await at.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
    await at.evaluate(el => {
      document.querySelectorAll('[data-test-shown]').forEach(old => old.removeAttribute('data-test-shown'));
      el.setAttribute('data-test-shown', '');
      el.scrollIntoView({ block: 'center' });
    });
    await waitRectStable(page, '[data-test-shown]', { fullRect: true });
    await expect(at).toBeInViewport({ ratio: 1, timeout: 500 });
  }).toPass({ timeout: 20000 });
  return at;
}
const tapControl = async (page, control, root = ARTICLE) => tapAt(page, await shown(page, root, control));

// The page left rests off the screen, where it stays until PTT is back. Only
// its slide counts: its App Bar's progress bar moves as long as PTT is awaited.
const slidOut = page => expect.poll(() => page.evaluate(() =>
  document.getAnimations().some(a => a.transitionProperty === 'translate' && a.playState === 'running'))).toBe(false);

// However long the test takes, the next Back is not given up: every timer
// stands still, and the 5 s bound each touch checks by the clock as well.
const awaitPtt = async page => { await stopLimits(page); await stopHandoffLimit(page); };

// The source article, then the article its first code link names, over it.
async function overSource(page, seen = null) {
  await bootPhonePtt(page, WORLD);
  await ptt.applyPrefs(page, { enablePicPreview: true });
  await page.context().route('https://example.com/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><title>revealed</title>' }));
  await tapCard(page, cardWith(page, `${BOARD} topic ${SOURCE}`));
  await onArticle(page, SOURCE);
  // Where the reader stays in it, so the control is in sight once revealed.
  if (seen) await shown(page, MAIN, seen);
  // From here on, as a finger would tap it, but without moving the page.
  await page.locator(CONTROLS['the first code link'](MAIN)).evaluate(el => el.click());
  await onArticle(page, LEFT);
  await recordHints(page);
}
// Back over PTT holding its answer: the source article shows from its layer.
async function revealSource(page, { limits = false, seen = null } = {}) {
  await overSource(page, seen);
  if (!limits) await awaitPtt(page);
  await holdPtt(page);
  await androidBack(page);
  await expect(page.locator(ARTICLE)).toContainText(body(SOURCE));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await slidOut(page);
}
async function overHome(page) {
  await bootPhonePtt(page, HOME);
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Other"]'));
  await expect(page.locator(`${MAIN} .listCard`).filter({ hasText: 'Other topic 30' })).toHaveCount(1);
  await settled(page);
  await recordHints(page);
}
async function revealHome(page, { limits = false } = {}) {
  await overHome(page);
  if (!limits) await awaitPtt(page);
  await holdPtt(page);
  await androidBack(page);
  await expect(page.locator(`${HOME_LAYER}`)).toBeVisible();
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await slidOut(page);
}
const refresh = page => page.locator(`${HOME_LAYER} [data-home-refresh]`);
const homeBoards = page => page.locator('#homeDashboard [data-home-board]').evaluateAll(all => all.map(b => b.getAttribute('data-home-board')));

const refusals = async page => (await recordedHints(page)).filter(h => REFUSED.test(h));
// PTT did not follow the Back within its time: the page stays and says so.
const stalled = page => expect.poll(async () => (await recordedHints(page)).some(h => NOT_FOLLOWED.test(h)), { timeout: 15000 }).toBe(true);
const forgetHints = page => page.evaluate(() => { window.__hints.length = 0; });
const drop = async (page, layer) => {
  await page.evaluate(() => window.__stubWS.close());
  await expect(page.locator('#reactAlert .PageTopAlert')).toBeVisible();
  await expect(page.locator(layer)).toBeVisible();
};
async function popupOf(page, act) {
  const [popup] = await Promise.all([page.context().waitForEvent('page'), act()]);
  await popup.waitForLoadState();
  const url = popup.url();
  await popup.close();
  return url;
}
const viewerOpen = async page => {
  await expect(page.locator(VIEWER)).toBeVisible();
  await expect(page.locator(VIEWER_IMAGE)).toHaveAttribute('src', IMAGES[1]);
};

// ---- What asks PTT nothing: at once ------------------------------------------

test('an image tapped on the revealed article opens the viewer at once; it stays while PTT takes over, and Back closes only it', async ({ page }) => {
  await revealSource(page);
  const before = await sentCount(page);
  await tapControl(page, 'the second image');
  await viewerOpen(page);
  expect(await handingOff(page), 'PTT has not answered').toBe(true);
  expect(await sentSince(page, before)).toEqual([]);
  await releasePtt(page);
  await settled(page);
  await viewerOpen(page);
  await androidBack(page);
  await expect(page.locator(VIEWER)).toHaveCount(0);
  await onArticle(page, SOURCE);
  expect(await refusals(page)).toEqual([]);
});

test('the viewer closed before PTT answers leaves the revealed article in place, and a code link tapped then runs', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the second image');
  await viewerOpen(page);
  await androidBack(page);
  await expect(page.locator(VIEWER)).toHaveCount(0);
  await expect(page.locator(ARTICLE)).toBeVisible();
  await tapControl(page, 'the second code link');
  await releasePtt(page);
  await onArticle(page, OTHER);
  expect(await refusals(page)).toEqual([]);
});

test('an external link on the revealed article opens at once, and PTT takes over as if nothing was tapped', async ({ page }) => {
  await revealSource(page);
  const at = await shown(page, ARTICLE, 'the external link');
  const before = await sentCount(page);
  expect(await popupOf(page, () => tapAt(page, at))).toBe(SITE);
  expect(await handingOff(page)).toBe(true);
  expect(await sentSince(page, before)).toEqual([]);
  await releasePtt(page);
  await onArticle(page, SOURCE);
  expect(await refusals(page)).toEqual([]);
});

test('an image and an external link leave a remembered code link as it is: it runs once', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the second code link');
  const link = await shown(page, ARTICLE, 'the external link');
  expect(await popupOf(page, () => tapAt(page, link))).toBe(SITE);
  await tapControl(page, 'the second image');
  await viewerOpen(page);
  await androidBack(page);
  await expect(page.locator(VIEWER)).toHaveCount(0);
  await releasePtt(page);
  await onArticle(page, OTHER);
});

for (const [how, reach] of Object.entries({
  'PTT did not follow the Back': async page => { await revealSource(page, { limits: true }); await stalled(page); },
  'the connection is lost': async page => { await revealSource(page); await drop(page, ARTICLE); }
})) {
  test(`${how}: images and external links on the revealed article still act`, async ({ page }) => {
    await reach(page);
    const before = await sentCount(page);
    await tapControl(page, 'the second image');
    await viewerOpen(page);
    await androidBack(page);
    await expect(page.locator(VIEWER)).toHaveCount(0);
    const link = await shown(page, ARTICLE, 'the external link');
    expect(await popupOf(page, () => tapAt(page, link))).toBe(SITE);
    await expect(page.locator(ARTICLE)).toBeVisible();
    expect(await sentSince(page, before)).toEqual([]);
  });

  test(`${how}: a code link says so and is not kept`, async ({ page }) => {
    await reach(page);
    const before = await sentCount(page);
    const at = await shown(page, ARTICLE, 'the second code link');
    await forgetHints(page);
    await tapAt(page, at);
    await expect.poll(() => recordedHints(page)).toEqual([expect.stringMatching(NOT_FOLLOWED)]);
    await expect(page.locator(ARTICLE)).toBeVisible();
    expect(await sentSince(page, before)).toEqual([]);
  });

  // It needs nothing from PTT, and no real article is about to take over.
  test(`${how}: a video plays in the revealed article, and a further Back leaves it`, async ({ page }) => {
    await reach(page);
    const before = await sentCount(page);
    const at = await shown(page, ARTICLE, 'the video');
    await forgetHints(page);
    await tapAt(page, at);
    await expect(page.locator(`${ARTICLE} ${PLAYER}`)).toHaveCount(1);
    expect(await recordedHints(page)).toEqual([]);
    expect(await sentSince(page, before)).toEqual([]);
    await androidBack(page);
    await expect(page.locator(LIST)).toBeVisible();
    await expect(page.locator(PLAYER)).toHaveCount(0);
  });
}

test('a video tapped before PTT turns out not to follow plays in the revealed article', async ({ page }) => {
  await revealSource(page, { limits: true });
  await tapControl(page, 'the video');
  await stalled(page);
  await expect(page.locator(`${ARTICLE} ${PLAYER}`)).toHaveCount(1);
  expect((await recordedHints(page)).filter(h => NOT_RUN.test(h))).toEqual([]);
});

test('a video tapped before the connection is lost plays in the revealed article', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the video');
  await expect(page.locator(PLAYER)).toHaveCount(0);
  await drop(page, ARTICLE);
  await expect(page.locator(`${ARTICLE} ${PLAYER}`)).toHaveCount(1);
});

test('PTT did not follow, then a further Back with the viewer open: it closes the viewer, and the next one leaves the article', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the second image');
  await viewerOpen(page);
  await androidBack(page);
  await expect(page.locator(VIEWER)).toHaveCount(0);
  await expect(page.locator(ARTICLE)).toBeVisible();
  await androidBack(page);
  await expect(page.locator(LIST)).toBeVisible();
  await releasePtt(page);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
});

// What owns the line to PTT as a code link runs, one entry per run.
const FREE_LINE = { busy: null, inFlight: null, navigating: false, handoff: false };
const recordLineAtLink = page => page.evaluate(async () => {
  const { serializedOpHint } = await import('/src/js/serialized_op_gate.js');
  const app = window.__app;
  const open = app.onAidClick;
  window.__lineAtLink = [];
  app.onAidClick = function (...args) {
    window.__lineAtLink.push({
      busy: serializedOpHint(app), inFlight: app.commandQueue.inFlightKind || null,
      navigating: !!app.aidNavigation.active, handoff: !!app.navigationStack.handoff
    });
    return open.apply(this, args);
  };
});

// ---- Remembered until PTT is back --------------------------------------------

test('a code link tapped on the revealed article opens its article once PTT is back', async ({ page }) => {
  await revealSource(page);
  const before = await sentCount(page);
  await recordLineAtLink(page);
  await tapControl(page, 'the second code link');
  await expect(page.locator(ARTICLE)).toBeVisible();
  expect(await sentSince(page, before), 'nothing sent before PTT is back').toEqual([]);
  await releasePtt(page);
  await onArticle(page, OTHER);
  expect(await refusals(page)).toEqual([]);
  expect(await page.evaluate(() => window.__lineAtLink), 'the line is free as the link runs').toEqual([FREE_LINE]);
  // It opened over the revealed article: Back shows that one again.
  await androidBack(page);
  await onArticle(page, SOURCE);
});

// The article is kept over the lost connection, and PTT is brought back to it.
test('a code link tapped after a reconnect, PTT still being brought to the article, opens its article', async ({ page }) => {
  await bootPhonePtt(page, { boards: WORLD.boards, latency: WORLD.latency, home: { favorites: [BOARD] } });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${BOARD}"]`));
  await tapCard(page, cardWith(page, `${BOARD} topic ${SOURCE}`));
  await onArticle(page, SOURCE);
  await stopLimits(page);
  await holdFrom(page, { surface: 'article' });
  await reconnectPhonePtt(page);
  await expect(page.locator(ARTICLE)).toContainText(body(SOURCE));
  await expect.poll(() => heldAnswers(page), { timeout: 20000 }).toBeGreaterThan(0);
  await recordHints(page);
  await recordLineAtLink(page);
  await tapControl(page, 'the second code link');
  await expect(page.locator(ARTICLE)).toBeVisible();
  await releasePtt(page);
  await onArticle(page, OTHER);
  expect(await refusals(page)).toEqual([]);
  expect(await page.evaluate(() => window.__lineAtLink), 'the line is free as the link runs').toEqual([FREE_LINE]);
});

test('two code links tapped on the revealed article: the last one opens', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the second code link');
  await tapControl(page, 'the first code link');
  await releasePtt(page);
  await onArticle(page, LEFT);
  expect(await refusals(page)).toEqual([]);
});

test('a code link tapped, then a Back: the article stays and nothing opens; a further Back leaves it', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the second code link');
  await androidBack(page);
  await expect(page.locator(ARTICLE)).toBeVisible();
  await androidBack(page);
  await expect(page.locator(LIST)).toBeVisible();
  await releasePtt(page);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
});

test('a video tapped on the revealed article plays in the article once PTT is back', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the video');
  await expect(page.locator(PLAYER), 'the revealed article does not change').toHaveCount(0);
  await releasePtt(page);
  await onArticle(page, SOURCE);
  await expect(page.locator(`${MAIN} ${PLAYER}`)).toHaveCount(1);
  expect(await refusals(page)).toEqual([]);
});

test('a code link, then a video: only the video plays; a video, then a code link: only the link opens', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the second code link');
  await tapControl(page, 'the video');
  await releasePtt(page);
  await onArticle(page, SOURCE);
  await expect(page.locator(`${MAIN} ${PLAYER}`)).toHaveCount(1);
  // Again, the other way round, over the article a code link opens.
  await page.locator(CONTROLS['the first code link'](MAIN)).evaluate(el => el.click());
  await onArticle(page, LEFT);
  await awaitPtt(page);
  await holdPtt(page);
  await androidBack(page);
  await expect(page.locator(ARTICLE)).toContainText(body(SOURCE));
  await tapControl(page, 'the video');
  await tapControl(page, 'the second code link');
  await releasePtt(page);
  await onArticle(page, OTHER);
  await expect(page.locator(PLAYER)).toHaveCount(0);
});

test('a video tapped, then a further Back: the article is left', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the video');
  await androidBack(page);
  await expect(page.locator(LIST)).toBeVisible();
  await releasePtt(page);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
  await expect(page.locator(PLAYER)).toHaveCount(0);
});

test('the connection is lost after a code link was tapped: it does not run after the login', async ({ page }) => {
  await revealSource(page);
  await tapControl(page, 'the second code link');
  await drop(page, ARTICLE);
  await releasePtt(page);
  const before = await sentCount(page);
  await quiet(page);
  await expect(page.locator(ARTICLE)).toContainText(body(SOURCE));
  expect(await sentSince(page, before)).toEqual([]);
});

// ---- While the page left still slides ----------------------------------------

const DURING_SLIDE = {
  'the second code link': async page => {
    await releaseSlides(page);
    await releasePtt(page);
    await onArticle(page, OTHER);
  },
  'the second image': async page => {
    await viewerOpen(page);
    await releaseSlides(page);
    await releasePtt(page);
    await settled(page);
    await viewerOpen(page);
  },
  'the video': async page => {
    await releaseSlides(page);
    await releasePtt(page);
    await onArticle(page, SOURCE);
    await expect(page.locator(`${MAIN} ${PLAYER}`)).toHaveCount(1);
  }
};
for (const [control, acts] of Object.entries(DURING_SLIDE)) {
  test(`${control} tapped while the page left still slides away counts`, async ({ page }) => {
    await overSource(page, control);
    await awaitPtt(page);
    await holdPtt(page);
    await holdSlides(page);
    await androidBack(page);
    await slideHeld(page);
    const box = await page.locator(CONTROLS[control](ARTICLE)).first().boundingBox();
    const x = box.x + Math.min(30, box.width / 4);
    expect(x, 'clear of the page left').toBeLessThan(page.viewportSize().width / 2);
    await page.touchscreen.tap(x, box.y + box.height / 2);
    await acts(page);
    expect(await refusals(page)).toEqual([]);
  });
}

test('an external link tapped while the page left still slides away opens', async ({ page }) => {
  await overSource(page, 'the external link');
  await awaitPtt(page);
  await holdPtt(page);
  await holdSlides(page);
  await androidBack(page);
  await slideHeld(page);
  const box = await page.locator(CONTROLS['the external link'](ARTICLE)).first().boundingBox();
  expect(await popupOf(page, () => page.touchscreen.tap(box.x + 30, box.y + box.height / 2))).toBe(SITE);
  await releaseSlides(page);
  await releasePtt(page);
  await onArticle(page, SOURCE);
});

// ---- The dashboard's 更新 ----------------------------------------------------

test('更新 tapped on the revealed dashboard reads the favorites once PTT is back', async ({ page }) => {
  await revealHome(page);
  await setFavorites(page, ['Added', ...HOME.home.favorites]);
  const left = await homeSees(page);
  const before = await sentCount(page);
  await tapAt(page, refresh(page));
  expect(await homeSees(page), 'the revealed dashboard does not change').toEqual(left);
  expect(await sentSince(page, before)).toEqual([]);
  await releasePtt(page);
  await expect.poll(() => homeBoards(page), { timeout: 20000 }).toEqual(['Added', ...HOME.home.favorites]);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'menu' });
  expect(await refusals(page)).toEqual([]);
});

test('更新, then a board on the revealed dashboard: the board opens; a board given up, then 更新: the favorites are read', async ({ page }) => {
  await revealHome(page);
  await setFavorites(page, ['Added', ...HOME.home.favorites]);
  await tapAt(page, refresh(page));
  await tapAt(page, page.locator(`${HOME_LAYER} [data-home-board="Plain"]`));
  await releasePtt(page);
  await expect(page.locator(`${MAIN} .listCard`).filter({ hasText: 'Plain topic 30' })).toHaveCount(1, { timeout: 20000 });
  await settled(page);
  await awaitPtt(page);
  await holdPtt(page);
  await androidBack(page);
  await expect(page.locator(HOME_LAYER)).toBeVisible();
  await slidOut(page);
  // The board's page is over the dashboard from the tap on; a Back gives it up.
  await tapAt(page, page.locator(`${HOME_LAYER} [data-home-board="Plain"]`));
  await expect.poll(() => page.evaluate(() => window.__readerSees().blank), 'the board\'s page is in').toBe(true);
  await slidOut(page);
  await androidBack(page);
  await slidOut(page);
  await tapAt(page, refresh(page));
  await releasePtt(page);
  await expect.poll(() => homeBoards(page), { timeout: 20000 }).toEqual(['Added', ...HOME.home.favorites]);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'menu' });
  expect(await refusals(page)).toEqual([]);
});

test('更新 tapped, then a further Back: the dashboard answers as it does at rest, and reads once', async ({ page }) => {
  await revealHome(page);
  await setFavorites(page, ['Added', ...HOME.home.favorites]);
  await tapAt(page, refresh(page));
  await androidBack(page);
  await releasePtt(page);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'menu' });
  expect(await homeSees(page)).toMatchObject({ layer: 'live' });
});

// As a pull does on it (#347).
test('更新 on a dashboard PTT did not follow to brings PTT there and reads the favorites', async ({ page }) => {
  await revealHome(page, { limits: true });
  await setFavorites(page, ['Added', ...HOME.home.favorites]);
  await stalled(page);
  await releasePtt(page);
  await quiet(page);
  await tapAt(page, refresh(page));
  await expect.poll(() => homeBoards(page), { timeout: 20000 }).toEqual(['Added', ...HOME.home.favorites]);
  await settled(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'menu' });
});

// As a pull does (#469): the alert covers 更新 until the reader closes it.
test('更新 on a dashboard kept over a lost connection, the alert closed, reconnects; the dashboard stays', async ({ page }) => {
  await revealHome(page);
  // Every connection from here on waits for a network that is off.
  await page.evaluate(() => {
    window.__stubWSNeverOpen = true;
    const app = window.__app;
    const connect = app.connect;
    window.__connects = 0;
    app.connect = function (...args) {
      window.__connects++;
      return connect.apply(this, args);
    };
  });
  await drop(page, HOME_LAYER);
  await page.locator('#reactAlert .mantine-Alert-closeButton').tap();
  await expect(page.locator('#reactAlert .PageTopAlert')).toHaveCount(0);
  const before = await sentCount(page);
  await tapAt(page, refresh(page));
  await expect.poll(() => page.evaluate(() => window.__connects)).toBe(1);
  expect(await sentSince(page, before)).toEqual([]);
  await expect(page.locator(HOME_LAYER)).toBeVisible();
});
