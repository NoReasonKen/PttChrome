// Opening an article PTT takes for a text movie, with easy reading on: what
// mobile_article_movie_open and article_movie_open share. The controlled PTT
// is helpers/phone_ptt.js; its article 29 is the movie (`movies`).
const { test, expect } = require('@playwright/test');
const P = require('./phone_ptt');
const { reviewShot } = require('./shots');
const { recordHints, recordedHints } = require('./stack_routes');
const { recordSends } = require('./step_sends');

const BOARD = 'TestBoard';
const MOVIE = 29;
const QUESTION = '要開始播放嗎';

// `home`: start on the dashboard, the board its 好讀我的最愛 button, instead
// of on the board's list. `movies`: the articles that are one.
async function bootMovieBoard(page, { desktop = false, home = false, movies = [MOVIE] } = {}) {
  await P.bootPhonePtt(page, {
    desktop, ...(home ? { home: { favorites: [BOARD] } } : { board: BOARD }),
    // Article 30 links to the movie by its article code.
    boards: { [BOARD]: { movies, comments: { 30: [`看這篇 {aid:${MOVIE}}`] } } }
  });
  await recordHints(page);
  await recordSends(page);
  // The question, in any page of any frame painted from here on.
  await page.evaluate(question => {
    // This world starts after login, past the main menu that arms the guard.
    window.__nativeGridGuard.loggedIn = true;
    window.__questionSeen = false;
    const look = () => {
      window.__questionSeen ||= [...document.querySelectorAll('.main')].some(m => m.textContent.includes(question));
      requestAnimationFrame(look);
    };
    look();
  }, QUESTION);
}

// PTT's own screen and its question showed in no frame. On the phone the native
// grid guard fails the test on that screen by itself; elsewhere it only records.
async function expectNeverNative(page) {
  expect(await page.evaluate(() => window.__questionSeen), 'PTT\'s question never showed').toBe(false);
  if (test.info().project.name !== 'offline-mobile')
    expect(await page.evaluate(() => window.__nativeGridGuard.hits), 'PTT\'s screen never showed').toEqual([]);
}

// The reader is on the movie article, shown as any article in easy reading.
async function expectMovieInEasyReading(page, name) {
  const seen = () => page.evaluate(() => {
    const main = document.querySelector('.main:not([data-stack-layer])');
    return {
      easyReadingArticle: window.__app.buf.pageState === 3 && window.__app.easyReading._enabled,
      body: main.innerText.includes('Body of article 29 by frank.'),
      playing: document.body.innerText.includes('動畫播放中')
    };
  });
  try {
    await expect.poll(seen, { timeout: 10000 })
      .toEqual({ easyReadingArticle: true, body: true, playing: false });
  } finally {
    await reviewShot(page, name);
  }
  await expectNeverNative(page);
}

// How often the hint that the article is an animation was shown.
const movieHints = async page => {
  const hint = await page.evaluate(() => window.__i18n('articleMovie_openHint'));
  return (await recordedHints(page)).filter(text => text === hint).length;
};

module.exports = { BOARD, MOVIE, bootMovieBoard, expectMovieInEasyReading, expectNeverNative, movieHints };
