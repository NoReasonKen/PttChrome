// The route back to a board group's list a mailbox jump left (#325): known only
// for a chain stacked from the dashboard's class root.
import { describe, expect, it } from 'vitest';
import { boardListRouteOf, ZA_CLASS } from '../../src/js/list_route';
import { PAGE } from '../../src/js/page_stack';

const list = (variant, cursorNum, extra) => ({ layer: { listPage: { session: { variant, cursorNum, ...extra } } } });
const pages = [
  { kind: PAGE.HOME },
  { kind: PAGE.BOARD_LIST, board: '臺灣大學' },
  { kind: PAGE.BOARD_LIST, board: 'SubGroup' },
  { kind: PAGE.BOARD_LIST }
];
const captured = [{ opensList: true }, list('classroot', 2), list('class', 5)];

describe('boardListRouteOf', () => {
  it('routes from the class root through each level by number and name', () => {
    expect(boardListRouteOf(pages, captured, 'class', 'SubGroup')).toEqual({
      kind: 'boardList',
      root: ZA_CLASS,
      levels: [
        { num: 2, name: '臺灣大學', variant: 'classroot', next: 'class' },
        { num: 5, name: 'SubGroup', variant: 'class', next: 'class' }
      ],
      label: 'SubGroup'
    });
  });

  it('routes to the class root shown itself by its key alone', () => {
    expect(boardListRouteOf(pages.slice(0, 2), captured.slice(0, 1), 'classroot', '分類看板')).toEqual({
      kind: 'boardList', root: ZA_CLASS, levels: [], label: '分類看板'
    });
    expect(boardListRouteOf(pages.slice(0, 2), captured.slice(0, 1), 'fav')).toBeNull();
  });

  it('has no route for a list PTT reached by its own keys', () => {
    expect(boardListRouteOf(pages, [{}, ...captured.slice(1)], 'class')).toBeNull();
    expect(boardListRouteOf(pages.slice(1), captured.slice(1), 'class')).toBeNull();
  });

  it('has no route from My Favorites, whose root the stack cannot prove', () => {
    expect(boardListRouteOf(pages, [captured[0], list('fav', 2), captured[2]], 'class')).toBeNull();
  });

  it('has no route when a level\'s row is not known', () => {
    expect(boardListRouteOf(pages, [captured[0], list('classroot', null), captured[2]], 'class')).toBeNull();
    expect(boardListRouteOf(pages, [captured[0], captured[1], list('class', 5, { newflag: true })], 'class')).toBeNull();
    const unnamed = pages.map((p, i) => (i === 2 ? { kind: p.kind } : p));
    expect(boardListRouteOf(unnamed, captured, 'class')).toBeNull();
  });
});
