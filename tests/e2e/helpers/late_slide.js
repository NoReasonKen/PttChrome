// Slides whose end comes late, as on a busy phone (#543): a CSS transition
// starts with the first frame painted after it is set, so a timer as long as
// the slide, set at once, can be due while the page still shows on its way.
//
// From `lateSlides` on, every page that starts to slide stops at `at` of its
// slide's time and goes on only some painted frames after such a timer was
// due, on any machine. The slides are the app's own `translate` transitions.
const { SLIDE_MS } = require('./held_slide');

const LATE_FRAMES = 5;

async function lateSlides(page, at = 0.6) {
  await page.evaluate(([at, SLIDE_MS, LATE_FRAMES]) => {
    const seen = new Set();
    window.__lateSlides = 0;
    document.addEventListener('transitionrun', event => {
      if (event.propertyName !== 'translate' || !event.target.classList?.contains('stackMoving')) return;
      for (const slide of event.target.getAnimations()) {
        if (slide.transitionProperty !== 'translate' || seen.has(slide)) continue;
        seen.add(slide);
        slide.pause();
        slide.currentTime = slide.effect.getComputedTiming().duration * at;
        let frames = 0;
        const goOn = () => {
          if (++frames < LATE_FRAMES) return requestAnimationFrame(goOn);
          window.__lateSlides++;
          if (slide.playState === 'paused') slide.play();
        };
        // Set after the app's own timer of that length, so due after it.
        setTimeout(goOn, SLIDE_MS);
      }
    }, true);
  }, [at, SLIDE_MS, LATE_FRAMES]);
}

// How many slides have come late so far.
const lateSlideCount = page => page.evaluate(() => window.__lateSlides);

module.exports = { lateSlides, lateSlideCount };
