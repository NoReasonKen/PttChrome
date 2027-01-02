// Shared steps for replaying the stacked-page routes (scn-stack-*.json).
const { expect } = require('@playwright/test');
const { installPaintedFrameProbe, waitRectStable } = require('./layout');
const ptt = require('./ptt');
const { stopLimits } = require('./phone_ptt');
const { bootOffline, bootScenario, loadCassette, replayListCassette } = require('./replay');

// Steps fed once the route has settled before the `n`th `on` step: the jump
// right before that step syncs PTT's cursor to the selection, and the app sends
// it only with the next key.
const fedBefore = (cassette, on, n) => {
  let seen = 0;
  const at = cassette.steps.findIndex(step => step.on === on && ++seen === n);
  if (at < 0) throw new Error(`no ${n}th ${on} step`);
  return cassette.steps[at - 1].on === 'jump' ? at - 1 : at;
};

// The next-article card's own route to the next article (s<board>, its number,
// open). The route is taken directly with the number the recording opened and
// that row as the held list shows it, so PTT's list is checked for that row
// before Enter as the card's pull does (#361). (Replay answers each send at
// once, so the list's last page never settles into the card's snapshot.)
async function openNextArticle(page, cassette) {
  const first = await page.evaluate(() => window.__app.easyReading._articleKey);
  const route = cassette.steps.findIndex(step => step.on === 'raw' && /^s\w+\r/.test(atobText(step.send)));
  const num = cassette.steps.slice(route).find(step => step.on === 'jump').num;
  expect(await page.evaluate(async ([board, n]) => {
    const { rowToText } = await import('/src/js/comment_parse.js');
    const buf = window.__app.buf;
    const at = (buf.listLineNums || []).indexOf(n);
    const text = at < 0 ? '' : rowToText(buf.listLines[at]);
    return at >= 0 && window.__app.aidNavigation.openRow(board, { list: 'full', text, num: n }, () => {});
  }, ['C_Chat', num])).toBeTruthy();
  await page.waitForFunction(key => window.__app.aidNavigation.active === false && window.__app.easyReading._articleKey !== key, first);
}

const atobText = b64 => Buffer.from(b64, 'base64').toString('latin1');

// The real screen; a revealed stacked page is a second copy beside it.
const MAIN = '.main:not([data-stack-layer])';

// An easy-reading article list of C_Chat, idle, with a card per article
// (cchat-list-nav.json).
async function bootArticleList(page) {
  const nav = loadCassette('cchat-list-nav');
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true, useMouseBrowsing: true, mouseLeftClick: true });
  await replayListCassette(page, nav);
  await page.waitForFunction(() => window.__app.buf.pageState === 2);
  await ptt.applyPrefs(page, { easyReadingListPrefetchCount: 200 });
  await page.waitForFunction(() => window.__app.listSession.state === 'active' &&
    window.__app.commandQueue.idle && window.__app.buf.listLines.length > 50);
}

const homeBoard = loadCassette('scn-stack-home-board');
const boardList = loadCassette('scn-stack-boardlist-board');

const listActive = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.pageState === 2 && app.listSession.state === 'active' && app.commandQueue.idle && !app.buf._settleTimer;
});

const dashboardVisible = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.homeDashboard.state.visible === true && app.commandQueue.idle && !app.buf._settleTimer;
});

// Enough favorites for the dashboard to scroll; C_Chat is the recorded board.
const FAVORITES = [{ name: 'C_Chat', desc: 'recorded' }].concat(
  Array.from({ length: 40 }, (_, i) => ({ name: 'Fav' + i, desc: 'favorite ' + i })));

// The recorded dashboard, shown with FAVORITES.
async function bootDashboard(page, cassette = homeBoard) {
  await bootScenario(page, ptt, cassette);
  await page.evaluate((boards) => {
    const home = window.__app.homeDashboard;
    home._state.fetchedAt = Date.now();
    home._set({ boards });
  }, FAVORITES);
  await ptt.applyPrefs(page, cassette.meta.prefs);
  await page.evaluate(() => window.__app.onData('\x1b[H'));
  await dashboardVisible(page);
}

// The board search the dashboard (or the search key) sent reached C_Chat.
// The app skips the board's entry screen itself (an easy-reading behaviour), so a
// Space of our own is pressed only once that skip is over and left the screen
// to us: one that lands after the list shows pages it down, moving the
// selection off the recorded row (#112).
async function boardOpened(page) {
  await page.waitForFunction(() => {
    const app = window.__app;
    return !app.boardNoteSkip.active && app.commandQueue.idle && !app.buf._settleTimer &&
      (app.buf.isPassScreenNow() || app.buf.pageState === 2);
  });
  if (await page.evaluate(() => window.__app.buf.isPassScreenNow())) await ptt.sendKey(page, 'Space');
  await listActive(page);
}

const boardListEngaged = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.listRenderOwner === 'board-list' && app.boardListSession.state === 'active' &&
    app.commandQueue.idle && !app.buf._settleTimer;
});

// A board list engaged in smooth scrolling, the recorded board selected
// (scn-stack-boardlist-board.json; `route`: a copy of it with other answers).
// Background loading is off: the recording has no page of the board above the
// one it opened on, and PTT would seem silent when asked for it.
async function bootBoardList(page, route = boardList) {
  await bootScenario(page, ptt, route, { prefs: { easyReadingListPrefetchCount: 0 } });
  await boardListEngaged(page);
}

// The list card of an article in cchat-list-nav.json.
const ARTICLE_CARD = `${MAIN} .listCard[data-list-author="kylin936"] .listCardBody`;

// The article list, with ARTICLE_CARD scrolled into view and at rest.
async function bootArticleListAtCard(page) {
  await bootArticleList(page);
  await page.locator(ARTICLE_CARD).first().scrollIntoViewIfNeeded();
  await waitRectStable(page, ARTICLE_CARD);
}

// PTT's replies from now on wait until a page opened meanwhile has painted at
// rest, then arrive with a network's latency. A long fixed delay instead races
// the open's own step timeout on a slow runner (#50).
const holdRepliesUntilEntryRests = page => page.evaluate(() => {
  const send = window.__stubWSSent;
  const reply = data => setTimeout(() => send(data), 100);
  const held = [];
  let rested = false;
  window.__stubWSSent = data => rested ? reply(data) : held.push(data);
  const release = () => {
    rested = true;
    held.splice(0).forEach(reply);
  };
  const wait = () => {
    if (!window.__app.articleGestures.entry?.arrived) return requestAnimationFrame(wait);
    // One more frame, so the frame at rest is painted first.
    requestAnimationFrame(release);
  };
  requestAnimationFrame(wait);
});

// Every notice the app flashes from now on, in order.
const recordHints = page => page.evaluate(() => {
  window.__hints = [];
  const flash = window.__app.view.flashListHint.bind(window.__app.view);
  window.__app.view.flashListHint = (text, ...rest) => { window.__hints.push(text); return flash(text, ...rest); };
});
const recordedHints = page => page.evaluate(() => window.__hints);

// PTT never answers from now on.
const dropReplies = page => page.evaluate(() => {
  window.__stubWSSent = () => {};
});

// The leave was sent and its reply is being held.
const heldBack = page => expect.poll(() => page.evaluate(() => !!window.__heldBack)).toBe(true);

// Hold PTT's reply to the next leave (←) until the returned `release()`, which
// first waits for that leave: the app sends it from a timer after the slide,
// later than the frame that shows the page slid out.
//
// The app has its own limits on that reply: 5 s for the page to follow
// (page_stack.js#HANDOFF_TIMEOUT_MS), and under a second for a leave that is a
// step of a route, which then asks for a repaint. A slow machine can spend
// them on the steps made meanwhile. `untimed`, for a test that is not about
// those limits, stops them until the release (stopLimits).
//
// PTT reads its keys in order, so every later key, the repaint among them,
// waits behind the leave.
async function holdBackReply(page, { untimed = false } = {}) {
  if (untimed) await stopLimits(page);
  await page.evaluate((untimed) => {
    const send = window.__stubWSSent;
    const held = [];
    let released = false;
    window.__heldBack = null;
    window.__stubWSSent = (data) => {
      if (released || (!window.__heldBack && data.indexOf('\x1b[D') < 0)) return send(data);
      held.push(data);
      if (window.__heldBack) return;
      window.__heldBack = () => {
        const h = untimed && window.__app.articleGestures.stack.handoff;
        if (h) {
          h.sentAt = performance.now();
          h.step();
        }
        if (untimed) window.__startLimits?.();
        // What the app sends in reply to these joins them.
        while (held.length) send(held.shift());
        released = true;
      };
      // Ten minutes ahead, past any test. The handoff arms its wait after this.
      const h = untimed && window.__app.articleGestures.stack.handoff;
      if (h) h.sentAt = performance.now() + 600000;
    };
  }, untimed);
  return async () => {
    await heldBack(page);
    await page.evaluate(() => window.__heldBack());
  };
}

// Hold PTT's reply to every leave (←) until released, oldest first. PTT answers
// in the order it was sent to, so the keys sent behind a held leave wait with
// it, the app's repaint request among them. The app's own limits on PTT stand
// still from here to the release (stopLimits), the wait for the page included.
// Before a Back made after a release, call it again: the hold is installed
// once, the limits stop again. Each held leave records which stack layers were
// on screen when it was sent.
async function holdLeaves(page) {
  if (!await page.evaluate(() => !!window.__startLimits)) await stopLimits(page);
  await page.evaluate(() => {
    if (window.__heldLeaves) return;
    const send = window.__stubWSSent;
    const stack = window.__app.navigationStack;
    // For each held leave, the leave and the keys sent behind it.
    const held = window.__heldLeaves = [];
    window.__leaves = [];
    window.__stubWSSent = data => {
      if (data.indexOf('\x1b[D') < 0) return held.length ? held[held.length - 1].push(data) : send(data);
      // The main view counts once: its tab in view, not the strip or the other tabs.
      window.__leaves.push([...document.querySelectorAll('[data-stack-layer]:not([data-stack-parked]):not(.mainViewTabs, .mainViewPage[inert])')].map(el => el.dataset.stackLayer));
      held.push([data]);
      // Ten minutes ahead, past any test. The handoff arms its wait after this.
      if (stack.handoff) stack.handoff.sentAt = performance.now() + 600000;
    };
    window.__releaseLeave = thenHold => {
      if (stack.handoff) {
        stack.handoff.sentAt = performance.now();
        stack.handoff.step();
      }
      if (!thenHold) window.__startLimits?.();
      // What the app sends in reply to these joins them, or a later leave.
      const [keys] = held;
      while (keys.length) send(keys.shift());
      held.shift();
    };
  });
}
const heldLeaves = page => page.evaluate(() => window.__heldLeaves.length);
// PTT answers the oldest held leave and the keys behind it. `thenHold`: the app
// sends the next leave by itself, so the limits stand still until that one's
// release.
const releaseLeave = (page, { thenHold = false } = {}) => page.evaluate(thenHold => window.__releaseLeave(thenHold), thenHold);
// The stack layers on screen as each leave was sent.
const sentLeaves = page => page.evaluate(() => window.__leaves);

// Hold the first key sent to PTT that `held` (a RegExp) matches and, as PTT
// reads its keys in order, every key after it, until the returned `release()`
// sends them and lets later ones through. The page's `__heldSends` has the
// keys held so far.
async function holdSends(page, held) {
  await page.evaluate(source => {
    const send = window.__stubWSSent;
    const match = new RegExp(source);
    const keys = window.__heldSends = [];
    window.__stubWSSent = data => {
      if (!keys.length && !match.test(data)) return send(data);
      keys.push(data);
    };
    window.__releaseSends = () => {
      // What the app sends in reply to these joins them.
      while (keys.length) send(keys.shift());
      window.__stubWSSent = send;
    };
  }, held.source);
  return () => page.evaluate(() => window.__releaseSends());
}

const articleRead = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.pageState === 3 && app.easyReading.easyReadingReachedPageEnd && app.commandQueue.idle && !app.buf._settleTimer;
});

// The list also has articleHorizontalGestures. Wait for actual article entry
// and settled rendering before returning; loading the entire article is separate.
async function waitArticleOpened(page, { timeout = 15000 } = {}) {
  const deadline = performance.now() + timeout;
  await page.waitForFunction(() => {
    const app = window.__app;
    return app.buf.pageState === 3 && app.view.useEasyReadingMode &&
      app.commandQueue.idle && !app.buf.timerUpdate && !app.buf._settleTimer;
  }, null, { timeout });
  return waitRectStable(page, MAIN, { fullRect: true, timeout: Math.max(1, deadline - performance.now()) });
}

// Every painted frame from now on: is the old article on screen? Sampled just
// before paint (helpers/layout.js#installPaintedFrameProbe).
async function sampleFrames(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    window.__frames = [];
    const sample = () => {
      const main = document.querySelector('.main:not([data-stack-layer])');
      const underlay = document.querySelector('[data-article-exit-underlay]');
      const listShown = window.__app.buf.pageState === 2 && !!main.querySelector('.listBodyView');
      window.__frames.push({ left: Math.round(main.getBoundingClientRect().left), underlay: !!underlay, listShown });
      const done = window.__frames.length >= 600 || (!underlay && listShown && window.__frames.length >= 5);
      if (done) window.__paintedFrame.remove(sample);
    };
    window.__paintedFrame.add(sample);
  });
}

// The sampled frames where the old article comes back: it slides back over the
// revealed layer, or neither it nor the presented real list is on screen.
const framesBringingBackArticle = frames =>
  frames.filter((f, i) => f.underlay ? i > 0 && f.left < frames[i - 1].left - 1 : !f.listShown);

// Note whether any page is revealed from now on.
const watchReveals = page => page.evaluate(() => {
  window.__revealed = false;
  new MutationObserver(() => {
    if (document.querySelector('[data-stack-layer]:not([data-stack-parked]), [data-article-exit-underlay]')) window.__revealed = true;
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-stack-parked'] });
});
const revealedSinceWatch = page => page.evaluate(() => window.__revealed);

// Records each key reaching the key dispatch in window.__keys, as [key,
// whether a handoff was on]: a key made on a revealed page and its replay.
const recordKeys = page => page.evaluate(() => {
  const view = window.__app.view;
  const down = view.onKeyDown.bind(view);
  window.__keys = [];
  view.onKeyDown = e => {
    window.__keys.push([e.key, !!window.__app.articleGestures.stack.handingOff]);
    return down(e);
  };
});

// The folder cassette recorded a rebuild on the first Back. A retained
// parent already has both edges, so there are no return prefetch requests.
const withoutFolderReturnPrefetch = cassette => ({
  ...cassette, steps: cassette.steps.filter((_, index) => index !== 7 && index !== 8)
});

module.exports = {
  MAIN, ARTICLE_CARD, homeBoard, boardList, bootArticleList, bootArticleListAtCard, holdRepliesUntilEntryRests, dropReplies, recordHints, recordedHints, listActive, dashboardVisible, bootDashboard, boardOpened, boardListEngaged, bootBoardList,
  fedBefore, openNextArticle, holdBackReply, heldBack, holdLeaves, heldLeaves, releaseLeave, sentLeaves, holdSends, articleRead, waitArticleOpened,
  sampleFrames, framesBringingBackArticle, watchReveals, revealedSinceWatch, recordKeys, withoutFolderReturnPrefetch
};
