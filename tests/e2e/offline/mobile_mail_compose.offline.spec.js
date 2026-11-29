// Writing and replying to mail from easy reading on the phone (#230,
// docs/compose.md): the mailbox toolbar's write-mail slot and the open mail's
// reply slot or `y` key ask PTT first (the probe), open the writing page and
// send through PTT's own mail screens. Same replay as mobile_compose: the frames
// are the upstream scenes compose_mail_* (tools/ptt-src-screens), and a send is
// answered only when it equals the scene's next keys. The native grid guard
// judges every frame on offline-mobile.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  scene, screenAt, stepsOf, keysOf, label, byKey, installPtt, arm, fake, allAnswered, clearSent,
  quiet, listActive, boot, guardHits
} = require('../helpers/compose_scene');

const newFx = scene('compose_mail_new');
const replyFx = scene('compose_mail_reply');
// The probe's way back from a mail reply: Ctrl-C at each question, the editor
// left without saving, Enter on the mailbox to open the mail again.
const abortFx = scene('compose_mail_reply_abort');
// PTT's own quote, made in its editor right after the probe.
const quoteFx = scene('compose_mail_quote');
// The new-mail probe: the recipient field found and left with Ctrl-C.
const newAbortFx = scene('compose_mail_new_abort');

const page$ = {
  text: (page) => page.locator('textarea[name="composeText"]'),
  title: (page) => page.locator('input[name="composeTitle"]'),
  recipient: (page) => page.locator('input[name="composeRecipient"]'),
};

const mailShown = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.buf.pageState === 3 && app.view.useEasyReadingMode && app.commandQueue.idle &&
      !app.buf.timerUpdate && !app.buf._settleTimer;
  });

// The mailbox as PTT's upstream scene drew it, presented by list easy reading;
// then Enter opens the mail the cursor is on in easy reading.
async function openMail(page) {
  await installPtt(page, screenAt(replyFx, 0));
  await listActive(page);
  await arm(page, stepsOf(replyFx, 'list', 'mail'));
  await ptt.sendKey(page, 'Enter');
  await allAnswered(page);
  await mailShown(page);
  await clearSent(page);
}

const sendStep = async (page) => page.getByRole('button', { name: await label(page, 'composePage_send') }).tap();
const confirm = async (page) => page.getByRole('button', { name: await label(page, 'composePage_sendConfirm') }).tap();

test.describe('compose mail from easy reading (offline, upstream PTT screens)', () => {
  test('a new mail from the mailbox toolbar goes through every screen and back to the mailbox list', async ({ page }) => {
    await boot(page);
    await installPtt(page, screenAt(newFx, 0));
    await listActive(page);
    // The mailbox's toolbar slot reads 寫信.
    await expect(byKey(page, '__post')).toHaveAttribute('aria-label', await label(page, 'mobileToolbar_postMail'));
    const probe = stepsOf(newAbortFx, 'list', 'cancelled');
    const send = stepsOf(newFx, 'list', 'list-after');
    await arm(page, probe);

    await byKey(page, '__post').tap();
    await allAnswered(page);
    const recipient = page$.recipient(page);
    await expect(recipient).toBeVisible();
    // The probe found the recipient field and left it empty.
    expect((await fake(page)).matched).toEqual(keysOf(probe));
    expect(keysOf(probe)).toEqual(['\x10', '\x03']);
    expect(await guardHits(page)).toBe(0);
    await recipient.fill('alice');
    await page$.title(page).fill('Hello mail');
    await page$.text(page).fill('answer');

    // Keep a copy stays off: the scene answered n at PTT's own question.
    await sendStep(page);
    await expect(page.locator('input[name="composeKeepCopy"]')).not.toBeChecked();
    await arm(page, send);
    await confirm(page);
    await allAnswered(page);
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(send)]);
    expect(keysOf(send)).toEqual(['\x10', 'alice', '\r', '\x19Hello mail', '\r', 'answer', '\x18', 's\r', 'n\r', ' ']);
    await expect(page.locator('.ListHint')).toContainText(await label(page, 'composePage_doneMail'));
    await listActive(page);
    expect(await page.evaluate(() => window.__app.listSession.isMailList())).toBe(true);
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
    expect(await page.evaluate(() => window.__app.compose.active)).toBe(false);
    expect(await guardHits(page)).toBe(0);
  });

  test('a mail reply from the toolbar shows the recipient and PTT\'s quote, sends with a copy kept, and lands on the mailbox list', async ({ page }) => {
    await boot(page);
    await openMail(page);
    const probe = stepsOf(abortFx, 'mail', 'reopened');
    const quote = stepsOf(quoteFx, 'mail', 'reopened');
    const send = stepsOf(replyFx, 'mail', 'list-after');
    await arm(page, [...probe, ...quote]);

    await expect(byKey(page, '__reply')).toBeEnabled();
    await byKey(page, '__reply').tap();
    const quoteYes = page.getByRole('button', { name: await label(page, 'composePage_quote'), exact: true });
    await expect(quoteYes).toBeVisible();
    await allAnswered(page);
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote)]);
    await quoteYes.tap();
    await expect(page$.text(page)).toHaveValue(/想請教一件事，謝謝。/);
    // The mail's author is the recipient, and it cannot be changed.
    await expect(page$.recipient(page)).toHaveValue(/\S/);
    await expect(page$.recipient(page)).toHaveAttribute('readonly', '');
    await page$.text(page).fill('answer');

    await sendStep(page);
    await page.locator('input[name="composeKeepCopy"]').check();
    await arm(page, send);
    await confirm(page);
    await allAnswered(page);
    // PTT's own quote is answered no (the page put the quote in the text), the
    // copy is kept (y), and the reader stays on the mailbox list.
    expect((await fake(page)).matched).toEqual([...keysOf(probe), ...keysOf(quote), ...keysOf(send)]);
    expect(keysOf(send)).toEqual(['y', 'y\r', 'n\r', 'answer', '\x18', 's\r', 'y\r', ' ']);
    await expect(page.locator('.ListHint')).toContainText(await label(page, 'composePage_doneMailReply'));
    await listActive(page);
    expect(await page.evaluate(() => window.__app.listSession.isMailList())).toBe(true);
    expect(await page.evaluate(() => window.__app.compose.active)).toBe(false);
    expect(await guardHits(page)).toBe(0);
  });

  test('y in an open mail opens the writing page; cancelling it leaves PTT and opens the mail again', async ({ page }) => {
    await boot(page);
    await openMail(page);
    const probe = stepsOf(abortFx, 'mail', 'reopened');
    const quote = stepsOf(quoteFx, 'mail', 'reopened');
    await arm(page, [...probe, ...quote]);

    await ptt.sendKey(page, 'y');
    await allAnswered(page);
    const quoteNone = page.getByRole('button', { name: await label(page, 'composePage_quoteNone') });
    await expect(quoteNone).toBeVisible();
    await quoteNone.tap();
    await page$.text(page).fill('not sent');
    const before = await fake(page);

    await page.getByRole('button', { name: await label(page, 'composePage_cancel') }).first().tap();
    await page.getByRole('button', { name: await label(page, 'composePage_keepDraft') }).tap();
    await expect(page$.text(page)).toHaveCount(0);
    await quiet(page);
    await mailShown(page);
    const after = await fake(page);
    // Nothing more went to PTT; the probe and the quote had already reopened the mail.
    expect(after.matched).toEqual([...keysOf(probe), ...keysOf(quote)]);
    expect(after.other).toEqual(before.other);
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
    expect(await page.evaluate(() => window.__app.compose.active)).toBe(false);
    expect(await guardHits(page)).toBe(0);
  });
});
