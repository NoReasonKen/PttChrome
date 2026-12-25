// Journey: read several articles on, then return to the list.
//
// The reader has scrolled a large board's article list back to older
// articles and opens one; pulls up past its next-article card to read the
// next, and past that one's card to the one after; then returns to the list
// with Android's Back or with the right swipe that leaves an article. The
// second article's header carries another title than the list: PTT's title
// edit changes only the list's (bbs.c#edit_title).
//
// What the reader must see (CONCEPTS.md "Every page change stacks", "An
// article's place is proven, or left alone"; docs/next-article.md "The next
// article comes from the list the reader saw"; GLOSSARY "Live layer"):
// - each card offers the article after the one read, by its list title, and
//   the pull opens it within the article bound, titled as its header says;
// - the list shows again within the Back bound, without waiting for PTT, the
//   rows the reader left at the same place, exactly the three articles read
//   shown read and no other row changed;
// - once PTT answers, the same rows, and nothing moves.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, bootPhonePtt, swipeUntil, listRests, androidBack, swipeBack, releasePtt, readerSees, topRow, appBar,
  watchFor, quiet
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { readingRect } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
const {
  articleTitle, articleBodyText, openArticle, expectArticle, articlesInView, leaving, backToList
} = require('./article_journeys');
const { pageShows } = require('./page_predicates');

const BOARD = 'Large';
const SIZE = 3000;
// Every article numbered 4n + 1 had its title edited since it was posted: the
// reader taps a 4n, so the second article read is one of them.
const headerTitle = id => `[閒聊] ${BOARD} draft ${id}`;
const headerTitles = Object.fromEntries(Array.from({ length: SIZE / 4 }, (_, i) => [4 * i + 1, headerTitle(4 * i + 1)]));
const WORLD = { board: BOARD, boards: { [BOARD]: { size: SIZE, headerTitles } }, latency: LATENCY_MS };

const WAYS = [
  { name: 'Android\'s Back', back: androidBack },
  { name: 'the right swipe', back: swipeBack }
];

// The read mark of every card loaded on the list on top (`+` unread, '' read:
// a read row has no mark), by article number.
async function marks(page) {
  const { page: top } = await readerSees(page);
  const root = top === 'main' ? MAIN : `[data-stack-layer="${top}"]:not([data-stack-parked])`;
  return page.locator(root).first().evaluate(main => Object.fromEntries(
    [...main.querySelectorAll('.listBodyView > .listCard')]
      .map(card => [/\d+/.exec(card.querySelector('.listCardNum')?.textContent)?.[0], card.querySelector('.listCardMark')?.textContent.trim() ?? ''])
      .filter(([num]) => num)));
}

// Every card both lists hold reads as it did, except those of `read`.
function expectOnlyRead(now, before, read) {
  const ids = Object.keys(now).filter(id => id in before);
  expect(ids, 'the articles read are on the list').toEqual(expect.arrayContaining(read.map(String)));
  expect(Object.fromEntries(ids.map(id => [id, now[id]])), 'the articles read show read, no other row changed')
    .toEqual(Object.fromEntries(ids.map(id => [id, read.includes(Number(id)) ? '' : before[id]])));
}

// The pull past the card at the article's end opens article `id`, titled
// `title` by its header.
async function pullOn(page, id, title) {
  await quiet(page);
  await expect(page.locator('#nextArticleCard'), 'the card offers the next article').toContainText(articleTitle(BOARD, id));
  const reading = await readingRect(page, MAIN);
  const x = reading.left + reading.width / 2;
  const from = reading.top + reading.height - 20;
  await watchFor(page, 'article', pageShows, { arg: articleBodyText(id), max: BOUNDS.ARTICLE_MS + 5000 });
  await touchDrag(page, { x, y: from }, { x, y: from - 260 });
  await expectArticle(page, BOARD, id, title);
}

for (const way of WAYS) {
  test(`three articles read on with the next-article pull, then ${way.name}: every one shows read`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    // Older than the screen the list opened on, and showing three articles to
    // read, the first of them a 4n below the top row.
    const firstToRead = ids => ids.find((id, i) => i > 0 && id % 4 === 0 && ids.includes(id + 2));
    await swipeUntil(page, 500, async () => {
      await quiet(page);
      const ids = await articlesInView(page);
      return ids.at(-1) < SIZE - 10 && firstToRead(ids) !== undefined;
    }, 'three older articles to read show');
    const first = firstToRead(await articlesInView(page));
    const read = [first, first + 1, first + 2];
    const left = await leaving(page);
    const before = await marks(page);
    expect(read.map(id => before[id]), 'the three are unread').toEqual(['+', '+', '+']);

    await openArticle(page, BOARD, first, '.listCardTitleText');
    await pullOn(page, first + 1, headerTitle(first + 1));
    expect((await appBar(page)).title, 'not by the list\'s title').not.toContain(articleTitle(BOARD, first + 1));
    await pullOn(page, first + 2);
    await quiet(page);

    await backToList(page, left, way.back, { release: false, read });
    const rows = (await readerSees(page)).rows;
    const held = await topRow(page, `[data-stack-layer]:not([data-stack-parked])`);
    expect(held, 'at the same place').toEqual(left.top);
    expectOnlyRead(await marks(page), before, read);
    await releasePtt(page);
    await listRests(page);
    await quiet(page);
    expect((await readerSees(page)).rows, 'once PTT answers, the same rows').toEqual(rows);
    expect(await topRow(page), 'at the same place').toEqual(left.top);
    expectOnlyRead(await marks(page), before, read);
  });
}
