# Reproducing layout and scroll failures

## Read what the app did in a failed test

Every offline and usage test keeps what the app did while it ran. When the test
fails, the record is in `ptt-trace.txt` in its directory under `test-results/`
(CI uploads that directory), and its last lines are in the test's output with
`[trace]` before them. Read it before rerunning a failure that shows only
sometimes. A spec needs nothing for it: `playwright.config.js` attaches it to
every test (`tests/e2e/helpers/ptt_trace.js`), except the projects that meet the
real PTT or a real device, because the keys it keeps would include a password.

```text
   5451 p1 pointerdown {"x":101,"y":411,"pointer":"touch","target":"span.q7.b0","card":"2984"}
   5546 p1 sent {"keys":"2984\r\f","for":"locate-jump"}
   5696 p1 data {"bytes":3047,"clears":1}
   5780 p1 sent {"keys":"\r","for":"open-enter"}
   5782 p1 settled {"pageState":2,"cursor":[0,34],"first":"【板主:test】 ...","last":" 文章列表 ..."}
   5931 p1 data {"bytes":953,"clears":0}
```

Each line has the milliseconds since the test began, the page (`p2` is the
second one the test opened), what happened, and its details as JSON cut to 300
characters:

| Record | Meaning |
| --- | --- |
| `sent` | Bytes the app sent to PTT; `for` is the command in flight, absent for the reader's own key |
| `data` | An answer handed to the app: its length and how many times it clears the screen (without the clears the harness adds for the app's Ctrl-Ls) |
| `settled` | The screen is complete: page state, cursor, first and last row. The line comes after what the app did on that screen |
| `list` | The list session, whenever it changed: state, article numbers held, top row, selected row, edges reached |
| `hint`, `loading` | A notice shown to the reader; 「讀取中…」 going on or off |
| `pointerdown`, `click`, `keydown`, `popstate`, `listScrollEnd` ... | What the reader (the test) did, as the page received it |
| `page.*` | Navigation, uncaught error, crash or closing of the page, seen by Playwright |
| `queue.*`, `stack.handoff`, `stack.action`, `bug` and others | What the app writes to a debug recording, under the same names |
| `final.*` | The state when the test failed: list, reading position, scroll, queue, Back handoff, reconnect, every non-empty terminal row |

A test that runs long keeps its first 500 and last 4,500 lines, with a line that
says how many are left out. A page sends its records once a second and when a
document is replaced, so a crash or a page closed by the test loses up to its
last second. No layout is read before the test has failed.

For what a spec adds itself:

- `traceNote(page, info)` puts a step of the test between the app's lines
  (`note`), for example which round of a loop starts.
- A fact known only inside the page, at the moment it happens, goes to
  `window.__app.debugRecorder?.log(tag, info)`: the trace takes what the app's
  debug recorder is told (`noteSlideEnds` in `helpers/article_gestures.js`,
  `noteSearchTaps` in `helpers/article_shortcut_search.js`).
- A spec that opens its own browser context traces it with
  `await traceContext(await browser.newContext(...), testInfo)`.
- `await traceRecords(page, tag)` returns the records so far. It is there to test
  the trace; assert the app's behavior on what the reader sees.

Add a missing fact to this trace instead of writing a log for one spec
(`tests/unit/e2e_trace_everywhere.test.js`).

## Keep scroll regressions capable of failing

Use `tests/e2e/helpers/layout.js#assertScrollCapacity(page, selector, offset)`
when testing scroll resets. It measures real browser overflow without moving the
reader and fails when the container could not retain the supplied positive offset.
A short destination can clamp the old position to zero even when the application
does not reset it, making a defective implementation appear correct.

After scrolling the source with real input, wait for stability and establish a
positive source position. After navigation settles, check that the destination
has enough overflow before asserting the expected reset. If the source was at
the bottom, use a smaller positive offset for the destination: retaining part of
the old position would still expose the defect, and source-only controls may
make the source taller. The article-navigation-origin tests exercise this
contract with long, wrapping articles at a tall mobile viewport.

## Test scrollbar-width layout

Headless Chromium runs with `--hide-scrollbars`, so scrollbars have width 0 and
layout bugs that depend on scrollbar width cannot show. To test them, put
`test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })` in
a dedicated spec file, since it applies to the whole file. See
`mouse_scrollbar.offline.spec.js` and
`mobile_article_scrollbar_gutter.offline.spec.js`.

## Preserve images for visual review

The shared local E2E runner uses a compact line reporter. Set `E2E_ARTIFACT_DIR`
when a run needs durable image attachments:

```bash
WT="$PWD" WAIT=1800 E2E_ARTIFACT_DIR="$PWD/tmp/review-images" \
  <primary>/scripts/e2e-when-idle.local.sh offline-mobile \
  tests/e2e/offline/mobile_article_navigation_origin.offline.spec.js \
  --workers=1 --retries=0
```

The runner adds `scripts/e2e-artifacts-reporter.cjs`. Each run receives a unique
directory containing copied PNG/JPEG/WebP attachments and `images.json`. The
summary prints absolute paths. Buffer attachments from passing tests are saved
too; they no longer depend on an HTML reporter or Playwright's temporary output.
An image-copy failure makes the run fail rather than silently losing evidence.

The reporter saves images already attached by tests; it does not take screenshots
or record video for every test. A test opts in by calling `reviewShot(page, name)`
(or a locator for an element) from `tests/e2e/helpers/shots.js`: it attaches a PNG
only when `E2E_ARTIFACT_DIR` is set and does nothing otherwise, so the call can stay
in the spec at no cost:

```js
const { reviewShot } = require('../helpers/shots');
await reviewShot(page, 'helper-colours.png');
```

Keep the output in a scratch or gitignored directory and
inspect the saved image before claiming visual verification.

## Errors in a capture

While recording, uncaught errors, unhandled rejections and `console.error` calls
are logged as `error` events, so `yarn debug:screens` shows them in the timeline
next to the keys and screens around them. Each carries a `kind` (`uncaught`,
`rejection`, `console`, or `resize-observer-loop` for Chrome's
"ResizeObserver loop completed with undelivered notifications"), the message and
up to four stack frames. The text is bounded and ASCII only: each non-ASCII run
becomes an ellipsis and objects other than errors are named by type, so screen
and account text stays out.

## Reuse a capture's viewport

Debug recordings include a numeric/boolean `record.environment` snapshot at the
start, after effective size changes and before stopping. The initial snapshot is also available
as `cassette.meta.environment`, with the initial terminal dimensions on the
cassette. Older recordings retain their previous format.

The snapshot includes CSS viewport size, device pixel ratio, visual viewport
geometry, effective terminal cell dimensions and rendering flags. It contains
no raw preferences or article text. Resize notifications are coalesced and
unchanged snapshots are skipped; receive/send processing adds no measurements.

Before booting an offline reproduction, call:

```js
const { applyRecordedViewport } = require('../helpers/replay');
const environment = await applyRecordedViewport(page, recording);
```

Pass `{ at: milliseconds }` to select the latest snapshot at or before an event.
The helper sets only CSS viewport width and height, returns the full snapshot
for comparison, and leaves legacy recordings unchanged. Existing cassette
terminal-size checks still apply. OS text scaling, device pixel ratio and browser
zoom need a matching device/context configuration; setting a viewport alone does
not emulate them. A capture containing rotation still needs its resize sequence
replayed explicitly.

The `offline-mobile` project's viewport is short (412 x 390 CSS pixels). A case that
needs a real phone's height (for example a compose page with its keyboard up) calls
`page.setViewportSize` only after the page has booted and the list is active:
resizing before boot changes the layout the boot sees and trips the native-grid
guard. See the colour-helper case in `mobile_compose.offline.spec.js`.
