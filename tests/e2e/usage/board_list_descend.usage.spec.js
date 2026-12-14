// Journey 3: descend through 分類看板 into class groups, and through
// 原生我的最愛 into 目錄 folders, several levels deep.
//
// The reader is on 分類看板, taps a class, then its group board Chat, then a
// group inside it, and on, six board lists in a row; at the last one they
// open a board. On 原生我的最愛 they open a 目錄 folder, and a folder inside
// it, five levels in a row (pttbbs's limit, fav.h FAV_MAXDEPTH), then a
// board. Each list is moved a little before the next row is tapped.
//
// What the reader must see at every level (the usage-journey draft, C2;
// CONCEPTS.md "Every page change stacks"):
// - the tapped row's page slides in and shows its rows within the open bound;
// - the rows are PTT's list for that level, from its first row, in PTT's
//   order, none twice and no gap;
// - the App Bar names the list: 分類看板 at the root, 看板列表 below it (the
//   title PTT draws, board.c#show_brdlist), the board's name on its
//   article list.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const { bootPhonePtt, boardCard, readerSees, quiet } = require('../helpers/phone_ptt');
const { LATENCY_MS } = require('./journey');
const { CLASS_PATH, FAV_PATH, openRow, expectListFromTop, scrollALittle, pttWhere, appBar } = require('./board_journeys');

// Several pages deep, each step waiting for what the reader sees.
test.describe.configure({ timeout: 120000 });

// Walk `path` down level by level from the list the reader is on, then open
// the board `board` on the last list.
async function descend(page, path, board) {
  for (const [i, step] of path.steps.entries()) {
    const level = i + 2;
    await scrollALittle(page);
    await openRow(page, step.open(page), step.first);
    expect(await pttWhere(page), `level ${level}: PTT is in that list`).toMatchObject({ surface: 'boardList', depth: level });
    await expectListFromTop(page, `level ${level}`);
    expect((await appBar(page)).title, `level ${level}: the App Bar`).toBe('看板列表');
  }
  // A board on the deepest list: its article list, named in the App Bar.
  await openRow(page, boardCard(page, board), `${board} topic`);
  expect((await appBar(page)).title, 'the App Bar names the board').toBe(board);
  expect((await readerSees(page)).page, 'the article list is on top').toBe('main');
}

test('分類看板 → a class → its group → groups inside it: six board lists in a row, then a board', async ({ page }) => {
  await bootPhonePtt(page, { kind: 'classroot', rows: CLASS_PATH.root, lists: CLASS_PATH.lists, latency: LATENCY_MS });
  await expectListFromTop(page, '分類看板');
  expect((await appBar(page)).title, '分類看板: the App Bar').toBe('分類看板');
  await descend(page, CLASS_PATH, 'LvSix003');
  await quiet(page);
});

test('原生我的最愛 → a 目錄 folder → folders inside it: five levels in a row, then a board', async ({ page }) => {
  await bootPhonePtt(page, { kind: 'fav', rows: FAV_PATH.root, lists: FAV_PATH.lists, latency: LATENCY_MS });
  await expectListFromTop(page, '原生我的最愛');
  expect((await appBar(page)).title, '原生我的最愛: the App Bar').toBe('看板列表');
  await descend(page, FAV_PATH, 'ShelfFive003');
  await quiet(page);
});
