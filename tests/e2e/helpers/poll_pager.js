// A board's poll results (`R`) as PTT shows them: the report's lines (util/pollreport.c)
// read in the pager, whose paging is pmore_sim.js. Text only: no bytes, no DOM.
//
// Added to the sim (mbbsd/pmore.c, mbbsd/poll.c):
//   ← q          leave
//   space →      leave at 100%, else a page down
//   \f           the same screen again
//   a long line  wraps after column 79, with a `\` in column 80
//   no file      PTT's sentence in a banner over the list; any key leaves
//   a movie      pmore asks whether to play it before the first page; `n` reads on
//
//   const pager = createPollPager({ lines: pollReport(polls), rows: 24 });
//   pager.press('R')     from the list: asks for the results
//   pager.screen()       { texts, cursor } now; a list once left
//   pager.press(keys)    null (PTT sends nothing) or { frames }
//   pager.left           PTT is on the list, its banner gone
//   pager.resize(rows)   the terminal's height changes
//   pager.prepend(lines) a poll closed meanwhile is written on top
//   pager.allRows()      the whole file as display rows
//   pager.stats.keys     every key sequence pressed
'use strict';

const { createPmoreSim } = require('./pmore_sim.js');

const SEPARATOR = '─'.repeat(39);
const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';
const PAGE_DOWN = '\x1b[6~';
const COLS = 80;
const EMPTY = '目前沒有任何投票的結果。';
const QUESTION = ' ★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]';

const widthOf = ch => (ch.charCodeAt(0) > 0x7f ? 2 : 1);
const colsOf = text => [...text].reduce((sum, ch) => sum + widthOf(ch), 0);
// printf's %-Ns over Big5 bytes pads by columns.
const padCols = (text, cols) => text + ' '.repeat(Math.max(0, cols - colsOf(text)));
const percent = (n, of) => (of > 0 ? (n * 100) / of : 0).toFixed(2).padStart(6);

// keep_results / write_report: every closed poll, the newest first as given.
// poll = { title, closed, body: [], voters, maxChoices, options: [{ text, votes }],
//          comments: [{ id, text }], log: [] }
function pollReport(polls) {
  const lines = [];
  for (const poll of polls) {
    const total = poll.options.reduce((sum, option) => sum + option.votes, 0);
    lines.push(SEPARATOR, `◆ 投票名稱: ${poll.title}`, '');
    lines.push(SEPARATOR, `◆ 投票中止於: ${poll.closed}`, '', '', '◆ 票選題目描述:', '');
    lines.push(...(poll.body || []), '');
    lines.push(`◆投票結果:(共有 ${poll.voters} 人投票,每人最多可投 ${poll.maxChoices} 票)`);
    lines.push('    選    項                                   總票數  得票率  得票分布');
    for (const option of poll.options) {
      lines.push(`    ${padCols(option.text, 42)} ${String(option.votes).padStart(3)} 票 ` +
        `${percent(option.votes, poll.voters)}%  ${percent(option.votes, total)}%`);
    }
    lines.push(SEPARATOR, '◆ 使用者建議：', '');
    for (const comment of poll.comments || []) {
      lines.push(`\x1b[36m○使用者\x1b[1;36m ${comment.id} \x1b[;36m的建議：\x1b[m`, `  ${comment.text}`, '');
    }
    lines.push(SEPARATOR, `◆ 總票數 = ${total} 票`, '');
    if (poll.log && poll.log.length) lines.push(SEPARATOR, '◆ 投票紀錄 (僅供參考) ：', '', ...poll.log);
  }
  return lines;
}

// The display rows of one file line in wrap mode (pmore.c, MFDISP_WRAP_INDICATOR).
function wrapLine(line) {
  const text = line.replace(/\x1b\[[0-9;]*m/g, '');
  const out = [];
  let row = '';
  let cols = 0;
  for (const ch of text) {
    if (cols + widthOf(ch) > COLS - 1 && colsOf(text) > COLS) {
      out.push(row + ' '.repeat(COLS - 1 - cols) + '\\');
      row = '';
      cols = 0;
    }
    row += ch;
    cols += widthOf(ch);
  }
  out.push(row);
  return out;
}

function createPollPager({ lines, rows = 24, empty = false, question = false }) {
  let file = lines;
  let height = rows;
  let sim = null;
  let segments = [];
  let surface = 'left'; // 'left' | 'notice' | 'question' | 'pager'
  const stats = { keys: [] };

  const build = top => {
    segments = file.map(wrapLine);
    const wraps = {};
    segments.forEach((parts, i) => { if (parts.length > 1) wraps[i + 1] = parts.length; });
    // The sim lays out tokens (`@line`, `@line (wrap k)`); render() puts the text back.
    sim = createPmoreSim({ total: file.length, wraps, rows: height, lineText: n => `@${n}` });
    sim.top = top;
  };
  const render = frame => ({
    texts: frame.texts.map(text => {
      const token = /^@(\d+)(?: \(wrap (\d+)\))?$/.exec(text);
      return token ? segments[token[1] - 1][token[2] ? token[2] - 1 : 0] : text;
    }),
    cursor: frame.cursor
  });
  const banner = (content, bar) => {
    const texts = Array.from({ length: height - 1 }, (_, i) => content[i] || '');
    return { texts: texts.concat([bar]), cursor: { y: height - 1, x: COLS - 1 } };
  };
  const list = () => ({
    texts: Array.from({ length: height }, (_, i) =>
      i === 0 ? '【板主：test】                看板《Test》' : i === height - 1 ? ' 文章列表 ' : ''),
    cursor: { y: 3, x: 1 }
  });

  const screen = () => {
    if (surface === 'left') return list();
    if (surface === 'notice') return banner(list().texts, padCols(` ◆ ${EMPTY}`, 63) + ' [按任意鍵繼續] ');
    if (surface === 'question') return banner(render(sim.screen()).texts, QUESTION);
    return render(sim.screen());
  };
  const answer = () => ({ frames: [screen()] });
  const leave = () => {
    surface = 'left';
    return answer();
  };

  function press(keys) {
    stats.keys.push(keys);
    if (surface === 'left') {
      if (keys !== 'R') throw new Error('poll_pager: unsupported keys on the list ' + JSON.stringify(keys));
      if (empty) {
        surface = 'notice';
      } else {
        build(1);
        surface = question ? 'question' : 'pager';
      }
      return answer();
    }
    if (keys === '\f') return answer();
    if (surface === 'notice') return leave();
    if (surface === 'question') {
      if (keys !== 'n') throw new Error('poll_pager: the movie would play on ' + JSON.stringify(keys));
      surface = 'pager';
      return answer();
    }
    if (keys === LEFT || keys === 'q') return leave();
    if (keys === ' ' || keys === RIGHT) {
      if (sim.layout(sim.top).full) return leave();
      keys = PAGE_DOWN;
    }
    const response = sim.press(keys);
    return response && { frames: response.frames.map(render) };
  }

  return {
    press,
    screen,
    get left() { return surface === 'left'; },
    resize(next) {
      height = next;
      if (sim) build(sim.top);
    },
    prepend(more) {
      file = more.concat(file);
      if (sim) build(sim.top);
    },
    allRows: () => file.flatMap(wrapLine),
    stats
  };
}

// write_report's colours, on a row of the screen.
const colored = text => text.replace(/^(○使用者)( \S+ )(的建議：)$/, '\x1b[36m$1\x1b[1;36m$2\x1b[;36m$3');

// `window.__createPollPager` and `window.__pollColored` in the page.
async function installPollPager(page) {
  const fs = require('node:fs');
  const path = require('node:path');
  const sources = ['pmore_sim.js', 'poll_pager.js'].map(name => fs.readFileSync(path.join(__dirname, name), 'utf8'));
  await page.evaluate(([sim, pager]) => {
    const load = (src, required) => {
      const module = { exports: {} };
      new Function('module', 'exports', 'require', src)(module, module.exports, () => required);
      return module.exports;
    };
    const loaded = load(pager, load(sim));
    window.__createPollPager = loaded.createPollPager;
    window.__pollColored = loaded.colored;
  }, sources);
}

module.exports = { createPollPager, pollReport, colored, installPollPager };
