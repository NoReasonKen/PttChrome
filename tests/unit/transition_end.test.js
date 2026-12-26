// @unit-env browser
// real-input: tests/e2e/offline/mobile_stack_back_slide_input.offline.spec.js
// What follows a slide, by the slide itself (#543). The timers are fake and
// the transitions real, stopped on their way, so either can be the later one.
import { TRANSITION_LATE_MS, afterTransition } from '../../src/js/transition_end';

const SLIDE = 180;
let nodes;

beforeEach(() => {
  nodes = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  nodes.forEach(node => node.remove());
  vi.useRealTimers();
});

const at = node => parseFloat(getComputedStyle(node).translate) || 0;
// What waits for a transition hears of it in a frame, at the latest.
const heard = async () => { for (let i = 0; i < 2; i++) await new Promise(resolve => requestAnimationFrame(resolve)); };

// A page that starts to slide 300 px to the right, stopped halfway there.
function sliding({ length = SLIDE } = {}) {
  const node = document.createElement('div');
  document.body.appendChild(node);
  nodes.push(node);
  node.style.translate = '0px 0';
  void node.offsetWidth;
  node.style.transition = `translate ${length}ms linear`;
  node.style.translate = '300px 0';
  const [slide] = node.getAnimations();
  if (slide) {
    slide.pause();
    slide.currentTime = length / 2;
  }
  return { node, slide };
}

test('a slide over before the timer: what follows runs with the timer', () => {
  const { node, slide } = sliding();
  const done = vi.fn();
  afterTransition([node], SLIDE, done);
  slide.finish();
  vi.advanceTimersByTime(SLIDE - 1);
  expect(done).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(done).toHaveBeenCalledTimes(1);
});

test('the timer due first: what follows waits for the last page to be there', async () => {
  const [bar, page] = [sliding(), sliding()];
  const places = [];
  afterTransition([bar.node, page.node], SLIDE, () => places.push(at(bar.node), at(page.node)));
  vi.advanceTimersByTime(SLIDE);
  await heard();
  expect(places).toEqual([]);
  bar.slide.finish();
  await heard();
  expect(places).toEqual([]);
  page.slide.finish();
  await heard();
  expect(places).toEqual([300, 300]);
  vi.advanceTimersByTime(TRANSITION_LATE_MS * 2);
  await heard();
  expect(places, 'once').toHaveLength(2);
});

test('a slide canceled while late holds nothing up', async () => {
  const { node, slide } = sliding();
  const done = vi.fn();
  afterTransition([node], SLIDE, done);
  vi.advanceTimersByTime(SLIDE);
  slide.cancel();
  await heard();
  expect(done).toHaveBeenCalledTimes(1);
});

test('a page taken out of the document while late holds nothing up', async () => {
  const { node } = sliding();
  const done = vi.fn();
  afterTransition([node], SLIDE, done);
  vi.advanceTimersByTime(SLIDE);
  node.remove();
  node.getAnimations();
  vi.advanceTimersByTime(TRANSITION_LATE_MS);
  await heard();
  expect(done).toHaveBeenCalledTimes(1);
});

test('a slide sent elsewhere while late is waited for there', async () => {
  const { node } = sliding();
  const places = [];
  afterTransition([node], SLIDE, () => places.push(at(node)));
  vi.advanceTimersByTime(SLIDE);
  node.style.translate = '500px 0';
  const [next] = node.getAnimations();
  next.pause();
  await heard();
  expect(places).toEqual([]);
  next.finish();
  await heard();
  expect(places).toEqual([500]);
});

test('a slide that never ends is put at its end, and what follows runs', async () => {
  const { node } = sliding();
  const places = [];
  afterTransition([node], SLIDE, () => places.push(at(node)));
  vi.advanceTimersByTime(SLIDE + TRANSITION_LATE_MS - 1);
  await heard();
  expect(places).toEqual([]);
  expect(at(node)).toBe(150);
  vi.advanceTimersByTime(1);
  await heard();
  expect(places).toEqual([300]);
});

// The browser may list a transition for longer than its `finished` says, up to its next
// frame. Were it asked again from that promise alone, no frame would ever come and the
// page would freeze (#543): this one is off the list once it was asked 1000 times.
function listed(playState) {
  const { node } = sliding({ length: 0 });
  const motion = { transitionProperty: 'translate', playState, finished: Promise.resolve(), finish: vi.fn() };
  const looks = vi.fn(() => (looks.mock.calls.length > 1000 ? [] : [motion]));
  node.getAnimations = looks;
  return { node, motion, looks };
}

test('a slide that is over holds nothing up, though the browser still lists it', async () => {
  const { node, looks } = listed('finished');
  const done = vi.fn();
  afterTransition([node], SLIDE, done);
  vi.advanceTimersByTime(SLIDE);
  expect(done).toHaveBeenCalledTimes(1);
  await heard();
  expect(looks.mock.calls.length).toBeLessThan(5);
});

test('a slide that says it is over but goes on is looked at once a frame, and put at its end when too late', async () => {
  const { node, motion, looks } = listed('running');
  const done = vi.fn();
  afterTransition([node], SLIDE, done);
  vi.advanceTimersByTime(SLIDE);
  await heard();
  expect(looks.mock.calls.length).toBeLessThan(5);
  expect(done).not.toHaveBeenCalled();
  vi.advanceTimersByTime(TRANSITION_LATE_MS);
  expect(motion.finish).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledTimes(1);
  await heard();
  expect(done, 'once').toHaveBeenCalledTimes(1);
});

test('given up while it waits for that frame, nothing follows and nothing looks again', async () => {
  const { node, looks } = listed('running');
  const done = vi.fn();
  const stop = afterTransition([node], SLIDE, done);
  vi.advanceTimersByTime(SLIDE);
  await new Promise(resolve => queueMicrotask(() => queueMicrotask(() => queueMicrotask(resolve))));
  stop();
  const before = looks.mock.calls.length;
  await heard();
  vi.advanceTimersByTime(TRANSITION_LATE_MS);
  expect(looks.mock.calls.length).toBe(before);
  expect(done).not.toHaveBeenCalled();
});

test('a slide of no length: what follows runs in its own task', () => {
  const { node, slide } = sliding({ length: 0 });
  expect(slide).toBeUndefined();
  const done = vi.fn();
  afterTransition([node], 0, done);
  expect(done).not.toHaveBeenCalled();
  vi.advanceTimersByTime(0);
  expect(done).toHaveBeenCalledTimes(1);
});

test.each([['before its time is over', SLIDE - 1], ['while it is late', SLIDE]])('given up %s, nothing follows', async (name, ms) => {
  const { node, slide } = sliding();
  const done = vi.fn();
  const stop = afterTransition([node], SLIDE, done);
  vi.advanceTimersByTime(ms);
  stop();
  slide.finish();
  await heard();
  vi.advanceTimersByTime(SLIDE + TRANSITION_LATE_MS);
  expect(done).not.toHaveBeenCalled();
});
