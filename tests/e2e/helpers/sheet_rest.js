// A tap in a phone's bottom sheet waits until the sheet has slid in.
//
// Playwright takes an element for stable once two frames in a row show it in one
// place. A sheet stands below the screen for a few frames before its 200 ms slide
// starts, and on a loaded machine moves in jumps, so that check can pass there and
// the finger goes down on a moving sheet (#572). playwright.config.js therefore
// calls `attachSheetRest` before any spec loads: every tap(), click(), dblclick(),
// check() and uncheck() of a locator first looks whether its element is in a sheet
// that still slides in, and waits for it. tapAt (phone_ptt.js) does the same.
//
// Only an entrance on its way is waited for. A sheet that is closing, that a test
// holds still, or whose handle is dragged is tapped as it stands. Everything else
// about the action stays Playwright's own.
//
// A test about a finger on a sheet that still slides uses real touch input:
// sheet_entrance.js.
//
// The page is only read, from here, so a stopped page clock does not stop the
// wait: a sheet that such a clock keeps from sliding in fails by its name.
const { TRACED } = require('./ptt_trace');

const ACTIONS = ['tap', 'click', 'dblclick', 'check', 'uncheck'];
const BOUND_MS = 20000;
const POLL_MS = 20;

// In the page: whether the locator's elements are { absent }, or in a sheet
// { sliding: its name } in. {} is anything Playwright can go on with.
function readSheet(elements) {
  if (!elements.length) return { absent: true };
  // Several elements: Playwright's own strict-mode error.
  const sheet = elements.length === 1 && elements[0].closest('.mobileSheetContent');
  if (!sheet) return {};
  const { transform } = getComputedStyle(sheet);
  if (transform === 'none' || new DOMMatrixReadOnly(transform).isIdentity) return {};
  const slide = sheet.getAnimations().find(a => a.transitionProperty === 'transform');
  // Mantine's Transition styles: the place the sheet is on its way to. Without a
  // slide it has yet to start.
  const slidesIn = /^(translateY\(0(px)?\)|scale\(1\))$/.test(sheet.style.transform);
  if (slide && (slide.playState === 'paused' || !slidesIn)) return {};
  return { sliding: sheet.querySelector('[data-sheet]')?.dataset.sheet || 'unnamed' };
}

// A page on its way to another document has no answer: Playwright's action waits.
const read = locator => locator.evaluateAll(readSheet).catch(() => ({}));

// Wait until the sheet the locator's element is in, if any, stands where it
// slides in to. A sheet that does not get there fails here, by its name.
async function sheetAtRest(locator, { state, bound = BOUND_MS } = {}) {
  const deadline = Date.now() + bound;
  for (state ??= await read(locator); state.sliding; state = await read(locator)) {
    if (Date.now() > deadline)
      throw new Error(`the "${state.sliding}" sheet has not slid in within ${bound} ms, so ${locator} was not tapped`);
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}

function waitInActions(Locator) {
  if (Locator.sheetRest) return;
  Locator.sheetRest = true;
  for (const name of ACTIONS) {
    // Called as a method by this key, so that Playwright names the action in its
    // errors by its own name.
    const own = Symbol(name);
    Locator[own] = Locator[name];
    Locator[name] = async function (options) {
      let state = await read(this);
      // Not there yet: Playwright waits for it, with its own timeout and errors,
      // before the sheet it came with is looked at.
      if (state.absent && !options?.trial) {
        await this[own]({ ...options, trial: true });
        state = await read(this);
      }
      await sheetAtRest(this, { state });
      return this[own](options);
    };
  }
}

function attachSheetRest() {
  const pw = require('@playwright/test');
  if (pw.test.__sheetRest) return;
  const extended = pw.test.extend({
    // Every context comes from here, also one a test opens itself.
    browser: [async ({ browser }, use, workerInfo) => {
      if (TRACED.includes(workerInfo.project.name)) {
        const newContext = browser.newContext;
        browser.newContext = async function (...args) {
          const context = await newContext.apply(this, args);
          context.on('page', page => waitInActions(Object.getPrototypeOf(page.locator('html'))));
          return context;
        };
      }
      await use(browser);
    }, { scope: 'worker' }],
  });
  extended.__sheetRest = true;
  pw.test = extended;
}

module.exports = { attachSheetRest, sheetAtRest };
