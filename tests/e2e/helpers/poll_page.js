// The page of a board's poll results (投票結果, #546) on the controlled phone
// (helpers/phone_ptt.js): the results PTT holds, how the reader opens them, and what
// each painted frame showed.
const { expect } = require('@playwright/test');
const { pollReport } = require('./poll_pager');
const { installPaintedFrameProbe } = require('./layout');
const { touchDrag } = require('./real_input');
const { appBar, articleListQuiet, bootPhonePtt, quiet, listRests, swipeUntil, holdPtt, releasePtt, heldAnswers } = require('./phone_ptt');

const PAGE = '[data-local-page="polls"]';
const LAYER = '[data-stack-layer="localPage"]:not([data-stack-parked])';
// The page the reader sees, whichever shows it.
const EITHER = `${LAYER}, ${PAGE}`;
const BOARD = 'Topics';
const OTHER = 'Other';

// `count` closed polls, the newest first. The comments of the first name article
// 12 of its board and article 7 of the board Other; the last poll's names article 20.
const polls = count => Array.from({ length: count }, (_, i) => ({
  title: `Lunch ${count - i}`, closed: '12/01/2026 10:00:00', voters: 6 + i, maxChoices: 1,
  body: [`Where the group eats, round ${count - i}.`],
  options: [{ text: 'A noodle shop', votes: 4 + i }, { text: 'B rice shop', votes: 2 }],
  comments: [{ id: `voter${i}`, text: i === 0 ? 'see {aid:12} and {aid:7@Other} first' : i === count - 1 ? 'the rules are in {aid:20}' : 'fine' }]
}));
const results = count => pollReport(polls(count));
// Reads more than four of PTT's pages on this phone.
const LONG = results(9);

const world = (pollResults = LONG, more = {}) => ({
  ...(more.world?.home ? {} : { board: BOARD, rows: [BOARD, OTHER] }), latency: 60,
  boards: { [BOARD]: { size: 120, pollResults, ...more.topics }, [OTHER]: { size: 30, ...more.other } }, ...more.world
});

// On the board's list, scrolled off its end, with a row selected there.
async function bootAtList(page, pollResults, more = {}) {
  await bootPhonePtt(page, world(pollResults, more));
  if (more.world?.home) {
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

async function openFromMore(page) {
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__pollResults"]').tap();
  // It takes the touches until it is gone.
  await expect(page.locator('[data-sheet]')).toHaveCount(0);
}

// The page has slid in, its App Bar naming the results and the board.
async function pageShown(page, board = BOARD) {
  await expect(page.locator(PAGE)).toBeVisible();
  await page.waitForFunction(sel => {
    const el = document.querySelector(sel);
    return el && !el.classList.contains('stackMoving') && !window.__app.navigationStack.handingOff && !window.__app.articleGestures.entry;
  }, PAGE);
  const title = await page.evaluate(() => window.__i18n('pollResults_title'));
  await expect.poll(() => appBar(page)).toEqual({ title, subtitle: board });
}

// The rows of the page, without what the app draws below them.
const pageRows = (page, root = EITHER) => page.locator(root).first().evaluate(el =>
  [...el.querySelectorAll('[type="bbsrow"][srow]')].map(row => row.textContent.trimEnd()));
// The report as PTT's pager wraps it, without the blank rows at its end.
const allRows = page => page.evaluate(() => {
  const rows = window.__phonePtt.state.pollPager.allRows().map(row => row.replace(/\x1b\[[0-9;]*m/g, '').trimEnd());
  return rows.slice(0, rows.findLastIndex(row => row) + 1);
});
// The app's own line under them, or ''.
const endLine = (page, root = EITHER) => page.locator(root).first().evaluate(el => el.querySelector('.stopLine')?.textContent || '');

const readWhole = async page => {
  await expect.poll(() => page.evaluate(() => {
    const opened = window.__app.pollResults._shown;
    return !!opened && !opened.next && opened.reading.complete;
  }), { timeout: 20000 }).toBe(true);
  await quiet(page);
};

// Opened, with PTT answering page by page and no more once the page holds `pages`
// of PTT's pages. Its next answer is held.
async function readPages(page, pages) {
  await holdPtt(page);
  await openFromMore(page);
  const height = await page.evaluate(() => window.__app.buf.rows - 1);
  const read = () => page.evaluate(() => window.__app.pollResults._shown?.reading.state.rows.length || 0);
  while (await read() < height * (pages - 1) + 1) {
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await releasePtt(page, { thenHold: true });
  }
  await pageShown(page);
}

const settled = page => page.waitForFunction(() => !window.__app.navigationStack.handingOff && !window.__app.articleGestures.exitUnderlay);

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
// once: 'poll', 'pollLayer', 'list', 'listLayer', 'article', 'articleLayer', 'loading'
// (a page coming in still blank), or 'ptt' for anything else on the terminal.
async function watchFrames(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    if (window.__frames) return void (window.__frames.length = 0);
    window.__frames = [];
    window.__paintedFrame.add(() => {
      const bar = document.getElementById('mobileAppBar')?.getBoundingClientRect().bottom || 0;
      const tool = document.getElementById('mobileToolbar')?.getBoundingClientRect().top || innerHeight;
      const main = document.elementFromPoint(innerWidth / 2, (bar + tool) / 2)?.closest('.main');
      if (!main) return;
      const layer = main.getAttribute('data-stack-layer');
      const kind = main.closest('.stackEntryLoading') ? 'loading'
        : main.matches('.localPage') || layer === 'localPage' ? 'poll'
          : main.querySelector('.listBodyView') ? 'list'
            : /作者|Body of article/.test(main.textContent) ? 'article' : 'ptt';
      const shown = kind + (layer ? 'Layer' : '');
      if (window.__frames.at(-1) !== shown) window.__frames.push(shown);
    });
  });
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

const guardHits = page => page.evaluate(() => window.__nativeGridGuard.hits);

module.exports = {
  readPages, PAGE, LAYER, BOARD, OTHER, LONG, results, bootAtList, listPlace, openFromMore, pageShown, pageRows, layout, allRows, endLine, readWhole, place, atEnd,
  settled, watchFrames, framesSeen, swipePage, pullPage, dragList, tapListCard, guardHits
};
