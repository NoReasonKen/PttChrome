// Journey: tap an article code while the app is still waiting for PTT (#533).
//
// The reader opens an article whose comment holds another article's code.
// They tap the code twice before PTT answers, go back, and tap it again.
//
// What the reader must see:
// - the second tap says the code jump is running; the named article opens;
// - Back shows the article left;
// - the same code then opens the named article again.
const { test, expect } = require('./fixtures');
const {
  MAIN, bootPhonePtt, boardCard, tapAt, androidBack, holdPtt, releasePtt, heldAnswers, stopLimits, quiet
} = require('../helpers/phone_ptt');
const { LATENCY_MS } = require('./journey');
const { openBoard, openArticle, articleBodyText } = require('./article_journeys');

const BOARD = 'Topics';
const A = 24;
const B = 27;
const WORLD = {
  rows: [BOARD, 'Other'],
  boards: { [BOARD]: { size: 30, comments: { [A]: [`推 bob: 下一段在這 {aid:${B}}`] } } },
  latency: LATENCY_MS
};

// Every status hint the reader sees from now on.
const watchHints = page => page.evaluate(() => {
  window.__hintsSeen = [];
  const note = () => {
    const el = document.querySelector('.ListHint');
    if (el && el.style.opacity === '1') window.__hintsSeen.push(el.textContent);
  };
  new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
});
const hints = page => page.evaluate(() => window.__hintsSeen);

const code = page => page.locator(`${MAIN} a.aidLink`);
const shows = async (page, id) => {
  await expect.poll(() => page.locator(MAIN).innerText()).toContain(articleBodyText(id));
  await quiet(page);
};

test('an article code tapped twice: the second tap says the jump is running', async ({ page }) => {
  await bootPhonePtt(page, WORLD);
  await openBoard(page, boardCard(page, BOARD), BOARD, 30);
  await openArticle(page, BOARD, A, '.listCardTitleText');
  await quiet(page);
  await watchHints(page);
  await stopLimits(page);

  // Twice on the code.
  await holdPtt(page);
  await tapAt(page, code(page));
  await expect.poll(() => heldAnswers(page)).toBeGreaterThan(0);
  await tapAt(page, code(page));
  await expect.poll(() => hints(page)).toContain('AID 跳文中，請稍候…');
  await releasePtt(page);
  await shows(page, B);

  await androidBack(page);
  await shows(page, A);

  // Once more, at PTT's usual pace: nothing of the refused tap is left over.
  await tapAt(page, code(page));
  await shows(page, B);
});
