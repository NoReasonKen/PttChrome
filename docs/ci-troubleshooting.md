# CI 故障對照表

`yarn ci:status` 紅了、但失敗的 job／step 看起來與被測 code 無關時查這裡；新增 CI job 前讀最後兩條。

Failure summaries include bounded context around earlier test/setup errors and
the job's last 40 lines. Terminal escape sequences are removed before credential
redaction and excerpting. Omission markers and shortened long lines keep the
output small; the script still returns the original CI failure status. If the
summary lacks the cause, inspect the full job log in GitHub Actions and redact
private data before sharing it. Known credential formats are covered, not every
possible secret representation.

- **nightly `Flaky Hunt`（`.github/workflows/flaky-hunt.yml`）**：每天在 dev 上把 unit／integration 各連跑 N 輪、offline e2e、逆境圖片 e2e（adverse 三桶）與 usage test（`suite=e2e-usage`）`--repeat-each=N`（預設 10；usage 每次 Back 的耗時表在該 job 的 summary，原始值在 `back-times-*` artifact 保留 90 天，`scripts/back-times-reporter.cjs`）；Android 模擬器 e2e 每週一次（窗起點週六 UTC＝台灣週日 05:00 那輪，`--repeat-each` 預設 5，`scripts/flaky-hunt-gate.mjs#decideAndroid`；手動 dispatch 要明確選 `suite=android`，`all` 不含）。它的紅＝**真的 flaky**（框架層不 retry），處置是照該 issue 找根因修，不是重跑。`yarn ci:status` 不把它算進 push 的 CI（同 sha 也排除）。完整流程：
  - **排程保證**：GitHub schedule 會延遲（實測天天晚 ~3h、最多 +5h）也可能被丟，所以掛三個非整點 cron（UTC 21:17／03:17／09:17＝台灣 05:17／11:17／17:17）。最前面的 `gate` job 查本 workflow 在 dev 上自最近一次 UTC 21:00 起、**比自己早**建立的 run：有 success／failure 或還在跑／排隊的 ⇒ 其餘 job 全跳過（gate-only 的短 run）；cancelled 不算。`workflow_dispatch` 永不跳過，但在 dev 上手動跑過也算「今天跑過」（`scripts/flaky-hunt-gate.mjs`）。concurrency 按 ref 分組、`cancel-in-progress: false`：後到的排隊等前一輪結束再由 gate 跳過；PR branch 的驗證 dispatch 與 dev 的 nightly 互不取消。
  - **紅了開 issue**：report job 開／續寫追蹤 issue「Nightly flaky hunt 失敗」（掛 label `flaky-hunt`，查詢走 label 不走搜尋索引；body 含 run／ref／commit）。只有 dev 上的 run 會寫；在工作分支 dispatch 用來驗修正或收證據，紅了看 run 本身。
  - **超過時限也回報**：被 `timeout-minutes` 砍掉的 job 結論是 `cancelled` 不是 `failure`，跟人手動取消一樣。report job 的條件是 `!cancelled()`（手動取消整個 run 不回報）加上「有 job failure 或 cancelled」，腳本再用 job 的 check annotation「has exceeded the maximum execution time」確認是超時才寫。留言列出超時的 job／shard、註明不是測試失敗；那個 shard 超時前已經紅的測試照樣列出（Playwright 沒跑到失敗摘要時取 `✘` 行）。還沒跑到的測試就是沒檢查到。
  - **沒有自動修復**：新開 issue 或留言**不會啟動任何人**（帳號沒有雲端排程任務）。要修的清單在追蹤 issue body 最上面，session 從那裡挑；修法照舊：PR → CI 綠 → 在 PR branch dispatch 驗證（可選 `suite`＋`grep` 只跑出事的那條、把 `repeat` 拉到 ≥50）→ merge。
  - **未解清單**（`scripts/flaky-hunt-report.mjs`）：report 維護 open 追蹤 issue body 裡 `<!-- flaky-unresolved:start -->`／`end` 之間的區塊，每條失敗測試一列（checkbox、suite、project、檔案、標題、首見、末見、晚數、最後一次 run；同一晚只算一次，晚＝UTC 21:00 起的窗）。區塊外一個 byte 都不動；marker 不見或壞掉、有讀不懂的 task 列、或 body 會超過 GitHub 上限 ⇒ 不改 body，只在當晚留言註明。修好的人打勾並在該列尾端寫修正 PR（`fix #123`）；打勾的測試在含該修正的 commit 上又紅 ⇒ 取消勾選、標 `seen again`，判斷不出來也取消。超過大小上限時先丟最舊的已勾列，再丟未勾的並在區塊內註明條數。既有的 issue 沒有區塊時要先手動放上 marker。Android 的失敗不收集，不會進清單。`DRY_RUN=1` 只印不寫。
  - **去重規則**（守護 `tests/unit/flaky_hunt_report.test.js`，目的是只有一個追蹤 issue）：只有「`schedule`＋沒有 open 的同名 issue＋這輪跑的 commit 仍是 dev HEAD」才新開；其餘只續寫 open 的、否則最近關掉的那個（不 reopen）。`workflow_dispatch` 是驗證修正用的，不新開。**過時紅**（nightly 晚開跑，跑的期間修正已 merge）不新開：留言標註「此 run 的 commit 已非 dev HEAD」。
  - **watchdog**：每次 run（不管紅綠，只在 dev）檢查 open 的 flaky issue，`createdAt` 超過 3 天且沒有 label `flaky-stalled` ⇒ 加 label 並 @ repo owner 一次（沒有人會自動接手、nightly 只留言；`actions/stale` 會被 nightly 留言重置，不能用）。見 `scripts/flaky-hunt-watchdog.mjs`。
  - 靜態守護（cron ≥2 條非整點、concurrency 含 `github.ref` 且不 cancel、gate 被所有 job needs、watchdog `always()`）＋gate／watchdog 純函式：`tests/unit/flaky_hunt_workflow.test.js`。

- **nightly `PTT Source Screens`（`.github/workflows/ptt-src-screens.yml`）**：每天用 upstream pttbbs HEAD 的原始碼產生畫面
  （`tools/ptt-src-screens/`，不架站）餵給本專案的解析器。紅了開／續寫 issue「PTT 原始碼畫面檢查失敗」（label `ptt-src-screens`，
  不會啟動任何人，session 從 open 的 issue 清單找；去重規則同 flaky hunt）。`generate` job 紅＝upstream 改了 driver 用到的 API：修 `tools/ptt-src-screens/driver.c`（與 `generate.sh`），再依 `docs/ptt-src-screens.md` 的 "Screens upstream no longer draws" 重新產生，重產前先把 app 在 PTT 上仍須讀懂的畫面的舊 fixture 複製到 `tests/unit/fixtures/ptt_src_screens_legacy/`；`check` job 紅＝解析器判錯。
  全綠但畫面與 repo 的 fixture 不同 ⇒ 低優先 issue「PTT 原始碼畫面有變動」（更新 fixture 即可）。
  只有 PR 觸發的 run 算進 `yarn ci:status`（schedule／dispatch 的 run 與 flaky hunt 同為 `isSideRun`，連結論都不進）；
  有 paths 過濾 ⇒ 不可加進 required checks。完整說明見 `docs/ptt-src-screens.md`。
- **`Headline Board Review`（`.github/workflows/headline-review.yml`）**：每月 1–7 日每天兩次（UTC 01:23、05:47；排程會延遲也可能被丟），讀頭條服務
  上個月的檢討結果、開一個通知 issue（label `headline-boards`，一個月一個，body 的 marker 去重）。檢討和改名單都是服務自己做的，run 紅了
  只代表 issue 沒開成（`gh` 或腳本壞了），下一次排程會再試；服務沒有回應不會紅，3 日起開「還沒有結果」的 issue。手動在 dev 上 dispatch 也可以，
  寫過的月份不會重複寫。`isSideRun`，不算進 `yarn ci:status`。規則見 `docs/ptt-headlines.md`「看板名單」。
- **deploy job 偶發 `actions/deploy-pages@v5` timeout**：Pages 服務端卡在 `deployment_in_progress`，輪詢約 76s 後 `##[error]Timeout reached, aborting!` 並取消部署 → **測試/build 全綠但 run 紅、站台停在舊 commit**。屬 Pages 基礎設施問題，非本專案 code。判準：該 run 只有 `deploy` 一個 job 紅、`test-*`／`build` 全綠。處置：重跑失敗 job（`POST /repos/{o}/{r}/actions/runs/{id}/rerun-failed-jobs`；`ci:status --rerun-failed` 目前只認 integration flaky，不會自動重跑它）。**事後必須確認 `github-pages` 環境最新一筆 deployment 的 sha 是本次 commit 且 state=success**，否則站台仍是舊版。
- **Android e2e 分組 job 卡在模擬器關閉、撐到 job 時限被取消**（`test-e2e-android-group`，30 分鐘）：log 最後是 `Terminate Emulator` 的 `OK: killing emulator, bye bye`，之前測試全過（`8 passed`），之後沒有任何輸出直到 `The job has exceeded the maximum execution time`；`test-e2e-android` 因此紅、**Pages deploy 被跳過**（站台停在舊 commit）。屬 runner／模擬器基礎設施問題，非被測 code：`ReactiveCircus/android-emulator-runner` 在 script 結束後才下 `adb emu kill`，模擬器沒退出時 step 會一直等。現在 script 最後自己呼叫 `scripts/stop-android-emulator.sh`（`emu kill` 限時 20 秒、30 秒內沒退出就 SIGKILL，並保留測試的 exit code），所以測試失敗仍然紅、只有關閉有時限，action 的 teardown 不再有東西可等（`test.yml` 與 `flaky-hunt.yml` 同步）。處置：若仍出現，重跑失敗 job（同上方 deploy 條目的 `rerun-failed-jobs`），**事後確認 `github-pages` 環境最新一筆 deployment 的 sha 是本次 commit 且 state=success**。
- **e2e job 紅在「裝瀏覽器」而不是測試**：`npx playwright install --with-deps` 會先跑 `apt-get update`，
  只要 runner image 內建的**第三方 apt 來源**處於發布中間態（`Release` 宣告的雜湊 ≠ 實際 `Packages.gz`），
  `apt-get update` 就整包回 100 ⇒ `Failed to install browsers` / `exited with code: 100` ⇒ 瀏覽器連下載都沒開始、
  **一條測試都沒跑**，但看起來像 e2e 整批爆炸。判準：失敗 step 的 log 只有 apt 的 `Hash Sum mismatch`，
  沒有任何 spec 名稱；`test-unit`／`test-integration` 全綠。**重跑無效**（不是隨機掉包，是上游 index 不一致，
  可直接抓 `dists/stable/Release` 與 `Packages.gz` 自行比對 sha256 確認）。
  Current E2E jobs use the official Playwright image's browsers and system
  libraries; do not add `playwright install`. The image version comes from
  `playwright-version` and `yarn.lock` (`scripts/playwright-version.mjs`), never
  a separately pinned tag. An unavailable image (`manifest unknown`) means the
  official image has not been published yet.
- **Missing process inspection tool in an E2E container**: `spawnSync lsof ENOENT`
  means `kill:dev` cannot inspect existing listeners, so tests stop before boot.
  The official image omits `lsof`. Both offline/adverse jobs in `test.yml` and
  their repeat jobs in `flaky-hunt.yml` use the image's default root user with
  `--ipc=host`. After checkout, they call `.github/actions/setup-e2e`, which
  installs `lsof` with apt and configures Node.js, Corepack, and Yarn caching.
  Keep that shared environment setup in the composite action rather than
  duplicating it in job definitions. It does not reinstall browsers or bypass
  process verification. Unit containers retain `--user 1001 --ipc=host` and
  their existing setup. The workflow contract is
  checked by `tests/unit/ci_playwright_container.test.js`; actual installation
  and container execution must also pass CI.
- **Firefox refuses the root E2E container's inherited home**: a launch error
  about running as root in another user's session means the job's `HOME` is
  owned by the runner user. `offline-firefox` overrides only its browser launch
  environment on Linux CI with UID 0, using the account home reported by
  `os.userInfo().homedir`. Do not use `os.homedir()`, which follows the inherited
  `HOME`, or change the whole job's home and Yarn cache location. Other users,
  platforms, and local runs retain their environment. The existing Firefox
  sandbox setting and IPv4 fallback preference remain in place; regression
  coverage is in `tests/unit/e2e_firefox_localhost.test.js`.
- **部署鎖只鎖 `deploy` job**（`deploy.yml`，`concurrency: pages`）：放 workflow 層級會讓連續 push 的測試整輪排隊
  （畫面「waiting for Deploy to GitHub Pages #N to complete」）。代價是舊 commit 可能晚於新 commit 拿到鎖 ⇒
  deploy job 拿鎖後先比對 branch head，不是最新就略過部署（step 顯示 skipped 屬正常）。新 commit 若測試紅，
  站台停在更早的版本，修好再 push 即可。守護 `tests/unit/ci_deploy_concurrency.test.js`。
- **The `test` job of a dev run is skipped**: normal. The `tested` job found that a PR already passed PR Test on
  the same files; its log line names the PR and the run. When it says no unexpectedly, that line has the reason,
  and the full tests run. To force them, start the workflow by hand. Rules:
  [CI test scopes](ci-test-splitting.md#dev-pushes-that-a-pr-already-tested).
- **integration job（Firebase Emulator in Docker）timeout**：舊的偶發 `waitForCloud timeout: upload` 根因是 emulator「回 HTTP」不等於「暖好」——首次 Firestore 寫入要付 JVM 暖機（本機量 ~1.5s，4 核滿載 ~2s），落在第一條測試的 poll deadline 裡。現由 `scripts/run-integration.mjs#warmUp` 在 vitest 前先做一次 auth signUp＋Firestore 寫入付掉；**測試框架層不准 retry**（守護 `tests/unit/no_test_retry.test.js`，重試會把 flaky 吞成綠）。之後再紅一律當真錯查根因；只有 `not ready in …ms`／`warm-up failed`（image 拉取或 emulator 起不來，測試還沒跑）才屬基礎設施，可用 `yarn ci:status --rerun-failed`。本機跑 `yarn test:integration` 需 **Docker**（無 Docker 只能靠 CI）。
- **GITHUB_TOKEN 造成的事件不會再觸發 workflow**（GitHub 防遞迴，例外只有 `workflow_dispatch`／`repository_dispatch`）：任何在 Actions 內做 merge／push 的步驟若用 `secrets.GITHUB_TOKEN`，產生的 push **不會**觸發 `deploy.yml` 的 `on: push` → 站台靜默停在舊 commit（實例 PR #16）。`dependabot-auto-merge.yml` 因此改用 GitHub App installation token（secret `AUTOMERGE_APP_CLIENT_ID`／`AUTOMERGE_APP_PRIVATE_KEY`），勿改回 GITHUB_TOKEN。查驗方式：merge commit 的 SHA 上要看得到 `Deploy to GitHub Pages` run（`event: dynamic` 的 run 是 GitHub 動態 workflow，不算）。
- **每個 PR 都紅 X、`Dependabot auto-merge` 是 `startup_failure`**（"GitHub restricts `pull_request_target` on public repositories by default"）：2026-12-03 起 GitHub 預設禁止公開 repo 使用 `pull_request_target`。解法是 `dependabot-auto-merge.yml` 改用 `pull_request` 觸發（GitHub 文件的 Dependabot auto-merge 標準做法），不要放寬 repo 的 Actions policy。Dependabot 觸發的 run 只拿得到 **Dependabot secrets**，所以 `AUTOMERGE_APP_CLIENT_ID`／`AUTOMERGE_APP_PRIVATE_KEY` 必須設在 Settings → Secrets and variables → Dependabot；目前 repo 還沒有，補上之前 Dependabot 的 patch／minor PR 會在 `Mint GitHub App token` 步驟失敗。
- **CodeQL 是 advanced setup（`.github/workflows/codeql.yml`），default setup 已停用，勿再開**：default setup 對 java-kotlin 只能 `build-mode: none`，而 Kotlin（`android/`）必須編譯 ⇒ 每次 push 紅 `could not process any of it using the 'none' build mode`。兩者不能並存（advanced 上傳會被拒）。新增語言改 matrix；category 維持 `/language:<lang>`（與舊 default setup 相同，alert 才延續）。
- **CodeQL 綠燈不代表每個檔都分析到**：解析失敗的檔只在 Analyze job 的 log（`Could not process some files due to syntax errors`）和 Security → Code scanning → Tool status 出現，workflow 照樣 success。JavaScript extractor 會把**以 `import.meta` 開頭的陳述式**當成 import 宣告，在 `.` 報 `Unexpected token`（`if (import.meta.hot) import.meta.hot.dispose(…)` 就中）⇒ 先存進區域變數再用（`const hot = import.meta.hot;`）。放在運算式中間（`const x = import.meta.glob(…)`）沒事。
- **`test-e2e-android` failure**: inspect the failed `test-e2e-android-group` cell
  (`apk`, `credentials-privacy`, `credentials-lifecycle`, or `chrome`) and its final
  verdict. Exit 2 means no valid conclusion from the environment; exit 1 means a
  real assertion failure. Download `e2e-android-<group>-attempt-N`, including the
  whole-device `device-screen.png` and `logcat-crash`, and consult
  [Android E2E pitfalls](android-e2e.md). New system dialogs need fixture handling.
  Instrumentation belongs only to `apk`; its raw output is
  `android/app/build/outputs/androidTest-results/am-instrument/am-instrument.txt`.
  A credentials-lifecycle case whose app does not reach the foreground or whose
  WebView does not attach within the 60 s reopen budget now ends as exit 2 with
  `[android-env]`, the `reopen-device-screen` and `reopen-logcat-tail` attachments
  and per-step timings in the log, instead of a 180 s test timeout (#371); rerun
  such a cell once, and investigate if it repeats.
  Zero passing tests is never success. Emulator boot timeout and an SDK download
  failing with `Error on ZipFile unknown archive` occur before tests and permit
  failed-job reruns. The system-image cache reduces repeated downloads; its
  contract is checked by `android_e2e.test.js`.
- **`Android APK`（`android.yml`）不可加進 required checks**：它有 `paths` 過濾，沒動 `android/**` 的 PR 永遠不會跑 ⇒ required 會讓那些 PR 卡在 pending。
- **Code scanning 的 alert 用 REST API 處理**：`PATCH /repos/{o}/{r}/code-scanning/alerts/{n}`，body `{state, dismissed_reason, dismissed_comment}`；`dismissed_reason` 只吃 `false positive`／`won't fix`／`used in tests`。兩個硬限制：**`dismissed_comment` 上限 280 字元**（超過回 422，訊息才會說「Only 280 characters are allowed」，先寫長版會白做一次）、**已 dismissed 的 alert 不能直接改 comment**（回 400 `Alert is already dismissed.`），要改必須先 `{"state":"open"}` 再重新 dismiss。
- **誤判一律寫進 `.github/code-scanning-dismissals.json`，由 workflow `code-scanning-dismiss.yml` 自動 dismiss**（dev 的 CodeQL 跑完接著跑，也可手動 Run；用 GITHUB_TOKEN 的 `security-events: write`，不需 PAT）。以 rule＋path 比對、不比行號，所以同檔同規則的新 alert 也會被關：加列前先確認該檔沒有別的真問題。雲端 Claude session 打不到 code scanning API（agent proxy 把 api.github.com 的認證換成 Claude App token，env 放 PAT 也沒用），只能走這條。
- **`CodeQL` is a required check since 2026-12-23**: it fails when a PR adds a high-severity alert, although every
  `Analyze (...)` job is green; before, such a PR still merged. Fix the reported code. The dismissal list above is
  applied only after dev's CodeQL run, so for a false positive in an open PR dismiss that alert with the `PATCH`
  above, and add it to the list too if it would come back on dev.
- **新增 CI job 時步驟順序必須是 `setup-node（取 node）→ corepack enable → setup-node（帶 cache:yarn）`**（照抄現有 job）：`cache: yarn` 會在 corepack 生效前跑 `yarn cache dir`，命中 runner 內建 yarn 1.22 → 遇 `packageManager: yarn@4.x` 直接掛在 setup-node 步（症狀 `current global version of Yarn is 1.22.22`）。**例外：`proxy/*-worker` 是 npm 子專案**（各自帶 package-lock，在 `test-integration-and-workers` job 裡跑），不走 corepack，用 `cache: npm` + `cache-dependency-path`。
- **新增 CI job 後要同步分支保護的 required checks**（`dev` 分支，repo 設定、**repo 裡看不到** ⇒ 最容易漏）：目前 `test / *` 的九個 job 與 `CodeQL` 是必跑 gate（現況：`gh api repos/{o}/{r}/branches/dev/protection/required_status_checks -q .contexts`）。漏加的後果是 Dependabot 的 `--auto` 合併不等那個 job ⇒ 它紅著也會被併進去。用 append endpoint 加，**別用整份覆蓋的 PUT**（會把其他保護欄位清成預設）：`POST /repos/{o}/{r}/branches/dev/protection/required_status_checks/contexts`，body `{"contexts":["test / <job>"]}`。context 名是 `<workflow job 名稱前綴> / <job id>`，reusable workflow 下就是 `test / <job>`。
- **`test-unit` 也跑在 Playwright image 裡**（unit-browser project 要真 Chromium，見 `docs/build-modernization.md`「Vitest Browser Mode」）：容器規則與 e2e job 相同。`Executable doesn't exist` ＝ `playwright` 與 `@playwright/test` 版本不一致（守護 `ci_playwright_container.test.js`）。
- **unit 耗時看 runner 抽到的 CPU 型號，不是核心數**（CONFIRMED，14 輪：`nproc` 恆 4，AMD EPYC 7763 比較新的 EPYC 9V74／Xeon 8573C 等慢約 1.5 倍）：同一份 code 耗時差一倍屬正常，`Runner CPU` step 印了型號可對照。`--maxWorkers` 調參沒有意義。
- **CI duration and scope splitting**: ordinary offline CI has desktop/Firefox,
  mobile controls, and stacked-navigation scopes (3/6/2 shards); Android has shell,
  credential privacy, credential lifecycle, and Chrome groups. See
  [timing evidence and tradeoffs](ci-test-splitting.md). Stable aggregate checks
  require every cell, so matrix changes do not change branch-protection contexts.
  Compare several runs and runner CPU types before attributing slowdowns. Each
  cell pays setup; add shards when test execution dominates, rather than splitting
  into jobs shorter than their fixed setup. Retain four offline workers per
  four-vCPU runner (the adverse slow bucket has its existing override).
- **已判定不做**：關掉每條都錄的 video（失敗現場唯一的影像，見 `playwright.config.js`）；live e2e 並行（共用 session 是 worker-scoped，多 worker＝多登入）。
- **runner 變慢（整個 job 慢數倍、開頭一批 `page.goto` 逾時）**：e2e job 都有 `Runner resources`（`scripts/ci-resource-monitor.mjs start`：機型＋記憶體，背景每 10s 取樣）與 `if: always()` 的 `Runner resources report`（摘要＋逐筆），失敗 artifact 另帶 `ci-diagnostics/resources.jsonl`。**綠 run 基準（2026-10-10，`5deea56`，4 vCPU）**：offline 分片／adverse 各桶 `user+sys` avg 77–97%（本來就設計成吃滿 4 核）、`steal` 0、`iowait` avg ≤1%、load1 max 9–24（slow 桶 8 workers 最高）；Android job `user` avg 53%、開跑前等系統穩定 21s（閒置 75%）。⇒ **`user+sys` 滿是常態，不能單獨當異常訊號**。判讀：`steal` 明顯 >0＝同主機其他 VM 搶 CPU，換台機器就好 ⇒ 重跑失敗 job；`iowait` 遠高於 ~1%＝卡磁碟；兩者都正常、job 卻慢數倍 ⇒ 看取樣時間軸是不是某段 CPU 反而閒下來（卡在等待而不是算不完）。實例：adverse slow 2/2 一次 17 分（平常 3 分）、重跑即綠，當時尚無取樣，根因 `unknown`。
- **容器裡 adverse runner 的 dev server 180s 等不到**（2026-10-01 發生一次，根因 `unknown`）：再發生時看 `scripts/run-adverse-e2e.mjs#waitForDevServer` 附的 vite 輸出與各位址探測結果，不要從頭猜。
- **Auto-merge PR stuck "behind dev"**: dev requires up-to-date branches, so every dev push stalls PRs with auto-merge on. `.github/workflows/update-pr-branches.yml` (logic in `scripts/update-pr-branches.mjs`) runs on each push to dev and calls the update-branch API for each open, non-draft, same-repo PR to dev with auto-merge enabled and behind dev. It is a server-side merge of dev and never resolves conflicts: a conflicting PR is left untouched and gets one comment marked `auto-update-pr-branches:conflict` (merge dev locally, resolve, validate, push). It mints a GitHub App installation token with `actions/create-github-app-token` from the secrets `AUTOMERGE_APP_CLIENT_ID` and `AUTOMERGE_APP_PRIVATE_KEY` (the same App as `dependabot-auto-merge.yml`). The App needs Contents: write, Pull requests: write and Workflows: write (without Workflows, GitHub refuses the update when dev's new commits change `.github/workflows/`; the script then warns naming the missing permission) and must be installed on this repo. Set both secrets twice: as Actions secrets (this workflow) and as Dependabot secrets (the Dependabot workflow). It must not use `GITHUB_TOKEN`: pushes made with that token start no workflow runs, so CI would never run on the updated branch and auto-merge would wait forever. If either secret is missing the job logs a notice and succeeds without touching any PR. Dry run: `node scripts/update-pr-branches.mjs --dry-run` (read-only; needs `gh` logged in).
