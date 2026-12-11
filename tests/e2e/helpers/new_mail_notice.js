// PTT's 你有新信件 notice on the title row, added to recorded frames.
//
// While the user has unread mail, pttbbs's showtitle (mbbsd/menu.c, through
// vtuikit.c#vs_header) draws the title's middle as "    你有新信件    " (18
// cells) in ESC[5;41m (red background, blink) inside the title bar's colour,
// on every title row: the main menu, board lists, article lists and the
// mailbox. The middle is centred, or starts right after the left 【…】 part
// when that part is longer (a board's long 板主 list); the right part
// (看板《NAME》) stays when it still fits. See the upstream bytes in
// tests/unit/fixtures/ptt_src_screens/main_menu_newmail.json.
//
// `withNewMailNotice(recv, cols)` takes one frame as PTT sent it (latin1, Big5
// text) and returns it with the notice drawn into the title row it paints,
// inside the same synchronized update, so the app evaluates the frame with the
// notice already there. A frame that paints no title row (an article, a pause
// screen, a page turn that leaves row 0 alone) is returned unchanged. It reads
// only the bytes, so a frame recorded on the phone works the same as a
// cassette's.

// "你有新信件" in Big5, as latin1.
const NOTICE = '    ' + '\xa7A\xa6\xb3\xb7s\xabH\xa5\xf3' + '    ';
const NOTICE_SGR = '\x1b[5;41m';
// 】 in Big5.
const CLOSE = '\xa1\x6a';
// 看板《 / 系列《 / 文摘《: the right part starts two Big5 characters before 《.
const RIGHT_OPEN = '\xa1\x6d';
const SYNC_END = '\x1b[?2026l';
// showtitle's TITLE_COLOR: bold white on a coloured background.
const TITLE_SGR_RE = /^(?:0;)?1;37;4[1-7]$/;

const TOKEN_RE = /\x1b\[([?\d;]*)([@-~])|\x1b[^[]|[\r\n]|[^\x1b\r\n]+/g;

// The last run of text the frame writes into row 0: where it starts, its
// text, and the first colour it is written in. Also the colour in effect at
// `insertAt` (SGRs since the last reset), to restore after the notice.
function scanFrame(frame, insertAt) {
  let row = null;
  let col = null;
  let cur = null;
  let title = null;
  let sgr = [];
  let atInsert = null;
  for (const m of frame.matchAll(TOKEN_RE)) {
    if (atInsert === null && m.index >= insertAt) atInsert = sgr.slice();
    const [token, params, final] = m;
    if (final === 'H' || final === 'f') {
      const [r, c] = (params || '').split(';');
      row = (parseInt(r, 10) || 1) - 1;
      col = (parseInt(c, 10) || 1) - 1;
      cur = row === 0 ? { start: col, text: '', sgr: null } : null;
    } else if (final === 'm') {
      if (!params || /^0?(;|$)/.test(params)) sgr = [];
      sgr.push(token);
      if (cur && cur.sgr === null && !cur.text) cur.sgr = params.replace(/^0;/, '');
    } else if (token === '\r') {
      col = 0;
    } else if (token === '\n') {
      if (row !== null) row++;
      cur = null;
    } else if (token.charAt(0) !== '\x1b') {
      if (row === 0 && cur) {
        cur.text += token;
        title = cur;
      }
      if (col !== null) col += token.length;
    }
  }
  if (atInsert === null) atInsert = sgr.slice();
  return { title, restore: '\x1b[m' + atInsert.map(s => s.replace(/^\x1b\[m$/, '')).join('') };
}

function withNewMailNotice(frame, cols = 80) {
  const close = frame.lastIndexOf(SYNC_END);
  const insertAt = close < 0 ? frame.length : close;
  const { title, restore } = scanFrame(frame, insertAt);
  if (!title || !title.sgr || !TITLE_SGR_RE.test(title.sgr)) return frame;
  const leftEnd = title.text.indexOf(CLOSE);
  if (leftEnd < 0) return frame;
  const titleSgr = '\x1b[0;' + title.sgr + 'm';
  // Cells on the row: Big5 is two bytes per two-cell character.
  const rowEnd = title.start + title.text.length;
  const mid = Math.max(Math.floor((cols - 1 - NOTICE.length) / 2), title.start + leftEnd + CLOSE.length);
  const open = title.text.indexOf(RIGHT_OPEN);
  let right = open >= 4 ? title.text.slice(open - 4) : '';
  if (mid + NOTICE.length + right.length > rowEnd) right = '';
  const pad = ' '.repeat(Math.max(0, rowEnd - mid - NOTICE.length - right.length));
  const notice = '\x1b7' + `\x1b[1;${mid + 1}H` + titleSgr + NOTICE_SGR + NOTICE + titleSgr + pad + right +
    restore + '\x1b8';
  return frame.slice(0, insertAt) + notice + frame.slice(insertAt);
}

// A cassette whose frames from step `from` on carry the notice: the mail
// arrived just before that step's answer.
function cassetteWithNewMail(cassette, { from = 0 } = {}) {
  const cols = cassette.cols || 80;
  const patch = recv => Buffer.from(withNewMailNotice(Buffer.from(recv, 'base64').toString('latin1'), cols), 'latin1').toString('base64');
  return { ...cassette, steps: cassette.steps.map((step, i) => i < from || !step.recv ? step : { ...step, recv: patch(step.recv) }) };
}

module.exports = { NOTICE, withNewMailNotice, cassetteWithNewMail };
