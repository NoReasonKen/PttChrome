import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useLayoutEffect,
} from "react";
import {
  IconThumbUp,
  IconMessageReply,
  IconMail,
  IconPencilPlus,
  IconSearch,
  IconKeyboard,
  IconDots,
  IconRefresh,
  IconArrowBarToDown,
} from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import { readValuesWithDefault } from "../../js/pref_storage";
import { promptUserQuery } from "../../js/user_query";
import { showArticlePostInfo } from "../../js/post_info";
import { showBoardNotes } from "../../js/board_notes";
import { showPollResults } from "../../js/poll_results";
import { showArticleMovie } from "../../js/article_movie";
import { requestAidJump } from "../../js/aid_jump";
import {
  normalizeExternalSearchQuery,
  visibleExternalSearchItems,
  buildExternalSearchUrl,
  externalSearchLabel,
} from "../../js/external_search";
import { readSelectionText } from "../../render/screen_chunk";
import MobileSheet from "../MobileSheet";
import {
  MOBILE_KEYPAD_ROWS,
  MOBILE_KEYPAD_EXTRA_ROW,
} from "../../js/mobile_layout";
import {
  EMPTY_TOOLBAR_CONTEXT,
  TOOLBAR_KEYS,
  openToolbarCompose,
  THREAD_NAV_KEYS,
  toolbarSlots,
  GEM_NAV_KEYS,
} from "../../js/mobile_toolbar";
import { toolbarDiag, toolbarContextId } from "../../js/toolbar_diag";
import { userListToggleLabel } from "../../js/user_list";
import { serializedOpHint } from "../../js/serialized_op_gate";
import { ARTICLE_TAP_SLOP } from "../../js/article_horizontal_gesture";
import "./MobileToolbar.css";

// 手機底部導覽（docs/mobile.md「底部導覽」）。只在 pttchrome.mobile 時渲染。
// Material 風格：icon＋小字，動作依畫面換（App.onScreenContextChange ← mobile_toolbar.js）：
//   固定 6 格（mobile_toolbar.toolbarSlots；位置不隨畫面變，不能用的反灰）：
//     1 主要（文章＝推 X、列表／主功能表＝搜尋）  2 次要（回文 y／回信、文章列表＝發文 Ctrl+P）
//     3 重整（冷卻中反灰＋倒數）  4 到底 End  5 按鍵  6 更多（分享、同主題前下首篇、列表前下篇…）
//   重整  screen_refresh（列表 s<板>⏎／看板列表 /⏎／文章重開並還原位置），與 F5 同一個入口
//   其他      搜尋（有可用種類時）／按鍵／更多
//   搜尋  直接開搜尋彈窗（不開子選單；種類在彈窗上方切，article_search.js）
//   按鍵  展開方向鍵面板（貼在工具列上方；含軟鍵盤開關與黏滯 Ctrl／Esc／Tab／Del）
//   更多  外部搜尋（選取模式下有選取時）／跳到第一篇未讀／已讀／未讀設定…／分享／文章導覽／
//         選取模式／全選／圖片上傳／設定／登出
//         （全選與圖片上傳在桌機是右鍵選單項；手機長按選單不放，集中在這裡；主功能表不給，
//         見 mobile_toolbar.js 的 contentTools）
// No generic Back slot: system Back/edge navigation uses history_back_guard.js.
// The keypad's ← still sends ArrowLeft through view.sendKeyAsUser; in easy
// reading it reveals the page below when available (docs/article-swipe-drawer-spec.md).
//
// 三條不可以踩的線（同舊按鍵列，守護 tests/unit/mobile_toolbar.test.jsx）：
//   1. 送鍵一律 view.sendKeyAsUser(keyName, mods)：走鍵盤同一條 onKeyDown 分派（文章好讀／
//      列表好讀／原生三種語意）。不可 view._send（列表好讀底下是在序列化交易中途
//      插隊），也不可 App.onFunctionKey（文章好讀會先切 functionMode）。
//   2. mousedown 必須 preventDefault：預設動作會把焦點移到按鈕上 ⇒ #t 失焦 ⇒
//      軟鍵盤收起、實體鍵盤打不進終端機。
//   3. mousedown／mouseup／click 必須 stopPropagation：App 的滑鼠入口掛在 window，
//      放過去就會把這一下當成點終端機。彈出的小選單也畫在 root 底下（不用 Mantine
//      Menu 的 portal），同一道 stopPropagation 就罩得住。
const swallow = (e) => {
  e.stopPropagation();
};
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};

// 觸覺回饋：短震一下（Android Chrome；沒有 API／APK 沒給 VIBRATE 權限時靜默）。
export const HAPTIC_MS = 8;
// How long after a tap acted on its pointerup the click that may follow it is
// swallowed.
export const TAP_CLICK_MS = 800;

const haptic = () => {
  try {
    if (typeof navigator !== "undefined" && navigator.vibrate)
      navigator.vibrate(HAPTIC_MS);
  } catch (e) {
    // 被瀏覽器擋（沒有 user activation 之類）就算了。
  }
};

// 登出確認的自動復原時間：按了第一下之後沒動作就收回，防口袋誤觸。
export const LOGOUT_CONFIRM_MS = 3000;

// 重整倒數的重讀間隔：秒數靠 Math.ceil 取整，250ms 讓跳秒最多晚 1/4 秒。
export const COOLDOWN_TICK_MS = 250;

// An action that opens a sheet, a dialog or a page only PTT knows.
const OPENS_RESULT = { opens: "result" };

const ICON_PROPS = { size: 22, stroke: 1.75, "aria-hidden": true };

export const MobileToolbar = ({
  pttchrome,
  hidden,
  onOpenSearch,
  onOpenFilter,
  onOpenSettings,
}) => {
  const [mobile, setMobile] = useState(() => !!pttchrome.mobile);
  const [keyboard, setKeyboard] = useState(() => !!pttchrome.softKeyboard);
  const [selectMode, setSelectMode] = useState(
    () => !!pttchrome.mobileSelectMode,
  );
  const [ctrl, setCtrl] = useState(() => !!pttchrome.mobileCtrlArmed);
  const [context, setContext] = useState(EMPTY_TOOLBAR_CONTEXT);
  // null | 'keys' | 'more'：同一時間只開一個面板。
  const [panel, setPanel] = useState(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  // 「更多」裡的圖片上傳兩項跟著總開關 enableImageUpload（同桌機右鍵選單）：開 sheet
  // 當下現讀偏好；收起時不重算，退場動畫中項目才不會跳掉。
  const [imageUploadEnabled, setImageUploadEnabled] = useState(false);
  // 「更多」裡的外部搜尋（src/js/external_search.js）：選取模式下的長按走原生選單，我們的
  // 長按選單（外部搜尋原本唯一的入口）出不來 ⇒ 選好字後按「更多」查。開 sheet 當下
  // 定案 { query, items }，收起時不重算（同 imageUploadEnabled）。
  const [externalSearch, setExternalSearch] = useState({
    query: "",
    items: [],
  });
  // 按下工具列那一刻的選取：tap 手勢收尾時瀏覽器可能先把選取清掉才發 click，所以在
  // pointerdown（手指剛碰到、手勢還沒判定）先記下來。
  const pressSelectionRef = useRef("");
  const keysRef = useRef(null);

  useEffect(() => {
    setMobile(!!pttchrome.mobile);
    // 測試常用假的 pttchrome 渲染 ContextMenu，沒有這支就當作永遠不是手機。
    if (typeof pttchrome.onMobileChange !== "function") return undefined;
    // 這些狀態都可能被 App 自己改（Android 返回鍵收鍵盤、Ctrl 用掉就解除），亮燈要跟
    // App 走，不能只信自己按下時的回傳值。
    return pttchrome.onMobileChange((m, kb, sel, c) => {
      setMobile(m);
      setKeyboard(!!m && !!kb);
      setSelectMode(!!m && !!sel);
      setCtrl(!!m && !!c);
    });
  }, [pttchrome]);

  useEffect(() => {
    if (typeof pttchrome.onScreenContextChange !== "function") return undefined;
    return pttchrome.onScreenContextChange((c) =>
      setContext(c || EMPTY_TOOLBAR_CONTEXT),
    );
  }, [pttchrome]);

  // The context the toolbar's buttons now show, for debug recordings: the
  // App's current context can differ while a render is pending.
  useLayoutEffect(() => {
    toolbarDiag(pttchrome, "rendered", { context: toolbarContextId(context) });
  }, [pttchrome, context]);

  useEffect(() => {
    if (!confirmLogout) return undefined;
    const t = setTimeout(() => setConfirmLogout(false), LOGOUT_CONFIRM_MS);
    return () => clearTimeout(t);
  }, [confirmLogout]);

  // 按鍵面板蓋住的高度回報給 App（終端機排在它上面，見 setMobileKeysPanelInset）。
  const visible = mobile && !hidden;
  useLayoutEffect(() => {
    if (typeof pttchrome.setMobileKeysPanelInset !== "function")
      return undefined;
    const el = keysRef.current;
    pttchrome.setMobileKeysPanelInset(
      visible && panel === "keys" && el ? el.offsetHeight : 0,
    );
    return undefined;
  }, [pttchrome, visible, panel]);
  useEffect(
    () => () => {
      if (typeof pttchrome.setMobileKeysPanelInset === "function")
        pttchrome.setMobileKeysPanelInset(0);
    },
    [pttchrome],
  );

  // An action on a page revealed during a handoff waits for the real page to
  // take over (#119); the toolbar itself responds at once. `about`: whether it
  // opens something (Handoff.remember), which a Back meanwhile only cancels.
  const whenReady = useCallback(
    (run, about) => {
      const stack = pttchrome.navigationStack;
      toolbarDiag(pttchrome, "action", {
        step: "whenReady",
        outcome: stack?.handingOff ? "toStack" : "runNow",
      });
      if (stack?.handingOff) stack.whenReady(run, about);
      else run();
    },
    [pttchrome],
  );

  const sendKey = useCallback(
    (key, mods) => {
      // 等待進度條：接著真的送出 byte 才會亮（mobile_busy.js）。
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      if (mods) pttchrome.view.sendKeyAsUser(key, mods);
      else pttchrome.view.sendKeyAsUser(key);
    },
    [pttchrome],
  );

  const sendAction = useCallback(
    (name) => {
      if (openToolbarCompose(pttchrome, name)) {
        toolbarDiag(pttchrome, "action", {
          step: "sendAction",
          action: name,
          outcome: "compose",
        });
        setPanel(null);
        setConfirmLogout(false);
        return;
      }
      const k = TOOLBAR_KEYS[name];
      toolbarDiag(pttchrome, "action", {
        step: "sendAction",
        action: name,
        outcome: "sendKey",
        sent: k.key,
      });
      setPanel(null);
      setConfirmLogout(false);
      sendKey(k.key, k.mods);
    },
    [pttchrome, sendKey],
  );

  // 推文：推文列收進底部導覽（js/comment_bar.js 收合模式）時展開它並叫出鍵盤，不送 X；
  // 其他情況（不在好讀文章、收合關掉）照原生送 X。
  const pushAction = useCallback(() => {
    const bar = pttchrome.commentBar;
    const s = bar && bar.state;
    // An article shown from its live layer before PTT takes over opens its
    // comment bar at once (#121); a source that cannot be confirmed refuses
    // the comment.
    const stack = pttchrome.navigationStack;
    if (stack?.showsArticleLayer?.()) {
      if (stack.refusesComment()) {
        toolbarDiag(pttchrome, "action", {
          step: "push",
          outcome: "dropped",
          reason: "commentRefused",
        });
        return;
      }
      if (s && s.available) {
        toolbarDiag(pttchrome, "action", {
          step: "push",
          outcome: "barExpanded",
          on: "layer",
        });
        bar.expand();
        setPanel(null);
        setConfirmLogout(false);
        return;
      }
    }
    if (s && s.available && s.folded && bar.expand()) {
      toolbarDiag(pttchrome, "action", {
        step: "push",
        outcome: "barExpanded",
        on: "page",
      });
      setPanel(null);
      setConfirmLogout(false);
      return;
    }
    sendAction("push");
  }, [pttchrome, sendAction]);

  const togglePanel = useCallback(
    (p) => {
      setConfirmLogout(false);
      if (p === "more") {
        const prefs = readValuesWithDefault();
        setImageUploadEnabled(
          !!pttchrome.imageUpload && !!prefs.enableImageUpload,
        );
        // 只在選取模式：模式關著時長按選單本身就有外部搜尋（長按的那個詞），而「全選」
        // 留下的整頁選取拿去查沒有意義。
        const query = pttchrome.mobileSelectMode
          ? normalizeExternalSearchQuery(
              pressSelectionRef.current || readSelectionText(),
            )
          : "";
        setExternalSearch({
          query,
          items: query ? visibleExternalSearchItems(prefs, query) : [],
        });
      }
      pressSelectionRef.current = "";
      setPanel((cur) => {
        toolbarDiag(pttchrome, "action", {
          step: "panel",
          panel: p,
          outcome: cur === p ? "closed" : "opened",
        });
        return cur === p ? null : p;
      });
    },
    [pttchrome],
  );

  const onToolbarPointerDown = useCallback(() => {
    pressSelectionRef.current = readSelectionText();
  }, []);

  // A touch tap on a button of the bar or the keypad acts when the finger
  // lifts (#119): on Android, a tap that stops native momentum left by another
  // page gets its pointer events but no click. A click that still follows is
  // swallowed, so the action runs once; mouse and keyboard keep the click.
  // The tap's own click is hit-tested where the finger lifted only after the
  // action ran, so it may land on what the action opened there, such as the
  // search dialog: such a click outside the toolbar is swallowed too. Either
  // swallow ends both, since a tap has one click: the "more" sheet sits in the
  // toolbar's React tree, so a later click on it would otherwise be taken for
  // the tap's. The tap itself goes on (its touchend is not canceled), since
  // Android shows the soft keyboard for a field focused by a tap.
  const rootRef = useRef(null);
  const tapRef = useRef(null);
  const tapClickUntilRef = useRef(0);
  const tapClickingRef = useRef(false);
  const strayClickRef = useRef(null);
  const tapButton = (target) => {
    const button = target?.closest?.("button");
    return button && rootRef.current?.contains(button) ? button : null;
  };
  const stopSwallowingStrayClick = () => {
    const pending = strayClickRef.current;
    strayClickRef.current = null;
    if (!pending) return;
    clearTimeout(pending.timer);
    window.removeEventListener("click", pending.swallow, true);
  };
  const swallowStrayClick = (x, y) => {
    stopSwallowingStrayClick();
    const swallow = (e) => {
      if (!e.isTrusted || rootRef.current?.contains(e.target)) return;
      if (Math.hypot(e.clientX - x, e.clientY - y) > ARTICLE_TAP_SLOP) return;
      stopSwallowingStrayClick();
      tapClickUntilRef.current = 0;
      e.preventDefault();
      e.stopPropagation();
      toolbarDiag(pttchrome, "action", {
        step: "click",
        outcome: "swallowedStrayAfterTap",
      });
    };
    window.addEventListener("click", swallow, true);
    const timer = setTimeout(stopSwallowingStrayClick, TAP_CLICK_MS);
    strayClickRef.current = { swallow, timer };
  };
  useEffect(() => stopSwallowingStrayClick, []);
  const onTapDown = useCallback((e) => {
    tapClickUntilRef.current = 0;
    stopSwallowingStrayClick();
    const button =
      e.pointerType === "mouse" || !e.isPrimary ? null : tapButton(e.target);
    tapRef.current = button
      ? {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          button,
        }
      : null;
  }, []);
  const onTapUp = useCallback(
    (e) => {
      const tap = tapRef.current;
      tapRef.current = null;
      if (!tap || tap.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > ARTICLE_TAP_SLOP)
        return;
      const key = tap.button.getAttribute("data-key");
      // A re-render may have replaced the button under the finger.
      const button = tap.button.isConnected
        ? tap.button
        : key &&
          [
            ...(rootRef.current?.querySelectorAll("button[data-key]") || []),
          ].find((b) => b.getAttribute("data-key") === key);
      if (!button || button.disabled) return;
      toolbarDiag(pttchrome, "action", {
        step: "tapUp",
        key,
        outcome: "click",
      });
      swallowStrayClick(e.clientX, e.clientY);
      tapClickUntilRef.current = performance.now() + TAP_CLICK_MS;
      tapClickingRef.current = true;
      try {
        button.click();
      } finally {
        tapClickingRef.current = false;
      }
    },
    [pttchrome],
  );
  const onTapCancel = useCallback(() => {
    tapRef.current = null;
  }, []);
  const onTapClick = useCallback(
    (e) => {
      if (
        tapClickingRef.current ||
        performance.now() >= tapClickUntilRef.current
      )
        return;
      tapClickUntilRef.current = 0;
      stopSwallowingStrayClick();
      e.preventDefault();
      e.stopPropagation();
      toolbarDiag(pttchrome, "action", {
        step: "click",
        outcome: "swallowedAfterTap",
      });
    },
    [pttchrome],
  );

  const onExternalSearch = useCallback(
    (item) => {
      setPanel(null);
      setConfirmLogout(false);
      window.open(
        buildExternalSearchUrl(item.urlTemplate, externalSearch.query),
        "_blank",
        "noopener",
      );
    },
    [externalSearch],
  );

  // 「更多」sheet 的關閉（遮罩、拖把手、系統返回）。引用穩定：MobileSheet 拿它登記
  // 系統返回的關閉函式。
  const closeMore = useCallback(() => {
    setConfirmLogout(false);
    setPanel((cur) => (cur === "more" ? null : cur));
  }, []);

  const onKeyboard = useCallback(() => {
    setKeyboard(pttchrome.toggleSoftKeyboard());
  }, [pttchrome]);

  const onCtrl = useCallback(() => {
    if (typeof pttchrome.setMobileCtrlArmed !== "function") return;
    setCtrl(pttchrome.setMobileCtrlArmed(!pttchrome.mobileCtrlArmed));
  }, [pttchrome]);

  const onSelectMode = useCallback(() => {
    if (typeof pttchrome.setMobileSelectMode !== "function") return;
    setSelectMode(pttchrome.setMobileSelectMode(!pttchrome.mobileSelectMode));
    setPanel(null);
  }, [pttchrome]);

  // 不開子選單：直接開搜尋彈窗，預設種類＝這個畫面可用的第一種（文章列表＝標題，
  // 看板列表／主功能表＝看板），要換種類在彈窗上方切。
  // On a page revealed during a handoff the dialog opens at once with that
  // page's kinds; only its search waits for the real page (#119).
  const onSearch = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    if (!onOpenSearch || !context.search.length) return;
    onOpenSearch(context.search[0]);
  }, [onOpenSearch, context]);

  // 系統分享面板（Web Share API）。**同步**呼叫：免費路徑要在這個 click 的 user
  // activation 內叫出 navigator.share（deep_link_controller.shareCurrentPostLink）。
  // A revealed article whose post is known shares at once, without PTT (#119).
  const onShare = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    const dl = pttchrome.deepLinkController;
    const title = context.appBar ? context.appBar.title : "";
    const post = pttchrome.navigationStack?.revealedPost?.();
    if (post && dl && typeof dl.sharePostLink === "function")
      dl.sharePostLink(post, title);
    else if (dl && typeof dl.shareCurrentPostLink === "function")
      whenReady(() => dl.shareCurrentPostLink(title));
  }, [pttchrome, context, whenReady]);

  // 到原文 over a gem item (#325): the post it copies, by its URL line's code.
  const onGemOrigin = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    whenReady(() => {
      const nav = pttchrome.aidNavigation;
      if (!nav?.jumpToGemOrigin?.())
        pttchrome.view?.flashListHint?.(i18n("gemOrigin_failed"), 3000);
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // Switch board (#262): over an easy-reading article it opens the board sheet
  // like `s` does; with easy reading off the native `s` is the way.
  const onSwitchBoard = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    const er = pttchrome.easyReading;
    if (
      pttchrome.view?.useEasyReadingMode &&
      pttchrome.buf?.startedEasyReading &&
      er
    )
      er.switchBoard();
    else sendKey("s");
  }, [pttchrome, sendKey]);

  // Article information (#261, js/post_info.js): PTT's Q box, as a sheet.
  const onPostInfo = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      showArticlePostInfo(pttchrome);
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // Board information (#288, js/board_info.js): PTT's `i` screen, as a sheet.
  const onBoardInfo = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    const b = pttchrome.boardInfo;
    if (!b || typeof b.start !== "function") return;
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      b.start();
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // The board entry screen (#292, js/board_notes.js): the same entrance as `b`.
  const onBoardNotes = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      showBoardNotes(pttchrome);
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // An article's animation (#300, js/article_movie.js): the same entrance as `p`.
  // The poll results (#301, js/poll_results.js): the same entrance as `R`.
  const onPollResults = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      showPollResults(pttchrome);
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  const onArticleMovie = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      showArticleMovie(pttchrome);
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // Where the board is (#293, js/whereami.js): PTT's Ctrl-W screen, as a sheet.
  const onWhereAmI = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    const w = pttchrome.whereAmI;
    if (!w || typeof w.start !== "function") return;
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      w.start();
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // 跳到第一篇未讀：與桌機快捷鍵（預設 F7）同一個入口（unread_jump.js）。
  const onUnreadJump = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    const u = pttchrome.unreadJump;
    if (!u || typeof u.start !== "function") return;
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      u.start();
    });
  }, [pttchrome, whenReady]);

  // The digest (#298): the same entrance as Tab.
  const onFilter = useCallback(
    (kind) => {
      setPanel(null);
      setConfirmLogout(false);
      whenReady(() => {
        if (typeof pttchrome.noteUserAction === "function")
          pttchrome.noteUserAction();
        if (onOpenFilter) onOpenFilter(kind);
      }, OPENS_RESULT);
    },
    [pttchrome, whenReady, onOpenFilter],
  );

  // Jump to an article by its code (#253): the same input as `#` on a keyboard.
  const onAidJump = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      requestAidJump(pttchrome);
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // 查詢網友（#199）：開 app 自己的輸入 sheet，送出才送 Q、代號、Enter（user_query.js）。
  const onUserQuery = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      promptUserQuery(pttchrome);
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // 已讀／未讀設定…：與列表上的 `v` 同一個選擇 sheet（mark_all_read.ask，#299）。
  const onMarkAllRead = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    const m = pttchrome.markAllRead;
    if (!m || typeof m.ask !== "function") return;
    whenReady(() => {
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      m.ask();
    }, OPENS_RESULT);
  }, [pttchrome, whenReady]);

  // The board list's view switches (#221): the same entrance as the `c` and
  // `S` keys (board_list_session), which hints and sends nothing while busy.
  const onBoardToggle = useCallback(
    (which) => {
      setPanel(null);
      setConfirmLogout(false);
      const bs = pttchrome.boardListSession;
      if (!bs) return;
      whenReady(() => {
        if (typeof pttchrome.noteUserAction === "function")
          pttchrome.noteUserAction();
        if (which === "sort") bs.toggleSort();
        else bs.toggleCounts();
      });
    },
    [pttchrome, whenReady],
  );

  // 操作說明：送 h（與實體鍵盤同一條分派）；好讀開著時 PTT 的說明選單會變成 bottom sheet
  // （components/HelpMenu）。
  const onHelp = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    sendKey(TOOLBAR_KEYS.help.key);
  }, [sendKey]);

  // 線上使用者列表的「只看好友」／「顯示全部使用者」（#199）：送 f，與實體鍵盤同一條分派。
  const onUserListToggle = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    sendKey(TOOLBAR_KEYS.userListToggle.key);
  }, [sendKey]);

  // 全選／圖片上傳：與桌機右鍵選單同一組 App 入口（ContextMenu 的 menuHandlerByEventKey）。
  const onSelectAll = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    if (typeof pttchrome.doSelectAll === "function") pttchrome.doSelectAll();
  }, [pttchrome]);

  const onUploadImage = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    if (pttchrome.imageUpload) pttchrome.imageUpload.openFilePicker();
  }, [pttchrome]);

  const onUploadHistory = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    if (pttchrome.imageUpload) pttchrome.imageUpload.openPanel();
  }, [pttchrome]);

  // 重新整理：與桌機 F5 同一個入口（冷卻、忙碌提示都在 ScreenRefresh 裡）。
  const onRefresh = useCallback(() => {
    setPanel(null);
    setConfirmLogout(false);
    const r = pttchrome.screenRefresh;
    if (!r || typeof r.refresh !== "function") {
      toolbarDiag(pttchrome, "action", {
        step: "refresh",
        outcome: "dropped",
        reason: "noScreenRefresh",
      });
      return;
    }
    if (typeof pttchrome.noteUserAction === "function")
      pttchrome.noteUserAction();
    r.refresh("toolbar");
  }, [pttchrome]);

  // 重整冷卻的倒數（秒，0 ＝可以重整）。冷卻一開始（不論從工具列、F5 或下拉）
  // ScreenRefresh 會通知一次，之後自己每 250ms 重讀剩餘時間直到歸零。
  const [cooldownSec, setCooldownSec] = useState(0);
  useEffect(() => {
    const r = pttchrome.screenRefresh;
    if (!r || typeof r.onCooldown !== "function") return undefined;
    let timer = null;
    const tick = () => {
      const sec = Math.ceil(r.cooldownLeftMs() / 1000);
      setCooldownSec(sec);
      timer = sec > 0 ? setTimeout(tick, COOLDOWN_TICK_MS) : null;
    };
    const off = r.onCooldown(() => {
      clearTimeout(timer);
      tick();
    });
    tick();
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [pttchrome]);

  const onSettings = useCallback(() => {
    setPanel(null);
    if (onOpenSettings) onOpenSettings();
  }, [onOpenSettings]);

  const onLogoutYes = useCallback(() => {
    setConfirmLogout(false);
    setPanel(null);
    if (typeof pttchrome.startLogout === "function")
      whenReady(() => pttchrome.startLogout());
  }, [pttchrome, whenReady]);

  if (!visible) return null;

  // 固定格位（mobile_toolbar.toolbarSlots）：位置不隨畫面變，不能用的反灰不藏。
  const refreshDisabled = !context.refresh || cooldownSec > 0;
  const renderSlot = (slot, i) => {
    switch (slot) {
      case "push":
        return navBtn(
          TOOLBAR_KEYS.push.key,
          IconThumbUp,
          i18n("mobileToolbar_push"),
          pushAction,
          { aria: i18n("mobileKeypad_push"), disabled: !!context.gemArticle },
        );
      case "search":
        return navBtn(
          "__search",
          IconSearch,
          i18n("mobileToolbar_search"),
          onSearch,
        );
      case "reply":
        return navBtn(
          "__reply",
          context.mail ? IconMail : IconMessageReply,
          i18n(
            context.mail ? "mobileToolbar_replyMail" : "mobileToolbar_reply",
          ),
          () => sendAction("reply"),
          { disabled: !!context.gemArticle },
        );
      case "post":
        return navBtn(
          "__post",
          IconPencilPlus,
          i18n(
            context.postMail ? "mobileToolbar_postMail" : "mobileToolbar_post",
          ),
          () => sendAction("post"),
          { disabled: !!context.gemList },
        );
      case "refresh":
        // 冷卻中：反灰＋倒數秒數取代 label（倒數由 screenRefresh.cooldownLeftMs 驅動，
        // F5／下拉觸發的冷卻一樣會顯示）。
        return navBtn(
          "__refresh",
          IconRefresh,
          cooldownSec > 0
            ? cooldownSec + i18n("mobileToolbar_secUnit")
            : i18n("mobileToolbar_refresh"),
          onRefresh,
          {
            disabled: refreshDisabled,
            aria: i18n("mobileToolbar_refresh"),
            extraClass: cooldownSec > 0 ? " cooling" : "",
          },
        );
      case "end":
        return navBtn(
          "__end",
          IconArrowBarToDown,
          i18n("mobileToolbar_end"),
          () => sendAction("end"),
          { disabled: !context.end },
        );
      case "keys":
        return navBtn(
          "__keys",
          IconKeyboard,
          i18n("mobileToolbar_keys"),
          () => togglePanel("keys"),
          {
            active: panel === "keys",
            expanded: panel === "keys",
            disabled: !!context.locked,
          },
        );
      case "more":
        return navBtn(
          "__more",
          IconDots,
          i18n("mobileToolbar_more"),
          () => togglePanel("more"),
          {
            active: panel === "more",
            expanded: panel === "more",
            disabled: !!context.locked,
          },
        );
      default:
        // 這個畫面沒有這一格的動作：佔位，寬度照算，旁邊的按鈕才不會挪位置。
        return (
          <span
            key={"__slot" + i}
            className="mobileToolbarBtn mobileToolbarSlotEmpty"
            data-slot-empty={i}
            aria-hidden="true"
          />
        );
    }
  };

  const keyBtn = (k, extraClass) => (
    <button
      key={k.key}
      type="button"
      className={"nomouse_command mobileKeypadKey" + (extraClass || "")}
      aria-label={k.aria}
      data-key={k.key}
      onClick={() => sendKey(k.key)}
    >
      {k.label}
    </button>
  );

  const navBtn = (key, Icon, label, onClick, opts) => {
    const o = opts || {};
    return (
      <button
        key={key}
        type="button"
        className={
          "nomouse_command mobileToolbarBtn pttRipple" +
          (o.active ? " active" : "") +
          (o.extraClass || "")
        }
        // Kept with its page during a run: greyed, and a tap says why.
        disabled={!!o.disabled && !context.held}
        aria-disabled={context.held ? true : undefined}
        aria-label={o.aria || label}
        aria-pressed={o.pressed}
        aria-expanded={o.expanded}
        data-key={key}
        onClick={() => {
          toolbarDiag(pttchrome, "action", {
            step: "click",
            key,
            outcome: "handler",
            disabled: !!o.disabled || !!context.held,
            context: toolbarContextId(context),
          });
          if (context.held) {
            pttchrome.view?.flashListHint?.(
              serializedOpHint(pttchrome) || i18n("searchModal_busy"),
            );
            return;
          }
          haptic();
          onClick();
        }}
      >
        <Icon {...ICON_PROPS} />
        <span className="mobileToolbarLabel">{label}</span>
      </button>
    );
  };

  let panelEl = null;
  if (panel === "keys") {
    panelEl = (
      <div
        id="mobileKeypad"
        ref={keysRef}
        className="nomouse_command mobileKeypadGrid"
      >
        {MOBILE_KEYPAD_ROWS[0].map((k) => keyBtn(k))}
        <button
          key="__keyboard"
          type="button"
          className={
            "nomouse_command mobileKeypadKey mobileKeypadAux" +
            (keyboard ? " active" : "")
          }
          aria-label={i18n("mobileKeypad_keyboard")}
          aria-pressed={keyboard}
          data-key="__keyboard"
          onClick={onKeyboard}
        >
          ⌨
        </button>
        {MOBILE_KEYPAD_ROWS[1].map((k) => keyBtn(k))}
        <button
          key="__ctrl"
          type="button"
          className={
            "nomouse_command mobileKeypadKey mobileKeypadAux" +
            (ctrl ? " active" : "")
          }
          aria-label={i18n("mobileKeypad_ctrl")}
          aria-pressed={ctrl}
          data-key="__ctrl"
          onClick={onCtrl}
        >
          Ctrl
        </button>
        {MOBILE_KEYPAD_EXTRA_ROW.map((k) => keyBtn(k, " mobileKeypadWide2"))}
      </div>
    );
  }

  // 「更多」是 bottom sheet（components/MobileSheet）：開著算 modal、系統返回＝收起。
  // 它畫在 portal 裡，不在工具列的事件攔截範圍內 —— 遮罩／項目的點擊靠 modalShown
  // 擋住 App 的滑鼠入口（MobileSheet 檔頭）。
  const moreSheet = (
    <MobileSheet
      pttchrome={pttchrome}
      opened={panel === "more"}
      onClose={closeMore}
      sheetKey="more"
    >
      <div data-panel="more">
        {externalSearch.items.map((es) => (
          <button
            key={"es-" + es.id}
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key={"__es-" + es.id}
            onClick={() => onExternalSearch(es)}
          >
            <span>{externalSearchLabel(es)}</span>
            <span className="mobileSheetItemPreview">
              {externalSearch.query}
            </span>
          </button>
        ))}
        {externalSearch.items.length ? (
          <div className="mobileSheetDivider" role="separator" />
        ) : null}
        {context.unreadJump ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__unreadJump"
            onClick={onUnreadJump}
          >
            {i18n("mobileToolbar_unreadJump")}
          </button>
        ) : null}
        {context.userQuery ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__userQuery"
            onClick={onUserQuery}
          >
            {i18n("userQuery_title")}
          </button>
        ) : null}
        {context.boardNotes ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__boardNotes"
            onClick={onBoardNotes}
          >
            {i18n("boardNotes_title")}
          </button>
        ) : null}
        {context.pollResults ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__pollResults"
            onClick={onPollResults}
          >
            {i18n("pollResults_title")}
          </button>
        ) : null}
        {context.aidJump ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__aidJump"
            onClick={onAidJump}
          >
            {i18n("mobileToolbar_aidJump")}
          </button>
        ) : null}
        {context.markAllRead ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__markAllRead"
            onClick={onMarkAllRead}
          >
            {i18n("mobileToolbar_markReadChoice")}
          </button>
        ) : null}
        {context.boardInfo ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__boardInfo"
            onClick={onBoardInfo}
          >
            {i18n("boardInfo_title")}
          </button>
        ) : null}
        {context.whereAmI ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__whereAmI"
            onClick={onWhereAmI}
          >
            {i18n("whereAmI_title")}
          </button>
        ) : null}
        {context.boardJump ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__boardJump"
            onClick={() => {
              setPanel(null);
              setConfirmLogout(false);
              if (onOpenSearch) onOpenSearch("board");
            }}
          >
            {i18n("mobileToolbar_boardJump")}
          </button>
        ) : null}
        {context.digest ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__digest"
            onClick={() => onFilter(context.digest)}
          >
            {i18n("mobileToolbar_" + context.digest)}
          </button>
        ) : null}
        {context.boardCountsSwitch ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__boardCounts"
            onClick={() => onBoardToggle("counts")}
          >
            {i18n(
              context.boardCounts
                ? "boardList_showNumbers"
                : "boardList_showCounts",
            )}
          </button>
        ) : null}
        {context.boardSort ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__boardSort"
            onClick={() => onBoardToggle("sort")}
          >
            {i18n(
              context.boardSortFavorites
                ? "boardList_reorderFavorites"
                : "boardList_toggleSort",
            )}
          </button>
        ) : null}
        {context.userListToggle ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__userListToggle"
            data-target-view={context.userListToggle}
            onClick={onUserListToggle}
          >
            {i18n(userListToggleLabel(context.userListToggle))}
          </button>
        ) : null}
        {context.help ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__help"
            onClick={onHelp}
          >
            {i18n("mobileToolbar_help")}
          </button>
        ) : null}
        {context.share ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__share"
            onClick={onShare}
          >
            {i18n("mobileToolbar_share")}
          </button>
        ) : null}
        {context.gemArticle ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__gemOrigin"
            disabled={!context.gemOrigin}
            onClick={onGemOrigin}
          >
            {i18n("gemOrigin")}
          </button>
        ) : null}
        {/* A digest item (#325) keeps it greyed: it needs the board's
            article list. */}
        {context.postInfo || context.gemArticle ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__postInfo"
            disabled={!context.postInfo}
            onClick={onPostInfo}
          >
            {i18n("postInfo_title")}
          </button>
        ) : null}
        {context.articleMovie ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__articleMovie"
            onClick={onArticleMovie}
          >
            {i18n("articleMovie_title")}
          </button>
        ) : null}
        {context.switchBoard ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__switchBoard"
            onClick={onSwitchBoard}
          >
            {i18n("mobileToolbar_switchBoard")}
          </button>
        ) : null}
        {context.threadNav ? (
          <div className="mobileToolbarNavGrid" data-key="__threadNav">
            {THREAD_NAV_KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                className="nomouse_command mobileSheetItem pttRipple"
                data-key={k.key}
                disabled={!!context.gemArticle && !GEM_NAV_KEYS.includes(k.key)}
                onClick={() => {
                  setPanel(null);
                  sendKey(k.key);
                }}
              >
                {i18n(k.label)}
              </button>
            ))}
          </div>
        ) : null}
        <button
          type="button"
          className={
            "nomouse_command mobileSheetItem pttRipple" +
            (selectMode ? " active" : "")
          }
          aria-pressed={selectMode}
          data-key="__select"
          onClick={onSelectMode}
        >
          {i18n("mobileKeypad_select")}
        </button>
        {context.contentTools ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__selectAll"
            onClick={onSelectAll}
          >
            {i18n("cmenu_selectAll")}
          </button>
        ) : null}
        {context.contentTools && imageUploadEnabled ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__uploadImage"
            onClick={onUploadImage}
          >
            {i18n("cmenu_uploadImage")}
          </button>
        ) : null}
        {context.contentTools && imageUploadEnabled ? (
          <button
            type="button"
            className="nomouse_command mobileSheetItem pttRipple"
            data-key="__uploadHistory"
            onClick={onUploadHistory}
          >
            {i18n("cmenu_uploadHistory")}
          </button>
        ) : null}
        <button
          type="button"
          className="nomouse_command mobileSheetItem pttRipple"
          data-key="__settings"
          onClick={onSettings}
        >
          {i18n("mobileToolbar_settings")}
        </button>
        {confirmLogout ? (
          <div className="mobileToolbarAsk" data-key="__logoutAsk">
            <span>{i18n("mobileKeypad_logoutConfirm")}</span>
            <button
              type="button"
              className="nomouse_command mobileToolbarMenuItem mobileKeypadDanger"
              aria-label={i18n("mobileKeypad_logoutYes")}
              data-key="__logoutYes"
              onClick={onLogoutYes}
            >
              ✓
            </button>
            <button
              type="button"
              className="nomouse_command mobileToolbarMenuItem"
              aria-label={i18n("mobileKeypad_logoutNo")}
              data-key="__logoutNo"
              onClick={() => setConfirmLogout(false)}
            >
              ✕
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="nomouse_command mobileSheetItem mobileSheetDanger pttRipple"
            data-key="__logout"
            disabled={!!context.queryPage}
            onClick={() => setConfirmLogout(true)}
          >
            {i18n("mobileKeypad_logout")}
          </button>
        )}
      </div>
    </MobileSheet>
  );

  return (
    <div
      id="mobileToolbar"
      className="nomouse_command mobileToolbar"
      ref={rootRef}
      data-context-id={toolbarContextId(context)}
      onPointerDownCapture={onToolbarPointerDown}
      onPointerDown={onTapDown}
      onPointerUp={onTapUp}
      onPointerCancel={onTapCancel}
      onClickCapture={onTapClick}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      {panelEl}
      {moreSheet}
      <nav className="nomouse_command mobileToolbarBar">
        {toolbarSlots(context).map((slot, i) => renderSlot(slot, i))}
      </nav>
    </div>
  );
};

export default MobileToolbar;
