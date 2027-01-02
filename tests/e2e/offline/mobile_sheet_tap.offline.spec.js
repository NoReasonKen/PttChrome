const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { drawMainMenu } = require('../helpers/main_menu');
const { bootNestedShortcutSearch, waitList, waitArticle, waitIdle, tapCard } = require('../helpers/article_shortcut_search');
const { recordSends, markStep, sendsSince } = require('../helpers/step_sends');
const { waitForSheetSettled, waitRectStable } = require('../helpers/layout');
const { installPixivBridge, feedPixivArticle } = require('../helpers/pixiv_lookup');
const { nextPaint, touchAt, under, holdSheetEntrance, pressDuringEntrance, tapDuringEntrance } = require('../helpers/sheet_entrance');

// The finger is on Settings in 「更多」 while the sheet slides in; the end of the
// slide puts Log out under it.
async function contactSettingsDuringEntrance(page) {
  await bootOffline(page, ptt);
  await drawMainMenu(page);
  await holdSheetEntrance(page, 'more');
  await page.locator('[data-key="__more"]').tap();
  const finger = await pressDuringEntrance(page, { control: '[data-key="__settings"]', lands: '[data-key="__logout"]' });
  await page.evaluate(() => {
    window.__itemClicks = [];
    document.querySelectorAll('[data-sheet="more"] button.mobileSheetItem').forEach(button => {
      button.addEventListener('click', event => window.__itemClicks.push({
        key: button.dataset.key, trusted: event.isTrusted, activated: navigator.userActivation.isActive,
      }));
    });
  });
  return finger;
}

test('a touch on Settings keeps its action when the entrance moves Log out under the finger', async ({ page }) => {
  const finger = await contactSettingsDuringEntrance(page);
  await finger.finish();
  await finger.lift();
  await expect(page.locator('.PrefModal')).toBeVisible({ timeout: 3000 });
  await expect(page.locator('[data-key="__logoutAsk"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__itemClicks)).toEqual([
    { key: '__settings', trusted: false, activated: true },
  ]);
  await expect(page.locator('[data-sheet="more"]')).toHaveCount(0);
  await page.locator('.PrefModal').screenshot({
    path: test.info().outputPath('settings-after-early-touch.png'), animations: 'disabled',
  });
});

test('moving a Settings contact does not activate either menu action', async ({ page }) => {
  const finger = await contactSettingsDuringEntrance(page);
  await finger.finish();
  await finger.move(35);
  await finger.lift();
  await expect(page.locator('.PrefModal')).toHaveCount(0);
  await expect(page.locator('[data-key="__logoutAsk"]')).toHaveCount(0);
  await expect(page.locator('[data-sheet="more"]')).toBeVisible();
});

test('a cancelled contact does not disable protection for the next touch', async ({ page }) => {
  const finger = await contactSettingsDuringEntrance(page);
  await finger.cancel();
  await finger.press();
  await finger.finish();
  await finger.lift();
  await expect(page.locator('.PrefModal')).toBeVisible({ timeout: 3000 });
  await expect(page.locator('[data-key="__logoutAsk"]')).toHaveCount(0);
});

test('two contacts cancel the action and leave the next single touch working', async ({ page }) => {
  const finger = await contactSettingsDuringEntrance(page);
  await finger.second();
  await finger.lift();
  expect(await page.evaluate(() => window.__itemClicks)).toEqual([]);
  await finger.press();
  await finger.finish();
  await finger.lift();
  await expect(page.locator('.PrefModal')).toBeVisible();
  expect(await page.evaluate(() => window.__itemClicks.map(click => click.key))).toEqual(['__settings']);
});

for (const input of ['touch', 'mouse', 'Enter', 'Space']) {
  test(`stable Settings activation by ${input} stays native and happens once`, async ({ page }) => {
    await bootOffline(page, ptt);
    await drawMainMenu(page);
    await page.locator('[data-key="__more"]').tap();
    const settings = page.locator('[data-key="__settings"]');
    await expect(page.locator('.mobileSheetContent:has([data-sheet="more"])'))
      .toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
    await settings.evaluate(button => {
      window.__nativeClicks = [];
      button.addEventListener('click', event => window.__nativeClicks.push(event.isTrusted));
    });
    if (input === 'touch') await settings.tap();
    else if (input === 'mouse') await settings.click();
    else {
      await settings.focus();
      await page.keyboard.press(input);
    }
    await expect(page.locator('.PrefModal')).toBeVisible();
    expect(await page.evaluate(() => window.__nativeClicks)).toEqual([true]);
  });
}

test('scrolling the menu remains native and does not activate an item', async ({ page }) => {
  await bootOffline(page, ptt);
  await drawMainMenu(page);
  await page.addStyleTag({ content: '.mobileSheetScroll { max-height: 80px; }' });
  await page.locator('[data-key="__more"]').tap();
  await expect(page.locator('.mobileSheetContent:has([data-sheet="more"])'))
    .toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  const viewport = page.locator('[data-sheet="more"] .mobileSheetScroll');
  const rect = await viewport.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height - 10 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  for (let dy = 10; dy <= 60; dy += 10) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: point.x, y: point.y - dy }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('.PrefModal')).toHaveCount(0);
  await expect(page.locator('[data-key="__logoutAsk"]')).toHaveCount(0);
});

// The other sheets' controls keep the finger's choice the same way.

async function bootList(page) {
  await bootNestedShortcutSearch(page, { startAtMain: true, readMarks: true });
  await ptt.applyPrefs(page, { enableEasyReading: true, easyReadingListPrefetchCount: 0 });
  await page.evaluate(() => {
    const server = window.__shortcutServer;
    server.state.surface = 'list';
    window.__app.onData(server.frame(true));
  });
  await waitList(page, { has: ['Alpha topic', 'Beta topic'] });
  await listQuiet(page);
  await recordSends(page);
}

// The list's own reads are over: what is sent afterwards is the step's.
async function listQuiet(page) {
  let last = -1;
  await expect.poll(async () => {
    const n = await page.evaluate(() => {
      const app = window.__app;
      return app.listSession.state === 'active' && app.commandQueue.idle && !app.searchInFlight && !app.markAllReadInFlight
        ? window.__gestureSent.length : -1;
    });
    const quiet = n >= 0 && n === last;
    last = n;
    return quiet;
  }, { intervals: [400] }).toBe(true);
}

const sheet = (page, key) => page.locator(`[data-sheet="${key}"]`);
const readAnswers = page => page.evaluate(() => window.__shortcutServer.state.readAnswers.slice());
// Without the jumps to a row's number that put PTT's cursor on the article selected.
const keysSince = async (page, mark) => (await sendsSince(page, mark)).map(keys => keys.replace(/\f/g, ''))
  .filter(keys => keys && !/^\d+\r$/.test(keys));

// Opens a sheet from 「更多」, its slide held.
async function openHeldFromMore(page, entry, key) {
  await page.locator('[data-key="__more"]').tap();
  await waitForSheetSettled(page, 'more');
  await holdSheetEntrance(page, key);
  await page.locator(`[data-key="${entry}"]`).tap();
  await expect(sheet(page, 'more')).toHaveCount(0);
}

const READ = answer => `[data-sheet="markReadChoice"] [data-mark-read="${answer}"]`;

for (const [answer, below, keys] of [
  ['U', 'V', ['v', 'u\r']],
  ['V', 'W', ['v', 'v\r']],
  ['W', 'cancel', ['v', 'w\r']],
  ['cancel', null, []],
]) {
  test(`the read-state sheet: a touch on ${answer} while it slides in runs ${answer}, not what the slide moves under the finger`, async ({ page }) => {
    await bootList(page);
    await openHeldFromMore(page, '__markAllRead', 'markReadChoice');
    const mark = await markStep(page);
    await tapDuringEntrance(page, { control: READ(answer), lands: below && READ(below) });
    await expect(sheet(page, 'markReadChoice')).toHaveCount(0);
    const answers = answer === 'cancel' ? [] : [answer.toLowerCase()];
    await expect.poll(() => readAnswers(page)).toEqual(answers);
    await listQuiet(page);
    expect(await readAnswers(page)).toEqual(answers);
    expect(await keysSince(page, mark)).toEqual(keys);
  });
}

for (const [what, disturb] of [
  ['moves away', finger => finger.move(35)],
  ['is joined by a second one', finger => finger.second()],
]) {
  test(`the read-state sheet: a finger that ${what} runs no answer, and the next touch works`, async ({ page }) => {
    await bootList(page);
    await openHeldFromMore(page, '__markAllRead', 'markReadChoice');
    const mark = await markStep(page);
    const finger = await pressDuringEntrance(page, { control: READ('U'), lands: READ('V') });
    await finger.finish();
    await disturb(finger);
    await finger.lift();
    // Now at rest: the finger's place is V's.
    await finger.press();
    await finger.lift();
    await expect.poll(() => readAnswers(page)).toEqual(['v']);
    await listQuiet(page);
    expect(await keysSince(page, mark)).toEqual(['v', 'v\r']);
  });
}

// What the search sheet's radios and box went through.
const watchChanges = (page, key) => page.evaluate(key => {
  window.__changes = [];
  document.querySelector(`[data-sheet="${key}"]`).addEventListener('change', event => {
    if (event.target.type !== 'text') window.__changes.push([event.target.value, event.target.checked]);
  }, true);
}, key);
const CHIP = kind => `[data-sheet="search"] .searchKindItem:has(input[value="${kind}"]) label`;

test('the search sheet: a touch on a kind while it slides in picks that kind, once', async ({ page }) => {
  await bootList(page);
  await holdSheetEntrance(page, 'search');
  await page.locator('[data-key="__search"]').tap();
  const finger = await pressDuringEntrance(page, { control: CHIP('author'), lands: CHIP('mark') });
  await watchChanges(page, 'search');
  await finger.finish();
  await finger.lift();
  await expect(page.locator('[data-sheet="search"] input[value="author"]')).toBeChecked();
  await expect(page.locator('[data-sheet="search"] .searchKindItem input:checked')).toHaveCount(1);
  expect(await page.evaluate(() => window.__changes)).toEqual([['author', true]]);
  // Picking a kind puts the cursor in the text field.
  await expect(page.locator('[data-sheet="search"] input[name="searchKeyword"]')).toBeFocused();
  // At rest a kind's own click does it, once.
  await page.locator(CHIP('push')).tap();
  await expect(page.locator('[data-sheet="search"] input[value="push"]')).toBeChecked();
  expect(await page.evaluate(() => window.__changes)).toEqual([['author', true], ['push', true]]);
});

test('the search sheet: a touch on the 排除 box while it slides in ticks it, once; so do its words', async ({ page }) => {
  await bootList(page);
  await page.locator('[data-key="__search"]').tap();
  await waitForSheetSettled(page, 'search');
  await page.locator(CHIP('author')).tap();
  await page.locator('[data-sheet="search"] input[name="searchKeyword"]').fill('alice');
  await page.keyboard.press('Enter');
  await expect(sheet(page, 'search')).toHaveCount(0);
  await waitList(page, { has: ['Alpha topic'], lacks: ['Delta topic'] });
  await listQuiet(page);
  const box = page.locator('[data-search-exclude] input');
  for (const control of ['[data-search-exclude] input', '[data-search-exclude] label']) {
    await holdSheetEntrance(page, 'search');
    await page.locator('[data-key="__search"]').tap();
    const finger = await pressDuringEntrance(page, { control });
    await watchChanges(page, 'search');
    await finger.finish();
    await finger.lift();
    await expect(box).toBeChecked();
    expect(await page.evaluate(() => window.__changes.map(change => change[1]))).toEqual([true]);
    await page.goBack();
    await expect(sheet(page, 'search')).toHaveCount(0);
  }
});

test('the article-code sheet: a touch on Cancel while it slides in closes it and sends nothing', async ({ page }) => {
  await bootList(page);
  await openHeldFromMore(page, '__aidJump', 'aidJump');
  const mark = await markStep(page);
  await tapDuringEntrance(page, { control: '[data-aid-jump] button[type="button"]' });
  await expect(sheet(page, 'aidJump')).toHaveCount(0);
  await listQuiet(page);
  expect(await keysSince(page, mark)).toEqual([]);
});

test('a touch on a greyed entry does not run the entry the slide moves under the finger', async ({ page }) => {
  await bootList(page);
  await page.locator('[data-key="__more"]').tap();
  await waitForSheetSettled(page, 'more');
  await page.locator('[data-key="__digest"]').tap();
  await expect.poll(() => page.evaluate(() => window.__shortcutServer.state.surface)).toBe('gem');
  await waitIdle(page);
  await tapCard(page, 'Delta topic');
  await waitArticle(page, 'Delta');
  await holdSheetEntrance(page, 'more');
  await page.locator('[data-key="__more"]').tap();
  // In a digest item 「文章資訊」 is greyed; 「選取」 below it is not.
  const greyed = '[data-sheet="more"] [data-key="__postInfo"]';
  const below = '[data-sheet="more"] [data-key="__select"]';
  await expect(page.locator(greyed)).toBeDisabled();
  const finger = await pressDuringEntrance(page, { control: greyed, lands: below });
  await page.evaluate(below => {
    window.__belowClicks = 0;
    document.querySelector(below).addEventListener('click', () => { window.__belowClicks += 1; });
  }, below);
  await finger.finish();
  await finger.lift();
  await nextPaint(page);
  expect(await page.evaluate(() => window.__belowClicks)).toBe(0);
  // The next touch there, on the entry at rest, runs it.
  await finger.press();
  await finger.lift();
  await expect(sheet(page, 'more')).toHaveCount(0);
  expect(await page.evaluate(() => window.__belowClicks)).toBe(1);
});

// This sheet shows at once, without a slide: what moves its cards is the other
// result coming in.
test('the Pixiv sheet: a touch on a result opens that page when the other result moves it away', async ({ page }) => {
  await installPixivBridge(page);
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enablePixivLookup: true, enableEasyReading: true });
  await feedPixivArticle(page);
  await page.context().route('https://www.pixiv.net/**', route => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.locator('#mainContainer [data-pixiv-id="65964428"]').first().tap();
  await page.waitForFunction(() => window.__pixivRequests.filter(x => x.op === 'pixivLookup').length === 2);
  // A whole phone's height, set once the article (drawn for 24 rows) is open: the sheet still has room to grow.
  await page.setViewportSize({ width: 411, height: 840 });
  const reply = (kind, result) => page.evaluate(([kind, result]) =>
    window.__pixivReply(window.__pixivRequests.find(x => x.op === 'pixivLookup' && x.kind === kind), result), [kind, result]);
  await reply('user', { imageError: true });
  const user = '[data-pixiv-kind="user"] a';
  await expect(page.locator(user)).toBeVisible();
  const rect = await waitRectStable(page, user);
  const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  expect((await under(page, { control: user, point })).control, 'the finger goes down on the user').toBe(true);
  const finger = await touchAt(page, point);
  await finger.press();
  await reply('artwork', { name: 'Artwork', author: 'Author', description: 'Words. '.repeat(60), imageError: true });
  await expect(page.locator('[data-pixiv-kind="artwork"] a')).toBeVisible();
  await nextPaint(page);
  expect((await under(page, { control: user, point })).control, 'the other result moved it away').toBe(false);
  const opened = page.context().waitForEvent('page', { timeout: 15000 });
  await finger.lift();
  expect((await opened).url()).toBe('https://www.pixiv.net/users/65964428');
});
