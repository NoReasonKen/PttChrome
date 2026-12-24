// Journey 4: Back through several stacked layers in a row.
//
// The reader goes down 分類看板 → a class → its group → two groups inside it
// (six board lists), moving each list a little before tapping on, and opens
// a board on the last one: seven pages stacked. Then they press Back six
// times, back to 分類看板. In the second test they press each Back as soon as
// the page below shows, PTT not answering any of them until the last.
//
// What the reader must see at every Back (CONCEPTS.md "Every page change
// stacks": Back reveals the page left at once, whatever PTT does; the
// usage-journey draft, C7 "每次 Back 立即回上一層，不卡住"):
// - the page left shows within the Back bound with PTT's answers held, so
//   it comes from the app, not from PTT;
// - its rows and their place are as the reader left them, its App Bar too;
// - once PTT answers, nothing moves, and PTT ends where the reader is.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, boardCard, readerSees, topRow, androidBack, holdPtt, releasePtt, heldAnswers,
  watchFor, watched, listRests, shownRows, expectContiguous, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { CLASS_PATH, openRow, leaving, scrollALittle, boardInView, backTo, pttWhere } = require('./board_journeys');
const { readerTopRowIs } = require('./page_predicates');

// Several pages deep, each step waiting for what the reader sees.
test.describe.configure({ timeout: 120000 });

const NAMES = ['分類看板', 'the class', 'the group Chat', 'the group Lv4', 'the group Lv5', 'the group Lv6'];

// Down the six board lists and into a board: what the reader left on each
// list, the root's first.
async function stackSeven(page) {
  await bootPhonePtt(page, { kind: 'classroot', rows: CLASS_PATH.root, lists: CLASS_PATH.lists, latency: LATENCY_MS });
  const left = [];
  for (const step of CLASS_PATH.steps) {
    await scrollALittle(page);
    left.push(await leaving(page));
    await openRow(page, step.open(page), step.first);
  }
  await scrollALittle(page);
  left.push(await leaving(page));
  const board = await boardInView(page);
  await openRow(page, boardCard(page, board), `${board} topic`);
  expect(await pttWhere(page)).toMatchObject({ surface: 'articleList', board, depth: 6 });
  return left;
}

test('six Backs in a row from a board six lists deep, each with PTT held: every list shows at once, as left', async ({ page }) => {
  const left = await stackSeven(page);
  for (let i = left.length - 1; i >= 0; i--) await backTo(page, left[i], `Back to ${NAMES[i]}`);
  expect(await pttWhere(page), 'PTT is back on 分類看板').toMatchObject({ surface: 'boardList', depth: 1 });
  await quiet(page);
});

test('six quick Backs, PTT answering none until the last: every list shows at once, and stays once PTT answers', async ({ page }) => {
  const left = await stackSeven(page);
  await holdPtt(page);
  for (let i = left.length - 1; i >= 0; i--) {
    const what = `Back to ${NAMES[i]}`;
    await watchFor(page, 'back', readerTopRowIs, { arg: left[i].sees.rows[0] });
    await androidBack(page);
    const ms = await watched(page, 'back');
    expectBackShown(ms, `${what}: shows within ${BOUNDS.BACK_SHOWN_MS} ms, PTT answering none of the Backs`);
    const shown = await readerSees(page);
    expect(shown.rows, `${what}: the rows the reader left`).toEqual(left[i].sees.rows);
    expect(shown.title, `${what}: the App Bar`).toBe(left[i].sees.title);
  }
  expect(await heldAnswers(page), 'PTT has not answered').toBeGreaterThan(0);

  await releasePtt(page);
  await listRests(page);
  await quiet(page);
  const root = left[0];
  expect((await readerSees(page)).rows, 'once PTT answers, 分類看板 shows the same rows').toEqual(root.sees.rows);
  expect(await topRow(page), 'at the same place').toEqual(root.top);
  expectContiguous(await shownRows(page));
  expect(await pttWhere(page), 'PTT is back on 分類看板').toMatchObject({ surface: 'boardList', depth: 1 });
});
