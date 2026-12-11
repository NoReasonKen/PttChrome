// Posting from the article list on the phone, and where the list is when PTT
// hands it back (#366): the list's background reading moves PTT's cursor away
// from the reader's selection, so the post parks it on the selection first.
// The list shows deleted and blacklisted articles, and neither opens.
//
// PTT here is a small stateful board (this file's fake): jump `N⏎`, PgUp/PgDn,
// Home/End, a redraw on every send, and a per-session cursor memory for a board
// left and entered again (getkeep). The compose screens are the upstream scenes
// (helpers/compose_scene.js), except that the frame that ends the probe and the
// post is the board's list at PTT's own cursor, as PTT draws it.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { reviewShot } = require('../helpers/shots');
const { touchDrag, nextFrames } = require('../helpers/real_input');
const { waitScrollStable, installPaintedFrameProbe } = require('../helpers/layout');
const { scene, stepsOf, keysOf, label, byKey, arm, fake, allAnswered, quiet, listActive, boot, guardHits } =
  require('../helpers/compose_scene');

const postFx = scene('compose_flow_post');
const abortFx = scene('compose_flow_abort');

// The fake board: `total` articles; `deleted` is [from, to] of a run of deleted
// rows (author "-", as pttbbs paints them); `cursor` is where PTT's cursor
// stands when the list first appears. Article n is by `user<n>`, titled
// `[測試] article <n>`.
async function installBoard(page, { total, deleted, cursor, pinned = 0 }) {
  await page.evaluate(({ total, deleted, cursor, pinned }) => {
    const app = window.__app;
    const encode = (text) => [...text].map((ch) => {
      const c = ch.charCodeAt(0);
      return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
    }).join('');
    const width = (s) => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
    const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));
    const ROWS = app.buf.rows;
    const PAGE = ROWS - 4;
    // Pinned rows (置底) follow the last number and are cursor positions too.
    const last = total + pinned;
    const isDeleted = (n) => !!deleted && n >= deleted[0] && n <= deleted[1];
    const state = { cursor, top: Math.max(1, Math.min(cursor, last - PAGE + 1)), steps: [], at: 0, armed: false, matched: [], other: [], otherKinds: [], surface: 'list' };
    const rowText = (n) => {
      const mark = n === state.cursor ? '>' : ' ';
      const num = String(n).padStart(6);
      const date = ' 11/27';
      if (n > total) return mark + '   ★  !  ' + ' 7/23'.padStart(5) + ' ' + 'boss'.padEnd(13) + '□ [公告] pinned ' + (n - total);
      if (isDeleted(n)) return mark + num + '    ' + date.trim().padStart(5) + ' ' + '-'.padEnd(13) + '□ (本文已被刪除)';
      return mark + num + '    ' + date.trim().padStart(5) + ' ' + ('user' + n).padEnd(13) + '□ [測試] article ' + n;
    };
    const listFrame = () => {
      const rows = [];
      rows[0] = ['【板主:boss】' + ' '.repeat(30) + '看板《Test》', true];
      rows[1] = ['[→]閱讀 [z]精華區 [Tab]文摘 [s]選擇看板 [b]進板 [i]看板設定 [^X]轉錄 [/]搜尋'];
      rows[2] = [pad('   編號    日 期 作  者       文  章  標  題', 80), true];
      for (let i = 0; i < PAGE; ++i) {
        const n = state.top + i;
        if (n <= last) rows[3 + i] = [rowText(n)];
      }
      rows[ROWS - 1] = [pad(' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明', 80), true];
      let data = '\x1b[H\x1b[2J';
      rows.forEach((r, i) => {
        if (!r) return;
        data += '\x1b[' + (i + 1) + ';1H' + (r[1] ? '\x1b[7m' : '') + encode(r[0]) + '\x1b[0m';
      });
      return data + '\x1b[' + (3 + state.cursor - state.top + 1) + ';1H';
    };
    const clampTop = () => { state.top = Math.max(1, Math.min(state.top, last)); };
    const apply = (token) => {
      if (/^\d+\r$/.test(token)) {
        state.cursor = Math.min(Math.max(1, parseInt(token, 10)), total);
        state.top = state.cursor;
      } else if (token === '\x1b[5~') {
        state.top = Math.max(1, state.top - PAGE);
        state.cursor = state.top;
      } else if (token === '\x1b[6~') {
        state.top = Math.min(last, state.top + PAGE);
        state.cursor = state.top;
      } else if (token === '\x1b[1~') {
        state.cursor = 1;
        state.top = 1;
      } else if (token === '\x1b[4~') {
        state.cursor = last;
        state.top = Math.max(1, last - PAGE + 1);
      } else if (token === '\x1b[A') {
        state.cursor = Math.max(1, state.cursor - 1);
        if (state.cursor < state.top) state.top = state.cursor;
      } else if (token === '\x1b[B') {
        state.cursor = Math.min(last, state.cursor + 1);
        if (state.cursor >= state.top + PAGE) state.top = state.cursor - PAGE + 1;
      }
      clampTop();
    };
    const TOKEN = /\x1b\[[0-9;]*[A-Za-z~]|\d+\r|[\s\S]/g;
    const feed = (data) => setTimeout(() => app.onData(data), 10);
    window.__board = { state, listFrame };
    window.__fakePtt = state;
    window.__stubWSSent = (s) => {
      if (s.charCodeAt(0) === 0xff) return;
      const next = state.steps[state.at];
      if (state.armed && next && s === next.keys) {
        state.at++;
        state.matched.push(s);
        // The frame that ends a flow is the list at PTT's own cursor.
        state.surface = next.list ? 'list' : 'compose';
        state.screen = next.screen;
        feed(next.list ? listFrame() : next.screen);
        return;
      }
      state.other.push(s);
      // The command that is sending: lets a test tell the list's own
      // background reading (kind prefetch*) from what the reader caused.
      state.otherKinds.push((app.commandQueue && app.commandQueue.inFlightKind) || null);
      if (state.surface === 'list') for (const t of s.match(TOKEN) || []) if (t !== '\f') apply(t);
      // On a compose screen any other send redraws that screen.
      feed(state.surface === 'list' ? listFrame() : state.screen);
    };
    app.onData(listFrame());
  }, { total, deleted, cursor, pinned });
}

const selectedNum = (page) => page.evaluate(() => window.__app.listSession._selectedNum);
const ptt$ = (page) => page.evaluate(() => ({ cursor: window.__board.state.cursor, top: window.__board.state.top }));
const listRows = (page) => page.evaluate(() => window.__app.listSession._sequence().length);
const topNum = (page) => page.evaluate(() => window.__app.listSession.readingPosition().topNum);
const sentSoFar = (page) => page.evaluate(() => window.__fakePtt.other.length);
const sentSince = (page, n) => page.evaluate((from) => window.__fakePtt.other.slice(from), n);
// What was sent since `n`, without the list's own background reading: the
// prefetch commands (anchor jump, PgUp/PgDn) that a view near the buffer's
// edge starts. Told apart by the command's kind, not by the key's shape.
const keysSince = (page, n) =>
  page.evaluate((from) => {
    const { other, otherKinds } = window.__fakePtt;
    return other.filter((_, i) => i >= from && !/^prefetch/.test(otherKinds[i] || ''));
  }, n);
// The card the list draws for article `num` (its number column).
const card = (page, num) =>
  page.locator('#mainContainer .listCard').filter({ has: page.locator('.listCardNum', { hasText: new RegExp('^' + num + '$') }) });

// From now on, every frame the list is painted in: the card at the top of its
// viewport (its number) and how far that card's top is from the viewport's
// top, also under the post page's dimmed progress box. A frame without the
// list (PTT's own screen) is recorded as null. Measured after the frame's
// layout, as it is painted (helpers/layout.js#installPaintedFrameProbe).
async function sampleListFrames(page) {
  await installPaintedFrameProbe(page);
  await page.evaluate(() => {
    const frames = [];
    window.__listFrames = frames;
    const sample = () => {
      if (window.__listFrames !== frames) return window.__paintedFrame.remove(sample);
      const view = document.querySelector('#mainContainer .listBodyView');
      let shown = null;
      if (view && view.isConnected) {
        const r = view.getBoundingClientRect();
        const top = [...view.querySelectorAll('.listCard')].find((c) => c.getBoundingClientRect().bottom > r.top + 1);
        if (r.height > 0 && top)
          shown = {
            num: top.querySelector('.listCardNum')?.textContent.trim(),
            offset: Math.round(top.getBoundingClientRect().top - r.top)
          };
      }
      frames.push(shown);
    };
    window.__paintedFrame.add(sample);
  });
}
const listFrames = (page) =>
  page.evaluate(() => {
    const frames = window.__listFrames;
    window.__listFrames = null;
    return frames;
  });
// The frames the list was shown in, consecutive repeats folded.
const shownFrames = (frames) =>
  frames.filter(Boolean).filter((f, i, a) => i === 0 || f.num !== a[i - 1].num || f.offset !== a[i - 1].offset);

// The reader opens the post page, writes, picks the category and sends.
async function post(page) {
  const probe = stepsOf(abortFx, 'list', 'post-left').map((s, i, a) => ({ ...s, list: i === a.length - 1 }));
  const send = stepsOf(postFx, 'list', 'list-after').map((s, i, a) => ({ ...s, list: i === a.length - 1 }));
  await arm(page, probe);
  await byKey(page, '__post').tap();
  await allAnswered(page);
  await page.locator('input[name="composeTitle"]').fill('Hello');
  await page.locator('textarea[name="composeText"]').fill('line one\nline two');
  await page.getByRole('button', { name: await label(page, 'composePage_send') }).tap();
  await page.getByRole('combobox', { name: await label(page, 'composePage_category') }).tap();
  await page.getByRole('option', { name: '1. 問題' }).tap();
  await arm(page, send);
  await page.getByRole('button', { name: await label(page, 'composePage_sendConfirm') }).tap();
  await allAnswered(page);
  return keysOf(send);
}

test.describe('the list after a post (offline)', () => {
  test('the selection and the viewport stay where they were when PTT hands the list back', async ({ page }) => {
    await boot(page);
    // Every article is readable; PTT's cursor starts on the newest one.
    await installBoard(page, { total: 200, deleted: null, cursor: 200 });
    await listActive(page);
    await quiet(page);
    await expect.poll(() => selectedNum(page)).toBe(200);
    const top = await topNum(page);
    // The list's background reading moved PTT's cursor up the board.
    const drift = await ptt$(page);
    expect(drift.cursor).toBeLessThan(200);

    await post(page);
    await listActive(page);
    await quiet(page);
    expect(await guardHits(page)).toBe(0);
    // The reader's row, not wherever the reading left PTT's cursor.
    expect(await selectedNum(page)).toBe(200);
    expect(await topNum(page)).toBe(top);
    await reviewShot(page, 'list-after-post');
  });

  // The owner's phone (#366): on a busy board scrolled up, an article
  // selected mid-screen, the list came back where it was after a post, but
  // moved by about half a row and back on the way. The list is rebuilt from
  // PTT's page twice: when the post page opens (PTT is asked first, and the
  // reader may cancel there) and when the post is sent.
  for (const outcome of ['sent', 'cancelled']) {
    test(`a list scrolled mid-board comes back in its first frame where the reader left it (post ${outcome})`, async ({ page }) => {
      await boot(page);
      await installBoard(page, { total: 200, deleted: null, cursor: 200 });
      await listActive(page);
      await quiet(page);
      // The reader scrolls up by a few rows and a part of one, then moves
      // the selection up into view, where the list centres it.
      const view = page.locator('#mainContainer .listBodyView');
      const box = await view.boundingBox();
      const x = box.x + 40;
      await touchDrag(page, { x, y: box.y + 60 }, { x, y: box.y + 60 + 150 }, 12);
      await waitScrollStable(page, '#mainContainer .listBodyView');
      for (let i = 0; i < 4; ++i) await page.keyboard.press('ArrowUp');
      await waitScrollStable(page, '#mainContainer .listBodyView');
      await listActive(page);
      await quiet(page);
      const mid = await selectedNum(page);
      expect(mid).toBeLessThan(200);
      await sampleListFrames(page);
      await nextFrames(page);
      const before = (await page.evaluate(() => window.__listFrames.slice(-1)))[0];
      expect(before).not.toBeNull();
      expect(before.offset).not.toBe(0);

      if (outcome === 'sent') await post(page);
      else {
        const probe = stepsOf(abortFx, 'list', 'post-left').map((s, i, a) => ({ ...s, list: i === a.length - 1 }));
        await arm(page, probe);
        await byKey(page, '__post').tap();
        await allAnswered(page);
        await page.locator('textarea[name="composeText"]').fill('not sent');
        await page.getByRole('button', { name: await label(page, 'composePage_cancel') }).first().tap();
        await page.getByRole('button', { name: await label(page, 'composePage_keepDraft') }).tap();
      }
      await listActive(page);
      await quiet(page);
      // The reader's place is restored, and a frame shows it.
      await page.waitForFunction(() => !window.__app.listSession._pendingViewport);
      await nextFrames(page);
      const frames = await listFrames(page);
      expect(await guardHits(page)).toBe(0);
      expect(await selectedNum(page)).toBe(mid);
      // Every frame the list is drawn in is the one the reader left: no
      // frame at another row or offset first.
      expect(shownFrames(frames)).toEqual([before]);
    });
  }

  test('a post sent while PTT\'s cursor stands in a run of deleted articles returns to a list that shows them', async ({ page }) => {
    await boot(page);
    // Articles 11..170 are deleted; the newest 30, the first 10 and three
    // pinned rows below are readable. The reader is on the last (pinned) row.
    await installBoard(page, { total: 200, pinned: 3, deleted: [11, 170], cursor: 203 });
    await listActive(page);
    await quiet(page);
    expect(await listRows(page)).toBeGreaterThan(0);
    // The list's background reading moved PTT's cursor into the deleted run.
    const drift = await ptt$(page);
    expect(drift.cursor).toBeGreaterThanOrEqual(11);
    expect(drift.cursor).toBeLessThanOrEqual(170);

    await post(page);
    await listActive(page);
    await quiet(page);
    expect(await guardHits(page)).toBe(0);
    expect(await listRows(page)).toBeGreaterThan(0);
  });

  test('a board entered with PTT\'s cursor inside a run of deleted articles shows them, and they do not open', async ({ page }) => {
    await boot(page);
    // PTT remembers the cursor of a board it showed before (getkeep).
    await installBoard(page, { total: 200, deleted: [11, 170], cursor: 121 });
    await listActive(page);
    await quiet(page);
    expect(await guardHits(page)).toBe(0);
    expect(await selectedNum(page)).toBe(121);
    await expect(card(page, 121)).toContainText('本文已被刪除');
    await reviewShot(page, 'list-deleted-run');

    // Enter on a deleted article sends nothing and the list stays.
    let from = await sentSoFar(page);
    await page.keyboard.press('Enter');
    await quiet(page);
    expect(await keysSince(page, from)).toEqual([]);
    expect(await page.evaluate(() => window.__app.listSession.state)).toBe('active');

    // The keys still move the selection through the deleted rows.
    await page.keyboard.press('ArrowUp');
    expect(await selectedNum(page)).toBe(120);

    // A tap selects it and opens nothing.
    from = await sentSoFar(page);
    await card(page, 122).locator('.listCardBody').tap();
    await quiet(page);
    expect(await selectedNum(page)).toBe(122);
    expect(await keysSince(page, from)).toEqual([]);

    // Back leaves the board from the selection.
    from = await sentSoFar(page);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await sentSince(page, from)).includes('\x1b[D')).toBe(true);
  });

  test('a blacklisted article shows the blacklist notice in the list and does not open', async ({ page }) => {
    await boot(page);
    // Applying the prefs repaints the blank screen before any board (as boot's
    // own prefs do), so the guard looks away until that paint has landed.
    await page.evaluate(() => { window.__nativeGridGuard.loggedIn = false; });
    await ptt.applyPrefs(page, { blacklist: 'user198', titleBlacklist: 'article 195' });
    await quiet(page);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(() => { window.__nativeGridGuard.loggedIn = true; window.__nativeGridGuard.reset(); });
    await installBoard(page, { total: 200, deleted: [196, 196], cursor: 200 });
    await listActive(page);
    await quiet(page);
    expect(await guardHits(page)).toBe(0);
    // Both blacklists, drawn as a deleted article is, the author or keyword last.
    await expect(card(page, 198)).toContainText('(本文已被黑名單) [user198]');
    await expect(card(page, 198)).not.toContainText('article 198');
    await expect(card(page, 195)).toContainText('(本文已被黑名單) [article 195]');
    await expect(card(page, 196)).toContainText('本文已被刪除');
    await expect(card(page, 197)).toContainText('article 197');
    await reviewShot(page, 'list-blacklisted-and-deleted');

    const from = await sentSoFar(page);
    await card(page, 198).locator('.listCardBody').tap();
    await quiet(page);
    expect(await selectedNum(page)).toBe(198);
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight');
    await quiet(page);
    expect(await keysSince(page, from)).toEqual([]);
    expect(await page.evaluate(() => window.__app.listSession.state)).toBe('active');
  });
});
