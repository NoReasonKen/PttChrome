// Bring PTT to a page address (#52, #353; page_address.js). A deep module
// with two operations:
//
//   addressOf()                 the address of the page PTT has verifiably
//                               presented, or null when nothing on the screen
//                               proves one
//   bring(address, opts, onEnd) drive PTT there from whatever screen it is on;
//                               onEnd({ arrived: true, address, landing }) or
//                               onEnd({ arrived: false, reason, stoppedAt })
//
// reason: 'gone' (PTT answered that no such article is there), 'refused' (PTT
// would not do the step: a board it will not open, a code search it does not
// allow there), 'unexpected' (PTT answered with a screen the route cannot
// continue from), 'timeout' (no answer), 'disconnected' (the connection went
// away mid-route), 'superseded' (a newer bring() took over).
// stoppedAt names the step that ended the route: 'escape' (backing out to the
// main menu), 'board' (s<board>), 'board-entry' (the board's entry screen),
// 'leave-results' (out of search results to the full list), 'article-code'
// (#<code>), 'cursor' (<number>⏎, opts.cursorNum), 'open' (Enter on the
// article).
//
// PTT is an injected port, so the route is tested against recorded screens
// (tests/unit/helpers/recorded_ptt_port.js) and runs in production over the
// shared command queue (commandQueuePort below):
//   screen()                     the current screen { rowTexts, rows, curY }
//   post()                       the article being read, { board, aid } | null
//                                (proved by its URL line or the last verified
//                                landing; never asks PTT)
//   connected()                  whether the connection is up
//   send(step, { done, fail })   send step.keys and judge each answer with
//                                step.expect(facts) (facts: list_session's
//                                screen facts): done(value) on a truthy value;
//                                fail('miss', facts) when PTT answered something
//                                else, fail('timeout'), or fail('flushed') when
//                                the step was dropped unanswered
//
// The keys are the ones the article-code jump has always sent, one verified
// screen per step: back out with ← to the main menu (or jump straight from an
// article PTT shows as a board's), s<board>⏎, dismiss the board's entry screen,
// leave search results, #<code>⏎, ⏎ to open. Every step's landing judgement
// lives in aid_navigation.js, shared with the routes that have not moved here
// yet.
import {
  AID_NOT_FOUND_RE,
  BOARD_HARD_MS,
  BOARD_PROBE_AFTER_MS,
  KEY_LEFT,
  MAX_ENTER_DISMISS,
  MAX_ESCAPE_STEPS,
  STEP_HARD_MS,
  STEP_PROBE_AFTER_MS,
  STEP_PROBE_WINDOW_MS,
  aidSearchLanded,
  boardEntryScreen,
  isMainMenuRow,
  isSubListTitle,
  landedOnBoardList,
  menuBoardLanding,
  numJumpLanded,
  screenSignature
} from './aid_navigation';
import { parsePagerFooterContext, parseStatusRow } from './string_util';
import { parseBoardName } from './screen_titles';
import { isSubListFooter } from './screen_captions';
import { ADDRESS, articleAddress, articleListAddress, homeAddress } from './page_address';

export const NOT_ARRIVED = Object.freeze({
  GONE: 'gone',
  REFUSED: 'refused',
  UNEXPECTED: 'unexpected',
  TIMEOUT: 'timeout',
  DISCONNECTED: 'disconnected',
  SUPERSEDED: 'superseded'
});

// PTT's answer to a code search it does not allow on this screen (read.c#
// select_by_aid in search results: 「此狀態下無法使用搜尋文章代碼(AID)功能」).
const REFUSED_RE = /無法使用/;

function validAddress(address) {
  if (!address) return null;
  if (address.kind === ADDRESS.HOME) return homeAddress();
  if (address.kind === ADDRESS.ARTICLE_LIST) return articleListAddress(address.board, address.anchor);
  if (address.kind === ADDRESS.ARTICLE) return articleAddress(address.board, address.aid);
  return null;
}

// The message rows a refused or failed step leaves: read.c prints them on the
// last two rows (move(b_lines - 1) …, then pressanykey on b_lines).
function bottomRows(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  return (rowTexts[rows - 2] || '') + '\n' + (rowTexts[rows - 1] || '');
}

export function PageRoute(port) {
  this._port = port;
  this._run = null;
  // A step of a superseded run still in flight: the next run starts once
  // PTT has answered it, so two runs never have keys on the wire at once.
  this._inFlight = false;
  this._waiting = null;
}

PageRoute.prototype = {
  addressOf: function() {
    const screen = this._port.screen() || {};
    const rowTexts = screen.rowTexts || [];
    const rows = screen.rows || rowTexts.length;
    const row0 = rowTexts[0] || '';
    if (isMainMenuRow(row0)) return homeAddress();
    const post = this._port.post();
    if (post) return articleAddress(post.board, post.aid);
    // A board's full article list: its title row names the board, and neither
    // the title nor the footer says search results or the digest.
    if (screen.pageState !== 2 || isSubListTitle(row0) || isSubListFooter(rowTexts[rows - 1] || '')) return null;
    return articleListAddress(parseBoardName(row0));
  },

  // opts.cursorNum (a list address): after arriving on the list, move the
  // selection to this article number, best effort. It restores where the
  // reader was on a list whose position was saved as a number, and is not
  // part of the address: a number PTT does not land on still arrives.
  // Returns false when the address is not one this module can bring PTT to.
  bring: function(address, opts, onEnd) {
    const target = validAddress(address);
    if (!target) return false;
    if (this._run) this._end(this._run, { arrived: false, reason: NOT_ARRIVED.SUPERSEDED, stoppedAt: this._run.step });
    const run = {
      address: target,
      boardLower: target.board ? target.board.toLowerCase() : null,
      cursorNum: target.kind === ADDRESS.ARTICLE_LIST && opts && opts.cursorNum != null ? opts.cursorNum : null,
      onEnd: onEnd || null,
      step: null,
      landing: null
    };
    this._run = run;
    if (this._inFlight) this._waiting = run;
    else this._start(run);
    return true;
  },

  _end: function(run, result) {
    if (this._run !== run) return;
    this._run = null;
    if (run.onEnd) run.onEnd(result);
  },

  _arrive: function(run) {
    this._end(run, { arrived: true, address: run.address, landing: run.landing });
  },

  _start: function(run) {
    const screen = this._port.screen() || {};
    const rowTexts = screen.rowTexts || [];
    const rows = screen.rows || rowTexts.length;
    if (isMainMenuRow(rowTexts[0] || '')) {
      if (run.address.kind === ADDRESS.HOME) this._arrive(run);
      else this._boardJump(run, true);
      return;
    }
    // From an article PTT shows as a board's (its footer offers 回應), s and #
    // work in the pager itself. Anything else backs out to the main menu first.
    if (run.address.kind !== ADDRESS.HOME && parsePagerFooterContext(rowTexts[rows - 1] || '') === 'reading') {
      this._boardJump(run, false);
      return;
    }
    this._escape(run, 0, screenSignature(rowTexts));
  },

  // One step on the wire. A step answered after its run was superseded only
  // releases the next run.
  _send: function(run, name, step, onDone, onFail) {
    run.step = name;
    this._inFlight = true;
    const settled = () => {
      this._inFlight = false;
      const waiting = this._waiting;
      if (run === this._run) return true;
      if (waiting && waiting === this._run) {
        this._waiting = null;
        this._start(waiting);
      }
      return false;
    };
    this._port.send(step, {
      done: value => {
        if (settled()) onDone(value);
      },
      fail: (reason, facts) => {
        if (!settled()) return;
        if (onFail && reason !== 'flushed') onFail(reason, facts);
        else this._fail(run, reason);
      }
    });
  },

  _fail: function(run, reason) {
    let why = NOT_ARRIVED.UNEXPECTED;
    if (reason === 'timeout') why = NOT_ARRIVED.TIMEOUT;
    else if (reason === 'flushed')
      why = this._port.connected() ? NOT_ARRIVED.SUPERSEDED : NOT_ARRIVED.DISCONNECTED;
    else if (reason === 'refused') why = NOT_ARRIVED.REFUSED;
    else if (reason === 'gone') why = NOT_ARRIVED.GONE;
    this._end(run, { arrived: false, reason: why, stoppedAt: run.step });
  },

  _escape: function(run, count, prevSig) {
    this._send(
      run,
      'escape',
      {
        keys: KEY_LEFT,
        kind: 'aid-escape',
        expect: facts => {
          if (isMainMenuRow(facts.rowTexts[0] || '')) return { menu: true };
          // ← never backs out onto an article; an article frame is a late
          // answer to a page key still in flight. Keep waiting.
          if (facts.kind === 'article') return false;
          const sig = screenSignature(facts.rowTexts);
          // An unchanged screen means ← did nothing: not a level up.
          return sig === prevSig ? false : { sig };
        }
      },
      result => {
        if (result.menu) {
          if (run.address.kind === ADDRESS.HOME) this._arrive(run);
          else this._boardJump(run, true);
          return;
        }
        // A cap is mandatory: an over-quota mailbox turns ← into re-reading
        // mail, so the screen keeps changing but never reaches the menu.
        if (count + 1 >= MAX_ESCAPE_STEPS) this._fail(run, 'miss');
        else this._escape(run, count + 1, result.sig);
      }
    );
  },

  // viaMenu: s from the main menu (the board's entry screen may come first);
  // otherwise s from inside the article (may land on the board's search
  // results, which the next step leaves).
  _boardJump: function(run, viaMenu) {
    const boardLower = run.boardLower;
    this._send(
      run,
      'board',
      {
        keys: 's' + run.address.board + '\r',
        kind: 'aid-board-jump',
        slow: true,
        expect: viaMenu
          ? facts => menuBoardLanding(facts, boardLower)
          : facts => landedOnBoardList(facts, boardLower) || (boardEntryScreen(facts) ? { dismiss: true } : false)
      },
      result => {
        if (result.dismiss) this._dismissEntry(run, 0);
        else this._onBoard(run, !!result.sub);
      },
      (reason, facts) => {
        // Still on the main menu: PTT would not open that board.
        const refused = reason === 'miss' && facts && isMainMenuRow((facts.rowTexts || [])[0] || '');
        this._fail(run, refused ? 'refused' : reason);
      }
    );
  },

  // The board's entry screen (bbs.c#Read: its notes, then pressanykey) on
  // this session's first entry: ← leaves the pager and the pressanykey.
  _dismissEntry: function(run, round) {
    const boardLower = run.boardLower;
    this._send(
      run,
      'board-entry',
      { keys: KEY_LEFT, kind: 'aid-board-enter', expect: facts => menuBoardLanding(facts, boardLower) },
      result => {
        if (result.landed) this._onBoard(run, false);
        else if (round + 1 >= MAX_ENTER_DISMISS) this._fail(run, 'miss');
        else this._dismissEntry(run, round + 1);
      }
    );
  },

  // On the board's list. Search results and the digest are not the full list
  // and refuse #, so leave them first.
  _onBoard: function(run, sub) {
    if (sub) {
      this._leaveResults(run);
      return;
    }
    const aid = run.address.kind === ADDRESS.ARTICLE ? run.address.aid : run.address.anchor;
    if (aid) this._codeSearch(run, aid);
    else if (run.cursorNum != null) this._cursorNum(run);
    else this._arrive(run);
  },

  // ← on search results is read_cmd_quit's leave-search branch: back to the
  // full list with the cursor on the same article, still on the board.
  _leaveResults: function(run) {
    const boardLower = run.boardLower;
    this._send(
      run,
      'leave-results',
      {
        keys: KEY_LEFT,
        kind: 'aid-leave-sublist',
        expect: facts => {
          const landed = landedOnBoardList(facts, boardLower);
          return landed && !landed.sub ? landed : false;
        }
      },
      () => this._onBoard(run, false)
    );
  },

  _codeSearch: function(run, aid) {
    this._send(
      run,
      'article-code',
      {
        keys: '#' + aid + '\r',
        kind: 'aid-search',
        expect: facts =>
          aidSearchLanded(facts)
            ? { titleRow: (facts.rowTexts || [])[0] || '', cursorRow: (facts.rowTexts || [])[facts.curY] || '' }
            : false
      },
      landing => {
        run.landing = landing;
        if (run.address.kind === ADDRESS.ARTICLE) this._open(run);
        else this._arrive(run);
      },
      (reason, facts) => {
        if (reason !== 'miss') this._fail(run, reason);
        else {
          const bottom = bottomRows(facts);
          // PTT leaves its not-found message up, over the board's list.
          if (AID_NOT_FOUND_RE.test(bottom)) this._fail(run, 'gone');
          else this._fail(run, REFUSED_RE.test(bottom) ? 'refused' : 'miss');
        }
      }
    );
  },

  // Best effort: a number PTT does not land on (deleted, out of range) still
  // arrives on the list.
  _cursorNum: function(run) {
    const num = run.cursorNum;
    this._send(
      run,
      'cursor',
      { keys: String(num) + '\r', kind: 'agent-num-jump', expect: facts => numJumpLanded(facts, num) },
      () => this._arrive(run),
      () => this._arrive(run)
    );
  },

  _open: function(run) {
    this._send(
      run,
      'open',
      {
        keys: '\r',
        kind: 'aid-open',
        expect: facts =>
          facts.kind === 'article' || !!parseStatusRow((facts.rowTexts || [])[facts.rows - 1] || '')
      },
      () => this._arrive(run)
    );
  }
};

// Each step keeps the command kind the article-code jump has always used,
// so the queue's other owners (and the specs) see the same commands.
//
// The production port: the shared command queue (one command in flight, each
// answer judged on a full repaint), the terminal buffer, and the core's
// connection state. post(): the article PTT shows, by its URL line or the
// last verified landing (AidNavigation.currentPostAid).
export function commandQueuePort({ queue, buf, post, connected }) {
  return {
    screen() {
      const rowTexts = [];
      for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
      return { rowTexts, rows: buf.rows, curY: buf.cur_y, pageState: buf.pageState };
    },
    post() {
      return post() || null;
    },
    connected() {
      return !!connected();
    },
    send(step, handlers) {
      queue.enqueue({
        keys: step.keys,
        kind: step.kind,
        fullRepaint: true,
        timeoutMs: step.slow ? BOARD_PROBE_AFTER_MS : STEP_PROBE_AFTER_MS,
        probeTimeoutMs: STEP_PROBE_WINDOW_MS,
        hardTimeoutMs: step.slow ? BOARD_HARD_MS : STEP_HARD_MS,
        expect: (snapshot, facts) => step.expect(facts),
        onDone: value => handlers.done(value),
        onFail: (reason, facts) => handlers.fail(reason, facts),
        onFlushed: () => handlers.fail('flushed')
      });
    }
  };
}

export default PageRoute;
