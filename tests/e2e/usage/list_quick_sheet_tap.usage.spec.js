// Journey: open a sheet over the article list and tap an option at once,
// without waiting for the sheet to stand still.
//
// The reader opens 更多 → 已讀／未讀設定… and taps an answer the moment it
// shows: 全部設為已讀, then 全部設為未讀, then 取消. Then they open 搜尋 and
// pick 作者 the same way, and 跳至文章代碼 and tap 取消.
//
// What the reader must see (docs/mobile.md "Phase 9", the option under the
// finger when it goes down is the one that runs):
// - the list's read marks follow the answer tapped, never the one next to it;
// - 取消 closes the sheet, and the marks stay as they were;
// - 搜尋 shows 作者 picked, with the text field ready for the name.
// The sheet's 200 ms slide is held while the finger is down
// (helpers/sheet_entrance.js): how far a real one gets under a finger depends
// on the machine. The reader-visible invariants (helpers/reader_invariants.js)
// hold throughout.
const { test, expect } = require('./fixtures');
const ptt = require('../helpers/ptt');
const { bootNestedShortcutSearch, waitList } = require('../helpers/article_shortcut_search');
const { recordHints } = require('../helpers/stack_routes');
const { waitForSheetSettled } = require('../helpers/layout');
const { holdSheetEntrance, tapDuringEntrance } = require('../helpers/sheet_entrance');

const sheet = (page, key) => page.locator(`[data-sheet="${key}"]`);
const idle = page => expect.poll(() => page.evaluate(() => {
  const app = window.__app;
  return app.listSession.state === 'active' && !app.searchInFlight && !app.markAllReadInFlight && app.commandQueue.idle;
})).toBe(true);
const cards = page => page.locator('.main:not([data-stack-layer]) .listCard[data-list-title]');
const unread = page => cards(page).and(page.locator('[data-list-mark="unread"]')).count();
const READ = answer => `[data-sheet="markReadChoice"] [data-mark-read="${answer}"]`;
const KIND = kind => `[data-sheet="search"] .searchKindItem:has(input[value="${kind}"]) label`;

// 更多, then the entry; the sheet it opens is still sliding in.
async function openFromMore(page, entry, key) {
  await idle(page);
  await page.locator('[data-key="__more"]').tap();
  await waitForSheetSettled(page, 'more');
  await holdSheetEntrance(page, key);
  await page.locator(`[data-key="${entry}"]`).tap();
  await expect(sheet(page, 'more')).toHaveCount(0);
}

async function answerAtOnce(page, answer, below) {
  await openFromMore(page, '__markAllRead', 'markReadChoice');
  await tapDuringEntrance(page, { control: READ(answer), lands: below && READ(below) });
  await expect(sheet(page, 'markReadChoice'), 'the sheet closes').toHaveCount(0);
  await idle(page);
}

test('an option tapped while its sheet still slides in is the one that runs', async ({ page }) => {
  await bootNestedShortcutSearch(page, { startAtMain: true, dynamicRows: true, readMarks: true });
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await recordHints(page);
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.surface = 'list';
    window.__app.onData(server.frame(true));
  });
  await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
  await idle(page);
  const all = await cards(page).count();
  expect(await unread(page), 'the list has unread articles').toBeGreaterThan(0);

  await answerAtOnce(page, 'V', 'W');
  await expect.poll(() => unread(page), '全部設為已讀: no card shows unread').toBe(0);
  await answerAtOnce(page, 'U', 'V');
  await expect.poll(() => unread(page), '全部設為未讀: every card shows unread').toBe(all);
  await answerAtOnce(page, 'cancel', null);
  expect(await unread(page), '取消: the marks stay').toBe(all);

  await holdSheetEntrance(page, 'search');
  await page.locator('[data-key="__search"]').tap();
  await tapDuringEntrance(page, { control: KIND('author'), lands: KIND('mark') });
  await expect(page.locator('[data-sheet="search"] input[value="author"]'), '搜尋: 作者 is picked').toBeChecked();
  await expect(page.locator('[data-sheet="search"] input[name="searchKeyword"]')).toBeFocused();
  await page.goBack();
  await expect(sheet(page, 'search')).toHaveCount(0);

  await openFromMore(page, '__aidJump', 'aidJump');
  await tapDuringEntrance(page, { control: '[data-aid-jump] button[type="button"]' });
  await expect(sheet(page, 'aidJump'), '跳至文章代碼: 取消 closes it').toHaveCount(0);
  await idle(page);
  expect(await unread(page), 'the list is as it was').toBe(all);
});
