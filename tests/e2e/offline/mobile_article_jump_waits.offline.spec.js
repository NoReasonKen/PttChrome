// Leaving an article for another over a slow PTT (#446, #495), with the app's
// limits as they are: an article's code tapped in it, and the next article
// pulled in at its end. PTT needing 2, 3 or 4 s for each answer is not a
// failure. Only a PTT that says nothing for 4.5 s ends the wait: the article
// stays with a message, PTT's late answer changes nothing, a refresh brings PTT
// back to that article, and Back leads to the list it was opened from.
// PTT's own screens never show (helpers/native_grid_guard.js).
const { test, expect } = require('@playwright/test');
const {
  MAIN, bootPhonePtt, quiet, articleListQuiet, cardWith, tapAt, tapCardPart, androidBack,
  setSerial, holdPtt, holdFrom, releasePtt, pttWhere
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { readingRect } = require('../helpers/layout');
const { recordPages, pagesSeen, told, toldOnce, pullPage } = require('../helpers/page_journey');

const WORLD = {
  home: { favorites: ['Plain', 'Other'] },
  boards: { Plain: { size: 60, comments: { 57: ['推 bob: {aid:58}'] } }, Other: { size: 60 } }
};
const A = 57;
const LIST = 'list Plain';
const FROM = `article Plain ${A}`;
const FAILED = /失敗|無法|沒有回應|failed|Could not|did not/;

const writeCode = (page, named) => page.evaluate(([id, named]) => {
  const { boardOf, aidOf } = window.__phonePtt;
  boardOf('Plain').comments[id] = [`推 bob: #${aidOf(boardOf('Other'), boardOf('Other').articles[4])}${named}`];
}, [A, named]);
const openArticle = async (page, comment, world = WORLD) => {
  await bootPhonePtt(page, world);
  await quiet(page);
  // The code of article 5 of another board, in the same comment, with
  // `comment` after it.
  if (comment != null) await writeCode(page, comment);
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
  await articleListQuiet(page);
  await tapCardPart(page, cardWith(page, `Plain topic ${A}`), '.listCardTitleText');
  await expect(page.locator(MAIN)).toContainText(`Body of article ${A} by`, { timeout: 20000 });
  await quiet(page);
  await recordPages(page, { boards: ['Plain', 'Other'] });
};
const tapRefresh = page => tapAt(page, page.locator('#mobileToolbar [data-key="__refresh"]'));
const tapCode = page => tapAt(page, page.locator(`${MAIN} a.aidLink`));
// The article fits the screen: the finger pulls past its end at once.
const pullNext = async page => {
  const r = await readingRect(page, MAIN);
  const x = r.left + r.width / 2, y = r.top + r.height - 20;
  await touchDrag(page, { x, y }, { x, y: y - 260 });
};

const LEAVES = {
  'a code of another board tapped in an article': { open: page => openArticle(page, ' (Other)'), leave: tapCode, ends: 'article Other 5', back: FROM },
  'a code of the same board tapped in an article': { open: page => openArticle(page), leave: tapCode, ends: 'article Plain 58', back: FROM },
  'the next article': { open: page => openArticle(page), leave: pullNext, ends: 'article Plain 58', back: LIST }
};
const pttBack = page => expect.poll(() => page.evaluate(() => {
  const { surface, open } = window.__phonePtt.state;
  return surface === 'article' && open.id;
}), { message: 'PTT is back', timeout: 30000 }).toBe(A);
const shows = (page, name) => expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 90000 }).toBe(name);
const pages = async page => (await pagesSeen(page)).filter(p => p !== 'loading');

for (const [name, { open, leave, ends, back }] of Object.entries(LEAVES)) {
  test.describe(name, () => {
    test.beforeEach(async ({ page }, info) => {
      info.setTimeout(180000);
      await open(page);
    });

    for (const s of [2, 3, 4]) {
      test(`PTT takes ${s} s for each answer: the article stays until the other shows, and Back leads back`, async ({ page }) => {
        await setSerial(page, s * 1000);
        await leave(page);
        await shows(page, ends);
        expect(await pages(page)).toEqual([FROM, ends]);
        expect((await told(page)).filter(hint => FAILED.test(hint))).toEqual([]);
        await setSerial(page, 0);
        await quiet(page);
        await androidBack(page);
        await shows(page, back);
      });
    }

    for (const [when, hold] of [['from the start', holdPtt], ['once PTT is on its way', page => holdFrom(page, { surface: 'articleList' })]]) {
      test(`PTT says nothing ${when}: the article stays with a message, and a refresh brings PTT back to it`, async ({ page }) => {
        await hold(page);
        await leave(page);
        await toldOnce(page, FAILED);
        expect(await pages(page)).toEqual([FROM]);
        const messages = await told(page);
        await releasePtt(page);
        await quiet(page);
        expect(await pages(page), "PTT's late answer changes nothing").toEqual([FROM]);
        expect(await told(page)).toEqual(messages);

        await pullPage(page);
        await pttBack(page);
        await quiet(page);
        expect(await pages(page)).toEqual([FROM]);
        await leave(page);
        await shows(page, ends);
      });
    }

    test('PTT says nothing: Back from the article kept shows its list, and PTT follows', async ({ page }) => {
      await holdPtt(page);
      await leave(page);
      await toldOnce(page, FAILED);
      await releasePtt(page);
      await quiet(page);
      await androidBack(page);
      await expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout: 2000 }).toBe(LIST);
      await articleListQuiet(page);
      expect((await pttWhere(page)).surface).toBe('articleList');
      expect(await pages(page)).toEqual([FROM, LIST]);
    });

    test('Back during the wait', async ({ page }) => {
      await setSerial(page, 3000);
      await leave(page);
      await expect.poll(() => page.evaluate(() => window.__app.aidNavigation.active)).toBe(true);
      await androidBack(page);
      // The next article's open gives way to Back (#361); a jump by code still
      // finishes first (#476).
      await shows(page, name === 'the next article' ? LIST : ends);
      await setSerial(page, 0);
      await quiet(page);
      expect(await pages(page)).toEqual([FROM, name === 'the next article' ? LIST : ends]);
      expect((await told(page)).filter(hint => FAILED.test(hint))).toEqual([]);
    });
  });
}

// PTT falls silent on the way, and what it answers late is a screen that waits
// for a key (#495).
test.describe('a jump PTT left on a screen of its own', () => {
  test.beforeEach(({}, info) => info.setTimeout(180000));

  for (const [how, refresh] of [['a pull', pullPage], ['the refresh button', tapRefresh]]) test(`the other board's notes: ${how} closes them and brings PTT back to the article`, async ({ page }) => {
    await openArticle(page, ' (Other)', { ...WORLD, notes: ['Other'] });
    await holdFrom(page, { surface: 'note' });
    await tapCode(page);
    await toldOnce(page, FAILED);
    await releasePtt(page);
    await quiet(page);
    expect((await pttWhere(page)).surface).toBe('note');
    await refresh(page);
    await pttBack(page);
    await quiet(page);
    expect(await pages(page)).toEqual([FROM]);
  });

  test('its box for a code the board does not have: Back shows the list, and PTT closes the box and follows', async ({ page }) => {
    await openArticle(page, ' (Other)');
    // The article goes while the reader reads its code.
    await page.evaluate(() => window.__phonePtt.boardOf('Other').articles.splice(4, 1));
    await holdFrom(page, { surface: 'listBox' });
    await tapCode(page);
    await toldOnce(page, FAILED);
    await releasePtt(page);
    await quiet(page);
    expect((await pttWhere(page)).surface).toBe('listBox');
    await androidBack(page);
    await shows(page, LIST);
    await expect.poll(() => pttWhere(page), { message: 'PTT follows', timeout: 30000 }).toMatchObject({ surface: 'articleList', board: 'Plain' });
    await articleListQuiet(page);
    expect(await pages(page)).toEqual([FROM, LIST]);
  });

  // The box comes behind the list, while the app still waits for PTT to follow
  // the Back, or after it told the reader that PTT did not.
  for (const after of ['before', 'after']) {
    test(`its box comes once the reader is back on the list, ${after} the app says PTT did not follow: the list works again`, async ({ page }) => {
      await openArticle(page, ' (Other)');
      await page.evaluate(() => window.__phonePtt.boardOf('Other').articles.splice(4, 1));
      await holdFrom(page, { surface: 'listBox' });
      await tapCode(page);
      await toldOnce(page, FAILED);
      await androidBack(page);
      await shows(page, LIST);
      const notFollowed = async () => (await told(page)).some(hint => /did not follow/.test(hint));
      if (after === 'after') await expect.poll(notFollowed, { timeout: 30000 }).toBe(true);
      await releasePtt(page);
      const onList = async () => {
        const { surface, board } = await pttWhere(page);
        return surface === 'articleList' && board === 'Plain';
      };
      await expect.poll(async () => await onList() || await notFollowed(), { message: 'PTT follows, or the reader is told', timeout: 30000 }).toBe(true);
      if (!await onList()) await tapRefresh(page);
      await expect.poll(onList, { message: 'PTT follows', timeout: 30000 }).toBe(true);
      await articleListQuiet(page);
      expect(await pages(page)).toEqual([FROM, LIST]);
    });
  }
});

// A code that names no board: the reader names one, on PTT's own prompt.
test.describe('a code without a board tapped in an article', () => {
  test.beforeEach(async ({ page }, info) => {
    info.setTimeout(180000);
    await openArticle(page, '');
  });

  const choose = async (page, prompted = () => {}) => {
    await tapCode(page);
    await tapAt(page, page.locator('[data-aid-choice="pick"]'));
    await expect(page.locator('[data-sheet="search"]')).toBeVisible();
    await prompted();
    const input = page.locator('[data-sheet="search"] input[name="searchKeyword"]');
    await input.fill('Other');
    await input.press('Enter');
  };

  test('PTT takes 3 s for each answer: the article stays until the other shows', async ({ page }) => {
    await setSerial(page, 3000);
    await choose(page);
    await shows(page, 'article Other 5');
    expect(await pages(page)).toEqual([FROM, 'article Other 5']);
    expect((await told(page)).filter(hint => FAILED.test(hint))).toEqual([]);
  });

  const prompt = page => expect.poll(async () => (await pttWhere(page)).surface, { message: "PTT's prompt is up", timeout: 20000 }).not.toBe('article');
  const SILENT = {
    'on its prompt': { ask: async page => { await holdPtt(page); await choose(page); } },
    "on the board's name": { ask: page => choose(page, async () => { await prompt(page); await quiet(page); await holdPtt(page); }) },
    'on the code': { ask: async page => { await holdFrom(page, { sent: '#' }); await choose(page); } }
  };
  for (const [when, { ask }] of Object.entries(SILENT)) {
    test(`PTT says nothing ${when}: the article stays with a message, and a refresh brings PTT back to it`, async ({ page }) => {
      await ask(page);
      await toldOnce(page, FAILED);
      expect(await pages(page)).toEqual([FROM]);
      await releasePtt(page);
      await quiet(page);
      expect(await pages(page), "PTT's late answer changes nothing").toEqual([FROM]);
      await pullPage(page);
      await pttBack(page);
      await quiet(page);
      expect(await pages(page)).toEqual([FROM]);
    });
  }
});
