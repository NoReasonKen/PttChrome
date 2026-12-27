// The water-ball inbox's new-mail item opens the mailbox list (#325,
// docs/message-inbox.md). With easy reading on the phone the mailbox list is a
// jump page: the board list or article it was opened from stays alive under
// it, and Back reveals that page at once while the app brings PTT back to it by
// its route (`s<board>⏎`, or the article's code; search results by their
// board, then their search run again; the digest by its board, then Tab). The
// writing page is left first through its own cancel: with text it asks to keep
// or discard it, and keeping on editing drops the tap. Runs only in the
// offline-mobile project; the controlled PTT board and its mailbox are
// helpers/article_shortcut_search.js.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootNestedShortcutSearch, nativeBack, tapCard, waitArticle, waitList, waitListAtRest
} = require('../helpers/article_shortcut_search');
const { holdBackReply, heldBack, recordHints, recordedHints } = require('../helpers/stack_routes');
const { PAGE, LAYER } = require('../helpers/poll_page');
const { nextFrames } = require('../helpers/real_input');
const { installPaintedFrameProbe, waitForSheetSettled } = require('../helpers/layout');

// Oldest first; erin's is unread, so PTT's title rows say 你有新信件.
const MAILS = [
  { from: 'alice', date: '10/28', title: '週末聚餐的時間', mark: ' ' },
  { from: 'bob', date: '10/30', title: 'Re: 週末聚餐的時間', mark: 'r' },
  { from: 'carol', date: '11/02', title: '社團的會議記錄', mark: 'm' },
  { from: 'erin', date: '11/12', title: '借書的事情', mark: '+' }
];
const FULL_LIST = { has: ['Alpha topic', 'Delta topic'] };
const ZA_MAIL = '\x1am';

const LIST_LAYER = '[data-stack-layer="articleList"]';
const ARTICLE_LAYER = '[data-stack-layer="article"]';
// A layer once it is the page shown, usable while PTT catches up.
const shownLayer = layer => `${layer}:not([data-stack-parked]):not([inert])`;
const APP_BAR_INBOX = '.messageInboxInline';
const COMPOSE_INBOX = '.messageInboxCompose';
const CONFIRM = '[data-testid="composeConfirm"]';
const TEXT = 'textarea[name="composeText"]';

const sent = page => page.evaluate(() => window.__gestureSent.join(''));
const clearSent = page => page.evaluate(() => { window.__gestureSent.length = 0; });
const surface = page => page.evaluate(() => window.__shortcutServer.state.surface);
const label = (page, key) => page.evaluate(k => window.__i18n(k), key);
const hinted = (page, text) => recordedHints(page).then(hints => hints.some(hint => hint.includes(text)));

// The real page has taken over and settled.
const settled = page => page.waitForFunction(() => {
  const app = window.__app;
  return !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]') && app.commandQueue.idle &&
    !app.buf._settleTimer && (app.buf.pageState !== 2 || app.listSession.state === 'active');
});

// The stacked pages, bottom first: each one's kind and the route back to it
// kept for the page jumped to over it.
const stackPages = page => page.evaluate(() => window.__app.navigationStack.stack.pages
  .map(p => [p.kind, p.jumpBack ? p.jumpBack.kind + ':' + (p.jumpBack.aid || p.jumpBack.board) : null]));

// Easy reading presents the mailbox list and nothing is in flight.
const mailListShown = page => page.waitForFunction(() => {
  const app = window.__app;
  const ls = app.listSession;
  return app.buf.pageState === 2 && ls.state === 'active' && ls._renderMode === 'buffer' && ls.isMailList() &&
    app.commandQueue.idle && !app.buf._settleTimer &&
    !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]');
});

// The inbox at `root` lists the new-mail item; tapping it opens the mailbox.
async function tapNewMail(page, root) {
  await page.locator(`${root} [data-inbox-bell]`).tap();
  const item = page.locator(`${root} [data-inbox-open-mail]`);
  await expect(item).toBeVisible();
  await item.tap();
}

// The board's list, with the inbox holding the new-mail item.
async function boardList(page, options = {}) {
  await bootNestedShortcutSearch(page, { loggedIn: true, mailbox: MAILS, ...options });
  await ptt.sendKey(page, 'ArrowLeft');
  await waitList(page, FULL_LIST);
  await settled(page);
  await expect(page.locator(`${APP_BAR_INBOX} [data-inbox-bell]`)).toBeVisible();
  await recordHints(page);
  await clearSent(page);
}

// The poll results over the list: read to their end, or `half` read, PTT slow from
// then on.
async function openPolls(page, half) {
  if (half) await page.evaluate(() => { window.__shortcutServer.state.replyDelayMs = 700; });
  await moreAction(page, '__pollResults');
  await expect(page.locator(PAGE)).toContainText('Lunch poll 6');
  if (half) await expect(page.locator(PAGE)).not.toContainText('Lunch poll 1');
  else {
    await expect(page.locator(PAGE)).toContainText('Lunch poll 1');
    await expect.poll(() => surface(page)).toBe('list');
  }
}

// The mailbox list over the board list; Back reveals the list at once while
// PTT goes back to the board through the main menu.
async function backRevealsList(page) {
  await mailListShown(page);
  await expect(page.locator(LIST_LAYER)).toHaveCount(1);
  expect(await stackPages(page)).toEqual([['articleList', 'board:Test'], ['articleList', null]]);
  await expect(page.locator('.listCard', { hasText: '借書的事情' })).toBeVisible();
  await clearSent(page);
  const release = await holdBackReply(page);
  await nativeBack(page);
  await heldBack(page);
  await expect(page.locator(shownLayer(LIST_LAYER))).toBeVisible();
  await expect(page.locator(`${shownLayer(LIST_LAYER)} .listCard`, { hasText: 'Alpha topic' })).toBeVisible();
  await release();
  await expect(page.locator(LIST_LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, FULL_LIST);
  await settled(page);
  expect(await surface(page)).toBe('list');
  expect(await sent(page)).toMatch(/sTest\r/);
}

const BETA_RESULTS = { has: ['Beta topic'], lacks: ['Alpha topic', 'Delta topic'] };
const DIGEST = { has: ['Beta topic', 'Delta topic'], lacks: ['Alpha topic'] };
// What PTT shows of the board: its full list, results, or its digest (its gem
// area, 'gem').
const serverList = page => page.evaluate(() => {
  const state = window.__shortcutServer.state;
  return state.surface !== 'list' ? state.surface : state.filter ? 'results' : 'full';
});

// A search from the search sheet.
async function searchFromSheet(page, kind, text) {
  const sheet = page.locator('[data-sheet="search"]');
  await page.locator('[data-key="__search"]').tap();
  await waitForSheetSettled(page, 'search');
  await sheet.locator(`.searchKindItem:has(input[value="${kind}"]) label`).tap();
  await sheet.locator('input[name="searchKeyword"]').fill(text);
  await sheet.locator('input[name="searchKeyword"]').press('Enter');
  await expect(sheet).toHaveCount(0);
}

// An entry of the toolbar's More menu.
async function moreAction(page, key) {
  await page.locator('[data-key="__more"]').tap();
  const entry = page.locator(`[data-key="${key}"]`);
  await expect(entry).toBeVisible();
  await entry.tap();
}

// From the list of the board shown (or its results): the mailbox list
// stacks over it, and Back reveals it at once, with the rows of `shown`,
// while PTT goes back to the board and to that list of it.
async function mailboxFromListAndBack(page, shown) {
  const pagesBefore = await stackPages(page);
  await clearSent(page);
  await tapNewMail(page, APP_BAR_INBOX);
  await mailListShown(page);
  expect(await recordedHints(page)).toEqual([]);
  const below = pagesBefore.slice(0, -1);
  expect(await stackPages(page)).toEqual([...below, ['articleList', 'board:Test'], ['articleList', null]]);

  await clearSent(page);
  const release = await holdBackReply(page);
  await nativeBack(page);
  await heldBack(page);
  const layer = shownLayer(LIST_LAYER);
  await expect(page.locator(layer)).toBeVisible();
  for (const title of shown.has) await expect(page.locator(`${layer} .listCard`, { hasText: title }).first()).toBeVisible();
  for (const title of shown.lacks) await expect(page.locator(`${layer} .listCard`, { hasText: title })).toHaveCount(0);
  await release();
  // The full list's own layer stays parked under the results.
  await expect(page.locator(`${LIST_LAYER}:not([data-stack-parked])`)).toHaveCount(0, { timeout: 10000 });
  await waitList(page, shown);
  await settled(page);
  expect(await stackPages(page)).toEqual(pagesBefore);
}

// The writing page of a post to the board, opened over its list as the
// probe would leave it, with text written.
async function writingPage(page) {
  await page.evaluate(() => window.__app.composeController._set({
    mode: 'writing', kind: 'post', progress: null,
    request: { kind: 'post', board: 'Test', categories: [], mailAllowed: false, largeBoard: false }
  }));
  await expect(page.locator(TEXT)).toBeVisible();
  await page.locator(TEXT).fill('not sent');
}

// The board's Alpha article, opened from its list, with a URL line.
async function openArticle(page, options = {}) {
  await boardList(page, { urls: true, ...options });
  await tapCard(page, '[Talk] Alpha topic');
  await waitArticle(page, 'Alpha');
  await settled(page);
}

// From the article shown: the mailbox list stacks over it, and Back reveals
// the article at once while PTT goes back to it by its code.
async function mailboxFromArticleAndBack(page) {
  await clearSent(page);
  await page.evaluate(() => { window.__hints.length = 0; });
  await tapNewMail(page, APP_BAR_INBOX);
  await mailListShown(page);
  // pmore does not answer Ctrl+Z: the article is left for its list first.
  expect(await sent(page)).toContain('\x1b[D' + ZA_MAIL);
  expect(await recordedHints(page)).toEqual([]);
  // The article stays below the mailbox list with its route back (an
  // article layer is in the page only while revealed).
  expect(await stackPages(page)).toEqual([['articleList', null], ['article', 'aid:1gIeu-3A'], ['articleList', null]]);

  await clearSent(page);
  const release = await holdBackReply(page);
  await nativeBack(page);
  await heldBack(page);
  await expect(page.locator(shownLayer(ARTICLE_LAYER))).toBeVisible();
  await expect(page.locator(shownLayer(ARTICLE_LAYER))).toContainText('Alpha line 04:');
  await release();
  await expect.poll(() => sent(page)).toMatch(/#1gIeu-3A\r/);
  await expect(page.locator(ARTICLE_LAYER)).toHaveCount(0, { timeout: 10000 });
  await waitArticle(page, 'Alpha');
  await settled(page);
  expect(await surface(page)).toBe('article');
  expect(await page.evaluate(() => window.__shortcutServer.state.open.body)).toBe('Alpha');
  expect(await stackPages(page)).toEqual([['articleList', null], ['article', null]]);
}


// From now on, every painted frame: what the reading area shows near the left
// edge under the App Bar (an article row or a list card) and how high it sits.
// The page left for the mailbox shows there as soon as Back slides the
// mailbox list off it.
async function sampleReadingEdge(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    window.__frames = [];
    const sample = () => {
      const bar = document.getElementById('mobileAppBar').getBoundingClientRect();
      const hit = document.elementFromPoint(24, bar.bottom + 80);
      const card = hit?.closest('.listCard');
      const row = !card && hit?.closest('[srow]');
      const el = card || row;
      window.__frames.push(el
        ? { what: card ? 'card ' + card.textContent.replace(/\s+/g, ' ').trim() : 'row ' + row.getAttribute('srow'), top: Math.round(el.getBoundingClientRect().top) }
        : { what: null, top: null });
      if (window.__frames.length >= 600) window.__paintedFrame.remove(sample);
    };
    window.__paintedFrame.add(sample);
  });
}

// The sampled frames from the first one showing the page below on: the
// mailbox list's own cards before it are the page being left.
async function framesOfPageBelow(page) {
  const frames = await page.evaluate(() => window.__frames);
  const mailTitles = MAILS.map(m => m.title);
  const below = f => f.what && !mailTitles.some(t => f.what.includes(t));
  return frames.slice(Math.max(0, frames.findIndex(below)));
}

// From now on, every painted frame while the mailbox opens: what shows near
// the left edge under the App Bar (a list card, an article row, or the row of
// the article copy kept under the sliding mailbox list, which takes no
// pointer) and how high it sits.
async function sampleOpening(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    window.__frames = [];
    const sample = () => {
      const y = document.getElementById('mobileAppBar').getBoundingClientRect().bottom + 80;
      const hit = document.elementFromPoint(24, y);
      const card = hit?.closest('.listCard');
      const layer = document.querySelector('[data-stack-layer="article"]:not([data-stack-parked])');
      const kept = !card && layer && Array.from(layer.querySelectorAll('[srow]')).find(e => {
        const r = e.getBoundingClientRect();
        return r.top <= y && r.bottom > y;
      });
      const row = kept || (!card && hit?.closest('[srow]'));
      const el = card || row;
      window.__frames.push(el
        ? { what: card ? 'card ' + card.textContent.replace(/\s+/g, ' ').trim() : 'row ' + row.getAttribute('srow'), top: Math.round(el.getBoundingClientRect().top) }
        : { what: null, top: null });
      if (window.__frames.length >= 600) window.__paintedFrame.remove(sample);
    };
    window.__paintedFrame.add(sample);
  });
}

// From now on, the list cards every painted frame shows on the real screen.
async function sampleShownCards(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    window.__cardFrames = [];
    const sample = () => {
      window.__cardFrames.push(Array.from(document.querySelectorAll('.main:not([data-stack-layer]) .listCard'))
        .map(card => card.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
      if (window.__cardFrames.length >= 600) window.__paintedFrame.remove(sample);
    };
    window.__paintedFrame.add(sample);
  });
}

// The mailbox turns out empty (its mail was deleted since PTT's title said
// 你有新信件) while the board's `shown` list is on screen: that list stays,
// with no frame of the board's full list, while PTT goes back to the board
// and to that list of it.
async function emptyMailboxKeeps(page, shown) {
  const pagesBefore = await stackPages(page);
  await page.evaluate(() => { window.__shortcutServer.state.mails = []; });
  await clearSent(page);
  await sampleShownCards(page);
  await tapNewMail(page, APP_BAR_INBOX);
  await expect.poll(() => recordedHints(page)).toContain('信箱裡沒有信');
  await waitList(page, shown);
  await settled(page);
  await nextFrames(page, 5);
  const frames = await page.evaluate(() => window.__cardFrames);
  expect(frames.filter(cards => cards.includes('Alpha topic'))).toEqual([]);
  expect(await stackPages(page)).toEqual(pagesBefore);
}

test.describe('the inbox new-mail item opens the mailbox list', () => {
  test('from a board list: the mailbox list stacks over it, and Back reveals the list', async ({ page }) => {
    await boardList(page);
    await tapNewMail(page, APP_BAR_INBOX);
    await expect(page.locator(`${APP_BAR_INBOX} .inboxPanel`)).toHaveCount(0);
    await mailListShown(page);
    expect(await sent(page)).toContain(ZA_MAIL);
    expect(await sent(page)).not.toContain('\x1b[D');
    expect(await recordedHints(page)).toEqual([]);
    await backRevealsList(page);
  });

  test('from an article: the mailbox list stacks over it, and Back reveals the article by its code', async ({ page }) => {
    await openArticle(page);
    await mailboxFromArticleAndBack(page);
  });

  // The poll results' page (#546): read to its end, PTT rests on the list under it;
  // half read, PTT leaves the results first, and the rest is read once Back shows it.
  for (const half of [false, true]) {
    test(`from the poll results${half ? ' still being read' : ''}: the mailbox list stacks over them, and Back reveals them, then the list`, async ({ page }) => {
      await boardList(page, { dynamicRows: true });
      await openPolls(page, half);
      await clearSent(page);
      await tapNewMail(page, APP_BAR_INBOX);
      await mailListShown(page);
      expect(await sent(page)).toContain(ZA_MAIL);
      expect(await recordedHints(page)).toEqual([]);
      expect((await stackPages(page)).map(([kind]) => kind)).toEqual(['articleList', 'localPage', 'articleList']);
      await expect(page.locator(PAGE)).toHaveCount(0);

      await page.evaluate(() => { window.__shortcutServer.state.replyDelayMs = 0; });
      await clearSent(page);
      const release = await holdBackReply(page);
      await nativeBack(page);
      await heldBack(page);
      await expect(page.locator(LAYER)).toContainText('Lunch poll 6');
      await expect(page.locator('#mobileAppBar')).toContainText(await label(page, 'pollResults_title'));
      await release();
      await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.navigationStack.handingOff)).toBe(true);
      await expect(page.locator(PAGE)).toContainText('Lunch poll 1');
      const keys = await sent(page);
      expect(keys).toMatch(/sTest\r/);
      expect(keys.includes('R'), 'PTT is asked for the results again only for an unread end').toBe(half);

      await nativeBack(page);
      await expect(page.locator(PAGE)).toHaveCount(0);
      await waitList(page, FULL_LIST);
      await settled(page);
      expect(await surface(page)).toBe('list');
      // The jump back to a board says so, whatever page Back shows over it.
      expect(await recordedHints(page)).toEqual(['返回 Test 看板…', '已回到 Test 看板']);
    });
  }

  test('an empty mailbox from the poll results still being read: they stay, and are read to their end', async ({ page }) => {
    await boardList(page, { homeMenu: true, dynamicRows: true });
    await openPolls(page, true);
    await page.evaluate(() => { window.__shortcutServer.state.mails = []; });
    await tapNewMail(page, APP_BAR_INBOX);
    await expect.poll(() => recordedHints(page), { timeout: 15000 }).toContain('信箱裡沒有信');
    await page.evaluate(() => { window.__shortcutServer.state.replyDelayMs = 0; });
    await expect(page.locator(PAGE)).toContainText('Lunch poll 1', { timeout: 15000 });
    await nativeBack(page);
    await expect(page.locator(PAGE)).toHaveCount(0);
    await waitList(page, FULL_LIST);
    await settled(page);
  });

  // PTT left the article for its list but never showed the mailbox (#325):
  // the article stays shown, held with the message, as after any failed run
  // over an article; PTT's list under it is not shown.
  test('from an article, a mailbox PTT does not show: the article stays, held, with the message', async ({ page }) => {
    await openArticle(page);
    // PTT never gets Ctrl+Z m; what the app sent is kept as sent.
    await page.evaluate(() => {
      const send = window.__stubWSSent;
      window.__appSent = [];
      window.__stubWSSent = data => {
        window.__appSent.push(data);
        send(data.split('\x1am').join(''));
      };
    });
    await clearSent(page);
    await tapNewMail(page, APP_BAR_INBOX);
    await expect.poll(() => page.evaluate(() => window.__app.articleHold.held), { timeout: 10000 }).toBe(true);
    expect(await page.evaluate(() => window.__appSent.join(''))).toContain('\x1b[D' + ZA_MAIL);
    expect(await surface(page)).toBe('list');
    await expect.poll(() => recordedHints(page)).toContainEqual(expect.stringContaining('開不了信箱'));
    expect(await page.evaluate(() => window.__app.listSession.state)).not.toBe('active');
    await expect(page.locator('.main:not([data-stack-layer]) .listCard')).toHaveCount(0);
    expect(await stackPages(page)).toEqual([['articleList', null], ['article', null]]);
  });

  // PTT redraws after each key, as over a real connection (#325): the list
  // ← passes settles on its own before PTT's empty-mailbox notice. The space
  // that clears the notice is the jump's own, and leaving that list releases
  // only the list's own commands: the article reopens by its code.
  test('an empty mailbox from an article, PTT redrawing after each key: the article reopens by its code', async ({ page }) => {
    await openArticle(page, { homeMenu: true });
    await page.evaluate(() => {
      const state = window.__shortcutServer.state;
      state.mails = [];
      state.keyFrameMs = 300;
    });
    await clearSent(page);
    await tapNewMail(page, APP_BAR_INBOX);
    await expect.poll(() => recordedHints(page), { timeout: 10000 }).toContain('信箱裡沒有信');
    await expect.poll(() => sent(page), { timeout: 10000 }).toMatch(/#1gIeu-3A\r/);
    await waitArticle(page, 'Alpha');
    await settled(page);
    expect(await surface(page)).toBe('article');
    expect(await sent(page)).toMatch(/\x1b\[D\x1am[^]* [^]*#1gIeu-3A\r/);
    expect(await hinted(page, '開不了信箱')).toBe(false);
    expect(await page.evaluate(() => window.__app.articleHold.held)).toBe(false);
  });

  test('from the article Back revealed: a second jump stacks over it again, and Back reveals it again', async ({ page }) => {
    await openArticle(page);
    await mailboxFromArticleAndBack(page);
    await mailboxFromArticleAndBack(page);
  });

  test('the mailbox opens over the article with no frame of the list PTT passes, nor of another reading position', async ({ page }) => {
    await bootNestedShortcutSearch(page, { loggedIn: true, mailbox: MAILS, urls: true, alphaLines: 80 });
    await ptt.sendKey(page, 'ArrowLeft');
    await waitList(page, FULL_LIST);
    await settled(page);
    await tapCard(page, '[Talk] Alpha topic');
    await waitArticle(page, 'Alpha');
    await expect.poll(async () => {
      await ptt.sendKey(page, 'PageDown');
      return page.evaluate(() => window.__app.view.currentLineIndex());
    }).toBeGreaterThan(40);
    await settled(page);
    await page.locator(`${APP_BAR_INBOX} [data-inbox-bell]`).tap();
    const item = page.locator(`${APP_BAR_INBOX} [data-inbox-open-mail]`);
    await expect(item).toBeVisible();
    // PTT redraws after each key, as over a real connection: the article's
    // list (←) is drawn and settles before the mailbox (Ctrl+Z m).
    await page.evaluate(() => { window.__shortcutServer.state.keyFrameMs = 120; });
    await sampleOpening(page);
    await item.tap();
    await mailListShown(page);
    await nextFrames(page, 5);
    expect(await sent(page)).toContain('\x1b[D' + ZA_MAIL);
    const frames = (await page.evaluate(() => window.__frames)).filter(f => f.what);
    const mailTitles = MAILS.map(m => m.title);
    const isMail = f => mailTitles.some(t => f.what.includes(t));
    const firstMail = frames.findIndex(isMail);
    expect(firstMail).toBeGreaterThan(5);
    // The article as it was until the mailbox list covers it, then that list.
    const reading = frames[0];
    expect(reading.what).toMatch(/^row /);
    expect(frames.slice(0, firstMail).filter(f => f.what !== reading.what || Math.abs(f.top - reading.top) > 1)).toEqual([]);
    expect(frames.slice(firstMail).filter(f => !isMail(f))).toEqual([]);
  });

  test('Back from the mailbox shows the article still, at its reading position, while PTT reopens it', async ({ page }) => {
    await bootNestedShortcutSearch(page, { mailbox: MAILS, urls: true, alphaLines: 80 });
    await ptt.sendKey(page, 'ArrowLeft');
    await waitList(page, FULL_LIST);
    await settled(page);
    await tapCard(page, '[Talk] Alpha topic');
    await waitArticle(page, 'Alpha');
    await expect.poll(async () => {
      await ptt.sendKey(page, 'PageDown');
      return page.evaluate(() => window.__app.view.currentLineIndex());
    }).toBeGreaterThan(40);
    await settled(page);
    const reading = await page.evaluate(() => window.__app.view.currentLineIndex());
    await tapNewMail(page, APP_BAR_INBOX);
    await mailListShown(page);
    expect((await stackPages(page))[1]).toEqual(['article', 'aid:1gIeu-3A']);
    await sampleReadingEdge(page);
    await nativeBack(page);
    await expect(page.locator(ARTICLE_LAYER)).toHaveCount(0, { timeout: 10000 });
    await settled(page);
    await nextFrames(page, 5);
    const frames = await framesOfPageBelow(page);
    expect(frames.length).toBeGreaterThan(5);
    expect(frames[0].what).toMatch(/^row /);
    expect(frames.filter(f => f.what !== frames[0].what || Math.abs(f.top - frames[0].top) > 1)).toEqual([]);
    expect(await page.evaluate(() => window.__app.view.currentLineIndex())).toBe(reading);
  });

  test('Back from the mailbox shows the board list still, where it was scrolled, while PTT reopens it', async ({ page }) => {
    await bootNestedShortcutSearch(page, { loggedIn: true, mailbox: MAILS, extraArticles: 40 });
    await ptt.sendKey(page, 'ArrowLeft');
    await waitList(page, FULL_LIST);
    await settled(page);
    // Scrolled well away from PTT's cursor (on Alpha).
    const view = page.locator('.main:not([data-stack-layer]) .listBodyView');
    await view.evaluate(el => { el.scrollTop += Math.round(el.clientHeight * 1.5); });
    await nextFrames(page, 5);
    await settled(page);
    await waitListAtRest(page);
    const scrolled = await view.evaluate(el => el.scrollTop);
    await tapNewMail(page, APP_BAR_INBOX);
    await mailListShown(page);
    expect(await stackPages(page)).toEqual([['articleList', 'board:Test'], ['articleList', null]]);
    await sampleReadingEdge(page);
    await nativeBack(page);
    await expect(page.locator(LIST_LAYER)).toHaveCount(0, { timeout: 10000 });
    await waitList(page, FULL_LIST);
    await settled(page);
    await nextFrames(page, 5);
    const frames = await framesOfPageBelow(page);
    expect(frames.length).toBeGreaterThan(5);
    expect(frames[0].what).toMatch(/^card .*topic/);
    expect(frames.filter(f => f.what !== frames[0].what || Math.abs(f.top - frames[0].top) > 1)).toEqual([]);
    expect(Math.abs(await view.evaluate(el => el.scrollTop) - scrolled)).toBeLessThanOrEqual(1);
  });

  test('from search results: the mailbox list stacks over them, and Back reveals them while PTT runs their search again', async ({ page }) => {
    await boardList(page);
    await searchFromSheet(page, 'title', 'Beta');
    await waitList(page, BETA_RESULTS);
    await settled(page);
    await mailboxFromListAndBack(page, BETA_RESULTS);
    // PTT came back to the board's full list and ran the search again there.
    expect(await sent(page)).toMatch(/sTest\r[\s\S]*\/[\s\S]*Beta\r/);
    expect(await serverList(page)).toBe('results');
  });

  test('an empty mailbox from search results: the results stay, while PTT runs their search again', async ({ page }) => {
    // PTT's real main menu, which the mailbox's notice is left for.
    await boardList(page, { homeMenu: true });
    await searchFromSheet(page, 'title', 'Beta');
    await waitList(page, BETA_RESULTS);
    await settled(page);
    await emptyMailboxKeeps(page, BETA_RESULTS);
    expect(await sent(page)).toMatch(/sTest\r[\s\S]*\/[\s\S]*Beta\r/);
    expect(await serverList(page)).toBe('results');
  });

  test('an empty mailbox from the digest: the digest stays, while PTT enters it again', async ({ page }) => {
    // PTT's real main menu, which the mailbox's notice is left for.
    await boardList(page, { homeMenu: true });
    await moreAction(page, '__digest');
    await waitList(page, DIGEST);
    await settled(page);
    await emptyMailboxKeeps(page, DIGEST);
    expect(await sent(page)).toMatch(/sTest\r[\s\S]*\t/);
    expect(await serverList(page)).toBe('gem');
  });

  test('an empty mailbox from a directory in the digest: the directory stays, while PTT opens it again', async ({ page }) => {
    await boardList(page, { homeMenu: true });
    await page.evaluate(() => {
      window.__shortcutServer.state.gemDirs = [{ title: '[收藏] Kept', items: [{ aid: '1gIeu-3D' }] }];
    });
    await moreAction(page, '__digest');
    await waitList(page, DIGEST);
    await settled(page);
    await tapCard(page, '[收藏] Kept');
    const directory = { has: ['Delta topic'], lacks: ['Alpha topic', 'Beta topic'] };
    await waitList(page, directory);
    await settled(page);
    await emptyMailboxKeeps(page, directory);
    // The board, Tab to its digest, then the directory by its title, looked
    // for at its number first, and →.
    expect(await sent(page)).toMatch(/sTest\r[\s\S]*\t[\s\S]*3\r[\s\S]*\x1b\[C/);
    expect(await serverList(page)).toBe('gem');
    expect(await page.evaluate(() => window.__shortcutServer.state.gemPath.length)).toBe(2);
  });

  // A list whose caption cannot prove it is the board's full list (the legacy
  // caption every list shares, #325) has no route back: the board would show
  // the full list, maybe not the one left. Back from the mailbox reveals it
  // as a page PTT cannot follow, and sends nothing for it.
  test('from a list with the legacy caption: Back from the mailbox reveals it, stalled, and sends nothing for it', async ({ page }) => {
    await boardList(page, { legacyCaptions: true });
    await tapNewMail(page, APP_BAR_INBOX);
    await mailListShown(page);
    expect(await stackPages(page)).toEqual([['articleList', 'none:undefined'], ['articleList', null]]);
    await clearSent(page);
    await nativeBack(page);
    await expect(page.locator(shownLayer(LIST_LAYER))).toBeVisible();
    await expect(page.locator('.ListHint')).toContainText(/PTT 沒有跟著回到這一頁，可繼續返回上一頁|PTT did not follow/, { timeout: 10000 });
    expect(await sent(page)).toBe('');
    expect(await surface(page)).toBe('mailList');
    expect(await hinted(page, '原生畫面')).toBe(false);
  });

  // The same list, and the mailbox turns out empty: PTT is left on its main
  // menu, and the list stays on screen as the page a Back from the mailbox
  // would reveal, stalled, with nothing sent for it.
  test('an empty mailbox from a list with the legacy caption: the list stays, stalled, and PTT is not sent back to the board', async ({ page }) => {
    await boardList(page, { legacyCaptions: true, homeMenu: true });
    await page.evaluate(() => { window.__shortcutServer.state.mails = []; });
    await tapNewMail(page, APP_BAR_INBOX);
    const emptyNoRoute = await label(page, 'mailJump_emptyNoRoute');
    await expect.poll(() => recordedHints(page)).toContain(emptyNoRoute);
    await expect(page.locator(shownLayer(LIST_LAYER))).toBeVisible();
    await expect(page.locator(`${shownLayer(LIST_LAYER)} .listCard`, { hasText: 'Alpha topic' })).toBeVisible();
    // The empty mailbox's message is the page's one not-followed message.
    expect((await recordedHints(page)).at(-1)).toBe(emptyNoRoute);
    expect(await recordedHints(page)).not.toContain(await label(page, 'stack_pttNotFollowingNoRetry'));
    expect(await page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(true);
    expect(await surface(page)).toBe('main');
    expect(await sent(page)).not.toContain('sTest');
    expect(await hinted(page, '原生畫面')).toBe(false);
  });

  test('after Back from the mailbox to the board list, its digest opens', async ({ page }) => {
    await boardList(page);
    await tapNewMail(page, APP_BAR_INBOX);
    await backRevealsList(page);
    await settled(page);
    await page.evaluate(() => { window.__hints.length = 0; });
    await moreAction(page, '__digest');
    await waitList(page, DIGEST);
    await settled(page);
    expect(await serverList(page)).toBe('gem');
    expect(await recordedHints(page)).toEqual([]);
  });

  test('after Back from the mailbox to the article, the digest of its list opens', async ({ page }) => {
    await openArticle(page);
    await mailboxFromArticleAndBack(page);
    await settled(page);
    await nativeBack(page);
    await waitList(page, FULL_LIST);
    await settled(page);
    await page.evaluate(() => { window.__hints.length = 0; });
    await moreAction(page, '__digest');
    await waitList(page, DIGEST);
    await settled(page);
    expect(await serverList(page)).toBe('gem');
    expect(await recordedHints(page)).toEqual([]);
  });

  test('from the writing page with text: keeping the draft leaves the page, then the mailbox opens over the list', async ({ page }) => {
    await boardList(page);
    await writingPage(page);
    await tapNewMail(page, COMPOSE_INBOX);
    // The page's own cancel asks first; nothing is sent meanwhile.
    await expect(page.locator(CONFIRM)).toBeVisible();
    expect(await sent(page)).not.toContain(ZA_MAIL);
    await page.getByRole('button', { name: await label(page, 'composePage_keepDraft') }).tap();
    await expect(page.locator(TEXT)).toHaveCount(0);
    await mailListShown(page);
    expect(await sent(page)).toContain(ZA_MAIL);
    const drafts = await page.evaluate(() => JSON.parse(localStorage.getItem('pttchrome.compose.drafts.v1') || 'null'));
    expect(drafts.drafts.map(d => d.text)).toEqual(['not sent']);
    await backRevealsList(page);
  });

  test('from the writing page with text: keeping on editing drops the tap', async ({ page }) => {
    await boardList(page);
    await writingPage(page);
    await tapNewMail(page, COMPOSE_INBOX);
    await expect(page.locator(CONFIRM)).toBeVisible();
    await expect(page.locator(`${COMPOSE_INBOX} .inboxPanel`)).toHaveCount(0);
    await page.getByRole('button', { name: await label(page, 'composePage_continueEditing') }).tap();
    await expect(page.locator(CONFIRM)).toHaveCount(0);
    await expect(page.locator(TEXT)).toHaveValue('not sent');
    // Leaving the page later is the page's own cancel only: the mailbox stays shut.
    await page.getByRole('button', { name: await label(page, 'composePage_cancel') }).first().tap();
    await page.getByRole('button', { name: await label(page, 'composePage_keepDraft') }).tap();
    await expect(page.locator(TEXT)).toHaveCount(0);
    await settled(page);
    await nextFrames(page, 10);
    await settled(page);
    expect(await sent(page)).not.toContain(ZA_MAIL);
    expect(await surface(page)).toBe('list');
    expect(await page.evaluate(() => window.__app.composeController._afterLeave)).toBe(null);
  });

  test('a tap while another PTT sequence runs is refused with the busy hint', async ({ page }) => {
    await boardList(page);
    // The board information is on its way: PTT's answer is held.
    await page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
    await page.locator('#mobileToolbar [data-key="__more"]').tap();
    await page.locator('[data-key="__boardInfo"]').tap();
    await expect.poll(() => page.evaluate(() => window.__app.boardInfo.busy)).toBe(true);
    await clearSent(page);
    await tapNewMail(page, APP_BAR_INBOX);
    const busy = await label(page, 'boardInfo_busy');
    await expect.poll(() => recordedHints(page)).toContain(busy);
    await expect(page.locator(`${APP_BAR_INBOX} .inboxPanel`)).toBeVisible();
    expect(await sent(page)).not.toContain(ZA_MAIL);
    await page.evaluate(() => window.__shortcutServer.releaseResponses());
  });
});



