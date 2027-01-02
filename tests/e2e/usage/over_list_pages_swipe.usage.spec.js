// Journey: look at a page over what is being read (進板畫面, still or animated, 投票結果 or
// 查詢作者 over a board's list, 動畫 over an article), pull it aside with the
// finger to see what is under it, let it go, and leave it: once by the right
// swipe, once by Android's Back.
//
// What the reader must see (CONCEPTS.md "Every page change stacks"; #451):
// - the page's title moves with the page under the finger, and the title of
//   the list or article below shows beside it;
// - let go short, the page and its title are back in place;
// - left, the same list or article shows under its own title.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const O = require('../helpers/over_list_pages');
const { androidBack, swipeBack } = require('../helpers/phone_ptt');
const { beginArticleTouch } = require('../helpers/article_gestures');

const barText = page => page.locator('#mobileAppBar .mobileAppBarText').textContent();
const cards = page => page.locator('.main:not([data-stack-layer]) .listCard[data-list-title]')
  .evaluateAll(all => all.map(card => card.dataset.listTitle));

for (const [name, over] of Object.entries(O.PAGES)) {
  test(`${name}: pulled aside it shows the title below, let go it is back, left by the swipe and by Back`, async ({ page }) => {
    await O.bootOver(page, over.over);
    const title = await O.text(page, over.title);
    const below = await barText(page);
    const list = await cards(page);
    for (const leave of [swipeBack, androidBack]) {
      await over.open(page);
      await O.pageRests(page, over);
      expect(await barText(page)).toContain(title);

      const finger = await beginArticleTouch(page, { x: 20, y: 420 });
      for (const x of [40, 80, 120, 170]) await finger.move({ x, y: 420 });
      const seen = await O.barsNow(page);
      expect(seen.page).toBeGreaterThan(50);
      expect(Math.abs(seen.bar - seen.page), 'the title is where the page is').toBeLessThanOrEqual(1);
      expect(seen).toMatchObject({ title, still: below });
      await finger.release();
      await O.pageRests(page, over);
      expect(await barText(page)).toContain(title);

      await leave(page);
      await expect(page.locator('.screenPage, .userQueryPage, .localPage')).toHaveCount(0);
      await O.quiet(page);
      expect(await barText(page)).toBe(below);
      expect(await cards(page)).toEqual(list);
    }
  });
}
