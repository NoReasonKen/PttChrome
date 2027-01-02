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
import '../../src/css/mobile_chrome_palette.css';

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

async function open({ json = answer(), stored, addressesOf, pictures = true, mobile = true, layer = false, boards = null } = {}) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  const heard = [];
  const home = {
    state: { visible: true, recents: [] },
    onChange(fn) { heard.push(fn); fn(home.state); return () => {}; },
    show(visible) { home.state = { ...home.state, visible }; heard.forEach(fn => fn(home.state)); },
    attachRoot() {}, detachRoot() {}, rootElement: () => null
  };
  const core = {
    mobile, homeDashboard: home, onMobileChange: () => () => {},
    view: { holdListHint: vi.fn(() => core.hintEnded), flashListHint: vi.fn() }, hintEnded: vi.fn()
  };
  core.mainView = new MainViewController(core);
  const waiting = [];
  const asked = [];
  installHeadlines(core, {
    fetch: () => new Promise((resolve, reject) => waiting.push({ resolve, reject })),
    storage: { getItem: key => (key === 'pttchrome.headlineBoards.v1' ? boards && JSON.stringify(boards) : stored ? JSON.stringify(stored) : null), setItem() {} },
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
  return { core, home, page, asked, waiting, settle, respond, fail, enter, copy };
}

const section = (page, name) => page.querySelector(`[data-headline-section="${name}"]`);
const cards = el => [...el.querySelectorAll('[data-main-view-row]')];
const text = el => el.textContent.replace(/\s+/g, ' ').trim();

test('a section per board, five articles of each, with the board\'s title of today', async () => {
  const { page } = await open();
  const heads = [...page.querySelectorAll('[data-headline-section]')].map(s => [text(s.querySelector('h2')), text(s.querySelector('.headlineBoardTitle') || { textContent: '' })]);
  expect(heads).toEqual([['Gossiping 頭條', '[八翻] 聖誕快樂'], ['C_Chat 頭條', '[希洽] 今天看什麼'], ['Stock 頭條', '沒有簡稱的標題'], ['NBA 頭條', '']]);
  expect(cards(section(page, 'Gossiping'))).toHaveLength(5);
  expect(cards(section(page, 'C_Chat'))).toHaveLength(4);
  expect(text(page.querySelector('.headlines'))).toMatch(/^Gossiping 頭條/);
});

test('a chosen board without articles is not shown, and with none at all the page says so once', async () => {
  const { page, core, respond } = await open();
  // Baseball is missing from the answer; Stock is there without articles.
  expect(section(page, 'Baseball')).toBeNull();
  act(() => void core.headlines.refresh());
  const json = answer();
  json.boards[2].items = [];
  await respond(json);
  expect([...page.querySelectorAll('h2')].map(text)).toEqual(['Gossiping 頭條', 'C_Chat 頭條', 'NBA 頭條']);
  expect(text(page)).not.toContain('目前沒有頭條');
  act(() => void core.headlines.refresh());
  await respond({ boards: answer().boards.map(b => ({ ...b, items: [] })) });
  expect(text(page)).toBe('目前沒有頭條');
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
  // A title of one line in both: the picture makes the card no higher.
  expect(small.height).toBe(plain.height);
});

test('the space above a board\'s name is the same after a card, after a button and under the bar', async () => {
  const { page } = await open();
  const box = el => el.getBoundingClientRect();
  const above = [...page.querySelectorAll('[data-headline-section]')].map(s => {
    const before = s.previousElementSibling;
    return box(s.querySelector('h2')).top - (before ? box(before.lastElementChild).bottom : box(page).top);
  });
  expect(above).toHaveLength(4);
  above.forEach(space => expect(space).toBeCloseTo(above[0], 1));
});

test('the button shows the rest in place, then hides it again', async () => {
  const { page } = await open();
  const more = section(page, 'Gossiping').querySelector('button');
  expect(text(more)).toBe('顯示全部 8 篇');
  expect(section(page, 'C_Chat').querySelector('button')).toBeNull();
  const top = more.getBoundingClientRect().top;
  fireEvent.click(more);
  expect(cards(section(page, 'Gossiping'))).toHaveLength(8);
  expect(cards(section(page, 'Gossiping'))[5].getBoundingClientRect().top).toBeCloseTo(top, 0);
  expect(text(section(page, 'Gossiping').querySelector('button'))).toBe('隱藏至 5 篇');
  fireEvent.click(more);
  expect(cards(section(page, 'Gossiping'))).toHaveLength(5);
  expect(text(more)).toBe('顯示全部 8 篇');
});

test('hiding the rest leaves the button where the reader tapped it, on the page and its live copy', async () => {
  const s = await open();
  const copy = s.copy();
  const pages = [s.page, copy];
  const button = page => section(page, 'Gossiping').querySelector('button');
  const placeOf = page => button(page).getBoundingClientRect().top - page.getBoundingClientRect().top;
  fireEvent.click(button(s.page));
  // Each page at a place of its own.
  pages.forEach((page, i) => (page.scrollTop += placeOf(page) - 300 - 40 * i));
  const before = pages.map(placeOf);
  expect(before[0]).toBeCloseTo(300, 0);
  fireEvent.click(button(s.page));
  expect(pages.map(page => cards(section(page, 'Gossiping')).length)).toEqual([5, 5]);
  pages.forEach((page, i) => expect(placeOf(page)).toBeCloseTo(before[i], 0));
});

test('a section that fits above the button is shown from the top of the page', async () => {
  const { page } = await open({ pictures: false });
  const more = section(page, 'Gossiping').querySelector('button');
  fireEvent.click(more);
  page.scrollTop = 1;
  fireEvent.click(more);
  expect(page.scrollTop).toBe(0);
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

test('a refresh keeps the list; how it goes is said over the page and moves nothing', async () => {
  const { page, core, fail, respond } = await open();
  const { holdListHint, flashListHint } = core.view;
  const shown = text(page);
  const top = () => cards(page)[0].getBoundingClientRect().top;
  const before = top();
  const refresh = () => act(() => void core.mainView.refreshTarget().refresh('pull'));
  refresh();
  expect(holdListHint.mock.calls.map(c => c[0])).toEqual(['更新中']);
  expect([text(page), top()]).toEqual([shown, before]);
  await fail();
  expect(core.hintEnded).toHaveBeenCalledTimes(1);
  expect(flashListHint.mock.calls).toEqual([['抓不到新的頭條', 3000, 'error']]);
  expect([text(page), top()]).toEqual([shown, before]);
  refresh();
  await respond(answer());
  expect(core.hintEnded).toHaveBeenCalledTimes(2);
  expect(flashListHint).toHaveBeenCalledTimes(1);
});

test('coming to the page, a request that fails shows the older list and says so', async () => {
  const { page, core, enter, fail } = await open({ json: null, stored: { at: NOW - 24 * 3600e3, ...answer() } });
  enter();
  expect(text(page)).toBe('讀取中');
  expect(core.view.holdListHint).not.toHaveBeenCalled();
  await fail();
  expect(cards(page).length).toBeGreaterThan(5);
  expect(core.view.flashListHint.mock.calls).toEqual([['抓不到新的頭條', 3000, 'error']]);
});

test('an age counts from when the page put the list up, however old the list is', async () => {
  const { page, core, enter, fail, respond } = await open({ json: null, stored: { at: NOW - 24 * 3600e3, ...answer() } });
  const age = () => cards(page)[0].querySelector('.headlineAge').textContent;
  const at = ms => Date.now.mockReturnValue(NOW + ms);
  enter();
  at(5 * 3600e3);
  await fail();
  expect(age()).toBe('6小時前');
  at(9 * 3600e3);
  act(() => core.headlines.expand('Gossiping'));
  act(() => core.headlines.entered('shown'));
  expect(age(), 'it does not tick').toBe('6小時前');
  act(() => void core.headlines.refresh());
  expect(age()).toBe('6小時前');
  // A clock behind the articles'.
  at(-3 * 3600e3);
  await respond(answer());
  expect(age()).toBe('剛剛');
});

describe('colours', () => {
  // [red, green, blue], a translucent one over `under`.
  const rgb = (css, under = [0, 0, 0]) => {
    const [r, g, b, a = 1] = css.match(/[\d.]+/g).map(Number);
    return [r, g, b].map((c, i) => c * a + under[i] * (1 - a));
  };
  const light = css => rgb(css).map(c => c / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  // CIE lightness, 0 to 100: one is the least an eye tells apart side by side.
  const lightness = css => 116 * Math.cbrt(light(css)) - 16;

  test('from dark to light: the bars, the page, its button, a small card, each step to be seen', async () => {
    const { page } = await open();
    const bar = document.createElement('i');
    bar.style.background = 'var(--mobile-chrome-bar-background)';
    page.append(bar);
    const of = el => getComputedStyle(el).backgroundColor;
    const steps = [bar, page, page.querySelector('.headlinesMore'), page.querySelector('[data-size="small"]')].map(of).map(lightness);
    bar.remove();
    steps.slice(1).forEach((step, i) => expect(step - steps[i]).toBeGreaterThan(2.5));
    expect(of(page.querySelector('[data-size="text"]'))).toBe(of(page.querySelector('[data-size="small"]')));
  });

  test('its texts stand out from what they are on', async () => {
    const json = answer();
    json.boards.push(board('Baseball', '', []));
    const { page } = await open({ json });
    const color = el => getComputedStyle(el).color;
    const on = (selector, under) => contrast(color(page.querySelector(selector)), getComputedStyle(under).backgroundColor);
    const small = page.querySelector('[data-size="small"]');
    for (const text of ['.headlineTitle', '.headlineAge', '.headlineAuthor']) {
      expect(on(`[data-size="small"] ${text}`, small), text).toBeGreaterThanOrEqual(4.5);
    }
    for (const text of ['h2', '.headlineBoardTitle']) expect(on(text, page), text).toBeGreaterThanOrEqual(4.5);
    expect(on('.headlinesMore', page.querySelector('.headlinesMore'))).toBeGreaterThanOrEqual(4.5);
  });

  test('so does what it says when it has nothing to show', async () => {
    const { page, enter } = await open({ json: null });
    enter();
    expect(contrast(getComputedStyle(page.querySelector('.headlinesNone')).color, getComputedStyle(page).backgroundColor)).toBeGreaterThanOrEqual(4.5);
  });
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

  test('a card keeps its height and its text\'s place when its picture arrives, and when it fails', async () => {
    let let_go;
    const gate = new Promise(resolve => (let_go = resolve));
    const { page, settle } = await open({
      async *addressesOf(href) {
        await gate;
        yield /\/[14]\.jpg/.test(href) ? 'data:image/png;base64,broken' : PIXEL;
      }
    });
    const places = () => cards(section(page, 'Gossiping')).flatMap(c => [c.getBoundingClientRect().height, c.querySelector('.headlineTitle').getBoundingClientRect().top]);
    const dark = card => getComputedStyle(card.querySelector('.headlineText')).backgroundImage !== 'none';
    const before = places();
    expect(dark(cards(page)[1]), 'nothing to darken yet').toBe(false);
    let_go();
    await settle();
    const [failed, ok, , failedSmall] = cards(section(page, 'Gossiping'));
    await vi.waitFor(() => expect(failed.querySelector('img')).toBeNull());
    await vi.waitFor(() => expect(failedSmall.querySelector('img')).toBeNull());
    expect(ok.querySelector('img').src).toBe(PIXEL);
    expect(text(failed)).toContain('Gossiping 1');
    expect(places()).toEqual(before);
    expect([dark(ok), dark(failed)]).toEqual([true, false]);
  });

  test('a small card is as high as its text; the whole picture fits beside it, whatever its shape', async () => {
    const picture = (w, h) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>`);
    const addresses = { 4: picture(200, 2000), 5: picture(2000, 200), 6: picture(200, 2000), 7: 'data:image/png;base64,broken', 8: 'data:image/png;base64,broken' };
    let arrive;
    const gate = new Promise(resolve => (arrive = resolve));
    const list = items('Gossiping', 8);
    const long = '這個標題寫得很長，'.repeat(12);
    list[5].title = list[6].title = long;
    const { page, settle, core } = await open({
      json: answer({ gossiping: list }),
      async *addressesOf(href) {
        await gate;
        const address = addresses[/Gossiping\/(\d)/.exec(href)?.[1]];
        if (address) yield address;
      }
    });
    act(() => core.headlines.expand('Gossiping'));
    const small = cards(section(page, 'Gossiping')).slice(3);
    const heights = () => small.map(c => c.getBoundingClientRect().height);
    const before = heights();
    const [one, , two] = before;
    const lineOf = parseFloat(getComputedStyle(small[0].querySelector('.headlineTitle')).lineHeight);
    expect(two - one, 'a second line of the title').toBeCloseTo(lineOf, 0);
    expect(before.map(h => Math.round(h))).toEqual([one, one, two, two, one].map(h => Math.round(h)));
    small[0].scrollIntoView();
    arrive();
    await settle();
    await vi.waitFor(() => expect(small.map(c => !!c.querySelector('img'))).toEqual([true, true, true, false, false]));
    await vi.waitFor(() => expect(small[2].querySelector('img').naturalHeight).toBe(2000));
    expect(heights()).toEqual(before);
    for (const card of small) {
      const [outer, room] = [card, card.querySelector('[data-headline-picture]')].map(el => el.getBoundingClientRect());
      expect(room.width).toBe(80);
      const around = [room.left - outer.left, room.top - outer.top, outer.bottom - room.bottom];
      around.forEach((space, i) => expect(space).toBeCloseTo([10, 5, 5][i], 1));
      const img = card.querySelector('img');
      if (!img) continue;
      expect(getComputedStyle(img).objectFit).toBe('contain');
      expect([img.getBoundingClientRect().width, img.getBoundingClientRect().height]).toEqual([room.width, room.height]);
    }
    expect(new Set(small.map(c => c.querySelector('.headlineTitle').getBoundingClientRect().left)).size, 'titles line up').toBe(1);
  });

  test('one that failed is tried again with a new list', async () => {
    let broken = true;
    const { core, page, respond } = await open({
      async *addressesOf() { if (!broken) yield PIXEL; }
    });
    expect(page.querySelectorAll('img')).toHaveLength(0);
    broken = false;
    act(() => void core.headlines.refresh());
    await respond(answer());
    expect(cards(page)[0].querySelector('img')).not.toBeNull();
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

  test('a board above it that has nothing any more, then has again, leaves it there', async () => {
    const s = await open();
    const row = () => s.page.querySelector(`[data-main-view-row="C_Chat/${aid('C_Chat', 2)}"]`).getBoundingClientRect().top;
    s.page.scrollTop += row() - s.page.getBoundingClientRect().top + 30;
    const before = row();
    await refresh(s, answer({ gossiping: [] }));
    expect(section(s.page, 'Gossiping')).toBeNull();
    expect(Math.abs(row() - before), 'rounded each time').toBeLessThanOrEqual(1);
    await refresh(s, answer());
    expect(section(s.page, 'Gossiping')).not.toBeNull();
    expect(Math.abs(row() - before), 'rounded each time').toBeLessThanOrEqual(1);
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
  expect(holdListHint.mock.calls.map(c => c[0])).toEqual(['更新中', '頭條服務回應較慢，仍在等待']);
  await fail();
  expect(core.hintEnded).toHaveBeenCalledTimes(2);
  expect(flashListHint.mock.calls.map(c => c[0])).toEqual(['抓不到新的頭條']);
  act(() => void core.headlines.refresh());
  act(() => void core.mainView.switchTo('home'));
  expect(core.hintEnded, 'no longer on the page').toHaveBeenCalledTimes(3);
  await settle();
  await fail();
  expect(flashListHint).toHaveBeenCalledTimes(1);
});

test('a refresh that failed while another page was open is said when the reader is back', async () => {
  const { page, core, home, fail, settle } = await open();
  act(() => void core.headlines.refresh());
  act(() => home.show(false));
  await settle();
  await fail();
  expect(core.view.flashListHint).not.toHaveBeenCalled();
  act(() => home.show(true));
  expect(core.view.flashListHint.mock.calls.map(c => c[0])).toEqual(['抓不到新的頭條']);
  act(() => home.show(false));
  act(() => home.show(true));
  expect(core.view.flashListHint, 'once').toHaveBeenCalledTimes(1);
  expect(cards(page).length).toBeGreaterThan(5);
});

test('on a desktop the page asks for F5, not for a pull', async () => {
  const { page, enter, fail } = await open({ json: null, mobile: false });
  enter();
  await fail();
  expect(text(page)).toBe('抓不到頭條，按 F5 再試');
});

describe('the boards the reader chose (#600)', () => {
  const names = page => [...page.querySelectorAll('[data-headline-section]')].map(s => s.dataset.headlineSection);
  const choose = (core, list) => act(() => void core.headlineBoards.change(() => list));
  const rowTop = (page, name, n) => page.querySelector(`[data-main-view-row="${name}/${aid(name, n)}"]`).getBoundingClientRect().top;
  const readDownTo = (page, name, n) => {
    page.scrollTop += rowTop(page, name, n) - page.getBoundingClientRect().top + 30;
    return rowTop(page, name, n);
  };

  test('the sections are the stored boards in their order, and a change shows at once without a request', async () => {
    const { page, core, waiting } = await open({ boards: ['Stock', 'Gossiping'] });
    expect(names(page)).toEqual(['Stock', 'Gossiping']);
    choose(core, ['NBA', 'Stock']);
    expect(names(page)).toEqual(['NBA', 'Stock']);
    expect(waiting).toHaveLength(0);
  });

  test('with every board hidden the page says so and where to choose some, and nothing else', async () => {
    const { page, enter, core, respond } = await open({ json: null, boards: [] });
    const message = '沒有顯示任何看板。到「更多 → 設定 → 本機設定 → 管理頭條看板」選擇要顯示的看板。';
    enter();
    expect(text(page)).toBe(message);
    await respond(answer());
    expect(text(page)).toBe(message);
    expect(page.querySelectorAll('button, a')).toHaveLength(0);
    choose(core, ['Stock']);
    expect(names(page)).toEqual(['Stock']);
    expect(text(page)).not.toContain('沒有顯示任何看板');
  });

  test('with only boards the service no longer fetches the page says there are no headlines, not that none is shown', async () => {
    const { page, enter, respond } = await open({ json: null, boards: ['Movie'] });
    enter();
    expect(text(page)).not.toContain('沒有顯示任何看板');
    await respond(answer());
    expect(text(page)).toBe('目前沒有頭條');
  });

  test('on a desktop the way starts at the right-click menu', async () => {
    const { page } = await open({ boards: [], mobile: false });
    expect(text(page)).toBe('沒有顯示任何看板。到「設定 → 本機設定 → 管理頭條看板」選擇要顯示的看板。');
  });

  test('the row being read stays when sections above it come, go or move', async () => {
    const { page, core } = await open();
    const before = readDownTo(page, 'C_Chat', 2);
    for (const list of [['C_Chat', 'Stock', 'NBA'], ['Gossiping', 'NBA', 'C_Chat', 'Stock'], ['Stock', 'C_Chat', 'Gossiping', 'NBA']]) {
      choose(core, list);
      expect(Math.abs(rowTop(page, 'C_Chat', 2) - before), list.join()).toBeLessThanOrEqual(1);
    }
  });

  test('when its board is hidden the nearest row that is left stays instead', async () => {
    const { page, core } = await open();
    readDownTo(page, 'C_Chat', 3);
    const next = rowTop(page, 'Stock', 1);
    choose(core, ['Gossiping', 'Stock', 'NBA']);
    expect(Math.abs(rowTop(page, 'Stock', 1) - next)).toBeLessThanOrEqual(1);
  });

  test('at the top the page stays at its top', async () => {
    const { page, core } = await open();
    choose(core, ['NBA', 'Gossiping']);
    expect(page.scrollTop).toBe(0);
  });

  test('a board taken from a newer list: the rest of the page, its time and its expanded section stay', async () => {
    const { page, core, respond } = await open();
    fireEvent.click(section(page, 'Gossiping').querySelector('button'));
    const { shownAt } = core.headlines.state;
    const before = text(section(page, 'Gossiping'));
    Date.now.mockReturnValue(NOW + 2 * 3600e3);
    act(() => core.headlines.wantsBoards());
    const newer = answer({ gossiping: items('Gossiping', 8, 21) });
    newer.boards.push(board('LoL', '◎[LoL] 世界賽', items('LoL', 2)));
    await respond(newer);
    expect(text(section(page, 'Gossiping'))).toBe(before);
    choose(core, ['LoL', 'Gossiping', 'Baseball']);
    expect(text(section(page, 'Gossiping'))).toBe(before);
    expect(cards(section(page, 'Gossiping'))).toHaveLength(8);
    expect(core.headlines.state.shownAt, 'the time the ages count from').toBe(shownAt);
    expect(cards(section(page, 'LoL'))).toHaveLength(2);
  });
});
