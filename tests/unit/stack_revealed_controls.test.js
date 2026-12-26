// @unit-env browser
// real-input: tests/e2e/offline/mobile_stack_revealed_controls.offline.spec.js
// The controls of a page Back revealed, PTT still catching up (#471): what each
// layer remembers of a tap, how it runs on the real page, and what acts at
// once without touching the remembered action.
import { NavigationStack } from '../../src/js/navigation_stack';
import { StackArticleLayer } from '../../src/js/stack_article_layer';
import { StackHomeLayer } from '../../src/js/stack_home_layer';
import { PAGE } from '../../src/js/page_stack';
import { setupI18n, i18n } from '../../src/js/i18n';
import { createInlinePreviewSlot } from '../../src/render/inline_preview_slot';

const VIDEO = 'https://youtu.be/dQw4w9WgXcQ';
const hosts = [];
const slots = [];

beforeAll(() => setupI18n());
afterEach(() => {
  slots.splice(0).forEach(slot => slot.destroy());
  hosts.splice(0).forEach(host => host.remove());
});

// An article's rows: two code links, a web link, an image, two cards of the
// same video. `onAid` is the links' own handler in that copy.
function article(onAid = () => {}) {
  const host = document.createElement('div');
  host.className = 'main';
  host.innerHTML = '<div id="mainContainer"><span class="text">Text</span>' +
    '<a class="aidLink" href="#" data-aid="1first" data-board="Other">#1first</a>' +
    '<a class="aidLink" href="#" data-aid="1second" data-board="">#1second</a>' +
    '<a class="web" href="https://example.com/">web</a>' +
    '<img class="hyperLinkPreview"></div>';
  host.querySelectorAll('.aidLink').forEach(a => a.addEventListener('click', onAid));
  const image = host.querySelector('img');
  Object.defineProperties(image, {
    naturalWidth: { value: 80 }, naturalHeight: { value: 60 }, currentSrc: { value: 'https://example.com/one.png' }
  });
  for (let i = 0; i < 2; i++) {
    const slot = createInlinePreviewSlot(VIDEO);
    slots.push(slot);
    slot.el.insertAdjacentHTML('beforeend', '<div class="embedCover"><span class="embedCoverPlay"></span></div>');
    host.firstChild.appendChild(slot.el);
  }
  document.body.appendChild(host);
  hosts.push(host);
  return host;
}

function articleLayer(el) {
  const layer = Object.create(StackArticleLayer.prototype);
  return Object.assign(layer, {
    el, show() {}, hide() {}, destroy() {}, fitViewport: () => true, alignReal() {}, reaches: () => true, beginComparison() {}
  });
}

// An article Back revealed over its board's list, PTT not back yet.
function revealed() {
  const ownHandler = vi.fn();
  const layer = articleLayer(article(ownHandler));
  const buf = new EventTarget();
  Object.assign(buf, { pageState: 2, listRenderOwner: null });
  const hints = [];
  const core = {
    buf, conn: Object.assign(new EventTarget(), { isConnected: true }),
    view: { flashListHint: text => hints.push(text), setListLoading() {}, mainDisplay: article() },
    articleGestures: { skipClick: vi.fn(), update() {}, holdsInput: () => false, acceptsHandoffInput: () => true },
    imageViewer: { open: vi.fn() },
    onAidClick: vi.fn()
  };
  const stack = core.navigationStack = new NavigationStack(core);
  stack.stack = { pages: [{ kind: PAGE.ARTICLE, board: 'Test', id: 'k', layer: true }, { kind: PAGE.ARTICLE_LIST, board: 'Test' }] };
  stack.captured = [{ kind: PAGE.ARTICLE, board: 'Test', id: 'k', layer }];
  expect(stack.begin({
    level: PAGE.ARTICLE_LIST, send: () => true, follow: () => true, reveal() {}, finish() {}, cancel() {}
  })).toBe(true);
  expect(stack.shownLayer()).toBe(layer);
  return { core, stack, layer, hints, ownHandler, $: selector => layer.el.querySelector(selector) };
}

// A finger's tap up to its lift, without the browser's click after it.
function tap(target) {
  const event = type => new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 7, pointerType: 'touch', clientX: 5, clientY: 5 });
  target.dispatchEvent(event('pointerdown'));
  target.dispatchEvent(event('pointerup'));
}
const run = stack => stack.handoff.action.run();

describe('an article layer', () => {
  test('names a tap by the code link\'s article or the card\'s video, and nothing else', () => {
    const layer = articleLayer(article());
    const at = selector => layer.tapOf(layer.el.querySelector(selector));
    expect(at('.aidLink')).toEqual({ aid: '1first', board: 'Other' });
    const plays = [...layer.el.querySelectorAll('.embedCoverPlay')];
    expect(plays.map(play => layer.tapOf(play))).toEqual([{ video: VIDEO, nth: 0 }, { video: VIDEO, nth: 1 }]);
    for (const selector of ['.text', '.web', 'img']) expect(at(selector), selector).toBeNull();
  });

  test('a code link tapped is remembered once, not followed by the copy, and runs through the link\'s entry point', () => {
    const { core, stack, ownHandler, $ } = revealed();
    tap($('.aidLink'));
    expect(core.articleGestures.skipClick).toHaveBeenCalledTimes(1);
    expect(core.onAidClick).not.toHaveBeenCalled();
    run(stack);
    expect(core.onAidClick.mock.calls).toEqual([['1first', 'Other']]);
    // The same by a click, as a mouse or a keyboard makes one.
    $('.aidLink[data-aid="1second"]').click();
    expect(ownHandler).not.toHaveBeenCalled();
    run(stack);
    expect(core.onAidClick.mock.calls[1]).toEqual(['1second', '']);
  });

  test('a video plays in the same card of the real article, found by its URL', async () => {
    const { core, stack, layer } = revealed();
    const real = core.view.mainDisplay;
    // Rows were added above it in PTT's copy.
    real.firstChild.prepend(document.createElement('p'));
    tap(layer.el.querySelectorAll('.embedCoverPlay')[1]);
    expect(document.querySelector('iframe')).toBeNull();
    run(stack);
    await vi.waitFor(() => expect(real.querySelectorAll('.inlinePreviewSlot iframe')).toHaveLength(1));
    expect(real.querySelectorAll('.inlinePreviewSlot')[1].querySelector('iframe')).not.toBeNull();
    expect(layer.el.querySelector('iframe')).toBeNull();
  });

  test('a video the real article no longer has plays nothing', () => {
    const { core, stack, $ } = revealed();
    tap($('.embedCoverPlay'));
    core.view.mainDisplay.querySelectorAll('.inlinePreviewSlot').forEach(slot => slot.remove());
    expect(() => run(stack)).not.toThrow();
  });

  test('an image opens the viewer as the finger lifts and leaves a remembered action as it is; a web link is the browser\'s', () => {
    const { core, stack, $ } = revealed();
    tap($('.aidLink'));
    const { action } = stack.handoff;
    core.articleGestures.skipClick.mockClear();
    tap($('img'));
    expect(core.imageViewer.open).toHaveBeenCalledTimes(1);
    expect(core.imageViewer.open.mock.calls[0][0]).toMatchObject({ src: 'https://example.com/one.png', width: 80, height: 60, trigger: $('img') });
    expect(core.articleGestures.skipClick).toHaveBeenCalledTimes(1);
    tap($('.web'));
    expect(core.articleGestures.skipClick).toHaveBeenCalledTimes(1);
    expect(stack.handoff.action).toBe(action);
  });

  test('a page PTT did not follow: the image still opens, a code link says so and is not kept', () => {
    const { core, stack, hints, $ } = revealed();
    stack.handoff.stall('timeout');
    hints.length = 0;
    tap($('img'));
    expect(core.imageViewer.open).toHaveBeenCalledTimes(1);
    expect(hints).toEqual([]);
    tap($('.aidLink'));
    expect(hints).toEqual([expect.stringContaining(i18n('stack_pttNotFollowingNoRetry'))]);
    expect(stack.handoff.action).toBeFalsy();
  });

  test('a page PTT did not follow or without a connection: a video plays in the revealed page, nothing said', async () => {
    for (const fail of ['stall', 'awaitConnection']) {
      const { stack, layer, core, hints, $ } = revealed();
      stack.handoff[fail]('timeout');
      hints.length = 0;
      tap($('.embedCoverPlay'));
      await vi.waitFor(() => expect(layer.el.querySelectorAll('iframe'), fail).toHaveLength(1));
      expect(core.view.mainDisplay.querySelector('iframe')).toBeNull();
      expect(core.articleGestures.skipClick).toHaveBeenCalledTimes(1);
      expect(stack.handoff.action).toBeFalsy();
      expect(hints).toEqual([]);
    }
  });

  test('a remembered video plays in the revealed page once PTT turns out not to follow; a code link does not run', async () => {
    const { stack, layer, hints, $ } = revealed();
    tap($('.embedCoverPlay'));
    expect(layer.el.querySelector('iframe')).toBeNull();
    stack.handoff.stall('timeout');
    await vi.waitFor(() => expect(layer.el.querySelectorAll('iframe')).toHaveLength(1));
    expect(hints).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
    const other = revealed();
    tap(other.$('.aidLink'));
    other.stack.handoff.stall('timeout');
    expect(other.core.onAidClick).not.toHaveBeenCalled();
    expect(other.hints).toEqual([i18n('stack_pttSilentLostNoRetry').replace('{0}', i18n('stack_lostAction'))]);
  });

  test('the viewer\'s page lasts from the layer to the real article, and its images are those shown', () => {
    const { core, stack, layer, $ } = revealed();
    tap($('img'));
    const page = core.imageViewer.open.mock.calls[0][1];
    expect(page.shown()).toBe(true);
    expect(page.root()).toBe($('#mainContainer'));
    const { handoff } = stack;
    stack.handoff = null;
    handoff.settleAction('presented', () => true);
    layer.el.remove();
    expect(page.shown()).toBe(true);
    expect(page.root()).toBe(core.view.mainDisplay.querySelector('#mainContainer'));
    handoff.settleAction('presented', () => false);
    expect(page.shown()).toBe(false);
  });

  test('a page left by a further Back is no longer the viewer\'s', () => {
    const { stack, layer } = revealed();
    const shown = stack.layerPage(layer);
    stack.handoff.layer = null;
    expect(shown()).toBe(false);
  });
});

describe('更新 on a revealed page', () => {
  const update = connected => {
    const { core, stack, hints, layer } = revealed();
    layer.tapOf = () => ({ refresh: true });
    core.homeDashboard = { refresh: vi.fn() };
    core.conn.isConnected = connected;
    if (!connected) stack.handoff.awaitConnection();
    hints.length = 0;
    tap(layer.el.querySelector('.text'));
    return { core, hints };
  };

  test('goes to the dashboard\'s own refresh, once', () => {
    const { core } = update(true);
    expect(core.homeDashboard.refresh.mock.calls).toEqual([['button']]);
  });

  test('without a connection says PTT is not there, as any other action', () => {
    const { core, hints } = update(false);
    expect(core.homeDashboard.refresh).not.toHaveBeenCalled();
    expect(hints).toEqual([expect.stringContaining(i18n('stack_pttNotFollowingNoRetry'))]);
  });
});

describe('the home dashboard\'s layer', () => {
  const layer = Object.create(StackHomeLayer.prototype);
  const button = (attribute, disabled = false) => {
    const el = document.createElement('button');
    el.setAttribute(attribute, '');
    el.disabled = disabled;
    el.appendChild(document.createElement('span'));
    return el.firstChild;
  };

  test('更新 is a refresh, unless it is disabled; the page buttons stay pages', () => {
    expect(layer.tapOf(button('data-home-refresh'))).toEqual({ refresh: true });
    expect(layer.tapOf(button('data-home-refresh', true))).toBeNull();
    expect(layer.tapOf(button('data-home-mail'))).toEqual({ open: 'openMail' });
  });
});
