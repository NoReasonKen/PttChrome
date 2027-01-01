// 瀏覽器「返回」→ PTT 的左方向鍵（退出文章／回上一層）。
//
// **一種攔法涵蓋所有返回來源**：觸控板左滑手勢、滑鼠側鍵（button 3/4）、
// `Alt+←`／`⌘[`、工具列上一頁、長按上一頁的下拉選單。
//
// 為什麼是 history sentinel 而不是攔事件：
//  * 側鍵在 Chromium／Firefox 多數平台是**在事件送到頁面之前**就導航，
//    `preventDefault` 不可靠（w3c/pointerevents#191 至今未標準化）；
//  * 觸控板手勢**沒有辦法模擬**——`WheelEvent` 不含 macOS `NSEvent` 的 phase／
//    momentumPhase，頁面分不出「手指還在」「放開了」「這是慣性尾巴」⇒「放手才
//    退出」原理上做不到，而原生的返回箭頭是瀏覽器 chrome 畫的、頁面畫不出來。
//    ⇒ 讓瀏覽器自己跑手勢（CSS 不擋 overscroll，見 main.css），我們只在導航
//    真的發生時接住它。詳見 docs/mouse.md「手勢與瀏覽器返回」。
//
// window 是注入的（比照 deep_link_entry.js），unit 給假的即可。
//
// 五個坑，改這支之前先讀：
//  1. **順序**：必須排在 installDeepLink() 的 consume()（history.replaceState 清掉
//     hash）之後。否則 sentinel 會把「還帶著 #Board/AID」的網址留在 stack 裡，
//     使用者按 back 回到那個 URL → hashchange → 又跳一次文。
//  2. **user activation**：Chrome 的 History Manipulation Intervention 會把「該
//     document 從未取得 user activation 時 pushState 出來的 entry」在 back 時直接
//     跳過且不發 popstate ⇒ 使用者直接離站。所以第一層 sentinel 等第一次
//     pointerdown/keydown 才疊。
//  3. **sentinel 補回來只能用 traversal，不可以 pushState**（最重要）：**觸控板
//     返回手勢本身不是 user activation**（只有 click／pointerdown／keydown 等才
//     是）⇒ 在 popstate handler 裡 pushState 出來的那一層同樣會被 intervention
//     標成可跳過 ⇒ **下一次手勢變成完全的 no-op**（沒導航、沒 popstate、也沒
//     離站），實機症狀是「滑一次就失效，要點一下畫面才能再滑一次」。改用
//     history.forward() 走回既有的 entry：traversal 不建立 entry，不受 intervention
//     影響，可以無限次重複。stack 全程維持 [E0, S1]，我們平常站在 S1。
//  4. **sentinel 要帶唯一 id**：popstate 時只有 `state.pttchromeBackGuard === myId`
//     才算「落回自己站著的那一層」。用布林的話，退到 stack 裡**舊的**殘骸
//     sentinel（deep link 的 replaceState／使用者手動操作都可能留下）會被誤判成
//     「沒有往外退」而靜默失效。
//     id 也必須**跨 document 唯一**（#19）：瀏覽器的 history entry 會活過重新整理，
//     而 `seq` 每次 install 都從頭數 ⇒ 重新整理後新疊的 sentinel 會和上一個
//     document 留下的 entry 同 id ⇒ 第一次 back 被誤判成「落回自己站著的那一層」
//     而被吃掉。所以每個 document 從隨機起點開始數。
//  5. **離站逃生門＝什麼都不做**：放行時停在 E0（不補 sentinel），下一次 back
//     自然離站。**不是** history.go(-1)——開新分頁直接進站時 E0 前面根本沒有
//     entry，go(-1) 是靜默無效。
//     觸發條件是「我們用不到的 back」（navKeyAllowed 擋下）連兩次；**送得出去的
//     back 會重置計數**，否則「文章→列表→看板列表」連退兩層很容易落在同一個
//     時窗內而把使用者丟出站。
import { beginSelfNavigation } from './self_navigation';

export const DOUBLE_BACK_MS = 800;
// forward() 之後多久檢查有沒有真的回到 sentinel（沒有就補一層，否則下一次
// back 直接離站）。
export const RESTORE_CHECK_MS = 120;
export const ESCAPE_HINT = '再按一次「上一頁」可離開本站';

export function installHistoryBackGuard(app, win, opts) {
  const w = win || window;
  const o = opts || {};
  const now = o.now || (() => Date.now());
  const later = o.setTimeout
    || (typeof w.setTimeout === 'function' ? w.setTimeout.bind(w) : setTimeout);

  // Entries outlive a reload, so ids must differ between documents (#19).
  let seq = typeof o.idBase === 'number' ? o.idBase : Math.floor(Math.random() * 0x40000000);
  let myId = 0;
  let armed = false;
  let restoring = false;
  let passThrough = false;
  // 只累計「我們用不到的 back」（見坑 5）。
  let lastBlockedAt = 0;
  let activated = false;
  // The popstate to come is a link's, not a Back's. Never set without the
  // Navigation API, where every popstate counts as a Back.
  let link = false;
  let viewerOpen = false;
  let viewerSentinel = false;
  let retiringViewerSentinel = null;

  // pref 是動態的（設定頁隨時可改）⇒ 每次都重問，不快取。關閉時不疊 sentinel：
  // 疊了卻不攔的話，使用者要按兩次上一頁才離得開，比不裝更糟。
  const gateOn = () => !!(app.mouseGates && app.mouseGates().backNav);

  function pushSentinel() {
    if (!w.history || !w.history.pushState) return false;
    const st = { pttchromeBackGuard: ++seq };
    try {
      w.history.pushState(st, '');
      myId = st.pttchromeBackGuard;
      return true;
    } catch (e) {
      // file:// 之類會 throw —— 沒有 sentinel 就退回瀏覽器原本的行為，不是錯誤。
      return false;
    }
  }

  // sentinel 被消耗掉之後補回來。**用 traversal 走回既有的那一層**（坑 3）。
  function restoreSentinel() {
    const canFwd = w.navigation ? !!w.navigation.canGoForward : true;
    if (!canFwd || !w.history || typeof w.history.forward !== 'function') {
      armed = pushSentinel();
      return;
    }
    restoring = true;
    armed = true;
    // **這一段 traversal 是我們自己造成的**：sentinel 那一格的網址被
    // 「網址列跟著現在在讀哪一篇走」改成過 `#Board/AID`（replaceState 改的正是
    // 我們站著的那一層），走回去會讓 fragment 變動 ⇒ 派發 hashchange ⇒
    // deep_link_entry 會把它當成「使用者又貼了一條連結」而把畫面拉回那篇文章。
    // 見 self_navigation.js。
    const endSelfNav = beginSelfNavigation();
    try {
      w.history.forward();
    } catch (e) {
      endSelfNav();
      restoring = false;
      armed = pushSentinel();
      return;
    }
    // 保險：forward 沒把我們帶回 sentinel（stack 被別人動過）就補一層，否則
    // 下一次 back 直接離站。順便關掉上面的靜音窗口。
    later(() => {
      const st = w.history && w.history.state;
      if (st && st.pttchromeBackGuard) {
        myId = st.pttchromeBackGuard;
        // Landed, but its hashchange is a task of its own that a busy device can
        // still have queued behind this check (#112): keep the window open for
        // one more window from now.
        later(endSelfNav, RESTORE_CHECK_MS);
        return;
      }
      endSelfNav();
      restoring = false;
      armed = pushSentinel();
    }, RESTORE_CHECK_MS);
  }

  // 返回手勢「有時失效」這類只在實機重現的問題：錄製檔每筆已有 pageState 快照，
  // 這裡補「被哪一道擋下」，配 yarn debug:screens 看當下畫面即可定案。
  function logBack(sent) {
    const rec = app.debugRecorder;
    if (!rec || typeof rec.log !== 'function') return;
    if (sent) {
      rec.log('backGuard.sent');
      return;
    }
    const buf = app.buf;
    rec.log('backGuard.blocked', {
      reason: app.navKeyBlockReason ? app.navKeyBlockReason() : null,
      pageState: buf ? buf.pageState : null,
      cur_x: buf ? buf.cur_x : null,
      cur_y: buf ? buf.cur_y : null,
      modals: app._openModals ? Array.from(app._openModals) : []
    });
  }

  function onActivation() {
    activated = true;
    armForCurrentContext();
  }

  function armForCurrentContext() {
    if (!activated || armed || retiringViewerSentinel || (!gateOn() && !viewerOpen)) return;
    armed = pushSentinel();
    viewerSentinel = armed && !gateOn();
  }

  function onViewerChange(event) {
    viewerOpen = !!(event && event.detail && event.detail.open);
    if (viewerOpen) {
      armForCurrentContext();
      return;
    }
    // A terminal sentinel keeps its existing lifetime. A viewer-only sentinel
    // must disappear after button/Escape dismissal, so Back has no empty step.
    const remove = viewerSentinel && armed && !gateOn();
    viewerSentinel = false;
    if (!remove) return;
    const state = w.history && w.history.state;
    if (!state || state.pttchromeBackGuard !== myId) return;
    armed = false;
    const retirement = { end: beginSelfNavigation() };
    retiringViewerSentinel = retirement;
    try {
      w.history.go(-1);
    } catch (error) {
      retirement.end();
      retiringViewerSentinel = null;
      return;
    }
    // Keep hashchange echoes muted for the entire traversal event batch.
    later(() => {
      retirement.end();
      if (retiringViewerSentinel === retirement) {
        retiringViewerSentinel = null;
        armForCurrentContext();
      }
    }, RESTORE_CHECK_MS);
  }

  // 長按上一頁的下拉選單可以一次跳好幾層。單看 popstate 分不出「退一層」和
  // 「退五層」⇒ 有 Navigation API（Chrome/Edge/Firefox 都有）時用 index 差算
  // delta，一次跳多層就整個放行不接管。沒有這個 API 的引擎照吃一層。
  function onNavigate(e) {
    if (!e) return;
    // The address bar's own replaceState (no `hashChange`) can come between a
    // Back and its popstate, and says nothing about it.
    if (e.navigationType === 'traverse') link = false;
    else if (e.hashChange) link = true;
    if (e.navigationType !== 'traverse') return;
    const nav = w.navigation;
    const from = nav && nav.currentEntry ? nav.currentEntry.index : null;
    const to = e.destination ? e.destination.index : null;
    if (typeof from !== 'number' || typeof to !== 'number') return;
    if (to - from < -1) passThrough = true;
  }

  // A link opened in this page (`#Board/AID`, android_bridge.js) fires popstate
  // too, and is no Back. Its entry stands where the sentinel did, or above it,
  // and becomes the sentinel. A sheet open over the page left closes with it.
  function onLink() {
    link = false;
    if (!armed || !gateOn()) return;
    const st = { pttchromeBackGuard: ++seq };
    try {
      w.history.replaceState(st, '');
      myId = st.pttchromeBackGuard;
    } catch (e) {
      armed = false;
    }
    if (app.dismissTopSheet) app.dismissTopSheet();
  }

  function onPopState(e) {
    if (link) return onLink();
    if (retiringViewerSentinel) {
      retiringViewerSentinel = null;
      armForCurrentContext();
      return;
    }
    // 我們自己 forward() 回來的那一發，不是使用者的返回。
    if (restoring) {
      restoring = false;
      const st0 = e && e.state;
      if (st0 && st0.pttchromeBackGuard) myId = st0.pttchromeBackGuard;
      return;
    }
    const st = e && e.state;
    // 落回「自己站著的那一層」（例如使用者按了下一頁）不是一次往外退。
    if (st && st.pttchromeBackGuard === myId) return;
    // 退到別的（舊的）sentinel 上：仍然是一次往外退，但要改認新的那一層。
    if (st && st.pttchromeBackGuard) myId = st.pttchromeBackGuard;
    if (!armed) return;
    armed = false;
    viewerSentinel = false;
    // The image viewer owns Back even when terminal navigation is disabled.
    if (!gateOn() && !viewerOpen) return;
    // 一次跳好幾層：讓它真的走，不吃也不補 sentinel。
    if (passThrough) {
      passThrough = false;
      return;
    }
    if (viewerOpen && !gateOn()) {
      // A reused terminal sentinel can have an older article URL underneath it.
      // Dismissing the viewer must not consume that traversal's hashchange.
      const endSelfNav = beginSelfNavigation();
      later(endSelfNav, RESTORE_CHECK_MS);
    }
    // Viewer destruction may finish asynchronously. Its consumed entry must not
    // return while close is pending; only terminal navigation restores it.
    if (handleBack() && gateOn()) restoreSentinel();
  }

  // 一次「使用者往外退」：回 true＝吃下（畫面內處理掉或已提示），false＝放行。
  // popstate（sentinel）與 APK 原生返回鍵（pttHostBack）共用，逃生計數也共用。
  function handleBack() {
    // 手機 bottom sheet 開著：返回＝收起它（Android 原生 App 的返回語意），不送 ←、
    // 不出逃生門提示。sheet 開著時 modalShown 為真，不攔的話這一下會落到「送不出去」
    // 那條而被算成第一次逃生。
    if (app.dismissTopSheet && app.dismissTopSheet()) {
      lastBlockedAt = 0;
      return true;
    }
    // Closing an overlay takes priority over the optional terminal-back mapping.
    if (!gateOn()) return false;
    // PTT's login screens stacked over pages kept across a reconnect take no
    // Back (#348): nothing is sent, and it never counts toward leaving the site.
    if (app.navigationStack?.loginOnTop?.()) {
      lastBlockedAt = 0;
      return true;
    }
    // A Back while the revealed page waits for PTT reveals the next lower page
    // at once, and PTT follows it (#125); it never counts toward leaving the site.
    if (app.articleGestures && app.articleGestures.holdsInput && app.articleGestures.holdsInput()) {
      app.articleGestures.backDuringHandoff();
      lastBlockedAt = 0;
      return true;
    }
    // An article held over the list it was opened from (#361) is left for
    // that list's layer at once, whatever PTT shows under it.
    if (app.articleGestures?.leaveHeld?.()) {
      lastBlockedAt = 0;
      return true;
    }
    // A Back while the dashboard waits for PTT's list (#474) cancels that open:
    // the dashboard stays, and the Back never counts toward leaving the site.
    if (app.homeDashboard?.leaveOpen?.()) {
      lastBlockedAt = 0;
      return true;
    }
    // On the main view a Back shows its first tab, and asks PTT nothing (#596).
    if (!app.modalShown && app.mainView?.back?.()) {
      lastBlockedAt = 0;
      return true;
    }
    const sent =!!(app.sendNavKeyAsUser && app.sendNavKeyAsUser('ArrowLeft'));
    logBack(sent);
    if (sent) {
      // 送得出去就不吵（畫面自己會退出文章／列表），也不算逃生門的一次——
      // 連退好幾層是正常操作，不可以因此把使用者丟出站。
      lastBlockedAt = 0;
      return true;
    }
    // 送不出去（未連線／modal／PTT 開著輸入框／pageState 0/5/6）＝這一次 back
    // 我們用不到。第二次就放行。
    const t = now();
    if (lastBlockedAt && t - lastBlockedAt <= DOUBLE_BACK_MS) {
      lastBlockedAt = 0;
      return false;
    }
    lastBlockedAt = t;
    // 這一次 back 等於什麼都沒發生，得告訴使用者怎麼離站，否則就是無聲吞掉輸入。
    if (app.view && app.view.flashListHint) app.view.flashListHint(ESCAPE_HINT);
    return true;
  }

  // APK（android_bridge.js 的 __PTT_ANDROID__）：系統返回鍵由原生 MainActivity 接，能 goBack
  // 就走上面的 sentinel；沒有 sentinel 時（從外部連結開 App、自動登入＋跳文全程沒碰過畫面
  // ⇒ 沒有 user activation ⇒ 不疊，坑 2）canGoBack 為 false，原生改呼叫這支。
  // **不在這裡補疊 sentinel**：原生返回不是 user activation，疊了一樣會被標成可跳過。
  const hostBack = w.__PTT_ANDROID__ ? () => handleBack() : null;
  if (hostBack) w.pttHostBack = hostBack;

  w.addEventListener('pointerdown', onActivation, true);
  w.addEventListener('keydown', onActivation, true);
  w.addEventListener('popstate', onPopState);
  w.addEventListener('imageviewerchange', onViewerChange);
  if (w.navigation && w.navigation.addEventListener)
    w.navigation.addEventListener('navigate', onNavigate);

  return {
    // pref 關掉時**不自動退回**（那會在使用者沒按上一頁時偷偷改網址），只停止
    // 補 sentinel —— 下一次 back 會被 onPopState 的 gateOn() 放行。
    uninstall() {
      w.removeEventListener('pointerdown', onActivation, true);
      w.removeEventListener('keydown', onActivation, true);
      w.removeEventListener('popstate', onPopState);
      w.removeEventListener('imageviewerchange', onViewerChange);
      if (w.navigation && w.navigation.removeEventListener)
        w.navigation.removeEventListener('navigate', onNavigate);
      if (hostBack && w.pttHostBack === hostBack) delete w.pttHostBack;
      if (retiringViewerSentinel) retiringViewerSentinel.end();
      retiringViewerSentinel = null;
      armed = false;
    },
    isArmed() { return armed; }
  };
}

export default installHistoryBackGuard;
