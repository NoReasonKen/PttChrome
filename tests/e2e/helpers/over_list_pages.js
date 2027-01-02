// The pages that open over the easy-reading article list or an easy-reading
// article and are neither: 進板畫面, still or animated, 投票結果, 查詢作者 (over the
// list) and 動畫 (over the article). PTT shows a screen of its own behind each while it opens, and
// behind an animated entry screen, 查詢作者 and 動畫 as long as they show. Each is opened the way a phone
// reader does.
//
// PTT is the controlled one of helpers/article_shortcut_search.js.
const { expect } = require('@playwright/test');
const ptt = require('./ptt');
const { waitScreenSettled } = require('./replay');
const { bootNestedShortcutSearch, waitList, waitArticle, tapCard } = require('./article_shortcut_search');
const { recordHints } = require('./stack_routes');
const { usePhone, MAIN } = require('./phone_ptt');

const text = (page, key) => page.evaluate(k => window.__i18n(k), key);

async function fromMore(page, key, title) {
  await page.locator('[data-key="__more"]').tap();
  const item = page.locator(`[data-key="${key}"]`);
  await expect(item).toHaveText(await text(page, title));
  await item.tap();
}

// Long-press the card with `title`. Desktop Chromium sends no contextmenu for
// a CDP long press, so the event is made here, as mobile_post_info does.
async function fromCard(page, title, key) {
  await page.evaluate(([title, main]) => {
    const card = [...document.querySelectorAll(`${main} .listCard`)].find(c => c.textContent.includes(title));
    const el = card.querySelector('.listCardBody') || card;
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('contextmenu', {
      bubbles: true, cancelable: true, pointerType: 'touch',
      clientX: r.left + Math.min(r.width / 2, 20), clientY: r.top + r.height / 2
    }));
  }, [title, MAIN]);
  await page.locator(`[data-sheet="context"] [data-cmenu="${key}"]`).tap();
}

// `over`: the page it opens over; `shown`: the page's element; `controller`:
// the app's module, for its phase; `title`: its App Bar's title.
const PAGES = {
  '進板畫面': {
    over: 'list', controller: 'boardNotes', shown: '[data-local-page="notes"]', title: 'boardNotes_title',
    open: page => fromMore(page, '__boardNotes', 'boardNotes_title'),
    // A live layer of the page stack: Back shows it again under an article opened
    // from it.
    stacks: true
  },
  // An animated one still plays on PTT's own screen; it does not end by itself here.
  '動畫進板畫面': {
    over: 'list', controller: 'boardMovie', shown: '[data-board-notes-page]', title: 'boardNotes_title',
    open: async page => {
      await page.evaluate(() => { Object.assign(window.__shortcutServer.state, { notes: 'movie', notesFrames: 1000 }); });
      await fromMore(page, '__boardNotes', 'boardNotes_title');
    }
  },
  '投票結果': {
    over: 'list', controller: 'pollResults', shown: '[data-local-page="polls"]', title: 'pollResults_title',
    open: page => fromMore(page, '__pollResults', 'pollResults_title'),
    stacks: true
  },
  '查詢作者': {
    over: 'list', controller: 'userQuery', shown: '[data-user-query-page]', title: 'userQuery_title',
    open: page => fromCard(page, 'Re: [Talk] Beta topic', 'queryAuthor')
  },
  '動畫': {
    over: 'article', controller: 'articleMovie', shown: '[data-article-movie-page]', title: 'articleMovie_title',
    open: page => fromMore(page, '__articleMovie', 'articleMovie_title')
  }
};

const quietNow = page => page.evaluate(() => {
  const app = window.__app;
  const s = window.__shortcutServer.state;
  return app.commandQueue.idle && !s.queuedResponses && !app.navigationStack.handoff && !app.articleGestures.entry &&
    !document.querySelector('.stackUnderlay, .stackMoving') ? window.__gestureSent.length : -1;
});
async function quiet(page) {
  let last = -1;
  await expect.poll(async () => {
    const n = await quietNow(page);
    const same = n >= 0 && n === last;
    last = n;
    return same;
  }, { intervals: [300], timeout: 15000 }).toBe(true);
}

// The board's list on the owner's phone (411×840), opened from the home
// dashboard, which stays alive under it. With `over: 'article'`, Alpha opened
// from that list.
async function bootOver(page, over = 'list', options = {}) {
  await usePhone(page);
  await bootNestedShortcutSearch(page, {
    startAtMain: true, homeMenu: true, ptList: true, dynamicRows: true, extraArticles: 30,
    movies: ['Alpha'], ...options
  });
  // The animation does not end by itself.
  await page.evaluate(() => { window.__shortcutServer.state.movieFrames = 1000; });
  // No background reads: the keys sent are the reader's own.
  await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0 });
  await page.evaluate(() => {
    const home = window.__app.homeDashboard;
    home._state.fetchedAt = Date.now();
    home._set({ boards: [{ name: 'Test', desc: 'controlled' }] });
  });
  await waitScreenSettled(page, { 0: '主功能表' });
  await page.locator('#homeDashboard [data-home-board="Test"]').tap();
  await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
  await quiet(page);
  if (over === 'article') {
    await tapCard(page, 'Alpha topic');
    await waitArticle(page, 'Alpha');
    await quiet(page);
  }
  await recordHints(page);
}

// 投票結果 with its first page shown and the rest still being read: PTT takes
// `ms` for each answer from now on.
async function openHalfRead(page, ms = 1500) {
  await page.evaluate(ms => { window.__shortcutServer.state.replyDelayMs = ms; }, ms);
  await PAGES['投票結果'].open(page);
  await pageRests(page, PAGES['投票結果']);
}

// The page shows, in its place.
const pageRests = (page, over) => page.waitForFunction(([controller, shown]) => {
  const el = document.querySelector(shown);
  return window.__app[controller].pageShown && !!el && !el.classList.contains('stackMoving') &&
    Math.round(el.getBoundingClientRect().left) === 0;
}, [over.controller, over.shown]);

// What the reader sees of the page and the App Bars now. `page`: how far the
// page is from its place, null without one; `bar`: the same of the App Bar
// that moves, null when none does; `title`: that App Bar's title; `still`: the
// text of the App Bar that stays, the page's own at rest; `below`: where the
// pages under it are; `blank`: whether the page shows nothing.
function readBars() {
  const left = el => Math.round(el.getBoundingClientRect().left);
  const page = document.querySelector('.screenPage, .userQueryPage, .localPage');
  const real = document.querySelector('#mobileAppBar');
  const moving = document.querySelector('.mobileAppBar.stackMoving');
  // Slid out of sight, it is no App Bar on its way.
  const bar = moving && (page || left(moving) < innerWidth) ? moving : null;
  const still = document.querySelector('.stackUnderlayTitle') || real;
  return {
    page: page && left(page),
    bar: bar && left(bar),
    title: bar && bar.querySelector('.mobileAppBarTitle').textContent,
    still: still.querySelector('.mobileAppBarText').textContent,
    blank: !!page && !page.textContent.trim(),
    below: [...new Set([...document.querySelectorAll('.main:not(.screenPageScreen):not(.localPage)')].map(left))]
  };
}
const barsNow = page => page.evaluate(readBars);

// Records every frame from now on, until `recordedFrames` returns them.
async function recordFrames(page) {
  await page.evaluate(`window.__readBars = ${readBars}`);
  await page.evaluate(() => {
    const frames = [];
    let on = true;
    const step = () => {
      if (!on) return;
      frames.push(window.__readBars());
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    window.__barFrames = () => {
      on = false;
      return frames;
    };
  });
}
const recordedFrames = page => page.evaluate(() => window.__barFrames());

module.exports = { PAGES, text, fromMore, bootOver, quiet, openHalfRead, pageRests, barsNow, recordFrames, recordedFrames };
