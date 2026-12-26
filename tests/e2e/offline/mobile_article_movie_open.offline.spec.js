// Opening an article that is a text movie on the phone, easy reading on
// (#551, src/js/movie_question.js). pmore asks 「要開始播放嗎？ [Y/n]」 in place
// of the article's status row; the app answers n, so the article opens as text
// from every entrance like any other, PTT's screen never shows, and 播放動畫 is
// in More on it alone. The desktop's entrances are in
// article_movie_open.offline.spec.js, the animation itself in
// mobile_article_movie.offline.spec.js.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const P = require('../helpers/phone_ptt');
const { reviewShot } = require('../helpers/shots');
const { markStep, sendsSince } = require('../helpers/step_sends');
const { BOARD, MOVIE, bootMovieBoard, expectMovieInEasyReading, expectNeverNative, movieHints } = require('../helpers/movie_open');

const LEFT = '\x1b[D';
const HOME = '\x1b[1~';
const topic = id => `${BOARD} topic ${id}`;
const body = id => `Body of article ${id} by`;
const LAYER = '[data-stack-layer]:not([data-stack-parked]):not(.stackMoving)';
const tapTopic = (page, id) => P.tapCard(page, P.cardWith(page, topic(id)));
const codeLink = page => page.locator(`${P.MAIN} a.aidLink`).first();
const title = page => page.locator('#mobileAppBar');

// Nothing moves and nothing waits for PTT.
async function atRest(page) {
  await P.quiet(page);
  await expect.poll(() => page.evaluate(() => {
    const app = window.__app;
    return !app.navigationStack.handoff && !app.articleGestures.entry && !app.articleHold.held && !app.aidNavigation.active &&
      !document.querySelector('.stackUnderlay, .stackMoving') && app.commandQueue.idle;
  }), { timeout: 20000 }).toBe(true);
}
const onArticle = async (page, id) => {
  await expect(page.locator(P.MAIN)).toContainText(body(id), { timeout: 20000 });
  await atRest(page);
  expect(await page.evaluate(() => window.__phonePtt.state)).toMatchObject({ surface: 'article', movie: null, open: { id } });
};
const onList = async page => {
  await atRest(page);
  expect(await P.pttWhere(page)).toMatchObject({ surface: 'articleList', board: BOARD });
  expect((await P.readerSees(page)).rows.some(r => r.includes(topic(MOVIE)))).toBe(true);
};

// Whether More offers 播放動畫 now; the sheet is closed again.
async function inMore(page) {
  await page.locator('[data-key="__more"]').tap();
  await expect(page.locator('[data-key="__postInfo"]')).toBeVisible();
  const offered = await page.locator('[data-key="__articleMovie"]').count();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-key="__postInfo"]')).toHaveCount(0);
  return offered === 1;
}

// Back with PTT's answer held: `seen` is what must show already.
async function backAtOnce(page, seen) {
  await P.stopLimits(page);
  await P.stopHandoffLimit(page);
  await P.holdPtt(page);
  await P.androidBack(page);
  await seen();
  await expect.poll(() => P.heldAnswers(page)).toBeGreaterThan(0);
  await seen();
}
const listShows = page => expect.poll(async () => (await P.readerSees(page)).rows.some(r => r.includes(topic(MOVIE)))).toBe(true);
// The board's list opened from the dashboard, where PTT can be brought back to.
async function bootFromHome(page) {
  await bootMovieBoard(page, { home: true });
  await P.tapAt(page, page.locator(`#homeDashboard [data-home-board="${BOARD}"]`));
  await listShows(page);
  await atRest(page);
}
const layerShows = (page, id) => expect(page.locator(LAYER).first()).toContainText(body(id));

test.describe('opening an animated article on the phone', () => {
  test('tapped on the board list: it opens in easy reading, a hint says it can be played; Back reveals the list at once', async ({ page }) => {
    await bootMovieBoard(page);
    const mark = await markStep(page);
    await tapTopic(page, MOVIE);
    await expectMovieInEasyReading(page, 'mobile-movie-from-list');
    await expect(title(page)).toContainText(topic(MOVIE));
    await onArticle(page, MOVIE);
    expect(await sendsSince(page, mark)).toEqual([`${MOVIE}\r\f`, '\r', 'n']);
    expect(await movieHints(page)).toBe(1);
    expect(await inMore(page)).toBe(true);
    await backAtOnce(page, () => listShows(page));
    await P.releasePtt(page);
    await onList(page);
    await expectNeverNative(page);
  });

  test('opened by its article code: it opens in easy reading; Back reveals the article at once', async ({ page }) => {
    await bootMovieBoard(page);
    await tapTopic(page, 30);
    await onArticle(page, 30);
    expect(await inMore(page), 'an ordinary article').toBe(false);
    const mark = await markStep(page);
    await codeLink(page).tap();
    await expectMovieInEasyReading(page, 'mobile-movie-from-code');
    await expect(title(page)).toContainText(topic(MOVIE));
    await onArticle(page, MOVIE);
    const code = await page.evaluate(id => {
      const { aidOf, state } = window.__phonePtt;
      return aidOf(state.board, state.board.articles.find(a => a.id === id));
    }, MOVIE);
    expect(await sendsSince(page, mark)).toEqual([`s${BOARD}\r\f`, `#${code}\r\f`, '\r\f', 'n']);
    expect(await movieHints(page)).toBe(1);
    expect(await inMore(page)).toBe(true);
    await backAtOnce(page, () => layerShows(page, 30));
    await P.releasePtt(page);
    await onArticle(page, 30);
    expect(await inMore(page), 'the ordinary article again').toBe(false);
    await expectNeverNative(page);
  });

  test('opened as the next article: it opens in easy reading; Back reveals the list at once', async ({ page }) => {
    await bootMovieBoard(page);
    await tapTopic(page, 28);
    await onArticle(page, 28);
    await page.locator('#nextArticleCard').tap();
    await expectMovieInEasyReading(page, 'mobile-movie-next');
    await expect(title(page)).toContainText(topic(MOVIE));
    await onArticle(page, MOVIE);
    expect(await movieHints(page)).toBe(1);
    expect(await inMore(page)).toBe(true);
    await backAtOnce(page, () => listShows(page));
    await P.releasePtt(page);
    await onList(page);
    await expectNeverNative(page);
  });

  test('refreshed: the article comes back with no question and no second hint, still offered in More', async ({ page }) => {
    await bootMovieBoard(page);
    await tapTopic(page, MOVIE);
    await onArticle(page, MOVIE);
    const mark = await markStep(page);
    await page.evaluate(() => window.__app.screenRefresh.refresh('pull'));
    await expect.poll(async () => (await sendsSince(page, mark)).at(-1)).toBe('n');
    await onArticle(page, MOVIE);
    await expectMovieInEasyReading(page, 'mobile-movie-refreshed');
    expect((await sendsSince(page, mark)).filter(b => b === 'n')).toEqual(['n']);
    expect(await movieHints(page)).toBe(1);
    expect(await inMore(page)).toBe(true);
  });

  test('revealed by Back from the article opened over it: shown and offered at once, reopened with no question and no second hint', async ({ page }) => {
    // The first article links to the movie, and the movie to the first one.
    await bootMovieBoard(page);
    await page.evaluate(id => { window.__phonePtt.state.board.comments[id] = ['看這篇 {aid:30}']; }, MOVIE);
    await tapTopic(page, MOVIE);
    await onArticle(page, MOVIE);
    await codeLink(page).tap();
    await onArticle(page, 30);
    expect(await inMore(page)).toBe(false);
    await backAtOnce(page, () => layerShows(page, MOVIE));
    expect(await inMore(page), 'on the revealed page, PTT not back yet').toBe(true);
    const mark = await markStep(page);
    await P.releasePtt(page);
    await onArticle(page, MOVIE);
    await expectMovieInEasyReading(page, 'mobile-movie-revealed');
    expect((await sendsSince(page, mark)).filter(b => b === 'n')).toEqual(['n']);
    expect(await movieHints(page)).toBe(1);
    expect(await inMore(page), 'PTT back on it').toBe(true);
  });

  test('played from More on the revealed page before PTT is back: it plays once PTT is', async ({ page }) => {
    await bootMovieBoard(page);
    await page.evaluate(id => { window.__phonePtt.state.board.comments[id] = ['看這篇 {aid:30}']; }, MOVIE);
    await tapTopic(page, MOVIE);
    await onArticle(page, MOVIE);
    await codeLink(page).tap();
    await onArticle(page, 30);
    await backAtOnce(page, () => layerShows(page, MOVIE));
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__articleMovie"]').tap();
    await P.releasePtt(page);
    await expect(page.locator('[data-article-movie-page]')).toContainText(`Movie frame of article ${MOVIE}.`, { timeout: 20000 });
    await page.waitForFunction(() => window.__app.articleMovie.phase === 'shown');
    await P.androidBack(page);
    await onArticle(page, MOVIE);
  });

  test('kept over a lost connection: PTT is brought back to it with no question, still offered in More', async ({ page }) => {
    await bootFromHome(page);
    await tapTopic(page, MOVIE);
    await onArticle(page, MOVIE);
    const mark = await markStep(page);
    await P.reconnectPhonePtt(page);
    await expect.poll(async () => (await sendsSince(page, mark)).at(-1), { timeout: 20000 }).toBe('n');
    await onArticle(page, MOVIE);
    await expectMovieInEasyReading(page, 'mobile-movie-reconnected');
    expect(await inMore(page)).toBe(true);
  });

  for (const [when, asked] of [['PTT has not answered yet', false], ['PTT has asked its question', true]]) {
    test(`Back while the open waits, ${when}: the list shows at once, stays, and PTT follows to it`, async ({ page }) => {
      await bootMovieBoard(page);
      await P.stopLimits(page);
      await P.stopHandoffLimit(page);
      await P.holdFrom(page, { surface: 'article' });
      await tapTopic(page, MOVIE);
      await expect.poll(() => P.heldAnswers(page)).toBeGreaterThan(0);
      if (asked) {
        const mark = await markStep(page);
        await P.releasePtt(page, { thenHold: true });
        // A repaint request (Ctrl-L) may go out while PTT is held.
        await expect.poll(async () => (await sendsSince(page, mark)).filter(b => b !== '\f')).toEqual(['n']);
        await reviewShot(page, 'mobile-movie-question-answered');
      }
      await P.androidBack(page);
      await listShows(page);
      await P.releasePtt(page);
      await onList(page);
      expect(await movieHints(page), 'no hint of an article not opened').toBe(0);
      await expectNeverNative(page);
      // The list is the reader's: another article opens from it.
      await tapTopic(page, 28);
      await onArticle(page, 28);
    });
  }

  // The question on PTT's screen, the app's n on its way and unanswered.
  async function unanswered(page, open) {
    await page.evaluate(id => {
      const send = window.__stubWSSent;
      const { state } = window.__phonePtt;
      window.__stubWSSent = bytes => {
        send(bytes);
        if (state.surface !== 'article' || state.open.id !== id) return;
        state.hold = true;
        window.__stubWSSent = send;
      };
    }, MOVIE);
    await open();
    await expect.poll(() => P.heldAnswers(page), { timeout: 15000 }).toBeGreaterThan(0);
    const mark = await markStep(page);
    await P.releasePtt(page, { thenHold: true });
    await expect.poll(async () => (await sendsSince(page, mark)).filter(b => b !== '\f')).toEqual(['n']);
  }
  const openUnanswered = page => unanswered(page, () => tapTopic(page, MOVIE));
  const stackOver = page => page.evaluate(() => {
    const app = window.__app;
    return app.commandQueue.idle && !app.articleGestures.entry;
  });

  test('PTT does not answer the n in time: the open is given up as any open, the list is back, and the late article shows', async ({ page }) => {
    await bootMovieBoard(page);
    await openUnanswered(page);
    await expect.poll(() => stackOver(page), { timeout: 30000 }).toBe(true);
    await listShows(page);
    await reviewShot(page, 'mobile-movie-never-answered');
    await expectNeverNative(page);
    await P.releasePtt(page);
    await onArticle(page, MOVIE);
    await expectNeverNative(page);
  });

  test('PTT does not answer the n in time over an article: that article is held, Back shows the list and PTT follows once it answers', async ({ page }) => {
    await bootFromHome(page);
    await tapTopic(page, 30);
    await onArticle(page, 30);
    await unanswered(page, () => codeLink(page).tap());
    await expect.poll(() => page.evaluate(() => !!window.__app.articleHold.held), { timeout: 30000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__pageSees())).toContain(body(30));
    await expectNeverNative(page);
    await P.stopHandoffLimit(page);
    await P.androidBack(page);
    await listShows(page);
    await P.releasePtt(page);
    await onList(page);
    await expectNeverNative(page);
    await tapTopic(page, 28);
    await onArticle(page, 28);
  });

  test('the connection drops with the n unanswered: the question never shows, and after the reconnect the article opens', async ({ page }) => {
    await bootFromHome(page);
    await openUnanswered(page);
    const mark = await markStep(page);
    await P.reconnectPhonePtt(page, async () => {
      await expect(page.locator('#reactAlert button', { hasText: 'Reconnect' })).toBeVisible();
      // Any repaint of the app's own while there is no connection.
      await page.evaluate(() => { window.__app.buf.changed = true; window.__app.buf.notify(); });
      await reviewShot(page, 'mobile-movie-dropped');
      await expectNeverNative(page);
      expect((await sendsSince(page, mark)).filter(b => b === 'n')).toEqual([]);
    });
    await P.quiet(page);
    await reviewShot(page, 'mobile-movie-dropped-reconnected');
    await expectNeverNative(page);
  });

  test('easy reading switched off with the n unanswered: PTT\'s question shows, then the article as PTT draws it', async ({ page }) => {
    await bootMovieBoard(page);
    await openUnanswered(page);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await expect(page.locator(P.MAIN)).toContainText('要開始播放嗎');
    await reviewShot(page, 'mobile-movie-switched-off');
    const mark = await markStep(page);
    await P.releasePtt(page);
    await expect(page.locator(P.MAIN)).toContainText(body(MOVIE));
    await expect(page.locator(P.MAIN)).not.toContainText('要開始播放嗎');
    expect((await sendsSince(page, mark)).filter(b => b === 'n')).toEqual([]);
  });

  test('played from More: it plays at once, with no speed question; leaving brings the article back', async ({ page }) => {
    await bootMovieBoard(page);
    await tapTopic(page, MOVIE);
    await onArticle(page, MOVIE);
    const mark = await markStep(page);
    await page.locator('[data-key="__more"]').tap();
    await page.locator('[data-key="__articleMovie"]').tap();
    await expect(page.locator('[data-article-movie-page]')).toContainText(`Movie frame of article ${MOVIE}.`);
    await page.waitForFunction(() => window.__app.articleMovie.phase === 'shown');
    await reviewShot(page, 'mobile-movie-played');
    await P.androidBack(page);
    await expect(page.locator('[data-article-movie-page]')).toHaveCount(0);
    await onArticle(page, MOVIE);
    expect(await sendsSince(page, mark)).toEqual([HOME + 'p', HOME]);
    expect(await inMore(page)).toBe(true);
    await P.androidBack(page);
    await onList(page);
    expect((await sendsSince(page, mark)).slice(2)).toEqual([LEFT]);
  });
});
