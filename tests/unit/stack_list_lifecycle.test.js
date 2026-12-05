// @unit-env browser
// real-input: tests/e2e/offline/mobile_gesture_latency.offline.spec.js
import { StackListLayer, cardIdentity, findCard } from '../../src/js/stack_list_layer';
import { mountScreen, unmountAll } from './helpers/mount_screen';
import { row, seg, listRow } from './helpers/screen_fixtures';
import { listRowSpan } from '../../src/js/mobile_layout';

const layers = [];

afterEach(() => {
  layers.splice(0).forEach(layer => layer.destroy());
  unmountAll();
});

function captureList({ cards = false } = {}) {
  const mounted = mountScreen({
    lines: [row(seg('Board Test')), row(seg('columns')), row(seg('')),
      ...Array.from({ length: 30 }, (_, i) => listRow('reader', `□ [Talk] Article ${i}`)), row(seg('footer'))],
    enhance: {
      pageState: 2, easyReading: true, listCards: cards ? 'article' : undefined,
      listScroll: { kind: 'article', bodyStart: 3, viewportPx: 300, scrollable: true }
    }
  });
  Object.assign(mounted.root.style, { width: '360px', height: '400px', fontSize: '20px', lineHeight: '20px' });
  if (cards) mounted.root.classList.add('mobileListCards');
  const view = {
    mainDisplay: mounted.root, componentScreen: mounted.controller, chh: 20,
    innerBounds: { height: 400 }, topInset: 0, keyboardInset: 0,
    listCardViewportPx: () => 300, textFontPx: (px) => px,
    // TermView.fitListCardScroll, against this view's listCardViewportPx.
    fitListCardScroll(listScroll, lineCount, chh) {
      const viewportPx = this.listCardViewportPx();
      const bodyCount = Math.max(0, lineCount - (listScroll.bodyStart || 0) - 1);
      return { ...listScroll, viewportPx, tailPx: Math.max(0, viewportPx - bodyCount * listRowSpan(true) * chh) };
    }
  };
  const layer = StackListLayer.capture(view);
  expect(layer).not.toBeNull();
  layers.push(layer);
  return { layer, view };
}

test('finishing entry after its list was destroyed never reconnects the layer', () => {
  const { layer } = captureList();
  layer.show(false);
  layer.destroy();
  expect(() => layer.hide()).not.toThrow();
  expect(layer.el.isConnected).toBe(false);
  expect(layer.el.hasAttribute('data-stack-parked')).toBe(false);
  expect(() => {
    layer.show(false);
    layer.prepare();
    layer.park();
    layer.destroy();
  }).not.toThrow();
  expect(layer.fitViewport()).toBe(false);
  expect(layer.follow({}, false)).toBe(false);
  expect(layer.alignReal({})).toBe(false);
  expect(layer.tapOf({})).toBeNull();
  expect(layer.el.isConnected).toBe(false);
});

test('hiding a revealed list detaches it without replacing the prepared next list', () => {
  const { layer, view } = captureList();
  const next = StackListLayer.capture(view);
  layers.push(next);
  next.prepare();
  layer.show(false);
  layer.hide();
  expect(layer.el.isConnected).toBe(false);
  expect(next.el.isConnected).toBe(true);
  expect(next.el.hasAttribute('data-stack-parked')).toBe(true);
});

test('preparing beneath a shorter article keeps the captured list geometry', async () => {
  const { layer, view } = captureList();
  view.mainDisplay.style.height = '200px';
  layer.prepare();
  // Let the real observer deliver its initial notification and its work paint.
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(layer.el.style.height).toBe('400px');
  view.mainDisplay.style.height = '160px';
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(layer.el.style.height).toBe('400px');
});

test('a width and font change prepares the list box instead of the article box', async () => {
  const { layer, view } = captureList({ cards: true });
  const captured = layer.frame.enhance.listScroll;
  Object.assign(view, {
    innerBounds: { height: 600 }, topInset: 64, keyboardInset: 236,
    // The key panel shortens the list viewport to the 300px above it (#256).
    listCardViewportPx: () => 300, chh: 24
  });
  Object.assign(view.mainDisplay.style, { width: '320px', height: '300px', marginTop: '64px' });
  layer.prepare();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(layer.el.style.width).toBe('320px');
  expect(layer.el.style.height).toBe('300px');
  expect(layer.el.style.fontSize).toBe('24px');
  expect(layer.el.querySelector('.listBodyView').style.height).toBe('300px');
  const origin = view.mainDisplay.getBoundingClientRect().top - 64;
  // Top-aligned under the App Bar, never pushed up behind it.
  expect(layer.el.getBoundingClientRect().top).toBeCloseTo(origin + 64, 1);
  expect(captured.viewportPx).toBe(300);
});

test('a prepared list keeps its layout while the real screen mirrors PTT\'s grid', async () => {
  const { layer, view } = captureList({ cards: true });
  layer.prepare();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  // A route running under a cover shows PTT's own screen, scaled down to fit
  // its 80 columns, on the real screen.
  Object.assign(view, { bbscore: { mobile: true }, mobileSurface: 'grid', chh: 9 });
  view.mainDisplay.style.width = '300px';
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(layer.el.style.fontSize).toBe('20px');
  // Revealed over the mirror, it still shows the easy-reading list.
  expect(layer.fitViewport()).toBe(true);
  expect(layer.el.style.fontSize).toBe('20px');
  expect(layer.el.style.width).toBe('360px');
  // Back to the easy-reading list, it fits the real screen again.
  Object.assign(view, { mobileSurface: 'list', chh: 24 });
  view.mainDisplay.style.width = '320px';
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(layer.el.style.fontSize).toBe('24px');
});

test('a keyboard-only fit during a drag never shifts the layer sideways', () => {
  const { layer, view } = captureList({ cards: true });
  layer.show(false);
  const before = layer.el.getBoundingClientRect().left;
  // A canceled exit can fit its lower page before releasing the foreground.
  view.mainDisplay.style.translate = '100px 0';
  view.keyboardInset = 200;
  expect(layer.fitViewport()).toBe(true);
  expect(layer.el.getBoundingClientRect().left).toBe(before);
});

test('a width change during a drag keeps the lower list horizontally stationary', () => {
  const { layer, view } = captureList({ cards: true });
  layer.show(false);
  const before = layer.el.getBoundingClientRect().left;
  view.mainDisplay.style.translate = '100px 0';
  view.mainDisplay.style.width = '320px';
  expect(layer.fitViewport()).toBe(true);
  expect(layer.el.getBoundingClientRect().left).toBe(before);
});

// The online user list's cards carry no author or title (#325): each is its
// user, so the reading position found again is that user's card.
test('a user card is found by its user, not as the first card', () => {
  const root = document.createElement('div');
  for (const id of ['user001', 'user002', 'user003']) {
    const card = document.createElement('div');
    card.className = 'listCard';
    card.dataset.userId = id;
    root.appendChild(card);
  }
  expect(findCard(root, { user: 'user003' })?.dataset.userId).toBe('user003');
  expect(findCard(root, { user: 'user004' })).toBe(null);
});

describe('finding a card by its identity', () => {
  // A card as list_card.js renders it: its row identity's key and its number.
  // A deleted article has the empty key.
  function list(entries) {
    const root = document.createElement('div');
    for (const [num, key] of entries) {
      const card = document.createElement('span');
      card.className = 'listCard';
      if (key) card.dataset.listId = key;
      card.innerHTML = `<span class="listCardNum">${num}</span>`;
      root.appendChild(card);
    }
    return root;
  }
  const numOf = card => card?.querySelector('.listCardNum').textContent;
  const same = 'tester|12/03|same';

  it('tells apart cards of one key by their numbers (#366)', () => {
    const root = list([[' 598', same], [' 600', ''], [' 635', same], [' 640', ''], [' 665', same]]);
    const cards = [...root.children];
    expect(cardIdentity(cards[4])).toEqual({ key: same, num: '665' });
    expect(numOf(findCard(root, cardIdentity(cards[4])))).toBe(' 665');
    expect(numOf(findCard(root, cardIdentity(cards[3])))).toBe(' 640');
  });

  it('takes the card of its key numbered nearest when the number moved', () => {
    const root = list([[' 598', same], [' 660', same], [' 700', 'other|12/03|else']]);
    expect(numOf(findCard(root, { key: same, num: '665' }))).toBe(' 660');
    expect(numOf(findCard(root, { key: 'other|12/03|else', num: '' }))).toBe(' 700');
    expect(findCard(root, { key: 'nobody|12/03|same', num: '598' })).toBeNull();
  });
});
