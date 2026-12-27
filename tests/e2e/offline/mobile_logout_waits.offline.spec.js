// Logging out over a slow PTT (#446), with the app's limits as they are. PTT
// answering every 4 s is not a failure, and neither is a connection it closes
// well after the last key while it still sends; only 4.5 s of silence after
// that key is.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { drawMainMenu } = require('../helpers/main_menu');
const { tapAt } = require('../helpers/phone_ptt');
const { waitForSheetSettled } = require('../helpers/layout');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

// A scripted PTT on its main menu: `G` Enter asks to confirm, `y` Enter shows
// the stay-time pause (menu.c#Goodbye, xyz.c), each `answerMs` after the send.
// The key on the pause is the last: `lastKey` says what follows it, as
// [ms after the key, 'draws' | 'closes'].
async function bootGoodbye(page, { answerMs, lastKey }) {
  // The logout's own screens (main menu, confirmation, pause) are PTT's grid;
  // only the waits are under test here.
  await bootOffline(page, ptt, { nativeGridGuard: 'off' });
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await recordHints(page);
  await drawMainMenu(page);
  await page.evaluate(({ answerMs, lastKey }) => {
    const u2b = str => [...str].map(ch => {
      const c = ch.charCodeAt(0);
      return c < 0x80 ? ch
        : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
    }).join('');
    const rows = window.__app.buf.rows;
    const at = (row, text) => `\x1b[${row};1H` + u2b(text);
    const clear = '\x1b[H\x1b[2J';
    const ask = '您確定要離開【 批踢踢實業坊 】嗎(Y/N)？[N] ';
    const width = [...ask].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
    // The answer field, the cursor on it (vtuikit.c#vgetstring).
    const confirm = at(rows - 1, ask) + `\x1b[0;7m \x1b[m\x1b[${rows - 1};${width + 1}H`;
    const pause = clear + at(rows, ' ◆ 此次停留時間: 0 小時 12 分                                  [按任意鍵繼續]');
    window.__sent = [];
    window.__stubWSSent = data => {
      const keys = data.replace(/\f/g, '');
      if (!keys) return;
      window.__sent.push(keys);
      const answer = { 'G\r': confirm, 'y\r': pause }[keys];
      if (answer) return void setTimeout(() => window.__app.onData(answer), answerMs);
      if (keys !== ' ') return;
      for (const [ms, what] of lastKey) {
        setTimeout(() => (what === 'closes' ? window.__stubWS.close() : window.__app.onData(clear + at(1, 'bye'))), ms);
      }
    };
  }, { answerMs, lastKey });
  await tapAt(page, page.locator('[data-key="__more"]'));
  await waitForSheetSettled(page, 'more');
  await tapAt(page, page.locator('[data-key="__logout"]'));
  await tapAt(page, page.locator('[data-key="__logoutYes"]'));
}

const loggedOut = page => page.evaluate(() => window.__i18n('alert_loggedOutHeader'));
const failure = async page => (await recordedHints(page)).filter(h => h.startsWith('登出失敗'));

test.describe('logging out over a slow PTT', () => {
  test('PTT answering every 4 s and closing 8 s after the last key: logged out', async ({ page }) => {
    await bootGoodbye(page, { answerMs: 4000, lastKey: [[4000, 'draws'], [8000, 'closes']] });
    await expect(page.locator('#reactAlert')).toContainText(await loggedOut(page), { timeout: 30000 });
    expect(await page.evaluate(() => window.__sent)).toEqual(['G\r', 'y\r', ' ']);
    expect(await failure(page)).toEqual([]);
  });

  test('PTT silent after the last key: the logout is reported as failed', async ({ page }) => {
    await bootGoodbye(page, { answerMs: 30, lastKey: [] });
    await expect.poll(() => failure(page), { timeout: 15000 })
      .toEqual([expect.stringContaining('送出後 PTT 沒有斷線')]);
    expect(await page.evaluate(() => window.__app.logout.active)).toBe(false);
    await expect(page.locator('#reactAlert button')).toHaveCount(0);
  });
});
