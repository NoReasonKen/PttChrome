// A strong pull flings: the next article opens at its top (docs/next-article.md,
// "A strong pull's fling stops while the next article opens").
// Only the `offline-mobile` project (Pixel 7 emulation, hasTouch). The fling is
// real: CDP Input.dispatchTouchEvent with the touches' own timestamps lifts
// the finger while it still moves, and Chromium's gesture detector flings.
// (Input.synthesizeScrollGesture with a touch source, preventFling false,
// does not: in headless Chromium it delivers touchstart and touchend only,
// with no touchmove, no scroll and no fling.)
const { test, expect } = require("@playwright/test");
const ptt = require("../helpers/ptt");
const { bootOffline, waitScreenSettled } = require("../helpers/replay");
const {
  startCapture,
  peekCapture,
  takeCapture,
} = require("../helpers/capture");
const { cdp, nextFrames, touchDrag } = require("../helpers/real_input");
const { readingRect, waitRectStable } = require("../helpers/layout");

async function feed(page, map, cursor, col) {
  await page.evaluate(
    ({ map, cursor, col }) => {
      const u2b = (str) =>
        [...str]
          .map((ch) => {
            const c = ch.charCodeAt(0);
            if (c < 0x80) return ch;
            return (
              String.fromCharCode(window.lib.u2bArray[2 * c]) +
              String.fromCharCode(window.lib.u2bArray[2 * c + 1])
            );
          })
          .join("");
      let d = "\x1b[2J";
      for (const k of Object.keys(map)) {
        const v = map[k];
        d +=
          "\x1b[" +
          (Number(k) + 1) +
          ";1H" +
          (v.rev ? "\x1b[7m" + u2b(v.text) + "\x1b[0m" : u2b(v));
      }
      window.__app.onData(d + "\x1b[" + (cursor + 1) + ";" + (col || 1) + "H");
    },
    { map, cursor, col },
  );
}

const POSTS = [101, 102, 103, 104, 105].map((num, i) => ({
  num,
  author: "user" + i,
  title: "[閒聊] 手機第 " + num + " 篇",
}));

async function drawList(page, cursorIndex) {
  const list = {
    0: { rev: true, text: "【板主：test】看板《Test》".padEnd(80) },
    1: "[←]離開 [→]閱讀 [^P]發表文章 [b]備忘錄",
    2: {
      rev: true,
      text: "  編號    日 期 作  者       文  章  標  題".padEnd(70),
    },
    23: " 文章選讀  (y)回應(X)推文(^X)轉錄 ",
  };
  POSTS.forEach(
    (p, i) =>
      (list[3 + i] =
        String(p.num).padStart(7) +
        "    " +
        " 9/01 " +
        p.author.padEnd(13) +
        "□ " +
        p.title),
  );
  await feed(page, list, 3 + cursorIndex);
  await waitScreenSettled(page, { 2: "編號", 23: "文章選讀" });
}

// A one-page article (100%: easy reading reaches its end) whose body fills the
// page with lines long enough to wrap: several screens tall on the phone.
async function drawLongArticle(page, p) {
  const map = {
    0: "作者  " + p.author + " (暱稱) 看板 Test",
    1: "標題  " + p.title,
    2: "時間  Mon Sep  1 12:00:00 2025",
    23: "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ",
  };
  for (let r = 4; r < 23; r++) {
    let line = p.num + " 內文第 " + (r - 3) + " 行";
    const width = (str) =>
      [...str].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
    while (width(line) + 2 <= 78) line += "長";
    map[r] = line;
  }
  await feed(page, map, 23, 80);
  await waitScreenSettled(page, { 0: "作者", 23: "瀏覽" });
}

const card = (page) => page.locator("#nextArticleCard");

// Every scroll of `.main`, and the touchend, from now on with their time.
async function recordScrolls(page) {
  await page.evaluate(() => {
    window.__flingLog = [];
    const m = document.querySelector(".main");
    const log = (type) => () =>
      window.__flingLog.push({ type, t: performance.now(), top: m.scrollTop });
    m.addEventListener("scroll", log("scroll"), { passive: true });
    document.addEventListener("touchend", log("touchend"), {
      passive: true,
      capture: true,
    });
  });
}

const flingLog = (page) => page.evaluate(() => window.__flingLog);

// A real touch fling: the finger moves `distance` px up from `at` at `speed`
// px/s and lifts while still moving. The events carry their own timestamps
// (8ms apart, a phone's touch rate), so Chromium's velocity tracker sees the
// speed whatever the driver's latency, and its gesture detector flings.
async function fling(page, at, distance, speed) {
  const s = await cdp(page);
  const dt = 0.008;
  const n = Math.max(3, Math.round(distance / (speed * dt)));
  const ts = Date.now() / 1000;
  const point = (i) => [{ id: 0, x: at.x, y: at.y - (distance * i) / n }];
  await s.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    timestamp: ts,
    touchPoints: point(0),
  });
  for (let i = 1; i <= n; i++)
    await s.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      timestamp: ts + i * dt,
      touchPoints: point(i),
    });
  await s.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    timestamp: ts + (n + 1) * dt,
    touchPoints: [],
  });
}

async function setup(page) {
  await bootOffline(page, ptt);
  await drawList(page, 1);
  await drawLongArticle(page, POSTS[1]);
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(POSTS[2].title);
  const scrollable = await page.evaluate(() => {
    const m = document.querySelector(".main");
    return m.scrollHeight - m.clientHeight;
  });
  expect(scrollable).toBeGreaterThan(200);
  const box = await waitRectStable(page, ".main");
  const reading = await readingRect(page);
  return {
    x: box.left + box.width / 2,
    bottom: reading.top + reading.height - 20,
    top: reading.top + 20,
  };
}

async function scrollToEnd(page) {
  await page.evaluate(() => {
    const m = document.querySelector(".main");
    m.scrollTop = m.scrollHeight;
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const m = document.querySelector(".main");
        return m.scrollTop + m.clientHeight >= m.scrollHeight - 1;
      }),
    )
    .toBe(true);
}

// PTT answers the open's keys: the board jump lands on the list, the jump to
// the row's number lands on it, and Enter opens the next (long) article.
// `delay`: ms PTT takes to answer each step (a phone's round trip).
async function serveOpen(page, delay) {
  // sleep-ok: PTT's answer latency is the scenario (a phone's round trip).
  const roundTrip = () => page.waitForTimeout(delay);
  await expect.poll(() => peekCapture(page)).toContain("sTest\r");
  await takeCapture(page);
  await roundTrip();
  await drawList(page, 1);
  await expect.poll(() => peekCapture(page)).toContain(POSTS[2].num + "\r");
  await takeCapture(page);
  await roundTrip();
  await drawList(page, 2);
  await expect.poll(() => peekCapture(page)).toContain("\r");
  await roundTrip();
  await drawLongArticle(page, POSTS[2]);
}

// What Android does with the pull's fling, as a phone recording showed it:
// the fling outlives a `.main` that cannot scroll (no scroll while it was
// locked, at its bottom or overflow hidden), and once `.main` scrolls again
// the rest of it carries the new article down from its top, decelerating,
// until a touch ends it. Desktop Chromium ends the fling at the first delta
// the locked scroller does not take, so the real CDP fling below cannot show
// this; the model drives `.main` the way the phone's compositor did. Like
// Android it decays by elapsed time, not by frame (Chromium's scroller.cc,
// a port of OverScroller's spline): about 0.75s at 1500 px/s, 1.25s at 3000,
// 2.1s at 6000. Frame counting would stretch the fling whenever the CPU
// load drops frames, past the hold the app lifts 2.5s after the release.
// `pxPerSecond`: its speed when the finger lifts. The model drives `.main`
// and measures nothing; `window.__modelFling.alive` tells when it has run
// out (modelFlingSpent). `durationMs` replaces Android's duration for the
// velocity (same distance and spline shape): for a test that needs the
// fling still alive whenever the open ends, under any load. Such a test ends
// the fling itself (endModelFling).
async function androidFling(page, pxPerSecond, { durationMs: forced } = {}) {
  await page.evaluate(([v0, forced]) => {
    // Android's fling constants, in CSS px.
    const DECEL = Math.log(0.78) / Math.log(0.9);
    const INFLEXION = 0.35;
    const FRICTION_COEFF =
      0.015 * (9.80665 * 39.37 * 160 * 0.84);
    const l = Math.log((INFLEXION * v0) / FRICTION_COEFF);
    const durationMs = forced ?? 1000 * Math.exp(l / (DECEL - 1));
    const distance = FRICTION_COEFF * Math.exp((DECEL / (DECEL - 1)) * l);

    // Android's SPLINE_POSITION table: the fraction of the distance covered
    // at each 1/NB_SAMPLES of the duration.
    const NB_SAMPLES = 100;
    const START_TENSION = 0.5;
    const END_TENSION = 1.0;
    const P1 = START_TENSION * INFLEXION;
    const P2 = 1.0 - END_TENSION * (1.0 - INFLEXION);
    const SPLINE = [];
    let xMin = 0;
    for (let i = 0; i < NB_SAMPLES; i++) {
      const alpha = i / NB_SAMPLES;
      let xMax = 1;
      let x;
      let coef;
      for (;;) {
        x = xMin + (xMax - xMin) / 2;
        coef = 3 * x * (1 - x);
        const tx = coef * ((1 - x) * P1 + x * P2) + x * x * x;
        if (Math.abs(tx - alpha) < 1e-5) break;
        if (tx > alpha) xMax = x;
        else xMin = x;
      }
      SPLINE[i] = coef * ((1 - x) * START_TENSION + x) + x * x * x;
    }
    SPLINE[NB_SAMPLES] = 1.0;
    // As OverScroller.computeScrollOffset: linear between two samples.
    const spline = (t) => {
      const i = Math.floor(t * NB_SAMPLES);
      const d = t * NB_SAMPLES - i;
      return SPLINE[i] + d * (SPLINE[i + 1] - SPLINE[i]);
    };

    const m = document.querySelector(".main");
    const fl = (window.__modelFling = { alive: false });
    document.addEventListener("touchstart", () => (fl.alive = false), {
      capture: true,
      passive: true,
    });
    const onEnd = () => {
      document.removeEventListener("touchend", onEnd, true);
      const start = performance.now();
      let prevPos = 0;
      fl.alive = true;
      const step = () => {
        if (!fl.alive) return;
        const elapsed = performance.now() - start;
        // Over: no scroll for a frame delayed past the end (the spline's
        // tail velocity is about 0, so nothing is lost), which must not
        // land after the app's hold lifts.
        if (elapsed >= durationMs) {
          fl.alive = false;
          return;
        }
        const pos = distance * spline(elapsed / durationMs);
        // A locked `.main` loses the delta, as on the phone.
        if (getComputedStyle(m).overflowY !== "hidden") m.scrollBy(0, pos - prevPos);
        prevPos = pos;
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    document.addEventListener("touchend", onEnd, true);
  }, [pxPerSecond, forced]);
}

// Read to the end, fling up past the threshold from the article above the
// card (a touch on the card is a tap on it), PTT answers. Returns once the
// veil starts to leave over the new article, painted at its top.
async function flingOpen(page, at, speed, delay) {
  await scrollToEnd(page);
  await startCapture(page);
  const cardBox = await waitRectStable(page, "#nextArticleCard");
  const y = Math.min(at.bottom, cardBox.top - 10);
  await fling(page, { x: at.x, y }, y - at.top, speed);
  await serveOpen(page, delay);
  await page.waitForFunction(
    () => {
      const v = document.getElementById("nextArticleVeil");
      return !v || v.hidden || v.hasAttribute("data-leaving");
    },
    null,
    { polling: "raf" },
  );
  await expect(page.locator("#mainContainer")).toContainText(
    POSTS[2].num + " 內文第 1 行",
  );
}

// The reader's own swipe: the finger moves `distance` px up from `from` in
// about 300ms and stays still before it lifts, so nothing flings on. The
// events go out in real time, a phone's 8ms apart.
async function swipe(page, from, distance) {
  const s = await cdp(page);
  const dt = 0.008;
  const n = 38;
  const ts = Date.now() / 1000;
  const point = (i) => [
    { id: 0, x: from.x, y: from.y - (distance * Math.min(i, n)) / n },
  ];
  await s.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    timestamp: ts,
    touchPoints: point(0),
  });
  for (let i = 1; i <= n + 15; i++) {
    // sleep-ok: the touches' rhythm, a phone's 8ms apart in real time.
    await new Promise((r) => setTimeout(r, dt * 1000));
    await s.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      timestamp: ts + i * dt,
      touchPoints: point(i),
    });
  }
  await s.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    timestamp: ts + (n + 16) * dt,
    touchPoints: [],
  });
}

const mainTop = (page) =>
  page.evaluate(() => document.querySelector(".main").scrollTop);
// The Android model's fling has run out (androidFling).
async function modelFlingSpent(page) {
  await page.waitForFunction(() => !window.__modelFling.alive, null, {
    timeout: 5000,
  });
}

// Ends the model's fling (a touch does the same), and returns once the app
// has seen its last scroll. The fling's last frame may have carried `.main`
// down just before the end; that scroll's event, the cue the app's watch
// answers, is dispatched only at the next frame. Until then scrollTop shows
// the fling's step and the watch has not put the article back yet.
async function endModelFling(page) {
  await page.evaluate(() => (window.__modelFling.alive = false));
  await nextFrames(page);
}

const mainLocked = (page) =>
  page.evaluate(() =>
    document.querySelector(".main").classList.contains("nextArticleStill"),
  );

// The scrolls after the new article first showed at its top.
async function scrollsAfterLanding(page) {
  const log = await flingLog(page);
  const end = log.findIndex((e) => e.type === "touchend");
  const landed = log.findIndex(
    (e, i) => i > end && e.type === "scroll" && e.top === 0,
  );
  expect(landed).toBeGreaterThan(end);
  return log.slice(landed + 1).filter((e) => e.type === "scroll");
}

test.describe("手機：用力往上甩開下一篇", () => {
  // The tool the cases below rest on: touch events with their own timestamps
  // fling (scrolling goes on after the finger lifted). The finger alone
  // scrolls `.main` by at most its own travel; only the fling carries it on
  // to twice that. Measured as distance, not as scroll events after the
  // touchend: the article has under 300px to scroll, which the fling crosses
  // in four frames at 60fps and in fewer on a loaded runner (a dropped frame
  // takes a bigger step), and the touchend can reach the page after the
  // fling has already begun.
  test("CDP 觸控甩動真的有慣性", async ({ page }) => {
    const at = await setup(page);
    const travel = 100;
    await page.evaluate(() => (document.querySelector(".main").scrollTop = 0));
    await fling(page, { x: at.x, y: at.bottom }, travel, 3000);
    // setup checked there is more than 2 * travel to scroll.
    await expect.poll(() => mainTop(page)).toBeGreaterThanOrEqual(2 * travel);
  });

  for (const speed of [1500, 3000, 6000]) {
    for (const delay of [0, 150]) {
      test(`用力甩過門檻（${speed}px/s，PTT 每步 ${delay}ms）⇒ 下一篇停在頂端`, async ({
        page,
      }) => {
        const at = await setup(page);
        await flingOpen(page, at, speed, delay);
        // sleep-ok: observation window proving the fling's tail does not
        // carry the article down; a compositor fling gives no end signal.
        await page.waitForTimeout(1500);
        expect(await mainTop(page)).toBe(0);
      });
    }
  }

  // The new article stays at its top while the fling runs out, without a
  // single frame scrolled down (a lock lifted too early shows the fling's
  // tail for a frame before it is put back: a twitch).
  for (const speed of [1500, 3000, 6000]) {
    test(`Android：甩動活過鎖住的 .main（${speed}px/s）⇒ 下一篇停在頂端，一下都不跳`, async ({
      page,
    }) => {
      const at = await setup(page);
      await androidFling(page, speed);
      await recordScrolls(page);
      await flingOpen(page, at, speed, 150);
      // The model's fling runs out by its duration after the release (at
      // most about 2.1s, at 6000 px/s), the hold lifts 2.5s after it.
      await modelFlingSpent(page);
      await expect.poll(() => mainLocked(page)).toBe(false);
      expect(await mainTop(page)).toBe(0);
      expect(
        (await scrollsAfterLanding(page)).filter((e) => e.top > 0),
      ).toEqual([]);
    });
  }

  // A fling longer than the hold's budget (forced to none here): the watch
  // puts the article back at its top each time the fling carries it down.
  // The model fling is held open (and the watch long) until the watch has
  // acted: its time-based length would otherwise end before a slow open
  // under load, and nothing would carry the article down.
  test("Android：甩動比等待還長 ⇒ 放開後被帶下去也拉回頂端", async ({
    page,
  }) => {
    const at = await setup(page);
    await page.evaluate(() => {
      const n = window.__app.nextArticle;
      n._flingBudgetMs = 0;
      n._flingWatchMs = 60000;
    });
    await androidFling(page, 6000, { durationMs: 30000 });
    await recordScrolls(page);
    await flingOpen(page, at, 6000, 150);
    // The watch did act: the fling showed past the lock and was put back.
    await expect
      .poll(async () => {
        const after = await scrollsAfterLanding(page);
        const shown = after.findIndex((e) => e.top > 0);
        return shown >= 0 && after.slice(shown).some((e) => e.top === 0);
      })
      .toBe(true);
    await endModelFling(page);
    await expect.poll(() => mainLocked(page)).toBe(false);
    expect(await mainTop(page)).toBe(0);
    const after = await scrollsAfterLanding(page);
    expect(after.some((e) => e.top > 0)).toBe(true);
    expect(after[after.length - 1].top).toBe(0);
  });

  // The hold never fights the reader: their first swipe scrolls at once, by
  // about its length, while the hold still keeps `.main` locked.
  for (const wait of [50, 300, 1000]) {
    test(`換好 ${wait}ms 後自己往下滑 ⇒ 第一下就捲動`, async ({ page }) => {
      const at = await setup(page);
      await androidFling(page, 3000);
      await flingOpen(page, at, 3000, 0);
      // sleep-ok: when the swipe starts after the open is the case tested.
      await page.waitForTimeout(wait);
      expect(await mainLocked(page)).toBe(true);
      expect(await mainTop(page)).toBe(0);
      await swipe(page, { x: at.x, y: at.bottom }, 150);
      await expect.poll(() => mainTop(page)).toBeGreaterThan(110);
      expect(await mainLocked(page)).toBe(false);
      const top = await mainTop(page);
      expect(top).toBeGreaterThan(110);
      expect(top).toBeLessThan(180);
    });
  }

  // The veil fades over the new article, drawn under it: a swipe whose
  // finger lands then scrolls the article from its first move (the veil
  // takes no touch once the article is there). The fade's end is held (its
  // timer stopped) so the finger lands inside it.
  test("遮罩淡出中落下的手指 ⇒ 第一下就捲動新文章", async ({ page }) => {
    const at = await setup(page);
    await scrollToEnd(page);
    await startCapture(page);
    const cardBox = await waitRectStable(page, "#nextArticleCard");
    const y = Math.min(at.bottom, cardBox.top - 10);
    const fading = page.evaluate(
      () =>
        new Promise((resolve) => {
          const step = () => {
            const v = document.getElementById("nextArticleVeil");
            if (v && !v.hidden && v.hasAttribute("data-leaving")) {
              clearTimeout(window.__app.nextArticle._veilFade);
              return resolve(true);
            }
            requestAnimationFrame(step);
          };
          step();
        }),
    );
    await fling(page, { x: at.x, y }, y - at.top, 3000);
    await serveOpen(page, 0);
    expect(await fading).toBe(true);
    await expect(page.locator("#mainContainer")).toContainText(
      POSTS[2].num + " 內文第 1 行",
    );
    expect(await mainTop(page)).toBe(0);
    await swipe(page, { x: at.x, y: at.bottom }, 150);
    await expect.poll(() => mainTop(page)).toBeGreaterThan(110);
    const top = await mainTop(page);
    expect(top).toBeLessThan(180);
  });

  // Easy reading's own scrolls work under the hold: the paging key (its
  // keydown lifts the hold) and a scroll the app restores.
  test("鎖著的時候翻頁鍵、程式還原捲動 ⇒ 照樣捲", async ({ page }) => {
    const at = await setup(page);
    await androidFling(page, 3000);
    await flingOpen(page, at, 3000, 0);
    expect(await mainLocked(page)).toBe(true);
    await page.evaluate(() => (document.querySelector(".main").scrollTop = 80));
    expect(await mainTop(page)).toBe(80);
    expect(await mainLocked(page)).toBe(true);
    await page.evaluate(() => (document.querySelector(".main").scrollTop = 0));
    await page.keyboard.press("PageDown");
    await expect.poll(() => mainTop(page)).toBeGreaterThan(100);
    expect(await mainLocked(page)).toBe(false);
  });
});
