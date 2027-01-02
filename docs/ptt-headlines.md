# PTT 看板頭條服務

熱門看板的近期熱門文章（概念同 JPTT 的「頭條」），由 Cloudflare Worker 從 ptt.cc 網頁版算出。
code：`proxy/ptt-headlines-worker/`（`src/core.js` 流程與公式、`src/store.js` D1、`src/index.js` cron＋API）。
測試：`proxy/ptt-headlines-worker/test/`（假 ptt.cc＋記憶體 store 跑整輪；`store.test.js` 用 miniflare 的本機 D1
跑 `D1Store` 的 SQL 並數寫入列數；`index.test.js` 同樣用本機 D1 跑 `src/index.js`），CI 在 `test-integration-and-workers` job 的一個 step 跑，結果由同名收斂 job `test-ptt-headlines-worker` 回報。

## 原則

Worker 的效率改進（CPU、subrequest、D1 寫入）是為了讓頭條排名有更多資源可用。先找最準確、最合理的
抓取和排名方法，有需要再回頭優化資源；不因為目前的限制就放棄更好的方法。

## 一輪的流程

每 30 分鐘一輪，同一輪的分數和門檻都用本輪開始時間 now：

1. 處理固定名單（見「看板名單」）上的每一板，跟它這一輪的人氣無關。`hotboards.html` 取各板人氣：名單上的板記進 D1 的
   `popularity` 表（留 24 小時，`HISTORY_SEC`），列表上每一板當天的最高人氣記進 `popularity_day`（每月檢討用）。
   頭條大小看 **24 小時內的最高人氣**：≥ 1000（PTT 顯示「爆!」）⇒ 頭條 25 篇；否則人氣/100 四捨五入，至少 1 篇
   （999 ⇒ 10，不到 150 ⇒ 1）。所以深夜人氣掉下來，白天的大板頭條照樣是 25 篇。24 小時內沒有紀錄 ⇒ 沿用上一輪頭條的大小，
   沒有頭條 ⇒ 1 篇。最高人氣高的板先處理。
   頭條顯示的人氣是本輪列表上的，不在列表上 ⇒ 紀錄裡最後一次的，再沒有 ⇒ 上一輪頭條的；看板分類和標題只有
   列表上的板有，不在列表上的沿用舊頭條的。沒有符合條件文章的板寫一份空的頭條（`items` 是 `[]`）：API 照樣列出它，網頁和 App 的
   頭條頁不顯示。
   `hotboards.html` 重試 3 次都失敗（例如 PTT 每週維護）⇒ 不結束這一輪，改用不抓列表的 hot（`{ t: "hot", history: true }`），
   照樣處理整份名單，大小看紀錄；這一輪不算進 `popularity_day`。名單是空的（`board_set` 沒有資料）⇒ 本輪結束，記一筆錯誤。
   列表只列出少數看板（維護剛結束）不用特別處理。
   同一個 task 只用一次 D1（`hotBoards`）讀名單和名單上各板的最高人氣、最後一次的人氣（本輪列表的人氣當參數併進去，
   還沒寫進表），和上一輪頭條的第 N 篇（N ＝本輪的頭條大小）的分子和發文時間，用本輪的 now 重算它的分數 S，
   記在 job（`job.boards[板].s`）。上一輪沒有頭條或不到 N 篇 ⇒ S ＝ 0。頭條大小也在 SQLite 裡算一次（才能用
   `json_extract` 只取第 N 篇），規則跟 `headlineSize` 一樣，`store.test.js` 對人氣 0–2000 檢查兩邊相同；改規則要兩邊一起改。
   本輪的人氣在 hot 之後的 flush 寫進兩個表（同一個 `db.batch` 多兩個語句，不多一次 D1；job 也在這個 batch ⇒ 重做的 hot 不會把
   一輪算成兩輪）。
2. 候選門檻依板、依文章年齡（`threshold`）：
   `thr(年齡) ＝ clamp(ceil(0.4 ×（S × (小時 + 1.5)^1.5 ＋ 2）), 2, 11)`。
   `S × (小時 + 1.5)^1.5` 是這個年齡要追上上一輪第 N 篇的分子，＋2 換回列表推文分數，取 0.4 倍當下限。
   年齡越大門檻越高（不會變低）；S ＝ 0 ⇒ 每個年齡都是 2。列表推文分數 ≥ thr(本輪的年齡) 的文章才是候選。
   ptt.cc 的 `search?q=recommend:T` 回傳列表推文分數 ≥ T 的文章，由新到舊、一頁 20 篇，所以每板搜兩段
   （`searchPlan`）：
   - 第一段 `recommend:thr(24 小時)`（門檻的最大值），往舊翻到超過 24 小時為止；
   - 只有 `thr(0) < thr(24 小時)` 時才有第二段 `recommend:thr(0)`（門檻的最小值），往舊翻到超過
     「門檻還低於 thr(24 小時) 的最大年齡」（由公式反解，再加 5 分鐘 `PASS2_SLACK_SEC` 吸收浮點誤差）。
     比這個年齡舊的文章門檻都是 thr(24 小時)，第一段已經搜到。
   每段最多 `MAX_SEARCH_PAGES`（30）頁。兩段的列合併、依 file 去重，只留列表推文分數 ≥ thr(年齡) 的。
   門檻只看 S 和本輪的 now，所以在搜尋時就濾，`seen` 只存合格的列（第二段的頁碼是 100 ＋ 頁數，
   `PASS2_PAGE`），pick／finish 讀到的就是候選文章，不必再濾；`seen` 的 JSON 和 pick／finish 每次要解析的列都少了。
   同一篇在兩段都搜到 ⇒ 留第二段（較晚抓的）那列。
3. 到期的文章全部抓內文頁數 推／噓／→（只用 indexOf，大串也 < 1ms），爆文和其他文章一樣。
   到期 ＝ 從沒抓過內文，或離上次抓已滿重抓間隔。間隔依本輪時文章發了多久：< 6 小時每輪（30 分鐘）、
   6–12 小時每 60 分鐘、12–18 小時每 90 分鐘、18–24 小時每 120 分鐘（`detailInterval`／`detailDue`）。
   `DETAIL_TOP` 是每板每輪非爆文的上限，目前 `Infinity`（不設上限）；改回 40 ⇒ 到期的非爆文依列表分數
   取前 40 篇，不到期的不佔名額，由後面的候選補上。
   只數第一個 `※ 發信站` 簽名行之後的推文：ptt.cc 只看格式和顏色就把一行畫成推文（pttweb
   `matchPushLine`），內文裡照顏色抄的假推文也會有 `push-tag`。作者編輯文章時另外偽造簽名行就擋不住。
   同一頁順便找**文章的圖片**（`findLinks`，見「文章的圖片」），在 finish 之前找好，新的頭條和它的圖片同時出現。
   圖片前面的區還有其他連結 ⇒ 記下來；這篇排進頭條時，finish 先讀那些頁的預覽圖再寫頭條（見「連到的網頁的圖片」）。
4. 分子：抓過內文 ⇒ 最後一次抓到的 `推 + 0.5→ − 0.5噓 − 2`，不管多久以前抓的，也不跟列表分數取較大值；
   沒抓過 ⇒ `列表推文分數 − 2`。分數 ＝ 分子 / (小時 + 1.5)^1.5（`DECAY_OFFSET` 1.5、`DECAY_POWER` 1.5）。
5. 上一輪頭條裡超過 24 小時的文章沿用快取的分子，用新的 now 重算；24 小時內的以本輪搜尋結果為準
   （搜不到 ⇒ 列表推文分數已低於門檻或被刪，移出）。
6. 搜尋整個失敗的板（一頁都沒搜到：第一段的第 1 頁重試 3 次都失敗，而且沒有第二段、或第二段的第 1 頁也失敗，
   例如 ptt.cc 掛了）不 pick／finish，頭條留著上一輪的，下一輪再試。搜到了但沒有合格的文章（搜尋 404 或空的一頁）
   不算失敗，照常重建（只剩超過 24 小時的快取，或一篇都沒有）。
   回 200 但不是搜尋結果頁的（沒有文章列表的容器 `<div class="r-list-container`，`SEARCH_PAGE_MARK`；2026-12-14
   實抓 Gossiping 的 `search?q=recommend:99` 確認真的頁有它）當這一頁失敗、照樣重試：PTT 維護時 ptt.cc 回 200 的
   維護頁（2026-12-12 維護時 hotboards.html 就是這樣「解析不到看板」），不能當成「沒有結果」把頭條清掉。
   連續 `OUTAGE_BOARDS`（2）板搜尋整個失敗 ⇒ 當 ptt.cc 掛了：本輪其餘的板不搜，同樣保留上一輪頭條，
   `job.errors` 記一筆（`{ t: "outage", boards }`），這一輪接著 publish 做完；中間有任何一板搜到就重新計數，
   下一輪照常全部再試。不這樣的話每板要重試 3 次、每次等下一分鐘的 cron，ptt.cc 掛著時一輪會拖好幾個小時。
7. 連續 `OUTAGE_ARTICLES`（2）篇內文重試 3 次都失敗（中間沒有任何一篇抓到或 404）⇒ 當 ptt.cc 的內文頁掛了：本輪剩下的
   內文不抓、之後的板也不排（`job.detailOff`），`job.errors` 記一筆（`{ t: "detailOutage", skipped }`）。沒抓的文章用
   最後一次的內文計數排名，從沒抓過的用列表分數；搜尋照常（第 6 步的規則不變），下一輪照常抓內文。
   2026-12-19 21:30 UTC 那輪連續 26 篇 HTTP 500，一輪拖到 62 分鐘；平常一天約 23 次第一次失敗、第二次全部成功。
8. 不在名單上的板在 publish 移除頭條：`prune` 刪 `round` 不是本輪、而且不在本輪看板（`keep` ＝ `job.boards` 的板，就是名單）
   裡的頭條，所以第 6 步保留的頭條不會被刪。

公式與參數集中在 `core.js` 的 `detailNumerator`／`listNumerator`／`score`／`threshold`／`searchPlan`／常數
（`DECAY_OFFSET`、`FLOOR_K` 0.4、`MIN_THRESHOLD` 2、`MAX_THRESHOLD` 11、`PASS2_SLACK_SEC`），調演算法只改那裡。
分子的公式是 2026-11 對 JPTT 頭條的比對裡，常數最簡單、結果最接近的三組之一。只抓爆文的內文，
top-10 順序明顯變差；粗排到前 40 之後再加篇數就沒有改善（當時的比較；2026-12-06 改成到期的全抓，
理由見「延後的改進」）。時間窗 24 小時不會漏掉 JPTT 頭條上的文章：大板頭條沒有超過 21 小時的。

### 衰減和門檻的研究（2026-12）

- **對照的「真值」**：用新抓的推文計數和我們的公式算分數，分子 > 0 且列表推文分數 ≥ 2 的文章都算
  （JPTT 只當交叉比對）。每輪依發文年齡排程重抓所有候選的內文時（2026-12-12 三輪），頭條和這個真值吻合 99.8%。
- **衰減 (小時 + 1.5)^1.5**（原本 (小時 + 1)^1.5）：介於舊的衰減和 (小時 + 2)^1.5 之間。和 JPTT 的吻合
  196/228（舊的 197）；每 30 分鐘的頭條變動 9 篇（舊的 16）；不需要另外限制超過 24 小時的文章留多久。
- **門檻**（4 個快照，含週日晚上的尖峰，其中一個留作驗證）：
  - 固定 11（原本）：前 N 篇吻合 84%。
  - 固定 5：95%，但尖峰一輪要約 680 個請求。
  - 依人氣分級：94%。人氣和需要的門檻是反向的：頭條 25 篇的大板反而要最低的門檻。
  - 這個下限規則：前 N 篇吻合 99%，每個頭條的前 min(N, 10) 篇 100%，70 個看板快照中 69 個 ≥ 95%；
    尖峰一輪約 442 個請求；D1 寫入一天約 4.4 萬列（還沒做計畫中的 D1 優化）。

## 看板名單

`board_set` 表：`until` 是 `null` ⇒ 在名單上；有值 ⇒ 那時移除的（API 的 `retired`），回來的板 `until` 變回 `null`。第一份名單 40 板
（2027-01，#613）由 `schema.sql` 在表是空的時候放進去；那次不在名單上的板不算移除的。名單放在 D1、不放在程式裡，因為檢討會自己改它。

**每月檢討**：台灣時間每月 1 日的第一輪，在 hot 前面先做 `review` task（`core.js` 的 `reviewBoards`），看上個月每天的最高人氣，這一輪就用
新的名單。

| 情況 | 結果（`state`） |
|---|---|
| 名單外的板，最高人氣 ≥ 60 的天數占 75% 以上 | 加入（`applied`） |
| 名單上的板，最高人氣 ≥ 50 的天數不到 50% | 移除（`applied`）；頭條在同一輪消失 |
| 都沒有 | `unchanged` |
| 加入和移除合起來超過 10 個（`REVIEW_LIMIT`） | 名單不變，只記下本來會怎麼變（`held`） |
| 算得上的天數不到 21 天（`REVIEW_DAYS`） | 名單不變（`short`） |

- **天數**來自 `popularity_day`：一天（台灣時間）一列，`peaks` 是列表上每一板當天的最高人氣，`rounds` 是讀到列表的輪數。48 輪裡
  讀到 40 輪（`DAY_ROUNDS`）以上的日子才算。列表總是列到 50 以下，所以沒列出來的板當作不到 50。表不清理（一年約 1 MB）。
  第一次建表時 `schema.sql` 用 `history` 補前面的日子。
- **第一個檢討的月份**是 2027-01（`FIRST_REVIEW`）⇒ 第一次檢討在 2027-02-01。更早的月份沒有整個月的資料，不檢討。
- **只做一次**：結果（`review` 表，一個月一列）和名單的變動在同一個 `db.batch` 寫；這個月已經有結果就什麼都不改。做完記在 job 的
  `reviewed`，之後的輪次不再查。失敗 ⇒ 不重試，這一輪用原本的名單，下一輪再檢討，不會擋住頭條。
- **通知**：`.github/workflows/headline-review.yml` 每月 1–7 日讀 `/api/review`，一個月開一個 issue（label `headline-boards`，沒有變動也開；
  `scripts/headline-review-report.mjs`）。3 日還沒有結果就開一個「還沒有結果」的。只是通知，沒有東西等它。
- **套用 `held` 的變動**（擁有者要求時，兩輪之間）：`npx wrangler d1 execute ptt-headlines --remote --file sql/apply-held-review.sql`。
  它套用最近一次的檢討、把結果改成 `applied`；最近一次不是 `held` ⇒ 什麼都不改。已經開的 issue 不會變。

## 文章的圖片

每篇文章帶一個圖片網址（API 的 `picture`），App 的卡片直接用；圖片本身由裝置向來源載入，服務不下載、不快取。
code：`core.js` 的 `findLinks`。

**順序：內文 → 推文 → 引文**，用第一張能用的。每一區先找文章裡直接的圖片連結，沒有才照順序開那一區的其他連結、用那一頁的
預覽圖（下一節）；整區都沒有才輪到下一區。**簽名檔的圖片和連結都不用。**

- **圖片連結** ＝ App 能預覽成圖片的網址：跟 App 共用 `src/js/image_url_detect.js`（直接的圖檔、imgur 單圖和相簿、twimg、
  meee、tenor），另加 flickr 和 YouTube 的封面（`https://i.ytimg.com/vi/<id>/hqdefault.jpg`；App 的 resolver 在
  `ImagePreviewer.jsx`，這兩種的規則抄在 `core.js`）。存的是 App 的 resolver 接受的網址，不一定是圖檔本身。只認 http／https，
  HTML entity 解回來；超過 300 字元（`MAX_PICTURE_URL`）的略過、往下找。找這種圖不必開任何網頁。
- **內文**：第一個簽名行（`※ 發信站`）以前，去掉引文和簽名檔。轉錄的文章，被轉錄的內容（含原作者的）就是內文。
- **推文**：第一個簽名行之後的全部，包括作者編輯時加在推文之間的文字。
- **引文**：`: ` 或 `> ` 開頭的行，和 `※ 引述《…》之銘言` 那行。用「純文字引用」貼進來、前面沒有符號的分不出來，算內文。
- **簽名檔**：PTT 發文時接在內文後面（pttbbs `mbbsd/edit.c` 的 `addsignature`）：一行 `--`、最多 6 行簽名檔（`include/config.h`
  的 `MAX_SIGLINES`），再由 `addsimplesignature` 接一行 `--` 和 `※ 發信站`。所以只看簽名行往上 10 行，從其中最上面的 `--` 切掉。
  內文中間自己的 `--` 不受影響；`--` 後面到結尾不到 10 行的分不出來，當成簽名檔（寧可少一張圖，也不放簽名檔的圖）。
  引文裡 `: --` 之後的也當簽名檔。
- **換不換**：同一區找到過就不換。比較前面的區後來找到了才換（例如內文的連結這一輪連不上、先用推文的圖，下一輪連上了）。
- **一頁最多看 300 個連結**（`LINKS_SCANNED`），內文有圖片就不看推文。
- 內文讀不到的文章（用列表分數排名）沒有圖片。
- **以前的版本存的圖片**不知道是哪一區，可能是引文或簽名檔的：下次重讀內文（最慢 2 小時）照上面的規則整個換掉，沒有就拿掉。
  已超過 24 小時、只靠快取留在頭條的不會再讀，維持原樣直到離開頭條。

## 連到的網頁的圖片

一篇文章的其他連結**照順序一個一個開，開到有預覽圖為止，不限頁數**，也沒有封鎖或優先的網站（2026-12-27 決定：先記錄每一次，
看過統計再決定，見「開其他網頁的紀錄」）。預覽圖是那一頁的 `og:image`，沒有才用 `twitter:image`。
code：`src/news.js`（讀頁、找標籤）、`core.js` 的 `linksToOpen` 和 `news` task。

**什麼時候讀**：只讀排進頭條的文章，在寫頭條之前。

- finish 照常排名。頭條裡沒有要開的 ⇒ 照舊直接寫。有 ⇒ 這次什麼都不寫，在 queue 最前面排 `news` 和第二次 finish（`looked`）。
  第二次用同樣的資料和 now 再排一次（結果一樣），把圖片併進去，頭條、內文計數、每輪紀錄一次寫進 D1。所以新的頭條和它的
  圖片同時出現，頭條一輪也只寫一次。
- `news` 自己一個 child（`SOLO`）：有自己的 10 ms CPU 和 50 個 subrequest，讀到很重的頁面被中止也不會連累排名。一次同時讀
  3 篇（`NEWS_PER_CHILD`）；沒開完的排到最後，由下一個 child 接著，直到這板開完或時間用完。
- ptt.cc 的 1 秒間隔不受影響：讀其他網站不等它，也不更新 `lastFetchAt`。1 秒內讀完的，ptt.cc 的下一個請求一點也不晚。

**保護（不是挑選）**：

| 規則 | 值 | 理由 |
|---|---|---|
| 一個 child 的請求 | 到 25 個（`STEP_REQUESTS`）就不再開新的一頁 | 加上還沒讀完的轉址和 D1，最多約 40 個，平台上限 50 |
| 一個 child 讀的大小 | 到 512 KB（`STEP_BYTES`）就不再開；一頁最多 256 KB（`PAGE_CAP`） | 10 ms CPU |
| 一頁的時間 | 3 秒（`PAGE_MS`），含轉址 | 很慢的網站不會用掉後面連結的時間 |
| 一個 child 的時間 | 5 秒（`NEWS_MS`），含同一個網站的間隔 | |
| 一板、一輪的時間 | 15 秒（`NEWS_BOARD_MS`）、60 秒（`NEWS_ROUND_MS`） | 到了就先寫頭條，沒開過的下一輪接著開 |
| 上一輪就在頭條上的 | 一輪最多 40 篇（`NEWS_BACKLOG`） | 部署後的第一輪約 200 篇，分幾輪補完 |
| 新上頭條的 | 全部、排前面，不佔那 40 篇 | 圖片要跟頭條一起出現 |
| 失敗的連結 | 每輪一次、共 3 次（`NEWS_TRIES`） | 逾時、連不上、HTTP 錯誤，避免被封鎖 |
| 存幾個連結 | 一次讀內文最多記 30 個沒開過的（`LINKS_PER_READ`） | job 和 D1 的大小；都沒有圖 ⇒ 下次重讀內文時接著記後面的 |

- 開了但沒有預覽圖、不是網頁、太大、或轉址到不能連的網址 ⇒ 記下來，不再開。失敗滿 3 次的也是。
- 下一輪先開沒開過的，再試失敗過的，不從頭來。
- 好幾篇連到同一頁 ⇒ 一輪只開一次（`job.opened`），每篇都用那個結果。
- 影片檔、ptt.cc 的連結跳過，換下一個。

**對其他網站客氣**：不同的網站同時讀；同一個 host 的請求開始時間隔 1.05 秒（`SITE_GAP_MS`），轉址後的 host 也算，跨 child 記在
job 的 `sites`。

**安全**：連結、每一次轉址、圖片網址都要通過 `publicUrl`：http／https、預設 port、沒有帳密、有網域的名稱；IP（包括十六進位等寫法，
URL parser 會先轉成一般寫法）、`localhost`、`.local`、`.internal`、`.home.arpa` 都不連。請求只帶 `accept` 和一般名稱的
`user-agent`，沒有 cookie、referrer、帳密，也沒有任何個人或聯絡資料。

**怎麼讀**：邊收邊在 bytes 上找（原生 `indexOf`），只解碼那一個 `<meta>`；找到就中斷連線。UTF-8 和 Big5 的頁都能找（Big5 的
第二個 byte 不會是 `<`、`>`、引號）。有的網站把標籤放在 `<head>` 很後面甚至外面，所以沒找到時不在 `</head>` 停；只有次好的
（只有 `twitter:image`，或 `og:image` 是 http）才在 `</head>` 停下來用它。相對網址依最後的網址解開、entity 解回來，https 優先，
超過 300 字元（`MAX_PICTURE_URL`）的不用。網站的 logo 也可以。

**量到的（2026-12-27）**：

- 真實的頁：10 板各 3 篇（推文分數 20 以上），30 篇裡有直接圖片連結的 21 篇（內文 13、推文 7、引文 1）；要開網頁的 11 篇，
  都是內文的 1 個連結，8 頁有圖（ettoday、cna、ltn、storm…），x.com 2 頁沒有預覽圖，upmedia 回 403。最後 26 篇有圖。
  一頁 72–395 ms、讀 2–66 KB。推文和引文的連結這次一頁都沒有開到。
- CPU（本機 `node --jitless`，中位數）：開一頁讀 4 KB 就找到 0.11 ms、讀 106 KB 0.5 ms、讀滿 256 KB 1.0 ms；一個 child 三頁都讀滿
  2.7 ms。`findLinks` 在 1,500 推文頁：內文有圖 0.02 ms、整頁沒有連結 0.25 ms、每則推文都有連結 1.7 ms（只看內文時 0.01 ms）。
  220 篇的大板讀、合併、排名、寫回，一半的文章帶著連結時多約 0.1–0.2 ms。
- 一輪（模擬約 50 板、換榜比實際快約 3 倍、5% 的網站逾時）：開 42–107 頁，多 0.6–0.9 分鐘、`job` 多寫 33–52 列、紀錄多 5–12 KB；
  每個網站都逾時也只多 1 分鐘左右。實際穩定時估計一輪約 6–8 頁、多約 16 列（一天約 800 列）。


### 開其他網頁的紀錄

每一次都記，放在那板那輪的 `history` 那一列的 `p`（見「每輪紀錄」），不多寫任何一列、不用建表；跟著 `history` 留 30 天、
一起刪。頭條、API 都不讀它，寫不進去也不影響頭條。沒有開、也沒有等著開的板沒有 `p`。

| 欄位 | 內容 |
|---|---|
| `ms`、`runs` | 這板的頭條因此晚了多久寫、用了幾個 child |
| `left` | 寫頭條時，還有連結一次都沒開過的頭條文章數 |
| `l` | 照開的順序，一頁一筆：`[檔名, 網址, 區, 結果, 圖片網址或原因, 第幾次試, 花幾 ms, 讀幾 KB, 最後的 host]` |

- 區：1 內文、2 推文、3 引文。結果：1 有圖、0 開了但沒有圖、−1 失敗。
- 原因：`none` 沒有預覽圖、`too large` 讀到 256 KB 還沒有、`not html`、`refused` 轉址到不能連的網址；失敗的是 `timeout`、
  `HTTP 403`、`killed`（child 被中止）或連線的錯誤訊息。
- 最後的 host 只有跟網址的不同才有（短網址）。同一輪別篇開過、直接用它的結果的，沒有最後三欄。

統計（只讀，在 `proxy/ptt-headlines-worker/`，憑證用 `wrangler login` 存的）：

```bash
node scripts/lookup-stats.mjs --hours 48                 # 最近 48 小時
node scripts/lookup-stats.mjs --from 2026-12-28T00:00+08:00 --to 2026-12-29T00:00+08:00
```

印出四段：開到第幾頁才有圖（分區）和白開幾頁、各網站的有圖／沒有圖／失敗比例和原因、一篇最多開 N 頁會少掉幾篇的圖、每輪的成本。
`--json` 印原始數字。「少掉」只看開網頁找到的圖：後面的區可能還有直接的圖片連結可用，所以是上限。

## 為什麼這樣拆（免費方案）

- **Worker 抓得到 ptt.cc**：見 [ptt-announcement-bot.md](ptt-announcement-bot.md)。GitHub Actions 的 IP 會被擋 403。
- **一次執行最多 50 個 subrequest**：ptt.cc fetch 和 D1 呼叫都算，一個 `db.batch` 算 1 個。尖峰一輪約
  470 個 ptt.cc 請求（前 50 板：搜尋約 76 頁＋內文約 395 篇）⇒ 拆成一串 task 存在 D1 的 job，每次
  tick 推進一段（`subrequestLimit` 45 是保險，留 5 個給最後的寫入與讀取）。每 5 個 task 寫一次 D1，
  被中斷最多重做幾個。
- **lease 一分鐘一個（2026-12-16 起，`cronMinute`）**：cron 的 parent 拿 lease（`until` ＝拿到的時間＋`LEASE_MS`
  95 秒），把 `until` 當 token 傳給這一分鐘的每個 child；child 不拿也不放 lease，讀 job 時（`readJob`，同一個查詢）
  確認 lease 還是這個 token，每次寫 job 也以它為條件（`INSERT … SELECT … WHERE (SELECT until FROM lease) = token`），
  寫不到 ⇒ lease 已經不是這個 cron 的，child 回 `lost`、不再抓也不再寫，parent 停、不放 lease。parent 等這一分鐘的
  child 都回來（含 relay，見「CPU 10ms」）才放 lease（0）。lease 一分鐘只寫 2 列（以前每個 child 2 列）。
  `LEASE_MS` ＝ 55 秒（最後一次叫 child）＋`DRAIN_MS` 40 秒（child 20 秒內開始新的 task、請求最多等 15 秒、再留 5 秒），
  child 也不在 `until` − 20 秒之後開始新的 task，所以 parent 死掉時 lease 過期之前它的 child 一定都結束了。
  cron 開始時 lease 被占用（上一分鐘的最後一個 child 還沒回來）⇒ 每秒再拿一次，最多 8 秒（`BUSY_WAIT_MS`），還是拿不到
  就放棄這一分鐘（log「lease 被占用」）。
- **child 被中止（例如超過 CPU 上限）**：平台直接結束它，不會走到 catch。parent 看到的是 RPC 失敗（2026-12-14 用測試
  Worker 實測：`Worker exceeded CPU time limit.`，見 CONFIRMED）。下一個 child 從最後一次寫進 D1 的 job 接著做，
  最多重做 5 個 task，不會掉資料。但 task 的重試次數只在 catch 裡加，一個每次都讓 child 中止的 task 會一直重做、
  這一輪永遠做不完，所以：
  - parent 看到 RPC 失敗 ⇒ 下一個 child 用小心模式；這一分鐘最後一個 child 被中止 ⇒ parent 把 lease 放成 -1
    （`RELEASED_AFTER_KILL`），下一分鐘的 `acquire` 看到 lease 原本不是 0（`interrupted`），第一個 child 也用小心模式。
    parent 自己死掉（lease 沒放、等過期）也一樣是 `interrupted`。連續 4 次 RPC 失敗 ⇒ 這一分鐘不再叫 child。
  - 這種 child 用小心模式：每個 task 開始前先在 queue 開頭的它身上記 `kills`＋1 並寫進 D1，做完再寫一次。
    `kills` 已經是 3（`MAX_KILLS`：三個小心模式的 child 都在它上面中斷）的 task 不做，記進 `job.errors`
    （「child 在這個 task 上中斷 3 次」）並照 `giveUp` 略過（內文 ⇒ 該篇用列表分數），這一輪照常做完。
    `news` 只給 1 次（`NEWS_KILLS`）：這幾篇的第一個連結算失敗一次，本輪不再開它們，頭條照常寫。
    第一個被中止的 child 是一般模式，不知道停在哪個 task，不算。進小心模式和放棄 task 時各記一行 log。
  - 每個 task 多 2 次 D1，所以小心模式的 child 做得比較少；下一個正常結束的 child 之後就回到一般模式。
    handler 自己丟錯（ptt.cc 暫時錯誤等）照舊算 `tries`，`kills` 不增加。
  - 2026-12-06 觀察的幾輪沒有 child 被中止過。job 裡多的 `kills` 欄位舊版程式不看，沒有的當 0。
- **對 ptt.cc 客氣**：請求之間至少隔 1 秒、一次只發一個（跨 tick 也是）：同一時間只有一個 child 在跑（parent 和 relay
  一個接一個叫、等它回來；下一分鐘等 lease 放了才開始），child 的第一個請求等到上一個 child 的最後一個請求
  （job 的 `lastFetchAt`，每個 child 結束時寫進 D1）之後 1 秒＋50 ms（`SKEW_MS`，不同機器的時鐘）。child 被中止或丟錯時
  `lastFetchAt` 可能沒寫進 D1 ⇒ parent／relay 等 1.05 秒才叫下一個 child、叫 relay 或放 lease。失敗的 task 在下一分鐘的
  cron 重試，最多 3 次。搜尋失敗 ⇒ 用已搜到的部分（第一段失敗照樣做第二段）；一頁都沒搜到 ⇒ 保留上一輪頭條
  （流程第 6 步）；內文失敗 ⇒ 該篇用最後一次的內文計數，沒抓過就用列表分數；連續 2 篇都失敗 ⇒ 本輪不再抓內文（第 7 步）。
- **PTT 每週維護**：週日 05:00–06:00（台灣時間）`hotboards.html` 會失敗。hot 重試 3 次（約 3 分鐘）後不抓列表，
  照常處理整份名單，頭條大小看 24 小時的人氣紀錄。維護剛結束時 `hotboards.html`
  可能只列出少數看板（2026-12-13 05:30 只剩 6 板），名單上的看板照常處理。
  `hotboards.html` 回 200 的維護頁（解析不到看板）也一樣重試 3 次後改用紀錄。搜尋頁在維護時也失敗（錯誤碼，或 200
  但不是列表）⇒ 前 2 板各重試約 3–6 分鐘（第 1 頁 3 次，有第二段再 3 次）後觸發 `OUTAGE_BOARDS`，其餘的板不搜，
  頭條全部保留上一輪的，這一輪約 10–15 分鐘做完；下一輪（30 分鐘後）再全部試一次。搜尋正常、只有內文頁失敗時，
  前 2 篇各重試 3 次（共約 6 分鐘）後本輪不再抓內文（`OUTAGE_ARTICLES`）。
- **D1 不用 KV**：KV 免費每天只能寫 1,000 次，而且最終一致（最多 60 秒）。每分鐘 tick 會讀到舊進度，
  重做 task。D1 強一致，所以 `lease` 表可以當鎖，防止兩個 tick 重疊。
- **D1 寫入列數**：免費每天 10 萬列。2026-12-01 `wrangler d1 insights` 實測每輪約 1,650 列（一天約 8 萬）：
  搜尋結果每篇一列、每輪都因 `seen_round` 改變重寫（約 980），lease 每個 child 2 列、連一輪做完後
  閒置的每分鐘也寫（約 240），內文約 210、job 約 170、頭條＋prune 約 65。所以改成：
  - `seen`：搜尋結果一頁一列（`rows` 是 JSON），`INSERT … ON CONFLICT DO UPDATE`，下一輪同一頁原地更新。
    `candidates` 用一個 `db.batch` 讀本輪的頁和該板的內文計數，在 JS 合併（`core.js` `mergeCandidates`）：
    翻頁時列表會移動，同一篇出現在兩頁 ⇒ 依 file 去重，留較晚抓的那頁。
  - `detail_board`（2026-12-16 起）：內文計數一板一列，`v` 是 `{ 檔名: [推, 噓, →, 哪一輪抓的, …] }`
    （後面的欄位見「圖片的儲存和退回舊版」），`WITHOUT ROWID`。
    detail 不寫 D1：抓到的計數記在 job 的 `counts[板][檔名]`（404 ⇒ 0，本輪不算這篇），跟 job 一起寫進 D1；
    這板的 finish 讀那列、疊上 `job.counts[板]` 合成候選文章，建頭條，把疊好的寫回那一列（只留發文在本輪 24 小時內的），
    同一次 flush 刪掉 `job.counts[板]`。這板本輪沒抓到內文、也沒開其他網頁 ⇒ 不寫。finish 放棄了的板（重試 3 次都失敗），publish 把
    `job.counts` 裡剩的用 `json_patch` 加進那板的列（只加不刪），下一輪抓的內文跟以前一篇一列、抓到就寫的時候一樣。
    發布時刪掉 24 小時沒再寫的板（`DETAIL_KEEP_SEC`）。讀的時候只解析發文在本輪 24 小時內的（`detailFloor`：
    檔名的 10 位秒數依字串比較就是依發文時間）。以前一篇一列的 `detail` 表已在 2026-12-24 從正式環境 `DROP`，
    `schema.sql` 也拿掉了；退回 2026-12-16 之前的版本要先自己建回那個表。
  - `headline` 也改用 upsert；原本每篇一列的 `article` 表已在正式環境的 D1 手動 `DROP TABLE article`，
    `schema.sql` 也拿掉了。
  - parent 的 `acquire`：一個 batch 裡讀 lease 原本的 `until`（看上一分鐘有沒有正常放）、
    `UPDATE lease … AND NOT EXISTS (本輪已做完的 job)`，再看 job。本輪已做完、還不到下一輪 ⇒ UPDATE 不寫列，
    回 idle，不叫 child、也不放 lease（1 次 D1、0 列）；被占用 ⇒ busy（也是 0 列）。工作中的 child 固定 2 次 D1：
    `readJob` 和收尾的 flush，其餘是 flush 和 hot／pick／finish 的讀取。pick／finish 之前不先寫 job（2026-12-16 起）：
    還沒寫的寫入跟它的讀取放在同一個 batch 前面；child 之後被中止，job 沒前進，下一個 child 重做，寫入都是 upsert。
  - 寫入列數的規則（本機 miniflare 的 `meta.rows_written` 實測，正式環境計費是否相同未驗證）：主鍵不是
    INTEGER 的一般表另有主鍵索引，插新列或 `INSERT OR REPLACE` 算 2 列；`ON CONFLICT DO UPDATE` 更新
    既有列算 1 列；`WITHOUT ROWID` 表插入、更新都是 1 列；INTEGER 主鍵（`job`）的 REPLACE 是 1 列。
  - 2026-12-16 之前（每篇內文一列、每個 child 拿放 lease）估計 T=5 一天約 6.9 萬列。之後的估計（用 2026-12-16
    最近一輪：55 板、511 個請求、622 個 task、94 頁搜尋、40 板抓了 380 篇內文、48 個頭條）每輪約 560 列：
    job 約 230–290（每個工作中的 child 1 列，task 數 ÷ 每個 child 約 2.2 個）、搜尋頁約 100、`popularity` 約 70–100、
    頭條約 50、內文計數約 40（每板 1 列）、lease 約 21（每分鐘 2 列，一輪約 10.5 分鐘）⇒ 一天約 2.5–2.8 萬列
    （本機 miniflare 的計數規則，正式環境部署後用 `wrangler d1 insights` 對照）。
  - `popularity`（2026-12-14 起）：一板一輪一列 `(board, slot, nuser)`，`WITHOUT ROWID`，主鍵 `(board, slot)`。
    hot 之後的 flush 用一個語句（`json_each`）寫名單上、本輪有列出來的板，每板 1 列（同一輪重寫是原地更新，也是 1 列）；
    publish 的 `prune` 刪 `slot` ≤ 本輪 − 24 小時的列，每列也算 1 列。40 板 ⇒ 每輪寫約 40 列、刪約 40 列，
    一天約 3,800 列。表裡約 48 輪 × 40 板 ≈ 1,900 列、每列約 25 B ⇒ 約 50 KB。hot 的讀取在 SQLite 裡掃這約 1,900 列
    （D1 免費每天讀 500 萬列；一天約 9 萬），回傳給 Worker 的只有每板一列。
  - `popularity_day`（2027-01 起）：每輪 1 列（同一天原地更新），一天 48 列。
- **CPU 10ms**：等待網路不算 CPU，但讀進來的回應要處理。偶爾超過會被容忍，持續超過會被中止（錯誤 1102）。
  - 第一版（2026-11-30）一次 tick 抓 25–30 頁，內文用 `text()` 解碼再數標籤，P90 35–54ms。
    Gossiping 的爆文頁有 50–350 KB，CPU 跟讀取量成正比。
  - 改成：
    - 內文頁不解碼，用 `node:buffer` 的原生 `indexOf` 直接在 bytes 上找 `push-tag">`。本機 3.3 MB 約 7ms，
      原本是解碼 10ms 加上數標籤 4ms。
    - 每次 tick 的讀取量上限 1.5 MB（後來改成下面的 CPU 估計）。
    - 發文超過 6 小時、1 小時內抓過內文的文章不重抓，計數 1 小時內都可以沿用（當時的 `REUSE_SEC`；
      2026-12-06 改成第 3 步的重抓間隔，計數一直沿用到文章滿 24 小時）。
  - 這樣一次 tick 做滿 45 個 subrequest 仍是 25–41ms（閒置 tick 1–3ms）。workerd 裡實測的單位成本
    （雜訊 ±50%）：fetch 約 0.5ms、讀 body 約 2ms/MB、`countTags` 2–4ms/MB、`parseSearch` 每頁約 0.5ms、
    D1 小查詢約 0.35ms、讀 600 列約 1.7ms、100 列 upsert 的 batch 約 1.3ms。
  - 所以改成扇出（`core.js` `fanOut`）：每分鐘的 cron（parent）透過綁自己的 service binding
    `TICKER` 呼叫 named entrypoint `Ticker.run`（RPC）。透過 service binding
    呼叫自己是另一個 invocation，有自己的 CPU 時間和 50 個 subrequest；parent 每次只花約 0.3ms、
    算 1 個 subrequest。named entrypoint 從 workers.dev 連不到，公開路由仍只有下面的 GET。
  - 一分鐘分兩半（2026-12-16 起，`cronMinute`）：parent 從 cron 開始叫 child 到第 27 秒（`HALF_MS`，最多 14 次），
    再呼叫 `Ticker.relay`（另一個 invocation，自己的 CPU 10ms 和 50 個 subrequest），relay 叫 child 到第 55 秒
    （`MINUTE_MS`，最多 15 次），parent 等 relay 回來才放 lease。一個 invocation 鏈最多 32 個：1＋14＋1＋15 ＝ 31。
    每一半叫的次數跟以前一個 parent 一樣，CPU 也一樣。parent 不再在每次呼叫前睡 1 秒（請求間隔由 child 自己用
    `lastFetchAt` 隔開，見「對 ptt.cc 客氣」）。以前每分鐘最多 15 次、45 秒，每分鐘約 29 個請求；2026-12-12 的
    child 紀錄照新規則重放約 51 個（child 的 CPU 預算不變），所以 55 板、約 510 個請求的一輪約 16.5 → 10.5 分鐘。
    relay 叫不起來（RPC 失敗，例如部署交替時叫到沒有 `relay` 的舊版）⇒ parent 把 lease 放成現在＋40 秒（`DRAIN_MS`）：
    relay 叫的 child 可能還在跑，它之後寫 job 都是 `lost`，下一分鐘等它結束才開始、用小心模式。
    relay 的第一個 child 也傳 `first`（落在剛起來的 isolate 就只暖機），預算是 3.6（不是 1.7：它前面一直有 child 在跑）。
    log：cron 一行「cron：N 次 child（…，relay 叫了其中 M 次）…」（整分鐘合計），relay 自己一行「relay：…」。
  - child 跑 `tick`，用估計的 CPU（`CPU_COST`：固定 0.75＋每個 fetch 0.5＋每 MB 4＋每次 D1 0.35＋
    每列 0.007，isolate 第 5 次以內的呼叫再加 1.2）決定要不要開始下一個 task：估計＋收尾（最後的 flush；2026-12-16 之前帶 release，
    1 次 D1；2026-12-10 之前是 2 次）＋下一個 task 的預估超過 `cpuBudgetMs` 就停（至少做一個）。預算沒跟著改：
    收尾少算 0.35，實際也少一次 D1 呼叫。child log 的估計現在含收尾那次呼叫（原本不含 release）。每個 cron 的第一個 child 預算 1.7、之後
    3.6（`fanOut` 的 `firstBudgetMs`／`budgetMs`），每次約 1–3 個 task。估計平均等於實際（2026-12-06），但每分鐘
    第一個 child 另外多幾 ms（暖機）、少數 child 會隨機慢好幾 ms，所以預算比 7ms 的目標低很多。
    舊版 parent（沒有傳 lease）叫到新版 child ⇒ child 不做、回 skipped，那個 parent 就停（部署交替時）。
  - pick／finish 開始前先預估（`predictCost`）：（開始前的 flush＋pick／finish 各 1 次 D1）× 0.35＋列數 × 0.007。
    列數是搜尋結果加內文計數：pick 用 search 存的列數 × 2（`{ t: "pick", b, rows }`，兩段合計，兩段都搜到的
    文章算兩次、多估一點；2026-12-14 之前是頁數 × 20 × 2，舊版 job 只帶 `pages` 的照舊算；
    到期的都抓之後，每篇候選文章大多有一列內文計數），finish 用 pick 讀到的列數加上本輪新抓的內文列
    （`{ t: "finish", b, n }`）。到期的都抓、內文計數留 24 小時之後，估計 Gossiping 的 finish 約讀 150 列內文計數（原本約 56）。已做過 task 且估計＋收尾＋預估 > 預算 ⇒ 停，留給下一個 child。cron 的第一個
    child（`fanOut` 經 `Ticker.run(budget, first, lease)` 傳 `first`）遇到預估＋收尾 > 預算的 task 就一個都不做，回 0 個 task；
    之後的 child 不帶 `first`，一定至少做一個，所以不會一直推下去。
  - hot（2026-12-14 起）多 1 次 D1（`hotBoards`：人氣紀錄的最高值、最後一次的人氣和上一輪頭條的第 N 篇併成一個
    查詢，在 SQLite 裡用 `json_extract` 取第 N 篇，不把整個 items 傳回 Worker 解析），讀到的列數（名單上的板
    每板一列）照樣算進估計。本輪人氣的寫入併在收尾的 flush 裡，不多一次 D1。2026-12-12 的 Workers Logs 裡 hot 的
    child 實際平均 7.0 ms、估計 3.69 ms（其他 task 平均對得上），多在哪裡沒找到便宜的解釋，所以 2026-12-16 起照實際
    補進估計：開始前的預估是 fetch 0.5＋hotboards.html 約 100 KB（`HOT_PAGE_BYTES`，0.4）＋1 次 D1 ＋60 列（`HOT_BOARDS`，
    還不知道有幾板）＋`HOT_CPU_MS` 3.3 ≈ 5 ms，做完 hot 的 child 估計也加 3.3。比 cron 第一個 child 的預算 1.7 大
    ⇒ 一輪開頭那個 child 不做、留給下一個 child 只做 hot（`WARMUP_TASKS`），一輪多叫一次 child。
  - cron 的第一個 child 落在剛起來的 isolate（`Ticker.run` 傳的呼叫次數 ≤ `YOUNG_INVOCATIONS`；第 1 次是 cron 的
    parent 自己，所以第 2 次就是新的 isolate）⇒ 只暖機（2026-12-10）：不做 task、不碰 D1（不拿 lease），回
    `warmup`，記一行「child：暖機…」。`fanOut` 不停、算進呼叫次數的上限，下一個 child（同一個 cron 連續的 child 落在
    同一個 isolate，已經暖好）不是第一個，用 3.6 的預算照常做。原因：3.5 天約 800 個這種 child 實際平均 5.27 ms、
    估計 3.28 ms（少估 2.0 ms，P99.9 的殘差 +9.8 ms），超過 10 ms 的 11 個 child 有 4 個正是它（「isolate 第 2 次呼叫
    （新）」、1 個 task）；落在舊 isolate 的第一個 child 平均 2.3 ms，照舊做。之後幾次「新」的呼叫照舊多算
    `YOUNG_CPU_MS`。代價：這種 cron（3.5 天約 800 次）少做第一個 child 原本的約 1 個 task。
  - detail 也先預估：fetch 0.5＋每 MB 4 × 內文頁大小。2026-12-06 實抓 68 頁，解碼後的大小約
    10,000 B＋245 B ×（推＋噓＋→）（R² 0.99，推文數取 D1 存的內文計數；看過最大的約 360 KB ≈ 2ms）。
    pick 替每個 detail 帶推文數 `n`（`{ t: "detail", b, f, n }`）：抓過內文 ⇒ 上次的 推＋噓＋→；沒抓過 ⇒ 列表推文分數
    當下限（爆 ＝ 100）。舊版 job 的 detail 沒有 `n` ⇒ 當 0；舊版程式不看 `n`。所以大的爆文頁不會在預算快用完時
    才開始，留給下一個有完整預算的 child。hot／search 仍是 0（做完再看估計）：一輪只有 1 個 hot，搜尋頁大小差不多。
    原本 detail 是「先做再看」，每個 child 常在預算快用完時多做一篇；改成先預估之後，同樣的預算每個 child 少做約
    30% 的 task，實際負載也跟著變低，所以 `budgetMs` 再調到 3.6，讓每個 child 的負載跟舊版一樣（見下面 2026-12-06 的模擬）。
  - 2026-12-02 台灣尖峰（Workers Logs）：8 小時 child P99 9ms、每小時 P99 最高 11ms。超過 10ms 的多半是
    大板（190–230 列）的 pick／finish：每列實際約 0.011ms（離峰）／0.015ms（尖峰），原本的 0.003 把 200 列
    估成 0.6ms、實際約 3ms；前面已做過 detail／search，或剛好是 cron 第一個 child 的就會超過。尖峰時平台本身
    慢 15–20%，約 0.2% 的隨機尖峰估計擋不掉。改成上面的列成本和預估，並把 idle 檢查併進 `acquire` 省 1 次 D1。
  - 一個 child 約 5 秒（請求間隔），一分鐘最多 15 個 child、35–45 個 task。尖峰一輪約 350 個 ptt.cc
    請求＋90 個 pick／finish ⇒ 約 12 分鐘做完，在 30 分鐘內。用記憶體 store 模擬約 420 個 task 的尖峰輪
    （3 個 200 列的大板）：改之前 253 個 child、17 分鐘；只加預估會到 283 個、19 分鐘；加上少 1 次 D1 是
    205 個、14 分鐘。
  - 2026-12-04 Workers Logs（新版上線後 41 小時、約 1.5 萬個 child）：超過 10ms 的 45 次，主要兩類：
    - 大板（≥ 120 列）的 finish：中位數 6ms、P90 9–10ms、約 8% 超過 10ms（pick 同樣列數中位數 4ms、0.5%）。
      本機用 Gossiping 的真實資料（214 篇）在 `--jitless` 量：整個排序（比較函式在直譯器裡跑）約 1ms、每篇都算
      `fileToAid` 和展開物件兩次又約 0.5ms。改成只取前 k 篇（`topByScore`，等於穩定排序後取前 k，`pickDetail`
      也用）、只替前 `size` 篇建 item，輸出不變；上一輪頭條也併進同一個 batch（`finishData`），finish 從 4 次
      D1 變 3 次。
    - 每輪開頭：閒置 20 多分鐘後，新一輪的前三個 child（hot、最先的 search）中位數高 1–2ms、偶爾 13–15ms，
      頭 2 分鐘的 child 1% 超過 10ms、之後 0.24%。改成前 `WARMUP_TASKS`（6）個 task 各自一個 child。
    - cron 的 parent 15 次呼叫時 P99 8ms、最高 10ms（約每次呼叫 0.35ms），還沒超過；網頁 `/` 一次最高 10ms
      （每次讀全部頭條、解析、產生 HTML），瀏覽量很少。
  - 2026-12-06 Workers Logs（版本 96774c58，先是上線後最早的 453 個工作中的 child＋25 個閒置的，再用 11:13–16:35 UTC
    的 2330 個工作中的 child 重算；沒有 child 被中止）回歸：
    閒置 child（只有 acquire）約 1ms；每次 D1 0.05–0.5ms（原本算 0.6）、每列 0.005–0.007ms（原本 0.013）、
    每 MB 4–7ms（留 4）、每個 fetch 0.23–0.48ms（留 0.5）。原本的估計平均比實際高約 1.1ms、pick 最多（＋1.7），
    isolate 第 2–5 次呼叫卻比之後的呼叫多約 1.2ms（約 7 個標準差，之後持平；沒看到有 task 的第 1 次），
    估計反而偏低。≥ 7ms 的 1.3% 跟工作量無關。所以：
    - D1 0.35、每列 0.007；isolate 第 `YOUNG_INVOCATIONS`（5）次以內的呼叫加 `YOUNG_CPU_MS`（1.2；`Ticker.run`
      把呼叫次數傳給 `tick`）；停止條件算進收尾的 2 次 D1；固定開銷 1.5 → 0.75，讓 2330 個 child 的估計（連 release）
      減實際平均 −0.02ms（detail ＋0.01、pick ＋0.24、search −0.16、finish −0.52、新 isolate ＋0.06；實際值是整數 ms）。
      前 453 個 child 算出來是 0.6，多了下午的資料後 0.6 平均偏低 0.17ms。偏差隨時段變：11 時（UTC）＋0.33、
      12–15 時 −0.11～＋0.02、16 時（台灣 0 時）−0.24。
    - 估計變低（每個 child 會多做 task）、detail 先預估（會少做），預算的目的是讓每個 child 的實際負載維持原樣，
      所以照舊版的 task 數重調。用 2026-12-06 16:35 UTC 的 D1 快照（41 板、831 篇內文計數；內文頁 10,000 B＋
      245 B ×（推＋噓＋→），推文數取 D1 存的內文計數）以記憶體 store 跑真的 `tick`／`fanOut`：接著快照的兩輪
      （第一、二輪），以及從空的 store 開始、全部到期的一輪（冷啟動）。isolate 呼叫次數照 log 的順序。
      舊版在這個模擬裡跟正式環境對得上：正式環境 10 輪每個 child 2.02–2.31 個 task（平均 2.19）、只做 detail 的
      child 2.61 個、一輪 13–22 分鐘、約 226 個 child；模擬 2.16／2.04 個、2.57／2.54 個、16／15 分鐘、231／212 個。

      | | 第一輪 task／child | 分鐘 | 第二輪 task／child | 分鐘 | 冷啟動 task／child | 分鐘 |
      |---|---|---|---|---|---|---|
      | 舊版（2／3.5） | 2.16 | 16 | 2.04 | 15 | 2.34 | 22 |
      | 新版、1.7／2.9（固定 0.6） | 1.54 | 22 | 1.59 | 19 | 1.68 | 30 |
      | 新版、1.7／3.6（固定 0.75） | 2.19 | 16 | 2.16 | 14 | 2.34 | 22 |

      內文頁大小差不多，task 數隨預算階梯狀變化（3.55 ⇒ 第一輪 2.05、3.65 ⇒ 2.27），取第一輪最接近的 3.6；
      第二輪多做約 6%。用回歸的估計（固定 0.75、連 release）當實際 CPU，
      每個 child 平均第一輪 3.28 → 3.34ms、第二輪 3.17 → 3.31ms（正式環境平均 3.28ms）。`firstBudgetMs` 1.7：第一個
      child 不做的 pick 跟舊版一樣是 3 頁以上（模擬結果 1.5–2.3 都相同）。
  - child 的 log（`childLog`，欄位全取自 `tickSummary`）除了 task、請求、KB、D1、列數、估計 CPU，還有各種
    task 的個數、hot／search／detail 各讀了多少 KB、最後寫進 D1 的 job JSON 長度，以及這個 isolate 第幾次
    被呼叫（`index.js` 的模組變數，cron、網頁、`Ticker.run` 都算；第 `YOUNG_INVOCATIONS`（5）次以內標「新」，
    原本只有第 1 次標「冷」，但 2026-12-06 看到多出來的 CPU 在第 2–5 次）。用來對照 tail 的 cpuTime，分辨 isolate
    剛起來、內文頁大小、job 變大各自的影響。

## 每輪紀錄（`history` 表）

每板每輪一列，留 30 天，給事後調整公式用。沒有 API 會讀它，頭條也不看它。跟那板的頭條在 finish 的同一次 flush 寫入，
不多一次 D1；搜尋整個失敗、保留上一輪頭條的板（流程第 6 步）本輪沒有列，搜到了但沒有候選文章的板有列（`c` 是空的）。

主鍵 `(round, board)`，round 是那一輪開始的整點或半點（秒）。`v` 是 JSON（`core.js` `historyOf`）：

| 欄位 | 內容 |
|---|---|
| `t` | 本輪算分數用的時間 now（秒） |
| `n`、`z`、`s` | 看板人氣、頭條大小、上一輪第 N 篇的分數 S（決定候選門檻；`null` ＝不知道） |
| `c` | 全部候選文章，每篇 `[檔名, 列表推文分數, 推, 噓, →, 內文是幾輪前抓的, 標題]`；沒抓過內文 ⇒ 後四個計數欄是 `null` |
| `h` | 頭條的順序：≥ 0 是 `c` 的第幾篇；−1、−2… 是 `x` 的第 1、2… 篇 |
| `x` | 頭條裡超過 24 小時、沿用快取的文章，每篇 `[檔名, 分子, 標題]` |
| `p` | 開其他網頁找預覽圖的紀錄，有開才有（見「開其他網頁的紀錄」） |

發文時間是檔名裡的秒數（`M.<秒>.A.XXX`），分數可以用這些欄位重算。

大小：一篇候選文章約 100 bytes，一輪約 80 KB、一天約 4 MB，30 天約 120 MB；一天約多寫 2,400 列，滿 30 天之後刪除
再多約 2,400 列。D1 免費方案一個資料庫最多 500 MB，滿了連頭條都寫不進去，所以有兩層保護：

- publish 刪舊紀錄時看資料庫大小（`readJob` 那次查詢的 `meta.size_after`，不多一次 D1）：超過 400 MB
  （`RECORD_SHRINK_BYTES`）就照比例縮短，到 480 MB（`RECORD_STOP_BYTES`）只留本輪的（`recordKeepSec`），log 記一行。
  刪掉的空間 D1 會重複使用，`size_after` 不一定會變小。
- 帶著紀錄的一次寫入失敗（例如還沒建表）⇒ 去掉紀錄再寫一次，頭條照常（`store.js` `RECORD_OPS`），log 記一行。

匯出（在 `proxy/ptt-headlines-worker/`；`round` 用秒，一次拿 6 小時約 1 MB，不要一次拿全部）：

```bash
FROM=$(date -u -d '2026-12-24 12:00' +%s)
npx wrangler d1 execute ptt-headlines --remote --json --command \
  "SELECT round, board, v FROM history WHERE round >= $FROM AND round < $FROM + 21600" \
  | jq -c '.[0].results[] | {round, board} + (.v | fromjson)' > history.jsonl
# 只看一板：加上 AND board = 'Stock'；某一輪某板的頭條標題（照順序）：
jq -r 'select(.board == "Stock") | . as $r | $r.h[] | if . >= 0 then $r.c[.][6] else $r.x[-1 - .][2] end' history.jsonl
```

### JPTT 的頭條（`history_jptt` 表）

每小時一次，整點（UTC 的 :00）開始的那一輪 publish 之後，抓 JPTT App 同一批看板的頭條存起來比對（`core.js` 的 `jptt` task）。介面是 App 用的 `coverStory`，不是
公開文件，隨時可能改或拒絕我們；這份資料只是參考，壞了不影響頭條。

- 半點開始的一輪不抓（`JPTT_EVERY_SEC`），`history` 照常每輪都有。
- 只抓本輪做完 finish 的板，全部都抓，4 板（`JPTT_BOARDS`）一個請求、存一列：40 板 ⇒ 一小時約 10 個請求、一天約 240 個。
  2026-12-24 實測：回應只看 `boards` 的前 4 個，後面的不會有、也不報錯（狀態碼 200）；JPTT 沒有頭條的板（例如 Lakers、AI）
  也佔一個位置，回應裡一樣沒有它；回應可能夾著沒要的看板（例如 gossipingHot），略過。主鍵 `(round, part)`，part 是本輪第幾次請求；`v` 是
  `{ t: 抓的時間（秒）, b: { 板: [[aid, 推文數, createdAt, 標題], …] } }`，照 JPTT 的順序；`null` ＝ JPTT 沒有這板的頭條。
  aid 跟 `history` 的檔名換成的文章代碼相同（`fileToAid`）。留的時間、大小保護跟 `history` 一樣。
  一板約 1 KB（25 篇的大板約 2 KB），整點的一輪約 50 KB ⇒ 一天約 1.2 MB、30 天約 40 MB，兩個表合計約 160 MB；一天約多寫
  310 列（滿 30 天後加上刪除約 620 列），另外每個請求的 child 寫一次 `job`，一天約 310 列。
- 每個請求自己一個 child，前面的頭條和清理都已經寫進 D1。不等 ptt.cc 的請求間隔，也不算進 `lastFetchAt` 和請求數。
- 失敗（錯誤碼、5 秒逾時、格式不對，或 child 被中止）不重試、不停下這一分鐘、不算 ptt.cc 掛了：本輪剩下的不抓，
  `job.errors` 記一筆，下一個整點照常。401、403、429 ⇒ 24 小時內都不抓（`job.jpttPausedUntil`，毫秒，跨輪留著）。
  要提早恢復，在兩輪之間執行：
  `npx wrangler d1 execute ptt-headlines --remote --command "UPDATE job SET v = json_remove(v, '$.jpttPausedUntil') WHERE id = 1"`
- 金鑰是 Worker secret `JPTT_KEY`，沒有設 ⇒ 完全不抓、不記錯誤；要停用就 `npx wrangler secret delete JPTT_KEY`。金鑰只放在
  請求的 header：不跟著轉址，錯誤只記固定文字或錯誤的類別名稱，不記錯誤訊息和回應內容。
- `finishedAt` 等 JPTT 也做完才設：JPTT 的請求排在同一輪的 task 清單裡，部署腳本等 `finishedAt`，所以部署不會把它們切斷。
  頭條在那之前就已經發布。整點的一輪 `finishedAt` 晚一點：13 個請求，每個約半秒 ⇒ 不到 10 秒；每個都快要逾時（5 秒）⇒ 約
  1 分多鐘，換到下一分鐘的 cron 接著做（`core.test.js` 用 50 板模擬）。失敗的話當場結束。

匯出跟上面一樣，表換成 `history_jptt`：

```bash
npx wrangler d1 execute ptt-headlines --remote --json --command \
  "SELECT round, part, v FROM history_jptt WHERE round >= $FROM AND round < $FROM + 21600" \
  | jq -c '.[0].results[] | {round, part} + (.v | fromjson)' > jptt.jsonl
```

不要用 `wrangler d1 export`：匯出整個資料庫的期間 D1 不接受其他查詢，Worker 會停擺。

## API（公開、唯讀）

- `GET /`：網頁版頭條。
- `GET /api/headlines?boards=Stock,C_Chat`：JSON，boards 不分大小寫，省略 ⇒ 全部。
  `boards` 是名單上的每一板，人氣高的在前；目前沒有頭條的板也在，`items` 是 `[]`（剛加入、還沒處理過的板 `updated` 是 null）。
  `retired` 是從名單移除的板 `[{ board, title }]`，最近移除的在前，不受 `boards` 參數影響。
  每板有 `board`、`title`、`nuser`、`size`、`updated`、`items`。`title` 是 PTT 目前的看板標題，照 `hotboards.html` 的原樣
  （例如 `◎[股板] …`），服務不修剪：開頭的 `◎` 和 `[…]` 前綴由 App 處理；沒抓過 ⇒ null（不在熱門列表上的板沿用舊的）。
  每篇的 `picture` 是圖片網址，沒有 ⇒ null（見「文章的圖片」和「連到的網頁的圖片」）。
  每篇另有 `aid`（8 碼，可直接對 JPTT 的 aid）、`createdAt`、`nrec`、`push/boo/arrow`（沒抓內文 ⇒ null）、
  `numerator`、`score`、`detailed`、`cached`。
- `GET /api/review`：最近一次每月檢討 `{ month, at, state, days, daysInMonth, size, in, out }`（見「看板名單」），還沒檢討過 ⇒ `null`。
  `in`／`out` 每板是 `{ board, days, top }`：達到 60（加入）或 50（移除）的天數、當月最高人氣；`size` 是檢討後名單有幾板。
- `GET /api/status`：本輪進度（請求數、剩幾個 task、最近錯誤）。

## 圖片的儲存和退回舊版

- `detail_board` 的值是 `{ 檔名: [推, 噓, →, 哪一輪抓的, 圖片網址, 哪一區, 連結, 不用再開的] }`（`core.js` `entryOf`），
  後面沒有的不留位置（改版前存的照常讀）：
  - 哪一區：1 內文、2 推文、3 引文。沒有圖片、後面還有東西 ⇒ 圖片是 `null`、區是 0。
  - 連結：還要開的 `[[網址, 哪一區, 失敗過幾次], …]`，只留比現在的圖片優先的區的（最長 1,000 字元的才存）。要存是因為 6 小時以上的
    文章不是每輪重讀內文，沒重讀的那一輪也可能排進頭條。
  - 不用再開的：網址的 32 位元代號（`urlId`），重讀內文時跳過。
- 頭條的 `items` 只有可省略的 `picture`，區和連結不放進去。
- job：本輪這板還沒 finish 的放在 `pics`、`ranks`、`links`、`news`，跟 `counts` 分開，finish 時併進去並刪掉；另有這一輪的
  `opened`、`sites`、`newsMs`、`newsOld`。
- schema 不用改，部署只要 `npx wrangler deploy`（兩輪之間）。
- **退回舊版不用清資料**（照樣在兩輪之間做）：只認得圖片的版本只讀前 5 個（`null` ＝沒有圖片），更舊的只讀前 4 個；多的都忽略，
  重讀到的文章寫回時就消失，再部署新版後下次重讀又會找到。`history` 的 `p` 沒有人讀，照樣 30 天後刪掉。即使在一輪中間退回也做得完：
  `counts`、`pics` 的格式沒變；舊版不認得的 `news`（queue 裡最多一個）失敗 3 次（約 2 分鐘）後略過，第二次 finish 照常寫頭條。

## 本機與部署

```bash
cd proxy/ptt-headlines-worker && npm ci
npx wrangler d1 execute ptt-headlines --local --file schema.sql
npx wrangler dev --test-scheduled      # 另開終端反覆 curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"
```

部署（第一次）：

```bash
npx wrangler login
npx wrangler d1 create ptt-headlines   # 把印出的 database_id 填進 wrangler.jsonc
npx wrangler d1 execute ptt-headlines --remote --file schema.sql
npx wrangler deploy
```

每一次部署都要在兩輪之間做：等這一輪的 `/api/status` 出現 `finishedAt`，而且離下一個整點或半點（UTC）
至少還有 2 分鐘才部署，最多等約 15 分鐘。原因：做到一半的一輪，task 清單和租約是舊程式寫進 D1 的，新程式
接手時只要讀法和舊程式有一點不同（例如 child 結束時釋放租約的方式），某些板這一輪的頭條就可能掉或延後，
而且很難事先測。改 schema 的版本照舊：先 `d1 execute --remote --file schema.sql`（只會新增表）再 deploy，
這一步同樣在兩輪之間做。

2026-12-14 新增 `popularity` 表（24 小時人氣紀錄）的部署：

```bash
npx wrangler d1 execute ptt-headlines --remote --file schema.sql   # 建 popularity，用目前頭條的人氣當第一筆紀錄
npx wrangler deploy
```

`schema.sql` 第一次建表時把 `headline` 表各板的人氣當成它那一輪（`round`）的紀錄，部署後的第一輪就有紀錄可用
（只有一輪的值，之後 24 小時逐漸補滿）；表裡已經有紀錄就不再做，重跑安全。新版的 hot 和 prune 都要這個表，
所以一定要先跑 schema 再 deploy。舊版程式不看這個表，退回舊版不用動它。

2026-12 新增 `history`、`history_jptt` 表（每輪紀錄）和 JPTT 金鑰的部署，都在兩輪之間做：

```bash
npx wrangler d1 execute ptt-headlines --remote --file schema.sql   # 只新增表
( set -a; . <存金鑰的檔案>; printf %s "$JPTT_KEY" | npx wrangler secret put JPTT_KEY )   # 不印出金鑰；會用目前的程式碼立刻部署一個新版本
npx wrangler deploy
```

先 deploy 也不會壞，只是建表之前每次寫入都先失敗一次、沒有紀錄。舊版程式不看這兩個表和金鑰，退回舊版不用動它們
（舊版不會刪舊的列，久了要手動 `DELETE FROM history`、`DELETE FROM history_jptt`）；退回也要在兩輪之間做，
舊版不認得 `jptt` task，會重試 3 次後略過。

2027-01 新增 `board_set`、`popularity_day`、`review` 表（固定名單，#613）的部署：在兩輪之間先跑 schema 再 deploy（先 deploy 的話 hot 沒有
`board_set` 可讀，每一輪都失敗、頭條停住）。`schema.sql` 第一次建表時放進 40 板、用 `history` 補前面日子的最高人氣（讀約 4 萬列，只做一次）；
重跑不動名單。**退回舊版**（在兩輪之間）：舊版不看這三個表，又依人氣選板；`popularity` 裡只有名單上的板，其他板等下一輪列表上人氣 ≥ 50 就
回來。空的頭條舊版照樣讀，下一輪就移除。退回的期間 `popularity_day` 沒有資料，那些日子不算。

## 延後的改進

- **讓 child 即時量剩多少 CPU 再決定接幾個 task（不做，2026-12-10）**：正式環境量不到進行中的 CPU（見 CONFIRMED），
  慢的 child 又是隨機的、無法由前面的 sibling 預測。owner 決定維持 `budgetMs` 3.6／`firstBudgetMs` 1.7：
  P99.9 已接近 10 ms，剩下的餘裕就是用來吸收無法預測的尖峰，調高預算只會增加超過 10 ms 的機率。
- **長文章另外接力處理（延後，2026-12-06 owner 決定）**：一頁看過最大的約 360 KB，估計約 2ms；detail 的預估
  已經讓大頁交給有完整預算的下一個 child。之後出現大很多的頁面再考慮。
- **降低每次呼叫的固定開銷（不做）**：閒置的 child（只有 acquire）實際約 1ms（2026-12-06），能省的有限。

- **修正 2（不需要了）**：每輪另外替 10–15 篇從沒抓過內文的候選文章抓內文，由新到舊。主要靠 → 討論的文章
  列表推文分數低（例如 HatePolitics 排第 187、245），進不了前 40，內文計數一直沒算到。到期的候選文章
  全部抓（下面的長期目標 (b)）之後，從沒抓過的文章每輪都會抓到，已包含這個修正。
- **G 變體（延後）**：每則推文用它自己的推文時間衰減，不用文章的發文時間；超過 6 小時、最近 6 小時推＋→
  不到 10 則的文章移出。只有一次離峰樣本（2026-11-29 23:16 UTC）：前 25 篇裡 12–24 小時的文章變少
  （Gossiping 10→7、HatePolitics 4→0、C_Chat 10→0），但小板湊不滿 25 篇。要解析推文時間（每頁約 0.1ms）。
  等有尖峰時段的比對再決定。
- **長期目標 (b)（已實作，2026-12-06 部署）**：重抓內文的規則套用到所有候選文章，不只前 40 篇。一輪變長、每天的
  請求變多都可以接受；碰到上限就改進實作。`DETAIL_TOP` 改成 `Infinity`；改回 40 就是下面「下一步」的
  補位版本。估計（2026-12-06 用 582 篇候選文章的快照模擬）：每輪內文約 187 → 303 篇、ptt.cc 請求約
  237 → 353 個、一輪約 12 → 18 分鐘、D1 寫入一天約 3.8 萬 → 5.3 萬列。部署後的第一輪大部分候選文章
  都還沒有內文計數（舊版只留 1 小時、只抓爆文和前 40 篇），會比平常長。
- **下一步（已實作，2026-12-06 部署）**：
  - 前 40 篇裡因沿用規則略過的名額，依列表分數由後面的候選補上，每板每輪都抓滿 40 篇內文
    （`DETAIL_TOP` 設成 40 時；目前不設上限）。
  - 每篇最後一次抓到的 推／噓／→ 保留到發文滿 24 小時；重抓就更新，不取舊計數和列表分數的較大值。
  - 重抓間隔依發文時間：< 6 小時每輪（30 分鐘）、6–12 小時每 60 分鐘、12–18 小時每 90 分鐘、
    18–24 小時每 120 分鐘。

## UNVERIFIED

- 連到的網頁的圖片（2026-12-27）：從 Cloudflare 的 IP 讀時各網站會不會拒絕、實際的 CPU（本機量的見「連到的網頁的圖片」）、
  一輪的時間都要部署後看：`scripts/lookup-stats.mjs`；log 每個 `news` 一行「圖片：板 N 篇，讀 …」，child 那行有「另讀其他網站 N 次」。
- relay（2026-12-16）：只在本機測過。部署後確認 parent → relay → child 的 invocation 鏈（1＋14＋1＋15）不會碰到
  32 個的上限而失敗、relay 等 child 的時間（約 28 秒）沒有限制、每分鐘的請求數接近估計的約 51 個。
- D1 寫入列數（2026-12-16）：估計一天約 2.5–2.8 萬列，用的是本機 miniflare 的計數規則；部署一天後用
  `wrangler d1 insights` 對照。

- JPTT（2026-12）：Worker 裡只用測試資料跑過；2026-12-24 另外在本機用真的請求確認過網址、解析和不帶 User-Agent（200）。
  部署後的第一個整點確認：從 Cloudflare 送出的請求不會被拒絕，`history_jptt` 裡大板都不是 `null`。

- 固定名單（2027-01）：部署後看第一輪 40 板都處理了、`hot` 的 child 的 CPU、一輪的時間。第一次自動檢討和它的 issue 在 2027-02-01。

## CONFIRMED

- 2026-12-14 被 CPU 上限中止的 RPC child：用暫時的測試 Worker（已刪）在正式環境實測，parent 的
  `await env.SELF.run()` 會丟 `Error: Worker exceeded CPU time limit.`，通常在請求後約 0.5 秒內（少數 2–3 秒），
  從沒卡住或正常回傳；parent 之後照樣能繼續 RPC（一個 invocation 裡被中止兩次也是）。剛部署後的前 10 個請求有 4 個
  直接回 404 `error code: 1042`（parent 的 catch 沒跑到），之後 100 多次都沒再出現。所以 lease 一分鐘一個的版本
  靠 RPC 失敗判斷 child 被中止，lease 的過期時間留著當 parent 自己死掉時的保險。

- 2026-12-10 正式環境無法在執行中量 CPU：`process.cpuUsage()` 在 nodejs_compat 下存在但丟
  `ERR_METHOD_NOT_IMPLEMENTED`。`Date.now()` 和 `performance.now()` 相同、整數毫秒、同步程式執行中不動。
  用另一個測試 Worker 在正式環境（1460 次呼叫，直接 fetch 與經自身 service binding 的 RPC 都試）嘗試
  用 crypto.subtle.digest、caches.open、setTimeout(0)、new Response().text()、Blob 刷新時鐘：時鐘都不前進。
  setTimeout(1) 固定前進 1 ms；caches.default.match 前進它自己的延遲（約 5–6 ms，且每次花約 0.4 ms CPU）；
  fetch 前進網路延遲；scheduler.wait(0) 只有偶爾前進且少算約 7 倍。所有情況下前進量都不隨兩次刷新之間的
  CPU 工作增加（試到約 5 ms CPU）：時鐘只反映 I/O 自己的等待時間。遠端時間服務等同 fetch（網路抖動遠大於
  1 ms 的尺度，且牆鐘時間不等於 CPU）。實際 CPU 只能事後取得（Workers Logs 的 `$workers.cpuTimeMs`，整數 ms）。
- 2026-12-10 慢的 child 是隨機的（3.5 天、34,183 個 child，2026-12-06 18:21 – 12-10 06:15 UTC）：
  - 比預估多 5 ms 以上的尖峰佔 0.2%、各自獨立；39 個這樣的 child 之後的下一個 sibling 都沒有也 ≥ +5。
    由前面的 sibling 預測沒用（抓到一半的尖峰要標記 13% 的 child，幾乎都是誤報）。
  - 較輕微的 +3 ms 慢有同一次 cron 共享的偏移（組內相關 0.38；前一個慢時 P(慢) 約 12%，否則 0.9%），
    不會延續到下一分鐘；台灣深夜平均慢約 0.5 ms。
  - 唯一有結構的情況：新 isolate 上 cron 的第一個 child（log「isolate 第 2 次呼叫（新）」）平均 5.3 ms，
    約比預估多 2 ms；超過 10 ms 的 11 個 child 有 4 個是這種。2026-12-10 改成這種 child 只暖機（見「CPU 10ms」）。
- 2026-12-10 正式環境長期統計（同上 3.5 天）：168 輪都在下一輪開始前跑完；每輪平均 13.7 分鐘（台灣晚上約
  16.5）；child CPU 平均 2.98 ms、P99 7、P99.9 9；11 個 child > 10 ms（0.03%，最大 16 ms），沒有任何呼叫被
  中止（結果全是 ok）。
- 2026-11-30 扇出版（`cpuBudgetMs` 5）13:30 UTC 一輪：45 板、331 個請求、421 個 task、11 分鐘、0 錯誤
  （一次 HTTP 525 下一分鐘重試成功）。`wrangler tail` 裡每次 RPC 是獨立的事件（`entrypoint: "Ticker"`、
  `event.rpcMethod: "run"`），有自己的 cpuTime：99 個 child P50 6ms、P90 8ms、最大 15ms；cron（parent）
  1–3ms。`cpuBudgetMs` 6 時 child P50 8ms、P90 12ms、最大 21ms。

- 2026-11-30 第一輪在 Cloudflare 上跑完：凌晨 26 板、381 個請求、14 分鐘、0 錯誤。Worker 抓得到
  `search?q=recommend:11`，也抓得到帶 `over18` cookie 的內文頁。
