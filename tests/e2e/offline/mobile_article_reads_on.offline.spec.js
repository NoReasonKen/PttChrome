// An article longer than a page reads on by itself: PageDown after PageDown,
// each once PTT has answered the one before (#446). PTT here is slow, delivers
// once a second, or goes silent; the app's own limits run as they are. The text
// arrives whole, a page is asked for once, and only silence ends the wait
// (src/js/ptt_line.js).
const { test, expect } = require('@playwright/test');
const { traceRecords } = require('../helpers/ptt_trace');
const { touchDrag } = require('../helpers/real_input');
const { MAIN, bootPhonePtt, cardWith, tapCard, tapAt, quiet, releasePtt, sentCount, sentSince } = require('../helpers/phone_ptt');

const LAST = 200;
const BODY_FROM = 6; // the first line with a number in it
const ID = 198;
const WORLD = { board: 'Large', boards: { Large: { size: 200, long: { [ID]: LAST } } } };
// A phone's Wi-Fi asleep between beacons: PTT's data comes about once a second.
const BEACONS = { delivery: [1024, 1024, 922] };
const EVERY_LINE = Array.from({ length: LAST - BODY_FROM + 1 }, (_, i) => BODY_FROM + i);

test.beforeEach(({}, testInfo) => testInfo.setTimeout(120000));

// From the first PageDown on, PTT answers the way `how` says: `serial` ms for
// each answer, `delivery` moments, or, after `silentAfter` PageDowns, not at
// all. Notes every key sent while the answer to an earlier one is on its way,
// and every text shown in the messages' place, each change of it.
const reading = (page, how) => page.evaluate(how => {
  const ptt = window.__phonePtt;
  const app = window.__app;
  const send = window.__stubWSSent;
  const data = app.onData;
  const overlaps = window.__overlaps = [];
  let unanswered = 0;
  let pages = 0;
  window.__stubWSSent = bytes => {
    if (bytes === '\x1b[6~' && ++pages === 1) {
      if (how.serial) ptt.setSerial(how.serial);
      if (how.delivery) ptt.setDelivery(how.delivery);
    }
    if (how.silentAfter && pages === how.silentAfter + 1) ptt.state.hold = true;
    if (pages) {
      if (unanswered) overlaps.push(bytes);
      unanswered++;
    }
    send(bytes);
  };
  app.onData = function(bytes) {
    if (unanswered) unanswered--;
    return data.call(this, bytes);
  };
  const seen = window.__seen = [];
  new MutationObserver(() => {
    const el = document.querySelector('.ListHint');
    const now = el?.style.opacity === '1' ? el.textContent : null;
    if (now !== (seen.at(-1) ?? null)) seen.push(now);
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
}, how);
const overlaps = page => page.evaluate(() => window.__overlaps);
const seen = page => page.evaluate(() => window.__seen);
const text = (page, key) => page.evaluate(key => window.__i18n(key), key);
const failed = async page => (await traceRecords(page)).filter(({ tag }) => tag === 'queue.fail' || tag === 'pttLine.gaveUp');

// The numbered lines of the article shown, in order.
const lines = page => page.locator(MAIN).first().evaluate(main => [...main.querySelectorAll('[type="bbsrow"]')]
  .map(row => /Line (\d+) of article/.exec(row.textContent)?.[1]).filter(Boolean).map(Number));
const readsToItsEnd = async page => {
  await expect.poll(async () => (await lines(page)).includes(LAST) && (await lines(page)).includes(BODY_FROM + 80),
    { message: 'the article is read to its end', timeout: 40000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__app.easyReading.easyReadingReachedPageEnd), { timeout: 40000 }).toBe(true);
  expect(await lines(page), 'no line missing, none twice').toEqual(EVERY_LINE);
};
// The line at the top of what the reader sees, and at the bottom.
const onScreen = page => page.locator(MAIN).first().evaluate(main => {
  const box = main.getBoundingClientRect();
  const shown = [...main.querySelectorAll('[type="bbsrow"]')].filter(row => {
    const r = row.getBoundingClientRect();
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && /Line \d+ of/.test(row.textContent);
  }).map(row => Number(/Line (\d+) of/.exec(row.textContent)[1]));
  return { top: shown[0], bottom: shown.at(-1) };
});
const toEndOfLoaded = page => page.locator(MAIN).first().evaluate(main => { main.scrollTop = main.scrollHeight; });

// Returns how many keys had been sent before it. With `silentAfter`, the page
// PTT will not answer has been asked for.
async function open(page, how) {
  await bootPhonePtt(page, WORLD);
  await quiet(page);
  await reading(page, how);
  const from = await sentCount(page);
  await tapCard(page, cardWith(page, `Large topic ${ID}`));
  await expect(page.locator(MAIN).first()).toContainText(`Body of article ${ID} by`, { timeout: 25000 });
  if (how.silentAfter) await page.waitForFunction(() => window.__phonePtt.state.hold);
  return from;
}
const PAGE_DOWN = '\x1b[6~';
const pageDowns = async (page, from) => (await sentSince(page, from)).filter(key => key === PAGE_DOWN).length;
// Terminal rows less the status row, one line of overlap.
const pagesAfterFirst = page => page.evaluate(last => Math.ceil((last - window.__app.buf.rows + 1) / (window.__app.buf.rows - 2)), LAST);

for (const [name, how] of [['PTT takes 1 s for each answer', { serial: 1000 }], ['PTT takes 3 s for each answer', { serial: 3000 }],
  ['data reaches the phone once a second', BEACONS]]) {
  test(`${name}: an article reads on to its end, each page asked for once`, async ({ page }) => {
    const from = await open(page, how);
    await readsToItsEnd(page);
    expect(await overlaps(page), 'keys sent with an answer still on its way').toEqual([]);
    expect(await pageDowns(page, from)).toBe(await pagesAfterFirst(page));
    // The first page fills the screen, so the reader is at the end of what is
    // loaded until the second comes. Nothing is waited for after it.
    const hint = how.serial > 1500 ? [await text(page, 'ptt_slow'), null] : [];
    await expect.poll(() => seen(page), { message: 'the hint for the second page only' }).toEqual(hint);
    expect(await failed(page)).toEqual([]);
  });

  test(`${name}: End shows the article's end, then the rest fills in above`, async ({ page }) => {
    await open(page, how);
    await page.keyboard.press('End');
    await expect.poll(async () => (await onScreen(page)).bottom, { message: 'the last line shows', timeout: 25000 }).toBe(LAST);
    expect((await lines(page)).length, 'before the middle is read').toBeLessThan(EVERY_LINE.length);
    await readsToItsEnd(page);
    expect((await onScreen(page)).bottom, 'the reader stays at the end').toBe(LAST);
    expect(await overlaps(page), 'keys sent with an answer still on its way').toEqual([]);
    expect(await failed(page)).toEqual([]);
  });
}

for (const [name, how] of [['PTT takes 1 s for each answer', { serial: 1000 }], ['data reaches the phone once a second', BEACONS]]) {
  test(`${name}: a refresh reads the article again and comes back to the line`, async ({ page }) => {
    await open(page, {});
    await readsToItsEnd(page);
    await page.locator(MAIN).first().evaluate(main => { main.scrollTop = main.scrollHeight / 2; });
    const { top } = await onScreen(page);
    await page.evaluate(({ serial, delivery }) => {
      if (serial) window.__phonePtt.setSerial(serial);
      if (delivery) window.__phonePtt.setDelivery(delivery);
    }, how);
    const from = await sentCount(page);
    await tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));
    await expect.poll(() => pageDowns(page, from), { timeout: 40000 }).toBe(await pagesAfterFirst(page));
    await readsToItsEnd(page);
    await expect.poll(async () => (await onScreen(page)).top, { message: 'the line that was on top' }).toBe(top);
    expect(await pageDowns(page, from)).toBe(await pagesAfterFirst(page));
    expect(await overlaps(page), 'keys sent with an answer still on its way').toEqual([]);
    expect(await failed(page)).toEqual([]);
  });
}

// PTT speaks again `ms` after it fell silent, timed in the page.
const speaksAfter = (page, ms) => page.evaluate(ms => setTimeout(() => {
  const { state } = window.__phonePtt;
  state.hold = false;
  for (const answer of state.held.splice(0)) window.__app.onData(answer);
}, ms), ms);

test('PTT says nothing for 3 s while the reader is above the end of what is loaded: no hint', async ({ page }) => {
  await open(page, { silentAfter: 1 });
  await speaksAfter(page, 3000);
  await readsToItsEnd(page);
  expect(await seen(page)).toEqual([]);
  expect(await overlaps(page)).toEqual([]);
  expect(await failed(page)).toEqual([]);
});

test('PTT says nothing for 3 s while the reader waits at the end of what is loaded: the hint, then the text', async ({ page }) => {
  await open(page, { silentAfter: 1 });
  await toEndOfLoaded(page);
  await speaksAfter(page, 3000);
  await readsToItsEnd(page);
  await expect.poll(() => seen(page), { message: 'one hint, gone again' }).toEqual([await text(page, 'ptt_slow'), null]);
  expect(await overlaps(page)).toEqual([]);
  expect(await failed(page)).toEqual([]);
});

test('PTT says nothing at all: one message, and a pull reads on from there', async ({ page }) => {
  await open(page, { silentAfter: 1 });
  const from = await sentCount(page);
  const message = await text(page, 'easyReading_silent');
  await expect.poll(() => seen(page), { message: 'the message', timeout: 10000 }).toContain(message);
  const loaded = await lines(page);
  expect(loaded.at(-1), 'the pages loaded stay').toBeGreaterThan(BODY_FROM);
  await page.waitForTimeout(6000); // sleep-ok: every limit still running after the message has ended
  expect((await seen(page)).filter(Boolean), 'one message').toEqual([message]);
  expect(await sentSince(page, from), 'nothing more is asked of PTT').toEqual([]);
  expect(await lines(page)).toEqual(loaded);

  // A pull at the top of the article, and PTT, answering again, also gives the
  // answer the app no longer waited for.
  const box = await page.locator(MAIN).first().boundingBox();
  const x = box.x + box.width / 2;
  await touchDrag(page, { x, y: box.y + 40 }, { x, y: box.y + 320 }, 10);
  await expect.poll(() => sentSince(page, from).then(keys => keys.length), { message: 'the pull asks PTT again' }).toBeGreaterThan(0);
  await releasePtt(page);
  await readsToItsEnd(page);
  const keys = await sentSince(page, from);
  expect(keys.filter(key => key !== PAGE_DOWN), 'it reads on: the article is not opened again').toEqual([`:${loaded.at(-1)}\r`]);
  expect((await seen(page)).filter(Boolean)).toEqual([message]);
});
