// Pull-to-refresh on 即時熱門看板 (#411, docs/screen-refresh.md "即時熱門看板").
// PTT refuses to reload 即時熱門看板 in place (board.c: `/` answers
// 熱門看板模式下不支援…), so the refresh leaves it for 分類看板 and enters it
// again from its row there, which loads it anew, then puts PTT's cursor back
// on the reader's row. The reader sees only their list, refreshed: never
// 分類看板 on the way. A refresh that stops after leaving holds the list with
// its message; a pull retries, and Back reveals 分類看板 (CONCEPTS.md "Every
// page change stacks"), PTT asked only to redraw it.
// The controlled PTT (helpers/phone_ptt.js) reorders 即時熱門看板 on each
// entry, as readers online change.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, cardWith, shownRows, readerSees, topRow, pttRows, pttWhere, pullToRefresh, sentCount, sentSince,
  quiet, listRests, holdPtt, releasePtt, heldAnswers, androidBack, watchFor, watched, expectContiguous
} = require('../helpers/phone_ptt');
const { readerHasRow, readerTopRowIs, hintShown } = require('../usage/page_predicates');

test.describe.configure({ timeout: 90000 });

const pad3 = n => String(n).padStart(3, '0');
const LINK = '--> 即時熱門看板 <--';
const CLASS_ROOT = [...Array.from({ length: 12 }, (_, i) => `Group${pad3(i + 1)} 分類${pad3(i + 1)}`), LINK];
const HOT = Array.from({ length: 40 }, (_, i) => `Hot${pad3(i + 1)}`);
const LEFT = '\x1b[D';

// 分類看板, then 即時熱門看板 opened from its row.
async function openHot(page) {
  await bootPhonePtt(page, { kind: 'classroot', rows: CLASS_ROOT, lists: { [LINK]: HOT }, latency: 60 });
  const root = { sees: await readerSees(page), top: await topRow(page) };
  await watchFor(page, 'open', readerHasRow, { arg: 'Hot001' });
  await cardWith(page, '即時熱門看板').tap();
  await watched(page, 'open');
  await listRests(page);
  await quiet(page);
  expect(await pttWhere(page), 'PTT is on 即時熱門看板').toMatchObject({ surface: 'boardList', depth: 2 });
  return root;
}

// PTT changes 分類看板 meanwhile (rows of the class root, bottom of PTT's
// stack). Its cursor keeps its number, within the list (board.c#choose_board
// keeps `num` below `brdnum` on a reload).
const changeRoot = (page, change) => page.evaluate(({ insertAt, add, remove }) => {
  const root = window.__phonePtt.state.stack[0];
  root.rows = root.rows.filter(r => r !== remove);
  if (add) root.rows.splice(insertAt, 0, add);
  root.cursor = Math.min(root.cursor, root.rows.length);
}, change);

// Every painted frame's App Bar title and first row, from now until read.
async function recordFrames(page) {
  await page.evaluate(() => {
    window.__frames = new Set();
    window.__framesOn = true;
    const tick = () => {
      if (!window.__framesOn) return;
      const s = window.__readerSees();
      window.__frames.add(s.title + ' | ' + (s.rows[0] || ''));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const framesSeen = page => page.evaluate(() => {
  window.__framesOn = false;
  return [...window.__frames];
});

// What a pull sent PTT from its refresh on (`/`; a retry from its first key),
// leaving out the cursor moves that settle the list before and after it.
async function refreshKeys(page, from, count) {
  const sent = await sentSince(page, from);
  const at = sent.indexOf('/');
  return sent.slice(at < 0 ? 0 : at, (at < 0 ? 0 : at) + count);
}

// The reader sees PTT's 即時熱門看板 as it stands, from its first row.
async function expectPttList(page, what) {
  const ptt = await pttRows(page);
  const rows = await shownRows(page);
  expect(rows.length, `${what}: rows show`).toBeGreaterThan(5);
  expect(rows.map(r => r.name), `${what}: PTT's rows in PTT's order`).toEqual(ptt.slice(0, rows.length));
  expectContiguous(rows);
}

test('a pull shows 即時熱門看板 as PTT loads it again, never showing 分類看板 on the way', async ({ page }) => {
  await openHot(page);
  const before = await readerSees(page);
  const order = (await shownRows(page)).map(r => r.name);
  await recordFrames(page);
  const from = await sentCount(page);
  await pullToRefresh(page);
  await expect.poll(() => refreshKeys(page, from, 4), 'PTT is asked to reload, then left and entered again')
    .toEqual(['/', '\r', LEFT, '\r']);
  await quiet(page);
  await listRests(page);
  expect(await pttWhere(page), 'PTT is on 即時熱門看板 again').toMatchObject({ surface: 'boardList', depth: 2 });
  await expectPttList(page, 'after the pull');
  expect((await shownRows(page)).map(r => r.name), 'PTT\'s new order shows').not.toEqual(order);
  expect((await readerSees(page)).title, 'the App Bar is the list\'s').toBe(before.title);
  const frames = await framesSeen(page);
  expect(frames.filter(f => f.startsWith('分類看板') || /Group0/.test(f)), '分類看板 never shows').toEqual([]);
});

test('a class added above its row meanwhile: the row is found by its name', async ({ page }) => {
  await openHot(page);
  await changeRoot(page, { insertAt: 2, add: 'GroupNew 分類新' });
  const from = await sentCount(page);
  await pullToRefresh(page);
  await expect.poll(() => refreshKeys(page, from, 5), 'PTT\'s cursor is moved to the row\'s new place before ⏎')
    .toEqual(['/', '\r', LEFT, '14\r', '\r']);
  await quiet(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 2 });
  await expectPttList(page, 'after the pull');
});

test('Back after a pull reveals 分類看板 at once, PTT not answering, as the reader left it', async ({ page }) => {
  const root = await openHot(page);
  await pullToRefresh(page);
  await expect.poll(() => pttWhere(page)).toMatchObject({ depth: 2 });
  await quiet(page);
  await holdPtt(page);
  await watchFor(page, 'back', readerTopRowIs, { arg: root.sees.rows[0] });
  await androidBack(page);
  expect(await watched(page, 'back'), 'Back shows 分類看板 without PTT').toBeLessThanOrEqual(1000);
  expect((await readerSees(page)).rows).toEqual(root.sees.rows);
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await releasePtt(page);
  await quiet(page);
  await listRests(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  const settled = await readerSees(page);
  expect(settled.title).toBe('分類看板');
  expect(settled.rows, 'once PTT answers, the same rows').toEqual(root.sees.rows);
});

test('its row gone from 分類看板: the list holds with a message; Back reveals 分類看板, PTT asked to redraw it', async ({ page }) => {
  const root = await openHot(page);
  const held = (await readerSees(page)).rows;
  await changeRoot(page, { remove: LINK });
  const from = await sentCount(page);
  await watchFor(page, 'hint', hintShown);
  await pullToRefresh(page);
  await watched(page, 'hint');
  await expect(page.locator('.ListHint')).toContainText('分類看板裡找不到即時熱門看板');
  await quiet(page);
  expect(await refreshKeys(page, from, 9), 'nothing entered after the ←').toEqual(['/', '\r', LEFT]);
  expect(await pttWhere(page), 'PTT is on 分類看板').toMatchObject({ depth: 1 });
  expect((await readerSees(page)).rows, 'the reader\'s list stays').toEqual(held);

  const sent = await sentCount(page);
  await watchFor(page, 'back', readerTopRowIs, { arg: root.sees.rows[0] });
  await androidBack(page);
  expect(await watched(page, 'back'), 'Back shows 分類看板 at once').toBeLessThanOrEqual(1000);
  await quiet(page);
  const keys = await page.evaluate(n => window.__phonePtt.state.sent.slice(n), sent);
  expect(keys[0], 'PTT is asked to redraw 分類看板').toBe('\f');
  expect(keys, 'no ← (it would leave 分類看板)').not.toContain(LEFT);
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
  expect((await readerSees(page)).title).toBe('分類看板');
});

// PTT stops answering once the app has sent `key` (its answer still comes):
// the next keys' answers are held until releasePtt.
const silentAfter = (page, key) => page.evaluate(key => {
  const send = window.__stubWSSent;
  let seen = false;
  window.__stubWSSent = bytes => {
    if (seen) {
      window.__phonePtt.state.hold = true;
      window.__stubWSSent = send;
    }
    if (bytes.replace(/\f/g, '') === key) seen = true;
    send(bytes);
  };
}, key);

test('PTT silent on the way back in: the list holds; once PTT answers, a pull enters 即時熱門看板 again', async ({ page }) => {
  await openHot(page);
  const held = (await readerSees(page)).rows;
  await silentAfter(page, LEFT);
  await pullToRefresh(page);
  await expect(page.locator('.ListHint')).toContainText('下拉重新整理以重試', { timeout: 15000 });
  expect((await readerSees(page)).rows, 'the reader\'s list stays').toEqual(held);
  // PTT answers late: it is on 即時熱門看板 again, which the reader does not see.
  await releasePtt(page);
  await quiet(page);
  expect(await pttWhere(page)).toMatchObject({ depth: 2 });
  expect((await readerSees(page)).rows, 'the late answer does not change the list').toEqual(held);
  const from = await sentCount(page);
  await pullToRefresh(page);
  await expect.poll(() => refreshKeys(page, from, 2), 'from 即時熱門看板: ←, then ⏎ on its row')
    .toEqual([LEFT, '\r']);
  await quiet(page);
  await listRests(page);
  expect(await pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 2 });
  await expectPttList(page, 'after the retry');
});
