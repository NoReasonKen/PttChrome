# 閱讀紀錄（reading record）

`src/js/reading_record.js`：「使用者眼睛看到的位置」只由這個模組擁有。好讀模式（文章好讀、列表好讀、看板列表平滑捲動）下，使用者看到的畫面常常不是 PTT 的真實畫面。任何會暫時改掉畫面的功能，結束、取消或失敗之後都要把人送回這份紀錄。

**新增或修改「會切到原生／會改畫面」的功能時，一律走這裡**：開始時 `begin(feature)`，結束時 `end(bookmark, outcome)`，並在下面的決策表加一列（`tests/unit/reading_record.test.js` 逐格守護）。不要在功能裡自己採樣 `currentLineIndex` 或存 `_topNum`，也不要自己呼叫 `requestScrollRestore`。

## 模型

三種畫面各一型紀錄，**只存身分與列錨，不存像素**。原因：文章重讀後預覽的高度會變；列表補頁、刪頁之後像素也對不上。

| 型 | 欄位 | 量測（畫面擁有者） |
|---|---|---|
| 文章 | `board`、`lineIndex`（文章的絕對列索引＋列內比例）、`atBottom`、`easy`（好讀或原生 pmore） | `term_view.currentLineIndex`：量節點，所以圖片／預覽高度、手機換行版面、收起的列都算對。反向讀取（End）未接合時 tail 的 srow 換算成 `tailStartLine-1+(srow-J)`：消費端都是從頭重讀後才還原 |
| 文章列表 | `board`（看板身分鍵）、`mode`（`plain`／`select`）、`topNum` 或 `topPinnedKey`、`scrollFrac`（px）、`cursorNum` | `list_session.readingPosition`：視口在 DOM 上就從 scrollTop 現場換算（不改欄位），否則用 session 的錨；idle 時回原生列表的身分 |
| 看板列表 | `variant`、`topNum`、`scrollFrac`、`cursorNum` | `board_list_session.readingPosition` |
| 首頁儀表板 | `key`（面板頂端那張卡片：`board:<板>`／`recent:<板>`）、`offset`（它離面板上緣幾 px）、`scrollTop` | `home_dashboard.readingPosition`：面板畫著才有；不切原生，不凍結 |

`mode`：底列 caption 是「系列文章」或「文摘列表」時為 `select`（MODE_SELECT／MODE_DIGEST，獨立的編號空間，見 `docs/pttbbs-screen-protocol.md` §8）。舊版 caption 一律是「文章選讀」，分不出來，當成 `plain`（已知限制，與重新整理相同）。

手機：列表的列高與一屏筆數取自 `mobile_layout`（卡片模式一筆佔 `LIST_CARD_ROWS` 列，非整數 DPR 有捲動量化），所以錨一律用編號加列內偏移。文章在手機換行版面也只能量節點，不准退回 `scrollTop/chh`。守護：`mobile_list_cards.offline.spec.js`「閱讀紀錄：卡片模式量到的視野頂端」。

## 凍結

畫面擁有者切進原生鏡像的那一刻，呼叫 `freeze(surface)` 交出快照：`easy_reading._enterFunctionMode`、`list_session._enterFunctionMode`、`board_list_session._enterNative`。原因是鏡像期間沒有可捲的視口：文章鏡像那一幀的 redraw 會把 scrollTop 歸零，列表則清掉看板身分、丟掉緩衝。

鏡像期間任何人問「現在在哪」，都拿到那份快照。擁有者一離開鏡像（`_functionMode` 或 `state === 'functionMode'` 不再成立），快照就自動作廢。這一條取代以前散在 aid_navigation、long_push_session、deep_link_controller 三處的「採樣一定要在 `_enterFunctionMode` 之前」註解。

## 交易與決策表

`begin(feature, own?)` 回傳書籤，也就是當下紀錄的副本。畫面擁有者自己發起的交易，可以用 `own` 交出自己的量測（`{ list, listOwner }`）；文章端可以交 `{ view, buf }`。`end(bm, outcome, { only, article })` 依下表分派給畫面擁有者既有的還原器：

- 文章：交給 `easy_reading.requestScrollRestore`／`requestScrollToBottom`，量節點並等累積到位才套用。原生 pmore 的文末改送原生 End；原列沒有入口，不還原。debug 錄製檔 `easyReading.scrollRestore`：`request`／`apply`（target、scrollTop）／`giveup`／`drop`（key、leave）／`settled`（套用 2 秒後實際的 `now` 列）。`readingRecord.begin` 與 `settled` 另帶 `topText`（頂端列前 20 字，`term_view.topRowSnippet`，**只給錄製檔對照、還原不讀**；鏡像快照時為 null）。定位順序：`begin.topText` 不是使用者當時看的那句＝採樣錯；`begin.lineIndex`≈`settled.now` 但 `topText` 不同＝同一索引在重讀後指向別行；apply 對而 `settled.now` 偏＝套用後被推走。
- 列表：`list_session.requestViewportRestore`，存成待還原錨，見下節。
- 看板列表：`board_list_session.requestViewportRestore`。
- 首頁儀表板：`home_dashboard.requestViewportRestore`，存成待還原錨，面板下一次畫出來（或更新完重畫）時套用，那張卡片不在了就不動；收起面板（原生主選單、打字）作廢。

Article restoration keeps the requested row and its fractional offset while that
row's lazy previews change height. A local ResizeObserver follows only the target
row and reading viewport; normal view updates retarget it after row replacement.
Updates reuse `pageRowTop` and coalesce in animation frames. Wheel, touch, pointer,
or keyboard input releases this ownership immediately, as do a new restore request
and article cleanup. Stable content causes no polling, and slow image loading has
no fixed readiness deadline. Programmatic scrolling and browser scroll anchoring
do not count as reader input. See `src/js/scroll_restore_follow.js` and
`mobile_reading_restore.offline.spec.js`.

| 功能（feature） | 完成 done | 取消 cancel／失敗 fail |
|---|---|---|
| `long-push` 長推文 | 文章：文末 | 文章：原列 |
| `compose-reply` reply from an article (#208) | No restore: PTT lands on the article list, whose end holds the reply | Probe, cancel, failure: article reopened at its origin row |
| `compose-post` post from the article list (#208) | List origin: PTT's cursor was parked on the selection before `Ctrl-P` (#366, `ListSession.parkPosition`) | List origin |
| `compose-mailReply` reply to an open mail (#230) | No restore: PTT lands on the mailbox list | Probe, cancel, failure: mail reopened at its origin row |
| `compose-mail` new mail from the mailbox list (#230) | Mailbox list origin (parked as for a post) | Mailbox list origin |
| `aid-jump` AID 跳文 | 不還原（目的地就是結果） | 不還原 |
| `aid-back` 返回 | 文章：原列（取自返回錨）；手機從文章跳文代碼的返回（#281，原文已從活層顯示）不還原，真文章接手活層當下的位置 | 不還原 |
| `article-aid-jump` 文章裡跳至文章代碼（`#`、貼上，#281） | 不還原（目的地就是結果） | 失敗（找不到，重開原文）：文章原列 |
| `thread-none` nothing later in the thread, on an article opened by its code, desktop (#587) | The article opened again: its origin row | No restoration |
| `aid-board-pick` 無看板 AID 指定看板 | 不還原（跳文） | 取消：重開原文、文章原列（`reopenPicked` 落地時下）；失敗：不還原 |
| `article-refresh` 文章重新整理 | 文章：`auto`（在文末就黏回文末，否則原列） | 不還原 |
| `article-resize` mobile article rotation | Original article row and fraction, unless reader input canceled restoration | No restoration |
| `list-resize` mobile article-list rotation | Original visible entry and within-entry offset; local selection stays independent of the server cursor | No restoration |
| `deep-link-copy` 複製連結（Q 路徑） | 文章：原列 | 文章：原列 |
| `headerless-reopen` headerless article read again for its list row and AID (#77) | Article origin | Article origin |
| `deep-link-jump` 外部帶進來的連結 | 不還原（出發點推進返回堆疊） | 不還原 |
| `list-refresh` 列表重新整理（F5／工具列／下拉） | 列表：原處（送 `s` 之前先把 PTT 的游標停到找得回視野的那一列，見下節） | 列表：原處 |
| `board-list-refresh` 看板列表重新整理 | 看板列表：原處 | 看板列表：原處 |
| `mark-read-before` 前已讀後未讀 | 列表：原處 | 列表：原處 |
| `mark-all-read` 設為全部已讀／未讀（選擇 sheet 的 U／V） | 列表：原處 | 列表：原處 |
| `board-search` `s` 看板搜尋（含首頁點看板） | 首頁：原處（回到首頁時）；其餘不還原（換板） | 列表、看板列表、首頁：原處 |
| `article-search` 文章搜尋 | 列表：原處（有結果時落在搜尋結果，編號空間比對不符自動丟棄；找不到時 PTT `vmsg` 後回原列表） | 取消：不還原（零送出）；失敗（prompt 沒開出來）：列表原處 |
| `article-shortcut-search` article shortcut search | No restore: results are the destination | Cancel: article origin; failure: leave the verified current screen |
| `article-shortcut-return` return from shortcut results | Article origin | Failure: matching list origin; cancellation: no restore |
| `article-comparison` compare a revealed article with PTT's copy | No restore: the shown rows retain their reading position | No restore |
| `user-query` 查詢網友（#199）、查詢作者（#254） | 使用者列表或文章列表：原處（查詢頁底下就是同一份列表） | 使用者列表或文章列表：原處 |
| `board-notes` 進板畫面（`b`，#292） | 文章列表：原處（進板畫面頁底下就是同一份列表） | 文章列表：原處 |
| `post-info` 文章資訊（`Q`，#261） | 文章列表：原處；文章：重開後回原列 | 文章列表：原處；文章：原列 |
| `board-info` 看板資訊（`i`，#288） | 文章列表：原處（看板資訊底下就是同一份列表） | 文章列表：原處 |
| `whereami` 我在哪（`Ctrl-W`／`Ctrl-Y`，#293） | 文章列表：原處 | 文章列表：原處 |
| `help-menu` 說明選單（`h`） | 不還原（執行的指令就是目的地） | 離開：列表、看板列表原處 |
| `unread-jump` 跳到第一篇未讀 | 不還原（目的就是移動） | 不還原：停在翻到的那頁（使用者拍板） |
| `home-favorites` 首頁抓我的最愛（含重新整理／下拉） | 首頁：原處（清單換新後停在同一張卡片） | 首頁：原處（停在 PTT 給的畫面，回到首頁時） |
| `home-mail` 首頁開信箱 | 首頁：原處（從信箱回到首頁時） | 首頁：原處 |
| `mail-jump` the inbox's new-mail item opens the mailbox list (#325) | No restoration: the mailbox list is the destination; the page left keeps its position as a live layer | No restoration |
| `split-open` 雙欄閱讀點左欄換文 | 不還原（目的地就是結果） | 不還原：取消＝零送出；失敗停在 PTT 給的畫面（原文已離開） |
| `next-article` 好讀文末點下一篇標題卡 | 不還原（目的地就是結果） | 不還原：同 `split-open` |
| `article-swipe-exit` accepted article exit (swipe, or ← and system Back over a revealed list) | No restoration; the existing user-navigation route owns the destination | No restoration; canceled drags and refused sends never navigate |
| `list-back-reveal` Back from an article list over its revealed dashboard or board list | No restoration; the revealed page carries its own reading position | No restoration; refused sends never navigate |
| `reconnect-resume` 斷線重連後回到原處 | 文章：`auto`；列表：原處 | 失敗（原文找不到）：列表原處；取消：不還原 |

不在表上的功能或結果，一律不動：未知就停在 PTT 給的位置。

說明選單從畫面認出來就領書籤（不論彈窗接不接管），畫面離開說明選單時交回：在彈窗裡執行某一項或叫小天使是 done，其餘（彈窗的離開、改看原生畫面後自己按 q）都是 cancel。原生畫面裡自己按 ⏎ 執行的項目分不出來，也當 cancel，落點不符時由列表端的比對丟棄。文章裡按 `h` 不經這張表，理由同下一段。

推文、回應這類 functionMode 進出不在表上：仍由 easy_reading 的 `_savedScrollTop`（像素）在同一篇文章內來回，不經過重讀，像素是對的。看板列表的「`<板>` 設為已讀」也不在表上：接管時是原地交易（`_resumeInPlace`），本來就不丟視野；沒接管時是原生畫面，pttbbs 自己會把游標留在原處。

## 盤點：替使用者送鍵、卻不在表上的功能

掃過所有替使用者送鍵的模組。下面這些刻意不經閱讀紀錄，新增功能時對照這份清單判斷：

| 模組 | 不在表上的理由 |
|---|---|
| `board_note_skip.js` 跳過進板畫面 | 只收掉使用者自己進板途中的那張進板畫面，目的地就是使用者要去的文章列表 |
| `board_mark_read.js` 看板列表「<板> 設為已讀」 | 接管時是原地交易（見上一節）；沒接管時畫面本來就是原生，沒有好讀的視野要還原 |
| `logout_session.js` 一鍵登出 | 連線由 server 關掉，沒有可回的畫面（斷線重連也不回自己登出的） |
| `agent_tools.js` AI agent 工具 | 高階工具走 `aid_navigation`（目的地就是結果）；低階 `send_keys` 等同使用者按鍵 |
| `image_upload*.js` 圖片上傳 | 只把網址送進使用者自己開著的輸入欄，不離開畫面 |
| 手機工具列、滑鼠邊緣區、功能鍵按鈕 | 走 `sendKeyAsUser`，就是使用者的按鍵；由各畫面擁有者照一般按鍵處理 |

## 列表的還原：認不出就不還原

列表的還原是**請求**。`requestViewportRestore` 存成 `_pendingViewport`，回好讀的 rebuild（文章列表）或 seed（看板列表）之前，先驗證落點仍是同一份清單：

- 文章列表（`listRecordMatches`）：同板，同編號空間，而且落點游標等於書籤的 `cursorNum`，也就是原生交易沒有移動游標。返回錨（`matchBoardOnly`）只比板與編號空間，因為 `s<板>` 回來時的 server 游標是 getkeep 的 `crs_ln`，不等於列表好讀的本地選取。
- 看板列表（`boardListRecordMatches`）：同變體，游標仍在發起那一列。

列表重新整理（#279）：捲動好讀列表不移動 PTT 的游標，`s<本板>⏎` 又保留游標，所以 PTT 落在游標那一頁，可能離使用者看的地方很遠。重新整理的書籤由 `list_session.refreshPosition` 量：`cursorNum` 換成 `landingCursorNum` 算出的那一列。選取在視野第一列往下一頁（PTT 一頁的列數）之內就是選取本身（照舊，不多送鍵）；否則是視野第一列，送 `s` 之前先 `<編號>⏎` 把游標停過去（已知游標就在那裡就不送）。落點游標等於這一列，比對照常通過。跳過號的話，落地後選取就是這一列（落地照常採用 PTT 的游標，使用者拍板），不為原本的選取另外補頁；選取在一頁之內時選取不動。

驗證過之後，要等錨列**進了緩衝而且捲得到**才套用。rebuild 後緩衝只有落點那一頁，錨常在上一頁；下方列數不夠時，scrollTop 會被 maxScrollTop 夾住。所以期間會為了錨往上或往下補頁，有自己的頁數上限，逾時（10 秒）就放棄。以下情況會作廢待還原錨：使用者按鍵、滾輪、點擊，或 seed／進文章／cleanup。生命週期記進 debug 錄製檔：文章列表是 `listSession.viewportRestore`，看板列表是 `boardList.viewportRestore`，各有 saved、adopted、applied、dropped 四種事件，dropped 會帶原因。

## 身後的列表

使用者從文章列表進了文章，文章裡的操作（AID 跳文與返回、長推文、文章重新整理）會呼叫 `listSession.beginExternalNavigation()`。它把列表停進外部 hold、清掉看板身分，所以之後退回列表一定 rebuild，視野就丟了。

- `beginExternalNavigation` 先把當下的列表紀錄交給 `noteBehindList`。看板身分已經被上一趟清掉時（長推文探路之後的第二次序幕）保留舊的那份。
- 下一次 rebuild 的 `_adoptPendingViewport` 會 `takeBehindList()` 一次性取走，照上面的規則驗證；不符就丟棄。`_cleanup`（真的離開看板）也會丟。
- AID 跳文的返回錨會帶著它（`anchor.list`）。返回落地回到原文時，再用 `noteBehindList` 換回那一份，所以 A → B → 返回 → ← 也回得到原列表的視野。

為什麼不改成「suspended 時不動緩衝」（看板列表的做法）：文章列表的 suspended 狀態對 clean-list 沒有在途序列的守門。外部序列的 `s<板>` 幀會讓它 resume 回緩衝，並在共用佇列排自己的補頁，把 AID 序列截斷。存紀錄再在 rebuild 時還原，是不碰 reducer 的做法。

## 外部導覽的出口

AID 導覽或長推文停在列表時，例如跳文失敗、返回看板錨、找不到原文、長推文取消或失敗，以前列表好讀會永遠卡在原生鏡像，因為 `'external'` hold 永不自動解除（不變量 N1），而且沒有任何出口。現在序列的擁有者在每個結束點呼叫 `releaseExternal()`：`aid_navigation` 的 `_fail`、`_finishGoto`、返回停在列表（`_backEnded`）、`_finishRefresh`、落地，以及 `long_push_session` 的 `_finish`、`_preflightDone`、`_preflightFail`。兩個列表 session 的 `endExternalNavigation` 會把 hold 換成 `'passthrough'`，交回靜置探針。

N1 本身沒有變：探針仍然不碰 external，只有序列的擁有者能說「我做完了」。落在文章時，handoff 早就解除了 hold，這一步什麼都不做。

## deep link 的返回

- 人在文章裡：好讀開著，或原生 pmore 有狀態列也看得出看板（`deep_link_controller._inNativePager` → `start(..., { inPager: true })`），走一般的 `start()`。它按 Q 問出本篇 AID 當返回錨。
- 其他情況走 `startExternal()`，出發點取自書籤（`aid_navigation.externalOriginAnchor`）：
  - 完整的文章列表會變成看板錨（帶 `list`）。返回時 `s<板>` 停在列表，列表好讀依錨上的視野還原；原生列表則由 getkeep 把游標留在原處。
  - 搜尋結果或文摘（獨立編號空間）、主功能表、看板列表，都沒有可回的地方。
  - 跳往同一個板也沒有：`#<aid>` 會覆寫該板的 getkeep 游標（與 `nav_history.chooseAnchor` 同一條理由）。

## 斷線重連

`src/js/reconnect_resume.js`。PTT 的 session（含每個板的 getkeep 游標）跟著斷線一起死，重連只能重新導航，所以斷線那一刻向閱讀紀錄領書籤，登入回到主功能表後走 `aid_navigation.startResume`：把 PTT 帶到斷線前那一頁的頁面位址（`page_route.js`，與跳文的返回同一個模組，#353），不碰返回堆疊。

- 時機：`App.onClose` 呼叫 `capture(loggedOut)`，**必須在** `listSession.disable()`、`aidNavigation.reset()` 之前：前者丟掉看板身分，後者清掉跳文落地的那篇。
- 去哪（`resumePlanFrom`，純函式）：
  - 在文章且知道本篇 AID（本篇的頁面位址 `pageRoute.addressOf`，內部用 `aidNavigation.currentPostAid`：免費網址列，落空用跳文落地記下的那篇——回到原處與搜尋回溯以 AID 開回的那篇也算；**不按 Q**，斷線當下沒有連線可問）⇒ `s<板>` → `#<aid>` → ⏎，落地照決策表還原列。
  - 在文章但問不到 AID ⇒ 退回那篇所在的列表（列表的板要等於文章的板）。只准用 AID 開文，編號會因刪文漂移。
  - 文章列表 ⇒ `s<板>` → `#<錨點>⏎`（游標放回從這個列表開的那篇，不開文；錨點是列表頁面位址的文章代碼，#348，編號會因刪文漂移所以不用）→ 停在列表，rebuild 時用 `matchBoardOnly` 還原視野。沒有錨點只送 `s<板>`；錨點那篇被刪了，路線自己關掉 PTT 的「找不到」框，照樣停在列表。搜尋結果或文摘回到完整列表，不帶編號也不還原視野（搜尋結果改為自動重建，見 #22）。
  - 主功能表、看板列表、站內信、精華區 ⇒ 不回。
- 留住的圖層（#348）：斷線時正在看的頁面底下還有活的圖層（返回途中，或文章／完整列表的下面有圖層），這一頁有頁面位址（搜尋結果沒有）或是還不知道代碼的文章（#587；站內信與文摘文章除外）、沒有進行中的搜尋足跡（它的接回會重建搜尋），而且好讀開著、不是自己登出，就不走上面的計畫：畫面與每一層都留著，登入回到主功能表後 PTT 在畫面背後被帶到這一頁的頁面位址（`NavigationStack.keepCurrent`／`awaitConnection`，`Handoff.bringShown` 經 `aidNavigation.startBring`；不知道代碼的文章帶不過去，照樣留著並提示請返回後重新開啟），之後每次返回都立刻露出下一層，再用頁面路線把 PTT 帶過去，不送 PTT 自己的 ←。`capture` 只記 `{kind: 'kept'}`，不倒數、不還原列；PTT 在新連線畫出第一個畫面並停住後（`ReconnectResume._onSettled`；新連線上的本地重繪仍是留住頁面自己的畫面，不算），主功能表以外的登入畫面像開在留住頁面上的一頁滑進來蓋住它（`NavigationStack.loginShown`，`Handoff.cover`；滑進來時是凍結的這個登入畫面，`FrozenScreenLayer` 撐滿兩條列之間的整個區域、不透明，到位後換成真的終端機），期間返回不做事；登入頁在上面、直到它滑走為止，App Bar、工具列與留言列都和一般登入相同，看不到留住頁面的任何東西（`NavigationStack.showsLogin`：`toolbarContext` 給空的工具列、`showsArticleLayer` 為 false，滑走後 `Handoff.loginLeft` 才換回留住頁面的；終端機的格子比 App 區域小，登入頁滑進來之後，留住頁面的底層與圖層在它四周會露出來，所以隱藏到它離開為止，`ArticleGestures._loginCovers`）；到主功能表時這一頁像返回那樣滑走、露出留住的頁面（`NavigationStack.loginEnded`），滑走的這一頁凍結顯示最後一個停住的登入畫面（`FrozenScreenLayer`），不畫原生主功能表，之後才在背後帶 PTT 過去。
- 列表 session 在斷線時被 disable 成 idle。`beginExternalNavigation({ fromIdle: true })` 讓它照樣停進外部 hold；否則 `s<板>` 落地那一幀 idle 會直接 seed，採用 server 的預設游標，之後的 `<編號>⏎` 就和本地選取對不上。列表好讀沒開時維持 idle。
- 收手：自己登出不回；這條連線從沒登入過（重連失敗）就保留上一份；登入後離開主功能表、或 deep link 也在等登入（使用者剛給的連結較新）就作廢。`ReconnectResume` 要建在 `DeepLinkController` 之後，同一次 settle 讓 deep link 先跑。
- 開關：好讀行為，跟著好讀開關（`enableEasyReading`）。好讀關掉時斷線不記，重連途中才關也在出發前作廢，停在主功能表。
- 待回目標平常只在記憶體（同 deep link）；例外是 APK 回收重建與下面的開站接回，兩者都走 localStorage `SNAPSHOT_KEY`。debug 錄製檔記 `reconnectResume.capture／restoreSnapshot／countdown／cancel／dispatch／discard`。

### 回到原處途中畫面不換（#188）

好讀開著時，回到原處替使用者送鍵經過的畫面（主功能表、選看板的 prompt、落地後列表好讀接手前的原生列表、重建搜尋結果的每一步）都只是資料：`ReconnectResume.holding` 是 `term_view._navigationHeld` 的一員，握住期間 PTT 的格線畫面不畫，畫面停在握住前的那一幀，與 AID 跳文、捷徑搜尋同一套（#157）。

- 握住：等待中的計畫（倒數不握，#315）遇到登入後主功能表的第一幀（`change`，比畫面重畫早）就握，到那一幀 settle 為止（`RECOVERY_ARRIVAL_HOLD_MS`）；出發（`_dispatch`）時改握整趟（`RECOVERY_DRIVE_HOLD_MS`，含 `resumeSearchResults`）；結束時停在文章列表（或看板列表）、列表還在外部 hold 或等靜置探針接手 ⇒ 再握到列表好讀畫出第一頁（`pagePresented`，`RECOVERY_PRESENT_HOLD_MS`）。
- 放開：落地（文章本來就由好讀畫）、列表好讀接手、失敗或找不到（停在哪就照使用者自己走到那裡的樣子畫：列表好讀接手的照樣接手，其餘照舊）、作廢（deep link、使用者先走開、好讀關掉）、取消、斷線、各階段逾時。放開時通知首頁儀表板重新判定，並讓 view 畫出現在的畫面。
- 斷線重連與 APK 回收：登入流程的畫面照舊畫（使用者可能要自己輸入，例如重複登入的詢問；重新連線的按鈕與登入畫面上的輸入都不取消，倒數的輸入監聽要等提示出現才開始）。登入後主功能表那一幀前面畫著的是登入畫面，不是使用者原本那頁，所以和開站接回一樣由首頁儀表板蓋住：計畫還在等主功能表（`awaitsReconnectMenu`）時，儀表板每一幀都判定一次（`home_dashboard._onFrame`，不等 settle），主功能表一完整（有「我的最愛」）就出現並放開自己的 hold，主功能表第一次畫出來就在儀表板底下。主功能表 settle 時 arrival hold 結束，進入和開站接回同一個 3 秒倒數（#315）：首頁是活的、不握，提示寫「即將回到斷線前的位置：<板> 看板／的文章」；倒數完或點提示才出發，出發後 `_dispatch` 握整趟，儀表板一直蓋著直到落地。不分「斷線後有沒有畫過登入畫面」：真 PTT 重連一定經過登入畫面，一律蓋。主功能表沒有「我的最愛」時（測試站）沒有儀表板：主功能表 settle 後原生主功能表在提示底下畫出來（同開站接回），出發後再握。
- 蓋著時的提示與點擊：途中照常閃「回到斷線前的位置：<板>…」（`aidNavigation.startResume` 的進度提示），儀表板不抓我的最愛（線路留給回到原處）。點看板卡片、信箱等動作一律被擋下並閃 `serializedOpHint`（「回到斷線前的位置，請稍候…」／「回到上次的地方，請稍候…」），回到原處照走，不被取代；點卡片時連返回堆疊的看板層也不先開。
- 開站接回（斷線重連與 APK 回收同）：等待中的計畫不算路過，主功能表第一幀就由首頁儀表板蓋著（#187 的 arrival hold），倒數期間儀表板照常出現在提示底下（主功能表有「我的最愛」時；沒有時照舊是原生主功能表）；出發後儀表板一直蓋著，直到落地。
- 回到文章：途中會進那個看板的文章列表，列表好讀卡片會短暫出現再換成文章，與任何跳文相同（列表不是原生畫面，這裡不擋）。
- 好讀關著不握。

## 開站回到上次的地方

Search results with tracked query metadata are reconstructed after the shared
board-resume transaction; see [search-result recovery](article-search.md#recovering-search-results).
The full-list fallback described above still applies when the accepted query
is unknown, and to unidentified result articles. Search result numbers are
not treated as stable identities across reconnection.

Search-result viewport anchors travel separately from full-board list numbers.
The query restorer verifies the saved row's content in the rebuilt results,
then requests the new result number and saved row pixel offset through
`ReadingRecord.restoreList()` before releasing external navigation. See the
search-result recovery document above for bounds and ambiguity handling.

同一支 `reconnect_resume.js`、同一個 `startResume` 與 `'reconnect-resume'` 決策表列，只是書籤存在本機、下次開站才用。手機瀏覽器回收分頁、APK 被系統關掉、使用者自己關掉再開，原生 App 會回到上次的畫面，這裡也一樣。

- 存：`visibilitychange`→hidden 與 `pagehide`（APK 另有 `pttandroid:stop`）呼叫 `saveSnapshot`。只在「已登入、連線中」時存「現在斷線的話要回哪」（`resumePlanFrom`），否則清掉存檔 ⇒ 登出後關掉、還在登入畫面關掉，下次都不會跳走。不上雲。
- Foreground checkpoints also save settled article/list locations and viewport
  scroll changes with a 500 ms trailing throttle. This covers page destruction
  without a background or shutdown callback. Checkpoints re-read the current
  location, skip recovery and navigation transactions and temporary input
  screens, and clear the saved location on explicit logout. Existing lifecycle
  callbacks still save immediately when delivered. A page killed before its
  first checkpoint can still have no saved location.
- Unload captures the still-visible location before the browser may change
  mobile layout geometry. If later lifecycle events see different geometry in
  the same reading place, they retain that visible snapshot instead of
  recomputing its viewport using changed row heights. Foreground checkpoints
  wait for stable geometry and do not run while the document is hidden.
- 接：開機讀一次就刪（`readSnapshot`）。`bootResumeMode`：好讀關 ⇒ 不接；APK 回收重建 ⇒ 計畫不帶 `fromOpen`，同斷線重連，也走倒數（#315，提示用「斷線前的位置」字樣）；其餘 ⇒ 計畫帶 `fromOpen`。超過 `SNAPSHOT_MAX_AGE_MS`（12 小時）不接。
- Countdown before setting off (#314, #315): once login reaches the main menu, a floating toast reads 「即將回到上次的地方：<板> 看板／的文章」 (a reclaim or reconnect return, which goes through the same countdown, reads 「即將回到斷線前的位置：…」 instead) (`#resumeLastPlace`) with a thin bar along its bottom edge that empties over `OPEN_RESUME_DELAY_MS` (3 s; the bar's CSS animation reads the duration from the toast's `--resume-countdown`), the same on phone and desktop. There is no 取消 button. When the bar empties, or as soon as the reader taps the toast, the run sets off after the dispatch-time checks (connected, still at the main menu, no AID run, no pending deep link, no serialized operation, idle command queue) and calls `startResume`. Any other input while the toast shows (a press outside the toast, a touch, a wheel, a scroll of the home dashboard, a key) cancels at once: the toast disappears without a hint, no key is sent, the plan is dropped (the snapshot was already consumed at boot), and the reader stays home; the input itself goes on to the page. These inputs are watched by window capture listeners only from the toast's appearance until the countdown ends, so input during the login screens never counts. Leaving the main menu, a disconnect, or a deep link during the countdown also discards it. A cancel also drops a suspended search trail without a notice (`articleShortcutSearch.abandonRecovery('cancel')`); the other reasons a recovery is abandoned still explain the inactive trail. The toast swallows its own mouse events (`App._onUploadLayer` recognises `isResumeToastTarget`), so tapping it never reaches the terminal.
- deep link 進來時以 deep link 為準：同斷線重連的 superseded。
- 開關：沒有自己的開關，好讀開著就做（會送鍵 ⇒ 好讀行為）。e2e 預設關（同一個 context 重整會自己送鍵），live 的共用 session 也關。

Debug recordings include `reconnectResume.diagnostics` at recording start, even
when recovery decisions preceded recording. It reports the boot snapshot read
status, validity, age, effective recovery preferences, and up to 24 recent
decisions. This summary excludes navigation targets and article text. While a
Debug recording is active, its bounded recovery trace is also saved locally so
the next page can report teardown decisions as `previousRecording`. It is read
and removed on the next page load and expires after twelve hours; wire data and
bookmarks are never persisted by this diagnostic trace.
`saveSnapshot` reports whether storage was written, removed, or
failed; a non-null plan alone does not prove a successful write.

## 測試

| 層 | 檔案 | 守什麼 |
|---|---|---|
| unit | `tests/unit/reading_record.test.js` | 決策表逐格（含首頁欄）、比對規則突變、凍結語意、分派、deep link 返回錨 |
| unit（真 Chromium） | `tests/unit/home_dashboard_ui.test.jsx`「閱讀紀錄」 | 首頁：捲到中段點看板、離開、清單變了回來仍停在同一張卡片；卡片不在了不動 |
| offline e2e（手機） | `mobile_home_dashboard.offline.spec.js`「閱讀紀錄」 | 真觸控捲動 → 點卡片 → 進板 → 回首頁捲回原處 |
| unit（真 Chromium） | `tests/unit/reading_record_list.test.js` | 文章列表：設全部已讀、重新整理、`s` 取消或送出、說明選單離開／執行、文章搜尋找不到／有結果、使用者移過游標、身後的列表、外部 hold 出口（含斷線重連從 idle 停泊）、編號空間 |
| unit（真 Chromium） | `tests/unit/reading_record_board_list.test.js` | 看板列表：重新整理後還原、說明選單離開後還原、認不出、使用者按鍵作廢、外部 hold 出口 |
| unit | `tests/unit/aid_navigation.test.js`「閱讀紀錄」各條、`deep_link_controller.test.js`「原生 pmore 讀文」 | 返回錨帶列表、看板錨返回還原、失敗交回 hold、deep link 從列表或原生 pager 出發 |
| unit | `tests/unit/reconnect_resume.test.js`、`aid_navigation.test.js`「startResume」「currentPostAid」 | 斷線重連：去哪、何時出發、收手條件、鍵序列與落地還原、途中握住畫面的每個放開條件 |
| offline e2e（手機） | `mobile_recovery_hold.offline.spec.js` | 斷線重連與開站接回逐幀都沒有原生畫面：文章、列表、重建的搜尋結果；兩者的倒數時都是首頁儀表板，斷線重連的倒數可點提示出發、點別處取消；斷線重連經過重複登入詢問等登入畫面時，主功能表起每一幀都是儀表板或好讀（不是留著的登入畫面），途中點卡片只得到忙碌提示 |
| unit（真 Chromium） | `tests/unit/reconnect_resume_open.test.js`、`reconnect_resume_renderer.test.js` | 開站接回：存檔時機與清除、開機模式、3 秒倒數與進度條、點提示立刻出發、提示出現後的輸入取消、走開／deep link／斷線作廢；APK 回收重建 |
| unit（真 Chromium） | `tests/unit/list_mark_read_viewport.test.js` | 前已讀後未讀（遷移後行為不變） |
| offline e2e | `scenario_navigation.offline.spec.js`「跳文 → 返回之後，閱讀紀錄記著開文前的列表視野」 | 真 boot 鏈上身後列表的交接 |
| offline e2e（手機） | `mobile_list_cards.offline.spec.js`「閱讀紀錄：卡片模式量到的視野頂端」 | 卡片模式的列表量測 |
| offline e2e（手機） | `mobile_reading_restore.offline.spec.js` | 換行版面＋多分塊長文：讀到中段 → 重讀 → 還原回同一列同一處（合成文章） |
| unit（真 Chromium） | `reading_position_preview.test.js`「反向讀取尚未接合時的採樣」 | tail 列記成絕對列索引 |

列表上原生交易的完整來回（`v` → prompt → `v⏎` → 列表重畫 → 靜置探針 → rebuild → 補頁 → 還原），offline 卷做不出來：cassette 不回應 `v⏎`、`s<板>⏎` 的重讀，所以由上面兩支真 Chromium 的 unit 驅動真的 ListSession／BoardListSession 與功能模組守護。
