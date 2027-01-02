# Usage tests

A usage test walks one everyday journey on the owner's phone from start to
end, the way the reader does it, and checks at every step what the reader
sees and how soon. It is written from the product's expected behaviour
(CONCEPTS.md, the project glossary, the docs a bound cites), not from what the code
does today. A journey is never skipped. A known product bug with an open issue
is marked `test.fail()` in a test that isolates it, with a comment naming the
issue, and every other check of the journey stays in tests that pass. Where
the reader-invariant checker would find that bug in those tests too, they set
that one finding aside with a helper that also requires it. Once the bug is
fixed, the marked test
passes and Playwright reports it as failing ("expected to fail"): remove the
marker and the set-aside. A new bug stays failing until its issue exists.

## Run

```sh
yarn test:e2e:usage
```

This runs the Playwright project `offline-usage` (playwright.config.js):
every `tests/e2e/usage/**/*.usage.spec.js`, on the owner's phone viewport
(411×840 CSS px at Pixel 7's device pixel ratio, with touch), against a
controlled PTT or offline cassettes. The project is offline: the browser has
no network, and no usage test ever talks to live PTT. Agents run it through
the shared test queue like any other offline project. CI runs it on every
PR as the job `test-e2e-usage` (.github/workflows/test.yml), in the same
Playwright container as the other offline e2e jobs.

On a 6-core machine (3 workers) the first batch, two journeys in four
tests, takes about one minute; with one worker about 70 s. The longest test,
journey 1's scroll walk, takes about 40 s on its own.

## What every usage test gets

- **The reader-visible invariant checker**, failing mode
  ([helpers/reader_invariants.js](../helpers/reader_invariants.js)). Every
  usage spec takes `test` from [fixtures.js](fixtures.js), which installs the
  checker before the page boots and fails the test when the reader saw
  something they must never see: the 讀取中 pill outliving PTT's answer, a
  slid-in page left blank, an offered action answered "cannot", blank space
  past a resting list's first or last row, a row shown twice. The checker
  also fails a test it could not watch (its hooks never installed).
  `tests/unit/e2e_usage_project.test.js` fails a usage spec that takes `test`
  from anywhere else. The same checker can watch the other mobile offline
  specs on request: `--config playwright.reader-invariants.config.js` (log
  mode; `E2E_READER_INVARIANTS=fail` fails on violations,
  `E2E_READER_INVARIANTS_LOG=<file>` writes one JSON line per test with its
  duration and findings).
- **Real input.** A tap is `page.touchscreen.tap`, a swipe or drag is CDP
  touch (`helpers/real_input.js#touchDrag`), Back is the page's history the
  way Android's Back reaches it. Never `dispatchEvent`, never a call into the
  app to do what a finger does. The only exemption is the long press
  documented in `tests/unit/e2e_real_input.test.js`.
- **No sleeps.** Wait for something the reader sees or for PTT and the app to
  be quiet; a fixed wait needs a `// sleep-ok: <reason>` like every offline
  spec (`tests/unit/e2e_no_bare_sleep.test.js` scans usage specs and their
  helpers too).

## Helpers

[helpers/phone_ptt.js](../helpers/phone_ptt.js) is a phone and a controlled
PTT in one world:

- `bootPhonePtt(page, opts)`: the phone viewport, easy reading on, and a PTT
  that answers every key the way pttbbs does after `latency` ms, its answers
  always in order. While one is on its way or held, the invariant checker
  counts PTT as owing an answer (`owes`). The world
  holds board lists (原生我的最愛 with 目錄 folders, a class's 看板列表 with
  group boards Σ, the 分類看板 root, 熱門看板), every board's article list
  and its articles. Read the file's header for the keys it answers.
  `bootPhonePtt` options beyond the lists: `home: { favorites }` starts on
  the main menu with the home dashboard over it, reading 原生我的最愛 the way
  it does on the phone (then `homeQuiet` waits for its 好讀我的最愛 buttons);
  `polls` names the boards that ask PTT's poll question on entry. An
  article list answers a title search (`/`, its results numbered on their
  own) and an article-code jump (`#<AID>` on the full list), and
  `boards[name].comments` gives articles comment rows, `{aid:N}` standing
  for article N's code and `{aid:N@Other}` for one of the board Other (links the
  reader can tap). `boards[name].titles` titles articles, so that some share a
  thread: `[`, `]`, `=`, `b` and `f` then go where pttbbs goes.
- What the reader sees: `readerSees(page)` (the page on top, whether it is
  still blank, the rows wholly on screen without the cursor mark, the App
  Bar's title), `shownRows`, `topRow`, `visibleRows`, `appBar`; `pageSees`
  (the text of the page on top, an article's body, empty while blank);
  `homeSees` (the home dashboard on top: its boards and offset, or null).
- What the reader does: `tapCard`, `swipeList`, `flingList`,
  `dragFollowing` (a drag that measures how far the list followed the
  finger), `scrollToEnd`, `scrollToTop`, `pullToRefresh`, `pullHolding(page,
  whileDown)` (a pull whose finger stays down while PTT answers), `androidBack`;
  `tapCardPart(page, card, part)` (tap one part of a card, such as its board
  name or date, instead of its middle), `tapAt` (tap an element's middle, a
  好讀我的最愛 button or a toolbar key), `openHelp`/`closeHelp` (操作說明 from
  更多 until every item is listed, and the sheet's close button), `flingFast(page, dy, { speed })` (a
  fast fling, touch events stamped 8 ms apart like a phone's, so the browser
  starts its inertial scroll at that speed), `swipeBack` (the right swipe
  from the left edge that leaves an article). A swipe's length depends on
  the machine: to reach a result (the list reading on, a row showing, a scroll
  position) use `swipeUntil(page, dy, until, what, { max })`, which swipes
  until `until()` holds, never a counted number of swipes. A condition on rows
  PTT has yet to send awaits `quiet(page)` first: a list at rest may still be
  waiting for them. It can also fling further than `dy`: where the next step
  needs a row near the start to stay on screen, pass
  `swipeList(page, dy, { restMs: 100 })`, the finger resting before it lifts.
- Android's WebView: `androidScrollWrites(page)` makes the page drop a write
  to a list's scroll position made within 60 ms of the list's last scroll
  event once the reader has touched the screen, the way the Android
  compositor overwrites it; `droppedScrollWrites(page)` returns how many
  were dropped.
- How soon: `watchFor(page, name, predicate, { arg, max })` starts timing
  before the gesture, `watched(page, name)` returns the milliseconds until
  the first painted frame where `predicate(arg)` held. The time counts from
  the `watchFor` call, so it includes the gesture, except for the right
  swipe: `swipeBack` moves every watch not yet read to count from the finger
  lifting (the page's `touchend`), and the first frame after the lift where
  the predicate holds is the one that counts, a page the drag already
  revealed included. A swipe whose lift the page never saw fails. The
  predicate is a real function that runs in the page (see
  [page_predicates.js](page_predicates.js): it sees page globals and its one
  argument, no Node variable); `arg` is plain data. Never build the predicate
  from a string or template literal. `traceScroll`/`tracedScroll` record the
  list's position at every painted frame.
- PTT: `holdPtt`/`releasePtt` hold its answers (to prove a page came from the
  app, not from PTT; `releasePtt(page, { thenHold: true })` shows the held
  answers and holds the next), `heldAnswers`, `sentSince`, `pttRows` (PTT's own list),
  `quiet` (nothing sent, nothing held, the app idle), `homeQuiet(page, count)`
  (the home dashboard shows `count` buttons and nothing is pending).

[journey.js](journey.js) holds the bounds the journeys share and the board
lists they walk.

Steps the journeys share, so a spec states the journey and not the plumbing:

- [board_journeys.js](board_journeys.js), the board-list journeys: the six
  levels deep 分類看板 and five levels deep 原生我的最愛 paths
  (`CLASS_PATH`, `FAV_PATH`), `openRow`, `expectListFromTop`, `backTo` (Back
  with PTT held, then released), `loadingShown`/`expectLoadingClears` (the
  讀取中 pill and its bound), `hintShown`, and `changePttList(page, depth,
  { add, remove, rename, insertAt })`, which changes PTT's list while the
  reader is elsewhere; PTT shows the change only when it reloads that list,
  as pttbbs does.
- [article_journeys.js](article_journeys.js), the article-list journeys:
  `openBoard`/`expectArticleList` (a board card opens its article list at the
  newest article), `openArticle`/`expectArticle` (an article card opens its
  body, the App Bar names it, PTT opened that article), `articlesInView`,
  `leaving`, and `backToList` (Back or `swipeBack` with PTT held: the list
  and its rows as left, then PTT answers and nothing moves).

## Bounds

Each bound names its basis next to its value. A bound comes from a product
document (CONCEPTS.md, a spec in docs/, the owner-reviewed journey draft),
never from a measurement of the current code. A bound marked "draft" waits
for the owner's final number; change it only with the owner. Current bounds:

| Bound | Value | Basis |
| --- | --- | --- |
| A tapped row's page shows its rows | 3000 ms | journey draft, C2 (draft) |
| A tapped article card shows the article's text | 5000 ms | journey draft, D2 (draft) |
| Back shows the page left, PTT held | 1000 ms | CONCEPTS.md "Every page change stacks" (at once), 180 ms slide plus margin |
| The connection alert again after a refresh, network off | 1000 ms | issue #469 (at once), the Back bound's value |
| The list follows a dragging finger | within 32 px | touch slop (about 15 px) plus one move step |
| 讀取中 after PTT's last answer | 1500 ms | docs/easy-reading-list.md fast-fail budget |
| 讀取中, PTT sending nothing | 10 s | twice the 4.5 s silence limit (src/js/ptt_line.js) plus margin |
| Blank slid-in page after PTT's last answer | 1200 ms | fast-fail budget per command |
| Blank slid-in page, PTT sending nothing | 6 s | the 4.5 s silence limit (docs/board-note-skip.md) plus margin |

Back's time is what the reader waits: after the right swipe from the finger
lifting, so the simulated finger's travel is not counted; after Android's Back
from before it is pressed. The Back times a run records
(`back_shown.js`, `scripts/back-times-reporter.cjs`) are those values.

## Writing a journey

1. Name the journey after what the reader does, one spec file per journey:
   `<surface>_<action>.usage.spec.js`.
2. Open the file with the journey: where the reader starts, what they do,
   and what they must see at each step, each with its basis (a CONCEPTS.md
   rule, a GLOSSARY entry, a doc).
3. Start from `bootPhonePtt` (or an offline cassette that holds the screens
   the journey needs; never put a recording's name in a tracked file).
4. Do each step with real input, then check what the reader sees with the
   reader-side helpers: rows, App Bar, blank or not. Time what matters with
   `watchFor` started before the gesture, against a bound from journey.js.
   Check a Back time with `expectBackShown(ms, message)` ([back_shown.js](back_shown.js)),
   which also records it: the run prints count, median, p90 and max per test,
   and Flaky Hunt (`suite=e2e-usage`) keeps the raw values for 90 days.
5. For any page change, check Back: hold PTT, press Back, and require the
   page left within the Back bound, rows and place as the reader left them;
   then release PTT and require that nothing moves.
6. Let the test end quiet (`quiet(page)`), so the checker sees the last
   step settle.
7. Run it through the queue. A failure is either a bug (the reader would see
   it on the phone: keep the test failing and file an issue; once the issue
   is open, move that check into its own test marked `test.fail()` with a
   comment naming the issue) or a test
   defect (the controlled PTT draws what pttbbs would not, or a helper reads
   the wrong thing: fix the test). Decide with evidence: the screen, PTT's
   rows, what pttbbs draws.
