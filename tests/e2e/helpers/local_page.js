// A page of a board's article list that the app holds itself (local_page.js) on the
// controlled phone (helpers/phone_ptt.js): how the reader opens it and moves on it, and
// what each painted frame showed. 投票結果: helpers/poll_page.js; 進板畫面:
// helpers/notes_page.js.
const { expect } = require('@playwright/test');
const { installPaintedFrameProbe } = require('./layout');
const { touchDrag } = require('./real_input');
const { androidBack, appBar, articleListQuiet, bootPhonePtt, holdPtt, quiet, listRests, swipeUntil, tapAt } = require('./phone_ptt');

const LAYER = '[data-stack-layer="localPage"]:not([data-stack-parked])';
const BOARD = 'Topics';
const OTHER = 'Other';

// On the board's list, scrolled off its end, with a row selected there.
async function bootAtList(page, world) {
  await bootPhonePtt(page, world);
  if (world.home) {
    await page.locator(`#homeDashboard [data-home-board="${BOARD}"]`).tap();
    await articleListQuiet(page);
  }
  await installPaintedFrameProbe(page);
  const end = await scrollOf(page);
  await swipeUntil(page, 220, async () => await scrollOf(page) < end - 150, 'the list is off its end', { max: 4 });
  await listRests(page);
}

const scrollOf = page => page.evaluate(() => document.querySelector('.main:not([data-stack-layer]) .listBodyView').scrollTop);

// The list's place where the reader sees it: the row at its top, how far that is
// scrolled out, and the row selected.
const listPlace = page => page.evaluate(() => {
  const view = [...document.querySelectorAll('.main .listBodyView')].filter(v => v.getClientRects().length).at(-1);
  if (!view) return null;
  const edge = view.getBoundingClientRect().top;
  const card = [...view.querySelectorAll('.listCard')].find(c => c.textContent.trim() && c.getBoundingClientRect().bottom > edge + 1);
  return {
    top: card?.querySelector('.listCardNum')?.textContent.trim(), offset: Math.round(card.getBoundingClientRect().top - edge),
    selected: window.__app.listSession._selectedNum
  };
});

const settled = page => page.waitForFunction(() => !window.__app.navigationStack.handingOff && !window.__app.articleGestures.exitUnderlay);

// The list the reader sees, the real one or its live layer, dragged down by `dy`.
async function dragList(page, dy) {
  const x = await page.evaluate(() => innerWidth / 2);
  const y = 200;
  await touchDrag(page, { x, y }, { x, y: y + dy }, 12, { restMs: 120 });
}
// A tap on the card of article `id` where the reader sees it.
async function tapListCard(page, id) {
  let at = null;
  await expect.poll(async () => (at = await page.evaluate(id => {
    for (const num of document.querySelectorAll('.listCardNum')) {
      if (num.textContent.trim() !== String(id)) continue;
      const box = num.closest('.listCard').getBoundingClientRect();
      const x = innerWidth / 2;
      const y = box.top + box.height / 2;
      if (document.elementFromPoint(x, y)?.closest('.listCard') === num.closest('.listCard')) return { x, y };
    }
    return null;
  }, id)), { message: `article ${id} is on the list shown` }).not.toBeNull();
  await page.touchscreen.tap(at.x, at.y);
}

// The article PTT shows, by its board and number, at rest in front of the reader.
const openId = page => page.evaluate(() => {
  const { state } = window.__phonePtt;
  return state.surface === 'article' ? `${state.board.name} ${state.open.id}` : null;
});
async function articleShown(page, id) {
  await expect.poll(() => openId(page)).toBe(id);
  await settled(page);
  await quiet(page);
}

const guardHits = page => page.evaluate(() => window.__nativeGridGuard.hits);

// `doc`: what the page shows (page_stack.js); `more`: its entry in the More sheet;
// `title`: the i18n key of its name; `controller`: where the app keeps it; `kind`: its
// name among the painted frames.
function localPage({ doc, more, title, controller, kind }) {
  const PAGE = `[data-local-page="${doc}"]`;
  // The page the reader sees, whichever shows it.
  const EITHER = `${LAYER}, ${PAGE}`;

  async function openFromMore(page) {
    await page.locator('[data-key="__more"]').tap();
    await page.locator(`[data-key="${more}"]`).tap();
    // It takes the touches until it is gone.
    await expect(page.locator('[data-sheet]')).toHaveCount(0);
  }

  // The page has slid in, its App Bar naming it and the board.
  async function pageShown(page, board = BOARD) {
    await expect(page.locator(PAGE)).toBeVisible();
    await page.waitForFunction(sel => {
      const el = document.querySelector(sel);
      return el && !el.classList.contains('stackMoving') && !window.__app.navigationStack.handingOff && !window.__app.articleGestures.entry;
    }, PAGE);
    const named = await page.evaluate(key => window.__i18n(key), title);
    await expect.poll(() => appBar(page)).toEqual({ title: named, subtitle: board });
  }

  // The rows of the page, without what the app draws below them.
  const pageRows = (page, root = EITHER) => page.locator(root).first().evaluate(el =>
    [...el.querySelectorAll('[type="bbsrow"][srow]')].map(row => row.textContent.trimEnd()));
  // The app's own line under them, or ''.
  const endLine = (page, root = EITHER) => page.locator(root).first().evaluate(el => el.querySelector('.stopLine')?.textContent || '');

  const readWhole = async page => {
    await expect.poll(() => page.evaluate(name => {
      const opened = window.__app[name]._shown;
      return !!opened && !opened.next && opened.reading.complete;
    }, controller), { timeout: 20000 }).toBe(true);
    await quiet(page);
  };

  // The row at the top of the page, and its offset there: on the page itself, or on
  // its live layer.
  const place = page => page.evaluate(([real, layer]) => {
    const el = [...document.querySelectorAll(`${layer}, ${real}`)].find(e => e.getClientRects().length);
    if (!el) return null;
    const top = el.getBoundingClientRect().top;
    const row = [...el.querySelectorAll('[type="bbsrow"][srow]')].find(r => r.getClientRects().length && r.getBoundingClientRect().bottom > top + 1);
    return row && { srow: Number(row.getAttribute('srow')), offset: Math.round(row.getBoundingClientRect().top - top) };
  }, [PAGE, LAYER]);

  // Whether the reader sees the very end of what the page holds: its last line, and
  // nothing left to scroll to.
  const atEnd = page => page.evaluate(([real, layer]) => {
    const el = [...document.querySelectorAll(`${layer}, ${real}`)].find(e => e.getClientRects().length);
    const last = el && ([...el.querySelectorAll('.stopLine')].at(-1) || [...el.querySelectorAll('[type="bbsrow"][srow]')].at(-1));
    if (!last) return false;
    const box = el.getBoundingClientRect();
    const { top, bottom } = last.getBoundingClientRect();
    return el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && top >= box.top && bottom <= box.bottom + 1;
  }, [PAGE, LAYER]);

  // The page's box on the screen and the height of its first line of text: an article's.
  const layout = (page, root = EITHER) => page.locator(root).first().evaluate(el => {
    const { top, height, width } = el.getBoundingClientRect();
    const row = [...el.querySelectorAll('[type="bbsrow"][srow]')].find(r => r.textContent.trim());
    return [top, height, width, row.getBoundingClientRect().height, parseFloat(getComputedStyle(row).fontSize)].map(Math.round);
  });

  // What each painted frame shows in the middle of the reading area, repeated frames
  // once: the page's `kind` ('poll'), 'pollLayer', 'list', 'listLayer', 'article', 'articleLayer', 'loading'
  // (a page coming in still blank), 'movie' (PTT's screen on a page of the app's), or
  // 'ptt' for anything else on the terminal.
  async function watchFrames(page) {
    await installPaintedFrameProbe(page);
    await page.evaluate(name => {
      if (window.__frames) return void (window.__frames.length = 0);
      window.__frames = [];
      window.__paintedFrame.add(() => {
        const bar = document.getElementById('mobileAppBar')?.getBoundingClientRect().bottom || 0;
        const tool = document.getElementById('mobileToolbar')?.getBoundingClientRect().top || innerHeight;
        const main = document.elementFromPoint(innerWidth / 2, (bar + tool) / 2)?.closest('.main');
        if (!main) return;
        const layer = main.getAttribute('data-stack-layer');
        const kind = main.closest('.stackEntryLoading') ? 'loading'
          : main.matches('.localPage') || layer === 'localPage' ? name
            : main.querySelector('.listBodyView') ? 'list'
              : /作者|Body of article/.test(main.textContent) ? 'article' : 'ptt';
        const shown = main.matches('.screenPageScreen') ? 'movie' : kind + (layer ? 'Layer' : '');
        if (window.__frames.at(-1) !== shown) window.__frames.push(shown);
      });
    }, kind);
  }
  const framesSeen = page => page.evaluate(() => window.__frames.slice());

  // Swipes the page with a finger until `until`.
  async function swipePage(page, dy, until, { root = PAGE, max = 20 } = {}) {
    for (let i = 0; i < max; i++) {
      if (await until()) return;
      const box = await page.locator(root).first().boundingBox();
      const from = { x: box.x + box.width / 2, y: box.y + (dy < 0 ? box.height * 0.8 : box.height * 0.2) };
      await touchDrag(page, from, { x: from.x, y: from.y + dy }, 12, { restMs: 120 });
    }
    expect(await until(), 'the page came to it').toBe(true);
  }

  // The reader pulls the page down from its top.
  async function pullPage(page) {
    await swipePage(page, 500, () => page.locator(PAGE).evaluate(el => el.scrollTop <= 0));
    const box = await page.locator(PAGE).boundingBox();
    const x = box.x + box.width / 2;
    await touchDrag(page, { x, y: box.y + 60 }, { x, y: box.y + 360 }, 12, { restMs: 100 });
  }

  const code = (page, n) => page.locator(`${PAGE} a.aidLink`).nth(n);

  // Taps the `n`th article code of the page, brought in sight first.
  async function tapCode(page, n) {
    const visible = () => code(page, n).evaluate((el, sel) => {
      const a = el.getBoundingClientRect();
      const box = el.closest(sel).getBoundingClientRect();
      return a.top > box.top + 40 && a.bottom < box.bottom - 40;
    }, PAGE);
    await expect(code(page, n)).toHaveCount(1);
    const above = await code(page, n).evaluate((el, sel) =>
      el.getBoundingClientRect().top < el.closest(sel).getBoundingClientRect().top + 40, PAGE);
    await swipePage(page, above ? 220 : -220, visible);
    await tapAt(page, code(page, n));
  }

  // Back from the article over the page with PTT held: the first frame that does not
  // show the article shows the page, where it was.
  async function backShowsPage(page, at) {
    await watchFrames(page);
    await holdPtt(page);
    await androidBack(page);
    await expect(page.locator(LAYER)).toBeVisible();
    await expect.poll(async () => (await framesSeen(page)).at(-1)).toBe(`${kind}Layer`);
    expect((await framesSeen(page)).filter(frame => !/^article/.test(frame) && frame !== `${kind}Layer`)).toEqual([]);
    expect(await place(page)).toEqual(at);
  }

  return {
    PAGE, openFromMore, pageShown, pageRows, endLine, readWhole, place, atEnd, layout, watchFrames, framesSeen, swipePage, pullPage, tapCode, backShowsPage
  };
}

module.exports = { localPage, LAYER, BOARD, OTHER, bootAtList, listPlace, settled, dragList, tapListCard, articleShown, guardHits };
