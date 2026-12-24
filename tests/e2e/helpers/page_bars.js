// The page's bars, watched by every change of the DOM (MutationObserver), not
// by one look: the recorder a spec starts (recordBars), and the title guard
// every phone test runs under (installBarTitleGuard, below).
//
// The recorder: every state of the page's bars over a stretch of a test, not
// one look at its end: the App Bar's title and subtitle, and the toolbar's six
// slots, as the reader could see them (one entry per change of the DOM). A page
// kept on screen while the app drives PTT elsewhere keeps its bars
// (docs/mobile.md, "The page's bars during a run").
const { expect } = require('@playwright/test');

// In the page: calls `onState` with read()'s result now and on every DOM change
// that alters it (null: no state to report).
function barWatcher() {
  window.__watchBars = (read, onState, attributeFilter) => {
    let last;
    const check = () => {
      const now = read();
      const key = JSON.stringify(now);
      if (now === null || key === last) return;
      last = key;
      onState(now);
    };
    const observer = new MutationObserver(check);
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter });
    check();
    return observer;
  };
}

// Starts recording, or starts over. The first entry is what shows now:
// { title, subtitle, slots: [key, or null for an empty slot], off: [greyed keys] }.
// The toolbar is unmounted while a sheet's text field has the keyboard: start
// before the sheet opens; the moments without both bars are no states.
async function recordBars(page) {
  await page.evaluate(barWatcher);
  await page.evaluate(() => {
    window.__bars?.observer.disconnect();
    const read = () => {
      const bar = document.getElementById('mobileAppBar');
      const slots = [...document.querySelectorAll('#mobileToolbar .mobileToolbarBar > *')];
      if (!bar || !slots.length) return null;
      return {
        title: bar.querySelector('.mobileAppBarTitle')?.textContent.trim() || '',
        subtitle: bar.querySelector('.mobileAppBarSubtitle')?.textContent.trim() || '',
        slots: slots.map(el => el.getAttribute('data-key')),
        off: slots.filter(el => el.disabled || el.getAttribute('aria-disabled') === 'true').map(el => el.getAttribute('data-key'))
      };
    };
    if (!read()) throw new Error('recordBars: the page shows no bars');
    const states = [];
    const observer = window.__watchBars(read, now => states.push(now), ['data-key', 'disabled', 'aria-disabled']);
    window.__bars = { states, observer };
  });
}

const barStates = page => page.evaluate(() => window.__bars.states);

const name = s => [s.title, s.subtitle].filter(Boolean).join(' / ');
const changes = list => list.filter((v, i) => i === 0 || v !== list[i - 1]);

// The bars stayed the shown page's from the recording's start: its title and
// subtitle, and each entry in its slot. An entry may be greyed meanwhile.
async function expectBarsKept(page, what) {
  const states = await barStates(page);
  expect(changes(states.map(name)), `the App Bar's titles, ${what}`).toEqual([name(states[0])]);
  expect(changes(states.map(s => s.slots.join(' '))), `the toolbar's entries, ${what}`).toEqual([states[0].slots.join(' ')]);
  return states;
}

// The jump opened another page: the page left keeps its title until that page's.
async function expectBarsPassTo(page, title, what) {
  const states = await barStates(page);
  const names = changes(states.map(s => s.title));
  expect(names, `the App Bar's titles, ${what}`).toEqual([states[0].title, expect.stringContaining(title)]);
  return states;
}

// App Bar title guard: a raw PTT title row is never a page's title. Until #489
// the bar showed a board's own header 「板主:…」 for a moment while the app
// jumped between articles, which every spec that looked once, at the end,
// missed. installReplay installs it on every offline page; on the phone
// projects with easy reading on it fails the test
// (docs/offline-replay-testing.md, "Page guards").
//
// Judged: every App Bar title the reader can see, the bar of the page on top
// and the one a live layer shows under a slide (.stackUnderlayTitle).

// PTT's header is 【left】 middle right. A board's left part is bbs.c's currBM:
// 「板主:IDs」, 「板主:notes」 or 「徵求中」 (no moderator); the middle (the board's
// description, the poll notice, 你有新信件) does not change it; the right part is
// menu.c#redraw_title's 看板《X》 or 系列《X》, dropped when the description is
// long. The app's parser (screen_titles.parseHeaderTitle) takes the brackets
// off, so the left part alone counts too. An article's title may hold 【】:
// only these forms, from the title's first character, are a header.
const RAW_TITLES = [
  /^【\s*(?:板主:|徵求中\s*】)/,
  /^板主:/,
  /^徵求中$/,
  // PTT's other headers (screen_titles.js), whole: its name, then the padding.
  /^【(?:主功能表|分類看板|看板列表|精華文章|郵件選單|休閒聊天|好友列表)】(?:\s|$)/,
  // Any three-part header with its board tail after the padding.
  /^【[^【】]*】.*\s{2,}(?:看板|系列)《[A-Za-z0-9_-]+》$/
];

const isRawTitle = title => RAW_TITLES.some(re => re.test(title));

const TITLE_TAG = '[bar-title] ';

function titleGuard({ tag, patterns, log }) {
  if (window.__barTitleGuard) return;
  const raw = patterns.map(([source, flags]) => new RegExp(source, flags));
  // log: every hit, indexed by the console line.
  const state = { log: [] };
  window.__barTitleGuard = state;
  const seen = new Set();
  // The raw titles showing now; null without easy reading. The titles come
  // first: every DOM change runs this, and reading the prefs parses storage.
  // Opacity is not looked at: a title fading in changes nothing again.
  const read = () => {
    const hits = [...document.querySelectorAll('.mobileAppBarTitle')]
      .map(el => ({ el, title: el.textContent.trim() }))
      .filter(({ el, title }) => raw.some(re => re.test(title)) && el.checkVisibility({ visibilityProperty: true }))
      .map(({ el, title }) => ({ title, where: el.closest('.stackUnderlay') ? 'the live layer under a slide' : 'the page on top' }));
    return hits.length && !window.__readPrefs?.().enableEasyReading ? null : hits;
  };
  const shownPage = () => {
    const app = window.__app;
    return {
      bar: document.getElementById('mobileAppBar')?.getAttribute('data-kind') ?? null,
      pageState: app?.buf?.pageState ?? null,
      stack: app?.navigationStack?.stack?.pages?.map(p => p.kind) || [],
      terminalRow0: app?.buf?.getRowText(0, 0, app.buf.cols).trim() ?? null,
    };
  };
  window.__watchBars(read, (hits) => {
    for (const hit of hits) {
      const key = hit.where + hit.title;
      if (seen.has(key)) continue;
      seen.add(key);
      state.log.push({ ...hit, msAfterLoad: Math.round(performance.now()), page: shownPage() });
      // The console carries the index only: the privacy specs read it.
      if (log) console.debug(tag + (state.log.length - 1));
    }
  }, ['class', 'style', 'hidden']);
}

// Judged hits per page, for a spec that waits until the guard has failed on one.
const judgedWaiters = new WeakMap();
const barTitleJudged = page => new Promise(resolve => judgedWaiters.set(page, resolve));

const guardedPages = new WeakSet();

// The first install wins. opts.mode 'off' only records (the guard's own spec).
async function installBarTitleGuard(page, opts = {}) {
  const { test } = require('@playwright/test');
  let project = '';
  try {
    project = test.info().project.name;
  } catch {}
  const fail = opts.mode !== 'off' && /^offline-(mobile|usage)/.test(project);
  if (guardedPages.has(page)) return;
  guardedPages.add(page);
  if (fail) {
    page.on('console', async (msg) => {
      const text = msg.text();
      if (!text.startsWith(TITLE_TAG)) return;
      let info;
      try {
        info = test.info();
      } catch {
        return; // after the test ended
      }
      const index = Number(text.slice(TITLE_TAG.length));
      const hit = await page.evaluate(i => window.__barTitleGuard.log[i], index).catch(() => null);
      if (!hit) return; // the page closed or navigated away
      try {
        expect
          .soft(hit, `the App Bar showed a raw PTT title row, "${hit.title}", in ${info.title} (tests/e2e/helpers/page_bars.js)`)
          .toBeUndefined();
      } catch {
        // the test ended while the hit was read
      }
      judgedWaiters.get(page)?.(hit);
    });
  }
  await page.addInitScript(barWatcher);
  await page.addInitScript(titleGuard, { tag: TITLE_TAG, patterns: RAW_TITLES.map(re => [re.source, re.flags]), log: fail });
}

module.exports = {
  recordBars, barStates, expectBarsKept, expectBarsPassTo,
  installBarTitleGuard, barTitleJudged, isRawTitle
};
