// A board with a running poll (#416): PTT asks its poll question on entering
// the board (poll.c#b_notes_poll). Easy reading shows the question as the
// new board page's content, in place of a loading page, with PTT's choices:
// 投票, 不要再問, 晚點再說 (one 投票 per open poll when there are several).
// Back means 晚點再說; nothing is ever answered for the reader. Each choice
// goes on to the board's article list, and Back from that list shows the
// board list at once. 投票 shows the vote's screens on the vote's page; on the
// comment question it shows the comment page (a text box of three lines,
// 送出意見, 不留意見), and Back there asks first (確定返回 / 回去留言).
//
// PTT is the controlled PTT of helpers/phone_ptt.js, built from pttbbs's
// poll.c, bbs.c and vtuikit.c; no live PTT.
const { test, expect } = require('@playwright/test');
const {
  bootPhonePtt, boardCard, tapCard, tapAt, androidBack, pttWhere, pttPolls, quiet, holdPtt, releasePtt,
  readerSees, appBar
} = require('../helpers/phone_ptt');

const SIZE = 30;
const ROWS = ['Polled', 'Other', 'Noted', 'Polls'];
const WORLD = {
  kind: 'class', rows: ROWS, boardSize: SIZE, polls: ['Polled'], latency: 30,
  pollNotes: ['Noted'],
  pollSets: {
    Noted: [{ title: 'Noted 板規修訂意見調查' }],
    Polls: [{ title: '板主選舉' }, { title: '看板改名', status: 'voted' }, { title: '活動票選' }]
  }
};

const PROMPT = '.boardPollPage';
// A choice of the prompt: 'vote', 'skip' or 'later'.
const choice = (page, which) => page.locator(`${PROMPT} button[data-poll-choice="${which}"]`);
const COMMENT = '.pollCommentForm';
const text = (page, key) => page.evaluate((k) => window.__i18n(k), key);

// `answered`: the answers PTT took before (each entry asks anew).
async function promptShows(page, board, answered = 0) {
  await expect(page.locator(PROMPT)).toBeVisible({ timeout: 10000 });
  // At rest (a tap during its slide would miss).
  await expect.poll(() => page.locator(PROMPT).evaluate(el => el.getAnimations().length), { timeout: 5000 }).toBe(0);
  await expect(page.locator(`${PROMPT} .boardPollHeading`)).toHaveText(await text(page, 'boardPoll_heading'));
  expect(await pttWhere(page), 'PTT asks its poll question').toMatchObject({ surface: 'poll', board });
  expect((await pttPolls(page)).answers, 'nothing is answered for the reader').toHaveLength(answered);
}

// The board's article list, PTT on it, the prompt gone.
async function articleList(page, board) {
  await expect(page.locator(PROMPT)).toHaveCount(0, { timeout: 10000 });
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('articleList');
  await expect.poll(async () => (await readerSees(page)).rows.some(r => r.includes(`${board} topic ${SIZE}`)), { timeout: 10000 }).toBe(true);
  expect((await appBar(page)).title, 'the App Bar names the board').toBe(board);
}

// Back from the article list shows the board list at once, PTT not answering.
async function backShowsBoardList(page) {
  await holdPtt(page);
  await androidBack(page);
  await expect.poll(async () => {
    const sees = await readerSees(page);
    return !sees.blank && sees.rows.some(r => r.includes('Other'));
  }, { timeout: 1500 }).toBe(true);
  await releasePtt(page);
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('boardList');
  await quiet(page);
}

// The vote's page shows PTT's screen, and nothing is pending.
async function votePageShown(page) {
  await expect.poll(() => page.evaluate(() => window.__app.pollVote.phase), { timeout: 10000 }).toBe('shown');
  await quiet(page);
}

async function enter(page, board) {
  await tapCard(page, boardCard(page, board));
}

test('晚點再說 goes on to the article list, and Back from it shows the board list at once', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await expect(page.locator(`${PROMPT} .boardPollTitle`)).toContainText(['Polled 板規修訂意見調查']);
  await expect(choice(page, 'vote')).toHaveCount(1);
  await expect(choice(page, 'skip')).toBeVisible();
  await tapAt(page, choice(page, 'later'));
  await articleList(page, 'Polled');
  expect((await pttPolls(page)).answers).toEqual([{ board: 'Polled', answer: '' }]);
  await backShowsBoardList(page);
});

test('Back on the poll question means 晚點再說; PTT asks again on the next entry', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await androidBack(page);
  await articleList(page, 'Polled');
  expect((await pttPolls(page)).answers).toEqual([{ board: 'Polled', answer: '' }]);
  await backShowsBoardList(page);
  // PTT asks once per board entered in a row: another board between.
  await enter(page, 'Other');
  await articleList(page, 'Other');
  await backShowsBoardList(page);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled', 1);
});

test('不要再問 goes on to the article list, and PTT does not ask again', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await tapAt(page, choice(page, 'skip'));
  await articleList(page, 'Polled');
  expect((await pttPolls(page)).answers).toEqual([{ board: 'Polled', answer: 's' }]);
  await backShowsBoardList(page);
  await enter(page, 'Other');
  await articleList(page, 'Other');
  await backShowsBoardList(page);
  await enter(page, 'Polled');
  await articleList(page, 'Polled');
  expect((await pttPolls(page)).answers, 'asked once').toHaveLength(1);
});

test('the keyboard: q means 晚點再說', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await page.keyboard.press('q');
  await articleList(page, 'Polled');
  expect((await pttPolls(page)).answers).toEqual([{ board: 'Polled', answer: '' }]);
});

test('several polls: each title with its mark, one 投票 per open poll', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polls');
  await promptShows(page, 'Polls');
  await expect(page.locator(`${PROMPT} .boardPollTitle`)).toContainText(['板主選舉', '看板改名', '活動票選']);
  await expect(page.locator(`${PROMPT} .boardPollStatus`)).toHaveText([await text(page, 'boardPoll_voted')]);
  await expect(choice(page, 'vote')).toHaveCount(2);
  await expect(page.locator(`${PROMPT} button[data-poll-num="2"]`)).toHaveCount(0);
  await tapAt(page, page.locator(`${PROMPT} button[data-poll-num="3"]`));
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('voteBody');
  expect((await pttPolls(page)).answers).toEqual([{ board: 'Polls', answer: '3' }]);
  // Back on the poll's text leaves the vote: PTT's ballot is cancelled.
  await votePageShown(page);
  await androidBack(page);
  await articleList(page, 'Polls');
  expect((await pttPolls(page)).votes, 'nothing voted').toEqual([]);
  await backShowsBoardList(page);
});

test('a long note before the poll question: the question still shows as the prompt', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Noted');
  await promptShows(page, 'Noted');
  await tapAt(page, choice(page, 'later'));
  await articleList(page, 'Noted');
});

// Up to the vote's comment page: 投票, the poll's text (a tap goes on), the
// ballot (A, then 1).
async function toComment(page) {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await tapAt(page, choice(page, 'vote'));
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('voteBody');
  await votePageShown(page);
  await page.locator('.screenPage [data-stack-layer="pollVote"]').click();
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('ballot');
  await quiet(page);
  await page.keyboard.press('Shift+A');
  await page.keyboard.press('Enter');
  await quiet(page);
  await page.keyboard.press('1');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('voteComment');
  await expect(page.locator(COMMENT)).toBeVisible();
  await expect(page.locator(`${COMMENT} .pollCommentText`)).toBeVisible();
}

// The comment page's 送出意見 ('send') and 不留意見 ('none'); its pop-up's
// 確定返回 ('leave') and 回去留言 ('stay').
const commentButton = (page, which) => page.locator(`${COMMENT} button[data-comment-choice="${which}"]`);

async function voted(page, comment) {
  await articleList(page, 'Polled');
  await expect(page.locator('.ListHint')).toContainText('已完成投票！');
  expect((await pttPolls(page)).votes).toEqual([{ board: 'Polled', poll: 'Polled 板規修訂意見調查', choices: ['A'], comment }]);
}

test('投票 with no comment: the vote is cast and the article list shows with its result', async ({ page }) => {
  await toComment(page);
  await tapAt(page, commentButton(page, 'none'));
  await voted(page, '');
  await backShowsBoardList(page);
});

test('投票 with a comment: PTT\'s editor takes the lines and sends them', async ({ page }) => {
  await toComment(page);
  await page.locator(`${COMMENT} .pollCommentText`).fill('一\n二\n三\n四');
  await tapAt(page, commentButton(page, 'send'));
  await expect(page.locator('.ListHint')).toContainText(await text(page, 'pollComment_tooLong'));
  expect((await pttWhere(page)).surface, 'nothing is sent').toBe('voteComment');
  // The reader taps the box again to edit (two taps on 送出意見 in a row
  // would be a double tap, which opens the context menu).
  await tapAt(page, page.locator(`${COMMENT} .pollCommentText`));
  await page.locator(`${COMMENT} .pollCommentText`).fill('好投票\n第二行');
  await tapAt(page, commentButton(page, 'send'));
  await voted(page, '好投票\n第二行');
});

test('Back on the comment page asks first: 回去留言 stays, 確定返回 casts the vote with no comment', async ({ page }) => {
  await toComment(page);
  await androidBack(page);
  await expect(page.locator(`${COMMENT} .pollCommentDialog`)).toBeVisible();
  await expect(page.locator(`${COMMENT} .pollCommentDialogTitle`)).toHaveText(await text(page, 'pollComment_backTitle'));
  await tapAt(page, commentButton(page, 'stay'));
  await expect(page.locator(`${COMMENT} .pollCommentDialog`)).toBeHidden();
  await expect(page.locator(`${COMMENT} .pollCommentText`)).toBeVisible();
  expect((await pttWhere(page)).surface, 'PTT still asks for a comment').toBe('voteComment');
  await androidBack(page);
  await tapAt(page, commentButton(page, 'leave'));
  await voted(page, '');
});

test('PTT refuses the vote: its message shows over the article list', async ({ page }) => {
  await bootPhonePtt(page, { ...WORLD, voteErrors: { Polled: '你不符合本次投票的資格' } });
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await tapAt(page, choice(page, 'vote'));
  await articleList(page, 'Polled');
  await expect(page.locator('.ListHint')).toContainText('你不符合本次投票的資格');
  expect((await pttPolls(page)).votes).toEqual([]);
});

// 進板畫面 from the More sheet (PTT's `b`, bbs.c#b_notes): PTT asks the poll
// question again after it, and the prompt shows over the article list.
async function boardNotesFromMore(page) {
  await page.locator('[data-key="__more"]').tap();
  await page.locator('[data-key="__boardNotes"]').tap();
}

async function onArticleListAfterLater(page) {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await tapAt(page, choice(page, 'later'));
  await articleList(page, 'Polled');
  await quiet(page);
}

test('進板畫面 on a board with a running poll: the poll question shows over the article list, and 晚點再說 gives it back', async ({ page }) => {
  await onArticleListAfterLater(page);
  await boardNotesFromMore(page);
  await promptShows(page, 'Polled', 1);
  await androidBack(page);
  await articleList(page, 'Polled');
  expect((await pttPolls(page)).answers).toEqual([{ board: 'Polled', answer: '' }, { board: 'Polled', answer: '' }]);
  await backShowsBoardList(page);
});

test('進板畫面, then 投票 with no comment: the vote is cast and the article list comes back', async ({ page }) => {
  await onArticleListAfterLater(page);
  await boardNotesFromMore(page);
  await promptShows(page, 'Polled', 1);
  await tapAt(page, choice(page, 'vote'));
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('voteBody');
  await votePageShown(page);
  await page.locator('.screenPage [data-stack-layer="pollVote"]').click();
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('ballot');
  await quiet(page);
  await page.keyboard.press('Shift+A');
  await page.keyboard.press('Enter');
  await quiet(page);
  await page.keyboard.press('1');
  await page.keyboard.press('Enter');
  await expect(page.locator(COMMENT)).toBeVisible({ timeout: 10000 });
  await tapAt(page, commentButton(page, 'none'));
  await voted(page, '');
  await backShowsBoardList(page);
});
