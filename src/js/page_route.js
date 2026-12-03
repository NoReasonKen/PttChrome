// Bring PTT to a page address (#52, #353; page_address.js). A deep module
// with two operations:
//
//   addressOf()                 the address of the page PTT has verifiably
//                               presented, or null when nothing on the screen
//                               proves one
//   bring(address, onEnd)       drive PTT there from whatever screen it is on;
//                               onEnd({ arrived: true, address, landing }) or
//                               onEnd({ arrived: false, reason, stoppedAt })
//
// A list address's anchor (the article the reader was at) puts PTT's cursor
// on that article, best effort: an anchor PTT no longer finds still arrives
// on the list, with landing null.
//
// reason: 'gone' (no such article: PTT's not-found box, which the route closes
// itself, so PTT is left on the board's list), 'refused' (PTT
// would not do the step: a board it will not open, a code search it does not
// allow there), 'unexpected' (PTT answered with a screen the route cannot
// continue from), 'timeout' (no answer), 'disconnected' (the connection went
// away mid-route), 'superseded' (a newer bring() took over).
// stoppedAt names the step that ended the route: 'escape' (backing out to the
// main menu), 'board' (s<board>), 'board-entry' (the board's entry screen),
// 'leave-results' (out of search results to the full list), 'article-code'
// (#<code>, and closing PTT's not-found box), 'open' (Enter on the article).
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
// lives here, below; the routes still in aid_navigation.js share them.
import { parsePagerFooterContext, parseStatusRow } from './string_util';
import { MAIN_MENU, boardNameFromKey, parseBoardKey, parseBoardName, rowHasTitle } from './screen_titles';
import { isSubListFooter } from './screen_captions';
import { isPinnedListRow } from './comment_parse';
import { ADDRESS, articleAddress, articleListAddress, homeAddress } from './page_address';

// ---- Landing judgements of each step ----
// Shared with the routes still in aid_navigation.js (which re-exports them)
// and the list's own transactions.

// AID search rejected: pttbbs answers with a press-any-key message instead of
// a clean list. Belt-and-braces text guard for the (unlikely) case the message
// still classifies as clean-list. Exported because long_push_session runs the
// same `#<aid>⏎` transaction to pin its cursor — one regex, one place.
//
// The two literals are read.c:468-472: 「找不到這個文章代碼(AID)，可能是文章已
// 消失，或是你找錯看板了」(n < 0) and 「不合法的文章代碼(AID)，請確定輸入是正確
// 的」(aidu <= 0). 「不正確」 never actually appeared in either — it is kept only
// so the guard never gets NARROWER than it used to be.
export const AID_NOT_FOUND_RE = /找不到|不合法|不正確/;

// ← as the terminal sees it. Backs out exactly one level everywhere the escape
// preamble can run (pmore, i_read list, domenu) and is a no-side-effect dismiss
// on a pressanykey screen.
export const KEY_LEFT = '\x1b[D';

// row 0 是不是主功能表。term_buf.setPageState / classifyListScreen 走的是
// screen_titles 的同一組判定；deep_link_controller 拿這個當它**唯一的**
// 「使用者已登入」訊號。
//
// 2026-09-20 公告動了單段式／兩段式標題的括號（三段式明文保證不變，Row 0 左側
// 仍是「【主功能表】」），所以 rowHasTitle 兩種形狀都吃 —— 理由與邊界見
// screen_titles.js 的檔頭。**不要**在這裡另外宣告一份 `'【主功能表】'` 字面值，
// 那正是這次要收掉的東西。
export function isMainMenuRow(rowText) {
  return rowHasTitle(rowText, MAIN_MENU);
}

// The board's 進板畫面 tail: mbbsd/bbs.c#Read → pressanykey(). Same literals
// term_buf.setPageState matches for pageState 5.
export const PRESS_ANY_KEY_RE = /請按任意鍵繼續|請按 空白鍵 繼續/;

// Escape presses allowed before giving up. 站內信 needs 3 (信件內容 → 信件列表 →
// 郵件選單 → 主功能表); the slack covers deeper nests. A cap is mandatory: with an
// over-quota mailbox mbbsd/menu.c:493 turns ← in the MAIL menu into 'R' (forced
// back into reading mail), so the screen keeps changing but never reaches MMENU.
export const MAX_ESCAPE_STEPS = 6;

// `s<board>⏎` 落地＝目標板的乾淨文章列表。facts.boardName 是看板身分鍵
// （screen_titles.parseBoardKey）：「看板《X》」被 server 省略（看板描述太長）時沒有
// 板名可比，只能接受。不會因此誤判落地：這一步只從文章內（pmore 的 s）或主功能表送，
// 板名打錯時畫面留在原處，不會是 clean-list；下一步的 AID 搜尋也只在找得到時才落地。
export function landedOnBoard(facts, boardLower) {
  if (!facts || facts.kind !== 'clean-list' || facts.boardName == null) return false;
  const name = boardNameFromKey(facts.boardName);
  return name == null || name.toLowerCase() === boardLower;
}

// 標題列右段 title_tail_msgs（menu.c#showtitle）：MODE_SELECT＝系列、MODE_DIGEST＝文摘。
// 右段可能被省略（看板描述太長）⇒ 只能證明「是」，不能證明「不是」。
export function isSubListTitle(row0Text) {
  return /(系列|文摘)《[^》]*》\s*$/.test(row0Text || '');
}

// 文章內 `s<板>⏎` 的落地，含搜尋結果／文摘（底列 系列文章／文摘列表）：新版 read.c 的
// 搜尋條件住在 read_ctx，從搜尋結果裡換板**仍在搜尋模式**（同條件篩新板）⇒ 可能一篇
// 都沒有（read_empty_renderer「沒有文章...」，不是 clean-list），所以子列表只比標題列
// 的板名（要明確寫出才認，不吃省略的身分鍵）。回 false | { sub }：sub ＝在子列表上
// （# 被拒，要先 ← 離開，見 _enqueueLeaveSubList）。
export function landedOnBoardList(facts, boardLower) {
  if (!facts) return false;
  const rowTexts = facts.rowTexts || [];
  const rows = facts.rows || rowTexts.length;
  const sub = isSubListFooter(rowTexts[rows - 1] || '');
  if (landedOnBoard(facts, boardLower)) return { sub: sub };
  if (!sub) return false;
  const name = boardNameFromKey(parseBoardKey(rowTexts[0] || ''));
  return name != null && name.toLowerCase() === boardLower ? { sub: true } : false;
}

// The 進板畫面 PTT shows on a session's first entry to a board (bbs.c#Read):
// the board's notes, then pressanykey, or, in pmore's auto-exit mode, no footer
// at all: the last row stays blank and the cursor parks on it (classified
// 'prompt'). The jump from inside an article cannot tell a footed pager from the
// article it left, so only these two shapes count. A name prompt has its cursor
// on an input field, and 主功能表 in row 0 means the jump never left it.
export function boardEntryScreen(facts) {
  if (!facts) return false;
  const rowTexts = facts.rowTexts || [];
  const rows = facts.rows || rowTexts.length;
  const last = rowTexts[rows - 1] || '';
  if (PRESS_ANY_KEY_RE.test(last)) return !isMainMenuRow(rowTexts[0] || '');
  return (
    facts.kind === 'prompt' &&
    !facts.inputField &&
    facts.curY === rows - 1 &&
    last.trim() === '' &&
    !isMainMenuRow(rowTexts[0] || '')
  );
}

// `s<board>⏎` sent at 主功能表, and each dismiss round after it: the landing is
// the target board's clean list ({ landed }); a 進板畫面 or a pressanykey tail is
// a known intermediate ({ dismiss }); everything else keeps waiting.
export function menuBoardLanding(facts, boardLower) {
  if (landedOnBoard(facts, boardLower)) return { landed: true };
  const lastRow = facts.rowTexts[facts.rows - 1] || '';
  if (PRESS_ANY_KEY_RE.test(lastRow)) return { dismiss: true };
  // We are between 主功能表 and the list here, so an article screen can only
  // be the 進板畫面 pager — the target post is still two commands away.
  if (facts.kind === 'article') return { dismiss: true };
  // The OTHER shape of the same 進板畫面. mbbsd/bbs.c#Read:4470 shows the
  // board notes with more(buf, NA), and NA == PMORE_AUTO_EXIT
  // (pmore.c:199-200) — that mode draws NO footer prompt, so the bottom row
  // is blank and the cursor parks there ⇒ classifyListScreen says 'prompt',
  // not 'article'. Live-verified 2026-08-16 on Steam: with only the three
  // checks above, the whole jump wedged here (probe → miss → 「切換看板失敗」),
  // which is exactly what a deep link opened from a cold start hits, every
  // time, on any board that has notes.
  //
  // Still 主功能表 in row 0 means we never left it (the s was swallowed, or
  // the board name was rejected): NOT a 進板畫面, and a ← there would only
  // move the highlight onto G)oodbye. Keep waiting → probe → visible miss.
  if (facts.kind === 'prompt' && !isMainMenuRow(facts.rowTexts[0] || '')) return { dismiss: true };
  return false;
}

// Did `#<aid>\r` land? Shared by aid_navigation and long_push_session: both send
// the very same transaction, and a predicate that forks once ends up fixed on only
// one side (2026-09 的置底文 bug 兩邊同時壞，就是因為判準被抄了一份).
//
// Success = select_by_aid parked the cursor on a row in the entry area with the
// board title still up (mbbsd/read.c:478 `*pnew_ln = n + 1` → cursor_pos).
//
// Deliberately NOT gated on kind === 'clean-list': the AID-jump landing leaves the
// bottom footer row BLANK (the # prompt cleared it and the jump repaint doesn't
// redraw it — live-verified 2026-07-10, even after a \f probe; protocol §6 M1), so
// the classifier reads 'transient' on a perfectly good landing.
//
// 置底（★）列也算落地：select_by_aid searches `.DIR.bottom` BEFORE `.DIR`
// (read.c:403-424) ⇒ a pinned post IS found and the cursor parks on its row — but
// PTT prints ★ where the number would go (bbs.c:843 `outs("  " ANSI "  ★ ")` vs
// `prints("%7d", num)`) ⇒ facts.cursorRowNum is null there by construction. The old
// predicate hard-rejected that, read a correct landing as a miss and never sent the
// opening ⏎ (使用者回報：置底文的 deep link 卡在列表上進不了文章). PTT itself has no
// trouble with that ⏎: read.c:999-1008 turns a cursor past bottom_line into an index
// into `.DIR.bottom`. isPinnedListRow's contract — only ask it about rows whose
// recovered number is null — is honoured because cursorRowNum is tested first.
//
// 「找不到」 is rejected by the entry-area bound, NOT by the missing number:
// read.c:466-476 does `move(21,0); clrtobot(); move(22,0); prints(…); pressanykey()`,
// so the message sits on row rows-2 and the pressanykey bar on rows-1
// (vtuikit.c#vshowmsg's `move(b_lines, 0)`), leaving the cursor on rows-1.
// The last-row text guards are belt-and-braces. AID_NOT_FOUND_RE must NOT be scanned
// any higher: on a real landing row rows-2 is an ordinary article row, and a title
// containing 「找不到」 would become a false reject.
export function aidSearchLanded(facts) {
  if (!facts || facts.boardName == null) return false;
  if (facts.curY < 3 || facts.curY > facts.rows - 2) return false;
  const rowTexts = facts.rowTexts || [];
  const lastRow = rowTexts[facts.rows - 1] || '';
  if (AID_NOT_FOUND_RE.test(lastRow) || PRESS_ANY_KEY_RE.test(lastRow)) return false;
  if (facts.cursorRowNum != null) return true;
  return isPinnedListRow(rowTexts[facts.curY] || '');
}

// 進板畫面 pager + its pressanykey = 2 keys; the slack absorbs a multi-page one.
export const MAX_ENTER_DISMISS = 3;

// ---- 每一步的等待預算 ----
// A soft timeout is NOT a failure: it sends the queue's zero-side-effect \f probe
// to ask "where am I" and lets expect judge the guaranteed full frame
// (command_queue._timedOut). And EVERY settle re-arms the soft timer
// (command_queue.onSettle) ⇒ shortening it only makes the VERDICT faster, it
// never kills a correct landing that is still streaming in. PTT answers in
// ~90ms and term_buf needs another SETTLE_MS (50ms) on top, so anything past a
// few hundred ms of total silence is already abnormal. Same fast-fail philosophy
// list_session already runs on this very same queue (CMD_PROBE_AFTER_MS 250 /
// CMD_PROBE_WINDOW_MS 600 / CMD_HARD_MS 1200) — aid_navigation used to sit on
// 4000-6000ms soft windows plus the queue's 2000/10000 defaults, so a failing
// step took ~4.3s to say anything and a whole deep link could drag past 30s
// (使用者回報「卡住的 timeout 太長」).
export const STEP_PROBE_AFTER_MS = 700; // soft: triggers the probe, never a failure
export const STEP_PROBE_WINDOW_MS = 700; // how long the probed full frame gets
export const STEP_HARD_MS = 3000; // absolute cap from send (never re-armed)
// The board jump is heavier than the rest: the server opens the board's .DIR and
// may paint a whole 進板畫面 before anything comes back. One notch more slack.
export const BOARD_PROBE_AFTER_MS = 1500;
export const BOARD_HARD_MS = 5000;
export function screenSignature(rowTexts) {
  return (rowTexts || []).join('\n');
}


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

// Closes a pressanykey box (vtuikit.c#vmsg consumes exactly one key). Space,
// not \f (swallowed before any key handler) and not ← (would leave the board
// if the box were already gone): on the list it is at most a page down.
const KEY_DISMISS = ' ';

// The message rows a refused or failed step leaves: read.c prints them on the
// last two rows (move(b_lines - 1) …, then pressanykey on b_lines).
function bottomRows(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  return (rowTexts[rows - 2] || '') + '\n' + (rowTexts[rows - 1] || '');
}

// PTT's answer to a code search that found nothing: the message on the
// second-to-last row, pressanykey on the last (read.c#select_by_aid).
function notFoundBox(facts) {
  return AID_NOT_FOUND_RE.test(bottomRows(facts));
}

function pressAnyKeyUp(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  return PRESS_ANY_KEY_RE.test(rowTexts[rows - 1] || '');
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

  // Returns false when the address is not one this module can bring PTT to.
  bring: function(address, onEnd) {
    const target = validAddress(address);
    if (!target) return false;
    if (this._run) this._end(this._run, { arrived: false, reason: NOT_ARRIVED.SUPERSEDED, stoppedAt: this._run.step });
    const run = {
      address: target,
      boardLower: target.board ? target.board.toLowerCase() : null,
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
        else if (notFoundBox(facts)) this._closeNotFound(run);
        else this._fail(run, REFUSED_RE.test(bottomRows(facts)) ? 'refused' : 'miss');
      }
    );
  },

  // PTT's not-found box (read.c#select_by_aid: the message, then pressanykey)
  // sits over the board's list. Close it so PTT shows the list again: an
  // article address ends 'gone' there, a list address arrives without its
  // anchor.
  _closeNotFound: function(run) {
    const boardLower = run.boardLower;
    this._send(
      run,
      'article-code',
      {
        keys: KEY_DISMISS,
        kind: 'aid-not-found-dismiss',
        expect: facts => {
          const landed = landedOnBoardList(facts, boardLower);
          return landed && !landed.sub && !pressAnyKeyUp(facts) ? landed : false;
        }
      },
      () => {
        if (run.address.kind === ADDRESS.ARTICLE) this._fail(run, 'gone');
        else this._arrive(run);
      }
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
