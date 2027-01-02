// 管理頭條看板 (#600): the reader chooses the boards of the headline page.
//
// The reader opens the setting over the page, shows a board, moves it up and goes back,
// hides another and shows it again; hides every board and shows two again; has a board
// retired by the service; opens the setting while the headline service does not answer.
//
// What the reader must see (docs/home-dashboard.md "Which boards the page shows"):
// - Back goes up one level of the settings at a time, and then the page is where it was,
//   with the change, and nothing fetched;
// - a board without articles now (Baseball) is one of the setting's like any other, and is
//   not on the page;
// - with no board the page says so and where to choose some;
// - the choice is there after the app is opened again;
// - a board the service no longer fetches leaves the page and 顯示 for a section of its
//   own, and is at its old place when it is fetched again.
const { test, expect } = require('./fixtures');
const { bootPhonePtt, androidBack, sentCount, sentSince } = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { waitScrollStable } = require('../helpers/layout');
const { mainViewSees, swipeAcross } = require('../helpers/main_view');
const { PAGE, HOUR, aidOf, headlines, serveHeadlines, startAfterARound, laterBy } = require('../helpers/headlines');
const { MANAGER, LOCAL, shown, hidden, retired, pick, press, openFromSettings } = require('../helpers/headline_boards');
const { reviewShot } = require('../helpers/shots');
const { LATENCY_MS } = require('./journey');

test.use({ locale: 'zh-TW' });

const REAL = `${PAGE}:not([data-stack-layer])`;
const sections = page => page.locator(`${REAL} [data-headline-section]`).evaluateAll(all => all.map(s => s.dataset.headlineSection));
const expectPage = (page, more = {}) => expect.poll(() => mainViewSees(page), 'the headline page is shown')
  .toMatchObject({ tab: 'headlines', left: 0, resting: true, ...more });

async function boot(page, answer) {
  await startAfterARound(page);
  await bootPhonePtt(page, { home: { favorites: ['Fav01'] }, boardSize: 30, latency: LATENCY_MS });
  return serveHeadlines(page, answer);
}

// From the setting back to the page: 本機設定, the categories, closed.
async function backToThePage(page) {
  await androidBack(page);
  await expect(page.locator(LOCAL)).toBeVisible();
  await androidBack(page);
  await expect(page.locator('.PrefModal [data-pref-category="local"]')).toBeVisible();
  await androidBack(page);
  await expect(page.locator('.PrefModal')).toHaveCount(0);
}

async function scrollDown(page, dy) {
  await touchDrag(page, { x: 200, y: 600 }, { x: 200, y: 600 - dy }, 12, { restMs: 120 });
  await waitScrollStable(page, REAL);
}

test('show a board and move it up, and Back is the page where it was', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: `Gossiping/${aidOf('Gossiping', 1)}` });
  expect(await sections(page)).toEqual(['Gossiping', 'C_Chat', 'Stock', 'NBA']);
  await scrollDown(page, 300);
  const read = await mainViewSees(page);
  expect(read.first).not.toBe(`Gossiping/${aidOf('Gossiping', 1)}`);
  const sent = await sentCount(page);

  await openFromSettings(page);
  expect(await shown(page)).toEqual(['Gossiping', 'C_Chat', 'Stock', 'NBA', 'Baseball']);
  expect(await hidden(page)).toEqual(['LoL']);
  await reviewShot(page, 'setting-first-open');
  await pick(page, 'LoL');
  await press(page, '顯示');
  await expect.poll(() => hidden(page)).toEqual([]);
  await expect(page.locator(MANAGER)).toContainText('所有看板都在「顯示」');
  for (let i = 0; i < 5; i++) await press(page, '上移');
  await expect.poll(() => shown(page)).toEqual(['LoL', 'Gossiping', 'C_Chat', 'Stock', 'NBA', 'Baseball']);
  await reviewShot(page, 'setting-board-shown-and-moved');

  await backToThePage(page);
  await expectPage(page, { first: read.first });
  // Each change of the list puts the row back on a whole device pixel.
  expect(Math.abs((await mainViewSees(page)).offset - read.offset)).toBeLessThanOrEqual(1);
  expect(await sections(page)).toEqual(['LoL', 'Gossiping', 'C_Chat', 'Stock', 'NBA']);
  await expect(page.locator(`${REAL} [data-headline-section="LoL"] [data-main-view-row]`)).toHaveCount(5);

  // Hidden, a board leaves the page; shown again, it is the last one.
  for (const [label, names] of [
    ['隱藏', ['LoL', 'Gossiping', 'C_Chat', 'NBA']],
    ['顯示', ['LoL', 'Gossiping', 'C_Chat', 'NBA', 'Stock']]
  ]) {
    await openFromSettings(page);
    await pick(page, 'Stock');
    await press(page, label);
    await backToThePage(page);
    await expect.poll(() => sections(page)).toEqual(names);
    await expectPage(page, { first: read.first });
  }
  expect(service.calls, 'nothing is fetched').toBe(1);
  // Besides the redraw (Ctrl-L) that closing the settings asks for, whatever was open.
  expect(await sentSince(page, sent), 'PTT was sent nothing').toEqual([]);
});

test('every board hidden: the page says so; the choice outlives the app', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page);
  await openFromSettings(page);
  await page.locator(`${MANAGER} [data-manager-select-all="pinned"]`).tap();
  await press(page, '隱藏');
  await expect.poll(() => shown(page)).toEqual([]);
  await backToThePage(page);
  await expect(page.locator(REAL)).toHaveText('沒有顯示任何看板。到「更多 → 設定 → 本機設定 → 管理頭條看板」選擇要顯示的看板。');
  await reviewShot(page, 'page-no-boards');

  await openFromSettings(page);
  await pick(page, 'Stock');
  await pick(page, 'LoL');
  await press(page, '顯示');
  await expect.poll(() => shown(page)).toEqual(['Stock', 'LoL']);
  await backToThePage(page);
  await expectPage(page, { first: `Stock/${aidOf('Stock', 1)}` });
  expect(await sections(page)).toEqual(['Stock', 'LoL']);
  expect(service.calls).toBe(1);

  // The app opened anew on the same phone.
  await bootPhonePtt(page, { home: { favorites: ['Fav01'] }, boardSize: 30, latency: LATENCY_MS });
  await swipeAcross(page, -280);
  await expectPage(page, { first: `Stock/${aidOf('Stock', 1)}` });
  expect(await sections(page)).toEqual(['Stock', 'LoL']);
});

test('a board the service stops fetching, and fetches again', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page);
  // The next round, without Stock.
  service.answer = headlines({ retired: ['Stock'] });
  await laterBy(page, HOUR);
  await openFromSettings(page);
  await expect.poll(() => retired(page)).toEqual(['Stock']);
  expect(await shown(page)).toEqual(['Gossiping', 'C_Chat', 'NBA', 'Baseball']);
  expect(await hidden(page)).toEqual(['LoL']);
  await page.locator(`${MANAGER} [data-manager-retired]`).scrollIntoViewIfNeeded();
  await reviewShot(page, 'setting-retired');
  await page.locator(`${MANAGER} [data-retired-board="Stock"]`).tap();
  await expect(page.locator('.PrefModal__SubpageFooter').getByRole('button', { name: '隱藏', exact: true })).toBeDisabled();
  await pick(page, 'NBA');
  await press(page, '上移');
  await expect.poll(() => shown(page)).toEqual(['Gossiping', 'NBA', 'C_Chat', 'Baseball']);
  await backToThePage(page);
  // The page keeps the list it has until the reader comes to it again.
  await expect.poll(() => sections(page)).toEqual(['Gossiping', 'NBA', 'Stock', 'C_Chat']);
  await swipeAcross(page, 280);
  await swipeAcross(page, -280);
  await expect.poll(() => sections(page)).toEqual(['Gossiping', 'NBA', 'C_Chat']);
  expect(service.calls).toBe(2);

  service.answer = headlines();
  await laterBy(page, HOUR);
  await openFromSettings(page);
  await expect.poll(() => shown(page)).toEqual(['Gossiping', 'NBA', 'Stock', 'C_Chat', 'Baseball']);
  await expect(page.locator('[data-manager-retired]')).toHaveCount(0);
});

test('the service does not answer: 隱藏 says why it is empty, and 顯示 can be edited', async ({ page }) => {
  const service = await boot(page, 'fail');
  service.hold();
  await openFromSettings(page);
  await expect(page.locator('[data-manager-note]')).toHaveText('讀取中');
  service.release();
  await expect(page.locator('[data-manager-note]')).toHaveText('抓不到看板清單，重新打開這一頁會再試一次');
  await reviewShot(page, 'setting-service-failed');
  await pick(page, 'NBA');
  await press(page, '隱藏');
  await expect.poll(() => shown(page)).toEqual(['Gossiping', 'C_Chat', 'Stock', 'Baseball']);
});
