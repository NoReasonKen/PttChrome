// The board groups (分組討論區, #229) through easy reading on a phone: the home
// dashboard's entrance opens PTT's class root (Ctrl+Z c) as an easy-reading
// board list, a class row opens its board list, a board row opens the board,
// and Back returns one level at a time down to home. Every page change stacks:
// the page left stays a live layer that an edge swipe reveals at once. The
// native grid guard (helpers/native_grid_guard.js, installed by bootOffline)
// fails the test if any native frame is painted on the way.
//
// The class root is drawn from board.c#choose_board IN_CLASSROOT (header_lines
// 7, each row `"          %s%s"` with `%7d%c%s` then a 40-cell description
// and the BMs, the footer only), in the shape PTT shows: classes, then boards
// with an unread mark and a link row. BM ids are invented.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline, waitScreenSettled } = require('../helpers/replay');
const { drawMainMenu } = require('../helpers/main_menu');
const { drawFavorites, drawArticleList } = require('../helpers/home_screens');
const { startCapture, peekCapture, takeCapture } = require('../helpers/capture');
const { touchDrag } = require('../helpers/real_input');
const { waitRectStable } = require('../helpers/layout');
const { MAIN, boardListEngaged, dashboardVisible } = require('../helpers/stack_routes');

const ZA_FAV = '\x1af';
const ZA_CLASS = '\x1ac';
const LEFT = '\x1b[D';
const FAVS = [{ name: 'Board1', desc: '測試看板 1', unread: false }];

const REV = '\x1b[7m';
const OFF = '\x1b[0m';
const width = (s) => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
const padCells = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));
const at = (row, col) => '\x1b[' + row + ';' + (col || 1) + 'H';

async function feed(page, data) {
  await page.evaluate((data) => {
    let out = '';
    for (const ch of data) {
      const c = ch.charCodeAt(0);
      if (c < 0x80) {
        out += ch;
        continue;
      }
      out += String.fromCharCode(window.lib.u2bArray[2 * c]) + String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
    }
    window.__app.onData(out);
  }, data);
}

// The class root's rows: unread mark (two cells), description (40 cells) and
// BM. Classes have no mark; 5 is a board with unread articles, 6 a link row.
const CLASS_ROOT = [
  ['  ', '市民廣場     報告站長 PTT咬我', ''],
  ['  ', '臺灣大學     臺大, 臺大, 臺大', 'bmOne'],
  ['  ', '政治大學     政大, 政大, 政大', 'bmTwo'],
  ['  ', '國家研究院   政治, 文學, 學術', 'bmThree'],
  ['ˇ', '[推廣] 看板資訊公佈欄', 'bmFour/bmFive'],
  ['  ', '      --> 即時熱門看板 <--', ''],
];
const ROOT_CARDS = CLASS_ROOT.map((_, i) => '#' + (i + 1));

// board.c#choose_board IN_CLASSROOT: title, six rows of art, the rows from row
// 7 with PTT's cursor at col 10, and the footer.
async function drawClassRoot(page, cursor) {
  let d = '\x1b[H\x1b[2J';
  d += at(1) + REV + padCells('【分類看板】                     批踢踢實業坊', 80) + OFF;
  d += at(4) + '     ︿︿︿︿︿︿︿︿                               ║ ◣◢███▼▼▼║';
  CLASS_ROOT.forEach(([mark, desc, bm], i) => {
    const num = String(i + 1).padStart(7, ' ') + ' ' + mark;
    d += at(8 + i) + ' '.repeat(10) + (i + 1 === cursor ? '>' + num.slice(1) : num) + padCells(desc, 40) + bm;
  });
  d += at(24) + REV + padCells(' 分類看板  (m)加入最愛 (v)已讀/未讀 (t)標記 (y)只列最愛     (←)回上層 (h)說明', 79) + OFF;
  d += at(7 + cursor, 11);
  await feed(page, d);
  await waitScreenSettled(page, { 0: '分類看板', 23: '分類看板' });
}

// A class's board list (看板列表, board.c#brdlist_renderer): one board and one
// group, PTT's cursor on `cursor`.
const CLASS_LIST = [
  ['TestBoard', '測試 ◎測試看板'],
  ['SubGroup', '群組 Σ子群組'],
];
async function drawClassList(page, cursor) {
  let d = '\x1b[H\x1b[2J';
  d += at(1) + REV + padCells('【看板列表】                     批踢踢實業坊', 80) + OFF;
  d += at(2) + '[y]只列最愛 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁';
  d += at(3) + REV + padCells('   編號   看  板       類別   中   文   敘   述               人氣 板   主', 80) + OFF;
  CLASS_LIST.forEach(([name, desc], i) => {
    const head = String(i + 1).padStart(7, ' ') + '   ';
    d += at(4 + i) + (i + 1 === cursor ? '>' + head.slice(1) : head) + name.padEnd(13, ' ') + desc;
  });
  d += at(24) + REV + padCells(' 看板列表  (m)加入最愛 (v)已讀/未讀 (t)標記                 (←)回上層 (h)說明', 79) + OFF;
  d += at(3 + cursor);
  await feed(page, d);
  await waitScreenSettled(page, { 0: '看板列表', 23: '看板列表' });
}

// A class's group announcement (Read()'s board note for the class's group
// board): a full screen and the standard pause bar, the cursor at its end.
async function drawAnnouncement(page) {
  let d = '\x1b[H\x1b[2J';
  d += at(2) + '        國家研究院公告';
  d += at(5) + '    歡迎來到國家研究院';
  const bar = '▄'.repeat(15);
  d += at(24) + '\x1b[1;37;44m' + padCells(bar + ' 請按任意鍵繼續 ' + bar, 79) + OFF;
  d += at(24, 80);
  await feed(page, d);
  await waitScreenSettled(page, { 23: '請按任意鍵繼續' });
}

// Keys the app sent since the last take, once they end with `tail`. Its Ctrl+L
// (\f, ask PTT to repaint) is dropped: every step here answers with a full
// screen anyway.
async function sent(page, tail) {
  await expect.poll(() => peekCapture(page)).toContain(tail);
  return (await takeCapture(page)).replace(/\f/g, '');
}

const cardsIn = (page, root) => page.locator(`${root} .listCard[data-list-board]`).evaluateAll(
  cards => cards.map(card => card.dataset.listBoard));
const BOARD_LAYER = '[data-stack-layer="boardList"]:not([data-stack-parked])';
const HOME_LAYER = '[data-stack-layer="home"][data-main-view-page="home"]';

// An easy-reading board list fills its rows itself: past its last row PTT
// clamps the jump (stuff.c#search_num), which tells the list its end.
async function answerFill(page, draw, last) {
  expect(await sent(page, '\r')).toBe(String(last + 1) + '\r');
  await draw(page, last);
  await boardListEngaged(page);
}

// A board list's Back: PTT's cursor is first synced to the selected row
// (`selected`) when the fill left it elsewhere, then ← goes out.
async function answerBack(page, draw, selected) {
  await expect.poll(() => peekCapture(page)).toMatch(/\x1b\[D|\r/);
  let keys = (await takeCapture(page)).replace(/\f/g, '');
  if (!keys.includes(LEFT)) {
    expect(keys).toBe(selected + '\r');
    await draw(page, selected);
    keys = await sent(page, LEFT);
  }
  expect(keys).toBe(LEFT);
}

// A right edge swipe across the main page.
async function edgeSwipe(page) {
  const main = await waitRectStable(page, MAIN);
  const y = main.top + main.height / 2;
  await touchDrag(page, { x: 20, y }, { x: page.viewportSize().width - 20, y }, 12);
}

async function homeWithFavorites(page) {
  await bootOffline(page, ptt, { favoritesFetch: true });
  await ptt.applyPrefs(page, { refreshMinIntervalSec: 0 });
  await startCapture(page);
  await drawMainMenu(page);
  await expect.poll(() => peekCapture(page)).toContain(ZA_FAV);
  await drawFavorites(page, FAVS);
  await expect.poll(() => peekCapture(page)).toContain('q');
  await takeCapture(page);
  await drawMainMenu(page);
  await dashboardVisible(page);
}

// Home's entrance opens the class root, shown as an easy-reading board list
// over the dashboard. PTT's cursor ends on the last row (the fill's probe).
async function openClassRoot(page) {
  await homeWithFavorites(page);
  await page.locator('#homeDashboard [data-home-board-groups]').tap();
  expect(await sent(page, ZA_CLASS)).toBe(ZA_CLASS);
  await drawClassRoot(page, 1);
  await answerFill(page, drawClassRoot, CLASS_ROOT.length);
  await expect(page.locator('#homeDashboard')).toHaveCount(0);
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(ROOT_CARDS);
}

// Tap row `num` of the class root: PTT's cursor is synced to it, then Enter.
async function openRootRow(page, num) {
  await page.locator(`${MAIN} .listCard[data-list-board="#${num}"] .listCardBody`).tap();
  expect(await sent(page, num + '\r')).toBe(num + '\r');
  await drawClassRoot(page, num);
  expect(await sent(page, '\r')).toBe('\r');
}

test('board groups: home → class root → a class → a board, then Back one level at a time to home', async ({ page }) => {
  await openClassRoot(page);
  await expect(page.locator(`${MAIN} .listCard[data-list-board="#2"]`)).toContainText('臺灣大學');
  await expect(page.locator(`${MAIN} .listCard[data-list-board="#5"]`)).toContainText('看板資訊公佈欄');
  await expect(page.locator(`${MAIN} .listCard[data-list-board="#6"]`)).toContainText('即時熱門看板');

  // A class row opens its board list over the class root.
  await openRootRow(page, 2);
  await drawClassList(page, 1);
  await answerFill(page, drawClassList, CLASS_LIST.length);
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(['TestBoard', 'SubGroup']);
  await expect(page.locator('[data-stack-layer]:not([data-stack-parked])')).toHaveCount(0, { timeout: 10000 });

  // A board row opens the board.
  await page.locator(`${MAIN} .listCard[data-list-board="TestBoard"] .listCardBody`).tap();
  expect(await sent(page, '1\r')).toBe('1\r');
  await drawClassList(page, 1);
  expect(await sent(page, '\r')).toBe('\r');
  await drawArticleList(page, 'TestBoard', [[1, ' '], [2, ' ']]);
  await page.waitForFunction(() => window.__app.listSession.state === 'active' && window.__app.commandQueue.idle);
  await takeCapture(page);

  // Back to the class's board list.
  await ptt.sendKey(page, 'ArrowLeft');
  await expect.poll(() => peekCapture(page)).toContain(LEFT);
  await takeCapture(page);
  await drawClassList(page, 1);
  await boardListEngaged(page);
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(['TestBoard', 'SubGroup']);

  // An edge swipe goes back to the class root, which shows from its layer at once.
  await edgeSwipe(page);
  await expect(page.locator(BOARD_LAYER)).toBeVisible();
  expect(await cardsIn(page, BOARD_LAYER)).toContain('#2');
  await answerBack(page, drawClassList, 1);
  await drawClassRoot(page, 2);
  await boardListEngaged(page);
  await expect(page.locator(BOARD_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(ROOT_CARDS);
  expect(await peekCapture(page)).toBe('');

  // An edge swipe from the class root reveals the dashboard at once and goes home.
  await edgeSwipe(page);
  await expect(page.locator(HOME_LAYER)).toBeVisible();
  await answerBack(page, drawClassRoot, 2);
  await drawMainMenu(page);
  await dashboardVisible(page);
  await expect(page.locator(HOME_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator('#homeDashboard [data-home-board-groups]')).toBeVisible();
});

test('board groups: a class that shows its group announcement first still opens over the class root', async ({ page }) => {
  await openClassRoot(page);
  await openRootRow(page, 4);
  // Read() shows the group's announcement; the board note skip answers it.
  await drawAnnouncement(page);
  expect(await sent(page, ' ')).toBe(' ');
  await drawClassList(page, 1);
  await answerFill(page, drawClassList, CLASS_LIST.length);
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(['TestBoard', 'SubGroup']);
  await expect(page.locator('[data-stack-layer]:not([data-stack-parked])')).toHaveCount(0, { timeout: 10000 });

  // The class root stayed under it.
  await edgeSwipe(page);
  await expect(page.locator(BOARD_LAYER)).toBeVisible();
  expect(await cardsIn(page, BOARD_LAYER)).toContain('#4');
  await answerBack(page, drawClassList, 1);
  await drawClassRoot(page, 4);
  await boardListEngaged(page);
  await expect(page.locator(BOARD_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(ROOT_CARDS);
});

test('board groups: a board opened from a class root row opens over the class root', async ({ page }) => {
  await openClassRoot(page);
  await openRootRow(page, 5);
  await drawArticleList(page, 'BoardInfo', [[1, ' '], [2, ' ']]);
  await page.waitForFunction(() => window.__app.listSession.state === 'active' && window.__app.commandQueue.idle);
  await takeCapture(page);

  await edgeSwipe(page);
  await expect(page.locator(BOARD_LAYER)).toBeVisible();
  expect(await cardsIn(page, BOARD_LAYER)).toContain('#5');
  expect(await sent(page, LEFT)).toBe(LEFT);
  await drawClassRoot(page, 5);
  await boardListEngaged(page);
  await expect(page.locator(BOARD_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(ROOT_CARDS);
});

// ---- The mailbox opened over a board group's list (#325) ----
// PTT keeps no path to a nested board list: after the mailbox it is in the
// mailbox list, and Ctrl+Z reaches only the class root. Back from the mailbox
// shows the class's list at once from its layer, while the app brings PTT back
// by the route the stack knows: Ctrl+Z c, the class row's number jump, its
// name checked, then → into it. PTT here answers by itself from now on; its
// title rows carry 你有新信件, so the inbox lists the new-mail item.
const NEW_MAIL_TITLE = '【看板列表】          你有新信件          批踢踢實業坊';
const MAIL_ROWS = [
  [1, ' ', '10/28', 'alice', '◇ 週末聚餐的時間'],
  [2, '+', '11/12', 'erin', '◇ 借書的事情'],
];

// PTT answering every key the app sends from now on: the class root (its rows
// in `rootOrder`, CLASS_ROOT's indexes), a class's list, the mailbox list.
// `start`: the surface PTT shows and its cursor (a class's list's last row by
// default).
async function answerByItself(page, start = null) {
  await takeCapture(page);
  await page.evaluate(({ root, list, mails, title, start }) => {
    const app = window.__app;
    const REV = '\x1b[7m';
    const OFF = '\x1b[0m';
    const width = (s) => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
    const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));
    const at = (row, col) => '\x1b[' + row + ';' + (col || 1) + 'H';
    const encode = (text) => [...text].map((ch) => {
      const c = ch.charCodeAt(0);
      return c < 0x80 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
    }).join('');
    const state = window.__groupServer = { surface: 'list', cursor: list.length, ...start, rootOrder: root.map((_, i) => i), keys: [] };
    const rootFrame = () => {
      let d = '\x1b[H\x1b[2J' + at(1) + REV + pad('【分類看板】          你有新信件          批踢踢實業坊', 80) + OFF;
      state.rootOrder.forEach((index, i) => {
        const [mark, desc, bm] = root[index];
        const num = String(i + 1).padStart(7, ' ') + ' ' + mark;
        d += at(8 + i) + ' '.repeat(10) + (i + 1 === state.cursor ? '>' + num.slice(1) : num) + pad(desc, 40) + bm;
      });
      d += at(24) + REV + pad(' 分類看板  (m)加入最愛 (v)已讀/未讀 (t)標記 (y)只列最愛     (←)回上層 (h)說明', 79) + OFF;
      return d + at(7 + state.cursor, 11);
    };
    const listFrame = () => {
      let d = '\x1b[H\x1b[2J' + at(1) + REV + pad(title, 80) + OFF;
      d += at(2) + '[y]只列最愛 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁';
      d += at(3) + REV + pad('   編號   看  板       類別   中   文   敘   述               人氣 板   主', 80) + OFF;
      list.forEach(([name, desc], i) => {
        const head = String(i + 1).padStart(7, ' ') + '   ';
        d += at(4 + i) + (i + 1 === state.cursor ? '>' + head.slice(1) : head) + name.padEnd(13, ' ') + desc;
      });
      d += at(24) + REV + pad(' 看板列表  (m)加入最愛 (v)已讀/未讀 (t)標記                 (←)回上層 (h)說明', 79) + OFF;
      return d + at(3 + state.cursor);
    };
    const mailFrame = () => {
      let d = '\x1b[H\x1b[2J' + at(1) + REV + pad('【郵件選單】              你有新信件              看板《TestBoard》', 80) + OFF;
      d += at(2) + '[←]離開 [→]閱讀 [R]回信 [x]轉寄 [d]刪除 [^P]寄信 [h]說明';
      d += at(3) + REV + pad('  編號   日 期 作 者          信  件  標  題', 60) + '[外信:開] (容量:2/200篇) ' + OFF;
      mails.forEach(([num, mark, date, from, subject]) => {
        d += at(3 + num) + (num === state.cursor ? '>' : ' ') + String(num).padStart(5) + ' ' + mark + ' ' + date.padEnd(6) + from.padEnd(15) + subject;
      });
      d += at(24) + REV + pad(' 信件列表  (R)回信 (x)站內轉寄 (d)刪信 (^P)寄發新信', 70) + '(h)說明 ' + OFF;
      return d + at(3 + state.cursor, 1);
    };
    const frames = { root: rootFrame, list: listFrame, mail: mailFrame };
    const counts = { root: () => state.rootOrder.length, list: () => list.length, mail: () => mails.length };
    const press = (rest) => {
      const jump = /^(\d+)\r/.exec(rest);
      if (jump) {
        state.cursor = Math.min(Math.max(1, Number(jump[1])), counts[state.surface]());
        return rest.slice(jump[0].length);
      }
      for (const [key, act] of [
        ['\x1am', () => Object.assign(state, { surface: 'mail', cursor: mails.length })],
        ['\x1ac', () => Object.assign(state, { surface: 'root', cursor: 1 })],
        ['\x1b[C', () => { if (state.surface === 'root' && root[state.rootOrder[state.cursor - 1]][1].startsWith('臺灣大學')) Object.assign(state, { surface: 'list', cursor: 1 }); }],
        ['\x1b[D', () => { if (state.surface === 'list') Object.assign(state, { surface: 'root', cursor: state.rootOrder.indexOf(1) + 1 }); }],
        ['\x1b[4~', () => { state.cursor = counts[state.surface](); }],
        ['\x1b[1~', () => { state.cursor = 1; }],
      ]) {
        if (rest.startsWith(key)) {
          act();
          return rest.slice(key.length);
        }
      }
      const esc = /^\x1b\[[0-9;]*[~A-Za-z]/.exec(rest);
      return rest.slice(esc ? esc[0].length : 1);
    };
    window.__stubWSSent = (data) => {
      state.keys.push(data);
      let rest = data.replace(/\f/g, '');
      while (rest) rest = press(rest);
      setTimeout(() => app.onData(encode(frames[state.surface]())), 20);
    };
  }, { root: CLASS_ROOT, list: CLASS_LIST, mails: MAIL_ROWS, title: NEW_MAIL_TITLE, start });
}

const groupKeys = (page) => page.evaluate(() => window.__groupServer.keys.join('').replace(/\f/g, ''));
const stackKinds = (page) => page.evaluate(() => window.__app.navigationStack.stack.pages.map((p) => p.kind));
const mailListShown = (page) => page.waitForFunction(() => {
  const app = window.__app;
  const ls = app.listSession;
  return ls.state === 'active' && ls._renderMode === 'buffer' && ls.isMailList() && app.commandQueue.idle &&
    !app.buf._settleTimer && !document.querySelector('[data-stack-layer]:not([data-stack-parked])');
});

// From the class root, the class on row 2 is open, PTT answers by itself, and
// the new-mail item opened the mailbox over the class's list.
async function mailboxOverClass(page) {
  await openClassRoot(page);
  await openRootRow(page, 2);
  await drawClassList(page, 1);
  await answerFill(page, drawClassList, CLASS_LIST.length);
  await answerByItself(page);
  // The title row's 你有新信件 raises the new-mail item.
  await page.evaluate(() => window.__stubWSSent('\f'));
  await page.locator('.messageInboxInline [data-inbox-bell]').tap();
  await page.locator('.messageInboxInline [data-inbox-open-mail]').tap();
  await mailListShown(page);
  expect(await stackKinds(page)).toEqual(['home', 'boardList', 'boardList', 'articleList']);
  await page.evaluate(() => { window.__groupServer.keys = []; });
}

test('the mailbox over a class\'s list: Back shows that list at once, and PTT is brought back by its route from the class root', async ({ page }) => {
  await mailboxOverClass(page);
  await ptt.sendKey(page, 'ArrowLeft');
  await expect(page.locator(BOARD_LAYER)).toBeVisible();
  expect(await cardsIn(page, BOARD_LAYER)).toEqual(['TestBoard', 'SubGroup']);
  await boardListEngaged(page);
  await expect(page.locator(BOARD_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(['TestBoard', 'SubGroup']);
  expect(await groupKeys(page)).toMatch(/^(\x1b\[D)?\x1ac2\r\x1b\[C/);
  expect(await page.evaluate(() => window.__groupServer.surface)).toBe('list');
  expect(await stackKinds(page)).toEqual(['home', 'boardList', 'boardList']);

  // The class root is still below it, as PTT has it.
  await edgeSwipe(page);
  await expect(page.locator(BOARD_LAYER)).toBeVisible();
  expect(await cardsIn(page, BOARD_LAYER)).toContain('#2');
  await boardListEngaged(page);
  await expect(page.locator(BOARD_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(ROOT_CARDS);
  expect(await page.evaluate(() => window.__groupServer.surface)).toBe('root');
});

test('the mailbox over a class\'s list: a class row that moved on the class root is found by its name', async ({ page }) => {
  await mailboxOverClass(page);
  // 臺灣大學 moved from row 2 to row 3.
  await page.evaluate(() => { window.__groupServer.rootOrder = [0, 2, 1, 3, 4, 5]; });
  await ptt.sendKey(page, 'ArrowLeft');
  await boardListEngaged(page);
  await expect(page.locator(BOARD_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(['TestBoard', 'SubGroup']);
  expect(await groupKeys(page)).toMatch(/\x1ac2\r3\r\x1b\[C/);
  expect(await page.evaluate(() => window.__groupServer.surface)).toBe('list');
});

test('the mailbox over a class\'s list: a class gone from the class root keeps that list, with PTT not following', async ({ page }) => {
  await mailboxOverClass(page);
  // 臺灣大學 is gone.
  await page.evaluate(() => { window.__groupServer.rootOrder = [0, 2, 3, 4, 5]; });
  await ptt.sendKey(page, 'ArrowLeft');
  // The route ends where PTT is, on the class root: PTT did not follow the
  // Back, so the class's list stays shown with the message, as after any
  // Back PTT does not follow (#346).
  await expect.poll(() => page.evaluate(() => window.__groupServer.surface)).toBe('root');
  await expect(page.locator('.ListHint')).toContainText(/PTT 沒有跟著回到這一頁|PTT did not follow/, { timeout: 10000 });
  await expect(page.locator(BOARD_LAYER)).toBeVisible();
  expect(await cardsIn(page, BOARD_LAYER)).toEqual(['TestBoard', 'SubGroup']);
  expect(await groupKeys(page)).not.toContain('\x1b[C');
});

test('the mailbox over the class root itself: Back shows it at once, and PTT is brought back by Ctrl+Z c', async ({ page }) => {
  await openClassRoot(page);
  await answerByItself(page, { surface: 'root', cursor: CLASS_ROOT.length });
  // The title row's 你有新信件 raises the new-mail item.
  await page.evaluate(() => window.__stubWSSent('\f'));
  await page.locator('.messageInboxInline [data-inbox-bell]').tap();
  await page.locator('.messageInboxInline [data-inbox-open-mail]').tap();
  await mailListShown(page);
  expect(await stackKinds(page)).toEqual(['home', 'boardList', 'articleList']);
  await page.evaluate(() => { window.__groupServer.keys = []; });

  await ptt.sendKey(page, 'ArrowLeft');
  await expect(page.locator(BOARD_LAYER)).toBeVisible();
  expect(await cardsIn(page, BOARD_LAYER)).toEqual(ROOT_CARDS);
  await boardListEngaged(page);
  await expect(page.locator(BOARD_LAYER)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(() => cardsIn(page, MAIN)).toEqual(ROOT_CARDS);
  expect(await groupKeys(page)).toMatch(/^(\x1b\[D)?\x1ac/);
  expect(await groupKeys(page)).not.toContain('\x1b[C');
  expect(await page.evaluate(() => window.__groupServer.surface)).toBe('root');
  expect(await stackKinds(page)).toEqual(['home', 'boardList']);
});
