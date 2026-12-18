// DORMANT (#416, docs/board-poll-prompt.md): the usage journeys of the poll
// prompt, from board_list_open_board.usage.spec.js. Not a spec file, so no
// Playwright project runs it; to run it again, move it back into
// tests/e2e/usage/ as a .usage.spec.js with the prompt wired in.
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
const { test, expect } = require('../usage/fixtures');
const {
  bootPhonePtt, boardCard, readerSees, androidBack, watchFor, watched, pttWhere, pttPolls, tapCardPart, tapAt,
  listRests, quiet
} = require('../helpers/phone_ptt');
const { BOUNDS, LATENCY_MS } = require('../usage/journey');
const { openBoard, expectArticleList, leaving, backToList } = require('../usage/article_journeys');
const { choicesShown, readerHasRowMatching } = require('../usage/page_predicates');

const LARGE = 3000;
const SMALL = 30;
const ROWS = ['Small', 'Large', 'Noted', 'Polled', ...Array.from({ length: 30 }, (_, i) => `Other${String(i + 1).padStart(2, '0')}`)];
const WORLD = {
  kind: 'class', rows: ROWS, latency: LATENCY_MS, boardSize: SMALL,
  boards: { Large: { size: LARGE } }, notes: ['Noted'], polls: ['Polled']
};

// The prompt's 投票, 不要再問 and 晚點再說, in the app's language.
const pollChoices = page => Promise.all(['boardPoll_vote', 'boardPoll_skip', 'boardPoll_later']
  .map(key => page.evaluate(k => window.__i18n(k), key)));

// PTT asks its poll question when the reader enters a board with a running
// poll (poll.c#b_notes_poll). The owner's decision (#416): easy reading
// presents it as a prompt with its three choices, within the open bound,
// never a blank loading page; 晚點再說 goes on to the article list, and Back
// from it shows the board list at once.
test('a board with a running poll: PTT\'s poll question shows as a prompt, 晚點再說 opens the article list, and Back', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  const left = await leaving(page);
  const choice = label => page.locator('button, [role="button"], [data-key]').filter({ hasText: label }).first();
  const [, , LATER] = await pollChoices(page);
  await watchFor(page, 'prompt', choicesShown, { arg: await pollChoices(page), max: BOUNDS.OPEN_MS + 1000 });
  await tapCardPart(page, boardCard(page, 'Polled'), '.listCardBoard');
  const ms = await watched(page, 'prompt');
  expect(ms, `the poll question shows with its three choices within ${BOUNDS.OPEN_MS} ms`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  expect((await pttWhere(page)).surface, 'PTT is still asking').toBe('poll');

  await watchFor(page, 'articles', readerHasRowMatching, { arg: `Polled topic ${SMALL}(?!\\d)`, max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, choice(LATER));
  await expectArticleList(page, 'Polled', SMALL);
  expect(await pttWhere(page), 'PTT took 晚點再說 and shows the article list').toMatchObject({ surface: 'articleList', board: 'Polled' });
  expect((await readerSees(page)).blank).toBe(false);
  await listRests(page);
  await backToList(page, left, androidBack);
  await quiet(page);
});

// Back on the poll question is 晚點再說 (#416): the board's article list
// shows, PTT having taken the answer, and nothing is voted.
test('a board with a running poll: Back on the poll question means 晚點再說 and opens the article list', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  const left = await leaving(page);
  await watchFor(page, 'prompt', choicesShown, { arg: await pollChoices(page), max: BOUNDS.OPEN_MS + 1000 });
  await tapCardPart(page, boardCard(page, 'Polled'), '.listCardTitleText');
  expect(await watched(page, 'prompt'), `the poll question shows within ${BOUNDS.OPEN_MS} ms`).toBeLessThanOrEqual(BOUNDS.OPEN_MS);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: `Polled topic ${SMALL}(?!\\d)`, max: BOUNDS.OPEN_MS + 5000 });
  await androidBack(page);
  await expectArticleList(page, 'Polled', SMALL);
  expect(await pttWhere(page), 'PTT took 晚點再說 and shows the article list').toMatchObject({ surface: 'articleList', board: 'Polled' });
  expect((await pttPolls(page)).answers, 'one answer, empty (晚點再說)').toEqual([{ board: 'Polled', answer: '' }]);
  await listRests(page);
  await backToList(page, left, androidBack);
  await quiet(page);
});
