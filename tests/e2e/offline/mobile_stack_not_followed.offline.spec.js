// PTT did not follow a Back (#346): an unexpected answer, or none within 5 s,
// keeps the revealed page with a message and every layer below it. No key is
// sent for a tap on it, and further Backs reveal the layers below at once.
// Dashboard -> board's article list -> article; no disconnect.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, feedRaw } = require('../helpers/replay');
const {
  boardList, bootDashboard, boardOpened, boardListEngaged, articleRead, holdBackReply, heldBack
} = require('../helpers/stack_routes');

const MESSAGE = /PTT 沒有跟著回到這一頁|PTT did not follow/;
const LIST_LAYER = '[data-stack-layer="articleList"]:not([data-stack-parked])';
const HOME_LAYER = '[data-stack-layer="home"]:not([data-stack-parked])';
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

async function keepsLayersThenRevealsBelow(page) {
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
  await expect(page.locator(ANY_LAYER)).toHaveCount(0, { timeout: 3000 });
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
