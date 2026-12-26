// @unit-env browser
// The page a next article opens on, under a finger (#455).
import { OpeningPage } from '../../src/js/opening_page';
import { noTransitions } from './helpers/no_transitions';

const SLIDE = 200;
let nodes;

// Vitest runs the function returned after each test.
beforeEach(() => noTransitions());
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  for (const node of nodes) node.remove();
  vi.useRealTimers();
});

const x = node => parseFloat(node.style.translate) || 0;

function open() {
  const add = id => {
    const node = document.createElement('div');
    if (id) node.id = id;
    document.body.appendChild(node);
    nodes.push(node);
    return node;
  };
  nodes = [];
  const root = add();
  const main = document.createElement('div');
  root.appendChild(main);
  const bar = add('mobileAppBar');
  const veil = add();
  veil.hidden = false;
  const core = {
    view: { mainDisplay: main }, articleHold: { cover: null },
    nextArticle: { veilShown: () => (veil.hidden ? null : veil) }
  };
  const layer = { show: vi.fn(), prepare: vi.fn() };
  const ended = vi.fn();
  const page = new OpeningPage(core, { layer, title: 'List', appBar: null }, ended);
  return { page, core, main, bar, veil, layer, ended, add };
}

test('the article, its App Bar and the veil move together over the list, and go back as they were', () => {
  const { page, main, bar, veil, layer, ended } = open();
  expect(layer.show).toHaveBeenCalledWith(false);
  expect(page.hold()).toBe(0);
  page.dragTo(120);
  expect([main, bar, veil].map(x)).toEqual([120, 120, 120]);
  page.letGo();
  expect([main, bar, veil].map(x)).toEqual([0, 0, 0]);
  expect(ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(SLIDE);
  expect(ended).toHaveBeenCalledTimes(1);
  expect(layer.prepare).toHaveBeenCalled();
  for (const node of [main, bar, veil]) expect([node.style.translate, node.style.zIndex, node.style.transition]).toEqual(['', '', '']);
  expect(document.querySelector('.stackUnderlay')).toBe(null);
});

test('a cover the open puts on the page under the finger goes where the finger holds it', () => {
  const { page, core, add } = open();
  page.hold();
  page.dragTo(90);
  const cover = add();
  core.articleHold.cover = { el: cover };
  page.sync();
  expect(x(cover)).toBe(90);
  page.dragTo(100);
  expect(x(cover)).toBe(100);
});

test('a page on its way back can be taken again, and a Back takes it over where it is, with its covers', () => {
  const { page, core, main, veil, ended, add } = open();
  page.hold();
  page.dragTo(150);
  page.letGo();
  main.style.transition = 'none';
  main.style.translate = '70px 0';
  expect(page.hold()).toBe(70);
  vi.advanceTimersByTime(SLIDE);
  expect(ended).not.toHaveBeenCalled();
  const cover = add();
  core.articleHold.cover = { el: cover };
  const { underlay, surfaces } = page.yield();
  expect(underlay.isConnected).toBe(true);
  expect(surfaces.map(s => s.node)).toEqual(expect.arrayContaining([main, veil, cover]));
  expect(x(cover)).toBe(70);
  vi.advanceTimersByTime(SLIDE);
  expect(ended).not.toHaveBeenCalled();
  underlay.remove();
});
