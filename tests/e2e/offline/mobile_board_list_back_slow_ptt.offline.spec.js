// Back out of a board list while PTT answers slowly (#518). PTT follows the
// page Back revealed, and nothing more is sent to it: on the main menu Enter
// runs the item under PTT's cursor (menu.c#menu_cmd_enter), so a leftover key
// would open a page the reader never asked for under the one they see.
//
// The routes: 分組討論區, and a class under it, from the home dashboard; and
// 原生我的最愛 entered with easy reading off, then shown in easy reading. Each
// list has several rows, so its background read leaves PTT's cursor on another
// row than the one marked: Back then moves the cursor first (`1` Enter), asks
// for a redraw when that takes over 250 ms, and only then sends ←.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootPhonePtt, setLatency, tapAt, cardWith, androidBack, quiet, boardListQuiet, pttWhere, keysOnMenu, sentCount, sentSince,
  homeSees, readerSees
} = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');

const GROUP = 'Group001 分類001';
const FAVORITES = ['Plain', 'Extra', 'More'];
const WORLD = {
  home: { favorites: FAVORITES }, boardSize: 30,
  lists: { [GROUP]: ['Other', 'Second', 'Third'], 'Group002 分類002': ['Another'] }
};

const ENTER = {
  '分組討論區': async page => {
    await tapAt(page, page.locator('[data-home-board-groups]'));
    await listShown(page, 'Group002');
  },
  'a class of 分組討論區': async page => {
    await ENTER['分組討論區'](page);
    await tapAt(page, cardWith(page, 'Group001'));
    await listShown(page, 'Other');
  },
  '原生我的最愛 shown in easy reading': async page => {
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await ptt.sendKey(page, 'f');
    await ptt.sendKey(page, 'Enter');
    await expect.poll(() => pttWhere(page)).toMatchObject({ surface: 'boardList', depth: 1 });
    await quiet(page);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await listShown(page, 'Plain');
  }
};

async function listShown(page, text) {
  await expect.poll(async () => (await readerSees(page)).rows.join('|')).toContain(text);
  await boardListQuiet(page);
  await quiet(page);
}

// The keys sent since send number `from` after the ← that made PTT leave the
// list, a bare Ctrl-L apart.
const keysAfterLeaving = (page, from) => page.evaluate(n => {
  const log = window.__phonePtt.state.log.slice(n).map(l => l.keys.replace(/\f/g, '')).filter(Boolean);
  return log.slice(log.indexOf('\x1b[D') + 1);
}, from);

// One Back: the page below shows, PTT follows to it, and nothing is left over.
async function backTo(page, below, latency) {
  const from = await sentCount(page);
  const runs = await page.evaluate(() => window.__phonePtt.state.menuRuns.length);
  await androidBack(page);
  if (below.atOnce !== false) await below.shows(page);
  // Longer than the 5 s a Back waits for PTT before it says PTT did not follow.
  // sleep-ok: observation window for a late key; no signal says none will come
  await page.waitForTimeout(5 * latency + 6000);
  const keys = JSON.stringify(await sentSince(page, from));
  const late = (await keysAfterLeaving(page, from)).filter(k => k !== below.cursorMove);
  expect(late, `nothing for the list left is sent once PTT left it (sent: ${keys})`).toEqual([]);
  expect(await keysOnMenu(page, from), `no key reaches PTT's main menu (sent: ${keys})`).toEqual([]);
  expect(await page.evaluate(n => window.__phonePtt.state.menuRuns.slice(n), runs), 'no item of the main menu runs').toEqual([]);
  expect(await pttWhere(page), `PTT is on the page the reader sees (sent: ${keys})`).toMatchObject(below.ptt);
  await below.shows(page);
  expect(await page.evaluate(() => !!window.__app.navigationStack.handoff), 'the Back has ended').toBe(false);
  expect(await recordedHints(page)).toEqual([]);
}

const HOME = {
  shows: page => expect.poll(async () => (await homeSees(page))?.boards).toEqual(FAVORITES),
  ptt: { surface: 'menu', depth: 0 }
};
const GROUPS = {
  shows: page => expect.poll(async () => (await readerSees(page)).rows.join('|')).toContain('Group002'),
  ptt: { surface: 'boardList', depth: 1 },
  // PTT's cursor goes to the row marked in the list revealed.
  cursorMove: '1\r'
};

for (const latency of [30, 300, 1000]) {
  for (const [name, enter] of Object.entries(ENTER)) {
    test(`Back from ${name}, PTT at ${latency} ms an answer: PTT follows and gets no key after it`, async ({ page }) => {
      test.setTimeout(90000);
      await bootPhonePtt(page, WORLD);
      // The page opens quickly: a slow open has limits of its own (#446).
      await enter(page);
      await recordHints(page);
      await setLatency(page, latency);
      if (name.startsWith('a class')) await backTo(page, GROUPS, latency);
      // Easy reading was off on the way in: the dashboard has no layer.
      await backTo(page, name.startsWith('原生') ? { ...HOME, atOnce: false } : HOME, latency);
    });
  }
}
