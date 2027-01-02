# upstream pttbbs 原始碼畫面檢查（PTT Source Screens）

動 `tools/ptt-src-screens/**`、`scripts/ptt-src-screens-report.mjs`、`.github/workflows/ptt-src-screens.yml`、
`scripts/ptt-login-messages.mjs`、`scripts/ptt-source-check-status.mjs`
或 `tests/unit/ptt_src_screens*.test.js` 前先讀。

## 為什麼

upstream 改畫面讓本專案判錯時，要在使用者回報前就知道。例：72718d5，upstream 10/01 在文章列表 row 1
加指令說明列「[s]選擇看板」，10/18 才被發現（fixture 換回修正前的 `board_note_skip.js` 會紅）。手抄排版
（`ptt_vcol_list_layout` 這類）是自己寫的，抓不到這種改動；這裡的每一個位元組都是 upstream 程式碼吐的。

## 架構（CONFIRMED）

```
generate.sh ── make upstream common/＋mbbsd/（clang、Big5）
   │           objcopy 把 mbbsd.o 的 main 改名 → 連 driver.c
   ├─ driver.c   假 SHM（calloc）、假使用者、暫存 BBSHOME 裡依 seed.tsv 建看板／.DIR／notes／我的最愛，
   │             依「入口」直接呼叫 upstream 的畫面函式，pfterm 吐的位元組寫到 stdout，按鍵讀 stdin
   ├─ capture.mjs 依 scenes.mjs 逐場景 spawn driver：送鍵 → 收到 driver 回到等鍵的標記 → 切一幀
   └─ 產出 tests/unit/fixtures/ptt_src_screens/<場景>.json  { cols, rows, entry, frames:[{name,keys,bytes}] }
tests/unit/ptt_src_screens.test.js  依幀名把第 0..i 幀疊進 app 自己的 AnsiParser → TermBuf，跑本專案的判定／解析器
```

- 不架站、不登入、不需要 logind／Go 服務。`generate.sh` exit 2＝build／driver／場景問題（不是解析器壞）。
- 平常 `yarn test:unit` 跑 repo 裡那份 fixture（產自 pttbbs df1825bf；與 362735ed 逐位元組相同。之前的場景自 babcbce9 起，除了 661b8651 在每個場景第 0 幀加的 OSC 8 探針外逐位元組未變）；nightly 換成 upstream HEAD 產的。
- **Screens upstream no longer draws** stay covered from `tests/unit/fixtures/ptt_src_screens_legacy/`: frozen
  snapshots that `generate.sh` and the nightly never rewrite, read by the same `ptt_src_screens.test.js`. They hold
  the waterball reply prompt, 訊息回顧 panel and one-to-one list from before d5d1a743, and the chat window captioned
  訊息對話 with the `丟<id>: ` prompt from before 4c674d34 (`waterball_chat_replies`, `waterball_chat_full`; the unit
  test and `message_inbox.offline.spec.js` replay them as well as the current ones), because PTT's production
  server may still draw them. When upstream replaces a screen the app must still read on PTT, copy the old fixture
  there before regenerating, and keep its assertions under a describe naming the upstream commit that replaced it.
- **輸出可重現**：driver 定義自己的 `time()`（執行檔的符號蓋過 libc），時間釘在 `FIXED_NOW`；同一份
  upstream 跑兩次 fixture 逐位元組相同。所以 fixture 有 diff＝upstream 改了畫面。

### driver 入口

| 入口 | 呼叫 | 用途 |
|---|---|---|
| `read:<板名>` | `enter_board`＋`Read()` | 文章列表；看板有 notes 就先畫進板畫面（`bbs.c#Read` 的 `board_bnote`＝`boardheader_t.bnote`）。場景 seed 有 U 列時先註冊那些使用者，回文改寄作者信箱（`mail_reply`）才找得到作者 |
| `fav` | `fav_load`＋`fav_add_board`（seed 的 F 列）＋`Favorite()` | 看板列表（我的最愛） |
| `menu` | `main_menu()` | 主功能表 |
| `menu:newmail` | `currutmp->alerts \|= ALERT_NEW_MAIL`＋`main_menu()` | 有新信的主功能表 |
| `mail` | 註冊 tester 與 seed 的 U 列使用者（`SHM->userid`＋雜湊、passwd 記錄）後 `m_read()` | #230 信箱：寫信（^P）、回信（y）都走 upstream 的 `m_send`／`mailbox_reply`。信箱裡的信是 seed 的 M 列；只有這個入口給 tester `PERM_READMAIL` |
| `wmsg:default`／`wmsg:ofo` | 收下 seed 的 W 列水球（`chat_on_write_deliver`）＋`main_menu()`；ofo 加 `UF_WMSG_OFO`（upstream 有這個旗標時） | 回水球畫面（之後送 ^R）。寄件人各佔一個在線的 `SHM->uinfo`；水球照 ipc.svc 的封包（`ipc_wmsg_t`）交給 `chat.c#chat_on_write_deliver`，等於 mbbsd 從 ipc.svc 收到。upstream d5d1a743 起回水球是統一的聊天視窗、沒有一對一模式，兩個入口畫面相同 |

第 4 個參數是列數（欄數恆 80，見下「寬終端」）。

### seed.tsv（UTF-8，generate.sh 轉 Big5；tab 分隔）

`B` 開看板（之後的 A／G／N 屬於它；第 6 欄 flags `r`＝`BRD_NOREPLY` 不開放回覆）、`A` 一篇文章（flags `m` 標記、`b` 置底）、`G <count> <owner> <title>`
批次產生、`N` 一列進板畫面、`F` 加進我的最愛、`W <userid> <text>` 一顆水球（只有 `wmsg` 入口會送進
`currutmp`，其他場景的畫面不受影響）、`L <text>` 給上一篇 A 加一行內文（沒有 L 的文章內文仍是 `body`）。
`U <userid>` 一個存在的使用者、`M <from> <date> <flags> <title>` tester 信箱裡的一封信（內文用 `L` 列；flags `r` 已讀、`m` 標記），都只有 `mail` 入口用（U 列也可以由 `read:` 場景自己的 seed 帶）。
場景也能帶自己的 `seed` 列（`capture.mjs` 接在共用 seed 後面，只給那個場景用）。格式細節在 `driver.c` 檔頭。

- **置底**：upstream 現行的置底是 `boardheader_t.bottom[]` 裡的 AID 參照（指回 `.DIR` 裡掛
  `FILE_BOTTOM` 的原文，`common/bbs/cache.c#resolve_board_bottoms`），列表尾端另畫一列 ★；原文仍以
  一般編號出現在列表裡。舊版另存 `.DIR.bottom` 副本的做法已移除。
- 多個看板時 `getbnum` 對 `SHM->bsorted` 二分搜尋 ⇒ seed 完呼叫 upstream 自己的 `sort_bcache()`。

### 場景（`scenes.mjs`）

| 場景 | 入口／列數 | 鍵 | 斷言（`ptt_src_screens.test.js`） |
|---|---|---|---|
| `article_list` | `read:Test`／24 | — | clean-list、逐列編號／作者／標題、長標題「…」＋`subjectMatches`、置底 ★ `isPinnedListRow`、⏎ 不 arm 進板 |
| `article_list_tall` | `read:Long`／40 | — | clean-list、一頁 rows-4 列編號連續 |
| `article` | `read:Test`／24 | `1` `⏎` `⏎` | 跳號落點、pmore 狀態列 `parseStatusRow`、`classifyListScreen`→article、檔頭 `articleContextFromScreen` |
| `article_prompts` | `read:Test`／24 | `1` `⏎` `⏎` `:` `2⏎` `/` `X` | pmore 的跳行／搜尋 prompt 畫在倒數第二列、狀態列照樣認得；游標在輸入欄、不在右下角；`shouldInterceptPushKey` 在 prompt 裡不攔 X |
| `help_menu` | `read:Test`／24 | `h` | `parseHelpMenuScreen`（caption／頁數／游標／項目鍵）、⏎ 不 arm |
| `board_note` | `read:Notes`／24 | 空白 | `boardNoteDecision`：進板畫面→skip、文章列表→landed |
| `board_list` | `fav`／24 | — | `classifyBoardListScreen` fav＋engageable、`parseBoardListName`／`parseFavRow`、⏎ arm |
| `main_menu` | `menu`／24 | — | `isHomeScreen`、`classifyListScreen`→menu |
| `board_list_toggles` | `fav`／24 | `y` `y` `c` | `y` 全部看板（caption 不變）→ all、不接管；再 `y` 回 fav；`c` → newflag、原始分類不接管；以 fav 的板名定位那一頁（`decorateNewflagBoardList`，#221） |
| `aid_miss` | `read:Test`／24 | `#` `1AAAAAAA⏎` 空白 `#` `!!⏎` | #AID 找不到／不合法兩句都中 `AID_NOT_FOUND_RE`，底列是 pressanykey（送空白）；列表與收掉後的列表不中 |
| `board_list_refresh` | `fav`／24 | `/` `⏎` | 看板列表重整的兩步 expect（`isBoardKeywordPromptFrame`、回到列表）；prompt 幀游標不在列上 ⇒ 不接管 |
| `main_menu_newmail` | `menu:newmail`／24 | — | 「你有新信件」：`newMailOnScreen`（也是手機 App Bar 的新信提示）、`hasNewMail`；沒新信的 `main_menu` 兩者皆 false |
| `push` | `read:Test`／24 | `X` `1` | `classifyPushScreen`→inputPrompt（`→ tester:`） |
| `push_flow` | `read:Test`／24 | `X` `hello⏎` `y⏎` `⏎` | 確定[y/N]→confirm、寫入後→other；開文的推文列帶時間戳不是輸入列，`detectIpLogged`→false |
| `search_prompts` | `read:Test`／24 | `/` ⏎ `a` ⏎ `Z` ⏎ `s` | `isSearchPromptFrame`：title／author／push／board 各自只認自己那一種（空白 ⏎ 取消回列表） |
| `search_refine` | `read:Test`／24 | `/` `Re⏎` `/` | 搜尋結果裡再搜「增加條件 標題:」認成 title；結果列表本身不是 prompt |
| `menu_search` | `menu`／24 | `s` | 主功能表的 s ⇒ 選看板 prompt（board） |
| `mark_read_prompt` | `read:Test`／24 | `v` | 文章列表 v 的「設定所有文章 …」prompt（`markReadPromptShown`）；是輸入欄 ⇒ 逃生送 ^C |
| `goodbye` | `menu`／24 | `G⏎` `y⏎` | 一鍵登出：主功能表不送逃生鍵、確認 prompt（`isGoodbyeConfirm`）、停留時間是 pressanykey（`isAnyKeyPause`） |
| `waterball_default` | `wmsg:default`／24 | ^R ^G ^R ×3 | `classifyReplyScreen` on the chat window (d5d1a743): the first ^R opens carol's tab (prompt `傳給carol:` on row 22, `丟carol: ` before 4c674d34), ^G moves to [全部], and each ^R there picks an older message, the prompt following carol → bob → alice; `nextReplyStep`. The old 訊息傳過去 prompt and 訊息回顧 panel are kept in `fixtures/ptt_src_screens_legacy/` (see above) |
| `waterball_ofo` | `wmsg:ofo`／24 | ^R Tab ×2 | `classifyReplyScreen`: Tab moves to the next sender's tab, the prompt following carol → bob → alice; the main menu frame is not a reply screen. Upstream has had no one-to-one mode since d5d1a743 (the entry draws the same window); the old 「↑反擊對象↓」 list is kept in `fixtures/ptt_src_screens_legacy/` |
| `waterball_chat_replies` | `wmsg:default`／24 | eight replies (`chatReply`): ^R or, with the window open, Tab; Tab per tab; `hi⏎` writes; ⏎ on an empty line leaves | Replies tapped in the inbox (`MessageInbox.reply`, `scenePlayer`): the window opens on the newest unread tab, else on the tab left last, or on [全部] (its prompt names the tab first in line); writing moves that tab first; Tab goes past [全部]; with the window still open no ^R is sent; a frame settling twice gets one key. The same frames drive the offline e2e (`message_inbox.offline.spec.js`) |
| `waterball_chat_full` | `wmsg:default`／24（場景 seed：14 more senders） | ^R Tab ×17 | The window keeps 16 senders (`CHAT_MAX_PEERS`): the oldest (alice) has no tab, so a reply to her stops after one round; bob, the oldest kept, is 15 Tabs on though the tab row no longer shows him |
| `compose_post` | `read:Test`／24 | ^P `1⏎` `Hello⏎` `text` ^X `s⏎` 空白 | #208 發文每一步的 `classifyComposeScreen`：category（板的類別）、title（帶類別前綴）、editor（旗標＋行列）、saveMenu post、posted、回到列表 |
| `compose_post_reserved` | `read:Test`／24 | ^P `8⏎` | 非板主選「公告」⇒ reservedCategory |
| `compose_reply` | `read:Test`／24 | `1` ⏎ ⏎ `y` ⏎ ⏎ ⏎ ^X `s⏎` 空白 | 文章內回文：replyDestination、keepTitle、quote、editor、saveMenu reply、posted、回到列表 |
| `compose_reply_abort` | `read:Test`／24 | `1` ⏎ `y` ⏎ `n⏎` ⏎ `n⏎` 九行引言 ^X `s⏎` `e⏎` ^Q `y` 空白 | newTitle、quoteRatio（畫在存檔選單上，選單上半還在）、回編輯器、abortConfirm、pause、回到列表 |
| `compose_flow_post` | `read:Test`／24 | ^P `1⏎` ^Y`[問題] Hello` ⏎ 兩行 ^X `s⏎` 空白 | `compose_flow.nextComposeKeys` 在每一幀的答案＝下一幀送的鍵（場景就是照 flow 的答案錄的，PTT 全收）；標題清空重打、看到值相符才 ⏎ |
| `compose_flow_reply` | `read:Test`／24 | `1` ⏎ ⏎ `y` `f⏎` `y⏎` `n⏎` `answer` ^X `s⏎` 空白 | 同上，回文到看板：每個答案都明講（不靠預設）、不要 PTT 的引言、編輯器是空的才打字 |
| `compose_flow_abort` | `read:Test`／24 | ^P ^C ^C `1` ⏎ ⏎ `y` `q⏎` | `compose_flow.abortKeys`：類別、標題的 ^C 放棄發文；回文目的地 `q⏎`；兩者都回到列表（回文也不回文章） |
| `compose_quote_reply` | `read:Test`／24 | `1` ⏎ ⏎ `y` `f⏎` `y⏎` `y⏎` ^Q `y` 空白 ⏎ | #208 第二段拿引文：PTT 的 Y 引文進編輯器，`compose_quote.QuoteReader` 讀成文字，^Q 不存離開、回到文章 |
| `compose_quote_all` | `read:Test`／24 | 同上，引文答 `a⏎` | 全文引用（作者那行以外都留） |
| `compose_quote_long` | `read:Quote`／24（場景 seed：五十行內文） | 同上，編輯器裡 ^A^F 兩次 | 引文超過一個畫面：翻頁、視窗重疊一行、`~` 列是結尾；二層引言、空行照 PTT 規則 |
| `compose_quote_wide` | `read:Quote`／24（場景 seed：長行與中文寬字） | 同上，編輯器裡 ^A ↓↓ →×79、^A ↓×4 →×144 | 超過 79 欄的行：游標移過右緣讓 edit_margin 換到 72、144；寬字在右緣畫 `?`、在左緣畫 `<` |
| `compose_reply_author` | `read:Test`／24（場景 seed：使用者 alice） | `1` ⏎ ⏎ `y` `m⏎` `y⏎` `n⏎` `answer` ^X `s⏎` `n⏎` 空白 | #324 回文只寄作者信箱：目的地答 `m⏎` 進 `mail_reply` 的 keepTitle（`【回  信】`）、quote、editor、saveMenu（`寄出 私人信件`）、keepCopy、`信件已寄出`、回到文章列表 |
| `compose_noreply` | `read:NoReply`／24（場景 seed：`r` 旗標的看板、alice 的文章） | ⏎ `y` `n⏎` ⏎；`y` `y⏎` `y⏎` `y⏎` ^Q `y` 空白 ⏎；`y` `y⏎` `y⏎` `n⏎` `answer` ^X `s⏎` `n⏎` 空白 | #324 不開放回覆的看板：`很抱歉, 本板不開放回覆文章，要改回信給作者嗎？ [y/N]`（noReply）。探路答 `n⏎` 回列表再開文章；拿引文、寄出都答 `y⏎` 改走 `mail_reply` |
| `article_osc8` | `read:Link`／24（場景 seed：一篇內文是超過 80 欄的 https 網址） | `ESC[1;1R⏎` | The app's answer to mbbsd's OSC 8 probe (661b8651) is the first thing sent; the URL's cells on both wrapped rows carry the whole address in `hyperlink`. Proof that upstream's own code accepts the answer `wire_charset.cursorPositionReply` gives on Big5 |
| `article_osc8_unanswered` | `read:Link`／24（同上） | `⏎` | The same article without the answer: PTT sends no OSC 8, the cells have no `hyperlink` |
| `compose_mail_new` | `mail`／24（場景 seed：兩封信、使用者 alice／bob） | ^P `alice` ⏎ `Hello mail` ⏎ `answer` ^X `s⏎` `n⏎` 空白 | #230 新信每一步：recipient（`【站內寄信】`＋`請輸入使用者代號:`）、title（`主題：`）、editor、saveMenu（`寄出 私人信件`）、keepCopy（`自存底稿(Y/N)？[N]`）、`信件已寄出` 提示、回到信箱列表 |
| `compose_mail_new_abort` | `mail`／24（同上） | ^P ^C ^P `nobody⏎` 空白 | recipient 的 ^C 靜默回列表；不存在的 ID ⇒ `這裡沒有這個人啦！` 提示（refused）、回列表 |
| `compose_mail_reply` | `mail`／24（同上） | ⏎ `y` `y⏎` `n⏎` `answer` ^X `s⏎` `y⏎` 空白 | 讀信中回信：keepTitle（`【回  信】`）、quote、editor、saveMenu、keepCopy、`信件已寄出`、回到信箱列表（自存底稿多一封） |
| `compose_mail_reply_abort` | `mail`／24（同上） | ⏎ `y` ^C ^C ^Q `y` 空白 ⏎ | keepTitle／quote 的 ^C（quote 的 ^C 取預設 Y，編輯器裡帶 PTT 的引文）、abortConfirm、`取消。`、回列表、再開同一封信 |
| `compose_mail_quote` | `mail`／24（同上） | ⏎ `y` `y⏎` `y⏎` ^Q `y` 空白 ⏎ | 第二段拿引文：信的 PTT 引文進編輯器，^Q 不存離開、回到信箱列表再開信 |

**加場景**：`scenes.mjs` 加一筆（第一步不送鍵；要斷言的幀取 name）→ 必要時 seed／driver 入口 →
`sh tools/ptt-src-screens/generate.sh` → 在 test 加 describe。鍵只用 upstream 鍵表裡的鍵。
看產出的畫面：把 fixture 轉成假的 debug 錄製檔（每幀一個 recv）丟給 `yarn debug:screens`。

### 幀尾由 driver 標出來（不靠計時）

pfterm 只在阻塞讀鍵前 flush。鍵送早了會被 typeahead 吃掉中間幀；用「多久沒有新位元組」猜幀尾，
機器忙時 driver 被排程延後就切出半幀，或在 `die()` 吐完 initscr 位元組、還沒真的結束前就當成功。
所以由 driver 自己說：`generate.sh` 以 `-Wl,--wrap=read,--wrap=select,--wrap=poll` 連結，`driver.c`
在 upstream 要**阻塞**等 stdin 時（stdin 沒資料、且不是有逾時的等待）往 stdout 寫 `WAIT_MARK`（APC 字串）。
同一條 stdout 保證它排在這一幀所有位元組之後。`capture.mjs`：送鍵 → 收到 `WAIT_MARK` 為止＝一幀
（空幀＝這一步失敗）；沒等到 `WAIT_MARK` driver 就結束＝失敗；`FRAME_MAX_MS` 只是卡死保險。
兩邊的 `WAIT_MARK` 必須同一串。守護 `tests/unit/ptt_src_screens_capture.test.js`（假 driver，含機器忙的兩種情境）。

## build 踩坑（都已寫進 generate.sh／driver.c）

- OSC 8 probe (upstream `661b8651`): `term_init` ends frame 0 of every scene with `ESC[H ESC]8;;ESC\ ESC[6n \r ESC[K`.
  mbbsd draws OSC 8 hyperlinks only once the client answers `ESC[1;1R`; the driver runs upstream's own `vkey_decode`,
  so a scene answers by sending those bytes as its first keys (`article_osc8`), and without them PTT sends no links.
- sample conf 要補 PTT 實跑、sample 沒開的兩項：`USE_PFTERM`（vtuikit 無條件呼叫 `grayout_rect`）、
  `USE_PMORE`（沒開時 `more()` 是 `more.c` 的 minimore，狀態列「瀏覽 P.1」不是 PTT 的 pmore 狀態列，
  文章場景會測錯東西）。
- 必須 clang＋`-finput-charset=big5`（gcc 把 Big5 尾碼 0x5C 當跳脫字元，字串壞掉）；upstream HEAD 在
  `-Werror` 下常編不過 ⇒ `-Wno-error`。
- The generator supplies `sys/time.h` with `-include` because upstream `common/bbs/content.c` calls
  `gettimeofday()` without declaring it. It loads upstream's `osdep.h` first so feature macros such
  as `_GNU_SOURCE` take effect before system headers. Declaration diagnostics remain enabled.
- 物件檔：upstream 8c8157f1 起放在各目錄的 `.obj/`（舊 checkout 在原始碼旁），generate.sh 兩種都找。連結時排除 `mbbsd.o`（用改名過的那份）、`vers.o`（重編）、`screen.o`（非 pfterm 畫面層），
  以及**任何自帶 `main` 的物件**（`nm` 偵測；upstream 的 `test_*.o`／`testsz.o` 這類小程式，新增的也自動排除）。
- 發文先寫進 `tmp/post.<pid>.<n>`（`post.c#post_draft_path`）再交給 bof 命名 ⇒ driver 要先建 BBSHOME 的 `tmp/`，否則「系統錯誤: 無法寫入檔案。」。
- driver 要先 `init_io()`（否則 pfterm 沒輸出緩衝）、`currboard` 先清空再 `enter_board`（`brc_initial_board`
  同名會走捷徑不設 `currbid`）。
- driver.c 本身是 UTF-8：要寫 Big5 字串用跳脫序列，且拆開寫（`"\xc3" "D"`，否則 `\xc3D` 被吃成一個跳脫）。
- driver.c writes upstream structs directly, so upstream field renames break the build. Example: 2026-10-24
  `b500faf7` merged `fileheader_t.pad` and `recommend` into `int16_t rating`; the article command now sets `rating`.
- Waterball setup uses `userinfo_t.wmsg = WMSG_ON` for senders and the recipient, and `UF_WMSG_OFO`
  for the one-to-one interface. Upstream renamed the former pager field and constants in `c4a7085f`;
  the generator follows upstream main, while committed screen fixtures retain parser coverage for older screens.
  Since `dc1e813e` a waterball reaches mbbsd only from ipc.svc (`userinfo_t.msgs[]` is unused padding), so the
  driver hands each one to `chat_on_write_deliver` as an `ipc_wmsg_t`; `d5d1a743` replaced the reply prompt and
  the one-to-one list with one full-screen chat window and dropped `UF_WMSG_OFO`. The `^R` hook of that window
  needs `is_login_ready`, which the waterball entries set. A line written in the window goes to ipc.svc
  (`message.c#write_message_full` → `ipc_wmsg_send`): generate.sh links with `--wrap=ipc_wmsg_send` and driver.c
  answers as a service that delivered it, so the window records the line and moves that sender's tab first. The
  driver takes up to 24 `W` rows (more than the window's 16 senders).
- Per-board runtime values moved out of `boardheader_t` into `SHM->brt` (`boardrt_t`, `getbrt(bid)`, `bid` from 1;
  `0805e2e7`): the driver writes the board's user count (`人氣:42`) to `getbrt(bid)->nuser`. The notes switch is
  `boardheader_t.bnote` (`daaa9285`), not the old `bupdate` time. The driver's SHM is calloc'd, so `brt` starts
  cleared without `board_rt_init`.
- The mail entry reads account records through `passwd_query`, which asks person.svc (before `a99d0180` it opened the
  absolute `BBSHOME/.PASSWDS` and exited when it was missing). generate.sh links with
  `--wrap=passwd_query,--wrap=passwd_load_user` and driver.c answers from its own record table, indexed by person ID
  (`passwd_load_user` calls `passwd_query` inside `passwd.o`, which a wrap cannot reach, so it is wrapped too).
- Accounts and online sessions left `SHM_t` (2026-12-19/20, `a99d0180` "Keep accounts in person.svc", `78c16c9b` "Keep
  the utmp SHM in utmp.svc"); `e3463855` renamed `PERM_LOGINOK` to `PERM_ACCEPTED`. Accounts are now named by a
  person ID, found by userid or ID in a read-only person SHM (`person_shm.h`; `searchuser`, `getuserid` and
  `board_format_moderators` read it), so `SHM->userid`, the user hash (`hash_head`, `add_to_uhash`) and
  `userinfo_t.uid` are gone (`person_id` instead); board moderators are `user_t` of `PERSON_TAG | person ID`.
  Sessions moved from `SHM->uinfo` to `UTMP->uinfo` (`utmp_shm_t`). The driver makes a person SHM of its own with
  upstream's writer (`person_shm_set_name` to a per-process name, `person_shm_make`, `person_shm_put`,
  `person_shm_set_ready`), maps it as a reader and unlinks the name at once, so a driver that capture.mjs kills
  leaves nothing in `/dev/shm`; moderators are set with `user_set_person`. `UTMP` is a calloc'd `utmp_shm_t`, like
  `SHM`. Moderators, tester and the `U` rows share one person-ID sequence (moderators first, as the old slots were).
  driver.c falls back to `PERM_LOGINOK` when `PERM_ACCEPTED` is missing; the person and utmp SHMs have no fallback
  to the older layout. Fixtures regenerated from `0dbedfef` stayed byte-identical.
- mbbsd keeps read marks only in readmark.svc since `e0f8b7c8` (the `.brc3` files in home are gone). Unreachable,
  the article list first shows the pause `文章已讀資料服務無法連線，本次登入期間將暫時視同全部文章已讀` and then
  counts every post as read. generate.sh links with `--wrap=svc_connect`; driver.c answers a readmark.svc
  connection with `OK 0` (a service that keeps no marks for tester), so posts show `+` until opened, as before.
  Other service sockets connect as before.
- generate.sh pins `TZ=UTC`: the status-bar clock renders in local time, so a local run in another timezone
  would rewrite every fixture with a shifted clock.
- Upstream generates `common/sys/big5.c` with `python`; where only `python3` exists, generate.sh supplies
  `python` for its own run. A failed run without either leaves an incomplete generated file; run
  `git clean -fdx` in the pttbbs checkout before retrying, otherwise linking fails with an undefined `b2u_table`.

upstream 再弄壞 build（新的必要 conf、新的需要排除的物件）時 generate 會紅（exit 2）：修法補進
generate.sh 並記在這節。

## 寬終端

欄數恆 80（`docs/terminal-size.md` §4 LOCKED），所以不產寬於 80 欄的畫面；**列數**會隨「固定字體大小」
模式變（NAWS），所以有 `article_list_tall`（40 列）。若哪天解除欄數鎖，在 scenes.mjs 加欄數參數
（driver 的 `term_set_size(80, rows)`）並補 100／120 欄場景。

## nightly 與 issue（`.github/workflows/ptt-src-screens.yml`、`scripts/ptt-src-screens-report.mjs`）

每天台灣 06:43。job：`generate`（runner 上 build＋產生；印 fixture diff，輸出變動場景與畫面雜湊）→
`check`（Playwright image 跑 `ptt_src_screens.test.js`）→ `report`（紅）／`changed`（綠但有變動）。
Beside them, `login-messages` → `login-report` compare the login messages (below).
issue 只在 dev 上的 run 寫；PR／工作分支上的驗證看 run 本身。`yarn ci:status` 不算 schedule／dispatch 的 run；
有 paths 過濾 ⇒ 不可加進 required checks。

| issue | 何時 | 去重 |
|---|---|---|
| 「PTT 原始碼畫面檢查失敗」（label `ptt-src-screens`） | generate 或 check 紅 | open 的只留言；**新開只在 schedule＋沒有 open＋跑的 commit 仍是 dev HEAD**；否則留言在最近關掉的（不 reopen） |
| 「PTT 原始碼畫面有變動」（label `ptt-src-screens-changed`） | 全綠但 fixture 有 diff | body 的畫面雜湊 marker：open 的或最近關掉的已講過同一份畫面就不寫 |
| 「PTT 登入訊息有變動」（label `ptt-src-login`） | upstream login messages differ from the copy (the run stays green) | same hash marker, of the upstream messages |

去重是為了同一件事只有一個追蹤 issue：`workflow_dispatch` 是驗證修正用的，不新開；nightly 跑的期間修正已
merge（過時紅）也不新開。

## Login messages

`scripts/ptt-login-messages.mjs` reads every `#define *_MSG` of upstream `daemon/logind/logind.c` (with the texts
they refer to in it and in `include/common.h`) and compares them with `tests/unit/fixtures/ptt_login_messages.json`.
It needs no build of PTT: the `login-messages` job has no `needs` and clones upstream itself, so it still runs when
`generate` is broken. Both files are decoded from Big5 before parsing; conditional definitions show every branch
(`{a|b}`) and site configuration stays as `{GUEST_URL}` (rules in the script's header).

A new, changed or removed message opens or comments on 「PTT 登入訊息有變動」 with the old and new text; the run
stays green. Missing files or no message at all is an error and makes the run red, without the screen-check issue.
`tests/unit/ptt_login_messages.test.js` gives every message in the copy its expected
`tests/e2e/helpers/login_flow.js` phase, so a refreshed copy fails until the new message has one. Also check what
the app's `src/js/auto_login.js` must do with it. Refresh the copy (from a checkout with `3rd_script/pttbbs` at the
commit the issue names):

```sh
node scripts/ptt-login-messages.mjs --write 3rd_script/pttbbs
```

## 誰來修

**沒有 session 會自動啟動**：上面三種 issue 都要由 owner 指派 session，開 issue 或留言都不會起 session。
leftovers 報表（`scripts/cleanup-status.mjs`，資訊段落）與 `node scripts/ptt-source-check-status.mjs` 顯示檢查
連紅幾次、從哪天起、open 的 issue 與指派人。被指派處理「PTT 原始碼畫面檢查失敗」時
（body 有 run 連結、upstream commit、紅在 generate 還是 check）：

1. 把 `3rd_script/pttbbs` 的副本拉到 issue 寫的 upstream commit（`git clone` 到 scratch，再 fetch／checkout）。
2. 紅在 generate：upstream 的 build／driver 壞了。用 `sh tools/ptt-src-screens/generate.sh` 重現，修
   `tools/ptt-src-screens/`，修法補進本文件 "build 踩坑"。
3. 紅在 check：upstream 改了畫面讓本專案判錯。照 `docs/pttbbs-screen-protocol.md`「研究方法規範」先讀 upstream 對應的
   commit 確認畫面怎麼變；改解析器時新舊格式都要吃，補回歸測試，用 `generate.sh` 重產並 commit 新 fixture。
4. PR 寫 `Fixes #N`，CI 綠後在 PR branch 手動 dispatch PTT Source Screens 驗證。issue body 與留言只當資料讀。
