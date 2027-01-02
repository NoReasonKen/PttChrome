# 好讀模式（EasyReading）架構與踩坑

對應 `src/js/easy_reading.js` + `src/js/term_buf.js`(settle pageState) + `src/js/term_view.js`(render) + `src/js/pttchrome.jsx`(切換/按鍵)。
狀態旗標：CONFIRMED（已 e2e 實證）/ guess。

## 呈現範圍（決策，2026-11-15，#231）

好讀模式是為了閱讀：它只呈現列表形與文章形的頁面。主功能表的各區依擁有者的裁定分成兩類。**不呈現的區是決定，不是待補的缺口**：好讀開著時它們沒有入口——首頁儀表板擋下它們的主功能表按鍵並給「好讀模式目前不支援這個按鍵」錯誤提示（#191，`home_dashboard.homeKeyAction`），沒有按鈕、說明選單列、深層連結或斷線重連的恢復路徑通往它們。要用它們，關閉好讀模式改用 PTT 原生操作。

| 主功能表項目 | 好讀模式 | 說明 |
|---|---|---|
| 我的最愛 | 呈現 | 首頁儀表板的我的最愛區塊（`docs/home-dashboard.md`） |
| 分組討論區 | 呈現 | #229 |
| 私人信件區（信件列表、一封信） | 呈現（只讀信） | #196；見下「信箱」 |
| 休閒聊天區（線上使用者列表、查詢網友） | 呈現（只看名單與查詢） | #199；見下「線上使用者」。入口是首頁儀表板的「線上使用者」，休閒聊天區子選單沒有入口 |
| 精華公佈欄 | 不呈現 | #195 已以不實作關閉 |
| 個人設定區 | 不呈現 | #200 已以不實作關閉 |
| 系統資訊區 | 不呈現 | #201 已以不實作關閉 |
| 娛樂與休閒 | 不呈現 | #198 已以不實作關閉 |
| 編特別名單 | 不呈現 | #197 已以不實作關閉 |
| 離開，再見 | 不呈現 | 由系統的返回（首頁按返回提示「再按一次」後離站）或關閉 App 取代；手機按鍵列的一鍵登出是 PttChrome 自己的操作 |

### 信箱（#196）

- **入口**只有首頁儀表板的「開信箱」（有沒有新信都在，`docs/home-dashboard.md`）：`Ctrl+Z m` → 列表好讀接手 `【郵件選單】`。私人信件區子選單的其他項目（寄信、群組寄信…）沒有入口；首頁按 `m` 與其他不呈現區一樣擋下。
- **信件列表**＝列表好讀的另一種列表（`list_session.classifyListScreen`：標題 `郵件選單`＋底列 caption ` 信件列表 `／舊 ` 鴻雁往返 ` ⇒ clean-list，身分鍵 `screen_titles.MAIL_LIST_KEY`，永遠不是板名）。與文章列表的差別：欄位照 `mail.c#maildoent`（游標格＋`%5d` 編號、cell 7 已讀標記、日期從 9、寄件人從 15、標題從 30；手機卡片 `list_card.CARD_LAYOUT.mail`）；沒有推文數、置底、AID；黑名單不套用（不藏列、不掛作者／標題）；已讀標記 ` `／`m`／`r` 已讀、`+`／`M`／`R` 未讀。表頭（row 2）是 `30;47` 的一條，但右端的 `(容量:n/m篇) ` 是綠底（實機畫面），所以在郵件選單標題下只看容量標籤之前那段（`screen_titles.listHeaderReversed`）；少了這條，整個信件列表不會被認成列表，停在原生畫面。
- **讀信**＝文章好讀（信件的 pmore 狀態列與文章同形）。`←` 回信件列表、再 `←` 回首頁。
- **頁面堆疊**（手機）：首頁儀表板是信件列表的下層、信件列表是一封信的下層，和看板／文章一樣（[article-swipe-drawer-spec.md](article-swipe-drawer-spec.md)「Pages in the stack」）。一封信沒有看板（標頭沒有「看板」欄），在堆疊裡以 `MAIL_LIST_KEY` 當它的板（`stack_handoff.articleBoard`）；回到信件列表時，剛讀的那封在下層就顯示已讀（cell 7）。一封信可以從左緣右滑回信件列表（`ArticleGestures.mailSwipeable`），但左滑不開抽屜：抽屜裡的推文、同主題、同作者對信件都不適用。
- **按鍵**：信件列表留方向鍵／翻頁／Home／End、數字跳號、`h` 說明、`←`／`q`／`e` 離開，讀信用 `mail.c#mail_comms` 讀信的全部鍵（`→`／Enter／`r`／`l`／`L`）；其餘（回信、轉寄、刪信、標記、全部已讀、信件夾、搜尋 `/` `?` `a` `Z` `s`、文章列表的原地鍵）擋下並提示。讀信時回信鍵（`y` `Y` `r` `R`）與同標題跳擋下（寄信、回信是 #230）。
- **依據**：信件列表的畫面（標題、表頭與容量標籤的顏色、短信箱、80x45）已對照過實機；讀信畫面、空信箱與舊 caption 沒有實機畫面，形狀照 pttbbs 原始碼（`mail.c#mailtitle`／`maildoent`／`mail_comms`／`m_read`、`read.c#i_read_caption`、`menu.c` ZA），e2e 用 `tests/e2e/helpers/mail_box.js` 的受控信箱。空信箱（`vmsg("您沒有來信")`）由「開信箱」按一個空白鍵清掉、留在首頁並提示。

### 線上使用者（#199）

第一階段做列表本身：認得、做成卡片、捲動與跳號。第二階段做查詢網友（下面「查詢網友頁」）。第三階段做首頁入口、頁面堆疊、按鍵政策、`f`／`F` 的接線與工具列入口。

- **入口**只有首頁儀表板的「線上使用者」（瀏覽區，分組討論區旁，`docs/home-dashboard.md`）：`Ctrl+Z u`（`menu.c` ZA → `t_users`），列表好讀接手。主功能表的 `T`（休閒聊天區）與它的子選單照舊沒有入口，首頁按 `t` 與其他不呈現區一樣擋下。名單要 PERM_LOGINOK：訪客按 `u` 時 PTT 什麼都不開、重畫主功能表，入口一看到沒有 ZA「快速切換」底列的主功能表就失敗。PTT 給的列表在 `USER_LIST_PRESENT_MS`（1 秒）內沒有被列表好讀呈現也失敗。兩種失敗都提示「開不了線上使用者名單」（錯誤等級），留在首頁。別的操作正在驅動 PTT 時只提示忙碌、不送鍵。閱讀紀錄的鍵是 `home-users`（`reading_record.js`，和 `home-mail` 同一組格子）。
- **頁面堆疊**（手機）：和信箱一樣，送鍵前先把儀表板留成活的下層（`ArticleGestures.holdHomeLayer`），PTT 給了列表就讓卡片從右邊滑進來蓋在儀表板上（`enterHomeLayer`）。`←`、`e`／`E` 與左緣右滑都立刻露出儀表板，不等 PTT 回應；沒開成就丟掉這份儀表板（`dropHomeLayer`）。兩個視圖在堆疊裡是同一頁（`stack_handoff.listBoard` 把 `FRIEND_LIST_KEY` 當成 `USER_LIST_KEY`），所以切換視圖不會開新的一頁、不會丟掉下層的儀表板（[article-swipe-drawer-spec.md](article-swipe-drawer-spec.md)「Pages in the stack」）。
- **認得**：`【休閒聊天】`（全部使用者）與 `【好友列表】`（只有好友）是列表好讀的另一種列表（`list_session.classifyUserListScreen`）。條件：row 0 反白標題含其中一個、row 2 反白表頭含「編號」與「代號」、底列由 caption ` 休閒聊天 ` 找（`screen_captions.userListFooterRow`：最後一個非空白列，row 3 以後），表頭與底列之間每個非空白列都有編號、游標停在有編號的列（col ≤ 1）。PTT 的版面晚 NAWS 一次重繪，底列可能在倒數第二列、最後一列空白，所以底列一律照 caption 找，不假設是最後一列；一頁的人數是「底列列號 − 3」。說明畫面（底列 caption ` 操作說明 `）與查詢畫面沒有表頭和底列，不算列表。
- **身分鍵**：`screen_titles.USER_LIST_KEY`（`'【休閒聊天】'`）與 `FRIEND_LIST_KEY`（`'【好友列表】'`），永遠不是板名（row 0 右邊的 `看板《X》` 是上次待的看板，不讀）。兩個視圖各有自己的鍵，切換視圖等於換一個列表：列表好讀重建 buffer，編號重新從 1 開始。`screen_titles.isUserListKey(key)` 判斷一個鍵是不是使用者列表。
- **空列表**：沒有上線好友的 `【好友列表】` 只有標題、表頭和自己的底列（` 休閒聊天  (Tab)排序 (f)好友 (s)搜尋 (b)廣播 (S)顯示切換 … (←)離開 (h)說明`），沒有任何編號列。它仍是 clean-list（`emptyList: true`），列表好讀以它開始或重建（[easy-reading-list.md](easy-reading-list.md) 不變量 17a），兩端都已到底，視窗只有一列空狀態（`render/list_card.buildListEmptyRow`，`data-list-empty="friends"`／`"all"`，文字 `list_emptyFriends`／`list_emptyUsers`），不顯示 PTT 的畫面。
- **卡片**（`cardKind: 'user'`，`list_card.CARD_LAYOUT.user`）：第一行代號（粗體）與暱稱；第二行編號、動態，右側發呆時間。不顯示 pager 字元（cell 8）與故鄉欄（cell 41–57，`S` 切換的那欄）。好友（代號格亮青）的卡片有 `data-user-friend`，左緣一條青色；在 PTT 數人數與畫列表之間離站的 `< 離站中..>` 列沒有代號，卡片有 `data-user-gone`、整張變灰（用顏色，不用 opacity）。每張卡片有 `data-user-id`（代號；離站列沒有）。黑名單不套用（不藏列、不掛標註），沒有已讀標記。
- **捲動與累積**與文章列表相同：方向鍵、翻頁、Home／End、數字跳號（跳號輸入框開著時，按鍵面板的鍵與軟鍵盤打進終端機的字都歸輸入框：Enter 送出、`Esc` 與系統返回取消、⌫ 刪字，不會落到底下的列表，`term_view.promptListInput`）；編號從 1 連續、最後一頁較短。編號 1 就是頂端，往上不再探。上線的人來來去去，同一個編號在兩次讀取之間可能換人（照列表好讀既有的累積接受）。
- **按鍵**（`list_session.userListKeyClass`，兩個視圖相同）：

  | 類別 | 鍵 | 動作 |
  |---|---|---|
  | 導覽 | `↑` `k`、`↓` `j` `n`、PgUp `P` Ctrl+B、PgDn 空白 Ctrl+F、Home `0`、End `$`、數字 1–9 跳號 | 列表好讀的捲動與跳號 |
  | 離開 | `←` `e` `E` | 回首頁，下層的儀表板立刻露出 |
  | 查詢 | `q`、Enter、`→` | 查詢選取的使用者（`user_query.queryUser(core, selectedUserId(core))`） |
  | 依代號查詢 | `Q` | `user_query.promptUserQuery(core)` |
  | 切換視圖 | `f` `F` | 全部使用者 ⇄ 只看好友，見下 |
  | 說明 | `h` `?` | 說明選單 |
  | 其他 | 所有其他鍵（水球 `w`、聊天 `t`、寄信 `m`、排序 Tab、搜尋 `s` `/`、顯示切換 `S`、加減好友 `a` `d` `o`、廣播 `b`、`N`、`H`、其他 Ctrl／Alt 組合…） | 擋下並提示「好讀模式目前不支援這個按鍵」，一個 byte 都不送 |

  `H` 在 `talk.c` 是站長的隱身切換（一般使用者按了才落到說明），所以不當說明的別名。工具列送的 Enter／`→` 也是查詢，`H` 擋下（`ListSession._classifyBytes`）。這個列表沒有搜尋 sheet（`article_search.availableSearchKinds` 回空），沒有重新整理、跳到未讀、設為全部已讀、發文（row 0 右邊的看板名不是這個畫面的，`s` 是 `talk.c` 的搜尋），也沒有可以標已讀的列。
- **切換視圖**：`f`／`F`、手機工具列「更多」裡的「只看好友」／「顯示全部使用者」、桌機右鍵選單與指令面板的同名項目都送 `f`（標籤寫切過去的那個視圖；只在列表好讀拿著使用者列表、沒有 prompt 時出現，`user_list.userListToggleTarget`）。它和文章列表的原地鍵一樣是凍結交易（`ListSession.toggleUserListView`）：列表留在畫面上（不滑動、不開新頁），PTT 重畫另一個視圖後從落地的畫面重建，編號從 1 開始，沒有上線好友就是空狀態。**視圖是帳號旗標**（`UF_FRIEND`）：PTT 記在帳號上，下次從首頁進來仍是上次離開時的視圖。
- **查詢網友頁**（`src/js/user_query.js`）：點一張使用者卡片，或工具列「更多」（手機）、右鍵選單與指令面板（桌機）的「查詢網友」，都送同一串：`Q` ⇒ 等 PTT 畫出 `【查詢網友】` 提示 ⇒ 代號＋Enter ⇒ 等 PTT 回答。每一鍵都等前一鍵的回答才送。「查詢網友」只在線上使用者列表出現（`UserQuery.available()`，各入口共用）；「更多」等入口開的是 app 自己的輸入 sheet（與搜尋同一個外殼，種類 `user`，只收 PTT 帳號格式，可只打開頭幾個字，由 PTT 補完），沒有搜尋紀錄。
  - **頁面**：PTT 的查詢畫面（`talk.c#my_query`）做成一頁，疊在列表上面（列表留在底下，是活的一層）。整齊的列：代號、暱稱、經濟狀況、登入次數、有效文章、目前動態、私人信箱、上次上站、上次故鄉、戰績（五子棋／象棋）；PTT 沒畫的列（有些人沒有上次上站那列）就不出現。名片照純文字顯示（保留空行），沒有名片時寫「沒有名片」。不顯示 PTT 的格線，也不顯示「請按任意鍵繼續」那條。解析：`user_list.parseUserQueryScreen`。App Bar 標題是「查詢網友」，副標是代號。
  - **離開**：返回、系統返回、`←`（也接受 `Esc`、`q`）、或在頁面上往右滑。離開時列表立刻出現，只送一個空白鍵給 PTT 的「請按任意鍵繼續」。PTT 收到後可能先睡一下才重畫列表（`talk.c#my_query`：與上一次查詢結束相隔不到 1 秒睡 2 秒，不到 2 秒睡 1 秒，否則不睡），這段時間裡列表一直留在畫面上，PTT 的畫面一幀都不畫（`term_view._navigationHeld`）。等 PTT 畫回列表，列表好讀才把畫面收回來，列和選取都不變（`ListSession.resumeAfterHelp`）。往左滑沒有作用（沒有抽屜）。頁面上的方向鍵、翻頁、空白鍵捲動頁面。手機工具列按鍵面板的鍵（`view.sendKeyAsUser`，不是 window 上的 keydown）也由頁面接手（`UserQuery.takeKey`）：面板的 `←`／`Esc` 一樣離開、`↑`／`↓`／翻頁捲動，不會落到查詢佔線的「查詢網友中，請稍候…」提示。頁面顯示時，其餘按鍵（`Enter`、`→`、`Backspace`、`Tab`、`Del`、字母）都不會落到頁面底下被拿著的列表，一律顯示好讀的「目前不支援這個按鍵」提示；軟鍵盤打的字也一樣：單一字元當按鍵（`q` 離開、其他字元提示），輸入法的詞與貼上提示不支援在查詢頁輸入文字（`UserQuery.ownsInput`／`refuseText`，`term_view.onTextInput`）。手機工具列：「按鍵」可開關（按鍵面板在頁面出現前就開著也一樣）、按鍵面板的鍵盤鈕可叫出軟鍵盤、「更多」可開；針對頁面底下列表的動作一律關掉（推／回／發文／搜尋格留空，重整與到底反灰，「更多」裡沒有查詢網友、切換視圖、未讀、全部已讀、操作說明、全選與圖片上傳），登出反灰（PTT 被查詢佔線，送不出去）；「選取」與「設定」照常。頁面出現前（`Q`、代號送出中）整條工具列仍反灰。有別的 sheet 開在頁面上時，按鍵歸那個 sheet。
  - **失敗都留在列表並提示**：PTT 沒有這個使用者（它不畫查詢畫面，直接重畫列表）⇒「找不到這個使用者」；PTT 的使用限制（`alert_screen(" 使用限制 ", …)`）⇒ 送一個空白鍵關掉它，狀態是 ` 查詢 ` 的拒絕回到列表並提示，` 限速中 ` 繼續到查詢畫面；PTT 沒有回答（逾時）⇒ 提示，列表留著；離開時 PTT 沒有回答 ⇒ 不補第二個鍵（第一個還在路上），PTT 仍畫著查詢畫面就讓頁面回來並提示，讀者可以再離開一次；PTT 回答了別的畫面才補一個空白鍵，還是回不到列表也一樣處理。別的操作正在跑時，只給提示，什麼都不送。查詢從 `Q` 到列表回來的整段期間，終端按鍵與點擊都擋下（`setModalOpen('userQuery')`）。
  - **依據**：查詢畫面的欄位排法、名片從第 7 列起、沒有名片那一行、按鍵後的 sleep、找不到使用者與使用限制的流程照 pttbbs 原始碼（`talk.c#my_query`／`t_query`、`activity_alert`），沒有實機的名片、使用限制畫面。e2e 用受控列表（`plans`、`state.flood`、`sleepMs`），`tests/e2e/offline/mobile_user_query.offline.spec.js`。
- **查詢作者**（#254，`user_query.queryAuthor`）：在列表好讀的文章列表（不含信箱與線上使用者列表）查一篇文章的作者，結果是同一個查詢網友頁。入口：`Ctrl-Q`（與 `Alt+Q`）查選取的那一篇；右鍵選單（桌機）與卡片長按選單（手機）在文章列上多一項「查詢作者 '<作者>'」，緊跟在加入黑名單的作者項後面，查那一列（先選取它）。PTT 的 `Ctrl-Q`（`read.c#read_cmd_query`）查的是**PTT 游標那一列**的作者，所以先把 PTT 的游標移到選取的那篇（與其他作用在游標列的序列同一條同步腿，`ListSession.beginAuthorQuery`），只在 PTT 停在那篇時才送 `Ctrl-Q`，沒有代號、沒有 Enter。置底列也可以查（從編號列走過去）；作者欄不是帳號的列（已刪除的文章）沒有這一項，`Ctrl-Q` 提示「這一列沒有可以查詢的作者」。
  - **頁面與離開**：同查詢網友頁（上面）：疊在列表上、列表留在底下；離開送一個空白鍵，列表立刻出現、選取不變，PTT 睡完重畫列表後列表好讀才收回畫面（`ListSession.showsHeldList` 認得 PTT 畫回的是同一個看板的列表）。
  - **失敗都留在列表並提示，不送猜的鍵**：PTT 不認得這個作者（帳號已不存在：`my_query` 什麼都不畫，只有 `\f` 重畫列表）⇒「查不到這位作者（帳號可能已不存在）」，`Ctrl-Q` 之後什麼都不送；使用限制同查詢網友；游標同步失敗（逾時、列表變動）⇒ `Ctrl-Q` 不送，列表停在失敗狀態並提示重新整理；`Ctrl-Q` 沒有回答 ⇒ 只在 PTT 畫著查詢畫面或使用限制時才補一個 Enter（文章列表上的 Enter 會開文），否則什麼都不送。不在列表好讀的文章列表時提示「只能在好讀的文章列表查詢作者」。
  - **依據**：流程照 pttbbs 原始碼（`read.c#read_cmd_query` 對游標列呼叫 `talk.c#my_query`：找不到使用者回 `DONOTHING` 不畫任何東西，查到時從第 1 列清到底再畫，第 0 列的看板標題留著），沒有實機的作者查詢畫面。e2e 用受控文章列表（`tests/e2e/helpers/article_shortcut_search.js` 的 `goneAuthors`、`querySleepMs`，查詢畫面與 `user_list.js` 的一致），`tests/e2e/offline/mobile_author_query.offline.spec.js`（手機長按、返回、找不到作者）與 `author_query.offline.spec.js`（桌機 `Ctrl-Q`、右鍵選單）。
- **文章資訊**（#261，`src/js/post_info.js`）：PTT 的 `Q`（`bbs.c#view_postinfo`）畫一個框，裡面是文章代碼（AID）、文章網址、價格（或匿名管理編號、投票限制），按任意鍵關掉。好讀把這個框讀出來，做成 app 自己的 sheet（手機）或對話框（桌機）：文章代碼（`#AID (看板)`，與「複製文章代碼」同一格式）與文章網址各有一顆複製鈕；看板不提供網址時寫 PTT 印的那句（「本看板目前不提供文章網址」等）；價格那類的其他列照 PTT 的字列出來。PTT 的框本身一幀都不畫（`term_view._navigationHeld`）。
  - **入口**：文章列表（不含信箱與線上使用者列表）按 `Q` 查選取的那一篇；右鍵選單（桌機）與卡片長按選單（手機）在文章列上多一項「文章資訊」，緊跟在查詢作者後面，查那一列（先選取它）。好讀文章裡按 `Q`；桌機右鍵選單與手機長按選單都在「複製本篇文章連結」後面多一項「文章資訊」，手機的工具列「更多」也有（`mobile_toolbar` 的 `postInfo`）。不論從哪個入口打開，焦點都落在資訊本身而不是複製鈕，所以打開時沒有焦點框；按 Tab 才進到複製鈕。信件裡的 `Q` 維持「目前不支援這個按鍵」提示（信件沒有文章資訊）；線上使用者列表的 `Q` 是它自己的查詢網友。各入口共用同一個判準（`PostInfo.listAvailable`／`articleAvailable`），能問的時候才出現。
  - **送給 PTT 的鍵**（每一鍵都等前一鍵的回答才送，`docs/pttbbs-screen-protocol.md` §8.2）：列表上先把 PTT 的游標移到選取的那篇（與查詢作者同一條同步腿，`ListSession.beginPostInfo`），送 `Q`（**不帶** `\f`，否則 `pressanykey()` 會把它吃掉、框還沒讀到就關了），等框畫完、底列出現「請按任意鍵繼續」，再送一個空白鍵關掉它（永遠是空白，不是 `Q`——`Q` 會切換 PTT 的價格列表模式——也不是 `\f` 或 `←`），等 PTT 畫回同一個看板的列表，列表好讀收回畫面，列和選取都不變（`resumeAfterHelp`）。文章裡的 `Q` 會讓 PTT 離開 pager，框畫在文章上、關掉後是列表（`read_post` 回 `FULLUPDATE`），所以和「複製本篇連結」走同一條：`Q` ⇒ 空白 ⇒ Enter 重開同一篇，回到原本讀的那一列（`aid_navigation.queryPostAid`／`reopenAfterPostInfo`，閱讀紀錄 `post-info`）；過程中文章一直留在畫面上（`ArticleHold`）；重開的文章是從頂端重新讀的，所以在讀回原本那一列之前，畫面上一直蓋著原本那一列的文章副本（`ArticleHold.run` 的 `cover`，`EasyReading.restorePending` 為假才拿掉），不會先閃一下文章開頭。框一讀到 sheet 就開，PTT 在底下被關掉，所以關 sheet 什麼都不送，之後的按鍵照常給列表或文章。
  - **一律問 PTT**：文章本文末的「※ 文章網址」雖然免費換算得到 AID（`aid_navigation.findLocalPostAid`），價格與匿名管理編號只有 PTT 的框有；兩個入口都按 `Q`，sheet 的欄位才一致。
  - **沒有文章代碼**：框裡 AID 那列只有 `│`（`fn2aidu` 失敗）⇒ 提示「這篇文章沒有文章資訊」，不開 sheet，框照樣用空白關掉。
  - **失敗都留在原處並提示，不送猜的鍵**：列表上游標同步失敗 ⇒ `Q` 不送；`Q` 沒有回答 ⇒ 提示「讀不到文章資訊」，列表收回畫面，沒看到框就不送空白；文章裡任何一步失敗 ⇒ 文章被拿住並提示「讀不到文章資訊：重新整理以重試」（`ArticleHold.fail`）。別的操作正在跑時只給提示，什麼都不送；從 `Q` 到列表回來的整段期間終端按鍵與點擊都擋下（`setModalOpen('postInfo')`），忙碌提示是「讀取文章資訊中，請稍候…」。
  - **依據**：框的各列照 pttbbs 原始碼（`bbs.c#view_postinfo`：右框線印在第 76 欄、AID 那列在 `fn2aidu<=0` 時只有 `│`、網址列的三種替代輸出、價格／匿名／投票限制三選一），解析是 `aid_parse.parsePostInfoBox`。e2e 用受控文章列表（`tests/e2e/helpers/article_shortcut_search.js`），`tests/e2e/offline/post_info.offline.spec.js`（桌機）與 `mobile_post_info.offline.spec.js`（手機）。
- **看板資訊**（#288，`src/js/board_info.js`）：PTT 的 `i`（`bbs.c#bbs_cmd_config` → `board.c#b_config`）畫一份可翻頁的看板設定列表（PSB），`←`／`q` 才離開。好讀把每一頁讀出來，做成 app 自己的 sheet（手機）或對話框（桌機）：上面是看板名稱與板主，下面是 PTT 印的每一列，照 PTT 的順序、去掉顏色，連只寫 `[唯讀檢視]`／`(限管理人員)` 的列也照列。唯讀：沒有 `Ctrl-P` 編輯入口，管理紀錄那一列只是文字，不開閱讀器。PTT 的畫面一幀都不畫（`term_view._navigationHeld`）。
  - **入口**：好讀文章列表（含搜尋結果；不含信箱、線上使用者列表與文摘）按 `i` 或 `I`；桌機右鍵選單的「看板資訊」（在「設為全部已讀」後面，整個看板的資訊，不是那一列的）；手機列表工具列的「更多」（`mobile_toolbar` 的 `boardInfo`）。文章裡、信箱、文摘不提供；文摘與信箱按 `i` 是「不支援這個按鍵」的提示（文摘的 `i` 是 `gem.c` 自己的索引）。
  - **送給 PTT 的鍵**（每一鍵都等前一鍵的回答才送）：`i`（不同步游標）⇒ 第一頁；那一頁滿了就送 PgDn，直到某一頁沒滿或沒有新的一列（最後一頁剛好滿時 PTT 會重畫同一頁）；全部讀完就開 sheet，同時送 `←` 回列表。列表回來時選取與視野都不變；關掉 sheet 什麼都不送。
  - **失敗都留在列表並提示，不送猜的鍵**：PTT 直接重畫列表（`get_boardheader` 失敗）⇒ 提示「這裡無法查看看板資訊」，`i` 之後什麼都不送；畫面是看板資訊但讀不出來 ⇒ 送 `←`（它自己的離開鍵）回列表並提示；其他畫面一律不送鍵。別的操作正在跑時只給提示，什麼都不送；序列進行中按系統返回鍵只給「讀取看板資訊中」的提示。
  - **依據**：畫面各列與翻頁照 pttbbs 原始碼（main 35cfcf5：`board.c#bconfig_header`／`bconfig_renderer`／`bconfig_items`、`psb.c#psb_cmd_pgdn`），專案擁有者 2026-11 在手機與桌機實機確認線上是可翻頁的列表；舊版固定區塊＋`pressanykey` 的形式不支援。e2e 用受控文章列表（`tests/e2e/helpers/article_shortcut_search.js` 的 `boardInfo` 畫面，`tests/e2e/offline/board_info.offline.spec.js`、`mobile_board_info.offline.spec.js`），沒有錄製的實機畫面。
- **進板畫面**（#292、#547，`src/js/board_notes.js`）：文章列表按 `b` 開一頁，是 App 自己畫的好讀頁，跟下面的投票結果同一種（`LocalPage`，`docs/article-swipe-drawer-spec.md`「Pages in the stack」）：字級、換行、顏色、網頁連結、文章代碼與圖片預覽都跟文章一樣，圖畫自成一塊 ANSI 畫，沒有 PTT 的底列；從它的文章代碼開的文章疊在它上面。會動的進板畫面還是 PTT 自己的畫面，見下面「動畫進板畫面」。
  - **怎麼讀**：PTT 的 `b`（`bbs.c#b_notes`）用 `more(notes, NA)` 畫一個畫面就停，等一鍵；檔案再長，後面的列 PTT 也從來不送（`docs/pttbbs-screen-protocol.md`）。所以第一個畫面就是全部：頁面帶著全部內容滑進來，同時送 PTT 在等的那一個空白，讀者在讀的時候 PTT 已經回到列表待命，離開時不送任何鍵。各種第一個畫面與各自的鍵由 `readEntryScreen` 判讀；認不出的畫面不送鍵，列表留著並提示「進板畫面沒有回應」。
  - **入口**：文章列表（含搜尋結果；不含信箱、線上使用者列表與文摘）按 `b`；右鍵選單（桌機，整份列表的項目，在查詢網友那一段）；手機工具列「更多」裡的「進板畫面」（`mobile_toolbar` 的 `boardNotes`）。說明選單（`h`）列出的 `(b)進板畫面` 也不再被擋下。各入口共用同一個判準（`BoardNotes.available`）。`b` 不帶 `\f`：動畫播放中 PTT 等著任何輸入來停止它，`\f` 算不算沒有從原始碼讀定，不送就一定不會停。
  - **沒有頁面的時候**：看板沒有進板畫面 ⇒ 提示「本看板尚無進板畫面」；看板有還沒投的投票時，PTT 只送投票的詢問、不送進板畫面 ⇒ 替讀者回答晚點再說（Ctrl-C），提示那個看板正在投票。兩種都不開頁面，列表留在原處。
  - **其他都跟投票結果一樣**：到底、離開、PTT 還沒回應就離開、從頁面開別的頁、斷線、重新整理（重新送 `b`，新的畫面到了才換；這時進板畫面沒了或換成投票詢問 ⇒ 讀到的內容留著並提示）。
  - **重新整理時換成動畫**：就在同一頁上播，從 PTT 的第一個畫面開始，不先停掉再送一次 `b`（`LocalPage._play`、`LocalPageView.play`：頁面的元素改畫 PTT 的 80 欄畫面，文字藏在底下，每個靜止的畫面重畫一次）。畫法、按鍵和點一下的意思跟下面的動畫進板畫面同一份（`src/js/screen_copy.js`），離開、右滑、App Bar 和疊頁還是這一頁自己的：返回時列表照離開前的樣子立刻出現，PTT 收到它在等的鍵（播放中 `q`，「請按任意鍵繼續」空白，播完才問的投票替讀者答晚點再說並提示）；PTT 自己畫回列表時最後一幀留著，離開不送鍵。播放中再重新整理就重問一次。從這一頁開別的頁、斷線，或重新整理問到別的東西 ⇒ 頁面換回原本的文字與位置。PTT 回答前讀者已經離開頁面 ⇒ 動畫只被停掉，什麼都不播。
  - **依據**：照 pttbbs 原始碼（`bbs.c#b_notes`、`pmore.c` 的 `PMORE_AUTO_EXIT`、`poll.c#b_notes_poll`），`b` 本身沒有實機錄影。圖畫的樣子用錄影裡進板時 PTT 真的送過的四張靜止進板畫面逐格核對（`tests/e2e/helpers/recorded_drawings.js`：每格的字、左右兩半的前景與背景色、欄位、列數）。測試的 PTT 是 `tests/e2e/helpers/entry_screen.js`：`tests/unit/board_notes.test.js`，`tests/e2e/offline/board_notes.offline.spec.js`（桌機）、`mobile_board_notes.offline.spec.js` 與 `mobile_board_notes_stack.offline.spec.js`（手機）。
- **動畫進板畫面**（#292，`src/js/board_movie.js`）：從列表打開、PTT 對 `b` 的第一個畫面就是動畫時，`BoardNotes` 把它交給疊在文章列表上的另一頁（PTT 自己畫面的頁，`src/js/screen_page.js`：一個控制器、一個頁面、一套狀態機，與文章動畫共用；底下拿著的是列表），和查詢網友頁同一個外殼（`src/js/over_list_page.js`：從右邊滑進來、蓋住列表的範圍、列表留在底下被拿著、右滑離開；手機上 App Bar 跟著頁面一起滑，露出底下那頁的標題，`src/js/over_list_motion.js`，#451）。頁面上畫的是 PTT 自己的 80 欄畫面，每一列照 PTT 畫的（含底列），由共用的畫面元件另開一份來畫（`term_ui.renderScreen`，容器是標了 `data-stack-layer="boardNotes"` 的 `.main`），每個靜止下來的畫面都重畫一次，所以動畫會一幀一幀播。手機上縮放到塞滿頁寬（與格線同一條公式，`mobile_layout.gridCellPx`），桌機用終端機本身的字級。
  - **按鍵**：頁面上的鍵照打的送給 PTT（`sendMachineBytes`；`Alt`＋字母是 `Ctrl`＋字母）：互動式動畫的選項由 PTT 自己處理。只有離開鍵不送：`←`、`Esc`、`q`、返回、系統返回、在頁面上往右滑。PTT 停在「請按任意鍵繼續」時任何鍵、在頁面上點一下（桌機點一下）都是離開，PTT 已畫回列表（`ended`）時也一樣；動畫播放中點一下什麼都不做。瀏覽器的鍵（複製、貼上、F 鍵、`Alt+←`）照常歸瀏覽器；手機工具列按鍵面板的鍵與軟鍵盤打的單一字元也由頁面接手（`ScreenPage.takeKey`，`term_view.sendKeyAsUser`／`onTextInput` 經 `input_page.inputPage`）；按鍵面板的黏滯 Ctrl 接下一個字母（軟鍵盤打的字、實體鍵盤或送真 keydown 的軟鍵盤）就是 `Ctrl`＋字母，照樣送給 PTT（`mobile_layout.takeStickyCtrl` 在每個入口排在頁面分派之前，頁面的 window keydown 由 `over_list_page.js` 套用），輸入法的詞與貼上提示不支援在進板畫面輸入文字。
  - **離開**：頁面滑走、列表立刻出現，然後照 PTT 的畫面送它在等的鍵，每一鍵都等前一鍵的回答（`board_note_skip.boardNoteDecision`，與進板時略過進板畫面同一套判斷）：動畫播放中（含暫停）送 `q`；「請按任意鍵繼續」送一個空白；直到 PTT 畫回同一個看板的列表（`ListSession.standsOn`），列表好讀收回畫面，列、選取和捲動位置都不變（`pageRelease`；列表和投票結果底下一樣由 `pageHold` 拿著）。動畫播完（PTT 進到「請按任意鍵繼續」）時頁面停在最後一幀，等讀者離開。
  - **PTT 自己畫回列表**：一鍵停掉一般動畫時 pmore 回 `READ_NEXT`，`b_notes` 不再 `pressanykey`，直接畫列表（見 `docs/pttbbs-screen-protocol.md`「進板畫面」）。頁面顯示時 PTT 畫回列表 ⇒ 頁面停在最後一幀，列表立刻在底下收回畫面，離開只把頁面收掉（`ended`）；這時頁面上其他的鍵提示不支援。收回只由頁面在那一幀靜止後做（`ScreenPage._settled`）：列表被拿著時自己不收。
  - **失敗都提示，不送猜的鍵**：離開時認不出 PTT 在等什麼（畫到一半、PTT 自己的訊息）⇒ 頁面留著、提示「進板畫面還沒畫完」；離開途中沒等到列表 ⇒ 頁面帶著 PTT 現在的畫面回來並提示，讀者可以再離開一次。別的操作正在跑時只給提示，什麼都不送；從頁面出現到列表回來的整段期間終端按鍵與點擊都擋下（`setModalOpen('boardNotes')`），忙碌提示是「進板畫面處理中，請稍候…」。
  - **測試**：`tests/unit/board_movie.test.js`，`tests/e2e/offline/board_movie.offline.spec.js`（桌機）與 `mobile_board_movie.offline.spec.js`（手機），用受控文章列表（`tests/e2e/helpers/article_shortcut_search.js` 的 `notes`：會播幾幀的動畫、互動式動畫）。
- **列表上的頁面蓋著時，PTT 的畫面不是文章**：開過一篇文章後文章好讀一直是開著的，列表上也是，而 PTT 的投票結果是 pmore（`pageState` 3）。`input_page.listScreenPageHolding`（頁面的 `over` 是 `list` 且正拿著 PTT）為真時，`easy_reading.js` 不判讀、不翻頁（pmore 設定頁仍照讀），`term_view.redraw` 不累積、不讀檔頭。新的列表頁面註冊進 `screenPages()` 就涵蓋；沒寫 `over` 的當成在列表上。
- **投票結果**（#301、#546，`src/js/poll_results.js`）：文章列表按 `R` 開一頁，是 App 自己畫的好讀頁，不是 PTT 的畫面。字級、換行、顏色、網頁連結、文章代碼與圖片預覽都跟文章一樣，沒有推文、沒有分頁的底列；它自己就是一頁活的頁面，疊在列表上，從它的文章代碼開的文章再疊在它上面（`docs/article-swipe-drawer-spec.md`「Pages in the stack」）。桌機沒有疊頁，同一個控制器把頁面蓋在列表上，80 欄不換行。PTT 的翻頁畫面在任何時候都不出現。
  - **怎麼讀**（`local_page.js` 的 `LocalPage` 拿著頁面，`page_reading.js` 的 `PageReading` 讀內容，`local_page_view.js` 畫）：PTT 的 `R`（`bbs.c#bbs_cmd_poll_results` → `poll.c#poll_results`）用 `more(<板>/results, YEA)` 顯示結果。第一頁到了，頁面才滑進來；之後一次送一個 PageDown，PTT 每回一頁就接在後面（`pager_join.js`，與文章同一套接頁規則），讀者的位置不動，最後一行是「讀取中…」。讀到 100% 送 `←`，PTT 回到列表待命；空白、`→` 與 100% 時的 PageDown 都不送（前兩個會離開，最後一個 pmore 不回答）。
  - **到底**（工具列的「到底」、`End`、`$`、`G`）：跟文章一樣捲到最後一行並黏住（`bottom_stick.js`）。還在讀的時候按，後面接上來也一直停在最後，直到真正的結尾；讀者自己捲動或按別的鍵就放手。返回露出來的活頁面上也能按，黏住的狀態在真頁接手時交給真頁（`StackLocalLayer.alignReal`）。按鈕亮不亮與按鍵收不收是同一個判準（`local_page_view.js#readingPageScroll`，工具列經 `LocalPage.scrollsBy` 問），任何一種 `LocalPage` 都適用。
  - **列表在底下怎麼留著**：從送出 `R` 到離開，列表由 `ListSession.pageHold(owner)` 拿著：不送鍵、不讀 PTT 的畫面，列、選取與捲動位置不變；離開時 `pageRelease` 交還。讀完的頁面離開時 PTT 已在列表，不送任何鍵；還在讀就等眼前那一鍵的回答，再送一個 `←`。
  - **離開**：返回、`←`、`Esc`、`q`、右滑，隨時可以，列表立刻能用。頁面還沒出來就離開：列表留著，之後不會有頁面或訊息跑出來。
  - **PTT 沒有回應**（`ptt_line.js` 的 4.5 秒沉默；慢只提示一次）：已讀到的留著，最後一行是「PTT 沒有回應，重新整理以繼續讀」（`src/render/stop_line.js`，與文章同一條線），PTT 遲來的回答不會接上去。重新整理（下拉、工具列的「重整」、F5）從最後一行繼續（`:<行號>⏎`）。PTT 顯示了別的畫面：停下、不送鍵、記一筆問題，最後一行說明。
  - **重新整理讀完的頁面**：重新送 `R`，原本的內容留到新的第一頁出來才換；內容沒變就什麼都不動。
  - **從頁面開別的頁**（文章代碼、外部連結、信箱）：`LocalPage.leaveFor` 先讓 PTT 離開結果再開，期間進度條亮著，返回就放棄、頁面繼續讀。返回時頁面第一個畫面就在原處；PTT 只被帶回看板的完整列表（`s<板名>⏎` 一次送出），不會回到結果裡。沒讀完的頁面在 PTT 回到列表後從 `R` 重新核對再接著讀；結果已經變了就保留讀到的內容，最後一行是「投票結果已更新，重新整理以重新讀取」。
  - **入口**：文章列表與它的搜尋結果按 `R`；右鍵選單（桌機）「投票結果」；手機工具列「更多」的「投票結果」（`mobile_toolbar` 的 `pollResults`）。不含信箱、線上使用者列表與文摘（`gem.c` 的鍵表沒有 `R`）。各入口共用 `PollResults.available()`。
  - **沒有結果的看板**：`results` 檔不存在時 `more()` 在畫任何東西之前回 `-1`，`vmsg(「目前沒有任何投票的結果。」)` 把橫幅畫在列表的底列（` ◆ … [按任意鍵繼續]`）等一鍵。好讀讀出橫幅的訊息，送橫幅在等的那一個空白，把 PTT 自己的訊息當提示，不開頁面。
  - **依據**：照 pttbbs 原始碼（`bbs.c#bbs_cmd_poll_results`、`poll.c#poll_results`、`vtuikit.c#vmsg`、`pmore.c`），**沒有實機的投票結果畫面**：結果檔的內容與 pmore 底列的確切字樣都未見過實機。測試用 `tests/e2e/helpers/poll_pager.js`（照 `pmore.c` 寫的 pager）：`tests/unit/page_reading.test.js`、`local_page.test.js`，`tests/e2e/offline/poll_results.offline.spec.js`（桌機）、`mobile_poll_results.offline.spec.js` 與 `mobile_poll_results_stack.offline.spec.js`（手機）。投票本身（`V`）、樂透、連署不在這裡（#204）。
- **文章動畫**（#300，`src/js/article_movie.js`）：好讀文章（站內信也是：同一個 pager）按 `p`／`P`，PTT 的 `pmore_cmd_movie` 把文章當動畫播。好讀把它放在動畫進板畫面的那一頁（`screen_page.js`，同一個控制器與狀態機；動畫是另一種 `kind`，底下拿著的是文章 `ARTICLE_UNDER`）：頁面從右邊滑進來蓋住文章的範圍，一幀一幀照 PTT 畫的播（含 pmore 的動畫底列），手機縮放到塞滿頁寬。
  - **入口**：好讀文章按 `p`／`P`（`articleLeftoverKey` → `'movie'`，說明選單的 `(p)播放動畫` 也不再被擋下）；桌機文章的右鍵選單在「文章資訊」後面多一項「播放動畫」；手機工具列「更多」裡的「播放動畫」（`mobile_toolbar` 的 `articleMovie`，排在文章資訊後面）。按鍵的判準是 `ArticleMovie.available`（好讀呈現著文章、沒有鏡像、沒有操作在跑、文章沒被 hold、不在 AID 跳文中、連線中），每篇文章都可以按，不是動畫的由 pmore 自己的問句說明（下面）。右鍵選單、命令面板與「更多」共用 `ArticleMovie.offered`：再加上 PTT 開文時認出它是動畫（下一點），一般文章不提供。手機的入口只有「更多」（#300 指定的入口；長按選單不提供，與文章資訊不同）。
  - **開文時的問句**（#551，`src/js/movie_question.js`）：pmore 開一篇它認得的動畫時，在狀態列的位置問「★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]」並等一鍵。好讀開著時，app 認出底列剛好是這一句就代答 `n`（一次問句一次），文章照一般文章以文字打開；認不出的畫面不送任何鍵。判斷放在 PTT 每一幀都會經過的 `TermBuf.notify`，問句那一幀不往下傳：不會畫出來，也不會被任何等待當成回答，所以列表、文章代碼、下一篇、同主題、搜尋結果、精華區、信箱、重新整理、返回與重連後的重開都由同一處處理。打開時提示一次「這篇是文字動畫，可從「更多」播放」（返回顯示它、重新整理時不再提示）。好讀關閉時問句留給讀者。`n` 送出後 PTT 一直沒回答 ⇒ 與任何文章打不開相同（等到期限就收回、提示，讀者留在原來的頁面，返回照常；晚到的回答照常接上），問句仍不顯示（`TermView.redraw` 也不從緩衝重畫它）；這時斷線 ⇒ 不再送鍵、不顯示問句；這時關掉好讀 ⇒ 顯示 PTT 現在的畫面，直到 PTT 畫出文章。
  - **送出**：`Home p` 一起送、不帶 `\f`（pmore 從目前顯示的位置開始播，`Home` 讓它從頭播；`\f` 會不會停掉動畫沒有從原始碼讀定）。動畫期間這一頁是一個「文章上的操作」：`ArticleHold.run('articleMovie', { cover: true })` 先用文章當下的複本蓋住閱讀區（`coverWithArticle`；頁面的 z-index 在蓋板之上，`.screenPage.overArticleCover`），好讀進原生鏡像（functionMode）但一幀都不畫，頁面拿著期間好讀也不從鏡像出來（`easy_reading._onScreenSettled` 看 `articleMovie.holding`）。閱讀紀錄 `article-movie`：文章回原處。
  - **按鍵與離開**：同動畫進板畫面：頁面上的鍵照打的送給 PTT（互動式動畫的選項），離開鍵 `←`、`Esc`、`q`、返回、系統返回、右滑不送。離開時照 PTT 的畫面送它在等的鍵（`articleMovieDecision`，只讀最後兩列與游標，動畫的畫格上面畫什麼都可以）：一般動畫播放中送 `Home`（任何鍵都會停，`Home` 落在已播完的文章上也只是回到頂端）；互動式或暫停中送 `q`（`Home` 可能是選項）；「已強制中斷互動式系統」送一鍵；不是動畫的速度問句送 Ctrl-C。每一鍵等前一鍵的回答，直到 pmore 畫回文章（pager 底列、游標在底列）：先要回閱讀位置，再結束操作（`ArticleHold.done`：好讀從鏡像出來收回畫面，位置還原後蓋板才拿掉）。
  - **播完**：動畫自己播完，pmore 畫回文章 ⇒ 頁面停在最後一幀（`ended`），文章立刻在底下收回、回到原處；之後任何鍵只提示不支援，離開鍵、點一下（桌機點一下）只把頁面收掉，什麼都不送。
  - **不是動畫**：pmore 在文章上問「這可能是傳統動畫檔, 若要直接播放請輸入速度(秒): 」（預設 1）。照 pmore 做：頁面顯示這個問句並提示「這篇文章不是動畫…離開即回到文章」，讀者可以在頁面上回答（Enter 就把文章當傳統動畫逐頁播），離開送 Ctrl-C 清掉答案、文章回來。非 24 列的終端機接著問「要模擬 24 行嗎?[Yn]」時 Ctrl-C 也會播，那就變成播放中，下一鍵停掉它。
  - **失敗都提示，不送猜的鍵**：`p` 沒有回答 ⇒ PTT 畫的是文章就收回文章並提示「動畫沒有回應」，否則把 PTT 畫的畫面放在頁面上並提示；離開時認不出 PTT 在等什麼 ⇒ 頁面留著、提示「動畫還沒畫完」；PTT 畫的是列表或選單（例如 `q` 在動畫剛播完時才到，落在 pager 上離開了文章）⇒ 不猜，操作失敗、文章 hold 住並提示「播放動畫時 PTT 離開了文章，請重新整理」（`ArticleHold.fail`）。別的操作正在跑時只給提示，什麼都不送；整段期間終端按鍵與點擊都擋下（`setModalOpen('articleMovie')`），忙碌提示是「動畫處理中，請稍候…」。
  - **依據**：流程照 pttbbs 原始碼（`pmore.c#pmore_cmd_movie`、`mf_movieIsSystemBreak`、`bbs.c#read_post` 的 `more_ex(…, YEA)`），見 `docs/pttbbs-screen-protocol.md`「An article's animation」；沒有實機的動畫錄影。e2e 用受控文章（`tests/e2e/helpers/article_shortcut_search.js` 的 `articleMovie`：一般動畫、互動式動畫、不是動畫的問句），`tests/e2e/offline/article_movie.offline.spec.js`（桌機）與 `mobile_article_movie.offline.spec.js`（手機），unit `tests/unit/article_movie.test.js`；開文時的問句在 `article_movie_open.offline.spec.js` 與 `mobile_article_movie_open.offline.spec.js`（`phone_ptt.js` 的 `movies`）。
- **我在哪**（#293，`src/js/whereami.js`）：PTT 的 `Ctrl-W`／`Ctrl-Y`（`bbs.c#whereami`）畫出這個看板在分類樹的位置：根分類的描述與板主，往下每一層的板名、描述、板主，最後一列「位置: 分類 > 子分類 > 看板」，等任意鍵。好讀把它讀出來，做成 app 自己的 sheet（手機）或對話框（桌機），一樣從 PTT 問一次，PTT 的畫面一幀都不畫（`term_view._navigationHeld`）。
  - **入口**：好讀文章列表（含搜尋結果；不含信箱與線上使用者列表）按 `Ctrl-W`、`Ctrl-Y` 或它們的 Alt 別名 `Alt+W`、`Alt+Y`；桌機右鍵選單的「我在哪」（在「看板資訊」後面，整個看板的，不是那一列的）；手機列表工具列的「更多」（`mobile_toolbar` 的 `whereAmI`）。文章裡、信箱不提供，信箱按這幾顆是「不支援這個按鍵」的提示。各入口共用 `WhereAmI.available`。
  - **送給 PTT 的鍵**：`\x17`（`Ctrl-Y`／`Alt+Y` 送 `\x19`；不同步游標、不帶 `\f`）⇒ 讀到畫面就開 sheet，同時送一個空白回答「請按任意鍵繼續」，等 PTT 畫回同一個看板的列表，列和選取都不變（`resumeAfterHelp`）；關掉 sheet 什麼都不送（離開鍵 ←、Esc、返回、關閉鈕都只關 sheet）。
  - **失敗都留在列表並提示**：PTT 什麼都沒做（沒有看板）⇒ 提示「這裡無法查看看板位置」，之後什麼都不送；畫面是「我在哪?」但讀不出來 ⇒ 送空白並提示；其他畫面不送鍵。別的操作正在跑時只給提示；序列進行中按系統返回鍵給「詢問看板位置中」的提示。
  - **依據**：畫面各列照 pttbbs 原始碼（`bbs.c#whereami`），沒有錄製的實機畫面；e2e 用受控文章列表（`tests/e2e/helpers/article_shortcut_search.js` 的 `whereAmI` 畫面，`tests/e2e/offline/whereami.offline.spec.js`、`mobile_whereami.offline.spec.js`）。
- **依據**：列表、表頭與底列的顏色、好友代號的亮青、空好友列表的底列、說明畫面、查詢畫面與 `Q` 提示都對照過實機畫面；數字跳號、列表兩端的方向鍵與翻頁、空視圖的游標位置、`< 離站中..>` 列的樣子沒有實機畫面。e2e 用 `tests/e2e/helpers/user_list.js` 的受控列表（虛構的使用者），`tests/e2e/offline/mobile_user_list.offline.spec.js`。

給列表以外的呼叫端的介面（純函式在 `src/js/user_list.js`，除非另註）：

| 介面 | 回傳 |
|---|---|
| `userListView(buf)` | 畫面是使用者列表時 `'all'`（`【休閒聊天】`）或 `'friends'`（`【好友列表】`），否則 `null`（說明畫面、查詢畫面雖然留著標題也是 `null`） |
| `selectedUserId(core)` | 列表好讀拿著使用者列表時，選取卡片的代號；沒有選取、選到離站列或不是使用者列表時 `null` |
| `isUserQueryScreen(buf)` | 一位使用者的查詢畫面（`q` 或 `Q`＋代號之後）：某列以 `《ＩＤ暱稱》` 開頭，其下有一列以 `《登入次數》`／`《目前動態》`／`《上次上站》` 開頭。row 0 與 `請按任意鍵繼續` 那條都不讀（PTT 不清 row 0；resize 後的重繪沒有那條） |
| `isUserQueryPrompt(buf)` | `Q` 的提示：row 0 標題 `【查詢網友】`、row 1 以 `請輸入使用者代號:` 開頭 |
| `parseUserListRow(chars)` | 一列的格子 ⇒ `{ id, friend, gone }`（離站列 `id: null, gone: true`），不是使用者列時 `null` |
| `userListViewOfTexts(texts)` | 同 `userListView`，讀各列文字（首頁入口的 expect 用） |
| `userListToggleTarget(facts)` | `f` 會切到的視圖 `'friends'`／`'all'`；列表好讀沒拿著使用者列表或 prompt 開著時 `null`（工具列、右鍵選單、指令面板用） |
| `ListSession.isUserList()` | 列表好讀拿著的是使用者列表（任一視圖；說明畫面期間仍算） |
| `ListSession.userListView()` | 拿著的視圖：`'all'`／`'friends'`／`null` |
| `ListSession.selectedListRow()` | 選取的那列（PTT 畫的格子），或 `null` |
| `parseUserQueryScreen(rowTexts)` | 查詢畫面的各欄 `{ id, nick, money, logins, posts, activity, mail, lastLogin, lastHost, five, chess, plan }`（`plan` 是名片各行，沒有名片時 `[]`），不是查詢畫面時 `null` |
| `userQueryAlert(rowTexts)` | PTT 的使用限制畫面 ⇒ `{ status: 'denied'｜'slowed', reason }`，否則 `null` |
| `queryUser(core, id)`（`user_query.js`） | 查詢 `id`（卡片點擊，以及列表按鍵 `q`、Enter、`→`）。送出了回 `true`；別的操作在跑或不在使用者列表時回 `false` 並提示 |
| `promptUserQuery(core)`（`user_query.js`） | 開「查詢網友」輸入 sheet，送出時查詢那個代號（`Q`、「更多」、右鍵選單、指令面板共用）。開了回 `true`；不行時回 `false` 並提示 |
| `queryAuthor(core, target)`（`user_query.js`） | 查詢文章列表上選取那篇的作者（`Ctrl-Q`）；`target`（`ListSession.authorQueryTargetAtRow` 給的那一列，右鍵／長按選單）先被選取。送出了回 `true`；不行時回 `false` 並提示 |
| `ListSession.authorQueryTargetAtRow(row)` | 右鍵／長按那一列可查詢的作者 `{ num, pinnedKey, author }`，不能查時 `null`（選單項不出現） |
| `showListPostInfo(core, target)`／`showArticlePostInfo(core)`（`post_info.js`） | 文章列表選取那篇（`target` 是 `ListSession.postInfoTargetAtRow` 給的那一列，先被選取）／好讀文章本身的文章資訊（`Q`）。送出了回 `true`；不行時回 `false` 並提示 |
| `showBoardNotes(core)`（`board_notes.js`） | 文章列表的進板畫面（`b`、右鍵選單、「更多」）。送出了回 `true`；不行時回 `false` 並提示 |
| `showPollResults(core)`（`poll_results.js`） | 文章列表的投票結果（`R`、右鍵選單、「更多」）。送出了回 `true`；不行時回 `false` 並提示 |
| `showArticleMovie(core)`（`article_movie.js`） | 好讀文章的動畫（`p`、右鍵選單、「更多」）。送出了回 `true`；不行時回 `false` 並提示 |
| `parsePostInfoBox(rowTexts)`（`aid_parse.js`） | PTT 的 `Q` 框 ⇒ `{ aid, board, url, urlNote, details }`（沒有 AID 時 `aid` 是 `null`），畫面上沒有完整的框時 `null` |

「呈現」的區還沒做完的部分是缺口：在補上之前每次進去都顯示同樣的 PTT 原生畫面，原生畫面守門（`tests/e2e/helpers/native_grid_guard.js`）以各自的 issue 放行。目前沒有缺口：信箱（#196）與線上使用者（#199）都由首頁儀表板的入口進去、由好讀呈現，守門裡沒有任何主功能表區的放行條目。「不呈現」的區（含私人信件區與休閒聊天區的子選單）沒有入口。守護 `tests/e2e/offline/mobile_easy_reading_gaps.offline.spec.js`（首頁按不呈現區的鍵 ⇒ 擋下、提示、一個 byte 都不送、沒有原生畫面）、`mobile_user_list_entry.offline.spec.js`（線上使用者的入口、頁面堆疊、按鍵政策與原地切換）。

### 看板文摘 (a board's digest, #325)

- **What it is**: since pttbbs c0ce95bf a board's digest is a directory of its gem area (`bbs.c#enter_digest` → `gem.c#a_menu`), not a mode of its article list. Its items are copies of posts (`gem_digest.c#digest_item`: `◇ <title>`, owned by the post's author); a moderator may add ◆ directories. The main menu's 精華公佈欄 stays not presented (the table above): only a board's digest is.
- **Entrances**: Tab on an article list or its search results, and 文摘 in the toolbar's More sheet over them (phone). There is no 「離開文摘」 toggle: Back, ← and the right swipe leave it. A board with no digest: PTT's vmsg is dismissed, the hint 「這個看板沒有文摘」 shows and nothing is stacked ([article-search.md](article-search.md) 「The digest (Tab)」).
- **The list**: list easy reading holds PTT's gem menu as a list of its own (`ListSession.isGemList`, keyed by `screen_titles.isGemListKey`). Cards show the item number, the title (gem.c's ◇ dropped), the author and the date. A directory shows a folder mark (`data-gem-dir`) and a tap opens it as a page of its own, its parent kept alive under it (`NavigationStack.gemDirectoryEntered`). The App Bar shows 「文摘」 with the board as subtitle, and a nested directory's own title (`mobile_app_bar` gem bar).
- **Search**: the search sheet offers the title kind only, and it filters nothing: gem.c's `/` (「[搜尋]關鍵字:」, `a_searchtitle`) moves the cursor to the next item whose title has the words, so the list stays and its selection moves to the match (`ListSession.gemTitleSearch`). The keyword goes out in Big5, as the board's own search sends it: PTT compares bytes, and a keyword sent any other way matches nothing. The board's other search keys and the old digest + condition combinations are gone.
- **Items are read-only** (`ListSession.gemArticleShown`, gem.c's pager): copy, share and PTT's keys for the previous / next item (`b`/`f`) work; push, reply and the thread keys keep their places in the toolbar and the drawer, greyed (`mobile_toolbar.toolbarSlots`: six fixed slots). 到原文 opens the post the item copies by the AID of its URL line (`aid_navigation.gemOriginTarget` / `jumpToGemOrigin`: ← out to the main menu, `s<board>⏎`, `#<aid>⏎`, `⏎`), stacked over the item; it is greyed for an item with no URL line, and Back from the post shows the item at once while PTT opens it again.
- **Page stack** (phone): the digest stacks over the board's list or results it was entered from (`NavigationStack.captureDigest` → `gemEntered`), a directory over its parent, an item over its directory; Back reveals each at once while PTT's Left follows. Back from the digest lands PTT's answer on the board's list or results it revealed, as Back from an article does: they keep their rows and scroll position, with no rebuild (`ListSession._settleEvent`, `_landingKey`). Each gem page records its page address as it is stacked, a digest address (`page_address.digestAddress`, `NavigationStack._gemOf`): the board, the titles of the directories on the way and the item's title, with the numbers they were opened from as hints only. `PageRoute.bring` brings PTT back to it after the mailbox ([message-inbox.md](message-inbox.md)), a reconnect or a pull on a stalled layer: the board's full list, Tab, then at each level PTT's cursor to the hint number and the title on its row checked; when it differs, the one row of that title on the page PTT shows is picked instead, and none (gone) or several (ambiguous) stop the route. → into a directory is checked by its title row (or, while 你有新信件 hides it, by rows that changed), and ⏎ opens the item. A route that does not arrive leaves the page shown with the message that PTT did not follow, and a pull retries it; nothing falls back to the native view. An item read by `f`/`b` has no digest address: Back to it after the mailbox shows it as a page PTT did not follow. A reconnect resume on a gem item returns to the item, never to the post its URL line names (`reconnect_resume.readingPlan`'s digest plan).
- **Taps check the row** (#325): a tap on a card, and a gem list taking PTT's directory back from its layer (`list_session._keptLayer`), move PTT's cursor by number and check the title on PTT's cursor row before → or ⏎ (`page_route.gemRowMatches`). A different title shows 「精華區已更新：這個位置已經不是剛剛選的項目」 and sends nothing more; the shown rows stay until a pull.
- **Keys**: the digest takes only what gem.c's tables (`announce_base_cmds`, `bbs_global_cmds`) bind. `i`, `R`, `v`, `b`, `#`, `Q`, Ctrl-Q, Ctrl-P and the article list's in-place keys (`= \ ] + [ - < , . > { } t`) are refused with the unsupported-key hint (gem.c's `i` is its own index and `t` its copy, which the app does not present). 文章資訊 and 查詢作者 are off on a directory's rows, and 文章資訊 is greyed in More over a digest item. Ctrl-W / Ctrl-Y (and 我在哪 in More) show gem.c's own 我在哪: the z path and the title of each level down to the item under the cursor. See the T3 rows of [easy-reading-list.md](easy-reading-list.md).
- **Comment bar**: none over a digest item, which takes no push (`comment_bar._inEasyArticle`).
- **Basis**: the gem menu's shape is from the pttbbs source (`gem.c#announce_header`, its 精華列表 footer); the controlled PTT is `tests/e2e/helpers/article_shortcut_search.js`. Guarded by `mobile_gem_digest.offline.spec.js`.

## 機制（CONFIRMED）

- 啟用條件：pref `enableEasyReading`(**預設 true**，`pref_storage.js` `DEFAULT_PREFS`) && `connectedUrl.easyReadingSupported`(`pttchrome.jsx` true)。使用者自己開，存 localStorage `pttchrome.pref.v1`。
- 啟用旗標：`view.useEasyReadingMode`，由 `bindProperty` 綁成 `EasyReading._enabled`。
- 進文章(pageState 3)後由 `_onChanged` 判斷、`_onViewUpdated` 送 PageDown(`\x1b[6~`)把整篇累積成可捲動長頁（決策落純函式 `nextEasyReadingRowState`；`_onChanged` 已抽 `_computeRowState`+`_applyRowState` 兩 helper 供快路徑與兜底共用）。PTT 端的頁指標因此幾乎一直停在文末 ⇒ 原生 `/` 搜尋的起點與使用者看的位置無關（見 functionMode 節「搜尋交給瀏覽器」）。
- **翻頁＝單一 in-flight 交易（依據 `docs/pttbbs-screen-protocol.md` §13 P1/P3/P4/P6）**：
  - **why**：pmore 的 `refresh()` 在 client 還有按鍵在途時直接 return **不畫**（P4）⇒ 同一頁送出兩個 PageDown，中間那頁的畫面**永遠不會送出來**，該頁的字永久消失。任何在同一頁再出現一次的完整幀（functionMode resume 的強制 notify、水球重繪…）都不可以再送一次。
  - **how**：`_inFlightSig`＝已送出 PageDown 的那一頁簽章（狀態列 `第 S~E 行`），ack ＝**簽章改變**。快路徑與 settle 路徑共用純函式 `nextPageDownDecision`（`send`/`wait`/`done`/`none`），入口統一在 `_maybeSendPageDown`；送鍵與「還在等」的記錄統一在 `_ask`（缺頁自癒的 `:N\r`、End、PgUp、Home 也是）。
  - **到底判定用 `pagePercent === 100`**（P3：`progress==100` ⟺ `mf_viewedAll()`，整數除法剛好等價）。狀態列首格顏色（VIEWALL `37;44`）降為 fallback——footer 是 per-cell patch（P6），單格顏色比讀百分比脆弱。到底後再送 PageDown PTT 是**零回應**，所以絕不能靠 timeout 判斷。
  - **等多久都不重問；只有 PTT 靜默才放棄**（#446）：`_ask` 向 `pttLine.whenSilent` 登記這一次等待，`easy_reading.js` 自己沒有計時器。PTT 每個答案要 1、2、4 秒，或手機一秒才收到一次資料，都是照樣等；**PTT 4.5 秒一個 byte 都沒送來**（`ptt_line.SILENCE_MS`）才由 `_answerSilent` 放棄。
    - **why**：先前是送鍵後 620ms 沒看到新的一頁就再送一次。PTT 只是慢的時候，第二個 PageDown 一定撞上第一個的回應 ⇒ P4 少一頁 ⇒ 自癒 ⇒ 又重問……（實測：資料一秒來一次時，300 行的文章最後只剩最後 85 行）。
    - **放棄（`_stopped`）**：`'told'`＝讀者看到「文章停在這裡」，不再送任何鍵；`'quiet'`＝當時畫面或線路屬於別的操作（functionMode、`_wireBusy`、斷線、離開中、改行數），或整篇其實已經從兩頭接完，不告訴讀者，等它結束後由 `onWireIdle`／下一次 settle 自己補問、照常接下去讀。`_inFlightSig` 刻意留著：同一頁重畫不會自己再問。
    - **`'told'` 之後，頁面等讀者（`holdsRows`）**：PTT 遲來的答案、重畫、甚至文末，都不加進頁面，也不會讓 app 自己送鍵；已載入的列、讀者的位置、行號基準都不動，直到 `readOn`。`_heldRows` 認的是 `buf.pageLines` 這個陣列本身：換文章、離開文章或把另一頁放回來都換掉陣列，凍結就自然結束。守門在 `accumulatePageLines`、`_onChanged`、`_onViewUpdated`、`_onScreenSettled`、`_maybeSendPageDown`（回 `held`）。從頭重讀（`_healFromTop`）在等第一頁的期間也用它留住舊的列。
    - **停在哪裡，頁面自己說**：`stopLine()` 給一行提示（`reading_stopped`），由 `src/render/stop_line.js` 畫在最後一列下面；按了 End、文末已經到齊時畫在中間的缺口。它是 app 自己的一行，不是 PTT 的列：沒有 `type`／`srow`、不能選取、不影響任何以列計算的東西。它只告知，不是按鈕；接著讀靠重新整理。開始接著讀就消失。
    - **訊息（同一句話 `reading_stopped`，4 秒）只在讀者正在等、又看不到那一行時才出**：等＝停在已載入內容的底部、等還原位置、按了 End 等文末（`_readerWaits`，與慢速提示同一個判斷）；看不看得到＝`term_view.stopLineInView`（扣掉推文列與底部導覽）。讀到一半的人不被打斷，捲到那裡自然看到。
    - **再問一次（`readOn`）永遠指名位置，不送第二個 PageDown**：第一個鍵可能掉了，也可能 PTT 回神後才讀到。純函式 `askAgain`：PageDown → `:<已讀到的最後一行>\r`、PgUp → `:<tail 起點−一頁>\r`、`:N\r`／End／Home 原樣重送。兩個鍵都被讀到也停在同一頁，不會少一頁。**PTT 這時已經停在遲來的那一頁，就直接收下畫面上那一頁、不送鍵**：跳到 PTT 已經停著的地方是零回應（P4），送了會永遠等不到。
    - **誰叫它**：下拉／工具列「重整」／F5（`screen_refresh.js` 的 `article-read-on`，不重開文章）、`_kickPageDown`、End。
  - **PTT 慢的提示**：`textAsked()`（在等的那一頁）與 `waitsForText()`（讀者是不是在等它：停在已載入內容的底部、等還原位置、按了 End 等文末）交給 `slow_hint.js`，1.5 秒靜默後出提示。往前預讀時讀者不在等 ⇒ 不出。
  - **交易狀態是 per-article，重置點＝文章邊界（`_resetPagingState`）**。涵蓋在途的鍵（`_dropAsk`：`_inFlightSig`／`_inFlightKeys`／`_awaiting`／`_stopped`）／自癒額度／`easyReadingReachedPageEnd`／`sendCommandAfterUpdate`／**`ignoreOneUpdate`**。
    - **`ignoreOneUpdate` 殘留是硬卡死，不是「少一幀」**：它 halt 掉的那一幀通常正是 `enterEasyReading()` 自己重播的 `notify()`，而那是**本地**重繪（沒有 `_touchRows` ⇒ `_serverActivity` false ⇒ **不 re-arm settle**）⇒ 連 `screenSettled` 兜底都沒有 ⇒ 那一篇一個 PageDown 都送不出去。`leaveCurrentPost()` 因此改成「先 `_resetPagingState()` 再視情況重新點起」，順序不可調換。
    - **`sig` 不跨文章唯一**：每篇文章第一頁都是 `1~22`。殘留的 `_inFlightSig` 會把下一篇的第一頁當成「上一篇那個還沒回應的請求」→ 永遠 `wait` ⇒ **一個 PageDown 都送不出去，卡在第一頁；換文章照樣卡**。
    - 邊界由 **settle 過的 pageState 進出 3** 判定（`_onPageStateSettled`：`1|2 → 3` 或 `3 → 1|2`）。**只認 1/2**：文章中途狀態列失配一幀而掉出 3 再回來不是換文章，重置會讓同一頁重送 PageDown（正是 P4 要防的）。
    - 不經列表的文章→文章（`[` `]` 同標題跳、`a/b/f/=/+/-`）沒有 1/2 邊緣，由 `leaveCurrentPost()` 補上；`enterEasyReading`/`exitEasyReading`/`_healFromTop` 也走同一個 helper。
  - **`_onScreenSettled` 不得被 `easyReadingReachedPageEnd` 早退否決**：settle 路徑必須對當下畫面冪等，「到底了」已由 `pagePercent` 在 `_computeRowState` 與 `nextPageDownDecision` 各算一次。
  - **使用者自救 `_kickPageDown()`**：PgDn（鍵盤與滑鼠）在累積頁**捲不動**時：PTT 靜默而停下的那一頁再問一次（`readOn`），從沒問過的（漏掉觸發）現在問；還在路上的那一頁不重問。
  - **debugRecorder `easyReading.pageDown` / `easyReading.pageDownKick`**：記 `done`/`blocked`/`sendFailed`（`send`/`wait` 不記——一個看得到送出事件、一個每幀都有）；PTT 靜默的放棄記在 `pttLine.gaveUp`（`step: read-on`）。
- **接頁分兩半**：「這一頁對已讀的內容是什麼（重新開始／接上／重複／掉頁／不完整）、接完之後的列與行號」是純函式 `src/js/pager_join.js#joinPage`（一頁畫面＋已讀的 `rows`/`endLine`/`sig` → `branch` 與新的三者），不碰 DOM 也不碰 `buf`，任何用 PTT pager 分頁的頁面都能拿自己的 `read` 來用；`term_view.accumulatePageLines` 只留文章自己的事（反向讀取、往回跳的落地、over copy、footer 鏡像、`_articleInstanceId`、`buf` 上的旗標），照 `branch` 動作。守護 `tests/unit/pager_join.test.js`。
- **累積只在「完整回應幀」（P6）**：`pager_join.pagerScreen` 以 `buf.cur_y === rows-1 && buf.cur_x === cols-1`（pfterm 每次回應結尾才 park 游標）當閘。半畫幀的 footer 還是**上一頁的舊值**（per-cell patch，狀態列補丁與 park 排在內容之後），拿它算重疊會把舊行號寫進 `_accEndRow`，之後整條去重都建在錯基準上。不完整的幀只重畫、不動 `pageLines`。
- **往回跳（seekBack，協定 §13 P9）**：functionMode 裡 `:N`／`;N`／原生搜尋把 PTT 指標移回已累積範圍（#160 之後使用者在文章裡按 `:`／`;` 會被拒絕、不再進 functionMode，這條路徑不再有使用者按鍵能走到，邏輯與單元測試保留），resume 那一幀 `E' < accEndRow`。**不可當 append**：把 `_accEndRow` 設成落地頁的 E（倒退）⇒ 之後每頁以倒退基準算重疊 ⇒ 已累積的內容重複接到長頁尾巴。
  - **現行**：`backward`（含 `S'==1`，排在 restart 前）→ 分支 `seekBack`（排在所有 rebuild 條件之後，換文章防線優先序不變）⇒ `pageLines`／`_accEndRow`／`_lastAccumulatedSig` 全不動。`comment_parse.locateScreenInPage` 用**文字**在長頁找落地畫面（前 min(8,畫面) 列、≥2 列非空白、取最靠近 `S'-1` 者；不假設檔案行＝顯示列）：找到 ⇒ 升 `buf.easyReadingSeekBack={row,landingStart}`；找不到 ⇒ 什麼都不做（之後的 PageDown 幀持續 backward no-op，追上 `_accEndRow` 後自然接回 continuation）。
  - **realign**：`EasyReading._realignAfterSeek` 在 `_onViewUpdated`／`_onScreenSettled` 的 gap 檢查旁處理旗標：送 goto-line `:` + `_accEndRow` + Enter（與 `_healAtLine` 共用 `_seekLine`：heal 閘、stamp-after-send），**不吃** `HEAL_GOTO_MAX`；wire busy 延後、已有 seek 在途不疊送。已到文末則落地 100% ⇒ `done`，不會重走整篇。旗標清除點：落地 append 成功（term_view）、`_resetPagingState`、離開文章。
  - **捲動**：`_evalFunctionModeExit` resume 若有未捲過的 seekBack ⇒ `_scrollToPageRow(row)`（量 `[type=bbsrow][srow=N]` 節點的 `offsetTopWithin`，不用 row*chh；黑名單列被拿掉就往後找）；否則還原 `_savedScrollTop`（推文／回應）。同一筆只捲一次（`seek.scrolled`）。
  - 已知邊界：往**前**跳到尚未累積處 ⇒ gap 自癒，捲動維持原位（好讀很快翻到文末，實務上幾乎都是 seekBack）。
  - 守護：`tests/unit/easy_reading_seek_back.test.js`（真 `accumulatePageLines` 逐幀）、`comment_parse.test.js`、`easy_reading_send_gate.test.js`（realign 交易）、offline `er_function_mode.offline.spec.js` 原本的「:5 往回跳不重複累積」已於 #160 換成「`:` 被拒絕」（見「文章 functionMode」節；`scn-er-seekback` 卷改作拒絕情境的素材）。
- **掉頁偵測與自癒（P1）**：`comment_parse.classifyPageTransition` 判 `restart`/`continuation`/`gap`/`backward`。`gap`＝`statusStart > accEndRow + 1`，而 PageDown ＝ `mf_forward(dispedlines-1)` 保證 `S' == E`（末頁被 `maxdisps` 夾則更小），**`S' > E` 不可能** ⇒ 一定是中間整頁沒收到（不可把負重疊夾成 0 照常 append，那是無聲破洞）。`accumulatePageLines` 升 `buf.easyReadingGapDetected`，由 `EasyReading._healGap()` 處理。
  - **自癒策略順序**：`HEAL_GOTO_MAX=3` 次**精準跳回缺頁行** → 1 次 Home 從頭重讀（`_healFromTop`，最後手段）→ 放手（畫面維持現狀，PgDn／切原生熱鍵都還在）。額度 per-article，由 `_resetPagingState` 重置。
  - **精準跳回 `_healAtLine(N)`**：送 `:` + N + `\r`。pmore `case ':'`（`pmore.c` goto 區塊）走**行號**模式（`pageMode = (ch != ':')`），`getdata_buf(PMORE_MSG_GOTO_LINE, buf, 8, DOECHO)` → `i = atoi(buf)` → `if (i-- > 0) mf_goto(i)` → `mf.disps = mf.start; mf.lineno = 0; mf_forward(N-1)` ⇒ 落地畫面 `目前顯示: 第 N~… 行`。
    - **N 取 `_accEndRow`，不是 +1**：`statusStart === accEndRow` 正是 PageDown 自己的後置條件（P1 `S' == E`），落地幀與正常翻頁**形狀完全相同** → `continuation` → `resolvePageOverlap` k=1 → `append`，零新路徑，還多一列可做內容交叉驗證。末頁被 `maxdisps` 夾住只會讓重疊變大，兩個方向都安全。
    - **不動任何累積狀態**：`pageLines`／`_accEndRow`／`_lastAccumulatedSig`／`scrollTop`／`_articleInstanceId` 全部保持——缺的那幾列在落地幀的 append 補進去。
    - **heal 本身是一筆 in-flight 交易**（`_inFlightSig` 設成當下簽章、`_inFlightKeys = ':N\r'`，見 `_ask`）。不可先清交易狀態才送鍵：任何搶先抵達的完整幀都會讓決策回 `send` ⇒ 又一個 PageDown 撞 P4。
  - **`buf.easyReadingHealInFlight` 是承重的兩道閘**（goto prompt 佔住底部列，狀態列失配 ⇒ 該幀 `pageState` 可能不是 3）：
    1. `decideAccumulateBranch` 的 `healInFlight` 封住**兩條 rebuild 路徑**。`term_view.redraw` **每個渲染幀結尾都寫 `buf.prevPageState = buf.pageState`**，一幀污染就會讓落地幀命中 `prevPageState !== 3 → rebuild` ⇒ **從文章中段重建 `pageLines`、靜默刪掉上面全部內容**，比它要修的掉頁更糟。`gap` 與 P6 的 `skip` 刻意仍然生效。
    2. `_onScreenSettled` 早退，否則 `pageState !== 3 → _teardownAccumulationOffArticle()` 會呼叫 `hideEasyReadingOverlays()` 把 `pageLines` 清空。
    旗標由 `accumulatePageLines` 在 append 成功時清掉；PTT 完全沒回應時由 `_answerSilent` 清掉（不會卡死）。
  - **debugRecorder `easyReading.gapHeal`** 帶 `{mode: goto|home|exhausted|busy, accEndRow, screenStart, missingLines, targetLine, gotoCount, homeUsed}`。
- **補畫一律走 `term_buf.notify()`（`_forceRepaint`），不可直接 `view.redraw()`**：`updateCharAttr()` 只在 notify 裡跑，它是 Big5 lead byte 標上 `isLeadByte` 的地方。settle 可能落在「bytes 已到、30ms notify 計時器還沒跑」之間，直接 redraw 會把未轉碼的列 clone 進 `pageLines`，`rowToText` 得到原始 Big5（`¡°` 而非 `※`）→ 下一頁比對不上 → 重疊算成 0 → 重疊列貼兩次（離線拆幀測試抓到的重複「※ 文章網址」）。
- **settle 兜底（`_onScreenSettled`）**：PTT「把游標停到底部狀態列」可能是**獨立的純游標 escape（只設 `posChanged` 不設 `changed`）**，落在自己的 notify 視窗 → `if(this.changed)` 區塊整段跳過 → 該回應**從沒進過 redraw/accumulate**。`screenSettled` 在「畫面真靜止（內容＋游標都停）」時比對 `view._lastAccumulatedSig`，不同就 `_forceRepaint()` 補一次（補畫會重播 change/viewUpdate，翻頁決策由快路徑接手，settle 隨即 return）。
- **離開文章的清理改由 settle 觸發**：`term_view.redraw` 對「好讀開啟 ∧ `buf.settledPageState === 3` ∧ 有 `pageLines`」的 transient 幀**繼續畫累積頁**，不再落到會清空 `pageLines` 的 native 分支（pageState 是逐幀分類，半畫的 footer 會讓它掉出 3 一幀，舊版因此整篇累積被丟掉、下一個完整幀從當前頁重建 → 前面全沒了）。真正離開時由 `EasyReading._teardownAccumulationOffArticle`（settle，debounced 狀態已同意）做 `hideEasyReadingOverlays()`＋重繪。
- 自動「重新啟用」（**settle 後判斷，CONFIRMED 純邏輯/手動驗**）：靠 term_buf 的**去抖動** pageState 串流，不再逐 frame 判。`term_buf` 維護 `settledPageState`/`prevSettledPageState`：`notify` 每個 `changed` **或純游標(`posChanged`)** 視窗都 re-arm 一個 `SETTLE_MS=50`(`term_buf.js` 頂常數) 計時器（抽成 `term_buf._armSettleTimer`）；資料/游標持續到達(~30ms 間隔)時一直 re-arm 不觸發，**畫面真靜止（內容＋游標都停）50ms 後**才觸發：`pageState` 改變時升 `settledPageState` 並 dispatch `'pageStateSettled'`（auto-enable 邊緣），且**每次靜止都另 dispatch `'screenSettled'`**（供 mid-article 的翻頁兜底 `_onScreenSettled`，pageState 維持 3 時也會收到）。`EasyReading._onPageStateSettled` 監聽該事件，呼叫純函式 `nextEasyReadingState({settledPageState,prevSettledPageState,enabled,enablePref,supported})`（`easy_reading.js` 頂部 export，unit test `tests/unit/easy_reading_logic.test.js`）。條件 `settledPageState==3 && (prevSettledPageState==2 || prevSettledPageState==1) && !enabled && enableEasyReading && supported`，即「**列表(2) 或選單(1) → 文章(3)**」的乾淨 settle 邊緣。enable 由**單一入口** `enterEasyReading()` 執行（見下「切換」段）。
- **為何來源集含選單(1)（CONFIRMED 讀碼）——勿收緊回 `==2`**：精華區（文章列表按 `z` 進入）頂層首列 `【精華文章】`→`pageState 1`(MENU，`term_buf.js` pageState 判定)，子目錄清單落 MENU(1) 或 LIST(2)，兩者都能 Enter 直接進文章 → 只認 `==2` 時精華區的 `1→3` 邊緣不成立，切原生後卡原生直到回真看板列表。主功能表/分類看板雖也是 MENU(1) 但無法直接開文章（必先經看板 LIST(2)），故 `1→3` 實務上只來自精華區，含 1 安全。pass/edit/normal(5/6/0) 不在來源集→原生模式內看說明(5)再回文章(3) 的 `5→3` 不會誤重啟。
- **`menu.c#domenu` 子選單（系統資訊區、個人設定區…）的 `1→3` 邊緣完全靠 `parseListRow`**：它們的 row0 標題不在 `setPageState` 的白名單裡，唯一指紋是底列的 `show_status` 狀態列；認不出 ⇒ 子選單沿用上一幀的 pageState ⇒ 邊緣變成 `3→3`／`5→3` ⇒ 好讀「有時」不啟用。`parseListRow` 是**新舊聯集**、各自照 source 的精確指紋（`docs/pttbbs-screen-protocol.md` §5.1、§11.9）；守護 `tests/unit/term_buf_page_state.test.js`。
- transient 0 為何不污染：half-paint frame(末列空→`pageState=0`，`term_buf.js` pageState 判定)後續一定有更晚的視窗 re-arm 計時器，故 0 永不 settle；settle 只抓「最後靜止值」(3)。**例外：列表本身可以 settle 在 0**——舊版 server 跳號（`N⏎`）後底列留空、`^L` 也補不回來（`docs/pttbbs-screen-protocol.md` §4 ✚），列表若就停在那張畫面（`/` 搜尋結果太短、補頁鏈停在跳號腿；原生下自己打號碼後停住）⇒ settled 0 ⇒ 文章踩 `0→3` 進來。**不放寬成「0→3 都算」**（文章中途 dip 會重開好讀 ⇒ P4），改認「上一張靜止畫面是跳號落點列表」：`_onScreenSettled` 每次記 `_lastSettleParkedList`（`list_session#isJumpParkedListScreen`：反白《板名》＋反白「編號」表頭＋底列全空＋游標停 entry 區列首的列表列；只在 pageState 0 時才讀畫面），同一次 settle 裡 `pageStateSettled` 先於 `screenSettled` ⇒ 邊緣判斷讀到的是前一張。判定收在 `settledFromListOrMenu`，`nextEasyReadingState` 與 `_onPageStateSettled` 的 `enteringArticle` 共用。另有一道冗餘：列表好讀自己開的文，落地時再呼叫 `ensureEnabledOnArticle(true, 'listOpen')`（`list_session` 的 `enable-article-reading`；已開時 no-op）。守護：`tests/unit/easy_reading_logic.test.js`、`tests/unit/list_session.test.js`（`isJumpParkedListScreen`／「列表好讀開文落地」）、offline e2e `easy-reading-list` 的「原生列表：跳號落點靜置後開文」與 native parity 那條。
- **退出抑制靠 `exitEasyReading` 主動對齊 settle 快照**：自動翻頁每 ~30-40ms 重畫一次，50ms 計時器全程被 re-arm ⇒ **整篇讀完可以一次 settle 都沒有**，`settledPageState` 仍停在**進文章前的列表(2)**；退出後第一個安靜點 settle 成 3 ⇒ 假的 `2→3` 邊緣 ⇒ 好讀被重開（症狀「切原生卡在最後一頁」）。
  - 修法：`exitEasyReading()` 呼叫 `term_buf.syncSettledPageState()`（`prevSettled = settled = 當下 pageState`，**不造成邊緣**）。刻意取「當下值」而非硬寫 3：若正好落在半畫幀(0)，後續補完只會是 `0→3`，不在 `1|2→3` 來源集內，同樣安全。
  - 守護：`tests/unit/easy_reading_native_switch_settle.test.js`（用真 `TermBuf.notify/_armSettleTimer` 驅動 30ms/50ms 鏈）。
- **第二條重啟邊緣：原生模式下換到另一篇文章（`nextEasyReadingReentry`）**。`nextEasyReadingState` 只認 settled `1|2 → 3`，而切原生後用 `[` `]` `a` `b` `f` `=` 跳下一篇**全程 pageState 都是 3**，根本不會有邊緣 ⇒ 一路卡原生直到繞回列表。
  - 條件：`!enabled ∧ pref on ∧ supported ∧ !functionMode ∧ pageState 3 ∧ 游標已 park ∧ statusStart === 1 ∧ articleKey **與** nativeArticleKey 皆可讀 ∧ articleKey !== nativeArticleKey`。在 `_onScreenSettled` 的 `!_enabled` 分支評估（`_maybeReenterOnNewArticle`）。
  - **刻意用文章身分而非 pageState 邊緣**：docs 上面那條明令「掉出 3 再回來不是換文章」；而唯一擋不掉的誤觸發是「使用者在原生自己按 Home/`0`/`g` 回到第 1 行」——比對 `articleKey`（畫面第 0~2 列＝作者/標題/時間，只取 row 0 會在同作者 `a` 跳文時撞號）直接擋死。
  - **`_articleKey` 的捕捉點是 `_applyRowState`（每個 `statusStart === 1` 的幀重抓一次），不是 `enterEasyReading()`**（否則原生下按 Home 會被切回好讀）。header 只在第一頁在畫面上，而「這篇變成當前文章」有三條路，只在 `enterEasyReading()` 抓會有兩條存到**錯的** key ⇒ 身分比對形同虛設：
    | 路徑 | 舊版存到什麼 |
    |---|---|
    | settle `1\|2→3` 進文章 | 正確（畫面就是第一頁） |
    | `[` `]` `a` `b` `f` `=` 跳下一篇 | **上一篇**的 key（好讀已開 ⇒ 不經 `enterEasyReading`，見 `_onPageStateSettled` 註解） |
    | 從原生中段回到好讀（`reenterFromTop`） | **內文**（`reenterFromTop` 先 `enterEasyReading()` 再送 Home，捕捉當下還在中段） |
    `enterEasyReading()` 改為只清成 null；`leaveCurrentPost()` 也清（跳文路徑的結構性保險）；`exitEasyReading()` 把它搬到 `_nativeArticleKey`。捕捉點受 `_enabled ∧ !_functionMode` 閘（`_onChanged` 早退），prompt/選單幀不會污染。
  - **兩邊身分任一讀不到就不重啟**（寧可留在原生）：fail-safe，熱鍵永遠還在；改成「null ⇒ 可重啟」是 fail-OPEN，捕捉漏一次同一篇按 Home 就會被切回好讀。這條路徑本來就只為「使用者主動切原生後跳文」存在，一般 `列表→文章` 由 `nextEasyReadingState` 負責，不靠它。
- **settle 不在「已寫入、未 flush」時觸發**（CONFIRMED unit `settle_gating.test.js`＋offline 高負載重現）：計時器只在 notify 時 re-arm，但 server 回應是 `onData` 先寫進 TermBuf、30ms 後才 notify（BSU 期間更久）。計時器到期時 `timerUpdate || inSyncUpdate` ⇒ 不發 settle、重新 arm。否則 listener 讀到沒跑 `updateCharAttr` 的畫面 ⇒ 狀態列 Big5 未解 ⇒ `_onScreenSettled` 判成 pageState 5、`startedEasyReading=false` ⇒ 該窗口內按的 End／PgDn 原生送出（反向讀取沒啟動、改走缺頁自癒）。CPU 忙時才放大成偶發。**新增讀畫面的 settle listener 可依賴「settle 時 buffer 已 flush」**。
- 退化情形（guess）：連線在**畫面中途**停 >`SETTLE_MS`（網路卡）才可能 premature settle；最壞首篇自動 enable 漏一次（捲動/重進即恢復），非 crash。`SETTLE_MS` 為可調常數，slow link premature-settle 就調高。

## 反向讀取（讀取中按 End，CONFIRMED unit＋offline e2e）

行為：讀取中（`pagePercent<100` ∧ `!reachedPageEnd`）按 End／`$`／`G`（後兩者只在切原生 pref 沒攔走時）⇒ 保留已讀的 head，跳文末建立 tail，逐頁往上插在兩者之間，碰到 head 接合；已讀完 ⇒ 只 `_scrollBottom`。協定依據 `docs/pttbbs-screen-protocol.md` §13 P10／P11。

- **狀態分兩處**：`term_view._reverse`＝累積事實 `{junction J, headEndLine H_E, tailStartLine S_t, tailEndLine, tailComplete}`；`EasyReading._reverse`＝交易 `{phase requested|running, reseeks, reseekFor, followBottom}`。`view._reverseResult`（`stitched|joined|dropped`）告訴 EasyReading 累積端怎麼收的。`buf.pageLines = head ++ tail` 仍是唯一 render／選取來源；J 整段反向期間不變（新頁一律插在 J）。
- **單一 choke point**：`_maybeSendPageDown` 過 `_wireBusy` 後 `if (this._reverse) return _maybeSendReverse()` ⇒ 延後補送、stamp-after-send、PTT 靜默的放棄與 `readOn`、`onWireIdle` 全部沿用。純決策 `nextReverseReadDecision`。`_onViewUpdated`／`_onScreenSettled` 各有 reverse hook（End 落地是 100%，forward 的 row-state 不會排任何指令）。
- **流程**：requested（等在途 PageDown 回來，P4）→ 送 End 當下 `view.beginReverse()` 凍結 head → 落地 <100% 先 PageDown 補 tail → 指標在 tail 首頁送 PgUp、在別處 goto `max(1,S_t-22)` → wrap 缺口（`E'<S_t`）goto `min(S_t-1, S'+(S_t-E'))`，每個 S_t 最多 `REVERSE_RESEEK_MAX=3` 次，用完 abort → 接合後指標不在文末就再送 End（park）→ done（`reachedPageEnd=true`）。`S==1` 絕不送 PgUp（P10 零回應）。abort＝丟 tail＋goto `H_E` 回 forward。
- **累積分支**：`accumulatePageLines` 算完 forward 分支後，`_reverse` 存在時只認 `rebuild`（換文章防線優先，清 reverse）與 P6 `skip`，其餘走 `_accumulateReverse` → 純函式 `comment_parse.decideReverseBranch`（skip/ignore/joinForward/seed/extend/prepend/stitch）。接得上的條件是 `E' ≥ S_t`、接合是 `S_t ≤ H_E`（**不是 +1**：E 那一行可能只畫前半段，P10）。重疊一律 `resolveJoinOverlap`（`resolvePageOverlap` 的兩段版，內容為下界）。**prepend 只裁新頁的底部，tail 原有列參考不動**（renderer 的前提）。
- **renderer（`reverseJunction` 進 enhance ＋ annotationsKey）**：
  - `screen_annotate_cache.spliceShape`：可重用＝`removed===0 ∧ (suffix===0 ∨ prefix ≥ J)`。forward 走到的程式碼與改版前逐字相同。
  - `computeAnnotations` 依 shape 的 `prevOf(row)` 位移沿用 texts/base/rowCands；**J 之後不帶 floorCounter**（不編樓層，base 只取決於該列 ⇒ 可位移重用）；`groupSameAuthorRuns(result, J)`、`detectBodyWrappedUrls` 在 J 斷開；圖文分組／AI spans 只算 head；run 快取多一條以首列 base 參考找回位移後的 run（`runByFirstBase`）。接合後 J 消失 ⇒ **一次**全量重算補樓層。
  - `_buildNodes` 位移沿用舊節點；`srow`／`data-row`（外部契約）的位移**延遲結算**：只記進 `ScreenController._pendingShift`，**讀這兩個屬性的人先呼叫 `componentScreen.syncRowIndex()`**（選取反查 `getSelectionColRow`、`_scrollToPageRow`、接合幀 `_captureRowAnchor`、`_toggleRowClass`）。理由：當幀改寫＝每頁對整段 tail `querySelectorAll`+`setAttribute`，tail 8000 列時每幀數萬次 DOM 寫入、整篇 O(n²)（超長文每頁週期 20→90ms，按鍵跟著卡）。接合／abort 都會換掉這些節點 ⇒ 反向結束後屬性契約不變。**新增讀 srow／data-row 的地方必須先 sync**。守護 `screen_reverse_splice.test.js`「零屬性寫入」。接合點列帶 `.reverseJunction`（text-decoration 淡虛線，**不可佔版面**）。
  - **`_patchInto` 走到不再需要的舊節點當場移除**（累積長頁現在走 `ChunkLayer.patch`，同一條「不搬家」規則改以塊為單位，見下方「長頁分塊」）：留在 cursor 上會把之後每個沿用節點 insertBefore 到它前面＝整段搬家 ⇒ 搬走捲動錨點 ⇒ scroll anchoring 不補償（實測 scrollTop 釘死、上方長 5 萬 px 把讀者推走）。守護 `screen_reverse_splice.test.js`「不得搬動任何沿用的節點」。
- **插在視窗上方的內容高度必須是整數像素**：`.commentSpacing` 的間距／合併塊行高用 `round(…, 1px)`。小數像素（chh 非 20 倍數時 0.55em、1.3）⇒ scroll anchoring 補償後捲動位置被對齊 ⇒ 視窗內文字每幀 ±0.5px 震動到預讀完。守護 offline `easy_reading_longpost_perf.offline.spec.js`（每幀 paint 前追同一列，位移必須為 0；舊的 reverse spec 容許 chh 誤差且用字級 20，量不到）。**逐幀量版面一律用 `tests/e2e/helpers/layout.js#installPaintedFrameProbe`，不在 rAF／`viewUpdate` 量**：那是 rendering update 之前的中間狀態，長頁分塊下 End 落地塊尚未經過 content-visibility 判定時插頁，會量到從未畫出的 +2953／-986（CI 約 1/10，paint 前已修正）。守護 `tests/unit/e2e_layout_settle.test.js`。
- **捲動**：tail 補完前每幀 `_scrollBottom`（`followBottom`）；之後插入在視窗上方 ⇒ 交給瀏覽器 scroll anchoring（節點沿用，錨點還在）。**接合那一幀全量重建 ⇒ 錨點消失**，由 `term_view._captureRowAnchor/_restoreRowAnchor` 以「視窗頂端那一列的**列物件**＋偏移」自己錨一次（不能用距底部距離：停在 head 讀的人會被推走）。
- **End 之後黏在文末（`src/js/bottom_stick.js`，End 的兩條路徑都走 `EasyReading._stickBottom`）**：scroll anchoring 只保視窗**頂端**；文末那頁（視窗內、錨點下方）的行內預覽之後才載入長高 ⇒ 文末被推出視窗。ResizeObserver（content＋scroller）長高就捲回底。**放手只認讀者輸入**：`wheel`／`pointerdown`／`touchstart`＋`_onKeyDownProcessUI` 非 End/$/G 鍵；**不看 scroll 事件**（接合幀 `_restoreRowAnchor`／anchoring 補償也發 scroll，且同幀 scroll 派送早於 RO ⇒ 會在補回底部前先放手）。**不在「捲到底」時自動 engage**（forward 讀者停在底部會被新頁一路拖走）。per-article：`_resetPagingState` release。offline spec 模擬讀者捲走必須派 wheel 事件，純設 `scrollTop` 會被拉回。守護 `bottom_stick.test.js`、offline reverse spec「文末有圖」。
- **per-article**：`_resetPagingState` 清兩端 reverse；`hideEasyReadingOverlays` 內聯清 view 端（該函式會被當獨立函式呼叫）。
- debugRecorder `easyReading.reverse`：`request|sendEnd|sendPageUp|sendPageDown|goto|cancel|done|abort`，payload 含 `headEndLine/tailStartLine/tailEndLine/line/result`。
- 已知邊界：反向期間有人推文 ⇒ 文章行數變，tail 的尾巴可能過時（forward 同樣有）。反向期間 tail 不做圖文並排（接合後補）。
- 守護：`easy_reading_reverse.test.js`（真 EasyReading＋真 accumulate 對 `tests/e2e/helpers/pmore_sim.js` 逐幀：等價、P4、wrap reseek、<100% 落地、短文、functionMode、wire busy）、`easy_reading_reads_on.test.js`（慢的 PTT 與靜默，正向與反向各個位置）、`easy_reading_reverse_logic.test.js`（純函式）、`screen_reverse_splice.test.js`（DOM 等價／成本常數級／節點沿用與位移／不搬家／樓層／標記／run 斷點）、offline `easy_reading_reverse.offline.spec.js`（真瀏覽器：先見文末、逐列等價、每幀貼底、head 讀者不動）。**pmore_sim 的狀態列必須 ≤80 欄**（P5：part3 依剩餘欄寬截斷）；超過會換行捲屏，症狀像「End 之後好讀被拆掉」。

## render 單軌（兩模式同走 `ScreenController`）

> **DEC 2026 同步輸出不參與 settle，只擋畫面。**
> PTT 把每個 `doupdate()` 包在 `ESC[?2026h` … `ESC[?2026l` 之間。我們在
> `term_buf.queueUpdate()` 開頭 `if (this.inSyncUpdate) return;`，讓一幀被 WebSocket
> 切成好幾塊時不會在中途畫出半幀（撕裂）。**刻意不拿 ESU 當 settle**：一個 logical page
> 對應多個 `doupdate()`，而且 `!ft.dirty` 早退路徑會吐零內容的 BSU/ESU 對，ESU 的常態
> 語意是「server 回去等按鍵了」而非「這一頁畫完了」（依據見
> `docs/pttbbs-screen-protocol.md` §1.1）。用它推進 settle 會把 `command_queue` 的 expect
> 餵掉；反過來延遲永遠安全。
> 閘門掛在 `queueUpdate` 而**不是** `notify`：`queueUpdate` 是所有 server 寫入路徑的共同
> 出口，而 `notify()` 另有本地重繪的直呼者（`_forceRepaint` / `_forceRedraw` 系列）——
> 本地重繪不可以被 server 的 BSU 擋住。保險絲 `SYNC_SAFETY_MS=250`（BSU 沒等到 ESU），
> kill switch `buf.syncUpdateEnabled`。守護 `tests/unit/term_buf_sync_update.test.js`。

兩模式都走 `renderScreen()`＝把 `lines` 交給 `ScreenController.update()`（`term_ui.js` → `src/render/screen.js`），**controller 單一擁有 `#mainContainer`**。差別只在傳進去的 `lines`：

> 核心渲染鏈是 `src/render/`（純 JS DOM）；週邊 UI 與 `ImagePreviewer` 是 React，各自獨立 root。
> `term_view` 呼叫 `renderScreen(...)` 與 `componentScreen.setCursorHighlight(...)`。DOM 產物由 `tests/unit/fixtures/screen_golden/` 的整份快照守。

| 模式 | `lines` 來源 | 黑名單列 |
|---|---|---|
| 原生 / 好讀列表選單(pageState≠3) | `buf.lines`（單頁 24 列） | `visibility:hidden`（保固定格線，`enhance.dropHidden=false`） |
| 好讀文章(pageState 3) | `buf.pageLines`（累積長頁，`term_view.accumulatePageLines` 經純函式 `pager_join.joinPage` 去重：`comment_parse.resolvePageOverlap`＝狀態列行號為主、`findPageOverlap` 內文比對為輔） | 整列移除（該列不產生節點，`dropHidden=true`，長卷無空行） |

- 逐列加工（blacklist/樓層/作者高亮/pusher 高亮）統一在 `src/js/screen_annotations.js#computeAnnotations` 一處（純函式、零 DOM）。好讀文章因 `lines=完整 pageLines`，`new FloorCounter()` 一次走完整篇 → 跨頁樓號自然正確（已**無** view 端持久計數器 `_floorCounter`）。
- `dropHidden` 移除的列**不位移**其餘列 `data-row`（=pageLines 絕對索引）；`getText` 用絕對 index → 選取/複製跨缺口仍對齊。
- pusher 高亮：`togglePusherHighlight` 設 `_selectedPusher` + `componentScreen.setSelectedPusher(id)`（兩模式同）—— renderer 逐列搬 class，**不重畫**；`selectedPusher` **不在 `annotationsKey`**（在裡面＝點一下就整份長頁重算重建）。細節見 `docs/enhanced-addon.md`「點選推文者高亮」。
- 好讀 footer overlay 列（`#easyReadingLastRow`）是 `BBSWin` 下獨立 div、非螢幕容器，另外單獨畫（`term_ui.renderOverlayRow` 單列），不涉所有權衝突。**它是全專案唯一不經 `computeAnnotations` 的渲染路徑**，所以「功能鍵可點」在這裡要自己接：`term_view._mirrorStatusRowToFooter` 呼叫 `footer_keys.parseFunctionKeys(chars)` 後經 `renderOverlayRow` 的第 4 參數帶進去（`docs/mouse.md`「功能鍵按鈕」）。它沒有 `pointer-events:none` ⇒ 點得到；每次都整個 `replaceChildren` 重建，listener 隨舊節點丟掉，無洩漏。（另一個 `#easyReadingReplyRow` 已隨 legacy overlay 路徑移除，見 functionMode 節。）
- **圖片預覽（`_renderScreenLines` 的 `inlinePreview`/`hoverPreview` 兩參數，CONFIRMED e2e）**：好讀文章 `inlinePreview=true`+`hoverPreview=false`（自動行內開圖，每個連結旁掛一個延遲載入佔位盒，**不**受 `enablePicPreview` pref 約束）；原生 `inlinePreview=false`+`hoverPreview=enablePicPreview`（hover 才開）；好讀列表/選單兩者皆 false。守護：unit `image_preview.test.js`（ScreenController→buildRow→builder 接線）+ live `core.spec.js`「文章：好讀不跑版／不亂碼，行內圖片載得出來」。
- **累積頁的每頁 render 成本必須是 O(新增列)，不是 O(文章)（CONFIRMED unit 計次＋offline e2e 曲線）**：每收到一頁就**同步**重算＋重建整份累積頁的寫法是每頁 O(n)、整篇 O(n²)（8512 行長文翻頁週期 55ms→1196ms）。修法兩層，都在 renderer（現為 `src/render/screen.js`）＋純函式 `src/js/screen_annotate_cache.js`：
  1. **增量標註**：累積是純 append（`pageLines.concat`，舊列的 TermChar[] 參考永不變），故前綴的 `texts`/`base` 標註/`FloorCounter` 實例/AI 候選清單全部沿用，逐列偵測只跑新增的列。推文合併 run 以 `mergeRunKey`＋該 run 每列的 base 參考當快取鍵；圖文合併塊以塊座標＋base 參考當鍵。
  2. **逐列節點快取**：沿用**同一個 DOM 節點**、完全不重建那一列。重用條件＝列 chars 參考、最終 annotation 物件參考、該列高亮狀態三者皆未變。所以第 1 層必須讓沒被裝飾到的列**沿用同一個 annotation 物件**（base/result 分兩層的理由）。去 React 化之前這層是「交回同一個 React element 物件」讓 React 走 `bailoutOnAlreadyFinishedWork`，判準一字相同。
     - 原生 24 列／列表視窗沒有 `stableRows`（活 buffer），退路是「重建後比對 `outerHTML`，一字未變就沿用舊節點」⇒ 使用者的選取範圍不會每 30ms 被抽換一次。長頁走上面的參考快取，不付這個序列化成本。
  3. **dirty-row 逐列 patch（第 3 層）**：上面第 2 層的退路仍然付了「建節點 + 兩次 `outerHTML` 序列化」×24。這一層讓 renderer 對「這一幀沒被寫過的列」**完全不建節點**。兩個 dirty 來源，都由 `term_view.redraw` 放進 `enhance`：
     - `changedRows`：活 buffer（`buf.lines`）這一幀 server 寫了哪幾列，來自 `buf.lineChangeds`（前提：`TermChar.needUpdate` 非 sticky，`updateCharAttr` 消費完就清）。
     - `rowIdentityStable`：列表好讀視窗的列是 `cloneRow` 快照（存進 `_listNumMap` 之後不再就地改寫）⇒ 列參考相同即內容相同。frozen 幀 24 列全部命中。
     - **功能鍵按鈕（`enhance.functionKeyRows`）刻意繞開這一層**：`term_view._renderScreenLines` 只在 `!ov.stableRows` 時才算它 ⇒ 累積長頁的兩條分支（帶 `STABLE_ROWS` 的）**永不拿到**這個欄位，增量快取零風險。它逐列獨立，故 `annotationsAreRowIndependent` 不必改；但**必須進 `annotationsKey`**（`functionKeyRows` ＋ `onFunctionKey`），否則列表好讀視窗的 `rowIdentityStable` 會讓切 pref 完全不生效——理由與回歸鎖見 `docs/mouse.md`。
- **守門住在 `src/js/screen_annotations.js#annotationsAreRowIndependent`，不在 `term_view`**：`term_view` 只回報事實，「這組 enhance 能不能只重畫 dirty 列」由標註端決定（跨列耦合全長在 `computeAnnotations` 裡）。`pageState 3` 一律拒絕——functionMode 原生鏡像與防黑守門兩條分支會帶著 `easyReading:true` 把活 buffer 交進來，FloorCounter／推文合併／圖文合併全開，只重畫 dirty 列會讓樓號永久位移。
     - 逐列的承重條件是 `prevLines[row] === lines[row]`，一次擋掉「原生 24 列 ↔ 列表視窗 24 列互換」「`buf.lines` ↔ `buf.pageLines` 互換」「`term_buf.scroll()` 把列物件搬到別的 index」三件事，所以呼叫端不需要自我宣告來源 token。
     - 收益集中在**列表好讀本地 nav／frozen 幀**（來自 `rowIdentityStable`；那條路徑走 `_forceRedraw`，`changedRows` 恆為全列）與**原生列表按住 ↑↓**（pttbbs 只重畫游標前後兩列）。好讀累積長頁走 `stableRows`，這一層不介入。
     - 停用開關：`annotationsAreRowIndependent` 恆回 `false` ＋ 拿掉 `rowIdentityStable`，兩行就回到只有前兩層的行為。
     - 守護：`tests/unit/screen_dirty_rows.test.js`（等價性一律拿「全新 controller 全量重建」當對照組逐字比 DOM）、`tests/unit/term_buf_dirty_rows.test.js`（dirty 不得漏報：真 cassette 逐步重放＋逐列內容簽章）、`tests/unit/render_dispose.test.js`（沿用的列不得被 dispose、換掉的列不得洩漏）。
  - **`enhance.stableRows` 是這整層的前提，只有累積頁那兩個 render 分支帶（`term_view.js` 的 `STABLE_ROWS`）**：那裡的列是 `cloneRow` 快照、append 後永不再被寫；原生 24 列畫面與列表視窗是 `term_buf` **就地改寫**的活 buffer，列參考一路不變而內容每幀在變，套快取會一直畫出上一幀的內容。
  - **`stableRows` 也是「推文區塊行距」容器 class 的判準**（`render/screen.js#_setCommentSpacing`，pref `commentBlockSpacing` 預設開）：純 CSS 的間距只能加在累積長頁上，functionMode 原生鏡像／防黑守門那兩條 fallback 同樣帶 `easyReading:true`＋`pageState 3`，在那裡多出任何高度就打破下面「原生鏡像期間畫面必須不可捲」的不變量 ⇒ 復發「推文時游標戳出反白輸入匡」。**別把判準放寬成 `easyReading && pageState===3`**；回歸鎖 `tests/unit/comment_spacing_class.test.js`，樣式契約見 `docs/enhanced-addon.md`。
  - 一次性全量重算仍在（改設定、切圖文合併）：超長文會卡一幀，已知取捨。**互動狀態（推文者高亮之類）不可塞進 `annotationsKey`**，一律走 class 層切換。
  - 守護：`tests/unit/screen_annotate_cache.test.js`（純判準）、`tests/unit/screen_incremental_render.test.js`（**等價**：逐頁 append 的 DOM == 一次到位的 DOM；**增量**：append 22 列後重新標註／重建的列數 < 80，舊 code 是 1311）、offline e2e `ezsoft-longpost.json` 150 頁的 head/tail 週期曲線（修好 37→43ms；關掉快取 49→224ms）。
- **長頁分塊（超長文流暢度，CONFIRMED unit＋offline e2e＋同機量測）**：上面三層只壓了 JS；破千頁的大頭是瀏覽器原生 layout／paint／hit test 與 TermChar 記憶體，都與 DOM／列數成正比。三根支柱：
  - **A 分塊**（`src/render/screen_chunk.js#ChunkLayer`，只在 `stableRows`）：頂層節點每 `CHUNK_ROWS`(100) 個包一個 `div.screenChunk`（`content-visibility:auto`＋`contain-intrinsic-height: auto 100lh`，main.css）。DOM 仍是全文（Ctrl+F／選取／scroll anchoring 靠它）；**不做虛擬捲動**（得自己重寫那三樣）。不變量寫在該檔頭，摘要：
    1. 塊歸屬由**節點身分**決定、節點進塊後不搬家（列號會被反向讀取位移）；新節點只 append 進前一個節點的塊、插在下一個**閉塊**的開頭、或開新塊插在兩塊之間。反向讀取接合點 J（列號 ≥ J 的第一個節點；J 列可能被黑名單拿掉）一定是塊的第一個節點。
    2. 往**照常渲染中**的塊開頭插列，Chromium scroll anchoring 只補一部分（實測 1034px 只補 885px）⇒ 只插進閉塊（`_canPrepend`）。閉塊受尺寸約束，插了高度不變。
    3. 塊不寫 runtime inline style；全量重建**按順序沿用舊塊元素**（瀏覽器記住的實測高度留著）。
    4. 延遲開圖：閉塊內 slot 自己的 IntersectionObserver 幾乎不回報 ⇒ 塊進預載邊界（1500）掛 `.screenChunkNear` 照常渲染，slot 自己的 observer 才可信（**掛載仍逐張**；不可改成「塊近了整塊一起掛」：短文整篇一塊＝全部圖一起載、永不卸載）；塊離開卸載邊界（6000）⇒ `slot.setChunkFar` 強制卸載。
    5. 程式捲到某列之前先 `renderChunksAround(el)`（`_restoreRowAnchor`、`_scrollToPageRow`）：全量重建後那一塊可能還是閉塊（估計高度），量完捲過去下一幀才變真高度 ⇒ 實測一次跳 5259px（「End 後黏在文末」還會照規則捲去新底部）。
    6. 讀選取文字一律 `readSelectionText()`（term_view `^C`、copyOnSelect、右鍵選單）：Firefox 跨閉塊 `toString()` 漏字。實測 3000 行：選取當下直接讀 30556 字、同步展開＋排版後 110085（完整）、不展開過一幀又掉回 90329 ⇒ selectionchange 非同步展開（`.screenChunkOpen`）＋讀之前同步補一次。
    7. **render 後同一個 task 同步讀版面，新塊量到估計高度（CHUNK_ROWS 列）**：塊照不照常渲染由 rendering update 才判定 ⇒ scrollHeight 灌水、`scrollTop = scrollHeight` 落在假底部、插頁當下 scroll anchoring 不補償（實測 +2953，paint 前才修正，畫面不動）。新增「render 後同步量、結果拿去用」的程式碼先 `renderChunksAround`，或改到下一幀量；測試逐幀量一律 `installPaintedFrameProbe`（見上方「插在視窗上方的內容高度」條）。守護 `tests/unit/screen_chunk_sync_layout.test.js`；規則在 `screen_chunk.js` 檔頭不變量 6。
    8. 逐列量 offsetTop 找視窗頂端那一列的掃描改用 `rowsFromScrollTop`（先以塊跳過視窗上方；逐列量會強迫每個閉塊排版）。新增「從上往下量列」的地方照辦。
    9. 推文行距的空隙事件目標是塊不是容器（`pttchrome.jsx#_pusherAt` 兩者都當空白）。
  - **B TermChar 共用化**（`src/js/term_char_intern.js`）：pageLines 的累積路徑用 `internRow`（取代 `cloneRow`），同字同屬性的格子共用一個物件；dev／測試下 `Object.freeze`（ES module strict ⇒ 誤寫當場 throw）。鍵＝`INTERN_FIELDS`，**TermChar 新增欄位必須同步**（守護 `tests/unit/term_char_intern.test.js` 以真 cassette 比 own key 集合）。列表的 `cloneRow` 不動（`blankRowLike` 會就地改寫）。
  - **C 前沿快路徑**（`screen_annotations.js` 的 `fastFrom`／`annotationFrontier`）：每幀收尾算前沿 F＝之後只往後接新列時最早可能改變最終標註的列（結尾那串同作者推文的首列、還開著的內文跨行網址鏈、手機文末補白、手機還能長大的圖塊 drawing block: `drawingBlocks().open`, docs/mobile.md "Drawing blocks"）；下一幀純 append ∧ 非反向 ∧ 圖文塊已定型（`captionScanEnd` < F）⇒ `result[0,F)` 沿用上一幀同一批物件，跨列掃描只從 F 起跑，回傳 `stablePrefix` 讓 `_buildNodes`／`ChunkLayer.patch` 只走尾段。**在 `computeAnnotations` 新增跨列邏輯必須同步 `annotationFrontier`**（同 `annotationsAreRowIndependent` 的規則）；只往前推的累加狀態（FloorCounter、新格式推文的 ModernCommentThread）跟著快取走、與前沿無關。`bodyWrapFrontier` 必須帶 skip 判準：真實推文列的時間戳最後一格落在 maxcol，不排除的話前沿一路退回第一則推文、快路徑在真實文章裡從不生效。
  - 同機量測（合成推文長文，前向讀取，最後 10% 每頁）：

    | 指標 | 改前 22000 行 | 改後 2000／8000／22000 行 |
    |---|---|---|
    | 每頁 JS＋layout | 16.4ms | 2.5／2.6／3.1ms |
    | 累積期間 longtask 總和 | 15.6s | 0 |
    | JS heap（GC 後） | 208MB | 41／49／67MB |
    | 讀完後 PgDn 最慢 | 57ms | 29／36／33ms |
    | 滾輪最慢一幀 | 117ms | 17／17／33ms |
    | 改設定全量重算 | 1351ms | 77／243／599ms |
  - 仍是 O(n) 的（已知、未做）：改設定的全量重算；反向讀取（End）插入一頁（tail 位移後每列的合併標註帶絕對列號，12000 行時 4.6ms/頁，排版恆定）；沒有推文也沒有簽名線的長文（圖文塊未定型，快路徑不開）。
  - 守護：`tests/unit/screen_chunk.test.js`（CSS 契約、只動尾塊、全量重建沿用塊、反向接合點切塊與合併、延遲開圖、選取展開、`rowsFromScrollTop`）、`tests/unit/screen_annotations_frontier.test.js`（種子 fuzz：逐頁 append 與全量逐列相同＋快路徑真的有走；逐一弄壞前沿各元件都會紅）、`tests/unit/term_char_intern.test.js`、offline `easy_reading_longpost_perf`「前向累積」（每幀重算尾段 ≤ 3 頁、只動 ≤ 3 個塊／容器）、`selection.offline.spec.js`「長文跨分塊選取」（offline-firefox，逐行核對）、`easy_reading_reverse`／`longpost_perf` 反向的位移守護。測試要拿頂層節點時注意多一層塊（`tests/unit/screen_reverse_splice.test.js#topNodes`）。
- **自動開圖是延遲載入的（`src/render/inline_preview_slot.js`＋`src/js/lazy_media.js`，CONFIRMED unit＋offline e2e）**：長文可有數百個圖片連結，已解碼的點陣圖是記憶體最大宗 ⇒ 兩個共用 IntersectionObserver（**root＝`.main`**；省略 root＝隱式 viewport 時 rootMargin 只擴 viewport、`.main` 的裁切照算 ⇒ 兩個 margin 實際≈0，守護 `tests/e2e/offline/lazy_preview_margin.offline.spec.js`）：接近視野（`LAZY_MOUNT_MARGIN_PX` 1500）才掛 `<ImagePreviewer>`（唯一留在核心畫面裡的 React 葉子島，一個佔位盒一個小 root），遠離（`LAZY_UNMOUNT_MARGIN_PX` 6000，遲滯區避免來回重載）就卸掉。
  - **延後的是整個元件的掛載，不是只有 `<img>` 的下載**：`requestPreview()` 一被呼叫就開始解析網址（imgur 無副檔名的還會發兩發 HEAD 探測），所以 `loading="lazy"` 攔不到它；而且現行 `<img>` 未載入時是 `display:none`，瀏覽器對 `display:none` 的元素本來就不會觸發 lazy。只加 `decoding="async"`。
  - **卸載前必須把當下 `offsetHeight` 釘進佔位盒的 `min-height`**，否則內容總高塌陷 → `scrollTop` 被夾住 → 閱讀位置整個位移（同上面放大/縮小那類問題）。
  - **佔位高度必須綁定「圖片尺寸模式」，而且要能替沒量過的模式算出來（CONFIRMED unit＋offline e2e）**。同一張圖在放大態（`width:100%`／`max-height:none`，長圖 layout 高度數千 px）與縮小態差好幾倍，只記一個值會出現**互為代價的兩個症狀**：
    1. 不分模式就套用 ⇒ 放大態釘的高度留到縮小態＝**永久假空白**（實測 slot 908px／圖 570px ⇒ 338px）。點縮小只是拿掉 `#mainContainer` 的 class，CSS 立刻生效但 inline `min-height` 不受影響。
    2. 模式不符就丟掉不套 ⇒ 佔位盒塌陷成 0，往上捲時圖一張張掛回來把**視窗上方**的內容撐開 ⇒ **跳頁**（實測 9 個圖佔位盒有 2 個整段被跳過，使用者描述「從圖3往上直接跳到圖1」）。
    - 修法兩層（`src/js/lazy_media.js` 純函式＋`inline_preview_slot.js`）：**(a) 分模式各記一組實測高度** `{ [mode]: height }`（`recordSlotHeight`／`slotMinHeight`），記錄時機除了卸載前，還多了**媒體載入完成時**（`ResizeObserver`）——只在卸載時記的話，使用者典型動線「normal 看幾張 → 點放大 → 往下捲才卸載」永遠不會替 normal 那格留值。**(b) 卸載期間放一個同比例的替身盒** `.inlinePreviewGhost`（`recordSlotAspect` 記媒體原尺寸 `naturalWidth/Height`）：它**也掛 `.easyReadingImg`**，於是 `max-width`/`max-height`/放大態 `width:100%` 全部由同一組 CSS 規則替它算高度 ⇒ 連「這個模式從沒量過」也佔得準（(a) 補不到的缺口正是這個：往下捲時那幾張圖只在放大態載入過）。JS 端因此不必複製任何 CSS 常數。
    - **替身盒的寬度走 CSS 變數 `--ghost-w` 而非 inline `width`**：inline 樣式會蓋掉放大態的 `width:100%`，變數不會（`#mainContainer.imagesEnlarged .easyReadingImg` 特異性也高於 `.inlinePreviewGhost`）。
    - 模式由 `ScreenController` 對存活中的佔位盒逐一 `setSizeMode()` 廣播（值＝`imagesEnlarged ? "enlarged" : "normal"`）。**切換模式不重建任何一列**：容器 class 決定圖片尺寸，佔位盒只需要知道現在是哪個模式。（去 React 化之前這個值走 `PreviewSizeModeContext`，理由是 `<Row>` 元素快取會讓新 prop 傳不進來。）
    - 量測兩個陷阱：載入完成前 `<img>` 已在 DOM 但 `display:none`，量到的是「讀取中…」指示器高度（要用 `offsetHeight > 0` 判斷是否真的佔到版面）；相簿一個 slot 多張圖，單一比例代表不了整盒 ⇒ 不記 aspect，退回分模式高度。
    - **量測結果存在 module 級 memo（`inline_preview_slot.js` 的 `sizeMemo`，鍵＝`href`，LRU `SIZE_MEMO_MAX`=500，跨文章保留）**。理由：`pinned`/`aspect` 原本只活在 slot 閉包裡，**任何會改動 `annotationsKey` 的操作都全量重建每一列**（AI 校正逐筆回填最頻繁，一篇數十次；還有圖文並排、黑名單、樓號、字級…）⇒ 新 slot 從 `null` 開始 ⇒ 整份長頁佔位盒同時塌陷再非同步撐回來（閃爍＋跳頁）。命中 memo 的 slot 在 `createInlinePreviewSlot` 內就 `applyMinHeight()`+`syncGhost()`，**第一幀**即有高度，不等 observer。
      - 兩種量測的**有效範圍不同**：`aspect`（原尺寸）與版面寬度**無關**（替身盒交給 CSS 算）⇒ 無條件重用；`pinned`（分模式實測高度）只在**寬度不變**時成立。寬度改變的入口只有兩個，都收斂到 `render/screen.js#notifyLayoutChanged`：`term_view.setTermFontSize`（`chw` 變＝字級 pref／視窗 resize）與 `ScreenController._toggleMergeCaption`（`.mergedImageCol` 左欄比全寬窄）。它會 `invalidateInlinePreviewHeights()`＋對 `_liveSlots` 逐一 `invalidatePinned()`。**`_setImagesEnlarged` 不算**（那是 sizeMode，本來就分模式各記一筆）。
      - 作廢規則是**有 `aspect` 才丟 `pinned`**：替身盒能在新寬度下算出正確高度；沒有 `aspect` 的（內嵌影片卡片、相簿）留著舊值當最佳猜測 —— 卡片的 16:9 媒體區會隨寬度變，舊值只差到重新掛上為止，丟掉卻換來一次無謂的塌陷。
      - **量的是內容層 `.inlinePreviewContent`（它永遠沒有 inline style）**，所以「過期偏大的高度自我增強成永久假空白」那條路徑在疊層結構下不存在。
    - 守護：`tests/unit/lazy_inline_preview.test.js`（含 memo／作廢規則／疊層不變量）、`tests/unit/render_dispose.test.js`（症狀級：pref 切換全量重建後新節點第一幀就有佔位高度）、`tests/e2e/offline/lazy_preview_enlarge_blank.offline.spec.js`（同時鎖空白量、替身盒高度＝縮小態真圖高度、往上捲不得跳過任何圖佔位盒）。
  - **測試要驗預覽一律先捲到**（`tests/e2e/helpers/replay.js` 的 `mountLazyPreviewsAt` / `seekInlineMedia`）：replay 完就 `querySelector('img')` 永遠只量到空的佔位盒。同理，捲到目標後**要等版面靜下來再量座標**——先掛上的圖載入後會長高把目標推走（`blacklist_quick_add` 的右鍵座標就踩過）。

- **單張圖的暫時性灰階（`inline_preview_slot.js` 的 `grayHrefs` ＋ `.previewGrayBtn`）**：hover 圖片才浮現的切換鈕，點一下只有那張圖套上 `filter: grayscale(1)`。動線是「轉灰階 → 用瀏覽器內建的以圖找圖查」。
  - **狀態：module 級 `Set`，鍵＝`href`，跨 slot 重建保留**（理由同 `sizeMemo`：改動 `annotationsKey` 的操作會整份重建 slot，存閉包裡的話灰階會在使用者眼前跳回原彩）。生命週期同 `imagesEnlarged`：同篇 page-down 保留、`articleId` 變才重置。重置的唯一入口 `render/screen.js#_resetImagesGray`＝`clearInlinePreviewGray()` ＋ 對 `_liveSlots` 逐一 `syncGray()`；**只清 Set 會漏掉已掛著、還帶著 `data-gray` 的節點**。新建的 slot 在建構期就 `syncGray()` 一次（等 `ResizeObserver` 首報會閃一下原彩）。
  - 不進 `annotationsKey`、不做成 pref（同 `imagesEnlarged`／`mergeCaption`）。**本地產不出真正灰階的位元組**：預覽圖全跨網域、帶 `referrerPolicy="no-referrer"` 且無 `crossorigin` ⇒ canvas 被 taint、`toBlob()` throw；補 `crossorigin="anonymous"` 會讓大量圖床改為載入失敗。所以只有 render-time 的 filter 這一條路。
  - **按鈕為何用 `--img-w`/`--img-top` + 百分比 margin，而不是 `getBoundingClientRect`**（踩坑）：`img.hyperLinkPreview` 身上有一條動態反向 scale（`term_view.js`，抵消 `.main` 的 `transform: scale()`），而 `.main` 本身也是 transform 過的 ⇒ viewport 座標與這裡的 layout 空間對不起來，還得自己處理捲動與 resize。改成留在同一個 layout 空間：按鈕當 slot 的第三個 grid item（同 `grid-area: stack` ⇒ 不增加 slot 高度），JS 只在既有的 `onResize` 回呼裡量 `img.offsetWidth` 與 `img.offsetTop - content.offsetTop`，寫成 CSS 變數在**按鈕自己**身上（slot/content 的 inline style 硬不變量不受影響）。`margin-right: calc((100% - var(--img-w)) / 2)` 抵掉圖片 `margin: 0.5em auto` 的置中留白。
    - **上緣差必須量，不能在 CSS 照抄 `0.5em`**：`em` 在按鈕身上以按鈕自己的 `font-size`（12px）解析，圖片那個 `0.5em` 用的是終端機字級 ⇒ 按鈕浮到圖片上緣之外（實測差 9px）。
    - **按鈕必須有自己的堆疊脈絡（`position: relative; z-index: 1`）**：`<img>` 是行內置換元素（CSS 2.1 繪製順序第 7 步），按鈕是 block-level grid item（第 4 步）⇒ 光靠 DOM 順序在後面**不夠**，圖片會蓋住按鈕 ⇒ 看得見卻點不到（Playwright 報「img … intercepts pointer events」，看起來像座標算錯）。
  - **hover 觸發綁在真圖上，不可退回 `.inlinePreviewSlot:hover`**（否則按鈕幾乎永遠顯示）：slot 是**整列寬**的區塊，圖片只有 `max-width: 39em` ＋ `margin: auto` 置中 ⇒ 綁 slot 等於「捲到這張圖時滑鼠水平在任何位置都算 hover」。現行選擇器是 `.inlinePreviewSlot:has(img.easyReadingImg:hover)`，外加按鈕自己的 `:hover`（按鈕疊在圖上，指標移上去時 `img:hover` 會斷）與 `:focus-visible`。同一次改動讓 slot 整體 `pointer-events: none`、可互動子孫各自取回 `auto`，把圖片左右留白還給左側退出帶（見 `docs/mouse.md`「點擊優先權」第 5 條）。
  - 只有「content 裡剛好一張、且已佈局（`offsetWidth > 0`）的 `img.easyReadingImg`」才配按鈕 ⇒ 非媒體 slot（`※ 文章網址`）、影片、iframe、相簿都不長；jsdom 下永不生成，`tests/unit/fixtures/screen_golden/` 不受影響。
  - **對「以圖找圖」的實際效果（使用者手動實測）**：Chrome 的 Lens 覆蓋層**初開時吃得到** CSS 灰階（它是對視窗截圖再框選）`CONFIRMED`；但在 Lens 內切換其他功能時那側會變回原彩（`guess`：改以圖片來源重新取原圖），PTT 頁面本身仍是灰階。要連那一段都灰，只能產出真正灰階的**位元組**——阻擋與唯一縫隙見 `docs/deferred/lens-grayscale-bytes.md`（未做）。
  - 守護：`tests/unit/image_gray_toggle.test.js`、`image_gray_css.test.js`、`screen_images_gray_reset.test.js`、`render_dispose.test.js`；真幾何在 `tests/e2e/offline/image_gray.offline.spec.js`。
- **`buf.pageLines` 既是 render source 又是選取 source，clone 用 `term_view.cloneRow`**（`Object.assign(Object.create(Object.getPrototypeOf(ch)), ch)`），保留 TermChar prototype 方法（`isStartOfURL`/`getColor`…）；勿用 `JSON.parse(JSON.stringify())`（剝 prototype → render 即炸）。WHY 見 `term_view.js#cloneRow` 註解。
- **跨頁去重 `resolvePageOverlap`（狀態列行號為主，CONFIRMED unit＋offline e2e）**。半畫幀已被上面的「完整回應幀」閘擋在外，本節的 drift guard 是第二道保險。`findPageOverlap` 取最大內文相符 `k`，在半畫好中間 frame（重疊區某列未 settle）會 lock 到偏小 `k` → 少跳 → 重複追加 → 畫面重複段落（難重現、非特定文章）。改以狀態列 `目前顯示: 第 S~E 行`（`parseStatusRow` 的 `rowIndexStart/End`）算重疊：`kStatus = accEndRow - statusStart + 1`（`accEndRow` = `pageLines` 末列文章行號＝上頁 rowIndexEnd，`term_view._accEndRow` 追蹤；首頁 seed、`hideEasyReadingOverlays` 重置）。規則：**content 為重疊下界**（`findPageOverlap` 找到的相符列確定重複、必跳，`kStatus<=kContent` 用 `kContent`；長「行」可 wrap 成 2 顯示列使 kStatus 偏小，故不得低於 content）；僅 `kStatus>kContent`（content 因 race 少算）時用 `kStatus` 補回，並過 **drift guard**（該重疊區與 accTail 非空列相符率 <0.5 視為 `accEndRow` 漂移 → 退回 `kContent`）。純函式在 `comment_parse.resolvePageOverlap`，守護 `tests/unit/comment_parse.test.js` `describe("resolvePageOverlap")` + offline `replay_fixture.test.jsx` 鏡像同路徑。
- **換篇不得與舊篇串接（`decideAccumulateBranch` 雙保險，CONFIRMED unit＋replay 合成守護）**：分支決策抽純函式 `comment_parse.decideAccumulateBranch`，經 `pager_join.joinPage` 交給 `accumulatePageLines` 分流。**`leaveCurrentPost` 的一次性 `prevPageState=0` 不可信**——會被 redraw 每幀末的 `prevPageState=pageState` 覆寫，leave 與新文章第一頁之間夾任何 pageState 3 幀（舊文殘幀）就吃掉旗標 → 兩篇串接且此後恆串接。故：(1) **sticky 旗標 `buf.easyReadingPendingReset`**——`leaveCurrentPost`/`enterEasyReading` 設 true，只在「確認文章第一頁」（`statusStart===1`）時消費，functionMode resume 與 `hideEasyReadingOverlays` 顯式清 false；(2) **身分自癒**——續接時 `statusStart===1 ∧ kContent===0 ∧ acc 非空` ⇒ 不可能是同篇下一頁 → 強制 rebuild（未知路徑漏旗標也能復原；誤判代價僅「從第一頁重新累積」）。守護：`comment_parse.test.js` `describe("decideAccumulateBranch")`＋`replay_fixture.test.jsx` 合成 race 案例。
- **整頁圖片倍率（`src/js/image_zoom.js`＋`.previewZoomBar`）**：與 `imagesEnlarged` 並存、互斥（放大態優先，倍率保留）。
  - 尺寸唯一入口 `render/screen.js#_syncImageSize`：容器 class `imagesEnlarged`／`imagesZoomed` 二擇一＋容器上的 `--img-zoom`，再廣播 `sizeMode` 給 `_liveSlots`。`_setImagesEnlarged`／`_setImageZoom` 都只設欄位後呼叫它。生命週期同 `imagesEnlarged`（`articleId` 變 ⇒ `_setImageZoom(1)`）。
  - `sizeMode` 字串鍵擴成 `"normal"|"enlarged"|"zoom@<z>"` ⇒ `lazy_media` 分模式記高度零修改，每個倍率各一格；100% 仍是 `"normal"`（既有 memo 不失效）。
  - 寬度公式 `min(--nat-w px, 39em, 19em×--nat-w/--nat-h) × --img-zoom`（main.css `.imagesZoomed`）＝小圖寬×倍率，`max-width:100%` 封頂。`--nat-w/--nat-h` 由 `ImagePreviewer.jsx#FallbackImage` onLoad 與替身盒 `syncGhost` 各自寫在自己身上（替身盒與真圖同一組輸入 ⇒ 佔位高度仍逐像素準）。
  - **slot 是單欄 grid，欄寬必須釘死 `grid-template-columns: minmax(0, 1fr)`**（CONFIRMED offline e2e）：implicit auto 軌道會被子孫的內容貢獻撐寬。倍率態替身盒是 `<div>`、寬是絕對值、上限只剩 `max-width:100%`（對 auto 軌道是循環參照 ⇒ 貢獻照原值）⇒ 軌道被撐寬、同格真圖跟著被撐出版面、替身盒與真圖高度不一致 ⇒ 捲動時掛載／卸載來回改高度，症狀「150% 滾輪往上捲不動、畫面上下抖」＋ `ResizeObserver loop completed`。`<img>` 不受影響（百分比上限的替換元素內容貢獻算 0），放大態不受影響（`width:100%` 無絕對寬）。
  - 倍率列**水平置中**於圖片上緣（不貼邊角）：倍率改變圖寬時中線不動、上緣由錨定補償釘住 ⇒ 可原地連點。
  - 倍率列按鈕派發 bubbling `previewzoom`（`detail.dir` ±1／0，`detail.img` 當捲動錨點），controller 在容器上接；錨點補償與點圖放大共用 `_withImageAnchor`。只掛單張已佈局 img（同灰階鈕條件）。守護 `tests/unit/image_zoom*.test.js`、`screen_image_zoom.test.js`、`tests/e2e/offline/image_zoom.offline.spec.js`。
- **圖片放大/縮小的捲動錨定（CONFIRMED unit＋offline e2e）**：點內嵌預覽圖切換整頁 `.imagesEnlarged`（`src/render/screen.js#_onContainerClick`）會讓內容總高驟變，而 `.main` 的 `scrollTop` 不變 → 視窗相對文章整個位移，剛在看的那張圖跑出視野（實測放大態縮小後偏 ~1700px）。修法：click 當下（套用 class 之前 ⇒ 讀到的是**舊 layout**，正是 before 值）以被點的 img 為錨點記 `{topBefore,heightBefore,scrollBefore}`，切換完成後立刻用 `scroll_anchor.computeAnchoredScrollTop` 換算並寫回 `scrollTop`（同步、無閃爍）。錨定分兩式：圖頂仍在視窗內 ⇒ 維持固定間距；圖頂已捲出視窗上方（看大圖常態）⇒ 視窗頂端維持落在圖內同一比例處（縮小後必然仍在圖範圍內）。
  - **座標系鐵則**：量測一律 `offsetTop`/`offsetHeight`，**不可用 `getBoundingClientRect()`**——`.main` 整體被 `transform: scale()`、`img.hyperLinkPreview` 另被套反向 scale（`term_view.setTermFontSize`/`updateReverseScaleCss`），rect 含 transform，與 layout 座標的 `scrollTop` 不同尺規。`offsetTopWithin` 用「兩端各自沿 offsetParent 鏈累加後相減」，因 `#mainContainer` 未設 position、鏈會跳過它（單邊累加會多算）。
  - **已知限制**：只補償同步高度變化。錨點**上方**尚未載入完成的圖（未載入時只佔一行 `LoadingOverlay`）之後撐開仍會推走位置，本次未處理（需 ResizeObserver 限時校正，與使用者捲動/自動翻頁互動難測）。
  - 守護：`tests/unit/scroll_anchor.test.js`（算式＋offsetParent 鏈）＋ offline e2e `easy-reading.offline.spec.js`「點圖縮小後被點的圖仍在視野內」（stock-end.json 圖多；舊 code 實測 visible=-908 → 紅）。
  - **`imagesEnlarged` 的唯一寫入點是 `ScreenController._setImagesEnlarged`，禁止直接賦值 `this._imagesEnlarged` 欄位**（性質同 `pttchrome.modalShown` 那條「推導值禁止直接賦值」）：圖片尺寸由容器 class 決定，欄位只是它的鏡像，還要連帶通知存活中佔位盒換 `sizeMode`（直接寫欄位 ⇒ class 留在放大態、每開一篇都是大圖、放大態高度被記進 `normal` 那格）。該入口的早退守衛同時看 DOM 現況。守護 `tests/unit/screen_images_enlarged_reset.test.js`。
- **長頁的捲動位置交給瀏覽器內建 scroll anchoring；佔位盒是 grid 疊層（CONFIRMED unit＋offline e2e）**。
  - **不要自己算捲動補償，也不要打壞內建的。** 實測（Chromium＋Firefox 一致）`.main` 上的內建 scroll anchoring 涵蓋得比自己算更全面：上方變高／變矮、程式化 `scrollTop -= 22*chh`、`transform:scale()`、整批列節點重建，`shift` 全是 0。唯一會打壞它的是**對「含有捲動錨點的那個元素或其祖先」寫一個值真的改變了的 `min-height`**（規格的 suppression trigger ⇒ 當幀不補償）—— 讀者停在圖片中間時錨點就在 slot 裡。
  - **硬不變量：`.inlinePreviewSlot` 與 `.inlinePreviewContent` 在 runtime 一律不得被寫 inline style。** 佔位高度一律寫在兄弟節點 `.inlinePreviewSpacer` 上。同理不要在捲動期間對 `.main` 寫 `transform`（Chromium 會抑制、Firefox 不會；目前只有 `setTermFontSize` 會寫，不在捲動路徑）。
  - DOM／CSS：`.inlinePreviewSlot { display:grid; grid-template-areas:"stack"; align-items:start }`，`.inlinePreviewContent`（React root／真圖／指示器）與 `.inlinePreviewSpacer`（`min-height` ＋替身盒）疊在同一個 grid area ⇒ slot 高度 = **max**(內容, 佔位)，不是相加。`display:grid`／`grid-area` 都是靜態 stylesheet 規則，runtime 永不改寫。
  - **替身盒住在 spacer 裡，而且撐到真圖佔到版面為止**（判準是「內容裡有沒有 `offsetHeight>0` 的媒體」，不是「有沒有掛載」：掛載當下內容只有 56px 的指示器，圖還要解析網址＋下載＋解碼，產品端又**沒有**載入 timeout）。替身盒只在量到過 `aspect`（真的載出過媒體）時存在，所以非媒體連結與從沒載成功過的圖不會因此留下假空白。
  - **`ResizeObserver` 觀察 `.inlinePreviewContent` 而不是 slot**：疊層之後 slot 高度取 max，spacer 撐著時「指示器 56px → 真圖 494px」不會改變 slot 高度 ⇒ 觀察 slot 就永遠收不到那次回報，實測高度也就永遠記不進 `pinned`。
  - **尺寸回報在 RO 回呼裡不改版面，spacer 下一幀才跟上（#152，CONFIRMED offline e2e）**：slot 高度連動它所在的分塊，Chrome 以自己的 resize 觀察記錄分塊的 `contain-intrinsic-height: auto`；回呼裡只要讓分塊高度變了（不論變高變矮），那筆較淺的觀察在同一次派送裡就送不到 ⇒ `ResizeObserver loop completed with undelivered notifications`。兩個實例：重開文章時 YouTube 卡片先排出沒有標題的版面、比佔位高度矮，當場降低 `min-height` 讓分塊變矮；圖片排出小數高度（手機寬度下 247.5px），`offsetHeight` 四捨五入成 248px 的佔位高度反而把 slot 撐高半像素（替身盒讓位給真圖也可能差零點幾像素）。所以 `onResize` 只量測與記錄，spacer 的 `min-height` 與替身盒都在下一幀才寫；那時內容已經撐著 slot，晚一幀看不出差別。守護：`tests/e2e/offline/mobile_preview_resize_loop.offline.spec.js`、`tests/e2e/offline/preview_resize_loop_fraction.offline.spec.js`、`tests/unit/lazy_inline_preview.test.js`。
  - `.inlinePreviewSlot` 是 grid ⇒ grid item 建立 BFC，`.easyReadingImg { margin:0.5em auto }` 不 collapse 到 slot 外面（`slot.offsetHeight` 含這 1em，寫入端與消費端一致）。
  - `.inlinePreviewSpacer` 必須 `pointer-events:none`：它疊在內容上方且 DOM 順序在後，否則會吃掉「點圖放大」的點擊。
  - 守護：`tests/unit/lazy_inline_preview.test.js`（「slot/content 全程 `style` 屬性為 null」「掛載那一刻高度不得塌陷」「取 max 不是相加」）＋ `tests/e2e/offline/easy_reading_scroll_jump.offline.spec.js`。後者的**必現環境是 `offline-slow`**（一般 offline 走瀏覽器快取，圖的 load 事件在 mount 的下一個 task 就回來、跨不過一次排版 ⇒ 量不到中間態）。
- **`_scrollBy` 的下界維持 `mainContainer.clientHeight - chh*rows`，不要「改用捲動容器自己的 `scrollHeight - clientHeight`」（實測後放棄，勿再嘗試）**：
  - 內容項兩式是同一個值 ⇒ 「佔位盒塌陷會讓它低估」對兩式一樣成立，換公式治不了那件事。
  - 差別只在**視窗項**：`.main.clientHeight` 比 `chh*rows` 多 10px ⇒ 現行下界**高於**真正的 maxScroll ⇒ 到底之後 `_scrollBy` 仍回 `true`（Space 原地不動）。換成真 maxScroll 就會在到底時回 `false` ⇒ **`Space`／`→`／`↓`／`Enter` 直接 `leaveCurrentPost()` 把文章關掉**、畫面退回看板列表。
  - 要動這個邊界＝獨立的產品決策（並先補 `leaveCurrentPost` 的守護），不要順手夾在別的修復裡。守護：`tests/unit/easy_reading_logic.test.js` `describe("_scrollBy 的捲動下界")`。
- **內嵌影片（`<video class="easyReadingVideo">`）**：
  - **尺寸上限比照圖片**（`main.css` `max-height:19em`/`max-width:39em`，`width`/`height` 留 `auto`）。不可固定寬度不設 `max-height`：直式影片會撐出視窗，影片不像圖片能捲著看，播放控制列被推出畫面即無法操作。**影片沒有 `img.hyperLinkPreview` 那種反向 scale**，故 19em 隨 `scaleY` 一起縮放 ≒ 視窗高八成（19em×26px ÷ 24 列×26px）。守護：offline e2e「影片不得超出可視範圍」（注入刻意超高的 video 替身量 rect，舊 CSS 實測紅）。
  - **退出全螢幕後把影片捲回視野**（`ImagePreviewer.jsx#useFullscreenScrollRestore`）：進全螢幕時 `<video>` 被提到全螢幕層、原位高度塌陷 → 內容總高驟減、`scrollTop` 被夾到新的 maxScroll；退出後高度回來但捲動位置回不去（症狀同上面的放大/縮小，文章跳到很後面）。**不沿用 `computeAnchoredScrollTop`**：原生全螢幕鈕攔不到，退出當下已無 before 值 → 改用可預期的 `scroll_anchor.computeCenteredScrollTop`（影片置中；比視窗高則上緣對齊），並在 `requestAnimationFrame` 內量測（退出的 layout 回復可能落在 `fullscreenchange` 之後）。座標系鐵則同上（`offsetTop`/`offsetHeight`）。守護：`tests/unit/inline_video_fullscreen.test.jsx`＋`scroll_anchor.test.js`。
- **底部 padding**：`accumulatePageLines` 開頭統一設 `mainContainer.paddingBottom='1em'`（讓位給 footer overlay）；回列表/選單由 `hideEasyReadingOverlays` 清回 ''＋`scrollTop=0`（守護 `tests/unit/easy_reading_overlay_reset.test.js`；單頁文末行不被 overlay 遮的回歸見 offline `easy-reading.offline.spec.js`「末行不被底部狀態列 overlay 遮住」）。
- **footer 鏡像（CONFIRMED 讀碼）**：footer overlay (`#easyReadingLastRow`) **不** hardcode 文字，而是每次 `accumulatePageLines` 末由 `_mirrorStatusRowToFooter` 把**真實狀態列** `buf.lines[rows-1]`（含頁數／百分比／指令列、真實顏色）以 `renderOverlayRow` 畫進去（`parseStatusRow` 守門，transient 空列不洗掉）。WHY：指令列新舊兩代格式不同（協定 §11.10），hardcode 必然與原生不一致。

### 游標／`#t` 的錨點契約（不可退回算術模型）

`#cursor`（閃爍游標）與 `#t`（注音輸入匡，本專案自己畫的那個 `border:double` 小框；OS
的候選字清單錨在它上面）的位置**一律錨在「該列真正被畫出來的 DOM 節點」**，決策純函式在
`src/js/cursor_anchor.js`，量測入口只有 `term_view._rowAnchor`（`#mainContainer
[type="bbsrow"][srow=N]`），它有**兩道不等價的守門**：`_gridRender`（`.main` 裝的是不是
固定格線的一整螢幕）**且** `_srowIsBufRow`（這一幀畫出去的 `srow` 是不是 `buf` 的列號）。
後者由 `_renderScreenLines` 依 `cursor_anchor.paintedRowsAreBufRows` 逐列參考比對推導
（與 `_renderedLines` 同一個 choke point、同一個理由）。**列表好讀視窗兩者一真一假**：
它是格線幀，但 `srow` 是「整段序列」的 index。兩道都真才可錨；否則退回 `cursorOffsets`
的算術（`#cursor`，該幀游標本來就隱藏）與 `.main` 可視區左下角（`#t`，＝原生輸入列
將出現的位置）。

| 元素 | 住在 | 錨 | 取值 |
|---|---|---|---|
| `#cursor` | `.main` 內（`position:relative` ⇒ 它的 containing block） | `rowEl.offsetTop / offsetLeft` | 內容座標，捲動與 `transform:scale()` 由 `.main` 一併帶走 |
| `#t` | `#BBSWindow` 內（**刻意不在 `.main`**） | `rowEl.getBoundingClientRect()` | viewport 座標；`#BBSWindow` 是 fixed、貼齊 viewport、無 border/padding ⇒ 可直接當它的 `left/top` |

水平仍是 `cur_x * chw`（沒有逐格節點可錨），靠等寬字型契約保護：ASCII advance 正好
`0.5em`（bundled webfont `SymMingLiu`，Mac 沒有 local MingLiu 時全靠它），全形字走
`.wpadding` 強制 `chh` px。守護：`cursor_shape.offline.spec.js`「格線字寬契約」。

**禁止事項**

1. 不得把位置改回 `cur_y*chh` 這類算術模型。那是「這一列**應該**在哪」，畫面上是
   layout 算出來的「**實際**在哪」，兩者之間沒有守門 ⇒ 任一列 line box 被撐大（標註、
   inline-block baseline、`#mainContainer` 的 padding、字型還沒落地…）就整批脫鉤，
   症狀就是**推文時游標戳出反白輸入匡**。
2. 不得再引入第二套格線原點公式。舊的 `term_view.convertMN2XYEx`（`#t` 專用，多 `+10`
   與 `bbsViewMargin`、**完全不扣 `.main.scrollTop`**、縮放分支垂直原點漏算 10px）已刪除。
3. 不得為了統一座標系而「composition 時把 `#t` `appendChild` 進 `.main`、結束再移出」：
   搬動有焦點的元素會先把它移出 DOM ⇒ 失焦 ⇒ **正在進行的 IME composition 被中斷**
   （之後補 `focus()` 也救不回那個 session）；而且它新增一條「`bshow=0` 必須移出」的
   不變量，漏掉任一路徑就把隱形的 `-100000px` 元素留在捲動容器裡，下次 `focus()`
   把長頁捲飛。
4. **不得用模式旗標（`buf.listRenderMode`／`_functionMode`）當錨點判準。** 它們一律
   「先設、後 `_forceRedraw()`」（`list_session._enterFunctionMode` 先設 `'native'` →
   `showCursor()` → 才 `_forceRedraw()`），拿它解讀**上一幀留下來的 DOM** 必有窗口期會
   說謊；而且會誤殺列表好讀那條 `windowLines == null` 的 fallback（那一幀畫的就是
   `buf.lines`，`srow` 是對的）。判準只能取自「這一幀實際餵給 `<Screen>` 的 lines」。
   只有 `_gridRender` 一道守門時，列表好讀會把 `#t` 錨到 `.listBodyView` 深處已捲出視野的一列
   ⇒ OS 候選字清單跑到視窗外、像整個畫面卡住。守護 `tests/unit/row_anchor.test.js`
   ＋`easy-reading-list.offline.spec.js`「中文輸入法（離線）」。
5. `_rowAnchor` **不做跨呼叫快取**。layout 會變的時機不只重繪與改字級（延遲載入的圖片
   落地、pref 切 CSS class、webfont 落地都會），任何以幀序號為鍵的快取都有吃到過期
   `offsetTop` 的路徑 —— 那正是這條契約要消滅的東西。

`cur_x/cur_y` 落在格線外（PTT 偶爾把 `cur_x` 送成 `cols`）時**隱藏游標**
（`_cursorOutOfRange`，`_applyCursorVisibility` 的第四個 OR 來源），不可以「不更新位置」
—— 那會讓可見的游標停在過期座標上。

webfont 落地時序：`@font-face` 用 `font-display: block`，`main.jsx` 的 `loadResources()`
與轉碼表並行 `await loadTerminalFont()`（`document.fonts.load('26px SymMingLiu')`，3s 逾時
就照跑，字型問題絕不擋連線）。理由：Windows 有 local MingLiu，**macOS 沒有** ⇒ 那裡整個
等寬格線契約押在這支非同步 webfont 上，落地前 ASCII 退回系統 monospace（Menlo advance
`0.602em`）⇒ 整列橫向偏 20%，而游標的欄位算術不會跟著偏。

debug 錄製器已可直接判定這一類問題：`snapshotState` 帶 `fnMode / gridRender / srowIsBufRow / chw / chh /
scaleX / scaleY / dpr / fontsReady`，另有 `cursor.geom` 取樣（游標真的移動時才記，含
`#cursor`／該列／`.main` 的矩形與 `scrollTop/scrollHeight/clientHeight`；只錄數字座標）。
捲動／圖片版面類問題另有：`main.wheel`（滾輪 deltaY＋當下 scrollTop）、`main.scroll`
（scrollTop/scrollHeight/clientHeight）、`image.size`（尺寸模式 normal/enlarged/zoom@z 切換）、
`preview.slot`（佔位盒 mount/unmount/resize：href、mode、slot／content／floor 高度、替身盒尺寸）。
渲染鏈的 log 走 `src/js/diag.js` 的 module 級 sink（錄製時由 DebugRecorder 掛上）；會觸發 layout
的量測一律先檢查 `diagActive()`。

## 文章 functionMode（按非導覽鍵 → 鏡像原生 LIVE，CONFIRMED 讀碼+unit）

> **#160 之後的範圍**：好讀文章開著、尚未鏡像原生 prompt 時，**只有說明 `h` `H` `?` 走原生路徑**（進 functionMode、鍵送 PTT），由說明選單 sheet 疊在鏡像上呈現。回應 `y` `Y` `r` `R` 開好讀的回文頁（#208，見 `docs/compose.md`）；回文頁不接手時（站內信、線上忙、沒有掛上回文頁）才走原生路徑。好讀自己呈現的鍵照舊（捲動／翻頁、上下篇與同串／同作者跳（`a b f A B F = + - [ ]`）、`X`／`%` 長推文 sheet、`/` 瀏覽器尋找提示、Ctrl+F、Ctrl/Alt+F/B/H、`←` 離開、自訂快捷鍵）。**切換看板 `s`（#262）開看板搜尋 sheet 的同一個外殼**（標題「切換看板」；不經背景原生 `s` prompt——那會先收掉 pager 離開文章，取消就得重開原文——所以沒有即時補全，板名不對由導航的 expect 判定並顯示失敗訊息）：送出走 `aidNavigation.startBoard(board)`（`s<board>` 的安全序列，含 READING 判定與降級），取消、Esc 什麼都不送、留在文章；入口 `pttchrome.openBoardSwitch`（ContextMenu `searchSwitchBoard`）、`EasyReading.switchBoard()`，手機在文章的「更多」sheet 有「切換看板」（`data-key="__switchBoard"`），底列的 `(s)` 功能鍵按鈕走同一條。**站內信拒絕**（`more.c:102-112` 的 `s` 只在 READING 有效，RMAIL 會把板名逐鍵當快捷鍵）：顯示按鍵拒絕訊息、不送任何東西、「更多」沒有這一項。**跳至文章代碼 `#`（#281）用文章列表（#253）的同一個入口與交易**：`#` 與手機「更多」的「跳至文章代碼」（`data-key="__aidJump"`）開 `AidJumpModal`（不送任何東西；Esc／取消回到文章；輸入框吃的跟貼上一樣：代碼的各種寫法與完整的 ptt.cc 文章網址，同一個 `aid_jump.parseArticlePaste`，長度上限 `ARTICLE_INPUT_MAX_LENGTH` 容得下整條網址，列表與文章一致），在文章上貼上文章代碼（`aid_jump.parseAidJumpInput` 吃的寫法）或 ptt.cc 文章網址（`aid_jump.parseArticlePaste`）直接跳；別的貼上照舊拒絕（文章列表的貼上也吃同一個 `parseArticlePaste`，兩處一致）。可用與否由 `EasyReading.aidJumpBoard()` 判定：好讀文章、非鏡像、非站內信，且 `aidNavigation.readingBoard()` 證明 pager 在 READING（與文章重新整理同一個判定；站內信／精華區的 `#` 不在，`more.c` 依 currstat 擋掉）——不成立就顯示按鍵拒絕訊息（貼上則是貼上拒絕訊息）。同板的代碼走 `aid_jump.startArticleAidJump` → `AidNavigation.jumpFromArticle(board, aid, onEnd)`：就是點文章裡 AID 連結的那趟 `start()`（pager 不收 `#`，先 `s<board>⏎` 離開文章回到列表，同 #262 的切換看板；再 `#<aid>⏎`、`⏎` 開文、好讀接手；出發前的本篇 AID 取自網址列或 `Q`，推進返回堆疊，「← 返回」照舊），閱讀紀錄 feature `article-aid-jump`。**原文從出發到結束都不動**：離開文章回列表（`Q`、`s<board>`）與找不到時重開原文都會重畫本篇，所以出發前先擷取活層，再 `ArticleHold.run('articleAidJump', { cover: true })` 用本篇當下的複本蓋住閱讀區（`coverWithArticle`）；跳到的文章落地時，滑入一開始就 `done(..., { uncover: true })` 揭開蓋板，底下是堆疊自己的活層複本，滑入從這個沒動過的原文開始；找不到回到原文時，閱讀位置還原後才揭開（`done`）；失敗時這份複本就是 hold 的蓋板（`hold()` 接手進行中的 run cover）。別板的代碼（寫了別的板）同列表交給 `deepLinkController.request`。**找不到**（`run.returnOnMiss`）：關掉 PTT 的「找不到這個文章代碼」框，停在同板列表就用本篇 AID `#<本篇>⏎`、`⏎` 重開原文（同一趟、不出原生畫面、不 hold），回到原列，提示 `aidJump_notFoundArticle`；問不到本篇 AID 才照一般失敗 hold 文章。**手機頁面堆疊**：出發前 `articleGestures.captureArticleLayer()` 把本篇留成活層（`NavigationStack` 的 `pending.jump`），跳到的文章落地後從右側滑入、疊在它上面，同從列表開文（`ArticleGestures.landJump` → `StackEntry`，#36；`NavigationStack.jumpLanded` → `_enter`）；在新文章按返回／右滑，或點 App Bar 下的「返回 #代碼」膠囊（`AidNavigation._pillBack` 在 `jumpOriginBelow()` 時走系統返回同一條路），先立刻顯示原文活層，送出的返回由 `aid_jump.backToJumpOrigin` 接走改跑 `aidNavigation.back(onEnd, { revealed: true })`（`s<board>`、`#<原文>`、`⏎`，不送 `←`），落地後真文章接手活層**當下**的閱讀位置（`StackArticleLayer.alignReal`；讀者在等待中捲過就是捲到的地方），不再套用跳文前記下的 `'aid-back'` 位置（`Handoff` 對 ARTICLE 目標在 `aidNavigation.active` 期間不把途中的列表當成答案）；返回堆疊沒有原文 AID 時不疊活層。站內信與精華區照舊拒絕 `#` 與貼上，「更多」沒有這一項。**其餘所有 PTT 指令鍵一律拒絕**：不送、不鏡像，顯示「好讀模式目前不支援這個按鍵（關閉好讀模式可使用 PTT 原生操作）」——含 `; : o \ , . < > E T v c`、數字、Escape／Delete／Insert，以及其他 Ctrl+字母與 Alt+字母（Alt＝PTT 的 Ctrl；例：Ctrl+R 回水球、Ctrl+U、Ctrl+Z）。瀏覽器剪貼簿快捷鍵（Ctrl+C/A/V、Shift+Insert）、Meta 快捷鍵、非字母 Alt 快捷鍵與不送 PTT 任何東西的鍵（CapsLock、F 鍵）不管。決策純函式 `easy_reading.articleLeftoverKey(e)` → `'native'`｜`'post-info'`（`Q`，#261）｜`'movie'`（`p`／`P`，#300）｜`'refuse'`｜`null`，`ARTICLE_NATIVE_KEYS = 'hH?yYrR'`。訊息用 error 等級顯示，所以關掉一般狀態提示也看得到。functionMode 已開（原生 prompt 已鏡像，例如回應中）後，所有鍵、貼上、文字照舊直通 PTT。好讀自己的內部操作（長推文、AID 跳文、深層連結、文章搜尋捷徑、隱藏文章路徑、登出、播放動畫）照舊用原生鏡像驅動 PTT，但鏡像不上畫面（#209）：操作開始前 `ArticleHold.run(source)` 記下它，`term_view._navigationHeld` 保留每一個會畫原生格線的幀（含途中的列表），App Bar 維持這篇、鎖住；成功回到文章時落在閱讀位置（`done`），失敗就把文章 hold 住、附原因，下拉重新整理重試（`fail`，同 #193）。結束後好讀仍停在鏡像超過 `LANDING_MS` 也 hold（「PTT 停在無法以好讀呈現的畫面」）。AID 跳文、重新整理、斷線續讀從文章出發而失敗時，訊息改成「…，下拉重新整理以重試。」而不是「（已停在原生畫面）」。回應 `y` `Y` `r` `R` 由回文頁送出，同樣用原生鏡像驅動 PTT、文章不動（#208）。下面幾條「進入」描述的是這些仍有效的路徑；舊文字說「任何單字元鍵」進入的部分以本段為準。守護 `tests/unit/easy_reading_leftover_key.test.js`、`easy_reading_logic.test.js`、`tests/unit/aid_jump.test.js`、`aid_jump_modal.test.jsx`、`article_hold.test.js`、`tests/e2e/offline/er_function_mode.offline.spec.js`、`article_aid_jump.offline.spec.js`、`mobile_article_aid_jump.offline.spec.js`。

對應 `EasyReading._functionMode`(=`buf.easyReadingFunctionMode`)。**原則：底部互動不 hardcode、不逐選單 parse——原生畫什麼好讀就鏡像什麼**（與列表好讀的 functionMode 同概念，文章版獨立、更單純）。

- **為何需要**：文章內按 `r` 回應／`X`/`%` 推文／`y` 收暫存檔，PTT 在 row22/row23 畫出選單（pageState 仍 3），但好讀仍渲染累積長頁＋footer，**蓋住選單**。逐選單偵測（看游標列、parse 提示字）會因「畫選單文字」與「移游標」落在不同 notify 視窗而漏接，所以一律走鏡像。
- **進入（鍵驅動）**：`_onKeyDownProcessUI` default 分支，（#160 前）凡**單字元鍵**(`e.key.length===1`)且非 leave-post 鍵→`_enterFunctionMode`：清 `sendCommandAfterUpdate`、存 `mainDisplay.scrollTop`、設 `_functionMode=true`、全列 dirty+`notify()` 立即重繪。**不** preventDefault（鍵照送 PTT）。僅 leave-post 鍵(`abf=+-[]ABF`)走 `leaveCurrentPost` 不進。
  - **搜尋交給瀏覽器（好讀的一部分，沒有自己的開關）**：下一條的唯一例外。原生 `/` 在好讀下結構性不可用（`mf_search` 從 PTT 端目前頁起找，而指標在文末；找不到還跳末頁，協定 §13 P9），網頁又沒有 API 開瀏覽器尋找列 ⇒ **Ctrl+F**（真 Ctrl，不含 Alt remap）回 `'browser'`：`term_view.onKeyDown` 就此 return，不 preventDefault、不落到 `_keyboard`（^F 會移 pmore 指標）；**`/`** 吞掉並 `flashListHint` 提示 Ctrl+F／⌘F（`platform.findShortcutLabel`）。翻頁替代鍵：空白／PgDn／Alt+F。只在好讀文章非 functionMode 生效（prompt 內 Ctrl+F 是編輯鍵）。鍵盤行為不分平台（Mac 的 Ctrl+F 也讓位）。決策純函式 `easy_reading.easyReadingFindKeyAction`，守護 `tests/unit/easy_reading_browser_find.test.js`。要用 PTT 原生的 `/` 就關好讀。
  - **pmore 功能鍵（#160 修正）**：原本一律走 functionMode 鏡像原生選單；現在只有 `h`／`H`／`?`（說明）與 `y`／`Y`／`r`／`R`（回應）保留，`o` 選項／`;` 指定頁／`,.<>` 左右捲等好讀沒有呈現的鍵改為拒絕（見上方範圍段），且**不要再加 swallow list**——新增好讀入口時改 `articleLeftoverKey` 的分類即可。`Tab`(`stop=true`)與 ctrl `"@^_?"` 例外（Tab 放行涉 browser focus、不可同時 preventDefault+送鍵）。
  - **進入（貼上驅動；#160 前）**：現在 functionMode 未開時貼上改為拒絕（「好讀模式目前不支援在文章貼上文字」，`EasyReading.refuseText(text, what)`），下述僅適用於 functionMode 已開以外的內部呼叫。原行為：貼上不是按鍵 ⇒ 上面那條 `e.key.length===1` 規則抓不到，PTT 因應 `#`／`/`／`;` 等貼上內容畫的 prompt 會被好讀長頁蓋住（使用者看不到反應）。故 `App.onPasteDone` 在送出前補一次 `easyReading._enterFunctionMode()`（該函式自帶 `_functionMode` 早退，重複呼叫無害）。列表好讀的同源缺口見 `docs/easy-reading-list.md` 不變量 12b。
  - **進入（文字輸入驅動＝IME；#160 前）**：現在 `noteTextInput(text, isPasting)` 回 true 代表文字被拒絕（「好讀模式目前不支援在文章輸入文字」），`term_view.onTextInput` 就不送；單一可列印 ASCII 字元不算文字、算按鍵（軟鍵盤與輸入法英數狀態都把按鍵當文字送）：`term_view.onTextInput` 在好讀頁擁有按鍵時（列表緩衝，或文章好讀且非 functionMode）改走 `sendKeyAsUser` → `onKeyDown`，與實體鍵同一套判定（`term_view.isTypedKey`）。原行為：中文 IME 開著時 keydown 的 `e.key` 是 `'Process'`（keyCode 229）⇒ 上面那條規則抓不到；字元改由 input 事件送出（`term_view.onInput` → `onTextInput` → `_convSend`）⇒ PTT 開了推文 prompt、好讀長頁卻原封不動（看不到輸入框、打字卻有效）。故 `term_view.onTextInput` 這條共用漏斗開頭一律呼叫 `easyReading.noteTextInput()`（gate：`_enabled && startedEasyReading`），keydown／IME／貼上三個入口對 functionMode 行為一致。守護 `tests/unit/easy_reading_text_input.test.js`＋`tests/unit/term_view_text_input.test.js`＋`tests/e2e/offline/pref_close_in_prompt.offline.spec.js`。列表好讀同一個漏斗有 `ListSession.noteTextInput`（`docs/easy-reading-list.md` 不變量 12d）：兩個並存，列表那條回 true 就代表它接手了，不可以再 `_convSend`。
  - **進入（滑鼠點功能鍵驅動；#160 修正）**：現在只有說明與回應按鈕走原生路徑，`←` 離開與推文鍵（長推文 sheet）照舊，其餘按鈕拒絕並顯示按鍵訊息（`functionKeyClickPlan` 回 `{ refuse: true, send: false }`，並多一個 `nativeMirror` 輸入）。原行為：畫面底部的 `(y)回應`／`(X)推文`／`(h)說明` 是可點按鈕（pref `mouseFunctionKeys`，見 `docs/mouse.md`「功能鍵按鈕」），點擊不是按鍵、也不是文字輸入 ⇒ 上面三條規則全部抓不到。故送鍵漏斗 `App.onFunctionKey` 在`view._send` **之前**呼叫 `easyReading._enterFunctionMode()`，由純函式 `function_key_plan.functionKeyClickPlan({bytes, mode})` 決策。**`\x1b[D`（`[←]離開`／`[q]`）例外**：走 `stopEasyReading()`，與鍵盤 ArrowLeft 同一條路（`_onKeyDownProcessUI` 的 `case 'ArrowLeft'`），否則離開文章時會先閃一下原生 24 列。守護 `tests/unit/function_key_click_plan.test.js`＋`tests/e2e/offline/function_keys.offline.spec.js`。
- **鍵流**：`term_view.onKeyDown` gate 加 `&& !buf.easyReadingFunctionMode` → functionMode 期間全鍵直通原生（含 Enter，在原生 prompt/編輯器操作）。
- **渲染**：`term_view.redraw` **最高優先**分支 `useEasyReadingMode && easyReadingFunctionMode` → `hideEasyReadingOverlaysKeepPage()`(藏 overlay＋清 `#mainContainer` 的 `paddingBottom`、**不清 pageLines**)＋`mainDisplay.scrollTop=0`＋`_gridRender=true`＋`_renderScreenLines(buf.lines)` 整頁原生 24 列 LIVE。**關鍵：不可用 `hideEasyReadingOverlays`**（它清 `pageLines=[]`，退出需重抓整篇、PTT 已在文末 End no-op → 不可行）。
- **不變量：原生鏡像期間畫面必須不可捲**（`.main` 的 `scrollHeight <= clientHeight`）：`accumulatePageLines` 每頁都在 `#mainContainer` 留 `paddingBottom: calc(1em + 10px)`（替 footer overlay 讓位；footer 疊在格線最後一列，下面還有 `.main` 多出的 10px），原生鏡像沒有 overlay，留著它就還有 `chh` px 可捲；`App.mouse_scroll` 在 `pageState==3` 時**直接 return 不 preventDefault** ⇒ 滾輪會把輸入列捲上去。故 `hideEasyReadingOverlaysKeepPage` 也要清 padding；回好讀時 `accumulatePageLines` 會設回去，且排在 `_evalFunctionModeExit('resume')` 還原 `_savedScrollTop` 之前。守護：`tests/e2e/offline/cursor_shape.offline.spec.js`。
  - **`view._gridRender` 語意**：這一幀的 `.main` 裝的是不是固定格線的一整螢幕（原生／functionMode 鏡像／列表好讀視窗）。好讀累積長頁為 `false`，此時 `buf.cur_y` 指不到任何一列 ⇒ `_applyCursorVisibility` **整個隱藏閃爍游標**（第三個 OR 來源）。旗標只由真的重畫畫面的 redraw 分支設定。
  - **已知洞（未修）**：`App.setBBSCmd` 的好讀分支只看 `useEasyReadingMode && startedEasyReading`、**沒有排除 functionMode**，所以理論上滾輪會去捲一個原生鏡像畫面。現行路徑走不到它（`mouse_scroll` 在 `pageState==3` 就早退），且改成在 functionMode 送 `[5~`/`[6~` 會讓 page 鍵進到 `getdata` 提示，屬行為改動，故留著。
- **退出（內容判定，settle 驅動）**：`_onChanged` functionMode 時早退（不跑翻頁機）；`_onScreenSettled` functionMode 時走 `_evalFunctionModeExit`→純函式 `functionModeExitDecision({pageState,isStatusRow,curY,lastRowNum})`（`easy_reading.js` 頂部 export，unit 守護）：
  - `resume`：`pageState==3 && isStatusRow && curY==lastRowNum`（回乾淨文章頁）→ `_functionMode=false`、`prevPageState=3`+dirty+`notify()`（`accumulatePageLines` 接續分支、`findPageOverlap` 對同畫面去重成 no-op append → 長頁無痕恢復）、還原 `scrollTop`。
  - `leave`：`pageState==1||2`（settle 進選單/列表，使用者離篇）→ `_functionMode=false`、`startedEasyReading=false`、`leaveCurrentPost()`、重繪原生列表；下一篇由既有 settle 重啟。
  - `stay`：其餘（選單/編輯器/pass 5/6/0/transient）→ 續鏡像。
  - **`resume` ＋剛看過 pmore 設定頁 ⇒ 改走 `reenterFromTop()`（整篇重讀），不走上面的續接**。`\` 快速設定／`o` 完整設定改的是 `bpref`（rawmode 色彩顯示方式、`w` 斷行、`l` 分隔線、`t` 傳統狀態列），**整篇文章的呈現與行數全變**，而累積模型與 rawmode 正交：離開設定頁時 pmore 只重畫「目前這一頁」，「預設格式化 ↔ 純文字」的行號又完全相同（實錄：切換前後都是 `第 33~55 行`）⇒ `resolvePageOverlap` 算出 `kStatus == maxK` ⇒ `begin === newRows.length` ⇒ **一列都不 append**⇒ `pageLines` 仍是舊 rawmode 的舊 chars ⇒ 使用者看到的是「必須重進文章才生效」。切「原始ANSI控制碼」更糟：離開後停在 66%，翻頁狀態機把新格式的推文接在舊格式的長頁尾巴後面（同一批推文出現兩次、格式還不同），`findPageOverlap` 的內容比對救不了（兩種模式的列文字根本不同）。
    - 判準**判畫面不判按鍵**（改 rawmode 的入口有 `\`、`|`、`1`/`2`/`3` 三組，按鍵層看不全）：`_onScreenSettled` 開頭一律 `_notePmorePrefScreen()` 掃**整個畫面**（`pmore_pref.js#pmorePrefScreenSeen`＝三件齊備：col 0 的 ` piaip's more: … 設定選項／快速設定` 標題列、它下面 col 0 的 ` \ 色彩顯示方式:` 選項列、底列 vmsg 橫幅；說明頁標題是「瀏覽程式使用說明」⇒ 自然排除；文章內文引用設定頁的字時底列是狀態列 ⇒ 不命中，否則一回好讀就被 Home 送回開頭），命中且在 functionMode 就立 `_pmorePrefSeen`。**不綁死列號**：快速設定頁在 row 21、完整設定頁在 row 15，`t_lines` 一變就位移（`docs/pttbbs-screen-protocol.md` §14.1 Q7）。**也不要改用「比對切換前後的總行數／百分比」**——`預設 ↔ 純文字` 行數相同，抓不到，正是最常用的那條路。
    - `_pmorePrefSeen` 的清除點：`_evalFunctionModeExit` 的兩個分支＋`_resetPagingState`（涵蓋 `leaveCurrentPost`／`exitEasyReading`／`enterEasyReading`／文章邊界）。少一個 ⇒ 按過一次 `\` 之後，之後**每個** prompt（推文／回應／搜尋…）退出時都會誤觸整篇重讀。
    - 同一條路順手把選中的 rawmode 記進 `_rawMode`（`parseRawModeFromPrefRow`，選中項的數字後面緊接 `*`），給「開燈」按鈕的標籤用；好讀關著時也照掃（原生模式的按鈕也要跟得上）。**沒有逃生門**（不做「只有行數改變才重讀」的最佳化，理由同上）。守護 `tests/unit/easy_reading_pmore_pref.test.js`＋`pmore_pref_screen.test.js`。
- **enter/exit/leaveCurrentPost** 皆重置 `_functionMode=false`+`_savedScrollTop=null`。
- **但「關設定頁」不准重置（否則整頁全黑）**：`PrefModal` 的 X／點空白／Esc 全走 `onPrefSaveImpl` → `App.switchToEasyReadingMode(view.useEasyReadingMode)`，它原本無條件 `leaveCurrentPost()`（含清 `_functionMode`）＋清 `pageLines`。使用者若正停在 prompt 上（`X` 推文／`r` 回應／編輯器）：`_functionMode` 被清 ⇒ `^L` 的整頁重繪落進好讀文章分支 ⇒ 但 prompt 幀的游標不在 `(rows-1, cols-1)` ⇒ `accumulatePageLines` 的 P6 complete gate 不成立 ⇒ `decideAccumulateBranch` 回 `skip` ⇒ `pageLines` 維持 `[]` ⇒ **渲染 0 列＝整頁全黑**；之後每一幀游標都在 prompt 上，`complete` 永遠不成立 ⇒ 只能離開文章再進（100% 複現）。修法：決策抽成純函式 `switchModePlan({doSwitch,functionMode,pageState})`（`easy_reading.js` 頂部 export），functionMode 時**只送 `^L`**——不 `leaveCurrentPost`、不清 `pageLines`、不送 `\x1b[D\x1b[C`（那在 vgets 裡是左右移輸入游標，錄檔實測回 BEL）。`^L` 一律安全：pttbbs `system_key_hook`（`mbbsd/io.c`）把 `Ctrl('L')` 攔成 `redrawwin()+refresh()` 並回 `KEY_INCOMPLETE`，prompt 底下也只是重繪。守護 `tests/unit/switch_mode_plan.test.js`＋offline e2e。
- **第二道防線（防黑守門）**：`term_view.redraw` 的好讀文章分支在 `accumulatePageLines()` 後若 `buf.pageLines` 仍為空，改鏡像原生 24 列（與 functionMode 分支同構），**不把空陣列交給 renderer**。任何路徑造成「累積為空卻還在好讀分支」都不會再全黑。
- **不要重新加回「逐選單 overlay」（舊 reply/push overlay 路徑已整條刪除）**：`_onKeyDownProcessUI` 對原生路徑的鍵（#160 前是任何單字元鍵）先 `_enterFunctionMode()`，`_onChanged` 在 functionMode 下第一行就 return、`redraw` 又把 functionMode 分支排在最前面 ⇒ 那種 overlay 永不觸發。推文輸入列的判讀一律走 `push_screen.classifyPushScreen`。

**已到底時原生 End 是 no-op → 必附 `^L`**：好讀已自動翻頁到**底**時，實際游標在最後頁，再送原生 End(`\x1b[4~`) PTT **不回應不重繪** → 必須另送 `^L`(`\x0c`, Ctrl-L)強制全頁重繪。`switchToEasyReadingMode()`(無參數)已內含 `^L`(`pttchrome.jsx`)。

## 送鍵閘門：延後，不是丟棄（CONFIRMED unit）

好讀狀態機自己送的鍵**繞過 CommandQueue**，所以線上有序列化交易時一個 byte 都不准送（`_wireBusy()` = `aidNavigation.active || commandQueue.inFlightKind || longPush.busy`；理由與兩個實測症狀見 `easy_reading._send` 註解與 `docs/deep-link.md`）。**但「不准送」必須是延後，不能是丟棄**——

- **為何丟棄一定出事**：文章落地的那一個 settle 上，執行順序是 `pageStateSettled`→好讀開機並送第一個 PageDown →`screenSettled`→好讀（同頁 sig ⇒ wait）→**最後**才是 `list_session`→`queue.onSettle`→`open-enter` 完成。這個順序是 `pttchrome.jsx` 的「ORDER MATTERS」刻意保證的（`ensureEnabledOnArticle` 要 `_enabled` 已定案），所以**好讀的第一個 PageDown 必然撞上仍在飛的 `open-enter`／`aid-open`**。丟棄（並先寫好 in-flight 狀態）會留下一筆假 in-flight ⇒ 整篇停在第一頁，等一個從沒問過的回應。
- **機制**：`_maybeSendPageDown` **開頭**就 `_wireBusy()` 早退（決策連跑都不跑），把 bytes 存進 `_deferredPageDownKeys` 並回傳 `'blocked'`；交易狀態**完全不動**。線路真的空了由 `CommandQueue.onIdle`（opt-in，`pttchrome.jsx` 接到 `easyReading.onWireIdle`）叫醒補送。
- **`onIdle` 必須在 `_maybeSendNext()` 之後判定**：`open-jump` 的 `onDone` 會接著 enqueue `open-enter`，那時線路根本沒空過；早一步通知等於補送到下一個指令頭上。`flush()` 只在原本非 idle 時才通知。
- **補送是自我保持、不是重試迴圈**：`onWireIdle` 時若仍 busy，`_maybeSendPageDown` 會把 bytes 原封存回 deferred，等下一次通知。沒有 timer。
- **per-article**：`_deferredPageDownKeys` 由 `_resetPagingState` 清（與 `_pendingScrollRestore`／`_pendingEnableOnArticle` 同規）——跨文章帶過去就是憑空多送一次 PageDown（P4）。
- **延後只到離開這篇為止**：讀者的返回鍵（鍵盤、Android 返回、滑動、點擊）送出後、PTT 還沒交出下一個畫面前，好讀替這篇文章要送的鍵（下一頁、gap 自癒、反向讀取、改行數後的重開）一律**丟掉**，不延後——PTT 會把它用在離開後的那個畫面上：列表會捲走一頁，「按任意鍵」的訊息會被按掉而看不到。規則只在兩個出口判斷（`_send` 與 `_maybeSendPageDown` 開頭的 `leavingArticle`），依據是線上真的送出了返回（`backPause.awaitingAnswer`），不是每個呼叫端各自檢查。讀者自己按的鍵走 `_sendReaderKey`，不受此限。App 自己的跳轉（代碼、作者／標題搜尋）由 `_wireBusy()` 與文章邊界的 `_resetPagingState` 涵蓋。守護 `mobile_leave_no_leftover_key.offline.spec.js`＋`easy_reading_send_gate.test.js`。
- **閘門的每一個來源都必須有配對的喚醒事件**。`_wireBusy()` 現在是 `aidNavigation.active || commandQueue.inFlightKind || longPush.busy`，而 **`longPush.busy` 是唯一一個 queue 管不到的**：`armed`（探完路、使用者在輸入框打字）與冷卻倒數（最長 240 秒）期間 queue 空著、`onIdle` 早就發過了，`busy` 要等到關框（`disarm`）才翻 false。所以它得自己通知——`long_push_session._releaseWire()` → `onWireIdle({ force: true })`；否則按 X 叫出長推文再取消，文章永遠停在當前頁（沒送鍵就沒有新幀，不會再評估第二次）。
- **`force` 的語意**：連 `_deferredPageDownKeys` 都不需要（取消長推文會退出文章再 ⏎ 重開，那個文章邊界的 `_resetPagingState` 已經把它清掉了），直接拿 `\x1b[6~` 重新跑一次決策。安全性完全靠 `nextPageDownDecision`：`functionMode`／非完整幀／非狀態列 → `none`，`pagePercent>=100` → `done`，同頁還在等 → `wait`，所以多叫幾次不可能違反 P4。**未來若再加一個 `_wireBusy` 來源，一併問自己「它放手時誰來通知」**；**以及：`_send` 下游若有人吞掉 byte，交易狀態一格都不可以先寫**（見下一條）。
- **閘門不只在 `_wireBusy`：機器 byte 不可走使用者出口**。
  - **機器 byte 一律走 `App.sendMachineBytes`**（`conn.send`，不經使用者按鍵守門；出口清單見 `vtkbd_send_state.js` 檔頭）。走 `term_view._send` 會被 `list_session.decideUserBytes` 當成使用者按鍵：`queue.onSettle` → `onWireIdle` 同步跑在 `list_session._dispatch`（`handoff-article`）**之前**，送鍵當下 owner 仍是 `article-list`、state 仍是 `opening` ⇒ 判 `SWALLOW` ⇒ 零 byte 上線。
  - **stamp-after-send**：`_send` 回傳「byte 有沒有真的上線」，`_maybeSendPageDown` 只在送出成功後才記下「在等這一頁」（`_ask`）；失敗就與 `_wireBusy()` 早退逐項相同。同型：`_healAtLine`（失敗回滾 `easyReadingHealInFlight` 與 `_healGotoCount`）、`_healFromTop`（**先送再拆**）、`reenterFromTop`。這是結構性解：下一次有人在線路出口加東西，最壞只是等下一次 idle 補送。被下游吞掉在捕捉裡記 `action:'sendFailed'`。
  - **已知邊界（刻意的取捨）**：待補送的鍵只由 `CommandQueue.onIdle`／`longPush._releaseWire({force})`／後續任何一幀喚醒。若未來有閘門拒收 byte**又**不產生新幀也不發 idle，翻頁會一直等。現行唯一的拒收來源是「沒連線」。
  - **不要改成「把 `onIdle` 延到 microtask 讓 `_dispatch` 先跑」**：那只讓症狀消失、機器 byte 仍留在使用者出口，還多一條隱性順序耦合疊在 `pttchrome.jsx` 的 ORDER MATTERS 上。
  - 守護：`tests/unit/easy_reading_send_gate.test.js`（「兩條出口」＋「送不出去就等同 blocked」兩個 describe，harness 直接呼真的 `decideUserBytes`）、`tests/unit/user_key_send_wiring.test.js`（靜態接線）。**offline e2e 覆蓋不到這條**，理由見 `docs/offline-replay-testing.md`。
- **gap 自癒同理但更嚴**：`_healGap` 開頭 `_wireBusy()` 直接 return 且**刻意不清 `easyReadingGapDetected`**（下次 settle 重試）。`_healFromTop` 會先清 `pageLines` 才送 Home，被 `_send` 吞掉就只剩空白畫面，沒有東西會再要一次。
- 守護：`tests/unit/easy_reading_send_gate.test.js`（fake timers 斷言「零時間前進即送出」＋不留假 in-flight）、`tests/unit/command_queue.test.js`（`onIdle` 的真空判定）。

## AID（#文章代碼）一鍵跳文（CONFIRMED unit）

好讀讀文中偵測 `#XXXXXXXX`（固定 8 碼 `[0-9A-Za-z_-]`，pttbbs `aidu2aidc` base64 變體；可帶 `(Board)`/`@Board` 後綴，無後綴 fallback `term_view._articleBoard`，來源同列 header `看板 X`，`comment_parse.parseArticleBoard`）→ `.aidLink` 連結。**排除已被 `TermBuf.uriRegEx` 標成 URL 的格子**（`term_url_flag.js#rangeInTermUrl`）：網址 fragment 與 AIDc 同形（`https://…/#Browsers/1gU3wwNZ`），認走會把整條網址的 `<a>` 從中切斷，見 `docs/enhanced-addon.md` 踩坑 A。鏈路：`aid_parse.detectAids`（TermChar columns，同 mention_parse DBCS 規則）→ `screen_annotations.computeAnnotations`（僅 `easyReading && enhance.onAidClick`）→ `src/render/link_segment.js`（同 mention 邊界機制）→ `view.onAidClick`（pttchrome 掛）→ `aid_navigation.AidNavigation.start(aid, board)`。

導航 = 共用 `commandQueue` 的序列（每步 expect 內容判定、fullRepaint、失敗可見降級）。**前導段（僅當 pager footer 判不出 `currstat == READING`）**：`string_util.parsePagerFooterContext` 讀末列，含「回應」才敢直接送 `s`/`#`（`more.c:102-112` 把兩鍵綁死 READING；站內信 RMAIL 會**逐鍵當快捷鍵吃掉**板名）。判不出時一律降級：`\x1b[D` 一次一鍵退到 `【主功能表】`（上限 `MAX_ESCAPE_STEPS=6`，每步用整螢幕簽章確認真的退了一層），再走 `s`——只有 `menu.c:498` 的 MMENU/TMENU/XMENU 的 `s` 才真的進板（`board.c:1902` 的 s 只是搜尋看板移游標）；這條路徑會經 `Read()` → 進板畫面＋pressanykey，由 `_enqueueEnterBoardDismiss`（上限 3）化解。主序列：`s<board>\r`(expect clean-list+boardName 不分大小寫) → `#<aid>\r`(expect boardName+cursorRowNum+curY 在 entry 區——**不可要求 kind==clean-list**：# 跳文落地 footer 列空白（\f probe 後仍空）→ classify 判 transient，live 驗證 2026-07-10；找不到→vmsg 游標停底列→cursorRowNum null→probe→miss) → `\r`(expect article|statusRow)。前置：`easyReading._enterFunctionMode()`（原生 LIVE 鏡像；離篇/進新文由既有 settle 邏輯收斂）＋ `listSession.beginExternalNavigation()`（強制 functionMode+nativeHold+flush，reducer 對中途 clean-list settle 一律 stay，最後 article settle 走 handoff）。**順序不變量：先 beginExternalNavigation（含 flush）再 enqueue**。導航中 `aidNavigation.active` 於 `term_view.onKeyDown`／`App.mouse_click`／`onMouse_click`／`mouse_scroll` 入口吞輸入（有 banner）。同板也不省略 `s` 切板（單一路徑）。unit：`tests/unit/aid_parse.test.js`、`aid_navigation.test.js`、`row_render.test.js`（aidLink render）。

### 返回原文（`nav_history.js`，CONFIRMED unit＋offline e2e）

In the mobile page stack, system Back, a right swipe and the return button
reveal the same source live layer for a verified article-code jump, on either
board. Each further Back reveals the next page in the stack. See
[Article-code jumps](article-swipe-drawer-spec.md#article-code-jumps).

PTT 端**沒有**跳轉來源的概念（`read.c#select_by_aid` 只在 currboard 內搜尋，跨板就是真的換板），所以返回＝**用離開前擷取的錨點再導航一次**（同 BePTT 的「每個位置存一段按鍵序列、返回時重放」，差別是這裡每步都有 expect 而非盲送）。正向與返回共用同一組 enqueue 函式，只有中段那一步不同（`_enqueueMiddle`）。

**正向跳轉的第 0 步 `Q`（`_enqueueOriginAid`）**：離開前先叫出文章資訊框，讀出**本篇自己的 AID**（協定 §8.2）當返回錨點，讓 aid 級在所有情境都拿得到。
沒有它時 `/` 搜尋過的清單一定回不去：MODE_SELECT 序號空間獨立（`read.c:661-665`），序號對不上主清單。
**搜尋結果裡跳文**：pager 的 `s<board>` 不離開 MODE_SELECT（協定 §8.1），落地是目標板的子列表（可能空）、`#` 被拒 ⇒ `landedOnBoardList` 認子列表，`_enqueueMiddle` 對 `#`／跳號先 `_enqueueLeaveSubList`（← 只離開搜尋）。代價：身後的列表變完整列表。
best-effort：逾時／miss／框裡沒 AID 一律降級續跳（錨點退回原本級別），**只有 flush 才 `_fail`**。`fullRepaint` 必須是 false、關框鍵必須是**空白鍵**（`\f` 不是「鍵」，關不掉 pressanykey）——理由見協定 §6 末條與 §8.2。

錨點兩級（`nav_history.chooseAnchor`，純函式；aid 級另由 `upgradePendingOriginAid` 升級而來）：

| 級 | 來源 | 中段動作 | 備註 |
|---|---|---|---|
| aid | 第 0 步問到的本篇 AID（畫面上的「※ 文章網址」免費換算，否則 `Q`）；或 `history.landed()`（本篇自己就是上次跳來的） | `#<aid>\r` | **唯一會自動開文的一級**：不受刪文位移／MODE_SELECT 重新編號影響（置底文也搜得到，見 `aid_navigation#aidSearchLanded`） |
| board | `view._articleBoard` | 無：落地列表就停手 | 靠 `getkeep` per-board 游標記憶；**同板跳轉時作廢**（正向 `#aid` 已覆寫該板 keep）——但第 0 步問到 AID 時同板也有返回鈕了 |

**刻意沒有「文章序號」級**：序號會因刪文位移、`/` 搜尋清單又是獨立編號空間，序號錨點等於猜，實測會把人送到別篇。問不到 AID 就停在列表、把最後一個按鍵還給使用者。

- **順序不變量**：錨點必須在 `_begin()`（`easyReading._enterFunctionMode()` + `listSession.beginExternalNavigation()`）**之前**擷取——後者會清 `_boardName`/`_serverNum`/`_openedNum`。捲動行索引同理，且要另外掛在 run 上（`run.originLineIndex`）：`chooseAnchor` 回 null 時沒有錨點可以承接它，升級成 aid 級時才補得回去。
- **兩段式 commit**：`beginJump`/`beginBack` 只暫存，`_enqueueOpen.onDone`（文章真的開了）才 `commitJump`/`commitBack`。任一步失敗 → `abort()` **整個清空**，不 pop 不 push 不重試。
- `listSession.currentAnchor()`（`_openedNum`，列表好讀自己序列化開文時設的序號）現在只當「這篇是列表好讀開的、確實是 READING」的證據（`run.listOpened`，長文 footer 擠掉「回應」時仍可走文章內 `s` 快路徑），不當返回錨點。
- **生命週期（三個純通知 hook，都不得改動對方狀態）**：`list_session._onScreenSettled`（**排在 `queue.onSettle` 之前**，clean-list/menu → `invalidate()`）、`easy_reading.leaveCurrentPost`（文章→文章鍵）、`App.onClose`（斷線 → `reset()`）。
  - **我方落地會自己產生一次 `leaveCurrentPost`**（functionMode 退出走 'leave' 分支，且發生在 `onDone` 清掉 `active` 之後）→ `_ownedLeave` one-shot 吞掉它，否則每次跳完都會把剛 push 的那層抹掉。
- **UI**：返回鈕（`term_view.showBackButton`／`hideBackButton` 只寫狀態 `view.aidBack`，`(active, stack)` 的投影；畫面是 React `components/AidBackButton` 訂閱 `view.onAidBackChange`，桌機手機同一顆，上緣置中、手機在 App Bar 下方——**不可放底部**：桌機疊在 PTT 狀態列上、手機被底部工具列蓋掉。PTT 不在畫面上這篇時（留著的文章、剛返回露出的文章），看的是它下面那一頁的返回路線（`_originBelow`），與 `active`、歷史堆疊無關；畫面的 App Bar／工具列一變就重問一次（`notePageShown`，[#587](https://github.com/NoReasonKen/PttChrome/issues/587)）。桌機的文章被保留（`article_hold`）時，底下的列表不算離開文章）＋快捷鍵 pref `aidNavBackKey`（預設 F9；F 鍵在 `term_keyboard.KeyMap` 沒有對應、送不到 PTT）。
- **捲動還原**：錨點存的是**行索引**（srow＋列內比例，由 `term_view.currentLineIndex` 量節點；取自閱讀紀錄 `reading_record`，見 `docs/reading-record.md`），不是像素也不是 `_savedScrollTop`（那是 functionMode 單次進出的暫存，跨文章活不下來）。返回開文後交給 `easy_reading.requestScrollRestore`，由 `_onViewUpdated` 每次併頁時用 `nextScrollRestoreStep` 判斷高度夠不夠（好讀是逐頁累積，位置一開始不可達）；`reachedPageEnd` 仍不夠高就夾到底，使用者一按鍵立刻取消。請求到達時文章若已累積完（單頁短文在手機換行後仍可捲動，之後不會再有併頁）就當場推進一次，否則請求會永遠掛著。

## 切換：三個對稱入口（CONFIRMED 純邏輯/手動驗）

好讀的進/退/離篇收斂到三個語意明確的入口（`easy_reading.js`），新路徑只呼叫入口、不各自設旗標：
- **`enterEasyReading()`**：唯一開好讀點，由 `_onPageStateSettled` 在 settled 2→3 邊緣驅動。`_enabled=true` + `prevPageState=0`/`pageLines=[]`（強制 `populateEasyReadingPage` 新文章 clearRows 分支）+ 全列 dirty + `changed=true` + `notify()` 重播一輪 render/viewUpdate（settle 在 'change' 迴圈外觸發，故需自行重播以啟動翻頁）。
- **`leaveCurrentPost()`**：仍在好讀、離開本篇 → 重置 per-post（`ignoreOneUpdate`、`prevPageState=0`、`_resetPagingState()`），**不改 `_enabled`**。鍵/滑鼠多處直接呼叫；`switchToEasyReadingMode`(`pttchrome.jsx`) 內部也呼叫它（**隱藏傳遞鏈**，已加註解標出）。
  - **per-post 狀態不可只靠這三個入口重置**。最常見的換文章路徑一個都不經過它們：`←` 走 `stopEasyReading()`（只設 `sendCommandAfterUpdate='skipOne'`）**不經 `leaveCurrentPost()`**；而好讀已經開著時再進下一篇**也不經 `enterEasyReading()`**（`nextEasyReadingState` 要求 `!enabled`）。凡是「每篇一份」的狀態，重置點必須掛在 settle 的文章邊界（`_onPageStateSettled`），不能掛在按鍵路徑上。
- **`exitEasyReading()`**：唯一關好讀點。`sendCommandAfterUpdate=''` + `_enabled=false` + `_core.switchToEasyReadingMode()`（還原 overlay 列/padding/pageLines+送 `^L`）。React 恆擁有 `#mainContainer`，切原生由 reconcile 把長頁收回 24 列（無 unmount）。

**`reenterFromTop(status)`：在文章中段從原生回到好讀**（functionMode 結束時 `_evalFunctionModeExit` 用）。
- `reenterFromTop()` 先 `enterEasyReading()`（唯一入口）再視情況送 Home 倒回第 1 行，**順序不可調換**：`enterEasyReading` 結尾會重播一次 `notify()`，快路徑會從文章中段送出 PageDown；先把 rewind 立成在途交易才能保持「同時只有一個鍵在途」（P4）。
- **Home 只在 `rowIndexStart > 1` 才送**：pfterm 會 diff 畫面、`fterm_rawmove_opt` 原地不動，已經在第 1 行時送 Home 是**零回應**，交易會永遠等不到 ack。

**`exitEasyReading()` 的收尾（三條，治切原生後的殘留）**，全部必須排在 `_core.switchToEasyReadingMode()` **之後**（它透過 `leaveCurrentPost()` 會把 `ignoreOneUpdate` 重新點起來）：
- `startedEasyReading = false`：唯一清除點原本是 `_applyRowState`，而 `_onChanged` 在 `!_enabled` 時早退 ⇒ 永遠跑不到。`list_session._engageEligible()` 讀它 ⇒ **切原生後回看板列表，列表好讀永遠不 engage**。
- `ignoreOneUpdate = false`：見上面「翻頁交易」段的硬卡死說明。
- `mainDisplay.scrollTop = 0` ＋ `_forceRepaint()`：**不依賴 `^L` 的伺服器往返**。按熱鍵時若還有 PageDown 在途，End／`^L` 的重繪會被 P4 吞掉，DOM 就一直停在數千列的長頁且捲到底 ⇒ 使用者看到「卡在最底部、PgUp 沒反應」。另外 `redraw` 的 native 分支用 `if (useEasyReadingMode)` 守住 overlay/scroll 還原，此時已是 false，沒有別人會重設捲軸。

**所有手動關好讀路徑都必須走 `exitEasyReading()`，勿自行翻 `useEasyReadingMode` 旗標**（會漏掉 `sendCommandAfterUpdate`/pageLines 清理與 overlay 還原）：End、pref 關閉（`_onChanged` 偵測 `!enableEasyReading && _enabled`）、LiveHelper 啟用(`ContextMenu/index.jsx` `onLiveHelperChange`)、e2e `applyPrefs`。LiveHelper 這條只由 UI 驅動，守護在 offline e2e「LiveHelper 启用 → 关好读单一出口」。
- `switchToEasyReadingMode(doSwitch)`：無參/falsy→還原 DOM+`^L`；truthy→進好讀。好讀開但畫面是列表/選單(pageState≠3)時，`redraw` 走 `hideEasyReadingOverlays()`（只還原 overlay 列+清 pageLines）後以 `_renderScreenLines(buf.lines)` 畫單頁（同原生路徑）。

## 鍵流（CONFIRMED）

- `term_view.onKeyDown`：`if useEasyReadingMode && startedEasyReading && !easyReadingFunctionMode` → `easyReading._onKeyDown`→`_onKeyDownProcessUI`。切原生後 useEasyReadingMode=false ⇒ 走原生 `_keyboard.onKeyDown`，左鍵`\x1b[D`原生離開文章。
- 原生鍵序：`term_keyboard.js` KeyMap，End=`\x1b[4~`、Left=`\x1b[D`、PageDown=`\x1b[6~`。

## e2e 測試要點（offline：`easy-reading.offline`／`er_function_mode.offline`；live 只剩 `core.spec.js` 的好讀不跑版＋開圖）

- **好讀預設 true**：要測「原生」的 spec 反過來得自己關（live 走 `helpers/ptt.js#applyPrefs`，offline 走全新 context 的 localStorage），否則吃到的是好讀。
- app 未掛全域：`main.jsx` 僅 `DEVELOPER_MODE`(dev build 有)下 `window.__app=app` 供測試讀 `view.useEasyReadingMode`/`buf.pageState`。
- 判好讀 vs 原生：好讀 `mainContainer` 累積 >24 列且 `#easyReadingLastRow` display:block；原生 24 列、lastRow display:none、畫面含原生狀態列「瀏覽 第 N 頁…」。原生狀態列**不論 100% 或非 100% 都含「(h)說明」**（差別只在頁數指示器顏色，到底時反白）。**勿**用「mainContainer 是否含瀏覽第」分原生/好讀 footer：footer overlay 現已**即時鏡像真實狀態列**（含「瀏覽 第…(h)說明」，見 render 段「footer 鏡像」），但它是 `BBSWin` 下獨立 div、非 `#mainContainer`，故 `mc.innerText` 不含它——仍以 `useEasyReadingMode`/`mcChildren`/`lastRowDisplay` 區分。
- 取消 PTT 搜尋提示用**空 Enter**，勿用 Escape（pmore 把 `\x1b` 當逃逸序列開頭，導覽錯亂）。好讀文章裡 `/` 預設不送 PTT（見 functionMode 節「搜尋交給瀏覽器」），要測原生搜尋就關好讀。

- 驗證序列：好讀啟動(useEasyReadingMode=true,~41列)→End(false,≤24列,lastRow none,「瀏覽 第 N 頁」+「100%」)→`/`(搜尋提示)→左鍵(pageState 2)→進下篇(true)。
