// 管理頭條看板 (components/ContextMenu/HeadlineBoardsManager.jsx) as the reader uses it.
const { expect } = require('@playwright/test');
const { waitRectStable } = require('./layout');

const MANAGER = '[data-headline-boards-manager]';
const LOCAL = '.PrefModal [data-pref-subpage="headlineBoards"]';

const names = (page, section) => page.locator(`${MANAGER} [data-manager-section="${section}"] [data-manager-entry]`)
  .evaluateAll(entries => entries.map(entry => entry.dataset.managerEntry));
const shown = page => names(page, 'pinned');
const hidden = page => names(page, 'recent');
const retired = page => page.locator(`${MANAGER} [data-manager-retired] [data-retired-board]`).allTextContents();
// With a finger, or a mouse (`click`).
const use = (locator, { click = false } = {}) => (click ? locator.click() : locator.tap());
const pick = (page, board, how) => use(page.locator(`${MANAGER} [data-manager-entry="${board}"] [data-manager-text]`), how);
const press = (page, label, how) => use(page.locator('.PrefModal__SubpageFooter').getByRole('button', { name: label, exact: true }), how);

async function expectManager(page) {
  await expect(page.locator(MANAGER)).toBeVisible();
  await waitRectStable(page, MANAGER);
}

// 更多 → 設定 → 本機設定 → 管理頭條看板.
async function openFromSettings(page) {
  await page.locator('[data-key="__more"]').tap();
  await expect(page.locator('[data-key="__settings"]')).toBeVisible();
  await waitRectStable(page, '[data-key="__settings"]', { fullRect: true });
  await page.locator('[data-key="__settings"]').tap();
  await page.locator('.PrefModal [data-pref-category="local"]').tap();
  await page.locator(LOCAL).tap();
  await expectManager(page);
}

module.exports = { MANAGER, LOCAL, shown, hidden, retired, pick, press, expectManager, openFromSettings };
