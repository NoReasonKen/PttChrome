// Replying and posting from easy reading on the phone (#208, docs/compose.md):
// the toolbar's reply and post buttons and the article's `y` key ask PTT first
// (the probe), open the writing page, and send the written text through PTT's
// own screens. Real browser, real React layer, real CommandQueue; only the
// WebSocket is a stub.
//
// PTT here is upstream pttbbs itself: the frames are the source-derived screens
// of tools/ptt-src-screens (tests/unit/fixtures/ptt_src_screens/compose_flow_*,
// docs/ptt-src-screens.md), made by sending these very keys to the real
// program. The fake answers a send with the scene's next frame only when the
// bytes are the ones the scene sent, so a wrong, missing or extra answer stalls
// the run and fails the case. Any other send (list easy reading's jumps and
// redraw requests) gets the screen PTT shows redrawn.
//
// The unit tests pin the session's state machine (tests/unit/compose_session,
// compose_flow, compose_screen); this spec guards the half they cannot reach:
// the entrances, the writing page, the overlays, and that PTT's screens never
// show (the native grid guard judges every frame on offline-mobile).
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');

const SCENES = path.join(__dirname, '../../unit/fixtures/ptt_src_screens');
const scene = (name) => JSON.parse(fs.readFileSync(path.join(SCENES, name + '.json'), 'utf8'));
const replyFx = scene('compose_flow_reply');
const postFx = scene('compose_flow_post');
// The probe's way back: q at the reply destination then Enter to the article;
// Ctrl-C at the category and at the empty title for a post.
const abortFx = scene('compose_flow_abort');
// The quote PTT's own editor makes (stage 2, right after the probe): the reply
// again with y⏎ at the quote question, read, then left without saving.
const quoteFx = scene('compose_quote_reply');

// A frame by its name, or by its index for the scene's unnamed frames.
const frameIndex = (fx, name) => {
  const i = typeof name === 'number' ? name : fx.frames.findIndex((f) => f.name === name);
  if (i < 0) throw new Error(`no frame ${name}`);
  return i;
};
// The whole screen once frame `name` is drawn: the scene's bytes from its first
// frame (which clears the screen) up to that one.
const screenAt = (fx, i) => fx.frames.slice(0, i + 1).map((f) => f.bytes).join('');
const screenOf = (fx, name) => screenAt(fx, frameIndex(fx, name));
// The scene's frames after `from` up to `to`, each with the keys that draw it.
const stepsOf = (fx, from, to) => {
  const a = frameIndex(fx, from);
  const b = frameIndex(fx, to);
  const out = [];
  for (let i = a + 1; i <= b; ++i)
    out.push({ keys: fx.frames[i].keys, bytes: fx.frames[i].bytes, screen: screenAt(fx, i) });
  return out;
};
const keysOf = (steps) => steps.map((s) => s.keys);

const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);
const byKey = (page, k) => page.locator(`#mobileToolbar [data-key="${k}"]`);

// Draw `start` and answer as PTT: a send equal to the next step's keys draws
// that step (once armed); anything else redraws the screen shown.
async function installPtt(page, start) {
  await page.evaluate((screen) => {
    const fake = { steps: [], at: 0, armed: false, screen, matched: [], other: [] };
    window.__fakePtt = fake;
    const feed = (data) => setTimeout(() => window.__app.onData(data), 10);
    window.__stubWSSent = (s) => {
      // Telnet negotiation and window size.
      if (s.charCodeAt(0) === 0xff) return;
      const next = fake.steps[fake.at];
      if (fake.armed && next && s === next.keys) {
        fake.at++;
        fake.matched.push(s);
        fake.screen = next.screen;
        feed(next.bytes);
        return;
      }
      fake.other.push(s);
      feed(fake.screen);
    };
    window.__app.onData(screen);
  }, start);
}

// Queue `steps` and let them be answered from now on.
const arm = (page, steps) =>
  page.evaluate((list) => {
    const fake = window.__fakePtt;
    fake.steps.push(...list);
    fake.armed = true;
  }, steps);

const fake = (page) =>
  page.evaluate(() => {
    const f = window.__fakePtt;
    return { at: f.at, total: f.steps.length, matched: f.matched.slice(), other: f.other.slice() };
  });

// Every queued step was answered, and the wire and the screen are quiet. On a
// timeout the message names the step PTT is waiting on and what came instead.
async function allAnswered(page) {
  try {
    await page.waitForFunction(() => window.__fakePtt.at === window.__fakePtt.steps.length, null, { timeout: 20000 });
  } catch (e) {
    const f = await fake(page);
    throw new Error(`PTT is still waiting at step ${f.at} of ${f.total}: ` + JSON.stringify(f));
  }
}

// Forget what was sent so far: what follows belongs to the action under test.
const clearSent = (page) =>
  page.evaluate(() => {
    window.__fakePtt.matched.length = 0;
    window.__fakePtt.other.length = 0;
  });

const quiet = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.commandQueue.idle && !app.buf.timerUpdate && !app.buf._settleTimer;
  });

const listActive = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.listSession.state === 'active' && app.commandQueue.idle && !app.buf._settleTimer;
  });

const articleShown = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.buf.pageState === 3 && app.buf.startedEasyReading && app.view.useEasyReadingMode &&
      !app.buf.easyReadingFunctionMode && app.commandQueue.idle && !app.buf._settleTimer;
  });

async function boot(page) {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  // The guard judges frames only once logged in (it watches for the main menu).
  await page.evaluate(() => {
    window.__nativeGridGuard.loggedIn = true;
    window.__nativeGridGuard.reset();
  });
}

const guardHits = (page) => page.evaluate(() => window.__nativeGridGuard.hits.length);

// The board's list with the cursor on article 1, presented by list easy
// reading; then Enter opens the article in easy reading.
async function openArticle(page) {
  const article = frameIndex(replyFx, 'article');
  // The frame before the article: the list after `1⏎`, its cursor on article 1.
  await installPtt(page, screenAt(replyFx, article - 1));
  await listActive(page);
  await arm(page, stepsOf(replyFx, article - 1, 'article'));
  await ptt.sendKey(page, 'Enter');
  await allAnswered(page);
  await articleShown(page);
  await clearSent(page);
}

// The probe of a reply as PTT answers it: the destinations, q back to the
// list, Enter to the article again.
const replyProbe = () => stepsOf(abortFx, 'article', 'reopened');
// The Y quote fetched from PTT's editor once the writing page is open.
const replyQuote = () => stepsOf(quoteFx, 'article', 'reopened');

// Send opens the options step; its confirm hands the text to the session.
const sendThroughStep = async (page) => {
  await page.getByRole('button', { name: await label(page, 'composePage_send') }).tap();
  await page.getByRole('button', { name: await label(page, 'composePage_sendConfirm') }).tap();
};

const page$ = {
  text: (page) => page.locator('textarea[name="composeText"]'),
  title: (page) => page.locator('input[name="composeTitle"]'),
};

test.describe('compose from easy reading (offline, upstream PTT screens)', () => {
  test('a reply from the toolbar asks PTT, opens the writing page and goes through every reply screen', async ({ page }) => {
    await boot(page);
    await openArticle(page);
    const probe = replyProbe();
    const quote = replyQuote();
    const send = stepsOf(replyFx, 'article', 'list-after');
    await arm(page, [...probe, ...quote]);

    await byKey(page, '__reply').tap();
    // The writing page opens once PTT has answered and is back on the article;
    // the page then fetches PTT's own quote from its editor.
    const quoteYes = page.getByRole('button', { name: await label(page, 'composePage_quote'), exact: true });
    await expect(quoteYes).toBeVisible();
    await allAnswered(page);
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote)]);
    await quoteYes.tap();
    // PTT's quote, as its editor showed it: the attribution and ": " lines.
    await expect(page$.text(page)).toHaveValue(/之銘言/);
    await expect(page$.text(page)).toHaveValue(/^: /m);
    await expect(page$.title(page)).toHaveValue('Re: [問題] 第一篇測試文章');
    await page$.text(page).fill('answer');

    await arm(page, send);
    await sendThroughStep(page);
    await allAnswered(page);
    // Board (f), keep PTT's title (y), PTT's own quote no (n), the text, save,
    // the result's key: the keys the upstream scene was made with.
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote), ...keysOf(send)]);
    expect(keysOf(send)).toEqual(['y', 'f\r', 'y\r', 'n\r', 'answer', '\x18', 's\r', ' ']);
    await expect(page.locator('.ListHint')).toContainText(await label(page, 'composePage_doneReply'));
    // PTT returns to the article list, which list easy reading presents.
    await listActive(page);
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
    expect(await page.evaluate(() => window.__app.compose.active)).toBe(false);
    expect(await guardHits(page)).toBe(0);
  });

  test('a post from the list toolbar picks the board category, and the new article is in the list afterwards', async ({ page }) => {
    await boot(page);
    await installPtt(page, screenOf(postFx, 'list'));
    await listActive(page);
    const probe = stepsOf(abortFx, 'list', 'post-left');
    const send = stepsOf(postFx, 'list', 'list-after');
    await arm(page, probe);

    await byKey(page, '__post').tap();
    await allAnswered(page);
    const text = page$.text(page);
    await expect(text).toBeVisible();
    // The probe read the board's categories and left with Ctrl-C twice.
    expect((await fake(page)).matched).toEqual(['\x10', '\x03', '\x03']);
    expect(await guardHits(page)).toBe(0);
    await page$.title(page).fill('Hello');
    await text.fill('line one\nline two');
    // The category is chosen in the send step, which opens as a bottom sheet.
    await page.getByRole('button', { name: await label(page, 'composePage_send') }).tap();
    await page.getByRole('combobox', { name: await label(page, 'composePage_category') }).tap();
    await page.getByRole('option', { name: '1. 問題' }).tap();
    await expect(page.getByTestId('composeCategoryPrefix')).toHaveText('[問題]');

    await arm(page, send);
    await page.getByRole('button', { name: await label(page, 'composePage_sendConfirm') }).tap();
    await allAnswered(page);
    expect(await guardHits(page)).toBe(0);
    const matched = (await fake(page)).matched.slice(probe.length);
    expect(matched).toEqual(keysOf(send));
    // Category 1, the title cleared (Ctrl-Y) and typed whole with its prefix.
    expect(matched[1]).toBe('1\r');
    expect(matched[2].startsWith('\x19')).toBe(true);
    expect(matched[4]).toBe('line one\rline two');
    await expect(page.locator('.ListHint')).toContainText(await label(page, 'composePage_donePost'));
    await listActive(page);
    await expect(page.locator('#mainContainer')).toContainText('[問題] Hello');
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
    // A sent post leaves no draft.
    expect(await page.evaluate(() => localStorage.getItem('pttchrome.compose.drafts.v1'))).toBe(null);
    expect(await guardHits(page)).toBe(0);
  });

  test('the post button asks PTT on a list reached before any article was opened', async ({ page }) => {
    // view.useEasyReadingMode is still false here: it is set when an article
    // opens in easy reading, so it cannot stand for the easy-reading switch.
    await boot(page);
    await installPtt(page, screenOf(postFx, 'list'));
    await listActive(page);
    await arm(page, stepsOf(abortFx, 'list', 'post-left'));
    await byKey(page, '__post').tap();
    await allAnswered(page);
    await expect(page$.text(page)).toBeVisible();
    expect(await guardHits(page)).toBe(0);
  });

  test('while the soft keyboard is up and the text has focus, the title folds away and the page shrinks by the inset', async ({ page }) => {
    await boot(page);
    await installPtt(page, screenOf(postFx, 'list'));
    await listActive(page);
    await arm(page, stepsOf(abortFx, 'list', 'post-left'));
    await byKey(page, '__post').tap();
    await allAnswered(page);
    const text = page$.text(page);
    const title = page$.title(page);
    const dialog = page.locator('[role="dialog"]');
    await expect(text).toBeVisible();
    await expect(title).toBeVisible();
    const fullHeight = (await dialog.boundingBox()).height;

    // An empty post opens on the title; nothing folds while the title has the focus.
    await expect(title).toBeFocused();
    await expect(text).not.toBeFocused();
    // The keyboard is simulated by the variable the app's viewport tracking sets.
    await page.evaluate(() => document.documentElement.style.setProperty('--vv-kb-inset', '200px'));
    // Not folded until the text has focus.
    await expect(title).toBeVisible();
    await text.tap();
    await expect(text).toBeFocused();
    await expect(title).toBeHidden();
    await expect.poll(async () => Math.round(fullHeight - (await dialog.boundingBox()).height)).toBe(200);

    // A real tap on the page's padding blurs the text and the fields come back.
    await dialog.tap({ position: { x: 2, y: 2 } });
    await expect(text).not.toBeFocused();
    await expect(title).toBeVisible();

    // Focus again, then the keyboard going away unfolds the fields too.
    await text.tap();
    await expect(title).toBeHidden();
    await page.evaluate(() => document.documentElement.style.setProperty('--vv-kb-inset', '0px'));
    await expect(title).toBeVisible();
    expect(await guardHits(page)).toBe(0);
  });

  test('a post opens with the title focused; the colour helper docks above the keyboard and inserts at the caret without taking the focus', async ({ page }) => {
    await boot(page);
    await installPtt(page, screenOf(postFx, 'list'));
    await listActive(page);
    await arm(page, stepsOf(abortFx, 'list', 'post-left'));
    await byKey(page, '__post').tap();
    await allAnswered(page);
    const text = page$.text(page);
    await expect(page$.title(page)).toBeFocused();
    // A phone's real height with its keyboard up: the project's short viewport
    // leaves too little above a 320px keyboard for the text and the helper.
    // Set once the page is open: the list under it was presented at the
    // project's size.
    await page.setViewportSize({ width: 412, height: 839 });

    await text.fill('ab');
    await text.tap();
    await page.evaluate(() => document.documentElement.style.setProperty('--vv-kb-inset', '320px'));
    await expect(text).toBeFocused();
    await page.getByRole('button', { name: await label(page, 'composePage_colorsOnly') }).tap();
    const helper = page.getByTestId('composeColorHelper');
    await expect(helper).toBeVisible();
    // The panel is inside the page, which ends at the keyboard.
    const box = await helper.boundingBox();
    const dialog = await page.locator('[role="dialog"]').boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(dialog.y + dialog.height + 1);
    // The press must not move the focus: the text keeps the caret and the keyboard.
    await helper.getByRole('button', { name: (await label(page, 'composePage_helperSwatch')).replace('#n#', '1'), exact: true }).tap();
    await expect(text).toBeFocused();
    await expect(text).toHaveValue('ab\u241b[0;31m');
    // Symbols: a group, then one of its symbols, inserted at the caret.
    await helper.getByRole('button', { name: await label(page, 'symTitle'), exact: true }).tap();
    const symbol = helper.getByTestId('composeHelperItems').getByRole('button').first();
    const sym = await symbol.textContent();
    await symbol.tap();
    await expect(text).toBeFocused();
    await expect(text).toHaveValue('ab\u241b[0;31m' + sym);
    const panel = await helper.boundingBox();
    expect(panel.y + panel.height).toBeLessThanOrEqual(dialog.y + dialog.height + 1);
    await helper.getByRole('button', { name: await label(page, 'composePage_helperClose') }).tap();
    await expect(helper).toBeHidden();
    expect(await guardHits(page)).toBe(0);
  });

  test('y in the article opens the writing page; cancelling it keeps the article and sends nothing more', async ({ page }) => {
    await boot(page);
    await openArticle(page);
    const probe = replyProbe();
    const quote = replyQuote();
    await arm(page, [...probe, ...quote]);

    await ptt.sendKey(page, 'y');
    await allAnswered(page);
    const quoteNone = page.getByRole('button', { name: await label(page, 'composePage_quoteNone') });
    await expect(quoteNone).toBeVisible();
    await quoteNone.tap();
    await page$.text(page).fill('not sent');
    const before = await fake(page);

    await page.getByRole('button', { name: await label(page, 'composePage_cancel') }).first().tap();
    // The page has text, so cancelling asks; keeping the draft closes it.
    await page.getByRole('button', { name: await label(page, 'composePage_keepDraft') }).tap();
    await expect(page$.text(page)).toHaveCount(0);
    await quiet(page);
    await articleShown(page);
    const after = await fake(page);
    expect(after.matched).toEqual([...keysOf(probe), ...keysOf(quote)]);
    expect(after.other).toEqual(before.other);
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
    // The text stays as a draft for the next reply to this article.
    const drafts = await page.evaluate(() => JSON.parse(localStorage.getItem('pttchrome.compose.drafts.v1') || 'null'));
    expect(drafts.drafts.map((d) => d.text)).toEqual(['not sent']);
    expect(await guardHits(page)).toBe(0);
  });
});
