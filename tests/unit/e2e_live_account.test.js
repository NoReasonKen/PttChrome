import { liveAccount, recorderAccount } from '../e2e/helpers/live_account';

// Which PTT account a run that connects to real PTT uses. PTT closed guest
// login, so a run without an account stops before anything is sent. The values
// below are made up.
const USER = 'someuser';
const PASS = 's3cret-pw';
const ENV = { PTT_USER: USER, PTT_PASS: PASS };
const noFile = () => null;
const file = (creds) => () => JSON.stringify(creds);

function messageOf(fn) {
  try {
    fn();
  } catch (e) {
    return e.message;
  }
  throw new Error('expected a throw');
}

describe('liveAccount', () => {
  test('a user and a password', () => {
    expect(liveAccount(ENV)).toEqual({ user: USER, pass: PASS });
  });

  test.each([
    ['nothing set', {}],
    ['no user', { PTT_PASS: PASS }],
    ['no password', { PTT_USER: USER }],
    ['guest', { PTT_USER: 'guest', PTT_PASS: PASS }],
    ['GUEST', { PTT_USER: 'GUEST', PTT_PASS: PASS }],
  ])('%s stops with the reason and how to set one', (_name, env) => {
    const message = messageOf(() => liveAccount(env));
    expect(message).toContain('PTT closed guest login');
    expect(message).toContain('Nothing was sent to PTT');
    expect(message).toContain('PTT_USER');
    expect(message).toContain('PTT_PASS');
    expect(message).not.toContain(USER);
    expect(message).not.toContain(PASS);
  });
});

describe('recorderAccount (record:cassette consent rule)', () => {
  test('the credentials file is consent', () => {
    expect(recorderAccount({}, file({ user: USER, pass: PASS }))).toEqual({ user: USER, pass: PASS });
  });

  test('the file wins over the environment', () => {
    expect(
      recorderAccount({ PTT_USER: 'other', PTT_PASS: 'other-pw' }, file({ user: USER, pass: PASS }))
    ).toEqual({ user: USER, pass: PASS });
  });

  test('the environment counts with RECORD_ALLOW_LOGIN', () => {
    expect(recorderAccount({ ...ENV, RECORD_ALLOW_LOGIN: '1' }, noFile)).toEqual({
      user: USER,
      pass: PASS,
    });
  });

  test.each([
    ['environment without consent', ENV, noFile],
    ['unreadable file, no consent', ENV, () => 'not json'],
    ['nothing', {}, noFile],
  ])('%s stops and names both ways to consent', (_name, env, readCreds) => {
    const message = messageOf(() => recorderAccount(env, readCreds));
    expect(message).toContain('PTT closed guest login');
    expect(message).toContain('Nothing was sent to PTT');
    expect(message).toContain('tests/e2e/.ptt-creds.json');
    expect(message).toContain('RECORD_ALLOW_LOGIN');
    expect(message).not.toContain(USER);
    expect(message).not.toContain(PASS);
  });

  test('consent without a usable account stops too', () => {
    expect(() => recorderAccount({ RECORD_ALLOW_LOGIN: '1' }, noFile)).toThrow(/PTT_USER/);
    expect(() => recorderAccount({}, file({ user: 'guest', pass: PASS }))).toThrow(/PTT_USER/);
  });
});
