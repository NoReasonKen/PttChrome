// Lists on a line where PTT takes 300 or 400 ms to answer. The app asks PTT to
// draw its screen again when an answer is later than 250 ms, and that redraw
// arrives after the answer, during the next step: it shows the screen before
// it. Taken for the next step's answer it said "the cursor did not move", which
// is the list's end, and no older article ever loaded (ptt_line.js, "Screen
// clears"). A read that gets no answer in time is no end either
// (unanswered_read.js).
const { test, expect } = require('@playwright/test');
const { noteSlideEnds } = require('../helpers/article_gestures');
const { traceRecords } = require('../helpers/ptt_trace');
const {
  MAIN, bootPhonePtt, cardWith, boardCard, tapCard, swipeList, swipeUntil, listRests, scrollToEnd, scrollToTop, scrollTop, topRow,
  shownRows, appBar, quiet, androidBack, setLatency, holdPtt, releasePtt, stopHandoffLimit, sentCount, sentSince,
  pttWhere, expectContiguous
} = require('../helpers/phone_ptt');

const boards = count => Array.from({ length: count }, (_, i) => `Board${String(i + 1).padStart(3, '0')}`);
const BOARDS = boards(200);
const LARGE = { board: 'Large', boards: { Large: { size: 3000 } } };
const topNum = async page => Number((await topRow(page)).num);
const firstHeld = async page => Number((await shownRows(page))[0].num);
const lastHeld = async page => Number((await shownRows(page)).at(-1).num);

// Swipe toward older rows until the row on top is `until` or earlier.
async function readUpTo(page, until, max) {
  await swipeUntil(page, 600, async () => {
    await quiet(page);
    return await topNum(page) <= until;
  }, `older rows keep coming, up to ${until}`, { max });
  expectContiguous(await shownRows(page));
}

// Swipe until the list asks PTT for more rows. How far that is depends on the
// rows held.
async function swipeUntilRead(page, dy) {
  const before = await sentCount(page);
  await swipeUntil(page, dy, async () => await sentCount(page) > before, 'the list reads on');
}

// The reader reaches the end of the rows held while PTT does not answer: the
// read is given up, and what PTT answers afterwards is late.
async function unansweredRead(page, reach) {
  const before = await sentCount(page);
  await holdPtt(page);
  await reach(page);
  await expect.poll(async () => (await sentSince(page, before)).length, 'the list reads on').toBeGreaterThan(0);
  // A swipe that still scrolls when the read is given up asks once more: that
  // read is given up too before the list is quiet.
  await quiet(page);
  // The list does not ask again by itself.
  const asked = await sentCount(page);
  await page.waitForTimeout(1500); // sleep-ok: proves nothing more is sent
  expect(await sentCount(page), 'no retry of its own').toBe(asked);
  await releasePtt(page);
  await quiet(page);
  expect(await sentCount(page), 'PTT\'s late answer starts no read').toBe(asked);
}

for (const latency of [300, 400]) {
  test.describe(`PTT answers after ${latency} ms`, () => {
    test.setTimeout(120000);

    test('entering a board: the older articles load, and go on loading as the reader scrolls up', async ({ page }) => {
      await bootPhonePtt(page, { ...LARGE, latency });
      await quiet(page);
      expect(await firstHeld(page), 'a page above the one PTT opened on is loaded').toBeLessThan(2953);
      await readUpTo(page, 2800, 20);
    });

    test('a long board list goes on loading as the reader scrolls down', async ({ page }) => {
      await bootPhonePtt(page, { kind: 'class', rows: BOARDS, latency });
      await scrollToEnd(page);
      await quiet(page);
      expect(await lastHeld(page), 'the last board of the list').toBe(200);
      expectContiguous(await shownRows(page));
    });

    test('Back from a board just entered shows the board list, which still works', async ({ page }) => {
      await bootPhonePtt(page, { rows: ['Large', 'Other'], boards: { Large: { size: 3000 }, Other: { size: 60 } }, latency });
      await tapCard(page, boardCard(page, 'Large'));
      await expect.poll(async () => (await appBar(page)).title).toBe('Large');
      await expect(cardWith(page, 'Large topic 3000')).toBeVisible();
      await androidBack(page);
      await expect(boardCard(page, 'Other')).toBeVisible();
      await quiet(page);
      expect((await pttWhere(page)).surface, 'PTT is back on the board list').toBe('boardList');
      await tapCard(page, boardCard(page, 'Other'));
      await expect(cardWith(page, 'Other topic 60')).toBeVisible();
      await quiet(page);
      expect((await appBar(page)).title).toBe('Other');
    });

    test('a pinned article opens', async ({ page }) => {
      await bootPhonePtt(page, { board: 'Large', boards: { Large: { size: 3000, pinned: ['[公告] pinned one', '[公告] pinned two'] } }, latency });
      await scrollToEnd(page);
      await tapCard(page, cardWith(page, 'pinned two'));
      await expect.poll(async () => (await pttWhere(page)).surface).toBe('article');
      await expect(page.locator(MAIN).first()).toContainText('Body of article 3002 by');
      await quiet(page);
      await androidBack(page);
      await expect(cardWith(page, 'pinned two')).toBeVisible();
      await quiet(page);
    });

    // The real ends stay ends: the rule must not keep a list reading past them.
    test('the real first article of a small board is its top', async ({ page }) => {
      await bootPhonePtt(page, { board: 'Small', boards: { Small: { size: 130 } }, latency });
      await scrollToTop(page);
      await quiet(page);
      expect(await firstHeld(page)).toBe(1);
      const sent = await sentCount(page);
      await swipeList(page, -200);
      await listRests(page);
      await swipeList(page, 200);
      await quiet(page);
      expect(await sentCount(page), 'the top is known: nothing is read there again').toBe(sent);
    });

    test('the real first and last board of a board list are its ends', async ({ page }) => {
      await bootPhonePtt(page, { kind: 'class', rows: BOARDS, cursor: 150, latency });
      await scrollToEnd(page);
      await scrollToTop(page);
      await quiet(page);
      expect([await firstHeld(page), await lastHeld(page)]).toEqual([1, 200]);
      expectContiguous(await shownRows(page));
    });
  });
}

test.describe('a read PTT does not answer in time', () => {
  test.setTimeout(120000);

  test('older articles load at the reader\'s next scroll to the top', async ({ page }) => {
    await bootPhonePtt(page, { ...LARGE, latency: 300 });
    await quiet(page);
    await unansweredRead(page, () => swipeUntilRead(page, 600));
    await readUpTo(page, 2800, 20);
  });

  test('a pull at the top of the rows held, where nothing scrolls, reads once and refreshes nothing', async ({ page }) => {
    await bootPhonePtt(page, { ...LARGE, latency: 300 });
    await quiet(page);
    await unansweredRead(page, async () => {
      // swipes-ok: the top of the rows held, reached while the read still waits
      // for PTT, so the swipes follow one another: swipeUntil rests between
      // them, the read would be given up and the next swipe would ask again.
      // The loop stops at the top; the bound only ends a list that never does.
      for (let i = 0; i < 20 && await scrollTop(page) > 0; i++) await swipeList(page, 600);
    });
    await expect.poll(() => scrollTop(page), 'the list stands at its top').toBe(0);
    const held = await firstHeld(page);
    const before = await sentCount(page);
    await swipeList(page, 300);
    await quiet(page);
    expect((await sentSince(page, before)).join(''), 'no refresh').not.toMatch(/s\w+\r/);
    expect(await firstHeld(page), 'older articles loaded').toBeLessThan(held);
  });

  test('more boards load at the reader\'s next scroll to the bottom', async ({ page }) => {
    await bootPhonePtt(page, { kind: 'class', rows: boards(400), latency: 300 });
    await quiet(page);
    await unansweredRead(page, () => swipeUntilRead(page, -600));
    // The late answers still draw their rows.
    expect(await lastHeld(page), 'boards are left to load').toBeLessThan(400);
    await scrollToEnd(page);
    expect(await lastHeld(page), 'more boards loaded').toBe(400);
    expectContiguous(await shownRows(page));
  });
});

// PTT can throw a Ctrl-L away with the input it empties. The app then waits for
// a redraw that never comes: once, not at every step after it.
test('PTT throws one redraw away: Back and opening articles go on, one step at most asks again', async ({ page }) => {
  test.setTimeout(120000);
  await bootPhonePtt(page, { ...LARGE, latency: 100 });
  await quiet(page);
  // The reader opens three articles, each followed by Back; how many times the
  // app had to ask PTT for a redraw alone.
  const readThree = async () => {
    const before = await sentCount(page);
    for (const n of [3000, 2999, 2998]) {
      await tapCard(page, cardWith(page, `Large topic ${n}`));
      await expect(page.locator(MAIN).first()).toContainText(`Body of article ${n} by`);
      await androidBack(page);
      await expect(cardWith(page, `Large topic ${n}`)).toBeVisible();
      await expect(page.locator('.ListHint', { hasText: '重試' })).toHaveCount(0);
    }
    await quiet(page);
    expect((await pttWhere(page)).surface).toBe('articleList');
    return page.evaluate(from => window.__phonePtt.state.sent.slice(from).filter(k => k === '\f').length, before);
  };
  const asked = await readThree();
  await page.evaluate(() => { window.__phonePtt.state.loseRedraws = 1; });
  expect(await readThree(), 'redraws asked for alone').toBeLessThanOrEqual(asked + 1);
  expect(await page.evaluate(() => window.__phonePtt.state.loseRedraws), 'one was lost').toBe(0);
});

// The phone is busy as PTT's first answer comes, and that answer lacks the screen
// clear the app asked for. The app asks once more, and waits for that redraw too:
// it used to give the open up 90 ms after it had asked.
test('PTT throws the redraw of an open away while the phone is busy: the article opens', async ({ page }) => {
  await bootPhonePtt(page, { ...LARGE, latency: 100 });
  await quiet(page);
  await page.evaluate(() => {
    const app = window.__app;
    const { sent } = window.__phonePtt.state;
    const from = sent.length;
    window.__phonePtt.state.loseRedraws = 1;
    const onData = app.onData;
    app.onData = function(data) {
      onData.call(this, data);
      if (sent.length === from) return;
      app.onData = onData;
      const until = performance.now() + 700;
      while (performance.now() < until);
    };
  });
  await tapCard(page, cardWith(page, 'Large topic 3000'));
  await expect(page.locator(MAIN).first()).toContainText('Body of article 3000 by', { timeout: 10000 });
  await expect(page.locator('.ListHint', { hasText: '重試' })).toHaveCount(0);
  expect(await page.evaluate(() => window.__phonePtt.state.loseRedraws), 'one was lost').toBe(0);
});

// Back first moves PTT's cursor to the row marked in the list, then leaves it.
// The list gives up 2.5 s after PTT last answered, and never while an answer
// that has come is still being taken in (frozen_wait.js). Given up earlier, PTT
// left the list all the same, and the page Back revealed never became live.
test.describe('Back from a list waits while PTT is answering', () => {
  test.setTimeout(120000);

  const LISTS = {
    'board list': {
      world: { kind: 'classroot', rows: ['Group001 分類001'], lists: { 'Group001 分類001': BOARDS } },
      open: 'Group001', row: 'Board001', rows: 'Board0', scroll: -300, cursorMove: /^1\r/
    },
    'article list': {
      world: { rows: ['Large'], boards: { Large: { size: 3000 } } },
      open: 'Large', row: 'Large topic 3000', rows: 'Large topic', scroll: 300, cursorMove: /^3000\r/
    }
  };
  // The list open and scrolled, so rows were read and PTT's cursor is on another
  // page than the row marked.
  const open = async (page, list) => {
    await bootPhonePtt(page, { ...list.world, latency: 200 });
    await tapCard(page, cardWith(page, list.open));
    await expect(cardWith(page, list.row)).toBeVisible();
    await quiet(page);
    await swipeList(page, list.scroll);
    await quiet(page);
  };
  // How PTT's following of the Back made after `from` (the trace's clock)
  // ended (Handoff.mark), or null meanwhile.
  const backEnded = async (page, from) => (await traceRecords(page, 'stack.handoff'))
    .filter(({ t }) => t > from)
    .map(({ text }) => /^\{"mark":"(?:end|stalled)",.*?"how":"(\w+)"/.exec(text)?.[1])
    .filter(Boolean).at(-1) ?? null;
  const goBack = async (page, list) => {
    await noteSlideEnds(page);
    await stopHandoffLimit(page);
    const from = (await traceRecords(page)).at(-1).t;
    const before = await sentCount(page);
    await androidBack(page);
    await expect.poll(async () => (await sentSince(page, before)).join(' '), 'PTT\'s cursor moves first')
      .toMatch(list.cursorMove);
    await expect.poll(() => backEnded(page, from), 'PTT\'s page takes over from the one revealed').toBe('presented');
    await expect(cardWith(page, list.open)).toBeVisible();
    await expect(cardWith(page, list.rows)).toHaveCount(0);
    await quiet(page);
    // The page revealed is live: it opens the list again.
    await tapCard(page, cardWith(page, list.open));
    await expect(cardWith(page, list.row)).toBeVisible();
    await quiet(page);
  };

  test('board list, PTT 2 s away', async ({ page }) => {
    await open(page, LISTS['board list']);
    await setLatency(page, 2000);
    await goBack(page, LISTS['board list']);
  });

  for (const [name, list] of Object.entries(LISTS)) {
    test(`${name}, the phone busy for 2.6 s as the answer to the cursor move arrives`, async ({ page }) => {
      await open(page, list);
      await page.evaluate(() => {
        const app = window.__app;
        const from = window.__phonePtt.state.sent.length;
        const onData = app.onData;
        app.onData = function(data) {
          onData.call(this, data);
          if (window.__phonePtt.state.sent.length === from) return;
          app.onData = onData;
          const until = performance.now() + 2600;
          while (performance.now() < until);
        };
      });
      await goBack(page, list);
    });

    // A phone link that stood still: the answers to the cursor move, to its
    // redraw request and to the leave are taken in as one screen.
    test(`${name}, PTT's late answers come together with the leave's`, async ({ page }) => {
      await open(page, list);
      await page.evaluate(() => {
        const s = window.__phonePtt.state;
        const send = window.__stubWSSent;
        s.hold = true;
        s.latency = 0;
        window.__stubWSSent = bytes => {
          send(bytes);
          if (!bytes.startsWith('\x1b[D')) return;
          window.__stubWSSent = send;
          // After this send's own answer is held too.
          setTimeout(() => {
            s.hold = false;
            for (const answer of s.held.splice(0)) window.__app.onData(answer);
          });
        };
      });
      await goBack(page, list);
    });
  }
});
