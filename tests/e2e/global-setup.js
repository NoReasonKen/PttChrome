'use strict';

// 每輪 `playwright test` 開跑前跑一次。
//
// 目前唯一的職責：清掉 DDoS/BOT 封鎖閂鎖（tests/e2e/helpers/bot_block.js）。
// 那個閂鎖是寫檔的（要跨 worker 重啟才有效），所以必須有人負責讓它「只在同一輪內
// 有效」——否則一次被鎖之後，之後每一輪都會直接略過，看起來像測試壞掉。
const { clearBotBlock } = require('./helpers/bot_block');

// Loads the app once, so the dev server has transformed its modules before the first test.
// Nothing leaves the machine: other hosts go to a dead proxy, as in the offline projects,
// and the socket to PTT is a mock that never answers.
async function warmDevServer({ baseURL, proxy }) {
  const { chromium } = require('@playwright/test');
  const browser = await chromium.launch({ proxy });
  try {
    const page = await browser.newPage({ baseURL });
    await page.routeWebSocket(/\/bbs$/, () => {});
    await page.goto('/', { waitUntil: 'networkidle', timeout: 120000 });
  } finally { await browser.close(); }
}

module.exports = async (config) => {
  clearBotBlock();
  // Set by the stress run of scripts/verify-commit.mjs.
  if (process.env.PTT_E2E_STRESS === '1') {
    await warmDevServer(config.projects.find(({ name }) => name === 'offline').use);
  }
};
