// Every frame of a list the reader sees, for specs on a list that shows once,
// over the whole screen, and stands still (js/first_page.js, #569).
const PAGE_UP = '\x1b[5~';

// Runs in the page. Every painted frame in which a list of cards is on
// top, as the reader sees it: its title, the px without a card above the first and
// below the last card on screen, the newest card's place, the selected card.
// Frames that look alike are one entry, with the time of the first (`at`).
function watchLists() {
  if (window.__lists) return;
  const lists = window.__lists = [];
  const look = () => {
    const bar = document.getElementById('mobileAppBar');
    const tool = document.getElementById('mobileToolbar')?.getBoundingClientRect();
    if (!bar) return;
    const top = bar.getBoundingClientRect().bottom;
    const bottom = tool && tool.top > top ? tool.top : innerHeight;
    const hit = document.elementFromPoint(innerWidth / 2, (top + bottom) / 2);
    const page = hit?.closest?.('.main');
    const view = page?.querySelector('.listBodyView');
    let seen = null;
    if (view && !hit.closest('.stackEntryLoading') && !page.querySelector('.stackEntryLoading')) {
      const r = view.getBoundingClientRect();
      // An article's number, or ★; a board's.
      const num = c => /★|\d+/.exec((c?.querySelector('.listCardNum') ?? c?.querySelector('.listCardInfo'))?.textContent)?.[0] ?? '';
      const cards = [...view.querySelectorAll(':scope > .listCard')].filter(c => c.textContent.trim() && num(c));
      const on = cards.filter(c => { const b = c.getBoundingClientRect(); return b.bottom > r.top + 1 && b.top < r.bottom - 1; });
      if (on.length) {
        const newest = cards.filter(c => /\d/.test(num(c))).at(-1);
        seen = {
          title: bar.querySelector('.mobileAppBarTitle')?.textContent.trim() || '',
          above: Math.max(0, Math.round(on[0].getBoundingClientRect().top - r.top)),
          below: Math.max(0, Math.round(r.bottom - on.at(-1).getBoundingClientRect().bottom)),
          newest: num(newest), place: newest ? Math.round(newest.getBoundingClientRect().top - r.top) : null,
          selected: cards.filter(c => c.querySelector('.listCardCursor')?.textContent.includes('>')).map(num).join()
        };
      }
    }
    const key = JSON.stringify(seen);
    if (key === window.__lastList) return;
    window.__lastList = key;
    if (seen) lists.push({ at: Math.round(performance.now()), ...seen });
  };
  const tick = () => { look(); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}

// From now on, the lists the reader sees. `from`: the time counted from.
async function watch(page) {
  await page.evaluate(watchLists);
  return page.evaluate(() => {
    window.__lists.length = 0;
    window.__lastList = '';
    return { sent: window.__phonePtt?.state.sent.length ?? 0, at: performance.now() };
  });
}
const listsSeen = page => page.evaluate(() => window.__lists.slice());
const sentFrom = (page, from) => page.evaluate(n => window.__phonePtt.state.sent.slice(n), from.sent);
const pageUps = async (page, from) => (await sentFrom(page, from)).filter(k => k.includes(PAGE_UP)).length;

// How far a card moved over the frames, in px. A read above the screen turns the
// scroll place into whole px, which moves the cards by a fraction of one.
const moved = seen => Math.max(...seen.map(l => l.place)) - Math.min(...seen.map(l => l.place));
const STILL = 2;

// PRINT_TIMES=1 prints how long the reader waited from the tap to the list.
const printTime = ms => { if (process.env.PRINT_TIMES) console.log(`TAP-TO-LIST ${require('@playwright/test').test.info().title}: ${Math.round(ms)} ms`); };

module.exports = { PAGE_UP, watchLists, watch, listsSeen, sentFrom, pageUps, moved, STILL, printTime };
