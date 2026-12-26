// @unit-env browser
// real-input: tests/e2e/offline/mobile_stack_open_ahead.offline.spec.js
// What a tap on a page Back revealed would open (#540): a page the reader can
// expect, whose loading page comes in at the tap, something else, or nothing.
import { StackListLayer } from '../../src/js/stack_list_layer';
import { StackHomeLayer } from '../../src/js/stack_home_layer';
import { StackArticleLayer } from '../../src/js/stack_article_layer';
import { row, seg } from './helpers/screen_fixtures';

// A list layer whose only row reads `text`, of the cards `cards`.
function opens(kind, text, cards) {
  const layer = Object.assign(Object.create(StackListLayer.prototype), {
    kind, view: {}, listPage: { frame: { lines: { 3: row(seg(text)) }, enhance: { listCards: cards } }, selectedRow: () => 3 }
  });
  const card = document.createElement('div');
  card.className = 'listCard';
  card.innerHTML = '<div class="listCardBody" data-row="3"><span></span></div>';
  expect(layer.opensSelected()).toBe(layer.opensOf(card.querySelector('span')));
  return layer.opensSelected();
}

const article = title => ` 780290 +  3 10/14 someone      ${title}`;
const gem = title => `>     1.  ${title}`.padEnd(54) + 'editor       [09/01/26]';
const board = (name, rest = '閒聊 ◎描述') => `${'4'.padStart(7)}   ${name.padEnd(13)}${rest}`;

test.each([
  ['an article', 'article', article('□ [閒聊] 標題'), null, 'page'],
  ['a deleted article', 'article', ' 780290 +  10/14 -            □ (本文已被刪除) [someone]', null, null],
  ['a mail', 'article', article('□ 信件'), 'mail', 'page'],
  ['a digest item', 'article', gem('◇ [心得] 一篇'), 'gem', 'page'],
  ['a digest directory', 'article', gem('◆ 收藏'), 'gem', 'result'],
  ['a user', 'article', '     1   someone      nick', 'user', 'result'],
  ['a board', 'board', board('Test'), null, 'page'],
  ['a folder', 'board', board('MyFavFolder', '目錄 □收藏'), null, 'page'],
  ['a board that refuses the reader', 'board', board('SYSOP', '[禁入] <目前無法進入此看板>'), null, null],
  ['a separator', 'board', `${'5'.padStart(7)}   ------------`, null, null]
])('%s of a list', (name, kind, text, cards, what) => {
  expect(opens(kind, text, cards)).toBe(what);
});

test('the dashboard: a board or 分組討論區 opens a page, the mailbox and the users another way, 更新 nothing', () => {
  const layer = Object.create(StackHomeLayer.prototype);
  const of = html => {
    const host = document.createElement('div');
    host.innerHTML = html;
    return layer.opensOf(host.firstChild);
  };
  expect(of('<button data-home-board="Test"></button>')).toBe('page');
  expect(of('<button data-home-board-groups></button>')).toBe('page');
  expect(of('<button data-home-mail></button>')).toBe('result');
  expect(of('<button data-home-users></button>')).toBe('result');
  expect(of('<button data-home-refresh></button>')).toBe(null);
});

test('an article: a code link opens another way, a video nothing', () => {
  const layer = Object.assign(Object.create(StackArticleLayer.prototype), { tapOf: target => target });
  expect(layer.opensOf({ aid: '1abc', board: 'Test' })).toBe('result');
  expect(layer.opensOf({ video: 'https://youtu.be/x', nth: 0 })).toBe(null);
});
