// 管理頭條看板 (#600) on a phone: its rows and toolbar at two widths, and Back to the
// headline page. The whole journey: usage/headline_boards.usage.spec.js.
const { test, expect } = require('@playwright/test');
const { bootPhonePtt, androidBack } = require('../helpers/phone_ptt');
const { swipeAcross, mainViewSees } = require('../helpers/main_view');
const { waitRectStable, waitScrollStable } = require('../helpers/layout');
const { headlines, serveHeadlines } = require('../helpers/headlines');
const { MANAGER, LOCAL, pick, openFromSettings } = require('../helpers/headline_boards');
const { reviewShot } = require('../helpers/shots');

test.use({ locale: 'zh-TW' });

const COLUMN = '.PrefModal .PrefModal__Grid__Col--right';

// As many boards as the service may fetch, and some it no longer does.
function manyBoards() {
  const answer = headlines();
  answer.retired = ['Movie', 'WomenTalk'].map(board => ({ board, title: '' }));
  for (let i = 1; i <= 25; i++) answer.boards.push({ ...answer.boards[3], board: `Board_Name_${i}` });
  return answer;
}

for (const width of [320, 412]) {
  test(`at ${width}px: every row is whole above the toolbar, and Back is 本機設定`, async ({ page }) => {
    await bootPhonePtt(page, { home: { favorites: ['Fav01'] } });
    await page.setViewportSize({ width, height: 640 });
    await serveHeadlines(page, manyBoards());
    await openFromSettings(page);
    await expect(page.locator(`${MANAGER} [data-manager-entry]`)).toHaveCount(31);
    await pick(page, 'LoL');
    await reviewShot(page, `setting-${width}px`);
    await page.locator(COLUMN).evaluate(column => { column.scrollTop = column.scrollHeight; });
    await waitScrollStable(page, COLUMN);
    await waitRectStable(page, '.PrefModal .PrefModal__SubpageFooter');
    await reviewShot(page, `setting-${width}px-end`);
    const layout = await page.locator('.PrefModal').evaluate(root => {
      const column = root.querySelector('.PrefModal__Grid__Col--right');
      const footer = root.querySelector('.PrefModal__SubpageFooter').getBoundingClientRect();
      const rows = [...root.querySelectorAll('[data-manager-entry]')].map(row => row.getBoundingClientRect());
      return {
        sideways: column.scrollWidth - column.clientWidth,
        footerAtTheEnd: Math.abs(footer.bottom - column.getBoundingClientRect().bottom) <= 1,
        lastRowClear: [...root.querySelectorAll('[data-retired-board]')].at(-1).getBoundingClientRect().bottom <= footer.top + 1,
        lowestRow: Math.min(...rows.map(row => row.height)) >= 44,
        buttonsInside: [...root.querySelectorAll('[data-manager-action]')].every(button => {
          const { left, right } = button.getBoundingClientRect();
          return left >= 0 && right <= innerWidth;
        })
      };
    });
    expect(layout).toEqual({ sideways: 0, footerAtTheEnd: true, lastRowClear: true, lowestRow: true, buttonsInside: true });
    await androidBack(page);
    await expect(page.locator(MANAGER)).toHaveCount(0);
    await expect(page.locator(LOCAL)).toBeVisible();
  });
}

test('opened over the headline page, Back goes up the settings level by level and then is that page', async ({ page }) => {
  await bootPhonePtt(page, { home: { favorites: ['Fav01'] } });
  await serveHeadlines(page);
  await swipeAcross(page, -280);
  const onThePage = () => expect.poll(() => mainViewSees(page)).toMatchObject({ tab: 'headlines', resting: true });
  await onThePage();
  await openFromSettings(page);
  for (const level of [LOCAL, '.PrefModal [data-pref-category="local"]']) {
    await androidBack(page);
    await expect(page.locator(MANAGER)).toHaveCount(0);
    await expect(page.locator(level)).toBeVisible();
  }
  await androidBack(page);
  await expect(page.locator('.PrefModal')).toHaveCount(0);
  await onThePage();
});
