// The App Bar of a forwarded article (#545): the original's header is quoted in
// the body, and a page of PTT's pager can start exactly on it. The app reads
// the article to its end, and the App Bar keeps the article's own title, board
// and author. Synthetic article on a pager modelled on pmore.c
// (helpers/pmore_sim.js); no live PTT.
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');

const SIM_SRC = fs.readFileSync(path.join(__dirname, '../helpers/pmore_sim.js'), 'utf8');

async function openForwarded(page) {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await page.evaluate(src => {
    const module = { exports: {} };
    new Function('module', 'exports', src)(module, module.exports);
    const rows = window.__app.buf.rows;
    // A page shows rows - 1 lines and PageDown keeps the last one, so the
    // second page starts on line rows - 1.
    const quoted = rows - 1;
    const lines = {
      1: '作者  fwder (Forwarder) 看板 Test',
      2: '標題  Fw: [閒聊] 轉來的文章',
      3: '時間  Mon Jan  5 10:00:00 2026',
      [quoted]: '作者: orig (Original) 看板: OrigBoard',
      [quoted + 1]: '標題: [閒聊] 原本的標題',
      [quoted + 2]: '時間: Sun Jan  4 09:00:00 2026'
    };
    const sim = module.exports.createPmoreSim({ total: rows * 3, rows, lineText: n => lines[n] || `article line ${n}` });
    const big5 = text => [...text].map(ch => {
      const c = ch.charCodeAt(0);
      return c < 128 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c], window.lib.u2bArray[2 * c + 1]);
    }).join('');
    window.__pageTops = [];
    const draw = frame => {
      window.__pageTops.push(frame.texts[0]);
      let data = '\x1b[H\x1b[2J';
      frame.texts.forEach((t, i) => { if (t) data += `\x1b[${i + 1};1H` + big5(t); });
      window.__app.onData(data + `\x1b[${frame.cursor.y + 1};${frame.cursor.x + 1}H`);
    };
    window.__stubWSSent = bytes => {
      if (!/^(\x1b\[[1456]~|:\d+\r)$/.test(bytes)) return;
      setTimeout(() => sim.press(bytes)?.frames.forEach(draw), 5);
    };
    draw(sim.screen());
  }, SIM_SRC);
  await page.waitForFunction(() => window.__app.buf.pageState === 3);
  await page.evaluate(() => window.__app.easyReading.enterEasyReading());
  await page.waitForFunction(() => window.__app.view.useEasyReadingMode && window.__app.buf.pageLines.length > 0);
}

const appBar = page => page.locator('#mobileAppBar').evaluate(bar => ({
  title: bar.querySelector('.mobileAppBarTitle')?.textContent.trim() || '',
  text: bar.textContent
}));

test('a forwarded article read to its end keeps its own App Bar', async ({ page }) => {
  await openForwarded(page);
  // The reader stays at the end; the app reads on page by page.
  await expect.poll(() => page.evaluate(() => {
    const main = document.querySelector('.main');
    main.scrollTop = main.scrollHeight;
    const app = window.__app;
    return app.easyReading.easyReadingReachedPageEnd && app.commandQueue.idle && !app.buf._settleTimer;
  }), { timeout: 30000 }).toBe(true);
  expect(await page.evaluate(() => window.__pageTops.some(t => t.startsWith('作者: orig'))),
    "one of PTT's pages started on the quoted header").toBe(true);
  const bar = await appBar(page);
  expect(bar.title, 'the article keeps its title').toContain('轉來的文章');
  expect(bar.text, 'and its author').toContain('Forwarder');
  expect(bar.text).not.toContain('OrigBoard');
  expect(bar.text).not.toContain('原本的標題');
});
