// A swipe right on a page still loading (#455): a board opened from a board
// list or the home dashboard, an article opened from its list, and the next
// article opening under its veil. The page (讀取中, or the veil) follows the
// finger over the page it was opened from. Released past half the screen it
// is a Back: the page left shows at once as a live page, and PTT follows once
// the open settles, as for the Back key (mobile_board_open_back,
// mobile_list_open_back, mobile_home_open_back, mobile_next_article_back).
// Released short, the page slides home and the open goes on. Whatever PTT
// answers while the finger is down shows on the page under the finger, which
// moves only when the finger does, or lifts.
//
// The controlled PTT of helpers/phone_ptt.js; its answers are held from a
// chosen key on (holdFrom), so that the swipe lands at that moment, and the
// app's own limits wait with them (stopLimits), except where PTT is slow.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, boardCard, cardWith, tapCard, tapAt, pttWhere, holdPtt, holdFrom, stopLimits, releasePtt, heldAnswers, sentCount, sentSince,
  quiet, readerSees, homeSees, topRow, shownRows, watchFor, watched, androidBack, MAIN, ANY_LAYER
} = require('../helpers/phone_ptt');
const { beginArticleTouch } = require('../helpers/article_gestures');
const { touchDrag, cdp } = require('../helpers/real_input');
const { readingRect, installPaintedFrameProbe } = require('../helpers/layout');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const BOARD = 'Topics';
const WORLD = { kind: 'class', rows: [BOARD, 'Other', 'Noted'], notes: ['Noted'], boardSize: 30, latency: 30 };
const HOME = { home: { favorites: ['Other', 'Plain', 'Noted'] }, boardSize: 30, latency: 30 };
const topic = id => `${BOARD} topic ${id}`;
const body = id => `Body of article ${id} by`;
// Hints that must never show over a page a swipe revealed: busy, timeout and
// failure messages, the leave-site hint and the stack's not-followed message.
const FORBIDDEN = /開啟文章中|處理中|逾時|開啟文章失敗|離開本站|開不了看板|Could not open|沒有開出|PTT 沒有跟著|PTT did not follow/;
// The message of an open PTT went silent on.
const LOST = /進入看板逾時|開不了看板|Could not open/;
const GONE = /已不在列表中|no longer in the list/;
const LEFT = '\x1b[D';
const VEIL = '#nextArticleVeil:not([hidden])';

// In the page: the reader sees the list rows `rows`, as a page and not the
// blank page over it.
function seesRows(rows) {
  const s = window.__readerSees();
  return !s.blank && JSON.stringify(s.rows) === JSON.stringify(rows);
}
function seesHome(boards) {
  const s = window.__homeSees();
  return !!s && JSON.stringify(s.boards) === JSON.stringify(boards);
}

const stackIdle = page => expect.poll(() => page.evaluate(() => {
  const app = window.__app;
  return !app.navigationStack.handoff && !app.articleGestures.entry && !app.articleHold.held &&
    !document.querySelector('.stackUnderlay, .stackMoving') && app.commandQueue.idle && !app.aidNavigation.active;
}), 'no page is moving and nothing is under way', { timeout: 15000 }).toBe(true);

async function bootOnList(page) {
  await bootPhonePtt(page, WORLD);
  await tapCard(page, boardCard(page, BOARD));
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes(topic(30)))).toBe(true);
  await quiet(page);
  await stackIdle(page);
}
const leftList = async page => ({ sees: (await readerSees(page)).rows, rows: await shownRows(page), top: await topRow(page) });
// The list as the reader left it. `read`: the article read meanwhile, whose
// row has lost its unread mark.
async function listAsLeft(page, left, read = null) {
  const plain = rows => (read == null ? rows : rows.map(r => (r.includes(topic(read) + ' ') ? r.replace(/ \+(?=\d+\/\d+$)/, ' ') : r)));
  await expect.poll(async () => plain((await readerSees(page)).rows), 'the rows the reader left').toEqual(plain(left.sees));
  // Once the real list has taken over from its layer.
  await stackIdle(page);
  expect((await topRow(page)), 'at the same place').toEqual(left.top);
}
const mainText = page => page.locator(MAIN).innerText();

// Each page a reader opens and swipes away while it loads. `boot` ends on the
// page left, `open` asks for the open with PTT's answer to it held and ends
// on the page loading; `left` is what the reader leaves, `reveals` the
// predicate that sees it again; `settled` checks app and PTT are back on it;
// `opened` waits for the page asked for. `layer`: the kind of page beneath.
const OPENS = {
  'a board opened from a board list': {
    layer: 'boardList',
    boot: page => bootPhonePtt(page, WORLD),
    left: leftList,
    async open(page) {
      await holdFrom(page, { surface: 'articleList' });
      await tapCard(page, boardCard(page, 'Other'));
    },
    reveals: [seesRows, left => left.sees],
    async settled(page, left) {
      await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'boardList', depth: 1 }));
      await listAsLeft(page, left);
    },
    opened: page => expect(page.locator(`${MAIN} .listCard`).filter({ hasText: 'Other topic 30' })).toHaveCount(1)
  },
  'an article opened from its list': {
    layer: 'articleList',
    boot: bootOnList,
    left: leftList,
    async open(page) {
      await holdFrom(page, { surface: 'article' });
      await tapCard(page, cardWith(page, topic(25)));
    },
    reveals: [seesRows, left => left.sees],
    async settled(page, left) {
      await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: BOARD }));
      await listAsLeft(page, left, 25);
    },
    opened: page => expect(page.locator(MAIN)).toContainText(body(25))
  },
  'a board opened from the home dashboard': {
    layer: 'home',
    boot: page => bootPhonePtt(page, HOME),
    left: homeSees,
    async open(page) {
      await holdFrom(page, { sent: 'Other\\r' });
      await tapAt(page, page.locator('#homeDashboard [data-home-board="Other"]'));
    },
    reveals: [seesHome, left => left.boards],
    async settled(page, left) {
      await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'menu' }));
      await stackIdle(page);
      const shown = await homeSees(page);
      expect(shown?.layer, 'the real dashboard').toBe('live');
      expect(shown.boards).toEqual(left.boards);
    },
    opened: page => expect(page.locator(`${MAIN} .listCard`).filter({ hasText: 'Other topic 30' })).toHaveCount(1)
  },
  'the next article opening under its veil': {
    layer: 'articleList',
    veil: true,
    async boot(page) {
      await bootOnList(page);
      this.list = await leftList(page);
      await tapCard(page, cardWith(page, topic(25)));
      await expect(page.locator(MAIN)).toContainText(body(25));
      await expect(page.locator('#nextArticleCard')).toContainText(topic(26));
      await quiet(page);
      await stackIdle(page);
    },
    async left() {
      const read = this.list.sees.map(r => (r.includes(topic(25) + ' ') ? r.replace(/ \+(?=\d+\/\d+$)/, ' ') : r));
      return { ...this.list, sees: read };
    },
    async open(page) {
      await holdPtt(page);
      await pullPastCard(page);
    },
    reveals: [seesRows, left => left.sees],
    async settled(page, left) {
      await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: BOARD }));
      await listAsLeft(page, left, 26);
    },
    opened: page => expect(page.locator(MAIN)).toContainText(body(26))
  }
};

// The pull past the next-article card at the article's end.
async function pullPastCard(page) {
  const reading = await readingRect(page, MAIN);
  const x = reading.left + reading.width / 2;
  const y = reading.top + reading.height - 20;
  await touchDrag(page, { x, y }, { x, y: y - 260 });
}

// The page loads, PTT's answer held. `slow`: the app's limits on it run.
async function loading(page, o) {
  if (!o.slow) await stopLimits(page);
  await o.open(page);
  await expect.poll(() => heldAnswers(page), 'PTT\'s answer to the open is held').toBeGreaterThan(0);
  if (o.veil) await expect(page.locator(VEIL)).toBeVisible();
  else await expect(page.locator('.main.stackEntryLoading'), 'the page loads').toBeVisible();
}
// The page has slid into its place.
const arrived = page => expect.poll(async () => (await dragged(page)).x, 'the page is in its place').toBe(0);
async function start(page, o) {
  await o.boot(page);
  await recordHints(page);
  const left = await o.left(page);
  await loading(page, o);
  await arrived(page);
  return left;
}

// The page under the finger: how far it (from its own place, which is not the
// screen's edge on every screen) and its App Bar have moved, and what shows
// beneath: the kind and place of the page left, and its App Bar.
const dragged = page => page.evaluate(([MAIN, ANY_LAYER]) => {
  const left = el => Math.round(el.getBoundingClientRect().left);
  const layer = [...document.querySelectorAll(ANY_LAYER)].find(el => el.style.zIndex !== '150');
  const veil = document.getElementById('nextArticleVeil');
  return {
    x: Math.round(parseFloat(getComputedStyle(document.querySelector(MAIN)).translate) || 0), bar: left(document.getElementById('mobileAppBar')),
    veil: veil && !veil.hidden ? left(veil) : null,
    layer: layer ? layer.dataset.stackLayer : null, layerX: layer ? left(layer) : null,
    title: !!document.querySelector('.stackUnderlayTitle')
  };
}, [MAIN, ANY_LAYER]);

// A finger on the page, its first move confirming a swipe right; `to(share)`
// drags the page to that share of the screen's width, checking that it
// follows with the page left beneath.
async function finger(page, o, { x = 40 } = {}) {
  const { width, height } = page.viewportSize();
  const y = Math.round(height / 2);
  const contact = await beginArticleTouch(page, { x, y }, { virtualClock: true });
  await contact.move({ x: x + 20, y });
  const follows = async (at, { answered = false } = {}) => {
    await expect.poll(async () => (await dragged(page)).x, 'the page follows the finger').toBe(at);
    const seen = await dragged(page);
    expect(seen.bar, 'its App Bar with it').toBe(at);
    if (o.veil && !answered) expect(seen.veil, 'the veil with it').toBe(at);
    expect(seen).toMatchObject({ layer: o.layer, layerX: 0, title: true });
  };
  return {
    ...contact,
    follows,
    async to(share) {
      const at = Math.round(width * share);
      await contact.move({ x: x + 20 + at, y });
      await follows(at);
      return at;
    }
  };
}

const PAST = 0.6;
const SHORT = 0.35;

for (const [name, o] of Object.entries(OPENS)) {
  test.describe(name, () => {
    test('swiped right past half the screen while it loads: the page left shows at once, and PTT follows', async ({ page }) => {
      const left = await start(page, o);
      const before = await sentCount(page);
      const contact = await finger(page, o);
      await contact.to(SHORT);
      await contact.to(PAST);
      const [sees, arg] = o.reveals;
      await watchFor(page, 'revealed', sees, { arg: arg(left), max: 5000 });
      await contact.release();
      expect(await watched(page, 'revealed'), 'the page left shows within a second').toBeLessThan(1000);
      // PTT is still held: nothing more went out.
      expect(await sentSince(page, before)).toEqual([]);
      await releasePtt(page);
      await o.settled(page, left);
      await stackIdle(page);
      expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
    });

    test('swiped right short while it loads: it slides back, and the open goes on', async ({ page }) => {
      await start(page, o);
      const before = await sentCount(page);
      const contact = await finger(page, o);
      await contact.to(SHORT);
      await contact.release();
      await expect.poll(async () => (await dragged(page)).x, 'the page slides back').toBe(0);
      expect(await sentSince(page, before)).toEqual([]);
      await releasePtt(page);
      await o.opened(page);
      await stackIdle(page);
      expect((await sentSince(page, before)).filter(k => k.includes(LEFT)), 'no Back').toEqual([]);
      expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
    });

    for (const [release, share] of [['short', SHORT], ['past half the screen', PAST]]) {
      test(`PTT's answer arriving under the finger shows on the page where it is; then released ${release}`, async ({ page }) => {
        const left = await start(page, o);
        const contact = await finger(page, o);
        const at = await contact.to(share);
        await releasePtt(page);
        await o.opened(page);
        await quiet(page);
        await contact.follows(at, { answered: true });
        await contact.release();
        if (release === 'short') {
          await expect.poll(async () => (await dragged(page)).x, 'the page slides back').toBe(0);
          await stackIdle(page);
          await o.opened(page);
        } else {
          await o.settled(page, left);
          await stackIdle(page);
        }
        expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
      });
    }
  });
}

const FROM_LIST = OPENS['a board opened from a board list'];
const FROM_HOME = OPENS['a board opened from the home dashboard'];
const POLLED = { ...WORLD, rows: [BOARD, 'Other', 'Polled'], notes: [], polls: ['Polled'] };
const POLLED_HOME = { ...HOME, home: { favorites: ['Other', 'Plain', 'Polled'] }, polls: ['Polled'] };
// The board's entry screen, answered by the app with its checked key.
const ENTRY_SCREENS = {
  'its notes, opened from a board list': { ...FROM_LIST, tap: page => tapCard(page, boardCard(page, 'Noted')) },
  'its poll question, opened from a board list': {
    ...FROM_LIST, boot: page => bootPhonePtt(page, POLLED), tap: page => tapCard(page, boardCard(page, 'Polled'))
  },
  // Not its notes: the dashboard's open answers those in the same send.
  'its poll question, opened from the home dashboard': {
    ...FROM_HOME, boot: page => bootPhonePtt(page, POLLED_HOME),
    tap: page => tapAt(page, page.locator('#homeDashboard [data-home-board="Polled"]'))
  }
};

// PTT silent on that key: the app stops waiting (#494). The page under the
// finger stays the loading page, never PTT's own screen, and the page left
// shows once the finger lifts, held whatever PTT answers later.
for (const [name, entry] of Object.entries(ENTRY_SCREENS)) {
  test(`PTT silent past a board's entry screen (${name}), under the finger: told, and once released the page left shows`, async ({ page }) => {
    const o = {
      ...entry,
      slow: true,
      async open(page) {
        await holdFrom(page, { surface: 'articleList' });
        await entry.tap(page);
      }
    };
    const left = await start(page, o);
    const contact = await finger(page, o);
    const at = await contact.to(PAST);
    await expect.poll(async () => (await recordedHints(page)).filter(h => LOST.test(h)).length, { message: 'the reader is told', timeout: 15000 }).toBe(1);
    await expect(page.locator('.main.stackEntryLoading'), 'the loading page stays under the finger').toHaveCount(1);
    await contact.follows(at);
    const before = await sentCount(page);
    const [sees, arg] = o.reveals;
    await watchFor(page, 'revealed', sees, { arg: arg(left), max: 5000 });
    await contact.release();
    expect(await watched(page, 'revealed'), 'the page left shows within a second').toBeLessThan(1000);
    expect(await sentSince(page, before), 'nothing more went out').toEqual([]);
    await stackIdle(page);
    await releasePtt(page);
    await quiet(page);
    await stackIdle(page);
    expect(await page.evaluate(`(${sees})(${JSON.stringify(arg(left))})`), "PTT's late answer changes nothing").toBe(true);
    expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h)), 'told once').toHaveLength(1);
  });
}

const ARTICLE = OPENS['an article opened from its list'];
const NEXT = OPENS['the next article opening under its veil'];
// PTT's list loses the articles from `id` on, `count` of them.
const removeArticles = (page, id, count) => page.evaluate(([board, id, count]) => {
  const { articles } = window.__phonePtt.boardOf(board);
  articles.splice(id - 1, count);
}, [BOARD, id, count]);

// The open fails under the finger: PTT no longer lists the article.
for (const [release, share] of [['short', SHORT], ['past half the screen', PAST]]) {
  test(`an open that fails under the finger, released ${release}: the notice shows, and the page slides out over its list on the lift`, async ({ page }) => {
    await bootOnList(page);
    await recordHints(page);
    await holdPtt(page);
    await stopLimits(page);
    await removeArticles(page, 25, 1);
    await tapCard(page, cardWith(page, topic(25)));
    await expect(page.locator('.main.stackEntryLoading'), 'the page loads').toBeVisible();
    await arrived(page);
    const contact = await finger(page, ARTICLE);
    const at = await contact.to(share);
    await releasePtt(page);
    await expect.poll(async () => (await recordedHints(page)).some(h => GONE.test(h)), { timeout: 15000 }).toBe(true);
    await contact.follows(at);
    await contact.release();
    await stackIdle(page);
    await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes(topic(30)))).toBe(true);
    expect((await dragged(page)).x).toBe(0);
    expect(await mainText(page)).not.toContain('Body of article');
  });
}

test('the next articles gone from PTT\'s list under the finger: the article stays held, where the finger holds it', async ({ page }) => {
  const left = await start(page, NEXT);
  await removeArticles(page, 26, 5);
  const contact = await finger(page, NEXT);
  const at = await contact.to(SHORT);
  await releasePtt(page);
  await expect.poll(async () => (await recordedHints(page)).some(h => GONE.test(h)), { timeout: 15000 }).toBe(true);
  await contact.follows(at, { answered: true });
  // The held article's own copy is what the reader sees on the page.
  const cover = page.locator('[data-stack-layer="article"]').filter({ hasText: body(25) });
  await expect.poll(async () => Math.round((await cover.boundingBox()).x), 'the held article is where the finger holds it').toBe(at);
  await contact.release();
  await expect.poll(async () => Math.round((await cover.boundingBox()).x), 'and slides back with it').toBe(0);
  // A second swipe, past half, leaves it for the list.
  await expect.poll(() => page.evaluate(() => !document.querySelector('.stackUnderlay'))).toBe(true);
  const again = await finger(page, NEXT);
  await again.move({ x: 60 + Math.round(page.viewportSize().width * PAST), y: 400 });
  await again.release();
  await expect.poll(() => page.evaluate(seesRows, left.sees)).toBe(true);
  await stackIdle(page);
});

test('the article after a gone next article opens under the same veil, where the finger holds it', async ({ page }) => {
  await start(page, NEXT);
  await removeArticles(page, 26, 1);
  const contact = await finger(page, NEXT);
  const at = await contact.to(SHORT);
  // The veil's place on every frame it shows (its fade included).
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    window.__veilX = [];
    window.__paintedFrame.add(() => {
      const veil = document.getElementById('nextArticleVeil');
      if (veil && !veil.hidden) window.__veilX.push(Math.round(veil.getBoundingClientRect().left));
    });
  });
  await releasePtt(page);
  await expect(page.locator(MAIN)).toContainText(body(27), { timeout: 15000 });
  await contact.follows(at, { answered: true });
  expect([...new Set(await page.evaluate(() => window.__veilX))]).toEqual([at]);
  await contact.release();
  await stackIdle(page);
  expect((await dragged(page)).x).toBe(0);
  await expect(page.locator(MAIN)).toContainText(body(27));
});

for (const [name, o] of [['an article', ARTICLE], ['the next article', NEXT]]) {
  test(`a second finger on ${name} loading lets go of it: it slides back, and the open goes on`, async ({ page }) => {
    await start(page, o);
    const before = await sentCount(page);
    const contact = await finger(page, o);
    await contact.to(PAST);
    await contact.second({ x: 200, y: 400 });
    await expect.poll(async () => (await dragged(page)).x, 'the page slides back').toBe(0);
    await contact.release();
    await releasePtt(page);
    await o.opened(page);
    await stackIdle(page);
    expect((await sentSince(page, before)).filter(k => k.includes(LEFT)), 'no Back').toEqual([]);
  });

  test(`a finger that starts up or down on ${name} loading moves nothing, and the open goes on`, async ({ page }) => {
    await start(page, o);
    const { width } = page.viewportSize();
    const contact = await beginArticleTouch(page, { x: 100, y: 500 }, { virtualClock: true });
    await contact.move({ x: 104, y: 460 });
    await contact.move({ x: width - 20, y: 440 });
    expect((await dragged(page)).x, 'the page stays').toBe(0);
    await contact.release();
    await releasePtt(page);
    await o.opened(page);
    await stackIdle(page);
  });

  test(`with reduced motion, a swipe right on ${name} loading still follows the finger and leaves on the lift`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const left = await start(page, o);
    const contact = await finger(page, o);
    await contact.to(PAST);
    await contact.release();
    await expect.poll(() => page.evaluate(seesRows, left.sees)).toBe(true);
    await releasePtt(page);
    await o.settled(page, left);
    await stackIdle(page);
  });

  test(`Back with a finger resting on ${name} loading still shows the list at once`, async ({ page }) => {
    const left = await start(page, o);
    const contact = await beginArticleTouch(page, { x: 100, y: 500 }, { virtualClock: true });
    await watchFor(page, 'revealed', seesRows, { arg: left.sees, max: 5000 });
    await androidBack(page);
    expect(await watched(page, 'revealed'), 'the list shows within a second').toBeLessThan(1000);
    await contact.release();
    await releasePtt(page);
    await o.settled(page, left);
    await stackIdle(page);
  });
}

// The page's slide in, slowed until it can be stopped halfway: the finger
// lands on the page on its way.
test('a swipe begun while the page still slides in takes the page from where it is', async ({ page }) => {
  await bootOnList(page);
  const session = await cdp(page);
  await session.send('Animation.enable');
  await session.send('Animation.setPlaybackRate', { playbackRate: 0.025 });
  await loading(page, ARTICLE);
  expect(await page.evaluate(() => {
    const slides = document.getAnimations().filter(a => a.transitionProperty === 'translate');
    for (const slide of slides) {
      slide.pause();
      slide.currentTime = slide.effect.getTiming().duration / 2;
    }
    return slides.length;
  }), 'the page slides in').toBeGreaterThan(0);
  await session.send('Animation.setPlaybackRate', { playbackRate: 1 });
  const { width } = page.viewportSize();
  expect((await dragged(page)).x, 'the page is on its way').toBeGreaterThan(0);
  const contact = await beginArticleTouch(page, { x: 300, y: 400 }, { virtualClock: true });
  await contact.move({ x: 320, y: 400 });
  // Held from here on: the page no longer slides by itself.
  const taken = (await dragged(page)).x;
  expect(taken).toBeGreaterThan(0);
  expect(taken).toBeLessThan(width * 0.6);
  await contact.move({ x: 319, y: 400 });
  expect((await dragged(page)).x, 'the page stays under the finger').toBe(taken - 1);
  const back = taken - 1;
  await contact.move({ x: 320 - back, y: 400 });
  await expect.poll(async () => (await dragged(page)).x, 'and follows it').toBe(taken - back);
  await contact.move({ x: 321 - taken, y: 400 });
  await contact.release();
  await releasePtt(page);
  await ARTICLE.opened(page);
  await stackIdle(page);
  expect((await dragged(page)).x).toBe(0);
});

test('a tap on the list a swipe revealed while an article loaded opens the article tapped once PTT is back', async ({ page }) => {
  await start(page, ARTICLE);
  const contact = await finger(page, ARTICLE);
  await contact.to(PAST);
  await contact.release();
  const layerCard = page.locator(`${ANY_LAYER} .listCard`).filter({ hasText: topic(22) }).first();
  // Once the slide has ended, as for any Back: the stack takes the revealed
  // list's taps from then on.
  await expect.poll(() => page.evaluate(() => !!window.__app.navigationStack.handoff)).toBe(true);
  await layerCard.locator('.listCardBody').tap();
  expect(await heldAnswers(page), 'PTT has not answered yet').toBeGreaterThan(0);
  await releasePtt(page);
  await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id), { timeout: 15000 }).toBe(22);
  await expect(page.locator(MAIN)).toContainText(body(22));
  expect((await recordedHints(page)).filter(h => FORBIDDEN.test(h))).toEqual([]);
});
