// On the desktop, an article opened by its code and the moves from there through
// its thread (#587): the return button still leads to the article the code was
// tapped in, with nothing later the article is opened again at the line it was
// left at, with a message, and no next-article card shows on the way. The phone's
// is mobile_thread_move_back.offline.spec.js; the controlled PTT is
// helpers/phone_ptt.js.
const { test, expect } = require('@playwright/test');
const P = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const A = 58;
const WORLD = {
  board: 'Plain',
  desktop: true,
  boards: {
    Plain: { size: 60, comments: { [A]: ['see {aid:8@Other}'] } },
    Other: { size: 60, titles: { 8: '[問題] Trip', 12: 'Re: [問題] Trip' }, long: { 12: 200 } }
  }
};
const shows = (page, id) => expect(page.locator(P.MAIN)).toContainText(`Body of article ${id} by`, { timeout: 20000 });
const card = page => page.locator('#nextArticleCard');
const returns = page => page.locator('#aidBackButton');
const line = page => page.evaluate(() => Math.floor(window.__app.view.currentLineIndex()));

async function press(page, key) {
  await page.keyboard.press(key);
  await P.quiet(page);
}

test('a code, the next article of its thread, nothing later: the article shows again at its line, and the return button leads back', async ({ page }) => {
  await P.bootPhonePtt(page, WORLD);
  await press(page, 'ArrowUp');
  await press(page, 'ArrowUp');
  await press(page, 'Enter');
  await shows(page, A);
  await expect(card(page)).toBeVisible();
  await page.locator(`${P.MAIN} a.aidLink`).first().click();
  await shows(page, 8);
  await P.quiet(page);
  await expect(card(page)).toBeHidden();
  await expect(returns(page)).toBeVisible();

  await press(page, ']');
  await shows(page, 12);
  await expect(card(page)).toBeHidden();
  await expect(returns(page)).toBeVisible();

  await press(page, 'PageDown');
  await press(page, 'PageDown');
  const left = await line(page);
  expect(left).toBeGreaterThan(20);
  await recordHints(page);
  await press(page, ']');
  await expect.poll(() => recordedHints(page)).toEqual([await page.evaluate(() => window.__i18n('threadJump_noLater'))]);
  await shows(page, 12);
  await expect.poll(() => line(page)).toBe(left);
  await expect(card(page)).toBeHidden();

  await returns(page).click();
  await shows(page, A);
  await P.quiet(page);
  await expect(card(page)).toBeVisible();
});
