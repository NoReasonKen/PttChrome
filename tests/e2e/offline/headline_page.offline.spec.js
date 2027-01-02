// The headline page (頭條頁, #597) on a desktop: the strip on top of the main view, F5, and
// what is asked of the headline service. The phone's journeys: usage/headline_page.usage.spec.js.
const { test, expect } = require('@playwright/test');
const { bootPhonePtt } = require('../helpers/phone_ptt');
const { offlineServedUrls } = require('../helpers/replay');
const { PAGE, aidOf, headlines, serveHeadlines } = require('../helpers/headlines');
const { MANAGER, LOCAL, shown, pick, press, expectManager } = require('../helpers/headline_boards');
const { reviewShot } = require('../helpers/shots');

test.use({ locale: 'zh-TW' });

const tab = (page, id) => page.locator(`.mainViewTabs--desktop [data-main-view-tab="${id}"]`);
const first = page => page.locator(`${PAGE} [data-main-view-row]`).first();

test('a click shows the page, F5 fetches a new list, ← goes back to the dashboard', async ({ page }) => {
  await bootPhonePtt(page, { home: { favorites: ['Fav01'] }, desktop: true });
  const service = await serveHeadlines(page);
  await tab(page, 'headlines').click();
  await expect(first(page)).toHaveAttribute('data-headline-aid', aidOf('Gossiping', 1));
  await reviewShot(page, 'headlines-desktop');
  service.answer = headlines({ from: 3 });
  await page.keyboard.press('F5');
  await expect(first(page)).toHaveAttribute('data-headline-aid', aidOf('Gossiping', 3));
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#homeDashboard')).toBeInViewport();
  expect(service.calls).toBe(2);
});

test('a board hidden in the settings is gone from the page when they close, without a request', async ({ page }) => {
  await bootPhonePtt(page, { home: { favorites: ['Fav01'] }, desktop: true });
  const service = await serveHeadlines(page);
  await tab(page, 'headlines').click();
  await page.locator(PAGE).click({ button: 'right' });
  await page.locator('.DropdownMenu').first().getByText('設定', { exact: true }).click();
  await page.locator('.PrefModal').getByRole('tab', { name: '本機設定' }).click();
  await page.locator(LOCAL).click();
  await expectManager(page);
  await pick(page, 'Gossiping', { click: true });
  await press(page, '隱藏', { click: true });
  await expect.poll(() => shown(page)).toEqual(['C_Chat', 'Stock', 'NBA', 'Baseball']);
  await reviewShot(page, 'setting-desktop');
  await page.keyboard.press('Escape');
  await expect(page.locator(MANAGER)).toHaveCount(0);
  await expect(page.locator('.PrefModal')).toHaveCount(0);
  await expect(first(page)).toHaveAttribute('data-headline-aid', aidOf('C_Chat', 1));
  expect(service.calls).toBe(1);
});

test('a run without a service of its own refuses the request: no live answer', async ({ page }) => {
  await bootPhonePtt(page, { home: { favorites: ['Fav01'] }, desktop: true });
  await tab(page, 'headlines').click();
  await expect(page.locator(PAGE)).toContainText('抓不到頭條，按 F5 再試');
  expect(offlineServedUrls(page).filter(url => url.includes('/api/headlines'))).toHaveLength(1);
});
