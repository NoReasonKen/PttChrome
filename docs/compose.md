# Replying, posting and mail (compose)

Easy reading's entrance for replying to an article and posting a new one (#208), and for writing and answering mail (#230).
The reader writes the text on PttChrome's own
writing page while PTT sits idle; on send, PttChrome answers each of PTT's prompts and types the text into PTT's editor. PTT's
native prompts and editor never show. This is the long-comment model (`docs/long-push.md`): **probe, write, send**.

Read this before changing `src/js/compose_*.js`, `src/components/ComposePage/**` or an entrance that calls `core.openCompose`.
The PTT side (every prompt, its rows, each refusal) is in issue #208's first comment, derived from upstream pttbbs and confirmed
by the owner's recordings of one post and one reply on the Test board. The mail side is from upstream `mbbsd/mail.c`
(`m_send`, `mail_reply`, `mailbox_reply`, `hold_mail_prompt`) and has no owner recording yet. The upstream screens themselves
are the `compose_*` scenes of `docs/ptt-src-screens.md` (`compose_mail_*` for mail).

## File map

| File | Responsibility |
| --- | --- |
| `src/js/compose_screen.js` | `classifyComposeScreen(rowTexts)`: pure recognition of every screen of the reply, post and mail flow, matched by row role and text (prompts sit at fixed rows 19-22 or at b_lines-1, not on the last row of a tall terminal) |
| `src/js/compose_kind.js` | The compose kinds (`reply`, `post`, `mail`, `mailReply`): `isReplyKind`, `isMailKind` and each kind's i18n keys (page title, refused, failed, done), used by the session, the flow, the controller and the page |
| `src/js/compose_flow.js` | `composePlan`, `nextComposeKeys` (the answer at each screen), `abortKeys` (the way out of each screen), `FLOW_FAIL` |
| `src/js/compose_quote.js` | `QuoteReader` (PTT's quote read from PTT's editor: margins, paging, the `~` end), `quoteKeys`, `editorView` |
| `src/js/compose_text.js` | `toEditorKeys` (local text to the editor's keystrokes, dropped characters, wrapped lines), `replyTitle`, colour marks, line limits |
| `src/js/compose_draft.js` | Local drafts (`pttchrome.compose.drafts.v1`) |
| `src/js/compose_session.js` | `ComposeSession`: `probe` / `start` / `cancel` / `reset` over the shared `CommandQueue`; the reading-record entry and the article hold |
| `src/js/compose_controller.js` | `ComposeController`: the entrance (`open(kind)`, which picks the compose kind from the page shown), the modes the React layer shows, the reader's messages (`composeMessage`) |
| `src/components/ComposePage/index.jsx` | The writing page (full screen on the phone, a large dialog on desktop) |
| `src/components/ComposePage/ComposeLayer.jsx` | The page, the progress overlay and the notice, rendered from the controller's snapshots; mounted beside the other app dialogs (ContextMenu) |
| `src/js/pttchrome.jsx` | `this.compose` / `this.composeController`, `App.openCompose(kind)`, the footer button in `onFunctionKey`, `onClose` reset |
| `src/js/reading_record.js` | The `compose-reply`, `compose-post`, `compose-mailReply` and `compose-mail` rows (`docs/reading-record.md`) |
| Switch | Easy reading (`enableEasyReading`): compose is an easy-reading behaviour with no switch of its own |

## Entrances

Every entrance calls `core.openCompose(kind)` (`App.openCompose` → `ComposeController.open`) with what the reader asked for,
`reply` or `post`. The page shown decides the **compose kind**: `reply` over an open mail is `mailReply`, `post` over the
mailbox list is `mail`; otherwise they stay `reply` and `post`. `true` means the compose screens took the action, or refused it
themselves with an error-level hint and sent nothing (below); `false` means nothing was done and the caller keeps its own route.

`open` works out the target first (the page the kind starts from), and only then judges the wire. No target (the digest, a
native pager, another page, no compose layer mounted, compose already shown) is `false` even while the wire is busy, so the
caller keeps its own route. With a target, `open` handles two cases itself and returns `true`:

- **Busy**: another sequence holds the wire (`serializedOpHint(core)` non-empty, or the compose session is busy). The hint is the
  `serializedOpHint` text, else `composePage_busy`.
- **No board name on a post**: the list's title row has no board name (`boardNameFromKey` is null). Every such board would share
  the draft key `post:`, so the writing page does not open; the hint is `composePage_noBoardName`.

| Entrance | Kind | Where it is caught | When `openCompose` declines |
| --- | --- | --- | --- |
| `y` `Y` `r` `R` in an easy-reading article | reply | `easy_reading.openReplyCompose` from `_leftoverKey` (keyboard) and `noteTextInput` (IME text, not a paste) | PTT's own reply route (`enterNativeRoute`) |
| `y` `Y` `r` `R` in an easy-reading mail | mailReply | `easy_reading.openReplyCompose` from `_leftoverKey` (`articleLeftoverKey` answers `mail-reply`) and `refuseText` (IME text and the input helper's text, `term_view.refusesHelperText`) | Refused there with the unsupported-key message; never PTT's mail reply screens |
| The article footer's `(y)回應` button (`(y)回信` over a mail) | reply / mailReply | `App.onFunctionKey` → `EasyReading.openReplyCompose(bytes)` | Over an article the button sends its key as before; over a mail it is refused with the unsupported-key message |
| Mobile toolbar reply (回信 over a mail) | reply / mailReply | `mobile_toolbar.openToolbarCompose` from `MobileToolbar.sendAction` | The button sends its key, which takes the key's route: PTT's own reply over an article, the unsupported-key message from `easy_reading.openReplyCompose` over a mail |
| Mobile toolbar post (寫信 over the mailbox, `postMail`) | post / mail | Same | The button sends `Alt-P`, which list easy reading's `compose-post` refuses with the unsupported-key message (an article list and the mailbox alike) |
| `Ctrl-P` over an easy-reading article list or the mailbox list | post / mail | `list_session` key class `compose-post` | Refused with the unsupported-key message |

With easy reading off the toolbar's buttons send their keys (PTT's own screens, as everywhere with easy reading off).

Not an entrance:

- **List `y`** (reply to the article under the cursor) stays refused, and so do the mailbox's `y` `Y` `R`. The probe and the
  quote fetch start from the article or mail, and its identity is taken from its header (see below); neither exists on the list.
- **Group mail**: a mail sent to several people (`FILE_MULTI`) is answered to its original sender only (`r`); sending to the
  group is not offered.

`ComposeController.open` declines when there is no compose layer mounted, a compose screen is already shown, the session or
another serialized operation holds the wire (`serializedOpHint`), or the page is not one the kind starts from:

- **reply** (`replyTarget`): an easy-reading article of a board (`articlePresented`), not a mail, and
  `aidNavigation.readingBoard()` proves PTT's pager is in READING. The request carries the board, the AID when the post's
  URL line names this board, the title, the author and the article's rows as easy reading holds them (its accumulated page).
- **post** (`postTarget`): easy reading is switched on (`enableEasyReading`) and list easy reading presents a board's full
  article list (`listSession.aidJumpBoard()`: active, not search results, the digest, the mailbox or the user list). Not
  `view.useEasyReadingMode`: that is set when an article opens in easy reading and stays latched, so it is false on a list
  reached before any article.
- **mailReply** (`mailReplyTarget`): an easy-reading article that is a mail (`easyReading._readingMail()`: opened from the
  suspended mailbox list). The request carries `recipient` and `author` (the id on the header's 作者 line, its case kept) and
  `title` (the mail's subject; the page proposes `Re: ` + subject). PTT itself fills the recipient in (`mail_reply`).
- **mail** (`mailTarget`): easy reading is on and list easy reading presents the mailbox list and takes a command
  (`listSession.mailboxPresented()`). The request is `{ kind: 'mail', recipient: '' }`; the reader types the recipient.

## Flow

```
entrance → ComposeController.open(kind)
  probe     ComposeSession.probe: the entry key, PTT's first answer, back out
              refused  → notice with PTT's own words                         [end]
              allowed  → categories (post) / the mail destination (reply)
  writing   ComposePage: the wire is idle, the draft is saved on every change
              cancel / Back → (text? asks) → idle, draft kept or discarded                               [end]
  sending   ComposeSession.start: every step checks the screen, then sends
              done     → hint, draft cleared, PTT on the article list         [end]
              cancel   → back to the page on its draft
              failure  → notice; "Back to editing" reopens the page on its draft
```

`ComposeController` modes: `idle`, `probe` (progress overlay over the article or list), `writing`, `sending` (progress overlay;
the page stays mounted underneath) and `notice`. While any of them is shown the modal source `compose` is held
(`App.setModalOpen('compose', true)`), so terminal input belongs to the compose screens.

Each session step is one `CommandQueue` command: send the keys, wait for a settled frame that differs from the one they were sent
on, classify it, ask `compose_flow` for the next answer. Completion is read from the screen, never from timing. The step times out
after 5 s without a new frame (12 s hard cap, plus 2 s per KB while the text is typed). There is no `Ctrl-L` and no queue probe:
a stray key in PTT's editor is text in a public post, so a timeout is a failure.

### Probe

Before the writing page opens, the session asks PTT whether the reader can write here, so a refusal costs no typing:

| Kind | Sent | Allowed when | Learned | Way back |
| --- | --- | --- | --- | --- |
| reply | `y` (for every reply key) | The destination prompt offers the board; or PTT offers the author's mailbox instead (see below) | `mail`: PTT offers the author's mailbox; `mailOnly`: the reply can only be mailed, and why | `q⏎` → PTT's article list → `⏎` opens the article again (no-reply offer: `n⏎` → the list → `⏎`) |
| post | `Ctrl-P` | The category prompt (or the title prompt, on a board without categories) | The board's own category labels, read from the prompt | `Ctrl-C` (no category) → `Ctrl-C` (empty title: `do_post_article` gives up) → the list |
| mail | `Ctrl-P` | The recipient field (`【站內寄信】`, `m_send` checked `PERM_LOGINOK`) | Nothing | `Ctrl-C` (empty recipient: `m_send` gives up) → the mailbox list |
| mailReply | `y` (for every reply key) | The title question under `【回  信】`, or the group mail's r/a/q question | Nothing | Title question `Ctrl-C` → quote question `Ctrl-C` → editor `Ctrl-Q`, `y` → `取消。` banner, space → the mailbox list → `⏎` opens the mail again (group mail: `q⏎` → the list → `⏎`) |

A reply the board will not take but PTT offers to mail to the author (#324) still opens the writing page, with its
destination fixed to the author's mailbox (`mailOnly`):

- `noReply`: a board with replies closed (`BRD_NOREPLY`), where `bbs.c#do_reply` asks
  `很抱歉, 本板不開放回覆文章，要改回信給作者嗎？ [y/N]`;
- `boardBlocked`: a reader who may not post on the board, whose destination prompt offers only
  `▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？`.

Any other answer is a refusal: PTT's own words when it showed them (`refused`, `closedReply`; for a mail reply
`無法回信。`, `取消寄信。` or the re-registered author's confirmation), `notAllowed` when PTT went straight back to the list
(`do_reply`'s silent permission checks, a group board), or `unknownScreen`. Nothing is typed into any field during the probe.

### Writing page

- **On the page**: send, cancel, title, text and a compact tools row under the text box (small buttons): for a reply, one 引用 menu button
  (引用 or 全部引用); the colour helper; image upload (the existing feature). The send options are not on the page.
- **Send options at send time**: send (or `Ctrl+Enter`) first runs the checks that block sending (empty title or text, too many
  lines), then opens a confirm step: a bottom sheet on the phone (as tall as its contents, at most 85% of the screen, scrolling inside beyond that), a modal on desktop. It holds the post's category (the board's
  labels, none included; the chosen label shows as the title's prefix), the reply destination and the signature, with "Send now" (primary) and "Back to editing". The values stay saved in
  the draft and are preselected the next time. `onSend`'s payload does not change.
- **Reply destination**: PTT's three, in its order (`do_generalboardreply`): 看板 (`F`), 只寄作者信箱 (`M`) and 看板與作者信箱
  (`B`). The two with the mailbox are offered only when PTT offered the mailbox (`mail` from the probe); a saved mailbox choice
  falls back to the board otherwise. With 只寄作者信箱 the reply is a mail (`mail.c#mail_reply`), so the sheet also offers
  自存底稿 (keep a copy, off by default), and the done hint and failure title say 回信.
- **Mailbox only** (`mailOnly` from the probe): the page shows a note under the title saying why the reply goes to the author's
  mailbox (the board does not accept replies, or the reader cannot reply on it) and naming the author; it folds away with the
  title while typing. The sheet shows the destination as fixed text, with no choice, and a saved draft's destination is sent as
  the mailbox.
- **Focus at open**: a post with an empty title opens on the title (the soft keyboard pushes the page, so the title would be out
  of view otherwise). A reply, or a post whose restored draft has a title, opens on the text.
- **Colour helper**: desktop opens the existing floating input helper (colours, symbols, emoticons). On the phone a compact panel
  is docked under the text box, above the keyboard (the page already ends there): text/background toggle, bold, blink, reset,
  close, and a scrolling row of the 16 swatches. A tap inserts the same code the desktop helper builds
  (`ContextMenu/colorCommand.js`) at the caret; presses on the panel and the tools keep the focus (pointer and mouse down are
  default-prevented), so the keyboard stays up. Bold uses the bright half of the palette (the code's `1;`); the background has
  only the 8 dark colours, so swatches 9-16 are off in that mode. Left out on the phone: the symbol and emoticon tabs, the
  preview and the combined foreground and background code.
- **Opens with no quote**: a new reply or mail reply opens with an empty text and no question; a restored draft opens as it was
  saved. The quote is PTT's own, never built locally (see "PTT's quote" below). PTT's normal quote (`Y`) is fetched in the
  background as the page opens, so the 引用 menu under the text box (one button, a menu of 引用 and 全部引用; the extra tap gives the fetch more time)
  usually inserts it at the caret at once. While the phone keyboard is up the tools (the menu, its items, the colour and
  upload buttons) keep the text box's focus, so the keyboard stays up; with it down a tap on them takes the focus and the
  insertion does not give it back, because Android brings its keyboard up for any tap while a text field has the focus and
  for a focus() after any tap. The menu opens where it fits above the keyboard: the APK's keyboard covers the page without
  shrinking the visual viewport, so its `--vv-kb-inset` is kept out of the menu's room. An item chosen
  before the fetch finishes shows 「正在跟 PTT 拿引文…」 and inserts at the caret on arrival; the reader may write meanwhile, and
  Send stays off until it is in. A failed fetch shows the reason with retry and 不引用. The whole article (`All`) is fetched only
  when its item is first chosen (never at open: it would hold PTT's command queue for another editor round trip).
  Send with no item chosen is never held for a quote.

- **Mail**: a new mail has a recipient field (a PTT id: a letter, then letters or digits, 2-12 characters, checked before
  sending) above the title, and opens on the first empty one of recipient, title and text. A mail reply shows its recipient
  read-only and has the reply's quote tools. The send step offers 自存底稿 (keep a copy in my mailbox,
  off by default, saved in the draft) instead of the category or destination.

### PTT's quote (stage 2)

Right after the probe opens the writing page of a new reply, the session runs the reply again in the background
(`ComposeSession.fetchQuote`): `y`, `f⏎`, `y⏎` (keep PTT's title), `y⏎` (quote) or `a⏎` (all), reads the editor
(`compose_quote.QuoteReader`), then leaves without saving: `Ctrl-Q`, `y`, space, `⏎` back to the article, with the probe's
anchor check. The Y quote is fetched at once; All only when the reader asks for it (a second run). A mail reply's run is the
same without the destination (`y`, [`r⏎` for a group mail], `y⏎`, `y⏎` or `a⏎`), and ends with `⏎` on the mailbox list. A
mailbox-only reply fetches through the mail to the author: `y⏎` at the no-reply offer, or `m⏎` at a destination prompt without
the board, then the same title, quote and leaving steps, and `⏎` back to the article.

- **Reading**: each row shows 79 columns from `edit_margin`. While a row shows text in its last column, the cursor moves past the
  edge (`Ctrl-A`, Up/Down, Right) so the editor shows the next margin (72, 144, …); the views are stitched, dropping the `?` and
  `<` pfterm draws for a wide character cut at an edge. Then `Ctrl-A Ctrl-F` pages until a row that is exactly `~` shows the end.
  ANSI, phone or raw mode fails with `quoteUnreadable`.
- **Latency**: 8 round trips for a quote that fits one screen (4 in, 4 out), plus one per further screen (10 for three screens)
  and one per margin move on long lines.
- **Cancel and send during a fetch**: cancelling the page leaves PTT first (mode `leaving`); a Send during a fetch (the
  background `Y` fetch the reader never asked to wait for) cancels it cleanly, then sends. `ComposeSession.reset()` drops the run on a
  disconnect. The reading record and ArticleHold cover the run as they do the probe.
- **Title**: a reply starts with `Re: ` and the article's subject (`replyTitle`, as `bbs.c#do_reply_title`).
- **Colour codes** are kept as the ESC character and shown as a `␛` mark; there is no coloured preview yet.
- **Checks before sending**: characters PTT cannot draw are listed and left out (`toEditorKeys.dropped`), lines PTT will wrap are
  counted, and a text over the line limit cannot be sent.
- **Soft keyboard (phone)**: the keyboard floats over the page, so the page is exactly the visible area, `100dvh` minus
  `--vv-kb-inset`, and never reaches above the screen top. The action bar stays at the top and the text box fills the rest
  (no autosize, it scrolls inside), so the caret line stays visible. While the keyboard is up (`--vv-kb-inset` above 0) and the
  text has the focus, the title folds away (with the title focused nothing folds); they return when the keyboard goes down or the focus leaves the
  text. `--vv-kb-inset` is written by `App._onVisualViewport` from the visual viewport and the APK's native keyboard height
  for any focused field, not only the terminal keypad's button, and does not change the terminal geometry. Desktop keeps the
  autosized box.
- **Cancel asks first**: cancel, Back and Escape on a page with text show a dialog: keep the draft (close; primary), discard the
  draft (`clearComposeDraft`, close) or keep editing. Back or Escape inside the dialog is keep editing. An empty text closes at
  once.
- `Ctrl+Enter` (`⌘+Enter`) sends, as in the long-comment box. A tap outside the page does not close it; cancel or Back does.
- **The inbox's bell** ([#325](https://github.com/NoReasonKen/PttChrome/issues/325), docs/message-inbox.md): the page covers
  the App Bar, so the water-ball inbox has its own bell in the page's action row, beside Send. Its new-mail item leaves the
  page first through the page's own cancel (`ComposeController.leaveThen`: the snapshot's `leaveAsked` counts these asks and
  the page runs its cancel on each), so a page with text asks as above; keep editing drops the tap (`keepEditing`). Once the
  page has closed (mode `idle`, after `leaving` when a quote fetch was running) the mailbox list opens from the article or
  list the page was opened from. A send, a notice or a disconnect drops it.

### Send: the answer at each screen

`compose_flow.nextComposeKeys` answers every prompt **explicitly**. PTT's defaults depend on the reader's last choices (the
signature) or on the board, so an Enter for a default could send something the reader did not choose.

| Screen | Answer | Why |
| --- | --- | --- |
| Reply destination | `f⏎` (board), `m⏎` (the author's mailbox only) or `b⏎` (board and mailbox) | Fails with `mailNotOffered` / `boardBlocked` when the option is missing |
| No replies on this board, mail the author? | `y⏎` when the destination is the author's mailbox | Otherwise fails with PTT's words (`noReply`) |
| Mail recipient | The id, then `⏎` once the field reads exactly that id | Anything else in the field, or a second mismatch, is `recipientRefused`. PTT's own refusals of the id (no such user, mailbox full, refused) are banners passed through |
| Group mail (r/a/q) | `r⏎` | The original sender only |
| Re-registered author, daily mail fee | Fails with PTT's own words (`refused`) | The reader decides outside the flow; nothing is confirmed or paid for them |
| Category | The label's number and `⏎`, or `⏎` for none | The number is the label's position in the board's own list read by the probe |
| Title / new title | `Ctrl-Y`, then the whole title; `⏎` only once the field reads exactly that title | `vgetstring`'s `Ctrl-Y` clears the field PTT prefilled (the category prefix, the old title). A second mismatch means PTT cut or refused it (`titleRefused`) |
| Keep the reply title? | `y⏎` when PTT's proposed title is ours, else `n⏎` (then the new-title field) | |
| Quote the original? | Always `n⏎` | The quote the reader wanted is in the text already; PTT's would come twice |
| Editor, before typing | Checks insert mode, auto-indent off, cursor at 1:1 and an empty text, then types the whole text | Anything else would shift or mix the typed lines (`editorNotReady`, nothing typed). Lines are joined with Enter, each ESC is typed as `Ctrl-U`, tabs are expanded |
| Editor, after typing | Waits until the status line's line number reaches the text's line count, then `Ctrl-X` | Fewer lines means PTT did not take all of it (`textIncomplete`) |
| Save menu | Checks the notice names the expected target (post, reply, reply plus mail, mail for both mail kinds and a reply to the author's mailbox), then `s⏎` | `wrongTarget` otherwise. From here the post cannot be taken back |
| Quote-ratio warning | Fails with `tooMuchQuote` | The reader trims the quote on the page; PTT's editor is left |
| Signature | The chosen number, `0` or `x`; for "as last chosen" the default PTT shows, typed explicitly | PTT's default is the reader's last choice |
| Result, pause | Space | |
| Keep a copy (自存底稿) | `y⏎` or `n⏎`, as the reader chose | Never PTT's default, which follows the reader's own flag |
| Mail sent (信件已寄出) | Space | |
| Back on a list after the result | Done | |

PTT's own refusals on the way (`noReply`, `closedReply`, `reservedCategory`, a `refused` banner) end the run with PTT's words.
Any screen the flow does not expect is `unknownScreen`: nothing is sent there.

### Leaving PTT's flow

After a probe, a cancel or a failure, the session leaves PTT's flow screen by screen with `compose_flow.abortKeys`, asking again at
each screen (at most six steps):

| Screen | Keys |
| --- | --- |
| Reply destination | `q⏎` |
| No replies on this board (offers mail) | `n⏎` |
| Closed post confirmation | `n` |
| Category, reserved category, title, new title, keep title, quote, mail recipient | `Ctrl-C` (an empty field: no category, or no title, which ends the post; no recipient, which ends `m_send`) |
| Group mail question | `q⏎` |
| Re-registered author, mail fee, keep a copy | `n⏎` |
| Editor | `Ctrl-Q`, then `y` at its confirmation |
| Save menu | `a⏎` |
| Quote-ratio warning | `e⏎` (back to the editor, then `Ctrl-Q`) |
| Refusal banner, not saved, pause, result, mail sent | Space |
| Anything else | Nothing: the session stops there |

The longest way out, a mail reply probed or cancelled from its title question (title question, quote question, editor, its
confirmation, the `取消。` banner), takes five steps, within the cap.

The overlay's **Cancel** flushes the step in flight and leaves this way. It is disabled once PTT reached the save menu
(`SAVED_SCREENS`, which include the mail's keep-a-copy question and its sent banner) and while leaving.

### Back on the article, and the reading record

`bbs.c#do_reply` always returns to the article list, also when the reply is refused or left; `mail.c#mail_reply` likewise
returns to the mailbox list (the mail is closed), and `m_send` starts and ends there.

| Outcome | Where the reader lands | Reading record |
| --- | --- | --- |
| Reply sent | PTT's article list, its cursor on the replied article; list easy reading presents it, and the reply is at the list's end (a reply to the author's mailbox only adds nothing to the list) | `compose-reply` done: no restore |
| Reply probed, cancelled or failed (PTT on the list) | The session sends `⏎` to open the article again, checks it is the same one (`long_push_anchor.articleAnchor`: author and title from the header), and the reading record puts the reader back on their row | `compose-reply` cancel/fail: the article's origin row |
| The reopened article is another one | Stops on the list with `articleMoved` | |
| Post sent | The list at the row the reader had selected and the viewport they saw (#366); the new article is at the list's end | `compose-post` done: the list's origin |
| Post probed, cancelled or failed | The same | `compose-post` cancel/fail: the list's origin |
| Mail reply sent | The mailbox list (PTT's cursor on the mail answered); list easy reading presents it | `compose-mailReply` done: no restore |
| Mail reply probed, cancelled or failed | The mail opened again with `⏎` and checked by author and title, as for a board reply; `articleMoved` when it is another one | `compose-mailReply` cancel/fail: the mail's origin row |
| New mail sent | The mailbox list at the row the reader had selected (#366) | `compose-mail` done: the list's origin |
| New mail probed, cancelled or failed | The same | `compose-mail` cancel/fail: the list's origin |

PTT ends a post or a new mail on its list at its own cursor (`getkeep`), and the list's own reading moves that cursor (page
fills, pinned syncs), so before `Ctrl-P` the session parks it on the reader's selection (#366): `_prologue` takes
`ListSession.parkPosition()` (the selection; a pinned selection parks where the list refresh parks, the first row in view,
`reading_record.landingCursorNum`), in PTT's numbers (the held list's minus its offset, #359, since the list returns
rebuilt at PTT's numbers), as the bookmark's list and calls `beginExternalNavigation({ park: true })`, which queues
`<number>⏎` (`park-jump`) first. The rebuild then lands on that row and the reading record's restore
(`listRecordMatches`) puts back the viewport. PTT's page often does not reach the reader's viewport yet (the rows above
it are read in a page later), so the rebuild draws nothing until it does: the screen keeps the list as the reader left
it, and the first frame drawn is the one at the reader's place (`ListSession.holdsForViewport`, at most 1.5 s, then
PTT's page is shown and the restore follows as before). Drawn at once, the list showed PTT's page and moved to the
reader's place a moment later, both when the post page opened and after the post. A reply parks nothing: PTT's cursor is on the article replied to. A park that
fails lets the sequence run from where PTT's cursor is, and the list returns to PTT's page instead. Guarded by
`compose_session.test.js` "the list a post or a new mail returns to", `list_session.test.js` "parking PTT's cursor" and the
offline `mobile_compose_post_return`.

When the last frame a step verified is PTT's article list or mailbox (every post and new-mail outcome, a sent reply), the
session releases the list
sessions with `landed` (`reading_record.releaseExternal({ landed: true })`), so list easy reading presents that frame at once.
Waiting for the idle resume probe would leave PTT's own list on the grid in between, which the native grid guard catches (the
same rule as the board switch, #262).

A new mail holds PTT's frames under the mailbox list as a post does (`ComposeSession.holding`). While the session runs, the article stays on screen (`ArticleHold.run('compose')`, #209), easy reading's native mirror and the
list sessions are parked (`_enterFunctionMode`, `beginExternalNavigation`). At the end, a failure the client names itself (other
than a cancel) holds the article with `composePage_held`; PTT's own refusal, a cancel, a probe answer and a post that is out
release it.

## Drafts

`compose_draft.js` replaces PTT's temporary files. Drafts live under their own localStorage key, `pttchrome.compose.drafts.v1`,
outside `pttchrome.pref.v1`: they are what the reader wrote, not preferences, and never travel with cloud sync or a settings
export (the same rule as the long-comment draft).

- One draft per target: a reply belongs to its article (board and AID, or the title when the AID is unknown), a post to its
  board, a mail reply to its recipient and title (`mail-reply:<recipient>:<title>`), and there is one new-mail draft
  (`mail:`, the recipient stored in it). The 20 most recent are kept.
- Saved on every change (no debounce), with the page's choices (destination, category, signature, a mail's recipient and
  keep-a-copy).
- Cleared only when the text was sent. Cancelling keeps it unless the reader discards it in the confirm dialog; a failed send and a lost connection keep it; the page says when it opened on a
  draft and offers to discard it.

## Failure reasons and messages

The session reports reasons, not sentences. `composeMessage` shows PTT's own words when PTT gave them (`source: 'ptt'`), else
the client's sentence `composePage_reason_<reason>`. The notice names the source; its title follows the compose kind (無法回文 / 無法發文 / 無法寫信 / 無法回信, and
likewise for a failed send and the done hint). After a failed send the notice offers "Back to editing", which reopens the page
on its draft.

| Reason | Source | When |
| --- | --- | --- |
| `noReply`, `closedReply`, `reservedCategory`, `refused` | PTT | PTT's own refusal screens, its words passed through |
| `notAllowed` | client | PTT went back to the list without asking anything |
| `noResponse` | client | A step timed out |
| `screenChanged` | client | The step in flight was flushed by something else |
| `articleMoved` | client | The article (or mail) opened again is not the one replied to |
| `mailNotOffered`, `boardBlocked` | client | The chosen reply destination is not offered |
| `titleRefused` | client | PTT cut or refused the title |
| `recipientRefused` | client | The mail's recipient field does not hold the id typed (empty id, or PTT changed it) |
| `editorNotReady`, `textIncomplete` | client | PTT's editor was not empty and in insert mode, or did not take every line |
| `wrongTarget` | client | The save menu's notice is not the expected kind of post |
| `tooMuchQuote` | client | PTT's quote-ratio warning |
| `unknownScreen` | client | A screen the flow does not know |
| `cancelled` | client | The reader stopped it (no notice: back to the page) |
| `disconnected` | client | The connection closed with text written (`ComposeController.reset`) |

While a key sequence is on the wire, `compose.active` swallows the reader's keys with `composePage_busy`
(`serialized_op_gate.js`), and `compose.busy` keeps easy reading's auto-paging, the back-pause hold, the board-note skip, the
help menu and article comparison from sending anything.

## Limits

- **The large-post limit is not known before the editor**: `largeBoard` is always `false`, so every board gets
  `MAX_EDIT_LINE` (2048 lines) even where PTT allows 32000 (the Test board among them).
- **A quote line whose column (margin + 78) is a space**, on a window where no other line reaches that column, looks ended there
  and the rest of it is lost; telling the cases apart would take a key per line.
- **The signature is chosen by number** (0 none, 1-9, random, or PTT's last choice) at send time, and PTT appends it. Inserting
  the signature text into the editor is a later slice: PTT shows signatures only at the save-time prompt.
- **Left out**: sending to a group mail's whole group, PTT's raw repost
  quote mode, templates, block operations and search inside the text, phone and table input, and a coloured preview.
- **A reader who may not send mail**: `m_send` without `PERM_LOGINOK` ignores `Ctrl-P` and draws nothing, so the probe ends as
  a step that timed out (`noResponse`), not with PTT's words.
- **A held failure over the mailbox or a mail** asks for a pull-to-refresh (`composePage_held`). The pull and the toolbar refresh are offered
  while held, and the hold is retried before the mail refusal (`screen_refresh.target()` returns `article-retry`, which
  `ArticleHold.retry()` answers by releasing the hold and presenting what PTT shows, sending no key); the mailbox and a mail
  themselves still have no refresh (`docs/easy-reading-list.md`).
- **Mail is source only**: no owner recording of the mail screens yet; the mail fee and re-registered-author prompts are
  matched from upstream text only.
- **Source only**: the quote-ratio warning did not appear in the owner's recordings (short texts); its handling follows the
  upstream source.

## Tests

- Unit: `tests/unit/compose_screen.test.js`, `compose_flow.test.js`, `compose_text.test.js`, `compose_draft.test.js`,
  `compose_session.test.js` (the session against the upstream scenes, `compose_mail_*` included: an answer only for the keys
  the scene sent),
  `compose_controller.test.js` (`leaveThen` included), `compose_page.test.jsx`, `compose_layer.test.jsx`.
- Upstream screens: the `compose_*` scenes of `tools/ptt-src-screens` (`docs/ptt-src-screens.md`), fixtures under
  `tests/unit/fixtures/ptt_src_screens/`.
- Offline e2e: `tests/e2e/offline/mobile_compose.offline.spec.js` replays those scenes behind the stub WebSocket, answering a
  send only when it equals the scene's next keys: a reply from the toolbar through every reply screen, a post from the list
  toolbar with a category (the new article in the list afterwards), a post from a list reached before any article, and `y`
  in the article cancelled from the page. `tests/e2e/offline/mobile_mail_compose.offline.spec.js` does the same with the
  `compose_mail_*` scenes: a new mail from the mailbox toolbar, a mail reply from the toolbar with PTT's quote and a copy
  kept, and `y` in a mail cancelled from the page (the mail opened again).
  `tests/e2e/offline/mobile_compose_author.offline.spec.js` replays `compose_reply_author` and `compose_noreply`: a reply sent
  to the author's mailbox only from the send sheet, and a board with replies closed whose page says why and mails the author.
  All three replay through
  `tests/e2e/helpers/compose_scene.js`. The native grid guard judges every frame on `offline-mobile`, so a native screen
  showing fails the case.
- Leaving the page for the inbox's new-mail item (keep the draft; keep editing):
  `tests/e2e/offline/mobile_inbox_mail_jump.offline.spec.js`.
- The native reply route that remains (a board article whose page declines): `er_function_mode.offline.spec.js`, with
  `openCompose` declining. The mail entrances (keys, footer, toolbar, `Ctrl-P`) and their refusals: `list_keys.test.js`,
  `easy_reading_leftover_key.test.js`, `easy_reading_text_input.test.js`, `mobile_toolbar.test.js(x)`.
