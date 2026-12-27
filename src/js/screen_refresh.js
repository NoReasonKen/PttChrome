// 畫面「重新整理」：看板列表（看新文章旗標／人氣）、文章列表（看新文章）、文章（看新推文）。
// 設計與 pttbbs 讀碼依據見 docs/screen-refresh.md。
//
// **PTT 沒有原生的重新整理鍵**（讀碼 CONFIRMED）：
//   - Ctrl-L 只是 mbbsd/io.c#system_key_hook 的 redrawwin()——把 server 端的虛擬畫面
//     原封重送，不重讀任何資料。
//   - 文章列表（read.c／psb.c）只在 reload 旗標或「換頁（base 改變）」時跑 loader；
//     停在同一頁按什麼都看不到新文章。
//   - pmore 把文章整份讀進來就不再看檔案 ⇒ 新推文只能重開文章。
// 所以每種畫面挑一條**沒有副作用、游標原地不動**的原生路徑：
//   文章列表：s<本板>⏎ ⇒ bbs.c#do_select → NEWDIRECT ⇒ 索引重讀；read_exec_noitem
//             先存 crs_ln、getkeep 還原 ⇒ 游標原地；不經 Read() ⇒ 不出進板畫面。
//   看板列表：/⏎（空白／原關鍵字）⇒ board.c#board_cmd_search_keyword：brdnum=-1 ＋ reload
//             ⇒ 未讀旗標（check_newpost 只在載入時算）與人氣一起重算，ctx->curr 保留。
//             即時熱門看板不收 /（vmsg「熱門看板模式下不支援…」）⇒ 第二步的 ⏎ 關掉訊息，
//             接著離開再從進來的那一列重新進入（#411，list_refresh.js 的 reenter）。
// The key sequences live in list_refresh.js.
//   文章：    aid_navigation.refresh()（取 AID → s<板>⏎ → #AID⏎ → ⏎，還原閱讀位置）。
//             PTT 沒有回應而停在半路的文章：接著讀（easy_reading.readOn），不重開。
//   首頁儀表板（主功能表上的面板畫著時）：重抓我的最愛（home_dashboard.fetchFavorites：
//             Ctrl+Z f → 讀頁 → q）。面板收起後的原生主功能表不接。
// 認不出畫面 ⇒ 不接管（F5 交還瀏覽器、工具列不顯示按鈕）。
//
// 頻率：pttbbs 開源碼查無「同文章讀取頻率」限制（讀碼見 docs），仍給一道可調的冷卻
// （pref refreshMinIntervalSec，預設 5 秒），連按只會得到提示，不會連發。

import { atPagerStatusRow } from './long_push_gate';
import { parsePagerFooterContext } from './string_util';
import { boardListContextKind, classifyBoardListScreen } from './board_list_parse';
import { OWNER_ARTICLE_LIST } from './list_render_owner';
import { parseBoardKey, boardNameFromKey, isMailListTitleRow, isUserListTitleRow } from './screen_titles';
import { footerCaption } from './screen_captions';
import { searchGateFacts, submitSerializedSteps } from './article_search';
import { HOT_BOARDS_PARENT, listRefreshSteps } from './list_refresh';
import { serializedOpHint } from './serialized_op_gate';
import { readValuesWithDefault } from './pref_storage';
import { HINT_ERROR } from './status_hint';
import { UNSUPPORTED_REFRESH_HINT } from './unsupported_hint';
import { recordFor } from './reading_record';
import { shownLocalPage } from './input_page';
import { toolbarDiag } from './toolbar_diag';

export const DEFAULT_REFRESH_MIN_INTERVAL_SEC = 5;

// 文章列表裡 s 會「離開」的子模式：搜尋結果（MODE_SELECT）與文摘（MODE_DIGEST）。
// 新版 caption 分得出來（read.c#i_read_caption）；舊版一律「文章選讀」分不出來，
// 那種畫面重整會回到完整列表（docs 記為已知限制）。
const LEAVES_ON_S = ['系列文章', '文摘列表'];

// 這一幀能重整成什麼。純函式（facts 同 article_search.searchGateFacts）。
//   opts.articleBoard：目前文章的看板（term_view._articleBoard）
//   opts.listOpened：列表好讀自己開的這篇（超長文 footer 被擠掉時的 READING 證據）
//   opts.home：首頁儀表板畫著（home_dashboard 的 state.visible；它自己認主功能表，
//             抓最愛途中畫面在我的最愛上也算——那時送出會被忙碌提示擋下）
// 回 { kind:'article'|'article-list'|'board-list'|'home'|'mail', board? } 或 null。
// 'mail'（#252）：信箱列表與一封信。沒有重整可做，但也不是「不支援的畫面」：F5 不交還
// 瀏覽器（整頁重載會斷線）、下拉與工具列都給「不支援」提示、不送任何鍵。信箱的標題列
// 仍寫著上次的看板（currboard 還在），所以要在讀看板名之前先認出它。
export function refreshTargetFromFacts(facts, pageState, opts) {
  if (!facts) return null;
  const o = opts || {};
  if (o.home) return { kind: 'home' };
  const rowTexts = facts.rowTexts || [];
  const rows = facts.rows || rowTexts.length;
  const last = rowTexts[rows - 1] || '';
  // 游標在輸入欄＝有 prompt 開著（含 pmore 的 `/` 搜尋、`:` 跳行：畫在倒數第二列、狀態列
  // 留著，光看底列還是 pager），重整送的鍵會打進 prompt。
  if (facts.inputField) return null;
  if (pageState === 3 && atPagerStatusRow(last)) {
    let ctx = parsePagerFooterContext(last);
    if (ctx === 'mail') return { kind: 'mail' };
    if (ctx === 'unknown' && o.listOpened) ctx = 'reading';
    if (ctx !== 'reading' || !o.articleBoard) return null;
    return { kind: 'article', board: o.articleBoard };
  }
  if (isMailListTitleRow(rowTexts[0])) return { kind: 'mail' };
  if (
    facts.listOwner === OWNER_ARTICLE_LIST ||
    boardListContextKind(facts) === 'article-list'
  ) {
    if (LEAVES_ON_S.indexOf(footerCaption(last)) >= 0) return null;
    // The online user list (#199): its title row still names the board last
    // visited, and the refresh's `s` is talk.c's search there. Not refreshed.
    if (isUserListTitleRow(rowTexts[0] || '')) return null;
    const board = boardNameFromKey(parseBoardKey(rowTexts[0] || ''));
    if (!board || !/^[\x21-\x7e]+$/.test(board)) return null;
    return { kind: 'article-list', board: board };
  }
  if (classifyBoardListScreen(facts)) return { kind: 'board-list' };
  return null;
}

// Whether a target is a refresh the reader is offered (the toolbar's button, the
// command palette): the mailbox only refuses (#252).
export function refreshOffered(target) {
  return !!target && target.kind !== 'mail';
}

// 瀏覽器的「重新整理」快捷鍵裡我們接手的那幾顆：F5、⌘R（mac）。
//   - Shift／Ctrl＋F5、⌘⇧R 是**強制重新載入**，刻意留給瀏覽器當逃生門。
//   - Ctrl+R 不在這裡：它一直是 PTT 的 ^R（回水球，term_keyboard 的 CtrlShiftMap），
//     本來就不會重新載入網頁。
// 只讀 e.key／修飾鍵（同 long_push_gate 的慣例）。
export function isRefreshKeyEvent(e) {
  if (!e) return false;
  if (e.key === 'F5') return !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
  return (
    !!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
    (e.key === 'r' || e.key === 'R')
  );
}

// 還要等幾毫秒才可以再重整（0 ＝現在就可以）。minSec 非正數 ＝不限制。
export function refreshCooldownLeftMs(lastAt, now, minSec) {
  const sec = Number(minSec);
  if (!lastAt || !(sec > 0)) return 0;
  const left = lastAt + sec * 1000 - now;
  return left > 0 ? left : 0;
}

export function refreshTargetOf(core) {
  if (!core || !core.buf) return null;
  const view = core.view || {};
  const ls = core.listSession;
  return refreshTargetFromFacts(searchGateFacts(core), core.buf.pageState, {
    articleBoard: view._articleBoard,
    listOpened: !!(ls && ls.currentAnchor && ls.currentAnchor()),
    home: homeDashboardShown(core)
  });
}

// The list session holding its page after a failed check, if any.
function failedList(core) {
  if (core.listSession?.failed?.()) return core.listSession;
  if (core.boardListSession?.failed?.()) return core.boardListSession;
  return null;
}

export function homeDashboardShown(core) {
  const hd = core && core.homeDashboard;
  return !!(hd && hd.state && hd.state.visible);
}

export function ScreenRefresh(core) {
  this._core = core;
  this._lastAt = 0;
  // 冷卻開始時通知（手機工具列的反灰＋倒數；F5／下拉觸發的冷卻也要讓按鈕知道）。
  this._listeners = new Set();
  // 測試注入點。
  this._now = function() {
    return Date.now();
  };
}

ScreenRefresh.prototype = {
  _hint: function(msg, ms, level) {
    const view = this._core.view;
    if (view && view.flashListHint) view.flashListHint(msg, ms || 3000, level);
  },

  // 現在這個畫面能不能重整（F5 攔不攔、工具列顯不顯示按鈕）。
  target: function() {
    const core = this._core;
    // A tab of the main view that PTT is not behind (#596) is refreshed by itself,
    // also before PTT has followed a Back to it, and without a connection.
    if (this.shownTab()) return { kind: 'main-view-tab' };
    // Disconnected, a refresh is the reader's way back to PTT once the
    // connection alert was closed: refresh() reconnects (#469).
    if (!core.conn || !core.conn.isConnected) return core.alertClosedOffline ? { kind: 'reconnect' } : null;
    // A page revealed from its live layer before PTT has caught up (#124).
    if (core.navigationStack?.refreshesRevealed?.()) return { kind: 'revealed' };
    // A list held after a failed check retries (#158).
    if (failedList(core)) return { kind: 'list-retry' };
    // So does an article held after a failed operation (#193).
    if (core.articleHold?.held) return { kind: 'article-retry' };
    // A page the app holds itself, whatever PTT shows under it (#546).
    if (shownLocalPage(core)) return { kind: 'local-page' };
    // An article PTT went silent on reads on from there (#446).
    if (core.easyReading?.readingStopped?.()) return { kind: 'article-read-on' };
    return refreshTargetOf(core);
  },

  // The main view's tab a refresh acts on, or null. Not under the connection alert,
  // where a refresh key stays the browser's.
  shownTab: function() {
    const core = this._core;
    if (!core.conn?.isConnected && !core.alertClosedOffline) return null;
    return core.mainView?.refreshTarget() || null;
  },

  // Whether the screen's top is what the reader sees at scrollTop 0. False on
  // an easy-reading list whose rows above the first held one are still to be
  // read in (#278): a pull there is the reader reaching for them, not a
  // refresh. Screens without a list session are always at their top.
  topShown: function() {
    const core = this._core;
    const kind = this.target()?.kind;
    const ls = kind === 'article-list' ? core.listSession
      : kind === 'board-list' ? core.boardListSession : null;
    return !(ls && ls.topKnown && !ls.topKnown());
  },

  // 還要等幾毫秒才能再重整（0 ＝現在就可以）。與 refresh() 的冷卻判斷同一個式子。
  cooldownLeftMs: function() {
    if (this.shownTab()) return 0;
    return refreshCooldownLeftMs(
      this._lastAt,
      this._now(),
      readValuesWithDefault().refreshMinIntervalSec
    );
  },

  // fn(leftMs)：每次冷卻開始時呼叫一次（不是每秒；倒數由呼叫端自己用 cooldownLeftMs 走）。
  // 回傳解除訂閱函式。
  onCooldown: function(fn) {
    this._listeners.add(fn);
    const self = this;
    return function() {
      self._listeners.delete(fn);
    };
  },

  // The cooldown the reader sees may have changed with the page shown.
  noteCooldown: function() {
    const left = this.cooldownLeftMs();
    this._listeners.forEach(function(fn) {
      fn(left);
    });
  },

  // 回 true ＝這次請求歸我們（呼叫端吞掉 F5）；false ＝這個畫面不支援，交還原生。
  // 冷卻中／線路忙碌也回 true：使用者是要重整這個畫面，不該變成整頁重新載入。
  refresh: function(source) {
    const core = this._core;
    const tab = this.shownTab();
    if (tab) {
      toolbarDiag(core, 'refresh', { source: source || null, kind: 'main-view-tab', outcome: 'dispatched' });
      tab.refresh(source);
      return true;
    }
    // After the reader closed the connection alert, a refresh reconnects
    // (#469); the page shown stays until the login.
    if (core.reconnectForReader && core.reconnectForReader()) {
      toolbarDiag(core, 'refresh', { source: source || null, outcome: 'reconnecting' });
      return true;
    }
    if (core.articleComparison?.adopted && core.articleComparison.afterPage(() => this.refresh(source)))
      return true;
    const target = this.target();
    const diag = function(outcome) {
      toolbarDiag(core, 'refresh', { source: source || null, kind: target ? target.kind : null, outcome: outcome });
    };
    if (!target) {
      // PTT's screen in the middle of an operation the app sent, such as the
      // board-name prompt of a refresh on the wire (a second pull before PTT
      // answered the first): the line is busy, not a screen without a
      // refresh. The busy notice, and F5 still swallowed.
      const busy = serializedOpHint(core);
      if (busy) {
        diag('droppedBusy');
        this._hint(busy);
        return true;
      }
      diag('unsupported');
      if (source !== 'key') this._hint('這個畫面不支援重新整理');
      return false;
    }
    // The mailbox and a mail have no refresh (#252): refused, never sent and
    // never handed to the browser, which would reload the page.
    if (target.kind === 'mail') {
      diag('unsupportedMail');
      this._hint(UNSUPPORTED_REFRESH_HINT, 4000, HINT_ERROR);
      return true;
    }
    // It is refreshed once PTT shows it, through this same path.
    if (target.kind === 'revealed') {
      const self = this;
      // A layer PTT did not follow (#347): PTT is brought to its page, which
      // is then refreshed; nothing is sent when that cannot be done.
      if (core.navigationStack.stalledLayer) {
        diag(core.navigationStack.retryStalled(function() {
          self.refresh(source);
        }) ? 'retrying' : 'retryUnavailable');
        return true;
      }
      diag(core.navigationStack.refreshWhenReady(function() {
        self.refresh(source);
      }) ? 'remembered' : 'dropped');
      return true;
    }
    // The held article's keys wait with a message; its retry is the way out.
    const busy = target.kind !== 'article-retry' && serializedOpHint(core);
    if (busy) {
      diag('droppedBusy');
      this._hint(busy);
      return true;
    }
    const left = this.cooldownLeftMs();
    if (left > 0) {
      diag('droppedCooldown');
      this._hint('請稍候 ' + Math.ceil(left / 1000) + ' 秒再重新整理');
      return true;
    }
    const dispatched = this._dispatch(target);
    diag(dispatched ? 'dispatched' : 'notDispatched');
    if (dispatched) {
      // A refresh replaces a list's content with PTT's current data: the live
      // layer it was shown from is spent (#125). The home dashboard keeps
      // sharing its state with its layer.
      if (target.kind === 'article-list' || target.kind === 'board-list')
        core.navigationStack?.spend('refresh', target.kind === 'board-list' ? 'board' : 'article');
      this._lastAt = this._now();
      this.noteCooldown();
    }
    return true;
  },

  _dispatch: function(target) {
    const core = this._core;
    if (target.kind === 'list-retry') return failedList(core).retry();
    if (target.kind === 'article-retry') return core.articleHold.retry();
    if (target.kind === 'local-page') return shownLocalPage(core).refresh();
    if (target.kind === 'article-read-on') return core.easyReading.readOn();
    if (target.kind === 'article') {
      core.articleComparison?.abandon();
      if (core.aidNavigation && core.aidNavigation.refresh()) return true;
      this._hint('這篇文章無法重新整理');
      return false;
    }
    // 首頁儀表板：面板自己顯示「更新中」與結果（閱讀紀錄 'home-favorites' 在它裡面）。
    if (target.kind === 'home') {
      if (core.homeDashboard && core.homeDashboard.fetchFavorites()) return true;
      this._hint('指令處理中，請稍候再重新整理');
      return false;
    }
    return this._refreshList(target, this._listPlan(target));
  },

  // What refreshing the list `target` runs (list_refresh.js#listRefreshSteps).
  _listPlan: function(target) {
    const core = this._core;
    if (target.kind === 'article-list') return { list: 'article', board: target.board };
    const bs = core.boardListSession;
    return {
      list: 'board',
      strategy: 'inPlace',
      // What 即時熱門看板 shows as once entered again, should PTT refuse to
      // reload it in place (#411).
      variant: classifyBoardListScreen(searchGateFacts(core))?.variant ?? null,
      park: bs?.readingPosition?.()?.cursorNum ?? null,
      facts: () => searchGateFacts(core)
    };
  },

  // A pull on a board list held after its reenter failed (#411): the reenter
  // runs again from where PTT is (BoardListSession#retry).
  _retryReenter: function(plan) {
    return this._refreshList({ kind: 'board-list' }, { ...plan, strategy: 'reenter' }, { noSync: true });
  },

  _refreshList: function(target, plan, opts) {
    const core = this._core;
    const self = this;
    // 閱讀紀錄（決策表 'list-refresh'／'board-list-refresh'）：游標本來就原地
    // （getkeep／ctx->curr），視野也要回到原處，而不是 PTT 的 20 列分頁。
    // An article list keeps the reader's viewport, not PTT's page around the
    // selection (#279): the list session says where PTT's cursor is parked so
    // that the landing holds it, and the bookmark verifies against that row.
    // A board list entered again is parked on the reader's row
    // (list_refresh.js#refreshParkTarget).
    const rr = recordFor(core);
    const ls = target.kind === 'article-list' ? core.listSession : null;
    const list = ls && ls.refreshPosition ? ls.refreshPosition() : null;
    const bm = rr.begin(
      target.kind === 'article-list' ? 'list-refresh' : 'board-list-refresh',
      list ? { list: list, listOwner: ls } : undefined
    );
    const bs = core.boardListSession;
    if (plan.list === 'board') {
      // From the leave on, PTT no longer shows the reader's list: a failure
      // holds it with this retry (BoardListSession#leavingForRefresh).
      plan.onLeave = function() {
        bs?.leavingForRefresh?.({
          parentVariant: HOT_BOARDS_PARENT,
          retry: function() {
            return self._retryReenter(plan);
          }
        });
      };
    }
    const steps = listRefreshSteps(plan, {
      onDone: function(outcome) {
        rr.end(bm, 'done');
        if (outcome === 'reentered') bs?.reentered?.();
        self._hint('已重新整理', 1200);
      },
      onFail: function() {
        rr.end(bm, 'fail');
        self._hint('重新整理失敗', 0, HINT_ERROR);
      }
    });
    // 列表好讀／看板列表接管中走凍結交易、落地即回（resumeOnLanding）：兩條的最後一步
    // 都從 prompt 送出（CompleteBoard／關鍵字 prompt），落點是重畫完的列表。少了它就是
    // 「切原生 → prompt 畫給使用者看 → 空等靜置探針 → 切回」，畫面翻面兩次。
    // The reenter's last step parks the cursor on the list entered again.
    if (
      submitSerializedSteps(core, steps, {
        kind: 'refresh',
        flag: 'refreshInFlight',
        resumeOnLanding: true,
        parkCursor: list ? list.cursorNum : undefined,
        noSync: !!(opts && opts.noSync)
      })
    )
      return true;
    this._hint('指令處理中，請稍候再重新整理');
    return false;
  }
};

export default ScreenRefresh;
