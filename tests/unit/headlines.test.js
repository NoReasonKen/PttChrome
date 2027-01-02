// The headline page's controller (src/js/headlines.js, docs/home-dashboard.md "Headline
// page"): when it asks the service, what it keeps, and what it says while it waits and
// when it fails. The service, the clock and the storage are fakes.
import { Headlines, HEADLINES_KEY, DEFAULT_BOARDS } from '../../src/js/headlines';

const T0 = Date.UTC(2026, 11, 27, 8, 20);
const MINUTE = 60e3;
const answer = (aid, updated = '2026-12-27T08:00:41Z') => ({
  boards: [{ board: 'Gossiping', title: '◎[八翻] x', updated, items: [{ aid, title: 't', author: 'a', createdAt: updated, nrec: 5 }] }]
});

function memory(entries) {
  const map = new Map(entries);
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)), map };
}

// `service.answer(json)` and `service.fail()` settle the oldest request still waiting.
function fakeService() {
  const waiting = [];
  const service = {
    calls: [],
    fetch: vi.fn((url, init) => new Promise((resolve, reject) => {
      service.calls.push({ url, init });
      waiting.push({ resolve, reject });
      init.signal.addEventListener('abort', () => reject(new DOMException('gone', 'AbortError')));
    })),
    async respond(response) {
      waiting.shift().resolve(response);
      await vi.advanceTimersByTimeAsync(0);
    },
    answer: json => service.respond({ ok: true, json: async () => json }),
    async fail() {
      waiting.shift().reject(new TypeError('Failed to fetch'));
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  return service;
}

function setup({ storage = memory(), boards } = {}) {
  const service = fakeService();
  const notices = [];
  const page = new Headlines({ fetch: service.fetch, storage, boards, notify: kind => notices.push(kind) });
  return { service, storage, notices, page };
}
const shownAid = page => page.state.list?.boards[0].items[0].aid;

beforeEach(() => vi.useFakeTimers({ now: T0 }));
afterEach(() => vi.useRealTimers());

async function loaded(aid = 'AAAAAAAA', opts) {
  const s = setup(opts);
  s.page.entered('switch');
  await s.service.answer(answer(aid));
  return s;
}

test('the first visit says it loads, then shows the list and keeps it on the device', async () => {
  const { page, service, storage } = setup();
  expect(page.state).toMatchObject({ list: null, loading: false, failed: false });
  page.entered('switch');
  expect(page.state).toMatchObject({ list: null, loading: true });
  expect(service.calls).toHaveLength(1);
  expect(service.calls[0].url).toMatch(/^https:\/\/.*\/api\/headlines$/);
  await service.answer(answer('AAAAAAAA'));
  expect(shownAid(page)).toBe('AAAAAAAA');
  expect(page.state).toMatchObject({ loading: false, slow: false, failed: false });

  // Another start of the app, the same round.
  const later = setup({ storage });
  later.page.entered('switch');
  expect(shownAid(later.page)).toBe('AAAAAAAA');
  expect(later.service.calls, 'no request').toHaveLength(0);
});

test('a switch to the page asks again once a newer round has finished', async () => {
  const { page, service } = await loaded();
  vi.setSystemTime(T0 + 20 * MINUTE);
  page.entered('switch');
  expect(service.calls).toHaveLength(1);
  vi.setSystemTime(T0 + 22 * MINUTE);
  page.entered('switch');
  expect(service.calls).toHaveLength(2);
  expect(page.state, 'the old list is not shown meanwhile').toMatchObject({ list: null, loading: true });
  await service.answer(answer('BBBBBBBB', '2026-12-27T08:30:41Z'));
  expect(shownAid(page)).toBe('BBBBBBBB');
});

test('staying on the page and coming back to it from an opened one change nothing', async () => {
  const { page, service } = await loaded();
  const { state } = page;
  await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE);
  page.entered('shown');
  expect(page.state).toBe(state);
  expect(service.calls).toHaveLength(1);
});

test('shown again with nothing to show, the page loads; after a failure it waits for the reader', async () => {
  const { page, service } = setup();
  page.entered('shown');
  expect(service.calls).toHaveLength(1);
  await service.fail();
  expect(page.state).toMatchObject({ list: null, loading: false, failed: true });
  page.entered('shown');
  expect(service.calls).toHaveLength(1);
  page.entered('switch');
  expect(service.calls, 'a switch tries again').toHaveLength(2);
  expect(page.state.failed).toBe(false);
});

test('a refresh always asks, and leaves the list while it waits', async () => {
  const { page, service } = await loaded();
  page.refresh('pull');
  expect(service.calls).toHaveLength(2);
  expect(shownAid(page)).toBe('AAAAAAAA');
  expect(page.state.loading).toBe(true);
  await service.answer(answer('BBBBBBBB'));
  expect(shownAid(page)).toBe('BBBBBBBB');
  expect(page.state.loading).toBe(false);
});

test('a refresh while one runs, and a switch away and back, are the same request', async () => {
  const { page, service } = setup();
  page.entered('switch');
  page.refresh('toolbar');
  page.entered('switch');
  page.entered('shown');
  expect(service.calls).toHaveLength(1);
  await service.answer(answer('AAAAAAAA'));
  page.refresh('pull');
  page.refresh('pull');
  expect(service.calls).toHaveLength(2);
});

test('it says the service is slow after 1.5 s and gives up after 4.5 s, whatever comes later', async () => {
  const { page, service, notices } = setup();
  page.entered('switch');
  await vi.advanceTimersByTimeAsync(1499);
  expect(page.state.slow).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(page.state).toMatchObject({ loading: true, slow: true });
  await vi.advanceTimersByTimeAsync(2999);
  expect(page.state.loading).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(page.state).toMatchObject({ list: null, loading: false, slow: false, failed: true });
  expect(service.calls[0].init.signal.aborted).toBe(true);
  expect(notices, 'the page itself says it').toEqual([]);
});

test('an answer whose body arrives after the limit changes nothing', async () => {
  const { page, service } = await loaded();
  page.refresh('pull');
  let body;
  await service.respond({ ok: true, json: () => new Promise(resolve => (body = resolve)) });
  await vi.advanceTimersByTimeAsync(4500);
  expect(page.state.failed).toBe(true);
  page.refresh('pull');
  body(answer('LATELATE'));
  await vi.advanceTimersByTimeAsync(0);
  expect(shownAid(page)).toBe('AAAAAAAA');
  expect(page.state.loading, 'the second refresh still waits').toBe(true);
  await service.answer(answer('BBBBBBBB'));
  expect(shownAid(page)).toBe('BBBBBBBB');
});

test('a refresh over a list says apart from the page that it runs, is slow and failed', async () => {
  const { page, notices } = await loaded();
  page.refresh('toolbar');
  expect(notices).toEqual(['updating']);
  await vi.advanceTimersByTimeAsync(1500);
  expect(notices).toEqual(['updating', 'slow']);
  await vi.advanceTimersByTimeAsync(3000);
  expect(notices).toEqual(['updating', 'slow', 'failed']);
  expect(page.state).toMatchObject({ failed: true, loading: false });
  expect(shownAid(page), 'the list stays').toBe('AAAAAAAA');
});

test('an answer that arrives ends the notice, slow or not', async () => {
  const { page, service, notices } = await loaded();
  page.refresh('toolbar');
  await service.answer(answer('BBBBBBBB'));
  expect(notices).toEqual(['updating', 'done']);
  page.refresh('toolbar');
  await vi.advanceTimersByTimeAsync(2000);
  await service.answer(answer('CCCCCCCC'));
  expect(notices.slice(2)).toEqual(['updating', 'slow', 'done']);
});

test('a switch whose request fails brings the older list back and says so', async () => {
  const { page, service, notices } = await loaded();
  vi.setSystemTime(T0 + 60 * MINUTE);
  page.entered('switch');
  await vi.advanceTimersByTimeAsync(1500);
  expect(notices, 'the page itself says that it waits').toEqual([]);
  await service.fail();
  expect(shownAid(page)).toBe('AAAAAAAA');
  expect(notices).toEqual(['failed']);
});

test('the page knows since when its list is up, by the device: again after each request, never in between', async () => {
  const { page, service } = await loaded();
  expect(page.state.shownAt).toBe(T0);
  vi.setSystemTime(T0 + 10 * MINUTE);
  page.entered('switch');
  page.entered('shown');
  page.expand('Gossiping');
  expect(page.state.shownAt).toBe(T0);
  vi.setSystemTime(T0 + 60 * MINUTE);
  page.entered('switch');
  vi.setSystemTime(T0 + 61 * MINUTE);
  await service.fail();
  expect(page.state.shownAt, 'the older list is back').toBe(T0 + 61 * MINUTE);
  vi.setSystemTime(T0 + 90 * MINUTE);
  page.refresh('pull');
  expect(page.state.shownAt, 'the list is still up').toBe(T0 + 61 * MINUTE);
  await service.answer(answer('BBBBBBBB'));
  expect(page.state.shownAt).toBe(T0 + 90 * MINUTE);
});

test('a stored list is up since the page shows it, not since it was fetched', async () => {
  const { storage } = await loaded();
  vi.setSystemTime(T0 + 15 * MINUTE);
  const { page } = setup({ storage });
  page.entered('switch');
  expect(shownAid(page)).toBe('AAAAAAAA');
  expect(page.state.shownAt).toBe(T0 + 15 * MINUTE);
});

test.each([
  ['an error status', { ok: false, status: 500, json: async () => answer('BBBBBBBB') }],
  ['no JSON', { ok: true, json: async () => { throw new SyntaxError('<html>'); } }],
  ['no list', { ok: true, json: async () => ({ error: 'busy' }) }]
])('%s is a failure: the stored list, then a new try', async (_, response) => {
  const { page, service, storage } = await loaded();
  const stored = storage.map.get(HEADLINES_KEY);
  vi.setSystemTime(T0 + 60 * MINUTE);
  page.entered('switch');
  await service.respond(response);
  expect(page.state).toMatchObject({ loading: false, failed: true });
  expect(shownAid(page)).toBe('AAAAAAAA');
  expect(storage.map.get(HEADLINES_KEY), 'the stored list is not replaced').toBe(stored);
  page.entered('switch');
  expect(service.calls, 'still old, so the next switch asks').toHaveLength(3);
});

test('a device clock that was set back asks once, and is right again after it', async () => {
  const { page, service } = await loaded();
  vi.setSystemTime(T0 - 3 * 3600e3);
  page.entered('switch');
  expect(service.calls).toHaveLength(2);
  await service.answer(answer('BBBBBBBB'));
  page.entered('switch');
  expect(service.calls).toHaveLength(2);
});

test('a clock that is hours wrong asks no more often than a right one', async () => {
  vi.setSystemTime(T0 + 7 * 3600e3);
  const { page, service } = await loaded();
  for (let i = 0; i < 5; i++) page.entered('switch');
  expect(service.calls).toHaveLength(1);
});

test.each([['{'], ['null'], ['{"at":1}'], ['{"at":"x","boards":[]}']])('a stored list that cannot be read is none: %s', stored => {
  const { page, service } = setup({ storage: memory([[HEADLINES_KEY, stored]]) });
  page.entered('switch');
  expect(page.state).toMatchObject({ list: null, loading: true });
  expect(service.calls).toHaveLength(1);
});

test('without storage the page works for the session', async () => {
  const storage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } };
  const { page } = await loaded('AAAAAAAA', { storage });
  expect(shownAid(page)).toBe('AAAAAAAA');
});

test('expanded sections stay through a refresh, and listeners hear of every change', async () => {
  const { page, service } = await loaded();
  const heard = vi.fn();
  const stop = page.onChange(heard);
  page.expand('Gossiping');
  expect(page.state.expanded.has('gossiping')).toBe(true);
  expect(heard).toHaveBeenCalledTimes(1);
  page.refresh('pull');
  await service.answer(answer('BBBBBBBB'));
  expect(page.state.expanded.has('gossiping')).toBe(true);
  const before = page.state.expanded;
  page.collapse('Gossiping');
  expect(page.state.expanded.size).toBe(0);
  expect(before.size, 'the state before is left as it was').toBe(1);
  stop();
  heard.mockClear();
  page.expand('NBA');
  expect(heard).not.toHaveBeenCalled();
});

test('the boards shown come from one place and change without a request', async () => {
  expect(DEFAULT_BOARDS).toEqual(['Gossiping', 'C_Chat', 'Stock', 'NBA', 'Baseball']);
  expect(setup().page.state.boards).toEqual(DEFAULT_BOARDS);
  let mine = ['Stock'];
  const { page, service } = await loaded('AAAAAAAA', { boards: () => mine });
  expect(page.state.boards).toEqual(['Stock']);
  mine = ['NBA', 'Gossiping'];
  page.boardsChanged();
  expect(page.state.boards).toEqual(['NBA', 'Gossiping']);
  expect(service.calls).toHaveLength(1);
});

describe('the boards to choose from (管理頭條看板)', () => {
  const both = (aid, updated = '2026-12-27T08:00:41Z') => ({
    boards: [...answer(aid, updated).boards, { board: 'LoL', title: '◎[LoL] y', updated, items: [{ aid: 'LLLLLLLL', title: 't', author: 'a', createdAt: updated, nrec: 5 }] }]
  });
  const choice = page => page.state.newest?.boards.map(b => b.board);

  test('of the newest round they are there without a request, also before the page was opened', async () => {
    const { storage } = await loaded();
    const { page, service } = setup({ storage });
    page.wantsBoards();
    expect(choice(page)).toEqual(['Gossiping']);
    expect(page.state.asking).toBeNull();
    expect(service.calls).toHaveLength(0);
  });

  test('the boards no longer fetched are kept with the list, and known while a newer one is asked for', async () => {
    const { storage, service: first, page: before } = setup();
    before.wantsBoards();
    await first.answer({ ...both('AAAAAAAA'), retired: [{ board: 'Movie', title: '◎[電影] z' }] });
    vi.setSystemTime(T0 + 60 * MINUTE);
    const { page, service } = setup({ storage });
    page.wantsBoards();
    expect(page.state).toMatchObject({ asking: 'waiting', newest: { retired: [{ board: 'Movie', title: '[電影] z' }] } });
    await service.answer(both('BBBBBBBB', '2026-12-27T09:00:41Z'));
    expect(page.state.newest.retired).toEqual([]);
  });

  test('otherwise the setting asks, and the page shows that list when the reader comes', async () => {
    const { page, service } = setup();
    page.wantsBoards();
    page.wantsBoards();
    expect(page.state).toMatchObject({ asking: 'waiting', loading: false });
    await service.answer(both('AAAAAAAA'));
    expect(page.state.asking).toBeNull();
    expect(choice(page)).toEqual(['Gossiping', 'LoL']);
    page.entered('switch');
    expect(shownAid(page)).toBe('AAAAAAAA');
    expect(service.calls).toHaveLength(1);
  });

  test('slow after 1.5 s and given up after 4.5 s, with the old list kept; opened again it asks again', async () => {
    const { page, service, notices } = await loaded();
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.wantsBoards();
    await vi.advanceTimersByTimeAsync(1499);
    expect(page.state.asking).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(page.state.asking).toBe('slow');
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.state.asking).toBe('failed');
    expect(choice(page)).toEqual(['Gossiping']);
    expect(page.state, 'the page says nothing of it').toMatchObject({ loading: false, slow: false, failed: false });
    expect(notices).toEqual([]);
    page.wantsBoards();
    expect(page.state.asking).toBe('waiting');
    expect(service.calls).toHaveLength(3);
  });

  test('a newer list for the setting leaves the page as it is, until the reader switches to it', async () => {
    const { page, service } = await loaded();
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.expand('Gossiping');
    const { list, expanded } = page.state;
    page.wantsBoards();
    await service.answer(both('BBBBBBBB', '2026-12-27T09:00:41Z'));
    expect(page.state.list).toBe(list);
    expect(page.state.expanded).toBe(expanded);
    expect(choice(page)).toEqual(['Gossiping', 'LoL']);
    page.entered('shown');
    expect(page.state.list).toBe(list);
    page.entered('switch');
    expect(shownAid(page)).toBe('BBBBBBBB');
    expect(service.calls).toHaveLength(2);
  });

  test('a page that could show nothing takes the setting\'s list', async () => {
    const { page, service } = setup();
    page.entered('switch');
    await service.fail();
    vi.setSystemTime(T0 + MINUTE);
    page.wantsBoards();
    expect(page.state.failed, 'nothing yet').toBe(true);
    await service.answer(answer('AAAAAAAA'));
    expect(shownAid(page)).toBe('AAAAAAAA');
    expect(page.state).toMatchObject({ failed: false, shownAt: Date.now() });
  });

  test('a board shown that the page\'s list lacks comes from the newest list; the others stay', async () => {
    let mine = ['Gossiping'];
    const { page, service } = await loaded('AAAAAAAA', { boards: () => mine });
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.wantsBoards();
    await service.answer(both('BBBBBBBB', '2026-12-27T09:00:41Z'));
    mine = ['lol', 'Gossiping'];
    page.boardsChanged();
    expect(page.state.list.boards.map(b => [b.board, b.items[0].aid])).toEqual([['Gossiping', 'AAAAAAAA'], ['LoL', 'LLLLLLLL']]);
    expect(page.state.shownAt, 'the ages of the page stay').toBe(T0);
    expect(service.calls).toHaveLength(2);
  });

  test('so does a board shown that the page\'s list has without articles', async () => {
    let mine = ['Gossiping'];
    const { page, service } = await loaded('AAAAAAAA', { boards: () => mine });
    page.refresh();
    const empty = both('AAAAAAAA');
    empty.boards[1].items = [];
    await service.answer(empty);
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.wantsBoards();
    await service.answer(both('BBBBBBBB', '2026-12-27T09:00:41Z'));
    mine = ['Gossiping', 'LoL'];
    page.boardsChanged();
    expect(page.state.list.boards.map(b => [b.board, b.items[0].aid])).toEqual([['Gossiping', 'AAAAAAAA'], ['LoL', 'LLLLLLLL']]);
  });

  test('a board shown before that had no headlines gets none until the reader refreshes', async () => {
    let mine = ['LoL', 'Gossiping'];
    const { page, service } = await loaded('AAAAAAAA', { boards: () => mine });
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.wantsBoards();
    await service.answer(both('BBBBBBBB', '2026-12-27T09:00:41Z'));
    const { list } = page.state;
    mine = ['Gossiping', 'LoL'];
    page.boardsChanged();
    expect(page.state.list).toBe(list);
  });

  test('a refresh of the page while the setting\'s request runs is the same request, and the page takes its list', async () => {
    const { page, service, notices } = await loaded();
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.wantsBoards();
    await vi.advanceTimersByTimeAsync(2000);
    page.refresh();
    expect(page.state).toMatchObject({ loading: true, slow: true });
    expect(notices).toEqual(['slow']);
    await service.answer(answer('BBBBBBBB'));
    expect(shownAid(page)).toBe('BBBBBBBB');
    expect(page.state.loading).toBe(false);
    expect(notices).toEqual(['slow', 'done']);
    expect(service.calls).toHaveLength(2);
  });

  test('a refresh that joins the setting\'s request early says that it updates', async () => {
    const { page, service, notices } = await loaded();
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.wantsBoards();
    expect(notices, 'the setting says it itself').toEqual([]);
    page.refresh();
    expect(notices).toEqual(['updating']);
    await service.fail();
    expect(notices).toEqual(['updating', 'failed']);
    expect(service.calls).toHaveLength(2);
  });

  test('a switch to the page while the setting\'s request runs waits for it, without the old list', async () => {
    const { page, service } = await loaded();
    vi.setSystemTime(T0 + 60 * MINUTE);
    page.wantsBoards();
    page.entered('switch');
    expect(page.state).toMatchObject({ list: null, loading: true });
    await service.answer(answer('BBBBBBBB'));
    expect(shownAid(page)).toBe('BBBBBBBB');
    expect(service.calls).toHaveLength(2);
  });
});
