// @unit-env browser
// real-input: tests/e2e/offline/mobile_stack_back_slide_input.offline.spec.js
// What follows each slide of the stacked pages runs once that slide is over,
// also when a timer as long as the slide is due first (#543). The gestures and
// the slides are real, each slide stopped on its way; the stack is not.
import { ArticleGestures } from '../../src/js/article_gestures';
import { TRANSITION_LATE_MS } from '../../src/js/transition_end';
import { PAGE } from '../../src/js/page_stack';
import { setupI18n } from '../../src/js/i18n';

const SLIDE = 180;
let nodes;

beforeAll(() => setupI18n());
beforeEach(() => {
  nodes = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  nodes.forEach(node => node.remove());
  vi.useRealTimers();
});

const add = (parent, tag = 'div') => {
  const node = parent.appendChild(document.createElement(tag));
  nodes.push(node);
  return node;
};
const at = node => parseFloat(getComputedStyle(node).translate) || 0;
// What waits for a transition hears of it in a frame, at the latest.
const heard = async () => { for (let i = 0; i < 2; i++) await new Promise(resolve => requestAnimationFrame(resolve)); };
const slides = () => document.getAnimations().filter(slide => ['translate', 'transform'].includes(slide.transitionProperty));
// The page's slide is on its way when a timer as long is due.
const timerFirst = async () => {
  const moving = slides();
  expect(moving.length, 'a page slides').toBeGreaterThan(0);
  for (const slide of moving) {
    slide.pause();
    slide.currentTime = SLIDE * 0.9;
  }
  vi.advanceTimersByTime(SLIDE);
  await heard();
};
const arrive = async () => {
  for (const slide of slides()) slide.finish();
  await heard();
};

// An article and its App Bar over the list it was opened from. `log`: what the
// stack hears, with how much of the page left still shows.
function open() {
  const host = add(document.body);
  const main = add(host);
  const bar = add(host);
  bar.id = 'mobileAppBar';
  const log = [];
  const shows = () => window.innerWidth - at(main);
  const layer = name => ({
    name, el: add(host), show() {}, hide: () => log.push('hidden ' + name), prepare: () => log.push('ready ' + name)
  });
  const list = layer('list');
  const home = layer('home');
  const core = {
    mobile: true, buf: new EventTarget(), conn: new EventTarget(),
    view: { mainDisplay: main, mainContainer: add(main) },
    setModalOpen() {}, registerSheetDismiss: () => () => {}
  };
  const stack = core.navigationStack = {
    handingOff: false, handoff: null, shown: list, title: 'Topics', appBar: null,
    revealable: () => list,
    shownLayer: () => stack.shown,
    nextReveal: () => ({ layer: home, title: 'Home', appBar: null }),
    holdSwap: () => () => log.push('swap let go'),
    backDuringHandoff: () => log.push('back again'),
    loginOnTop: () => false,
    begin({ waitFor }) {
      stack.handingOff = true;
      stack.handoff = { touchedLayer: false, slidAway: () => log.push(['slid away', shows()]) };
      waitFor[0](() => log.push('PTT\'s Back goes on'));
    }
  };
  const gestures = Object.assign(Object.create(ArticleGestures.prototype), {
    core, stack, entry: null, opening: null, track: null, root: null, panel: null, layerExit: null, exitLevel: PAGE.ARTICLE,
    diag: { log() {} }, _shownIdentity: () => null, _awaitPtt: () => {}, syncAhead() {}, _nativeTouchMove() {}
  });
  return { core, stack, gestures, main, bar, list, home, log };
}

test('Back: the App Bar and PTT\'s Back wait until the page left is off the screen', async () => {
  const { gestures, log } = open();
  gestures._ensureExit();
  gestures._settleExit(true);
  await timerFirst();
  expect(log).toEqual([]);
  await arrive();
  expect(log).toEqual([['slid away', 0], 'PTT\'s Back goes on']);
});

test('Back: a slide that never ends does not hold PTT\'s Back up', async () => {
  const { gestures, log } = open();
  gestures._ensureExit();
  gestures._settleExit(true);
  await timerFirst();
  vi.advanceTimersByTime(TRANSITION_LATE_MS);
  await heard();
  expect(log).toEqual([['slid away', 0], 'PTT\'s Back goes on']);
});

test('a page put back after a short swipe is let go once it is in its place', async () => {
  const { gestures, main, log } = open();
  gestures._ensureExit();
  gestures._paintExit(200);
  void main.offsetWidth;
  gestures._settleExit(false);
  await timerFirst();
  expect(gestures.exitUnderlay.isConnected).toBe(true);
  expect(main.classList.contains('stackMoving')).toBe(true);
  await arrive();
  expect(gestures.exitUnderlay).toBe(null);
  expect(main.classList.contains('stackMoving')).toBe(false);
  expect(log).toEqual(['ready list']);
});

describe('a swipe on the page Back revealed', () => {
  // The page left by the first Back is off the screen.
  const revealed = async () => {
    const h = open();
    h.gestures._ensureExit();
    h.gestures._settleExit(true);
    await arrive();
    vi.advanceTimersByTime(SLIDE);
    h.log.length = 0;
    h.gestures._ensureLayerExit(h.list);
    void h.list.el.offsetWidth;
    return h;
  };

  test('is a Back once that page has slid away', async () => {
    const { gestures, log } = await revealed();
    gestures._settleLayerExit(true);
    await timerFirst();
    expect(log).toEqual([]);
    await arrive();
    expect(log).toEqual(['back again', 'swap let go']);
  });

  test('is one at once for a Back made meanwhile, late or not', async () => {
    const { gestures, log } = await revealed();
    gestures._settleLayerExit(true);
    await timerFirst();
    expect(gestures._finishLayerExit()).toBe(true);
    expect(log).toEqual(['back again', 'swap let go']);
    await arrive();
    vi.advanceTimersByTime(TRANSITION_LATE_MS);
    expect(log, 'and only one').toHaveLength(2);
  });
});

test('the login page slides in before the live terminal shows in its place, and out before the page kept takes over', async () => {
  const { core, gestures, main } = open();
  gestures._ensureExit();
  gestures._paintExit(window.innerWidth);
  void main.offsetWidth;
  const covers = () => main.parentNode.classList.contains('stackLoginCovers');
  gestures._screenFrame = () => null;
  gestures._coverWithLogin(true);
  await timerFirst();
  expect(covers()).toBe(false);
  await arrive();
  expect(covers()).toBe(true);
  const left = vi.fn(() => at(main));
  gestures._coverWithLogin(false, left);
  await timerFirst();
  expect(left).not.toHaveBeenCalled();
  await arrive();
  expect(left).toHaveReturnedWith(window.innerWidth);
  expect(core.view.mainContainer.style.visibility).toBe('hidden');
});
