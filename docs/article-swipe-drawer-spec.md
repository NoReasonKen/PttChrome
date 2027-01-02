# Article Shortcut Drawer and Swipe Exit

Status: implemented and accepted on the installed Android app, tracked by [issue #11](https://github.com/NoReasonKen/PttChrome/issues/11) and its slices #12–#17.
Rotation acceptance moved to [#18](https://github.com/NoReasonKen/PttChrome/issues/18).
Source evidence and implementation constraints are in [the feasibility research](article-swipe-drawer-research.md); implementation notes follow the product rules below.

## Scope and actions

Enable an article horizontal-gesture preference by default, controlling both the shortcut drawer and swipe exit.
Apply it only to mobile layout during article easy reading, and for swipe exit also on easy-reading article lists ([#32](https://github.com/NoReasonKen/PttChrome/issues/32)) and smooth-scrolling board lists ([#53](https://github.com/NoReasonKen/PttChrome/issues/53)), in the Android app and mobile browser.
Keep existing menu access.
The mail list and a mail opened from it ([#196](https://github.com/NoReasonKen/PttChrome/issues/196)) stack and exit as the article list and article do (see the page table below).
Desktop layout and other reading surfaces retain their existing gesture behavior.

The drawer contains these five actions in order, using existing same-thread terminology and semantics:

1. Search the current board for the same thread.
2. Open the previous article in the same thread.
3. Open the first article in the same thread.
4. Open the next article in the same thread.
5. Search the current board for the same author.

Search directly from the current article without an editable query prompt.
Search the entire current board, including when the source article came from filtered results.
Same-thread actions must share the existing thread meaning rather than exact whole-title string equality.
Verify the actual PTT protocol before implementation; the two direct search shortcuts require integration beyond relocating existing controls.

## Pages in the stack

Each easy-reading page takes part in the page stack and the gestures as follows.
A page kind added to the stack, or newly made stackable, fills in every column; review checks its row.

| Page | Right swipe | Left swipe | Back and right swipe reveal | Kept alive under | Slides in when opened from |
| --- | --- | --- | --- | --- | --- |
| Easy-reading article | Exits the article | Opens the drawer | The article list or article it was opened from ([#28](https://github.com/NoReasonKen/PttChrome/issues/28), [#73](https://github.com/NoReasonKen/PttChrome/issues/73)), or the poll results or board entry screen it was opened from by its code ([#546](https://github.com/NoReasonKen/PttChrome/issues/546), [#547](https://github.com/NoReasonKen/PttChrome/issues/547)) | Its shortcut search results ([#49](https://github.com/NoReasonKen/PttChrome/issues/49)), articles opened from it by their code, and its animation (動畫, [#300](https://github.com/NoReasonKen/PttChrome/issues/300)) | The article list, article, poll results or board entry screen it was opened from, including when an article code leads to another board |
| Easy-reading article list, including search results | Goes back ([#32](https://github.com/NoReasonKen/PttChrome/issues/32)) | Nothing | The home dashboard or board list it was opened from ([#31](https://github.com/NoReasonKen/PttChrome/issues/31)), or the source article for shortcut search results | Its articles ([#28](https://github.com/NoReasonKen/PttChrome/issues/28), [#33](https://github.com/NoReasonKen/PttChrome/issues/33)), a cross-board article opened by code from the full list, the user query page of an author ([#254](https://github.com/NoReasonKen/PttChrome/issues/254)), the board entry screen (進板畫面, [#292](https://github.com/NoReasonKen/PttChrome/issues/292)), the poll results (投票結果, [#301](https://github.com/NoReasonKen/PttChrome/issues/301)), and the results of a list search made on it ([#303](https://github.com/NoReasonKen/PttChrome/issues/303)) | The home dashboard or a board list ([#36](https://github.com/NoReasonKen/PttChrome/issues/36)), or, for shortcut search results, their source article once they present |
| Easy-reading list search results: `/`, `a`, `Z` and the filters (`A`, `G`, `!`, `S`, Backspace) on an article list ([#303](https://github.com/NoReasonKen/PttChrome/issues/303)) | Goes back | Nothing | The article list the search was made on, at its reading position and selection: the full list, or the results an added condition (增加條件) was made on, one condition per Back. PTT's Left leaves every condition at once (`read.c#read_cmd_quit` → `board_select`), so the previous results' search runs again behind their layer | Their articles and the results of a condition added to them | The article list searched, once PTT shows the verified results. A search that finds nothing, is refused or fails slides nothing; a board jump is no search and drops every search page above the board's list (#298) |
| Easy-reading digest (文摘, Tab), a directory of the board's gem area, and the directories in it ([#325](https://github.com/NoReasonKen/PttChrome/issues/325)) | Goes back | Nothing | The board's list or results it was entered from, or the directory it was opened from, at its reading position and selection, while PTT's Left leaves it. A digest page has a page address, its digest address: the board, then each directory and the item by title, the number it was opened from only where PTT is looked at first. A Back routed to it (after the mailbox, a reconnect or a retry) goes by the board, Tab, then at each level the row of that title (→ into a directory, ⏎ on the item), each step checked; a title gone or on two rows stops the route, and the page stays with the message that PTT did not follow | Its items and the directories opened from it | The board's full list or results (Tab, or 文摘 in More), once PTT shows the digest; a directory's row. A board with no digest slides nothing |
| Digest item, a read-only copy of a post ([#325](https://github.com/NoReasonKen/PttChrome/issues/325)) | Exits the item | Opens the drawer, its actions greyed | The digest or directory it was opened from. The item is brought back by its digest address, never as the post its URL line names; an item reached by f/b has no address | The post its 到原文 opens by the URL line's code | The digest or a directory |
| Smooth-scrolling board list: 原生我的最愛, a class group or a 目錄 folder | Goes back ([#53](https://github.com/NoReasonKen/PttChrome/issues/53)) | Nothing | The board list it was opened from | Its boards' article lists ([#31](https://github.com/NoReasonKen/PttChrome/issues/31)) and the board lists opened from its rows | A board list's row |
| Easy-reading mail list ([#196](https://github.com/NoReasonKen/PttChrome/issues/196)) | Goes back | Nothing | The home dashboard it was opened from, or the article, article list, poll results, board entry screen, digest, digest directory or digest item it was opened from by the inbox's new-mail item ([#325](https://github.com/NoReasonKen/PttChrome/issues/325)), while PTT goes back by that page's route. A page with no route (an item read by f/b, results whose search cannot run again) stays under it too: Back reveals it as a page PTT did not follow, sending nothing for it | Its mails | The home dashboard's mail entrance, or the inbox's new-mail item over an easy-reading article, a board's article list or results, or its digest pages, once PTT shows the list (an empty mailbox slides nothing). From the writing page, the page is left first and the list slides in over the article or list it was opened from |
| Easy-reading mail ([#196](https://github.com/NoReasonKen/PttChrome/issues/196)) | Exits the mail | Nothing: a mail has no drawer, since the article shortcuts (push, thread, author) do not apply to it | The mail list it was opened from, with the mail shown read | Nothing ([#552](https://github.com/NoReasonKen/PttChrome/issues/552)) | The mail list |
| Easy-reading online user list, both views ([#199](https://github.com/NoReasonKen/PttChrome/issues/199)) | Goes back | Nothing | The home dashboard it was opened from, also on `e` and `E` | The user query page ([#199](https://github.com/NoReasonKen/PttChrome/issues/199)), opened over the list | The home dashboard's 線上使用者 entrance, once PTT shows the list. Switching between all users and friends (`f`) stays in place: the same page, no slide, the dashboard still below |
| User query page ([#199](https://github.com/NoReasonKen/PttChrome/issues/199)) | Leaves the page with its App Bar ([#451](https://github.com/NoReasonKen/PttChrome/issues/451); one key for PTT's 請按任意鍵繼續) | Nothing: the page has no drawer | The online user list or the easy-reading article list ([#254](https://github.com/NoReasonKen/PttChrome/issues/254)) it was opened from, at once, with the same card selected; the list is held through PTT's sleep and repaint | Nothing ([#553](https://github.com/NoReasonKen/PttChrome/issues/553)) | The online user list (a card tap or 查詢網友), or an article list (Ctrl-Q or 查詢作者), once PTT shows the query screen |
| Board entry screen (進板畫面, [#292](https://github.com/NoReasonKen/PttChrome/issues/292), [#547](https://github.com/NoReasonKen/PttChrome/issues/547)) | Goes back | Nothing | The easy-reading article list or search results it was opened from, at its reading position and selection. PTT is on the list already, or leaves the screen behind it | Articles opened from it by their code, also on another board; the mail list opened from the inbox. While it is under them PTT is brought to the board's full list; it is always complete. One that a refresh finds animated plays on the same page, and is its text again once another page covers it. One animated from the start keeps nothing under, until [#547](https://github.com/NoReasonKen/PttChrome/issues/547)'s next part: a swipe or Back sends what PTT's screen waits for, and the list is held until PTT shows it again | An article list (`b`, or 進板畫面 in More), once PTT shows the screen. A board without one, or a still one replaced by a poll question, slides nothing: a hint says so |
| Poll results (投票結果, [#301](https://github.com/NoReasonKen/PttChrome/issues/301), [#546](https://github.com/NoReasonKen/PttChrome/issues/546)) | Goes back, also while the results are still being read | Nothing | The easy-reading article list or search results it was opened from, at its reading position and selection. PTT is on the list already, or leaves the results behind it | Articles opened from it by their code, also on another board; the mail list opened from the inbox. While it is under them PTT is brought to the board's full list, never into the results; an unread end is read when Back reveals it | An article list (`R`, or 投票結果 in More), once PTT shows the results. A board without results slides nothing: PTT's message is the hint |
| Animation of an article (動畫, [#300](https://github.com/NoReasonKen/PttChrome/issues/300)) | Leaves the page with its App Bar ([#451](https://github.com/NoReasonKen/PttChrome/issues/451); the key PTT's screen waits for, or none once the animation has ended) | Nothing | The article it was opened from, at once, at its reading position; the article is held until PTT shows it again | Nothing ([#547](https://github.com/NoReasonKen/PttChrome/issues/547)) | An article (`p`, or 動畫 in More), once PTT shows the animation |
| Main view: the home dashboard and the tabs beside it ([#596](https://github.com/NoReasonKen/PttChrome/issues/596), [home-dashboard.md](home-dashboard.md) "Main view") | Shows the tab to the left; nothing on the first | Shows the tab to the right; nothing on the last, nor with the dashboard alone | Nothing: it is the bottom page. On another tab Back shows the first one | Boards opened from it ([#31](https://github.com/NoReasonKen/PttChrome/issues/31)), the mail list and the online user list | Never |

The sheets 文章資訊, 看板資訊 and 我在哪 open over the page shown, as every sheet does: they are no pages and have no row.

With nothing alive below, Back and the right swipe show the dark fallback until PTT shows its next page.
Natively shown board lists and article lists with easy reading off are not stacked pages.

<a id="another-article-in-place"></a>
### Another article in place

A same-thread move, PTT's keys for the article above or below (`b`, `f`) and reading on past an article's end or top put another article in the place of the one shown ([#587](https://github.com/NoReasonKen/PttChrome/issues/587)).
Every page below stays, whatever its kind and board: Back shows at once the page the first article was opened from, an article whose code was tapped, the poll results or a list, and the next Back the page below that one.
The article moved from is no page of its own.
The reader's key marks the move as it goes out (`NavigationStack.leavingInPlace`), for the next article PTT shows only; an article PTT reached any other way starts a new stack.
With nothing later in the thread, an article opened from a list goes back to that list, as PTT does, and one opened by its code stays ([thread-jump.md](thread-jump.md)).

### Article-code jumps

Opening an article by its code from an easy-reading article keeps the source article alive at its current position, including when the jump crosses boards.
Opening a cross-board article from a full easy-reading article list keeps that list.
The jump keeps its source only after verifying the destination and establishing a route to the source.
An article requires a verified board and article code.
A full list requires its board.

System Back, a right swipe, and the return button follow that same route.
They reveal one page immediately, then PTT catches up by reopening the source article by code or by returning to the source list.
The real page takes over at the position the reader has reached on the live layer.
Further Backs reveal further pages and replay their own verified routes in order.
The return button shows on every article whose Back leads to the one the code was tapped in, whether PTT is on the article or not: also after same-thread moves, with nothing later left in the thread, after a far move that failed, over a lost connection, and while a refresh brings PTT back ([#587](https://github.com/NoReasonKen/PttChrome/issues/587)).
A tap then is that Back, at once; the article it shows has the button only when a code opened it too.
If the source article was deleted, the revealed article stays readable over its verified board list.
If no origin can be verified, no layer is added and the usual fallback applies.

The mailbox list opened by the water-ball inbox's new-mail item ([#325](https://github.com/NoReasonKen/PttChrome/issues/325), docs/message-inbox.md) is the same kind of jump page: an easy-reading article stays below it with its board and code, a full article list with its board, and Back reveals that page while PTT goes back by the route.
Other pages open the mailbox list as a new base.

A shortcut search opened from a jump target keeps that article over its jump origin.
Back first returns to the article that ran the search.
Its next Back uses the verified jump route stored with the lower layer, including after the search has cleared the standalone jump history.

## Direction and input ownership

| Starting state | Up/down | Left | Right |
| --- | --- | --- | --- |
| Drawer closed | Browse the article | Reveal the drawer | Retract and exit the article |
| Drawer open | No action | No action | Retract the drawer |

Start from any eligible article-content position, including text, blank space, inline preview images, links, and an embed card (its cover while the video has not started, its title and channel always).
System edge gestures, an open image viewer, editable fields, video controls, a started embedded player, text selection, and another active modal retain their input ownership.
Do not intercept desktop trackpad/browser navigation.

Keep direction undecided and the surface stationary until the finger moves at least 16 CSS pixels from its initial contact, measured as straight-line distance across both axes.
Choose direction from that initial contact to the current point.
Each left/right sector spans 80 degrees: movement must be strictly within 40 degrees of the horizontal axis.
Each up/down sector spans 100 degrees, including the exact boundaries, to favor vertical scrolling ([#135](https://github.com/NoReasonKen/PttChrome/issues/135)).
This shared classification also applies to list swipe Back and drawer closing.
Once an axis or a long press owns the contact, do not transfer it to another axis.
Allow reversals within the horizontal axis.
The confirmation distance keeps small touch-down drift from locking an unintended direction.

Preserve taps and long presses.
A recognized horizontal drag must not also activate its original image/link, a menu action, or a background control.
One contact performs one operation: retracting a drawer cannot continue into article exit without releasing and starting another gesture.
Reversal cancels progress within the selected operation rather than starting a different operation.

## Motion and release rules

After confirming horizontal intent, follow finger displacement one-to-one from the confirmation sample, excluding movement spent choosing direction.
The surface stays at its initial position on that sample so recognition causes no jump.
Release distances below refer to actual surface movement, not total finger travel.
Let W be the article viewport width:

| Operation | Distance required at release | Commit | Otherwise |
| --- | --- | --- | --- |
| Reveal a closed drawer | Reveal more than 0.5W | Settle open at 0.75W | Close |
| Retract an open drawer | Retract more than half its width, or 0.375W | Close | Restore fully open |
| Retract an article | Retract more than 0.5W | Exit the article | Restore the article |

Distance is net panel position at release, not total travel.
Equality does not commit.
The owner accepts that a slow opening drag starting in the left half may run out of screen space before crossing the opening threshold.

A deliberate fast fling overrides distance.
Use the final recent direction and velocity before release, not a whole-gesture average.
Left flings open a revealing drawer or cancel retraction; right flings retract a drawer/article or cancel drawer reveal.
Require intentional movement so contact jitter is not a fling.
Initial movement tolerance, velocity window, fling threshold, and settling timing are implementation-calibration parameters, to be proposed and evaluated with prototype/device feedback without changing these product rules.

## Visual surfaces and geometry

The drawer overlays a stationary article.
Its width is 75% of the article viewport.
Its height is 60% of the available web-page height after excluding the bottom toolbar.
Align it to the right and center it vertically in that area.
Divide height equally among the five actions.
Initially use a 50%-transparent panel background and fully opaque text; allow label wrapping without truncating names.
Detailed colors, typography, and small-screen fit remain visual calibration work within these proportions, not permission to replace them with a scrollable menu.

During article exit, move the article title and content together.
The app-owned bottom toolbar stays fixed.
Under them, the revealed page shows its whole App Bar (an article's board, time and author included) and keeps its own layout until it takes over, however long the route behind it takes and whatever PTT shows meanwhile.
The revealed underlay is the article list the article was opened from, kept alive as a live layer ([#28](https://github.com/NoReasonKen/PttChrome/issues/28)), with a dark fallback when no matching list exists.
Another article that replaces the current one in place (a same-thread move, the next-article card, another article key) keeps that layer as the reader left it, its selection and scroll position still on the article opened from it, with every article read along the way shown as read ([#123](https://github.com/NoReasonKen/PttChrome/issues/123), replacing [#74](https://github.com/NoReasonKen/PttChrome/issues/74)).
Where PTT's selection is does not matter: after a far thread jump, or a jump or next-article pull to an article the layer does not list, Back still reveals the layer as it was left ([#127](https://github.com/NoReasonKen/PttChrome/issues/127)).
The same holds after the article read was refreshed, and after a search from it, whose results reuse the list's session: the real list takes back the page kept with the layer (its rows, board, fill state and reading position).
When the layer shows search results and PTT answers Back with the board's full list instead, as after a board jump made from an article opened from them (a shortcut search sends one), the results' numbers name other articles there: the search that found the results runs again in PTT while the layer stays shown, and the real list takes over once PTT shows the results.
Results whose search the app cannot run again, such as an `S` whose article could not be identified (its code on the full list, its row number in results), give way to PTT's list, as when PTT answers with another page.
Only a page of another board starts a new base.
On Back, PTT's selection is moved back to the article opened from the list by number and checked by author and title; when that article was renumbered or deleted meanwhile, the screen stays unchanged and opening an article runs the usual mismatch check and notice.
While dragging, the layer takes no input.
A page that leaves cannot scroll from the moment it starts to leave (a swipe's horizontal intent, a Back, an entry opened over it, a thread jump's slide) until it is back in place or replaced ([#119](https://github.com/NoReasonKen/PttChrome/issues/119)): a native fling still running on it would outlive it, and the next tap on the page shown would only stop that fling and get no click.
The bottom toolbar also acts on a touch tap when the finger lifts, for a tap that gets no click anyway.
A canceled drag sends no exit command; commit actual navigation only when release accepts the exit.
After release the article stays off screen until the real list is presented: the revealed layer scrolls at once, and the real list takes over at the same reading position once the reader is idle.
The real list carries the layer's rows, so the swap shows nothing new ([#120](https://github.com/NoReasonKen/PttChrome/issues/120)): every row's text, order, selection and scroll position stay as the reader left them, whatever PTT's list shows now, except that the article just read shows as read.
Rows loaded later by scrolling past them, and a refresh, show PTT's current list; opening a kept row still checks it against PTT's list first.
The page stays the layer's until the reader asks PTT for its data anew, which spends the layer ([#125](https://github.com/NoReasonKen/PttChrome/issues/125)): a refresh, marking articles read, a number jump (or a thread move) landing beyond the rows loaded, or a key sent in native mode drops what the layer still had to do and rebuilds the list from PTT.
Scrolling for more rows, opening an article and the list's in-place keys do not; tagging shows PTT's rendering of the tagged row only.
The revealed list can be used from the moment Back is made, before PTT has caught up ([#124](https://github.com/NoReasonKen/PttChrome/issues/124)): a long press on one of its rows opens the context menu at once, for that row and without the article's items or paste.
A tap on a row, and a menu action that goes through PTT or the list (blacklisting the author, marking read up to the row, marking a board read), is remembered with the progress bar showing; the last one wins, and it runs once the real list takes over, on the same row found by identity (its row identity, with its number telling apart look-alike rows such as deleted articles), or gives a notice when that row is gone.
A tap that opens an article, a board, a folder or a class slides that page in at once, blank, over the revealed page ([#540](https://github.com/NoReasonKen/PttChrome/issues/540)), as a tap on the real page does; see "A page opened before PTT has followed" below.
Copying and the other menu items run at once.
A refresh (pull, toolbar or F5) replaces the remembered action and refreshes the real list once it takes over, at PTT's position instead of the layer's.
A handoff PTT does not follow drops a remembered action, which its message says too (see the end of this paragraph).
When PTT's answer to Back lists articles newer than the newest the list holds, a brief text-only notice "有新文章" shows once for that page, for the stack notice duration ([#128](https://github.com/NoReasonKen/PttChrome/issues/128)); detection sends PTT nothing, and search results and the home dashboard never show it.
←, system Back and the toolbar's ← reveal the layer the same way when it exists.
A Back made while PTT still answers an earlier one shows the next lower page at once, its live layer or the dark fallback, and PTT follows the Backs in order in the background ([#125](https://github.com/NoReasonKen/PttChrome/issues/125)): each page PTT passes on the way is sent the next Back as soon as it shows, unseen, and a tap or a remembered action on the page shown runs once PTT has caught up.
A Back after a remembered action that opens something (a row, a code link, a search, a sheet with PTT's answer) gives that action up and stays on the page; after one that opens nothing (a refresh, a menu action, a number or unread jump, a reading key, a comment) it leaves the page ([#540](https://github.com/NoReasonKen/PttChrome/issues/540)).
What was given up goes without a word, except a comment or a mark read, which a message names as not sent or not run.
A Back on the bottom page, or over the dark fallback, sends nothing more.
A swipe right on the revealed page is such a Back too: the page and its App Bar slide away over the page that Back shows, without waiting for PTT, and a released swipe that does not commit leaves the page as it was; the real page does not take over during the swipe.
A committed swipe counts as its Back the moment it is released: a Back or another swipe made while it still slides away reveals the page below the one it revealed, so no Back is lost.
Local reactions on a revealed page never wait for PTT ([#119](https://github.com/NoReasonKen/PttChrome/issues/119)): screens PTT draws meanwhile do not end a swipe in progress; a swipe left on a revealed article opens its drawer at once; and the toolbar keeps the page's own buttons, its panels and keypad opening at once.
The search dialog opens at once with the revealed page's search kinds, and the board kind opens no native prompt behind it meanwhile; only the search submitted from it waits for the real page and then goes out once.
Share on a revealed article whose post is known (its URL line was read, or the shortcut search that left it looked up its code) shares at once, within the tap, and asks PTT nothing; otherwise it waits like any other action.
The controls in the page follow the same rule ([#471](https://github.com/NoReasonKen/PttChrome/issues/471)):
an image on a revealed article opens the viewer at once and a link to a web page opens it at once, also on a page PTT did not follow or kept over a lost connection.
The viewer stays open while the real article takes over from the layer; closing it shows the article where the reader left it.
Neither touches an action already remembered.
A tap on an article code (AID) link, on an embed card's cover or on the dashboard's 「更新」 is remembered like a tap on a row: the link by its article code and board, the card by its video's URL, and each runs through its usual entry point (`StackReadingLayer.tapOf`, `StackArticleLayer.openTapped`, `HomeDashboard.refresh`).
The revealed page does not change meanwhile: the video starts in the real article, since one started in the layer would start over at the take-over.
Where PTT did not follow or the connection is lost, no take-over is near, and a video needs nothing from PTT: it plays in the revealed page itself, also one tapped before (`StackReadingLayer.openHere`), until the reader leaves the page or refreshes it.
A code link tapped there is not kept and the message is repeated; 「更新」 on a dashboard PTT did not follow retries, as a pull does, and once the reader has closed the connection alert it reconnects.
A drawer action, a toolbar action and a keypad key that go to PTT wait for the real page with the progress bar showing; keys made one after another all run, in order, and any other action replaces the remembered one.
A comment or a mark read replaced so is named as not sent or not run; the same mark read made again is one request.
← from the keypad or toolbar is a Back made meanwhile, even while PTT is still busy reopening the page.
When PTT answers with a different page than the revealed one, or gives no answer within 5 s, PTT did not follow ([#346](https://github.com/NoReasonKen/PttChrome/issues/346)): the revealed page stays shown, a message says so, the event is logged as a bug, and every layer below it is kept.
A remembered action is dropped, and that one message says so too: 「PTT 沒有回應，剛才的操作未執行，重新整理以重試」, or 「PTT 沒有跟著回到這一頁，…」 when PTT answered with another page. It names a comment or a mark read that was lost.
PTT is not on the page shown, so nothing guessed is sent for it: a tap, a key or a menu action on it sends PTT nothing and repeats the message.
A Back still reveals the next layer below at once, and sends nothing either, since PTT's own Back from a screen it was not verified on may not lead to that layer; that layer is in the same state, with the same message.
A Back from the last layer, with none below it, lets PTT's own page take over.
The message points to pull-to-refresh as the retry ([#347](https://github.com/NoReasonKen/PttChrome/issues/347)): a pull (or the toolbar's refresh or F5) on the stalled layer brings PTT to the layer's page address through the page route (`NavigationStack.retryStalled`, `Handoff.retry`, with the progress bar showing), then refreshes the page with PTT's current data; the layer then leaves the stalled state, taps work again, and the real page takes over as after a normal Back.
A layer with no page address yet (a board list, search results, a digest item read by f/b, an article without a proved code, whose message says to open it again), or a route that does not arrive (the article is gone, PTT refuses a step, no answer), keeps the layer, the message and every layer below it.
A Back made while the route runs shows the next layer below and ignores the route's result.

Back is made the moment a swipe is released past the threshold, or a Back key is pressed, and the revealed page takes input from then on, while the page left is still sliding away ([#459](https://github.com/NoReasonKen/PttChrome/issues/459)).
PTT's Back is sent once the page left is off the screen.
Until then:

- A tap on the part of the revealed page that shows acts when the finger lifts, on what the finger went down on, wherever the slide is by then.
  It is remembered like any tap on a revealed page, also when PTT never answers.
- A long press, a scroll, a pull to refresh, the toolbar, the keypad and physical keys work on the revealed page.
  A menu opened there does not hold up PTT's Back.
  The App Bar is the exception: it still belongs to the page left and slides away with it, until the last of it is off the screen, also when a busy phone draws the slide late ([#543](https://github.com/NoReasonKen/PttChrome/issues/543)).
- Another swipe right, or another Back, leaves the revealed page for the page below it.
  The first page left stays on top until it is off the screen.
- Taps and long presses on the page sliding away do nothing.
- When PTT leaves the page being left for another screen, its Back would lead elsewhere: none is sent, and the revealed page stays as one PTT did not follow (above).
  The page left does not come back.

A page that slides back into its place after a short swipe, and the loading page of a failed open sliding out, end their slide at once when the page that shows is touched or a Back is made; that input counts.

A link opened in the app (`#Board/AID`) is not a Back, although the browser reports both the same way (`history_back_guard.js`).
A page or sheet that holds PTT leaves for it first, by its own way out, and the linked article opens over the page below ([deep links](deep-link.md)).

An in-session disconnect keeps the stack ([#348](https://github.com/NoReasonKen/PttChrome/issues/348)): when the page shown has a page address and a live layer below it (an article or a full article list opened over kept pages, or a Back still being answered), the reader stays on that page under the connection alert with every layer below it, with no message.
A Back meanwhile reveals the next layer at once and sends nothing.
After Reconnect, once PTT has drawn its first screen of the new connection, PTT's login screens (a duplicate-login question, a wrong password) slide in over the kept page as the top page, the way a page opened over it would, with every kept layer still below.
The whole screen then looks as an ordinary login does: the App Bar reads PTT, the toolbar has only its always-present buttons, there is no comment bar, and nothing of the kept page shows anywhere, until the login page has slid away.
Sliding in and away, the login page is the whole area between the bars, opaque, with the login screen frozen as drawn; only its edge moves over the kept page.
They take the reader's input, and Back does nothing meanwhile.
A login that fails or is cancelled leaves them on top, the kept layers below, until a later login completes.
Once PTT reaches its main menu, the login page slides away as a Back reveals a layer, showing the last login screen that sat still, frozen as drawn (never the native main menu; blank when no login screen sat still), exposing the kept page; PTT is then brought to that page's address behind it through the page route, with the progress bar showing, and the real page takes over as after a normal Back.
With no login screen to show (an automatic login straight to the main menu), the kept page simply stays.
Every page kept over the reconnect is routed from then on: a Back to it reveals it at once and brings PTT there by its address, because PTT's own ← no longer leads there in the new session (a list is reached with its cursor on the article opened from it, by that article's code).
The list that then takes over is its layer as shown, as after a normal Back: its rows, push counts, marks and scroll stay, only the article just read reads as read, with no rebuild from PTT's rows and no wait; a retry by pull still refreshes it to PTT's list now.
A tap or other action on a page being routed waits for the route, as for any Back.
A page whose address is unknown, or whose route does not arrive (the article was deleted, the board no longer opens, no answer), behaves like a layer PTT did not follow (above).
A second disconnect while PTT is being brought keeps everything for the next reconnect.
An article whose code is not known yet has no address, and stays all the same ([#587](https://github.com/NoReasonKen/PttChrome/issues/587)), opened from a list or by its code: the reader goes on reading it, a Back shows the pages below, each brought by its own address, and a refresh of it, a comment or any action that needs PTT says that it has to be opened again.
PTT can rest on its main menu under such a page, and the home dashboard stays away until the reader leaves it (`NavigationStack.keepsPageOverMain`, asked by `HomeDashboard._judge`): a page kept while PTT is not on it, the main view aside.
What the dashboard does as it shows (the favorites read, the new-mail mark) runs then.
Logout, any other page with no address (search results, a digest item read by f/b), a mail, an active search trail (its recovery rebuilds the searches), a page with no live layer below it (a single page, a board list, the dashboard), and reload or app reopen keep the reconnect resume of [reading-record.md](reading-record.md).

The same stack continues one level up ([#31](https://github.com/NoReasonKen/PttChrome/issues/31)): a board opened from the home dashboard or from a board list (board-list smooth scrolling) keeps that page alive under its article list.
The dashboard's layer is a second render of the dashboard view over the same controller state, and the real dashboard stays hidden until the swap; a board list's layer re-renders its last frame like an article list's.
A board list shown again from its layer stays as the reader left it ([#122](https://github.com/NoReasonKen/PttChrome/issues/122)): the real list that takes over keeps the layer's rows, selection and position instead of merging PTT's answer, and only the visited board's unread mark changes, from whether its newest article was read; a refresh replaces the rows with PTT's current ones.
When PTT's answer marks another board it holds unread or read differently, the same "有新文章" notice shows once.
←, system Back and the keypad ← on that article list slide it away over the revealed page with the same handoff, and the dashboard takes over at its own reading anchor.
A board tapped on the revealed page opens after the swap, found by name; a board that is gone gives a notice.
A board opened through the search sheet at home stacks the same way ([#224](https://github.com/NoReasonKen/PttChrome/issues/224)): the dashboard is copied when the sheet opens, before its board search shows PTT's board-select prompt, and the board slides in over that copy as the reader submits it, as from a dashboard button, while PTT's prompt takes the name; a search that is closed, fails or names no board keeps no copy.
A board reached any other way, such as a board jump from an article list, reveals neither page.
A board list opened from a board list's row, such as a class group or a 目錄 folder, stacks the same way: it slides in over that list, and Back from it reveals the list at once.
The class root (分類看板, [#229](https://github.com/NoReasonKen/PttChrome/issues/229)) is shown through board-list smooth scrolling: the dashboard is copied before the entrance key is sent and the class root slides in over that copy, so an edge swipe or Back from the class root reveals the dashboard at once; an entrance that fails or times out keeps no copy.
A class's list and a board opened from a class root row both stack over it.
A board row names no board, so the layer is named after the board that opens, and Back from that board's article list reveals the class root.
A class whose group announcement (a pause screen) shows before its list keeps its entry: the announcement is answered and the list slides in over the class root.

A right swipe on an easy-reading article list ([#32](https://github.com/NoReasonKen/PttChrome/issues/32)) or a smooth-scrolling board list ([#53](https://github.com/NoReasonKen/PttChrome/issues/53)) goes back the same way, with the article's recognition, one-to-one movement, 0.5W threshold, fling and cancellation.
It reveals the page below the list, or the dark fallback when there is none; the fallback stays until PTT shows its next page, whichever it is.
A list has no drawer, so a left swipe does nothing.
The article horizontal-gesture preference controls the list swipe too.

Opening an article, or a board from the dashboard or a board list, is the same motion in reverse ([#36](https://github.com/NoReasonKen/PttChrome/issues/36)): the new page slides in from the right over the page it is opened from, which shows beside it as the same live layer, while the bottom toolbar stays fixed.
Until PTT answers, the new page shows only the existing loading state.
Its content appears with PTT's answer, whether that is the article, the board's article list, a board's entry screen or another page; an open that never reports an outcome shows what PTT shows after the handoff bound.
A failed open, including PTT showing that page again, slides the new page back out over that page, with the existing notice.
With article-list easy reading off, a board's article list is not stacked and opens as before.
Back or a new contact on a page PTT has answered ends its slide in place.
A swipe right begun then leaves that page, also where the finger comes down beside the page's edge, on the strip it has yet to cover: what the finger is on is looked up once the page is in its place.

**A page opened before PTT has followed** ([#540](https://github.com/NoReasonKen/PttChrome/issues/540)).
A tap on a revealed page's row or board while PTT still follows the Back slides the page in at once, blank, as a tap on the real page does.
It waits for PTT twice, first for the Back and then for the open, and does not move in between; the reader sees one wait.
Only a page the reader can expect comes in so: an article from an article list, a board, folder or class from a board list, a board or 分組討論區 from the dashboard.
A row that opens nothing, a code link, a user, a mailbox and a digest directory have the progress bar only.
`Handoff.action.opens` is the one record of it: `ArticleGestures.syncAhead` brings the page in for a remembered action that opens a page and sends it back out when that action is replaced or dropped.

| During the first wait | The reader sees |
|---|---|
| Back, or a swipe right on the blank page | the page slides out and the page below stays, as it was; PTT is sent nothing for the open and goes on following |
| a second Back | the page below leaves too, at once, also while the blank page still slides out |
| the row is gone, or refused, once PTT is there | the page slides back out with the notice of that open |
| PTT gives no answer within the bound (5 s), or another page | the page slides back out over the page PTT did not follow, and one message says that and that the action did not run |
| PTT is several pages behind | one blank page until PTT has followed every Back |
| the connection is lost | the page slides back out, the open is dropped with its notice, and the page below waits for the reconnect |
| another remembered action, or a dialog opened from the toolbar | the page slides back out; the last choice wins |
| the page left still slides away | that page leaves first, then the blank page comes in |

On a page PTT did not follow, no blank page comes in: the message says so, until a retry or a reconnect is bringing PTT there.
Once the open has started, the page is the one described above, and the rules below apply.

The loading page stays for as long as PTT answers, however slowly; 4.5 s in which PTT sends nothing end the open ([#446](https://github.com/NoReasonKen/PttChrome/issues/446)): it slides out over the page it was opened from, which stays the reader's page, held with a message whatever PTT shows late ([#494](https://github.com/NoReasonKen/PttChrome/issues/494), [board-note-skip.md](board-note-skip.md)).

A Back while a page opened from a board list (a board, a 目錄 folder, a class group or a 分類看板 root row) still loads ([#450](https://github.com/NoReasonKen/PttChrome/issues/450)) shows that board list again at once, as its live layer, whatever PTT is doing: the blank page slides back out, the open sends nothing more of its own (no Enter after the Back; a board's notes, pause screen and poll question are still answered with their checked keys), and PTT follows once the open settles.
With no Enter sent PTT never left the list, and nothing is sent; once PTT shows the opened page and its session presents it, PTT's own Back from that page is sent; an open that fails, or PTT silent for the handoff bound (5 s), leaves the board list as a layer PTT did not follow, with its message.
Meanwhile taps on the revealed list are remembered and further Backs reveal the pages below, as during any Back; nothing of the board left (its poll hint, the board list's busy or timeout message) shows over it.
A Back while a board opened from the home dashboard still loads ([#452](https://github.com/NoReasonKen/PttChrome/issues/452): a 好讀我的最愛 button, a 最近看板 button or a board chosen in the search sheet) shows the dashboard again at once, the same way: the keys that entered the board are already sent, so PTT opens the board (its notes answered with their checked keys) and PTT's own Back is sent once the board's article list is presented, or the open fails and the dashboard stays as a layer PTT did not follow; a name chosen in the search sheet and not yet typed into PTT's prompt is cancelled on that prompt instead (Ctrl-C, only while the prompt shows), and PTT is back at the main menu.
The board left is not counted as a visit in 最近看板, and nothing of it (its failure notice, a busy message) shows over the dashboard.
A Back while an article opened from an article list (the full list, search results or a pinned ★ row) still loads ([#453](https://github.com/NoReasonKen/PttChrome/issues/453)) shows that list again at once, the same way, with its rows and top row as the reader left them: an Enter not sent yet is never sent, and PTT, still on the list (its cursor maybe moved to the row), needs nothing; an article PTT opens all the same (the Enter already sent) is left with PTT's own Back once it is drawn, and the list stays as the reader left it, its row still unread, until the reader refreshes it (PTT then lists that article read); an open that fails after its Enter, or PTT silent for the handoff bound, leaves the list as a layer PTT did not follow, with its message.
Nothing of the open (its busy message, its failure notice) shows over the list.
The entry uses the article settle duration, to be calibrated on the device.

A swipe right on a page still loading is that same Back ([#455](https://github.com/NoReasonKen/PttChrome/issues/455)), wherever the Back key leaves the open: a page opened from a board list, a board opened from the dashboard, an article opened from its list, and the next article opening under its veil, which moves with the page.
It follows the exit's recognition, one-to-one movement, 0.5W threshold, fling and cancellation, with the page left beneath; there is no drawer.
A drag begun while the page still slides in takes the page from where it is, and its release is judged by where the page is, not by how far the finger went.
One begun beside its edge, on the strip that still shows the page beneath, is a drag of the page sliding in too.
The open goes on untouched while the finger is down, and the page moves only with the finger:

| Meanwhile | Under the finger | Released short | Released past the threshold |
| --- | --- | --- | --- |
| PTT has not answered | The loading page, or the veil | Slides back; the open goes on and the page opens normally | The Back key's leave: the page left shows at once, PTT follows once the open settles |
| PTT answers | The opened page's content, where the finger holds it | Slides back, open | An ordinary Back from the opened page, which counts as visited |
| The open fails, or PTT is silent for 4.5 s (at a board's entry screen too, #494) | The loading page, with the open's notice | Slides out over the page it was opened from, as any failed open | The same |
| The next article's open fails | The article read, held, with the notice | Slides back, held | Back from the held article |

A second contact, a canceled touch, a size change or another modal lets the page go as a short release does.
A finger that moves up or down first, or rests past the long-press time, does nothing, and a Back key pressed with a finger on the page is not held up by it.
分組討論區 opened from the dashboard is left the same way ([#474](https://github.com/NoReasonKen/PttChrome/issues/474)).

A loading page at the tap hides PTT's delay, so it is for the steps readers make often and whose result they can expect (an article, a board, a class or folder, 分組討論區, a board chosen in the dashboard's search); an open used less, or whose result is hard to foresee, keeps the page it starts from until the result is there, and the result then slides in.
Those are 開信箱 and 線上使用者 from the dashboard, where a Back meanwhile cancels the open and the dashboard stays ([home-dashboard.md](home-dashboard.md), #474), and the inbox's new-mail item ([message-inbox.md](message-inbox.md)).
Searches, the digest, board jumps and gem directories ([#475](https://github.com/NoReasonKen/PttChrome/issues/475)) and jumps from an article ([#476](https://github.com/NoReasonKen/PttChrome/issues/476)) show no loading page: the page they start from stays until their result slides in.

Suspend background interaction once a panel drag is recognized and while the drawer is open.
Enable menu activation only after it settles open; a fresh touch during the opening animation completes that animation immediately so the first intentional tap is accepted.
The original drag release cannot activate a shortcut.
Shortcut labels have a cyan underline to distinguish them from article text visible through the panel.
Tapping any space outside the shorter panel, including above/below or to its left, closes it without passing the tap through.
System Back and Escape also close the drawer.
Closing without navigation preserves article reading position.

During synchronization after Back, hardware and key-panel keys follow the revealed page's easy-reading key policy.
Search and jump inputs can open immediately.
Their submissions and the ordered queue of terminal keys belong to the page that received them, and run only when that page takes over.
Returning again discards its pending keys.
Overlays and editable controls retain their own keyboard input.

## Interruption and resizing

- Touch cancellation or a second contact restores the pre-drag state without applying ordinary release/fling rules.
- An already open drawer adapts to rotation or available-area changes.
- A size change during an active drawer drag cancels it and closes the drawer without exiting the article; a size change during an article exit drag, or while the article slides back, puts the article in its place without navigation.
  Once Back is made, a size change does not undo it: the revealed page adapts to the new size.
- The kept list layer survives height-only changes, such as a mobile browser showing or hiding its address bar while the article scrolls.
  A width change (rotation) re-renders the kept layers from their stored frames at the new width, so the next exit still reveals them ([#35](https://github.com/NoReasonKen/PttChrome/issues/35)).
- Leaving the original article closes the drawer and invalidates any ongoing drag.
- Keep Android system bars and system edge navigation under platform ownership.

## Search backtracking

Retain at most eight recent search origins; discard the oldest on overflow.
Store lightweight article identity, query/context, and reading-position metadata, never complete article buffers or a chain of recursive navigation callbacks.

For article list -> article A -> search results -> article B, exiting B first returns to its results, revealed at once like any article list ([#33](https://github.com/NoReasonKen/PttChrome/issues/33)).
An article shortcut search keeps the page stack ([#49](https://github.com/NoReasonKen/PttChrome/issues/49)): A stays alive under its results, so the next Back reveals A at once at its reading position, with the inline previews the reader saw, while search backtracking reopens it by its article code, and Back from A reveals the list it was opened from, at A's entry.
Neither way shows PTT's native screen ([#83](https://github.com/NoReasonKen/PttChrome/issues/83)): while the search runs, A covers the screen under its own App Bar until the easy-reading list presents the results, which then slide in from the right over A the way an opened page does; the cover goes at once when PTT shows the results natively, or once PTT has been silent for 4.5 s without the list being presented; when PTT goes silent before the results, A stays held with a message, and a refresh opens it again by its code ([#446](https://github.com/NoReasonKen/PttChrome/issues/446)). The reopened A takes over from its layer only once easy reading has paged it to the layer's reading position, or after the handoff timeout.
The reopened article keeps the live layer's content and reading position while it [compares PTT's copy](#comparing-a-revealed-article).
Nested searches unwind the same way, one level per Back; results rebuilt by search backtracking take over from their revealed layer.
Every stacked page keeps its live layer until Back leaves it, however deep the stack ([#375](https://github.com/NoReasonKen/PttChrome/issues/375)); only a page with nothing below it, such as one recovered after a reopen, has no layer to reveal ([#345](https://github.com/NoReasonKen/PttChrome/issues/345)).
A search that fails, finds nothing or returns to A without results keeps no layer of A, and a revealed source that is gone or cannot be reopened stays shown over the verified board list PTT stopped on, with that notice ([#121](https://github.com/NoReasonKen/PttChrome/issues/121)): no key reaches PTT, a comment on it is not sent, with the notice 「無法確認原文，推文未送出」, and the next Back removes it to show that list without sending anything.
A comment made on a revealed source before PTT has reopened it is remembered, the last one winning, with the progress bar showing, and sent once the real A takes over; a handoff that times out drops it with a notice that it was not sent.
The remembered action is the stack's, not the comment's, so other actions made on a revealed page can share it.
Results reconstructed by recovery are a new base with no lower page ([#35](https://github.com/NoReasonKen/PttChrome/issues/35)).
Reopening aims for the previous reading position without requiring identical pixel offsets.
The reopen goes through the same machinery as resuming after a disconnect, but shows only the search's own notices, never that resume's wording.

If a source article is deleted or cannot be located reliably, stop on its verified board list and explain; never open a guessed replacement.
Only that source's origin is consumed: the older origins remain, so the next Back from that list continues with the parent's results.
Rebuilding a level's results needs its source only when the query does: an author search still rebuilds from the known author when its source is gone, while a same-thread search, which reads the source's own header, stops on the board list instead.

The search trail is scoped to one board and compares board names case-insensitively, as PTT does.
Clear it when the user switches boards, starts another list search (a search key on a list or a search-sheet submission), or returns to the main menu.
Keys pressed inside an article, such as PTT's in-article text search `/`, are not list searches and keep it.
Retain it through disconnection, reload, and app close/reopen on the same device, with a 12-hour validity window aligned with the existing open-resume mechanism.
Do not sync it to the cloud.
Temporary intermediate screens during automatic reconnection, including its main menu and board entry, are not user board switches.

After recovery, validate the restored board and article/search context before reactivating the trail.
Matching a board name alone is insufficient.
If validation cannot establish the context, keep the trail inactive and explain instead of applying it blindly.
Recovery from known search results automatically reconstructs the saved query before reactivating the trail; the next Back returns to its source directly.
The query must match the one saved with that trail, and reconstruction must land on verified results.
Recovery from a result article whose identity is unknown retains the full-board fallback, where Back rebuilds the results.
Search-result reconstruction follows the shared [search recovery contract](article-search.md#recovering-search-results), including local storage, supported filter chains, and safe failure behavior.

Reuse existing article identity, reading-position, serialized navigation, and resume machinery.
The owner permits improving the existing resume implementation when a concrete benefit is established; a speculative rewrite is not required.

### Comparing a revealed article

Back reveals the kept rows immediately.
After PTT reopens the source, compare from the saved PTT page two pages before the reading position through the saved page two pages after it, bounded by the pages the layer has.
Save PTT's file-line positions with their rendered row offsets while accumulating the article so a wrapped line cannot move the comparison to another place.
If the nearby rows match, hand over the article and release actions that were waiting to send keys.

Continue to the end in the background, then seek to the start and compare the remaining prefix.
Keep one request in flight.
A PTT action gets the wire after that reply, and comparison can resume when the same article still owns it.
Leaving or refreshing discards the old comparison.
Scrolling, opening the comment bar, typing and highlighting a commenter are local and remain available in both phases.

The comparison frames do not enter the renderer or the new-comments record.
If the kept article was complete, only verified appended comments appear behind its new-comments marker.
If the kept article was partial, reaching the last kept rows requests the continuation.
A changed or shortened copy keeps the original rows and shows a refresh notice.
If a PTT page cannot be aligned reliably, stop the comparison and keep those rows.

## Completion and failure

Permit one search/navigation operation at a time and reject duplicate starts.
With no search results, return to the source article and show a notice.
On failure, restore safely if possible; otherwise stop on the verified screen and explain, without repeated automatic retries.

## Acceptance coverage

The owner accepted these on the installed Android app through #12–#17, except rotation; exceptional paths such as eight-entry eviction rely on the automated coverage below.

Installed-Android rotation acceptance moved to [#18](https://github.com/NoReasonKen/PttChrome/issues/18): the owner reports that rotation exits article easy reading.
Automated viewport checks do not establish that this underlying device behavior is fixed.

- Real touch input from different starting positions, links, and previews; ordinary tap, long press, vertical scrolling, selection, and pinch remain functional.
- Both sides and exact equality of all distance thresholds; deliberate fast flings, slow release after an earlier fast segment, and final reversals.
- No operation chaining, click-through, duplicate navigation, or input leakage while dragging/open/searching.
- Correct moving surfaces, panel proportions, opaque readable labels, fixed bottom toolbar, and static-list/dark exit underlays.
- Open-state resize adaptation, drag interruption, second contact, system Back, and article changes.
- All five actions, whole-board search from filtered origins, no results, failure, deleted origins, nested return, and eight-entry eviction.
- Persistence and context validation after disconnect/reload/reopen, expiry, user board switches, and no cloud-history synchronization.
- Related offline/adverse coverage and Android device checks for gesture conflicts and perceived responsiveness.
  Live PTT runs still require an explicit request for that run.

## Implementation notes

`article_gestures.js` owns each contact across the article and its separately mounted drawer, using the existing named modal source and sheet-dismissal registration for background gating, Escape and system Back.
`article_horizontal_gesture.js` supplies direction locking, net displacement and release decisions independently of DOM mounting.
The current calibration is 16px radial direction-confirmation tolerance, a separate 10px drawer-tap tolerance, a 100ms velocity window, 0.65px/ms fling speed and 180ms settling; a stationary release contributes to the velocity window so a pause does not preserve an old fling.
`navigation_stack.js` keeps the page stack (`page_stack.js`) for every level and the live layer of each lower page; features reach it only through `core.navigationStack`, created before the gestures and alive for the whole session ([#140](https://github.com/NoReasonKen/PttChrome/issues/140)).
The handoff is its own object (`stack_handoff.js`), started as Back is made: its legs and follow sends, timers, remembered action and layer bindings, closed when the real page takes over.
What PTT's Back waits for (the slide, an open still settling, PTT's screen) is a list of steps given to `Handoff.waitFor`.
A deleted search source kept shown is `stack_kept_source.js`.
Each lower page is a live layer: `stack_list_layer.js` renders an article list's or a board list's last frame with a second instance of the screen renderer, and `stack_home_layer.js` renders the home dashboard a second time over its controller's state.
A page raised over the one beneath it is a `SlidingPage` (`sliding_page.js`), which slides by itself or, held, only follows a finger: `StackEntry` (an opening page) and `OpeningPage` (`opening_page.js`, the article a next article opens on, with its covers) hand their surfaces to the exit as a Back leaves them (`ArticleGestures._leaveDragged`, #455).
What follows a slide runs through `afterTransition` (`transition_end.js`, #543), never by a timer of the slide's length alone: a transition starts with the first frame painted after it is set, so on a busy phone that timer can be due while the page still shows on its way.
A slide still under way then is waited for, 360 ms at most; one that never ends is put at its end.
The search sheet's board search at home (`board_search_bridge.js`) holds that copy as the pending page from the sheet's opening (`ArticleGestures.holdHomeLayer`) and, as the reader submits, names the board and starts the entry with the open's `OpenOwner` (`enterHomeLayer`, #452); once PTT's prompt is gone the board-search hold (#190) ends at once, handing the screen to the entry instead of waiting for the list.
The copy made from the sheet's effect renders in a later task, since React cannot render from an effect.
A list layer keeps its page in one object (`stack_list_page.js`): the frame it renders, the article list session's own page and the articles read above it; the real list takes the page over from there on Back.
An article layer saves and restores the terminal view's accumulation, easy reading's state and the new-comments marker through their own snapshot and restore methods.

One hidden list layer per terminal keeps its DOM connected with its scroll position already prepared.
It remains transparent, inert, hidden from assistive technology and unavailable to pointer input; a drag reveals it without reattaching the list or synchronously restoring its scroll position.
`prepare()` parks the next list after entry, a canceled drag or a nested Back handoff.
Preparing another list detaches the previous hidden list; ordinary `hide()` only detaches, and never replaces the prepared list.
Other retained layers stay detached.
Destruction removes the prepared DOM, disconnects its observer and releases its renderer; later calls cannot revive that layer.
A layer's renderer and its React roots (inline previews, hover preview, the home dashboard copy) are released in a microtask, after the code that discarded the layer: layers are discarded from whatever reacts to the page PTT shows, such as the home dashboard's layout effect, and React refuses to unmount a root while it renders.

The prepared list observes width and font changes, including geometry that settles after the window resize event.
Height-only article changes, such as opening the keyboard, do not re-render the hidden list.
List-card geometry uses the same `mobileFillLayout` and viewport-height rule as the real list, rather than the article's smaller box.
A width or font change updates the copied rows, viewport and reading anchor; keyboard-only positioning is applied before reveal.
Horizontal stack animation is excluded from the stored list position.
Rows shifted above the App Bar are clipped on the layer so they cannot paint over or intercept input intended for its heading.
Blink phases belong to displayed screen roots and the color-helper preview, leaving parked lists outside both blink detection and phase changes.

The list layer is rendered by the same renderer with the same declared sizes, so it keeps the original text size, including Android system font scaling.

The Android WebView can start a fling after a fast exit even when it filters out horizontal scroll updates.
The next contact stops that fling, and Chromium can consume its long press before the page receives a context-menu event ([fling controller](https://chromium.googlesource.com/chromium/src/+/HEAD/components/input/fling_controller.cc)).
At the end of a committed horizontal Back, the page asks a supporting Android host to stop the old fling with `WebView.flingScroll(0, 0)` twice: at the release, as the lower page opens to input, and at the end of the slide, because the release can arrive before WebView starts the fling.
The second request is left out once the reader has touched the lower page, whose fling it would stop.
Native vertical scrolling and selection continue using the browser's usual gesture handling.

After horizontal intent is recognized, a non-passive single-contact `touchmove` handler cancels native scrolling as well.
It is bound only to the eligible mobile article surface and its drawer, rather than the whole application.
Canceling `pointermove` alone does not cancel native panning ([Pointer Events specification](https://www.w3.org/TR/pointerevents/#the-touch-action-css-property)); a diagonal opening fling can otherwise leave native momentum that consumes the next tap.
Undecided contacts, vertical scrolling and multiple contacts retain their native behavior.
Real-touch coverage includes a diagonal fling released without the distance tests' stationary hold, followed by a single backdrop or shortcut tap.
A tap stopping native momentum may receive no browser click.
Drawer shortcuts and the backdrop therefore act when a tap's finger lifts and suppress a click that still follows; keyboard activation keeps the click handlers.
A debug recording traces each contact, click and settle on the drawer (`articleGestures.*`).

`article_shortcut_search.js` owns identity capture, the serialized search and Back routing; `search_trail.js` holds the pure trail transitions and `search_trail_storage.js` the local storage.
Author search reuses native `a` semantics (case-insensitive substring matching), sent only after the native author prompt is recognized.
Same-thread search uses native uppercase `S`, which takes the selected header's normalized subject (`read.c` `read_cmd_search_title`, `ask_filter_predicate`; `common/bbs/search.c` compares subjects case-insensitively); no client-side title normalization is used.
Both capture the source reading bookmark before entering native mode, resolve its AID through `AidNavigation.resolvePostAid` (dismissing the information box only after a Q response) and select it in the full board list with `AidNavigation.selectArticle`, leaving any previous subset first.

A digest item ([#325](https://github.com/NoReasonKen/PttChrome/issues/325)) is a read-only copy of a post in the board's gem area (`gem.c`'s pager), with no thread or author search on its board: the drawer's actions keep their places, greyed.

The fast keystroke route ([#86](https://github.com/NoReasonKen/PttChrome/issues/86)) skips those round trips where the app knows PTT's state.
PTT reads typed-ahead keys in order and never discards them, so keys that do no harm wherever they land go together: same-author search sends `←a` and same-thread search `←S`, one round trip each, against the article list Left returns to.
The author id waits for the verified `搜尋作者:` prompt, because its letters are list commands anywhere else (`y` reply, `E` edit, `X` comment, `d` delete).
The fast keystroke route is taken only when the AID is known without Q, the pager footer proves plain reading (pmore's movies take Left themselves), and the page stack shows the article opened from its board's full list, whose caption `文章列表` it recorded (`NavigationStack.fullListBelow`); same-thread search also needs the stack to have followed PTT's selection to this article.
Results, other boards, legacy captions and unknown footers take the verified keystroke route.
Rules taken from pttbbs can go stale, so each misfire stays harmless: an `增加條件` prompt (Left returned to results) is left empty, which cancels it, and the verified keystroke route runs from the list; no prompt at all (an empty list, or `a` meaning nothing there) stops visibly without ever sending the author id.

Results proven by their caption are taken over by the easy-reading list on the verified landing frame, without the resume probe's quiet wait (`releaseExternal({ landed })`, `ListSession.endExternalNavigation`), when the search was submitted with PTT's cursor off every entry: from the author prompt, or `←S` from the pager.
The landing cursor was then parked by the results.
Two cases keep the quiet wait, which guards a response that settles before its cursor moves (`RESUME_QUIET_MS`): native `S` sent from the list on the verified keystroke route, and the legacy caption, which cannot tell results from the full list.

Rebuilding a query resets PTT's cursor to the newest result, so the trail never reopens an article inside reconstructed results: a reopened source stays in the full board list, its next Back resubmits the parent query, and the Back after that reopens the parent by AID.
Missing identities never fall back to an article number.
Empty searches restore the source with a notice; unknown screens stop visibly without blind retries.
While the easy-reading list shows cards, Back judges results versus the full list from the list session's own board and numbering space, because its background fill keeps rewriting the terminal behind the cards.

Recovery follows only reconnect resume (`reconnect_resume.js`), never a board name.
When the connection closes after login, the trail is suspended with the resume plan; when the page is hidden or closed, it is stored beside the resume snapshot under the local key `pttchrome.searchTrail.v1`, outside the preference document.
Startup reads it once and deletes it; expired or damaged records are dropped silently.
A suspended trail ignores every screen until that plan's own resume transaction ends, and reactivates only on exactly its stored target (`search_trail.recovered`): the same verified AID with the same author and title, reconstructed results for a saved query target, or the full board list for fallback targets.
Articles reopened by AID are remembered by `aidNavigation.currentPostAid`, so a later interruption resumes the article itself.
Anything else leaves the trail inactive with `articleShortcutSearch_recoveryInactive`; logout, and the reader cancelling the return countdown (#314, #315), clear it silently.

Coverage: `tests/unit/article_horizontal_gesture.test.js` (release boundaries), `tests/unit/search_trail.test.js` (bound, transitions, expiry and validation), `tests/unit/search_trail_storage.test.js` (local-only storage), and complete-app offline replay with real touch through `tests/e2e/helpers/article_gestures.js` and `tests/e2e/helpers/article_shortcut_search.js`: `mobile_article_gestures`, `mobile_article_exit`, `mobile_article_shortcut_search`, `mobile_article_thread_search`, `mobile_article_nested_search`, `mobile_article_search_recovery` and `mobile_article_search_fast_keystroke_route` offline specs; list search results over their list ([#303](https://github.com/NoReasonKen/PttChrome/issues/303)) in `tests/unit/stack_list_search.test.js` and the `mobile_stack_list_search` offline spec.
A swipe on a loading page (#455) is in `tests/unit/stack_entry.test.js`, `tests/unit/opening_page.test.js`, the `mobile_loading_swipe_back` offline spec and the `loading_swipe_back_open_another` usage test.
After a reload the browser's own Back can traverse an older back-guard entry, so reload cases use the keyboard Back.
Platform edge gestures, perceived responsiveness and installed close/reopen require Android device acceptance.
