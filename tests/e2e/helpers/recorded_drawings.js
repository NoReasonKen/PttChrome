// Drawings PTT really sent, from the recordings in tests/e2e/cassettes, as the lines of
// a board's entry screen on the controlled phone (helpers/notes_page.js), and what the
// app's page shows of one, cell by cell.
//
// A screen is { cells, lines }. `cells[r][c]` is a cell of PTT's screen: its byte, and
// the numbers of its two colours (bold is 8 more, a reversed cell has them swapped).
// `lines` is the same as the controlled PTT sends it, every byte above 0x7f as U+F700
// more, since a colour may change inside a character.
const fs = require('node:fs');
const path = require('node:path');

const CASSETTES = path.join(__dirname, '..', 'cassettes');

// The screen of `cassette` after its first `upto` steps (`frame`: as the last of them has
// painted that many frames), rows `from` to `to` of it: all but the last, PTT's own, by
// default. Needs a booted app.
function recordedScreen(page, { cassette, upto, frame = null, rows: [from, to] = [0, -1] }) {
  const { cols, rows, steps } = JSON.parse(fs.readFileSync(path.join(CASSETTES, cassette + '.json'), 'utf8'));
  const sent = steps.slice(0, upto).flatMap(step => step.recv || []);
  return page.evaluate(async ({ cols, rows, sent, from, to, frame }) => {
    const { TermBuf } = await import('/src/js/term_buf.js');
    const { AnsiParser } = await import('/src/js/ansi_parser.js');
    const buf = new TermBuf(cols, rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const feed = new AnsiParser(buf);
    sent.forEach((bytes, i) => {
      const painted = atob(bytes).split(/(?<=\x1b\[\?2026l)/);
      feed.feed((frame == null || i < sent.length - 1 ? painted : painted.slice(0, frame)).join(''));
    });
    const cells = buf.lines.slice(from, to).map(line => Array.from(line.slice(0, 80), cell => {
      const { fg, bg } = cell.getColor();
      return { byte: cell.ch.charCodeAt(0), fg, bg };
    }));
    for (const timer of [buf.timerUpdate, buf._settleTimer]) clearTimeout(timer);
    const lines = cells.map(line => {
      let now = '';
      return line.map(({ byte, fg, bg }) => {
        // Only a cell reversed or blinking could have a bright ground.
        const colour = `\x1b[0;${fg > 7 ? '1;' : ''}${30 + (fg % 8)};${40 + (bg % 8)}m`;
        const change = colour === now ? '' : colour;
        now = colour;
        return change + String.fromCharCode(byte > 0x7f ? 0xf700 + byte : byte);
      }).join('') + '\x1b[m';
    });
    return { cells, lines };
  }, { cols, rows, sent, from, to, frame });
}

// Where the rows of `root` (a selector) differ from PTT's screen `cells`, every cell:
// its character, the colours of its left and right half, its column and its row. A list
// of { row, col, what, is, should }; row -1 for the page's own.
function cellDifferences(page, root, cells) {
  return page.evaluate(([selector, cells]) => {
    const { b2uArray } = window.lib;
    const root = document.querySelector(selector);
    const container = root.querySelector('#mainContainer');
    // The colours as the page's style sheet has them.
    const probe = container.appendChild(document.createElement('span'));
    const paint = new Map();
    const colour = (type, n) => {
      const name = type + n;
      if (!paint.has(name)) {
        const el = probe.appendChild(document.createElement('span'));
        el.className = name;
        const style = getComputedStyle(el);
        paint.set(name, type === 'q' ? style.color : style.backgroundColor);
      }
      return paint.get(name);
    };
    const out = [];
    const differs = (row, col, what, is, should) => is !== should && out.push({ row, col, what, is, should });
    const clear = 'rgba(0, 0, 0, 0)';
    const ground = new Set([clear, 'rgb(0, 0, 0)']);
    const rows = [...container.querySelectorAll('[type="bbsrow"]')];
    const last = cells.findLastIndex(line => line.some(({ byte, bg }) => byte !== 0x20 || bg));
    differs(-1, 0, 'rows', rows.length, last + 1);
    let bottom = null;
    for (const [r, el] of rows.entries()) {
      const line = cells[r] || [];
      const box = el.getBoundingClientRect();
      if (bottom != null && Math.abs(box.top - bottom) > 0.5) differs(r, 0, 'gap', box.top - bottom, 0);
      bottom = box.bottom;
      const drawing = el.classList.contains('drawingRow');
      const half = box.height / 2;
      // A half-width character is half a cell wide, in whole pixels on a machine that
      // rounds glyph widths (Linux), and a full-width one of plain text is two of those.
      const ruler = drawing && el.appendChild(document.createElement('span'));
      if (ruler) ruler.textContent = '0'.repeat(80);
      const advance = drawing && ruler.getBoundingClientRect().width / 80;
      if (drawing) {
        ruler.remove();
        if (Math.abs(advance - half) > 0.5) differs(r, 0, 'advance', advance, half);
      }
      let col = 0;
      let left = 0;
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node; (node = walk.nextNode());) {
        const style = getComputedStyle(node.parentElement);
        const split = getComputedStyle(node.parentElement, '::after');
        let back = node.parentElement;
        while (back !== el && getComputedStyle(back).backgroundColor === clear && getComputedStyle(back).backgroundImage === 'none') back = back.parentElement;
        const grounds = getComputedStyle(back);
        const halves = grounds.backgroundImage === 'none' ? null : grounds.backgroundImage.match(/rgba?\([^)]*\)/g);
        for (let i = 0; i < node.length; i++) {
          const [lead, trail] = [line[col], line[col + 1]];
          const wide = node.data.charCodeAt(i) > 0x7f;
          if (!lead || (wide && !trail)) { differs(r, col, 'text', node.data[i], ''); col++; continue; }
          const pair = lead.byte * 256 + trail?.byte;
          const should = wide ? String.fromCharCode(b2uArray[2 * pair] * 256 + b2uArray[2 * pair + 1]) : String.fromCharCode(lead.byte);
          differs(r, col, 'text', node.data[i], should);
          const blank = should === ' ' || should === '\u3000';
          const fore = wide && split.content !== 'none' ? [split.color, style.color] : [style.color, style.color];
          for (const [side, cell] of (wide ? [lead, trail] : [lead]).entries()) {
            const where = wide ? [' left', ' right'][side] : '';
            if (!blank) differs(r, col, 'colour' + where, fore[side], colour('q', cell.fg));
            const is = halves ? halves[side ? halves.length - 1 : 0] : back === el ? clear : grounds.backgroundColor;
            const want = cell.bg ? colour('b', cell.bg) : clear;
            if (!(ground.has(is) && ground.has(want))) differs(r, col, 'ground' + where, is, want);
          }
          col += wide ? 2 : 1;
          // Where a cell stands is PTT's in a drawing alone: text has the reader's size.
          if (!drawing) continue;
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const boxed = node.parentElement.classList.contains('wpadding');
          const at = (boxed ? node.parentElement : range).getBoundingClientRect();
          const start = col - (wide ? 2 : 1);
          if (Math.abs(at.left - box.left - left) > 1) differs(r, start, 'column', at.left - box.left, left);
          left += boxed ? 2 * half : wide ? 2 * advance : advance;
          if (at.top > box.top + half) differs(r, start, 'wrapped', true, false);
        }
      }
      for (; col < line.length; col++) {
        const { byte, bg } = line[col];
        if (byte !== 0x20 || bg) differs(r, col, 'missing', '', `${byte}/${bg}`);
      }
    }
    probe.remove();
    return out;
  }, [root, cells]);
}

module.exports = { recordedScreen, cellDifferences };
