# Local validation before committing

Stage the intended changes, then run:

```bash
yarn verify:commit --check build
```

The entry formats staged files, runs the full unit suite and then each selected
package script sequentially. Repeat `--check` for relevant non-unit coverage.
Select coverage appropriate to the change and obtain authorization for heavy
or live work under the project's existing test policy. Live E2E and recording
commands use their separate explicit owner-authorized flow, not this entry.
Omit additional checks only when no non-unit coverage is relevant.

## Exact offline coverage

Add individual files without running the full offline suite:

```bash
yarn verify:commit --check build \
  --offline-spec offline:tests/e2e/offline/lights_on.offline.spec.js \
  --offline-spec offline-mobile:tests/e2e/offline/mobile_float_tools.offline.spec.js
```

Repeat `--offline-spec <project>:<file>` as needed. The supported projects are
`offline`, `offline-mobile`, and `offline-firefox`; the last selects only
`selection.offline.spec.js`, as in the Playwright configuration. Files must exist
inside `tests/e2e/offline/`, with no glob, traversal, or symlink escape. Live,
recording, triage, and measurement projects are rejected.

Staged changes to certain shared sources automatically add the offline specs
that depend on them. The source-to-spec table lives in `verify-commit.mjs`
(`offlineSpecGroups`); extend it alongside changes to shared entry points and
their consumers. When a staged `src/js/` file matches no group, `verify:commit`
prints a `No offline spec group covers: ...` warning (it does not fail or change
the selection): add `--offline-spec` for the specs it affects, or add a group.
A staged non-script file under `tests/` (a fixture such as a `.json`) also
selects every `tests/e2e/offline/*.offline.spec.js` that names its exact path, or the
directory directly containing it, in a relative `require`/path literal, directly or
through one `tests/e2e/helpers/` module; no table entry is needed.
Current groups:

- the floating-tools host or renderer: the desktop recording and lights-on
  specs, and the mobile recording-on-home and floating-tools specs;
- `src/js/mobile_layout.js` or `src/components/MobileToolbar/`: the mobile
  toolbar and prepared-list specs;
- the list page stack and search (`list_session.js`, `navigation_stack.js`,
  `stack_handoff.js`, `article_search.js`, `article_shortcut_search.js`): the
  mobile stack, list-search and article-search specs;
- a swipe on a loading page (`article_gestures.js`, `stack_entry.js`, `sliding_page.js`,
  `opening_page.js`): the mobile loading-swipe spec, the Back-during-an-open specs and
  the held article's late-frame spec;
- the terminal wire (`ansi_parser.js`, `wire_charset.js`, `telnet.js`): the
  desktop UTF-8 wire spec and the mobile compose and mail-compose specs.

This coverage supplements the explicitly selected files and is printed before
tests. It does not replace other relevant regression or adverse-image coverage.
A change touching several groups requires all of their specs, and overlapping
automatic and explicit selections run once.

## New or changed offline specs

A spec that passes once on an idle machine can still fail on a loaded CI
runner. Every top-level `tests/e2e/offline/*.offline.spec.js` file that the
staged diff adds, changes, copies or renames is therefore stressed before it
can be committed: it runs pinned to CPU 0 with `taskset` (the pin that
`PIN=0` and the local stress script use), 4 workers, `--repeat-each=3` and no
retries, with a 20-minute limit per file. Any failed repeat or timeout fails
validation and saves no receipt. The stress run replaces that file's single
run when a group or `--offline-spec` also selects it.

Only the touched spec files are stressed, not specs that depend on a touched
helper, fixture or source. At most 5 files are stressed, in path order; any
further touched spec runs once and is listed as over the cap. The plan prints
before tests, with the reason for each file (`added`, `changed`, `copied` or
`renamed in the staged diff`). Outside Linux the run is unpinned and the plan
says so. There is no opt-out flag.

The receipt records stressed files in both `offlineSpecs` and
`stressedSpecs` (with repeats, workers and CPU). The commit hook recomputes
the touched specs and rejects a receipt that lacks one of their runs or
stress runs.

The validation run holds the shared queue through unit, build, and each offline
file. Only the held local queue grants the linked-worktree override. Each file
uses this checkout's Playwright CLI and existing worker policy, requires a new
development server instead of reusing port 8080, and cleans up only this
checkout's server. Without a local queue, the existing worktree guard still
applies; this command does not acquire ownership of other sessions' resources.

The command does not commit, push, stage unrelated files or stash work. Unstaged
tracked changes and nonignored untracked files are blockers: stage the intended
files and handle unrelated work deliberately before validation.

When this machine's shared queue script exists, the entry waits for that queue
automatically. Calling it from an already queued command also works. Machines
without the local queue script, including cloud/Windows checkouts, execute checks
sequentially; this entry cannot coordinate other sessions there.

Successful validation writes a local receipt in this worktree's Git directory.
The receipt records HEAD and the staged tree, and is saved only if content stays
unchanged through validation. The pre-commit hook retains file/credential guards
and formatting, then requires a matching receipt. It does not run a second full
unit suite. Any later content or HEAD change invalidates the receipt and requires
validation again. A failed check removes the old receipt instead of allowing
an earlier successful run to authorize the new commit.

Receipts also record each selected offline project and file. The commit hook
recomputes the automatic requirements and rejects a receipt missing one.
Older receipts without an offline list remain valid for unrelated changes.

This is a workflow guard, not tamper-proof security: a person able to modify
local Git metadata or disable Git hooks can bypass it. CI remains independent
confirmation, and owner acceptance is still required before pushing.
