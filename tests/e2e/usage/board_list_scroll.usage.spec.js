// Journey 1: swipe-scroll a board list, 分類看板 and its groups.
//
// The reader is on 分類看板 (twelve classes), opens a class with a long
// 看板列表 (260 rows: boards, a group board, a separator), drags it with a
// finger and flings it to its end and back to its top, then opens the group
// board Chat (90 boards) and does the same there.
//
// What the reader must see (CONCEPTS.md "Scrolling is not selecting";
// GLOSSARY "Board-list smooth scrolling"; the usage-journey draft, C1):
// - the list follows the finger while it drags, with no delay;
// - a swipe never jumps the list back toward the top;
// - at rest, the list never shows blank past its first or last row, and its
//   end is PTT's last row: every row once, in PTT's order;
// - a tapped class or group shows its rows within the open bound.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  bootPhonePtt, readerSees, shownRows, topRow, appBar, boardCard, cardWith, tapCard,
  dragFollowing, swipeList, traceScroll, tracedScroll, listRests, scrollToEnd, scrollToTop,
  watchFor, watched, pttRows, expectContiguous, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS, CLASSES, LONG_CLASS, classList, chatGroup } = require('./journey');

const CLASS_ROWS = classList(260);
const CHAT_ROWS = chatGroup(90);

// The reader drags the list down the list (reading on) by `dy` px: it
// follows the finger all the way, and never moves backward.
async function dragReadingOn(page, dy) {
  const samples = await dragFollowing(page, -dy, 10);
  for (const s of samples) {
    expect(s.moved, `the list follows the finger (finger ${s.finger} px, list ${s.moved} px)`)
      .toBeGreaterThanOrEqual(s.finger - BOUNDS.FOLLOW_SLACK_PX);
    expect(s.moved, `the list does not run ahead of the finger (finger ${s.finger} px, list ${s.moved} px)`)
      .toBeLessThanOrEqual(s.finger + BOUNDS.EDGE_SLACK_PX);
  }
  expect(samples.map(s => s.moved), 'the list never moves against the finger')
    .toEqual([...samples.map(s => s.moved)].sort((a, b) => a - b));
}

// Scrolled frames where the list jumped against the direction of travel
// (`dir` 1: reading on down the list; -1: toward its top) by more than a
// rounding step.
const backwardJumps = (frames, dir) => frames.slice(1)
  .map(([top], i) => [frames[i][0], top])
  .filter(([a, b]) => (b - a) * dir < -2);

// The reader opens a row of a board list: its page slides in and shows rows
// within the open bound.
async function openRow(page, card, firstRow) {
  await watchFor(page, 'open', `(() => { const s = window.__readerSees(); return !s.blank && s.rows.some(r => r.includes(${JSON.stringify(firstRow)})); })()`);
  await tapCard(page, card);
  const ms = await watched(page, 'open');
  expect(ms, `the opened list shows its rows within ${BOUNDS.OPEN_MS} ms`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await listRests(page);
}

// Walk a long list: drag it, fling it to its end, then back to its top.
async function walkList(page, rows) {
  // A slow drag, twice: the list follows the finger.
  await dragReadingOn(page, 300);
  await listRests(page);
  await dragReadingOn(page, 300);
  await listRests(page);
  // Flings to the end: never back toward the top on the way.
  await traceScroll(page);
  await scrollToEnd(page);
  expect(backwardJumps(await tracedScroll(page), 1), 'the list never jumps back toward the top on the way down').toEqual([]);
  // The end is PTT's last row, every row once.
  expect(await pttRows(page)).toEqual(rows);
  const shown = await shownRows(page);
  expect(shown.map(r => r.name), 'at the end, the list holds PTT\'s rows in PTT\'s order').toEqual(rows);
  expectContiguous(shown);
  const last = await readerSees(page);
  expect(last.rows.at(-1), 'the last row shows at the bottom').toContain(rows.at(-1).replace(/^Σ:/, ''));
  // Flings back to the top: never back toward the end on the way.
  await traceScroll(page);
  await scrollToTop(page);
  expect(backwardJumps(await tracedScroll(page), -1), 'the list never jumps back toward the end on the way up').toEqual([]);
  expect(await topRow(page), 'the first row shows at the top').toMatchObject({ offset: 0 });
  expect((await shownRows(page))[0]).toMatchObject({ num: '1', name: rows[0] });
}

test('分類看板, a long class list and its group: drag, fling to the end and back to the top', async ({ page }) => {
  await bootPhonePtt(page, {
    kind: 'classroot', rows: CLASSES, latency: LATENCY_MS,
    lists: { [LONG_CLASS]: CLASS_ROWS, Chat: CHAT_ROWS }
  });

  // 分類看板: every class shows; a list shorter than the page does not move.
  let sees = await readerSees(page);
  expect(sees.blank).toBe(false);
  expect(sees.rows).toHaveLength(CLASSES.length);
  await swipeList(page, -300);
  await listRests(page);
  expect(await topRow(page), 'a list shorter than the page stays at its top').toMatchObject({ offset: 0 });
  expect((await shownRows(page)).map(r => r.name)).toEqual(CLASSES);

  // A class: its long 看板列表 slides in.
  await openRow(page, cardWith(page, LONG_CLASS.split(' ')[0]), 'Board001');
  expect((await appBar(page)).title).toBe('看板列表');
  await walkList(page, CLASS_ROWS);

  // Its group board Chat: the group's list slides in.
  await openRow(page, boardCard(page, 'Chat'), 'Chat001');
  await walkList(page, CHAT_ROWS);
  await quiet(page);
});
