// The page of a board's still entry screen (進板畫面, #547) on the controlled phone
// (helpers/phone_ptt.js). PTT sends its first screen alone (helpers/entry_screen.js),
// so the page is whole at once (helpers/local_page.js).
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
const setEntryScreen = (page, lines) => page.evaluate(([board, lines]) => window.__phonePtt.setEntryScreen(board, lines), [BOARD, lines]);

// The lines PTT shows of the file, as text.
const sentRows = page => page.evaluate(() => {
  const rows = window.__phonePtt.state.entryScreen.fileRows().map(row => row.replace(/\x1b\[[0-9;]*m/g, '').trimEnd());
  return rows.slice(0, rows.findLastIndex(row => row) + 1);
});

module.exports = { ...local, ...own, TEXT, LONG, DRAWING, bootAtList, setEntryScreen, sentRows };
