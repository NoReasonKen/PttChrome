// What the app did, kept for every offline and usage test and written out only
// when the test fails: `ptt-trace.txt` in the test's output directory (CI
// uploads it), its last lines also in the test's output. How to read it:
// docs/test-reproduction-tools.md, "Read what the app did in a failed test".
//
// playwright.config.js calls `attachTraceToAllTests` before any spec loads, so
// a spec needs nothing of its own. The exceptions:
// - a spec that opens its own context wraps it: `await traceContext(await
//   browser.newContext(...), testInfo)`;
// - `traceNote(page, info)` puts a step of the test between the app's lines;
// - `traceRecords(page, tag)` gives the lines so far, for a test of the trace.
//
// The page half only listens and copies: it reads no layout while the test
// runs, and its timer and clock are the browser's own even under `page.clock`.
// It must never run against the real PTT: the keys it keeps would include a
// password. TRACED is therefore the exact list of projects
// (tests/unit/e2e_trace_everywhere.test.js).
const fs = require('fs');

const TRACED = [
  'offline', 'offline-mobile', 'offline-usage', 'offline-firefox',
  'offline-slow', 'offline-broken', 'offline-mixed', 'offline-new-mail', 'offline-mobile-new-mail',
];
const FILE = 'ptt-trace.txt';
// A test that loops for minutes keeps its start and its end.
const KEEP_FIRST = 500;
const KEEP_LAST = 4500;
const PRINT_LAST = 15;
// Reading the page's last state may not hold up a test whose page hangs.
const FINAL_READ_MS = 3000;

const RECORDS_BINDING = '__pttTraceRecords';

// Runs in every document before the app. `window.__pttTrace` is called by the
// stub WebSocket (helpers/replay.js) and by this file.
function pageTrace(binding) {
  if (window !== window.top || window.__pttTrace || location.protocol === 'about:') return;
  const setTimer = window.setTimeout.bind(window);
  const now = performance.now.bind(performance);
  const origin = performance.timeOrigin;
  const MAX_TEXT = 300;
  const MAX_BATCH = 200;
  const FLUSH_MS = 1000;

  const plain = (key, value) => value instanceof Node ? `<${value.nodeName.toLowerCase()}>` : value;
  const text = info => {
    if (info === undefined) return '';
    try {
      return String(JSON.stringify(info, plain)).slice(0, MAX_TEXT);
    } catch (e) {
      return '[not serializable]';
    }
  };

  // Playwright drops a binding's call from a page that is being replaced, the
  // calls of `pagehide` among them. Batches it has not confirmed therefore wait
  // in the session storage for the next document, which takes them out before
  // the app runs; a batch that came through after all is known by its id.
  const STORED = binding;
  const storage = (method, ...args) => {
    try {
      return Storage.prototype[method].call(window.sessionStorage, STORED, ...args);
    } catch (e) {
      return null; // storage blocked: these records are lost
    }
  };
  const unconfirmed = new Map();
  const send = async (id, records) => {
    unconfirmed.set(id, records);
    try {
      await window[binding](id, records);
      unconfirmed.delete(id);
    } catch (e) {
      // the test has ended
    }
  };

  let batch = [];
  let batches = 0;
  let timer = false;
  const closeBatch = () => {
    const records = JSON.stringify(batch);
    batch = [];
    return [`${origin}-${batches++}`, records];
  };
  const flush = () => batch.length ? send(...closeBatch()) : undefined;
  const add = (tag, info) => {
    batch.push([Math.round(origin + now()), tag, text(info)]);
    if (batch.length >= MAX_BATCH) flush();
    else if (!timer) {
      timer = true;
      setTimer(() => {
        timer = false;
        flush();
      }, FLUSH_MS);
    }
  };

  // ---- the app ---------------------------------------------------------------
  let app = null;

  const row = (r, length) => app.buf.getRowText(r, 0, app.buf.cols).trimEnd().slice(0, length);
  const listState = () => {
    const buf = app.buf;
    const onBoards = buf.listRenderOwner === 'board-list';
    const session = onBoards ? app.boardListSession : app.listSession;
    const nums = (onBoards ? buf.brdListLineNums : buf.listLineNums).filter(num => num != null);
    return {
      owner: buf.listRenderOwner, state: session.state, mode: session._renderMode,
      rows: nums.length, from: nums[0], to: nums[nums.length - 1], top: session._topNum, selected: session._selectedNum,
      edgeUp: !!session._edgeUp, edgeDown: !!session._edgeDown,
    };
  };
  let lastList = '';
  const noteList = () => {
    let state;
    try {
      state = listState();
    } catch (e) {
      state = { error: String(e) };
    }
    const key = JSON.stringify(state);
    if (key === lastList) return;
    lastList = key;
    add('list', state);
  };

  // What the app tells its debug recorder. A name of the app's this file uses
  // that is gone shows as `trace.missingHook`, which the harness's own test
  // (harness.offline.spec.js) does not allow.
  const fromApp = (tag, info) => {
    add(tag, info);
    if (String(tag).startsWith('queue.')) noteList();
  };
  const hook = (name, install) => {
    try {
      install();
    } catch (e) {
      add('trace.missingHook', { name, error: String(e) });
    }
  };
  const before = (owner, name, note) => hook(name, () => {
    const inner = owner[name];
    if (typeof inner !== 'function') throw new Error('not a function');
    owner[name] = function (...args) {
      try {
        note(...args);
      } catch (e) {
        add('trace.failed', { name, error: String(e) });
      }
      return inner.apply(this, args);
    };
  });

  // The app calls its recorder only while one is set. With none, it finds this
  // one, which is not recording: what costs layout or storage stays off. A
  // recorder the reader's button or a test sets stays that same object, its
  // log copied here; set back to null, this one returns.
  const followRecorder = () => {
    const none = { isRecording: false, log: fromApp, attachConnection() {} };
    const copied = new WeakSet();
    const copying = recorder => {
      if (!recorder || copied.has(recorder)) return recorder;
      copied.add(recorder);
      const log = recorder.log;
      recorder.log = function (tag, info) {
        fromApp(tag, info);
        return log.apply(this, arguments);
      };
      return recorder;
    };
    if (!('debugRecorder' in app)) throw new Error('no debugRecorder');
    let recorder = copying(app.debugRecorder);
    Object.defineProperty(app, 'debugRecorder', {
      configurable: true,
      enumerable: true,
      get: () => recorder || none,
      set: value => { recorder = copying(value); },
    });
  };

  // The app marks a Back handoff only while recording, so these are taken from
  // the handoff itself; while something records, the recorder's copy has them.
  const recording = () => !!app.debugRecorder.isRecording;
  const followHandoffs = () => {
    const stack = app.navigationStack;
    if (!('handoff' in stack)) throw new Error('no handoff');
    let handoff = stack.handoff;
    Object.defineProperty(stack, 'handoff', {
      configurable: true,
      enumerable: true,
      get: () => handoff,
      set: value => {
        if (value && value !== handoff) {
          const ms = () => Math.round(now() - value.sentAt);
          before(value, 'mark', (mark, info) => recording() || add('stack.handoff', { mark, ms: ms(), ...info }));
          before(value, 'diagAction', (outcome, info) =>
            recording() || add('stack.action', { outcome, ms: ms(), presented: value.presentedAt != null, ...info }));
        }
        handoff = value;
      },
    });
    before(stack, '_diagAction', (outcome, info) => recording() || add('stack.action', { outcome, ...info }));
  };
  // Two seconds after a reading position is restored the app reads the layout
  // for any recorder it finds: only for one that records.
  const skipLayoutRead = () => {
    const inner = app.easyReading._diagScrollRestoreSettled;
    if (typeof inner !== 'function') throw new Error('not a function');
    app.easyReading._diagScrollRestoreSettled = function (...args) {
      if (recording()) return inner.apply(this, args);
    };
  };

  const followApp = () => {
    if (!window.__app || app === window.__app) return;
    app = window.__app;
    hook('debugRecorder', followRecorder);
    before(app, 'onData', data => add('data', { bytes: data.length, clears: data.split('\x1b[2J').length - 1 }));
    // Registered last: the line comes after what the app did on that screen.
    hook('screenSettled', () => app.buf.addEventListener('screenSettled', () => {
      const buf = app.buf;
      add('settled', { pageState: buf.pageState, cursor: [buf.cur_x, buf.cur_y], first: row(0, 40), last: row(buf.rows - 1, 40) });
      noteList();
    }));
    hook('list state', noteList);
    before(app.view, 'flashListHint', (message, ms, level) => add('hint', { message, level }));
    const loading = new Set();
    before(app.view, 'setListLoading', (on, owner = 'list') => {
      if (loading.has(owner) === !!on) return;
      if (on) loading.add(owner);
      else loading.delete(owner);
      add('loading', { on: !!on, owner });
    });
    before(app.articleGestures, '_heldBackFrom', onList => add('heldBack', { onList }));
    hook('handoff', followHandoffs);
    hook('_diagScrollRestoreSettled', skipLayoutRead);
  };

  // ---- the reader ------------------------------------------------------------
  const target = el => {
    if (!(el instanceof Element)) return undefined;
    const control = el.closest('button, a, input, [role]');
    const name = [el, control].filter((e, i, all) => e && all.indexOf(e) === i)
      .map(e => e.localName + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''));
    return name.map(n => n.slice(0, 80)).join(' in ');
  };
  // The number on the card, which its class names do not tell.
  const card = el => el instanceof Element ? el.closest('.listCard')?.querySelector('.listCardNum')?.textContent.trim() : undefined;
  const listen = { capture: true, passive: true };
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click'])
    window.addEventListener(type, e =>
      add(type, { x: Math.round(e.clientX), y: Math.round(e.clientY), pointer: e.pointerType, target: target(e.target), card: card(e.target) }), listen);
  window.addEventListener('keydown', e => add('keydown', { key: e.key, code: e.code, target: target(e.target) }), listen);
  window.addEventListener('popstate', () => add('popstate', { path: location.pathname + location.hash }), listen);
  document.addEventListener('scrollend', e => {
    if (e.target instanceof Element && e.target.matches('.listBodyView')) add('listScrollEnd', { top: app?.[app.buf.listRenderOwner === 'board-list' ? 'boardListSession' : 'listSession']?._topNum });
  }, listen);
  document.addEventListener('visibilitychange', () => add('visibility', { state: document.visibilityState }), listen);
  window.addEventListener('pagehide', () => {
    add('pagehide');
    unconfirmed.set(...closeBatch());
    storage('setItem', JSON.stringify([...unconfirmed]));
  }, listen);

  // ---- the end of a failed test ------------------------------------------------
  // Here layout may be read.
  const finalState = () => {
    const part = (tag, read) => {
      try {
        const info = read();
        if (info !== undefined) add('final.' + tag, info);
      } catch (e) {
        add('final.' + tag, { error: String(e) });
      }
    };
    part('page', () => ({ path: location.pathname + location.hash, visibility: document.visibilityState, focus: target(document.activeElement) }));
    if (!app) return;
    part('list', listState);
    part('place', () => app.listSession.readingPosition());
    part('scroll', () => Object.fromEntries([['main', app.view.mainDisplay], ['list', document.querySelector('.listBodyView')]]
      .filter(([, el]) => el).map(([name, el]) => [name, { top: Math.round(el.scrollTop), height: el.clientHeight, content: el.scrollHeight }])));
    part('queue', () => ({ inFlight: app.commandQueue.inFlightKind, idle: app.commandQueue.idle }));
    part('handoff', () => {
      const h = app.navigationStack.handoff;
      return h ? { level: h.level, target: h.target, deferred: h.deferred, stalled: h.stalled, ended: h.ended, presented: h.presentedAt != null } : null;
    });
    part('reconnect', () => {
      const { recent, previousRecording, ...rest } = app.reconnectResume.diagnostics();
      return rest;
    });
    for (let r = 0; r < app.buf.rows; r++) part('row', () => row(r, 120) ? `${String(r).padStart(2)} ${row(r, 120)}` : undefined);
  };

  window.__pttTrace = {
    flush,
    connected() {
      add('connected');
      followApp();
    },
    sent(keys) { add('sent', { keys, for: app?.commandQueue.inFlightKind || undefined }); },
    closed() { add('closed'); },
    final() {
      finalState();
      return flush();
    },
  };
  const left = storage('getItem');
  storage('removeItem');
  for (const [id, records] of left ? JSON.parse(left) : []) send(id, records);
  add('document', { path: location.pathname + location.hash });
}

// A page's records arrive in batches, the test's own at once.
const inOrder = records => [...records].sort((a, b) => a.t - b.t);

// One test's records, of every page of every context it traces.
class Trace {
  constructor() {
    this.start = Date.now();
    this.first = [];
    this.last = [];
    this.dropped = 0;
    this.pages = new Map();
    this.batches = new Set();
    this.latest = 0;
  }

  page(page) {
    if (!this.pages.has(page)) this.pages.set(page, `p${this.pages.size + 1}`);
    return this.pages.get(page);
  }

  add(page, at, tag, text) {
    this.latest = Math.max(this.latest, at);
    const record = { t: Math.round(at - this.start), page: this.page(page), tag, text };
    if (this.first.length < KEEP_FIRST) return void this.first.push(record);
    this.last.push(record);
    if (this.last.length < KEEP_LAST * 2) return;
    this.dropped += this.last.length - KEEP_LAST;
    this.last = this.last.slice(-KEEP_LAST);
  }

  receive(page, id, records) {
    if (this.batches.has(id)) return;
    this.batches.add(id);
    for (const [at, tag, text] of JSON.parse(records)) this.add(page, at, tag, text);
  }

  // Node's own lines. One is written after every line already received, but a page
  // stamps those with its own clock, which can read the same moment or a later one.
  note(page, tag, info) {
    this.add(page, Math.max(Date.now(), this.latest), tag, info === undefined ? '' : JSON.stringify(info));
  }

  records() {
    return inOrder([...this.first, ...this.last]);
  }

  lines() {
    const extra = Math.max(0, this.last.length - KEEP_LAST);
    const dropped = this.dropped + extra;
    const line = ({ t, page, tag, text }) => `${String(t).padStart(7)} ${page} ${tag}${text ? ' ' + text : ''}`;
    if (!dropped) return this.records().map(line);
    return [...inOrder(this.first).map(line), `        ... ${dropped} lines left out ...`, ...inOrder(this.last.slice(extra)).map(line)];
  }
}

const byTest = new WeakMap(); // testInfo → Trace
const byContext = new WeakMap(); // context → Trace

const failed = testInfo => testInfo.status !== testInfo.expectedStatus;

const within = (ms, promise) => {
  let timer;
  const limit = new Promise(resolve => { timer = setTimeout(resolve, ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};

async function readFinalState(context) {
  const trace = byContext.get(context);
  if (!trace) return;
  await Promise.all(context.pages().map(page =>
    within(FINAL_READ_MS, page.evaluate(() => window.__pttTrace?.final()))
      .catch(e => trace.note(page, 'final.unread', { error: String(e.message).split('\n')[0] }))));
}

// Traces every page of `context`, which is returned. A context the test opens
// itself is closed by the test, before its outcome is known: the last state is
// then always read.
async function traceContext(context, testInfo) {
  if (!TRACED.includes(testInfo.project.name) || byContext.has(context)) return context;
  let trace = byTest.get(testInfo);
  if (!trace) byTest.set(testInfo, trace = new Trace());
  byContext.set(context, trace);
  context.on('page', page => {
    trace.page(page);
    page.on('crash', () => trace.note(page, 'page.crash'));
    page.on('close', () => trace.note(page, 'page.close'));
    page.on('pageerror', error => trace.note(page, 'page.error', { message: String(error.message).slice(0, 300) }));
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) trace.note(page, 'page.navigated', { url: frame.url().slice(0, 300) });
    });
  });
  await context.exposeBinding(RECORDS_BINDING, ({ page }, id, records) => trace.receive(page, id, records));
  await context.addInitScript(pageTrace, RECORDS_BINDING);
  return context;
}

async function traceOwnContext(context, testInfo) {
  await traceContext(context, testInfo);
  const close = context.close;
  context.close = async function (...args) {
    await readFinalState(context);
    return close.apply(this, args);
  };
  return context;
}

// A step of the test, between the app's own lines.
function traceNote(page, info) {
  byContext.get(page.context())?.note(page, 'note', info);
}

// The records so far, or those with `tag`: [{ t, page, tag, text }], `text`
// being the JSON of the record's information, cut to 300 characters.
// `flush: false` leaves out what the page has not sent yet.
async function traceRecords(page, tag, { flush = true } = {}) {
  const trace = byContext.get(page.context());
  if (!trace) return [];
  if (flush) await page.evaluate(() => window.__pttTrace?.flush());
  return trace.records().filter(record => tag === undefined || record.tag === tag);
}

async function writeTrace(testInfo) {
  const trace = byTest.get(testInfo);
  if (!trace || !failed(testInfo)) return;
  const lines = trace.lines();
  const path = testInfo.outputPath(FILE);
  fs.writeFileSync(path, lines.join('\n') + '\n');
  await testInfo.attach(FILE, { path, contentType: 'text/plain' });
  const shown = lines.filter(line => !/ final\.row /.test(line)).slice(-PRINT_LAST);
  console.log(shown.map(line => `[trace] ${line.slice(0, 200)}`).join('\n'));
}

// Every spec's `require('@playwright/test').test` becomes one whose context is
// traced (as attachReaderInvariantsToAllTests does, helpers/reader_invariants.js).
function attachTraceToAllTests() {
  const pw = require('@playwright/test');
  if (pw.test.__pttTrace) return;
  const extended = pw.test.extend({
    // Set up first, so torn down last: also after a context the test opened.
    pttTrace: [async ({}, use, testInfo) => {
      await use();
      await writeTrace(testInfo);
    }, { auto: true }],
    context: async ({ context }, use, testInfo) => {
      await use(await traceContext(context, testInfo));
      if (failed(testInfo)) await readFinalState(context);
    },
  });
  extended.__pttTrace = true;
  pw.test = extended;
}

module.exports = { TRACED, Trace, attachTraceToAllTests, traceContext: traceOwnContext, traceNote, traceRecords };
