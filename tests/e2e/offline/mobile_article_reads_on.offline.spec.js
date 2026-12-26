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
// each answer, `delivery` moments, or, after `silentAfter` PageDowns or from a
// key that matches `silentOn`, not at all: the answers wait, or with `lost` the
// keys never reach PTT, until it is well again. Notes every key sent while the
// answer to an earlier one is on its way, and every text shown in the messages'
// place, each change of it.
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
    if (how.silentAfter && pages === how.silentAfter + 1) {
      if (how.lost) window.__keysLost = true;
      else ptt.state.hold = true;
      window.__silent = true;
      how.silentAfter = 0;
    }
    if (how.silentOn && new RegExp(how.silentOn).test(bytes)) {
      ptt.state.hold = window.__silent = true;
      how.silentOn = null;
    }
    if (window.__keysLost) return void ptt.state.sent.push(bytes);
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
  if (how.silentAfter) await page.waitForFunction(() => window.__silent);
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

// ---- PTT silent for good: reading stops, and only the reader starts it again ----

// The app's line where the text stopped: what it says, the numbered lines right
// above and below it, and whether the reader sees it. Null without one.
const stopLine = page => page.locator(MAIN).first().evaluate(main => {
  const el = main.querySelector('.stopLine');
  if (!el) return null;
  const box = el.getBoundingClientRect();
  const numbered = [...main.querySelectorAll('[type="bbsrow"]')].map(row => ({
    n: Number(/Line (\d+) of/.exec(row.textContent)?.[1]), y: row.getBoundingClientRect().top
  })).filter(({ n }) => n);
  const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return {
    text: el.textContent, shown: !!at && el.contains(at),
    above: numbered.filter(({ y }) => y < box.y).at(-1)?.n ?? null, below: numbered.find(({ y }) => y > box.y)?.n ?? null
  };
});
const stopped = async page => {
  await expect.poll(() => stopLine(page), { message: 'the line where the text stopped', timeout: 10000 }).not.toBeNull();
  return stopLine(page);
};
const refresh = page => tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));
const pull = async page => {
  const box = await page.locator(MAIN).first().boundingBox();
  const x = box.x + box.width / 2;
  await touchDrag(page, { x, y: box.y + 40 }, { x, y: box.y + 320 }, 10);
};
// PTT, silent since `from` keys were sent, answers after all: nothing the reader
// sees changes, and nothing is asked of it.
async function staysAsItIs(page, from) {
  const was = { lines: await lines(page), at: await onScreen(page), line: await stopLine(page), sent: await sentSince(page, from) };
  const now = async () => ({ lines: await lines(page), at: await onScreen(page), line: await stopLine(page), sent: await sentSince(page, from) });
  await page.waitForTimeout(6000); // sleep-ok: every limit still running after the stop has ended
  expect(await now(), 'PTT still silent').toEqual(was);
  await releasePtt(page);
  await page.waitForTimeout(3000); // sleep-ok: nothing may follow the late answer
  expect(await now(), 'the late answer').toEqual(was);
  return was;
}

test('PTT says nothing at all: the text ends with a line that says so, a late answer is not added, and a pull reads on', async ({ page }) => {
  await open(page, { silentAfter: 1 });
  const from = await sentCount(page);
  const line = await stopped(page);
  const loaded = await lines(page);
  expect(loaded.at(-1), 'the pages loaded stay').toBeGreaterThan(BODY_FROM);
  expect(line).toEqual({ text: await text(page, 'reading_stopped'), shown: false, above: loaded.at(-1), below: null });
  await staysAsItIs(page, from);
  expect(await seen(page), 'a reader above the end is not interrupted').toEqual([]);

  await pull(page);
  await readsToItsEnd(page);
  expect(await stopLine(page)).toBeNull();
  expect((await sentSince(page, from)).filter(key => key !== PAGE_DOWN), 'no line asked for: PTT shows the page already').toEqual([]);
  expect(await seen(page)).toEqual([]);
});

test('PTT says nothing at all while the reader waits at the end: the line comes in view, and the toolbar\'s refresh reads on', async ({ page }) => {
  await open(page, { silentAfter: 1 });
  await toEndOfLoaded(page);
  const from = await sentCount(page);
  const line = await stopped(page);
  expect(line).toMatchObject({ shown: true, above: (await lines(page)).at(-1), below: null });
  const was = await staysAsItIs(page, from);
  expect(await seen(page), 'the slow hint, and no message over the line').toEqual([await text(page, 'ptt_slow'), null]);

  await refresh(page);
  await readsToItsEnd(page);
  expect(await stopLine(page)).toBeNull();
  expect((await onScreen(page)).top, 'the reader stays where the text went on').toBe(was.at.top);
  expect((await sentSince(page, from)).filter(key => key !== PAGE_DOWN)).toEqual([]);
});

// PTT answers what it was asked, or reads the keys sent from now on.
const wellAgain = async page => {
  await page.evaluate(() => { window.__keysLost = false; });
  await releasePtt(page);
};
// The toolbar's refresh reads on from any place, and the reader's line stays.
const scrollTo = (page, part) => page.locator(MAIN).first().evaluate((main, part) => {
  main.scrollTop = (main.scrollHeight - main.clientHeight) * part;
}, part);
for (const [answer, late] of [['the answer came late', true], ['the answer was lost', false]]) {
  for (const [place, part] of [['at the top', 0], ['in the middle', 0.5], ['at the end of what is loaded', 1]]) {
    test(`stopped, ${answer}: the toolbar's refresh reads on with the reader ${place}, whose line stays`, async ({ page }) => {
      await open(page, { silentAfter: 3, lost: !late });
      await scrollTo(page, part);
      await stopped(page);
      const { top } = await onScreen(page);
      await wellAgain(page);
      await refresh(page);
      await readsToItsEnd(page);
      expect(await stopLine(page)).toBeNull();
      expect((await onScreen(page)).top).toBe(top);
    });
  }
}
test('End, then stopped, the reader back in the part above the gap: the toolbar\'s refresh reads on, and the line stays', async ({ page }) => {
  await open(page, { serial: 1000, silentOn: '5~' });
  await page.keyboard.press('End');
  await page.waitForFunction(() => window.__silent, null, { timeout: 25000 });
  await stopped(page);
  await page.keyboard.press('Home');
  await expect.poll(() => page.locator(MAIN).first().evaluate(main => main.scrollTop)).toBe(0);
  const { top } = await onScreen(page);
  await releasePtt(page);
  await refresh(page);
  await readsToItsEnd(page);
  expect(await stopLine(page)).toBeNull();
  expect((await onScreen(page)).top).toBe(top);
});

test('PTT silent after the refresh too: the line again, and the next pull reads on by line', async ({ page }) => {
  await open(page, { silentAfter: 1, lost: true });
  const from = await sentCount(page);
  await stopped(page);
  const last = (await lines(page)).at(-1);
  await pull(page);
  await expect.poll(() => stopLine(page), { message: 'asked again: no line' }).toBeNull();
  expect((await stopped(page)).above).toBe(last);
  await expect.poll(() => page.evaluate(() => window.__app.screenRefresh.cooldownLeftMs()), { message: 'a refresh is taken again', timeout: 10000 }).toBe(0);
  await wellAgain(page);
  await pull(page);
  await readsToItsEnd(page);
  expect(await stopLine(page)).toBeNull();
  const seek = (await sentSince(page, from)).filter(key => key !== PAGE_DOWN);
  expect(new Set(seek), 'the same line, not a second page').toEqual(new Set([seek[0]]));
  expect(seek[0]).toMatch(/^:\d+\r$/);
});

test('End, then PTT says nothing at all: the line stands between the two parts, and a refresh reads on', async ({ page }) => {
  await open(page, { serial: 1000, silentOn: '5~' });
  await page.keyboard.press('End');
  await page.waitForFunction(() => window.__silent, null, { timeout: 25000 });
  await expect.poll(async () => (await onScreen(page)).bottom).toBe(LAST);
  const from = await sentCount(page);
  const bottomOf = () => page.locator(MAIN).first().evaluate((main, last) => [...main.querySelectorAll('[type="bbsrow"]')]
    .find(row => row.textContent.includes(`Line ${last} of`)).getBoundingClientRect().bottom, LAST);
  const before = await bottomOf();
  const line = await stopped(page);
  const loaded = await lines(page);
  const gap = loaded.findIndex((n, i) => n !== BODY_FROM + i);
  expect(line).toMatchObject({ text: await text(page, 'reading_stopped'), above: loaded[gap - 1], below: loaded[gap] });
  // Whole pixels are all a page scrolls by.
  expect(Math.abs(await bottomOf() - before), 'what the reader reads does not move').toBeLessThan(1);
  await staysAsItIs(page, from);
  const error = await text(page, 'reading_stopped');
  expect(await seen(page), 'the end is there to read').not.toContain(error);

  await refresh(page);
  await readsToItsEnd(page);
  expect(await stopLine(page)).toBeNull();
  expect((await onScreen(page)).bottom, 'the reader stays at the end').toBe(LAST);
});

test('a refresh comes back to the line, and PTT says nothing at all on the way: one message, and a pull goes on to the line', async ({ page }) => {
  await open(page, {});
  await readsToItsEnd(page);
  await page.locator(MAIN).first().evaluate(main => { main.scrollTop = main.scrollHeight * 0.7; });
  const { top } = await onScreen(page);
  await reading(page, { silentAfter: 1 });
  await refresh(page);
  await page.waitForFunction(() => window.__silent, null, { timeout: 25000 });
  const from = await sentCount(page);
  const message = await text(page, 'reading_stopped');
  await expect.poll(() => seen(page), { message: 'the message', timeout: 10000 }).toContain(message);
  await expect.poll(async () => (await seen(page)).at(-1), { message: 'the message has gone', timeout: 10000 }).toBeNull();
  await staysAsItIs(page, from);
  expect((await seen(page)).filter(shown => shown === message), 'one message').toHaveLength(1);

  await pull(page);
  await readsToItsEnd(page);
  await expect.poll(async () => (await onScreen(page)).top, { message: 'the line that was on top' }).toBe(top);
  expect(await stopLine(page)).toBeNull();
});

test('Back from an article that stopped, then the article opened again: read whole', async ({ page }) => {
  await open(page, { silentAfter: 1 });
  await stopped(page);
  await releasePtt(page);
  await page.goBack();
  const card = cardWith(page, `Large topic ${ID}`);
  await expect(card).toBeInViewport();
  await quiet(page);
  await tapCard(page, card);
  await expect(page.locator(MAIN).first()).toContainText(`Body of article ${ID} by`, { timeout: 25000 });
  await readsToItsEnd(page);
  expect(await stopLine(page)).toBeNull();
  expect(await seen(page)).toEqual([]);
});
