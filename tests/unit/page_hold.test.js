// PageHold (src/js/page_hold.js): which page or sheet holds PTT, asking it to
// leave once, and telling the one run that waits when PTT is on the page below.
import { STEP_MAX_MS } from '../../src/js/command_queue';
import { PageHold } from '../../src/js/page_hold';
import { SILENCE_MS } from '../../src/js/ptt_line';
import { countedQueue } from './helpers/ptt_line';

// A page as the controllers present themselves: `leave` says what dismiss()
// does to it.
function fakePage(phase = 'shown', leave = p => { p.phase = 'leaving'; }) {
  return {
    phase,
    dismissed: 0,
    get busy() { return this.phase !== 'idle'; },
    get pageShown() { return this.phase === 'shown' || this.phase === 'ended'; },
    dismiss() { this.dismissed++; leave(this); }
  };
}

function setup(parts = {}) {
  const settle = [];
  const commandQueue = countedQueue({ send: () => {} });
  const core = {
    commandQueue,
    pttLine: commandQueue._line,
    buf: { addEventListener: (type, fn) => { if (type === 'screenSettled') settle.push(fn); } },
    listSession: { state: 'functionMode' },
    boardListSession: { state: 'idle' },
    ...parts
  };
  const hold = new PageHold(core);
  const answers = [];
  // The end of a hold as the controllers have it: idle, what was held has its
  // frame, and the view is told (term_view.navigationEnded).
  const backBelow = async page => {
    settle.forEach(fn => fn());
    page.phase = 'idle';
    core.listSession.state = 'active';
    hold.changed();
    await tick();
  };
  return { core, hold, answers, done: left => answers.push(left), backBelow, settled: async () => { settle.forEach(fn => fn()); await tick(); } };
}
const tick = async () => { for (let i = 0; i < 5; ++i) await Promise.resolve(); };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('which page holds PTT', () => {
  test('none', () => {
    const h = setup({ pollResults: fakePage('idle') });
    expect(h.hold.page).toBeNull();
    expect(h.hold.leave(h.done)).toBe(false);
    expect(h.answers).toEqual([]);
  });

  test.each(['helpMenu', 'userQuery', 'postInfo', 'boardInfo', 'whereAmI', 'boardNotes', 'pollResults', 'articleMovie'])('%s', name => {
    const page = fakePage();
    expect(setup({ [name]: page }).hold.page).toBe(page);
  });

  test('a page giving PTT way to another open stays where it is, and takes the next one itself', () => {
    const page = Object.assign(fakePage('leaving'), { givingWay: true });
    expect(setup({ pollResults: page }).hold.page).toBeNull();
  });

  test('a board on its way in, from the key that enters it to its list', () => {
    const skip = { active: true, busy: false };
    expect(setup({ boardNoteSkip: skip }).hold.page).toBe(skip);
  });
});

describe('leaving', () => {
  test('a page on show is asked to leave once, and the answer waits for the page below', async () => {
    const page = fakePage();
    const h = setup({ pollResults: page });
    expect(h.hold.leave(h.done)).toBe(true);
    await h.settled();
    await h.settled();
    expect(page.dismissed).toBe(1);
    expect(h.answers).toEqual([]);
    await h.backBelow(page);
    expect(h.answers).toEqual([true]);
    await h.settled();
    expect(h.answers).toEqual([true]);
  });

  test('a page a navigation has asked already is not asked again', async () => {
    const page = fakePage('leaving');
    const h = setup({ articleMovie: page });
    h.hold.leave(h.done);
    await h.backBelow(page);
    expect(page.dismissed).toBe(0);
    expect(h.answers).toEqual([true]);
  });

  test('a page PTT is still asked for leaves once it shows; a sheet only ends', async () => {
    const page = fakePage('asking');
    const h = setup({ boardNotes: page });
    h.hold.leave(h.done);
    expect(page.dismissed).toBe(0);
    page.phase = 'shown';
    h.hold.changed();
    await tick();
    expect(page.dismissed).toBe(1);
    await h.backBelow(page);
    expect(h.answers).toEqual([true]);

    const sheet = fakePage('list');
    const s = setup({ boardInfo: sheet });
    s.hold.leave(s.done);
    await s.backBelow(sheet);
    expect(sheet.dismissed).toBe(0);
    expect(s.answers).toEqual([true]);
  });

  test('a page that leaves at once (PTT shows what is under it already)', async () => {
    const page = fakePage('ended', p => { p.phase = 'idle'; });
    const h = setup({ articleMovie: page, listSession: { state: 'suspended' } });
    h.hold.leave(h.done);
    expect(h.answers).toEqual([]);
    await tick();
    expect(h.answers).toEqual([true]);
  });

  test('a page whose screen takes no key yet is asked again at the next settled screen', async () => {
    let ready = false;
    const page = fakePage('shown', p => { if (ready) p.phase = 'leaving'; });
    const h = setup({ articleMovie: page });
    h.hold.leave(h.done);
    await tick();
    expect(page.dismissed).toBe(1);
    ready = true;
    await h.settled();
    expect(page.dismissed).toBe(2);
    await h.backBelow(page);
    expect(h.answers).toEqual([true]);
  });

  test('the article under the page is waited for while it is read again', async () => {
    const page = fakePage('article');
    const articleHold = { holding: true, held: false };
    const h = setup({ postInfo: page, articleHold, listSession: { state: 'suspended' } });
    h.hold.leave(h.done);
    page.phase = 'idle';
    h.hold.changed();
    await tick();
    expect(h.answers).toEqual([]);
    articleHold.holding = false;
    await h.settled();
    expect(h.answers).toEqual([true]);
  });

  test('a second run replaces the first, whose page is not asked again', async () => {
    const page = fakePage();
    const h = setup({ pollResults: page });
    h.hold.leave(() => h.answers.push('first'));
    h.hold.leave(() => h.answers.push('second'));
    expect(page.dismissed).toBe(1);
    await h.backBelow(page);
    expect(h.answers).toEqual(['second']);
  });

  test('a cancelled run is never told', async () => {
    const page = fakePage();
    const h = setup({ pollResults: page });
    h.hold.leave(h.done);
    h.hold.cancel();
    await h.backBelow(page);
    vi.advanceTimersByTime(60000);
    expect(h.answers).toEqual([]);
  });
});

describe('PTT does not answer', () => {
  test('the page comes back', async () => {
    const page = fakePage();
    const h = setup({ pollResults: page });
    h.hold.leave(h.done);
    page.phase = 'shown';
    h.hold.changed();
    await tick();
    expect(h.answers).toEqual([false]);
    await h.backBelow(page);
    expect(h.answers).toEqual([false]);
    expect(page.dismissed).toBe(1);
  });

  test.each([
    ['a list without its frame', { listSession: { state: 'functionMode' } }],
    ['an article held with a message', { listSession: { state: 'suspended' }, articleHold: { holding: true, held: true } }]
  ])('the page is gone over %s', async (_, below) => {
    const page = fakePage();
    const h = setup({ userQuery: page, ...below });
    h.hold.leave(h.done);
    page.phase = 'idle';
    await h.settled();
    expect(h.answers).toEqual([false]);
  });

  // The list has its rows and its frame, and the sheet's key may still arrive.
  test('a sheet that gave up, PTT having drawn nothing since', async () => {
    const page = fakePage('list');
    const h = setup({ boardInfo: page, listSession: { state: 'active' } });
    h.hold.leave(h.done);
    page.phase = 'idle';
    h.hold.changed();
    await tick();
    expect(h.answers).toEqual([false]);
  });

  // The help's way out has no command on the queue.
  describe('a page without an end of its own', () => {
    const leaving = () => {
      const page = fakePage();
      const h = setup({ helpMenu: page });
      h.hold.leave(h.done);
      return { page, h };
    };

    test('PTT silent', async () => {
      const { page, h } = leaving();
      vi.advanceTimersByTime(SILENCE_MS - 1);
      expect(h.answers).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(h.answers).toEqual([false]);
      await h.backBelow(page);
      expect(h.answers).toEqual([false]);
    });

    test('a PTT that keeps sending is waited for, however long it takes', async () => {
      const { page, h } = leaving();
      for (let i = 0; i < 5; ++i) {
        vi.advanceTimersByTime(4000);
        h.core.pttLine.noteReceived();
      }
      expect(h.answers).toEqual([]);
      await h.backBelow(page);
      expect(h.answers).toEqual([true]);
      vi.advanceTimersByTime(STEP_MAX_MS * 2);
      expect(h.answers).toEqual([true]);
    });

    test('a PTT that only ever sends something else', () => {
      const { h } = leaving();
      for (let ms = 1000; ms < STEP_MAX_MS; ms += 1000) {
        vi.advanceTimersByTime(1000);
        h.core.pttLine.noteReceived();
      }
      expect(h.answers).toEqual([]);
      vi.advanceTimersByTime(1000);
      expect(h.answers).toEqual([false]);
    });
  });

  // The page's own message and the run's answer come together: a page whose
  // command still waits is not given up before it.
  test('a command of the page ends the wait, not the clock beside it', async () => {
    const page = fakePage('typing');
    const h = setup({ userQuery: page });
    const { commandQueue } = h.core;
    const step = onFail => commandQueue.enqueue({ keys: 'x', kind: 'user-query', expect: () => false, onFail });
    step(() => step(() => {
      page.phase = 'idle';
      h.core.listSession.state = 'active';
      h.hold.changed();
    }));
    h.hold.leave(h.done);
    vi.advanceTimersByTime(SILENCE_MS * 2 - 1);
    await tick();
    expect(h.answers).toEqual([]);
    vi.advanceTimersByTime(1);
    await tick();
    expect(h.answers).toEqual([false]);
  });

  test('an article being read again under the page ends the wait itself', async () => {
    const page = fakePage('article');
    const articleHold = { holding: true, held: false };
    const h = setup({ postInfo: page, articleHold, listSession: { state: 'suspended' } });
    h.hold.leave(h.done);
    page.phase = 'idle';
    vi.advanceTimersByTime(SILENCE_MS + 100);
    expect(h.answers).toEqual([]);
    articleHold.held = true;
    h.hold.changed();
    await tick();
    expect(h.answers).toEqual([false]);
  });
});
