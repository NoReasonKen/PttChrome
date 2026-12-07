// Which board an article list's title row belongs to when PTT drops its
// 看板《X》 tail (#361): every list, layer and landing check keys the board by
// the same judgement, with or without the tail.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindArticleBoard, boardOfRow, noteBoardEntry, resetBoardIdentity, seeTitleRow } from '../../src/js/board_identity';
import { boardNameFromKey, parseBoardKey, sameBoard } from '../../src/js/screen_titles';

const TAILED = '【板主:alice/bob】   [測試] 一般描述                     看板《Test》';
const RESULTS = '【板主:alice/bob】   [測試] 一般描述                     系列《Test》';
const LONG = '【板主:alice/bob】   [測試] ' + '這個看板的描述非常非常長'.repeat(3);
const OTHER_LONG = '【板主:carol】   [其他] ' + '另一個很長很長的看板描述'.repeat(3);
const VACANT_LONG = '【徵求中】   [空缺] ' + '沒有板主的看板描述非常長'.repeat(3);
const MENU = '【主功能表】                    批踢踢實業坊';

beforeEach(() => resetBoardIdentity());

describe('a title row without its tail', () => {
  it('is its own whole-row key while nothing tells its board', () => {
    expect(seeTitleRow(LONG, true)).toBe(null);
    expect(parseBoardKey(LONG)).toBe(LONG.trim());
    expect(boardNameFromKey(parseBoardKey(LONG))).toBe(null);
  });

  it('is the board shown with the same moderators when the description grows', () => {
    expect(seeTitleRow(TAILED, true)).toBe('Test');
    expect(seeTitleRow(LONG, true)).toBe('Test');
    expect(parseBoardKey(LONG)).toBe('Test');
    // Search results lose the same tail.
    expect(parseBoardKey(RESULTS)).toBe('Test');
  });

  it('is the board the app entered, from the first row after the entry', () => {
    seeTitleRow(MENU, true);
    noteBoardEntry('Test');
    seeTitleRow(MENU, true);
    expect(seeTitleRow(LONG, true)).toBe('Test');
    expect(parseBoardKey(LONG)).toBe('Test');
    expect(parseBoardKey(LONG + '  ')).toBe('Test');
  });

  it('is not the entered board while PTT still shows the list the entry was sent from', () => {
    seeTitleRow(OTHER_LONG, true);
    noteBoardEntry('Test');
    expect(seeTitleRow(OTHER_LONG, true)).toBe(null);
    expect(seeTitleRow(LONG, true)).toBe('Test');
    expect(boardOfRow(OTHER_LONG)).toBe(null);
  });

  it('is taken by the list, not by the list the entry was sent from under its prompt', () => {
    seeTitleRow('作者  alice (Alice) 看板 Other', false);
    noteBoardEntry('Test');
    // PTT's board prompt over the list of the article's board.
    expect(seeTitleRow(OTHER_LONG, false)).toBe(null);
    expect(seeTitleRow(LONG, true)).toBe('Test');
    expect(boardOfRow(OTHER_LONG)).toBe(null);
  });

  it('never takes a row known by an article opened from it', () => {
    bindArticleBoard(OTHER_LONG, 'Other');
    noteBoardEntry('Test');
    expect(seeTitleRow(OTHER_LONG, true)).toBe('Other');
    expect(seeTitleRow(LONG, true)).toBe('Test');
  });

  it('forgets an entry PTT never answered', () => {
    vi.useFakeTimers();
    try {
      noteBoardEntry('Test');
      vi.advanceTimersByTime(31000);
      expect(seeTitleRow(LONG, true)).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a row with its tail ends the entry of its board', () => {
    noteBoardEntry('Test');
    seeTitleRow(TAILED, true);
    expect(seeTitleRow(OTHER_LONG, true)).toBe(null);
  });

  it('is the board an article opened from it names, over an inference', () => {
    seeTitleRow('【板主:alice/bob】   [別板] 描述   看板《Other》', true);
    expect(seeTitleRow(LONG, true)).toBe('Other');
    bindArticleBoard(LONG.trim(), 'Test');
    expect(parseBoardKey(LONG)).toBe('Test');
    // A row's own name is never rebound.
    bindArticleBoard(TAILED, 'Other');
    expect(parseBoardKey(TAILED)).toBe('Test');
  });

  it('among boards of the same moderators, is the one shown last', () => {
    seeTitleRow('【板主:alice/bob】   [甲] 描述   看板《Alpha》', true);
    seeTitleRow('【板主:alice/bob】   [乙] 描述   看板《Beta》', true);
    expect(seeTitleRow(LONG, true)).toBe('Beta');
  });

  it('of a board without moderators is known only by its entry or an article', () => {
    seeTitleRow('【徵求中】   [甲] 描述   看板《Alpha》', true);
    expect(seeTitleRow(VACANT_LONG, true)).toBe(null);
    bindArticleBoard(VACANT_LONG, 'Vacant');
    expect(parseBoardKey(VACANT_LONG)).toBe('Vacant');
  });
});

describe('keys stored before the board was known', () => {
  it('name the board once it is known', () => {
    const key = parseBoardKey(LONG);
    expect(boardNameFromKey(key)).toBe(null);
    expect(sameBoard(key, 'Test')).toBe(false);
    bindArticleBoard(key, 'Test');
    expect(boardNameFromKey(key)).toBe('Test');
    expect(sameBoard(key, 'test')).toBe(true);
    expect(sameBoard('Test', parseBoardKey(LONG))).toBe(true);
  });

  it('of other boards stay other boards', () => {
    bindArticleBoard(LONG, 'Test');
    expect(sameBoard(parseBoardKey(OTHER_LONG), 'Test')).toBe(false);
    expect(sameBoard(parseBoardKey(OTHER_LONG), parseBoardKey(LONG))).toBe(false);
  });
});
