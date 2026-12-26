// The tests' own taps in a bottom sheet (helpers/sheet_rest.js): a plain tap()
// puts the finger down once the sheet has slid in, whatever a loaded machine
// makes of the slide, and changes nothing else about the tap.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { drawMainMenu } = require('../helpers/main_menu');
const { pauseClockNow } = require('../helpers/clock');
const { waitForSheetSettled, waitRectStable } = require('../helpers/layout');
const { tapAt } = require('../helpers/phone_ptt');
const { holdSheetEntrance } = require('../helpers/sheet_entrance');
const { sheetAtRest } = require('../helpers/sheet_rest');

const MORE = '[data-key="__more"]';
const SETTINGS = '[data-sheet="more"] [data-key="__settings"]';
const REST = 'matrix(1, 0, 0, 1, 0, 0)';
const SHEET = '.mobileSheetContent:has([data-sheet="more"])';

// A sheet slides in as in the failed CI run of #572: it stands below the screen,
// then 38 px and then 12 px below its place, each long enough for tap() to take
// an entry for stable. `__finger` is where the sheet stood when the finger went
// down on it.
async function slideInJumps(page) {
  await page.addStyleTag({ content: `
    @keyframes jumps {
      0%, 30% { transform: translateY(100%); }
      30.01%, 70% { transform: translateY(38px); }
      70.01%, 99.9% { transform: translateY(12px); }
      100% { transform: none; }
    }
    .mobileSheetContent { animation: jumps 1500ms linear; }
  ` });
  await page.evaluate(() => {
    window.__finger = null;
    addEventListener('touchstart', event => {
      const sheet = event.target.closest?.('.mobileSheetContent');
      if (sheet) window.__finger = Math.round(new DOMMatrix(getComputedStyle(sheet).transform).f);
    }, { capture: true, passive: true });
  });
}
const finger = page => page.evaluate(() => window.__finger);

test.beforeEach(async ({ page }) => {
  await bootOffline(page, ptt);
  await drawMainMenu(page);
});

test('a tap on an entry of a sheet that slides in late goes down once the sheet rests', async ({ page }) => {
  await slideInJumps(page);
  await page.locator(MORE).tap();
  await page.locator(SETTINGS).tap();
  expect(await finger(page), 'px the sheet still had to go').toBe(0);
  await expect(page.locator('.PrefModal')).toBeVisible();
});

test('so does a tap at the place an entry shows', async ({ page }) => {
  await slideInJumps(page);
  await page.locator(MORE).tap();
  await tapAt(page, page.locator(SETTINGS));
  expect(await finger(page), 'px the sheet still had to go').toBe(0);
  await expect(page.locator('.PrefModal')).toBeVisible();
});

test('the wait goes on while the page clock stands still, and a sheet that never slides in fails by its name', async ({ page }) => {
  await slideInJumps(page);
  await page.locator(MORE).tap();
  await expect(page.locator(SHEET)).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 38)');
  await pauseClockNow(page);
  await page.locator(SETTINGS).tap({ trial: true });
  await expect(page.locator(SHEET), 'the wait ended with the slide').toHaveCSS('transform', REST, { timeout: 1 });

  await page.addStyleTag({ content: '.mobileSheetContent { animation: none !important; transition: none !important; transform: translateY(38px) !important; }' });
  await expect(sheetAtRest(page.locator(SETTINGS), { bound: 200 })).rejects.toThrow(/the "more" sheet has not slid in within 200 ms/);
});

test('a sheet held on its way in, dragged by its handle or on its way out is tapped as it stands', async ({ page }) => {
  const notWaitedFor = () => sheetAtRest(page.locator(SETTINGS), { bound: 0 });

  await holdSheetEntrance(page, 'more');
  await page.locator(MORE).tap();
  await page.waitForFunction(() => !!window.__heldEntrance);
  await expect(page.locator(SHEET)).not.toHaveCSS('transform', REST);
  await notWaitedFor();
  await page.evaluate(() => window.__heldEntrance.finish());
  await waitForSheetSettled(page, 'more');

  const handle = await waitRectStable(page, '[data-sheet="more"] .mobileSheetHandle');
  const grip = { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 };
  const session = await page.context().newCDPSession(page);
  const drag = (type, y) => session.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: grip.x, y, id: 0 }] });
  await drag('touchStart', grip.y);
  await drag('touchMove', grip.y + 40);
  await expect(page.locator('[data-sheet="more"]')).not.toHaveCSS('transform', 'none');
  await notWaitedFor();
  await drag('touchMove', grip.y);
  await drag('touchEnd');
  await waitForSheetSettled(page, 'more');

  // A slow way out: the slide takes its time, and the sheet stays for it.
  await page.addStyleTag({ content: '.mobileSheetContent { transition-duration: 10s !important; }' });
  await page.evaluate(() => {
    const later = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => ms === 200 ? 0 : later(fn, ms, ...args);
  });
  await page.keyboard.press('Escape');
  await expect(page.locator(SHEET)).not.toHaveCSS('transform', REST);
  await notWaitedFor();
});

test('outside a sheet, and for an element that is not there, tap() keeps its waiting, errors and options', async ({ page }) => {
  await expect(page.locator('#nowhere').tap({ timeout: 300 })).rejects.toThrow(/locator\.tap: Timeout 300ms exceeded[^]*waiting for locator\('#nowhere'\)/);
  await expect(page.locator('#mobileToolbar button').tap({ timeout: 300 })).rejects.toThrow(/locator\.tap: Error: strict mode violation/);

  await page.locator(MORE).tap({ trial: true });
  await expect(page.locator('[data-sheet="more"]')).toHaveCount(0);

  // It comes later, under something else: tap() waits for both, `force` for neither.
  await page.evaluate(() => setTimeout(() => {
    document.body.insertAdjacentHTML('beforeend', `
      <button id="late" style="position:fixed;top:0;left:0;width:80px;height:40px;z-index:9998">late</button>
      <div id="cover" style="position:fixed;top:0;left:0;width:80px;height:40px;z-index:9999"></div>`);
    window.__late = 0;
    document.getElementById('late').addEventListener('click', () => { window.__late++; });
  }, 300));
  const late = page.locator('#late');
  await expect(late.tap({ timeout: 1500 })).rejects.toThrow(/intercepts pointer events/);
  await late.tap({ force: true, timeout: 1500 });
  expect(await page.evaluate(() => window.__late)).toBe(0);
  await page.evaluate(() => setTimeout(() => document.getElementById('cover').remove(), 300));
  await late.tap();
  expect(await page.evaluate(() => window.__late)).toBe(1);
});
