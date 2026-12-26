// 离线重放「机制本身」的 smoke test —— 不需要任何 cassette。
// 验证三件事，证明离线管线可用：
//   1) installReplay() 的 stub WebSocket 让 app 在「零网络」下成功 connect/onConnect；
//   2) 没有真实 PTT 数据时画面不崩；
//   3) 把任意 bytes 喂进 App.onData 会经 parser→termBuf→<Screen> 渲染到 #mainContainer。
// 这条永远不需要连真实 PTT，也不依赖任何录制素材。
const { test, expect } = require('@playwright/test');
const { installReplay, waitConnected, feedRaw, waitScreenSettled } = require('../helpers/replay');
const { readScreen } = require('../helpers/ptt');
const { pauseClockNow } = require('../helpers/clock');
const { traceNote, traceRecords } = require('../helpers/ptt_trace');

test.describe('离线重放 harness', () => {
  test('stub WebSocket 离线 boot + onData 喂入能渲染到 #mainContainer', async ({ page }) => {
    await installReplay(page); // 必须在 goto 之前覆写 window.WebSocket
    await page.goto('/');

    // 零网络下仍能「连上」（onConnect → connectState=1）。
    await waitConnected(page);

    // 喂一段最小 ANSI：清屏 + home + 一行可辨识文字。
    await feedRaw(page, '\x1b[2J\x1b[H  HELLO OFFLINE REPLAY  ');
    await waitScreenSettled(page);

    const screen = await readScreen(page);
    expect(screen).toContain('HELLO OFFLINE REPLAY');
  });

  // REGRESSION：stub 覆写的是**全域** window.WebSocket，一度连 Vite dev server 的
  // HMR socket 也接管 ⇒ HMR client 送出的 `vite:forward-console` JSON 被记进
  // __stubWSSent，混进「app 送给 PTT 的 bytes」。症状是偶发红：
  //   long_push.offline「送出期间键盘不会漏到 PTT」期望 sentText === 'X'，
  //   实际拿到 'X{"type":"custom","event":"vite:forward-console",...}'。
  // 触发条件＝页面里冒出 console error / unhandled rejection，所以这里主动制造一个。
  test('送出纪录只收 BBS 那条连线的 bytes，不混进 Vite HMR 流量', async ({ page }) => {
    // 柵欄：Node 端直接看 HMR socket 真的把 forward-console 送出去了，才断言「没混进来」。
    // 只 sleep 的话，慢机器上转发还没发生也会绿。
    let forwarded = false;
    page.on('websocket', (ws) => {
      if (ws.url().includes('/bbs')) return;
      ws.on('framesent', (f) => {
        if (String(f.payload).includes('vite:forward-console')) forwarded = true;
      });
    });
    await installReplay(page);
    await page.goto('/');
    await waitConnected(page);

    // stub 只该接管 /bbs；__stubWS 不可被后建立的 HMR socket 盖掉。
    expect(await page.evaluate(() => window.__stubWS.url)).toContain('/bbs');

    await page.evaluate(() => {
      window.__sent = [];
      window.__stubWSSent = (s) => window.__sent.push(s);
      // Vite 的 client 会把 unhandled rejection 转发回 dev server（走 HMR socket）。
      Promise.reject(new Error('offline harness: forced console forward'));
      console.error('offline harness: forced console forward');
    });
    await expect
      .poll(() => forwarded, '前提：Vite client 真的经 HMR socket 转发了 console')
      .toBe(true);

    expect(await page.evaluate(() => (window.__sent || []).join(''))).toBe('');
  });
});

// The trace a failed test leaves (helpers/ptt_trace.js): that it keeps what it
// promises, for a test that passes has nobody reading it.
test.describe('failure trace', () => {
  const boot = async page => {
    await installReplay(page);
    await page.goto('/');
    await waitConnected(page);
  };
  const tags = records => [...new Set(records.map(record => record.tag))];

  test('keeps the key pressed, the bytes sent, the answer and the settled screen, in order', async ({ page }) => {
    await boot(page);
    await feedRaw(page, '\x1b[2J\x1b[H  FIRST SCREEN  ');
    await waitScreenSettled(page);
    // The page sends its lines in batches: the note goes after the settled one once that has arrived.
    await expect.poll(async () => (await traceRecords(page, 'settled')).map(r => r.text).join())
      .toContain('FIRST SCREEN');
    traceNote(page, { step: 'press' });
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => tags(await traceRecords(page))).toContain('sent');
    await feedRaw(page, '\x1b[2J\x1b[H  SECOND SCREEN  ');
    await waitScreenSettled(page);

    const records = await traceRecords(page);
    expect(records.filter(r => /^trace\./.test(r.tag)), 'a name of the app the trace uses is gone').toEqual([]);
    const from = records.findIndex(r => r.tag === 'note');
    const step = records.slice(from).filter(r => ['note', 'keydown', 'sent', 'data', 'settled'].includes(r.tag));
    expect(tags(step)).toEqual(['note', 'keydown', 'sent', 'data', 'settled']);
    expect(step.find(r => r.tag === 'sent').text).toContain('\\u001b');
    expect(step.at(-1).text).toContain('SECOND SCREEN');
    expect(tags(records)).toEqual(expect.arrayContaining(['document', 'connected', 'app.onConnect', 'list', 'page.navigated']));
  });

  test('a recorder set on the app stays itself, and the trace goes on after it', async ({ page }) => {
    await boot(page);
    const seen = await page.evaluate(() => {
      const app = window.__app;
      const own = { isRecording: true, logged: [], log(tag) { this.logged.push(tag); } };
      app.debugRecorder = own;
      app.debugRecorder = own;
      const same = app.debugRecorder === own;
      app.debugRecorder.log('during');
      app.debugRecorder = null;
      const { isRecording } = app.debugRecorder;
      app.debugRecorder.log('after');
      return { same, isRecording, logged: own.logged };
    });
    expect(seen).toEqual({ same: true, isRecording: false, logged: ['during'] });
    expect((await traceRecords(page)).filter(r => ['during', 'after'].includes(r.tag)).map(r => r.tag)).toEqual(['during', 'after']);
  });

  test('the last records of a page survive its reload', async ({ page }) => {
    await boot(page);
    for (let i = 0; i < 5; i++) {
      await page.evaluate(i => window.__app.debugRecorder.log('beforeReload', { i }), i);
      await page.reload();
      await waitConnected(page);
    }
    expect((await traceRecords(page, 'beforeReload')).map(r => JSON.parse(r.text).i)).toEqual([0, 1, 2, 3, 4]);
    expect(await traceRecords(page, 'document')).toHaveLength(6);
  });

  test('a paused page.clock stops neither its timer nor its time', async ({ page }) => {
    await page.clock.install();
    await boot(page);
    await pauseClockNow(page);
    const log = i => page.evaluate(i => window.__app.debugRecorder.log('paused', { i, now: Date.now() }), i);
    const received = () => traceRecords(page, 'paused', { flush: false });
    await log(0);
    await expect.poll(async () => (await received()).length).toBe(1);
    await log(1);
    await expect.poll(async () => (await received()).length).toBe(2);
    const [first, second] = await received();
    expect(JSON.parse(second.text).now, 'the page clock is paused').toBe(JSON.parse(first.text).now);
    expect(second.t).toBeGreaterThan(first.t);
  });
});
