// @unit-env browser
// real-input: tests/e2e/offline/mobile_stack_revealed_controls.offline.spec.js
// The live copy of a page of reading the app holds by itself (#546): a page
// of plain rows in an element of its own, not the screen's.
import { StackReadingLayer, readingBox } from '../../src/js/stack_reading_layer';
import { mountScreen, unmountAll } from './helpers/mount_screen';
import { row, seg } from './helpers/screen_fixtures';

const layers = [];
afterEach(() => {
  layers.splice(0).forEach(layer => layer.destroy());
  unmountAll();
});

const rows = (name, count) => Array.from({ length: count }, (_, i) => row(seg(`${name} ${i}`)));
const settled = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

// The screen shows a list; over it the page, in a root of its own, scrolled so
// that its row 20 starts 5px above the top.
function page() {
  const screen = mountScreen({ lines: rows('list', 24) });
  const own = mountScreen({ lines: rows('page', 60) });
  own.root.classList.add('ownPage');
  for (const [root, top, height] of [[screen.root, 0, 480], [own.root, 40, 400]]) {
    Object.assign(root.style, {
      position: 'absolute', left: '0', top: top + 'px', width: '360px', height: height + 'px',
      overflowY: 'auto', fontSize: '20px', lineHeight: '20px'
    });
  }
  scrollTo(own.root, 20, -5);
  const view = { mainDisplay: screen.root, chh: 20 };
  const frame = { lines: rows('page', 60), forceWidth: 20, enhance: {} };
  const layer = new StackReadingLayer(view, 'x', { frame, rect: readingBox(own.root), root: own.root });
  layers.push(layer);
  return { layer, view, screen: screen.root, own: own.root };
}

const rowTop = (root, srow) =>
  root.querySelector(`[srow="${srow}"]`).getBoundingClientRect().top - root.getBoundingClientRect().top;
function scrollTo(root, srow, offset) {
  root.scrollTop += rowTop(root, srow) - offset;
}

test('it copies the page, not the screen: its rows, box, class and reading position', async () => {
  const { layer, own } = page();
  layer.show(false);
  await settled();
  expect(layer.el.getAttribute('data-stack-layer')).toBe('x');
  expect(layer.el.classList.contains('ownPage')).toBe(true);
  expect(layer.el.textContent).toContain('page 20');
  expect(layer.el.textContent).not.toContain('list 1');
  expect(layer.el.getBoundingClientRect()).toMatchObject({ top: 40, width: 360, height: 400 });
  expect(rowTop(layer.el, 20)).toBeCloseTo(-5, 0);
  expect(layer.el.inert).toBe(true);
  expect(own.isConnected).toBe(true);
});

test('taking over puts the page, not the screen, where the reader is in the copy', async () => {
  const { layer, view, screen, own } = page();
  layer.show(true);
  await settled();
  scrollTo(layer.el, 32, -3);
  expect(layer.realRoot({ view })).toBe(own);
  expect(layer.alignReal({ view })).toBe(true);
  expect(rowTop(own, 32)).toBeCloseTo(-3, 0);
  expect(screen.scrollTop).toBe(0);
});

test('a new width renders it again at the same row, over the screen\'s box where the page is off the screen', async () => {
  const { layer, view, screen, own } = page();
  own.style.display = 'none';
  screen.style.width = '300px';
  layer.width = -1;
  view.chh = 24;
  expect(layer.fitViewport()).toBe(true);
  layer.show(true);
  await settled();
  expect(layer.el.getBoundingClientRect()).toMatchObject({ top: 0, width: 300, height: 480 });
  expect(rowTop(layer.el, 20)).toBeCloseTo(-5, 0);
});

test('an image opens in the viewer from the copy, then from the page itself', () => {
  const { layer, view, own } = page();
  layer.show(true);
  const open = vi.fn();
  const shown = () => true;
  layer.showImage({ view, imageViewer: { open }, navigationStack: { layerPage: () => shown } }, 'image');
  const [image, viewerPage] = open.mock.calls[0];
  expect(image).toBe('image');
  expect(viewerPage.shown).toBe(shown);
  expect(viewerPage.root()).toBe(layer.el.querySelector('#mainContainer'));
  layer.hide();
  expect(viewerPage.root()).toBe(own.querySelector('#mainContainer'));
});
