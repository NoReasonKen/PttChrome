// Back while the next article opens (#361, docs/next-article.md "Back during
// the open"): a pull past the card's threshold starts the open under the
// veil, and a Back made at any point of it, before PTT answers a key, while
// the row is located, after the article arrived, while the veil fades, ends
// on the list the reader came from, at once. The open still in flight never
// replaces that list afterwards, and PTT follows to it.
//
// The controlled PTT of helpers/thread_jump.js; its answers are held back
// (holdReplies), so that a Back lands between any two of them.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootThreadBoard, listActive, watchScreen, stopWatching, sent } = require('../helpers/thread_jump');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { startTrace, attachTrace } = require('../helpers/debug_trace');
const { touchDrag } = require('../helpers/real_input');
const { androidBack } = require('../helpers/phone_ptt');

const MAIN = '.main:not([data-stack-layer])';
const NOT_FOLLOWED = /PTT 沒有跟著|PTT did not follow/;
const card = page => page.locator('#nextArticleCard');
const listCards = page => page.locator(`${MAIN} .listCard`);
const idle = page => expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active)).toBe(true);

// The lists the card reads from: the full list, with article 600 read to its
// end (the card offers 601), and dave's author results, with his article
// 1185 read (the card offers 1190).
const DAVE = Array.from({ length: 120 }, (_, i) => {
  const num = 600 + 5 * i;
  return { num, author: 'dave', title: '[Talk] Dave post ' + num, date: '11/20' };
});
const LISTS = {
  'the full list': {
    async read(page) {
      await bootThreadBoard(page, { open: 600, fromList: true, nextArticle: true });
      await expect(card(page)).toContainText('[Talk] Filler 601');
    },
    // The row the reader opened the article from, and the next article's body.
    row: '[Talk] Far topic',
    next: 'Body of article 601 by filler',
    server: { surface: 'list', byAuthor: null }
  },
  'author search results': {
    async read(page) {
      await bootThreadBoard(page, { open: 1195, size: 1200, fromList: true, nextArticle: true, thread: DAVE });
      await revealArticleDrawer(page);
      await page.locator('[data-article-shortcut="author"]').tap();
      await expect.poll(() => page.evaluate(() => window.__threadServer.state.byAuthor)).toBe('dave');
      await listActive(page);
      await ptt.sendKey(page, 'ArrowUp');
      await ptt.sendKey(page, 'ArrowUp');
      await ptt.sendKey(page, 'Enter');
      await expect(card(page)).toContainText('[Talk] Dave post 1190');
    },
    row: 'Dave post 1185',
    next: 'Body of article 1190 by dave',
    server: { surface: 'list', byAuthor: 'dave' }
  }
};

// Each Back, made from inside the page (pressBack): Android's Back goes back in
// the page's history, a Back key is the browser's own key press.
const BACKS = {
  'Android Back': () => window.history.back(),
  'the Android host Back': () => window.pttHostBack(),
  'a Back key': () => window.__pressBackKey()
};
const ANDROID_HOST = page => page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test', site: 'wstelnet://localhost:8080/bbs' }; });

// PTT's answers are held back from now on: each key still reaches the
// controlled PTT at once, the screen it answers with waits in
// window.__replyGate until released, oldest first.
const holdReplies = page => page.evaluate(() => {
  const app = window.__app;
  const deliver = app.onData.bind(app);
  const gate = window.__replyGate = { held: [], open: false };
  app.onData = data => {
    if (gate.open) deliver(data);
    else {
      gate.held.push(data);
      window.__traceAdd?.('frame.held', { held: gate.held.length });
    }
  };
  gate.release = () => {
    if (gate.held.length) {
      deliver(gate.held.shift());
      window.__traceAdd?.('frame.released', { held: gate.held.length });
    }
  };
  gate.openAll = () => {
    gate.open = true;
    while (gate.held.length) gate.release();
  };
});
// `n` of PTT's answers released, each once the open waits for it, then the Back
// once the next one is held (or the open has ended); without `n`, the Back at
// once. All of it is one step in the page: the open gives up on a key about a
// second after sending it (command_queue.js), so on a loaded machine round
// trips between the last answer and the Back would let the open fail first,
// and the Back would leave no open at all.
const backAfterReplies = (page, n) => page.evaluate(async n => {
  const gate = window.__replyGate;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  for (let released = 0; n != null; released++) {
    while (!gate.held.length && window.__app.aidNavigation.active) await frame();
    if (released >= n || !gate.held.length) break;
    gate.release();
  }
  await window.__back();
}, n);
const releaseAll = page => page.evaluate(() => window.__replyGate.openAll());

// The open's veil has started to fade over the new article: its end is held
// (the fade's timer stopped), so the Back lands while it still shows.
const holdVeilFade = page => page.evaluate(() => new Promise(resolve => {
  const step = () => {
    const veil = document.getElementById('nextArticleVeil');
    if (veil && !veil.hidden && veil.hasAttribute('data-leaving')) {
      clearTimeout(window.__app.nextArticle._veilFade);
      return resolve(true);
    }
    requestAnimationFrame(step);
  };
  step();
}));

// When the Back is made: after `n` of PTT's answers to the open, or once
// the new article is shown and its veil fades.
const MOMENTS = {
  'before PTT answers the first key': { replies: 0 },
  'after PTT answered one key': { replies: 1 },
  'after PTT answered two keys': { replies: 2 },
  'after PTT answered three keys': { replies: 3 },
  'as the article arrives': { arrived: true },
  'while the veil fades': { fading: true }
};

test.afterEach(({ page }, testInfo) => attachTrace(page, testInfo));

async function openThenBack(page, list, moment, back) {
  await page.exposeFunction('__pressBackKey', () => page.keyboard.press('ArrowLeft'));
  await list.read(page);
  await page.evaluate(`window.__back = ${back}`);
  await page.locator('#t').focus();
  await idle(page);
  await recordHints(page);
  await startTrace(page);
  await holdReplies(page);
  await watchScreen(page);
  // The pull's open (pull_next_article: a release past the threshold).
  expect(await page.evaluate(() => window.__app.nextArticle.openFromPull())).toBe(true);
  if (moment.replies == null) {
    await releaseAll(page);
    if (moment.arrived) await page.waitForFunction(() => !window.__app.aidNavigation.active, null, { polling: 'raf' });
    else expect(await holdVeilFade(page)).toBe(true);
  }
  await backAfterReplies(page, moment.replies);
  await releaseAll(page);
}

// The list the reader came from shows from the Back on: once revealed, no
// frame shows the next article again, the real list takes over with the
// rows the reader saw, and PTT follows to that list.
async function endsOnList(page, list) {
  await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle && !window.__app.aidNavigation.active &&
    !window.__app.articleGestures.stack.handingOff && !window.__app.articleHold.held &&
    !document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]'))).toBe(true);
  await expect(listCards(page).filter({ hasText: list.row })).toHaveCount(1);
  const seen = await stopWatching(page);
  const revealed = seen.findIndex(e => e.layer || e.cards);
  expect(revealed).toBeGreaterThanOrEqual(0);
  expect(seen.slice(revealed).filter(e => e.screen.includes(list.next))).toEqual([]);
  expect(seen[seen.length - 1].cards).toBe(true);
  expect(await page.locator(MAIN).innerText()).not.toContain(list.next);
  expect(await page.evaluate(() => window.__threadServer.state)).toMatchObject(list.server);
  expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
}

for (const [listName, list] of Object.entries(LISTS)) {
  test.describe(`Back while the next article opens from ${listName}`, () => {
    for (const [backName, back] of Object.entries(BACKS)) {
      if (listName !== 'the full list' && backName === 'the Android host Back') continue;
      for (const [momentName, moment] of Object.entries(MOMENTS)) {
        test(`${backName} ${momentName} ends on the list`, async ({ page }) => {
          if (backName === 'the Android host Back') await ANDROID_HOST(page);
          await openThenBack(page, list, moment, back);
          await endsOnList(page, list);
        });
      }
    }
  });
}

// The list a Back revealed during the open takes the reader's input while PTT
// catches up (#454, CONCEPTS.md "Every action assumes PTT has moved": PTT
// catching up never blocks input). PTT's answers stay held from the Back on:
// a tap on a revealed row is remembered and opens that article once PTT is
// back on the list; a further Back shows the page below at once; a pull to
// refresh is remembered and reads the list anew. Where PTT is when the Back
// lands: still on the way (the open stops before its Enter, nothing more is
// sent) or on the next article already (PTT opened it: ← brings it back).
const LIST_LAYER = '[data-stack-layer="articleList"]:not([data-stack-parked])';
const layerCard = (page, text) => page.locator(`${LIST_LAYER} .listCard`).filter({ hasText: text });
const opened = page => page.evaluate(() => {
  const { surface, open } = window.__threadServer.state;
  return surface === 'article' ? open.num : null;
});
const WAITS = {
  // A key of the open has reached PTT; its answer is held.
  'still on its way': page => page.waitForFunction(() => window.__replyGate.held.length > 0),
  // PTT has opened the next article; the screen it answered with is held.
  // Judged and released in one step in the page: an answer that arrives
  // between the two would be let through with the article.
  'on the next article already': (page, next) => page.waitForFunction(next => {
    const gate = window.__replyGate;
    if (!gate.held.length) return false;
    const { surface, open } = window.__threadServer.state;
    if (surface === 'article' && open.num === next) return true;
    gate.release();
    return false;
  }, next, { polling: 'raf' })
};

// The pull's open from `list`, PTT's answers held from its first key, and a
// Back once PTT is where `wait` leaves it. PTT's answers stay held.
async function backDuringOpen(page, list, wait, next) {
  await list.read(page);
  await idle(page);
  await recordHints(page);
  await startTrace(page);
  await holdReplies(page);
  expect(await page.evaluate(() => window.__app.nextArticle.openFromPull())).toBe(true);
  await wait(page, next);
  await androidBack(page);
}

// A pull from the top of the revealed list (pull-to-refresh).
async function pullRevealed(page) {
  const view = page.locator(`${LIST_LAYER} .listBodyView`);
  await view.evaluate(el => { el.scrollTop = 0; });
  const r = await view.boundingBox();
  await touchDrag(page, { x: r.x + r.width / 2, y: r.y + 40 }, { x: r.x + r.width / 2, y: r.y + 300 });
}

for (const [where, wait] of Object.entries(WAITS)) {
  test(`a tap on the revealed list while PTT answers a Back during the open, ${where}, opens that article once PTT is back`, async ({ page }) => {
    const list = LISTS['the full list'];
    await backDuringOpen(page, list, wait, 601);
    const row = layerCard(page, '[Talk] Filler 598');
    await expect(row).toBeVisible();
    // PTT still holds its answers: the tap lands on the revealed list.
    await row.locator('.listCardBody').tap({ timeout: 5000 });
    expect(await page.evaluate(() => window.__replyGate.held.length)).toBeGreaterThan(0);
    await releaseAll(page);
    await expect.poll(() => opened(page), { timeout: 15000 }).toBe(598);
    await expect(page.locator(MAIN)).toContainText('Body of article 598 by filler', { timeout: 15000 });
    expect(await page.locator(MAIN).innerText()).not.toContain(list.next);
    expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
  });
}

test('a second Back while PTT answers a Back during the open shows the page below at once, and PTT follows to it', async ({ page }) => {
  // Below the author results: the article they were searched from.
  const list = LISTS['author search results'];
  await backDuringOpen(page, list, WAITS['on the next article already'], 1190);
  await expect(layerCard(page, list.row)).toBeVisible();
  await androidBack(page);
  // PTT still holds its answers.
  await expect(page.locator('[data-stack-layer="article"]:not([data-stack-parked])').filter({ hasText: 'Body of article 1195 by dave' })).toBeVisible({ timeout: 5000 });
  expect(await page.evaluate(() => window.__replyGate.held.length)).toBeGreaterThan(0);
  await releaseAll(page);
  await expect.poll(() => opened(page), { timeout: 15000 }).toBe(1195);
  await expect.poll(() => page.evaluate(() => !window.__app.articleGestures.stack.handingOff && window.__app.commandQueue.idle)).toBe(true);
  await expect(page.locator(MAIN)).toContainText('Body of article 1195 by dave');
  expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
});

test('a pull to refresh on the revealed list while PTT answers a Back during the open reads the list anew once PTT is back', async ({ page }) => {
  // A cold start under CI-like load takes most of the default minute.
  test.setTimeout(90000);
  const list = LISTS['the full list'];
  await backDuringOpen(page, list, WAITS['on the next article already'], 601);
  const row = layerCard(page, '[Talk] Filler 598');
  await expect(row).toBeVisible();
  await expect(row).not.toContainText('55');
  // PTT's list changed behind the layer: the reader sees it only on a refresh.
  await page.evaluate(() => { window.__threadServer.articles[598 - 1].score = 55; });
  // Once the slide has ended, as for any Back (mobile_stack_layer_actions):
  // the stack takes the revealed list's input from then on.
  await expect.poll(() => page.evaluate(() => !!window.__app.navigationStack.handoff)).toBe(true);
  await pullRevealed(page);
  expect(await page.evaluate(() => window.__replyGate.held.length)).toBeGreaterThan(0);
  await releaseAll(page);
  await expect.poll(() => page.evaluate(() => !window.__app.articleGestures.stack.handingOff && window.__app.commandQueue.idle), { timeout: 15000 }).toBe(true);
  await expect(listCards(page).filter({ hasText: '[Talk] Filler 598' })).toContainText('55', { timeout: 15000 });
  expect(await page.locator(MAIN).innerText()).not.toContain(list.next);
  expect((await recordedHints(page)).filter(h => NOT_FOLLOWED.test(h))).toEqual([]);
});

// PTT silent from the open's first key on: nothing shows where it is, so no
// key is sent for the Back beyond the repaints that ask. The list stays, with
// the message, and a pull to refresh brings PTT to it once PTT answers again.
test('a Back during an open PTT never answers keeps the list with the message and sends no key; a pull to refresh retries', async ({ page }) => {
  test.setTimeout(120000);
  const list = LISTS['the full list'];
  await backDuringOpen(page, list, WAITS['still on its way'], 601);
  const before = (await sent(page)).length;
  await expect(layerCard(page, list.row)).toBeVisible();
  await expect.poll(async () => (await recordedHints(page)).some(h => NOT_FOLLOWED.test(h)), { timeout: 15000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => ({ idle: window.__app.commandQueue.idle, held: window.__app.articleHold.held })), { timeout: 15000 }).toEqual({ idle: true, held: false });
  expect((await sent(page)).slice(before).join('').replaceAll('\f', '')).toBe('');
  await expect(layerCard(page, list.row)).toBeVisible();
  await releaseAll(page);
  const pulled = (await sent(page)).length;
  await pullRevealed(page);
  await expect.poll(() => page.evaluate(() => !window.__app.articleGestures.stack.handingOff && window.__app.commandQueue.idle && !window.__app.aidNavigation.active), { timeout: 15000 }).toBe(true);
  // Once PTT is on the list again the pull's own refresh reads it (`s`, then
  // the board's name): a tap is answered with "please wait" until that is done.
  await expect.poll(async () => (await sent(page)).slice(pulled), { timeout: 15000 }).toContain('s\f');
  await listActive(page);
  await listCards(page).filter({ hasText: '[Talk] Filler 598' }).locator('.listCardBody').tap();
  await expect(page.locator(MAIN)).toContainText('Body of article 598 by filler', { timeout: 15000 });
});
