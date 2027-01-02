# 跳過進板畫面（board_note_skip）

好讀行為：好讀開著就跳過，沒有自己的開關。實作 `src/js/board_note_skip.js`（檔頭有完整 pttbbs 出處），
unit `tests/unit/board_note_skip.test.js`，offline e2e `tests/e2e/offline/board_note_skip.offline.spec.js`
（素材 `scn-board-note-movie`）。PTT 端序列見 `docs/pttbbs-screen-protocol.md`「進版畫面的完整序列」。

## 合約

Known dashboard boards have one bounded shortcut from a verified main menu:
`s` + board name + Enter + backtick are sent as one queued operation, followed by
the normal full redraw. The backtick answers a single `pressanykey` but is ignored
by article-list commands. Unlike semicolon and colon, it opens no page/line input
in a long pmore notice. The exact batch arms this same skip owner.

The batch completes on a verified list of the requested board, or releases the
queue when a remaining notice is identified so this owner can dismiss it, or PTT's
poll question, which this owner declines (a 好讀我的最愛 button on a board with a
running poll is no failed open). Unknown
screens, an unclosed board prompt and a different board are not success. This
shortcut requires easy reading, a supported site, an idle queue, no active list
owner or other serialized operation, and a safe known board name. Other searches
retain prompt-by-prompt confirmation. Navigation still slides in immediately.

PTT references: `Read` in `mbbsd/bbs.c`, `read_nav_cmds` and `read_common_cmds` in
`mbbsd/read.c`, `bbs_global_cmds` in `mbbsd/psb.c`, and `vkey_any` in `mbbsd/io.c`.
Coverage: `article_search.test.js`, `board_note_skip.test.js`, and
`mobile_easy_reading_entry.offline.spec.js` cover no notice, a single pause, a
multi-page notice and an interactive movie that ignores the backtick.

- arm：送出出口 `TelnetConnection._sendEscaped → onDataSent → BoardNoteSkip.noteSent`。
  條件＝pref 開 ∧ 無 aidNavigation／longPush／logout 在跑 ∧（row0 是 看板列表／我的最愛／分類看板 標題
  ∧ bytes＝`⏎`/`→`/`r`/`l`，允許前綴 ↑↓（滑鼠點列）與尾 `\f`）∨（row0/1 是「選擇看板」「搜尋全站看板」
  prompt ∧ bytes 以 `\r` 結尾）。
- arm 後**先收到 server 資料（`App.onData → noteRecv`）才判畫面**：進板鍵常在某個 settle 的處理途中送出
  （平滑捲動的 sync-jump `queue.done` → 同輪送開板 `\r`），同一個 settle 輪到我們時看到的是送鍵前的舊看板列表
  （arm／disarm 同一毫秒）。
- 之後每個 settle（listener 排在 listSession／boardListSession 之後）跑 `boardNoteDecision`：

| 畫面 | 動作 |
|---|---|
| 末列含「動畫播放中」「暫停播放動畫」 | 送 `q`（唯一不可遮罩的鍵；暫停畫面的任意鍵＝繼續播） |
| clean-list／row 0 是 主選單・看板列表・我的最愛・分類看板・精華文章 標題 | landed ⇒ 解除。**不可用 kind 'menu'**：它也吃「底列是主選單 footer」，而 do_select 只清 row 0/1 ⇒ 板名回顯幀會被誤判落地（live 實錄） |
| 末列「請按任意鍵繼續」（不含 vmsg 的「[按任意鍵繼續]」） | 送空白 |
| row 0 「本看板正在進行以下投票」 ∧ 游標列是 poll.c 的投票問題 prompt（`board_poll.pollQuestion`） | 送 Ctrl-C（晚點再說，`POLL_DECLINE`，#416）；落地後提示「<看板> 看板正在進行投票」（`pollHint`） |
| kind article（pmore footer） | 送 ← |
| kind prompt ∧ 末列空白 ∧ row0 無《板名》（PMORE_AUTO_EXIT 多頁） | 送 ← |
| 末列是 vmsg「…[按任意鍵繼續]」（進板失敗的訊息） | message：不按鍵，解除並讓載入頁顯示它 |
| 其他（半繪） | wait，直到 PTT 沉默 4.5 秒（下節） |

- 送鍵：CommandQueue kind `board-note-skip`、fullRepaint。expect：landed→done；非動畫的 skip 形→`again`
  （← 之後的 pressanykey）；**動畫幀→false**（送鍵前已在路上的舊幀，重送會落進文章列表）。上限 `MAX_ROUNDS`=4。
  失敗不重試，回到使用者開看板的那一頁（下節）。
- `busy`（in-flight）⇒ `serialized_op_gate` 吞使用者鍵；`active`（arm∨busy）⇒ `coversPtt` ⇒ `easy_reading._navActive`
  為真（進板公告是 pmore，否則好讀在 1|2→3 edge 把它當文章開）。
- arm 期間有非我們的資料 bytes（裸 `\f` 除外）⇒ 解除，不搶使用者的鍵。

## A slow or silent PTT (#446, #494)

- The entry waits for PTT's answers, not for a time: `whenSilent` (`ptt_line.js`) ends it after 4.5 s in which
  PTT sent nothing. PTT needing 4 s for each screen is still answered to the end, a long note followed by the
  poll question included.
- A list on the screen is the landing only once PTT has answered the entry's own bytes (`pttLine.mark`,
  `answers`, `mayBeOwedRedraw`): the page left, drawn again for a `\f` sent before, is not.
- When it gives up (silence, `MAX_ROUNDS`, a key PTT did not take), it tells the open before it lets PTT's frames
  go: `articleGestures.openLost()` → the loading page's `StackEntry.lose()` → `OpenOwner.lose()` → the session the
  open came from. That session shows its page again, with a message, and **holds** it (`holdsLostOpen`,
  `open_owner.js`): the board list as after any failed check, the home dashboard in `_strand`
  ([home-dashboard.md](home-dashboard.md)). While a page is held so, `coversPtt` is true, so nothing PTT shows of
  that open late (its notes, its poll question, the board's list) is drawn, taken for a page or answered with a key.
- The reader's next action finds PTT first. On the board list, pull-to-refresh asks PTT for its screen: on that same
  list it is shown again; inside the board the open goes on from there under a new loading page (`_resumeOpen`,
  which arms this skip itself). On the dashboard, the next open, search or 「更新」 brings PTT to the main menu first
  (`_walkHome`).
- Coverage: `mobile_entry_waits.offline.spec.js` (2, 3 and 4 s per answer, right after a Back too, and silence at
  each step, with the app's real limits), `stack_entry.test.js`, `board_note_skip.test.js`.

## 不變量

- **絕不預先送鍵**：`bnote_lastbid` 使同連線第二次進同板沒有進板畫面，預送的鍵會落進文章列表。
- 文章列表 `b`（使用者要看進板畫面）不 arm：不是看板列表畫面。
- 進板失敗的 vmsg 不收（要給使用者看）。
- offline 重放是「一個送出 → 一次餵完」，PTT 分段送達的中間幀（板名回顯）重現不了 ⇒ 那類由 unit 守。
- live helper `gotoBoard` 遇 pass 畫面先等 `boardNoteSkip.active` 落下再判，不跟它搶鍵。
- 錄製檔 `ptt-debug-*` 的首幀常是使用者的我的最愛（帳號個資）：轉素材時首幀要合成，不可原樣入 repo。

## The poll question (#416)

A board with a running poll asks its poll question right after its notes
(`bbs.c#Read` → `poll.c#b_notes_poll`), once per board entered in a row
(`bnote_lastbid`), while one of its polls is neither voted in nor marked
[不再詢問]. Easy reading declines it for the reader, as it skips the notes
(the owner's decision, 2026-12-18): `boardNoteDecision` judges it a skip of
shape `poll` whose key is 晚點再說, Ctrl-C (`board_poll.js#POLL_DECLINE`),
sent only on the question `pollQuestion` recognises. Ctrl-C ends PTT's field
empty whatever it holds (the home batch's backtick), for one poll or several,
and records nothing: the board asks again on the next entry. The reader sees
the board's article list open as on any board, and once it lands the list's
hint says 「<看板> 看板正在進行投票（關閉好讀模式後可在 PTT 投票）」
(`pollHint(view, board)`; with easy reading off, without the advice). Every
poll hint names the board whose question was declined, not the board on
screen: a jump by code to a missing article leaves the reader on the page it
was made from (#461) while the hint names the jump's board. The name is the one
PTT's list title spells; an entry that lands on no article list says
「這個看板…」 (`boardPoll_runningThis`). Waiting hints with the same text, so of
the same board, show once. When the app walks PTT back under the page the reader
stayed on after such a jump, the poll question of that page's board is declined
with no hint. Voting stays on
PTT's own screens with easy reading off.
`b` (進板畫面) is followed by the same question (`bbs.c#b_notes`). PTT answers
`b` with it in place of a still entry screen, which it never sends then: no
page opens, the question is declined and the list shows the same hint
(`board_notes.js` `readEntryScreen`). After an animated one the page declines it
on its way back (`board_movie.js` `decide`). Entries the
app routes itself (a page route's Back, a jump by article code, reconnect)
answer entry screens on their own and decline it too (#430): the hint shows
where the route ends on the board's list or the jump finds no article, not in
an article nor after a reconnect.
The prompt that let the reader answer and vote is dormant:
[board-poll-prompt.md](board-poll-prompt.md).
Coverage: `board_poll.test.js`, `board_note_skip.test.js`, `board_notes.test.js`, `board_movie.test.js`
and `mobile_board_poll.offline.spec.js` (the controlled PTT of
`tests/e2e/helpers/phone_ptt.js`; no live recording).
