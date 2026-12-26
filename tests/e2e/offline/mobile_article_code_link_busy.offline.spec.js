// An article code (#AID) tapped in an easy-reading article while PTT still
// owes the answer to something else the reader asked for (#533): the jump does
// not start, a hint names what is running, that request ends as usual, and the
// same code works afterwards. Runs only in the offline-mobile project; the
// controlled PTTs are helpers/article_shortcut_search.js and, for the
// same-thread jump, helpers/thread_jump.js.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootNestedShortcutSearch, nativeBack, waitArticle, waitList, tapCard
} = require('../helpers/article_shortcut_search');
const { revealArticleDrawer } = require('../helpers/article_gestures');
const { FAR_BOARD, bootThreadBoard } = require('../helpers/thread_jump');
const { stopLimits, MAIN } = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { waitForSheetSettled } = require('../helpers/layout');

const i18n = (page, key) => page.evaluate(k => window.__i18n(k), key);

// Alpha, opened from its board's list, an animation; its text holds the code
// of Beta.
async function alpha(page, aidLinks = true) {
  await bootNestedShortcutSearch(page, { aidLinks, loggedIn: true, homeMenu: true, movies: ['Alpha'] });
  // The app guards system Back only once the reader has acted.
  await ptt.sendKey(page, 'ArrowLeft');
  await waitList(page, { has: ['Alpha topic', 'Delta topic'] });
  await tapCard(page, '[Talk] Alpha topic');
  await waitArticle(page, 'Alpha');
  await ready(page);
}

// The article is at rest and the app's time limits stand still.
async function ready(page) {
  await idle(page);
  await recordHints(page);
  await stopLimits(page);
}

const idle = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.commandQueue.idle && !app.buf._settleTimer && !app.buf.easyReadingFunctionMode;
});

// A finger on the code. 動畫 lays a copy of the article over it while it waits,
// and that copy's code is the one the finger meets.
const tap = (page, code) => page.locator(`a.aidLink[data-aid="${code.slice(1)}"]`).last().tap();

async function fromMore(page, key) {
  await page.locator('[data-key="__more"]').tap();
  await page.locator(`[data-key="${key}"]`).tap();
}

// stopLimits leaves the command queue's first wait (3 s for 動畫) and its hard
// limit running; a loaded machine spends them before the finger is down, and
// the request gives up under the tap. Both stand still while PTT is held.
const hold = page => page.evaluate(() => {
  const queue = window.__app.commandQueue;
  const set = queue._setTimeout;
  queue._setTimeout = () => 0;
  window.__restoreQueueLimits = () => { queue._setTimeout = set; };
  window.__shortcutServer.state.holdResponses = true;
});
const release = page => page.evaluate(() => {
  window.__restoreQueueLimits();
  window.__startLimits?.();
  window.__shortcutServer.releaseResponses();
});
const heldAnswers = page => page.evaluate(() => window.__shortcutServer.state.queuedResponses);
const sends = (page, log) => page.evaluate(log => window[log].length, log);
const sentSince = (page, log, from) => page.evaluate(([log, from]) => window[log].slice(from).join(''), [log, from]);
// The jump's own key: the search for the code tapped. The request's way back
// to the article sends the article's own code.
const jumpKeys = code => '#' + code + '\r';

const openSheet = page => page.locator('[data-sheet]');
const failures = async page => (await recordedHints(page)).filter(hint => hint.includes('失敗'));
const held = page => page.evaluate(() => window.__app.articleHold.held);

// Each first request: how it is asked for, the hint naming it, what shows once
// PTT answers, and the way back to the article.
const REQUESTS = {
  '文章資訊': {
    ask: async page => { await hold(page); await fromMore(page, '__postInfo'); },
    busy: 'postInfo_busy',
    result: page => expect(page.locator('[data-sheet="postInfo"]')).toBeVisible(),
    back: nativeBack
  },
  '動畫': {
    // The movie's later frames are drawn by the PTT's own clock, hold or not:
    // they would put the movie page over the code before the finger is down.
    ask: async page => {
      await page.evaluate(() => { window.__shortcutServer.state.movieFrameMs = 3600000; });
      await hold(page);
      await fromMore(page, '__articleMovie');
    },
    busy: 'articleMovie_busy',
    result: page => expect(page.locator('[data-article-movie-page]')).toBeVisible(),
    back: nativeBack
  },
  '搜尋作者': {
    ask: async page => {
      await revealArticleDrawer(page);
      await hold(page);
      await page.locator('[data-article-shortcut="author"]').tap();
    },
    busy: 'articleShortcutSearch_busy',
    result: page => waitList(page, { has: ['Alpha topic'], lacks: ['Delta topic'] }),
    back: nativeBack
  },
  '搜尋同標題': {
    ask: async page => {
      await revealArticleDrawer(page);
      await hold(page);
      await page.locator('[data-article-shortcut="thread"]').tap();
    },
    busy: 'articleShortcutSearch_busy',
    result: page => waitList(page, { has: ['Alpha topic'], lacks: ['Delta topic'] }),
    back: nativeBack
  }
};

test.describe('手機：等待 PTT 時點文章裡的代碼連結 (#533)', () => {
  for (const [name, request] of Object.entries(REQUESTS)) {
    test(`${name}: the code starts no jump, the request ends as usual, then the code works`, async ({ page }) => {
      await alpha(page);
      await request.ask(page);
      await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
      await expect(openSheet(page)).toHaveCount(0);
      const from = await sends(page, '__gestureSent');
      await tap(page, '#1gIeu-3B');
      const busy = await i18n(page, request.busy);
      await expect.poll(() => recordedHints(page)).toContain(busy);

      await release(page);
      await request.result(page);
      expect(await sentSince(page, '__gestureSent', from)).not.toContain(jumpKeys('1gIeu-3B'));
      expect(await failures(page)).toEqual([]);
      expect(await held(page)).toBe(false);

      await request.back(page);
      await waitArticle(page, 'Alpha');
      await idle(page);
      await tap(page, '#1gIeu-3B');
      await waitArticle(page, 'Beta');
    });
  }

  for (const [key, landsOn] of [['[', 40], [']', 1150]]) {
    test(`同標題 ${key}: the code starts no jump, the thread jump lands, then the code works`, async ({ page }) => {
      // Every article of the thread carries the code of its first one.
      const aid = aidOfThreadArticle(1);
      await bootThreadBoard(page, {
        open: 600,
        thread: FAR_BOARD.map(a => a.num === 1 ? a : { ...a, comments: [`→ erin: see #${aid} (Test)`] })
      });
      await ready(page);
      await revealArticleDrawer(page);
      // PTT's answers wait from the jump's first key until released.
      await page.evaluate(() => {
        const deliver = window.__app.onData.bind(window.__app);
        const waiting = window.__waiting = [];
        window.__app.onData = data => waiting.push(data);
        window.__answer = () => {
          window.__app.onData = deliver;
          window.__startLimits?.();
          waiting.splice(0).forEach(data => deliver(data));
        };
      });
      await page.locator(`[data-article-shortcut="${key}"]`).tap();
      await expect.poll(() => page.evaluate(() => window.__waiting.length)).toBeGreaterThan(0);
      const from = await sends(page, '__threadSent');
      await tap(page, '#' + aid);
      const busy = await i18n(page, 'threadJump_busy');
      await expect.poll(() => recordedHints(page)).toContain(busy);

      await page.evaluate(() => window.__answer());
      await expect.poll(() => page.locator(MAIN).innerText()).toContain(`Body of article ${landsOn} by`);
      await page.waitForFunction(() => !window.__app.threadJump.active);
      await idle(page);
      expect(await sentSince(page, '__threadSent', from)).not.toContain(jumpKeys(aid));
      expect(await failures(page)).toEqual([]);
      expect(await held(page)).toBe(false);

      await tap(page, '#' + aid);
      await expect.poll(() => page.locator(MAIN).innerText()).toContain('Body of article 1 by');
    });
  }

  test('a second code tapped during a code jump says so', async ({ page }) => {
    await alpha(page);
    await hold(page);
    await tap(page, '#1gIeu-3B');
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    const from = await sends(page, '__gestureSent');
    await tap(page, '#1gIeu-3B');
    await expect.poll(() => recordedHints(page)).toContain('AID 跳文中，請稍候…');
    await release(page);
    await waitArticle(page, 'Beta');
    expect((await sentSince(page, '__gestureSent', from)).match(/#1gIeu-3B\r/g)).toHaveLength(1);
  });

  test('a code without a board asks no board while another request waits', async ({ page }) => {
    await alpha(page, 'boardless');
    await REQUESTS['文章資訊'].ask(page);
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await tap(page, '#1gIeu-3B');
    const busy = await i18n(page, 'postInfo_busy');
    await expect.poll(() => recordedHints(page)).toContain(busy);
    await expect(page.locator('[data-aid-board-choice]')).toHaveCount(0);
    await release(page);
    await expect(page.locator('[data-sheet="postInfo"]')).toBeVisible();
  });

  // The board sheet covers the article, so a reader starts nothing under it;
  // the app's own work can. Stood in for by the search flag the gate reads.
  for (const choice of ['current', 'pick']) {
    test(`the board sheet's ${choice} choice starts no jump while something else waits`, async ({ page }) => {
      await alpha(page, 'boardless');
      await tap(page, '#1gIeu-3B');
      await waitForSheetSettled(page, 'aidBoardChoice');
      await page.evaluate(() => { window.__app.searchInFlight = true; });
      const from = await sends(page, '__gestureSent');
      await page.locator(`[data-aid-choice="${choice}"]`).tap();
      await expect.poll(() => recordedHints(page)).toContain('搜尋中，請稍候…');
      await expect(page.locator('[data-aid-board-choice]')).toHaveCount(0);
      await expect(page.locator('input[name="searchKeyword"]')).toHaveCount(0);
      expect(await sentSince(page, '__gestureSent', from)).toBe('');
    });
  }
});

// The thread board's code of article `num` (helpers/thread_jump.js, aids.c).
function aidOfThreadArticle(num) {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
  let aidu = (1790000000 + num * 3600) * 4096 + num;
  let out = '';
  for (let i = 0; i < 8; i++, aidu = Math.floor(aidu / 64)) out = chars[aidu % 64] + out;
  return out;
}
