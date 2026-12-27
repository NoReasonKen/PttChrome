# Local validation before committing

Stage the intended changes, then run:

```bash
yarn verify:commit --check build
```

The entry formats staged files, then runs the full unit suite, each selected
package script and the selected offline specs: the trial run of the change, on
this machine or on GitHub Actions ([below](#where-the-trial-run-happens)). Repeat
`--check` for relevant non-unit coverage and select what is appropriate to the
change. Heavy work needs no authorization; it belongs on GitHub. Only live PTT
does: live E2E and recording commands use their separate explicit
owner-authorized flow, not this entry. Omit additional checks only when no
non-unit coverage is relevant.

## Where the trial run happens

There are two queues, the shared local one and GitHub Actions. The entry
estimates when each would finish, prints both estimates and the choice, and takes
the earlier one:

```
Trial run: local about 14.2 min (runs ahead: 2, 9.0 min; own 5.2 min); GitHub about 4.7 min (jobs: 3 new, 6 active).
Running on GitHub.
```

- **Local**: what is left of the run holding the queue, plus the runs in line, plus
  this plan's own time, with everything run in turn.
- **GitHub**: job setup plus the longest job of this plan, plus a wait when the
  repository's running and queued jobs with the new ones exceed the account's 20.

`--where local` or `--where github` decides instead (`--where auto` is the default).
Locally the entry runs without asking GitHub when the local queue already gave it
the turn. When `gh`, the network or the push is unavailable, `auto` says so and runs
locally, and `--where github` fails. `test:integration` and `test:e2e:android` need
Docker or an emulator, so a plan with them runs locally. The measured times behind
the estimates are `trialTiming` in `scripts/trial-run.mjs`, with their sources.

Both places run the same selection and lead to the same receipt; a failure anywhere
leaves none.

### The GitHub trial

`scripts/trial-run.mjs` runs exactly the staged tree without committing on the task
branch:

1. Staged files are formatted, then `scripts/edit-guard.mjs --staged`,
   `scripts/scan-credentials.mjs` (`--staged` and `--tracked`) and
   `scripts/scan-local-paths.mjs --tracked` check them. This is a
   public repository, so nothing is pushed before they pass. **The pushed tree is
   public while the trial runs**, and its commit stays reachable by SHA afterwards:
   check the staged diff for private content before starting, as before a push.
2. The tree becomes one commit on the merge base with `origin/dev`, so unpublished
   commits and their messages stay local. Its author is neutral and its message is the
   plan as JSON.
3. The commit is pushed to `trial/<branch>-<first 12 digits of the tree>`, which starts
   `.github/workflows/trial.yml`. That workflow validates the plan with the same
   assertions as this entry and splits it (`splitTrial`) into at most five jobs beside
   the plan job: the unit suite, the package scripts, one to three jobs of offline
   specs, and the stress runs of new or changed specs. Jobs do not stop each other, and
   a job in which no test ran fails. `build` runs with a placeholder Firebase key: the
   workflow sees no secret, and its output is discarded.
4. The entry prints the run's URL and waits, at most 135 minutes. A failure prints each
   failed test with its first error and the command for the logs. A receipt is saved
   only when every job of the plan succeeded and HEAD and the staged tree are unchanged.
5. The ref is deleted whatever happened, Ctrl-C included, and an unfinished run is
   cancelled, except after an early failure (below). A killed entry can leave a ref; the
   next trial of the same branch deletes it, and refs of other branches are never
   touched. A new trial of a branch cancels its older run.

#### A job that fails while others run

The entry does not wait for the whole run. As soon as one job has failed and others have
not ended, it prints that job's failed tests, names the jobs still running, prints the
command for the failed job's log (and for its artifact, when it is already uploaded) and
exits with an error. A cancelled job does not count, so a run that a newer trial replaces is
reported as a whole. `gh run view --log-failed` answers only once the run has ended, so
the printed command reads the job's log through `gh api`. The run is not cancelled and
the ref stays, because jobs that have not started yet check it out.

```bash
yarn verify:commit --collect <run id>
```

This waits for the rest, prints the failures of all jobs, and deletes the ref. It reads
nothing that is staged, saves no receipt even when everything passed, and leaves the run
alone when interrupted. Collecting is not needed before fixing and starting a new trial:
on GitHub that trial cancels the jobs still running and deletes the old ref. A local
trial does neither, so collect the run then.

Edit nothing staged while a trial runs: the receipt would not match. The local queue
stays free for other sessions meanwhile.

## When a step fails

A failed step does not end the run. The later steps still run, so one run shows
everything to fix, within the time limit below. A run with a failure saves no receipt
and exits with an error. Its last lines name each failed step and the command that
reruns only that step.

- When `build` fails, the browser steps after it are skipped and named: the offline
  specs, the stress runs and `test:e2e...` scripts. They do not read the build's output,
  but in an app that does not build each test only waits for its time limit.
- An error that is not a test result stops the run at once: a missing command, an
  interrupt, or content that changed. The last lines then also name the steps that did
  not run. Do not edit the checkout while the run goes on after a failure; the
  next step stops on the changed content.

A failing local run does not hold the shared queue for long. It starts no further step
later than 15 minutes after its first failure (`failureLimitMinutes`). The step that runs
at that moment still finishes: a stressed file runs up to its time limit
([below](#new-or-changed-offline-specs)), the other steps have no limit of their own. The steps left are named as `Not run (time limit after a
failure)`. Interrupt the run (Ctrl-C) when the first failure is all you need.

The jobs of a GitHub run follow the same rules through the same code (`runSteps` in
`scripts/verify-commit.mjs`), without this time limit: they hold no shared queue, and the
workflow limits each job. A step skipped there is an error annotation.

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
that depend on them ([below](#source-to-spec-groups)).

A staged script under `src/js/` that matches no group stops `verify:commit` before
it runs or dispatches anything (`No offline spec group covers: ...`), until the author
chooses one of these:

- add the file to a group (best: it covers the next change too);
- `--offline-spec <project>:<file>` for the specs the change can break;
- `--check test:e2e:usage`, `--check test:e2e:offline` or one of its variants
  (`test:e2e:offline:firefox` and the like);
- `--no-offline-spec "<reason>"` when no screen test applies. The reason is printed
  and saved in the receipt.

Deleted files, files that are not scripts, and the message files
(`src/js/en_US_messages.js`, `src/js/zh_TW_messages.js`) never stop it. While a merge
is in progress, only files whose staged content differs from both sides count (such as
a conflict resolved by hand): the other side's files never ask, and the branch's own
were asked about at their commit.

A staged non-script file under `tests/` (a fixture such as a `.json`) also
selects every `tests/e2e/offline/*.offline.spec.js` that names its exact path, or the
directory directly containing it, in a relative `require`/path literal, directly or
through one `tests/e2e/helpers/` module; no group is needed.

This coverage supplements the explicitly selected files and is printed before
tests. It does not replace other relevant regression or adverse-image coverage.
A change touching several groups requires all of their specs, and overlapping
automatic and explicit selections run once.

### Source-to-spec groups

Each file in `scripts/offline-spec-groups/` is one group, for example
`mobile-keyboard.txt`:

```
# Why these belong together (optional).
src/components/MobileToolbar/
src/js/mobile_layout.js

tests/e2e/offline/mobile_prepared_list.offline.spec.js
tests/e2e/offline/mobile_toolbar.offline.spec.js
```

A staged change to one of the sources requires all the specs. A source that ends in `/`
is a folder. Write one path per line, sources first, each part sorted. To add a group,
add a file; no list names the files. Extend a group alongside changes to shared entry
points and their consumers.

A spec belongs to a group when breaking a source of the group can turn the spec red.
A similar name is no reason. Where reading the spec and the source does not settle it,
break the source in a scratch checkout and run the spec there. Leave a spec out when
another one in the group fails on the same breaks.

A file nearly every spec runs through (`pttchrome.jsx`, `term_buf.js`, `command_queue.js`)
gets a representative set, one or two specs for each distinct use, and the comment line
says how it was chosen. Specs run for a changed file add up over all its groups, so keep
the sum in mind: `specWeights` in `scripts/trial-run.mjs` estimates the seconds of each spec,
and the busiest sources stay near 800 at most, of about 5500 for the whole suite.

The groups are separate files with sorted lines so that parallel branches rarely
conflict: two branches can add two groups, or two specs at different places in one
group. Two lines added at the same place still conflict; keep both, sorted.

A group file that is empty, or has a line that is not one path, stops the validation
with its name. `tests/unit/verify_commit.test.js` checks the order and that each source
and spec exists.

## New or changed offline specs

A spec that passes once on an idle machine can still fail on a loaded CI
runner. Every top-level `tests/e2e/offline/*.offline.spec.js` file that the
staged diff adds, changes, copies or renames is therefore stressed before it
can be committed: it runs pinned to CPU 0 with `taskset` (the pin that
`PIN=0` and the local stress script use), 4 workers, `--repeat-each=3` and no
retries. Any failed repeat or timeout fails validation and saves no receipt. The stress run replaces that file's single
run when a group or `--offline-spec` also selects it.

Each file has a time limit that grows with its size: 12 seconds for each test times
repeats, and never under 20 minutes (74 tests: 45 minutes). The tests are counted with
Playwright's `--list`; when that fails the limit is 60 minutes. A run that reaches its
limit is reported as `Time limit reached ...` with the number of finished tests, first
in the failure report: failures from the stop on come from it, earlier ones are real.
Playwright stops itself (`--global-timeout`); 3 minutes later a run that did not stop
is killed. On GitHub a job with stressed files may run 120 minutes, which five very
large files could still exceed.

The pin covers Playwright, its workers and the browsers, not the dev server: the
stress is about the spec's timing, and the first tests of a file start together, so
they would otherwise also time a cold server sharing their CPU. `PTT_E2E_STRESS=1`
gives the server all CPUs (`playwright.config.js`) and loads the app once before the
first test (`tests/e2e/global-setup.js`).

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

A local run holds the shared queue through unit, build, and each offline
file. Only the held local queue grants the linked-worktree override. Each file
uses this checkout's Playwright CLI and existing worker policy, requires a new
development server instead of reusing port 8080, and cleans up only this
checkout's server. Without a local queue, the existing worktree guard still
applies; this command does not acquire ownership of other sessions' resources.

The command does not commit on the task branch, push it, stage unrelated files or
stash work. Unstaged
tracked changes and nonignored untracked files are blockers: stage the intended
files and handle unrelated work deliberately before validation.

When this machine's shared queue script exists, a local run waits for that queue
automatically and tells it how long the run should take. Calling it from an already
queued command also works. Machines
without the local queue script, including cloud/Windows checkouts, execute checks
sequentially; this entry cannot coordinate other sessions there.

Successful validation writes a local receipt in this worktree's Git directory.
The receipt records HEAD, the staged tree and where the tests ran (`where`, and for
GitHub the run id and URL in `trial`), and is saved only if content stays unchanged
through validation. The pre-commit hook retains file/credential guards
and formatting (the file guard, `scripts/edit-guard.mjs --staged`, also refuses a
new or renamed `.diff`, `.patch`, `.orig` or `.rej` file outside `.yarn/patches/`
and `tests/`: keep such notes in the worktree's git dir), then requires a matching receipt. It does
not run a second full unit suite. Any later content or HEAD change invalidates the receipt and requires
validation again. A failed check removes the old receipt instead of allowing
an earlier successful run to authorize the new commit.

Receipts also record each selected offline project and file. The commit hook
recomputes the automatic requirements and rejects a receipt missing one.
Older receipts without an offline list remain valid for unrelated changes.

This is a workflow guard, not tamper-proof security: a person able to modify
local Git metadata or disable Git hooks can bypass it. CI remains independent
confirmation. A change with something for the owner to test needs their acceptance
before it ships; pushing its branch and opening a draft PR needs none.
