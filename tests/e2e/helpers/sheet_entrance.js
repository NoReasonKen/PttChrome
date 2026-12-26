// A finger on a phone's bottom sheet while the sheet still slides in.
//
// `tap()` lands wherever its stability check happens to let it, so a test about
// the slide holds it instead: the sheet's own transition is paused, the finger
// goes down on a control as the reader sees it at that moment, the slide ends
// under the finger, and the finger lifts. Real touch input (CDP) throughout.
const { expect } = require('@playwright/test');

const nextPaint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

// Call before the tap that opens the sheet (`data-sheet="<sheet>"`), and after
// any earlier sheet has gone: its next slide in stops below the screen.
async function holdSheetEntrance(page, sheet) {
  await page.evaluate(sheet => {
    window.__heldEntrance = null;
    const hold = event => {
      if (event.propertyName !== 'transform' ||
          !event.target.matches(`.mobileSheetContent:has([data-sheet="${sheet}"])`)) return;
      const animation = event.target.getAnimations().find(a => a.transitionProperty === 'transform');
      if (!animation) return;
      document.removeEventListener('transitionrun', hold, true);
      animation.pause();
      animation.currentTime = 0;
      window.__heldEntrance = animation;
    };
    document.addEventListener('transitionrun', hold, true);
  }, sheet);
}

// Which of the selectors `control` and `lands` the point is on: the premise of
// each step.
const under = (page, { control, lands = null, point }) => page.evaluate(({ control, lands, point }) => {
  const hit = document.elementFromPoint(point.x, point.y);
  return { control: !!hit?.closest(control), lands: !!lands && !!hit?.closest(lands) };
}, { control, lands, point });

// A finger at one place of the screen: `press()`, `move(dx)`, `second()` (one
// more finger beside it), `lift()`, `cancel()`.
async function touchAt(page, point) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  return {
    press: () => send('touchStart', [{ ...point, id: 0 }]),
    move: dx => send('touchMove', [{ x: point.x + dx, y: point.y, id: 0 }]),
    second: () => send('touchStart', [{ ...point, id: 0 }, { x: point.x + 50, y: point.y, id: 1 }]),
    lift: () => send('touchEnd', []),
    cancel: () => send('touchCancel', [])
  };
}

// The finger goes down on `control` (a selector) at the moment of the slide when
// the end of the slide brings `lands` under it, or with no `lands`, the space
// right below the control. Returns the finger (touchAt), already down, and
// `finish()`, which ends the slide.
async function pressDuringEntrance(page, { control, lands = null }) {
  await page.waitForFunction(() => !!window.__heldEntrance);
  const point = await page.evaluate(({ control, lands }) => {
    const slide = window.__heldEntrance;
    const end = slide.effect.getTiming().duration;
    const rect = selector => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`not on the sheet: ${selector}`);
      return el.getBoundingClientRect();
    };
    const middle = r => (r.top + r.bottom) / 2;
    slide.currentTime = end - 0.01;
    const from = rect(control);
    const to = lands ? rect(lands) : { left: from.left, right: from.right, top: from.bottom + 6, bottom: from.bottom + 6 };
    const x = (Math.max(from.left, to.left) + Math.min(from.right, to.right)) / 2;
    const y = middle(to);
    // The moment the control's middle passes that place.
    let early = 0;
    let late = end;
    for (let i = 0; i < 30; i++) {
      slide.currentTime = (early + late) / 2;
      if (middle(rect(control)) > y) early = slide.currentTime;
      else late = slide.currentTime;
    }
    return { x, y };
  }, { control, lands });
  await nextPaint(page);
  expect(await under(page, { control, lands, point }), 'the finger goes down on the control').toEqual({ control: true, lands: false });
  const finger = await touchAt(page, point);
  await finger.press();
  return {
    ...finger,
    async finish() {
      await page.evaluate(() => window.__heldEntrance.finish());
      await nextPaint(page);
      expect(await under(page, { control, lands, point }), 'the slide moved the control away from the finger')
        .toEqual({ control: false, lands: !!lands });
    }
  };
}

// The reader's quick tap: down on the control, the slide ends, up.
async function tapDuringEntrance(page, target) {
  const finger = await pressDuringEntrance(page, target);
  await finger.finish();
  await finger.lift();
  return finger;
}

module.exports = { nextPaint, touchAt, under, holdSheetEntrance, pressDuringEntrance, tapDuringEntrance };
