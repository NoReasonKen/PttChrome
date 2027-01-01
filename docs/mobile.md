# 手機版面（`mobileLayout`）

## Article horizontal gestures

Mobile board articles retain their rendered easy-reading content while dynamic
terminal resizing reopens and verifies the same article. Position, ownership and
rotation coverage are described in [article rotation](article-rotation.md).

Horizontal article gestures are an easy-reading behaviour and apply only to mobile article easy reading. A leftward drag reveals a right drawer with five actions (same-thread search, previous, first and next same-thread article, same-author search); a rightward drag retracts the article above a static preview of the list it came from, or a dark fallback. Taps, long presses, vertical scrolling, selection, video controls, editing, other modals and an open image viewer keep their ownership. `article_gestures.js` owns each contact; core rendering remains the sole writer of the article DOM. Rules, geometry, thresholds and coverage are in [the article shortcut specification](article-swipe-drawer-spec.md).

目標裝置：Android Chrome 現代版（iOS Safari `unknown`，未驗）；Android APK 殼（背景不斷線）見 `docs/android-app.md`，其鍵盤高度由原生回報（`keyboardInset` 的 `hostInset`）。動 `mobile_layout.js`、
`App.applyMobileLayout`、`MobileToolbar`、`#t` 的 `inputmode` 前先讀。

## 狀態

| Phase | 內容 | 狀態 |
|---|---|---|
| 1 | tap 不叫鍵盤＋虛擬按鍵（2026-10 起為底部工具列）＋鍵盤鈕＋viewport 解鎖縮放 | CONFIRMED（Android 真機實測） |
| 2 | Screen fitting; the terminal keyboard overlays stationary content and controls | Owner accepted on the phone; automated Android coverage runs in CI |
| 3 | 文章好讀：正常字級＋超寬換行（`mobileReflow`），reflow 下關掉以 col 判斷的滑鼠區域 | 已實作（換行與不橫向溢出：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 4 | 文章列表／看板列表：手機卡片版（固定高 `K*chh` 保住 `list_scroll` 等高假設） | 已實作（真機 `guess`：待實測） |
| 5 | 選單（主功能表＋所有 domenu 子選單）：選單項大按鈕（ANSI 圖仍縮小格線） | 已實作（真機 `guess`：待實測） |
| 6 | 頂部 App Bar（標題＝看板／文章／選單名）＋上緣幾何 | 已實作（好讀文章的標題與上緣：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 7 | 底部導覽依畫面換動作（icon＋label）＋系統分享 | 已實作（真機 `guess`） |
| 8 | 收起終端機標頭／狀態列（列表卡片、好讀文章、選單大按鈕） | 已實作（好讀文章：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 9 | Bottom sheet（更多／長按選單／搜尋）＋系統返回收 sheet | 已實作（「更多」sheet＋系統返回收合：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 10 | safe-area／theme-color／等待進度條／點擊波紋（波紋桌機共用） | 已實作（真機 `guess`） |

使用者定案：文章只支援好讀模式、要換行不要縮小（Drawings are the exception: shrunk to the screen width, see Drawing blocks, #295）；列表做卡片；選單項做大按鈕（主功能表與子選單一致；ANSI 圖保留縮小在上方、點一下直接進入）；其他 80 欄格線畫面只求不被切。
2026-10 原生 App 化定案：App Bar **不放返回鍵**（返回＝系統邊緣滑動／返回鍵，`history_back_guard`）；標頭／狀態列只在卡片／文章／選單畫面收起；文章左右滑換篇**不做**。文章好讀的左滑開啟文章捷徑抽屜、右滑退出文章；手勢的啟用條件與操作優先權見[文章捷徑抽屜規格](article-swipe-drawer-spec.md)。

## 規則

- **手機模式是 runtime 覆寫，絕不寫回 prefs**：prefs 經 `pref_sync` 同步到其他裝置。
  手機被切掉右半邊的成因就是桌機的 `termSizeMode=fixed-font-size`（20px×80 ≈ 800px）同步過來。
  Phase 2 起任何「手機上強制某設定」都走讀取端覆寫，不 `writeValues`。
- 判準 `mobile_layout.isMobileEnv`：pref `mobileLayout`（auto/on/off，預設 auto）；auto ＝
  `(pointer: coarse)` AND `(hover: none)` AND 短邊 < 800px。推導唯一寫入點
  `App.applyMobileLayout`（入口：建構子、matchMedia change、`onWindowResize`、pref）。
  body 掛 `mobile-layout` class；訂閱 `App.onMobileChange(fn)`。
- **tap 不叫鍵盤＝`#t` 的 `inputmode="none"`**，不是改 `setInputAreaFocus` 的呼叫點：
  焦點照舊停在 `#t`（十幾個呼叫點、實體鍵盤全不動），只是 focus 不彈軟鍵盤。
  軟鍵盤只由按鍵面板的鍵盤鈕 `App.toggleSoftKeyboard()` 叫出：切 `inputmode=text` 後
  `blur()`→`focus()`（inputmode 對已有焦點的欄位不即時生效），**必須在 click handler
  內同步呼叫**（user activation）。被別的方式收起（Android 返回鍵）由 `App._onVisualViewport`
  偵測：看過 inset>0 之後回到 0 ⇒ `softKeyboard` 歸零、通知工具列（`onMobileChange(fn(mobile, kb, sel, ctrl))`）。
  「看過出現」是必要條件：剛按鍵盤鈕那幾幀鍵盤還沒升起。
- **手機模式下 `#t` 平時是 `readOnly`**（`App._applyInputMode`；⌨ 開著、或 `#t` 收到過實體鍵盤的 keydown 才可編輯）：
  Android 回到前景時只看焦點欄位是不是文字欄（WebView 不理 `inputmode`），是就自動彈鍵盤；唯讀欄位不算。
  離開 App 時的網頁事件（`blur`、`visibilitychange`）都來得太晚，通知不到 Android，所以平時就要維持唯讀。
  測試：`tests/unit/app_mobile_layout.test.js`、`tests/e2e/offline/mobile_toolbar.offline.spec.js`、`tests/e2e/android/apk.android.spec.js`。
- 底部導覽（`src/components/MobileToolbar`，掛在 ContextMenu 內，`modalOpen` 時隱藏；Material bottom navigation，icon＝`@tabler/icons-react`）：
  - Fixed at `bottom: 0`, with `padding-bottom: var(--safe-bottom)`; the phone keyboard covers it rather than moving it. Bar height is `MOBILE_TOOLBAR_PX` (48), matching `.mobileToolbarBar`.
    **常駐 ⇒ 從列數扣**：`App._applyMobileGeometry` 用 `mobile_layout.mobileRowsHeight(h, safe)`（扣 App Bar＋工具列＋safe-area）算 rows；
    `_onVisualViewport` applies `mobileChromeInsets` through `view.setTopInset` / `setKeyboardInset`: the bottom reserves the toolbar, expanded key panel and safe area, independently of keyboard overlap. `innerBounds` remains unmodified.
    同一個底部 inset 也寫進 `--term-bottom-inset`：term_view 的底部浮動提示（`flashListHint`、「讀取中…」、T2 說明列與輸入框）
    use `aboveBottomInset`, as do image-upload progress/result cards. These terminal prompts stay above the toolbar/key panel but may be covered by the phone keyboard. Editable overlays use their separate `--vv-kb-inset` avoidance path.
  - 動作依畫面（`mobile_toolbar.toolbarContextFromFacts`，App 在 `screenSettled` 重算、`onScreenContextChange(fn)` 有變才通知；鍵出處 `mbbsd/more.c pager_common_cmds`、`bbs.c` Ctrl('P')）：

    **固定 6 格**（`mobile_toolbar.toolbarSlots`）：按鈕位置不隨畫面變——有條件出現＋flex 等寬會讓同一顆按鈕
    換畫面就換位置（使用者回報「搜尋／到底有時在中間有時在旁邊」）。沒有動作的格＝空格佔位，
    不能用的（重整、到底）＝反灰不藏。

    | 畫面 | 1 主要 | 2 次要 | 3～6 |
    |---|---|---|---|
    | 文章 pager（非信件） | 推文 X | 回文 y | 重整／到底 End／按鍵／更多（更多內：分享、`[` `]` `=` 同主題、`b` `f` 前後篇，`THREAD_NAV_KEYS`） |
    | 信件 pager | （空） | 回信 y | 同上 |
    | 文章列表（非輸入欄） | 搜尋 | 發文 Ctrl+P（`{key:'p',altKey}` Alt remap，避開瀏覽器列印；列表好讀開著時 Alt+字母＝Ctrl+字母會被拒絕並提示，等發文有好讀入口前要先關好讀） | 同上 |
    | 看板列表／主功能表 | 搜尋 | （空） | 同上 |
    | App 自己拿著的頁面（投票結果、進板畫面，`local_page.js`） | （空） | （空） | 同上（「到底」照頁面自己收不收 End：`scrollsBy`） |
    | 其他 | 搜尋（`availableSearchKinds` 非空）或空 | （空） | 同上（重整／到底反灰） |

    重整＝`screenRefresh.refresh('toolbar')`，顯示與否和桌機 F5 同一個判準（`screen_refresh.refreshTargetFromFacts`）；
    冷卻中反灰，label 換成倒數秒數（`ScreenRefresh.onCooldown` 通知冷卻開始、`cooldownLeftMs` 每 250ms 重讀；
    F5／下拉觸發的冷卻一樣顯示）。另有下拉重整（`pull_refresh.js`）。兩者見 `docs/screen-refresh.md`。分享 2026-10 移進「更多」（工具列留給高頻動作）。

    推文：好讀文章且推文列收進底部導覽（pref `mobileCommentBarFold`，預設開）時＝展開推文列並叫出鍵盤，**不送 X**
    （`commentBar.expand()`；收回規則見 `docs/long-push.md`「底部常駐推文列」）；其他情況照送 X。

    搜尋**直接開搜尋彈窗**（預設第一個可用種類，無子選單；見 `docs/article-search.md`）。分享＝`deep_link_controller.shareCurrentPostLink(title)`（與複製本篇連結同一條 AID 解析；`navigator.share`，AbortError＝完成，其他拒絕／無 API 退回複製；**click 內同步呼叫**）。
    更多＝bottom sheet（見「Bottom sheet」）：外部搜尋（**選取模式開＋有選取**才列；選取模式下長按走原生選單，
    我們的長按選單出不來。選取在工具列 `pointerdown` 當下記住——tap 收尾時瀏覽器可能先清選取才發 click）／
    跳到第一篇未讀／已讀／未讀設定…（文章列表才有；一個入口，開 PTT `v` 的選擇 sheet：全部未讀 U／全部已讀 V／選取的文章（含）以前已讀 W／取消，挑了才送，`mark_all_read.ask`，#299；取代原本直接送的「設為全部已讀」）／查詢網友（線上使用者列表才有，開輸入 sheet，`user_query.promptUserQuery`）／只看好友（或顯示全部使用者，跟著現在的視圖；線上使用者列表才有，送 PTT 的 `f`）／顯示文章數（或顯示看板編號，跟著現在的顯示方式；好讀的我的最愛與
    分類的看板列表才有，送 PTT 的 `c`）／切換排序（依板名／依類別）（好讀的分類看板列表才有，送 PTT 的 `S`）／
    重新排序我的最愛（好讀的我的最愛才有：先開確認 sheet 說明會覆寫目前排列且無法復原，選了依板名／依類別才送 `S` 與答案）。
    使用者查詢頁顯示時（`mobile_toolbar.queryPage`）：按鍵與「更多」可用，針對底下列表的格位與項目關掉（見 `docs/easy-reading.md` 的查詢頁），「更多」裡的登出反灰；頁面出現前整條反灰（`locked`）。
    都問 `boardListSession.listToggles`，見
    `docs/board-list-smooth-scroll.md` §4.7／操作說明（底列有 `(h)說明` 才有、主功能表不給（同 `contentTools`），送 h；底列在卡片／好讀文章
    畫面被收起、點不到原生提示，見 `docs/help-menu.md`）／分享／文章導覽／選取模式／全選／
    上傳圖片＋圖片上傳紀錄（跟 `enableImageUpload`，開 sheet 時現讀；全選與這兩項主功能表不給＝`contentTools`，
    那裡沒內容可選、上傳只能退回剪貼簿，卻會把 sheet 撐到蓋住整個選單）／設定／登出（inline 二段確認，`LOGOUT_CONFIRM_MS` 無動作自動收回）。
    全選、圖片上傳、設為全部已讀在桌機是右鍵選單項（手機對應的是「已讀／未讀設定…」）；手機長按選單**不放**（`ContextSheet` 傳 `mobile: true` 給
    `context_menu_entries`），集中在「更多」。已讀／未讀設定放這裡不必指定哪一列（W 用的是列表目前選取的那篇）：`v` 的 `(V)已讀` 分支
    （`brc_toggle_all_read`）不看游標所在那篇；要指定某一列的「前已讀後未讀」與看板列表的「<板名> 設為已讀」
    （看板列表的 `v` 只作用在游標那個看板）留在長按選單。文章卡片的「查詢作者 '<作者>'」（#254，PTT 的 `Ctrl-Q` 只查游標那篇）
    也在長按選單，緊跟在加入黑名單的作者項後面。
    觸覺回饋 `navigator.vibrate(HAPTIC_MS)`（APK 無 VIBRATE 權限＝no-op）。
  - 送鍵只走 `view.sendKeyAsUser(keyName, mods?)`，並先 `App.noteUserAction()`（等待進度條）。不可 `view._send`（列表好讀＝在序列化交易
    中途插隊）、不可 `App.onFunctionKey`（文章好讀會先進 functionMode ⇒ PgDn 不捲動；#160 後未呈現的鍵還會被拒絕）。
    推文 `X` 是單字元：`sendKeyAsUser` 在 keydown 沒人接手時補走 `_keyboard.onKeyPress`。
  - `mousedown` preventDefault（不搶 `#t` 焦點）＋ mousedown/mouseup/click stopPropagation
    （App 的滑鼠入口在 window）。守護 `tests/unit/mobile_toolbar.test.jsx`。
  - A touch tap on a bar or keypad button acts on its pointerup (#119), when it lifts within `ARTICLE_TAP_SLOP` of where it landed on an
    enabled button: on Android, a tap that stops native momentum left by another page gets pointer events but no click. A click that still
    reaches the toolbar within `TAP_CLICK_MS` is swallowed in the capture phase, so the action runs once. The browser hit-tests the tap's
    own click only after the action ran, so it may land on whatever the action opened under the finger, such as the search dialog: a
    trusted click outside the toolbar within `ARTICLE_TAP_SLOP` of the lift point and within `TAP_CLICK_MS` is swallowed on `window`
    too. A tap has one click, so whichever swallow takes it ends the other: the "more" sheet sits in the toolbar's React tree, and a click
    on it right after the tap (Settings by keyboard) would otherwise be taken for the tap's. The tap's `touchend` is left alone, because Android shows the soft keyboard for a field focused by a tap (the keypad's ⌨).
    Mouse and keyboard activation keep the click.
  - A debug recording traces the toolbar (`js/toolbar_diag.js`, #119): every pointerdown, pointerup, pointercancel and click on `#mobileToolbar`
    (`toolbar.input`: button key, disabled, the context id the bar rendered against the App's current one, its source and the handoff state),
    each context the App gives it (`toolbar.context`, old → new id) and renders (`toolbar.rendered`), and what each action did:
    `toolbar.action` (handler steps and early returns), `toolbar.key` (`sendKeyAsUser`: handled, held for a handoff, or dropped with the reason),
    `toolbar.refresh` and `stack.action` (remembered, run or dropped during a handoff). A click landing outside the toolbar within a second
    of a toolbar pointerup is logged as `toolbar.strayClick`; toolbar contacts log their `touchstart` too, whose `cancelable` is false while
    the browser holds a scroll or fling. Entries carry keys, states and ids only, never screen text.
  - 按鍵面板（`#mobileKeypad`，6 欄 grid 貼在工具列上方）：`MOBILE_KEYPAD_ROWS` ＋ ⌨（`toggleSoftKeyboard`）＋ Ctrl ＋
    `MOBILE_KEYPAD_EXTRA_ROW`（Esc／Tab／Del：Gboard 等軟鍵盤打不出來）。每個 key 必須在 `term_keyboard.KeyMap`。
    展開時以 `App.setMobileKeysPanelInset(offsetHeight)` 回報 ⇒ 終端機排到面板上方（暫態，不改列數、不重送 NAWS）。
    文章、列表卡片與其他捲動頁面只縮短可視高、內容不動，見下方「The key panel shortens the visible area」。
  - **黏滯 Ctrl**：`App.mobileCtrlArmed`（唯一寫入點 `setMobileCtrlArmed`，經 `onMobileChange` 第 4 參數亮燈）。
    下一個鍵一律經 `mobile_layout.takeStickyCtrl`（單按修飾鍵、已帶修飾鍵的鍵、輸入法的 keydown 不算），在每個入口的分派之前：
    term_view `onKeyDown`、`onTextInput`（軟鍵盤字走 input 事件）、`sendKeyAsUser`（列表上方的頁面之前），
    以及列表上方頁面的 window keydown（`over_list_page.js`，實體鍵盤／送真 keydown 的軟鍵盤；查詢頁與動畫共用）→
    `mobile_layout.mobileCtrlKey`：字母走 **Alt remap**（`altKey`；byte 同 Ctrl，但繞過 Ctrl+A/C/V 的全選／複製／貼上），
    `@[\]^_?` 走 `ctrlKey`，其他字元解除不轉。用一次就解除。守護 `mobile_ctrl.test.js`。
- `index.html` viewport **不鎖** `user-scalable`（原生雙指縮放是後援）。
  APK 另需 WebView 開 `builtInZoomControls`（預設關 ⇒ pinch 被吞，只剩 `#mainContainer` 小幅捲動），
  `displayZoomControls=false` 藏 +/- 鈕；守護 `tests/unit/android_webview_zoom.test.js`。
- **尺寸（Phase 2）**：`App.applyTermSize` 是唯一套用點；手機分支無視 `termSizeMode`，用
  `mobile_layout.mobileTermGeometry`：rows ＝ 高度 / 手機字級（pref `mobileFontSize`，預設 `MOBILE_ROW_FONT_PX`=16；`calcTermSize`，欄數恆 80），
  chh ＝ min(80 欄塞滿寬, rows 列塞滿高) 再對齊裝置像素。**不用 transform scale**：縮小時 layout box
  比視窗寬，`align=center` 置中失效，`mouse_geometry` 縮放分支的前提不成立。
  `onValuesPrefChange` 把尺寸 prefs 存進 `_termSizeValues`，手機模式切換時用同一組值重套（桌機規則還原）；
  值裡沒有 `termSizeMode` 不動尺寸。
- **手機欄數同樣恆 80，不送窄欄 NAWS**：pttbbs 雖已允許 20 欄（`4488584e`），但畫面層沒跟著重排，
  理由見 `docs/terminal-size.md` §3。
- **The key panel shortens the visible area; it never moves content (#256).** Every scrolling surface
  behaves as article easy reading does. Opening or closing `#mobileKeypad` keeps the content and its
  scroll position where they are. The visible area runs from the App Bar to the panel, and what the
  panel would cover stays reachable by scrolling, including the last rows of a list and the end of an
  article. Article easy reading and list cards get this from `mobile_layout.mobileFillLayout` (`.main`)
  and `mobileListViewportPx` (`term_view.listCardViewportPx`, the `.listBodyView` height). When the
  panel changes the list viewport, `term_view.setKeyboardInset` asks the list session to
  `refitViewport()`: the list redraws at the new height with its cards in place. A selection the panel
  now covers comes back into view by the least scroll; one the reader had scrolled away stays away.
  Keypad ↑/↓ reveal against the shortened viewport, because the sessions measure it from the DOM. A
  list held on screen while no session owns it (under the user query page until PTT draws its list
  again) is re-rendered at the new height (`term_view._refitShownListFrame`), as a list kept under an
  article is (`StackListLayer`); both share `term_view.fitListCardScroll`. Pages
  placed with `--term-top-inset` / `--term-bottom-inset` (the user query page) follow the same rule.
  A new surface does the same; pushing the whole page up is the worst behaviour. Native grid screens
  are the exception: they stay bottom-aligned (`term_size.termLayoutOffsets`), because PTT's input
  line is on the last row. Guarded by `mobile_keypad_view.offline.spec.js`.
- **The key-panel keyboard overlays the reading page.** Keep the toolbar, key panel,
  reading position and terminal geometry unchanged as the keyboard opens or closes.
  Lower PTT input prompts and controls may be covered until the keyboard is dismissed.
  Do not add `interactive-widget=resizes-content`: changing layout height would change
  terminal rows and send NAWS. `keyboardInset` still detects keyboard dismissal, while
  `overlayKeyboardInset` supplies `--vv-kb-inset` for search sheets and comment inputs.
  Do not disable those form-specific avoidance paths or keyboard visibility tracking.
- **開站原點**：`#BBSWindow` 顯示前量到的 `firstGridOffset` 是 0；`main.jsx` 顯示後呼叫
  `onWindowResize({ immediate: true })` 跳過 resizer 的 500ms debounce（手機與桌機 fixed-font-size 都有 resizer）。

## 浮動工具「⋯」（`render/merge_buttons.js#createFloatingTools`，桌機＋手機共用）

圖文並排／AI 校正／開燈（文章頁）與 debug 錄製鈕（debug 模式下任何畫面）收在一顆圓鈕裡（攤開的一疊在 reflow 版面會蓋住文章字；
獨立的錄製鈕曾疊在底部工具列上）。**不要再加獨立的 fixed 浮動鈕**，一律進這個面板。
- 展開：桌機純 CSS `@media (hover: hover) .floatTools:hover`；觸控 tap 圓鈕 toggle `data-open`，點了面板裡的工具自動收合。
  一個工具都不用顯示 ⇒ 整個「⋯」不出現（`screen.js#_syncOverlays`）。
- debug 錄製：`App.setDebugMode`（唯一寫入點，PrefModal Switch 經 ContextMenu 呼叫）→ `view.debugRecordButton` → `enhance.debugRecordButton`；
  The foreground screen mounts its shared tools in `#screenTools`, outside the
  terminal stacking context: above home, below the App Bar and dialogs. Retained
  page copies omit recording controls; the foreground renderer removes its tools
  on release. Recording can start and export on home or the native main menu.
  錄製狀態真相在 `app.debugRecorder`（`js/debug_record_control.js`），每次 render 經 `enhance.isDebugRecording()` 現問（**不可改回布林快照**：游標底色慢路徑是不換 props 的重畫，快照會把錄製中蓋回灰），點擊走 `enhance.onDebugRecord`（引用穩定）。
  錄製中「⋯」掛 `data-recording`（紅）。「已下載」隱私提示是 React（`components/DebugRecordNotice`，`App.onDebugRecordDownloaded` 訂閱）。
  守護 `debug_record_render.test.js`、`app_debug_mode.test.js`、offline `debug_record`／`mobile_float_tools`。
- 面板 absolute 貼在圓鈕外側（`data-vdir`／`data-hdir` 依圓鈕在視窗哪一半），**圓鈕永遠不動**；與圓鈕的間距用 padding。
  兩者都是為了 hover 不掉。按下工具時面板 `min-width` 釘住（label 點完變短 ⇒ 按鈕縮走 ⇒ 游標落出面板），
  `pointerleave` 才解除，**不可**在 `setOpen(false)` 解除。守護 `float_tools.test.js`。
- 位置 `{right,bottom}` 存 localStorage `pttchrome.floatToolsPos`（`mobile_layout.load/saveFloatPos`，不寫 prefs），可拖曳，
  預設 `FLOAT_TOOLS_DEFAULT_POS`＝在底部工具列上方。手機 z-index 2400 < 工具列 2500。
- `data-own-control` ⇒ `pttchrome.jsx#isOwnControlTarget` 把整塊（含面板間隙）當成自己的控制項，不落到邊緣翻頁。
- pref `showMergeCaptionButton`／`showLightsOnButton`（預設 true，增強分頁）→ `enhance.mergeCaptionButton`／`lightsButton`。
  關掉時 `screen.js#update` 還原效果（合併狀態、軌 A）；軌 B（已切純文字）要送鍵，按鈕保留到使用者切回。

## 設定頁窄版（`PrefModal.jsx` `PREF_NARROW_QUERY` = max-width 640px）

看視窗寬、不看 App 的 mobile 旗標（桌機拉窄同樣適用）。`fullScreen`＋content class `PrefModal--narrow`；標題移到 Modal header；「設回預設值」只放在「關於」最底（寬版在左欄底部）；它是紅色的，按下先確認。
**分類清單**（像 Android 系統設定）：不畫橫向分頁列（10 個分頁時後半段一開始看不到），先列 `PREF_CATEGORIES`
（每項＝分類名＋一行說明 `optionsDesc_<分類>`，class `PrefModal--categoryList` 時右欄 `display:none`）；點進去才是該分類的設定，
上方「‹ 分類名」回清單。系統返回：在分類裡回清單，在清單（及寬版）關閉設定並照關閉鈕存檔；設定頁開著就經 `registerBack`＝`App.registerSheetDismiss`
登記一個 handler，返回不送 ←、也不出離站提示（#63）。搜尋框留在最上面；
設定搜尋與指令面板跳轉直接進分類。每次打開都從清單開始。桌機維持左欄分頁。
守護 `pref_modal_narrow.test.jsx`（真版面，CSS 以 `?raw` 注入）、offline-mobile `mobile_float_tools.offline.spec.js`（真 tap＋真 popstate）。

## 測試

- unit：`mobile_layout.test.js`、`float_tools.test.js`、`pref_modal_narrow.test.jsx`、`mobile_toolbar.test.jsx`、`mobile_toolbar.test.js`、`mobile_ctrl.test.js`、`logout_session.test.js`、`comment_card.test.js`、`app_mobile_layout.test.js`、`mobile_surface.test.js`、
  `list_card.test.js`（含兩個 session 的卡片換算；看板列表沒有錄製素材，這是它唯一的守護）；
  reflow 相關另在 `mouse_regions`／`mouse_gating`／`scroll_restore`／`context_menu_items` 各有一組；
  Phase 6–10：`mobile_app_bar.test.js(x)`、`article_meta_card.test.js`、`page_row_top_collapsed.test.js`、`context_sheet.test.jsx`、
  `mobile_busy.test.js`、`ripple.test.js`、`index_html_meta.test.js`、`history_back_guard`（sheet）、`modal_shown_sources`（sheet 登記）、`deep_link_controller`（分享）
- offline e2e：project `offline-mobile`（Pixel 7 模擬，只跑 `offline/mobile_*.spec.js`：換行版面、長按選單、推文卡片與收起的檔頭在
  `mobile_reflow`、列表卡片在 `mobile_list_cards`、底部導覽／按鍵面板／黏滯 Ctrl／進度條在 `mobile_toolbar`、按鍵面板縮短可視範圍在 `mobile_keypad_view`、「⋯」與設定頁窄版在 `mobile_float_tools`、
  ANSI drawings in `mobile_drawing_block`, App Bar 在 `mobile_app_bar`、sheet（遮罩不漏點、返回收 sheet、拖把手、搜尋 sheet）在 `mobile_sheet`；`offline` project 以 testIgnore 排除 mobile_*）。
  手機的長按／右鍵選單是 `[data-sheet="context"]`（項目 `[data-cmenu=<key>]`），**不是** `.DropdownMenu`；Drawer 內容非同步掛上、
  有 slide-up 動畫 ⇒ 先 `toBeVisible` 再 `waitRectStable` 才量座標。已併入
  `yarn test:e2e:offline`。**視窗高壓到 390px**：錄製檔全是 24 列，Pixel 7 原生高度會給 52 列、
  重放湊不成完整一屏；390 ⇒ 24 列。
- 真 Android Chrome（模擬器）：`tests/e2e/android/mobile_input.android.spec.js`（真 tap 不彈鍵盤、⌨ 後的版面、
  返回鍵收鍵盤／送 ←）與 `select_mode`，跑法見 `docs/android-e2e.md`。
- Windows 本機跑 `offline-mobile` 會用到 local 細明體，小字級下半形字寬被 hinting 取整（實測 5.0 vs
  chw 4.952）；Android／CI Linux 沒有細明體，走內建 webfont `SymMingLiu`（精確 0.5em）。量座標的斷言
  以欄數 × 誤差估容差，別因本機多幾 px 就改產品。
- 真機：`yarn start --host`，手機開 `http://<電腦區網 IP>:8080`（dev 預設站台跟著頁面 host，見 `docs/run-local.md`）。

## 已修的手機專屬 bug

- **列表 PgUp／PgDn 卡住**：非整數 DPR 下列高是小數（Pixel 7：26/2.625），`scrollTop` 被瀏覽器
  量化後讀回來略小於 `pos*rowH` ⇒ `list_scroll.topPosFromScrollTop` 的 floor 少算一列。容差改為像素單位
  `SCROLL_QUANT_EPS`。手機的列表現在是卡片（高＝2×15.619px，同樣是小數），守護在
  `mobile_list_cards.offline.spec.js` 的 PgUp／PgDn 那條（`easy-reading-list` 是 80 欄格線的斷言，只在桌機跑）。
- 已知未修：瀏覽器實際排版的列距是 LayoutUnit（Chrome 1/64px）量化後的值（實測 `chh` 9.90476 → 列距
  9.90625），列表捲動數學用的仍是 `chh` ⇒ 每列累積 ~0.0015px 誤差（300 列 < 0.5px，在容差內）。

## 畫面類型（surface，Phase 3–4 共用）

- `term_view.mobileSurface` ∈ `grid`／`article`／`list`／`menu`，推導＝**這一幀畫的是什麼**（`_frameSurface`）：
  好讀長頁（`!_gridRender`）＝ article、列表好讀視窗（`_renderScreenLines` 帶 `listScroll`）＝ list，
  選單（`buf.isMenuScreen()`，主功能表與子選單）＝ menu，其餘（functionMode 原生鏡像、空頁防黑、原生列表…）＝ grid。不看好讀旗標。
- 對帳點 `term_view._syncMobileSurface`（`_renderScreenLines` 開頭，**render 之前**：forceWidth 與列表視口
  高度取當下 chh，同一幀就畫對）→ `App._applyMobileGeometry(surface)`（唯一套幾何點；resizer 不帶參數
  ＝沿用上一幀的）→ `view.setMobileSurface`（旗標 `reflow`／`listCards` ＋ `.main` 的 class）＋ `fixedResize`。
- 幾何 `mobileTermGeometry({ surface })`：article／list 的 chh ＝ min(`MOBILE_ROW_FONT_PX`, 塞滿高) 對齊裝置
  像素、`mainWidth` ＝視窗寬（`view.reflowWidth` → `setTermFontSize`）。**rows 與 surface 無關 ⇒ 不重送
  NAWS**。`.main` 高仍是 `chh*rows+10`（`_scrollBy` 下界 LOCKED）。
- 列表視口高度：呼叫端只給 `listScroll.viewportRows`，px 由 `_renderScreenLines` 在對帳**之後**換算。
- **好讀開著時，導航途中的 PTT 幀不改幾何（#157）**：surface 只跟著真的畫出來的那一幀走，所以「不畫」就是
  不改幾何的唯一手段。
  - app 驅動的導航（AID 跳文與返回、文章快捷搜尋）`active` 期間，redraw 的 held 分支把**會畫成格線的幀**
    （functionMode 原生鏡像、空頁防黑、原生分支）留著不畫：畫面與字級、寬度維持原狀，inline 預覽記住的高度
    也不會被 `notifyLayoutChanged` 清掉。列表好讀視窗與累積長頁照常畫。
  - 導航結束（owner 的 `active` 由真轉假，每條結束路徑都經過那個 setter）呼叫 `view.navigationEnded()`：
    有留著的幀就補畫一次；PTT 先送來新幀則由那一幀整頁重畫。
  - Navigation holding follows the global easy-reading setting on supported sites,
    including a fresh main menu or dashboard before the first article has enabled
    its reading view. The article flag is not the application's mode switch.
    Board-entry skipping also owns navigation: its notices stay behind the loading
    state, and only the destination's presentation releases that state. Ending or
    cancelling the skip requests a repaint of any held frame.
  - Before an idle list takes over, `ListSession.awaitingPresentation()` and
    `BoardListSession.awaitingPresentation()` query their normal settled-frame
    transitions without running their actions. The view holds a recognized,
    eligible first frame instead of briefly rendering its native grid; the usual
    settle still owns seeding, key sending and presentation. Prompts, unsupported
    lists and ongoing operations keep their existing handling. Coverage includes
    fresh menu/dashboard entry, favorites and easy reading off in
    `mobile_easy_reading_entry.offline.spec.js`.
  - 第一次開文章時列表是 `frozen`、文章好讀還沒接手（`useEasyReadingMode` 為假）：凍結的列表視窗留到好讀
    接手為止（`_listBufferFrame`），文章的第一頁不會先以格線出現。
  - 讀者自己在文章裡按的 prompt 鍵：#160 之後只有說明與回應（工具列回覆鈕、說明鈕）進 functionMode 鏡像原生，其他送出未呈現指令的工具列鍵被拒絕並顯示提示。好讀關閉時一律照原生畫。
  - 守護：offline `mobile_er_geometry.offline.spec.js`（搜尋、開文、AID 跳文、返回：cell 大小與頁寬零變化、
    `notifyLayoutChanged` 零次）。

## Phase 3：好讀文章換行版面（`term_view.reflow`）

- CSS `.main.mobileReflow #mainContainer span[type="bbsrow"]`：`pre-wrap` ＋ `overflow-wrap: anywhere`
  （ID 選擇器壓過 `#mainContainer > span` 與合併塊的 `pre`）；`.easyReadingImg` 上限改 100%。不宣告 `user-select`。
- 閱讀位置：`view.currentLineIndex()`（AID 回跳／deep link 記錄）與 `view.pageRowTop(row)`
  （`nextScrollRestoreStep` 的 `targetTop`）在 reflow 下量 `srow` 節點，格線版面維持 `scrollTop/chh`。
- 滑鼠：`resolveMouseRegion({ reflow })` 對 pageState 3 早退 NONE（左側退出帶、邊緣翻頁全關），
  `resolveMouseGates({ reflow })` 關 `clickRange`／`edgePaging`（推文者高亮退回整列可點）。
  元素層（連結、圖片、`a.fnKey`、合併按鈕）不受影響。右鍵選單的推文者黑名單在 reflow 下整列都算 id 區。
- Drawings (ANSI art, box frames, tables) are not wrapped: see "Drawing blocks" below (#295; this replaces the earlier accepted
  behaviour of letting them fall apart). `#easyReadingLastRow`（footer overlay）只改寬度不換行，超出視窗寬的部分被裁。

### Drawing blocks (`js/drawing_block.js`, #295)

Owner decision: a drawing in the phone's article is shrunk to the screen width, not wrapped. Its rows are drawn on PTT's
80-column grid with the terminal's font face, at a cell that fits 80 columns in the page width (as an animated board entry screen,
`mobile_layout.gridCellPx`, #292). Prose, long URLs and comments keep wrapping at the reading size.

- The rule, `drawingBlocks(lines, fitCols, { from, to, skip })` (pure, unit `drawing_block.test.js`), errs towards leaving
  prose alone:
  - A row is a drawing row ("strong") when its drawing cells (a background colour, or a U+2500–25FF box, block or
    geometric-shape character) are at least 4 columns and a quarter of its span; or when it is in a table: 3 or more
    consecutive rows whose gaps of 2+ spaces line up in 2 or more places.
  - A row with any background colour or box/block character ("weak": a frame's inner row, a highlighted word) joins only
    a run that has a strong row. Up to 2 blank rows join two drawings; blank rows at either end are left out.
  - Rows the article draws otherwise end a block: comments (`pusher`), merged and hidden rows, `trailingBlank`, the header
    (`articleMetaKind`).
  - A block is drawn small only when one of its rows is wider than `fitCols` (it would wrap at the reading size); a
    drawing that fits keeps the reading size. One cell for the whole block, so its columns stay aligned.
- Geometry: `term_view._setDrawingCell` (from `setTermFontSize`, so rotation and text zoom redo it) sets
  `view.drawingCols` = `drawingGeometry().fitCols` and the vars `--drawing-cell` (px) and `--drawing-text`
  (`textFontPx(cell)`, undoing Android text zoom) on `.main`; off the article both are removed and `drawingCols` is null.
  Stack layers copy `.main`'s style, so they carry the vars.
- Annotation: `enhance.drawingCols` (only with `reflow && stableRows`; in `annotationsKey`) makes `computeAnnotations`
  (PAGE_READING) mark a block's rows `drawing: true` (`markDrawingRows`). The marked objects are cached per row so a page
  appended below keeps their identity and nodes. The block's `open` row (where rows appended below could still extend
  or create a block) is part of `annotationFrontier`, so the incremental path recomputes from there
  (`screen_annotations_frontier.test.js` "drawing" set).
- Render and CSS: `screen.js#_renderRow` adds `.drawingRow`; main.css gives it `white-space: pre` at `--drawing-text`, and
  its `.wpadding` / `.hpadding` the cell's width with `!important` (over `fixedResize`'s inline widths). The row keeps
  its node contract (`srow`, `.wpadding`), so the reading record, `pageRowTop`, links and long-press work as on any row.
  `syncTextScale` measures a row that is not `.drawingRow`.
- Desktop: `drawingCols` is null, nothing is marked; the golden output is unchanged.
- Not covered: a modern-format comment's `│` body rows are not skipped explicitly (they are only weak, so they never form
  a block alone). Real-device font metrics are not checked by CI.
- Guards: unit `drawing_block.test.js`, `drawing_row_render.test.js`, `screen_annotations_frontier.test.js`; offline e2e
  `mobile_drawing_block` (one line per drawing row at the drawing cell, aligned frame edges, no horizontal overflow,
  colours kept, prose and comments unchanged, reading record and paging through the block).

## 長按選單與選取模式（觸控 contextmenu）

Chromium 長按**先選字、後發 contextmenu** ⇒ 事件到時選取必不為空。`context_menu_items.menuTargetFlags`
的 `touchLongPress`（`isTouchContextMenu`：`pointerType === 'touch'`，退回 `sourceCapabilities.firesTouchEvents`）
讓 `normalEnabled` 不看選取（黑名單／前已讀後未讀／貼上照出）。

使用者定案：長按的兩種用途用工具列「更多 → 選取模式」開關切，**預設關**。狀態 `App.mobileSelectMode`（runtime、不存，
唯一寫入點 `setMobileSelectMode`，body class `mobileSelectMode`，非手機恆關）。
- 關：開我們的選單，並 `removeAllRanges()`（`shouldClearTouchSelection`）⇒ 不留原生選取把手，複製類項目不出現。
  對象（黑名單／前已讀後未讀）仍是長按位置，與桌機右鍵同一條路徑。CSS 另加 `-webkit-touch-callout: none`。
  - **清之前先記下長按選到的詞**（`longPressWord`）當外部搜尋的關鍵字（`external_search.externalSearchQueryFor`）：
    不記的話外部搜尋只看「現在有沒有選取」⇒ 手機永遠叫不出來。長按選詞是瀏覽器斷詞（中文 ICU 字典、數字整串）。
  - **複製推文**：長按推文卡片給「複製這則推文」（合併塊另給「複製整段推文」），文字由
    `render/comment_card.commentCardCopyText` 直接讀卡片（每則一個 bbsline）。理由：內容從卡片左緣起、第一個字貼著
    螢幕邊，選取把手拉不過去（還跟系統邊緣返回手勢搶）；推文右移會讓一行放不下，不採用。出現條件＝預覽算得出來，
    不看連結／選取旗標（`context_menu_items` 的 `copyComment`／`copyCommentAll`）。桌機沒有卡片 ⇒ 不出現。
  **不用 `user-select: none` 擋選字**（終端機祖先禁用，`css_user_select.test.js`）。
- 開：`contextMenuDisposition({mobile, selectMode})` 回 `'native'`（排在 swallow 之後）⇒ 不 preventDefault，
  Chrome 原生選取把手＋複製工具列。關掉時順手清選取。
  **只看模式、不看事件來源**：Android Chrome 拖完選取把手放手會再補發一次 contextmenu
  （`RenderWidgetHostViewAndroid::ShowContextMenuAtTouchHandle` → Blink `EventHandler::ShowNonLocatedContextMenu`），
  事件是 `pointerType:'mouse'`、`pointerId:1`、`firesTouchEvents:false`，沒有觸控標記。舊規則「觸控＋選取模式」
  讓那次開出我們的選單、原生複製工具列被吃掉。代價：手機版面接滑鼠、選取模式開時右鍵也走原生（使用者自己開的模式，接受）。
  選取模式關的路徑不受影響：長按後已清選取 ⇒ 沒有把手 ⇒ 不會有那次補發。
- 守護：unit `context_menu_disposition.test.js`；offline e2e `mobile_reflow`「長按選單」describe：
  - 補發那次用**真的 ContextMenu 鍵**（CDP `Input.dispatchKeyEvent`，vk 93）當替身：桌機的 ContextMenu 鍵走同一個
    `ShowNonLocatedContextMenu`，事件形狀相同（實測 `mouse|1|false`）。
  - 滑鼠右鍵＋有選取走 `page.mouse.click(..., { button: 'right' })`。
  - 觸控長按**仍是手捏** `PointerEvent('contextmenu', { pointerType: 'touch' })`：CDP 觸控長按
    （`Input.synthesizeTapGesture` duration 900／`dispatchTouchEvent` 按住 1.2s）在桌機 Chromium
    （headless shell、new headless、headed 皆然，Pixel 7 模擬）只產生 pointerdown/up、**不發 contextmenu**
    （CONFIRMED，Windows 本機）⇒ 拿它斷言「選單 0 個」是假陽性。
  - 真長按序列＋拖把手＋原生 Copy 工具列：Android 模擬器 e2e `tests/e2e/android/select_mode.android.spec.js`
    （`yarn test:e2e:android`，`docs/android-e2e.md`）。補發事件形狀在真 Android Chrome 上 CONFIRMED，替身前提成立。

## 一鍵登出（`logout_session.js`）

**不可以 `conn.close()`**：server 端 utmp 不會當下清掉，帳號卡在線上。走 PTT 正常流程，server 自己關線。
- pttbbs：`menu.c:1354` Goodbye（level 0、主選單唯一 G）；`menu.c:566-581` 主選單上 ← 只移游標到 G；
  `xyz.c:59-85` `getdata` 確認「您確定要離開…(Y/N)？[N]」（LCECHO，要 `y\r`）→ `vmsg` 停留時間（未註冊：
  「尚未完成註冊程序。」）→ 任意鍵 → `u_exit`（`mbbsd.c:187-209`）close fd。
- 序列（CommandQueue，一次一鍵、內容確認）：逃回主選單（每步 `resolveDismiss`：輸入欄 ^C／pressanykey 空白，
  否則 ←；畫面沒變或超過 `MAX_ESCAPE_STEPS` 停手）→ `G\r`（expect 確認列＋游標在輸入欄）→ `y\r`（expect
  pressanykey）→ 空白（`probe:false`；再遇 pressanykey 最多補 `MAX_FINAL_KEYS` 次）。認不出的畫面一律停手、不盲送。
  每一步（含最後等 server 關線）的時限就是命令佇列的：PTT 沉默 4.5 秒，或一直送別的東西 30 秒；登出沒有自己的計時器（慢不算失敗，#446）。
- 前置同 `aid_navigation._begin`（autoLogin.stop、好讀 functionMode、兩個列表 session beginExternalNavigation）；
  `serialized_op_gate` 期間吞使用者鍵。完成判定：`App.onClose` → `logout.onConnectionClosed()` 為真 ⇒
  `ConnectionAlert loggedOut`（藍色「已登出」＋重新連線，不跑連線失敗診斷）。
- 守護：unit `logout_session.test.js`（byte 序列＋停手條件）。live e2e 不跑（會斷掉共用登入 session）。

## 推文卡片（`render/comment_card.js`）

換行版面下推文列原樣 pre-wrap ⇒ 時間前的補位空白先折行，時間跑到下一行左邊。
- 旗標 `enhance.commentCards` ＝ `term_view.reflow && stableRows`（寫在 `_renderScreenLines` 的 base 物件，
  不可寫進凍結的 `STABLE_ROWS`），進 `annotationsKey`。桌機 golden 不經過。
- 切換點兩處：`screen.js#_renderRow`（單列）與 `_buildRowNode` 的 `mergeCommentRun`（合併塊不經 `_renderRow`）。
  區段來自 `comment_merge.commentContentCells`／`buildMergedCommentChars` 的 `tailStart`／`timeStart`；
  認不出推文形狀 ⇒ 退回 buildRow。
- 版型兩段（使用者定案：作者與推文分開，推文吃滿寬、合併推文看得出同一人；配色照 PTT 原色）：
  `.commentCardHead`（flex 一行：`推/噓/→`・id（原PO `.commentByAuthor`，太長省略號）・`.floorBadge[data-floor]`・
  `.commentCardMeta`（IP＋時間，`margin-left:auto` 靠右、全字級不淡化））→ `.commentCardText`（block 滿寬；以原欄號餵
  LinkSegmentBuilder，連結／AID／預覽照舊）。不畫冒號。
  builder 的 div 與空預覽 div 在卡片內收成行內；合併塊第二則起以 `div:empty + bbsline::before` 換行。
  內容暗黃 `.q3` 在卡片內提亮為 `#990`（＝網頁版 `.f3`），`:not()` 讓出上班模式／游標列加亮。
- 分隔線是卡片底部的 inset box-shadow。推文區塊行距（`.commentSpacing`）在卡片上改成上下對半的 padding，不用
  margin-top：否則線下方比線上方多出整段間距。「新推文」那張保留 margin-top 畫小字。守護：offline e2e `mobile_reflow`
  「separators between comment cards」。
- 契約：外層 `span[type=bbsrow][srow][data-pusher][data-pusher-col]`（`.commentSpacing` 直接子選擇器、長按黑名單），
  標頭與內容每行都是 `[data-type=bbsline][data-row]`。
- 守護：unit `comment_card.test.js`；offline e2e `mobile_reflow`「手機推文卡片」。

### 文末補白收起
- 成因：文章短於一頁／末頁時 pmore 把 EOF 之後的列清成空白，`pageLines` 照收 ⇒ 推文區下方一大塊空白。
- `computeAnnotations`（PAGE_READING、`commentCards`）把「最後一列非空白之後」的空白列標 `trailingBlank`（只寫 result、每幀新物件）；
  `screen.js#_renderRow` 收成 `buildCollapsedRow(row,'articleTrailingBlankRow')`。內文中間空白不動；長出新內容 ⇒ 標註參考變 ⇒ 放回。
- 守護：unit `article_trailing_blank.test.js`。

## Phase 4：列表卡片（`term_view.listCards`）

- 只換 body 列：`render/screen.js#_renderRow` 在 `enhance.listCards`（＝ `'article'`／`'board'`，由
  `listScroll.kind` 帶）且列在 `[bodyStart, lines.length-1)` 時改走 `render/list_card.js#buildListCard`；
  header（`[0,bodyStart)`）與 footer（末列）收起（Phase 8，`render/collapsed_row.js`）。
  `listCards` 進 `annotationsKey`（同一批列物件切換卡片模式要整批重建）。
- 版型（欄位按 **cell** 切，出處見 `list_card.js` 檔頭；`CARD_LAYOUT` 每行 lead｜main｜end 三段 flex）：
  文章列表＝推文數 [9,11)｜標題 [29,80)／（左欄留空）序號・作者 [17,29)｜標記 [7,9)・日期（靠右，照 JPTT，#60）；看板列表＝未讀 [8,10)｜板名・類別
  ｜人氣／◎敘述｜板主・序號。lead 左欄兩行同寬上下對齊（推文數加粗）。顏色全照原列（使用者定案：桌機／手機同 PTT 原色）。
- **卡片固定高 `LIST_CARD_ROWS`=3 × chh（px，`--cell-h`；不可用 em：Android 文字縮放下字級寫成 chh ÷ textScale，em 跟著它短少，點擊與捲動整批錯位）是承重條件**：`list_scroll.js` 的位置↔scrollTop 是純乘除。
  The two content lines (`LIST_CARD_LINES`=2; title 1.3em, metadata 1.1em) and their spacing live inside a full-height, border-box `.listCardBody` with `padding-block`. Separators use inset box-shadow; margins and borders must not increase the fixed height. `list_card_css.test.js` protects this geometry.
  次行（`.listCardMeta`）只縮字 0.8em、**不自帶 opacity**（會與已讀低亮疊乘，同支測試守）。兩個 session 的 `_rowHeight()` ＝
  `chh × listRowSpan(listCards)`；`_pageRows()`（PgUp/PgDn 一次翻幾筆）＝ `mobile_layout.listFillRows`；
  `_bodyRows()` 仍是 server 的 p_lines（抓頁單位），**不可**跟著換。
- **短清單補白筆數＝`listFillRows`（一屏放得下的筆數），不是 bodyRows**：`term_view.build{,Board}ListWindowLines` 的補列與
  session `_maxScrollTop`／`applyScrollAfterRender` 傳給 `maxScrollTopFor` 的 `bodyRows` 同源。照 bodyRows 補，卡片 43×3 列
  ≫ 視口 47 列 ⇒ 清單下方一大塊捲得到的空白。組視窗跑在 `_syncMobileSurface` 對帳之前 ⇒ 卡片旗標取 `_listCardsThisFrame()`
  （＝是否手機），不讀上一幀的 `listCards`。守護 `list_card.test.js`、`board_list_accumulate.test.js`。
- **視口幾何單一真相源 `mobile_layout.listViewportGeometry({rows, headerRows, cards})`**：桌機＝header 下 `rows-4` 列；
  卡片＝`bodyTopRows:0`、`viewportRows: rows`（header／footer 收起）。消費端三處必須同源：`term_view._renderScreenLines`
  的 `listScroll.viewportPx`（對帳**之後**算）、`App.clientToPos`、兩個 session 的 `_pageRows()`。
- **採用原生落點（進板 `_seedAnchors`／回 buffer `_resumeBuffer`／看板列表 `_adoptLanding`）**：錨＝原生頁頂端
  只在桌機成立（一屏＝一頁）；卡片一屏只放 `_pageRows()` 筆 ⇒ 落點後第一次 `applyScrollAfterRender` 用
  `list_scroll.landingTopPos` 把原生頁底貼齊視口底、但游標不得出頂端（`_landingFit`／`_landingLastNum`，一次性；
  待還原閱讀進度 `_pendingViewport` 優先）。在 apply 才算是因為 seed 當下 `listCards` 可能還沒對帳。守護 `list_session.test.js`／`board_list_session.test.js`「手機卡片：採用原生落點」。
- 契約保留：`span[type=bbsrow][srow]`、`data-list-author/-title`、`.listCardBody[data-type=bbsline][data-row]`
  （游標底色的 class 下在這裡 ⇒ 整張卡片上色）。
- Taps: `App.clientToPos` divides by card height (`listRowSpan`). With list cards, `App.mouse_click` skips exit strips and edge paging and calls the session's `onMouseClick(row, LIST_TITLE_COL_START)` for a card body. **The body fills the whole card, including padding beside its separators** (`mobile_layout.isListCardBodyTarget`). Space outside cards does not fall through to coordinate-based opening; the footer branch of `clientToPos` is disabled, as are column-based regions in `term_view.listEdgeRegion` and `onListMouseMove`. Leave through the key panel's left arrow.
  The same full-height body is used on a revealed list layer, so separator-adjacent taps work during handoff too. Empty filler rows remain inert through the session's entry lookup.
- **卡片的游標底色變動只搬 class、不准重畫**（`render/screen.js#setCursorHighlight`：listCards 下一律走快路徑，
  **含「從沒有底色到有底色」**——NO_HIGHLIGHT 的 col 是 0、卡片底色的 col 是可點起始欄，只比 col 會漏掉這一下；
  卡片本體不吃 col，`_toggleRowClass` 在卡片只掛 `.listCardBody`，與重畫的 DOM 一致）。理由：tap 的相容事件是
  mousemove→mousedown→mouseup→click，Chromium 的 click 只發給 mousedown／mouseup 期間還在 DOM 上的節點；
  mousemove 沒追到 hover 時（例：畫面有選取）改由 `App.mouse_up` 搬底色 ⇒ 重畫換掉手指下的卡片 ⇒ click 不發
  （症狀：底色移過去了卻沒開文，再點一次才開）。守護 `list_card.test.js`（比節點身分，`toEqual` 只比結構會放過）、
  `mobile_list_cards`「畫面上有選取時 tap 卡片」「畫面沒有底色＋有選取時 tap 卡片」。
- **tap 留痕**：debug 錄製中，卡片模式的每一下 tap 在 `App.mouse_click` 記 `listTap`（outcome＝card／not-card／
  selection／modal／aid-navigation），session 忙碌吞掉時記 `listSession.clickBusy`。「點了沒開文」再出現時，
  錄製檔用 `yarn debug:screens` 看那一下的 outcome 就知道擋在哪一層。
- 長按選單的黑名單在 listCards 下**不分區域**：整張卡片＝同一組，作者與標題選項一起給
  （`context_menu_items.listBlacklistTargets`；依落點分段時作者那一小段手指按不中，選項全不出現）；「前已讀後
  未讀」用 `clientToPos` 的列號（已是卡片座標）。
- 手機字級＝pref `mobileFontSize`（預設 16，與桌機 `fontSize` 分開；設定頁「手機字級」下拉 12～28 偶數）。
  `mobileTermGeometry({ fontPx })` 用它取代 `MOBILE_ROW_FONT_PX` 算 rows 與 article／list 的 chh；
  `normalizeMobileFontPx` 把同步來的怪值夾回範圍、奇數進位成偶數（同 `calcTermSize`）。只有改這個設定那一下
  會重送 NAWS（`onPrefChange` 值沒變就不重套）；選單大按鈕（`MENU_CARD_PX`）寫死 px，不跟它走。

## Phase 5：選單大按鈕（`term_view.menuCards`）

- 判定：`menu_items.isMenuScreen`＝pageState 1、標題不是 `看板列表`／`分類看板`，且（標題 `MAIN_MENU` 或末列
  `string_util.parseListRow`＝`menu.c#show_status_bar` 的指紋，新舊格式都吃，與 setPageState 判子選單同一支）
  ⇒ 主功能表與所有 domenu 子選單（個人設定、私人信件、聊天、系統資訊、娛樂、名單…含巢狀）一致。
  分類看板根目錄也用 show_status，靠標題排除。選單項＝`parseMenuItemRow`（列文字形狀，快捷鍵可為數字如 `(2)FA`，
  依據 `mbbsd/menu.c#menu_renderer`／`stuff.c#cursor_show`，見檔頭）。
  同一組判定也讓桌機的 ANSI 圖區不可點、不上底色（`mouse_regions` case 1 的 `menuScreen && !menuItemRow`）。
- 幾何同 grid（chh 塞滿寬、rows 不變、不重送 NAWS）。`setTermFontSize` 在 menuCards 下改用
  `mobile_layout.mobileMenuLayout`：`.main` 撐到可視高（扣 inset）貼頂；不夠高退回格線規則，超出由 `.main` 捲動。
- 渲染：`render/screen.js#_renderRow` 在 `enhance.menuCards`（進 `annotationsKey`）時，選單項 →
  `render/menu_card.js#buildMenuCard`（高 `MENU_CARD_PX`=44、字級 16px，寫死 px 不跟 chh；CSS 一致由
  `menu_card.test.js` 守）；整列空白 → `buildMenuBlankRow`；第 0 列（標題）與末列（`show_status_bar`）→
  `buildCollapsedRow`（Phase 8；末列是 prompt 時 `isMenuScreen` 不成立，收不到它）。
  兩者都只看該列自己 ⇒ dirty-row patch 的列獨立前提不破。按鈕文字**不走 LinkSegmentBuilder**（`.wpadding`
  被 `fixedResize` 改成 chh 寬會疊字）。`#cursor` 在 `.main.mobileMenu` 下隱藏（row×chh 座標對不上）。
- 點擊：`App.mouse_click` 在 `view.menuCards` 下以 DOM 目標取列（`mobile_layout.menuCardTargetRow`，
  `data-menu-row`），走 `App._sendRowEnter`（與 ACT_ENTER 同一份「↑↓ × delta ＋ \r」）；按鈕外什麼都不送。
  `resolveMouseRegion({ menuCards })` 早退 NONE（觸控 tap 的相容 mousemove 不在錯的按鈕上底色）。
- 守護：unit `menu_items`／`menu_card`／`main_menu_mouse`／`mouse_regions`；offline e2e `main_menu`（桌機 hover／點擊）、
  `mobile_main_menu`（按鈕高、真 tap 送鍵）。素材是合成畫面 `tests/e2e/helpers/main_menu.js`。

## Phase 6：App Bar（`components/MobileAppBar`）

- 標題純函式 `mobile_app_bar.appBarFromFacts(facts, {pageState, articleTitle, articleBoard, articleTime, articleByline, prev})`，與底部導覽同一次計算
  （`mobileToolbarContext` 的 `appBar` 欄位、`sameToolbarContext` 一併比）。判斷順序：pageState 3 → article（`view._articleTitle`，
  與 `_articleAuthor/_articleBoard` 同一個檔頭事件記；副標＝看板）；文章列表（listOwner 或 `boardListContextKind==='article-list'`；
  row 0 是 `【板主:x】` ⇒ 必須先於 menu）→ `parseBoardName`；看板列表 → row 0【X】；其他 row 0【X】（`screen_titles.parseHeaderTitle`）→ menu；
  都不是 ⇒ 沿用 prev（不閃）。
- A board's title row (`isBoardTitleRow`: 【板主:x】 or 【徵求中】) under a prompt or a message box is that board's list, never
  a menu.
- **The page's bars during a run** (PR #489): while the app keeps the reader's page on screen and drives PTT elsewhere (a jump by
  article code, a route back, a board search, an operation over an article), the App Bar and every toolbar entry stay that
  page's, the entries greyed in their slots (a tap shows the run's busy hint), until the run ends or the connection closes. PTT's screens in between are not the page shown.
  `term_view.keepsPage()` (the last frame was held for a run over the page) decides; `mobile_toolbar.heldPageContext` builds
  the context (`held`), for `ArticleHold.run` too; `term_view.navigationEnded` computes the bars again. A new kind of run
  belongs in `term_view._runOverPage`. A list held after a failure (`listSession.failed`) keeps its bars too, ungreyed,
  whatever PTT shows by then (`failedListContext`). Guarded by `mobile_run_page_bars.offline.spec.js`, which records every state
  (`tests/e2e/helpers/page_bars.js`), and `tests/unit/mobile_toolbar.test.js`.
- A gem directory (a board's digest, #325, docs/easy-reading.md 「看板文摘」) is a list of its own: title 「文摘」 at the
  digest's root and a nested directory's own title (its ◆ dropped), the board as subtitle (`gemBar`). The row 0 title
  that `mailAlert` replaces with 你有新信件 comes from the stack's record of the directory opened (`opts.gemTitle`).
- The new-mail hint is not part of `appBarFromFacts`, and is the inbox bell alone (no 新信件 text badge): the bell
  (`MessageInbox`, `data-new-mail`, aria-label names the new mail) flashes from its resting white to bright yellow
  (`inboxBellFlash`; `prefers-reduced-motion`: steady yellow). It reads the inbox's mail state
  (`message_inbox` `state.mail`, docs/message-inbox.md) live, so no copy of the App Bar kept with a live layer, a held
  article or a page over the screen can show an old one (#325). It shows on every screen, articles included, and
  whether or not the inbox is on. Guarded by `mobile_mail_easy_reading.offline.spec.js` ("the App Bar new-mail hint"),
  `tests/unit/mobile_app_bar.test.jsx` and `tests/unit/message_inbox.test.js`.
- Articles show three lines (#66, the owner's decision): the title; the author ID with nickname (the 作者 row
  without its board field, `view._articleByline`); the board on the left and the time on the right (the header's 時間
  row as PTT shows it, `view._articleTime`). Lines 2 and 3 use the subtitle style (12px, line height 16px). Other
  screens keep their one or two lines. The byline and time are written together with the article context below.
- 「目前這篇」（作者／看板／標題）只准成組寫（`term_view._setArticleContext`）。逐幀規則 `comment_parse.articleContextFromScreen`：
  有檔頭 ⇒ 設；首頁（`第 01~`／舊式狀態列第 1 頁）卻無檔頭（進站系統公告等）⇒ 清空；其餘沿用。離開文章 ⇒ App 的 screenSettled
  依 `shouldClearArticleContextOnSettle` 整組清空（例外：functionMode／跳行修補／pageState 5）。守護 `tests/unit/article_context.test.js`。
  debug 錄製有 `article.context`／`appBar` log（起點補一筆、之後只記變動；info 字串照樣 redact）。
- Articles without a header (#77): an author can remove the header rows, so the first page starts with the body. Its
  list row is its identity (`comment_parse.articleContextFromListRow`: title with the Re:/Fw: its mark stands for, the
  board, the author ID as byline), handed over once the article shows (`term_view.adoptListRowContext`). Its post time
  comes from its AID (`aid_codec.aidPostTime`): the file name's timestamp is the moment the header's 時間 would have
  been written. The same first page drawn again keeps both (`_rowContextTop`, its top rows); a header or another
  headerless first page replaces them.
  - A headerless first page is noticed on any frame (`term_view._headerlessTop`), not only on a settled one: easy
    reading already running pages on within the 50 ms settle window, so a long article opened again first settles on
    a later page.
  - Opens that know their row pass it: the easy-reading list, AID and number opens (`aid_navigation._enqueueOpen`,
    cursor row, with the time when the open had an AID), and far same-thread jumps (`HiddenArticleRoute._open`).
  - The article's own AID line, read by easy reading (`aid_navigation.findLocalPostAid`), gives the time at no cost.
  - Otherwise `headerless_reopen.js` reads what is missing out of sight: on a settle of a headerless article without
    its row or time, after a screen on a board or with the row's board, it covers the article, sends `Q` (the post
    info box gives the AID; leaving it redraws the list with the cursor on the article), reads the cursor row and
    opens the article again at the reader's row (reading record `headerless-reopen`): three round trips, each article
    once (`reopenStep`). With no board before it (a notice after login) the App Bar keeps its default title.
  - A gem item (#325) is never read that way: gem.c's pager has no post info box, and the item is a copy read over its
    directory (`list_session.gemArticleShown`). One whose file starts with no header (PTT prints its first line as body
    text) shows as it is; opened from its card, the card's row is its identity (`gem_list.gemItemContext`: its title
    on the gem area's board), so the App Bar shows that title and the item stacks over its directory. Reached by f/b it
    has no row, and the App Bar shows its default title.
  - A step that fails its check holds the article (#193, `article_hold.js`, as for a far same-thread jump in
    `docs/thread-jump.md`): the message 「無法讀取文章資訊，重新整理以重試。」, a bug event, keys wait, and pull-to-refresh
    retries from what PTT shows. On the article itself, it is presented and repainted, and the failed article is tried again
    on that settle. The native screen never shows.
  - Guarded by `tests/e2e/offline/mobile_headerless_article.offline.spec.js`, `tests/unit/headerless_reopen.test.js` and
    `tests/unit/article_hold.test.js`.
- **Operations over the article** (#209): copying the article's link (`Q`), a long comment, a jump by article code and
  logging out drive PTT through native screens. `ArticleHold.run(source)` keeps the article on screen meanwhile (every
  grid frame, the list on the way included, is held) with its bars ("The page's bars during a run", above); `done` lands back at the reading position,
  `fail` holds the article with the cause, as above. A failed logout keeps the article with 「登出失敗：…，重新整理以重試。」.
  Replying runs the same way from the compose page (#208, `docs/compose.md`). Guarded by `tests/e2e/offline/mobile_article_operations.offline.spec.js` and
  `tests/unit/article_hold.test.js`.
- **無返回鍵**（使用者定案）。AID 跳文的「返回原文」不屬 App Bar：是浮在 App Bar 正下方置中的 `components/AidBackButton`（桌機共用，見 `docs/easy-reading.md`「返回原文」UI）；**不可放底部**（會被工具列蓋掉，回歸守 `mobile_app_bar.offline.spec.js`）。事件規則同工具列（mousedown preventDefault＋stopPropagation）。z-index 150（低於 Mantine overlay 200）。
- **點標題捲回頂端**（pref `mobileAppBarScrollTop`，預設開）：`app_bar_scroll_top.scrollContentToTop`，只綁在標題塊
  （收件匣鈴鐺不算）。捲動對象：首頁儀表板開著 ⇒ 它的容器；卡片列表視口在 DOM 上 ⇒ `screen.scrollListTo(0)`
  （**不可直接寫列表視口的 scrollTop**：頂端保留區會被算進去，平滑動畫也會被保留區重設殺掉）；其餘 ⇒ `view.mainDisplay`。
  自己不送鍵；列表捲到頂後照平常往上捲的規則補頁。reduced-motion 直接跳。守護 unit `app_bar_scroll_top`、offline e2e `mobile_app_bar`。
- Geometry: height `MOBILE_APPBAR_PX` (64 = 22 + 16 + 16 + 5 above and below; #66 raised it from 48 for three lines)
  plus `--safe-top`. It shows on **every screen**, so rows do not depend on the surface and no NAWS is resent. The
  components right under it (`AidBackButton`, the home dashboard, the inbox panel) and `PageTopAlert`'s mobile
  margin-top follow the 64px. The top edge goes through `term_size.termLayoutOffsets({topInset})` (0 = the desktop
  value), `mobileMenuLayout({topInset})` and `view.setTopInset`.
- Article easy reading and list cards sit **flush under the App Bar** (`mobile_layout.mobileFillLayout`).
  `termLayoutOffsets` centres `chh*rows`, so the height left after rounding to whole rows (about 5–13px) showed as a
  black strip under the App Bar. Both surfaces scroll in their own scroll viewport, so `.main` runs from the App Bar
  down to the bottom inset. The card viewport takes the whole height between the two bars (`view.mobileRowsPx`,
  written by `App._applyMobileGeometry`; `term_view.listCardViewportPx`), and `App.clientToPos` maps taps over the same
  range. A short card list is padded to that height (`listScroll.tailPx` → `--list-tail` on `.listBodyView::after`):
  otherwise a scrollTop write past the top reserve is clamped and the list lands lower than its reading position
  (seen when Back reveals search results). The key panel shortens both from below without moving their content
  (see "The key panel shortens the visible area" above). Grid surfaces (native PTT screens) stay centred. Guarded by `mobile_app_bar.offline.spec.js`,
  `mobile_list_cards.offline.spec.js` and `mobile_stack_search_results.offline.spec.js`.

## Phase 8：收起終端機標頭／狀態列

- 共用 `render/collapsed_row.js#buildCollapsedRow(row, cls)`（`.mobileCollapsedRow` display:none，bbsrow/srow/data-row 契約保留）。
  `_renderRow` 三個分支都只看列號＋該列文字 ⇒ `annotationsAreRowIndependent` 不動；桌機 golden 不經過。
  - listCards：`row < bodyStart || row === last`（視口幾何見 Phase 4）；menuCards：第 0 列與末列。
  - Article easy reading (`enhance.commentCards`), the first `ARTICLE_META_MAX_ROWS` (5) rows, in
    `render/article_meta_card.js`: pmore's `_fh_disp_heads` rows (作者/標題/時間/轉信) and the full-width `─` rule are
    all collapsed, class `articleMeta--<kind>`. Since #66 their facts are in the three-line App Bar instead of header
    cards; rows of another shape render as usual. A long
    title shows only as the App Bar's truncated first line. Whole-article copy reads the buffer, so the header is still
    copied; the desktop still shows the header.
- 好讀 footer `#easyReadingLastRow`：reflow 下 `display:none`（`_mirrorStatusRowToFooter` 與 `setMobileSurface` 切換時）。
  好讀累積頁底部 1em padding 仍在（無害）。
- `term_view.pageRowTop` 跳過 `offsetParent===null` 的列（收起列 offsetTop＝0 會把閱讀位置還原拉回頂端）。

## Phase 9：Bottom sheet（`components/MobileSheet`，Mantine Drawer position bottom）

The control under the finger when it goes down is the one that runs, in every
sheet: menu items, buttons, links, labels (the search kinds) and checkboxes. The
200 ms slide in, or contents that arrive meanwhile (a Pixiv result), can move
another control under a still finger before Chromium synthesizes its click.
`MobileSheet` preserves ordinary native activation and redirects only a mismatched
touch click to the original connected, enabled control; when that one is disabled
or gone, nothing runs. Movement beyond 10 CSS pixels, pointer cancellation or
another contact cancels the action; a later contact starts fresh. It never
activates on pointerup, so native scrolling and long-press suppression remain in
charge. Mouse, keyboard and text fields keep their existing behavior, and so does a
touch that goes down between controls. Real-input coverage lives in
`mobile_sheet_tap.offline.spec.js`.

Sheet contents restore terminal focus after they unmount, including after an exit
animation. Restoring on close alone can leave focus on the outgoing input until
it disappears. The core focus gate still preserves another open modal or an
explicitly focused keyboard control; restoration does not depend on mouseover.

- 用在：「更多」（`MobileToolbar` 自己持有，`panel==='more'`）、長按選單（`ContextMenu` 在 `useMobile` 時畫 `ContextSheet`，
  項目清單 `ContextMenu/context_menu_entries.js` 與桌機 `DropdownMenu` 共用）、搜尋（`SearchModal` 的 `mobile` prop 換外殼）、
  長推文（`LongPushModal` 的 `mobile` prop）。
- **原則：鍵盤、選單不可擋住畫面上要互動的東西。**
  - 有輸入框的 sheet：送出鍵放 `footer` prop（`.mobileSheetFooter`，在捲動區外）⇒ 內容再長、鍵盤再高都點得到，
    不必先收鍵盤（實錄：置中 Modal 的送出鍵被鍵盤蓋住）。守 `long_push_modal.test.jsx`「手機版」。
  - 長按選單像原生浮動選單：**貼著長按的那一列浮出來**（手指移動距離短），且不蓋住它（選中文章外框才看得到）。
    `onContextMenu` 記 `menuAnchor`（`sheet_placement.menuAnchorRect`：`span[type=bbsrow]`／`[data-menu-row]` 的矩形，
    否則觸點 ±16px；另帶觸點 `x`），`floatMenuPlacement` 選上下較大的一側（同大往下），選單緣距對象 8px、左緣對齊觸點
    （右側放不下往左推）、寬 ≤280px、高度到視窗邊為止、內容捲動。`MobileSheet` 的 `float` prop 把 Drawer 改成絕對定位
    （`data-position="float"`、`data-float-side`），無拖曳把手（遮罩／返回照樣收）。量不到對象 ⇒ 退回貼底 sheet。
    收起時沿用開著時的位置（退場不跳位）。舊版「對象在下半部就貼頂」離手指一整個畫面遠，已廢。
    守 `sheet_placement.test.js`、`context_sheet.test.jsx`、`mobile_list_cards.offline.spec.js`。
  長按的 disposition／touchLongPress／清選取都在 render 前，**不動**。
- **外殼恆為暗色**（同 App Bar／底部導覽），裡面的 Mantine 元件也照暗色畫，不跟淺色主題：`.mobileSheet` 掛
  `data-mantine-color-scheme="dark"`，`MobileSheet#sheetDarkVarsCss` 用 Mantine 產 `:root` 變數的同一組函式
  （`defaultCssVariablesResolver`＋`convertCssVariables`）把暗色變數掛在 `.mobileSheet[data-mantine-color-scheme="dark"]`。
  元件 CSS 的明暗兩條規則特異度相同、先淺後暗 ⇒ 子樹裡暗色勝出（`mobile_sheet_dark_scope.test.js` 守順序）。
  沒有這層時淺色主題的指令面板選中項＝淺灰底配淺色字，看不見（`mobile_sheet.offline.spec.js`「淺色主題」）。
- 開著＝modal：每個實例 `setModalOpen('mobileSheet'+useId, opened)`。遮罩是一般 div、Drawer 在 portal ⇒ 點擊會到 window 的 App 滑鼠入口，
  **靠 modalShown 早退**才不會被當成點終端機。z-index 3000（蓋過工具列 2500）。
- 系統返回＝收起：開著時 `App.registerSheetDismiss(onClose)`；`history_back_guard#onPopState` 在送 ← 之前問
  `App.dismissTopSheet()`，true ⇒ 補 sentinel、不送 ←、不出逃生提示（接住原生返回，非模擬）。
- 拖把手（`[data-sheet-handle]`，`touch-action:none`）往下 > `SHEET_DISMISS_DRAG_PX`(80) 收起。
- Mantine 9 Drawer `size="auto"` 會解析成未定義變數 ⇒ content 被撐全高、內容貼頂；`MobileSheet.css` 明給 `height:auto`。
- sheet 裡的輸入框（搜尋）叫出的鍵盤不經 `softKeyboard`：`mobile_layout.overlayKeyboardInset` → CSS `--vv-kb-inset`
  （`.mobileSheetInner` padding-bottom），不碰終端機幾何。真機 `guess`。
- 新依賴只在 src 深處 import ⇒ 列進 `vitest.config.mjs` unit-browser 的 `optimizeDeps.include`（否則中途重新預打包、瀏覽器斷線）。

## Phase 10：系統整合

- `index.html` retains `viewport-fit=cover` and permits browser zoom. Its `theme-color` and
  the generated `manifest.webmanifest` use the shared background channels from
  `src/css/mobile_chrome_palette.css` through `scripts/mobile-chrome-assets.mjs`, in both
  development and production (`index_html_meta.test.js`).
- Shared chrome colors live in `src/css/mobile_chrome_palette.css`, loaded before component
  styles by `src/entry.js`. Surface and accent alpha values remain independent; the palette
  does not set a global color scheme. Settings keeps Mantine's scheme and PTT content keeps
  its own colors. `mobile_chrome_palette.test.js` guards against repeated literal colors;
  `mobile_chrome_palette.offline.spec.js` verifies dark and light schemes at narrow width.
- safe-area：`App._readSafeInsets`（探針元素的 `env(safe-area-inset-*)` padding）→ `mobileChromeInsets` → CSS `--safe-top/--safe-bottom`
  ＋終端機 inset；`mobileRowsHeight(h, safe)` 扣掉。APK 原生已 padding ⇒ env＝0（`docs/android-app.md` 第 8 點）。
- 等待進度條：`mobile_busy.busyNext`（action → 500ms 內真的 `conn.onDataSent` → pending → 300ms 後 shown → `screenSettled` 或 3s 逾時收）。A transaction of several round trips holds the bar from `App.holdBusy(true)` to `holdBusy(false)`, past settles and the timeout (far thread jumps, `docs/thread-jump.md`).
  action 只來自我們的 UI（`App.noteUserAction`：底部導覽 sendKey、選單大按鈕、列表卡片 tap）⇒ 列表本地捲動、實體鍵盤不亮。
  畫在 App Bar 底邊，reduced-motion 靜態。
- 點擊波紋 `src/js/ripple.js#installRipple`（main.jsx 開站一次）：document capture-passive pointerdown 委派，只處理 `.pttRipple`，
  **`#mainContainer` 內一律跳過**；Mantine `Button`／`ActionIcon`／`Menu.Item` 由 `MantineRoot` theme classNames 掛（桌機也有）；
  手機底部導覽、sheet 項目手動掛。核心畫面卡片只用 CSS `:active`。工具列／App Bar 關掉 `-webkit-tap-highlight-color`。
- 焦點框只在鍵盤操作時畫 `src/js/focus_ring.js#installFocusRing`（桌機也適用）：`#t` 是文字輸入框、恆為 `:focus-visible`，
  focus trap 把焦點搬進 sheet／對話框時新焦點會**繼承** `:focus-visible` ⇒ 點開就有焦點框。改記最後一次輸入
  （capture 的 pointerdown／keydown → `<html data-input-modality>`），`main.css` 在 `pointer` 時拿掉 `:focus-visible` 的 outline。
  守護 `focus_ring.test.js`、`mobile_sheet.offline.spec.js`。

- The writing page's own inbox bell (`MessageInbox placement="compose"`, beside Send; the page covers the App Bar) shows only while
  something is new (new mail or unread water balls) or its list is open; icon only, the same flash. The inbox panel is
  never wider than the viewport minus 16px (`max-width`), and the writing page's one is fixed to the right edge under the
  bell, so it is always fully on screen (#325). Cancel and the Send group do not shrink, the title truncates.
