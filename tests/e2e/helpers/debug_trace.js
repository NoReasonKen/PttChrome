// A trace of one offline case, attached to the report only when it fails
// (#433): the app's debug recorder (stack.handoff marks, bug events), every
// key sent to PTT, every PTT frame held or released, and the state the
// article gestures read at the end of the exit slide. `startTrace` installs
// it in the page, `attachTrace` is called from an afterEach.

const startTrace = page => page.evaluate(() => {
  const app = window.__app;
  const t0 = performance.now();
  const log = window.__trace = [];
  const add = (tag, info) => log.push({ t: Math.round(performance.now() - t0), tag, ...info });
  const screen = () => {
    const buf = app.buf;
    return buf ? { pageState: buf.pageState, row0: buf.getRowText(0, 0, buf.cols).trim() } : {};
  };
  window.__traceAdd = (tag, info) => add(tag, { ...info, ...screen() });
  app.debugRecorder = { isRecording: true, log: (tag, info) => add(tag, info) };
  const sent = window.__stubWSSent;
  window.__stubWSSent = bytes => {
    add('sent', { keys: JSON.stringify(bytes) });
    return sent(bytes);
  };
  const gestures = app.articleGestures;
  const afterSlide = gestures._afterSlide;
  gestures._afterSlide = function (...args) {
    add('afterSlide.before', { args: JSON.stringify(args.slice(0, 1)), exitHeld: this.exitHeld, listBelow: !!app.articleHold?.listBelow(), ...screen() });
    const result = afterSlide.apply(this, args);
    add('afterSlide.after', { exitHeldOnList: this.exitHeldOnList, hasBox: !!this.exitHeldBox, handingOff: !!this.stack.handingOff, ...screen() });
    return result;
  };
});

async function attachTrace(page, testInfo) {
  if (testInfo.status === testInfo.expectedStatus) return;
  const log = await page.evaluate(() => window.__trace || []).catch(() => null);
  if (!log) return;
  const lines = log.map(({ t, tag, ...rest }) => `${String(t).padStart(6)} ${tag} ${JSON.stringify(rest)}`);
  await testInfo.attach('debug-trace.txt', { body: lines.join('\n'), contentType: 'text/plain' });
}

module.exports = { startTrace, attachTrace };
