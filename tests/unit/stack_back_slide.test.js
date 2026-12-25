// A Back's handoff starts as the Back is made (#459): PTT's Back waits for the
// slide of the page left and whatever else it depends on (Handoff#waitFor),
// while the page revealed takes taps already, each on what the finger went
// down on.
import { NavigationStack } from '../../src/js/navigation_stack';
import { PAGE, HANDOFF_TIMEOUT_MS } from '../../src/js/page_stack';
import { ARTICLE_TAP_SLOP } from '../../src/js/article_horizontal_gesture';
import { setupI18n, i18n } from '../../src/js/i18n';

beforeAll(() => setupI18n());
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());

function fakeLayer(name) {
  const el = new EventTarget();
  el.contains = () => true;
  return {
    name, el, opened: [],
    show() {}, hide() {}, fitViewport: () => true, alignReal() {}, destroy() {},
    tapOf: target => target.row || null,
    openTapped(core, row) { this.opened.push(row); }
  };
}

// The dashboard > a board's list > an article, whose Back is made with `waits`.
function back(waits, { bar = 'article' } = {}) {
  const hints = [];
  const sends = [];
  const buf = new EventTarget();
  Object.assign(buf, { pageState: 3, listRenderOwner: null, whenSettled: fn => fn() });
  const core = {
    buf, conn: Object.assign(new EventTarget(), { isConnected: true }),
    view: { flashListHint: text => hints.push(text), setListLoading: () => {} },
    articleGestures: { skipClick: vi.fn(), update() {} },
    _screenContext: { appBar: bar }
  };
  const stack = new NavigationStack(core);
  core.navigationStack = stack;
  const home = fakeLayer('home');
  const list = fakeLayer('list');
  stack.stack = { pages: [
    { kind: PAGE.HOME, board: 'Topics', layer: true }, { kind: PAGE.ARTICLE_LIST, board: 'Topics', layer: true }, { kind: PAGE.ARTICLE, board: 'Topics' }
  ] };
  stack.captured = [{ kind: PAGE.HOME, board: 'Topics', layer: home }, { kind: PAGE.ARTICLE_LIST, board: 'Topics', layer: list }];
  const begun = stack.begin({
    level: PAGE.ARTICLE, sliding: true, waitFor: waits,
    send: (jumpBack, revealed) => { sends.push(['back', revealed]); return true; },
    follow: () => { sends.push(['follow']); return true; },
    reveal: () => {}, finish: () => {}, cancel: () => sends.push(['cancel']), hint: () => {}
  });
  expect(begun).toBe(true);
  return { core, stack, home, list, sends, hints };
}

// A finger on `layer`'s row, `type` one of the pointer events.
function finger(layer, type, row, { x = 100, y = 200, t = 0, id = 1 } = {}) {
  const event = new Event(type);
  const target = Object.assign({ closest: () => null }, { row });
  Object.defineProperties(event, { target: { value: target }, timeStamp: { value: t } });
  layer.el.dispatchEvent(Object.assign(event, { pointerId: id, isPrimary: true, pointerType: 'touch', clientX: x, clientY: y }));
}

describe('what PTT\'s Back waits for', () => {
  test('goes in turn, the layer live meanwhile, and the Back is sent once', () => {
    const nexts = [];
    const { stack, list, sends } = back([next => nexts.push(next), next => nexts.push(next)]);
    expect(stack.shownLayer()).toBe(list);
    expect(nexts).toHaveLength(1);
    vi.advanceTimersByTime(50);
    nexts[0]();
    expect(nexts).toHaveLength(2);
    vi.advanceTimersByTime(50);
    expect(sends).toEqual([]);
    nexts[1]();
    vi.advanceTimersByTime(10);
    expect(sends).toEqual([['back', true]]);
  });

  test('a wait can name another way to send', () => {
    const other = vi.fn(() => true);
    const { sends } = back([next => next(), next => next(other)]);
    vi.advanceTimersByTime(10);
    expect(other).toHaveBeenCalledTimes(1);
    expect(sends).toEqual([]);
  });

  test('a wait that finds no way on sends nothing: the layer stays as one PTT did not follow', () => {
    let h;
    const { stack, list, sends, hints } = back([next => next(), () => { h = true; }]);
    expect(h).toBe(true);
    stack.handoff.openFailed();
    vi.advanceTimersByTime(HANDOFF_TIMEOUT_MS * 2);
    expect(sends).toEqual([]);
    expect(stack.handoff.stalled).toBe(true);
    expect(stack.shownLayer()).toBe(list);
    expect(hints).toEqual([i18n('stack_pttNotFollowingNoRetry')]);
  });

  test('a Back made meanwhile reveals the next page at once', () => {
    let slid;
    const { stack, home, sends } = back([next => { slid = next; }]);
    stack.backDuringHandoff();
    expect(stack.shownLayer()).toBe(home);
    expect(sends).toEqual([]);
    slid();
    vi.advanceTimersByTime(10);
    // The page the first Back leads to is not shown any more.
    expect(sends[0]).toEqual(['back', false]);
  });

  test('the App Bar stays the page\'s left until that page is off the screen', () => {
    const { stack } = back([() => {}]);
    expect(stack.toolbarContext().appBar).toBe('article');
    stack.handoff.slidAway();
    expect(stack.toolbarContext().appBar).not.toBe('article');
  });
});

describe('a finger\'s tap on the page revealed', () => {
  // PTT brings the reader's page: what was remembered runs.
  const remembered = ({ stack, core, list }) => {
    stack.handoff.action?.run?.();
    return list.opened;
  };
  const tapped = (list, row, up = {}) => {
    finger(list, 'pointerdown', row);
    finger(list, 'pointerup', row, { t: 80, ...up });
  };

  test('acts as the finger lifts, on what it went down on', () => {
    const h = back([() => {}]);
    finger(h.list, 'pointerdown', 'row 1');
    expect(h.stack.handoff.action).toBeNull();
    finger(h.list, 'pointerup', 'row 2', { t: 80 });
    expect(h.core.articleGestures.skipClick).toHaveBeenCalledTimes(1);
    expect(remembered(h)).toEqual(['row 1']);
  });

  test.each([
    ['one that moved', { x: 100 + ARTICLE_TAP_SLOP + 1 }],
    ['one held as long as a long press', { t: 501 }]
  ])('%s is no tap', (name, up) => {
    const h = back([() => {}]);
    tapped(h.list, 'row 1', up);
    expect(h.stack.handoff.action).toBeNull();
  });

  test('one the browser took for a scroll is no tap', () => {
    const h = back([() => {}]);
    finger(h.list, 'pointerdown', 'row 1');
    finger(h.list, 'pointercancel', 'row 1');
    finger(h.list, 'pointerup', 'row 1', { t: 80 });
    expect(h.stack.handoff.action).toBeNull();
  });

  test('one that began elsewhere is no tap here', () => {
    const h = back([() => {}]);
    finger(h.list, 'pointerup', 'row 1', { t: 80 });
    finger(h.list, 'click', 'row 1', { t: 90 });
    expect(h.stack.handoff.action).toBeNull();
  });
});
