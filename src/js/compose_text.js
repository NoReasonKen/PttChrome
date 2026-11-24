// Text for PTT's editor (#208): the reader's local text turned into the keys
// typed into PTT's editor, and the quote built from the article easy reading
// already holds. Pure: no DOM, no keys sent; the compose session sends the
// result and checks the editor's line count against it.
//
// Sources: upstream pttbbs edit.c (do_quote, garbage_line,
// quote_strip_ansi_inline, edit_cmd_esc_char, the WRAPMARGIN wrap in
// insert_char), include/config.h (WRAPMARGIN, MAX_EDIT_LINE) and
// include/common.h (STR_POST_MARK). Function names are the anchors.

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

// ---------------------------------------------------------------------------
// Quote
// ---------------------------------------------------------------------------

// include/common.h STR_POST_MARK, and the header line do_quote writes.
const POST_MARK = '※ ';
const QUOTE_PREFIX = ': ';
const SIGNATURE_SEPARATOR = '--';

// The header as pmore shows it on the article's first rows: label, then value.
const HEADER_ROW = /^\s*(作者|標題|時間|轉信)[:：]?\s+(.*?)\s*$/;
// The 作者 row ends with the board: `作者  id (nick)    看板  Board`.
const AUTHOR_BOARD = /^(.*?)\s+看板[:：]?\s+(\S+)$/;
// pmore draws a rule in place of the blank line that ends the header.
const HEADER_RULE = /^\s*─+\s*$/;

// edit.c#garbage_line, on a line without its newline: a quote of a quote, the
// quoted header of a quote, or an empty line is left out of a normal quote.
export function isGarbageLine(line) {
  let s = String(line || '');
  let level = 0;
  while (s.charAt(0) === ':' || s.charAt(0) === '>') {
    s = s.slice(1);
    if (s.charAt(0) === ' ') s = s.slice(1);
    if (level++ >= 1) return true;
  }
  s = s.replace(/^[ \t]+/, '');
  if (level >= 1 && (s.indexOf(POST_MARK) === 0 || s.indexOf('==>') === 0 || /\) 提到:$/.test(s)))
    return true;
  return s.replace(/\s+$/, '') === '';
}

// Article rows as easy reading holds them (one plain-text string per row, the
// pmore header first) → { header, body }. header: { byline, board, title, time,
// relay } or null for an article without one; body: the rows after the header.
export function splitArticle(rows) {
  const t = (rows || []).map((r) => String(r == null ? '' : r).replace(/\s+$/, ''));
  const header = {};
  let i = 0;
  for (; i < t.length; ++i) {
    const m = HEADER_ROW.exec(t[i]);
    if (!m) break;
    const key = { 作者: 'byline', 標題: 'title', 時間: 'time', 轉信: 'relay' }[m[1]];
    if (header[key] !== undefined) break;
    if (key === 'byline') {
      const b = AUTHOR_BOARD.exec(m[2]);
      header.byline = b ? b[1] : m[2];
      if (b) header.board = b[2];
    } else header[key] = m[2];
  }
  if (header.byline === undefined) return { header: null, body: t };
  if (i < t.length && (HEADER_RULE.test(t[i]) || t[i] === '')) ++i;
  return { header, body: t.slice(i) };
}

// do_quote's first line: the 作者 field up to its last ')' (`id (nick)`).
function quotedBy(header, author) {
  const byline = header && header.byline;
  if (!byline) return author || '';
  const close = byline.lastIndexOf(')');
  return close >= 0 ? byline.slice(0, close + 1) : byline;
}

// The quote do_quote would insert, built from the rows easy reading holds.
//   mode 'quote': the body up to the signature separator, without quotes of
//                 quotes or empty lines (PTT's default answer)
//   mode 'all':   the header as the file stores it, then every row, comments
//                 included
//   mode 'none':  nothing
// author: the article's author id, used when the article has no header.
// Returns the lines to put into the text, the `※ 引述《…》之銘言：` line first;
// [] for 'none'. pmore shows a line longer than the screen on several rows, and
// each row is quoted as its own line.
export function buildQuote(rows, mode, author) {
  if (mode !== 'quote' && mode !== 'all') return [];
  const { header, body } = splitArticle(rows);
  const out = [POST_MARK + '引述《' + quotedBy(header, author) + '》之銘言：'];
  const quote = (line) => out.push((QUOTE_PREFIX + line).replace(/\s+$/, ''));
  if (mode === 'all') {
    if (header) {
      quote('作者: ' + header.byline + (header.board ? ' 看板: ' + header.board : ''));
      if (header.title !== undefined) quote('標題: ' + header.title);
      if (header.time !== undefined) quote('時間: ' + header.time);
      if (header.relay !== undefined) quote('轉信: ' + header.relay);
      quote('');
    }
    body.forEach(quote);
    return out;
  }
  for (const line of body) {
    if (line === SIGNATURE_SEPARATOR) break;
    if (!isGarbageLine(line)) quote(line);
  }
  return out;
}
