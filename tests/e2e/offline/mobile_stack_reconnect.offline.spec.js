// A disconnect keeps the live layers (#348). The reader stays on their page
// under the connection alert; after the reconnect PTT is brought to that page
// by its address behind it, and each Back reveals the next layer at once and
// brings PTT there by the page route. The controlled PTT board is
// helpers/article_shortcut_search.js; the app, touch input and Back are real.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootNestedShortcutSearch, nestedSessionAfterLogin, waitArticle, waitList, waitIdle, tapCard
} = require('../helpers/article_shortcut_search');
const { bootOffline, waitScreenSettled, waitConnected } = require('../helpers/replay');
const { dashboardVisible, MAIN, recordHints, recordedHints } = require('../helpers/stack_routes');
const { reviewShot } = require('../helpers/shots');

const BOARD = { has: ['Alpha topic', 'Delta topic'] };
const MESSAGE = /PTT 沒有跟著回到這一頁|PTT did not follow/;
// The list a row was tapped on is kept as shown; PTT no longer lists the
// tapped article (list_session.js#_openNotLocated, #362).
const ARTICLE_GONE = /這篇文章已經不在列表中|That article is no longer in the list/;
// The main view's copy has a page per tab and the strip: its dashboard.
const SHOWN = kind => `[data-stack-layer="${kind}"]${kind === 'home' ? '[data-main-view-page="home"]' : ''}:not([data-stack-parked])`;
// The page kept over the disconnect. A route under way (or one that did not
// arrive) also holds the article PTT showed under its own cover, below it.
const KEPT = kind => page => page.locator(SHOWN(kind)).last();
const ANY_LAYER = '[data-stack-layer]:not([data-stack-parked])';
const RECONNECT = '#reactAlert button';

const pressBack = page => ptt.sendKey(page, 'ArrowLeft');

// Dashboard → board → Alpha, each page alive under the next. Articles end with
// their URL line, so each page knows its address.
async function openAlphaFromDashboard(page, { beforeOpen, ...options } = {}) {
  await bootNestedShortcutSearch(page, { loggedIn: true, homeMenu: true, urls: true, ...options });
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await page.evaluate(() => {
    const home = window.__app.homeDashboard;
    home._state.fetchedAt = Date.now();
    home._set({ boards: [{ name: 'Test', desc: 'controlled' }] });
  });
  await pressBack(page);
  await waitList(page, BOARD);
  await pressBack(page);
  await waitScreenSettled(page, { 0: '主功能表' });
  await dashboardVisible(page);
  await page.locator('#homeDashboard [data-home-board="Test"]').tap();
  await waitList(page, BOARD);
  await beforeOpen?.(page);
  await tapCard(page, '[Talk] Alpha topic');
  await waitArticle(page, 'Alpha');
}

const keptOffline = page => page.evaluate(() => window.__app.articleGestures.stack.keptOffline());
const handingOff = page => page.evaluate(() => window.__app.articleGestures.stack.handingOff);
const opened = page => page.evaluate(() => window.__shortcutServer.state.open.body);
const surface = page => page.evaluate(() => window.__shortcutServer.state.surface);
// What the app sent this session from `from` on, without the repaint requests.
const sent = (page, from = 0) => page.evaluate(from => window.__gestureSent.slice(from).join('').replace(/\f/g, ''), from);
const sentCount = page => page.evaluate(() => window.__gestureSent.length);

async function disconnect(page) {
  await page.evaluate(() => window.__stubWS.close());
  await expect(page.locator(RECONNECT, { hasText: 'Reconnect' })).toBeVisible();
}

// The reader taps Reconnect and logs in again; the session starts at the main
// menu with a fresh cursor.
async function reconnect(page, session = {}) {
  await page.locator(RECONNECT, { hasText: 'Reconnect' }).tap();
  await waitConnected(page);
  await nestedSessionAfterLogin(page, { homeMenu: true, urls: true, ...session });
}

// Every layer is real again: no layer shown, no handoff.
async function layersGone(page) {
  await expect(page.locator(ANY_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => handingOff(page)).toBe(false);
  await waitIdle(page);
}

async function keptAcrossDisconnect(page, kind) {
  await disconnect(page);
  await expect(KEPT(kind)(page)).toBeVisible();
  expect(await keptOffline(page)).toBe(true);
}

test('a disconnect on an article keeps it and the layers below; each Back after the reconnect reveals the next at once and brings PTT there', async ({ page }) => {
  await openAlphaFromDashboard(page);
  await keptAcrossDisconnect(page, 'article');
  await reconnect(page);
  // PTT is brought to Alpha behind its page, which then takes over.
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  expect(await opened(page)).toBe('Alpha');
  expect(await sent(page)).toMatch(/sTest\r[^]*#1gIeu-3A\r[^]*\r/);

  // Back reveals the list at once; PTT is brought to it with its cursor on
  // the article opened from it, not by PTT's own Back.
  let from = await sentCount(page);
  await pressBack(page);
  await expect(page.locator(SHOWN('articleList'))).toBeVisible({ timeout: 1000 });
  await layersGone(page);
  await waitList(page, BOARD);
  expect(await surface(page)).toBe('list');
  expect(await sent(page, from)).toMatch(/sTest\r[^]*#1gIeu-3A\r/);
  expect(await sent(page, from)).not.toContain('#1gIeu-3A\r\r');

  // Back reveals the dashboard at once; PTT is brought to the main menu.
  from = await sentCount(page);
  await pressBack(page);
  await expect(page.locator(SHOWN('home'))).toBeVisible({ timeout: 1000 });
  await layersGone(page);
  await dashboardVisible(page);
  expect(await surface(page)).toBe('main');
  expect(await sent(page, from)).not.toContain('sTest');
});

// The cards a list page shows, and its top card's place.
const cards = (page, root) => page.locator(root).evaluate(el => [...el.querySelectorAll('.listCard')].map(card => {
  const text = cls => card.querySelector('.' + cls)?.textContent.trim() ?? '';
  return { num: text('listCardNum'), title: text('listCardTitleText'), push: text('listCardPush'), mark: text('listCardMark') };
}));
const topEntry = (page, root) => page.locator(`${root} .listBodyView`).evaluate(el => {
  const top = el.getBoundingClientRect().top;
  const card = [...el.querySelectorAll('.listCard')].find(c => c.getBoundingClientRect().bottom > top + 1);
  return { num: card.querySelector('.listCardNum').textContent.trim(), offset: Math.round(card.getBoundingClientRect().top - top) };
});

// Every distinct set of cards the list page on top shows, frame by frame,
// and every rebuild of the list from PTT's rows.
async function watchList(page) {
  await page.evaluate(() => {
    const ls = window.__app.listSession;
    const log = window.__listLog = { rebuilds: 0, shown: new Set() };
    const rebuild = ls._rebuild;
    ls._rebuild = function(...args) {
      log.rebuilds++;
      return rebuild.apply(this, args);
    };
    const sample = () => {
      const layers = [...document.querySelectorAll('[data-stack-layer]:not([data-stack-parked])')];
      const root = layers.length ? layers[layers.length - 1] : document.querySelector('.main:not([data-stack-layer])');
      const shown = [...root.querySelectorAll('.listCard')].map(card =>
        `${card.querySelector('.listCardNum')?.textContent.trim() ?? ''}:${card.querySelector('.listCardPush')?.textContent.trim() ?? ''}`);
      if (shown.length) log.shown.add(shown.join(' '));
      if (!window.__listLogStop) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

test('Back to a list after the reconnect shows its layer as it was, whatever PTT\'s list now shows', async ({ page }) => {
  let before = null;
  await openAlphaFromDashboard(page, {
    pushCounts: true,
    beforeOpen: async page => { before = { cards: await cards(page, MAIN), top: await topEntry(page, MAIN) }; }
  });
  expect(before.cards.map(card => card.push)).toContain('10');
  await keptAcrossDisconnect(page, 'article');
  await reconnect(page, { pushCounts: true });
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  // PTT's list moves meanwhile: every article's push count changes.
  await page.evaluate(() => {
    for (const article of window.__shortcutServer.articles) article.push = 99;
  });
  await watchList(page);
  await pressBack(page);
  await expect(page.locator(SHOWN('articleList'))).toBeVisible({ timeout: 1000 });
  await layersGone(page);
  await waitList(page, BOARD);
  // PTT's list was drawn with the new counts; only its cursor matters.
  expect(await page.evaluate(() => {
    const buf = window.__app.buf;
    return Array.from({ length: buf.rows }, (_, row) => buf.getRowText(row, 0, buf.cols)).join('\n');
  })).toMatch(/\+?99 9\/01/);
  await page.waitForTimeout(800); // sleep-ok: a rebuild after the idle probe's wait would show by now
  const log = await page.evaluate(() => {
    window.__listLogStop = true;
    return { rebuilds: window.__listLog.rebuilds, shown: [...window.__listLog.shown] };
  });
  // The list is the one left, as left: the article just read reads as read.
  const asLeft = before.cards.map(card => card.title === '[Talk] Alpha topic' ? { ...card, mark: '' } : card);
  expect(await cards(page, MAIN)).toEqual(asLeft);
  expect(await topEntry(page, MAIN)).toEqual(before.top);
  expect(log.rebuilds).toBe(0);
  expect(log.shown).toEqual([asLeft.map(card => `${card.num}:${card.push}`).join(' ')]);
});

test('across an article-code jump, Back after the reconnect brings PTT to the article jumped from by its code', async ({ page }) => {
  await openAlphaFromDashboard(page, { aidLinks: true });
  const link = page.locator('#mainContainer a.aidLink', { hasText: '#1gIeu-3B' });
  await link.scrollIntoViewIfNeeded();
  await link.tap();
  await waitArticle(page, 'Beta');
  await waitIdle(page);
  await keptAcrossDisconnect(page, 'article');
  await reconnect(page, { aidLinks: true });
  await layersGone(page);
  await waitArticle(page, 'Beta');
  expect(await opened(page)).toBe('Beta');
  expect(await sent(page)).toContain('#1gIeu-3B\r');

  // Back reveals Alpha at once; PTT opens it by its code.
  let from = await sentCount(page);
  await pressBack(page);
  await expect(KEPT('article')(page)).toContainText('Alpha line', { timeout: 1000 });
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  expect(await opened(page)).toBe('Alpha');
  expect(await sent(page, from)).toMatch(/#1gIeu-3A\r[^]*\r/);

  // Back reveals the list at once, its cursor on Alpha.
  from = await sentCount(page);
  await pressBack(page);
  await expect(page.locator(SHOWN('articleList'))).toBeVisible({ timeout: 1000 });
  await layersGone(page);
  await waitList(page, BOARD);
  expect(await sent(page, from)).toMatch(/sTest\r[^]*#1gIeu-3A\r/);
  expect(await sent(page, from)).not.toContain('#1gIeu-3A\r\r');
});

test('a deleted article tapped on a list revealed after the reconnect says it is no longer listed and is not opened', async ({ page }) => {
  await openAlphaFromDashboard(page);
  await keptAcrossDisconnect(page, 'article');
  await reconnect(page, { deleted: ['1gIeu-3B'] });
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  // PTT answers nothing until the reader has tapped Beta on the revealed list.
  await page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
  await recordHints(page);
  const from = await sentCount(page);
  await pressBack(page);
  const list = page.locator(SHOWN('articleList'));
  await expect(list).toBeVisible({ timeout: 1000 });
  await list.locator('.listCard').filter({ hasText: '[Talk] Beta topic', hasNotText: 'Re:' })
    .locator('.listCardBody').tap();
  await page.evaluate(() => window.__shortcutServer.releaseResponses());
  await expect(page.locator('.ListHint')).toContainText(ARTICLE_GONE, { timeout: 10000 });
  await layersGone(page);
  await waitList(page, { has: ['Alpha topic'] });
  // PTT stays on the list: Beta was never opened.
  expect(await surface(page)).toBe('list');
  expect(await opened(page)).toBe('Alpha');
  expect(await sent(page, from)).toMatch(/sTest\r[^]*#1gIeu-3A\r/);
  expect(await sent(page, from)).not.toContain('#1gIeu-3A\r\r');
  // The list only lost Beta: nothing new is announced over the notice.
  expect(await recordedHints(page)).not.toContain('New articles');
});

// Dashboard → board → its digest → the item Delta, each page alive under the
// next.
async function openDeltaInDigest(page) {
  await openAlphaFromDashboard(page);
  await pressBack(page);
  await layersGone(page);
  await waitList(page, BOARD);
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__digest"]').tap();
  await expect.poll(() => surface(page)).toBe('gem');
  // List easy reading holds the digest before a card is tapped.
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    const ls = app.listSession;
    return ls.state === 'active' && ls._renderMode === 'buffer' && ls.isGemList() && app.commandQueue.idle;
  })).toBe(true);
  await waitIdle(page);
  await tapCard(page, 'Delta topic');
  await expect.poll(() => surface(page)).toBe('gemArticle');
  await waitArticle(page, 'Delta');
}

// A digest item (#325) copies its post, URL line included: the item is
// brought back by its digest address, through the board's digest, never as
// the post by that URL line.
test('a disconnect on a digest item brings PTT back to the item through the digest, not to the post it copies', async ({ page }) => {
  await openDeltaInDigest(page);
  await keptAcrossDisconnect(page, 'article');
  await reconnect(page);
  await layersGone(page);
  await waitArticle(page, 'Delta');
  expect(await surface(page)).toBe('gemArticle');
  expect(await sent(page)).toMatch(/sTest\r[^]*\t[^]*2\r[^]*\r/);
  expect(await sent(page)).not.toContain('#1gIeu-3D');
  // Still a digest item: read-only.
  await expect(page.locator('[data-key="__reply"]')).toBeDisabled();

  // Back reveals the digest at once; PTT is brought to it by the board and Tab.
  const from = await sentCount(page);
  await pressBack(page);
  await expect(page.locator(SHOWN('articleList'))).toBeVisible({ timeout: 1000 });
  await layersGone(page);
  await expect.poll(() => surface(page)).toBe('gem');
  expect(await page.evaluate(() => window.__app.listSession.isGemList())).toBe(true);
  expect(await sent(page, from)).not.toContain('#1gIeu-3D');
});

// The post 到原文 opened over a digest item (#325): Back reveals the item while
// PTT is brought to it through the digest, and the connection drops on the
// way. Nothing is said, the item is kept, and the reconnect brings PTT to it.
test('a disconnect during the Back from the post 到原文 opened keeps the digest item, quietly, and the reconnect brings PTT to it', async ({ page }) => {
  await openDeltaInDigest(page);
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__gemOrigin"]').tap();
  await expect.poll(() => surface(page)).toBe('article');
  await waitArticle(page, 'Delta');
  await waitIdle(page);
  await recordHints(page);
  await page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
  const from = await sentCount(page);
  await page.goBack();
  await expect.poll(() => sent(page, from)).toContain('sTest');
  await keptAcrossDisconnect(page, 'article');
  await expect(KEPT('article')(page)).toContainText('Delta');
  const failed = hints => hints.filter(hint => /回不到|原生畫面|PTT 沒有跟著|PTT did not follow|操作逾時/.test(hint));
  expect(failed(await recordedHints(page))).toEqual([]);
  await reconnect(page);
  await layersGone(page);
  await waitArticle(page, 'Delta');
  expect(await surface(page)).toBe('gemArticle');
  await expect(page.locator('[data-key="__reply"]')).toBeDisabled();
  expect(failed(await recordedHints(page))).toEqual([]);
});

test('a board PTT no longer opens leaves the kept page shown with the message', async ({ page }) => {
  await openAlphaFromDashboard(page);
  await keptAcrossDisconnect(page, 'article');
  await reconnect(page, { removedBoards: ['Test'] });
  await expect(page.locator('.ListHint')).toContainText(MESSAGE, { timeout: 10000 });
  await expect(KEPT('article')(page)).toBeVisible();
  expect(await handingOff(page)).toBe(true);
  expect(await sent(page)).not.toContain('#1gIeu-3A');
});

test('a second disconnect while PTT is being brought behind the page keeps everything for the next reconnect', async ({ page }) => {
  await openAlphaFromDashboard(page);
  await keptAcrossDisconnect(page, 'article');
  await reconnect(page);
  // PTT answers nothing to the route's first key; the connection drops again.
  await page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
  await expect.poll(() => page.evaluate(() => !!window.__app.articleGestures.stack.handoff?.routing)).toBe(true);
  await keptAcrossDisconnect(page, 'article');
  await expect(page.locator('.ListHint', { hasText: MESSAGE })).toHaveCount(0);
  await reconnect(page);
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  expect(await opened(page)).toBe('Alpha');
  // The list and the dashboard are still kept below.
  await pressBack(page);
  await expect(page.locator(SHOWN('articleList'))).toBeVisible({ timeout: 1000 });
  await layersGone(page);
  await waitList(page, BOARD);
});

// A login screen of PTT's, drawn as the new connection's first screen.
const showLoginScreen = (page, text) => page.evaluate(text => {
  const big5 = [...text].map(ch => {
    const c = ch.charCodeAt(0);
    return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
  }).join('');
  window.__app.onData('\x1b[H\x1b[2J' + big5);
}, text);
const loginOnTop = page => page.evaluate(() => window.__app.navigationStack.loginOnTop());
// The terminal is the page on top at the middle of the screen.
const terminalOnTop = page => page.evaluate(main => {
  const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  return !!hit && document.querySelector(main).contains(hit);
}, MAIN);

// Where the kept page shows through, in the page, at points across the
// viewport between `left` and `right`: the top and bottom edges, the App Bar,
// the strips between the bars and the terminal's grid (smaller than the app
// area), the toolbar and the middle. At each point the elements there are read
// from the top down to the first opaque one; a kept page's element among them
// shows. A translucent element does not hide what is under it. The kept page
// is its underlay, its layers, its comment bar and any text of its
// (`keptText`); they take no touch (inert, no pointer events), so they are
// made hit-testable meanwhile.
function keptAt({ keptText = 'Alpha', left = 0, right = innerWidth } = {}) {
  const roots = ':is(.stackUnderlay, [data-stack-layer], #commentBar)';
  const hittable = document.createElement('style');
  hittable.textContent = `${roots}, ${roots} * { pointer-events: auto !important; }`;
  document.head.appendChild(hittable);
  const inert = [...document.querySelectorAll(`${roots}[inert], ${roots} [inert]`)];
  for (const el of inert) el.inert = false;
  const opaque = el => {
    const style = getComputedStyle(el);
    const alpha = c => { const m = c.match(/rgba?\(([^)]+)\)/); return m ? Number(m[1].split(',')[3] ?? 1) : 0; };
    return style.visibility !== 'hidden' && Number(style.opacity) === 1 && (alpha(style.backgroundColor) === 1 || style.backgroundImage !== 'none');
  };
  const ownText = el => [...el.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('');
  const kept = el => !!el.closest('.stackUnderlay, [data-stack-layer]:not([data-stack-layer="login"]), #commentBar') ||
    ownText(el).includes(keptText);
  const h = innerHeight;
  const bar = document.getElementById('mobileAppBar')?.getBoundingClientRect();
  const toolbar = document.getElementById('mobileToolbar')?.getBoundingClientRect();
  const xs = { left: left + 2, middle: (left + right) / 2, right: right - 3 };
  const ys = {
    top: 2, appBar: bar ? bar.top + bar.height / 2 : 20, belowAppBar: bar ? bar.bottom + 4 : 70,
    upper: h / 4, centre: h / 2, lower: (3 * h) / 4,
    aboveToolbar: toolbar ? toolbar.top - 4 : h - 50, toolbar: toolbar ? toolbar.top + toolbar.height / 2 : h - 20, bottom: h - 3
  };
  const shows = {};
  for (const [yName, y] of Object.entries(ys)) {
    for (const [xName, x] of Object.entries(xs)) {
      for (const el of document.elementsFromPoint(x, y)) {
        if (kept(el)) {
          shows[`${yName}-${xName}`] = (el.id ? '#' + el.id : '') + '.' + [...el.classList].join('.');
          break;
        }
        if (opaque(el)) break;
      }
    }
  }
  hittable.remove();
  for (const el of inert) el.inert = true;
  return shows;
}
const installKeptAt = page => page.evaluate(`window.__keptAt = ${keptAt.toString()}`);
const keptShowing = async (page, options = {}) => {
  await installKeptAt(page);
  return page.evaluate(options => window.__keptAt(options), options);
};

// The login page caught halfway through sliding in: its slide paused there,
// where the kept page shows on it (right of its edge) and beside it.
const keptShowingMidSlide = async page => {
  await installKeptAt(page);
  return page.evaluate(async () => {
    const frozen = () => document.querySelector('[data-stack-layer="login"]');
    for (let i = 0; i < 60 && !frozen(); i++) await new Promise(resolve => requestAnimationFrame(resolve));
    if (!frozen()) return { missed: true };
    const slides = document.getAnimations().filter(animation => animation.transitionProperty === 'translate');
    for (const slide of slides) {
      slide.pause();
      slide.currentTime = slide.effect.getComputedTiming().duration / 2;
    }
    const edge = frozen().getBoundingClientRect().left;
    const result = { slides: slides.length, edge, on: window.__keptAt({ left: edge }), beside: window.__keptAt({ right: edge }) };
    for (const slide of slides) slide.play();
    return result;
  });
};

// The chrome around the screen: the App Bar's text, the toolbar's usable
// buttons, and whether the comment bar shows.
const chrome = page => page.evaluate(() => {
  const shown = el => !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' &&
    el.getBoundingClientRect().height > 0;
  return {
    appBar: document.getElementById('mobileAppBar')?.innerText.trim().replace(/\s+/g, ' '),
    toolbar: [...document.querySelectorAll('#mobileToolbar [data-key]')]
      .filter(b => shown(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true').map(b => b.dataset.key),
    commentBar: shown(document.getElementById('commentBar'))
  };
});
// An ordinary login's chrome (the test below).
const LOGIN_CHROME = { appBar: 'PTT', toolbar: ['__keys', '__more'], commentBar: false };

// What an ordinary login looks like, to compare with the login over a kept
// page (review screenshots only).
test('an ordinary login screen fills the app', async ({ page }) => {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await showLoginScreen(page, '您想刪除其他重複登入的連線嗎？[Y/n] ');
  await expect(page.locator(MAIN)).toContainText('重複登入');
  await expect(page.locator(ANY_LAYER)).toHaveCount(0);
  await reviewShot(page, 'login-ordinary');
  expect(await keptShowing(page)).toEqual({});
  expect(await chrome(page)).toEqual(LOGIN_CHROME);
});

test('PTT\'s login screens slide in over the kept page, take no Back, and slide away once logged in', async ({ page }) => {
  await openAlphaFromDashboard(page);
  await keptAcrossDisconnect(page, 'article');
  await page.locator(RECONNECT, { hasText: 'Reconnect' }).tap();
  await waitConnected(page);
  // Nothing reaches PTT from here until the login completes.
  await page.evaluate(() => {
    window.__out = [];
    window.__stubWSSent = data => { window.__out.push(data); };
  });
  await showLoginScreen(page, '您想刪除其他重複登入的連線嗎？[Y/n] ');
  // It slides in as a whole opaque page: only its edge moves over the kept
  // page, which shows beside it.
  const midSlide = await keptShowingMidSlide(page);
  expect(midSlide.missed).toBeUndefined();
  expect(midSlide.slides).toBeGreaterThan(0);
  expect(midSlide.edge).toBeGreaterThan(50);
  expect(midSlide.edge).toBeLessThan(await page.evaluate(() => innerWidth) - 50);
  expect(midSlide.on).toEqual({});
  expect(Object.keys(midSlide.beside).length).toBeGreaterThan(0);
  await expect.poll(() => loginOnTop(page)).toBe(true);
  // The login screen is the top page; the kept page stays below it.
  await expect.poll(() => terminalOnTop(page)).toBe(true);
  await expect(page.locator(MAIN)).toContainText('重複登入');
  await expect(page.locator('[data-article-exit-underlay]')).toHaveCount(1);
  await expect(KEPT('article')(page)).toBeAttached();
  // Once it has arrived, the whole screen is an ordinary login: nothing of
  // the kept page shows.
  await expect(page.locator('.stackLoginCovers')).toHaveCount(1);
  await reviewShot(page, 'login-on-top-after-reconnect');
  expect(await keptShowing(page)).toEqual({});
  expect(await chrome(page)).toEqual(LOGIN_CHROME);
  // Back, by key and by the system, does nothing.
  await pressBack(page);
  await page.goBack();
  await page.waitForTimeout(500); // sleep-ok: a Back would have sent or revealed by now
  expect(await page.evaluate(() => window.__out.join(''))).not.toContain('\x1b[D');
  expect(await loginOnTop(page)).toBe(true);
  expect(await terminalOnTop(page)).toBe(true);
  expect(await handingOff(page)).toBe(true);
  // Logged in: the login page slides away showing the last login screen,
  // frozen, never PTT's main menu, and reveals the kept page, behind which
  // PTT is brought to Alpha. PTT holds its answers until that is checked.
  await nestedSessionAfterLogin(page, { homeMenu: true, urls: true });
  await page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
  await expect.poll(() => loginOnTop(page)).toBe(false);
  const leaving = page.locator('[data-stack-layer="login"]');
  await expect(leaving).toContainText('重複登入');
  await expect(leaving).not.toContainText('主功能表');
  await expect(page.locator(MAIN).locator('#mainContainer')).toBeHidden();
  await expect.poll(() => terminalOnTop(page)).toBe(false);
  await page.evaluate(() => window.__shortcutServer.releaseResponses());
  await layersGone(page);
  await waitArticle(page, 'Alpha');
  expect(await opened(page)).toBe('Alpha');
  // The kept layers below are still there: Back reveals the list at once.
  await pressBack(page);
  await expect(page.locator(SHOWN('articleList'))).toBeVisible({ timeout: 1000 });
  await layersGone(page);
  await waitList(page, BOARD);
});
