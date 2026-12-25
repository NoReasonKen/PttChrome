// What pttbbs sends for the screen it now shows (docs/pttbbs-screen-protocol.md
// §1, §6), for the controlled PTTs that hold whole screens:
//
// - an ordinary key: the rows that differ from what the client has, no screen
//   clear; nothing at all when neither the rows nor the cursor changed;
// - a Ctrl-L: one clear for each, then every row;
// - a Ctrl-L whose redraw was skipped for the keys behind it: the clear is
//   already written, so it leads the next answer.
//
// `installPttAnswer(page)` puts `window.__pttAnswer()` in the page. It gives an
// `answer(frame, bytes)` that remembers what the client has: `frame` is the
// whole screen PTT shows now, drawn with cursor moves (ESC[r;cH), its last
// move the cursor's place (its own clears do not count), and `bytes` the keys
// it answers.
function definePttAnswer() {
  window.__pttPaysRedraws = true; // not helpers/owed_redraws.js
  window.__pttAnswer = () => {
    let shown = null;
    let parked = '';
    const parse = frame => {
      const rows = new Map();
      let row = 1, move = '\x1b[H';
      for (const part of frame.match(/\x1b\[[0-9;?]*[A-Za-z]|[^\x1b]+/g) || []) {
        const at = /^\x1b\[(\d*)(?:;(\d*))?H$/.exec(part);
        if (at) {
          row = Number(at[1]) || 1;
          move = `\x1b[${row};${Number(at[2]) || 1}H`;
        } else if (part === '\x1b[2J') rows.clear();
        else {
          rows.set(row, (rows.get(row) || '') + move + part);
          move = '';
        }
      }
      return { rows, cursor: move || parked };
    };
    return (frame, bytes) => {
      const redraws = bytes.split('\f').length - 1;
      const next = parse(frame);
      const before = redraws || !shown ? new Map() : shown;
      let data = redraws ? '\x1b[H\x1b[2J'.repeat(redraws) : '';
      for (const row of new Set([...before.keys(), ...next.rows.keys()]))
        if (before.get(row) !== next.rows.get(row))
          data += (before.has(row) ? `\x1b[${row};1H\x1b[0m\x1b[K` : '') + (next.rows.get(row) || '');
      if (data || next.cursor !== parked) data += next.cursor;
      shown = next.rows;
      parked = next.cursor;
      return data;
    };
  };
}

const installPttAnswer = page => page.evaluate(definePttAnswer);

module.exports = { definePttAnswer, installPttAnswer };
