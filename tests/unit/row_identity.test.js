// The one row identity (src/js/row_identity.js, #357, GLOSSARY "Row
// identity"): what tells one article row from another in a list whose numbers
// change.
import { rowIdentity, sameRow } from '../../src/js/row_identity';
import { parseListAuthor, parseListDate, parseListTitle } from '../../src/js/comment_parse';
import listMark from './fixtures/replay/cchat-list-mark.page.json';
import listNav from './fixtures/replay/cchat-list-nav.page.json';
import listPinned from './fixtures/replay/cchat-list-pinned.page.json';
import listPrompt from './fixtures/replay/cchat-list-prompt.page.json';
import listSearch from './fixtures/replay/cchat-list-search.page.json';
import list from './fixtures/replay/cchat-list.page.json';
import listNoBoardName from './fixtures/replay/lol-list-no-board-name.page.json';
import stockEnd from './fixtures/replay/stock-end.page.json';
import stockHuang from './fixtures/replay/stock-huang.page.json';
import xmen from './fixtures/replay/test-xmen.page.json';

// The held list's identity as it was before #357 (held_list.js
// heldTextIdentity), frozen here: a single byte of difference in the key
// changes which rows a shown list keeps.
const heldKeyBefore357 = text => {
  const author = parseListAuthor(text);
  const title = parseListTitle(text);
  return author && title ? author + '|' + (parseListDate(text) || '') + '|' + title : null;
};

const CASSETTES = { listMark, listNav, listPinned, listPrompt, listSearch, list, listNoBoardName, stockEnd, stockHuang, xmen };

const row = (num, { author = 'Reader', title = 'R: [Talk] Topic', date = '6/14', push = ' 1', mark = '+' } = {}) =>
  `${String(num).padStart(7)} ${mark}${push}${date.padStart(5)} ${author.padEnd(13)}${title}`;

test('the key of every cassette row is byte-identical to the held list key before #357', () => {
  let rows = 0;
  let identified = 0;
  for (const [name, cassette] of Object.entries(CASSETTES)) {
    for (const screen of cassette.pageScreens) {
      for (const text of screen) {
        rows++;
        const id = rowIdentity(text);
        const before = heldKeyBefore357(text);
        expect(id ? id.key : null, `${name}: ${text}`).toBe(before);
        if (id) identified++;
      }
    }
  }
  // Guards the guard: the cassettes hold many article rows.
  expect(rows).toBeGreaterThan(500);
  expect(identified).toBeGreaterThan(200);
});

test('an article row is its author, date and title, whatever its number, score or read mark', () => {
  expect(rowIdentity(row(42))).toEqual({
    author: 'reader',
    date: '6/14',
    title: 'r: [talk] topic',
    key: 'reader|6/14|r: [talk] topic'
  });
  expect(rowIdentity(row(46, { push: '99', mark: 'm' }))).toEqual(rowIdentity(row(42)));
  expect(rowIdentity('>' + row(42).slice(1))).toEqual(rowIdentity(row(42)));
});

const deleted = row(1234, { author: '-', title: '(本文已被刪除) [Reader]', push: '  ', mark: ' ' });

test('a deleted article and a row with no author have no identity', () => {
  expect(rowIdentity(deleted)).toBeNull();
  expect(rowIdentity('')).toBeNull();
  expect(rowIdentity(null)).toBeNull();
});

test('a row is the same article, another one, or cannot be told', () => {
  const want = rowIdentity(row(42));
  expect(sameRow(want, row(46, { push: '12' }))).toBe('same');
  expect(sameRow(want, row(42, { date: '6/15' }))).toBe('other');
  expect(sameRow(want, row(42, { author: 'Other' }))).toBe('other');
  expect(sameRow(want, row(42, { title: 'R: [Talk] Other' }))).toBe('other');
  // A deleted row, or a wanted row with nothing known.
  expect(sameRow(want, deleted)).toBe('unknown');
  expect(sameRow(null, row(42))).toBe('unknown');
});

test('when both article codes are known, the code decides', () => {
  const want = { ...rowIdentity(row(42)), code: '1gIeu-3A' };
  // The title was edited since: the same article by its code.
  expect(sameRow(want, row(42, { title: 'R: [Talk] Edited' }), '1gIeu-3A')).toBe('same');
  expect(sameRow(want, row(42), '1gIeu-3B')).toBe('other');
  // Only one code known: the row's facts decide.
  expect(sameRow(want, row(42))).toBe('same');
  expect(sameRow(rowIdentity(row(42)), row(42, { date: '6/15' }), '1gIeu-3A')).toBe('other');
});
