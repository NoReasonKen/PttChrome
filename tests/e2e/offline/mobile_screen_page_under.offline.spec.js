// A page PTT shows a screen of its own behind, over the list (進板畫面, 投票結果):
// leaving it reveals the list as left, with nothing of PTT's screen in between, also
// after the reader has read an article (article easy reading stays enabled).
const { test, expect } = require('@playwright/test');
const { waitList, waitArticle, tapCard } = require('../helpers/article_shortcut_search');
const { PAGES, bootOver, pageRests } = require('../helpers/over_list_pages');
const { beginArticleTouch } = require('../helpers/article_gestures');

const CASES = [
  // Read page by page, and PTT is brought out of it again (#546).
  { name: '投票結果', state: {}, text: 'Lunch poll', keys: /^R(\x1b\[6~)+\x1b\[D$/ },
  { name: '進板畫面', state: { notes: 'long' }, text: 'Entry screen, page', keys: /^b$/ }
];
const WAYS = {
  swipe: async (page, shown) => {
    const box = await page.locator(shown).boundingBox();
    const y = box.y + box.height / 2;
    const contact = await beginArticleTouch(page, { x: box.x + 20, y });
    for (const x of [36, 160, box.width - 20]) await contact.move({ x: box.x + x, y });
    await contact.release();
  },
  'Android Back': async page => {
    await page.waitForFunction(() => !!window.history.state?.pttchromeBackGuard);
    await page.goBack();
  }
};

const sentSinceMark = page => page.evaluate(() =>
  window.__gestureSent.slice(window.__sentMark).map(s => s.replace(/\f/g, '')).filter(Boolean));
const settled = async page => {
  let last = -1;
  await expect.poll(async () => {
    const n = await page.evaluate(() => window.__app.commandQueue.idle ? window.__gestureSent.length : -1);
    const same = n >= 0 && n === last;
    last = n;
    return same;
  }, { intervals: [500], timeout: 20000 }).toBe(true);
};
// What article easy reading holds between pages, and the article context read
// off PTT's screen.
const readingState = page => page.evaluate(() => {
  const app = window.__app;
  const er = app.easyReading;
  const view = app.view;
  return {
    functionMode: !!er._functionMode, parkedList: !!er._lastSettleParkedList,
    queued: er.sendCommandAfterUpdate, pageEnd: !!er.easyReadingReachedPageEnd,
    inFlight: er._inFlightSig, deferred: er._deferredPageDownKeys || null,
    awaiting: er._awaiting != null, started: !!app.buf.startedEasyReading,
    accumulated: app.buf.pageLines.length,
    context: [view._articleAuthor, view._articleBoard, view._articleTitle]
  };
});
// What lies in every terminal surface that is not the page itself.
const underText = (page, text) => page.evaluate(t =>
  [...document.querySelectorAll('.main:not(.screenPageScreen):not(.localPage)')].some(el => el.textContent.includes(t)), text);

for (const { name, state, text, keys } of CASES) {
  for (const read of [true, false]) {
    for (const way of Object.keys(WAYS)) {
      test(`${name}, ${read ? 'after reading an article' : 'no article read'}, ${way}`, async ({ page }) => {
        await bootOver(page, read ? 'article' : 'list', { alphaLines: 90 });
        if (read) {
          await WAYS['Android Back'](page);
          await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
          await settled(page);
        }
        await page.evaluate(s => {
          Object.assign(window.__shortcutServer.state, s);
        }, state);
        const before = await readingState(page);
        await page.evaluate(() => { window.__sentMark = window.__gestureSent.length; });
        await PAGES[name].open(page);
        await pageRests(page, PAGES[name]);
        await settled(page);
        const opened = await sentSinceMark(page);
        // Resting: no key and no article state.
        // sleep-ok: a page-down would be sent within this time
        await page.waitForTimeout(1500);
        expect(await sentSinceMark(page), 'keys sent while the page rests').toEqual(opened);
        expect(await readingState(page)).toEqual(before);
        const under = await underText(page, text);
        // Every frame of the way back.
        await page.evaluate(t => {
          let seen = 0;
          let on = true;
          const step = () => {
            if (!on) return;
            if ([...document.querySelectorAll('.main:not(.screenPageScreen):not(.localPage)')].some(el => el.textContent.includes(t))) seen++;
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
          window.__underFrames = () => { on = false; return seen; };
        }, text);
        await WAYS[way](page, PAGES[name].shown);
        await expect(page.locator(PAGES[name].shown)).toHaveCount(0);
        await settled(page);
        const seen = await page.evaluate(() => window.__underFrames());
        expect.soft(opened.join(''), 'keys sent to open the page').toMatch(keys);
        expect.soft(under, 'PTT\'s screen drawn under the page at rest').toBe(false);
        expect.soft(seen, 'frames with PTT\'s screen under the page on the way back').toBe(0);
        expect.soft(await readingState(page)).toEqual(before);
        // The next article reads whole from its start.
        await tapCard(page, 'Alpha topic');
        await waitArticle(page, 'Alpha');
        await settled(page);
        await expect.poll(() => page.evaluate(() => {
          const text = window.__app.buf.pageLines.map(line => line.map(c => c.ch).join('')).join('\n');
          let missing = 0;
          for (let n = 4; n < 90; n++) if (!text.includes(`Alpha line ${String(n).padStart(2, '0')}:`)) missing++;
          return missing;
        })).toBe(0);
      });
    }
  }
}
