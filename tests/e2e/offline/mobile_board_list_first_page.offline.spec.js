// The first page of a board list is short (#569). PTT opens a board list at the
// place of the board list left before (board.c#choose_board keeps one `num` for
// all of them), often on its last page: 4 boards of 45 on a phone that shows 16
// cards. The page before it is asked for once, before the list shows, as for an
// article list (mobile_list_first_page.offline.spec.js, first_page.js): the list
// shows once, over the whole height of the screen, no card moves after that, and
// PTT's cursor row is selected.
//
// PTT is the controlled PTT of helpers/phone_ptt.js: 41 rows a page on this phone.
// No live PTT. The native grid guard is on (offline-mobile).
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, readerSees, boardCard, cardWith, tapCard, shownRows, pttWhere, quiet, listRests, androidBack,
  setLatency, holdFrom, heldAnswers, releasePtt, stopLimits, pullToRefresh, expectContiguous
} = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { watchLists, watch, listsSeen, pageUps, moved, STILL, printTime } = require('../helpers/list_frames');

const boards = (word, n) => Array.from({ length: n }, (_, i) => `${word}${String(i + 1).padStart(3, '0')}`);
const LONG = boards('Long', 45);
const KEPT = '44';
const WORLD = { kind: 'class', rows: ['Σ:Deep', 'Σ:Few', 'Σ:Even', ...boards('Top', 10)], lists: { Deep: LONG, Few: boards('Few', 5), Even: boards('Even', 82) } };
const TIMEOUT_TEXT = /前面的看板還沒讀到|boards before these/;

test.describe.configure({ timeout: 90000 });

// The next board list opens with PTT's cursor on its row `num`, or its last.
const keepPlace = (page, num) => page.evaluate(num => {
  const stack = window.__phonePtt.state.stack;
  stack.push = list => Array.prototype.push.call(stack, { ...list, cursor: Math.min(num, list.rows.length) });
}, num);
const openClass = (page, name) => tapCard(page, cardWith(page, name));

async function showsFullOnce(page, word, { from = null, selected = KEPT } = {}) {
  await expect(boardCard(page, `${word}044`)).toBeVisible({ timeout: 30000 });
  await listRests(page);
  const seen = await listsSeen(page);
  const first = seen.findIndex(l => l.selected === selected);
  expect(first, 'the list shows').toBeGreaterThanOrEqual(0);
  if (from) printTime(seen[first].at - from.at);
  expect(seen.slice(first).filter(l => l.above > 1 || l.below > 1), 'frames with empty space above or below the cards').toEqual([]);
  expect(moved(seen.slice(first)), 'px the cards moved after the list showed').toBeLessThanOrEqual(STILL);
  expect([...new Set(seen.slice(first).map(l => l.selected))], "PTT's cursor row, selected").toEqual([selected]);
  expectContiguous(await shownRows(page));
}

for (const latency of [60, 300, 1000, 3000])
  test(`a class opened on its short last page, PTT ${latency} ms away: a full screen, once`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    await keepPlace(page, 44);
    await setLatency(page, latency);
    const from = await watch(page);
    await openClass(page, 'Deep');
    await showsFullOnce(page, 'Long', { from });
    expect(await pageUps(page, from), 'asked for once').toBe(1);
    // It is the list PTT is on: a board opens, and Back shows it as it was.
    await tapCard(page, boardCard(page, 'Long043'));
    await expect(cardWith(page, 'Long043 topic')).toBeVisible({ timeout: 45000 });
    await quiet(page);
    await watch(page);
    await androidBack(page);
    await expect(boardCard(page, 'Long043')).toBeVisible({ timeout: 45000 });
    await listRests(page);
    expect((await listsSeen(page)).filter(l => l.above > 1 || l.below > 1), 'frames with empty space').toEqual([]);
  });

test('the app starts with PTT on such a page: a full screen, once', async ({ page }) => {
  await page.addInitScript(watchLists);
  await bootPhonePtt(page, { kind: 'class', rows: LONG, cursor: 44 });
  await showsFullOnce(page, 'Long');
});

for (const [name, size] of [['Few', 5], ['Even', 82]])
  test(`a class of ${size} boards opened at its end shows at once, no page asked for first`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    await keepPlace(page, size);
    const from = await watch(page);
    await openClass(page, name);
    await expect(boardCard(page, `${name}${String(size).padStart(3, '0')}`)).toBeVisible({ timeout: 15000 });
    expect(await pageUps(page, from)).toBe(0);
  });

test('PTT silent at the page before: the boards read show with a message, and the list fills when the reader reaches for more', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await keepPlace(page, 44);
  await recordHints(page);
  await holdFrom(page, { sent: '\\x1b\\[5~' });
  const from = await watch(page);
  await openClass(page, 'Deep');
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  expect((await listsSeen(page)).filter(l => l.selected === KEPT), 'no list while PTT may still answer').toEqual([]);
  await expect.poll(async () => (await recordedHints(page)).some(h => TIMEOUT_TEXT.test(h.text ?? h)), { timeout: 15000 }).toBe(true);
  expect((await shownRows(page)).map(r => r.num), 'the boards read').toEqual(['42', '43', '44', '45']);
  await page.waitForTimeout(1500); // sleep-ok: proves nothing more is asked for
  expect(await pageUps(page, from), 'asked for once').toBe(1);
  await releasePtt(page);
  await quiet(page);
  await pullToRefresh(page);
  await expect.poll(async () => { const l = (await listsSeen(page)).at(-1); return l.above + l.below; }, { timeout: 15000 }).toBeLessThanOrEqual(1);
  expectContiguous(await shownRows(page));
});

test('Back on the loading page: the list left at once, and PTT follows', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await keepPlace(page, 44);
  const left = (await readerSees(page)).rows;
  await stopLimits(page);
  await holdFrom(page, { sent: '\\x1b\\[5~' });
  await openClass(page, 'Deep');
  await expect.poll(() => heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
  const at = Date.now();
  await androidBack(page);
  await expect.poll(async () => (await readerSees(page)).rows, { timeout: 5000 }).toEqual(left);
  expect(Date.now() - at, 'ms to the page left').toBeLessThan(2000);
  await releasePtt(page);
  await expect.poll(async () => (await pttWhere(page)).depth, { timeout: 15000 }).toBe(1);
  await quiet(page);
  await openClass(page, 'Few');
  await expect(boardCard(page, 'Few005')).toBeVisible({ timeout: 15000 });
});
