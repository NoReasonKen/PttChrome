// List easy reading v4 — the pure decision layer (this file, top half) and the
// ListSession owner class (bottom half, added in M6).
//
// Three principles (docs/easy-reading-list.md; blueprint was docs/handoff):
//   A. Content classification: the settle event only decides WHEN to evaluate;
//      WHAT the screen is comes from content predicates (screen fingerprints,
//      docs/pttbbs-screen-protocol.md §3/§5) — never from timing heuristics.
//   B. Explicit state machine: transitionListSession is the single source of
//      truth for mode changes; render/keyboard read the resulting state instead
//      of guessing from pageState.
//   C. Serialized commands: machine keys go through CommandQueue one in-flight
//      at a time (pttbbs typeahead skips repaints when keys race — protocol §2).
// Misclassification always degrades toward NATIVE (functionMode mirrors the raw
// screen), never toward a stale buffer.
import { listRowSpan, listFillRows, listScreenRows } from './mobile_layout';
import { i18n } from './i18n';
import { reportBug } from './bug_event';
import { isUnopenableListText } from './list_row_filter';
import {
  parseListAuthor,
  parseListTitle,
  pageArticleNums,
  parseListArticleNumLoose,
  isPinnedListRow,
  isDeletedListRow,
  rowToText,
  parseListTitleRaw,
  subjectOfListRow,
  subjectOfListText,
  readListRow,
  articleContextFromListRow,
  LIST_AUTHOR_COL_START,
  LIST_AUTHOR_COL_END,
  parseArticleHeader,
} from './comment_parse';
import { clickableColStart } from './mouse_regions';
import {
  parseStatusRow,
  isMoviePromptRow,
  parseListRow,
  u2b,
  ansiHalfColorConv
} from './string_util';
import {
  keyEventToBytes,
  altRemapCharCode,
  ctrlAliasKey,
  isAltRemapEvent,
  isBrowserClipboardEvent
} from './term_keyboard';
import { decideUserBytes, PASS, SWALLOW } from './list_user_bytes';
// 列表游標的**身分**錨定（作者＋主題）。檔名帶 long_push 是因為長推文先需要它，
// 內容是通用的純邏輯：「crs_ln 是純行號、同編號 ≠ 同一篇」對每一條跳號腿都成立。
import { listRowIdentity, checkCursorAnchor } from './long_push_anchor';
import {
  topPosFromScrollTop,
  anchorScrollTop,
  revealScrollTop,
  revealPlan,
  maxScrollTopFor,
  isRowVisible,
  landingTopPos,
  listReservePx,
  shiftOnlyDelta
} from './list_scroll';
import { LEFT_ARROW } from './function_key_plan';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { HINT_ERROR } from './status_hint';
import { refuseUnsupported } from './list_refusal';
import { parseArticlePaste, requestAidJump, startAidJump } from './aid_jump';
import { resolveDismiss } from './screen_dismiss';
import { parseVmsgText } from './push_screen';
import {
  BOARD_LIST,
  FAVOURITE,
  FRIEND_LIST_KEY,
  MAIL_LIST_KEY,
  USER_LIST_KEY,
  MENU_TITLES,
  boardNameFromKey,
  gemListKeyOfRow,
  isGemListKey,
  gemBoardOfKey,
  isMailListTitleRow,
  isUserListKey,
  listHeaderReversed,
  parseBoardKey,
  rowHasAnyTitle,
  rowHasTitle,
  sameBoard,
  titleRowReversed,
  userListKeyOfRow
} from './screen_titles';
import { bindArticleBoard, seeTitleRow } from './board_identity';
import { isArticleListFooter, isGemListFooter, isMailListFooter, isSubListFooter, userListFooterRow } from './screen_captions';
import { recordFor, listRecordMatches, landingCursorNum } from './reading_record';
import { parseUserListRow } from './user_list';
import { gemItemContext, parseGemListRow } from './gem_list';
import { gemRowMatches, titleList, NOT_ARRIVED } from './page_route';
import { rowIdentity } from './row_identity';
import { placeOf } from './article_position';
import { markReadPromptShown } from './mark_read_prompt';
import {
  readSearchResultsContext, recordSearchResults, clearSearchResultsContext, validateSearchResultsContext
} from './search_results_context';
import { repeatSearch } from './repeat_search';
import {
  windowVisibleSequence,
  LIST_HEADER_ROWS,
} from './list_window';
import {
  defineOwnedRenderMode,
  OWNER_ARTICLE_LIST,
  isBoardListCommandKind
} from './list_render_owner';
import { PAGE } from './page_stack';
import { OpenOwner } from './open_owner';
import { searchKeyOpensSheet } from './article_search';
import { selectedUserId } from './user_list';
import { queryUser, promptUserQuery, queryAuthor } from './user_query';
import { showListPostInfo } from './post_info';
import { showBoardInfo } from './board_info';
import { screenPageHolding, underLocalPage } from './input_page';
import { showWhereAmI } from './whereami';
import { reachStep, stepStop } from './serialized_step';
import { FROZEN_WATCHDOG_MS, answerWaitMs } from './frozen_wait';
import { UnansweredRead } from './unanswered_read';
import { FirstPage, FIRST_PAGE_KIND, isShortFirstPage } from './first_page';

// A plain `←`, for a key that leaves as it does (article_gestures.handleBack).
const PLAIN_BACK_EVENT = Object.freeze({
  key: 'ArrowLeft',
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false
});

// 程式化平滑捲動的最長等待：超過就放棄「等它到站」，把 scroll 事件當成使用者
// 自己捲的（動畫會被使用者的滾輪／拖曳取消，那時永遠到不了目標）。
const SCROLL_ANIM_MAX_MS = 1000;

// 兩次導覽操作間隔小於這個值就算「連發」（按住鍵的 OS 自動重複約 30/s、滾輪一次
// 一頁的連續刻度也在這個量級）⇒ 該次 reveal 退成 instant，見 list_scroll.revealPlan。
// e.repeat 抓得到「自動重複的第一發」（初次延遲約 500ms，落在這個視窗外），這一支
// 則補上沒有 repeat 旗標的來源（滾輪、貼上的 bytes、使用者自己連按）。
const NAV_BURST_MS = 250;

// 使用者要求減少動態效果時，程式化捲動一律 instant（作業系統／瀏覽器的無障礙
// 設定）。matchMedia 在 node 測試環境不存在 ⇒ 沒有就當作沒開。
function prefersReducedMotion() {
  return !!(
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// ---------------------------------------------------------------------------
// Screen classification (pure)
// ---------------------------------------------------------------------------

// 板名／看板身分鍵的解析在 screen_titles.js（parseBoardName／parseBoardKey），
// re-export 給既有呼叫端。
export { parseBoardName, parseBoardKey, boardNameFromKey } from './screen_titles';

// Classify one settled screen from plain facts. facts = {
//   rowTexts:  string[] (getRowText for every row),
//   curX, curY: settle cursor park position (term_buf settleSnapshot),
//   rows:      row count,
//   row0Reversed, row2Reversed: bool (caller runs screen_titles.titleRowReversed
//              and listHeaderReversed on the buf — kept out of here so the
//              classifier stays free of TermBuf),
// } → { kind: 'clean-list'|'article'|'menu'|'prompt'|'transient', boardName }
//   boardName ＝ screen_titles.parseBoardKey（身分鍵，不一定是真板名）
//
// clean-list fingerprint (protocol doc §3/§5, all five must hold):
//   row0 reversed title with a parsable board key (parseBoardKey), row2 reversed header with
//   「編號」, ≥3 parsable article numbers in the entry area (or the board-tail
//   short-page rule below), the cursor parked in the entry area at col ≤ 1,
//   and the bottom feeter caption is an article list (isArticleListFooter).
// Deliberately NOT parseListRow — that matches the BOARD MENU footer (v3 trap #3).
// feeter 文字對 mbbsd/read.c#i_read 的 READ_REDRAW 分支（pttbbs @ c1ff72df）：
//   vs_footer(" 文章選讀 ", " (y)回應(X)推文(^X)轉錄 …")   一般看板
//   vs_footer(" 鴻雁往返 ", " (R/y)回信 (x)站內轉寄 …")     currstat == RMAIL
// 新版（CONFIRMED 讀碼 @ piaip.newui read.c#i_read_caption）拆成 文章列表／系列文章／
// 文摘列表 與 信件列表；
// caption 集合收在 screen_captions.js。
// The mail list (#196) is the same i_read list under another title
// (mail.c#mailtitle → 【郵件選單】) and the mail caption: it is a clean list
// under MAIL_LIST_KEY, and only with both, since its title row can still name
// the board last visited and a board's title never comes with the mail caption.
// row2 表頭來自 bbs.c 的 vbarf(ANSI_REVERSE "   編號    %s 作  者       文  章  標  題\t人氣:%d ")，
// 其中 %s 是 日 期／價 格（LISTMODE），所以只認「編號」最穩；信箱的表頭
// （mail.c#mail_coldefs）一樣有「編號」。
export function classifyListScreen(facts) {
  const { rowTexts, curX, curY, rows, row0Reversed, row2Reversed } = facts;
  const lastRowText = rowTexts[rows - 1] || '';
  const mail = isMailListTitleRow(rowTexts[0]);
  const userKey = userListKeyOfRow(rowTexts[0]);
  const gemKey = gemListKeyOfRow(rowTexts[0]);
  const boardName = mail ? MAIL_LIST_KEY : userKey != null ? userKey : gemKey != null ? gemKey : parseBoardKey(rowTexts[0]);

  if (gemKey != null) {
    const gem = classifyGemListScreen(facts);
    if (gem) return Object.assign({ boardName }, gem);
  } else if (userKey != null) {
    const user = classifyUserListScreen(facts);
    if (user) return Object.assign({ boardName }, user);
  } else if (
    row0Reversed &&
    boardName != null &&
    row2Reversed &&
    (rowTexts[2] || '').indexOf('編號') >= 0 &&
    (mail ? isMailListFooter(lastRowText) : isArticleListFooter(lastRowText)) &&
    curY >= 3 &&
    curY <= rows - 2 &&
    curX <= 1
  ) {
    const nums = pageArticleNums(rowTexts, curY);
    let count = 0;
    for (let i = 3; i <= rows - 2; ++i) if (nums[i] != null) ++count;
    if (count >= 3) return { kind: 'clean-list', boardName };
    // 板尾短頁（2026-07-11 錄製檔誤降級）：最後一頁可能只剩 1-2 列編號文章
    // （舊全形 ● 游標蓋掉最高位時連 parseListArticleNum 都是 null，只有 loose 可讀；
    //   新半形 > 游標不蓋數字，strict/loose 同值——但 loose 仍須 strip '>'）
    // ＋置底文＋空白列，湊不滿 3 列 → 永遠 transient → 板尾任何無主 settle 都
    // 降級 functionMode 且無法自癒。放寬條件（半繪防護仍在）：游標列本身必須
    // 是列表形列，且 entry 區每個非空列都是列表形（編號/置底/刪除），至少一列。
    const listShapedRow = i =>
      nums[i] != null ||
      isPinnedListRow(rowTexts[i]) ||
      isDeletedListRow(rowTexts[i]) ||
      (i === curY && parseListArticleNumLoose(rowTexts[i]) != null);
    if ((rowTexts[curY] || '').trim() && listShapedRow(curY)) {
      let shaped = 0;
      let foreign = false;
      for (let i = 3; i <= rows - 2; ++i) {
        if (!(rowTexts[i] || '').trim()) continue;
        if (listShapedRow(i)) ++shaped;
        else foreign = true;
      }
      if (!foreign && shaped >= 1) return { kind: 'clean-list', boardName };
    }
  }

  // Article (pmore): the bottom status row 「瀏覽 第 x/y 頁 …」 is decisive.
  if (parseStatusRow(lastRowText)) return { kind: 'article', boardName };
  // ASCII 動畫的第一頁：底列是「要開始播放嗎？ [Y/n]」取代狀態列，一樣是開好的文章
  // （見 string_util.isMoviePromptRow）。只有好讀關著時會走到：開著時 movie_question.js
  // 先答掉，那一幀不會送到這裡。會對 'article' 送鍵的只有進板畫面那兩條
  // （board_note_skip、aid_navigation 的 dismiss），而進板畫面是 PMORE_AUTO_EXIT，
  // 有動畫就直接自動播放、不畫這一列（pmore.c `promptend == PMORE_AUTO_EXIT`）。
  if (isMoviePromptRow(lastRowText)) return { kind: 'article', boardName };

  // Menus: top-level 【主功能表】/【分類看板】/【精華文章】 titles, or the
  // board-MENU footer parseListRow matches (the thing clean-list must NOT use).
  const row0 = rowTexts[0] || '';
  // 【看板列表】/【我的最愛】: the landing screens of a ← leave-board when the
  // board was entered from a board list / favourites (not an `s` jump) — must
  // classify as menu or the leave transaction's expect never completes
  // (timeout → probe → visible degrade: the「退到看板列表卡住」bug, v5/M4).
  if (
    rowHasAnyTitle(row0, MENU_TITLES) ||
    rowHasTitle(row0, BOARD_LIST) ||
    rowHasTitle(row0, FAVOURITE) ||
    parseListRow(lastRowText)
  ) {
    return { kind: 'menu', boardName };
  }

  // Prompt: the server parked the cursor on the bottom row = it is waiting for
  // input there (protocol §5) — search prompts, jump-to-number, y/N questions.
  if (curY === rows - 1) return { kind: 'prompt', boardName };

  return { kind: 'transient', boardName };
}

// The online user list (#199) as a clean list, or null. Its title row is
// 【休閒聊天】 or 【好友列表】 (the caller checked it), row 2 is the reversed
// column header (「編號 P 代號 暱稱 …」), and the footer carries the 休閒聊天
// caption. The footer is found by its caption (userListFooterRow), not on the
// last row: PTT lays a page out one redraw behind a resize. The entry rows
// are the rows between the header and the footer; every one that is not blank
// is a numbered user row (PTT's rows always carry a number, `%6d` after the
// cursor cell), and the cursor rests on one at col 0.
// A view with no users (the friends view with no friend online) is a clean
// list too, { emptyList: true }: its header and footer are there and its
// entry rows are all blank. Where PTT parks the cursor then was not seen, so
// the cursor is not checked for it.
// The help screen keeps the title but has its own caption (操作說明), and the
// query screen keeps the title over blank rows without a footer: neither is
// the list.
export function classifyUserListScreen(facts) {
  const { rowTexts, curX, curY, row0Reversed, row2Reversed } = facts;
  const header = rowTexts[2] || '';
  if (!row0Reversed || !row2Reversed || header.indexOf('編號') < 0 || header.indexOf('代號') < 0) return null;
  const footer = userListFooterRow(rowTexts);
  if (footer < 4) return null;
  const nums = pageArticleNums(rowTexts, curY);
  let numbered = 0;
  for (let i = 3; i < footer; ++i) {
    if (!(rowTexts[i] || '').trim()) continue;
    if (nums[i] == null) return null;
    ++numbered;
  }
  if (!numbered) return { kind: 'clean-list', emptyList: true };
  if (curX > 1 || curY < 3 || curY >= footer || nums[curY] == null) return null;
  return { kind: 'clean-list' };
}

// A gem directory (#325) as a clean list, or null: a board's digest since
// pttbbs c0ce95bf (bbs.c#enter_digest) and the directories in it. The caller
// checked the 精華文章 title. Row 2 is the reversed column header
// (gem.c#announce_coldefs: 編號, 標  題, 編  選, 日  期), the footer carries a
// gem caption (announce_caption), and every entry row that is not blank is a
// numbered item (`%6d%c%c` after the cursor cell) with the cursor on one at
// col 0. A directory with nothing in it shows one line of words on row 3
// (「《精華區》尚在吸取天地間的日月精華中」) and is a clean list too,
// { emptyList: true }.
export function classifyGemListScreen(facts) {
  const { rowTexts, curX, curY, rows, row0Reversed, row2Reversed } = facts;
  const header = rowTexts[2] || '';
  if (!row0Reversed || !row2Reversed || header.indexOf('編號') < 0 || header.indexOf('標  題') < 0) return null;
  if (!isGemListFooter(rowTexts[rows - 1] || '')) return null;
  const nums = pageArticleNums(rowTexts, curY);
  let numbered = 0;
  for (let i = 3; i <= rows - 2; ++i) {
    const text = rowTexts[i] || '';
    if (!text.trim()) continue;
    if (nums[i] == null) {
      if (i === 3 && !numbered && /尚在吸取/.test(text)) return { kind: 'clean-list', emptyList: true };
      return null;
    }
    ++numbered;
  }
  if (!numbered) return { kind: 'clean-list', emptyList: true };
  if (curX > 1 || curY < 3 || curY > rows - 2 || nums[curY] == null) return null;
  return { kind: 'clean-list' };
}

// 「跳號落點」的文章列表：舊版 server 跳號（`N⏎`）後底列留空、`^L` 也補不回來
// （協定 §4 ✚）⇒ term_buf 判 pageState 0，classifyListScreen 判 transient。畫面
// 其餘部分就是一張完整列表。給文章好讀的 auto-enable 用：列表停在這張畫面再
// Enter，文章是踩 settled 0→3 進來的，要靠它認出「0 其實是列表」。
// 指紋刻意比 clean-list 只少 footer 一項，且**要求底列全空**：文章中途的 0 dip
// （footer 半畫）row0 不會有反白《板名》、row2 不會有反白「編號」表頭。
// facts 形狀同 classifyListScreen。
export function isJumpParkedListScreen(facts) {
  const { rowTexts, curX, curY, rows, row0Reversed, row2Reversed } = facts;
  if (!row0Reversed || !row2Reversed) return false;
  if (parseBoardKey(rowTexts[0]) == null && !isMailListTitleRow(rowTexts[0])) return false;
  if ((rowTexts[2] || '').indexOf('編號') < 0) return false;
  if ((rowTexts[rows - 1] || '').trim()) return false;
  if (curY < 3 || curY > rows - 2 || curX > 1) return false;
  const row = rowTexts[curY] || '';
  return parseListArticleNumLoose(row) != null || isPinnedListRow(row);
}

// Classify one settle window's dirty-row burst (term_buf settleSnapshot
// .changedRows — the rows the SERVER wrote during the quiet period). This is a
// fast-path HINT only: completion decisions always use the final screen
// predicate above (classifyListScreen), never the burst shape — WS proxy
// coalescing can merge responses (protocol §4, §6 unknown).
//   cursor-move:  exactly the old+new cursor rows, all inside the entry area.
//   page-turn:    move(3,0)+clrtobot repaint — rows 3..rows-1 all dirty, the
//                 row0-2 header untouched.
//   full-repaint: clear() — header dirty too, whole screen covered.
export function classifyListBurst({ changedRows, curY, rows }) {
  if (!changedRows || changedRows.size === 0) return 'other';
  const has = r => changedRows.has(r);
  const headerTouched = has(0) || has(1) || has(2);

  let entryFull = true;
  for (let r = 3; r <= rows - 1; ++r) {
    if (!has(r)) {
      entryFull = false;
      break;
    }
  }
  if (!headerTouched && entryFull) return 'page-turn';

  if (headerTouched && entryFull && has(0) && has(1) && has(2)) {
    let all = true;
    for (let r = 0; r <= rows - 1; ++r) {
      if (!has(r)) {
        all = false;
        break;
      }
    }
    if (all) return 'full-repaint';
  }

  if (changedRows.size <= 2) {
    let inEntry = true;
    changedRows.forEach(r => {
      if (r < 3 || r > rows - 2) inEntry = false;
    });
    if (inEntry && curY >= 3 && curY <= rows - 2) return 'cursor-move';
  }

  return 'other';
}

// T4 messages PTT writes on its own (protocol §9 CONFIRMED, #206). outmsg
// writes one row at the bottom (one row up while msg_occupied > 0): a
// waterball is `ESC[1;33;46m★id ESC[0;1;37;45m msg` (or 1;37;46 for the
// angel), a broadcast a magenta run alone (doupdate). The colours tell them
// from a vmsg banner (" ◆ …", blue), which is PTT answering a key.
// `bgs`: one row's background colour per cell. Returns the cell spans
// { from: [c0, c1] | null, text: [c0, c1] } or null.
export function messageSpans(bgs) {
  const t0 = bgs.indexOf(5);
  if (t0 < 0) return null;
  let t1 = t0;
  while (t1 < bgs.length && bgs[t1] === 5) ++t1;
  let f0 = t0;
  while (f0 > 0 && bgs[f0 - 1] === 6) --f0;
  return { from: f0 < t0 ? [f0, t0] : null, text: [t0, t1] };
}

// The message this settle wrote, or null: only the bottom two rows changed,
// and one of them is a message row (facts.messageRows, ListSession._messageRows).
// The caller excludes settles a command of its own accounts for.
export function messageOnSettle({ changedRows, rows, messageRows }) {
  if (!changedRows || changedRows.size === 0 || changedRows.size > 2) return null;
  let message = null;
  for (const r of changedRows) {
    if (r < rows - 2) return null;
    if (messageRows && messageRows[r]) message = messageRows[r];
  }
  return message;
}

// Does this frame's entry area hold at least one NUMBERED article row?
// 錨定式 prefetch 的每一條腿都要一個序號當錨（bufferEdgeNum 給的序號，jump 過去），所以
// 一幀「只有置底文／空白」的 clean-list（getkeep 落點剛好在板尾 ⇒ readdoent 只
// 畫得出那幾列置底就 clrtobot，實錄 20260820-015809）雖然通過板尾短頁放寬規則
// （不變量 3a），卻 seed 不出任何錨點：_startFill/_maybeFill/_maybeDemand/
// _requestEnd 全部在 base==null 靜默 return，導覽鍵只能在那兩三列裡原地打轉
// ＝永久卡死。⇒ 不變量 17：這種幀不得驅動 seed/rebuild/resume。
export function hasNumberedEntryRow(facts) {
  const nums = (facts && facts.nums) || [];
  for (let r = 3; r <= (facts.rows || 0) - 2; ++r) if (nums[r] != null) return true;
  return false;
}

// A list page with ★ rows (置底文) and no numbered article (#481): the last
// page of a board whose articles end on a page boundary (read.c#i_read lists
// the ★ rows after them), or a board with ★ rows only.
export function pinnedRowsOnly(facts) {
  if (!facts || facts.kind !== 'clean-list' || hasNumberedEntryRow(facts)) return false;
  for (let r = 3; r <= (facts.rows || 0) - 2; ++r) if (isStarRow(facts.rowTexts[r])) return true;
  return false;
}

function isStarRow(text) {
  return !!text && text.indexOf('★') >= 0 && isPinnedListRow(text);
}

// The online user list's key table (#199; the enumeration is the contract,
// docs/easy-reading.md 「線上使用者」). From pttbbs talk.c#userlist_cmds and
// the global keys it falls through to:
//   - navigation: ↑ k, ↓ j n, PgUp P Ctrl-B, PgDn space Ctrl-F, Home 0,
//     End $, and the number jump 1-9;
//   - leave (← e E), query the selected user (q Enter →), query by ID (Q),
//     the friends/all toggle (f F, an account flag: the view PTT shows next
//     time is the one left), and help (h ?);
//   - everything else is refused: talk, water, mail, the pager, sort, the
//     display switch, the column search, broadcast, the friend and nickname
//     edits, the sysop keys (H is the sysop's hide; a non-sysop's H is help
//     again, so it is refused rather than told apart), Ctrl-Z, Ctrl-U, Ctrl-R.
export function userListKeyClass(e) {
  if (e.ctrlKey) {
    if (e.key === 'f' || e.key === 'F') return { class: 'nav', op: 'pgdn' };
    if (e.key === 'b' || e.key === 'B') return { class: 'nav', op: 'pgup' };
    return { class: 'unsupported' };
  }
  switch (e.key) {
    case 'ArrowUp':
    case 'k':
      return { class: 'nav', op: 'up' };
    case 'ArrowDown':
    case 'j':
    case 'n':
      return { class: 'nav', op: 'down' };
    case 'PageUp':
    case 'P':
      return { class: 'nav', op: 'pgup' };
    case 'PageDown':
    case ' ':
      return { class: 'nav', op: 'pgdn' };
    case 'Home':
    case '0':
      return { class: 'nav', op: 'home' };
    case 'End':
    case '$':
      return { class: 'nav', op: 'end' };
    case 'ArrowLeft':
    case 'e':
    case 'E':
      return { class: 'leave' };
    case 'q':
    case 'Enter':
    case 'ArrowRight':
      return { class: 'query' };
    case 'Q':
      return { class: 'query-input' };
    case 'f':
    case 'F':
      return { class: 'view-toggle' };
    case 'h':
    case '?':
      return { class: 'help' };
    default:
      if (/^[1-9]$/.test(e.key)) return { class: 'jump-digit', digit: e.key };
      return { class: 'unsupported' };
  }
}

// A frozen transaction's landing the list resumes and rebuilds from: a clean
// list with a numbered row (invariant 17), or an empty user list such as the
// friends view with no friend online (invariant 17a, #199).
function landsOnList(facts) {
  return !!facts && facts.kind === 'clean-list' && (hasNumberedEntryRow(facts) || !!facts.emptyList);
}

// 這份清單的編號空間：'select' ＝搜尋結果（MODE_SELECT，舊版的文摘列表也算），
// 'plain' ＝完整列表。依底列 caption（read.c#i_read_caption）。舊版 caption 一律
// 「文章選讀」分不出來 ⇒ 當 plain（已知限制，同 screen_refresh 的 LEAVES_ON_S）。
export function listModeOf(facts) {
  const rows = (facts && (facts.rows || (facts.rowTexts || []).length)) || 0;
  const last = (facts && facts.rowTexts && facts.rowTexts[rows - 1]) || '';
  return isSubListFooter(last) ? 'select' : 'plain';
}

// ---------------------------------------------------------------------------
// State machine (pure reducer)
// ---------------------------------------------------------------------------

// PTT answered a Back that revealed this list's live layer (#120, #303): the
// real list keeps the layer's rows, selection and reading position instead of
// PTT's landing page. When PTT left the layer's search results on the way
// (their numbers name other articles on its list), their search runs again; a
// search that cannot shows PTT's list now, with no search known on it (#328).
function landOnLayer(event, stay) {
  if (event.layerResultsLeft) {
    if (event.inFlightKind || event.layerSearch === 'running') return stay;
    return event.layerSearch === 'repeatable'
      ? { next: 'suspended', actions: ['repeat-layer-search'] }
      : { next: 'active', actions: ['drop-search-context', 'resume-buffer', 'rebuild'] };
  }
  return { next: 'active', actions: ['resume-layer'] };
}

// PTT's page of this board holds ★ rows only (pinnedRowsOnly, #481): it says
// nothing of the rows held, which stay as the reader left them. With none
// held, the list starts from the page before (first_page.js).
function landOnPinnedRows(event, stay) {
  if (event.boardNameMatch && event.holdsRows) return { next: 'active', actions: ['resume-in-place'] };
  return othersInFlight(event) ? stay : { next: 'functionMode', actions: ['first-page'] };
}

// Whether a command that is not on its way to this list is on PTT's line. The
// one that opened the board from a board list still is when its list lands:
// that session accounts for the same screen after this one.
function othersInFlight(event) {
  return !!event.inFlightKind && !isBoardListCommandKind(event.inFlightKind);
}

// A list starts from PTT's page only when that page fills the screen or is the
// whole list; otherwise the page before is read first (first_page.js). Another
// owner's command on the line may take PTT off this list, so no key goes
// behind it: the list then starts from what PTT shows (`startedShort`), and
// reads the page before when PTT is next on it with the line free.
const FRESH_START = ['seed', 'rebuild'];
const SAME_LIST = ['resume-in-place', 'resume-buffer', 'continue-fill'];
function startOnFullScreen(event, landing) {
  if (!event.shortPage || othersInFlight(event)) return landing;
  const starts = event.startedShort ? [...FRESH_START, ...SAME_LIST] : FRESH_START;
  if (!landing.actions.some(a => starts.includes(a))) return landing;
  return {
    next: 'functionMode',
    actions: [...landing.actions.filter(a => a === 'drop-search-context'), 'first-page']
  };
}

// States: idle → active ⇄ functionMode; active → opening → suspended → active.
//   idle:         not engaged (native render, native keys).
//   active:       buffer render (accumulated listLines), local navigation.
//   functionMode: whole-screen native LIVE mirror, ALL keys pass through —
//                 the catch-all self-heal target for anything unexpected.
//   opening:      frozen render while the serialized open-article commands run.
//   suspended:    an article is open (article easy reading or native renders);
//                 the accumulated buffer is kept for restore.
//
// Events (plain data; the session precomputes every boolean so this table is
// exhaustively unit-enumerable):
//   { type:'settle', kind, boardNameMatch, inFlightKind,
//     landedNumInBuffer, engageEligible, holdReason, withinResumeGrace }
//   { type:'key', keyClass: 'nav'|'open'|'open-pinned'|'other' }
//   { type:'resume-probe', ... }（同 settle 的欄位；靜置探針量當下畫面合成）
//   { type:'pref-off' } | { type:'open-timeout' }
//
// holdReason（functionMode 的停泊理由，取代舊的 boolean _nativeHold）：
//   'passthrough' 非白名單鍵／自癒降級的原生小旅行 —— 操作做完後由靜置探針
//                 （resume-probe）自動切回好讀。
//   'external'    aid_navigation／long_push 的多步序列把我們停泊在這裡 ——
//                 **永不自動解除**（不變量 N1）：序列途中會經過大量 clean-list
//                 幀，命令與命令之間 inFlightKind 也會是 null，自動回復會把
//                 別人的序列從中間截斷。
//   'failed'      a failed check holds the frozen page (#158): no list settle
//                 or probe releases it, only pull-to-refresh (retry). A screen
//                 that leaves the list (an article, a menu) still takes over.
//   'first-page'  PTT's page is too short to start the list from (#481,
//                 #569): it takes over once the page before is read
//                 (first_page.js, _readFirstPage).
//   null          沒有停泊（frozen 交易借用 functionMode 吸收 settle）。
//
// Returns { next, actions[] } — action names are interpreted by ListSession.
// Misroutes always fall toward functionMode/native (principle: self-heal).
export function transitionListSession(state, event) {
  return startOnFullScreen(event, nextListSession(state, event));
}

function nextListSession(state, event) {
  const stay = { next: state, actions: [] };

  if (event.type === 'pref-off') {
    return state === 'idle' ? stay : { next: 'idle', actions: ['cleanup'] };
  }

  switch (state) {
    case 'idle': {
      if (
        event.type === 'settle' &&
        event.kind === 'clean-list' &&
        event.engageEligible &&
        // 無編號列的幀 seed 不出錨點（不變量 17）：停在原生，等下一幀再 engage。
        // An empty user list (#199) has no row to anchor and none to reach:
        // it is the whole list, so it seeds (invariant 17a).
        (event.hasNumberedRow || event.emptyList)
      ) {
        return { next: 'active', actions: ['seed', 'start-fill'] };
      }
      if (event.type === 'settle' && event.pinnedOnly && event.engageEligible)
        return landOnPinnedRows(event, stay);
      return stay;
    }

    case 'active': {
      if (event.type === 'settle') {
        switch (event.kind) {
          case 'clean-list':
            // An empty user list (invariant 17a): the rows held are gone from
            // PTT's list, so the buffer starts over empty.
            if (event.emptyList) return { next: 'active', actions: ['rebuild'] };
            // Another board's page of ★ rows only (#481).
            if (event.pinnedOnly && !event.boardNameMatch) return landOnPinnedRows(event, stay);
            // 無編號列（getkeep 落在板尾 ⇒ 只剩置底文的短頁，不變量 17）：這一幀
            // 帶不進任何序號，rebuild 只會把 buffer 清成無錨點的死局。板名相同就
            // 續用現有 buffer；板名不同則連舊 buffer 都不能當畫面 → 顯性降級原生。
            if (!event.hasNumberedRow)
              return event.boardNameMatch
                ? stay
                : { next: 'functionMode', actions: ['enter-function-mode'] };
            // Accumulation already happened in redraw; a board switch (s-jump,
            // MODE_SELECT filtered list) rebuilds to stop number aliasing.
            return event.boardNameMatch
              ? { next: 'active', actions: ['continue-fill'] }
              : { next: 'active', actions: ['rebuild'] };
          case 'article':
            // Hand off to article easy reading (its own settled 2→3 edge fires
            // independently — zero new coupling; without it the native article
            // renders).
            return { next: 'suspended', actions: ['handoff-article'] };
          case 'menu':
            // A settled menu = we left the board. Exit directly: routing it
            // through functionMode (the old catch-all) needs ANOTHER settle to
            // reach idle, and a static menu screen never produces one — the ←
            // 離板 response can interleave with an in-flight prefetch's jump
            // repaint (jump settle → resume bounce → menu settle lands here),
            // wedging functionMode forever (live soak).
            return { next: 'idle', actions: ['cleanup'] };
          default:
            // prompt/transient: explainable while a serialized command is
            // mid-flight (a slow multi-write response can settle half-painted),
            // OR when this very settle was consumed by the command that just
            // completed on it (inFlightKind already null post-account; a
            // board-tail edge probe's completion frame is transient — jump
            // park keeps the bottom row empty, protocol §4✚/§6. Miss counts
            // too: its onFail already handles the degrade — a catch-all here
            // would double it). Otherwise catch-all self-heal to the native
            // mirror (waterball, 動態看板, misclassification — everything
            // lands here). `withinResumeGrace` 是第三個豁免（不變量 N4）：剛從
            // 原生自動回到好讀的那一瞬間，server 的殘餘幀（半繪／prompt 收尾）
            // 還在路上，打到這裡就是「剛回好讀又被 banner 踢回原生」。與
            // `consumed` 的放寬（不變量 3c）同型，是必要條件不是保險。
            // A waterball / broadcast (event.message) is presented over the
            // list (ListSession._presentMessage, #206), never by the mirror.
            return event.inFlightKind || event.consumed || event.withinResumeGrace || event.message
              ? stay
              : { next: 'functionMode', actions: ['enter-function-mode'] };
        }
      }
      if (event.type === 'key') {
        switch (event.keyClass) {
          case 'nav':
            return { next: 'active', actions: ['move-selection'] };
          case 'open':
            return { next: 'opening', actions: ['begin-open'] };
          case 'open-pinned':
            // Pinned rows have no number to jump to; the serialized-safe path
            // is End (last page, deterministic regardless of new arrivals) →
            // locate the target pinned row by CONTENT on the settled screen →
            // arrow steps → Enter (see _beginOpenPinned).
            return { next: 'opening', actions: ['begin-open-pinned'] };
          case 'leave':
            // ←/q/e: leave-board as a serialized TRANSACTION over the frozen
            // snapshot (v5: no native flash) — the response settle routes
            // through functionMode's own table (menu → cleanup, clean-list →
            // resume: MODE_SELECT exit / thread hops land back on a list).
            return { next: 'functionMode', actions: ['begin-leave'] };
          case 'passthrough':
            // A serialized sequence of PttChrome's own (_beginPassthroughBytes)
            // is starting: the caller runs the optional cursor-sync leg and the
            // sends. The reducer only moves the state so in-flight settles are
            // absorbed and keys are swallowed meanwhile.
            return { next: 'functionMode', actions: [] };
          case 'native-inplace':
            // A 類鍵（原地重繪，見 INPLACE_KEYS）：**全程不切原生**。借用
            // functionMode 吸收在途 settle／吞鍵，但 render 維持 frozen
            //（'state=functionMode ∧ render=frozen' 是既有的合法組合），落地由
            // _enqueueInplaceKey 的 expect 判定後 _resumeInPlace 直接回 buffer。
            return { next: 'functionMode', actions: [] };
          case 'transact':
            // A locally-collected parameter transaction commits (number jump):
            // the caller runs the specific begin* right after this dispatch.
            return { next: 'functionMode', actions: [] };
          default:
            return stay;
        }
      }
      return stay;
    }

    case 'functionMode': {
      // 靜置探針：非導覽操作做完了 ⇒ 自動切回好讀（本功能的主體）。事件由
      // ListSession._tryResumeProbe 在「畫面與使用者都靜止 RESUME_QUIET_MS」之後
      // 量當下畫面合成，這裡只做純粹的枚舉判斷。三個洞各自對應一個條件：
      //   洞 1 PTT 還在等輸入 → kind === 'clean-list'（其中的 curX <= 1，見 N9）
      //   洞 2 命令還在線上   → !inFlightKind
      //   洞 3 一個回應 settle 兩次 → 靜置時間（由呼叫端把關，這裡收不到未靜置的探針）
      if (event.type === 'resume-probe') {
        if (event.holdReason !== 'passthrough') return stay; // N1
        if (event.inFlightKind) return stay;
        if (event.kind !== 'clean-list') return stay;
        if (!event.hasNumberedRow && !event.emptyList && !event.pinnedOnly) return stay; // 不變量 17／17a
        if (!event.engageEligible) return stay;
        // A Back revealed this list's live layer and a route left the session
        // in the native mirror: the layer is the list, PTT's draw of it only
        // moved the cursor (#358).
        if (event.keepsLayer && event.boardNameMatch) return landOnLayer(event, stay);
        if (event.pinnedOnly) return landOnPinnedRows(event, stay);
        // _enterFunctionMode 依不變量 15 清過 _boardName ⇒ B 類實務上一律 rebuild；
        // 那是對的（原生鍵可以改寫清單內容與編號空間）。快路徑留給保住板名的
        // 凍結交易（L1 的 native-inplace 走自己的 _resumeInPlace，不經這裡）。
        return event.landedNumInBuffer && event.boardNameMatch
          ? { next: 'active', actions: ['resume-buffer'] }
          : { next: 'active', actions: ['resume-buffer', 'rebuild'] };
      }
      if (event.type === 'settle') {
        switch (event.kind) {
          case 'clean-list':
            // A serialized transaction (sync leg / leave / jump) is mid-flight:
            // its own jump-landing settle must not bounce us back to active —
            // keep mirroring until it completes (the completing settle reads
            // inFlightKind null and resumes with the LANDED cursor).
            if (event.inFlightKind) return stay;
            // 停泊中（2026-07-10 起的黏性原生）：clean-list settle **本身**不解除
            // hold。'external' 永遠不解除（N1）；'passthrough' 由靜置探針
            // （resume-probe）解除 —— 不在這裡直接彈回的理由是 §3.4 洞 3：一個
            // 回應可能 settle 兩次，第一個 settle 內容已新、游標還停在舊位置，
            // 在它上面 resume 會採用到錯的落點（游標跳列）。
            if (event.holdReason) return stay;
            // A page with no row to read (invariant 17) is not a landing. An
            // empty user list resumes (invariant 17a).
            if (!event.hasNumberedRow && !event.emptyList && !event.pinnedOnly) return stay;
            // Back from search results revealed the live layer of the list
            // they were searched from (#303): PTT's answer to the leave takes
            // over from it, as after an article.
            if (event.keepsLayer && event.boardNameMatch) return landOnLayer(event, stay);
            if (event.pinnedOnly) return landOnPinnedRows(event, stay);
            // Content-decided exit. If the landed cursor row is an article we
            // already hold AND we are on the same board, the page overwrite (in
            // redraw) is enough; otherwise rebuild from the current page
            // (covers `s` board jumps and `/` MODE_SELECT number aliasing).
            // NOTE: entering functionMode via enter-function-mode（airlock/
            // 自癒/降級）clears _boardName at the ACTION layer
            // (_enterFunctionMode) — a native excursion always lands on the
            // rebuild branch here. Only frozen transactions (relative/leave/
            // mark) that keep _boardName can take the fast resume-only path.
            return event.landedNumInBuffer && event.boardNameMatch
              ? { next: 'active', actions: ['resume-buffer'] }
              : { next: 'active', actions: ['resume-buffer', 'rebuild'] };
          case 'article':
            // 外部序列（AID 跳文／長推文）的命令還在線上時，文章幀是**別人送的鍵**
            // 的遲到回應，不是使用者開了文章：好讀自動翻頁的最後一個 PageUp/PageDown
            // 與序列第一個鍵同時在線上（超長文的背景載入一跑好幾秒，點 AID 幾乎
            // 必撞）。handoff-article 會 queue.flush() ⇒ 序列第一步就被 onFlushed
            // 殺掉（三次跳文全死在這裡）。
            // 與下面 menu 的守門同型：等序列自己收尾（最後那個文章 settle 的
            // inFlightKind 已是 null，照常 handoff）。
            if (event.inFlightKind && event.holdReason === 'external') return stay;
            // The poll results' pager (#301, poll_results.js) is a pmore frame
            // with a status row too: the page shows it, not article reading.
            if (event.pageHeld) return stay;
            // User opened an article natively while mirrored.
            return { next: 'suspended', actions: ['handoff-article'] };
          case 'menu':
            // A serialized transaction is mid-flight and its route goes THROUGH
            // menus: AidNavigation's escape preamble presses ← up to 主功能表
            // before it may send `s <board>` (mbbsd/more.c:102 gates s on
            // currstat == READING, so 站內信 needs the detour). cleanup() calls
            // queue.flush() → the in-flight command's onFlushed → the whole AID
            // sequence dies on its own first step. Same shape as the clean-list
            // guard above: wait for the transaction to conclude.
            if (event.inFlightKind) return stay;
            // The page over this list, or the reader's refresh, brings PTT back to it
            // (pageHold), whatever sent PTT here.
            if (event.listHeld) return stay;
            // Left the board: clean up entirely, back to native life.
            return { next: 'idle', actions: ['cleanup'] };
          default:
            return stay; // prompt/transient: keep mirroring (like native)
        }
      }
      return stay; // keys never route here — the keyboard hook is off in native
    }

    case 'opening': {
      if (event.type === 'settle') {
        // clean-list settles mid-open (jump prompt echoes, the cursor landing
        // on the target) are consumed by the CommandQueue expects — the reducer
        // just waits for the article.
        // enable-article-reading：這篇是我們自己開的，不能只靠文章好讀的
        // settled 2→3 edge —— 舊版 server 跳號後底列留空（協定 §4 ✚），
        // 列表若在那張畫面靜置（MODE_SELECT 搜尋結果太短、補頁鏈停在
        // `N\r\f`），settled 就是 0，文章踩 0→3 進來永遠不開好讀。
        if (event.kind === 'article') {
          return { next: 'suspended', actions: ['handoff-article', 'enable-article-reading'] };
        }
        return stay;
      }
      if (event.type === 'open-timeout') {
        // Self-heal: abandon the open, mirror whatever the server shows.
        return { next: 'functionMode', actions: ['enter-function-mode'] };
      }
      // Serialization: user keys are swallowed while the open commands are in
      // flight (sub-second; the timeout above self-heals a wedged open).
      if (event.type === 'key') return stay;
      return stay;
    }

    case 'suspended': {
      if (event.type === 'settle') {
        switch (event.kind) {
          case 'clean-list':
            // Back from the article: the server repaints the full list on
            // article exit (READ_REDRAW) with its own getkeep window. Adopt its
            // CURSOR (push counts on the repainted page refresh via the redraw
            // merge) but **not** its window top — 退文不得動捲動錨（不變量 N6）。
            // 文章期間視口不在 DOM 上 ⇒ 錨與緩衝原封不動（不變量 6c），使用者
            // 捲到哪裡、回來就該還在哪裡。舊行為（採用 server 落點的視窗頂列）
            // 把畫面釘回 read.c 的分頁：把某篇捲到視口最下面、進去再退出，那篇
            // 會跳回畫面中間。
            // Same rule as functionMode: landed outside the buffer (pinned
            // cursor parses null num) or board changed → rebuild（畫面本來就要
            // 換一份，那時重新錨定才是對的）。
            // A page with no row to read (invariant 17) is not a landing.
            if (!event.hasNumberedRow && !event.pinnedOnly) return stay;
            // An article's animation over the article (#300, article_movie.js):
            // a frame that looks like a list is the movie's.
            if (event.pageHeld) return stay;
            // Back revealed this list's live layer (#120): the real list keeps
            // the layer's rows, selection and reading position instead of
            // merging PTT's landing page; only the article read changes.
            if (event.keepsLayer && event.boardNameMatch) return landOnLayer(event, stay);
            if (event.pinnedOnly) return landOnPinnedRows(event, stay);
            return event.landedNumInBuffer && event.boardNameMatch
              ? { next: 'active', actions: ['resume-in-place'] }
              : { next: 'active', actions: ['resume-buffer', 'rebuild'] };
          case 'menu':
            // Same in-flight guard as functionMode's menu branch: an AID escape
            // preamble routes through menus and cleanup()'s queue.flush() would
            // kill it mid-sequence.
            if (event.inFlightKind) return stay;
            if (event.pageHeld) return stay;
            return { next: 'idle', actions: ['cleanup'] };
          default:
            return stay; // article page turns / prompts inside the article
        }
      }
      return stay;
    }

    default:
      return stay;
  }
}

// ---------------------------------------------------------------------------
// Accumulation / selection primitives (pure, ported from the v3 wip branch)
// ---------------------------------------------------------------------------

// Pure list-buffer accumulation core (no DOM / no TermChar). A board page contributes
// `entries`: { num:int|null, key:string|null, row:any }. Numbered rows (num!=null) are
// written into `numMap` keyed by article number, replacing any existing entry. An
// article list admits only the entries its held list lets through (held_list.js,
// #359): rows shown are replaced only while their page is still being painted, or
// when they are retaken. Number-
// less ★pinned rows go into `pinnedMap` keyed by their TITLE slice (`key`) — NOT the
// whole row text: the push-count column of a pinned row changes live, and a text-keyed
// map would then grow a duplicate row (v3 design bug 5a). Mutates the maps in place.
export function mergeListPage(numMap, pinnedMap, entries) {
  for (let i = 0; i < entries.length; ++i) {
    const e = entries[i];
    if (e.num != null) numMap.set(e.num, e.row);
    else if (e.key != null) pinnedMap.set(e.key, e.row);
  }
}

// Pure flatten of the accumulated maps into parallel render arrays. Numbered rows ASCEND
// by article number (oldest→newest, matching native top→bottom); ★pinned rows follow at
// the very bottom in insertion order (they sit below the newest article on the board, so
// scrolling toward older content naturally moves the selection away from them). Returns
// { lines, nums } parallel arrays; nums is null for the pinned tail rows.
export function flattenListBuffer(numMap, pinnedMap) {
  const sortedNums = Array.from(numMap.keys()).sort((a, b) => a - b);
  const lines = [];
  const nums = [];
  for (let i = 0; i < sortedNums.length; ++i) {
    lines.push(numMap.get(sortedNums[i]));
    nums.push(sortedNums[i]);
  }
  pinnedMap.forEach(function(row) {
    lines.push(row);
    nums.push(null);
  });
  return { lines, nums };
}

// ---- last-read row styling (normalize-on-store / decorate-on-render) -------
// pttbbs 真實邏輯（mbbsd/bbs.c readdoent:830）：last-read 高亮是「標題比對」——
// 讀完文章時 currtitle = subject(title)（bbs.c:2424，去 Re:/Fw: 前綴），列表上
// 每一列凡 subject_ex(ent->title) == currtitle 就把 mark 起到行尾塗
// ANSI_COLOR(1;3c)，c 依該列自身 title_type：□=1紅 R:=3黃 轉=6青 鎖=5紫 ˇ=2綠
// （bbs.c:735-752）。所以【同主題多列同時亮是正常行為】，且高亮不含作者欄——
// 作者亮白(1;37)是 isonline（作者在線上，bbs.c:815-823），與 last-read 無關。
// 實錄驗證：debug 20260717-224420 t=1937（296/298 同紅、289 isonline 亮白）。
// client 模型：map 永遠存 CLEAN（去色）列；session 記 _lastReadTitle（subject
// 正規化字串），render 時對每列比對 subject，命中就以該列自身 mark 的顏色重繪。
// 欄位切分（normalize 的處置，cell 索引）：
//   [0,8)   序號 ─────── 清
//   [8,12)  mark+推文數 ─ 豁免（綠/黃/爆是該欄自己的合法顏色）
//   [12,17) 日期 ─────── 清
//   [17,29) 作者 ─────── 豁免：此區的亮色【只可能】是 isonline（readdoent 在作者
//           前後各包一次 ANSI_COLOR(1)/ANSI_RESET，bbs.c:815-823），last-read 從
//           mark 才起塗（bbs.c:830）→ 這裡沒有 last-read 的色要 strip。曾一併清掉
//           而 paintLastReadListRow 又只重畫 [29,) → 進文章再退回，該列作者永久
//           變灰＝看起來下線（實測 + 錄製 20260725-153131 t=2869：server 明明仍送
//           `ESC[1;37m<author>`）。
//   [29,)   標題 ─────── 清（render 時由 paintLastReadListRow 重畫）
const LASTREAD_EXEMPT_START = 8;
const LASTREAD_EXEMPT_END = 12;

// Detection is attribute-based: a non-blank bold cell in the title region (past
// the author column) carrying one of the five last-read title colors
// (□紅/R:黃/轉青/鎖紫/ˇ綠, readdoent's 1;3c). Returns true on hit; the caller
// normalizes the row and teaches the session the row's SUBJECT. Bold colored
// text never appears in a list row's title region except for the last-read
// marker: "爆"/push-counts live in cols [8,12) (before the region), TN_ANNOUNCE
// is bold WHITE (fg 7, not in the set), and a deleted row's title carries no
// color. A miss keeps today's behavior (fail-safe).
const LASTREAD_TITLE_FGS = [1, 2, 3, 5, 6];
export function isLastReadStyledListRow(row) {
  for (let i = LIST_AUTHOR_COL_END; i < row.length; ++i) {
    const c = row[i];
    if (!c || c.ch === ' ' || !c.bright || c.bg !== 0) continue;
    if (LASTREAD_TITLE_FGS.indexOf(c.fg) >= 0) return c.fg;
  }
  return 0;
}

// subjectOfListText / subjectOfListRow moved to comment_parse (pure layer): the
// long-push cursor anchor needs the same key and must not pull this DOM-coupled
// module in. Re-exported here so the existing consumers (term_view, the
// accumulate tests, aid_navigation) keep their import site unchanged.
export { subjectOfListRow, subjectOfListText, readListRow };

const LIST_MARK_FG = { 'R': 3, '轉': 6, '鎖': 5, 'ˇ': 2 };

// Which 1;3c color THIS row's last-read highlight uses — from its own type mark
// (readdoent's title_type switch): R:=3黃 轉=6青 鎖=5紫 ˇ=2綠, default □=1紅.
export function listRowMarkFg(row) {
  const t = parseListTitleRaw(rowToText(row));
  if (!t) return 1;
  const key = t.charAt(0) === 'R' && t.charAt(1) === ':' ? 'R' : t.charAt(0);
  return LIST_MARK_FG[key] || 1;
}

// Strip the last-read styling back to a plain row (default attrs) — called on the
// accumulate-time clone only when detection hit. Two column ranges are exempt (see
// the field map above): the push-count columns and the author column, whose colors
// belong to the row itself (推文數 / isonline), not to the last-read highlight.
// Direct field writes, not resetAttr(): the accumulate unit fixtures use
// plain-object cells.
export function normalizeLastReadListRow(row) {
  for (let i = 0; i < row.length; ++i) {
    if (i >= LASTREAD_EXEMPT_START && i < LASTREAD_EXEMPT_END) continue;
    if (i >= LIST_AUTHOR_COL_START && i < LIST_AUTHOR_COL_END) continue;
    const c = row[i];
    c.fg = 7;
    c.bg = 0;
    c.bright = false;
    c.blink = false;
    c.underLine = false;
    c.invert = false;
  }
}

// Inverse of normalizeLastReadListRow: re-paint the server's last-read styling
// on a render-time clone — mark + title (col LIST_AUTHOR_COL_END →) bold in the
// row's own mark color, author column untouched (readdoent paints from the mark
// only; a bright author is isonline, which the stored row keeps verbatim thanks
// to normalize's author exemption).
export function paintLastReadListRow(row, fg) {
  if (fg == null) fg = listRowMarkFg(row);
  for (let i = LIST_AUTHOR_COL_END; i < row.length; ++i) {
    const c = row[i];
    if (!c) continue;
    c.bright = true;
    c.bg = 0;
    c.fg = fg;
  }
}

// Pure "stop prefetching?" decision. We page until enough rows are accumulated
// (`target`; deleted and blacklisted articles are rows too, #366), but cap total
// pages (`maxPages`). End-of-board (cursor didn't move on a page command) is
// detected separately by the queue expect and is authoritative.
export function shouldStopListPrefetch({ visibleCount, target, pageCount, maxPages }) {
  return visibleCount >= target || pageCount >= maxPages;
}

// Pure selection movement over the rendered rows. `visibleIndices` is the ascending
// list of absolute listLines indices in the navigable sequence (the pinned tail gated,
// windowVisibleSequence); `currentAbs` is the currently-selected absolute index (may
// be -1/stale). Returns the new absolute index after moving `delta` steps, clamped to
// the ends. When the current selection is not itself in the sequence (e.g. it got
// evicted) we snap to the nearest row in the direction of travel before stepping.
// Returns -1 only when there are no rows at all.
export function moveListSelection(visibleIndices, currentAbs, delta) {
  if (!visibleIndices.length) return -1;
  let pos = visibleIndices.indexOf(currentAbs);
  if (pos === -1) {
    // The current selection was dropped (e.g. it just got evicted). Find the
    // insertion point: `idx` = first visible row whose absolute index is > currentAbs
    // (== count of visible rows strictly before it). A single step then lands on the
    // visible neighbour in the direction of travel — moving down → first row below,
    // moving up → last row above — and that snap consumes one unit of `delta`.
    let idx = 0;
    while (idx < visibleIndices.length && visibleIndices[idx] < currentAbs) idx++;
    if (delta > 0) {
      pos = idx;
      delta -= 1;
    } else if (delta < 0) {
      pos = idx - 1;
      delta += 1;
    } else pos = idx < visibleIndices.length ? idx : idx - 1;
  }
  let next = pos + delta;
  if (next < 0) next = 0;
  if (next > visibleIndices.length - 1) next = visibleIndices.length - 1;
  return visibleIndices[next];
}

// ---------------------------------------------------------------------------
// ListSession — the single owner (class half; pure layer above)
// ---------------------------------------------------------------------------

// Initial background fill is capped LOW: the window render is cheap, but every
// prefetch is still two server roundtrips — 2-3 pages cover the first screens;
// demand fetches the rest as the user actually navigates.
const FILL_MAX_PAGES = 3;
// Total-row cap: bounds the map / flatten / redraw cost. The end
// FARTHEST from the selection is evicted; demand re-fetches it later.
export const MAX_LIST_ROWS = 300;
// 終端機重排自帶上限（_frozenStepBudgetMs，beginResize）時後盾跟著撐長，但不超過這個絕對上限
// ：預算再離譜也不能變成永久凍結＋吞鍵。
const FROZEN_WATCHDOG_MAX_MS = 10000;

// The number on the last numbered row of PTT's list page (facts.nums), or
// null: the row PTT parks a jump past its last row on.
function lastPageNum(facts) {
  for (let r = facts.rows - 2; r >= 3; --r) if (facts.nums && facts.nums[r] != null) return facts.nums[r];
  return null;
}
// 「非導覽操作完成後自動切回好讀」的兩個時間常數。
//
// RESUME_QUIET_MS **不是體感旋鈕**，別拿它調手感。它只堵一個判定漏洞：一個回應的
// 「內容視窗」與「游標 park 視窗」跨過 SETTLE_MS 的間隔時會 **settle 兩次**
// （term_buf.js 的 settle 註解寫明），第一個 settle 的內容已經是新清單、游標卻還
// 停在舊位置 —— 那種幀完全可能通過 clean-list 指紋，在它上面 resume 就會採用到錯
// 的落點（游標跳到別列）。所以要等「畫面真的不動了」而不是「使用者不動了」，時鐘
// 從 max(最後一次 server 活動, 最後一次使用者送 byte) 起算。PTT 約
// 90ms 回應 + settle 50ms ⇒ 250ms 沒有動靜就是畫完了。
const RESUME_QUIET_MS = 250;
// 回到 active 之後的寬限窗（不變量 N4）：緊接著的殘餘半繪／prompt 幀不得打到
// active 的 catch-all，否則就是「剛回好讀又被 banner 踢回原生」。
const RESUME_GRACE_MS = 400;
// A 類鍵＝**原地重繪、清單內容與編號空間不變**的非白名單鍵。枚舉即合約
// （不變量 N5，來源是 mbbsd/read.c#i_read_key 的 case 表，pttbbs @ c1ff72df）：
//   thread() → new_ln → cursor_pos()：  =  \  ]  +  [  -  <  ,  .  >
//   search_read(READ_PREV/NEXT)：       {  }
//   ToggleTagItem → crs_ln++ + PARTUPDATE： t
// 它們不開 prompt、不進子畫面，所以走「凍結交易」（送真鍵 → 等真回應 → 採用真
// 落點）全程不切原生 —— 反覆按 [ ] 不再閃動，也不必丟 cache 重抓（不變量 15 的
// 理由只對「會改寫清單」的 B 類成立）。
// **Ctrl-C（ClearTagList）刻意不在這一組**：它是 FULLUPDATE 但只重畫當前那一頁，
// 緩衝裡其他頁的 tag 標記會殘留 ⇒ 走 B 類（切原生，回來 rebuild）。Ctrl 組合本來
// 就在 _classifyKey 的 e.ctrlKey 分支先被判成 passthrough，這裡只是說明理由。
const INPLACE_KEYS = '=\\]+[-<,.>{}t';

// 切原生時提示語的尾巴：做完就回來。每一處切原生的 hint 都用這一句，不要再各自寫死字串。
const NATIVE_RESUME_HINT = '（操作完成後自動恢復好讀）';
const RETRY_HINT = '，重新整理以重試';
const FAILED_KEY_HINT = '列表操作失敗：重新整理以重試';
// PTT's row of the number chosen in a gem directory has another title (#325).
// The owner of the commands the list session queues: leaving the list
// releases only these (_cleanup).
const LIST_QUEUE_OWNER = 'listSession';
const GEM_ROW_MOVED_HINT = '精華區已更新：這個位置已經不是剛剛選的項目';
// A sequence of PttChrome's own landed on a screen that is not the list (#206).
const LANDING_UNRECOGNISED = '列表操作的結果無法辨識';

// PTT's own words on the box a sequence landed on (#206): the vmsg banner's
// message, or what a pause row says beside its prompt. Null when it says nothing.
export function landingBoxText(lastRowText) {
  const vmsg = parseVmsgText(lastRowText);
  if (vmsg) return vmsg;
  const text = String(lastRowText || '')
    .replace(/請按任意鍵繼續|請按 空白鍵 繼續|\[按任意鍵繼續\]/g, '')
    .replace(/▄/g, '')
    .trim();
  return text || null;
}
// 看板列表按 `v` ＝ b_mark_read_unread（mbbsd/bbs.c:4309）：畫面下方跳出 getdata
// prompt「設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] 」。
// b_lines = t_lines-1 ⇒ 24 列終端時 prompt 畫在 **row 22**（不是最後一列），所以
// 判定要掃整個畫面、不能只看底列（指紋與「設為全部已讀」共用 mark_read_prompt.js）。
// W 分支拿該篇檔名時間戳當參考點，取不到就吐 vmsg 那句。詳見
// docs/pttbbs-screen-protocol.md §11.5。
const MARK_READ_REJECT = '請改用其它文章設定當參考點';
function markReadRejected(rowTexts) {
  return (rowTexts || []).some(function(t) {
    return !!t && t.indexOf(MARK_READ_REJECT) !== -1;
  });
}
// 待還原捲動錨（_pendingViewport）的壽命。涵蓋「v → w⏎ → 靜置探針（RESUME_QUIET_MS）
// → rebuild → 往上補頁」整段；過了還沒套用就放棄，免得很久以後的某次補頁突然
// 把畫面拉走。
const PENDING_VIEWPORT_MAX_MS = 10000;
// How long a list rebuilt to return to the reader's place (#366) keeps the
// picture the reader left while the rows of that place are read in
// (holdsForViewport). A PTT slower than this shows its landing page first.
const VIEWPORT_HOLD_MAX_MS = 1500;
// How long PTT lists the user list from one snapshot of its users before it
// takes another on the next page it reads (talk.c USERLIST_SNAPSHOT_EXPIRE_SECS).
const USER_LIST_SNAPSHOT_MS = 10000;

// Owner of list easy reading. Subscribes to term_buf 'screenSettled' and runs:
//   settle → snapshot+facts → queue.onSettle (command completion first)
//          → event booleans → transitionListSession → execute actions.
// Owns: state, the selection (by article NUMBER, stable across prepends), the
// board name (aliasing guard), and listRenderMode ('native' | 'buffer' |
// 'frozen' — redraw/onKeyDown key off it, never off pageState). That flag is
// SHARED with the board-list session, so it is reached through the ownership
// layer in js/list_render_owner.js rather than written directly.
export function ListSession(core, view, termBuf, queue) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;

  this.state = 'idle';
  this._renderMode = 'native';
  this._boardName = null;
  // The board of the list a number-keeping route above it left (#123): its
  // live layer resumes the list although that route cleared _boardName.
  this._layerBoard = null;
  // The external sequence that holds the list started over the mailbox or a
  // mail (beginExternalNavigation, #230).
  this._externalFromMail = false;
  // The search of results Back revealed, run again in PTT:
  // { layer, failed, done }. See _repeatLayerSearch.
  this._layerSearch = null;
  this._selectedNum = null; // numbered selection (article number)
  // Article number WE opened (set in _beginOpen). Unlike _selectedNum this is
  // never a stale echo of a cursor that moved natively — see currentAnchor.
  this._openedNum = null;
  // The OpenOwner of the article open a Back may leave while its page loads
  // (#453, _leavableOpen), or null.
  this._open = null;
  this._selectedPinnedKey = null; // pinned-row selection (title key)
  this._topNum = null; // 捲動錨：視口頂端那一列的文章編號
  // 視口頂端是置底列（無編號）時的錨。與 _topNum 互斥，同 _selectedPinnedKey。
  this._topPinnedKey = null;
  // 待還原的捲動錨（閱讀進度）：由閱讀紀錄（reading_record.end → requestViewportRestore）
  // 或「身後的列表」（rebuild 時 takeBehindList）放進來；回好讀的 rebuild 驗證過才套用，
  // 而不是採用 PTT 分頁的視窗頂端。
  // { topNum, topPinnedKey, scrollFrac, boardName, mode, cursorNum, matchBoardOnly, at } / null。
  // 見 _adoptPendingViewport / _tryApplyPendingViewport、docs/reading-record.md。
  this._pendingViewport = null;
  // A post or a new mail started over the list shown (#366,
  // beginExternalNavigation's park): the rebuild that ends it returns to the
  // reader's place and holds the picture until it is there (_viewportHold).
  this._returnToPlace = false;
  // { until, timer } while the screen keeps the list as the reader left it
  // (holdsForViewport); null otherwise.
  this._viewportHold = null;
  // The list's board when help was asked for (_beginHelp): the native excursion
  // clears _boardName, and a closed help sheet gives it back (resumeAfterHelp).
  this._helpBoard = null;
  // The row the reader had selected when help was asked for ({ num, pinnedKey }):
  // `h` goes out without moving PTT's cursor there first (#222), so the list
  // PTT redraws has its cursor elsewhere, and the selection comes back from here.
  this._helpSelection = null;
  // 採用原生落點時那一頁的最後一列（{ num, pinnedKey }）。下一次 applyScrollAfterRender
  // 用 landingTopPos 把視口調到游標可見（手機卡片一屏放不下原生一頁）後清掉。
  this._landingFit = null;
  this._fillTarget = 0;
  this._fillPages = 0;
  this._edgeUp = false;
  this._edgeDown = false;
  this._newerBelow = false;
  this._stallUp = false;
  this._stallDown = false;
  this._unanswered = new UnansweredRead();
  this._firstPage = new FirstPage(cmd => this._enqueue(cmd));
  // The pages a rebuild starts from (_startFromFirstPage), only during it.
  this._firstRows = null;
  this._joinsBefore = false;
  // The rows held are a short first page only, shown because another owner's
  // command was on PTT's line: a link's route passed through the board.
  this._startedShort = false;
  // A list started while the command that opened its board was still on PTT's
  // line reads on once the line is free (onWireIdle).
  this._fillWaits = false;
  // The user list read again from a new snapshot: the user the selection
  // follows ({ id, num, at }), until a page lists them (noteUserListPage).
  this._userListResync = null;
  this._userListResyncs = 0;
  // When a new snapshot last read the user list again from scratch (the fill
  // cap restarted): at most once per snapshot (noteUserListPage).
  this._userListRefillAt = null;
  // The user selected when a query gave the user list back ({ id, num, at }),
  // until the resume's rebuild follows them (_rebuild) or the reader moves.
  this._userListReturn = null;
  // Contiguity-prune pivot override while a far jump is in flight (End/Home):
  // the jump's landing page is DISCONTIGUOUS with the buffer by design, and the
  // prune must keep the TARGET segment, not the one the cursor came from.
  // undefined = no override (prune around the selection).
  this._prunePivotOverride = undefined;
  // Prefetch chain: after a completed same-direction prefetch page command the
  // server cursor position is KNOWN (the landed row) — the next prefetch may
  // skip the anchor-jump leg and send PgUp/PgDn directly (halving the
  // round-trips). ANY other server interaction invalidates the knowledge →
  // _breakChain() at every such point (flush callers, other enqueues, settles
  // with no in-flight command, buffer rebuilds). null = must anchor.
  this._chainState = null; // { dir: -1|1, lastLanded: number }
  // Last KNOWN server cursor article number (v5 speed fix): local T1 nav never
  // moves the real cursor, so after any landing that parked it on a known
  // number (seed/re-seed/resume facts, prefetch landings, relative resume)
  // a cursor-relative transaction ([ ] = / v) whose selection ALREADY equals
  // it can skip the sync-jump leg — one round-trip instead of two. null =
  // unknown (native excursion / probe timeout / article) → always sync first.
  this._serverNum = null;
  // SUBJECT of the last-read article (pttbbs currtitle mirror; see the
  // last-read styling block). Taught two ways: frame-taught when accumulate
  // spots a server-styled row (covers native excursions / search jumps), and
  // actively on our own serialized open (the client KNOWS what it just opened
  // — closes the partial-frame detection hole). Render paints EVERY row whose
  // subjectOfListRow matches, each in its own mark color. null = unknown;
  // reset only on cleanup — currtitle is per-login global on the server, so
  // seed/rebuild/board changes keep it (frames re-teach on any drift).
  this._lastReadTitle = null;
  // Sticky native excursion，兩種語意（reducer 透過 _settleEvent.holdReason 讀）：
  //   'passthrough' 非白名單鍵／自癒降級 —— 操作做完後由靜置探針自動回好讀
  //   'external'    aid_navigation／long_push 的多步序列停泊 —— **永不自動解除**
  //   null          沒有停泊
  // 兩者一定要分開：把黏性直接拿掉會靜默弄壞 deep link 與長推文（它們要的是
  // 「在我這條序列跑完之前你不准自己彈回 buffer、不准自己排命令」）。
  this._holdReason = null;
  this._externalResumeNotice = null;
  // An unproven landing being judged ('landing' hold, #206): { message, dismissed }.
  this._landingHold = null;
  this._landingTimer = null;
  // The operation told the reader why PTT refused; PTT's own words stay unsaid.
  this._landingExplained = false;
  // The footer row of the last clean list, standing in while a message covers it.
  this._footerText = null;
  // 靜置探針的 timer handle 與它的兩個時鐘來源（見 RESUME_QUIET_MS）。
  // 這幾個時刻（含 _resumedAt）都用 performance.now()：牆鐘會被校時往回跳（實測
  // 7 秒），Date.now() 算出負的靜置時間，探針就多等好幾秒才回好讀。
  // _lastServerActivityAt 只在 settle 上更新（settle 本身就是「server 活動後靜止
  // SETTLE_MS」）——**不要**去 term_buf 另外開 hook，那會踩到不變量 2/2b。
  this._resumeProbe = null;
  this._lastServerActivityAt = -Infinity;
  this._lastUserByteAt = -Infinity;
  // 最近一次回到 active 的時刻（RESUME_GRACE_MS 的起點，不變量 N4）。
  this._resumedAt = -Infinity;
  // MODE_SELECT (`/` filtered list) sub-state: its article-number space is
  // independent from the main list (protocol §8) — entering/leaving forces a
  // rebuild (via _boardName=null) so numbers never alias.
  this._selectMode = false;
  // Whether the list kept from its live layer has shown the new-articles
  // notice (#128): once per kept page, until PTT's rows replace it.
  this._newArticlesNoticed = false;
  // Absolute frozen-render backstop (see _armFrozenWatchdog). null = disarmed.
  this._frozenWatchdog = null;
  // 終端機重排這一次凍結自帶的等待上限（ms；0 ＝沒有，beginResize），比
  // FROZEN_WATCHDOG_MS 長時由它撐長後盾。每次凍結歸零。
  this._frozenStepBudgetMs = 0;
  // ---- 捲動（瀏覽器原生；我們只維護錨）----
  // 畫面是「整段序列畫進一個 overflow-y:auto 的視口」，捲動由瀏覽器負責。session
  // 這邊只保存**內容錨**：(_topNum | _topPinnedKey, _scrollFrac) ＝ 視口頂端是哪
  // 一列、那一列被捲掉幾 px。重繪前 captureScrollAnchor 從 DOM 擷取，重繪後
  // applyScrollAfterRender 還原 —— 這是不變量 6（prepend/evict 不動視窗）的
  // 原生捲動形式。
  this._scrollFrac = 0;
  // The list an external sequence started over (beginExternalNavigation).
  this._externalHeld = null;
  // 這一幀的錨由 action 指定（開文落地／End/Home／re-seed），不從 DOM 擷取。
  this._anchorOverride = false;
  // 待消費的「把某一列帶進視口」：{ pos, block, behavior }，見 _scheduleReveal。
  this._pendingReveal = null;
  // scroll 事件的 rAF 合併 handle，與上一次讀到的 scrollTop（推導捲動方向用）。
  this._scrollRaf = null;
  this._lastScrollTop = 0;
  // 進行中的平滑捲動：{ num, key, block, px, at }。目標記的是**那一列的內容
  // 身分**（序號／置底 key）而不只是像素——背景補頁會讓整段序列上下位移，px
  // 必須跟著重算，否則動畫會朝一個已經不對的地方飛（＝使用者看到的回捲）。
  // null＝沒有動畫在跑。
  this._scrollAnim = null;
  // 上一次導覽操作的時刻（連發判定，見 NAV_BURST_MS）。
  this._lastNavAt = 0;
  // _sequence() 的記憶化（見該函式）：null＝還沒算過。
  this._seqCache = null;

  // listRenderMode 是**共用**旗標（看板列表平滑捲動走同一個），所以透過所有權層
  // 存取：寫 buffer/frozen ＝宣告所有權，寫 native ＝只釋放自己持有的，讀 ＝別人
  // 持有時回 'native'。少了它，「進板」那一幀（我們 engage、BoardListSession 收攤）
  // 的結果會取決於兩個 settle listener 誰先跑。見 js/list_render_owner.js。
  defineOwnedRenderMode(this, termBuf, OWNER_ARTICLE_LIST);
  termBuf.addEventListener('screenSettled', this._onScreenSettled.bind(this));
}

ListSession.prototype = {
  // The first frame is already recognizable, but only screenSettled may seed
  // or send keys. Let the view keep the preceding page until that takeover.
  // So does the page before a short first one, while it is read (first_page.js),
  // also when an article left lands there.
  awaitingPresentation: function() {
    if (this.waitsForFirstPage()) return true;
    if ((this.state !== 'idle' && this.state !== 'suspended') || !this._engageEligible()) return false;
    const facts = this._collectFacts(null);
    // The frame is still an answer on its way: the command it answers is off
    // the wire once it settles.
    const event = Object.assign(this._settleEvent(facts, null), { inFlightKind: null });
    const { next, actions } = transitionListSession(this.state, event);
    return this.state === 'idle' ? next !== 'idle' : actions.includes('first-page');
  },

  // ---- settle pipeline -----------------------------------------------------

  _onScreenSettled: function() {
    const snap = this._termBuf.settleSnapshot;
    // A settle window with ZERO server-written rows AND no server cursor move
    // is a purely local repaint — those must never drive state transitions nor
    // feed the queue's expects. A cursor-only window (cursorMoved, zero rows)
    // IS a real response tail: when a response's content window and its final
    // cursor-park escape straddle a >SETTLE_MS gap, the response settles twice
    // and the second settle carries the authoritative park position — dropping
    // it starves the queue (the offline jump-anchor wedge).
    if (
      snap &&
      snap.changedRows &&
      snap.changedRows.size === 0 &&
      !snap.cursorMoved
    )
      return;
    // 這一幀是 server 活動後的靜止點 ⇒ 自動回復的時鐘從這裡起算（洞 3）。上面
    // 那道守門已經把純本地重繪擋掉了，所以不會誤把自己的重繪當成 server 活動。
    this._lastServerActivityAt = performance.now();
    const facts = this._collectFacts(snap);
    // Resize owners briefly visit native screens to rebuild layout. Drive
    // their queue without adopting those hidden intermediate screens.
    if (this._core.articleResize?.active || this._core.listResize?.active ||
        this._core.articleComparison?.sendingPage) {
      this._queue.onSettle(snap, facts);
      return;
    }
    // Pure notification (touches nothing here): landing on a list or a menu
    // means the user left the article by themselves, so aid_navigation's back
    // anchors no longer describe where they are. Deliberately BEFORE
    // queue.onSettle — while OUR sequence runs, aidNavigation.active is still
    // true at this point and the call no-ops, so only foreign settles count.
    if (this._core.aidNavigation) this._core.aidNavigation.noteSettle(facts);
    // Server activity with NO command of ours in flight = external interaction
    // (user key passthrough, server-initiated repaint): the server cursor may
    // have moved — the prefetch chain's landed position is no longer trusted.
    // Checked BEFORE onSettle so a completing command's own settle (inFlight
    // still set here) never breaks the chain it is about to extend.
    if (!this._queue.inFlightKind) this._breakChain();
    // Command completion first, so the reducer sees inFlightKind post-account
    // and a completed open/prefetch can chain its next command before we act.
    // `consumed` marks a settle OWNED by the command that just completed on it
    // (done or miss): its inFlightKind is already null here, and a completion
    // frame that isn't clean-list (board-tail probe / jump park, protocol
    // §4✚/§6) must not look ownerless to active's transient catch-all
    //（2026-07-14 錄製檔誤降級）.
    // 佇列所有權（js/list_render_owner.js）：in-flight 是看板列表 session 的命令
    // 時，判定權在它手上——這裡若照樣 onSettle，就是拿**文章列表的 facts**（沒有
    // `brd` 欄位）去跑對方的 expect，靜默判錯。反向的守門在 BoardListSession。
    const consumed = isBoardListCommandKind(this._queue.inFlightKind)
      ? null
      : this._queue.onSettle(snap, facts);
    // A completed background command can hand the wire to a pending resize.
    if (this._core.listResize?.active) return;
    // A list whose open from the dashboard the reader cancelled (#474).
    if (this._core.homeDashboard?.passesList?.(facts)) return;
    // A completed leg IS progress: re-arm the frozen backstop so it measures
    // "nothing advanced for FROZEN_WATCHDOG_MS" rather than capping a whole
    // multi-leg transaction (_beginOpenPinned's per-row steps would otherwise
    // race the cap once the per-command budgets got short).
    if (consumed === 'done' && (this._renderMode === 'frozen' || this.state === 'opening'))
      this._armFrozenWatchdog();
    // While the layer Back revealed is still the page shown.
    noticeNewArticles(this, !this._view.holdsListRows?.('article'), this._landsNewerArticles(facts));
    // Articles new since the list was loaded, which a page read in held back.
    if (this._view.takeNewListRows?.() && !this._selectMode) this._core.navigationStack?.noticeNewRows?.();
    this._dispatch(this._settleEvent(facts, consumed), facts);
    const message = !this._queue.inFlightKind && !consumed && messageOnSettle(facts);
    if (message && (this.state === 'active' || this.state === 'functionMode') && this._renderMode !== 'native')
      this._presentMessage(message);
    this._scheduleResumeProbe();
    this._core.listResize?.pump();
  },

  // One facts object per settle: everything the classifier, the queue expects
  // and the reducer need, computed once. curX/curY come from the frozen settle
  // snapshot (the server's cursor park position for THIS response).
  _collectFacts: function(snap) {
    const buf = this._termBuf;
    const rowTexts = [];
    for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
    const facts = {
      rowTexts: rowTexts,
      curX: snap ? snap.curX : buf.cur_x,
      curY: snap ? snap.curY : buf.cur_y,
      rows: buf.rows,
      row0Reversed: titleRowReversed(buf),
      row2Reversed: listHeaderReversed(buf)
    };
    facts.messageRows = this._messageRows();
    // A message over the footer row (#206): PTT's list is unchanged beneath it
    // until PTT repaints the row, so the footer the list last showed stands in.
    const covered = !!facts.messageRows[buf.rows - 1];
    if (covered && this._footerText != null) rowTexts[buf.rows - 1] = this._footerText;
    let cls = classifyListScreen(facts);
    // The live title row teaches which board a row without 看板《X》 is
    // (#361); a list learned this frame is keyed by its board at once.
    if (seeTitleRow(rowTexts[0], cls.kind === 'clean-list') && boardNameFromKey(cls.boardName) == null)
      cls = Object.assign({}, cls, { boardName: parseBoardKey(rowTexts[0]) });
    if (cls.kind === 'clean-list' && !covered) this._footerText = rowTexts[buf.rows - 1];
    facts.kind = cls.kind;
    facts.boardName = cls.boardName;
    facts.emptyList = !!cls.emptyList;
    // messageOnSettle reads the settle's dirty-row shape.
    facts.changedRows = snap ? snap.changedRows : null;
    facts.nums = pageArticleNums(rowTexts, facts.curY);
    facts.cursorRowNum =
      facts.curY >= 0 && facts.curY < facts.nums.length ? facts.nums[facts.curY] : null;
    return facts;
  },

  // The bottom rows that hold a message PTT wrote on its own, by row:
  // { kind: 'waterball' | 'broadcast', from, text } (messageSpans).
  // Only over the list: an article's pager footer is drawn on the same
  // magenta, so neither an article nor an open in flight is read for messages.
  _messageRows: function() {
    const buf = this._termBuf;
    const out = {};
    if (!buf.lines || buf.pageState === 3 || (this.state !== 'active' && this.state !== 'functionMode')) return out;
    for (let r = buf.rows - 2; r < buf.rows; ++r) {
      const line = buf.lines[r];
      const spans = line && messageSpans(line.map((c) => c.getBg()));
      if (!spans) continue;
      const text = buf.getRowText(r, spans.text[0], spans.text[1]).trim();
      const from = spans.from ? buf.getRowText(r, spans.from[0], spans.from[1]).trim() : '';
      if (!text || (spans.from && from.indexOf('★') !== 0)) continue;
      out[r] = { kind: from ? 'waterball' : 'broadcast', from: from.slice(1), text: text };
    }
    return out;
  },

  // A waterball or broadcast over the list (#206): the reader is told it on
  // the list, which stays. The message inbox's bell keeps it too when the
  // inbox is on; with the inbox off this hint is all there is, so it shows
  // even with status hints off. Answering it (Ctrl+R) is a native screen the
  // list does not present.
  _presentMessage: function(message) {
    if (!this._view.flashListHint) return;
    const inbox = readValuesWithDefault().enableMessageInbox !== false;
    this._view.flashListHint(
      message.kind === 'waterball' ? '★' + message.from + ' ' + message.text : message.text,
      4000,
      inbox ? undefined : HINT_ERROR
    );
  },

  _settleEvent: function(facts, consumed) {
    let board = this._boardName ?? this._layerBoard;
    // Back left an article for a revealed layer, or left search results for
    // the layer of the list they were searched from (#303): only the leave
    // sent from those results lands on it, or a route that has ended
    // (_answersBack), not a route still running.
    const leaving = this.state === 'suspended' || this.state === 'functionMode';
    const layerForLeave = (key) => {
      const layer = leaving && this._answersBack() ? this._keptLayer(key) : null;
      return layer || null;
    };
    let layer = layerForLeave(board);
    // A route through PTT's own keys (a far jump, an article refresh, a search
    // from the article) cleared the list's board, as leaving results does;
    // the layer Back revealed still says which list PTT's answer is (#127).
    // A gem directory left for the board's list or results it was opened
    // over is answered by that list, whose layer Back revealed (#325).
    if (leaving && (board == null || isGemListKey(board)) && facts.boardName != null) {
      layer = layerForLeave(facts.boardName);
      if (layer) board = facts.boardName;
    }
    return {
      type: 'settle',
      kind: facts.kind,
      boardNameMatch: sameBoard(facts.boardName, board),
      inFlightKind: this._queue.inFlightKind,
      consumed: !!consumed,
      message: !!messageOnSettle(facts),
      landedNumInBuffer:
        facts.cursorRowNum != null &&
        (this._termBuf.listLineNums || []).indexOf(facts.cursorRowNum) !== -1,
      holdReason: this._holdReason,
      // A page of PTT's own screen holds what is under it (screen_page.js):
      // its frames (a movie's draw anything, a list too) are not the reader's.
      pageHeld: screenPageHolding(this._core),
      listHeld: this.pageHeld(this._heldPage),
      withinResumeGrace: performance.now() - this._resumedAt < RESUME_GRACE_MS,
      hasNumberedRow: hasNumberedEntryRow(facts),
      emptyList: !!facts.emptyList,
      pinnedOnly: pinnedRowsOnly(facts),
      shortPage: this._isShortPage(facts),
      startedShort: this._startedShort,
      // MODE_SELECT lists no ★ rows: a page of them is always the full list's.
      holdsRows: !this._selectMode && this._holdsList(),
      engageEligible: this._engageEligible(),
      keepsLayer: !!layer,
      // The layer was revealed by a Back whose handoff follows its own route
      // (the mailbox jump's, #325).
      layerResultsLeft: this._layerResultsLeft(facts, layer),
      layerSearch: this._layerSearchState(layer)
    };
  },

  // Whether the screen PTT shows is the answer to a Back that revealed a live
  // layer of this list: the session is suspended under an article, or it is
  // in the native mirror because of the leave it sent from search results
  // (#303), or because a route (a same-thread jump past the last article)
  // left it there and has ended, so the list it shows is PTT's draw of the
  // list the layer is, which only moved the cursor (#358). A route still
  // running ('external') is not an answer.
  _answersBack: function() {
    if (this.state === 'suspended') return true;
    if (this.state !== 'functionMode') return false;
    const handoff = this._core.navigationStack?.handoff;
    if (!handoff) return false;
    return this._leaveHandoff === handoff || this._holdReason === 'passthrough';
  },

  // PTT's answer is not the list the live layer shows, but a list of another
  // number space: its full list under search results, or results over a full
  // list (a search typed straight into PTT, which the stack is not told of,
  // #33). Once their search ran again, PTT shows them.
  _layerResultsLeft: function(facts, layer) {
    const page = layer && layer.listPage;
    if (!page) return false;
    if (!page.selectMode) return listModeOf(facts) === 'select';
    if (this._layerSearch && this._layerSearch.layer === layer && this._layerSearch.done) return false;
    // Results on the way while it runs again (an earlier condition's, before
    // the row an S is added on is selected, #325) are not the layer's yet.
    if (this.repeatsLayerSearch() && this._layerSearch.layer === layer) return true;
    return listModeOf(facts) !== 'select';
  },

  // Whether the search of a revealed layer's results is running again in PTT
  // (repeat-layer-search): PTT's frames until it ends are that search's.
  repeatsLayerSearch: function() {
    return !!this._layerSearch && !this._layerSearch.failed && !this._layerSearch.done;
  },

  // Whether the search of `layer`'s results can run again in PTT: 'repeatable',
  // 'running', or null once it ran (PTT shows its results then, or failed to),
  // or when there is no search.
  _layerSearchState: function(layer) {
    const run = this._layerSearch;
    if (run && run.layer === layer) return run.failed || run.done ? null : 'running';
    return layer && layer.listPage.search ? 'repeatable' : null;
  },

  // Runs the search of the results Back revealed again on PTT's full list
  // (repeat_search.js). The layer stays shown meanwhile; PTT's results then
  // settle and the list takes over from the layer as usual. A failure shows
  // PTT's list now.
  _repeatLayerSearch: function(facts, layer) {
    const self = this;
    const run = { layer: layer, failed: false, done: false };
    const search = layer && layer.listPage.search;
    this._layerSearch = run;
    const started = repeatSearch(this._core, search, function(ok) {
      if (self._layerSearch !== run) return;
      if (ok) {
        recordSearchResults(self._core, search);
        run.done = true;
        return;
      }
      run.failed = true;
      // A dismissed turn-down settles on the full list right after this. Any
      // other failure decides on the screen as it is, once nothing else has.
      setTimeout(function() {
        if (self._layerSearch !== run || self.state !== 'suspended' || self._queue.inFlightKind) return;
        const now = self._collectFacts(null);
        self._dispatch(self._settleEvent(now), now);
      });
    });
    if (!started) run.failed = true;
  },

  // The live layer a Back revealed over the list of `board` (a board key;
  // this list's by default), while PTT's answer is on its way
  // (NavigationStack.keptListLayer), or null.
  // The key of the list PTT's answer `facts` to a leave lands on: this
  // list's own, or the list PTT shows when this one has no key or is a gem
  // directory, which is left for the list under it (#325).
  _landingKey: function(facts) {
    const key = this._boardName ?? this._layerBoard;
    return key == null || isGemListKey(key) ? facts.boardName : key;
  },

  _keptLayer: function(board = this._boardName) {
    const stack = this._core.navigationStack;
    const name = boardNameFromKey(board);
    if (name != null || !stack) return stack?.keptListLayer?.(name) || null;
    // A gem directory (#325) has no board name: its layer is kept under its
    // key, which names its board's gem area.
    if (isGemListKey(board)) return stack.keptListLayer?.(board) || null;
    // The online user list has no board name. Back from the mailbox brings
    // PTT back to it by its route (#325), in either view: the layer the Back
    // revealed is kept under the route's key.
    const route = stack.handoff?.jumpBack;
    return route?.kind === 'userList' && (board === USER_LIST_KEY || board === FRIEND_LIST_KEY)
      ? stack.keptListLayer?.(route.board) || null : null;
  },

  // The reader's `action` on this list may spend the live layer it was shown
  // from (#125, page_stack.js#spendsLayer).
  _spendLayer: function(action) {
    this._core.navigationStack?.spend(action);
  },

  // 好讀開著＝L1 凍結交易 ＋ L2 自動回復生效；關掉＝整份列表回到原生（探針一次都不排）。
  _autoResumeEnabled: function() {
    return easyReadingOn(readValuesWithDefault());
  },

  // easy reading on ∧ 終端機列數合法 ∧ the article easy reading is not mid-post
  // (startedEasyReading tracks an actually-open post; view.useEasyReadingMode
  // stays latched true between posts, so it is NOT the right guard here).
  //
  // 列數條件曾經是 `=== 24`（v1 的保守 bypass），但整條管線的幾何早就是
  // `buf.rows` 推導的（`_bodyRows() = rows - 4`＝pttbbs 的 p_lines、
  // list_render/clientToPos 同理），沒有任何對 24 的實質依賴 ⇒ 那一行只是讓
  // 設定頁的「固定字體大小」模式靜默廢掉本功能（該模式的 rows 由視窗高度反推，
  // 可視高 > 480px 就必定 > 24）。下界 24 照抄 server 端的 clamp
  // （`mbbsd/term.c:55` MAX(24, MIN(100, h))）——比它小的列數 PTT 根本不會接受，
  // 出現就代表 buf 處於不該有的狀態，寧可不接管。
  _engageEligible: function() {
    return (
      easyReadingOn(readValuesWithDefault()) &&
      this._termBuf.rows >= 24 &&
      !this._termBuf.startedEasyReading
    );
  },

  // ---- 靜置探針（非導覽操作完成 → 自動回好讀）--------------------------------

  // 使用者往 PTT 送了 byte（原生鏡像期間鍵盤／貼上／IME／點功能鍵都走不到
  // activeListSession()，所以這條是**無條件**從 term_view / pttchrome 呼進來的）。
  // **只記時間戳，不得有任何其他副作用**（不變量 N2）。
  noteNativeInput: function() {
    this._lastUserByteAt = performance.now();
    this._scheduleResumeProbe();
  },

  // (重新)排定探針。排定點：進入 hold 當下、每一次 settle、每一次使用者送 byte。
  // 取消點：離開 functionMode／cleanup／pref-off／hold 變 external／斷線 ——
  // 全部收斂到「holdReason !== 'passthrough' 就清掉」這一條。
  _scheduleResumeProbe: function(delay, landed) {
    if (this._resumeProbe) {
      clearTimeout(this._resumeProbe);
      this._resumeProbe = null;
    }
    if (this._holdReason !== 'passthrough') return;
    if (!this._autoResumeEnabled()) return;
    const self = this;
    this._resumeProbe = setTimeout(function() {
      self._resumeProbe = null;
      self._tryResumeProbe(landed);
    }, delay == null ? RESUME_QUIET_MS : delay);
  },

  _cancelResumeProbe: function() {
    if (!this._resumeProbe) return;
    clearTimeout(this._resumeProbe);
    this._resumeProbe = null;
  },

  // 探針到點：**不看事件，直接量當下畫面**（形狀同 evaluateNow）。只讀不寫
  // （不變量 N2：不送 byte、不排命令、不改錨），唯一的輸出是一個合成事件。
  // landed：外部序列的擁有者已驗證最後一步落地（見 endExternalNavigation），
  // 不必等靜置；它自己會說做了什麼，這裡不閃通用提示。
  _tryResumeProbe: function(landed) {
    if (this._holdReason !== 'passthrough' || !this._autoResumeEnabled()) return;
    // The board entry screen's page (#292) takes the list back itself, on the
    // settled frame that shows it (ScreenPage._settled → resumeAfterHelp). Its
    // keys go to PTT outside the queue, so a list PTT draws on its own (a key
    // stopped a movie) can be read here before it settles and taken back
    // without the held board: rebuilt and refilled, with a jump sent behind it.
    if (!landed && screenPageHolding(this._core)) return;
    // PTT's answer is still being taken in: the clock below starts at the last
    // settle, so it does not know of it, and the page help is read over would
    // be rebuilt from it before that settle gives the list back with its rows
    // (help_menu._detached). Measured again once the frame has settled.
    if (!landed && this._termBuf.hasPendingServerFrame?.(this._termBuf.settleSnapshot?.serverWrites ?? 0))
      return this._scheduleResumeProbe();
    // 洞 3：畫面與使用者都要靜止。還沒靜置滿就補排剩下的時間（不是輪詢）。
    const quietSince = Math.max(this._lastServerActivityAt, this._lastUserByteAt);
    const waited = performance.now() - quietSince;
    if (!landed && waited < RESUME_QUIET_MS) return this._scheduleResumeProbe(RESUME_QUIET_MS - waited);
    // 洞 2：命令還在線上。它自己的回應會帶來 settle → 由那裡重排；但「PTT 完全
    // 忽略這個鍵」的情形是零 byte 零 settle，只能等命令自己 timeout ⇒ 這裡補排
    // 一次，讓 timeout 之後仍然有人來看一眼。
    if (this._queue.inFlightKind) return this._scheduleResumeProbe();
    const facts = this._collectFacts(null);
    const event = this._settleEvent(facts, null);
    event.type = 'resume-probe';
    // 內容不合格（洞 1：PTT 還在等輸入 ⇒ classifyListScreen 的 curX<=1 判掉；
    // 子畫面／編輯器根本不是 clean-list）：不再排，等下一個 settle 重新排。
    // 落地幀不合格 ⇒ 照一般收尾交給靜置探針。
    if (facts.kind !== 'clean-list') return landed ? this._scheduleResumeProbe() : undefined;
    const before = this.state;
    // Read before the dispatch: presenting the list can end a Back's handoff.
    // Nor under a page the app holds itself (#546), which covers the list.
    const covered = !!this._core?.navigationStack?.handingOff || underLocalPage(this._core);
    this._dispatch(event, facts);
    if (landed) {
      if (this.state === 'active') this._externalResumeNotice = null;
      else this._scheduleResumeProbe();
      return;
    }
    // 換畫面永不靜默（不變量 N7）：使用者沒按任何鍵，畫面卻從原生換回好讀，
    // 一定要說一聲。
    // Not under a Back's handoff: the reader sees the stack's page, not this
    // swap, and the stack speaks for it (a stalled layer's message must stay,
    // live-layers rule 4), as the new-articles notice is not shown then either.
    // A failed external owner's own notice still explains its failure.
    if (before !== this.state && this.state === 'active' && this._view.flashListHint) {
      const notice = this._externalResumeNotice;
      this._externalResumeNotice = null;
      if (notice || !covered)
        this._view.flashListHint(notice?.message || '操作完成，已回到好讀列表', notice?.duration || 2000, notice?.level);
    }
  },

  _dispatch: function(event, facts) {
    const r = transitionListSession(this.state, event);
    if (r.next !== this.state)
      this._core.debugRecorder?.log('listSession.transition', {
        from: this.state, event, to: r.next,
      });
    this.state = r.next;
    if (r.next !== 'functionMode') this._leaveHandoff = null;
    for (let i = 0; i < r.actions.length; ++i) this._runAction(r.actions[i], facts);
  },

  _runAction: function(action, facts) {
    switch (action) {
      case 'seed':
        this._seed(facts);
        return this._presented();
      case 'start-fill':
        return this._startFill();
      case 'continue-fill':
        return this._maybeFill();
      case 'rebuild':
        // 驗證要在 _rebuild **之前**：它自己那次重繪的 applyScrollAfterRender 就會
        // 嘗試套用待還原的錨。
        this._adoptPendingViewport(facts);
        this._startViewportHold();
        this._rebuild(facts);
        return this._presented();
      case 'handoff-article':
        return this._handoffArticle();
      case 'enable-article-reading': {
        // The list opened one of its own rows: the article's header names
        // the board of a title row that never showed it (#361).
        const header = parseArticleHeader(this._termBuf.getRowText(0, 0, this._termBuf.cols));
        if (header?.board) bindArticleBoard(this._boardName, header.board);
        // 既有 edge 路線若已開好讀，ensureEnabledOnArticle 的 enabled gate 讓這裡
        // no-op（同一次 settle 裡 _onPageStateSettled 先跑）。
        const er = this._core.easyReading;
        if (er && er.ensureEnabledOnArticle) er.ensureEnabledOnArticle(true, 'listOpen');
        // Parked-list entry may establish the article header key only here.
        this._core.articleGestures?.bindListLayer();
        return;
      }
      case 'enter-function-mode':
        return this._enterFunctionMode(facts);
      case 'resume-buffer':
        this._layerSearch = null;
        this._resumeBuffer(facts);
        return this._presented();
      case 'resume-in-place':
        this._returnToPlace = false;
        this._markLandedRead(facts);
        this._resumeInPlace(facts);
        return this._presented();
      case 'resume-layer':
        this._layerSearch = null;
        this._resumeFromLayer(facts, this._keptLayer(this._landingKey(facts)));
        return this._presented();
      case 'first-page':
        return this._readFirstPage(facts);
      // PTT left the layer's results for a list of no search the app knows.
      case 'drop-search-context':
        return clearSearchResultsContext(this._core);
      case 'repeat-layer-search':
        return this._repeatLayerSearch(facts, this._keptLayer(this._landingKey(facts)));
      case 'cleanup':
        return this._cleanup();
      // 'move-selection' / 'begin-open*' carry key context; executed in onKeyDown.
      case 'move-selection':
      case 'begin-open':
      case 'begin-open-pinned':
        return;
      default:
        return;
    }
  },

  // A landing action has rebuilt, scrolled and positioned the list. A leave
  // waiting to hand over to it may do so now (#28), and so may a shortcut
  // search's source article covering its results (#83).
  _presented: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    this._core.articleGestures?.pagePresented(PAGE.ARTICLE_LIST);
    this._core.articleShortcutSearch?.listPresented();
    const core = this._core;
    core.reconnectResume?.pagePresented?.();
  },

  // ---- external entry points ------------------------------------------------

  // Pref flipped ON while the screen sits still (no settle will come): evaluate
  // the current screen as if it just settled. Also used right after connect.
  evaluateNow: function() {
    if (this.state !== 'idle') return;
    const facts = this._collectFacts(null);
    this._dispatch(this._settleEvent(facts), facts);
  },

  // Pref flipped OFF / disconnect: single exit (mirrors exitEasyReading rigor).
  disable: function() {
    // A query cut short by the disconnect (UserQuery.reset) never gives its
    // selection back: userListSelection must not read it later.
    this._helpSelection = null;
    this._dispatch({ type: 'pref-off' }, null);
  },

  // An external serialized navigation (aid_navigation.js) is about to drive
  // the SHARED queue through list screens: park the session in functionMode
  // (native mirror, sticky nativeHold, queue flushed) so the reducer absorbs
  // the intermediate clean-list settles instead of resuming the buffer or
  // enqueuing its own commands mid-sequence. Must be called BEFORE the
  // external commands are enqueued (the flush here would drop them). The
  // final article settle takes the normal handoff-article path.
  //
  // opts.fromIdle：沒接管（idle）時也停泊 —— 斷線重連的回到原處（reconnect_resume）
  // 從主功能表出發，`s<板>` 落地那一幀若讓 idle 直接 seed，游標會先採用 server 的
  // 預設落點，之後序列的 `<編號>⏎` 就與本地選取對不上。停泊起來、序列收尾後由
  // 靜置探針 rebuild（驗證並套用待還原的視野），與看板錨返回同一條路。
  // 列表好讀沒開（不 eligible）就維持 idle：原生列表本來就是使用者要的畫面。
  //
  // opts.park (a post or a new mail, #366): PTT's cursor is first jumped to
  // parkPosition's cursorNum. Those sequences end on PTT's list at PTT's own
  // cursor, which the list's reading may have moved anywhere (prefetch pages,
  // a pinned sync), and the list returns to the reader's place only when it
  // lands there (listRecordMatches). The jump is the first command on the
  // queue after the flush, so it goes before the sequence's own keys.
  beginExternalNavigation: function(opts) {
    this._heldPage = opts?.page || null;
    if (this.state === 'idle' && !(opts && opts.fromIdle && this._engageEligible())) return;
    const park = opts && opts.park ? this.parkPosition() : null;
    // 身後的列表（閱讀紀錄）：外部序列會清掉看板身分 ⇒ 之後回到列表一律 rebuild。
    // 先把使用者的視野交給閱讀紀錄，rebuild 時驗證（同板、同編號空間、游標仍在
    // 這一篇）才還原。看板身分已經被上一趟清掉（長推文探路後的第二次序幕）時保留
    // 舊的那份 —— 這時量到的是空的。
    const pos = park || this.readingPosition();
    if (pos && pos.board != null) recordFor(this._core).noteBehindList(pos);
    this._returnToPlace = !!park;
    // PTT's cursor known on that row already (no command on the wire) ⇒ no jump.
    const parked = this._serverNum === (park && park.cursorNum) && this._queue.idle;
    const parkNum = park && park.cursorNum != null && !parked ? park.cursorNum : null;
    // Started over the mailbox or a mail read from it, or chained right after
    // such a sequence (the compose page's quote fetch starts from the probe's
    // report, before the probe's reopened mail reaches the list): see
    // _handoffArticle.
    // opts.toBoard: the sequence ends on a board's page whatever it started
    // over (an AID run, as Back from the mailbox jump brings PTT back, #325).
    const fromMail = !(opts && opts.toBoard) &&
      (this.isMailList() || (this.returningFromExternal() && this._externalFromMail));
    // The list the reader sees, given back when the sequence ends without
    // having changed it (_resumeHeldList). A sequence's second start keeps it.
    const held = this.state === 'active' && this._boardName != null
      ? {
          board: this._boardName,
          selectMode: this._selectMode,
          pos: this.readingPosition(),
          selectedNum: this._selectedNum,
          selectedPinnedKey: this._selectedPinnedKey
        }
      : this._externalHeld;
    this.state = 'functionMode';
    const board = this._boardName ?? this._layerBoard;
    // 'external'：**永不自動解除**（不變量 N1）。序列途中的 clean-list 幀很多，
    // 命令與命令之間 inFlightKind 也會是 null ⇒ 讓靜置探針看到就會把別人的序列
    // 從中間截斷（deep link 跳文、長推文）。
    this._enterFunctionMode(null, { hold: 'external' });
    this._externalHeld = held;
    this._externalFromMail = fromMail;
    // A park that fails leaves the sequence to run from where PTT's cursor
    // is: the sequence reads its own screens, and the list then returns to
    // PTT's landing page instead of the reader's place.
    const self = this;
    if (parkNum != null)
      this._enqueueCursorJump(parkNum, null, 'park-jump', function() {}, function() {
        self._diag('listSession.parkFailed', { num: parkNum });
      });
    // A route that keeps the list's number space (the next-article pull in the
    // full list) leaves the list it left kept: its layer says which list it is (#123).
    if (opts && opts.keepsListing) this._layerBoard = board;
  },

  // An external sequence holds the list, or has ended and the resume probe has
  // yet to measure the list it left (the reconnect recovery's hold, #188).
  returningFromExternal: function() {
    return this.state === 'functionMode' && (this._holdReason === 'external' || this._holdReason === 'passthrough');
  },

  // 外部序列收尾（reading_record.releaseExternal）：停在列表上時把 'external' hold
  // 換成 'passthrough'，交回靜置探針自動回好讀（不變量 N1 不變：探針仍然不碰
  // external，只有序列的擁有者自己說「我做完了」才放開）。落在文章時 handoff
  // 已經解除 hold ⇒ 這裡什麼都不做。
  // landed：擁有者驗證過最後一步的落地幀（文章捷徑搜尋的結果列表，#86），回應的
  // 結尾已知 ⇒ 當場量這一幀，不等 RESUME_QUIET_MS。
  // unchanged: the sequence changed nothing on PTT's list (a jump by code that
  // found no article): the list the reader sees stays (_resumeHeldList).
  endExternalNavigation: function(notice, landed, unchanged) {
    if (this.state !== 'functionMode' || this._holdReason !== 'external') return;
    this._heldPage = null;
    // A failed external transaction must remain explained after the native
    // mirror changes back to easy reading; the generic resume hint would hide it.
    this._externalResumeNotice = notice || null;
    this._holdReason = 'passthrough';
    this._diag('listSession.externalEnd', {});
    if (landed) {
      this._cancelResumeProbe();
      if (unchanged && this._resumeHeldList()) return;
      return this._tryResumeProbe(true);
    }
    // The route ended on the list a Back revealed the layer of (#358): the
    // layer is shown as it is, so nothing waits for the screen to be quiet.
    // The probe runs after the caller returns (the handoff is still starting).
    if (this._keptLayer(this._collectFacts(null).boardName) && this._answersBack()) {
      return this._scheduleResumeProbe(0, true);
    }
    this._scheduleResumeProbe();
  },

  // An external sequence PTT did not answer, started over the list the reader
  // sees: the list stays at its place with `message`, as after a failed check
  // of its own (_fail), until pull-to-refresh reads what PTT shows. PTT's
  // screen is unknown, so neither it nor a list rebuilt from it replaces the
  // page (live-layers rule 4). Returns whether the list is held.
  failExternalNavigation: function(reason, message) {
    const held = this._externalHeld;
    if (this.state !== 'functionMode' || this._holdReason !== 'external' || !held ||
      !this._holdsList() || !this._engageEligible()) return false;
    this._diag('listSession.externalEnd', { failed: true });
    this._externalHeld = null;
    recordFor(this._core).takeBehindList();
    this._returnToPlace = false;
    this._boardName = held.board;
    this._layerBoard = null;
    if (held.pos) {
      this._topNum = held.pos.topNum;
      this._topPinnedKey = held.pos.topPinnedKey;
      this._scrollFrac = held.pos.scrollFrac;
    }
    this._selectedNum = held.selectedNum;
    this._selectedPinnedKey = held.selectedPinnedKey;
    this._renderMode = 'frozen';
    this._fail(reason, { message });
    return true;
  },

  // An external sequence that changed nothing on PTT's list ended on the board
  // whose list the reader sees (#481): its rows, place and selection stay as
  // left, whatever rows PTT's page holds now. The next action on a row finds
  // it in PTT as always. A list revealed by a Back is its layer's instead.
  // Returns whether the list stays.
  _resumeHeldList: function() {
    const held = this._externalHeld;
    if (!held || !this._holdsList() || !this._engageEligible()) return false;
    const facts = this._collectFacts(null);
    if (facts.kind !== 'clean-list' || !sameBoard(facts.boardName, held.board)) return false;
    if ((listModeOf(facts) === 'select') !== held.selectMode || this._settleEvent(facts, null).keepsLayer) return false;
    this._externalHeld = null;
    this._externalResumeNotice = null;
    recordFor(this._core).takeBehindList();
    this._returnToPlace = false;
    this._boardName = held.board;
    this._layerBoard = null;
    if (held.pos) {
      this._topNum = held.pos.topNum;
      this._topPinnedKey = held.pos.topPinnedKey;
      this._scrollFrac = held.pos.scrollFrac;
    }
    this._selectedNum = held.selectedNum;
    this._selectedPinnedKey = held.selectedPinnedKey;
    this.state = 'active';
    this._resumeInPlace(facts, { preserveSelection: true });
    this._presented();
    this._maybeFill();
    return true;
  },

  // Where a page over the list is asked from: what standsOn asks for again.
  pagePlace: function() {
    return { board: this._boardName, selectMode: this._selectMode };
  },

  // A page of its own lies over the list (#546) while PTT runs its keys: the
  // list paints, reads ahead and resumes nothing, also once PTT shows it
  // again, until pageRelease. `page` answers screenPageHolding with pageHeld
  // meanwhile (input_page.js), or a pager it reads would count as an article
  // opened; its goHome(done) brings PTT back to the list, done({ ok }). A hold
  // begun again keeps the list first held.
  pageHold: function(page) {
    this.beginExternalNavigation({ page });
  },

  // Whether that hold lasts: any other sequence over the list ends it, and so
  // does the list taking PTT's screens again. A list whose page failed
  // (failExternalNavigation) is still held: PTT may show the page's screens.
  pageHeld: function(page) {
    return !!page && this._heldPage === page && this.state === 'functionMode';
  },

  // The page left, with PTT on the list (standsOn): the list goes on with the
  // rows, place and selection it was left with, or with those of the layer a
  // Back shows of it.
  pageRelease: function() {
    // Quick Backs passed the page by: PTT presented the list for it already, and
    // presents it again for the reader.
    if (this.state === 'active') this.beginExternalNavigation();
    // The list stayed on screen while PTT was asked: the reader may have scrolled it.
    if (this._externalHeld?.pos) Object.assign(this._externalHeld.pos, this._anchorOnScreen());
    this._leavingPage = true;
    recordFor(this._core).releaseExternal({ landed: true, unchanged: true });
    this._leavingPage = false;
  },

  // Whether the settled screen (TermBuf.whenSettled) is PTT's list of `board`,
  // so a page over that list has no way to go before pageRelease. PTT in
  // search results does not stand on the full list (`selectMode` false): the
  // list would take the results for its rows. The full list under results
  // does, as after any Back to results PTT left: their search runs again.
  standsOn: function({ board, selectMode }) {
    const facts = this._collectFacts(null);
    return facts.kind === 'clean-list' && sameBoard(facts.boardName, board) &&
      (!!selectMode || listModeOf(facts) !== 'select');
  },

  // Whether PTT's page is too short to start this list from (first_page.js).
  // A user list that follows a user (#199) reads its rows its own way.
  _isShortPage: function(facts) {
    if (!facts || facts.kind !== 'clean-list' || facts.emptyList) return false;
    if (this._userListResync || this._userListReturn) return false;
    let firstNum = null;
    let rowCount = 0;
    for (let r = 3; r <= facts.rows - 2; ++r) {
      if (firstNum == null) firstNum = facts.nums[r];
      if (facts.nums[r] != null || (facts.rowTexts[r] || '').trim()) rowCount++;
    }
    const screenRows = listScreenRows({
      rows: this._termBuf.rows, headerRows: this.headerRows(), cards: !!this._core?.mobile, view: this._view
    });
    return isShortFirstPage({ firstNum, rowCount, screenRows });
  },

  // PTT's page `facts` is too short to start the list from: the page before it
  // is read first (first_page.js). The page the reader sees stays meanwhile:
  //   - this list, when it is the one shown (a refresh, a number jump): it
  //     stays in use, and any operation on it gives the wait up;
  //   - otherwise the page or the loading page shown before, held
  //     (awaitingPresentation).
  _readFirstPage: function(facts) {
    const board = facts.boardName;
    const same = this._renderMode !== 'native' && this._holdsList() &&
      sameBoard(board, this._boardName) && listModeOf(facts) === (this._selectMode ? 'select' : 'plain');
    if (same) {
      this.state = 'active';
      this._resumeInPlace(facts, { preserveSelection: true });
    } else {
      this.state = 'functionMode';
      this._cancelResumeProbe();
      this._breakChain();
      this._queue.flushPendingKind('prefetch');
      this._holdReason = 'first-page';
      if (this._renderMode === 'buffer') this._renderMode = 'frozen';
      if (this._renderMode === 'frozen') this._armFrozenWatchdog();
    }
    this._setLoading(true);
    const first = facts.nums.find((n, r) => r >= 3 && n != null);
    this._firstPage.read({
      page: { facts: facts, screen: this._view.copyListScreen() },
      answers: function(landed) {
        if (landed.kind !== 'clean-list' || !sameBoard(landed.boardName, board)) return false;
        const top = landed.nums.find((n, r) => r >= 3 && n != null);
        // A page of ★ rows only that has nothing before it is the whole list.
        return first == null ? top != null || pinnedRowsOnly(landed) : top < first;
      },
      holds: () => same
        ? this.state === 'active' && this._renderMode === 'buffer' && sameBoard(this._boardName, board)
        : this.waitsForFirstPage(),
      start: landing => this._startFromFirstPage(landing, same),
      joinLate: landed => this._joinPageBefore(landed),
      dropped: () => {
        this._setLoading(false);
        if (same) return;
        this._holdReason = 'passthrough';
        this._scheduleResumeProbe();
      }
    });
  },

  // Whether the reader waits for this list to show, its first page being read.
  // The wait gives way to what they do (startNow).
  waitsForFirstPage: function() {
    return this.state === 'functionMode' && this._holdReason === 'first-page';
  },

  // The reader acts while the list is not shown yet: it shows now, with the
  // rows read, for the action to run on. Returns whether it did. On a loading
  // page the actions are the page's own (open_owner.js, stack_handoff.js).
  startNow: function() {
    if (!this.waitsForFirstPage() || this._core.articleGestures?.entry?.waiting) return false;
    return this._firstPage.startNow();
  },

  // The list starts from its first page, `page`, and the page before it when
  // PTT answered with one. PTT's cursor row on the first page is selected; a
  // page of ★ rows only has none PTT kept, and the newest article is.
  _startFromFirstPage: function(landing, same) {
    const { page, before, silent } = landing;
    const now = silent ? this._collectFacts(null) : null;
    if (now && !(now.kind === 'clean-list' && sameBoard(now.boardName, page.facts.boardName))) {
      // PTT shows something else, which decides as any screen does.
      this._setLoading(false);
      if (!same) this._holdReason = null;
      this._dispatch(this._settleEvent(now, null), now);
      if (this.state === 'functionMode' && this._holdReason == null) {
        this._holdReason = 'passthrough';
        this._scheduleResumeProbe();
      }
      return;
    }
    // A board a Back left meanwhile (#450) says nothing over the page revealed.
    const left = !!this._core.articleGestures?.leavesOpen?.();
    let facts = page.facts;
    if (before && !hasNumberedEntryRow(facts))
      facts = Object.assign({}, before, hasNumberedEntryRow(before)
        ? { cursorRowNum: lastPageNum(before) } : { wholeList: true });
    // A refresh keeps the place the reader is at now.
    if (same && this._pendingViewport) {
      const place = this.readingPosition();
      if (place) this._setPendingViewport(Object.assign(place, { cursorNum: facts.cursorRowNum }));
    }
    this.state = 'active';
    this._fillTarget = readValuesWithDefault().easyReadingListPrefetchCount || 0;
    this._layerSearch = null;
    this._resumeBuffer(facts);
    this._firstRows = landing;
    this._runAction('rebuild', facts);
    this._firstRows = null;
    // Under a Back's handoff the reader sees the layer revealed, and the stack
    // speaks for it.
    if (silent && !left && !this._core.navigationStack?.handingOff && this._view.flashListHint)
      this._view.flashListHint(i18n('list_pageBeforeTimeout'), 4000, HINT_ERROR);
  },

  // The rows of the first page and of the page before it join the list being
  // rebuilt, and with them which ends of the list are known.
  _joinFirstPage: function({ page, before, silent }) {
    this._edgeDown = true; // a short page ends the list
    this._view.accumulateListLines(page.screen);
    if (silent) this._unanswered.stop(-1);
    this._joinsBefore = !!before;
    this._forceRedraw();
    this._joinsBefore = false;
    this._serverNum = null;
    if (before) this._noteRowsAbove(before);
  },

  // PTT's page `landed`, above the rows held, is read in: reading further up
  // goes on from it.
  _noteRowsAbove: function(landed) {
    this._fillPages++;
    this._serverNum = landed.cursorRowNum;
    if (landed.nums.indexOf(1) !== -1) this._edgeUp = true;
    if (landed.cursorRowNum != null) this._chainState = { dir: -1, lastLanded: landed.cursorRowNum };
  },

  // The page before came for a list the reader started without it (startNow).
  _joinPageBefore: function(landed) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    this._setLoading(false);
    if (landed) this._noteRowsAbove(landed);
    else this._unanswered.stop(-1);
    this._forceRedraw();
    this._maybeFill();
  },

  // The help menu was left without running an item (help_menu.noteScreen): the
  // frame that settled is PTT's list again, so it is measured now instead of
  // after the idle probe's wait. Anything else on screen stays with the probe.
  // listKept: the help sheet over this list was closed, so PTT saw only help
  // keys and its list is the one the reader still sees. The rows held are
  // kept (the board name the native excursion cleared comes back, so the
  // resume does not rebuild from PTT's single page): the reader's view is
  // still in them, and the reading record's restore that follows applies it
  // in the same frame. A rebuild would show PTT's page first and the view only
  // once the rows around it were fetched again.
  // The reader's selection stays where it was: PTT's cursor (still on another
  // row, #222) is only where the next command that needs it syncs from.
  resumeAfterHelp: function(listKept) {
    const board = this._helpBoard;
    const sel = this._helpSelection;
    const resyncs = this._userListResyncs;
    const who = listKept && this.isUserList() ? this.userListSelection() : null;
    this._userListReturn = who && who.id ? { id: who.id, num: who.num, at: Date.now() } : null;
    this._helpBoard = null;
    // Kept through the resume: a user list PTT draws from a new snapshot
    // follows the user selected here (userListSelection).
    this.resumeNow(listKept ? board : null);
    this._helpSelection = null;
    if (!listKept || !sel || this.state !== 'active' || this._renderMode !== 'buffer') return;
    // The selection follows its user instead of its number (noteUserListPage).
    if (this._userListResyncs !== resyncs) return;
    if (sel.num === this._selectedNum && sel.pinnedKey === this._selectedPinnedKey) return;
    this._selectedNum = sel.num;
    this._selectedPinnedKey = sel.pinnedKey;
    this._forceRedraw();
  },

  // The reader's selection, kept across a jump by code that finds nothing
  // (#253): PTT's cursor did not move, and the page the list takes back
  // adopts it, so the selection is put back where the reader had it.
  selectionOrigin: function() {
    return { board: this._boardName, num: this._selectedNum, pinnedKey: this._selectedPinnedKey };
  },

  restoreSelection: function(origin) {
    if (!origin || this.state !== 'active' || this._renderMode !== 'buffer') return;
    if (origin.board !== this._boardName && !sameBoard(origin.board, this._boardName)) return;
    if (origin.num === this._selectedNum && origin.pinnedKey === this._selectedPinnedKey) return;
    if (origin.num != null && (this._termBuf.listLineNums || []).indexOf(origin.num) === -1) return;
    this._selectedNum = origin.num;
    this._selectedPinnedKey = origin.pinnedKey;
    this._forceRedraw();
  },

  // A key the help menu sheet offers (help_menu.js, #222): whether this list
  // refuses it when typed. The search keys open the search sheet before the
  // list sees them (term_view.onKeyDown); the rest is the list's own table.
  wouldRefuse: function(k) {
    const ctrl = !!(k && k.ctrlKey);
    // The mailbox and the user list open no search sheet
    // (article_search.availableSearchKinds).
    const searches = !this.isMailList() && !this.isUserList();
    if (!ctrl && searches && searchKeyOpensSheet(k.key, OWNER_ARTICLE_LIST)) return false;
    const c = this._classifyKey({ key: k.key, ctrlKey: ctrl, altKey: false, metaKey: false, shiftKey: false });
    if (c.class === 'compose-post') return !(this._core && this._core.openCompose);
    return c.class === 'unsupported' || c.class === 'ignore';
  },

  // A held excursion over the list ended (the help menu, a board search from
  // the search sheet): the frame that settled is measured now. keptBoard: PTT
  // gave back the list the reader still sees, so its rows are kept (see
  // resumeAfterHelp); null rebuilds from PTT's page.
  resumeNow: function(keptBoard) {
    if (this.state !== 'functionMode' || this._holdReason !== 'passthrough') return;
    this._cancelResumeProbe();
    if (keptBoard != null) this._boardName = keptBoard;
    this._tryResumeProbe(true);
    // Not back on the list (PTT shows something else): the native excursion
    // rule holds again, and whatever brings the list back rebuilds it.
    if (this.state === 'functionMode') this._boardName = null;
  },

  // The list held is the mailbox (#196): its rows have mail.c#maildoent's
  // columns, the blacklist does not apply, and only the keys easy reading
  // presents for mail are taken.
  // While the help sheet is up the list is let go of; the board it was on is
  // kept for resumeAfterHelp.
  isMailList: function() {
    return (this._boardName ?? this._helpBoard) === MAIL_LIST_KEY;
  },

  // The mailbox list is presented and takes a command: a new mail starts
  // here (#230, compose_controller.mailTarget). Not while a mail is read over
  // it (suspended) or the help sheet holds it.
  mailboxPresented: function() {
    return this.state === 'active' && this._renderMode === 'buffer' && this._boardName === MAIL_LIST_KEY;
  },

  // The list held is a directory of a board's gem area (#325): its digest, or
  // a directory in it. Its rows have gem.c's item columns, its items open
  // read-only copies of posts, and none of the article list's entrances apply.
  isGemList: function() {
    return isGemListKey(this._boardName ?? this._helpBoard);
  },

  // A gem item is read over the gem directory held (#325): a read-only copy
  // of a post in gem.c's pager, where push, reply and the thread keys do
  // nothing.
  gemArticleShown: function() {
    return this.state === 'suspended' && this.isGemList();
  },

  // The key of the gem directory the gem item shown is read over
  // (gemArticleShown), or null: what noteGemRoute takes to keep the item
  // read there once PTT shows it again.
  gemItemKey: function() {
    return this.gemArticleShown() ? this._boardName ?? this._helpBoard : null;
  },

  // The list held is PTT's online user list (#199), either view: its rows have
  // talk.c's user columns, numbered from 1, and the blacklist does not apply.
  isUserList: function() {
    return isUserListKey(this._boardName ?? this._helpBoard);
  },

  // The held row the selection rests on (cells, as PTT painted it), or null:
  // nothing held or selected, a pinned row is selected, or the user-list
  // selection follows a user not found yet (_userListFollowedNum).
  selectedListRow: function() {
    if (this._selectedNum == null || this._userListFollowedNum() != null) return null;
    const idx = (this._termBuf.listLineNums || []).indexOf(this._selectedNum);
    return idx < 0 ? null : (this._termBuf.listLines || [])[idx] || null;
  },

  // The user list's view held: 'all' (【休閒聊天】), 'friends' (【好友列表】), or
  // null when the list held is not the user list.
  userListView: function() {
    const key = this._boardName ?? this._helpBoard;
    return key === USER_LIST_KEY ? 'all' : key === FRIEND_LIST_KEY ? 'friends' : null;
  },

  // A user-list key class (userListKeyClass) the list's common table has no
  // case for. true = handled. `e` is the key event, null for a function key.
  _userListKey: function(key, e) {
    if (!this.isUserList()) return false;
    const core = this._core;
    switch (key.class) {
      case 'query':
        queryUser(core, selectedUserId(core));
        return true;
      case 'query-input':
        promptUserQuery(core);
        return true;
      case 'view-toggle':
        this.toggleUserListView();
        return true;
      case 'leave':
        // `e` and `E` leave as `←` does: over the page under the list (the
        // dashboard) it is revealed at once (article_gestures.handleBack);
        // term_view has asked it for `←` already.
        return !!e && e.key !== 'ArrowLeft' && !!core.articleGestures?.handleBack?.(PLAIN_BACK_EVENT);
      default:
        return false;
    }
  },

  // The user list's friends/all toggle (#199): `f` / `F`, and the toolbar
  // entries that type `f`. Like an in-place key it is a frozen transaction:
  // the list stays on screen (no slide, no new page) while PTT redraws the
  // other view, and is rebuilt from the view PTT lands on, numbered from 1
  // again. The view is an account flag (UF_FRIEND): PTT shows it next time.
  // true = taken (sent, or the reader told why not).
  toggleUserListView: function() {
    if (!this.isUserList() || this._boardName == null) return false;
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint) this._view.flashListHint(this._busyText());
      return true;
    }
    if (this.state !== 'active' || this._renderMode !== 'buffer') return false;
    const from = this._boardName;
    const r = transitionListSession(this.state, { type: 'key', keyClass: 'transact' });
    this.state = r.next; // functionMode, render frozen
    this._freezeForTransaction();
    this._landingExplained = false;
    const self = this;
    const steps = [
      {
        keys: 'f',
        kind: 'user-view-toggle',
        // The other view's list (an empty friends view included): PTT
        // answers `f` with the whole list redrawn, its cursor on the first row.
        expect: function(snap, facts) {
          return facts.kind === 'clean-list' && isUserListKey(facts.boardName) && facts.boardName !== from;
        }
      }
    ];
    this._enqueuePassthroughStep(steps, 0, function(landed) {
      self._resumeFromLanding(landed);
    });
    return true;
  },

  // A title search in a gem directory (#325): gem.c's `/` asks
  // 「[搜尋]關鍵字:」 and moves the cursor to the next item whose title has the
  // words (a_searchtitle: forward from the item after the cursor, wrapping;
  // the cursor stays when none has). It filters nothing, so it is a frozen
  // transaction like an in-place key: the list stays and is rebuilt from
  // where PTT lands, its selection on the match. `cb.onDone(moved)` once the
  // list is back. true = taken (sent, or the reader told why not).
  gemTitleSearch: function(text, cb) {
    const c = cb || {};
    if (!this.isGemList() || this._boardName == null || !text) return false;
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint) this._view.flashListHint(this._busyText());
      return true;
    }
    if (this.state !== 'active' || this._renderMode !== 'buffer') return false;
    const from = this._boardName;
    const before = this._selectedNum;
    const r = transitionListSession(this.state, { type: 'key', keyClass: 'transact' });
    this.state = r.next; // functionMode, render frozen
    this._freezeForTransaction();
    this._landingExplained = false;
    const self = this;
    // The queue sends raw bytes: the keyword goes out in Big5 as the board's
    // own title search sends it, or PTT reads `?` and matches nothing.
    const steps = [
      {
        keys: '/' + ansiHalfColorConv(u2b(text)) + '\r',
        kind: 'gem-title-search',
        expect: function(snap, facts) {
          return facts.kind === 'clean-list' && facts.boardName === from;
        }
      }
    ];
    this._enqueuePassthroughStep(steps, 0, function(landed) {
      self._resumeFromLanding(landed);
      if (c.onDone) c.onDone(self._selectedNum !== before);
    });
    return true;
  },

  // The row at the top of the list painted now and how far it is scrolled out, or
  // null while no list is on screen.
  _anchorOnScreen: function() {
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop || (screen.hasListViewport && !screen.hasListViewport())) return null;
    const rowH = this._rowHeight();
    const seq = this._sequence();
    if (!(rowH > 0) || !seq.length) return null;
    const t = topPosFromScrollTop({ scrollTop: screen.getListScrollTop(), rowH: rowH });
    const abs = seq[Math.max(0, Math.min(t.pos, seq.length - 1))];
    const topNum = (this._termBuf.listLineNums || [])[abs];
    return { topNum: topNum, topPinnedKey: topNum == null ? this._pinnedKeyAt(abs) : null, scrollFrac: Math.max(0, t.frac || 0) };
  },

  // 閱讀紀錄（reading_record）的列表量測：使用者現在看到的視野。
  //   { kind:'list', board, mode, topNum, topPinnedKey, scrollFrac, cursorNum }
  // 視口在 DOM 上 ⇒ 從 scrollTop 現場換算（不改任何欄位；重繪前的錨可能落後於
  // 使用者剛捲的位置）；不在（文章期間、鏡像中）⇒ session 手上的錨。
  // 沒接管（idle）時回原生列表的身分（板＋游標），讓 deep link 的返回錨找得到板。
  readingPosition: function() {
    if (this.state === 'idle') return this._nativeListRecord();
    if (this._boardName == null) return null;
    const { topNum, topPinnedKey, scrollFrac: frac } =
      (this._renderMode === 'buffer' && this._anchorOnScreen()) ||
      { topNum: this._topNum, topPinnedKey: this._topPinnedKey, scrollFrac: Math.max(0, this._scrollFrac || 0) };
    return {
      kind: 'list',
      board: this._boardName,
      mode: this._selectMode ? 'select' : 'plain',
      topNum: topNum == null ? null : topNum,
      topPinnedKey: topPinnedKey == null ? null : topPinnedKey,
      scrollFrac: frac,
      cursorNum:
        this.state === 'suspended' && this._openedNum != null ? this._openedNum : this._selectedNum
    };
  },

  // The reading position a list refresh keeps (#279), with `cursorNum` the
  // row PTT's cursor will stand on when the refresh lands
  // (reading_record.landingCursorNum): the refresh parks it there
  // (_beginLandingTransaction's `parkNum`), so the landing verifies against
  // it. null unless the list is shown from the buffer: the caller then takes
  // the reading record's own measure, and PTT's cursor is synced to the
  // selection as before.
  refreshPosition: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    const pos = this.readingPosition();
    if (!pos) return null;
    return Object.assign({}, pos, { cursorNum: landingCursorNum(pos, this._bodyRows()) });
  },

  // Where a post or a new mail parks PTT's cursor before it starts (#366,
  // beginExternalNavigation's opts.park), as the reading position the list
  // returns to: the selection, or for a pinned selection (no number to jump
  // to) the row the list refresh parks on (landingCursorNum). null unless the
  // list is shown from the buffer.
  //
  // Its numbers are PTT's: the held list keeps the numbers it was loaded with
  // while PTT renumbers (#359), and the list returns rebuilt from PTT's page,
  // at PTT's numbers. So the jump goes to PTT's number of the reader's row as
  // the last page read in showed it, and the restore compares the landing
  // with that number.
  parkPosition: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    const pos = this.readingPosition();
    if (!pos) return null;
    const offset = this._view.listNumberOffset?.() || 0;
    const ptt = num => (num == null ? null : num - offset);
    const shown = Object.assign({}, pos, { topNum: ptt(pos.topNum), cursorNum: ptt(pos.cursorNum) });
    if (shown.cursorNum != null) return shown;
    return Object.assign(shown, { cursorNum: landingCursorNum(shown, this._bodyRows()) });
  },

  _nativeListRecord: function() {
    const buf = this._termBuf;
    if (!buf || !buf.getRowText || !buf.isUnicolor) return null;
    const facts = this._collectFacts(null);
    if (facts.kind !== 'clean-list' || facts.boardName == null) return null;
    return {
      kind: 'list',
      board: facts.boardName,
      mode: listModeOf(facts),
      topNum: null,
      topPinnedKey: null,
      scrollFrac: 0,
      cursorNum: facts.cursorRowNum,
      native: true
    };
  },

  // 閱讀紀錄要求還原（reading_record.restoreList）。原生交易做完、回好讀的那次
  // rebuild 會驗證（_adoptPendingViewport）並等錨進緩衝才套用；已經在好讀上而且
  // 是同一份清單時直接視為已驗證。原生列表（record.native）沒有視野可還原 ——
  // pttbbs 的 getkeep 本來就把游標留在原處。
  requestViewportRestore: function(record) {
    if (!this._setPendingViewport(record)) return;
    if (
      this.state === 'active' &&
      this._renderMode === 'buffer' &&
      (this._boardName === record.board || sameBoard(this._boardName, record.board))
    ) {
      this._pendingViewport.adopted = true;
      this._forceRedraw();
    }
  },

  // 放進待還原錨（未驗證）。回 false ＝這份紀錄沒有可還原的視野。
  _setPendingViewport: function(record) {
    if (!record || record.native) return false;
    if (record.topNum == null && record.topPinnedKey == null) return false;
    this._pendingViewport = {
      topNum: record.topNum,
      topPinnedKey: record.topPinnedKey,
      scrollFrac: record.scrollFrac || 0,
      boardName: record.board,
      mode: record.mode || null,
      cursorNum: record.cursorNum,
      matchBoardOnly: !!record.matchBoardOnly,
      at: Date.now()
    };
    this._diag('listSession.viewportRestore', {
      action: 'saved',
      topNum: record.topNum,
      cursorNum: record.cursorNum
    });
    return true;
  },

  // Read-only snapshot of "which article is open, as a list coordinate".
  // Non-null ⇔ the post on screen was opened by OUR serialized open from a
  // board's article list (_openedNum; native excursions / article→article keys
  // clear it) ⇒ aid_navigation uses it as the proof that currstat is READING
  // when a very long post's footer cannot say so. It is NOT a back anchor: the
  // number shifts on deletion and lives in its own space inside a `/` search
  // (nav_history.js header).
  // MUST be read BEFORE beginExternalNavigation() — _enterFunctionMode() drops
  // _openedNum on entry.
  currentAnchor: function() {
    if (this._openedNum == null) return null;
    return {
      board: boardNameFromKey(this._boardName),
      num: this._openedNum,
      subject: this._lastReadTitle
    };
  },

  // The post we opened is no longer the one on screen (article→article keys,
  // which never pass a list screen — relayed by aid_navigation.noteLeftPost).
  noteLeftPost: function() {
    this._openedNum = null;
  },

  // Keyboard, called from term_view.onKeyDown ONLY while renderMode is
  // buffer/frozen (native modes never route here — full passthrough).
  onKeyDown: function(e) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-key');
    // Browser/app-level clipboard combos stay with the handlers right after
    // this hook (term_view: Ctrl-C copy / Ctrl-A select-all / Ctrl-Shift-V
    // paste); Alt/Meta combos are browser shortcuts. Everything ELSE — Ctrl-P
    // 發文 included — falls through to the closed-interaction whitelist below
    // (v4 let all ctrl combos reach the server: an open key-leak).
    //
    // Shift-Insert (the paste shortcut this app tells users to use — i18n
    // alert_pasteShortcutText) MUST be in here too. It isn't a ctrl combo, so
    // it used to fall through to 'passthrough', whose e.preventDefault()
    // CANCELS THE BROWSER'S PASTE: no `paste` event on #t, App.onDOMPaste never
    // fires, and all PTT gets is the \x1b[2~ that keyEventToBytes made of the
    // Insert key. The list flipped to the native mirror with nothing pasted, so
    // the user had to paste a SECOND time (that one worked — by then
    // listRenderMode is 'native' and this hook isn't called at all). Bare
    // Insert stays a passthrough key: only the shifted form is a clipboard
    // action. The paste itself is handled in onPaste (App.onPasteDone routes it
    // back here), not by letting bytes leak straight onto the wire.
    // 判定收斂在 term_keyboard.isBrowserClipboardEvent（成員資格＝「真的有人接手
    // 這顆鍵」，**'x' 刻意不在裡面**，完整理由見該函式上方）。以前這組條件在這裡與
    // board_list_session 兩處手抄，與 Alt remap 當年同型的漂移風險。
    // 該述詞裡的 **`!e.altKey` 是合約的一部分，別拿掉**：Alt+C/A/V 要送 ^C/^A/^V
    // 給 PTT（Alt＝PTT 的 Ctrl，無例外），不是複製／全選／貼上 —— 那幾個維持
    // Ctrl 版（mac 是 ⌘）。拿掉它會讓 Alt 版被這道早退吃掉，靜默壞掉。
    const clipboard = isBrowserClipboardEvent(e);
    // Alt remap（Alt＝PTT 的 Ctrl，全 26 字母）是**本 app 自己造的送鍵入口**，不是
    // 瀏覽器快捷鍵 ⇒ 與 Ctrl 組合同級，必須走 passthrough 的 sync 腿。read.c:957 的
    // Ctrl('T') TagThread 就是對真游標那一列動作的。非字母的 Alt 組合（Alt+←、
    // Alt+數字）才是瀏覽器的，維持放行。
    // 判定一律走 term_keyboard.isAltRemapEvent —— 這組條件以前在這裡、
    // board_list_session、TermKeyboard._onKeyDown 三處手抄，註解還要求「必須對齊」，
    // 而漂移的症狀是啞巴鍵（這裡接手了、原生那邊卻不送）。
    const altRemap = isAltRemapEvent(e) ? altRemapCharCode(e) : null;
    if (clipboard || (e.altKey && altRemap === null) || e.metaKey) return;

    if (this.state === 'opening') {
      // Serialized open in flight: swallow everything (sub-second; the open
      // timeout self-heals a wedged one). Letting keys through would race the
      // jump/enter sequence — the exact v3 failure mode. Never silent: the
      // user gets a hint instead of dead keys (2026-07-10「按了沒反應」).
      e.preventDefault();
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      // A serialized transaction (sync leg / leave / jump) is in flight behind
      // the frozen snapshot: swallow user keys — letting them through would
      // race the serialized bytes (typeahead, protocol §2). A missed command
      // can hold this for up to its timeout (~3s), so never swallow silently.
      e.preventDefault();
      if (this._view.flashListHint)
        this._view.flashListHint(this._busyText());
      return;
    }
    if (this.state !== 'active') return;

    // Alt+letter is this app's alias for PTT's Ctrl+letter (so is the phone's
    // sticky Ctrl): it is classified and dispatched as that Ctrl key below, so
    // every Ctrl shortcut (Ctrl-Q, Ctrl-W…) has its alias with no code per key.
    // It is turned into the Ctrl key before _classifyKey, whose Ctrl rules come
    // before any plain-letter rule: Alt+J/K/N/P are never the navigation
    // synonyms j/k/n/p. keyEventToBytes returns null for altKey, which
    // _classifyKey would read as 'ignore', hence the conversion.
    const alias = ctrlAliasKey(e);
    const key = this._classifyKey(alias || e);
    if (alias && key.class === 'ignore') key.class = 'unsupported';
    if (key.class === 'ignore') {
      // Deliberately NOT preventDefault'd: F12 devtools / CapsLock's OS
      // behaviour belong to the browser, and the native keyboard path below
      // sends nothing for these keys anyway.
      return;
    }
    if (key.class === 'unsupported') {
      // A PTT command key easy reading has no presentation for: nothing is
      // sent and the reader is told (#159). The list never shows PTT's screen.
      e.preventDefault();
      this._refuseUnsupported('key');
      return;
    }
    e.preventDefault();
    if (this._refuseUnopenable(key.class)) return;

    if (key.class === 'aid-jump') {
      requestAidJump(this._core);
      return;
    }

    if (key.class === 'jump-digit') {
      // Digits collect LOCALLY (no server prompt round-trip): overlay input
      // pre-filled with the first digit; commit = one jump transaction.
      this._beginJumpCollect(key.digit);
      return;
    }

    if (key.class === 'help') {
      this._beginHelp();
      return;
    }

    if (key.class === 'compose-post') {
      // openCompose drives PTT itself and returns whether it took the key.
      const core = this._core;
      if (!(core && core.openCompose && core.openCompose('post'))) this._refuseUnsupported('key');
      return;
    }

    if (key.class === 'author-query') {
      queryAuthor(this._core);
      return;
    }

    if (key.class === 'post-info') {
      showListPostInfo(this._core);
      return;
    }

    if (key.class === 'board-info') {
      showBoardInfo(this._core, e.key);
      return;
    }

    if (key.class === 'poll-results') {
      this._core.pollResults?.start();
      return;
    }

    if (key.class === 'board-notes') {
      this._core.boardNotes?.start();
      return;
    }

    if (key.class === 'mark-read-choice') {
      // ask() says why itself when it opens nothing (busy, not a list).
      this._core.markAllRead?.ask();
      return;
    }

    if (key.class === 'whereami') {
      showWhereAmI(this._core, key.code);
      return;
    }

    if (key.class === 'native-inplace') {
      // A 類鍵：凍結交易（畫面凍住 → 送真鍵 → 採用真落點 → 直接回 buffer）。
      this._beginInplaceTransaction(key.bytes);
      return;
    }

    // The online user list's own keys (#199, userListKeyClass).
    if (this._userListKey(key, e)) return;

    const r = transitionListSession(this.state, { type: 'key', keyClass: key.class });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      const a = r.actions[i];
      // e.repeat＝OS 的自動重複（按住不放）⇒ 這次 reveal 不做動畫，見 _moveSelection。
      if (a === 'move-selection') this._moveSelection(key.op, { repeat: !!e.repeat });
      else if (a === 'begin-open') this._beginOpen();
      else if (a === 'begin-open-pinned') this._beginOpenPinned();
      else if (a === 'begin-leave') this._beginLeave();
      else this._runAction(a, null);
    }
  },

  // 線路出口的 fail-closed 守門（2026-09-19）。`term_view._send` / `_convSend`
  // ——全專案唯一的使用者 byte 出口——在送上線之前問這一支，回 true ＝我接手了，
  // 呼叫端**不可以**再送。
  //
  // 存在理由與推導見 `list_user_bytes.js` 檔頭：sync 腿從「每個按鍵分派點自己記得
  // 要跑」改成「byte 要上線時一律檢查」，於是漏接的鍵（本次的 Ctrl+X）與任何**未來
  // 新增的送字路徑**自動享有同步，不必再靠人去比對 docs §11.7 那張表。
  //
  // 這裡刻意**不看 bytes 的內容**：判準是「現在的畫面是不是好讀緩衝」，不是「這顆鍵
  // 會不會吃真游標」。內容判準正是前四次復發的來源（每次都得有人記得把新鍵加進表）。
  // 代價只是對「不吃游標的鍵」多跑一次跳號，而那一腿本來就有 `_serverNum` 快路徑。
  //
  // `opts.conv === true` ＝這一串是 `_convSend` 的 payload（Unicode 文字）：與 IME
  // 同一條路（`noteTextInput`）。正常情況走不到（`term_view.onTextInput` 已經先問過），
  // 冪等。
  adoptUserBytes: function(bytes, opts) {
    if (!bytes) return false;
    if (opts && opts.conv) {
      if (this._renderMode !== 'buffer' && this._renderMode !== 'frozen') return false;
      return this.noteTextInput(bytes);
    }
    const verdict = decideUserBytes({ renderMode: this._renderMode, state: this.state });
    if (verdict === PASS) return false;
    if (verdict === SWALLOW) {
      // 不變量 N7：吞鍵永不靜默。措辭與 onKeyDown 的兩道守門一致。
      if (this._view.flashListHint)
        this._view.flashListHint(
          this.state === 'opening'
            ? '好讀列表：開啟文章中，請稍候…'
            : '好讀列表：指令處理中，請稍候…'
        );
      return true;
    }
    // User bytes that reach the wire exit over the easy-reading list came from
    // no entrance easy reading presents: refuse them like an unsupported key.
    this._refuseUnsupported('key');
    return true;
  },

  // Tells the reader that easy reading does not support what they just did
  // (a PTT command key, pasted text, typed text). Nothing is sent: easy reading
  // keeps only the keys of the features it presents itself (#159), and a reader
  // who wants PTT's own keys turns easy reading off.
  // Easy reading keeps only the keys of the features it presents (#159);
  // shared with the board list (list_refusal.js).
  _refuseUnsupported: function(what) {
    refuseUnsupported(this._view, what);
  },

  // Help (`h`, the footer's help button, the mobile toolbar's help button):
  // PTT's help screen is asked for through the serialized sequence, and the
  // help menu sheet presents it. `h` goes out at once, without moving PTT's
  // cursor to the selected row first (#222): a command picked from the sheet
  // is typed on this list afterwards, and syncs the cursor itself if it needs it.
  _beginHelp: function() {
    // The native excursion asks PTT for the list anew (#125).
    this._spendLayer('nativePassthrough');
    this._helpBoard = this._boardName;
    this._helpSelection = { num: this._selectedNum, pinnedKey: this._selectedPinnedKey };
    // The list stays on screen under the sheet (help_menu.expect), and is
    // given the frame back when the sheet is over (resumeAfterHelp).
    this._core.helpMenu?.expect(this);
    this._beginPassthroughBytes('h', { kind: 'help', hint: null, noSync: true });
  },

  // A user query over the user list (#199, user_query.js): `steps` go out as
  // the help's `h` does, without moving PTT's cursor (`Q` names the user), and
  // the list is let go of for the native excursion while the query holds it on
  // screen; resumeAfterHelp gives it the frame back with its rows and selection.
  beginUserQuery: function(steps) {
    this._beginHeldSteps(steps, 'user-query');
  },

  // A page of PTT's own screen over this list (screen_page.LIST_UNDER: the
  // board entry screen's `b`, #292): its key shows the board's screen
  // whatever PTT's cursor row, so it goes out as the user query's `Q` does.
  beginScreenPage: function(steps) {
    this._beginHeldSteps(steps, steps[0].kind);
  },

  // Steps of a page held over this list that need no cursor (the user query,
  // the board entry screen): the list is let go of for the native excursion
  // and given the frame back with its rows and selection (resumeAfterHelp).
  _beginHeldSteps: function(steps, kind) {
    this._spendLayer('nativePassthrough');
    this._helpBoard = this._boardName;
    this._helpSelection = { num: this._selectedNum, pinnedKey: this._selectedPinnedKey };
    this._beginPassthroughBytes(steps, { kind: kind, hint: null, noSync: true });
  },

  // The board whose entry screen `b` shows (#292, board_notes.js), or null:
  // an article list's board, its search results included (PTT binds `b`
  // there); never the mailbox, the user list or the digest (#325: gem.c's
  // tables bind no `b`).
  boardNotesBoard: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    if (this._boardName == null || this.isMailList() || this.isUserList() || this.isGemList()) return null;
    return this._boardName;
  },

  // The board information (#288, board_info.js): `i` names the board, not a
  // row, so it goes out as the user query's keys do, without moving PTT's
  // cursor.
  beginBoardInfo: function(steps) {
    this._spendLayer('nativePassthrough');
    this._helpBoard = this._boardName;
    this._helpSelection = { num: this._selectedNum, pinnedKey: this._selectedPinnedKey };
    this._beginPassthroughBytes(steps, { kind: 'board-info', hint: null, noSync: true });
  },

  // Where the board is (#293, whereami.js): Ctrl-W names the board, not a
  // row, so it goes out as the board information's keys do.
  beginWhereAmI: function(steps) {
    this._spendLayer('nativePassthrough');
    this._helpBoard = this._boardName;
    this._helpSelection = { num: this._selectedNum, pinnedKey: this._selectedPinnedKey };
    this._beginPassthroughBytes(steps, { kind: 'whereami', hint: null, noSync: true });
  },

  // A query of the selected article's author (#254, user_query.queryAuthor):
  // as beginUserQuery, but Ctrl-Q acts on PTT's cursor row, so PTT's cursor
  // is moved to the selection first. When that fails nothing is sent:
  // `onSyncFail` runs and the list holds with the failure (_fail).
  // The move is never skipped: a background read in flight (a page of the
  // prefetch) still moves PTT's cursor after `_serverNum` was taught, and the
  // native excursion would send Ctrl-Q right behind it. The jump is queued
  // behind it instead, and its landing checks the row's author and title.
  beginAuthorQuery: function(steps, onSyncFail) {
    this._beginCursorQuery(steps, onSyncFail, 'author-query');
  },

  // The selected article's information (#261, post_info.js): `Q` acts on
  // PTT's cursor row as Ctrl-Q does, so it goes out as beginAuthorQuery's.
  beginPostInfo: function(steps, onSyncFail) {
    this._beginCursorQuery(steps, onSyncFail, 'post-info');
  },

  _beginCursorQuery: function(steps, onSyncFail, kind) {
    this._spendLayer('nativePassthrough');
    if (this._selectedNum != null) this._serverNum = null;
    this._helpBoard = this._boardName;
    this._helpSelection = { num: this._selectedNum, pinnedKey: this._selectedPinnedKey };
    const self = this;
    this._beginPassthroughBytes(steps, {
      kind: kind,
      hint: null,
      onSyncFail: function() {
        self._helpBoard = null;
        self._helpSelection = null;
        onSyncFail();
      }
    });
  },

  // Whether PTT shows the list the author query let go of again, as easy
  // reading presents it (user_query._listShown).
  showsHeldList: function() {
    const facts = this._collectFacts(null);
    return facts.kind === 'clean-list' && sameBoard(facts.boardName, this._helpBoard ?? this._boardName);
  },

  // The lists whose table has Ctrl-W / Ctrl-Y, PTT's 我在哪 (#293): a board's
  // article list or digest, not the mailbox or the online user list.
  _whereAmIList: function() {
    return !this.isUserList() && !this.isMailList();
  },

  // The lists whose article rows have an author for Ctrl-Q: an article list,
  // not the mailbox (#196) or the online user list (#199).
  _authorQueryList: function() {
    return !this.isUserList() && !this.isMailList();
  },

  // The article at `abs` (a listLines index) as an author-query target
  // ({ num, pinnedKey, author }), or null when it has no author PTT's cursor
  // can be moved to.
  _authorQueryTarget: function(abs) {
    const lines = this._termBuf.listLines || [];
    const author = abs != null && lines[abs] ? parseListAuthor(rowToText(lines[abs])) : null;
    if (!author) return null;
    const at = this._cursorTargetAt(abs);
    return at && { num: at.num, pinnedKey: at.pinnedKey, author: author };
  },

  // The listLines row `abs` as a place PTT's cursor can be moved to
  // ({ num, pinnedKey }), or null.
  _cursorTargetAt: function(abs) {
    if (abs == null || abs < 0) return null;
    const lines = this._termBuf.listLines || [];
    if (!lines[abs]) return null;
    const num = (this._termBuf.listLineNums || [])[abs];
    if (num != null) return { num: num, pinnedKey: null };
    const pinnedKey = this._pinnedKeyAt(abs);
    if (pinnedKey == null) return null;
    return { num: null, pinnedKey: pinnedKey };
  },

  // The article at `abs` as a target of `Q` (#261): { num, pinnedKey, title },
  // the title telling the article apart when the list has changed since; or
  // null. Any article row has information, an author or not (a deleted one).
  _postInfoTarget: function(abs) {
    if (!this._authorQueryList()) return null;
    const at = this._cursorTargetAt(abs);
    if (!at) return null;
    const title = parseListTitleRaw(rowToText(this._termBuf.listLines[abs]));
    return { num: at.num, pinnedKey: at.pinnedKey, title: title };
  },

  // The selected article as a target of `Q`, or null.
  selectedPostInfoTarget: function() {
    return this._postInfoTarget(this._resolveSelectedIndex());
  },

  // 文章資訊 in the context menu (#261): the article on render row
  // `renderRow`, or null (the entry is hidden). Pure query, as
  // authorQueryTargetAtRow.
  postInfoTargetAtRow: function(renderRow) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    const idx = renderRow - this.headerRows();
    if (idx < 0) return null;
    const view = this.getListView();
    if (!view || idx >= view.seq.length) return null;
    return this._postInfoTarget(view.seq[idx]);
  },

  // Select the article of a post-info target (the context menu's row).
  // Returns whether it is still listed.
  selectPostInfoTarget: function(target) {
    if (!target) return false;
    const nums = this._termBuf.listLineNums || [];
    const abs = target.num != null ? nums.indexOf(target.num) : this._pinnedIndexOf(target.pinnedKey);
    const now = this._postInfoTarget(abs);
    if (!now || now.title !== target.title) return false;
    if (this._selectedNum === now.num && this._selectedPinnedKey === now.pinnedKey) return true;
    this._selectedNum = now.num;
    this._selectedPinnedKey = now.pinnedKey;
    this._forceRedraw();
    return true;
  },

  // The author of the selected article, for Ctrl-Q, or null.
  selectedAuthorTarget: function() {
    if (!this._authorQueryList()) return null;
    return this._authorQueryTarget(this._resolveSelectedIndex());
  },

  // 查詢作者 in the context menu (#254): the article on render row
  // `renderRow`, or null (the entry is hidden). Pure query, as
  // markReadTargetAtRow.
  authorQueryTargetAtRow: function(renderRow) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    if (!this._authorQueryList()) return null;
    const idx = renderRow - this.headerRows();
    if (idx < 0) return null;
    const view = this.getListView();
    if (!view || idx >= view.seq.length) return null;
    return this._authorQueryTarget(view.seq[idx]);
  },

  // Select the article of an author-query target (the context menu's row).
  // Returns whether it is still listed.
  selectAuthorQueryTarget: function(target) {
    if (!target) return false;
    const nums = this._termBuf.listLineNums || [];
    const abs = target.num != null ? nums.indexOf(target.num) : this._pinnedIndexOf(target.pinnedKey);
    const now = this._authorQueryTarget(abs);
    if (!now || now.author !== target.author) return false;
    if (this._selectedNum === now.num && this._selectedPinnedKey === now.pinnedKey) return true;
    this._selectedNum = now.num;
    this._selectedPinnedKey = now.pinnedKey;
    this._forceRedraw();
    return true;
  },

  // One more step of a held page's sequence (the user query's space over PTT's
  // alert or its 請按任意鍵繼續, the board entry screen's way back, #292),
  // while the list is still let go of. Returns whether it went out.
  continueUserQuery: function(step) {
    if (this.state !== 'functionMode' || this._helpBoard == null) return false;
    this._enqueuePassthroughStep([step], 0);
    return true;
  },

  // The serialized sequence behind PttChrome's own list operations (search,
  // mark read, refresh, help): no other user key reaches it (#159).
  //
  // opts.kind / opts.hint 只換佇列命令的診斷名稱與提示措辭；**序列本身**
  //（state transition → cursor sync 腿 → _enterFunctionMode → queue.enqueue）
  // 是不變量 12 的承重部分，三個入口一律共用這一份，勿再各自複製一遍。
  // opts.resumeOnLanding（只對多步序列）＝改走凍結交易、最後一步落地即回好讀，
  // 見 _beginLandingTransaction；只給「最後一步從 prompt 送出（或 expect 能自證
  // 游標）、回應是列表」的序列用（落點指紋的前提，見該函式）。
  _beginPassthroughBytes: function(bytes, opts) {
    const kind = (opts && opts.kind) || 'native-key';
    // hint === null ＝刻意不在切換當下閃提示（多步序列由最後一步自己說「做了
    // 什麼」）。欄位缺席才吃預設值。
    const hint =
      opts && 'hint' in opts
        ? opts.hint
        : '已切至原生操作' + NATIVE_RESUME_HINT;
    // bytes 是字串 ＝ 一步；是陣列 ＝ 多步序列（每步 {keys, kind, expect,
    // onDone, onFail}）。**第 n+1 步只在第 n 步的 onDone 裡 enqueue**，所以前一步
    // 的 expect 沒滿足時後面的鍵絕不會出去 —— 那不是保險，是必要條件：'v' 沒進
    // prompt 時 'w' 會落回列表按鍵 b_call_in（對該列作者送呼叫器，有副作用），
    // '\r' 則會開文（docs/pttbbs-screen-protocol.md §11.5）。
    const steps = Array.isArray(bytes) ? bytes : [{ keys: bytes, kind: kind }];
    if (opts && opts.resumeOnLanding && Array.isArray(bytes) && this._autoResumeEnabled())
      return this._beginLandingTransaction(steps, opts.parkCursor);
    const r = transitionListSession(this.state, { type: 'key', keyClass: 'passthrough' });
    this.state = r.next; // functionMode: absorbs settles / swallows keys meanwhile
    const self = this;
    const finish = function() {
      self._enterFunctionMode(); // native excursion: flush + drop cache (inv. 15)
      // The key goes through the QUEUE, not raw conn.send: the sync leg's own
      // settle can be a clean-list (busy board full repaint) and the reducer
      // runs right after queue.onSettle — with nothing in flight it would
      // resume to the buffer immediately and the key's response would land in
      // `active` (state churn; live soak). An in-flight 'native-key' keeps the
      // absorption rule (functionMode + clean-list + inFlight → stay) until
      // the key's OWN response settles; a dead key just times out and we stay
      // in the native mirror (same picture, no harm).
      self._enqueuePassthroughStep(steps, 0);
      if (hint && self._view.flashListHint) self._view.flashListHint(hint, 4000);
    };
    // opts.noSync: the key does not act on the cursor row (help, #222). The
    // native excursion flushes the queue, so the key is not stuck behind an
    // in-flight prefetch either.
    if (opts && opts.noSync) return finish();
    // opts.onSyncFail(reason): the caller is told when the sync fails (and
    // nothing is sent), before the list holds with the failure.
    // opts.anyRow: the keys act on no row, so a row that moved does not stop them.
    const syncFail = opts && opts.onSyncFail;
    if (this._selectedNum != null && !this._cursorOnSelection()) {
      this._freezeForTransaction();
      // A sync that fails sends nothing: the key would act on another row (#158).
      this._enqueueCursorSyncJump('native-sync-jump', finish, function(reason) {
        if (syncFail) syncFail(reason);
        self._fail('游標同步逾時');
      }, opts && opts.anyRow ? finish : syncFail ? function() {
        syncFail();
        // A gem row's message names the gem area, as the sync's own (#325).
        self._fail('列表已變動，游標對不上選取的文章', self.isGemList() ? { message: GEM_ROW_MOVED_HINT + RETRY_HINT } : undefined);
      } : undefined);
      return;
    }
    if (this._selectedNum == null && this._canPinnedCursorSync()) {
      this._freezeForTransaction();
      // onFail **不送鍵**（與上面編號腿相反）：置底序列是多腿逐格走，失敗時真游標
      // 可能停在任一中間列 ⇒ Ctrl-D／Ctrl-X 這類破壞性鍵會落在錯列且無法收回。
      // 等同編號腿 checkCursorAnchor === 'moved' 的處理：明示失敗、不代送。
      this._enqueuePinnedCursorSync('native-pinned', finish, function(reason) {
        if (syncFail) syncFail(reason);
        self._fail('游標無法對到置底列');
      });
      return;
    }
    finish();
  },

  // 多步序列的凍結版（opts.resumeOnLanding，好讀開著才走）：
  // 形狀照抄 _beginInplaceTransaction —— 畫面逐像素凍住 → （必要時）同步真游標 →
  // 逐步送真鍵 → 最後一步落地那一幀就是結論，**全程不切原生鏡像**。
  //
  // 為什麼可以不等靜置探針（RESUME_QUIET_MS）：探針等的是「使用者做完了沒」與「一個
  // 回應 settle 兩次」。前者這裡不存在（序列自己知道最後一步是哪一步）；後者靠落點
  // 指紋擋：會 opt in 的序列最後一步都是從 prompt 送出（getdata／CompleteBoard／跳號
  // 的「跳至第幾項」，游標停在 prompt 那一列的行中），所以只要落地幀通過 clean-list
  // （游標在編號列行首，N9），游標就一定是 server 重畫完才 park 過來的，不會是舊位置。
  // 不是從 prompt 送出的步驟，expect 本身要能自證游標（End 的 endLanded：游標＝最後
  // 一列非空列，舊位置能過就代表跟真落點同一列）；做不到的（PgUp）標
  // `trustLanding: false`，它若是最後一步就照舊交給探針。指紋不過（vmsg 錯誤、半繪）
  // ⇒ 照舊停在原生鏡像，由靜置探針接手 —— 退路就是原本的行為。
  //
  // 右鍵「前已讀後未讀」三道命令 218ms 就做完，
  // 之後卻是「切原生 → 空等探針 250ms → 切回來」，使用者看到畫面翻面兩次。
  //
  // `parkNum` (the list refresh, #279): the row PTT's cursor is to stand on
  // before the steps, in place of the selection. A sequence that keeps PTT's
  // cursor lands on PTT's page around it, and scrolling never moved it, so
  // the selection can be far from what the reader sees. The landing adopts
  // PTT's cursor as the selection, as every landing does (_seedAnchors): the
  // selection is then that row, the first one the reader sees (owner's
  // decision). No jump when PTT's cursor is known to be there already.
  _beginLandingTransaction: function(steps, parkNum) {
    const r = transitionListSession(this.state, { type: 'key', keyClass: 'transact' });
    this.state = r.next; // functionMode（吸收在途 settle／吞鍵），render 是 frozen
    this._freezeForTransaction();
    this._landingExplained = false;
    const self = this;
    const send = function() {
      self._enqueuePassthroughStep(steps, 0, function(landed) {
        self._resumeFromLanding(landed);
      });
    };
    // 同步腿失敗時**不送**序列（與一般 passthrough 的「照送」相反）：「前已讀後未讀」
    // 是對真游標所在那篇動作的，游標沒對上就送 v → w⏎ 等於拿錯的文章當界線。
    // 第一步的 onFail 一定要叫：它負責收閱讀紀錄書籤與在途旗標，漏叫就是永久卡住。
    // 它自己多半會標失敗（帶自己的措辭）；沒有的話這裡補標失敗，同步驟失敗的包裝。
    // 'timeout' (PTT silent) is handed on as it is: nobody knows what PTT shows.
    const abort = function(reason) {
      if (steps[0].onFail) steps[0].onFail(reason === 'timeout' ? reason : 'sync');
      if (self.state === 'functionMode' && self._renderMode === 'frozen')
        self._fail('游標同步逾時');
    };
    if (parkNum != null && parkNum !== this._selectedNum) {
      if (this._serverNum === parkNum && this._queue.idle) return send();
      // No identity check: nothing acts on that row, and a list that changed
      // under it is what the refresh is for.
      this._enqueueCursorJump(parkNum, null, 'native-park-jump', send, abort);
      return;
    }
    if (this._selectedNum != null && !this._cursorOnSelection()) {
      this._enqueueCursorSyncJump('native-sync-jump', send, abort);
      return;
    }
    if (this._selectedNum == null && this._canPinnedCursorSync()) {
      this._enqueuePinnedCursorSync('native-pinned', send, abort);
      return;
    }
    send();
  },

  // 凍結序列最後一步落地。條件與靜置探針（reducer 的 resume-probe 分支）逐條相同，
  // 只差不必等靜置：合格 ⇒ resume-buffer + rebuild（已讀標記全變，累積 buffer 過時；
  // rebuild 前先驗證閱讀紀錄留下的待還原錨，同 _runAction('rebuild')）。
  // A landing the step could not prove (a refusal box, an unexpected screen, a
  // frame that cannot vouch for the cursor) keeps the page frozen and is judged
  // once PTT is quiet (_holdLanding, #206): the native list is never shown.
  _resumeFromLanding: function(landed) {
    // 落地前已經被別人接走（step 的 onDone 自己降級、cleanup、pref-off）⇒ 不碰。
    if (this.state !== 'functionMode' || this._renderMode !== 'frozen') return;
    if (this._isShortPage(landed) && this._engageEligible()) return this._readFirstPage(landed);
    if (landsOnList(landed) && this._engageEligible()) {
      this.state = 'active';
      this._resumeBuffer(landed);
      this._runAction('rebuild', landed);
      return;
    }
    if (!this._autoResumeEnabled()) return this._enterFunctionMode();
    this._holdLanding();
  },

  // An unproven landing (#206). The page stays frozen under the 'landing' hold
  // (no settle or idle probe resumes it: one response can settle twice, and its
  // first frame may carry the old cursor) and the screen is judged once PTT has
  // been quiet for RESUME_QUIET_MS, as the idle probe judges it:
  //   - a list resumes and rebuilds from it, as a proven landing does;
  //   - a box PTT waits on (a vmsg refusal, a pause, an input field left open,
  //     screen_dismiss.resolveDismiss) is dismissed once, which brings PTT back
  //     to its list, and the screen is judged again. PTT's words are told to
  //     the reader at error level whatever comes next;
  //   - anything else fails (_fail): the page stays with a message, PTT's
  //     screen is no longer trusted, and pull-to-refresh retries from it.
  // The frozen backstop still runs: a screen that never goes quiet fails too.
  _holdLanding: function() {
    this._holdReason = 'landing';
    this._landingHold = { message: null, dismissed: false };
    this._cancelResumeProbe();
    this._scheduleLandingJudge();
  },

  // Whether `facts` shows the list the buffer holds: its board and numbering
  // space, with PTT's selection on a row the buffer has, or its page of ★ rows
  // only (#481).
  _showsSameList: function(facts) {
    return sameBoard(facts.boardName, this._boardName) &&
      listModeOf(facts) === (this._selectMode ? 'select' : 'plain') &&
      (facts.cursorRowNum != null
        ? (this._termBuf.listLineNums || []).indexOf(facts.cursorRowNum) !== -1
        : pinnedRowsOnly(facts) && this._holdsList());
  },

  // Whether the rows held can be shown as the list: a numbered row, which the
  // reading at both ends starts from, or a list known whole (a board of ★ rows
  // only). ★ rows alone are not: a run that passed through the board can have
  // left them (a link to a ★ article).
  _holdsList: function() {
    return bufferEdgeNum(this._termBuf.listLineNums, 1) != null ||
      (this._edgeUp && this._edgeDown && (this._termBuf.listLines || []).length > 0);
  },

  _scheduleLandingJudge: function() {
    if (this._landingTimer) clearTimeout(this._landingTimer);
    const self = this;
    const waited = performance.now() - this._lastServerActivityAt;
    this._landingTimer = setTimeout(function() {
      self._landingTimer = null;
      self._judgeLanding();
    }, waited < RESUME_QUIET_MS ? RESUME_QUIET_MS - waited : 0);
  },

  _judgeLanding: function() {
    const hold = this._landingHold;
    if (!hold || this.state !== 'functionMode' || this._holdReason !== 'landing' || this._renderMode !== 'frozen') {
      this._landingHold = null;
      return;
    }
    if (performance.now() - this._lastServerActivityAt < RESUME_QUIET_MS || this._queue.inFlightKind)
      return this._scheduleLandingJudge();
    const now = this._collectFacts(null);
    const pinnedOnly = pinnedRowsOnly(now);
    if ((landsOnList(now) || pinnedOnly) && this._engageEligible()) {
      this._landingHold = null;
      this.state = 'active';
      if (hold.dismissed && this._showsSameList(now)) {
        // PTT took its box away from the page it showed before, as after a
        // search that found nothing: the list stays where the reader left it,
        // with no reading position to restore. PTT's cursor is wherever the
        // last key left it, often the newest row while the reader scrolled
        // up: neither the selection nor the scroll follows it.
        this._dropPendingViewport('same-list');
        this._resumeInPlace(now, { preserveSelection: true });
      } else if (this._isShortPage(now)) this._readFirstPage(now);
      else {
        this._resumeBuffer(now);
        this._runAction('rebuild', now);
      }
      // An operation that explained the refusal itself keeps its own words.
      if (hold.message && !this._landingExplained && this._view.flashListHint)
        this._view.flashListHint(hold.message, 4000, HINT_ERROR);
      return;
    }
    const last = now.rowTexts[now.rows - 1] || '';
    const box = hold.dismissed
      ? null
      : resolveDismiss({ lastRowText: last, cursorOnInputField: !!this._termBuf.isCursorOnInputField?.() });
    if (!box) {
      this._landingHold = null;
      this._fail(LANDING_UNRECOGNISED, hold.message ? { message: hold.message + RETRY_HINT } : undefined);
      return;
    }
    hold.dismissed = true;
    if (box.kind === 'anyKey') hold.message = landingBoxText(last);
    const self = this;
    this._enqueue({
      keys: box.bytes,
      kind: 'landing-dismiss',
      fullRepaint: true,
      expect: function() {
        return true;
      },
      onDone: function() {
        self._scheduleLandingJudge();
      },
      onFail: function() {
        if (self._landingHold !== hold) return;
        self._landingHold = null;
        self._fail('操作逾時', hold.message ? { message: hold.message + RETRY_HINT } : undefined);
      }
    });
  },

  // 送出 passthrough 序列的第 i 步，並在它落地後才排下一步（單步序列＝原本的
  // 行為，一字未改：expect 恆真、無 onDone/onFail）。
  // onLanding（凍結序列專用）：最後一步 onDone 之後收到那一步 expect 判定的那一幀
  // （step.trustLanding === false ＝那一幀不能自證游標，給 null ⇒ 退回探針）；
  // 任一步失敗而畫面仍凍著 ⇒ 切原生鏡像（失敗必須看得見）。
  // A step's keys may be computed when it is reached, skip it or stop the
  // sequence (serialized_step.js). `carried` is the landing of the last step
  // sent, which a skipped last step hands on.
  _enqueuePassthroughStep: function(steps, i, onLanding, carried = null) {
    const self = this;
    const step = steps[i];
    let landed = null;
    const next = function(landing) {
      if (i + 1 < steps.length) self._enqueuePassthroughStep(steps, i + 1, onLanding, landing);
      else if (onLanding) onLanding(landing);
    };
    const fail = function(reason, facts, hint) {
      if (step.onFail) step.onFail(reason, facts);
      if (onLanding && self.state === 'functionMode' && self._renderMode === 'frozen') self._fail(hint || '操作逾時');
    };
    const reached = reachStep(step);
    if (reached.skip) {
      if (step.onDone) step.onDone(null);
      return next(carried);
    }
    if (reached.stop) return fail(reached.stop.reason, null, reached.stop.hint);
    const expect =
      step.expect ||
      function() {
        return true; // any settle is the response
      };
    this._enqueue({
      keys: reached.keys,
      kind: step.kind || 'native-key',
      // 尾附 \f：PTT 完全忽略某個鍵時（無權限、MODE_SELECT 下的 Ctrl-D…）是
      // **零 byte 零 settle**，命令只能等到 PTT 沉默 SILENCE_MS 才 timeout
      // ⇒ 使用者要盯著原生畫面發呆幾秒，自動回復也無從觸發。\f 保證必有一幀
      // （協定 §6：igetch 全域攔截，getdata/vgets/pmore/編輯器一律吃這條）。
      fullRepaint: 'fullRepaint' in step ? step.fullRepaint : true,
      expect: onLanding
        ? function(snap, facts) {
            const ok = expect(snap, facts);
            if (ok) landed = step.trustLanding === false ? null : facts;
            return ok;
          }
        : expect,
      // 凍結後盾從每一步送出時重新數起。
      onSend: onLanding
        ? function() {
            if (self._renderMode === 'frozen') self._armFrozenWatchdog();
          }
        : undefined,
      onDone: function(result) {
        const stop = stepStop(result);
        if (stop) return fail(stop.reason, null, stop.hint);
        if (step.onDone) step.onDone(result);
        next(landed);
      },
      onFail: onLanding ? fail : step.onFail,
      // opt-in（command_queue cmd.onFlushed）：握著輸入閘門的呼叫端（搜尋彈窗的
      // searchInFlight）要在被 flush 時解除。
      onFlushed: step.onFlushed
    });
  },

  // 滑鼠點畫面上的功能鍵按鈕（`[←]回上層` / `[→]閱讀` / `[c]新文章` …），由
  // App.onFunctionKey 轉進來。回 true ＝我接手了（呼叫端不可以再送一次）。
  //
  // **為什麼不能直送 byte**：v5 的封閉互動合約是「白名單以外的鍵＝一鍵切原生，
  // 永不靜默」（見 _classifyKey / docs/easy-reading-list.md）。滑鼠點功能鍵語意上
  // 完全等同按下那個鍵，必須走同一條路，否則 byte 會落在使用者看不見的畫面上、
  // 又繞過 CommandQueue。
  onFunctionKey: function(bytes) {
    if (this._renderMode === 'native') return false; // 沒接管，交給一般路徑
    if (this.state === 'opening') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return true;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint)
        this._view.flashListHint(this._busyText());
      return true;
    }
    if (this.state !== 'active') return false;
    if (!bytes) return true;

    const cls = this._classifyBytes(bytes);
    if (cls.class === 'unsupported') {
      this._refuseUnsupported('key');
      return true;
    }
    if (cls.class === 'help') {
      this._beginHelp();
      return true;
    }
    if (this._refuseUnopenable(cls.class)) return true;
    if (this._userListKey(cls, null)) return true;
    const r = transitionListSession(this.state, { type: 'key', keyClass: cls.class });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      const a = r.actions[i];
      if (a === 'move-selection') this._moveSelection(cls.op);
      else if (a === 'begin-open') this._beginOpen();
      else if (a === 'begin-open-pinned') this._beginOpenPinned();
      else if (a === 'begin-leave') this._beginLeave();
      else this._runAction(a, null);
    }
    return true;
  },

  // 滑鼠的左側退出帶（cols 0-6）→ 與按 ← 完全同一條路。
  // **絕不直送 byte**：_beginLeave 會先 getkeep 把 server 的真游標同步回來再送鍵。
  onMouseExitClick: function() {
    return this.onFunctionKey(LEFT_ARROW);
  },

  // byte 序列 → 白名單類別。**刻意獨立於 _classifyKey，不要合併**：
  // 後者認 `q` / `e` / `j` / `k` / `n` / `p` 這些**字元**為導覽鍵，因為那是使用者
  // 按下的按鍵；而 byte 層看到的 'q' 就只是 'q'（例如貼上、或功能鍵標示的字面
  // 按鍵）。合併會把「按鍵」與「送位元組」兩種語意攪在一起。
  //
  // 這裡只認**明確的方向鍵／翻頁鍵序列**，其餘一律 passthrough（切原生＋送出），
  // 方向安全：passthrough 永遠會把鍵送到 PTT，只是畫面切回原生。
  _classifyBytes: function(bytes) {
    // The online user list (#199): → and Enter query the selected user, and
    // only `h` is help (`H` is the sysop's hide there).
    if (this.isUserList()) {
      if (bytes === '\x1b[C' || bytes === '\r') return { class: 'query' };
      if (bytes === 'H') return { class: 'unsupported' };
    }
    switch (bytes) {
      case '\x1b[A': return { class: 'nav', op: 'up' };
      case '\x1b[B': return { class: 'nav', op: 'down' };
      case '\x1b[5~': return { class: 'nav', op: 'pgup' };
      case '\x1b[6~': return { class: 'nav', op: 'pgdn' };
      case '\x1b[1~': return { class: 'nav', op: 'home' };
      case '\x1b[4~': return { class: 'nav', op: 'end' };
      case '\x1b[C':
      case '\r':
        return { class: this._selectedNum == null ? 'open-pinned' : 'open' };
      case LEFT_ARROW: return { class: 'leave' };
      case 'h':
      case 'H':
        return { class: 'help' };
      default: return { class: 'unsupported' };
    }
  },

  // Text aimed at the list (paste, IME): easy reading presents no place to
  // type it into, so it is refused (#159). true = taken over, the caller must
  // not send it.
  _refuseText: function(what) {
    // Not engaged (native mirror, article, menu): the ordinary send path owns
    // the text.
    if (this._renderMode !== 'buffer' && this._renderMode !== 'frozen') return false;
    if (this.state === 'opening') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return true;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint)
        this._view.flashListHint(this._busyText());
      return true;
    }
    if (this.state !== 'active') return false;
    this._refuseUnsupported(what);
    return true;
  },

  // Paste (Shift-Insert / context menu / middle click), routed here from
  // App.onPasteDone. true = taken over: the caller must not send the text.
  // A pasted article code is a jump (#253, aid_jump.js), and so is a pasted
  // ptt.cc article link, as over an easy-reading article (#281); other text is
  // refused.
  onPaste: function(text) {
    if (this._renderMode === 'buffer' && this.state === 'active' && parseArticlePaste(text))
      return startAidJump(this._core, text) || true;
    return this._refuseText('paste');
  },

  // The board an article-code jump from this list searches (#253): the full
  // list of a board the list shows, ready to take a command. null otherwise
  // (the mailbox has no codes, a search's result set is another number space,
  // and a list that is busy or held takes no command).
  aidJumpBoard: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    // A gem directory (#325) is no board's list: gem.c's table has no `#`.
    if (this._boardName == null || this.isMailList() || this.isGemList() || this._selectMode) return null;
    return this._boardName;
  },

  // Text committed by an input method over the list (compositionend →
  // term_view.onTextInput). It is not a key: the IME's keydown never reaches
  // onKeyDown. true = taken over. One typed ASCII character never comes here:
  // term_view.onTextInput hands it to onKeyDown as the key it is.
  noteTextInput: function() {
    return this._refuseText('text');
  },

  // Whether PTT's cursor is known to be on the selected article, so a key
  // that acts on the cursor row can go out without moving it there first.
  // `_serverNum` is where the last landing left PTT's cursor; a command still
  // on the wire (a background read's number jump or page key) moves it again
  // before a key sent now arrives, so the cursor is known only while the
  // queue is idle. Otherwise the caller's number jump queues behind that
  // command and moves the cursor back.
  _cursorOnSelection: function() {
    return this._selectedNum != null && this._selectedNum === this._serverNum && this._queue.idle;
  },

  // How the page PTT paints now reads rows in for the reader past the rows
  // loaded (term_view's held list, held_list.js): -1 above and 1 below (a page
  // fill), 0 a jump away (End, Home, a number), or null: any other page adds
  // no row to the list shown (#359).
  readsListRows: function() {
    if (this._joinsBefore) return -1;
    const kind = this._queue.inFlightKind;
    if (kind === FIRST_PAGE_KIND) return this._firstPage.joinsLate ? -1 : null;
    if (kind === 'prefetch-up' || kind === 'prefetch-anchor-up') return -1;
    if (kind === 'prefetch-down' || kind === 'prefetch-anchor-down') return 1;
    if (kind === 'jump-end' || kind === 'jump-home' || kind === 'jump-number' || kind === 'prefetch-follow') return 0;
    return null;
  },

  // The command whose answer PTT paints now, or null: the held list keeps
  // the rows one answer read in when the next answer starts.
  listAnswer: function() {
    return this._joinsBefore ? FIRST_PAGE_KIND : this._queue.inFlight || null;
  },

  // A sync jump that continues with `next` however it lands.
  _enqueueCursorSyncJumpThen: function(kind, next) {
    this._enqueueCursorSyncJump(kind, next, next, next);
  },

  // Shared sync-jump leg: park the server's REAL cursor on the local selection
  // before a command that acts FROM the cursor ([ ] = / v mark / ← leave —
  // pttbbs remembers the board position via the real cursor, getkeep). Expect
  // = jump-landing park fingerprint (protocol §4 ✚, same as open-jump). NOT
  // clean-list: the post-jump bottom row stays empty even through a \f redraw
  // (redrawwin repaints the server's CURRENT virtual screen — protocol §6 M1
  // correction). Timeout recovery = the queue's \f probe. Callers gate on
  // `_selectedNum != null` and the `_serverNum` fast path themselves.
  // `onMoved`: runs instead of the native degrade when the landed row lists
  // another article.
  _enqueueCursorSyncJump: function(kind, onSynced, onFail, onMoved) {
    // 身分基準＝**跳之前**使用者畫面上那一列的作者／主題（見 onDone 的驗證）。
    // A gem directory's row (#325) is checked by its title instead.
    const gem = this.isGemList() ? this.selectedGemRow() : null;
    const anchor = gem ? { gem } : this._selectedRowIdentity();
    this._enqueueCursorJump(this._selectedNum, anchor, kind, onSynced, onFail, onMoved);
  },

  // The number jump itself: PTT's cursor to `num`. `anchor` (the row's author
  // and title, or null for no check) is verified on landing.
  _enqueueCursorJump: function(num, anchor, kind, onSynced, onFail, onMoved) {
    const self = this;
    let landed = null;
    this._enqueue({
      keys: String(num) + '\r',
      kind: kind,
      expect: function(snap, facts) {
        if (
          facts.cursorRowNum === num &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1
        ) {
          landed = facts;
          return true;
        }
        return false;
      },
      // EVERY number-jump leg carries fullRepaint. A jump whose target is the
      // row the real cursor is ALREADY on produces zero screen delta, so PTT
      // sends ZERO bytes — and term_buf only arms its settle timer on server
      // activity, so no settle ever reaches the expect and the command can only
      // die by timeout (prefetch had
      // just parked the cursor on 2381, the open jumped to 2381 again, 4002ms
      // of frozen screen followed). The appended \f forces one full frame, so
      // the landing is always judgeable. The expect stays the PARK fingerprint:
      // protocol §6 M1 — redrawwin repaints the server's CURRENT virtual screen,
      // so the post-jump bottom row stays empty and this never becomes
      // clean-list.
      fullRepaint: true,
      onDone: function() {
        self._serverNum = num;
        // ---- 落地驗身分（2026-09-19）----
        // `<編號>\r` 只保證「真游標停在這個**編號**」，**不保證停在使用者看到的
        // 那一篇**：pttbbs 的 crs_ln 是 `.DIR` 純行號、不綁文章身分，一般刪文會把
        // 後面每一筆 index 往前搬（完整推導見 long_push_anchor.js 檔頭與
        // docs/long-push.md）⇒ 緩衝是我們幾秒前累積的，期間板上刪過文就會
        // 「同編號 ≠ 同一篇」。而這一腿的下游正是會對那一列動作的破壞性指令
        //（^X 轉錄、^E 管理、% 推文…），誤動作無法收回。
        //
        // **只在明確 'moved' 時擋**（'unknown' 照舊放行）：讀不出身分的情況很多
        //（置底列、已刪除列、facts 沒帶 rowTexts 的呼叫端），把它們一起擋掉會製造
        // 一批新的「按了就切原生」假陽性。這道守門是純粹加法的安全網——只有在
        // 「讀得出來、而且確定是別篇」時才拒絕。
        // A gem row (#325) is checked by the title on PTT's cursor row
        // (page_route's digest match), and fails the same way, its message
        // naming the gem area.
        const moved = anchor && (anchor.gem
          ? !gemRowMatches(landed.rowTexts && landed.rowTexts[landed.curY], anchor.gem.title, anchor.gem.dir)
          : checkCursorAnchor(landed, anchor) === 'moved');
        if (moved) {
          self._serverNum = null;
          if (onMoved) return onMoved();
          self._fail('列表已變動，游標對不上選取的文章', anchor.gem ? { message: GEM_ROW_MOVED_HINT + RETRY_HINT } : undefined);
          return;
        }
        onSynced();
      },
      onFail: function(reason) {
        self._serverNum = null;
        onFail(reason);
      }
    });
  },

  // 目前選取那一列的身分（作者＋主題），取自**本地緩衝**＝使用者眼睛看到的那一列。
  // null ＝讀不出來（沒有選取／空列／已刪除列）⇒ 呼叫端不做身分驗證。
  _selectedRowIdentity: function() {
    const idx = this._resolveSelectedIndex();
    if (idx < 0) return null;
    const lines = this._termBuf.listLines || [];
    if (!lines[idx]) return null;
    return listRowIdentity(rowToText(lines[idx]));
  },

  // 'begin-leave' executor (v5 T2): ←/q/e as a serialized transaction over the
  // frozen snapshot — no native flash (the easy-reading rows stay on screen while
  // the response is on the wire). The completing settle routes through the
  // functionMode table: menu → cleanup (left the board), clean-list → resume
  // (MODE_SELECT exit / thread hop landed back on a list). Timeout/miss =
  // explicit degrade to the native mirror (v5: failures are visible).
  _beginLeave: function() {
    // The Back that revealed a live layer, if any: PTT's answer lands on the
    // layer it shows by then (#303). The leave's own landing ends it
    // (_dispatch), as do a failure and leaving the board.
    // The digest's root is left for the board's list or results it was
    // opened over (#325); a directory's parent is no layer of the board's.
    const board = isGemListKey(this._boardName) ? gemBoardOfKey(this._boardName) : this._boardName;
    this._leaveHandoff = this._keptLayer(board) ? this._core.navigationStack.handoff : null;
    this._freezeForTransaction();
    const num = this._selectedNum;
    const self = this;
    // Sync the REAL cursor to the selection first: pttbbs stores the board's
    // re-entry position from the real cursor on exit (getkeep) — leaving from
    // a stale cursor makes the NEXT board entry land somewhere else entirely
    // (local T1 navigation is zero-network; 2026-07-08 report).
    // 置底列選取同理，走多腿的 pinned 同步（4+N 腿，換下次進板落點正確）。
    if (num == null && this._canPinnedCursorSync()) {
      // The sync only keeps the next entry's position: a sync that fails
      // still leaves, so Back is never lost.
      this._enqueuePinnedCursorSync('leave-pinned', function() {
        self._enqueueLeaveKey();
      }, function() {
        self._enqueueLeaveKey();
      });
      return;
    }
    if (num == null || this._cursorOnSelection()) {
      // No selection (nothing to jump to) or the real cursor is already on
      // the selection — skip the sync leg (one round-trip).
      this._enqueueLeaveKey();
      return;
    }
    // A jump that lands elsewhere (the selected number is gone, or lists
    // another article now) still leaves.
    this._enqueueCursorSyncJumpThen('leave-sync-jump', function(reason) {
      // Every outcome but silence is an answer of PTT's.
      if (reason !== 'timeout') self._core.navigationStack?.handoff?.backKeySent();
      self._enqueueLeaveKey();
    });
  },

  // A 類鍵（INPLACE_KEYS）的凍結交易 —— 本功能的 L1，形狀完全照抄 _beginLeave：
  // 畫面逐像素凍住 → （必要時）同步真游標 → 送真鍵 → 等真回應 → 採用真落點。
  // **不是** v5 退役的「模擬交易」（那是 client 自己算游標該去哪）；這裡送的是
  // 真的鍵、採用的是 server 的落點，只是全程不讓使用者看到原生鏡像。
  //
  // 為什麼 A 類值得這樣做（2026-07-10 黏性原生當初要解的三題，對 A 類同時消失）：
  //   閃動   —— 反覆 [ ] 不再 buffer↔原生 翻面
  //   丟 cache —— 沒有 _enterFunctionMode ⇒ _boardName 還在，落地走純 resume 快路徑
  //   banner —— 全程沒經過 active 的 catch-all
  _beginInplaceTransaction: function(bytes) {
    const r = transitionListSession(this.state, {
      type: 'key',
      keyClass: 'native-inplace'
    });
    this.state = r.next; // functionMode（吸收在途 settle／吞鍵），render 仍是 frozen
    this._freezeForTransaction();
    const self = this;
    const send = function() {
      self._enqueueInplaceKey(bytes);
    };
    // A 類鍵幾乎都是**對真游標所在那一列**動作的（thread 家族從游標找關聯文、
    // t 標記游標那一列），本地導覽零網路 ⇒ 真游標落後時必須先跳號同步。
    if (this._selectedNum != null && !this._cursorOnSelection()) {
      this._enqueueCursorSyncJump('inplace-sync-jump', send, function() {
        self._fail('操作逾時');
      });
      return;
    }
    if (this._selectedNum == null && this._canPinnedCursorSync()) {
      this._enqueuePinnedCursorSync('inplace-pinned', send, function() {
        self._fail('操作逾時');
      });
      return;
    }
    send();
  },

  _enqueueInplaceKey: function(bytes) {
    const self = this;
    let landed = null;
    // Tagging changes the row it acts on, the selected one PTT's cursor was
    // synced to: that row takes PTT's rendering even while the rows the reader
    // left are kept (#125).
    if (bytes === 't') this._view.retakeListRow?.(this._selectedNum, this._selectedPinnedKey);
    this._enqueue({
      keys: bytes,
      kind: 'native-inplace',
      // 保證必有一幀可判定：thread() 找不到目標時回原位，畫面幾乎沒有變化。
      // \f 在 prompt／pmore／編輯器內都是零副作用的（協定 §6）。
      fullRepaint: true,
      // **不可以寫成 kind === 'clean-list'**（陷阱 T1）：這個鍵前面若剛跑過
      // inplace-sync-jump，舊版 server 虛擬螢幕的底列是空的（協定 §4 ✚），redrawwin
      // 重繪的是**現狀**而不是推進狀態 ⇒ \f 之後仍然不是 clean-list。newui 的
      // read.c#read_cmd_num 會重畫 footer（變 clean-list）；park 指紋兩代通吃。
      expect: function(snap, facts) {
        if (
          facts.curX <= 1 &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          (facts.cursorRowNum != null || facts.kind === 'clean-list')
        ) {
          landed = facts;
          return true;
        }
        return false;
      },
      onDone: function() {
        self.state = 'active';
        const inBuf =
          !!landed &&
          (landed.cursorRowNum != null
            ? (self._termBuf.listLineNums || []).indexOf(landed.cursorRowNum) !== -1
            : self._pinnedIndexOf(self._landedPinnedKey(landed)) !== -1);
        // 落點不在緩衝（`[` 跳到很遠的舊文）＝畫面本來就要換一份 ⇒ 走既有的
        // resume+rebuild（那時視野跳一下是合理的）。落在緩衝裡已有的置底列（對置底列
        // 按 t 之類）算在緩衝內：錨不動（不變量 N6）。
        // An in-place key does not spend the live layer the list was shown
        // from (#125): the rows the reader left stay as they were.
        if (inBuf) self._resumeInPlace(landed);
        else {
          // Landing beyond the rows loaded rebuilds the list from PTT.
          self._spendLayer('jumpBeyondRows');
          if (self._isShortPage(landed)) return self._readFirstPage(landed);
          self._resumeBuffer(landed);
          self._rebuild(landed);
        }
      },
      onFail: function() {
        self._fail('操作逾時');
      }
    });
  },

  // 回到 buffer 而**不動使用者的視野**。兩個呼叫端：
  //   1. A 類凍結交易落地（`_enqueueInplaceKey`）——畫面是凍住的 buffer；
  //   2. 退出文章回到列表（reducer `suspended --clean-list--> active`）——文章期間
  //      視口不在 DOM 上，錨與緩衝原封不動（不變量 6c）。
  // **不可以改用 _resumeBuffer**（陷阱 T2）：那一支是給「從原生鏡像回來、畫面本來
  // 就是 server 那一頁」設計的，會把 _topNum 重設成原生畫面第一列並設
  // _anchorOverride ⇒ 使用者自己捲出來的位置被 read.c 的分頁蓋掉，視野瞬間跳走。
  // 這裡只做兩件事：採用落點當選取／server 游標，然後把它帶進視野（不變量 N6）。
  _resumeInPlace: function(facts, opts) {
    // PTT's page changes no row shown (held_list.js, #359): only the rows to
    // retake take PTT's rendering.
    this._holdReason = null;
    this._cancelResumeProbe();
    this._resumedAt = performance.now();
    this._breakChain();
    this._renderMode = 'buffer';
    this._setLoading(false);
    this._view.hideCursor();
    if (opts?.preserveSelection) {
      this._serverNum = facts ? facts.cursorRowNum : null;
    } else if (facts && facts.cursorRowNum != null) {
      this._serverNum = facts.cursorRowNum;
      this._selectedNum = facts.cursorRowNum;
      this._selectedPinnedKey = null;
    } else if (this._pinnedIndexOf(this._landedPinnedKey(facts)) !== -1) {
      // 落在緩衝裡已有的置底列（無編號）：選取改記 pinned key，_serverNum 照實為 null。
      this._serverNum = null;
      this._selectedNum = null;
      this._selectedPinnedKey = this._landedPinnedKey(facts);
    }
    // 落地幀上有置底文＝板尾已確認（同 _seedAnchors／_resumeBuffer）。錨不動，但
    // 這是 server 剛告訴我們的事實，丟掉就會讓 pinned 尾巴被門控關掉（_sequence）。
    if (facts && !this._edgeDown) {
      for (let r = 3; r <= facts.rows - 2; ++r) {
        const t = (facts.rowTexts && facts.rowTexts[r]) || '';
        if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
          this._edgeDown = true;
          break;
        }
      }
    }
    // 同步重繪：要重拿的列（t 的 tag 標記之類，retakeListRow）靠這一趟生效。
    // 錨（_topNum/_topPinnedKey/_scrollFrac）一律不碰。
    this._forceRedraw();
    if (opts?.preserveSelection) return;
    const seq = this._sequence();
    const pos = this._cursorPos(seq);
    if (pos >= 0 && !this._isPosVisible(seq, pos)) {
      this._scheduleReveal(pos, { block: 'nearest', behavior: 'auto' });
      this._forceRedraw();
    }
  },

  // Back from an article over this list's live layer (#120). The real list is
  // the page the layer shows: its rows, selection and reading position stay
  // as the reader left them, and PTT's landing page merges nothing. Only the
  // articles read are shown read, as PTT lists them now. Rows loaded later
  // and a refresh show PTT's current list (term_view holdListRows).
  //
  // Each layer is independent (#123): after thread jumps or next-article
  // pulls above it, the selection stays on the article opened from it, every
  // article read on the way shows read, and PTT's selection is moved back to
  // that article in the background (_alignServerCursor). An in-board external
  // route above it (the next-article pull, a far jump, an article refresh)
  // cleared the board identity; the layer of this board's list restores it,
  // wherever PTT's selection landed (#127). A route that reused the session
  // for another list (search results from the article) replaced its rows too;
  // the page the layer keeps gives them back.
  // Whether the page `facts` lists an article newer than every row the
  // buffer holds: PTT's landing page is held out of a list shown again from
  // its layer, and those articles load as the reader scrolls down to them.
  _listsNewerThanBuffer: function(facts) {
    const newest = bufferEdgeNum(this._termBuf.listLineNums, 1);
    if (!facts || !facts.nums || newest == null) return false;
    for (let r = 3; r <= facts.rows - 2; ++r) if (facts.nums[r] != null && facts.nums[r] > newest) return true;
    return false;
  },

  _resumeFromLayer: function(facts, layer) {
    // The page the layer keeps (stack_list_page.js): the session's page the
    // reader left, and the articles read above it since.
    const page = layer && layer.listPage;
    if (page) this._restoreListPage(page.session);
    // The list shown again is the search the layer kept, or none (#328).
    if (page && page.liveSearch) recordSearchResults(this._core, page.liveSearch);
    else if (page) clearSearchResultsContext(this._core);
    if (this._boardName == null) {
      this._boardName = this._layerBoard ?? (facts && facts.boardName);
      this._layerBoard = null;
      // The list behind that route is the layer itself, not a record to restore.
      recordFor(this._core).takeBehindList();
    }
    this._holdReason = null;
    this._cancelResumeProbe();
    this._resumedAt = performance.now();
    this._breakChain();
    this._renderMode = 'buffer';
    this._setLoading(false);
    this._view.hideCursor();
    this._serverNum = facts ? facts.cursorRowNum : null;
    const text = page && page.selectedText();
    const num = text ? parseListArticleNumLoose(text) : null;
    const pinnedKey = text && num == null && isPinnedListRow(text) ? pinnedRowKey(text) : null;
    if (num != null && (this._termBuf.listLineNums || []).indexOf(num) !== -1) {
      this._selectedNum = num;
      this._selectedPinnedKey = null;
    } else if (pinnedKey != null && this._pinnedIndexOf(pinnedKey) !== -1) {
      this._selectedNum = null;
      this._selectedPinnedKey = pinnedKey;
    }
    // The article opened from the list and each one read above it that the
    // layer shows were read; PTT now colours the subject read last, whether
    // the list shows it or not (#128). Rows an article read may be, which the
    // layer could not tell apart, show PTT's own data once it lists them.
    const rowKey = function(row) {
      const text = rowToText(row);
      const num = parseListArticleNumLoose(text);
      return { num: num, pinnedKey: num == null && isPinnedListRow(text) ? pinnedRowKey(text) : null };
    };
    for (const row of page ? page.readRows() : []) {
      const key = rowKey(row);
      this._view.markListArticleRead(key.num, key.pinnedKey);
    }
    const lastRead = page && page.lastReadSubject();
    if (lastRead) this.noteLastRead(lastRead);
    this._view.holdListRows(facts && facts.rowTexts);
    this._newerBelow = this._listsNewerThanBuffer(facts);
    for (const row of page ? page.unsureRows() : []) {
      const key = rowKey(row);
      this._view.retakeListRow(key.num, key.pinnedKey);
    }
    this._forceRedraw();
    // A page over the list (pageHold) is left with no key: the next action on a row
    // finds it in PTT as always.
    if (!this._leavingPage) this._alignServerCursor();
  },

  // The list page as it is now: its rows and what the session knows of them
  // (board, number space, fill edges, reading position, selection). The
  // list's live layer keeps it (KeptListPage) when an article is opened from
  // it (#127).
  listPage: function() {
    const buffer = this._view.snapshotListBuffer && this._view.snapshotListBuffer();
    if (!buffer || this._boardName == null) return null;
    const live = this._selectMode ? readSearchResultsContext(this._core, boardNameFromKey(this._boardName)) : null;
    return {
      buffer: buffer,
      boardName: this._boardName,
      selectMode: this._selectMode,
      // The search that found these results, to run again when PTT has left
      // them by the time Back shows them. A same-title search is kept as its
      // thread (article code, #328); one that cannot run again (an S added as
      // a condition, or one whose code was not read) is not: Back shows PTT's
      // full list instead (#303).
      search: this._selectMode ? validateSearchResultsContext(live) : null,
      // The search as the app knows it while these results show, given back
      // when the list is shown again from its layer (#328).
      liveSearch: live,
      edgeUp: this._edgeUp,
      edgeDown: this._edgeDown,
      stallUp: this._stallUp,
      stallDown: this._stallDown,
      unansweredUp: this._unanswered.up,
      unansweredDown: this._unanswered.down,
      fillPages: this._fillPages,
      topNum: this._topNum,
      topPinnedKey: this._topPinnedKey,
      scrollFrac: this._scrollFrac,
      selectedNum: this._selectedNum,
      selectedPinnedKey: this._selectedPinnedKey,
      landingFit: this._landingFit,
      // The list's number of an article less PTT's number of it, as the
      // last page read in showed it (term_view.listNumberOffset).
      numberOffset: this._view.listNumberOffset?.() || 0,
      // When the reader last saw it: no article posted later is on it
      // (article_position.js#findInShownList).
      leftAt: Date.now()
    };
  },

  // The page the reader sees (listPage) while the list shows its held rows,
  // or opens one of them, on a board's article list or its search results;
  // else null. The list the next article follows (shown_list.js, #361).
  shownListPage: function() {
    const shown = (this.state === 'active' && this._renderMode === 'buffer') || this.state === 'opening';
    if (!shown || !boardNameFromKey(this._boardName)) return null;
    return this.listPage();
  },

  _restoreListPage: function(page) {
    this._view.restoreListBuffer(page.buffer);
    this._boardName = page.boardName;
    this._layerBoard = null;
    // The list behind the route is this page, not a record to restore.
    recordFor(this._core).takeBehindList();
    this._selectMode = page.selectMode;
    this._edgeUp = page.edgeUp;
    this._edgeDown = page.edgeDown;
    this._stallUp = page.stallUp;
    this._stallDown = page.stallDown;
    this._unanswered.up = !!page.unansweredUp;
    this._unanswered.down = !!page.unansweredDown;
    this._fillPages = page.fillPages;
    this._topNum = page.topNum;
    this._topPinnedKey = page.topPinnedKey;
    this._scrollFrac = page.scrollFrac;
    this._selectedNum = page.selectedNum;
    this._selectedPinnedKey = page.selectedPinnedKey;
    this._landingFit = page.landingFit;
  },

  // Move PTT's selection back to the article the list shows selected, by its
  // number, once a page above moved it (#123). The landed row's author and
  // title are checked against the selected row: on a mismatch (the article
  // was deleted or renumbered meanwhile) the list stays as it is and PTT's
  // selection counts as unknown; opening an article runs its own check.
  _alignServerCursor: function() {
    if (this._selectedNum == null || this._cursorOnSelection()) return;
    this._enqueueCursorSyncJumpThen('align-sync-jump', function() {});
  },

  // Whether PTT's answer to Back lists an article newer than the newest the
  // list's live layer shows (#128). The layer is the page the reader left,
  // whether the real list then keeps its rows or, its own rows given up on
  // the way (a search from the article read), rebuilds from PTT. Back from
  // search results is a leave of this list (functionMode) answered on the
  // layer it revealed (#303).
  _landsNewerArticles: function(facts) {
    if (!this._answersBack() || facts.kind !== 'clean-list' || !facts.nums) return false;
    const layer = this._keptLayer(facts.boardName);
    // Numbers of another number space tell nothing of what is newer: PTT's
    // full list under the results a layer shows, or a frame of the results
    // being left for the full list's layer (a cursor-sync jump settles on
    // them before the leave goes out).
    if (!layer || listModeOf(facts) !== (layer.listPage.selectMode ? 'select' : 'plain')) return false;
    const newest = layer.listPage.newestNum();
    if (newest == null) return false;
    // A row the list does not open (deleted, locked, blacklisted) is no new
    // article to the reader (#238).
    const view = this._view;
    for (let r = 3; r <= facts.rows - 2; ++r)
      if (
        facts.nums[r] != null &&
        facts.nums[r] > newest &&
        !isUnopenableListText(facts.rowTexts[r], view.blacklist, view.titleBlacklist)
      )
        return true;
    return false;
  },

  _enqueueLeaveKey: function() {
    const self = this;
    this._serverNum = null; // the landing (menu / main list) re-teaches it
    this._enqueue({
      keys: '\x1b[D',
      kind: 'leave-board',
      askRedrawSoon: true,
      expect: function(snap, facts) {
        return facts.kind === 'menu' || facts.kind === 'clean-list';
      },
      // onDone runs BEFORE the same settle's reducer pass: leaving a
      // MODE_SELECT list lands back on the MAIN list whose number space is
      // different (§8) — clear _boardName so the reducer path rebuilds.
      onDone: function() {
        if (self._selectMode) {
          self._selectMode = false;
          self._boardName = null;
          self._layerBoard = null;
        }
      },
      onFail: function() {
        self._fail('離開列表逾時');
      }
    });
  },

  // ---- T2 transactions (v5, M3) ---------------------------------------------

  // Freeze the window snapshot and clear the pipeline — shared preamble of
  // every serialized transaction (relative pair / leave / T2). flushPending,
  // NOT flush: an in-flight prefetch stays PAIRED so its on-the-wire response
  // can't become an ownerless settle that prematurely satisfies our expect
  // (live race) — the transaction serializes behind it.
  _freezeForTransaction: function() {
    this._cancelScroll(); // 畫面要逐像素凍住 ⇒ 殘留的平滑動畫必須停掉
    this._breakChain();
    this._prunePivotOverride = undefined; // flush is silent — reset here
    this._queue.flushPending();
    this._expediteBackground();
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._frozenStepBudgetMs = 0;
    this._armFrozenWatchdog();
    this._view.hideCursor();
    this._forceRedraw();
  },

  // The render is about to freeze behind a user transaction. If the wire is
  // still owned by a BACKGROUND prefetch, cut its remaining wait to ~a
  // round-trip (queue.expedite fires the ordinary \f probe, so the command
  // keeps its pairing — invariant 7 forbids flushing it). Without this the
  // frozen screen sat out PTT's whole silence before the
  // user's first byte went out（回報：連按翻頁後開文/離板「畫面停住、顯示
  // 處理中，過一陣子才復原」）. Foreground kinds are left alone: transactions
  // stay strictly serialized with respect to each other.
  _expediteBackground: function() {
    const kind = this._queue.inFlightKind || '';
    if (kind.indexOf('prefetch') === 0 && this._queue.expedite)
      this._queue.expedite(250);
  },

  // Absolute backstop for the frozen render. Every freeze has its own timeout
  // path, but a callback that never runs (a reducer with no transition for the
  // event — e.g. _openFailed dispatched outside `opening` — or a silently
  // flushed command) would strand the list frozen FOREVER: screen never
  // repaints and every key is swallowed. Re-armed per freeze; a no-op if the
  // render already recovered, so it needs no clearing at the many unfreeze
  // points (only _cleanup tears it down).
  // Also re-armed on every completed leg, and it lets a command PTT is
  // answering go on (frozen_wait.js), so it means "nothing has advanced", NOT a
  // cap on a whole multi-leg transaction (_beginOpenPinned can run a dozen
  // legs). `wait`: that command's remaining time.
  _armFrozenWatchdog: function(wait) {
    const self = this;
    if (this._frozenWatchdog) clearTimeout(this._frozenWatchdog);
    let ms = wait || FROZEN_WATCHDOG_MS;
    const budget = this._frozenStepBudgetMs;
    if (!wait && budget > ms) ms = budget <= FROZEN_WATCHDOG_MAX_MS ? budget : FROZEN_WATCHDOG_MAX_MS;
    this._frozenWatchdog = setTimeout(function() {
      self._frozenWatchdog = null;
      if (self._core.listResize?.active) {
        self._core.listResize.fail();
        return;
      }
      // An open a Back left settles by itself (#453).
      if (self._open?.pending && self.state === 'opening') return;
      if (self._renderMode !== 'frozen' && self.state !== 'opening') return;
      const kind = self._queue.inFlightKind;
      const more = kind && !isBoardListCommandKind(kind)
        ? answerWaitMs(self._termBuf, self._lastServerActivityAt) : 0;
      if (more > 0) self._armFrozenWatchdog(more);
      else self._fail('指令逾時');
    }, ms);
  },

  // Number jump: digits collected locally (overlay input), one serialized
  // jump transaction on commit. The landing page may be far outside the
  // buffer → rebuild from the landed facts instead of resuming stale anchors.
  _beginJumpCollect: function(firstDigit, whenReady = run => run()) {
    const self = this;
    if (!this._view.promptListInput) return; // no UI — stay put (tests)
    this._view.promptListInput('跳至第幾項：', firstDigit, function(val) {
      const num = val ? parseInt(val, 10) : NaN;
      if (!num || num <= 0) return; // cancelled / not a number: zero server
      whenReady(() => {
        if (self._selectLoaded(num)) return;
        const r = transitionListSession(self.state, { type: 'key', keyClass: 'transact' });
        self.state = r.next;
        // A number beyond the held rows asks PTT for another part of the list.
        if ((self._termBuf.listLineNums || []).indexOf(num) === -1) self._spendLayer('jumpBeyondRows');
        self._beginJumpNumber(num);
      });
    });
  },

  // A number jump to a row the list shows moves the selection there and asks
  // PTT for nothing: the rows stay as they are (#125), and PTT's selection
  // follows before anything acts on it, as after any local move. Returns
  // whether the row was shown.
  _selectLoaded: function(num) {
    const seq = this._sequence();
    const pos = seq.indexOf((this._termBuf.listLineNums || []).indexOf(num));
    if (pos === -1) return false;
    const wasVisible = this._isPosVisible(seq, pos);
    this._setCursorPos(seq, pos);
    this._scheduleReveal(pos, revealPlan('down', { wasVisible: wasVisible, reducedMotion: prefersReducedMotion() }));
    this._forceRedraw();
    return true;
  },

  _beginJumpNumber: function(num) {
    this._freezeForTransaction();
    this._prunePivotOverride = null; // far jump: keep the landing segment
    const self = this;
    let landed = null;
    this._enqueue({
      keys: String(num) + '\r',
      kind: 'jump-number',
      expect: function(snap, facts) {
        // Jump-landing park fingerprint. The server CLAMPS an over-large
        // number to the last line (search_num) — accept any entry-area park
        // (the landed page is authoritative, whatever row it chose).
        if (facts.curY >= 3 && facts.curY <= facts.rows - 2 && facts.curX <= 1) {
          landed = facts;
          return true;
        }
        return false;
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      onDone: function() {
        // Adopt the landed page wholesale (it may be discontiguous with the
        // buffer): rebuild seeds anchors from the landed facts.
        self._prunePivotOverride = undefined;
        if (self._isShortPage(landed)) return self._readFirstPage(landed);
        self.state = 'active';
        self._renderMode = 'buffer';
        self._setLoading(false);
        self._view.hideCursor();
        self._rebuild(landed);
      },
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._fail('跳號逾時');
      }
    });
  },

  // Key → whitelist class (the enumeration IS the contract —
  // docs/easy-reading-list.md §Operation classes). Whitelist = navigation / open /
  // number jump / leave / in-place keys; anything else is 'unsupported': nothing
  // is sent and the reader is told (#159) — never a silent dead key.
  _classifyKey: function(e, page = null) {
    // Keys that produce NO bytes at all (CapsLock / F1-F12 / NumLock /
    // ScrollLock / unmappable Ctrl-Shift combos): swallow, never transition.
    // The passthrough contract assumes the un-prevented event still reaches
    // PTT through the native keyboard path, but TermKeyboard._onKeyDown drops
    // these too (KeyMap miss + key.length !== 1) — so a native excursion here
    // costs the buffer, the cache (inv. 15) and a sticky hold while the server
    // never moves, leaving a mirror of whatever page the prefetch last landed
    // on (2026-08「按 Caps Lock/F2 畫面跑掉」). The test IS the send path, so
    // no hardcoded key list can drift out of sync with it. Article easy
    // reading has the same guard as `e.key.length === 1` (easy_reading.js).
    if (keyEventToBytes(e) == null) return { class: 'ignore' };
    // The online user list (#199) has its own table (talk.c's userlist_cmds).
    const users = page ? isUserListKey(page.boardName) : this.isUserList();
    if (users) return userListKeyClass(e);
    const mail = page ? page.boardName === MAIL_LIST_KEY : this.isMailList();
    // A gem directory (#325) takes only what gem.c's tables bind
    // (announce_base_cmds, bbs_global_cmds): the article list's Ctrl-Q,
    // Ctrl-P, Q, `b` and in-place keys are refused there.
    const gem = page ? isGemListKey(page.boardName) : this.isGemList();
    // Ctrl-Q queries the author of the article selected (#254, user_query.js).
    if (e.ctrlKey && (e.key === 'q' || e.key === 'Q') && !gem && (page ? !mail : this._authorQueryList()))
      return { class: 'author-query' };
    // Ctrl-W and Ctrl-Y show where the board is (#293, whereami.js); the
    // mailbox has no board.
    if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'w' || e.key === 'y') && (page ? !mail : this._whereAmIList()))
      return { class: 'whereami', code: e.key === 'w' ? 23 : 25 };
    // Ctrl-P posts: the compose screen takes it when the core offers one
    // (core.openCompose); otherwise it is refused like the other Ctrl keys.
    // Over the mailbox it writes a new mail (mail.c#m_send, #230).
    if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (e.key === 'p' || e.key === 'P') && !gem)
      return { class: 'compose-post' };
    if (e.ctrlKey) return { class: 'unsupported' }; // other Ctrl keys
    // The mailbox (#196) reads a mail with every key mail.c#mail_comms gives
    // mail_cmd_read (→ Enter r l L); its other commands (reply, forward,
    // delete, marks…) and the article list's in-place keys are refused below.
    // Q shows the selected article's information (#261, post_info.js).
    if (!mail && !gem && e.key === 'Q') return { class: 'post-info' };
    // i / I show the board information (#288, board_info.js); the mailbox has
    // no board, and a gem directory's `i` is gem.c's own index.
    if (!mail && (e.key === 'i' || e.key === 'I'))
      return { class: page || !this.isGemList() ? 'board-info' : 'unsupported' };
    // R shows the board's poll results (#301, poll_results.js); the mailbox
    // has no board and gem.c's table no `R`.
    if (!mail && e.key === 'R')
      return { class: page || !this.isGemList() ? 'poll-results' : 'unsupported' };
    // `v` asks PTT's read-state question (b_mark_read_unread), answered in the
    // choice sheet (#299, mark_all_read.js). A gem directory and the search
    // results have their own tables / numbering: refused.
    if (e.key === 'v' && !mail)
      return {
        class: (page ? !page.selectMode : !this._selectMode && !this.isGemList())
          ? 'mark-read-choice'
          : 'unsupported'
      };
    if (mail && (e.key === 'r' || e.key === 'l' || e.key === 'L')) return { class: 'open' };
    // Navigation synonyms follow pttbbs read.c:858-902 (' ' / 'N' / KEY_PGDN /
    // Ctrl-F = next page, 'P' / KEY_PGUP / Ctrl-B = prev page, 'p'/'k'/KEY_UP,
    // 'n'/'j'/KEY_DOWN, '$'/KEY_END). Ctrl-F/Ctrl-B deliberately stay out:
    // ctrl combos keep their existing browser-shortcut boundary.
    switch (e.key) {
      case 'ArrowUp':
      case 'k':
      case 'p':
        return { class: 'nav', op: 'up' };
      case 'ArrowDown':
      case 'j':
      case 'n':
        return { class: 'nav', op: 'down' };
      case 'PageUp':
      case 'P':
        return { class: 'nav', op: 'pgup' };
      case 'PageDown':
      case ' ':
      case 'N':
        return { class: 'nav', op: 'pgdn' };
      case 'Home':
        return { class: 'nav', op: 'home' };
      case 'End':
      case '$':
        return { class: 'nav', op: 'end' };
      case 'Enter':
      case 'ArrowRight':
        return { class: (page ? page.selectedNum : this._selectedNum) == null ? 'open-pinned' : 'open' };
      case 'ArrowLeft':
      case 'q':
      case 'e':
        // Leave-board family (read.c:712 q/e/KEY_LEFT) — high-frequency, so a
        // first-class serialized transaction rather than an airlock.
        return { class: 'leave' };
      default:
        // Number jump (T2): digits collect locally in an overlay; committing
        // runs a single serialized jump transaction (_beginJumpNumber).
        if (/^[0-9]$/.test(e.key)) return { class: 'jump-digit', digit: e.key };
        // A 類鍵（INPLACE_KEYS，枚舉即合約——不變量 N5）：原地重繪，清單內容與
        // 編號空間都不變 ⇒ 走凍結交易，**全程不切原生**。好讀關掉時 session 不
        // 運作；這裡的檢查只防關掉途中的殘留呼叫。
        if (
          !mail &&
          !gem &&
          e.key.length === 1 &&
          INPLACE_KEYS.indexOf(e.key) !== -1 &&
          this._autoResumeEnabled()
        )
          return { class: 'native-inplace', bytes: keyEventToBytes(e) };
        // Help is a feature easy reading presents: the help menu sheet lists
        // PTT's help screen (docs/help-menu.md). `H` is the alias that screen
        // lists. `?` is not one here: on the article list it searches titles
        // (the search sheet takes it), and `Q` is PTT's article information.
        if (e.key === 'h' || e.key === 'H') return { class: 'help' };
        // `b` shows the board's entry screen as a page over the list (#292,
        // board_notes.js); the mailbox binds no `b`, nor do gem.c's tables.
        if (e.key === 'b' && !mail) return { class: page || !this.isGemList() ? 'board-notes' : 'unsupported' };
        // `#` (jump to an article by its code) is presented as PttChrome's own
        // input (#253), where the list can take the jump.
        if (e.key === '#' && (page ? !mail && !page.selectMode && page.boardName : this.aidJumpBoard()))
          return { class: 'aid-jump' };
        return { class: 'unsupported' };
    }
  },

  // Wheel (routed from App.mouse_scroll with the native pref mapping already
  // applied): execute the op through the SAME nav path as the keyboard.
  onWheel: function(op) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-wheel');
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    this._moveSelection(op);
  },

  // 滾輪到邊（`App.mouse_scroll` 在放行給瀏覽器之前呼叫，dir: -1 上 / +1 下）。
  //
  // 為什麼需要它：捲動本身交給瀏覽器之後，demand 是由 scroll 事件驅動的——而
  // **捲不動就沒有 scroll 事件**。buffer 只有一頁時（內容高＝視口高，剛進板的
  // 常態）使用者往上滾，畫面不動也不補頁，看起來就是卡住。到邊的滾輪本身就是
  // 「請給我更多」的意思，這裡把它接回既有的 demand（零 byte 判斷，真正要不要
  // 送命令仍由 _maybeDemand 的水位規則決定）。
  onWheelAtEdge: function(dir) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-wheel');
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    const px = screen.getListScrollTop();
    const atEdge = dir < 0 ? px <= 0 : px >= this._maxScrollTop() - 1;
    if (!atEdge) return; // 還捲得動 ⇒ scroll 事件會處理
    this._unanswered.noteScroll();
    this._maybeDemand(dir);
    const moreExpected = dir > 0 ? this._moreBelow() : !this._edgeUp;
    if (moreExpected && !this._queue.idle) this._setLoading(true);
  },

  // list_end_drag.js: a finger drags the list past the end it stands at.
  onDragAtEnd: function(dir) {
    if (this._unanswered.stops(dir)) this.onWheelAtEdge(dir);
  },

  // 原生捲動的 scroll 事件（`.listBodyView`，passive）。rAF 合併：捲動事件率遠高
  // 於一幀，而這裡每次要走一趟 O(序列長度) 的位置換算＋水位判斷。
  //
  // **絕不重繪**（不變量 2b 的紅線）：本地重繪會餵 term_buf 的 lineChangeds，
  // 一旦混進 settle 視窗就是「按住鍵永遠不 settle → queue expect 餓死」。捲動
  // 只做兩件事：更新錨、必要時補資料。
  onDomScroll: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    if (this._scrollRaf != null) return;
    const self = this;
    const raf =
      typeof requestAnimationFrame === 'function'
        ? function(fn) { return requestAnimationFrame(fn); }
        : function(fn) { return setTimeout(fn, 16); };
    this._scrollRaf = raf(function() {
      self._scrollRaf = null;
      self._onScrollFrame();
    });
  },

  _onScrollFrame: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    if (this._viewportHold) return;
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    const px = screen.getListScrollTop();
    // Under 1px is readback jitter, not a scroll: programmatic targets are
    // fractional while the DOM snaps scrollTop to whole pixels, so a reader who
    // never moved reads back as "moved down" and would start a background read.
    // Keep _lastScrollTop then, so slow real scrolling still accumulates.
    const delta = px - this._lastScrollTop;
    const moved = Math.abs(delta) >= 1;
    const dir = !moved ? 0 : delta > 0 ? 1 : -1;
    if (moved) this._lastScrollTop = px;
    this._scrollAnimSettled(px); // 到站／逾時就把動畫狀態收掉
    this.captureScrollAnchor();
    if (!dir) return;
    this._unanswered.noteScroll();
    this._maybeDemand(dir);
    // 到邊讀取中：視口已貼著 buffer 邊、server 端還有東西、而且有命令在飛
    // （上面那次 demand 或更早的鏈）。prefetch onDone/markEdge 會關掉它。
    const atEdge =
      dir > 0
        ? px >= this._maxScrollTop() - 1
        : px <= 0;
    const moreExpected = dir > 0 ? this._moreBelow() : !this._edgeUp;
    if (atEdge && moreExpected && !this._queue.idle) this._setLoading(true);
  },

  _maxScrollTop: function() {
    const screen = this._screen();
    const rowH = this._rowHeight();
    if (!screen || !(rowH > 0)) return 0;
    const B = this._bodyRows();
    return maxScrollTopFor({
      len: this._sequence().length,
      bodyRows: this._pageRows(),
      rowH: rowH,
      viewportPx: (screen.getListViewportPx && screen.getListViewportPx()) || B * rowH
    });
  },

  // 一筆在捲動視口裡的高度（未縮放）。一般＝chh；手機卡片（view.listCards，
  // docs/mobile.md「Phase 4」）＝ LIST_CARD_ROWS × chh。list_scroll.js 的數學只要
  // 「每筆等高」，所以整個捲動／錨定／reveal 只靠這一支就換成卡片座標。
  _rowHeight: function() {
    const v = this._view;
    return ((v && v.chh) || 0) * listRowSpan(!!(v && v.listCards));
  },

  // PgUp／PgDn 一次翻幾筆＝視口放得下幾筆。卡片模式一筆佔 LIST_CARD_ROWS 列，
  // 翻 bodyRows 筆會跳過半屏沒看過的東西；視口高也不同（header／footer 收起，
  // mobile_layout.listViewportGeometry，與 term_view／clientToPos 同源）。
  // **只給視口操作用**：_bodyRows 仍是 server 的 p_lines（抓頁／補頁的單位），不可以一起換。
  _pageRows: function() {
    const v = this._view;
    const cards = !!(v && v.listCards);
    return listFillRows({ rows: this._termBuf.rows, headerRows: this.headerRows(), cards: cards });
  },

  // 左鍵單擊某一列（App.mouse_click 已把 client 座標換成**渲染後**的列號）＝
  // 「把選取移到那一列並開文」，與原生滑鼠瀏覽的語意一致。
  //
  // 合約（不可放行到 App.onMouse_click）：那條會依 buf.mouseAction 與 server 的真實
  // 24 列幾何直接 conn.send('\x1b[A'×N + '\r')。畫面上是我們自己組的虛擬視窗，兩套
  // 座標並不對應 ⇒ 會開到別篇，而且繞過 CommandQueue（違反 v5 封閉互動 + 交易序列化）。
  // 這裡改成「解析出絕對索引 → 寫回序號錨 → 走鍵盤同一條 reducer/開文交易」。
  onMouseClick: function(renderRow, col) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-click');
    // 原生鏡像期間（passthrough/functionMode 的 native）不歸這裡管：呼叫端根本不會
    // 進來，但保險起見不處理也不提示，交給原生滑鼠瀏覽。
    if (this._renderMode === 'native') return;
    if (this.state !== 'active' || this._renderMode !== 'buffer') {
      // 交易進行中（開文／leave／jump 的 frozen）：與鍵盤同樣的「吞掉但不靜默」。
      this._core.debugRecorder?.log('listSession.clickBusy', {
        state: this.state,
        renderMode: this._renderMode
      });
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：處理中，請稍候…');
      return;
    }
    // renderRow 是**渲染後**的列號：header 之後就是整段序列（body 現在全部畫
    // 出來、由瀏覽器捲），所以 body index 直接是序列位置。
    const idx = renderRow - this.headerRows();
    if (idx < 0) return; // header
    // 可點起始欄（pref mouseListClickStart）與原生一致（避免點到左邊欄位誤開）。
    // 虛擬視窗的欄位與 server 的 readdoent 逐格對齊（buildListWindowLines 取的就是
    // 同一批 80 格 TermChar；relabelListCursorRow 只重寫 cols 0-6、labelListCursor
    // 的半形 '>' 只佔 cell 0），所以 comment_parse 的欄位表在這裡照樣成立。
    const rangeOn = !!(this._termBuf && this._termBuf.useMouseBrowsing);
    const start = this._view && this._view.mouseListClickStart;
    if (col < clickableColStart(2, rangeOn, start)) return;
    const view = this.getListView();
    if (!view) return;
    // idx >= seq.length ＝ 短板補到 bodyRows 的空白列（或 footer），沒有文章可點。
    const abs = idx < view.seq.length ? view.seq[idx] : null;
    if (abs == null) return;

    const nums = this._termBuf.listLineNums || [];
    // A user card (#199) queries that user; a user who logged off has no ID
    // to ask for, and the tap does nothing.
    if (this.isUserList()) {
      const user = parseUserListRow((this._termBuf.listLines || [])[abs]);
      if (!user || !user.id || nums[abs] == null) return;
      this._userListResync = null;
      this._userListReturn = null;
      this._selectedNum = nums[abs];
      this._selectedPinnedKey = null;
      this._forceRedraw();
      queryUser(this._core, user.id);
      return;
    }
    this._selectedNum = nums[abs];
    this._selectedPinnedKey =
      this._selectedNum == null ? this._pinnedKeyAt(abs) : null;
    // 先同步重畫：_beginOpen 會立刻切 frozen 並定住當下的視窗快照，沒有這一步
    // 凍住的會是**點擊前**的游標位置（畫面看起來像點錯列）。
    this._forceRedraw();

    const keyClass = this._selectedNum == null ? 'open-pinned' : 'open';
    // A deleted, locked or blacklisted article is selected and stays so (#366).
    if (this._refuseUnopenable(keyClass)) return;
    const r = transitionListSession(this.state, { type: 'key', keyClass: keyClass });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      const a = r.actions[i];
      if (a === 'begin-open') this._beginOpen();
      else if (a === 'begin-open-pinned') this._beginOpenPinned();
      else this._runAction(a, null);
    }
  },

  // ---- 右鍵選單「前已讀後未讀」(pttbbs b_mark_read_unread) --------------------

  // 純查詢、零副作用：右鍵選單問「這一列做得了嗎、對象是第幾篇」。回 null ＝
  // 那個選單項不出現（條件全收在這裡，React 端不重複判斷）。
  markReadTargetAtRow: function(renderRow) {
    // `v` and `w` are other commands in the mailbox (#252).
    if (this.isMailList()) return null;
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    // The online user list (#199) has no read marks.
    if (this.isUserList()) return null;
    const idx = renderRow - this.headerRows();
    if (idx < 0) return null; // header
    const view = this.getListView();
    // idx >= seq.length ＝ 短板補到 bodyRows 的空白列（或 footer）。
    if (!view || idx >= view.seq.length) return null;
    const abs = view.seq[idx];
    if (abs == null) return null;
    // 置底文不支援：沒有序號 ⇒ sync leg 的 `<num>\r` 無從送起，而且它的時間戳
    // 當「界線」語意也不對（置底恆排在最前面）。
    const num = (this._termBuf.listLineNums || [])[abs];
    if (num == null) return null;
    return { num: num };
  },

  // The number of the article the choice sheet's W answer ("read up to here")
  // is about: the selection, or null when none is a numbered article (a
  // pinned article has no number to jump to, markReadTargetAtRow).
  markReadCursorNum: function() {
    if (this._selectedNum == null) return null;
    return (this._termBuf.listLineNums || []).indexOf(this._selectedNum) === -1
      ? null
      : this._selectedNum;
  },

  // 需求的三步：真游標移到那一列 → `v` → `w` + Enter。回 true ＝我接手了。
  //
  // 為什麼**不能**一次送 'vw\r'：`v` 沒成功進 prompt 時（列表為空、畫面偏移），
  // `w` 會落回列表按鍵 b_call_in（對該列作者送呼叫器）、`\r` 會開文。兩步一定要
  // 序列化，而且第一步的 expect 必須確認 prompt 真的出現才准送第二步。
  //
  // 全程是凍結交易（resumeOnLanding，見 _beginLandingTransaction）：不切原生鏡像，
  // w⏎ 落回列表那一幀直接 rebuild 回好讀（已讀標記全變，累積 buffer 過時）。PTT
  // 拒絕（vmsg 等按鍵）或落點認不出 ⇒ 停在原生鏡像，由靜置探針接手。
  markReadUnreadBefore: function(num) {
    if (this._renderMode === 'native') return false; // 沒接管，交給一般路徑
    if (this.isMailList()) {
      this._refuseUnsupported('key');
      return true;
    }
    if (this.state === 'opening') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return true;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint)
        this._view.flashListHint(this._busyText());
      return true;
    }
    if (this.state !== 'active') return false;
    if (num == null) return false;
    this._spendLayer('markRead');

    // 先把選取移到目標並**同步重畫**：_beginPassthroughBytes 會立刻凍住畫面，
    // 少了這一步凍住的是點擊前的游標位置（看起來像點錯列）。同 onMouseClick。
    this._selectedNum = num;
    this._selectedPinnedKey = null;
    this._forceRedraw();
    // 使用者的閱讀進度（視口頂端）交給閱讀紀錄：切原生 → resume → rebuild 會改採
    // PTT 分頁的視窗頂端（_seedAnchors），不記就回不來。決策表 'mark-read-before'：
    // 完成／失敗都回原處（rebuild 時 _adoptPendingViewport 驗證）。
    const rr = recordFor(this._core);
    const bm = rr.begin('mark-read-before', { list: this.readingPosition(), listOwner: this });

    const self = this;
    // 第二步的判定畫面：expect 收到的 facts 就是結論這道命令的那一幀，留著給
    // onDone 決定提示措辭（成功 vs PTT 拒絕）。
    let applyFacts = null;
    this._beginPassthroughBytes(
      [
        {
          keys: 'v',
          kind: 'mark-read-prompt',
          // 掃整個畫面：prompt 在 row 22，只看底列會永遠判否。
          expect: function(snap, facts) {
            return markReadPromptShown(facts.rowTexts);
          },
          onFail: function() {
            rr.end(bm, 'fail');
            self._fail('設定已讀未讀逾時');
          }
        },
        {
          keys: 'w\r', // getdata 是整行輸入（vgets）⇒ 必須補 Enter
          kind: 'mark-read-apply',
          // 回應有兩種：正常是 FULLUPDATE 的列表（prompt 消失），錯誤是 vmsg 的
          // 等按鍵畫面（prompt 那一列還留著，所以要另外認拒絕句）。打字回顯那一幀
          // prompt 還在、也沒有拒絕句 ⇒ 不算落地（同 mark_all_read 的第二步）。
          expect: function(snap, facts) {
            applyFacts = facts;
            return (
              markReadRejected(facts.rowTexts) || !markReadPromptShown(facts.rowTexts)
            );
          },
          onFail: function() {
            rr.end(bm, 'fail');
            self._fail('設定已讀未讀逾時');
          },
          onDone: function() {
            rr.end(bm, 'done');
            if (!self._view.flashListHint) return;
            const rejected = !!applyFacts && markReadRejected(applyFacts.rowTexts);
            // 只有好讀已關掉才停在原生；拒絕畫面（vmsg）凍著收掉再回列表（#206）。
            const native = !self._autoResumeEnabled();
            if (rejected) self._landingExplained = true;
            self._view.flashListHint(
              (rejected
                ? 'PTT 不接受這篇當參考點，已讀記錄沒有變動（請改用其它文章）。'
                : '已將第 ' + num + ' 篇（含）以前設為已讀、以後設為未讀。') +
                (native ? '已切至原生' + NATIVE_RESUME_HINT : ''),
              4000,
              rejected ? HINT_ERROR : undefined
            );
          }
        }
      ],
      // 不閃「切原生」提示：結論由上面那句在落地後補（兩句連著閃會互相蓋掉）。
      { kind: 'mark-read', hint: null, resumeOnLanding: true }
    );
    return true;
  },

  // ---- actions ---------------------------------------------------------------

  _seed: function(facts) {
    this._dropPendingViewport('seed');
    this._userListResync = null;
    this._userListReturn = null;
    this._userListRefillAt = null;
    this._holdReason = null;
    this._cancelResumeProbe();
    this._breakChain();
    // _lastReadTitle deliberately NOT reset: pttbbs's currtitle is per-login
    // global (readdoent compares it in every board), and a title key doesn't
    // depend on the number space. The seed frame re-teaches anyway.
    this._externalHeld = null;
    this._view.resetListAccumulation();
    this._termBuf.listLines = [];
    this._termBuf.listLineNums = [];
    this._boardName = facts.boardName;
    // 編號空間（離開搜尋結果時 leave-board 靠它強制 rebuild，不變量 §8）。
    this._selectMode = listModeOf(facts) === 'select';
    this._edgeUp = false;
    this._edgeDown = false;
    this._newerBelow = false;
    this._stallUp = false;
    this._stallDown = false;
    this._unanswered.reset();
    this._fillPages = 0;
    this._renderMode = 'buffer';
    this._view.hideCursor();
    this._seedAnchors(facts);
    this._markEmptyListEdges(facts);
    this._startedShort = this._isShortPage(facts);
    this._forceRedraw(); // synchronous: accumulates this page into the buffer
    if (this._selectedNum == null && this._selectedPinnedKey == null)
      this._selectLastNumbered();
    // Same as _rebuild: an engage landing mid-board (getkeep restored the read
    // cursor above the newest article) leaves the window short — blank rows below
    // and NOTHING buffered there. Background fill only pages UP; without this the
    // gap never fills until the user presses ↓ (問題1), and the down-prefetch's
    // markEdge never fires so _edgeDown stays false → the whole pinned tail is
    // gated out (問題2b). Fill the visible window downward first; start-fill's
    // upward _maybeFill runs right after (defers while this leg is in flight, then
    // the demand chain's onDone falls back to it).
    this._fillWaits = isBoardListCommandKind(this._queue.inFlightKind);
    this._demandDownIfWindowShort();
  },

  // Fill the visible window downward when the landing page is short (window taller
  // than the buffer below the top anchor = real blank rows), the bottom edge is not
  // yet confirmed, and the queue is idle. Shared by _seed and _rebuild. Guard is
  // intentional: an unconditional demand would probe past a FULL landing page — at
  // a board end that is a zero-response PgDn whose timeout→\f probe races the hard
  // timeout into an ownerless settle (spurious functionMode banner). See
  // docs/easy-reading-list.md Known limitations「a full-page landing must not probe」.
  _demandDownIfWindowShort: function() {
    const seq = this._sequence();
    if (!seq.length) return;
    // 有待還原的錨時以**它**為視口頂端：錨列進了緩衝但下方不足一個視窗 ⇒ 捲不到
    // 那裡（_tryApplyPendingViewport 會一直等），要補的是它下面。
    const pending = this._pendingTopPos(seq);
    const top = pending !== -1 ? pending : this._viewportTopPos(seq);
    if (
      seq.length < top + this._bodyRows() &&
      !this._edgeDown &&
      !this._stallDown &&
      !this._unanswered.down &&
      this._queue.idle
    )
      this._enqueuePrefetch(false, 'key');
  },

  // `edge`（選用）＝'up'／'down'，落點已經**確定**是那一端的邊界時帶。
  // 必須在這裡套而不是讓呼叫端事後補：下面的 _demandDownIfWindowShort 就看
  // `_edgeDown`，板上沒有置底文時 _seedAnchors 確認不了邊界 ⇒ 會在真板尾送一個
  // 零回應的 PgDn（docs/easy-reading-list.md「a full-page landing must not probe」那條 Known limitations）。
  _rebuild: function(facts, edge) {
    this._breakChain();
    // A user list rebuilt from PTT's page still follows its user
    // (noteUserListPage), and starts to when the rebuild ends a return from
    // a query (_userListReturn): PTT may draw that page from a new snapshot
    // without listing a number held. Another list does not.
    if (!facts || facts.boardName !== this._boardName) this._userListResync = null;
    else if (
      !this._userListResync &&
      this._userListReturn &&
      Date.now() - this._userListReturn.at < PENDING_VIEWPORT_MAX_MS
    )
      this._userListResync = this._userListReturn;
    this._userListReturn = null;
    // _lastReadTitle kept: title keys are number-space independent (see _seed).
    this._externalHeld = null;
    this._view.resetListAccumulation();
    this._termBuf.listLines = [];
    this._termBuf.listLineNums = [];
    this._boardName = facts ? facts.boardName : this._boardName;
    if (facts) this._selectMode = listModeOf(facts) === 'select';
    this._edgeUp = false;
    this._edgeDown = false;
    this._newerBelow = false;
    this._stallUp = false;
    this._stallDown = false;
    this._unanswered.reset();
    this._fillPages = 0;
    this._seedAnchors(facts);
    this._markEmptyListEdges(facts);
    if (edge === 'up') this._edgeUp = true;
    else if (edge === 'down') this._edgeDown = true;
    this._startedShort = !this._firstRows && this._isShortPage(facts);
    if (this._firstRows) this._joinFirstPage(this._firstRows);
    else this._forceRedraw();
    if (this._selectedNum == null && this._selectedPinnedKey == null)
      this._selectLastNumbered();
    // The landing page may sit mid-board with NOTHING buffered below (e.g. a
    // MODE_SELECT exit lands on the account's read cursor over a PARTIAL
    // server frame) — the window would render blank rows until the user
    // happens to press a key. Fill the visible window downward FIRST (shared
    // guard with _seed), then the upward background fill takes over (the demand
    // chain's onDone falls back to _maybeFill). A user list whose selection
    // reads its number with one jump does that first (_userListFollowJump).
    this._fillWaits = isBoardListCommandKind(this._queue.inFlightKind);
    if (this._userListFollowJump() == null && this._userListSeekDir() === 0) this._demandDownIfWindowShort();
    this._maybeFill();
  },

  // Adopt the native screen's cursor + window top as our anchors (facts from a
  // clean-list settle): the window then renders EXACTLY what native shows.
  // The bottom edge is confirmed when a ★pinned row is on screen — 置底文 exist
  // only on the board's last page (read.c bottom_line..last_line); without any
  // pinned row the edge stays unknown and demand discovers it later.
  _seedAnchors: function(facts) {
    this._serverNum = facts ? facts.cursorRowNum : null;
    this._selectedNum = facts ? facts.cursorRowNum : null;
    this._selectedPinnedKey = null;
    this._topNum = null;
    this._landingFit = null;
    // 錨的三個欄位是一組，重設要一起（漏掉 pinned key 會讓 _anchorPos 拿舊的
    // 置底列去對位，畫面定位到別的地方）。
    this._topPinnedKey = null;
    this._scrollFrac = 0;
    if (facts) {
      for (let r = 3; r <= facts.rows - 2; ++r) {
        if (facts.nums[r] != null) {
          this._topNum = facts.nums[r];
          break;
        }
      }
      let hasPinned = false;
      for (let r = 3; r <= facts.rows - 2; ++r) {
        const t = facts.rowTexts[r] || '';
        if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
          hasPinned = true;
          break;
        }
      }
      if (hasPinned) this._edgeDown = true;
      this._armLandingFit(facts);
      if (this._selectedNum == null) {
        const ct = facts.rowTexts[facts.curY] || '';
        if (isPinnedListRow(ct) && ct.indexOf('★') >= 0) {
          this._selectedPinnedKey = pinnedRowKey(ct);
          return;
        }
      }
    }
  },

  // An empty user list (#199, invariant 17a) and a board of ★ rows only (#481)
  // are the whole list: both edges are known, and no page is asked for.
  _markEmptyListEdges: function(facts) {
    if (!facts || !(facts.emptyList || facts.wholeList)) return;
    this._edgeUp = true;
    this._edgeDown = true;
  },

  _startFill: function() {
    this._fillTarget = readValuesWithDefault().easyReadingListPrefetchCount || 0;
    this._fillPages = 0;
    this._maybeFill();
  },

  // PTT's line is free (App's queue). A list that started while the command
  // that opened its board from a board list was still on it reads on now,
  // without waiting for the reader to scroll (#569). A page with article 1 has
  // nothing left to read: either no more articles, or the screen is full.
  onWireIdle: function() {
    if (!this._fillWaits) return;
    this._fillWaits = false;
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    if (this._termBuf.listLineNums.includes(1)) return;
    this._demandDownIfWindowShort();
    this._maybeFill();
  },

  // Background fill: page UP (older articles — we enter at the newest) until
  // enough visible rows, the page cap, or the top edge. One command at a time,
  // chained via onDone — never in parallel with anything.
  _maybeFill: function() {
    if (this._core.listResize?.pending || this._core.listResize?.active) {
      this._core.listResize.pump();
      return;
    }
    if (this.state !== 'active') return;
    // The user-list selection follows a number the reader saw
    // (_userListFollowJump): one jump reads PTT's page there, before
    // anything else is read.
    const followJump = this._userListFollowJump();
    if (followJump != null) {
      if (this._queue.idle) this._enqueueUserListFollowJump(followJump);
      return;
    }
    // PTT's page at that number did not list the user: read on page by page
    // toward PTT's new page (_userListSeekDir).
    const seek = this._userListSeekDir();
    if (seek !== 0) {
      if (this._queue.idle) this._enqueuePrefetch(seek < 0, 'fill');
      return;
    }
    // 往上補把待還原的錨帶進來之後，下方可能還不夠捲到它（見 _demandDownIfWindowShort）。
    if (this._pendingViewport && this._queue.idle) this._demandDownIfWindowShort();
    // The selection follows a user whose number is not held yet
    // (noteUserListPage): read on toward it, whatever the fill target.
    const follow = this._userListFollowDir();
    if (follow > 0 && this._queue.idle) return this._enqueuePrefetch(false, 'fill');
    if (this._edgeUp || this._stallUp || this._unanswered.up) return;
    if (!this._queue.idle) return;
    // 待還原的錨還沒進緩衝：不論預抓目標是否已滿，都再往上補（上限兩頁——視口
    // 頂端離游標不到一頁，落點頁再往上一頁一定蓋得到；錨真的找不到由
    // _tryApplyPendingViewport 的逾時／到頂丟棄）。上限**自己計數**（upFills），
    // 不可以看 _fillPages：往下的 demand 每頁也會累加它，實測
    // 往下補了 4 頁 ⇒ 共用計數就永遠不往上補。
    const pv = this._pendingViewport;
    const wantAnchor =
      !!pv && pv.adopted && this._pendingTopPos(this._sequence()) === -1 &&
      (pv.upFills || 0) < 2;
    if (
      !wantAnchor &&
      follow === 0 &&
      shouldStopListPrefetch({
        visibleCount: (this._termBuf.listLines || []).length,
        target: this._fillTarget,
        pageCount: this._fillPages,
        maxPages: FILL_MAX_PAGES
      })
    )
      return;
    if (wantAnchor) pv.upFills = (pv.upFills || 0) + 1;
    this._enqueuePrefetch(true, 'fill');
  },

  // Whether PTT may list rows below the buffer: no bottom edge confirmed, or
  // the landing page of a list shown again from its live layer listed
  // articles newer than the rows kept (story 14).
  _moreBelow: function() {
    return !this._edgeDown || !!this._newerBelow;
  },

  // Demand prefetch: keep TWO full pages of rows buffered beyond the window in
  // the direction of travel (one page was too late — the fetch only started
  // once the user was about to hit the edge, so every boundary crossing waited
  // out the full serialized round-trips; two pages of headroom lets the chain
  // finish before the user gets there). Only the direction of travel is
  // extended — in a small buffer everything is "near" both edges.
  _maybeDemand: function(direction) {
    if (this._core.listResize?.pending || this._core.listResize?.active) {
      this._core.listResize.pump();
      return;
    }
    if (this.state !== 'active' || !this._queue.idle) return;
    const seq = this._sequence();
    if (!seq.length) return;
    const top = this._viewportTopPos(seq);
    const B = this._bodyRows();
    if (!this._unanswered.letsScrollRead(direction)) return;
    if (direction < 0 && top < 2 * B && !this._edgeUp && !this._stallUp)
      this._enqueuePrefetch(true, 'key');
    else if (
      direction > 0 &&
      seq.length - (top + B) < 2 * B &&
      this._moreBelow() &&
      !this._stallDown
    )
      this._enqueuePrefetch(false, 'key');
  },

  // term_view.accumulateListLines evicted rows past MAX_LIST_ROWS on this end:
  // clear the edge flag so demand can re-fetch the dropped segment. The buffer
  // edge moved under the chain → its landed reference may now be discontiguous
  // with the surviving segment: re-anchor.
  noteEvicted: function(direction) {
    if (direction < 0) {
      this._edgeUp = false;
      this._stallUp = false;
    } else {
      this._edgeDown = false;
      this._stallDown = false;
    }
    this._unanswered.answered(direction);
    this._chainState = null;
  },

  // term_view.accumulateListLines：往 direction 補進來的頁被列數上限整段砍回去
  //（保護區之外沒有可砍的，evictListBuffer 註解）⇒ 這個方向再補也不會
  // 有進展，停手（demand／fill 都不再往這邊送）。**不是**邊界：不設 _edgeUp/_edgeDown
  //（_edgeDown 會放出置底文）。重建緩衝或那一端之後被 evict 時解除（noteEvicted）。
  noteGrowthStalled: function(direction) {
    if (direction < 0) this._stallUp = true;
    else this._stallDown = true;
    this._chainState = null;
    this._core.debugRecorder?.log('listSession.growthStalled', {
      dir: direction,
      len: (this._termBuf.listLineNums || []).length
    });
  },

  // The user the reader has selected on the user list, as the rows held list
  // them ({ id, num }, id null for a row without one), or null. While a held
  // excursion (a query) is over the list: the selection it gives back.
  userListSelection: function() {
    const num = this._helpSelection ? this._helpSelection.num : this._selectedNum;
    if (num == null) return null;
    const idx = (this._termBuf.listLineNums || []).indexOf(num);
    const user = idx < 0 ? null : parseUserListRow((this._termBuf.listLines || [])[idx]);
    return { id: user && user.id ? user.id : null, num: num };
  },

  // term_view.accumulateListLines, after each user-list page (#199). PTT lists
  // users from a snapshot it takes again when it reloads a page 10 s or more
  // after the last one (talk.c#pickup). `resynced`: this page came from a new
  // snapshot, and the rows held from the old one were dropped; `selection` is
  // userListSelection() from before the drop.
  //
  // The session reads the list again around the new page (its edges are no
  // longer known; the fill cap starts again at most once per
  // USER_LIST_SNAPSHOT_MS) and the selection follows its user (also after a
  // rebuild of the user list, _rebuild): on the number it had
  // while the list is read on toward that number (_maybeFill), then on the
  // user's number once a page lists them. A user not listed once that number
  // is held (logged off, or moved past the pages read) leaves the selection at
  // the number. A key or a tap that moves the selection ends the wait, and so
  // do PENDING_VIEWPORT_MAX_MS.
  noteUserListPage: function(resynced, selection) {
    if (resynced) {
      this._userListResyncs++;
      this._breakChain();
      this._edgeUp = false;
      this._edgeDown = false;
      this._newerBelow = false;
      this._stallUp = false;
      this._stallDown = false;
      this._unanswered.reset();
      // The fill reads its pages again once per snapshot: PTT takes the next
      // one no sooner than USER_LIST_SNAPSHOT_MS, so pages disagreeing more
      // often than that must not keep the list reading.
      const at = Date.now();
      if (this._userListRefillAt == null || at - this._userListRefillAt >= USER_LIST_SNAPSHOT_MS) {
        this._userListRefillAt = at;
        this._fillPages = 0;
      }
      // A second new snapshot before the user is found keeps the first
      // target: the selection may since have snapped to another user.
      if (!this._userListResync && selection && selection.num != null)
        this._userListResync = { id: selection.id, num: selection.num, at: Date.now() };
      const held = this._termBuf.listLineNums || [];
      if (this._topNum != null && held.indexOf(this._topNum) < 0 && !this._pendingViewport) {
        this._pendingViewport = {
          topNum: this._topNum,
          topPinnedKey: null,
          scrollFrac: this._scrollFrac || 0,
          adopted: true,
          at: Date.now()
        };
      }
      this._core.debugRecorder?.log('listSession.userListResync', {
        id: selection ? selection.id : null,
        num: selection ? selection.num : null,
        len: held.length
      });
      // After this page's accumulation: the command that brought it may still
      // own the queue, and its end reads more pages only when it was a prefetch.
      setTimeout(() => {
        if (this.state !== 'active') return;
        if (this._userListFollowJump() == null && this._userListSeekDir() === 0) this._demandDownIfWindowShort();
        this._maybeFill();
      }, 0);
    }
    const r = this._userListResync;
    if (!r) return;
    const lines = this._termBuf.listLines || [];
    const nums = this._termBuf.listLineNums || [];
    // PTT can list a user twice (its pages overlap, a user logged in twice):
    // the row nearest the number they had.
    let found = null;
    for (let i = 0; r.id && i < lines.length; ++i) {
      if (nums[i] == null) continue;
      if (found != null && Math.abs(nums[i] - r.num) >= Math.abs(found - r.num)) continue;
      const user = parseUserListRow(lines[i]);
      if (user && user.id === r.id) found = nums[i];
    }
    if (found != null) {
      this._selectedNum = found;
      this._userListResync = null;
      return;
    }
    // Not listed yet: the number it had (getListView highlights no card while
    // that number is not held, _userListFollowedNum).
    this._selectedNum = r.num;
    if (!r.id || (this._userListFollowDir() === 0 && this._userListSeekDir() === 0) ||
        Date.now() - r.at > PENDING_VIEWPORT_MAX_MS)
      this._endUserListFollow();
    // The page paired with the read in flight would read on from this page;
    // the jump to the number replaces it (_userListFollowJump).
    else if (resynced && this._userListFollowJump() != null) this._queue.flushPendingKind('prefetch');
  },

  // The selection stops following its user (noteUserListPage). When no row
  // held has the number it rests on (the list got shorter than that number,
  // or the wait ran out), it moves to the row nearest that number: the new
  // last user when the last ones logged off, never the first row held.
  _endUserListFollow: function() {
    const num = this._userListFollowedNum();
    this._userListResync = null;
    if (num == null) return;
    let nearest = null;
    for (const n of this._termBuf.listLineNums || []) {
      if (n != null && (nearest == null || Math.abs(n - num) < Math.abs(nearest - num))) nearest = n;
    }
    if (nearest != null) this._selectedNum = nearest;
  },

  // The number the user-list selection rests on while it follows a user
  // (noteUserListPage) and no row held has that number, or the row there is
  // another user and the list still reads on toward them (_userListSeekDir),
  // else null. Until then no card is the selection: none is highlighted
  // (getListView), a query asks for nobody (selectedListRow) and the first
  // ↑/↓ lands next to the number (_moveSelection).
  _userListFollowedNum: function() {
    const r = this._userListResync;
    if (!r || r.num == null || r.num !== this._selectedNum) return null;
    const held = (this._termBuf.listLineNums || []).indexOf(r.num) >= 0;
    return !held || this._userListSeekDir() !== 0 ? r.num : null;
  },

  // The first position in `seq` numbered past `num` (seq.length when none
  // is). With no card the selection (_userListFollowedNum), ↓ lands there
  // and ↑ just before it: next to the number followed.
  _userListPastPos: function(seq, num) {
    const nums = this._termBuf.listLineNums || [];
    let pos = 0;
    while (pos < seq.length && !(nums[seq[pos]] > num)) pos++;
    return pos;
  },

  // The number the user-list selection follows (noteUserListPage) when the
  // reader saw it as PTT's new page replaced the rows: the reader's top row
  // (the view still to restore, else the view now) is at most a page above
  // it. The list reads PTT's page at that number with one jump
  // (_enqueueUserListFollowJump), however far it is from the rows held.
  // Else null: the reader looks elsewhere, and the list reads on page by
  // page toward the number (_maybeFill), keeping the rows around their view.
  _userListFollowJump: function() {
    if (this._userListFollowDir() === 0) return null;
    const num = this._userListResync.num;
    const top = this._pendingViewport ? this._pendingViewport.topNum : this._topNum;
    if (top == null || num < top || num >= top + this._bodyRows()) return null;
    return num;
  },

  // One number jump to the number the user-list selection follows
  // (_userListFollowJump). PTT's page there joins the rows held, which keep
  // only the rows around it (term_view's prune pivots on the selection), and
  // the selection moves to the user if the page lists them
  // (noteUserListPage). A page that lists the number and not the user: the
  // user moved toward PTT's new page, and the list reads on page by page
  // toward it, as the follow read before the jump (_userListSeekDir). A jump
  // PTT parks on its last user before the number is the list's end, where
  // the selection moves to that user (_endUserListFollow).
  _enqueueUserListFollowJump: function(num) {
    this._breakChain();
    // The rows held are PTT's new page: read back toward its edge nearest the
    // number, the pages the read before the jump would have crossed.
    const dir = this._userListFollowDir();
    this._userListResync.seek = { dir: -dir, until: bufferEdgeNum(this._termBuf.listLineNums || [], dir) };
    const self = this;
    this._enqueue({
      keys: String(num) + '\r',
      kind: 'prefetch-follow',
      expect: function(snap, facts) {
        // Jump-landing park fingerprint, as the prefetch anchor's.
        if (facts.cursorRowNum == null || facts.curY < 3 || facts.curY > facts.rows - 2 || facts.curX > 1)
          return false;
        return { landed: facts.cursorRowNum, last: facts.cursorRowNum === lastPageNum(facts) };
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      onDone: function(r) {
        self._serverNum = r.landed;
        if (r.landed < num && r.last) self._edgeDown = true;
        const seeking = self._userListSeekDir() !== 0;
        if (!seeking) self._endUserListFollow();
        self._forceRedraw();
        if (!seeking) self._demandDownIfWindowShort();
        self._maybeFill();
      },
      onFail: function() {
        self._serverNum = null;
        self._endUserListFollow();
        self._forceRedraw();
      }
    });
  },

  // After the jump to the followed number found another user there
  // (_enqueueUserListFollowJump): the way to read on toward PTT's new page,
  // -1 up or 1 down, while the rows held do not reach it yet; 0 otherwise,
  // or at the list's edge that way.
  _userListSeekDir: function() {
    const r = this._userListResync;
    if (!r || !r.seek || r.seek.until == null) return 0;
    const nums = this._termBuf.listLineNums || [];
    if (nums.indexOf(r.num) < 0) return 0;
    const dir = r.seek.dir;
    const edge = bufferEdgeNum(nums, dir);
    if (dir > 0) return edge + 1 < r.seek.until && !this._edgeDown && !this._stallDown && !this._unanswered.down ? 1 : 0;
    if (dir < 0) return edge - 1 > r.seek.until && !this._edgeUp && !this._stallUp && !this._unanswered.up ? -1 : 0;
    return 0;
  },

  // While the selection follows a user (noteUserListPage) whose number is not
  // held: the way to read on toward it, -1 up or 1 down; 0 when it is held or
  // that way is not read.
  _userListFollowDir: function() {
    const r = this._userListResync;
    if (!r) return 0;
    const nums = this._termBuf.listLineNums || [];
    if (nums.indexOf(r.num) >= 0) return 0;
    const lo = bufferEdgeNum(nums, -1);
    const hi = bufferEdgeNum(nums, 1);
    if (lo != null && r.num < lo && !this._edgeUp && !this._stallUp && !this._unanswered.up) return -1;
    if (hi != null && r.num > hi && !this._edgeDown && !this._stallDown && !this._unanswered.down) return 1;
    return 0;
  },

  // Teach the last-read SUBJECT (pttbbs currtitle mirror). Called frame-taught
  // (accumulate spotted a server-styled row → its subject) and actively on our
  // own serialized open. Render re-paints every row whose subject matches.
  noteLastRead: function(title) {
    if (title) this._lastReadTitle = title;
  },

  // Invalidate the prefetch chain: the server cursor is no longer where the
  // last prefetch left it (another command went out / an external response
  // arrived / the buffer was rebuilt). The next prefetch re-anchors (two legs).
  _breakChain: function() {
    this._chainState = null;
  },

  // Pivot for pruneListToSegment (term_view.accumulateListLines): normally the
  // selection's segment survives; while an End jump is in flight the override
  // is null (= keep the LARGEST-number segment, the landing page), while a
  // Home jump keeps article 1's segment.
  // evict／prune 的樞紐＝**視口頂那一列的序號**（使用者眼前的位置），退路才是選取。
  // 見 evictListBuffer 的註解：游標可以離視口很遠，用它當樞紐會丟掉眼前的內容。
  //
  // 但**遠跳期間例外**，而且這個例外是使用者回報的 bug：「跳之前的視口頂」距離
  // 落點極遠 ⇒ evictListBuffer 的「砍離樞紐最遠的那一端」正好就是剛落地的那一頁。
  // 實錄（2026-09-10 回報「Home/End 有時失效、體感只是移到列表頂/底部」）：落點頁正確（End → 真板尾 351832..351846），但約
  // 兩百毫秒後 prefetch 用**舊**緩衝邊界當 anchor 跳號（送 340111 + CR），把 server
  // 游標一起拉回舊位置 ⇒ 整個跳躍被抹平。條件是緩衝已吃滿 MAX_LIST_ROWS=300，
  // 所以症狀是「有時」——剛進板列少時 evict 不觸發，prune 的覆寫就能正常留住落點。
  //
  // 兩道一起修才完整：
  //   1. accumulateListLines 改成 prune 先、evict 後 ⇒ 不相干的舊段先整段丟掉，
  //      evict 量到的列數才是對的（遠跳時通常直接變 no-op）；
  //   2. 這裡——落點頁**與緩衝連續**時沒有洞可 prune（例：緩衝底端剛好接著板尾），
  //      那一道救不了，仍要靠樞紐本身指向落點那一側。
  // null ⇒ sel=Infinity（只從小號端砍，留住 End 的板尾）；1 ⇒ 只從大號端砍
  //（留住 Home 的第 1 篇）。
  evictPivot: function() {
    if (this._prunePivotOverride !== undefined) return this._prunePivotOverride;
    if (this._topNum != null) return this._topNum;
    return this._selectedNum;
  },

  prunePivot: function() {
    return this._prunePivotOverride !== undefined
      ? this._prunePivotOverride
      : this._selectedNum;
  },

  // ANCHORED prefetch (v4-stabilize bug 3: 往上讀卡住/亂跳頁). The single real
  // cursor may sit anywhere after an open/functionMode excursion — blindly
  // paging from there fetches pages around the CURSOR, filling the middle of
  // the buffer instead of extending the edge the user is scrolling toward (and
  // mid-buffer insertions defeat the top-only scroll compensation). So every
  // prefetch is a serialized command PAIR:
  //   1. jump to the buffer-edge article number (re-home the real cursor; the
  //      jump-settle fingerprint is park-in-entry + target number — the bottom
  //      row stays EMPTY until the next response, protocol doc §4 ✚);
  //   2. PgUp/PgDn — cursor number moving past the anchor = a new page (edge
  //      growth guaranteed contiguous), unchanged = the board edge.
  // CHAINED same-direction prefetch skips leg 1: the previous page command's
  // landed cursor is a confirmed server position (nothing else touched the
  // server since — _breakChain() guards every such point), so a direct
  // PgUp/PgDn extends the edge contiguously with ONE round-trip. The reference
  // point for moved/edge is then the last landed row instead of the anchor
  // (a PgDn parks the cursor on the NEW page's TOP, not the buffer's bottom
  // edge — anchor equality would misread every chained page as edge).
  // origin picks the CHAIN rule for the next page (each is self-bounding, so a
  // chain never crosses triggers — that would make the offline gating and the
  // stop condition nondeterministic):
  //   'fill' → _maybeFill (target / page-cap bounded)
  //   'key'  → _maybeDemand (stops once the headroom margin is buffered)
  _enqueuePrefetch: function(up, origin) {
    // A page over this list holds it (pageHold): nothing is read ahead until it is left.
    if (underLocalPage(this._core)) return;
    const dir = up ? -1 : 1;
    // One page past a confirmed bottom edge answers whether PTT still lists
    // articles there (_moreBelow).
    const newerBelow = this._newerBelow;
    if (!up) this._newerBelow = false;
    const chained = this._chainState !== null && this._chainState.dir === dir;
    // PTT's number of the edge row: the held list numbers its rows as when
    // they were loaded, and knows how far PTT has renumbered them (#359).
    const edge = bufferEdgeNum(this._termBuf.listLineNums, dir);
    const base = chained
      ? this._chainState.lastLanded
      : edge == null ? null : edge - (this._view.listNumberOffset?.() || 0);
    // 每一次補頁的起因與當下視口（錄製期間）：「補頁停不下來」要看的是 top 有沒有
    // 隨補頁增加（demand 的水位是 top < 2B）。
    if (this._core.debugRecorder && this._core.debugRecorder.isRecording) {
      const seq = this._sequence();
      this._diag('listSession.prefetch', {
        origin: origin,
        dir: dir,
        chained: chained,
        base: base,
        top: seq.length ? this._viewportTopPos(seq) : null,
        topNum: this._topNum,
        len: seq.length,
        B: this._bodyRows()
      });
    }
    if (base == null) {
      // buffer 裡一列編號都沒有 ⇒ 沒有錨點可跳，這條腿送不出去。reducer 的
      // 不變量 17 守門後不該再發生；真發生了就是「卡在這一頁、按鍵沒反應」的
      // 那個死局，留一則診斷讓下次的 debug 錄製檔一眼看得到（不變量 7f）。
      this._setLoading(false);
      this._core.debugRecorder?.log('listSession.noAnchor', {
        state: this.state,
        origin: origin,
        dir: dir
      });
      return;
    }
    const self = this;
    this._unanswered.noteRead();
    const markEdge = function() {
      self._unanswered.answered(dir);
      if (up) self._edgeUp = true;
      else self._edgeDown = true;
      self._chainState = null;
      // The user-list selection followed a number past this edge: no read
      // brings it, so it ends on the row nearest it (noteUserListPage).
      if (self._userListResync && self._userListFollowDir() === 0) self._endUserListFollow();
      self._setLoading(false); // an edge-waiting user has their answer
      // A confirmed bottom edge un-gates the pinned tail (windowVisibleSequence)
      // — repaint so 置底文 appear, exactly like native's last page.
      self._forceRedraw();
      // 待還原的閱讀進度還在等往上補：rebuild 當下佇列被往下的 demand 佔住，
      // _maybeFill 那時直接返回了，而到邊的鏈不會自己交回背景補頁 ⇒ 錨在落點頁
      // 之上時永遠等不到。
      if (self._pendingViewport) self._maybeFill();
    };
    // The read ended without its answer. That is no end of the list
    // (unanswered_read.js), except where PTT's screen says so: asked for a
    // row past its last one, PTT parks on its last (read.c search_num).
    const noAnswer = function(reason, facts) {
      self._serverNum = null;
      const landed = reason === 'miss' && facts ? facts.cursorRowNum : null;
      if (!up && landed != null && landed < base) return markEdge();
      self._unanswered.stop(dir);
      if (!up && newerBelow) self._newerBelow = true;
      self._chainState = null;
      if (self._userListResync && self._userListFollowDir() === 0) self._endUserListFollow();
      self._setLoading(false);
      self._core.debugRecorder?.log('listSession.unansweredRead', { dir: dir, reason: reason });
      // The list shows its held rows as if they were all: no blank space
      // above them, and no place still waited for (_pendingViewport).
      self._forceRedraw();
      if (self._pendingViewport) self._maybeFill();
    };
    // The user list numbers its rows from 1 (#199): holding number 1 is its
    // top edge, with no page above to ask PTT for.
    if (up && base === 1 && this.isUserList()) {
      markEdge();
      return;
    }
    if (!chained) {
      const users = this.isUserList();
      this._enqueue({
        keys: String(base) + '\r',
        kind: up ? 'prefetch-anchor-up' : 'prefetch-anchor-down',
        expect: function(snap, facts) {
          // Jump-landing park fingerprint (protocol §4 ✚: bottom row stays
          // empty → never clean-list; a \f redraw would not change that, §6).
          if (facts.curY < 3 || facts.curY > facts.rows - 2 || facts.curX > 1) return false;
          if (facts.cursorRowNum === base) return true;
          // The user list got shorter than the row asked for (#441): PTT
          // parks the jump on its new last user, the list's end, known at
          // once instead of after the probe's wait. Only the user list: an
          // article list renumbered under the jump is not at its end.
          if (
            users &&
            !up &&
            facts.cursorRowNum != null &&
            facts.cursorRowNum < base &&
            facts.cursorRowNum === lastPageNum(facts)
          )
            return { clamped: true, landed: facts.cursorRowNum };
          return false;
        },
        // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
        fullRepaint: true,
        onDone: function(r) {
          if (r && r.clamped) {
            self._serverNum = r.landed;
            markEdge();
            self._queue.flushPendingKind('prefetch');
            self._maybeFill();
            return;
          }
          self._serverNum = base;
          // A user list's new snapshot dropped the paired page
          // (noteUserListPage): the list reads on from here.
          if (users && self._queue.idle) self._maybeFill();
        },
        // Anchor failed (article deleted / weird screen): drop the queued page
        // command too — paging from an unknown position is exactly the bug.
        onFail: function(reason, facts) {
          noAnswer(reason, facts);
          // Only cancel OUR paired page command: pending may already hold a
          // user transaction (its preamble flushPending-ed the page command
          // and queued itself behind this anchor) — a full flush would kill
          // it silently and strand the session frozen.
          self._queue.flushPendingKind('prefetch');
        }
      });
    }
    this._enqueue({
      keys: up ? '\x1b[5~' : '\x1b[6~',
      kind: up ? 'prefetch-up' : 'prefetch-down',
      askRedrawSoon: true,
      expect: function(snap, facts) {
        const now = facts.cursorRowNum;
        if (facts.kind !== 'clean-list') {
          // 第二道防線（2026-07-11 錄製檔）：板尾短頁仍可能被分類 transient，
          // 但 park 指紋（entry 區 col≤1）＋序號相對 base 的位移已足以確定
          // 落點——不收腿就是 timeout→探針 miss→無主 settle→誤降級。null 在
          // transient 幀可能只是半繪解析不到，不得判 edge（等探針的全幅幀）。
          const parked =
            facts.curY >= 3 && facts.curY <= facts.rows - 2 && facts.curX <= 1;
          if (!parked || now == null) return false;
          if (up ? now < base : now > base) return { moved: true, landed: now };
          if (now === base) return { edge: true, landed: now };
          return false;
        }
        // A PgDn on the TRUE last page parks the cursor on a 置底 row (no
        // number → null): that IS the board edge (same precedent as
        // _requestEnd, invariant 3). Without this the response never matches,
        // the leg dies as a hard-timeout miss, and the \f probe's late frame
        // becomes an ownerless settle that the catch-all degrades on (live
        // 2026-07-08「畫面偏離列表格式」誤降級). Pinned rows only exist on the
        // last page, so an UP leg can never legitimately land there.
        if (now == null) return up ? false : { edge: true, landed: null };
        if (up ? now < base : now > base) return { moved: true, landed: now };
        if (now === base) return { edge: true, landed: now };
        return false;
      },
      // At the board's edge PTT answers with NOTHING (cursor already at the
      // end, live-tested): askRedrawSoon has the queue ask for a redraw, whose
      // full frame then answers by CONTENT (cursor still on base →
      // {edge:true}). No \f on the page key itself: a moved page already
      // responds deterministically.
      onDone: function(r) {
        self._fillPages++;
        self._serverNum = r.landed;
        if (r.edge) markEdge();
        else {
          self._unanswered.answered(dir);
          self._setLoading(false); // new rows arrived — edge wait (if any) over
          self._chainState = { dir: dir, lastLanded: r.landed };
          if (origin === 'key') {
            self._maybeDemand(dir);
            // Demand satisfied (nothing enqueued → queue idle): hand back to
            // the background fill so a rebuild's up-fill isn't starved by the
            // window-first demand pass (_maybeFill no-ops while busy).
            self._maybeFill();
          } else self._maybeFill();
          // The chain lasts one run of pages. PTT may renumber the list
          // before the reader asks for more (#359): the next run jumps to
          // the edge row again, whose page shows the rows held at PTT's
          // numbers now, and the held list (term_view) learns the shift.
          if (self._queue.idle) self._breakChain();
        }
      },
      // A prefetch without its answer never flips the mode: the user keeps
      // scrolling what we have, and reads on by scrolling to this end again.
      onFail: noAnswer
    });
  },

  // Serialized open of the selected row. An article row of a board's list or
  // its search results is found in PTT's list by its row identity and opened
  // there (PageRoute.locate, #362): PTT renumbers its lists while the reader
  // looks at them. Other rows (a gem directory's item, a mail) jump to their
  // number (expect: cursor landed on it), are checked there, then Enter
  // (expect: article). The jump prompt's odd settles are EXPECTED inside the
  // opening state — this is why v3's "跳序號亂 settle" is safe here.
  _beginOpen: function() {
    const num = this._selectedNum;
    if (num == null) return;
    // Active last-read teaching: opening this article sets the server's
    // currtitle to its subject (bbs.c:2424) — capture it now so the return
    // frame needn't be relied on (partial frames may show no styled row).
    const lrIdx = (this._termBuf.listLineNums || []).indexOf(num);
    const lrSubject =
      lrIdx >= 0 ? subjectOfListRow(this._termBuf.listLines[lrIdx]) : null;
    // The tapped article's identity (author + title). The number alone can
    // point at another article once earlier ones are deleted; the landing is
    // checked against this before Enter opens anything.
    const wantKey =
      lrIdx >= 0 ? articleIdentity(rowToText(this._termBuf.listLines[lrIdx])) : null;
    // A gem directory's item (#325): a directory opens a directory of its
    // own (gem.c#a_menu_rec), a list rebuilt from PTT's landing.
    const gemRow = this.isGemList() && lrIdx >= 0 ? parseGemListRow(this._termBuf.listLines[lrIdx]) : null;
    // The identity of an article without a header (#77), and of a gem item
    // whose file starts with no header.
    const rowContext = gemRow ? gemItemContext(gemRow, gemBoardOfKey(this._boardName))
      : lrIdx >= 0 ? articleContextFromListRow(rowToText(this._termBuf.listLines[lrIdx]), boardNameFromKey(this._boardName)) : null;
    const gemDir = !!gemRow?.dir;
    const target =
      !gemRow && lrIdx >= 0 && this._core.pageRoute
        ? openLocateTarget({
            boardKey: this._boardName,
            selectMode: this._selectMode,
            titleRow: this._termBuf.getRowText(0, 0, this._termBuf.cols),
            text: rowToText(this._termBuf.listLines[lrIdx]),
            shownNum: num,
            offset: this._view.listNumberOffset?.() || 0,
            around: heldTwinContext(this._termBuf.listLines, this._termBuf.listLineNums, lrIdx)
          })
        : null;
    // A Back while the article's page loads leaves a located open (#453,
    // open_owner.js): no Enter goes out after it.
    const leavable = target ? this._leavableOpen() : (this._open = null);
    this._core.articleGestures?.captureListLayer(leavable);
    this._cancelScroll(); // 同 _freezeForTransaction
    let dirLanded = null;
    let landed = null;
    // The article WE are opening, by the number the list shows — the only
    // number that is known to match the post actually on screen. _selectedNum
    // is not: while the list is rendered natively (functionMode / list easy
    // reading off) the cursor moves without us and _selectedNum keeps its
    // stale value. See currentAnchor.
    this._openedNum = num;
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._frozenStepBudgetMs = 0;
    this._armFrozenWatchdog();
    this._breakChain();
    // flushPending: drop queued prefetch but keep an in-flight one paired
    // (see _beginRelative); content predicates absorb the seam.
    this._queue.flushPending();
    this._expediteBackground();
    const self = this;
    this._locatedOpen = null;
    if (target) return this._openLocated(target, rowContext, lrSubject, leavable);
    this._enqueue({
      keys: String(num) + '\r',
      kind: 'open-jump',
      expect: function(snap, facts) {
        // Recorded protocol fact (protocol §4 ✚): on the old server the
        // bottom row stays EMPTY after a number jump — transient, never
        // clean-list (a \f redraw repaints that same virtual screen, §6).
        // newui (read.c#read_cmd_num) repaints the footer ⇒ clean-list.
        // Accept the landing by the cursor PARK position on the target.
        const parked =
          facts.cursorRowNum === num &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1;
        if (parked) landed = facts;
        return parked;
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      onDone: function() {
        if (self._landedOtherArticle(landed, wantKey)) return self._openMismatched(landed);
        // A gem row (#325) is checked by its title before ⏎ opens it.
        if (gemRow && !gemRowMatches(landed.rowTexts && landed.rowTexts[landed.curY], gemRow.title, gemRow.dir))
          return self._openMismatched(landed, GEM_ROW_MOVED_HINT);
        self._enqueue({
          keys: '\r',
          kind: 'open-enter',
          askRedrawSoon: true,
          expect: function(snap, facts) {
            // Enter on a directory opens it (gem.c#a_menu): any gem directory
            // PTT answers with. Its key is its own, except while 你有新信件
            // hides the title, when it is its parent's too.
            if (gemDir) {
              const opened = facts.kind === 'clean-list' && isGemListKey(facts.boardName);
              if (opened) dirLanded = facts;
              return opened;
            }
            return facts.kind === 'article';
          },
          // No fullRepaint: entering an article always repaints by itself.
          onDone: function() {
            if (dirLanded) return self._enterGemDirectory(dirLanded, gemRow.title);
            self._view.adoptListRowContext(rowContext);
            self.noteLastRead(lrSubject);
          },
          onFail: function() {
            self._openFailed();
          }
        });
      },
      onFail: function() {
        self._openFailed();
      }
    });
  },

  // Serialized open for a ★pinned row (no article number to jump to).
  //   1. jump to the buffer's LARGEST article number (an article number is a
  //      stable identity — new arrivals don't move it — and a number jump
  //      always gets a deterministic response; the existing park fingerprint);
  //   2. End → the bottom-most row of the last page. NOT sent standalone:
  //      when the real cursor is ALREADY at the bottom, End gets no server
  //      response at all and the open would always time out (live-tested) —
  //      after step 1 the cursor sits on a numbered row above the pinned tail,
  //      so End always moves = always answers. Its expect also requires the
  //      TARGET pinned row on screen (located by CONTENT: isPinnedListRow +
  //      pinnedRowKey equality — never a counted offset);
  //   3. one arrow per row toward it, each step expecting the exact curY, the
  //      last step ALSO re-verifying the cursor row's pinned key;
  //   4. Enter → expect article.
  // Any mismatch waits out the step timeout → _openFailed → functionMode
  // self-heal, same as the numbered open.
  _beginOpenPinned: function() {
    this._cancelScroll(); // 同 _beginOpen
    const key = this._selectedPinnedKey;
    this._open = null;
    if (!this._canPinnedCursorSync()) {
      this._openFailed();
      return;
    }
    // A Back while the article's page loads stops the open before its Enter
    // (#453, open_owner.js).
    const leavable = this._leavableOpen();
    this._core.articleGestures?.captureListLayer(leavable);
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._armFrozenWatchdog();
    this._breakChain();
    // flushPending: keep an in-flight prefetch paired (see _beginRelative).
    this._queue.flushPending();
    this._expediteBackground();
    const self = this;
    // Active last-read teaching, same as _beginOpen: locate the pinned row in
    // the buffer by its key and capture its subject before the open runs.
    let lrSubject = null;
    let rowContext = null;
    const lines = this._termBuf.listLines || [];
    const nums = this._termBuf.listLineNums || [];
    for (let i = 0; i < lines.length; ++i) {
      if (nums[i] == null && this._pinnedKeyAt(i) === key) {
        lrSubject = subjectOfListRow(lines[i]);
        rowContext = articleContextFromListRow(rowToText(lines[i]), boardNameFromKey(this._boardName));
        break;
      }
    }
    // Left by a Back meanwhile: PTT slow to answer a cursor move is still on
    // this list; PTT slow to answer the Enter may still open the article
    // (waitsForArticle); any other answer leaves its screen unknown.
    const fail = function(reason) {
      if (leavable.pending) {
        if (waitsForArticle(leavable, reason === 'timeout')) return;
        return self._endLeftOpen(leavable, !leavable.entered && reason === 'timeout');
      }
      self._openFailed();
    };
    const enqueueEnter = function() {
      // Left before PTT's cursor reached the row: no Enter, PTT is on this
      // list, its cursor on the pinned row.
      if (leavable.abandoned) return self._endLeftOpen(leavable, true);
      leavable.enterQueued = true;
      self._enqueue({
        keys: '\r',
        kind: 'open-enter',
        askRedrawSoon: true,
        onSend: function() {
          leavable.entered = true;
        },
        expect: function(snap, facts) {
          return facts.kind === 'article';
        },
        onDone: function() {
          self._view.adoptListRowContext(rowContext);
          // Left by a Back: not read, no change shown until a refresh (#453).
          if (!leavable.abandoned) self.noteLastRead(lrSubject);
        },
        onFail: fail
      });
    };
    this._enqueuePinnedCursorSync('open-pinned', enqueueEnter, fail);
  },

  // Whether the selection is a ★ row held, which _enqueuePinnedCursorSync can
  // put PTT's cursor on.
  _canPinnedCursorSync: function() {
    return this._selectedPinnedKey != null && this._pinnedIndexOf(this._selectedPinnedKey) !== -1;
  },

  // 把 server 真游標停到選取中的★置底列（`_beginOpenPinned` 原本的 1–3 腿抽出來，
  // 給開文與三個 cursor-relative 入口共用；不變量 12）。腿的 kind ＝
  // `<kindPrefix>-jump/-end/-step`。呼叫端先確認 `_canPinnedCursorSync()`。
  //
  // **沒有「真游標已在這個置底列」的快路徑**（刻意）：那需要一個和 _serverNum 並行的
  // 欄位，而 _serverNum 有十幾個賦值點，漏清一處＝過期快路徑＝ Ctrl-D／t 落在錯列
  // 且無法收回。置底列選取＋連按 cursor-relative 鍵極罕見，每次多跑幾腿換正確性。
  //
  // _serverNum 一開始就清成 null：jump 送出後真游標就離開舊編號，成功時停在置底列
  // （無編號）⇒ null 才是實話，下一個編號選取的鍵會老實走 sync。
  _enqueuePinnedCursorSync: function(kindPrefix, onSynced, onFail) {
    const self = this;
    const key = this._selectedPinnedKey;
    const anchor = bufferEdgeNum(this._termBuf.listLineNums, 1);
    this._serverNum = null;
    let parkY = -1;
    let targetY = -1;
    const fail = function(reason) {
      onFail(reason);
    };
    const synced = function() {
      onSynced();
    };
    const enqueueSteps = function() {
      if (targetY === parkY) {
        synced();
        return;
      }
      const delta = targetY > parkY ? 1 : -1;
      for (let y = parkY + delta; ; y += delta) {
        const stepY = y;
        const isLast = stepY === targetY;
        self._enqueue({
          keys: delta > 0 ? '\x1b[B' : '\x1b[A',
          kind: kindPrefix + '-step',
          askRedrawSoon: true,
          expect: function(snap, facts) {
            if (facts.curY !== stepY || facts.curX > 1) return false;
            // Final verification before the caller's key: the cursor row must
            // BE the target pinned row (content identity, not position arithmetic).
            if (isLast && pinnedRowKey(facts.rowTexts[stepY] || '') !== key)
              return false;
            return true;
          },
          onDone: isLast ? synced : undefined,
          onFail: fail
        });
        if (isLast) break;
      }
    };
    const enqueueEnd = function() {
      self._enqueue({
        keys: '\x1b[4~', // End: park on the last page (pinned rows included)
        kind: kindPrefix + '-end',
        expect: function(snap, facts) {
          if (facts.curY < 3 || facts.curY > facts.rows - 2 || facts.curX > 1)
            return false;
          for (let r = 3; r <= facts.rows - 2; ++r) {
            const text = facts.rowTexts[r] || '';
            if (isPinnedListRow(text) && pinnedRowKey(text) === key) {
              parkY = facts.curY;
              targetY = r;
              return true;
            }
          }
          return false; // target not on the last page → timeout → self-heal
        },
        // fullRepaint: End on a cursor that is already at the bottom answers
        // with NOTHING (live-tested, see the header). Step 1's jump makes that
        // unlikely, not impossible — the \f removes the case entirely. On a
        // board of ★ rows only (#481) there is no jump, and the \f answers.
        fullRepaint: true,
        onDone: enqueueSteps,
        onFail: fail
      });
    };
    if (anchor == null) return enqueueEnd();
    this._enqueue({
      keys: String(anchor) + '\r',
      kind: kindPrefix + '-jump',
      expect: function(snap, facts) {
        // Same jump-landing fingerprint as open-jump / prefetch anchors
        // (protocol §4 ✚: the bottom row stays empty → never clean-list).
        return (
          facts.cursorRowNum === anchor &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1
        );
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      onDone: enqueueEnd,
      onFail: fail
    });
  },

  // Opens the article row `target` (openLocateTarget) where PTT lists it now:
  // located by its row identity and confirmed on PTT's screen, then Enter
  // (expect: article), sent at once after the confirmation.
  // `leavable`: the open's OpenOwner (#453): once a Back has left the
  // article's page, the Enter does not go out (locate's act guard `when`).
  _openLocated: function(target, rowContext, lrSubject, leavable = null) {
    const self = this;
    const enter = {
      keys: '\r',
      kind: 'open-enter',
      // No fullRepaint: entering an article always repaints by itself.
      fullRepaint: false,
      expect: facts => facts.kind === 'article',
      when: found => {
        if (leavable?.abandoned) return false;
        if (leavable) leavable.entered = true;
        self._core.shownList?.entering?.(null, self._openedNum, found.sure);
        if (!found.sure) self._core.navigationStack?.openedUnsure?.();
        return true;
      }
    };
    // A newer open supersedes this run, which then ends: it speaks for the
    // open that started it only.
    const open = (this._locatedOpen = {});
    const started = this._core.pageRoute.locate({ ...target, act: enter }, function(result) {
      if (self._locatedOpen !== open) return;
      self._locatedOpen = null;
      // Left by a Back and opened all the same: the article, once bound,
      // settles the open (article_gestures.js#bindListLayer); the reader did
      // not read it, and the list shows no change of it until a refresh.
      if (result.arrived) {
        self._view.adoptListRowContext(rowContext);
        if (!leavable?.abandoned) self.noteLastRead(lrSubject);
        return;
      }
      self._core.shownList?.notOpened?.();
      if (leavable?.pending) {
        if (waitsForArticle(leavable, result.reason === NOT_ARRIVED.TIMEOUT)) return;
        return self._endLeftOpen(leavable, leftOnList(leavable, result));
      }
      self._openNotLocated(result);
    });
    if (!started) this._openFailed();
  },

  // An open of the selected article that a Back may leave while the
  // article's page loads (#453, open_owner.js).
  _leavableOpen: function() {
    const open = (this._open = new OpenOwner(PAGE.ARTICLE, {
      onAbandon: () => this._abandonOpen(open),
      onResumeLeft: () => this._resumeLeft(open)
    }));
    return open;
  },

  // A Back left the article's page while it loaded (#453): the frozen
  // list's watchdog stops, so nothing flashes over the list revealed. A
  // located open's Enter is refused by locate's act guard, which ends the
  // run; a pinned row's Enter queued but not sent yet is dropped, PTT's
  // cursor on that row. An Enter already sent lands as any: the article,
  // once bound, settles the open, and PTT is brought back from it.
  _abandonOpen: function(open) {
    if (this._frozenWatchdog) clearTimeout(this._frozenWatchdog);
    this._frozenWatchdog = null;
    if (!open.enterQueued || open.entered) return;
    this._queue.flushPendingKind('open-enter');
    this._endLeftOpen(open, true);
  },

  // An open the reader left has ended short of the article: `left`, PTT is
  // still on this list (no Enter went out), which takes it back on
  // resumeLeft; otherwise PTT's screen is not known: the list waits, failed,
  // for a refresh, with no notice of its own (the list revealed says PTT did
  // not follow, and the stack logs the event).
  _endLeftOpen: function(open, left) {
    if (!left && this.state === 'opening') this._fail('開啟文章失敗', { silent: true });
    open.settle(left ? 'left' : 'failed');
  },

  // The open left never reached PTT (#453): this list is PTT's page still,
  // every row and the selection as the reader left them, PTT's cursor
  // unknown (it may rest on the row), presented for the page revealed to
  // hand over to.
  _resumeLeft: function(open) {
    if (this._open !== open || this.state !== 'opening') return;
    this._open = null;
    this._locatedOpen = null;
    this.state = 'active';
    this._resumeInPlace(null, { preserveSelection: true });
    this._presented();
  },

  // The tapped article was not opened (#362). Before Enter went out nothing
  // else was sent: the list stays as the reader sees it, every row and the
  // selection as they were, and says why. PTT that stopped answering, or an
  // Enter PTT did not answer with the article, leaves PTT's screen unknown:
  // the open failed, and the list waits for a refresh (#158).
  _openNotLocated: function(result) {
    if (this.state !== 'opening') return;
    if (result.stoppedAt === 'act' || result.reason === NOT_ARRIVED.TIMEOUT) return this._openFailed();
    const reason = result.reason;
    this._core.articleGestures?.dropPendingLayer();
    this.state = 'active';
    this._resumeInPlace(null, { preserveSelection: true });
    // A newer route took PTT, or the connection went: their own paths tell.
    if (reason === NOT_ARRIVED.SUPERSEDED || reason === NOT_ARRIVED.DISCONNECTED) return;
    if (!this._view.flashListHint) return;
    if (reason === NOT_ARRIVED.GONE) {
      this._view.flashListHint(i18n('stack_articleGone'), 4000);
      return;
    }
    // Twin articles nothing told apart (article_position.js): expected, not a bug.
    if (reason === NOT_ARRIVED.AMBIGUOUS) {
      this._view.flashListHint(i18n('list_articleTwins'), 4000, HINT_ERROR);
      return;
    }
    reportBug(this._core, 'articleList', 'openNotLocated', { locate: reason, stoppedAt: result.stoppedAt || null });
    this._view.flashListHint(i18n('list_articleNotLocated'), 4000, HINT_ERROR);
  },

  // PTT's entry at the jumped-to number is not the tapped article (author or
  // title differ): the list changed underneath. Unknown identities never block.
  _landedOtherArticle: function(landed, wantKey) {
    if (!landed || !wantKey) return false;
    const got = articleIdentity(landed.rowTexts && landed.rowTexts[landed.curY]);
    return !!got && got !== wantKey;
  },

  // Nothing is opened: stay on the list as the reader sees it, every row and
  // the selection as they were (#359), and say why. PTT's cursor rests on
  // another article than the row of its number: it counts as unknown.
  _openMismatched: function(landed, hint) {
    this._core.articleGestures?.dropPendingLayer();
    this.state = 'active';
    this._resumeInPlace(landed, { preserveSelection: true });
    this._serverNum = null;
    if (this._view.flashListHint)
      this._view.flashListHint(hint || '列表已更新：這個位置已經不是剛剛點的文章', 4000);
  },

  // The selected row of a gem directory (#325), as gem_list.parseGemListRow
  // reads it ({ num, dir, title, … }), or null.
  selectedGemRow: function() {
    if (!this.isGemList() || this._selectedNum == null) return null;
    const idx = (this._termBuf.listLineNums || []).indexOf(this._selectedNum);
    return idx >= 0 ? parseGemListRow(this._termBuf.listLines[idx]) : null;
  },

  // The page route is about to open a digest item (#325, PageRoute's digest
  // steps) from the directory `key`: the item is read over that directory
  // (_handoffArticle), so it stays read-only (gemArticleShown). Null: that
  // open did not arrive, and no item is read over the directory.
  noteGemRoute: function(key) {
    if (key == null) this._externalGemKey = null;
    else if (this.returningFromExternal() && isGemListKey(key)) this._externalGemKey = key;
  },

  // PTT opened the gem directory the reader tapped (#325): the list is
  // rebuilt from it, a list of its own, as any landing resumes it.
  _enterGemDirectory: function(landed, title) {
    if (this.state !== 'opening') return;
    this._openedNum = null;
    this._setLoading(false);
    this.state = 'functionMode';
    this._renderMode = 'frozen';
    this._core.navigationStack?.gemDirectoryEntered?.(title);
    this._resumeFromLanding(landed);
  },

  _openFailed: function() {
    // The article already took over, or the list was left: nothing to fail.
    if (this.state === 'suspended' || this.state === 'idle') return;
    // Left by a Back meanwhile (#453): the list revealed says PTT did not follow.
    if (this._open?.pending) return this._endLeftOpen(this._open, false);
    this._core.articleGestures?.dropPendingLayer();
    this._fail('開啟文章失敗');
  },

  // Article open confirmed: hand the screen to the article renderers. The
  // buffer maps are KEPT — coming back re-seeds from the server's landing
  // (suspended → clean-list → resume-buffer), no saved anchors needed (v5/M4).
  _handoffArticle: function() {
    // An external sequence over a mail that ends on an article (the compose
    // page's mail reply reopening its mail, #230) brings back a mail read from
    // the mailbox: the list waits under it as when the reader opened it
    // (isMailList, easy_reading._readingMail). Its rows are not trusted (the
    // sequence cleared the board name for that), but which list it is, is
    // known: PTT can only reopen a mail from the mailbox.
    const held = this._holdReason === 'external' || this._holdReason === 'passthrough';
    if (this._externalFromMail && held && this._boardName == null)
      this._boardName = MAIL_LIST_KEY;
    // A gem item opened by the page route (#325, noteGemRoute) is read
    // over its directory, as when the reader opened it there.
    if (this._externalGemKey && held && this._boardName == null)
      this._boardName = this._externalGemKey;
    this._externalFromMail = false;
    this._externalGemKey = null;
    this._externalHeld = null;
    this._dropPendingViewport('article');
    this._holdReason = null; // context change: the article releases the hold
    this._cancelResumeProbe();
    this._setLoading(false);
    this._serverNum = null;
    this._breakChain();
    this._prunePivotOverride = undefined; // flush is silent — reset here
    this._queue.flush();
    this._renderMode = 'native';
    this._view.showCursor();
    // Paint the article: the article easy reading's own settled edge fires on
    // the same settle (pageStateSettled precedes screenSettled) — when it is
    // off, this force paints the plain native article.
    this._forceRedraw();
  },

  // Switch to the native LIVE mirror. `facts` present = the reducer's settle
  // catch-all routed us here (T4 non-solicited / misclassification) — v5
  // failures are VISIBLE: show a banner naming why (waterball fingerprint gets
  // the specific wording). facts null = an explicit entry (airlock consent,
  // internal callers) — no banner.
  // opts.hold: 'passthrough'（預設，靜置後自動回好讀）| 'external'（永不自動解除）。
  _enterFunctionMode: function(facts, opts) {
    this._externalResumeNotice = null;
    this._layerBoard = null;
    this._externalFromMail = false;
    this._externalGemKey = null;
    this._externalHeld = null;
    // 閱讀紀錄凍結：下面會清掉看板身分、鏡像期間也沒有列表視口 ⇒ 之後任何人問
    // 「使用者在看哪裡」都拿這一刻的視野（reading_record.freeze）。
    const pos = this.readingPosition();
    if (pos) recordFor(this._core).freeze('list', pos);
    this._cancelScroll(); // 原生鏡像沒有捲動視口，排隊中的 reveal 要作廢
    this._holdReason = (opts && opts.hold) || 'passthrough';
    this._setLoading(false);
    this._serverNum = null; // native excursion: the cursor goes wherever
    // Native excursion = the LISTING is no longer trusted either: any native
    // key can rewrite the list's content/number space (Z 推文數、a 作者、`/`
    // 搜尋… MODE_SELECT numbers are an independent space, §8). Clearing the
    // board name forces the returning clean-list settle down the rebuild
    // branch — resume-buffer alone would merge stale rows into the new list
    // (movie 板多輪搜尋混雜、點舊序號開文 timeout，2026-07-10).
    this._boardName = null;
    // Same reason: after a native excursion the post that gets opened may not be
    // the one we last opened ourselves (the cursor moved without us).
    this._openedNum = null;
    this._breakChain();
    this._prunePivotOverride = undefined; // flush is silent — reset here
    // A scoped owner releases only its own commands after this native state
    // is fully installed, so another queued owner is not flushed or overwritten.
    if (!opts?.preserveQueue) this._queue.flush();
    this._renderMode = 'native';
    this._view.showCursor();
    this._forceRedraw();
    // 停泊當下就排一次探針：使用者按完鍵之後可能再也不動（畫面靜止不會有 settle）。
    this._scheduleResumeProbe();
    if (facts && this._view.flashListHint) {
      this._view.flashListHint(
        (messageOnSettle(facts)
          ? '收到水球／廣播，已切至原生模式'
          : '畫面偏離列表格式，已切至原生模式') + NATIVE_RESUME_HINT,
        4000,
        HINT_ERROR
      );
    }
  },

  // A failed check (#158): a timeout, a cursor that does not match the chosen
  // row, a list that changed. The reader stays on the page at its reading
  // position with a message, the event is logged as a bug, and nothing more is
  // sent to PTT until pull-to-refresh retries (retry). `opts.message` replaces
  // the default message.
  // `opts.silent`: no notice and no bug of its own (an open a Back left,
  // whose revealed layer tells).
  _fail: function(reason, opts) {
    if (this.failed()) return;
    this._leaveHandoff = null;
    if (!opts?.silent) reportBug(this._core, 'articleList', reason, {
      state: this.state,
      inFlight: this._queue.inFlightKind || null
    });
    const message = (opts && opts.message) || reason + RETRY_HINT;
    if (this._renderMode === 'native') {
      // No page of ours is on screen to keep.
      if (this._view.flashListHint) this._view.flashListHint(message, 4000, HINT_ERROR);
      this.state = 'functionMode';
      this._enterFunctionMode(null, opts);
      return;
    }
    if (this._frozenWatchdog) clearTimeout(this._frozenWatchdog);
    this._frozenWatchdog = null;
    this._frozenStepBudgetMs = 0;
    const pos = this.readingPosition();
    if (pos) recordFor(this._core).freeze('list', pos);
    this.state = 'functionMode';
    this._holdReason = 'failed';
    this._cancelResumeProbe();
    this._cancelScroll();
    this._breakChain();
    this._prunePivotOverride = undefined; // flush is silent — reset here
    // What PTT shows is no longer known: the retry rebuilds from it.
    this._boardName = null;
    this._openedNum = null;
    this._serverNum = null;
    if (!opts?.preserveQueue) this._queue.flush();
    this._renderMode = 'frozen';
    this._setLoading(false);
    this._view.hideCursor();
    this._forceRedraw();
    if (this._view.flashListHint && !opts?.silent && !this._core.navigationStack?.handoff?.speaksForPageLeft())
      this._view.flashListHint(message, 4000, HINT_ERROR);
  },

  // The page is held after a failed check, waiting for pull-to-refresh.
  failed: function() {
    return this.state === 'functionMode' && this._holdReason === 'failed';
  },

  // Pull-to-refresh after a failure. Ctrl-L only makes PTT repaint what it
  // shows (no change on its side); that screen then decides the page through
  // the ordinary settle: a list rebuilds, an article opens. A screen neither
  // fails again when the frozen render times out.
  // A box PTT still waits on (a refusal left by a failed landing, #206) takes
  // its dismissing key instead: Ctrl-L cannot close it (screen_dismiss.js).
  retry: function() {
    if (!this.failed()) return false;
    const self = this;
    // PTT may still show a page's own screen (pageHold), which Ctrl-L would
    // open as an article: that page brings it back to the list first.
    const page = this._heldPage;
    if (page?.goHome && this.pageHeld(page)) {
      this._setLoading(true);
      page.goHome(function({ ok }) {
        self._setLoading(false);
        if (!ok) return void self._view.flashListHint?.(FAILED_KEY_HINT, 4000, HINT_ERROR);
        self._heldPage = null;
        self.retry();
      });
      return true;
    }
    const box = resolveDismiss({
      lastRowText: this._termBuf.getRowText(this._termBuf.rows - 1, 0, this._termBuf.cols),
      cursorOnInputField: !!this._termBuf.isCursorOnInputField?.()
    });
    this._holdReason = null;
    this._setLoading(true);
    this._armFrozenWatchdog();
    this._enqueue({
      keys: box ? box.bytes : '\f',
      fullRepaint: !!box,
      kind: 'list-retry',
      expect: function() {
        return true;
      },
      onDone: function() {},
      onFail: function() {
        self._fail('重新整理逾時');
      }
    });
    return true;
  },

  // What a swallowed key is told while the list owns the wire.
  _busyText: function() {
    return this.failed() ? FAILED_KEY_HINT : '好讀列表：指令處理中，請稍候…';
  },

  // Reusable "loading" indicator (v5 contract #4): shown while a serialized
  // transaction freezes the render, and while a demand prefetch is filling
  // past a window edge the user is pressing against. View-optional (tests).
  _setLoading: function(on) {
    if (!!on !== !!this._loadingShown) this._diag('listSession.loading', { on: !!on });
    this._loadingShown = !!on;
    if (this._view.setListLoading) this._view.setListLoading(on);
  },

  resizeContext: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer' ||
        !this._engageEligible() || !this._boardName || !this._termBuf.listLines?.length) return null;
    return { board: this._boardName, mode: this._selectMode ? 'select' : 'plain' };
  },

  waitingToResize: function() {
    return this.state === 'opening' || this._renderMode === 'frozen' ||
      !!this._core.navigationStack?.handingOff;
  },

  beginResize: function(timeoutMs) {
    this._freezeForTransaction();
    this._frozenStepBudgetMs = timeoutMs;
    this._armFrozenWatchdog();
  },

  // Install the final session state before releasing the scoped wire owner.
  // Restore its bookmark before presenting the page, then let another queued
  // resize take priority over background loading.
  endResize: function(outcome, facts, { bookmark, continueResizing }) {
    if (this._frozenWatchdog) clearTimeout(this._frozenWatchdog);
    this._frozenWatchdog = null;
    this._frozenStepBudgetMs = 0;
    if (outcome === 'done') this._resumeAfterResize(facts);
    else if (this._renderMode === 'frozen' && this.state !== 'idle' && this.state !== 'suspended') {
      this.state = 'functionMode';
      if (outcome === 'fail')
        this._fail('列表未能適應新的畫面尺寸', { preserveQueue: true, message: i18n('listResize_failed') });
      else this._enterFunctionMode(null, { preserveQueue: true });
    }
    this._queue.flushKind('list-resize');
    recordFor(this._core).end(bookmark, outcome);
    if (outcome === 'done') this._presented();
    if (!continueResizing()) this._maybeFill();
  },

  _resumeAfterResize: function(facts) {
    this.state = 'active';
    this._anchorOverride = true;
    this._resumeInPlace(facts, { preserveSelection: true });
  },

  // Back from an article with no live layer of the list: the list keeps its
  // rows (#359), and the article read, the one PTT's cursor rests on, shows
  // read on the row held for it, found by identity.
  _markLandedRead: function(facts) {
    const r = facts && facts.curY;
    if (r == null || r < 3 || r > facts.rows - 2 || !facts.rowTexts) return;
    this._view.markListRowRead?.(facts.rowTexts[r] || '', facts.nums ? facts.nums[r] : null);
  },

  // The reader saw PTT's page in the native mirror: the list shows it, its
  // rows replacing the rows of their numbers (held_list.js, #359).
  _resumeBuffer: function(facts) {
    this._view.releaseListRows?.('article');
    this._view.showPttListPage?.();
    this._holdReason = null;
    this._cancelResumeProbe();
    this._resumedAt = performance.now(); // 不變量 N4：殘餘幀不得打到 active 的 catch-all
    this._breakChain();
    this._renderMode = 'buffer';
    this._setLoading(false);
    this._view.hideCursor();
    this._serverNum = facts ? facts.cursorRowNum : null;
    if (facts && facts.cursorRowNum != null) {
      // Adopt the native screen's cursor AND window top so the buffer render
      // shows exactly the page the user just saw in the mirror (native parity:
      // the mode switch itself must be invisible).
      this._selectedNum = facts.cursorRowNum;
      this._selectedPinnedKey = null;
      // 錨的三個欄位是一組，重設要一起（同 _seedAnchors）。
      this._topNum = null;
      this._topPinnedKey = null;
      this._scrollFrac = 0;
      // 這一幀的錨由這次 action 指定，不從 DOM 擷取——同 _requestEnd/_requestHome。
      // 少了它，緊接著的 _forceRedraw 會讓 captureScrollAnchor 拿**還沒掛回 DOM
      // 的視口**（scrollTop 恆 0）覆寫掉下面剛採用的落點（退文後視野跑掉）。
      this._anchorOverride = true;
      for (let r = 3; r <= facts.rows - 2; ++r) {
        if (facts.nums[r] != null) {
          this._topNum = facts.nums[r];
          break;
        }
      }
      for (let r = 3; r <= facts.rows - 2; ++r) {
        const t = facts.rowTexts[r] || '';
        if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
          this._edgeDown = true;
          break;
        }
      }
      this._armLandingFit(facts);
    }
    this._forceRedraw();
  },

  // 記下原生落點頁的最後一列（有編號＝num，置底列＝pinned key）。見 _landingFit。
  _armLandingFit: function(facts) {
    this._landingFit = null;
    for (let r = facts.rows - 2; r >= 3; --r) {
      if (facts.nums[r] != null) {
        this._landingFit = { num: facts.nums[r], pinnedKey: null };
        return;
      }
      const t = facts.rowTexts[r] || '';
      if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
        this._landingFit = { num: null, pinnedKey: pinnedRowKey(t) };
        return;
      }
    }
  },

  // 消費 _landingFit：卡片模式一屏只放 _pageRows() 筆，原生頁頂端當錨會讓頁底的
  // 游標（進板＝最新文章）落在視口外。桌機原生頁恰好一屏 ⇒ landingTopPos 回原錨。
  _applyLandingFit: function(seq) {
    const lf = this._landingFit;
    if (!lf) return;
    this._landingFit = null;
    const top = this._anchorPos(seq);
    if (top === -1) return;
    const nums = this._termBuf.listLineNums || [];
    let last = -1;
    if (lf.num != null) {
      const abs = nums.indexOf(lf.num);
      if (abs !== -1) last = seq.indexOf(abs);
    } else {
      for (let i = seq.length - 1; i >= 0; --i)
        if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === lf.pinnedKey) {
          last = i;
          break;
        }
    }
    // 頁底那列被黑名單隱藏／門控拿掉 ⇒ 至少保證游標看得到。
    const cursor = this._cursorPos(seq);
    const pos = landingTopPos({
      topPos: top,
      cursorPos: cursor,
      lastPos: last === -1 ? cursor : Math.max(last, cursor),
      pageRows: this._pageRows()
    });
    if (pos !== top) this._setAnchorPos(seq, pos, 0);
  },

  // Every command of the list session's goes through here, marked as its own.
  _enqueue: function(cmd) {
    cmd.owner = LIST_QUEUE_OWNER;
    this._queue.enqueue(cmd);
  },

  _cleanup: function() {
    this._core.listResize?.cancel();
    this._leaveHandoff = null;
    this._externalResumeNotice = null;
    this._cancelScroll();
    this._holdReason = null;
    this._cancelResumeProbe();
    this._serverNum = null;
    if (this._frozenWatchdog) {
      clearTimeout(this._frozenWatchdog);
      this._frozenWatchdog = null;
    }
    this._breakChain();
    // Only the list session's own commands: a transaction another owner runs
    // through the menu that ended the list (the mailbox jump's space over
    // PTT's notice, a page route's steps, #325) goes on.
    this._queue.flushOwner(LIST_QUEUE_OWNER);
    this._setLoading(false);
    this._selectMode = false;
    if (this._view.hideListOverlay) this._view.hideListOverlay();
    this._renderMode = 'native';
    this._boardName = null;
    this._layerBoard = null;
    this._selectedNum = null;
    this._openedNum = null;
    this._selectedPinnedKey = null;
    this._topNum = null;
    this._topPinnedKey = null;
    this._scrollFrac = 0;
    this._dropPendingViewport('cleanup');
    this._returnToPlace = false;
    this._endViewportHold();
    this._userListResync = null;
    this._userListReturn = null;
    // 真的離開看板了：身後的列表紀錄跟著作廢。
    recordFor(this._core).takeBehindList();
    this._seqCache = null;
    this._edgeUp = false;
    this._edgeDown = false;
    this._newerBelow = false;
    this._stallUp = false;
    this._stallDown = false;
    this._unanswered.reset();
    this._fillPages = 0;
    this._lastReadTitle = null;
    this._prunePivotOverride = undefined;
    this._externalHeld = null;
    this._view.resetListAccumulation();
    this._termBuf.listLines = [];
    this._termBuf.listLineNums = [];
    this._view.showCursor();
    this._forceRedraw();
  },

  // ---- window navigation ------------------------------------------------------

  // 渲染後畫面裡 body 從第幾列開始。**滑鼠座標鏈一律問 session、不要自己挑常數**
  // ——看板列表的 header 是另一個常數（BRD_HEADER_ROWS，語意不同、刻意各自宣告），
  // 而 clientToPos／onListMouseMove 兩條路兩種列表共用。呼叫端挑常數就會在「其中
  // 一邊改版」時靜默連坐（點進錯的看板、hover 落在錯的列）。
  headerRows: function() {
    return LIST_HEADER_ROWS;
  },

  // The window's body row count: the native list body (rows 3..rows-2 on a
  // 24-row screen = 20 entries, pttbbs p_lines).
  _bodyRows: function() {
    return this._termBuf.rows - 4;
  },

  // The navigable sequence: every absolute listLines index (deleted and
  // blacklisted articles are rows too, #366), pinned tail gated behind a
  // confirmed bottom edge (native parity: 置底文 exist only on the board's last
  // page).
  //
  // 記憶化：原生捲動下每個 scroll 事件都要換算一次位置＋判 demand ⇒ 不快取就是
  // 每幀重算整份（緩衝上限 MAX_LIST_ROWS=300）。失效判準全是**參考比對**：
  // `listLines`/`listLineNums` 由 flattenListBuffer 每次產生新陣列
  // （term_view.accumulateListLines），只換不改。`_edgeDown` 是 pinned 門控的輸入
  // ⇒ 一併入 key。
  _sequence: function() {
    const buf = this._termBuf;
    const nums = buf.listLineNums || [];
    const lines = buf.listLines || [];
    const c = this._seqCache;
    if (
      c &&
      c.lines === lines &&
      c.nums === nums &&
      c.len === lines.length &&
      c.numLen === nums.length &&
      c.edgeDown === this._edgeDown
    )
      return c.seq;
    const seq = windowVisibleSequence(lines.map((l, i) => i), nums, this._edgeDown);
    this._seqCache = {
      lines: lines,
      nums: nums,
      // 長度一併入 key：參考比對擋不掉「就地 push/splice」，而快取失效失敗是靜默的
      // （畫面停在舊序列、demand 不觸發）。長度是零成本的第二道網。
      len: lines.length,
      numLen: nums.length,
      edgeDown: this._edgeDown,
      seq: seq
    };
    return seq;
  },

  // 游標（`>`）落在序列的第幾個位置。選取以**內容**為身分（序號／置底 title
  // key），所以 prepend/evict 都不會移動它。
  //
  // 2026-08-30 起游標與捲動位置**解耦**（網頁式語意）：捲動不動游標、游標也不再
  // 被視窗推著走。舊的 normalizeListWindow（視窗以游標重錨）因此從 render 路徑
  // 退場——那條耦合正是 v1–v4 混合模型失敗的接縫（research doc §4）。
  _cursorPos: function(seq) {
    if (!seq.length) return -1;
    const cursorAbs = this._resolveSelectedIndex();
    const cursor = seq.indexOf(cursorAbs);
    if (cursor !== -1) return cursor;
    // Selection lost (evicted / pinned re-gated): snap to the nearest
    // surviving row, same rule as moveListSelection.
    const snapped = moveListSelection(seq, cursorAbs, 0);
    return snapped === -1 ? seq.length - 1 : seq.indexOf(snapped);
  },

  // 捲動錨（視口頂端那一列）落在序列的第幾個位置。-1＝錨遺失（那一列被 evict／
  // 被黑名單隱藏／pinned 重新門控）。
  _anchorPos: function(seq) {
    if (!seq.length) return -1;
    const nums = this._termBuf.listLineNums || [];
    if (this._topNum != null) {
      const abs = nums.indexOf(this._topNum);
      if (abs !== -1) {
        const p = seq.indexOf(abs);
        if (p !== -1) return p;
      }
    } else if (this._topPinnedKey != null) {
      for (let i = 0; i < seq.length; ++i) {
        if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === this._topPinnedKey)
          return i;
      }
    }
    return -1;
  },

  // 作廢待還原的錨。reason 進 debug 錄製檔（listSession.viewportRestore），「有時不會
  // 捲回閱讀位置」這類回報才看得出它是被誰丟掉的（不變量 7f）。
  _dropPendingViewport: function(reason) {
    if (!this._pendingViewport) return;
    this._diag('listSession.viewportRestore', {
      action: 'dropped',
      reason: reason,
      topNum: this._pendingViewport.topNum
    });
    this._pendingViewport = null;
  },

  // 回好讀的 rebuild 之前：這次落地還是發起交易的那個情境嗎？同板＋真游標仍停在
  // 發起的那一篇 ⇒ 編號空間沒變、錨仍然有效，保留待還原；否則（使用者在原生鏡像
  // 裡自己移動過、換了板）丟棄，走 _seedAnchors 採用落點的舊行為。
  _adoptPendingViewport: function(facts) {
    // 沒有交易留下的錨 ⇒ 看「身後的列表」（文章裡的外部導覽留下的，一次性）。
    if (!this._pendingViewport) {
      const behind = recordFor(this._core).takeBehindList();
      if (behind) this._setPendingViewport(behind);
    }
    const p = this._pendingViewport;
    if (!p) return;
    const record = {
      board: p.boardName,
      mode: p.mode,
      cursorNum: p.cursorNum,
      matchBoardOnly: p.matchBoardOnly
    };
    const landing = facts
      ? { board: facts.boardName, mode: listModeOf(facts), cursorNum: facts.cursorRowNum }
      : null;
    if (!listRecordMatches(record, landing)) this._dropPendingViewport('mismatch');
    else {
      p.adopted = true;
      this._diag('listSession.viewportRestore', { action: 'adopted', topNum: p.topNum });
    }
  },

  // 每次重繪（applyScrollAfterRender）：待還原的錨已經進緩衝了就套用並清掉；
  // 還沒（rebuild 的緩衝只有落點那一頁，錨可能在上一頁）就維持現況等補頁
  // （_maybeFill 會為它往上補）。只在 active+buffer 才消費——原生鏡像期間的重繪
  // 沒有列表視口。逾時或已到頂仍找不到 ⇒ 丟棄，免得很久以後某次補頁突然把
  // 畫面拉走。
  //
  // 「進緩衝」還不夠，還要**捲得到**：rebuild 後緩衝只有一頁，錨列即使在裡面，
  // 下方列數不夠時 scrollTop 會被 maxScrollTop 夾住，下一次重繪的
  // captureScrollAnchor 就從 DOM 把錨改寫成夾住後的那一列 ⇒ 等於沒還原。所以捲不到
  // 就繼續等補頁；已確認到底（_edgeDown）時才接受夾住（原生也只能停在那裡）。
  _tryApplyPendingViewport: function(seq, rowH, maxScrollTop) {
    const p = this._pendingViewport;
    const verdict = this._pendingViewportVerdict(seq, rowH, maxScrollTop);
    if (verdict === 'apply') {
      this._topNum = p.topNum;
      this._topPinnedKey = p.topPinnedKey;
      this._scrollFrac = p.scrollFrac || 0;
      this._diag('listSession.viewportRestore', { action: 'applied', topNum: p.topNum });
      this._pendingViewport = null;
    } else if (verdict === 'drop') this._dropPendingViewport('lost');
  },

  // Where the restore of the pending viewport stands (_tryApplyPendingViewport):
  // 'apply' (its top row is read in and the list scrolls to it), 'wait' (rows
  // still to read), 'drop' (it will not come) or null (none to apply here).
  _pendingViewportVerdict: function(seq, rowH, maxScrollTop) {
    const p = this._pendingViewport;
    // adopted：一定要等 rebuild 驗證過才套用。同一次 resume 的 'resume-buffer'
    // 先重繪一次，那時緩衝還是切原生之前的舊內容、錨找得到 ⇒ 在那裡消費掉的話，
    // 緊接著的 rebuild 清空緩衝＋_seedAnchors 又把錨蓋回 PTT 分頁頂端。
    if (!p || !p.adopted) return null;
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    const pos = this._pendingTopPos(seq);
    const frac = p.scrollFrac || 0;
    if (pos !== -1 && (this._edgeDown || this._unanswered.down || pos * rowH + frac <= maxScrollTop)) return 'apply';
    // 到頂了還不在緩衝（被黑名單藏掉之類）＝不會再出現；逾時＝不要在很久以後拉畫面。
    if ((pos === -1 && (this._edgeUp || this._unanswered.up)) || Date.now() - p.at > PENDING_VIEWPORT_MAX_MS) return 'drop';
    return 'wait';
  },

  // A post or a new mail returns the list rebuilt from PTT's page, which holds
  // the reader's place only once the rows around it are read in (#366). Drawn
  // at once, the list would show PTT's landing page and move to the reader's
  // place a moment later. While the screen still shows the list as the reader
  // left it, the rebuild keeps that picture instead (holdsForViewport).
  _startViewportHold: function() {
    const back = this._returnToPlace;
    this._returnToPlace = false;
    this._endViewportHold();
    const p = this._pendingViewport;
    const screen = this._screen();
    if (!back || !p || !p.adopted || !screen?.hasListViewport?.()) return;
    const self = this;
    this._viewportHold = {
      until: performance.now() + VIEWPORT_HOLD_MAX_MS,
      // The hold ends on a frame: with PTT silent, this one draws the list.
      timer: setTimeout(function() {
        if (!self._viewportHold) return;
        self._viewportHold.timer = null;
        self._forceRedraw();
      }, VIEWPORT_HOLD_MAX_MS)
    };
    this._diag('listSession.viewportHold', { action: 'start', topNum: p.topNum });
  },

  _endViewportHold: function() {
    const hold = this._viewportHold;
    if (!hold) return;
    if (hold.timer) clearTimeout(hold.timer);
    this._viewportHold = null;
    this._diag('listSession.viewportHold', { action: 'end' });
  },

  // Whether the list's frame is held back (term_view's buffer branch): rows
  // are read in, nothing is drawn, and the screen keeps the list as the
  // reader left it, until the reader's place is in the rows and the frame
  // drawn shows it at once. Ends when the place is reached or given up, or
  // after VIEWPORT_HOLD_MAX_MS.
  holdsForViewport: function() {
    if (!this._viewportHold) return false;
    const rowH = this._rowHeight();
    const seq = this._sequence();
    const verdict = this._screen() && rowH > 0 && seq.length
      ? this._pendingViewportVerdict(seq, rowH, this._maxScrollTop())
      : null;
    if (verdict === 'wait' && performance.now() < this._viewportHold.until) return true;
    this._endViewportHold();
    return false;
  },

  // 待還原的錨（已驗證）現在在序列的第幾個位置；-1＝沒有／還沒進緩衝。
  _pendingTopPos: function(seq) {
    const p = this._pendingViewport;
    if (!p || !p.adopted) return -1;
    const nums = this._termBuf.listLineNums || [];
    if (p.topNum != null) {
      const abs = nums.indexOf(p.topNum);
      return abs === -1 ? -1 : seq.indexOf(abs);
    }
    if (p.topPinnedKey == null) return -1;
    for (let i = 0; i < seq.length; ++i)
      if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === p.topPinnedKey)
        return i;
    return -1;
  },

  // 視口頂端的序列位置，含退路。demand 的水位判斷用它（原生捲動下 scroll 事件
  // 會持續把錨更新成 DOM 的實況，所以這是純狀態讀取、不碰 DOM）。
  _viewportTopPos: function(seq) {
    const p = this._anchorPos(seq);
    if (p !== -1) return p;
    return Math.max(0, this._cursorPos(seq));
  },

  // 翻頁的基準位置。動畫還在飛時要用**動畫的終點**而不是中間值 —— 否則連按
  // PgUp 的第二次只會從半路再翻一頁，距離不足（使用者感受：翻不動／卡卡的）。
  _navTopPos: function(seq) {
    const a = this._scrollAnim;
    const rowH = this._rowHeight();
    if (a && rowH > 0) {
      const p = Math.round(a.px / rowH);
      if (p >= 0 && p < seq.length) return p;
    }
    return this._viewportTopPos(seq);
  },

  // 把序列位置寫回**內容錨**（序號／置底 key）＋列內 px 偏移。錨活得過 prepend
  // 與 evict，位置活不過 —— 這就是不變量 6 在原生捲動下的形式。
  _setAnchorPos: function(seq, pos, frac) {
    if (!seq.length) return;
    const nums = this._termBuf.listLineNums || [];
    const p = Math.max(0, Math.min(pos, seq.length - 1));
    const abs = seq[p];
    this._topNum = nums[abs];
    this._topPinnedKey = this._topNum == null ? this._pinnedKeyAt(abs) : null;
    this._scrollFrac = frac || 0;
  },

  // 游標寫回內容錨。
  _setCursorPos: function(seq, cursor) {
    if (!seq.length) return;
    const nums = this._termBuf.listLineNums || [];
    const c = Math.max(0, Math.min(cursor, seq.length - 1));
    const cursorAbs = seq[c];
    this._selectedNum = nums[cursorAbs];
    this._selectedPinnedKey =
      nums[cursorAbs] == null ? this._pinnedKeyAt(cursorAbs) : null;
  },

  // 排一次「把第 pos 列帶進視口」，由 applyScrollAfterRender 在重繪後消費
  // （render 之前算 scrollTop 沒有意義：序列長度還沒定案）。
  _scheduleReveal: function(pos, plan) {
    this._pendingReveal = { pos: pos, block: plan.block, behavior: plan.behavior };
  },

  // The viewport changed height under the list (the key panel opened or closed,
  // term_view.setKeyboardInset): redraw at the new height, keeping the cards where
  // they are. A selection that was in view and is now covered comes back into view
  // by the least scroll (#256); one the reader had scrolled away stays away.
  refitViewport: function() {
    const seq = this._sequence();
    const pos = seq.length ? this._cursorPos(seq) : -1;
    if (pos >= 0 && this._termBuf.listRenderMode === 'buffer' && !this._scrollAnim &&
        this._isPosVisible(seq, pos))
      this._scheduleReveal(pos, { block: 'nearest', behavior: 'auto' });
    this._forceRedraw();
  },

  // The render contract with term_view.buildListWindowLines(): 整段過濾後序列
  // （絕對 listLines 索引）＋游標那一列的絕對索引。body 不再是 20 格切片——
  // 全部畫出去，捲動交給瀏覽器。
  getListView: function() {
    const seq = this._sequence();
    if (!seq.length) return null;
    // The user list reads on toward the number its selection follows
    // (noteUserListPage): no card held is that user, so none is highlighted,
    // and the selection stays on the number (a query asks for nobody).
    if (this._userListFollowedNum() != null) return { seq: seq, cursorAbs: -1, cursorPos: -1 };
    const cursor = this._cursorPos(seq);
    // 每幀把游標寫回內容錨（snap 之後可能換了一列）。捲動錨**不在這裡寫**：它
    // 的真相源是 DOM 的 scrollTop，由 captureScrollAnchor 在重繪前擷取。
    this._setCursorPos(seq, cursor);
    return { seq: seq, cursorAbs: seq[cursor], cursorPos: cursor };
  },

  // ---- 原生捲動的錨定（render 前擷取 / render 後還原）-------------------------

  // 記下一個進行中的平滑捲動：目標那一列的**內容身分**＋當下算出的目標 px。
  _armScrollAnim: function(seq, pos, block, px) {
    const nums = this._termBuf.listLineNums || [];
    const abs = seq[Math.max(0, Math.min(pos, seq.length - 1))];
    const num = nums[abs];
    this._scrollAnim = {
      num: num,
      key: num == null ? this._pinnedKeyAt(abs) : null,
      block: block,
      px: px,
      at: Date.now()
    };
  },

  // 動畫目標那一列現在在序列的第幾個位置（補頁／evict 之後會位移）。-1＝不見了。
  _animTargetPos: function(seq) {
    const a = this._scrollAnim;
    if (!a) return -1;
    const nums = this._termBuf.listLineNums || [];
    if (a.num != null) {
      const abs = nums.indexOf(a.num);
      if (abs !== -1) return seq.indexOf(abs);
      return -1;
    }
    if (a.key == null) return -1;
    for (let i = 0; i < seq.length; ++i)
      if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === a.key) return i;
    return -1;
  },

  // 動畫到站了嗎（順便清掉）。逾時逃生門：使用者中途自己捲動會取消瀏覽器的
  // 動畫，那時永遠到不了目標。
  _scrollAnimSettled: function(px) {
    const a = this._scrollAnim;
    if (!a) return true;
    if (Math.abs(px - a.px) < 1 || Date.now() - a.at > SCROLL_ANIM_MAX_MS) {
      this._scrollAnim = null;
      return true;
    }
    return false;
  },

  // 重繪前：把 DOM 現在的 scrollTop 轉成內容錨。accumulate 會讓整段序列上下位移
  // （merge/evict/prune），位置留不住、錨留得住。
  captureScrollAnchor: function() {
    this._capturedAnchor = null;
    // The screen still shows the list the reader left, not these rows.
    if (this._viewportHold) return;
    if (this._anchorOverride) {
      // 這一幀的錨由 action 指定（開文落地／End/Home／re-seed），不從 DOM 擷取。
      this._anchorOverride = false;
      return;
    }
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    // 視口不在 DOM 上（剛從文章／原生鏡像回來，這一幀還沒把它掛回去）：detached
    // 節點的 scrollTop 恆為 0，那是「沒有資訊」不是「捲到最上面」。拿它當錨會把
    // 畫面丟回緩衝最舊那一列（使用者：退文後視野跑掉）。DOM 沒有意見的時候，
    // session 手上的錨就是唯一的真相。
    if (screen.hasListViewport && !screen.hasListViewport()) return;
    const rowH = this._rowHeight();
    if (!(rowH > 0)) return;
    const seq = this._sequence();
    if (!seq.length) return;
    // **動畫期間照樣擷取**：錨的意義是「現在顯示的是哪一列」，補頁時要靠它把
    // scrollTop 補償到新座標系（DOM 前置插入 N 列＝內容整體下移 N 列）。動畫的
    // 終點另外由 _scrollAnim 記著，兩者是不同的東西 —— 混為一談就是回捲。
    const t = topPosFromScrollTop({
      scrollTop: screen.getListScrollTop(),
      rowH: rowH
    });
    this._setAnchorPos(seq, t.pos, t.frac);
    // 重繪後用來分辨「錨上方多了幾列」與「位置本身被改了」（shiftOnlyDelta）。
    this._capturedAnchor = { pos: t.pos, num: this._topNum, key: this._topPinnedKey };
  },

  // How many rows PTT can still list above the first held row: its number - 1,
  // null when no held row has a number. Every list read here is numbered by
  // position from 1 (read.c#read_renderer shows the view index + 1, search
  // results included; the mail list is i_read too). The top reserve is capped
  // by it (list_scroll.listReservePx), as the board list's is, so a fast fling
  // uses the reserve up exactly at #1 instead of leaving blank space above it
  // (#255).
  _rowsAboveHeld: function() {
    const nums = this._termBuf.listLineNums || [];
    for (let i = 0; i < nums.length; ++i) {
      const n = nums[i];
      if (n != null) return n >= 1 ? n - 1 : null;
    }
    return null;
  },

  // Whether the first held row is the list's top: PTT found the top edge, or
  // row #1 is held. While false, rows above it are still to be read in, so the
  // viewport sitting at scrollTop 0 is only the blank top reserve (#278).
  topKnown: function() {
    if (this._edgeUp) return true;
    const above = this._rowsAboveHeld();
    // No numbered row held: nothing says rows are missing above.
    return above === null || above === 0;
  },

  // 重繪後：錨 → 新的序列位置 → scrollTop。接著消費 _pendingReveal。
  applyScrollAfterRender: function() {
    const screen = this._screen();
    if (!screen || !screen.setListScrollTop) return;
    const rowH = this._rowHeight();
    if (!(rowH > 0)) return;
    const seq = this._sequence();
    if (!seq.length) return;
    const B = this._bodyRows();
    const cap = this._capturedAnchor;
    this._capturedAnchor = null;
    if (screen.setListReserveTarget)
      screen.setListReserveTarget(listReservePx({
        edgeUp: this._edgeUp || this._unanswered.up,
        bodyRows: B,
        rowH: rowH,
        rowsAbove: this._rowsAboveHeld()
      }));
    const viewportPx = screen.getListViewportPx() || B * rowH;
    const maxScrollTop = maxScrollTopFor({
      len: seq.length,
      bodyRows: this._pageRows(),
      rowH: rowH,
      viewportPx: viewportPx
    });
    // 待還原的閱讀進度（使用者自己捲出來的視野）優先於落點調整。
    if (this._pendingViewport) this._landingFit = null;
    this._tryApplyPendingViewport(seq, rowH, maxScrollTop);
    this._applyLandingFit(seq);
    let pos = this._anchorPos(seq);
    if (pos === -1) {
      // 錨遺失（那一列被 evict／黑名單／pinned 門控拿掉）。退路：游標 → 0。
      // 這是新架構最可能靜默出錯的地方 ⇒ 留一則診斷（不變量 7f）。
      pos = Math.max(0, this._cursorPos(seq));
      this._diag('listSession.scrollAnchorLost', {
        topNum: this._topNum,
        fallbackPos: pos,
        len: seq.length
      });
      this._setAnchorPos(seq, pos, 0);
    }
    let top = anchorScrollTop({
      pos: pos,
      frac: this._scrollFrac,
      rowH: rowH,
      maxScrollTop: maxScrollTop
    });
    // 補償：把畫面定回「錨那一列」該在的地方。補頁／evict 讓序列整段位移時，
    // 這一步就是「畫面不跳」的全部（不變量 6）。動畫進行中也照做——動畫的中間值
    // 是舊座標系的，不補償就會瞬間跳過頭。
    //
    // **序列沒位移時一格都不准寫**：同步寫 scrollTop 會取消瀏覽器進行中的平滑捲動
    // （_cancelScroll 正是靠這個副作用停住畫面的）。列表每有一幀重繪就寫一次「與
    // 現值相同」的值 ⇒ 動畫被殺，而下面的 _scrollAnim 分支又因為「目標沒變」不重發
    // ⇒ 單按一次 PgUp 只要中途來一幀就捲到一半停住。
    const cur = screen.getListScrollTop ? screen.getListScrollTop() : top;
    // 純粹是錨上方多了／少了幾列（補頁、頂端 evict）⇒ 交給頂端保留區吸收，**不寫
    // scrollTop**：甩動中寫入會被 compositor 蓋掉（screen.js#absorbListShift）。
    const shift = shiftOnlyDelta({
      capturedPos:
        cap && cap.num === this._topNum && cap.key === this._topPinnedKey ? cap.pos : null,
      pos: pos,
      rowH: rowH,
      top: top,
      cur: cur
    });
    const absorbed = shift != null && !!screen.absorbListShift && screen.absorbListShift(shift);
    // More rows read in above than the reserve holds: the reserve goes and the
    // write below moves by the rest (#255).
    if (!absorbed && shift > 0 && screen.dropListReserve) screen.dropListReserve();
    // 吸收後 DOM 座標沒動 ⇒ 進行中的平滑動畫目標（內容座標）跟著位移，不必重發。
    // _lastScrollTop 同理（內容座標整段平移了 shift）——不跟上的話下一個 scroll 事件
    // 會被 _onScrollFrame 讀成「使用者往反方向捲」而偷送一次反向 demand。
    if (absorbed) {
      if (this._scrollAnim) this._scrollAnim.px += shift;
      this._lastScrollTop += shift;
    }
    const compensated = !absorbed && Math.abs(top - cur) >= 0.5;
    if (absorbed || compensated)
      this._diag('listSession.scrollApply', {
        cur: Math.round(cur),
        top: Math.round(top),
        pos: pos,
        capPos: cap ? cap.pos : null,
        shift: shift,
        absorbed: absorbed,
        topNum: this._topNum
      });
    if (compensated) {
      screen.setListScrollTop(top);
      // 程式化定位＝新的基準。不同步的話它引發的 scroll 事件會被 _onScrollFrame
      // 當成「使用者往這個方向捲」而偷送一次反方向 demand（退文回來必踩：
      // _cancelScroll 已把 _lastScrollTop 歸零）。平滑動畫**不**同步——它的中間
      // 幀是真的位移，方向要照常看得見。
      this._lastScrollTop = top;
    }

    const rv = this._pendingReveal;
    if (rv) {
      this._pendingReveal = null;
      const target = revealScrollTop({
        pos: rv.pos,
        scrollTop: top,
        rowH: rowH,
        viewportPx: viewportPx,
        maxScrollTop: maxScrollTop,
        block: rv.block
      });
      if (target !== top && rv.behavior === 'smooth') {
        screen.scrollListTo(target, 'smooth');
        this._armScrollAnim(seq, rv.pos, rv.block, target);
      } else {
        // instant：**一定要**寫一次，把上一發還在飛的平滑動畫殺掉（連發的第二發
        // 就是這條路；不寫的話舊動畫會繼續把畫面帶走＝放開後還在捲）。
        const hadAnim = !!this._scrollAnim;
        this._scrollAnim = null;
        if (target !== top || hadAnim) screen.scrollListTo(target, rv.behavior);
        this._lastScrollTop = target; // 同上：瞬時定位就是新的基準
        this._syncAnchorFromPx(seq, target, rowH);
      }
      return;
    }

    if (this._scrollAnim) {
      // 動畫還在飛：目標那一列可能被補頁往下推了，px 要跟著它重算，否則動畫會
      // 朝一個已經不對的位置飛（往回捲）。序列沒動時 target 不變 ⇒ 不重發。
      const tpos = this._animTargetPos(seq);
      if (tpos === -1) {
        this._scrollAnim = null; // 目標那一列不見了（evict／黑名單）⇒ 停在原地
        return;
      }
      const target = revealScrollTop({
        pos: tpos,
        scrollTop: top,
        rowH: rowH,
        viewportPx: viewportPx,
        maxScrollTop: maxScrollTop,
        block: this._scrollAnim.block
      });
      // compensated＝剛剛那次寫入已經把動畫殺了 ⇒ 即使目標 px 一樣也必須重發。
      if (compensated || Math.abs(target - this._scrollAnim.px) >= 1) {
        screen.scrollListTo(target, 'smooth');
        this._scrollAnim.px = target;
        this._scrollAnim.at = Date.now();
      }
      return;
    }

    // clamp 可能把位置往回拉（序列變短）⇒ 錨要跟著更新，否則下一幀又被拉一次。
    this._syncAnchorFromPx(seq, top, rowH);
  },

  // 停住捲動：作廢排隊中的 reveal 與 rAF，並**取消瀏覽器還在跑的平滑動畫**。
  //
  // `overflow:hidden` 只擋使用者輸入，不會取消已經排定的 `scrollTo({smooth})`
  // ⇒ 交易 frozen 之後畫面還會自己慢慢捲幾像素（實測 462 → 458）。把 scrollTop
  // 原值寫回去就能停住它（同步寫入會取消進行中的平滑捲動），位置一格都不動。
  // 呼叫點：交易凍結（_freezeForTransaction／_beginOpen／_beginOpenPinned）、
  // 切原生鏡像、cleanup。
  _cancelScroll: function() {
    this._pendingReveal = null;
    this._anchorOverride = false;
    this._landingFit = null;
    this._lastScrollTop = 0;
    this._scrollAnim = null;
    this._lastNavAt = 0; // 交易凍結後的第一發不該被誤判成連發
    const screen = this._screen();
    if (screen && screen.getListScrollTop && screen.setListScrollTop)
      screen.setListScrollTop(screen.getListScrollTop());
    if (this._scrollRaf != null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._scrollRaf);
      else clearTimeout(this._scrollRaf);
      this._scrollRaf = null;
    }
  },

  _syncAnchorFromPx: function(seq, px, rowH) {
    const t = topPosFromScrollTop({ scrollTop: px, rowH: rowH });
    this._setAnchorPos(seq, t.pos, t.frac);
  },

  _screen: function() {
    return (this._view && this._view.componentScreen) || null;
  },

  _diag: function(name, info) {
    const rec = this._core && this._core.debugRecorder;
    if (rec) rec.log(name, info);
  },

  // Local navigation (zero network when the rows are buffered), then directional
  // demand keeps two pages of headroom. Ops that need rows beyond a confirmed
  // edge go to the server (serverOp), exactly like native would.
  //
  // 游標與捲動**解耦**（2026-08-30，網頁式語意）：這裡只算「游標移到哪一篇」，
  // 畫面位置交給瀏覽器 —— 移完排一次 reveal，由 applyScrollAfterRender 用
  // scrollTo 把它帶進視野。兩類操作的基準不同，這是刻意的：
  //   ↑↓（游標相對操作）＝ 以游標為基準，且「本來就看得到」時只做最小的位移
  //   PgUp/PgDn/Home/End（視口操作）＝ 以**視口頂**為基準；游標被捲出視野時
  //     PgUp 若先瞬移回游標再翻一頁會很怪，而游標可見時與 read.c 語意一致。
  // serverOp 的判準一字未改（read.c:842-880 的邊界條件）。
  _moveSelection: function(op, opts) {
    const followed = this._userListFollowedNum();
    this._userListResync = null;
    this._userListReturn = null;
    const seq = this._sequence();
    if (!seq.length) return;
    const len = seq.length;
    const cursor = this._cursorPos(seq);
    const top = this._navTopPos(seq);
    let next;
    switch (op) {
      case 'up':
        if (followed != null) next = Math.max(this._userListPastPos(seq, followed - 1) - 1, 0);
        else if (cursor <= 0) {
          // read.c KEY_UP 在第一列 wrap 到 last_line（板尾）——板尾未確認就得先問。
          if (!this._edgeDown) return this._requestEnd();
          next = len - 1;
        } else next = cursor - 1;
        break;
      case 'down':
        if (followed != null) next = Math.min(this._userListPastPos(seq, followed), len - 1);
        else next = Math.min(cursor + 1, len - 1); // read.c KEY_DOWN：到底不 wrap
        break;
      case 'pgup':
        next = Math.max(0, top - this._pageRows());
        break;
      case 'pgdn':
        // read.c 允許 over-scroll（top 越過 maxTop、下面全是空白列）；這裡照 web
        // 慣例夾住（v5 合約允許偏離 read.c，見 docs/easy-reading-list.md）。
        next = Math.min(top + this._pageRows(), len - 1);
        break;
      // Home/End 一律走 server（原生鍵直通，2026-09-05 使用者決定）。以前只在
      // 「該方向的板邊還沒確認」時才發交易，其餘本地瞬移 —— 那讓落點取決於
      // _edgeUp/_edgeDown 這兩個推導旗標，一旦被誤設成 true，End 只會跳到 buffer
      // 末列而不是板尾。原生鍵沒有這個狀態相依（read.c:893-902 KEY_END → last_line，
      // 含置底文）。代價是每次一趟 round-trip（實測 ~100ms）。
      case 'home':
        return this._requestHome();
      case 'end':
        return this._requestEnd();
      default:
        return;
    }
    const wasVisible = this._isPosVisible(seq, cursor);
    // 連發（按住鍵的自動重複／連續滾輪刻度）＝這次不做動畫。瀏覽器的 programmatic
    // 平滑捲動不保留速度，比它快的按鍵只會讓畫面一直從曲線起點重跑（見 revealPlan）。
    // e.repeat 給第一發、時間差給其餘來源，兩者缺一不可。
    const now = Date.now();
    const repeat = !!(opts && opts.repeat) || now - this._lastNavAt < NAV_BURST_MS;
    this._lastNavAt = now;
    this._setCursorPos(seq, next);
    this._scheduleReveal(
      next,
      revealPlan(op, {
        wasVisible: wasVisible,
        reducedMotion: prefersReducedMotion(),
        repeat: repeat
      })
    );
    this._forceRedraw();
    const direction = op === 'up' || op === 'pgup' || op === 'home' ? -1 : 1;
    this._unanswered.noteScroll();
    this._maybeDemand(direction);
    // 到邊讀取中 (v5/M4): the cursor is pressed against the buffer edge, more
    // rows exist server-side, and a prefetch is in flight (the demand above or
    // an earlier chain) — show the loading indicator until rows arrive
    // (prefetch onDone/markEdge clear it).
    const atEdge = direction > 0 ? next === len - 1 : next === 0;
    const moreExpected = direction > 0 ? this._moreBelow() : !this._edgeUp;
    if (atEdge && moreExpected && !this._queue.idle) this._setLoading(true);
  },

  // 第 pos 列現在看得見嗎（reveal 政策的輸入）。量不到 DOM（尚未 render／unit
  // stub）時一律當作看得見 ⇒ 走 instant，不會憑空放一段動畫。
  _isPosVisible: function(seq, pos) {
    const screen = this._screen();
    const rowH = this._rowHeight();
    if (!screen || !screen.getListScrollTop || !(rowH > 0)) return true;
    return isRowVisible({
      pos: pos,
      scrollTop: screen.getListScrollTop(),
      rowH: rowH,
      viewportPx:
        (screen.getListViewportPx && screen.getListViewportPx()) ||
        this._bodyRows() * rowH
    });
  },

  // End = 原生 End 直通（`\x1b[4~`）。read.c:893-902 CONFIRMED：
  // `KEY_END`/`$` → `new_ln = last_line`，**含置底文**。舊做法的
  // `99999999\r` 其實落點相同（search_num 夾到 last_line，而 last_line 本來就含
  // 置底：舊 read.c NEWDIRECT 分支／newui read.c#read_loader），原生鍵只是少一段 prompt。
  //
  // 「游標已在底端時 End 零回應會 timeout（live-tested）」是舊做法繞開原生鍵的
  // 唯一理由，`fullRepaint` 已經把它解決掉了：queue 送的是 `\x1b[4~\f`，
  // igetch 的全域熱鍵保證回一個完整幀給 expect 判（protocol §6）。同一招在
  // `open-pinned-end`（本檔 _beginOpenPinned）已經跑了很久。
  //
  // 佇列忙碌時**不再靜默丟棄**（2026-09-05 回報「Home/End 有時失效」）：舊碼
  // `if (!this._queue.idle) return;` 讓整個按鍵零 byte、零重繪、零提示消失，而
  // _moveSelection 尾端必定 _maybeDemand → 剛按過任何導覽鍵佇列通常就非 idle，
  // 進板頭 1-3 秒的鏈式補頁更是必中。改成前景優先 ＋ 排在在飛的那筆後面。
  _requestEnd: function() {
    // 連按冪等：已經有一筆跳號在路上就別再排（見 CommandQueue#hasKind）。
    if (this._queue.hasKind('jump-')) return;
    this._breakChain(); // a non-prefetch command moves the server cursor
    const self = this;
    // 前景導覽鍵優先於背景補頁：還沒送出的 prefetch 直接丟（它們的落點馬上就
    // 不算數了），在飛的那筆用 expedite 把等待縮成一個 round-trip —— 不能 flush
    // 它，那會讓還在線上的回應變成無主 settle 去滿足我們的 expect（不變量 7）。
    this._queue.flushPendingKind('prefetch');
    this._expediteBackground();
    // 吞鍵不得無聲：排在 prefetch 後面時使用者要看得到「在做事」。
    // onDone/onFail 負責關掉（膠囊擁有權見 docs/easy-reading-list.md 7d）。
    this._setLoading(true);
    // anchor 必須在**送出當下**才取：這筆命令可能排在 prefetch 後面，enqueue 當時
    // 的 buffer 邊界到送出時已經長大了。
    let anchor = null;
    // 落地那一幀的 facts（與 _beginJumpNumber 同寫法）：onDone 要用它檢查
    // 落點頁有沒有真的進緩衝。
    let landed = null;
    this._enqueue({
      keys: '\x1b[4~',
      kind: 'jump-end',
      onSend: function() {
        anchor = bufferEdgeNum(self._termBuf.listLineNums, 1);
        self._prunePivotOverride = null; // keep the landing (max-number) segment
      },
      expect: function(snap, facts) {
        // Jump landing fingerprint (protocol §4 ✚: the old server leaves the
        // bottom row empty → transient; newui repaints the footer): parked in
        // the entry area, on a row at
        // or past our previous bottom edge (a pinned row parses as null num).
        // anchor == null（buffer 裡一列編號都沒有）不再靜默 return —— 那是不變量
        // 17 的死局殘留；沒有錨點就純粹不拿它當條件，命令照樣送得出去。
        const ok =
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1 &&
          (anchor == null ||
            facts.cursorRowNum == null ||
            facts.cursorRowNum >= anchor);
        if (ok) landed = facts;
        return ok;
      },
      // 原生 End 在底端零回應 ⇒ 必須 fullRepaint（見上方說明）。
      fullRepaint: true,
      onDone: function() {
        // The landed page IS the board end (last_line): confirm the edge, then
        // land the local cursor there like native End. The landed row may be a
        // pinned one (no number) — the cheap safe answer is "unknown".
        self._serverNum = null;
        self._prunePivotOverride = undefined;
        // _moveSelection lights 「讀取中…」 whenever the cursor is pressed
        // against a buffer edge with a command in flight — this transaction IS
        // that command, so it owns turning it off (it used to leak: onDone also
        // sets _edgeDown, so the next press no longer re-evaluates the
        // indicator and the pill stayed lit until an article/board change).
        self._setLoading(false);
        self._adoptJumpLandingIfDropped(landed, 'down');
        self._edgeDown = true;
        const seq = self._sequence();
        if (!seq.length) return;
        // 落點就是板尾：游標到最後一列，畫面捲到底（錨由這次 action 指定，
        // 不要讓下一幀的 captureScrollAnchor 拿舊 scrollTop 覆寫掉）。
        self._setCursorPos(seq, seq.length - 1);
        self._anchorOverride = true;
        self._scheduleReveal(seq.length - 1, {
          block: 'end',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        });
        self._forceRedraw();
      },
      // Benign failure: keep the window where it was (native would too if the
      // server didn't answer).
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false);
      }
    });
  },

  // Home = 原生 Home 直通（`\x1b[1~`）。read.c:893-896 CONFIRMED：
  // `KEY_HOME` → `new_ln = 0; new_top = 0` ⇒ 落在第 1 篇（編號在刪文後會重新
  // 壓實，所以第 1 篇恆存在）。與 _requestEnd 同樣的三件事：fullRepaint 保證有
  // 回應、佇列忙碌時排隊而不是靜默丟棄、pivot 在 onSend 才設。
  _requestHome: function() {
    if (this._queue.hasKind('jump-')) return;
    this._breakChain(); // a non-prefetch command moves the server cursor
    const self = this;
    this._queue.flushPendingKind('prefetch');
    this._expediteBackground();
    this._setLoading(true);
    let landed = null;
    this._enqueue({
      keys: '\x1b[1~',
      kind: 'jump-home',
      onSend: function() {
        // 樞紐必須等到送出才設：排在 prefetch 後面時提早設會讓**那筆 prefetch**
        // 的 prune 用「保留第 1 篇所在的段」當樞紐，而第 1 篇還不在 buffer 裡。
        self._prunePivotOverride = 1; // keep article 1's (landing) segment
      },
      expect: function(snap, facts) {
        const ok =
          facts.cursorRowNum === 1 &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1;
        if (ok) landed = facts;
        return ok;
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      onDone: function() {
        self._serverNum = 1;
        self._prunePivotOverride = undefined;
        self._setLoading(false); // same edge-indicator ownership as _requestEnd
        self._adoptJumpLandingIfDropped(landed, 'up');
        self._edgeUp = true;
        const seq = self._sequence();
        if (!seq.length) return;
        self._setCursorPos(seq, 0);
        self._anchorOverride = true;
        self._scheduleReveal(0, {
          block: 'start',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        });
        self._forceRedraw();
      },
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false);
      }
    });
  },

  // 遠跳（Home/End）落地後的保險：落點頁根本不在緩衝裡就整份重建。
  //
  // 為什麼需要這一道（2026-09-10 回報「Home/End 有時失效」）：遠跳落地時緩衝裡會同時存在「舊段」與「落點段」，
  // 而落點段的存活完全依賴 accumulateListLines 裡 prune/evict 兩道的樞紐都算對。
  // 一旦算錯（當時是 evict 的樞紐用了**跳之前**的視口頂，緩衝吃滿 300 列時
  // 把剛落地的那一頁砍掉），下面的 `_setCursorPos(seq, seq.length - 1)` 就落在**舊緩衝**
  // 的末列＝使用者回報的「體感變成單純移到列表頂/底部」，接著 demand prefetch
  // 還會用舊邊界當 anchor 跳號，連 server 游標一起拉回舊位置。樞紐已經修好，
  // 這裡只是把「下次又有人把樞紐算錯」的結果從靈媒失效降級成「退回跳號語意」。
  //
  // 重建路徑與已驗証的 _beginJumpNumber 一樣（落點頁 wholesale）。`edge` 帶給 _rebuild
  // 而不是事後設：理由見 _rebuild 的註解。
  _adoptJumpLandingIfDropped: function(landed, edge) {
    if (!landed) return false;
    // 落點頁的代表編號：Home → 第 1 篇；End → 落點頁最大編號（游標可能停在
    // 置底列 ⇒ cursorRowNum 為 null，不能只看它）。
    let mark = null;
    const nums = landed.nums || [];
    for (let i = 0; i < nums.length; ++i) {
      if (nums[i] == null) continue;
      if (mark == null || (edge === 'up' ? nums[i] < mark : nums[i] > mark))
        mark = nums[i];
    }
    if (mark == null) return false; // 整頁置底文：沒有編號可供比對
    if ((this._termBuf.listLineNums || []).indexOf(mark) !== -1) return false;
    this._core.debugRecorder?.log('listSession.jumpLandingDropped', {
      edge: edge,
      mark: mark,
      bufferLen: (this._termBuf.listLineNums || []).length
    });
    this._rebuild(landed, edge);
    return true;
  },

  // Absolute listLines index of the current selection. Numbered selections
  // resolve by NUMBER (stable across prepends); pinned selections by title key.
  _resolveSelectedIndex: function() {
    const nums = this._termBuf.listLineNums || [];
    if (this._selectedNum != null) return nums.indexOf(this._selectedNum);
    if (this._selectedPinnedKey != null) {
      for (let i = 0; i < nums.length; ++i) {
        if (nums[i] == null && this._pinnedKeyAt(i) === this._selectedPinnedKey)
          return i;
      }
    }
    return -1;
  },

  _pinnedKeyAt: function(idx) {
    const lines = this._termBuf.listLines || [];
    const text = lines[idx] ? rowToText(lines[idx]) : '';
    return pinnedRowKey(text);
  },

  // 緩衝裡 pinned key 為 key 的置底列索引；-1 ＝不在緩衝（或 key 為 null）。
  _pinnedIndexOf: function(key) {
    if (key == null) return -1;
    const nums = this._termBuf.listLineNums || [];
    for (let i = 0; i < nums.length; ++i)
      if (nums[i] == null && this._pinnedKeyAt(i) === key) return i;
    return -1;
  },

  // 落地幀的游標若停在★置底列，回它的 pinned key；否則 null。
  _landedPinnedKey: function(facts) {
    if (!facts || facts.cursorRowNum != null || !facts.rowTexts) return null;
    const t = facts.rowTexts[facts.curY] || '';
    if (t.indexOf('★') < 0 || !isPinnedListRow(t)) return null;
    return pinnedRowKey(t);
  },

  _selectLastNumbered: function() {
    const nums = this._termBuf.listLineNums || [];
    for (let i = nums.length - 1; i >= 0; --i) {
      if (nums[i] != null) {
        this._selectedNum = nums[i];
        this._selectedPinnedKey = null;
        return;
      }
    }
  },

  // The selected row is an article the list shows but cannot open (deleted,
  // locked, blacklisted: list_row_filter#isUnopenableListText, #366): PTT
  // answers Enter on a deleted or locked article with nothing (read_post →
  // READ_SKIP), and a blacklisted one is not shown. The mailbox and the user
  // list have other columns, and every row of theirs opens.
  _selectionUnopenable: function() {
    if (this.isMailList() || this.isUserList()) return false;
    const idx = this._resolveSelectedIndex();
    if (idx < 0) return false;
    const row = (this._termBuf.listLines || [])[idx];
    if (!row) return false;
    return isUnopenableListText(rowToText(row), this._view.blacklist, this._view.titleBlacklist);
  },

  // An open of such a row sends nothing and says why; the list stays where it is.
  _refuseUnopenable: function(keyClass) {
    if (keyClass !== 'open' && keyClass !== 'open-pinned') return false;
    if (!this._selectionUnopenable()) return false;
    this._diag('listSession.openRefused', { num: this._selectedNum });
    if (this._view.flashListHint) this._view.flashListHint(i18n('list_unopenable'), 3000);
    return true;
  },

  // ---- misc -------------------------------------------------------------------

  _forceRedraw: function() {
    this._termBuf.lineChangeds.fill(true);
    this._termBuf.changed = true;
    this._termBuf.notify();
  }
};

// Identity key for a ★pinned/置底 row. Author + title: the push-count column
// changes live (a whole-row key would duplicate the row on repaint — v3 bug 5a),
// while a title-only key COLLAPSES two announcements that share a truncated
// title (v4-stabilize bug 2a: 置底文少一篇). realignListColumns inside the two
// parsers makes the cursor variant key-equal to the clean row for BOTH cursor
// generations (old ● shifts the columns and gets re-padded; new '>' is half-width
// and shifts nothing). Used by BOTH term_view.accumulateListLines (map key) and
// ListSession._pinnedKeyAt (selection identity) — must stay the same function.
// An article row's identity (author + title), or null when either cannot be
// read from the row. Unlike pinnedRowKey there is no whole-row fallback, so a
// cursor marker can never make two rows of the same article differ.
export function articleIdentity(text) {
  const author = parseListAuthor(text);
  const title = parseListTitle(text);
  return author && title ? author + '|' + title : null;
}

// Whether PTT is still on the list after a located open the reader left
// (#453) ended short of the article: no Enter went out, and the run stopped
// on the list (the act refused, the row gone, refused or ambiguous with
// PTT's box closed) or PTT never answered its last cursor move. Any other
// end (another screen, a newer route, a lost connection) leaves PTT's screen
// unknown.
const LEFT_ON_LIST = [NOT_ARRIVED.GONE, NOT_ARRIVED.REFUSED, NOT_ARRIVED.AMBIGUOUS, NOT_ARRIVED.TIMEOUT];
function leftOnList(open, result) {
  return !open.entered && (result.stoppedAt === 'act' || LEFT_ON_LIST.includes(result.reason));
}

// Whether an open the reader left (#453) still waits for its article: the
// Enter went out and PTT has not answered it in the step's time, which only
// a reader waiting on the page bounds. PTT may still open the article (then
// bound, the open settles `opened`); the stack's silence bound says PTT did
// not follow if it never does.
function waitsForArticle(open, timedOut) {
  return open.entered && timedOut;
}

// What PageRoute.locate looks for when the reader opens an article row
// (#362): the row `text` the list shows at `shownNum`, in the board's full
// list or its search results: `selectMode` (the caption says so), or PTT's
// title row `titleRow` with the results' tail, which alone tells them apart
// under the legacy caption 文章選讀. Its number now in PTT's list is a hint
// only: the shown number less the offset the held list last saw (term_view
// listNumberOffset, as parkPosition). Null when the list is no board's
// article list (the mailbox, a gem directory, the user list: their keys name
// no board) or the row shows no article (no author or title): the caller
// opens those by number. `around`, when given, is the row's place in the held
// list (heldTwinContext): what tells twin articles apart, and a repost from
// the article read.
export function openLocateTarget({ boardKey, selectMode, titleRow, text, shownNum, offset, around }) {
  const board = boardNameFromKey(boardKey);
  const row = rowIdentity(text);
  if (!board || !row || !Number.isSafeInteger(shownNum)) return null;
  const results = selectMode || titleList(titleRow, board.toLowerCase()) === 'results';
  const target = {
    board,
    list: results ? 'results' : 'full',
    row,
    lastNum: Math.max(1, shownNum - (offset || 0))
  };
  if (around) target.around = around;
  return target;
}

// The place of held row `idx` (article_position.js#placeOf) among the held
// list's numbered rows `lines` / `nums` (flattenListBuffer: numbered rows in
// list order, then the pinned rows, whose number is null), or null.
export function heldTwinContext(lines, nums, idx) {
  if (!Array.isArray(lines) || !Array.isArray(nums) || nums[idx] == null) return null;
  const pinned = nums.indexOf(null);
  return placeOf(pinned < 0 ? lines : lines.slice(0, pinned), idx, rowToText);
}

export function pinnedRowKey(text) {
  const author = parseListAuthor(text) || '';
  const title = parseListTitle(text) || text || '';
  return author + '|' + title;
}

// Evict numbered rows over the cap, dropping from the end FARTHEST from
// `pivotNum` — **視口**所在的那一列（ListSession.evictPivot），不是選取。
//
// 為什麼是視口而不是選取：游標與捲動位置自 2026-08-30 起解耦（網頁式語意，
// 游標可以被捲出視野），使用者可以把畫面捲到離游標兩百多列外。pivot 若還綁著
// 選取，下一次 prefetch 撞到 cap 時被丟掉的正是**使用者眼前那一段** —— 症狀是
// 列突然消失、畫面跳。
//
// **刻意不做「選取那一列一定留著」**：留下一列孤島會讓 buffer 不連續，隨後的
// pruneListToSegment（只留 pivot 所在的連續段）本來就會把它丟掉，等於白做。
// 選取被淘汰掉的降級是既有且正確的——_cursorPos 會 snap 到最近的存活列，而
// 開文走的是序號 jump 交易、不依賴那一列還在 buffer 裡。
//
// **剛長出來的那一端不砍**（grewDir，見 listGrowthDir）：補頁只朝使用者捲的方向抓，
// 該丟的是另一端。只看「離樞紐的序號距離」會在樞紐落在中段時把剛補進來的那一頁
// 原樣砍掉 ⇒ 緩衝不長、demand 的水位（列數 top < 2B）永遠不到 ⇒ 每 ~90ms
// 再補一頁、停不下來。當年序號距離與列數的落差來自被隱藏的刪文／黑名單列（C_Chat
// 刪文多就容易踩到；#366 起它們照樣是列）；實測長度卡在 230 不再增加，
// 進一篇文章重建緩衝才恢復。另一端只砍到保護區為止，再多的才退回下面的平衡規則。
// **保護區兩邊不對稱**：樞紐＝視口**頂**，視口在它下方 ⇒ 往上長（砍底端）要保住樞紐
// 以下 EVICT_PROTECT_BELOW 列（視口＋餘裕）；往下長（砍頂端）時樞紐以上根本不在畫面
// 裡，只留 EVICT_PROTECT_ABOVE 列餘裕。對稱保護 100 列時往下補照樣卡死（實測
// 長度卡在 222：視口上方只有幾十列，全在保護區內
// ⇒ 退回平衡規則、又把剛補的底端砍掉）。grewDir=0（兩端都動、遠跳、不知道）＝原規則。
//
// 剛長出來的那一端仍被平衡規則整段砍回去時（保護區之外沒有可砍的），由呼叫端回報
// 成長停滯（ListSession.noteGrowthStalled），否則就是同一頁一直補。
//
// Mutates numMap in place; the pinned map is never evicted (a handful of rows at
// most). Returns which end(s) got dropped so the session can clear the matching
// _edgeUp/_edgeDown flag — demand must be able to re-fetch an evicted segment.
export const EVICT_PROTECT_BELOW = 100;
export const EVICT_PROTECT_ABOVE = 10;
export function evictListBuffer(numMap, pivotNum, cap, grewDir) {
  const r = { evictedUp: false, evictedDown: false };
  if (!numMap || numMap.size <= cap) return r;
  const nums = Array.from(numMap.keys()).sort((a, b) => a - b);
  const sel = pivotNum == null ? Infinity : pivotNum;
  let lo = 0;
  let hi = nums.length - 1;
  const over = () => hi - lo + 1 > cap;
  const dropLo = () => {
    numMap.delete(nums[lo++]);
    r.evictedUp = true;
  };
  const dropHi = () => {
    numMap.delete(nums[hi--]);
    r.evictedDown = true;
  };
  if (grewDir) {
    let pivotIdx = nums.length;
    for (let i = 0; i < nums.length; ++i)
      if (nums[i] >= sel) {
        pivotIdx = i;
        break;
      }
    while (over()) {
      if (grewDir < 0 && hi - pivotIdx > EVICT_PROTECT_BELOW) dropHi();
      else if (grewDir > 0 && Math.min(pivotIdx, hi + 1) - lo > EVICT_PROTECT_ABOVE) dropLo();
      else break;
    }
  }
  while (over()) {
    if (sel - nums[lo] >= nums[hi] - sel) dropLo();
    else dropHi();
  }
  return r;
}

// numMap 的序號範圍 { lo, hi }；空 map ⇒ { lo: Infinity, hi: -Infinity }。
export function listNumRange(numMap) {
  let lo = Infinity;
  let hi = -Infinity;
  if (numMap)
    for (const n of numMap.keys()) {
      if (n < lo) lo = n;
      if (n > hi) hi = n;
    }
  return { lo, hi };
}

// 這一頁合併進緩衝後，緩衝往哪一端長：-1＝頂端（更舊的序號，往上補頁）、1＝底端、
// 0＝兩端都動／都沒動／緩衝原本是空的（交給 evictListBuffer 的平衡規則）。
// entries 是 accumulateListLines 準備合併的列（num 為 null 的置底列不算）。
export function listGrowthDir(numMap, entries) {
  if (!numMap || !numMap.size || !entries) return 0;
  const range = listNumRange(numMap);
  const prevMin = range.lo;
  const prevMax = range.hi;
  let up = false;
  let down = false;
  for (let i = 0; i < entries.length; ++i) {
    const n = entries[i].num;
    if (n == null) continue;
    if (n < prevMin) up = true;
    if (n > prevMax) down = true;
  }
  return up === down ? 0 : up ? -1 : 1;
}

// The brief new-articles notice on a list shown again from its live layer,
// once per page: `freshPage` is a list that had not kept its rows from the
// layer yet (a refresh or a rebuild makes a new page), and `newer` whether
// PTT's landing page lists something the kept rows do not. Shared by the
// article list and the board list sessions.
export function noticeNewArticles(session, freshPage, newer) {
  if (freshPage) session._newArticlesNoticed = false;
  if (newer && !session._newArticlesNoticed)
    session._newArticlesNoticed = !!session._core.navigationStack?.noticeNewContent?.();
}

// The article number at a buffer edge: smallest (direction<0, the "older" top)
// or largest (direction>0, bottom) non-null entry of the ASCENDING nums array.
// null when the buffer holds no numbered rows. Anchored prefetch jumps the real
// cursor here before paging (see _enqueuePrefetch).
export function bufferEdgeNum(nums, direction) {
  if (!nums || !nums.length) return null;
  if (direction < 0) {
    for (let i = 0; i < nums.length; ++i) if (nums[i] != null) return nums[i];
    return null;
  }
  for (let i = nums.length - 1; i >= 0; --i) if (nums[i] != null) return nums[i];
  return null;
}
