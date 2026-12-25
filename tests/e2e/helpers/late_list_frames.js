// A paging key on a list whose first frames the browser draws late (#514).
// The list's smooth scroll has then sent no scroll event by the time the blank
// reserve above the rows is due (render/screen.js#_syncListReserve), and the
// write that tops the reserve up must not cancel it.
//
// Used by list_page_keys_late_frame.offline.spec.js (desktop) and
// mobile_list_page_keys_late_frame.offline.spec.js (phone).
const { expect } = require('@playwright/test');
const P = require('./phone_ptt');
const { waitScrollStable } = require('./layout');

// Longer than the list has to be still for before the reserve is topped up.
const LATE_MS = 400;
const ROUNDS = 2;

// While `window.__lateFrames.on`, the page is busy for LATE_MS from the moment
// a smooth list scroll starts. The scroll itself is the browser's own.
// The timer that tops the reserve up may run out on either side of a key; held
// by readRowsInAbove, it runs out while that page is busy, so that every press
// meets it whatever the machine's speed. `cardsMoved`: the furthest a card on
// the screen moved when the reserve was topped up. `onTheWay`: that scroll has
// not reached its target yet.
async function installLateFrames(page) {
  await page.evaluate(ms => {
    const screen = window.__app.view.componentScreen;
    const { scrollListTo, _syncListReserve: topUp } = screen;
    const late = (window.__lateFrames = { on: false, holdTopUp: false, reserveDue: 0, cardsMoved: 0, onTheWay: false, caught: false });
    screen._syncListReserve = function () {
      if (late.holdTopUp) return;
      const view = this._bodyView;
      const card = [...(view?.children || [])].find(c => c.getBoundingClientRect().bottom > view.getBoundingClientRect().top + 1);
      const before = card?.getBoundingClientRect().top;
      topUp.call(this);
      if (card) late.cardsMoved = Math.max(late.cardsMoved, Math.abs(card.getBoundingClientRect().top - before));
    };
    screen.scrollListTo = function (px, behavior) {
      scrollListTo.call(this, px, behavior);
      if (!late.on || behavior !== 'smooth') return;
      if (this._listReservePx !== this._listReserveTarget) late.reserveDue++;
      const view = this._bodyView;
      const target = px + this._listReservePx;
      late.onTheWay = true;
      view.addEventListener('scroll', function arrives() {
        if (Math.abs(view.scrollTop - target) > 1) return;
        late.onTheWay = false;
        view.removeEventListener('scroll', arrives);
      });
      const end = performance.now() + ms;
      while (performance.now() < end);
      late.holdTopUp = false;
      this._syncListReserve();
    };
  }, LATE_MS);
}
async function pressWithLateFrames(page, press) {
  await page.evaluate(() => { window.__lateFrames.on = true; });
  await press();
  await page.evaluate(() => { window.__lateFrames.on = false; });
}
// The scrolls that started with the reserve still to be topped up.
const reserveDue = page => page.evaluate(() => window.__lateFrames.reserveDue);

// Page up until the list asks PTT for the rows above, and let them come in
// once it has come to rest: the reserve gives them their height without a
// scroll event, and is left to be topped up during the next key's scroll.
async function readRowsInAbove(page) {
  await P.listRests(page);
  // On a loaded machine the list would give the held read up.
  await P.stopLimits(page);
  await P.holdPtt(page);
  await expect(async () => {
    await page.keyboard.press('PageUp');
    await waitScrollStable(page, P.VIEW);
    expect(await P.heldAnswers(page)).toBeGreaterThan(0);
  }).toPass({ intervals: [0] });
  await page.evaluate(() => { window.__lateFrames.holdTopUp = true; });
  await P.releasePtt(page);
  await page.waitForFunction(() => {
    const screen = window.__app.view.componentScreen;
    return screen._listReservePx < screen._listReserveTarget;
  });
  await P.listRests(page);
}

// How far the selected row stands from the top of the list's viewport, in
// rows (negative: scrolled past the top).
const selectedRow = page => page.locator(P.VIEW).evaluate(view => {
  const mark = [...view.querySelectorAll('.listCardCursor')].find(e => e.textContent === '>');
  const row = mark ? mark.closest('.listCard')
    : [...view.querySelectorAll('[data-type="bbsline"]')].find(e => e.textContent.startsWith('>'));
  if (!row) return null;
  const r = view.getBoundingClientRect();
  const b = row.getBoundingClientRect();
  return { text: row.textContent.replace(/\s+/g, ' ').trim().slice(0, 40), rows: (b.top - r.top) / b.height };
});

// Press `key` right after rows came in above, the frames of its scroll late,
// ROUNDS times: each press shows the row it selects at the top of the list, and
// topping the reserve up moves no card.
async function expectPagesDespiteLateFrames(page, key) {
  await installLateFrames(page);
  await page.locator('#t').focus();
  for (let i = 0; i < ROUNDS; i++) {
    await readRowsInAbove(page);
    const before = await selectedRow(page);
    await pressWithLateFrames(page, () => page.keyboard.press(key));
    await P.listRests(page);
    const after = await selectedRow(page);
    expect(after?.text, `round ${i}: ${key} selects another row`).not.toBe(before?.text);
    // An ignored key leaves it a page away. A few px are the browser's
    // rounding of each card's height, summed over the rows loaded above.
    expect(Math.abs(after.rows), `round ${i}: ${key} brings the row it selects to the top of the list`).toBeLessThan(0.25);
  }
  expect(await reserveDue(page), 'the reserve was due during the scroll').toBe(ROUNDS);
  await expectReserveToppedUp(page);
}

async function expectReserveToppedUp(page) {
  await expect.poll(() => page.evaluate(() => {
    const screen = window.__app.view.componentScreen;
    return screen._listReservePx - screen._listReserveTarget;
  })).toBe(0);
  // Under 1 px is the browser rounding the scroll position it is given.
  expect(await page.evaluate(() => window.__lateFrames.cardsMoved), 'topping up moves no card').toBeLessThanOrEqual(1);
}

// The two kinds of list, each far enough from its top that paging up keeps
// reading rows in above.
const LISTS = {
  'article list': { board: 'Large', boards: { Large: { size: 3000 } } },
  'board list': { kind: 'class', rows: Array.from({ length: 900 }, (_, i) => 'Board' + String(i + 1).padStart(3, '0')), cursor: 800 }
};

// The list in the desktop's window: bootPhonePtt gives every page the phone's.
async function bootDesktopList(page, list) {
  page.setViewportSize = async () => {};
  try {
    await P.bootPhonePtt(page, list);
  } finally {
    delete page.setViewportSize;
  }
}

module.exports = { LISTS, bootDesktopList, installLateFrames, readRowsInAbove, pressWithLateFrames, expectPagesDespiteLateFrames, expectReserveToppedUp };
