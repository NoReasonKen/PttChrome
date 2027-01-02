// A phone and a controlled PTT, for usage tests (tests/e2e/usage/README.md)
// and any mobile offline spec that walks everyday use: what the reader does
// (tap, swipe, fling, pull, Back) and what the reader sees, with a PTT that
// answers every key the way pttbbs does, after a network's latency: only what
// changed, and a screen clear for a Ctrl-L alone (helpers/ptt_answer.js).
//
// The controlled PTT holds one world, so a journey can go anywhere in it:
//
// - Board lists (board.c#choose_board, psb.c#psb_main): 原生我的最愛 with its
//   目錄 folders ('fav'), a class's 看板列表 with its group boards Σ
//   ('class'), the 分類看板 root ('classroot') and 即時熱門看板 ('hot', from
//   the class root's row 「--> 即時熱門看板 <--」 or as the list a test starts
//   on; reordered on each entry). A page is
//   the terminal's rows less four (less eight on the class root, whose rows
//   start under seven rows of art). Enter on a folder, a group or a class
//   root row opens another board list; Enter on a board opens its article
//   list (its entry note first, a pause screen, when it has one); ← goes back
//   one level. `c` switches the number column to article totals (總數), `/`
//   asks for a keyword, which 熱門看板 refuses with a message (board.c:
//   熱門看板模式下不支援); 熱門看板 reorders by readers online, so its order
//   may differ each time PTT draws it after a Back.
// - Article lists (read.c, bbs.c): every board has its own list (`boards`,
//   or `boardSize` articles), PTT's cursor kept per board. A page is the
//   terminal's rows less four; `t` tags and moves down, `v` then `w` marks
//   read up to the cursor, `Q` shows the article's info box, Ctrl-Q its
//   author, `s` asks for a board name (bbs.c#do_select: the main menu's
//   prompt over the list's first two rows) and `<board>` Enter there, or
//   `s<board>` Enter in one send, reloads the list where the cursor is (the
//   refresh, screen_refresh.js); Enter opens the article, ← goes back to the
//   board list it was entered from.
//   `.movies` lists the articles pmore takes for a text movie ([id]): opening
//   one draws its first page with the question 要開始播放嗎？ [Y/n] in place
//   of the status row (pmore.c, `state.movie` 'asking'); any key but n, ↑, ←
//   or q starts playing ('playing'), as `p` does in the article after it,
//   and a key stops it.
// - Title search (read.c#select_read, `/`): the prompt 搜尋標題: on the last
//   row, then the results, the articles whose title holds the words
//   (MODE_SELECT: the title row says 系列《board》, the rows are numbered
//   1, 2, … in their own order, the cursor on the last). ← on the results
//   goes back to the full list, the cursor on the same article;
//   `s<board>` Enter, from the list or an article, also leaves them for the
//   full list. `#<AID>` Enter (read.c#select_by_aid) moves the full list's
//   cursor to that article; the results refuse it with a box, as does the
//   full list for a code it does not have.
// - Articles: one page each; ← goes back to the list they were opened from
//   (the results stay), Q shows the article's info box. `boards[name]
//   .comments` gives an article comment rows: { [id]: [text] }, where
//   {aid:N} stands for `#<AID of article N> (<board>)`, {aid:N@Other} for one of the
//   board Other.
//   `.long` makes an article of several pages, { [id]: lines }: PgDn and PgUp
//   overlap by a line, End, Home and `:N` Enter go to a line, and a key that
//   moves nothing gets no answer (pmore.c; helpers/pmore_sim.js holds the rules,
//   here without wrapped lines and with a goto drawn once). Its
//   line n says `Line n of article <id>`.
//   `[`, `]` and `=` in an article, or on the list, go to the article of its
//   thread (titles that differ by 「Re: 」 alone; `boards[name].titles`, { [id]:
//   title }), `b` and `f` in an article to the row above or below
//   (helpers/article_moves.js): `]` and `f` with none go back to the list, the
//   others read the same article again. `S` on the list narrows it to the
//   thread, as a title search.
//   `.headerTitles` gives an article a header title that differs from its
//   list title, { [id]: title } (bbs.c#edit_title, `T`, changes only the
//   list's).
// - A board's poll results (`R` on its article list, bbs.c#bbs_cmd_poll_results):
//   `boards[name].pollResults`, the lines of the file (helpers/poll_pager.js,
//   whose pager answers the keys), `{aid:N}` standing for the bare code of the
//   board's article N and `{aid:N@Other}` for `#<AID of N on Other> (Other)`; a board without
//   has no results. `state.pollPager` is the pager open.
// - A board's entry screen asked for with `b` (bbs.c#b_notes):
//   `boards[name].entryScreen`, the lines of a still one, null for a board without
//   (helpers/entry_screen.js), codes written as in `pollResults`, or { lines, … } with
//   the fields of that file. `setEntryScreen` changes it; `entryScreenGoesOn` draws the
//   next frame of a movie. A board that sets none does not answer `b`.
// - Ctrl-Z m on an article list opens the mail list too (menu.c#ZA_Select).
// - The main menu (menu.c#domenu, `home`): what the home dashboard sits on.
//   Ctrl-Z f opens 原生我的最愛 (menu.c#ZA_Select), q or ← there goes back to
//   the menu; Ctrl-Z m the mail list and Ctrl-Z u the online users, each one
//   short page whose rows only move the cursor (helpers/mail_box.js and
//   helpers/user_list.js hold the full ones; `Q` and an ID show a user's
//   query screen on the online users), and Ctrl-Z c the class root of
//   `lists`' class rows; ← goes back from each; `s` asks for a board name
//   (bbs.c#do_select's prompt on row 2, completing it the way name.c does: Space lists the boards it could be),
//   Enter there, or `s<board>` Enter in one send, enters the board, and ← on
//   its article list comes back to the menu. Enter or → runs the item under
//   the cursor (menu_cmd_enter; `menuRuns` keeps their letters), whatever
//   digits came before it; an item's letter moves the cursor to it, ← or q to
//   (G)oodbye (default_exit). Ctrl-Z and `s` leave the cursor where it was.
// - A board with a running poll (`polls`, or several polls in `pollSets`):
//   entering it shows PTT's poll question (poll.c#b_notes_poll, after
//   bbs.c#Read's notes; after a long note's pager with `pollNotes`) instead
//   of the pause screen, once per board entered in a row (bnote_lastbid) and
//   while a poll is neither voted in nor skipped. Ctrl-Y clears its field;
//   Enter, n or Ctrl-C (晚點再說) and s (不要再問, marking every open poll
//   [不再詢問]) go on to the article list; y, or a poll's number when there
//   are several, votes (poll.c#poll_svc_vote_one): a banner instead when
//   `voteErrors` names the board or the poll is voted in, otherwise the
//   notice of what the vote records and makes public (poll_logconf_print's
//   vmsg 詳閱完畢後請按任意鍵繼續, any key goes on), the poll's text in the
//   pager (← leaves it), with `voteCaptcha` on that board the code check
//   (captcha.c#remote_captcha: 請輸入驗證碼 on row 5, `VOTE_CODE` passes,
//   three wrong codes end the vote with a vmsg), the ballot (A/B choose, 1 casts,
//   0 cancels: 記得再來投喔!! and a pause), the comment question (y opens the
//   editor: Enter starts a line, Ctrl-X asks to send, y sends), then 已完成投票！
//   and a pause, then the article list. `pttPolls` reads the answers, the
//   keys the question took (each control key, escape sequence or character) and
//   votes PTT took. `b` (進板畫面) on such a board's article list asks the
//   question again (bbs.c#b_notes).
//
// - `h` on the main menu, a board list or an article list opens PTT's help screen
//   (psb.c#cmd_show_help_layers_inner): the rows of `helpers/help_menu.js`,
//   the terminal's rows less three a page; PgDn and PgUp turn the page, q or
//   ← goes back to the list, whose cursor did not move.
//
// Everything is invented: names, notes, totals, authors, titles.
// Nothing here reads the app's internal state to decide what the reader sees;
// app state is read only to wait until PTT and the app are quiet.
const { expect } = require('@playwright/test');
const ptt = require('./ptt');
const { bootOffline, waitConnected } = require('./replay');
const { touchDrag, cdp, nextFrames } = require('./real_input');
const { installPaintedFrameProbe, waitRectStable } = require('./layout');
const { installPttAnswer } = require('./ptt_answer');
const { MAIN_MENU, ART, FIRST_ITEM_ROW } = require('./main_menu');
const { installPollPager } = require('./poll_pager');
const { installEntryScreen } = require('./entry_screen');
const { installArticleMoves } = require('./article_moves');
const { ITEMS: HELP_ITEMS } = require('./help_menu');

// The owner's phone: CSS viewport 411×840 at device pixel ratio 2.625 (the
// Pixel 7 emulation gives the ratio and touch). About 52 terminal rows, so
// the controlled PTT sizes its pages from `app.buf.rows`.
const PHONE = { width: 411, height: 840 };
const MAIN = '.main:not([data-stack-layer])';
const VIEW = `${MAIN} .listBodyView`;
const BOARD_LAYER = '[data-stack-layer="boardList"]:not([data-stack-parked])';
const ANY_LAYER = '[data-stack-layer]:not([data-stack-parked])';
// The page on top, whichever it is when it is read: a layer gives way to the
// real page at any moment, so a test that first asks which one shows and then
// reads it can wait for a layer that is gone. topRow takes the layer first.
const ON_TOP = `${MAIN}, ${ANY_LAYER}`;

// A spec in a project with another viewport (offline-mobile's 412×390) gets
// the phone's; the usage project already starts at it.
async function usePhone(page) {
  const size = page.viewportSize();
  if (!size || size.width !== PHONE.width || size.height !== PHONE.height) await page.setViewportSize(PHONE);
}

// ---- The controlled PTT ------------------------------------------------------

// Runs in the page. See bootPhonePtt for the options.
function pttModel(opts) {
  const app = window.__app;
  const encode = text => [...text].map(ch => {
    const c = ch.charCodeAt(0);
    // A byte by itself: half of a character of two colours (helpers/recorded_drawings.js).
    if (c >= 0xf700 && c <= 0xf7ff) return String.fromCharCode(c - 0xf700);
    return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
  }).join('');
  const width = s => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
  // Big5 bytes as typed (one character per byte) back to text.
  const decode = bytes => {
    let text = '';
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes.charCodeAt(i);
      if (c < 0x80 || i + 1 === bytes.length) { text += bytes[i]; continue; }
      const pos = c << 8 | bytes.charCodeAt(++i);
      text += String.fromCharCode(window.lib.b2uArray[2 * pos] << 8 | window.lib.b2uArray[2 * pos + 1]);
    }
    return text;
  };
  const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));
  const at = (row, col) => '\x1b[' + row + ';' + (col || 1) + 'H';
  const REV = '\x1b[7m';
  // menu.c#redraw_title with new mail: in the middle of every title row.
  const NEW_MAIL = '    你有新信件    ';
  const OFF = '\x1b[0m';
  const rowsNow = () => app.buf.rows;

  // ---- board lists
  const FOOTER = {
    fav: '  選擇看板    (a)增加看板 (s)進入已知板名 (y)列出全部 (v/V)已讀/未讀',
    class: ' 看板列表  (m)加入最愛 (v)已讀/未讀 (t)標記                 (←)回上層 (h)說明'
  };
  const HINTS = {
    fav: '[←][q]回上層 [→][r]閱讀 [↑↓]選擇 [PgUp][PgDn]翻頁 [c]新文章 [/]搜尋 [h]求助',
    class: '[y]只列最愛 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁'
  };
  const total = name => 100 + [...name].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 9000, 7);
  const boardPage = list => (list.kind === 'classroot' ? rowsNow() - 8 : rowsNow() - 4);
  const opensList = row => /^(目錄|Σ):/.test(row);
  const boardRow = (list, name, num, selected) => {
    const shownNum = list.counts ? (name === '------' || opensList(name) ? '' : String(total(name))) : String(num);
    // `%7d%c%s`: the number, the hidden-board mark, then the unread mark ˇ
    // (two cells) when the board's newest article is unread
    // (board.c#brdlist_renderer); a board never opened has every article unread.
    const isBoard = name !== '------' && !opensList(name);
    const unread = isBoard && (!boards[name] || ['+', 'M'].includes(boards[name].articles.at(-1)?.mark));
    const head = shownNum.padStart(7, ' ') + ' ' + (unread ? 'ˇ' : '  ');
    const body = name === '------' ? '-'.repeat(12) + '      ' + '-'.repeat(42)
      : name.startsWith('目錄:') ? 'MyFavFolder  目錄 □' + name.slice(3)
      : name.startsWith('Σ:') ? name.slice(2).padEnd(13, ' ') + '他站 Σ' + pad('群組看板', 34) + '    someone'
      : name.padEnd(13, ' ') + '綜合 ◎' + pad('測試用看板', 34) + 'HOT someone';
    return (selected ? '>' + head.slice(1) : head) + body;
  };
  const boardListFrame = list => {
    const PAGE = boardPage(list);
    const first = Math.floor((list.cursor - 1) / PAGE) * PAGE;
    let d = '\x1b[H\x1b[2J';
    if (list.kind === 'classroot') {
      // board.c#choose_board IN_CLASSROOT: seven header rows of art, then
      // `"          %s%s"` with `%7d%c%s`, a 40-cell description and the BMs.
      d += at(1) + REV + pad('【分類看板】                     批踢踢實業坊', 80) + OFF;
      d += at(4) + '     ︿︿︿︿︿︿︿︿                               ║ ◣◢███▼▼▼║';
      list.rows.slice(first, first + PAGE).forEach((desc, i) => {
        const n = first + i + 1;
        const num = String(n).padStart(7, ' ') + '   ';
        d += at(8 + i) + ' '.repeat(10) + (n === list.cursor ? '>' + num.slice(1) : num) + pad(desc.replace(' ', '     '), 40) + 'bm' + desc.slice(6, 8);
      });
      d += at(rowsNow()) + REV + pad(' 分類看板  (m)加入最愛 (v)已讀/未讀 (t)標記 (y)只列最愛     (←)回上層 (h)說明', 79) + OFF;
      return d + at(7 + list.cursor - first, 11);
    }
    const kind = list.kind === 'fav' ? 'fav' : 'class';
    d += at(1) + REV + pad('【看板列表】' + (opts.home?.newMail ? NEW_MAIL : ' '.repeat(21)) + '批踢踢實業坊', 80) + OFF;
    d += at(2) + HINTS[kind];
    d += at(3) + REV + pad('   ' + (list.counts ? '總數' : '編號') + '   看  板       類別   中   文   敘   述               人氣 板   主', 80) + OFF;
    list.rows.slice(first, first + PAGE).forEach((name, i) => {
      const num = first + i + 1;
      d += at(4 + i) + boardRow(list, name, num, num === list.cursor);
    });
    d += at(rowsNow()) + REV + pad(FOOTER[kind], 79) + OFF;
    return d + at(4 + list.cursor - first - 1);
  };

  // ---- article lists and articles
  const AUTHORS = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'];
  const AIDC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
  const boards = {};
  const boardOf = name => {
    if (boards[name]) return boards[name];
    const { size: count, pages, kept } = opts.boards?.[name] || {};
    const size = pages != null ? pages * articlePage() : count ?? opts.boardSize;
    const board = { name, articles: [], cursor: 1, nextId: 1, words: [], comments: opts.boards?.[name]?.comments || {},
      headerTitles: opts.boards?.[name]?.headerTitles || {}, long: opts.boards?.[name]?.long || {}, movies: opts.boards?.[name]?.movies || [] };
    board.make = () => {
      const n = board.nextId++;
      return { id: n, author: AUTHORS[n % AUTHORS.length], title: opts.boards?.[name]?.titles?.[n] ?? `[閒聊] ${name} topic ${n}`, date: `${1 + (n % 12)}/${String(1 + (n % 28)).padStart(2, '0')}`, mark: '+' };
    };
    for (let i = 0; i < size; i++) board.articles.push(board.make());
    // ★ rows (置底文, bbs.c#readdoent): listed after the newest article, with
    // no number.
    board.pinned = (opts.boards?.[name]?.pinned || []).map(title => ({ ...board.make(), title, pinned: true }));
    // Where PTT puts the cursor on entry (read.c#i_read, NEWDIRECT): the last
    // numbered article, or the place it kept for the board (getkeep), which
    // can be a ★ row.
    board.entryCursor = () => Math.max(1, board.articles.length + (kept ?? 0));
    board.cursor = board.entryCursor();
    boards[name] = board;
    return board;
  };
  const stamp = (board, a) => 1790000000 + a.id * 3600 + [...board.name].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  const aidOf = (board, a) => {
    let aidu = stamp(board, a) * 4096 + a.id, out = '';
    for (let i = 0; i < 8; i++, aidu = Math.floor(aidu / 64)) out = AIDC[aidu % 64] + out;
    return out;
  };
  const urlLine = (board, a) => `※ 文章網址: https://www.ptt.cc/bbs/${board.name}/M.${stamp(board, a)}.A.${a.id.toString(16).toUpperCase().padStart(3, '0')}.html`;
  const articlePage = () => rowsNow() - 4;
  // The list PTT shows of `board`: its title search's results, or every
  // article. `board.cursor` is a place on it.
  const searching = board => board.words.length > 0;
  const listOf = board => (searching(board)
    ? board.articles.filter(a => board.words.every(w => a.title.toLowerCase().includes(w))) : [...board.articles, ...board.pinned]);
  // Leave the results for the full list, the cursor on `article`.
  const leaveSearch = (board, article) => {
    board.words = [];
    if (article) board.cursor = board.articles.indexOf(article) + 1;
  };
  const commentRow = (board, text) => text.replace(/\{aid:(\d+)(?:@(\w+))?\}/g, (m, n, other) => {
    const of = other ? boardOf(other) : board;
    return `#${aidOf(of, of.articles[n - 1])} (${of.name})`;
  })
    .padEnd(60) + ' 01/05 10:30';
  const READ = { '+': ' ', '~': ' ', M: 'm' };
  const listRow = (a, num, selected) => {
    const text = `${a.pinned ? '    ★ ' : String(num).padStart(7)} ${a.tagged ? 'D' : a.mark}${'  '}${a.date.padStart(5)} ${a.author.padEnd(13)}${a.title.startsWith('Re: ') ? 'R: ' + a.title.slice(4) : '□ ' + a.title}`;
    return selected ? '>' + text.slice(1) : text;
  };
  const screen = (rows, cursorAt, inverse) => {
    let data = '\x1b[2J';
    for (const [index, text] of Object.entries(rows)) {
      const encoded = encode(text);
      data += `\x1b[${Number(index) + 1};1H${inverse.includes(Number(index)) ? '\x1b[7m' + encoded.padEnd(80) : encoded}\x1b[0m`;
    }
    return data + `\x1b[${cursorAt[0]};${cursorAt[1]}H`;
  };
  // pmore.c PMORE_MSG_MOVIE_DETECTED and mf_moviePromptPlaying.
  const MOVIE_QUESTION = ' ★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]';
  const MOVIE_PLAYING = ' >>> 動畫播放中... 可按 q, Ctrl-C 或其它任意鍵停止';
  // The pager over an article of `.long`: a page is the terminal's rows less the
  // status row, and `state.articleTop` the line it starts at.
  const longLines = () => state.board.long[state.open.id];
  const longEnd = () => Math.max(1, longLines() - rowsNow() + 2);
  const pageLong = token => {
    const goto = /^:(\d+)\r$/.exec(token);
    const top = goto ? Math.max(1, Number(goto[1]))
      : token === '\x1b[6~' ? state.articleTop + rowsNow() - 2
      : token === '\x1b[5~' ? Math.max(1, state.articleTop - rowsNow() + 2)
      : token === '\x1b[4~' ? longEnd()
      : token === '\x1b[1~' ? 1 : state.articleTop;
    state.articleTop = Math.min(top, longEnd());
  };
  // Q: the post's info box over the page (bbs.c view_postinfo).
  const infoBox = rows => {
    const { board, open: a } = state;
    rows[12] = `│ 文章代碼(AID): #${aidOf(board, a)} (${board.name}) [ptt.cc] ${a.title}`;
    rows[13] = '│ ' + urlLine(board, a).slice(2);
    rows[rowsNow() - 1] = '                    請按任意鍵繼續';
  };
  const longFrame = () => {
    const { board, open: a, articleTop } = state;
    const BODY = rowsNow() - 1;
    const total = longLines();
    const last = Math.min(total, articleTop + BODY - 1);
    const head = {
      1: `作者  ${a.author} (${a.author}) 看板 ${board.name}`,
      2: `標題  ${board.headerTitles[a.id] ?? a.title}`,
      3: '時間  Mon Jan  5 10:00:00 2026',
      5: `Body of article ${a.id} by ${a.author}.`
    };
    const rows = {};
    for (let n = articleTop; n <= last; n++) rows[n - articleTop] = head[n] ?? (n > 5 ? `Line ${n} of article ${a.id}` : '');
    const pages = Math.ceil(total / (BODY - 1));
    rows[BODY] = `  瀏覽 第 ${Math.min(pages, Math.ceil(last / (BODY - 1)))}/${pages} 頁 (${String(Math.floor(last * 100 / total)).padStart(3)}%)  目前顯示: 第 ${String(articleTop).padStart(2, '0')}~${last} 行  (y)回應(h)說明(←)離開 `;
    if (state.info) infoBox(rows);
    return screen(rows, [rowsNow(), state.info ? 1 : 80], []);
  };
  const articleListFrame = () => {
    const board = state.board;
    const BODY = rowsNow() - 1;
    if (state.surface === 'article' && longLines()) return longFrame();
    if (state.surface === 'article') {
      const a = state.open;
      const rows = {
        0: `作者  ${a.author} (${a.author}) 看板 ${board.name}`,
        1: `標題  ${board.headerTitles[a.id] ?? a.title}`,
        2: '時間  Mon Jan  5 10:00:00 2026',
        4: `Body of article ${a.id} by ${a.author}.`,
        6: urlLine(board, a),
        ...Object.fromEntries((board.comments[a.id] || []).map((text, i) => [8 + i, commentRow(board, text)])),
        [BODY]: '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 '
      };
      if (state.info) infoBox(rows);
      if (state.movie === 'asking') rows[BODY] = '\x1b[1;33;44m' + pad(MOVIE_QUESTION, 79);
      if (state.movie === 'playing') {
        rows[4] = `Movie frame of article ${a.id}.`;
        rows[BODY] = MOVIE_PLAYING;
      }
      return screen(rows, [rowsNow(), state.info ? 1 : 80], []);
    }
    if (state.surface === 'pollResults') {
      const { texts, cursor } = state.pollPager.screen();
      // PTT's banner stands on the last row, over the list it is about to give back.
      if (!texts.at(-1).includes('任意鍵')) {
        return screen(texts.map(window.__pollColored), [cursor.y + 1, cursor.x + 1], [BODY]);
      }
    }
    if (state.surface === 'entryScreen') {
      const { texts, cursor } = state.entryScreen.screen();
      return screen(texts, [cursor.y + 1, cursor.x + 1], []);
    }
    if (state.surface === 'query') {
      const id = state.queryUser;
      return screen({
        0: `【板主：test】看板《${board.name}》`,
        1: '《ＩＤ暱稱》' + id + ' (' + id + ' 的暱稱)' + ' '.repeat(10) + '《經濟狀況》清寒',
        2: '《登入次數》12 次 (同天內只計一次)      《有效文章》3 篇 (退:0)',
        3: '《目前動態》不在站上                    《私人信箱》最近無新信件',
        4: '《上次上站》01/02/2026 03:04:05 Fri     《上次故鄉》某地',
        5: '《 五子棋 》    0 勝     0 敗     0 和  《象棋戰績》    0 勝     0 敗     0 和',
        7: '《個人名片》' + id + ' 目前沒有名片',
        [BODY]: '▄'.repeat(15) + ' 請按任意鍵繼續 ' + '▄'.repeat(15)
      }, [rowsNow(), 1], []);
    }
    const PAGE = articlePage();
    const articles = listOf(board);
    const first = Math.floor((board.cursor - 1) / PAGE) * PAGE + 1;
    const rows = {
      0: '【板主:test】  ' + (opts.home?.newMail ? NEW_MAIL : '[測試] 一般描述  ') + (searching(board) ? '系列《' : '看板《') + board.name + '》',
      1: '[←]離開 [→]閱讀 [^P]發表文章 [b]備忘錄',
      2: '  編號    日 期 作  者       文  章  標  題',
      [BODY]: (searching(board) ? ' 系列文章 ' : ' 文章列表 ') + ' (y)回應 (X)推文 (←)離開 (h)說明'
    };
    for (let i = 0; i < PAGE && first + i <= articles.length; i++)
      rows[3 + i] = listRow(articles[first + i - 1], first + i, first + i === board.cursor);
    let cursorAt = [4 + board.cursor - first, 1];
    if (state.surface === 'listInfo') {
      const a = articles[board.cursor - 1];
      const line = 3 + board.cursor - first;
      const area = line + 6 > BODY ? line - 6 : line + 1;
      rows[area] = '┌' + '─'.repeat(37) + '┐';
      rows[area + 1] = `│ 文章代碼(AID): #${aidOf(board, a)} (${board.name}) [ptt.cc] ${a.title}`;
      rows[area + 2] = '│ ' + urlLine(board, a).slice(2);
      rows[area + 3] = '│ 這一篇文章值 0 Ptt幣';
      rows[area + 4] = '└' + '─'.repeat(24) + ' [再按 Q 切換價格列表]  ─┘';
      rows[BODY] = '                    請按任意鍵繼續';
      cursorAt = [rowsNow(), 1];
    }
    if (state.surface === 'markReadPrompt') {
      rows[BODY - 1] = '設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] ' + state.typed;
      cursorAt = [BODY, 52 + state.typed.length];
    }
    if (state.surface === 'searchPrompt') {
      rows[BODY] = '搜尋標題: ' + state.typed;
      cursorAt = [rowsNow(), 11 + state.typed.length];
    }
    if (state.surface === 'pollResults') {
      rows[BODY] = state.pollPager.screen().texts.at(-1);
      cursorAt = [rowsNow(), 80];
    }
    // A pressanykey box over the list (read.c#select_by_aid → vmsg).
    if (state.surface === 'listBox') {
      rows[BODY - 1] = state.box;
      rows[BODY] = '                    請按任意鍵繼續';
      cursorAt = [rowsNow(), 1];
    }
    return screen(rows, cursorAt, [0, 2]);
  };
  // The board's entry note (bbs.c#Read: more(notes) then pressanykey).
  const noteFrame = name => {
    let d = '\x1b[H\x1b[2J';
    d += at(3) + '          歡迎來到 ' + name + ' 看板';
    d += at(5) + '          板規請見精華區';
    d += at(rowsNow()) + ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄';
    return d + at(rowsNow(), 1);
  };
  // The board's poll question (poll.c#poll_list then b_notes_poll's getdata on
  // b_lines - 1, the row above the last; poll_choose's prompt for several).
  const POLL_PROMPT = '現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : ';
  const POLLS_PROMPT = '請輸入要投的項目，(s)不要再問，或是 [N]離開。 ';
  const POLL_MARK = { voted: ' [已投票]', skipped: ' [不再詢問]' };
  const pollFrame = name => {
    const set = pollsOf[name];
    const prompt = set.length > 1 ? POLLS_PROMPT : POLL_PROMPT;
    let d = '\x1b[H\x1b[2J';
    d += at(1) + '本看板正在進行以下投票：';
    set.forEach((p, i) => { d += at(3 + i) + `(${i + 1}) ${p.title}${POLL_MARK[p.status] || ''}`; });
    d += at(rowsNow() - 1) + prompt + state.typed;
    return d + at(rowsNow() - 1, width(prompt) + width(state.typed) + 1);
  };
  // A long note (pmore with PMORE_AUTO_EXIT): no footer, the cursor on the
  // blank last row.
  const notePagerFrame = name => {
    let d = '\x1b[H\x1b[2J';
    for (let r = 1; r < rowsNow(); r++) d += at(r) + `          ${name} 板規 第 ${r} 條`;
    return d + at(rowsNow(), 1);
  };
  // The vote's screens (poll.c#poll_svc_vote_one, #poll_select; vtuikit.c's
  // vans, vtextarea and pressanykey).
  const VOTE_OPTIONS = ['同意', '不同意'];
  const BALLOT_FIELD = '輸入您的選擇: ';
  const VOTE_CODE = 'code1234';
  const COMMENT_QUESTION = '您對這次投票有什麼寶貴的意見嗎？(y/N)[N]: ';
  const COMMENT_CONFIRM = '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ';
  const PAUSE = ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄';
  const ballotRows = () => {
    const v = state.voting;
    const rows = {
      0: '【投票箱】',
      1: '投票方式：確定好您的選擇後，輸入其代碼(A, B, C...)即可。',
      2: '此次投票你可以投 1 票。按 0 取消投票, 1 完成投票, > 下一頁, < 上一頁',
      3: '此次投票將結束於：12/31/2026 23:59:59 Thu ',
      [rowsNow() - 4]: BALLOT_FIELD + v.echo,
      [rowsNow() - 2]: `你還可以投 ${String(1 - v.chosen.length).padStart(2)} 票   [ 目前所在頁數  1 / 共  1 頁 (可輸入 '<' '>' 換頁) ]`
    };
    VOTE_OPTIONS.forEach((o, i) => {
      const c = String.fromCharCode(65 + i);
      rows[5 + i] = `${v.chosen.includes(c) ? '*' : ' '}${c}) ${o}`;
    });
    return rows;
  };
  const voteFrame = () => {
    const v = state.voting;
    const last = rowsNow() - 1;
    switch (state.surface) {
      case 'voteBanner':
        return screen({ 0: '本看板正在進行以下投票：', [last]: ' ◆ ' + v.message + ' '.repeat(20) + '[按任意鍵繼續]' }, [rowsNow(), 1], []);
      case 'voteNotice':
        return screen({
          10: ' 請詳細閱讀本次投票將記錄並公開之資訊，若不同意請取消投票。 ',
          11: ' 若您完成投票即代表您同意將您本次投票的以下資訊公開。 ',
          18: '     本次投票將 不會 記錄並公開您的 帳號 (ID)',
          19: '     本次投票將 不會 記錄並公開您的 IP 位址',
          20: '     本次投票將 不會 記錄並公開您的 投票的時間',
          21: '     本次投票將 不會 記錄並公開您的 投下的選項',
          [last]: ' ◆ 詳閱完畢後請按任意鍵繼續' + ' '.repeat(36) + '[按任意鍵繼續]  '
        }, [rowsNow(), 80], []);
      case 'voteCaptcha': {
        const rows = {
          0: '【取得驗證碼】', 2: '請先至以下連結取得認證碼:',
          3: 'https://www.ptt.cc/captcha?handle=TestHandle0000000000000000000000', 5: '請輸入驗證碼: ' + (v.code || '')
        };
        if (v.tries < 3) rows[6] = `驗證碼錯誤, 您還有 ${v.tries} 次機會.`;
        return screen(rows, [6, width('請輸入驗證碼: ' + (v.code || '')) + 1], []);
      }
      case 'voteBody':
        return screen({
          0: '投票主題：' + v.poll.title, 2: '請在投票箱選擇同意或不同意。',
          [last]: '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~03 行  (y)回應(X%)推文(h)說明(←)離開 '
        }, [rowsNow(), 80], []);
      case 'ballot':
        return screen(ballotRows(), [rowsNow() - 3, width(BALLOT_FIELD + v.echo) + 1], [0]);
      case 'voteCancelled':
        return screen({ ...ballotRows(), [rowsNow() - 4]: BALLOT_FIELD + '0記得再來投喔!!', [last]: PAUSE }, [rowsNow(), 1], [0]);
      case 'voteComment':
        return screen({ ...ballotRows(), [last]: COMMENT_QUESTION + v.typed }, [rowsNow(), width(COMMENT_QUESTION + v.typed) + 1], [0]);
      case 'voteEditor': case 'voteConfirm': {
        const lines = decode(v.comment).split('\n');
        const rows = { ...ballotRows(), [last - 4]: '請問您對這次投票有什麼寶貴的意見？(最多三行) (Enter換行, ^Y刪行, ^X送出)' };
        lines.forEach((t, i) => { rows[last - 3 + i] = '  ' + t; });
        if (state.surface === 'voteEditor') {
          rows[last] = ' 投票意見 ';
          return screen(rows, [rowsNow() - 3 + lines.length - 1, 3 + width(lines[lines.length - 1])], [0]);
        }
        rows[last] = COMMENT_CONFIRM + v.typed;
        return screen(rows, [rowsNow(), width(COMMENT_CONFIRM + v.typed) + 1], [0]);
      }
      default:
        return screen({ ...ballotRows(), [last - 1]: '已完成投票！', [last]: PAUSE }, [rowsNow(), 1], [0]);
    }
  };
  // The main menu (menu.c#domenu, as helpers/main_menu.js draws it): title,
  // the banner art, the items from FIRST_ITEM_ROW, the status bar.
  // MSG_SELECT_BOARD (include/common.h), drawn from row 1 by do_select.
  const BOARD_PROMPT = '請輸入看板名稱(按空白鍵自動搜尋): ';
  const menuFrame = () => {
    const menu = opts.home.menu;
    let d = '\x1b[H\x1b[2J';
    d += at(1) + REV + pad('【' + menu.title + '】' + (opts.home.newMail ? NEW_MAIL : ''), 80) + OFF;
    menu.art.forEach((t, i) => { d += at(i + 2) + t; });
    menu.items.forEach((t, i) => {
      d += at(menu.firstRow + i + 1) + ' '.repeat(20) + (i === state.menuCursor ? '>' : ' ') + ' ' + t;
    });
    d += at(rowsNow()) + REV + pad(menu.status, 79 - width(menu.right)) + menu.right + OFF;
    if (state.surface === 'boardPrompt') return d + boardPromptFrame();
    // mail.c#m_read on an empty mailbox: vmsg("您沒有來信") over the menu.
    if (state.surface === 'noMail')
      return d + at(rowsNow()) + '\x1b[K' + pad(' ◆ 您沒有來信', 64) + '[按任意鍵繼續] ' + at(rowsNow(), 80);
    return d + at(menu.firstRow + state.menuCursor + 1, 21);
  };
  // What a menu item opens, for the items this world has no page for.
  const menuItemFrame = () => '\x1b[H\x1b[2J' + at(1) + REV + pad('【' + state.menuItem.replace(/^\((\w)\)/, '$1') + '】', 80) + OFF +
    at(rowsNow()) + REV + pad(' (←)回到上層', 79) + OFF + at(3);
  // do_select's prompt, drawn over the first two rows of the screen it was
  // asked from (the main menu or an article list).
  const boardPromptFrame = () => {
    let d = at(1) + REV + '【 選擇看板 】' + OFF + '\x1b[K' + at(2) + BOARD_PROMPT + state.typed + '\x1b[K';
    if (state.listing) {
      // clrtobot under the prompt, printdash(COMPLETE_LIST_TITLE), then
      // ShowVector's columns. Rows are cleared one by one, as pfterm
      // sends them (its only ESC[J is followed by a cursor move).
      for (let r = 3; r <= rowsNow(); r++) d += at(r) + '\x1b[K';
      d += at(3) + '─'.repeat(15) + ' 相關資訊一覽表 ' + '─'.repeat(16);
      const per = rowsNow() - 4;
      state.listing.slice(0, per * 5).forEach((n, i) => { d += at(4 + (i % per), 1 + 16 * Math.floor(i / per)) + n; });
    }
    return d + at(2, width(BOARD_PROMPT) + state.typed.length + 1);
  };

  // The mail list and the online users Ctrl-Z m and u open from the main
  // menu: one short page each, laid out as helpers/mail_box.js and
  // helpers/user_list.js lay them out.
  const MAILS = [['alice', '10/28', '週末聚餐的時間'], ['bob', '10/30', '社團的會議記錄'], ['carol', '11/02', '借書的事情']];
  const USERS = ['user001', 'user002', 'user003', 'user004'];
  const pageRows = { mailList: MAILS.length, userList: USERS.length };
  const mailListFrame = () => {
    let d = '\x1b[H\x1b[2J';
    d += at(1) + REV + pad('【郵件選單】              批踢踢實業坊                看板《Test》', 80) + OFF;
    d += at(2) + '[←]離開 [→]閱讀 [R]回信 [x]轉寄 [d]刪除 [^P]寄信 [h]說明';
    d += at(3) + REV + pad('  編號   日 期 作 者          信  件  標  題', 54) + '[外信:開] (容量:3/200篇) ' + OFF;
    MAILS.forEach(([from, date, title], i) => {
      d += at(4 + i) + (i + 1 === state.pageCursor ? '>' : ' ') + String(i + 1).padStart(5) + '   ' + date.padEnd(6) + from.padEnd(15) + '◇ ' + title;
    });
    d += at(rowsNow()) + REV + pad(' 信件列表  (R)回信 (x)站內轉寄 (d)刪信 (^P)寄發新信', 70) + '(h)說明 ' + OFF;
    return d + at(3 + state.pageCursor);
  };
  const userListFrame = () => {
    let d = '\x1b[H\x1b[2J';
    d += at(1) + '\x1b[1;37;44m' + pad('【休閒聊天】', 33) + '批踢踢實業坊    ' + pad('看板《SomeBoard》', 30) + OFF;
    d += at(2) + ' 排序:[朋友] 站上:44 朋友:0 與我為友:0 板友:0 壞人:0';
    d += at(3) + '\x1b[30;47m' + pad('   編號 P 代號         暱稱              故鄉             動態              發呆', 80) + OFF;
    USERS.forEach((id, i) => {
      d += at(4 + i) + (i + 1 === state.pageCursor ? '>' : ' ') + String(i + 1).padStart(6) + '   ' + pad(id, 13) + pad('暱稱', 18) + pad('某地', 17) + pad('閱讀文章', 17) + "0'03".padStart(5);
    });
    d += at(rowsNow()) + '\x1b[34;46m 休閒聊天 \x1b[30;47m ' + '(w)丟水球 (q)查詢 (→)聊天 (m)寄信 (Tab)排序       (←)離開 (h)說明  ' + OFF;
    return d + at(3 + state.pageCursor);
  };
  // `Q` on the online users (talk.c): the 【查詢網友】 prompt, an ID and Enter
  // there show the user's query screen, and any key goes back to the list.
  const userPromptFrame = () => '\x1b[H\x1b[2J' + at(1) + '\x1b[1;37;44m【查詢網友】' + OFF +
    at(2) + '請輸入使用者代號: \x1b[30;47m' + pad(state.typed, 13) + OFF + at(2, 19 + state.typed.length);
  const userQueryFrame = () => '\x1b[H\x1b[2J' + at(1) + '\x1b[1;37;44m' + pad('【休閒聊天】', 79) + OFF + [
    pad('《ＩＤ暱稱》' + state.queryUser + ' (暱稱)', 40) + '《經濟狀況》清寒',
    pad('《登入次數》12 次 (同天內只計一次)', 40) + '《有效文章》3 篇 (退:0)',
    pad('《目前動態》閱讀文章', 40) + '《私人信箱》最近無新信件',
    pad('《上次上站》01/02/2026 03:04:05 Fri', 40) + '《上次故鄉》某地',
    pad('《 五子棋 》    0 勝     0 敗     0 和', 40) + '《象棋戰績》    0 勝     0 敗     0 和',
    '', '《個人名片》' + state.queryUser + ' 目前沒有名片'
  ].map((t, i) => at(2 + i) + t).join('') +
    at(rowsNow()) + '\x1b[1;34;44m' + '▄'.repeat(15) + ' \x1b[37m請按任意鍵繼續\x1b[34m ' + '▄'.repeat(15) + OFF + at(rowsNow(), 80);
  const onUserPrompt = token => {
    const entered = token.endsWith('\r');
    state.typed += entered ? token.slice(0, -1) : token;
    if (!entered) return;
    state.queryUser = USERS.find(id => id === state.typed.toLowerCase()) || null;
    state.typed = '';
    state.surface = state.queryUser ? 'userQuery' : 'userList';
  };
  const onPageList = token => {
    const last = pageRows[state.surface];
    if (token === 'Q' && state.surface === 'userList') {
      state.typed = '';
      state.surface = 'userPrompt';
      return;
    }
    if (token === LEFT || token === 'e') state.surface = 'menu';
    else if (/^\d+\r$/.test(token)) state.pageCursor = Math.min(Math.max(1, parseInt(token, 10)), last);
    else if (token === '\x1b[A') state.pageCursor = Math.max(1, state.pageCursor - 1);
    else if (token === '\x1b[B') state.pageCursor = Math.min(last, state.pageCursor + 1);
    else if (token === '\x1b[4~' || token === '$') state.pageCursor = last;
    else if (token === '\x1b[1~') state.pageCursor = 1;
  };

  // The help screen over a list, its cursor on the page's first row.
  const helpPage = () => rowsNow() - 3;
  const helpPages = () => Math.ceil(opts.helpItems.length / helpPage());
  const helpFrame = () => {
    const { from, page } = state.help;
    const first = (page - 1) * helpPage();
    const left = ' 操作說明 ' + (helpPages() > 1 ? ` [第 ${page}/${helpPages()} 頁] (PgUp)上頁 (PgDn)下頁` : '') + ' (Enter)執行';
    const right = '(q/←)離開 ';
    let d = '\x1b[H\x1b[2J';
    d += at(1) + REV + pad(`【${{ menu: '主功能表', boardList: '看板列表', articleList: '文章列表' }[from]}】                    操作說明 (Help)`, 80) + OFF;
    d += at(2) + REV + pad('  按鍵 / 標籤                   功能說明', 80) + OFF;
    opts.helpItems.slice(first, first + helpPage()).forEach((item, i) => { d += at(3 + i) + (i ? '  ' : '> ') + item; });
    d += at(rowsNow()) + REV + pad(left, 80 - width(right)) + right + OFF;
    return d + at(3);
  };
  const onHelp = token => {
    const { help } = state;
    if (token === '\x1b[6~') help.page = Math.min(helpPages(), help.page + 1);
    else if (token === '\x1b[5~') help.page = Math.max(1, help.page - 1);
    else if (token === LEFT || token === 'q') state.surface = help.from;
  };

  // `log`: each send with the screen PTT was on before and after it.
  // surface: menu | menuItem (`menuItem`: its text) | noMail | mailList | userList (`pageCursor`) | userPrompt | userQuery | boardPrompt (`promptFrom`: menu | boardList | articleList) | boardList | keyword | vmsg | note | poll |
  // articleList | article (`info`: its Q box) | listInfo | query |
  // markReadPrompt | searchPrompt | listBox (`box`: its text) |
  // help (`help`: the list it is over and its page). `stack`: the
  // board lists opened, the one shown last (none on the main menu); `board`:
  // the board whose article list is open, entered from `boardFrom` (the
  // surface ← on its article list goes back to).
  const top = () => state.stack[state.stack.length - 1];
  const state = {
    stack: opts.home ? [] : [{ kind: opts.kind, rows: [...opts.rows], cursor: opts.cursor, counts: opts.counts }],
    surface: opts.home ? 'menu' : 'boardList', board: null, boardFrom: 'boardList', open: null, typed: '', queryUser: null, favCursor: opts.home?.cursor || 1,
    sent: [], hold: false, held: [], reorders: 0, za: false, listing: null, promptFrom: 'menu', pageCursor: 1,
    menuCursor: opts.home?.menu.cursor ?? 0, menuItem: '', menuRuns: [], log: [], latency: opts.latency, onTheWay: [], arrivals: []
  };
  if (opts.board) {
    state.board = boardOf(opts.board);
    state.surface = 'articleList';
  }
  // Each board's polls (poll.c#poll_list): one for a board in `polls`, or
  // `pollSets`; their marks change as the reader answers. pollLastBid is
  // bbs.c's bnote_lastbid: the board last entered asks nothing.
  const pollsOf = {};
  for (const name of opts.polls) pollsOf[name] = [{ title: name + ' 板規修訂意見調查', status: null }];
  for (const [name, set] of Object.entries(opts.pollSets)) pollsOf[name] = set.map(p => ({ title: p.title, status: p.status || null }));
  Object.assign(state, { pollLastBid: null, pollAnswers: [], pollKeys: [], pollVotes: [], voting: null });
  const asksPoll = name => !!pollsOf[name]?.some(p => !p.status) && state.pollLastBid !== name;
  const listPrompt = () => state.surface === 'boardPrompt' && state.promptFrom === 'articleList';
  const frame = () => encode('') + (
    listPrompt() ? articleListFrame() + encode(boardPromptFrame())
      : state.surface === 'help' ? encode(helpFrame())
      : state.surface === 'mailList' ? encode(mailListFrame())
      : state.surface === 'userList' ? encode(userListFrame())
      : state.surface === 'userPrompt' ? encode(userPromptFrame())
      : state.surface === 'userQuery' ? encode(userQueryFrame())
      : state.surface === 'menuItem' ? encode(menuItemFrame())
      : ['menu', 'boardPrompt', 'noMail'].includes(state.surface) ? encode(menuFrame())
      : state.surface === 'poll' ? encode(pollFrame(state.board.name))
      : state.surface === 'notePager' ? encode(notePagerFrame(state.board.name))
      : VOTE_SURFACES.includes(state.surface) ? voteFrame()
      : state.surface === 'note' ? encode(noteFrame(state.board.name))
      : state.board && ['articleList', 'article', 'listInfo', 'query', 'markReadPrompt', 'searchPrompt', 'listBox', 'pollResults', 'entryScreen'].includes(state.surface) ? articleListFrame()
      : encode(boardListFrame(top()) + (state.surface === 'keyword'
        ? at(rowsNow() - 1) + '\x1b[K' + '請輸入看板中文關鍵字: ' + at(rowsNow() - 1, 23)
        : state.surface === 'vmsg'
          ? at(rowsNow()) + '\x1b[K' + REV + pad('熱門看板模式下不支援此功能', 60) + '[按任意鍵繼續]' + OFF + at(rowsNow(), 1)
          : '')));
  // 熱門看板's order changes with readers online: each redraw after a Back
  // moves every fifth board down one place.
  const reorder = list => {
    if (list.kind !== 'hot') return;
    state.reorders++;
    for (let i = state.reorders % 5; i + 1 < list.rows.length; i += 5) {
      [list.rows[i], list.rows[i + 1]] = [list.rows[i + 1], list.rows[i]];
    }
  };
  // 即時熱門看板 from the class root's row for it (board.c#board_enter_group
  // on the BRD_TOP group): PTT loads it anew on each entry, its order by
  // readers online changed since the last, and starts on its first row
  // (`*cx->num = 0`); ← goes back to the class root, its cursor on that row.
  // Its boards are `lists[<that row>]`, kept in `state.hot` between entries.
  const HOT_LINK = '即時熱門看板';
  const enterHot = row => {
    if (!state.hot) state.hot = { kind: 'hot', rows: [...(opts.lists[row] || [])], cursor: 1, counts: false };
    else reorder(state.hot);
    state.hot.cursor = 1;
    state.stack.push(state.hot);
    // A change a test made to it meanwhile shows now (board_journeys.js#changePttList).
    window.__phonePtt.onEnterHot?.();
  };
  const LEFT = '\x1b[D';
  const RIGHT = '\x1b[C';
  // bbs.c#Read: the board's notes (a pause screen) or its poll question
  // first, then its article list, the cursor on its newest article.
  const enterBoard = (name, from) => {
    const fresh = !boards[name];
    state.board = boardOf(name);
    if (!fresh) {
      state.board.words = [];
      state.board.cursor = state.board.entryCursor();
    }
    state.boardFrom = from;
    state.typed = '';
    state.surface = asksPoll(name) ? (opts.pollNotes.includes(name) ? 'notePager' : 'poll')
      : opts.notes.includes(name) ? 'note' : 'articleList';
    state.pollLastBid = name;
  };
  // getdata on the poll question (LCECHO, three characters): Ctrl-Y clears,
  // Ctrl-C ends it empty, Enter answers (poll.c#b_notes_poll, #poll_choose).
  const onPoll = token => {
    state.pollKeys.push(token);
    if (token.startsWith('\x1b')) return;
    for (const ch of token) {
      if (ch === '\x19') state.typed = '';
      else if (ch === '\x03' || ch === '\r') {
        const answer = ch === '\r' ? state.typed : '';
        state.typed = '';
        return answerPoll(answer);
      } else if (ch === '\b' || ch === '\x7f') state.typed = state.typed.slice(0, -1);
      else if (state.typed.length < 3) state.typed += ch.toLowerCase();
    }
  };
  const answerPoll = answer => {
    const set = pollsOf[state.board.name];
    state.pollAnswers.push({ board: state.board.name, answer });
    const n = parseInt(answer, 10);
    const k = answer[0] === 's' ? -1
      : set.length === 1 ? (answer[0] === 'y' || n === 1 ? 1 : 0)
      : (n >= 1 && n <= set.length ? n : 0);
    if (k < 0) set.forEach(p => { if (!p.status) p.status = 'skipped'; });
    if (k > 0) return startVote(set[k - 1]);
    state.surface = 'articleList';
  };
  const VOTE_SURFACES = ['voteBanner', 'voteNotice', 'voteCaptcha', 'voteBody', 'ballot', 'voteCancelled', 'voteComment', 'voteEditor', 'voteConfirm', 'voteDone'];
  const startVote = poll => {
    const message = poll.status === 'voted' ? '此次投票，你已投過了！' : opts.voteErrors[state.board.name];
    state.voting = { poll, chosen: [], typed: '', echo: '', comment: '', message, tries: 3 };
    state.surface = message ? 'voteBanner' : 'voteNotice';
  };
  const castVote = () => {
    const v = state.voting;
    v.poll.status = 'voted';
    state.pollVotes.push({ board: state.board.name, poll: v.poll.title, choices: [...v.chosen], comment: decode(v.comment).replace(/\s+$/, '') });
    state.surface = 'voteDone';
  };
  // One key on a vote's screen; typed text goes one character at a time, as
  // PTT reads it.
  const onVote = token => {
    const v = state.voting;
    const pause = () => { state.surface = 'articleList'; state.voting = null; };
    if (['voteBanner', 'voteCancelled', 'voteDone'].includes(state.surface)) return pause();
    if (state.surface === 'voteNotice') return void (state.surface = 'voteBody');
    if (state.surface === 'voteBody') {
      if ([LEFT, 'q', ' ', '\r', RIGHT].includes(token))
        state.surface = opts.voteCaptcha.includes(state.board.name) ? 'voteCaptcha' : 'ballot';
      return;
    }
    if (state.surface === 'voteCaptcha') {
      if (token.startsWith('\x1b')) return;
      for (const ch of token) {
        if (state.surface !== 'voteCaptcha') return;
        if (ch === '\x03') { v.code = ''; v.entered = true; }
        else if (ch !== '\r') { if ((v.code || '').length < 8 && ch >= ' ') v.code = (v.code || '') + ch; continue; }
        const ok = (v.code || '') === VOTE_CODE;
        v.code = '';
        if (ok) state.surface = 'ballot';
        else if (--v.tries <= 0) { v.message = '驗證碼輸入錯誤次數太多, 請重新操作!'; state.surface = 'voteBanner'; }
      }
      return;
    }
    if (token.startsWith('\x1b')) return;
    for (const ch of token) {
      if (state.surface === 'ballot') {
        if (ch === '\x19') v.typed = '';
        else if (ch === '\r') {
          const c = (v.typed[0] || '').toUpperCase();
          v.echo = v.typed;
          v.typed = '';
          if (c === '0' || (!c && !v.chosen.length)) state.surface = 'voteCancelled';
          else if (c === '1' && v.chosen.length) state.surface = 'voteComment';
          else if (c >= 'A' && c < String.fromCharCode(65 + VOTE_OPTIONS.length))
            v.chosen = v.chosen.includes(c) ? v.chosen.filter(x => x !== c) : v.chosen.length < 1 ? [...v.chosen, c] : v.chosen;
        } else if (v.typed.length < 3) v.typed += ch;
        v.echo = state.surface === 'ballot' ? v.typed : v.echo;
      } else if (state.surface === 'voteComment') {
        if (ch === '\r') {
          const a = v.typed.toLowerCase();
          v.typed = '';
          if (a === 'y') state.surface = 'voteEditor';
          else castVote();
        } else if (v.typed.length < 2) v.typed += ch;
      } else if (state.surface === 'voteEditor') {
        if (ch === '\x18') {
          if (v.comment.trim()) state.surface = 'voteConfirm';
          else { v.comment = ''; castVote(); }
        } else if (ch === '\r') { if (v.comment.split('\n').length < 3) v.comment += '\n'; }
        else if (ch >= ' ') v.comment += ch;
      } else if (state.surface === 'voteConfirm') {
        if (ch === '\r') {
          const a = v.typed.toLowerCase();
          v.typed = '';
          if (a === 'y' || a === 's') castVote();
          else if (a === 'q' || a === 'a') { v.comment = ''; castVote(); }
          else state.surface = 'voteEditor';
        } else if (v.typed.length < 2) v.typed += ch;
      } else if (['voteDone', 'voteCancelled'].includes(state.surface)) return pause();
    }
  };
  const openFavorites = () => {
    state.stack.push({ kind: 'fav', rows: [...opts.home.favorites], cursor: state.favCursor, counts: false });
    state.surface = 'boardList';
    if (opts.holdFirstRead) state.hold = true;
    opts.holdFirstRead = false;
  };
  const openClassRoot = () => {
    state.stack.push({ kind: 'classroot', rows: Object.keys(opts.lists).filter(title => /^Group/.test(title)), cursor: 1, counts: false });
    state.surface = 'boardList';
  };
  const runMenuItem = () => {
    const item = opts.home.menu.items[state.menuCursor];
    state.menuRuns.push(item[1]);
    if (item[1] === 'F') return openFavorites();
    if (item[1] === 'C') return openClassRoot();
    state.menuItem = item;
    state.surface = 'menuItem';
  };
  const onMenu = token => {
    if (state.za) {
      state.za = false;
      if (token === 'f') openFavorites();
      else if (token === 'c') openClassRoot();
      else if (token === 'm') {
        state.surface = opts.home.noMail ? 'noMail' : 'mailList';
        state.pageCursor = MAILS.length;
      } else if (token === 'u' && !opts.home.guest) {
        state.surface = 'userList';
        state.pageCursor = 1;
      }
      return;
    }
    const items = opts.home.menu.items;
    const itemAt = letter => items.findIndex(t => t[1].toLowerCase() === letter.toLowerCase());
    if (token === '\x1a') state.za = true;
    else if (/^s\w+\r$/.test(token)) enterBoard(token.slice(1, -1), 'menu');
    else if (token === 's') askBoard('menu');
    else if (token === '\r' || token === RIGHT) runMenuItem();
    else if (/^\d+\r$/.test(token)) {
      // `0` is (0)Admin's letter: without the right to it, the first item.
      if (token.includes('0')) state.menuCursor = 0;
      runMenuItem();
    } else if (token === LEFT || /^[eq]$/i.test(token)) state.menuCursor = itemAt('G');
    else if (token === '\x1b[A') state.menuCursor = (state.menuCursor || items.length) - 1;
    else if (token === '\x1b[B') state.menuCursor = (state.menuCursor + 1) % items.length;
    else if (token === '\x1b[1~' || token === '\x1b[5~') state.menuCursor = 0;
    else if (token === '\x1b[4~' || token === '\x1b[6~') state.menuCursor = items.length - 1;
    else if (/^\w$/.test(token) && itemAt(token) >= 0) state.menuCursor = itemAt(token);
  };
  const askBoard = from => { state.typed = ''; state.listing = null; state.promptFrom = from; state.surface = 'boardPrompt'; };
  // The board names PTT knows (namecomplete's sorted board list): every
  // board named anywhere in this world.
  const directory = () => [...new Set([
    ...(opts.home?.favorites || []), ...(opts.rows || []), ...Object.values(opts.lists || {}).flat(),
    ...Object.keys(opts.boards || {}), ...opts.notes, ...opts.polls, ...Object.keys(opts.pollSets), ...Object.keys(boards)
  ])].filter(n => /^[A-Za-z0-9_-]+$/.test(n)).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const matching = prefix => directory().filter(n => n.toLowerCase().startsWith(prefix.toLowerCase()));
  // name.c#complete_cb_peek: a letter no board name continues with is
  // dropped (a bell); Space extends the field to the matches' common prefix
  // (the whole name when one matches) and lists them under 相關資訊一覽表;
  // Enter takes the board the field names exactly or alone, else clears.
  const onBoardPrompt = token => {
    // Ctrl-C or Esc: do_select gets no name and returns to where it was asked.
    if (token === '\x03' || token === '\x1b') { state.typed = ''; state.listing = null; state.surface = state.promptFrom; return; }
    if (token.startsWith('\x1b')) return;
    const enter = token.endsWith('\r');
    for (const ch of enter ? token.slice(0, -1) : token) {
      if (ch === '\x15') state.typed = '';
      else if (ch === '\b' || ch === '\x7f') state.typed = state.typed.slice(0, -1);
      else if (ch === ' ' || ch === '\t') {
        const found = matching(state.typed);
        if (found.length === 1) state.typed = found[0];
        else if (found.length > 1) {
          let n = state.typed.length;
          while (found.every(f => f.length > n && f[n].toLowerCase() === found[0][n].toLowerCase())) n++;
          state.typed = found[0].slice(0, n);
        }
        state.listing = found;
        continue;
      } else if (matching(state.typed + ch).length) state.typed += ch;
      state.listing = null;
    }
    if (!enter) return;
    const found = matching(state.typed);
    const name = found.find(n => n.toLowerCase() === state.typed.toLowerCase()) || (found.length === 1 ? found[0] : null);
    state.typed = '';
    state.listing = null;
    if (!name) return;
    if (state.promptFrom === 'articleList') reselect('s' + name + '\r', listOf(state.board)[state.board.cursor - 1]);
    else enterBoard(name, state.promptFrom);
  };
  const onBoardList = token => {
    const list = top();
    const last = list.rows.length;
    if (token === '/') state.surface = list.kind === 'hot' ? 'vmsg' : 'keyword';
    // board.c#choose_board: (s)進入已知板名, back in this list afterwards.
    else if (token === 's') askBoard('boardList');
    else if (token === 'c' && list.kind !== 'classroot') list.counts = !list.counts;
    else if (/^\d+\r$/.test(token)) list.cursor = Math.min(Math.max(1, parseInt(token, 10)), last);
    else if (token === '\r' || token === RIGHT || token === 'r') {
      const row = list.rows[list.cursor - 1];
      if (row === '------') return;
      if (list.kind === 'classroot' && row.includes(HOT_LINK)) return enterHot(row);
      if (list.kind === 'classroot' || opensList(row)) {
        const title = list.kind === 'classroot' ? row : row.slice(row.indexOf(':') + 1);
        const rows = opts.lists[title] || ['In' + title.replace(/\W/g, '').slice(0, 8), 'TestBoard'];
        // A folder of 原生我的最愛 is another 原生我的最愛; anything else a class.
        state.stack.push({ kind: row.startsWith('目錄:') ? 'fav' : 'class', rows: [...rows], cursor: 1, counts: false });
        return;
      }
      enterBoard(row, 'boardList');
    } else if (token === LEFT || (token === 'q' && state.stack.length > (opts.home ? 0 : 1))) {
      // 原生我的最愛 opened from the main menu goes back to it.
      if (opts.home && state.stack.length === 1) {
        // PTT keeps its cursor in 原生我的最愛 for the next time it opens.
        const left = state.stack.pop();
        if (left.kind === 'fav') state.favCursor = left.cursor;
        state.surface = 'menu';
      } else if (state.stack.length > 1) {
        state.stack.pop();
        // board.c#brdlist_loader: back in the count view, the cursor moves
        // to the first unread board from the row opened (here the next).
        const outer = top();
        if (outer.counts) outer.cursor = Math.min(outer.rows.length, outer.cursor + 1);
        reorder(outer);
      }
    } else if (token === '\x1b[A') list.cursor = Math.max(1, list.cursor - 1);
    else if (token === '\x1b[B') list.cursor = Math.min(last, list.cursor + 1);
    else if (token === '\x1b[5~') list.cursor = Math.max(1, list.cursor - boardPage(list));
    else if (token === '\x1b[6~') list.cursor = Math.min(last, list.cursor + boardPage(list));
    else if (token === '\x1b[1~' || token === '0') list.cursor = 1;
    else if (token === '\x1b[4~' || token === '$') list.cursor = last;
  };
  // `s<board>` Enter on the open board (the refresh, an article-code jump's
  // first step): its full list, the cursor on `article`.
  const reselect = (token, article) => {
    const name = token.slice(1, -1);
    if (name.toLowerCase() !== state.board.name.toLowerCase()) return void enterBoard(name, state.boardFrom);
    if (searching(state.board)) leaveSearch(state.board, article);
    state.surface = 'articleList';
  };
  // `lines` of a text of `board`'s, {aid:N} and {aid:N@Other} written out.
  const withCodes = (board, lines) => lines.map(line => line.replace(/\{aid:(\d+)(?:@(\w+))?\}/g, (m, n, other) => {
    const of = other ? boardOf(other) : board;
    const aid = '#' + aidOf(of, of.articles[n - 1]);
    return other ? `${aid} (${other})` : aid;
  }));
  // Enter on the list's article at the cursor.
  const openAtCursor = board => {
    state.open = listOf(board)[board.cursor - 1];
    state.open.mark = READ[state.open.mark] ?? state.open.mark;
    state.surface = 'article';
    state.articleTop = 1;
    state.movie = board.movies.includes(state.open.id) ? 'asking' : null;
  };
  const moveFrom = (board, title, key) => window.__articleMove(listOf(board).map(a => a.title), board.cursor, title, key);
  const onArticleList = token => {
    const board = state.board;
    const articles = listOf(board);
    const last = articles.length;
    // A number jump reaches numbered rows only.
    const numbered = articles.filter(a => !a.pinned).length;
    if (/^s\w+\r$/.test(token)) return reselect(token, articles[board.cursor - 1]);
    // bbs.c#b_notes: the board's notes, then its poll question while a poll
    // is open (b_notes_poll asks whatever board was entered last).
    if (token === 'b' && pollsOf[board.name]?.some(p => !p.status)) {
      state.typed = '';
      state.surface = opts.pollNotes.includes(board.name) ? 'notePager' : 'poll';
      return;
    }
    if (token === 'b' && opts.boards?.[board.name]?.entryScreen !== undefined) {
      const { entryScreen } = opts.boards[board.name];
      const file = !entryScreen || Array.isArray(entryScreen) ? { lines: entryScreen } : entryScreen;
      state.entryScreen = window.__createEntryScreen({ ...file, lines: file.lines && withCodes(board, file.lines), rows: rowsNow() });
      state.entryScreen.press('b');
      return void (state.surface = 'entryScreen');
    }
    if (token === 's') return askBoard('articleList');
    if (/^#[\w-]{8}\r$/.test(token)) {
      const at = articles.findIndex(a => aidOf(board, a) === token.slice(1, 9));
      if (searching(board)) state.box = '此狀態下無法使用搜尋文章代碼(AID)功能';
      else if (at < 0) state.box = '找不到這個文章代碼(AID)，可能是文章已消失，或是你找錯看板了';
      else return void (board.cursor = at + 1);
      state.surface = 'listBox';
      return;
    }
    if (token === '/') { state.typed = ''; state.surface = 'searchPrompt'; return; }
    if (state.za) {
      state.za = false;
      if (token === 'm') {
        state.surface = opts.home?.noMail ? 'noMail' : 'mailList';
        state.pageCursor = MAILS.length;
      }
      return;
    }
    if (token === '\x1a') return void (state.za = true);
    if (token === 'R') {
      const text = opts.boards?.[board.name]?.pollResults;
      // A pager still open belongs to a session that is gone.
      if (board.pollPager && !board.pollPager.left) board.pollPager = null;
      board.pollPager ||= window.__createPollPager({
        lines: withCodes(board, text || []), rows: rowsNow(), empty: !text,
        question: !!opts.boards?.[board.name]?.pollQuestion
      });
      board.pollPager.resize(rowsNow());
      state.pollPager = board.pollPager;
      state.surface = 'pollResults';
      return void state.pollPager.press('R');
    }
    if ((token === LEFT || token === 'q') && searching(board)) return leaveSearch(board, articles[board.cursor - 1]);
    if (/^\d+\r$/.test(token)) board.cursor = Math.min(Math.max(1, parseInt(token, 10)), numbered || 1);
    else if (token === 'Q') state.surface = 'listInfo';
    else if (token === '\x11') { state.surface = 'query'; state.queryUser = articles[board.cursor - 1].author; }
    else if (token === 'v') state.surface = 'markReadPrompt';
    else if (token === 't') {
      const a = articles[board.cursor - 1];
      a.tagged = !a.tagged;
      board.cursor = Math.min(last, board.cursor + 1);
    } else if (token === 'S') {
      board.words = [...board.words, window.__threadSubject(articles[board.cursor - 1].title).toLowerCase()];
      board.cursor = listOf(board).length;
    } else if (['[', ']', '='].includes(token)) board.cursor = moveFrom(board, articles[board.cursor - 1].title, token);
    else if (token === '\r' || token === RIGHT || token === 'r') openAtCursor(board);
    else if (token === LEFT || token === 'q') {
      state.surface = state.boardFrom;
      if (state.surface === 'boardList') reorder(top());
    } else if (token === '\x1b[5~') board.cursor = Math.max(1, board.cursor - articlePage());
    else if (token === '\x1b[6~') board.cursor = Math.min(last, board.cursor + articlePage());
    else if (token === '\x1b[A') board.cursor = Math.max(1, board.cursor - 1);
    else if (token === '\x1b[B') board.cursor = Math.min(last, board.cursor + 1);
    else if (token === '\x1b[1~') board.cursor = 1;
    else if (token === '\x1b[4~' || token === '$') board.cursor = last;
  };
  const apply = token => {
    if (token === 'h' && ['menu', 'boardList', 'articleList', 'article'].includes(state.surface)) {
      state.help = { from: state.surface, page: 1 };
      state.surface = 'help';
      return;
    }
    switch (state.surface) {
      case 'help': onHelp(token); return;
      case 'vmsg': state.surface = 'boardList'; return;
      case 'keyword': if (token === '\r') state.surface = 'boardList'; return;
      case 'menu': onMenu(token); return;
      case 'noMail': state.surface = 'menu'; return;
      case 'menuItem': if (token === LEFT || token === 'q' || token === 'e') state.surface = 'menu'; return;
      case 'mailList': case 'userList': onPageList(token); return;
      case 'userPrompt': onUserPrompt(token); return;
      case 'userQuery': state.surface = 'userList'; return;
      case 'boardPrompt': onBoardPrompt(token); return;
      case 'note': state.surface = 'articleList'; return;
      case 'poll': onPoll(token); return;
      // pmore with PMORE_AUTO_EXIT: ← leaves it, and the poll is asked.
      case 'notePager': if (token === LEFT || token === 'q') state.surface = 'poll'; return;
      case 'voteBanner': case 'voteNotice': case 'voteCaptcha': case 'voteBody': case 'ballot': case 'voteCancelled':
      case 'voteComment': case 'voteEditor': case 'voteConfirm': case 'voteDone': onVote(token); return;
      case 'listInfo': case 'query': state.surface = 'articleList'; return;
      case 'article':
        // An article pmore takes for a movie: its question reads one key, any
        // but n, ↑, ← or q starts playing, and a key stops it. The movie here
        // plays until a key does.
        if (state.movie) {
          const key = token.startsWith('\x1b') ? token : token[0];
          state.movie = state.movie === 'asking' && !['n', 'N', 'q', 'Q', '\x1b[A', LEFT].includes(key) ? 'playing' : null;
          [...token.slice(key.length)].forEach(apply);
          return;
        }
        if (state.info) state.info = false;
        else if (token === LEFT || token === 'q') state.surface = 'articleList';
        else if (token === 'Q') state.info = true;
        else if (token === 'p' && state.board.movies.includes(state.open.id)) state.movie = 'playing';
        else if (/^s\w+\r$/.test(token)) reselect(token, state.open);
        // more.c: the pager ends first, so a cancel lands on the list.
        else if (token === 's') askBoard('articleList');
        else if (['[', ']', '=', 'b', 'f'].includes(token)) {
          const to = moveFrom(state.board, state.open.title, token);
          if (to === state.board.cursor && (token === ']' || token === 'f')) state.surface = 'articleList';
          else {
            state.board.cursor = to;
            openAtCursor(state.board);
          }
        } else if (longLines()) pageLong(token);
        return;
      case 'markReadPrompt': {
        if (token !== '\r') return void (state.typed += token);
        const answer = state.typed.toLowerCase();
        state.typed = '';
        state.surface = 'articleList';
        const upTo = answer === 'v' ? state.board.articles.length : answer === 'w' ? state.board.cursor : 0;
        state.board.articles.slice(0, upTo).forEach(a => { a.mark = READ[a.mark] ?? a.mark; });
        return;
      }
      // The title search's prompt: Enter lists the results, the cursor on the
      // last; an empty answer (or none matching, not modelled) cancels.
      case 'searchPrompt': {
        if (token === '\x03' || token === '\x1b') { state.typed = ''; state.surface = 'articleList'; return; }
        if (!token.endsWith('\r')) return void (state.typed += token);
        const words = (state.typed + token.slice(0, -1)).trim().toLowerCase();
        state.typed = '';
        state.surface = 'articleList';
        if (!words) return;
        state.board.words.push(words);
        state.board.cursor = listOf(state.board).length;
        return;
      }
      case 'listBox': state.surface = 'articleList'; return;
      case 'pollResults':
        state.pollPager.press(token);
        if (state.pollPager.left) state.surface = 'articleList';
        return;
      case 'entryScreen':
        state.entryScreen.press(token);
        if (state.entryScreen.left) state.surface = 'articleList';
        return;
      case 'articleList': onArticleList(token); return;
      default: onBoardList(token);
    }
  };
  // What PTT sends for each send (ptt_answer.js); login clears the screen.
  let answer = window.__pttAnswer();
  const TOKEN = /\x1b\[[0-9;]*[A-Za-z~]|:?\d+\r|s\w+\r|#[\w-]{8}\r|[\s\S]/g;
  window.__stubWSSent = bytes => {
    state.sent.push(bytes);
    // PTT can throw a Ctrl-L away (docs/pttbbs-screen-protocol.md §6).
    if (state.loseRedraws > 0 && bytes.includes('\f')) {
      state.loseRedraws--;
      bytes = bytes.replace('\f', '');
    }
    const from = state.surface;
    for (const token of bytes.match(TOKEN) || []) if (token !== '\f') apply(token);
    state.log.push({ keys: bytes, from, to: state.surface, movie: state.movie, at: Math.round(performance.now()) });
    const data = answer(frame(), bytes);
    // PTT says nothing to a key that changes nothing.
    if (!data) return;
    // `serial`: one process per connection answers one send after the other, so a
    // send that finds PTT busy waits for its turn; `latency` is a long line, on
    // which answers overlap. Either way the connection keeps PTT's order: no
    // answer passes the one before it, also when either was just lowered.
    const now = performance.now();
    const last = state.answeredAt || 0;
    state.answeredAt = Math.max(last, Math.max(now, state.serial ? last : 0) + (state.serial || state.latency));
    state.onTheWay.push({ data, surface: state.surface });
    setTimeout(arrive, (state.delivery ? deliveredAt(state.answeredAt) : state.answeredAt) - now);
  };
  const arrive = () => {
    const { data, surface } = state.onTheWay.shift();
    if (state.hold) return void state.held.push(data);
    state.arrivals.push({ surface, at: performance.now() });
    app.onData(data);
  };
  // The phone gets data only at the moments of `delivery`: the answers PTT gave
  // since the last one come together.
  function deliveredAt(answeredAt) {
    const { moments, periods } = state.delivery;
    while (moments.at(-1) < answeredAt) moments.push(moments.at(-1) + periods[moments.length % periods.length]);
    return moments.find(at => at >= answeredAt);
  }
  window.__phonePtt = {
    state, boards, boardOf, aidOf,
    // PTT has an answer still to send, or one that has not arrived.
    owes: () => state.onTheWay.length > 0 || state.held.length > 0,
    setLatency: ms => { state.latency = ms; },
    setSerial: ms => { state.serial = ms; },
    setDelivery: periods => { state.delivery = { periods, moments: [performance.now()] }; },
    setPollLines: (name, lines) => { opts.boards[name].pollResults = lines; boardOf(name).pollPager = null; },
    setEntryScreen: (name, file) => { opts.boards[name].entryScreen = file; },
    entryScreenGoesOn: () => {
      state.entryScreen.tick();
      app.onData(answer(frame(), ''));
    },
    setFavorites: rows => { opts.home.favorites = rows; },
    // A new connection after a login: PTT is on the main menu, nothing opened,
    // and it asks each poll question again (bnote_lastbid is per connection).
    newSession: () => {
      Object.assign(state, {
        stack: [], surface: 'menu', board: null, boardFrom: 'boardList', open: null, typed: '', info: false, movie: null, menuCursor: opts.home?.menu.cursor ?? 0,
        hold: false, held: [], listing: null, promptFrom: 'menu', pollLastBid: null
      });
      answer = window.__pttAnswer();
      app.onData(answer(frame(), '\f'));
    },
    // PTT says `text` over the article list by itself and waits for a key.
    say: text => {
      Object.assign(state, { surface: 'listBox', box: text });
      app.onData(answer(frame(), ''));
    },
    // PTT's list the reader is on, as it stands now: the innermost board
    // list's rows, or the open board's articles.
    rows: () => (state.board && (listPrompt() || !['boardList', 'menu', 'menuItem', 'boardPrompt', 'noMail', 'mailList', 'userList', 'userPrompt', 'userQuery'].includes(state.surface)) ? listOf(state.board).map(a => a.id) : top() ? [...top().rows] : []),
    // New articles at the end of a board (posted meanwhile).
    post: (name, n) => { const b = boardOf(name); for (let i = 0; i < n; i++) b.articles.push(b.make()); },
    // PTT changes the board list the reader started on.
    editRoot: edit => {
      const list = state.stack[0];
      if (edit.remove) list.rows = list.rows.filter(r => !edit.remove.includes(r));
      if (edit.append) list.rows.push(...edit.append);
    }
  };
  app.onData(answer(frame(), '\f'));
}

// Runs in the page: `window.__readerSees()` tells what the reader sees in the
// reading area between the App Bar and the toolbar: the page on top there
// (whatever is painted at its middle), whether it is still blank (a page
// sliding in that shows only its loading state), the list rows wholly on it,
// top to bottom, and the App Bar's title.
function readerProbe() {
  window.__readerSees = () => {
    const bar = document.getElementById('mobileAppBar');
    const tool = document.getElementById('mobileToolbar')?.getBoundingClientRect();
    const top = bar ? bar.getBoundingClientRect().bottom : 0;
    const bottom = tool && tool.top > top ? tool.top : innerHeight;
    const hit = document.elementFromPoint(innerWidth / 2, (top + bottom) / 2);
    const page = hit?.closest?.('.main');
    const title = bar?.querySelector('.mobileAppBarTitle')?.textContent.trim() || '';
    if (!page) return { page: null, blank: true, rows: [], title };
    const blank = !!(page.closest('.stackEntryLoading') || page.querySelector('.stackEntryLoading') || hit.closest('.stackEntryLoading'));
    const view = page.querySelector('.listBodyView');
    // A row's text without the cursor mark: where PTT's cursor is, is not
    // what the row says.
    const rowText = card => {
      const parts = card.querySelectorAll('.listCardLine > :not(.listCardCursor)');
      const text = parts.length ? [...parts].map(e => e.textContent).join(' ') : card.textContent;
      return text.replace(/\s+/g, ' ').trim().slice(0, 60);
    };
    const rows = [];
    if (view && !blank) {
      const r = view.getBoundingClientRect();
      for (const card of view.querySelectorAll(':scope > .listCard')) {
        const b = card.getBoundingClientRect();
        if (card.textContent.trim() && b.top >= r.top - 1 && b.bottom <= r.bottom + 1)
          rows.push(rowText(card));
      }
    }
    return { page: page.getAttribute('data-stack-layer') || 'main', blank, rows, title };
  };
  // The text of the page on top of the reading area (an article's body),
  // or '' while it is still blank.
  window.__pageSees = () => {
    const bar = document.getElementById('mobileAppBar');
    const tool = document.getElementById('mobileToolbar')?.getBoundingClientRect();
    const top = bar ? bar.getBoundingClientRect().bottom : 0;
    const bottom = tool && tool.top > top ? tool.top : innerHeight;
    const hit = document.elementFromPoint(innerWidth / 2, top + Math.min(120, (bottom - top) / 2));
    const page = hit?.closest?.('.main');
    if (!page || page.closest('.stackEntryLoading') || page.querySelector('.stackEntryLoading')) return '';
    return page.textContent.replace(/\s+/g, ' ');
  };
  // The home dashboard the reader sees (the live one or its layer): the
  // 好讀我的最愛 buttons wholly on screen, top to bottom, and the first one's
  // distance from the dashboard's top edge; null when no dashboard is on top.
  window.__homeSees = () => {
    const bar = document.getElementById('mobileAppBar');
    const tool = document.getElementById('mobileToolbar')?.getBoundingClientRect();
    const top = bar ? bar.getBoundingClientRect().bottom : 0;
    const bottom = tool && tool.top > top ? tool.top : innerHeight;
    const hit = document.elementFromPoint(innerWidth / 2, (top + bottom) / 2);
    const home = hit?.closest?.('#homeDashboard, [data-stack-layer="home"]');
    if (!home) return null;
    const r = home.getBoundingClientRect();
    const buttons = [...home.querySelectorAll('[data-home-board]')];
    const shown = buttons.filter(b => {
      const box = b.getBoundingClientRect();
      return box.top >= Math.max(r.top, top) - 1 && box.bottom <= Math.min(r.bottom, bottom) + 1;
    });
    return {
      layer: home.getAttribute('data-stack-layer') || 'live',
      boards: shown.map(b => b.getAttribute('data-home-board')),
      firstOffset: shown.length ? Math.round(shown[0].getBoundingClientRect().top - r.top) : null
    };
  };
}

// What the reader sees now (see readerProbe).
const readerSees = async page => {
  await leftPageGone(page);
  return page.evaluate(() => window.__readerSees());
};

// No page left by Back is still sliding away with its own App Bar, which
// leaves with it while the page below already shows (#459).
async function leftPageGone(page) {
  const slides = await page.evaluate(() => !!window.__app.navigationStack?.handoff?.leavingBar);
  if (!slides) return;
  await page.waitForFunction(() => !window.__app.navigationStack.handoff?.leavingBar);
  await nextFrames(page);
}

// Boot the app on a phone, easy reading on, connected to the controlled PTT,
// and wait until the first page is drawn and quiet.
// - `kind`, `rows`, `cursor`, `counts`: the board list the reader starts on
//   (or returns to from `board`). `rows`: a board name, '目錄:<title>' (a
//   folder of 原生我的最愛), 'Σ:<name>' (a class's group board), '------' (a
//   separator); on the class root, 'GroupNNN 分類NNN'.
// - `lists`: the rows of the board list a folder, a group or a class root
//   row opens, by its title or name; one not given holds two boards.
// - `board`: start on this board's article list instead.
// - `boards`: per board `{ size }`, its number of articles (default
//   `boardSize`, 30), and `pinned`, the titles of its ★ rows (置底文), listed
//   after its newest article. `pages` instead of `size`: that many full pages
//   of articles, so the ★ rows stand alone on the last page. `kept`: where
//   PTT kept its cursor (read.c#getkeep), counted from the newest article: 1
//   is the first ★ row, -60 sixty articles older. `size: 0` with `pinned`: a board of ★ rows only.
// - `notes`: boards that show an entry note first.
// - `polls`: boards that ask PTT's poll question on entry.
// - `home`: `{ favorites }`, start on the main menu with the home dashboard
//   over it, which reads 原生我的最愛 (these board names) the way it does on
//   the phone; `kind` and `rows` are then unused.
//   `home.cursor`: where PTT's cursor stands in 原生我的最愛 (default 1).
//   `home.noMail`: the mailbox is empty, so Ctrl-Z m shows 您沒有來信 over the
//   main menu until a key; `home.guest`: no PERM_LOGINOK, so Ctrl-Z u only
//   redraws the main menu. `home.newMail`: PTT's title rows say 你有新信件.
// - `holdFirstRead`: return while the dashboard's first read of 原生我的最愛
//   waits for PTT's answer to Ctrl-Z f, which is held (`home` worlds).
// - `latency`: PTT's answer time in ms (setLatency changes it later).
// - `nativeGridGuard`: 'off' records hits without judging them (bootOffline).
async function bootPhonePtt(page, {
  kind = 'class', rows = ['TestBoard'], lists = {}, cursor = 1, counts = false,
  board = null, boards = {}, boardSize = 30, notes = [], polls = [], home = null, latency = 30, holdFirstRead = false,
  pollSets = {}, pollNotes = [], voteErrors = {}, voteCaptcha = [], desktop = false,
  nativeGridGuard
} = {}) {
  if (!desktop) await usePhone(page);
  // The dashboard reads 原生我的最愛 itself once it shows (Ctrl-Z f).
  await bootOffline(page, ptt, { favoritesFetch: !!home, nativeGridGuard });
  await ptt.applyPrefs(page, { enableEasyReading: true, refreshMinIntervalSec: 0 });
  await page.evaluate(readerProbe);
  await installPttAnswer(page);
  await installPollPager(page);
  await installEntryScreen(page);
  await installArticleMoves(page);
  const menu = home && {
    title: MAIN_MENU.title, art: ART, items: MAIN_MENU.items, cursor: MAIN_MENU.cursor,
    status: MAIN_MENU.status, right: MAIN_MENU.right, firstRow: FIRST_ITEM_ROW
  };
  await page.evaluate(pttModel, {
    kind, rows, lists, cursor, counts, board, boards, boardSize, notes, polls, pollSets, pollNotes, voteErrors, voteCaptcha,
    home: home && { favorites: home.favorites, cursor: home.cursor || 1, noMail: !!home.noMail, guest: !!home.guest, newMail: !!home.newMail, menu }, latency, holdFirstRead, helpItems: HELP_ITEMS
  });
  if (holdFirstRead) {
    await expect.poll(() => heldAnswers(page), { timeout: 20000 }).toBeGreaterThan(0);
    return;
  }
  await (home ? homeQuiet(page, home.favorites.length) : board ? articleListQuiet(page) : boardListQuiet(page));
}

// The home dashboard shows `count` 好讀我的最愛 buttons, and neither the app
// nor PTT has anything pending.
async function homeQuiet(page, count) {
  await page.waitForFunction(n => {
    const app = window.__app;
    return app.homeDashboard.state.visible === true && !app.homeDashboard.state.fetching &&
      document.querySelectorAll('#homeDashboard [data-home-board]').length === n &&
      app.commandQueue.idle && !app.buf._settleTimer;
  }, count, { timeout: 20000 });
  await quiet(page);
}

// The app owns the board list, and neither it nor PTT has anything pending.
const boardListQuiet = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.listRenderOwner === 'board-list' && app.boardListSession.state === 'active' &&
    app.commandQueue.idle && !app.buf._settleTimer;
}, null, { timeout: 20000 });

// The app owns the article list, and neither it nor PTT has anything pending.
const articleListQuiet = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.pageState === 2 && app.listSession.state === 'active' && app.commandQueue.idle && !app.buf._settleTimer;
}, null, { timeout: 20000 });

// PTT's list as it stands (the innermost board list's rows, or the open
// board's article ids).
const pttRows = page => page.evaluate(() => window.__phonePtt.rows());
// Where PTT is: { surface, board, depth }.
const pttWhere = page => page.evaluate(() => {
  const s = window.__phonePtt.state;
  return { surface: s.surface, board: s.board?.name ?? null, depth: s.stack.length };
});

// The connection drops, the reader taps Reconnect, and PTT is on the main
// menu of a new session (`home` worlds).
async function reconnectPhonePtt(page, whileDown = null) {
  await page.evaluate(() => window.__stubWS.close());
  await whileDown?.();
  await page.locator('#reactAlert button', { hasText: /Reconnect|重新連線/ }).tap();
  await waitConnected(page);
  await page.evaluate(() => window.__phonePtt.newSession());
}

// What PTT took on its poll questions: each answer typed ({ board, answer }),
// each vote cast ({ board, poll, choices, comment }).
const pttPolls = page => page.evaluate(() => {
  const s = window.__phonePtt.state;
  return { answers: s.pollAnswers, keys: s.pollKeys, votes: s.pollVotes };
});

// The hint that `board` runs a poll, in the app's language: it names the
// board. `native`: the text with easy reading off.
const pollHintText = async (page, board, { native = false } = {}) => {
  const text = await page.evaluate(([board, key]) => window.__i18n(key).replace('{0}', board),
    [board, native ? 'boardPoll_runningNative' : 'boardPoll_running']);
  expect(text, 'the poll hint names the board').toContain(board);
  return text;
};
// Any board's poll hint.
const POLL_HINT = /正在進行投票|is running a poll/;

// ---- Holding PTT's answers ---------------------------------------------------

// PTT takes `ms` for each answer from now on.
// When PTT's first answer showing `surface` reached the app, on the page's
// clock (performance.now), or null. Held answers are not counted.
const firstArrival = (page, surface) => page.evaluate(surface =>
  window.__phonePtt.state.arrivals.find(a => a.surface === surface)?.at ?? null, surface);
const setLatency = (page, ms) => page.evaluate(ms => { window.__phonePtt.setLatency(ms); }, ms);
// PTT takes `ms` for each answer and gives them one after the other.
const setSerial = (page, ms) => page.evaluate(ms => { window.__phonePtt.setSerial(ms); }, ms);

// Data reaches the phone only at moments `periods` ms apart (taken in turn), as
// over a Wi-Fi that sleeps between beacons; what the app sends goes out at once.
const setDelivery = (page, periods) => page.evaluate(periods => { window.__phonePtt.setDelivery(periods); }, periods);

// 原生我的最愛 holds these boards from now on (`home` worlds).
const setFavorites = (page, rows) => page.evaluate(rows => { window.__phonePtt.setFavorites(rows); }, rows);

// The keys sent since send number `from` that reached PTT on its main menu,
// where Enter runs the item under the cursor; a bare Ctrl-L is no key there.
const keysOnMenu = (page, from) => page.evaluate(n => window.__phonePtt.state.log.slice(n)
  .filter(l => l.from === 'menu' && l.keys.replace(/\f/g, '')).map(l => l.keys), from);

async function holdPtt(page) {
  await page.evaluate(() => { window.__phonePtt.state.hold = true; });
}
// `thenHold`: hold again once the held answers are shown, so PTT's answer
// to whatever the app sends in reply waits too, and the limits stopLimits
// stopped stand still until a release that does not hold again.
async function releasePtt(page, { thenHold = false } = {}) {
  await page.evaluate(thenHold => {
    const s = window.__phonePtt.state;
    if (!thenHold) window.__startLimits?.();
    s.hold = false;
    for (const answer of s.held.splice(0)) window.__app.onData(answer);
    s.hold = thenHold;
  }, thenHold);
}
// From the first send after which PTT is where `when` says, PTT's answers are
// held: that send's answer and every later one, until releasePtt. `when` is
// plain data, every given field to match once PTT's state has taken the send:
// `surface` (as pttWhere), `depth` (board lists open), `sent` (a RegExp's source
// text the send's bytes match). Resolves once installed; `heldAnswers` tells when the
// first answer is held.
async function holdFrom(page, when) {
  const { surface, depth, sent } = when;
  await page.evaluate(({ surface, depth, sent }) => {
    const send = window.__stubWSSent;
    window.__stubWSSent = bytes => {
      send(bytes);
      const s = window.__phonePtt.state;
      if (surface != null && s.surface !== surface) return;
      if (depth != null && s.stack.length !== depth) return;
      if (sent != null && !new RegExp(sent).test(bytes)) return;
      s.hold = true;
      window.__stubWSSent = send;
    };
  }, { surface, depth, sent });
}
// The app's own limits on how long PTT may take stand still from now until
// releasePtt, each then running in full: PTT's silence (ptt_line.js) and every
// wait of a second or more (a list's watchdog, the page's 5 s bound). The
// repaint request still goes out, as on the phone.
// For a spec that withholds an answer while it moves a finger: the answer is
// late by what the test does meanwhile, and a loaded machine must not turn
// that into PTT not answering. Before the reader's tap, once a page.
async function stopLimits(page) {
  await page.evaluate(() => {
    const { pttLine: line } = window.__app;
    const set = window.setTimeout.bind(window);
    const clear = window.clearTimeout.bind(window);
    const wait = line._wait;
    const silences = new Set();
    const parked = new Map();
    const started = new Map();
    let last = 0;
    const park = (fn, ms) => {
      parked.set(--last, () => set(fn, ms));
      return last;
    };
    line._wait = w => {
      if (!w.givesUp) return wait.call(line, w);
      let cancel = null;
      const start = () => { cancel = wait.call(line, w); };
      silences.add(start);
      return () => { silences.delete(start); cancel?.(); };
    };
    window.setTimeout = (fn, ms, ...args) => (ms >= 1000 ? park(() => fn(...args), ms) : set(fn, ms, ...args));
    window.clearTimeout = id => {
      if (!parked.delete(id)) clear(started.get(id) ?? id);
    };
    window.__startLimits = () => {
      window.__startLimits = null;
      window.setTimeout = set;
      line._wait = wait;
      for (const start of silences) start();
      for (const [id, start] of parked) started.set(id, start());
      parked.clear();
    };
  });
}

// The page the next Back reveals waits for PTT for as long as it takes: its own
// 5 s bound (page_stack.js#HANDOFF_TIMEOUT_MS) stands still, every other limit
// runs. For a case about one of those limits, whose seconds a loaded machine
// stretches past 5 s.
async function stopHandoffLimit(page) {
  await page.evaluate(() => {
    const stack = window.__app.navigationStack;
    const begin = stack.begin;
    stack.begin = function(...args) {
      stack.begin = begin;
      const sent = begin.apply(this, args);
      if (this.handoff) {
        // Also once PTT is sent the Back after the page's slide, which counts
        // the bound afresh.
        Object.defineProperty(this.handoff, 'sentAt', { get: () => performance.now(), set() {} });
        this.handoff.step();
      }
      return sent;
    };
  });
}

const heldAnswers = page => page.evaluate(() => window.__phonePtt.state.held.length);
const sentCount = page => page.evaluate(() => window.__phonePtt.state.sent.length);
const sentSince = (page, from) => page.evaluate(from => window.__phonePtt.state.sent.slice(from)
  .map(k => k.replace(/\f/g, '')).filter(Boolean), from);

// Nothing sent to PTT for `polls` looks 300 ms apart, nothing held back, and
// the app idle.
async function quiet(page, polls = 2) {
  let last = -1;
  let still = 0;
  await expect.poll(async () => {
    const idle = await page.evaluate(() => window.__app.commandQueue.idle && !window.__app.buf._settleTimer);
    const n = await sentCount(page);
    still = idle && n === last ? still + 1 : 0;
    last = n;
    return still >= polls;
  }, { intervals: [300], timeout: 30000 }).toBe(true);
}

// ---- What the reader sees ----------------------------------------------------

// The rows the list in `root` shows, top to bottom: an article's number,
// author and title; a board's name (a folder '目錄:<title>', a group
// 'Σ:<name>', a class root row 'GroupNNN 分類NNN', a separator '------'),
// with the number its card shows as `num`.
const shownRows = (page, root = MAIN) => page.locator(root).first().evaluate(main => {
  const view = main.querySelector('.listBodyView');
  if (!view) return [];
  return [...view.querySelectorAll(':scope > .listCard')].filter(c => c.textContent.trim() && !c.hasAttribute('data-list-empty')).map(card => {
    // An article card numbers itself in .listCardNum; a board card puts its
    // number column (position, or total in the count view) in .listCardInfo.
    const numText = card.querySelector('.listCardNum')?.textContent ??
      [...card.querySelectorAll('.listCardInfo')].map(e => e.textContent).join(' ');
    const num = /\d+/.exec(numText)?.[0] || '';
    const author = card.querySelector('.listCardAuthor')?.textContent.trim();
    if (author) return { num, author, title: card.querySelector('.listCardTitleText')?.textContent.trim() || '' };
    const text = card.textContent;
    const group = /Group\d{3} +分類\d{3}/.exec(text);
    if (group) return { num, name: group[0].replace(/ +/, ' ') };
    const folder = /目錄 *□ *(\S+)/.exec(text);
    if (folder) return { num, name: '目錄:' + folder[1].replace(/\d+$/, '') };
    if (/他站 *Σ/.test(text)) return { num, name: 'Σ:' + (card.getAttribute('data-list-board') || /(\S+) +他站/.exec(text)?.[1]) };
    if (/-{6,}/.test(text)) return { num, name: '------' };
    return { num, name: card.getAttribute('data-list-board') || /[A-Za-z][\w-]+/.exec(text.replace(/^\s*[>\d\s]+/, ''))?.[0] || text.trim() };
  });
});

// The row at the top of the list in `root`, the one the reader sees there
// (not the first row loaded, which can sit far above): its text, the number
// its card shows (as `shownRows` reads it) and how far its top sits from the
// list's top edge (negative: partly scrolled away).
const topRow = (page, root = MAIN) => page.locator(root).first().evaluate((first, on) => {
  const main = (on && [...document.querySelectorAll(on.root)].find(el => el.matches(on.layer))) || first;
  const view = main.querySelector('.listBodyView');
  const r = view.getBoundingClientRect();
  const card = [...view.querySelectorAll(':scope > .listCard')].find(c => c.textContent.trim() && c.getBoundingClientRect().bottom > r.top + 1);
  if (!card) return null;
  // Its text without the cursor mark (where PTT's cursor is, not what the row says).
  const parts = card.querySelectorAll('.listCardLine > :not(.listCardCursor)');
  const text = (parts.length ? [...parts].map(e => e.textContent).join(' ') : card.textContent).replace(/\s+/g, ' ').trim();
  const numText = card.querySelector('.listCardNum')?.textContent ??
    [...card.querySelectorAll('.listCardInfo')].map(e => e.textContent).join(' ');
  const num = /\d+/.exec(numText)?.[0] || '';
  return { text: text.slice(0, 60), num, offset: Math.round(card.getBoundingClientRect().top - r.top) };
}, { root, layer: ANY_LAYER });

// The rows fully inside the list's visible area, by their card text.
const visibleRows = (page, root = MAIN) => page.locator(root).first().evaluate(main => {
  const view = main.querySelector('.listBodyView');
  const r = view.getBoundingClientRect();
  return [...view.querySelectorAll(':scope > .listCard')].filter(c => {
    const b = c.getBoundingClientRect();
    return c.textContent.trim() && b.top >= r.top - 1 && b.bottom <= r.bottom + 1;
  }).map(c => c.textContent.replace(/\s+/g, ' ').trim().slice(0, 60));
});

// The App Bar's title and subtitle.
const appBar = async page => {
  await leftPageGone(page);
  return page.locator('#mobileAppBar').evaluate(bar => ({
    title: bar.querySelector('.mobileAppBarTitle')?.textContent.trim() || '',
    subtitle: bar.querySelector('.mobileAppBarSubtitle')?.textContent.trim() || ''
  }));
};

// The card on the real list whose board name is `name`.
const boardCard = (page, name) => page.locator(`${MAIN} .listCard[data-list-board="${name}"]`).first();
// The card on the real list whose text has `text`.
const cardWith = (page, text) => page.locator(`${MAIN} .listCard`).filter({ hasText: text }).first();

// ---- What the reader does ----------------------------------------------------

// Tap a card where the finger lands on a phone: the middle of the part of it
// the list shows. The card must already be on screen (a reader does not tap
// what they cannot see), and the list is not scrolled first.
async function tapCard(page, card) {
  const view = await page.locator(VIEW).boundingBox();
  // Rows that load meanwhile redraw the list: the card is gone for a moment.
  let box;
  await expect.poll(async () => (box = await card.boundingBox()), { message: 'the card is on the page', timeout: 5000 }).not.toBeNull();
  const top = Math.max(box.y, view.y);
  const bottom = Math.min(box.y + box.height, view.y + view.height);
  expect(bottom - top, 'the card shows on the list').toBeGreaterThan(10);
  await page.touchscreen.tap(box.x + box.width / 2, (top + bottom) / 2);
}

// Swipe the list with a finger: `dy` < 0 moves the content up (reading on
// down the list), > 0 down. Many `steps` = a slow drag; few = a fling. Either
// may fling on, as far as the timing of its events makes it; `restMs` keeps the
// finger still that long before lifting, so the list stops where the finger does.
async function swipeList(page, dy, { steps = 12, restMs = 0 } = {}) {
  const r = await page.locator(VIEW).boundingBox();
  const x = r.x + r.width / 2;
  const from = dy < 0 ? r.y + r.height - 40 : r.y + 40;
  const to = Math.max(r.y + 5, Math.min(r.y + r.height - 5, from + dy));
  await touchDrag(page, { x, y: from }, { x, y: to }, steps, { restMs });
  return to - from;
}
const flingList = (page, dy) => swipeList(page, dy, { steps: 3 });

// Swipe the list by `dy` until `until()` holds, the list at rest after each
// swipe. A swipe's length depends on the machine, so a counted number of swipes
// may stop short of what a test waits for. A list at rest may still be waiting
// for PTT: a condition on rows PTT has yet to send waits for `quiet` first, or
// the swipes run out before they arrive. Returns how many swipes it took;
// throws after `max` of them, naming `what` was awaited and what the list held.
async function swipeUntil(page, dy, until, what, { max = 10 } = {}) {
  let swipes = 0;
  while (!(await until())) {
    if (swipes === max) {
      const rows = await shownRows(page);
      throw new Error(`${what}: not after ${max} swipes of ${dy} px. The list held ${rows.length} rows, ` +
        `${JSON.stringify(rows[0])} to ${JSON.stringify(rows.at(-1))}, ` +
        `scrolled to ${Math.round(await scrollTop(page))} px with ${JSON.stringify(await topRow(page))} on top`);
    }
    await swipeList(page, dy);
    await listRests(page);
    swipes++;
  }
  return swipes;
}

// The list's scroll position.
const scrollTop = page => page.locator(VIEW).evaluate(v => v.scrollTop);

// Drag the list with the finger held down, `dy` (< 0 reads on down the
// list) in `steps` moves, two frames after each, then lift it: how far the
// list had moved under the finger at each step, as { finger, moved } (both
// positive in the direction of the drag).
async function dragFollowing(page, dy, steps = 8) {
  const session = await cdp(page);
  const r = await page.locator(VIEW).boundingBox();
  const x = r.x + r.width / 2;
  const from = dy < 0 ? r.y + r.height - 40 : r.y + 40;
  const start = await scrollTop(page);
  const samples = [];
  const touch = y => [{ x, y }];
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(from) });
  for (let i = 1; i <= steps; i++) {
    const y = from + (dy * i) / steps;
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(y) });
    await nextFrames(page, 2);
    const moved = (start - (await scrollTop(page))) * Math.sign(dy);
    samples.push({ finger: Math.abs(y - from), moved: Math.round(moved) });
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return samples;
}

// From now on, the list's scroll position at every painted frame; read it
// with `tracedScroll`. Each entry is [scrollTop, number of cards].
async function traceScroll(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(sel => {
    if (window.__scrollTrace) window.__paintedFrame.remove(window.__scrollTrace.sample);
    const trace = { frames: [] };
    trace.sample = () => {
      const view = document.querySelector(sel);
      if (view && trace.frames.length < 20000) trace.frames.push([Math.round(view.scrollTop), view.childElementCount]);
    };
    window.__scrollTrace = trace;
    window.__paintedFrame.add(trace.sample);
  }, VIEW);
}
const tracedScroll = page => page.evaluate(() => window.__scrollTrace.frames.slice());

// The list comes to rest: its scroll position and rows stay the same for
// three looks a frame apart, and the app and PTT are quiet.
async function listRests(page) {
  await page.waitForFunction(sel => new Promise(resolve => {
    const view = document.querySelector(sel);
    if (!view) return resolve(true);
    let last = '';
    let still = 0;
    let frames = 0;
    const tick = () => {
      const key = view.scrollTop + ':' + view.scrollHeight + ':' + view.childElementCount;
      still = key === last ? still + 1 : 0;
      last = key;
      if (still >= 3 || ++frames > 600) resolve(true);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), VIEW);
  await quiet(page);
}

// Fling toward the end of the list until it stays at its end, its last row
// whole by readerSees' own measure: a list resting 1 to 2 px short is not there.
async function scrollToEnd(page, { max = 60 } = {}) {
  let last = null;
  for (let i = 0; i < max; i++) {
    await flingList(page, -500);
    await listRests(page);
    const atEnd = await page.locator(VIEW).evaluate(v => {
      const card = [...v.querySelectorAll(':scope > .listCard')].filter(c => c.textContent.trim()).at(-1);
      return v.scrollTop + v.clientHeight >= v.scrollHeight - 2 &&
        (!card || card.getBoundingClientRect().bottom <= v.getBoundingClientRect().bottom + 1);
    });
    const rows = await shownRows(page);
    const now = JSON.stringify(rows[rows.length - 1]);
    if (atEnd && now === last) return i + 1;
    last = now;
  }
  throw new Error('the list never stayed at its end');
}

// Fling toward the top of the list until it stays at its top.
async function scrollToTop(page, { max = 60 } = {}) {
  let first = null;
  for (let i = 0; i < max; i++) {
    await flingList(page, 500);
    await listRests(page);
    const atTop = await page.locator(VIEW).evaluate(v => v.scrollTop <= 0);
    const rows = await shownRows(page);
    const now = JSON.stringify(rows[0]);
    if (atTop && now === first) return i + 1;
    first = now;
  }
  throw new Error('the list never stayed at its top');
}

// Pull to refresh with a finger at the top of the list.
async function pullToRefresh(page) {
  const r = await page.locator(VIEW).boundingBox();
  const x = r.x + r.width / 2;
  await touchDrag(page, { x, y: r.y + 40 }, { x, y: r.y + 320 }, 10);
}

// A pull whose finger stays down, past the refresh threshold, while
// `whileDown()` runs (PTT answering meanwhile), then lets go.
async function pullHolding(page, whileDown) {
  const session = await cdp(page);
  const r = await page.locator(VIEW).boundingBox();
  const x = r.x + r.width / 2;
  const at = dy => [{ id: 0, x, y: r.y + 40 + dy }];
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= 10; i++) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i * 25) });
  await whileDown();
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// Android's Back: the app shell hands it to the page's history
// (MainActivity: WebView goBack), which the app's history guard takes.
async function androidBack(page) {
  await page.waitForFunction(() => !!window.history.state?.pttchromeBackGuard);
  await page.goBack();
}

// Ask for PTT's help the way a phone reader does (更多, then 操作說明) and
// wait until the sheet lists every item and PTT is back on the list behind it.
async function openHelp(page) {
  await tapAt(page, page.locator('[data-key="__more"]'));
  const help = page.locator('[data-sheet="more"] [data-key="__help"]');
  await expect(help).toBeVisible();
  await waitRectStable(page, '[data-sheet="more"] [data-key="__help"]');
  await tapAt(page, help);
  await expect(page.locator('[data-sheet="help"] [data-help-item]')).toHaveCount(HELP_ITEMS.length);
  await expect.poll(async () => (await pttWhere(page)).surface, 'PTT left its help screen').not.toBe('help');
  await quiet(page);
}

// Close the help sheet with its button.
async function closeHelp(page) {
  await waitRectStable(page, '[data-sheet="help"] [data-help-close]');
  await tapAt(page, page.locator('[data-sheet="help"] [data-help-close]'));
  await expect(page.locator('[data-sheet="help"]')).toHaveCount(0);
  await quiet(page);
}

// ---- How soon ------------------------------------------------------------------

// From now on, the time of the first painted frame where `predicate(arg)`
// holds. `predicate` is a real function that runs in the page: it sees the
// page's globals and its one argument, nothing of this module. `arg` is
// plain data (Playwright serializes it); values never go into source text.
// The page rebuilds the function from its source, as Playwright does for
// `page.evaluate`. Read the time with `watched`, which waits for it.
// The time counts from this call, so it includes the gesture that follows;
// a `swipeBack` moves a watch not yet read to count from the finger lifting.
// `max`: stop watching after this many ms (then `watched` gives Infinity).
async function watchFor(page, name, predicate, { arg, max = 30000 } = {}) {
  if (typeof predicate !== 'function') throw new TypeError('watchFor takes a function, not source text');
  await page.evaluate(({ name, src, arg, max }) => {
    const test = new Function('return (' + src + ')')();
    const start = performance.now();
    window.__watch = window.__watch || {};
    window.__watchClock = window.__watchClock || {};
    window.__watch[name] = null;
    // `from`: the time counted from; null while a swipe's finger is down,
    // when a frame where the predicate holds does not count yet.
    const clock = { from: start };
    const tick = () => {
      // Watched again under the same name: this loop ends.
      if (window.__watchClock[name] !== clock) return;
      let ok = false;
      try { ok = !!test(arg); } catch { ok = false; }
      if (ok && clock.from !== null) window.__watch[name] = Math.round(performance.now() - clock.from);
      else if (performance.now() - (clock.from ?? start) < max) requestAnimationFrame(tick);
      else window.__watch[name] = Infinity;
    };
    clock.restart = () => {
      if (window.__watch[name] === null) return;
      window.__watch[name] = null;
      requestAnimationFrame(tick);
    };
    window.__watchClock[name] = clock;
    requestAnimationFrame(tick);
  }, { name, src: predicate.toString(), arg, max });
}
async function watched(page, name) {
  await expect.poll(() => page.evaluate(name => window.__watch?.[name], name), { timeout: 35000 }).not.toBeNull();
  return page.evaluate(name => {
    delete window.__watchClock[name];
    return window.__watch[name];
  }, name);
}

// Board-list positions shown run on without a gap or a repeat (the number
// column is the 1-based position, board.c#brdlist_renderer); article
// numbers likewise.
function expectContiguous(rows) {
  const nums = rows.map(r => r.num).filter(n => /^\d+$/.test(n)).map(Number);
  const repeats = nums.filter((n, i) => nums.indexOf(n) !== i);
  expect(repeats, 'numbers shown twice').toEqual([]);
  const gaps = nums.slice(1).map((n, i) => [nums[i], n]).filter(([a, b]) => b !== a + 1);
  expect(gaps, 'gaps between consecutive rows').toEqual([]);
  return nums;
}

// ---- More of what the reader sees and does ----------------------------------

// The text of the page on top (an article's body), '' while it is blank.
const pageSees = page => page.evaluate(() => window.__pageSees());
// The home dashboard on top: { layer, boards, firstOffset } or null.
const homeSees = page => page.evaluate(() => window.__homeSees());

// Tap the part of a card the finger lands on: the middle of `part` (a
// selector inside the card, such as '.listCardBoard' or '.listCardDate'),
// which must show on the list. Without a part, the card's middle.
// The card may be on the real list or on a list revealed by Back (a layer).
async function tapCardPart(page, card, part) {
  if (!part) return tapCard(page, card);
  const view = await card.locator('xpath=ancestor::*[contains(concat(" ", @class, " "), " listBodyView ")]').boundingBox();
  const box = await card.locator(part).first().boundingBox();
  expect(box, `the card shows its ${part}`).not.toBeNull();
  const top = Math.max(box.y, view.y);
  const bottom = Math.min(box.y + box.height, view.y + view.height);
  expect(bottom - top, `the card's ${part} shows on the list`).toBeGreaterThan(4);
  await page.touchscreen.tap(box.x + Math.min(box.width / 2, 60), (top + bottom) / 2);
}

// Tap an element the reader sees (a 好讀我的最愛 button, a toolbar key) in
// its middle.
async function tapAt(page, locator) {
  await expect(locator).toBeVisible();
  await require('./sheet_rest').sheetAtRest(locator);
  const box = await locator.boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

// A fast fling with a finger: `dy` px (< 0 reads on down the list, > 0
// toward its top) at `speed` px/s, the touch events stamped 8 ms apart the
// way a phone's touchscreen reports them, so the browser starts its inertial
// scroll at that speed (the #360 fling probe's gesture).
async function flingFast(page, dy, { speed = 9000 } = {}) {
  const session = await cdp(page);
  const r = await page.locator(VIEW).boundingBox();
  const x = r.x + r.width / 2;
  const from = dy < 0 ? r.y + r.height - 40 : r.y + 40;
  const to = Math.max(r.y + 5, Math.min(r.y + r.height - 5, from + dy));
  const dt = 0.008;
  const n = Math.max(3, Math.round(Math.abs(to - from) / (speed * dt)));
  const t0 = Date.now() / 1000;
  const point = i => [{ id: 0, x, y: from + ((to - from) * i) / n }];
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', timestamp: t0, touchPoints: point(0) });
  for (let i = 1; i <= n; i++)
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: t0 + i * dt, touchPoints: point(i) });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: t0 + (n + 1) * dt, touchPoints: [] });
}

// Android's WebView while a finger scrolls a list or its fling runs: the
// compositor overwrites any scroll position the page writes (measured on an
// Android 14 emulator, docs/easy-reading-list.md "A pure shift does not
// write scrollTop"). Emulated as the #360 fling probe did: once the reader
// has touched the screen, a write to a list's scroll position within 60 ms
// of the list's last scroll event is dropped. Returns how many were dropped
// so far.
async function androidScrollWrites(page) {
  await page.evaluate(() => {
    if (window.__androidWrites) return;
    const state = { dropped: 0, last: 0, touched: false };
    window.__androidWrites = state;
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    const list = el => el?.classList?.contains('listBodyView');
    const flinging = el => list(el) && state.touched && performance.now() - state.last < 60;
    document.addEventListener('scroll', e => { if (list(e.target)) state.last = performance.now(); }, { capture: true, passive: true });
    document.addEventListener('touchstart', () => { state.touched = true; }, { capture: true, passive: true });
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) {
        if (flinging(this)) { state.dropped++; return; }
        desc.set.call(this, v);
      }
    });
    for (const name of ['scrollTo', 'scrollBy']) {
      const original = Element.prototype[name];
      Element.prototype[name] = function (...args) {
        if (flinging(this)) { state.dropped++; return; }
        return original.apply(this, args);
      };
    }
  });
}
const droppedScrollWrites = page => page.evaluate(() => window.__androidWrites?.dropped ?? 0);

// The right swipe that leaves an article: a finger from the left edge across
// the page, at reading speed, then lifted. The reader waits from the lift, so
// every watch not yet read (`watchFor`) counts from the page's `touchend`, not
// from before this simulated finger moved. A page already showing by then
// (the drag reveals it) reads as the first frame after the lift.
async function swipeBack(page) {
  const session = await cdp(page);
  const { width } = page.viewportSize();
  const bar = await page.locator('#mobileAppBar').boundingBox();
  // Near the article's top, on its header and body: a short article shows
  // the next-article card below its body, where a swipe does not leave.
  const y = (bar ? bar.y + bar.height : 0) + 50;
  const at = x => [{ id: 0, x, y }];
  await page.evaluate(() => {
    const clocks = Object.values(window.__watchClock || {});
    for (const clock of clocks) {
      clock.from = null;
      clock.restart();
    }
    window.__liftAt = null;
    // The event's own time, the clock `performance.now` reads: a page busy
    // when the finger lifts is counted too.
    addEventListener('touchend', e => {
      window.__liftAt = e.timeStamp;
      for (const clock of clocks) clock.from = e.timeStamp;
    }, { capture: true, once: true });
  });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(20) });
  for (let i = 1; i <= 8; i++) {
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(20 + ((width - 60) * i) / 8) });
    await nextFrames(page, 1);
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => page.evaluate(() => window.__liftAt),
    { message: 'the page saw the swiping finger lift, where Back\'s time counts from' }).not.toBeNull();
}

module.exports = {
  PHONE, MAIN, VIEW, BOARD_LAYER, ANY_LAYER, ON_TOP, usePhone,
  bootPhonePtt, reconnectPhonePtt, boardListQuiet, articleListQuiet, pttRows, pttWhere, pttPolls, pollHintText, POLL_HINT,
  setLatency, setSerial, setDelivery, firstArrival, setFavorites, holdPtt, releasePtt, holdFrom, stopLimits, stopHandoffLimit, heldAnswers, keysOnMenu, sentCount, sentSince, quiet,
  readerSees, leftPageGone, shownRows, topRow, visibleRows, appBar, boardCard, cardWith,
  tapCard, swipeList, flingList, swipeUntil, scrollTop, dragFollowing, traceScroll, tracedScroll, listRests, scrollToEnd, scrollToTop, pullToRefresh, pullHolding, androidBack, openHelp, closeHelp,
  watchFor, watched, expectContiguous,
  homeQuiet, pageSees, homeSees, tapCardPart, tapAt, flingFast, androidScrollWrites, droppedScrollWrites, swipeBack
};
