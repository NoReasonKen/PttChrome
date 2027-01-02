// The page of a board's poll results (投票結果, #546) on the controlled phone
// (helpers/phone_ptt.js): the results PTT holds, and the page PTT's pager fills page by
// page (helpers/local_page.js).
const { expect } = require('@playwright/test');
const { pollReport } = require('./poll_pager');
const local = require('./local_page');
const { holdPtt, releasePtt, heldAnswers } = require('./phone_ptt');

const { BOARD, OTHER } = local;
const own = local.localPage({
  doc: 'polls', more: '__pollResults', title: 'pollResults_title', controller: 'pollResults', kind: 'poll'
});
const { openFromMore, pageShown } = own;

// `count` closed polls, the newest first. The comments of the first name article
// 12 of its board and article 7 of the board Other; the last poll's names article 20.
const polls = count => Array.from({ length: count }, (_, i) => ({
  title: `Lunch ${count - i}`, closed: '12/01/2026 10:00:00', voters: 6 + i, maxChoices: 1,
  body: [`Where the group eats, round ${count - i}.`],
  options: [{ text: 'A noodle shop', votes: 4 + i }, { text: 'B rice shop', votes: 2 }],
  comments: [{ id: `voter${i}`, text: i === 0 ? 'see {aid:12} and {aid:7@Other} first' : i === count - 1 ? 'the rules are in {aid:20}' : 'fine' }]
}));
const results = count => pollReport(polls(count));
// Reads more than four of PTT's pages on this phone.
const LONG = results(9);

const world = (pollResults = LONG, more = {}) => ({
  ...(more.world?.home ? {} : { board: BOARD, rows: [BOARD, OTHER] }), latency: 60,
  boards: { [BOARD]: { size: 120, pollResults, ...more.topics }, [OTHER]: { size: 30, ...more.other } }, ...more.world
});

const bootAtList = (page, pollResults, more) => local.bootAtList(page, world(pollResults, more));

// The report as PTT's pager wraps it, without the blank rows at its end.
const allRows = page => page.evaluate(() => {
  const rows = window.__phonePtt.state.pollPager.allRows().map(row => row.replace(/\x1b\[[0-9;]*m/g, '').trimEnd());
  return rows.slice(0, rows.findLastIndex(row => row) + 1);
});
// Opened, with PTT answering page by page and no more once the page holds `pages`
// of PTT's pages. Its next answer is held.
async function readPages(page, pages) {
  await holdPtt(page);
  await openFromMore(page);
  const height = await page.evaluate(() => window.__app.buf.rows - 1);
  const read = () => page.evaluate(() => window.__app.pollResults._shown?.reading.state.rows.length || 0);
  while (await read() < height * (pages - 1) + 1) {
    await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
    await releasePtt(page, { thenHold: true });
  }
  await pageShown(page);
}

module.exports = { ...local, ...own, LONG, results, bootAtList, allRows, readPages };
