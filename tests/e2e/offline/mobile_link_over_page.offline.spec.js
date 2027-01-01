// A link to an article of another board handed to the app while a page or a
// sheet holds PTT on a screen of its own (#560): 進板畫面, 投票結果, 查詢作者,
// 動畫, 看板資訊, 文章資訊, 我在哪, 操作說明, the online user list's query, and
// the board's poll question on the way in. PTT leaves that screen by its own way out
// first; the linked article then opens as after any link, and no key of the
// jump reaches the page's PTT screen.
//
// A link comes in two ways: a navigation in the page, as the Android app hands
// one to it (DeepLink.kt#hashNavigationJs: location.replace with the fragment),
// and one handed over by another tab, which makes no history entry
// (deep_link_entry.js#serveHandoff).
//
// Back from the linked article shows the list or the article the page was
// opened over. 投票結果 and a still 進板畫面 are layers of the page stack themselves
// (#546, #547), so Back shows them first; until the others are (#547, #553), they are
// not shown again.
//
// PTT is the controlled one of helpers/article_shortcut_search.js or
// helpers/phone_ptt.js.
const { test, expect } = require('@playwright/test');
const { PAGES, fromMore, bootOver, openHalfRead, pageRests } = require('../helpers/over_list_pages');
const P = require('../helpers/phone_ptt');
const { recordHints, recordedHints } = require('../helpers/stack_routes');
const { reviewShot } = require('../helpers/shots');

// Articles no case has opened, on a board no case is on.
const LINK = { board: 'Other', aid: '1gIeu-44' };
const TITLE = 'Extra topic 05';
const SECOND = { board: 'Other', aid: '1gIeu-45' };
const SECOND_TITLE = 'Extra topic 06';
// PTT's screens a page holds it on: a key of the jump's is meant for none.
const PAGE_SCREENS = /^(pollResults|pollNone|notes|notesMovie|notesPause|query|articleMovie|boardInfo|info|listInfo|whereAmI|help|userPrompt|userQuery|poll)$/;

const WAYS = {
  'a navigation': (page, { board, aid }) => page.evaluate(hash => location.replace(hash), `#${board}/${aid}`),
  'another tab': (page, link) => page.evaluate(link => {
    window.__app.deepLinkController.request(link, { source: 'handoff' });
  }, link)
};

// Every send from now on, with the app's command and PTT's screen before it.
const logSends = page => page.evaluate(() => {
  window.__linkLog = [];
  const send = window.__stubWSSent;
  window.__stubWSSent = bytes => {
    const from = (window.__shortcutServer || window.__phonePtt).state.surface;
    const kind = window.__app.commandQueue.inFlightKind;
    send(bytes);
    window.__linkLog.push({ keys: JSON.stringify(bytes).slice(1, -1), kind, from });
  };
});
const sends = page => page.evaluate(() => window.__linkLog.slice());
// The screen the jump's first key met: a jump may show a screen of its own
// after it (`Q` over an article).
const JUMP = /^aid-(origin-info|escape|board-jump|search|open)$/;
const jumpMet = async page => (await sends(page)).find(s => JUMP.test(s.kind || ''))?.from;

// The page on top of the screen: its name, its App Bar and its first words.
const sees = page => page.evaluate(() => {
  const clean = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  const top = hit?.closest('.screenPage, .userQueryPage, .mobileSheet, #homeDashboard') ||
    hit?.closest('.main, [data-stack-layer]');
  const bar = [...document.querySelectorAll('.mobileAppBar')].find(el => {
    const box = el.getBoundingClientRect();
    return box.height && el.contains(document.elementFromPoint(innerWidth / 2, box.top + box.height / 2));
  });
  const marker = ['data-board-notes-page', 'data-user-query-page', 'data-article-movie-page', 'data-sheet']
    .find(name => top?.hasAttribute(name));
  return {
    page: marker || (top?.id === 'homeDashboard' || top?.getAttribute('data-stack-layer') === 'home' ? 'home' : 'main'),
    bar: clean(bar?.querySelector('.mobileAppBarText') || bar),
    text: clean(top)
  };
});

// Nothing is under way: no jump, no command, no handoff, no page moving, and
// no key sent for a while.
async function settled(page) {
  let last = '';
  let same = 0;
  await expect.poll(async () => {
    const now = await page.evaluate(() => {
      const app = window.__app;
      return !app.aidNavigation.active && app.commandQueue.idle && !app.navigationStack.handoff &&
        !app.articleGestures.entry && !document.querySelector('.stackUnderlay, .stackMoving')
        ? String(window.__linkLog.length) : '';
    });
    same = now && now === last ? same + 1 : 0;
    last = now;
    return same >= 4;
  }, { intervals: [300], timeout: 30000 }).toBe(true);
}

const linkOnTop = (page, title = TITLE, timeout = 20000) => expect.poll(async () => {
  const now = await sees(page);
  return now.page + ': ' + (now.bar.includes(title) ? title : now.bar);
}, { message: 'the linked article is on top', timeout }).toBe('main: ' + title);

// Back goes one page at a time through `below` (what `sees` said there, or the
// text it shows; innermost first), and ends on the home dashboard.
async function backsThrough(page, below) {
  for (const was of below) {
    await P.androidBack(page);
    await settled(page);
    const now = await sees(page);
    if (typeof was === 'string') {
      expect(now.page, 'Back shows a list or an article').toBe('main');
      expect(now.text, 'Back shows the page below').toContain(was);
    } else expect({ page: now.page, bar: now.bar }, 'Back shows the page below').toEqual({ page: was.page, bar: was.bar });
  }
  await P.androidBack(page);
  await settled(page);
  expect((await sees(page)).page, 'the last Back shows the home dashboard').toBe('home');
}

// PTT keeps its answers back, and lets them go.
const hold = page => page.evaluate(() => { window.__shortcutServer.state.holdResponses = true; });
const release = page => page.evaluate(() => window.__shortcutServer.releaseResponses());

// The same link with no page open: what the other cases are compared with.
for (const [way, handIn] of Object.entries(WAYS)) {
  test(`the same link from ${way} over the list alone opens its article over it`, async ({ page }) => {
    await bootOver(page);
    const list = await sees(page);
    await logSends(page);
    await handIn(page, LINK);
    await linkOnTop(page);
    await settled(page);
    await backsThrough(page, [list]);
  });
}

// The pages that open over the list or an article (helpers/over_list_pages.js),
// at rest when the link comes in.
for (const [name, over] of Object.entries(PAGES)) {
  for (const [way, handIn] of Object.entries(WAYS)) {
    test(`a link from ${way} over ${name} opens its article, and Back shows the page below`, async ({ page }) => {
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await bootOver(page, over.over);
      const below = [await sees(page)];
      if (over.over === 'article') below.push('Beta topic');
      await over.open(page);
      await pageRests(page, over);
      if (over.stacks) below.unshift(await sees(page));
      await reviewShot(page, `${name}-before`);
      await logSends(page);
      await page.evaluate(() => { window.__hints.length = 0; });

      await handIn(page, LINK);
      await linkOnTop(page);
      await settled(page);
      await reviewShot(page, `${name}-after`);
      expect(await jumpMet(page), 'the screen the jump\'s first key met').not.toMatch(PAGE_SCREENS);
      expect((await recordedHints(page)).filter(h => /登入/.test(h)), 'no message about logging in').toEqual([]);
      await backsThrough(page, below);
      expect(errors).toEqual([]);
    });
  }
}

// The sheets PTT is asked for first: the link comes in while PTT has not
// answered, and the sheet must not open over the linked article.
const SHEETS = {
  '看板資訊': { controller: 'boardInfo', open: page => fromMore(page, '__boardInfo', 'boardInfo_title') },
  '我在哪': { controller: 'whereAmI', open: page => fromMore(page, '__whereAmI', 'whereAmI_title') },
  '文章資訊': { controller: 'postInfo', over: 'article', open: page => fromMore(page, '__postInfo', 'postInfo_title') }
};
for (const [name, sheet] of Object.entries(SHEETS)) {
  for (const [way, handIn] of Object.entries(WAYS)) {
    test(`a link from ${way} while PTT is asked for ${name} opens its article, no sheet over it`, async ({ page }) => {
      await bootOver(page, sheet.over);
      const below = [await sees(page)];
      if (sheet.over === 'article') below.push('Beta topic');
      await logSends(page);
      await hold(page);
      await sheet.open(page);
      await expect.poll(() => page.evaluate(name => window.__app[name].busy, sheet.controller)).toBe(true);
      await expect.poll(async () => (await sends(page)).length).toBeGreaterThan(0);
      await handIn(page, LINK);
      await release(page);
      await linkOnTop(page);
      await settled(page);
      expect(await jumpMet(page), 'the screen the jump\'s first key met').not.toMatch(PAGE_SCREENS);
      await expect(page.locator('.mobileSheet')).toHaveCount(0);
      await backsThrough(page, below);
    });
  }
}

// PTT's help, over a board's list and over a list of boards, each opened from
// the home dashboard. The link comes in while PTT is still on its help screen,
// or once PTT has left it and only the sheet is up.
const WORLD = {
  boardSize: 30, latency: 30, home: { favorites: ['Mine', 'Target'] },
  lists: { 'Group001 分類001': ['Mine'], 'Group002 分類002': ['Target'] }
};
// A link keeps only an article list or an article under its article: over
// 分組討論區 and the online user list Back shows the linked article's board,
// with no page open over them as well. Until #564 keeps those lists too.
const HELPS = {
  'a board\'s list': { below: 'Mine topic', open: page => openFavorite(page, 'Mine') },
  '分組討論區': {
    below: 'Target topic',
    open: async page => {
      await P.tapAt(page, page.locator('[data-home-board-groups]'));
      await P.boardListQuiet(page);
    }
  }
};
async function openFavorite(page, board) {
  await P.tapAt(page, page.locator(`#homeDashboard [data-home-board="${board}"]`));
  await P.articleListQuiet(page);
  await P.quiet(page);
}
// An article of the board Target, on the controlled PTT of helpers/phone_ptt.js.
const phoneLink = page => page.evaluate(() => {
  const { boardOf, aidOf } = window.__phonePtt;
  const board = boardOf('Target');
  return { board: 'Target', aid: aidOf(board, board.articles[4]) };
});
const PHONE_TITLE = 'Target topic 5';

for (const [over, list] of Object.entries(HELPS)) {
  for (const [way, handIn] of Object.entries(WAYS)) {
    for (const answered of [false, true]) {
      test(`a link from ${way} over 操作說明 on ${over}, ${answered ? 'PTT back on it' : 'PTT on its help screen'}, opens its article`, async ({ page }) => {
        await P.bootPhonePtt(page, WORLD);
        await list.open(page);
        await logSends(page);
        const link = await phoneLink(page);
        if (answered) await P.openHelp(page);
        else {
          await P.holdFrom(page, { surface: 'help' });
          await fromMore(page, '__help', 'mobileToolbar_help');
          await expect.poll(() => P.heldAnswers(page)).toBeGreaterThan(0);
        }
        await handIn(page, link);
        if (!answered) await P.releasePtt(page);
        await linkOnTop(page, PHONE_TITLE);
        await settled(page);
        expect(await jumpMet(page), 'the screen the jump\'s first key met').not.toMatch(PAGE_SCREENS);
        await expect(page.locator('.mobileSheet')).toHaveCount(0);
        await backsThrough(page, [list.below]);
      });
    }
  }
}

// 查詢使用者 over the online user list, and the list alone.
for (const [way, handIn] of Object.entries(WAYS)) for (const user of [true, false]) {
  test(`a link from ${way} over ${user ? 'a user\'s page of ' : ''}the online user list opens its article`, async ({ page }) => {
    await P.bootPhonePtt(page, WORLD);
    await P.tapAt(page, page.locator('[data-home-users]'));
    await expect.poll(() => page.evaluate(() => window.__app.listSession.isUserList() && window.__app.listSession.state)).toBe('active');
    await P.quiet(page);
    if (user) {
      await page.evaluate(() => window.__app.userQuery.query('user002'));
      await expect(page.locator('[data-user-query-page]')).toHaveAttribute('data-user-id', 'user002');
    }
    await logSends(page);
    await handIn(page, await phoneLink(page));
    await linkOnTop(page, PHONE_TITLE);
    await settled(page);
    expect(await jumpMet(page), 'the screen the jump\'s first key met').not.toMatch(PAGE_SCREENS);
    await backsThrough(page, ['Target topic']);
  });
}

// The board's poll question on the way into its list: the app declines it as
// ever (晚點再說, Ctrl-C), and the link opens over the board's list.
for (const [way, handIn] of Object.entries(WAYS)) {
  test(`a link from ${way} while PTT asks a board's poll question opens its article, the question declined`, async ({ page }) => {
    await P.bootPhonePtt(page, { ...WORLD, polls: ['Mine'] });
    await recordHints(page);
    await logSends(page);
    const link = await phoneLink(page);
    await P.holdFrom(page, { surface: 'poll' });
    await P.tapAt(page, page.locator('#homeDashboard [data-home-board="Mine"]'));
    await expect.poll(() => P.heldAnswers(page)).toBeGreaterThan(0);
    await handIn(page, link);
    await P.releasePtt(page);
    await linkOnTop(page, PHONE_TITLE);
    await settled(page);
    const polls = await P.pttPolls(page);
    expect(await jumpMet(page), 'the screen the jump\'s first key met').not.toMatch(PAGE_SCREENS);
    expect(polls.answers, 'PTT took 晚點再說, nothing else').toEqual([{ board: 'Mine', answer: '' }]);
    expect(polls.votes).toEqual([]);
    await backsThrough(page, ['Mine topic']);
  });
}

// The App Bar's bar of a wait for PTT.
const PROGRESS = '#mobileAppBar .mobileAppBarProgress';

// PTT takes no key and draws nothing from now on, and later takes them again.
const pttSilent = page => page.evaluate(() => {
  // A movie stops where it is.
  Object.assign((window.__shortcutServer || window.__phonePtt).state, { movieFrames: 0, movieHoldLast: true });
  const send = window.__stubWSSent;
  window.__pttAnswers = () => { window.__stubWSSent = send; };
  window.__stubWSSent = bytes => {
    const { surface } = (window.__shortcutServer || window.__phonePtt).state;
    window.__linkLog.push({ keys: JSON.stringify(bytes).slice(1, -1), kind: window.__app.commandQueue.inFlightKind, from: surface });
  };
});

// PTT never answers the key the page leaves with: the page is there again, one
// message says the link was not opened, and nothing opens later by itself. Once
// PTT answers, the page leaves as ever and what is below it works.
for (const name of ['投票結果', '查詢作者', '動畫']) {
  for (const [way, handIn] of Object.entries(WAYS)) {
    test(`PTT does not answer while ${name} leaves for a link from ${way}: one message, and the page below works`, async ({ page }) => {
      const over = PAGES[name];
      await bootOver(page, over.over);
      const below = await sees(page);
      // PTT is on a screen of 投票結果 only while they are read.
      if (over.stacks) await openHalfRead(page);
      else await over.open(page);
      await pageRests(page, over);
      const opened = await sees(page);
      await logSends(page);
      await pttSilent(page);
      await page.evaluate(() => { window.__hints.length = 0; });
      await handIn(page, LINK);
      const message = await page.evaluate(() => window.__i18n('deepLink_notOpened'));
      await expect(page.locator(PROGRESS), 'the wait shows').toBeVisible();
      // PTT's silence of 4.5 s ends the wait, and no second one follows it.
      await expect(page.locator('.ListHint')).toHaveText(message, { timeout: 8000 });
      await expect(page.locator(PROGRESS)).toBeHidden();
      // The page slides in again as the message shows.
      await pageRests(page, over);
      await reviewShot(page, `${name}-silent`);
      const back = await sees(page);
      expect({ page: back.page, bar: back.bar }, 'the page is there again').toEqual({ page: opened.page, bar: opened.bar });
      expect((await recordedHints(page)).filter(h => h === message), 'said once').toHaveLength(1);

      await page.evaluate(() => window.__pttAnswers());
      await P.androidBack(page);
      await settled(page);
      const now = await sees(page);
      expect({ page: now.page, bar: now.bar }, 'Back leaves the page').toEqual({ page: below.page, bar: below.bar });
      expect(await jumpMet(page), 'the link opens nothing by itself').toBeUndefined();
      // The same link again, from the page below.
      await handIn(page, LINK);
      await linkOnTop(page);
    });
  }
}

// Results read to their end hold no screen of PTT's: the link starts at once, and the
// page stays when PTT does not answer it.
test('PTT does not answer a link over 投票結果 read to their end: one message, and the page stays', async ({ page }) => {
  const over = PAGES['投票結果'];
  await bootOver(page);
  await logSends(page);
  const list = await sees(page);
  await over.open(page);
  await pageRests(page, over);
  await settled(page);
  const poll = await sees(page);
  await pttSilent(page);
  await page.evaluate(() => { window.__linkLog.length = 0; });
  await page.evaluate(() => { window.__hints.length = 0; });
  await WAYS['a navigation'](page, LINK);
  await expect.poll(async () => (await sends(page)).length).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.__app.aidNavigation.active), { timeout: 15000 }).toBe(false);
  await reviewShot(page, 'whole-polls-silent');
  const now = await sees(page);
  expect({ page: now.page, bar: now.bar }, 'the page stays').toEqual({ page: poll.page, bar: poll.bar });
  // After the hint of the jump under way, one says that it failed.
  const [jumping, ...failed] = await recordedHints(page);
  expect(jumping).toContain('…');
  expect(failed).toEqual([expect.stringMatching(/^AID 跳文失敗：[^（]*（timeout）$/)]);
  await page.evaluate(() => window.__pttAnswers());
  await backsThrough(page, [list]);
});

// The same while PTT is asked for a sheet: with no answer the sheet does not
// come, and neither does the link.
for (const [name, sheet] of Object.entries(SHEETS)) {
  test(`PTT does not answer for ${name} with a link waiting: one message, and the page below works`, async ({ page }) => {
    await bootOver(page, sheet.over);
    const below = await sees(page);
    await logSends(page);
    await pttSilent(page);
    await sheet.open(page);
    await expect.poll(async () => (await sends(page)).length).toBeGreaterThan(0);
    await page.evaluate(() => { window.__hints.length = 0; });
    await WAYS['a navigation'](page, LINK);
    const message = await page.evaluate(key => window.__i18n(key), sheet.over === 'article' ? 'deepLink_heldArticle' : 'deepLink_notOpened');
    await expect(page.locator('.ListHint')).toHaveText(message, { timeout: 8000 });
    const now = await sees(page);
    expect({ page: now.page, bar: now.bar }, 'the page below shows').toEqual({ page: below.page, bar: below.bar });
    await page.evaluate(() => window.__pttAnswers());
    await settled(page);
    expect(await jumpMet(page), 'the link opens nothing by itself').toBeUndefined();
    if (sheet.over === 'article') {
      // The article is held after the failure, and takes a refresh first.
      await WAYS['a navigation'](page, SECOND);
      await expect.poll(async () => (await recordedHints(page)).filter(h => h === message)).toHaveLength(2);
      expect(await jumpMet(page), 'nothing is sent under the held article').toBeUndefined();
      await page.evaluate(() => window.__app.screenRefresh.refresh('pull'));
      await settled(page);
      await expect.poll(() => page.evaluate(() => window.__app.articleHold.held)).toBe(false);
    }
    await WAYS['another tab'](page, SECOND);
    await linkOnTop(page, SECOND_TITLE);
  });
}

// The help has no end of its own for its way out: PTT's silence ends the wait.
// The list the help was asked over stays on screen, and PTT's late answer gives
// it back, the link not opened.
test('PTT answers too late while the help leaves for a link: one message, and the list below works', async ({ page }) => {
  await P.bootPhonePtt(page, WORLD);
  await openFavorite(page, 'Mine');
  await recordHints(page);
  await logSends(page);
  await P.holdFrom(page, { surface: 'help' });
  await fromMore(page, '__help', 'mobileToolbar_help');
  await expect.poll(() => P.heldAnswers(page)).toBeGreaterThan(0);
  await WAYS['a navigation'](page, await phoneLink(page));
  await P.releasePtt(page, { thenHold: true });
  const message = await page.evaluate(() => window.__i18n('deepLink_notOpened'));
  await expect(page.locator('.ListHint')).toHaveText(message, { timeout: 8000 });
  expect(await sees(page)).toMatchObject({ page: 'main', text: expect.stringContaining('Mine topic 5') });
  await P.releasePtt(page);
  await settled(page);
  expect((await recordedHints(page)).filter(h => h === message), 'said once').toHaveLength(1);
  expect(await jumpMet(page), 'the link opens nothing by itself').toBeUndefined();
  await P.tapAt(page, P.cardWith(page, 'Mine topic 30'));
  await linkOnTop(page, 'Mine topic 30');
});

// The reader sees the message that PTT is slow. It shows only until PTT's answer, half
// a second at 2 s for each, so it is watched for from before the link is handed in.
const watchSlowHint = page => page.evaluate(() => {
  const slow = window.__i18n('ptt_slow');
  window.__slowSeen = false;
  const watch = new MutationObserver(() => {
    const el = document.querySelector('.ListHint');
    if (el?.style.opacity !== '1' || el.textContent !== slow) return;
    window.__slowSeen = true;
    watch.disconnect();
  });
  watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
});
const slowHint = page => expect.poll(() => page.evaluate(() => window.__slowSeen), { message: 'told that PTT is slow', timeout: 15000 }).toBe(true);
// That a link was not opened.
const saidNotOpened = async page => {
  const message = await page.evaluate(() => window.__i18n('deepLink_notOpened'));
  return (await recordedHints(page)).filter(hint => hint === message);
};

// This PTT clears the screen for a Ctrl-L with its own answer to it, not with
// whatever it sends next (helpers/owed_redraws.js).
const pttClearsItself = (page, on = true) => page.evaluate(on => { window.__pttPaysRedraws = on; }, on);

// A PTT that answers slowly is waited for: the reader is told that it is slow,
// and the link opens however long all its answers take.
for (const ms of [2000, 4000]) {
  for (const name of ['投票結果', '查詢作者', '動畫']) {
    test(`a link over ${name} opens its article while PTT takes ${ms / 1000} s for each answer`, async ({ page }) => {
      test.setTimeout(180000);
      const over = PAGES[name];
      await bootOver(page, over.over);
      const below = [await sees(page)];
      if (over.over === 'article') below.push('Beta topic');
      await over.open(page);
      await pageRests(page, over);
      if (over.stacks) below.unshift(await sees(page));
      await logSends(page);
      const setDelay = ms => page.evaluate(ms => { window.__shortcutServer.state.replyDelayMs = ms; }, ms);
      await pttClearsItself(page);
      await setDelay(ms);
      await watchSlowHint(page);
      await WAYS['a navigation'](page, LINK);
      await slowHint(page);
      await linkOnTop(page, TITLE, 90000);
      await setDelay(90);
      await settled(page);
      expect(await jumpMet(page), 'the screen the jump\'s first key met').not.toMatch(PAGE_SCREENS);
      expect(await saidNotOpened(page), 'no message that it did not open').toEqual([]);
      await backsThrough(page, below);
    });
  }

  test(`a link over 操作說明 opens its article while PTT takes ${ms / 1000} s for each answer`, async ({ page }) => {
    test.setTimeout(180000);
    await P.bootPhonePtt(page, WORLD);
    await openFavorite(page, 'Mine');
    await recordHints(page);
    await logSends(page);
    const link = await phoneLink(page);
    const setLatency = ms => page.evaluate(ms => window.__phonePtt.setLatency(ms), ms);
    await setLatency(ms);
    await fromMore(page, '__help', 'mobileToolbar_help');
    await expect.poll(() => page.evaluate(() => window.__phonePtt.state.surface)).toBe('help');
    await watchSlowHint(page);
    await WAYS['a navigation'](page, link);
    await slowHint(page);
    await linkOnTop(page, PHONE_TITLE, 90000);
    await setLatency(30);
    await settled(page);
    expect(await jumpMet(page), 'the screen the jump\'s first key met').not.toMatch(PAGE_SCREENS);
    expect(await saidNotOpened(page), 'no message that it did not open').toEqual([]);
    await backsThrough(page, ['Mine topic']);
  });
}

// PTT sends something every second and never answers what it was sent.
const pttChatters = async page => {
  const phone = await page.evaluate(() => !!window.__phonePtt);
  await pttSilent(page);
  await pttClearsItself(page);
  await page.evaluate(phone => {
    const timer = setInterval(() => window.__app.onData('\x1b[m'), 1000);
    const answers = window.__pttAnswers;
    window.__pttAnswers = () => {
      clearInterval(timer);
      window.__pttPaysRedraws = phone;
      answers();
    };
  }, phone);
};

// A PTT that keeps sending something else is not silent, but the wait for its
// answer ends all the same, once, and what is said then stays true.
for (const name of ['查詢作者', '看板資訊']) {
  test(`PTT keeps sending something else and never answers over ${name}: one message, and the link opens nothing later`, async ({ page }) => {
    test.setTimeout(120000);
    const over = PAGES[name] || SHEETS[name];
    await bootOver(page, over.over);
    if (PAGES[name]) {
      await over.open(page);
      await pageRests(page, over);
    }
    await logSends(page);
    await pttChatters(page);
    if (SHEETS[name]) {
      await over.open(page);
      await expect.poll(async () => (await sends(page)).length).toBeGreaterThan(0);
    }
    await page.evaluate(() => { window.__hints.length = 0; });
    await WAYS['a navigation'](page, LINK);
    await expect.poll(async () => (await saidNotOpened(page)).length, { timeout: 45000 }).toBe(1);
    await expect(page.locator(PROGRESS)).toBeHidden();
    await page.evaluate(() => window.__pttAnswers());
    await settled(page);
    expect(await jumpMet(page), 'the link opens nothing by itself').toBeUndefined();
    expect(await saidNotOpened(page), 'said once').toHaveLength(1);
  });
}

test('PTT keeps sending something else and never lets go of its help: one message, and the link opens nothing later', async ({ page }) => {
  test.setTimeout(120000);
  await P.bootPhonePtt(page, WORLD);
  await openFavorite(page, 'Mine');
  await recordHints(page);
  await logSends(page);
  const link = await phoneLink(page);
  await P.holdFrom(page, { surface: 'help' });
  await fromMore(page, '__help', 'mobileToolbar_help');
  await expect.poll(() => P.heldAnswers(page)).toBeGreaterThan(0);
  await WAYS['a navigation'](page, link);
  await pttChatters(page);
  await P.releasePtt(page);
  await expect.poll(async () => (await saidNotOpened(page)).length, { timeout: 45000 }).toBe(1);
  await page.evaluate(() => window.__pttAnswers());
  await settled(page);
  expect(await jumpMet(page), 'the link opens nothing by itself').toBeUndefined();
  expect(await saidNotOpened(page), 'said once').toHaveLength(1);
});

// Back while the page leaves for the link: the reader's last action wins, and
// the link is given up. The next Back is the page's below.
test('Back while a page leaves for a link gives the link up', async ({ page }) => {
  const over = PAGES['投票結果'];
  await bootOver(page);
  const list = await sees(page);
  await openHalfRead(page);
  await pageRests(page, over);
  const poll = await sees(page);
  await logSends(page);
  await hold(page);
  await page.evaluate(() => { window.__hints.length = 0; });
  await WAYS['a navigation'](page, LINK);
  await expect(page.locator(PROGRESS), 'the wait shows').toBeVisible();
  await P.androidBack(page);
  await expect(page.locator(PROGRESS), 'nothing waits any more').toBeHidden();
  await release(page);
  await settled(page);
  expect(await jumpMet(page), 'the link opens nothing').toBeUndefined();
  expect(await recordedHints(page), 'the reader gave it up: nothing to say').toEqual([]);
  const now = await sees(page);
  expect({ page: now.page, bar: now.bar }, 'the page the link was given on stays').toEqual({ page: poll.page, bar: poll.bar });
  await backsThrough(page, [list]);
});

// A second link while the page is still leaving for the first one.
test('a second link while the page leaves replaces the first', async ({ page }) => {
  const over = PAGES['投票結果'];
  await bootOver(page);
  const list = await sees(page);
  await openHalfRead(page);
  await pageRests(page, over);
  const poll = await sees(page);
  await logSends(page);
  await hold(page);
  await WAYS['a navigation'](page, LINK);
  await expect.poll(async () => (await sends(page)).length).toBeGreaterThan(0);
  await WAYS['a navigation'](page, SECOND);
  await expect(page.locator(PROGRESS), 'the wait shows').toBeVisible();
  await release(page);
  await linkOnTop(page, SECOND_TITLE);
  await settled(page);
  expect((await sends(page)).filter(s => s.keys.includes(LINK.aid)), 'the first link is not asked for').toEqual([]);
  expect((await recordedHints(page)).join(), 'nothing about logging in').not.toContain('登入');
  await backsThrough(page, [poll, list]);
});
