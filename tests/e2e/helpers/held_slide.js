// The slides between stacked pages, held on their way: input made while a
// page still slides (180 ms) needs the page to be there for as long as the
// test takes to reach it.
//
// From `holdSlides` on, every page that starts to slide stops `at` of the
// slide's time, and what the app does at the slide's end waits. `releaseSlides`
// lets each go on from there and end as it would have; later slides run as
// usual. The slides are the app's own `translate` transitions and its own
// timers of SLIDE_MS, so nothing about them is made up. The clock that finds
// PTT silent (ptt_line.js) is not one of them, whatever time it has left.
const { expect } = require('@playwright/test');

// article_horizontal_gesture.js ARTICLE_SETTLE_MS.
const SLIDE_MS = 180;

async function holdSlides(page, at = 0.6) {
  await page.evaluate(([at, SLIDE_MS]) => {
    const set = window.setTimeout;
    const clear = window.clearTimeout;
    const ends = new Map();
    const paused = new Set();
    // Apart from every other holder's ids (phone_ptt.js stopLimits).
    let last = -1e6;
    const held = (fn, ms, ...args) => {
      if (ms !== SLIDE_MS) return set.call(window, fn, ms, ...args);
      ends.set(--last, () => fn(...args));
      return last;
    };
    window.setTimeout = held;
    const line = window.__app.pttLine;
    const setClock = line._setTimeout;
    line._setTimeout = (fn, ms) => set.call(window, fn, ms);
    window.clearTimeout = id => { if (!ends.delete(id)) clear.call(window, id); };
    const pause = event => {
      if (event.propertyName !== 'translate' || !event.target.classList?.contains('stackMoving')) return;
      for (const slide of event.target.getAnimations()) {
        if (slide.transitionProperty !== 'translate' || paused.has(slide)) continue;
        slide.pause();
        slide.currentTime = slide.effect.getComputedTiming().duration * at;
        paused.add(slide);
      }
    };
    document.addEventListener('transitionrun', pause, true);
    window.__heldSlides = {
      paused: () => [...paused].filter(slide => slide.playState === 'paused').length,
      release() {
        document.removeEventListener('transitionrun', pause, true);
        if (window.setTimeout === held) window.setTimeout = set;
        line._setTimeout = setClock;
        for (const slide of paused) if (slide.playState === 'paused') slide.play();
        for (const id of [...ends.keys()]) set.call(window, () => {
          const end = ends.get(id);
          if (ends.delete(id)) end();
        }, SLIDE_MS * (1 - at));
      }
    };
  }, [at, SLIDE_MS]);
}

// A page is on its way, held.
const slideHeld = page => expect.poll(() => page.evaluate(() => window.__heldSlides.paused()), 'a page is held on its way').toBeGreaterThan(0);

const releaseSlides = page => page.evaluate(() => window.__heldSlides.release());

module.exports = { SLIDE_MS, holdSlides, slideHeld, releaseSlides };
