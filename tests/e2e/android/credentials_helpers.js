// The installed debug app, native message bridge and Android Keystore remain real.
// Only PTT transport is substituted. The shared fixture disables device networks
// before starting the app, including the initial page before Playwright attaches.
const { createHmac } = require('crypto');
const { spawnSync } = require('child_process');
const { test, expect, envError } = require('./fixtures');
const { sdkTool, classifyForeground, isPackageStable, appCrashExcerpt } = require('./android_env');
const { installReplay, installOfflineNetwork, waitConnected } = require('../helpers/replay');
const { drawMainMenu } = require('../helpers/main_menu');
const { expectPrivateRecording } = require('../helpers/credential_privacy');
const ptt = require('../helpers/ptt');

const ACCOUNT = 'localreader';
const PASSWORD = 'synthetic-local-password';
// RFC 6238's SHA-1 test key, represented as Base32 for the shared settings form.
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const RECORD = 'no_backup/device-credentials';
const LEGACY = {
  autoLoginUser: 'legacyreader',
  autoLoginPassword: 'synthetic-legacy-password',
  autoLoginOtpSecret: 'JBSWY3DPEHPK3PXP',
};
const text = (page, key) => page.evaluate(value => window.__i18n(value), key);
const field = (page, name) => page.locator(`.PrefModal input[name="${name}"]`);
const saveButton = async page => page.locator('.PrefModal').getByRole('button', {
  name: await text(page, 'options_credentialsSave'), exact: true,
});
const status = page => page.evaluate(async () => {
  const { requestAndroid } = await import('/src/js/android_bridge.js');
  const { id, ...result } = await requestAndroid('getCredentialStatus');
  return result;
});

async function preparePage(page, autoLogin = false) {
  await installReplay(page);
  await installOfflineNetwork(page);
  await page.addInitScript(({ key, autoLogin }) => {
    const current = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...current, values: {
      ...current.values, mobileLayout: 'on', autoLogin, autoLoginSkipWelcome: false,
      autoLoginUser: '', autoLoginPassword: '', autoLoginOtpSecret: '',
    } }));
    window.__credentialSends = [];
    window.__stubWSSent = bytes => window.__credentialSends.push(bytes);
  }, { key: ptt.PREF_KEY, autoLogin });
  await page.reload();
  await waitConnected(page);
  await expect.poll(() => page.evaluate(() => window.__PTT_ANDROID__?.encryptedCredentials)).toBe(true);
}

async function openSettings(page) {
  await drawMainMenu(page);
  await page.locator('[data-key="__more"]').click();
  await page.locator('[data-key="__settings"]').click();
  await page.locator('.PrefModal [data-pref-category="autologin"]').click();
  await expect(field(page, 'autoLoginUser')).toBeVisible();
}

async function saveLocal(page, withSecret = true) {
  await openSettings(page);
  await saveEnteredLocal(page, withSecret);
}

async function saveEnteredLocal(page, withSecret = true) {
  await expect(page.getByRole('radio', {
    name: await text(page, 'options_credentialsSource_local'), exact: true,
  })).toBeChecked();
  await field(page, 'autoLoginUser').fill(ACCOUNT);
  await field(page, 'autoLoginPassword').fill(PASSWORD);
  await field(page, 'autoLoginOtpSecret').fill(withSecret ? SECRET : '');
  await (await saveButton(page)).click();
  await expect(field(page, 'autoLoginUser')).toHaveValue('');
  await expect(field(page, 'autoLoginPassword')).toHaveValue('');
  await expect(field(page, 'autoLoginOtpSecret')).toHaveValue('');
  await expect(field(page, 'autoLoginUser')).toHaveAttribute('placeholder',
    await text(page, 'placeholder_local_user_saved'));
  await expect(field(page, 'autoLoginOtpSecret')).toHaveAttribute('placeholder',
    await text(page, `placeholder_local_otpSecret_${withSecret ? 'saved' : 'empty'}`));
  await page.locator('.PrefModal').getByRole('button', { name: 'Close', exact: true }).click();
}

const storedValues = page => page.evaluate(key =>
  JSON.parse(localStorage.getItem(key) || '{}').values || {}, ptt.PREF_KEY);

async function seedLegacy(page) {
  // Simulate persisted preferences from the old APK after the clean fixture has
  // booted. preparePage intentionally clears these fields during normal reloads.
  await page.evaluate(({ key, legacy }) => {
    const current = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...current, values: {
      ...current.values, ...legacy, highlightAuthorComments: false,
    } }));
  }, { key: ptt.PREF_KEY, legacy: LEGACY });
}

async function requestDeletion(page, kind) {
  const key = kind === 'local' ? 'options_credentialsDeleteLocal' : 'options_credentialsDeleteLegacy';
  await page.locator('.PrefModal').getByRole('button', {
    name: await text(page, key), exact: true,
  }).click();
  const dialog = page.getByRole('dialog', { name: await text(page, key), exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function finishDeletion(page, dialog, confirm) {
  await dialog.getByRole('button', {
    name: await text(page, confirm ? 'options_credentialsConfirmDelete' : 'options_credentialsCancelDelete'),
    exact: true,
  }).click();
  await expect(dialog).toHaveCount(0);
}

async function selectRetainedSource(page, source) {
  await openSettings(page);
  await page.getByRole('radio', {
    name: await text(page, 'options_credentialsSource_' + source), exact: true,
  }).click();
  for (const name of ['autoLoginUser', 'autoLoginPassword', 'autoLoginOtpSecret']) {
    await expect(field(page, name)).toHaveValue('');
  }
  await expect.poll(async () => (await status(page)).source).toBe(source);
  await expect(await saveButton(page)).toBeDisabled();
  await page.locator('.PrefModal').getByRole('button', { name: 'Close', exact: true }).click();
}

// Limits (ms) that keep an unresponsive emulator an environment verdict instead of
// a silent run into the 180 s test timeout (issue #371).
const REOPEN = { shell: 20000, foreground: 15000, budget: 60000, minWebView: 10000, stable: 20000 };
const stamp = () => new Date().toISOString().slice(11, 23);

// Reject with an [android-env] error when `promise` does not settle in `ms`.
function bounded(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(envError(`${what} did not finish within ${ms / 1000}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const timed = async (steps, name, run) => {
  const t0 = Date.now();
  try { return await run(); } finally { steps.push(`${name}=${Date.now() - t0}ms`); }
};

// Capture the evidence a 180 s timeout used to lose: foreground line, device screen,
// logcat tail. Every probe is best-effort and bounded so it cannot hang the failure.
async function captureReopenEvidence(apk, steps, reason) {
  const quiet = (promise, ms) => bounded(promise, ms, 'evidence probe').then(String, () => '');
  const dump = await quiet(apk.device.shell('dumpsys activity activities'), 10000);
  const resumed = dump.split('\n').find(line => /topResumedActivity|mResumedActivity/.test(line));
  const logcat = (await quiet(apk.device.shell('logcat -d -b main,crash -t 400'), 10000)).trim();
  const crash = appCrashExcerpt(logcat, apk.pkg);
  const info = test.info();
  const file = info.outputPath(`reopen-screen-${Date.now()}.png`);
  const shot = await bounded(apk.device.screenshot({ path: file }), 10000, 'screenshot').then(() => true, () => false);
  if (shot) await info.attach('reopen-device-screen', { path: file, contentType: 'image/png' });
  if (logcat) await info.attach('reopen-logcat-tail', { body: logcat, contentType: 'text/plain' });
  console.log(`[android-e2e] reopen failed (${reason}); steps: ${steps.join(' ')}; resumed: ${(resumed || 'none').trim()}${crash ? '; app crash found' : ''}`);
  return crash;
}

// Wait until the package manager reports `pkg` installed. APK replacement and
// `pm clear` return before the package is usable; starting the app in that window
// can leave the launcher in front.
async function waitPackageStable(device, pkg) {
  const t0 = Date.now();
  while (Date.now() - t0 < REOPEN.stable) {
    const out = await bounded(device.shell(`pm path ${pkg}`), REOPEN.shell, 'pm path').then(String, () => '');
    if (isPackageStable(out)) {
      console.log(`[android-e2e] ${stamp()} package ${pkg} stable after ${Date.now() - t0}ms`);
      return;
    }
    // sleep-ok: the package manager exposes no completion signal; poll its state.
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw envError(`${pkg} not reported installed by the package manager within ${REOPEN.stable / 1000}s`);
}

// Start the activity, confirm it is the resumed one, retry the start once.
async function startForeground(apk, deadline) {
  let last = null;
  let startError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    try {
      await bounded(apk.device.shell(`am start -W -n ${apk.activity}`), Math.min(REOPEN.shell, left), 'am start -W');
    } catch (error) {
      // A hung start still gets the second attempt while the budget allows.
      startError = error;
      continue;
    }
    const until = Math.min(Date.now() + REOPEN.foreground, deadline);
    do {
      const dump = await bounded(apk.device.shell('dumpsys activity activities'), REOPEN.shell, 'dumpsys activity').then(String, () => '');
      last = classifyForeground(dump, apk.pkg);
      if (last.state === 'foreground') return attempt;
      // sleep-ok: foreground state has no push signal; poll the activity stack.
      await new Promise(resolve => setTimeout(resolve, 500));
    } while (Date.now() < until);
  }
  if (!last && startError) throw startError;
  throw envError(`${apk.pkg} was not in the foreground after starting it (resumed: ${last?.resumed ?? 'none'})`);
}

// A fresh OS process destroys the page-lifetime login cache. Reattaching alone
// must not count as a persistence test; install the offline transport and reload
// the new WebView before presenting any synthetic PTT prompts. Steps before the
// page attaches are bounded to REOPEN.budget in total.
async function reopen(apk, { host = 'localhost', autoLogin = true, clear = false } = {}) {
  const steps = [];
  const deadline = Date.now() + REOPEN.budget;
  let page;
  try {
    await timed(steps, 'force-stop', () => bounded(apk.device.shell(`am force-stop ${apk.pkg}`), REOPEN.shell, 'am force-stop'));
    if (clear) {
      await timed(steps, 'clear', async () => {
        await bounded(apk.device.shell(`pm clear ${apk.pkg}`), REOPEN.shell, 'pm clear');
        await waitPackageStable(apk.device, apk.pkg);
        await bounded(apk.device.shell(`pm grant ${apk.pkg} android.permission.POST_NOTIFICATIONS`), REOPEN.shell, 'pm grant');
      });
    }
    const xml = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?><map>" +
      "<boolean name='dev_server_enabled' value='true' />" +
      `<string name='dev_server_url'>http://${host}:8080/</string></map>`;
    await timed(steps, 'prefs', () => bounded(apk.device.shell(`run-as ${apk.pkg} sh -c "mkdir -p shared_prefs && echo \\"${xml}\\" > shared_prefs/app_settings.xml"`), REOPEN.shell, 'run-as prefs write'));
    const attempt = await timed(steps, 'start', () => startForeground(apk, deadline));
    if (attempt > 1) steps.push('start-retried');
    // The only WebView attach in this file: bounded by what is left of the budget.
    const webView = await timed(steps, 'webview', () => bounded(
      apk.device.webView({ pkg: apk.pkg }),
      Math.max(REOPEN.minWebView, deadline - Date.now()),
      'Credential test attaching to the new WebView'));
    page = await webView.page();
  } catch (error) {
    const crash = await captureReopenEvidence(apk, steps, error.message);
    // The app itself crashed (for example a migration bug after the APK replacement):
    // a real failure (exit 1), not an environment verdict.
    if (crash) throw new Error(`${apk.pkg} crashed while reopening:\n${crash}`, { cause: error });
    throw error;
  }
  console.log(`[android-e2e] ${stamp()} reopen steps: ${steps.join(' ')}`);
  await expect.poll(() => page.url(), { timeout: 15000 }).toMatch(new RegExp(`^http://${host.replaceAll('.', '\\.')}:8080/`));
  await preparePage(page, autoLogin);
  return page;
}

async function drawPrompt(page, prompt) {
  await page.evaluate(value => {
    const encoded = [...value].map(character => {
      const code = character.charCodeAt(0);
      return code < 0x80 ? character : String.fromCharCode(
        window.lib.u2bArray[2 * code], window.lib.u2bArray[2 * code + 1]);
    }).join('');
    window.__app.onData('\x1b[H\x1b[2J' + encoded);
  }, prompt);
}

const sent = page => page.evaluate(() => window.__credentialSends.join(''));

// Independent RFC 6238 computation, rather than reusing the product's generator.
function referenceTotp(atMs) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 30000)));
  const digest = createHmac('sha1', '12345678901234567890').update(counter).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function expectLocalLogin(page, withSecret = true) {
  await drawPrompt(page, '請輸入代號');
  await expect.poll(() => sent(page), { timeout: 15000 }).toContain(ACCOUNT + '\r');
  await drawPrompt(page, '請輸入密碼');
  await expect.poll(() => sent(page)).toContain(PASSWORD + '\r');
  if (withSecret) {
    const before = Date.now();
    await drawPrompt(page, '請輸入兩階段(2FA)驗證碼(6位限時數字 或8位救援碼):');
    await expect.poll(async () => /\d{6}\r$/.test(await sent(page)), { timeout: 10000 }).toBe(true);
    const actual = (await sent(page)).match(/(\d{6})\r$/)[1];
    const after = Date.now();
    expect([referenceTotp(before), referenceTotp(after)]).toContain(actual);
  }
  await drawMainMenu(page);
}

function installApk(android, file, extra = []) {
  const result = spawnSync(sdkTool('adb'), ['-s', android.serial, 'install', '-r', '-t', '-g', ...extra, file], {
    encoding: 'utf8', timeout: 90000,
  });
  expect(result.status, result.stderr || result.stdout || String(result.error)).toBe(0);
}


module.exports = { ACCOUNT, PASSWORD, SECRET, RECORD, LEGACY, text, field, status, preparePage, openSettings, saveLocal, saveEnteredLocal, storedValues, seedLegacy, requestDeletion, finishDeletion, selectRetainedSource, reopen, waitPackageStable, drawPrompt, sent, expectLocalLogin, installApk, test, expect, expectPrivateRecording, ptt };
