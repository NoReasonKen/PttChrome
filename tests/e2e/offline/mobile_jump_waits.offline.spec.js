// A jump to an article by its code over a slow PTT (#446, #495), with the app's
// limits as they are: typed on an article list, tapped in an article, or a link
// handed to the app over the home dashboard, a board list or an article list.
// PTT needing 2, 3 or 4 s for each answer is not a failure: the page left stays
// until the article shows. Only a PTT that says nothing for 4.5 s ends the jump:
// the page it was made on stays as it was, with a message; PTT's late answer
// changes nothing there, a refresh brings PTT back to it, and Back leads on.
// PTT's own screens never show (helpers/native_grid_guard.js).
const { test, expect } = require('@playwright/test');
const {
  MAIN, bootPhonePtt, quiet, homeQuiet, boardListQuiet, articleListQuiet, cardWith, boardCard, tapAt, tapCard, androidBack,
  setSerial, holdPtt, holdFrom, releasePtt, readerSees, homeSees, pttWhere
} = require('../helpers/phone_ptt');
const { waitForSheetSettled } = require('../helpers/layout');
const { recordPages, pagesSeen, told, toldOnce, pullPage } = require('../helpers/page_journey');

const BOARDS = ['Plain', 'Other', 'Noted'];
const WORLD = {
  boardSize: 60, notes: ['Noted'],
  // Plain fits the screen: a pull at any place on it refreshes.
  boards: { Plain: { size: 8 }, Other: { size: 60 } }
};
// What the page says, whichever element shows it (a layer once it is kept).
const listSees = async page => {
  const { blank, rows, title } = await readerSees(page);
  return { blank, rows, title };
};
const HOME = { ...WORLD, home: { favorites: BOARDS } };
const GROUP = 'Group001 分類001';
const LISTED = { ...WORLD, lists: { [GROUP]: BOARDS }, home: { favorites: BOARDS } };

const homeButton = (page, board) => page.locator(`#homeDashboard [data-home-board="${board}"]`);
const codeOf = (page, board, n) => page.evaluate(([board, n]) => {
  const { boardOf, aidOf } = window.__phonePtt;
  return aidOf(boardOf(board), boardOf(board).articles[n - 1]);
}, [board, n]);
// A link to article 5 of Other, handed over by another tab.
const handLink = async page => {
  const aid = await codeOf(page, 'Other', 5);
  await page.evaluate(aid => { window.__app.deepLinkController.request({ board: 'Other', aid }, { source: 'handoff' }); }, aid);
};
// More, then 跳至文章代碼, then the text and the sheet's button.
const typeCode = async page => {
  const code = await codeOf(page, 'Other', 5);
  await tapAt(page, page.locator('#mobileToolbar [data-key="__more"]'));
  await page.locator('[data-key="__aidJump"]').tap();
  await page.locator('input[name="aidCode"]').fill(`Other #${code}`);
  await page.getByRole('button', { name: await page.evaluate(() => window.__i18n('aidJump_confirm')), exact: true }).tap();
};
const openPlain = async page => {
  await tapAt(page, homeButton(page, 'Plain'));
  await expect(cardWith(page, 'Plain topic 8')).toBeVisible({ timeout: 20000 });
  await articleListQuiet(page);
};
const openGroup = async page => {
  await tapAt(page, page.locator('#homeDashboard [data-home-board-groups]'));
  await boardListQuiet(page);
  await tapCard(page, page.locator('.listCard').first());
  await expect(boardCard(page, 'Noted')).toBeVisible({ timeout: 20000 });
  await boardListQuiet(page);
};
// The first touch on the page is what hands Android's Back to the app.
const touchHome = async page => {
  await tapAt(page, page.locator('#mobileToolbar [data-key="__more"]'));
  await waitForSheetSettled(page, 'more');
  await androidBack(page);
  await expect(page.locator('[data-sheet="more"]')).toBeHidden();
};

// `from`: the page the jump is made on, as recordPages names it; `ends`: the
// article it leads to; `below`: what a Back from the page kept shows, and
// `under` where PTT is then; `stacks`: Back from the article shows the page
// left again.
const LIST = {
  world: HOME, from: 'list Plain', below: 'home', under: 'menu', stacks: true, open: openPlain, sees: listSees,
  back: articleListQuiet, at: 'articleList'
};
const JUMPS = {
  'a code typed on an article list': { ...LIST, jump: typeCode },
  'a link handed over an article list': { ...LIST, jump: handLink },
  'a link handed over the home dashboard': {
    world: HOME, from: 'home', open: touchHome, jump: handLink, sees: homeSees,
    back: page => homeQuiet(page, BOARDS.length), at: 'menu'
  },
  'a link handed over a board list': {
    world: LISTED, from: 'boards', below: 'groups', under: 'boardList', open: openGroup, jump: handLink, sees: listSees,
    back: boardListQuiet, at: 'boardList'
  }
};
const ENDS = 'article Other 5';

const shows = (page, name) => expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 90000 }).toBe(name);

for (const [name, way] of Object.entries(JUMPS)) {
  const { from, jump, sees, back, at } = way;
  test.describe(name, () => {
    test.beforeEach(async ({ page }, info) => {
      info.setTimeout(150000);
      await bootPhonePtt(page, way.world);
      await quiet(page);
      await way.open(page);
      await quiet(page);
      await recordPages(page, { boards: BOARDS, named: { groups: GROUP } });
    });

    for (const s of [2, 3, 4]) {
      test(`PTT takes ${s} s for each answer: the page stays until the article shows`, async ({ page }) => {
        await setSerial(page, s * 1000);
        await jump(page);
        await shows(page, ENDS);
        expect((await pagesSeen(page)).filter(p => p !== 'loading')).toEqual([from, ENDS]);
        expect((await told(page)).filter(hint => /失敗|failed|無法|not /i.test(hint))).toEqual([]);
        if (!way.stacks) return;
        await setSerial(page, 0);
        await quiet(page);
        await androidBack(page);
        await shows(page, from);
      });
    }

    // Where PTT falls silent: on the first key, or once it shows the target's
    // board, on the code itself.
    for (const [when, hold] of [['from the start', holdPtt],
      ['on the code', page => holdFrom(page, { sent: '#[\\w-]{8}\\r' })]]) {
      test(`PTT says nothing ${when}: the page stays with a message, and a refresh brings PTT back`, async ({ page }) => {
        const left = await sees(page);
        await hold(page);
        await jump(page);
        await toldOnce(page, /失敗|無法|沒有|failed|Could not/);
        expect(await sees(page), 'the page as the reader left it').toEqual(left);
        const messages = await told(page);
        await releasePtt(page);
        await quiet(page);
        expect(await pagesSeen(page), "PTT's late answer changes nothing").toEqual([from]);
        expect(await told(page)).toEqual(messages);

        await pullPage(page);
        await expect.poll(async () => (await pttWhere(page)).surface, { message: 'PTT is back', timeout: 30000 }).toBe(at);
        await back(page);
        await quiet(page);
        expect(await pagesSeen(page)).toEqual([from]);
        await jump(page);
        await shows(page, ENDS);
      });
    }

    // Without a refresh, what the reader does on the page kept finds PTT first.
    test('PTT said nothing: the jump made again on the page kept opens the article', async ({ page }) => {
      await holdPtt(page);
      await jump(page);
      await toldOnce(page, /失敗|無法|沒有|failed|Could not/);
      await releasePtt(page);
      await quiet(page);
      await jump(page);
      await shows(page, ENDS);
      expect((await pagesSeen(page)).filter(p => p !== 'loading')).toEqual([from, ENDS]);
    });

    if (way.below) test('PTT says nothing: Back from the page kept shows the page below, and PTT follows', async ({ page }) => {
      await holdPtt(page);
      await jump(page);
      await toldOnce(page, /失敗|無法|沒有|failed|Could not/);
      await releasePtt(page);
      await quiet(page);
      await androidBack(page);
      await expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 2000 }).toBe(way.below);
      await expect.poll(async () => (await pttWhere(page)).surface, { message: 'PTT follows', timeout: 30000 }).toBe(way.under);
      await expect(page.locator(MAIN)).toHaveCount(1);
    });
  });
}
