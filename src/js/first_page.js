// The first page of an article list or a board list the reader opens (#481,
// #569): when PTT's page is too short to start the list from, the page before
// it is read first, so that the list shows once, over the whole screen, and no
// card moves after that.
//
// PTT shows a short page where it kept a place near the end of the list
// (read.c getkeep; board.c#choose_board keeps one for all board lists), or
// where a number jump lands there: the rows past the last full page, or only
// the ★ rows after them. PTT draws rows until the list ends, so nothing is
// below a short page; and one Page Up moves PTT's top row up by a page of
// PTT's, which is never shorter than the screen, so one is enough.
//
// The list's session says that a fresh list landed (`isShortFirstPage`, `read`)
// and starts the list from what comes back (`start`). The wait is over
//   - when PTT answers: both pages;
//   - when PTT stays silent, or refuses the key (command_queue.js and
//     ptt_line.js judge that; there is no limit of this module's own): the
//     first page, which is what can be read now;
//   - when the reader does something else meanwhile (`startNow`): the first
//     page at once, and the page before joins it when PTT answers (`joinLate`).

const PAGE_UP = '\x1b[5~';
export const FIRST_PAGE_KIND = 'first-page';

// Whether a list must not start from PTT's page yet. `firstNum`: PTT's number
// of its first numbered row (null: ★ rows only); `rowCount`: its rows;
// `screenRows`: the rows the screen shows. Number 1 is the list's first row:
// nothing is above it, however few rows there are.
export function isShortFirstPage({ firstNum, rowCount, screenRows }) {
  if (!rowCount || firstNum === 1) return false;
  return firstNum == null || rowCount < screenRows;
}

export class FirstPage {
  // send(cmd): puts a command on PTT's line (command_queue.js), of `kind`.
  constructor(send, kind = FIRST_PAGE_KIND) {
    this._send = send;
    this._kind = kind;
    this._wait = null;
    this._joins = null;
  }

  // Asks PTT for the page before `page`, once. `page` is the caller's copy of
  // PTT's short page and is handed back as it is.
  //   answers(facts)  whether PTT's screen is the page before
  //   holds()         whether the list still waits: once something else took
  //                   it over, nothing is handed back
  //   start({ page, before, silent })
  //                   the wait is over. `before`: the facts of the page PTT
  //                   answered with, now on its screen, or null; `silent`: PTT
  //                   did not answer.
  //   joinLate(facts) the page before came, or did not (null), for a list
  //                   started without it
  //   dropped()       the command left the queue unanswered
  read({ page, answers, holds, start, joinLate, dropped }) {
    const wait = { page, holds, start };
    this._wait = wait;
    this._joins = null;
    const over = facts => {
      if (this._joins === wait) {
        this._joins = null;
        return joinLate(facts);
      }
      if (!this._holds(wait)) return;
      this._wait = null;
      start({ page, before: facts, silent: !facts });
    };
    this._send({
      keys: PAGE_UP,
      kind: this._kind,
      // Asked for again as a whole screen: PTT answers a Page Up it cannot do
      // with nothing.
      fullRepaint: true,
      expect: (snap, facts) => (answers(facts) ? facts : false),
      onDone: over,
      onFail: () => over(null),
      onFlushed: () => {
        if (this._joins === wait) this._joins = null;
        if (!this._holds(wait)) return;
        this._wait = null;
        dropped();
      }
    });
  }

  // Whether the list waits for the page before.
  get waiting() {
    return !!this._wait && this._holds(this._wait);
  }

  // Whether the rows PTT lists now are the page before of a list that started
  // without it.
  get joinsLate() {
    return !!this._joins;
  }

  // The reader acts while the list waits: it starts from its first page now.
  // Returns whether it did.
  startNow() {
    const wait = this._wait;
    if (!wait || !this._holds(wait)) return false;
    this._wait = null;
    this._joins = wait;
    wait.start({ page: wait.page, before: null, silent: false });
    return true;
  }

  // One wait at a time, and only as long as the list is still the waiting one.
  _holds(wait) {
    return this._wait === wait && wait.holds();
  }
}
