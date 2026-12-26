// 手機底部工具列（docs/mobile.md「底部工具列」）：tap 不叫鍵盤、按鈕依畫面顯示、
// 按鍵面板送鍵、黏滯 Ctrl、終端機排在工具列／面板上方。
// 只在 `offline-mobile` project 跑（Pixel 7 模擬：hasTouch + isMobile ⇒
// pointer: coarse、hover: none），`offline` project 以 testIgnore 排除。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { findCassettes, bootOffline, replayCassette, waitScreenSettled } = require('../helpers/replay');
const { waitForSheetSettled, waitRectStable, waitPreviewsSettled } = require('../helpers/layout');
const { pasteText } = require('../helpers/real_input');

const articles = findCassettes('article');

const inputMode = (page) => page.evaluate(() => document.getElementById('t').getAttribute('inputmode'));
const focusedIsT = (page) => page.evaluate(() => document.activeElement === document.getElementById('t'));
const scrollTop = (page) => page.evaluate(() => window.__app.view.mainDisplay.scrollTop);
const byKey = (page, k) => page.locator(`[data-key="${k}"]`);
const readOnlyT = (page) => page.evaluate(() => document.getElementById('t').readOnly);

async function collectSent(page) {
  await page.evaluate(() => {
    window.__sent = [];
    window.__stubWSSent = (s) => window.__sent.push(s);
  });
}
const sentText = (page) => page.evaluate(() => (window.__sent || []).join(''));

// 文章列表一整幀（指紋同 article_search.offline.spec.js）。PTT's own list: the tests
// that draw it turn easy reading off, which would otherwise take the list over.
async function drawArticleList(page) {
  await page.evaluate(() => {
    const u2b = (str) => {
      let out = '';
      for (const ch of str) {
        const c = ch.charCodeAt(0);
        if (c < 0x80) {
          out += ch;
          continue;
        }
        out += String.fromCharCode(window.lib.u2bArray[2 * c]) + String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
      }
      return out;
    };
    const REV = '\x1b[7m';
    const OFF = '\x1b[0m';
    let d = '\x1b[2J';
    d += '\x1b[1;1H' + REV + u2b('【板主：test】看板《Test》'.padEnd(80)) + OFF;
    d += '\x1b[2;1H' + u2b('[←]離開 [→]閱讀 [^P]發表文章 [b]備忘錄');
    d += '\x1b[3;1H' + REV + u2b('  編號    日 期 作  者       文  章  標  題'.padEnd(70)) + OFF;
    for (let i = 0; i < 3; i++)
      d += '\x1b[' + (4 + i) + ';1H' + u2b(String(1233 + i).padStart(7) + '     9/01 testuser     □[閒聊] 測試' + i);
    d += '\x1b[24;1H' + u2b(' 文章選讀  (y)回應(X)推文(^X)轉錄 ');
    d += '\x1b[4;1H';
    window.__app.onData(d);
  });
  await waitScreenSettled(page, { 2: '編號', 23: '文章選讀' });
}

// 終端機最後一列的下緣（CSS px）。
const lastRowBottom = (page) =>
  page.evaluate(() => {
    const rows = document.querySelectorAll('#mainContainer [data-type="bbsline"]');
    const r = rows[rows.length - 1].getBoundingClientRect();
    return r.bottom;
  });

// The first cases start on a cold dev server; on one CPU core that alone can take
// most of the default 60 s.
test.describe.configure({ timeout: 120000 });

test.describe('手機底部工具列（離線重放）', () => {
  test('裝置偵測：模擬手機 ⇒ mobile 模式、#t inputmode=none、工具列常駐、面板收起', async ({ page }) => {
    await bootOffline(page, ptt);
    expect(await page.evaluate(() => window.__app.mobile)).toBe(true);
    expect(await inputMode(page)).toBe('none');
    await expect(byKey(page, '__keys')).toBeVisible();
    await expect(byKey(page, '__more')).toBeVisible();
    await expect(byKey(page, 'PageDown')).toHaveCount(0);
  });

  test('文章列表：出現搜尋，沒有推；點搜尋直接開彈窗（不經子選單），七種篩選都能切（4＋3 兩排 segmented，看板跳轉不在其中）', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    await expect(byKey(page, '__search')).toBeVisible();
    await expect(byKey(page, 'X')).toHaveCount(0);
    await byKey(page, '__search').tap();
    await expect(page.locator('input[name="searchKeyword"]')).toBeVisible();
    // Past four kinds the row continues on a second segmented row (#298); each
    // segment is whole and inside the sheet.
    const kinds = page.locator('[data-search-modal] [data-search-kinds="wrap"] .searchKindItem');
    await expect(kinds).toHaveCount(7);
    const outside = await kinds.evaluateAll((els) => {
      const room = els[0].closest('[data-search-modal]').getBoundingClientRect();
      return els.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width <= 0 || r.left < room.left - 1 || r.right > room.right + 1;
      }).map((el) => el.textContent);
    });
    expect(outside).toEqual([]);
    // 彈窗開著時工具列收起（同其他 modal）
    await expect(byKey(page, '__keys')).toHaveCount(0);
  });

  // A touch tap acts when the finger lifts; the browser's own click for that
  // tap must not land on the dialog it just opened under the finger.
  test('a touch tap that opens the search dialog leaves no click on the dialog', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    await page.evaluate(() => {
      window.__strayClicks = [];
      document.addEventListener('click', (e) => {
        if (e.isTrusted && !e.target.closest?.('#mobileToolbar'))
          window.__strayClicks.push(e.target.className || e.target.tagName);
      }, true);
    });
    await byKey(page, '__search').tap();
    await expect(page.locator('input[name="searchKeyword"]')).toBeVisible();
    await page.waitForTimeout(500); // sleep-ok: asserts that no click arrives
    expect(await page.evaluate(() => window.__strayClicks)).toEqual([]);
  });

  test('a click right after a tap whose click was swallowed outside the toolbar still acts', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    await byKey(page, '__search').tap();
    const keyword = page.locator('input[name="searchKeyword"]');
    await expect(keyword).toBeVisible();
    await keyword.press('Escape');
    await expect(keyword).toBeHidden();
    // A click with no touch before it, as a keyboard or assistive tool gives.
    await byKey(page, '__more').evaluate(button => button.click());
    await expect(page.locator('[data-key="__settings"]')).toBeVisible();
  });

  test('按鍵面板：送鍵、終端機底列不被工具列／面板蓋住；Ctrl＋p 送 ^P', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);

    const bar = await waitRectStable(page, '.mobileToolbarBar');
    expect(await lastRowBottom(page)).toBeLessThanOrEqual(bar.top + 0.5);

    await byKey(page, '__keys').tap();
    const panel = await waitRectStable(page, '#mobileKeypad');
    // 面板展開 ⇒ 終端機排到面板上方（PTT 的輸入列在底列，不可被蓋住）
    await expect.poll(() => lastRowBottom(page)).toBeLessThanOrEqual(panel.top + 0.5);

    await collectSent(page);
    await byKey(page, 'Escape').tap();
    await expect.poll(() => sentText(page)).toBe('\x1b');

    await collectSent(page);
    await byKey(page, '__ctrl').tap();
    await expect(byKey(page, '__ctrl')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('p');
    await expect.poll(() => sentText(page)).toBe('\x10');
    await expect(byKey(page, '__ctrl')).toHaveAttribute('aria-pressed', 'false');
    expect(await focusedIsT(page)).toBe(true);
  });

  // A focused text field makes Android raise the keyboard on return to the app
  // (tests/e2e/android/apk.android.spec.js), so #t is read-only until the reader
  // types. A hardware keyboard must not lose its first key to that.
  test('a tap leaves #t focused and read-only', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    const box = await page.locator('#mainContainer').boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 4);
    await expect.poll(() => focusedIsT(page)).toBe(true);
    expect(await readOnlyT(page)).toBe(true);
    expect(await inputMode(page)).toBe('none');
  });

  for (const [key, bytes] of [['p', 'p'], ['Enter', '\r'], ['ArrowDown', '\x1b[B']]) {
    test(`hardware keyboard: a first ${key} is sent once and #t turns editable`, async ({ page }) => {
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, { enableEasyReading: false });
      await drawArticleList(page);
      await page.evaluate(() => window.__app.setInputAreaFocus());
      expect(await readOnlyT(page)).toBe(true);
      await collectSent(page);
      await page.keyboard.press(key);
      await expect.poll(() => sentText(page)).toBe(bytes);
      expect(await readOnlyT(page)).toBe(false);
      // A later key is the fence: a second copy of the first would precede it.
      await page.keyboard.press('q');
      await expect.poll(() => sentText(page)).toBe(bytes + 'q');
    });
  }

  test('hardware keyboard: a first Ctrl+V pastes once', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    expect(await readOnlyT(page)).toBe(true);
    await collectSent(page);
    await pasteText(page, 'pasted');
    await expect.poll(() => sentText(page)).toBe('pasted');
    await page.keyboard.press('q');
    await expect.poll(() => sentText(page)).toBe('pastedq');
  });

  test('文章列表：發文按鈕送 ^P（Alt remap，不叫出瀏覽器列印）', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    await expect(byKey(page, '__post')).toBeVisible();
    await collectSent(page);
    await byKey(page, '__post').tap();
    await expect.poll(() => sentText(page)).toBe('\x10');
    expect(await focusedIsT(page)).toBe(true);
  });

  // 等待進度條（mobile_busy.js）：真 tap → 真的送出 byte → 300ms 後亮；離線重放的 stub
  // 不回應這個鍵 ⇒ 等不到 settle，BUSY_TIMEOUT_MS 後自己收。
  test('App Bar 等待進度條：送出後沒有回應就亮，逾時自己收', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    const busy = page.locator('#mobileAppBar [data-key="__busy"]');
    await expect(busy).toHaveCount(0);
    await byKey(page, '__post').tap();
    await expect(busy).toBeVisible();
    await expect(busy).toHaveCount(0, { timeout: 6000 });
  });

  test('UI 動作之後沒有送出 byte（例：列表好讀的本地捲動）不會亮進度條', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await drawArticleList(page);
    // 按鍵面板的鍵也是 UI 動作；這裡驗的是「沒有送出就不亮」：直接記一次 action，不送任何 byte。
    await page.evaluate(() => window.__app.noteUserAction());
    await page.evaluate(() => new Promise((r) => setTimeout(r, 450))); // sleep-ok: 等過 BUSY_SHOW_DELAY_MS（300）確認沒亮，否定式斷言只能等時間
    await expect(page.locator('#mobileAppBar [data-key="__busy"]')).toHaveCount(0);
  });

  test('更多：選取模式、設定、登出二段確認', async ({ page }) => {
    await bootOffline(page, ptt);
    await byKey(page, '__more').tap();
    await byKey(page, '__select').tap();
    expect(await page.evaluate(() => window.__app.mobileSelectMode)).toBe(true);
    await byKey(page, '__more').tap();
    await byKey(page, '__logout').tap();
    await expect(byKey(page, '__logoutYes')).toBeVisible();
    await waitForSheetSettled(page, 'more');
    await byKey(page, '__logoutNo').tap();
    await byKey(page, '__settings').tap();
    await expect(page.locator('.mantine-Modal-content').first()).toBeVisible();
  });

  test.describe('文章好讀', () => {
    test.skip(!articles.length, '尚無 article cassette');

    // The native event is the boundary substitute; real IME coverage lives in
    // tests/e2e/android/apk.android.spec.js and mobile_input.android.spec.js.
    test('native keyboard overlap preserves article geometry and reading position', async ({ page }) => {
      await page.addInitScript(() => { window.__PTT_ANDROID__ = { version: 'test' }; });
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, { enableEasyReading: true });
      await replayCassette(page, articles[0], { easyReading: true });
      await byKey(page, '__keys').tap();
      await waitRectStable(page, '#mobileKeypad');
      await byKey(page, 'PageDown').tap();
      await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
      await waitPreviewsSettled(page);
      await waitRectStable(page, '#mainContainer');
      const geometry = () => page.evaluate(() => {
        const app = window.__app;
        const rect = (el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, height: r.height };
        };
        return {
          toolbar: rect(document.querySelector('.mobileToolbarBar')),
          panel: rect(document.querySelector('#mobileKeypad')),
          reading: rect(app.view.mainDisplay),
          scroll: app.view.mainDisplay.scrollTop,
          rows: app.buf.rows,
          height: innerHeight,
        };
      });
      await byKey(page, '__keyboard').tap();
      const before = await geometry();
      const reportOverlap = (inset) => page.evaluate((inset) => {
        window.dispatchEvent(new CustomEvent('pttandroid:ime', { detail: { inset } }));
      }, inset);
      await reportOverlap(320);
      expect(await page.evaluate(() => window.__app.softKeyboard)).toBe(true);
      expect(await geometry()).toEqual(before);
      await reportOverlap(0);
      expect(await page.evaluate(() => window.__app.softKeyboard)).toBe(false);
      expect(await inputMode(page)).toBe('none');
      expect(await geometry()).toEqual(before);
      await byKey(page, '__keyboard').tap();
      await reportOverlap(280);
      expect(await page.evaluate(() => window.__app.softKeyboard)).toBe(true);
      expect(await geometry()).toEqual(before);
    });

    test('文章裡出現推、沒有搜尋；tap 不叫鍵盤；PgDn 捲動好讀、不搶 #t 焦點；鍵盤鈕切 inputmode', async ({ page }) => {
      test.setTimeout(90000);
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, { enableEasyReading: true });
      await replayCassette(page, articles[0], { easyReading: true });
      await expect
        .poll(() => page.evaluate(() => window.__app.view.mainDisplay.scrollHeight > window.__app.view.mainDisplay.clientHeight + 50))
        .toBe(true);
      await expect(byKey(page, 'X')).toBeVisible();
      await expect(byKey(page, '__search')).toHaveCount(0);

      // tap 畫面：inputmode 維持 none（tap 不會叫出軟鍵盤）
      const box = await page.locator('#mainContainer').boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + 40);
      expect(await inputMode(page)).toBe('none');

      await byKey(page, '__keys').tap();
      await page.evaluate(() => window.__app.setInputAreaFocus());
      const before = await scrollTop(page);
      await byKey(page, 'PageDown').tap();
      await expect.poll(() => scrollTop(page)).toBeGreaterThan(before);
      expect(await focusedIsT(page)).toBe(true);

      await byKey(page, '__keyboard').tap();
      expect(await inputMode(page)).toBe('text');
      expect(await focusedIsT(page)).toBe(true);
      await byKey(page, '__keyboard').tap();
      expect(await inputMode(page)).toBe('none');
    });

    test('文章裡：回文、重整／到底在工具列、分享在更多裡、更多裡的同主題下篇送 ]；沒有發文', async ({ page }) => {
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, { enableEasyReading: true });
      await replayCassette(page, articles[0], { easyReading: true });
      await expect(byKey(page, '__reply')).toBeVisible();
      await expect(byKey(page, '__refresh')).toBeVisible();
      await expect(byKey(page, '__end')).toBeVisible();
      await expect(byKey(page, '__share')).toHaveCount(0);
      await expect(byKey(page, '__post')).toHaveCount(0);

      // 回文開好讀的回文頁（#208），先問 PTT；這份錄音不回答那一問，
      // 所以回文按鈕由 mobile_compose.offline.spec.js 對著 PTT 原始碼畫面測。

      // Last: the recording has no answer to the jump, which holds input
      // until it gives up (#65).
      await collectSent(page);
      await byKey(page, '__more').tap();
      await expect(byKey(page, '__share')).toBeVisible();
      await byKey(page, ']').tap();
      await expect.poll(() => sentText(page)).toContain(']');
      // 點了導覽項面板自動收起
      await expect(byKey(page, '__threadNav')).toHaveCount(0);
    });
  });
});
