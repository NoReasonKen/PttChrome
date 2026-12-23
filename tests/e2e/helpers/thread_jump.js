const { expect } = require('@playwright/test');
const ptt = require('./ptt');
const { bootOffline, waitScreenSettled } = require('./replay');
const { recordSends } = require('./step_sends');

// Controlled PTT boundary for same-thread jumps (#65), derived from upstream
// mbbsd/read.c: thread() scans at most THREAD_SEARCH_RANGE (500) records from
// the cursor and keeps the cursor when it finds nothing; from inside an article
// `[` and `=` then read the same article again and `]` returns to the list.
// select_read (`S`) lists the thread with the cursor on its last entry,
// read_cmd_quit (`←`) leaves the results with the cursor on the same article,
// and every key sequence ending in `\f` repaints the whole screen. The
// application, its parsers, rendering, command queue and input stay real.
const THREAD = '[Talk] Far topic';
const FAR_BOARD = [
  { num: 1, author: 'alice', title: THREAD, date: '9/01' },
  { num: 40, author: 'bob', title: 'Re: ' + THREAD, date: '9/10' },
  { num: 600, author: 'carol', title: 'Re: ' + THREAD, date: '10/20' },
  { num: 1150, author: 'dave', title: 'Re: ' + THREAD, date: '11/30' }
];

// The same thread with a reply 30 records before its last one: from there,
// PTT's first-in-thread jump lands on that reply, the nearest reply it passes
// with the original beyond its range.
const NEAR_REPLY_BOARD = [...FAR_BOARD, { num: 1120, author: 'erin', title: 'Re: ' + THREAD, date: '11/29' }];

// Boot easy reading on article `open` of a 1200-article board 'Test', whose
// thread articles are `thread`.
// `delay`: how long the server takes to answer, so intermediate states last.
// `fromList`: start on the article list, the cursor on `open`, and open it
// from there with article-list easy reading, so the list is its lower page.
// `nextArticle`: the next-article card at the end of each article.
// `legacy`: every list under the legacy caption 文章選讀, as PTT shows them
// (cassette cchat-list-search); only the title row tells results apart.
// `beforeOpen`: runs on the list before `open` is opened from it.
// `longTitle`: the board's title row never shows its name (state.longTitle).
// `stayOnList`: with `fromList`, stay on the list, `open` selected, unopened.
// An article of `thread` may carry its list row's read `mark` (default `+`,
// unread; opening it reads it) and recommendation `score`, and `comments`
// (pushes after its AID line, which `url` adds). A tagged article (`t`) shows
// the tag mark `D` in place of its read mark.
// An article's `headerTitle` is the title its own header shows, when it
// differs from its list row's (PTT's title edit, bbs.c edit_title, changes
// only the list's title; the file's header keeps the old one).
// A `local` article is a post saved on the site only: its header labels the
// board 站內. An article's `price` is what the price search (`A`) compares.
// `fillerTitle`: the title of every other article, `{num}` its number.
// On the full list, PTT's searches narrow it to results (read.c
// select_read): `/` title, `a` author, `Z` push count, `A` price, `G` mark
// (`m` marked, `s` solved), `S` the cursor article's subject, Backspace
// thread starters; a prompt-less one lands at once. Results are queried
// again on every frame, so a changed article joins or leaves them. `Q` on the
// list shows the cursor article's info box (bbs.c view_postinfo).
async function bootThreadBoard(page, { open = 600, delay = 80, size = 1200, fromList = false, stayOnList = false, nextArticle = false, legacy = false, thread = FAR_BOARD, beforeOpen = null, fillerTitle = '[Talk] Filler {num}', longTitle = false } = {}) {
  await bootOffline(page, ptt, { nextArticle });
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await page.evaluate(({ thread, size, open, delay, fromList, legacy, fillerTitle, longTitle }) => {
    const app = window.__app;
    const encode = text => [...text].map(ch => {
      const c = ch.charCodeAt(0);
      return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
    }).join('');
    const articles = [];
    for (let num = 1; num <= size; num++) {
      articles.push(thread.find(a => a.num === num) ||
        { num, author: 'filler', title: fillerTitle.replace('{num}', num), date: '10/01' });
    }
    const subject = title => title.replace(/^(?:Re: )+/, '');
    const PAGE = 20;
    // surface: article | info | list | listInfo | authorPrompt | searchPrompt |
    // markReadPrompt | boardPrompt | box (a pressanykey message over the list,
    // `state.box`) | notice (read.c select_read's answer that nothing matched,
    // on the last row); `refuseSearch`: every search prompt answered with
    // that notice, as when PTT turns a search down; `filter`: the subject the
    // results show, `byAuthor`: the author they show (`a`), `preds`: the other searches' conditions
    // ({ kind, value }), `prompt`: the search prompt open ({ kind, label });
    // `longTitle`: the board's description is too long for the list's title
    // row to keep its right part (看板《Test》/系列《Test》, menu.c
    // showtitle): from the start (the boot option), or set later, as when a
    // moderator lengthens it.
    const state = {
      surface: fromList ? 'list' : 'article', filter: null, byAuthor: null, preds: [], prompt: null, typed: '', cursor: open, longTitle,
      open: articles[open - 1], line: 1, currtitle: articles[open - 1].title
    };
    const filtered = () => state.filter != null || state.byAuthor != null || state.preds.length > 0;
    const MATCH = {
      title: (a, value) => a.title.toLowerCase().includes(value.toLowerCase()),
      push: (a, value) => (a.score || 0) >= Number(value),
      price: (a, value) => (a.price || 0) >= Number(value),
      mark: (a, value) => (a.mark || '').toLowerCase() === value,
      newPost: a => !a.title.startsWith('Re: ')
    };
    // A search within results narrows them further (read.c keeps its filters).
    const view = () => articles.filter(a => (state.filter == null || subject(a.title) === state.filter) &&
      (state.byAuthor == null || a.author === state.byAuthor) && state.preds.every(p => MATCH[p.kind](a, p.value)));
    // The search prompts (read.c ask_filter_predicate), with the key that opens each.
    const PROMPTS = { '/': ['title', '搜尋標題: '], Z: ['push', '搜尋推文數高於多少 (<0則搜噓文數): '], A: ['price', '搜尋價格高於多少的文章: '], G: ['mark', '搜尋標記(m/s)(未輸入則取消): '] };
    const width = text => [...text].reduce((n, ch) => n + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);
    // The results number their own entries.
    const ownNumbers = () => filtered();
    // The article's AID, from its file name (aids.c fn2aidu, aidu2aidc).
    const AIDC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
    const aidOf = a => {
      let aidu = (1790000000 + a.num * 3600) * 4096 + a.num, out = '';
      for (let i = 0; i < 8; i++, aidu = Math.floor(aidu / 64)) out = AIDC[aidu % 64] + out;
      return out;
    };
    const threadMove = (key) => {
      const list = view();
      const pos = state.cursor;
      const step = key === ']' ? 1 : -1;
      const want = subject(state.currtitle);
      let jump = 500, amatch = -1, ln;
      for (ln = pos + step; ln > 0 && ln <= list.length && --jump > 0; ln += step) {
        const title = list[ln - 1].title;
        if (key === '=') {
          if (title === want) break;
          if (title.slice(4) === want) { amatch = ln; jump = 500; }
        } else if (subject(title) === want) break;
      }
      if (jump <= 0 || ln <= 0 || ln > list.length) ln = amatch === -1 ? pos : amatch;
      return ln;
    };
    // Reading an article marks it read (bbs.c readdoent's type character).
    const READ_MARK = { '+': ' ', '~': ' ', M: 'm' };
    const openCursor = () => {
      state.open = view()[state.cursor - 1];
      state.open.mark = READ_MARK[state.open.mark ?? '+'] ?? state.open.mark;
      state.currtitle = state.open.title;
      state.surface = 'article';
      state.line = 1;
    };
    // A post saved on the site only (`local`) labels its board 站內, not 看板
    // (include/common.h STR_POST2).
    const boardLabel = a => (a.local ? '站內' : '看板');
    // `lines`: a long article, optionally with its normal header and wrapping rows.
    const BODY = app.buf.rows - 1;
    // Article `num` was posted at 1790000000 + num hours (its file name); its
    // header shows that time as ctime in Taipei time.
    const postTime = a => {
      const utc = new Date((1790000000 + a.num * 3600 + 8 * 3600) * 1000).toUTCString();
      const [weekday, day, month, year, time] = utc.replace(',', '').split(' ');
      return `${weekday} ${month} ${String(+day).padStart(2)} ${time} ${year}`;
    };
    const urlLine = a => `※ 文章網址: https://www.ptt.cc/bbs/Test/M.${1790000000 + a.num * 3600}.A.${a.num.toString(16).toUpperCase().padStart(3, '0')}.html`;
    // `url`: the article ends with its AID line, as ptt.cc's do.
    const bodyLine = (a, n) => {
      if (a.withHeader) {
        if (n === 1) return `作者  ${a.author} (${a.author}) ${boardLabel(a)} Test`;
        if (n === 2) return `標題  ${a.headerTitle ?? a.title}`;
        if (n === 3) return `時間  ${postTime(a)} #${a.num}`;
        if (n === 4) return '';
      }
      if (a.wrapBody && n > 5 && n < a.lines) return `Line ${n} of article ${a.num}.`.padEnd(78, ' wrapped text');
      return a.url && n === a.lines ? urlLine(a)
        : n === (a.withHeader ? 5 : 1) ? `Body of article ${a.num} by ${a.author}.` : `Line ${n} of article ${a.num}.`;
    };
    const listRow = (article, index, cursor) => {
      const num = String(ownNumbers() ? index : article.num).padStart(7);
      const glyph = article.title.startsWith('Re: ') ? 'R: ' + subject(article.title) : '□ ' + article.title;
      const text = `${num} ${article.tagged ? 'D' : article.mark ?? '+'}${String(article.score ?? '').padStart(2)}${article.date.padStart(5)} ${article.author.padEnd(13)}${glyph}`;
      return cursor ? '>' + text.slice(1) : text;
    };
    const frame = () => {
      let rows, cursor = [app.buf.rows, 80];
      if (state.surface === 'article' || state.surface === 'info') {
        const a = state.open;
        const status = '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ';
        // `headerless`: the author removed the header rows; the body starts on top.
        if (a.lines) {
          const end = Math.min(a.lines, state.line + BODY - 1);
          const pages = Math.ceil(a.lines / BODY);
          const pageNo = Math.ceil(end / BODY);
          rows = { [BODY]: `  瀏覽 第 ${pageNo}/${pages} 頁 (${Math.floor(end * 100 / a.lines)}%)  目前顯示: 第 ${String(state.line).padStart(2, '0')}~${end} 行  (y)回應(X%)推文(h)說明(←)離開 ` };
          for (let n = state.line; n <= end; n++) rows[n - state.line] = bodyLine(a, n);
        } else rows = a.headerless ? { 0: `Body of article ${a.num} by ${a.author}.`, ...(a.url && { 2: urlLine(a) }), [BODY]: status } : {
          0: `作者  ${a.author} (${a.author}) ${boardLabel(a)} Test`,
          1: `標題  ${a.headerTitle ?? a.title}`,
          2: `時間  ${postTime(a)} #${a.num}`,
          4: `Body of article ${a.num} by ${a.author}.`,
          ...(a.url && { 6: urlLine(a) }),
          ...Object.fromEntries((a.comments || []).map((text, i) => [7 + i, text.padEnd(67) + ' 10/20 12:00'])),
          [BODY]: status
        };
        // Q: the post info box over the page (bbs.c view_postinfo).
        if (state.surface === 'info') {
          rows[10] = '│ ' + urlLine(a).slice(2);
          rows[BODY] = '請按任意鍵繼續';
        }
      } else {
        const list = view();
        const top = Math.floor((state.cursor - 1) / PAGE) * PAGE + 1;
        rows = {
          // PTT's own left part (板主: with an ASCII colon, bbs.c#readtitle)
          // is what tells a title row without its right part.
          0: '【板主:test】  ' + (state.longTitle ? '這個看板的描述非常非常長'.repeat(2)
            : '[測試] 一般描述  ' + (filtered() ? '系列《Test》' : '看板《Test》')),
          1: '[←]離開 [→]閱讀 [^P]發表文章 [b]備忘錄',
          2: '  編號    日 期 作  者       文  章  標  題',
          [BODY]: (legacy ? ' 文章選讀 ' : filtered() ? ' 系列文章 ' : ' 文章列表 ') +
            ' (y)回應 (X)推文 (←)離開 '
        };
        for (let i = 0; i < PAGE && top + i <= list.length; i++) {
          rows[3 + i] = listRow(list[top + i - 1], top + i, top + i === state.cursor);
        }
        cursor = [4 + state.cursor - top, 1];
        if (state.surface === 'authorPrompt') {
          rows[BODY] = '搜尋作者: ' + state.typed;
          cursor = [app.buf.rows, 11 + state.typed.length];
        }
        if (state.surface === 'searchPrompt') {
          rows[BODY] = state.prompt.label + state.typed;
          cursor = [app.buf.rows, width(state.prompt.label) + state.typed.length + 1];
        }
        // Q on the list: the cursor article's info box over it.
        if (state.surface === 'listInfo') {
          rows[10] = '│ ' + urlLine(list[state.cursor - 1]).slice(2);
          rows[BODY] = '請按任意鍵繼續';
        }
        // `v` (bbs.c b_mark_read_unread) asks on the last rows.
        if (state.surface === 'markReadPrompt') {
          rows[BODY - 1] = '設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] ' + state.typed;
          cursor = [BODY, 52 + state.typed.length];
        }
        // CompleteBoard (bbs.c do_select → namecomplete) asks on the second row.
        if (state.surface === 'boardPrompt') {
          rows[1] = '請輸入看板名稱(按空白鍵自動搜尋): ' + state.typed;
          cursor = [2, 33 + state.typed.length];
        }
        // A search PTT turned down: its notice on the last row.
        if (state.surface === 'notice') {
          rows[BODY] = '找不到符合條件的文章';
          cursor = [app.buf.rows, 1];
        }
        // A pressanykey box over the list (read.c#select_by_aid → vmsg).
        if (state.surface === 'box') {
          rows[BODY - 1] = state.box;
          rows[BODY] = '                    請按任意鍵繼續';
          cursor = [app.buf.rows, 1];
        }
      }
      let data = '\x1b[2J';
      for (const [index, text] of Object.entries(rows)) {
        const inverse = ['list', 'listInfo', 'authorPrompt', 'searchPrompt', 'boardPrompt', 'box', 'notice'].includes(state.surface) && [0, 2].includes(Number(index));
        const encoded = encode(text);
        data += `\x1b[${Number(index) + 1};1H${inverse ? '\x1b[7m' + encoded.padEnd(80) : encoded}\x1b[0m`;
      }
      return data + `\x1b[${cursor[0]};${cursor[1]}H`;
    };
    const TOKEN = /\x1b\[[0-9;]*[A-Za-z~]|\d+\r|s\w+\r|#[\w-]{8}\r|[\s\S]/g;
    const apply = token => {
      const list = view();
      // Leaving the box redraws the list (FULLUPDATE), the cursor on the article.
      if (state.surface === 'info' || state.surface === 'listInfo') {
        state.surface = 'list';
        return;
      }
      // Any key closes the box or the notice; the list is drawn again.
      if (state.surface === 'box' || state.surface === 'notice') {
        state.surface = 'list';
        return;
      }
      // The author search lists the author's articles, the cursor on the last.
      if (state.surface === 'authorPrompt') {
        if (!token.endsWith('\r')) return void (state.typed += token);
        state.typed += token.slice(0, -1);
        state.byAuthor = state.typed;
        state.typed = '';
        state.surface = 'list';
        state.cursor = view().length;
        return;
      }
      // A search prompt: its answer lists the results, the cursor on the last;
      // an empty one cancels.
      if (state.surface === 'searchPrompt') {
        if (!token.endsWith('\r')) return void (state.typed += token);
        const value = (state.typed + token.slice(0, -1)).trim();
        state.typed = '';
        state.surface = state.refuseSearch && value ? 'notice' : 'list';
        if (state.surface === 'notice') return;
        if (!value || (state.prompt.kind === 'mark' && !['m', 's'].includes(value.toLowerCase()))) return;
        state.preds.push({ kind: state.prompt.kind, value: value.toLowerCase() });
        state.cursor = view().length;
        return;
      }
      // `v` then V marks every article read, W those up to the cursor; the
      // list is drawn again either way.
      if (state.surface === 'markReadPrompt') {
        if (token !== '\r') return void (state.typed += token);
        const answer = state.typed.toLowerCase();
        state.typed = '';
        state.surface = 'list';
        const upTo = answer === 'v' ? list.length : answer === 'w' ? list[state.cursor - 1].num : 0;
        for (const article of list) if (article.num <= upTo) article.mark = READ_MARK[article.mark ?? '+'] ?? article.mark;
        return;
      }
      // `s`, then the board's name: this board's full list, as PTT has it now,
      // the cursor where it was.
      if (state.surface === 'boardPrompt') {
        if (!token.endsWith('\r')) return void (state.typed += token);
        state.typed = '';
        state.surface = 'list';
        state.filter = state.byAuthor = null;
        return;
      }
      // `s<board>⏎` (the next-article card's route): this board's list, the
      // cursor where it was. An author search stays, as an older recording
      // showed; live PTT now leaves it, as upstream's set_board() does
      // (protocol §8.1). Kept so the routes still tell the results by their
      // title and leave them before # (#372).
      if (/^s\w+\r$/.test(token)) {
        state.surface = 'list';
        state.filter = null;
        state.preds = [];
        return;
      }
      if (state.surface === 'article') {
        const lines = state.open.lines;
        if (token === 'Q') {
          state.surface = 'info';
          return;
        }
        if (lines && ['\x1b[6~', ' ', '\x1b[C'].includes(token)) state.line = Math.max(1, Math.min(state.line + BODY, lines - BODY + 1));
        else if (lines && token === '\x1b[5~') state.line = Math.max(1, state.line - BODY);
        else if (token === '\x1b[D') state.surface = 'list';
        else if ('[]='.includes(token)) {
          const ln = threadMove(token);
          if (ln !== state.cursor) { state.cursor = ln; openCursor(); }
          else if (token === ']') state.surface = 'list';
          else openCursor();
        }
        return;
      }
      if (token === '\x1b[D') {
        if (filtered()) {
          const article = list[state.cursor - 1];
          state.filter = state.byAuthor = null;
          state.preds = [];
          state.cursor = view().indexOf(article) + 1;
        }
      } else if (token === 'a') {
        state.surface = 'authorPrompt';
      } else if (PROMPTS[token]) {
        state.surface = 'searchPrompt';
        state.prompt = { kind: PROMPTS[token][0], label: PROMPTS[token][1] };
      } else if (token === '\x08') {
        state.preds.push({ kind: 'newPost', value: '' });
        state.cursor = view().length;
      } else if (token === 'Q') {
        state.surface = 'listInfo';
      } else if (token === 'v') {
        state.surface = 'markReadPrompt';
      } else if (token === 's') {
        state.surface = 'boardPrompt';
      } else if (/^#[\w-]{8}\r$/.test(token)) {
        // read.c#select_by_aid: search results (MODE_SELECT) refuse # with a
        // box; the full list has one when the board has no such article.
        const at = list.findIndex(a => aidOf(a) === token.slice(1, 9));
        if (filtered()) {
          state.surface = 'box';
          state.box = '此狀態下無法使用搜尋文章代碼(AID)功能';
          window.__threadRefused = (window.__threadRefused || 0) + 1;
        } else if (at >= 0) state.cursor = at + 1;
        else {
          state.surface = 'box';
          state.box = '找不到這個文章代碼(AID)，可能是文章已消失，或是你找錯看板了';
        }
      } else if (token === 'S') {
        state.filter = subject(list[state.cursor - 1].title);
        state.cursor = view().length;
      } else if (/^\d+\r$/.test(token)) {
        state.cursor = Math.min(Math.max(1, parseInt(token, 10)), list.length);
      } else if ('[]='.includes(token)) state.cursor = threadMove(token);
      // `t` tags the selected article, or untags it, and moves to the next.
      else if (token === 't') {
        const article = view()[state.cursor - 1];
        article.tagged = !article.tagged;
        state.cursor = Math.min(view().length, state.cursor + 1);
      }
      else if (token === '\r' || token === '\x1b[C') openCursor();
      else if (token === '\x1b[5~') state.cursor = Math.max(1, state.cursor - PAGE);
      else if (token === '\x1b[6~') state.cursor = Math.min(list.length, state.cursor + PAGE);
      else if (token === '\x1b[A') state.cursor = Math.max(1, state.cursor - 1);
      else if (token === '\x1b[B') state.cursor = Math.min(list.length, state.cursor + 1);
    };
    window.__threadSent = [];
    window.__stubWSSent = bytes => {
      window.__threadSent.push(bytes);
      for (const token of bytes.match(TOKEN) || []) if (token !== '\f') apply(token);
      setTimeout(() => app.onData(frame()), delay);
    };
    // `row(article, index)`: the list row PTT draws for it now, unselected.
    window.__threadServer = { state, frame, articles, aidOf, row: (article, index) => listRow(article, index, false) };
    app.onData(frame());
  }, { thread, size, open, delay, fromList, legacy, fillerTitle, longTitle });
  // Steps assert what they sent through helpers/step_sends.js.
  await recordSends(page);
  if (fromList) {
    await listActive(page);
    if (stayOnList) return;
    if (beforeOpen) await beforeOpen(page);
    await ptt.sendKey(page, 'Enter');
    await expect.poll(() => page.locator('.main').first().innerText()).toContain(`Body of article ${open} by`);
    await expect.poll(() => page.evaluate(() => window.__app.commandQueue.idle)).toBe(true);
  } else {
    await waitScreenSettled(page, thread.find(a => a.num === open)?.headerless ? { 0: `Body of article ${open} by` } : { 2: '#' + open });
    await page.evaluate(() => window.__app.easyReading.enterEasyReading());
  }
  // The real screen: a cover may still be up over it.
  await expect(page.locator('.main:not([data-stack-layer])')).toHaveClass(/articleHorizontalGestures/);
}

const listActive = page => page.waitForFunction(() => {
  const app = window.__app;
  return app.buf.pageState === 2 && app.listSession.state === 'active' && app.commandQueue.idle && !app.buf._settleTimer;
});

// What the reader sees on every frame: the App Bar title, the progress bar,
// and the text of the topmost screen at the middle of the reading area.
async function watchScreen(page) {
  await page.evaluate(() => {
    const seen = window.__threadSeen = [];
    const sample = () => {
      const main = document.querySelector('.main');
      const box = main?.getBoundingClientRect();
      // A layer revealed under a sliding page and the underlay are inert, and
      // both take no pointer, which hit testing passes through; both still
      // cover what lies below them. A prepared list stays transparent, so it
      // keeps passing hit testing through.
      const inert = [...document.querySelectorAll('[data-stack-layer][inert], .stackUnderlay[inert]')];
      const covers = [...document.querySelectorAll('.stackUnderlay, [data-stack-layer]:not([data-stack-parked])')];
      const pointer = covers.map(el => el.style.pointerEvents);
      inert.forEach(el => { el.inert = false; });
      covers.forEach(el => { el.style.pointerEvents = 'auto'; });
      // The real screen slides sideways on its way out: the middle of the window.
      const top = box && document.elementFromPoint(window.innerWidth / 2, box.top + box.height / 2);
      inert.forEach(el => { el.inert = true; });
      covers.forEach((el, i) => { el.style.pointerEvents = pointer[i]; });
      // The drawer closing over the screen is not the screen.
      if (top?.closest('[data-article-drawer]')) return requestAnimationFrame(sample);
      const entry = {
        title: document.querySelector('#mobileAppBar .mobileAppBarTitle')?.textContent || '',
        busy: !!document.querySelector('[data-key="__busy"]'),
        // Text content: a screen just attached skips its chunks
        // (content-visibility) until its first rendering, before any paint.
        screen: (top?.closest('.main')?.textContent || '').slice(0, 400),
        // A live layer of the page stack, or the real screen.
        layer: top?.closest('[data-stack-layer]')?.dataset.stackLayer || (top?.closest('.stackUnderlay') ? 'underlay' : null),
        cards: !!top?.closest('.main:not([data-stack-layer])')?.querySelector('.listCard'),
        // The text size it is painted at: PTT's own grid mirrored on the real
        // screen is scaled down to fit, an easy-reading page is not.
        font: top?.closest('.main') ? getComputedStyle(top.closest('.main')).fontSize : null
      };
      const last = seen[seen.length - 1];
      if (!last || ['title', 'busy', 'screen', 'layer', 'cards', 'font'].some(key => last[key] !== entry[key])) seen.push(entry);
      if (!window.__threadSeenStop) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

// Stops after the next two frames, so the frame that shows the last change
// is sampled.
async function stopWatching(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.evaluate(() => {
    window.__threadSeenStop = true;
    return window.__threadSeen;
  });
}

const sent = page => page.evaluate(() => window.__threadSent);
const server = page => page.evaluate(() => ({ ...window.__threadServer.state, open: window.__threadServer.state.open.num }));

module.exports = { THREAD, FAR_BOARD, NEAR_REPLY_BOARD, bootThreadBoard, listActive, watchScreen, stopWatching, sent, server };
