// The phone's side of list_page_keys_late_frame.offline.spec.js (#514): a
// paging key on cards, a tap on the App Bar title, and a finger that drags the
// list during the scroll.
const { test, expect } = require('@playwright/test');
const P = require('../helpers/phone_ptt');
const { cdp } = require('../helpers/real_input');
const { LISTS, installLateFrames, readRowsInAbove, pressWithLateFrames, expectPagesDespiteLateFrames, expectReserveToppedUp } = require('../helpers/late_list_frames');

for (const [name, list] of Object.entries(LISTS)) {
  test(`${name}: PageUp shows the page it selects although its frames come late`, async ({ page }) => {
    test.setTimeout(120000);
    await P.bootPhonePtt(page, list);
    await expectPagesDespiteLateFrames(page, 'PageUp');
  });

  // The browser does not stop the scroll for the finger: it runs on, and how far
  // the drag then takes the list is the browser's timing.
  test(`${name}: a finger drags the list during the scroll, and the blank space above is topped up`, async ({ page }) => {
    test.setTimeout(120000);
    await P.bootPhonePtt(page, list);
    await installLateFrames(page);
    await page.locator('#t').focus();
    await page.evaluate(() => {
      const late = window.__lateFrames;
      document.addEventListener('touchmove', () => { late.caught ||= late.onTheWay; }, { capture: true, passive: true });
    });
    const session = await cdp(page);
    const input = (method, params) => session.send('Input.' + method, params);
    // The key and the finger are sent together: the page is busy with the key
    // while the finger's events come in, and meets them once the scroll runs.
    // Should the scroll be over by then, page up again.
    let caught = false;
    for (let i = 0; i < 6 && !caught; i++) {
      await readRowsInAbove(page);
      const view = await page.locator(P.VIEW).boundingBox();
      const x = view.x + view.width / 2;
      const y = view.y + view.height / 2;
      const key = { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 };
      await pressWithLateFrames(page, () => Promise.all([
        input('dispatchKeyEvent', { type: 'rawKeyDown', ...key }),
        input('dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }),
        ...Array.from({ length: 8 }, (_, n) =>
          input('dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 20 * (n + 1) }] })),
        input('dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
        input('dispatchKeyEvent', { type: 'keyUp', ...key })
      ]));
      await P.listRests(page);
      caught = await page.evaluate(() => window.__lateFrames.caught);
      await expectReserveToppedUp(page);
    }
    expect(caught, 'the finger moved during the scroll').toBe(true);
  });
}

test('a tap on the App Bar title reaches the first loaded row although its frames come late', async ({ page }) => {
  test.setTimeout(120000);
  await P.bootPhonePtt(page, LISTS['article list']);
  await installLateFrames(page);
  await page.locator('#t').focus();
  await readRowsInAbove(page);
  const first = await page.evaluate(() => window.__app.buf.listLineNums[0]);
  // PTT's older rows would come in above the first one: held back, they do not.
  await P.stopLimits(page);
  await P.holdPtt(page);
  await pressWithLateFrames(page, () => page.locator('#mobileAppBar .mobileAppBarTitle').tap());
  await expect.poll(async () => Number((await P.topRow(page))?.num)).toBe(first);
  await P.releasePtt(page);
  await P.listRests(page);
  await expectReserveToppedUp(page);
});
