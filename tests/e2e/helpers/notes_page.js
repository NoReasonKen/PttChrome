// The page of a board's still entry screen (進板畫面, #547) on the controlled phone
// (helpers/phone_ptt.js). PTT sends its first screen alone (helpers/entry_screen.js),
// so the page is whole at once (helpers/local_page.js).
const { expect } = require('@playwright/test');
const local = require('./local_page');

const { BOARD, OTHER } = local;
const own = local.localPage({
  doc: 'notes', more: '__boardNotes', title: 'boardNotes_title', controller: 'boardNotes', kind: 'notes'
});

// The first code names no board; the second names the board Other.
const TEXT = [
  '', '\x1b[1;33m  Welcome to the Topics board\x1b[m', '',
  '  The rules of this board are in {aid:12}.',
  '  Those of the other board are in {aid:7@Other}.', '',
  '  Be kind to each other, and look for an answer before you ask a new question.'
];
// More lines than PTT's screen of a phone has rows, a code in its last sentence there.
const LONG = [...TEXT, '', ...Array.from({ length: 80 }, (_, i) => `  ${i + 1}. A rule of this board that every reader knows by heart already.`)];
// A frame around a picture, coloured cells and all.
const row = (left, cells, right) => `\x1b[1;36m  ${left}${cells}\x1b[1;36m${right}\x1b[m`;
const DRAWING = [
  row('╔', '═'.repeat(34), '╗'),
  ...['\x1b[1;31m', '\x1b[1;33m', '\x1b[1;32m', '\x1b[1;34m'].map((colour, i) =>
    row('║', `${colour}${'　'.repeat(4 + i)}${'█'.repeat(26 - 2 * i)}${'　'.repeat(4 + i)}`, '║')),
  row('║', `\x1b[1;37m${'　'.repeat(12)}歡迎光臨本看板　　${'　'.repeat(13)}`, '║'),
  row('╚', '═'.repeat(34), '╝'), '',
  '  The rules of this board are in {aid:12}.'
];

const world = (entryScreen = TEXT, more = {}) => ({
  ...(more.world?.home ? {} : { board: BOARD, rows: [BOARD, OTHER] }), latency: 60,
  boards: { [BOARD]: { size: 120, entryScreen }, [OTHER]: { size: 30 } }, ...more.world
});
const bootAtList = (page, entryScreen, more) => local.bootAtList(page, world(entryScreen, more));
// `file`: the lines of a still one, null for none, or { lines, … } (helpers/entry_screen.js).
const setEntryScreen = (page, file) => page.evaluate(([board, file]) => window.__phonePtt.setEntryScreen(board, file), [BOARD, file]);

// An animated one, each frame by its first line.
const movieFrame = n => ['', '', `\x1b[1;36m        Frame ${n} of the animation\x1b[m`, '', `${' '.repeat(70)}the end`];
const MOVIE = { lines: movieFrame(1), movie: true, frames: [movieFrame(2), movieFrame(3)] };
const nextFrame = page => page.evaluate(() => window.__phonePtt.entryScreenGoesOn());
// It plays on the page, PTT's whole screen in sight.
async function moviePlays(page, n) {
  const screen = page.locator(`${own.PAGE} .screenPageScreen`);
  await expect(screen).toContainText(`Frame ${n} of the animation`);
  await expect(screen).toContainText('動畫播放中');
  expect(await screen.evaluate(el => {
    const page = el.parentElement;
    const last = [...el.querySelectorAll('[type="bbsrow"]')].at(-1).getBoundingClientRect();
    return { wide: page.scrollWidth <= page.clientWidth + 1, high: last.bottom <= page.getBoundingClientRect().bottom + 1, text: page.innerText.includes('Be kind') };
  })).toEqual({ wide: true, high: true, text: false });
}
// PTT's grid anywhere but on a page that plays its movie.
const gridHits = async page => (await local.guardHits(page)).filter(hit => hit.surface !== 'page');

// The lines PTT shows of the file, as text.
const sentRows = page => page.evaluate(() => {
  const rows = window.__phonePtt.state.entryScreen.fileRows().map(row => row.replace(/\x1b\[[0-9;]*m/g, '').trimEnd());
  return rows.slice(0, rows.findLastIndex(row => row) + 1);
});

module.exports = { ...local, ...own, TEXT, LONG, DRAWING, MOVIE, bootAtList, setEntryScreen, sentRows, nextFrame, moviePlays, gridHits };
