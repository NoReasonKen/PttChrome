// The page's bars during a run (docs/mobile.md): while the app keeps the
// reader's page on screen and drives PTT through a search prompt, a message
// box or another board, the App Bar stays that page's, and so does every
// entry of the bottom toolbar (greyed at most), from the jump to the notice
// and once PTT is back. Each state in between is recorded (helpers/page_bars.js),
// because PTT's screens on the way are short: a board's title row
// 「【板主:…】…看板《X》」 under a prompt once showed as a menu's title.
//
// PTT is the controlled PTT of helpers/phone_ptt.js; no live PTT. In the slow
// runs PTT's answers come one at a time, each only after the app has shown
// the one before it.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, readerSees, pageSees, homeSees, appBar, tapAt, tapCard, cardWith, pttWhere, quiet,
  holdPtt, releasePtt, androidBack, holdFrom, stopLimits, pullToRefresh, scrollToTop, scrollToEnd, swipeBack
} = require('../helpers/phone_ptt');
const { recordBars, barStates, expectBarsKept, expectBarsPassTo } = require('../helpers/page_bars');

const SIZE = 30;
const STAR = '[公告] rules';
const WORLD = {
  home: { favorites: ['Plain', 'Other'] },
  boards: { Plain: { size: SIZE, pinned: [STAR] } },
  boardSize: SIZE,
  latency: 30
};
const LIST_SLOTS = ['__search', '__post', '__refresh', '__end', '__keys', '__more'];

test.use({ viewport: { width: 411, height: 840 } });

const routeIdle = page => expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active && window.__app.commandQueue.idle), { timeout: 15000 }).toBe(true);
const hints = page => page.evaluate(() => window.__hintLog);
// The notice of a code PTT does not have: a jump on the board shown says it in
// the app's language, the others in Chinese.
const noticed = (page, code) => expect.poll(() => page.evaluate(code => {
  const texts = ['aidJump_notFound', 'aidJump_notFoundArticle'].map(k => window.__i18n(k).replace('{0}', `#${code}`));
  return window.__hintLog.some(t => t.includes(`找不到文章 #${code}`) || texts.includes(t));
}, code), { timeout: 15000 }).toBe(true);
const settled = async page => { await routeIdle(page); await quiet(page); };

async function boot(page) {
  await bootPhonePtt(page, WORLD);
  await expect.poll(async () => (await homeSees(page))?.boards).toEqual(['Plain', 'Other']);
  await page.evaluate(() => {
    window.__hintLog = [];
    const flash = window.__app.view.flashListHint.bind(window.__app.view);
    window.__app.view.flashListHint = (t, ...rest) => { window.__hintLog.push(t); return flash(t, ...rest); };
  });
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Plain topic')), { timeout: 15000 }).toBe(true);
  await settled(page);
}

// The page the jump is made from.
const FROM = {
  'the list': async page => {
    expect((await appBar(page)).title).toBe('Plain');
  },
  'an article': async page => {
    await tapCard(page, cardWith(page, `Plain topic ${SIZE}`));
    await expect.poll(() => pageSees(page), { timeout: 10000 }).toContain(`Body of article ${SIZE}`);
    await settled(page);
  },
  'a ★ article': async page => {
    await tapCard(page, cardWith(page, STAR));
    await expect.poll(async () => (await appBar(page)).title, { timeout: 10000 }).toContain(STAR);
    await settled(page);
  }
};

// The code of `board`'s article `index`, or one the board does not have.
const codeOn = (page, board, index, missing) => page.evaluate(([board, index, missing]) => {
  const p = window.__phonePtt;
  const aid = p.aidOf(p.boardOf(board), p.boardOf(board).articles[index]);
  return missing ? aid.slice(0, 7) + (aid[7] === 'A' ? 'B' : 'A') : aid;
}, [board, index, missing]);

const TYPED = {
  '#code': { on: 'Plain', text: code => `#${code}` },
  'Board #code': { on: 'Plain', text: code => `Plain #${code}` },
  'another board\'s #code': { on: 'Other', text: code => `Other #${code}` }
};

async function jumpByCode(page, text) {
  await recordBars(page);
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__aidJump"]').tap();
  const input = page.locator('input[name="aidCode"]');
  await input.fill(text);
  await input.press('Enter');
}

// PTT's answers wait for the test, however slow the machine: the app's own
// limits wait with them.
async function holdPttUnlimited(page) {
  await stopLimits(page);
  await holdPtt(page);
}

// PTT answers one send at a time, once the screen before it has been taken in.
async function answerOneByOne(page) {
  await expect.poll(async () => {
    const state = await page.evaluate(() => ({
      held: window.__phonePtt.state.held.length,
      idle: !window.__app.aidNavigation.active && window.__app.commandQueue.idle && !window.__app.navigationStack.handingOff
    }));
    if (state.held) await releasePtt(page, { thenHold: true });
    return state.idle && !state.held;
  }, { timeout: 30000, intervals: [120] }).toBe(true);
  await releasePtt(page);
}

for (const slow of [false, true]) {
  const pace = slow ? ', PTT answering one screen at a time' : '';
  for (const from of Object.keys(FROM)) {
    for (const [typed, { on, text }] of Object.entries(TYPED)) {
      test(`${typed} of a missing article from ${from}: the page keeps its bars to the notice and after${pace}`, async ({ page }) => {
        await boot(page);
        await FROM[from](page);
        const code = await codeOn(page, on, 6, true);
        if (slow) await holdPttUnlimited(page);
        await jumpByCode(page, text(code));
        if (slow) await answerOneByOne(page);
        await noticed(page, code);
        await settled(page);
        const states = await expectBarsKept(page, `${typed} from ${from}`);
        expect(states[0].slots).toHaveLength(6);
        expect(states[0].slots, 'every slot of the page has its entry').not.toContain(null);
        // The run is over: the bars work again.
        expect(states.at(-1).off, 'no entry stays greyed').toEqual(states[0].off);
        await expect.poll(async () => (await pttWhere(page)).board).toBe('Plain');
      });
    }
  }
}

for (const from of ['the list', 'an article']) {
  for (const [typed, { on, text }] of Object.entries(TYPED)) {
    // On its own board the list moves to the row and opens nothing (below).
    if (from === 'the list' && on === 'Plain') continue;
    test(`${typed} of an article PTT has, from ${from}: the page left keeps its title until the article shows its own`, async ({ page }) => {
      await boot(page);
      await FROM[from](page);
      const code = await codeOn(page, on, 6, false);
      await jumpByCode(page, text(code));
      await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 7');
      await settled(page);
      await expectBarsPassTo(page, `${on} topic 7`, `${typed} from ${from}`);
      // Back: the title goes straight to the page left.
      const left = from === 'the list' ? 'Plain' : `Plain topic ${SIZE}`;
      await recordBars(page);
      await androidBack(page);
      await expect.poll(async () => (await appBar(page)).title, { timeout: 15000 }).toContain(left);
      await settled(page);
      await expectBarsPassTo(page, left, 'Back from the article found');
    });
  }
}

// The jump is on the wire and the page kept: PTT holds its next answer.
async function midJump(page) {
  await boot(page);
  const code = await codeOn(page, 'Plain', 6, true);
  await holdPttUnlimited(page);
  await jumpByCode(page, `#${code}`);
  // PTT's search prompt over the list, then the wait for its answer.
  await expect.poll(async () => {
    const now = await page.evaluate(() => ({ off: window.__bars.states.at(-1).off.length, held: window.__phonePtt.state.held.length }));
    if (now.off === LIST_SLOTS.length) return true;
    if (now.held) await releasePtt(page, { thenHold: true });
    return false;
  }, { timeout: 15000, intervals: [120] }).toBe(true);
  // The sheet the code was typed in takes the taps over the toolbar until its
  // closing animation ends (#477).
  await expect(page.locator('.mobileSheet, .mantine-Drawer-overlay')).toHaveCount(0);
  return code;
}

test('an entry greyed during a jump answers a tap with the busy hint, and works once the jump is over', async ({ page }) => {
  const code = await midJump(page);
  for (const key of ['__end', '__keys']) {
    await page.evaluate(() => { window.__hintLog = []; });
    await tapAt(page, page.locator(`#mobileToolbar [data-key="${key}"]`));
    await expect.poll(() => hints(page)).toEqual([expect.stringMatching(/請稍候/)]);
  }
  await expect(page.locator('#mobileKeypad')).toHaveCount(0);
  await releasePtt(page);
  await noticed(page, code);
  await settled(page);
  await expectBarsKept(page, 'taps during the jump');
  await tapAt(page, page.locator('#mobileToolbar [data-key="__keys"]'));
  await expect(page.locator('#mobileKeypad')).toBeVisible();
});

// The reader's list survives a PTT too slow for the jump: neither PTT's own
// list nor one rebuilt at another place replaces it, also when PTT's answer
// comes late.
for (const [silent, sent] of [['from its first step', '.'], ['to the code itself', '^#']])
test(`a jump PTT does not answer in time, ${silent}, leaves the list as it was, and pull-to-refresh takes it up again`, async ({ page }) => {
  await boot(page);
  const left = (await readerSees(page)).rows;
  const code = await codeOn(page, 'Plain', 6, true);
  await holdFrom(page, { sent });
  await jumpByCode(page, `#${code}`);
  const told = await page.evaluate(code => window.__i18n('aidJump_unanswered').replace('{0}', `#${code}`), code);
  await expect.poll(() => hints(page), { timeout: 15000 }).toContain(told);
  await quiet(page);
  expect((await readerSees(page)).rows, 'the rows at their place').toEqual(left);
  await releasePtt(page);
  await quiet(page);
  expect((await readerSees(page)).rows, 'and once PTT answers late').toEqual(left);
  const states = await expectBarsKept(page, 'a jump PTT does not answer');
  expect(states.at(-1).off, 'no entry stays greyed').toEqual(states[0].off);
  expect(await page.evaluate(() => window.__nativeGridGuard.hits.length), 'PTT\'s own list never shows').toBe(0);
  await scrollToTop(page);
  await pullToRefresh(page);
  await expect.poll(() => page.evaluate(() => window.__app.listSession.state), { timeout: 15000 }).toBe('active');
  await settled(page);
  expect((await appBar(page)).title).toBe('Plain');
  await scrollToEnd(page);
  await tapCard(page, cardWith(page, `Plain topic ${SIZE}`));
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain(`Body of article ${SIZE}`);
});

// An article stays held after such a jump, and a swipe right leaves it (#455).
test('an article held after a jump PTT did not answer, swiped right: its list shows, with the list\'s own bars', async ({ page }) => {
  await boot(page);
  await FROM['an article'](page);
  const code = await codeOn(page, 'Plain', 6, true);
  await holdFrom(page, { sent: '^#' });
  await jumpByCode(page, `#${code}`);
  await expect.poll(() => page.evaluate(() => window.__app.articleHold.held), { timeout: 15000 }).toBe(true);
  await quiet(page);
  await swipeBack(page);
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes('Plain topic')), { timeout: 5000 }).toBe(true);
  await releasePtt(page);
  await settled(page);
  // PTT's late answer is its message box over the list; a pull brings PTT back.
  await scrollToTop(page);
  await pullToRefresh(page);
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'articleList', board: 'Plain' }));
  await settled(page);
  const states = await expectBarsPassTo(page, 'Plain', 'a held article swiped away');
  expect(states.at(-1).slots).toEqual(LIST_SLOTS);
  expect(states.at(-1).off, 'no entry stays greyed').toEqual([]);
});

test('an article a jump found, swiped right as soon as it shows: the article left shows, with its own bars', async ({ page }) => {
  await boot(page);
  await FROM['an article'](page);
  const code = await codeOn(page, 'Other', 6, false);
  await jumpByCode(page, `Other #${code}`);
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 7');
  await recordBars(page);
  await swipeBack(page);
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain(`Body of article ${SIZE}`);
  await expect.poll(() => pttWhere(page), { timeout: 15000 }).toEqual(expect.objectContaining({ surface: 'article', board: 'Plain' }));
  await settled(page);
  const states = await expectBarsPassTo(page, `Plain topic ${SIZE}`, 'an article a jump found swiped away');
  expect(states.at(-1).off, 'no entry stays greyed').toEqual([]);
});

test('the connection closing during a jump gives the entries back', async ({ page }) => {
  await midJump(page);
  await page.evaluate(() => window.__stubWS.close());
  await expect(page.locator('#reactAlert .mantine-Alert-closeButton')).toBeVisible();
  await expect.poll(async () => (await barStates(page)).at(-1).off, { timeout: 5000 }).not.toContain('__keys');
});

for (const typed of ['#code', 'Board #code']) {
  test(`${typed} of an article of the list shown: the list moves to its row under the same bars`, async ({ page }) => {
    await boot(page);
    await jumpByCode(page, TYPED[typed].text(await codeOn(page, 'Plain', 6, false)));
    await expect.poll(async () => (await readerSees(page)).rows.some(r => /Plain topic 7 /.test(r)), { timeout: 15000 }).toBe(true);
    await settled(page);
    await expectBarsKept(page, `${typed} on the list`);
  });
}

test('a jump by number in the list keeps the list\'s bars', async ({ page }) => {
  await boot(page);
  await recordBars(page);
  await page.keyboard.press('5');
  await expect(page.locator('[data-list-input]')).toHaveValue('5');
  await page.locator('[data-list-input]').press('Enter');
  await expect.poll(async () => (await readerSees(page)).rows.some(r => /Plain topic 5 /.test(r)), { timeout: 15000 }).toBe(true);
  await settled(page);
  const states = await expectBarsKept(page, 'a jump by number');
  expect(states[0].slots).toEqual(LIST_SLOTS);
});

// A link another app hands over (DeepLink.hashNavigationJs).
const link = (page, board, code) => page.evaluate(([board, code]) => { window.location.replace(`#${board}/${code}`); }, [board, code]);

for (const slow of [false, true]) {
  test(`a link to a missing article of the board shown keeps the list's bars${slow ? ', PTT answering one screen at a time' : ''}`, async ({ page }) => {
    await boot(page);
    const code = await codeOn(page, 'Plain', 6, true);
    if (slow) await holdPttUnlimited(page);
    await recordBars(page);
    await link(page, 'Plain', code);
    if (slow) {
      await expect.poll(() => page.evaluate(() => window.__phonePtt.state.held.length), { timeout: 15000 }).toBeGreaterThan(0);
      await answerOneByOne(page);
    }
    await noticed(page, code);
    await settled(page);
    await expectBarsKept(page, 'a link');
  });
}

test('a link to a missing article of another board: the list left keeps its title until that board\'s list shows', async ({ page }) => {
  await boot(page);
  const code = await codeOn(page, 'Other', 6, true);
  await recordBars(page);
  await link(page, 'Other', code);
  await noticed(page, code);
  await settled(page);
  await expectBarsPassTo(page, 'Other', 'a link to another board');
});

test('a link to an article of another board: the list left keeps its title until the article shows', async ({ page }) => {
  await boot(page);
  const code = await codeOn(page, 'Other', 6, false);
  await recordBars(page);
  await link(page, 'Other', code);
  await expect.poll(() => pageSees(page), { timeout: 15000 }).toContain('Body of article 7');
  await settled(page);
  await expectBarsPassTo(page, 'Other topic 7', 'a link to another board\'s article');
});
