// 斷線重連後回到原處（docs/reading-record.md「斷線重連」）。
//
// 斷線那一刻向閱讀紀錄領一張書籤（使用者眼睛看到的位置），連同「本篇是哪一篇」
// （AID）一起收著；重新連線、登入回到主功能表後，用 AID 跳文同一套機器
// （aid_navigation.startResume）把人帶回去，落地後的列／視野由閱讀紀錄的決策表
// （'reconnect-resume'）交給各畫面擁有者的還原器。
//
// 為什麼要另外記 AID：PTT 的 session（每個板的 getkeep 游標）跟著斷線一起死了，
// 重連後只能重新導航；開文章只准用 AID（編號會因刪文漂移，開錯篇比停在列表糟，
// 見 aid_navigation.js 檔頭），所以書籤裡的列號之外還要知道是哪一篇。斷線當下已經
// 沒有連線可以按 Q 問，只能用免費路徑（網址列／跳文落地記下的那篇）；問不到就退回
// 那篇所在的列表。
//
// 待回目標平常只在記憶體（同 deep link 的 pending）。存檔（localStorage SNAPSHOT_KEY）兩種：
//   - Android APK 被系統回收（docs/android-app.md「renderer 被回收」）：App 切到背景
//     （'pttandroid:stop'）時存，重建的頁面（config.restored）開機接回。
//   - 開站回到上次的地方（docs/reading-record.md「開站回到上次的
//     地方」）：分頁切到背景／關掉（visibilitychange hidden、pagehide）時存，下一次開站接回。
//     手機瀏覽器回收分頁、使用者關掉再開，都像原生 App 一樣回到上次讀的文章或列表。出發前
//     有 3 秒倒數提示：點提示立刻出發，提示出現後的其他輸入都取消；deep link 進來時以 deep
//     link 為準（同一套 superseded）。
//   兩者都要求「存的那一刻已登入、連線中」，否則清掉存檔（登出後關掉不會在下次跳走）；
//   開機讀一次就刪，太舊（SNAPSHOT_MAX_AGE_MS）不接。
//
// 收手條件（未知就不動，寧可停在 PTT 給的位置）：
//   - 自己登出（logout）不算斷線，不回去。
//   - 這條連線從沒登入過（還在登入畫面就斷了）不重記：保留上一份待回目標，連續幾次
//     重連失敗之後登入成功仍回得去。
//   - 登入後使用者先動了（離開主功能表）、或 deep link 也在等登入（使用者剛給的連結
//     比斷線前的位置新）⇒ 作廢。
//   - 好讀關著（兩種接回都是好讀行為，替使用者送鍵）：斷線時不記，重連途中才關也不出發
//     ⇒ 停在 PTT 原生的登入落點（主功能表）。

import { isMainMenuRow } from './aid_navigation';
import { ADDRESS, digestAddress, sameAddress } from './page_address';
import { recordFor } from './reading_record';
import { boardNameFromKey, sameBoard } from './screen_titles';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { isAndroidApp, androidRestored, STOP_EVENT } from './android_bridge';
import { readSearchResultsContext, validateSearchResultsContext } from './search_results_context';
import { resumeSearchResults } from './resume_search_results';
import { serializedOpHint } from './serialized_op_gate';
import { captureSearchResultAnchor, validateSearchResultAnchor } from './search_result_anchor';

// 開站接回時，登入回到主功能表後先倒數這麼久才出發。The toast's progress bar
// empties over the same duration (main.css reads it from --resume-countdown).
export const OPEN_RESUME_DELAY_MS = 3000;
export const RESUME_TOAST_ID = 'resumeLastPlace';

export const SNAPSHOT_KEY = 'pttchrome.rendererResume.v1';
export const CHECKPOINT_DELAY_MS = 500;
const DEBUG_TRACE_KEY = 'pttchrome.recoveryDebug.v1';
// The recovery hold (#188): with easy reading on, the recovery keeps the page
// shown while it drives PTT, as app-driven navigation does (#157). Each phase
// has its own budget, after which the screen PTT shows is drawn anyway:
//   arrival:    the first main-menu frame of the login until its settle decides;
//   driving:    the run (startResume and any search reconstruction after it);
//   presenting: the run ended on an article list, until easy reading presents it.
export const RECOVERY_ARRIVAL_HOLD_MS = 1000;
export const RECOVERY_DRIVE_HOLD_MS = 30000;
export const RECOVERY_PRESENT_HOLD_MS = 2000;
// 回收後多久內回來還接得回去。再久的位置使用者多半不記得了，跳過去反而突兀。
export const SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

function takeDebugTrace() {
  try {
    const raw = window.localStorage.getItem(DEBUG_TRACE_KEY);
    window.localStorage.removeItem(DEBUG_TRACE_KEY);
    if (!raw || raw.length > 16384) return null;
    const trace = JSON.parse(raw);
    if (!Array.isArray(trace.events) || trace.events.length > 24 ||
        !Number.isFinite(trace.at) || Date.now() - trace.at < 0 ||
        Date.now() - trace.at > SNAPSHOT_MAX_AGE_MS) return null;
    // Reapply the field whitelist when reading persisted diagnostic data.
    return trace.events.map(event => diagnosticEvent(event.event, event, event.at));
  } catch (e) {
    return null;
  }
}

function diagnosticEvent(name, info, at = Date.now()) {
  const { kind, mode, reason, fromOpen, storage } = info || {};
  return { at, event: name, kind, mode, reason, fromOpen, storage };
}

function readSnapshot() {
  try {
    const raw = window.localStorage.getItem(SNAPSHOT_KEY);
    window.localStorage.removeItem(SNAPSHOT_KEY);
    if (!raw) return { snapshot: null, status: 'missing' };
    try {
      return { snapshot: JSON.parse(raw), status: 'read' };
    } catch (e) {
      return { snapshot: null, status: 'invalid-json' };
    }
  } catch (e) {
    return { snapshot: null, status: 'storage-error' };
  }
}

// 存檔 → 待回目標。純函式：太舊、形狀不對都回 null。
export function planFromSnapshot(snap, now) {
  if (!snap || typeof snap !== 'object' || typeof snap.at !== 'number') return null;
  if (!(now - snap.at >= 0 && now - snap.at <= SNAPSHOT_MAX_AGE_MS)) return null;
  const plan = snap.plan;
  if (!plan || typeof plan.board !== 'string' || !plan.board) return null;
  if (plan.kind === 'digest') return digestPlanFrom(plan);
  if (plan.kind !== 'article' && plan.kind !== 'list') return null;
  if (plan.kind === 'article' && !plan.aid) return null;
  if (plan.search && (plan.kind !== 'list' || !validateSearchResultsContext(plan.search, plan.board))) return null;
  return plan.searchPosition
    ? { ...plan, searchPosition: plan.search ? validateSearchResultAnchor(plan.searchPosition) : null }
    : plan;
}

// Both resumes are easy-reading behaviours: they send keys on the reader's behalf.
function enabled() {
  return easyReadingOn(readValuesWithDefault());
}

// 開機要不要接回存檔。純函式：好讀關著 ⇒ null；APK 回收重建 ⇒ 'restored'（照舊直接
// 出發）；其餘（一般開站、APK 正常開啟）⇒ 'open'（倒數、可取消）。
export function bootResumeMode(restored, prefs) {
  if (!easyReadingOn(prefs)) return null;
  return restored ? 'restored' : 'open';
}

export function isResumeToastTarget(el) {
  return !!(el && el.closest && el.closest('#' + RESUME_TOAST_ID));
}

// 書籤＋本篇身分 → 重連後要去哪。純函式。
//   { kind:'article', board, aid, bookmark } ：回到那篇文章（列由書籤還原）
//   { kind:'list', board, anchor, bookmark } ：回到那個板的文章列表；anchor ＝
//                                              最後從這份列表開的那篇的文章代碼
//                                              （列表的 page address，#353；搜尋結果
//                                              ／文摘不帶）
//   null                                       ：沒有可回的地方（主功能表、看板列表、
//                                              站內信…）. A gem page resumes by its
//                                              digest address instead (readingPlan).
// post：{ board, aid } | null（the article's page address, page_route.addressOf）。
// listAddress: the list's page address in the stack (page_address.js), whose
// anchor puts PTT's selection back on that article, or null.
// 文章沒有 AID 時退回那篇所在的列表，但只在列表的板就是文章的板時（身後的列表
// 可能是跳文之前的另一個板）。
export function resumePlanFrom(bm, post, searchContext, searchPosition, listAddress = null) {
  if (!bm) return null;
  const art = bm.article;
  if (art && post && post.aid && post.board)
    return { kind: 'article', board: post.board, aid: post.aid, bookmark: bm };
  const list = bm.list;
  const board = list ? boardNameFromKey(list.board) : null;
  if (!board) return null;
  if (art && !(art.board && String(art.board).toLowerCase() === board.toLowerCase())) return null;
  // A tracked query also proves the result space on legacy captions, whose
  // generic footer cannot distinguish search results from ordinary lists.
  const search = !art && validateSearchResultsContext(searchContext, board);
  const plain = list.mode === 'plain' && !search;
  const plan = {
    kind: 'list',
    board: board,
    anchor: plain && listAddress?.kind === ADDRESS.ARTICLE_LIST && sameBoard(listAddress.board, board)
      ? listAddress.anchor || null : null,
    // 搜尋結果／文摘：回到的是完整列表（另一個編號空間），不還原視野。
    bookmark: plain ? bm : Object.assign({}, bm, { list: null })
  };
  // A known query can be reconstructed; its old result numbers cannot.
  if (search) {
    plan.search = search;
    const position = validateSearchResultAnchor(searchPosition);
    if (searchPosition !== undefined) plan.searchPosition = position;
  }
  return plan;
}

// A gem page (#325) resumes by the digest address the stack recorded for it:
// PTT's screen cannot tell which digest item or directory it is, and an item
// copied from an article carries that article's URL line, which is not the
// page read. A directory's row numbers are not kept (the route finds its rows
// by title), so its list position is not restored; an item's reading line is.
//   { kind: 'digest', board, address, bookmark }
function digestPlan(address, bookmark) {
  return {
    kind: 'digest',
    board: address.board,
    address,
    bookmark: Object.assign({}, bookmark, { list: null })
  };
}

// A stored digest plan, rebuilt from its parts so a malformed one is refused.
function digestPlanFrom(plan) {
  const a = plan.address;
  if (!a || a.kind !== ADDRESS.DIGEST || !Array.isArray(a.path)) return null;
  const address = digestAddress(a.board, a.path, a.item ?? null, a.hints || {});
  if (!address || !sameBoard(address.board, plan.board)) return null;
  return { ...plan, address };
}

// The article being read is the page address PTT has verifiably presented
// (page_route.addressOf: its URL line or the last verified landing).
function readingPlan(core, buf, bookmark) {
  const current = core.navigationStack?.currentAddress?.();
  if (current?.kind === ADDRESS.DIGEST) return digestPlan(current, bookmark);
  const address = bookmark.article ? core.pageRoute?.addressOf() : null;
  const post = address && address.kind === ADDRESS.ARTICLE ? { board: address.board, aid: address.aid } : null;
  const search = readSearchResultsContext(core);
  const position = search && !bookmark.article ? captureSearchResultAnchor(buf, bookmark.list) : null;
  const listAddress = bookmark.article ? null : core.navigationStack?.currentAddress?.();
  return resumePlanFrom(bookmark, post, search, position, listAddress);
}

function sameReadingPlace(a, b) {
  if (a?.kind === 'digest' || b?.kind === 'digest') return !!(a && b && sameAddress(a.address, b.address));
  return !!(a && b && a.kind === b.kind && a.board.toLowerCase() === b.board.toLowerCase() &&
    a.aid === b.aid && JSON.stringify(a.search || null) === JSON.stringify(b.search || null));
}

const readingGeometry = (core, view) => ({ mobile: !!core.mobile, chh: view?.chh, cards: !!view?.listCards });
const sameGeometry = (a, b) => a.mobile === b.mobile && a.chh === b.chh && a.cards === b.cards;

export function ReconnectResume(core, view, termBuf) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  // resumePlanFrom 的輸出 | null。
  this._pending = null;
  // Keep startup decisions available when recording begins after login. This
  // bounded, in-memory history contains no article text or navigation targets.
  this._diagnostics = [];
  this._bootDiagnostic = null;
  this._previousRecording = typeof window !== 'undefined' ? takeDebugTrace() : null;
  // 這條連線看過主功能表了嗎（＝登入完成）。capture() 時清掉。
  this._loggedIn = false;
  // The page shown stayed over the last disconnect, with its stack (#348).
  this._kept = false;
  this._checkpointTimer = null;
  this._lastVisibleSnapshot = null;
  // The recovery hold (term_view._navigationHeld): its phase while on, or null.
  this.holding = false;
  this._holdPhase = null;
  this._holdTimer = null;
  if (termBuf && termBuf.addEventListener) {
    termBuf.addEventListener('screenSettled', this._onSettled.bind(this));
    // 'change' comes before the view draws the frame (term_buf.notify).
    termBuf.addEventListener('change', this._onFrame.bind(this));
  }
  // 倒數中的出發（開站接回）：{ timer, plan, unwatch } | null（unwatch 移除輸入監聽）。
  this._countdown = null;
  if (typeof window !== 'undefined' && window.localStorage) {
    // 開機讀一次就刪：APK 回收重建或開站接回（各自的開關）才用，否則丟掉。
    const saved = readSnapshot();
    const snap = saved.snapshot;
    const mode = bootResumeMode(isAndroidApp() && androidRestored(), readValuesWithDefault());
    const plan = planFromSnapshot(snap, Date.now());
    this._bootDiagnostic = {
      storage: saved.status,
      mode: mode,
      validPlan: !!plan,
      kind: plan ? plan.kind : null,
      ageMs: typeof snap?.at === 'number' ? Date.now() - snap.at : null
    };
    if (mode) {
      this._pending = plan && mode === 'open' ? Object.assign({}, plan, { fromOpen: true }) : plan;
      this._diag('restoreSnapshot', { mode: mode, kind: this._pending ? this._pending.kind : null });
    }
    // The search trail stored beside the snapshot follows only this plan.
    this._core?.articleShortcutSearch?.restoreForRecovery(this._pending);
    const save = () => this.saveSnapshot({ lifecycle: true });
    if (typeof window.addEventListener === 'function') {
      if (isAndroidApp()) window.addEventListener(STOP_EVENT, save);
      // 分頁切到背景／關掉：手機瀏覽器回收分頁之前一定先經過 hidden。
      window.addEventListener('pagehide', save);
      // Capture before the browser can replace mobile geometry during unload.
      // Canceling its confirmation leaves normal foreground checkpoints active.
      window.addEventListener('beforeunload', () => this.saveSnapshot({ lifecycle: !!document.hidden }));
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function')
    {
      document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'hidden') save();
      });
      document.addEventListener('scroll', event => {
        const target = event.target;
        if (target === view.mainDisplay || target?.classList?.contains('listBodyView'))
          this._scheduleCheckpoint();
      }, { capture: true, passive: true });
    }
  }
}

ReconnectResume.prototype = {
  _diag: function(name, info) {
    this._diagnostics.push(diagnosticEvent(name, info));
    if (this._diagnostics.length > 24) this._diagnostics.shift();
    const rec = this._core && this._core.debugRecorder;
    if (rec && rec.log) rec.log('reconnectResume.' + name, info);
    // Only an explicitly started recording leaves a small trace across page
    // destruction. Never persist wire data, bookmarks, or navigation targets.
    if (rec?.isRecording) {
      try {
        window.localStorage.setItem(DEBUG_TRACE_KEY, JSON.stringify({ at: Date.now(), events: this._diagnostics }));
      } catch (e) {
        // Diagnostics must not interfere with recovery when storage is blocked.
      }
    }
  },

  recordingStarted: function() {
    this._diag('recordingStarted', {});
  },

  diagnostics: function() {
    const prefs = readValuesWithDefault();
    return {
      boot: this._bootDiagnostic && { ...this._bootDiagnostic },
      recent: this._diagnostics.map(event => ({ ...event })),
      previousRecording: this._previousRecording?.map(event => ({ ...event })) || null,
      loggedIn: this._loggedIn,
      connectState: this._core.connectState,
      pendingKind: this._pending?.kind || this._countdown?.plan.kind || null,
      countingDown: !!this._countdown,
      easyReading: easyReadingOn(prefs)
    };
  },

  _cancelCheckpoint: function() {
    if (this._checkpointTimer !== null) clearTimeout(this._checkpointTimer);
    this._checkpointTimer = null;
  },

  _scheduleCheckpoint: function() {
    if (this._checkpointTimer !== null || !this._loggedIn || this._core.connectState !== 1 ||
        (typeof document !== 'undefined' && document.hidden) ||
        !enabled()) return;
    // A trailing throttle has a bounded delay even during continuous scrolling.
    // Re-read the location when it fires; never persist an event-time bookmark.
    const geometry = readingGeometry(this._core, this._view);
    this._checkpointTimer = setTimeout(() => {
      this._checkpointTimer = null;
      const core = this._core;
      if (!this._loggedIn || core.connectState !== 1 || this.hasPending() ||
          (typeof document !== 'undefined' && document.hidden) ||
          serializedOpHint(core) || core.commandQueue?.idle === false ||
          core.easyReading?._functionMode || core.listSession?.state === 'opening' ||
          core.listSession?._holdReason === 'external') return;
      if (!sameGeometry(geometry, readingGeometry(core, this._view))) {
        this._scheduleCheckpoint();
        return;
      }
      const buf = this._termBuf;
      const list = core.listSession;
      // pageState 3 is the terminal's recognized article-status frame. Native
      // list records already require a clean-list fingerprint from their owner.
      const reading = buf.pageState === 3 || list?.state === 'active' ||
        (list?.state === 'idle' && list.readingPosition?.()?.native);
      if (reading || this._atMainMenu() || core.boardListSession?.state === 'active')
        this.saveSnapshot();
    }, CHECKPOINT_DELAY_MS);
  },

  // App.onClose：**要在任何畫面擁有者被 disable／reset 之前**呼叫（列表 session 的
  // disable 會丟掉看板身分，aidNavigation.reset 會清掉跳文落地的那篇）。
  // loggedOut：這次斷線是使用者自己登出。
  capture: function(loggedOut) {
    this._cancelCheckpoint();
    this._release('disconnect');
    // 倒數中斷線：那份計畫作廢（重連後照斷線這一刻的位置重新算）。
    this._endCountdown();
    const wasLoggedIn = this._loggedIn;
    this._loggedIn = false;
    if (loggedOut) {
      try {
        window.localStorage.removeItem(SNAPSHOT_KEY);
      } catch (e) {
        // A blocked storage backend must not interfere with logout.
      }
      this.discard('logout');
      return;
    }
    // The page shown and its stack stay over the disconnect (#348): the stack
    // brings PTT back behind them once logged in again, so there is no plan.
    if (this._core?.navigationStack?.keptOffline?.()) {
      this._kept = true;
      this._pending = null;
      this._core.articleShortcutSearch?.suspendForRecovery(null);
      this._diag('capture', { kind: 'kept' });
      return;
    }
    // 還沒登入就斷了：畫面是登入流程，沒有閱讀位置；保留上一份。
    if (!wasLoggedIn) {
      this._diag('captureSkipped', { reason: 'not-logged-in' });
      return;
    }
    if (!enabled()) {
      this._core?.articleShortcutSearch?.suspendForRecovery(null);
      this.discard('disabled');
      return;
    }
    const core = this._core;
    const bm = recordFor(core).begin('reconnect-resume', { view: this._view, buf: this._termBuf });
    this._pending = readingPlan(core, this._termBuf, bm);
    this._core?.articleShortcutSearch?.suspendForRecovery(this._pending);
    this._diag('capture', this._pending
      ? { kind: this._pending.kind, board: this._pending.board, aid: this._pending.aid || null, anchor: this._pending.anchor || null }
      : { kind: null });
  },

  // APK 切到背景：把「現在斷線的話要回哪」存起來（不動 _pending、不算斷線）。
  // 沒登入、關掉了、沒有可回的地方 ⇒ 清掉存檔。
  saveSnapshot: function(options = {}) {
    let plan = null;
    const want = enabled();
    if (this._loggedIn && want && this._core && this._core.connectState === 1) {
      const core = this._core;
      const bm = recordFor(core).begin('reconnect-resume', { view: this._view, buf: this._termBuf });
      plan = readingPlan(core, this._termBuf, bm);
    }
    const geometry = readingGeometry(this._core, this._view);
    const previous = this._lastVisibleSnapshot;
    if (options.lifecycle && previous && sameReadingPlace(plan, previous.plan) &&
        !sameGeometry(geometry, previous.geometry))
      plan = previous.plan;
    if (!options.lifecycle) this._lastVisibleSnapshot = { plan, geometry };
    this._core?.articleShortcutSearch?.persistForRecovery(plan);
    let storage = plan ? 'written' : 'removed';
    try {
      if (plan) {
        // 書籤裡的畫面擁有者是物件參照，存不下也用不到（還原走 core 上的現役擁有者）。
        const bookmark = Object.assign({}, plan.bookmark, { listOwner: null, boardListOwner: null });
        window.localStorage.setItem(
          SNAPSHOT_KEY,
          JSON.stringify({ at: Date.now(), plan: Object.assign({}, plan, { bookmark: bookmark }) })
        );
      } else {
        window.localStorage.removeItem(SNAPSHOT_KEY);
      }
    } catch (e) {
      storage = 'storage-error';
      // 存不下（被擋／滿了）：回收後就回不去，跟以前一樣。
    }
    const reason = plan ? null : !want ? 'disabled' : !this._loggedIn ? 'not-logged-in' :
      this._core?.connectState !== 1 ? 'disconnected' : 'no-plan';
    this._diag('saveSnapshot', { kind: plan ? plan.kind : null, storage: storage, reason: reason });
  },

  discard: function(reason) {
    const hadPending = !!(this._pending || this._countdown);
    if (hadPending) this._core?.articleShortcutSearch?.abandonRecovery(reason);
    this._endCountdown();
    if (!hadPending) return;
    this._diag('discard', { reason: reason });
    this._pending = null;
    this._release(reason);
  },

  hasPending: function() {
    return !!(this._pending || this._countdown);
  },

  countingDown: function() {
    return !!this._countdown;
  },

  // A reconnect or reclaim waits for its main menu, where its countdown
  // starts. The login screens painted since the disconnect have replaced the
  // reader's page, so home covers that menu from its first frame
  // (home_dashboard._onFrame).
  awaitsReconnectMenu: function() {
    return !!(this._pending && !this._pending.fromOpen && !this.inTransit());
  },

  // The recovery is passing through screens: it is driving PTT, or presenting
  // the list it stopped on. The main menu its countdown runs on is not passed
  // through: home shows there, live, whichever kind of return it is.
  inTransit: function() {
    return this.holding && this._holdPhase !== 'arrival';
  },

  _hold: function(phase, ms) {
    clearTimeout(this._holdTimer);
    this.holding = true;
    this._holdPhase = phase;
    this._holdTimer = setTimeout(() => this._release('timeout'), ms);
  },

  // The screen PTT shows now is drawn (term_view.navigationEnded) and the home
  // dashboard judges it again, as it would after the reader's own navigation.
  _release: function(reason) {
    clearTimeout(this._holdTimer);
    this._holdTimer = null;
    if (!this.holding) return;
    const phase = this._holdPhase;
    this.holding = false;
    this._holdPhase = null;
    this._diag('release', { mode: phase, reason: reason });
    this._core?.homeDashboard?.recheck?.();
    this._view?.navigationEnded?.();
  },

  // The run ended. An article landing is easy reading's already; an article
  // list (or board list) returning from the run's external hold is presented
  // by its owner shortly after (pagePresented).
  _runEnded: function() {
    if (this._holdPhase !== 'driving') return;
    if (this._awaitingPresentation()) this._hold('presenting', RECOVERY_PRESENT_HOLD_MS);
    else this._release('ended');
  },

  _awaitingPresentation: function() {
    const core = this._core;
    return !!(core.listSession?.returningFromExternal?.() || core.boardListSession?.returningFromExternal?.());
  },

  // An easy-reading list or board list presented a page.
  pagePresented: function() {
    if (this._holdPhase === 'presenting') this._release('presented');
  },

  // A frame arrives: the main menu a waiting plan leaves from is held from its
  // first frame until the settle decides. A countdown is not held (the home
  // dashboard shows it, live); its run is (_dispatch).
  _onFrame: function() {
    // PTT's login screens are stacked over the kept page until its main menu
    // (#348), from its first frame.
    if (this._kept && this._core.connectState === 1 && this._atMainMenu()) this._core.navigationStack?.loginEnded?.();
    if (this.holding || !this._pending || this._pending.fromOpen || this._core.connectState !== 1) return;
    if (!this._atMainMenu() || !enabled()) return;
    this._hold('arrival', RECOVERY_ARRIVAL_HOLD_MS);
  },

  // 回到原處前的倒數 (#314, #315; 開站接回、APK 回收、斷線重連): the toast names the place, and its bar empties over
  // OPEN_RESUME_DELAY_MS. Tapping the toast sets off at once; any other input
  // of the reader's while it shows cancels (_watchInput). Either way the
  // dispatch-time checks decide once more whether to set off.
  _startCountdown: function(plan) {
    const timer = setTimeout(() => {
      if (this._countdown && this._countdown.timer === timer) this._setOffNow();
    }, OPEN_RESUME_DELAY_MS);
    this._countdown = { timer: timer, plan: plan, unwatch: null };
    this._showToast(plan);
    this._countdown.unwatch = this._watchInput();
    this._diag('countdown', { kind: plan.kind, board: plan.board });
  },

  // The countdown ends however it ends: its timer, toast and input listeners go.
  _endCountdown: function() {
    const countdown = this._countdown;
    if (!countdown) return null;
    this._countdown = null;
    clearTimeout(countdown.timer);
    if (countdown.unwatch) countdown.unwatch();
    this._hideToast();
    return countdown.plan;
  },

  // The bar emptied, or the reader tapped the toast.
  _setOffNow: function() {
    const plan = this._endCountdown();
    if (plan) this._dispatch(plan);
  },

  // 提示出現後讀者的其他輸入 ＝ 讀者要留在首頁：一個鍵都不送，這份計畫作廢。Observed from
  // the toast's appearance until the countdown ends (the returned function), so
  // input during the login screens never counts. Capture listeners on window
  // see each input before any page handler can stop it; none of them prevents
  // or stops the input, so the reader's action goes on. A press or touch on the
  // toast is its tap, not an outside input.
  _watchInput: function() {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return null;
    const outside = event => {
      if (!isResumeToastTarget(event.target)) this.cancel();
    };
    const any = () => this.cancel();
    const homeScroll = event => {
      const home = this._core.homeDashboard?.rootElement?.();
      if (home && event.target instanceof Node && home.contains(event.target)) this.cancel();
    };
    const listeners = [
      ['pointerdown', outside],
      ['touchstart', outside],
      ['wheel', any],
      ['keydown', any],
      // scroll does not bubble: only a capture listener sees home's scroller.
      ['scroll', homeScroll]
    ];
    const options = { capture: true, passive: true };
    for (const [type, fn] of listeners) window.addEventListener(type, fn, options);
    return () => {
      for (const [type, fn] of listeners) window.removeEventListener(type, fn, options);
    };
  },

  // 讀者不要回去（提示出現後的其他輸入）：停在首頁，這次不回去，也不再提示。
  cancel: function() {
    if (!this._countdown && !this._pending) return;
    this._core?.articleShortcutSearch?.abandonRecovery('cancel');
    this._diag('cancel', {});
    this._endCountdown();
    this._pending = null;
    this._release('cancel');
  },

  _showToast: function(plan) {
    if (typeof document === 'undefined') return;
    let el = document.getElementById(RESUME_TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = RESUME_TOAST_ID;
      el.setAttribute('role', 'status');
      const text = document.createElement('span');
      text.className = 'resumeLastPlaceText';
      const bar = document.createElement('span');
      bar.className = 'resumeLastPlaceProgress';
      bar.setAttribute('aria-hidden', 'true');
      // App 的滑鼠入口在 window：不搶 #t 焦點、不外傳成點終端機（App._onUploadLayer 也認它）。
      el.addEventListener('mousedown', function(e) {
        e.preventDefault();
        e.stopPropagation();
      });
      el.addEventListener('mouseup', function(e) {
        e.stopPropagation();
      });
      el.appendChild(text);
      el.appendChild(bar);
      document.body.appendChild(el);
    }
    // The toast outlives one countdown: its tap belongs to the countdown it shows.
    el.onclick = e => {
      e.stopPropagation();
      if (this._countdown && this._countdown.plan === plan) this._setOffNow();
    };
    el.style.setProperty('--resume-countdown', OPEN_RESUME_DELAY_MS + 'ms');
    el.querySelector('.resumeLastPlaceText').textContent =
      (plan.fromOpen ? '即將回到上次的地方：' : '即將回到斷線前的位置：') + plan.board +
      (plan.kind === 'article' ? ' 的文章' : plan.kind === 'digest' ? ' 看板的精華區' : ' 看板');
    // Shown again, the bar restarts full (display none ends its animation).
    el.hidden = false;
  },

  _hideToast: function() {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(RESUME_TOAST_ID);
    if (el) el.hidden = true;
  },

  _dispatch: function(plan) {
    const core = this._core;
    const nav = core.aidNavigation;
    const dl = core.deepLinkController;
    // An operation on the wire (one the reader started from home during the
    // countdown) supersedes it as well: its keys and ours must not interleave.
    if (core.connectState !== 1 || !this._atMainMenu() || !nav || nav.active || (dl && dl.hasPending && dl.hasPending()) ||
        serializedOpHint(core) || core.commandQueue?.idle === false) {
      this._diag('discard', { reason: 'superseded' });
      this._core?.articleShortcutSearch?.abandonRecovery('superseded');
      this._release('superseded');
      return;
    }
    // 同 deep_link_controller._dispatch：AutoLogin 的「請按任意鍵 ⇒ 送空白」會踩到
    // 進板畫面，打亂序列正在等的那一幀。
    if (core.autoLogin && core.autoLogin.stop) core.autoLogin.stop();
    this._diag('dispatch', { kind: plan.kind, board: plan.board, fromOpen: !!plan.fromOpen });
    const self = this;
    if (enabled()) {
      this._hold('driving', RECOVERY_DRIVE_HOLD_MS);
    }
    const started = nav.startResume(plan, function(result) {
      const ended = outcome => {
        const notice = self._core?.articleShortcutSearch?.recoveryEnded(plan, outcome);
        self._runEnded();
        return notice;
      };
      if (result?.ok && plan.search) resumeSearchResults(core, plan.search, ended, plan.searchPosition);
      else ended(result);
    });
    if (!started) {
      this._core?.articleShortcutSearch?.abandonRecovery('superseded');
      this._release('superseded');
    }
  },

  _atMainMenu: function() {
    const buf = this._termBuf;
    if (!buf || !buf.getRowText) return false;
    return isMainMenuRow(buf.getRowText(0, 0, buf.cols));
  },

  // Every settle ends the arrival hold unless it set the run off (_dispatch).
  _onSettled: function() {
    // A login screen shows once PTT has drawn it: the screen settles only on
    // what PTT wrote, while a repaint on the new connection still shows the
    // kept page's own screen (#348).
    if (this._kept && this._core.connectState === 1 && !this._atMainMenu()) this._core.navigationStack?.loginShown?.();
    try {
      this._judgeSettled();
    } finally {
      if (this._holdPhase === 'arrival') this._release('settled');
    }
  },

  _judgeSettled: function() {
    // The run left its list hold and the list is not taking the landing over.
    if (this._holdPhase === 'presenting' && !this._awaitingPresentation()) this._release('ended');
    if (this._core.articleResize?.active || this._core.listResize?.active) return;
    this._scheduleCheckpoint();
    if (!this._atMainMenu()) {
      // 登入後不在主功能表 ＝使用者自己走開了（我們只在主功能表出發）。
      if (this._loggedIn) this.discard('moved');
      return;
    }
    this._loggedIn = true;
    const core = this._core;
    // Logged in again under the kept page (#348): PTT is brought behind it.
    if (this._kept) {
      this._kept = false;
      if (core.connectState !== 1 || !core.navigationStack?.keptOffline?.()) return;
      if (core.autoLogin && core.autoLogin.stop) core.autoLogin.stop();
      this._diag('reconnectedKept', {});
      // The route that brings PTT to the kept page starts inside this call:
      // it is the reconnect's own (aidNavigation.reconnectRoute).
      core.aidNavigation?.reconnectRoute?.(true);
      try {
        core.navigationStack?.reconnected?.();
      } finally {
        core.aidNavigation?.reconnectRoute?.(false);
      }
      return;
    }
    if (!this._pending) return;
    if (core.connectState !== 1) return;
    if (!enabled()) {
      this.discard('disabled');
      return;
    }
    // deep link 先登記了（同一次 settle 它會先跳，已在跑也一樣）：使用者剛給的連結
    // 比斷線前的位置新。
    const dl = core.deepLinkController;
    const nav = core.aidNavigation;
    if ((dl && dl.hasPending && dl.hasPending()) || !nav || nav.active) {
      this.discard('superseded');
      return;
    }
    const plan = this._pending;
    this._pending = null;
    // Every return (reopening, reclaim, reconnect) counts down first: the
    // reader may not want to go back (#314, #315).
    if (core.autoLogin && core.autoLogin.stop) core.autoLogin.stop();
    this._startCountdown(plan);
  }
};

export default ReconnectResume;
