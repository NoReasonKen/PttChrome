// Back after a move to another article of the same thread (the drawer's buttons)
// or to the article above or below (PTT's `b` and `f`), from an article opened by
// its code (#587): the page the code was tapped in shows at once, and the next
// Back the page below it, whatever board the article is on and however the move
// reached its target. With no later article in the thread the article stays, with
// a message, and PTT is brought back to it by its code when the reader asks for
// something (one opened from the list goes back to it: mobile_thread_jump). An article opened by its code never shows the next-article card.
// The controlled PTT is helpers/phone_ptt.js.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  MAIN, bootPhonePtt, reconnectPhonePtt, quiet, articleListQuiet, cardWith, tapAt, tapCardPart, androidBack, holdPtt, releasePtt, holdFrom, heldAnswers
} = require('../helpers/phone_ptt');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { recordPages, pagesSeen, told: toldAll, pullPage } = require('../helpers/page_journey');

const label = (page, key) => page.evaluate(k => window.__i18n(k), key);

// A: opened from the list of Plain, with the codes of the articles of Plain's
// thread and of Other's. Far's thread spans more records than PTT scans (500).
const A = 57;
const lunch = { 40: '[問題] Lunch', 44: 'Re: [問題] Lunch', 48: 'Re: [問題] Lunch', 52: 'Re: [問題] Lunch' };
const trip = { 5: '[問題] Trip', 8: 'Re: [問題] Trip', 12: 'Re: [問題] Trip' };
const far = { 10: '[問題] Far', 640: 'Re: [問題] Far' };
const world = (more = {}) => ({
  home: { favorites: ['Plain', 'Other', 'Far'] },
  boards: {
    Plain: { size: 60, titles: lunch, comments: { [A]: ['see {aid:44}', 'see {aid:5@Other}', 'see {aid:10@Far}', 'see {aid:12@Other}'], 48: ['see {aid:5@Other}'] }, ...more.Plain },
    Other: { size: 60, titles: trip, comments: {}, ...more.Other },
    Far: { size: 650, titles: far }
  }
});
const CODE = { plain: 0, other: 1, far: 2, last: 3 };
const LIST = 'list Plain';
const at = (board, id) => `article ${board} ${id}`;
const FROM = at('Plain', A);

const shows = (page, name, timeout = 20000) => expect.poll(async () => (await pagesSeen(page)).at(-1), { timeout }).toBe(name);
// The messages, those that only name the article a jump is on its way to aside.
const told = async page => (await toldAll(page)).filter(hint => !/#[\w-]{8}/.test(hint));
const pages = async page => (await pagesSeen(page)).filter(p => p !== 'loading');
// On top, a layer included.
const sees = (page, id) => expect.poll(() => page.evaluate(() => window.__pageSees()), { timeout: 20000 }).toContain(`Body of article ${id} by`);
const bodyShows = (page, id) => expect(page.locator(MAIN)).toContainText(`Body of article ${id} by`, { timeout: 20000 });

async function openA(page, more) {
  await bootPhonePtt(page, world(more));
  await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
  await articleListQuiet(page);
  await tapCardPart(page, cardWith(page, `Plain topic ${A}`), '.listCardTitleText');
  await bodyShows(page, A);
  await quiet(page);
  await recordPages(page, { boards: ['Plain', 'Other'] });
}
async function tapCode(page, index, name) {
  await tapAt(page, page.locator(`${MAIN} a.aidLink`).nth(index));
  await shows(page, name);
  await quiet(page);
}
// The drawer's same-thread button: '[', ']' or '='.
async function move(page, key, name) {
  await revealArticleDrawer(page);
  await page.locator(`[data-article-shortcut="${key}"]`).tap();
  if (name) await shows(page, name);
  await quiet(page);
}
// Back (the system's, or `back`) with PTT not answering: the page that shows,
// and nothing before it.
async function backTo(page, name, back = androidBack) {
  const seen = (await pagesSeen(page)).length;
  await holdPtt(page);
  await back(page);
  await shows(page, name, 2000);
  expect((await pagesSeen(page)).slice(seen), 'the page below shows at once').toEqual([name]);
  await releasePtt(page);
  await quiet(page);
  expect((await pagesSeen(page)).slice(seen), 'and stays as PTT follows').toEqual([name]);
}
const pttReads = page => page.evaluate(() => {
  const { surface, board, open } = window.__phonePtt.state;
  return surface === 'article' ? `article ${board.name} ${open.id}` : surface;
});
const card = page => page.locator('#nextArticleCard');
// The return button, to the article a code was tapped in.
const returnButton = page => page.locator('#aidBackButton');
const tapReturn = page => returnButton(page).tap();
// Whenever the button goes or comes from now on: [] while it stays as it is.
async function watchReturn(page) {
  await page.evaluate(() => {
    const shown = () => !!document.getElementById('aidBackButton');
    const seen = window.__returnSeen = [];
    let last = shown();
    new MutationObserver(() => {
      if (shown() === last) return;
      seen.push(last = !last);
    }).observe(document.body, { childList: true, subtree: true });
  });
}
const returnSeen = page => page.evaluate(() => window.__returnSeen);
const openRow = async (page, id) => {
  await tapCardPart(page, cardWith(page, `Plain topic ${id}`), '.listCardTitleText');
  await shows(page, at('Plain', id));
};

const ROUTES = {
  'the next article of the thread, on the same board': { code: 'plain', from: at('Plain', 44), moves: [[']', at('Plain', 48)]] },
  'the next article of the thread, on another board': { code: 'other', from: at('Other', 5), moves: [[']', at('Other', 8)]] },
  'the previous one': { code: 'last', from: at('Other', 12), moves: [['[', at('Other', 8)]] },
  'the first one': { code: 'last', from: at('Other', 12), moves: [['=', at('Other', 5)]] },
  'several moves': { code: 'other', from: at('Other', 5), moves: [[']', at('Other', 8)], [']', at('Other', 12)], ['[', at('Other', 8)]] },
  'a far one': { code: 'far', from: at('Far', 10), moves: [[']', at('Far', 640)]] }
};
for (const [name, { code, from, moves }] of Object.entries(ROUTES)) {
  test(`an article opened by its code, then ${name}: Back shows the article the code was tapped in, then the list`, async ({ page }) => {
    await openA(page);
    await tapCode(page, CODE[code], from);
    for (const [key, to] of moves) await move(page, key, to);
    expect(await pages(page), 'nothing else shows on the way').toEqual([FROM, from, ...moves.map(([, to]) => to)]);
    await backTo(page, FROM);
    await expect.poll(() => pttReads(page)).toBe(FROM);
    await backTo(page, LIST);
    await articleListQuiet(page);
    // A row of the list opens that row's article.
    await openRow(page, A + 1);
    expect(await told(page)).toEqual([]);
  });
}

for (const [key, to] of [['f', 6], ['b', 4]]) {
  test(`PTT's own ${key} from an article opened by its code: Back shows the article the code was tapped in`, async ({ page }) => {
    await openA(page);
    await tapCode(page, CODE.other, at('Other', 5));
    await ptt.sendKey(page, key);
    await shows(page, at('Other', to));
    await quiet(page);
    await backTo(page, FROM);
    await backTo(page, LIST);
  });
}

test('codes and moves mixed: each Back shows the page below', async ({ page }) => {
  await openA(page);
  await tapCode(page, CODE.plain, at('Plain', 44));
  await move(page, ']', at('Plain', 48));
  await tapCode(page, 0, at('Other', 5));
  await move(page, ']', at('Other', 8));
  await backTo(page, at('Plain', 48));
  await backTo(page, FROM);
  await backTo(page, LIST);
  expect(await told(page)).toEqual([]);
});

test.describe('nothing later in the thread', () => {
  const noLater = page => label(page, 'threadJump_noLater');
  const told1 = async (page, text) => expect.poll(() => told(page)).toEqual([text]);

  test('the article opened by its code stays, with a message, and works on: scroll, another move, Back', async ({ page }) => {
    await openA(page);
    await tapCode(page, CODE.last, at('Other', 12));
    await move(page, ']');
    await told1(page, await noLater(page));
    expect(await pages(page)).toEqual([FROM, at('Other', 12)]);
    // Another move: PTT is brought back to the article first.
    await move(page, '[', at('Other', 8));
    expect(await pages(page)).toEqual([FROM, at('Other', 12), at('Other', 8)]);
    await backTo(page, FROM);
    await backTo(page, LIST);
  });

  test('Back from it shows the article the code was tapped in, then the list', async ({ page }) => {
    await openA(page);
    await tapCode(page, CODE.last, at('Other', 12));
    await move(page, ']');
    await told1(page, await noLater(page));
    await backTo(page, FROM);
    await expect.poll(() => pttReads(page)).toBe(FROM);
    await backTo(page, LIST);
    await articleListQuiet(page);
    await openRow(page, A + 1);
  });

  test('an article of several pages, whose code it has not shown: PTT is asked, and a refresh brings it back', async ({ page }) => {
    await openA(page, { Other: { long: { 12: 400 } } });
    await tapCode(page, CODE.other, at('Other', 5));
    // Its first page names no code.
    await move(page, ']', at('Other', 8));
    await revealArticleDrawer(page);
    await page.locator('[data-article-shortcut="]"]').tap();
    await sees(page, 12);
    await quiet(page);
    await move(page, ']');
    await told1(page, await noLater(page));
    await expect.poll(() => pttReads(page)).toBe('articleList');
    await pullPage(page);
    await expect.poll(() => pttReads(page), { timeout: 20000 }).toBe(at('Other', 12));
    await quiet(page);
    // The refresh's own two notices, and no failure among them.
    await expect.poll(async () => (await told(page)).slice(1)).toEqual(['重新整理中…', '已重新整理']);
    await backTo(page, FROM);
  });
});

test('the article the code was tapped in is deleted meanwhile: it stays shown and the reader is told; Back shows the list', async ({ page }) => {
  await openA(page);
  await tapCode(page, CODE.other, at('Other', 5));
  await move(page, ']', at('Other', 8));
  await page.evaluate(id => {
    const board = window.__phonePtt.boardOf('Plain');
    board.articles = board.articles.filter(a => a.id !== id);
  }, A);
  await androidBack(page);
  await shows(page, FROM, 2000);
  await expect.poll(async () => (await toldAll(page)).at(-1), { timeout: 20000 }).toMatch(/^找不到原文章/);
  await quiet(page);
  expect((await pages(page)).at(-1)).toBe(FROM);
  await androidBack(page);
  await shows(page, LIST);
});

test.describe('the connection is lost', () => {
  // The article moved to, and one whose code is not known yet.
  for (const [name, more] of [['', {}], [', its code not known', { Other: { long: { 8: 400 } } }]]) {
    test(`on the article moved to${name}: it stays, and Back shows the pages below`, async ({ page }) => {
      await openA(page, more);
      await tapCode(page, CODE.other, at('Other', 5));
      await revealArticleDrawer(page);
      await page.locator('[data-article-shortcut="]"]').tap();
      await sees(page, 8);
      await reconnectPhonePtt(page);
      await quiet(page);
      await sees(page, 8);
      if (name) {
        const reopen = await label(page, 'stack_pttNotFollowingReopen');
        await expect.poll(() => told(page)).toEqual([reopen]);
        await pullPage(page);
        await expect.poll(() => told(page)).toEqual([reopen, reopen]);
      } else expect(await told(page)).toEqual([]);
      await androidBack(page);
      await shows(page, FROM, 3000);
      await quiet(page);
      await expect.poll(() => pttReads(page), { timeout: 20000 }).toBe(FROM);
      await androidBack(page);
      await shows(page, LIST, 3000);
    });
  }

  test('on an article opened from its list, its code not known: it stays, and Back shows the list, then the home dashboard', async ({ page }) => {
    await bootPhonePtt(page, world({ Plain: { long: { [A]: 400 } } }));
    await tapAt(page, page.locator('#homeDashboard [data-home-board="Plain"]'));
    await articleListQuiet(page);
    await tapCardPart(page, cardWith(page, `Plain topic ${A}`), '.listCardTitleText');
    await bodyShows(page, A);
    await recordPages(page, { boards: ['Plain', 'Other'] });
    await reconnectPhonePtt(page);
    await quiet(page);
    await sees(page, A);
    await expect.poll(() => told(page)).toEqual([await label(page, 'stack_pttNotFollowingReopen')]);
    // PTT is on its main menu: the dashboard waits for the reader.
    expect(await page.evaluate(() => window.__app.homeDashboard.state.visible)).toBe(false);
    await androidBack(page);
    await shows(page, LIST, 3000);
    await articleListQuiet(page);
    await androidBack(page);
    await expect(page.locator('#homeDashboard [data-home-board="Plain"]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__app.homeDashboard.state.visible)).toBe(true);
  });
});

// The button shows on every article whose Back leads to the one a code was tapped
// in, whether PTT is on it or not, and a tap is that Back.
test.describe('the return button', () => {
  const noLater = page => label(page, 'threadJump_noLater');
  async function nothingLater(page) {
    await openA(page);
    await tapCode(page, CODE.last, at('Other', 12));
    await expect(returnButton(page)).toBeVisible();
    await watchReturn(page);
    await move(page, ']');
    await expect.poll(() => told(page)).toEqual([await noLater(page)]);
  }

  test('stays with nothing later in the thread; a tap shows the article the code was tapped in at once, without the button', async ({ page }) => {
    await nothingLater(page);
    await expect(returnButton(page)).toBeVisible();
    expect(await returnSeen(page), 'it never went').toEqual([]);
    await backTo(page, FROM, tapReturn);
    await expect(returnButton(page)).toBeHidden();
    expect(await returnSeen(page)).toEqual([false]);
    await expect.poll(() => pttReads(page)).toBe(FROM);
    await backTo(page, LIST);
  });

  test('stays while a refresh brings PTT back to the article, and after', async ({ page }) => {
    await nothingLater(page);
    await holdPtt(page);
    await pullPage(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await expect(returnButton(page)).toBeVisible();
    await releasePtt(page);
    await expect.poll(() => pttReads(page), { timeout: 20000 }).toBe(at('Other', 12));
    await quiet(page);
    await expect(returnButton(page)).toBeVisible();
    await backTo(page, FROM, tapReturn);
  });

  test('a tap while a refresh brings PTT back shows the article the code was tapped in at once', async ({ page }) => {
    await nothingLater(page);
    await holdPtt(page);
    await pullPage(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await tapReturn(page);
    await shows(page, FROM, 2000);
    await expect(returnButton(page)).toBeHidden();
    await releasePtt(page);
    await quiet(page);
    await shows(page, FROM);
    await expect(returnButton(page)).toBeHidden();
    await backTo(page, LIST);
  });

  test('stays after a far move PTT stopped answering', async ({ page }) => {
    await openA(page);
    await tapCode(page, CODE.far, at('Far', 10));
    await watchReturn(page);
    await holdFrom(page, { sent: 'S' });
    await move(page, ']');
    const failed = await label(page, 'threadJump_failed');
    await expect.poll(() => told(page), { timeout: 30000 }).toEqual([failed]);
    await expect(returnButton(page)).toBeVisible();
    await tapReturn(page);
    await shows(page, FROM, 2000);
    await expect(returnButton(page)).toBeHidden();
    expect(await returnSeen(page)).toEqual([false]);
    await releasePtt(page);
  });

  test('stays over a lost connection, and leads back while it is down', async ({ page }) => {
    await openA(page);
    await tapCode(page, CODE.other, at('Other', 5));
    await move(page, ']', at('Other', 8));
    await reconnectPhonePtt(page, () => expect(returnButton(page)).toBeVisible());
    await quiet(page);
    await sees(page, 8);
    await expect(returnButton(page)).toBeVisible();
    await page.evaluate(() => window.__stubWS.close());
    await page.locator('#reactAlert .mantine-Alert-closeButton').tap();
    await expect(page.locator('#reactAlert .PageTopAlert')).toHaveCount(0);
    await tapReturn(page);
    await shows(page, FROM, 2000);
    await expect(returnButton(page)).toBeHidden();
  });

  test('two taps follow two codes, with PTT answering neither yet', async ({ page }) => {
    await openA(page);
    await tapCode(page, CODE.plain, at('Plain', 44));
    await move(page, ']', at('Plain', 48));
    await tapCode(page, 0, at('Other', 5));
    await holdPtt(page);
    await tapReturn(page);
    await shows(page, at('Plain', 48), 2000);
    await expect(returnButton(page), 'the article shown came from a code too').toBeVisible();
    await tapReturn(page);
    await shows(page, FROM, 2000);
    await expect(returnButton(page)).toBeHidden();
    await releasePtt(page);
    await quiet(page);
    await expect.poll(() => pttReads(page), { timeout: 20000 }).toBe(FROM);
    await backTo(page, LIST);
  });
});

test('no next-article card on an article opened by its code, nor on those moved to, also with easy reading turned off and on; the article below keeps its own', async ({ page }) => {
  await openA(page);
  await expect(card(page)).toContainText(`Plain topic ${A + 1}`);
  for (const [code, name, next] of [['plain', at('Plain', 44), at('Plain', 48)], ['other', at('Other', 5), at('Other', 8)]]) {
    await tapCode(page, CODE[code], name);
    await expect(card(page)).toBeHidden();
    await move(page, ']', next);
    await expect(card(page)).toBeHidden();
    await backTo(page, FROM);
    await expect(card(page)).toContainText(`Plain topic ${A + 1}`);
  }
  await tapCode(page, CODE.plain, at('Plain', 44));
  await ptt.applyPrefs(page, { enableEasyReading: false });
  await quiet(page);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await quiet(page);
  await bodyShows(page, 44);
  await expect(card(page)).toBeHidden();
});
