// Journey 5: tap a board card into its article list.
//
// The reader is on a class's 看板列表 and taps a board: a small one, a large
// one of thousands of articles, one that shows its entry note first, and one
// whose moderators are running a poll. The finger lands on different parts
// of the card: the board's name, its description line, the right end
// (popularity, BM, number), the unread mark at its left.
//
// What the reader must see (usage-journey draft, C3; CONCEPTS.md "Every page
// change stacks", "Easy reading is one switch"):
// - the article list slides in and shows its rows within the open bound,
//   never a blank loading page for seconds, wherever on the card the finger
//   landed;
// - the rows are easy-reading cards ending at the newest article, the App
//   Bar naming the board;
// - Back shows the board list at once, as the reader left it.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const { bootPhonePtt, boardCard, androidBack, pttWhere, pttPolls, quiet } = require('../helpers/phone_ptt');
const { LATENCY_MS } = require('./journey');
const { openBoard, leaving, backToList } = require('./article_journeys');

const LARGE = 3000;
const SMALL = 30;
const ROWS = ['Small', 'Large', 'Noted', 'Polled', ...Array.from({ length: 30 }, (_, i) => `Other${String(i + 1).padStart(2, '0')}`)];
const WORLD = {
  kind: 'class', rows: ROWS, latency: LATENCY_MS, boardSize: SMALL,
  boards: { Large: { size: LARGE } }, notes: ['Noted'], polls: ['Polled']
};

const CASES = [
  { board: 'Small', size: SMALL, part: '.listCardBoard', where: 'its name' },
  { board: 'Large', size: LARGE, part: '.listCardTitleText', where: 'its description line' },
  { board: 'Large', size: LARGE, part: '.listCardBM', where: 'the right end of the card (BM, number)' },
  { board: 'Noted', size: SMALL, part: '.listCardMark', where: 'its unread mark', note: 'that shows an entry note first' }
];

for (const c of CASES) {
  test(`${c.board === 'Large' ? `a large board (${LARGE} articles)` : `a small board${c.note ? ' ' + c.note : ''}`}, tapped on ${c.where}: its article list at its newest article, and Back`, async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    const left = await leaving(page);
    await openBoard(page, boardCard(page, c.board), c.board, c.size, c.part);
    expect(await pttWhere(page), 'PTT is on the board\'s article list').toMatchObject({ surface: 'articleList', board: c.board });
    await backToList(page, left, androidBack);
    await quiet(page);
  });
}


// PTT asks its poll question when the reader enters a board with a running
// poll (poll.c#b_notes_poll). The owner's decision (#416): easy reading
// declines it for the reader (晚點再說), so the board opens as any board,
// its article list within the open bound and no question shown, and the
// list's hint says the board runs a poll; Back shows the board list at once.
test('a board with a running poll: its article list opens as any board\'s, the hint says it runs a poll, and Back', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  const left = await leaving(page);
  const running = await page.evaluate(() => window.__i18n('boardPoll_running'));
  await openBoard(page, boardCard(page, 'Polled'), 'Polled', SMALL, '.listCardBoard');
  await expect(page.locator('.ListHint'), 'the hint says the board runs a poll').toHaveText(running);
  expect(await pttWhere(page), 'PTT is on the board\'s article list').toMatchObject({ surface: 'articleList', board: 'Polled' });
  expect((await pttPolls(page)).answers, 'PTT was answered 晚點再說, nothing voted').toEqual([{ board: 'Polled', answer: '' }]);
  await backToList(page, left, androidBack);
  await quiet(page);
});
