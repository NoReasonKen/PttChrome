// Opening an article picked outside PTT's list (#361, aid_navigation.openRow):
// the next-article pull and the agent tool find the row the reader (or the
// agent) saw in PTT's list as it is now, by the row's identity, and press
// Enter only on it. PTT renumbers its lists when articles are deleted, so the
// number the row showed is only where the search starts. The card follows the
// list the reader saw, not PTT's list now: a row gone from PTT's list is
// skipped for the row after it (a few at most per pull, with a hint), and an
// article that joined the search results after the search is not offered.
// The agent gets an error for a row gone.
//
// The controlled PTT of helpers/thread_jump.js: a 1200-article board 'Test';
// deleting articles renumbers the full list, fillers becoming dave's renumber
// his author-search results.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive, THREAD } = require('../helpers/thread_jump');
const { revealArticleDrawer, beginArticleTouch } = require('../helpers/article_gestures');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { waitScreenSettled } = require('../helpers/replay');

const MAIN = '.main:not([data-stack-layer])';
const ARTICLE_GONE = 'That article is no longer in the list';
const SKIPPED = n => `Skipped ${n} post(s) no longer in PTT's list`;

const card = page => page.locator('#nextArticleCard');
const server = page => page.evaluate(() => {
  const { state } = window.__threadServer;
  return { surface: state.surface, open: state.open.title, cursor: state.cursor };
});
const sentSince = (page, from) => page.evaluate(from => window.__threadSent.slice(from), from);
const sentCount = page => page.evaluate(() => window.__threadSent.length);
// What was sent since `from`, without the list's own background reading (the
// prefetch commands: an anchor jump `N\r\f`, then PgDn/PgUp). After the
// agent's navigation ends, the list takes PTT's list back as easy reading once
// its screen has been quiet (a timer, not part of the tool call) and reads the
// rows below it; that can land inside a later step's window on a loaded machine.
const sentSinceNoPrefetch = (page, from) => page.evaluate(from =>
  window.__threadSent.filter((_, i) => i >= from && !/^prefetch/.test(window.__threadSentKinds[i] || '')), from);
const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active)).toBe(true);

// PTT deletes the articles now numbered `nums`: every article below them moves up.
const deleteArticles = (page, nums) => page.evaluate(nums => {
  const { articles } = window.__threadServer;
  for (const num of [...nums].sort((a, b) => b - a)) articles.splice(num - 1, 1);
  articles.forEach((article, i) => { article.num = i + 1; });
}, nums);

// Article 600 read to its end from the full list, the card offering 601.
async function readToCard(page) {
  await bootThreadBoard(page, { open: 600, fromList: true, nextArticle: true });
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText('[Talk] Filler 601');
  await idle(page);
}

// A swipe right across the article shown: on a held article, its hold's cover.
async function swipeRight(page) {
  const box = await page.evaluate(() => {
    const el = window.__app.articleHold.cover?.el || document.querySelector('.main:not([data-stack-layer])');
    const r = el.getBoundingClientRect();
    return { top: r.top, height: r.height };
  });
  const width = page.viewportSize().width;
  // Mid-height: clear of the App Bar and the notices at the top.
  const y = box.top + box.height / 2;
  const contact = await beginArticleTouch(page, { x: 24, y });
  await contact.move({ x: 40, y });
  await contact.move({ x: width - 12, y });
  await contact.release();
}
// Every form of Back on the phone: Android's Back through the WebView's
// history, the Android host's Back (no history entry), a Back key, and a
// swipe right.
const BACKS = {
  'Android Back': page => page.goBack(),
  'the Android host Back': page => page.evaluate(() => window.pttHostBack()),
  'a Back key': page => ptt.sendKey(page, 'ArrowLeft'),
  'a swipe right': swipeRight
};
const ANDROID_HOST = page => page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });

// Back from the article: it reveals a live layer at once (never the dark
// fallback), and PTT follows behind it.
async function backReveals(page, back = BACKS['Android Back']) {
  await page.evaluate(() => {
    window.__reveals = { layer: false, fallback: false };
    const has = (node, selector) => node.nodeType === 1 && (node.matches(selector) || !!node.querySelector(selector));
    window.__revealWatch = new MutationObserver(records => {
      if (document.querySelector('[data-stack-layer]:not([data-stack-parked])')) window.__reveals.layer = true;
      records.forEach(record => record.addedNodes.forEach(node => {
        if (has(node, '[data-article-exit-underlay][data-preview="fallback"]')) window.__reveals.fallback = true;
      }));
    });
    window.__revealWatch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-stack-parked'] });
  });
  await back(page);
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.articleGestures.stack.handingOff &&
    !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]'))).toBe(true);
  expect(await page.evaluate(() => { window.__revealWatch.disconnect(); return window.__reveals; })).toEqual({ layer: true, fallback: false });
  await idle(page);
}
const pull = page => page.evaluate(() => window.__app.screenRefresh.refresh('pull'));
const listCards = page => page.locator(`${MAIN} .listCard`);

test.describe('next-article pull', () => {
  test('the card opens the article it shows after PTT renumbered the list', async ({ page }) => {
    await readToCard(page);
    // Four articles above it are deleted: Filler 601 is number 597 now, and
    // number 601 is Filler 605.
    await deleteArticles(page, [590, 591, 592, 593]);
    await card(page).tap();
    await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Filler 601' });
    await expect.poll(() => page.locator(MAIN).innerText()).toContain('Body of article 597 by filler');
    await idle(page);
  });

  test('the card\'s article deleted meanwhile: it is skipped and the row after it opens, with a hint', async ({ page }) => {
    await readToCard(page);
    await recordHints(page);
    await deleteArticles(page, [601]);
    await card(page).tap();
    // Filler 602, the row after 601 in the list the reader saw (number 601 now).
    await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Filler 602' });
    await expect.poll(() => page.locator(MAIN).innerText()).toContain('Body of article 601 by filler');
    await expect.poll(() => recordedHints(page)).toContain(SKIPPED(1));
    await idle(page);
    expect(await recordedHints(page)).not.toContain(ARTICLE_GONE);
    expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
  });

  test('more rows gone than a pull skips: the article stays with a notice, the card offers the row after them', async ({ page }) => {
    await readToCard(page);
    await recordHints(page);
    await deleteArticles(page, [601, 602, 603, 604]);
    const from = await sentCount(page);
    await card(page).tap();
    await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
    await idle(page);
    // PTT stays on its list; no Enter was sent there.
    expect(await server(page)).toMatchObject({ surface: 'list', open: 'Re: ' + THREAD });
    expect(await sentSince(page, from)).not.toContain('\r');
    // The reader keeps article 600, held over PTT's list, the card on it.
    expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(true);
    const held = page.locator('[data-stack-layer]').filter({ hasText: 'Body of article 600 by carol' });
    await expect(held).toBeVisible();
    await expect(held.locator('#nextArticleCard')).toContainText('[Talk] Filler 605');
  });

  test('after a gone row is skipped, Back reveals the full list the reader left', async ({ page }) => {
    await readToCard(page);
    await recordHints(page);
    await deleteArticles(page, [601]);
    await card(page).tap();
    await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Filler 602' });
    await expect.poll(() => recordedHints(page)).toContain(SKIPPED(1));
    await idle(page);
    await backReveals(page);
    expect(await server(page)).toMatchObject({ surface: 'list' });
    expect(await page.evaluate(() => window.__threadServer.state.byAuthor)).toBe(null);
    await expect(listCards(page).filter({ hasText: 'Filler 601' })).toHaveCount(1);
  });

  test('past the skips, Back from the held article reveals the full list and a pull reopens the article', async ({ page }) => {
    await readToCard(page);
    await recordHints(page);
    await deleteArticles(page, [601, 602, 603, 604]);
    await card(page).tap();
    await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
    await idle(page);
    await pull(page);
    await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: 'Re: ' + THREAD });
    await expect.poll(() => page.locator(MAIN).innerText()).toContain('Body of article 600 by carol');
    await idle(page);
    expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
    await backReveals(page);
    expect(await server(page)).toMatchObject({ surface: 'list' });
    await expect(listCards(page).filter({ hasText: 'Filler 601' })).toHaveCount(1);
  });
});

// dave's 120 articles: 600, 605, …, 1195, each with a title of its own.
const DAVE = Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  return { num, author: 'dave', title: '[Talk] Dave post ' + num, date: '11/20' };
});

// Result 118 (article 1185) of dave's articles, opened from the results, the
// card offering result 119 (article 1190).
async function readResultToCard(page) {
  await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, nextArticle: true, thread: DAVE });
  await revealArticleDrawer(page);
  await page.locator('[data-article-shortcut="author"]').tap();
  await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await listActive(page);
  await ptt.sendKey(page, 'ArrowUp');
  await ptt.sendKey(page, 'ArrowUp');
  await ptt.sendKey(page, 'Enter');
  await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Dave post 1185' });
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText('[Talk] Dave post 1190');
  await idle(page);
}

test('in search results, the card opens the result it shows after PTT renumbered the results', async ({ page }) => {
  await readResultToCard(page);
  // Four fillers above become dave's: result 119 (article 1190) is result 123 now.
  await page.evaluate(() => { for (const num of [1181, 1182, 1183, 1184]) window.__threadServer.articles[num - 1].author = 'dave'; });
  const from = await sentCount(page);
  await card(page).tap();
  await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Dave post 1190' });
  await idle(page);
  // Back to the results with ←, never # (refused there) nor s (leaves them).
  const sent = (await sentSince(page, from)).join('');
  expect(sent).toContain('\x1b[D');
  expect(sent).not.toContain('#');
  expect(sent).not.toMatch(/sTest/);
  expect(await page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
});

test('in search results, an article that joined them after the search is not the next one: the card opens the row the reader saw', async ({ page }) => {
  await readResultToCard(page);
  // Filler 1187 becomes dave's: PTT's results now list it right after 1185.
  await page.evaluate(() => { window.__threadServer.articles[1187 - 1].author = 'dave'; });
  await card(page).tap();
  await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Dave post 1190' });
  await idle(page);
  // Read to its end, the card offers the row after 1190 in the results the
  // reader saw, still not PTT's newcomer.
  await expect(card(page)).toContainText('[Talk] Dave post 1195');
});

test('in search results, the card\'s article deleted meanwhile: it is skipped and the result after it opens, with a hint; Back reveals the results', async ({ page }) => {
  await readResultToCard(page);
  await recordHints(page);
  await deleteArticles(page, [1190]);
  await card(page).tap();
  await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Dave post 1195' });
  await expect.poll(() => recordedHints(page)).toContain(SKIPPED(1));
  await idle(page);
  expect(await recordedHints(page)).not.toContain(ARTICLE_GONE);
  expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
  expect(await page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await backReveals(page);
  expect(await page.evaluate(() => window.__threadServer.state)).toMatchObject({ surface: 'list', byAuthor: 'dave' });
  // The results as the reader saw them, the deleted result still shown.
  await expect(listCards(page).filter({ hasText: 'Dave post 1190' })).toHaveCount(1);
});

test('in search results, no result left after the gone ones: the article stays with a notice, Back reveals the results, a pull reopens the article', async ({ page }) => {
  await readResultToCard(page);
  await recordHints(page);
  await deleteArticles(page, [1190, 1195]);
  await card(page).tap();
  await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
  await idle(page);
  expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(true);
  expect(await page.evaluate(() => window.__threadServer.state)).toMatchObject({ surface: 'list', byAuthor: 'dave' });
  await pull(page);
  await expect.poll(() => server(page)).toMatchObject({ surface: 'article', open: '[Talk] Dave post 1185' });
  await expect.poll(() => page.locator(MAIN).innerText()).toContain('Body of article');
  await idle(page);
  expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
  expect(await page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
  await backReveals(page);
  expect(await page.evaluate(() => window.__threadServer.state)).toMatchObject({ surface: 'list', byAuthor: 'dave' });
  await expect(listCards(page).filter({ hasText: 'Dave post 1190' })).toHaveCount(1);
});

test('in search results, a held article: Back reveals the results at once', async ({ page }) => {
  await readResultToCard(page);
  await recordHints(page);
  await deleteArticles(page, [1190, 1195]);
  await card(page).tap();
  await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
  await idle(page);
  await backReveals(page);
  expect(await page.evaluate(() => window.__threadServer.state)).toMatchObject({ surface: 'list', byAuthor: 'dave' });
  await expect(listCards(page).filter({ hasText: 'Dave post 1190' })).toHaveCount(1);
});

// Every list the card reads from, through the one path (the shown list and
// aid_navigation.openRow): the full list and each search the phone's search
// sheet offers on it, run on PTT. The reader opens article 1165 from the list;
// in the results it is one of 20 (articles 1100, 1105, …, 1195), the rest of
// the board other articles. `join`: how an article comes to match the search,
// `leave`: how a result stops matching (none: it can only be deleted). PTT
// queries the results again on every screen. `=`, `[` and `]` move within a
// list (read.c thread), so they read no list of their own; `!` narrows
// results already shown and the digest shows no card (docs/next-article.md).
const RESULT_NUMS = Array.from({ length: 20 }, (_, i) => 1100 + 5 * i);
const OPEN = 1165;
const LISTS = [
  { name: 'the full list' },
  { name: 'title search results', kind: 'title', value: 'Hot', result: n => ({ title: `[Talk] Hot topic ${n}` }), join: { title: '[Talk] Hot joiner' }, leave: { title: '[Talk] Cold edited' } },
  { name: 'author search results', kind: 'author', value: 'dave', result: n => ({ author: 'dave', title: `[Talk] Dave post ${n}` }), join: { author: 'dave' } },
  { name: 'push-count search results', kind: 'push', value: '20', result: n => ({ score: 30, title: `[Talk] Popular ${n}` }), join: { score: 30 }, leave: { score: 5 } },
  { name: 'price search results', kind: 'price', value: '100', result: n => ({ price: 500, title: `[Talk] Priced ${n}` }), join: { price: 500 } },
  { name: 'marked search results', kind: 'mark', mark: 'searchModal_markM', result: n => ({ mark: 'm', title: `[Talk] Marked ${n}` }), join: { mark: 'm' }, leave: { mark: ' ' } },
  { name: 'solved search results', kind: 'mark', mark: 'searchModal_markS', result: n => ({ mark: 's', title: `[Talk] Solved ${n}` }), join: { mark: 's' }, leave: { mark: ' ' } },
  // One thread: its replies tell apart only by author and date.
  { name: 'same-title results', kind: 'sameTitle', result: n => ({ author: 'r' + n, title: (n === 1100 ? '' : 'Re: ') + '[Talk] Same topic' }), join: { title: 'Re: [Talk] Same topic' }, leave: { title: 'Re: [Talk] Other topic' } },
  { name: 'thread-starter results', kind: 'newPost', fillerTitle: 'Re: [Talk] Filler {num}', result: n => ({ title: `[Talk] Topic ${n}` }), join: { title: '[Talk] Joiner topic' }, leave: { title: 'Re: [Talk] Replied' } }
];
const resultArticles = list => list.kind ? RESULT_NUMS.map(num => ({ num, author: 'poster', date: '11/20', ...list.result(num) })) : [];
// The row `k` after the opened one in the list the reader saw: its first
// number, title and author.
const seen = (list, k) => {
  if (!list.kind) return { num: OPEN + k, title: `[Talk] Filler ${OPEN + k}`, author: 'filler' };
  const num = OPEN + 5 * k;
  return resultArticles(list).find(a => a.num === num);
};
const opened = page => page.evaluate(() => {
  const { state } = window.__threadServer;
  return { surface: state.surface, title: state.open.title, author: state.open.author };
});
// Which list PTT keeps, whatever screen it shows.
const pttList = page => page.evaluate(() => {
  const { state } = window.__threadServer;
  return state.filter != null || state.byAuthor != null || state.preds.length ? 'results' : 'full';
});
// A reply's card may show its title without `Re: `.
const shownTitle = row => row.title.replace(/^Re: /, '');
const rowCard = (page, row) => listCards(page).filter({ hasText: shownTitle(row) }).filter({ hasText: row.author });
// PTT changes the articles first numbered `num`: `set` changes an article,
// none deletes it, the articles below moving up.
const changeArticles = (page, edits) => page.evaluate(edits => {
  const { articles } = window.__threadServer;
  const picked = edits.map(({ num, set }) => ({ article: articles[num - 1], set }));
  for (const { article, set } of picked) if (set) Object.assign(article, set);
  const gone = new Set(picked.filter(p => !p.set).map(p => p.article));
  const kept = articles.filter(a => !gone.has(a));
  articles.length = 0;
  articles.push(...kept);
  articles.forEach((article, i) => { article.num = i + 1; });
}, edits);
// The row the reader saw `k` rows after the opened one is no longer in
// PTT's list: it left the results, or was deleted.
const goneEdits = (list, ks) => ks.map(k => ({ num: seen(list, k).num, set: list.leave }));

async function searchFromSheet(page, list) {
  const sheet = page.locator('[data-sheet="search"]');
  await page.locator('[data-key="__search"]').tap();
  await expect(sheet).toBeVisible();
  await sheet.locator(`.searchKindItem:has(input[value="${list.kind}"]) label`).tap();
  if (list.mark) await sheet.locator('label', { hasText: await page.evaluate(key => window.__i18n(key), list.mark) }).tap();
  if (list.value) await sheet.locator('input[name="searchKeyword"]').fill(list.value);
  await sheet.getByRole('button', { name: await page.evaluate(() => window.__i18n('searchModal_confirm')) }).tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => pttList(page)).toBe('results');
  await listActive(page);
}

// Article 1165 opened from `list` and read to its end, the card offering the
// row after it.
// `longTitle`: the board's title row never shows its name.
async function readListToCard(page, list, { longTitle = false } = {}) {
  await bootThreadBoard(page, { open: OPEN, fromList: true, stayOnList: !!list.kind, nextArticle: true, thread: resultArticles(list), fillerTitle: list.fillerTitle, longTitle });
  if (list.kind) {
    await searchFromSheet(page, list);
    await rowCard(page, seen(list, 0)).tap();
  }
  const row = seen(list, 0);
  await expect.poll(() => opened(page)).toEqual({ surface: 'article', title: row.title, author: row.author });
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(shownTitle(seen(list, 1)));
  await idle(page);
  await recordHints(page);
}

const expectOpened = (page, row) => expect.poll(() => opened(page)).toEqual({ surface: 'article', title: row.title, author: row.author });

// Back reveals the list the reader left, as they saw it (the gone row still
// in it), and PTT is on that list.
async function backRevealsSeen(page, list, back) {
  await backReveals(page, back);
  expect(await server(page)).toMatchObject({ surface: 'list' });
  expect(await pttList(page)).toBe(list.kind ? 'results' : 'full');
  await expect(rowCard(page, seen(list, 1))).toHaveCount(1);
  expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
}

for (const list of LISTS) {
  test.describe(`next-article pull from ${list.name}`, () => {
    test('the card opens the row the reader saw next after PTT changed the list', async ({ page }) => {
      await readListToCard(page, list);
      // Above: one deleted, one more left the results (or deleted), so PTT
      // renumbers the rest; between: an article joined the results.
      await changeArticles(page, list.kind
        ? [{ num: 1100 }, { num: 1105, set: list.leave }, { num: 1167, set: list.join }]
        : [{ num: 1100 }, { num: 1101 }]);
      await card(page).tap();
      await expectOpened(page, seen(list, 1));
      await idle(page);
      expect(await recordedHints(page)).not.toContain(SKIPPED(1));
      expect(await pttList(page)).toBe(list.kind ? 'results' : 'full');
      // Its card offers the row after it in the list the reader saw.
      await expect(card(page)).toContainText(shownTitle(seen(list, 2)));
    });

    test('one row gone: it is skipped with a hint, and Back reveals the list as seen', async ({ page }) => {
      await readListToCard(page, list);
      await changeArticles(page, goneEdits(list, [1]));
      await card(page).tap();
      await expectOpened(page, seen(list, 2));
      await expect.poll(() => recordedHints(page)).toContain(SKIPPED(1));
      await idle(page);
      expect(await recordedHints(page)).not.toContain(ARTICLE_GONE);
      expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
      await backRevealsSeen(page, list);
    });

    test('four rows gone: the article stays with a notice, and Back reveals the list as seen', async ({ page }) => {
      await readListToCard(page, list);
      await changeArticles(page, goneEdits(list, [1, 2, 3, 4]));
      const from = await sentCount(page);
      await card(page).tap();
      await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
      await idle(page);
      expect(await server(page)).toMatchObject({ surface: 'list' });
      expect(await pttList(page)).toBe(list.kind ? 'results' : 'full');
      expect(await sentSince(page, from)).not.toContain('\r');
      expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(true);
      await expect(page.locator('[data-stack-layer]').filter({ hasText: `by ${seen(list, 0).author}.` }).locator('#nextArticleCard')).toBeVisible();
      await backRevealsSeen(page, list);
    });

    test('four rows gone, then a pull: the article is read again and Back reveals the list as seen', async ({ page }) => {
      await readListToCard(page, list);
      await changeArticles(page, goneEdits(list, [1, 2, 3, 4]));
      await card(page).tap();
      await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
      await idle(page);
      await pull(page);
      await expectOpened(page, seen(list, 0));
      await expect.poll(() => page.locator(MAIN).innerText()).toContain(`by ${seen(list, 0).author}.`);
      await idle(page);
      expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
      expect(await pttList(page)).toBe(list.kind ? 'results' : 'full');
      await backRevealsSeen(page, list);
    });
  });
}

// Every way the pull can stop on the held article, closed one by one (#361).
const [FULL, TITLE] = LISTS;

// The board's description is too long for PTT's title row to keep its right
// part (看板《Test》/系列《Test》, vtuikit.c vs_draw_header): the list and its
// layer are the board's all the same, from the board name PTT drew before,
// or the board the article opened from the list names (board_identity.js).
// PTT did not follow the Back is a stall: the layer would stay up.
const NOT_FOLLOWED = /did not follow/;
for (const list of [FULL, TITLE]) {
  test.describe(`a board whose title row never names it, ${list.name}`, () => {
    test('the card shows and opens the row the reader saw next, and Back reveals the list at once', async ({ page }) => {
      await readListToCard(page, list, { longTitle: true });
      await card(page).tap();
      await expectOpened(page, seen(list, 1));
      await idle(page);
      await expect(card(page)).toContainText(shownTitle(seen(list, 2)));
      await backRevealsSeen(page, list);
      expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
    });

    test('a gone row is skipped, and Back reveals the list as seen', async ({ page }) => {
      await readListToCard(page, list, { longTitle: true });
      await changeArticles(page, goneEdits(list, [1]));
      await card(page).tap();
      await expectOpened(page, seen(list, 2));
      await expect.poll(() => recordedHints(page)).toContain(SKIPPED(1));
      await idle(page);
      await backRevealsSeen(page, list);
      expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
    });
  });

  // A moderator lengthens the description after the reader opened the row.
  test(`${list.name} whose title row loses the board name meanwhile: the card opens the next row, and Back reveals the list at once`, async ({ page }) => {
    await readListToCard(page, list);
    await page.evaluate(() => { window.__threadServer.state.longTitle = true; });
    await changeArticles(page, goneEdits(list, [1]));
    await card(page).tap();
    await expectOpened(page, seen(list, 2));
    await expect.poll(() => recordedHints(page)).toContain(SKIPPED(1));
    await idle(page);
    expect(await recordedHints(page)).not.toContain(ARTICLE_GONE);
    expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
    await expect(card(page)).toContainText(shownTitle(seen(list, 3)));
    await backRevealsSeen(page, list);
    expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
  });
}

// The skip's own open fails some other way than a gone row: PTT lists the
// next row twice (no telling which), PTT answers with a screen the route does
// not know, or PTT stops answering. The reader stays on the held article with
// a notice; Back reveals the list as seen, a pull reads the article again.
// `edits`: PTT's changes besides the gone row; `arm`: how PTT answers the
// skip's open (aid_navigation.openRow's second call this pull).
const NOT_LOCATED = "Couldn't find this article in PTT's list right now";
const onSkipOpen = (page, how) => page.evaluate(how => {
  const app = window.__app;
  const openRow = app.aidNavigation.openRow;
  let calls = 0;
  let armed = false;
  // Only the skip's own open: a later one (a pull's) gets PTT's answers.
  app.aidNavigation.openRow = function(...args) {
    armed = ++calls === 2;
    return openRow.apply(this, args);
  };
  const send = window.__stubWSSent;
  window.__stubWSSent = bytes => {
    if (armed && how === 'silent' && app.aidNavigation.active) {
      window.__threadSent.push(bytes);
      return;
    }
    send(bytes);
    if (armed && how === 'box') {
      armed = false;
      Object.assign(window.__threadServer.state, { surface: 'box', box: '系統忙碌中，請稍後再試' });
    }
  };
}, how);
const SKIP_FAILURES = {
  // The row after the gone one is listed twice: another article (one that
  // matches the search) takes its author, date and title.
  'PTT lists the next row twice': {
    edits: list => {
      const twin = seen(list, 2);
      return [{ num: twin.num + (list.kind ? -3 : 1), set: { author: twin.author, date: twin.date || '10/01', title: twin.title } }];
    }
  },
  'PTT answers with a message box': { arm: page => onSkipOpen(page, 'box') },
  // PTT answers again once the open has given up.
  'PTT stops answering': { arm: page => onSkipOpen(page, 'silent') }
};

async function skipFails(page, list, failure) {
  const { edits, arm } = SKIP_FAILURES[failure];
  await readListToCard(page, list);
  await changeArticles(page, [...goneEdits(list, [1]), ...(edits ? edits(list) : [])]);
  if (arm) await arm(page);
  await card(page).tap();
  await expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active && window.__app.articleHold.held), { timeout: 20000 }).toBe(true);
  await idle(page);
  // The failure's notice, never the skip's hint.
  const hints = await recordedHints(page);
  expect(hints).not.toContain(SKIPPED(1));
  expect(hints.some(h => h === ARTICLE_GONE || h.startsWith(NOT_LOCATED) || /失敗/.test(h))).toBe(true);
  await expect(page.locator('[data-stack-layer]').filter({ hasText: `by ${seen(list, 0).author}.` })).toBeVisible();
}

for (const list of [FULL, TITLE]) {
  for (const failure of Object.keys(SKIP_FAILURES)) {
    test.describe(`next-article pull from ${list.name}, the skip's open fails: ${failure}`, () => {
      test('the article stays with a notice, and Back reveals the list as seen', async ({ page }) => {
        await skipFails(page, list, failure);
        await backRevealsSeen(page, list);
      });

      test('the article stays with a notice, and a pull reads it again', async ({ page }) => {
        await skipFails(page, list, failure);
        await pull(page);
        await expectOpened(page, seen(list, 0));
        await idle(page);
        expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
        await backRevealsSeen(page, list);
      });
    });
  }

  test.describe(`next-article pull from ${list.name}, held past the skips`, () => {
    for (const [name, back] of Object.entries(BACKS)) {
      test(`${name} reveals the list as seen at once`, async ({ page }) => {
        if (name === 'the Android host Back') await ANDROID_HOST(page);
        await readListToCard(page, list);
        await changeArticles(page, goneEdits(list, [1, 2, 3, 4]));
        await card(page).tap();
        await expect.poll(() => recordedHints(page)).toContain(ARTICLE_GONE);
        await idle(page);
        expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(true);
        await backRevealsSeen(page, list, back);
      });
    }
  });
}

// The agent tool needs a login seen: PTT's main menu shown once, without the
// home dashboard fetching favorites, then PTT's list again. The agent's
// navigation mirrors PTT's screens on the grid (aid_navigation's function
// mode, as before #361); the native grid guard, armed by that main menu, is
// told the login was not seen so that it judges only the reader's screens.
async function agentOnList(page) {
  await bootThreadBoard(page, { open: 600, fromList: true, stayOnList: true });
  await page.evaluate(() => {
    const app = window.__app;
    app.homeDashboard._state.fetchedAt = Date.now();
    const big5 = text => [...text].map(ch => {
      const c = ch.charCodeAt(0);
      return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
    }).join('');
    app.onData('\x1b[2J\x1b[1;1H' + big5('【主功能表】                          批踢踢實業坊') + '\x1b[24;1H');
  });
  await waitScreenSettled(page, { 0: '主功能表' });
  await page.evaluate(() => window.__app.onData(window.__threadServer.frame()));
  await listActive(page);
  await page.evaluate(() => { if (window.__nativeGridGuard) window.__nativeGridGuard.loggedIn = false; });
  // Articles 601–610: PTT's page with 610.
  const listed = await page.evaluate(() => window.pttAgent.call('ptt_list_articles', { board: 'Test', before: 611 }));
  expect(listed.articles.map(a => a.num)).toContain(605);
  await idle(page);
}

const agentRead = (page, num) => page.evaluate(num =>
  window.pttAgent.call('ptt_read_article', { board: 'Test', num, timeoutMs: 15000 })
    .then(r => ({ title: r.title }), e => ({ error: e.message })), num);

test.describe('agent tool', () => {
  test('a listed number opens the article that was listed under it after PTT renumbered the list', async ({ page }) => {
    await agentOnList(page);
    // Filler 605 is number 601 now; number 605 is Filler 609.
    await deleteArticles(page, [595, 596, 597, 598]);
    expect(await agentRead(page, 605)).toEqual({ title: '[Talk] Filler 605' });
    expect(await server(page)).toMatchObject({ surface: 'article', open: '[Talk] Filler 605' });
  });

  test('a listed article deleted meanwhile, or a number never listed: a tool error, nothing opened', async ({ page }) => {
    await agentOnList(page);
    await deleteArticles(page, [605]);
    let from = await sentCount(page);
    expect((await agentRead(page, 605)).error).toBeTruthy();
    await idle(page);
    expect(await server(page)).toMatchObject({ surface: 'list' });
    expect(await sentSince(page, from)).not.toContain('\r');
    from = await sentCount(page);
    expect((await agentRead(page, 700)).error).toContain('ptt_list_articles');
    expect(await sentSinceNoPrefetch(page, from)).toEqual([]);
  });
});
