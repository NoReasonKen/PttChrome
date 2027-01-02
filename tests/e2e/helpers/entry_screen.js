// A board's entry screen (`b`, bbs.c#b_notes) as PTT shows it: text only, no bytes, no
// DOM. A still one is its first page alone (pmore.c, PMORE_AUTOEXIT_FIRSTPAGE), then
// pressanykey; the rows PTT's terminal has no room for are never sent.
//
//   lines      the file; a row longer than 80 columns is cut (pmore does not wrap here).
//              null: none, PTT says so at (4,20) and waits for a key
//   poll       an open poll the reader has not answered: its question replaces a still
//              screen before anything of it is sent, and comes after a movie
//              (poll.c#b_notes_poll)
//   movie      `lines` play by themselves: a footer of pmore's on the last row; q stops
//              them, and PTT waits for a key over the last frame
//   frames     the movie's next frames, each its lines: tick() draws the next one, and
//              after the last PTT waits for a key over it
//
//   const ptt = createEntryScreen({ lines, rows: 24 });
//   ptt.press('b')       from the list
//   ptt.screen()         { texts, cursor } now
//   ptt.fileRows()       the rows of the file it can show
//   ptt.left             PTT is on the list
//   ptt.tick()           the movie goes on
//   ptt.resize(rows)     the terminal's height changes
//   ptt.set({ … })       another file, a poll opened meanwhile, …
'use strict';

const COLS = 80;
const PAUSE = '▄'.repeat(15) + ' 請按任意鍵繼續 ' + '▄'.repeat(15);
const NONE = ' '.repeat(20) + '本看板尚無進板畫面。';
const PLAYING = ' >>> 動畫播放中... 可按 q, Ctrl-C 或其它任意鍵停止';
const QUESTION = '現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : ';

const isByte = code => code >= 0xf700 && code <= 0xf7ff; // phone_ptt.js's `encode`
const widthOf = ch => (ch.charCodeAt(0) > 0x7f && !isByte(ch.charCodeAt(0)) ? 2 : 1);
const colsOf = text => [...text].reduce((sum, ch) => sum + widthOf(ch), 0);

// The first 80 columns of a line that may hold colour sequences.
function cut(line) {
  let cols = 0;
  return line.replace(/\x1b\[[0-9;]*m|[\s\S]/gu, token => {
    if (token.length > 1 && token[0] === '\x1b') return token;
    cols += widthOf(token);
    return cols > COLS ? '' : token;
  });
}

function createEntryScreen({ rows = 24, ...file }) {
  let now = { lines: null, poll: false, movie: false, frames: [], ...file };
  let height = rows;
  let surface = 'left'; // 'left' | 'pause' | 'movie' | 'poll'
  let at = 0;           // the movie's frame

  const over = (content, last, x = COLS - 1) => ({
    texts: [...Array.from({ length: height - 1 }, (_, i) => content[i] || ''), last],
    cursor: { y: height - 1, x }
  });
  const screen = () => {
    if (surface === 'poll') {
      const texts = Array(height).fill('');
      texts[0] = '本看板正在進行以下投票：';
      texts[2] = '(1) 板規修訂意見調查';
      texts[height - 2] = QUESTION;
      return { texts, cursor: { y: height - 2, x: colsOf(QUESTION) } };
    }
    if (!now.lines) return over(['', '', '', '', NONE], PAUSE);
    const lines = (at ? now.frames[at - 1] : now.lines).map(cut);
    // pmore leaves the cursor at the left of a movie's footer.
    return surface === 'movie' ? over(lines, PLAYING, 0) : over(lines, PAUSE);
  };

  return {
    press(keys) {
      if (surface === 'left') {
        if (keys !== 'b') return;
        at = 0;
        surface = now.movie ? 'movie' : now.poll ? 'poll' : 'pause';
      } else if (keys === '\f') return;
      else if (surface === 'movie') surface = now.poll ? 'poll' : 'pause';
      // Only Ctrl-C, or Enter on the empty field, declines; the field takes the rest.
      else if (surface === 'poll') surface = keys === '\x03' || keys === '\r' ? 'left' : 'poll';
      else surface = 'left';
    },
    screen,
    // The rows of the file PTT's terminal has room for.
    fileRows: () => (now.lines || []).slice(0, height - 1).map(cut),
    get left() { return surface === 'left'; },
    tick() {
      if (surface !== 'movie') return;
      if (at < now.frames.length) at++;
      else surface = 'pause';
    },
    resize(next) { height = next; },
    set(change) { now = { ...now, ...change }; }
  };
}

// `window.__createEntryScreen` in the page.
async function installEntryScreen(page) {
  const source = require('node:fs').readFileSync(__filename, 'utf8');
  await page.evaluate(src => {
    const module = { exports: {} };
    new Function('module', 'exports', 'require', '__filename', src)(module, module.exports, () => ({}), '');
    window.__createEntryScreen = module.exports.createEntryScreen;
  }, source);
}

module.exports = { createEntryScreen, installEntryScreen };
