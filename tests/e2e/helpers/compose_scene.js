// Shared by the compose specs (mobile_compose, mobile_mail_compose): replaying
// the upstream scenes of tools/ptt-src-screens behind the stub WebSocket.
const fs = require('fs');
const path = require('path');
const ptt = require('./ptt');
const { bootOffline } = require('./replay');

const SCENES = path.join(__dirname, '../../unit/fixtures/ptt_src_screens');
const scene = (name) => JSON.parse(fs.readFileSync(path.join(SCENES, name + '.json'), 'utf8'));

// A frame by its name, or by its index for the scene's unnamed frames.
const frameIndex = (fx, name) => {
  const i = typeof name === 'number' ? name : fx.frames.findIndex((f) => f.name === name);
  if (i < 0) throw new Error(`no frame ${name}`);
  return i;
};
// The whole screen once frame `name` is drawn: the scene's bytes from its first
// frame (which clears the screen) up to that one. The fakes redraw it within a
// session, so it leaves out the cursor position request of mbbsd's OSC 8 probe:
// PTT asks once, at login, and a fake that asked on each redraw would take the
// app's answer for a key and redraw forever.
const screenAt = (fx, i) =>
  fx.frames
    .slice(0, i + 1)
    .map((f) => f.bytes)
    .join('')
    .replaceAll('\x1b[6n', '');
const screenOf = (fx, name) => screenAt(fx, frameIndex(fx, name));
// The scene's frames after `from` up to `to`, each with the keys that draw it.
const stepsOf = (fx, from, to) => {
  const a = frameIndex(fx, from);
  const b = frameIndex(fx, to);
  const out = [];
  for (let i = a + 1; i <= b; ++i)
    out.push({ keys: fx.frames[i].keys, bytes: fx.frames[i].bytes, screen: screenAt(fx, i) });
  return out;
};
const keysOf = (steps) => steps.map((s) => s.keys);

const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);
const byKey = (page, k) => page.locator(`#mobileToolbar [data-key="${k}"]`);

// Draw `start` and answer as PTT: a send equal to the next step's keys draws
// that step (once armed); anything else redraws the screen shown.
async function installPtt(page, start) {
  await page.evaluate((screen) => {
    const fake = { steps: [], at: 0, armed: false, screen, matched: [], other: [] };
    window.__fakePtt = fake;
    const feed = (data) => setTimeout(() => window.__app.onData(data), 10);
    window.__stubWSSent = (s) => {
      // Telnet negotiation and window size.
      if (s.charCodeAt(0) === 0xff) return;
      const next = fake.steps[fake.at];
      if (fake.armed && next && s === next.keys) {
        fake.at++;
        fake.matched.push(s);
        fake.screen = next.screen;
        feed(next.bytes);
        return;
      }
      fake.other.push(s);
      feed(fake.screen);
    };
    window.__app.onData(screen);
  }, start);
}

// Queue `steps` and let them be answered from now on.
const arm = (page, steps) =>
  page.evaluate((list) => {
    const fake = window.__fakePtt;
    fake.steps.push(...list);
    fake.armed = true;
  }, steps);

const fake = (page) =>
  page.evaluate(() => {
    const f = window.__fakePtt;
    return { at: f.at, total: f.steps.length, matched: f.matched.slice(), other: f.other.slice() };
  });

// Every queued step was answered, and the wire and the screen are quiet. On a
// timeout the message names the step PTT is waiting on and what came instead.
async function allAnswered(page) {
  try {
    await page.waitForFunction(() => window.__fakePtt.at === window.__fakePtt.steps.length, null, { timeout: 20000 });
  } catch (e) {
    const f = await fake(page);
    throw new Error(`PTT is still waiting at step ${f.at} of ${f.total}: ` + JSON.stringify(f));
  }
}

// Forget what was sent so far: what follows belongs to the action under test.
const clearSent = (page) =>
  page.evaluate(() => {
    window.__fakePtt.matched.length = 0;
    window.__fakePtt.other.length = 0;
  });

const quiet = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.commandQueue.idle && !app.buf.timerUpdate && !app.buf._settleTimer;
  });

const listActive = (page) =>
  page.waitForFunction(() => {
    const app = window.__app;
    return app.listSession.state === 'active' && app.commandQueue.idle && !app.buf._settleTimer;
  });

async function boot(page) {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  // The guard judges frames only once logged in (it watches for the main menu).
  await page.evaluate(() => {
    window.__nativeGridGuard.loggedIn = true;
    window.__nativeGridGuard.reset();
  });
}

const guardHits = (page) => page.evaluate(() => window.__nativeGridGuard.hits.length);

module.exports = {
  scene, frameIndex, screenAt, screenOf, stepsOf, keysOf, label, byKey, installPtt, arm, fake, allAnswered,
  clearSent, quiet, listActive, boot, guardHits
};
