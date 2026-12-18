// DORMANT (#416, docs/board-poll-prompt.md): the poll prompt's offline
// spec. Not a spec file, so no Playwright project runs it; to run it again,
// move it back into tests/e2e/offline/ as mobile_board_poll_prompt.offline.spec.js
// with the prompt wired in (and its STACKING_ONLY entry in
// tests/unit/e2e_layout_settle.test.js).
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
  readerSees, appBar, swipeBack
} = require('../helpers/phone_ptt');
const { installPaintedFrameProbe } = require('../helpers/layout');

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

// From now on, while the prompt is there, what each painted frame shows at
// the page's left edge and middle: the prompt, the new board's loading page
// (the terminal with nothing of its own showing) or something the terminal
// draws (PTT's screen, or a list it still holds).
async function sampleBeneath(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    window.__beneath = [];
    const sample = () => {
      if (!document.querySelector('.boardPollPage')) return;
      const main = window.__app.view.mainDisplay;
      const y = window.innerHeight / 2;
      for (const x of [2, document.documentElement.clientWidth / 2]) {
        const hit = document.elementFromPoint(x, y);
        window.__beneath.push(!hit ? 'none' : hit.closest('.boardPollPage') ? 'prompt'
          : hit === main ? 'loading' : main.contains(hit) ? 'terminal' : 'other');
      }
    };
    window.__paintedFrame.add(sample);
  });
}

// A swipe right on the prompt means 晚點再說: as it follows the finger and
// until PTT draws the article list, the new board's loading page shows
// beneath it, never anything the terminal draws.
async function swipeShowsLoading(page, board) {
  await sampleBeneath(page);
  await swipeBack(page);
  await articleList(page, board);
  const seen = await page.evaluate(() => window.__beneath);
  expect([...new Set(seen.filter(w => w !== 'prompt'))], 'only the loading page shows beneath').toEqual(['loading']);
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

test('a swipe right on the prompt: the new board\'s loading page shows beneath it until the article list', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await swipeShowsLoading(page, 'Polled');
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
  await throughNotice(page);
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
// PTT's notice of what the vote records and makes public shows on the
// vote's page; a tap goes on to the poll's text (PTT's pager).
async function throughNotice(page) {
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('voteNotice');
  await votePageShown(page);
  await page.locator('.screenPage [data-stack-layer="pollVote"]').click();
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('voteBody');
}

async function toComment(page) {
  await bootPhonePtt(page, WORLD);
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await tapAt(page, choice(page, 'vote'));
  await throughNotice(page);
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
  await throughNotice(page);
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

// A vote that checks a code first (USE_VOTE_CAPTCHA, as on PTT's large
// boards): after the poll's text, PTT asks for the code from its link. The
// vote's page shows that screen, nothing reports a failure, and the code the
// reader types goes to PTT and on to the ballot. Back there cancels.
test('投票 with PTT\'s code check: the code screen shows on the vote\'s page and takes the typed code', async ({ page }) => {
  await bootPhonePtt(page, { ...WORLD, voteCaptcha: ['Polled'] });
  await page.evaluate(() => {
    window.__hints = [];
    const flash = window.__app.view.flashListHint.bind(window.__app.view);
    window.__app.view.flashListHint = (t, ...rest) => { window.__hints.push(t); return flash(t, ...rest); };
  });
  await enter(page, 'Polled');
  await promptShows(page, 'Polled');
  await tapAt(page, choice(page, 'vote'));
  await throughNotice(page);
  await votePageShown(page);
  await page.locator('.screenPage [data-stack-layer="pollVote"]').click();
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('voteCaptcha');
  await votePageShown(page);
  // sleep-ok: past the step's probe and miss (about 3 s), nothing may fail; a negative assertion can only wait
  await page.waitForTimeout(4000);
  expect(await page.evaluate(() => window.__app.pollVote.phase), 'the vote\'s page stays on the code screen').toBe('shown');
  expect(await page.evaluate(() => window.__hints), 'no failure is reported').toEqual([]);
  await page.keyboard.type('code1234');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('ballot');
  await votePageShown(page);
  await androidBack(page);
  await articleList(page, 'Polled');
  expect((await pttPolls(page)).votes, 'nothing was cast').toEqual([]);
});

// From the home dashboard (好讀首頁), on the owner's phone's viewport: a
// 好讀我的最愛 button (the known board's batched entry) and the dashboard's
// search (the board typed by name). The prompt covers the whole page: no
// strip of PTT's own screen shows beside it. PTT's question is the entry's
// answer, not a failed open. 晚點再說 opens the article list, and Back from
// it shows the dashboard.
test.describe('from the home dashboard', () => {
  test.use({ viewport: { width: 411, height: 840 } });
  const HOME_WORLD = { home: { favorites: ['Polled', 'Other'] }, boardSize: SIZE, polls: ['Polled'], latency: 30 };

  async function watchHints(page) {
    await page.evaluate(() => {
      window.__hints = [];
      const flash = window.__app.view.flashListHint.bind(window.__app.view);
      window.__app.view.flashListHint = (t, ...rest) => { window.__hints.push(t); return flash(t, ...rest); };
    });
  }

  // The prompt spans the page's full width: the first and last columns of
  // pixels are the prompt's, not the terminal's.
  async function promptCovers(page) {
    const at = await page.locator(PROMPT).evaluate(el => {
      const r = el.getBoundingClientRect();
      const y = (r.top + r.bottom) / 2;
      const w = document.documentElement.clientWidth;
      return {
        left: r.left, right: r.right, width: w,
        leftEdge: el.contains(document.elementFromPoint(0, y)),
        rightEdge: el.contains(document.elementFromPoint(w - 1, y))
      };
    });
    expect(at, 'the prompt covers the page from edge to edge').toMatchObject({ leftEdge: true, rightEdge: true });
  }

  // The question stays the page's content past the entry's bound, and
  // nothing reports a failed open.
  async function staysAsked(page) {
    // sleep-ok: past the entry step's probe and miss (about 1.6 s), nothing may fail; a negative assertion can only wait
    await page.waitForTimeout(3500);
    await expect(page.locator(PROMPT)).toBeVisible();
    expect(await page.evaluate(() => window.__hints), 'no failure is reported').toEqual([]);
  }

  async function laterThenBackHome(page) {
    await choice(page, 'later').click();
    await articleList(page, 'Polled');
    await androidBack(page);
    await expect(page.locator('#homeDashboard [data-home-board="Polled"]')).toBeVisible({ timeout: 1500 });
    await expect.poll(async () => (await pttWhere(page)).surface, { timeout: 10000 }).toBe('menu');
    await quiet(page);
  }

  test('a 好讀我的最愛 button: the prompt covers the page, and the question is no failed open', async ({ page }) => {
    await bootPhonePtt(page, HOME_WORLD);
    await watchHints(page);
    await tapAt(page, page.locator('#homeDashboard [data-home-board="Polled"]'));
    await promptShows(page, 'Polled');
    await promptCovers(page);
    await staysAsked(page);
    await laterThenBackHome(page);
  });

  test('a 好讀我的最愛 button, then a swipe right on the prompt: the loading page shows beneath, not PTT\'s screen', async ({ page }) => {
    await bootPhonePtt(page, HOME_WORLD);
    await tapAt(page, page.locator('#homeDashboard [data-home-board="Polled"]'));
    await promptShows(page, 'Polled');
    await swipeShowsLoading(page, 'Polled');
    await androidBack(page);
    await expect(page.locator('#homeDashboard [data-home-board="Polled"]')).toBeVisible({ timeout: 1500 });
  });

  test('the dashboard\'s search: the prompt covers the page, and 晚點再說 then Back shows the dashboard', async ({ page }) => {
    await bootPhonePtt(page, HOME_WORLD);
    await watchHints(page);
    await tapAt(page, page.locator('[data-key="__search"]'));
    const input = page.locator('input[name="searchKeyword"]');
    await input.waitFor();
    await expect.poll(() => input.evaluate(el => el.getAnimations({ subtree: false }).length + (el.closest('[class]')?.getAnimations?.().length || 0))).toBe(0);
    await tapAt(page, input);
    await page.keyboard.type('Polled');
    await page.keyboard.press('Enter');
    await promptShows(page, 'Polled');
    await promptCovers(page);
    await staysAsked(page);
    await laterThenBackHome(page);
  });
});
