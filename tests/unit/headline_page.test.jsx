// @unit-env browser
// real-input: tests/e2e/usage/headline_page.usage.spec.js
// The headline page (src/components/HeadlinePage, docs/home-dashboard.md "Headline page")
// as a tab of the main view, drawn from its controller: what a card says, which pictures
// load, what the page says while it waits and when it fails, and where the reader is after
// a refresh. The service and the pictures' addresses are fakes.
import { act, fireEvent, render } from '@testing-library/react';
import { MainView } from '../../src/components/MainView';
import { installHeadlines } from '../../src/js/headlines_tab';
import { MainView as MainViewController } from '../../src/js/main_view';
import { setupI18n } from '../../src/js/i18n';
import '../../src/css/color.css';

const NOW = Date.UTC(2026, 11, 27, 8, 20);
const PIXEL = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="teal"/></svg>');
const aid = (board, n) => (board.replace(/\W/g, '') + 'xxxxxxx').slice(0, 6) + String(n).padStart(2, '0');
const items = (board, n, from = 1) => Array.from({ length: n }, (_, i) => ({
  aid: aid(board, from + i), title: `[問卦] ${board} ${from + i}`, author: 'author' + (from + i),
  createdAt: new Date(NOW - 80 * 60e3).toISOString(), nrec: 100 - 10 * i, picture: `https://pictures.example/${board}/${from + i}.jpg`
}));
const board = (name, title, list) => ({ board: name, title, updated: '2026-12-27T08:00:41.000Z', items: list });
const answer = (more = {}) => ({
  boards: [
    board('Gossiping', '◎[八翻] 聖誕快樂', more.gossiping || items('Gossiping', 8)),
    board('C_Chat', '◎[希洽] 今天看什麼', items('C_Chat', 4)),
    board('Stock', '◎沒有簡稱的標題', items('Stock', 2)),
    board('NBA', undefined, items('NBA', 3).map(i => ({ ...i, picture: undefined })))
  ]
});

beforeAll(() => {
  vi.stubGlobal('navigator', new Proxy(navigator, { get: (nav, key) => (key === 'languages' ? ['zh-TW'] : nav[key]) }));
  setupI18n();
  vi.unstubAllGlobals();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.style.removeProperty('--reader-font');
});

async function open({ json = answer(), stored, addressesOf, pictures = true, mobile = true, layer = false } = {}) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  const home = { state: { visible: true, recents: [] }, onChange(fn) { fn(home.state); return () => {}; }, attachRoot() {}, detachRoot() {}, rootElement: () => null };
  const core = {
    mobile, homeDashboard: home, onMobileChange: () => () => {},
    view: { holdListHint: vi.fn(() => core.hintEnded), flashListHint: vi.fn() }, hintEnded: vi.fn()
  };
  core.mainView = new MainViewController(core);
  const waiting = [];
  const asked = [];
  installHeadlines(core, {
    fetch: () => new Promise((resolve, reject) => waiting.push({ resolve, reject })),
    storage: { getItem: () => (stored ? JSON.stringify(stored) : null), setItem() {} },
    addressesOf: addressesOf || (async function* (href) {
      asked.push(href);
      yield PIXEL;
    })
  });
  core.headlines.showPictures(pictures);
  render(<MainView pttchrome={core} />);
  const page = document.querySelector('[data-main-view-page="headlines"]');
  const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 60)));
  const respond = async (body) => {
    waiting.shift().resolve({ ok: true, json: async () => body });
    await settle();
  };
  const fail = async () => {
    waiting.shift().reject(new TypeError('Failed to fetch'));
    await settle();
  };
  const enter = () => act(() => void core.mainView.switchTo('headlines'));
  if (json) {
    enter();
    await respond(json);
  }
  const copy = () => {
    render(<MainView pttchrome={core} layer />);
    return [...document.querySelectorAll('[data-main-view-page="headlines"]')].at(-1);
  };
  return { core, page, asked, waiting, settle, respond, fail, enter, copy };
}

const section = (page, name) => page.querySelector(`[data-headline-section="${name}"]`);
const cards = el => [...el.querySelectorAll('[data-main-view-row]')];
const text = el => el.textContent.replace(/\s+/g, ' ').trim();

test('a section per board, five articles of each, with the board\'s title of today', async () => {
  const { page } = await open();
  const heads = [...page.querySelectorAll('[data-headline-section]')].map(s => [text(s.querySelector('h2')), text(s.querySelector('.headlineBoardTitle') || { textContent: '' })]);
  expect(heads).toEqual([['Gossiping 頭條', '[八翻] 聖誕快樂'], ['C_Chat 頭條', '[希洽] 今天看什麼'], ['Stock 頭條', '沒有簡稱的標題'], ['NBA 頭條', ''], ['Baseball 頭條', '']]);
  expect(cards(section(page, 'Gossiping'))).toHaveLength(5);
  expect(cards(section(page, 'C_Chat'))).toHaveLength(4);
  expect(text(section(page, 'Baseball'))).toContain('目前沒有頭條');
  expect(text(page)).toContain('的頭條');
});

test('a card says the board, the score in PTT\'s colour, the age, the title and the author', async () => {
  const { page } = await open();
  const [first, second] = cards(section(page, 'Gossiping'));
  expect(first.dataset).toMatchObject({ mainViewRow: 'Gossiping/' + aid('Gossiping', 1), headlineBoard: 'Gossiping', headlineAid: aid('Gossiping', 1) });
  expect(text(first)).toBe('八翻Gossiping爆1小時前[問卦] Gossiping 1author1');
  expect(getComputedStyle(first.querySelector('.q9')).color).toBe('rgb(255, 0, 0)');
  expect(getComputedStyle(first.querySelector('.headlineShortName')).backgroundColor).toBe('rgb(63, 81, 181)');
  expect(second.querySelector('.q11').textContent).toBe('90');
  // No bracket in the board's title: the name alone, in the colour.
  const stock = cards(section(page, 'Stock'))[0];
  expect(stock.querySelector('.headlineBoard').textContent).toBe('Stock');
  expect(getComputedStyle(stock.querySelector('.headlineShortName')).backgroundColor).toBe('rgb(244, 67, 54)');
});

test('the first three are large, the rest small, and one without a picture is text in its rank', async () => {
  const list = items('Gossiping', 5);
  list[1].picture = null;
  const { page } = await open({ json: answer({ gossiping: list }) });
  expect(cards(section(page, 'Gossiping')).map(c => c.dataset.size)).toEqual(['large', 'text', 'large', 'small', 'small']);
  expect(cards(section(page, 'NBA')).map(c => c.dataset.size)).toEqual(['text', 'text', 'text']);
  const [large, plain, , small] = cards(section(page, 'Gossiping')).map(c => c.getBoundingClientRect());
  expect(large.height).toBeGreaterThan(small.height);
  expect(small.height).toBeGreaterThan(plain.height);
});

test('the button shows the rest in place, and goes', async () => {
  const { page } = await open();
  const more = section(page, 'Gossiping').querySelector('button');
  expect(text(more)).toBe('顯示全部 8 篇');
  expect(section(page, 'C_Chat').querySelector('button')).toBeNull();
  const top = more.getBoundingClientRect().top;
  fireEvent.click(more);
  expect(cards(section(page, 'Gossiping'))).toHaveLength(8);
  expect(section(page, 'Gossiping').querySelector('button')).toBeNull();
  expect(cards(section(page, 'Gossiping'))[5].getBoundingClientRect().top).toBeCloseTo(top, 0);
});

test('while nothing is there the page says it loads, that it is slow, and that it failed', async () => {
  const { page, core, enter, fail, respond } = await open({ json: null });
  enter();
  expect(text(page)).toBe('讀取中');
  act(() => core.headlines._set({ slow: true }));
  expect(text(page)).toBe('讀取中，頭條服務回應較慢');
  await fail();
  expect(text(page)).toBe('抓不到頭條，下拉再試');
  act(() => void core.mainView.refreshTarget().refresh('pull'));
  expect(text(page)).toBe('讀取中');
  await respond(answer());
  expect(cards(page).length).toBeGreaterThan(5);
});

test('a refresh keeps the list; its top line says how it goes and what the list is of', async () => {
  const { page, core, fail } = await open();
  const line = () => text(page.querySelector('.headlinesTop'));
  const round = line();
  expect(round).toMatch(/^\d\d:\d\d 的頭條$/);
  act(() => void core.mainView.refreshTarget().refresh('pull'));
  expect(line()).toBe(round + '・更新中');
  await fail();
  expect(line()).toBe(round + '・抓不到新的頭條');
  expect(cards(page).length).toBeGreaterThan(5);
  expect(core.view.flashListHint).toHaveBeenCalledWith('抓不到新的頭條', 3000, 'error');
});

test('a list of another day says its day', async () => {
  const json = answer();
  json.boards.forEach(b => (b.updated = '2026-12-25T08:00:41.000Z'));
  const { page } = await open({ json });
  expect(text(page.querySelector('.headlinesTop'))).toMatch(/^12\/25 \d\d:\d\d 的頭條$/);
});

describe('pictures', () => {
  test('only those near the reader load, more as they scroll', async () => {
    const { page, asked, settle } = await open();
    const all = page.querySelectorAll('[data-headline-picture]').length;
    expect(asked[0]).toBe('https://pictures.example/Gossiping/1.jpg');
    expect(asked.length).toBeLessThan(all);
    page.scrollTop = page.scrollHeight;
    await settle();
    expect(asked).toContain('https://pictures.example/Stock/2.jpg');
    expect(new Set(asked).size, 'each once').toBe(asked.length);
  });

  test('none load while another tab is shown, though the page is drawn', async () => {
    const { page, asked, core, settle, waiting } = await open({ json: null });
    act(() => void core.mainView.switchTo('headlines'));
    act(() => void core.mainView.switchTo('home'));
    waiting.shift().resolve({ ok: true, json: async () => answer() });
    await settle();
    expect(cards(page).length).toBeGreaterThan(5);
    expect(asked).toEqual([]);
    act(() => void core.mainView.switchTo('headlines'));
    await settle();
    expect(asked.length).toBeGreaterThan(0);
  });

  test('with image previews off every card is a text card and nothing loads', async () => {
    const { page, asked } = await open({ pictures: false });
    expect(cards(page).every(c => c.dataset.size === 'text')).toBe(true);
    expect(page.querySelector('img')).toBeNull();
    expect(asked).toEqual([]);
  });

  test('a card keeps its height when its picture arrives, and when it fails', async () => {
    let let_go;
    const gate = new Promise(resolve => (let_go = resolve));
    const { page, settle } = await open({
      async *addressesOf(href) {
        await gate;
        yield /\/[14]\.jpg/.test(href) ? 'data:image/png;base64,broken' : PIXEL;
      }
    });
    const heights = () => cards(section(page, 'Gossiping')).map(c => c.getBoundingClientRect().height);
    const before = heights();
    let_go();
    await settle();
    const [failed, ok, , failedSmall] = cards(section(page, 'Gossiping'));
    await vi.waitFor(() => expect(failed.querySelector('[data-headline-picture]')).toBeNull());
    await vi.waitFor(() => expect(failedSmall.querySelector('[data-headline-picture]')).toBeNull());
    expect(ok.querySelector('img').src).toBe(PIXEL);
    expect(text(failed)).toContain('Gossiping 1');
    expect(heights()).toEqual(before);
  });

  test('one that failed is tried again with a new list', async () => {
    let broken = true;
    const { core, page, respond } = await open({
      async *addressesOf() { if (!broken) yield PIXEL; }
    });
    expect(page.querySelectorAll('img')).toHaveLength(0);
    expect(cards(page)[0].dataset.failed).toBe('');
    broken = false;
    act(() => void core.headlines.refresh());
    await respond(answer());
    expect(cards(page)[0].querySelector('img')).not.toBeNull();
    expect(cards(page)[0].dataset.failed).toBeUndefined();
  });

  test('no picture tells its source where it is shown, except the one source that asks', async () => {
    // The addresses are real ones: no <img> gets to ask for them.
    const { setAttribute } = Element.prototype;
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function(name, value) {
      setAttribute.call(this, this.tagName === 'IMG' && name === 'src' ? 'data-address' : name, value);
    });
    vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(() => {});
    const { page } = await open({
      async *addressesOf(href) { yield /1\.jpg/.test(href) ? 'https://i.verb.tw/a.jpg' : 'https://i.example.com/a.jpg'; }
    });
    const policy = host => page.querySelector(`img[data-address*="${host}"]`).referrerPolicy;
    expect(policy('example')).toBe('no-referrer');
    expect(policy('verb')).toBe('');
  });
});

describe('where the reader is after a refresh', () => {
  const newer = answer({ gossiping: [...items('Gossiping', 3, 11), ...items('Gossiping', 5)] });
  const refresh = async ({ core, respond }, json) => {
    act(() => void core.mainView.refreshTarget().refresh('toolbar'));
    await respond(json);
  };

  test('at the top the page stays at its top', async () => {
    const s = await open();
    await refresh(s, newer);
    expect(s.page.scrollTop).toBe(0);
    expect(cards(s.page)[0].dataset.headlineAid).toBe(aid('Gossiping', 11));
  });

  test('further down the row they read stays under their eyes', async () => {
    const s = await open();
    const row = () => s.page.querySelector(`[data-main-view-row="C_Chat/${aid('C_Chat', 2)}"]`).getBoundingClientRect().top;
    s.page.scrollTop += row() - s.page.getBoundingClientRect().top + 30;
    const before = row();
    await refresh(s, answer({ gossiping: items('Gossiping', 2) }));
    expect(row()).toBeCloseTo(before, 0);
  });

  test('when that row is gone the page is at its top', async () => {
    const s = await open();
    s.page.scrollTop = 500;
    await refresh(s, answer({ gossiping: items('Gossiping', 8, 21) }));
    expect(s.page.scrollTop).toBe(0);
  });

  test('a list that could not be renewed on coming back is where it was left', async () => {
    const s = await open();
    s.page.scrollTop = 500;
    await s.settle();
    act(() => void s.core.mainView.switchTo('home'));
    Date.now.mockReturnValue(NOW + 3600e3);
    s.enter();
    expect(text(s.page)).toBe('讀取中');
    await s.fail();
    expect(s.page.scrollTop).toBe(500);
  });
});

test('the live copy shows the same page, expanded sections and pictures included', async () => {
  const s = await open();
  fireEvent.click(section(s.page, 'Gossiping').querySelector('button'));
  await s.settle();
  const asked = s.asked.length;
  const copy = s.copy();
  expect(text(copy)).toBe(text(s.page));
  expect(copy.querySelectorAll('img').length).toBeGreaterThan(0);
  expect(copy.querySelectorAll('img').length).toBe(s.page.querySelectorAll('img').length);
  await s.settle();
  expect(s.asked.length, 'nothing loads twice').toBe(asked);
});

test('text follows the reader\'s font setting, and the button stays large enough to tap', async () => {
  const { page } = await open();
  const size = () => {
    const [large, , , small] = cards(section(page, 'Gossiping'));
    return {
      title: parseFloat(getComputedStyle(large.querySelector('.headlineTitle')).fontSize),
      button: section(page, 'Gossiping').querySelector('button').getBoundingClientRect().height,
      least: Math.min(...cards(page).map(c => c.getBoundingClientRect().height)),
      inside: large.querySelector('.headlineText').getBoundingClientRect().top >= large.getBoundingClientRect().top &&
        small.scrollHeight <= Math.ceil(small.getBoundingClientRect().height)
    };
  };
  const sizes = [12, 16, 28].map(px => {
    document.documentElement.style.setProperty('--reader-font', px + 'px');
    return size();
  });
  expect(sizes[0].title).toBe(12.75);
  expect(sizes[1].title).toBe(17);
  expect(sizes[2].title).toBe(29.75);
  for (const s of sizes) {
    expect(s.button).toBeGreaterThanOrEqual(44);
    expect(s.least).toBeGreaterThanOrEqual(44);
    expect(s.inside).toBe(true);
  }
});

test('how a refresh goes is said over the page only while the reader is on it', async () => {
  const { core, fail, settle } = await open();
  const { holdListHint, flashListHint } = core.view;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    act(() => void core.headlines.refresh());
    act(() => void vi.advanceTimersByTime(1500));
  } finally {
    vi.useRealTimers();
  }
  expect(holdListHint.mock.calls.map(c => c[0])).toEqual(['頭條服務回應較慢，仍在等待']);
  await fail();
  expect(core.hintEnded).toHaveBeenCalledTimes(1);
  expect(flashListHint.mock.calls.map(c => c[0])).toEqual(['抓不到新的頭條']);
  act(() => void core.headlines.refresh());
  act(() => void core.mainView.switchTo('home'));
  await settle();
  await fail();
  expect(flashListHint).toHaveBeenCalledTimes(1);
});

test('on a desktop the page asks for F5, not for a pull', async () => {
  const { page, enter, fail } = await open({ json: null, mobile: false });
  enter();
  await fail();
  expect(text(page)).toBe('抓不到頭條，按 F5 再試');
});
