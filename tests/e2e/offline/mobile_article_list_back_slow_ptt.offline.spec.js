// Back out of an article list while PTT answers slowly (#518, the same cause
// as in mobile_board_list_back_slow_ptt): PTT's late redraw of the list left
// is no answer to the ← that leaves it.
//
// - From a list still loading its older articles, a page read sent on that
//   redraw reaches PTT's main menu, where its Enter runs an item.
// - From search results, the results drawn once more are taken for the board's
//   full list: they stay on screen under PTT's cursor in the full list.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, setLatency, tapAt, cardWith, androidBack, quiet, articleListQuiet, pttWhere, keysOnMenu, sentCount, sentSince,
  homeSees, readerSees, shownRows
} = require('../helpers/phone_ptt');
const { openSearchField } = require('../helpers/search_sheet');

const SIZE = 300;
const FAVORITES = ['Plain', 'Extra', 'More'];
const WORLD = { home: { favorites: FAVORITES }, boardSize: SIZE };

async function openPlain(page) {
  await bootPhonePtt(page, WORLD);
  await tapAt(page, page.locator('[data-home-board="Plain"]').first());
  await cardWith(page, 'Plain topic').waitFor();
}

for (const latency of [30, 300, 1000]) {
  test(`Back from an article list still loading, PTT at ${latency} ms an answer: no key reaches PTT's main menu`, async ({ page }) => {
    test.setTimeout(90000);
    await openPlain(page);
    await setLatency(page, latency);
    // sleep-ok: the reader's pause before Back, while the list is still loading
    await page.waitForTimeout(250);
    const from = await sentCount(page);
    await androidBack(page);
    // sleep-ok: observation window for a late key; no signal says none will come
    await page.waitForTimeout(5 * latency + 6000);
    const keys = JSON.stringify(await sentSince(page, from));
    expect(await keysOnMenu(page, from), `no key reaches PTT's main menu (sent: ${keys})`).toEqual([]);
    expect(await pttWhere(page)).toMatchObject({ surface: 'menu', depth: 0 });
    await expect.poll(async () => (await homeSees(page))?.boards).toEqual(FAVORITES);
  });

  test(`Back from search results, PTT at ${latency} ms an answer: the board's full list shows`, async ({ page }) => {
    test.setTimeout(90000);
    await openPlain(page);
    await articleListQuiet(page);
    await quiet(page);
    const input = await openSearchField(page);
    await input.fill('topic 29'); // 11 results: 29 and 290 to 299
    await input.press('Enter');
    await expect.poll(async () => (await shownRows(page)).length, 'the results show').toBe(11);
    await articleListQuiet(page);
    await quiet(page);
    await setLatency(page, latency);
    const from = await sentCount(page);
    await androidBack(page);
    // sleep-ok: observation window for a late key; no signal says none will come
    await page.waitForTimeout(5 * latency + 6000);
    const keys = JSON.stringify(await sentSince(page, from));
    const { rows } = await readerSees(page);
    expect(rows.length, `more rows show than the results' (sent: ${keys})`).toBeGreaterThan(12);
    expect(rows.at(-1), 'down to the newest article, by the number PTT gives it').toContain(`${SIZE} `);
  });
}
