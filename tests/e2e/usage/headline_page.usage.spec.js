// The headline page (頭條頁, #597): the main view's tab beside the home dashboard.
//
// The reader swipes to it, reads down, expands a board and closes it, refreshes, meets a
// slow and a failing service, goes to the dashboard and comes back, and opens a board and
// comes back.
//
// What the reader must see (docs/home-dashboard.md "Headline page"):
// - a board of theirs without articles is not there;
// - a small card is as high as its title needs, and its picture never moves the cards;
// - the list is there at once when no newer round has finished, else 「讀取中」 and a new one;
// - after that only a refresh changes the page, and the row being read stays put;
// - closing a board leaves its button under the finger;
// - a refresh is said over the page, as slow after 1.5 s and given up after 4.5 s, the list
//   kept; so is a request on coming to the page that brought nothing newer;
// - PTT is sent nothing, and the page works without a connection.
// The service is the test's own (helpers/headlines.js).
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, reconnectPhonePtt, tapAt, androidBack, holdPtt, releasePtt, leftPageGone, sentCount, quiet, watchFor
} = require('../helpers/phone_ptt');
const ptt = require('../helpers/ptt');
const { touchDrag } = require('../helpers/real_input');
const { waitScrollStable } = require('../helpers/layout');
const { mainViewSees, swipeAcross, stripTab } = require('../helpers/main_view');
const { PAGE, HOUR, aidOf, headlines, serveHeadlines, startAfterARound, laterBy } = require('../helpers/headlines');
const { reviewShot } = require('../helpers/shots');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { readerHasRowMatching } = require('./page_predicates');
const { articleRowPattern, expectArticleList } = require('./article_journeys');

test.use({ locale: 'zh-TW' });

const REAL = `${PAGE}:not([data-stack-layer])`;
const row = (board, n) => `${board}/${aidOf(board, n)}`;

async function boot(page, answer) {
  await startAfterARound(page);
  await bootPhonePtt(page, { home: { favorites: ['Fav01', 'Fav02'] }, boardSize: 30, latency: LATENCY_MS });
  return serveHeadlines(page, answer);
}

const expectPage = (page, more = {}) => expect.poll(() => mainViewSees(page), 'the headline page is shown')
  .toMatchObject({ tab: 'headlines', current: 'headlines', left: 0, resting: true, ...more });
const expectHome = page => expect.poll(() => mainViewSees(page)).toMatchObject({ tab: 'home', left: 0, resting: true });
const says = (page, text) => expect(page.locator(REAL)).toContainText(text);
const hint = page => page.locator('.ListHint');
const pull = page => touchDrag(page, { x: 200, y: 200 }, { x: 200, y: 480 }, 10);
const toolbarRefresh = page => tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));

async function scrollDown(page, dy) {
  await touchDrag(page, { x: 200, y: 600 }, { x: 200, y: 600 - dy }, 12, { restMs: 120 });
  await waitScrollStable(page, REAL);
}

test('swipe to the page, read down, expand a board, and go away and back', async ({ page }) => {
  const service = await boot(page);
  expect(service.calls, 'nothing is asked before the reader comes').toBe(0);
  const sent = await sentCount(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1), names: ['', '頭條'] });
  await expect.poll(() => page.locator(`${REAL} [data-size="large"] img`).first().evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  // The picture fills the card: no frame of the app's other images around it.
  expect(await page.locator(`${REAL} [data-size="large"] img`).first().evaluate(img => {
    const { paddingTop, borderTopWidth, backgroundColor } = getComputedStyle(img);
    const box = img.getBoundingClientRect();
    const card = img.closest('[data-size]').getBoundingClientRect();
    return [paddingTop, borderTopWidth, backgroundColor, box.width - card.width, box.height - card.height];
  })).toEqual(['0px', '0px', 'rgba(0, 0, 0, 0)', 0, 0]);
  await reviewShot(page, 'headlines-large-cards');

  const gossiping = page.locator(`${REAL} [data-headline-section="Gossiping"]`);
  await expect(gossiping.locator('[data-main-view-row]')).toHaveCount(5);
  const more = gossiping.getByRole('button', { name: '顯示全部 8 篇' });
  for (let i = 0; i < 4 && (await more.boundingBox()).y > 620; i++) await scrollDown(page, 260);
  await reviewShot(page, 'headlines-small-and-text-cards');
  expect((await more.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await tapAt(page, more);
  await expect(gossiping.locator('[data-main-view-row]')).toHaveCount(8);
  await reviewShot(page, 'headlines-expanded');
  const askedAgain = () => service.pictures.filter((url, i, all) => all.indexOf(url) < i);
  expect(askedAgain(), 'each picture once').toEqual([]);

  // Down to the section's end, close it, and open it again.
  const fewer = gossiping.getByRole('button', { name: '隱藏至 5 篇' });
  for (let i = 0; i < 6 && (await fewer.boundingBox()).y > 560; i++) await scrollDown(page, 260);
  await reviewShot(page, 'headlines-expanded-end');
  const at = (await fewer.boundingBox()).y;
  await tapAt(page, fewer);
  await expect(gossiping.locator('[data-main-view-row]')).toHaveCount(5);
  expect(Math.abs((await more.boundingBox()).y - at), 'the button stays under the finger').toBeLessThanOrEqual(1);
  await reviewShot(page, 'headlines-closed-again');
  await tapAt(page, more);
  await expect(gossiping.locator('[data-main-view-row]')).toHaveCount(8);
  const read = await mainViewSees(page);
  expect(read.first).not.toBe(row('Gossiping', 1));

  await swipeAcross(page, 280);
  await expectHome(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: read.first, offset: read.offset });
  await expect(gossiping.locator('[data-main-view-row]')).toHaveCount(8);
  expect(service.calls, 'no newer round').toBe(1);
  // The cards closed and opened again may ask anew: the browser can have dropped their pictures.
  expect(askedAgain().filter(url => !/Gossiping\/[678]\.svg/.test(url)), 'each picture that stayed, once').toEqual([]);

  // Down to the page's end: Baseball, chosen, has no article today.
  const names = page.locator(`${REAL} h2`);
  await expect(names).toHaveText(['Gossiping 頭條', 'C_Chat 頭條', 'Stock 頭條', 'NBA 頭條']);
  await names.last().scrollIntoViewIfNeeded();
  await reviewShot(page, 'headlines-last-board');

  // A tap on the shown tab goes to the top; Back is the dashboard's.
  await tapAt(page, stripTab(page, 'headlines'));
  await expectPage(page, { first: row('Gossiping', 1) });
  await androidBack(page);
  await expectHome(page);
  expect(await sentCount(page), 'PTT was sent nothing').toBe(sent);
});

test('small cards are as high as their titles, whether their picture comes or fails', async ({ page }) => {
  const service = await boot(page);
  service.broken = /Gossiping\/7\.svg/;
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  const gossiping = page.locator(`${REAL} [data-headline-section="Gossiping"]`);
  const more = gossiping.getByRole('button', { name: '顯示全部 8 篇' });
  for (let i = 0; i < 4 && (await more.boundingBox()).y > 620; i++) await scrollDown(page, 260);
  await tapAt(page, more);
  await expect(gossiping.locator('[data-main-view-row]')).toHaveCount(8);
  const card = n => gossiping.locator(`[data-main-view-row="${row('Gossiping', n)}"]`);
  const seen = n => card(n).evaluate(el => {
    const title = el.querySelector('.headlineTitle');
    return {
      lines: Math.round(title.clientHeight / parseFloat(getComputedStyle(title).lineHeight)),
      height: el.offsetHeight, left: title.getBoundingClientRect().left, picture: !!el.querySelector('img')
    };
  });
  for (let i = 0; i < 8 && (await card(7).boundingBox()).y > 500; i++) await scrollDown(page, 260);
  // A title of one line beside its picture, and one of two whose picture is not there.
  await expect.poll(async () => [await seen(6), await seen(7)]).toMatchObject([{ lines: 1, picture: true }, { lines: 2, picture: false }]);
  await reviewShot(page, 'headlines-small-cards');
  const [one, two] = [await seen(6), await seen(7)];
  expect(two.left).toBe(one.left);
  expect(two.height - one.height, 'the second line').toBeGreaterThan(15);
  expect(two.height - one.height).toBeLessThan(35);
});

test('a newer round is fetched on coming to the page, with 「讀取中」 meanwhile', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  await swipeAcross(page, 280);
  await expectHome(page);
  await laterBy(page, HOUR);
  service.answer = headlines({ from: 3 });
  service.hold();
  await swipeAcross(page, -280);
  await says(page, '讀取中');
  await expectPage(page);
  await reviewShot(page, 'headlines-loading');
  // Switching works during the wait, and it stays one request.
  await swipeAcross(page, 280);
  await expectHome(page);
  await swipeAcross(page, -280);
  service.release();
  await expectPage(page, { first: row('Gossiping', 3) });
  expect(service.calls).toBe(2);
});

test('a refresh: at the top the new list shows from its top, further down the row stays', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  service.answer = headlines({ from: 2 });
  await pull(page);
  await expectPage(page, { first: row('Gossiping', 2) });
  expect(service.calls).toBe(2);

  await scrollDown(page, 300);
  const read = await mainViewSees(page);
  expect(read.first).not.toBe(row('Gossiping', 2));
  service.answer = headlines({ from: 1 });
  await toolbarRefresh(page);
  await expect(page.locator(`${REAL} [data-main-view-row="${row('Gossiping', 1)}"]`)).toHaveCount(1);
  await expect.poll(async () => {
    const now = await mainViewSees(page);
    return [now.first, Math.abs(now.offset - read.offset) <= 1];
  }).toEqual([read.first, true]);
});

test('a slow service is said, then given up; the list stays, and the next refresh works', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  await scrollDown(page, 300);
  const read = await mainViewSees(page);
  service.hold();
  await toolbarRefresh(page);
  await toolbarRefresh(page);
  await expect(hint(page)).toHaveText('更新中');
  await expect(hint(page)).toHaveText('頭條服務回應較慢，仍在等待');
  await expect(hint(page)).toHaveText('抓不到新的頭條', { timeout: 8000 });
  await reviewShot(page, 'headlines-failed-with-a-list');
  expect(service.calls, 'one request').toBe(2);
  service.answer = headlines({ from: 4 });
  service.release();
  await expectPage(page, { first: read.first, offset: read.offset });
  await tapAt(page, stripTab(page, 'headlines'));
  await expectPage(page, { first: row('Gossiping', 1) });
  await waitScrollStable(page, REAL);
  await pull(page);
  await expectPage(page, { first: row('Gossiping', 4) });
});

test('coming to the page when the service fails shows the older list and says so', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  await swipeAcross(page, 280);
  await expectHome(page);
  await laterBy(page, HOUR);
  service.answer = 'fail';
  await swipeAcross(page, -280);
  await expect(hint(page)).toHaveText('抓不到新的頭條');
  await expect(hint(page)).toHaveAttribute('data-level', 'error');
  await expectPage(page, { first: row('Gossiping', 1) });
  expect(service.calls).toBe(2);
});

test('no list at all: the page says so, and a pull tries again, also without a connection', async ({ page }) => {
  const service = await boot(page, 'fail');
  await swipeAcross(page, -280);
  await says(page, '抓不到頭條，下拉再試');
  await expectPage(page);
  await reviewShot(page, 'headlines-failed-without-a-list');
  await page.evaluate(() => window.__stubWS.close());
  await tapAt(page, page.locator('#reactAlert .mantine-Alert-closeButton'));
  service.answer = headlines();
  await pull(page);
  await expectPage(page, { first: row('Gossiping', 1) });
});

test('coming back from a board opened from the dashboard changes nothing on the page', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  await scrollDown(page, 300);
  const read = await mainViewSees(page);
  await swipeAcross(page, 280);
  await expectHome(page);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern('Fav01', 30), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Fav01"]'));
  await expectArticleList(page, 'Fav01', 30);
  // PTT has not followed: the page is read on the live copy first.
  await holdPtt(page);
  await androidBack(page);
  await expect.poll(() => mainViewSees(page)).toMatchObject({ tab: 'home', layer: true, left: 0 });
  await leftPageGone(page);
  await swipeAcross(page, -280);
  await expectPage(page, { layer: true, first: read.first, offset: read.offset });
  await releasePtt(page);
  await quiet(page);
  await expectPage(page, { layer: false, first: read.first, offset: read.offset });
  expect(service.calls).toBe(1);
});

test('the page shown again after another one is as it was left, though a newer round has finished', async ({ page }) => {
  const service = await boot(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  await scrollDown(page, 300);
  const read = await mainViewSees(page);
  await laterBy(page, HOUR);
  service.answer = headlines({ from: 3 });
  const asLeft = () => expectPage(page, { layer: false, first: read.first, offset: read.offset });
  // PTT's own menu takes the screen, then the page again.
  await ptt.applyPrefs(page, { enableEasyReading: false });
  await expect.poll(() => mainViewSees(page)).toBeNull();
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await asLeft();
  await reconnectPhonePtt(page);
  await asLeft();
  await quiet(page);
  await asLeft();
  expect(service.calls, 'the service is not asked').toBe(1);
  // A switch is what brings the newer round.
  await swipeAcross(page, 280);
  await expectHome(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 3) });
  expect(service.calls).toBe(2);
});

test('the page follows the reader\'s font size, and loads no picture with previews off', async ({ page }) => {
  const service = await boot(page);
  await ptt.applyPrefs(page, { mobileFontSize: 22, enablePicPreview: false });
  await quiet(page);
  await swipeAcross(page, -280);
  await expectPage(page, { first: row('Gossiping', 1) });
  const fontOf = selector => page.locator(`${REAL} ${selector}`).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(await fontOf('.headlines')).toBe(22);
  await reviewShot(page, 'headlines-font-22-no-pictures');
  await expect(page.locator(`${REAL} img`)).toHaveCount(0);
  expect(service.pictures).toEqual([]);
  await ptt.applyPrefs(page, { mobileFontSize: 12, enablePicPreview: true });
  await expect.poll(() => fontOf('.headlines')).toBe(12);
  await expect(page.locator(`${REAL} img`).first()).toBeVisible();
});
