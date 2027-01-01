// A page PTT shows over an article list or an article slides with its App Bar
// (#451), like the stacked pages: as it opens, under the finger, and as it
// leaves by the swipe or by Back, the bar moves with the page, over the title
// and lines of the page below, which stays still. Input that meets a page on
// its way back into place is on that page, as #459 has it for stacked pages.
const { test, expect } = require('@playwright/test');
const O = require('../helpers/over_list_pages');
const { beginArticleTouch } = require('../helpers/article_gestures');
const { holdSlides, slideHeld, releaseSlides } = require('../helpers/held_slide');
const { androidBack } = require('../helpers/phone_ptt');

const Y = 420;
const barText = page => page.locator('#mobileAppBar .mobileAppBarText').textContent();
const surface = page => page.evaluate(() => window.__shortcutServer.state.surface);
const gone = (page, over) => expect(page.locator('.screenPage, .userQueryPage, .localPage'), `${over.shown} is gone`).toHaveCount(0);

// `name` open over its list or article, at rest.
async function openPage(page, name) {
  const over = O.PAGES[name];
  await O.bootOver(page, over.over);
  const below = await barText(page);
  await over.open(page);
  await O.pageRests(page, over);
  return { over, below, title: await O.text(page, over.title) };
}

// The page and its App Bar on their way, over the App Bar of the page below.
function expectMoving(seen, { title, below }, where) {
  expect(Math.abs(seen.page - seen.bar), `${where}: the App Bar is where the page is`).toBeLessThanOrEqual(1);
  expect({ title: seen.title, still: seen.still }, where).toEqual({ title, still: below });
  expect(seen.blank, `${where}: the page keeps what it shows`).toBe(false);
  expect(seen.below, `${where}: the page below stays still`).toEqual([0]);
}

// Every frame of a stretch: the page's title is on the App Bar that moves with
// it, and the App Bar that stays is the page below's whenever a part of it shows.
function expectFrames(frames, bars) {
  for (const seen of frames) {
    if (seen.bar !== null) expectMoving(seen, bars, JSON.stringify(seen));
    else if (seen.page !== null) {
      expect(seen.page, 'a page without its App Bar on the move is in its place').toBe(0);
      expect(seen.still).toContain(bars.title);
    } else expect(seen.still, 'no page: the App Bar of the page below').toBe(bars.below);
  }
}

async function shortSwipe(page) {
  const finger = await beginArticleTouch(page, { x: 20, y: Y });
  for (const x of [40, 100, 170]) await finger.move({ x, y: Y });
  await finger.release();
}

for (const [name, over] of Object.entries(O.PAGES)) {
  test(`${name}: it opens, follows the finger, goes back into place and leaves by the swipe with its App Bar`, async ({ page }) => {
    await O.bootOver(page, over.over);
    const bars = { title: await O.text(page, over.title), below: await barText(page) };
    await O.recordFrames(page);

    await holdSlides(page);
    await over.open(page);
    await slideHeld(page);
    const opening = await O.barsNow(page);
    expect(opening.page).toBeGreaterThan(20);
    expectMoving(opening, bars, 'as it opens');
    await releaseSlides(page);
    await O.pageRests(page, over);
    expect(await barText(page)).toContain(bars.title);

    let finger = await beginArticleTouch(page, { x: 20, y: Y });
    // The first move settles that it is a swipe; the page follows from there.
    await finger.move({ x: 40, y: Y });
    let last = 0;
    for (const x of [80, 120, 170]) {
      await finger.move({ x, y: Y });
      const seen = await O.barsNow(page);
      expect(seen.page, 'the page follows the finger').toBeGreaterThan(last);
      expectMoving(seen, bars, `the finger at ${x}`);
      last = seen.page;
    }
    await finger.release();
    await O.pageRests(page, over);
    expect(await barText(page), 'let go short, the App Bar is back').toContain(bars.title);

    await holdSlides(page);
    finger = await beginArticleTouch(page, { x: 20, y: Y });
    for (const x of [40, 140, 340]) await finger.move({ x, y: Y });
    await finger.release();
    await slideHeld(page);
    expectMoving(await O.barsNow(page), bars, 'as it leaves');
    await releaseSlides(page);
    await gone(page, over);
    await O.quiet(page);
    expect(await barText(page)).toBe(bars.below);
    expect(await surface(page)).toBe(over.over);
    expectFrames(await O.recordedFrames(page), bars);
  });

  test(`${name}: Back slides it away with its App Bar, as the swipe does`, async ({ page }) => {
    const bars = await openPage(page, name);
    await O.recordFrames(page);
    await holdSlides(page);
    await androidBack(page);
    await slideHeld(page);
    const leaving = await O.barsNow(page);
    expect(leaving.page).toBeGreaterThan(20);
    expectMoving(leaving, bars, 'as it leaves');
    await releaseSlides(page);
    await gone(page, over);
    await O.quiet(page);
    expect(await barText(page)).toBe(bars.below);
    expect(await surface(page)).toBe(over.over);
    expectFrames(await O.recordedFrames(page), bars);
  });
}

// ---- A page let go short, still sliding back into place ----------------------

// How far the page held on its way back has yet to go.
async function returning(page, bars) {
  await holdSlides(page, 0.2);
  await shortSwipe(page);
  await slideHeld(page);
  const seen = await O.barsNow(page);
  expect(seen.page).toBeGreaterThan(40);
  expectMoving(seen, bars, 'on its way back');
  return seen.page;
}

test('a second swipe while the page of a short one still slides back leaves the page', async ({ page }) => {
  const bars = await openPage(page, '投票結果');
  await returning(page, bars);
  const finger = await beginArticleTouch(page, { x: 20, y: Y });
  for (const x of [40, 140, 340]) await finger.move({ x, y: Y });
  expectMoving(await O.barsNow(page), bars, 'under the second finger');
  await finger.release();
  await releaseSlides(page);
  await gone(page, bars.over);
  await O.quiet(page);
  expect(await barText(page)).toBe(bars.below);
  expect(await surface(page)).toBe('list');
});

test('the same, begun on the strip the page has yet to cover', async ({ page }) => {
  const bars = await openPage(page, '投票結果');
  const from = Math.round(await returning(page, bars) / 2);
  const finger = await beginArticleTouch(page, { x: from, y: Y });
  for (const x of [from + 20, 180, 380]) await finger.move({ x, y: Y });
  expectMoving(await O.barsNow(page), bars, 'under the second finger');
  await finger.release();
  await releaseSlides(page);
  await gone(page, bars.over);
  await O.quiet(page);
  expect(await surface(page)).toBe('list');
});

// 投票結果 takes no tap; an animated 進板畫面 that has ended waits for any key, and a
// tap on it is one.
for (const [name, leaves] of [['投票結果', false], ['動畫進板畫面', true]]) {
  for (const where of ['on the page', 'on the strip it has yet to cover']) {
    test(`${name}: a tap ${where}, still sliding back, is on that page`, async ({ page }) => {
      const bars = await openPage(page, name);
      if (leaves) {
        await page.evaluate(() => { window.__shortcutServer.state.notesFrames = 0; });
        await expect(page.locator(bars.over.shown)).toContainText('請按任意鍵繼續');
      }
      const at = await returning(page, bars);
      const sent = await page.evaluate(() => window.__gestureSent.length);
      await page.touchscreen.tap(where === 'on the page' ? 300 : Math.round(at / 2), Y);
      if (leaves) {
        await releaseSlides(page);
        await gone(page, bars.over);
      } else {
        // In its place at once, though the slide itself is still held.
        await O.pageRests(page, bars.over);
        await releaseSlides(page);
      }
      await O.quiet(page);
      expect(await surface(page)).toBe('list');
      expect(await barText(page)).toContain(leaves ? bars.below : bars.title);
      expect(await page.evaluate(n => window.__gestureSent.slice(n).join(''), sent), 'no row under it opened').not.toContain('\r');
    });
  }
}
