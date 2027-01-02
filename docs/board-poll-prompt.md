# The dormant poll prompt (#416)

When a board runs a poll, PTT asks its poll question as the reader enters the board.
Easy reading declines that question for the reader (晚點再說) and shows the board's
article list, with a hint that the board runs a poll
([board-note-skip.md](board-note-skip.md), "The poll question"). That is the owner's
decision of 2026-12-18. Polls are rare, and finishing a full easy-reading vote would cost
far more than it gives.

Before that decision, the branch had built an easy-reading prompt for the question and
pages for the vote. That code is kept in the repository, **dormant**: nothing the app runs
imports it. `tests/unit/board_poll_prompt_dormant.test.js` fails if a module outside
`src/js/board_poll_prompt/`, or a spec that runs, imports from that folder. This document
lists everything that belongs to the prompt, how to turn it back on, and what was left
unfinished.

## What it did

- **The prompt.** It took the new board page's place, in place of the loading state, from
  every reader entrance: a board-list tap, a 好讀我的最愛 button, the dashboard's search
  and 最近看板. It showed the polls, with a 投票 button per open poll, 不要再問 and
  晚點再說. Each choice was sent only after a same-question check (CONCEPTS.md, "Every
  action assumes PTT has moved"). After 進板畫面 (`b`), the prompt showed over the held
  article list and gave the list back.
- **The vote's page.** It was a page of PTT's own screen (`PollVote`, the `POLL_VOTE`
  kind on `screen_page.js`) showing PTT's vote screens in order:
  - the notice of what the vote records;
  - the poll's text;
  - the code check (PTT's own screen, with its link);
  - the ballot.
- **The comment page.** For PTT's 「寶貴的意見」 question it showed a three-line text box,
  with 送出意見 and 不留意見. Back from it opened a pop-up: 確定返回 casts the vote without
  a comment, and 回去留言 returns to the text box.

## Files

| What | Where |
|---|---|
| The prompt (`BoardPoll`), the vote's page (`PollVote`, `POLL_VOTE`, `POLL_VOTE_OVER_LIST`, `ENTRY_UNDER`, `LIST_POLL_UNDER`), the comment form and its pop-up | `src/js/board_poll_prompt/board_poll_page.js` |
| Answer keys (`pollAnswerKeys`, `samePoll`, `votablePolls`), the vote's screens (`voteScreen`, `voteBanner`, `voteResult`, `pollVoteDecision`), the comment's keys (`commentKeys`, `commentRows`) | `src/js/board_poll_prompt/poll_vote.js` (pure; its unit test runs: `tests/unit/board_poll_prompt_vote.test.js`) |
| The question recogniser, shared with the live decline | `src/js/board_poll.js` (`pollQuestion`) |
| Styles (`.boardPollScreen`, `.boardPollPage`, `.pollComment*`, the pop-up) | `src/js/board_poll_prompt/board_poll_prompt.css` (was in `src/css/main.css`) |
| Hooks into live modules, as a diff against dev | `src/js/board_poll_prompt/wiring.diff` |
| Unfinished work: the prompt as a stack page | `src/js/board_poll_prompt/live_layer_wip.diff` |
| Strings | `src/js/zh_TW_messages.js`, `src/js/en_US_messages.js`: `boardPoll_*` (except `boardPoll_running*`, which are live), `pollComment_*`, `pollVote_*` |
| Offline spec (not run) | `tests/e2e/dormant/mobile_board_poll_prompt.offline.dormant.js` |
| Usage journeys (not run) | `tests/e2e/dormant/board_list_open_board_poll.usage.dormant.js` |
| Controlled PTT: vote screens, notice, code check, comment editor, `voteErrors`, `pollNotes`, `pollSets` | `tests/e2e/helpers/phone_ptt.js` (live; the decline specs use the question part) |
| PTT facts of the vote's screens | [pttbbs-screen-protocol.md](pttbbs-screen-protocol.md), "The poll question on board entry" |

The dormant specs are named `*.dormant.js`, not `*.spec.js`. No Playwright project matches
them, not even the live `e2e` project's default pattern. Spec lint units
(`tests/unit/e2e_*.test.js`) that walk all of `tests/e2e` still read them; they keep the
rules they met as specs.

## Turning it on

1. Apply `wiring.diff`, with `src/js/board_poll_page.js` replaced by
   `src/js/board_poll_prompt/board_poll_page.js`. The diff was taken before the decline,
   so where it touches the same lines, resolve against the live decline. The diff:
   - constructs `BoardPoll` and `PollVote` on the App (`pttchrome.jsx`) and resets them on
     close;
   - lists them as pages of PTT's own screen (`input_page.js`), in the serialized-operation
     gate (`serialized_op_gate.js`) and in term_view's key outcome;
   - lets the board entry skip hand the question over (`board_note_skip.js` `_handPoll`, the
     `poll` decision) instead of declining it. The decline is the `poll` skip shape in
     `boardNoteDecision`.
   - has the home batch's search accept the `poll` answer (`article_search.js`);
   - hands 進板畫面's question to the prompt (`handsOff` / `handOff`, written for a
     `board_notes.js` on `screen_page.js`). Since #547 a still entry screen is a page the app
     holds itself and its list is held by `ListSession.pageHold`: the question is the `notice`
     of `board_notes.js` `readEntryScreen`, and after an animated one the `decide` hint of
     `board_movie.js`; `LIST_POLL_UNDER` needs the same hold;
   - adds the page-of-PTT's-screen options `handsOff`, `handOff`, `maxRounds`, `wide` and
     `start(keys)` (`screen_page.js`), and `wide` on `over_list_page.js`;
   - adds `whenArrived` and the poll hold (`entryHeld`) on `stack_entry.js`;
   - lets a long press on the comment box show the browser's text menu (`preview_targets.js`
     `textarea.nativeMenuField`);
   - adds the `boardPollUnder` loading cover (`article_gestures.css`).
2. Move `board_poll_prompt.css` back into `src/css/main.css`.
3. Rename the dormant specs back to `tests/e2e/offline/mobile_board_poll_prompt.offline.spec.js`
   and into `tests/e2e/usage/`. Add the offline spec's `STACKING_ONLY` entry in
   `tests/unit/e2e_layout_settle.test.js`.
4. Update `tests/unit/board_poll_prompt_dormant.test.js`, the live decline's tests, and this
   document.

## What works (as last validated)

The prompt, its three choices, 進板畫面, and the vote with or without a comment, including
PTT refusing the vote and the code check. 17 offline cases and the usage journeys passed on
the controlled PTT. Live PTT was not run.

## Unfinished

- **The prompt as a stack page** (CONCEPTS.md, "Every page change stacks"). On the phone,
  a right swipe on the prompt has two faults:
  - it moved only the prompt, not the App Bar;
  - it uncovered black (the loading page) instead of the page it was opened from.

  The design in `live_layer_wip.diff` is not validated. In it:
  - the board's article-list page is entered over the origin page when the prompt shows
    (`navigation_stack.js` `enterBoardQuestion`);
  - the prompt is raised as an extra exit surface, so the ordinary page swipe moves it with
    the App Bar over the live origin layer (`article_gestures.js` `_pollLeaveable`,
    `exitPoll`, `leaveBoardQuestion`);
  - Back, the swipe, ← / Esc / q reveal the origin at once. Behind it, PTT is answered
    晚點再說 after the same-question check, then gets the article list's Back
    (`BoardPoll.leaveForBack`, `_sendPollBack`, the handoff ignoring screens while the poll
    answer is in flight).

  Tests for it check, at 411×840, the App Bar's translate and the origin layer under the
  finger, for each entrance.
- **The audit for the vote's page, the comment page and the prompt after 進板畫面.** Each
  should be a stack page: the App Bar moves with an edge swipe, the page left shows
  beneath live, and Back reveals it at once. Today these pages move without the App Bar
  (OverListPage's own swipe). The vote page's Back shows the prompt and then the list,
  instead of the page left.
- **The CONCEPTS audit points** (coordinator's review):
  - The 「這一票已經無法取消」 pop-up must register with the back stack (a named modal
    source), so that Back and an edge swipe dismiss it (回去留言) and send nothing.
  - The page-stack table (`article-swipe-drawer-spec.md`) needs complete rows for the
    prompt, the vote page and the comment page.
  - Every key sent must be verified first ("Never send guessed keys"): the second tap
    that gives a waterball-interrupted question up, and the code check's Back, which sends
    empty codes (up to `maxRounds` 8).
  - Input ownership ("Taps never raise the soft keyboard"): how the comment box and a code
    entry would raise the keyboard needs the owner's decision.
  - Buttons and rows of at least 44px, and the dark sheet / pop-up styling.
- **Easy-reading presentations** for the vote's notice, the poll's text, the code check (an
  idea: a button opening the 取得驗證碼 link, with a code box like the comment form) and the
  ballot. Today they show PTT's own screens on the vote's page.
- **Entries the app routes itself** (a page route's Back, a jump by article code, a
  reconnect resume, links; #430) never reach the prompt.
