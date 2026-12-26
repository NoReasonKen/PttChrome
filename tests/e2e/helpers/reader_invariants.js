// Reader-visible invariants: what a reader on the phone must never see,
// checked on every page of a test while it runs. Each bound comes from the
// product's documents, not from the code under test:
//
// - The 「讀取中…」 pill (bottom right) clears once PTT has answered:
//   it may stay at most LOADING_AFTER_ANSWER_MS after PTT's last answer while
//   the app owes PTT nothing. docs/easy-reading-list.md: "A user pressing against the buffer edge sees 「讀取中…」 for at most
//   this long". It never stays more than LOADING_MAX_MS, twice the silence
//   that ends a wait (src/js/ptt_line.js), without a byte from PTT; a slow PTT
//   that goes on answering is waited for (#446).
// - No gesture is offered that then answers "cannot": a pull that armed the
//   pull-to-refresh indicator, or a menu item the sheet offered, is not
//   answered within REFUSAL_WINDOW_MS by a notice saying it cannot be done.
//   CONCEPTS.md "Lists show only what can run now"; GLOSSARY "Pull-to-refresh".
//   The key panel's keys are PTT's own keys, like a keyboard's: PTT may
//   refuse them (docs/board-list-smooth-scroll.md §4.5), so they are no offer.
// - After a tap that opens a page, the page shows content: a page sliding in
//   that still shows only its loading state (blank) BLANK_AFTER_ANSWER_MS
//   after PTT's last answer, with nothing owed to PTT, is a blank screen the
//   app keeps for itself. A slow PTT is waited for as long as it sends
//   something (src/js/ptt_line.js); one that has sent nothing for
//   BLANK_SILENT_MS is given up, and the page with it: the 5 s after which PTT
//   counts as not following (page_stack.js HANDOFF_TIMEOUT_MS), plus one second.
// - A list at rest never shows blank space above its first row or, when it
//   is long enough to fill the page, below its last row (a list shorter than
//   the page ends above its bottom by design, main.css --list-tail): checked
//   once the list has not moved for REST_MS, no finger is down, and PTT owes
//   nothing.
// - No row shows twice on the real list: an article number, or a board name.
//
// "PTT owes an answer" means the app sent bytes after the last data PTT sent;
// the screen settling on that data answers no key sent since. A controlled PTT
// that knows what it has still to send says so itself (phone_ptt.js `owes`):
// a send that crossed the answer to the one before it is owed an answer too,
// which the order of sends and data cannot tell.
// Offline replays leave some sends unanswered on purpose; those periods are
// not counted against the app.
//
// Use: `installReaderInvariants(page)` before the page boots, then
// `readerInvariantViolations(page)` or `expectNoReaderInvariantViolations`.
// Every mobile offline spec gets the checker with one flag:
// `--config playwright.reader-invariants.config.js` (see that file).
const { expect } = require('@playwright/test');

const BOUNDS = {
  LOADING_AFTER_ANSWER_MS: 1500,
  LOADING_MAX_MS: 10000,
  REFUSAL_WINDOW_MS: 3000,
  BLANK_AFTER_ANSWER_MS: 1200,
  BLANK_SILENT_MS: 6000,
  REST_MS: 600,
  // Rounding of fractional card heights at a 2.625 device pixel ratio.
  EDGE_SLACK_PX: 2,
};

// Notices that say an offered action cannot be done (both languages).
const REFUSAL = '不支援|無法|不能|not supported|cannot|can\'t|unavailable';

function checker({ BOUNDS, REFUSAL }) {
  if (window.__readerInvariants) return;
  const refusal = new RegExp(REFUSAL, 'i');
  const violations = [];
  const seen = new Set();
  const now = () => performance.now();
  const state = {
    lastSend: 0, lastData: 0, lastBytes: 0, touching: 0,
    loadingSince: null, blankSince: null,
    armedRelease: null, armed: false, offeredAt: null,
    scroll: null, scrollSince: 0, hintText: '',
    ticks: 0, hookedSend: false, hookedData: false,
  };
  const report = (kind, detail, key = '') => {
    const id = kind + '|' + key;
    if (seen.has(id)) return;
    seen.add(id);
    violations.push({ kind, t: Math.round(now()), url: location.pathname, ...detail });
  };
  window.__readerInvariants = { violations, BOUNDS, state };
  const owes = () => state.lastSend > state.lastData || !!window.__phonePtt?.owes?.();

  // Hooks, installed once the app and its socket exist.
  const hook = () => {
    const WS = window.WebSocket;
    if (WS && WS.prototype && !WS.prototype.__riSend) {
      const send = WS.prototype.send;
      WS.prototype.send = function (...args) {
        state.lastSend = now();
        return send.apply(this, args);
      };
      WS.prototype.__riSend = true;
      state.hookedSend = true;
    }
    const app = window.__app;
    if (app && !app.__riHooked) {
      app.__riHooked = true;
      state.hookedData = true;
      const onData = app.onData;
      if (typeof onData === 'function') {
        app.onData = function (...args) {
          state.lastData = state.lastBytes = now();
          return onData.apply(this, args);
        };
      }
      app.buf?.addEventListener?.('screenSettled', () => {
        if (state.lastSend <= state.lastBytes) state.lastData = now();
      });
    }
  };

  addEventListener('touchstart', e => { state.touching = e.touches.length; }, true);
  addEventListener('touchend', e => {
    state.touching = e.touches.length;
    if (state.armed) state.armedRelease = now();
    state.armed = false;
  }, true);
  addEventListener('touchcancel', e => { state.touching = e.touches.length; state.armed = false; }, true);
  // A menu item or toolbar button the app offered (enabled) was pressed. The
  // key panel's keys (and its keyboard button) are PTT's raw keys, like a
  // hardware key, not an action offered for this page: a key easy reading does
  // not take gets the keyboard notice by design (docs/board-list-smooth-scroll.md
  // §4.5). Any other press or key ends the previous offer, so a notice is
  // held against the press that caused it.
  addEventListener('click', e => {
    const item = e.target?.closest?.('[data-cmenu], #mobileToolbar [data-key], [data-sheet] [data-key], .mobileSheetItem[data-key]');
    const offer = item && !item.closest('.mobileKeypadKey') && !item.disabled && item.getAttribute('aria-disabled') !== 'true';
    state.offeredAt = offer ? now() : null;
    state.offered = offer ? item.getAttribute('data-cmenu') || item.getAttribute('data-key') : null;
  }, true);
  // A key the reader pressed (not one the app replays itself) ends it too.
  addEventListener('keydown', e => { if (e.isTrusted) state.offeredAt = null; }, true);

  const visible = el => !!el && el.isConnected && getComputedStyle(el).display !== 'none' &&
    getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0;

  // The page on top at the middle of the reading area.
  const topPage = () => {
    const bar = document.getElementById('mobileAppBar')?.getBoundingClientRect();
    const tool = document.getElementById('mobileToolbar')?.getBoundingClientRect();
    const top = bar ? bar.bottom : 0;
    const bottom = tool && tool.top > top ? tool.top : innerHeight;
    const hit = document.elementFromPoint(innerWidth / 2, (top + bottom) / 2);
    return hit?.closest?.('.main') || null;
  };

  const realList = () => {
    const view = document.querySelector('.main:not([data-stack-layer]) .listBodyView');
    if (!view || view.closest('.stackEntryLoading') || view.clientHeight <= 0 || !visible(view)) return null;
    // Only while it is the page the reader sees.
    const main = view.closest('.main');
    if (topPage() !== main) return null;
    return view;
  };
  const rowCards = view => [...view.querySelectorAll(':scope > .listCard')].filter(c => c.textContent.trim() && !c.hasAttribute('data-list-empty'));

  const tick = () => {
    state.ticks++;
    hook();
    const t = now();
    const app = window.__app;

    // 1. 讀取中… clears.
    const pill = document.querySelector('.ListLoadingHint');
    const pillOn = !!pill && pill.style.display !== 'none' && pill.isConnected;
    if (pillOn) {
      if (state.loadingSince == null) state.loadingSince = t;
      const shown = t - Math.max(state.loadingSince, state.lastBytes);
      if (shown > BOUNDS.LOADING_MAX_MS) report('loadingNeverClears', { ms: Math.round(shown) }, 'max');
      if (!owes()) {
        const quiet = t - Math.max(state.loadingSince, state.lastData);
        if (quiet > BOUNDS.LOADING_AFTER_ANSWER_MS)
          report('loadingAfterAnswer', { ms: Math.round(quiet), queueIdle: !!app?.commandQueue?.idle }, 'answer');
      }
    } else state.loadingSince = null;

    // 2. Offered, then "cannot".
    const indicator = document.querySelector('.pullRefreshIndicator.visible.armed');
    if (indicator && state.touching) state.armed = true;
    const hint = document.querySelector('.ListHint');
    const hintText = hint && hint.style.opacity !== '0' ? hint.textContent : '';
    if (hintText && hintText !== state.hintText && refusal.test(hintText)) {
      if (state.armedRelease != null && t - state.armedRelease < BOUNDS.REFUSAL_WINDOW_MS)
        report('offeredThenRefused', { gesture: 'pull-to-refresh', hint: hintText }, 'pull:' + hintText);
      if (state.offeredAt != null && t - state.offeredAt < BOUNDS.REFUSAL_WINDOW_MS)
        report('offeredThenRefused', { gesture: 'menu item ' + state.offered, hint: hintText }, 'item:' + state.offered + hintText);
    }
    state.hintText = hintText;

    // 3. A page opened shows content.
    const blank = [...document.querySelectorAll('.stackEntryLoading')].some(visible);
    if (blank) {
      if (state.blankSince == null) state.blankSince = t;
      const silent = t - Math.max(state.blankSince, state.lastBytes);
      if (silent > BOUNDS.BLANK_SILENT_MS) report('blankUnderSilence', { ms: Math.round(silent) }, 'silent');
      if (!owes()) {
        const quiet = t - Math.max(state.blankSince, state.lastData);
        if (quiet > BOUNDS.BLANK_AFTER_ANSWER_MS) report('blankAfterAnswer', { ms: Math.round(quiet) }, 'answer');
      }
    } else state.blankSince = null;

    // 4 and 5. The real list.
    const view = realList();
    if (view) {
      const pos = view.scrollTop + ':' + view.scrollHeight;
      if (pos !== state.scroll) { state.scroll = pos; state.scrollSince = t; }
      const cards = rowCards(view);
      // 5. No row twice.
      const keys = new Map();
      for (const card of cards) {
        const board = card.getAttribute('data-list-board');
        const num = card.querySelector('.listCardNum')?.textContent.trim();
        const key = board ? 'board:' + board : /^\d+$/.test(num || '') ? 'num:' + num : null;
        if (!key) continue;
        keys.set(key, (keys.get(key) || 0) + 1);
      }
      const twice = [...keys].filter(([, n]) => n > 1).map(([k]) => k);
      if (twice.length) report('rowShownTwice', { rows: twice.slice(0, 5) }, twice.slice(0, 5).join());
      // 4. At rest, no blank space past the first or the last row.
      const resting = t - state.scrollSince >= BOUNDS.REST_MS && !state.touching && !owes() &&
        app?.commandQueue?.idle !== false && cards.length;
      if (resting) {
        const r = view.getBoundingClientRect();
        const first = cards[0].getBoundingClientRect();
        const last = cards[cards.length - 1].getBoundingClientRect();
        const above = first.top - r.top;
        if (first.top < r.bottom && above > BOUNDS.EDGE_SLACK_PX)
          report('blankAboveFirstRow', { px: Math.round(above), first: cards[0].textContent.trim().slice(0, 40) }, 'top');
        // A list shorter than the page ends above the page's bottom by design
        // (main.css --list-tail pads it to the page's height); blank below the
        // last row counts only when the rows would fill the page or the first
        // row has been scrolled away.
        const fills = last.bottom - first.top > r.height + BOUNDS.EDGE_SLACK_PX || first.top < r.top - BOUNDS.EDGE_SLACK_PX;
        const below = r.bottom - last.bottom;
        if (fills && last.bottom > r.top && below > BOUNDS.EDGE_SLACK_PX)
          report('blankBelowLastRow', { px: Math.round(below), last: cards[cards.length - 1].textContent.trim().slice(0, 40) }, 'bottom');
      }
    } else state.scroll = null;
  };
  setInterval(tick, 100);
}

async function installReaderInvariants(page) {
  await page.addInitScript(checker, { BOUNDS, REFUSAL });
}

const readerInvariantViolations = page => page.evaluate(() => (window.__readerInvariants?.violations || []).slice());
// Whether the checker ran on the page: how many checks, and whether it saw the
// app's sends and PTT's data.
const readerInvariantHealth = page => page.evaluate(() => {
  const s = window.__readerInvariants?.state;
  return s ? { ticks: s.ticks, hookedSend: s.hookedSend, hookedData: s.hookedData } : null;
});

async function expectNoReaderInvariantViolations(page) {
  // One more check runs after the last step.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150))); // sleep-ok: one more 100 ms check of the invariants
  expect((await readerInvariantViolations(page)).map(describeViolation), 'what the reader must never see').toEqual([]);
}

// What a violation looks like to the reader, for a failure message.
const READER_SEES = {
  loadingNeverClears: v => `the 讀取中 pill stayed ${v.ms} ms`,
  loadingAfterAnswer: v => `the 讀取中 pill stayed ${v.ms} ms after PTT's last answer, with nothing owed to PTT`,
  offeredThenRefused: v => `${v.gesture} was offered, then answered "${v.hint}"`,
  blankUnderSilence: v => `a page that slid in stayed blank ${v.ms} ms with nothing from PTT`,
  blankAfterAnswer: v => `a page that slid in stayed blank ${v.ms} ms after PTT's last answer, with nothing owed to PTT`,
  blankAboveFirstRow: v => `the list rested ${v.px} px below its top: blank above the first row (${v.first})`,
  blankBelowLastRow: v => `the list rested ${v.px} px past its end: blank below the last row (${v.last})`,
  rowShownTwice: v => `rows shown twice: ${v.rows.join(', ')}`,
};
const describeViolation = v => (READER_SEES[v.kind] ? READER_SEES[v.kind](v) : v.kind) + ` (at ${v.t} ms)`;

// The checker as a Playwright fixture: installs it before the page boots and,
// after the test, records what it found: an annotation `reader-invariant` per
// violation, a line per test in E2E_READER_INVARIANTS_LOG (JSON lines), and,
// with `fail` (or E2E_READER_INVARIANTS=fail), a failure of the test.
function readerInvariantsFixture({ fail = false } = {}) {
  const fs = require('node:fs');
  return [async ({ page }, use, testInfo) => {
    const started = Date.now();
    await installReaderInvariants(page);
    await use();
    const durationMs = Date.now() - started;
    let found = [];
    let health = null;
    try {
      if (!page.isClosed()) {
        found = await readerInvariantViolations(page);
        health = await readerInvariantHealth(page);
      }
    } catch {
      found = [];
    }
    const file = testInfo.file.replace(/^.*tests[\\/]e2e[\\/]/, '');
    for (const v of found) testInfo.annotations.push({ type: 'reader-invariant', description: JSON.stringify(v) });
    if (process.env.E2E_READER_INVARIANTS_LOG) {
      fs.appendFileSync(process.env.E2E_READER_INVARIANTS_LOG, JSON.stringify({
        file, title: testInfo.titlePath.slice(1).join(' › '), status: testInfo.status, durationMs, health, violations: found
      }) + '\n');
    }
    const failing = fail || process.env.E2E_READER_INVARIANTS === 'fail';
    if (failing && found.length)
      throw new Error('What the reader must never see:\n- ' + found.map(describeViolation).join('\n- '));
    // A checker that never watched (its hooks missing, no tick) would pass
    // anything: when it must fail, it must also have run.
    if (fail && health && !(health.ticks > 0 && health.hookedSend && health.hookedData))
      throw new Error(`The reader-invariant checker did not watch this test: ${JSON.stringify(health)}`);
  }, { auto: true }];
}

// Attach the checker to every test of every spec: called by
// playwright.reader-invariants.config.js before any spec loads. A spec's
// `require('@playwright/test').test` becomes a test with the automatic
// fixture above (@playwright/test's export is writable).
function attachReaderInvariantsToAllTests() {
  const pw = require('@playwright/test');
  if (pw.test.__readerInvariants) return;
  const extended = pw.test.extend({ readerInvariants: readerInvariantsFixture() });
  extended.__readerInvariants = true;
  pw.test = extended;
}

module.exports = {
  BOUNDS, REFUSAL, checker, installReaderInvariants, readerInvariantViolations, readerInvariantHealth, describeViolation,
  expectNoReaderInvariantViolations, readerInvariantsFixture, attachReaderInvariantsToAllTests
};
