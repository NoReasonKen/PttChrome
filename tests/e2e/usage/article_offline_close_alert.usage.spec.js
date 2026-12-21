// Journey: the network drops while reading an article; close the alert, keep
// reading and open a link, then refresh to get back to PTT (#469).
//
// The reader opened an article from the home dashboard's board. The network
// goes off and the connection alert shows over the article. They tap the
// link in the article, close the alert with its ×, scroll the article, tap
// the link again, pull to refresh while the network is still off, close the
// alert once more, and pull again once the network is back.
//
// What the reader must see (#469; CONCEPTS.md "Every page change stacks":
// the page stays while PTT is away):
// - the article stays on screen the whole way, and never another screen,
//   the login's and the way back to the article included;
// - its link opens, under the alert and after it was closed;
// - × closes the alert and it stays closed: nothing connects by itself;
// - a pull to refresh tries once, at once: with the network off the alert
//   shows again; with the network back PTT ends up on the same article.
// The reader-visible invariants (helpers/reader_invariants.js) hold
// throughout.
const { test, expect } = require('./fixtures');
const {
  ANY_LAYER, bootPhonePtt, tapAt, appBar, pageSees, watchFor, watched, pttWhere, quiet
} = require('../helpers/phone_ptt');
const { touchDrag } = require('../helpers/real_input');
const { waitRectStable, waitScrollStable } = require('../helpers/layout');
const { waitConnected } = require('../helpers/replay');
const { BOUNDS, LATENCY_MS } = require('./journey');
const { articleTitle, articleRowPattern, articleBodyText, expectArticleList, openArticle } = require('./article_journeys');
const { readerHasRowMatching, pageLacks, alertShown } = require('./page_predicates');

const BOARD = 'Talk';
const NEWEST = 30;
// Comments make the article longer than the screen. The fifth holds a link,
// below the connection alert (a banner over the article's first lines).
const LINKED = 'https://example.com/clip';
const COMMENTS = Array.from({ length: 14 }, (_, i) =>
  `推 ${i % 2 ? 'carol' : 'bob'}: ${i === 4 ? LINKED : `comment ${i + 1} goes on about it at some length`}`);
const WORLD = {
  home: { favorites: [BOARD, 'Other'] }, boardSize: NEWEST, latency: LATENCY_MS,
  boards: { [BOARD]: { comments: { [NEWEST]: COMMENTS } } }
};
const BODY = articleBodyText(NEWEST);
const ALERT = '#reactAlert .PageTopAlert';
const CLOSE = '#reactAlert .mantine-Alert-closeButton';
const KEPT = '[data-stack-layer="article"]:not([data-stack-parked])';
const LINK = `${KEPT} a[href="${LINKED}"]`;

// From now on each connection the app opens to the site it was on is counted:
// the stub's socket is a new one each time. The alert's diagnosis of a failed
// connection (connection_probe.js) tries the proxy's address; it is no
// reconnect.
const countConnections = page => page.evaluate(() => {
  let socket = window.__stubWS;
  const site = socket.url;
  window.__connections = 0;
  Object.defineProperty(window, '__stubWS', {
    configurable: true,
    get: () => socket,
    set: next => { socket = next; if (next.url === site) window.__connections++; }
  });
});
const connections = page => page.evaluate(() => window.__connections);
const network = (page, on) => page.evaluate(on => { window.__stubWSNeverOpen = !on; }, on);

// The article the reader was on is what they see. The alert covers its first
// lines, where `pageSees` looks; below it the link shows, in reach of a tap.
async function onTheArticle(page, { underAlert = false } = {}) {
  if (underAlert) {
    expect(await page.locator(LINK).evaluate(a => {
      const box = a.getBoundingClientRect();
      return a.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), 'the article shows below the alert').toBe(true);
  } else expect(await pageSees(page), 'the article shows').toContain(BODY);
  expect((await appBar(page)).title, 'the App Bar names it').toContain(articleTitle(BOARD, NEWEST));
}

// A tap on the article's link opens it in a window of its own.
async function openLink(page) {
  const [opened] = await Promise.all([page.context().waitForEvent('page'), tapAt(page, page.locator(LINK))]);
  await opened.waitForLoadState();
  expect(opened.url(), 'the link of the article opens').toBe(LINKED);
  await opened.close();
}

// The reader reads on down the article with a finger, then back to its top.
async function scrollDownAndBack(page) {
  const r = await waitRectStable(page, KEPT);
  const x = r.left + r.width / 2;
  const low = { x, y: r.top + r.height - 60 };
  const high = { x, y: r.top + 60 };
  await touchDrag(page, low, high, 12);
  expect(await waitScrollStable(page, KEPT), 'the article scrolls').toBeGreaterThan(0);
  // A swipe that starts below the top scrolls and is no pull to refresh.
  for (let i = 0; i < 5 && await waitScrollStable(page, KEPT) > 0; i++) await touchDrag(page, high, low, 12);
  expect(await waitScrollStable(page, KEPT), 'and back to its top').toBe(0);
}

// The reader pulls the article (at `r` on screen) down from its top.
async function pullArticle(page, r) {
  const x = r.left + r.width / 2;
  await touchDrag(page, { x, y: r.top + 40 }, { x, y: r.top + 320 }, 10);
}

test('the network drops on an article: its link opens, the closed alert stays closed, and a refresh reconnects to the same article', async ({ page }) => {
  await page.context().route(`${LINKED}**`, route =>
    route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><title>link</title>' }));
  await bootPhonePtt(page, WORLD);
  await watchFor(page, 'articles', readerHasRowMatching, { arg: articleRowPattern(BOARD, NEWEST), max: BOUNDS.OPEN_MS + 5000 });
  await tapAt(page, page.locator(`#homeDashboard [data-home-board="${BOARD}"]`));
  await expectArticleList(page, BOARD, NEWEST);
  await openArticle(page, BOARD, NEWEST);
  await quiet(page);

  // The network goes off: the alert shows, the article stays under it.
  await countConnections(page);
  await network(page, false);
  await page.evaluate(() => window.__stubWS.close());
  await expect(page.locator(ALERT)).toBeVisible();
  await onTheArticle(page, { underAlert: true });
  await openLink(page);
  await expect(page.locator(ALERT), 'the alert is still there').toBeVisible();

  // × closes the alert; it does not come back while the reader goes on.
  await tapAt(page, page.locator(CLOSE));
  await expect(page.locator(ALERT)).toHaveCount(0);
  await watchFor(page, 'alertBack', alertShown, { max: 3000 });
  await scrollDownAndBack(page);
  await openLink(page);
  await onTheArticle(page);
  expect(await watched(page, 'alertBack'), 'the alert stays closed').toBe(Infinity);
  await expect(page.locator(ALERT)).toHaveCount(0);
  expect(await connections(page), 'nothing connects by itself, nor for a link').toBe(0);

  // A refresh needs PTT: one attempt, which fails, and the alert again.
  const box = await waitRectStable(page, KEPT);
  await watchFor(page, 'alertAgain', alertShown, { max: BOUNDS.ALERT_AGAIN_MS + 5000 });
  await pullArticle(page, box);
  expect(await watched(page, 'alertAgain'), `the alert shows again within ${BOUNDS.ALERT_AGAIN_MS} ms of the pull`)
    .toBeLessThanOrEqual(BOUNDS.ALERT_AGAIN_MS);
  expect(await connections(page), 'one attempt').toBe(1);
  await onTheArticle(page, { underAlert: true });

  // The network is back: a refresh logs in, PTT comes back to this article
  // behind it, and the reader sees no other screen on the way.
  await tapAt(page, page.locator(CLOSE));
  await expect(page.locator(ALERT)).toHaveCount(0);
  await network(page, true);
  await watchFor(page, 'articleGone', pageLacks, { arg: BODY, max: 8000 });
  await pullArticle(page, box);
  await waitConnected(page);
  await page.evaluate(() => window.__phonePtt.newSession());
  await expect.poll(() => page.evaluate(() => window.__phonePtt.state.open?.id), 'PTT opened the same article').toBe(NEWEST);
  expect(await pttWhere(page)).toMatchObject({ surface: 'article', board: BOARD });
  await expect(page.locator(ANY_LAYER), 'the real article takes over').toHaveCount(0);
  await quiet(page);
  expect(await watched(page, 'articleGone'), 'the article stayed on screen').toBe(Infinity);
  await onTheArticle(page);
  await expect(page.locator(ALERT)).toHaveCount(0);
  expect(await connections(page), 'one more connection').toBe(2);
});
