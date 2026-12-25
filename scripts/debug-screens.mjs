// 把 debug 錄製檔（設定頁「錄製 debug」匯出的 ptt-debug-*.json）解回**畫面**與
// **時間軸**，給分析使用者回報用。錄製檔裡 recv/send 只是 base64 的原始位元組，
// 光看 log 看不到「那一刻畫面上是什麼」——落點頁是哪幾篇、游標停在哪一列、
// prompt 有沒有出現，都得解回畫面才判得準。
//
// **用的是 app 自己的 TermBuf + AnsiParser**（經 Vite ssrLoadModule 載入，term_buf
// 的依賴鏈含圖檔 import，純 node 載不動），不是另寫一個迷你 VT：手寫的模擬器漏
// 處理序列時會解出**看起來像 PTT 送的**亂碼（2026-09-24 實例：`116;18Hj0o0h0n0`），
// 那比沒有工具更糟。
// **純 node、不模擬 DOM**：解析路徑本來就不需要 DOM（tests/unit/term_buf_no_dom.test.js 守），
// 以前用 jsdom 假造 document，等於夾一層跟使用者瀏覽器不同的模擬環境，已拿掉。
//
// 用法：
//   yarn debug:screens <錄製檔> --summary       摘要，先看這個：使用者的每個操作、send 與 PTT
//                                              回應時間、失敗與 bug 事件全文；可加 --from/--to
//   yarn debug:screens <錄製檔>                 時間軸（send 解成可讀字串＋log 事件）
//   yarn debug:screens <錄製檔> 13417 13891     印出這兩個時間點（ms）的畫面
//   yarn debug:screens <錄製檔> --from 13000 --to 14000   只看這段時間軸
//   --rows N   覆寫終端機列數（預設取錄製檔 cassette.rows，舊檔沒有就 24）
//   --expect <ref>   warn when the capture's build does not include this branch or commit
//
// 限制：錄製是**中途開始**的，第一個 recv 之前的畫面不在檔案裡 ⇒ 開頭幾幀可能
// 只有局部更新，要等 server 送整頁重繪（\x1b[2J 或 \f 回應）之後才完整。
// 畫面列文字走 buf.getRowText（Big5 → Unicode，與 app 讀畫面同一條路）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// 純函式（tests/unit/debug_screens.test.js 守護）
// ---------------------------------------------------------------------------

// 錄製檔 JSON → { rows, cols, events }，events 的 data 解成 latin1（一字元一位元組，
// AnsiParser.feed 吃的就是這個形式）。
export function decodeRecording(json, opts) {
  const o = opts || {};
  const cas = json.cassette || {};
  const rows = o.rows || cas.rows || 24;
  const cols = cas.cols || 80;
  const events = (json.events || []).map((ev) => {
    if (ev.dir !== 'recv' && ev.dir !== 'send') return ev;
    return Object.assign({}, ev, {
      bytes: Buffer.from(ev.data || '', 'base64').toString('latin1')
    });
  });
  return { meta: json.meta || {}, rows, cols, events };
}

// 送出位元組 → 一眼看得懂的字串。控制字元一律具名／跳脫，Big5 等高位元組用 \xNN
// （send 多半是按鍵，極少是中文；要看中文內容請看畫面）。
const NAMED = { 0x1b: '\\e', 0x0d: '\\r', 0x0a: '\\n', 0x0c: '\\f', 0x09: '\\t', 0x08: '\\b', 0x7f: '\\x7f' };
export function escapeBytes(s) {
  let out = '';
  for (let i = 0; i < s.length; ++i) {
    const c = s.charCodeAt(i) & 0xff;
    if (NAMED[c]) out += NAMED[c];
    else if (c < 0x20) out += '^' + String.fromCharCode(c + 0x40);
    else if (c >= 0x80) out += '\\x' + c.toString(16).padStart(2, '0');
    else out += String.fromCharCode(c);
  }
  return out;
}

// 時間軸：send ＋ log（recv 只計數，內容請用畫面看）。
export function formatTimeline(rec, opts) {
  const o = opts || {};
  const from = o.from == null ? -Infinity : o.from;
  const to = o.to == null ? Infinity : o.to;
  const lines = [];
  let recvCount = 0;
  let recvBytes = 0;
  const flushRecv = () => {
    if (!recvCount) return;
    lines.push(`        recv ×${recvCount}（${recvBytes} bytes）`);
    recvCount = 0;
    recvBytes = 0;
  };
  for (const ev of rec.events) {
    if (ev.t < from || ev.t > to) continue;
    if (ev.dir === 'recv') {
      recvCount++;
      recvBytes += ev.bytes.length;
      continue;
    }
    flushRecv();
    const t = String(ev.t).padStart(7);
    if (ev.dir === 'send') lines.push(`${t} send ${escapeBytes(ev.bytes)}`);
    else lines.push(`${t} log  ${ev.tag}${ev.info ? ' ' + JSON.stringify(ev.info) : ''}`);
  }
  flushRecv();
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// --summary: a compact overview to read before the timeline
// ---------------------------------------------------------------------------

// Data that follows within this long of the previous data belongs to the same
// answer; the same gap separates two bursts of unanswered sends.
const PAUSE_MS = 1000;
// A contact that moves less than this is a tap, or a long press when held.
const MOVE_PX = 10;
const LONG_PRESS_MS = 500;
// How long after a contact ends its click is still the same contact's.
const CLICK_AFTER_MS = 500;
const INFO_MAX = 100;

const SCROLL_TAGS = new Set([
  'main.scroll', 'main.wheel', 'list.scroll', 'list.wheel',
  'articleGestures.move', 'articleGestures.scroll', 'articleGestures.touchmoveUncancelable'
]);

// Internal diagnostics the overview only counts. Exact tags: a kind added to
// the app later is not listed here, so it shows.
const QUIET_TAGS = new Set([
  ...['enqueue', 'send', 'done', 'stale', 'probe', 'probe-pending', 'expedite', 'flush',
    'redraw-owed', 'settle-pending', 'processing-grace', 'processing-wait'].map((n) => 'queue.' + n),
  ...['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel', 'click',
    'noSwipe', 'clickSuppressed', 'tapUp', 'shortcutClick', 'settle'].map((n) => 'articleGestures.' + n),
  'toolbar.context', 'toolbar.rendered', 'toolbar.input', 'toolbar.action',
  'listView.overflow', 'listView.write', 'listView.absorb', 'listView.reserve',
  'listSession.scrollApply', 'listSession.prefetch', 'listSession.loading',
  'listSession.viewportRestore', 'listSession.viewportHold',
  'boardList.scrollApply', 'boardList.viewportRestore', 'boardList.fetch',
  'easyReading.pageDown', 'easyReading.pageDownKick', 'easyReading.reverse', 'easyReading.scrollRestore',
  'easyReading.seekBack', 'easyReading.reenter', 'easyReading.gapHeal',
  'homeDashboard.viewportRestore',
  'readingRecord.begin', 'readingRecord.end', 'readingRecord.behindList',
  'reconnectResume.diagnostics', 'reconnectResume.saveSnapshot', 'reconnectResume.recordingStarted',
  'record.start', 'record.stop', 'record.environment', 'article.context', 'list.filter',
  'stack.handoff', 'stack.action', 'stack.layerCost', 'preview.slot', 'cursor.geom',
  'contextMenu.contact', 'contextMenu.dispatch', 'contextMenu.process'
]);

// A word of a tag (`queue.fail`, `listSession.openRefused`) or of an outcome
// that marks a failure or a hint.
const FAILURE_WORDS = new Set([
  'bug', 'error', 'fail', 'failed', 'miss', 'exhausted', 'dropped', 'blocked', 'stuck', 'timeout',
  'refused', 'lost', 'stalled', 'unanswered', 'unsupported', 'stray', 'dead', 'hint'
]);
const FAILURE_TAGS = new Set(['listSession.noAnchor', 'listSession.clickBusy', 'app.onClose']);
const FAILURE_OUTCOMES = new Set(['notDispatched', 'notFollowed', 'modal', 'aid-navigation']);

const words = (text) => String(text).split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).map((w) => w.toLowerCase());

function isFailure(tag, info) {
  if (FAILURE_TAGS.has(tag) || words(tag).some((w) => FAILURE_WORDS.has(w))) return true;
  if (!info) return false;
  if (info.failed === true) return true;
  return [info.outcome, info.mode].some(
    (v) => typeof v === 'string' && (FAILURE_OUTCOMES.has(v) || words(v).some((w) => FAILURE_WORDS.has(w)))
  );
}

const median = (sorted) => {
  const mid = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
};

// Sends and the data that answers them. An exchange without `sends` is data PTT
// sent on its own; one without data is a send it did not answer.
function exchanges(events) {
  const out = [];
  let cur = null;
  for (const ev of events) {
    if (ev.dir === 'send') {
      if (cur && cur.sends && !cur.count && ev.t - cur.lastSend <= PAUSE_MS) {
        cur.sends.push(ev.bytes);
        cur.lastSend = ev.t;
        continue;
      }
      if (cur && cur.sends && !cur.count) cur.nextSend = ev.t;
      cur = { t: ev.t, sends: [ev.bytes], lastSend: ev.t, count: 0, bytes: 0 };
      out.push(cur);
    } else if (ev.dir === 'recv') {
      const joins = cur && (cur.count ? ev.t - cur.last <= PAUSE_MS : !!cur.sends);
      if (!joins) {
        cur = { t: ev.t, sends: null, count: 0, bytes: 0 };
        out.push(cur);
      }
      if (!cur.count) cur.first = ev.t;
      cur.last = ev.t;
      cur.count++;
      cur.bytes += ev.bytes.length;
    }
  }
  return out;
}

function exchangeLine(x) {
  if (!x.sends) return `data without a send ×${x.count} (${x.bytes} bytes)` + (x.last > x.t ? ` over ${x.last - x.t}ms` : '');
  const head = 'send ' + x.sends.map(escapeBytes).join(' ');
  if (x.count) return `${head} -> first ${x.first - x.t}ms, last ${x.last - x.t}ms (recv ×${x.count}, ${x.bytes} bytes)`;
  if (x.nextSend != null) return `${head} -> no data for ${x.nextSend - x.t}ms, then the next send`;
  return `${head} -> no data before the recording ends`;
}

// One entry per finger contact, from the recorder's `touch` events.
function contacts(events) {
  const out = [];
  let cur = null;
  for (const ev of events) {
    if (ev.dir !== 'log' || ev.tag !== 'touch' || !ev.info) continue;
    const { type, n, x, y } = ev.info;
    if (type === 'touchstart') {
      // A first finger while a contact is open: that one's end was not recorded
      // (the element under it was removed).
      if (!cur || !(n > 1)) {
        cur = { t: ev.t, x, y, fingers: 1, end: null, hits: [] };
        out.push(cur);
      }
      cur.fingers = Math.max(cur.fingers, n || 1);
    } else if (cur && (type === 'touchend' || type === 'touchcancel') && !n) {
      Object.assign(cur, { end: ev.t, x2: x, y2: y, cancelled: type === 'touchcancel' });
      cur = null;
    }
  }
  return out;
}

function contactLine(c) {
  const at = `(${c.x},${c.y})`;
  let text;
  if (c.end == null) text = `touch ${at}, no end recorded`;
  else {
    const dx = c.x2 - c.x;
    const dy = c.y2 - c.y;
    const ms = c.end - c.t;
    const distance = Math.round(Math.hypot(dx, dy));
    if (distance >= MOVE_PX) {
      const way = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
      text = `swipe ${way} ${distance}px ${ms}ms from ${at}`;
    } else text = ms >= LONG_PRESS_MS ? `long press ${ms}ms ${at}` : `tap ${at}`;
    if (c.cancelled) text += ' (cancelled)';
  }
  if (c.fingers > 1) text = `${c.fingers} fingers: ${text}`;
  return [text, ...c.hits].join(' ');
}

const brief = (info) => {
  if (info == null) return '';
  const text = JSON.stringify(info);
  return ' ' + (text.length > INFO_MAX ? text.slice(0, INFO_MAX - 1) + '…' : text);
};

export function formatSummary(rec, opts) {
  const o = opts || {};
  const from = o.from == null ? -Infinity : o.from;
  const to = o.to == null ? Infinity : o.to;
  const inRange = (x) => x.t >= from && x.t <= to;

  // Paired over the whole recording, then narrowed: a range must not turn the
  // answer to an earlier send into data nobody asked for.
  const sent = exchanges(rec.events);
  const touched = contacts(rec.events);
  const entries = sent.map((x) => ({ t: x.t, text: exchangeLine(x) }));
  const quiet = {};

  const contactAt = (t) => touched.findLast((c) => t >= c.t && t <= (c.end ?? c.t) + CLICK_AFTER_MS);
  // What a contact hit: noted on its line, or a line of its own (a mouse click).
  const hit = (t, what) => {
    const c = contactAt(t);
    if (c) {
      if (!c.hits.includes(what)) c.hits.push(what);
    } else entries.push({ t, text: 'click ' + what });
  };

  for (const ev of rec.events) {
    const { t, dir, tag, info } = ev;
    if (dir === 'send' || dir === 'recv') continue;
    if (dir !== 'log') {
      entries.push({ t, text: `unknown event ${dir}${brief(ev)}` });
      continue;
    }
    if (tag === 'touch' && info?.type !== 'touchmove') continue;
    if (SCROLL_TAGS.has(tag) || tag === 'touch') {
      entries.push({ t, scroll: true });
      continue;
    }
    // A click the reader made shows on its contact's line, not as a diagnostic.
    let clicked = null;
    if (tag === 'toolbar.input' && info?.type === 'click' && info.key)
      clicked = `toolbar:${info.key}${info.disabled ? ' (disabled)' : ''}`;
    else if (tag === 'listTap' && info) clicked = `list:${info.outcome}`;
    if (clicked) hit(t, clicked);
    if (isFailure(tag, info)) entries.push({ t, text: `!! ${tag}${info == null ? '' : ' ' + JSON.stringify(info)}` });
    else if (tag === 'backGuard.sent') entries.push({ t, text: 'Back' });
    else if (tag === 'toolbar.key') entries.push({ t, text: `key ${info?.key} (${info?.outcome})` });
    else if (clicked) continue;
    else if (QUIET_TAGS.has(tag)) {
      if (t >= from && t <= to) {
        const family = tag.split('.')[0];
        quiet[family] = (quiet[family] || 0) + 1;
      }
    } else entries.push({ t, text: tag + brief(info) });
  }
  for (const c of touched) entries.push({ t: c.t, text: contactLine(c) });

  const lines = [];
  let run = null;
  const flushRun = () => {
    if (!run) return;
    const span = run.last > run.t ? `${run.t}-${run.last}` : String(run.t);
    lines.push(`${span.padStart(7)} scroll/move ×${run.count}`);
    run = null;
  };
  for (const entry of entries.filter(inRange).sort((a, b) => a.t - b.t)) {
    if (entry.scroll) {
      if (!run) run = { t: entry.t, count: 0 };
      run.last = entry.t;
      run.count++;
      continue;
    }
    flushRun();
    lines.push(`${String(entry.t).padStart(7)} ${entry.text}`);
  }
  flushRun();

  const asked = sent.filter((x) => x.sends && inRange(x));
  const answered = asked.filter((x) => x.count);
  if (answered.length) {
    const firsts = answered.map((x) => x.first - x.t).sort((a, b) => a - b);
    const lasts = answered.map((x) => x.last - x.t).sort((a, b) => a - b);
    lines.push(
      `# waits for first data: n=${answered.length} median ${median(firsts)}ms longest ${firsts.at(-1)}ms;` +
        ` for last data: median ${median(lasts)}ms longest ${lasts.at(-1)}ms`
    );
    const top = (wait) =>
      answered.slice().sort((a, b) => wait(b) - wait(a)).slice(0, 3).map((x) => `${wait(x)}ms @${x.t}`).join(', ');
    lines.push(`# longest waits: ${top((x) => x.first - x.t)} (first data); ${top((x) => x.last - x.t)} (last data)`);
  }
  const unanswered = asked.filter((x) => !x.count);
  if (unanswered.length)
    lines.push(`# unanswered sends: ${unanswered.length} ${unanswered.map((x) => '@' + x.t).join(', ')}`);
  const omitted = Object.keys(quiet).map((family) => `${family} ×${quiet[family]}`);
  if (omitted.length) lines.push(`# omitted diagnostics: ${omitted.join(', ')} (run without --summary)`);
  return lines.join('\n');
}

function makeBuf(TermBuf, cols, rows) {
  const buf = new TermBuf(cols, rows);
  buf.setView({
    update() {},
    updateCursorPos() {},
    refreshCursorVisibility() {},
    blinkOn: false,
    charset: 'big5'
  });
  buf.useMouseBrowsing = false;
  return buf;
}

// 依序餵 recv，在每個要求的時間點（「t ≤ 該時間點的 recv 全部餵完」）拍一張畫面。
// 需要全域 lib 的 Big5 表（CLI 由 loadBig5Tables 載；unit 由測試 helper 載）。
// 回傳 [{ at, lastRecvT, curX, curY, pageState, rows: [text] }]。
export function replayScreens(rec, times, deps) {
  const { TermBuf, AnsiParser } = deps;
  const buf = makeBuf(TermBuf, rec.cols, rec.rows);
  const parser = new AnsiParser(buf);
  const want = times.slice().sort((a, b) => a - b);
  const shots = [];
  let lastRecvT = null;
  const shoot = (at) => {
    buf.notify(); // updateCharAttr：getRowText 依賴它設的 isLeadByte
    const rows = [];
    for (let r = 0; r < buf.rows; ++r) rows.push(buf.getRowText(r, 0, buf.cols));
    shots.push({
      at,
      lastRecvT,
      curX: buf.cur_x,
      curY: buf.cur_y,
      pageState: buf.pageState,
      rows
    });
  };
  let i = 0;
  for (const ev of rec.events) {
    while (i < want.length && ev.t > want[i]) shoot(want[i++]);
    if (i >= want.length) break;
    if (ev.dir !== 'recv') continue;
    parser.feed(ev.bytes);
    lastRecvT = ev.t;
  }
  while (i < want.length) shoot(want[i++]);
  // TermBuf 會掛 settle/blink 計時器；CLI 結束前要清掉，否則進程不會退出。
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return shots;
}

export function formatScreen(shot) {
  const head =
    `==== t=${shot.at}（最後一個 recv @${shot.lastRecvT == null ? '—' : shot.lastRecvT}）` +
    ` 游標 (row ${shot.curY}, col ${shot.curX}) pageState=${shot.pageState}`;
  const body = shot.rows.map((text, r) => {
    const mark = r === shot.curY ? '>' : ' ';
    return `${String(r).padStart(2)}${mark}|${text}`;
  });
  return [head].concat(body).join('\n');
}

export function parseArgs(argv) {
  const out = { file: null, times: [], rows: null, from: null, to: null, expect: null };
  for (let i = 0; i < argv.length; ++i) {
    const a = argv[i];
    if (a === '--rows') out.rows = Number(argv[++i]);
    else if (a === '--from') out.from = Number(argv[++i]);
    else if (a === '--to') out.to = Number(argv[++i]);
    else if (a === '--expect') out.expect = argv[++i];
    else if (a === '--summary') out.summary = true;
    else if (out.file == null) out.file = a;
    else if (/^\d+$/.test(a)) out.times.push(Number(a));
    else throw new Error('看不懂的參數：' + a);
  }
  return out;
}

// Why a capture's `build` cannot show the behavior of `ref`, or null when the
// build is `ref` or a later commit that includes it.
export function buildMismatch(build, ref, { cwd = ROOT } = {}) {
  const commit = (rev) => {
    try {
      return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
        .toString().trim();
    } catch {
      return null;
    }
  };
  if (!build || build === 'unknown') return `build unknown: cannot confirm the capture includes ${ref}`;
  const expected = commit(ref);
  if (!expected) return `${ref} is not in this checkout`;
  if (!commit(build)) return `build ${build} is not in this checkout: fetch, then check it includes ${ref}`;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', expected, build], { cwd, stdio: 'ignore' });
    return null;
  } catch {
    return `build ${build} does not include ${ref} (${expected.slice(0, 8)}): the device ran another build`;
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

// string_util.b2u 讀的是**裸全域** `lib`（瀏覽器由 main.jsx 掛在 window.lib，window 即
// globalThis）。node 沒有 window，直接掛 globalThis。
function loadBig5Tables() {
  const dir = path.join(ROOT, 'src', 'conv');
  globalThis.lib = {
    b2uArray: new Uint8Array(fs.readFileSync(path.join(dir, 'b2u_table.bin'))),
    u2bArray: new Uint8Array(fs.readFileSync(path.join(dir, 'u2b_table.bin')))
  };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
    return;
  }
  if (!args.file) {
    console.error('用法：yarn debug:screens <錄製檔> [時間點 ms …] [--from ms --to ms] [--summary] [--rows N] [--expect ref]');
    process.exitCode = 2;
    return;
  }
  const rec = decodeRecording(JSON.parse(fs.readFileSync(args.file, 'utf8')), { rows: args.rows });
  const m = rec.meta;
  console.log(`# ${m.recordedAt || '?'} build=${m.build || '?'} ${rec.cols}x${rec.rows} events=${rec.events.length}`);
  const mismatch = args.expect && buildMismatch(m.build, args.expect);
  if (mismatch) console.log(`# WARNING: ${mismatch}`);
  if (!args.times.length) {
    const format = args.summary ? formatSummary : formatTimeline;
    console.log(format(rec, { from: args.from, to: args.to }));
    return;
  }
  loadBig5Tables();
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    appType: 'custom',
    // One-shot module load: no file watcher. Watching the root follows the
    // .claude symlink of a linked worktree into every other checkout and back,
    // growing until the process runs out of memory. An ignore glob for
    // .claude/** would not do: a worktree's own root sits under .claude/.
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] }
  });
  try {
    const { TermBuf } = await server.ssrLoadModule('/src/js/term_buf.js');
    const { AnsiParser } = await server.ssrLoadModule('/src/js/ansi_parser.js');
    for (const shot of replayScreens(rec, args.times, { TermBuf, AnsiParser }))
      console.log(formatScreen(shot));
  } finally {
    await server.close();
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main();
