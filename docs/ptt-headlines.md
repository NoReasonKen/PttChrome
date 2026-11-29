# PTT 看板頭條服務

熱門看板的近期熱門文章（概念同 JPTT 的「頭條」），由 Cloudflare Worker 從 ptt.cc 網頁版算出。
code：`proxy/ptt-headlines-worker/`（`src/core.js` 流程與公式、`src/store.js` D1、`src/index.js` cron＋API）。
測試：`proxy/ptt-headlines-worker/test/`（假 ptt.cc＋記憶體 store 跑整輪），CI job `test-ptt-headlines-worker`。

## 一輪的流程

每 30 分鐘一輪，同一輪的分數都用本輪開始時間 now：

1. `hotboards.html` 取各板人氣。人氣 ≥ 1000（PTT 顯示「爆!」）⇒ 頭條 25 篇；否則人氣/100 四捨五入
   （999 ⇒ 10，人氣 < 50 ⇒ 0，不處理）。每輪動態決定：沒有符合條件文章的板就沒有頭條。
2. 每板搜尋 `recommend:11`（推文分數 > 10），由新往舊翻頁，翻到超過 24 小時為止。
3. 爆文全部＋其餘依列表分數取前 40 篇，抓內文頁數 推／噓／→（只用 indexOf，大串也 < 1ms）。
4. 分子：有內文 ⇒ `推 + 0.5→ − 0.5噓 − 2`；沒有 ⇒ `列表推文分數 − 2`。分數 ＝ 分子 / (小時 + 1)^1.5。
5. 上一輪頭條裡超過 24 小時的文章沿用快取的分子，用新的 now 重算；24 小時內的以本輪搜尋結果為準
   （搜不到 ⇒ 推文分數已 ≤ 10 或被刪，移出）。
6. 本輪沒處理到的板移除頭條。

公式與參數集中在 `core.js` 的 `detailNumerator`／`listNumerator`／`score`／常數，調演算法只改那裡。
選這組是因為在 2026-11 對 JPTT 頭條的比對裡，它是常數最簡單、結果最接近的三組之一。只抓爆文的內文，
top-10 順序明顯變差；粗排到前 40 之後再加篇數就沒有改善。搜尋門檻 > 10、時間窗 24 小時都不會漏掉
JPTT 頭條上的文章：大板頭條沒有超過 21 小時的。

## 為什麼這樣拆（免費方案）

- **Worker 抓得到 ptt.cc**：見 [ptt-announcement-bot.md](ptt-announcement-bot.md)。GitHub Actions 的 IP 會被擋 403。
- **一次執行最多 50 個 subrequest**：ptt.cc fetch 和 D1 呼叫都算，一個 `db.batch` 算 1 個。尖峰一輪約
  470 個 ptt.cc 請求（前 50 板：搜尋約 76 頁＋內文約 395 篇）⇒ 拆成一串 task 存在 D1 的 job，cron
  每分鐘推進一段（`subrequestLimit` 45，留 5 個給最後的寫入與讀取）。每 5 個 task 寫一次 D1，被中斷
  最多重做幾個。
- **對 ptt.cc 客氣**：請求之間至少隔 1 秒、一次只發一個。失敗的 task 在下一個 tick 重試，最多 3 次。
  搜尋失敗 ⇒ 用已搜到的部分；內文失敗 ⇒ 該篇用列表分數。
- **D1 不用 KV**：KV 免費每天只能寫 1,000 次，而且最終一致（最多 60 秒）。每分鐘 tick 會讀到舊進度，
  重做 task。D1 強一致，所以 `lease` 表可以當鎖，防止兩個 tick 重疊。寫入量約每輪 550 列，
  一天約 2.6 萬列，免費上限是 10 萬列。
- **CPU 10ms**：等待網路不算 CPU，但讀進來的回應要處理。偶爾超過會被容忍，持續超過會被中止（錯誤 1102）。
  - 第一版（2026-11-30）一次 tick 抓 25–30 頁，內文用 `text()` 解碼再數標籤，P90 35–54ms。
    Gossiping 的爆文頁有 50–350 KB，CPU 跟讀取量成正比。
  - 改成：
    - 內文頁不解碼，用 `node:buffer` 的原生 `indexOf` 直接在 bytes 上找 `push-tag">`。本機 3.3 MB 約 7ms，
      原本是解碼 10ms 加上數標籤 4ms。
    - 每次 tick 的讀取量上限 `byteBudget` 1.5 MB。
    - 發文超過 6 小時、1 小時內抓過內文的文章不重抓，計數 1 小時內都可以沿用（`REUSE_SEC`）。

## API（公開、唯讀）

- `GET /`：網頁版頭條。
- `GET /api/headlines?boards=Stock,C_Chat`：JSON，boards 不分大小寫，省略 ⇒ 全部。
  每篇有 `aid`（8 碼，可直接對 JPTT 的 aid）、`createdAt`、`nrec`、`push/boo/arrow`（沒抓內文 ⇒ null）、
  `numerator`、`score`、`detailed`、`cached`。
- `GET /api/status`：本輪進度（請求數、剩幾個 task、最近錯誤）。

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

## UNVERIFIED

- 改版後的實際 CPU 時間：要在 Cloudflare dashboard 確認每次 tick < 10ms。超過的話先調小 `byteBudget`。

## CONFIRMED

- 2026-11-30 第一輪在 Cloudflare 上跑完：凌晨 26 板、381 個請求、14 分鐘、0 錯誤。Worker 抓得到
  `search?q=recommend:11`，也抓得到帶 `over18` cookie 的內文頁。
