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
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { reviewShot } = require('../helpers/shots');
const { applyRecordedViewport } = require('../helpers/replay');
const {
  scene, frameIndex, screenAt, screenOf, stepsOf, keysOf, label, byKey, installPtt, arm, fake, allAnswered,
  clearSent, quiet, listActive, boot, guardHits
} = require('../helpers/compose_scene');

const replyFx = scene('compose_flow_reply');
const postFx = scene('compose_flow_post');
// The probe's way back: q at the reply destination then Enter to the article;
// Ctrl-C at the category and at the empty title for a post.
const abortFx = scene('compose_flow_abort');
// The quote PTT's own editor makes (stage 2, right after the probe): the reply
// again with y⏎ at the quote question, read, then left without saving.
const quoteFx = scene('compose_quote_reply');

const articleShown = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.buf.pageState === 3 && app.buf.startedEasyReading && app.view.useEasyReadingMode &&
      !app.buf.easyReadingFunctionMode && app.commandQueue.idle && !app.buf._settleTimer;
  });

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

// A phone's CSS viewport, upright and turned on its side (Android, 2.625 device pixels per CSS pixel).
const PORTRAIT = { meta: { environment: { viewport: { width: 411, height: 840 } } } };
const LANDSCAPE = { meta: { environment: { viewport: { width: 855, height: 366 } } } };
const setKeyboard = (page, px) =>
  page.evaluate((v) => document.documentElement.style.setProperty('--vv-kb-inset', v + 'px'), px);
// Is a text field focused (on Android any tap then brings the keyboard up).
const typingFocus = (page) =>
  page.evaluate(() => !!document.activeElement && document.activeElement.matches('textarea, input:not([readonly])'));

// A reply's writing page with PTT's quote fetched; the phone's real size is set
// once the page is open (the list under it was presented at the project's size).
async function openReply(page, viewport) {
  await boot(page);
  await openArticle(page);
  await arm(page, [...replyProbe(), ...replyQuote()]);
  await byKey(page, '__reply').tap();
  await allAnswered(page);
  if (viewport) await applyRecordedViewport(page, viewport);
}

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
    await expect(page$.text(page)).toBeVisible();
    await expect(page.getByTestId('composeQuoteAsk')).toHaveCount(0);
    await expect(page$.text(page)).toHaveValue('');
    await allAnswered(page);
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote)]);
    // No question: the page opened with no quote; the menu under the text inserts the fetched one
    // (the focus and the keyboard: the quote menu cases below).
    await page.getByTestId('composeQuoteMenu').tap();
    await page.getByRole('menuitem', { name: await label(page, 'composePage_insertQuote'), exact: true }).tap();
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
    await reviewShot(page, 'helper-colours.png');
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
    await reviewShot(page, 'helper-symbols.png');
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
    await expect(page$.text(page)).toBeVisible();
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

  // The list was first placed past the right edge; on the phone that overflow
  // widened the layout viewport, the fixed sheet and its input widened with it,
  // and the list (as wide as the input) chased it until Mantine hid it, over and
  // over (MantineRoot.jsx, Select).
  test('the signature list in the send sheet opens once, stays open and keeps the page its width', async ({ page }) => {
    await boot(page);
    await openArticle(page);
    await arm(page, [...replyProbe(), ...replyQuote()]);
    await byKey(page, '__reply').tap();
    await allAnswered(page);
    await page$.text(page).fill('answer');
    await page.getByRole('button', { name: await label(page, 'composePage_send') }).tap();
    const sheet = page.getByTestId('composeSendStep');
    await expect(sheet).toBeVisible();
    const width = await page.evaluate(() => document.documentElement.clientWidth);

    // Every frame for a second and a half: is the list shown, how wide is the page.
    await page.evaluate(() => {
      const s = (window.__listProbe = { shown: [], widths: [], loops: 0, done: false });
      window.addEventListener('error', (e) => { if (/ResizeObserver loop/.test(e.message)) s.loops++; });
      const start = performance.now();
      const tick = () => {
        const list = document.querySelector('[role="listbox"]');
        s.shown.push(!!list && list.getClientRects().length > 0);
        s.widths.push(document.documentElement.scrollWidth);
        if (performance.now() - start < 1500) requestAnimationFrame(tick);
        else s.done = true;
      };
      requestAnimationFrame(tick);
    });
    await sheet.getByLabel(await label(page, 'composePage_signature'), { exact: true }).tap();
    await page.waitForFunction(() => window.__listProbe.done);
    const probe = await page.evaluate(() => window.__listProbe);
    const changes = probe.shown.filter((v, i) => i > 0 && v !== probe.shown[i - 1]).length;
    expect(changes).toBe(1);
    expect(probe.shown[probe.shown.length - 1]).toBe(true);
    expect(Math.max(...probe.widths)).toBeLessThanOrEqual(width);
    expect(probe.loops).toBe(0);
    const list = page.getByRole('listbox');
    const box = await list.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await reviewShot(page, 'compose-signature-list-open');
  });

  test('with the keyboard up the quote menu opens above it, and the text keeps the focus and takes the quote at the caret', async ({ page }) => {
    await openReply(page, PORTRAIT);
    const text = page$.text(page);
    await text.fill('ab');
    await text.tap();
    await text.evaluate((el) => el.setSelectionRange(1, 1));
    await setKeyboard(page, 320);
    await expect(text).toBeFocused();

    await page.getByTestId('composeQuoteMenu').tap();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(page.getByRole('menuitem', { name: await label(page, 'composePage_insertQuoteAll') })).toBeVisible();
    // The whole menu is above the keyboard.
    await expect.poll(async () => {
      const box = await menu.boundingBox();
      return box.y >= 0 && box.y + box.height <= 840 - 320;
    }).toBe(true);
    await expect(text).toBeFocused();
    await reviewShot(page, 'compose-quote-menu-keyboard-up');

    await page.getByRole('menuitem', { name: await label(page, 'composePage_insertQuote'), exact: true }).tap();
    await expect(text).toHaveValue(/^a※ 引述[^]*之銘言[^]*b$/);
    await expect(text).toBeFocused();
    expect(await guardHits(page)).toBe(0);
  });

  // Android shows its keyboard for any tap while a text field has the focus
  // (Chromium's WebFrameWidgetImpl::DidHandleGestureEvent), and for a focus()
  // made after any tap since load (Element::Focus): with the keyboard down the
  // tools must neither keep nor give the text box the focus.
  test('with the keyboard down the quote menu fits the screen and brings no keyboard back; the quote still goes in at the caret', async ({ page }) => {
    await openReply(page, PORTRAIT);
    const text = page$.text(page);
    await text.fill('ab');
    await text.tap();
    await text.evaluate((el) => el.setSelectionRange(1, 1));
    // The keyboard went down (Android's back) and left the text box focused.
    await setKeyboard(page, 0);
    await expect(text).toBeFocused();
    await page.evaluate(() => {
      window.__focusCalls = 0;
      const focus = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function (...args) {
        if (this.matches('textarea')) window.__focusCalls++;
        return focus.apply(this, args);
      };
    });

    await page.getByTestId('composeQuoteMenu').tap();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    expect(await typingFocus(page)).toBe(false);
    await expect.poll(async () => {
      const box = await menu.boundingBox();
      return box.y >= 0 && box.y + box.height <= 840;
    }).toBe(true);

    await page.getByRole('menuitem', { name: await label(page, 'composePage_insertQuote'), exact: true }).tap();
    await expect(text).toHaveValue(/^a※ 引述[^]*之銘言[^]*b$/);
    expect(await typingFocus(page)).toBe(false);
    expect(await page.evaluate(() => window.__focusCalls)).toBe(0);
    expect(await guardHits(page)).toBe(0);
  });

  test('the signature list in the send sheet fits the screen upright and on its side, and its last item can be chosen', async ({ page }) => {
    await openReply(page, LANDSCAPE);
    await page$.text(page).fill('answer');
    await page.getByRole('button', { name: await label(page, 'composePage_send') }).tap();
    const sheet = page.getByTestId('composeSendStep');
    await expect(sheet).toBeVisible();
    const input = sheet.getByLabel(await label(page, 'composePage_signature'), { exact: true });
    const last = await label(page, 'composePage_sigRandom');

    for (const [name, viewport, height] of [['landscape', LANDSCAPE, 366], ['portrait', PORTRAIT, 840]]) {
      await applyRecordedViewport(page, viewport);
      await input.tap();
      const list = page.getByRole('listbox');
      await expect(list).toBeVisible();
      await expect.poll(async () => {
        const box = await list.boundingBox();
        return box.y >= 0 && box.y + box.height <= height;
      }, { message: name }).toBe(true);
      // Scrolled to its end inside, the last item is on the screen.
      await list.evaluate((el) => {
        const scroller = el.querySelector('.mantine-ScrollArea-viewport');
        scroller.scrollTop = scroller.scrollHeight;
      });
      const option = page.getByRole('option', { name: last });
      await expect.poll(async () => {
        const box = await option.boundingBox();
        return box.y >= 0 && box.y + box.height <= height;
      }, { message: name }).toBe(true);
      if (name === 'landscape') await reviewShot(page, 'compose-signature-list-landscape-end');
      await option.tap();
      await expect(list).toBeHidden();
      await expect(input).toHaveValue(last);
      await input.evaluate((el) => el.blur());
    }
    expect(await guardHits(page)).toBe(0);
  });
});
