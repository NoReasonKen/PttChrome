// PTT did not follow a Back (#346): an unexpected answer, or none within 5 s,
// keeps the revealed page with a message and every layer below it. No key is
// sent for a tap on it, and further Backs reveal the layers below at once.
// Dashboard -> board's article list -> article; no disconnect.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { waitRectStable } = require('../helpers/layout');
const { beginArticleTouch } = require('../helpers/article_gestures');
const { cassetteWithNewMail } = require('../helpers/new_mail_notice');
const { loadCassette, feedRaw, waitFed } = require('../helpers/replay');
const {
  MAIN, boardList, bootDashboard, boardOpened, boardListEngaged, articleRead, holdBackReply, heldBack, recordHints
} = require('../helpers/stack_routes');

const MESSAGE = /PTT 沒有跟著回到這一頁|PTT did not follow/;
const NOT_RUN = /PTT 尚未就緒|PTT was not ready/;
const LIST_LAYER = '[data-stack-layer="articleList"]:not([data-stack-parked])';
const HOME_LAYER = '[data-stack-layer="home"][data-main-view-page="home"]:not([data-stack-parked])';
const ANY_LAYER = '[data-stack-layer]:not([data-stack-parked])';

const pressBack = page => ptt.sendKey(page, 'ArrowLeft');

async function openArticle(page) {
  await bootDashboard(page, loadCassette('scn-stack-home-article-back'));
  await page.locator('#homeDashboard [data-home-board="C_Chat"]').tap();
  await boardOpened(page);
  for (let i = 0; i < 2; i++) await ptt.sendKey(page, 'ArrowUp');
  await ptt.sendKey(page, 'Enter');
  await articleRead(page);
}

// Every key sent to PTT from now on, in window.__out; `answer` false drops them.
const recordOut = (page, answer) => page.evaluate(answer => {
  const send = window.__stubWSSent;
  window.__out = [];
  window.__stubWSSent = data => {
    window.__out.push(data);
    if (answer) return send(data);
  };
}, answer);
const out = page => page.evaluate(() => window.__out.join(''));

// Tap the revealed list's first card, then expect nothing sent and the message
// shown again.
async function tapSendsNothing(page) {
  const before = await out(page);
  await page.evaluate(() => { window.__app.view.flashListHint('', 1); });
  await page.locator(`${LIST_LAYER} .listCard .listCardBody`).first().tap();
  await expect(page.locator('.ListHint')).toContainText(MESSAGE);
  expect(await out(page)).toBe(before);
}

async function keepsLayersThenRevealsBelow(page, { heldArticle = false } = {}) {
  await expect(page.locator(LIST_LAYER)).toBeVisible();
  await expect(page.locator('.ListHint')).toContainText(MESSAGE);
  await tapSendsNothing(page);
  expect(await page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(true);
  // The next Back shows the dashboard at once, and sends nothing.
  const before = await out(page);
  await pressBack(page);
  await expect(page.locator(HOME_LAYER)).toBeVisible({ timeout: 1000 });
  await expect(page.locator(LIST_LAYER)).toHaveCount(0);
  await expect(page.locator('.ListHint')).toContainText(MESSAGE);
  expect(await out(page)).toBe(before);
  // Nothing is left below the dashboard: PTT's own page takes over.
  await pressBack(page);
  // A failed route leaves the article PTT shows held (its cover), as any failed run does.
  if (heldArticle) await expect(page.locator(ANY_LAYER)).toHaveCount(1);
  else await expect(page.locator(ANY_LAYER)).toHaveCount(0, { timeout: 3000 });
  expect(await page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(false);
  expect(await out(page)).toBe(before);
}

test('an unexpected answer to Back keeps the layers below; Backs reveal them at once and send nothing', async ({ page }) => {
  await openArticle(page);
  await holdBackReply(page);
  await recordOut(page, true);
  await pressBack(page);
  await heldBack(page);
  await expect(page.locator(LIST_LAYER)).toBeVisible();
  // PTT answers with a board list instead of the article list.
  await feedRaw(page, Buffer.from(boardList.steps[0].recv, 'base64').toString('latin1'));
  await boardListEngaged(page);
  await keepsLayersThenRevealsBelow(page);
});

test('no answer to Back within 5 s keeps the layers below; Backs reveal them at once and send nothing', async ({ page }) => {
  await openArticle(page);
  await recordOut(page, false);
  await pressBack(page);
  await expect(page.locator(LIST_LAYER)).toBeVisible();
  await page.waitForTimeout(2000); // sleep-ok: still waiting well inside the bound
  await expect(page.locator('.ListHint')).toBeHidden();
  await expect(page.locator('.ListHint')).toBeVisible({ timeout: 6000 });
  await keepsLayersThenRevealsBelow(page);
});

// Pull-to-refresh on a stalled layer (#347): PTT is brought to the layer's page
// by the page route. The route is replaced by a stub that records the address
// asked for and ends as told; on arrival PTT shows the list the held Back
// answer drew, as it would after a real route.
const stubRoute = (page, arrives) => page.evaluate(arrives => {
  window.__bringing = [];
  window.__app.pageRoute.bring = (address, onEnd) => {
    window.__bringing.push(address);
    setTimeout(() => {
      if (arrives) window.__heldBack();
      setTimeout(() => onEnd(arrives
        ? { arrived: true, address, landing: null }
        : { arrived: false, reason: 'gone', stoppedAt: 'article-code' }), 300);
    }, 100);
    return true;
  };
}, arrives);

const pull = page => page.evaluate(() => window.__app.screenRefresh.refresh('pull'));

async function stallByTimeout(page) {
  await openArticle(page);
  await holdBackReply(page);
  await recordOut(page, true);
  await pressBack(page);
  await heldBack(page);
  await expect(page.locator('.ListHint')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('.ListHint')).toContainText(MESSAGE);
}

test('pull-to-refresh on a stalled layer brings PTT there, refreshes, and taps work again', async ({ page }) => {
  await stallByTimeout(page);
  await stubRoute(page, true);
  await pull(page);
  expect(await page.evaluate(() => window.__bringing)).toEqual([{ kind: 'articleList', board: 'C_Chat', anchor: '1guBsAqB', list: 'full' }]);
  // The real list takes over, and the app is no longer in the stalled state.
  await expect(page.locator(ANY_LAYER)).toHaveCount(0, { timeout: 8000 });
  expect(await page.evaluate(() => window.__app.articleGestures.stack.handingOff)).toBe(false);
  await expect(page.locator('.ListHint')).not.toContainText(MESSAGE);
  // The refresh began: its first key (parking PTT's cursor on the selection)
  // is sent now, where the route itself sent nothing through the stub.
  expect(await out(page)).not.toBe('');
});

test('pull-to-refresh where the page is gone keeps the layer, the message and the layers below', async ({ page }) => {
  await stallByTimeout(page);
  await stubRoute(page, false);
  await page.evaluate(() => window.__app.view.flashListHint('', 1));
  await pull(page);
  await expect(page.locator('.ListHint')).toContainText(MESSAGE, { timeout: 4000 });
  expect(await page.evaluate(() => window.__bringing.length)).toBe(1);
  await keepsLayersThenRevealsBelow(page, { heldArticle: true });
});

// 你有新信件 on the title row: while mail is unread, PTT draws the notice in
// the middle of every title row (helpers/new_mail_notice.js). On C_Chat it
// sits past col 60, inside the part of the title bar the app reads to tell a
// list from other pages. Mail arrives while the article is read; the reader
// swipes back and taps the same article on the revealed list while PTT's list
// is still on its way. PTT then answers with its list under the notice, and
// the tap opens the article at once: the list is presented, not stalled
// behind 「PTT 沒有跟著回到這一頁」 for the handoff's 5 s.
// The title row's cells on a red background: the notice's. Page-side, shared
// by the reads below and by the recorder.
const redCells = () =>
  window.__app.buf.lines[0].map((cell, col) => cell.getBg() === 1 ? col : -1).filter(col => col >= 0);
const redTitleCells = page => page.evaluate(redCells);

// The title row's red cells as the next frame from PTT is parsed
// (window.__redOfFrame). The tap's open is answered right after the list
// lands and repaints row 0 with the article, so reading the row afterwards
// can see the article's header instead of the list's.
const recordRedOfNextFrame = page => page.evaluate(source => {
  const red = new Function(`return (${source})`)();
  const onData = window.__app.onData;
  window.__redOfFrame = null;
  window.__app.onData = function (...args) {
    const result = onData.apply(this, args);
    if (!window.__redOfFrame) window.__redOfFrame = red();
    return result;
  };
}, redCells.toString());

// Mail already unread when the board opens: every title row carries the
// notice from boot (the owner's phone). Mail arriving later: only from the
// article's open on.
for (const variant of [
  { name: 'mail waiting before the board opens', from: 0 },
  { name: 'mail arriving while the article is read', from: 'open' }
]) test(`under 你有新信件 (${variant.name}), a card tapped on the list a swipe revealed opens the article without a stall`, async ({ page }) => {
  const recorded = loadCassette('scn-stack-home-article-back');
  const open = recorded.steps.findIndex(step => step.on === 'open');
  const back = recorded.steps.findIndex((step, i) => i > open && step.on === 'back');
  const mailed = cassetteWithNewMail(recorded, { from: variant.from === 'open' ? open : variant.from });
  // After the Back, PTT answers the same article's open again as it did the
  // first time (its jump is answered again by the replay).
  const cassette = { ...mailed, steps: [...mailed.steps.slice(0, back + 1), ...mailed.steps.slice(open, back + 1)] };
  const reopen = back + 1;

  await bootDashboard(page, cassette);
  await page.locator('#homeDashboard [data-home-board="C_Chat"]').tap();
  await boardOpened(page);
  // PTT's board list already carries the notice over the title bar's cols 60-61.
  if (variant.from === 0) expect(await redTitleCells(page)).toEqual(expect.arrayContaining([45, 60, 62]));
  const card = await page.evaluate(num => {
    const ls = window.__app.listSession;
    const idx = window.__app.buf.listLineNums.indexOf(num);
    const row = document.querySelector(`.main:not([data-stack-layer]) [data-row="${ls.headerRows() + ls._sequence().indexOf(idx)}"]`)?.closest('.listCard');
    return row && { author: row.dataset.listAuthor, title: row.dataset.listTitle };
  }, recorded.steps[open - 1].num);
  expect(card).toBeTruthy();
  const cardBody = root => `${root} .listCard[data-list-author="${card.author}"][data-list-title="${card.title}"] .listCardBody`;
  await page.locator(cardBody(MAIN)).first().scrollIntoViewIfNeeded();
  await waitRectStable(page, cardBody(MAIN));
  await page.locator(cardBody(MAIN)).first().tap();
  await articleRead(page);
  await waitFed(page, back);
  if (variant.from !== 0) expect(await redTitleCells(page)).toEqual([]);

  await recordHints(page);
  const release = await holdBackReply(page);
  const main = await waitRectStable(page, MAIN);
  const y = main.top + 100;
  const contact = await beginArticleTouch(page, { x: 20, y });
  await contact.move({ x: 36, y });
  await contact.move({ x: page.viewportSize().width - 20, y });
  await contact.release();
  await heldBack(page);
  // The release's own click stays suppressed briefly; a reader taps later.
  await page.waitForTimeout(450); // sleep-ok: past the release's click suppression
  await page.locator(cardBody(LIST_LAYER)).first().tap();
  await recordRedOfNextFrame(page);
  await release();
  const released = Date.now();
  await waitFed(page, back + 1);
  // PTT's list came back under the notice, over the title bar's cols 60-61.
  await expect.poll(() => page.evaluate(() => window.__redOfFrame !== null), { message: 'the list frame was parsed' }).toBe(true);
  expect(await page.evaluate(() => window.__redOfFrame)).toEqual(expect.arrayContaining([45, 60, 62]));

  // The tap's open reached PTT, or the stall dropped it first (its notices).
  const outcome = () => page.evaluate(([reopen, dropped]) => {
    const notices = (window.__hints || []).filter(hint => new RegExp(dropped).test(hint));
    if (notices.length) return 'dropped: ' + notices.join(' / ');
    return window.__replay.fed > reopen ? 'opened' : 'waiting';
  }, [reopen, `${MESSAGE.source}|${NOT_RUN.source}`]);
  await expect.poll(outcome, { timeout: 8000 }).not.toBe('waiting');
  expect(await outcome()).toBe('opened');
  expect(Date.now() - released).toBeLessThan(3000);
  await expect(page.locator(ANY_LAYER)).toHaveCount(0, { timeout: 5000 });
  await articleRead(page);
  await waitFed(page, cassette.steps.length - 1);
  expect(await page.evaluate(() => window.__hints)).not.toContainEqual(expect.stringMatching(MESSAGE));
});
