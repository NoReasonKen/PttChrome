// Shared steps of the board-list journeys 3, 4 and 6 (tests/e2e/usage/README.md):
// the board lists of the controlled PTT (helpers/phone_ptt.js) they walk
// several levels deep, and what the reader does on them (open a row, press
// Back, pull to refresh), each checked against what the reader must see.
const { expect } = require('./fixtures');
const {
  MAIN, readerSees, shownRows, topRow, appBar, boardCard, cardWith, tapCard, swipeList, listRests,
  androidBack, holdPtt, releasePtt, heldAnswers, watchFor, watched, pttRows, pttWhere, expectContiguous, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS } = require('./journey');
const INVARIANTS = require('../helpers/reader_invariants').BOUNDS;

const pad3 = n => String(n).padStart(3, '0');

// A board list of `size` rows of boards `<prefix>NNN`, with `opener` (a
// group 'Σ:<name>' or a folder '目錄:<title>') at row `at` when given.
function levelList(prefix, size, opener = null, at = 12) {
  return Array.from({ length: size }, (_, i) => (opener && i === at - 1 ? opener : `${prefix}${pad3(i + 1)}`));
}

// 分類看板 six levels deep: the root (twelve classes), a class's 看板列表 with
// the group Chat, and inside it the groups Lv4, Lv5 and Lv6, each a list of
// 40 rows with the next group at row 12 (the last level has none). pttbbs
// nests group boards without a limit (board.c: a group board opens another
// class list).
const CLASS_ROOT = Array.from({ length: 12 }, (_, i) => `Group${pad3(i + 1)} 分類${pad3(i + 1)}`);
const DEEP_CLASS = CLASS_ROOT[2];
const CLASS_PATH = {
  root: CLASS_ROOT,
  lists: {
    [DEEP_CLASS]: levelList('Board', 40, 'Σ:Chat'),
    Chat: levelList('Chat', 40, 'Σ:Lv4'),
    Lv4: levelList('LvFour', 40, 'Σ:Lv5'),
    Lv5: levelList('LvFive', 40, 'Σ:Lv6'),
    Lv6: levelList('LvSix', 40)
  },
  // What the reader taps at each level, the card's locator by its text or
  // board, and the first row of the list it opens.
  steps: [
    { open: page => cardWith(page, DEEP_CLASS.split(' ')[0]), first: 'Board001' },
    { open: page => boardCard(page, 'Chat'), first: 'Chat001' },
    { open: page => boardCard(page, 'Lv4'), first: 'LvFour001' },
    { open: page => boardCard(page, 'Lv5'), first: 'LvFive001' },
    { open: page => boardCard(page, 'Lv6'), first: 'LvSix001' }
  ]
};

// 原生我的最愛 five levels deep: the root and four nested 目錄 folders, the
// most pttbbs allows (fav.h FAV_MAXDEPTH 5, fav.c#fav_stack_push_fav).
const FAV_PATH = {
  root: levelList('Fav', 40, '目錄:ShelfB'),
  lists: {
    ShelfB: levelList('ShelfTwo', 30, '目錄:ShelfC'),
    ShelfC: levelList('ShelfThree', 30, '目錄:ShelfD'),
    ShelfD: levelList('ShelfFour', 30, '目錄:ShelfE'),
    ShelfE: levelList('ShelfFive', 30)
  },
  steps: [
    { open: page => cardWith(page, 'ShelfB'), first: 'ShelfTwo001' },
    { open: page => cardWith(page, 'ShelfC'), first: 'ShelfThree001' },
    { open: page => cardWith(page, 'ShelfD'), first: 'ShelfFour001' },
    { open: page => cardWith(page, 'ShelfE'), first: 'ShelfFive001' }
  ]
};

// What the reader sees satisfies `cond` (a page expression over `s`, the
// result of window.__readerSees()), and is not blank.
const seesWhere = cond => `(() => { const s = window.__readerSees(); return !s.blank && s.rows.length > 0 && (${cond}); })()`;

// The reader taps `card`: its page slides in and shows a row with `firstRow`
// within the open bound (draft C2), and comes to rest.
async function openRow(page, card, firstRow) {
  await watchFor(page, 'open', seesWhere(`s.rows.some(r => r.includes(${JSON.stringify(firstRow)}))`));
  await tapCard(page, card);
  const ms = await watched(page, 'open');
  expect(ms, `the opened page shows its rows within ${BOUNDS.OPEN_MS} ms of the tap`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await listRests(page);
  return ms;
}

// The list the reader is on shows PTT's list from its first row: the rows on
// screen are PTT's first rows, in PTT's order, numbered from 1 without a
// gap, none twice.
async function expectListFromTop(page, what) {
  const ptt = await pttRows(page);
  const rows = await shownRows(page);
  expect(rows.length, `${what}: rows show`).toBeGreaterThan(3);
  expect(rows.map(r => r.name), `${what}: PTT's rows in PTT's order`).toEqual(ptt.slice(0, rows.length));
  expect(rows[0].num, `${what}: the first row is PTT's first`).toBe('1');
  expectContiguous(rows);
  expect(await topRow(page), `${what}: the first row shows at the top`).toMatchObject({ offset: 0 });
}

// What the reader left: the rows they see, the top row's place, the App Bar.
const leaving = async page => ({ sees: await readerSees(page), top: await topRow(page) });

// The reader moves the list a little down with a slow drag (about three
// rows), so a Back must also bring back where they were, not only which list.
async function scrollALittle(page) {
  await swipeList(page, -160, { steps: 20 });
  await listRests(page);
}

// A board (not a folder or a group) wholly on screen, near the middle of
// what the reader sees.
async function boardInView(page) {
  const names = await page.locator(MAIN).first().evaluate(main => {
    const view = main.querySelector('.listBodyView');
    const r = view.getBoundingClientRect();
    return [...view.querySelectorAll(':scope > .listCard[data-list-board]')].filter(c => {
      const b = c.getBoundingClientRect();
      return b.top >= r.top && b.bottom <= r.bottom && !/目錄|Σ/.test(c.textContent);
    }).map(c => c.getAttribute('data-list-board'));
  });
  expect(names.length, 'boards show on the list').toBeGreaterThan(2);
  return names[Math.floor(names.length / 2)];
}

// The reader presses Back with PTT not answering: the page left shows again
// within the Back bound (CONCEPTS.md "Every page change stacks": at once,
// not from PTT), the same rows at the same place and the App Bar as it was.
// Then PTT answers, and nothing moves.
async function backTo(page, left, what) {
  await holdPtt(page);
  await watchFor(page, 'back', seesWhere(`s.rows[0] === ${JSON.stringify(left.sees.rows[0])}`));
  await androidBack(page);
  const ms = await watched(page, 'back');
  expect(ms, `${what}: Back shows it within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`).toBeLessThanOrEqual(BOUNDS.BACK_SHOWN_MS);
  const shown = await readerSees(page);
  expect(shown.rows, `${what}: Back shows the rows the reader left`).toEqual(left.sees.rows);
  expect(shown.title, `${what}: the App Bar is the page's again`).toBe(left.sees.title);
  await expect.poll(() => heldAnswers(page), `${what}: PTT's answer to Back is held`).toBeGreaterThan(0);

  // Soft from here: the journey walks on, so one run shows every step that
  // fails.
  await releasePtt(page);
  await listRests(page);
  const settled = await readerSees(page);
  const soft = expect.configure({ soft: true });
  soft(settled.rows, `${what}: once PTT answers, the same rows`).toEqual(left.sees.rows);
  soft(await topRow(page), `${what}: at the same place`).toEqual(left.top);
  const rows = await shownRows(page);
  soft(new Set(rows.map(r => r.name)).size, `${what}: no row twice`).toBe(rows.length);
}

// The 讀取中 pill (bottom right) shows now.
const loadingShown = page => page.evaluate(() => {
  const pill = document.querySelector('.ListLoadingHint');
  return !!pill && pill.isConnected && pill.style.display !== 'none';
});

// Once PTT and the app are quiet, 讀取中 clears within the bound after PTT's
// last answer (docs/easy-reading-list.md fast-fail budget).
async function expectLoadingClears(page, what) {
  await quiet(page);
  await expect.poll(() => loadingShown(page), {
    message: `${what}: 讀取中 clears within ${INVARIANTS.LOADING_AFTER_ANSWER_MS} ms once PTT has answered`,
    timeout: INVARIANTS.LOADING_AFTER_ANSWER_MS
  }).toBe(false);
}

// PTT's board list at `depth` (1: the list the reader started on) changes
// meanwhile: boards added, removed, renamed. pttbbs draws a board list from
// the copy it loaded (board.c: nbrd, read again only when brdnum <= 0), so
// PTT itself shows the change only once it reloads that list: the keyword
// search `/`⏎ (board_cmd_search_keyword, the refresh) and the return from a
// folder or group to it (board_enter_fav_folder, board_enter_group). A
// number jump, a page key or the return from a board (board_enter_normal)
// redraw the copy. Until then the change waits here. (For 原生我的最愛 the
// change stands for anything such a reload shows: fav.c loads the favorites
// at login.)
const changePttList = (page, depth, { add = [], remove = [], rename = {}, insertAt = null } = {}) =>
  page.evaluate(({ depth, change }) => {
    const ptt = window.__phonePtt;
    if (!ptt.pending) {
      ptt.pending = {};
      const reload = d => {
        const list = ptt.state.stack[d - 1];
        const changes = ptt.pending[d];
        if (!list || !changes) return;
        delete ptt.pending[d];
        for (const { add, remove, rename, insertAt } of changes) {
          const rows = list.rows.filter(r => !remove.includes(r)).map(r => rename[r] || r);
          if (insertAt == null) rows.push(...add);
          else rows.splice(insertAt, 0, ...add);
          list.rows = rows;
        }
        list.cursor = Math.min(list.cursor, list.rows.length);
      };
      const send = window.__stubWSSent;
      window.__stubWSSent = bytes => {
        const s = ptt.state;
        const n = s.stack.length;
        if (s.surface === 'keyword' && bytes.includes('\r')) reload(n);
        else if (s.surface === 'boardList') {
          const slash = bytes.indexOf('/');
          if (slash >= 0 && bytes.indexOf('\r', slash) > slash && s.stack[n - 1].kind !== 'hot') reload(n);
          if (n > 1 && (bytes.includes('\x1b[D') || bytes === 'q')) reload(n - 1);
        }
        return send(bytes);
      };
    }
    (ptt.pending[depth] = ptt.pending[depth] || []).push(change);
  }, { depth, change: { add, remove, rename, insertAt } });

// #418: after a board-list pull-to-refresh the 讀取中 pill never clears.
// The journey's 讀取中 check is its own test, marked to fail for #418; the
// tests that walk the other refresh steps call this at their end. It requires
// the checker found the pill outliving PTT's answer, and takes that finding
// (and any later one of its kind) off the checker's list, so those tests pass
// on dev. Once #418 is fixed this fails: remove it and its calls.
async function setAsideIssue418(page) {
  const found = await page.evaluate(() => {
    const kinds = ['loadingAfterAnswer', 'loadingNeverClears'];
    const list = window.__readerInvariants.violations;
    const known = list.filter(v => kinds.includes(v.kind));
    for (const v of known) list.splice(list.indexOf(v), 1);
    list.push = (...vs) => Array.prototype.push.apply(list, vs.filter(v => !kinds.includes(v.kind)));
    return known.length;
  });
  expect(found, '#418 no longer shows (讀取中 cleared after the refresh): remove setAsideIssue418').toBeGreaterThan(0);
}

// The hint the app flashes over the list, while it shows.
const hintShown = () => `(() => { const h = document.querySelector('.ListHint'); return !!h && h.isConnected && h.style.opacity !== '0' && h.style.display !== 'none' && h.textContent.trim().length > 0; })()`;

module.exports = {
  MAIN, CLASS_PATH, FAV_PATH, levelList, seesWhere, openRow, expectListFromTop, leaving, scrollALittle, boardInView, backTo,
  loadingShown, expectLoadingClears, setAsideIssue418, changePttList, hintShown, pttWhere, appBar
};
