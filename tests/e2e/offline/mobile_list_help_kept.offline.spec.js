// PTT's help over a list the reader has scrolled, with PTT 200 ms away: once
// the help pages are read the app leaves PTT's help screen behind the sheet,
// and the list under it stays as the reader left it. PTT's answer to that
// leave arrives about when the idle probe is due (ListSession and
// BoardListSession _tryResumeProbe): read before it settled, the list was
// rebuilt from the page of PTT's cursor, another place than the reader's.
const { test, expect } = require('@playwright/test');
const {
  MAIN, bootPhonePtt, cardWith, tapCard, swipeList, listRests, topRow, visibleRows, appBar, quiet, androidBack,
  openHelp, closeHelp
} = require('../helpers/phone_ptt');

const LATENCY_MS = 200;
const BOARDS = Array.from({ length: 200 }, (_, i) => `Board${String(i + 1).padStart(3, '0')}`);

// The card the list's cursor mark is on, among every card loaded.
const selected = page => page.locator(MAIN).first().evaluate(main => {
  const cards = [...main.querySelectorAll('.listBodyView > .listCard')].filter(c => c.querySelector('.listCardCursor')?.textContent.trim());
  return cards.map(c => c.textContent.replace(/\s+/g, ' ').trim().slice(0, 60));
});

const place = async page => ({ top: await topRow(page), rows: await visibleRows(page), selected: await selected(page) });

async function scrollPages(page, dy) {
  for (let i = 0; i < 2; i++) {
    await swipeList(page, dy);
    await listRests(page);
  }
}

async function helpAndClose(page) {
  const before = await place(page);
  expect(before.selected, 'the list marks one row').toHaveLength(1);
  await openHelp(page);
  expect(await place(page), 'under the sheet, the list stays where the reader left it').toEqual(before);
  await closeHelp(page);
  expect(await place(page), 'with the sheet closed, the list is as the reader left it').toEqual(before);
}

const CASES = [
  {
    name: 'article list',
    world: { kind: 'class', rows: ['Large'], boards: { Large: { size: 3000 } } },
    open: 'Large', dy: 500, title: 'Large', back: 'Large'
  },
  {
    name: 'board list',
    world: { kind: 'classroot', rows: ['Group001 分類001'], lists: { 'Group001 分類001': BOARDS } },
    open: 'Group001', dy: -500, title: '看板列表', back: 'Group001'
  }
];

for (const c of CASES) {
  test(`help opened from a scrolled ${c.name} and closed: the same rows, place and selection, then Back`, async ({ page }) => {
    test.setTimeout(60000);
    await bootPhonePtt(page, { ...c.world, latency: LATENCY_MS });
    await tapCard(page, cardWith(page, c.open));
    await expect.poll(async () => (await appBar(page)).title).toBe(c.title);
    await listRests(page);
    await scrollPages(page, c.dy);
    await quiet(page);
    await helpAndClose(page);
    await androidBack(page);
    await expect(cardWith(page, c.back)).toBeVisible();
    await expect(cardWith(page, c.name === 'article list' ? 'Large topic' : 'Board0')).toHaveCount(0);
    await quiet(page);
  });
}
