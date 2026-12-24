// @unit-env browser
// 我在哪 is offered only where PTT answers Ctrl-W (#426): bbs.c#whereami
// ignores it with no current board, which is the mailbox (mail.c#m_read sets
// currbid = 0); the online user list has no such key.
import { WhereAmI } from '../../src/js/whereami';

function make({ mail = false, users = false, state = 'active' } = {}) {
  const listSession = { state, isMailList: () => mail, isUserList: () => users };
  return new WhereAmI({ listSession, buf: { listRenderMode: 'buffer' }, activeListSession: () => listSession });
}

describe('where 我在哪 is offered', () => {
  test('a board\'s article list, search results and digest, idle', () => {
    expect(make().available()).toBe(true);
  });

  test('not the mailbox, where PTT does nothing', () => {
    expect(make({ mail: true }).available()).toBe(false);
  });

  test('not the online user list', () => {
    expect(make({ users: true }).available()).toBe(false);
  });
});
