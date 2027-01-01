// Searches made on an article list over a slow PTT (#446), with the app's
// limits as they are: another board by its name, and the board's articles by
// title. PTT needing 2, 3 or 4 s for each answer is not a failure. Only a PTT
// that says nothing for 4.5 s ends the search: the list it was made on stays
// with a message, PTT's late answer changes nothing, a refresh brings PTT back
// to that list, and Back leads on. PTT's own screens, its prompts included,
// never show (helpers/native_grid_guard.js).
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, quiet, homeQuiet, articleListQuiet, tapAt, androidBack,
  setSerial, setLatency, holdPtt, holdFrom, releasePtt, readerSees, pttWhere, sentCount, sentSince
} = require('../helpers/phone_ptt');
const { openSearchField } = require('../helpers/search_sheet');
const { recordPages, pagesSeen, told, toldOnce, pullPage } = require('../helpers/page_journey');

const BOARDS = ['Plain', 'Other'];
// Plain fits the screen: a pull at any place on it refreshes.
const WORLD = { home: { favorites: BOARDS }, boards: { Plain: { size: 8 }, Other: { size: 60 } } };
const FROM = 'list Plain';
const FAILED = /失敗|無法|開不了|沒有|逾時|failed|Could not|did not|timed out/;

const sheet = page => page.locator('[data-sheet="search"]');
const submit = async (page, input, words) => {
  await input.fill(words);
  await input.press('Enter');
  await expect(sheet(page)).toBeHidden({ timeout: 60000 });
};
const toBoard = async (page, name) => {
  await tapAt(page, page.locator('#mobileToolbar [data-key="__more"]'));
  await tapAt(page, page.locator('[data-key="__boardJump"]'));
  await submit(page, sheet(page).locator('input[name="searchKeyword"]'), name);
};
const byTitle = async (page, words) => submit(page, await openSearchField(page), words);
const SEARCHES = {
  'another board by its name': { ask: page => toBoard(page, 'Other'), ends: 'list Other', sent: 'Other\\r' },
  'articles by title': { ask: page => byTitle(page, 'topic 8'), ends: 'results Plain', sent: 'topic 8' }
};
const sees = async page => {
  const { blank, rows, title } = await readerSees(page);
  return { blank, rows, title };
};
const shows = (page, name) => expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 90000 }).toBe(name);
const pages = async page => (await pagesSeen(page)).filter(p => p !== 'loading');

for (const [name, { ask, ends, sent }] of Object.entries(SEARCHES)) {
  test.describe(name, () => {
    test.beforeEach(async ({ page }, info) => {
      info.setTimeout(180000);
      await bootPhonePtt(page, WORLD);
      await quiet(page);
      await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
      await articleListQuiet(page);
      await quiet(page);
      await recordPages(page, { boards: BOARDS });
    });

    for (const s of [2, 3, 4]) {
      test(`PTT takes ${s} s for each answer: the list stays until the search shows`, async ({ page }) => {
        await setSerial(page, s * 1000);
        await ask(page);
        await shows(page, ends);
        expect(await pages(page)).toEqual([FROM, ends]);
        expect((await told(page)).filter(hint => FAILED.test(hint))).toEqual([]);
      });
    }

    for (const [when, hold] of [['from the start', holdPtt], ['once the words are sent', page => holdFrom(page, { sent })]]) {
      test(`PTT says nothing ${when}: the list stays with a message, and a refresh brings PTT back to it`, async ({ page }) => {
        const left = await sees(page);
        await hold(page);
        await ask(page);
        await toldOnce(page, FAILED);
        expect(await sees(page), 'the list as the reader left it').toEqual(left);
        const messages = await told(page);
        await releasePtt(page);
        await quiet(page);
        expect(await pages(page), "PTT's late answer changes nothing").toEqual([FROM]);
        expect(await told(page)).toEqual(messages);

        await pullPage(page);
        await expect.poll(() => pttWhere(page), { message: 'PTT is back', timeout: 30000 })
          .toMatchObject({ surface: 'articleList', board: 'Plain' });
        await articleListQuiet(page);
        await quiet(page);
        expect(await pages(page)).toEqual([FROM]);
        await ask(page);
        await shows(page, ends);
      });
    }

    test('PTT said nothing: the same search made again on the list kept runs', async ({ page }) => {
      await holdPtt(page);
      await ask(page);
      await toldOnce(page, FAILED);
      await releasePtt(page);
      await quiet(page);
      await ask(page);
      await shows(page, ends);
      expect(await pages(page)).toEqual([FROM, ends]);
    });

    test('PTT says nothing: Back from the list kept shows the dashboard, and PTT follows', async ({ page }) => {
      await holdPtt(page);
      await ask(page);
      await toldOnce(page, FAILED);
      await releasePtt(page);
      await quiet(page);
      await androidBack(page);
      await expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 2000 }).toBe('home');
      await homeQuiet(page, BOARDS.length);
      expect((await pttWhere(page)).surface).toBe('menu');
    });
  });
}

// The board's sheet and the title's are one component: opened for a title after
// a board switch, it asks PTT nothing until the search is submitted (#592).
for (const [speed, ms] of [['at its usual speed', null], ['taking 1 s for each answer', 1000]]) {
  test(`a title search submitted at once after a board switch shows its results, PTT ${speed}`, async ({ page }) => {
    test.setTimeout(120000);
    await bootPhonePtt(page, WORLD);
    await quiet(page);
    await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
    await articleListQuiet(page);
    await quiet(page);
    await recordPages(page, { boards: BOARDS });
    if (ms) await setLatency(page, ms);
    await toBoard(page, 'Other');
    await shows(page, 'list Other');
    await articleListQuiet(page);
    await quiet(page);

    const from = await sentCount(page);
    await byTitle(page, 'topic 8');
    await shows(page, 'results Other');
    await quiet(page);
    const keys = await sentSince(page, from);
    const search = keys.findIndex(key => key.startsWith('/'));
    expect(search, `the search goes out: ${JSON.stringify(keys)}`).toBeGreaterThanOrEqual(0);
    expect(keys.slice(0, search).filter(key => key === 's' || key === '\x03'),
      `no board prompt before it: ${JSON.stringify(keys)}`).toEqual([]);
  });
}
