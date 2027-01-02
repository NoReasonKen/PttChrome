// PTT 看板頭條：每 30 分鐘從 ptt.cc 網頁版算出熱門看板的近期熱門文章。
// 由本目錄的 Cloudflare Worker 每分鐘 cron 推進（src/index.js），進度存在 D1（src/store.js）。
// 設計、限制與部署見 docs/ptt-headlines.md。
//
// 一輪（round）的流程，全部分數用同一個「本輪時間」now：
//   1. 處理固定名單（board_set 表）上的每一板，跟本輪人氣無關。抓 hotboards.html 記下人氣：名單上的板記進 popularity
//      表（留 24 小時），列表上每一板當天的最高人氣記進 popularity_day（每月檢討名單用，見 review）。
//      頭條大小（N）看 24 小時內的最高人氣：≥ 1000（PTT 顯示「爆!」）→ 25 篇，否則 人氣/100 四捨五入，至少 1 篇；
//      24 小時內沒有紀錄 ⇒ 沿用上一輪的大小。最高人氣高的板先處理。hotboards.html 失敗（例如 PTT 每週維護）⇒ 照樣做這一輪。
//      同一個 task 用一次 D1 讀紀錄和各板上一輪頭條的第 N 篇（分子和發文時間），用本輪的 now 重算它的分數 S，
//      記在 job.boards[板].s。上一輪沒有頭條或不到 N 篇 ⇒ S ＝ 0。
//   2. 候選門檻依板、依文章年齡：thr(年齡) ＝ ceil(0.4 ×（S × (小時 + 1.5)^1.5 ＋ 2）)，夾在 2–11（threshold）。
//      S × (小時 + 1.5)^1.5 是這個年齡要追上第 N 篇需要的分子，＋2 換回列表推文分數，取它的 0.4 倍當下限。
//      年齡越大門檻越高（不會變低）。S ＝ 0 ⇒ 每個年齡都是 2。
//      ptt.cc 的 search?q=recommend:T 回傳列表推文分數 ≥ T 的文章，由新到舊、一頁 20 篇（searchPlan）：
//      - 第一段 recommend:thr(24 小時)，往舊翻到超過 24 小時為止；
//      - thr(0) < thr(24 小時) 時第二段 recommend:thr(0)，往舊翻到超過「門檻還低於 thr(24 小時)」的最大年齡（＋5 分鐘）。
//      兩段的列合併（依 file 去重），只留列表推文分數 ≥ thr(年齡) 的（搜尋時就濾，只存合格的列）。
//   3. 到期的文章（從沒抓過內文，或離上次抓已滿重抓間隔：發文 < 6 小時每輪、6–12 小時每 60 分鐘、
//      12–18 小時每 90 分鐘、18–24 小時每 120 分鐘）全部抓內文頁數 推／噓／→（DETAIL_TOP 可設上限）。
//      連續 OUTAGE_ARTICLES 篇重試後都失敗 ⇒ 本輪不再抓內文，用已有的計數排名，下一輪照常。
//      同一頁順便找文章自己的圖片網址（findLinks），跟計數一起存，照內文、推文、引文的順序；前面的區有其他連結的也記下來。
//   4. 分子：抓過內文 ⇒ 最後一次的 推 + 0.5→ − 0.5噓 − 2；沒有 ⇒ 列表推文分數 − 2。
//      分數 ＝ 分子 / (小時 + 1.5)^1.5。
//   5. 上一輪頭條裡超過 24 小時的文章沿用快取的分子、用新的 now 重算；24 小時內的
//      一律以本輪搜尋結果為準（搜不到 ⇒ 推文分數已低於門檻或被刪，移出頭條）。
//      頭條裡還有連結排在圖片前面的文章：先讀連到的網頁的預覽圖（news task，自己一個 child），再排一次、寫頭條。
//   6. 搜尋整個失敗（一頁都沒搜到，例如 ptt.cc 掛了；回 200 但不是列表的維護頁也算失敗）的板保留上一輪頭條，
//      下一輪再試。連續 OUTAGE_BOARDS 板這樣 ⇒ 本輪其餘的板也不搜、保留頭條，這一輪直接做完。
//   7. publish：清掉不用的資料，和不在名單上的板的頭條。整點開始的一輪最後抓 JPTT 的頭條存起來比對（有金鑰時；history_jptt 表）。
//   每個月的第一輪先檢討名單（review task）：看上個月每天的最高人氣，規則見 reviewBoards。
//
// Workers 免費方案限制：一次執行最多 50 個 subrequest（ptt.cc 的 fetch 和 D1 呼叫都算，
// 一個 db.batch 算 1 個）、CPU 10ms。所以一輪拆成一串 task 存在 job 裡，每次 tick 只做
// 一小段，每 flushEvery 個 task 寫一次 D1，被中斷最多重做幾個 task。
// CPU 幾乎全花在內文頁：2026-11-30 第一輪 Gossiping 的爆文頁 50–350 KB，一次 tick 抓 25 篇、
// 用 text()＋字串 indexOf 數標籤 ⇒ 35–54ms。所以內文頁不轉字串、直接在 bytes 上找
// （Buffer.indexOf 是原生的），發文越久重抓間隔越長（detailInterval）。
// 即使這樣一次 tick 做 45 個 subrequest 仍要 25–41ms，所以 cron 改成扇出（fanOut）：
// 每分鐘的 cron 透過 self service binding 呼叫 tick（前半最多 14 次，後半由 relay 叫最多 15 次；cronMinute），
// 每次是獨立的 invocation、各自算 CPU，tick 依估計的 CPU（CPU_COST）只做幾個 task 就停。
//
// 這個檔只用 Web 標準 API ＋ node:buffer（Worker 開 nodejs_compat）＋ App 的圖片網址規則（image_url_detect.js，純模組）：
// wrangler 會把它們打包進 Worker，unit test 用 test/memory-store.js 代替 D1。
import { Buffer } from "node:buffer";
import { decodeEntities } from "./html.js";
import { MAX_PICTURE_URL, lookupPictures, publicUrl } from "./news.js";
import { RE_VIDEO_EXT, isImageLikeUrl } from "../../../src/js/image_url_detect.js";

export { MAX_PICTURE_URL };
export const PTT = "https://www.ptt.cc";
export const HOT_URL = `${PTT}/bbs/hotboards.html`;
export const WINDOW_SEC = 24 * 3600;
// 只用發文在本輪 24 小時內的內文計數：檔名 M.<10 位秒數>.A.XXX 依字串比較就是依發文時間。
// 早於 24 小時的不會是候選文章，store 讀的時候濾掉（省下解析的 CPU），finish 寫回時也不留。
export const detailFloor = (round) => `M.${round - WINDOW_SEC}`;
// 本輪（slot）已做完：跟 store.acquire 的 SQL 條件一致（finishedAt 不是 null 且 slot ≥ 本輪）。
export const jobIdle = (job, slot) => job?.finishedAt != null && job.slot >= slot;
// 分數的時間衰減：分子 / (小時 + DECAY_OFFSET)^DECAY_POWER。2026-12-14 由 (小時 + 1) 改成 (小時 + 1.5)
// （研究數字見 docs/ptt-headlines.md）。
export const DECAY_OFFSET = 1.5;
export const DECAY_POWER = 1.5;
// 候選門檻（threshold）：上一輪第 N 篇的分數 S 換算成這個年齡要的列表推文分數，取 FLOOR_K 倍，
// 夾在 MIN_THRESHOLD–MAX_THRESHOLD。MAX_THRESHOLD 11 就是原本固定的 recommend:11。
export const FLOOR_K = 0.4;
export const MIN_THRESHOLD = 2;
export const MAX_THRESHOLD = 11;
// 第二段搜尋多翻的年齡（秒）：算出來的邊界加一個 5 分鐘的步長，浮點誤差不會漏掉邊界上的文章。
export const PASS2_SLACK_SEC = 5 * 60;
// 第二段搜尋的頁存在 seen 的頁碼 ＝ PASS2_PAGE ＋ 頁數（要大於 MAX_SEARCH_PAGES）：跟第一段的頁分開，
// 重試只蓋掉自己；排在第一段之後，mergeCandidates 去重時留第二段（較晚抓的）。
export const PASS2_PAGE = 100;
// 每板每輪最多抓幾篇非爆文的內文（爆文不限）。Infinity ＝ 不設上限：到期的全抓（2026-12-06 決定）。
// 改回有限的數字（例如 40）⇒ 到期的非爆文依列表分數取前 DETAIL_TOP 篇，不到期的不佔名額、由後面的補上。
export const DETAIL_TOP = Infinity;
export const ROUND_SEC = 30 * 60;
export const GAP_MS = 1000;
export const MAX_TRIES = 3;
// child 被平台中止（例如超過 CPU 上限）時不會走到 catch，tries 不會加。parent 看到的是 RPC 失敗（2026-12-14 用測試
// Worker 實測：`Error: Worker exceeded CPU time limit.`）⇒ 下一個 child 用小心模式：每個 task 開始前先在它身上記
// kills＋1 並寫進 D1。這一分鐘最後一個 child 被中止 ⇒ parent 放 lease 時記 -1（RELEASED_AFTER_KILL），
// 下一分鐘的第一個 child 也是小心模式。
// 已經記到 MAX_KILLS（三個 child 在它上面中斷）的 task 不再做，記進 job.errors、照 giveUp 略過，這一輪才做得完。
export const MAX_KILLS = 3;
// 一分鐘（cronMinute）分兩半：cron 的 parent 從 cron 開始（t0）叫 child 到 t0＋HALF_MS（最多 PARENT_CALLS 次），
// 再叫 relay（Ticker.relay，另一個 invocation，自己的 CPU 10ms 和 50 個 subrequest），relay 叫 child 到
// t0＋MINUTE_MS（最多 RELAY_CALLS 次）。一個 invocation 鏈最多 32 個 invocation：parent 1＋14＋relay 1＋15 ＝ 31。
// 每一半叫的次數跟以前一個 parent 一樣（15 次以內），parent 和 relay 的 CPU 也跟以前的 parent 一樣。
// 以前 parent 每分鐘只叫 15 次、每次前先睡 1 秒，一分鐘最後 15 秒空著；現在 child 之間不睡（請求間隔由 tick 自己
// 用 job.lastFetchAt 隔開），一分鐘做到 55 秒（2026-12-12 的紀錄重放：每分鐘的請求約 29 → 51 個，一輪的分鐘數少約 40%）。
export const HALF_MS = 27_000;
export const MINUTE_MS = 55_000;
export const PARENT_CALLS = 14;
export const RELAY_CALLS = 15;
// cron 開始時 lease 被占用（上一分鐘的 relay 還在等最後一個 child）：每 BUSY_RETRY_MS 再拿一次，到 t0＋BUSY_WAIT_MS 為止。
export const BUSY_RETRY_MS = 1000;
export const BUSY_WAIT_MS = 8000;
// 每個 child 的 CPU 預算（ms）：cron 的第一個 child 用 FIRST_BUDGET_MS（見 fanOut）。
export const BUDGET_MS = 3.6;
export const FIRST_BUDGET_MS = 1.7;
// lease（每分鐘一個，cron 的 parent 拿、parent 放；child 只拿它的 until 當 token，寫 job 時確認還是它）：
// - until ＝ parent 拿到的時間 ＋ LEASE_MS。parent 正常時等 relay 回來才放（0）；parent 自己死掉時等它過期。
//   LEASE_MS 涵蓋最後一個 child 能活多久：relay 最晚在 t0＋MINUTE_MS 叫 child，之後是 DRAIN_MS：child 最多
//   CHILD_WALL_MS 內開始新的 task，最後一個請求最多等 FETCH_TIMEOUT_MS，再留 5 秒。child 也不在
//   until − FETCH_TIMEOUT_MS − 5 秒之後開始新的 task，所以 lease 過期之前，這個 cron 的 child 一定都結束了，
//   下一個 cron 的 child 不會跟它同時抓 ptt.cc。
// - 放的時候：0 ＝正常；RELEASED_AFTER_KILL（-1）＝最後一個 child 被中止；relay 的 RPC 失敗（relay 被中止，它叫的
//   child 可能還在跑）⇒ 放成現在＋DRAIN_MS：那個 child 結束之前下一個 cron 拿不到，之後拿到時是 interrupted。
//   acquire 看舊的 until 不是 0 就是 interrupted（舊版程式的判斷一樣：-1 也 < now，拿得到、也算 interrupted）。
export const CHILD_WALL_MS = 20_000;
export const FETCH_TIMEOUT_MS = 15_000;
export const DRAIN_MS = CHILD_WALL_MS + FETCH_TIMEOUT_MS + 5000;
export const LEASE_MS = MINUTE_MS + DRAIN_MS;
export const RELEASED_AFTER_KILL = -1;
// 跨 child（不同機器）的請求間隔多留的毫秒：job.lastFetchAt 是上一個 child 那台機器的時鐘。
export const SKEW_MS = 50;
// 內文計數（detail_board 表，一板一列）留多久：publish 時刪掉最後一次寫入早於本輪 − DETAIL_KEEP_SEC 的板。
// 24 小時內的文章一定在這段時間內抓過（最長間隔 120 分鐘），所以最後一次的計數一直用得到。
export const DETAIL_KEEP_SEC = 24 * 3600;
// 每輪紀錄（history 表：每板每輪一列，historyOf）留多久。publish 時刪掉更舊的。
export const RECORD_KEEP_SEC = 30 * 24 * 3600;
// D1 免費方案一個資料庫最多 500 MB，滿了連頭條都寫不進去。資料庫超過 RECORD_SHRINK_BYTES ⇒ 紀錄留的時間照比例縮短，
// 到 RECORD_STOP_BYTES 只留本輪的（recordKeepSec）。
export const RECORD_SHRINK_BYTES = 400e6;
export const RECORD_STOP_BYTES = 480e6;
// finish 建一板的紀錄、序列化、交給 D1，每篇候選文章多花的 CPU（ms）。本機 --jitless 用 C_Chat 200 篇、Gossiping 180 篇
// 的真實資料量：一板約 0.21 ms（每篇 0.0011），剛起來時約 0.33 ms；取約兩倍當餘裕。
export const RECORD_CAND_MS = 0.002;
// JPTT 的頭條（App 的 coverStory 介面，非公開文件），存進 history_jptt 表跟我們的頭條比對：publish 之後才抓，
// 只有整點開始的一輪抓（JPTT_EVERY_SEC），一次請求 JPTT_BOARDS 板，只抓本輪做完 finish 的板。只是參考資料，所以失敗
// 不重試、不停下這一分鐘、不算 ptt.cc 掛了：第一次失敗就結束本輪的 JPTT（jpttFailed）。401／403／429 ⇒ JPTT_PAUSE_MS 內都不抓。
export const JPTT_URL = "https://api.jpttapp.com/apiv1/coverStory";
export const JPTT_EVERY_SEC = 3600;
// 一次最多 4 板：2026-12-24 實測，回應只看 boards 的前 4 個，後面的不會有、也不報錯（狀態碼 200）；JPTT 沒有頭條的板
// 也佔一個位置。
export const JPTT_BOARDS = 4;
// 解析＋存一板多花的 CPU（ms），predictCost 用。本機 --jitless：最大的 4 板（加 2 段沒要的）約 49 KB、
// 0.25 ms，剛起來時約 1.3 ms；predictCost 算（4＋2）× 0.08 ＝ 0.48。
export const JPTT_BOARD_MS = 0.08;
export const JPTT_TIMEOUT_MS = 5000;
export const JPTT_PAUSE_MS = 24 * 3600 * 1000;
// 連到的網頁的圖片（news task，src/news.js）。一篇文章的連結照順序開，開到有圖為止，不限頁數；下面都是保護平台限制和
// 排名的時間，理由見 docs/ptt-headlines.md「連到的網頁的圖片」。
// 一個 child 同時讀幾篇。請求數和讀的 bytes 的上限在 src/news.js（STEP_REQUESTS、STEP_BYTES）。
export const NEWS_PER_CHILD = 3;
// 一次讀內文最多記下幾個還沒開過的連結（job 和 detail_board 都要帶著它們）。都開過了 ⇒ 下次重讀內文時記下後面的。
export const LINKS_PER_READ = 30;
// 一次讀內文最多看幾個連結（一個約 0.005 ms；1,500 則推文每則都有連結時，全部看完要 8 ms）。
export const LINKS_SCANNED = 300;
// 一個連結失敗幾次（每輪最多一次）就不再試。
export const NEWS_TRIES = 3;
// 上一輪已經在頭條上的文章，一輪最多補幾篇（部署後的第一輪約 200 篇，分幾輪補完；重試、沒開完的也算在裡面）。
// 新上頭條的不佔名額：圖片要跟頭條一起出現。
export const NEWS_BACKLOG = 40;
// 花在讀其他網站的時間上限（ms），一板、一輪：到了就先寫頭條，沒開到的不算試過，下一輪接著開。
export const NEWS_BOARD_MS = 15_000;
export const NEWS_ROUND_MS = 60_000;
// 在同一個 news task 上被中止幾次（小心模式記下的）就放棄。只是圖片，不值得多花 child。
export const NEWS_KILLS = 1;
// 一頁通常讀多少 bytes 就找到圖，predictCost 用。
export const NEWS_PAGE_BYTES = 50_000;
// 存的連結最長幾個字元（中文網址會變成三倍長的 percent-encoding）。
const MAX_LINK_URL = 1000;
// 每段搜尋最多翻幾頁。
export const MAX_SEARCH_PAGES = 30;
// 連續幾板搜尋整個失敗（一頁都沒搜到）就當 ptt.cc 掛了：本輪其餘的板不搜、保留上一輪頭條，這一輪直接 publish。
// 每板失敗要重試 3 次（每次等下一分鐘的 cron），不停的話 ptt.cc 掛著時一輪會拖好幾個小時。搜到任何一頁就歸零。
export const OUTAGE_BOARDS = 2;
// 連續幾篇內文重試 MAX_TRIES 次都失敗就當 ptt.cc 的內文頁掛了（例如維護）：本輪不再抓內文（剩下的 detail 拿掉、
// 之後的板 pick 也不排），搜尋照常。中間有任何一篇抓到或 404 就重新計數；下一輪照常抓。
// 2026-12-19 21:30 UTC 那輪連續 26 篇 HTTP 500，每次重試等下一分鐘的 cron，一輪拖到 62 分鐘；平常一天約 23 次
// 第一次失敗，第二次全部成功。
export const OUTAGE_ARTICLES = 2;
// 真的搜尋結果頁一定有文章列表的容器（2026-12-14 實抓 Gossiping 的 search?q=recommend:99）。PTT 維護時 ptt.cc
// 會回 200 但內容不是列表（2026-12-12 維護時 hotboards.html 解析不到看板），沒有這個就當這一頁失敗、重試。
// 沒有結果是 404（照舊當搜完）。
export const SEARCH_PAGE_MARK = '<div class="r-list-container';
// 一次 tick 的 CPU 估計（ms），2026-11-30 在 workerd 實測的單位成本（雜訊 ±50%）：
// 固定開銷、每個 ptt.cc fetch、每 MB 讀取（讀 body 約 2ms/MB ＋ countTags 2–4ms/MB）、
// 每次 store 呼叫（D1 小查詢約 0.35ms、100 列的 batch 約 1.3ms）、每列 candidates（600 列約 1.7ms）。
// 2026-12-01 對照 child 實際 CPU 與估計：pick／finish 階段一個 child 8–10 次 D1，實際 10–11ms、
// 估計只有 6.2–6.5ms，所以 store 從 0.4 調到 0.6。
// 2026-12-02 Workers Logs：candidates 每列實際約 0.011ms（離峰）、0.015ms（台灣尖峰），原本的 0.003
// 把大板（190–230 列）的 pick／finish 估成 0.6ms、實際約 3ms，超過 10ms 的 child 多半是這種 ⇒ row 調到 0.013。
// 2026-12-06 Workers Logs（453 個工作中的 child＋25 個閒置的）回歸：閒置 child（只有 acquire）約 1ms、每次 D1
// 0.05–0.5ms、每列 0.005–0.007ms、每 MB 4–7ms、每個 fetch 0.23–0.48ms；估計平均比實際高約 1.1ms（pick 最多）
// ⇒ store 0.6 → 0.35、row 0.013 → 0.007，fetch、perMB 不變；另外明確算進 isolate 剛起來的幾次呼叫
// （YOUNG_INVOCATIONS）和最後的 flush＋release（tick 的停止條件）。fixed 1.5 → 0.6：連 release 一起算，
// 這 453 個 child 的估計減實際平均 −0.01ms（detail ＋0.04、pick ＋0.19、finish −0.33、新 isolate −0.15；
// 實際 cpuTimeMs 是整數 ms）。估計變低了，所以 fanOut 的預算跟著調（見 fanOut）。
// 同一版本 11:13–16:35 UTC 的 2330 個工作中的 child 重算：fixed 0.6 平均偏低 0.17ms ⇒ 0.75（平均 −0.02；detail
// ＋0.01、pick ＋0.24、search −0.16、新 isolate ＋0.06）。偏差隨時段變：11 時 ＋0.33、16 時（台灣 0 時）−0.24。
// 2026-12-16 起 child 不碰 lease（cronMinute）：讀 job 換成 readJob（同樣 1 次 D1）、收尾的 batch 少放 lease 的語句；
// 單位成本沒重算（差距在雜訊內，部署後看 Workers Logs）。
export const CPU_COST = { fixed: 0.75, fetch: 0.5, perMB: 4, store: 0.35, row: 0.007 };
// isolate 的第 2–5 次呼叫比之後的呼叫多約 1.2ms（2026-12-06，約 7 個標準差；之後持平；沒看到有 task 的第 1 次）。
// tick 從 Ticker.run 拿到呼叫次數，≤ YOUNG_INVOCATIONS 時估計多算 YOUNG_CPU_MS。
export const YOUNG_INVOCATIONS = 5;
export const YOUNG_CPU_MS = 1.2;
// hot 開始前不知道有幾板：predictCost 用這個數估它讀到的列數（hotBoards 每板一列）。名單一開始 40 板，
// 每月檢討會增減 ⇒ 估 60。
export const HOT_BOARDS = 60;
// hot 的 child 實際比估計多的 CPU（ms）：2026-12-12 09:00–21:50 UTC 的 Workers Logs，hot 的 child（每輪開頭自己一個）
// 實際平均 7.0ms、估計 3.69ms（其他 task 的估計平均等於實際）。多在哪裡沒找到便宜的解釋（hotboards.html 的解析、
// 人氣紀錄的查詢都量不出這麼多），先照實際補進估計：predictCost 預估 hot 約 5ms，比第一個 child 的預算（1.7）大，
// 它不做、留給下一個 child（一輪多叫一次 child）；做完 hot 的 child 的 cpuEst 也加上它（log 的估計對得上實際）。
export const HOT_CPU_MS = 3.3;
// hotboards.html 讀進來的大小（read 算的 bytes：字元數 × 2），predictCost 估 hot 用。
export const HOT_PAGE_BYTES = 100_000;
// 人氣紀錄留多久：頭條大小看這段時間內的最高人氣（popularity 表；publish 時刪掉更舊的）。
export const HISTORY_SEC = 24 * 3600;
// 名單的檢討（reviewBoards）。一天的最高人氣 ≥ ENTER_PEAK 的天數占 ENTER_SHARE 以上 ⇒ 加入；名單上的板最高人氣 ≥ STAY_PEAK
// 的天數不到 STAY_SHARE ⇒ 移除。沒有列出來的板當作不到 50（列表總是列到 50 以下）。
export const ENTER_PEAK = 60;
export const ENTER_SHARE = 0.75;
export const STAY_PEAK = 50;
export const STAY_SHARE = 0.5;
// 一天的 48 輪有 DAY_ROUNDS 輪讀到列表才算；算的天數不到 REVIEW_DAYS ⇒ 不檢討。加入＋移除超過 REVIEW_LIMIT 個 ⇒ 不套用。
export const DAY_ROUNDS = 40;
export const REVIEW_DAYS = 21;
export const REVIEW_LIMIT = 10;
// 第一個檢討的月份：之前的月份沒有整個月的紀錄。scripts/headline-review-report.mjs 也有一份（unit test 檢查一樣）。
export const FIRST_REVIEW = "2027-01";
// predictCost 估 review 讀到的列數：名單上的，加上有一天到 ENTER_PEAK 的。
const REVIEW_ROWS = 80;
const TAIWAN_SEC = 8 * 3600;
// 一頁搜尋結果最多幾列：舊版 job 的 pick 只帶頁數（沒有 rows），用它估 candidates 的列數。
const ROWS_PER_PAGE = 20;
// 每輪的前 WARMUP_TASKS 個 task 各自一個 child（做完就停）：一輪做完後閒置 20 多分鐘，新一輪的前三個 child
// （hot 和最先的幾個 search）CPU 中位數比之後高 1–2ms、偶爾到 13–15ms（2026-12-04 Workers Logs，
// 新一輪頭 2 分鐘的 child 1% 超過 10ms、之後 0.24%），看起來是程式還沒熱。只多花幾個 child。
export const WARMUP_TASKS = 6;

// ---- 純函式 ----

// 改這條規則要同時改 store.js hotBoards 的 SQL（在 SQLite 裡算第 N 篇用）；store.test.js 檢查兩邊一樣。
// 處理的都是名單上的板 ⇒ 至少 1 篇。
export function headlineSize(nuser) {
  return nuser >= 1000 ? 25 : Math.max(1, Math.floor(nuser / 100 + 0.5));
}

// 秒數 → 台灣的日期 YYYY-MM-DD（popularity_day 的主鍵）。
export const taiwanDay = (sec) => new Date((sec + TAIWAN_SEC) * 1000).toISOString().slice(0, 10);

// 這一輪（slot）該檢討的月份 YYYY-MM：台灣時間的上個月；還沒到 FIRST_REVIEW ⇒ null。
export function reviewMonth(slot) {
  const [y, m] = taiwanDay(slot).split("-").map(Number);
  const month = new Date(Date.UTC(y, m - 2)).toISOString().slice(0, 7);
  return month >= FIRST_REVIEW ? month : null;
}

// 一個月的檢討結果（review 表的 v，也是 /api/review）。days：算得上的天數；rows：名單上的每一板，和有一天最高人氣
// ≥ ENTER_PEAK 的板 [{ board, member, enter（≥ ENTER_PEAK 的天數）, stay（≥ STAY_PEAK 的天數）, top（當月最高）}]。
// state：applied（套用了）、unchanged（沒有變動）、held（變動太多，沒有套用；in／out 是本來會變的）、short（天數不夠）。
// size：檢討之後名單有幾板。
export function reviewBoards({ month, days, rows, at }) {
  const [y, m] = month.split("-").map(Number);
  const members = rows.filter((r) => r.member).length;
  const base = { month, at, days, daysInMonth: new Date(Date.UTC(y, m, 0)).getUTCDate() };
  if (days < REVIEW_DAYS) return { ...base, state: "short", size: members, in: [], out: [] };
  const list = (keep, n) =>
    rows
      .filter(keep)
      .map((r) => ({ board: r.board, days: r[n], top: r.top }))
      .sort((a, b) => b.top - a.top || (a.board < b.board ? -1 : 1));
  const into = list((r) => !r.member && r.enter >= ENTER_SHARE * days, "enter");
  const out = list((r) => r.member && r.stay < STAY_SHARE * days, "stay");
  const changes = into.length + out.length;
  const state = !changes ? "unchanged" : changes > REVIEW_LIMIT ? "held" : "applied";
  return { ...base, state, size: state === "applied" ? members + into.length - out.length : members, in: into, out };
}

const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

// M.1795953937.A.CA1 → JPTT／PTT 的 8 碼 AID（(秒數 << 12) | hex，base64）。
export function fileToAid(file) {
  const m = /^M\.(\d+)\.A\.([0-9A-F]{3})$/.exec(file);
  if (!m) return null;
  let v = Number(m[1]) * 4096 + parseInt(m[2], 16);
  let s = "";
  for (let i = 0; i < 8; i++) {
    s = B64[v % 64] + s;
    v = Math.floor(v / 64);
  }
  return s;
}

// 列表的推文分數：空白 0、爆 100、X1–X9 負十位、XX −100。
export function parseNrec(text) {
  const t = text.trim();
  if (!t) return 0;
  if (t === "爆") return 100;
  if (t === "XX") return -100;
  if (/^X\d$/.test(t)) return -10 * Number(t[1]);
  const n = Number(t);
  return Number.isFinite(n) ? n : 0;
}

const HOT_ROW =
  /<a class="board" href="\/bbs\/([^/"]+)\/index\.html">[\s\S]*?board-nuser"><span[^>]*>([^<]*)<\/span>[\s\S]*?board-class">([^<]*)<\/div>[\s\S]*?board-title">([^<]*)<\/div>/g;

export function parseHotboards(html) {
  const out = [];
  for (const m of html.matchAll(HOT_ROW)) {
    const nuser = Number(m[2].trim());
    if (!Number.isFinite(nuser)) continue;
    out.push({ board: m[1], nuser, cls: decodeEntities(m[3]).trim(), title: decodeEntities(m[4]).trim() });
  }
  return out;
}

const ROW_LINK = /<a href="\/bbs\/[^/"]+\/(M\.\d+\.A\.[0-9A-F]{3})\.html">([\s\S]*?)<\/a>/;
const ROW_NREC = /<div class="nrec">(?:<span[^>]*>([^<]*)<\/span>)?/;
const ROW_AUTHOR = /<div class="author">([^<]*)<\/div>/;
const OLDER_LINK = /<a class="btn wide" href="[^"]*search\?page=\d+[^"]*">&lsaquo; 上頁<\/a>/;

// 搜尋結果頁 → 文章（被刪的列沒有連結，略過）＋ 是否還有更舊的一頁。
export function parseSearch(html) {
  const rows = [];
  for (const chunk of html.split('<div class="r-ent">').slice(1)) {
    const link = ROW_LINK.exec(chunk);
    if (!link) continue;
    const nrec = ROW_NREC.exec(chunk);
    const author = ROW_AUTHOR.exec(chunk);
    rows.push({
      file: link[1],
      title: decodeEntities(link[2]).trim(),
      author: author ? author[1].trim() : "",
      nrec: parseNrec(nrec?.[1] ?? ""),
      posted: Number(link[1].split(".")[1]),
    });
  }
  return { rows, hasOlder: OLDER_LINK.test(html) };
}

// 數內文頁（UTF-8 bytes）的推文標籤。不解碼成字串：解碼是 CPU 的大宗。
// ptt.cc（pttweb article/render.go matchPushLine）只看格式和顏色就把一行畫成推文，
// 不管它在哪裡 ⇒ 內文裡照顏色抄的假推文也會有 push-tag。真的推文由系統接在發文時的
// 「※ 發信站」簽名行之後，所以只數第一個簽名行之後的；找不到簽名行就整頁數。
const TAG_KEY = Buffer.from('push-tag">');
const SIGNATURE = Buffer.from('<span class="f2">※ 發信站');
export function countTags(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const counts = { push: 0, boo: 0, arrow: 0 };
  const n = TAG_KEY.length;
  const from = Math.max(0, b.indexOf(SIGNATURE));
  for (let i = b.indexOf(TAG_KEY, from); i !== -1; i = b.indexOf(TAG_KEY, i + n)) {
    const x = b[i + n];
    const y = b[i + n + 1];
    const z = b[i + n + 2];
    if (x === 0xe6 && y === 0x8e && z === 0xa8) counts.push++; // 推
    else if (x === 0xe5 && y === 0x99 && z === 0x93) counts.boo++; // 噓
    else if (x === 0xe2 && y === 0x86 && z === 0x92) counts.arrow++; // →
  }
  return counts;
}

// 文章頁上的圖片（API 的 picture）：第一個「App 能預覽成圖片」的連結，或第一個 YouTube 連結的封面，看誰排前面。
// 哪些網址算圖片跟 App 共用 image_url_detect.js；YouTube 和 flickr 的規則在 App 是 ImagePreviewer.jsx 的 resolver，
// 這裡抄一份（網域限在開頭）。
const RE_YOUTUBE =
  /^https?:\/\/(?:[\w-]+\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{9,12})/i;
const RE_FLICKR = /^https?:\/\/(?:www\.)?(?:flic\.kr\/p\/\w+|flickr\.com\/photos\/[\w@]+\/\d+)/i;
// href 的原文（跳脫過）超過這麼多 bytes 就不解碼。
const MAX_HREF_BYTES = 1000;

// 這個網址要存的圖片網址：YouTube ⇒ 封面；其他 App 能預覽的圖片 ⇒ 原網址；不是圖片 ⇒ null。
function pictureOf(url) {
  const yt = RE_YOUTUBE.exec(url);
  if (yt) return `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`;
  if (RE_VIDEO_EXT.test(url)) return null;
  return isImageLikeUrl(url) || RE_FLICKR.test(url) ? url : null;
}

// pttweb 把內文的網址畫成 <a href="…">（圖片預覽是另外的 <img>／<iframe>，不算）。
const MAIN_CONTENT = Buffer.from('id="main-content"');
const HREF = Buffer.from('<a href="');
const LINK_KEY = Buffer.from('<a href="http');
const PUSH_DIV = Buffer.from('<div class="push">');
// 內文區（main-content）後面的第一個東西。
const MAIN_END = Buffer.from('<div id="article-polling"');
const CLOSE_DIV = Buffer.from("</div>");

// 圖片從哪一區來：數字小的優先（存在 detail_board，見 entryOf）。每一區先看圖片連結，再看其他連結那一頁的預覽圖。
// 簽名檔不屬於任何一區，圖片和連結都不用。
export const RANK_BODY = 1;
export const RANK_COMMENT = 2;
export const RANK_QUOTE = 3;

const LF = 10;
const DASH = 45;
// 簽名檔最多佔簽名行前面幾行。pttbbs mbbsd/edit.c：addsignature 寫「\n--\n」＋簽名檔最多 MAX_SIGLINES（6）行，接著
// addsimplesignature 寫「\n--\n」＋「※ 發信站」。從簽名行往上數：這一行自己（空的）、--、空行、6 行、--，共 10 行。
const SIGNATURE_TAIL_LINES = 10;

// 從 at 開始跳過 HTML 標籤，回傳文字從哪裡開始。
function skipTags(page, at) {
  while (page[at] === 60) {
    const close = page.indexOf(62, at);
    if (close === -1) break;
    at = close + 1;
  }
  return at;
}

// at 這裡的文字是不是單獨一行「--」（行尾的空白和標籤不算）。
function isDashes(page, at) {
  if (page[at] !== DASH || page[at + 1] !== DASH) return false;
  at = skipTags(page, at + 2);
  while (page[at] === 32) at = skipTags(page, at + 1);
  return page[at] === LF;
}

// [from, end) 的最後面（end ＝簽名行，或沒有簽名行時內文的結尾）是簽名檔 ⇒ 回傳它的「--」那行開始的位置，否則 end。
// 作者自己在最後幾行裡打的「--」分不出來，當成簽名檔（寧可少一張圖，也不放簽名檔的圖）；更上面的「--」是內文。
function beforeSignatureFile(page, from, end) {
  let cut = end;
  let at = end;
  for (let n = 0; n < SIGNATURE_TAIL_LINES && at > from; n++) {
    const lf = page.lastIndexOf(LF, at - 1);
    const line = Math.max(from, lf + 1);
    if (isDashes(page, skipTags(page, line))) cut = line;
    at = lf;
  }
  return cut;
}

// at 所在的那一行屬於哪一區：引文 ＝「: 」「> 」開頭（pttweb pttbbs/string.go QuotePrefixStrings），或「※ 引述」那行；
// 其他 ⇒ 內文。引文裡的簽名檔（前 MAX_SIGLINES 行裡有「: --」）⇒ null。
const QUOTED = [Buffer.from(": "), Buffer.from("&gt; ")];
const QUOTE_HEAD = Buffer.from("※ 引述");
const startsWith = (page, key, at) => page.compare(key, 0, key.length, at, Math.min(page.length, at + key.length)) === 0;
const afterQuoteMark = (page, at) => {
  const mark = QUOTED.find((q) => startsWith(page, q, at));
  return mark ? at + mark.length : -1;
};
function areaOf(page, from, at) {
  let lf = page.lastIndexOf(LF, at);
  const text = skipTags(page, Math.max(from, lf + 1));
  if (startsWith(page, QUOTE_HEAD, text)) return RANK_QUOTE;
  if (afterQuoteMark(page, text) === -1) return RANK_BODY;
  for (let n = 0; n < SIGNATURE_TAIL_LINES - 1 && lf > from; n++) {
    lf = page.lastIndexOf(LF, lf - 1);
    const mark = afterQuoteMark(page, skipTags(page, Math.max(from, lf + 1)));
    if (mark !== -1 && isDashes(page, skipTags(page, mark))) return null;
  }
  return RANK_QUOTE;
}

// 網址的 32 位元代號（FNV-1a）：記「開過了」用，比存整個網址短。
export function urlId(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) h = Math.imul(h ^ url.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// [from, end) 裡的 http(s) 連結：{ at, url }。只解碼找到的網址。
function* linksIn(page, from, end) {
  for (let i = page.indexOf(LINK_KEY, from); i !== -1 && i < end; i = page.indexOf(LINK_KEY, i + LINK_KEY.length)) {
    const start = i + HREF.length;
    const stop = page.indexOf(34, start); // "
    if (stop === -1) return;
    if (stop - start > MAX_HREF_BYTES) continue;
    const url = decodeEntities(page.toString("utf8", start, stop));
    if (/^https?:\/\//i.test(url)) yield { at: i, url };
  }
}

// 文章頁（UTF-8 bytes）→ { picture, rank, links }。依序看內文、推文、引文：
// - picture、rank：第一個有圖片連結的那區的第一張，和是哪一區（RANK_*）；沒有 ⇒ null。
// - links：[[網址, rank], …]，圖片連結輪到之前要先讀預覽圖的頁（picture 前面那幾區的其他連結），照順序，最多 LINKS_PER_READ 個。
//   不能連的（publicUrl，包括 ptt.cc）、影片檔、不用再開的（done：urlId 的陣列）跳過，換下一個。
// 整頁最多看 LINKS_SCANNED 個連結。
// 區怎麼分：
// - 內文：到第一個簽名行（※ 發信站，同 countTags）為止，沒有簽名行就到第一則推文；去掉最後的簽名檔和引文。轉錄的文章，
//   被轉錄的內容就是內文。
// - 推文：第一個簽名行之後的全部，包括作者編輯時加在推文之間的文字。內文有圖片就不找。
// 跟 countTags 一樣在 bytes 上找。
export function findLinks(bytes, done = []) {
  const page = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const from = Math.max(0, page.indexOf(MAIN_CONTENT));
  let bodyEnd = page.indexOf(SIGNATURE, from);
  if (bodyEnd === -1) bodyEnd = page.indexOf(PUSH_DIV, from);
  // 簽名行被作者刪掉、又沒有推文 ⇒ 到 main-content 結束。
  if (bodyEnd === -1) {
    const after = page.indexOf(MAIN_END, from);
    bodyEnd = after === -1 ? page.length : Math.max(from, page.lastIndexOf(CLOSE_DIV, after));
  }
  const links = { [RANK_BODY]: [], [RANK_COMMENT]: [], [RANK_QUOTE]: [] };
  const result = (picture, rank) => ({
    picture,
    rank,
    links: Object.entries(links)
      .flatMap(([r, urls]) => (rank === null || r < rank ? urls.map((u) => [u, Number(r)]) : []))
      .filter(([u], i, all) => all.findIndex(([v]) => v === u) === i)
      .slice(0, LINKS_PER_READ),
  });
  // 不是圖片的記進 links，回傳 null。
  const take = (url, rank) => {
    const picture = pictureOf(url);
    if (picture) return picture.length <= MAX_PICTURE_URL ? picture : null;
    const list = links[rank];
    if (list.length < LINKS_PER_READ && !RE_VIDEO_EXT.test(url)) {
      const u = publicUrl(url)?.href;
      if (u && u.length <= MAX_LINK_URL && !list.includes(u) && !done.includes(urlId(u))) list.push(u);
    }
    return null;
  };
  let quoted = null;
  let left = LINKS_SCANNED;
  for (const { at, url } of linksIn(page, from, beforeSignatureFile(page, from, bodyEnd))) {
    if (left-- <= 0) break;
    const area = areaOf(page, from, at);
    if (!area || (area === RANK_QUOTE && quoted)) continue;
    const picture = take(url, area);
    if (picture && area === RANK_BODY) return result(picture, area);
    quoted ??= picture;
  }
  // 推文區裡還有簽名行（轉錄的文章、把別篇整篇貼進來）⇒ 每一個前面都可能是簽名檔。
  for (let at = bodyEnd; at < page.length && left > 0; ) {
    const next = page.indexOf(SIGNATURE, at + 1);
    const end = next === -1 ? page.length : next;
    for (const { url } of linksIn(page, at, next === -1 ? end : beforeSignatureFile(page, at, end))) {
      if (left-- <= 0) break;
      const picture = take(url, RANK_COMMENT);
      if (picture) return result(picture, RANK_COMMENT);
    }
    at = end;
  }
  return result(quoted, quoted && RANK_QUOTE);
}

// 內文的重抓間隔，依本輪的發文經過時間（秒）：< 6 小時每輪（30 分鐘）、6–12 小時 60 分鐘、
// 12–18 小時 90 分鐘、18 小時以上 120 分鐘。推文增加得越來越慢，排名受影響越小。
export function detailInterval(age) {
  return age < 6 * 3600 ? ROUND_SEC : age < 12 * 3600 ? 2 * ROUND_SEC : age < 18 * 3600 ? 3 * ROUND_SEC : 4 * ROUND_SEC;
}

// 這篇本輪要不要抓內文：從沒抓過，或離上次抓（detailRound）已滿重抓間隔。爆文和其他文章一樣。
export const detailDue = (r, now, round) => r.detailRound == null || round - r.detailRound >= detailInterval(now - r.posted);

// 公式集中在這裡，調演算法只改這幾個函式和上面的常數。
export function detailNumerator({ push, boo, arrow }) {
  return push + 0.5 * arrow - 0.5 * boo - 2;
}

export function listNumerator(nrec) {
  return nrec - 2;
}

// 分數的分母，age 是發文經過的秒數（本輪開始後才發的文算 0）。
const decay = (age) => Math.pow(Math.max(0, age) / 3600 + DECAY_OFFSET, DECAY_POWER);

export function score(num, posted, now) {
  return num / decay(now - posted);
}

// 年齡 age（秒）的文章要當候選，列表推文分數至少要多少。s：這板上一輪頭條第 N 篇在本輪 now 的分數。
// s × decay(age) 是這個年齡要追上第 N 篇的分子，＋2 換回列表推文分數（listNumerator 的反函式），取 FLOOR_K 倍。
// s ≥ 0 時隨年齡遞增（不會變低）；s ≤ 0 ⇒ 都是 MIN_THRESHOLD。s ＝ Infinity ⇒ 都是 MAX_THRESHOLD（舊版的固定 11）。
export function threshold(age, s) {
  const t = Math.ceil(FLOOR_K * (s * decay(age) + 2));
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, t));
}

// 一板的兩段搜尋（ptt.cc 的 recommend:T 回傳列表推文分數 ≥ T 的文章，由新到舊）：
// - 第一段 recommend:hi（hi ＝ thr(24 小時)，門檻的最大值）往舊翻到超過 24 小時；
// - lo（＝ thr(0)，門檻的最小值）< hi ⇒ 第二段 recommend:lo 往舊翻到超過 age2 秒：門檻還低於 hi 的最大年齡
//   ＋ PASS2_SLACK_SEC。比 age2 舊的文章門檻都是 hi，第一段已經搜到。age2 ＝ 0 ⇒ 沒有第二段。
// thr(age) < hi ⟺ ceil(FLOOR_K ×（s × decay(age) ＋ 2）) ≤ hi − 1 ⟺ decay(age) ≤ ((hi − 1) / FLOOR_K − 2) / s
// （lo < hi 時 s > 0、hi ≤ MAX_THRESHOLD，夾住的上下限不影響這個不等式）。
// s 不是有限數字（舊版 job 的 boards 沒有 s）⇒ 當 Infinity：hi ＝ lo ＝ 11，跟舊版一樣只搜 recommend:11。
export function searchPlan(s) {
  const sv = Number.isFinite(s) ? s : Infinity;
  const hi = threshold(WINDOW_SEC, sv);
  const lo = threshold(0, sv);
  if (lo >= hi) return { s: sv, hi, lo: hi, age2: 0 };
  const h = Math.pow(((hi - 1) / FLOOR_K - 2) / sv, 1 / DECAY_POWER) - DECAY_OFFSET;
  return { s: sv, hi, lo, age2: Math.min(WINDOW_SEC, Math.max(0, h * 3600) + PASS2_SLACK_SEC) };
}

// 這篇（搜尋結果的一列）是不是本輪的候選文章：列表推文分數 ≥ 它在本輪 now 的年齡的門檻。
export const qualifies = (r, now, s) => r.nrec >= threshold(now - r.posted, s);

// xs 依 score 由大到小、同分保持原順序（穩定排序）的前 k 個。只要前 k 個時比整個 sort 省很多：
// Worker 上比較函式多半還沒最佳化，200 多篇整個排序約 1ms、這樣約 0.15ms（2026-12-04 本機 --jitless）。
export function topByScore(xs, k) {
  const out = [];
  if (k <= 0) return out;
  for (const x of xs) {
    if (out.length === k && x.score <= out[k - 1].score) continue;
    let i = out.length;
    while (i > 0 && out[i - 1].score < x.score) i--;
    out.splice(i, 0, x);
    if (out.length > k) out.pop();
  }
  return out;
}

// 要抓內文的文章：到期的（detailDue）爆文全部，其餘到期的依列表分數取前 top 篇（Infinity ⇒ 全部，
// 照搜尋結果的順序，不必排序）。不到期的先濾掉，所以有上限時名額由後面的補上。
export function pickDetail(rows, now, round, top = DETAIL_TOP) {
  const due = rows.filter((r) => detailDue(r, now, round));
  const bao = due.filter((r) => r.nrec >= 100);
  const others = due.filter((r) => r.nrec < 100);
  const rest = Number.isFinite(top)
    ? topByScore(others.map((r) => ({ r, score: score(listNumerator(r.nrec), r.posted, now) })), top).map((x) => x.r)
    : others;
  return [...bao, ...rest].map((r) => r.file);
}

// cands：本輪搜尋到的文章（抓過內文 ⇒ 用最後一次的內文計數，不管多久以前抓的；不跟列表分數取較大值）。
// prev：上一輪的頭條 items。回傳排好、截到 size 的 items。
// 先用小物件算分、只取前 size 篇（topByScore），再替這幾篇建完整的 item：大板 200 多篇，原本整個排序、
// 每篇都算 fileToAid、展開物件兩次，Worker 上這些程式多半還沒最佳化，是 finish 的 CPU 大宗（2026-12-04 實測）。
export function buildHeadline({ cands, prev = [], size, now }) {
  const ranked = cands.map((c) => {
    const detailed = c.detailRound != null && now - c.posted < WINDOW_SEC;
    const num = detailed ? detailNumerator(c) : listNumerator(c.nrec);
    return { c, detailed, num, score: score(num, c.posted, now) };
  });
  const seen = new Set(cands.map((c) => c.file));
  for (const p of prev) {
    if (!seen.has(p.file) && now - p.posted >= WINDOW_SEC) ranked.push({ p, score: score(p.num, p.posted, now) });
  }
  return topByScore(ranked, size).map(({ c, p, detailed, num, score: s }, n) =>
    p
      ? { ...p, cached: true, score: s, rank: n + 1 }
      : {
          file: c.file,
          aid: fileToAid(c.file),
          title: c.title,
          author: c.author,
          posted: c.posted,
          nrec: c.nrec,
          push: detailed ? c.push : null,
          boo: detailed ? c.boo : null,
          arrow: detailed ? c.arrow : null,
          num,
          detailed,
          score: s,
          rank: n + 1,
          // 沒有圖片就不帶這個欄位。超過 24 小時沿用快取的 item 照樣帶著（上面的 {...p}）。
          ...(c.picture && { picture: c.picture }),
        },
  );
}

// 資料庫大小 size（bytes，D1 的 meta.size_after；不知道 ⇒ 當沒超過）時，每輪紀錄留幾秒。只看目前的大小、不記狀態：
// 大小停在哪裡，留的時間就固定在對應的長度，不會一輪一輪越刪越多。
export function recordKeepSec(size) {
  if (!(size > RECORD_SHRINK_BYTES)) return RECORD_KEEP_SEC;
  return Math.floor(RECORD_KEEP_SEC * Math.max(0, (RECORD_STOP_BYTES - size) / (RECORD_STOP_BYTES - RECORD_SHRINK_BYTES)));
}

// 一板一輪的紀錄（history 表的 v；欄位說明見 docs/ptt-headlines.md「每輪紀錄」）。items：buildHeadline 的結果。
// c：全部候選文章，內文計數的年齡以輪計（0 ＝本輪抓的，沒抓過 ⇒ 計數和年齡都是 null）。
// h：頭條的順序。≥ 0 是 c 的第幾篇；負數是超過 24 小時、沿用舊分子的文章：-1 是 x 的第 0 篇、-2 是第 1 篇……
export function historyOf({ cands, items, nuser, size, s, round, now }) {
  const at = new Map(cands.map((c, i) => [c.file, i]));
  const x = [];
  const h = items.map((it) => {
    if (!it.cached) return at.get(it.file);
    x.push([it.file, it.num, it.title]);
    return -x.length;
  });
  const c = cands.map((r) => [r.file, r.nrec, r.push, r.boo, r.arrow, r.detailRound == null ? null : (round - r.detailRound) / ROUND_SEC, r.title]);
  return { t: now, n: nuser, z: size, s: s ?? null, c, h, x };
}

// 板名只有英數字和 _-. ，小寫、逗號隔開。
export const jpttUrl = (boards) => `${JPTT_URL}?boards=${boards.map((b) => encodeURIComponent(b.toLowerCase())).join(",")}&androidAppVersion=315`;

// coverStory 的回應（陣列）→ { 板: [[aid, 推文數, createdAt, 標題], …]（照 JPTT 的順序）；回應裡沒有這板 ⇒ null，JPTT 沒有它的頭條 }。
// 一板一段：title 的 itemKey 是「板名小寫＋Hot」，後面接 article／articleSmall，或 expandableItem（文章在它的 items 裡）。
// 回應另外會有沒要的段，略過。
export function parseCoverStory(data, boards) {
  if (!Array.isArray(data)) throw new JpttError("回應不是陣列");
  const out = Object.fromEntries(boards.map((b) => [b, null]));
  const byKey = new Map(boards.map((b) => [`${b.toLowerCase()}Hot`, b]));
  let list = null;
  const add = (a) => {
    if (a?.itemType === "article" || a?.itemType === "articleSmall") list.push([a.aid ?? null, a.push ?? null, a.createdAt ?? null, a.title ?? null]);
  };
  for (const it of data) {
    if (it?.itemType === "title") {
      const b = byKey.get(it.itemKey);
      list = b === undefined ? null : (out[b] ??= []);
    } else if (list && it?.itemType === "expandableItem") (it.items ?? []).forEach(add);
    else if (list) add(it);
  }
  return out;
}

export const searchUrl = (board, page, min) => `${PTT}/bbs/${board}/search?page=${page}&q=recommend%3A${min}`;
export const articleUrl = (board, file) => `${PTT}/bbs/${board}/${file}.html`;

// ---- task ----
// 每個 handler 回傳 { ops, next, append }：ops 交給 store.commit，next 放到 queue 最前面
// （同一板的後續步驟先做完），append 放到最後。handler 不直接改 job.queue，失敗時才能原樣重試。

export class HttpError extends Error {
  constructor(url, status) {
    super(`HTTP ${status} ${url}`);
    this.status = status;
  }
}

// JPTT 的錯誤。message 會進 log、job.errors 和 /api/status，只能是這裡寫的固定文字：fetch 或 JSON.parse 丟的錯
// 訊息可能帶著 header（金鑰）或回應內容，所以只取它的 name（jpttFailed）。
class JpttError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const HANDLERS = {
  // 檢討上個月的名單（reviewBoards），排在新一輪的 hot 前面，所以這一輪就用新的名單。store 一次寫好結果和名單的變動；
  // 已經有這個月的結果（上一個 child 寫完就被中止，或退回舊版又重新部署）⇒ 不重做。
  // 失敗不重試、不擋頭條：這一輪用原本的名單，下一輪再檢討（job.reviewed 沒有記下）。
  async review({ month }, { store, job, rowsRead, log }) {
    const { done, days, rows } = await store.reviewData(month);
    rowsRead(rows.length);
    if (!done) {
      const v = reviewBoards({ month, days, rows, at: job.now });
      await store.saveReview(v);
      log(`檢討 ${month} 的名單：${v.state}，${days} 天，加入 ${v.in.length}、移除 ${v.out.length}`);
    }
    job.reviewed = month;
    return {};
  },

  // history：hotboards.html 重試 MAX_TRIES 次都失敗之後（giveUp）的 hot，不抓列表、人氣只用紀錄裡的。
  async hot({ history }, { get, store, job, read, rowsRead }) {
    let all = [];
    if (!history) {
      const res = await get(HOT_URL);
      if (!res.ok) throw new HttpError(HOT_URL, res.status);
      const html = await res.text();
      read(html.length * 2);
      all = parseHotboards(html);
      if (!all.length) throw new Error("hotboards.html 解析不到看板");
    }
    const current = new Map(all.map((b) => [b.board, b]));
    const nuser = Object.fromEntries(all.map((b) => [b.board, b.nuser]));
    // 一次 D1：名單上每一板 24 小時內（含本輪列表）的最高人氣、最後一次的人氣、上一輪頭條的大小和人氣，以及上一輪頭條的
    // 第 N 篇（N ＝本輪的頭條大小）。本輪的人氣在這次 flush 才寫進 D1（ops）。
    const rows = await store.hotBoards(nuser, job.slot - HISTORY_SEC);
    rowsRead(rows.length);
    // s：第 N 篇用本輪 now 重算的分數（searchPlan／threshold 用）。沒有第 N 篇 ⇒ 0（門檻都是 2）。
    const sOf = (r) => (Number.isFinite(r.num) && Number.isFinite(r.posted) ? score(r.num, r.posted, job.now) : 0);
    const boards = rows
      .map((r) => {
        const b = current.get(r.board);
        // 人氣：本輪列表上的；不在列表上 ⇒ 紀錄裡最後一次的，再沒有 ⇒ 上一輪頭條的。cls／title 只有列表上的板有（headline 沿用舊的）。
        // 24 小時內沒有紀錄（peak 是 null）⇒ 頭條大小沿用上一輪的。
        const size = r.peak == null ? Math.max(1, r.size ?? 1) : headlineSize(r.peak);
        return { board: r.board, peak: r.peak ?? -1, size, nuser: b?.nuser ?? r.last ?? r.nuser ?? 0, cls: b?.cls, title: b?.title, s: sOf(r) };
      })
      .sort((a, b) => b.peak - a.peak || b.nuser - a.nuser || (a.board < b.board ? -1 : 1));
    job.boards = Object.fromEntries(boards.map(({ board, peak: _p, ...b }) => [board, b]));
    if (!boards.length) {
      // 名單是空的（board_set 沒有資料）⇒ 本輪結束，頭條不動。
      job.errors.push({ task: { t: "hot" }, error: "名單（board_set）是空的", at: job.now * 1000 });
      return {};
    }
    const listed = boards.filter((b) => current.has(b.board));
    return {
      // 兩個 op 在同一個 batch 寫：被中止、重做的 hot 不會把一輪算成兩輪。
      ops: history
        ? []
        : [
            { type: "popularity", slot: job.slot, nuser: Object.fromEntries(listed.map((b) => [b.board, b.nuser])) },
            { type: "popularityDay", day: taiwanDay(job.slot), slot: job.slot, peaks: nuser },
          ],
      append: [...boards.map((b) => ({ t: "search", b: b.board, p: 1 })), { t: "publish" }],
    };
  },

  // 第 pass 段的第 p 頁（searchPlan）。rows：這板到目前為止存了幾列（兩段合計），交給 pick 估 CPU。
  // 只存 24 小時（第二段：age2）內、列表推文分數 ≥ 門檻（qualifies）的列：門檻只看 s 和本輪的 now，
  // 在這裡濾跟在 pick／finish 濾結果一樣，但 seen 存的 JSON 和 pick／finish 每次要解析的列都少了。
  async search({ b, p, pass = 1, rows = 0 }, { get, job, read }) {
    const plan = searchPlan(job.boards[b]?.s);
    const url = searchUrl(b, p, pass === 2 ? plan.lo : plan.hi);
    const res = await get(url);
    // pick／finish 帶著列數，tick 開始前才估得到它們的 CPU（predictCost）。404 ＝沒有（更多）結果，也算搜到了。
    if (res.status === 404) {
      delete job.failStreak;
      return { next: [afterSearch(b, pass, rows, plan)] };
    }
    if (!res.ok) throw new HttpError(url, res.status);
    const html = await res.text();
    read(html.length * 2);
    if (!html.includes(SEARCH_PAGE_MARK)) throw new Error(`不是搜尋結果頁（可能在維護）：${url}`);
    // 這板搜到了：連續失敗的板數歸零（OUTAGE_BOARDS）。
    delete job.failStreak;
    const { rows: found, hasOlder } = parseSearch(html);
    const cutoff = job.now - (pass === 2 ? plan.age2 : WINDOW_SEC);
    const fresh = found.filter((r) => r.posted > cutoff);
    const keep = fresh.filter((r) => qualifies(r, job.now, plan.s));
    const more = hasOlder && found.length > 0 && fresh.length === found.length && p < MAX_SEARCH_PAGES;
    const total = rows + keep.length;
    return {
      // 一頁一個 op（store 存成一列，第二段的頁碼加 PASS2_PAGE）：同一頁重試會蓋掉，不會重複。
      ops: keep.length ? [{ type: "seen", board: b, page: pass === 2 ? PASS2_PAGE + p : p, round: job.slot, rows: keep }] : [],
      next: [more ? searchTask(b, p + 1, pass, total) : afterSearch(b, pass, total, plan)],
    };
  },

  // ops：還沒寫進 D1 的寫入（tick 的 READING），跟讀取放在同一個 batch。
  async pick({ b }, { store, job, rowsRead, ops }) {
    const { cands, entries } = candidatesOf(await store.candidates(b, job.slot, ops), job, b);
    const n = cands.length + entries;
    rowsRead(n);
    // 本輪內文頁掛了（detailFailed）⇒ 不抓，直接 finish。
    const files = job.detailOff ? [] : pickDetail(cands, job.now, job.slot);
    // finish 讀的列數 ＝ pick 讀到的 ＋ 這輪新增的內文列（從沒抓過的文章；內文頁 404 也會多一列）。
    const picked = new Set(files);
    const added = cands.filter((c) => c.detailRound == null && picked.has(c.file)).length;
    // detail 帶著推文數 n，tick 開始前估得到內文頁多大（predictCost）；done 是這篇不用再開的連結。
    const byFile = new Map(cands.map((c) => [c.file, c]));
    return { next: [...files.map((f) => ({ t: "detail", b, f, n: commentsOf(byFile.get(f)), ...(byFile.get(f).done && { done: byFile.get(f).done }) })), { t: "finish", b, n: n + added }] };
  },

  // 文章的圖片另外記在 job.pics[板][檔名]：counts 的格式不動，部署後又退回舊版時，舊版才不會把網址當成「哪一輪抓的」。
  // 抓到的計數先記在 job.counts[板][檔名]（[推, 噓, →]；被刪了 ⇒ 0），不寫 D1：這板 finish 時一次寫進
  // detail_board 的一列（一板一列，不是一篇一列）。job 照常每幾個 task 寫一次，child 被中止時重做的跟以前一樣。
  // 從哪一區來的記在 job.ranks（也分開放：舊版把 job.pics 的值當網址），比它優先的連結記在 job.links（finish 要用時才讀）。
  async detail({ b, f, done }, { get, job, read }) {
    const url = articleUrl(b, f);
    const res = await get(url);
    // 被刪了 ⇒ 本輪的 candidates 不算這篇（finish 不放進頭條）。
    if (res.status === 404) {
      delete job.detailFails;
      countsOf(job, b)[f] = 0;
      return {};
    }
    if (!res.ok) throw new HttpError(url, res.status);
    const bytes = new Uint8Array(await res.arrayBuffer());
    read(bytes.byteLength);
    delete job.detailFails;
    const { push, boo, arrow } = countTags(bytes);
    countsOf(job, b)[f] = [push, boo, arrow];
    const { picture, rank, links } = findLinks(bytes, done);
    if (picture) {
      ((job.pics ??= {})[b] ??= {})[f] = picture;
      ((job.ranks ??= {})[b] ??= {})[f] = rank;
    }
    if (links.length) ((job.links ??= {})[b] ??= {})[f] = links;
    return {};
  },

  // 寫這板的內文計數（D1 那列疊上本輪 job.counts 裡的，只留發文在 24 小時內的），清掉 job.counts[b]：兩個在同一次
  // flush 寫進 D1（寫入在前、job 在後）。這板本輪沒抓到內文 ⇒ 不寫（那列沒變）。
  // 同一次 flush 也寫這板本輪的紀錄（history）。搜尋整個失敗的板沒有 finish ⇒ 本輪沒有紀錄。
  // 頭條裡有文章要讀連到的網頁 ⇒ 先不寫任何東西，排 news 和第二次 finish（looked）：同樣的資料和 now，排出來一樣，
  // 圖片跟頭條一起寫。
  // 一篇都沒有 ⇒ 照樣寫一份空的頭條：名單上的板 API 都要列出來（看板標題留著）。
  async finish({ b, n, looked }, { store, job, rowsRead, cpu, ops, clock }) {
    const { nuser, size, cls, title, s } = job.boards[b];
    // 還沒寫進 D1 的寫入、candidates 和上一輪頭條一次（一個 D1 呼叫）。
    const data = await store.finishData(b, job.slot, ops);
    const { cands, entries, merged } = candidatesOf(data, job, b);
    rowsRead(cands.length + entries);
    const items = buildHeadline({ cands, prev: data.prev, size, now: job.now });
    const links = looked ? [] : linksToOpen({ items, cands, prev: data.prev, job });
    if (links.length) {
      (job.news ??= {})[b] = { at: clock(), ms: 0, runs: 0, log: [] };
      return { next: [{ t: "news", b, links }, { t: "finish", b, n, looked: true }] };
    }
    const out = [{ type: "headline", board: b, nuser, size, cls, title, round: job.slot, updated: job.now, items }];
    if (job.news?.[b] || Object.values(job.counts?.[b] ?? {}).some(Array.isArray)) {
      const floor = detailFloor(job.slot);
      const keep = Object.fromEntries(Object.entries(merged).filter(([f]) => f >= floor));
      out.push({ type: "detailBoard", board: b, round: job.slot, entries: keep });
    }
    cpu(RECORD_CAND_MS * cands.length);
    out.push({ type: "history", board: b, round: job.slot, v: { ...historyOf({ cands, items, nuser, size, s, round: job.slot, now: job.now }), ...lookupsOf({ items, cands, news: job.news?.[b], now: clock() }) } });
    for (const k of PER_BOARD) if (job[k]) delete job[k][b];
    // 本輪做完的板：publish 只替它們抓 JPTT。
    job.boards[b].done = true;
    return { ops: out };
  },

  // 讀這板頭條文章連到的網頁的預覽圖，自己一個 child（SOLO）。links：[[檔名, [[網址, 區, 失敗過幾次], …]], …]。
  // 一次讀前面 NEWS_PER_CHILD 篇，每篇照順序開到有圖為止；這次沒開完的排到最後，下一個 child 接著，直到全部開完，或這板、
  // 這一輪的時間用完。結果都在 job.news[板].log（一頁一筆，lookupsOf），第二次 finish 併進內文計數。
  // 失敗不重試、不停下這一分鐘：頭條不等它。
  async news({ b, links }, { lookup, job, log }) {
    const news = job.news?.[b];
    if (!news || job.newsMs >= NEWS_ROUND_MS || news.ms >= NEWS_BOARD_MS) return {};
    // 本輪開過的網址（跨板）：別篇連到同一頁不再開。
    const opened = (job.opened ??= {});
    const now = links.slice(0, NEWS_PER_CHILD);
    const { results, requests, bytes, ms } = await lookup(now.map(([, l]) => l.map(([url]) => url)), (url) => opened[urlId(url)]);
    news.ms += ms;
    news.runs++;
    const rest = links.slice(NEWS_PER_CHILD);
    const failed = [];
    let found = 0;
    let pages = 0;
    now.forEach(([f, l], i) => {
      const read = results[i];
      read.forEach((p, n) => {
        const [url, rank, tries = 0] = l[n];
        const state = p.picture ? FOUND : p.error ? FAILED : NOTHING;
        opened[urlId(url)] ??= p.picture ? { picture: p.picture } : p.error ? { error: p.error } : { why: p.why };
        news.log.push([f, url, rank, state, p.picture ?? p.error ?? p.why, tries + 1, ...(p.reused ? [] : [p.ms, Math.round(p.bytes / 1000), ...(p.host ? [p.host] : [])])]);
        if (p.reused) return;
        pages++;
        if (state === FOUND) found++;
        if (state === FAILED) failed.push(`${new URL(url).hostname} ${p.error}`);
      });
      if (read.length < l.length && !read.at(-1)?.picture) rest.push([f, l.slice(read.length)]);
    });
    log(
      `圖片：${b} ${now.length} 篇，讀 ${pages} 頁：有圖 ${found}、沒有圖 ${pages - found - failed.length}、失敗 ${failed.length}，還有 ${rest.length} 篇，` +
        `${ms} ms、${requests} 個請求、${Math.round(bytes / 1000)} KB${failed.length ? `（${failed.join("；")}）` : ""}`,
    );
    return rest.length ? { next: [{ t: "news", b, links: rest }] } : {};
  },

  // 收掉本輪沒處理的板（不在名單上）的頭條、別輪的搜尋頁、24 小時沒再寫的板的內文計數
  // （那板的文章都已超過 24 小時，不會再用）、超過 HISTORY_SEC 的人氣紀錄，和太舊的每輪紀錄（recordKeepSec）。
  // keep：本輪處理的板。搜尋整個失敗的板沒有 finish，頭條還是上一輪的（round 不是本輪），靠 keep 留下來。
  // job.counts 裡還有的（finish 放棄了的板）照樣寫進那板的列（detailPatch：只加不刪），下一輪不重抓，
  // 跟以前一篇一列、抓到就寫的時候一樣。
  // 整點開始的一輪最後排 JPTT 的請求（有金鑰、沒有暫停時）：頭條和清理都先做完，不等它。job.finishedAt 等 JPTT 也做完才設。
  async publish(_task, { job, dbSize, log, jptt, clock }) {
    const keepSec = recordKeepSec(dbSize);
    if (keepSec < RECORD_KEEP_SEC) log(`資料庫 ${Math.round(dbSize / 1e6)} MB，每輪紀錄只留 ${(keepSec / 86400).toFixed(1)} 天`);
    const left = Object.entries(job.counts ?? {}).flatMap(([b, counts]) => {
      const entries = Object.fromEntries(Object.entries(counts).flatMap(([f, c]) => (Array.isArray(c) ? [[f, entryOf(c, job.slot, foundIn(job, b, f))]] : [])));
      return Object.keys(entries).length ? [{ type: "detailPatch", board: b, round: job.slot, entries }] : [];
    });
    for (const k of PER_BOARD) delete job[k];
    return {
      ops: [
        ...left,
        {
          type: "prune",
          round: job.slot,
          keep: Object.keys(job.boards),
          detailBefore: job.slot - DETAIL_KEEP_SEC,
          historyBefore: job.slot - HISTORY_SEC,
        },
        { type: "pruneRecords", before: job.slot - keepSec },
      ],
      append: jptt && job.slot % JPTT_EVERY_SEC === 0 && !(job.jpttPausedUntil > clock()) ? jpttTasks(job) : [],
    };
  },

  // 一次請求、一列紀錄（part：本輪的第幾次請求）。金鑰在 tick 的 jptt 裡，這裡拿不到。
  async jptt({ part, boards }, { jptt, job, read, clock }) {
    // 一輪中間拿掉了金鑰：不抓。
    if (!jptt) return {};
    const t = Math.floor(clock() / 1000);
    const res = await jptt(jpttUrl(boards));
    if (!res.ok) throw new JpttError(`HTTP ${res.status}`, res.status);
    const text = await res.text();
    read(text.length * 2);
    return { ops: [{ type: "historyJptt", round: job.slot, part, v: { t, b: parseCoverStory(JSON.parse(text), boards) } }] };
  },
};

// 本輪做完 finish 的板，每 JPTT_BOARDS 板一個請求。
function jpttTasks(job) {
  const boards = Object.keys(job.boards).filter((b) => job.boards[b].done);
  const out = [];
  for (let i = 0; i < boards.length; i += JPTT_BOARDS) out.push({ t: "jptt", part: out.length + 1, boards: boards.slice(i, i + JPTT_BOARDS) });
  return out;
}

// job 裡本輪這板還沒寫進 detail_board 的東西：finish 寫完就清掉這板的，publish 全部清掉。
const PER_BOARD = ["counts", "pics", "ranks", "links", "news"];
// 開一頁的結果（job.news[板].log 的第 4 欄）：有圖；開了但沒有圖，不再開；沒開成，之後的輪次再試。
const FOUND = 1;
const NOTHING = 0;
const FAILED = -1;

// 這板本輪開其他網頁的紀錄，放在 history 的 p（scripts/lookup-stats.mjs 讀它統計）；沒有開、也沒有等著開的 ⇒ 不帶。
// ms：頭條因此晚了多久寫；runs：用了幾個 child；left：頭條裡還有連結一次都沒開過的文章數；
// l：每一頁 [檔名, 網址, 區（RANK_*）, FOUND／NOTHING／FAILED, 圖片網址或原因, 第幾次試, 花幾 ms, 讀幾 KB, 最後的 host（轉到別的網站才有）]，
// 照開的順序。本輪別篇開過、直接用它的結果的，沒有最後三欄。
function lookupsOf({ items, cands, news, now }) {
  const waiting = new Set(cands.filter((c) => c.links?.some(([, , tries]) => !tries)).map((c) => c.file));
  const left = items.filter((i) => waiting.has(i.file)).length;
  if (!news && !left) return {};
  return { p: { ms: news ? now - news.at : 0, runs: news?.runs ?? 0, left, l: news?.log ?? [] } };
}

// 頭條 items 裡要讀連到的網頁的文章（還沒有圖片，或圖片前面的區還有連結沒讀到）：[[檔名, 連結], …]，給 news task。
// 新上頭條的全部、排前面；上一輪（prev）就在的本輪最多 NEWS_BACKLOG 篇（job.newsOld 跨板累計）。
// 一篇的連結：沒開過的先、失敗過的後，各自照順序。本輪的時間用完了 ⇒ 都不讀。
function linksToOpen({ items, cands, prev, job }) {
  if (job.newsMs >= NEWS_ROUND_MS) return [];
  const linksOf = new Map(cands.filter((c) => c.links).map((c) => [c.file, [...c.links].sort((a, b) => !!a[2] - !!b[2])]));
  const wanted = items.filter((i) => linksOf.has(i.file));
  if (!wanted.length) return [];
  const before = new Set(prev.map((p) => p.file));
  const old = wanted.filter((i) => before.has(i.file)).slice(0, NEWS_BACKLOG - (job.newsOld ?? 0));
  job.newsOld = (job.newsOld ?? 0) + old.length;
  return [...wanted.filter((i) => !before.has(i.file)), ...old].map((i) => [i.file, linksOf.get(i.file)]);
}

// job.counts[b]（沒有就建；舊版開始的一輪沒有 job.counts）。
const countsOf = (job, b) => ((job.counts ??= {})[b] ??= {});

// 搜尋頁＋內文計數合成 candidates。列表翻頁時有新文章擠進來，同一篇可能出現在
// 相鄰兩頁，也可能兩段搜尋（searchPlan）都搜到 ⇒ 依 file 去重，留後面那頁（較晚抓的，nrec 較新；
// 第二段的頁碼加 PASS2_PAGE，排在第一段之後）。gone（本輪內文頁 404）的不算。
// entries：見 entryOf。links、done 有才帶。search 只存合格（qualifies）的列，這裡不再濾門檻。
export function mergeCandidates(pages, entries, gone = new Set()) {
  const out = new Map();
  for (const rows of pages) {
    for (const r of rows) {
      if (gone.has(r.file)) continue;
      const d = entries[r.file];
      const c = {
        file: r.file,
        title: r.title,
        author: r.author,
        posted: r.posted,
        nrec: r.nrec,
        push: d?.[0] ?? null,
        boo: d?.[1] ?? null,
        arrow: d?.[2] ?? null,
        detailRound: d?.[3] ?? null,
      };
      if (d?.[4]) c.picture = d[4];
      if (d?.[6]?.length) c.links = d[6];
      if (d?.[7]) c.done = d[7];
      out.set(r.file, c);
    }
  }
  return [...out.values()];
}

// detail_board 裡一篇的值：[推, 噓, →, 哪一輪抓的, 圖片網址, 哪一區（RANK_*）, 連結, 不用再開的]，後面沒有的不留位置。
// - 沒有圖片、後面還有 ⇒ 圖片是 null（舊版當沒有圖片）、區是 0。
// - 連結：還要開的 [[網址, 哪一區, 失敗過幾次（有才有）], …]，只留比圖片優先的區的；沒有圖片 ⇒ 全部。
// - 不用再開的：開了沒有圖、或失敗滿 NEWS_TRIES 次的網址（urlId），重讀內文時跳過它們。內文區有圖片了 ⇒ 不留。
// - 以前的版本存的只有 4 個（沒有圖片），或 5 個：圖片不知道是哪一區，可能來自引文或簽名檔 ⇒ 下次重讀時整個換掉。
function entryOf([push, boo, arrow], round, { picture, rank, links = [], done = [] } = {}) {
  const better = links.filter(([, r]) => !picture || r < rank);
  const tail = [picture ?? null, picture ? rank : 0, better, picture && rank === RANK_BODY ? [] : done];
  while (tail.length && !(Array.isArray(tail.at(-1)) ? tail.at(-1).length : tail.at(-1))) tail.pop();
  return [push, boo, arrow, round, ...tail];
}
// 本輪讀文章頁找到的（detail 記在 job 的）。
const foundIn = (job, b, f) => ({ picture: job.pics?.[b]?.[f], rank: job.ranks?.[b]?.[f], links: job.links?.[b]?.[f] ?? [] });

// D1 讀到的這板（store.candidates／finishData：{ pages, entries }）疊上本輪還在 job.counts[b] 的計數（還沒 finish
// 的；一般只有 finish 時有，pick 時只有 child 被中止、重做的時候才有），合成 candidates。
// 回傳 { cands, entries（讀到幾篇的內文計數，CPU 估計用）, merged（疊好的，finish 寫回 D1）}。
// 圖片找到過就不換，除非本輪找到的那區比較優先（rank 比較小）；D1 裡不知道哪一區的（以前的版本存的）一律用本輪的。
// 連結用本輪讀到的，同一個網址沿用試過幾次。最後疊上本輪讀連到的網頁的結果（job.news）。
// 本輪 404 的不算進 candidates，D1 裡舊的計數照樣留著（以前一篇一列時，gone_round 也不清掉內文計數；
// 被刪的文章也不會再出現在搜尋結果）。
function candidatesOf({ pages, entries }, job, b) {
  const merged = { ...entries };
  const gone = new Set();
  for (const [f, c] of Object.entries(job.counts?.[b] ?? {})) {
    if (Array.isArray(c)) {
      const [, , , , picture, rank, links = [], done] = entries[f] ?? [];
      const found = foundIn(job, b, f);
      if (picture && rank && !(found.rank < rank)) Object.assign(found, { picture, rank });
      merged[f] = entryOf(c, job.slot, { ...found, links: found.links.map(([url, r]) => [url, r, ...(links.find((l) => l[0] === url)?.slice(2) ?? [])]), done });
    } else gone.add(f);
  }
  for (const [f, url, , state, picture] of job.news?.[b]?.log ?? []) {
    const e = merged[f];
    const link = e?.[6]?.find((l) => l[0] === url);
    if (!link) continue;
    const [push, boo, arrow, round, old, rank, links, done = []] = e;
    const tries = (link[2] ?? 0) + 1;
    const others = links.filter((l) => l !== link);
    const now =
      state === FOUND
        ? { picture, rank: link[1], links: others, done }
        : state === FAILED && tries < NEWS_TRIES
          ? { picture: old, rank, links: links.map((l) => (l === link ? [url, link[1], tries] : l)), done }
          : { picture: old, rank, links: others, done: [...done, urlId(url)] };
    merged[f] = entryOf([push, boo, arrow], round, now);
  }
  return { cands: mergeCandidates(pages, merged, gone), entries: Object.keys(entries).length, merged };
}

const searchTask = (b, p, pass, rows) => (pass === 2 ? { t: "search", b, p, pass, rows } : { t: "search", b, p, rows });

// 一段搜尋翻完之後：第一段 ⇒ 有第二段就接著搜，否則 pick；第二段 ⇒ pick。
const afterSearch = (b, pass, rows, plan) => (pass === 1 && plan.age2 > 0 ? searchTask(b, 1, 2, rows) : { t: "pick", b, rows });

// 某個 task 重試 MAX_TRIES 次仍失敗時：
// - hot：改用只看人氣紀錄的 hot（{ t: "hot", history: true }），它再失敗（D1）⇒ 本輪結束，保留上一輪頭條。
// - review：下一輪再檢討。
// - search：用已搜到的部分繼續（第一段失敗照樣做第二段）。但這板一頁都沒搜到（第一段的第 1 頁失敗，
//   而且沒有第二段、或第二段的第 1 頁也失敗：failed）⇒ 不 pick／finish，頭條留著上一輪的（publish 的 keep），下一輪再試。
//   搜到了但沒有合格的文章不算失敗，照常 finish。連續 OUTAGE_BOARDS 板這樣失敗 ⇒ 拿掉本輪其餘的搜尋（那些板
//   同樣保留上一輪頭條），記一筆 job.errors，這一輪接著 publish。下一輪照常全部再試。
// - news：這幾篇的第一個連結算失敗一次，本輪不再讀它們；其他篇照常。
// - 其他直接略過（detail 略過 ⇒ 該篇用最後一次的內文計數，沒抓過就用列表分數；連續幾篇都失敗見 detailFailed）。
// at：記進 job.errors 的時間。
function giveUp(task, job, at) {
  if (task.t === "hot") return task.history ? [] : [{ t: "hot", history: true }];
  if (task.t === "news") {
    for (const [f, [[url, rank, tries = 0]]] of task.links.slice(0, NEWS_PER_CHILD)) job.news?.[task.b]?.log.push([f, url, rank, FAILED, "killed", tries + 1]);
    const links = task.links.slice(NEWS_PER_CHILD);
    return links.length ? [{ t: "news", b: task.b, links }] : [];
  }
  if (task.t !== "search") return [];
  const pass = task.pass ?? 1;
  const next = afterSearch(task.b, pass, task.rows ?? 0, searchPlan(job.boards[task.b]?.s));
  const none = task.p === 1 && (pass === 1 || task.failed === true);
  if (!none) return [next];
  if (next.t === "search") return [{ ...next, failed: true }];
  job.failStreak = (job.failStreak ?? 0) + 1;
  if (job.failStreak >= OUTAGE_BOARDS) {
    // 一板做完才輪到下一板，所以 queue 裡剩下的 search 都是還沒碰過的板。
    const skipped = job.queue.filter((t) => t.t === "search").map((t) => t.b);
    // 原地改（呼叫端拿著 job.queue 這個陣列接著 unshift）。
    job.queue.splice(0, job.queue.length, ...job.queue.filter((t) => t.t !== "search"));
    delete job.failStreak;
    if (skipped.length)
      job.errors.push({
        task: { t: "outage", boards: skipped },
        error: `連續 ${OUTAGE_BOARDS} 板搜尋整個失敗（ptt.cc 可能掛了），本輪其餘 ${skipped.length} 板不搜、保留上一輪頭條`,
        at,
      });
  }
  return [];
}

// 一篇內文重試 MAX_TRIES 次都失敗。連續 OUTAGE_ARTICLES 篇 ⇒ 本輪不再抓內文（job.detailOff：pick 不排 detail）、
// 拿掉 queue 裡剩下的 detail，記一筆 job.errors。沒抓的文章用最後一次的內文計數排名，從沒抓過的用列表分數。
// child 在 detail 上被中止（MAX_KILLS）不是 ptt.cc 失敗，不走這裡、不影響計數。
function detailFailed(job, at) {
  job.detailFails = (job.detailFails ?? 0) + 1;
  if (job.detailFails < OUTAGE_ARTICLES) return;
  delete job.detailFails;
  job.detailOff = true;
  const rest = job.queue.filter((t) => t.t !== "detail");
  const skipped = job.queue.length - rest.length;
  job.queue.splice(0, job.queue.length, ...rest);
  job.errors.push({
    task: { t: "detailOutage", skipped },
    error: `連續 ${OUTAGE_ARTICLES} 篇內文都失敗（ptt.cc 可能在維護），本輪不再抓內文（這板剩 ${skipped} 篇），用已有的計數排名`,
    at,
  });
}

// JPTT 的請求失敗：拿掉本輪剩下的 JPTT、記一筆 job.errors，不重試。被拒絕（401／403／429）⇒ 記下暫停到什麼時候
// （job.jpttPausedUntil，開新一輪時帶到新的 job）。回傳記下的錯誤訊息。
function jpttFailed(job, part, e, at) {
  const error = e instanceof JpttError ? e.message : e.name;
  job.queue.splice(0, job.queue.length, ...job.queue.filter((t) => t.t !== "jptt"));
  job.errors.push({ task: { t: "jptt", part }, error, at });
  if ([401, 403, 429].includes(e.status)) job.jpttPausedUntil = at + JPTT_PAUSE_MS;
  return error;
}

const FETCHING = new Set(["hot", "search", "detail"]);
// 自己一個 child 的 task：請求的不是 ptt.cc，前面的寫入先進 D1，不等它；它的 CPU 也不會連累排名的 task。
const SOLO = new Set(["jptt", "news"]);

// 內文頁（解碼後）的大小：2026-12-06 實抓 68 頁，約 10,000 B ＋ 每則推文（推＋噓＋→）245 B（R² 0.99，
// 推文數取 D1 存的內文計數）；看過最大的約 360 KB。
export const PAGE_BASE_BYTES = 10_000;
export const PAGE_BYTES_PER_COMMENT = 245;
export const pageBytes = (n) => PAGE_BASE_BYTES + PAGE_BYTES_PER_COMMENT * n;

// pick 給 detail 的推文數：抓過內文 ⇒ 上次的 推＋噓＋→；沒抓過 ⇒ 列表推文分數當下限（爆 ＝ 100）。
export function commentsOf(c) {
  if (!c) return 0;
  return Math.max(0, c.detailRound != null ? (c.push ?? 0) + (c.boo ?? 0) + (c.arrow ?? 0) : c.nrec);
}

// task 開始前估它的 CPU（ms）：開始前的 flush（needFlush：小心模式每個 task 前寫一次 job）＋
// - finish 另外加上寫紀錄的 CPU（RECORD_CAND_MS × 候選文章數；n 是候選文章＋內文計數，候選文章約一半）。
// - pick／finish：handler 的 1 次 D1 ＋ 讀到的列數（搜尋結果＋內文計數）。還沒寫進 D1 的寫入（前面 task 的 ops）跟這次
//   讀取在同一個 batch（不先 flush、不多一次 D1）。pick 用 search 存的列數 × 2：每篇候選文章
//   大多有一筆內文計數（到期的都抓、留 24 小時；2026-12-16 起一板一列，「列數」算的是裡面的篇數，
//   解析一篇的 JSON 跟以前讀一列差不多）；兩段都搜到的文章在兩段各存一列，都算（多估一點）。
//   舊版 job 的 pick 只帶頁數 ⇒ 頁數 × 20 × 2。finish 用 pick 交給它的列數（舊版 job 只算了搜尋結果，沒帶的當 0）。
// - detail：fetch ＋ 讀內文頁（pageBytes(n)，n 是 pick 給的推文數；舊版 job 沒帶的當 0）。大的爆文頁不會在
//   預算快用完時才開始，留給下一個 child（有完整的預算；不是第一個的 child 一定至少做一個 task）。
// - hot：fetch ＋ 讀 hotboards.html（HOT_PAGE_BYTES；history 的 hot 不抓）＋ 讀人氣紀錄和上一輪頭條第 N 篇的
//   1 次 D1（hotBoards）＋ HOT_BOARDS 列（還不知道有幾板）＋ HOT_CPU_MS（實際比單位成本多的）。一輪只有 1 個 hot，
//   而且是每輪開頭自己一個 child（WARMUP_TASKS）。本輪人氣的寫入是收尾 flush 的 batch 裡多一個語句，不多一次 D1。
// - review：讀、寫各 1 次 D1 ＋ 讀到的列數。
// - news：每篇一頁、一個請求 ＋ 讀 NEWS_PAGE_BYTES。
// - search：0，照舊做完再看 cpuEst（搜尋頁大小差不多，約 30–100 KB）。
export function predictCost(task, needFlush) {
  const flush = needFlush ? CPU_COST.store : 0;
  if (task.t === "detail") return flush + CPU_COST.fetch + (CPU_COST.perMB * pageBytes(task.n ?? 0)) / 1e6;
  if (task.t === "hot") {
    const page = task.history ? 0 : CPU_COST.fetch + (CPU_COST.perMB * HOT_PAGE_BYTES) / 1e6;
    return flush + page + CPU_COST.store + CPU_COST.row * HOT_BOARDS + HOT_CPU_MS;
  }
  if (task.t === "review") return flush + 2 * CPU_COST.store + CPU_COST.row * REVIEW_ROWS;
  if (task.t === "news") return flush + (CPU_COST.fetch + (CPU_COST.perMB * NEWS_PAGE_BYTES) / 1e6) * Math.min(NEWS_PER_CHILD, task.links.length);
  if (task.t === "jptt") return flush + CPU_COST.fetch + JPTT_BOARD_MS * (task.boards.length + 2);
  if (FETCHING.has(task.t)) return flush;
  const rows = task.t === "pick" ? (task.rows ?? (task.pages ?? 0) * ROWS_PER_PAGE) * 2 : task.t === "finish" ? (task.n ?? 0) : 0;
  const calls = (needFlush ? 1 : 0) + (READING.has(task.t) ? 1 : 0);
  const record = task.t === "finish" ? (RECORD_CAND_MS * rows) / 2 : 0;
  return CPU_COST.store * calls + CPU_COST.row * rows + record;
}

// pick／finish 讀 D1（搜尋頁、內文計數）：還沒寫進 D1 的 ops 交給它，跟讀取放在同一個 batch（讀得到前面 task 寫的
// 搜尋頁），不先寫 job。child 之後被中止 ⇒ job 沒前進，下一個 child 重做這些 task，ops 都是 upsert，重寫一次結果一樣。
const READING = new Set(["pick", "finish"]);

// lease 已經不是這個 cron 的（job 的寫入沒寫到）：child 立刻停，不再抓也不再寫。
class LeaseLost extends Error {}

// 一次 tick（fanOut 的一個 child）。fetch／store／clock／sleep 都由呼叫端注入。
// lease：cron 的 parent 拿到的 lease 的 until（token）。child 不拿也不放 lease：讀 job 時確認 lease 還是這個 token，
// 每次寫 job 都以它為條件（store.commit），寫不到 ⇒ lease 已經不是這個 cron 的（例如過期後被下一個 cron 拿走），
// 回 { lost: true }，parent 就停。沒傳 ⇒ 不檢查（測試、本機模擬直接呼叫 tick）；Ticker.run 沒有 token 就不呼叫 tick。
// jpttKey：JPTT 的金鑰（Worker secret JPTT_KEY）。沒有 ⇒ 不抓 JPTT。只放進請求的 header，不進 log、job、D1。
// careful：上一個 child 被中止（parent 看到 RPC 失敗，或 acquire 的 interrupted）⇒ 小心模式（MAX_KILLS）：每個 task 前後各 flush 一次。
// 估計的 CPU（CPU_COST）到 cpuBudgetMs、或加上下一個 task 的預估（predictCost）會超過，就不再開始新的
// task，但至少做一個。例外：first（cron 的第一個 child，有暖機）遇到預估超過整個預算的 task 就一個都不做，
// 留給下一個 child（fanOut 只有第一次傳 first，之後的 child 一定至少做一個，不會一直推下去）。
// first 而且 isolate 剛起來（invocation ≤ YOUNG_INVOCATIONS）⇒ 只暖機：不做 task、不碰 D1，
// 回 { warmup: true }，fanOut 接著叫下一個 child（同一個 isolate，已經暖好）。2026-12-10 正式環境：這種 child
// 實際平均 5.27ms、比估計多 2.0ms，超過 10ms 的 11 個 child 有 4 個是它（見 docs/ptt-headlines.md）。
// 本輪的前 warmupTasks 個 task 各自一個 child（WARMUP_TASKS）。
// 決定要不要開始下一個 task 時，也算進收尾：最後一次 flush（1 次 store 呼叫）。
// invocation：這個 isolate 第幾次被呼叫（Ticker.run 傳），≤ YOUNG_INVOCATIONS 時估計加 YOUNG_CPU_MS；沒傳 ⇒ 不加。
// subrequestLimit 和 wallMs 是保險。
export async function tick({
  fetch,
  store,
  clock = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = () => {},
  cpuBudgetMs = 5,
  first = false,
  subrequestLimit = 45,
  wallMs = CHILD_WALL_MS,
  flushEvery = 5,
  warmupTasks = WARMUP_TASKS,
  invocation,
  lease,
  careful = false,
  jpttKey,
}) {
  const young = Number.isFinite(invocation) && invocation <= YOUNG_INVOCATIONS ? YOUNG_CPU_MS : 0;
  if (first && young) return { warmup: true };
  // RPC 可能傳來 null／NaN：不是有限數字就用預設 5。
  const budget = Number.isFinite(cpuBudgetMs) ? cpuBudgetMs : 5;
  const t0 = clock();
  // store 的每次呼叫都是一個 D1 subrequest，跟 fetch 一起算預算。
  let storeCalls = 0;
  const raw = store;
  store = new Proxy(raw, {
    get(t, k) {
      const v = t[k];
      return typeof v === "function" ? (...a) => (storeCalls++, v.apply(t, a)) : v;
    },
  });
  const slot = Math.floor(t0 / 1000 / ROUND_SEC) * ROUND_SEC;
  // lease 過期前要結束：之後不開始新的 task（最後一個請求最多等 FETCH_TIMEOUT_MS）。
  const stopAt = lease === undefined ? Infinity : lease - FETCH_TIMEOUT_MS - 5000;
  // 一次 D1 呼叫讀 job 和 lease。本輪已做完、還不到下一輪 ⇒ idle（parent 拿 lease 時已經擋掉，這裡是保險）。
  const got = await store.readJob(lease);
  if (!got.held) {
    log("lease 已經不是這個 cron 的，不做");
    return { lost: true };
  }
  if (jobIdle(got.job, slot)) return { idle: true, job: got.job };
  if (careful) log("上一個 child 被中止（parent 的 RPC 失敗或 lease 沒放）：小心模式，每個 task 開始前記 kills 並寫 D1，做完再寫一次");
  let job = got.job;
  let dirty = false;
  // job 不是本輪已做完的：沒有 job 或上一輪做完了就開新一輪。
  if (!job || job.finishedAt) {
    job = { slot, now: Math.floor(t0 / 1000), startedAt: t0, queue: [{ t: "hot" }], boards: {}, fetches: 0, done: 0, errors: [] };
    // 上個月的名單還沒檢討 ⇒ 先檢討。檢討過的月份跨輪留著。
    const month = reviewMonth(slot);
    if (got.job?.reviewed) job.reviewed = got.job.reviewed;
    if (month && job.reviewed !== month) job.queue.unshift({ t: "review", month });
    // JPTT 的暫停跨輪留著。
    if (got.job?.jpttPausedUntil > t0) job.jpttPausedUntil = got.job.jpttPausedUntil;
    dirty = true;
    log(`開始新一輪 ${new Date(t0).toISOString()}`);
  }

  let pending = [];
  let fetches = 0;
  let jpttFetches = 0;
  let newsFetches = 0;
  let bytes = 0;
  let rows = 0;
  let tasks = 0;
  let retry = false;
  // 診斷用（child 的 log）：各種 task 做了幾個、各種 task 讀了多少 bytes、最後寫進 D1 的 job JSON 長度。
  const kinds = {};
  const readBy = {};
  let kind = "";
  let jobLen = 0;
  // 上一個 child 的最後一個請求也算進間隔（job.lastFetchAt，另一台機器的時鐘 ⇒ 多等 SKEW_MS）。
  let lastFetch = job.lastFetchAt ?? 0;
  let gap = GAP_MS + SKEW_MS;
  // 單位成本以外另外算的（hot 的 HOT_CPU_MS、finish 寫紀錄的 RECORD_CAND_MS）。
  let extra = 0;
  const cpuEst = () =>
    CPU_COST.fixed +
    young +
    extra +
    CPU_COST.fetch * (fetches + jpttFetches + newsFetches) +
    (CPU_COST.perMB * bytes) / 1e6 +
    CPU_COST.store * storeCalls +
    CPU_COST.row * rows;
  // 收尾：最後一次 flush，1 次 store 呼叫。
  const closing = CPU_COST.store;
  let sinceFlush = 0;
  const flush = async () => {
    if (!pending.length && !dirty) return;
    const json = JSON.stringify(job);
    jobLen = json.length;
    const r = await store.commit([...pending, { type: "job", job, json }], lease);
    if (r?.lost) throw new LeaseLost();
    pending = [];
    sinceFlush = 0;
    dirty = false;
  };
  const get = async (url) => {
    const wait = lastFetch + gap - clock();
    if (lastFetch && wait > 0) await sleep(wait);
    gap = GAP_MS;
    fetches++;
    job.fetches++;
    lastFetch = job.lastFetchAt = clock();
    return fetch(url, { headers: { cookie: "over18=1" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  };
  // JPTT 的請求：不是 ptt.cc，不等請求間隔，也不算進 job.lastFetchAt／job.fetches。不跟著轉址：金鑰的 header 會一起送過去。
  const key = typeof jpttKey === "string" ? jpttKey.trim() : "";
  const jptt = key
    ? (url) => {
        jpttFetches++;
        return fetch(url, { headers: { key }, redirect: "manual", signal: AbortSignal.timeout(JPTT_TIMEOUT_MS) });
      }
    : null;
  // 讀其他網站：不等 ptt.cc 的請求間隔，也不算進 job.lastFetchAt／job.fetches。同一個網站的間隔跨 child 記在 job.sites；
  // 花的時間記在 job.newsMs（NEWS_ROUND_MS）。
  const lookup = async (articles, known) => {
    const t = clock();
    const r = await lookupPictures({ articles, known, fetch, clock, sleep, sites: (job.sites ??= {}) });
    const ms = clock() - t;
    newsFetches += r.requests;
    read(r.bytes);
    job.newsMs = (job.newsMs ?? 0) + ms;
    return { ...r, ms };
  };
  const read = (n) => {
    bytes += n;
    readBy[kind] = (readBy[kind] ?? 0) + n;
  };

  try {
    // 保留：收尾（最後一次 flush）＋ pick／finish 自己的讀取（讀 job 已算在 storeCalls）。
    const RESERVE = 5;
    while (job.queue.length) {
      const task = job.queue[0];
      if (tasks > 0 && (SOLO.has(task.t) || SOLO.has(kind))) break;
      if (task.t === "jptt") {
        // 它是 child 的第一個 task 而上一個 child 被中止 ⇒ 多半是在它上面中斷的：不重做，本輪不再抓。
        if (careful) {
          jpttFailed(job, task.part, new JpttError("上一個 child 被中止"), clock());
          dirty = true;
          continue;
        }
      }
      // 小心模式每個 task 開始前一定 flush（記 kills）。
      const cost = predictCost(task, careful);
      const est = cpuEst() + closing;
      if (tasks > 0 && (est >= budget || est + cost > budget || job.done <= warmupTasks)) break;
      if (tasks === 0 && first && cost + closing > budget) {
        log(`第一個 child 不做 ${task.t} ${task.b ?? ""}（預估 ${cost.toFixed(1)}ms），留給下一個`);
        break;
      }
      if (fetches + jpttFetches + newsFetches + storeCalls + RESERVE >= subrequestLimit || clock() - t0 > wallMs || clock() > stopAt) break;
      if (careful) {
        const kills = task.kills ?? 0;
        if (kills >= (task.t === "news" ? NEWS_KILLS : MAX_KILLS)) {
          log(`${task.t} ${task.b ?? ""} ${task.p ?? task.f ?? ""} 已經有 ${kills} 個 child 在它上面中斷，放棄`);
          job.queue.shift();
          job.errors.push({ task, error: `child 在這個 task 上中斷 ${kills} 次`, at: clock() });
          job.queue.unshift(...giveUp(task, job, clock()));
          dirty = true;
          await flush();
          continue;
        }
        // 換成新物件：handler 失敗走 catch 時重試的是原本的 task，kills 不因為這次（沒被中止）而增加。
        job.queue[0] = { ...task, kills: kills + 1 };
        dirty = true;
        await flush();
      }
      job.queue.shift();
      dirty = true;
      tasks++;
      kind = task.t;
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      if (task.t === "hot") extra += HOT_CPU_MS;
      const reading = READING.has(task.t);
      try {
        const r = await HANDLERS[task.t](task, {
          get,
          store,
          job,
          read,
          log,
          clock,
          jptt,
          lookup,
          dbSize: got.size,
          rowsRead: (n) => (rows += n),
          cpu: (ms) => (extra += ms),
          ops: reading ? pending : [],
        });
        // pick／finish 已經把 pending 和讀取放在同一個 batch 寫進 D1。
        if (reading) pending = [];
        job.queue.unshift(...(r.next ?? []));
        job.queue.push(...(r.append ?? []));
        pending.push(...(r.ops ?? []));
        job.done++;
      } catch (e) {
        if (task.t === "jptt") {
          log(`jptt ${task.part} 失敗，本輪不再抓：${jpttFailed(job, task.part, e, clock())}`);
          continue;
        }
        const tries = (task.tries ?? 0) + 1;
        log(`${task.t} ${task.b ?? ""} ${task.p ?? task.f ?? ""} 失敗（第 ${tries} 次）：${e.message}`);
        if (tries < MAX_TRIES && task.t !== "news" && task.t !== "review") {
          job.queue.unshift({ ...task, tries });
          retry = true;
          break; // ptt.cc 不穩時不要連打，下一分鐘的 cron 再試
        }
        job.errors.push({ task, error: e.message, at: clock() });
        if (task.t === "detail") detailFailed(job, clock());
        job.queue.unshift(...giveUp(task, job, clock()));
      }
      if (++sinceFlush >= flushEvery || careful) await flush();
    }
    if (!job.queue.length) {
      job.finishedAt = clock();
      dirty = true;
      log(`本輪完成：${job.fetches} 個請求，${Object.keys(job.boards).length} 個看板`);
    }
    await flush();
  } catch (e) {
    if (!(e instanceof LeaseLost)) throw e;
    log("寫 job 時 lease 已經不是這個 cron 的：停下，不再抓也不再寫");
    return { lost: true };
  }
  return { job, tasks, retry, careful, fetches, newsFetches, storeCalls, bytes, rows, cpuEst: cpuEst(), kinds, readBy, jobLen };
}

// tick 的結果縮成給 fanOut 的小物件（RPC 回傳值，不帶整個 job）。
export function tickSummary(r) {
  if (r.warmup) return { warmup: true };
  if (r.skipped) return { skipped: true };
  if (r.lost) return { lost: true };
  if (r.idle) return { idle: true };
  return {
    finished: !!r.job.finishedAt,
    retry: r.retry,
    left: r.job.queue.length,
    tasks: r.tasks,
    fetches: r.fetches,
    newsFetches: r.newsFetches,
    storeCalls: r.storeCalls,
    kb: Math.round(r.bytes / 1000),
    rows: r.rows,
    cpuEst: Math.round(r.cpuEst * 10) / 10,
    kinds: r.kinds,
    kbBy: Object.fromEntries(Object.entries(r.readBy).map(([k, n]) => [k, Math.round(n / 1000)])),
    jobLen: r.jobLen,
  };
}

// Ticker.run 的本體：tick 的結果縮成 tickSummary；tick 丟錯（例如 D1 呼叫失敗）就回 { error }，不讓 RPC 失敗：
// parent 分得出「child 自己結束了」（停在這一分鐘）和「child 被中止」（RPC 失敗，下一個 child 用小心模式）。
// 沒有 lease（舊版的 parent：child 自己拿 lease 的版本，部署交替時可能叫到新版的 child）⇒ 不做，回 skipped（那個 parent 就停）。
export async function runTick(args) {
  if (!Number.isFinite(args.lease)) {
    args.log?.("舊版 parent（沒有傳 lease），不做");
    return { skipped: true };
  }
  try {
    return tickSummary(await tick(args));
  } catch (e) {
    args.log?.(`tick 失敗：${e.message}`);
    return { error: e.message };
  }
}

// child 的一行 log（src/index.js Ticker.run），全部取自 tickSummary。跟 tail 裡這次 invocation 的 cpuTime 對照，
// 用來校正 CPU_COST。invocation ＝這個 isolate 第幾次被呼叫；≤ YOUNG_INVOCATIONS 標「新」（isolate 剛起來，
// 估計多算 YOUNG_CPU_MS 的那些呼叫）。
// 暖機的 child（tickSummary 的 warmup）另一種固定的一行，在 Workers Logs 數得到。
export function childLog(s, invocation) {
  if (s.warmup) return `child：暖機（cron 的第一個 child、isolate 剛起來），不做 task、不碰 D1，isolate 第 ${invocation} 次呼叫`;
  const list = (o) => Object.entries(o ?? {}).map(([k, v]) => `${k} ${v}`).join(" ");
  return (
    `child：${s.tasks} 個 task（${list(s.kinds)}）、${s.fetches} 個請求、${s.kb} KB（${list(s.kbBy)}）、` +
    `${s.newsFetches ? `另讀其他網站 ${s.newsFetches} 次、` : ""}` +
    `${s.storeCalls} 次 D1、${s.rows} 列、job ${s.jobLen} 字元，估計 ${s.cpuEst} ms，` +
    `isolate 第 ${invocation} 次呼叫${invocation <= YOUNG_INVOCATIONS ? "（新）" : ""}`
  );
}


// parent／relay 叫 child 的迴圈：連續呼叫 child（run 回傳 tickSummary）最多 maxCalls 次，到 until（絕對時間）為止，
// child 回報 idle／finished／skipped（舊版 parent 叫到新版 child，或反過來）／lost（lease 已經不是這個 cron 的）／
// retry（ptt.cc 暫時錯誤，下一分鐘再試）／error（child 自己丟錯，Ticker.run 接住）就停（stop：relay 不用接著叫）。
// child 回報 warmup（只暖機）不停：算一次呼叫，下一個 child 不是第一個，用 budgetMs。
// RPC 失敗（run 丟錯）＝ child 被平台中止（2026-12-14 實測 CPU 超過上限時是 `Worker exceeded CPU time limit.`）：
// 不停，下一個 child 用小心模式（careful）。連續 MAX_KILLS ＋ 1 次失敗就停（不是 child 的問題時不要一直叫）。
// 回傳 { results, careful, stop }：careful ＝最後一個做事的 child 被中止（下一個 child 該用小心模式；放 lease 時記 -1）。
// 每次呼叫傳 CPU 預算給 child：第一個 child 要暖機（實測多 3–6ms），用 firstBudgetMs，
// 並傳 first = true（預估比預算重的 task 它不做，回 0 個 task，由下一個 child 做）；之後用 budgetMs。budgetMs 原本 4：2026-12-01 台灣尖峰 P999 幾乎都超過 10ms、P99 偶爾超過，調成 3.5 留餘裕。
// 2026-12-06 估計改成平均等於實際（CPU_COST、YOUNG_CPU_MS、收尾），detail 也先預估內文頁大小之後，同樣的
// 3.5／2 會讓 child 做的 task 數變。預算的目的是讓每個 child 的實際負載維持原樣，所以照舊程式的 task 數重調：
// 用 2026-12-06 16:35 UTC 的 D1 快照（41 板）在記憶體 store 跑真的 tick／fanOut，接著快照的兩輪，budgetMs 3.6
// 時每個 child 的 task 數和一輪的分鐘數最接近舊版（第一輪 2.19 vs 2.16 個、16 vs 16 分鐘；第二輪 2.16 vs 2.04 個、
// 14 vs 15 分鐘；從空的 store 開始的那輪 2.34 vs 2.34 個、22 vs 22 分鐘）。內文頁大小差不多，預算是階梯狀的：
// 3.55 時第一輪只剩 2.05 個、3.65 時 2.27 個。firstBudgetMs 1.7：第一個 child 不做的 pick 跟舊版一樣是 3 頁以上
// （舊：預估 0.6＋0.52 × 頁數 > 2；新：0.35＋0.28 × 頁數＋收尾 0.7 > 1.7；模擬裡 1.5–2.3 結果相同）。
// 2026-12-10 收尾併成 1 次 D1（0.35）之後，預算不變，同樣的式子是 4 頁以上；每個 child 的估計少 0.35、實際也少一次 D1。
// parent 自己不碰 ptt.cc，child 之間不睡：child 的第一個請求等到上一個 child 的最後一個請求（job.lastFetchAt，
// 每個 child 結束時寫進 D1）之後 GAP_MS＋SKEW_MS（tick 的 get）。child 被中止或丟錯時 lastFetchAt 可能沒寫進 D1
// ⇒ 那次呼叫之後睡 GAP_MS＋SKEW_MS（接著要叫的是下一個 child、relay，或放 lease 之後下一分鐘的 child）。
export async function fanOut({
  run,
  lease,
  careful = false,
  clock = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  maxCalls = PARENT_CALLS,
  until = clock() + HALF_MS,
  firstBudgetMs = FIRST_BUDGET_MS,
  budgetMs = BUDGET_MS,
}) {
  const results = [];
  let rejects = 0;
  let stop = false;
  while (results.length < maxCalls && clock() < until) {
    let r;
    try {
      const first = results.length === 0;
      r = await run(first ? firstBudgetMs : budgetMs, first, { token: lease, careful });
    } catch (e) {
      r = { error: e.message, died: true };
    }
    results.push(r);
    if (r.error) await sleep(GAP_MS + SKEW_MS);
    if (r.died) {
      careful = true;
      if (++rejects > MAX_KILLS) {
        stop = true;
        break;
      }
      continue;
    }
    rejects = 0;
    if (!r.warmup) careful = false;
    if (r.error || r.skipped || r.lost || r.idle || r.finished || r.retry) {
      stop = true;
      break;
    }
  }
  return { results, careful, stop };
}

// relay（src/index.js Ticker.relay）：cron 的 parent 叫 child 到 t0＋HALF_MS 之後，接著叫到 t0＋MINUTE_MS。
// lease：{ token, careful, t0 }（parent 拿到的 lease、parent 那一半最後的 careful、cron 開始的時間）。
// relay 的第一個 child 也傳 first = true（落在剛起來的 isolate 時只暖機），預算跟其他 child 一樣是 budgetMs：
// 它前面已經有一連串 child，不是一分鐘沒動之後的第一個。relay 不碰 D1。
export function relayHalf({ token, careful, t0, run, clock, sleep, maxCalls = RELAY_CALLS, budgetMs = BUDGET_MS }) {
  return fanOut({ run, lease: token, careful, clock, sleep, maxCalls, until: t0 + MINUTE_MS, firstBudgetMs: budgetMs, budgetMs });
}

// cron 的 parent（src/index.js scheduled）：拿這一分鐘的 lease（store.acquire：本輪已做完 ⇒ idle、別人拿著 ⇒ busy，
// busy 時每 BUSY_RETRY_MS 再拿，到 t0＋BUSY_WAIT_MS 為止；都不叫 child），fanOut 叫 child 到 t0＋HALF_MS，
// 沒停（stop）就叫 relay 接到 t0＋MINUTE_MS，最後放 lease（最後一個 child 被中止 ⇒ RELEASED_AFTER_KILL；relay 的 RPC
// 失敗 ⇒ 現在＋DRAIN_MS）。lease 一分鐘只拿、放各一次（2 列寫入；busy 的 acquire 不寫），child 不碰 lease。
// acquire 的 interrupted（上一個 parent 放的不是 0，或沒放就過期）⇒ 第一個 child 用小心模式。
// relay：叫 relay 的函式（正式環境是 Ticker.relay 的 RPC）；沒傳 ⇒ 在同一個 invocation 跑 relayHalf（測試用）。
// 回傳 { status, results（parent 和 relay 的 child，依序）, relayCalls, relayError, careful, interrupted, waited }
// （status：got／idle／busy；waited：等 lease 等了幾毫秒）。
export async function cronMinute({
  store,
  run,
  relay,
  clock = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  parentCalls = PARENT_CALLS,
  relayCalls = RELAY_CALLS,
  firstBudgetMs,
  budgetMs,
}) {
  const t0 = clock();
  const slot = Math.floor(t0 / 1000 / ROUND_SEC) * ROUND_SEC;
  let lease;
  let got;
  for (;;) {
    const now = clock();
    lease = now + LEASE_MS;
    got = await store.acquire(now, lease, slot);
    if (got.status !== "busy" || clock() + BUSY_RETRY_MS - t0 > BUSY_WAIT_MS) break;
    await sleep(BUSY_RETRY_MS);
  }
  const waited = clock() - t0;
  if (got.status !== "got") return { status: got.status, results: [], waited };
  relay ??= (a) => relayHalf({ ...a, run, clock, sleep, maxCalls: relayCalls, budgetMs });
  let out = { results: [], careful: true };
  let relayed = null;
  let relayError = null;
  try {
    out = await fanOut({ run, lease, careful: got.interrupted, clock, sleep, maxCalls: parentCalls, until: t0 + HALF_MS, firstBudgetMs, budgetMs });
    if (!out.stop && relayCalls > 0 && clock() < t0 + MINUTE_MS) {
      try {
        relayed = await relay({ token: lease, careful: out.careful, t0 });
      } catch (e) {
        relayError = e.message;
      }
    }
  } finally {
    const results = [...out.results, ...(relayed?.results ?? [])];
    // lease 已經不是這個 cron 的：不放（release 也有條件，放了也不會動到別人的，省一次 D1）。
    if (!results.some((r) => r.lost)) {
      const careful = relayed ? relayed.careful : out.careful;
      await store.release(lease, relayError !== null ? clock() + DRAIN_MS : careful ? RELEASED_AFTER_KILL : 0);
    }
  }
  return {
    status: "got",
    results: [...out.results, ...(relayed?.results ?? [])],
    relayCalls: relayed?.results.length ?? 0,
    relayError,
    careful: relayError !== null || (relayed ? relayed.careful : out.careful),
    interrupted: got.interrupted,
    waited,
  };
}
