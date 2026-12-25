// Journey: swipe right on a page still loading, and open something else.
//
// The reader taps an article on a board's list, pulls past the next-article
// card at an article's end, or taps a 好讀我的最愛 button on the home
// dashboard, and changes their mind while the page still loads (讀取中, or
// the next article's veil): they drag it to the right with a finger, as they
// would any page, and lift past half the screen. Or they drag it a little,
// lift, and read on.
//
// What the reader must see (#455; CONCEPTS.md "Every page change stacks",
// "Every action assumes PTT has moved"; docs/article-swipe-drawer-spec.md):
// - lifted past half the screen, the page left shows again within the Back
//   bound, PTT not answering, as the reader left it; it takes a tap at once,
//   and once PTT has caught up what was tapped opens;
// - swiped the moment the page is in, PTT answering at its usual speed
//   (before, during or after the swipe): the page left, all the same;
// - lifted short, the page slides back and what was asked for opens.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  MAIN, ANY_LAYER, bootPhonePtt, swipeList, listRests, holdPtt, holdFrom, stopLimits, releasePtt, heldAnswers, watchFor, watched, tapCardPart, tapAt, quiet, topRow,
  readerSees, homeSees, pttWhere, swipeBack
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { beginArticleTouch } = require('../helpers/article_gestures');
const { readingRect } = require('../helpers/layout');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { expectBackShown } = require('./back_shown');
const {
  openArticle, expectArticle, expectArticleList, articleBodyText, articleRowPattern, articleCard, articlesInView, leaving, backToList, articleTitle
} = require('./article_journeys');
const { pageShows, readerTopRowIs, readerHasRowMatching, homeTopBoardIs } = require('./page_predicates');

const BOARD = 'Large';
const WORLD = { board: BOARD, boards: { [BOARD]: { size: 3000 } }, latency: LATENCY_MS };
const FAVORITES = ['Fav01', 'Fav02', 'Fav03', 'Fav04'];
const HOME = { home: { favorites: FAVORITES }, boardSize: 30, latency: LATENCY_MS };

async function bootOnList(page) {
  await bootPhonePtt(page, WORLD);
  // swipes-ok: only a scrolled list to come back to, however far.
  for (let i = 0; i < 2; i++) {
    await swipeList(page, 500);
    await listRests(page);
  }
  const ids = await articlesInView(page);
  expect(ids.length, 'articles show on the list').toBeGreaterThan(4);
  const mid = Math.floor(ids.length / 2);
  return { opened: ids[mid], other: ids[mid - 2], left: await leaving(page) };
}

// From a list left by `s`: back on it, PTT held, and once PTT has caught up.
const LIST = {
  from: '.listBodyView',
  back: (page, s) => backToList(page, s.left, swipeBack, { release: false, read: s.read }),
  shows: (page, s) => watchFor(page, 'left', readerTopRowIs, { arg: s.left.sees.rows[0], max: 10000 }),
  async asLeft(page, s) {
    await listRests(page);
    expect((await readerSees(page)).rows.length, 'the list shows its rows').toBe(s.left.sees.rows.length);
    expect(await topRow(page), 'where the reader left it').toEqual(s.left.top);
    expect((await pttWhere(page)).surface).toBe('articleList');
  },
  async tapOther(page, s) {
    // On the list revealed: the real screen, slid away, may hold the same row.
    const row = page.locator(`${ANY_LAYER} .listCard`).filter({ has: page.locator('.listCardNum', { hasText: new RegExp(`^\\s*>?\\s*${s.other}\\s*$`) }) }).first();
    // Once the list stands still.
    await row.locator('.listCardTitleText').first().tap({ trial: true });
    await watchFor(page, 'article', pageShows, { arg: articleBodyText(s.other), max: BOUNDS.ARTICLE_MS + 5000 });
    await tapCardPart(page, row, '.listCardTitleText');
  },
  async otherOpens(page, s) {
    await expectArticle(page, BOARD, s.other);
    await quiet(page);
    expect(await page.locator(MAIN).innerText(), 'the article swiped away never shows').not.toContain(articleBodyText(s.opens));
  }
};
const ARTICLE = {
  watchOpen: (page, s) => watchFor(page, 'article', pageShows, { arg: articleBodyText(s.opens), max: BOUNDS.ARTICLE_MS + 5000 }),
  opened: (page, s) => expectArticle(page, BOARD, s.opens)
};

// Each page a reader opens. `ready`: on the page left; `hold`: PTT's answers
// held from the open on; `ask`: the reader's tap or pull; `from`: what the
// page left shows.
const OPENS = {
  'an article opened from the list': {
    ...LIST, ...ARTICLE,
    async ready(page) {
      const s = await bootOnList(page);
      return { ...s, opens: s.opened, read: null };
    },
    hold: page => holdFrom(page, { surface: 'article' }),
    ask: (page, s) => tapCardPart(page, articleCard(page, s.opens), '.listCardTitleText')
  },
  'the next article': {
    ...LIST, ...ARTICLE,
    async ready(page) {
      const s = await bootOnList(page);
      await openArticle(page, BOARD, s.opened, '.listCardTitleText');
      await quiet(page);
      await expect(page.locator('#nextArticleCard'), 'the article offers the next one').toContainText(articleTitle(BOARD, s.opened + 1));
      return { ...s, opens: s.opened + 1, read: s.opened };
    },
    hold: page => holdPtt(page),
    async ask(page) {
      const reading = await readingRect(page, MAIN);
      const x = reading.left + reading.width / 2;
      const y = reading.top + reading.height - 20;
      await touchDrag(page, { x, y }, { x, y: y - 260 });
    }
  },
  'a board opened from the home dashboard': {
    from: '.homeDashboard',
    async ready(page) {
      await bootPhonePtt(page, HOME);
      return { left: await homeSees(page), opens: 'Fav02', other: 'Fav03' };
    },
    hold: page => holdFrom(page, { sent: 'Fav02\\r' }),
    ask: (page, s) => tapAt(page, page.locator(`#homeDashboard [data-home-board="${s.opens}"]`)),
    shows: (page, s) => watchFor(page, 'left', homeTopBoardIs, { arg: s.left.boards[0], max: 10000 }),
    async back(page, s) {
      await this.shows(page, s);
      await swipeBack(page);
      expectBackShown(await watched(page, 'left'), `the dashboard shows within ${BOUNDS.BACK_SHOWN_MS} ms, PTT not answering`);
      expect((await homeSees(page)).boards, 'the 好讀我的最愛 buttons the reader left').toEqual(s.left.boards);
    },
    async asLeft(page, s) {
      await quiet(page);
      const shown = await homeSees(page);
      expect(shown?.boards, 'the 好讀我的最愛 buttons the reader left').toEqual(s.left.boards);
      expect(shown.firstOffset, 'where the reader left them').toBe(s.left.firstOffset);
      await expect.poll(() => pttWhere(page), 'PTT is back on the main menu').toMatchObject({ surface: 'menu' });
    },
    async tapOther(page, s) {
      const button = page.locator(`[data-home-board="${s.other}"]:visible`).last();
      await button.tap({ trial: true });
      await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(s.other, 30), max: BOUNDS.OPEN_MS + 5000 });
      await button.tap();
    },
    async otherOpens(page, s) {
      await expectArticleList(page, s.other, 30);
      await quiet(page);
    },
    watchOpen: (page, s) => watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(s.opens, 30), max: BOUNDS.OPEN_MS + 5000 }),
    opened: (page, s) => expectArticleList(page, s.opens, 30)
  }
};

// The page asked for is in its place, whether or not PTT has answered: the
// next article's veil over the article read, or the page slid in.
const pageIsIn = (page, { from }) => expect.poll(() => page.evaluate(([MAIN, from]) => {
  if (document.querySelector('#nextArticleVeil:not([hidden])')) return true;
  const main = document.querySelector(MAIN);
  const asked = main.classList.contains('stackEntryLoading') || !main.querySelector(from);
  return asked && Math.abs(main.getBoundingClientRect().left) < 3;
}, [MAIN, from]), { message: 'the page asked for is in', intervals: [20] }).toBe(true);

for (const [name, o] of Object.entries(OPENS)) {
  test(`${name} swiped away while it loads, then something else tapped before PTT has caught up`, async ({ page }) => {
    const s = await o.ready(page);
    await o.hold(page);
    await stopLimits(page);
    await o.ask(page, s);
    await expect.poll(() => heldAnswers(page), 'PTT\'s answer to the open is held').toBeGreaterThan(0);
    await pageIsIn(page, o);
    await o.back(page, s);
    await o.tapOther(page, s);
    expect(await heldAnswers(page), 'PTT has not caught up yet').toBeGreaterThan(0);
    await releasePtt(page);
    await o.otherOpens(page, s);
  });

  test(`${name} swiped away the moment it is in, PTT at its usual speed`, async ({ page }) => {
    const s = await o.ready(page);
    await o.ask(page, s);
    await pageIsIn(page, o);
    await o.shows(page, s);
    await swipeBack(page);
    await watched(page, 'left');
    await quiet(page);
    await o.asLeft(page, s);
  });

  test(`${name} dragged a little while it loads and let go: it opens`, async ({ page }) => {
    const s = await o.ready(page);
    await o.hold(page);
    await stopLimits(page);
    await o.ask(page, s);
    await expect.poll(() => heldAnswers(page), 'PTT\'s answer to the open is held').toBeGreaterThan(0);
    await pageIsIn(page, o);
    const { width, height } = page.viewportSize();
    const y = Math.round(height / 2);
    const contact = await beginArticleTouch(page, { x: 40, y });
    for (const share of [0.1, 0.2, 0.35]) await contact.move({ x: 40 + width * share, y });
    await contact.release();
    await o.watchOpen(page, s);
    await releasePtt(page);
    await o.opened(page, s);
    await quiet(page);
  });
}
