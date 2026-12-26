// Opening an article that is a text movie, on the desktop, easy reading on.
// mobile_article_movie_open.offline.spec.js has the phone's.
const { test } = require('@playwright/test');
const P = require('../helpers/phone_ptt');
const { bootMovieBoard, expectMovieInEasyReading } = require('../helpers/movie_open');

// The list's cursor starts on article 30, the newest.
async function press(page, key) {
  await page.keyboard.press(key);
  await P.quiet(page);
}

test.describe('opening an animated article on the desktop', () => {
  test('from the board list: it opens in easy reading, with no question', async ({ page }) => {
    await bootMovieBoard(page, { desktop: true });
    await press(page, 'ArrowUp');
    await page.keyboard.press('Enter');
    await expectMovieInEasyReading(page, 'desktop-movie-from-list');
  });

  test('by its article code: it opens in easy reading, with no question', async ({ page }) => {
    await bootMovieBoard(page, { desktop: true });
    await press(page, 'Enter');
    await page.locator(`${P.MAIN} a.aidLink`).first().click();
    await expectMovieInEasyReading(page, 'desktop-movie-from-code');
  });

  test('as the next article: it opens in easy reading, with no question', async ({ page }) => {
    await bootMovieBoard(page, { desktop: true });
    await press(page, 'ArrowUp');
    await press(page, 'ArrowUp');
    await press(page, 'Enter');
    await page.locator('#nextArticleCard').click();
    await expectMovieInEasyReading(page, 'desktop-movie-next');
  });
});
