// PTT's own quote for a reply, read from PTT's editor (#208 stage 2). Pure:
// the compose session sends the keys returned here and hands back each
// settled editor frame.
//
// The writing page quotes exactly what PTT would: the session runs a reply up
// to PTT's editor answering the quote prompt (y or a), this module reads every
// line the editor then holds, and the session leaves without saving. PTT's
// quote rules (edit.c#do_quote: the header skipped or kept, the signature cut
// at "--", garbage_line, quote_strip_ansi_inline, the 511-byte line split)
// are therefore never copied here.
//
// Mail replies (#230) run the same way: mbbsd/mail.c#mailbox_reply (the group
// mail choice, answered `r`), mail_reply (title) and the shared do_quote.
//
// How the editor shows its text (upstream edit.c), which the reading follows:
//   - the window is the rows above the status line; rows past the text's end
//     show `~` (quote lines start with "※ " or ": ", or are empty, so a row
//     that is exactly `~` is the end);
//   - each row shows 79 columns from edit_margin, which follows the cursor:
//     0 while the cursor column is below 79, else a multiple of 72. A wide
//     character cut at the right edge shows as `?`, one cut at the margin as
//     `<` (pfterm), so the columns of a margin overlap the previous one's;
//   - the status line gives the cursor's line and column (1-based).
// So the reading takes the window at margin 0; while a row shows text in its
// last column it moves the cursor past the edge (Ctrl-A, Up/Down, Right) to
// take the window at the next margin; then it pages (Ctrl-A Ctrl-F) until a
// `~` row is on screen.
//
// One case it cannot see: a line whose column (margin + 78) is a space, on a
// window where no other line reaches that column, looks as if it ended there,
// and the rest of that line is lost. Lines that long are rare in a quote and
// a space exactly there rarer; telling them apart would take a key per line.

// The answer to PTT's quote prompt (edit.c#do_quote) for each choice on the
// writing page.
export const QUOTE_ANSWERS = { quote: 'y\r', all: 'a\r' };

export const QUOTE_FAIL = {
  // The editor shows its text in a way this reader does not follow (ANSI,
  // phone or raw mode).
  unreadable: 'quoteUnreadable'
};

const HOME = '\x01'; // Ctrl-A
const PAGE_DOWN = '\x06'; // Ctrl-F
const UP = '\x1b[A';
const DOWN = '\x1b[B';
const RIGHT = '\x1b[C';
// edit_outs_attr_n prints while ++column < t_columns: 79 of the 80 columns.
const SHOWN = 79;
const LAST = SHOWN - 1;
// edit_margin = col / (t_columns - 8) * (t_columns - 8).
const MARGIN_STEP = 72;

export const marginOf = (col) => (col < SHOWN ? 0 : Math.floor(col / MARGIN_STEP) * MARGIN_STEP);

// The keys to send at a screen before the editor, or null when the screen is
// not one a quote fetch answers (the session then reads PTT's refusal or
// stops). answered: the quote prompt was answered already.
export function quoteKeys(mode, screen, answered) {
  const s = screen || { kind: 'other' };
  if (answered) return null;
  switch (s.kind) {
    case 'replyDestination':
      // The board's quote; where PTT offers only the author's mailbox
      // (do_generalboardreply, #324), mail_reply's, which quotes the same.
      return s.board ? 'f\r' : s.mail ? 'm\r' : null;
    case 'noReply':
      // BRD_NOREPLY: take PTT's offer to mail the author (mail.c#mail_reply).
      return 'y\r';
    case 'groupReply':
      // mailbox_reply on a group mail: the original sender only.
      return 'r\r';
    case 'keepTitle':
      // The title is the writing page's business; PTT's Re: title is kept here.
      return 'y\r';
    case 'quote':
      return QUOTE_ANSWERS[mode] || null;
    default:
      return null;
  }
}

// The editor as the reader sees it: each window row as glyphs
// { col, width, text } over its 79 shown columns, the status line's reading
// (compose_screen.classifyEditor) and the cursor's screen row.
export function editorView(buf, status, curY) {
  const rows = [];
  for (let r = 0; r < buf.rows - 1; ++r) {
    const line = buf.lines[r];
    const glyphs = [];
    for (let c = 0; c < SHOWN; ) {
      const wide = line[c].isLeadByte && c + 1 < SHOWN;
      const width = wide ? 2 : 1;
      glyphs.push({ col: c, width, text: buf.getRowText(r, c, c + width) || ' ' });
      c += width;
    }
    rows.push(glyphs);
  }
  return { rows, status, curY };
}

const isEndRow = (glyphs) => glyphs[0].text === '~' && glyphs.every((g, i) => i === 0 || g.text === ' ');
// The row shows text in its last column: the line may go on past the edge.
const reachesEdge = (glyphs) => {
  const g = glyphs[glyphs.length - 1];
  return g.col + g.width > LAST && g.text !== ' ';
};

// One line's characters in text columns, from its views (margin → glyphs). A
// view's columns before the next view's margin are taken from it, the rest
// from the next: that drops the `?` and `<` pfterm draws for a wide character
// cut at an edge, since the view on the other side shows it whole.
function stitch(views) {
  const margins = [...views.keys()].sort((a, b) => a - b);
  const out = [];
  let covered = 0;
  margins.forEach((m, i) => {
    const limit = i + 1 < margins.length ? margins[i + 1] : Infinity;
    for (const g of views.get(m)) {
      const col = m + g.col;
      if (col < covered) continue;
      if (col >= limit) break;
      out.push({ col, width: g.width, text: g.text });
      covered = col + g.width;
    }
  });
  return out;
}

const lineText = (chars) => chars.map((c) => c.text).join('').replace(/ +$/, '');

export class QuoteReader {
  constructor() {
    // Line n (1-based) at index n - 1: a Map of margin → glyphs.
    this._lines = [];
    // The text's last line, once a `~` row showed where it ends.
    this._last = null;
  }

  // Take in the editor as PTT shows it now. Returns { keys, until } to send
  // keys and wait for the editor frame until(status, curY) accepts,
  // { text } when every line is read, or { fail }.
  next(view) {
    const s = view.status;
    if (s.ansi || s.phone || s.raw) return { fail: QUOTE_FAIL.unreadable };
    const top = s.line - view.curY;
    const margin = marginOf(s.col - 1);
    const height = view.rows.length;
    for (let r = 0; r < height; ++r) {
      const n = top + r;
      if (this._last !== null && n > this._last) break;
      if (margin === 0 && isEndRow(view.rows[r])) {
        this._last = n - 1;
        break;
      }
      if (!this._lines[n - 1]) this._lines[n - 1] = new Map();
      this._lines[n - 1].set(margin, view.rows[r]);
    }
    const bottom = this._last !== null ? Math.min(this._last, top + height - 1) : top + height - 1;
    for (let n = top; n <= bottom; ++n) {
      if (reachesEdge(this._lines[n - 1].get(margin))) return this._toMargin(n, margin, top, view.curY);
    }
    if (this._last !== null && this._last <= bottom) return { text: this.text() };
    // Ctrl-A first: the next window starts at margin 0.
    return {
      keys: HOME + PAGE_DOWN,
      until: (st, curY) => st.col === 1 && st.line - curY > top
    };
  }

  // Move the cursor on line n past the right edge of `margin`, so the editor
  // shows the window from the next margin.
  _toMargin(n, margin, top, curY) {
    const chars = stitch(this._lines[n - 1]);
    // The first column the next margin needs the cursor at.
    const target = margin === 0 ? SHOWN : margin + MARGIN_STEP;
    const steps = chars.filter((c) => c.col < target).length;
    const last = chars.filter((c) => c.col < target).pop();
    const end = last.col + last.width;
    // A `?` in the last column may be a wide character cut at the edge.
    const cols = last.col === LAST && last.text === '?' ? [end, end + 1] : [end];
    const row = n - top;
    const d = row - curY;
    const keys = HOME + (d > 0 ? DOWN.repeat(d) : UP.repeat(-d)) + RIGHT.repeat(steps);
    return { keys, until: (st) => st.line === n && cols.includes(st.col - 1) };
  }

  // The quote as the editor holds it: every line, then a newline. PTT's text
  // ends with "\n", which leaves an empty last line in the editor.
  text() {
    const lines = this._lines.slice(0, this._last).map((views) => lineText(stitch(views)));
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.map((l) => l + '\n').join('');
  }
}
