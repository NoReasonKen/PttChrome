// @unit-env browser
// The shell of a page over easy reading (over_list_page.js): on a phone its App
// Bar moves with it, over the App Bar of what is under it (#451); on a desktop,
// which has none, the page moves alone.
import { OverListPage } from '../../src/js/over_list_page';
import { i18n, setupI18n } from '../../src/js/i18n';
import { noTransitions } from './helpers/no_transitions';

const SLIDE = 200;
const BELOW = { kind: 'article', title: '[心得] Below', byline: 'someone (nick)', subtitle: 'Test', time: '12/25' };
let nodes;

// Vitest runs the function returned after each test.
beforeEach(() => noTransitions());
beforeEach(() => {
  setupI18n();
  vi.useFakeTimers();
  nodes = [];
});
afterEach(() => {
  vi.advanceTimersByTime(SLIDE);
  for (const node of nodes) node.remove();
  vi.useRealTimers();
});

const x = node => parseFloat(node.style.translate) || 0;
const under = () => document.querySelector('.overListUnderlay');
const heading = () => document.querySelector('.overListUnderlay .stackUnderlayTitle');
const copies = () => document.querySelectorAll('.mobileAppBar:not(#mobileAppBar)');

function open({ mobile = true, below = BELOW, onSwipeLeave = () => {}, canSwipe = () => true, refresh = () => {} } = {}) {
  const root = document.createElement('div');
  const main = document.createElement('div');
  root.appendChild(main);
  document.body.appendChild(root);
  nodes.push(root);
  main.getBoundingClientRect = () => ({ left: 0, width: 400 });
  let bar = null;
  if (mobile) {
    bar = document.createElement('header');
    bar.id = 'mobileAppBar';
    bar.className = 'mobileAppBar';
    bar.innerHTML = '<div class="mobileAppBarTitle" data-key="__title">Page</div>';
    document.body.appendChild(bar);
    nodes.push(bar);
  }
  const shell = new OverListPage({ mainDisplay: main, bbscore: { _screenContext: { appBar: below }, _refreshScreenContext: refresh } }, {
    marker: 'test', className: 'screenPage', label: 'Page', onKey: () => {}, canSwipe, onSwipeLeave
  });
  const page = shell.el;
  page.getBoundingClientRect = () => ({ left: 0, width: 400 });
  expect(shell.open()).toBe(true);
  return { shell, page, bar };
}

const touch = (target, type, clientX, timeStamp) => {
  const event = new MouseEvent(type, { bubbles: true, clientX, clientY: 300 });
  Object.defineProperties(event, {
    pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'touch' }, timeStamp: { value: timeStamp }
  });
  target.dispatchEvent(event);
};
const drag = (target, xs) => xs.forEach((at, i) => touch(target, i ? 'pointermove' : 'pointerdown', at, i * 100));

const atRest = (page, bar) => {
  for (const node of [page, bar]) {
    expect([node.style.translate, node.style.transition, node.style.zIndex, node.classList.contains('stackMoving')]).toEqual(['', '', '', false]);
  }
  expect(under()).toBe(null);
};

test('it opens with its App Bar, over the title and every line of the page below', () => {
  const { page, bar } = open();
  expect([x(page), x(bar)]).toEqual([0, 0]);
  expect(page.style.transition).toContain('ease-out');
  expect(bar.style.transition).toBe(page.style.transition);
  expect([...heading().querySelectorAll('.mobileAppBarTitle, .mobileAppBarByline, .mobileAppBarSubtitle, .mobileAppBarTime')]
    .map(node => node.textContent)).toEqual(['[心得] Below', 'someone (nick)', 'Test', '12/25']);
  vi.advanceTimersByTime(SLIDE);
  atRest(page, bar);
});

test('a page below without a title shows the App Bar\'s own', () => {
  open({ below: null });
  expect(heading().textContent).toBe(i18n('mobileAppBar_defaultTitle'));
});

test('a finger moves both; let go short, both go back', () => {
  const { page, bar } = open();
  vi.advanceTimersByTime(SLIDE);
  drag(page, [10, 60, 100]);
  expect(x(page)).toBeGreaterThan(20);
  expect(x(bar)).toBe(x(page));
  expect(heading()).not.toBe(null);
  touch(page, 'pointerup', 100, 2000);
  expect([x(page), x(bar)]).toEqual([0, 0]);
  expect(heading()).not.toBe(null);
  vi.advanceTimersByTime(SLIDE);
  atRest(page, bar);
});

test('a finger beside the page on its way back finds it in its place, and can take it again', () => {
  const left = vi.fn();
  const { page, bar } = open({ onSwipeLeave: left });
  vi.advanceTimersByTime(SLIDE);
  drag(page, [10, 60, 100]);
  touch(page, 'pointerup', 100, 2000);
  drag(under().querySelector('.overListUnderArea'), [10]);
  atRest(page, bar);
  touch(page, 'pointermove', 100, 100);
  touch(page, 'pointermove', 390, 200);
  touch(page, 'pointerup', 390, 300);
  expect(left).toHaveBeenCalledTimes(1);
});

test('a swipe its owner refuses to leave by puts the page back', () => {
  const { page, bar } = open({ onSwipeLeave: () => {} });
  vi.advanceTimersByTime(SLIDE);
  drag(page, [10, 100, 390]);
  touch(page, 'pointerup', 390, 300);
  vi.advanceTimersByTime(SLIDE);
  atRest(page, bar);
});

test('it leaves with a copy of its App Bar: the real one is the lower page\'s at once', () => {
  const { shell, page, bar } = open();
  vi.advanceTimersByTime(SLIDE);
  drag(page, [10, 60, 100]);
  shell.close(true);
  expect([bar.style.translate, bar.classList.contains('stackMoving')]).toEqual(['', false]);
  expect(under()).toBe(null);
  const [copy] = copies();
  expect(copy.textContent).toBe('Page');
  expect(copy.querySelector('[data-key]')).toBe(null);
  expect([x(copy), copy.style.transition]).toEqual([x(page), page.style.transition]);
  expect(x(copy)).toBe(window.innerWidth);
  vi.advanceTimersByTime(SLIDE);
  expect(copies()).toHaveLength(0);
  expect(page.isConnected).toBe(false);
});

test('it keeps what it shows until it is off the screen', () => {
  const { shell, page } = open();
  vi.advanceTimersByTime(SLIDE);
  const gone = vi.fn(() => expect(page.isConnected).toBe(false));
  shell.close(true, gone);
  expect(gone).not.toHaveBeenCalled();
  vi.advanceTimersByTime(SLIDE);
  expect(gone).toHaveBeenCalledTimes(1);
});

test('the App Bars are asked for the page\'s as it opens', () => {
  const refresh = vi.fn();
  const { shell } = open({ refresh });
  expect(shell.el.isConnected).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test('taken away at once on its way in, it leaves nothing behind', () => {
  const { shell, page, bar } = open();
  shell.close(false);
  expect(page.isConnected).toBe(false);
  expect(copies()).toHaveLength(0);
  atRest(page, bar);
});

test('on a desktop the page moves alone, in its own place among the panels', () => {
  const { shell, page } = open({ mobile: false });
  expect([x(page), page.style.zIndex, page.classList.contains('stackMoving')]).toEqual([0, '', false]);
  expect(page.style.transition).toContain('ease-out');
  expect(under()).toBe(null);
  vi.advanceTimersByTime(SLIDE);
  shell.close(true);
  expect([x(page), page.style.zIndex]).toEqual([400, '']);
  expect(copies()).toHaveLength(0);
  vi.advanceTimersByTime(SLIDE);
  expect(page.isConnected).toBe(false);
});
