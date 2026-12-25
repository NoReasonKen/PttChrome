// PageHold (src/js/page_hold.js): which page or sheet holds PTT, asking it to
// leave once, and telling the one run that waits when PTT is on the page below.
import { PageHold } from '../../src/js/page_hold';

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
  const core = {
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

  test('a page without a limit of its own', async () => {
    const page = fakePage();
    const h = setup({ helpMenu: page });
    h.hold.leave(h.done);
    vi.advanceTimersByTime(19999);
    expect(h.answers).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.answers).toEqual([false]);
    await h.backBelow(page);
    expect(h.answers).toEqual([false]);
  });
});
