// Journey 6: pull-to-refresh on a board list.
//
// The reader is on a board list (原生我的最愛; a class's 看板列表 under
// 分類看板 and a group inside it; 即時熱門看板, entered from its row in
// 分類看板). Meanwhile PTT's list changes: boards added,
// removed, renamed. The reader pulls the list down from its top and lets go;
// later pulls again, once within the refresh cooldown. Then they scroll, open
// a board and come Back.
//
// What the reader must see (GLOSSARY "Pull-to-refresh"; CONCEPTS.md "A page
// changes only when the reader refreshes"; the usage-journey draft, C5):
// - before the pull, PTT's change does not reach the list;
// - after it, the list is PTT's current list: every row, in PTT's order,
//   none twice, numbered without a gap;
// - the 讀取中 pill clears once PTT has answered (draft invariant 1);
// - a second pull within the cooldown (docs/screen-refresh.md "Rate limit",
//   5 s by default) gets a visible answer, not silence (draft C5), sends no
//   refresh to PTT and leaves the list as it is;
// - after a refresh, scrolling, opening a board and Back work as anywhere:
//   Back shows the refreshed list at once, as the reader left it;
// - PTT reloading a list behind a page the reader goes Back to (pttbbs
//   reloads a class on the return from its group) does not change what the
//   reader sees there (CONCEPTS.md, the same rule, "including the moment PTT
//   catches up behind a revealed layer"); their next pull shows it.
// PTT shows a change to a board list only once it reloads that list
// (board_journeys.js#changePttList).
// Two known bugs have a test each, marked to fail: 讀取中 after a refresh
// (#418) and the list changing on a Back after PTT reloaded it (#419). The
// other tests set #418's finding aside (board_journeys.js#setAsideIssue418).
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const ptt = require('../helpers/ptt');
const {
  bootPhonePtt, boardCard, cardWith, shownRows, readerSees, pttRows, pullToRefresh, scrollToEnd, scrollToTop,
  sentCount, sentSince, watchFor, watched, listRests, expectContiguous, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS } = require('./journey');
const {
  levelList, openRow, leaving, scrollALittle, boardInView, backTo, expectLoadingClears, setAsideIssue418, changePttList, pttWhere
} = require('./board_journeys');
const { readerHasRow, hintShown } = require('./page_predicates');

// Several pages deep, each step waiting for what the reader sees.
test.describe.configure({ timeout: 180000 });

// The reader pulls the list down from its top: within the open bound the
// list shows a row only PTT's current list has (`newRow`), and the pull
// reached PTT.
async function pull(page, newRow, what) {
  await watchFor(page, 'refreshed', readerHasRow, { arg: newRow });
  const from = await sentCount(page);
  await pullToRefresh(page);
  const ms = await watched(page, 'refreshed');
  expect(ms, `${what}: the refreshed list shows within ${BOUNDS.OPEN_MS} ms of letting go`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await expect.poll(async () => (await sentSince(page, from)).join(''), `${what}: the pull reached PTT`).toContain('/');
  await listRests(page);
}

// A pull, then the whole list, scrolled to its end and back, holds PTT's
// rows in PTT's order.
async function pullAndSee(page, newRow, what) {
  await pull(page, newRow, what);
  const rows = await pttRows(page);
  await scrollToEnd(page);
  const shown = await shownRows(page);
  expect(shown.map(r => r.name), `${what}: the list is PTT's current list`).toEqual(rows);
  expectContiguous(shown);
  await scrollToTop(page);
}

// A board list the reader is on, with PTT's change behind it not shown yet.
async function changeUnseen(page, depth, change, gone) {
  const before = (await shownRows(page)).map(r => r.name);
  await changePttList(page, depth, change);
  await quiet(page);
  expect((await shownRows(page)).map(r => r.name), 'PTT\'s change is not shown before the pull').toEqual(before);
  if (gone) expect(before, 'the row PTT removed still shows').toContain(gone);
}

const CLASS_ROOT = Array.from({ length: 12 }, (_, i) => `Group${String(i + 1).padStart(3, '0')} 分類${String(i + 1).padStart(3, '0')}`);
const CLASS = CLASS_ROOT[2];

// 分類看板 with a class whose 看板列表 holds the group Chat at row 6.
async function bootClassRoot(page) {
  await bootPhonePtt(page, {
    kind: 'classroot', rows: CLASS_ROOT, latency: LATENCY_MS,
    lists: { [CLASS]: levelList('Board', 40, 'Σ:Chat', 6), Chat: levelList('Chat', 40) }
  });
}
const openClass = page => openRow(page, cardWith(page, CLASS.split(' ')[0]), 'Board001');

test('原生我的最愛: a pull shows PTT\'s current list, a second within the cooldown answers and sends no refresh, then open and Back', async ({ page }) => {
  const favorites = levelList('Fav', 36, '目錄:Shelf', 4);
  await bootPhonePtt(page, { kind: 'fav', rows: favorites, latency: LATENCY_MS });
  // A refresh cooldown (5 s by default; bootPhonePtt turns it off), set to
  // 60 s here so the second pull falls within it however slow the machine.
  await ptt.applyPrefs(page, { refreshMinIntervalSec: 60 });

  // Added at the top, one removed, one renamed.
  await changeUnseen(page, 1, { add: ['NewTop'], insertAt: 0, remove: ['Fav002'], rename: { Fav003: 'Fav003R' } }, 'Fav002');
  await pullAndSee(page, 'NewTop', 'the first pull');
  expect((await shownRows(page)).map(r => r.name), 'the removed board is gone').not.toContain('Fav002');

  // PTT changes again; a second pull within the cooldown.
  await changePttList(page, 1, { remove: ['Fav005'] });
  const before = (await shownRows(page)).map(r => r.name);
  const from = await sentCount(page);
  await watchFor(page, 'cooldown', hintShown);
  await pullToRefresh(page);
  expect(await watched(page, 'cooldown'), 'the pull within the cooldown gets a visible answer').toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await quiet(page);
  expect((await sentSince(page, from)).join(''), 'the pull within the cooldown sends no refresh to PTT').not.toContain('/');
  expect((await shownRows(page)).map(r => r.name), 'the list stays as it was').toEqual(before);

  // Scroll, open a board, Back: the refreshed list, as the reader left it.
  await scrollALittle(page);
  const left = await leaving(page);
  const board = await boardInView(page);
  await openRow(page, boardCard(page, board), `${board} topic`);
  await backTo(page, left, 'Back to 原生我的最愛');
  await quiet(page);
  await setAsideIssue418(page);
});

test('分類看板 → a class → its group: pulls on each show PTT\'s current list, Back shows the refreshed lists, and a pull on a list Back revealed', async ({ page }) => {
  await bootClassRoot(page);
  const rootLeft = await leaving(page);
  await openClass(page);

  // The class's 看板列表: a board added at the end, one renamed, one removed;
  // pull. Then another change and another pull (the cooldown is off here).
  await changeUnseen(page, 2, { add: ['BoardNew'], rename: { Board001: 'BoardOne' }, remove: ['Board003'] }, 'Board003');
  await pullAndSee(page, 'BoardOne', 'the class, first pull');
  await changeUnseen(page, 2, { add: ['BoardFirst'], insertAt: 0, remove: ['Board002'] }, 'Board002');
  await pullAndSee(page, 'BoardFirst', 'the class, second pull');
  const classLeft = await leaving(page);

  // Its group Chat: a board added in the middle, one removed; pull.
  await openRow(page, boardCard(page, 'Chat'), 'Chat001');
  await changeUnseen(page, 3, { add: ['ChatNew'], insertAt: 2, remove: ['Chat001'] }, 'Chat001');
  await pullAndSee(page, 'ChatNew', 'the group');

  // Scroll the group, open a board, Back; Back to the refreshed class.
  await scrollALittle(page);
  const groupLeft = await leaving(page);
  const board = await boardInView(page);
  await openRow(page, boardCard(page, board), `${board} topic`);
  await backTo(page, groupLeft, 'Back to the group');
  await backTo(page, classLeft, 'Back to the refreshed class');

  // PTT's class changes; a pull on the class Back revealed shows it.
  await changeUnseen(page, 2, { add: ['BoardLate'], insertAt: 1 });
  await pullAndSee(page, 'BoardLate', 'the class Back revealed');
  await backTo(page, rootLeft, 'Back to 分類看板');
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  expect((await readerSees(page)).title).toBe('分類看板');
  await quiet(page);
  await setAsideIssue418(page);
});

test('a class\'s 看板列表: 讀取中 clears once PTT has answered the pull', async ({ page }) => {
  // Known bug #418: after a board-list pull-to-refresh the 讀取中 pill never
  // clears. Fails at "讀取中 clears" until it is fixed; then remove this mark.
  test.fail();
  await bootClassRoot(page);
  await openClass(page);
  await changeUnseen(page, 2, { add: ['BoardFirst'], insertAt: 0 });
  await pull(page, 'BoardFirst', 'the pull');
  await expectLoadingClears(page, 'after the pull (#418)');
});

test('a group\'s class reloaded by PTT on Back: the class shows as the reader left it until they pull', async ({ page }) => {
  // Known bug #419: once PTT answers a Back to a board list it reloaded
  // (pttbbs reloads a class on the return from its group,
  // board.c#board_enter_group), the app rewrites the revealed rows. Fails at
  // "once PTT answers, the same rows" until it is fixed; then remove this mark.
  test.fail();
  await bootClassRoot(page);
  await openClass(page);
  const classLeft = await leaving(page);
  await openRow(page, boardCard(page, 'Chat'), 'Chat001');
  // Meanwhile a board joins the class above the group.
  await changePttList(page, 2, { add: ['BoardLate'], insertAt: 1 });
  await backTo(page, classLeft, 'Back to the class (#419)');
  expect(await pttRows(page), 'PTT reloaded the class on the Back').toContain('BoardLate');
  await quiet(page);
});

test('即時熱門看板: a pull shows PTT\'s list as it loads it now, and Back shows 分類看板', async ({ page }) => {
  // PTT reloads 即時熱門看板 only on entering it (it refuses `/` there,
  // board.c), so the pull leaves it for 分類看板 and enters it again (#411);
  // the reader sees only their list, refreshed.
  const link = '--> 即時熱門看板 <--';
  await bootPhonePtt(page, {
    kind: 'classroot', rows: [...CLASS_ROOT, link], latency: LATENCY_MS, lists: { [link]: levelList('Hot', 40) }
  });
  const rootLeft = await leaving(page);
  await openRow(page, cardWith(page, '即時熱門看板'), 'Hot001');

  // A board joins at the top, one leaves; pull.
  await changeUnseen(page, 2, { add: ['HotNew'], insertAt: 0, remove: ['Hot002'] }, 'Hot002');
  await pullAndSee(page, 'HotNew', '即時熱門看板');
  expect((await shownRows(page)).map(r => r.name), 'the board that left is gone').not.toContain('Hot002');
  expect(await pttWhere(page), 'PTT is on 即時熱門看板').toMatchObject({ surface: 'boardList', depth: 2 });

  // Scroll; Back shows 分類看板 as the reader left it. (Back from a board to
  // 即時熱門看板 meets #419: PTT draws it in a new order on that Back, and
  // the app rewrites the revealed rows; that bug's own test covers it.)
  await scrollALittle(page);
  await backTo(page, rootLeft, 'Back to 分類看板');
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  expect((await readerSees(page)).title).toBe('分類看板');
  await quiet(page);
  await setAsideIssue418(page);
});
