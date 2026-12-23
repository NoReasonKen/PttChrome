// Android 模擬器 e2e 的環境層：純函式（unit 守護 tests/unit/android_e2e.test.js）＋
// 給 fixture／scripts/run-android-e2e.mjs 共用的 adb 定位。設計見 docs/android-e2e.md。
const fs = require('fs');
const os = require('os');
const path = require('path');

// 環境問題（沒有模擬器、座標換算對不上）一律帶這個前綴丟出，
// run-android-e2e.mjs 據此把整輪判成 exit 2，而不是測試紅。
const ENV_ERROR_TAG = '[android-env]';

function classifyLaunchBrowserError(error) {
  if (error instanceof Error && error.message === 'androidDevice.launchBrowser: Device is closed') {
    return new Error(`${ENV_ERROR_TAG} ${error.message}`, { cause: error });
  }
  return error;
}

// 原生 Pixel 6（1080x2400 @420dpi ⇒ 412 CSS px 寬、DPR 2.625），跟真手機同比例。
const AVD_NAME = 'pttchrome_e2e';
const AVD_DEVICE = 'pixel_6';
const SYSTEM_IMAGE = 'system-images;android-34;google_apis;x86_64';

// 只碰模擬器：開發機上常同時連著實機（無線 adb），測試會斷網、清 Chrome 資料，
// 絕不能落到使用者的手機上。ANDROID_SERIAL 明確指定時照用（使用者自己負責）。
function pickEmulatorSerial(serials, env = {}) {
  if (env.ANDROID_SERIAL) return serials.includes(env.ANDROID_SERIAL) ? env.ANDROID_SERIAL : null;
  const emus = serials.filter((s) => /^emulator-\d+$/.test(s));
  return emus.length === 1 ? emus[0] : null;
}

// 頁面 CSS px → 螢幕 device px。origin ＝ WebView 在螢幕上的 bounds（UIAutomator），
// **不可寫死網址列高度**：斷網後系統會在狀態列下插一條「No internet connection」，
// 整個內容區往下推 55px，而且是幾秒後才出現。
function toDevicePoint(origin, dpr, { x, y }) {
  return { x: Math.round(origin.x + x * dpr), y: Math.round(origin.y + y * dpr) };
}

// `adb devices` 輸出 → 已就緒（state=device）的 serial。
function parseAdbDevices(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => /^(\S+)\s+device\b/.exec(l))
    .filter(Boolean)
    .map((m) => m[1]);
}

// 裝置資訊 log 用（CI 與本機各裝哪一版，出事時對照 docs/android-e2e.md 的 CONFIRMED 版本）。
// 系統映像 source.properties 的 Pkg.Revision；沒有 ⇒ null。
function parseImageRevision(text) {
  const m = /^Pkg\.Revision\s*=\s*(\S+)/m.exec(String(text || ''));
  return m ? m[1] : null;
}

// `dumpsys package <pkg>` 的第一個 versionName；沒有 ⇒ null。
function parseVersionName(text) {
  const m = /versionName=(\S+)/.exec(String(text || ''));
  return m ? m[1] : null;
}

// `dumpsys activity activities` → 現在在前景（resumed）的 Activity：{ pkg, task }；讀不到 ⇒ null。
// 例：`topResumedActivity=ActivityRecord{3d2a1b u0 com.android.chrome/org.chromium...Activity t15}`。
// task 用來分辨「Chrome 的跳板（IntentDispatcher）還疊在呼叫端的 task 裡」與「Chrome 已在
// 自己的 task 開好分頁」：只看套件名的話跳板一出現就成立，之後真分頁才把呼叫端蓋掉。
function parseResumedActivity(text) {
  const m = /(?:topResumedActivity|mResumedActivity)[:=]\s*ActivityRecord\{\S+ u\d+ ([\w.]+)\/\S+ t(\d+)\}/.exec(
    String(text || '')
  );
  return m ? { pkg: m[1], task: Number(m[2]) } : null;
}

// 模擬器兩次 `cat /proc/stat` 之間的 CPU 閒置比例（%，idle＋iowait 都算閒）；讀不到或差值為 0 ⇒ null。
// 開跑前用它等冷開機的背景忙碌期過去（fixtures.js#waitSystemSettled）。
function cpuIdlePercent(prevText, curText) {
  const parse = (t) => {
    const line = String(t || '').split('\n').find((l) => /^cpu\s/.test(l));
    if (!line) return null;
    const v = line.trim().split(/\s+/).slice(1, 9).map(Number);
    return { total: v.reduce((a, b) => a + (b || 0), 0), idle: (v[3] || 0) + (v[4] || 0) };
  };
  const a = parse(prevText);
  const b = parse(curText);
  if (!a || !b || b.total <= a.total) return null;
  return Math.round(((b.idle - a.idle) / (b.total - a.total)) * 100);
}

// `cmd package resolve-activity --brief -a MAIN -c HOME` → 桌面 App 套件名（最後一行 pkg/activity）。
function parseHomePackage(text) {
  const lines = String(text || '').trim().split(/\r?\n/);
  const m = /^([\w.]+)\//.exec((lines[lines.length - 1] || '').trim());
  return m ? m[1] : null;
}

// logcat（ActivityManager:E）→ 每一則「ANR in」起算的段落（到下一則 ANR 或 60 行為止）；沒有 ⇒ ''。
function anrExcerpt(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/ANR in /.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && j < i + 60 && !/ANR in /.test(lines[j])) j++;
    out.push(lines.slice(i, j).join('\n'));
    i = j - 1;
  }
  return out.join('\n\n');
}

// 前景 App 的套件名；讀不到 ⇒ null。
function parseResumedPackage(text) {
  const r = parseResumedActivity(text);
  return r ? r.pkg : null;
}

// `dumpsys input_method` → the sequence numbers of the IME tracker's records of Android raising
// the keyboard by itself for `pkg` on a forward navigation into one of its windows. The history
// is a ring buffer and the numbers only grow, so a new show is a number not seen before.
function parseImeAutoShows(text, pkg) {
  const ids = [];
  for (const block of String(text || '').split(/^(?=\s*#\d+ )/m)) {
    const m = /^\s*#(\d+) TYPE_SHOW - \S+ - ([\w.]+):/.exec(block);
    if (m && m[2] === pkg && /reason=SHOW_AUTO_EDITOR_FORWARD_NAV\b/.test(block)) ids.push(Number(m[1]));
  }
  return ids;
}

// Whether `pkg` is the foreground app in `dumpsys activity activities` text.
// 'foreground' = resumed; 'other' = another package is resumed (launcher, a system
// dialog, Chrome); 'unknown' = no resumed record at all (mid-transition or unreadable).
function classifyForeground(dumpsysText, pkg) {
  const resumed = parseResumedPackage(dumpsysText);
  if (resumed == null) return { state: 'unknown', resumed: null };
  return { state: resumed === pkg ? 'foreground' : 'other', resumed };
}

// logcat text → the first crash of `pkg` itself (AndroidRuntime `FATAL EXCEPTION` block whose
// `Process:` line names it, or a native `Fatal signal ... (pkg)` line); '' when there is none.
// A crash of another process (Chrome's GPU process, the launcher) does not count: the
// fixtures tolerate those. Used to keep a real app crash out of the environment verdict.
function appCrashExcerpt(logcatText, pkg) {
  const lines = String(logcatText || '').split(/\r?\n/);
  const esc = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const proc = new RegExp(`Process: ${esc}(?:[,:\\s]|$)`);
  for (let i = 0; i < lines.length; i++) {
    if (/FATAL EXCEPTION/.test(lines[i])) {
      const block = lines.slice(i, i + 15);
      if (block.some((l) => proc.test(l))) return block.join('\n');
    } else if (new RegExp(`Fatal signal .*\\(${esc}\\)|>>> ${esc} <<<`).test(lines[i])) {
      return lines.slice(i, i + 10).join('\n');
    }
  }
  return '';
}

// `pm path <pkg>` prints `package:<apk path>` once the package manager has finished
// installing or restoring it, and nothing (or an error) while it is being replaced.
function isPackageStable(pmPathText) {
  return /^package:\S+/m.test(String(pmPathText || ''));
}

// debug APK（`android/` 的 assembleDebug）：applicationId 多 `.debug`，Activity 類別名不變。
const APK_PKG = 'io.github.noreasonken.pttchrome.debug';
const APK_ACTIVITY = `${APK_PKG}/io.github.abccbaandy.pttchrome.MainActivity`;

// 要裝的 APK：env ANDROID_E2E_APK（CI）或本機 gradle 的預設輸出位置。
function apkPath(env = process.env, root = path.resolve(__dirname, '../../..')) {
  return env.ANDROID_E2E_APK || path.join(root, 'android/app/build/outputs/apk/debug/app-debug.apk');
}

// The instrumented test APK (`assembleDebugAndroidTest`) and its runner, from android/app/build.gradle.kts.
const APK_TEST_PKG = `${APK_PKG}.test`;
const INSTRUMENTATION_RUNNER = 'androidx.test.runner.AndroidJUnitRunner';
function testApkPath(env = process.env, root = path.resolve(__dirname, '../../..')) {
  return env.ANDROID_E2E_TEST_APK || path.join(root, 'android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk');
}

// APK 的 SharedPreferences（AppSettings.kt）：開 dev server 模式。網址不給 ⇒ 預設
// http://localhost:8080/（PageSource.DEFAULT_DEV_URL），adb reverse 正好接到 host 的 dev server。
// 屬性值用單引號：整段要包在 `sh -c "…echo \"…\"…"` 裡。
const APK_DEV_PREFS_XML =
  "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>" +
  "<map><boolean name='dev_server_enabled' value='true' /></map>";

function sdkRoot(env = process.env, platform = process.platform) {
  if (env.ANDROID_HOME) return env.ANDROID_HOME;
  if (env.ANDROID_SDK_ROOT) return env.ANDROID_SDK_ROOT;
  if (platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'Android', 'Sdk');
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Android', 'sdk');
  return path.join(os.homedir(), 'Android', 'Sdk');
}

// SDK 裡的工具；找不到回 null（交給呼叫端判 exit 2）。adb 另外退回 PATH（CI 的 runner）。
function sdkTool(name, env = process.env, platform = process.platform) {
  const exe = platform === 'win32' ? (name === 'avdmanager' || name === 'sdkmanager' ? '.bat' : '.exe') : '';
  const dir = { adb: 'platform-tools', emulator: 'emulator', avdmanager: 'cmdline-tools/latest/bin', sdkmanager: 'cmdline-tools/latest/bin' }[name];
  const p = path.join(sdkRoot(env, platform), dir, name + exe);
  if (fs.existsSync(p)) return p;
  return name === 'adb' ? 'adb' : null;
}

module.exports = {
  ENV_ERROR_TAG,
  classifyLaunchBrowserError,
  AVD_NAME,
  AVD_DEVICE,
  SYSTEM_IMAGE,
  pickEmulatorSerial,
  toDevicePoint,
  parseAdbDevices,
  parseImageRevision,
  parseVersionName,
  parseResumedPackage,
  parseResumedActivity,
  parseImeAutoShows,
  classifyForeground,
  isPackageStable,
  appCrashExcerpt,
  cpuIdlePercent,
  parseHomePackage,
  anrExcerpt,
  APK_PKG,
  APK_ACTIVITY,
  APK_DEV_PREFS_XML,
  apkPath,
  APK_TEST_PKG,
  INSTRUMENTATION_RUNNER,
  testApkPath,
  sdkRoot,
  sdkTool,
};
