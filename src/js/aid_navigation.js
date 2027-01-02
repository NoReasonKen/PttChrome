// Click-to-navigate for PTT article-code (AID) links in easy reading.
//
// Clicking a "#1gIeu-3A" link (detected by aid_parse.js, rendered by
// Row/LinkSegmentBuilder) drives the native key sequence a user would type:
//   s <board> ⏎   (board jump — works from INSIDE the article too, so no
//                  leave-article step is needed; always taken, even for the
//                  same board: one code path, and the s-search is forgiving)
//   # <aid> ⏎     (AID search — cursor lands on the target row)
//   ⏎             (open the article)
//
// …but ONLY when the pager is in currstat == READING. mbbsd/more.c:102-112 gates
// both s (RET_SELECTBRD) and # (RET_SELECTAID) on it, so inside a 站內信
// (currstat == RMAIL) they are DONOTHING and "s<board>\r" gets eaten KEY BY KEY
// as pager hotkeys instead (Y=回信給所有人, X/%=推文, T=改標題, E=編輯…) — a
// misfire, not just a no-op (回報實錄 ptt-debug-20260813: 畫面直接跳到另一封信).
// So the sequence is preceded by an ESCAPE preamble whenever the footer does not
// prove READING (parsePagerFooterContext, single-directional — see string_util):
//   ← × n         (back out one level per press until 【主功能表】)
// 主功能表 is the only safe place to resume from: mbbsd/menu.c:498 routes s in
// MMENU/TMENU/XMENU to ReadSelect() → do_select() → a real board entry, whereas
// mbbsd/board.c:1902's s (看板列表/我的最愛/分類看板) is a SEARCH that only moves
// the cursor. The price is that ReadSelect() calls Read(), which shows the board's
// 進板畫面 + pressanykey on this session's first entry (mbbsd/bbs.c:4482-4492) —
// the in-article path never does (more.c:177 calls Select() alone) — so the
// via-menu board jump also dismisses those. See _enqueueBoardJump.
// Each step is a serialized CommandQueue command completed by CONTENT (an
// expect over the settle facts), exactly like list_session's transactions.
// While the sequence runs, user input is blocked (`active` is checked at the
// term_view/pttchrome input entry points) and the REAL native screen is
// mirrored live: the article easy reading enters functionMode, and an engaged
// list session is parked in its own functionMode via beginExternalNavigation()
// so its reducer stays out of the way (clean-list settles stay; the final
// article settle takes the normal handoff).
//
// Failures are visible, never silently retried (v5 convention): any step's
// onFail unlocks input, flashes a banner and leaves the native screen as-is —
// the easy-reading/list state machines self-converge from whatever shows.

// Going BACK (the same machinery in reverse)
// ------------------------------------------
// PTT keeps no jump origin, so "back" is a SECOND navigation replayed from an
// anchor captured before we left — exactly BePTT's design (a stack of key
// sequences, replayed on the back press), except every step is verified by
// content here instead of being sent blind. The stack lives in nav_history.js;
// the only difference between a forward jump and a back run is the middle step
// (_enqueueMiddle): #<aid>, or nothing at all (stop on the list).
//
// Where the user is (article reading position, the list behind the article) comes
// from the reading record (reading_record.js, docs/reading-record.md): it is
// frozen the moment the mirrors go up, so the capture order no longer matters for
// the scroll position. The ARTICLE anchor (chooseAnchor) still reads live
// list/article state and must run before _begin().
//
// Only an AID ever opens an article on the way back — never an article number
// (shifts on deletion, separate space inside a `/` search list). Opening the
// WRONG article is far worse than stopping on the list. So every forward jump
// that has a board tries to learn the AID (free URL line, else Q) — see _begin.

import { noteBoardEntry } from './board_identity';
import { parseStatusRow, parsePagerFooterContext } from './string_util';
import { NavHistory, chooseAnchor } from './nav_history';
import {
  parsePostInfoAid,
  parseArticleUrlLine,
  parsePostInfoUrl,
  parsePostInfoBox,
  isCrossPostHeaderLine
} from './aid_parse';
import { aidPostTime, isAidc } from './aid_codec';
import { articleContextFromListRow } from './comment_parse';
import { parseListEntry } from './agent_parse';
import { boardNameFromKey, parseBoardKey, parseBoardName, sameBoard } from './screen_titles';
import { HINT_ERROR } from './status_hint';
import { resolveDismiss } from './screen_dismiss';
import { recordFor } from './reading_record';
import { articlePresented } from './article_hold';
import { clearSearchResultsContext, recordSearchResults, validateSearchResultsContext } from './search_results_context';
import { repeatSearch } from './repeat_search';
import { PAGE, backPastRevealed } from './page_stack';
import { ADDRESS, articleAddress, articleListAddress } from './page_address';
import { rowIdentity } from './row_identity';
import { reportBug } from './bug_event';
import { i18n } from './i18n';
import { pollHint } from './board_note_skip';
import { shownLocalPage } from './input_page';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
// The landing judgements of the route's steps live in the route module
// (page_route.js); the other routes here and their callers share them.
import {
  AID_NOT_FOUND_RE,
  KEY_LEFT,
  MAX_ENTER_DISMISS,
  MAX_ESCAPE_STEPS,
  PRESS_ANY_KEY_RE,
  aidSearchLanded,
  boardEntryScreen,
  codeSearchRefused,
  entryDismiss,
  entryDismissKey,
  isMainMenuRow,
  isSubListTitle,
  landedOnBoard,
  landedOnBoardList,
  menuBoardLanding,
  screenSignature,
  boardListOnScreen,
  NOT_ARRIVED
} from './page_route';
export {
  AID_NOT_FOUND_RE,
  KEY_LEFT,
  MAX_ENTER_DISMISS,
  MAX_ESCAPE_STEPS,
  aidSearchLanded,
  boardEntryScreen,
  isMainMenuRow,
  isSubListTitle,
  landedOnBoard,
  landedOnBoardList,
  menuBoardLanding,
  screenSignature
};

const ARTICLE_JUMP_SOURCE = 'articleAidJump';

// The `Q` of the post-info transaction (AidNavigation.queryPostAid), also sent
// by the article information over the easy-reading list (post_info.js) as a
// step of the list's own sequence. The three non-obvious constraints — no
// fullRepaint, a pressanykey tail IS the answer "this post has no AID", and
// the box may only be dismissed with KEY_DISMISS (the caller's job) — exist in
// this one place. The answer is { info, box }: info { aid, board } (board may
// be null) or null. opts.wholeBox: wait for the box's closing pressanykey and
// answer with the whole box too (aid_parse.parsePostInfoBox; null with no
// box), not as soon as the AID line shows.
export function postInfoQueryStep(opts) {
  const wholeBox = !!(opts && opts.wholeBox);
  return {
    keys: 'Q',
    // NO fullRepaint: the appended \f would be eaten by view_postinfo's
    // closing pressanykey() and the box would be gone by the time the screen
    // settles — we would read the list back instead of the AID.
    fullRepaint: false,
    expect: function(snapshot, facts) {
      const lastRow = facts.rowTexts[facts.rows - 1] || '';
      const pressed = PRESS_ANY_KEY_RE.test(lastRow);
      if (wholeBox && !pressed) return false;
      let info = null;
      let fromUrl = null;
      for (let r = 0; r < facts.rowTexts.length; ++r) {
        if (!info) info = parsePostInfoAid(facts.rowTexts[r]);
        if (!fromUrl) fromUrl = parsePostInfoUrl(facts.rowTexts[r]);
      }
      // 同一個框的第二列（bbs.c:3713）帶著完整網址。currboard 為空時第一列的
      // 板名會印「不明」（bbs.c:3701），網址裡的看板卻一直是對的 ⇒ 補得回來。
      if (info && !info.board && fromUrl)
        info = { aid: info.aid, board: fromUrl.board };
      if (!info && fromUrl) info = fromUrl;
      if (wholeBox) return { info: info, box: parsePostInfoBox(facts.rowTexts) };
      if (info) return { info: info };
      // Box is up but this post has no AID (bbs.c:3707 prints a bare frame
      // line). A real answer — stop waiting and move on without an upgrade.
      return pressed ? { info: null } : false;
    }
  };
}

// `<編號>⏎` 落地：與 list_session open-jump 同一個停靠指紋（舊 server 跳號後底列留空
// ⇒ 不要求 clean-list，見 protocol §4 ✚）。
export function numJumpLanded(facts, num) {
  if (!facts || facts.boardName == null) return false;
  return (
    facts.cursorRowNum === num &&
    facts.curY >= 3 &&
    facts.curY <= facts.rows - 2 &&
    facts.curX <= 1
  );
}

// End 落地：游標停在條目區的**最後一個非空列**（read.c 的 End ＝ last_line，置底文
// 排在一般文章之後，所以停在最後一篇置底或最後一篇文章）。這張畫面之後才有
// 「最新文章」可讀。
// 板尾畫面上置底文所在的螢幕列（由上而下）。判準與 agent_parse.parseListEntry 的
// pinned 同一支 ⇒ agent 列表回傳的 pinned[index] 與這裡的第 index 列是同一篇。
export function pinnedRowsOnScreen(facts) {
  const out = [];
  if (!facts) return out;
  const rowTexts = facts.rowTexts || [];
  for (let r = 3; r <= facts.rows - 2; ++r) {
    const e = parseListEntry(rowTexts[r] || '');
    if (e && e.pinned) out.push(r);
  }
  return out;
}

export function endLanded(facts) {
  if (!facts || facts.boardName == null) return false;
  const rows = facts.rows;
  if (facts.curY < 3 || facts.curY > rows - 2 || facts.curX > 1) return false;
  const rowTexts = facts.rowTexts || [];
  const lastRow = rowTexts[rows - 1] || '';
  if (AID_NOT_FOUND_RE.test(lastRow) || PRESS_ANY_KEY_RE.test(lastRow)) return false;
  if (!(rowTexts[facts.curY] || '').trim()) return false;
  for (let r = facts.curY + 1; r <= rows - 2; ++r) {
    if ((rowTexts[r] || '').trim()) return false;
  }
  return true;
}

// Progress banner lifetime; success or failure replaces it. A jump on a slow PTT
// outlives it.
const PROGRESS_HINT_MS = 8000;

// Dismisses the Q post-info box's pressanykey() (= vmsg(NULL), which consumes
// exactly ONE key — mbbsd/vtuikit.c:439-455).
//
// It CANNOT be \f: Ctrl-L is swallowed by mbbsd/io.c#system_key_hook (:196-203)
// which answers KEY_INCOMPLETE, and vkey() loops on that (:432-434) — the byte
// never reaches any key handler, it only forces a redraw. That is precisely why
// \f is a safe universal probe everywhere else, and precisely why it can never
// dismiss a pressanykey (live-verified 2026-08-15: the box stayed up, the
// following 's' was eaten as the dismissal and the board name was then typed
// into the pager as hotkeys — 'h' 說明 / 'a' 作者下一篇).
//
// Space is inert for us on both possible screens: page-down on the article list
// we are about to leave anyway, page-down in the pager if the box never came up.
// ← must NOT be used: leaking one to the list would leave the board.
const KEY_DISMISS = ' ';

// A row only the Q box holds (mbbsd/bbs.c#view_postinfo): its code line, or
// the price line (or what takes its place) every box ends with. A 進板畫面 may
// draw a frame of its own, so the frame alone does not tell.
const POST_INFO_PRICE_RE = /^\s*│\s*(這一篇文章值|特殊文章，無價格記錄|價值:|匿名文章|投票限制\()/;

function postInfoBoxShown(rowTexts) {
  return rowTexts.some(text => /^\s*│/.test(text || '') &&
    (!!parsePostInfoAid(text) || POST_INFO_PRICE_RE.test(text)));
}

// Enter on an article row landed in the article. Some posts open straight
// onto a short page whose bottom row is the reading status row even if the
// classifier hesitates: that counts too.
function articleLanded(facts) {
  if (facts.kind === 'article') return true;
  return !!parseStatusRow((facts.rowTexts || [])[facts.rows - 1] || '');
}

// One navigation run, threaded through every step instead of the old
// (aid, board, boardLower, …) parameter chain:
//   target: where we are going — a forward jump's { board, kind:'aid', aid },
//           or a nav_history anchor when going back
//   boardLower: the case-insensitive board comparison key (landing expects)
//   dir: 'forward' (an AID link click) | 'refresh' | 'goto' | 'reopen' |
//        'return'. Back and reconnect recovery bring PTT to a page address
//        through the page route instead (page_route.js, #353).
// Only `target.kind` decides the middle step (_enqueueMiddle); everything else
// — the escape preamble, the board jump, the 進板畫面 dismissals, the final ⏎ —
// is shared byte for byte between the two directions.
function makeRun(target, dir) {
  return {
    target: target,
    boardLower: String(target.board).toLowerCase(),
    dir: dir
  };
}

// A digest address (#325) of an item, read in gem.c's pager.
function digestItem(address) {
  return address.kind === ADDRESS.DIGEST && address.item != null;
}

// A page route that stopped at the code search because PTT answered with
// something other than the article: the post is gone (or PTT would not
// search there). Back and reconnect recovery both stop on the board's list.
function missedAtCode(result) {
  return result.stoppedAt === 'article-code' &&
    (result.reason === 'gone' || result.reason === 'refused' || result.reason === 'unexpected');
}

// The failure text of a page route that did not arrive, worded as each step
// of the article-code jump has always worded it.
function routeFailure(result, address) {
  if (result.reason === 'disconnected' || result.reason === 'superseded') return '畫面已變更';
  const why = result.reason === 'timeout' ? 'timeout' : 'miss';
  if (address.kind === ADDRESS.DIGEST) {
    if (result.reason === 'gone') return '精華區裡找不到這一頁（' + address.board + '）';
    if (result.reason === 'ambiguous') return '精華區裡有同名的項目，認不出是哪一個（' + address.board + '）';
    if (String(result.stoppedAt).startsWith('digest')) return '回不到精華區（' + address.board + '，' + why + '）';
  }
  switch (result.stoppedAt) {
    case 'escape':
      return '退不回主功能表（' + why + '）';
    case 'board':
      return '切換看板 ' + address.board + ' 失敗（' + why + '）';
    case 'board-entry':
      return '進入看板 ' + address.board + ' 失敗（' + why + '）';
    case 'leave-results':
      return '離開搜尋結果失敗（' + why + '）';
    case 'article-code':
      return why === 'miss' ? '找不到文章 #' + address.aid : 'AID 搜尋逾時';
    default:
      return '開啟文章失敗（' + why + '）';
  }
}

// 外部帶進來的連結（startExternal）的返回錨，取自閱讀紀錄的書籤。純函式。
//   - 文章列表（完整列表，看得出板名）⇒ 看板錨：返回＝`s<板>` 停在列表，列表好讀
//     依錨上的 list 還原視野（原生列表則由 pttbbs 的 getkeep 把游標留在原處）。
//   - 搜尋結果／文摘（獨立編號空間）、主功能表、看板列表 ⇒ 沒有可回的地方（null）。
//   - 跳往同一個板 ⇒ null：`#<aid>` 會覆寫這個板的 getkeep 游標，錨會說謊
//     （nav_history.chooseAnchor 同一條理由）。
export function externalOriginAnchor(bm, targetBoard) {
  const list = bm && bm.list;
  if (!list || list.mode !== 'plain') return null;
  const board = boardNameFromKey(list.board);
  if (!board) return null;
  if (targetBoard && String(targetBoard).toLowerCase() === board.toLowerCase()) return null;
  return {
    kind: 'board',
    board: board,
    aid: null,
    lineIndex: null,
    label: board + ' 看板',
    list: list
  };
}

export function AidNavigation(core, view, termBuf, queue, history) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;
  this._history = history || new NavHistory();
  // A route started now is the reconnect's own: see reconnectRoute.
  this._reconnectRoute = false;
  // True while the key sequence is in flight — input entry points check this
  // (term_view.onKeyDown / App.onMouse_click / wheel) and swallow everything.
  this.active = false;
  // active 期間 serialized_op_gate 給使用者的提示字；null ＝預設的「AID 跳文中」。
  this.opHint = null;
  // 目前這一輪是 refresh()（失敗訊息與收尾不同於跳文）。
  this._refreshing = false;
  // The startResume() run under way (resuming after a disconnect): { quiet },
  // or false.
  this._resuming = false;
  // The run started over an easy-reading article (see _fail).
  this._overArticle = false;
  // The run goes on to an article (endsInArticle).
  this._toArticle = false;
  // One-shot: swallow the leaveCurrentPost our own landing causes (noteLeftPost).
  this._ownedLeave = false;
  // 指定看板挑板中的 token（preparePicked → continuePicked／reopenPicked／endPicked）：
  // 期間背景 `s` prompt 造成的離開文章／列表 settle 不清返回堆疊。
  this._picking = null;
  // findLocalPostAid 的增量掃描游標（見該函式）。
  this._urlScanRow = 0;
  this._urlScanLen = 0;
  this._urlScanHit = null;
  this._urlScanForwarded = false; // 掃到轉錄標頭了：之後的網址都不是本篇
  // 這一輪的結束回呼（只有 agent 工具會給，見 startBoard）。
  this._onRunEnd = null;
  this._jumpPresentation = null;
  // The run in flight reports its end to its caller alone (selectArticle's quiet).
  this._quietEnd = false;
  // Gives what the list the run in flight started over says when PTT does not answer.
  this._listFailure = null;
  // The walk back under a page a missing article left in place (#461):
  // `_missedBack` while it starts, `_quietBack` while it runs.
  this._missedBack = false;
  this._quietBack = false;
  // The openRow run whose row PageRoute.locate looks for now, or null.
  this._locating = null;
  // The reader left the page the run in flight opens an article for
  // (abandon): it opens nothing more.
  this._abandoned = false;
  // The run in flight opens a list row in the reader's place (openRow): its
  // failure says the switch failed, not a jump by code.
  this._switching = false;
  // The openRow run whose results' search runs again now, or null.
  this._searching = null;
  // The page the run in flight was asked for on, when it is no article
  // (startExternal): { home, aid }, `home` its dashboard or null (_keepPage).
  this._askedOn = null;
  // The easy-reading article the run in flight was started from: { board, aid,
  // bookmark, failLabel }, or null while its code is not known (_leaveArticle).
  this._leftArticle = null;
}

AidNavigation.prototype = {
  _hint: function(msg, ms, level) {
    if (this._view.flashListHint) this._view.flashListHint(msg, ms || 4000, level);
  },

  // extra: fields the run's end result carries besides { ok: false, error }
  // (`missed`: PTT answered that no such article is there). `stays`: the
  // reader's page stays shown (a digest page, #325; as does a page the app
  // holds itself, #546), so the message speaks of no native screen; it is not
  // part of the result.
  // `notice`: the message the reader sees in place of the failure's own
  // wording (openRow's row not found); `bug`: false when the caller reported
  // the event itself, or it is no bug; `quiet`: the notice is not shown, the
  // caller speaks (next_article.js skipping a row PTT no longer lists).
  _fail: function(msg, failExtra) {
    const { stays = false, notice = null, bug = true, quiet = false, ...extra } = failExtra || {};
    // Before the run ends, which draws the screen PTT is on.
    const onList = !this._askedOn?.home;
    const kept = !extra.missed && this._keepPage(msg);
    this.active = false;
    this.opHint = null;
    // 停在哪裡都一樣：把列表 session 的外部 hold 交回靜置探針（否則列表好讀會
    // 卡在原生鏡像直到下一次開文）。身後的列表紀錄留著，回到同一份列表時還原。
    // An abandoned run's sessions stay parked under the article held for the
    // Back (abandon): leaving the hold releases them.
    // A jump the list keeps its page for (selectArticle) holds the list with
    // its message when PTT did not get back to it.
    // A list kept stays held: what brings PTT back to it releases it, and until
    // then it sends nothing to a PTT whose screen nobody knows.
    if (!this._abandoned && !(kept && onList) && recordFor(this._core).releaseExternal(kept ? undefined : extra.landed ? { landed: true, unchanged: true }
      : this._listFailure ? { failed: { reason: msg, message: this._listFailure() } } : undefined)) extra.held = true;
    // A run started over an easy-reading article leaves the reader on it, held
    // (#209): the frames it held still show that article. Elsewhere PTT's
    // screen is shown as it is.
    const overArticle = this._overArticle;
    this._overArticle = false;
    // An open of a list row (openRow) switches the article the reader reads:
    // its failure says so, whatever step failed.
    const switching = this._switching;
    const failed = (what) => {
      if (this._quietEnd || kept || extra.held) return;
      if (overArticle) {
        // A refresh brings PTT back to that article (retryRecovery).
        if (this._leftArticle) this._recovery = this._leftArticle;
        const text = notice || (switching ? i18n('openRow_failedHeld').replace('{0}', msg) : what + msg + '，重新整理以重試。');
        this._core.articleHold.hold({ source: 'aidNavigation', reason: msg, text, bug, quiet });
      } else if (!quiet) {
        this._hint(notice || (switching ? i18n('openRow_failed').replace('{0}', msg) : what + msg + (stays || shownLocalPage(this._core) ? '' : '（已停在原生畫面）')), 0, HINT_ERROR);
      }
    };
    if (this._refreshing) {
      // 重新整理失敗：同一套降級，只是措辭不同。
      this._refreshing = false;
      this._history.abort();
      this._updateBackButton();
      failed('重新整理失敗：');
      return;
    }
    if (this._resuming) {
      const quiet = this._resuming.quiet;
      const failLabel = this._resuming.failLabel;
      this._resuming = false;
      this._history.abort();
      this._updateBackButton();
      if (!quiet || overArticle) failed(failLabel || '回到斷線前的位置失敗：');
      this._endRun({ ok: false, error: msg, ...(extra.lost && { lost: true }) });
      return;
    }
    // Where we ended up is unknown, so every anchor below is suspect: drop the
    // whole stack rather than offer a back that lands somewhere wrong.
    this._history.abort();
    this._updateBackButton();
    failed('AID 跳文失敗：');
    // A missing article leaves the reader on the board's list: the poll the
    // route declined on the way is told after the failure notice.
    if (extra.missed && this._pollDeclined && !overArticle && !quiet && !this._quietEnd)
      pollHint(this._view, this._pollDeclined);
    this._endRun({ ok: false, error: msg, ...extra });
  },

  // Whether the page a run was asked for on, no article, stays shown while PTT
  // is led elsewhere (term_view's held branch): the lists on the way are data.
  keepsAskedPage: function() {
    return this.active && !!this._askedOn;
  },

  // The jump asked for on the dashboard or a list failed with PTT silent, or
  // on a screen no step knows (#495): that page stays shown as it was, with
  // its message, and what the reader does there next brings PTT back to it
  // (home_dashboard.js#openFailed, NavigationStack.keepLost). Returns whether
  // it stays.
  _keepPage: function(msg) {
    const core = this._core;
    const asked = this._askedOn;
    if (!asked || this._overArticle || this._abandoned || !core.conn?.isConnected ||
        !easyReadingOn(readValuesWithDefault())) return false;
    const text = key => i18n(key).replace('{0}', '#' + asked.aid);
    if (asked.home) {
      asked.home.openFailed(null, text('aidJump_failedArticle'));
      reportBug(core, 'aidNavigation', msg);
      return true;
    }
    const left = this._jumpPresentation?.left;
    const notice = refreshes => text(refreshes ? 'aidJump_unanswered' : 'aidJump_failed');
    if (!left || !core.articleGestures?.keepLost?.(left, notice)) return false;
    this._jumpPresentation.left = null;
    return true;
  },

  // The back affordance is a pure projection of (active, stack) — never
  // toggled by hand. Safe to call before term_view grows the overlay API.
  _updateBackButton: function() {
    const view = this._view;
    if (!view || !view.showBackButton || !view.hideBackButton) return;
    if (this.canGoBack()) {
      const entry = this._originBelow() || this._history.peek();
      view.showBackButton(entry ? entry.label : '', this.backFromButton.bind(this));
    } else {
      view.hideBackButton();
    }
  },

  // A Back from search results can expose a jump route that was hidden
  // while the reader was browsing the results.
  noteStackPresented: function() {
    this._updateBackButton();
  },

  // The bars of the page shown changed, and the return button may with them: a
  // Back revealed another page, or PTT's login screens came or went (#587).
  // Otherwise PTT's screen tells the page only when it is that article: not
  // another one it passes, nor what an operation over the article reads.
  notePageShown: function() {
    const { navigationStack: stack, threadJump, articleHold } = this._core;
    const article = this._termBuf.pageState === 3 && !threadJump?.active && !articleHold?.holding;
    if (article || stack?.answeringBack?.()) this._updateBackButton();
  },

  // The way back to the article a code was tapped in, where Back from the page
  // shown leads to it, or null. An article shown while PTT is not on it, kept or
  // revealed by a Back (#587), lies under a page that Back takes along: its own
  // way back is that of the page below it.
  _originBelow: function() {
    const stack = this._core.navigationStack;
    if (!stack?.answeringBack?.()) return stack?.jumpOriginBelow?.() || null;
    return (stack.showsArticleLayer() && backPastRevealed(stack.stack)?.revealed?.jumpBack) || null;
  },

  // --- stack lifecycle notifications (pure: they must not touch the callers'
  // own state). All of them no-op while WE are driving: our own intermediate
  // screens are list/menu screens too.

  // From list_session._onScreenSettled, before queue.onSettle: the user landed
  // on a list or a menu without us — they left the article by themselves, so
  // the anchors no longer describe where they are.
  noteSettle: function(facts) {
    if (this.active || this._picking || !facts) return;
    if (facts.kind !== 'clean-list' && facts.kind !== 'menu') return;
    // A same-thread move passes lists; one that ends on its list says so.
    if (this._core.threadJump?.active || this._articleHeld()) return;
    this.leftForList();
  },

  // An operation that failed (a far same-thread move, #587) holds the article:
  // PTT left it, and the reader did not.
  _articleHeld: function() {
    return !!this._core.articleHold?.held;
  },

  // The article was left for a list or a menu.
  leftForList: function() {
    this._history.invalidate();
    this._updateBackButton();
  },

  // From easy_reading.leaveCurrentPost: covers the article→article keys
  // ([ ] a b f = + -) that never pass through a list screen.
  //
  // One structural exception (live-verified 2026-08-13, this check is why the
  // first live back run failed): OUR OWN landing produces one of these. The run
  // enters easy reading's functionMode, and when the target article settles the
  // functionMode exit takes its 'leave' branch → leaveCurrentPost(). That fires
  // AFTER onDone has already cleared `active`, so without the one-shot below it
  // wipes the stack we just pushed — every jump would end with no way back.
  noteLeftPost: function() {
    if (this.active) return;
    const list = this._core.listSession;
    // Either way the post on screen is no longer the one the list session
    // opened, so its coordinate must not seed the NEXT anchor.
    if (list && list.noteLeftPost) list.noteLeftPost();
    // Another article in place of this one (#587), by the reader's key: what the
    // jumps started from is still the way back, and the article shown is no
    // longer the one a jump opened, even where its landing left no article.
    if (this._core.navigationStack?.inPlace) {
      this._ownedLeave = false;
      this._history.leftInPlace();
      return this._updateBackButton();
    }
    if (this._ownedLeave) {
      this._ownedLeave = false;
      return;
    }
    if (this._articleHeld()) return;
    // 指定看板挑板中（preparePicked）：離開文章的是背景 `s` prompt，不是使用者。
    if (this._picking) return;
    this._history.invalidate();
    this._updateBackButton();
  },

  // The reconnect brings PTT to the page kept over the disconnect: a route
  // started while `on` is the reconnect's own. PTT asks its poll question
  // again on each new connection, so such a route says nothing of it (#430);
  // a Back after it does. The window is the one call that starts the route,
  // so no flag outlives a reconnect that starts none.
  reconnectRoute: function(on) {
    this._reconnectRoute = !!on;
  },

  // The run under way brings the reader back to their place after a disconnect
  // or a restart: nobody asked for it on the page shown.
  resumesByItself: function() {
    return !!this._resuming && !this._resuming.quiet;
  },

  // Disconnect: the session (and pttbbs's per-board getkeep cursors) is gone.
  reset: function() {
    this._finishJumpPresentation(this._picking?.presentation, { ok: false });
    this._picking = null;
    this._finishJumpPresentation(this._jumpPresentation, { ok: false });
    this._jumpPresentation = null;
    this._history.abort();
    this._updateBackButton();
  },

  // Whole native screen as one string — the escape steps decide "did ← actually
  // move us a level?" by content, never by timing (v5). \f (fullRepaint) makes
  // every judged frame complete, so an unchanged signature really means unchanged.
  _screenSignature: function() {
    const buf = this._termBuf;
    const rowTexts = [];
    for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
    return screenSignature(rowTexts);
  },

  // Already at 主功能表 (the escape preamble's destination). Same literal test
  // _enqueueEscape's expect uses, read straight off the native buffer.
  _atMainMenu: function() {
    const buf = this._termBuf;
    return isMainMenuRow(buf.getRowText(0, 0, buf.cols));
  },

  // 'reading' → s/# are live in this pager; anything else → escape preamble.
  // Deliberately single-directional (see string_util.parsePagerFooterContext):
  // 'unknown' (footer squeezed out) degrades to the SLOW path, never the fast one.
  _pagerContext: function() {
    const buf = this._termBuf;
    return parsePagerFooterContext(buf.getRowText(buf.rows - 1, 0, buf.cols));
  },

  // board may be null when the #AID had no suffix AND the article header was
  // never parsed — nothing to navigate to, tell the user instead of guessing.
  // opts.inPager：呼叫端已證明畫面是 pager（deep link 收到時人在原生 pmore 讀文），
  // 不必等好讀開著。
  // opts.onEnd(result), opts.feature (the reading record's), opts.returnOnMiss:
  // see jumpFromArticle (#281).
  start: function(aid, board, opts) {
    if (this.active) return;
    if (!board) {
      this._hint('AID 跳文：無法判斷目標看板', 0, HINT_ERROR);
      return;
    }
    if (!this._termBuf.startedEasyReading && !(opts && opts.inPager)) {
      // AID links only render in easy reading; a click that somehow arrives
      // outside an open post (stale DOM during a transition) is ignored.
      return;
    }
    // 閱讀紀錄：閱讀位置＋身後的列表（返回時一起帶回）。currentAnchor 仍要在
    // _begin() 之前讀（beginExternalNavigation 會清掉 _openedNum）。Nothing is
    // pushed until the run lands (commitJump).
    const bm = recordFor(this._core).begin((opts && opts.feature) || 'aid-jump', this._ctx());
    const lineIndex = bm.article ? bm.article.lineIndex : this._currentLineIndex();
    const ls = this._core.listSession;
    // 列表好讀自己開的這篇（currentAnchor 非 null）⇒ 是從看板文章列表進來的，
    // currstat 必為 READING。超長文 footer 被行號擠掉時（見 _begin）這是唯一的證據。
    const listOpened = !!(ls && ls.currentAnchor && ls.currentAnchor());
    // A gem item (#325) is reached again through its digest, by its page
    // address (NavigationStack.gemOrigin); without one, nothing leads back.
    const gemOrigin = opts && opts.gem ? this._core.navigationStack?.gemOrigin?.() || null : null;
    const origin = opts && opts.gem
      ? gemOrigin && Object.assign({}, gemOrigin, { lineIndex: lineIndex })
      : this._withList(this._captureOriginAnchor(board, lineIndex), bm);
    this._history.beginJump(origin, {
      board: board,
      aid: aid
    });
    this._hint('跳至 #' + aid + ' (' + board + ')…', PROGRESS_HINT_MS);
    const run = makeRun({ board: board, kind: 'aid', aid: aid }, 'forward');
    // Carried so _enqueueOriginAid can hand the scroll position to an anchor
    // built from nothing (same-board jump, 站內信): chooseAnchor returned null
    // there, so there is no previous anchor to inherit it from.
    run.originLineIndex = lineIndex;
    run.originList = bm.list;
    run.listOpened = listOpened && !(opts && opts.gem);
    run.gem = !!(opts && opts.gem);
    run.bookmark = bm;
    // A link handed to the app (deep_link_controller), not a jump the reader
    // made from the page shown.
    run.link = !!(opts && opts.link);
    if (opts && opts.returnOnMiss) {
      run.returnOnMiss = true;
      // The article left, when its URL line or an earlier jump names it; else
      // the Q step learns it (_noteOrigin).
      const post = this.currentPostAid();
      run.originAid = post && sameBoard(post.board, board) ? post.aid : null;
    }
    this._onRunEnd = (opts && opts.onEnd) || null;
    this._jumpPresentation = this._prepareArticleJump();
    // A gem item's code is that of the post it copies, no way back to the item.
    if (articlePresented(this._core) && !run.gem) this._leaveArticle(this.currentPostAid(), bm);
    this._begin(run);
  },

  // The article a jump leaves, by its code `post`, with the reading position
  // `bm` holds: a jump PTT was lost on keeps that article shown, and a refresh
  // opens it again.
  _leaveArticle: function(post, bm) {
    this._leftArticle = this._wayBackTo(post, bm);
  },

  _wayBackTo: function(post, bm) {
    return post && post.aid && post.board ? {
      board: post.board, aid: post.aid, bookmark: { ...bm, feature: 'article-switch-return' },
      failLabel: i18n('aidJump_returnFailed')
    } : null;
  },

  // Jump by code from the easy-reading article on screen (#281): `#` on its
  // own board, which the pager does not take (more.c), so the run is the AID
  // link's (start): it leaves the article for its board's list (`s<board>`, as
  // the board switch does, #262), then `#<aid>⏎` and `⏎`, and the article left
  // goes onto the back stack. A code the board does not have brings the reader
  // back to the article left, at its reading position (returnOnMiss).
  // onEnd({ ok, missed, returned }). Returns whether the run started.
  jumpFromArticle: function(board, aid, onEnd) {
    if (this.active || !board || !isAidc(aid) || !sameBoard(this.readingBoard(), board)) return false;
    this.start(aid, board, { onEnd: onEnd, feature: 'article-aid-jump', returnOnMiss: true });
    return this.active;
  },

  // The board of the easy-reading article on screen when its pager footer
  // proves PTT's READING state, where `s` and `#` work (more.c:102-112), or
  // null: a mail (站內信), the digest area (精華區), a native prompt. A very
  // long article's squeezed footer reads like theirs; one the article list
  // opened is still READING (listOpened, see start()).
  readingBoard: function() {
    const buf = this._termBuf;
    if (!buf || buf.pageState !== 3) return null;
    const board = this._view && this._view._articleBoard;
    if (!board) return null;
    const status = parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols));
    const ls = this._core.listSession;
    // A gem item (#325) is read by gem.c's more_ex, where s and # are dead.
    if (ls && ls.gemArticleShown && ls.gemArticleShown()) return null;
    const listOpened = !!(ls && ls.currentAnchor && ls.currentAnchor());
    let context = this._pagerContext();
    if (context === 'unknown' && listOpened && status) context = 'reading';
    return context === 'reading' ? board : null;
  },

  // 到原文 over a gem item (#325): the post a digest item copies, by the AID
  // of its URL line (findLocalPostAid: the board guarded by the header's,
  // never a crosspost's), or null: no gem item is read, or it has no URL
  // line.
  gemOriginTarget: function() {
    const ls = this._core.listSession;
    if (!ls || !ls.gemArticleShown || !ls.gemArticleShown()) return null;
    return this.findLocalPostAid();
  },

  // Jump from the gem item read to the post it copies (#325): the AID
  // link's run (start) by the slow path, since gem.c's pager takes neither
  // s nor #: ← out to the main menu, `s<board>⏎`, `#<aid>⏎`, `⏎`. Returns
  // whether the run started.
  jumpToGemOrigin: function(onEnd) {
    const target = this.gemOriginTarget();
    if (this.active || !target) return false;
    this.start(target.aid, target.board, { gem: true, feature: 'gem-origin', onEnd: onEnd });
    return this.active;
  },

  // 指定看板的 AID 跳文，分兩段（無看板 #AID →「跳到其他看板…」，aid_board_choice.js）。
  // 挑板用的是 `s` 看板搜尋彈窗的原生補全橋接（board_search_bridge），它一開 `s` 就
  // 離開文章（pager 的 s 先收掉 pager 才進 do_select）⇒ 返回錨與閱讀位置只能在開橋接
  // **之前**量（preparePicked）。橋接送出板名、落地目標板列表後，continuePicked 從那個
  // 列表接手 #AID ⏎ ⏎ —— 板跳那一步就是橋接送出的那個 Enter。
  // 回 null ＝ 現在不能跳（另一趟在跑／不在好讀文章裡）。
  // `page`: the page left when it is not PTT's article (#546): `from`, as
  // startExternal's, and `ended`, told how the pick or its jump ends.
  preparePicked: function(aid, onReady, page) {
    if (this.active || !aid) return null;
    if (page) {
      if (page.from.left) page.from.left.jump = true;
      const token = { aid: aid, page: page, presentation: { left: page.from.left } };
      this._picking = token;
      onReady(token);
      return token;
    }
    if (!this._termBuf.startedEasyReading) return null;
    // 決策表 'aid-board-pick'：送出＝跳文（不還原）；取消＝重開原文回原列（reopenPicked）。
    const bm = recordFor(this._core).begin('aid-board-pick', this._ctx());
    const token = {
      aid: aid,
      bm: bm,
      lineIndex: bm.article ? bm.article.lineIndex : this._currentLineIndex(),
      landed: this._history.landed(),
      articleBoard: this._view._articleBoard,
      presentation: this._prepareArticleJump(),
      // 文末網址列的免費路徑（零指令）；Q 不能用：人一離開文章就問不到本篇了。
      localAid: this.findLocalPostAid()
    };
    this._picking = token;
    // The native picker leaves the pager. Name its source first if the live
    // article has not shown its own article code yet.
    if (onReady && token.presentation?.left && !token.localAid && !token.landed) {
      this._resolvePickerOrigin(token, onReady);
    } else {
      onReady?.(token);
    }
    return token;
  },

  _resolvePickerOrigin: function(token, onReady) {
    const core = this._core;
    if (!this.readingBoard()) {
      this.endPicked(token, true);
      onReady(null);
      return;
    }
    this.active = true;
    this._ownedLeave = true;
    this._overArticle = true;
    core.easyReading._enterFunctionMode();
    core.listSession?.beginExternalNavigation();
    const failed = reason => {
      if (this._picking !== token) return;
      this._fail(reason);
      this.endPicked(token, false);
      onReady(null);
    };
    this.queryPostAid({
      kind: 'aid-origin-info',
      onFlushed: () => failed('畫面已變更'),
      onFail: () => failed('讀不到原文的文章代碼'),
      onDone: info => {
        this.reopenAfterPostInfo(token.lineIndex, {
          onDone: () => {
            if (this._picking !== token) return;
            this.active = false;
            this._overArticle = false;
            core.easyReading.ensureEnabledOnArticle(true);
            recordFor(core).releaseExternal();
            // The info box may name no board, in which case only the
            // already verified pager board can supply it.
            if (!info?.aid || (info.board && !sameBoard(info.board, token.articleBoard))) {
              this.endPicked(token, true);
              onReady(null);
              return;
            }
            token.localAid = { board: token.articleBoard, aid: info.aid };
            onReady(token);
          },
          onFail: () => failed('回不到原文'),
          onFlushed: () => failed('畫面已變更')
        });
      }
    });
  },

  // 挑板收尾但不再導航：stillInArticle ＝ prompt 根本沒開出來（人還在原文）⇒ 返回堆疊
  // 照舊有效；否則停在哪不確定 ⇒ 同使用者自己離開文章，堆疊作廢。
  endPicked: function(token, stillInArticle) {
    if (!token || this._picking !== token) return;
    this._picking = null;
    this._finishJumpPresentation(token.presentation, { ok: false });
    if (token.page) return void token.page.ended({ ok: false });
    if (stillInArticle) return;
    this._history.invalidate();
    this._updateBackButton();
  },

  // PTT was silent while the board was chosen: the article left stays shown,
  // held, and a refresh opens it again by its code. Returns whether it does.
  losePicked: function(token) {
    const core = this._core;
    if (!token || this._picking !== token || !token.presentation?.covered || !core.conn?.isConnected) return false;
    this._recovery = this._wayBackTo(token.localAid, token.bm);
    core.articleHold.hold({ source: 'aidNavigation', reason: 'board choice unanswered', message: 'aidBoardChoice_unanswered' });
    this.endPicked(token, false);
    return true;
  },

  // 挑板取消（原生 `s` prompt 收到 Ctrl-C）：pager 收掉後的 `s` 取消只會停在原文所在的
  // 那份列表（do_select 失敗回 FULLUPDATE：不是 NEWDIRECT，read loop 的游標不動、搜尋
  // 結果也還在）⇒ 游標就停在原文上，直接 ⏎ 開它。不用 #AID：搜尋結果裡 # 被拒，
  // 而且 ⏎ 連身後的搜尋結果都原樣保留。
  // 落地後閱讀紀錄還原原列（'aid-board-pick' cancel）。返回堆疊不動（挑板期間有保護）。
  reopenPicked: function(token) {
    if (!token || this._picking !== token) return false;
    // PTT is on the list that page rests on.
    if (token.page) {
      this.endPicked(token, true);
      return true;
    }
    this._picking = null;
    if (this.active || !token.articleBoard) {
      this._finishJumpPresentation(token.presentation, { ok: false });
      this._history.invalidate();
      this._updateBackButton();
      return false;
    }
    const run = makeRun({ board: token.articleBoard, kind: 'aid', aid: null }, 'reopen');
    run.bookmark = token.bm;
    this._beginPicked(run, token);
    this.opHint = '回到原文中';
    return true;
  },

  continuePicked: function(token, board) {
    if (!token || this._picking !== token) return false;
    this._picking = null;
    if (this.active || !board) {
      this._finishJumpPresentation(token.presentation, { ok: false });
      token.page?.ended({ ok: false });
      return false;
    }
    const anchor = token.page ? token.page.from.origin : this._withList(chooseAnchor({
      landed: token.landed,
      articleBoard: token.articleBoard,
      targetBoard: board,
      lineIndex: token.lineIndex
    }), token.bm);
    this._history.beginJump(anchor, { board: board, aid: token.aid });
    if (token.localAid)
      this._history.upgradePendingOriginAid(
        token.localAid.board,
        token.localAid.aid,
        token.lineIndex,
        token.bm.list
      );
    this._hint('跳至 #' + token.aid + ' (' + board + ')…', PROGRESS_HINT_MS);
    const run = makeRun({ board: board, kind: 'aid', aid: token.aid }, 'forward');
    run.originLineIndex = token.lineIndex;
    run.originList = token.bm?.list;
    // Its own board is a jump's origin already, as startExternal's.
    run.external = !!token.page;
    if (token.page) this._onRunEnd = token.page.ended;
    this._beginPicked(run, token);
    return true;
  },

  // A run from the list PTT is on once the reader chose or refused a board:
  // the page on screen is still the article it was asked for on (`token`),
  // which a failure holds as after start().
  _beginPicked: function(run, token) {
    run.picked = true;
    this._jumpPresentation = token.presentation;
    if (token.presentation?.covered) {
      run.overArticle = true;
      this._leaveArticle(token.localAid, token.bm);
    }
    this._begin(run);
  },

  // 閱讀紀錄量文章用的畫面（unit 的假 core 沒掛 view／buf）。
  _ctx: function() {
    return { view: this._view, buf: this._termBuf };
  },

  // 返回錨附上「身後的列表」：返回落地後退回列表時，列表好讀回到原本的視野。
  _withList: function(anchor, bm) {
    if (!anchor || !bm || !bm.list) return anchor;
    return Object.assign({}, anchor, { list: bm.list });
  },

  // A jump asked for from OUTSIDE the terminal (a deep link — see
  // deep_link_controller.js). Same machinery, three differences from start():
  //   - not gated on startedEasyReading: a deep link is normally consumed right
  //     after login, at 主功能表, where no article is open at all. start()'s
  //     gate would make it silently do nothing.
  //   - the origin comes from the reading record (externalOriginAnchor): an
  //     article list the user was looking at becomes a board anchor (back =
  //     `s<board>` and the list viewport is restored); 主功能表／看板列表 have
  //     nothing to go back to (no "← 返回" pill). When the user IS reading an
  //     article, the caller uses start() instead so the Q step captures a real
  //     anchor.
  //   - Q is skipped: there is no article to ask about.
  // Returns whether the run was started (false = busy / bad arguments).
  // `opts.link` false: the reader made the jump from the page shown (a list's
  // jump by code to another board), not a link handed to the app.
  // `opts.from`: the page left when it is not the screen PTT shows (#546):
  // `left`, the page as its caller captured it, and `origin`, the route back
  // to it.
  startExternal: function(aid, board, onEnd, opts) {
    if (this.active) return false;
    if (!aid || !board) return false;
    this._onRunEnd = onEnd || null;
    // A page the app holds itself keeps itself (local_page.js#_jumpEnded).
    if (!opts?.from) {
      const home = this._core.homeDashboard;
      // The list says so itself where no layer keeps it (list_session.js#failExternalNavigation).
      this._listFailure = () => i18n('aidJump_unanswered').replace('{0}', '#' + aid);
      this._askedOn = { home: home?.state?.visible ? home : null, aid };
    }
    const { left, origin } = opts?.from || this._leaveShownList(board);
    this._history.beginJump(origin, { board: board, aid: aid });
    if (left) {
      left.jump = true;
      this._jumpPresentation = { left };
    }
    this._hint('跳至 #' + aid + ' (' + board + ')…', PROGRESS_HINT_MS);
    const run = makeRun({ board: board, kind: 'aid', aid: aid }, 'forward');
    run.originLineIndex = null;
    run.external = true;
    run.link = !(opts && opts.link === false);
    this._begin(run);
    return true;
  },

  // The list shown, left for an article of `board`, and the route back to it.
  // It stays as a live layer, with its board as the route back. Without a
  // layer, a list of the target's own board is no origin
  // (externalOriginAnchor): PTT's place in it moves to the article. A list
  // with no board to go back to (search results, a board list) goes once the
  // article shows, and stays only when PTT is lost (_keepPage).
  _leaveShownList: function(board) {
    const bm = recordFor(this._core).begin('deep-link-jump', this._ctx());
    const list = externalOriginAnchor(bm);
    const left = this._core.navigationStack?.captureShownList?.() || null;
    return { left, origin: left && list ? list : externalOriginAnchor(bm, board) };
  },

  // agent 工具（agent_tools.js）的兩種跳法，與 AID 跳文共用逃生前導／板跳／進板畫面
  // 處理，只換中段：
  //   startBoard：停在目標板的文章列表；opts.end ⇒ 再送 End 停在板尾（最新文章＋置底）；
  //               opts.num ⇒ 改送 `<編號>⏎` 停在那一篇所在的列表頁，不開文（列更舊的頁）。
  //   openRow（上面）：列出來的那一篇，依列的身分在 PTT 現在的列表裡找到才開。
  // dir 'goto'：不碰返回堆疊（沒有 Q 問原文 AID、成功就 invalidate，同使用者自己換板）。
  // onEnd({ ok, error? }) 在 run 結束時呼叫一次（成功或 _fail）。
  startBoard: function(board, opts, onEnd) {
    if (this.active || !board) return false;
    const num = opts && opts.num != null ? Number(opts.num) : null;
    if (num != null && !(num > 0)) return false;
    this._onRunEnd = onEnd || null;
    const run = makeRun(
      num != null
        ? { board: board, kind: 'board', aid: null, num: num, listOnly: true }
        : { board: board, kind: 'board', aid: null, end: !!(opts && opts.end) },
      'goto'
    );
    run.external = true;
    run.presentsList = !!(opts && opts.presentsList);
    this._hint('前往 ' + board + ' 看板…', PROGRESS_HINT_MS);
    this._begin(run);
    return true;
  },

  // Switch board from the easy-reading article on screen (#262). A run that
  // fails leaves PTT on a screen nothing may recognise, so the article is
  // brought back under its cover (_recover): the origin is measured now, before
  // the run drives PTT away. Without the article's code (no URL line shown) there
  // is nothing to reopen it by, and the failure keeps the hold alone.
  switchBoard: function(board) {
    if (this.active || !board) return false;
    let origin = null;
    const post = articlePresented(this._core) ? this.currentPostAid() : null;
    if (post && post.aid)
      origin = {
        board: post.board || (this._view && this._view._articleBoard),
        aid: post.aid,
        bookmark: recordFor(this._core).begin('article-switch-return', this._ctx())
      };
    return this.startBoard(board, { presentsList: true }, (result) => {
      if (result.ok) this._recovery = null;
      else if (origin) this._recover(origin);
    });
  },

  // Bring PTT back to the article a failed switch left (escape to 主功能表, the
  // board and the code), then lift the hold. A failed recovery keeps the hold and
  // the origin: the hold's retry (pull or toolbar refresh) runs it again.
  _recover: function(origin) {
    this._recovery = origin;
    const started = this.startResume(
      {
        kind: 'article', board: origin.board, aid: origin.aid, bookmark: origin.bookmark, quiet: true,
        failLabel: origin.failLabel || '切換看板失敗，也無法回到原文：'
      },
      (result) => {
        if (!result.ok) return;
        this._recovery = null;
        this._core.articleHold?.recovered();
      }
    );
    if (!started) this._core.articleHold?.hold({
      source: 'aidNavigation', reason: 'recovery not started', text: '無法回到原文，重新整理以重試。'
    });
    return started;
  },

  retryRecovery: function() {
    return !this.active && !!this._recovery && this._recover(this._recovery);
  },

  // A refresh of the held article opens it again by `post`'s code at the
  // position `bookmark` holds; null: the hold is over, and nothing is. Unless
  // PTT is on an article then, the reader sees the screen it left the held one
  // for (noteSettle let that pass).
  recoverBy: function(post, bookmark) {
    this._recovery = this._wayBackTo(post, bookmark);
    if (!post && !this.active && this._termBuf?.pageState !== 3) this.leftForList();
  },

  // Select a stable article identity in the full board list without opening
  // it. Search shortcuts need its native header for same-thread matching.
  // opts.failure: gives what the list says when PTT does not answer; it is held
  // then, and the end says so (`held`).
  // opts.forList: the easy-reading list's jump by code (#253). The caller
  // tells the reader how it went, so this run flashes no failure or "entered
  // the board" notice; PTT's "no such article" box (pressanykey) is closed
  // here; and the run ends on a landing it verified, so the list takes PTT's
  // page back at once, with no native frame between.
  selectArticle: function(board, aid, onEnd, opts) {
    if (this.active || !board || !isAidc(aid)) return false;
    this._onRunEnd = onEnd || null;
    this._quietEnd = !!(opts && opts.forList);
    this._listFailure = (opts && opts.failure) || null;
    const run = makeRun({ board, aid, kind: 'aid', listOnly: true }, 'goto');
    run.forList = !!(opts && opts.forList);
    run.external = true;
    const buf = this._termBuf;
    const here = boardNameFromKey(parseBoardKey(buf.getRowText(0, 0, buf.cols)));
    // A fresh repaint verifies the actual list after parking its renderer.
    run.picked = buf.pageState === 2 && sameBoard(here, board);
    this._begin(run);
    return true;
  },

  // 置底文開文（agent ptt_read_article 的 pinned）：板跳 → End（游標停在最後一篇置底）
  // → ↑ 移到板尾畫面第 index 篇置底 → ⏎。置底文沒有編號、跳號跳不到，只能這樣走。
  startPinned: function(board, index, onEnd) {
    if (this.active || !board || !(Number.isInteger(index) && index >= 0)) return false;
    this._onRunEnd = onEnd || null;
    const run = makeRun({ board: board, kind: 'board', aid: null, end: true, pinnedIndex: index }, 'goto');
    run.external = true;
    this._hint('開啟 ' + board + ' 置底文…', PROGRESS_HINT_MS);
    this._begin(run);
    return true;
  },

  // Open the article row the reader picked (a split reader's row, the
  // next-article card, a row an agent tool listed) where PTT lists it now
  // (#361). row = { list: 'full' | 'results', text, num, around }: `text` the
  // row as the reader's list shows it, `num` its number there, `around`
  // (optional) its place among that list's rows (article_position.js#placeOf),
  // which tells twin articles apart and a repost from the article read.
  // `shown` (optional): { page, num }, the row of the reader's list it is
  // (shown_list.js#rowToOpen), noted as opened once Enter goes out for it, so
  // that the list below shows it read. PTT renumbers its
  // lists (a deletion moves every later article up, a search renumbers its
  // results as articles join them), so the number is only where
  // PageRoute.locate starts looking: the row is found by its identity
  // (row_identity.js) and confirmed on PTT's screen before Enter opens it.
  // The full list is reached by s<board>⏎ (the escape preamble first, off a
  // pager not proven READING). Search results have their own numbers
  // (read.c MODE_SELECT), and s or # would leave them: ← from the article
  // goes back to the same results (pmore returns to i_read with the search
  // kept), so only from a pager proven READING (← means other things
  // elsewhere). A row PTT no longer lists, or one it cannot tell apart, is
  // not opened: the run stops on PTT's list, nothing more is sent, and the
  // reader keeps the page with a notice (_openRowEnded). A row without an
  // identity is refused here, nothing sent. dir 'goto': the back stack is not
  // touched. onEnd({ ok, error?, missed? }), missed: PTT no longer lists it.
  // row.quietGone: a row PTT no longer lists ends without the notice; the
  // caller speaks (next_article.js skips to the row after it).
  // row.search: for search results, the search that found them as the
  // reader's list keeps it (ListSession.listPage's `search`). PTT may have
  // left the results since (a jump by article code from an article opened
  // from them goes through the board's full list, and so does the way back
  // to that article by its code): where PTT shows the board's full list
  // (← from the article lands there, or PTT is there already under the held
  // article), the search runs again before the row is looked for
  // (_repeatResultsSearch); from any other screen PTT goes to the full list
  // by its route first. Without a search, results are opened only while PTT
  // keeps them, and a run that finds PTT on the full list stops there.
  // The reader left the page the run in flight opens an article for (a Back
  // during the next-article open, next_article.js#abandon): the run sends
  // no Enter from then on and ends quietly. Stopped before its Enter, it
  // ends { ok: false } with PTT on the list or wherever its last key left
  // it; past it, { ok: false, opened: true } with the article PTT opened
  // left as PTT shows it, not presented (the caller brings PTT back). A key
  // PTT never answered (its Enter or a step before it) ends it { ok: false,
  // unanswered: true }: PTT is wherever that key took it, and the screen
  // shown predates the key.
  // The caller holds the reader's page meanwhile and speaks. Returns whether
  // a run was in flight.
  abandon: function() {
    if (!this.active) return false;
    this._abandoned = true;
    this._quietEnd = true;
    this._core.shownList?.notOpened?.();
    return true;
  },

  openRow: function(board, row, onEnd) {
    if (this.active || !board || !row || !this._core.pageRoute) return false;
    const results = row.list === 'results';
    if (!results && row.list !== 'full') return false;
    const identity = rowIdentity(row.text);
    if (!identity || !Number.isSafeInteger(row.num) || row.num < 1) return false;
    const search = results ? validateSearchResultsContext(row.search, board) : null;
    // Under an article held over this list of the board (a row found gone
    // there, next_article.js#_afterGone), PTT already shows the list: the row
    // is located on it at once, nothing sent before. Under one held over the
    // results while PTT shows the board's full list, their search runs there.
    const shown = this._heldListShown(board);
    const onList = shown === 'results' ? results : shown === 'full';
    const viaFull = results && !onList && !!search && this._pagerContext() !== 'reading';
    if (results && !onList && !viaFull && this._pagerContext() !== 'reading') return false;
    this._onRunEnd = onEnd || null;
    this._switching = true;
    this._core.shownList?.notOpened?.();
    const run = makeRun({
      board: board, kind: 'num', aid: null, num: row.num, row: identity, rowText: row.text, subList: results,
      around: row.around || null, shown: row.shown || null
    }, 'goto');
    run.external = true;
    run.onList = onList;
    run.onFullList = onList && shown === 'full';
    run.viaFull = viaFull;
    run.search = search;
    run.quietGone = !!row.quietGone;
    this._hint(results ? '開啟搜尋結果第 ' + row.num + ' 篇…' : '開啟 ' + board + ' 第 ' + row.num + ' 篇…', PROGRESS_HINT_MS);
    this._begin(run);
    return true;
  },

  // Which list of the board PTT shows ('full' or 'results') while an article
  // is held (article_hold.js), as a failed openRow leaves it, or null. The
  // list is judged as locate judged it: search results whose title lost its
  // tail to a long board description are told by their caption
  // (page_route.js).
  _heldListShown: function(board) {
    const buf = this._termBuf;
    if (!this._core.articleHold?.held || buf.pageState !== 2) return null;
    return boardListOnScreen(buf, board) || null;
  },

  // 斷線重連後回到原處（reconnect_resume.js；docs/reading-record.md「斷線重連」）。
  // plan：reconnect_resume.resumePlanFrom 的輸出，bookmark 是斷線那一刻的閱讀紀錄。
  // PTT is brought to the plan's page address by the page route (page_route.js):
  //   文章（plan.aid）：落地依決策表 'reconnect-resume' 還原列。
  //   列表（plan.anchor 可省）：游標回到從列表開的那篇（列表頁面位址的錨點文章
  //     代碼，不開）→ 停在列表，列表好讀 rebuild 時還原視野。
  // 不碰返回堆疊（斷線時 reset 已經清空，重放錨的 getkeep 也跟著死了）。
  // plan.quiet: the caller is not resuming after a disconnect, such as search
  // backtracking reopening its source; it gives its own notices, and none of
  // these hints, which speak of a disconnect, show.
  startResume: function(plan, onEnd) {
    if (this.active || !plan || !plan.board || !this._core.pageRoute) return false;
    // A gem page (#325) resumes by its digest address.
    const address = plan.kind === 'digest'
      ? plan.address?.kind === ADDRESS.DIGEST ? plan.address : null
      : plan.aid ? articleAddress(plan.board, plan.aid) : articleListAddress(plan.board, plan.anchor || null);
    if (!address) return false;
    this._onRunEnd = onEnd || null;
    const resume = {
      board: plan.board,
      bookmark: plan.bookmark || { feature: 'reconnect-resume' },
      quiet: !!plan.quiet,
      digest: address.kind === ADDRESS.DIGEST
    };
    // failLabel: the failure message's lead, for a resume that is not a reconnect's.
    this._resuming = { quiet: resume.quiet, failLabel: plan.failLabel || null };
    const label = plan.fromOpen ? '回到上次的地方' : '回到斷線前的位置';
    this.opHint = resume.quiet ? null : label + '，請稍候…';
    const where = plan.kind === 'digest' ? ' 看板的精華區' : plan.aid ? ' #' + plan.aid : ' 看板';
    if (!resume.quiet) this._hint(label + '：' + plan.board + where + '…', PROGRESS_HINT_MS);
    // 回到原處從主功能表出發，列表 session 通常是 idle：也要停泊（fromIdle）。
    this._takeOver({ fromIdle: true });
    this._core.pageRoute.bring(address, result => this._resumeEnded(resume, address, result));
    return true;
  },

  // PTT is brought to a page address by the page route for a live layer PTT
  // did not follow (#347); onEnd({ ok, error? }) when the route ends. The
  // layer's own message speaks; an article PTT shows is held, as after any failed
  // run over an article, and nothing of the stack changes here.
  // Returns whether the run started.
  startBring: function(address, onEnd) {
    const kinds = [ADDRESS.HOME, ADDRESS.ARTICLE_LIST, ADDRESS.ARTICLE, ADDRESS.DIGEST];
    if (this.active || !this._core.pageRoute || !address || !kinds.includes(address.kind)) return false;
    this._onRunEnd = onEnd || null;
    this._resuming = { quiet: true, failLabel: '回到這一頁失敗：' };
    this._takeOver({ fromIdle: true });
    const reconnectRoute = this._reconnectRoute;
    this._core.pageRoute.bring(address, result => this._bringEnded(address, result, reconnectRoute));
    return true;
  },

  _bringEnded: function(address, result, reconnectRoute) {
    if (!result.arrived) {
      // A route cut by a disconnect holds nothing: the caller keeps its page
      // and brings PTT there again after the reconnect (#348). App.onClose
      // flushes the queue before connectState leaves 1, so the route reads
      // that flush as superseded; the connection itself is already closed.
      if (result.reason === 'disconnected' || this._core.conn?.isConnected === false) this._quietEnd = true;
      return this._fail(routeFailure(result, address));
    }
    this._resuming = false;
    this.opHint = null;
    if (address.kind === ADDRESS.ARTICLE) {
      this._landOnArticle(address, result.landing);
      this._history.noteLanded(address.board, address.aid);
    } else if (digestItem(address)) this._landOnArticle(address, null);
    else this.active = false;
    recordFor(this._core).releaseExternal();
    this._updateBackButton();
    // The route ended on the board's list, having declined its poll question
    // (#430): the list says the board runs one. An article says nothing.
    if (address.kind === ADDRESS.ARTICLE_LIST && result.declinedPoll && !reconnectRoute) pollHint(this._view, address.board);
    this._endRun({ ok: true });
  },

  _resumeEnded: function(resume, address, result) {
    if (result.arrived && (address.kind === PAGE.ARTICLE || digestItem(address))) {
      this._landOnArticle(address, result.landing);
      this.opHint = null;
      this._resuming = false;
      // Verified by #AID: a later disconnect resumes this article, and a jump
      // from it gets an exact back anchor, without asking Q. A digest item
      // (#325) was verified by its titles, and has no code of its own.
      if (address.kind === PAGE.ARTICLE) this._history.noteLanded(address.board, address.aid);
      // 決策表 'reconnect-resume' done：文章 'auto'（斷線前在文末就黏回文末，否則
      // 原列）。好讀的還原是請求，累積到位才套用。
      recordFor(this._core).end(resume.bookmark, 'done', { only: 'article' });
      this._updateBackButton();
      if (!resume.quiet) this._hint('已回到斷線前的文章', 1500);
      recordFor(this._core).releaseExternal();
      this._endRun({ ok: true });
      return;
    }
    if (result.arrived) {
      this._finishResumeAtList(resume, 'done');
      return;
    }
    // 原文不見了 ⇒ 停在該板列表，列表視野回到斷線前（決策表 fail）。
    if (missedAtCode(result)) {
      this._finishResumeAtList(
        resume,
        'fail',
        '找不到斷線前的文章 #' + address.aid + '（可能已被刪除），已停在 ' + address.board + ' 列表',
        HINT_ERROR
      );
      return;
    }
    // A digest page (#325) that could not be reached: nothing claims a
    // native screen, as on a Back to one (_backToDigestEnded).
    this._fail(routeFailure(result, address), {
      stays: address.kind === ADDRESS.DIGEST, ...(result.reason === NOT_ARRIVED.TIMEOUT && { lost: true })
    });
  },

  // The article the route opened: hand it the list row it was opened from
  // (the identity of an article without a header, #77, with the post time
  // its code carries), unlock, then hand over to easy reading.
  _landOnArticle: function(address, landing) {
    const row = landing && address.aid && articleContextFromListRow(landing.cursorRow, parseBoardName(landing.titleRow) || address.board);
    this._view.adoptListRowContext(row && { ...row, time: aidPostTime(address.aid) });
    // ORDER INVARIANT: unlock `active` before ensureEnabledOnArticle (see
    // _enqueueOpen).
    this.active = false;
    if (this._core.easyReading && this._core.easyReading.ensureEnabledOnArticle)
      this._core.easyReading.ensureEnabledOnArticle(true);
  },

  // 本篇是哪一篇（斷線前記下來，重連後才回得去）。免費網址列優先；落空時用 AID 跳文
  // 落地記下的那篇（返回堆疊的 landed，使用者離開文章就會被 invalidate，所以仍是本篇）。
  // 都沒有 ⇒ null（**不按 Q**：斷線當下已經沒有連線可問）。
  currentPostAid: function() {
    const local = this.findLocalPostAid();
    if (local) return local;
    const buf = this._termBuf;
    const board = this._view && this._view._articleBoard;
    if (!buf || buf.pageState !== 3 || !board) return null;
    const landed = this._history.landed();
    if (!landed || !landed.aid || !landed.board) return null;
    return String(landed.board).toLowerCase() === String(board).toLowerCase() ? landed : null;
  },

  // 回到原處的列表收尾（含找不到原文、編號跳不到）：列表視野交給閱讀紀錄（只比板與
  // 編號空間 —— 新登入的 server 游標不會等於斷線前的本地選取），放開外部 hold。
  _finishResumeAtList: function(resume, outcome, msg, level) {
    this.active = false;
    this.opHint = null;
    this._resuming = false;
    const bm = resume.bookmark;
    const rr = recordFor(this._core);
    if (bm && bm.list)
      rr.end(Object.assign({}, bm, { list: Object.assign({}, bm.list, { matchBoardOnly: true }) }), outcome, {
        only: 'list'
      });
    rr.releaseExternal();
    this._updateBackButton();
    if (!resume.quiet) this._hint(msg || '已回到斷線前的位置：' + resume.board + (resume.digest ? ' 看板的精華區' : ' 看板'), msg ? 6000 : 2000, level);
    this._endRun({ ok: outcome === 'done' });
  },

  _prepareArticleJump: function() {
    const core = this._core;
    if (!articlePresented(core)) return null;
    const left = core.articleGestures?.captureArticleLayer();
    if (left) left.jump = true;
    const covered = core.articleHold?.run(ARTICLE_JUMP_SOURCE, { cover: true });
    return { left, covered };
  },

  _finishJumpPresentation: function(presentation, result, origin) {
    if (!presentation) return;
    const { left, covered } = presentation;
    const core = this._core;
    // A jump that stopped on its board's list (#461, _missedOnList) presents
    // that list: it stacks over the page left as an article found does.
    const landed = result.ok || !!result.listed;
    if (left) {
      // Keep a layer only when this jump committed its own verified origin.
      const back = landed ? this._routeBackTo(left, origin) : null;
      core.articleGestures.landJump(left, back);
    }
    // A missing article's page left is shown again as a layer (_stayOnMiss).
    if (covered) core.articleHold.done(ARTICLE_JUMP_SOURCE, result.listed || result.stayed || (result.ok && origin) ? { uncover: true } : undefined);
  },

  // The jump's `origin` when it is the route back to the page `left`, else
  // null. A gem item's is its route (#325), which knows no code of its own;
  // an article's names its post, which the page left then keeps.
  _routeBackTo: function(left, origin) {
    const article = left.kind === PAGE.ARTICLE;
    const gem = article && origin?.kind === 'gem';
    const matches = (origin?.kind === (article ? 'aid' : 'board') || gem) && sameBoard(left.board, origin.board) &&
      (gem || !left.post || left.post.aid === origin.aid);
    if (!matches) return null;
    if (article) this._core.navigationStack.notePost(left, origin);
    return origin;
  },

  _endRun: function(result, origin) {
    const cb = this._onRunEnd;
    const presentation = this._jumpPresentation;
    this._onRunEnd = null;
    this._jumpPresentation = null;
    this._quietEnd = false;
    this._listFailure = null;
    this._quietBack = false;
    this._abandoned = false;
    this._switching = false;
    this._searching = null;
    this._askedOn = null;
    this._leftArticle = null;
    this._finishJumpPresentation(presentation, result, origin);
    if (!result.ok) this._core.shownList?.notOpened?.();
    if (cb) cb(result);
  },

  // Back to the article the last jump started from. Deliberately NOT gated on
  // startedEasyReading: the target article may be rendering natively (the user
  // toggled easy reading off), and the sequence drives the native screen anyway.
  // opts.origin supplies the verified route from a live layer. opts.revealed:
  // that page already shows at the position the reader left it
  // or has scrolled it to since; the real article takes that position over
  // from the layer (stack_handoff), so the anchor's reading position is not
  // restored ('aid-back' done) on top of it. Returns whether the run started.
  back: function(onEnd, opts) {
    if (this.active) return false;
    const anchor = this._history.beginBack(opts?.origin);
    if (!anchor) {
      this._hint('沒有可返回的文章', 0, HINT_ERROR);
      return false;
    }
    // A gem page (#325) is brought back by its digest address.
    const address = anchor.kind === 'gem'
      ? anchor.address?.kind === ADDRESS.DIGEST ? anchor.address : null
      : anchor.kind === 'aid' ? articleAddress(anchor.board, anchor.aid) : articleListAddress(anchor.board);
    if (!address || !this._core.pageRoute) {
      this._history.abort();
      this._updateBackButton();
      this._hint('沒有可返回的文章', 0, HINT_ERROR);
      return false;
    }
    this._onRunEnd = onEnd || null;
    // The walk back under a page a missing article left in place (#461,
    // _stayOnMiss) says nothing: the page is already shown.
    this._quietBack = this._missedBack;
    if (!this._quietBack) this._hint('返回 ' + anchor.label + '…', PROGRESS_HINT_MS);
    const revealed = !!(opts && opts.revealed);
    this._takeOver({});
    this._core.pageRoute.bring(address, result => this._backEnded(anchor, address, revealed, result));
    return true;
  },

  _backEnded: function(anchor, address, revealed, result) {
    const rr = recordFor(this._core);
    if (address.kind === ADDRESS.DIGEST) return this._backToDigestEnded(address, revealed, result);
    if (this._quietBack && !result.arrived) return this._quietBackMissed(address, result);
    if (result.arrived && address.kind === PAGE.ARTICLE) {
      this._landOnArticle(address, result.landing);
      // Only here — with the article really open — does the stack move.
      const entry = this._history.commitBack();
      this._updateBackButton();
      // Reading position: easy reading re-reads the article from the top
      // and grows it page by page, so this is a REQUEST that lands once
      // enough of the post has accumulated (easy_reading#requestScrollRestore).
      // 決策表 'aid-back' done ＝ 'origin'，列從返回錨帶。身後的列表也換回這篇
      // 當初的那一份（使用者接著按 ← 回列表時還原）。
      if (entry) {
        if (!revealed) rr.end({ feature: 'aid-back' }, 'done', { only: 'article', article: entry });
        rr.noteBehindList(entry.list || null);
      }
      if (!this._quietBack) this._hint('已返回 ' + (entry ? entry.label : ''), 1200);
      rr.releaseExternal();
      this._endRun({ ok: true });
      return;
    }
    if (result.arrived) {
      // Board-only anchor: pttbbs restored this board's cursor for us (getkeep,
      // mbbsd/read.c:105/1171), so the article we left is under the cursor — but
      // nothing here IDENTIFIES it, so the last keypress is the user's to make.
      this.active = false;
      const entry = this._history.commitBack();
      this._restoreListOf(entry, revealed);
      this._updateBackButton();
      const board = '已回到 ' + address.board + ' 看板';
      if (!this._quietBack) this._hint(revealed ? board : board + '，游標停在原文章（按 Enter 開啟）', 6000);
      // The reader never left the page a quiet walk returns PTT to, so the
      // poll question PTT asks on its way is not told of.
      if (result.declinedPoll && !this._quietBack) pollHint(this._view, address.board);
      this._endRun({ ok: true });
      return;
    }
    // Going back, a miss means the post is really gone (deleted) — a PINNED
    // post is findable, see aidSearchLanded. There is no number to fall back
    // to by design: say so and stay on the board's list (「游標停在原文章」
    // would be a lie: the cursor is wherever the failed search left it).
    if (missedAtCode(result)) {
      this.active = false;
      // 停在原文章的看板列表：列表視野回到當初離開時（只比板與編號空間，
      // 游標停在哪由失敗的搜尋決定）。
      this._restoreListOf(anchor);
      this._history.abort();
      this._updateBackButton();
      this._hint('找不到原文章 #' + address.aid + '（可能已被刪除），已停在 ' + address.board + ' 列表', 6000, HINT_ERROR);
      this._endRun({ ok: false, missed: true });
      return;
    }
    this._fail(routeFailure(result, address), result.stoppedAt === 'article-code' ? { missed: false } : undefined);
  },

  // The quiet walk back (_stayOnMiss) did not bring PTT to the page shown:
  // the page stays as one PTT did not follow, with the stack's message and
  // pull to retry (NavigationStack.routeMissed), and nothing else is said. A
  // route a disconnect cut leaves the page to the reconnect, as any Back's.
  _quietBackMissed: function(address, result) {
    const msg = routeFailure(result, address);
    this._quietEnd = true;
    if (result.reason !== 'disconnected' && this._core.conn?.isConnected !== false)
      this._core.navigationStack?.routeMissed?.();
    this._fail(msg, { stays: true });
  },

  // Back to a gem page (#325): a directory or an item, by its digest address.
  // PTT arrived: the item is read over its directory again, a directory is
  // the list session's again. It did not: the layer the Back revealed stays,
  // as one PTT did not follow (NavigationStack.routeMissed), with its
  // message and pull to retry; nothing else is said or dropped here.
  // A route a disconnect cut is no page PTT did not follow: the stack keeps
  // the revealed layer for the reconnect (NavigationStack.awaitConnection),
  // which brings PTT there again, and nothing is said (as in _bringEnded).
  _backToDigestEnded: function(address, revealed, result) {
    if (!result.arrived) {
      const msg = routeFailure(result, address);
      if (result.reason === 'disconnected' || this._core.conn?.isConnected === false) {
        this._quietEnd = true;
        return this._fail(msg);
      }
      const stack = this._core.navigationStack;
      stack?.routeMissed?.();
      // Without a stalled layer (no live layer was revealed) the reader is
      // told here, without the native view's wording: nothing drops to it.
      const told = !!stack?.handingOff || this._overArticle;
      this._quietEnd = !told || !!stack?.handingOff;
      this._fail(msg, { stays: true });
      if (!told) this._hint('回不到精華區：' + msg, 0, HINT_ERROR);
      return;
    }
    const entry = this._history.commitBack();
    if (address.item != null) {
      this._landOnArticle(address, null);
      if (entry) {
        if (!revealed) recordFor(this._core).end({ feature: 'aid-back' }, 'done', { only: 'article', article: entry });
        recordFor(this._core).noteBehindList(entry.list || null);
      }
      recordFor(this._core).releaseExternal();
    } else {
      this.active = false;
      this._restoreListOf(entry && Object.assign({}, entry, { list: null }), revealed);
    }
    this._updateBackButton();
    this._hint('已返回 ' + address.board + ' 看板的精華區', 1200);
    this._endRun({ ok: true });
  },

  // An animated Back already revealed the source; synchronize PTT to the
  // exact anchor carried by that Back, including when several are queued.
  backToLayer: function(origin, revealed) {
    const core = this._core;
    return this.back(result => {
      const article = origin.kind === 'aid' || (origin.kind === 'gem' && origin.address?.item != null);
      if (result.ok && article) core.articleGestures.pagePresented(PAGE.ARTICLE);
      else if (result.missed) core.navigationStack.sourceGone();
    }, { origin, revealed });
  },

  // The return button and its shortcut use the same Back as the system when
  // the source is a live layer, which needs no PTT where PTT is not on the page
  // shown. Without a layer, replay the saved origin.
  backFromButton: function() {
    const core = this._core;
    if (!this._originBelow()) return this.back();
    if (core.navigationStack.answeringBack?.()) return core.articleGestures.backDuringHandoff();
    return core.sendNavKeyAsUser?.('ArrowLeft');
  },

  // 重新整理本篇（screen_refresh.js 的文章分支；docs/screen-refresh.md）。
  //
  // pmore 把文章整份讀進來就不再看檔案（mbbsd/pmore.c 沒有任何 reload 路徑），所以
  // 「看新推文」只能重開。**不用 ←→**（live 文小幫手的做法）：← 回列表後游標停在
  // 原本的 crs_ln，但列表重讀之後那個序號可能已經是別篇（置底文在新文進來時整排
  // 往後挪、上方有文被刪…），→ 會靜默開錯篇。改走跳文同一條路：
  //   (Q／免費網址列取 AID) → s<本板>⏎（文章內的 s，more.c → Select()，列表 NEWDIRECT
  //   重讀索引、不顯示進板畫面）→ #<AID>⏎ → ⏎，每一步依畫面內容驗證。
  // 落地後還原閱讀位置：原本停在文末就黏回文末（新推文就在那裡），否則回到同一列。
  //
  // 回 true ＝序列已開始；false ＝這個畫面不能這樣重整（呼叫端給提示）。
  // 跟歷史堆疊無關：dir 'refresh' 不 push、不 commit（返回鈕照舊指向跳文前那篇）。
  refresh: function() {
    if (this.active) return false;
    // 站內信／精華區：s 與 # 都不在（more.c 依 currstat 擋掉），沒有可驗證的重開路。
    const board = this.readingBoard();
    if (!board) return false;
    const ls = this._core.listSession;
    const listOpened = !!(ls && ls.currentAnchor && ls.currentAnchor());
    // 閱讀位置與「在不在文末」都由閱讀紀錄量（好讀：已讀到文末且捲到底 2 列內；
    // 原生：狀態列 100%）。
    const bm = recordFor(this._core).begin('article-refresh', this._ctx());
    const run = makeRun({ board: board, kind: 'aid', aid: null }, 'refresh');
    run.bookmark = bm;
    // 列表好讀從搜尋結果／文摘開的這篇：`s<板>` 回來的還是子列表（# 被拒、游標停板尾），
    // 改走「← 回列表 → ⏎ 開游標上的這篇」——pager 的 ← 是 FULLUPDATE，游標不動，
    // 身後的搜尋結果也原樣保留（_enqueueRefreshViaList）。
    run.viaList = listOpened && !!(bm.list && bm.list.mode === 'select');
    run.originLineIndex = bm.article ? bm.article.lineIndex : this._currentLineIndex();
    run.atBottom = !!(bm.article && bm.article.atBottom);
    this._refreshing = true;
    this.opHint = '重新整理中，請稍候…';
    this._hint('重新整理中…', PROGRESS_HINT_MS);
    this._begin(run);
    return true;
  },

  // 重整的第 0 步：取得本篇 AID（免費網址列優先，落空才按 Q）。
  _enqueueRefreshAid: function(run) {
    const self = this;
    this.resolvePostAid({
      kind: 'refresh-post-info',
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      onDone: function(info, meta) {
        if (!info || !info.aid) {
          // 這篇沒有 AID（極舊文章）。Q 已經把我們丟回列表、而且那個 FULLUPDATE
          // 本身就重讀了索引（read.c read_apply_mode）⇒ 關框＋⏎ 重開游標下那篇，
          // 是唯一剩下的路；序號可能已漂移，所以退到這條時明講。
          if (!meta.boxOpen) {
            self._fail('無法取得文章代碼');
            return;
          }
          self.reopenAfterPostInfo(run.originLineIndex, {
            onFlushed: function() {
              self._fail('畫面已變更');
            },
            onDone: function() {
              self._finishRefresh(run, '已重新整理（本篇無文章代碼，依列表位置重開）');
            },
            onFail: function(reason) {
              self._fail('重開文章失敗（' + reason + '）');
            }
          });
          return;
        }
        // Q 把我們丟回的是搜尋結果／文摘（標題列「系列《」／「文摘《」，框蓋不到第 0 列）：
        // 游標就在這篇上，關框＋⏎ 重開，不繞 `s<板>`（回來仍是子列表、# 被拒）。
        if (meta.boxOpen && isSubListTitle(self._termBuf.getRowText(0, 0, self._termBuf.cols))) {
          self.reopenAfterPostInfo(run.originLineIndex, {
            onFlushed: function() {
              self._fail('畫面已變更');
            },
            onDone: function() {
              self._finishRefresh(run);
            },
            onFail: function(reason) {
              self._fail('重開文章失敗（' + reason + '）');
            }
          });
          return;
        }
        run.target.aid = info.aid;
        if (info.board) {
          run.target.board = info.board;
          run.boardLower = String(info.board).toLowerCase();
        }
        self._enqueueBoardJump(run, false, meta.boxOpen);
      },
      onFail: function(reason) {
        self._fail('取得文章代碼失敗（' + reason + '）');
      }
    });
  },

  // 重整的另一條路（run.viaList）：← 離開 pager（pager_cmd_quit 回 FULLUPDATE，read loop
  // 游標仍在這篇）→ 確認回到這篇的看板列表 → ⏎（_enqueueOpen → _finishRefresh）。
  _enqueueRefreshViaList: function(run) {
    const self = this;
    const boardLower = run.boardLower;
    this._queue.enqueue({
      keys: KEY_LEFT,
      kind: 'refresh-leave-article',
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        return landedOnBoardList(facts, boardLower);
      },
      onDone: function() {
        self._enqueueOpen(run);
      },
      onFail: function(reason) {
        self._fail('回到列表失敗（' + reason + '）');
      }
    });
  },

  _finishRefresh: function(run, msg) {
    this.active = false;
    this.opHint = null;
    this._refreshing = false;
    const er = this._core.easyReading;
    if (er && er.ensureEnabledOnArticle) er.ensureEnabledOnArticle(true);
    // 決策表 'article-refresh' done ＝ 'auto'：在文末就黏回文末，否則同一列；原生
    // pmore 文末用原生 End（reading_record.restoreArticle）。好讀的還原是請求：
    // _pendingEnableOnArticle（落地幀還不完整）時先掛著，累積到位才生效。
    recordFor(this._core).end(
      run.bookmark,
      'done',
      {
        only: 'article',
        article: {
          lineIndex: run.originLineIndex,
          atBottom: run.atBottom,
          easy: run.bookmark && run.bookmark.article ? run.bookmark.article.easy : undefined
        }
      }
    );
    recordFor(this._core).releaseExternal();
    this._updateBackButton();
    this._hint(msg || '已重新整理', 1200);
  },

  // 返回落在列表上（看板錨 `s<板>`、或找不到原文停在列表）：把錨帶著的列表視野
  // 交給閱讀紀錄（只比板與編號空間：server 游標是 getkeep 的，不等於本地選取），
  // 再放開外部 hold 讓列表好讀接手。
  _restoreListOf: function(entry, revealed) {
    const rr = recordFor(this._core);
    if (!revealed && entry && entry.list)
      rr.restoreList(Object.assign({}, entry.list, { matchBoardOnly: true }));
    rr.releaseExternal(revealed ? { landed: true } : undefined);
  },

  // Is a back run available right now (drives the button / the shortcut)? The
  // page stack keeps the page the article was jumped from right below it, or,
  // without a stack, the back history holds the way back to that page. While
  // PTT is not on the page shown, Back needs neither that history nor the end of
  // a run that brings PTT there.
  canGoBack: function() {
    if (this._core.navigationStack?.answeringBack?.()) return !!this._originBelow();
    return !this.active && (!!this._originBelow() || this._history.canGoBack());
  },

  // The anchor for the article we are leaving, by priority (nav_history
  // .chooseAnchor). Must run before the mirrors are entered — see start().
  _captureOriginAnchor: function(targetBoard, lineIndex) {
    return chooseAnchor({
      landed: this._history.landed(),
      articleBoard: this._view._articleBoard,
      targetBoard: targetBoard,
      lineIndex: lineIndex
    });
  },

  // Scroll position as a LINE index rather than pixels: the article is re-read
  // from the server on the way back, so a raw scrollTop would only be right if
  // every row rendered at exactly the same height again.
  // 換算在 term_view.currentLineIndex（手機換行版面要量節點，不能 scrollTop/chh）。
  _currentLineIndex: function() {
    return this._view.currentLineIndex();
  },

  // Take PTT over for a run: lock input and park every session that reads
  // the screen, so PTT's own screens in between are never drawn (#157).
  // opts.fromIdle / opts.keepsListing: list_session.beginExternalNavigation.
  _takeOver: function(opts) {
    // External navigation leaves the result set; its query no longer owns
    // the server list, even if a legacy footer still looks identical.
    clearSearchResultsContext(this._core);
    // Read before the native mirror below: a failure holds this article (#209).
    // A held article (a failed run's cover) counts: the recovery runs under it.
    this._overArticle = !!this._core.articleHold &&
      (articlePresented(this._core) || !!this._core.articleHold.held);
    this._abandoned = false;
    this.active = true;
    this._updateBackButton(); // active → hidden: no second run mid-flight
    // Claim the leaveCurrentPost that our own landing will produce — see
    // noteLeftPost. Armed here (not on success) so a failed run's exit is
    // absorbed too; _fail clears the stack anyway.
    this._ownedLeave = true;

    // Stop the article's easy reading while we drive PTT: functionMode halts
    // its accumulation and paging; when we leave the post its settle logic
    // runs leaveCurrentPost, and the final 2→3 settle edge re-enables easy
    // reading on the TARGET article. While the run is active the screens in
    // between are not drawn on the grid: the view keeps the page shown (#157).
    this._core.easyReading._enterFunctionMode();
    // Park an engaged list session in its functionMode (native mirror,
    // nativeHold, queue flushed) so the shared queue is empty and its reducer
    // absorbs our intermediate clean-list settles. Must run BEFORE we enqueue.
    // A run ends on a board's article or list, never on a mail: one started
    // over the mailbox (Back from the mailbox jump, #325) leaves it.
    if (this._core.listSession)
      this._core.listSession.beginExternalNavigation({
        fromIdle: !!opts.fromIdle, keepsListing: !!opts.keepsListing, toBoard: true
      });
    // 看板列表平滑捲動同理（AID 跳文的逃生前導會經過主功能表／看板列表）。
    if (this._core.boardListSession)
      this._core.boardListSession.beginExternalNavigation();
  },

  // Whether the run under way goes on to an article: a list it passes is not
  // where it ends.
  endsInArticle: function() {
    return this.active && this._toArticle;
  },

  // Shared entry for every run: lock input, put the REAL native screen on
  // screen, then pick the fast (in-article s) or slow (escape preamble) path.
  _begin: function(run) {
    this._pollDeclined = false;
    this._toArticle = !run.target.listOnly && (!!run.target.aid || run.target.pinnedIndex != null || !!run.target.row);
    this._takeOver({ keepsListing: run.target.kind === 'num' && !run.target.subList });
    if (run.overArticle) this._overArticle = true;

    // Already where the escape preamble would have taken us. Skipping it is not
    // just an optimisation: _enqueueEscape SENDS ← and only then judges, and ←
    // at 主功能表 moves the highlight onto G)oodbye (see its own comment on
    // overshoot). The deep-link entry point lands here almost every time — the
    // link is usually opened right after logging in.
    // 重整只從「已證明是 READING 的文章內」出發（refresh() 先驗過），走文章內 s 的快路徑。
    if (run.dir === 'refresh') {
      if (run.viaList) this._enqueueRefreshViaList(run);
      else this._enqueueRefreshAid(run);
      return;
    }
    // 指定看板（continuePicked）：橋接已經進板了，先確認真的停在目標板列表。
    if (run.picked) {
      this._enqueuePickedLanding(run);
      return;
    }
    // openRow's row on the list PTT shows already: located there (its
    // results' search run again first when PTT shows the full list).
    if (run.onList) {
      if (run.onFullList && run.target.subList) this._repeatResultsSearch(run);
      else this._openLocated(run);
      return;
    }
    // 搜尋結果裡的一列（openRow 已驗過人在 pager）：← 回到同一份搜尋結果。
    // Off a READING pager, the results' search runs again on the full list
    // its route reaches (_enqueueMiddle).
    if (run.target.subList && !run.viaFull) {
      this._enqueueBackToSubList(run);
      return;
    }
    if (this._atMainMenu()) {
      this._enqueueBoardJump(run, true, false);
      return;
    }
    // A gem item's pager (#325) takes neither s nor #, and has no Q: the
    // escape preamble goes first.
    if (run.gem) {
      this._enqueueEscape(run, 0, this._screenSignature());
      return;
    }
    let context = this._pagerContext();
    // 超長文（行號四位數以上）的 footer 放不下「(y)回應」那段：more.c#
    // common_pmore_footer_handler 依剩餘寬度退成「(h)說明 (←/q)離開」——與站內信／
    // 精華區的短版一字不差，footer 本身證明不了 READING。列表好讀自己開的文章
    // 有另一份證據（見 start()）；仍要求末列是 pager 狀態列，免得拿陳舊證據
    // 去認一張根本不是 pager 的畫面。有這份證據就能走文章內 `s` 的快路徑；
    // 沒有的話下面的 _enqueueOriginAidUnproven 照樣問 AID，只是改繞主功能表
    // （舊版在這裡不按 Q，返回跑到別篇）。
    if (
      context === 'unknown' &&
      run.listOpened &&
      parseStatusRow(this._termBuf.getRowText(this._termBuf.rows - 1, 0, this._termBuf.cols))
    )
      context = 'reading';
    if (context !== 'reading') {
      // Not provably a board article (站內信 / 精華區 / footer squeezed out):
      // s/# may be dead here, so the board jump goes via the escape preamble.
      // The back anchor is still worth an AID whenever the header names a board
      // — returning by article number is not allowed (see the file header).
      if (run.dir === 'forward' && !run.external && this._view._articleBoard) {
        this._enqueueOriginAidUnproven(run);
        return;
      }
      this._enqueueEscape(run, 0, this._screenSignature());
      return;
    }
    // run.external: no origin anchor was captured (startExternal), so there is
    // nothing for the Q answer to upgrade — spend the command on the jump.
    if (run.dir === 'forward' && !run.external) {
      this._enqueueOriginAid(run);
      return;
    }
    this._enqueueBoardJump(run, false, false);
  },

  // Step 0 (forward jumps only): Q → the post-info box, which is the ONLY way
  // to learn the AID of the article we are leaving (mbbsd/more.c:70 →
  // bbs.c#view_postinfo:3691-3705). That AID becomes the back anchor, and it is
  // the only anchor that survives a `/` search: MODE_SELECT renumbers the list
  // into its own space (read.c:661-665), so a number captured there points at a
  // different article once `s<board>` drops us back on the real list.
  // Same trick BePTT uses for ground truth (see docs/enhanced-addon.md §B).
  //
  // Best effort by design: every failure just continues WITHOUT the upgrade, so
  // the worst case is exactly today's behaviour. Only a flush (the navigation
  // context itself is gone) is fatal, like every other step.
  _enqueueOriginAid: function(run) {
    const self = this;
    this.resolvePostAid({
      kind: 'aid-origin-info',
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      onDone: function(info, meta) {
        if (info) {
          self._history.upgradePendingOriginAid(
            info.board,
            info.aid,
            run.originLineIndex,
            run.originList
          );
          self._noteOrigin(run, info);
          self._updateBackButton();
        }
        // dismissFirst 只在真的按過 Q 時成立：那時框的 pressanykey 還在等，把關框
        // 併進板跳指令比再花一個指令便宜。走免費路徑時沒有框，多送的那個空白會
        // 被 pager 當成 PageDown。
        self._enqueueBoardJump(run, false, meta.boxOpen);
      },
      onFail: function(reason) {
        if (reason === 'timeout') return self._stepFailed('取得文章代碼失敗', reason);
        // Degrade, never fail: the jump itself is still perfectly doable, the
        // back anchor just stays at whatever tier chooseAnchor picked.
        // onFail 只可能來自 Q 那條路（免費路徑沒有失敗這回事）⇒ 框一定開著。
        self._enqueueBoardJump(run, false, true);
      }
    });
  },

  // The article a returnOnMiss run left, once the Q step has named it.
  _noteOrigin: function(run, info) {
    if (info && this._overArticle && run.bookmark && !run.gem) this._leaveArticle(info, run.bookmark);
    if (run.returnOnMiss && info && info.aid && sameBoard(info.board, run.target.board)) run.originAid = info.aid;
  },

  // Step 0 when the footer cannot tell READING from 站內信／精華區 (the squeezed
  // footer of a very long post is byte-identical to theirs) but the header
  // names a board. Same free-path-then-Q as _enqueueOriginAid; what Q does in
  // each candidate context (CONFIRMED by reading the source):
  //   READING  bbs.c:2381 view_postinfo → the box (pressanykey) over the list.
  //            The box itself PROVES READING ⇒ continue exactly like the
  //            reading path (dismiss + `s` on the list).
  //   精華區   more() returns RET_DOQUERYINFO, announce.c:1185-1218's loop hits
  //            `else break` ⇒ back to the 精華區 menu, no box ⇒ probe → miss →
  //            onFail ⇒ escape preamble from wherever we now are.
  //   站內信   has no 看板 in its header (_articleBoard null) ⇒ never gets here.
  _enqueueOriginAidUnproven: function(run) {
    const self = this;
    this.resolvePostAid({
      kind: 'aid-origin-info',
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      onDone: function(info, meta) {
        if (info) {
          self._history.upgradePendingOriginAid(
            info.board,
            info.aid,
            run.originLineIndex,
            run.originList
          );
          self._noteOrigin(run, info);
          self._updateBackButton();
        }
        if (meta.boxOpen) self._enqueueBoardJump(run, false, true);
        // Free path: nothing was sent, READING is still unproven.
        else self._enqueueEscape(run, 0, self._screenSignature());
      },
      onFail: function(reason) {
        if (reason === 'timeout') return self._stepFailed('取得文章代碼失敗', reason);
        self._enqueueEscape(run, 0, self._screenSignature());
      }
    });
  },

  // 「本篇是哪一篇」的免費路徑：文章本文末尾那行
  //   ※ 文章網址: https://www.ptt.cc/bbs/<Board>/M.<v1>.A.<v2>.html
  // 已經把檔名寫在畫面上，aid_codec 直接換算成 AID ⇒ **零指令、畫面完全不動**。
  // 按 Q 相對之下很貴：mbbsd/bbs.c:2375-2377 回 FULLUPDATE，一定被抛回文章列表，
  // 得再花 ␣ + ⏎ 兩個指令回來（使用者看得到畫面在閃）。
  //
  // 回 { board, aid } 或 null（null ⇒ 呼叫端退回按 Q，行為與這個功能不存在時相同）。
  //
  // **看板守門不可省**：轉錄文會原樣複製原文內容、連原文那行網址一起帶進來
  // （mbbsd/bbs.c:2162-2179）。所幸 pttbbs 擋掉同板轉錄（bbs.c:2097「同板不需轉錄。」），
  // 所以「網址裡的看板 ≠ 目前文章的看板」就足以判定看板間轉錄的原文。
  // **但信箱轉錄擋不住**（mbbsd/mail.c:2067：先把文章寄到自己信箱、再從信箱轉回同一個
  // 看板 ⇒ 網址看板與本篇相同）：轉錄文本身沒有網址列，所以一看到列首的
  // 「※ [本文轉錄自 …]」就整篇放棄免費路徑、退回按 Q（aid_parse.isCrossPostHeaderLine）。
  findLocalPostAid: function() {
    const buf = this._termBuf;
    // pageState 3 = READING。不在文章裡時畫面上的網址列不代表「本篇」。
    if (!buf || buf.pageState !== 3 || !buf.getRowText) return null;
    const board = this._view && this._view._articleBoard;
    // 站內信／精華區沒有看板（comment_parse 會把 _articleBoard 清成 null）：
    // 沒有看板就守不了門，也組不出連結。
    if (!board) return null;

    const acc = buf.pageLines;
    let hit;
    if (acc && acc.length) {
      // 好讀累積長頁可以長到數千列，但它只會往後 concat（screen_annotate_cache.js
      // 的不變量），所以只掃「這次新增的那幾列」。換文章／_healFromTop 會把
      // pageLines 清掉重建 ⇒ 長度變短或開頭變了就把游標與命中一起歸零。開頭取前三列
      // （作者、標題、時間）：同作者同板的另一篇首列一字不差（作者搜尋結果，#74）。
      const head = acc.slice(0, 3).map((line, r) => buf.getRowText(r, 0, buf.cols, acc)).join('\n');
      if (acc.length < this._urlScanLen || head !== this._urlScanHead)
        this.resetLocalPostAidScan();
      this._urlScanHead = head;
      if (!this._urlScanHit && !this._urlScanForwarded) {
        for (let r = this._urlScanRow; r < acc.length; ++r) {
          const text = buf.getRowText(r, 0, buf.cols, acc);
          // 轉錄標頭在網址之前 ⇒ 之後的網址都是被轉錄的原文（見 aid_parse.isCrossPostHeaderLine）。
          if (isCrossPostHeaderLine(text)) {
            this._urlScanForwarded = true;
            break;
          }
          const found = parseArticleUrlLine(text);
          if (found) {
            this._urlScanHit = found;
            break;
          }
        }
        this._urlScanRow = acc.length;
      }
      this._urlScanLen = acc.length;
      hit = this._urlScanForwarded ? null : this._urlScanHit;
    } else {
      // 原生模式沒有累積頁，只有眼前這 24 列——每次重掃即可（便宜，也不會過期）。
      // 轉錄標頭可能已經捲出這一屏：只看得到網址時仍會誤認 ⇒ 這是原生模式的已知
      // 盲點（看不到就不知道），好讀累積頁從第一列掃起才是完整判準。
      this.resetLocalPostAidScan();
      for (let r = 0; r < buf.rows && !hit; ++r) {
        const text = buf.getRowText(r, 0, buf.cols);
        if (isCrossPostHeaderLine(text)) return null;
        hit = parseArticleUrlLine(text);
      }
    }
    if (!hit) return null;
    return String(hit.board).toLowerCase() === String(board).toLowerCase()
      ? hit
      : null;
  },

  resetLocalPostAidScan: function() {
    this._urlScanRow = 0;
    this._urlScanLen = 0;
    this._urlScanHead = '';
    this._urlScanHit = null;
    this._urlScanForwarded = false;
  },

  // 取得本篇 AID 的統一入口：先試免費路徑，落空才按 Q。
  //
  // onDone(info, meta) 的 **meta.boxOpen 不可忽略**：它說的是「Q 的資訊框現在正開著、
  // 需要關掉」。走免費路徑時根本沒按 Q，若呼叫端照舊送關框的 ␣，那個空白會被 pager
  // 當成 PageDown、後面的 ⏎ 又再翻一頁 ⇒ 使用者的閱讀位置被弄丟。
  resolvePostAid: function(handlers) {
    const local = this.findLocalPostAid();
    if (local) {
      handlers.onDone(local, { boxOpen: false });
      return;
    }
    this.queryPostAid({
      kind: handlers.kind,
      onFlushed: handlers.onFlushed,
      onDone: function(info) {
        handlers.onDone(info, { boxOpen: true });
      },
      onFail: handlers.onFail
    });
  },

  // The Q post-info transaction itself (postInfoQueryStep), shared by the
  // jump's anchor upgrade above, by "複製本篇連結" (deep_link_controller) and
  // by the article information over an article (post_info.js).
  //
  // onDone receives { aid, board } (board may be null) or null, and with
  // handlers.box the whole box (postInfoQueryStep's wholeBox). Dismissing the
  // box is the CALLER's job: the jump folds it into its next command, a caller
  // with no next command must send dismissPostInfo() itself or the user is left
  // staring at the box.
  queryPostAid: function(handlers) {
    this._queue.enqueue({
      ...postInfoQueryStep({ wholeBox: !!handlers.box }),
      kind: handlers.kind || 'aid-post-info',
      onFlushed: handlers.onFlushed,
      onDone: function(result) {
        handlers.onDone(result.info, result.box);
      },
      onFail: function(reason) {
        handlers.onFail(reason);
      }
    });
  },

  // Put the reader back on the post after a Q that was asked purely to LEARN the
  // AID (「複製本篇連結」). Reading the info box is not free: mbbsd/bbs.c:2375-2377
  // answers RET_DOQUERYINFO with `view_postinfo(...); return FULLUPDATE;` — the
  // FULLUPDATE leaves the pager and repaints the LIST. So after Q the user is on
  // the article list no matter what, with the cursor still parked on the post
  // (i_read never moved it). Two keys put it back:
  //   ␣  dismiss the box's pressanykey → the list
  //   ⏎  reopen the post under the cursor
  // The jump path never needed this because its next step (s<board>) is a list
  // command anyway — which is exactly why this only showed up once the copy
  // action started using the same Q (live-verified 2026-08-16: 複製完就跳出文章).
  //
  // lineIndex (optional): the reading position to restore once the post has
  // grown back — same one-shot easy reading uses for an AID back run.
  reopenAfterPostInfo: function(lineIndex, handlers) {
    const self = this;
    const h = handlers || {};
    this._queue.enqueue({
      keys: KEY_DISMISS,
      kind: 'aid-post-info-dismiss',
      fullRepaint: true,
      onFlushed: h.onFlushed,
      // The list is where Q leaves us; a still-article frame means the box was
      // never up (nothing to dismiss) and we are already home.
      expect: function(snapshot, facts) {
        if (facts.kind === 'clean-list') return { onList: true };
        if (facts.kind === 'article') return { onList: false };
        return !!parseStatusRow(facts.rowTexts[facts.rows - 1] || '')
          ? { onList: false }
          : false;
      },
      onDone: function(result) {
        if (!result.onList) {
          if (h.onDone) h.onDone();
          return;
        }
        self._enqueueReopen(lineIndex, h);
      },
      onFail: h.onFail || function() {}
    });
  },

  _enqueueReopen: function(lineIndex, h) {
    const self = this;
    this._queue.enqueue({
      keys: '\r',
      kind: 'aid-post-info-reopen',
      fullRepaint: true,
      onFlushed: h.onFlushed,
      expect: function(snapshot, facts) {
        if (facts.kind === 'article') return true;
        return !!parseStatusRow(facts.rowTexts[facts.rows - 1] || '');
      },
      onDone: function() {
        recordFor(self._core).restoreArticle({ lineIndex: lineIndex }, 'origin');
        if (h.onDone) h.onDone();
      },
      onFail: h.onFail || function() {}
    });
  },

  // A key of the run failed with `reason` ('timeout': PTT did not answer it).
  // A run the reader left says so (abandon).
  _stepFailed: function(what, reason) {
    const lost = reason === NOT_ARRIVED.TIMEOUT;
    this._fail(what + '（' + reason + '）', lost && { lost, ...(this._abandoned && { unanswered: true }) });
  },

  // Step 0 (only when the pager is not currstat == READING): ← until 【主功能表】.
  // One press per command so every level is confirmed by CONTENT before the next
  // key goes out — a blind burst would be typeahead-swallowed (protocol §1/§2)
  // and could overshoot into 主功能表's ← (which highlights G)oodbye).
  _enqueueEscape: function(run, step, prevSig) {
    const self = this;
    this._queue.enqueue({
      keys: KEY_LEFT,
      kind: 'aid-escape',
      fullRepaint: true,
      // Same reason as the other steps: flush() is silent by contract, and a
      // dropped command would leave `active` stuck true (every keystroke
      // swallowed at the term_view entry point, with no way back).
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        if (isMainMenuRow(facts.rowTexts[0] || ''))
          return { menu: true };
        // ← 往上退一層永遠不會落在文章畫面（文章→列表、信件→信箱、精華區文章→
        // 目錄）。文章幀只可能是好讀自動翻頁那個還在線上的 PageUp/PageDown 的遲到
        // 回應：算成「退了一層」會讓之後每一步都慢一拍，最後一個 ← 落在主功能表上
        // （反白移到 G)oodbye）。繼續等真正的回應。
        if (facts.kind === 'article') return false;
        const sig = screenSignature(facts.rowTexts);
        // Unchanged screen = ← did nothing (or was swallowed): NOT a level up.
        // Stay in flight → probe → miss → visible fail, never a silent retry.
        return sig === prevSig ? false : { sig: sig };
      },
      onDone: function(result) {
        if (result.menu) {
          self._enqueueBoardJump(run, true, false);
          return;
        }
        if (step + 1 >= MAX_ESCAPE_STEPS) {
          self._fail('退不回主功能表（層數過多）');
          return;
        }
        self._enqueueEscape(run, step + 1, result.sig);
      },
      onFail: function(reason) {
        self._stepFailed('退不回主功能表', reason);
      }
    });
  },

  // Dismiss the 進板畫面 that ReadSelect() → Read() shows on this session's first
  // entry to a board (mbbsd/bbs.c:4482-4492: more(notes) then pressanykey()).
  // ← leaves the pmore pager AND satisfies pressanykey, so one key handles both.
  // `entry` is the screen this round answers: ← for the 進板畫面, 晚點再說 for
  // PTT's poll question (#430, entryDismissKey).
  _enqueueEnterBoardDismiss: function(run, round, entry) {
    const self = this;
    this._queue.enqueue({
      keys: entryDismissKey(entry),
      kind: 'aid-board-enter',
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: this._boardLandingExpect(run.boardLower),
      onDone: function(result) {
        self._onBoardLanding(run, result, round);
      },
      onFail: function(reason) {
        self._stepFailed('進入看板 ' + run.target.board + ' 失敗', reason);
      }
    });
  },

  // Shared by the via-menu board jump and its dismiss rounds (menuBoardLanding).
  // A landing carries the board's name as PTT's list spells it.
  _boardLandingExpect: function(boardLower) {
    return function(snapshot, facts) {
      const result = menuBoardLanding(facts, boardLower);
      return result.landed ? { ...result, board: facts.boardName } : result;
    };
  },

  _onBoardLanding: function(run, result, round) {
    // The board whose poll question was declined, for the hint (pollHint).
    if (result.poll) run.declinedPoll = run.target.board;
    else if (result.landed && run.declinedPoll && result.board) run.declinedPoll = result.board;
    if (run.declinedPoll) this._pollDeclined = run.declinedPoll;
    if (result.landed) {
      this._enqueueMiddle(run);
      return;
    }
    if (round + 1 >= MAX_ENTER_DISMISS) {
      this._fail('進板畫面未關閉（' + run.target.board + '）');
      return;
    }
    this._enqueueEnterBoardDismiss(run, round + 1, result);
  },

  // The board is now open on its clean list: pick the step that parks the
  // cursor on the target article: #<aid>, or stop on the list (board anchor —
  // see nav_history.js for why there is no article-number tier).
  _enqueueMiddle: function(run) {
    // # 與跳號都要完整列表（子列表的 # 被拒、編號是另一個空間）。只停在列表的那幾種
    // 收尾（看板錨、goto）與重開游標上的原文（reopen）照舊留在子列表。
    if (run.onSubList && (run.target.aid || run.target.num != null)) {
      this._enqueueLeaveSubList(run);
      return;
    }
    if (run.target.aid) {
      this._enqueueAidSearch(run);
      return;
    }
    if (run.target.row) {
      if (run.target.subList) this._repeatResultsSearch(run);
      else this._openLocated(run);
      return;
    }
    if (run.target.num != null) {
      this._enqueueNumJump(run);
      return;
    }
    // 挑板取消後重開原文：游標就停在原文上（reopenPicked）。
    if (run.dir === 'reopen') {
      this._enqueueOpen(run);
      return;
    }
    // The rest stop on the list: goto runs.
    if (run.target.end) this._enqueueEnd(run);
    else this._finishGoto(run);
  },

  _finishGoto: function(run) {
    this.active = false;
    this.opHint = null;
    // A run that ends on the board's list its last step verified (the board
    // switch, #262) has the list session present it at once (landed): waiting
    // for the idle probe would leave PTT's own list on the grid in between. The
    // other goto runs (shortcut search, thread jumps, agent tools) keep the
    // quiet wait: their callers finish the page change themselves.
    recordFor(this._core).releaseExternal(run.forList || run.presentsList ? { landed: true } : undefined);
    this._history.invalidate();
    this._updateBackButton();
    if (!this._quietEnd) this._hint('已進入 ' + run.target.board + ' 看板', 1200);
    // The board's list is where the run ends and its poll question was
    // declined on the way (#430): the list says the board runs one.
    if (run.declinedPoll) pollHint(this._view, run.declinedPoll);
    this._endRun({ ok: true });
  },

  // `<編號>⏎` for the agent's older page (startBoard opts.num): PTT's list
  // page with that number, nothing opened. 落地指紋同 list_session 的 open-jump
  // （游標停在該編號、在條目區、行首）。fullRepaint：跳到游標已在的那列時 server
  // 零回應（見 list_session _enqueueCursorSyncJump）。
  _enqueueNumJump: function(run) {
    const self = this;
    const num = run.target.num;
    this._queue.enqueue({
      keys: String(num) + '\r',
      kind: 'agent-num-jump',
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        return numJumpLanded(facts, num);
      },
      onDone: function() {
        self._finishGoto(run);
      },
      onFail: function(reason) {
        self._fail(reason === 'miss' ? '找不到第 ' + num + ' 篇' : '跳至第 ' + num + ' 篇逾時');
      }
    });
  },

  // End：停在板尾（置底文之後的最後一列）。落地指紋見 endLanded。
  _enqueueEnd: function(run) {
    const self = this;
    this._queue.enqueue({
      keys: '\x1b[4~',
      kind: 'agent-list-end',
      // 已在板尾時原生 End 零回應（list_session jump-end 同理）。
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        if (!endLanded(facts)) return false;
        run.endFacts = facts;
        return true;
      },
      onDone: function() {
        if (run.target.pinnedIndex != null) self._enqueuePinnedPick(run);
        else self._finishGoto(run);
      },
      onFail: function(reason) {
        self._fail('移到 ' + run.target.board + ' 板尾失敗（' + reason + '）');
      }
    });
  },

  // 板尾 → 第 pinnedIndex 篇置底：游標在最後一個非空列（endLanded），置底文排在一般
  // 文章之後（read.c 的 .DIR.bottom 接在 last_line 之後）⇒ 往上數 k 列就到。認不出
  // （畫面上沒有那一篇、游標不在它下方）就停手，不猜。
  _enqueuePinnedPick: function(run) {
    const self = this;
    const facts = run.endFacts;
    const rows = pinnedRowsOnScreen(facts);
    const target = rows[run.target.pinnedIndex];
    if (target == null || !facts || target > facts.curY) {
      this._fail('找不到 ' + run.target.board + ' 第 ' + (run.target.pinnedIndex + 1) + ' 篇置底文');
      return;
    }
    const steps = facts.curY - target;
    if (steps === 0) {
      this._enqueueOpen(run);
      return;
    }
    this._queue.enqueue({
      keys: '\x1b[A'.repeat(steps),
      kind: 'agent-pinned-pick',
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, f) {
        if (!f || f.curY !== target || f.curX > 1) return false;
        const e = parseListEntry((f.rowTexts || [])[target] || '');
        return !!(e && e.pinned);
      },
      onDone: function() {
        self._enqueueOpen(run);
      },
      onFail: function(reason) {
        self._fail('移到置底文失敗（' + reason + '）');
      }
    });
  },

  // Step 1: s <board> ⏎ — the board-search jump. Lands on the target board's
  // clean list; a candidate menu / typo never satisfies the expect and ends as a
  // visible miss on the probed full frame.
  //   viaMenu=false: sent from INSIDE the article (pmore handles s directly,
  //     more.c:177 → Select()). The landing is the board's list, but the board's
  //     進板畫面 can come first: live PTT shows it on the session's first entry
  //     to a board (a note without a footer, blank last row, nothing to dismiss
  //     it but a key), so the expect also knows that shape (boardEntryScreen).
  //   viaMenu=true:  sent at 主功能表 after the escape preamble (menu.c:498 →
  //     ReadSelect() → do_select() + Read()), so the landing may be preceded by
  //     the board's 進板畫面 + pressanykey — dismissed by _onBoardLanding.
  //   dismissFirst: the Q post-info box is still up (its pressanykey is waiting
  //     for exactly one key), so the sequence is prefixed with a space — see
  //     KEY_DISMISS for why that key and not \f. Sent in the SAME write as the
  //     rest: pttbbs drains the whole input buffer without pausing, so the
  //     dismissal and the board switch land in one output burst and the screen
  //     never settles in between.
  _enqueueBoardJump: function(run, viaMenu, dismissFirst) {
    const self = this;
    const board = run.target.board;
    const boardLower = run.boardLower;
    noteBoardEntry(board);
    this._queue.enqueue({
      keys: (dismissFirst ? KEY_DISMISS : '') + 's' + board + '\r',
      kind: 'aid-board-jump',
      fullRepaint: true,
      // The queue is SHARED with list_session, whose cleanup / native-mirror
      // switches / disconnect all call flush() — which is silent by contract
      // (no onFail). Without this hook the dropped step would leave `active`
      // stuck true forever and every keystroke swallowed at the term_view
      // entry point, with no way back.
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      // 文章內的 s 從搜尋結果出發時落在目標板的搜尋結果（landedOnBoardList）；主功能表的
      // s 走 ReadSelect→Read()，新的 i_read 不繼承搜尋模式（read.c#i_read 開頭清 MODE_SELECT）。
      expect: viaMenu
        ? this._boardLandingExpect(boardLower)
        : function(snapshot, facts) {
            const landed = landedOnBoardList(facts, boardLower);
            if (landed) return landed;
            // The Q box waits for a key too, until the space in this same
            // write reaches PTT: it is not the board's entry screen.
            if (dismissFirst && postInfoBoxShown(facts.rowTexts || [])) return false;
            return entryDismiss(facts);
          },
      onDone: function(result) {
        if (viaMenu || result.dismiss) {
          self._onBoardLanding(run, result, 0);
          return;
        }
        run.onSubList = !!result.sub;
        self._enqueueMiddle(run);
      },
      onFail: function(reason) {
        self._stepFailed('切換看板 ' + board + ' 失敗', reason);
      }
    });
  },

  // continuePicked 的第一步：只送 \f 拿一幀整畫面，確認停在目標板的乾淨列表才送 #。
  // 不是（板名被 PTT 判成別的、進板失敗）就停手：在別的畫面送 # 會被當成別的指令。
  _enqueuePickedLanding: function(run) {
    const self = this;
    const boardLower = run.boardLower;
    this._queue.enqueue({
      keys: '',
      kind: 'aid-picked-landing',
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        return landedOnBoardList(facts, boardLower);
      },
      onDone: function(result) {
        run.onSubList = !!result.sub;
        self._enqueueMiddle(run);
      },
      onFail: function(reason) {
        self._fail('未進入看板 ' + run.target.board + '（' + reason + '）');
      }
    });
  },

  // 搜尋結果／文摘裡 # 被拒（read.c select_by_aid：MODE_SELECT 一律「此狀態下無法使用
  // 搜尋文章代碼(AID)功能」），編號也是子列表自己的空間 ⇒ 先 ← 回完整列表。子列表上的 ←
  // 是 read_cmd_quit 的「離開搜尋」分支（board_select＋游標留在同一篇的真實位置），
  // 不會離開看板；完整列表上的 ← 才是離板，所以只在認得出子列表時送。
  _enqueueLeaveSubList: function(run) {
    const self = this;
    const boardLower = run.boardLower;
    run.onSubList = false;
    run.leftSubList = true;
    this._queue.enqueue({
      keys: KEY_LEFT,
      kind: 'aid-leave-sublist',
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        const landed = landedOnBoardList(facts, boardLower);
        return landed && !landed.sub ? landed : false;
      },
      onDone: function() {
        self._enqueueMiddle(run);
      },
      onFail: function(reason) {
        self._stepFailed('離開搜尋結果失敗', reason);
      }
    });
  },

  // openRow 搜尋結果的第一步：文章內 ← 回到同一板的子列表（搜尋結果／文摘）。
  // ← lands on the board's full list when PTT has left the results (a jump
  // by article code from an article opened from them goes through the full
  // list): their numbers name other articles there, so the results' search
  // runs again first (_repeatResultsSearch).
  _enqueueBackToSubList: function(run) {
    const self = this;
    const boardLower = run.boardLower;
    this._queue.enqueue({
      keys: KEY_LEFT,
      kind: 'aid-back-sublist',
      fullRepaint: true,
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        // 文章幀＝好讀自動翻頁還在線上的遲到回應（同 _enqueueEscape），繼續等。
        if (facts.kind === 'article') return false;
        return landedOnBoardList(facts, boardLower);
      },
      onDone: function(landed) {
        if (landed.sub) self._openLocated(run);
        else self._repeatResultsSearch(run);
      },
      onFail: function(reason) {
        self._stepFailed('回到搜尋結果失敗', reason);
      }
    });
  },

  // Step 2: # <aid> ⏎ — the in-board AID search. Landing judgement (including
  // the ★pinned case) lives in aidSearchLanded, shared with long_push_session.
  _enqueueAidSearch: function(run) {
    const self = this;
    const aid = run.target.aid;
    this._queue.enqueue({
      keys: '#' + aid + '\r',
      kind: 'aid-search',
      fullRepaint: true,
      // The queue is SHARED with list_session, whose cleanup / native-mirror
      // switches / disconnect all call flush() — which is silent by contract
      // (no onFail). Without this hook the dropped step would leave `active`
      // stuck true forever and every keystroke swallowed at the term_view
      // entry point, with no way back.
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        return aidSearchLanded(facts);
      },
      onDone: function() {
        if (run.target.listOnly) self._finishGoto(run);
        else self._enqueueOpen(run);
      },
      onFail: function(reason, facts) {
        // PTT refused # there (search results whose title row omits their
        // tail, #372): its box is closed so PTT shows the list again, and the
        // run fails without guessing where it is.
        if (reason === 'miss' && codeSearchRefused(facts) &&
            self._dismissMissBox(run, facts, function() {
              self._fail('此處無法用文章代碼找文章 #' + aid, { landed: true });
            })) return;
        if (reason === 'miss' && run.forList && self._dismissMissBox(run, facts)) return;
        if (reason === 'miss' && run.returnOnMiss && run.dir !== 'return' && run.originAid &&
            self._dismissMissBox(run, facts, function() { self._returnToOrigin(run); })) return;
        // Any other jump by code (a deep link, a jump to another board) ends
        // on the board's list as easy reading (#461).
        if (reason === 'miss' && self._missEndsOnList(run) &&
            self._dismissMissBox(run, facts, function() { self._missedOnList(run); })) return;
        self._fail(
          reason === 'miss' ? '找不到文章 #' + aid : 'AID 搜尋逾時',
          reason === 'miss' ? { missed: true } : { missed: false, lost: true }
        );
      }
    });
  },

  // `#` found no such article and PTT waits on its message box (read.c#
  // search_aid: vmsg, then FULLUPDATE): the box's own dismissing key, then the
  // run ends as a miss once the board's list is back. false = no box on the
  // screen to dismiss (the caller fails the run as it would). `onList`: the
  // run goes on from the board's list instead (returnOnMiss).
  _dismissMissBox: function(run, facts, onList) {
    const buf = this._termBuf;
    const box = resolveDismiss({
      lastRowText: buf.getRowText(buf.rows - 1, 0, buf.cols),
      cursorOnInputField: !!(buf.isCursorOnInputField && buf.isCursorOnInputField())
    });
    if (!box) return false;
    const self = this;
    const end = function(landed) {
      self._fail('找不到文章 #' + run.target.aid, { missed: true, landed: landed === true });
    };
    this._queue.enqueue({
      keys: box.bytes,
      kind: 'aid-miss-dismiss',
      fullRepaint: true,
      onFlushed: function() {
        end(false);
      },
      expect: function(snapshot, landed) {
        return landedOnBoardList(landed, run.boardLower) ? true : false;
      },
      onDone: function() {
        if (onList) onList();
        else end(true);
      },
      onFail: function() {
        end(false);
      }
    });
    return true;
  },

  // A jump by code whose article is not there closes PTT's box (#461) and ends
  // on the board's list or the page it was made from, when easy reading
  // presents them: every page is easy reading's then, and
  // PTT's position is known once its box is closed. With easy reading off the
  // reader is on PTT's own screens, which keep the box as PTT shows it.
  // Refreshing an article, the way back to one, reconnect's route, an open of
  // a list row, a run the reader already left, and the runs that select an
  // article for a caller end as they always have.
  _missEndsOnList: function(run) {
    return run.dir === 'forward' && !run.target.listOnly && !this._refreshing && !this._resuming &&
      !this._switching && !this._abandoned && easyReadingOn(readValuesWithDefault());
  },

  // PTT closed its "no such article" box and shows the board's list (#461). A
  // jump the reader made from a list or an article stays on that page
  // (_stayOnMiss); any other, such as a link handed to the app, ends on the
  // board's list. The list session presents it at once (landed), the
  // failure notice says the article is not there and, on a board whose poll
  // question was declined on the way, the poll hint follows it (#430). The
  // list stacks over the page the jump left (NavigationStack.jumpMissed: an
  // article or a list, with the jump's own route back to it), or over the
  // home dashboard the jump started from, which a Back reveals as from any
  // board opened there. A page with neither (a board list) keeps no layer.
  _missedOnList: function(run) {
    const core = this._core;
    const board = run.target.board;
    const msg = '找不到文章 #' + run.target.aid;
    const origin = this._history.pendingOrigin();
    const left = this._jumpPresentation?.left;
    this.active = false;
    this.opHint = null;
    this._overArticle = false;
    // The desktop's return pill offers no way back from a list: the route back
    // lives on the page's live layer.
    this._history.abort();
    // A link while the board's own list shows ends on that list too: it is
    // the page left.
    const stays = !run.link || (left?.kind === PAGE.ARTICLE_LIST && sameBoard(left.board, board));
    if (stays && left && this._stayOnMiss(run, left, origin, msg)) return;
    if (left) core.navigationStack?.jumpMissed?.(left, board);
    else if (core.homeDashboard?.state?.visible) core.articleGestures?.captureHomeLayer?.(board);
    recordFor(core).releaseExternal({ landed: true, unchanged: true });
    this._updateBackButton();
    if (!this._quietEnd) {
      this._hint('AID 跳文失敗：' + msg, 0, HINT_ERROR);
      if (this._pollDeclined) pollHint(this._view, this._pollDeclined);
    }
    this._endRun({ ok: false, error: msg, missed: true, landed: true, listed: true }, origin);
  },

  // The jump the reader made from the page shown, a list or an article, found
  // no such article (#461): the page stays, with the failure notice and the
  // poll hint after it, and PTT is walked back to it by the jump's verified
  // route back (`origin`), as a Back from the board's list would walk it
  // (ArticleGestures.keepMissed): the page stays usable meanwhile, and what
  // the reader does runs once PTT is back. That walk back is a run of its
  // own, which says nothing (_quietBack). Returns whether the page stays; a
  // page that cannot be kept ends the jump on the board's list, as a link's.
  _stayOnMiss: function(run, left, origin, msg) {
    const core = this._core;
    const stack = core.navigationStack;
    if (!core.articleGestures?.keepMissed || stack?.pending !== left || stack.handingOff) return false;
    const back = this._routeBackTo(left, origin);
    if (!back) return false;
    const told = !this._quietEnd;
    const poll = told && this._pollDeclined;
    const presentation = this._jumpPresentation;
    this._jumpPresentation = { covered: presentation.covered };
    this._endRun({ ok: false, error: msg, missed: true, stayed: true });
    this._missedBack = true;
    let kept = false;
    try {
      kept = !!core.articleGestures.keepMissed(left, run.target.board, back);
    } finally {
      this._missedBack = false;
    }
    if (!kept) {
      // The board's list then, with no page under it.
      recordFor(core).releaseExternal({ landed: true, unchanged: true });
      this._updateBackButton();
    }
    if (told) {
      this._hint('AID 跳文失敗：' + msg, 0, HINT_ERROR);
      if (poll) pollHint(this._view, poll);
    }
    return true;
  },

  // The jump from an article found no such code (#281): PTT is back on the
  // board's list, so the article left is opened again by its own code, in the
  // same run (nothing native shows, nothing is held), at its reading position.
  _returnToOrigin: function(run) {
    run.missedAid = run.target.aid;
    run.target = Object.assign({}, run.target, { aid: run.originAid });
    run.dir = 'return';
    this._enqueueAidSearch(run);
  },

  // The article is open (Enter answered with it): hand it the list row it was
  // opened from (the identity of an article without a header, #77), unlock,
  // hand over to easy reading, and end the run as its direction ends it.
  _opened: function(run, rowContext) {
    // Opened after the reader left (abandon): PTT shows the article, which
    // nothing presents; the caller brings PTT back to the list.
    if (this._abandoned) {
      this.active = false;
      this.opHint = null;
      this._history.invalidate();
      this._updateBackButton();
      this._endRun({ ok: false, error: 'abandoned', opened: true });
      return;
    }
    this._view.adoptListRowContext(rowContext);
    if (run.dir === 'refresh') {
      // 同下面的 ORDER INVARIANT：_finishRefresh 先解鎖 active 再交給好讀。
      this._finishRefresh(run);
      return;
    }
    this.active = false;
    // ORDER INVARIANT: unlock `active` FIRST, then hand over to easy reading.
    // easy_reading._send's first gate is `if (aidNavigation.active) return`, so
    // calling enterEasyReading() before the unlock would let the PageDown its
    // replayed notify queues be swallowed whole — the article would sit on page
    // one with the paging transaction already marked in-flight.
    //
    // And BEFORE requestScrollRestore below: the restore is driven by
    // _onViewUpdated, which only runs while easy reading is accumulating.
    //
    // Why this call is needed at all: the target article arrives on a 0→3
    // settle edge (the preceding AID-search screen has a blank footer row —
    // see _enqueueAidSearch — so it settles as pageState 0), which
    // nextEasyReadingState deliberately does not accept. See
    // nextEasyReadingExternalLanding.
    if (this._core.easyReading && this._core.easyReading.ensureEnabledOnArticle)
      this._core.easyReading.ensureEnabledOnArticle(true);
    // Only here — with the article really open — does the stack move.
    let origin;
    if (run.dir === 'return') {
      this.opHint = null;
      // Not a jump: the back stack stays as it was before it.
      this._history.abort();
      this._updateBackButton();
      // 決策表 'article-aid-jump' fail：回原列（好讀的還原是請求，累積到位才套用）。
      recordFor(this._core).end(run.bookmark, 'fail', { only: 'article' });
      recordFor(this._core).releaseExternal();
      this._endRun({ ok: false, missed: true, returned: true });
      return;
    } else if (run.dir === 'reopen') {
      this.opHint = null;
      // 決策表 'aid-board-pick' cancel：回原列（好讀的還原是請求，累積到位才套用）。
      recordFor(this._core).end(run.bookmark, 'cancel', { only: 'article' });
      this._updateBackButton();
      this._hint('已回到原文', 1200);
    } else if (run.dir === 'goto') {
      this.opHint = null;
      this._history.invalidate();
      this._updateBackButton();
      // A pinned article has no number: it is named by its place among them.
      const t = run.target;
      const what = t.pinnedIndex != null ? ' ' + t.board + ' 第 ' + (t.pinnedIndex + 1) + ' 篇置底文' : '第 ' + t.num + ' 篇';
      if (!run.quiet) this._hint('已開啟' + what, 1200);
    } else {
      origin = this._history.commitJump();
      this._updateBackButton();
      // Replace the long-lived "跳至…" progress banner (15s) with a short
      // confirmation so it fades right away instead of lingering into the
      // opened article.
      this._hint('已跳至 #' + run.target.aid, 1200);
    }
    recordFor(this._core).releaseExternal();
    this._endRun({ ok: true }, origin);
    this._recordOpened(run, origin);
  },

  // How the article was opened (NavigationStack.articleOpened): by its code, or
  // from its row. One that a code in itself opened again is the same page. A
  // gem item's 到原文 opens the post it copies, another page (#325).
  _recordOpened: function(run, origin) {
    const same = origin?.kind === 'aid' && origin.aid === run.target.aid && sameBoard(origin.board, run.target.board);
    if (same || (run.dir !== 'forward' && run.dir !== 'goto')) return;
    this._core.navigationStack?.articleOpened?.({ byCode: run.dir === 'forward' });
  },

  // openRow's row where PTT lists it now: PageRoute.locate finds it by its
  // identity on the list PTT shows (the full list, or the search results ←
  // went back to), confirms it, then sends Enter (expect: the article) at once
  // after the confirmation (#361). Nothing is sent for the row before that.
  _openLocated: function(run) {
    if (this._abandoned) return this._fail('已離開');
    const t = run.target;
    // The identity of an article without a header (#77): the row the reader
    // picked, the same article the confirmed row of PTT's list shows.
    const rowContext = articleContextFromListRow(t.rowText, t.board);
    const when = found => {
      if (this._abandoned) return false;
      if (t.shown) this._core.shownList?.entering?.(t.shown.page, t.shown.num, found.sure);
      return true;
    };
    const enter = { keys: '\r', kind: 'aid-open', fullRepaint: false, expect: articleLanded, when };
    const target = { board: t.board, list: t.subList ? 'results' : 'full', row: t.row, lastNum: t.num, act: enter, around: t.around };
    this._locating = run;
    if (!this._core.pageRoute.locate(target, result => this._openRowEnded(run, rowContext, result))) {
      this._locating = null;
      this._fail('開啟文章失敗（無法定位第 ' + t.num + ' 篇）');
    }
  },

  // PTT shows the board's full list (verified by the step that brought it
  // there) while openRow's row is on the results of a search: their numbers
  // name other articles on the full list, so the results' search runs again
  // there (repeat_search.js, the run Back makes for a revealed results layer,
  // list_session repeat-layer-search), then the row is located among the
  // results. A search that cannot run again (none kept, or PTT turns it
  // down, which is dismissed back to the full list) opens nothing: the run
  // stops on the full list, the reader keeps the page with the notice, and a
  // bug is logged. Interim: this moves into PageRoute once search results
  // have a page address (#350).
  _repeatResultsSearch: function(run) {
    if (this._abandoned) return this._fail('已離開');
    const search = run.search;
    const notRepeated = why => {
      reportBug(this._core, 'aidNavigation', 'resultsSearchNotRepeated', { why, board: run.target.board });
      this._fail('搜尋結果無法重新搜尋（' + why + '）', { notice: i18n('openRow_searchNotRepeated'), bug: false });
    };
    if (!search) return notRepeated('no search');
    this._searching = run;
    const started = repeatSearch(this._core, search, (ok, reason) => {
      if (this._searching !== run) return;
      this._searching = null;
      if (!ok && this._abandoned) return this._stepFailed('已離開', reason);
      if (!ok) return notRepeated('refused');
      recordSearchResults(this._core, search);
      this._openLocated(run);
    });
    if (!started) {
      this._searching = null;
      notRepeated('no queue');
    }
  },

  // How openRow's locate ended. A row PTT no longer lists, or one locate cannot
  // tell apart, opens nothing: PTT stays on its list (the last verified
  // screen), nothing more is sent, and the reader keeps the page, an article
  // held with the notice (_fail), as the list's own open does
  // (list_session._openNotLocated). PTT that stopped answering, or an Enter
  // PTT did not answer with the article, is the open failing. A disconnect
  // ends the run quietly: the reconnect takes over.
  _openRowEnded: function(run, rowContext, result) {
    if (this._locating !== run) return;
    this._locating = null;
    if (result.arrived) return this._opened(run, rowContext);
    const reason = result.reason;
    if (this._abandoned) return this._stepFailed('已離開', reason);
    const num = run.target.num;
    if (reason === NOT_ARRIVED.DISCONNECTED) {
      this._quietEnd = true;
      return this._fail('畫面已變更');
    }
    if (reason === NOT_ARRIVED.SUPERSEDED) return this._fail('畫面已變更');
    if (result.stoppedAt === 'act' || reason === NOT_ARRIVED.TIMEOUT)
      return this._fail('開啟文章失敗（' + (reason === NOT_ARRIVED.TIMEOUT ? 'timeout' : 'miss') + '）');
    if (reason === NOT_ARRIVED.GONE)
      return this._fail('第 ' + num + ' 篇已不在列表中', { notice: i18n('stack_articleGone'), bug: false, missed: true, quiet: run.quietGone });
    // Twin articles nothing told apart (article_position.js): expected, not a bug.
    if (reason === NOT_ARRIVED.AMBIGUOUS)
      return this._fail('列表中有兩篇相同的第 ' + num + ' 篇', { notice: i18n('list_articleTwins'), bug: false });
    reportBug(this._core, 'aidNavigation', 'openRowNotLocated', { locate: reason, stoppedAt: result.stoppedAt || null });
    this._fail('列表中找不到第 ' + num + ' 篇（' + reason + '）', { notice: i18n('list_articleNotLocated'), bug: false });
  },

  // Step 3: ⏎ opens the article under the cursor. The article settle also
  // drives the normal handoffs (list session → suspended; easy reading
  // re-enters on its settled edge), so finishing here is just an unlock.
  _enqueueOpen: function(run) {
    const self = this;
    // The list row under the cursor: the identity of an article without a
    // header (#77), with the post time an AID carries.
    const buf = this._termBuf;
    const row = articleContextFromListRow(
      buf.getRowText(buf.cur_y), parseBoardName(buf.getRowText(0)) || run.target.board);
    const rowContext = row && { ...row, time: aidPostTime(run.target.aid) };
    this._queue.enqueue({
      keys: '\r',
      kind: 'aid-open',
      fullRepaint: true,
      // The queue is SHARED with list_session, whose cleanup / native-mirror
      // switches / disconnect all call flush() — which is silent by contract
      // (no onFail). Without this hook the dropped step would leave `active`
      // stuck true forever and every keystroke swallowed at the term_view
      // entry point, with no way back.
      onFlushed: function() {
        self._fail('畫面已變更');
      },
      expect: function(snapshot, facts) {
        return articleLanded(facts);
      },
      onDone: function() {
        self._opened(run, rowContext);
      },
      onFail: function(reason) {
        self._fail('開啟文章失敗（' + reason + '）');
      }
    });
  }
};

// The end of every run, whatever its path, lets the view draw the screen it
// held back while the run drove PTT (term_view.navigationEnded, #157).
Object.defineProperty(AidNavigation.prototype, 'active', {
  get: function() { return !!this._active; },
  set: function(value) {
    const ended = this._active && !value;
    this._active = !!value;
    if (ended && this._view && this._view.navigationEnded) this._view.navigationEnded();
  }
});

export default AidNavigation;
