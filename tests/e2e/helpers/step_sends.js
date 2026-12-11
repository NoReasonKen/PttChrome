// What a step sent to PTT, without the easy-reading list's own background
// reading.
//
// The list reads more pages on its own (prefetch commands: an anchor jump
// `N\r\f`, then PgDn/PgUp) whenever its screen has been quiet, and on a loaded
// runner that can land inside the window of a step that did nothing. So a test
// that says "this step sends nothing" or "only these keys" asks for
// `sendsSince`, which leaves that reading out. Window-size reports are left out
// too: they are the app telling PTT its size, not a key. A test that really
// means every byte (a prefetch it expects, the size report itself) asks for
// `allSendsSince`.
//
// Call `recordSends(page)` once after the harness has installed its
// window.__stubWSSent (it wraps whatever is there), and again only if a test
// replaces the stub.

// The bytes of each send with the kind of the queued command it belongs to
// (null outside the queue).
async function recordSends(page) {
  await page.evaluate(() => {
    if (window.__stepSendsWrapped === window.__stubWSSent) return;
    window.__stepSends = window.__stepSends || [];
    const inner = window.__stubWSSent;
    const wrapped = bytes => {
      window.__stepSends.push({ bytes, kind: window.__app?.commandQueue?.inFlightKind || null });
      return inner(bytes);
    };
    window.__stubWSSent = wrapped;
    window.__stepSendsWrapped = wrapped;
  });
}

// The start of a step: pass it to the readers below.
const markStep = page => page.evaluate(() => (window.__stepSends || []).length);

// Sends since `mark` that the step (or the reader) caused.
const sendsSince = (page, mark) => page.evaluate(from =>
  window.__stepSends.slice(from)
    .filter(send => !/^prefetch/.test(send.kind || '') && !send.bytes.includes('\xff\xfa\x1f'))
    .map(send => send.bytes), mark);

// Every send since `mark`, background reading and size reports included.
const allSendsSince = (page, mark) => page.evaluate(from =>
  window.__stepSends.slice(from).map(send => send.bytes), mark);

module.exports = { recordSends, markStep, sendsSince, allSendsSince };
