// Journey: page a list with the key panel, then go to its top by the App Bar title.
//
// The reader is on a long list, opens the toolbar's key panel and taps PgUp
// a few times and PgDn once, closes the panel, and taps the App Bar title.
// Once on a large board's article list, once on a class's 看板列表.
//
// What the reader must see (docs/easy-reading-list.md, docs/mobile.md
// "App Bar"; #514, where a PgUp now and then moved the selection and not the
// list):
// - every PgUp shows an earlier page, every PgDn a later one, with the row it
//   selects whole on the list's screen;
// - the title brings the list to its first loaded row, and to PTT's first row
//   when all rows are loaded;
// - the rows read in above meanwhile do not move the card the reader then
//   taps: the article tapped opens.
// The late frames that made PgUp fail are made on purpose in
// tests/e2e/offline/mobile_list_page_keys_late_frame.offline.spec.js.
const { test, expect } = require('./fixtures');
const {
  MAIN, VIEW, bootPhonePtt, shownRows, topRow, appBar, tapAt, listRests, holdPtt, stopLimits, releasePtt, expectContiguous, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS, classList } = require('./journey');
const { articlesInView, openArticle } = require('./article_journeys');

const panelKey = (page, key) => page.locator(`#mobileKeypad [data-key="${key}"]`);

async function togglePanel(page, open) {
  await tapAt(page, page.locator('#mobileToolbar [data-key="__keys"]'));
  await expect(page.locator('#mobileKeypad')).toHaveCount(open ? 1 : 0);
  await listRests(page);
}

// The selected card: its text, and how many px of it the list's edges cut off.
const selected = page => page.locator(MAIN).first().evaluate(main => {
  const view = main.querySelector('.listBodyView').getBoundingClientRect();
  const mark = [...main.querySelectorAll('.listCard .listCardCursor')].find(e => e.textContent === '>');
  if (!mark) return null;
  const card = mark.closest('.listCard');
  const r = card.getBoundingClientRect();
  return { text: card.textContent.trim(), cut: Math.max(0, view.top - r.top, r.bottom - view.bottom) };
});

// A key of the panel shows another page: `dir` -1 earlier rows, 1 later ones.
async function expectPages(page, key, dir) {
  const before = { top: Number((await topRow(page)).num), row: await selected(page) };
  await tapAt(page, panelKey(page, key));
  await listRests(page);
  const row = await selected(page);
  expect(row?.text, `${key} selects another row`).not.toBe(before.row?.text);
  expect(row.cut, `${key}: the row it selects shows (${row.text.slice(0, 40)})`).toBeLessThanOrEqual(BOUNDS.EDGE_SLACK_PX);
  const top = Number((await topRow(page)).num);
  expect((top - before.top) * dir, `${key}: the list shows another page (row ${before.top} to ${top} at the top)`).toBeGreaterThan(3);
}

async function pageWithPanel(page) {
  await togglePanel(page, true);
  await expectPages(page, 'PageUp', -1);
  await expectPages(page, 'PageUp', -1);
  await expectPages(page, 'PageUp', -1);
  await expectPages(page, 'PageDown', 1);
  await expectPages(page, 'PageUp', -1);
  await togglePanel(page, false);
}

const tapTitle = page => tapAt(page, page.locator('#mobileAppBar .mobileAppBarTitle'));

test('a large board: PgUp and PgDn show the page they select, and the title goes to the first row loaded', async ({ page }) => {
  const SIZE = 3000;
  await bootPhonePtt(page, { board: 'Large', boards: { Large: { size: SIZE } }, latency: LATENCY_MS });
  await listRests(page);
  expect((await appBar(page)).title).toBe('Large');
  await pageWithPanel(page);

  // PTT's answers wait, so that the first row loaded stays the first.
  const first = (await shownRows(page))[0].num;
  await stopLimits(page);
  await holdPtt(page);
  await tapTitle(page);
  await expect.poll(async () => (await topRow(page)).num, { message: 'the first row loaded shows at the top' }).toBe(first);
  // The rows above it come in, and the reader's row stays where it is.
  await releasePtt(page);
  await listRests(page);
  expect((await topRow(page)).num, 'rows read in above move nothing').toBe(first);
  expectContiguous(await shownRows(page));
  const ids = await articlesInView(page);
  await openArticle(page, 'Large', ids[Math.floor(ids.length / 2)]);
  await quiet(page);
});

test('a class list: PgUp and PgDn show the page they select, and the title goes to the first board', async ({ page }) => {
  await bootPhonePtt(page, { kind: 'class', rows: classList(260), cursor: 200, latency: LATENCY_MS });
  await listRests(page);
  await pageWithPanel(page);
  await expect(async () => {
    await tapTitle(page);
    await listRests(page);
    expect(await topRow(page)).toMatchObject({ num: '1', offset: 0 });
  }, 'the title reaches the first board').toPass({ intervals: [0], timeout: 15000 });
  expect(await page.locator(VIEW).evaluate(v => v.querySelector('.listCard').textContent)).toContain('Board001');
  await quiet(page);
});
