# CI test scopes and timing

The reusable `test.yml` workflow runs the same coverage for PR Test and, when a dev
push still needs it ([below](#dev-pushes-that-a-pr-already-tested)), Deploy to
GitHub Pages. Branch protection requires eight checks by job name:
`test / playwright-version`, `test / test-unit`, `test / test-integration`,
`test / test-imgur-worker`, `test / test-ptt-announcements-worker`,
`test / test-e2e-offline`, `test / test-e2e-offline-adverse` and
`test / test-e2e-android`. Every one except the first two is a gate job that uses
`always()` and checks the result of the job (or the suite step) that actually ran
the tests, so the matrix and job layout can change without touching branch
protection. A failed cell does not cancel siblings. GitHub's failed-job rerun can
therefore rerun a smaller scope without repeating successful cells.

## Dev pushes that a PR already tested

A dev push whose files passed PR Test deploys without running the tests again. dev
takes only up-to-date PRs, so the head of a merged PR normally has the same git tree
(the hash of all files) as the merge commit. The full run took about 10 minutes alone
and up to an hour on a busy account, and a flaky test in it held the deployment back
although the same files had just passed.

The `tested` job in `deploy.yml` decides, with `scripts/tested-tree.mjs`. It says yes
only when all of these hold:

- the run comes from a push;
- GitHub links the commit to a merged PR into dev, as that PR's merge commit (merge or
  squash);
- the PR's head has the commit's tree;
- the latest PR Test run on that head completed with success.

Anything else, an API error included, is a no. Its log prints one line with the reason,
the PR and the run. On a yes the `test` job is skipped; otherwise all tests run, also
when `tested` itself broke. `build` always runs, beside them. `deploy` needs the build,
and tests that passed or were skipped because of a yes.

To run the full tests on dev anyway, start the workflow by hand; a rerun of a push run
gives the same yes again:

```bash
gh workflow run deploy.yml --ref dev
```

Workflow caches are readable by every PR only when a dev run saved them. Without test
jobs on dev, Flaky Hunt and `build` still save the Yarn cache, but nothing else saves
the Android system image and the Worker npm cache. When PR runs miss those (each then
downloads its own copy), one manual run on dev restores them.

Guards: `tests/unit/tested_tree.test.js` and `tests/unit/ci_deploy_concurrency.test.js`.

## Production build

`test-unit` ends with `yarn build`, about 10 seconds, also after a failed unit test, and
fails when the build fails. `deploy.yml` builds only after the merge, so without this step
a dependency update that merges by itself could break the build unnoticed. The step uses a
placeholder Firebase key and its output is discarded. The pre-commit trial does not repeat
it in its `unit` job: `--check build` selects it there.
Guard: `tests/unit/ci_pr_build.test.js`.

## Ordinary offline replay

`yarn test:e2e:offline` still runs the complete ordinary suite locally and in
Flaky Hunt. Normal CI uses `yarn test:e2e:offline:group --group=<scope>
--shard=<index>/<total>` instead:

| Scope | Files | Existing projects | Shards |
| --- | --- | --- | --- |
| `desktop` | Non-mobile specs, including nested specs | `offline`, `offline-firefox` | 3 |
| `mobile-ui` | Top-level `mobile_` specs except `mobile_stack_` | `offline-mobile` | 6 |
| `mobile-stack` | Top-level `mobile_stack_` specs | `offline-mobile` | 2 |

The runner discovers files rather than maintaining an allowlist, including
nested directories. Only top-level `mobile_` files belong to the mobile project,
matching its existing `testMatch`; nested files retain desktop coverage. Projects,
fixtures, four-worker CI policy, browser coverage, recording and assertions are
unchanged. Firefox selection stays with desktop instead of paying setup for a
nine-test standalone job. Failure artifact names include scope, shard and attempt.
Unit contracts cover exact-once file selection, complete shard ranges, and the
required aggregate checks.

## Usage tests

`test-e2e-usage` runs the `offline-usage` project (tests/e2e/usage/README.md)
in one job in the same Playwright container, with the same setup, resource
sampling and failure artifacts as the offline cells. It is not sharded and its
job name is the check name, so it needs no gate job; the owner adds
`test / test-e2e-usage` to branch protection as a ninth required check. The
suite takes one to two minutes on a 6-core machine; the job has a 30-minute
timeout.

## Dividing the 11 shards between the scopes

The matrix has 11 offline shards: `desktop` 3, `mobile-ui` 6, `mobile-stack` 2. Until
2026-12-26 it was 4/5/2, and the slowest shard took 1.5–1.9 times the median shard of
its run.

Measured in ten successful PR Test runs of 2026-12-25 and 26 (110 shard jobs, from
[51826626770](https://github.com/NoReasonKen/PttChrome/actions/runs/51826626770) to
[51880547081](https://github.com/NoReasonKen/PttChrome/actions/runs/51880547081)):

| Scope | Shards then | Tests per shard | Seconds per test | Median job seconds by shard |
| --- | --- | --- | --- | --- |
| `desktop` | 4 | 164 | 6.8 | 334, 364, 347, 331 |
| `mobile-ui` | 5 | 247 | 7.6 | 589, 449, 570, 610, 484 |
| `mobile-stack` | 2 | 134 | 8.0 | 281, 337 |

A test costs about the same in every scope, so the scope with the most tests per shard
is the slowest. "Seconds per test" is corrected for the runner's CPU model, which alone
changes a shard's time by up to 1.4 times. Setup takes about 57 seconds in every shard.

Predicted from those durations, not measured:

| Split | Tests per shard | Slowest shard, equal CPUs | Slowest shard, CPUs drawn at random |
| --- | --- | --- | --- |
| 4/5/2 (measured median 674) | 165, 247, 134 | 583 | 636 |
| 3/6/2 | 220, 206, 134 | 491 | 557 |

The whole run gains less, about 40 seconds on average in a replay of the ten runs:
shards also wait for runners, and the adverse cells already take 454 and 529 seconds
(measured medians).

**When to retune.** Count the tests of each scope and divide by its shards:

```bash
node scripts/run-offline-e2e-group.mjs --group=mobile-ui --list | tail -1
```

When moving one shard from one scope to another would lower the highest number of tests
per shard, move it in the matrix in `test.yml`. Keep 11 in total: jobs already wait
for the account's 20 runner slots.

## Mobile UI at five shards

This is the earlier step from three to five shards; the section above replaces its split.

By December 2026 the three `mobile-ui` shards were the slowest jobs in every
sampled run. In PR Test
[48517429602](https://github.com/NoReasonKen/PttChrome/actions/runs/48517429602)
they took 651, 492 and 421 seconds, while the slowest other job took 423; Deploy
[48519398784](https://github.com/NoReasonKen/PttChrome/actions/runs/48519398784)
showed 700, 614 and 582 against 454. The 826 mobile UI cases summed to 5,400–7,000
seconds of test time. The project is `fullyParallel`, so `--shard` splits the
ordered case list into equal counts, not equal durations; the first shard is
slowest because `mobile_article_open_locate` (74 cases, about 670 seconds) and
other long `mobile_article_*` specs sort early.

Replaying the logged per-case durations against that count split predicted the
observed jobs within 15 seconds (659/497/435 against 651/492/421). For five
shards the same replay gives a slowest job of about 360–470 seconds across three
runs, in line with the other jobs; four shards would still leave 440–570 seconds.

Standard GitHub-hosted runners allow 20 concurrent jobs on the Free plan
([Actions limits](https://docs.github.com/en/actions/reference/limits)), and the
account behaves that way. With the CodeQL jobs that start alongside PR Test, the
run above peaked at exactly 20 running jobs, and each of the five jobs that waited
started two to three seconds after another job ended. Two more shards therefore also wait for short jobs (worker
tests, integration, CodeQL) to finish, about two minutes at most, which is less
than the three to four minutes removed from the slowest job.

## Runner slots and short jobs

After the five-shard change a PR still asked for 28 jobs at once: 25 test jobs
plus CodeQL's three, against the account's 20. In PR Test
[48523565686](https://github.com/NoReasonKen/PttChrome/actions/runs/48523565686)
seven offline cells waited 12–128 seconds for a slot; the last one started at
136 seconds. Deploy
[48524863837](https://github.com/NoReasonKen/PttChrome/actions/runs/48524863837),
which also runs `build`, held both `mobile-stack` shards back 137 and 194 seconds.
Job durations in those two runs, setup included:

| Job | PR 48523565686 | Deploy 48524863837 |
| --- | --- | --- |
| `playwright-version` | 5 | 6 |
| Three Worker jobs (imgur, ptt-announcements, ptt-headlines) | 15, 24, 19 | 16, 12, 20 |
| `test-integration` | 54 | 48 |
| `test-unit` | 264 | 285 |
| Adverse `offline-slow` 1/2, 2/2 | 238, 238 | 219, 196 |
| Adverse `offline-broken`, `offline-mixed` | 217, 194 | 175, 236 |
| Android `apk`, `credentials-privacy`, `credentials-lifecycle`, `chrome` | 340, 332, 431, 306 | 267, 353, 379, 326 |
| Offline `desktop` 1–4 | 334, 404, 274, 262 | 362, 340, 316, 276 |
| Offline `mobile-ui` 1–5 | 337, 351, 384, 325, 317 | 378, 418, 307, 365, 333 |
| Offline `mobile-stack` 1–2 | 221, 245 | 240, 269 |

The slowest job was 404–431 seconds. A merged job must stay below that, or it
becomes the new end of the run. Two merges remove seven jobs from the first wave:

- **Integration and Worker tests** run as steps of one host job,
  `test-integration-and-workers`: one checkout and Node setup, the Firebase
  emulator suite, then `npm ci && npm test` in each `proxy/*-worker`. Together
  about 80–100 seconds. The job `needs: test-unit` purely for scheduling: it takes
  the slot `test-unit` frees about five minutes in and ends near 400 seconds, still
  before the slowest offline cell. Integration results therefore arrive about five
  minutes later than before.
- **Adverse buckets** run as two cells, each an `offline-slow` shard (8 workers)
  followed by one whole other bucket (4 workers). Playwright reported 2.2–3.1
  minutes per bucket run plus about 40 seconds of container and dependency setup
  per job, so a cell was expected to take about 330–410 seconds. With the new-mail
  step below and later specs, the measured medians in December 2026 are 454
  (`offline-broken`) and 529 seconds (`offline-mixed`).
  Each cell then runs one shard of the two new-mail buckets (`offline-new-mail`,
  `offline-mobile-new-mail`; 88 cases). Locally with 3 workers they took 0.3 and
  1.9 minutes in all (December 2026), so a half adds roughly 1–1.5 minutes per
  cell, Playwright start-up included, instead of taking a runner slot of its own.

Every suite remains its own step and the later steps run after an earlier failure,
so one red run shows every failing suite by step name. In the adverse cells each
suite uploads its own failure artifacts right after it, because the next
Playwright run clears `test-results/`. Gate jobs `test-integration`,
`test-imgur-worker`, `test-ptt-announcements-worker` and
`test-ptt-headlines-worker` read their suite's step outcome from job outputs, so
the required check names are unchanged. A failed-job rerun repeats the whole
combined job (about 1.5 minutes for the integration job, about 6 minutes for an
adverse cell).

The first wave is now `test-unit`, two adverse cells, four Android cells and
eleven offline cells: 18 test jobs, 21 with CodeQL (22 on dev while `build` runs
for its first 25 seconds, when that push runs the tests at all). The floor stays above 20 because the 18 long jobs each
take 4–7 minutes and no further pair fits under the slowest job: one cell is
expected to wait until CodeQL's 40-second `actions` analysis ends. Removing that
wait would need fewer offline or Android cells, each one longer, which the shard
measurements above argue against.

A pre-commit trial run that chose GitHub ([local validation](local-validation.md))
takes up to five more slots for a few minutes; it counts the active jobs first and
runs locally when it would have to wait too long.

## Android emulator

Every cell owns an emulator and keeps one Playwright worker:

| Group | Coverage | Build |
| --- | --- | --- |
| `apk` | WebView shell, keyboard, links; opt-in updater; native instrumented tests | App and androidTest APKs |
| `credentials-privacy` | Legacy migration/cleanup, frame isolation, diagnostic redaction | App APK |
| `credentials-lifecycle` | Encrypted deletion, process restart/page-source changes, compatible APK replacement; opt-in version update | App APK |
| `chrome` | Real Android Chrome interaction specs | None |

Shared credential helpers contain no test registration; both specs retain their
original test bodies and opt-in skips. Every spec belongs to exactly one group,
and instrumentation runs only in `apk`. No group still means all specs plus
instrumentation; `--group=apk` now selects the shell scope, so use no group to run
all Android coverage. Flaky Hunt uses the same Android groups. Each additional
APK group pays its own build, emulator boot and fixture setup; there is no shared
build artifact dependency delaying the start of tests.

## Measurement and expected tradeoff

On 2026-11-15, nine successful runs were sampled: PR Test
[43665089336](https://github.com/NoReasonKen/PttChrome/actions/runs/43665089336),
[43672076043](https://github.com/NoReasonKen/PttChrome/actions/runs/43672076043),
[43680744633](https://github.com/NoReasonKen/PttChrome/actions/runs/43680744633),
[43682224556](https://github.com/NoReasonKen/PttChrome/actions/runs/43682224556),
[43692063890](https://github.com/NoReasonKen/PttChrome/actions/runs/43692063890);
Deploy to GitHub Pages
[43666042987](https://github.com/NoReasonKen/PttChrome/actions/runs/43666042987),
[43672921434](https://github.com/NoReasonKen/PttChrome/actions/runs/43672921434),
[43681500151](https://github.com/NoReasonKen/PttChrome/actions/runs/43681500151),
[43692872201](https://github.com/NoReasonKen/PttChrome/actions/runs/43692872201).

| Before splitting | Observed range |
| --- | --- |
| Each of four offline test steps (including dependency install) | 343–563 seconds |
| Offline job overhead outside that step | 33–54 seconds |
| APK job | 420–702 seconds |
| APK emulator step | 332–588 seconds |

The slowest offline shard changed between runs. These were different commits and
runner CPU identities were not compared; the sample establishes the bottleneck,
not a causal CPU explanation or a measured speedup. It contains no 13–15 minute
APK job.

The [example APK job](https://github.com/NoReasonKen/PttChrome/actions/runs/43682224556/job/132717656748)
spent 48 seconds building, 524 seconds in its emulator step and about 7.6 minutes
in Playwright. Shell cases summed to 78.4 seconds, the seven active credential
cases to about 332 seconds, and 12 instrumented cases to about three seconds.
Splitting credentials by privacy and lifecycle keeps their respective case sums
near 129 and 205 seconds instead of leaving a single 5.7-minute credential job.

The same run's offline logs contained 1,094 tests: 526 desktop, nine Firefox, 422
other mobile and 137 stacked-navigation cases. Their summed test durations were
3,232, 74, 2,691 and 1,170 seconds respectively. Dividing by four workers and the
chosen shard counts, then adding roughly 40–51 seconds of setup, gives optimistic
job estimates around 3–4.5 minutes. Current collection includes additional cases.
Worker scheduling, startup costs, runner variation and available Actions
concurrency make actual results differ. More cells increase total setup work and
runner minutes; measure both PR and post-merge runs before claiming a wall-clock
improvement. No retry, timeout or assertion is relaxed to obtain faster results.

Local collection verified that all 1,100 ordinary offline cases appear exactly
once across the nine cells (desktop: 135/135/134/134; mobile UI: 142/141/142;
mobile stack: 69/68). Collection also checks the Android partition against the
whole Android project: 21 cases, partitioned as 5/4/4/8 in the table's group order,
including opt-in cases even when they will be skipped.
