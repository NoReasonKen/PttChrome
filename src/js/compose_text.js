// Text for PTT's editor (#208): the reader's local text turned into the keys
// typed into PTT's editor. Pure: no DOM, no keys sent; the compose session
// sends the result and checks the editor's line count against it. The quote
// is PTT's own, read from PTT's editor (compose_quote.js).
//
// Sources: upstream pttbbs edit.c (edit_cmd_esc_char, the WRAPMARGIN wrap in
// insert_char) and include/config.h (WRAPMARGIN, MAX_EDIT_LINE). Function
// names are the anchors.

import { isPttDrawable, charCells } from './string_util';

// include/config.h: a line wraps once it reaches this many bytes. PTT wraps at
// the last space, or splits the line where there is none.
export const WRAP_MARGIN = 511;
// include/config.h MAX_EDIT_LINE; boards flagged for large posts (the Test
// board among them) allow MAX_EDIT_LINE_LARGE. Enter beyond it is refused.
export const MAX_EDIT_LINE = 2048;
export const MAX_EDIT_LINE_LARGE = 32000;

// Colour codes are kept in the local text as the ESC character itself and shown
// as a mark by the writing page. An ESC arriving from the terminal starts a key
// sequence in PTT's editor, so it is typed as Ctrl-U, which edit_cmd_esc_char
// turns into a literal ESC in the text (the paste path does the same:
// string_util.PASTE_ESC_CHAR).
export const ESC = '\x1b';
const TYPED_ESC = '\x15';
const ENTER = '\r';
const TAB_STOP = 8;

// Bytes the editor stores for one character: Big5 is two bytes for every
// character outside ASCII. On a server that keeps text as UTF-8 the count is an
// estimate; the margin only decides when PTT wraps a line.
function charBytes(ch) {
  return ch < '\x80' ? 1 : 2;
}

// Local text → what is typed into PTT's editor.
//   keys        the string for the connection's convSend: Enter between lines,
//               Ctrl-U for each ESC, tabs already expanded to spaces
//   lines       the lines PTT's editor will hold after typing (at least 1)
//   dropped     characters left out: PTT cannot draw them (emoji, characters
//               outside Big5 on a Big5 server) or they are editor commands
//               (control characters); each listed once per occurrence
//   longLines   0-based indices of lines PTT will wrap (over WRAP_MARGIN)
//
// The editor must be in insert mode with auto-indent off (compose_screen's
// editor flags), or typed lines shift. Trailing spaces are kept: PTT trims
// them when it saves.
export function toEditorKeys(text) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const dropped = [];
  const lines = [];
  const longLines = [];
  let line = '';
  let cells = 0;
  let bytes = 0;
  const endLine = () => {
    if (bytes > WRAP_MARGIN) longLines.push(lines.length);
    lines.push(line);
    line = '';
    cells = 0;
    bytes = 0;
  };
  for (const ch of src) {
    if (ch === '\n') {
      endLine();
      continue;
    }
    if (ch === '\t') {
      const n = TAB_STOP - (cells % TAB_STOP);
      line += ' '.repeat(n);
      cells += n;
      bytes += n;
      continue;
    }
    if (ch === ESC) {
      line += ch;
      bytes += 1;
      continue;
    }
    if (ch < ' ' || ch === '\x7f' || !isPttDrawable(ch)) {
      dropped.push(ch);
      continue;
    }
    line += ch;
    cells += charCells(ch);
    bytes += charBytes(ch);
  }
  endLine();
  const keys = lines.join(ENTER).split(ESC).join(TYPED_ESC);
  return { keys, lines, dropped, longLines };
}

// The writing page shows each ESC as this mark (U+241B, the symbol for escape),
// since a text field draws the control character as nothing. The mark itself is
// a character PTT cannot draw (symbol_table.js lists it), so in the writing
// page's text it always stands for ESC.
export const ESC_MARK = '␛';

export function escToMarks(text) {
  return String(text == null ? '' : text).split(ESC).join(ESC_MARK);
}

export function marksToEsc(text) {
  return String(text == null ? '' : text).split(ESC_MARK).join(ESC);
}

// bbs.c#do_reply_title: `Re: ` and the subject, which is the title without its
// leading `Re:` and `Fw:` marks (common/bbs/string.c#subject_ex: any number,
// any case, each with one optional space after it).
export function replyTitle(title) {
  let t = String(title == null ? '' : title).trim();
  for (let m; (m = /^(?:re|fw):\s?/i.exec(t)); ) t = t.slice(m[0].length);
  return 'Re: ' + t;
}

// Does a text of this many lines fit the editor? large: the board allows long
// posts (MAX_EDIT_LINE_LARGE).
export function fitsLineLimit(lineCount, large) {
  return lineCount <= (large ? MAX_EDIT_LINE_LARGE : MAX_EDIT_LINE);
}

