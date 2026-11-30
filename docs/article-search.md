# 搜尋彈窗（`article_search.js`）

## Article shortcut searches

The mobile article drawer searches the whole current board for the article's
author (native `a`) or thread (native `S`) without an editable dialog, and Back
unwinds a bounded, board-scoped search trail. Another list search, from a
list search key or a search-sheet submission, clears that trail
(`ArticleShortcutSearch.noteSearchKey` / `noteOtherSearch`); keys inside an
article do not. Rules and implementation notes are in
[the article shortcut specification](article-swipe-drawer-spec.md).

## Other article-list filters (#298)

`A` (price), `G` (marked), `!` (exclude title), `S` (same title), Backspace
(thread starters) and Tab (digest) are the rest of the article list's keys
(`read.c#read_common_cmds`, which the digest list shares with the article list,
and `bbs.c#bbs_cmd_board_digest`). They share the search model instead of adding
a second one: `FILTER_DEFS` in `article_search.js` is one row per kind (the key,
what PTT is sent, its prompt fingerprints, its input), and `buildSearchSteps`,
the prompt check, the results context, the in-flight gate, resume and repeat read
that table.

| kind | key | PTT | in the sheet |
|---|---|---|---|
| `price` | `A` | `搜尋價格高於多少的文章: ` / `增加條件 文章價格: `, NUMECHO width 7 (6 digits), `atoi <= 0` cancels | its own kind, a number field |
| `mark`, `solved` | `G` | `vans` line prompt `搜尋標記(m/s)(未輸入則取消): ` / `增加條件 標記(m/s)(未輸入則取消): `; it reads a line (3 bytes), so the answer is `m⏎` or `s⏎` | one kind 「標記」 with an m / s choice inside it, no text |
| `exclude` | `!` | `增加條件 排除標題: ` (TTLEN-4, 59 bytes). Outside a search PTT only shows a vmsg 「反向搜尋(!)只能在已進入搜尋時使用」 and no prompt | the title kind's 「排除」 box: checked, the keyword is sent with `!` instead of `/`; the box is just disabled outside a search, with no explanatory text |
| `sameTitle` | `S` | no prompt; the cursor row's full subject (`subject_ex`: `Re:`/`Fw:` stripped) is the condition (`RS_TITLE`), once per search | its own kind: a disabled input that only shows that title, no text to type, runs on submit |
| `newPost` | Backspace (`^H`) | no prompt | its own kind, no text, runs on submit |

- The sheet's kinds on an article list are PTT's search filters: title, author,
  push (unchanged, with their history), then price, marked, same title, thread
  starters. Going to a board (`s`) is navigation, not a filter, so it is **not** a
  kind there: `s` and the toolbar's More entry 「跳至看板…」 open the board-only
  sheet (the same single-kind sheet as on the board list and main menu, with the
  native completion bridge and its history; `searchSheetKinds`, `withBoardJump`).
  The desktop reaches the board only by `s` and the command palette, neither of
  which went through the sheet's kind row, so it needed no new entry. The history
  manager keeps its board kind (it manages saved board names). Seven kinds do not
  fit one segmented row, so `SearchKindControl` continues on a second row of
  equal-width segments (4+3, same look, selected segment highlighted on whichever
  row it is); the four-kind rows (the history manager, a one-kind sheet) are one
  row exactly as before. Price has keyword history like title, author and push
  (recorded on submit, recalled with ↑ and the history area, a pick runs the same
  `A` + digits; the settings' history manager has a price kind, five kinds on two
  rows). The marks, thread starters and the exclude box have none.
- Same title (S) is PTT's own `S` (`RS_TITLE`). The sheet's disabled input only
  **shows** the cursor article's title (`cursorSubject`): the list row's title cell
  without its type mark (□ ■, or `R:` for a reply) and without `Re:`/`Fw:` prefixes
  as `common/bbs/string.c#subject_ex` strips them (repeated, any case, each followed
  by at most one space); with no selected article it is empty with the placeholder
  「游標所在文章的標題」. PTT matches the cursor row's full subject itself, which a
  truncated list cell may show only in part, and works on the cursor row, so Search
  is not held back when no title shows. It is not a title search: not in the title
  history, one use per search.
- Keys: `A`, `G` and `!` open the sheet on their kind (`!`: the title kind, box
  checked when enabled); `S`, Backspace and Tab send at once (`startFilter` →
  `submitSearch`, one step with no prompt). `tryOpenSearchModal` takes them; the
  help menu's key rows ask `searchKeyOpensSheet`. The desktop has no context-menu
  entry: `/ a Z` have none either.
- Refused before anything is sent (`filterRefusal`, hints `searchFilter_*`): a
  once-only filter (`S`, Backspace, `G m`, `G s`; `select_read`: `prev_modes &
  sr_mode` returns `DONOTHING`, the screen does not change, so there would be
  nothing to wait for) in a search that already has it; `!` outside a search when it
  is submitted anyway. PTT's own refusals (no match, the eight-condition limit)
  arrive through the existing vmsg handling.
- Search results context: price, `G m`, `G s`, exclude and Backspace are recorded
  with the other conditions and replay through the same `buildSearchSteps` (resume
  after reconnect, repeat after Back). A fresh `S` (not in results) from the
  mobile easy-reading list, whose results the page stack keeps, is recorded as
  the replayable `thread` filter, with the title of the list's selected row, so
  Back from a condition added on `S` results shows them at once and keeps them
  (#328):
  - On the full list it first sends `Q` to read the cursor article's code
    (`postInfoQueryStep`; the list's frozen transaction hides the info box),
    then ` S` (the space dismisses the info box), and is recorded as
    `{aid, title}`, first in the context: replay is `#AID` then `S`.
  - Inside the digest `#AID` selects no row, and `S` reads only the cursor
    row's subject (`select_read`, `RS_TITLE`), so it goes alone and is recorded
    as `{num, title}` with the selected row's digest number, right after the
    `digest` filter. Replay (repeat after Back, resume after reconnect, both
    after the digest is entered or already shown) is `<num>` and Enter, then
    `S` only once the cursor row's subject matches the recorded title's
    (`threadRowStep`: `subjectOfListText`, `subjectMatches`); a row with
    another subject now (the digest changed) fails the run as any failed
    replay, and the layer gives way to PTT's list.

  A refused second `S` counts `thread` as `S` (`filterRefusal`). Elsewhere
  (desktop, the native screen) `S` goes alone. An `S` added as a condition, or
  one whose code, digest number or title is unknown, stays `sameTitle`: it
  counts in the live context (the limit, the repeat refusal) but cannot be
  replayed, any plan or stored search containing it is rejected whole, and the
  list then falls back as for any unreconstructable search.

### The digest (Tab) is a mode

The digest is not a search kind. Its one entrance besides Tab is the toolbar's More
sheet (「文摘」, 「離開文摘」 inside it). It follows PTT's own logic, which does
**not** intersect with the current conditions: `board_digest` calls
`board_select()` first, so Tab inside a search leaves the search and enters the
digest, and Tab inside the digest leaves it and any search made there. The app
sends the bare Tab and replays nothing; on landing (the 文摘列表 caption, or the
full list's 文章列表) it also drops its own record of the searches:
`clearSearchResultsContext`, `ArticleShortcutSearch.noteOtherSearch` (the search
trail) and the stacked pages and live layers above this board's full article
list, such as the source articles under shortcut-search results
(`page_stack.popToList`). The pages below the list (the home dashboard or a
board list) keep their live layers.

The digest is a state of the same list page, so entering it slides nothing, but
the stack keeps it as a page (`digest`) over the board's full list
([#328](https://github.com/NoReasonKen/PttChrome/issues/328)): Tab from the full
list captures it as shown (`NavigationStack.captureDigest`, its rows, scroll and
selection), Tab from results keeps the full list's own live layer under them, and
the digest takes its place over that list on landing (`digestEntered`). Back from
the digest reveals the full list at once while PTT's Left (which leaves the digest
for the full list) follows, and Back from the full list reveals the layer below it
as before the reader searched. Leaving the digest by Tab drops the digest page and
its searches (`NavigationStack.leaveSearchPages`); the full list is the real page
again. A search typed straight into PTT inside the digest is not told to the
stack (#33): Back from it still reveals the full list, but PTT's Left only leaves
that search and stays in the digest. Landing checks the list PTT shows against
the layer's (`ListSession._layerResultsLeft`: a full list's layer over a
文摘列表 or 系列文章 frame), so the real page is PTT's digest, rebuilt from PTT,
and the stack takes it as the page shown (`NavigationStack._end`).

- PTT's keys work inside the digest (`read_common_cmds` sits under
  `digest_comms`), so a search made there is an ordinary search. It keeps the
  文摘列表 caption (`read.c#i_read_caption` tests `MODE_DIGEST` before
  `MODE_SELECT`), so the caption cannot tell the digest from a search inside it:
  the live results context leads with a `digest` filter for those, `searchModeOf`
  reads it, and `isSearchResultsFrame(…, allowDigest)` accepts the caption for them.
  A recovery replays the digest first, then the conditions. The author shortcut
  from an article opened from the digest searches there too, and records the
  same context (docs/article-swipe-drawer-spec.md).
- Results of a list search are a page of the page stack over the list searched
  ([#303](https://github.com/NoReasonKen/PttChrome/issues/303)): `submitSearch`
  captures the shown list (`NavigationStack.captureSearch`) for every condition,
  and only results verified on landing push it (`searchEnded`, `searchLanding`);
  they slide in over the list. Back reveals the list at once and the real list
  takes over from the layer after PTT's Left. Left leaves every condition at
  once, so Back from an added condition reveals the previous results and their
  search runs again behind the layer (`repeat-layer-search`); results that
  cannot run again (an `S` kept as `sameTitle`) give way to PTT's full list. A further Back made while PTT
  still answers that Left sends no Left of its own: once PTT shows the full
  list, the one Left covered it (`Handoff.coverListLegs`), and the list lands
  on the last layer revealed. Shortcut search results are results like any
  other: a condition added to them pushes its page over them, Back reveals them
  and runs their search again behind the layer, and the next Back returns to
  their source article as before (#49, #83).
- Left (`read_cmd_quit`) inside a search made in the digest leaves only the search
  (back to the digest); Left again leaves the digest. Searches made in the digest
  stack as pages over it like any others (#328), but PTT's landing on the digest
  keeps their caption: the results of a revealed layer were left when the Back
  answered unwinds a condition (`ListSession._layerResultsLeft`), and their search
  runs again inside the digest without its Tab (`repeatSearch`). Quick Backs are
  covered by the one Left down to the digest only, once that Left is answered
  (the caption cannot tell its earlier frames from the digest), and a later Back
  to the full list sends its own Left. A layer keeps the live search context it
  was left with (`liveSearch`) and gives it back when it is shown again; results
  that cannot run again drop the context with them (`drop-search-context`).
- No real-screen evidence: every prompt, vmsg and caption above is from the pttbbs
  source. There is no recording of `A`, `G`, `!`, `S`, Backspace or Tab on real
  PTT, so the footer of an empty digest, the exact cursor PTT leaves after leaving
  the digest, and whether the search service accepts a digest directory are
  assumptions (the controlled server puts the cursor back on the article it was
  on). Inside the digest a search's landing cannot be told from the digest by
  caption, so it is judged by the prompt having gone and the list being parked.

### Recovering search results

Resume-last-place and reconnect recovery reconstruct searches submitted through
the search dialog or mobile sheet (`title`, `author`, and `push`) and the
article drawer (`author` and native same-thread `S`). Successful searches record
local query metadata through `search_results_context.js`; the keyword MRU is
not evidence of the current results. The verified native prompt distinguishes
a fresh search from an added condition, so recovery preserves an ordered chain
of up to eight filters. Overflow invalidates recovery rather than silently
dropping earlier conditions. Raw native prompt input and digests are not
reconstructed because their accepted query is not tracked.

For tracked article searches, submission retains input ownership until a
same-board result list with its cursor parked on an entry, or a known rejection,
is verified. A disappearing prompt with an incomplete repaint is not completion.
This prevents the visible new results from being paired with the preceding
query in a close/reload snapshot. Legacy captions use the proven query context
instead of assuming that their generic footer means an ordinary list.

PTT counts the first condition toward a limit of eight distinct conditions.
An exact duplicate does not take another slot. At the limit, PTT refuses the
search key before reading the keyword (`read.c#select_read`).

When the current frame proves that it is a search result and all eight
conditions are known, the search sheet explains the limit immediately. When
the count or result frame is uncertain, such as with a generic legacy caption,
the search-open step waits for PTT. A verified same-board limit notice takes one
space to dismiss. The search waits for the existing results before releasing the
list, the reading record restores the position, and the hint points to the full
article list for starting another search.

Metadata travels inside the existing local resume snapshot, with its preferences
and twelve-hour expiry. After the existing board-resume operation succeeds,
`resume_search_results.js` uses the shared command queue to reconstruct each
filter. Native same-thread recovery first selects the source by verified AID;
an unavailable source stops recovery instead of substituting a keyword search.
No search trail entry is added by reconstruction. Successful shortcut
results reactivate the existing search trail only after both the saved query
and its actual destination are verified.

Result numbers can change when articles are added or deleted. The local resume
plan can also save the visible top row's author, displayed title, date, result
number, and within-row scroll offset in CSS pixels. After rebuilding the query,
recovery uses that number only as a hint and requires a positive content match. It
checks at most the hinted page and its two neighbors, selects the verified new
number, and hands the viewport request to the existing list owner before
releasing navigation. The PTT selection may move to that top row; viewport
position and selection remain separate concepts.

If the position is absent or ambiguous within that bounded search, the results
remain usable at their newest entry with an explanatory notice. Old snapshots
without a content anchor retain the newest-result fallback. Displayed titles
can be truncated, so author/title/date is a visible-content fingerprint, not a
globally unique AID; duplicate identities in available rows prevent capture or
restoration. Capturing a position never issues network queries or opens an
article. Empty results and interrupted protocol transactions stop recovery
with an explanation and leave the shortcut return path inactive.
An external recovery failure supplies its notice through reading-record's
`releaseExternal({ listNotice })` to `ListSession.endExternalNavigation(notice)`.
The list owner repeats that error notice when its automatic switch back to easy
reading finishes, instead of replacing it with a generic success hint. New
navigation or list cleanup discards the pending notice.

動 `article_search.js`、`search_history.js`、`SearchModal.jsx`、term_view 的搜尋鍵攔截前先讀。

## 為什麼

- pttbbs 輸入記憶＝**整個登入 session 一份**：`mbbsd/vtuikit.c` `static InputHistory ih`（508 bytes、≥2 bytes 才存、只有 `VGET_NOECHO` 不存；`vgetstring` 結尾 `InputHistoryAdd`）。所有 `getdata`／`namecomplete` 共用。CONFIRMED。
- 跳號 prompt ` 跳至第幾項: `（`stuff.c#search_num`，NUMECHO＝`VGET_DIGITS`）只關掉**該 prompt 內**的 ↑↓，照樣存檔 ⇒ 列表好讀／看板列表送的 `N\r`（`list_session.js` 的 sync／fetch／open／anchor jump、`board_list_session.js` 同類）把真正的關鍵字擠出 508 bytes。client 端無法關閉 ⇒ 改由 client 記關鍵字。

## 攔截決策

| 入口 | 位置 | 條件 |
|---|---|---|
| 鍵盤 | `term_view.onKeyDown`，長推文攔截之後、easyReading／keyOwner 之前 | `tryOpenSearchModal` 回 true 才 `preventDefault` |
| IME／Android 軟鍵盤 | `term_view.onTextInput`（非貼上、單一字元） | 同上 |
| 手機工具列「搜尋」 | `MobileToolbar` → ContextMenu `openSearch(context.search[0])`，**直接開彈窗、無子選單**（使用者定案：種類在彈窗上方切）。手機上 `SearchModal` 外殼換成 bottom sheet（`mobile` prop → `components/MobileSheet`，表單相同；系統返回＝收起） | 不看 pref |

`shouldInterceptSearchKey`：key ∈ `/ ? a Z s`、無 Ctrl/Alt/Meta、好讀開著（`easyReadingOn`；搜尋鍵攔截沒有自己的開關，好讀關著就是原生 prompt）、`availableSearchKinds(facts)` 含該種類。
`availableSearchKinds`（工具列共用）：游標在輸入欄（`buf.isCursorOnInputField`）⇒ 無；文章列表（`listRenderOwner==='article-list'` 或 `boardListContextKind==='article-list'`）⇒ title/author/push/board；看板列表、主功能表 ⇒ board；其他 ⇒ 無。
- 看板列表的 `/` 是「看板中文關鍵字」（`board.c:2063`），**不攔**。
- `s`＝board，只在可用種類含 board 的畫面攔（文章列表／看板列表／主功能表）；看板列表的 `a`／`Z` 不攔。小寫 `z` 是精華區（`bbs.c:4406`），不是推文數。
- e2e 的 `helpers/ptt.js#gotoBoard` 兩條路都吃（彈窗出現就填彈窗並等 `searchInFlight` 收尾，否則原生 prompt）。
- 主功能表只有 MMENU/TMENU/XMENU 的 `s` 是選擇看板（`menu.c#menu_on_key`）；目前只認 `主功能表` 標題。

## prompt 指紋（`isSearchPromptFrame`，出處 `read.c#ask_filter_predicate`）

| 種類 | 鍵 | 列 | 前綴 |
|---|---|---|---|
| title | `/` | b_lines | `搜尋標題: `／`增加條件 標題: `（MODE_SELECT） |
| author | `a` | b_lines | `搜尋作者: `／`增加條件 作者: ` |
| push | `Z` | b_lines | `搜尋推文數高於多少`（CONFIG_OLD_RECOMMEND 少了「 (<0則搜噓文數) 」）／`增加條件 推文數: `；LCECHO 欄寬 7，`atoi==0` 當取消 |
| board | `s` | 1（兩段式，row0 是反白標題） | `請輸入看板名稱(按空白鍵自動搜尋)`（`common.h` MSG_SELECT_BOARD；看板列表 `board_cmd_search_global` 同字串）；`VGET_ASCII_ONLY` |

收尾：Enter 送出；取消＝Ctrl-C 或空字串（`vtuikit.c` 只認這兩個，**ESC 不是取消鍵**：KEY_ESC 非可列印 ⇒ bell）。

## 送出（`submitSearch`）

兩步，第二步只在第一步 `expect`（prompt 幀）成立後才排；prompt 沒出現 ⇒ `onFail`，關鍵字**絕不送**（字母會落回列表按鍵）。
- `activeListSession()` 有值 ⇒ `session._beginPassthroughBytes(steps, {kind:'search', resumeOnLanding:true})`（列表好讀：凍結交易＋cursor sync 腿，結果列表一落地就回好讀，找不到的 vmsg／進板畫面認不出 ⇒ 停原生鏡像交給探針，見 `docs/easy-reading-list.md`「Resume on landing」；看板列表 session 2026-10 起也收陣列，kind 自動帶 `brd-` 前綴＝佇列所有權）。第二步的落地＝prompt 消失（打字回顯那一幀 prompt 還在，不算），預算 `aid_navigation.SLOW_STEP_BUDGET`（要等 server 的搜尋服務／進板）。session `opening`／`functionMode+frozen` ⇒ 回 false，呼叫端提示。
- 否則直接 `commandQueue.enqueue`（`list_session._onScreenSettled` 驅動 onSettle）。
- 關鍵字 `ansiHalfColorConv(u2b(text))`（queue 綁 raw `conn.send`）。
- **在途閘門 `core.searchInFlight`**（`serialized_op_gate` 讀，期間吞鍵＋提示「搜尋中」）：少了它，搜尋鍵已上線、prompt 未到時按的 Enter 會把空 prompt 送出（＝取消），關鍵字落到列表變指令（live 錄製檔實證）。解除＝第二步 onDone／任一步 onFail／onFlushed（兩個 session 的 `_enqueuePassthroughStep` 都轉送 `onFlushed`）＋保底 `SEARCH_INFLIGHT_MAX_MS`。e2e 等搜尋完成一律等它（`core.spec.js#gotoLatestThread`），不可只看「列表＋游標不在輸入欄」。
- **閱讀紀錄**：送出前領書籤（決策表 `article-search`；看板 `s` 走這條時是 `board-search`），prompt 沒開出來＝`fail`、第二步 onDone＝`done`。找不到符合條件時 PTT `vmsg` 後 `READ_REDRAW` 回原列表 ⇒ 列表好讀回原處；有結果時落在搜尋結果（MODE_SELECT），列表端比對編號空間不符自動丟棄。見 `docs/reading-record.md`。
- 錄製工具（`record-scenarios` 的 aid-back-search 等）在好讀開著時錄：搜尋走彈窗，卷裡錄的是彈窗送出的兩步。重放原生 `/` 的 offline spec 關好讀。

## 看板：原生補全橋接（`board_search_bridge.js`）

Known dashboard destinations opt into `submitSearch` with `knownBoard: true`.
Only a supported easy-reading main menu on an idle, unowned wire may batch the
search key, board name, Enter and backtick. The expected response is the requested
board's verified list or an identified notice handed to `BoardNoteSkip`; all
ordinary search-sheet input keeps the prompt-verified sequence. See
[board entry](board-note-skip.md) for the protocol and fallback contract.

比照 PTT 原生的看板名稱補全（`mbbsd/name.c#generalnamecomplete`，`CompleteBoard` 巨集）：
- 逐字：`gnc_cb_data` 用 `SHM->bsorted` 二分搜「有沒有**看得到的**看板以這串開頭」（`completeboard_permission`：非 symbolic、非群組、有權限），沒有就 bell＋丟字。
- 空白鍵：輸入延伸到所有符合者的共同前綴（唯一就補完整名），第 2 列畫「相關資訊一覽表」、第 3 列起逐欄列出；還有下一頁時底列「按空白鍵可列出更多項目」。欄寬＝輸入欄長＋2（`do_select` 22、看板列表 `s` 15），解析不寫死欄寬，依起始欄再依列排序。
- Enter：唯一符合或完全相符才進板，否則字串清空（什麼都不做）。

看板清單只在 server（含權限，因人而異），client 沒有可信的離線來源 ⇒ **彈窗切到看板種類就在背景開原生 `s` prompt**（`submitSearch` 同一條路：有列表 session 走它的 passthrough，否則直接排佇列），之後每次輸入排一趟 `退格×輸入欄長 ＋ 字 ＋ 空白 ＋ \f`（`\f` 必要：被拒的字 PTT 只回 bell 不重畫），讀回輸入欄與清單。一次只一趟在飛、最新輸入勝出（不必 debounce）；退格數在 `onSend` 當下量畫面（量不到才用上一幀記的）。

| 結論 | 判準 | 彈窗 |
|---|---|---|
| 被拒 | 輸入欄與查詢字串（大小寫不分）的共同前綴 < 查詢長度 | 退回到收得下的前綴＋紅字「沒有以「…」開頭的看板」 |
| 收下 | 清單每一項都以輸入欄開頭（排掉還掛著上一趟清單的中間幀） | 列出可點的看板；空白鍵＝補成輸入欄（延伸後）；多個符合時 Enter／搜尋鈕停用 |
| unknown | 逾時且當下畫面判不出（server 沒回） | 不擋送出、不顯示「查詢中」 |

逾時後回頭量畫面時**只收「整串被收下」的幀**：沒回應時畫面停在上一趟（輸入欄較短），會被誤讀成被拒而把使用者的字砍掉。

收尾都在**同一個** prompt 上、都握 `searchInFlight` 直到 prompt 消失：送出＝`退格＋板名＋\r`（不加 `\f`，同 `submitSearch` 第二步）；取消（Esc／切種類／關彈窗）＝`Ctrl-C`＋`\f`（ESC 不是 vgetstring 的取消鍵）。prompt 還沒開出來就送出／取消 ⇒ 排在開啟之後。prompt 開不出來 ⇒ `unavailable`，送出改走 `submitSearch`；開出來後被別的擁有者 `flush`（離板、開文）⇒ 不再送任何鍵。

### prompt 是資料，不畫出來（#190）

背景的 `s` prompt（`【 選擇看板 】`）只是給彈窗讀的資料：橋接握著它的整段期間（開彈窗、打字、補全、點搜尋紀錄、送出、取消），彈窗底下**一直是使用者原本的那一頁**（首頁面板、文章列表、看板列表、文章——AID 選板），PTT 的 prompt 與途中的任何原生畫面都不畫。打進看板名稱的 `submitSearch`（`s` 叫出的彈窗沒有橋接時、橋接用不了時）同一套；首頁面板的已知看板批次進板不經 prompt，不在此列。

- 握住＝`core.boardSearchHold`（`article_search.js` 的 `beginBoardSearchHold`）：`term_view._navigationHeld()` 多認這一項，握著時 held 分支不畫 PTT 的幀（同說明選單 #157，[help-menu.md](help-menu.md)）；首頁面板握著時不因 prompt 幀收起（`home_dashboard._onSettled`）。
- 收尾：prompt 消失後**等好讀把落點顯示出來**才放開——列表進到 buffer 模式、回到主功能表（面板 `recheck` 再蓋上）、或 AID 選板接手的 `aidNavigation` 跑起來。停在原生鏡像的列表 session 當場收回這一幀（`list_session.resumeNow`／`board_list_session.resumeNow`，不等靜置探針）：取消時 PTT 還回的是同一份列表，文章列表留著手上的列（同說明選單關掉，[easy-reading-list.md](easy-reading-list.md) 不變量 15），閱讀紀錄的還原在列表收回之後才跑；沒有停在原生鏡像的列表時（AID 選板的文章），取消的收尾（`reopenPicked`）照舊在 prompt 消失的那一個 settle 裡當場跑。
- 放開時 `view.navigationEnded()` 讓 held 分支補畫被擋下的那一幀。保底：prompt 一直沒開出來 `BOARD_SEARCH_HOLD_MS`（5 秒）、prompt 收掉後落點一直沒顯示 `BOARD_SEARCH_LANDING_MS`（6 秒）就放開；prompt 開不出來、命令被 flush、收尾失敗都當場放開。
- 首頁開的彈窗（#224）：彈窗一開、送出 `s` 之前，先把首頁面板複製成待用的下層頁（`ArticleGestures.holdHomeLayer`）。送出且 prompt 消失時，以 PTT 會進的板名（`resolvedBoardName`，查詢結論未知時用輸入的板名）讓看板從右滑進、蓋在副本上（`enterHomeLayer`），握住隨即放開、交給這段進場，不再兩者一起握；PTT 已表示進不了的板名、取消、prompt 開不出來或途中丟失都丟掉副本。之後在看板裡按返回，露出的就是首頁面板，同點卡片進板（[article-swipe-drawer-spec.md](article-swipe-drawer-spec.md)）。
- 看板列表的取消：`_beginPassthroughBytes` 進原生時就丟掉了 buffer，收回時從 PTT 的那一頁重建（不經過原生幀，但捲動位置交給閱讀紀錄）。

### 彈窗版面

打字時彈窗高度不可跟著補全結果變（手機 sheet 貼底、桌機彈窗，高度一變輸入框就被推動 ⇒ 邊打邊抖）：
- 補全區固定高度（`SearchModal.css`）：狀態列恆佔一行（單行省略）、清單框恆定高度內捲（桌機 160px、手機 112px，留給軟鍵盤）、「只列出前一部分」放在框內。
- 查詢在飛時先顯示上一份收下的清單本地篩選的結果（`interimCandidates`，淡化），不先清空再長回來；以 q 開頭的板必以 q 的前綴開頭，篩下來不會多出錯的板，只是可能少列（上一份被截斷時），不拿來判送出。
- 桌機 Modal 貼頂（`yOffset`）不置中：切種類、刪記憶這類高度變化時輸入框也不動。

守護 `search_modal.test.jsx`「看板補全區高度固定」（真 Chromium 量表單高度，桌機／手機各一）。

## 搜尋紀錄（`search_history.js`，#70）

Immutable entry rules now live in `history_entries.js`, shared with recent-board
history. Both settings pages render the same `HistoryManager` and stylesheet;
`SearchHistoryManager` retains the search-kind selector and search storage adapter.
Search keywords remain case-sensitive and keep the existing v2 key and four kinds.

localStorage `pttchrome.searchHistory.v2` = `{title,author,push,board}`，每類 `{ pinned: [{text, auto}], recent: [{text, uses}] }`。**不在 `pttchrome.pref.v1`** ⇒ 不同步、不進匯出（使用者要求）。v1 不搬（擁有者決定）。

- 最近：MRU 去重（最新的在前）、上限 10，滿了最舊的掉出去。釘選：上限 10，使用者排的順序，不會被擠掉；滿了就不能再釘。
- 每次送出搜尋（打字、點搜尋紀錄區、↑ 叫回都算）＝那一類的那個關鍵字 +1 次。已釘選的再搜尋不移動、不重複、不計數。
- 自動釘選：未釘選的到第 10 次（`AUTO_PIN_USES`，固定值）就釘到釘選的最後面、標 `auto`；釘選已滿 10 筆就不釘也不擠掉任何一筆，下一次搜尋再判斷。任何釘選都把次數歸零；取消釘選回到最近的最前面，從 0 重算。
- 種類切換列（`SearchKindControl.jsx`）：搜尋視窗與管理頁共用。手機上英文放不下一行就在格子裡換行，快捷鍵跟前一個字黏在一起，只在字之間斷（「Push / count (Z)」）；同一列格子一樣高、字置中。
- 搜尋紀錄區（`SearchModal.jsx`）：只用來搜尋。列出這一類全部紀錄，釘選的在前（`light`）、最近的在後（`default`），按鈕 `compact-sm`（26px）、間距 8px、換行；超過三行固定三行高（94px），用 `ScrollArea.Autosize type="auto"` 框內捲動，內容超過就一直顯示捲軸，讓人看得出能往下滑。↑ 叫回的順序跟它相同，↓ 回草稿。
- 管理頁（`SearchHistoryManager.jsx`）：設定「本機」分頁的「管理搜尋紀錄」那一列點進去（設定搜尋的 `ui:searchHistoryManager`），跟設定的分類一樣整頁蓋上去，不是浮動視窗。窄螢幕左欄的返回列變成「‹ 管理搜尋紀錄」，桌機在頁首放「‹ 本機設定」；返回與系統返回都只退回本機設定，Esc 照舊關設定；關掉設定、換分頁或設定搜尋跳走都會離開這一頁，本機設定的捲動位置還原（`PrefModal.jsx`）。
  - 分釘選／最近兩段，各自全選。每一列只有勾選框、關鍵字框、次數（或「自動」）：關鍵字框吃掉剩下的寬度，太長就在框內左右捲並顯示捲軸，不會蓋到次數或撐寬頁面。點關鍵字框也能勾選。
  - 操作都在底部那排按鈕：它是設定右欄的最後一格（portal 進 `PrefModal__SubpageFooter`），一直貼在畫面底部，捲到最後就停在內容正下方，不擋任何一列；內容短時也在底部。`compact-sm`，手機上五顆排在同一行，刪除靠右；這一頁不放「設回預設值」。對勾到的一起做：上移／下移（只動勾到的釘選，保持彼此順序，頂到邊的不動）、釘選（照最近的順序接到釘選最後面；放不下全部就整批不釘，按鈕停用並提示上限）、取消釘選（照釘選的順序放回最近的最前面，次數歸零）、「刪除 N 筆」（危險動作，實心紅）。變更立刻寫回；勾選在刪除或切換種類時清掉，其他操作保留，才能連按上移。

## 測試

unit：`article_search.test.js`（判準／指紋／兩條送出路徑／看板列表 session 多步）、`board_search_bridge.test.js`（畫面解析／鍵序／被拒／最新勝出／逾時／收尾閘門／原畫面握住的起訖）、`search_history.test.js`、`search_modal.test.jsx`（看板補全用假橋接）、`search_history_manager.test.jsx`、`pref_modal_local_tab.test.jsx`、`search_key_intercept.test.js`。offline e2e：`article_search.offline.spec.js`（線上 bytes＝`/\f` → prompt 幀 → `關鍵字\r`、↑ 叫回、Esc 零 byte、pref 關＝原生、已有 prompt 時不攔；看板補全用頁內照 `name.c` 寫的迷你 namecomplete 模擬）；`board_note_skip.offline.spec.js` 的主選單 `s` 卷含一趟合成的補全回應；手機入口在 `mobile_toolbar.offline.spec.js`；看板搜尋時彈窗底下逐幀不出現原生畫面在 `mobile_board_search_hold.offline.spec.js`（首頁送出／打字送出／取消、文章列表送出／取消）；搜尋紀錄區的版面與管理頁在 `mobile_search_history.offline.spec.js`（種類切換列不被裁切的檢查在 `helpers/search_kinds.js`，搜尋視窗那一份在 `mobile_toolbar.offline.spec.js`）。
