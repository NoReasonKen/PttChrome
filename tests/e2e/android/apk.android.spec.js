// Android APK（WebView 殼，docs/android-app.md）在模擬器上的真觸控／真按鍵。
// 守的是只有殼才有、手機 Chrome 那組（mobile_input）測不到的原生那層：
//   1. 系統返回鍵走 MainActivity 的 OnBackPressedCallback：WebView 能 goBack 就交給網頁
//      （history sentinel → guard → 送鍵出口）；不能 goBack（還沒疊 sentinel）就問網頁
//      pttHostBack()，網頁放行才把 App 丟到背景、不結束（結束＝斷線）；
//   2. 文章裡的網址（target=_blank）走 onCreateWindow 交給外部瀏覽器，BBS 畫面不被換掉；
//   3. 軟鍵盤疊在 WebView 上、不縮 WebView（縮了＝改列數、重送 NAWS），高度由原生
//      'pttandroid:ime' reports overlap for forms and dismissal; terminal chrome stays put.
//   4. A load reached from the load-failure page (重新載入, or an external article link while
//      it shows) leaves no history under the reading page, so Back before any touch still asks
//      the page instead of leaving it for the blank error-page entry (#392).
//   5. Home and reopening from the launcher does not raise the keyboard: #t keeps its focus
//      but is read-only, so Android sees no text field. The keyboard button still raises it.
// 網頁是 host 的 dev server（APK 的 dev server 模式，fixtures.js#apk），PTT 連線是離線重放
// （stub 攔 APK 本機 proxy 那條 ws://127.0.0.1:<port>/bbs/<token>）。
// 密碼管理員／Google 登入 bridge 沒有測：模擬器上沒有 Google 帳號與已存密碼。
const { test, expect, webviewOrigin, DEV_URL } = require('./fixtures');
const { parseResumedPackage, parseResumedActivity, parseImeAutoShows, toDevicePoint } = require('./android_env');
const {
  article,
  byKey,
  rectOf,
  lastRowBottom,
  waitOnSentinel,
  recordBackGuard,
  backGuardDiag,
  openScreen,
  recordTouches,
  tap,
  keyevent,
  collectSent,
  sentText,
} = require('./screen');

// 左鍵關掉：真 tap 落在終端機上時不可以自己送鍵（左側退出帶、邊緣翻頁）。
const PREFS = { mouseLeftClick: false };
const CHROME = 'com.android.chrome';

const resumedPackage = (device) => device.shell('dumpsys activity activities').then((b) => parseResumedPackage(String(b)));
const resumedActivity = (device) => device.shell('dumpsys activity activities').then((b) => parseResumedActivity(String(b)));
// 同一份文件、同一條連線：Activity／WebView 被重建的話，舊的 page 會關掉（evaluate 丟錯）或旗標不見。
const sameDocument = (page) =>
  page.evaluate(() => !!window.__sameDocument && window.__app.isConnected()).catch(() => false);
// Keyboard overlap reported by the host, also available to form overlays.
const kbInset = (page) =>
  page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vv-kb-inset')) || 0);

async function bringBack(apk, { launcher = false } = {}) {
  // singleTask ⇒ 叫回既有的那個 Activity（不新建、不重載）。
  // `launcher`: the intent an app icon sends, a forward navigation into the window.
  const intent = launcher ? '-a android.intent.action.MAIN -c android.intent.category.LAUNCHER ' : '';
  const started = String(await apk.device.shell(`am start ${intent}-n ${apk.activity}`));
  await expect
    .poll(() => resumedPackage(apk.device), { timeout: 15000 })
    .toBe(apk.pkg)
    .catch(async (e) => {
      throw new Error(`${e.message}\nam start：${started.trim()}\n${await taskStack(apk.device)}`);
    });
}

// 失敗現場：各 task 裡疊了哪些 Activity（fixture 收尾會 force-stop，事後看不到）。
const taskStack = (device) =>
  device
    .shell('dumpsys activity activities')
    .then((b) =>
      String(b)
        .split('\n')
        .filter((l) => /^\s*\* Task\{/.test(l) || /Hist\s+#|ResumedActivity/.test(l))
        .join('\n')
    )
    .then(async (s) => {
      const ev = String(await device.shell('logcat -d -b events'))
        .split('\n')
        .filter((l) => /wm_set_resumed_activity|wm_create_activity|wm_task_to_front/.test(l))
        .slice(-12)
        .join('\n');
      return `${s}\n${ev}`;
    })
    .catch((e) => String(e));

test.describe('Android APK：返回鍵、外部連結、軟鍵盤（真觸控／真按鍵）', () => {
  test.skip(!article, '尚無 article cassette');

  test('返回鍵：沒有 sentinel 也先問網頁，連按兩下才丟到背景、不斷線；疊了 sentinel 之後交給網頁的 guard', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    expect(await resumedPackage(device)).toBe(apk.pkg);

    // 還沒有任何 user activation ⇒ 沒有 sentinel ⇒ WebView 不能 goBack ⇒ 原生改問網頁 pttHostBack()。
    // 從外部連結開 App、自動登入＋跳文全程沒碰畫面就是這個狀態（修之前左滑直接退回 LINE）。
    // cassette 畫面是 pageState 0 ⇒ ← 照實被擋 ⇒ 第一下只提示怎麼離開，App 留在前景。
    expect(await page.evaluate(() => !!(history.state && history.state.pttchromeBackGuard))).toBe(false);
    await recordBackGuard(page);
    await keyevent(device, 'KEYCODE_BACK');
    await expect
      .poll(() => page.evaluate(() => window.__diag.hints.length), { message: '沒有 sentinel 時返回沒有交給網頁' })
      .toBe(1)
      .catch(async (e) => {
        throw new Error(`${e.message}\n現場：${await backGuardDiag(page)}，前景：${await resumedPackage(device)}`);
      });
    expect(await page.evaluate(() => window.__diag.navs)).toEqual(['ArrowLeft']);
    expect(await resumedPackage(device)).toBe(apk.pkg);

    // 送不出去的 back 在 800ms 內連兩下＝逃生：網頁放行 ⇒ moveTaskToBack（不結束、不斷線）。
    // 兩下放在同一個 `input keyevent` 裡：分兩次 adb shell，在 CI 的負載下間隔會超過 800ms。
    await keyevent(device, 'KEYCODE_BACK KEYCODE_BACK');
    await expect.poll(() => resumedPackage(device), { timeout: 15000 }).not.toBe(apk.pkg);
    await bringBack(apk);
    expect(await sameDocument(page)).toBe(true);

    // 疊了 sentinel ⇒ 返回交給網頁：guard 接住、交給送鍵出口、補回 sentinel，App 留在前景。
    // （原生 Pixel 6 尺寸下 cassette 畫面是 pageState 0，← 照實被擋，見 mobile_input 的說明。）
    await tap(page, device, 'blank-terminal');
    await waitOnSentinel(page);
    await recordBackGuard(page);
    await keyevent(device, 'KEYCODE_BACK');
    await expect
      .poll(() => page.evaluate(() => window.__diag.navs.length), { message: '返回沒有交給網頁的 guard' })
      .toBe(1)
      .catch(async (e) => {
        throw new Error(`${e.message}\n現場：${await backGuardDiag(page)}，前景：${await resumedPackage(device)}`);
      });
    await waitOnSentinel(page, { timeout: 10000 });
    expect(await page.evaluate(() => window.__diag.navs)).toEqual(['ArrowLeft']);
    expect(await resumedPackage(device)).toBe(apk.pkg);
    expect(await sameDocument(page)).toBe(true);
  });

  test('文章裡的網址：交給外部瀏覽器，BBS 畫面留著', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    const href = await page.evaluate(() => {
      window.__sameDocument = true;
      const vh = innerHeight;
      for (const a of document.querySelectorAll('#mainContainer a[href^="http"]')) {
        const r = a.getBoundingClientRect();
        if (a.querySelector('img') || !r.width || r.top < 0 || r.bottom > vh) continue;
        a.setAttribute('data-e2e-link', '');
        return a.href;
      }
      return null;
    });
    expect(href, 'cassette 畫面上沒有可點的網址').not.toBeNull();
    const before = page.url();
    const appTask = (await resumedActivity(device)).task;

    await tap(page, device, '[data-e2e-link]');
    // 等 Chrome 在**自己的 task** 開好分頁。只看套件名不夠：Chrome 的跳板 IntentDispatcher 先疊在
    // App 的 task 裡（那一刻前景已是 Chrome），約 0.2s 後才開真分頁 ⇒ 太早叫回 App 會被它蓋掉（wm 事件實測）。
    await expect
      .poll(
        async () => {
          const r = await resumedActivity(device);
          return !!r && r.pkg === CHROME && r.task !== appTask;
        },
        { timeout: 20000, message: '外部連結沒有在 Chrome 自己的 task 開起來' }
      )
      .toBe(true);
    expect(page.url()).toBe(before);

    await bringBack(apk);
    expect(await sameDocument(page)).toBe(true);
    expect(page.url()).toBe(before);
  });

  test('the keyboard covers a stationary WebView and toolbar; native overlap and Back still work', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    const size0 = await page.evaluate(() => ({ h: innerHeight, rows: window.__app.buf.rows }));

    await tap(page, device, byKey('__keys'));
    await expect(page.locator('#mobileKeypad')).toBeVisible();
    const layout = async () => ({
      bar: await rectOf(page, '.mobileToolbarBar'),
      panel: await rectOf(page, '#mobileKeypad'),
      lastRow: await lastRowBottom(page),
    });
    await expect.poll(async () => (await lastRowBottom(page)) - (await rectOf(page, '#mobileKeypad')).top)
      .toBeLessThanOrEqual(0.5);
    const before = await layout();
    await tap(page, device, byKey('__keyboard'));
    await expect.poll(() => kbInset(page), { timeout: 10000 }).toBeGreaterThan(100);
    expect(await page.evaluate(() => window.__app.softKeyboard)).toBe(true);

    // 鍵盤疊在上面、WebView 沒被縮（縮了就是 layout resize ⇒ 改列數）。
    expect(await page.evaluate(() => ({ h: innerHeight, rows: window.__app.buf.rows }))).toEqual(size0);
    await expect.poll(layout).toEqual(before);
    expect(before.bar.bottom).toBeGreaterThan(size0.h - (await kbInset(page)));

    // 返回鍵：IME 吃掉、只收鍵盤（原生回報 0 ⇒ softKeyboard 歸零），不送 ←、App 留在前景。
    await collectSent(page);
    await keyevent(device, 'KEYCODE_BACK');
    await expect.poll(() => kbInset(page), { timeout: 10000 }).toBe(0);
    await expect.poll(() => page.evaluate(() => window.__app.softKeyboard)).toBe(false);
    await expect.poll(layout).toEqual(before);
    expect(await resumedPackage(device)).toBe(apk.pkg);
    // 柵欄：送出的 bytes 依序，返回鍵若被當成 ← 送了會排在 Escape 前面。
    await tap(page, device, byKey('Escape'));
    await expect.poll(() => sentText(page)).toContain('\x1b');
    expect(await sentText(page)).toBe('\x1b');
  });

  test('Home and back from the launcher: #t stays focused and read-only, the keyboard stays down', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    const terminal = () =>
      page.evaluate(() => {
        const t = document.getElementById('t');
        return { focused: document.hasFocus() && document.activeElement === t, readOnly: t.readOnly };
      });
    const autoShows = async () => {
      const dump = String(await device.shell('dumpsys input_method'));
      // Without the history the comparison below would pass on nothing.
      expect(dump).toContain('mImeTrackerService#History');
      return parseImeAutoShows(dump, apk.pkg);
    };

    await tap(page, device, 'blank-terminal');
    await expect.poll(terminal).toEqual({ focused: true, readOnly: true });
    const before = await autoShows();

    await keyevent(device, 'KEYCODE_HOME');
    await expect.poll(() => resumedPackage(device), { timeout: 15000 }).not.toBe(apk.pkg);
    await bringBack(apk, { launcher: true });
    // Android decides about the keyboard as the window gains focus, before the page hears of it.
    await expect.poll(terminal, { timeout: 10000 }).toEqual({ focused: true, readOnly: true });
    expect((await autoShows()).filter((id) => !before.includes(id))).toEqual([]);
    expect(await kbInset(page)).toBe(0);
    expect(await sameDocument(page)).toBe(true);

    // This device does raise a keyboard when asked, so its staying down above means something.
    await tap(page, device, byKey('__keys'));
    await tap(page, device, byKey('__keyboard'));
    await expect.poll(() => kbInset(page), { timeout: 10000 }).toBeGreaterThan(100);
  });
});

// ---- Load-failure page (MainActivity#errorPageHtml) -> a successful load (#392) ----

// The reading page once it has booted: the same Playwright page when the WebView navigated in
// place, or the page of a new WebView when the app rebuilt it. `pttHostBack` exists once the
// page's history guard is installed, which is what a Back before any touch relies on.
async function bootedReadingPage(context, diag) {
  let found = null;
  await expect
    .poll(
      async () => {
        for (const p of context.pages()) {
          if (p.isClosed() || !p.url().startsWith(DEV_URL)) continue;
          const ok = await p.evaluate(() => !!window.__app && typeof window.pttHostBack === 'function').catch(() => false);
          if (ok) {
            found = p;
            return true;
          }
        }
        return false;
      },
      { timeout: 60000, message: `the reading page did not boot after leaving the load-failure page (${diag})` }
    )
    .toBe(true);
  return found;
}

// Back before any touch, as after a cold start: the WebView has no history under the reading
// page, so the host asks the page (pttHostBack) and the same document stays up in the app.
async function expectBackAsksThePage(apk, page) {
  await page.evaluate(() => {
    window.__sameDocument = true;
    window.__hostBackCalls = 0;
    const hostBack = window.pttHostBack;
    window.pttHostBack = () => {
      window.__hostBackCalls++;
      return hostBack();
    };
  });
  const historyBefore = await page.evaluate(() => history.length);
  await keyevent(apk.device, 'KEYCODE_BACK');
  const state = () =>
    page
      .evaluate(() => ({
        sameDocument: !!window.__sameDocument,
        hostBackCalls: window.__hostBackCalls,
        historyLength: history.length,
      }))
      .catch((e) => ({ error: String(e).split('\n')[0] }));
  await expect
    .poll(state, {
      timeout: 10000,
      message: `Back before any touch must ask the page and keep it (history.length before Back: ${historyBefore})`,
    })
    .toEqual({ sameDocument: true, hostBackCalls: 1, historyLength: 1 });
  expect(await resumedPackage(apk.device)).toBe(apk.pkg);
}

test.describe('Android APK: leaving the load-failure page keeps a cold-start history', () => {
  // The app starts with nothing behind the dev URL, so it opens on its load-failure page.
  // The PTT connection the reading page then attempts goes through the native proxy and cannot
  // leave the emulator (the worker turned its network off); no cassette is needed.
  test.use({ apkServing: false });

  test('重新載入 loads the reading page; Back before any touch asks the page', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    apk.serveDevServer();

    // Real OS tap on the 重新載入 link (its center, through the page's zoom, plus the WebView's origin).
    const target = await page.evaluate((label) => {
      const a = [...document.querySelectorAll('a')].find((el) => el.textContent.trim() === label);
      const r = a.getBoundingClientRect();
      const vv = window.visualViewport;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      return {
        hit: document.elementFromPoint(x, y) === a,
        x: (x - vv.offsetLeft) * vv.scale,
        y: (y - vv.offsetTop) * vv.scale,
        dpr: devicePixelRatio,
      };
    }, '重新載入');
    expect(target.hit, '重新載入 is not on screen').toBe(true);
    const origin = await webviewOrigin(device);
    const p = toDevicePoint(origin, target.dpr, target);
    await device.shell(`input tap ${p.x} ${p.y}`);

    const reading = await bootedReadingPage(page.context(), `tapped ${JSON.stringify(p)}, WebView ${JSON.stringify(origin)}`);
    await expectBackAsksThePage(apk, reading);
  });

  test('an external article link opens the article; Back before any touch asks the page', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    apk.serveDevServer();

    const fragment = 'Test/M.1234567890.A.ABC.html';
    await device.shell(
      `am start -W -n ${apk.activity} -a android.intent.action.VIEW -d https://www.ptt.cc/bbs/${fragment}`
    );
    const reading = await bootedReadingPage(page.context(), 'after the external article link');
    // The article reaches the page through its open-site deep link (the fragment it loaded with);
    // opening it needs PTT, which this offline run does not have.
    expect(await reading.evaluate(() => performance.getEntriesByType('navigation')[0].name)).toBe(`${DEV_URL}#${fragment}`);
    await expectBackAsksThePage(apk, reading);
  });
});
