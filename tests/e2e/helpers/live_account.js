'use strict';

// Which PTT account a run that connects to real PTT uses (live e2e and the
// recorders). PTT closed guest login in November 2026, so a run without an
// account stops here, before any connection. No Playwright import: unit tests
// pass `env` and the credentials reader (tests/unit/e2e_live_account.test.js).
// Messages never include the account name or the password.
const fs = require('fs');
const path = require('path');

const CREDS_FILE = path.join(__dirname, '..', '.ptt-creds.json');
const WHY = 'PTT closed guest login, so this run needs a PTT account. Nothing was sent to PTT.';

// The live rule: both variables set, and the user is not guest.
function liveAccount(env) {
  const user = env.PTT_USER;
  const pass = env.PTT_PASS;
  if (!user || !pass || user.toLowerCase() === 'guest') {
    throw new Error(
      `${WHY} Set both PTT_USER and PTT_PASS (not guest), ` +
        'for example: export PTT_USER=<your id> PTT_PASS=<your password>'
    );
  }
  return { user, pass };
}

function readCredsFile() {
  return fs.existsSync(CREDS_FILE) ? fs.readFileSync(CREDS_FILE, 'utf8') : null;
}

// The record:cassette consent rule: it uses an account only from the
// credentials file, or from the environment when RECORD_ALLOW_LOGIN is set.
// Returns the values the recorder may use, or null without consent.
function consentedRecorderEnv(env, readCreds) {
  try {
    const text = readCreds();
    if (text != null) {
      const c = JSON.parse(text);
      return { PTT_USER: c.user || env.PTT_USER, PTT_PASS: c.pass || env.PTT_PASS };
    }
  } catch (e) {
    // An unreadable file is no consent; RECORD_ALLOW_LOGIN may still be.
  }
  return env.RECORD_ALLOW_LOGIN ? env : null;
}

function recorderAccount(env, readCreds = readCredsFile) {
  const consented = consentedRecorderEnv(env, readCreds);
  if (!consented) {
    throw new Error(
      `${WHY} The article/list recorder uses an account only from tests/e2e/.ptt-creds.json ` +
        '({"user","pass"}), or from PTT_USER and PTT_PASS when RECORD_ALLOW_LOGIN=1 is also set.'
    );
  }
  return liveAccount(consented);
}

module.exports = { liveAccount, recorderAccount };
