# 官方版（robertabcd/PttChrome）本機啟動

> 基底：`robertabcd/PttChrome @ dev`（term.ptt.cc 的原始碼，即本 repo），已升 React 19。
> build toolchain：Vite 8（Rolldown 核心；React plugin 走內建 oxc transform，無 Babel）。

## TL;DR

For a new checkout, run `yarn setup` once before starting development. It installs
the pinned dependencies, explicitly runs `yarn prepare` (Yarn 4 does not run the
custom `prepare` lifecycle automatically), and verifies that Git uses the
checkout's pre-commit checks. After deleting or recreating local Git/Husky
configuration, run `yarn prepare` and `node scripts/check-git-hooks.mjs` again.
This setup does not install browser system libraries or the Android SDK.

### Credential checks

The pre-commit hook scans the staged Git snapshot for recognizable credentials,
private-key headers, signing stores, local environment files, and actual Google
browser API key values. Cleaning only the working copy does not clean the index.
Remove a blocked value and stage the corrected file before committing.

The pre-push hook (`scripts/scan-push.mjs`) applies the same rules, including the
credential file names, to what each commit not yet on a remote branch adds, its
message, and the messages of pushed annotated tags. It catches what skipped the
commit hooks (`git commit --no-verify`) or was removed again by a later commit. If a
named value was ever pushed anywhere, revoke it. Rewrite the commit or tag that the
check names before pushing: a removal commit still publishes it. The local path check
below runs in the same hook, and a push with both problems reports both.

Run `yarn check:credentials` to check the entire tracked index, as the reusable CI
unit job does. Findings show only file, line and rule; values are withheld.
This signature check does not detect every possible credential format. Keep
private material outside Git and review configuration changes.

Firebase browser API keys remain visible in built JavaScript. Keeping their
values out of source supports rotation; authorization still depends on API
restrictions, Auth, Firestore rules and App Check. The production-build regression
uses fake inputs to verify the actual client config and exclude debug bypasses.

### Local path checks

A home folder path names its owner, so `scripts/scan-local-paths.mjs` blocks two
things: a path into a real account's home folder (Linux, macOS, Windows, WSL), with
this machine's own home folder also in the forms tools derive from it, and a tracked
symlink whose target is absolute or leaves the repository. It checks:

- `pre-commit`: the staged files;
- `commit-msg`: the message;
- `pre-push` (`scripts/scan-push.mjs`, with the credential check): what each commit
  not yet on a remote branch adds, its message, and the messages of pushed tags. A path that a later commit removes is still published
  with the earlier commit, so rewrite the commit that the check names;
- `yarn check:local-paths`: the entire tracked index, in the CI unit job and before a
  GitHub trial run.

Findings show the file and line, or the commit, and the rule; paths are withheld.
Write a relative path or a placeholder such as `<checkout>` instead. Accounts that name
nobody (`node`, `runner`, `someone`) pass: `GENERIC_ACCOUNTS` in
`scripts/local-path-patterns.mjs` lists them.

### Lint

Run `yarn check:lint` to check all JavaScript for undefined names and unused
imports or variables; `.oxlintrc.json` holds the two rules and the globals each
folder may use. The pre-commit hook runs it on staged files and the CI unit job
on the whole tree. Prefix a name with `_` to keep an unused variable on purpose.

Run `yarn doctor` to check basic readiness before development. Add `--browser`
for an actual Chromium/Firefox launch check, or `--android --web` for ADB and
desktop-to-development-server reachability. See
[the environment doctor](local-env-troubleshooting.md#environment-doctor)
for optional device checks, scope, and exit statuses.

```powershell
cd <專案根目錄>
yarn start
# 瀏覽器開 http://localhost:8080
```

跑起來後瀏覽器應出現 PTT 登入畫面。`Ctrl+C` 關閉 server。

**改了程式碼或 pull／切換分支之後，`Ctrl+C` 停掉 server 再重新 `yarn start`（手機用的 `yarn start --host` 也一樣），重啟只要幾秒。** dev server 關掉了自動重載（`vite.config.mjs` 的 `server.hmr: false`）：存檔時已開著的頁面（電腦瀏覽器、手機 App 的 dev server 模式）不會自己重載，也不會因此再自動登入一次 PTT，所以畫面上仍是舊程式。手動重新整理通常就會拿到新程式，但改了 `vite.config.mjs`、`.env.local` 或新增套件時只有重啟才生效，一律重啟最單純。server 重啟後，開著的頁面會在幾秒內自己重新載入一次，拿到新程式。

## 為何只要一個指令

`vite`（dev server）**已內建** `/bbs` 的 WebSocket 反向代理，並把 `Origin` 改寫成 `https://term.ptt.cc` 以通過 PTT 白名單（見 `vite.config.mjs` 的 `server.proxy`）。dev 模式預設連線站台是 `wstelnet://{pageHost}/bbs`（`vite.config.mjs` 的 `define` → `process.env.DEFAULT_SITE`），runtime 由 `util.js#resolveDefaultSite` 把 `{pageHost}` 換成 `location.host`，所以永遠打到「開這個頁面的那台」dev server proxy。**不可寫死 `localhost`**：手機用區網位址（`yarn start --host`）開站時 `localhost` 是手機自己，連不到 proxy。

```
瀏覽器 :8080 ──ws /bbs──▶ Vite dev server proxy（改 Origin→term.ptt.cc）──▶ wss://ws.ptt.cc/bbs
```

所以**直連真 PTT、不需要任何中繼或第三方 proxy**。

## 必要設定 / 踩雷

| 項目 | 說明 |
|---|---|
| Node ≥ 20.19（跑測試需 ≥ 22） | Vite 8 的下限 20.19；Vitest 5 要求 ≥ 22。裝最新 v24 一次滿足。`yarn test:unit` 的 unit-browser 另需 `yarn playwright install chromium`。 |
| 用 **Node** 跑，不要用 bun | bun 跑 dev server 的 ws proxy 不轉發 upgrade。確認 `node` 已在 PATH。 |
| 套件管理用 **yarn** | repo 為 yarn 專案（Yarn v4，`node-modules` linker，`.yarnrc.yml`）。Node 內建 corepack：`corepack enable` 即可用 `yarn`（版本由 `package.json` 的 `packageManager` 鎖定 4.x）。CI 用 `yarn install --immutable`（非 `--frozen-lockfile`）。 |
| `node_modules` | 已存在直接用。需重裝時 `yarn install`。 |
| 連外網 | 需能連到 `wss://ws.ptt.cc/bbs`。 |

## 雲端 session（Claude Code on the web）

環境由兩段接力，目標是開 session 就能直接跑 unit／offline e2e：

| 階段 | 做什麼 | 在哪 |
|---|---|---|
| 環境 Setup script（建環境時跑一次，結果被快取） | Node 24、corepack/Yarn 4、`yarn install --immutable`、`yarn playwright install --with-deps chromium firefox`、字型對齊 CI、clone `3rd_script/pttbbs`／`ptt-term` | `scripts/cloud-setup.sh` |
| SessionStart hook（每個 session；本 fork 目前未設定，要用時在 Claude Code 設定加 hook 執行 `node scripts/check-remote-commits.mjs`） | 快取比 dev 舊時補上：`yarn.lock` 比 `node_modules` 新 ⇒ `yarn install --immutable`；`playwright-core` 要的 chromium／headless shell／ffmpeg／firefox revision 不在 ⇒ `yarn playwright install chromium firefox`。裝不起來才退回提醒；字型對齊 CI 沒做過就補做 | `scripts/check-remote-commits.mjs`（`CLAUDE_CODE_REMOTE=true` 才自己裝；本機只提醒） |

環境設定的 Setup script 欄位只放下面兩行（不假設當下工作目錄就是 repo），之後改 `scripts/cloud-setup.sh` 即可，新 session 生效：

```bash
f="$(find / -maxdepth 6 -path '*/scripts/cloud-setup.sh' -not -path '*/node_modules/*' 2>/dev/null | head -1)"
if [ -n "$f" ]; then bash "$f"; else echo "[setup] 找不到 scripts/cloud-setup.sh"; fi
```

Setup script 的輸出記在 `/root/.cache/pttchrome-cloud-setup.log`（第一行是呼叫端工作目錄、各步驟成敗），環境設定頁看不到，在 session 裡 `cat` 它查。

為什麼要第二段：Setup script 的結果被快取，dev 之後升了 `@playwright/test` 時，新 session 拿到的瀏覽器 revision 是舊的，unit-browser 與 e2e 會整批 `Executable doesn't exist`。headless shell 的目錄名是底線（`chromium_headless_shell-<rev>`），只查 chromium 本體會漏報。

**字型對齊 CI**（`scripts/cloud-fonts.mjs`）：雲端容器多裝了 CI 的 Playwright image 沒有的 DejaVu，終端機字型 `MingLiu, monospace` 在 Linux 落到 monospace＝DejaVu Sans Mono（CI 是 WenQuanYi Zen Hei Mono），字寬不同 ⇒ `screen_sanity` 的 `gridMisaligned`、`recording_triage` 在雲端必紅、CI 綠。以 fontconfig `rejectfont`（`/etc/fonts/conf.d/99-pttchrome-ci-parity.conf`）排除，不刪套件。雲端看到這兩支紅，先 `fc-match monospace` 確認不是 DejaVu。

## 指令對照

`yarn kill:dev` verifies the process identity and checks that the selected
listener disappears before reporting success. Failed inspection or stopping
returns a nonzero status. For session cleanup, use `yarn kill:dev --own` to limit
the operation to the PID recorded by this checkout; a missing PID file is a
no-op. A linked worktree always applies that restriction. A retained unrelated
service must be handled by its owner before starting Vite on the same port.

| 動作 | 指令 |
|---|---|
| 啟動 dev server | `yarn start`（= `vite`） |
| 打包 production | `yarn build`（= `vite build`，自帶 emptyOutDir 清舊產物） → 產出 `dist/` |

production build（`yarn build`）預設站台是 `wsstelnet://ws.ptt.cc/bbs`，純靜態部署時瀏覽器**無法直連**（Origin 白名單），需自備會改寫 Origin 的反向代理、或部署在白名單網域、或用瀏覽器擴充改寫 Origin（見 `origin-rewrite-extension.md`）。本機開發用 `yarn start` 不受此限。

### 連自訂 proxy（設定頁，預設關閉）

使用者要連自訂 proxy（如 Cloudflare Worker 中繼），在**設定 → 連線**勾選「透過 proxy 連線」並填入 Proxy 位址即可，不必改 build、也不必裝其他套件：

- 位址可填裸 host（如 `ptt-proxy.example.workers.dev`，自動補 `wsstelnet://` 與 `/bbs`）或完整 `ws(s)telnet://host/path`。預設位址為公開 CF Worker 中繼。
- 偏好存於 `pref_storage.js`（`useProxy` / `proxyUrl`），組站邏輯為 `util.js` 的 `proxySiteFromPrefs()`，於 `main.jsx` connect 時套用。
- **連線在啟動時建立，改設定後須重新整理才生效**。

連線優先序（`main.jsx`）：`?site` 覆寫（預設關）→ proxy 偏好 → `DEFAULT_SITE`。

#### `?site=` query 覆寫（預設關閉）

`ALLOW_SITE_IN_QUERY` 預設為 **關閉**（`vite.config.mjs`），網址的 `?site=` 會被忽略（避免被任意連結／頁面導向任意 WebSocket host）。需要時 build 設 `ALLOW_SITE_IN_QUERY=yes` 重新開啟：

```
https://<部署網址>/?site=wstelnet://your-proxy.example.com/bbs
```
