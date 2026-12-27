# 說明選單好讀（`help_menu.js`／`components/HelpMenu`）

動 `src/js/help_menu.js`、`src/components/HelpMenu/**` 前先讀。

## 為什麼

PTT 2026-10 起（pttbbs `main@908bb063` 的 cmd_t 系列）`h` 說明改成**可點的游標選單**
（`mbbsd/psb.c#cmd_show_help_layers_inner`），看板列表、文章列表、主功能表、閱讀文章（`more.c`）、
編輯器（`edit.c`）共用。舊版是 pmore 顯示的文字檔，文章好讀會把它當長頁接手；新版是分頁的選單
（pageState 判不出，停在上一個值或 0），好讀完全不接手，手機上只剩縮小的 80 欄格線。

好讀開著（pref `enableEasyReading`；說明選單沒有自己的開關，好讀關著時一律原生）時改由彈窗（桌機）／
bottom sheet（手機）一次列出**全部頁**的指令，點一下＝執行。

## PTT 端事實（讀碼，CONFIRMED）

| 項目 | 內容 | 出處 |
|---|---|---|
| 版型 | row 0 `vs_header(caption, "操作說明 (Help)")`；row 1 反白 `  按鍵 / 標籤 … 功能說明`；row 2.. 每列一項 `  (鍵) 名稱<補到 28 寬>  說明`；底列 footer caption「操作說明」＋多頁時 ` [第 x/y 頁]`＋按鈕＋靠右 `(q/←)離開`，有小天使時多 `(h)小天使` | `psb.c#cmd_show_help_layers_inner`、`psb_help_print_row` |
| 每頁項數 | `t_lines - 3`；起始 `curr = 0`（恆從第 1 頁開始） | 同上 |
| 分頁對齊 | 鍵盤路徑 `base = (curr / rows) * rows`；唯一例外是 server 端滾輪 `base ± 1`（client 送 SGR 才有，pref `mouseServerReport` 預設關） | 同上 |
| 執行 | Enter／→ 回傳 `items[curr].keys[0]`，`bbs_cmd_help` 把它當使用者按的鍵重新派送（`ctx->redispatch`） | `psb.c#bbs_cmd_help` |
| 其餘鍵 | ↑↓（k/p/^P、j/n/^N）、PgUp/PgDn（±rows，夾在範圍內）、Home/`0`、End/`$`、`h`＝小天使、`q`/←＝離開；其他鍵忽略 | 同上 |
| caption | 呼叫端給的（「我的最愛」「文章閱讀」…）⇒ row 0 開頭就是 `【我的最愛】`，**長得像看板列表標題** | `psb.c`、`more.c:166` |

## 流程（`HelpMenuController`，phase：idle／open／detaching／detached／leaving／native）

- 每個 `screenSettled`（跳過純本地重繪）解析畫面。認得出且 idle：好讀關著或起點不是第 1 頁 ⇒ `native`
  （這一次交給原生，直到畫面離開說明選單）；否則 `open`。`native` 只由這些自動判定（與下面的頁數變了、離開逾時）進入；
  彈窗沒有改看原生畫面的按鈕——好讀開著時唯一回到原生的方法是好讀開關。
- **補頁**：還缺頁就送一個 PgDn，等到下一頁的幀才送下一個（一次一個在途，pttbbs typeahead 會吞中間幀）。
  佇列有命令在途（例：看板列表 session 送 `h\f` 的那筆）就延後重試。下一頁等不到（下面「等 PTT 多久」）⇒ 只列已拿到的頁、不重送。
- **執行第 t 項**：`Home → PgDn×⌊t/每頁⌋ → ↓×餘數 → Enter`，與當下游標在哪無關（補頁後游標在最後一頁）。
- **離開**＝`q`、**小天使**＝`h`，兩者都等畫面離開說明選單才回 idle；
  送出之後 server 畫的說明幀（Home／PgDn 的回應）一律不理，不會再彈。
- 合併各頁以身分（鍵＋名稱）去重；中間缺頁就只列到缺頁前（之後的索引不可信）。
- **認不出 ⇒ 原生**：指紋任一要素失配、任一非空白項目列解析不了 ⇒ 整張不認。守護
  `tests/unit/parse_failure_degrade.test.js`「說明選單好讀」。

- **好讀頁留在彈窗底下（#160、#191）**：從好讀文章、好讀文章列表或首頁儀表板按 `h`（或說明按鈕）時，文章好讀／`ListSession._beginHelp`／`HomeDashboard.takeKey` 先呼叫
  `helpMenu.expect()` 再切原生鏡像。`holding` 為真期間 `term_view._navigationHeld()` 成立 ⇒ redraw 走 held 分支，PTT 的說明幀一張都不畫，
  好讀長頁與閱讀位置原封不動。結束條件：說明選單結束回 idle、這一次交給原生（`_toNative`：
  認不出起點、頁數變了、`q` 送出 30 秒後 PTT 仍畫著說明選單）、或 PTT 沉默 `HOLD_TIMEOUT_MS` 仍沒有說明選單；結束時 `view.navigationEnded()` 補畫被擋下的那一幀。
  首頁儀表板在 hold 期間不因說明畫面收起，hold 解除後照常判定（見 `docs/home-dashboard.md`）。
  A dashboard held after an open PTT lost brings PTT back to the main menu before `expect()`, so the sheet opens once PTT is there.
  看板列表平滑捲動按 `h` 也一樣（#192）：`BoardListSession._beginHelp` 呼叫 `helpMenu.expect(this)`，原生說明幀不畫、看板列表留在彈窗底下。
  不是從好讀頁要求的說明選單（好讀關著的原生主功能表…）不 hold。守護：`tests/unit/help_menu.test.js`「hold of the page under the sheet」、
  offline `er_function_mode.offline.spec.js`、`easy-reading-list.offline.spec.js`、`mobile_home_dashboard.offline.spec.js`（首頁，逐幀）。
- **離開後列表原地接回**：彈窗離開（cancel）時，hold 解除的同一幀文章列表就接回去，不等靜置探針（`ListSession.resumeAfterHelp`）。
  從 hold 住的列表關掉彈窗（`q`／Esc）＝PTT 只收到說明選單的鍵，重畫的就是彈窗底下那份列表 ⇒ 列表**保留緩衝**（還回 `_beginHelp`
  記下的板名，不從 PTT 的單一頁 rebuild），而且先接回、再交回閱讀紀錄的書籤，還原在同一幀套用，視野一格都不動。
  交給原生之後才離開的（使用者可能在原生畫面執行了項目）照舊 rebuild、書籤先交回；執行某一項不還原。
  看板列表同理（#192）：`expect(this)` 記下要求的那個列表，結束時把同一幀交給它的 `resumeAfterHelp`；`h` 以 `keepList` 送出，
  `_enterNative` 把列表收進 `_helpList` 而不丟緩衝，關掉彈窗且落地仍是同一種看板列表 ⇒ `_resumeHeldList` 原樣接回（列、選取、視野都不動），
  其他結束方式交給靜置探針重建。
  守護：`tests/unit/reading_record_list.test.js`「the sheet over the easy-reading list closed」、
  `reading_record_board_list.test.js`「說明選單（h）關掉彈窗」、`board_list_keys.test.js`、offline
  `easy-reading-list.offline.spec.js`「leaving the help menu keeps the list where the reader scrolled it, every frame」（逐幀量視口）。

## 等 PTT 多久（#446）

PTT 慢不算失敗。說明選單送出的鍵不走命令佇列，每個等待都經 `js/answer_wait.js#whenAnswerLost` 掛在 `ptt_line` 的時鐘上：
PTT 完全沒有送東西達 `SILENCE_MS`（4.5 秒；任何收到的位元組重新起算）才放棄，另有命令佇列同一條保底——PTT 一直送別的東西、
30 秒（`STEP_MAX_MS`）仍沒有答案也放棄。總共花了多久、分幾次回答都不算數。

| 等什麼 | 放棄時 |
|---|---|
| 說明畫面第 1 頁（`expect()` 起算，`HOLD_TIMEOUT_MS`＝`SILENCE_MS`＋一個 tick，讓送說明鍵的命令先自己收尾） | 彈窗收起、hold 解除，提示「PTT 沒有回應，操作說明未開啟，重新整理以更新畫面」（`helpMenu_noAnswer`；讀者自己收起的載入中彈窗不提示） |
| 下一頁（`PgDn` 之後） | 只列已拿到的頁 |
| 離開說明選單，從 PTT 自己畫面要求的（`q`、執行某一項、小天使之後） | `_toNative` |
| 離開說明選單，好讀頁 hold 住的（`q`） | 不放棄：只記一次 log（`helpMenu.leaveUnanswered`），好讀頁照舊留著、不提示，晚到的回答照常接回頁面。只有 PTT 送出並停下來的畫面在 30 秒後仍是說明選單才 `_toNative` |

`q` 永遠沒有回答的 hold 頁面沒有任何提示，維持原樣；原生畫面不得蓋掉好讀頁。

## 從好讀頁要求的說明：彈窗與 PTT 分離（#222）

從好讀頁（文章、文章列表、看板列表平滑捲動、首頁儀表板）要求、而且 hold 住的那一次（`expect()` 時 `holding` 為真 ⇒ `_detachable`）
不再讓彈窗一直接著 PTT 的說明畫面，而是讀完就離開，彈窗留著當成一份「這一頁可以按的鍵」清單：

- **立刻送說明鍵**：兩種列表的 `_beginHelp` 都以 `noSync` 送 `h`，前面沒有游標同步那一腿；看板列表還會砍掉線上的背景抓取
  （`flushPendingKind` 掉排隊的 fetch、`_expediteBackground` 讓在途那筆不等完）。文章列表的 `_enterFunctionMode` 本來就 flush 佇列。
- **按下去就開（phase `loading`）**：`expect()` 當下就開彈窗，跟 `/` 開搜尋彈窗一樣不等 PTT——清單區只有一行安靜的「讀取操作說明中…」
  （`data-help-pending-text`，沒有轉圈），標題先是不帶 caption 的「操作說明」。高度一開始就是上限（snapshot `fill`：手機 `MobileSheet fill`
  ＝`.mobileSheet` 的 max-height、桌機 Modal 的 `--modal-content-height`＝內容上限），列到了也不長高；收起滑出時沿用開的那一次的 fill。
  第 1 頁到了在同一個彈窗裡原地補上列（`open` 一路為真，不重播滑入），焦點落在第一個可選的項目（讀者已經把焦點放在某一列就不動）。
  - 等 PTT 的期間不是說明選單的畫面（列表自己的幀、更早的回應）一律不理。
  - PTT 沉默 `HOLD_TIMEOUT_MS` 仍沒有說明畫面 ⇒ 彈窗收起、hold 解除，什麼都不送。
  - 說明畫面不是從第 1 頁開始、頁數變了 ⇒ `_toNative`（彈窗收起、交給原生，同以前的退路）。
  - **等待中關掉**（關閉鈕、返回、Esc）：彈窗立刻收起、先不送任何鍵（PTT 可能還沒畫出說明畫面，這時送 `q` 會落到頁面上）；
    說明畫面一出現 ⇒ 不補頁、直接送一個 `q`（線上有命令在途就延後重試），之後同「分離之前關」：PTT 回到頁面、頁面接回、hold 解除。
    說明畫面始終沒來 ⇒ 逾時收場，一個鍵都沒送。逾時之後才來的說明畫面不是這一次的要求（以前就如此：當成沒人要求的造訪）。
- **說明鍵從 keydown 送出**：彈窗在 keydown 當下就成了 modal，同一顆鍵之後的 keypress 是另一個事件（Chrome 的 RawKeyDown／Char 分開送），
  會被 modal 擋掉、PTT 收不到。所以文章（`_leftoverKey`）與首頁（`takeKey`）在彈窗開成 `loading` 時自己從 keydown 送出那顆鍵並擋下預設；
  兩種列表本來就從 keydown 經佇列送 `h\f`。
- **第 1 頁不等靜置**：等待中每一幀（termBuf 的 `change`，30 ms 更新計時之後）就解析一次。PTT 清畫面後由上往下畫、底列 footer 最後畫，
  解析要同時有 row 0 標題、row 1 欄位列、底列 footer 且項目之間沒有空洞 ⇒ 解析得出來就是完整的第 1 頁，馬上補上列、送下一頁的 PgDn，
  不再多等 `SETTLE_MS`（50 ms）。之後那一頁的靜置會再解析一次，以它的列為準（`_earlyPage`）。只用在第 1 頁；後面的頁照舊等靜置。
- **後補頁**：其餘頁在彈窗後面照舊一次一個 PgDn 補。
- 量測（offline-mobile、手機文章列表、按鍵到各階段的 ms；說明畫面在 `h` 送出後立刻餵＝RTT 0）：
  改前 1×：送出 9、解析 101、彈窗第一幀 150、滑入停妥 373；改後 1×：彈窗第一幀 32、送出 9、解析 67、列畫出 96、停妥 240。
  4× CPU 降速：改前第一幀 390、停妥 637；改後第一幀 166、列畫出 376、停妥 485。同條件下 `/` 的搜尋彈窗：1× 第一幀 58、停妥 270；4× 第一幀 253、停妥 520。
- **分離**：全部頁讀到（或補頁逾時放棄）⇒ 在彈窗後面送一個 `q`（phase `detaching`；線上有命令在途就延後重試）。
  畫面離開說明選單 ⇒ phase `detached`：解除 hold（`navigationEnded` 補畫）、把同一幀交給要求者的 `resumeAfterHelp(true)`、閱讀紀錄書籤以「離開」交回。
  整段好讀頁都留在畫面上，原生的說明幀一張都不畫；hold 一路涵蓋 `q` 的來回與頁面接回。
  `q` 送出 30 秒後 PTT 仍畫著說明選單 ⇒ `_toNative`（彈窗收起、交給原生）；PTT 沒有回答則 hold 照舊（上面「等 PTT 多久」）。
- **點一項**：彈窗收起，把該項**第一個這一頁不擋的鍵**（`helpItemKey(item, refuses)`：`^X`→Ctrl+X、`←`／`Enter`／`PgDn`…→ 同名鍵、單一字元→ 本身；
  有非數字鍵就先試非數字鍵，所以 `0/Home` 在兩種列表都送 Home，因為文章列表的 `0` 會開始數字跳號）
  經 `view.sendKeyAsUser` 交給這一頁自己的按鍵處理，與實體鍵盤同一條分派（搜尋鍵會開搜尋彈窗、列表鍵走列表…）。
  分離完成之前點的：彈窗先收起、`q` 立刻送出（補頁中也一樣），那個鍵等 PTT 離開說明畫面、頁面接回之後（`setTimeout 0`）才打；
  中途掉進 `_toNative` 等退路 ⇒ 這個鍵丟掉。
- **關閉**：已分離的彈窗關掉什麼都不送；分離之前關 ⇒ 收起並立刻送 `q`。
- **不可用的項目**：每一頁提供 `wouldRefuse(key)`，沿用自己的分類表（`ListSession`／`BoardListSession` 的 `_classifyKey`＋搜尋鍵、
  文章的 `articleWouldRefuse`、首頁的 `homeKeyAction`）。所有鍵都被這一頁擋下的項目、說明鍵本身（`h`／`H`／`?`，顯示為不可用而不是拿掉）、
  沒有單一鍵的項目（如 `1-9`）都是不可用：變暗、不能聚焦、`disabled`＋`aria-disabled`，鍵盤 ↑↓ 跳過。小天使在這種造訪裡不給（snapshot `angel` 為假）。
- **列表的選取不動**：`ListSession` 在 `_beginHelp` 記下讀者的選取（`_helpSelection`），`resumeAfterHelp` 接回後還原，PTT 的游標只當同步起點；
  看板列表的 `_resumeHeldList` 本來就從 `_helpList` 還原選取。
- 不是從好讀頁要求的說明選單照舊走上面的「接著 PTT」流程（Home→PgDn→↓→Enter 執行、`q` 離開）；不快取、動畫不變。
- 守護：`tests/unit/help_menu.test.js`「the detached sheet (#222)」「the loading sheet (#222)」、`help_menu_modal.test.jsx`「a detachable visit」
  「closing the loading sheet」、
  `board_list_keys.test.js`、`reading_record_list.test.js`「help from the list」、`home_dashboard.test.js`「help at home」、
  `easy_reading_leftover_key.test.js`（`articleWouldRefuse`）；offline `easy-reading-list`、`board_list`、`mobile_home_dashboard`、
  `mobile_help_menu`「the sheet opens at the keypress」（逐幀：餵說明畫面之前彈窗已開、沒有一幀畫原生說明、彈窗高度不變；送出的 bytes）。

## UI

- 桌機：Mantine Modal，三欄（鍵／名稱／說明）用 subgrid 對齊；焦點在第一項，↑↓／Home／End 移動、Enter／→ 執行、
  q／←／Esc 離開（同原生鍵位）。開著時經 `App.setModalOpen("helpMenu")` 擋終端機鍵盤。
- 手機：`MobileSheet`（系統返回＝離開），每項兩行、至少 44px 高，不畫鍵盤游標底色與焦點框。

## 入口

- 桌機：照舊按 `h`，或點底列的 `(h)說明` 功能鍵按鈕（好讀文章裡 `h`／`H`／`?` 與說明按鈕仍走原生路徑，選單 sheet 疊在鏡像上；#160）。
- 手機：底部工具列「更多 → 操作說明」（`mobile_toolbar.js` 的 `help`：底列寫著 `(h)說明`／`(h)按鍵說明` 且游標不在輸入欄才出現；
  主功能表不給，理由同 `contentTools`：sheet 多一列就蓋住整個選單、遮罩點不到，守護 `mobile_sheet.offline`「點遮罩」），
  送 `h`（`sendKeyAsUser`，與實體鍵盤同一條分派）。手機的卡片／好讀文章畫面會收起底列，原生提示點不到。

## 連帶修正

- `board_note_skip.boardEntryArms`：說明選單 row 0 的 `【我的最愛】` 曾被當成看板列表，在說明選單點項目
  （↓…⏎）會誤 arm 跳過進板畫面（2026-10-18 錄製檔 `boardNoteSkip.arm`）。說明選單一律不 arm。

## 閱讀紀錄

從文章列表／看板列表按 `h` 時，列表好讀與看板列表平滑捲動會切原生鏡像（從 hold 住的列表要求時保留緩衝，見上）。說明選單認出來就向閱讀紀錄領書籤
（決策表 `help-menu`），畫面離開說明選單時交回：離開＝回到列表的原處，執行某一項＝不還原。規則見
`docs/reading-record.md`，守護 `reading_record_list.test.js`／`reading_record_board_list.test.js`「說明選單」。

## 守護

- `tests/unit/help_menu.test.js`：實錄兩頁（`fixtures/help_menu_rows.js`）解析、突變、送鍵、控制器流程、誤 arm。
- `tests/unit/help_menu_modal.test.jsx`：元件（桌機／手機）合併列出、點擊、鍵盤、沒有原生畫面鈕、小天使。
- `tests/e2e/offline/help_menu.offline.spec.js`／`mobile_help_menu.offline.spec.js`：合成畫面
  （`helpers/help_menu.js`）走真 boot 鏈、真滑鼠／鍵盤／觸控送出的 bytes。
