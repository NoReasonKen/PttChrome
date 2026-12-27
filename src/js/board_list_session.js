// 看板列表平滑捲動（我的最愛／分類看板子分類）——把「列表好讀」那套捲動模型
// 搬到 PTT `choose_board` 的畫面上。
//
// 與 `list_session.js`（文章列表好讀 v5）**平行新寫、共用基礎設施**，不去泛化那支
// 3300 行的檔案：它的 v5 合約（封閉互動＋確定性交易）已經穩定，adapter 化會同時
// 動到已上線的路徑，風險／報酬不成比例（handoff §6.1）。共用的是純函式與 render
// 層：`list_scroll.js`（捲動數學）、`render/screen.js` 的 `.listBodyView` 視口、
// `command_queue.js`（同一條佇列，一次只有一個鍵在線上）、`list_window.js` 的
// `labelListCursor` 與 `pruneListToSegment`（由 term_view 的累積端呼叫）、
// `list_session.js` 的 `mergeListPage` / `flattenListBuffer` / `evictListBuffer` /
// `bufferEdgeNum`。
//
// 與文章列表的四個**結構性差異**（決定了這支為什麼比較短）：
//   1. 編號＝1-based 絕對位置且**分頁對齊**（board.c:1710-1716）⇒ 跨頁零重疊，
//      抓頁只要一腿跳號（board_list_parse.boardListFetchTarget），連「錨點跳號
//      ＋PgUp/PgDn」的兩腿都省了，也不必處理 PgUp/PgDn 的 wrap（board.c:1760-1785）。
//   2. 沒有置底文、沒有黑名單過濾 ⇒ 序列就是整份緩衝，`windowVisibleSequence` /
//      pinned 那整套全部不需要。
//   3. Keys that edit the list or change its number space (`a`/`D`/`m`/`y`/`/`…)
//      are refused (#192). The view switches `c`/`C` and `S` (#221) are kept:
//      a frozen transaction rebuilds the list from PTT's new page alone.
//   4. A child list has its own number space. Each live layer keeps its own
//      buffer when its session is reused by a child.
//
// 詳細設計與 PTT 端事實見 docs/board-list-smooth-scroll.md。

import { noteBoardEntry } from './board_identity';
import { listRowSpan, listFillRows, listScreenRows } from './mobile_layout';
import {
  BRD_HEADER_ROWS,
  classifyBoardListScreen,
  boardListContextKind,
  boardListFetchTarget,
  boardListFetchVerdict,
  isBoardListSeparatorRow,
  isBoardListBlockedRow,
  isBoardListFolderRow,
  parseBoardListName,
  classRootRowName,
  boardMarkReadTargetOfText,
  setBoardListRowUnread,
  boardListRowUnread,
  boardListRowNums,
  decorateNewflagBoardList,
  newflagRowText,
  isFavSortPrompt,
  FAV_SORT_ANSWERS
} from './board_list_parse';
import { articleListBoard, newestArticleUnread } from './home_dashboard';
import { bufferEdgeNum, noticeNewArticles } from './list_session';
import { rowToText } from './comment_parse';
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
import {
  defineOwnedRenderMode,
  OWNER_BOARD_LIST,
  BRD_CMD_PREFIX,
  isBoardListCommandKind
} from './list_render_owner';
import {
  keyEventToBytes,
  altRemapCharCode,
  isAltRemapEvent,
  isBrowserClipboardEvent
} from './term_keyboard';
import { decideUserBytes, PASS, SWALLOW } from './list_user_bytes';
import { refuseUnsupported } from './list_refusal';
import { tryOpenSearchModal, searchKeyOpensSheet } from './article_search';
import { clickableColStart } from './mouse_regions';
import { LEFT_ARROW } from './function_key_plan';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { HINT_ERROR } from './status_hint';
import { reportBug } from './bug_event';
import { recordFor, boardListRecordMatches } from './reading_record';
import { PAGE } from './page_stack';
import { localPageHolding } from './input_page';
import { OpenOwner } from './open_owner';
import { reachStep, stepStop } from './serialized_step';
import { FROZEN_WATCHDOG_MS, answerWaitMs } from './frozen_wait';
import { UnansweredRead } from './unanswered_read';
import { FirstPage, isShortFirstPage } from './first_page';
import { i18n } from './i18n';

// 待還原捲動錨（_pendingViewport）的壽命與往回補頁的上限（同 list_session）。
const PENDING_VIEWPORT_MAX_MS = 10000;
const PENDING_VIEWPORT_MAX_FILLS = 4;

// 進佇列的命令一律帶 BRD_CMD_PREFIX（'brd-'）：那是兩個列表 session 共用同一條
// CommandQueue 的所有權判準，定義在 js/list_render_owner.js（兩邊都 import 的葉子
// 模組，避免 list_session ↔ board_list_session 的循環相依）。

// 非導覽操作結束後自動切回平滑捲動。兩個常數
// 的取值與理由完全同 list_session.js，那裡有完整說明（RESUME_QUIET_MS 不是體感
// 旋鈕，它堵的是「一個回應 settle 兩次」那個洞；RESUME_GRACE_MS 擋回復後的殘餘幀）。
const RESUME_QUIET_MS = 250;
const RESUME_GRACE_MS = 400;
// A 類鍵＝原地重繪、清單內容與編號空間不變（mbbsd/board.c#choose_board 的 case 表，
// 枚舉即合約）：
//   t     fav_tag/admtag → head=9999 全重畫，並 fall through 到 KEY_DOWN（游標下移一列）
//   v V   brc_toggle_all_read → show_brdlist(head,0,newflag) 原地重畫
// **`*`（tag all）刻意不在這一組**：它一次翻掉整份清單的 tag 標記，緩衝裡其他頁
// 會殘留舊標記。它與 `/` `y` `a` `m` `D`… 一樣是好讀沒有呈現的功能 ⇒ 拒絕
// （#192；清單見 docs/board-list-smooth-scroll.md §4.6）。
const INPLACE_KEYS = 'tvV';
// The list's own view switches easy reading presents (#221; inventory in
// docs/board-list-smooth-scroll.md §4.6), as board.c#boardlist_cmds binds them:
//   c C  board_cmd_toggle_newflag (`C` is the alias at board.c:3176): board
//        numbers or article totals. It flips choose_board's local `newflag`,
//        so it lasts while this list is open: a sub-list opens with
//        choose_board(0), and the list keeps its view when the reader comes
//        back to it (_beginCountsReturn).
//   S    board_cmd_sort: outside the favorites it flips the account flag
//        UF_BRDSORT (saved on the account), which picks a class's boards by
//        name (flag off) or by class (flag on); the class root and the hot
//        boards keep their own order. On the favorites it opens a prompt that
//        rewrites the favorites' saved order: easy reading asks first in its
//        own sheet (_askFavSort) and answers PTT's prompt itself.
const LIST_TOGGLE_KEYS = Object.freeze({ c: 'newflag', C: 'newflag', S: 'sort' });
// Pages an End or a far number jump walks down in the article-count view,
// whose page does not say where PTT's End landed (_walkTo).
const WALK_MAX_PAGES = 50;

// 切原生時提示語的尾巴：做完就回來。每一處切原生的 hint 都用這一句。
const NATIVE_RESUME_HINT = '（操作完成後自動恢復）';
const RETRY_HINT = '，重新整理以重試';
const FAILED_KEY_HINT = '看板列表操作失敗：重新整理以重試';
// 背景預抓最多幾頁（每頁 20 列）。看板列表通常只有幾十到幾百項，三頁足以蓋滿
// 視口與前後緩衝，其餘由 demand 補。
const FILL_MAX_PAGES = 3;
// 連發判定（同 list_session.NAV_BURST_MS）：連續導覽一律 instant，否則瀏覽器的
// programmatic 平滑捲動每次都從曲線起點重跑 ⇒ 按住鍵只會慢慢爬。
const NAV_BURST_MS = 250;
const SCROLL_ANIM_MAX_MS = 1000;

// What names a row of a list of `variant`: its board, or for the class root
// (#229), whose rows name no board, its description (classRootRowName).
function rowName(text, variant) {
  return variant === 'classroot' ? classRootRowName(text) : parseBoardListName(text);
}

function prefersReducedMotion() {
  return !!(
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// ---------------------------------------------------------------------------
// 狀態機（純 reducer）
// ---------------------------------------------------------------------------
//
// idle         沒接管（原生畫面、原生鍵盤）
// active       畫累積緩衝，本地導覽
// functionMode 原生 LIVE 鏡像，所有鍵放行（自癒與 passthrough 的落點，黏性）
// opening      序列化交易在飛（開看板／離開／跳號），畫面凍住＋吞鍵
// suspended    進了看板（文章列表在畫面上），**緩衝與捲動錨整份留著**，等退板
//              回來原樣接上（同 list_session 的 suspended）。畫面所有權已交還。
//
// 事件（全部是先算好的布林，便於窮舉測試）：
//   { type:'settle', ctx, inFlightKind, consumed, sameVariant, landedSameList,
//     holdReason, withinResumeGrace, engageEligible }
//   { type:'key', keyClass }
//   { type:'resume-probe', ... }（同 settle 的欄位；靜置探針量當下畫面合成）
//   { type:'pref-off' } | { type:'transaction-failed' }
//
// holdReason（functionMode 的停泊理由，同 list_session）：
//   'passthrough' 非白名單鍵／自癒降級 —— 靜置後由 resume-probe 自動重新 engage
//   'external'    aid_navigation／long_push 的多步序列停泊 —— **永不自動解除**
//   null          沒有停泊
export function transitionBoardListSession(state, event) {
  const landing = nextBoardListSession(state, event);
  // A list starts from PTT's page only when that page fills the screen or is
  // the whole list; otherwise the page before is read first (first_page.js).
  // Another owner's command on the line may take PTT off this list, so no key
  // goes behind it.
  const othersInFlight = event.inFlightKind && !isBoardListCommandKind(event.inFlightKind);
  return event.shortPage && !othersInFlight && landing.actions.some(a => a === 'seed' || a === 'rebuild')
    ? { next: 'opening', actions: ['first-page'] }
    : landing;
}

function nextBoardListSession(state, event) {
  const stay = { next: state, actions: [] };

  if (event.type === 'pref-off')
    return state === 'idle' ? stay : { next: 'idle', actions: ['cleanup'] };

  switch (state) {
    case 'idle':
      if (event.type === 'settle' && event.ctx === 'brdlist' && event.engageEligible)
        return { next: 'active', actions: ['seed', 'start-fill'] };
      return stay;

    case 'active':
      if (event.type === 'settle') {
        switch (event.ctx) {
          case 'brdlist':
            // 同一份清單（footer 變體沒變）＝ 一般的重繪／我們自己的抓頁落地：
            // 累積已在 redraw 做完，這裡只要續抓。變體換了＝整個編號空間換了
            //（`y` 全部看板↔最愛 之類），必須重建。
            return event.sameVariant
              ? { next: 'active', actions: ['continue-fill'] }
              : { next: 'active', actions: ['rebuild'] };
          case 'article-list':
            // 進板了（不是走我們自己的開板交易——那條在 _enqueueLandingKey 的
            // onDone 就決定了）。畫面所有權交還給 ListSession／原生，但**緩衝與
            // 捲動錨留著**：退板回來時原樣接上（不變量 N6）。編號空間有沒有換
            // 由 resume 的指紋（landedSameList）判，換了就整份重建。
            return { next: 'suspended', actions: ['suspend'] };
          case 'menu':
            // 真的離開看板列表了（回主功能表／分類看板根）⇒ 收攤，緩衝丟掉：
            // 上一層是另一個編號空間，留著只會別名。
            return { next: 'idle', actions: ['cleanup'] };
          default:
            // brdlist-other（全部看板／newflag：本期不做，handoff I10）與各種
            // prompt／半繪。交易在飛或這一幀剛被命令消費掉 ⇒ 是預期中的中間幀；
            // 否則顯性降級到原生鏡像（v5 合約：失敗不得靜默）。
            // withinResumeGrace（不變量 N4）：剛自動回到平滑捲動的那一瞬間，
            // server 的殘餘幀還在路上，打到這裡就是「剛回來又被 banner 踢回原生」。
            return event.inFlightKind || event.consumed || event.withinResumeGrace
              ? stay
              : { next: 'functionMode', actions: ['enter-native'] };
        }
      }
      if (event.type === 'key') {
        switch (event.keyClass) {
          case 'nav':
            return { next: 'active', actions: ['move-selection'] };
          case 'open':
            return { next: 'opening', actions: ['begin-open'] };
          case 'leave':
            return { next: 'opening', actions: ['begin-leave'] };
          case 'passthrough':
          case 'transact':
            // 實際的序列由呼叫端跑（sync 腿 → 切鏡像 → 代送），reducer 只負責
            // 把狀態挪過去，好讓在途的 settle 被吸收、其他鍵被吞掉。
            return { next: 'functionMode', actions: [] };
          case 'native-inplace':
            // A 類鍵（INPLACE_KEYS）：**全程不切原生**。同樣借用 functionMode
            // 吸收在途 settle／吞鍵，但 render 維持 frozen，落地由
            // _enqueueInplaceKey 的 expect 判定後 _resumeInPlace 直接回 buffer。
            return { next: 'functionMode', actions: [] };
          default:
            return stay;
        }
      }
      return stay;

    case 'functionMode':
      // 靜置探針：非導覽操作做完了 ⇒ 自動回到平滑捲動。
      // **不可以走「回 idle 等下一個 settle」**：畫面靜止時不會再有 settle，那會
      // 卡死（list_session 的 menu 分支註解已經寫過一次這個坑）。所以這裡直接
      // 送到 active 並自己 seed —— `_enterNative` 已經把緩衝整份丟掉了，本來就
      // 該重建（非白名單鍵每一個都會改寫清單內容或整個編號空間）。
      if (event.type === 'resume-probe') {
        if (event.holdReason !== 'passthrough') return stay; // 不變量 N1
        if (event.inFlightKind) return stay;
        if (event.ctx !== 'brdlist') return stay;
        if (!event.engageEligible) return stay;
        return { next: 'active', actions: ['seed', 'start-fill'] };
      }
      if (event.type === 'settle') {
        if (event.inFlightKind) return stay; // 序列化交易在飛，繼續鏡像
        // The list is held after an open PTT went silent on (#494): whatever
        // PTT shows of that open late, the list stays until the reader pulls.
        if (event.lostOpen) return stay;
        // 黏性原生（同 list_session 的 holdReason）：切原生之後就**停在原生**，
        // 只有真正的情境變換（進板／回選單）或上面那個靜置探針才放開；否則反覆
        // 按 y/v 會讓畫面在緩衝與原生之間閃動。
        if (event.ctx === 'article-list' || event.ctx === 'menu')
          return { next: 'idle', actions: ['cleanup'] };
        return stay;
      }
      return stay; // 原生鏡像下鍵盤 hook 根本不會呼叫進來

    case 'suspended':
      if (event.type !== 'settle') return stay;
      switch (event.ctx) {
        case 'brdlist':
          if (event.inFlightKind) return stay; // 交易在飛（AID 前導段等），別插隊
          if (!event.engageEligible) return { next: 'idle', actions: ['cleanup'] };
          // 退板回到**同一份**清單 ⇒ 採用 server 游標、捲動錨一律不動
          //（不變量 N6）。否則是另一個編號空間（目錄看板遞迴／變體換了）⇒
          // 整份重建，那時視野跳一下才是對的。
          return event.sameVariant && event.landedSameList
            ? { next: 'active', actions: ['resume-in-place'] }
            : { next: 'active', actions: ['seed', 'start-fill'] };
        case 'menu':
          // 從板內一路回到主功能表／分類看板根：真的離開了，緩衝丟掉。
          if (event.inFlightKind) return stay; // 同 functionMode 的 AID 守門
          return { next: 'idle', actions: ['cleanup'] };
        default:
          return stay; // 板內的一切（文章列表翻頁、讀文、prompt…）
      }

    case 'opening':
      if (event.type === 'transaction-failed')
        return { next: 'functionMode', actions: ['enter-native'] };
      // 交易的落地由 CommandQueue 的 expect 判定（onDone 會自己收攤），這裡只要
      // 把使用者的鍵吞掉、把中間幀吸收掉。
      return stay;

    default:
      return stay;
  }
}

// ---------------------------------------------------------------------------
// BoardListSession
// ---------------------------------------------------------------------------

export function BoardListSession(core, view, termBuf, queue) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;

  this.state = 'idle';
  // The lists opened from one another (#221): for each list a sub-list was
  // opened from, whether it showed article counts and the row opened. Back
  // returns to a count view PTT keeps but whose page does not say where it is.
  this._trail = [];
  this._openFrom = null;
  // The board the last open asked for, { name, namesBoard }, and whether PTT
  // went silent on it after the Enter: the list is held then (_openLost).
  this._openBoard = null;
  this._lostOpen = false;
  // A refresh of 即時熱門看板 that has left it for 分類看板 (list_refresh.js,
  // #411): { parentVariant, retry }, until it lands or the list is reset.
  this._reenter = null;
  // The rows' variant and the reader's anchor kept over a help visit
  // (_beginHelp → resumeAfterHelp); null otherwise.
  this._helpList = null;
  this._variant = null; // 'fav' | 'class'（編號空間的別名守門）
  this._selectedNum = null; // 游標選的看板編號
  this._serverNum = null; // server 真游標所在的編號（null＝不確定）
  this._topNum = null; // 捲動錨：視口頂那一列的編號
  this._scrollFrac = 0;
  this._edgeUp = false;
  this._edgeDown = false;
  this._unanswered = new UnansweredRead();
  this._fillPages = 0;
  this._fillTarget = 0;
  this._frozenWatchdog = null;
  // functionMode 的停泊理由（'passthrough' | 'external' | null）——語意與拆分的
  // 理由同 list_session._holdReason（'external' 永不自動解除，不變量 N1）。
  this._holdReason = null;
  // 待還原的捲動錨（閱讀紀錄 reading_record.end → requestViewportRestore）：原生交易
  // （重新整理、設為已讀、`s` 取消…）做完、靜置探針 seed 回來時，落點驗證過
  // （同變體＋游標仍在發起的那一列）才把視野還原，而不是採用 PTT 分頁頂端。
  // { topNum, scrollFrac, variant, cursorNum, at, adopted, fills } / null。
  this._pendingViewport = null;
  // 靜置探針的 timer 與它的兩個時鐘來源（見 RESUME_QUIET_MS）。
  // 這幾個時刻（含 _resumedAt）都用 performance.now()：牆鐘會被校時往回跳（實測
  // 7 秒），Date.now() 算出負的靜置時間，探針就多等好幾秒才回好讀。
  this._resumeProbe = null;
  this._lastServerActivityAt = -Infinity;
  this._lastUserByteAt = -Infinity;
  this._resumedAt = -Infinity;
  // pruneListToSegment 的樞紐覆寫（undefined ＝用選取）。遠跳期間換成落點所在的
  // 那一段，否則新頁與舊緩衝之間的「洞」會讓連續段守門把**剛抓到的落點**丟掉。
  this._prunePivotOverride = undefined;
  this._seqCache = null;

  this._anchorOverride = false;
  // While a board opened from the list is read: whether its newest article is
  // unread, as last shown on its article list ({ board, unread } / null).
  this._visited = null;
  // Whether the list kept from its live layer has shown the new-articles
  // notice (#128): once per kept page, until PTT's rows replace it.
  this._newArticlesNoticed = false;
  // 採用原生落點時那一頁最後一列的編號。下一次 applyScrollAfterRender 用
  // landingTopPos 把視口調到游標可見（手機卡片一屏放不下原生一頁）後清掉。
  this._landingLastNum = null;
  this._pendingReveal = null;
  this._scrollRaf = null;
  this._lastScrollTop = 0;
  this._scrollAnim = null;
  this._lastNavAt = 0;

  this._firstPage = new FirstPage(cmd => queue.enqueue(cmd), BRD_CMD_PREFIX + 'first-page');

  defineOwnedRenderMode(this, termBuf, OWNER_BOARD_LIST);
  termBuf.addEventListener('screenSettled', this._onScreenSettled.bind(this));
}

BoardListSession.prototype = {
  // Recognition may finish before the settled frame that owns initial entry.
  // Reuse that transition without seeding a page or sending anything early.
  // The page before a short first one is waited for too (first_page.js).
  awaitingPresentation: function() {
    if (this._firstPage.waiting) return true;
    if (this.state !== 'idle' || !this._engageEligible()) return false;
    const facts = this._collectFacts(null);
    return transitionBoardListSession(this.state, this._settleEvent(facts, null)).next !== 'idle';
  },

  // ---- settle pipeline ------------------------------------------------------

  _onScreenSettled: function() {
    if (this._core.articleResize?.active || this._core.listResize?.active) return;
    const snap = this._termBuf.settleSnapshot;
    // 純本地重繪（server 這個視窗一列都沒寫、游標也沒動）不得驅動狀態轉移，
    // 也不得餵給 queue 的 expect —— 同 list_session 的第一道守門。
    if (snap && snap.changedRows && snap.changedRows.size === 0 && !snap.cursorMoved)
      return;
    // server 活動後的靜止點 ⇒ 自動回復的時鐘從這裡起算（上面已排除純本地重繪）。
    this._lastServerActivityAt = performance.now();
    // 還沒接管、pref 又關著 ⇒ 這一幀不可能有我們的事。提早退出省掉 24 次
    // getRowText —— 這個功能預設是關的，而 settle 在每篇文章的每次翻頁都會來。
    if (this.state === 'idle' && !this._engageEligible()) return;
    const facts = this._collectFacts(snap);
    // **佇列所有權**：只在 in-flight 是我們自己的命令時才 onSettle，否則會把
    // ListSession／AidNavigation／LongPush 的命令用錯的 facts 判掉（見
    // BRD_CMD_PREFIX 的說明）。
    const consumed = isBoardListCommandKind(this._queue.inFlightKind)
      ? this._queue.onSettle(snap, facts)
      : null;
    if (consumed === 'done' && (this._renderMode === 'frozen' || this.state === 'opening'))
      this._armFrozenWatchdog();
    // The lists a board list route passes are not the reader's (#325): it
    // lands the list when it ends (landRoute).
    if (this._core.listRoute?.active) return;
    // Nor is one PTT shows behind a page the app holds itself (#546).
    if (localPageHolding(this._core)) return;
    // Nor is 原生我的最愛 while the home dashboard reads it or leaves it (#472).
    if (this.state === 'idle' && this._core.homeDashboard?.passesFavorites?.()) return;
    // The Back command may complete on a partial response. A later complete
    // landing can still restore the revealed parent before idle seeds it.
    if (this.state === 'idle' && this._resumeParentFromLayer(facts, this._revealedParentPage())) return;
    this._dispatch(this._settleEvent(facts, consumed), facts);
    if (this.state === 'suspended') this._noteVisited(facts);
    this._scheduleResumeProbe();
  },

  // The board opened from the list shows its article list: note whether its
  // newest article is unread, the fact the home dashboard reads too
  // (home_dashboard.newestArticleUnread). A frame that cannot tell keeps the
  // last answer.
  _noteVisited: function(facts) {
    if (facts.ctx !== 'article-list') return;
    const board = articleListBoard(facts.rowTexts, facts.rows);
    const unread = board ? newestArticleUnread(facts.rowTexts, facts.rows) : null;
    if (unread != null) this._visited = { board: board, unread: unread };
  },

  _collectFacts: function(snap) {
    const buf = this._termBuf;
    const rowTexts = [];
    for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
    const facts = {
      rowTexts: rowTexts,
      curX: snap ? snap.curX : buf.cur_x,
      curY: snap ? snap.curY : buf.cur_y,
      rows: buf.rows,
      changedRows: snap ? snap.changedRows : null
    };
    facts.brd = classifyBoardListScreen(facts);
    // The article-count view (#221): the page is the list's only where the
    // session can tell where its rows sit (_placeNewflag).
    if (facts.brd && facts.brd.newflag) {
      const placed = this._placeNewflag(facts, facts.brd);
      if (placed) {
        facts.nativeRows = rowTexts;
        facts.rowTexts = placed.rowTexts;
        facts.brd = placed;
      }
    }
    facts.ctx = facts.brd
      ? facts.brd.engageable
        ? 'brdlist'
        : 'brdlist-other'
      : boardListContextKind(facts);
    return facts;
  },

  // Where the rows of an article-count page sit (decorateNewflagBoardList):
  // by the board names the list holds, or by the position PTT's cursor was
  // sent to (_nfTarget, set as each jump goes out) or stands on. Nothing is
  // placed while no list is engaged: a page the session never asked for does
  // not say where it is.
  _placeNewflag: function(facts, brd) {
    if (this.state === 'idle') return null;
    const ignore = !!this._nfIgnoreBuffer;
    let byName = null;
    const self = this;
    return decorateNewflagBoardList(facts, brd, {
      candidates: [this._nfTarget, this._serverNum],
      nameOfNum: function(num) {
        return ignore ? '' : parseBoardListName(self._rowTextOf(num));
      },
      numOfName: function(name) {
        if (ignore) return null;
        if (!byName) {
          byName = new Map();
          const nums = self._termBuf.brdListLineNums || [];
          for (let i = 0; i < nums.length; ++i) {
            const n = parseBoardListName(self._rowTextOf(nums[i]));
            if (n && !byName.has(n)) byName.set(n, nums[i]);
          }
        }
        return byName.has(name) ? byName.get(name) : null;
      }
    });
  },

  // term_view.accumulateBoardListLines asks which rows of the screen to take.
  // undefined: the numbered view, whose numbers say it themselves. Otherwise
  // the positions of an article-count page the session placed, or no row at
  // all: a page of the other view than the list holds, or one not placed, is
  // never mixed in.
  newflagRowNums: function(rowTexts, curX, curY) {
    const facts = { rowTexts: rowTexts, curX: curX, curY: curY, rows: rowTexts.length };
    const brd = classifyBoardListScreen(facts);
    const counts = !!(brd && brd.newflag);
    if (!counts && !this._newflag) return undefined;
    const none = new Array(rowTexts.length).fill(null);
    if (!brd || counts !== !!this._newflag) return none;
    const placed = this._placeNewflag(facts, brd);
    return placed ? placed.nums : none;
  },

  _settleEvent: function(facts, consumed) {
    return {
      type: 'settle',
      ctx: facts.ctx,
      inFlightKind: this._queue.inFlightKind,
      consumed: !!consumed,
      sameVariant: !!(facts.brd && facts.brd.variant === this._variant),
      shortPage: this._isShortPage(facts),
      landedSameList: this._landedSameList(facts),
      holdReason: this._holdReason,
      lostOpen: this.holdsLostOpen(),
      withinResumeGrace: performance.now() - this._resumedAt < RESUME_GRACE_MS,
      engageEligible: this._engageEligible()
    };
  },

  // 退板落地的這一幀，還是我們進板前那一份清單嗎？（suspended → active 的守門）
  //
  // 編號＝絕對位置，但**同變體的不同清單共用同一個編號空間形狀**：分類看板的
  // 目錄列（`NBRD_FOLDER`）按 Enter 會遞迴進另一份 choose_board，footer 變體
  // 一模一樣（board.c:1279-1290 只看 IS_LISTING_FAV/IN_CLASS）⇒ 只比 variant ＋
  // 「落點編號在緩衝裡」會把兩份清單混進同一個緩衝。
  // 判準＝落點那一列的**板名**要跟緩衝裡同編號那一列相同。那是我們剛剛讀完的
  // 看板（`num` 是 static，board.c:1646 ⇒ 退板一定停在原處），對不上就代表
  // 畫面換了一份清單。板名不會因為讀過而變（變的是 cols 8-9 的未讀標記）。
  //
  // **整頁指紋**（2026-09-12）：只比游標那一列不夠。開板的落點守門放寬成排除法
  //（見 `_enqueueLandingKey`）之後，群組看板遞迴進另一份 choose_board 也會經過
  // suspended，而它的落點是第 1 列（board.c:1985 `num = 0`）——第 1 列剛好同名
  // 就會把兩份清單 merge 進同一個緩衝（靜默錯誤）。所以整頁掃一遍：落地頁每一列
  // 只要在緩衝裡有同編號的列，板名就必須一致；有任一列矛盾就不是同一份清單。
  // 緩衝沒有的編號不算證據（落地頁本來就可能比緩衝多出邊界列）。
  //
  // Shown again from its live layer (#122), the list is the page the reader
  // left: only a confirmed mismatch rebuilds it. When PTT's cursor row cannot
  // be checked (its number is not in the buffer, or its name is unreadable),
  // the other rows of PTT's page decide, and a page with nothing to check
  // keeps the list.
  _landedSameList: function(facts) {
    const brd = facts && facts.brd;
    if (!brd) return false;
    const buffered = brd.cursorNum != null ? this._rowTextOf(brd.cursorNum) : null;
    const name = buffered ? rowName(facts.rowTexts[facts.curY] || '', brd.variant) : null;
    if (!name) {
      if (!this._core.navigationStack?.showsLayerOf?.(PAGE.BOARD_LIST)) return false;
      return !this._listContradicts(facts);
    }
    if (name !== rowName(buffered, brd.variant)) return false;
    return !this._listContradicts(facts);
  },

  // 這一頁有沒有任何一列跟緩衝裡同編號的列板名不同（＝畫面換了一份清單）。
  // 緩衝沒有的編號、解析不出板名的列（分隔線）不算證據。
  _listContradicts: function(facts, keptRows) {
    const nums = (facts && facts.brd && facts.brd.nums) || [];
    for (let r = 0; r < nums.length; ++r) {
      if (nums[r] == null) continue;
      const bufText = keptRows ? rowToText(keptRows.get(nums[r])) : this._rowTextOf(nums[r]);
      if (!bufText) continue;
      const a = rowName(facts.rowTexts[r] || '', facts.brd.variant);
      const b = rowName(bufText, facts.brd.variant);
      if (a && b && a !== b) return true;
    }
    return false;
  },

  // 好讀開著＝L1 凍結交易＋L2 自動回復生效；關掉＝看板列表回到原生。
  _autoResumeEnabled: function() {
    return easyReadingOn(readValuesWithDefault());
  },

  // 好讀開著 ∧ 終端機列數合法 ∧ 文章好讀沒有正在讀文（同 list_session 的守門，
  // 那條是為了不與文章模式的 render 分支搶畫面）。
  // 列數下界 24 ＝ server 端的 clamp（`mbbsd/term.c:55`）；**不是** `=== 24`，
  // 理由與 list_session._engageEligible 完全相同（見該處長註解）。
  _engageEligible: function() {
    return (
      easyReadingOn(readValuesWithDefault()) &&
      this._termBuf.rows >= 24 &&
      !this._termBuf.startedEasyReading
    );
  },

  // ---- 靜置探針（非導覽操作完成 → 自動回平滑捲動）----------------------------
  // 形狀與 list_session 完全相同（同一個 PTT、同一條線路、同一組洞），差別只有
  // 「回復＝重新 seed」而不是 resume 舊緩衝：_enterNative 已經把緩衝丟光了。

  // 使用者往 PTT 送了 byte。**只記時間戳，不得有任何其他副作用**（不變量 N2）。
  noteNativeInput: function() {
    this._lastUserByteAt = performance.now();
    this._scheduleResumeProbe();
  },

  _scheduleResumeProbe: function(delay) {
    if (this._resumeProbe) {
      clearTimeout(this._resumeProbe);
      this._resumeProbe = null;
    }
    if (this._holdReason !== 'passthrough') return;
    if (!this._autoResumeEnabled()) return;
    const self = this;
    this._resumeProbe = setTimeout(function() {
      self._resumeProbe = null;
      self._tryResumeProbe();
    }, delay == null ? RESUME_QUIET_MS : delay);
  },

  _cancelResumeProbe: function() {
    if (!this._resumeProbe) return;
    clearTimeout(this._resumeProbe);
    this._resumeProbe = null;
  },

  // 只讀不寫（不變量 N2）：量當下畫面，唯一的輸出是一個合成事件。
  // now: the frame that settled is known to be the end of the operation (a
  // held board search landed, #190, resumeNow; or the help menu is over,
  // resumeAfterHelp), so there is no quiet time to wait for, and the reader is
  // told nothing: the screen never changed under them.
  _tryResumeProbe: function(now) {
    if (this._holdReason !== 'passthrough' || !this._autoResumeEnabled()) return;
    // PTT's answer is still being taken in (see ListSession._tryResumeProbe).
    if (!now && this._termBuf.hasPendingServerFrame?.(this._termBuf.settleSnapshot?.serverWrites ?? 0))
      return this._scheduleResumeProbe();
    const quietSince = Math.max(this._lastServerActivityAt, this._lastUserByteAt);
    const waited = performance.now() - quietSince;
    if (!now && waited < RESUME_QUIET_MS) return this._scheduleResumeProbe(RESUME_QUIET_MS - waited);
    // 「PTT 完全忽略這個鍵」是零 byte 零 settle ⇒ 命令只能等 timeout，這裡補排一次。
    if (this._queue.inFlightKind) return this._scheduleResumeProbe();
    const facts = this._collectFacts(null);
    // 等下一個 settle 重新排（now：照一般收尾交給靜置探針）。
    if (facts.ctx !== 'brdlist') return now ? this._scheduleResumeProbe() : undefined;
    const event = this._settleEvent(facts, null);
    event.type = 'resume-probe';
    const before = this.state;
    // Read before the dispatch: presenting the list can end a Back's handoff.
    const underHandoff = !!this._core?.navigationStack?.handingOff;
    this._dispatch(event, facts);
    if (now) {
      if (this.state !== 'active') this._scheduleResumeProbe();
      return;
    }
    // 換畫面永不靜默（不變量 N7）：使用者沒按任何鍵，畫面卻換回來了。
    // Not under a Back's handoff: the reader sees the stack's page, not this
    // swap, and the stack speaks for it (a stalled layer's message must stay,
    // live-layers rule 4), as ListSession._tryResumeProbe does.
    if (before !== this.state && this.state === 'active' && !underHandoff && this._view.flashListHint)
      this._view.flashListHint('操作完成，已回到平滑捲動', 2000);
  },

  // The board search held the page (#190) and PTT's board list is back.
  resumeNow: function() {
    if (this.state !== 'functionMode') return;
    this._cancelResumeProbe();
    this._tryResumeProbe(true);
  },

  _dispatch: function(event, facts) {
    const r = transitionBoardListSession(this.state, event);
    if (r.next !== this.state)
      this._core.debugRecorder?.log('boardList.transition', {
        from: this.state,
        event: event,
        to: r.next
      });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) this._runAction(r.actions[i], facts);
  },

  _runAction: function(action, facts, firstRows = null) {
    switch (action) {
      case 'seed': {
        this._seed(facts, firstRows);
        // An open that landed on another board list, such as a class group's.
        const another = this._openedAnother;
        this._openedAnother = false;
        if (another && this._openFrom) this._trail.push(this._openFrom);
        this._openFrom = null;
        return this._presented(another);
      }
      case 'first-page':
        return this._readFirstPage(facts);
      case 'start-fill':
        return this._startFill();
      case 'continue-fill':
        return this._maybeFill();
      case 'rebuild':
        this._rebuild(facts);
        return this._presented();
      case 'enter-native':
        return this._enterNative(facts);
      case 'suspend':
        return this._suspend({ flush: true });
      case 'resume-in-place':
        // Back on the list a board was opened from: nothing else was opened.
        this._openedAnother = false;
        this._openFrom = null;
        this._resumeShown(facts);
        this._presented();
        // 進板時被 flush 掉的背景填充要接回去（緩衝可能還沒填到 _fillTarget）。
        return this._maybeFill();
      case 'cleanup':
        return this._cleanup();
      default:
        return; // move-selection / begin-* 帶鍵盤上下文，由 onKeyDown 執行
    }
  },

  // A board list the reader can use is on screen: a revealed one may hand off
  // to it (#31). `another`: a list other than the one shown before, such as
  // a class group's.
  _presented: function(another) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const core = this._core;
    core.articleGestures?.pagePresented(PAGE.BOARD_LIST, { another: !!another });
    core.reconnectResume?.pagePresented?.();
  },

  // ---- 外部入口 --------------------------------------------------------------

  // The engaged list is the class root (#229), which PTT draws without a list
  // header: its pageState reads as a menu.
  showsClassRoot: function() {
    return this.state === 'active' && this._variant === 'classroot';
  },

  // pref 在畫面靜止時被打開（不會再有 settle 了）：把當下畫面當成剛 settle 評估。
  evaluateNow: function() {
    if (this.state !== 'idle') return;
    const facts = this._collectFacts(null);
    this._dispatch(this._settleEvent(facts, null), facts);
  },

  disable: function() {
    this._trail = [];
    this._openFrom = null;
    this._dispatch({ type: 'pref-off' }, null);
  },

  // 外部序列化導覽（aid_navigation / long_push）要接管這條線路：先停到原生鏡像，
  // 把中間的 settle 吸收掉，別讓我們自己的交易插隊。
  beginExternalNavigation: function() {
    // suspended 與 idle 同樣「我們不在畫面上」⇒ 不要動（此前進板就是 idle，
    // 這裡的早退路徑本來就涵蓋了板內的 AID 導覽）。切原生鏡像只會白丟緩衝，
    // 而序列真的把我們帶回別份清單時，退板落地的 landedSameList 指紋會擋下來。
    if (this.state === 'idle' || this.state === 'suspended') return;
    this.state = 'functionMode';
    // 'external'：**永不自動解除**（不變量 N1）——序列途中的 brdlist 幀很多，
    // 讓靜置探針看到就會把別人的序列從中間截斷。
    this._enterNative(null, { hold: 'external' });
  },

  // 外部序列收尾（reading_record.releaseExternal）：停在看板列表時把 'external'
  // 換成 'passthrough'，交回靜置探針（同 list_session.endExternalNavigation）。
  // An external sequence holds the board list, or has ended and the resume
  // probe has yet to measure the list it left (the reconnect recovery, #188).
  returningFromExternal: function() {
    return this.state === 'functionMode' && (this._holdReason === 'external' || this._holdReason === 'passthrough');
  },

  endExternalNavigation: function() {
    if (this.state !== 'functionMode' || this._holdReason !== 'external') return;
    this._holdReason = 'passthrough';
    this._scheduleResumeProbe();
  },

  // 閱讀紀錄的看板列表量測：{ kind:'boardList', variant, topNum, scrollFrac, cursorNum }。
  // 視口在 DOM 上 ⇒ 從 scrollTop 現場換算（不改欄位）；否則 session 手上的錨。
  readingPosition: function() {
    if (this.state === 'idle' || this._variant == null) return null;
    let topNum = this._topNum;
    let frac = Math.max(0, this._scrollFrac || 0);
    const screen = this._screen();
    const nums = this._termBuf.brdListLineNums || [];
    if (
      this._renderMode === 'buffer' &&
      nums.length &&
      screen &&
      screen.getListScrollTop &&
      (!screen.hasListViewport || screen.hasListViewport())
    ) {
      const rowH = this._rowHeight();
      if (rowH > 0) {
        const t = topPosFromScrollTop({ scrollTop: screen.getListScrollTop(), rowH: rowH });
        topNum = nums[Math.max(0, Math.min(t.pos, nums.length - 1))];
        frac = Math.max(0, t.frac || 0);
      }
    }
    if (topNum == null) return null;
    return {
      kind: 'boardList',
      variant: this._variant,
      topNum: topNum,
      scrollFrac: frac,
      cursorNum: this._selectedNum
    };
  },

  // The layer keeps this page if PTT reuses the session for a child list.
  listPage: function() {
    const buffer = this._view.snapshotBoardListBuffer?.();
    const position = this.readingPosition();
    if (!buffer || !position) return null;
    return {
      ...position, buffer, newflag: this._newflag,
      edgeUp: this._edgeUp, edgeDown: this._edgeDown,
      unansweredUp: this._unanswered.up, unansweredDown: this._unanswered.down,
      fillTarget: this._fillTarget, fillPages: this._fillPages
    };
  },

  // 閱讀紀錄要求還原：等下一次 seed（靜置探針自動回平滑捲動）驗證後套用。
  // Already back on the same list (a closed help sheet, resumeAfterHelp): it
  // counts as verified and applies in this frame, as in
  // ListSession.requestViewportRestore, instead of waiting for a seed.
  requestViewportRestore: function(record) {
    if (!record || record.topNum == null) return;
    const shown =
      this.state === 'active' &&
      this._renderMode === 'buffer' &&
      record.variant != null &&
      record.variant === this._variant;
    this._pendingViewport = {
      topNum: record.topNum,
      scrollFrac: record.scrollFrac || 0,
      variant: record.variant,
      cursorNum: record.cursorNum,
      at: Date.now(),
      adopted: shown,
      fills: 0
    };
    this._core.debugRecorder?.log('boardList.viewportRestore', {
      action: shown ? 'adopted' : 'saved',
      topNum: record.topNum,
      cursorNum: record.cursorNum
    });
    if (shown) this._forceRedraw();
  },

  _dropPendingViewport: function(reason) {
    if (!this._pendingViewport) return;
    this._core.debugRecorder?.log('boardList.viewportRestore', {
      action: 'dropped',
      reason: reason,
      topNum: this._pendingViewport.topNum
    });
    this._pendingViewport = null;
  },

  // seed 的落點：同變體＋游標仍停在發起的那一列 ⇒ 錨有效，等它進緩衝。
  _adoptPendingViewport: function(facts) {
    const p = this._pendingViewport;
    if (!p) return;
    const brd = facts && facts.brd;
    const landing = brd ? { variant: brd.variant, cursorNum: brd.cursorNum } : null;
    if (!boardListRecordMatches(p, landing)) return this._dropPendingViewport('mismatch');
    p.adopted = true;
    this._core.debugRecorder?.log('boardList.viewportRestore', { action: 'adopted', topNum: p.topNum });
  },

  // 每次重繪：錨進緩衝且捲得到（或已到底）⇒ 套用；逾時／到頂到底都找不到 ⇒ 丟棄。
  _tryApplyPendingViewport: function(rowH, maxScrollTop) {
    const p = this._pendingViewport;
    if (!p || !p.adopted) return;
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const pos = this._posOfNum(p.topNum);
    if (pos !== -1 && (this._edgeDown || this._unanswered.down || pos * rowH + p.scrollFrac <= maxScrollTop)) {
      this._topNum = p.topNum;
      this._scrollFrac = p.scrollFrac;
      this._landingLastNum = null;
      this._pendingViewport = null;
      this._core.debugRecorder?.log('boardList.viewportRestore', { action: 'applied', topNum: p.topNum });
      return;
    }
    if (Date.now() - p.at > PENDING_VIEWPORT_MAX_MS || p.fills >= PENDING_VIEWPORT_MAX_FILLS)
      this._dropPendingViewport('lost');
  },

  // 待還原錨還沒進緩衝（或捲不到）時要往哪邊補：-1 上、1 下、0 不用／補不了。
  _pendingFillDir: function() {
    const p = this._pendingViewport;
    if (!p || !p.adopted || p.fills >= PENDING_VIEWPORT_MAX_FILLS) return 0;
    const nums = this._termBuf.brdListLineNums || [];
    if (!nums.length) return 0;
    const pos = this._posOfNum(p.topNum);
    if (pos === -1) {
      if (p.topNum < nums[0]) return this._edgeUp || this._unanswered.up ? 0 : -1;
      return this._edgeDown || this._unanswered.down ? 0 : 1;
    }
    // 在緩衝裡但下方不足一個視口：往下補到捲得到為止。
    if (!this._edgeDown && !this._unanswered.down && nums.length - pos < this._bodyRows()) return 1;
    return 0;
  },

  // ---- 鍵盤 -----------------------------------------------------------------

  onKeyDown: function(e) {
    // 瀏覽器／app 層的剪貼簿組合鍵留給 term_view 後面那幾個 handler。判定與
    // list_session 共用 term_keyboard.isBrowserClipboardEvent（**'x' 不在裡面**）。
    // 該述詞裡的 **`!e.altKey` 是合約的一部分，別拿掉**：Alt+C/A/V 要送 ^C/^A/^V 給 PTT。
    const clipboard = isBrowserClipboardEvent(e);
    // Alt remap（Alt＝PTT 的 Ctrl，全 26 字母）是**本 app 自己造的送鍵入口**，不是
    // 瀏覽器快捷鍵 ⇒ 與 Ctrl 組合同級：好讀沒有呈現的功能，拒絕（#192）。非字母的
    // Alt 組合才是瀏覽器的，維持放行。
    // 判定一律走 term_keyboard.isAltRemapEvent，理由同 list_session.onKeyDown。
    const altRemap = isAltRemapEvent(e) ? altRemapCharCode(e) : null;
    if (clipboard || (e.altKey && altRemap === null) || e.metaKey) return;

    // Back on 即時熱門看板 held after its refresh left it (#411): PTT shows
    // 分類看板, which the Back reveals.
    if (e.key === 'ArrowLeft' && !e.shiftKey && !e.ctrlKey && this.leavesHeldToParent()) {
      e.preventDefault();
      this._leaveHeldToParent();
      return;
    }
    if (this._busyHint()) {
      e.preventDefault();
      return;
    }
    if (this.state !== 'active') return;
    // 使用者自己動了 ⇒ 待還原的視野作廢（不可以在他動過之後把畫面拉回去）。
    this._dropPendingViewport('user-key');
    this._stopWalk();

    if (altRemap !== null) {
      // _classifyKey 走不到：keyEventToBytes 對 altKey 一律回 null ⇒ 判成 'ignore'。
      // 排在 state gate 之後：交易在飛時與其他鍵一樣被吞掉並給提示。
      // **排在 _classifyKey 之前是承重的**：看板列表的 b 是 PgUp 同義鍵
      //（board.c:1763），j/k/n/p 是上下移動，順序一反 Alt+B 就變成本地翻頁。
      e.preventDefault();
      this._refuseUnsupported();
      return;
    }

    const key = this._classifyKey(e);
    if (key.class === 'ignore') return; // 不 preventDefault：F12／CapsLock 歸瀏覽器
    e.preventDefault();
    if (key.class === 'unsupported') {
      this._refuseUnsupported();
      return;
    }
    if (key.class === 'help') {
      this._beginHelp();
      return;
    }
    if (key.class === 'jump-digit') {
      this._beginJumpCollect(key.digit);
      return;
    }
    if (key.class === 'native-inplace') {
      this._beginInplaceTransaction(key.bytes);
      return;
    }
    if (key.class === 'list-toggle') {
      this._beginToggle(key.toggle);
      return;
    }
    // The board list's Back aliases share the same live-layer route as ←.
    if (key.class === 'leave' && e.key !== 'ArrowLeft' &&
        this._core.articleGestures?.handleBack?.({ key: 'ArrowLeft' })) return;
    this._runKeyClass(key, { repeat: !!e.repeat });
  },

  _runKeyClass: function(key, opts) {
    const r = transitionBoardListSession(this.state, {
      type: 'key',
      keyClass: key.class
    });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      const a = r.actions[i];
      if (a === 'move-selection') this._moveSelection(key.op, opts);
      else if (a === 'begin-open') this._beginOpen();
      else if (a === 'begin-leave') this._beginLeave();
      else this._runAction(a, null);
    }
  },

  // 白名單即合約。同義鍵集合照 board.c:1751-1840 的 switch（newui：`board.c#boardlist_cmds`，同一組）：
  //   PgUp: KEY_PGUP / 'P' / 'b'（**多了 'b'**，read.c 沒有）
  //   PgDn: KEY_PGDN / ' ' / 'N'
  //   ↑: KEY_UP / 'p' / 'k'   ↓: KEY_DOWN / 'n' / 'j'
  //   End: KEY_END / '$'      Home: KEY_HOME / '0'（'0' 在 board.c 就是 Home）
  //   開: KEY_RIGHT / KEY_ENTER / 'r' / 'l'
  //   離開: KEY_LEFT / 'q' / 'e'（舊 choose_board `case 'e'` fall through 到 'q'；newui `board_cmd_quit`）
  // Aliases follow the help screen of PTT (psb.c): Ctrl-N moves down, Ctrl-B/Ctrl-F
  // page, `H`/`?` are help, `Q` leaves. Every other Ctrl combination stays refused.
  // Ctrl-P is NOT the up alias here: the page table (board.c) binds it to pasting
  // the tagged boards, and a page table takes precedence over psb.c.
  // Easy reading keeps only the keys of the features it presents (#192): `h`
  // is help (the help menu sheet), and every other key is 'unsupported'.
  _classifyKey: function(e, variant = this._variant) {
    // 送不出任何 byte 的鍵（CapsLock / F1-F12 / NumLock…）：吞掉、不轉態。
    // 判準就是送出路徑本身（term_keyboard），不硬列鍵清單。
    if (keyEventToBytes(e) == null) return { class: 'ignore' };
    if (e.ctrlKey) {
      // Ctrl aliases of kept functions (psb.c); the rest (Ctrl-S search…) is refused.
      if (!e.altKey && !e.metaKey && !e.shiftKey) {
        switch (e.key) {
          case 'n': return { class: 'nav', op: 'down' };
          case 'b': return { class: 'nav', op: 'pgup' };
          case 'f': return { class: 'nav', op: 'pgdn' };
        }
      }
      return { class: 'unsupported' };
    }
    if (e.key === 'h' || e.key === 'H' || e.key === '?') return { class: 'help' };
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
      case 'b':
        return { class: 'nav', op: 'pgup' };
      case 'PageDown':
      case ' ':
      case 'N':
        return { class: 'nav', op: 'pgdn' };
      case 'Home':
      case '0':
        return { class: 'nav', op: 'home' };
      case 'End':
      case '$':
        return { class: 'nav', op: 'end' };
      case 'Enter':
      case 'ArrowRight':
      case 'r':
      case 'l':
        return { class: 'open' };
      case 'ArrowLeft':
      case 'q':
      case 'Q':
      case 'e':
        return { class: 'leave' };
      default:
        if (/^[1-9]$/.test(e.key)) return { class: 'jump-digit', digit: e.key };
        if (e.key.length === 1 && LIST_TOGGLE_KEYS[e.key]) return this._toggleClass(e.key, variant);
        // A 類鍵（INPLACE_KEYS）：原地重繪 ⇒ 凍結交易，全程不切原生。
        // 好讀關掉時 session 不運作；這裡的檢查只防關掉途中的殘留呼叫。
        if (
          e.key.length === 1 &&
          INPLACE_KEYS.indexOf(e.key) !== -1 &&
          this._autoResumeEnabled()
        )
          return { class: 'native-inplace', bytes: keyEventToBytes(e) };
        return { class: 'unsupported' };
    }
  },

  // 畫面上的功能鍵按鈕（`[←][q]回上層` / `[→][r]閱讀` / `[c]新文章`…）點下去。
  // 與 list_session.onFunctionKey 同形：byte 層只認明確的方向／翻頁序列與說明，
  // 其餘一律拒絕（#192）。
  onFunctionKey: function(bytes) {
    if (this._renderMode === 'native') return false;
    if (this._busyHint()) return true;
    if (this.state !== 'active') return false;
    if (!bytes) return true;
    const cls = this._classifyBytes(bytes);
    if (cls.class === 'unsupported') {
      // The footer's `s` button is board search, which PttChrome's search
      // sheet presents: the same gate as the `s` key (term_view.onKeyDown).
      if (tryOpenSearchModal(this._core, bytes, null)) return true;
      this._refuseUnsupported();
      return true;
    }
    if (cls.class === 'help') {
      this._beginHelp();
      return true;
    }
    if (cls.class === 'list-toggle') {
      this._dropPendingViewport('user-key');
      this._stopWalk();
      this._beginToggle(cls.toggle);
      return true;
    }
    this._runKeyClass(cls, null);
    return true;
  },

  onMouseExitClick: function() {
    return this.onFunctionKey(LEFT_ARROW);
  },

  _classifyBytes: function(bytes) {
    switch (bytes) {
      case '\x1b[A':
        return { class: 'nav', op: 'up' };
      case '\x1b[B':
        return { class: 'nav', op: 'down' };
      case '\x1b[5~':
        return { class: 'nav', op: 'pgup' };
      case '\x1b[6~':
        return { class: 'nav', op: 'pgdn' };
      case '\x1b[1~':
        return { class: 'nav', op: 'home' };
      case '\x1b[4~':
        return { class: 'nav', op: 'end' };
      case '\x0e':
        return { class: 'nav', op: 'down' };
      case '\x02':
        return { class: 'nav', op: 'pgup' };
      case '\x06':
        return { class: 'nav', op: 'pgdn' };
      case '\x1b[C':
      case '\r':
        return { class: 'open' };
      case LEFT_ARROW:
        return { class: 'leave' };
      case 'h':
      case 'H':
      case '?':
        return { class: 'help' };
      case 'Q':
        return { class: 'leave' };
      default:
        // The hot-key row's `[c]新文章` and `[S]排序` buttons (#221).
        if (LIST_TOGGLE_KEYS[bytes]) return this._toggleClass(bytes);
        return { class: 'unsupported' };
    }
  },

  // 交易在飛時吞掉輸入 —— 但**永不靜默**（不變量：吞掉使用者的輸入必須有提示）。
  // 回 true ＝已吞掉。
  _busyHint: function() {
    if (this.state !== 'opening' && !(this.state === 'functionMode' && this._renderMode === 'frozen'))
      return false;
    if (this._view.flashListHint)
      this._view.flashListHint(this.failed() ? FAILED_KEY_HINT : '看板列表：指令處理中，請稍候…');
    return true;
  },

  // 線路出口的 fail-closed 守門（2026-09-19）。與 list_session.adoptUserBytes 同一份
  // 合約與同一個決策函式，推導見 `list_user_bytes.js` 檔頭。
  adoptUserBytes: function(bytes, opts) {
    if (!bytes) return false;
    // conv ＝ Unicode 文字 ⇒ 文字的拒絕提示（同 list_session.adoptUserBytes）。
    if (opts && opts.conv) {
      if (this._renderMode !== 'buffer' && this._renderMode !== 'frozen') return false;
      return this.noteTextInput(bytes);
    }
    const verdict = decideUserBytes({ renderMode: this._renderMode, state: this.state });
    if (verdict === PASS) return false;
    if (verdict === SWALLOW) {
      this._busyHint(); // 不變量 N7：吞鍵永不靜默（條件與 decideUserBytes 同源）
      return true;
    }
    // Bytes over the buffer that came through no entrance easy reading
    // presents: refused like a key (#192).
    this._refuseUnsupported();
    return true;
  },

  // ---- 拒絕與說明 ------------------------------------------------------------

  // Easy reading keeps only the keys of the features it presents (#192, the
  // board-list counterpart of #159): nothing is sent, state and render mode
  // stay, and the reader is told at error level (list_refusal.js).
  _refuseUnsupported: function(what) {
    refuseUnsupported(this._view, what || 'key');
  },

  // Help (`h`, the footer's help button): PTT's help screen is asked for
  // through the serialized sequence, and the help menu sheet presents it over
  // the board list, which help_menu holds on screen (expect). The rows the
  // reader sees are kept, so the list comes back as it was once PTT left its
  // help screen (resumeAfterHelp). `h` goes out at once, without moving PTT's
  // cursor to the selected board first (#222): a command picked from the sheet
  // is typed on this list afterwards and syncs the cursor itself if it needs it.
  _beginHelp: function() {
    // The native excursion asks PTT for the list anew (#125).
    this._core.navigationStack?.spend('nativePassthrough', 'board');
    this._core.helpMenu?.expect(this);
    // _topNum is only refreshed at render time: take the anchor the reader
    // sees now (the live scrollTop), before the sync leg freezes the list,
    // so the kept list comes back where the reader scrolled it.
    const pos = this.readingPosition();
    if (pos) {
      this._topNum = pos.topNum;
      this._scrollFrac = pos.scrollFrac;
    }
    this._beginPassthroughBytes('h', { kind: 'help', hint: null, keepList: true, noSync: true });
  },

  // A key the help menu sheet offers (help_menu.js, #222): whether this list
  // refuses it when typed. The board search key opens the search sheet before
  // the list sees it (term_view.onKeyDown); the rest is the list's own table.
  wouldRefuse: function(k) {
    const ctrl = !!(k && k.ctrlKey);
    if (!ctrl && searchKeyOpensSheet(k.key, OWNER_BOARD_LIST)) return false;
    const c = this._classifyKey({ key: k.key, ctrlKey: ctrl, altKey: false, metaKey: false, shiftKey: false });
    return c.class === 'unsupported' || c.class === 'ignore';
  },

  // PTT left its help screen (help_menu.noteScreen). listKept: PTT saw only
  // help keys (the detached sheet, #222, or a sheet closed while PTT still
  // showed its help screen) and redrew the list the reader still sees under
  // the sheet. That list comes back with its rows,
  // selection and scroll position, in this frame. Otherwise (an item was run
  // from the native screen, or PTT's page is another list) it is rebuilt from
  // PTT's page at once instead of after the idle probe's wait.
  resumeAfterHelp: function(listKept) {
    const kept = this._helpList;
    this._helpList = null;
    if (this.state !== 'functionMode' || this._holdReason !== 'passthrough') return;
    this._cancelResumeProbe();
    if (listKept && kept && this._resumeHeldList(kept)) return;
    this._tryResumeProbe(true);
  },

  // The board list PTT shows is the one held (same variant, no row naming
  // another board, the cursor on a numbered row): back to the buffer with the
  // reader's anchor. Like _resumeInPlace, the anchor never moves (N6).
  _resumeHeldList: function(kept) {
    if (this._queue.inFlightKind || !this._engageEligible()) return false;
    const facts = this._collectFacts(null);
    const brd = facts.brd;
    if (facts.ctx !== 'brdlist' || !brd || brd.variant !== kept.variant) return false;
    if (brd.cursorNum == null || this._listContradicts(facts)) return false;
    this.state = 'active';
    this._holdReason = null;
    this._resumedAt = performance.now(); // N4: PTT's leftover frames
    this._variant = kept.variant;
    this._selectedNum = kept.selectedNum;
    this._serverNum = brd.cursorNum;
    this._topNum = kept.topNum;
    this._scrollFrac = kept.scrollFrac;
    this._renderMode = 'buffer';
    this._view.hideCursor();
    // This frame's anchor is the held one, not whatever the viewport reads.
    this._anchorOverride = true;
    this._forceRedraw();
    this._maybeFill();
    return true;
  },

  // passthrough 的共用序列：真游標落後就先跳號同步（`v`/`m`/`t`/`D` 這些鍵都是
  // **對游標所在那一列**動作的），再切原生鏡像，最後才把鍵送出去。
  // 兩步一定要序列化：同一 tick 送 "N\r" + 鍵會踩 pttbbs 的 typeahead（協定 §2）。
  // opts.resumeOnLanding（只對多步序列）＝凍結交易、最後一步落地即回平滑捲動，
  // 見 _beginLandingTransaction。
  _beginPassthroughBytes: function(bytes, opts) {
    const kind = (opts && opts.kind) || 'native-key';
    const hint =
      opts && 'hint' in opts
        ? opts.hint
        : '已切至原生操作' + NATIVE_RESUME_HINT;
    // bytes 是字串 ＝ 一步；是陣列 ＝ 多步序列（每步 {keys, kind, expect, onDone,
    // onFail}），合約同 list_session._beginPassthroughBytes：第 n+1 步只在第 n 步的
    // onDone 裡 enqueue（搜尋彈窗的「s → 等 prompt → 板名」靠它，article_search.js）。
    const steps = Array.isArray(bytes) ? bytes : [{ keys: bytes, kind: kind }];
    if (opts && opts.resumeOnLanding && Array.isArray(bytes) && this._autoResumeEnabled())
      return this._beginLandingTransaction(steps, { noSync: !!opts.noSync });
    const r = transitionBoardListSession(this.state, {
      type: 'key',
      keyClass: 'passthrough'
    });
    this.state = r.next;
    const self = this;
    const keepList = !!(opts && opts.keepList);
    const finish = function() {
      self._enterNative(null, { keepList: keepList });
      self._enqueuePassthroughStep(steps, 0);
      if (hint && self._view.flashListHint) self._view.flashListHint(hint, 4000);
    };
    // opts.noSync: the key does not act on the cursor row (help, #222). A
    // background fetch still on the wire is cut to about a round trip and the
    // queued ones dropped, so the key is not stuck behind them.
    if (opts && opts.noSync) {
      this._queue.flushPendingKind(BRD_CMD_PREFIX + 'fetch');
      this._expediteBackground();
      return finish();
    }
    if (this._selectedNum != null && !this._cursorOnSelection()) {
      this._freezeForTransaction();
      // A sync that fails sends nothing: the key would act on another row (#158).
      this._enqueueCursorSyncJump('native-sync-jump', finish, function(reason) {
        if (opts && opts.onSyncFail) opts.onSyncFail(reason);
        self._fail('游標同步逾時');
      });
      return;
    }
    finish();
  },

  // 多步序列的凍結版（opts.resumeOnLanding，好讀開著才走）：
  // 形狀與理由同 list_session._beginLandingTransaction —— 畫面凍住 →（必要時）跳號
  // 同步真游標 → 逐步送真鍵 → 最後一步落地那一幀就 seed 回平滑捲動，**全程不切原生
  // 鏡像**、不等靜置探針。前提同樣是最後一步從 prompt 送出（游標原在 prompt 那一列），
  // 落地幀游標 park 在看板列＝server 重畫完才停過來的。認不出 ⇒ 停原生鏡像交給探針。
  // 用的：看板列表重新整理（`/` → ⏎，screen_refresh.js）。
  // opts.noSync: the steps do not act on the cursor row (a refresh that leaves
  // the list and enters it again, list_refresh.js), so PTT's cursor is not
  // synced first.
  _beginLandingTransaction: function(steps, opts) {
    const r = transitionBoardListSession(this.state, { type: 'key', keyClass: 'transact' });
    this.state = r.next; // functionMode（吸收在途 settle／吞鍵），render 是 frozen
    this._freezeForTransaction();
    const self = this;
    const send = function() {
      self._enqueuePassthroughStep(steps, 0, function(landed) {
        self._resumeFromLanding(landed);
      });
    };
    // 同步腿失敗不送序列（同 list_session）；第一步的 onFail 一定要叫（收閱讀紀錄
    // 書籤與在途旗標）。
    const abort = function() {
      if (steps[0].onFail) steps[0].onFail('sync');
      if (self.state === 'functionMode' && self._renderMode === 'frozen')
        self._fail('游標同步逾時');
    };
    if (!opts?.noSync && this._selectedNum != null && !this._cursorOnSelection()) {
      this._enqueueCursorSyncJump('native-sync-jump', send, abort);
      return;
    }
    send();
  },

  // 凍結序列最後一步落地：條件同靜置探針（reducer 的 resume-probe 分支），只差不必
  // 等靜置 ⇒ seed + start-fill（重新整理改寫了未讀旗標與人氣，緩衝整份過時；seed 會
  // 先驗證閱讀紀錄留下的待還原錨）。不合格 ⇒ 停在原生鏡像，交給靜置探針。
  _resumeFromLanding: function(landed) {
    // 落地前已經被別人接走（step 的 onDone 自己降級、cleanup、pref-off）⇒ 不碰。
    if (this.state !== 'functionMode' || this._renderMode !== 'frozen') return;
    if (landed && landed.ctx === 'brdlist' && this._engageEligible()) {
      this.state = 'active';
      // The sequence is over: the pill _freezeForTransaction lit goes out
      // (the background fill _startFill begins shows none).
      this._setLoading(false);
      this._seed(landed);
      this._startFill();
      return;
    }
    this._enterNative();
  },

  // onLanding（凍結序列專用）：合約同 list_session._enqueuePassthroughStep。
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
        return true; // 任何 settle 都是回應（畫面已經是原生鏡像，畫什麼都對）
      };
    this._queue.enqueue({
      keys: reached.keys,
      kind: BRD_CMD_PREFIX + (step.kind || 'native-key'),
      // 尾附 \f（同 list_session._enqueuePassthroughStep）：PTT 完全忽略某個鍵時
      // （無權限、非最愛清單按 `*`…）是**零 byte 零 settle**，命令只能等滿
      // PTT 沉默 SILENCE_MS 才 timeout ⇒ 使用者盯著原生畫面發呆，
      // 「操作完成後自動回平滑捲動」也無從觸發。協定 §6：igetch 全域攔截，
      // getdata/vgets/pmore/編輯器一律吃這條，零副作用。
      fullRepaint: 'fullRepaint' in step ? step.fullRepaint : true,
      expect: onLanding
        ? function(snap, facts) {
            const ok = expect(snap, facts);
            if (ok) landed = step.trustLanding === false ? null : facts;
            return ok;
          }
        : expect,
      onDone: function(result) {
        const stop = stepStop(result);
        if (stop) return fail(stop.reason, null, stop.hint);
        if (step.onDone) step.onDone(result);
        next(landed);
      },
      onFail: onLanding ? fail : step.onFail,
      onFlushed: step.onFlushed
    });
  },

  // ---- A 類鍵的凍結交易（L1：原地重繪的鍵全程不切原生）------------------------
  //
  // 形狀照抄 list_session._beginInplaceTransaction：凍住畫面 →（必要時）跳號同步
  // 真游標 → 送真鍵 → 等真回應 → 採用真落點。`t`/`v`/`V` 都是**對游標所在那一列**
  // 動作的（board.c:1802/1871），本地導覽零網路 ⇒ 真游標落後時必須先同步。
  // opts.onDone：落地回到 buffer 之後呼叫（右鍵「設為已讀」用來說結果）。
  _beginInplaceTransaction: function(bytes, opts) {
    const r = transitionBoardListSession(this.state, {
      type: 'key',
      keyClass: 'native-inplace'
    });
    this.state = r.next; // functionMode（吸收 settle／吞鍵），render 仍是 frozen
    // The key acts on the selected board: only its row takes PTT's rendering
    // while the list's rows are held (#125).
    this._view.retakeListRow?.(this._selectedNum, null, 'board');
    this._freezeForTransaction();
    const self = this;
    const send = function() {
      self._enqueueInplaceKey(bytes, opts && opts.onDone);
    };
    if (this._selectedNum != null && !this._cursorOnSelection()) {
      this._enqueueCursorSyncJump('inplace-sync-jump', send, function() {
        self._fail('操作逾時');
      });
      return;
    }
    send();
  },

  // ---- The list's view switches (`c`/`C`, `S`; #221) ---------------------------

  // A view switch typed or clicked on the list (_offersToggle).
  _toggleClass: function(key, variant = this._variant) {
    const which = LIST_TOGGLE_KEYS[key];
    if (!this._autoResumeEnabled() || !this._offersToggle(which, variant)) return { class: 'unsupported' };
    return { class: 'list-toggle', toggle: which };
  },

  // Which switch the list shown presents:
  //   newflag: the favorites and a class's boards. The class root (#229) has
  //            no column header to show the view, so it is refused there.
  //   sort:    a class's boards, where PTT flips the account's sort flag
  //            (refused on the class root, whose order is always by class,
  //            so nothing visible would change; the hot boards cannot be
  //            told apart from a class's list and keep it); the favorites (and their folders), where
  //            PTT rewrites their saved order once the reader confirms in
  //            easy reading's own sheet (_askFavSort).
  _offersToggle: function(which, variant = this._variant) {
    if (which === 'newflag' || which === 'sort') return variant === 'fav' || variant === 'class';
    return false;
  },

  // What the entrances offer (mobile toolbar "More", context menu, palette):
  // null when the list shown has no switch, else { counts, sort }: counts is
  // whether the number column shows article totals now (null: no such
  // switch); sort is 'favorites' (reorder the favorites, through the
  // confirmation sheet), 'switch' (PTT's by-name / by-class switch) or false.
  listToggles: function() {
    if (this._renderMode === 'native' || (this.state !== 'active' && this.state !== 'functionMode')) return null;
    if (!this._autoResumeEnabled()) return null;
    const counts = this._offersToggle('newflag') ? !!this._newflag : null;
    const sort = !this._offersToggle('sort') ? false : this._variant === 'fav' ? 'favorites' : 'switch';
    return counts == null && !sort ? null : { counts: counts, sort: sort };
  },

  // The entrances' way in, as the key. true = taken (busy shows the hint).
  toggleCounts: function() {
    return this._runToggle('newflag');
  },

  toggleSort: function() {
    return this._runToggle('sort');
  },

  _runToggle: function(which) {
    if (this._renderMode === 'native') return false;
    if (this._busyHint()) return true;
    if (this.state !== 'active' || !this._autoResumeEnabled()) return false;
    if (!this._offersToggle(which)) {
      this._refuseUnsupported();
      return true;
    }
    this._dropPendingViewport('user-key');
    this._stopWalk();
    this._beginToggle(which);
    return true;
  },

  // A switch is no page change: the list stays on screen, frozen, while PTT
  // answers (like `t`/`v`, #125), then is rebuilt from PTT's new page alone.
  //   1. the key (`c` or `S`) with a repaint: PTT redraws the list, its cursor
  //      somewhere on it;
  //   2. a jump to the selected position, so the new page is one the session
  //      can place (in the article-count view no row shows its position);
  //   3. the buffer is rebuilt from that page and fills around it again.
  // `c` keeps every row in place, so the selected board stays selected. `S`
  // reorders the list: the rows held name other boards at their positions, so
  // the jump's page is placed by the position alone, and the selected board
  // stays selected when that page still shows it.
  _beginToggle: function(which) {
    if (!this._offersToggle(which)) {
      this._refuseUnsupported();
      return;
    }
    if (which === 'sort' && this._variant === 'fav') {
      this._askFavSort();
      return;
    }
    const r = transitionBoardListSession(this.state, { type: 'key', keyClass: 'native-inplace' });
    this.state = r.next; // functionMode, frozen: settles absorbed, keys swallowed with the hint
    this._dropPendingViewport('list-toggle');
    this._freezeForTransaction();
    const self = this;
    const sort = which === 'sort';
    const sel = this._selectedNum != null ? this._selectedNum : 1;
    const selName = sort ? parseBoardListName(this._rowTextOf(sel)) : null;
    const wasCounts = !!this._newflag;
    const counts = sort ? wasCounts : !wasCounts;
    const fail = function() {
      self._nfIgnoreBuffer = false;
      if (self.state === 'functionMode' && self._renderMode === 'frozen')
        self._fail(sort ? '切換排序逾時' : '切換顯示方式逾時');
    };
    this._core.debugRecorder?.log('boardList.toggle', { which: which, sel: sel, counts: counts });
    this._queue.enqueue({
      keys: sort ? 'S' : 'c',
      kind: BRD_CMD_PREFIX + 'list-toggle',
      fullRepaint: true,
      expect: function(snap, facts) {
        const brd = facts.brd;
        return !!(brd && brd.parked && brd.variant === self._variant && !!brd.newflag === counts);
      },
      onDone: function() {
        if (sort) self._nfIgnoreBuffer = true;
        self._enqueueToggleLanding(
          sel,
          sort ? '已切換看板排序（依板名／依類別）' : counts ? '看板列表改顯示文章數' : '看板列表改顯示看板編號',
          selName,
          counts,
          fail
        );
      },
      onFail: fail
    });
  },

  // `S` on the favorites (#221): PTT asks how to rewrite their saved order, a
  // change that cannot be undone. Easy reading asks first in its own sheet
  // (core.openFavSortChoice, ContextMenu's FavSortModal), which sends
  // nothing; only the reader's pick goes to PTT (reorderFavorites).
  _askFavSort: function() {
    const open = this._core.openFavSortChoice;
    if (typeof open === 'function' && open()) return;
    this._refuseUnsupported();
  },

  // The sheet's pick: 'name' or 'class'. true = taken (busy shows the hint);
  // false = no favorites list to reorder any more.
  reorderFavorites: function(order) {
    const answer = FAV_SORT_ANSWERS[order];
    if (!answer || this._renderMode === 'native') return false;
    if (this._busyHint()) return true;
    if (this.state !== 'active' || !this._autoResumeEnabled() || this._variant !== 'fav') return false;
    this._dropPendingViewport('user-key');
    this._stopWalk();
    this._beginFavSort(answer);
    return true;
  },

  // `S`, then the answer to PTT's prompt with Enter (vans reads a line); the
  // list stays frozen on screen through the prompt and PTT's reload, then is
  // rebuilt from the landed page as after the sort switch, the selection
  // following its board's name.
  _beginFavSort: function(answer) {
    const r = transitionBoardListSession(this.state, { type: 'key', keyClass: 'native-inplace' });
    this.state = r.next;
    this._dropPendingViewport('list-toggle');
    this._freezeForTransaction();
    const self = this;
    const sel = this._selectedNum != null ? this._selectedNum : 1;
    const selName = parseBoardListName(this._rowTextOf(sel));
    const counts = !!this._newflag;
    const fail = function() {
      self._nfIgnoreBuffer = false;
      if (self.state === 'functionMode' && self._renderMode === 'frozen') self._fail('重新排序我的最愛逾時');
    };
    this._core.debugRecorder?.log('boardList.favSort', { answer: answer, sel: sel });
    this._queue.enqueue({
      keys: 'S',
      kind: BRD_CMD_PREFIX + 'fav-sort',
      askRedrawSoon: true,
      expect: function(snap, facts) {
        return isFavSortPrompt(facts.rowTexts);
      },
      onDone: function() {
        self._queue.enqueue({
          keys: answer + '\r',
          kind: BRD_CMD_PREFIX + 'fav-sort-answer',
          fullRepaint: true,
          expect: function(snap, facts) {
            const brd = facts.brd;
            return !!(brd && brd.parked && brd.variant === 'fav' && !!brd.newflag === counts);
          },
          onDone: function() {
            // The saved order changed: home's cached favorites are stale.
            self._core.homeDashboard?.favoritesChanged?.();
            self._nfIgnoreBuffer = true;
            self._enqueueToggleLanding(sel, '已重新排序我的最愛', selName, counts, fail);
          },
          onFail: fail
        });
      },
      onFail: fail
    });
  },

  _enqueueToggleLanding: function(sel, hint, followName, counts, fail) {
    const self = this;
    let landed = null;
    this._queue.enqueue({
      keys: String(sel) + '\r',
      kind: BRD_CMD_PREFIX + 'list-toggle-sync',
      onSend: function() {
        self._nfTarget = sel;
      },
      fullRepaint: true,
      expect: function(snap, facts) {
        const brd = facts.brd;
        if (!brd || !brd.parked || brd.variant !== self._variant || !!brd.newflag !== counts) return false;
        if (brd.cursorNum !== sel) return false;
        landed = facts;
        return true;
      },
      onDone: function() {
        self._nfIgnoreBuffer = false;
        if (self.state !== 'functionMode' || self._renderMode !== 'frozen') return;
        self.state = 'active';
        self._renderMode = 'buffer';
        self._setLoading(false);
        self._view.hideCursor();
        self._rebuild(landed);
        if (followName) {
          const nums = self._termBuf.brdListLineNums || [];
          for (let i = 0; i < nums.length; ++i)
            if (parseBoardListName(self._rowTextOf(nums[i])) === followName) {
              self._selectedNum = nums[i];
              self._forceRedraw();
              break;
            }
        }
        if (self._view.flashListHint) self._view.flashListHint(hint, 2000);
        self._core._refreshScreenContext?.();
      },
      onFail: fail
    });
  },

  // ---- Walking down the article-count view (#221) --------------------------
  //
  // PTT's End lands on a page that does not say where it is, and a jump past
  // the list's end clamps to one: in the article-count view both are walked
  // with the fetches that fill the list (each placed by the jump it sent),
  // until the target is held or the end is found.
  _walkTo: function(target) {
    this._queue.flushPendingKind(BRD_CMD_PREFIX + 'fetch');
    this._expediteBackground();
    this._walk = { target: target, pages: 0 };
    this._unanswered.answered(1); // the reader asks: read on from here
    this._prunePivotOverride = null;
    this._setLoading(true);
    this._continueWalk();
  },

  _continueWalk: function() {
    const w = this._walk;
    if (!w) return;
    const nums = this._termBuf.brdListLineNums || [];
    const last = nums.length ? nums[nums.length - 1] : null;
    if (last == null || this._edgeDown || this._unanswered.down || last >= w.target || w.pages >= WALK_MAX_PAGES) {
      this._stopWalk();
      if (last == null) return;
      const at = this._posOfNum(w.target);
      const pos = at !== -1 ? at : nums.length - 1;
      this._setCursorPos(pos);
      this._anchorOverride = true;
      this._pendingReveal = {
        pos: pos,
        block: at !== -1 ? 'start' : 'end',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth'
      };
      this._forceRedraw();
      return;
    }
    if (!this._queue.idle) {
      // A fetch on the wire continues the walk when it lands; anything else
      // is waited out.
      const self = this;
      if ((this._queue.inFlightKind || '').indexOf(BRD_CMD_PREFIX + 'fetch') !== 0)
        setTimeout(function() {
          self._continueWalk();
        }, 120);
      return;
    }
    ++w.pages;
    this._enqueueFetch(1, 'walk');
  },

  _stopWalk: function() {
    if (!this._walk) return;
    this._walk = null;
    this._prunePivotOverride = undefined;
    this._setLoading(false);
  },

  // A number jump in the article-count view: a position the list holds, or
  // one past its known end, is selected here; one past the rows held is
  // walked to; one before them exists and is PTT's to jump to.
  _jumpInCounts: function(num) {
    const nums = this._termBuf.brdListLineNums || [];
    if (!nums.length || num < nums[0]) return false;
    this.state = 'active';
    const last = nums[nums.length - 1];
    if (num > last && !this._edgeDown) {
      this._walkTo(num);
      return true;
    }
    const at = this._posOfNum(num);
    const pos = at !== -1 ? at : nums.length - 1;
    this._setCursorPos(pos);
    this._anchorOverride = true;
    this._pendingReveal = { pos: pos, block: 'start', behavior: 'auto' };
    this._forceRedraw();
    return true;
  },

  _enqueueInplaceKey: function(bytes, onLanded) {
    const self = this;
    let landed = null;
    this._queue.enqueue({
      keys: bytes,
      kind: BRD_CMD_PREFIX + 'native-inplace',
      // 保證必有一幀可判定（協定 §6：\f 全域被 igetch 攔截，零副作用）。
      fullRepaint: true,
      // 落地＝同一份清單（變體沒換）＋游標 park 在某一列。`v`/`V` 是
      // show_brdlist 全頁重畫，`t` 是 head=9999 全重畫＋游標下移一列，兩者都符合。
      expect: function(snap, facts) {
        if (
          facts.brd &&
          facts.brd.parked &&
          facts.brd.cursorNum != null &&
          facts.brd.variant === self._variant
        ) {
          landed = facts;
          return true;
        }
        return false;
      },
      onDone: function() {
        self.state = 'active';
        const inBuf =
          !!landed && self._posOfNum(landed.brd.cursorNum) !== -1;
        // 落點不在緩衝（跳很遠）＝畫面本來就要換一份 ⇒ 整份重建。
        if (inBuf) self._resumeInPlace(landed);
        else self._rebuild(landed);
        if (onLanded) onLanded();
      },
      onFail: function() {
        self._fail('操作逾時');
      }
    });
  },

  // 凍結交易落地後回到 buffer。**不可以用 _adoptLanding**：那一支會把 _topNum
  // 重設成原生畫面頂端那一列（給「從原生鏡像回來」設計的）；A 類交易期間畫面是
  // 凍住的 buffer，套用會讓視野瞬間跳走。錨一律不動（不變量 N6），只 reveal。
  _resumeInPlace: function(facts, opts) {
    this._holdReason = null;
    this._cancelResumeProbe();
    this._resumedAt = performance.now();
    this._renderMode = 'buffer';
    this._setLoading(false);
    this._view.hideCursor();
    const brd = facts && facts.brd;
    if (brd && brd.cursorNum != null) {
      this._serverNum = brd.cursorNum;
      if (!(opts && opts.keepSelection)) this._selectedNum = brd.cursorNum;
    }
    // 同步重繪：把落地那一頁併回緩衝（tag／未讀標記的逐列變化靠這一趟生效）。
    this._forceRedraw();
    const pos = this._cursorPos();
    if (!opts?.keepSelection && pos >= 0 && !this._isPosVisible(pos)) {
      this._pendingReveal = { pos: pos, block: 'nearest', behavior: 'auto' };
      this._forceRedraw();
    }
  },

  // Back from the board opened from this list landed on the list again. Shown
  // from its live layer, the list is the page the reader left (#122): its rows
  // and selection stay, PTT's answer only tells where PTT's cursor is, and the
  // visited board's unread mark follows what was read there. Otherwise PTT's
  // page is merged in as before.
  _resumeShown: function(facts, heldLanding = null) {
    const fromLayer = !!this._core.navigationStack?.showsLayerOf?.(PAGE.BOARD_LIST);
    const visited = this._visited;
    this._visited = null;
    // A list just shown from its layer is a page the reader has not been told
    // of new articles on yet.
    const freshPage = !this._view.holdsListRows?.('board');
    // Shown again from its live layer (#122): the rows the list holds stay as
    // the reader left them, and only rows it never held are taken from PTT,
    // until the layer is spent (NavigationStack.spend) or the list rebuilt.
    if (fromLayer) this._view.holdListRows?.(heldLanding, 'board');
    else this._view.releaseListRows?.('board');
    const num = this._selectedNum;
    if (fromLayer && visited && num != null && this._variant !== 'classroot' &&
        parseBoardListName(this._rowTextOf(num)).toLowerCase() === visited.board.toLowerCase())
      this._view.editBoardListRow?.(num, cells => setBoardListRowUnread(cells, visited.unread));
    const newer = fromLayer && this._landsOtherUnreadMarks(facts, num);
    this._resumeInPlace(facts, { keepSelection: fromLayer });
    noticeNewArticles(this, freshPage, newer);
  },

  // The stack identifies the parent route. Its old rows are also checked
  // against PTT's numbered rows before they become actionable again.
  _resumeParentFromLayer: function(facts, page) {
    const brd = facts?.brd;
    if (!page || !brd?.engageable || brd.variant !== page.variant ||
        brd.newflag !== page.newflag || this._listContradicts(facts, page.buffer.numMap))
      return false;
    this._reset({ keepFrozen: true });
    this._view.restoreBoardListBuffer(page.buffer);
    this.state = 'active';
    this._variant = page.variant;
    this._newflag = page.newflag;
    this._selectedNum = page.cursorNum;
    this._topNum = page.topNum;
    this._scrollFrac = page.scrollFrac;
    this._edgeUp = page.edgeUp;
    this._edgeDown = page.edgeDown;
    this._unanswered.up = !!page.unansweredUp;
    this._unanswered.down = !!page.unansweredDown;
    this._fillTarget = page.fillTarget;
    this._fillPages = page.fillPages;
    this._landingLastNum = null;
    this._visited = null;
    this._anchorOverride = true;
    this._resumeShown(facts, facts.nativeRows || facts.rowTexts);
    this._presented();
    // The ordinary cursor-sync guard still verifies the page before another
    // operation can act on this selection.
    if (this._selectedNum != null && !this._cursorOnSelection())
      this._enqueueCursorSyncJump('return-sync-jump', () => this._maybeFill(), () => {});
    return true;
  },

  // The board list a Back revealed: from a page over it, or from the page a
  // jump went to from it (the mailbox, #325), reached by its route.
  _revealedParentPage: function() {
    const stack = this._core.navigationStack;
    const h = stack?.handoff;
    // A Back waiting for an open it left (#450) has sent nothing yet.
    return h && !h.deferred && (h.level === PAGE.BOARD_LIST || h.jumpBack) && stack.showsLayerOf(PAGE.BOARD_LIST)
      ? stack.shownLayer()?.listPage?.session : null;
  },

  // A board list route ended (list_route.js, #325). On the list it
  // reached, the list the Back revealed takes over from its layer, checked as
  // any revealed parent. Otherwise PTT's screen is the real page, as for any
  // page the stack cannot reach.
  landRoute: function(ok) {
    const facts = this._collectFacts(null);
    if (ok && this._resumeParentFromLayer(facts, this._revealedParentPage())) return;
    this._core.navigationStack?.routeMissed?.();
    // The route stopped where PTT is: a board list PTT shows is read there at
    // once (the route's end is known), not painted natively until the resume
    // probe's quiet time.
    if (this.state === 'functionMode' && facts.ctx === 'brdlist') return this.resumeNow();
    this._dispatch(this._settleEvent(facts, null), facts);
  },

  // Whether PTT's landing page marks a board the list holds unread or read
  // other than the list shows it (#128), which a refresh would show. The
  // board opened from the list (`openedNum`) follows the reader's own visit.
  _landsOtherUnreadMarks: function(facts, openedNum) {
    if (!facts || !facts.rowTexts) return false;
    // The class root's rows (#229) name no board and show no unread mark.
    if (facts.brd && facts.brd.variant === 'classroot') return false;
    const nums = boardListRowNums(facts.rowTexts, facts.rows);
    for (let r = 0; r < nums.length; ++r) {
      const num = nums[r];
      if (num == null || num === openedNum) continue;
      const held = this._rowTextOf(num);
      const landed = facts.rowTexts[r];
      const name = parseBoardListName(held);
      if (!name || name.toLowerCase() !== parseBoardListName(landed).toLowerCase()) continue;
      const before = boardListRowUnread(held);
      const now = boardListRowUnread(landed);
      if (before != null && now != null && before !== now) return true;
    }
    return false;
  },

  // Text aimed at the board list: paste (App.onPasteDone) and IME text
  // (term_view.onTextInput; one typed printable character arrives as a key
  // through sendKeyAsUser instead). Easy reading presents no place to type it
  // into, so it is refused (#192, as ListSession._refuseText). true = taken
  // over: the caller must not send it.
  onPaste: function() {
    return this._refuseText('paste');
  },

  noteTextInput: function() {
    return this._refuseText('text');
  },

  _refuseText: function(what) {
    // Not engaged (native mirror, suspended, idle): the ordinary send path
    // owns the text.
    if (this._renderMode !== 'buffer' && this._renderMode !== 'frozen') return false;
    if (this._busyHint()) return true;
    if (this.state !== 'active') return false;
    this._refuseUnsupported(what);
    return true;
  },

  // ---- 滑鼠 -----------------------------------------------------------------

  // 左鍵單擊某一列＝把選取移到那一列並進入該看板（與原生滑鼠瀏覽同語意）。
  // **絕不放行到 App.onMouse_click**：那條依 server 的真實 24 列幾何直送方向鍵，
  // 我們畫的是自組的捲動視窗，兩套座標不對應（會進錯看板），而且繞過 CommandQueue。
  onMouseClick: function(renderRow, col) {
    if (this._renderMode === 'native') return;
    if (this.state !== 'active' || this._renderMode !== 'buffer') {
      if (this._view.flashListHint) this._view.flashListHint('看板列表：處理中，請稍候…');
      return;
    }
    const idx = renderRow - this.headerRows();
    if (idx < 0) return; // header
    this._dropPendingViewport('user-click');
    this._stopWalk();
    const rangeOn = !!(this._termBuf && this._termBuf.useMouseBrowsing);
    const start = this._view && this._view.mouseListClickStart;
    // 可點起始欄的規則沿用列表那一套（`buf.pageState` 在看板列表仍是 2，
    // hover 底色與 pointer 也是照這個算的，見 term_view.onListMouseMove）。
    if (col < clickableColStart(2, rangeOn, start)) return;
    const nums = this._termBuf.brdListLineNums || [];
    if (idx >= nums.length) return; // 短清單補到 bodyRows 的空白列
    this._selectedNum = nums[idx];
    this._forceRedraw(); // 先把游標畫到點擊的那一列，再凍住（否則凍的是點擊前）
    this._runKeyClass({ class: 'open' }, null);
  },

  // 右鍵選單「前已讀後未讀」在看板列表沒有對應功能（那是 read.c 的 b_mark_read_unread）。
  // 明確回 null，讓 ContextMenu 的判定維持單一真相源。
  markReadTargetAtRow: function() {
    return null;
  },

  // ---- 右鍵／長按「<板名> 設為已讀」（board.c#board_cmd_mark_read，js/board_mark_read.js）--

  // 純查詢、零副作用：右鍵那一列（render row）能不能設為已讀、是哪一個看板。
  markBoardReadTargetAtRow: function(renderRow) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    const idx = renderRow - this.headerRows();
    if (idx < 0) return null;
    const nums = this._termBuf.brdListLineNums || [];
    if (idx >= nums.length) return null; // 短清單補到 bodyRows 的空白列
    const num = nums[idx];
    if (num == null || this._variant === 'classroot') return null;
    return boardMarkReadTargetOfText(this._rowTextOf(num));
  },

  // 把選取移到那一列，然後走與鍵盤按 `v` **同一條**路（A 類凍結交易；pref 關掉時
  // passthrough）——真游標落後就先跳號同步，`v` 才會作用在那一列。回 true ＝接手了。
  markBoardRead: function(num, opts) {
    if (this._renderMode === 'native') return false;
    if (this._busyHint()) return true;
    if (this.state !== 'active' || num == null || this._posOfNum(num) === -1) return false;
    this._selectedNum = num;
    // 先同步重畫再凍住（否則凍的是點擊前的游標位置，同 onMouseClick）。
    this._forceRedraw();
    const onDone = opts && opts.onDone;
    if (this._autoResumeEnabled()) this._beginInplaceTransaction('v', { onDone: onDone });
    else this._beginPassthroughBytes([{ keys: 'v', kind: 'native-key', onDone: onDone }]);
    return true;
  },

  // ---- 滾輪／捲動 ------------------------------------------------------------

  onWheel: function(op) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    this._dropPendingViewport('user-wheel');
    this._stopWalk();
    this._moveSelection(op, { repeat: true });
  },

  // 滾輪已經捲到邊（放行給瀏覽器之前問的）。捲不動就沒有 scroll 事件，而 demand
  // 正是由它驅動的 —— 緩衝只有一頁時往上滾會看起來卡住。
  onWheelAtEdge: function(dir) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    const px = screen.getListScrollTop();
    const atEdge = dir < 0 ? px <= 0 : px >= this._maxScrollTop() - 1;
    if (!atEdge) return;
    this._unanswered.noteScroll();
    this._maybeDemand(dir);
  },

  // list_end_drag.js: a finger drags the list past the end it stands at.
  onDragAtEnd: function(dir) {
    if (this._unanswered.stops(dir)) this.onWheelAtEdge(dir);
  },

  onDomScroll: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    if (this._scrollRaf != null) return;
    const self = this;
    const raf =
      typeof requestAnimationFrame === 'function'
        ? function(fn) {
            return requestAnimationFrame(fn);
          }
        : function(fn) {
            return setTimeout(fn, 16);
          };
    this._scrollRaf = raf(function() {
      self._scrollRaf = null;
      self._onScrollFrame();
    });
  },

  _onScrollFrame: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    const px = screen.getListScrollTop();
    const dir = px > this._lastScrollTop ? 1 : px < this._lastScrollTop ? -1 : 0;
    this._lastScrollTop = px;
    this._scrollAnimSettled(px);
    this.captureScrollAnchor();
    if (!dir) return;
    this._unanswered.noteScroll();
    this._maybeDemand(dir);
  },

  // ---- actions ---------------------------------------------------------------

  // `firstRows`: the pages it starts from, when the first one was short.
  _seed: function(facts, firstRows = null) {
    this._helpList = null;
    this._holdReason = null;
    this._cancelResumeProbe();
    this._resumedAt = performance.now(); // 不變量 N4：殘餘幀不得打到 active 的 catch-all
    this._resetBuffer();
    this._variant = facts.brd.variant;
    this._renderMode = 'buffer';
    this._view.hideCursor();
    this._adoptPendingViewport(facts);
    this._adoptLanding(facts);
    if (firstRows) this._joinFirstPage(firstRows);
    this._forceRedraw(); // 同步：這一趟 redraw 會把當前這頁累積進緩衝
    // 背景填充由 reducer 緊接著的 'start-fill' 動作啟動（_startFill → _maybeFill）。
  },

  // Whether PTT's page is too short to start this list from (first_page.js).
  // An article-count page prints no positions, so it cannot tell.
  _isShortPage: function(facts) {
    const brd = facts.brd;
    if (!brd || !brd.engageable || brd.newflag) return false;
    const nums = brd.nums.filter(n => n != null);
    const screenRows = listScreenRows({
      rows: this._termBuf.rows, headerRows: this.headerRows(), cards: !!this._core?.mobile, view: this._view
    });
    return isShortFirstPage({ firstNum: nums[0] ?? null, rowCount: nums.length, screenRows });
  },

  // PTT's page `facts` is too short to start the list from: the page before it
  // is read first (first_page.js), and the page or the loading page the reader
  // sees stays until the list shows (awaitingPresentation).
  _readFirstPage: function(facts) {
    const { variant, nums } = facts.brd;
    const first = nums.find(n => n != null);
    this.state = 'opening';
    this._holdReason = null;
    this._cancelResumeProbe();
    this._breakScroll();
    this._queue.flushPendingKind(BRD_CMD_PREFIX);
    if (this._renderMode === 'buffer') this._renderMode = 'frozen';
    this._setLoading(true);
    this._armFrozenWatchdog();
    this._firstPage.read({
      page: { facts: facts, screen: this._view.copyListScreen() },
      answers: ({ brd }) => !!brd && brd.engageable && brd.variant === variant && brd.nums.find(n => n != null) < first,
      holds: () => this.state === 'opening',
      start: landing => this._startFromFirstPage(landing),
      joinLate: landed => this._joinPageBefore(landed),
      dropped: () => this._enterNativeUntilQuiet()
    });
  },

  // The reader acts while the list is not shown yet: it shows now, with the
  // rows read, for the action to run on. Returns whether it did. On a loading
  // page the actions are the page's own (open_owner.js, stack_handoff.js).
  startNow: function() {
    if (!this._firstPage.waiting || this._core.articleGestures?.entry?.waiting) return false;
    return this._firstPage.startNow();
  },

  _startFromFirstPage: function(landing) {
    const { page, silent } = landing;
    const now = silent ? this._collectFacts(null) : null;
    // PTT shows something else, which decides as any screen does.
    if (now && now.brd?.variant !== page.facts.brd.variant) return this._enterNativeUntilQuiet();
    const left = !!this._core.articleGestures?.leavesOpen?.();
    this.state = 'active';
    this._runAction('seed', page.facts, landing);
    this._runAction('start-fill', page.facts);
    // Under a Back's handoff the reader sees the layer revealed, and the stack
    // speaks for it.
    if (silent && !left && !this._core.navigationStack?.handingOff && this._view.flashListHint)
      this._view.flashListHint(i18n('boardList_pageBeforeTimeout'), 4000, HINT_ERROR);
  },

  // The wait ended on no list: PTT's screen shows, and the list again once it
  // is quiet.
  _enterNativeUntilQuiet: function() {
    this.state = 'functionMode';
    this._enterNative();
  },

  // The rows of the first page join the list being seeded, which PTT's page now
  // follows, and with them which ends of the list are known.
  _joinFirstPage: function({ page, before, silent }) {
    this._edgeDown = true; // a short page ends the list
    this._view.accumulateBoardListLines(page.screen);
    if (silent) this._unanswered.stop(-1);
    if (before) this._noteRowsAbove(before);
  },

  _noteRowsAbove: function(landed) {
    this._fillPages++;
    this._serverNum = landed.brd.cursorNum;
    if (landed.brd.nums.includes(1)) this._edgeUp = true;
  },

  // The page before came for a list the reader started without it (startNow).
  _joinPageBefore: function(landed) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    if (landed) this._noteRowsAbove(landed);
    else this._unanswered.stop(-1);
    this._forceRedraw();
    this._maybeFill();
  },

  _rebuild: function(facts) {
    this._resetBuffer();
    if (facts && facts.brd) this._variant = facts.brd.variant;
    this._adoptLanding(facts);
    this._forceRedraw();
    this._maybeFill();
  },

  // 採用原生畫面的游標與視口頂端當我們的錨 ⇒ 切換模式那一瞬間畫面不動。
  _adoptLanding: function(facts) {
    const brd = facts && facts.brd;
    this._serverNum = brd ? brd.cursorNum : null;
    this._selectedNum = brd ? brd.cursorNum : null;
    this._topNum = brd ? brd.topNum : null;
    this._newflag = !!(brd && brd.newflag);
    this._scrollFrac = 0;
    this._landingLastNum = null;
    if (brd && brd.nums)
      for (let r = brd.nums.length - 1; r >= 0; --r)
        if (brd.nums[r] != null) {
          this._landingLastNum = brd.nums[r];
          break;
        }
    // 這一幀的錨由 action 指定，不要讓緊接著的 captureScrollAnchor 拿「還沒掛回
    // DOM 的視口」（scrollTop 恆 0）覆寫掉它。
    this._anchorOverride = true;
  },

  _resetBuffer: function() {
    this._breakScroll();
    this._seqCache = null;
    this._prunePivotOverride = undefined;
    this._view.resetBoardListAccumulation();
    this._termBuf.brdListLines = [];
    this._termBuf.brdListLineNums = [];
    this._edgeUp = false;
    this._edgeDown = false;
    this._unanswered.reset();
    this._fillPages = 0;
    this._newflag = false;
    this._walk = null;
  },

  _startFill: function() {
    this._fillTarget = readValuesWithDefault().easyReadingListPrefetchCount || 0;
    this._fillPages = 0;
    this._maybeFill();
  },

  // 背景填充：先往下、下面到邊了再往上。一次一條命令，由 onDone 串起來，絕不平行。
  //
  // **兩個方向都要**（2026-09-03 實測）：`choose_board` 的 `num` 是 static
  //（board.c:1646），PTT 記得上次離開的位置 ⇒ 進來常常直接落在**最後一頁**。
  // 只往下填的話那一腿一次就撞到板尾（`search_num` 夾值），背景填充就此結束，
  // 畫面只剩落點那幾列＋一整片空白列，上面整份清單要等使用者自己按 ↑ 才補得回來。
  //
  // 「視口還沒填滿」是**無條件**要補的（比 _fillTarget 更優先）：那不是預抓，
  // 是這一頁本身畫不滿。
  _maybeFill: function() {
    if (this.state !== 'active') return;
    if (!this._queue.idle) return;
    // 待還原的閱讀視野優先（自己的上限，不吃 _fillPages）。
    const pendingDir = this._pendingFillDir();
    if (pendingDir) {
      this._pendingViewport.fills++;
      this._enqueueFetch(pendingDir, 'fill');
      return;
    }
    if (this._fillPages >= FILL_MAX_PAGES) return;
    const len = this._sequenceLength();
    if (!len) return;
    const shortWindow = len < this._viewportTopPos() + this._bodyRows();
    if (!shortWindow && len >= this._fillTarget) return;
    if (!this._edgeDown && !this._unanswered.down) this._enqueueFetch(1, 'fill');
    else if (!this._edgeUp && !this._unanswered.up) this._enqueueFetch(-1, 'fill');
  },

  // 往行進方向保留兩頁緩衝（一頁太晚：抓取到使用者撞到邊界才開始）。
  _maybeDemand: function(direction) {
    if (this.state !== 'active' || !this._queue.idle) return;
    const len = this._sequenceLength();
    if (!len) return;
    if (!this._unanswered.letsScrollRead(direction)) return;
    const top = this._viewportTopPos();
    const B = this._bodyRows();
    if (direction < 0 && top < 2 * B && !this._edgeUp) this._enqueueFetch(-1, 'key');
    else if (direction > 0 && len - (top + B) < 2 * B && !this._edgeDown)
      this._enqueueFetch(1, 'key');
  },

  // 抓一頁：跳到緊鄰緩衝邊界的編號，server 會把 `head` 對齊到含它的那一頁。
  // 一腿同時做到「抓頁」與「探邊」（見 board_list_parse.boardListFetchVerdict）。
  _enqueueFetch: function(dir, origin) {
    const nums = this._termBuf.brdListLineNums || [];
    const base = bufferEdgeNum(nums, dir);
    this._core.debugRecorder?.log('boardList.fetch', {
      origin: origin,
      dir: dir,
      base: base,
      top: nums.length ? this._viewportTopPos() : null,
      topNum: this._topNum,
      len: nums.length
    });
    if (base == null) return;
    const target = boardListFetchTarget({ base: base, dir: dir });
    if (target == null) {
      // 已經在第 1 項：上緣確定，不必送任何 byte。
      this._edgeUp = true;
      this._syncReserveTarget();
      return;
    }
    const self = this;
    let landed = null;
    this._unanswered.noteRead();
    this._queue.enqueue({
      keys: String(target) + '\r',
      kind: BRD_CMD_PREFIX + (dir < 0 ? 'fetch-up' : 'fetch-down'),
      onSend: function() {
        self._nfTarget = target;
      },
      expect: function(snap, facts) {
        const brd = facts.brd;
        if (!brd || !brd.parked || brd.cursorNum == null) return false;
        landed = brd.cursorNum;
        return true;
      },
      // 跳號腿一律 fullRepaint：目標與真游標同頁時 PTT 一個 byte 都不送，
      // 而 term_buf 只在有活動時起 settle 計時器 ⇒ 沒有 \f 就只能等到逾時
      //（協定 §6；同 list_session 的每一條跳號腿）。
      fullRepaint: true,
      onDone: function() {
        self._serverNum = landed;
        self._unanswered.answered(dir);
        const v = boardListFetchVerdict({ base: base, landed: landed, dir: dir });
        if (v.edge) {
          if (dir < 0) self._edgeUp = true;
          else self._edgeDown = true;
          self._forceRedraw();
          if (self._walk) return self._continueWalk();
          // 這個方向到底了 ⇒ 讓 _maybeFill 決定要不要換另一個方向繼續。
          // 落在最後一頁（static `num` 的常態）時，這一步就是整份清單補不補得回來
          // 的分水嶺 —— 少了它畫面會停在「幾列內容 ＋ 一整片空白」。
          self._maybeFill();
          return;
        }
        if (self._walk) return self._continueWalk();
        self._fillPages++;
        if (origin === 'key') {
          self._maybeDemand(dir);
          self._maybeFill();
        } else self._maybeFill();
      },
      // 背景抓頁沒等到回應是良性的：停止往那個方向抓（使用者照樣捲得動已有的
      // 內容），永遠不切模式；**不是**到邊，下次捲到那一端再抓一次
      // （unanswered_read.js）。
      onFail: function(reason) {
        self._serverNum = null;
        self._unanswered.stop(dir);
        if (dir < 0) self._syncReserveTarget();
        self._core.debugRecorder?.log('boardList.unansweredRead', { dir: dir, reason: reason });
        if (self._walk) self._continueWalk();
      }
    });
  },

  // ---- 交易 ------------------------------------------------------------------

  _freezeForTransaction: function() {
    this._breakScroll();
    this._queue.flushPendingKind(BRD_CMD_PREFIX);
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._armFrozenWatchdog();
    this._view.hideCursor();
    this._forceRedraw();
  },

  // 凍結畫面的絕對後盾：任何一條回呼沒跑到都不能讓畫面永遠凍住 ＋ 永遠吞鍵。
  // PTT 正在回應我們的命令時不收，等到它最後一次回應後 FROZEN_WATCHDOG_MS（frozen_wait.js）。
  _armFrozenWatchdog: function(ms = FROZEN_WATCHDOG_MS) {
    const self = this;
    if (this._frozenWatchdog) clearTimeout(this._frozenWatchdog);
    this._frozenWatchdog = null;
    if (this._openLeft()) return;
    this._frozenWatchdog = setTimeout(function() {
      self._frozenWatchdog = null;
      if (self._openLeft()) return;
      if (self._renderMode !== 'frozen' && self.state !== 'opening') return;
      const wait = isBoardListCommandKind(self._queue.inFlightKind)
        ? answerWaitMs(self._termBuf, self._lastServerActivityAt) : 0;
      if (wait > 0) self._armFrozenWatchdog(wait);
      else self._fail('指令逾時');
    }, ms);
  },

  // Whether PTT's cursor is known to be on the selected board, so a key that
  // acts on the cursor row can go out without moving it there first.
  // `_serverNum` is where the last landing left PTT's cursor; a command still
  // on the wire (a background read's number jump) moves it again before a
  // key sent now arrives, so the cursor is known only while the queue is
  // idle. Otherwise the caller's number jump queues behind that command and
  // moves the cursor back.
  _cursorOnSelection: function() {
    return this._selectedNum != null && this._selectedNum === this._serverNum && this._queue.idle;
  },

  // 把 server 的真游標對到本地選取。`choose_board` 的 `num` 是 **static**
  // （board.c:1646）⇒ 離開／進板的落點都由它決定，游標不同步就會進錯看板。
  _enqueueCursorSyncJump: function(kind, onSynced, onFail) {
    const num = this._selectedNum;
    const self = this;
    this._queue.enqueue({
      keys: String(num) + '\r',
      kind: BRD_CMD_PREFIX + kind,
      onSend: function() {
        self._nfTarget = num;
      },
      // 落地除了編號對上，還得是**同一份清單**（同變體、整頁沒有跟緩衝矛盾的板名）：
      // 同步完緊接著就送 Enter／←／A 類鍵，換了一份清單時同編號是別的看板。
      // 認不出 ⇒ 逾時走 onFail（降級原生），不送後面的鍵。游標列不必能解析出板名
      //（分隔線列也可能被選到），所以不用 _landedSameList 的游標列條件。
      expect: function(snap, facts) {
        const brd = facts.brd;
        return !!(
          brd &&
          brd.parked &&
          brd.cursorNum === num &&
          brd.variant === self._variant &&
          !self._listContradicts(facts)
        );
      },
      fullRepaint: true,
      onDone: function() {
        self._serverNum = num;
        onSynced();
      },
      onFail: function(reason) {
        self._serverNum = null;
        onFail(reason);
      }
    });
  },

  // Enter／→：進入選取的看板。落點有三種（board.c:1928-2018）：
  //   一般看板  → Read() → 文章列表（交給 ListSession／原生）
  //   目錄・群組看板 → 遞迴 choose_board ⇒ **另一份看板列表**（新的編號空間）
  //   分隔線・禁入板 → server **一個 byte 都不回**（switch 直接 break）
  // 第三種在本地擋掉：送出去只會凍畫面等到逾時。
  _beginOpen: function() {
    const num = this._selectedNum;
    const text = this._rowTextOf(num);
    if (num == null) return this._abortOpen('這一列不能進入');
    if (isBoardListSeparatorRow(text)) return this._abortOpen('這是分隔線，不能進入');
    if (isBoardListBlockedRow(text)) return this._abortOpen('這個看板目前無法進入');
    this._openedAnother = false;
    this._openFrom = { counts: !!this._newflag, num: num };
    // A Back while the board's page loads stops the open (#450, open_owner.js).
    // A folder, a class group or a class root row opens another board list,
    // which the open names once a list presents it.
    const opensList = this._variant === 'classroot' || isBoardListFolderRow(text);
    const open = this._open = new OpenOwner(opensList ? PAGE.BOARD_LIST : PAGE.ARTICLE_LIST, {
      onAbandon: () => this._abandonOpen(open),
      onResumeLeft: () => this._resumeLeft(open),
      onLost: () => this._openLost(open)
    });
    this._openBoard = { name: rowName(text, this._variant), namesBoard: this._variant !== 'classroot' };
    // This board list stays alive under the board's article list (#31).
    // A class root row names no board: whichever board it opens stacks (#229).
    this._core.articleGestures?.captureBoardListLayer(this._openBoard.name, this._openBoard.namesBoard, open);
    // A board whose title row hides its name is known by the entry (#361).
    if (this._variant !== 'classroot') noteBoardEntry(rowName(text, this._variant));
    this._freezeForTransaction();
    const self = this;
    const send = function() {
      open.syncing = false;
      // Left before PTT's cursor reached the row: PTT never left this list.
      if (open.abandoned) return open.settle('left');
      self._enqueueLandingKey('\r', 'open-board', '進入看板逾時', {
        enteringBoard: true, open: open
      });
    };
    if (this._cursorOnSelection()) send();
    else {
      open.syncing = true;
      this._enqueueCursorSyncJump('open-sync-jump', send, function(reason) {
        open.syncing = false;
        // Left meanwhile. PTT slow to answer the cursor move is still on this
        // list: a number and Enter only move its cursor there. Another screen
        // in answer leaves where PTT is unknown.
        if (open.abandoned) return open.settle(reason === 'timeout' ? 'left' : 'failed');
        // The board never opens: its article list slides back out.
        self._core.articleGestures?.dropPendingLayer();
        self._fail('進入看板逾時');
      });
    }
  },

  // A Back left the board's page while it loaded (#450): no Enter goes out
  // any more and the open's watchdog stops, so nothing flashes over the list
  // revealed. An Enter already sent lands as any (_suspend, or the list it
  // opened), and the stack brings PTT back from there. With no Enter sent,
  // PTT is still on this list once its cursor move, if any, is answered.
  _abandonOpen: function(open) {
    if (this._frozenWatchdog) clearTimeout(this._frozenWatchdog);
    this._frozenWatchdog = null;
    if (open.entered) return;
    this._queue.flushPendingKind(BRD_CMD_PREFIX + 'open-board');
    if (!open.syncing) open.settle('left');
  },

  // The open left never reached PTT (#450): this list is PTT's page still,
  // shown as it was, and presented for the page revealed to hand over to.
  _resumeLeft: function(open) {
    if (this._open !== open || this.state !== 'opening') return;
    this._open = null;
    this.state = 'active';
    this._renderMode = 'buffer';
    this._setLoading(false);
    this._view.hideCursor();
    this._forceRedraw();
    this._presented();
  },

  // PTT took the Enter and then went silent, or its screens before the board
  // could not be left (#446, #494): this list, kept since the open, is the
  // reader's page again, held with the message as after any failed check.
  _openLost: function(open) {
    if (this._open !== open) return;
    // PTT answered with a list easy reading does not show, and nothing of this
    // one is left: that list shows.
    if (this.state !== 'suspended') return void this._core.articleGestures?.entry?.answered();
    this._core.articleGestures?.dropPendingLayer();
    this._openedAnother = false;
    this._openFrom = null;
    this._renderMode = 'frozen';
    this._lostOpen = true;
    this._fail('進入看板逾時');
  },

  // Whether this list is held after such an open, until the reader's pull has
  // found PTT: what PTT shows of it late is no page of the reader's
  // (open_owner.js#holdsLostOpen). Another operation the reader starts on the
  // held list takes PTT over.
  holdsLostOpen: function() {
    return this._lostOpen && this.state === 'functionMode' && (this._holdReason === 'failed' || this._holdReason === null);
  },

  // The reader's pull found PTT inside the board such an open went to: the open
  // goes on from there, its page loading over this list as at the tap.
  _resumeOpen: function() {
    this._lostOpen = false;
    const kind = this._open.kind;
    const open = this._open = new OpenOwner(kind, {
      onAbandon: () => this._abandonOpen(open),
      onResumeLeft: () => this._resumeLeft(open),
      onLost: () => this._openLost(open)
    });
    const { name, namesBoard } = this._openBoard;
    this.state = 'opening';
    this._core.articleGestures?.captureBoardListLayer(name, namesBoard, open);
    if (namesBoard) noteBoardEntry(name);
    this._freezeForTransaction();
    this._enqueueLandingKey('\f', 'open-board', '進入看板逾時', { enteringBoard: true, open: open });
  },

  // An open the reader left is still settling: nothing of it is a failure
  // the reader is told of.
  _openLeft: function() {
    return !!this._open?.abandoned && this.state === 'opening';
  },

  _abortOpen: function(msg) {
    // reducer 已經把狀態挪到 opening（鍵盤那條路），沒送出任何 byte ⇒ 立刻回到 active。
    this.state = 'active';
    if (this._view.flashListHint) this._view.flashListHint(msg, 0, HINT_ERROR);
  },

  // ←／q：回上層。同樣要先同步真游標 —— `num` 是 static，離開時的游標位置就是
  // 下次進來的落點（board.c:1646、2010「num = tmp1」的還原邏輯同源）。
  _beginLeave: function() {
    this._freezeForTransaction();
    const self = this;
    const send = function() {
      self._enqueueLandingKey(LEFT_ARROW, 'leave', '回上層逾時', { leaving: true });
    };
    const answered = function() {
      self._core.navigationStack?.handoff?.backKeySent();
      send();
    };
    if (this._selectedNum == null || this._cursorOnSelection()) send();
    // The sync only keeps the next entry's position: a sync that fails still
    // leaves, so Back is never lost.
    else this._enqueueCursorSyncJump('leave-sync-jump', answered, reason => (reason === 'timeout' ? send : answered)());
  },

  // 開看板／回上層**共用的落地腿**：送出鍵 → 任何一幀 settle 就交還畫面所有權
  //（`_reset()`／開板是 `_suspend()`，兩者都把 renderMode 還原成 native），接著
  // 同一個 settle 的 reducer 會依畫面內容自己決定要 engage 誰：
  //   文章列表 → ListSession（它的 handler 就在同一輪跑）
  //   新的看板列表 → 我們自己從 idle 重新 seed（新的編號空間，本來就該重建）
  //   主功能表／其他 → 原生
  // 「一律收攤再由內容決定」比在 expect 裡窮舉落點穩健得多：`←` 的上層可能是
  // 主功能表、分類看板根，也可能是另一份同變體的看板列表。
  //
  // opts.enteringBoard：開板專用 —— 進了看板就一定會從同一個 choose_board 呼叫點
  // 退回來（`Read()` 回到它的呼叫者），使用者捲出來的視野該原樣還給他 ⇒ 改成
  // `_suspend()`（緩衝留著）。
  //
  // 守門是**排除法**：只有落在「另一個編號空間」（另一份看板列表、上一層選單）
  // 才收攤。**不可以寫成「落點是文章列表才 suspend」**——開板的落地幀通常根本
  // 不是文章列表：`Read()` 在 `i_read()` 之前先跑 `more(<板>/notes)` ＋
  // `pressanykey()`（bbs.c:4646-4655），也就是進板畫面（ctx 'other'）。它只在
  // `currbid != bnote_lastbid` 時出現（同一連線第二次進同一板就沒有）⇒ 白名單版
  // 的守門會時好時壞。
  // 落點未知（facts 缺）同樣保留緩衝，交給退板落地幀的 `landedSameList` 指紋。
  _enqueueLandingKey: function(keys, kind, failMsg, opts) {
    const self = this;
    let landedCtx = null;
    let landed = null;
    const open = opts?.open;
    this._queue.enqueue({
      keys: keys,
      kind: BRD_CMD_PREFIX + kind,
      onSend: open ? function() {
        open.entered = true;
        // A redraw alone enters nothing the board's entry skip would see.
        if (keys === '\f') self._core.boardNoteSkip?.arm(keys);
      } : undefined,
      expect: function(snap, facts) {
        landedCtx = facts ? facts.ctx : null;
        landed = facts || null;
        return true;
      },
      onDone: function() {
        const otherSpace =
          landedCtx === 'brdlist' ||
          landedCtx === 'brdlist-other' ||
          landedCtx === 'menu';
        const back = opts && opts.leaving ? self._trail.pop() : null;
        const parent = opts?.leaving ? self._revealedParentPage() : null;
        if (landedCtx === 'menu') self._trail = [];
        if (back && back.counts && self._countsListLanded(landed)) {
          // Back on a list PTT keeps in the article-count view (#221).
          self._reset({ keepFrozen: true });
          self._beginCountsReturn(back.num, landed.brd.variant, parent);
          return;
        }
        if (self._resumeParentFromLayer(landed, parent)) return;
        if (opts && opts.enteringBoard && !otherSpace) self._suspend();
        else self._reset();
        // The next seed presents a board list as opened from this one. A class
        // reached over its group announcement (a pause screen, ctx 'other',
        // #229) is seeded from 'suspended' once the board note skip answers it.
        self._openedAnother = !!(opts && opts.enteringBoard) && landedCtx !== 'menu';
      },
      onFail: function() {
        // Left meanwhile (#450): the stack keeps the list revealed and says
        // PTT did not follow; nothing flashes here.
        if (open?.abandoned) return open.settle('failed');
        if (opts && opts.enteringBoard) {
          self._core.articleGestures?.dropPendingLayer();
          self._lostOpen = true;
        }
        self._fail(failMsg);
      }
    });
  },

  // 數字跳號：數字在本地的浮層收集（零 server round-trip），送出時一次交易。
  _beginJumpCollect: function(firstDigit, whenReady = run => run()) {
    const self = this;
    if (!this._view.promptListInput) return;
    this._view.promptListInput('跳至第幾項：', firstDigit, function(val) {
      const num = val ? parseInt(val, 10) : NaN;
      if (!num || num <= 0) return; // 取消／不是數字：零 server
      whenReady(() => {
        const r = transitionBoardListSession(self.state, { type: 'key', keyClass: 'transact' });
        self.state = r.next;
        self._beginJumpNumber(num);
      });
    });
  },

  _beginJumpNumber: function(num) {
    if (this._newflag && this._jumpInCounts(num)) return;
    this._freezeForTransaction();
    const self = this;
    let landed = null;
    this._queue.enqueue({
      keys: String(num) + '\r',
      kind: BRD_CMD_PREFIX + 'jump-number',
      onSend: function() {
        self._nfTarget = num;
      },
      expect: function(snap, facts) {
        if (!facts.brd || !facts.brd.parked || facts.brd.cursorNum == null) return false;
        landed = facts;
        return true;
      },
      fullRepaint: true,
      onDone: function() {
        // 落點可能離緩衝很遠（search_num 會夾到 brdnum）⇒ 整份重建，別 resume 舊錨。
        if (self._isShortPage(landed)) return self._readFirstPage(landed);
        self.state = 'active';
        self._renderMode = 'buffer';
        self._setLoading(false);
        self._view.hideCursor();
        self._rebuild(landed);
      },
      onFail: function() {
        self._fail('跳號逾時');
      }
    });
  },

  // ---- 模式切換 --------------------------------------------------------------

  // 切到原生 LIVE 鏡像。`facts` 有值＝是 reducer 的 catch-all 送我們來的
  //（畫面偏離看板列表格式）⇒ 顯性提示；沒值＝內部呼叫（passthrough 等），不提示。
  //
  // The whole buffer is dropped: what sends PTT here may have rewritten the
  // list or its number space (handoff I5), so coming back always rebuilds.
  // opts.hold: 'passthrough'（預設，靜置後自動回平滑捲動）| 'external'（永不解除）。
  // opts.keepList: help only (_beginHelp). PTT is asked for its help screen and
  // nothing else, so the rows are kept with the reader's anchor in _helpList
  // for resumeAfterHelp. Every way out of functionMode other than that one
  // re-seeds or resets, which drops them.
  _enterNative: function(facts, opts) {
    // 閱讀紀錄凍結：下面整份緩衝都會丟掉 ⇒ 先把使用者的視野交出去。
    const pos = this.readingPosition();
    if (pos) recordFor(this._core).freeze('boardList', pos);
    this._breakScroll();
    this._holdReason = (opts && opts.hold) || 'passthrough';
    this._setLoading(false);
    if (opts && opts.keepList && this._variant != null) {
      this._helpList = {
        variant: this._variant,
        selectedNum: this._selectedNum,
        topNum: this._topNum,
        scrollFrac: this._scrollFrac
      };
    } else {
      this._helpList = null;
      this._resetBuffer();
    }
    this._variant = null;
    this._serverNum = null;
    this._nfTarget = null;
    this._selectedNum = null;
    this._topNum = null;
    this._renderMode = 'native';
    this._view.showCursor();
    this._forceRedraw();
    // 停泊當下就排一次：使用者按完鍵之後可能再也不動（畫面靜止不會有 settle）。
    this._scheduleResumeProbe();
    if (facts && this._view.flashListHint)
      this._view.flashListHint(
        '畫面偏離看板列表格式，已切至原生模式' + NATIVE_RESUME_HINT,
        4000,
        HINT_ERROR
      );
  },

  // A failed check (#158), as in ListSession._fail: the reader stays on the
  // page with a message, the event is logged as a bug, and nothing more is sent
  // to PTT until pull-to-refresh retries.
  _fail: function(reason) {
    if (this.failed()) return;
    reportBug(this._core, 'boardList', reason, {
      state: this.state,
      inFlight: this._queue.inFlightKind || null
    });
    const message = reason + RETRY_HINT;
    if (this._renderMode === 'native') {
      // No page of ours is on screen to keep.
      if (this._view.flashListHint) this._view.flashListHint(message, 4000, HINT_ERROR);
      this.state = 'functionMode';
      this._enterNative();
      return;
    }
    if (this._frozenWatchdog) clearTimeout(this._frozenWatchdog);
    this._frozenWatchdog = null;
    const pos = this.readingPosition();
    if (pos) recordFor(this._core).freeze('boardList', pos);
    this.state = 'functionMode';
    this._holdReason = 'failed';
    this._cancelResumeProbe();
    this._breakScroll();
    this._serverNum = null;
    this._queue.flushKind(BRD_CMD_PREFIX);
    this._renderMode = 'frozen';
    this._setLoading(false);
    this._view.hideCursor();
    this._forceRedraw();
    if (this._view.flashListHint && !this._core.navigationStack?.handoff?.speaksForPageLeft())
      this._view.flashListHint(message, 4000, HINT_ERROR);
  },

  // The page is held after a failed check, waiting for pull-to-refresh.
  failed: function() {
    return this.state === 'functionMode' && this._holdReason === 'failed';
  },

  // A refresh of 即時熱門看板 leaves it for 分類看板 and enters it again
  // (list_refresh.js, #411). From the leave on, a failure holds the list with
  // `hold.retry`, which a pull runs, and Back follows PTT to `parentVariant`.
  leavingForRefresh: function(hold) {
    // PTT's own screen (easy reading off) has no held list to keep.
    if (this.state === 'idle') return;
    this._reenter = hold;
  },

  // That refresh landed on the list again.
  reentered: function() {
    this._reenter = null;
    this._core.refreshScreenContext?.();
  },

  // From the leave until the list is entered again, or while it is held after
  // that failed, PTT's screens are not the page the reader sees: the App Bar
  // and toolbar keep the list's (App#_refreshScreenContext). Nor are they while
  // it is held after an open PTT went silent on (_openLost).
  hidesFrames: function() {
    return (!!this._reenter && this.state !== 'idle') || this.holdsLostOpen();
  },

  // The list is held after that refresh failed, with PTT on the list it left
  // for: Back reveals that list's layer (article_gestures.js#handleBack).
  leavesHeldToParent: function() {
    if (!this.failed() || !this._reenter) return false;
    const brd = this._collectFacts(null).brd;
    return !!brd && brd.variant === this._reenter.parentVariant && brd.parked;
  },

  // PTT is on that list already: its frame is asked for again (\f), and the
  // landing hands over to the layer Back revealed, as for any Back
  // (_enqueueLandingKey's leave).
  _leaveHeldToParent: function() {
    this._reenter = null;
    this._holdReason = null;
    this.state = 'opening';
    this._freezeForTransaction();
    this._enqueueLandingKey('\f', 'leave', '回上層逾時', { leaving: true });
  },

  // Pull-to-refresh after a failure, as in ListSession.retry: PTT repaints what
  // it shows, and a board list there is presented again from it. Leaving the
  // board list hands over through the ordinary settle; anything else fails
  // again when the frozen render times out.
  retry: function() {
    if (!this.failed()) return false;
    const self = this;
    // A refresh of 即時熱門看板 that failed after leaving it runs again from
    // where PTT is (list_refresh.js).
    const reenter = this._reenter;
    if (reenter) {
      this._reenter = null;
      this._holdReason = null;
      this.state = 'active';
      if (reenter.retry()) return true;
      this.state = 'functionMode';
      this._holdReason = 'failed';
      this._reenter = reenter;
      return false;
    }
    this._holdReason = null;
    this._setLoading(true);
    this._armFrozenWatchdog();
    this._queue.enqueue({
      keys: '\f',
      kind: BRD_CMD_PREFIX + 'retry',
      expect: function() {
        return true;
      },
      onDone: function() {
        const landed = self._collectFacts(null);
        if (self._lostOpen) {
          const sameList = landed.ctx === 'brdlist' && landed.brd.variant === self._variant && self._landedSameList(landed);
          if (!sameList && landed.ctx !== 'menu') return self._resumeOpen();
          self._lostOpen = false;
        }
        if (landed.ctx !== 'brdlist') return;
        const event = self._settleEvent(landed, null);
        event.type = 'resume-probe';
        event.holdReason = 'passthrough';
        self._dispatch(event, landed);
      },
      onFail: function() {
        self._fail('重新整理逾時');
      }
    });
    return true;
  },

  // 交易落地後的收攤：把畫面所有權交還，狀態回 idle，讓**同一個 settle** 的
  // reducer 依內容重新決定要不要 engage。與 _cleanup 的差別只有「不 flush 別人的
  // 命令」——這時 in-flight 已經是我們自己剛完成的那一條。
  // opts.keepFrozen: the list is rebuilt by a leg sent next
  // (_beginCountsReturn); the screen stays as it is until then.
  _reset: function(opts) {
    this._lostOpen = false;
    this._breakScroll();
    this._dropPendingViewport('reset');
    this._helpList = null;
    this._holdReason = null;
    this._reenter = null;
    this._cancelResumeProbe();
    if (this._frozenWatchdog) {
      clearTimeout(this._frozenWatchdog);
      this._frozenWatchdog = null;
    }
    this._resetBuffer();
    this._setLoading(false);
    this.state = 'idle';
    this._variant = null;
    this._selectedNum = null;
    this._serverNum = null;
    this._nfTarget = null;
    this._nfIgnoreBuffer = false;
    this._topNum = null;
    if (opts && opts.keepFrozen) return;
    this._renderMode = 'native';
    this._view.showCursor();
    this._forceRedraw();
  },

  // A page of the article-count view of a list easy reading can show
  // (_beginCountsReturn). Whatever placed it then was the sub-list's buffer,
  // so the page is placed again by the jump back.
  _countsListLanded: function(facts) {
    const brd = facts && facts.brd;
    return !!(brd && brd.newflag && brd.parked &&
      (brd.variant === 'fav' || brd.variant === 'class'));
  },

  // Back from a sub-list to a list in the article-count view (#221): PTT
  // keeps that list's view (choose_board's `newflag` is the outer call's own)
  // and reloads it, its cursor moved to the first unread board from the row
  // the sub-list was opened from (board.c#brdlist_loader). Such a page does
  // not say where it is, so PTT's cursor is sent back to that row, and the
  // list is seeded from the page that shows it, frozen until then.
  _beginCountsReturn: function(num, variant, parent) {
    const self = this;
    let landed = null;
    this.state = 'opening';
    this._variant = variant;
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._armFrozenWatchdog();
    this._view.hideCursor();
    this._queue.enqueue({
      keys: String(num) + '\r',
      kind: BRD_CMD_PREFIX + 'counts-return',
      onSend: function() {
        self._nfTarget = num;
      },
      fullRepaint: true,
      expect: function(snap, facts) {
        const brd = facts.brd;
        if (!brd || !brd.newflag || !brd.engageable || brd.variant !== variant || brd.cursorNum !== num)
          return false;
        landed = facts;
        return true;
      },
      onDone: function() {
        if (self.state !== 'opening' || self._renderMode !== 'frozen') return;
        if (self._resumeParentFromLayer(landed, parent)) return;
        self.state = 'active';
        self._setLoading(false);
        self._seed(landed);
        self._startFill();
        self._presented(false);
      },
      onFail: function() {
        self._fail('回上層逾時');
      }
    });
  },

  // 進板：把畫面所有權交還，但**緩衝／捲動錨／變體整份留著**（state → suspended）。
  // 與 _reset 的唯一差別就是這個保留 —— 退板回到同一份清單時 _resumeInPlace 把
  // 使用者自己捲出來的視野原樣接回去（不變量 N6），而不是被 server 那一頁
  //（`head = (num/p_lines)*p_lines`，20 列分頁）重新釘住。
  // opts.flush：reducer 那條路要清掉自己還在排的補頁命令（進板後那些鍵不能再送）；
  // 交易 onDone 那條路**不可以** flush（in-flight 就是我們自己剛完成的那一條）。
  _suspend: function(opts) {
    this._lostOpen = false;
    this._breakScroll();
    this._dropPendingViewport('suspend');
    this._holdReason = null;
    this._cancelResumeProbe();
    if (this._frozenWatchdog) {
      clearTimeout(this._frozenWatchdog);
      this._frozenWatchdog = null;
    }
    if (opts && opts.flush) this._queue.flushKind(BRD_CMD_PREFIX);
    this._setLoading(false);
    this.state = 'suspended';
    this._visited = null;
    // 板內 server 游標會亂跑 ⇒ 不確定；退板落地幀會重教（同 _enterNative）。
    this._serverNum = null;
    this._nfTarget = null;
    this._prunePivotOverride = undefined;
    this._renderMode = 'native';
    this._view.showCursor();
    this._forceRedraw();
  },

  _cleanup: function() {
    // **只清自己的命令**：這條佇列是與 ListSession／AidNavigation／LongPush 共用的，
    // 整條 flush 會把別人剛排進去的命令靜默殺掉（進板那一幀 ListSession 正好在
    // 排 prefetch）。
    this._queue.flushKind(BRD_CMD_PREFIX);
    this._reset();
  },

  // ---- 序列／視窗 -------------------------------------------------------------

  // 渲染後畫面裡 body 從第幾列開始。理由同 ListSession.headerRows（滑鼠座標鏈
  // 一律問 session，不要由呼叫端挑常數）——這裡回的是**看板列表自己**的那個。
  headerRows: function() {
    return BRD_HEADER_ROWS;
  },

  // body 的列數（原生 24 列畫面的 rows 3..22 ＝ p_lines ＝ 20）。
  _bodyRows: function() {
    return this._termBuf.rows - 4;
  },

  // 序列＝整份緩衝（看板列表沒有黑名單過濾、沒有置底文門控）⇒ 位置就是索引。
  _sequenceLength: function() {
    return (this._termBuf.brdListLineNums || []).length;
  },

  _posOfNum: function(num) {
    if (num == null) return -1;
    return (this._termBuf.brdListLineNums || []).indexOf(num);
  },

  _cursorPos: function() {
    const len = this._sequenceLength();
    if (!len) return -1;
    const p = this._posOfNum(this._selectedNum);
    return p !== -1 ? p : 0;
  },

  _anchorPos: function() {
    if (!this._sequenceLength()) return -1;
    return this._posOfNum(this._topNum);
  },

  _viewportTopPos: function() {
    const p = this._anchorPos();
    if (p !== -1) return p;
    return Math.max(0, this._cursorPos());
  },

  // 翻頁的基準：動畫還在飛時用**動畫終點**，否則連按 PgUp 的第二次只會從半路
  // 再翻一頁（使用者感受：翻不動）。
  _navTopPos: function() {
    const a = this._scrollAnim;
    const rowH = this._rowHeight();
    if (a && rowH > 0) {
      const p = Math.round(a.px / rowH);
      if (p >= 0 && p < this._sequenceLength()) return p;
    }
    return this._viewportTopPos();
  },

  _setAnchorPos: function(pos, frac) {
    const nums = this._termBuf.brdListLineNums || [];
    if (!nums.length) return;
    const p = Math.max(0, Math.min(pos, nums.length - 1));
    this._topNum = nums[p];
    this._scrollFrac = frac || 0;
  },

  _setCursorPos: function(pos) {
    const nums = this._termBuf.brdListLineNums || [];
    if (!nums.length) return;
    const p = Math.max(0, Math.min(pos, nums.length - 1));
    this._selectedNum = nums[p];
  },

  // render 合約（term_view.buildBoardListWindowLines／onListMouseMove／
  // clientToPos）：body ＝**整段序列**，捲動交給瀏覽器。看板列表沒有黑名單過濾也
  // 沒有置底門控 ⇒ 序列就是 0..len-1 的恆等映射；形狀刻意與 ListSession.getListView
  // 一致（`seq`/`cursorAbs`/`cursorPos`），消費端才不必分兩種。
  // 陣列以長度記憶化：這條路每幀都走，300 列每幀重造一個陣列是白工。
  getListView: function() {
    const len = this._sequenceLength();
    if (!len) return null;
    if (!this._seqCache || this._seqCache.length !== len) {
      const seq = new Array(len);
      for (let i = 0; i < len; ++i) seq[i] = i;
      this._seqCache = seq;
    }
    const cursor = this._cursorPos();
    this._setCursorPos(cursor);
    return { seq: this._seqCache, cursorAbs: cursor, cursorPos: cursor };
  },

  // ---- 累積端（term_view.accumulateBoardListLines）的回呼 ---------------------

  // evict／prune 的樞紐＝**視口頂那一列**（使用者眼前的位置），退路才是選取：
  // 游標與捲動位置解耦後，使用者可以把畫面捲到離游標很遠的地方。
  // 遠跳（Home/End/跳號）期間樞紐必須是**落點那一側**，理由與修歷見
  // list_session.js#evictPivot（同一個 bug 的同構面）。
  evictPivot: function() {
    if (this._prunePivotOverride !== undefined) return this._prunePivotOverride;
    return this._topNum != null ? this._topNum : this._selectedNum;
  },

  prunePivot: function() {
    return this._prunePivotOverride !== undefined
      ? this._prunePivotOverride
      : this._selectedNum;
  },

  // 累積端把超過上限／不連續的那一端丟掉了 ⇒ 清掉對應的邊界旗標，demand 才能
  // 重新抓回被丟掉的區段。
  noteEvicted: function(direction) {
    if (direction < 0) this._edgeUp = false;
    else this._edgeDown = false;
    this._unanswered.answered(direction);
  },

  // ---- 導覽 ------------------------------------------------------------------

  // 本地導覽（緩衝內零 server），到邊界才送命令。
  //
  // **游標到頂／到底一律夾住，不照抄 PTT 的 wrap**（使用者拍板；board.c 的
  // KEY_UP 在第一項會 wrap 到最後一項、PgUp 在第一項 fall-through 到 KEY_END、
  // PgDn 在最後一項回到第 1 項 —— 那在網頁式捲動下極不直覺）。
  // 兩類操作基準不同是刻意的：↑↓ 以游標為基準，PgUp/PgDn/Home/End 以視口頂為基準。
  _moveSelection: function(op, opts) {
    const len = this._sequenceLength();
    if (!len) return;
    const cursor = this._cursorPos();
    const top = this._navTopPos();
    let next;
    switch (op) {
      case 'up':
        next = Math.max(0, cursor - 1);
        break;
      case 'down':
        next = Math.min(cursor + 1, len - 1);
        break;
      case 'pgup':
        next = Math.max(0, top - this._pageRows());
        break;
      case 'pgdn':
        next = Math.min(top + this._pageRows(), len - 1);
        break;
      // Home/End 一律走 server（與 list_session 同一個決定，理由見該檔）。
      case 'home':
        return this._requestHome();
      case 'end':
        return this._requestEnd();
      default:
        return;
    }
    const wasVisible = this._isPosVisible(cursor);
    const now = Date.now();
    const repeat = !!(opts && opts.repeat) || now - this._lastNavAt < NAV_BURST_MS;
    this._lastNavAt = now;
    this._setCursorPos(next);
    this._pendingReveal = Object.assign(
      { pos: next },
      revealPlan(op, {
        wasVisible: wasVisible,
        reducedMotion: prefersReducedMotion(),
        repeat: repeat
      })
    );
    this._forceRedraw();
    this._unanswered.noteScroll();
    this._maybeDemand(op === 'up' || op === 'pgup' || op === 'home' ? -1 : 1);
  },

  // 前景導覽鍵的共用前置：把背景抓頁讓開。還沒送出的直接丟（落點馬上不算數），
  // 在飛的那筆縮成一個 round-trip —— 不能 flush 它，還在線上的回應會變成無主
  // settle 去滿足下一筆的 expect（同 list_session 的不變量 7）。
  _expediteBackground: function() {
    const kind = this._queue.inFlightKind || '';
    if (kind.indexOf(BRD_CMD_PREFIX + 'fetch') === 0 && this._queue.expedite)
      this._queue.expedite(250);
  },

  // End = 原生 End 直通（`\x1b[4~`）。board.c:1768 CONFIRMED：`KEY_END`/`$` →
  // `num = brdnum - 1`（psb.c:62-64 的 psb_default_input_processor 同義）。
  // 舊做法是 `99999999\r`（search_num 夾到最後一項，stuff.c:189-208）；改直通
  // 原生鍵是使用者 2026-09-05 的決定，`fullRepaint` 保證有回應。
  //
  // 佇列忙碌時**不再靜默丟棄**（回報「Home/End 有時失效」）：舊碼
  // `if (!this._queue.idle) return;` 讓整個按鍵零 byte、零重繪、零提示消失。
  _requestEnd: function() {
    if (this._queue.hasKind(BRD_CMD_PREFIX + 'jump-')) return;
    if (this._newflag) return this._walkTo(Infinity);
    const self = this;
    this._queue.flushPendingKind(BRD_CMD_PREFIX + 'fetch');
    this._expediteBackground();
    this._setLoading(true); // 吞鍵不得無聲
    this._queue.enqueue({
      keys: '\x1b[4~',
      kind: BRD_CMD_PREFIX + 'jump-end',
      onSend: function() {
        // 落點是最後一頁：與現有緩衝之間可能整段不連續，樞紐固定成「編號最大的
        // 那一段」（null ＝ pruneListToSegment 的預設樞紐），否則剛抓到的板尾會被
        // 當成孤島丟掉。**必須等到送出才設**：排在背景抓頁後面時提早設，會讓那筆
        // 抓頁的 prune 用到錯的樞紐。
        self._prunePivotOverride = null;
      },
      expect: function(snap, facts) {
        return !!(facts.brd && facts.brd.parked && facts.brd.cursorNum != null);
      },
      fullRepaint: true,
      onDone: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false); // 這筆交易自己點亮的膠囊，自己負責關掉
        self._edgeDown = true;
        const len = self._sequenceLength();
        if (!len) return;
        self._setCursorPos(len - 1);
        self._anchorOverride = true;
        self._pendingReveal = {
          pos: len - 1,
          block: 'end',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        };
        self._forceRedraw();
      },
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false);
      }
    });
  },

  // Home = 原生 Home 直通（`\x1b[1~`）。board.c:1830 CONFIRMED：`KEY_HOME`/`'0'`
  // → `num = 0` ⇒ 落在第 1 項（編號＝絕對位置，恆存在）。其餘同 _requestEnd。
  _requestHome: function() {
    if (this._queue.hasKind(BRD_CMD_PREFIX + 'jump-')) return;
    const self = this;
    this._queue.flushPendingKind(BRD_CMD_PREFIX + 'fetch');
    this._expediteBackground();
    this._setLoading(true);
    this._queue.enqueue({
      keys: '\x1b[1~',
      kind: BRD_CMD_PREFIX + 'jump-home',
      onSend: function() {
        self._prunePivotOverride = 1; // 保留第 1 項（落點）所在的那一段
        self._nfTarget = 1;
      },
      expect: function(snap, facts) {
        return !!(facts.brd && facts.brd.parked && facts.brd.cursorNum === 1);
      },
      fullRepaint: true,
      onDone: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false);
        self._serverNum = 1;
        self._edgeUp = true;
        if (!self._sequenceLength()) return;
        self._setCursorPos(0);
        self._anchorOverride = true;
        self._pendingReveal = {
          pos: 0,
          block: 'start',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        };
        self._forceRedraw();
      },
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false);
      }
    });
  },

  // ---- 原生捲動的錨定（render 前擷取 / render 後還原）-------------------------
  // 與 list_session 同一套（js/list_scroll.js 的純函式），差別只有「序列位置＝
  // 緩衝索引、錨＝看板編號」。

  // 上緣已知：看板編號從 1 起算（board.c 的 num），緩衝含第 1 項就是到頂，不必等
  // 探邊那一腿回來。我的最愛常態就是從第 1 項進來。
  _atTopEdge: function() {
    return this._edgeUp || bufferEdgeNum(this._termBuf.brdListLineNums || [], -1) === 1;
  },

  // Whether the list's top is known and held (#278); pull-to-refresh asks.
  topKnown: function() {
    return this._atTopEdge();
  },

  // 告知 render 層頂端保留區的目標（screen.js#absorbListShift）。**到頂一定要是 0**：
  // 保留區是視口頂端的空白，到頂還留著就捲得進去（我的最愛從第 1 項進來，滾輪往上捲出 3072px 空白）。上緣在沒有重繪的路徑上確認
  // （_enqueueFetch 的「已在第 1 項」、抓頁失敗）時也要呼叫，不能只靠下一幀。
  _syncReserveTarget: function() {
    const screen = this._screen();
    if (!screen || !screen.setListReserveTarget) return;
    const rowH = this._rowHeight();
    if (!(rowH > 0)) return;
    // 看板編號連續、從 1 起算 ⇒ 第一項之前最多還有 first − 1 列可補（保留區上限）。
    const first = bufferEdgeNum(this._termBuf.brdListLineNums || [], -1);
    screen.setListReserveTarget(
      listReservePx({
        edgeUp: this._atTopEdge() || this._unanswered.up,
        bodyRows: this._bodyRows(),
        rowH: rowH,
        rowsAbove: first > 0 ? first - 1 : null
      })
    );
  },

  captureScrollAnchor: function() {
    this._capturedAnchor = null;
    if (this._anchorOverride) {
      this._anchorOverride = false;
      return;
    }
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    // 視口不在 DOM 上時 scrollTop 恆為 0 —— 那是「沒有資訊」不是「捲到最上面」。
    if (screen.hasListViewport && !screen.hasListViewport()) return;
    const rowH = this._rowHeight();
    if (!(rowH > 0)) return;
    if (!this._sequenceLength()) return;
    const t = topPosFromScrollTop({ scrollTop: screen.getListScrollTop(), rowH: rowH });
    this._setAnchorPos(t.pos, t.frac);
    this._capturedAnchor = { pos: t.pos, num: this._topNum };
  },

  applyScrollAfterRender: function() {
    const screen = this._screen();
    if (!screen || !screen.setListScrollTop) return;
    const rowH = this._rowHeight();
    if (!(rowH > 0)) return;
    const len = this._sequenceLength();
    if (!len) return;
    const B = this._bodyRows();
    const cap = this._capturedAnchor;
    this._capturedAnchor = null;
    this._syncReserveTarget();
    const viewportPx = screen.getListViewportPx() || B * rowH;
    const maxScrollTop = maxScrollTopFor({
      len: len,
      bodyRows: this._pageRows(),
      rowH: rowH,
      viewportPx: viewportPx
    });
    this._tryApplyPendingViewport(rowH, maxScrollTop);
    this._applyLandingFit();
    let pos = this._anchorPos();
    if (pos === -1) {
      pos = Math.max(0, this._cursorPos());
      this._setAnchorPos(pos, 0);
    }
    const top = anchorScrollTop({
      pos: pos,
      frac: this._scrollFrac,
      rowH: rowH,
      maxScrollTop: maxScrollTop
    });
    // **序列沒位移時一格都不准寫**：同步寫 scrollTop 會取消瀏覽器進行中的平滑
    // 捲動（_breakScroll 正是靠這個副作用停住畫面的）。
    const cur = screen.getListScrollTop ? screen.getListScrollTop() : top;
    // 純位移交給頂端保留區吸收、不寫 scrollTop（理由同 list_session：甩動中寫入會被
    // compositor 蓋掉，screen.js#absorbListShift）。
    const shift = shiftOnlyDelta({
      capturedPos: cap && cap.num === this._topNum ? cap.pos : null,
      pos: pos,
      rowH: rowH,
      top: top,
      cur: cur
    });
    const absorbed = shift != null && !!screen.absorbListShift && screen.absorbListShift(shift);
    if (absorbed) {
      if (this._scrollAnim) this._scrollAnim.px += shift;
      this._lastScrollTop += shift;
    }
    const compensated = !absorbed && Math.abs(top - cur) >= 0.5;
    if (absorbed || compensated)
      this._core.debugRecorder?.log('boardList.scrollApply', {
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
        this._armScrollAnim(rv.pos, rv.block, target);
      } else {
        // instant：**一定要**寫一次，把上一發還在飛的平滑動畫殺掉。
        const hadAnim = !!this._scrollAnim;
        this._scrollAnim = null;
        if (target !== top || hadAnim) screen.scrollListTo(target, rv.behavior);
        this._lastScrollTop = target;
        const at = topPosFromScrollTop({ scrollTop: target, rowH: rowH });
        this._setAnchorPos(at.pos, at.frac);
      }
      return;
    }

    if (this._scrollAnim) {
      const tpos = this._posOfNum(this._scrollAnim.num);
      if (tpos === -1) {
        this._scrollAnim = null;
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
      if (compensated || Math.abs(target - this._scrollAnim.px) >= 1) {
        screen.scrollListTo(target, 'smooth');
        this._scrollAnim.px = target;
        this._scrollAnim.at = Date.now();
      }
      return;
    }

    const t = topPosFromScrollTop({ scrollTop: top, rowH: rowH });
    this._setAnchorPos(t.pos, t.frac);
  },

  _armScrollAnim: function(pos, block, px) {
    const nums = this._termBuf.brdListLineNums || [];
    this._scrollAnim = {
      num: nums[Math.max(0, Math.min(pos, nums.length - 1))],
      block: block,
      px: px,
      at: Date.now()
    };
  },

  _scrollAnimSettled: function(px) {
    const a = this._scrollAnim;
    if (!a) return true;
    if (Math.abs(px - a.px) < 1 || Date.now() - a.at > SCROLL_ANIM_MAX_MS) {
      this._scrollAnim = null;
      return true;
    }
    return false;
  },

  // 停住捲動：作廢排隊中的 reveal 與 rAF，並取消瀏覽器還在跑的平滑動畫
  //（`overflow:hidden` 只擋使用者輸入，不會取消已排定的 scrollTo）。
  // 消費 _landingLastNum（同 list_session._applyLandingFit）：卡片模式一屏只放
  // _pageRows() 筆，原生頁頂端當錨會讓頁底的游標落在視口外。桌機 ⇒ 錨不變。
  _applyLandingFit: function() {
    const lastNum = this._landingLastNum;
    if (lastNum == null) return;
    this._landingLastNum = null;
    const top = this._anchorPos();
    if (top === -1) return;
    const cursor = this._posOfNum(this._selectedNum);
    if (cursor === -1) return;
    const last = this._posOfNum(lastNum);
    const pos = landingTopPos({
      topPos: top,
      cursorPos: cursor,
      lastPos: Math.max(last, cursor),
      pageRows: this._pageRows()
    });
    if (pos !== top) this._setAnchorPos(pos, 0);
  },

  _breakScroll: function() {
    this._pendingReveal = null;
    this._anchorOverride = false;
    this._landingLastNum = null;
    this._lastScrollTop = 0;
    this._scrollAnim = null;
    this._lastNavAt = 0;
    const screen = this._screen();
    if (screen && screen.getListScrollTop && screen.setListScrollTop)
      screen.setListScrollTop(screen.getListScrollTop());
    if (this._scrollRaf != null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._scrollRaf);
      else clearTimeout(this._scrollRaf);
      this._scrollRaf = null;
    }
  },

  _isPosVisible: function(pos) {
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

  // The viewport changed height under the list (the key panel opened or closed,
  // term_view.setKeyboardInset): redraw at the new height, keeping the cards where
  // they are. A selection that was in view and is now covered comes back into view
  // by the least scroll (#256); one the reader had scrolled away stays away.
  refitViewport: function() {
    const pos = this._sequenceLength() ? this._cursorPos() : -1;
    if (pos >= 0 && this._termBuf.listRenderMode === 'buffer' && !this._scrollAnim &&
        this._isPosVisible(pos))
      this._pendingReveal = { pos: pos, block: 'nearest', behavior: 'auto' };
    this._forceRedraw();
  },

  _maxScrollTop: function() {
    const screen = this._screen();
    const rowH = this._rowHeight();
    if (!screen || !(rowH > 0)) return 0;
    const B = this._bodyRows();
    return maxScrollTopFor({
      len: this._sequenceLength(),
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
  // 翻 bodyRows 筆會跳過半屏沒看過的東西。**只給視口操作用**：_bodyRows 仍是
  // server 的 p_lines（抓頁／補頁的單位），不可以一起換。
  _pageRows: function() {
    const v = this._view;
    const cards = !!(v && v.listCards);
    // 視口高見 mobile_layout.listViewportGeometry（卡片模式 header／footer 收起）。
    return listFillRows({ rows: this._termBuf.rows, headerRows: this.headerRows(), cards: cards });
  },

  _screen: function() {
    return (this._view && this._view.componentScreen) || null;
  },

  _rowTextOf: function(num) {
    const idx = this._posOfNum(num);
    if (idx === -1) return '';
    const row = (this._termBuf.brdListLines || [])[idx];
    if (!row) return '';
    // The article-count view keeps PTT's totals on screen; every reader of a
    // row's text gets its position there (#221).
    return this._newflag ? newflagRowText(rowToText(row), num) : rowToText(row);
  },

  // 讀取中指示（v5 合約 #4：交易凍住畫面時要說話）。view-optional（unit stub）。
  _setLoading: function(on) {
    if (this._view.setListLoading) this._view.setListLoading(on);
  },

  _forceRedraw: function() {
    this._termBuf.lineChangeds.fill(true);
    this._termBuf.changed = true;
    this._termBuf.notify();
  }
};
