// Journey: ask for PTT's help over a list, then go on reading the list.
//
// The reader opens a large board and scrolls its article list some pages up,
// opens 操作說明 from 更多, looks at it and closes it; then goes Back to the
// board list. The same on a long 看板列表 under 分類看板, scrolled some pages
// down.
//
// What the reader must see (CONCEPTS.md "A page changes only when the reader
// refreshes", "Every page change stacks"; docs/help-menu.md):
// - the help sheet lists PTT's help, over the list;
// - with the sheet closed, the same rows at the same place;
// - Back shows the page left within the Back bound, and once PTT answers
//   nothing moves.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, boardCard, cardWith, swipeList, listRests, androidBack, openHelp, closeHelp, quiet
} = require('../helpers/phone_ptt');
const { LATENCY_MS, CLASSES, LONG_CLASS, classList } = require('./journey');
const { openBoard, backToList, leaving } = require('./article_journeys');
const { openRow, backTo } = require('./board_journeys');

const BOARD = 'Large';
const SIZE = 3000;

async function scrollPages(page, dy) {
  const from = await leaving(page);
  // swipes-ok: only a scrolled list to open help from; the check below is that
  // the top row moved at all.
  for (let i = 0; i < 3; i++) {
    await swipeList(page, dy);
    await listRests(page);
  }
  expect((await leaving(page)).top, 'the list scrolled').not.toEqual(from.top);
}

async function readHelp(page) {
  const left = await leaving(page);
  await openHelp(page);
  await closeHelp(page);
  expect(await leaving(page), 'the same rows at the same place').toEqual(left);
}

test('an article list scrolled pages up: help opened and closed, the same articles show, then Back', async ({ page }) => {
  await bootPhonePtt(page, { rows: [BOARD, 'TestBoard'], boards: { [BOARD]: { size: SIZE } }, latency: LATENCY_MS });
  const boards = await leaving(page);
  await openBoard(page, boardCard(page, BOARD), BOARD, SIZE);
  await scrollPages(page, 500);
  await readHelp(page);
  await backToList(page, boards, androidBack);
  await quiet(page);
});

test('a board list scrolled pages down: help opened and closed, the same boards show, then Back', async ({ page }) => {
  await bootPhonePtt(page, { kind: 'classroot', rows: CLASSES, lists: { [LONG_CLASS]: classList(260) }, latency: LATENCY_MS });
  const classes = await leaving(page);
  await openRow(page, cardWith(page, LONG_CLASS.split(' ')[0]), 'Board001');
  await scrollPages(page, -500);
  await readHelp(page);
  await backTo(page, classes, '分類看板');
  await quiet(page);
});
