// Bring PTT to a page address (#52, #353; page_address.js), and to a row of
// PTT's current list (#357). A deep module with three operations:
//
//   addressOf()                 the address of the page PTT has verifiably
//                               presented, or null when nothing on the screen
//                               proves one
//   bring(address, onEnd)       drive PTT there from whatever screen it is on;
//                               onEnd({ arrived: true, address, landing }) or
//                               onEnd({ arrived: false, reason, stoppedAt })
//   locate(target, onEnd)       PTT's cursor to an article row of the list PTT
//                               shows, found by its row identity and confirmed
//                               before the caller's keys go out (see "Row
//                               locating" below)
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
// away mid-route), 'superseded' (a newer bring() took over), 'ambiguous'
// (more than one digest row has the title looked for; nothing is opened).
// stoppedAt names the step that ended the route: 'escape' (backing out to the
// main menu), 'board' (s<board>), 'board-entry' (the board's entry screen),
// 'leave-results' (out of search results to the full list), 'article-code'
// (#<code>, and closing PTT's not-found box), 'open' (Enter on the article),
// and for a digest address 'digest' (Tab), 'digest-pick' (PTT's cursor to the
// row of a title), 'digest-dir' (→ into a directory), 'digest-open' (Enter on
// an item). A digest row that is not there ends 'gone'.
//
// PTT is an injected port, so the route is tested against recorded screens
// (tests/unit/helpers/recorded_ptt_port.js) and runs in production over the
// shared command queue (commandQueuePort below):
//   screen()                     the current screen { rowTexts, rows, curY }
//   post()                       the article being read, { board, aid } | null
//                                (proved by its URL line or the last verified
//                                landing; never asks PTT)
//   connected()                  whether the connection is up
//   openingDigestItem(key)       optional: a digest item is about to be opened
//                                from the gem directory of list key `key`;
//                                null once that open did not arrive
//   gemItemShown()               optional: whether PTT shows a digest item,
//                                in gem.c's pager
//   idle()                       whether no command is queued or in flight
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
// lives here, below; the routes still in aid_navigation.js share them. The
// digest's steps have a section of their own at the end of PageRoute.
import { noteBoardEntry } from './board_identity';
import { pollQuestion, POLL_DECLINE } from './board_poll';
import { parsePagerFooterContext, parseStatusRow } from './string_util';
import {
  MAIN_MENU,
  boardNameFromKey,
  gemBoardOfKey,
  gemTitleOfKey,
  isGemListKey,
  isGemListTitleRow,
  parseBoardKey,
  parseBoardName,
  rowHasTitle
} from './screen_titles';
import { footerCaption, isArticleListFooter, isSubListFooter } from './screen_captions';
import { isPinnedListRow, pageArticleNums } from './comment_parse';
import { BOARD_RE, isAidc } from './aid_codec';
import { rowIdentity, sameRow } from './row_identity';
import { pickTwin, singleTwinRejected, twinsSeen } from './twin_rows';
import { gemTitleText, parseGemListRowText } from './gem_list';
import { ADDRESS, articleAddress, articleListAddress, digestAddress, homeAddress } from './page_address';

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
// → opens the gem row under PTT's cursor (gem.c#a_menu_rec).
const KEY_RIGHT = '\x1b[C';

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

// The landing of `s<board>⏎` sent from an article or a list, search results
// and the digest included. `s<board>` from search results leaves them on
// live PTT, as upstream's set_board() does, but an older recording showed PTT
// keeping them and refusing # (protocol §8.1), so the landing is judged
// either way. Results of the board may hold no article at all
// (read_empty_renderer 「沒有文章...」, no clean-list), so a sub list is
// matched by the board its title row names outright. Returns false | { sub }:
// sub = on a sub list, where # is refused, so it is left with ← first
// (_enqueueLeaveSubList, PageRoute._leaveResults). The caption decides where
// it can; under the legacy caption 文章選讀 every list shares, the title's
// tail (系列《》) is what tells the results (#372).
export function landedOnBoardList(facts, boardLower) {
  if (!facts) return false;
  const rowTexts = facts.rowTexts || [];
  const rows = facts.rows || rowTexts.length;
  const footer = rowTexts[rows - 1] || '';
  const sub = isSubListFooter(footer) || (footerCaption(footer) !== '文章列表' && isSubListTitle(rowTexts[0] || ''));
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
  // PTT's poll question (#430) comes where the pressanykey would: a route
  // declines it (entryDismissKey), and ← would land in its vote field.
  if (pollQuestion(facts)) return true;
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
  if (pollQuestion(facts)) return { dismiss: true, poll: true };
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

// The jump from inside an article: the 進板畫面 (or the poll question) it
// meets before the list, as { dismiss, poll? }; false for anything else.
export function entryDismiss(facts) {
  if (!boardEntryScreen(facts)) return false;
  return pollQuestion(facts) ? { dismiss: true, poll: true } : { dismiss: true };
}

// The key that answers the entry screen `entry` (an { dismiss, poll? } result
// of menuBoardLanding or entryDismiss): 晚點再說 for PTT's poll question,
// nothing is voted or recorded; ← for the 進板畫面, which leaves the pager and
// satisfies its pressanykey.
export function entryDismissKey(entry) {
  return entry && entry.poll ? POLL_DECLINE : KEY_LEFT;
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
// ⏎ opened the article (or the digest item) under PTT's cursor: the pager
// shows it, its status row at the bottom.
function articleOpened(facts) {
  return facts.kind === 'article' || !!parseStatusRow((facts.rowTexts || [])[facts.rows - 1] || '');
}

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
  SUPERSEDED: 'superseded',
  // locate(): two rows on PTT's page share every known fact of the row.
  AMBIGUOUS: 'ambiguous'
});

// PTT's answer to a code search it does not allow on this screen (read.c#
// select_by_aid in search results: 「此狀態下無法使用搜尋文章代碼(AID)功能」).
const REFUSED_RE = /無法使用/;

function validAddress(address) {
  if (!address) return null;
  if (address.kind === ADDRESS.HOME) return homeAddress();
  if (address.kind === ADDRESS.ARTICLE_LIST) return articleListAddress(address.board, address.anchor);
  if (address.kind === ADDRESS.ARTICLE) return articleAddress(address.board, address.aid);
  if (address.kind === ADDRESS.DIGEST) return digestAddress(address.board, address.path, address.item, address.hints);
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

// PTT's refusal box over a list: a code search it does not allow there
// (REFUSED_RE). Exported for the routes still in aid_navigation.js (#372).
export function codeSearchRefused(facts) {
  return REFUSED_RE.test(bottomRows(facts));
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
    // the title nor the footer says search results or the digest. A gem
    // directory (#325) names its board too, and is no article list.
    if (screen.pageState !== 2 || isSubListTitle(row0) || isSubListFooter(rowTexts[rows - 1] || '') ||
        isGemListTitleRow(row0)) return null;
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
    this._queueRun(run);
    return true;
  },

  // A run starts once the step on the wire has answered. A step another
  // owner's flush dropped while it was queued (flushPending, a disconnect's
  // flush) never answers: it holds no later run back.
  _queueRun: function(run) {
    if (this._inFlight && this._port.stepQueued && !this._port.stepQueued()) this._inFlight = false;
    if (this._inFlight) {
      this._waiting = run;
      return;
    }
    this._waiting = null;
    this._start(run);
  },

  _end: function(run, result) {
    if (this._run !== run) return;
    this._run = null;
    // The digest item the route was about to open was not opened.
    if (run.openingItem && !result.arrived && this._port.openingDigestItem) this._port.openingDigestItem(null);
    if (run.onEnd) run.onEnd(result);
  },

  _arrive: function(run) {
    this._end(run, { arrived: true, address: run.address, landing: run.landing, ...(run.declinedPoll ? { declinedPoll: true } : {}) });
  },

  _start: function(run) {
    if (run.locate) {
      this._locateStart(run);
      return;
    }
    const screen = this._port.screen() || {};
    const rowTexts = screen.rowTexts || [];
    const rows = screen.rows || rowTexts.length;
    if (isMainMenuRow(rowTexts[0] || '')) {
      if (run.address.kind === ADDRESS.HOME) this._arrive(run);
      else this._boardJump(run, true);
      return;
    }
    // From an article PTT shows as a board's (its footer offers 回應), s and #
    // work in the pager itself. Anything else backs out to the main menu
    // first, a digest item included: gem.c's pager is no board's.
    const gemItem = !!this._port.gemItemShown?.();
    if (run.address.kind !== ADDRESS.HOME && !gemItem && parsePagerFooterContext(rowTexts[rows - 1] || '') === 'reading') {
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
    else if (reason === 'ambiguous') why = NOT_ARRIVED.AMBIGUOUS;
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
    noteBoardEntry(run.address.board);
    this._send(
      run,
      'board',
      {
        keys: 's' + run.address.board + '\r',
        kind: 'aid-board-jump',
        slow: true,
        expect: viaMenu
          ? facts => menuBoardLanding(facts, boardLower)
          : facts => landedOnBoardList(facts, boardLower) || entryDismiss(facts)
      },
      result => {
        if (result.dismiss) this._dismissEntry(run, 0, result);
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
  _dismissEntry: function(run, round, entry) {
    const boardLower = run.boardLower;
    if (entry.poll) run.declinedPoll = true;
    this._send(
      run,
      'board-entry',
      { keys: entryDismissKey(entry), kind: 'aid-board-enter', expect: facts => menuBoardLanding(facts, boardLower) },
      result => {
        if (result.landed) this._onBoard(run, false);
        else if (round + 1 >= MAX_ENTER_DISMISS) this._fail(run, 'miss');
        else this._dismissEntry(run, round + 1, result);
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
    if (run.address.kind === ADDRESS.DIGEST) {
      this._digestEnter(run);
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
        else if (codeSearchRefused(facts)) this._closeRefused(run);
        else this._fail(run, 'miss');
      }
    );
  },

  // PTT's refusal box (read.c#select_by_aid: the message, then pressanykey)
  // over the board's list: closed like the not-found box, then refused.
  _closeRefused: function(run) {
    const boardLower = run.boardLower;
    this._send(
      run,
      'article-code',
      {
        keys: KEY_DISMISS,
        kind: 'aid-refused-dismiss',
        expect: facts => landedOnBoardList(facts, boardLower) && !pressAnyKeyUp(facts)
      },
      () => this._fail(run, 'refused')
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
    this._send(run, 'open', { keys: '\r', kind: 'aid-open', expect: articleOpened }, () => this._arrive(run));
  },

  // ---- The digest (#325, #350) ----
  // A board's digest is a directory of its gem area (bbs.c#enter_digest →
  // gem.c#a_menu): Tab from the board's full list opens it. Its address names
  // each directory below it and the item by title. At each level, one
  // verified step at a time: PTT's cursor goes to the hint number and the
  // title on its row is checked; when it differs, the one row of that title on
  // the page PTT shows is picked instead (none: 'gone'; more than one:
  // 'ambiguous'). Then → opens a directory, checked by its title row (or,
  // while 你有新信件 hides it, by rows that changed), and ⏎ opens the item.

  _digestEnter: function(run) {
    const boardLower = run.boardLower;
    this._send(
      run,
      'digest',
      { keys: '\t', kind: 'digest-enter', expect: facts => (gemListShown(facts, boardLower) ? facts : false) },
      facts => this._digestLevel(run, 0, facts)
    );
  },

  // `shown`: the gem directory PTT shows at `depth` of the address's path.
  _digestLevel: function(run, depth, shown) {
    const { path, item, hints } = run.address;
    if (depth >= path.length && item == null) return this._arrive(run);
    const dir = depth < path.length;
    const want = dir
      ? { title: path[depth], dir: true, hint: hints.path[depth] }
      : { title: item, dir: false, hint: hints.item };
    this._digestPick(run, want, shown, picked => {
      if (dir) this._digestDir(run, depth, want, picked);
      else this._digestOpen(run, picked);
    });
  },

  // PTT's cursor to the row `want` names, checked by its title.
  _digestPick: function(run, want, shown, onPicked) {
    const boardLower = run.boardLower;
    const jump = (num, onLanded) =>
      this._send(
        run,
        'digest-pick',
        {
          keys: num + '\r',
          kind: 'digest-pick',
          next: true,
          expect: facts => (gemListShown(facts, boardLower) && facts.cursorRowNum === num ? facts : false)
        },
        onLanded,
        (reason, facts) => {
          // A number PTT does not have leaves its cursor elsewhere in the
          // same directory: the title is looked for there.
          if (reason === 'miss' && gemListShown(facts, boardLower) && num === want.hint) byTitle(facts);
          else this._fail(run, reason);
        }
      );
    const byTitle = facts => {
      const rows = gemRowsTitled(facts, want);
      if (rows.length !== 1) return this._fail(run, rows.length ? 'ambiguous' : 'gone');
      jump(rows[0], landed => (cursorGemRowIs(landed, want) ? onPicked(landed) : this._fail(run, 'miss')));
    };
    if (!want.hint) return byTitle(shown);
    jump(want.hint, landed => (cursorGemRowIs(landed, want) ? onPicked(landed) : byTitle(landed)));
  },

  _digestDir: function(run, depth, want, picked) {
    const boardLower = run.boardLower;
    this._send(
      run,
      'digest-dir',
      {
        keys: KEY_RIGHT,
        kind: 'digest-dir',
        next: true,
        expect: facts => (gemListShown(facts, boardLower) && gemDirectoryOpened(facts, want.title, picked) ? facts : false)
      },
      facts => this._digestLevel(run, depth + 1, facts)
    );
  },

  // The list session is told before ⏎: it reads the item as the directory's
  // in the settle that shows it, before the step's answer is judged. A route
  // that ends before the item opened takes that back (_end).
  _digestOpen: function(run, picked) {
    if (this._port.openingDigestItem) {
      run.openingItem = true;
      this._port.openingDigestItem(picked.boardName);
    }
    this._send(run, 'digest-open', { keys: '\r', kind: 'digest-open', next: true, expect: articleOpened }, () =>
      this._arrive(run)
    );
  }
};

// ---- Digest judgements (#325, #350) ----

// A gem directory of the board PTT shows (list_session's facts name it by
// its gem list key, screen_titles.gemListKeyOfRow).
function gemListShown(facts, boardLower) {
  if (!facts || facts.kind !== 'clean-list' || !isGemListKey(facts.boardName)) return false;
  return String(gemBoardOfKey(facts.boardName) || '').toLowerCase() === boardLower;
}

// The digest's row match: a gem row is the one wanted when its title is the
// same and it is a directory or an item as wanted. Titles are compared as
// PTT's title column shows them (gem.c's announce_coldefs cuts a long one at
// the same width each time). The list's taps check PTT's cursor row with it
// too (list_session).
export function gemRowMatches(rowText, title, dir) {
  const row = parseGemListRowText(rowText);
  return !!row && row.title === title && (dir == null || row.dir === dir);
}

function cursorGemRowIs(facts, want) {
  return gemRowMatches((facts.rowTexts || [])[facts.curY], want.title, want.dir);
}

// The numbers of the rows of `want`'s title on the page PTT shows.
function gemRowsTitled(facts, want) {
  const rowTexts = facts.rowTexts || [];
  const nums = [];
  for (let r = 1; r < rowTexts.length - 1; r++) {
    if (!gemRowMatches(rowTexts[r], want.title, want.dir)) continue;
    const row = parseGemListRowText(rowTexts[r]);
    if (!nums.includes(row.num)) nums.push(row.num);
  }
  return nums;
}

// → opened the directory titled `title` from the screen `picked`: the title
// row names it (a long title may be cut there or on its row), and the rows
// below changed. While 你有新信件 hides the title, the changed rows alone,
// as → opens the row PTT's cursor was checked on.
function gemDirectoryOpened(facts, title, picked) {
  const rowsBelow = f => (f.rowTexts || []).slice(1, -1).join('\n');
  if (rowsBelow(facts) === rowsBelow(picked)) return false;
  const shown = gemTitleText(gemTitleOfKey(facts.boardName));
  if (!shown) return true;
  const want = gemTitleText(title);
  return shown === want || shown.startsWith(want) || want.startsWith(shown);
}

// ---- Row locating (#357) ----
//
//   locate(target, onEnd) → boolean   false: nothing sent (no row identity,
//                                     or a list it does not locate in)
//   target = { board, list: 'full' | 'results',
//              row,      the row identity (row_identity.js), its article
//                        `code` when known
//              lastNum,  PTT's number of the row when it was drawn: a hint
//                        where to look, never the identity (a caller with a
//                        held list subtracts the HeldList offset first)
//              act,      optional: the caller's step { keys, kind, expect,
//                        when }, or a chain of them, sent right after the row
//                        is confirmed (see _locateAct); `when()`, when given,
//                        must still hold as the step goes out
//              around }  optional: the row's context in the list the reader
//                        saw (twin_rows.js#twinContext), read only when PTT's
//                        page shows two or more rows of its identity
//   onEnd({ arrived: true, num, pinned, acted })   PTT's cursor is on the row:
//                        `num` its number in PTT now (null on a pinned row),
//                        `acted` the last act step's expect value, or null
//   onEnd({ arrived: false, reason, stoppedAt })   NOT_ARRIVED; stoppedAt
//                        'verify' | 'article-code' | 'jump' | 'scan' |
//                        'confirm' | 'act'
//
// PTT renumbers its lists (a deletion moves every later .DIR entry up; a
// search renumbers its results as articles join them), so the row is found by
// its identity and confirmed on PTT's screen before anything acts on it
// (CONCEPTS.md "Every action assumes PTT has moved"):
//   - a full list with the article code known: #<code>⏎ (read.c#select_by_aid,
//     protocol §8.1). PTT's not-found and refusal boxes are closed with Space
//     (vmsg takes exactly one key): gone, refused;
//   - otherwise lastNum⏎ with a full repaint, then the rows of that page with
//     the row's identity: one on the cursor is confirmed, one elsewhere is
//     jumped to and confirmed. Two or more (twin articles) are told apart by
//     the articles around them (twin_rows.js#pickTwin, with the caller's
//     `around`): the one picked is confirmed or jumped to the same way; when
//     none can be picked they are ambiguous (nothing is sent on either). A
//     page without one is followed by the neighbouring pages,
//     lastNum ± k·(rows − 4) for k = 1, 2: a full list looks
//     at lower numbers first (deletions lower them), search results at higher
//     ones (articles joining the results raise them). A confirm that lands on
//     another article (one more renumber) searches its page once more; one
//     that lands on a twin with its twin on the page tells them apart again.
//     A page showing one row of the identity when the reader saw twins of it
//     is looked past when the articles around that row say it is the other
//     twin (twin_rows.js#singleTwinRejected; the tapped one may be on the
//     next page): the scan goes on, and ends ambiguous rather than gone.
// Never sent: # in search results (MODE_SELECT refuses it) and ← (it leaves
// search results). Mail lists are not located: RMAIL refuses # and mail rows
// have no row identity (#351). Nor is the digest: it is a directory of the gem
// area now (see "The digest" below), whose rows have no row identity. A board list (#360) would be one more list kind here,
// verified by the board name on the cursor row, with no scan.
//
// The first step runs only on a verified screen: the port's screen when the
// queue is idle, else the answer to a \f queued behind the commands ahead
// (also sent when the idle screen shows the list's title over a footer PTT
// wrote a message on).
// Every later step goes to the head of the queue (step.next), so no command
// queued meanwhile comes between the confirmation and the caller's act.
// Each step has the list's budget, the run 4 s in all; every failure stops on
// the last verified screen and sends nothing more.
//
// locate reads PTT's screen only: never the DOM, a held list or a layer (the
// list the reader saw comes in as the target's `around`), and its command
// kinds (locate-*) read no rows into a held list (ListSession.readsListRows).

const LOCATE_LISTS = ['full', 'results'];
// The list budget (list_session's CMD_PROBE_AFTER_MS / CMD_PROBE_WINDOW_MS /
// CMD_HARD_MS): a list step answers in ~90 ms plus the 50 ms settle.
export const LOCATE_PROBE_AFTER_MS = 250;
export const LOCATE_PROBE_WINDOW_MS = 600;
export const LOCATE_HARD_MS = 1200;
export const LOCATE_RUN_MS = 4000;
// Neighbouring pages looked at in each direction.
const LOCATE_PAGES = 2;

// The numbered rows of PTT's page (rows 3..rows-2) that show the article of
// row identity `row`: [{ y, num }]. Pinned rows (no number) are left out.
export function rowsMatching(facts, row) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  const nums = pageArticleNums(rowTexts, facts ? facts.curY : -1);
  const found = [];
  for (let y = 3; y <= rows - 2; ++y) {
    if (nums[y] != null && sameRow(row, rowTexts[y]) === 'same') found.push({ y, num: nums[y] });
  }
  return found;
}

// Which of the twin articles on PTT's page (two or more rows of the identity
// `row`, rowsMatching) is the row, told apart by the list the reader
// saw, `around` (twin_rows.js#pickTwin): { y, num }, or null when nothing
// tells them apart.
function twinFound(facts, row, around) {
  const twin = pickTwin(around, pageRowKeys(facts), rowKey(row));
  return twin ? { y: twin.y, num: twin.num } : null;
}

// Whether PTT's one row of the identity `row` on its page is the other of
// twin articles the reader saw (twin_rows.js#singleTwinRejected): the page is
// then looked past as one without the row. Rows the reader saw no twin of
// are never checked.
function otherTwinShown(facts, row, around) {
  const key = rowKey(row);
  return twinsSeen(around, key) && singleTwinRejected(around, pageRowKeys(facts), key);
}

// row_identity.js's key: author|date|title.
const rowKey = row => row.key || row.author + '|' + (row.date || '') + '|' + row.title;

// PTT's numbered rows top to bottom, keyed by row identity: [{ y, num, key }].
function pageRowKeys(facts) {
  const rowTexts = facts.rowTexts || [];
  const nums = pageArticleNums(rowTexts, facts.curY);
  const page = [];
  for (let y = 3; y <= (facts.rows || rowTexts.length) - 2; ++y) {
    if (nums[y] == null) continue;
    const id = rowIdentity(rowTexts[y]);
    page.push({ y, num: nums[y], key: id ? id.key : null });
  }
  return page;
}

const SUB_TITLE_RE = /(系列|文摘)《[^》]*》\s*$/;

// Which list of the board `boardLower` the title row shows: 'results' by its
// tail (menu.c#showtitle), 'full' without one (the tail can be omitted with a
// long board description), null for another board, no article list title or
// the 文摘 tail (no article list any more). Under the legacy caption 文章選讀
// only the title tells search results from the full list.
export function titleList(row0, boardLower) {
  const key = parseBoardKey(row0 || '');
  if (key == null) return null;
  const name = boardNameFromKey(key);
  const tail = SUB_TITLE_RE.exec(row0 || '');
  if (tail && tail[1] === '文摘') return null;
  const list = tail ? 'results' : 'full';
  // A sub list's title names its board; a full list's may omit it.
  if (name == null) return list === 'full' ? list : null;
  return name.toLowerCase() === boardLower ? list : null;
}

// The list of the board PTT shows with its footer up ('full', 'results'), or null: another board, a prompt or box over the list, another
// screen. The caption decides where it can (the new captions), the title
// tail where it cannot (the legacy 文章選讀).
function listShown(facts, boardLower) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  const footer = rowTexts[rows - 1] || '';
  if (!isArticleListFooter(footer)) return null;
  const byTitle = titleList(rowTexts[0], boardLower);
  if (!byTitle) return null;
  const caption = footerCaption(footer);
  if (caption === '文摘列表') return null;
  if (caption === '系列文章') return 'results';
  if (caption === '文章列表') return byTitle === 'full' ? 'full' : null;
  return byTitle;
}

// The list of `board` the terminal buffer `buf` shows now ('full',
// 'results'), or null, judged as locate judges PTT's answers (listShown): a
// list an article is held over (article_hold.js#listBelow,
// aid_navigation#openRow) is the list locate looked through.
export function boardListOnScreen(buf, board) {
  if (!buf || !board || typeof buf.getRowText !== 'function') return null;
  const rowTexts = [];
  for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
  return listShown({ rowTexts, rows: buf.rows }, String(board).toLowerCase());
}

// PTT's cursor parked on an entry row of the board's list `list`, as a
// number jump leaves it: the old server leaves the footer blank after the
// jump, even through the \f repaint (protocol §4 ✚, §6 M1), so a blank
// footer counts and the title tells the list.
function parkedOn(facts, boardLower, list) {
  if (!facts || facts.curY < 3 || facts.curY > facts.rows - 2 || (facts.curX != null && facts.curX > 1)) return false;
  const rowTexts = facts.rowTexts || [];
  if (!(rowTexts[facts.rows - 1] || '').trim()) {
    // Without its tail the title of search results reads like the full
    // list's; a number jump never leaves the list it was sent on.
    const byTitle = titleList(rowTexts[0], boardLower);
    return byTitle === list || byTitle === 'full';
  }
  return listShown(facts, boardLower) === list;
}

// The probes after the first page: { num, dir } nearest first, in the
// direction the list's numbers move first.
function probeNums(lastNum, pageRows, list) {
  const first = list === 'results' ? 1 : -1;
  const out = [];
  for (const dir of [first, -first]) {
    for (let k = 1; k <= LOCATE_PAGES; ++k) {
      const num = lastNum + dir * k * pageRows;
      if (num >= 1) out.push({ num, dir });
    }
  }
  return out;
}

function locateRun(target, onEnd) {
  if (!target || LOCATE_LISTS.indexOf(target.list) < 0) return null;
  if (typeof target.board !== 'string' || !BOARD_RE.test(target.board)) return null;
  const row = target.row || null;
  const code = row && isAidc(row.code) ? row.code : null;
  const known = !!(row && row.author && row.title);
  const lastNum = Number.isSafeInteger(target.lastNum) && target.lastNum > 0 ? target.lastNum : null;
  const byCode = target.list === 'full' && !!code;
  if (!byCode && (!known || lastNum == null)) return null;
  const act = target.act ? [].concat(target.act) : [];
  if (act.some(step => !step || typeof step.keys !== 'string' || !step.keys || typeof step.expect !== 'function'))
    return null;
  return {
    locate: true,
    board: target.board,
    boardLower: target.board.toLowerCase(),
    list: target.list,
    row,
    code: byCode ? code : null,
    lastNum,
    act,
    around: target.around || null,
    onEnd: onEnd || null,
    step: null,
    deadline: 0,
    sent: 0,
    probes: null,
    pages: null,
    lastProbe: null,
    // A page showed the other of twin articles the reader saw (otherTwinShown).
    otherTwin: false
  };
}

Object.assign(PageRoute.prototype, {
  locate: function(target, onEnd) {
    const run = locateRun(target, onEnd);
    if (!run) return false;
    if (this._run) this._end(this._run, { arrived: false, reason: NOT_ARRIVED.SUPERSEDED, stoppedAt: this._run.step });
    this._run = run;
    this._queueRun(run);
    return true;
  },

  _locateEnd: function(run, reason, stoppedAt) {
    this._end(run, { arrived: false, reason, stoppedAt: stoppedAt || run.step });
  },

  _locateStart: function(run) {
    run.deadline = Date.now() + LOCATE_RUN_MS;
    run.step = 'verify';
    if (!this._port.connected()) return this._locateEnd(run, NOT_ARRIVED.DISCONNECTED);
    if (this._port.idle && this._port.idle()) {
      const screen = this._port.screen() || {};
      if (this._locateVerified(run, screen)) return this._locateFirst(run, screen);
      // Only the list's title, header and rows: PTT wrote a row over its
      // footer since (a waterball, a broadcast). Its repaint is verified.
      if (titleList((screen.rowTexts || [])[0], run.boardLower) !== run.list)
        return this._locateEnd(run, NOT_ARRIVED.UNEXPECTED);
    }
    // Commands ahead of the run may still move PTT: verify what they leave.
    this._locateSend(
      run,
      'verify',
      { keys: '\f', kind: 'locate-verify', fullRepaint: false, expect: facts => this._locateVerified(run, facts) && facts },
      facts => this._locateFirst(run, facts)
    );
  },

  _locateVerified: function(run, facts) {
    const rows = (facts && facts.rows) || 0;
    return listShown(facts, run.boardLower) === run.list && facts.curY >= 3 && facts.curY <= rows - 2;
  },

  _locateFirst: function(run, facts) {
    if (run.code) return this._locateCode(run);
    run.probes = probeNums(run.lastNum, (facts.rows || 24) - 4, run.list);
    run.pages = [];
    this._locateJump(run, 'jump', run.lastNum);
  },

  // One step of the run: the list budget, cut to what is left of the run;
  // every step after the first goes to the head of the queue.
  _locateSend: function(run, name, step, onDone, onFail) {
    const left = run.deadline - Date.now();
    if (left <= 0) {
      run.step = name;
      return this._locateEnd(run, NOT_ARRIVED.TIMEOUT);
    }
    const hard = Math.min(LOCATE_HARD_MS, left);
    step.timing = { soft: Math.min(LOCATE_PROBE_AFTER_MS, hard), probe: LOCATE_PROBE_WINDOW_MS, hard };
    step.next = run.sent++ > 0;
    this._send(run, name, step, onDone, onFail);
  },

  // #<code>⏎ on the full list (read.c#select_by_aid).
  _locateCode: function(run) {
    const boardLower = run.boardLower;
    this._locateSend(
      run,
      'article-code',
      {
        keys: '#' + run.code + '\r',
        kind: 'locate-code',
        expect: facts => {
          if (!aidSearchLanded(facts)) return false;
          const name = boardNameFromKey(facts.boardName);
          return name == null || name.toLowerCase() === boardLower ? facts : false;
        }
      },
      facts => {
        const text = (facts.rowTexts || [])[facts.curY] || '';
        // The code landed: the row's facts can only tell it is another article.
        if (sameRow({ ...run.row, code: null }, text) === 'other') return this._locateEnd(run, NOT_ARRIVED.UNEXPECTED);
        const num = facts.cursorRowNum != null ? facts.cursorRowNum : pageArticleNums(facts.rowTexts || [], facts.curY)[facts.curY];
        this._locateConfirmed(run, num != null ? num : null, num == null && isPinnedListRow(text));
      },
      (reason, facts) => {
        if (reason !== 'miss') this._fail(run, reason);
        else if (notFoundBox(facts)) this._locateCloseBox(run, NOT_ARRIVED.GONE);
        else if (codeSearchRefused(facts)) this._locateCloseBox(run, NOT_ARRIVED.REFUSED);
        else this._locateEnd(run, NOT_ARRIVED.UNEXPECTED);
      }
    );
  },

  // Closes PTT's not-found or refusal box over the full list with Space and
  // ends `reason` once the list is back.
  _locateCloseBox: function(run, reason) {
    this._locateSend(
      run,
      'article-code',
      {
        keys: KEY_DISMISS,
        kind: 'locate-box',
        expect: facts => listShown(facts, run.boardLower) === 'full' && !pressAnyKeyUp(facts)
      },
      () => this._locateEnd(run, reason)
    );
  },

  // <num>⏎ with a full repaint: PTT's cursor on that number (or the last row
  // when there is no such number), then the page looked at for the row.
  _locateJump: function(run, name, num) {
    this._locateSend(
      run,
      name,
      { keys: num + '\r', kind: 'locate-' + name, expect: facts => parkedOn(facts, run.boardLower, run.list) && facts },
      facts => this._locateScan(run, facts)
    );
  },

  _locateScan: function(run, facts) {
    let found = rowsMatching(facts, run.row);
    if (found.length > 1) {
      const twin = twinFound(facts, run.row, run.around);
      if (!twin) return this._locateEnd(run, NOT_ARRIVED.AMBIGUOUS);
      found = [twin];
    } else if (found.length === 1 && otherTwinShown(facts, run.row, run.around)) {
      run.otherTwin = true;
      found = [];
    }
    if (found.length === 1) {
      if (found[0].y === facts.curY) return this._locateConfirmed(run, found[0].num, false);
      return this._locateConfirm(run, found[0].num, false);
    }
    this._locateScanOn(run, facts);
  },

  // A page without the row: the next neighbouring page is looked at. When
  // none is left the row is gone, or ambiguous once a page showed the other
  // of twin articles the reader saw (otherTwinShown).
  _locateScanOn: function(run, facts) {
    // A page looked at already (a probe past the list's end lands on its
    // last page): the pages further that way are no different.
    const top = pageArticleNums(facts.rowTexts || [], facts.curY).find(n => n != null);
    if (run.pages.indexOf(top) >= 0 && run.lastProbe) {
      const dir = run.lastProbe.dir;
      run.probes = run.probes.filter(p => p.dir !== dir);
    } else run.pages.push(top);
    const next = run.probes.shift();
    if (!next) return this._locateEnd(run, run.otherTwin ? NOT_ARRIVED.AMBIGUOUS : NOT_ARRIVED.GONE);
    run.lastProbe = next;
    this._locateJump(run, 'scan', next.num);
  },

  // The row seen at `num` elsewhere on the page: the cursor goes there and
  // the row under it is checked again. `again`: this is the second confirm.
  _locateConfirm: function(run, num, again) {
    this._locateSend(
      run,
      'confirm',
      { keys: num + '\r', kind: 'locate-confirm', expect: facts => parkedOn(facts, run.boardLower, run.list) && facts },
      facts => {
        const found = rowsMatching(facts, run.row);
        // Twin articles on the page: the one under the cursor is confirmed
        // only when it is the one told apart as the row.
        if (found.length > 1) return this._locateConfirmTwin(run, facts, again);
        // The one row shown is the other of twin articles the reader saw:
        // the scan goes on past this page.
        if (found.length === 1 && otherTwinShown(facts, run.row, run.around)) {
          run.otherTwin = true;
          return this._locateScanOn(run, facts);
        }
        if (sameRow(run.row, (facts.rowTexts || [])[facts.curY] || '') === 'same') {
          const nums = pageArticleNums(facts.rowTexts || [], facts.curY);
          return this._locateConfirmed(run, nums[facts.curY] != null ? nums[facts.curY] : num, false);
        }
        if (again) return this._locateEnd(run, NOT_ARRIVED.UNEXPECTED);
        // PTT renumbered once more: its page is searched once more.
        if (!found.length) return this._locateEnd(run, NOT_ARRIVED.GONE);
        if (found[0].y === facts.curY) return this._locateConfirmed(run, found[0].num, false);
        this._locateConfirm(run, found[0].num, true);
      }
    );
  },

  // A confirm's page with twin articles of the row (twinFound): the
  // twin told apart under the cursor is confirmed, one elsewhere is jumped to
  // once more (not after a second confirm).
  _locateConfirmTwin: function(run, facts, again) {
    const twin = twinFound(facts, run.row, run.around);
    if (!twin) return this._locateEnd(run, NOT_ARRIVED.AMBIGUOUS);
    if (twin.y === facts.curY) return this._locateConfirmed(run, twin.num, false);
    if (again) return this._locateEnd(run, NOT_ARRIVED.UNEXPECTED);
    this._locateConfirm(run, twin.num, true);
  },

  // PTT's cursor is on the row. The caller's act goes out now, from this
  // answer's callback, at the head of the queue.
  _locateConfirmed: function(run, num, pinned) {
    run.found = { num, pinned };
    this._locateAct(run, 0, null);
  },

  // The act, step by step: each step goes out only on the previous one's
  // verified answer, so a caller can check the row once more before its key
  // (#360: delete reads the article code from PTT's Q box first).
  _locateAct: function(run, i, acted) {
    if (i >= run.act.length) {
      this._end(run, { arrived: true, num: run.found.num, pinned: run.found.pinned, acted });
      return;
    }
    const step = run.act[i];
    // The caller no longer wants it (the reader left the page the open was
    // for, next_article.js#abandon): nothing more is sent.
    if (step.when && !step.when()) return this._locateEnd(run, NOT_ARRIVED.SUPERSEDED, 'act');
    this._locateSend(
      run,
      'act',
      { keys: step.keys, kind: step.kind || 'locate-act', fullRepaint: step.fullRepaint, expect: step.expect },
      value => this._locateAct(run, i + 1, value)
    );
  }
});

// Each step keeps the command kind the article-code jump has always used,
// so the queue's other owners (and the specs) see the same commands.
//
// The production port: the shared command queue (one command in flight, each
// answer judged on a full repaint), the terminal buffer, and the core's
// connection state. post(): the article PTT shows, by its URL line or the
// last verified landing (AidNavigation.currentPostAid). openingDigestItem:
// the list session reads the item over its directory (list_session.noteGemRoute).
export function commandQueuePort({ queue, buf, post, connected, openingDigestItem, gemItemShown }) {
  let lastStep = null;
  return {
    openingDigestItem(key) {
      if (openingDigestItem) openingDigestItem(key);
    },
    gemItemShown() {
      return !!(gemItemShown && gemItemShown());
    },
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
    idle() {
      return !!queue.idle;
    },
    // step.next: at the head of the queue (a later step of a run);
    // step.timing { soft, probe, hard }: a budget of its own;
    // step.fullRepaint false: the keys alone, without the \f.
    send(step, handlers) {
      const timing = step.timing || null;
      const enqueue = step.next && queue.enqueueNext ? queue.enqueueNext : queue.enqueue;
      lastStep = {
        keys: step.keys,
        kind: step.kind,
        fullRepaint: step.fullRepaint !== false,
        timeoutMs: timing ? timing.soft : step.slow ? BOARD_PROBE_AFTER_MS : STEP_PROBE_AFTER_MS,
        probeTimeoutMs: timing ? timing.probe : STEP_PROBE_WINDOW_MS,
        hardTimeoutMs: timing ? timing.hard : step.slow ? BOARD_HARD_MS : STEP_HARD_MS,
        expect: (snapshot, facts) => step.expect(facts),
        onDone: value => handlers.done(value),
        onFail: (reason, facts) => handlers.fail(reason, facts),
        onFlushed: () => handlers.fail('flushed')
      };
      enqueue.call(queue, lastStep);
    },
    // Whether the last step sent is still in flight or queued: a flush can
    // drop a queued one without calling it back.
    stepQueued() {
      return !!lastStep && (!queue.holds || queue.holds(lastStep));
    }
  };
}

export default PageRoute;
