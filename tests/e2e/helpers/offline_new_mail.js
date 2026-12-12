// Adverse condition "new mail": every screen PTT sends carries its 你有新信件
// notice on the title row, as it does while the user has unread mail.
//
// PTT draws the notice on a red background inside the blue title bar of every
// list and menu (helpers/new_mail_notice.js has the layout and its upstream
// source). On a board with a long 板主 list it reaches past col 60, inside the
// part of the title bar the app reads to tell a list or menu from other pages;
// an app that does not allow for it keeps the previous page type there. Run
// under this condition, an offline spec catches that class of bug: anything
// PTT overlays on the title row that breaks page detection.
//
// The condition is on for the offline-new-mail and offline-mobile-new-mail
// projects (playwright.config.js, ADVERSE_NEW_MAIL_SPECS), or for any offline
// project with OFFLINE_NEW_MAIL=1 (OFFLINE_NEW_MAIL=0 turns it off). It hooks
// App.onData in the page, the one entry every replayed or hand-drawn frame goes
// through, and rewrites each frame with withNewMailNotice before the parser
// sees it: frames that paint no list or menu title bar (an article, a pause
// screen, a partial redraw) pass unchanged.
const fs = require('fs');
const path = require('path');

const NOTICE_SOURCE = path.join(__dirname, 'new_mail_notice.js');

function newMailFromProjectName(name) {
  return /^offline(-mobile)?-new-mail$/.test(String(name || ''));
}

// Precedence: env OFFLINE_NEW_MAIL (a local escape hatch, '1' or '0') >
// project name > off.
function resolveNewMail({ env, projectName } = {}) {
  const fromEnv = String((env || {}).OFFLINE_NEW_MAIL || '').trim();
  if (fromEnv === '1') return true;
  if (fromEnv === '0') return false;
  return newMailFromProjectName(projectName);
}

// The notice module evaluated in the page: it is self-contained (no require),
// so its own source runs there and the page and Node share one rewrite.
function noticeModuleSource() {
  return fs.readFileSync(NOTICE_SOURCE, 'utf8');
}

// Before page.goto. `window.__newMailFrames` counts the frames rewritten.
async function installNewMail(page) {
  await page.addInitScript(({ src }) => {
    const module = { exports: {} };
    new Function('module', 'exports', src)(module, module.exports);
    const { withNewMailNotice } = module.exports;
    window.__newMailFrames = 0;
    let app;
    Object.defineProperty(window, '__app', {
      configurable: true,
      enumerable: true,
      get: () => app,
      set: (value) => {
        app = value;
        if (!value || typeof value.onData !== 'function') return;
        const onData = value.onData;
        value.onData = function (data) {
          if (typeof data === 'string') {
            const drawn = withNewMailNotice(data, (this.buf && this.buf.cols) || 80);
            if (drawn !== data) window.__newMailFrames++;
            data = drawn;
          }
          return onData.call(this, data);
        };
      },
    });
  }, { src: noticeModuleSource() });
}

module.exports = { installNewMail, newMailFromProjectName, noticeModuleSource, resolveNewMail };
