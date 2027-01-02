# 首頁儀表板（`home_dashboard.js`）與主畫面（`main_view.js`）

動 `home_dashboard.js`、`components/HomeDashboard`、`main_view.js`、`components/MainView` 前先讀。

## 是什麼

主功能表（`【主功能表】`）上蓋一層面板：我的最愛的看板卡片（有新文章的標「有新文章」）、最近去過的看板、新信提示（`你有新信件`）、「瀏覽看板」區的分組討論區入口（#229）與線上使用者入口（#199）。點卡片進看板。沒有自己的開關：好讀開著就出現，關著一律原生主功能表；好讀開關是唯一回到原生主功能表的方法，在首頁切換時面板立刻跟著收起／出現（`evaluateNow`）。

## Main view（主畫面，#596）

The dashboard is the first tab of the main view: pages of the app side by side while PTT stays on its main menu.
Beside it is the headline page (#597, below). With the dashboard as the only tab, the main view is the dashboard: no strip, no swipe, the same elements on the page.

- **What the reader does**: with more tabs, the strip takes the title 「首頁」's place in the App Bar (64 px): the shown tab with its icon, name and underline, the others their icon only. A tap on a tab shows it; a tap on the shown one scrolls it to its top (`titleTapped`, the App Bar's preference). A swipe left on a page shows the tab to its right, a swipe right the one to its left, both pages following the finger. Past the middle of the screen or with a fling it stays; a shorter drag settles back, and nothing moves past the first and last tab. On a desktop the strip is on top of the page, a tap on it switches at once, and there is no swipe.
- **Back** on another tab shows the dashboard and sends PTT nothing (`history_back_guard.handleBack`, `term_view`'s plain ←, and `NavigationStack.backDuringHandoff` on a page a Back revealed), after sheets, dialogs and an open that waits for PTT. On the dashboard Back is what it was.
- **One owner each**: `HomeDashboard` (`home_dashboard.js`) keeps PTT, the keys, the favorites and the new mail whichever tab is shown, and says when the main view shows (`state.visible`: easy reading on, PTT on its main menu). `MainView` (`main_view.js`) keeps the tabs, which one is shown and the motion between two pages (`tab_slide.js`). `ArticleGestures` keeps the finger (`_startOnTabs`), with the recognizer and the yielding rules of every page swipe; the swipe may begin on a card.
- **The shown tab is one state** for the real page, the App Bar and the live copy (`stack_home_layer.js`), so the copy under a page opened from here shows the tab the reader left, and a switch made on the copy stands when the real page takes over. It outlasts easy reading turned off and on, and a reconnect.
- **Each tab keeps its place**: a page not shown waits beside the screen, `inert` and hidden with its layout and scroll position, also while PTT is on another screen. The copy and the real page hand positions over by row, as the dashboard does by card (`homeAnchorOf`, `data-main-view-row`).
- **Refresh**: a pull, the toolbar and F5 on another tab call that tab's `refresh` (`ScreenRefresh.shownTab`, target `main-view-tab`), at once: PTT's busy line and the cooldown do not hold it, it works on the live copy before PTT has followed a Back, and without a connection once the connection alert is closed (it does not reconnect; the dashboard's does, #469).
- **Another tab is one registration**, `core.mainView.register({ id, title, icon, View, refresh, entered?, tapOf? })`; `main_view.js` describes each field at its top. The frame needs no change for it.

## Headline page（頭條頁，#597）

Each board's hottest recent articles, as cards by board. The list comes from the owner's headline service, not from PTT: the page sends PTT nothing, and works while the connection is down.
The code: `headlines_tab.js` (registers the tab, says things over the page), `headlines.js` (the controller: list, expanded boards, the request), `headlines_data.js` (pure: reading the answer, rounds, scores, ages, sections), `headline_pictures.js` (which address of a picture to show), `components/HeadlinePage`.

- **What the reader sees**: a section per board: its name, its title of today, five articles (three from the sixth section on), and 「顯示全部 N 篇」, which shows the rest in place for the session and then reads 「隱藏至 X 篇」. Closing a section leaves that button where it is on the screen. The page does not say of which time its list is. A chosen board without articles is not shown at all and takes none of the first five places (`sectionsOf`); when no chosen board has any, the page says 「目前沒有頭條」 once. The first three of a section are large when they have a picture, the others small; without a picture a card is text only.
- **When it asks the service**: when the reader comes to the tab by a switch and a newer round has finished since the stored list was fetched (「讀取中」 meanwhile, so an old list is never read by mistake), and on a refresh. Never on a timer, nor when the main view comes back with this tab after an opened page (`entered('shown')`; `'switch'` is a change of tab): there the page is as it was left.
- **A round**: the service starts one at :00 and :30 and finishes it within about 10 minutes, so `finishedRound` counts it as finished 12 minutes after its start and no status request is needed. Both times compared are the device's own; a clock set wrong moves the moment, and a clock set right again asks once.
- **A refresh** keeps the list and says 「更新中」 over the page (`holdListHint`), as every message beside a list is, so none of them moves it. It is said only while the reader is on the page. The row at the top of the page stays there when the new list has it; at the top, or when that row is gone, the page shows the new list from its top. Known limit: when a board above that had no articles has some again, the fifth section becomes the sixth and shows three articles instead of five, so a reader at its fourth or fifth is taken to the top of the page as if the row were gone.
- **A slow or failing service**: said after 1.5 s, given up (aborted) after 4.5 s, one request at a time. With a list stored, the page shows it and says 「抓不到新的頭條」 over it, after a switch to the tab as after a refresh, and when the reader was away at that moment, once they are back; without one the page says how to try again. A failed request is not repeated on its own.
- **The answer is not trusted**: board names, article codes and picture addresses are checked (`parseHeadlines`), an entry that is not right is left out, text is shown as text.
- **Pictures** go through the rules of the article's image preview (`requestPreview`, the image proxy, the 圖片預覽 preference), in a smaller size where the host has one (an address those rules do not know, such as a news page's own picture, is loaded as it is), and are asked for only within a screen of what the reader sees, once for the page and its live copy. A large card has one height. A small card is as high as its text (a title of one or two lines); the whole picture is scaled into a column of one width beside it, which stays when the picture fails. So a picture that comes or fails moves nothing, and neighbouring titles line up.
- **Greys**, each lighter than the one before, in even steps of lightness (L* 6.6, 9.4, 12.4, 15.3): the App Bar and the toolbar, the page, a section's button, a card (`HeadlinePage.css`). The dashboard has its own.
- **Text size** follows the reader's font setting (`--reader-font`, `App.syncReaderFont`), not the terminal's cell; on a desktop that fits the terminal to the window it is 16 px.
- **The score** has PTT's own words and colours (`bbs.c#readdoent`: 爆, yellow, green, X). The age counts from the moment the page put the list up, by the device's clock (`shownAt`): when the request ends, or when a stored list is shown. It does not tick while the list is up, and a clock that is behind says 「剛剛」.
- **Tests** never reach the service: an offline run refuses its address, and a spec that needs a list serves its own (`tests/e2e/helpers/headlines.js`).

### Which boards the page shows（管理頭條看板，#600）

The reader's own list, in `headline_boards.js` (`pttchrome.headlineBoards.v1`; this device only, not synced, not exported). Until the first edit it is `DEFAULT_BOARDS` and nothing is stored; after it the stored list is used as it is, also when it is empty. The page is `HeadlineBoardsManager.jsx`, the `HistoryManager` of 管理最近看板 with 顯示 and 隱藏 for its sections, no delete and no limits.

- **The way in** is the row in 本機設定, also found by the settings search; Back is as for 管理最近看板. The headline page has no shortcut to it. With every board hidden the page says so, and where to choose some, in the app's own labels (`NoBoards.jsx`).
- **隱藏** is every other board of the newest list, in the service's order, most popular first: the service fetches a fixed set of boards, and every answer holds them all, also one without an article now. While the list is not there, the section says it is loading, that the service is slow, or that it could not be fetched; 顯示 can be edited all the same.
- **不再提供頭條** lists, to read only, the boards the service fetched once and does not now: `retired: [{ board, title }]` in its answer, kept with the stored list. Without any the section is not there. Such a board that the reader chose is there instead of in 顯示, and keeps its place in the stored list: boards that move change places around it, one that is hidden leaves it where it is, and a board newly shown comes after it (`arranged`). Fetched again, it is in 顯示 at that place. A chosen board the service says nothing of stays in 顯示.
- **The page has a section only for the chosen boards its list has articles of**. With none it says 「目前沒有頭條」; that none is shown it says only when the reader hid them all.
- **The setting asks the service itself** (`wantsBoards`) when the newest list stored is of an older round, one request shared with the page. A page with a list keeps it: its rows and expanded sections stay. Only a board newly shown that the page's list lacks, or has without articles, takes its articles from the newer list (`withBoards`).
- **A change shows at once** under the settings, without a request. The row at the top of the page stays where it is; when its board was hidden, the nearest row that is left does.

## 規則

- **不讓使用者盲操作背後的原生主功能表（#191）**：焦點留在 `#t`，但好讀開著、面板畫在主功能表上時，鍵與字只放行好讀有呈現的入口：
  - `h`、`H`、`?`（主功能表的說明鍵，底列只寫 `(h)說明`）：照送 PTT，同時 `helpMenu.expect(this)`；說明頁讀完後彈窗在背後送 `q` 與 PTT 分離（#222，`docs/help-menu.md`），彈窗裡只有首頁收的鍵可點（`wouldRefuse`：`s`／`S` 看板搜尋，其餘列變暗），點了就經 `sendKeyAsUser` 交給 `takeKey`；說明選單整趟（hold 期間）面板留在 sheet 底下，`_onSettled` 看到說明畫面也不收（每 `HOME_TRANSIT_RECHECK_MS` 重看一次，hold 一解除——關掉回主功能表、交給原生、等不到說明選單——就照常判定）。抓我的最愛途中的 `h` 擋下。
  - `s`、`S`（PTT 的「選擇看板」）：開看板搜尋 sheet，鍵被吞掉、不提示（PTT 收到的是搜尋自己送的 `s`，不是 `S`）（`s` 由 `term_view.onKeyDown` 的 `tryOpenSearchModal` 在面板判定之前接走；`S` 由 `takeKey` 以同一個入口開）。sheet 開不了或正在抓我的最愛時擋下；開頁失敗之後（下面 `_strand`）照開，先把 PTT 帶回主功能表。
  - app 自己的快捷鍵（F 鍵：返回原文、複製連結、跳未讀、指令面板；F5／⌘R 重新整理）、瀏覽器組合鍵（Ctrl+C／A／V、⌘ 組合、Alt 組合）、送不出 byte 的鍵（修飾鍵、CapsLock）：不是指令，照舊。
  - 面板上的按鈕（卡片、更新、新信、分組討論區、線上使用者）：直接呼叫入口，不經鍵盤。
  - 其餘一律擋下、什麼都不送，給與文章／列表相同的「好讀模式目前不支援…」錯誤提示（`unsupported_hint.js`）：PTT 說明畫面列的其他指令（進入看板 `r`／`R`、未讀文章 Ctrl-Y／Ctrl-N、Ctrl-Z／Ctrl-U／Ctrl-R）、移動選單游標的鍵（方向鍵、Enter、`e`／`E`／`q`／`Q`、Home／End／PgUp／PgDn、選單項目字母）、數字、其他 Ctrl 組合、Alt remap、手機工具列／鍵盤列的鍵（`sendKeyAsUser` 走同一條分派）。輸入法或軟鍵盤上的單一 ASCII 字元當成它代表的鍵（`term_view.onTextInput`），其餘上字與貼上擋下（「…在首頁輸入文字／貼上文字」）。
  - 分類是純函式 `homeKeyAction`（同 `easy_reading.articleLeftoverKey` 的形狀），`takeKey`／`refuseText` 由 `term_view` 呼叫。說明選單開著（phase 不是 idle 或 hold 中）時鍵歸說明選單。好讀關著＝原生主功能表，所有鍵照送。
- **認不出 ⇒ 原生**：只在「標題列是主功能表＋畫面上有 `(F)avorite` 選單項＋游標不在輸入欄」時出現（`isHomeScreen`）。
- **主功能表的第一幀就蓋著（#187，arrival hold）**：面板在 settle（最後一筆資料後約 50 ms）才判定，而終端機畫面是資料一到就畫。所以好讀開著、面板還沒出現時，只要一幀的標題列是主功能表（`_onFrame` 掛在 buffer 的 `change`，比畫面重畫早，只讀第 0 列），面板就握住畫面（`holding`，`term_view._navigationHeld` 的一員）：PTT 的幀不畫，上一個畫面（登入／歡迎畫面、原生子選單…）留著。settle 的判定（`_onSettled`，任何一條路徑）結束握住：是首頁 ⇒ 面板先出現（`flushSync` 同步畫），再放開，主功能表第一次畫出來就在面板底下；不是首頁（主功能表上有 prompt、路過（`_inTransit`）、說明選單、看板搜尋握住…）⇒ 放開，照舊畫出來。等不到 settle 時 `ARRIVAL_HOLD_MS` 自己放開。好讀關著、面板已經畫著（抓我的最愛途中、說明選單 hold）都不握。斷線重連等待主功能表時（`reconnectResume.awaitsReconnectMenu`），握住前那一幀是登入畫面，不是使用者的頁面：面板每一幀都判定，主功能表一完整就出現並放開（#188，見 [reading-record.md](reading-record.md)「回到原處途中畫面不換」）；回到原處出發後由 `reconnect_resume.js` 自己的 hold 接手。開站接回、APK 回收與斷線重連的倒數不算路過（#315）：倒數中面板照常出現在提示底下（只是不抓我的最愛，線路留給回到原處）；倒數完出發後，面板在回到原處握住的期間一直蓋著（同說明選單 hold），放開時 `recheck` 重新判定。 A press, touch, wheel, scroll or key on home while the countdown toast shows cancels the countdown before the input reaches the dashboard (#314, [reading-record.md](reading-record.md)「開站回到上次的地方」), so the reader's action on home goes ahead and the return does not follow it.
  - 握住期間游標底色也不能重畫畫面：`ScreenController` 套底色的慢路徑會用活的 buffer 整幅重畫，所以 `term_view.applyCursorHighlight` 在 `_heldFrame` 時不動，`term_buf.notify` 清滑鼠列也只清狀態（`clearHighlight({ paintLater: true })`），由接著的 redraw 套用。這兩條對所有 hold（說明選單、看板搜尋…）都成立。
- **A route that starts from the dashboard keeps it until the target page is drawn (#464)**: `_judge` never hides a dashboard on screen because an automatic operation passes the main menu (`transit`: a link that waited for the login leaves from the menu the login reaches); `transit` only keeps a dashboard that is not on screen from appearing. A route to an article (`aidNavigation.endsInArticle()`) also passes the board's article list, which the list session can draw while PTT still looks for the article: the dashboard stays over it until the article is there, or the route ends on the list.
- **看板搜尋握住面板（#190）**：搜尋彈窗的看板補全／打字送出看板握著 PTT 的 `s` prompt 期間（`core.boardSearchHold`），面板不因 prompt 幀收起，照原樣蓋在主功能表上；握住結束時由 `recheck()` 重看畫面（回到主功能表就留著，進了看板就收起）。規則見 [article-search.md](article-search.md)「prompt 是資料，不畫出來」。
- **抓我的最愛＝原生鍵**（`fetchFavorites`）：`Ctrl+Z f`（menu.c#ZA_Select 的「我的最愛」，任何畫面都能進根目錄、不動主功能表的游標）→ 讀頁 →（進來不在第 1 頁就跳 `1⏎`）→ 一頁滿 20 個就跳 `<最後一號+1>⏎`，被夾回同一頁＝沒有下一頁（stuff.c#search_num）→ 跳回進來時的游標 → `q`。最多 `FAV_MAX_PAGES` 頁。每一步落地不符或 PTT 沉默就停手（`fail`），面板留著並說明（下一條）。
- **An open or update PTT does not finish leaves the reader on the dashboard (#446, #494)**: PTT silent for 4.5 s, or a screen no step knows, while a board, the board groups, the mailbox, the online users, a board search or 「更新」 drives it. PTT's own screen is never uncovered.
  `openFailed` slides the loading page out, `_strand` shows the dashboard again where the reader left it (`_leftAt`) and the message says what did not open. The dashboard is **held** from then on (`holdsLostOpen`): what PTT shows late changes nothing, is no visit in 最近看板, and no list session takes it (`passesList`, `passesFavorites`). The toolbar, the search sheet and the search keys are the dashboard's, whatever PTT shows (`article_search.js#shownPageFacts`).
  The next open, board search or 「更新」 first brings PTT back (`_walkHome`): a repaint (`\f`, which PTT answers after everything sent before it), then the one key the screen it shows takes (`wayHome`: a note's or poll question's own key, `q` on 原生我的最愛, `←` on a list, Ctrl-C on the board-name prompt), and from any other page the page route (`page_route.js`).
  So do the other things the reader can ask of a held dashboard (`restsHeld`): the new-mail item of 通知 opens the mailbox as 開信箱 does (`mail_jump.js#mailJumpBusy`), `h` asks PTT for its help once PTT is back, the sheet opening then (its own wait for PTT's help is shorter than the way home can be), and a link jumps from the main menu (`deep_link_controller.js#_afterHome`). PTT not brought back: each says so.
  The push keys and 複製本篇連結 do not go by the article or the notes PTT shows under it.
  The hold ends there, or when another operation takes PTT over, easy reading is turned off, or the connection is a new one.
- **An open stops the read (#472)**: a tap on a 好讀我的最愛 or 最近看板 button, 開信箱, 線上使用者 or 分組討論區 while the dashboard reads (「更新中」) opens that page instead of waiting.
  `_startOpen` marks the read stopped and clears 「更新中」 before the open copies the dashboard for the page stack, so Back reveals the previous contents without it.
  The step whose answer is on its way keeps that answer; PTT then goes back the read's own way, each key on the screen it is meant for (PTT's cursor in its favorites put back when the read moved it, then `q`), and `_fromMenu` runs the open once the main menu shows.
  What the read had is discarded, and `readStopped` keeps another read from starting on its own until the reader asks for one, on a first visit too.
  A second tap before PTT is back at the main menu gets the busy hint.
  Meanwhile the entry's wait on PTT's silence goes on and starts again at the open's first key (`StackEntry.restartBound`), and the board list session does not take PTT's favorites list for a page (`passesFavorites`).
  PTT silent past a step's time-out: the open fails with its notice and the dashboard is held, as above.
- **When it reads the favorites** (#359, CONCEPTS.md "A page changes only when the reader refreshes"): once per page, `AUTO_FETCH_DELAY_MS` after the panel first shows, if this page has not read them yet, the last read did not fail and no open stopped it (`shouldFetchFavorites`); after that only on the reader's pull-to-refresh or 「更新」 ("update"), never on a timer. It does not read while `h` was sent, a sheet is open on the home page (`modalShown`, e.g. board search), the help menu holds, or the line is busy with something else (`serializedOpHint`, CommandQueue not idle, a deep link or a reconnect back to where the reader was still scheduled or counting down). A failed read is not retried on its own.
- **手動更新＝重新整理**：面板的「更新」、F5／⌘R、手機工具列「重整」、手機下拉，全部走 `screen_refresh` 的 `home` target（面板畫著才算；好讀關著的原生主功能表不接，F5 交還瀏覽器），同一道冷卻、同一套忙碌提示，最後落到 `fetchFavorites`。下拉在整片卡片按鈕上也能起手（`pull_refresh.ignoredTarget` 對 `#homeDashboard` 放行）；點一下不會走出 slop，拉過門檻也不會變成點卡片。
- **逛完看板回來的「有新文章」不重抓**（`newestArticleUnread`）：看板的未讀旗標是 `board.c#check_newpost` ＝ `brc_unread_time(lastposttime)`，`lastposttime` 是 `.DIR` 最後一筆（最新一篇、不含置底）的建立時間（`cache.c#setbtotal`）⇒ **只看最新一篇讀了沒**，與讀過其他哪幾篇無關。文章列表 settle 時，最新一篇看得出來（它下面接置底 ★ 或空白列）就讀 cell 8 的已讀標記（`bbs.c#readdoent`）：`+`／`M` 未讀；` `／`m`／`~`／`=`／`s`／`*` 已讀（`check_newpost` 傳 modified 0，有新推文不算）；`S`／`#`（分不出 1／2）、`!`／`D`（蓋掉未讀資訊）、刪除文、最新一篇剛好在條目區最後一列、搜尋結果／文摘 ⇒ 看不出來，不動。只在那個板是我的最愛時才讀滿整頁（每次 settle 都跑）。使用者自己開原生我的最愛時照抄那一頁的 ˇ（`withFavPageUnread`，只改已有的板）。兩者都寫回快取、一個 byte 都不送。
- **列的讀法**（`parseFavRow`，board.c#brdlist_renderer）：編號（`%6d`／舊版 `%7d`）→ 未讀「ˇ」→ 板名 → 類別 → `◎Σ☆` → 中文敘述 34 格。未讀看「編號與板名之間有沒有 ˇ」，不靠欄位位置。分隔線、目錄、禁入不收。按 `y` 列全部看板（variant `all`）不收；按 `c` 的新文章模式（row2「總數」）只收那一頁、不翻。
- **進看板**＝搜尋彈窗的「前往看板」同一條（`submitSearch(core, 'board', name)`，`s<板>⏎`，閱讀紀錄 `board-search`）。A Back while the board's page loads shows the dashboard again at once (#452): the open is an `OpenOwner` passed to `captureHomeLayer` and `submitSearch` (`open`), PTT is brought back from the board it opens or the open fails, and `resumeLeft` presents the dashboard again when PTT never left the main menu; the board left is no 最近看板 visit (`_judge` skips it while `articleGestures.leavesOpen()`), see [article-swipe-drawer-spec.md](article-swipe-drawer-spec.md).
- **A Back while a page opens from the dashboard** (#474): 分組討論區 slides a loading page in at the tap, as a board does, and a Back or a swipe leaves it the same way (`_openPage`, one `OpenOwner`). 開信箱 and 線上使用者 keep the dashboard until PTT shows the page, which then slides in (`_openZaList`); which opens show a loading page, and why, is in [article-swipe-drawer-spec.md](article-swipe-drawer-spec.md).
  A Back meanwhile (Android's, the host's or the Back key: `leaveOpen`, `takeBackKey`) cancels the open: the dashboard stays, without a hint, and a further Back is a Back on the dashboard. A swipe has no page to move.
  The cancelled open settles `opened` when PTT shows the list, and PTT's own Back leaves it; `left`, with no further key, when PTT is on the main menu (cancelled before the favorites read was brought back, a guest's 線上使用者, an empty mailbox once a space has cleared its notice, without 「信箱裡沒有信」); `failed` when PTT does not answer: the dashboard says PTT did not follow, and the next open or 「更新」 finds PTT first (`_walkHome`). List easy reading does not take the list meanwhile, nor one that arrives late (`passesList`).
  A tap on a board, on one of the three buttons or on 「更新」 meanwhile runs once PTT is back, the last one winning (`_keepTap`); on the dashboard revealed over a board or 分組討論區 left the same way, they do too (`StackHomeLayer.tapOf`; 「更新」 since #471, as the refresh `screen_refresh` remembers).
- **開信箱**＝`Ctrl+Z m`（#196）：入口永遠都在，文字一律是「開信箱」，有新信時只動底色：深灰（鈕平常的底）↔ 亮紅來回閃動（`homeMailPulse`，#325），沒有紅框或光圈，字維持白色；`prefers-reduced-motion` 時不動畫，固定亮紅底。送出時握住畫面（與看板搜尋同一個 `beginBoardSearchHold`），PTT 畫出郵件列表、列表好讀接手 `【郵件選單】` 才放手，路上不畫原生畫面；PTT 回的不是郵件列表（step miss／逾時），或列表好讀 1 秒內沒呈現，就立刻放手並提示「開不了信箱」，不等握住的上限。手機頁面堆疊：送出前先複製儀表板（`articleGestures.holdHomeLayer`），PTT 畫出郵件列表時信件列表從右邊滑進來蓋在它上面（`enterHomeLayer(held, MAIL_LIST_KEY)`），Back／右滑立刻露出儀表板；空信箱或失敗就丟掉這份複製、不滑。信箱是空的（mail.c#m_read 的 `vmsg("您沒有來信")`）就送一個空白鍵清掉、留在首頁並提示「信箱裡沒有信」。信箱裡的呈現與按鍵見 [easy-reading.md](easy-reading.md)「信箱」。
- **分組討論區（#229）**＝`Ctrl+Z c`（menu.c#za_cmds 的 `c` → `Class()`，`openBoardGroups`，閱讀紀錄 `home-board-groups`）。主功能表的 `C` 只移游標、還要再按 Enter，所以不用它。落地＝離開主功能表；PTT 回的分類看板根（`【分類看板】`）由看板列表的好讀接手呈現（`docs/board-list-smooth-scroll.md` §1），一層一層往下開、返回一次退一層，從分類看板根返回就回到主功能表，首頁的 arrival hold 蓋住它。送 `Ctrl+Z c` 之前先把首頁留成圖層（`captureHomeListLayer`），分類看板根落地後滑進來蓋住它，所以從分類看板根返回或邊緣滑動會立刻露出首頁；開不了或逾時就丟掉圖層。別的操作正在驅動 PTT 時只給提示，不送鍵也不留圖層。ZA 需要 `PERM_BASIC`：guest 送出後 PTT 不動，逾時給「開不了分組討論區（已停在原生畫面）」錯誤提示。
- **線上使用者（#199）**＝`Ctrl+Z u`（menu.c#za_cmds 的 `u` → `t_users`，`openUsers`，閱讀紀錄 `home-users`，按鈕 `data-home-users`，在「瀏覽看板」區分組討論區旁）。主功能表的 `T`（休閒聊天區）照舊擋下。做法和開信箱一樣：送出前複製儀表板（`holdHomeLayer`）、握住畫面，PTT 畫出任一視圖的使用者列表（`user_list.userListViewOfTexts`）時卡片滑進來蓋在儀表板上（`enterHomeLayer(held, USER_LIST_KEY)`），Back／`e`／右滑立刻露出儀表板。名單要 `PERM_LOGINOK`：訪客按 `u` 時 PTT 重畫主功能表，step 一看到沒有 ZA「快速切換」底列的主功能表就失敗；列表好讀 1 秒內沒呈現也失敗。失敗都丟掉複製、放手並提示「開不了線上使用者名單」。別的操作正在驅動 PTT 時只提示，不送鍵、不複製、不記閱讀紀錄。列表上的呈現、按鍵與視圖切換見 [easy-reading.md](easy-reading.md)「線上使用者」。
  Known dashboard destinations opt into a single batch from the verified main
  menu: `s`, board name, Enter and backtick. A normal entry pause consumes the
  backtick; a list ignores it. Remaining notices use the existing skip owner.
  The queued search entry point and reading record stay shared; unsupported or
  busy contexts retain the prompt-verified route. See [board entry](board-note-skip.md).
- **手機**：標題「首頁」放在 App Bar（`MobileAppBar` 訂 `homeDashboard.onChange`，面板開著就把標題換成「首頁」；主畫面有第二個分頁時換成分頁列，見上面「Main view」）；面板自己不再畫那一行大標題，只留一行放「開信箱」（永遠都在，#196）。理由：App Bar 寫「主功能表」、底下又一行「首頁」，兩行標題吃掉一排卡片。桌機照舊。
- 閱讀紀錄：面板的捲動位置是 `home` 紀錄（`readingPosition`：面板頂端那張卡片＋離上緣幾 px，只存身分不存像素）。從面板出發的交易——點看板／最近看板（`board-search`）、抓最愛（`home-favorites`）、開信箱（`home-mail`）、分組討論區（`home-board-groups`）、線上使用者（`home-users`）——不論結果都交回待還原錨，面板下一次畫出來（或更新完重畫）時由外殼的 `useLayoutEffect` 呼叫 `applyPendingViewport` 套用；那張卡片不在了就不動。debug 錄製檔 `homeDashboard.viewportRestore`（saved／applied／dropped）。
- The dashboard is always found through its controller: the view registers its root with `attachRoot` after rendering, and `readingPosition` and the App Bar's scroll-to-top use `rootElement()` instead of looking up `#homeDashboard` in the document, because a stacked-page layer (#25) carries another dashboard with the same id. `#homeDashboard` is only used by `closest`-style checks that walk up from an event target.
- 快取：`pttchrome.homeFavorites.v1`（清單＋時間，跨重整保留只為了先畫出來；已讀標記只對這次登入有意義，所以「新鮮」只算這一頁抓過的）。好讀看板列表重新排序我的最愛之後（#221，`docs/board-list-smooth-scroll.md` §4.7）呼叫 `favoritesChanged()` 把它標成不新鮮，面板下次出現時重抓、`pttchrome.homeRecentBoards.v2`（最近看板紀錄，實際進入看板時記）。
- 滑鼠：面板在 `#BBSWindow` 外。App 的滑鼠入口在 window（滾輪是 capture），`_onUploadLayer` 認主畫面（`main_view.js#isMainViewTarget`）放過；按鈕 mousedown `preventDefault`（不搶 `#t` 焦點）＋ stopPropagation。
- 好讀行為：好讀開著就有面板，沒有自己的開關。e2e 畫主功能表又要量送出 byte 的 spec，在面板出現後把我的最愛標成剛抓過（`homeDashboard._state.fetchedAt = Date.now()`），面板就不會自己送 `^Z f`。

Recent-board history is managed under Settings → Local → Manage recent boards.
It uses the same `HistoryManager` component, stylesheet and immutable entry rules
(`history_entries.js`) as search history: pinned/recent sections with separate
select-all controls, entry text boxes, counts or an automatic badge, and a shared
bottom toolbar for moving, pinning, unpinning and deleting the selection. Back
returns to Local settings and preserves the parent's scroll position.

Each section holds at most 10 entries. Recent entries count actual visits; the
10th visit pins an entry automatically when there is room. Pinned entries keep
their order and do not count visits; unpinning returns them to the front of recent
entries with zero visits. A full pinned section blocks the entire selected batch
and never evicts existing pins. Board identity is case-insensitive, while search
keywords retain their existing case-sensitive matching.

`HomeDashboard.updateRecentHistory(change)` persists an immutable update and
notifies the existing controller subscribers, including the home live layer.
The dashboard and command palette keep their name-array interface, ordered pins
first and recent visits afterwards. PTT favorites remain independent. Deleting
the current board survives background replies, article reading and intermediate
screens within that visit; verified departure or entry to another board ends it.

Pinned recent-board buttons use the search-history area's light background and
text colors. Buttons retain their original border, pill shape and dimensions,
including the mobile 40px minimum height and the home live layer.

Feature data remains outside preferences, cloud sync and exports. The v2 local
key stores `{pinned:[{text,auto}],recent:[{text,uses}]}`. `recent_board_history.js`
migrates the old v1 name array once, preserving its order with zero historical
counts. An existing v2 value, including an empty or damaged value, prevents a
second import from restoring entries the reader already deleted.

## 測試

unit：`home_dashboard.test.js`（主功能表指紋、列的讀法、最新一篇的已讀標記、送鍵序列與翻頁／夾回、首頁按鍵分類表與擋下、`h` 的說明選單 hold、切好讀開關、主功能表第一幀的 arrival hold、自動抓時機、逛完看板更新未讀、更新鈕接 screen_refresh）、`term_view_text_input.test.js`／`term_view_send_key_as_user.test.js`（首頁的字與工具列鍵）、`home_dashboard_ui.test.jsx`（外殼照 state 畫、按鈕接到控制器、不搶焦點、滑鼠不外洩、真版面的捲動位置還原）、`screen_refresh.test.js`／`mobile_toolbar.test.js`（`home` target）、`reading_record.test.js`（`home` 欄）。offline e2e：`home_dashboard.offline.spec.js`（自動抓 → 卡片、點卡片送 `s`、真鍵盤與輸入法打不支援的鍵／字被擋下、什麼都不送、沒有原生主選單鈕、pref 關、逛完看板不再標有新文章、F5 重抓）、`mobile_home_dashboard.offline.spec.js`（在卡片上下拉重抓、工具列重整、捲到中段點看板回來捲回原處、App Bar 標題＝首頁、沒有原生主選單鈕、軟鍵盤打 `h` 開說明選單時逐幀面板都在且原生說明畫面從未畫出；登入後到主功能表、從原生子選單回主功能表、從看板回主功能表，逐幀都沒有沒被蓋住的原生主功能表）、`mobile_board_groups.offline.spec.js`（分組討論區入口 → 分類看板根 → 一個分類 → 一個看板，再一層一層返回首頁，原生畫面守門全程不放行）、`mobile_user_list_entry.offline.spec.js`（線上使用者入口 → 卡片滑進來蓋在儀表板上、Back／`e`／右滑立刻露出儀表板、訪客的失敗提示、`f` 原地切換）。`term_buf_mouse_refresh.test.js` 守「changed 幀不在畫之前套底色」。
