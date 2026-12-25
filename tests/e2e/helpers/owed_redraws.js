// PTT clears the screen once for every Ctrl-L it reads, before its next answer
// at the latest (docs/pttbbs-screen-protocol.md §6), and the app counts on it
// (src/js/command_queue.js, "Owed redraws"). Most controlled PTTs hold recorded
// or hand-drawn screens that know nothing of the app's Ctrl-Ls, so the harness
// pays for them: data that brings fewer clears than Ctrl-Ls sent since the last
// data gets the missing ones first, followed by the screen as it was drawn.
// Data '' is a PTT that answers the Ctrl-Ls alone.
//
// A controlled PTT that answers late must pay for itself, or a Ctrl-L still on
// its way is paid by the answer before it: helpers/ptt_answer.js does, and
// turns this off with `window.__pttPaysRedraws = true`.
function defineOwedRedraws() {
  const CLEAR = '\x1b[2J';
  const count = data => data.split(CLEAR).length - 1;
  let asked = 0;
  let drawn = '';
  window.__owedRedraws = {
    sent(bytes) { asked += bytes.split('\f').length - 1; },
    connected() { asked = 0; drawn = ''; },
    pay(data) {
      if (window.__pttPaysRedraws || typeof data !== 'string') return data;
      const missing = Math.max(0, asked - count(data));
      asked = 0;
      const paid = missing ? '\x1b[m\x1b[H' + CLEAR.repeat(missing) + drawn + data : data;
      drawn += data;
      if (count(data)) drawn = drawn.slice(drawn.lastIndexOf(CLEAR) + CLEAR.length);
      return paid;
    },
  };
  // The app's data entry, wrapped as the app is published; another wrapper
  // there already (helpers/offline_new_mail.js) goes around this one.
  const outer = Object.getOwnPropertyDescriptor(window, '__app');
  let app;
  Object.defineProperty(window, '__app', {
    configurable: true,
    enumerable: true,
    get: () => (outer ? outer.get() : app),
    set: (value) => {
      if (value && typeof value.onData === 'function') {
        const onData = value.onData;
        value.onData = function (data) {
          return onData.call(this, window.__owedRedraws.pay(data));
        };
      }
      app = value;
      if (outer) outer.set(value);
    },
  });
}

// Before page.goto, and after any other wrapper of `window.__app`.
const installOwedRedraws = page => page.addInitScript(defineOwedRedraws);

module.exports = { defineOwedRedraws, installOwedRedraws };
