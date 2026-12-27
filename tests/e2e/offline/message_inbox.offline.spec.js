// 通知（src/js/message_inbox.js、docs/message-inbox.md）的整合守門（真瀏覽器、離線）。
//
// 解析／去重／跨包接續由 tests/unit/message_inbox.test.js 守；這裡守 unit 抓不到的接線：
//   1. 真的 App.onData 收到水球位元組（appFocused，失焦通知那條不跑）→ 鈴鐺出現、帶未讀數；
//   2. 真滑鼠點鈴鐺 → 清單打開，一個 byte 都沒送給 PTT（不被當成點終端機）；
//   3. 點終端機（清單外）→ 清單收起；斷線 → 收件匣清空、鈴鐺消失。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootOffline,
  feedRaw,
  waitScreenSettled,
} = require('../helpers/replay');
const { startCapture, expectOnlyFence } = require('../helpers/capture');
const { elementUnder } = require('../helpers/layout');
const { installLongArticleSim } = require('../helpers/pmore_long_article');
const chatRepliesFx = require('../../unit/fixtures/ptt_src_screens/waterball_chat_replies.json');
const chatFullFx = require('../../unit/fixtures/ptt_src_screens/waterball_chat_full.json');
const legacyOfoFx = require('../../unit/fixtures/ptt_src_screens_legacy/waterball_ofo.json');
const legacyDefaultFx = require('../../unit/fixtures/ptt_src_screens_legacy/waterball_default.json');
const legacyChatRepliesFx = require('../../unit/fixtures/ptt_src_screens_legacy/waterball_chat_replies.json');
const legacyChatFullFx = require('../../unit/fixtures/ptt_src_screens_legacy/waterball_chat_full.json');

// 文字轉 Big5 位元組（同 helpers/main_menu.js 的做法：查 app 已載入的表）。
async function feedBig5(page, text) {
  const raw = await page.evaluate((s) => {
    return [...s]
      .map((ch) => {
        const c = ch.charCodeAt(0);
        return c < 0x80
          ? ch
          : String.fromCharCode(window.lib.u2bArray[2 * c]) +
              String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
      })
      .join('');
  }, text);
  await feedRaw(page, raw);
}

const waterball = (from, msg) =>
  '\x1b[1;1H\x1b[1;33;46m★' + from + '\x1b[0;1;37;45m ' + msg + ' \x1b[m\x1b[K';

test.describe('通知', () => {
  test.beforeEach(async ({ page }) => {
    await bootOffline(page, ptt);
    await feedRaw(page, '\x1b[2J\x1b[H  OFFLINE MESSAGE INBOX TEST  ');
    await waitScreenSettled(page, { 0: 'OFFLINE MESSAGE INBOX TEST' });
  });

  test('收到水球 → 鈴鐺帶未讀；點開列出且不送鍵；點外面收起；斷線清空', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const inbox = page.locator('#messageInbox');
    await expect(inbox).toHaveCount(0);

    await feedBig5(page, waterball('friend01', '晚上一起吃飯嗎'));
    await feedBig5(page, waterball('friend02', '收到請回'));
    await expect(page.locator('[data-inbox-unread]')).toHaveText('2');

    await startCapture(page);
    await expectOnlyFence(
      page,
      async () => {
        await page.locator('[data-inbox-bell]').click();
        await expect(page.locator('.inboxPanel')).toBeVisible();
        await page.keyboard.press('x');
      },
      'x',
      '點鈴鐺不送鍵（只有對照的 x）'
    );
    const froms = await page.locator('.inboxItem .inboxFrom').allTextContents();
    expect(froms).toEqual(['friend02', 'friend01']);
    await expect(page.locator('.inboxItem').first().locator('.inboxText')).toHaveText('收到請回');
    await expect(page.locator('[data-inbox-unread]')).toHaveCount(0);

    // 點終端機（清單外）收起。點之前確認指標底下真的不是收件匣。
    const term = await page.locator('#mainContainer').boundingBox();
    const x = term.x + 40;
    const y = term.y + term.height / 2;
    expect(await elementUnder(page, x, y, { closest: '#messageInbox' })).toBeNull();
    await page.mouse.click(x, y);
    await expect(page.locator('.inboxPanel')).toHaveCount(0);
    await expect(inbox).toHaveCount(1);

    await page.evaluate(() => window.__app.onClose());
    await expect(inbox).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  const replyOf = (page, from) =>
    page.locator('.inboxItem', { has: page.locator('.inboxFrom', { hasText: from }) }).locator('[data-inbox-reply]');

  test('點最新一位寄件人的「回覆」＝只送一下 Ctrl+R（真滑鼠）', async ({ page }) => {
    await feedBig5(page, waterball('friend01', '早'));
    await feedBig5(page, waterball('friend02', '在嗎'));
    await page.locator('[data-inbox-bell]').click();
    await expect(page.locator('[data-inbox-reply]')).toHaveCount(2);
    await startCapture(page);
    await expectOnlyFence(
      page,
      async () => {
        await replyOf(page, 'friend02').click();
        await expect(page.locator('.inboxPanel')).toHaveCount(0);
        await page.keyboard.press('x');
      },
      '\x12x',
      '回覆只送 Ctrl+R，焦點仍在終端機（對照的 x 送得出去）'
    );
  });

  // Replies played against upstream's own frames (tests/unit/fixtures, made by
  // tools/ptt-src-screens from pttbbs source; docs/ptt-src-screens.md): the
  // inbox holds alice, bob, carol (carol newest), as the scenes' seed sends
  // them; PTT's screen starts as the scene's frame `from`; each key the app or
  // the reader sends that the scene recorded next makes PTT draw that frame
  // 30 ms later (`ms` changes it). Any other key draws nothing, as for a key
  // PTT ignores. The fence key x then proves nothing more went out and the terminal keeps focus.
  // Easy reading is off: over the main menu it shows the home dashboard, which
  // refuses Ctrl+R (#191) as its article does (the last test below).
  async function playScene(page, fx, from, senders = ['alice', 'bob', 'carol'], ms = 30) {
    await ptt.applyPrefs(page, { enableEasyReading: false });
    for (const id of senders) await feedBig5(page, waterball(id, `wb ${id}`));
    const at = fx.frames.findIndex((f) => f.name === from);
    expect(at).toBeGreaterThanOrEqual(0);
    // A scene's first frame may draw the senders' alerts on row 24 (one ★ for
    // all three, pfterm sends only what changed) before the main menu. The
    // inbox holds the senders already, so that part (up to its last bell) is
    // left out: the rest is the frame's own clear and menu, byte for byte.
    const menu = fx.frames[0].bytes;
    const alerts = menu.indexOf('\x1b[24;1H\x1b[1;33;46m');
    const drawn = [alerts < 0 ? menu : menu.slice(0, alerts) + menu.slice(menu.lastIndexOf('\x07') + 1)];
    for (let i = 1; i <= at; i++) drawn.push(fx.frames[i].bytes);
    await feedRaw(page, drawn.join(''));
    await page.evaluate(
      ({ frames, at, ms }) => {
        let typed = '';
        window.__sentLog = [];
        window.__stubWSSent = (sent) => {
          window.__sentLog.push(sent);
          const next = frames[at + 1];
          typed += sent;
          if (!next || !next.keys.startsWith(typed)) typed = '';
          else if (typed === next.keys) {
            typed = '';
            at++;
            setTimeout(() => window.__app.onData(next.bytes), ms);
          }
        };
      },
      { frames: fx.frames.map((f) => ({ keys: f.keys, bytes: f.bytes })), at, ms }
    );
  }
  // PTT drew `rows` (row number → text) and the reply sent `keys` and nothing more.
  // Waiting for `keys` first: a screen the reply ends on may also be one it
  // passes (once around the tabs ends where it began).
  async function expectReplyEnds(page, rows, keys) {
    await expect.poll(() => page.evaluate(() => window.__sentLog.join(''))).toBe(keys);
    await waitScreenSettled(page, rows);
    await page.keyboard.press('x');
    await expect.poll(() => page.evaluate(() => window.__sentLog.join(''))).toContain('x');
    expect(await page.evaluate(() => window.__sentLog.join(''))).toBe(keys + 'x');
  }
  const tapReply = async (page, from) => {
    await page.locator('[data-inbox-bell]').click();
    await replyOf(page, from).click();
    await expect(page.locator('.inboxPanel')).toHaveCount(0);
  };

  // Before pttbbs d5d1a743: one-to-one mode's 「↑反擊對象↓」 list, ^R to the next.
  test('older PTT, one-to-one list: ^R down to an earlier sender, then stop', async ({ page }) => {
    await playScene(page, legacyOfoFx, 'menu');
    await tapReply(page, 'bob');
    await expectReplyEnds(page, { 0: '丟bob:' }, '\x12\x12');
  });

  // Before d5d1a743, default mode: the 訊息傳過去 prompt, then 訊息回顧 picked with ^R.
  test('older PTT, 訊息回顧: ^R to the message of an earlier sender, then stop', async ({ page }) => {
    await playScene(page, legacyDefaultFx, 'menu');
    await tapReply(page, 'bob');
    await expectReplyEnds(page, { 0: '訊息傳過去', 4: '>bob' }, '\x12\x12\x12');
  });

  // Since d5d1a743 (chat.c#chat_ui_write): one window, the prompt on row 23
  // naming whom a line goes to, Tab to the next tab. Since pttbbs 4c674d34 the
  // window is captioned 聊天訊息, its header `聊天訊息  <me> → <peer>` and its
  // prompt `傳給<id>:`; before it, 訊息對話 `<peer>` and `丟<id>: `. Production PTT
  // may still draw the older window, so every reply runs on both.
  const chatWindows = [
    {
      name: 'chat window',
      replies: chatRepliesFx,
      full: chatFullFx,
      header: (peer) => `聊天訊息  tester → ${peer}`,
      prompt: (id) => `傳給${id}:`,
    },
    {
      name: 'older PTT (before 4c674d34), chat window',
      replies: legacyChatRepliesFx,
      full: legacyChatFullFx,
      header: (peer) => `訊息對話  ${peer}`,
      prompt: (id) => `丟${id}:`,
    },
  ];
  for (const { name, replies, full, header, prompt } of chatWindows) {
    // #446: a slow PTT is not a failure; each key waits for its own answer.
    test(`${name}: PTT taking 4 s for each answer: the reply still reaches its sender`, async ({ page }) => {
      await playScene(page, replies, 'menu', undefined, 4000);
      await tapReply(page, 'bob');
      await expect.poll(() => page.evaluate(() => window.__sentLog.join('')), { timeout: 15000 }).toBe('\x12\t');
      await waitScreenSettled(page, { 0: header('bob'), 22: prompt('bob') });
    });

    test(`${name}: PTT silent for longer than 4.5 s: no key follows its late answer`, async ({ page }) => {
      await playScene(page, replies, 'menu', undefined, 6000);
      await tapReply(page, 'bob');
      await waitScreenSettled(page, { 0: header('carol') });
      await expectReplyEnds(page, { 0: header('carol') }, '\x12');
    });

    test(`${name}: an earlier sender is one Tab from the newest`, async ({ page }) => {
      await playScene(page, replies, 'menu');
      await tapReply(page, 'bob');
      await expectReplyEnds(page, { 0: header('bob'), 22: prompt('bob') }, '\x12\t');
    });

    test(`${name}: a second reply after writing to the first opens on the unread tab and goes past [全部]`, async ({ page }) => {
      await playScene(page, replies, 'menu');
      await tapReply(page, 'bob');
      await waitScreenSettled(page, { 22: prompt('bob') });
      // The reader writes to bob and leaves the window with an empty line.
      await page.keyboard.type('hi');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await waitScreenSettled(page, { 0: '主功能表' });
      await tapReply(page, 'carol');
      await expectReplyEnds(page, { 0: header('carol'), 22: prompt('carol') }, '\x12\thi\r\r\x12\t\t\t');
    });

    test(`${name}: the newest sender, the window opening on the tab written last`, async ({ page }) => {
      await playScene(page, replies, 'r3-exit');
      await tapReply(page, 'carol');
      await expectReplyEnds(page, { 0: header('carol'), 22: prompt('carol') }, '\x12\t');
    });

    test(`${name}: opening on [全部] whose prompt names the sender, ^R only`, async ({ page }) => {
      await playScene(page, replies, 'r5-exit');
      await tapReply(page, 'alice');
      await expectReplyEnds(page, { 1: '[全部]', 22: prompt('alice') }, '\x12');
    });

    // On the newest incoming sender's tab a ^R redraws nothing (write_ui_peek_key).
    test(`${name} still open on the newest sender after writing: Tab to another`, async ({ page }) => {
      await playScene(page, replies, 'r7-sent');
      await tapReply(page, 'alice');
      await expectReplyEnds(page, { 0: header('alice'), 22: prompt('alice') }, '\t\t');
    });

    test(`${name}: a sender pushed out of its 16 tabs gets one round of Tabs, then the reply stops`, async ({ page }) => {
      const senders = ['alice', 'bob', 'carol', ...Array.from({ length: 14 }, (_, i) => `peer${String(i + 1).padStart(2, '0')}`)];
      await playScene(page, full, 'menu', senders);
      await tapReply(page, 'alice');
      await expectReplyEnds(page, { 0: header('peer14'), 22: prompt('peer14') }, '\x12' + '\t'.repeat(17));
    });
  }

  // 新信提示走 screenSettled（App 的 TermBuf 接線），不是 onData 的位元組掃描。
  test('標題列出現「你有新信件」→ 收一則新信提示，不送鍵', async ({ page }) => {
    await startCapture(page);
    await feedBig5(page, '\x1b[2J\x1b[H【主功能表】        你有新信件        批踢踢實業坊');
    await waitScreenSettled(page, { 0: '你有新信件' });
    await expect(page.locator('[data-inbox-unread]')).toHaveText('1');
    await page.locator('[data-inbox-bell]').click();
    const label = await page.evaluate(() => window.__i18n('inbox_newMail'));
    await expect(page.locator('.inboxItem[data-inbox-kind="mail"] .inboxText')).toHaveText(label);
    await expect(page.locator('[data-inbox-reply]')).toHaveCount(0);
    await expectOnlyFence(page, async () => page.keyboard.press('x'), 'x', '沒送任何鍵（只有對照的 x）');
  });

  // #325: new mail is one item that Clear leaves; PTT's alert clearing takes it.
  test('the new-mail item stays through 清空 and goes once PTT has no new mail', async ({ page }) => {
    await feedBig5(page, waterball('friend01', '嗨'));
    await waitScreenSettled(page, { 0: 'friend01' });
    await feedBig5(page, '\x1b[2J\x1b[H【主功能表】        你有新信件        批踢踢實業坊');
    await waitScreenSettled(page, { 0: '你有新信件' });
    // PTT draws its title again: still one item.
    await feedBig5(page, '\x1b[2J\x1b[H【主功能表】        你有新信件        批踢踢實業坊');
    await waitScreenSettled(page, { 0: '你有新信件' });
    await page.locator('[data-inbox-bell]').click();
    const title = await page.evaluate(() => window.__i18n('inbox_title'));
    await expect(page.locator('.inboxTitle')).toHaveText(title);
    await expect(page.locator('.inboxItem[data-inbox-kind="mail"]')).toHaveCount(1);
    await page.locator('[data-inbox-clear]').click();
    await expect(page.locator('.inboxPanel')).toHaveCount(0);
    await page.locator('[data-inbox-bell]').click();
    await expect(page.locator('.inboxItem')).toHaveCount(1);
    await expect(page.locator('.inboxItem[data-inbox-kind="mail"]')).toHaveCount(1);
    await expect(page.locator('[data-inbox-clear]')).toHaveCount(0);
    await feedBig5(page, '\x1b[2J\x1b[H【主功能表】                    批踢踢實業坊');
    await waitScreenSettled(page, { 0: '主功能表' });
    await expect(page.locator('#messageInbox')).toHaveCount(0);
  });

  test('pref 關掉就不收', async ({ page }) => {
    await ptt.applyPrefs(page, { enableMessageInbox: false });
    await feedBig5(page, waterball('friend01', '嗨'));
    await waitScreenSettled(page, { 0: 'friend01' });
    await expect(page.locator('#messageInbox')).toHaveCount(0);
  });
});

// Easy reading's article refuses Ctrl+R (#160, docs/message-inbox.md「回覆」): the
// reply sends nothing and says why; nothing follows when the reply gives up.
test('回覆 in an easy-reading article: Ctrl+R refused with the hint, no byte sent', async ({ page }) => {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await feedBig5(page, waterball('friend01', '早'));
  await feedBig5(page, waterball('friend02', '在嗎'));
  await installLongArticleSim(page, { total: 30 });
  await page.waitForFunction(() => window.__app.buf.pageState === 3);
  await page.evaluate(() => window.__app.easyReading.enterEasyReading());
  await page.waitForFunction(() => window.__app.view.useEasyReadingMode && window.__app.buf.pageLines.length > 0);
  await page.locator('[data-inbox-bell]').click();
  await startCapture(page);
  await page.locator('.inboxItem', { has: page.locator('.inboxFrom', { hasText: 'friend01' }) }).locator('[data-inbox-reply]').click();
  // The refusal and its hint come in the same call as the tap: anything it sent is logged by now.
  await expect(page.locator('.ListHint')).toContainText('好讀模式目前不支援這個按鍵');
  expect(await page.evaluate(() => window.__sentLog.join(''))).toBe('');
});
