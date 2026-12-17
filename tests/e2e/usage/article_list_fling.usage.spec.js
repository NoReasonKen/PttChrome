// Journey 7: scroll and fling a large board's article list, both ways.
//
// The reader is on a large board's article list (thousands of articles, at
// its newest) and flings it fast toward older articles again and again,
// then back down to the newest. On a board of a few hundred articles the
// reader first scrolls a little, then flings up fast, repeatedly, until the
// list's top, and flings up once more there. A finger moving down from the
// list's top is a pull (GLOSSARY "Pull-to-refresh"; pull_refresh.js), so
// that last fling also refreshes the list.
//
// What the reader must see (usage-journey draft, D1; GLOSSARY "Article-list
// easy reading"; CONCEPTS.md "Scrolling is not selecting"):
// - older articles load as the list goes up, newer ones as it comes down:
//   numbers run on without a gap or a repeat;
// - the list never jumps against the direction it is flung;
// - at rest it never shows blank space above its first row: a fling that
//   reaches the top stops at article 1, at the list's top edge, and stays
//   there (the owner saw a fast upward fling overshoot the top on the
//   phone);
// - the fling at the top refreshes the list (docs/screen-refresh.md, article
//   list: PTT reloads the board, its cursor kept) and the reader still sees
//   article 1 at the list's top edge;
// - flings at the top one after another are pulls one after another: a pull
//   while the refresh before it is still on the wire (PTT showing the
//   board-name prompt it asked for) gets the busy notice
//   (docs/screen-refresh.md: "while the line is busy, with a notice"), never
//   "this screen does not support refresh", and sends nothing.
//
// Real flings: CDP touch events stamped 8 ms apart, so the browser runs its
// own inertial scroll. Android's WebView differs from desktop Chromium in
// one way that matters here: while a finger scrolls a list or its fling
// runs, the compositor overwrites any scroll position the page writes
// (docs/easy-reading-list.md, measured on an Android 14 emulator). The
// overshoot did not reproduce offline; the top journey runs once as
// Chromium does and once with those writes dropped, the way the #360 fling
// probe emulated Android (helpers/phone_ptt.js#androidScrollWrites).
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  VIEW, bootPhonePtt, shownRows, topRow, swipeList, flingFast, listRests, readerSees, androidScrollWrites,
  droppedScrollWrites, expectContiguous, quiet, sentCount, sentSince, scrollToTop, holdPtt, releasePtt, pullHolding
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS } = require('./journey');

// From now on, at every frame: the article at the top of the list and how
// far the list's first loaded row sits below the list's top edge.
async function traceTop(page) {
  await page.evaluate(sel => {
    if (window.__topTrace) window.__topTrace.on = false;
    const trace = { frames: [], on: true };
    window.__topTrace = trace;
    const num = card => Number(/\d+/.exec(card?.querySelector('.listCardNum')?.textContent || '')?.[0] ?? NaN);
    const tick = () => {
      if (!trace.on) return;
      const view = document.querySelector(sel);
      if (view) {
        const r = view.getBoundingClientRect();
        const cards = [...view.querySelectorAll(':scope > .listCard')].filter(c => c.querySelector('.listCardNum'));
        const top = cards.find(c => c.getBoundingClientRect().bottom > r.top + 1);
        if (top) trace.frames.push([num(top), Math.round(cards[0].getBoundingClientRect().top - r.top), num(cards[0])]);
      }
      if (trace.frames.length < 30000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, VIEW);
}
const tracedTop = page => page.evaluate(() => window.__topTrace.frames.slice());

// Frames where the article at the top moved against the fling by two rows
// or more (`dir` -1: flung toward older articles; 1: toward newer).
const jumpsAgainst = (frames, dir) => frames.slice(1)
  .map(([n], i) => [frames[i][0], n])
  .filter(([a, b]) => (b - a) * dir <= -2);

// The list at rest: no blank space above its first row.
async function expectNoBlankAbove(page) {
  const top = await topRow(page);
  expect(top.offset, `at rest, no blank space above the first row (${top.text})`).toBeLessThanOrEqual(BOUNDS.EDGE_SLACK_PX);
  return top;
}

// The rows loaded run on without a gap or a repeat.
async function expectContiguousRows(page) {
  const rows = await shownRows(page);
  expect(rows.every(r => r.author), 'every row is an article card').toBe(true);
  return expectContiguous(rows);
}

test('a large board (3000 articles): fast flings toward older articles load them in order, and flings back reach the newest', async ({ page }) => {
  const SIZE = 3000;
  await bootPhonePtt(page, { board: 'Large', boards: { Large: { size: SIZE } }, latency: LATENCY_MS });
  const start = await expectContiguousRows(page);
  expect(start.at(-1)).toBe(SIZE);

  // Up: fast flings one after another, a rest now and then.
  await traceTop(page);
  for (let burst = 0; burst < 4; burst++) {
    for (let i = 0; i < 3; i++) await flingFast(page, 450);
    await listRests(page);
    await expectNoBlankAbove(page);
  }
  expect(jumpsAgainst(await tracedTop(page), -1), 'flung up, the list never jumps back toward newer articles').toEqual([]);
  const up = await expectContiguousRows(page);
  const topNow = Number((await topRow(page)).num || NaN);
  expect(up[0], 'older articles loaded').toBeLessThan(start[0]);
  expect(Number.isNaN(topNow) || topNow < SIZE - 100, 'the reader is well into older articles').toBe(true);

  // Down: flings toward the newest until the list stays at its end.
  await traceTop(page);
  let atEnd = false;
  for (let burst = 0; burst < 40 && !atEnd; burst++) {
    for (let i = 0; i < 3; i++) await flingFast(page, -450);
    await listRests(page);
    const rows = await shownRows(page);
    const end = await page.locator(VIEW).evaluate(v => v.scrollTop + v.clientHeight >= v.scrollHeight - 2);
    atEnd = end && Number(rows.at(-1)?.num) === SIZE;
  }
  expect(atEnd, 'the list reaches its newest article').toBe(true);
  expect(jumpsAgainst(await tracedTop(page), 1), 'flung down, the list never jumps back toward older articles').toEqual([]);
  const down = await expectContiguousRows(page);
  expect(down.at(-1)).toBe(SIZE);
  const sees = await readerSees(page);
  expect(sees.rows.at(-1), 'the newest article shows at the bottom').toMatch(new RegExp(`topic ${SIZE}(?!\\d)`));
  await quiet(page);
});

for (const android of [false, true]) {
  test(`scrolled down first, then fast flings up until the top: the list stops at article 1 and stays${android ? ' (Android drops scroll writes during a fling)' : ''}`, async ({ page }, testInfo) => {
    const SIZE = 400;
    await bootPhonePtt(page, { board: 'Medium', boards: { Medium: { size: SIZE } }, latency: LATENCY_MS });
    if (android) await androidScrollWrites(page);
    // A little up, then down again: the reader has scrolled down first.
    await swipeList(page, 500);
    await listRests(page);
    await swipeList(page, 500);
    await listRests(page);
    await swipeList(page, -300);
    await listRests(page);

    await traceTop(page);
    // Until the reader sees article 1 at the list's top edge. The rows
    // loaded reach article 1 well before that (they are read ahead of the
    // view), so the check is on the row the reader sees at the top.
    let first = null;
    for (let burst = 0; burst < 40; burst++) {
      for (let i = 0; i < 3; i++) await flingFast(page, 450);
      await listRests(page);
      const top = await expectNoBlankAbove(page);
      if (top.num === '1' && top.offset >= -BOUNDS.EDGE_SLACK_PX) { first = top; break; }
    }
    expect(first, 'the flings reach the list\'s top: article 1 at its top edge').not.toBeNull();
    expect(jumpsAgainst(await tracedTop(page), -1), 'flung up, the list never jumps back toward newer articles').toEqual([]);
    const nums = await expectContiguousRows(page);
    expect(nums[0]).toBe(1);
    await quiet(page);

    // At the top, one more fast fling up. It is a pull: the list refreshes
    // (PTT asked for the board's name, then reloads it) and stays at
    // article 1, at its top edge.
    const from = await sentCount(page);
    await flingFast(page, 450);
    await listRests(page);
    await quiet(page);
    await listRests(page);
    expect(await sentSince(page, from), 'the fling at the top refreshes the list').toEqual(expect.arrayContaining(['s', 'Medium\r']));
    const still = await expectNoBlankAbove(page);
    expect(still.num, 'article 1 at the top after the refresh').toBe('1');
    expect(still.offset, 'still at the list\'s top edge').toBeGreaterThanOrEqual(-BOUNDS.EDGE_SLACK_PX);
    // How long blank space showed above article 1 while the flings ran (the
    // invariant checker holds the list at rest; this is for the report).
    const frames = await tracedTop(page);
    const blankFrames = frames.filter(([, gap, n]) => n === 1 && gap > BOUNDS.EDGE_SLACK_PX);
    testInfo.annotations.push({
      type: 'fling-top',
      description: JSON.stringify({ frames: frames.length, blankAboveFirstFrames: blankFrames.length, maxBlankPx: Math.max(0, ...blankFrames.map(f => f[1])), droppedWrites: android ? await droppedScrollWrites(page) : null })
    });
    await quiet(page);
  });
}

test('at the top, a second fling up before PTT answers the refresh the first one started: the busy notice, and the list stays at article 1', async ({ page }) => {
  await bootPhonePtt(page, { board: 'Medium', boards: { Medium: { size: 400 } }, latency: LATENCY_MS });
  await scrollToTop(page);
  await quiet(page);
  const from = await sentCount(page);

  // The first fling at the top is a pull: the refresh asks PTT for the
  // board's name. PTT is held, so its prompt is not shown yet.
  await holdPtt(page);
  await flingFast(page, 450);
  await expect.poll(() => sentSince(page, from)).toContain('s');

  // The second pull starts on the list and lets go once PTT shows its
  // prompt and the refresh has typed the board's name.
  await pullHolding(page, async () => {
    await releasePtt(page, { thenHold: true });
    await expect.poll(() => sentSince(page, from)).toContain('Medium\r');
  });
  await expect(page.locator('.ListHint'), 'the second pull: the line is busy with the refresh').toHaveText('重新整理中，請稍候…');

  await releasePtt(page);
  await quiet(page);
  await listRests(page);
  expect((await sentSince(page, from)).filter(k => k === 's'), 'one refresh sent, none for the second pull').toHaveLength(1);
  const top = await expectNoBlankAbove(page);
  expect(top.num, 'article 1 at the top after the refresh').toBe('1');
  expect(top.offset, 'at the list\'s top edge').toBeGreaterThanOrEqual(-BOUNDS.EDGE_SLACK_PX);
});
