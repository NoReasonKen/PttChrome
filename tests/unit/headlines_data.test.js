// The headline page's data (src/js/headlines_data.js, docs/home-dashboard.md "Headline
// page"): what the app takes from the service's answer, and what a card says of it.
import {
  ageOf, boardColor, finishedRound, parseHeadlines, scoreOf, sectionsOf, shortNameOf
} from '../../src/js/headlines_data';

const item = more => ({
  rank: 1, aid: '1fKpT0sH', title: '[問卦] 測試', author: 'someone', createdAt: '2026-12-27T07:00:00.000Z',
  nrec: 100, picture: 'https://i.example.com/a.jpg', url: 'https://www.ptt.cc/bbs/x/y.html', push: 1, ...more
});
const board = (name, more) => ({ board: name, title: '◎[八翻] 測試', nuser: 9, updated: '2026-12-27T07:30:42.000Z', items: [item()], ...more });
const minute = (h, m) => Date.UTC(2026, 11, 27, h, m);

describe('parseHeadlines', () => {
  test('keeps what the page shows, times as numbers', () => {
    const list = parseHeadlines({ boards: [board('Gossiping')] });
    expect(list.boards).toEqual([{
      board: 'Gossiping', title: '[八翻] 測試',
      items: [{ aid: '1fKpT0sH', title: '[問卦] 測試', author: 'someone', createdAt: minute(7, 0), nrec: 100, picture: 'https://i.example.com/a.jpg' }]
    }]);
    expect(parseHeadlines(JSON.parse(JSON.stringify(list))), 'a stored list reads the same').toEqual(list);
  });

  test('works without the board title and the picture', () => {
    const { boards: [b] } = parseHeadlines({ boards: [board('NBA', { title: undefined, items: [item({ picture: undefined })] })] });
    expect(b.title).toBe('');
    expect(b.items[0].picture).toBeNull();
  });

  test('drops what cannot be a board, an article code or a web picture, and keeps the rest', () => {
    const list = parseHeadlines({
      boards: [
        board('../etc'), board(7), null, board('Stock', {
          items: [item({ aid: 'x"y' }), item({ aid: undefined }), null, item({ aid: '1fKpT0sA', picture: 'javascript:alert(1)' }),
            item({ aid: '1fKpT0sA', title: 'the same article again' }), item({ aid: '1fKpT0sB', title: 5, author: {}, nrec: 'x', createdAt: 'never' })]
        }), board('stock', { title: 'the same board again' })
      ]
    });
    expect(list.boards.map(b => b.board)).toEqual(['Stock']);
    expect(list.boards[0].items.map(i => i.aid)).toEqual(['1fKpT0sA', '1fKpT0sB']);
    expect(list.boards[0].items[0].picture).toBeNull();
    expect(list.boards[0].items[1]).toMatchObject({ title: '', author: '', nrec: 0, createdAt: null });
  });

  test.each([[null], ['<html>'], [{}], [{ boards: 'x' }], [{ boards: [] }], [{ boards: [board('!!')] }]])(
    'an answer without a board is none: %j', answer => expect(parseHeadlines(answer)).toBeNull());

  test('the boards no longer fetched, without those that are', () => {
    const boards = [board('A1')];
    const retired = [{ board: 'B1', title: '◎[b] title' }, { board: 'a1', title: '' }, { board: 'b1' }, { board: '../x' }, null, { board: 'C1' }];
    expect(parseHeadlines({ boards, retired }).retired).toEqual([{ board: 'B1', title: '[b] title' }, { board: 'C1', title: '' }]);
    expect(parseHeadlines({ boards }).retired).toEqual([]);
    expect(parseHeadlines({ boards, retired: 'x' }).retired).toEqual([]);
  });
});

test('a round counts as finished 12 minutes after it began', () => {
  expect(finishedRound(minute(8, 12))).toBe(finishedRound(minute(8, 41)));
  expect(finishedRound(minute(8, 11))).toBe(finishedRound(minute(7, 42)));
  expect(finishedRound(minute(8, 11))).not.toBe(finishedRound(minute(8, 12)));
});

test.each([
  ['[八翻] 台灣最大的八卦板', '八翻'], ['[LoL] 世界賽', 'LoL'], ['\u3000[機車]歡迎', '機車'],
  ['NBA 26-27 [例行賽]', ''], ['[]空', ''], ['', '']
])('the short name of %j is %j', (title, name) => expect(shortNameOf(title)).toBe(name));

test('each board has its colour, whatever the case of its name', () => {
  expect(boardColor('Gossiping')).toBe('#3f51b5');
  expect(boardColor('c_chat')).toBe('#ff9800');
  expect(boardColor('MobileComm')).toBe('#607d8b');
  expect(boardColor('LoL')).toBe('#2196f3');
  expect(boardColor('SomeBoard')).toBe('#616161');
  expect(boardColor('constructor')).toBe('#616161');
});

// pttbbs mbbsd/bbs.c#readdoent.
test.each([
  [100, '爆', 'q9'], [120, '爆', 'q9'], [99, '99', 'q11'], [10, '10', 'q11'], [9, '9', 'q10'], [1, '1', 'q10'],
  [0, '', ''], [-20, 'X2', 'q8'], [-100, 'XX', 'q8']
])('a score of %i reads %j', (nrec, text, color) => expect(scoreOf(nrec)).toEqual({ text, color }));

test.each([
  [30e3, 'headlines_justNow', 0], [59 * 60e3, 'headlines_minutesAgo', 59], [60 * 60e3, 'headlines_hoursAgo', 1],
  [(23 * 60 + 59) * 60e3, 'headlines_hoursAgo', 23], [49 * 3600e3, 'headlines_daysAgo', 2], [-5e3, 'headlines_justNow', 0]
])('%i ms before reads %s %i', (ms, key, n) => {
  expect(ageOf(minute(8, 0) - ms, minute(8, 0))).toEqual({ key, n });
});
test('an article without a time has no age', () => {
  expect(ageOf(null, minute(8, 0))).toBeNull();
  expect(ageOf(minute(8, 0), null)).toBeNull();
});

describe('sectionsOf', () => {
  const items = n => Array.from({ length: n }, (_, i) => item({ aid: '1fKpT0s' + 'ABCDEFGHIJ'[i] }));
  const names = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'];
  const list = parseHeadlines({ boards: names.map(name => board(name, { items: items(8) })).concat(board('Short', { items: items(3) })) });

  test('the first five show 5 articles, the others 3, and expanding shows all', () => {
    const sections = sectionsOf(list, names, new Set(['b2', 'b6']));
    expect(sections.map(s => s.items.length)).toEqual([5, 8, 5, 5, 5, 8]);
    expect(sections.map(s => s.more)).toEqual([8, 0, 8, 8, 8, 0]);
    expect(sections.map(s => s.fewer), 'what each shows again when closed').toEqual([0, 5, 0, 0, 0, 3]);
  });

  test('no button when nothing is hidden', () => {
    expect(sectionsOf(list, ['short'], new Set(['short']))[0]).toMatchObject({ board: 'Short', more: 0, fewer: 0 });
    expect(sectionsOf(list, ['short'], new Set())[0]).toMatchObject({ more: 0, fewer: 0 });
  });

  test('a board without headlines has no section and takes none of the first five places', () => {
    const some = parseHeadlines({ boards: [board('Empty', { items: [] }), ...list.boards] });
    const sections = sectionsOf(some, ['Empty', 'B1', 'Nowhere', ...names.slice(1)], new Set(['empty', 'nowhere']));
    expect(sections.map(s => [s.board, s.items.length])).toEqual([['B1', 5], ['B2', 5], ['B3', 5], ['B4', 5], ['B5', 5], ['B6', 3]]);
    expect(sectionsOf(some, ['empty', 'nowhere'], new Set())).toEqual([]);
  });
});
