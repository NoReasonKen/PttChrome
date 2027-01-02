// The pages the reader sees, one after another, on the controlled PTT of
// phone_ptt.js, and what the app told them meanwhile: for a spec on what stays
// and what never shows while PTT is slow or silent.
const { expect } = require('@playwright/test');
const { touchDrag } = require('./real_input');
const { heldAnswers, POLL_HINT } = require('./phone_ptt');
const { recordHints, recordedHints } = require('./stack_routes');
const { installPaintedFrameProbe } = require('./layout');

// Every page painted from now on, in order, sheets aside: 'home', 'boards' (a
// list showing every name of `boards`), a name of `named` (a page whose rows
// hold its text), 'list <board>', 'results <board>' (a
// title search's few rows, see `few`), 'article <board> <n>', 'loading', or
// what else stands on the screen.
async function recordPages(page, { boards, named = {}, few = 5 }) {
  await recordHints(page);
  await installPaintedFrameProbe(page);
  await page.evaluate(({ boards, named, few }) => {
    const pages = window.__pages = [];
    window.__paintedFrame.add(() => {
      const seen = window.__readerSees();
      const home = !!window.__homeSees();
      // A sheet is over the page.
      if (!seen.page && !home) return;
      const text = seen.rows.join(' ');
      const topic = /(\w+) topic (\d+)/;
      const article = /Body of article (\d+)/;
      const board = topic.exec(text)?.[1];
      const body = !home && !seen.blank && !board ? window.__pageSees() : '';
      const now = home ? 'home' : seen.blank ? 'loading'
        : board ? `${seen.rows.length <= few ? 'results' : 'list'} ${board}`
          : article.test(body) ? `article ${/\/bbs\/(\w+)\//.exec(body)?.[1]} ${article.exec(body)[1]}`
            : boards.every(name => text.includes(name)) ? 'boards'
              : Object.keys(named).find(name => text.includes(named[name])) || `other: ${(text || body).slice(0, 60)}`;
      if (now !== pages.at(-1)) pages.push(now);
    });
  }, { boards, named, few });
}
const pagesSeen = page => page.evaluate(() => window.__pages);

// What the app told the reader: a board's poll is not about the journey.
const told = async page => (await recordedHints(page)).filter(hint => !POLL_HINT.test(hint));

// PTT said nothing until the app gave up: the reader is told once, by a
// message `matching`, that speaks of no screen of PTT's.
async function toldOnce(page, matching) {
  await expect.poll(() => heldAnswers(page), { timeout: 30000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await told(page)).filter(hint => matching.test(hint)).length,
    { message: 'the reader is told', timeout: 25000 }).toBe(1);
  expect((await told(page)).join('\n')).not.toMatch(/own screen|native|原生畫面/);
}

// The refresh, wherever the page shown is drawn: phone_ptt.js's pullToRefresh
// pulls the live list, and a page kept is a layer over it. Beside the return
// button, which takes the finger on it.
async function pullPage(page) {
  const { x, y } = await page.evaluate(() => {
    const bar = document.getElementById('mobileAppBar').getBoundingClientRect();
    return { x: innerWidth / 8, y: bar.bottom + 40 };
  });
  await touchDrag(page, { x, y }, { x, y: y + 260 }, 10);
}

module.exports = { recordPages, pagesSeen, told, toldOnce, pullPage };
