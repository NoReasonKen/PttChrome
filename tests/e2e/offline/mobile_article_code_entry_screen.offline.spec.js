// Following an article code to a board that shows its entry screen (#544).
//
// The article has no 「※ 文章網址」 line, so the app first asks PTT for its code
// (`Q`, bbs.c#view_postinfo's box) and sends the key that closes the box in the
// same send as `s<board>`. The target board then answers with its 進板畫面
// (bbs.c#Read, with or without a pause bar) or its poll question before its
// article list. The reader opens the article the code names, and Back returns
// to the article left, then to the search results it was opened from.
//
// PTT is the controlled PTT of helpers/phone_ptt.js; no live PTT.
const { test, expect } = require('@playwright/test');
const {
  MAIN, bootPhonePtt, cardWith, tapCardPart, tapAt, androidBack, listRests, quiet, readerSees, pageSees, appBar,
  pttWhere, pttPolls, sentSince, topRow
} = require('../helpers/phone_ptt');
const { waitForSheetSettled, waitRectStable } = require('../helpers/layout');

const BOARD = 'Topics';
const TARGET = 'Other';
const A = 24;
const T = 12;
const title = (board, id) => `${board} topic ${id}`;
const body = id => `Body of article ${id} by`;
const UNTIL = { timeout: 15000 };

// PTT as this spec needs it on top of the controlled PTT, applied to what it
// sends: the article left has no 「※ 文章網址」 line, its `Q` box is framed with
// its price row, and a footerless 進板畫面 has no pause bar.
async function shapePtt(page, { footerless }) {
  await page.evaluate(({ footerless }) => {
    const app = window.__app;
    const big5 = text => [...text].map(ch => {
      const c = ch.charCodeAt(0);
      return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
    }).join('');
    const onData = app.onData.bind(app);
    app.onData = data => {
      const s = window.__phonePtt.state;
      // The article's own address line is on its row 7.
      data = data.replace(/(\x1b\[7;1H)[^\x1b]*https:[^\x1b]*/g, '$1');
      if (s.surface === 'article' && s.info) {
        data = big5('\x1b[12;1H┌─────────────────────────────────────┐' +
          '\x1b[15;1H│ 這一篇文章值 0 Ptt幣' +
          '\x1b[16;1H└──────────────────────── [再按 Q 切換價格列表]  ─┘') + data;
      }
      if (footerless && s.surface === 'note')
        data = data.replace(new RegExp(`(\\x1b\\[${app.buf.rows};1H) [^\\x1b]+`, 'g'), '$1');
      onData(data);
    };
  }, { footerless });
}

// Search results on the board's article list, an article of them open, its
// comment naming article T of TARGET by its code.
async function openArticleWithCode(page, { notes = [], polls = [], footerless = false } = {}) {
  await bootPhonePtt(page, { board: BOARD, boardSize: 30, notes, polls, latency: 30 });
  await page.evaluate(({ board, target, a, t }) => {
    const ptt = window.__phonePtt;
    const to = ptt.boardOf(target);
    ptt.boardOf(board).comments[a] = [`推 bob: 原文在這 #${ptt.aidOf(to, to.articles[t - 1])} (${target})`];
  }, { board: BOARD, target: TARGET, a: A, t: T });
  await shapePtt(page, { footerless });

  await tapAt(page, page.locator('#mobileToolbar [data-key="__search"]'));
  const sheet = page.locator('[data-sheet="search"]');
  await waitForSheetSettled(page, 'search');
  await sheet.locator('.searchKindItem:has(input[value="title"]) label').tap();
  await sheet.locator('input[name="searchKeyword"]').fill('topic 2');
  await sheet.getByRole('button', { name: await page.evaluate(() => window.__i18n('searchModal_confirm')), exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes(title(BOARD, A))), UNTIL).toBe(true);
  await listRests(page);
  const results = { ...await readerSees(page), top: await topRow(page) };

  await tapCardPart(page, cardWith(page, title(BOARD, A)), '.listCardTitleText');
  await expect.poll(() => pageSees(page), UNTIL).toContain(body(A));
  await quiet(page);
  await expect(page.locator(`${MAIN} a.aidLink`)).toHaveCount(1);

  // Every error notice and every frame of PTT's own screen from now on.
  await page.evaluate(() => {
    window.__errorsSeen = [];
    new MutationObserver(() => {
      const el = document.querySelector('.ListHint');
      if (el && el.dataset.level === 'error' && el.style.opacity === '1' && !window.__errorsSeen.includes(el.textContent))
        window.__errorsSeen.push(el.textContent);
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    window.__nativeGridGuard.loggedIn = true;
    window.__nativeGridGuard.reset();
  });
  return results;
}

// `refused` is the text every error notice must lack; a second tap may be told
// that the first still waits for PTT.
async function targetOpened(page, from, { refused = '' } = {}) {
  await expect.poll(() => pageSees(page), UNTIL).toContain(body(T));
  await quiet(page);
  expect((await appBar(page)).title, 'the App Bar names the article the code names').toContain(title(TARGET, T));
  expect(await pttWhere(page)).toMatchObject({ surface: 'article', board: TARGET });
  const sent = await sentSince(page, from);
  expect(sent.filter(k => k === 'Q'), 'the article had no address line, so PTT was asked for its code').toHaveLength(1);
  expect(sent.filter(k => k.includes(`s${TARGET}\r`)), 'one board jump').toHaveLength(1);
  const errors = await page.evaluate(() => window.__errorsSeen);
  expect(errors.filter(text => text.includes(refused)), 'no failure message').toEqual([]);
  expect(await page.evaluate(() => window.__nativeGridGuard.hits), "PTT's grid never showed").toEqual([]);
}

const topics = rows => rows.map(r => /topic (\d+)/.exec(r)?.[1]);

async function backTwice(page, results) {
  await androidBack(page);
  await expect.poll(() => pageSees(page), UNTIL).toContain(body(A));
  await quiet(page);
  expect((await appBar(page)).title, 'Back shows the article left').toContain(title(BOARD, A));
  await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id), UNTIL).toBe(A);
  await androidBack(page);
  // By number and title: the article read since loses its unread mark.
  await expect.poll(async () => topics((await readerSees(page)).rows), UNTIL).toEqual(topics(results.rows));
  await quiet(page);
  expect(await topRow(page), 'the results at the same place').toMatchObject({ num: results.top.num, offset: results.top.offset });
  expect((await page.evaluate(() => window.__errorsSeen)).filter(text => text.includes('失敗')),
    'no failure message on the way back').toEqual([]);
}

const code = page => page.locator(`${MAIN} a.aidLink`);
const sentCount = page => page.evaluate(() => window.__phonePtt.state.sent.length);

for (const [what, world] of Object.entries({
  'a 進板畫面 with a pause bar': { notes: [TARGET] },
  'a footerless 進板畫面': { notes: [TARGET], footerless: true },
  'the poll question': { polls: [TARGET] },
  'no entry screen': {}
})) {
  test(`a code on a board with ${what} opens its article; Back returns to the article, then to the results`, async ({ page }) => {
    const results = await openArticleWithCode(page, world);
    const from = await sentCount(page);
    await tapAt(page, code(page));
    await targetOpened(page, from);
    if (world.polls) {
      expect((await pttPolls(page)).answers, 'PTT took 晚點再說').toEqual([{ board: TARGET, answer: '' }]);
    }
    await backTwice(page, results);
  });
}

test('the code tapped twice quickly opens its article once', async ({ page }) => {
  const results = await openArticleWithCode(page, { notes: [TARGET] });
  const from = await sentCount(page);
  const box = await waitRectStable(page, `${MAIN} a.aidLink`, { fullRect: true });
  await page.touchscreen.tap(box.left + box.width / 2, box.top + box.height / 2);
  await page.touchscreen.tap(box.left + box.width / 2, box.top + box.height / 2);
  await targetOpened(page, from, { refused: '失敗' });
  await backTwice(page, results);
});
