// A board reply sent to the author's mailbox only, from easy reading on the
// phone (#324, docs/compose.md): the send sheet's third destination answers
// PTT's reply prompt with M, and a board with replies closed opens the writing
// page anyway, mailing the author. Same replay as mobile_compose: the frames are
// the upstream scenes compose_reply_author and compose_noreply
// (tools/ptt-src-screens), and a send is answered only when it equals the
// scene's next keys. The native grid guard judges every frame on offline-mobile.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { reviewShot } = require('../helpers/shots');
const {
  scene, frameIndex, screenAt, stepsOf, keysOf, label, byKey, installPtt, arm, fake, allAnswered, clearSent,
  listActive, boot, guardHits
} = require('../helpers/compose_scene');

// The Test board's article 1, replied to the author's mailbox (m).
const authorFx = scene('compose_reply_author');
// The probe's way back (q at the destination, Enter to the article) and PTT's
// own quote, as for a reply to the board.
const abortFx = scene('compose_flow_abort');
const quoteFx = scene('compose_quote_reply');
// Board NoReply (BRD_NOREPLY): the probe, the quote fetched through mail_reply,
// then the mail sent, in one scene.
const noReplyFx = scene('compose_noreply');

const page$ = {
  text: (page) => page.locator('textarea[name="composeText"]'),
  title: (page) => page.locator('input[name="composeTitle"]'),
  destination: (page, value) => page.locator(`input[name="composeDestination"][value="${value}"]`),
  keepCopy: (page) => page.locator('input[name="composeKeepCopy"]'),
};

const articleShown = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.buf.pageState === 3 && app.buf.startedEasyReading && app.view.useEasyReadingMode &&
      !app.buf.easyReadingFunctionMode && app.commandQueue.idle && !app.buf._settleTimer;
  });

// The scene's article list presented by list easy reading, then Enter opens
// the article in easy reading.
async function openArticle(page, fx) {
  const article = frameIndex(fx, 'article');
  await installPtt(page, screenAt(fx, article - 1));
  await listActive(page);
  await arm(page, stepsOf(fx, article - 1, 'article'));
  await ptt.sendKey(page, 'Enter');
  await allAnswered(page);
  await articleShown(page);
  await clearSent(page);
}

const openSendSheet = async (page) =>
  page.getByRole('button', { name: await label(page, 'composePage_send') }).tap();
// The sheet slides in on the phone: shoot it once its transitions are over.
const sheetSettled = (page) =>
  page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
const confirm = async (page) =>
  page.getByRole('button', { name: await label(page, 'composePage_sendConfirm') }).tap();

test.describe("board reply to the author's mailbox (offline, upstream PTT screens)", () => {
  test('the send sheet offers the author\'s mailbox only; sending answers m and mails the reply', async ({ page }) => {
    await boot(page);
    await openArticle(page, authorFx);
    const probe = stepsOf(abortFx, 'article', 'reopened');
    const quote = stepsOf(quoteFx, 'article', 'reopened');
    const send = stepsOf(authorFx, 'article', 'list-after');
    await arm(page, [...probe, ...quote]);

    await byKey(page, '__reply').tap();
    await expect(page$.text(page)).toBeVisible();
    await allAnswered(page);
    // An ordinary reply: no note about the destination on the page.
    await expect(page.getByTestId('composeMailOnlyNote')).toHaveCount(0);
    await page$.text(page).fill('answer');

    await openSendSheet(page);
    // PTT's three destinations, in its order: board, author's mailbox, both.
    await expect(page$.destination(page, 'mail')).toBeAttached();
    expect(
      await page.locator('input[name="composeDestination"]').evaluateAll((els) => els.map((el) => el.value)),
    ).toEqual(['board', 'mail', 'both']);
    await expect(page$.keepCopy(page)).toHaveCount(0);
    await page.getByText(await label(page, 'composePage_destMail'), { exact: true }).tap();
    await expect(page$.destination(page, 'mail')).toBeChecked();
    // Keep a copy is mail_reply's own question; it stays off (n).
    await expect(page$.keepCopy(page)).not.toBeChecked();
    await sheetSettled(page);
    await reviewShot(page, 'compose-send-sheet-destinations');

    await arm(page, send);
    await confirm(page);
    await allAnswered(page);
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote), ...keysOf(send)]);
    // m at the destination, then mail.c#mail_reply: keep PTT's title, no PTT
    // quote, the text, save, no copy, the sent banner.
    expect(keysOf(send)).toEqual(['y', 'm\r', 'y\r', 'n\r', 'answer', '\x18', 's\r', 'n\r', ' ']);
    await expect(page.locator('.ListHint')).toContainText(await label(page, 'composePage_doneMailReply'));
    // PTT returns to the article list, which list easy reading presents.
    await listActive(page);
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
    expect(await page.evaluate(() => window.__app.compose.active)).toBe(false);
    expect(await guardHits(page)).toBe(0);
  });

  test('a board with replies closed opens the writing page, says why, and mails the author', async ({ page }) => {
    await boot(page);
    await openArticle(page, noReplyFx);
    // The probe (y, n⏎, Enter) and the quote through mail_reply.
    const probe = stepsOf(noReplyFx, 'article', 'reopened');
    const quote = stepsOf(noReplyFx, 'reopened', 'quote-reopened');
    const send = stepsOf(noReplyFx, 'quote-reopened', 'list-after');
    await arm(page, [...probe, ...quote]);

    await byKey(page, '__reply').tap();
    await expect(page$.text(page)).toBeVisible();
    await allAnswered(page);
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote)]);
    expect(keysOf(probe)).toEqual(['y', 'n\r', '\r']);
    // The page says the reply goes to the author's mailbox, and why.
    const note = page.getByTestId('composeMailOnlyNote');
    await expect(note).toBeVisible();
    await expect(note).toContainText('alice');
    await expect(note).toContainText(
      (await label(page, 'composePage_mailOnly_noReply')).split('#author#')[0].trim(),
    );
    await expect(page$.title(page)).toHaveValue('Re: [問題] 不開放回覆的文章');
    // PTT's quote, read through the mail to the author.
    await page.getByTestId('composeQuoteMenu').tap();
    await page.getByRole('menuitem', { name: await label(page, 'composePage_insertQuote'), exact: true }).tap();
    await expect(page$.text(page)).toHaveValue(/之銘言/);
    await page$.text(page).fill('answer');
    await page$.text(page).blur();
    await reviewShot(page, 'compose-closed-board-page');

    await openSendSheet(page);
    // No choice: the destination is the author's mailbox.
    await expect(page.getByTestId('composeDestinationFixed')).toContainText(await label(page, 'composePage_destMail'));
    await expect(page.locator('input[name="composeDestination"]')).toHaveCount(0);
    await sheetSettled(page);
    await reviewShot(page, 'compose-closed-board-send-sheet');
    await arm(page, send);
    await confirm(page);
    await allAnswered(page);
    expect(keysOf(send)).toEqual(['y', 'y\r', 'y\r', 'n\r', 'answer', '\x18', 's\r', 'n\r', ' ']);
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote), ...keysOf(send)]);
    await expect(page.locator('.ListHint')).toContainText(await label(page, 'composePage_doneMailReply'));
    await listActive(page);
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
    expect(await page.evaluate(() => window.__app.compose.active)).toBe(false);
    expect(await guardHits(page)).toBe(0);
  });
});
