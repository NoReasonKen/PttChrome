// Steps the article-list journeys share (journeys 5, 7, 8, 9 and 10 of the
// usage tests, tests/e2e/usage/README.md): open a board's article list, open
// an article, go back, each checked by what the reader sees and how soon.
const { expect } = require('./fixtures');
const {
  MAIN, ANY_LAYER, readerSees, topRow, shownRows, appBar, tapCardPart, listRests, holdPtt, releasePtt,
  heldAnswers, watchFor, watched, pttWhere, expectContiguous
} = require('../helpers/phone_ptt');
const { BOUNDS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const { readerHasRowMatching, readerTopRowIs, pageShows } = require('./page_predicates');

// The controlled PTT titles article N of board B "[閒聊] B topic N" and
// numbers it N (helpers/phone_ptt.js), so a row's text names its article.
const articleTitle = (board, id) => `${board} topic ${id}`;
const rowIs = (board, id) => new RegExp(`${articleTitle(board, id)}(?!\\d)`);

// The row pattern (a regular expression's source) of article `id` of `board`.
// `watchFor(page, name, readerHasRowMatching, { arg: articleRowPattern(board, id) })`
const articleRowPattern = (board, id) => rowIs(board, id).source;

// The text article `id`'s body shows: `watchFor(page, name, pageShows, { arg: articleBodyText(id) })`
const articleBodyText = id => `Body of article ${id} by`;

// The reader taps a board card (on `part` of it, see tapCardPart): its
// article list slides in and shows the board's newest article within the
// open bound, as easy-reading cards, the App Bar naming the board (draft C3:
// "文章列表（easy-reading 卡片）出現，停在最新文章").
async function openBoard(page, card, board, newest, part) {
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(board, newest), max: BOUNDS.OPEN_MS + 5000 });
  await tapCardPart(page, card, part);
  return expectArticleList(page, board, newest);
}

// After a tap already made: the article list shows within the open bound, or
// within `within` ms for a PTT slower than LATENCY_MS.
async function expectArticleList(page, board, newest, { within = BOUNDS.OPEN_MS } = {}) {
  const ms = await watched(page, 'articles');
  expect(ms, `${board}'s article list shows its newest article within ${within} ms of the tap`).toBeLessThanOrEqual(within);
  await listRests(page);
  expect((await appBar(page)).title, 'the App Bar names the board').toBe(board);
  const sees = await readerSees(page);
  expect(sees.rows.some(r => rowIs(board, newest).test(r)), 'the newest article shows').toBe(true);
  const rows = await shownRows(page);
  expect(rows.every(r => r.author), 'every row is an article card').toBe(true);
  expectContiguous(rows);
  // Its ★ rows (置底文), if any, follow the newest article and have no number.
  expect(Number(rows.filter(r => r.num).at(-1).num), 'the list ends at the newest article').toBe(newest);
  return ms;
}

// The card of article `id` on the list on top: the real list, or the list
// Back revealed while PTT has not answered yet (a live layer).
const articleCard = (page, id) => page.locator(`${MAIN} .listCard, ${ANY_LAYER} .listCard`).filter({
  has: page.locator('.listCardNum', { hasText: new RegExp(`^\\s*>?\\s*${id}\\s*$`) })
}).first();

// Articles whose cards show wholly on the list, top to bottom.
async function articlesInView(page) {
  return page.locator(MAIN).first().evaluate(main => {
    const view = main.querySelector('.listBodyView');
    const r = view.getBoundingClientRect();
    return [...view.querySelectorAll(':scope > .listCard')].filter(c => {
      const b = c.getBoundingClientRect();
      return b.top >= r.top && b.bottom <= r.bottom && /\d/.test(c.querySelector('.listCardNum')?.textContent || '');
    }).map(c => Number(/\d+/.exec(c.querySelector('.listCardNum').textContent)[0]));
  });
}

// The reader taps article `id`'s card on `part` of it: the article slides in
// and shows its body within the article bound, and it is the article tapped
// (PTT opened it, its title and body show).
async function openArticle(page, board, id, part) {
  await watchFor(page, 'article', pageShows, { arg: articleBodyText(id), max: BOUNDS.ARTICLE_MS + 5000 });
  await tapCardPart(page, articleCard(page, id), part);
  return expectArticle(page, board, id);
}

// `title`: what the article's header says, when not the list's title.
async function expectArticle(page, board, id, title = articleTitle(board, id)) {
  const ms = await watched(page, 'article');
  expect(ms, `article ${id} shows its body within ${BOUNDS.ARTICLE_MS} ms of the tap`).toBeLessThanOrEqual(BOUNDS.ARTICLE_MS);
  // The App Bar's title is the article's title, its subtitle the board.
  const bar = await appBar(page);
  expect(bar.title, 'the App Bar names the article tapped').toContain(title);
  expect(bar.subtitle, 'and its board').toContain(board);
  await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id), 'PTT opened the article tapped').toBe(id);
  expect((await pttWhere(page)).surface).toBe('article');
  return ms;
}

// What the reader left on a list: the rows they see and the top row's place.
const leaving = async page => ({ sees: await readerSees(page), top: await topRow(page) });

// The reader goes back (`back`: Android's Back or the swipe) with PTT not
// answering: the list shows again within the Back bound, the rows the reader
// left. With `release`, PTT then answers and nothing moves.
// `read`: the article read meanwhile (or an array of them), whose row the
// list now shows read
// (GLOSSARY "Live layer": only what the reader has read since is marked on
// the page left), its unread mark gone.
const markedRead = (rows, id) => rows.map(r => (new RegExp(`topic ${id} ${id}`).test(r) ? r.replace(/ \+(?=\d{1,2}\/\d{2}$)/, ' ') : r));

async function backToList(page, left, back, { release = true, read = null } = {}) {
  if (read != null) {
    let rows = left.sees.rows;
    for (const id of [read].flat()) {
      const marked = markedRead(rows, id);
      expect(marked, `the row of article ${id} is on the list left, unread`).not.toEqual(rows);
      rows = marked;
    }
    left = { ...left, sees: { ...left.sees, rows } };
  }
  await holdPtt(page);
  await watchFor(page, 'back', readerTopRowIs, { arg: left.sees.rows[0], max: 10000 });
  await back(page);
  const ms = await watched(page, 'back');
  expectBackShown(ms, `the list shows within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`);
  const shown = await readerSees(page);
  expect(shown.rows, 'the rows the reader left').toEqual(left.sees.rows);
  expect(shown.title, 'the App Bar is the list\'s again').toBe(left.sees.title);
  // Back reached PTT, whose answer is held: the list came from the app.
  await expect.poll(() => heldAnswers(page), 'PTT\'s answer to Back is held').toBeGreaterThan(0);
  if (!release) return ms;
  await releasePtt(page);
  await listRests(page);
  const settled = await readerSees(page);
  expect(settled.rows, 'once PTT answers, the same rows').toEqual(left.sees.rows);
  expect(await topRow(page), 'at the same place').toEqual(left.top);
  expectContiguous(await shownRows(page));
  return ms;
}

module.exports = {
  articleTitle, rowIs, articleRowPattern, articleBodyText, openBoard, expectArticleList, articleCard, articlesInView,
  openArticle, expectArticle, leaving, backToList
};
