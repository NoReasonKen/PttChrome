// scripts/ptt-login-messages.mjs: parsing, comparing, and what the e2e login flow does with every
// message in the committed copy.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareLoginMessages,
  parseLoginMessages,
  renderCopy,
} from '../../scripts/ptt-login-messages.mjs';
import { classifyLoginScreen } from '../e2e/helpers/login_flow';

// Big5 source from ASCII strings and hex byte runs.
const src = (...parts) =>
  Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p.hex, 'hex'))));
const h = (hex) => ({ hex });
// 許 = B3 5C and 功 = A5 5C: the trail byte is a backslash.
const HSU = h('b35c');
const GONG = h('a55c');
const COMMON = src('#define ERR_PASSWD "', HSU, '" // comment\n#define STR_GUEST\t"guest"\t// guest\n');

describe('parseLoginMessages', () => {
  it('decodes Big5 before parsing, so a backslash trail byte stays part of its character', () => {
    const logind = src('#define A_MSG "', HSU, '" "', GONG, '"\n');
    expect(parseLoginMessages({ logind, common: COMMON })).toEqual({ A_MSG: '許功' });
  });

  it('joins continuation lines and adjacent literals, resolves references and drops ANSI macros', () => {
    const logind = src(
      '/* #define GONE_MSG "x" */\n',
      '#define B_MSG ANSI_RESET ANSI_COLOR(0;1;31) "a // not a comment " \\\r\n',
      '    ERR_PASSWD "\\r\\n" ANSI_RESET // tail\n',
      '#define A_MSG STR_GUEST\n',
      '#define A_YX "24;1"\n',
    );
    const out = parseLoginMessages({ logind, common: COMMON });
    expect(out).toEqual({ A_MSG: 'guest', B_MSG: 'a // not a comment 許\r\n' });
    expect(Object.keys(out)).toEqual(['A_MSG', 'B_MSG']);
  });

  it('keeps every branch of a conditional definition and a placeholder for an unknown macro', () => {
    const logind = src(
      '#if IS_ENABLED(CONFIG_GUEST_URL)\n# define MSG_GUEST "or " STR_GUEST\n#else\n# define MSG_GUEST ""\n#endif\n',
      '#ifdef X\n# define MSG_NEW "new"\n#else\n# define MSG_NEW\n#endif\n',
      '#define A_MSG "in" MSG_GUEST MSG_NEW\n',
      '#define B_MSG "go " GUEST_URL\n',
    );
    expect(parseLoginMessages({ logind, common: COMMON })).toEqual({
      A_MSG: 'in{or guest|}{new|}',
      B_MSG: 'go {GUEST_URL}',
    });
  });

  it('finding no message is an error', () => {
    expect(() => parseLoginMessages({ logind: src('#define A_YX "1"\n'), common: COMMON })).toThrow(/no \*_MSG/);
  });
});

describe('compareLoginMessages', () => {
  const committed = { A_MSG: 'a', B_MSG: 'b', C_MSG: 'c' };

  it('the same messages are unchanged', () => {
    const r = compareLoginMessages({ upstream: { ...committed }, committed });
    expect(r.changed).toBe(false);
    expect(r.report).toBe('');
  });

  it('lists added, removed and changed messages with the old and new text', () => {
    const r = compareLoginMessages({ upstream: { A_MSG: 'a', B_MSG: 'B2', D_MSG: 'd' }, committed });
    expect(r.changed).toBe(true);
    expect(r.report).toContain('`B_MSG`');
    expect(r.report).toContain('"b"');
    expect(r.report).toContain('"B2"');
    expect(r.report).toContain('`C_MSG`');
    expect(r.report).toContain('`D_MSG`');
    expect(r.report).not.toContain('`A_MSG`');
  });

  it('hashes the upstream result', () => {
    const one = compareLoginMessages({ upstream: { A_MSG: 'x' }, committed });
    expect(one.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(compareLoginMessages({ upstream: { A_MSG: 'x' }, committed: {} }).hash).toBe(one.hash);
    expect(compareLoginMessages({ upstream: { A_MSG: 'y' }, committed }).hash).not.toBe(one.hash);
  });

  it('upstream text cannot close its code block or mention anyone', () => {
    const r = compareLoginMessages({ upstream: { A_MSG: '``` @someone' }, committed: {} });
    expect(r.report).toContain('````\n"``` @someone"\n````');
  });
});

const FIXTURE = path.join(__dirname, 'fixtures/ptt_login_messages.json');
const copy = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

// The phase tests/e2e/helpers/login_flow.js gives a screen showing each message.
// "unknown" means the login just continues (a prompt, or a retry on the same screen).
const EXPECTED = {
  ACCOUNT_LOCKED_MSG: 'account-locked',
  AUTH_FAIL_MSG: 'bad-credentials',
  AUTH_SUCCESS_MSG: 'server-starting',
  FREEAUTH_SUCCESS_MSG: 'server-starting',
  LOGIN_PROMPT_MSG: 'unknown',
  OVERLOAD_CPU_MSG: 'overloaded',
  OVERLOAD_USER_MSG: 'overloaded',
  PASSWD_CHECK_MSG: 'server-verifying',
  PASSWD_PROMPT_MSG: 'unknown',
  PERSON_FAIL_MSG: 'maintenance',
  REDIRECT_GUEST_MSG: 'guest-closed',
  REJECT_FREE_UID_MSG: 'quota-rejected',
  SERVICE_FAIL_MSG: 'maintenance',
  TFA_FAIL_MSG: 'unknown',
  TFA_PROMPT_MSG: 'tfa-prompt',
  USERID_EMPTY_MSG: 'unknown',
};

describe('the committed copy of the login messages', () => {
  it('every message has an expected login phase, and every expectation a message', () => {
    expect(Object.keys(copy)).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('%s is %s', (name, phase) => {
    expect(classifyLoginScreen(copy[name])).toBe(phase);
  });

  it('is written the way the write mode writes it', () => {
    expect(fs.readFileSync(FIXTURE, 'utf8')).toBe(renderCopy(copy));
  });
});
