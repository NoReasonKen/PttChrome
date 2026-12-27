// @unit-env browser
// List easy reading v4 pure-layer guards: screen classification (fingerprint
// predicates over a REAL captured C_Chat board page + synthetic variants),
// burst classification, the full state-machine transition table (every row of
// the docs table gets at least one case), and the accumulation/selection
// primitives ported from the v3 wip branch.
import { i18n } from "../../src/js/i18n";
import fixture from "./fixtures/replay/cchat-list.page.json";
import { CommandQueue } from "../../src/js/command_queue";
import { countedQueue } from "./helpers/ptt_line";
import {
  ListSession,
  bufferEdgeNum,
  evictListBuffer,
  EVICT_PROTECT_BELOW,
  EVICT_PROTECT_ABOVE,
  listGrowthDir,
  parseBoardName,
  classifyListScreen,
  isJumpParkedListScreen,
  classifyListBurst,
  transitionListSession,
  mergeListPage,
  flattenListBuffer,
  shouldStopListPrefetch,
  moveListSelection,
  messageSpans,
  messageOnSettle,
} from "../../src/js/list_session";
import { LIST_HEADER_ROWS } from "../../src/js/list_window";
import { recordFor } from "../../src/js/reading_record";
import { recordSearchResults } from "../../src/js/search_results_context";
import { MAIL_LIST_KEY, USER_LIST_KEY } from "../../src/js/screen_titles";
import { LIST_CARD_ROWS } from "../../src/js/mobile_layout";


const listRows = fixture.pageScreens[0]; // 24 decoded rows of a real C_Chat page

const STATUS_ROW = "  瀏覽 第 1/8 頁 ( 12%)  目前顯示: 第 01~23 行 (←)離開 ";
// mbbsd/menu.c:302-322#show_status 的實際輸出（見 string_util.js 的 LIST_ROW_RE 長註解；
// 2026-09 以前這裡寫的是一個 pttbbs 史上不存在的格式，連帶這一條一直是假綠）。
const BOARD_MENU_FOOTER =
  "6/14周六 12:34 動態看板      線上1234人,我是guest,呼叫器開啟          (h)說明";

// Facts builder around the captured page. Color reversal booleans default to
// true (the capture is a clean board page); curY=3/curX=1 is the protocol §5
// park position (cursor row head, one col in).
function facts(overrides = {}) {
  return {
    rowTexts: listRows.slice(),
    curX: 1,
    curY: 3,
    rows: listRows.length,
    row0Reversed: true,
    row2Reversed: true,
    ...overrides,
  };
}

// 跳號落點（舊版 server 底列留空，協定 §4 ✚）——文章好讀靠它認出 settled 0 其實是
// 列表，見 easy_reading.settledFromListOrMenu。
describe("isJumpParkedListScreen", () => {
  const parked = (overrides = {}) => {
    const rows = listRows.slice();
    rows[rows.length - 1] = "";
    return facts({ rowTexts: rows, ...overrides });
  };

  test("底列全空＋其餘是完整列表＋游標停在編號列 → true", () => {
    expect(isJumpParkedListScreen(parked())).toBe(true);
  });

  test("底列有 footer（乾淨列表）→ false：那是 pageState 2，不歸它管", () => {
    expect(isJumpParkedListScreen(facts())).toBe(false);
  });

  test("文章中途的 footer 半畫 dip：row0/row2 不是反白列表表頭 → false", () => {
    const body = listRows.map(() => "這是一段內文，不是列表");
    body[body.length - 1] = "";
    expect(
      isJumpParkedListScreen(parked({ rowTexts: body }))
    ).toBe(false);
    // 即使內文碰巧沒有顏色（isUnicolor 為真）也一樣：缺《板名》與「編號」。
    expect(
      isJumpParkedListScreen(
        parked({ rowTexts: body, row0Reversed: true, row2Reversed: true })
      )
    ).toBe(false);
  });

  test("表頭沒反白 → false", () => {
    expect(isJumpParkedListScreen(parked({ row0Reversed: false }))).toBe(false);
    expect(isJumpParkedListScreen(parked({ row2Reversed: false }))).toBe(false);
  });

  test("游標不在 entry 區列首（prompt／半畫）→ false", () => {
    expect(isJumpParkedListScreen(parked({ curX: 12 }))).toBe(false);
    expect(isJumpParkedListScreen(parked({ curY: listRows.length - 1 }))).toBe(false);
    expect(isJumpParkedListScreen(parked({ curY: 1 }))).toBe(false);
  });

  test("游標列是空白列 → false", () => {
    const rows = listRows.slice();
    rows[rows.length - 1] = "";
    rows[5] = "";
    expect(isJumpParkedListScreen(facts({ rowTexts: rows, curY: 5 }))).toBe(false);
  });
});

describe("parseBoardName", () => {
  test("extracts the 《board》 from the reversed title row", () => {
    expect(parseBoardName(listRows[0])).toBe("C_Chat");
    expect(parseBoardName("【板主:abc】[哈拉] 標語  看板《Gossiping》")).toBe(
      "Gossiping"
    );
  });
  test("null when absent", () => {
    expect(parseBoardName("【主功能表】")).toBeNull();
    expect(parseBoardName("")).toBeNull();
    expect(parseBoardName(null)).toBeNull();
  });
});

describe("classifyListScreen", () => {
  test("real captured C_Chat page → clean-list with the board name", () => {
    expect(classifyListScreen(facts())).toEqual({
      kind: "clean-list",
      boardName: "C_Chat",
    });
  });

  test("cursor parked on the bottom row → prompt (never clean-list)", () => {
    // A '/' search or jump prompt parks the cursor on the input row (§5) even
    // though every list row still reads as a list — the park position is the
    // cheap discriminator (v3 trap: prompt misread as list steals Enter).
    const f = facts({ curY: listRows.length - 1, curX: 10 });
    expect(classifyListScreen(f).kind).toBe("prompt");
  });

  test("cursor parked mid-entry but col too far right → transient", () => {
    expect(classifyListScreen(facts({ curX: 12 })).kind).toBe("transient");
  });

  test("article status row → article", () => {
    const rows = listRows.slice();
    rows[rows.length - 1] = STATUS_ROW;
    expect(
      classifyListScreen(facts({ rowTexts: rows, curY: rows.length - 1 })).kind
    ).toBe("article");
  });

  // ASCII 動畫文章的第一頁：pmore.c PMORE_MSG_MOVIE_DETECTED 畫在 b_lines，取代狀態列。
  // 修前判成 prompt ⇒ 開文交易等不到 'article'，一路等到逾時。
  // 只有好讀關著時會走到這裡（movie_question.js）。
  test("ASCII 動畫詢問列 → article（開文落地）", () => {
    const rows = listRows.slice();
    rows[0] = " 作者  someone (某人)                                    看板  C_Chat";
    rows[rows.length - 1] =
      " ★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]                         ";
    expect(
      classifyListScreen(facts({ rowTexts: rows, curY: rows.length - 1, curX: 79 })).kind
    ).toBe("article");
  });

  test("board MENU footer (parseListRow) → menu, NOT clean-list (v3 trap #3)", () => {
    const rows = listRows.slice();
    rows[rows.length - 1] = BOARD_MENU_FOOTER;
    expect(
      classifyListScreen(facts({ rowTexts: rows, curY: 5 })).kind
    ).toBe("menu");
  });

  test("top-level menus by title marker → menu", () => {
    // 【看板列表】/【我的最愛】：從看板列表/最愛進板再 ← 離板的落點畫面——
    // 不認得會讓 leave-board 交易 expect 永不滿足（timeout→探針→顯性降級，
    // 「退到看板列表卡很久然後切原生」bug）。
    for (const title of [
      "【主功能表】",
      "【分類看板】",
      "【精華文章】",
      "【看板列表】",
      "【我的最愛】",
    ]) {
      const rows = listRows.slice();
      rows[0] = title + " 批踢踢實業坊";
      rows[rows.length - 1] = "  選擇看板";
      expect(
        classifyListScreen(facts({ rowTexts: rows, curY: 5 })).kind
      ).toBe("menu");
    }
  });

  // The mail list (#196), laid out as mbbsd/mail.c draws it: mailtitle's
  // redraw_title("郵件選單") (the board last visited stays on the right),
  // maildoent's rows ("%5d %c " number and read mark, date, sender, ◇/R:
  // title) and i_read's mail caption.
  const mailScreen = (footer) => {
    const rows = listRows.map(() => "");
    rows[0] = "【郵件選單】          批踢踢實業坊          看板《C_Chat》";
    rows[1] = "[←]離開 [→]閱讀 [R]回信 [x]轉寄 [d]刪除 [h]說明";
    rows[2] = "  編號   日 期 作 者          信  件  標  題          [外信:開] (容量:3/200篇)";
    rows[3] = ">    1   11/02 alice          ◇ 你好";
    rows[4] = "     2 r 11/03 bob            R: 你好";
    rows[5] = "     3 + 11/05 carol          ◇ 聚會時間";
    rows[rows.length - 1] = footer;
    return facts({ rowTexts: rows, curY: 3, curX: 0 });
  };

  test.each([
    " 鴻雁往返  (R/y)回信 (x)站內轉寄 (d/D)刪信 (^P)寄發新信       (←/q)離開",
    " 信件列表  (R)回信 (x)站內轉寄 (d)刪信            (h)說明",
  ])("the mail list is a clean list under the mail key (%s)", (footer) => {
    expect(classifyListScreen(mailScreen(footer))).toEqual({
      kind: "clean-list",
      boardName: MAIL_LIST_KEY,
    });
  });

  test("a mail-titled screen with an article-list footer is not a clean list", () => {
    const r = classifyListScreen(
      mailScreen(" 文章列表  (y)回應 (X)推文 (^X)轉錄            (h)說明")
    );
    expect(r.kind).not.toBe("clean-list");
  });

  // ─── PTT 動態指令列改版（PTT1 10/18 預定）───
  // CONFIRMED（讀碼 @ piaip.newui read.c#i_read_caption）：舊版 read.c:1237 對非信箱的
  // 所有列表一律印「文章選讀」；新版拆成三種 caption，集合一對一。信箱（鴻雁往返 →
  // 信件列表）只配郵件選單的標題列（上面那組）。底列由 read_footer → vs_cmd_bar(VS_SUB_HEADER|VS_FOOTER)
  // 組：HIGH 以上的 " (k)名" 進底列、右端 "(h)說明"；[←] 放在 row 1。
  const newFeeter = (caption) =>
    " " + caption + "  (y)回應 (X)推文 (^X)轉錄 (/)搜尋標題            (h)說明";

  test.each(["文章列表", "系列文章", "文摘列表"])(
    "新版 feeter「%s」→ clean-list",
    (caption) => {
      const rows = listRows.slice();
      rows[rows.length - 1] = newFeeter(caption);
      expect(classifyListScreen(facts({ rowTexts: rows }))).toEqual({
        kind: "clean-list",
        boardName: "C_Chat",
      });
    }
  );

  test("a board's title with the mail caption「信件列表」is not a clean list", () => {
    const rows = listRows.slice();
    rows[rows.length - 1] = " 信件列表  (R)回信 (x)站內轉寄 (d)刪信            (h)說明";
    expect(classifyListScreen(facts({ rowTexts: rows })).kind).not.toBe(
      "clean-list"
    );
  });

  test("新版空列表（row3「沒有文章...」、無 > 游標、游標停 23,79）→ 不是 clean-list", () => {
    // psb.c#psb_main：total==0 只呼叫 empty_renderer（read.c#read_empty_renderer
    // outs("    沒有文章...")）、不畫游標字元，最後 move(b_lines, t_columns-1)。
    // need_item 的指令被 cmd_set_has_item(false) 藏掉，底列幾乎只剩 caption 與 (h)說明。
    const rows = listRows.slice(0, 3);
    rows[3] = "    沒有文章...";
    for (let i = 4; i <= 22; ++i) rows[i] = "";
    rows[23] = " 文章列表  (^P)發表                                             (h)說明 ";
    const r = classifyListScreen(
      facts({ rowTexts: rows, curY: rows.length - 1, curX: 79 })
    );
    expect(r.kind).not.toBe("clean-list");
  });

  test("feeter present but fewer than 3 parsable numbers → not clean-list", () => {
    const rows = listRows.slice();
    for (let i = 3; i <= rows.length - 2; ++i) rows[i] = "";
    rows[4] = " 350025 + 3 6/14 conquer1988  □ [閒聊] x";
    expect(classifyListScreen(facts({ rowTexts: rows })).kind).toBe(
      "transient"
    );
  });

  // 2026-07-11 錄製檔誤降級：板尾最後一頁只有 1 列編號文章（游標壓在上面，
  // ● 蓋掉最高位 → parseListArticleNum null、只有 loose 可讀）＋數列置底文＋
  // 空白列。舊規則「≥3 列編號」判 transient → prefetch 腿 expect 永不滿足 →
  // 探針幀 miss → 無主 settle → catch-all 誤降級 functionMode（使用者無按鍵）。
  function boardTailRows() {
    const rows = listRows.slice(0, 3);
    rows[3] = "●53500 + 7/11 SaberMyWifi  □ [閒聊] 板尾文章";
    for (let i = 4; i <= 7; ++i)
      rows[i] = "  ★ 27 6/09     arrenwu     □ [公告] 板規與置底";
    for (let i = 8; i <= 22; ++i) rows[i] = "";
    rows[23] = listRows[listRows.length - 1];
    return rows;
  }

  test("板尾短頁（游標在僅存編號列＋置底＋空白）→ clean-list", () => {
    expect(
      classifyListScreen(facts({ rowTexts: boardTailRows(), curY: 3, curX: 1 }))
    ).toEqual({ kind: "clean-list", boardName: "C_Chat" });
  });

  // pttbbs b9a5029f 後：游標＝半形 '>'，只蓋 %7d 的前導空格、序號完整可見，
  // 且 cursor_show 後 move(row, column) ⇒ 終端游標 park 在 col 0（舊版 col 1）。
  function boardTailRowsAsciiCursor() {
    const rows = boardTailRows();
    rows[3] = ">353500 + 7/11 SaberMyWifi  □ [閒聊] 板尾文章";
    return rows;
  }

  test("新版 > 游標：一般整頁 → clean-list（park col 0 仍滿足 curX ≤ 1）", () => {
    const rows = listRows.slice();
    rows[3] = ">" + listRows[3].slice(1);
    expect(classifyListScreen(facts({ rowTexts: rows, curY: 3, curX: 0 }))).toEqual({
      kind: "clean-list",
      boardName: "C_Chat",
    });
  });

  test("新版 > 游標的板尾短頁 → clean-list（否則板尾無主 settle 誤降級）", () => {
    expect(
      classifyListScreen(
        facts({ rowTexts: boardTailRowsAsciiCursor(), curY: 3, curX: 0 })
      )
    ).toEqual({ kind: "clean-list", boardName: "C_Chat" });
  });

  test("板尾短頁但游標列是空白列 → 仍 transient（半繪防護）", () => {
    expect(
      classifyListScreen(facts({ rowTexts: boardTailRows(), curY: 10, curX: 0 }))
        .kind
    ).toBe("transient");
  });

  test("板尾短頁夾非列表形文字列（內文殘影）→ 仍 transient", () => {
    const rows = boardTailRows();
    rows[9] = "這是半繪的文章內文殘影，不是列表列";
    expect(
      classifyListScreen(facts({ rowTexts: rows, curY: 3, curX: 1 })).kind
    ).toBe("transient");
  });

  test("half-painted frame (blank bottom row, cursor mid-screen) → transient", () => {
    const rows = listRows.slice();
    rows[rows.length - 1] = "";
    expect(classifyListScreen(facts({ rowTexts: rows, curY: 10, curX: 5 })).kind).toBe(
      "transient"
    );
  });
});

describe("classifyListBurst", () => {
  const rows = 24;
  test("exactly the old+new cursor rows inside the entry area → cursor-move", () => {
    expect(
      classifyListBurst({ changedRows: new Set([5, 8]), curY: 8, rows })
    ).toBe("cursor-move");
    expect(
      classifyListBurst({ changedRows: new Set([5]), curY: 5, rows })
    ).toBe("cursor-move");
  });
  test("rows 3..23 all dirty, header untouched → page-turn", () => {
    const s = new Set();
    for (let r = 3; r < rows; ++r) s.add(r);
    expect(classifyListBurst({ changedRows: s, curY: 3, rows })).toBe(
      "page-turn"
    );
  });
  test("whole screen dirty (clear) → full-repaint", () => {
    const s = new Set();
    for (let r = 0; r < rows; ++r) s.add(r);
    expect(classifyListBurst({ changedRows: s, curY: 3, rows })).toBe(
      "full-repaint"
    );
  });
  test("anything else → other", () => {
    expect(
      classifyListBurst({ changedRows: new Set([0]), curY: 0, rows })
    ).toBe("other");
    expect(
      classifyListBurst({ changedRows: new Set([5, 23]), curY: 5, rows })
    ).toBe("other"); // touches the feeter row → not a pure cursor move
    expect(classifyListBurst({ changedRows: new Set(), curY: 3, rows })).toBe(
      "other"
    );
  });
});

// T4 messages PTT writes on its own (protocol §9, #206). A waterball is
// `ESC[1;33;46m★id ESC[0;1;37;45m msg`: a cyan run holding ★id, then a
// magenta run holding the message. A broadcast is a magenta run alone. A vmsg
// banner (" ◆ … [按任意鍵繼續]", blue) is neither.
describe("messageSpans (T4 waterball / broadcast colours)", () => {
  const bgs = (runs) => runs.flatMap(([bg, n]) => new Array(n).fill(bg));
  test("cyan ★id run then magenta message run → waterball", () => {
    expect(messageSpans(bgs([[6, 10], [5, 12], [0, 58]]))).toEqual({
      from: [0, 10],
      text: [10, 22],
    });
  });
  test("magenta run alone → broadcast", () => {
    expect(messageSpans(bgs([[0, 4], [4, 20], [5, 30], [0, 26]]))).toEqual({
      from: null,
      text: [24, 54],
    });
  });
  test("no magenta run → none (footer, vmsg, pause)", () => {
    expect(messageSpans(bgs([[4, 20], [6, 40], [0, 20]]))).toBe(null);
    expect(messageSpans(bgs([[0, 80]]))).toBe(null);
    expect(messageSpans([])).toBe(null);
  });
});

describe("messageOnSettle (T4 non-solicited message settle)", () => {
  const rows = 24;
  const facts = (changed, messageRows) => ({ changedRows: new Set(changed), rows, messageRows });
  const wb = { kind: "waterball", from: "friend01", text: "hi" };
  test("the message row is the only row written → the message", () => {
    expect(messageOnSettle(facts([23], { 23: wb }))).toEqual(wb);
    // msg_occupied > 0: one row up
    expect(messageOnSettle(facts([22], { 22: wb }))).toEqual(wb);
  });
  test("rows above the bottom two written → a page repaint, not a message", () => {
    expect(messageOnSettle(facts([5, 23], { 23: wb }))).toBe(null);
  });
  test("no message row written → null", () => {
    expect(messageOnSettle(facts([23], {}))).toBe(null);
    expect(messageOnSettle({ changedRows: null, rows, messageRows: { 23: wb } })).toBe(null);
    expect(messageOnSettle(facts([], { 23: wb }))).toBe(null);
  });
});

describe("transitionListSession (full table)", () => {
  const settle = (kind, extra = {}) => ({
    type: "settle",
    kind,
    boardNameMatch: true,
    inFlightKind: null,
    landedNumInBuffer: false,
    engageEligible: false,
    hasNumberedRow: true, // 不變量 17：無編號列的幀另有專門的枚舉列
    ...extra,
  });
  const key = keyClass => ({ type: "key", keyClass });
  const T = (state, event, next, actions) =>
    expect(transitionListSession(state, event)).toEqual({ next, actions });

  test("idle", () => {
    T("idle", settle("clean-list", { engageEligible: true }), "active", [
      "seed",
      "start-fill",
    ]);
    T("idle", settle("clean-list"), "idle", []); // pref off / rows≠24 / article ER busy
    T("idle", settle("article"), "idle", []);
    T("idle", settle("menu"), "idle", []);
    T("idle", settle("prompt"), "idle", []);
    T("idle", settle("transient"), "idle", []);
    T("idle", key("nav"), "idle", []);
    T("idle", { type: "pref-off" }, "idle", []);
    // Invariant 17: a list page with no row to anchor a prefetch does not seed.
    T(
      "idle",
      settle("clean-list", { engageEligible: true, hasNumberedRow: false }),
      "idle",
      []
    );
  });

  test("active: settles", () => {
    T("active", settle("clean-list"), "active", ["continue-fill"]);
    T("active", settle("clean-list", { boardNameMatch: false }), "active", [
      "rebuild",
    ]); // s-jump / MODE_SELECT aliasing
    T("active", settle("article"), "suspended", ["handoff-article"]);
    // catch-all self-heal (waterball / 動態看板 / misclassification):
    T("active", settle("prompt"), "functionMode", ["enter-function-mode"]);
    // menu = 已離板，直接 idle（走 functionMode 需要再一個 settle 才能到 idle，
    // 靜止的選單畫面永遠不會再 settle → 卡死 —— live soak 回歸）:
    T("active", settle("menu"), "idle", ["cleanup"]);
    T("active", settle("transient"), "functionMode", ["enter-function-mode"]);
    // #206: a waterball / broadcast PTT wrote on its own is presented over the
    // list, never by the native mirror.
    T("active", settle("transient", { message: true }), "active", []);
    T("active", settle("prompt", { message: true }), "active", []);
    // ... but a half-settled frame is EXPECTED while a command is in flight:
    T("active", settle("transient", { inFlightKind: "prefetch-up" }), "active", []);
    T("active", settle("prompt", { inFlightKind: "prefetch-up" }), "active", []);
    // 2026-07-14 錄製檔：被剛完成的指令「消費」的 settle 不是無主——板尾
    // prefetch 探針幀（jump-park 後底列空 → transient）滿足 expect 判 edge，
    // queue 完成後 inFlightKind 已 null，同一 settle 進 reducer 不得 catch-all
    // 降級（consumed 標記）。
    T("active", settle("transient", { consumed: true }), "active", []);
    T("active", settle("prompt", { consumed: true }), "active", []);
    // menu/article/clean-list 出口不受 consumed 影響（照常轉移）
    T("active", settle("menu", { consumed: true }), "idle", ["cleanup"]);
    // menu 出口不受 in-flight 抑制（離板優先於任何殘留 prefetch）:
    T("active", settle("menu", { inFlightKind: "prefetch-up" }), "idle", ["cleanup"]);
    // 不變量 17：無編號列的幀帶不進序號——板名同就續用現有 buffer（不 rebuild
    // 成無錨點死局），板名異則連舊 buffer 都不能當畫面 → 顯性降級原生。
    T("active", settle("clean-list", { hasNumberedRow: false }), "active", []);
    T(
      "active",
      settle("clean-list", { hasNumberedRow: false, boardNameMatch: false }),
      "functionMode",
      ["enter-function-mode"]
    );
  });

  test("active: keys", () => {
    T("active", key("nav"), "active", ["move-selection"]);
    T("active", key("open"), "opening", ["begin-open"]);
    T("active", key("open-pinned"), "opening", ["begin-open-pinned"]); // End+內容定位序列
    // 未知 keyClass（防禦）＝stay
    T("active", key("other"), "active", []);
    // ←/q/e 離板＝交易化（frozen＋leave-board 佇列）
    T("active", key("leave"), "functionMode", ["begin-leave"]);
    // 非白名單鍵＝一鍵切原生（2026-07-10）：reducer 只轉態（sync 腿在途吸收
    // settle/吞鍵），enter-function-mode＋代送由 _beginNativePassthrough 執行
    T("active", key("passthrough"), "functionMode", []);
    T("active", { type: "pref-off" }, "idle", ["cleanup"]);
  });

  test("functionMode", () => {
    T(
      "functionMode",
      settle("clean-list", { landedNumInBuffer: true }),
      "active",
      ["resume-buffer"]
    );
    T("functionMode", settle("clean-list"), "active", [
      "resume-buffer",
      "rebuild",
    ]); // landed outside the buffer (or board changed) → rebuild
    T(
      "functionMode",
      settle("clean-list", { landedNumInBuffer: true, boardNameMatch: false }),
      "active",
      ["resume-buffer", "rebuild"]
    );
    T("functionMode", settle("article"), "suspended", ["handoff-article"]);
    // A pmore frame of a page held over the list (the poll results, #301) is
    // no article the reader opened.
    T("functionMode", settle("article", { pageHeld: true }), "functionMode", []);
    T("functionMode", settle("menu"), "idle", ["cleanup"]);
    // AID 跳文的退出前導段（站內信）刻意經過選單：mbbsd/more.c:102 把 s 綁死在
    // currstat == READING，所以必須先 ← 退到主功能表。cleanup 會 queue.flush()
    // → in-flight 指令的 onFlushed → 整串 AID 序列在第一步就死掉。
    T(
      "functionMode",
      settle("menu", { inFlightKind: "aid-escape" }),
      "functionMode",
      []
    );
    // 不變量 17：無編號列的落點無法 resume/rebuild → 繼續鏡像原生
    T(
      "functionMode",
      settle("clean-list", { landedNumInBuffer: true, hasNumberedRow: false }),
      "functionMode",
      []
    );
    T("functionMode", settle("prompt"), "functionMode", []);
    T("functionMode", settle("transient"), "functionMode", []);
    T("functionMode", { type: "pref-off" }, "idle", ["cleanup"]);
  });

  // A page of ★ rows only (#481): rows held of this board stay as they are,
  // a revealed layer takes over as from any landing, and with nothing held
  // the list starts from the page before.
  test("a page of ★ rows only", () => {
    const pinned = extra => settle("clean-list", { hasNumberedRow: false, pinnedOnly: true, shortPage: true, engageEligible: true, ...extra });
    const held = { holdsRows: true };
    T("active", pinned(held), "active", []);
    T("active", pinned({ ...held, boardNameMatch: false }), "functionMode", ["first-page"]);
    T("idle", pinned({ boardNameMatch: false }), "functionMode", ["first-page"]);
    T("idle", pinned({ boardNameMatch: false, engageEligible: false }), "idle", []);
    for (const state of ["functionMode", "suspended"]) {
      T(state, pinned(held), "active", ["resume-in-place"]);
      T(state, pinned({ ...held, keepsLayer: true }), "active", ["resume-layer"]);
      T(state, pinned({ keepsLayer: true, layerResultsLeft: true, layerSearch: null }), "functionMode", ["drop-search-context", "first-page"]);
      T(state, pinned(), "functionMode", ["first-page"]);
      T(state, pinned({ ...held, boardNameMatch: false }), "functionMode", ["first-page"]);
      T(state, pinned({ ...held, pageHeld: true }), state === "suspended" ? "suspended" : "active", state === "suspended" ? [] : ["resume-in-place"]);
    }
    // Another sequence's command on the wire: no key goes in between.
    for (const state of ["idle", "active", "functionMode", "suspended"])
      T(state, pinned({ boardNameMatch: false, inFlightKind: "aid-search" }), state, []);
    // The page before is on its way.
    T("functionMode", pinned({ holdReason: "first-page" }), "functionMode", []);
    T("functionMode", settle("clean-list", { holdReason: "first-page" }), "functionMode", []);
    const probe = extra => ({ ...pinned(extra), type: "resume-probe", holdReason: "passthrough" });
    T("functionMode", probe(held), "active", ["resume-in-place"]);
    T("functionMode", probe({ ...held, keepsLayer: true }), "active", ["resume-layer"]);
    T("functionMode", probe({ boardNameMatch: false }), "functionMode", ["first-page"]);
  });

  // PTT's page is shorter than the screen (#569): the list does not start from
  // it where it would seed or rebuild.
  test("a short page: a fresh list reads the page before first", () => {
    const short = extra => settle("clean-list", { shortPage: true, engageEligible: true, boardNameMatch: false, ...extra });
    T("idle", short(), "functionMode", ["first-page"]);
    T("active", short(), "functionMode", ["first-page"]);
    T("functionMode", short(), "functionMode", ["first-page"]);
    T("suspended", short(), "functionMode", ["first-page"]);
    T("functionMode", { ...short(), type: "resume-probe", holdReason: "passthrough" }, "functionMode", ["first-page"]);
    // Rows held stay as they are.
    T("suspended", short({ boardNameMatch: true, landedNumInBuffer: true, holdsRows: true }), "active", ["resume-in-place"]);
    // The command that opened the board from a board list is still on the line.
    T("idle", short({ inFlightKind: "brd-open-board" }), "functionMode", ["first-page"]);
    // Another owner's command: the list starts from what PTT shows.
    for (const [state, kind] of [["idle", "aid-search"], ["functionMode", "aid-search"]]) {
      const landing = transitionListSession(state, short({ inFlightKind: kind }));
      expect(landing).toEqual(transitionListSession(state, short({ inFlightKind: kind, shortPage: false })));
      expect(landing.actions).not.toContain("first-page");
    }
    // Its answer is on the way: nothing else decides.
    T("functionMode", short({ holdReason: "first-page" }), "functionMode", []);
  });

  test("opening", () => {
    // 自己開的文一律補開文章好讀：不能只靠 settled 2→3 edge（見下方 REGRESSION）。
    T("opening", settle("article"), "suspended", [
      "handoff-article",
      "enable-article-reading",
    ]);
    T("opening", settle("clean-list"), "opening", []); // stage-1 landing: queue's expect consumes it
    T("opening", settle("prompt"), "opening", []); // jump-prompt frames are EXPECTED here
    T("opening", settle("transient"), "opening", []);
    T("opening", settle("menu"), "opening", []); // unexpected → the timeout will self-heal
    T("opening", { type: "open-timeout" }, "functionMode", [
      "enter-function-mode",
    ]);
    T("opening", key("nav"), "opening", []); // serialized: keys swallowed mid-open
    T("opening", key("other"), "opening", []);
    T("opening", { type: "pref-off" }, "idle", ["cleanup"]);
  });

  test("suspended", () => {
    // v5/M4 re-seed：退文回列表不再逐行 parity 還原（_restore 家族退役）。
    // 落點在緩衝內 ⇒ resume-in-place：採用 server 游標、**不動捲動錨**
    //（不變量 N6；文章期間視口不在 DOM 上，錨原封不動）。
    // 否則 rebuild（pinned 落點 cursorRowNum=null → landedNumInBuffer=false）。
    T(
      "suspended",
      settle("clean-list", { landedNumInBuffer: true }),
      "active",
      ["resume-in-place"]
    );
    T("suspended", settle("clean-list"), "active", ["resume-buffer", "rebuild"]);
    T(
      "suspended",
      settle("clean-list", { landedNumInBuffer: true, boardNameMatch: false }),
      "active",
      ["resume-buffer", "rebuild"]
    );
    // #120: Back revealed this list's live layer ⇒ the real list keeps the
    // layer's rows, wherever PTT's cursor landed; another board rebuilds.
    T("suspended", settle("clean-list", { keepsLayer: true }), "active", ["resume-layer"]);
    T(
      "suspended",
      settle("clean-list", { keepsLayer: true, landedNumInBuffer: true }),
      "active",
      ["resume-layer"]
    );
    T(
      "suspended",
      settle("clean-list", { keepsLayer: true, boardNameMatch: false }),
      "active",
      ["resume-buffer", "rebuild"]
    );
    T(
      "suspended",
      settle("clean-list", { keepsLayer: true, hasNumberedRow: false }),
      "suspended",
      []
    );
    // The layer's search results, but PTT answers with its full list: their
    // search runs again, and the layer resumes once PTT shows the results. A
    // search that cannot run again rebuilds from PTT's list, whose search
    // context is gone with it (#328).
    const left = { keepsLayer: true, layerResultsLeft: true };
    T("suspended", settle("clean-list", { ...left, layerSearch: "repeatable" }), "suspended", ["repeat-layer-search"]);
    T("suspended", settle("clean-list", { ...left, layerSearch: "running" }), "suspended", []);
    T("suspended", settle("clean-list", { ...left, layerSearch: "repeatable", inFlightKind: "leave" }), "suspended", []);
    T("suspended", settle("clean-list", { ...left, layerSearch: null }), "active", ["drop-search-context", "resume-buffer", "rebuild"]);
    // Invariant 17: a list page with no row to read is not a landing.
    T(
      "suspended",
      settle("clean-list", { landedNumInBuffer: true, hasNumberedRow: false }),
      "suspended",
      []
    );
    T("suspended", settle("menu"), "idle", ["cleanup"]);
    // 同 functionMode：AID 退出前導段行經選單時不得被 cleanup 的 flush 打斷。
    T(
      "suspended",
      settle("menu", { inFlightKind: "aid-escape" }),
      "suspended",
      []
    );
    T("suspended", settle("article"), "suspended", []); // page turns inside the article
    T("suspended", settle("prompt"), "suspended", []);
    T("suspended", settle("transient"), "suspended", []);
    T("suspended", { type: "pref-off" }, "idle", ["cleanup"]);
  });

  // #303: Back from search results revealed the live layer of the list they
  // were searched from. PTT's answer to the leave is that list (or, for an
  // added condition, the full list): the real list takes over from the layer
  // as it does after an article, and results PTT left run their search again.
  test("functionMode leaving results for a live layer", () => {
    T("functionMode", settle("clean-list", { keepsLayer: true }), "active", ["resume-layer"]);
    T("functionMode", settle("clean-list", { keepsLayer: true, boardNameMatch: false }), "active", ["resume-buffer", "rebuild"]);
    T("functionMode", settle("clean-list", { keepsLayer: true, inFlightKind: "leave-board" }), "functionMode", []);
    const left = { keepsLayer: true, layerResultsLeft: true };
    T("functionMode", settle("clean-list", { ...left, layerSearch: "repeatable" }), "suspended", ["repeat-layer-search"]);
    T("functionMode", settle("clean-list", { ...left, layerSearch: null }), "active", ["drop-search-context", "resume-buffer", "rebuild"]);
    // The Back's own route (the board of results left for the mailbox, #325)
    // brought PTT to the full list: the quiet probe runs their search again
    // behind the layer. A full list lands on its layer (#358).
    const probe = (extra) => ({
      type: "resume-probe", kind: "clean-list", holdReason: "passthrough", inFlightKind: null,
      hasNumberedRow: true, engageEligible: true, boardNameMatch: true, landedNumInBuffer: false, ...extra,
    });
    T("functionMode", probe({ ...left, layerSearch: "repeatable" }), "suspended", ["repeat-layer-search"]);
    T("functionMode", probe({ keepsLayer: true }), "active", ["resume-layer"]);
    T("functionMode", probe({ ...left, layerSearch: "repeatable", boardNameMatch: false }), "active", ["resume-buffer", "rebuild"]);
  });
});

// #358: a route (a same-thread jump past the last article) left the session
// in the native mirror and ended; the Back that revealed the list's live layer
// is answered by PTT's draw of that list, which only moved the cursor.
describe("landing on a live layer from the native mirror", () => {
  const T = (state, event, next, actions) =>
    expect(transitionListSession(state, event)).toEqual({ next, actions });
  const probe = (extra = {}) => ({
    type: "resume-probe", holdReason: "passthrough", inFlightKind: null, kind: "clean-list",
    hasNumberedRow: true, engageEligible: true, boardNameMatch: true, landedNumInBuffer: false, ...extra,
  });

  test("the idle probe lands on the layer instead of rebuilding from PTT's rows", () => {
    T("functionMode", probe({ keepsLayer: true }), "active", ["resume-layer"]);
    T("functionMode", probe({ keepsLayer: true, landedNumInBuffer: true }), "active", ["resume-layer"]);
    T("functionMode", probe({ keepsLayer: false }), "active", ["resume-buffer", "rebuild"]);
    T("functionMode", probe({ keepsLayer: true, boardNameMatch: false }), "active", ["resume-buffer", "rebuild"]);
    T("functionMode", probe({ keepsLayer: true, inFlightKind: "leave-board" }), "functionMode", []);
  });

  test("results PTT left run their search again, or show PTT's list", () => {
    const left = { keepsLayer: true, layerResultsLeft: true };
    T("functionMode", probe({ ...left, layerSearch: "repeatable" }), "suspended", ["repeat-layer-search"]);
    T("functionMode", probe({ ...left, layerSearch: null }), "active", ["drop-search-context", "resume-buffer", "rebuild"]);
  });

  describe("which screens answer the Back", () => {
    const sessionIn = (state, holdReason, handoff, leaveHandoff = null) =>
      Object.assign(Object.create(ListSession.prototype), {
        _core: { navigationStack: { handoff } }, state, _holdReason: holdReason, _leaveHandoff: leaveHandoff,
      });
    const handoff = {};

    test("a list parked under an article, or left in the native mirror by an ended route", () => {
      expect(sessionIn("suspended", null, null)._answersBack()).toBe(true);
      expect(sessionIn("functionMode", "passthrough", handoff)._answersBack()).toBe(true);
    });

    test("a leave sent from results is answered while its own Back lasts", () => {
      expect(sessionIn("functionMode", null, handoff, handoff)._answersBack()).toBe(true);
      expect(sessionIn("functionMode", null, handoff, {})._answersBack()).toBe(false);
    });

    test("a route still running, no Back being answered, or no native mirror is not an answer", () => {
      expect(sessionIn("functionMode", "external", handoff)._answersBack()).toBe(false);
      expect(sessionIn("functionMode", "passthrough", null)._answersBack()).toBe(false);
      expect(sessionIn("active", null, handoff)._answersBack()).toBe(false);
    });
  });
});

// The Back that revealed a live layer, recorded when the leave goes out
// (#303), lasts only until the leave's landing, a failure or leaving the board.
describe("the leave's revealing Back", () => {
  const settle = (kind, extra = {}) => ({
    type: "settle", kind, boardNameMatch: true, inFlightKind: null, hasNumberedRow: true, ...extra,
  });
  function leaving() {
    const handoff = {};
    const session = Object.assign(Object.create(ListSession.prototype), {
      _core: { navigationStack: { handoff } }, state: "functionMode", _leaveHandoff: handoff,
      _runAction: vi.fn(),
    });
    return session;
  }

  test("an intermediate settle keeps it; the landing ends it", () => {
    const session = leaving();
    session._dispatch(settle("clean-list", { keepsLayer: true, inFlightKind: "leave-board" }), null);
    expect(session.state).toBe("functionMode");
    expect(session._leaveHandoff).not.toBeNull();
    session._dispatch(settle("clean-list", { keepsLayer: true }), null);
    expect(session.state).toBe("active");
    expect(session._leaveHandoff).toBeNull();
  });

  test("a failure or leaving the board ends it", () => {
    const failed = Object.assign(leaving(), {
      failed: () => false, _queue: { inFlightKind: null }, _renderMode: "native",
      _view: { flashListHint: vi.fn() }, _enterFunctionMode: vi.fn(),
    });
    failed._fail("離開列表逾時");
    expect(failed._leaveHandoff).toBeNull();
    const left = leaving();
    left._dispatch(settle("menu", {}), null);
    expect(left._leaveHandoff).toBeNull();
  });
});

// A results page's live layer keeps the search that found them, to run it
// again when Back shows them after PTT left them (#303). A same-title search
// (S) runs again as its article code (a thread) when the code was read; one
// without it (native S on the cursor row) cannot, and the layer keeps no search.
describe("the search a results layer keeps", () => {
  function results(filters) {
    const core = {};
    recordSearchResults(core, { board: "Test", filters });
    const session = Object.assign(Object.create(ListSession.prototype), {
      _core: core, _view: { snapshotListBuffer: () => ({}) }, _boardName: "Test", _selectMode: true,
      _unanswered: { up: false, down: false },
    });
    return session.listPage().search;
  }

  test("a search that can run again is kept", () => {
    expect(results([{ kind: "title", value: "Alpha" }, { kind: "author", value: "alice" }]))
      .toEqual({ board: "Test", filters: [{ kind: "title", value: "Alpha" }, { kind: "author", value: "alice" }] });
  });

  test("a same-title search is kept as its thread, alone or under a condition", () => {
    const thread = { kind: "thread", aid: "1gIeu-3A", title: "[Talk] x" };
    expect(results([thread])).toEqual({ board: "Test", filters: [thread] });
    expect(results([thread, { kind: "title", value: "Re:" }]))
      .toEqual({ board: "Test", filters: [thread, { kind: "title", value: "Re:" }] });
  });

  test("a same-title search with no article code is not kept", () => {
    expect(results([{ kind: "sameTitle", value: "" }])).toBeNull();
    expect(results([{ kind: "sameTitle", value: "" }, { kind: "title", value: "Re:" }])).toBeNull();
  });
});

describe("mergeListPage + flattenListBuffer", () => {
  // Rows are opaque to the accumulation core — use strings as stand-in rows.
  const entry = (num, row, key) => ({ num, key: key != null ? key : null, row });

  it("flattens numbered rows ASCENDING (oldest→newest) with pinned rows last", () => {
    const numMap = new Map(),
      pinnedMap = new Map();
    // A page painted newest-first in buffer order still flattens ascending by number.
    mergeListPage(numMap, pinnedMap, [
      entry(102, "c"),
      entry(100, "a"),
      entry(101, "b"),
      entry(null, "PIN1", "pinkey1"),
    ]);
    expect(flattenListBuffer(numMap, pinnedMap)).toEqual({
      lines: ["a", "b", "c", "PIN1"],
      nums: [100, 101, 102, null],
    });
  });

  it("OVERWRITES an existing number with the latest clone (live 推文數 / 已讀)", () => {
    const numMap = new Map(),
      pinnedMap = new Map();
    mergeListPage(numMap, pinnedMap, [entry(100, "old"), entry(101, "b")]);
    mergeListPage(numMap, pinnedMap, [entry(100, "new")]); // re-painted page
    expect(flattenListBuffer(numMap, pinnedMap)).toEqual({
      lines: ["new", "b"],
      nums: [100, 101],
    });
  });

  it("de-dups pinned rows by key and keeps them at the very bottom", () => {
    const numMap = new Map(),
      pinnedMap = new Map();
    mergeListPage(numMap, pinnedMap, [
      entry(null, "P1", "k1"),
      entry(null, "P2", "k2"),
      entry(200, "x"),
    ]);
    mergeListPage(numMap, pinnedMap, [entry(null, "P1", "k1")]); // same pinned again
    const flat = flattenListBuffer(numMap, pinnedMap);
    expect(flat.lines).toEqual(["x", "P1", "P2"]);
    expect(flat.nums).toEqual([200, null, null]);
  });

  it("pinned keyed by TITLE slice: a live push-count change must not duplicate the row (v3 bug 5a)", () => {
    const numMap = new Map(),
      pinnedMap = new Map();
    // Same pinned announcement, push count 1 → 2 between two paints. Keying by
    // the whole row text would keep both; the title key overwrites in place.
    const titleKey = "轉 [公告] 不當連結相關申訴";
    mergeListPage(numMap, pinnedMap, [
      entry(null, "    ★  m 1 6/01 arrenwu      轉 [公告] 不當連結相關申訴", titleKey),
    ]);
    mergeListPage(numMap, pinnedMap, [
      entry(null, "    ★  m 2 6/01 arrenwu      轉 [公告] 不當連結相關申訴", titleKey),
    ]);
    const flat = flattenListBuffer(numMap, pinnedMap);
    expect(flat.lines).toEqual([
      "    ★  m 2 6/01 arrenwu      轉 [公告] 不當連結相關申訴",
    ]);
  });

  it("prepends older pages on top; selection resolved by NUMBER survives the shift", () => {
    const numMap = new Map(),
      pinnedMap = new Map();
    mergeListPage(numMap, pinnedMap, [entry(300, "c"), entry(301, "d")]);
    let flat = flattenListBuffer(numMap, pinnedMap);
    const selNum = 300;
    expect(flat.nums.indexOf(selNum)).toBe(0);
    // An UPWARD prefetch prepends older numbers → absolute index of 300 shifts up.
    mergeListPage(numMap, pinnedMap, [entry(298, "a"), entry(299, "b")]);
    flat = flattenListBuffer(numMap, pinnedMap);
    expect(flat.nums).toEqual([298, 299, 300, 301]);
    expect(flat.nums.indexOf(selNum)).toBe(2); // index moved, number stable
  });
});

describe("evictListBuffer (total-row cap)", () => {
  const mapOf = nums => new Map(nums.map(n => [n, "r" + n]));

  // 樞紐＝**視口**（evictPivot），不是選取。游標與捲動位置解耦之後，使用者可以
  // 把畫面捲到離游標兩百多列外；樞紐若還綁著選取，撞到 cap 時丟掉的就是眼前那
  // 一段（症狀：列突然消失、畫面跳）。
  it("樞紐是視口：游標在遠端時，眼前那一段不得被丟掉", () => {
    const m = mapOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // 視口在 9（使用者正在看板尾），游標還留在 2（很久以前選的那篇）。
    const kept = () => Array.from(m.keys()).sort((a, b) => a - b);
    const r = evictListBuffer(m, 9, 4);
    expect(kept()).toContain(9);
    expect(kept()).toContain(10);
    expect(r.evictedUp).toBe(true);
    // 對照：樞紐若是選取（舊行為），留下的會是游標附近而不是眼前這一段。
    const m2 = mapOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    evictListBuffer(m2, 2, 4);
    expect(Array.from(m2.keys())).not.toContain(10);
  });

  it("no-op under the cap", () => {
    const m = mapOf([1, 2, 3]);
    expect(evictListBuffer(m, 2, 3)).toEqual({
      evictedUp: false,
      evictedDown: false,
    });
    expect(m.size).toBe(3);
  });
  it("evicts the end FARTHEST from the pivot", () => {
    // 樞紐靠近底部 → 舊的頂端被丟掉。
    const m = mapOf([10, 11, 12, 13, 14]);
    const r = evictListBuffer(m, 14, 3);
    expect(r).toEqual({ evictedUp: true, evictedDown: false });
    expect(Array.from(m.keys()).sort((a, b) => a - b)).toEqual([12, 13, 14]);
  });
  it("evicts the bottom when the pivot sits at the top", () => {
    const m = mapOf([10, 11, 12, 13, 14]);
    const r = evictListBuffer(m, 10, 3);
    expect(r).toEqual({ evictedUp: false, evictedDown: true });
    expect(Array.from(m.keys()).sort((a, b) => a - b)).toEqual([10, 11, 12]);
  });
  it("mid pivot evicts both ends, keeping the window around it", () => {
    const m = mapOf([1, 2, 3, 4, 5, 6, 7]);
    const r = evictListBuffer(m, 4, 3);
    expect(r).toEqual({ evictedUp: true, evictedDown: true });
    expect(Array.from(m.keys()).sort((a, b) => a - b)).toEqual([3, 4, 5]);
  });
  // 緩衝滿、視口在中段時，往上補進來的那一頁被
  // 原樣砍掉（樞紐上下序號距離已平衡），緩衝不長 ⇒ demand 水位永遠不到 ⇒ 無限補頁。
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const sorted = (m) => Array.from(m.keys()).sort((a, b) => a - b);
  it("往上補頁（grewDir=-1）：剛補進的頂端留下，改砍底端", () => {
    const m = mapOf(range(954, 1299)); // 舊 1000..1299 ＋ 新頁 954..999
    const r = evictListBuffer(m, 1150, 300, -1);
    expect(sorted(m)[0]).toBe(954);
    expect(sorted(m).length).toBe(300);
    expect(r).toEqual({ evictedUp: false, evictedDown: true });
    // 對照：不帶方向（舊行為）砍的正是剛補進來的那頁。
    const m2 = mapOf(range(954, 1299));
    evictListBuffer(m2, 1150, 300);
    expect(sorted(m2)[0]).toBeGreaterThan(999);
  });
  it("往下補頁（grewDir=1）：剛補進的底端留下，改砍頂端", () => {
    const m = mapOf(range(1000, 1345));
    const r = evictListBuffer(m, 1150, 300, 1);
    expect(sorted(m)[299]).toBe(1345);
    expect(r).toEqual({ evictedUp: true, evictedDown: false });
  });
  // 往下補時視口頂上方只有幾十列，對稱保護 100 列
  // 讓頂端一列都砍不了 ⇒ 退回平衡規則、剛補的底端被砍 ⇒ 長度卡住、無限往下補。
  it("往下補頁、視口頂上方只有幾十列：仍砍頂端（上方只留 EVICT_PROTECT_ABOVE 列）", () => {
    const m = mapOf(range(1000, 1345)); // 舊 1000..1299 ＋ 新頁 1300..1345
    evictListBuffer(m, 1060, 300, 1); // 視口頂在第 60 列
    expect(sorted(m)[299]).toBe(1345);
    expect(sorted(m)[0]).toBe(1046);
    // 上方保護區：樞紐上方至少留 EVICT_PROTECT_ABOVE 列。
    const m2 = mapOf(range(1000, 1345));
    evictListBuffer(m2, 1020, 300, 1);
    expect(sorted(m2)[0]).toBe(1020 - EVICT_PROTECT_ABOVE);
  });
  it("另一端只砍到保護區為止（往上長：樞紐以下 EVICT_PROTECT_BELOW 列），其餘退回平衡規則", () => {
    // 樞紐離底端只剩 50 列：底端一列都不能砍（會切進視口），全部退回平衡規則。
    const m = mapOf(range(954, 1299));
    evictListBuffer(m, 1250, 300, -1);
    expect(sorted(m)).toContain(1299);
    expect(sorted(m)[0]).toBeGreaterThan(954);
    // 底端剛好多出幾列可砍：先砍那幾列，剩下的才交給平衡規則。
    const m2 = mapOf(range(954, 1299));
    const pivot = 1299 - EVICT_PROTECT_BELOW - 10;
    evictListBuffer(m2, pivot, 300, -1);
    expect(sorted(m2)[299]).toBe(1299 - 10);
  });
  it("null pivot (pinned tail) is treated as bottom → evicts the top", () => {
    const m = mapOf([10, 11, 12, 13]);
    const r = evictListBuffer(m, null, 2);
    expect(r).toEqual({ evictedUp: true, evictedDown: false });
    expect(Array.from(m.keys()).sort((a, b) => a - b)).toEqual([12, 13]);
  });
});

describe("evictPivot（樞紐＝視口，退路才是選取）", () => {
  test("有視口錨 → 用它", () => {
    const h = demandSession({ numStart: 100, count: 30 });
    h.s._topNum = 115;
    h.s._selectedNum = 100;
    expect(h.s.evictPivot()).toBe(115);
  });

  test("視口錨是置底列／尚未建立 → 退回選取", () => {
    const h = demandSession({ numStart: 100, count: 30 });
    h.s._topNum = null;
    h.s._selectedNum = 107;
    expect(h.s.evictPivot()).toBe(107);
  });

  // 2026-09-10 回報「Home/End 有時失效」的根因之一：遠跳期間樞紐若還是
  // 「跳之前的視口頂」，evictListBuffer 的「砍離樞紐最遠的那一端」正好把剛
  // 落地的那一頁砍掉（緩衝吃滿 300 列時）。null ⇒ 只從小號端砍（留住 End
  // 的板尾），1 ⇒ 只從大號端砍（留住 Home 的第 1 篇）。
  test("遠跳在飛時樞紐改成落點那一側（與 prunePivot 同一個覆寫）", () => {
    const h = demandSession({ numStart: 100, count: 30 });
    h.s._topNum = 115;
    h.s._selectedNum = 100;
    h.s._prunePivotOverride = null; // jump-end 在飛
    expect(h.s.evictPivot()).toBe(null);
    expect(h.s.prunePivot()).toBe(null);
    h.s._prunePivotOverride = 1; // jump-home 在飛
    expect(h.s.evictPivot()).toBe(1);
    h.s._prunePivotOverride = undefined; // 交易結束 ⇒ 回到視口
    expect(h.s.evictPivot()).toBe(115);
  });
});

describe("shouldStopListPrefetch", () => {
  const s = o =>
    shouldStopListPrefetch({
      visibleCount: 0,
      target: 200,
      pageCount: 0,
      maxPages: 15,
      ...o,
    });
  it("stops once enough visible (non-blacklisted) rows are accumulated", () => {
    expect(s({ visibleCount: 200 })).toBe(true);
    expect(s({ visibleCount: 199 })).toBe(false);
  });
  it("stops at the page cap so a heavily-filtered board can't page forever", () => {
    expect(s({ visibleCount: 10, pageCount: 15 })).toBe(true);
    expect(s({ visibleCount: 10, pageCount: 14 })).toBe(false);
  });
});

describe("moveListSelection", () => {
  const visible = [0, 2, 3, 5]; // rows 1 and 4 dropped (blacklisted)
  it("steps to the next/previous visible row, skipping dropped rows", () => {
    expect(moveListSelection(visible, 0, 1)).toBe(2);
    expect(moveListSelection(visible, 3, 1)).toBe(5);
    expect(moveListSelection(visible, 5, -1)).toBe(3);
  });
  it("clamps at the ends", () => {
    expect(moveListSelection(visible, 5, 1)).toBe(5);
    expect(moveListSelection(visible, 0, -1)).toBe(0);
  });
  it("snaps to the nearest visible row when the current selection is no longer visible", () => {
    // current=4 was dropped; moving down lands on the next visible (5), up on 3.
    expect(moveListSelection(visible, 4, 1)).toBe(5);
    expect(moveListSelection(visible, 4, -1)).toBe(3);
  });
  it("returns -1 when nothing is visible", () => {
    expect(moveListSelection([], 0, 1)).toBe(-1);
  });
});

describe("bufferEdgeNum (anchored prefetch targets)", () => {
  const nums = [100, 101, 102, null, null]; // ascending + pinned tail
  it("direction<0 → smallest numbered (top edge)", () => {
    expect(bufferEdgeNum(nums, -1)).toBe(100);
  });
  it("direction>0 → largest numbered (bottom edge), skipping the pinned tail", () => {
    expect(bufferEdgeNum(nums, 1)).toBe(102);
  });
  it("no numbered rows / empty → null", () => {
    expect(bufferEdgeNum([null, null], -1)).toBeNull();
    expect(bufferEdgeNum([], 1)).toBeNull();
    expect(bufferEdgeNum(null, 1)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// demand prefetch（session 層：邊距與鏈式）
// ---------------------------------------------------------------------------

// 最小 ListSession stub：buffer 內 count 篇（numStart 起連號），無黑名單。
// 列文字給 rowToText 用，格式取自真實列；rowText(n) 換掉第 n 篇的列。
function demandSession({ numStart = 100, count = 60, rowText = null } = {}) {
  const enqueued = [];
  const loading = [];
  const banners = [];
  const offsets = [];
  const view = {
    hideCursor() {},
    showCursor() {},
    resetListAccumulation() {},
    setListLoading: (on) => loading.push(on),
    flashListHint: (msg) => banners.push(msg),
    blacklist: new Set(),
    titleBlacklist: [],
    // 平滑捲動用：列高（未縮放）＋次列位移的快路徑接收端。
    chh: 20,
    componentScreen: { setListScrollOffset: (px) => offsets.push(px) },
  };
  const mkRow = (n) => {
    const text = ((rowText && rowText(n)) || ` ${String(n)} + 2 6/14 someoneA     □ [閒聊] 文章 ${n}`).padEnd(80);
    return [...text].map((ch) => ({ ch, isLeadByte: false }));
  };
  const nums = [];
  const lines = [];
  for (let i = 0; i < count; ++i) {
    nums.push(numStart + i);
    lines.push(mkRow(numStart + i));
  }
  const termBuf = {
    rows: 24,
    cols: 80,
    listLines: lines,
    listLineNums: nums,
    lineChangeds: new Array(24).fill(false),
    changed: false,
    // 靜置探針（非導覽操作完成後自動回好讀）會在 hold 期間量一次當下畫面，
    // 所以 stub 也要有 TermBuf 的畫面讀取介面（真的 TermBuf 一定有）。
    getRowText: () => "",
    isUnicolor: () => false,
    cur_x: 0,
    cur_y: 0,
    addEventListener() {},
    notify() {},
  };
  const queue = {
    idle: true,
    inFlightKind: null,
    flush() {
      this.flushed = (this.flushed || 0) + 1;
    },
    flushOwner() {
      this.flushed = (this.flushed || 0) + 1;
    },
    flushPending() {
      this.pendingFlushed = (this.pendingFlushed || 0) + 1;
    },
    flushPendingKind(prefix) {
      this.pendingKindFlushed = prefix;
    },
    expedite(ms) {
      this.expedited = ms;
    },
    // 真 CommandQueue 會掃 in-flight ＋ pending；這裡照 enqueued 的紀錄近似，
    // 讓「連按去重」在 stub 下也測得到。
    hasKind(prefix) {
      return enqueued.some((c) => (c.kind || "").indexOf(prefix) === 0);
    },
    enqueue(cmd) {
      enqueued.push(cmd);
    },
    onSettle() {},
  };
  const s = new ListSession({ conn: { send() {} } }, view, termBuf, queue);
  s.state = "active";
  s._boardName = "C_Chat";
  return { s, enqueued, queue, nums, loading, banners, termBuf, offsets };
}

// The user list read again from PTT's new snapshot (#432): the rows held are
// PTT's page 41-59, and the selection follows number 10, which none of them
// has yet. No card is selected meanwhile: none is highlighted, the selection
// stays on 10 (a query asks for nobody), and ↑/↓ land next to it.
describe("a user-list selection following a number it does not hold", () => {
  const following = () => {
    const env = demandSession({ numStart: 41, count: 19 });
    env.s._boardName = USER_LIST_KEY;
    env.s._selectedNum = 10;
    env.s._userListResync = { id: "user010", num: 10, at: Date.now() };
    return env;
  };
  test("no card is highlighted and the selection stays on the number", () => {
    const { s } = following();
    const view = s.getListView();
    expect(view.seq.length).toBe(19);
    expect(view.cursorAbs).toBe(-1);
    expect(s._selectedNum).toBe(10);
    expect(s.selectedListRow()).toBeNull();
  });
  test("↓ and ↑ land on the card nearest the number", () => {
    for (const op of ["down", "up"]) {
      const { s } = following();
      s._moveSelection(op);
      expect(s._selectedNum).toBe(41);
      expect(s.getListView().cursorAbs).toBe(0);
    }
  });
  test("a number past the rows held: ↓ and ↑ land on the last card", () => {
    const moved = (op) => {
      const { s } = following();
      s._selectedNum = 70;
      s._userListResync.num = 70;
      s._moveSelection(op);
      return s._selectedNum;
    };
    expect(moved("down")).toBe(59);
    expect(moved("up")).toBe(59);
  });
  test("once the number is held, the card with it is highlighted", () => {
    const { s } = following();
    s._selectedNum = 45;
    s._userListResync.num = 45;
    expect(s.getListView().cursorAbs).toBe(4);
  });
  test("a number past the list's known end: the selection ends on the nearest row, not the first", () => {
    const { s } = following();
    s._selectedNum = 60;
    s._userListResync.num = 60;
    s._edgeDown = true;
    s.noteUserListPage(false, null);
    expect(s._userListResync).toBeNull();
    expect(s._selectedNum).toBe(59);
    expect(s.getListView().cursorAbs).toBe(18);
  });
  test("a follow that runs out ends on the row nearest the number", () => {
    const { s } = following();
    s._userListResync.at = Date.now() - 60000;
    s.noteUserListPage(false, null);
    expect(s._userListResync).toBeNull();
    expect(s._selectedNum).toBe(41);
  });
  test("another list still shows the nearest row when its selection is not held", () => {
    const { s } = demandSession({ numStart: 41, count: 19 });
    s._selectedNum = 10;
    expect(s.getListView().cursorAbs).toBe(0);
    expect(s._selectedNum).toBe(41);
  });
});

// PTT's user-list page around its cursor (#441): numbers `first`..`last` on
// rows 3 on, the cursor parked on number `cursor`.
const userId = (n) => `user${String(n).padStart(3, "0")}`;
// A user-list row: the number, then the user ID from column 10.
const userRow = (n, id) => [...(String(n).padStart(6) + "    " + id).padEnd(80)].map((ch) => ({ ch, isLeadByte: false }));
// PTT's rows first..last join (or, with `replace`, replace) the rows held, as
// term_view's accumulation and prune leave them; idAt(n) is PTT's user at n.
function holdUsers(termBuf, first, last, idAt, replace = false) {
  const nums = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  if (replace) {
    termBuf.listLineNums.splice(0, termBuf.listLineNums.length);
    termBuf.listLines.splice(0, termBuf.listLines.length);
  }
  termBuf.listLineNums.push(...nums);
  termBuf.listLines.push(...nums.map((n) => userRow(n, idAt(n))));
}

function userListFacts(first, last, cursor) {
  const nums = new Array(24).fill(null);
  for (let n = first; n <= last; ++n) nums[3 + n - first] = n;
  return { kind: "clean-list", nums, cursorRowNum: cursor, curY: 3 + cursor - first, curX: 0, rows: 24 };
}

// The user list read back after PTT's new snapshot (#441): no wait when PTT
// clamps a jump to its new last user, and one number jump to the number the
// selection follows.
describe("a user list read back after a new snapshot", () => {
  const userList = (numStart, count) => {
    const env = demandSession({ numStart, count });
    env.s._boardName = USER_LIST_KEY;
    return env;
  };
  const demandDown = (env) => {
    env.s._topNum = 50;
    env.s._selectedNum = 50;
    env.s._maybeDemand(1);
    expect(env.enqueued.map((c) => c.kind)).toEqual(["prefetch-anchor-down", "prefetch-down"]);
    return env.enqueued[0];
  };

  test("a jump PTT clamped to its new last user is the list's end at once", () => {
    const env = userList(41, 20);
    const anchor = demandDown(env);
    const r = anchor.expect(null, userListFacts(41, 59, 59));
    expect(r).toEqual({ clamped: true, landed: 59 });
    anchor.onDone(r);
    expect(env.s._edgeDown).toBe(true);
    expect(env.queue.pendingKindFlushed).toBe("prefetch");
  });

  test("short of the number but not on PTT's last row, or on an article list: still the ordinary check", () => {
    const anchor = demandDown(userList(41, 20));
    expect(anchor.expect(null, { ...userListFacts(41, 59, 55) })).toBe(false);
    const article = demandSession({ numStart: 41, count: 20 });
    article.s._topNum = 50;
    article.s._selectedNum = 50;
    article.s._maybeDemand(1);
    expect(article.enqueued[0].expect(null, userListFacts(41, 59, 59))).toBe(false);
  });

  const following = (num, topNum) => {
    const env = userList(41, 19);
    env.s._selectedNum = num;
    env.s._userListResync = { id: userId(num), num, at: Date.now() };
    env.s._pendingViewport = { topNum, topPinnedKey: null, scrollFrac: 0, adopted: true, at: Date.now() };
    return env;
  };

  test("the reader saw the selection: one number jump to it", () => {
    const { s, enqueued } = following(10, 3);
    s._maybeFill();
    expect(enqueued.map((c) => [c.kind, c.keys])).toEqual([["prefetch-follow", "10\r"]]);
    expect(enqueued[0].fullRepaint).toBe(true);
  });

  test("the reader looks elsewhere: the list reads on page by page and the view stays", () => {
    const { s, enqueued } = following(10, 45);
    s._pendingViewport = null;
    s._topNum = 45;
    s._maybeFill();
    expect(enqueued[0].kind).toBe("prefetch-anchor-up");
  });

  test("the jump lands on the number: the follow ends there", () => {
    const { s, enqueued, termBuf } = following(10, 3);
    s._maybeFill();
    const jump = enqueued[0];
    // The landing page replaced the rows held (term_view's prune).
    holdUsers(termBuf, 1, 19, userId, true);
    s.noteUserListPage(false, null);
    const r = jump.expect(null, userListFacts(1, 19, 10));
    expect(r).toBeTruthy();
    jump.onDone(r);
    expect(s._userListResync).toBeNull();
    expect(s._selectedNum).toBe(10);
    expect(s._edgeDown).toBe(false);
  });

  // Two users logged in above user019 (PTT's new page 41-59 held): PTT's
  // page at 19 lists another user there.
  const twoAbove = (n) => (n <= 2 ? `newcomer${n}` : userId(n - 2));
  const pushedPast = (idAt = twoAbove) => {
    const env = following(19, 11);
    env.s._maybeFill();
    const jump = env.enqueued[0];
    holdUsers(env.termBuf, 1, 19, idAt, true);
    env.s.noteUserListPage(false, null);
    jump.onDone(jump.expect(null, userListFacts(1, 19, 19)));
    return env;
  };

  test("PTT's page at the number lists another user: the list reads on toward PTT's new page, no card the selection", () => {
    const { s, enqueued } = pushedPast();
    expect(s._userListResync).not.toBeNull();
    expect(s._selectedNum).toBe(19);
    expect(s.getListView().cursorAbs).toBe(-1);
    expect(s.selectedListRow()).toBeNull();
    expect(enqueued.slice(1).map((c) => c.kind)).toEqual(["prefetch-anchor-down", "prefetch-down"]);
  });

  test("the next page lists the user: the selection moves to them at their new number", () => {
    const { s, termBuf } = pushedPast();
    holdUsers(termBuf, 20, 38, twoAbove);
    s.noteUserListPage(false, null);
    expect(s._userListResync).toBeNull();
    expect(s._selectedNum).toBe(21);
  });

  test("the pages up to PTT's new page do not list the user: the selection stays on the number", () => {
    const { s, termBuf } = pushedPast((n) => `other${n}`);
    holdUsers(termBuf, 20, 38, (n) => `other${n}`);
    s.noteUserListPage(false, null);
    expect(s._userListResync).not.toBeNull();
    holdUsers(termBuf, 39, 40, (n) => `other${n}`);
    s.noteUserListPage(false, null);
    expect(s._userListResync).toBeNull();
    expect(s._selectedNum).toBe(19);
    expect(s.selectedListRow()).not.toBeNull();
  });

  test("PTT clamps the jump to its last user: the selection ends there and the list's end is known", () => {
    const { s, enqueued } = following(62, 55);
    s._maybeFill();
    const jump = enqueued[0];
    expect(jump.keys).toBe("62\r");
    const r = jump.expect(null, userListFacts(41, 59, 59));
    jump.onDone(r);
    expect(s._userListResync).toBeNull();
    expect(s._selectedNum).toBe(59);
    expect(s._edgeDown).toBe(true);
  });
});

// Leaving the list for a menu ends only the list session's own commands
// (#325): the mailbox jump's space over PTT's notice, queued by the run that
// passed the list, still goes out and is answered.
describe("leaving the list for a menu", () => {
  afterEach(() => vi.useRealTimers());

  test("drops the list's own commands and keeps another owner's", () => {
    vi.useFakeTimers();
    const { s } = demandSession();
    const sent = [];
    const queue = new CommandQueue({ send: (keys) => sent.push(keys), serverWrites: () => 0 });
    s._queue = queue;
    const flushed = vi.fn();
    queue.enqueue({ keys: " ", kind: "mail-jump-empty", expect: () => true, onFlushed: flushed });
    s._enqueuePrefetch(true, "fill");
    expect(queue.hasKind("prefetch")).toBe(true);
    s._dispatch({ type: "settle", kind: "menu", boardNameMatch: false, inFlightKind: queue.inFlightKind, hasNumberedRow: false }, null);
    expect(s.state).toBe("idle");
    expect(flushed).not.toHaveBeenCalled();
    expect(queue.inFlightKind).toBe("mail-jump-empty");
    expect(queue.hasKind("prefetch")).toBe(false);
  });
});

// #366: the easy-reading list shows deleted and blacklisted articles as rows
// (the selection may rest on them), and neither opens.
describe("deleted and blacklisted articles in the easy-reading list", () => {
  // 100..109: 103 deleted, 105 by a blacklisted author, 107 locked.
  const rowText = (n) =>
    n === 103
      ? `    103     6/14 -            □ (本文已被刪除) [someoneA]`
      : n === 105
        ? `    105 + 2 6/14 blocked      □ [閒聊] 文章 105`
        : n === 107
          ? `    107  -- 6/14 someoneA     鎖 [閒聊] 文章 107`
          : null;
  const listed = () => {
    const h = demandSession({ numStart: 100, count: 10, rowText });
    h.s._renderMode = "buffer";
    h.s._view.blacklist = new Set(["blocked"]);
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    return h;
  };
  const opens = (enqueued) => enqueued.filter((c) => /^open/.test(c.kind || ""));

  test("they stay in the list, and the selection moves onto them", () => {
    const { s } = listed();
    expect(s._sequence().length).toBe(10);
    s._selectedNum = 102;
    s.onKeyDown({ key: "ArrowDown", preventDefault() {} });
    expect(s._selectedNum).toBe(103);
    s.onKeyDown({ key: "ArrowDown", preventDefault() {} });
    s.onKeyDown({ key: "ArrowDown", preventDefault() {} });
    expect(s._selectedNum).toBe(105);
  });

  test("Enter, → and the footer's open bytes on one send nothing; the list stays and says why", () => {
    for (const num of [103, 105, 107]) {
      const { s, enqueued, banners } = listed();
      s._selectedNum = num;
      s.onKeyDown({ key: "Enter", preventDefault() {} });
      s.onKeyDown({ key: "ArrowRight", preventDefault() {} });
      s.onFunctionKey("\r");
      expect(opens(enqueued)).toEqual([]);
      expect(s.state).toBe("active");
      expect(s._selectedNum).toBe(num);
      expect(banners.length).toBe(3);
    }
  });

  test("a tap on one selects it and opens nothing", () => {
    const { s, enqueued } = listed();
    s._selectedNum = 100;
    s.onMouseClick(LIST_HEADER_ROWS + 5, 40);
    expect(s._selectedNum).toBe(105);
    expect(opens(enqueued)).toEqual([]);
    expect(s.state).toBe("active");
  });

  test("an article beside them still opens", () => {
    const { s, enqueued } = listed();
    s._selectedNum = 104;
    s.onKeyDown({ key: "Enter", preventDefault() {} });
    expect(opens(enqueued).map((c) => c.keys)).toEqual(["104\r"]);
  });

  test("a run of them counts towards the background fill's target", () => {
    const { s, enqueued } = demandSession({
      numStart: 100,
      count: 40,
      rowText: (n) => `${String(n).padStart(7)}     6/14 -            □ (本文已被刪除) [someoneA]`,
    });
    s._renderMode = "buffer";
    s._fillTarget = 40;
    s._maybeFill();
    expect(enqueued).toEqual([]);
  });
});

// #366: a post (or a new mail) ends on PTT's list at PTT's own cursor, which
// the list's background reading may have moved: PTT's cursor is parked on the
// row the list's record expects before the list is left.
describe("parking PTT's cursor for an external sequence (beginExternalNavigation park)", () => {
  const parked = () => {
    const h = demandSession({ numStart: 100, count: 30 });
    h.s._renderMode = "buffer";
    h.s._topNum = 110;
    h.s._selectedNum = 115;
    h.s._serverNum = 101;
    return h;
  };

  test("the selection is jumped to before anything else is sent, and is what the list expects back", () => {
    const { s, enqueued } = parked();
    expect(s.parkPosition()).toMatchObject({ board: "C_Chat", topNum: 110, cursorNum: 115 });
    s.beginExternalNavigation({ park: true });
    expect(s.state).toBe("functionMode");
    expect(enqueued.map((c) => c.keys)).toEqual(["115\r"]);
    expect(enqueued[0].fullRepaint).toBe(true);
    expect(recordFor(s._core).peekBehindList()).toMatchObject({ topNum: 110, cursorNum: 115 });
  });

  // The held list keeps its numbers while PTT renumbers (#359); the list
  // returns rebuilt at PTT's numbers.
  test("the jump and the place returned to are PTT's numbers of the reader's rows", () => {
    const { s, enqueued } = parked();
    s._view.listNumberOffset = () => 2;
    expect(s.parkPosition()).toMatchObject({ topNum: 108, cursorNum: 113 });
    s.beginExternalNavigation({ park: true });
    expect(enqueued.map((c) => c.keys)).toEqual(["113\r"]);
    expect(recordFor(s._core).peekBehindList()).toMatchObject({ topNum: 108, cursorNum: 113 });
  });

  test("no jump when PTT's cursor is known to be on the selection already", () => {
    const { s, enqueued } = parked();
    s._serverNum = 115;
    s.beginExternalNavigation({ park: true });
    expect(enqueued).toEqual([]);
  });

  test("a pinned selection parks where the list refresh parks: the first row the reader sees", () => {
    const { s, enqueued } = parked();
    s._selectedNum = null;
    s._selectedPinnedKey = "boss|[公告] pinned";
    expect(s.parkPosition()).toMatchObject({ topNum: 110, cursorNum: 110 });
    s.beginExternalNavigation({ park: true });
    expect(enqueued.map((c) => c.keys)).toEqual(["110\r"]);
  });

  test("without park nothing is sent", () => {
    const { s, enqueued } = parked();
    s.beginExternalNavigation();
    expect(enqueued).toEqual([]);
  });
});

describe("an external sequence PTT did not answer (failExternalNavigation)", () => {
  const away = () => {
    const h = demandSession({ numStart: 100, count: 30 });
    h.s._engageEligible = () => true;
    h.s._renderMode = "buffer";
    h.s._topNum = 110;
    h.s._selectedNum = 115;
    return h;
  };

  test("holds the list at the reader's place and selection until a refresh", () => {
    const { s, banners, termBuf } = away();
    s.beginExternalNavigation();
    expect(s.failExternalNavigation("timeout", "stays")).toBe(true);
    expect(s.failed()).toBe(true);
    expect(termBuf.listRenderMode).toBe("frozen");
    expect([s._topNum, s._selectedNum]).toEqual([110, 115]);
    expect(banners.at(-1)).toBe("stays");
    // The sequence's own release changes nothing afterwards.
    s.endExternalNavigation();
    expect(s.failed()).toBe(true);
  });

  test("is refused where no list was shown", () => {
    const { s } = away();
    s.state = "suspended";
    s._boardName = null;
    s.beginExternalNavigation();
    expect(s.failExternalNavigation("timeout", "stays")).toBe(false);
    expect(s.failed()).toBe(false);
  });
});

describe("prefetch anchor response ownership", () => {
  afterEach(() => vi.useRealTimers());

  test("a previous command's late redraw cannot discard the anchor and add a search sync jump", () => {
    vi.useFakeTimers();
    const { s } = demandSession({ numStart: 1233, count: 3 });
    const sent = [];
    let writes = 0;
    const queue = countedQueue({
      send: (keys) => sent.push(keys),
      serverWrites: () => writes,
    });
    const settle = (facts, clears) => {
      writes++;
      return queue.onSettle({ ...queue.pttShows({ clears }), serverWrites: writes }, facts);
    };
    s._queue = queue;
    s._selectedNum = 1233;
    s._serverNum = 1235;

    queue.enqueue({
      keys: "A", kind: "previous", askRedrawSoon: true,
      expect: (_, facts) => facts.previousDone,
    });
    s._enqueuePrefetch(true, "fill");
    vi.advanceTimersByTime(250); // A asks for a redraw before its original answer.
    expect(sent).toEqual(["A", "\f"]);
    settle({ previousDone: true }, 0);
    expect(sent.at(-1)).toBe("1233\r\f");

    const landed = (cursorRowNum) => ({
      kind: "clean-list", cursorRowNum, curX: 0, curY: 3, rows: 24,
    });
    // A's late redraw: one clear, while the anchor has asked for another.
    expect(settle(landed(1235), 1)).toBeNull();
    expect(queue.inFlightKind).toBe("prefetch-anchor-up");
    expect(s._serverNum).toBe(1235);

    expect(settle(landed(1233), 1)).toBe("done");
    expect(sent.at(-1)).toBe("\x1b[5~");
    settle(landed(1233), 0);
    expect(queue.idle).toBe(true);
    expect(s._serverNum).toBe(s._selectedNum);

    const beforeSearch = sent.length;
    s._beginPassthroughBytes("a");
    expect(sent.slice(beforeSearch)).toEqual(["a\f"]);
    queue.flush();
  });
});

// A background page read still on the wire moves PTT's cursor after
// `_serverNum` was taught: a key that acts on the cursor row must not take the
// "PTT's cursor is already on the selection" shortcut then, or it lands on the
// row the read left the cursor on (#254's Ctrl-Q queried the wrong author).
describe("cursor-row keys behind a background read in flight", () => {
  afterEach(() => vi.useRealTimers());

  const landedOn = (cursorRowNum) => ({ kind: "clean-list", cursorRowNum, curX: 0, curY: 3, rows: 24 });

  // A session whose last landing left PTT's cursor on its selection (115),
  // with a page read in flight whose answer has not been judged yet.
  function busySession() {
    vi.useFakeTimers();
    const ctx = demandSession({ numStart: 100, count: 60 });
    const sent = [];
    const queue = new CommandQueue({ send: (keys) => sent.push(keys) });
    ctx.s._queue = queue;
    ctx.s._selectedNum = 115;
    ctx.s._serverNum = 115;
    queue.enqueue({
      keys: "\x1b[6~", kind: "prefetch-down",
      expect: (_, f) => f.pageRead,
    });
    expect(sent).toEqual(["\x1b[6~"]);
    // The read lands on 135: PTT's cursor left the selection.
    const readLands = () => queue.onSettle({}, { pageRead: true });
    return { ...ctx, sent, queue, readLands };
  }

  test("a list operation's passthrough moves PTT's cursor back first", () => {
    const { s, sent, queue, readLands } = busySession();
    s._beginPassthroughBytes("a");
    expect(sent).toEqual(["\x1b[6~"]);
    readLands();
    expect(sent.at(-1)).toBe("115\r\f");
    queue.onSettle({}, landedOn(115));
    expect(sent.at(-1)).toBe("a\f");
    queue.flush();
  });

  test("an in-place key (t) moves PTT's cursor back first", () => {
    const { s, sent, queue, readLands } = busySession();
    s._beginInplaceTransaction("t");
    readLands();
    expect(sent.at(-1)).toBe("115\r\f");
    queue.onSettle({}, landedOn(115));
    expect(sent.at(-1)).toBe("t\f");
    queue.flush();
  });

  test("Back moves PTT's cursor back first, so the board is re-entered at the selection", () => {
    const { s, sent, queue, readLands } = busySession();
    s._beginLeave();
    readLands();
    expect(sent.at(-1)).toBe("115\r\f");
    queue.onSettle({}, landedOn(115));
    expect(sent.at(-1)).toBe("\x1b[D");
    queue.flush();
  });

  test("with nothing on the wire the cursor is trusted: the key goes out alone", () => {
    vi.useFakeTimers();
    const { s } = demandSession({ numStart: 100, count: 60 });
    const sent = [];
    const queue = new CommandQueue({ send: (keys) => sent.push(keys) });
    s._queue = queue;
    s._selectedNum = 115;
    s._serverNum = 115;
    s._beginInplaceTransaction("t");
    expect(sent).toEqual(["t\f"]);
    queue.flush();
  });
});

describe("demand 邊距（提早預補隱藏 round-trip 延遲）", () => {
  // bodyRows B = 20。視窗距 buffer 邊 < 2B 就該補（舊規則 < B 太晚：使用者
  // 已貼近邊緣才開始抓，每次都吃滿兩個 round-trip 的等待）。
  test("向下：視窗底距 buffer 底 1.5 頁（< 2B）→ 觸發 demand（舊 <B 不觸發 → 紅）", () => {
    const { s, enqueued } = demandSession({ count: 60 }); // 60 列
    // 視窗 top=第10列 → 底下剩 60-(10+20)=30 列 = 1.5B
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1);
    expect(enqueued.length).toBeGreaterThan(0);
    expect(enqueued[enqueued.length - 1].kind).toBe("prefetch-down");
  });
  test("向下：距邊 ≥ 2B → 不觸發", () => {
    const { s, enqueued } = demandSession({ count: 80 }); // 80-(10+20)=50 ≥ 40
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1);
    expect(enqueued).toEqual([]);
  });
  test("向上：top 距 buffer 頂 1.5 頁 → 觸發 prefetch-up", () => {
    const { s, enqueued } = demandSession({ count: 80 });
    s._topNum = 130; // top pos = 30 < 2B
    s._selectedNum = 135;
    s._maybeDemand(-1);
    expect(enqueued.length).toBeGreaterThan(0);
    expect(enqueued[enqueued.length - 1].kind).toBe("prefetch-up");
  });
  test("已確認到邊 → 不觸發", () => {
    const { s, enqueued } = demandSession({ count: 60 });
    s._topNum = 110;
    s._selectedNum = 115;
    s._edgeDown = true;
    s._maybeDemand(1);
    expect(enqueued).toEqual([]);
  });
  // 剛補的頁被上限整段砍回去，再補也沒進展 ⇒ 停手，不可以無限 PgUp。
  test("成長停滯（noteGrowthStalled）→ 該方向的 demand／fill 都不再送；evict 那一端後解除", () => {
    const { s, enqueued } = demandSession({ count: 80 });
    s._topNum = 130; // top pos = 30 < 2B ⇒ 平常會往上補
    s._selectedNum = 135;
    s.noteGrowthStalled(-1);
    s._maybeDemand(-1);
    s._fillTarget = 1000;
    s._maybeFill();
    expect(enqueued).toEqual([]);
    // 不是邊界：_edgeUp 不被設（_edgeDown 會放出置底文，所以兩邊都不碰）。
    expect(s._edgeUp).toBe(false);
    // 那一端之後被 evict（使用者往下捲走）⇒ 解除，回來時可以再補。
    s.noteEvicted(-1);
    s._maybeDemand(-1);
    expect(enqueued[enqueued.length - 1].kind).toBe("prefetch-up");
  });
  test("往下成長停滯 → 落點短頁也不往下補，且不放出置底文", () => {
    const { s, enqueued } = demandSession({ count: 5 });
    s._topNum = 100;
    s._selectedNum = 104;
    s.noteGrowthStalled(1);
    s._demandDownIfWindowShort();
    s._maybeDemand(1);
    expect(enqueued).toEqual([]);
    expect(s._edgeDown).toBe(false);
  });
});

describe("_seed 落點短頁向下補頁（問題1：進版中段空白不補；2b：置底文整條被門控）", () => {
  // 進版 engage 若落點頁不滿一版（視窗下方有空白列），背景 fill 只往上、向下補頁
  // 只由 _moveSelection 觸發 → 使用者不按鍵就沒任何機制抓落點下方的列（下方空白）；
  // 且永不觸發向下 prefetch 的 markEdge → _edgeDown 停 false → 置底文整條被門控隱藏。
  // _seed 需比照 _rebuild 補「落點短頁→向下 demand」(_demandDownIfWindowShort)。
  test("短頁落點（seq.length < top+bodyRows）→ enqueue 向下 prefetch", () => {
    const { s, enqueued } = demandSession({ count: 5 }); // buffer 只 5 列 < 一版(20)
    s._topNum = 100;
    s._selectedNum = 104;
    s._demandDownIfWindowShort();
    expect(enqueued.length).toBeGreaterThan(0);
    expect(enqueued.some((c) => c.kind === "prefetch-anchor-down")).toBe(true);
  });
  test("滿版落點（buffer ≥ 視窗底）→ 不 enqueue（守護『滿版不探測』避免板尾零回應 race）", () => {
    const { s, enqueued } = demandSession({ count: 60 });
    s._topNum = 100;
    s._selectedNum = 105;
    s._demandDownIfWindowShort();
    expect(enqueued).toEqual([]);
  });
  test("已確認板尾（_edgeDown）→ 不 enqueue", () => {
    const { s, enqueued } = demandSession({ count: 5 });
    s._topNum = 100;
    s._selectedNum = 104;
    s._edgeDown = true;
    s._demandDownIfWindowShort();
    expect(enqueued).toEqual([]);
  });
});

describe("鏈式 prefetch（同方向連補免重複錨定 jump，round-trip 減半）", () => {
  // 錨定命令對＝jump＋PgDn 兩個序列化 round-trip。同方向連續補頁時 server
  // 游標位置已知（上一 PgDn 的落點），直送 PgDn 即可；任何外部活動（flush／
  // 其他命令／非 in-flight settle）都必須打斷鏈、回到兩腿錨定。
  function firstDemand() {
    const ctx = demandSession({ count: 60 });
    ctx.s._topNum = 110;
    ctx.s._selectedNum = 115;
    ctx.s._maybeDemand(1);
    expect(ctx.enqueued.length).toBe(2); // anchor + page（首次照舊）
    expect(ctx.enqueued[0].kind).toBe("prefetch-anchor-down");
    expect(ctx.enqueued[1].kind).toBe("prefetch-down");
    return ctx;
  }

  test("同方向第二次 demand → 只 enqueue 一個 page 命令（無 anchor 腿；現行兩腿 → 紅）", () => {
    const { enqueued } = firstDemand();
    // page 完成（游標落新頁頂 160）→ onDone 遞迴 _maybeDemand，鏈上直送
    enqueued[1].onDone({ moved: true, landed: 160 });
    expect(enqueued.length).toBe(3);
    expect(enqueued[2].kind).toBe("prefetch-down");
  });

  test("鏈上 page 的 expect：越過上次落點=moved、等於=edge", () => {
    const { enqueued } = firstDemand();
    enqueued[1].onDone({ moved: true, landed: 160 });
    const chained = enqueued[2];
    expect(chained.expect(null, factsWithCursor(165))).toEqual(
      expect.objectContaining({ moved: true })
    );
    expect(chained.expect(null, factsWithCursor(160))).toEqual(
      expect.objectContaining({ edge: true })
    );
  });

  test("鏈上到邊（edge）→ markEdge 且鏈清空（下次 demand 回兩腿）", () => {
    const { s, enqueued } = firstDemand();
    enqueued[1].onDone({ moved: true, landed: 160 });
    enqueued[2].onDone({ edge: true, landed: 160 });
    expect(s._edgeDown).toBe(true);
    expect(s._chainState).toBeNull();
  });

  test("插入其他佇列命令（開文 flush）→ 鏈失效，下次 demand 回兩腿", () => {
    const { s, enqueued } = firstDemand();
    enqueued[1].onDone({ moved: true, landed: 160 });
    expect(enqueued.length).toBe(3);
    s.state = "active";
    s._beginOpen(); // flush + open 命令 → server 游標將被動走
    const n = enqueued.length;
    s._maybeDemand(1);
    // 重新錨定：anchor 腿必須回來
    expect(enqueued[n].kind).toBe("prefetch-anchor-down");
  });

  test("anchor onFail 只砍 prefetch pending（不得 flush 掉排隊在後的交易）", () => {
    // 前導改 flushPending 後，anchor 失敗當下 pending 可能已是使用者的 T2
    // 交易（page 命令早被前導清掉）——全量 flush 會無聲殺掉它、session 卡在
    // frozen。onFail 只准砍自己配對的 prefetch 命令。
    const { enqueued, queue } = firstDemand();
    enqueued[0].onFail("timeout");
    expect(queue.flushed || 0).toBe(0);
    expect(queue.pendingKindFlushed).toBe("prefetch");
  });

  test("方向反轉 → 鏈失效（向下鏈不能拿來直送 PgUp）", () => {
    const { s, enqueued } = firstDemand();
    enqueued[1].onDone({ moved: true, landed: 160 });
    const n = enqueued.length;
    s._topNum = 130; // top pos = 30 < 2B → 向上觸發
    s._selectedNum = 135;
    s._maybeDemand(-1);
    expect(enqueued[n].kind).toBe("prefetch-anchor-up");
  });
});

// A read PTT did not answer in time says nothing about the list's end
// (unanswered_read.js): older articles must stay readable on a slow link.
describe("a page read without its answer", () => {
  let now;
  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
  });
  afterEach(() => vi.restoreAllMocks());

  // The reader stands at the held list's top or bottom, one read given up.
  function unanswered(dir, { leg = 0, reason = "timeout", facts, newerBelow = false } = {}) {
    const env = demandSession({ count: 60 });
    const { s, enqueued } = env;
    s._fillTarget = 500;
    s._topNum = dir < 0 ? 100 : 140;
    s._selectedNum = dir < 0 ? 110 : 150;
    if (newerBelow) {
      s._edgeDown = true;
      s._newerBelow = true;
    }
    s._enqueuePrefetch(dir < 0, "key");
    enqueued[leg].onFail(reason, facts);
    enqueued.length = 0;
    return env;
  }

  test("is no end of the list, up or down, whichever leg went unanswered", () => {
    for (const dir of [-1, 1])
      for (const leg of [0, 1]) {
        const { s, loading } = unanswered(dir, { leg });
        expect([dir, leg, s._edgeUp, s._edgeDown]).toEqual([dir, leg, false, false]);
        expect(loading.at(-1)).toBe(false);
      }
  });

  test("the list does not ask again by itself", () => {
    const { s, enqueued } = unanswered(-1);
    s._maybeFill();
    s._maybeDemand(-1);
    expect(enqueued).toHaveLength(0);
  });

  test("the reader's next scroll that way asks once, however long it lasts", () => {
    const { s, enqueued } = unanswered(-1);
    s._moveSelection("up");
    expect(enqueued.map((c) => c.kind)).toEqual(["prefetch-anchor-up", "prefetch-up"]);
    enqueued[0].onFail("timeout");
    now += 100;
    s._moveSelection("up");
    expect(enqueued).toHaveLength(2);
    now += 1000;
    s._moveSelection("up");
    expect(enqueued).toHaveLength(4);
  });

  test("an answer lets the list read on again, and only an answer marks the end", () => {
    const { s, enqueued } = unanswered(-1);
    s._moveSelection("up");
    enqueued[1].onDone({ moved: true, landed: 79 });
    expect(enqueued[2].kind).toBe("prefetch-up");
    enqueued[2].onDone({ edge: true, landed: 79 });
    expect(s._edgeUp).toBe(true);
  });

  test("PTT parked before the row asked for: that row is past the list's end", () => {
    const { s } = unanswered(1, { reason: "miss", facts: factsWithCursor(150) });
    expect(s._edgeDown).toBe(true);
  });

  test("another screen instead of the list says nothing either", () => {
    const { s } = unanswered(-1, { reason: "miss", facts: factsWithCursor(null) });
    expect(s._edgeUp).toBe(false);
  });

  test("articles known to be below a bottom reached before stay asked for", () => {
    const { s, enqueued } = unanswered(1, { newerBelow: true });
    s._moveSelection("down");
    expect(enqueued).toHaveLength(2);
  });
});

// 最小 facts：只有鏈式 expect 讀的欄位。
function factsWithCursor(num) {
  return { kind: "clean-list", cursorRowNum: num, curY: 5, curX: 0, rows: 24 };
}

describe("v5 確定性交易（timeout=探針觸發，非訊號；jump 腿維持 park 指紋）", () => {
  // 協定事實（§6）：\f 的 redrawwin 重繪 server 虛擬螢幕「現狀」——跳號後底列
  // 在 server 端本來就空，\f 不會補畫 feeter → jump 落點永遠 transient，所以
  // expect 必須維持 park 指紋（不得改成等 clean-list）。
  // 但跳號腿本身一律掛 fullRepaint：「裸跳號必回應」是錯的——跳到真游標
  // 已經所在的那一列，畫面零差異 ⇒ server 送 0 bytes ⇒ term_buf 永不 settle
  // ⇒ expect 永不被評估，只能苦等軟逾時（實測
  // open-jump 空等 4002ms）。
  test("錨定 jump 腿：fullRepaint＋park 指紋（transient 落點即完成）", () => {
    const { s, enqueued } = demandSession({ count: 60 });
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1);
    const anchor = enqueued[0];
    expect(anchor.kind).toBe("prefetch-anchor-down");
    expect(anchor.fullRepaint).toBe(true);
    const base = 159; // bufferEdgeNum(down) = 最大序號
    expect(
      anchor.expect(null, { kind: "transient", cursorRowNum: base, curY: 5, curX: 0, rows: 24 })
    ).toBe(true);
    expect(
      anchor.expect(null, { kind: "transient", cursorRowNum: base, curY: 23, curX: 10, rows: 24 })
    ).toBe(false);
  });

  test("翻頁腿：250ms 沉默就要一次重畫；重畫後游標未動＝內容判到邊", () => {
    const { s, enqueued } = demandSession({ count: 60 });
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1);
    const page = enqueued[1];
    expect(page.kind).toBe("prefetch-down");
    // 翻頁腿刻意不掛 \f：有動的翻頁本來就確定性回應，附 \f 只是流量×2；
    // 板尾零回應那條由 askRedrawSoon 負責（與跳號腿的取捨不同，勿順手補齊）。
    expect(page.fullRepaint).toBeUndefined();
    expect(page.askRedrawSoon).toBe(true);
    // 重畫的全幅畫面（feeter 在）上游標仍在錨點 → {edge}（確定性到邊）。
    expect(page.expect(null, factsWithCursor(159))).toEqual(
      expect.objectContaining({ edge: true })
    );
  });

  test("翻頁腿（向下）：真板尾 PgDn 游標落置底列（cursorRowNum null）＝edge，不 miss", () => {
    // live 2026-07-08：落點在板尾的 demand-down，PgDn 回應把游標推到置底文列
    // （無序號 → cursorRowNum null）。舊 expect 對 null 一律 false → hard
    // timeout miss → 稍後 \f 探針回應變無主 settle → catch-all 誤降級 native
    //（「畫面偏離列表格式」banner）。同 _requestEnd 前例（不變量 3）：向下翻頁
    // 落在置底列＝板尾確認。
    const { s, enqueued } = demandSession({ count: 60 });
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1);
    const page = enqueued[1];
    expect(page.kind).toBe("prefetch-down");
    const pinnedFacts = { kind: "clean-list", cursorRowNum: null, curY: 22, curX: 0, rows: 24 };
    expect(page.expect(null, pinnedFacts)).toEqual(
      expect.objectContaining({ edge: true })
    );
    // onDone：landed null → _serverNum null、markEdge
    page.onDone({ edge: true, landed: null });
    expect(s._edgeDown).toBe(true);
    expect(s._serverNum).toBeNull();
  });

  test("翻頁腿（向下）：transient 幀但 park 指紋＋序號位移確定 → moved/edge（2026-07-11 錄製檔）", () => {
    // 板尾短頁可能因編號列過少被分類 transient（classify 短頁規則已放寬，但
    // 這裡是第二道防線）：游標停 entry 區 col≤1 且序號相對 base 位移已確定，
    // 不必等 clean-list 也能收腿——否則 timeout→探針 miss→無主 settle→誤降級。
    const { s, enqueued } = demandSession({ count: 60 });
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1);
    const page = enqueued[1];
    expect(page.kind).toBe("prefetch-down");
    const base = 159;
    const t = (over) =>
      page.expect(null, { kind: "transient", curY: 5, curX: 0, rows: 24, ...over });
    expect(t({ cursorRowNum: base + 6 })).toEqual(
      expect.objectContaining({ moved: true, landed: base + 6 })
    );
    expect(t({ cursorRowNum: base })).toEqual(
      expect.objectContaining({ edge: true })
    );
    // transient 的 null 可能只是半繪解析不到 → 不得判 edge，等探針幀。
    expect(t({ cursorRowNum: null })).toBe(false);
    // 沒 park（游標在底列打字區）→ 不是落點回應。
    expect(t({ cursorRowNum: base + 6, curY: 23, curX: 10 })).toBe(false);
  });

  test("翻頁腿（向上）：cursorRowNum null 不得判 edge（置底列只存在板尾）", () => {
    const { s, enqueued } = demandSession({ count: 60 });
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(-1);
    const page = enqueued[1];
    expect(page.kind).toBe("prefetch-up");
    expect(
      page.expect(null, { kind: "clean-list", cursorRowNum: null, curY: 22, curX: 0, rows: 24 })
    ).toBe(false);
  });

  test("開文 jump 腿：park 指紋＋目標序號（不因 v5 改動而變）", () => {
    const { s, enqueued } = demandSession({ count: 60 });
    s._selectedNum = 115;
    s._beginOpen();
    const jump = enqueued.find((c) => c.kind === "open-jump");
    expect(jump.fullRepaint).toBe(true);
    expect(
      jump.expect(null, { kind: "transient", cursorRowNum: 115, curY: 5, curX: 0, rows: 24 })
    ).toBe(true);
    expect(
      jump.expect(null, { kind: "prompt", cursorRowNum: 115, curY: 23, curX: 10, rows: 24 })
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2026-07-14 錄製檔：板尾（整板一頁）prefetch 探針幀被自己的腿消費後，同一個
// settle 進 reducer 時 inFlightKind 已 null → 被 active 的 catch-all 當無主
// transient 誤降級 functionMode（黏性 hold，不自動恢復）。真 CommandQueue 全鏈重現。
// ---------------------------------------------------------------------------
describe("被完成指令消費的 settle 不得誤降級（2026-07-14 錄製檔）", () => {
  afterEach(() => vi.useRealTimers());

  test("板尾 prefetch-down 零回應 → 探針 transient 幀判 edge → state 停 active", async () => {
    vi.useFakeTimers();
    const sent = [];
    const queue = new CommandQueue({ send: (k) => sent.push(k) });

    const rows = 24;
    const numStart = 100;
    const count = 60; // buffer 100..159，base = 159
    const base = numStart + count - 1;
    const mkRow = (n) =>
      ` ${String(n)} + 2 6/14 someoneA     □ [閒聊] 文章 ${n}`.padEnd(80);
    const lines = [];
    const nums = [];
    for (let i = 0; i < count; ++i) {
      nums.push(numStart + i);
      lines.push([...mkRow(numStart + i)].map((ch) => ({ ch, isLeadByte: false })));
    }
    // jump-park 後的畫面（協定 §4✚/§6）：底列空 → 永遠 transient；游標 park
    // 在 base 序號列。\f 探針重繪同一虛擬螢幕 → 探針幀也是這個形狀。
    const rowTexts = new Array(rows).fill("");
    rowTexts[5] = mkRow(base);
    const termBuf = {
      rows,
      cols: 80,
      listLines: lines,
      listLineNums: nums,
      lineChangeds: new Array(rows).fill(false),
      changed: false,
      addEventListener() {},
      notify() {},
      getRowText: (r) => rowTexts[r],
      isUnicolor: () => false,
      settleSnapshot: null,
    };
    const banners = [];
    const view = {
      hideCursor() {},
      showCursor() {},
      resetListAccumulation() {},
      flashListHint: (msg) => banners.push(msg),
      blacklist: new Set(),
      titleBlacklist: [],
    };
    const s = new ListSession({ conn: { send() {} } }, view, termBuf, queue);
    s.state = "active";
    s._boardName = "C_Chat";
    s._topNum = 110;
    s._selectedNum = 115;

    s._maybeDemand(1); // anchor jump "159\r" 上線
    expect(sent[0]).toBe(String(base) + "\r\f");

    // settle #1：anchor 落點（transient park）→ anchor 完成、page 腿接棒上線
    termBuf.settleSnapshot = {
      changedRows: new Set([5, 23]),
      cursorMoved: true,
      curX: 0,
      curY: 5,
    };
    s._onScreenSettled();
    expect(sent[1]).toBe("\x1b[6~");
    expect(s.state).toBe("active"); // page 腿 in flight → transient stay

    // 板尾零回應 → 沉默後要一次重畫（askRedrawSoon）
    vi.advanceTimersByTime(801);
    expect(sent[2]).toBe("\f");

    // settle #2：探針幀（同一 transient park，游標未動）→ expect 判 edge 完成。
    // 同一個 settle 接著進 reducer——不得被當無主 transient 降級。
    termBuf.settleSnapshot = {
      changedRows: new Set([0, 5]),
      cursorMoved: false,
      curX: 0,
      curY: 5,
    };
    s._onScreenSettled();
    expect(s._edgeDown).toBe(true); // edge 有收（markEdge）
    expect(s.state).toBe("active"); // 不降級
    expect(banners).toEqual([]); // 無「畫面偏離列表格式」banner
  });

  test("背景 prefetch 在線時開文：prefetch 一有答案就讓路，不必再等（偶發長凍結）", async () => {
    // 使用者回報：快速連按翻頁後馬上按 Enter 開文 → 畫面停住、顯示「開啟文章中／
    // 讀取中」，過一陣子才復原（常以「已切至原生模式」收場）。原因＝_beginOpen
    // 立刻 frozen＋吞鍵，但交易只是排進 pending：跳號原地不動時 PTT 零回應，
    // in-flight 的 prefetch anchor 要等滿自己的逾時。修法＝anchor 自帶 \f：PTT 必有
    // 一幀回答它，那一幀一到就讓路，不必再向 PTT 多要一次重畫。
    vi.useFakeTimers();
    const sent = [];
    const queue = new CommandQueue({ send: (k) => sent.push(k) });

    const rows = 24;
    const numStart = 100;
    const count = 60; // buffer 100..159，向下 anchor = 159
    const base = numStart + count - 1;
    const mkRow = (n) =>
      ` ${String(n)} + 2 6/14 someoneA     □ [閒聊] 文章 ${n}`.padEnd(80);
    const lines = [];
    const nums = [];
    for (let i = 0; i < count; ++i) {
      nums.push(numStart + i);
      lines.push([...mkRow(numStart + i)].map((ch) => ({ ch, isLeadByte: false })));
    }
    const rowTexts = new Array(rows).fill("");
    rowTexts[5] = mkRow(base); // anchor 落點（jump park，底列空 → transient）
    const termBuf = {
      rows,
      cols: 80,
      listLines: lines,
      listLineNums: nums,
      lineChangeds: new Array(rows).fill(false),
      changed: false,
      addEventListener() {},
      notify() {},
      getRowText: (r) => rowTexts[r],
      isUnicolor: () => false,
      settleSnapshot: null,
    };
    const view = {
      hideCursor() {},
      showCursor() {},
      resetListAccumulation() {},
      setListLoading() {},
      flashListHint() {},
      blacklist: new Set(),
      titleBlacklist: [],
    };
    const s = new ListSession({ conn: { send() {} } }, view, termBuf, queue);
    s.state = "active";
    s._boardName = "C_Chat";
    s._topNum = 110;
    s._selectedNum = 115;

    s._maybeDemand(1); // 背景 prefetch：anchor "159\r" 上線、page 腿排隊
    expect(sent).toEqual([String(base) + "\r\f"]);

    s.onKeyDown({ key: "Enter", preventDefault() {} }); // 使用者馬上開文
    expect(s.state).toBe("opening");
    expect(s._renderMode).toBe("frozen"); // 畫面已凍結、鍵被吞

    vi.advanceTimersByTime(300);
    expect(sent).toEqual([String(base) + "\r\f"]);

    // PTT 的回答＝anchor 的落點 → anchor 完成 → 開文交易立刻上線。
    termBuf.settleSnapshot = {
      changedRows: new Set([5, 23]),
      cursorMoved: true,
      curX: 0,
      curY: 5,
    };
    s._onScreenSettled();
    expect(sent[sent.length - 1]).toBe("115\r\f"); // open-jump
    vi.useRealTimers();
  });
});

// REGRESSION 2026-09-26（使用者回報「文章好讀偶爾失效，進文章停在原生」）：看板裡 `/` 搜標題 → 搜尋結果只有 6 篇 → 列表好讀
// 背景補頁送 `6⏎^L` 後就沒有下一腿了。舊版 server 跳號後底列留空（協定 §4 ✚，
// ^L 也補不回來）⇒ term_buf 判 pageState 0，列表在那張畫面靜置 ⇒ settled = 0。
// 使用者開 1 號文 ⇒ 文章踩 settled 0→3 進來，文章好讀只認 1|2→3 edge ⇒ 永遠不開。
// 修法：列表好讀自己開的文，落地時直接叫 ensureEnabledOnArticle（與 AID 跳文同一條
// 補償路線；edge 已開過時由它自己的 enabled gate no-op）。
describe("列表好讀開文落地：補開文章好讀，不依賴 settled 2→3 edge", () => {
  function openingSession() {
    const calls = [];
    const ctx = demandSession({ numStart: 1, count: 6 });
    ctx.s._core.easyReading = {
      ensureEnabledOnArticle: (...args) => calls.push(args),
    };
    ctx.s._forceRedraw = () => {};
    ctx.s.state = "opening";
    return { ...ctx, calls };
  }

  test("opening → 文章 settle ⇒ 呼叫 ensureEnabledOnArticle(allowRetry=true)", () => {
    const { s, calls } = openingSession();
    s._dispatch({ type: "settle", kind: "article" }, null);
    expect(s.state).toBe("suspended");
    expect(calls).toEqual([[true, "listOpen"]]);
  });

  test("不是自己開的文（原生鏡像下使用者開文）不代開：那條路由既有 edge 決定", () => {
    const { s, calls } = openingSession();
    s.state = "functionMode";
    s._dispatch({ type: "settle", kind: "article" }, null);
    expect(s.state).toBe("suspended");
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 卡住／凍結類回歸守護（2026-08 使用者回報「畫面停住、顯示處理中」）
// ---------------------------------------------------------------------------

// REGRESSION 2026-09-05（使用者回報「好讀列表有時 Home/End 會失效」）：
// _requestHome/_requestEnd 開頭是 `if (!this._queue.idle) return;` —— 佇列非
// idle 就把整個按鍵靜默丟掉：零 byte、零重繪、零提示，也不排隊重試。
// 觸發窗口極寬，因為 _moveSelection 尾端必定 _maybeDemand → _enqueuePrefetch，
// 剛按過任何導覽鍵佇列通常就非 idle；進板頭幾秒的鏈式補頁更是必中
// （實測進板後 0.5 秒內連續 4 筆 prefetch）。
describe("Home/End 不得因佇列忙碌而靜默丟棄", () => {
  // 有 in-flight（＋一筆排隊中）prefetch 的佇列。
  function busySession() {
    const ctx = demandSession();
    ctx.queue.idle = false;
    ctx.queue.inFlightKind = "prefetch-down";
    return ctx;
  }

  test("in-flight prefetch 時按 End 仍送得出去（舊碼靜默丟棄 → 紅）", () => {
    const { s, enqueued, queue } = busySession();
    s._requestEnd();
    const cmd = enqueued[enqueued.length - 1];
    expect(cmd.kind).toBe("jump-end");
    expect(cmd.keys).toBe("\x1b[4~");
    // 前景優先：排隊中的 prefetch 丟掉、在飛的那筆縮短等待（不 flush，
    // 否則還在線上的回應會變成無主 settle —— 不變量 7）。
    expect(queue.pendingKindFlushed).toBe("prefetch");
    expect(queue.expedited).toBe(250);
    expect(queue.flushed).toBeUndefined();
  });

  test("in-flight prefetch 時按 Home 仍送得出去", () => {
    const { s, enqueued, queue } = busySession();
    s._requestHome();
    const cmd = enqueued[enqueued.length - 1];
    expect(cmd.kind).toBe("jump-home");
    expect(cmd.keys).toBe("\x1b[1~");
    expect(queue.pendingKindFlushed).toBe("prefetch");
  });

  test("吞鍵不得無聲：排在背景命令後面時「讀取中…」要亮", () => {
    const { s, loading } = busySession();
    s._requestEnd();
    expect(loading[loading.length - 1]).toBe(true);
  });

  test("連按只排一筆（冪等，不把使用者拉去同一個落點兩次）", () => {
    const { s, enqueued } = busySession();
    s._requestEnd();
    s._requestEnd();
    s._requestHome(); // jump- 前綴共用 ⇒ 也被去重
    expect(enqueued.filter((c) => (c.kind || "").indexOf("jump-") === 0).length).toBe(1);
  });

  // 不變量 17 的殘留洞：buffer 裡一列編號都沒有時，舊碼 `anchor == null → return`
  // 讓 End 永遠送不出去 —— 而「唯一逃生口」正是這種畫面上的導覽鍵。
  test("buffer 沒有任何編號列時 End 仍送得出去（不變量 17 死局）", () => {
    const { s, enqueued } = demandSession();
    s._termBuf.listLineNums = [];
    s._requestEnd();
    const cmd = enqueued[enqueued.length - 1];
    expect(cmd.kind).toBe("jump-end");
    // 沒有錨點就不拿它當條件，落點指紋照舊判。
    expect(
      cmd.expect({}, { curY: 5, curX: 0, rows: 24, cursorRowNum: 7 })
    ).toBe(true);
  });

  // 樞紐必須等到命令真的送出才設：排在 prefetch 後面時提早設，會讓那筆 prefetch
  // 的 prune 用「保留第 1 篇所在的段」當樞紐，而第 1 篇還不在 buffer 裡。
  test("prunePivot 在 onSend 才設，不在 enqueue 當下", () => {
    const { s, enqueued } = busySession();
    s._prunePivotOverride = undefined;
    s._requestHome();
    expect(s._prunePivotOverride).toBeUndefined();
    enqueued[enqueued.length - 1].onSend();
    expect(s._prunePivotOverride).toBe(1);
  });
});

describe("讀取中指示與凍結的收尾（旗標洩漏）", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // _moveSelection 在「游標貼著 buffer 邊、server 端還有更多列」時亮起「讀取中…」
  // 膠囊。jump-end/jump-home 是它的 serverOp 出口，卻從不關掉 → 膠囊永久卡在
  // 右下角，直到開文／切原生／離板。↑ 在 buffer 頂端的 wrap 語意就會送 jump-end，
  // 極易踩到。
  test("_requestEnd onDone/onFail 都要關掉「讀取中…」", () => {
    for (const path of ["onDone", "onFail"]) {
      const { s, enqueued, loading } = demandSession();
      s._setLoading(true);
      s._requestEnd();
      const cmd = enqueued[enqueued.length - 1];
      expect(cmd.kind).toBe("jump-end");
      cmd[path]({});
      expect(loading[loading.length - 1]).toBe(false);
    }
  });

  test("_requestHome onDone/onFail 都要關掉「讀取中…」", () => {
    for (const path of ["onDone", "onFail"]) {
      const { s, enqueued, loading } = demandSession();
      s._setLoading(true);
      s._requestHome();
      const cmd = enqueued[enqueued.length - 1];
      expect(cmd.kind).toBe("jump-home");
      cmd[path]({});
      expect(loading[loading.length - 1]).toBe(false);
    }
  });

  // 保底看門狗：任何讓 frozen 沒有出口的路徑（回呼從未觸發、reducer 對該事件
  // 無轉移）都不得永久凍結——否則畫面永遠停住、鍵全被吞。
  test("交易回呼從未觸發時，凍結看門狗判定失敗並提示（不得無聲凍住）", () => {
    const { s, banners } = demandSession(); // mock queue：不跑任何 timer
    s._beginJumpNumber(500);
    expect(s._renderMode).toBe("frozen");
    vi.advanceTimersByTime(13000);
    expect(s.failed()).toBe(true);
    expect(banners.some((m) => m.includes("逾時"))).toBe(true);
  });

  test("_openFailed 在非 opening 狀態也判定失敗並提示（不得無聲凍住）", () => {
    const { s, banners } = demandSession();
    s._selectedNum = 115;
    s._beginOpen(); // frozen＋開文交易排隊
    expect(s._renderMode).toBe("frozen");
    s.state = "active";
    s._openFailed();
    expect(s.failed()).toBe(true);
    expect(banners.some((m) => m.includes("開啟文章失敗"))).toBe(true);
  });

  test("_openFailed 在文章已接手（suspended）後什麼都不做", () => {
    const { s } = demandSession();
    s._selectedNum = 115;
    s._beginOpen();
    s.state = "suspended";
    s._renderMode = "native";
    s._openFailed();
    expect(s.state).toBe("suspended");
    expect(s.failed()).toBe(false);
  });

  test("cleanup 會拆掉看門狗（不得在離板後才誤觸降級）", () => {
    const { s, banners } = demandSession();
    s._beginJumpNumber(500);
    s._cleanup();
    banners.length = 0;
    vi.advanceTimersByTime(13000);
    expect(banners).toEqual([]);
  });
});

// 遠跳落地後落點頁不在緩衝裡 ⇒ 整份重建（使用者回報「Home/End 有時失效、
// 體感只是移到列表頂/底部」）。
//
// 落點頁被 evict/prune 丟掉時，onDone 的 `_setCursorPos(seq, seq.length - 1)` 會落在
// **舊緩衝**的末列，接著 demand prefetch 用舊邊界當 anchor 跳號，連 server 游標一起
// 拉回舊位置。樞紐與順序已修（見上面兩組），這裡守的是最後一道：真的沒進緩衝就用
// 已驗證的 _beginJumpNumber 模式（落點頁 wholesale）收尾。
describe("遠跳落點頁被丟掉時改成重建", () => {
  // 落地幀的 facts：body 列的編號離 demandSession 的 100..159 極遠。
  function landingFacts(lo, cursorNum) {
    const facts = {
      rows: 24,
      curY: 5,
      curX: 0,
      boardName: "C_Chat",
      cursorRowNum: cursorNum == null ? lo + 2 : cursorNum,
      nums: new Array(24).fill(null),
      rowTexts: new Array(24).fill(""),
    };
    for (let i = 3; i <= 8; ++i) facts.nums[i] = lo + (i - 3);
    return facts;
  }

  function landEnd(h, lo, cursorNum) {
    h.s._requestEnd();
    const cmd = h.enqueued[h.enqueued.length - 1];
    cmd.onSend();
    const facts = landingFacts(lo, cursorNum);
    // 落點指紋：停在 entry 區、且不在舊底邊之前（不變量）。
    expect(cmd.expect({}, facts)).toBe(true);
    return { cmd, facts };
  }

  test("End：落點編號不在 buffer ⇒ _rebuild(landed, 'down')", () => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._topNum = 150;
    h.s._selectedNum = 155;
    const spy = vi.spyOn(h.s, "_rebuild").mockImplementation(() => {});
    const { cmd, facts } = landEnd(h, 9000);
    cmd.onDone();
    expect(spy).toHaveBeenCalledWith(facts, "down");
    expect(h.s._edgeDown).toBe(true);
  });

  test("End：落點頁真的在 buffer 裡 ⇒ 不重建（保住累積的緩衝）", () => {
    const h = demandSession({ numStart: 100, count: 60 }); // 100..159
    h.s._topNum = 150;
    h.s._selectedNum = 155;
    const spy = vi.spyOn(h.s, "_rebuild").mockImplementation(() => {});
    // 緩衝底端本來就是板尾：落點頁 154..159 整頁都已經在 buffer 裡。
    const { cmd } = landEnd(h, 154, 159);
    cmd.onDone();
    expect(spy).not.toHaveBeenCalled();
  });

  test("Home：第 1 篇不在 buffer ⇒ _rebuild(landed, 'up')", () => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._topNum = 110;
    h.s._selectedNum = 115;
    const spy = vi.spyOn(h.s, "_rebuild").mockImplementation(() => {});
    h.s._requestHome();
    const cmd = h.enqueued[h.enqueued.length - 1];
    cmd.onSend();
    const facts = landingFacts(1);
    facts.cursorRowNum = 1;
    expect(cmd.expect({}, facts)).toBe(true);
    cmd.onDone();
    expect(spy).toHaveBeenCalledWith(facts, "up");
    expect(h.s._edgeUp).toBe(true);
  });

  // _rebuild 的 `edge` 必須在 _demandDownIfWindowShort **之前**生效：板上沒有置底文時
  // _seedAnchors 確認不了邊界 ⇒ 會在真板尾送一個零回應的 PgDn
  //（docs/easy-reading-list.md「a full-page landing must not probe」）。
  describe("_rebuild 的 edge 參數", () => {
    // 讓 stub 的 notify 模擬 accumulate：重建清掉緩衝後把「落點短頁」填回去。
    function shortLandingSession(lo) {
      const h = demandSession({ numStart: 100, count: 60 });
      const mkRow = (n) => {
        const t = (" " + n + " + 2 6/14 someoneA     □ [閒聊] 文章 " + n).padEnd(80);
        return [...t].map((ch) => ({ ch, isLeadByte: false }));
      };
      h.termBuf.notify = () => {
        if (h.termBuf.listLineNums.length) return;
        for (let n = lo; n < lo + 6; ++n) {
          h.termBuf.listLineNums.push(n);
          h.termBuf.listLines.push(mkRow(n));
        }
      };
      return h;
    }

    test("edge='down'：板尾落點不得再往下探測", () => {
      const h = shortLandingSession(9000);
      h.s._rebuild(landingFacts(9000), "down");
      expect(h.s._edgeDown).toBe(true);
      expect(
        h.enqueued.filter((c) => (c.kind || "").indexOf("prefetch") === 0)
      ).toEqual([]);
    });

    test("不帶 edge（一般 rebuild）短頁仍要往下補頁", () => {
      const h = shortLandingSession(9000);
      h.s._rebuild(landingFacts(9000));
      expect(h.s._edgeDown).toBe(false);
      const pf = h.enqueued.filter(
        (c) => (c.kind || "").indexOf("prefetch") === 0
      );
      expect(pf.length).toBeGreaterThan(0);
    });
  });
});

// ---------------------------------------------------------------------------
// 2026-07-07 使用者回報三 bug 的回歸守護
// ---------------------------------------------------------------------------

// 建 24 行 clean-list facts：body 列 3 起放 startNum..startNum+count-1
//（count<20 = 部分頁，其餘列空白——select 退出落點的真實形狀）。
function pageFacts(startNum, cursorNum, count = 20) {
  const rowTexts = new Array(24).fill("");
  const nums = new Array(24).fill(null);
  rowTexts[0] = "【板主:abc】[哈拉]           看板《C_Chat》";
  let curY = 3;
  for (let r = 3; r < 3 + count && r <= 22; ++r) {
    const n = startNum + (r - 3);
    nums[r] = n;
    rowTexts[r] = ` ${n} + 2 6/14 someoneA     □ [閒聊] 文章 ${n}`;
    if (n === cursorNum) curY = r;
  }
  rowTexts[23] = "  文章選讀  (y)回應(X)推文";
  return {
    kind: "clean-list",
    boardName: "C_Chat",
    rowTexts,
    nums,
    rows: 24,
    curX: 1,
    curY,
    cursorRowNum: cursorNum,
  };
}

describe("bug：rebuild 落點下方未緩衝 → 自動 demand-down（不等使用者按鍵）", () => {
  // 症狀：搜尋退出回主列表（rebuild），落點＝帳號已讀進度、fill 只向上，
  // 視窗下方整片空白，要動一下鍵盤才開始讀取。rebuild 後必須自動補下方。
  test("rebuild 落點頁不滿版（下方空白列）→ 先 enqueue prefetch-down", () => {
    const { s, enqueued } = demandSession({ count: 6, numStart: 100 });
    const buf = s._termBuf;
    // select 退出的真實形狀：server 幀只畫到已讀進度（6 列），其餘空白。
    const facts = pageFacts(100, 105, 6);
    // 模擬 accumulate：_rebuild 清空後 notify（_forceRedraw）把落點頁收進 buffer。
    buf.notify = () => {
      if (!buf.listLineNums.length) {
        for (let i = 0; i < 6; ++i) {
          buf.listLineNums.push(100 + i);
          buf.listLines.push([]);
        }
      }
    };
    s._rebuild(facts);
    expect(enqueued.length).toBeGreaterThan(0);
    // 第一優先＝補視窗下方（anchor-down 腿），不是向上 fill。
    expect(enqueued[0].kind).toBe("prefetch-anchor-down");
  });
  test("rebuild 落點頁已滿版 → 不 demand-down（板尾零回應探測的 live race 迴避）", () => {
    const { s, enqueued } = demandSession({ count: 20, numStart: 100 });
    const buf = s._termBuf;
    const facts = pageFacts(100, 119); // 完整 20 列，游標在最後一列
    buf.notify = () => {
      if (!buf.listLineNums.length) {
        for (let i = 0; i < 20; ++i) {
          buf.listLineNums.push(100 + i);
          buf.listLines.push([]);
        }
      }
    };
    s._rebuild(facts);
    // 只允許向上 fill（或什麼都不做），不得出現 down 腿。
    expect(enqueued.every((c) => !/down/.test(c.kind))).toBe(true);
  });
  test("demand 鏈收尾後接回背景 fill（moved onDone 呼叫 _maybeFill）", () => {
    const { s, enqueued, queue } = demandSession({ count: 60 });
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1);
    const page = enqueued[enqueued.length - 1];
    expect(page.kind).toBe("prefetch-down");
    // headroom 已滿（landed 遠超）→ 鏈不再 demand；queue idle 時應轉回 fill-up。
    let filled = false;
    s._maybeFill = () => {
      filled = true;
    };
    queue.idle = true;
    page.onDone({ moved: true, landed: 260 });
    expect(filled).toBe(true);
  });
});

describe("_lastReadTitle 生命週期（last-read 高亮的 currtitle 鏡像）", () => {
  // pttbbs 的 currtitle 是 per-login 全域（bbs.c readdoent:830 跨板都比對），
  // 且 title key 與序號空間無關 → seed/rebuild/resume 一律保留（新幀會重教），
  // 只有 cleanup（功能關閉）歸零。noteLastRead(null) 不得清掉已知值（開文教學
  // 找不到列時 fail-safe 保持現狀）。
  test("noteLastRead 更新；seed/rebuild 保留；_cleanup 重置為 null", () => {
    const { s } = demandSession({ count: 20 });
    s.noteLastRead("[ON] MyGO全體SR卡面公布");
    expect(s._lastReadTitle).toBe("[ON] MyGO全體SR卡面公布");
    s.noteLastRead(null); // fail-safe：教不到就維持原值
    expect(s._lastReadTitle).toBe("[ON] MyGO全體SR卡面公布");
    s._seed(pageFacts(100, 115));
    expect(s._lastReadTitle).toBe("[ON] MyGO全體SR卡面公布");
    s._rebuild(pageFacts(100, 115));
    expect(s._lastReadTitle).toBe("[ON] MyGO全體SR卡面公布");
    s._view.hideListOverlay = null;
    s._cleanup();
    expect(s._lastReadTitle).toBe(null);
  });
  test("_resumeBuffer 保留 _lastReadTitle（re-seed 幀重教，殘值無害）", () => {
    const { s } = demandSession({ count: 20 });
    s.noteLastRead("[閒聊] 某篇");
    s._resumeBuffer(pageFacts(100, 115));
    expect(s._lastReadTitle).toBe("[閒聊] 某篇");
  });
});

describe("_beginPassthroughBytes fast path — server 游標已同步時跳過 sync-jump 腿", () => {
  // PttChrome's own serialized sequence (search, mark read, refresh) skips the
  // jump when the real cursor is already on the selection: no round trip.
  test("seed 落點（server 游標=選取）後按 ] → 免 sync 腿、切原生＋native-key 單腿", () => {
    const { s, enqueued } = demandSession({ count: 20, numStart: 100 });
    s._view.flashListHint = () => {};
    s._seed(pageFacts(100, 115)); // server 游標=115=選取
    enqueued.length = 0;
    s._beginPassthroughBytes("]");
    expect(enqueued.length).toBe(1);
    expect(enqueued[0].kind).toBe("native-key");
    expect(enqueued[0].keys).toBe("]");
    expect(s._renderMode).toBe("native");
  });
  test("本地導覽移動選取後（server 游標≠選取）→ 先 native-sync-jump 腿", () => {
    const { s, enqueued } = demandSession({ count: 20, numStart: 100 });
    const sent = [];
    s._core.conn.send = (d) => sent.push(d);
    s._view.flashListHint = () => {};
    s._seed(pageFacts(100, 115));
    s._selectedNum = 110; // 本地移動，server 游標仍在 115
    enqueued.length = 0;
    s._beginPassthroughBytes("]");
    expect(enqueued[0].kind).toBe("native-sync-jump");
    expect(enqueued[0].keys).toBe("110\r");
    expect(enqueued.length).toBe(1); // sync 完成前不得送鍵
    enqueued[0].onDone();
    expect(enqueued[1].kind).toBe("native-key");
    expect(enqueued[1].keys).toBe("]");
    expect(sent).toEqual([]); // 全程走 queue，不裸送
  });
  test("prefetch 落地會移走 server 游標 → 之後的 ] 回到 sync 腿", () => {
    const { s, enqueued } = demandSession({ count: 60 });
    s._view.flashListHint = () => {};
    s._seed(pageFacts(100, 115)); // _serverNum=115
    // _seed 清了 fake buffer（harness notify 不做 accumulate）——還原
    const buf = s._termBuf;
    for (let i = 0; i < 60; ++i) {
      buf.listLineNums.push(100 + i);
      buf.listLines.push([]);
    }
    s._topNum = 110;
    s._selectedNum = 115;
    s._maybeDemand(1); // anchor+page
    const page = enqueued[enqueued.length - 1];
    page.onDone({ moved: true, landed: 160 }); // server 游標=160
    enqueued.length = 0;
    s._beginPassthroughBytes("]");
    expect(enqueued[0].kind).toBe("native-sync-jump");
  });
});

describe("currentAnchor（AID 返回用的列表座標）", () => {
  // 兩次 live 實測誤跳（2026-08-13）都指向同一件事：能當返回座標的只有「我方
  // 序列化開文時用的序號」(_openedNum)，_selectedNum 不行。
  test("我方開文後：回傳 board + 該序號 + last-read subject", () => {
    const { s } = demandSession({ count: 20 });
    s._openedNum = 352295;
    s.noteLastRead("[閒聊] 某篇");
    expect(s.currentAnchor()).toEqual({
      board: "C_Chat",
      num: 352295,
      subject: "[閒聊] 某篇"
    });
  });

  test("REGRESSION 置底文（pinned，無序號）→ 沒有座標", () => {
    // 開的是 C_Chat 板規（置底）走 _beginOpenPinned，不設 _openedNum；
    // _selectedNum 還留著上一個數字選取的殘值 → 用它會開到不相干的文章。
    const { s } = demandSession({ count: 20 });
    s._selectedNum = 352295; // 殘值
    s._selectedPinnedKey = "[公告] C_Chat板板規";
    expect(s.currentAnchor()).toBe(null);
  });

  test("REGRESSION 原生模式下游標自己動過（functionMode）→ 沒有座標", () => {
    // 按 Q 開文章資訊框就會進 functionMode：之後的方向鍵是 passthrough，
    // server 游標移動而 _selectedNum 停在舊值。
    const { s } = demandSession({ count: 20 });
    s._openedNum = 5;
    s._selectedNum = 5;
    s._enterFunctionMode();
    s._selectedNum = 5; // 殘值猶在
    expect(s.currentAnchor()).toBe(null);
  });

  test("板名被原生插曲清掉 → 仍回傳序號，board 為 null 由呼叫端遞補", () => {
    const { s } = demandSession({ count: 20 });
    s._boardName = null;
    s._openedNum = 352295;
    expect(s.currentAnchor().num).toBe(352295);
    expect(s.currentAnchor().board).toBe(null);
  });

  test("使用者按 ] 跳到下一篇（noteLeftPost）→ 座標作廢", () => {
    const { s } = demandSession({ count: 20 });
    s._openedNum = 5;
    s.noteLeftPost();
    expect(s.currentAnchor()).toBe(null);
  });

  test("什麼都沒開 → null", () => {
    const { s } = demandSession({ count: 20 });
    expect(s.currentAnchor()).toBe(null);
  });
});

// ---------------------------------------------------------------------------
// 無編號列的 clean-list 幀不得 engage（不變量 17）
// ---------------------------------------------------------------------------
// 使用者回報「列表好讀卡在一頁、PgUp 沒反應；切原生會暫時恢復，進出一篇文章
// 就正常」。debug 錄製檔 20260820-015809：→ 進板後 server 只畫得出兩列 ★置底文
//（getkeep 還原的閱讀位置剛好在板尾 ⇒ top_ln 落在置底列，readdoent 畫兩列就
// clrtobot），這一幀通過板尾短頁放寬規則判 clean-list → seed，但 buffer 收進來
// 的兩列都沒有序號 ⇒ bufferEdgeNum 回 null ⇒ 錨定式 prefetch 的每條腿
//（_startFill/_maybeFill/_maybeDemand/_requestEnd）全在 base==null 靜默 return。
// 導覽鍵在那兩列裡原地打轉、零網路、連「讀取中…」都不亮 = 永久卡死
//（唯一逃生口是 Home 的 serverOp）。
describe("無編號列的 clean-list 幀（只剩置底文的頁）不得 seed 出無錨點 buffer", () => {
  const PINNED = "  ★ 27 6/09     arrenwu     □ [公告] 板規與置底";
  const NUMBERED = " 353500 + 7/11 SaberMyWifi  □ [閒聊] 板尾文章";

  // 錄製檔那一幀的形狀：row0/row2/row23 是先前整頁重繪留下的（本次 partial
  // redraw 只改 row2 col10 之後，所以「編號」表頭還在），entry 區只剩兩列置底。
  function frame(entryRows, totalRows = 24) {
    const rowTexts = new Array(totalRows).fill("");
    rowTexts[0] = listRows[0];
    rowTexts[1] = listRows[1];
    rowTexts[2] = listRows[2];
    for (const [r, text] of Object.entries(entryRows)) rowTexts[Number(r)] = text;
    rowTexts[totalRows - 1] = listRows[23];
    return rowTexts;
  }

  // PTT's page of a list with articles before it, down to its last row.
  const fullFrame = (totalRows = 24) => frame(Object.fromEntries(
    Array.from({ length: totalRows - 4 }, (_, i) => [i + 3, `${i ? " " : ">"}  ${3400 + i} + 7/11 SaberMyWifi  □ [閒聊] 第 ${i} 篇`])
  ), totalRows);

  // 進板落點 session：state=idle、pref 開，termBuf 的 notify 模擬 accumulate
  // 把當前幀收進 buffer（真實 _forceRedraw 的同步累積）。
  function landingSession(rowTexts, curY, totalRows = 24) {
    window.localStorage.setItem(
      "pttchrome.pref.v1",
      JSON.stringify({ values: { enableEasyReading: true } })
    );
    const enqueued = [];
    const banners = [];
    const view = {
      hideCursor() {},
      showCursor() {},
      resetListAccumulation() {},
      setListLoading() {},
      flashListHint: (msg) => banners.push(msg),
      copyListScreen: () => [...rowTexts],
      accumulateListLines: (screen) => accumulate(screen),
      blacklist: new Set(),
      titleBlacklist: [],
    };
    const mkRow = (text) =>
      [...text.padEnd(80)].map((ch) => ({ ch, isLeadByte: false }));
    // The rows of `texts` join the list by number, as held_list.js does.
    const accumulate = (texts) => {
      const at = new Map(termBuf.listLineNums.map((n, i) => [n ?? "★" + i, [n, termBuf.listLines[i]]]));
      let pinned = 0;
      for (let r = 3; r <= totalRows - 2; ++r) {
        const text = texts[r];
        if (!text || !text.trim()) continue;
        const n = /^[>\s]*(\d+)\s/.exec(text);
        at.set(n ? +n[1] : "★" + pinned++, [n ? +n[1] : null, mkRow(text)]);
      }
      const rows = [...at.values()].sort((a, b) => (a[0] ?? 1e9) - (b[0] ?? 1e9));
      termBuf.listLineNums = rows.map(([n]) => n);
      termBuf.listLines = rows.map(([, row]) => row);
    };
    const termBuf = {
      rows: totalRows,
      cols: 80,
      listLines: [],
      listLineNums: [],
      lineChangeds: new Array(totalRows).fill(false),
      changed: false,
      startedEasyReading: false,
      addEventListener() {},
      getRowText: (r) => rowTexts[r],
      isUnicolor: () => true,
      settleSnapshot: { changedRows: new Set([3, 4]), cursorMoved: true, curX: 0, curY },
      notify() {
        if (!this.listLineNums.length || s.readsListRows() != null) accumulate(rowTexts);
      },
    };
    const queue = {
      idle: true,
      inFlightKind: null,
      flush() {},
      flushOwner() {},
      flushPending() {},
      flushPendingKind() {},
      hasKind: () => false,
      enqueue: (cmd) => enqueued.push(cmd),
      onSettle: () => undefined,
    };
    const s = new ListSession({ conn: { send() {} } }, view, termBuf, queue);
    return { s, enqueued, banners, termBuf };
  }

  test("initial presentation query uses the numbered-row guard without seeding or sending", () => {
    const rowTexts = fullFrame();
    const { s, enqueued, termBuf } = landingSession(rowTexts, 3);
    termBuf.cur_x = 0;
    termBuf.cur_y = 3;
    expect(s.awaitingPresentation()).toBe(true);
    expect(s.state).toBe("idle");
    expect(termBuf.listLines).toEqual([]);
    expect(enqueued).toEqual([]);
    for (const state of ["functionMode", "suspended", "opening", "active"]) {
      s.state = state;
      expect(s.awaitingPresentation()).toBe(false);
    }
    s.state = "idle";
    termBuf.startedEasyReading = true;
    expect(s.awaitingPresentation()).toBe(false);
  });

  test("initial presentation query holds a pinned-only page, whose list starts from the page before (#481)", () => {
    const { s, termBuf, enqueued } = landingSession(frame({ 3: ">" + PINNED.slice(1), 4: PINNED }), 3);
    termBuf.cur_x = 0;
    termBuf.cur_y = 3;
    expect(s.awaitingPresentation()).toBe(true);
    expect(s.state).toBe("idle");
    expect(enqueued).toEqual([]);
  });

  test("分類器不變：兩列 ★置底＋空白仍是 clean-list（不變量 3a 的板尾保護不動）", () => {
    const rowTexts = frame({ 3: ">" + PINNED.slice(1), 4: PINNED });
    expect(
      classifyListScreen(facts({ rowTexts, curY: 3, curX: 0 })).kind
    ).toBe("clean-list");
  });

  // Entering a board whose page holds ★ rows only (#481): the page before is
  // asked for once, and the frames are held until it is there.
  const pinnedLanding = () => {
    const rowTexts = frame({ 3: ">" + PINNED.slice(1), 4: PINNED });
    const h = landingSession(rowTexts, 3);
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    h.s._onScreenSettled();
    // PTT's next page, its cursor on the first row.
    h.answer = entryRows => {
      const next = frame(entryRows);
      for (let r = 0; r < next.length; ++r) rowTexts[r] = next[r];
      return h.s._collectFacts(null);
    };
    return h;
  };

  test("REGRESSION a landing on ★ rows only seeds no anchorless buffer: one Page Up, held meanwhile", () => {
    const { s, enqueued, banners, termBuf } = pinnedLanding();
    expect(s.state).toBe("functionMode");
    expect(s.awaitingPresentation()).toBe(true);
    expect(enqueued.map(c => [c.kind, c.keys, c.fullRepaint])).toEqual([["first-page", "\x1b[5~", true]]);
    expect(banners).toEqual([]);
    expect(termBuf.listLines).toEqual([]);
    // The same page settling again asks for nothing more.
    s._onScreenSettled();
    expect(enqueued).toHaveLength(1);
  });

  test("the list starts from the page before's numbered rows, its newest article selected", () => {
    const { s, enqueued, answer } = pinnedLanding();
    const page = answer({ 3: "> 3499 + 7/11 SaberMyWifi  □ [閒聊] 前一篇", 4: "   3500 + 7/11 SaberMyWifi  □ [閒聊] 最後一篇" });
    const landed = enqueued[0].expect(null, page);
    expect(landed).toBeTruthy();
    enqueued[0].onDone(landed);
    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect(s.awaitingPresentation()).toBe(false);
    expect(s._selectedNum).toBe(3500);
    expect(s._edgeUp).toBe(false);
    expect(enqueued.some(c => c.kind.startsWith("prefetch"))).toBe(true);
  });

  test("still no numbered row: the ★ rows are the whole list, and nothing more is read", () => {
    const { s, enqueued, banners } = pinnedLanding();
    const landed = enqueued[0].expect(null, s._collectFacts(null));
    expect(landed).toBeTruthy();
    enqueued[0].onDone(landed);
    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect([s._edgeUp, s._edgeDown]).toEqual([true, true]);
    expect(enqueued).toHaveLength(1);
    expect(banners).toEqual([]);
    s._onScreenSettled();
    expect(s.state).toBe("active");
    expect(enqueued).toHaveLength(1);
  });

  test("★ rows a passing run left are no held list: the page before is asked for", () => {
    const { s, enqueued } = pinnedLanding();
    enqueued[0].onFlushed();
    s._termBuf.notify();
    s._boardName = s._collectFacts(null).boardName;
    s.state = "suspended";
    s._holdReason = null;
    expect(s.awaitingPresentation()).toBe(true);
    s._onScreenSettled();
    expect(s._termBuf.listLines).toHaveLength(2);
    expect(s.state).toBe("functionMode");
    expect(enqueued.map(c => c.kind)).toEqual(["first-page", "first-page"]);
  });

  test("on a board of ★ rows only PTT's cursor reaches a row from End, with no number to jump to", () => {
    const { s, enqueued } = pinnedLanding();
    enqueued[0].onDone(enqueued[0].expect(null, s._collectFacts(null)));
    expect(s._canPinnedCursorSync()).toBe(true);
    s._enqueuePinnedCursorSync("open-pinned", () => {}, () => {});
    expect([enqueued[1].kind, enqueued[1].keys, enqueued[1].fullRepaint]).toEqual(["open-pinned-end", "\x1b[4~", true]);
  });

  test("no answer to the Page Up: the ★ rows show with a message, never the native screen", () => {
    const { s, enqueued, banners } = pinnedLanding();
    enqueued[0].onFail("miss", null);
    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect(s._edgeUp).toBe(false);
    expect(banners).toEqual([i18n("list_pageBeforeTimeout")]);
  });

  test("the reader acts while the page before is on its way: the list shows now, and the page joins it", () => {
    const { s, enqueued, answer, termBuf } = pinnedLanding();
    expect(s.waitsForFirstPage()).toBe(true);
    expect(s.startNow()).toBe(true);
    expect([s.state, s._renderMode]).toEqual(["active", "buffer"]);
    expect(s.waitsForFirstPage()).toBe(false);
    expect(s.startNow()).toBe(false);
    expect(termBuf.listLineNums).toEqual([null, null]);
    const page = answer({ 3: "> 3499 + 7/11 SaberMyWifi  □ [閒聊] 前一篇", 4: "   3500 + 7/11 SaberMyWifi  □ [閒聊] 最後一篇" });
    s._queue.inFlightKind = "first-page";
    termBuf.notify();
    enqueued[0].onDone(enqueued[0].expect(null, page));
    expect(termBuf.listLineNums.filter(n => n != null)).toEqual([3499, 3500]);
    expect(s.state).toBe("active");
  });

  test("on a loading page the wait goes on: what the reader does there is the page's own", () => {
    const { s } = pinnedLanding();
    s._core.articleGestures = { entry: { waiting: true } };
    expect(s.startNow()).toBe(false);
    expect(s.waitsForFirstPage()).toBe(true);
  });

  test("a wait whose command left the queue looks at PTT's screen again", () => {
    const { s, enqueued, banners } = pinnedLanding();
    enqueued[0].onFlushed();
    expect(s.waitsForFirstPage()).toBe(false);
    expect([s.state, s._holdReason]).toEqual(["functionMode", "passthrough"]);
    expect(banners).toEqual([]);
  });

  // Entering a board where PTT kept a place near its end (#569): its page
  // ends in the middle of the screen.
  const shortLanding = () => {
    const rowTexts = frame({
      3: "   3499 + 7/11 SaberMyWifi  □ [閒聊] 前一篇",
      4: "> 3500 + 7/11 SaberMyWifi  □ [閒聊] 游標在這",
      5: "   3501 + 7/11 SaberMyWifi  □ [閒聊] 最後一篇",
    });
    const h = landingSession(rowTexts, 4);
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 4;
    h.s._onScreenSettled();
    h.answer = entryRows => {
      const next = frame(entryRows);
      for (let r = 0; r < next.length; ++r) rowTexts[r] = next[r];
      h.termBuf.cur_y = 3;
      return h.s._collectFacts(null);
    };
    return h;
  };

  test("a short page: one Page Up, and the list starts with both pages, PTT's row selected", () => {
    const { s, enqueued, answer, termBuf } = shortLanding();
    expect(s.awaitingPresentation()).toBe(true);
    expect(enqueued.map(c => [c.kind, c.keys])).toEqual([["first-page", "\x1b[5~"]]);
    expect(termBuf.listLines).toEqual([]);
    // PTT's first page again is no answer.
    expect(enqueued[0].expect(null, s._collectFacts(null))).toBe(false);
    const page = answer({ 3: "> 3497 + 7/11 SaberMyWifi  □ [閒聊] 三", 4: "   3498 + 7/11 SaberMyWifi  □ [閒聊] 四" });
    enqueued[0].onDone(enqueued[0].expect(null, page));
    expect([s.state, s._renderMode]).toEqual(["active", "buffer"]);
    expect(s._selectedNum).toBe(3500);
    expect(termBuf.listLineNums).toEqual([3497, 3498, 3499, 3500, 3501]);
    // Nothing is below a short page, and reading on goes up only.
    expect([s._edgeUp, s._edgeDown]).toEqual([false, true]);
    expect(enqueued.slice(1).every(c => c.kind === "prefetch-up" || c.kind === "prefetch-anchor-up")).toBe(true);
  });

  test("a short page PTT stays silent after: its rows show with a message", () => {
    const { s, enqueued, banners, termBuf } = shortLanding();
    enqueued[0].onFail("miss", null);
    expect([s.state, s._renderMode]).toEqual(["active", "buffer"]);
    expect(termBuf.listLineNums).toEqual([3499, 3500, 3501]);
    expect(s._selectedNum).toBe(3500);
    expect(banners).toEqual([i18n("list_pageBeforeTimeout")]);
    // Nothing more is asked until the reader does.
    expect(enqueued).toHaveLength(1);
  });

  test("a short page with number 1 on it is the whole list: it starts at once", () => {
    const { s, enqueued, termBuf } = landingSession(frame({
      3: ">    1 + 7/11 SaberMyWifi  □ [閒聊] 一",
      4: "      2 + 7/11 SaberMyWifi  □ [閒聊] 二",
    }), 3);
    termBuf.cur_x = 0;
    termBuf.cur_y = 3;
    s._onScreenSettled();
    expect(s.state).toBe("active");
    expect(enqueued.some(c => c.kind === "first-page")).toBe(false);
  });

  test("a list started while the command that opened its board was on PTT's line reads on once that is free, unless it was left", () => {
    for (const kind of ["brd-open-board", "aid-open"]) for (const left of [false, true]) {
      const { s, enqueued, termBuf } = landingSession(fullFrame(), 3);
      termBuf.cur_x = 0;
      termBuf.cur_y = 3;
      Object.assign(s._queue, { idle: false, inFlightKind: kind });
      s._onScreenSettled();
      expect(enqueued).toEqual([]);
      Object.assign(s._queue, { idle: true, inFlightKind: null });
      if (left) s.state = "suspended";
      s.onWireIdle();
      const reads = kind === "brd-open-board" && !left;
      expect(enqueued.length > 0).toBe(reads);
      const sent = enqueued.length;
      s.onWireIdle();
      expect(enqueued).toHaveLength(sent);
    }
  });

  test("a whole list opened from a board list asks for nothing once the line is free", () => {
    const { s, enqueued, termBuf } = landingSession(frame({
      3: ">    1 + 7/11 SaberMyWifi  □ [閒聊] 一",
      4: "      2 + 7/11 SaberMyWifi  □ [閒聊] 二",
    }), 3);
    termBuf.cur_x = 0;
    termBuf.cur_y = 3;
    Object.assign(s._queue, { idle: false, inFlightKind: "brd-open-board" });
    s._onScreenSettled();
    termBuf.listLineNums = [1, 2];
    Object.assign(s._queue, { idle: true, inFlightKind: null });
    s.onWireIdle();
    expect(enqueued).toEqual([]);
  });

  test("the short page a link's route left behind is no list to come back to: the page before is read", () => {
    const { s, enqueued, termBuf } = landingSession(frame({
      3: "   3499 + 7/11 SaberMyWifi  □ [閒聊] 前一篇",
      4: "> 3500 + 7/11 SaberMyWifi  □ [閒聊] 最後一篇",
    }), 4);
    termBuf.cur_x = 0;
    termBuf.cur_y = 4;
    Object.assign(s._queue, { idle: false, inFlightKind: "aid-search" });
    s._onScreenSettled();
    expect([s.state, enqueued.length]).toEqual(["active", 0]);
    // The article the link opened, then Back.
    s.state = "suspended";
    s._renderMode = "native";
    Object.assign(s._queue, { idle: true, inFlightKind: null });
    expect(s.awaitingPresentation()).toBe(true);
    s._onScreenSettled();
    expect(enqueued.map(c => c.kind)).toEqual(["first-page"]);
    // PTT silent: the rows stay, and the next Back asks for nothing.
    enqueued[0].onFail("miss", null);
    s.state = "suspended";
    s._renderMode = "native";
    s._onScreenSettled();
    expect(s.state).toBe("active");
    expect(enqueued).toHaveLength(1);
  });

  test("no answer to the Page Up of a board a Back left: nothing is told over the page revealed", () => {
    const { s, enqueued, banners } = pinnedLanding();
    s._core.articleGestures = { leavesOpen: () => true, pagePresented() {} };
    enqueued[0].onFail("miss", null);
    expect(s.state).toBe("active");
    expect(banners).toEqual([]);
  });

  test("no answer to the Page Up under a layer a Back revealed: the stack speaks for that page", () => {
    const { s, enqueued, banners } = shortLanding();
    s._core.navigationStack = { handingOff: true };
    enqueued[0].onFail("miss", null);
    expect(s.state).toBe("active");
    expect(banners).toEqual([]);
  });

  test("the reader left the board meanwhile: PTT's screen decides", () => {
    const { s, enqueued, answer } = pinnedLanding();
    answer({});
    s._collectFacts = () => ({ kind: "menu", rowTexts: [], nums: [], rows: 24, curX: 0, curY: 0 });
    enqueued[0].onFail("miss", null);
    expect(s.state).toBe("idle");
    expect(s.awaitingPresentation()).toBe(false);
  });

  test("板尾短頁只剩 1 列編號＋置底 → 照常 engage（不變量 3a 不被誤殺）", () => {
    const rowTexts = frame({ 3: ">" + NUMBERED.slice(1), 4: PINNED, 5: PINNED });
    const { s, enqueued, termBuf } = landingSession(rowTexts, 3);
    termBuf.cur_x = 0;
    termBuf.cur_y = 3;
    s._onScreenSettled();
    frame({ 3: ">" + NUMBERED.slice(1).replace("353500", "353499") }).forEach((text, r) => { rowTexts[r] = text; });
    enqueued[0].onDone(enqueued[0].expect(null, s._collectFacts(null)));
    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    // 有錨點 ⇒ 背景 fill 真的送得出去（無錨點時這裡會是空陣列＝卡死）
    expect(enqueued.slice(1).some((c) => c.kind.startsWith("prefetch"))).toBe(true);
  });

  // REGRESSION：設定頁「BBS 終端機大小 → 固定字體大小」的列數由視窗高度反推
  // （term_size.calcTermSize），可視高 > 480px 就 > 24 列 ⇒ 舊碼 `_engageEligible`
  // 的 `rows === 24` 讓列表好讀整個靜默失效，連帶右鍵選單的「前已讀後未讀」
  // 也一起消失（它要 listSession.markReadTargetAtRow，session 沒 active 就回 null）。
  // 下界 24 照 server 端的 clamp（mbbsd/term.c:55）。
  test("REGRESSION：非 24 列的終端機（固定字體大小模式）照常 engage", () => {
    const rowTexts = fullFrame(40);
    const { s } = landingSession(rowTexts, 3, 40);
    expect(s._engageEligible()).toBe(true);
    s._onScreenSettled();
    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    // 接管了 ⇒ 右鍵選單的「前已讀後未讀」拿得到目標（消失的那個症狀）。
    expect(s.markReadTargetAtRow(LIST_HEADER_ROWS)).toEqual({
      num: 3400,
    });
  });
});

// ---------------------------------------------------------------------------
// 捲動（瀏覽器原生；session 只維護內容錨 + demand）
// ---------------------------------------------------------------------------

// 捲動視口的替身（真的那個是 render/screen.js 的 .listBodyView）。scrollTop 是
// 唯一真相源，session 只從它擷取錨、往它寫還原後的位置。
// `live`＝視口節點現在還在 DOM 上嗎。文章／原生鏡像期間 .listBodyView 會被
// _patchRows 移出容器，**detached 節點的 scrollTop 恆為 0**（那是「沒有資訊」，
// 不是「捲到最上面」）——退文回列表的錨定就是在這個縫上壞掉的。
function fakeScreen(top, viewportPx, live = true) {
  return {
    top: top,
    live: live,
    hasListViewport() { return this.live; },
    getListScrollTop() { return this.live ? this.top : 0; },
    getListViewportPx() { return this.live ? viewportPx : 0; },
    setListScrollTop(px) { this.top = px; },
    scrollListTo(px) { this.top = px; },
  };
}

describe("原生捲動：scroll 事件的處置", () => {
  // buffer：序號 100..159（60 列），B=20，列高 20px ⇒ 內容 1200px、視口 400px、
  // maxScrollTop=800。兩邊 edge 預設都已確認 ⇒ 任何 enqueue 都代表偷送了東西。
  const setup = () => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._renderMode = "buffer";
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    h.s._topNum = 110; // 視口頂＝序列位置 10
    h.s._selectedNum = 115; // 游標＝序列位置 15
    h.termBuf.notify = vi.fn();
    h.screen = fakeScreen(10 * 20, 20 * 20);
    h.s._view.componentScreen = h.screen;
    return h;
  };

  test("redraw preserves the exposed reserve until explicit navigation", () => {
    const { s, screen } = setup();
    screen.top = -89;
    const write = vi.spyOn(screen, "setListScrollTop");
    for (let i = 0; i < 2; i++) {
      s.captureScrollAnchor();
      s.applyScrollAfterRender();
      expect(screen.top).toBe(-89);
      expect(s._topNum).toBe(100);
    }
    expect(write).not.toHaveBeenCalled();
    s._boardName = "C_Chat";
    expect(s.readingPosition().scrollFrac).toBe(0);
    screen.live = false;
    expect(s.readingPosition().scrollFrac).toBe(0);
    screen.live = true;
    s._moveSelection("pgup", { repeat: true });
    s.applyScrollAfterRender();
    expect(screen.top).toBe(0);
  });

  test("捲動更新視口錨，但**不重繪**（不變量 2b：本地重繪不得餵 settle）", () => {
    const { s, screen, termBuf } = setup();
    screen.top = 30 * 20; // 使用者捲到序列位置 30
    s._onScrollFrame();
    expect(s._topNum).toBe(130);
    expect(termBuf.notify).not.toHaveBeenCalled();
  });

  test("捲動不動游標（網頁式語意：游標可以被捲出視野）", () => {
    const { s, screen } = setup();
    screen.top = 55 * 20;
    s._onScrollFrame();
    expect(s._topNum).toBe(155);
    expect(s._selectedNum).toBe(115); // 游標仍停在原本那篇
  });

  test("停在半列：錨是被捲到頂的那一列 + 列內偏移", () => {
    const { s, screen } = setup();
    screen.top = 12 * 20 + 7;
    s._onScrollFrame();
    expect(s._topNum).toBe(112);
    expect(s._scrollFrac).toBeCloseTo(7);
  });

  test("游標停在置底文時往上捲：選取不被拉走（以內容為身分）", () => {
    const h = demandSession({ numStart: 100, count: 60 });
    const { s, termBuf } = h;
    s._renderMode = "buffer";
    s._edgeDown = true; // 已確認板尾 ⇒ 置底列進入導覽序列
    s._edgeUp = true;
    for (let i = 0; i < 3; ++i) {
      const text = ("      ★ 6/14 someoneP     □ [公告] 置底 " + i).padEnd(80);
      termBuf.listLines.push([...text].map((ch) => ({ ch, isLeadByte: false })));
      termBuf.listLineNums.push(null);
    }
    const pinnedAbs = termBuf.listLineNums.length - 3;
    s._topNum = 150;
    s._selectedNum = null;
    s._selectedPinnedKey = s._pinnedKeyAt(pinnedAbs);
    s._view.componentScreen = fakeScreen(46 * 20, 400);

    s._onScrollFrame();
    expect(s._topNum).toBe(146); // 視口確實往舊文走
    expect(s._selectedNum).toBeNull();
    expect(s._selectedPinnedKey).toBe(s._pinnedKeyAt(pinnedAbs));
  });

  test("往下捲近 buffer 底 ⇒ 觸發 demand（方向性）", () => {
    const { s, screen, enqueued } = setup();
    s._edgeDown = false;
    screen.top = 30 * 20; // 底下只剩 10 列 < 2B
    s._onScrollFrame();
    expect(enqueued.some((c) => c.kind.indexOf("prefetch") === 0)).toBe(true);
  });

  test("sub-pixel readback jitter after a programmatic reveal is not a downward scroll", () => {
    const { s, screen, enqueued } = setup();
    s._edgeDown = false;
    // A reveal left a fractional target; the DOM snapped to whole pixels and
    // reads back +0.3px although the reader never scrolled.
    s._lastScrollTop = 30 * 20;
    screen.top = 30 * 20 + 0.3; // near the bottom headroom
    s._onScrollFrame();
    expect(enqueued.filter((c) => c.kind.indexOf("prefetch") === 0)).toEqual([]);
    expect(s._lastScrollTop).toBe(30 * 20); // unchanged, so slow scrolling still accumulates
  });

  test("a genuine >=1px downward move near the bottom headroom still demands", () => {
    const { s, screen, enqueued } = setup();
    s._edgeDown = false;
    s._lastScrollTop = 30 * 20 - 1;
    screen.top = 30 * 20;
    s._onScrollFrame();
    expect(enqueued.some((c) => c.kind.indexOf("prefetch") === 0)).toBe(true);
  });

  test("捲到 buffer 邊、該方向還有更多且已有 in-flight ⇒ 亮「讀取中…」", () => {
    const { s, screen, loading, queue } = setup();
    s._edgeDown = false;
    queue.idle = false;
    screen.top = 800; // maxScrollTop
    s._onScrollFrame();
    expect(loading).toContain(true);
  });

  test("交易進行中（frozen）與非 active 一律不受理", () => {
    const frozen = setup();
    frozen.s._renderMode = "frozen";
    frozen.screen.top = 40 * 20;
    frozen.s._onScrollFrame();
    expect(frozen.s._topNum).toBe(110); // 錨沒被動過

    const idle = setup();
    idle.s.state = "idle";
    idle.screen.top = 40 * 20;
    idle.s._onScrollFrame();
    expect(idle.s._topNum).toBe(110);
  });
});

// 捲動交給瀏覽器之後 demand 由 scroll 事件驅動 —— 而**捲不動就沒有 scroll 事件**。
// buffer 只有一頁時（內容高＝視口高，剛進板的常態）往上滾會看起來卡住：畫面不動、
// 也不補頁。到邊的滾輪本身就是「請給我更多」。
describe("滾輪到邊即請求（沒有可捲距離時的 demand）", () => {
  const setup = (count) => {
    const h = demandSession({ numStart: 100, count });
    h.s._renderMode = "buffer";
    h.s._edgeUp = false; // 上面還有更舊的
    h.s._edgeDown = true;
    h.s._topNum = 100;
    h.s._selectedNum = 100;
    h.screen = fakeScreen(0, 400); // 視口 20 列 × 20px
    h.s._view.componentScreen = h.screen;
    return h;
  };

  test("buffer 只有一頁（零可捲距離）往上滾 → 觸發 demand", () => {
    const { s, enqueued } = setup(20); // 內容高＝視口高
    s.onWheelAtEdge(-1);
    expect(enqueued.some((c) => c.kind.indexOf("prefetch") === 0)).toBe(true);
  });

  test("還捲得動時不插手（交給 scroll 事件，免得每一格滾輪都問一次）", () => {
    const { s, screen, enqueued } = setup(60);
    screen.top = 5 * 20; // 離頂端還有距離
    s.onWheelAtEdge(-1);
    expect(enqueued).toEqual([]);
  });

  test("該方向的邊已確認 ⇒ 不送（板頂就是板頂）", () => {
    const { s, enqueued } = setup(20);
    s._edgeUp = true;
    s.onWheelAtEdge(-1);
    expect(enqueued).toEqual([]);
  });

  test("到邊且還有東西、命令在線上 ⇒ 亮「讀取中…」", () => {
    const { s, loading, queue } = setup(20);
    queue.idle = false;
    s.onWheelAtEdge(-1);
    expect(loading).toContain(true);
  });

  test("非 active／frozen 不受理", () => {
    const frozen = setup(20);
    frozen.s._renderMode = "frozen";
    frozen.s.onWheelAtEdge(-1);
    expect(frozen.enqueued).toEqual([]);
  });
});

describe("錨定還原（不變量 6 的原生捲動形式）", () => {
  const setup = (count = 60) => {
    const h = demandSession({ numStart: 100, count });
    h.s._renderMode = "buffer";
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    h.s._topNum = 130;
    h.s._selectedNum = 135;
    h.screen = fakeScreen(0, 400);
    h.s._view.componentScreen = h.screen;
    return h;
  };

  test("prepend 一頁（往上補 20 列）→ 畫面停在同一列，scrollTop 恰好 +20 列", () => {
    const { s, screen, termBuf } = setup();
    s.applyScrollAfterRender();
    const before = screen.top;
    expect(before).toBe(30 * 20); // 130 在序列位置 30

    // 往上補 20 列（prefetch-up 落地：flattenListBuffer 產生新陣列）
    const older = [];
    const olderNums = [];
    for (let i = 0; i < 20; ++i) {
      olderNums.push(80 + i);
      older.push(termBuf.listLines[0]);
    }
    termBuf.listLines = older.concat(termBuf.listLines);
    termBuf.listLineNums = olderNums.concat(termBuf.listLineNums);

    s.applyScrollAfterRender();
    expect(screen.top - before).toBe(20 * 20);
    expect(s._topNum).toBe(130); // 錨還是同一篇
  });

  test("evict 掉上方 10 列 → scrollTop 恰好 -10 列", () => {
    const { s, screen, termBuf } = setup();
    s.applyScrollAfterRender();
    const before = screen.top;

    termBuf.listLines = termBuf.listLines.slice(10);
    termBuf.listLineNums = termBuf.listLineNums.slice(10);

    s.applyScrollAfterRender();
    expect(before - screen.top).toBe(10 * 20);
    expect(s._topNum).toBe(130);
  });

  test("錨那一列不見了（被 evict）→ 退回游標位置，不得跳到別處", () => {
    const { s, screen, termBuf } = setup();
    // 只留 135 之後：錨 130 消失，游標 135 還在（成為序列第 0 列）
    termBuf.listLines = termBuf.listLines.slice(35);
    termBuf.listLineNums = termBuf.listLineNums.slice(35);

    s.applyScrollAfterRender();
    expect(s._topNum).toBe(135);
    expect(screen.top).toBe(0);
  });

  test("序列縮到比視口短 → scrollTop 夾到 0（不得捲出空白）", () => {
    const { s, screen, termBuf } = setup();
    s.applyScrollAfterRender();
    expect(screen.top).toBeGreaterThan(0);

    termBuf.listLines = termBuf.listLines.slice(0, 5);
    termBuf.listLineNums = termBuf.listLineNums.slice(0, 5);
    s.applyScrollAfterRender();
    expect(screen.top).toBe(0);
  });

  test("_anchorOverride：這一幀的錨由 action 指定，不從 DOM 擷取", () => {
    const { s, screen } = setup();
    s._anchorOverride = true;
    screen.top = 999; // DOM 上是別的位置（例如交易前的殘留）
    s.captureScrollAnchor();
    expect(s._topNum).toBe(130); // 沒被 DOM 覆寫
    expect(s._anchorOverride).toBe(false); // 一次性
  });

  // 錨的真相源是 DOM 的 scrollTop —— 但**只有視口還在 DOM 上時**才成立。
  // 文章／原生鏡像期間 .listBodyView 被移出容器，detached 節點的 scrollTop 恆為
  // 0；把它當錨就是「畫面被丟回緩衝最舊那一列」。
  test("視口不在 DOM 上（文章期間）→ 完全不動錨，0 不是「捲到最上面」", () => {
    const { s, screen } = setup();
    screen.live = false;
    screen.top = 999; // 就算替身內部還記著別的值也不准用
    s.captureScrollAnchor();
    expect(s._topNum).toBe(130);
    expect(s._scrollFrac).toBe(0);
  });
});

// _resumeBuffer＝「從原生鏡像回來、畫面本來就是 server 那一頁」那條路（reducer 的
// functionMode/rebuild 分支）。退文回列表**不走這裡**（見下一個 describe）。
//
// 症狀：緩衝往上長過幾頁之後回到 buffer，
// 視野跳到緩衝最舊那一列。根因：_resumeBuffer 採用 server 落地幀的視窗頂列當錨，
// 但緊接著的 _forceRedraw 那一幀 captureScrollAnchor 會從 **detached 視口**
//（scrollTop 恆 0）把它覆寫掉 —— 與 _requestEnd/_requestHome 同一個坑，那兩處
// 都設了 _anchorOverride。
describe("回 buffer（原生鏡像落點）：視野停在 server 落點那一頁", () => {
  const ROW = 20;
  const VP = 20 * ROW;

  // 進文章前：緩衝 100..159，使用者看著 110（序列位置 10）、游標 115。
  // 文章期間視口被移出 DOM ⇒ live=false。
  const setup = () => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._renderMode = "buffer";
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    h.s._topNum = 110;
    h.s._selectedNum = 115;
    h.screen = fakeScreen(10 * ROW, VP, /* live */ false);
    h.s._view.componentScreen = h.screen;
    h.s._lastScrollTop = 0; // _beginOpen 的 _cancelScroll 歸零過
    return h;
  };

  // server 退文重繪（READ_REDRAW）落在 140..159 那一頁、游標停在剛讀的 145。
  const landing = () => pageFacts(140, 145);

  // 一幀＝capture（視口還沒掛回來）→ render（視口回到 DOM）→ apply。
  const frame = (s, screen) => {
    s.captureScrollAnchor();
    screen.live = true;
    s.applyScrollAfterRender();
  };

  test("落地頁的頂列就是視口頂列，剛讀的那篇在視野內", () => {
    const { s, screen } = setup();
    s._resumeBuffer(landing());
    // 這一幀的錨由 action 指定（同 _requestEnd/_requestHome），不從 DOM 擷取。
    expect(s._anchorOverride).toBe(true);
    frame(s, screen);

    expect(s._topNum).toBe(140); // 沒被 detached 的 scrollTop=0 覆寫
    expect(screen.top).toBe(40 * ROW); // 140 在序列位置 40
    // 游標 145 ＝序列位置 45，落在視口 [40, 60) 內
    const seq = s._sequence();
    expect(s._cursorPos(seq)).toBe(45);
    expect(s._isPosVisible(seq, 45)).toBe(true);
  });

  test("錨的三個欄位是一組：pinned key 與列內偏移一併重設", () => {
    const { s, screen } = setup();
    s._topPinnedKey = "someoneZ|[公告] 舊的置底"; // 進文章前停在置底列的殘值
    s._scrollFrac = 13;
    s._resumeBuffer(landing());
    frame(s, screen);

    expect(s._topPinnedKey).toBeNull();
    expect(screen.top).toBe(40 * ROW); // 殘留的 13px 不得偏移落地頁
  });

  test("程式化定位不得被讀成「使用者往下捲」而偷送 demand（不變量 4）", () => {
    const { s, screen, enqueued } = setup();
    s._edgeUp = false;
    s._edgeDown = false;
    // 落地頁在緩衝**上**半段（105..124）：使用者根本沒捲動，方向卻會被
    // 「_lastScrollTop 停在 0、補償寫入 100px」偽造成 +1 → 反方向 prefetch。
    s._resumeBuffer(pageFacts(105, 110));
    frame(s, screen);
    expect(screen.top).toBe(5 * ROW);

    s._onScrollFrame();
    expect(enqueued.filter((c) => c.kind.indexOf("prefetch") === 0)).toEqual([]);
    expect(s._lastScrollTop).toBe(5 * ROW);
  });
});

// 手機卡片（view.listCards）：一筆佔 LIST_CARD_ROWS 列，一屏只放 8 筆，
// 原生落點頁（20 列）塞不下。症狀（APK）：從看板列表進板，游標停在最新文章（頁底），
// 視口卻停在原生頁頂端 ⇒ 最新文章在視口外，要再往下滑一段才看得到。
describe("手機卡片：採用原生落點時游標必須在視口內", () => {
  const CHH = 20;
  const CARD = CHH * LIST_CARD_ROWS;
  // 視口：桌機＝body 20 列；卡片＝header／footer 收起、整個 24 列（listViewportGeometry），
  // 一屏放 floor(24 / LIST_CARD_ROWS) 筆。
  const vp = (cards) => (cards ? 24 : 20) * CHH;
  const PAGE = Math.floor(24 / LIST_CARD_ROWS);
  // 緩衝 100..159 共 60 筆、游標在最後一筆 ⇒ 卡片模式捲到底就被夾在 總高 − 視口。
  const CARD_MAX_TOP = 60 * CARD - vp(true);

  const setup = ({ cards = true } = {}) => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._renderMode = "buffer";
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    h.s._view.listCards = cards;
    h.screen = fakeScreen(0, vp(cards), /* live */ false);
    h.s._view.componentScreen = h.screen;
    return h;
  };
  const frame = (s, screen) => {
    s.captureScrollAnchor();
    screen.live = true;
    s.applyScrollAfterRender();
  };

  test("進板（_seedAnchors）：游標在頁底 ⇒ 頁底貼齊視口底，游標看得到", () => {
    const { s, screen } = setup();
    s._seedAnchors(pageFacts(140, 159)); // 落點 140..159、游標最新的 159
    frame(s, screen);
    const seq = s._sequence();
    expect(s._isPosVisible(seq, s._cursorPos(seq))).toBe(true);
    // 落點規則要頁底 159 貼齊視口底（頂端＝159-PAGE+1），且不超過緩衝底（總高 − 視口）。
    const top = Math.min((60 - PAGE) * CARD, CARD_MAX_TOP);
    expect(screen.top).toBe(top);
    expect(s._topNum).toBe(100 + Math.floor(top / CARD));
  });

  test("回 buffer（_resumeBuffer）同一條規則", () => {
    const { s, screen } = setup();
    s._resumeBuffer(pageFacts(140, 159));
    frame(s, screen);
    const seq = s._sequence();
    expect(s._isPosVisible(seq, s._cursorPos(seq))).toBe(true);
    expect(screen.top).toBe(Math.min((60 - PAGE) * CARD, CARD_MAX_TOP));
  });

  test("游標在頁中段 ⇒ 游標貼視口頂（不被捲出），不再往下", () => {
    const { s, screen } = setup();
    s._seedAnchors(pageFacts(140, 145));
    frame(s, screen);
    expect(s._topNum).toBe(145);
  });

  test("只套一次：之後使用者自己捲回原生頁頂端不會被拉走", () => {
    const { s, screen } = setup();
    s._seedAnchors(pageFacts(140, 159));
    frame(s, screen);
    screen.top = 40 * CARD;
    frame(s, screen);
    expect(s._topNum).toBe(140);
  });

  test("桌機（無卡片）：原生頁恰好一屏 ⇒ 錨＝原生頁頂端，行為不變", () => {
    const { s, screen } = setup({ cards: false });
    s._seedAnchors(pageFacts(140, 159));
    frame(s, screen);
    expect(s._topNum).toBe(140);
    expect(screen.top).toBe(40 * CHH);
  });
});

// 平滑捲動動畫（PgUp/Home/End/把游標拉回視野）與**背景補頁**必然重疊：實測每次
// PgUp 都會觸發 prefetch，回應約 110ms 後落地，而動畫要 200~400ms。
//
// 重疊時的正確行為有兩半，缺一就是使用者回報的「回捲」：
//   1. **補償**：prepend 在上方插入 N 列，DOM 內容整體下移 ⇒ scrollTop 必須 +N 列
//      才能維持視覺連續。少了它，畫面會瞬間往上跳過頭。
//   2. **目標跟著內容走**：動畫的終點是「某一列」，那一列位移了，目標 px 也要重算。
// 舊實作在動畫期間凍結錨（＝目標位置），於是失去「現在顯示哪一列」的資訊、做不了
// 補償：畫面跳過頭之後動畫再把它拉回來 —— 那就是回捲。
describe("平滑捲動 × 背景補頁（回捲的回歸）", () => {
  const ROW = 20;
  const VP = 20 * ROW;

  const setup = () => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._renderMode = "buffer";
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    h.s._topNum = 130; // 視口頂＝序列位置 30
    h.s._selectedNum = 135;
    // scrollListTo(smooth) 不立刻到位：真瀏覽器逐幀逼近，這裡只記下目標。
    h.screen = {
      top: 30 * ROW,
      smoothTo: null,
      // 真瀏覽器裡「同步寫 scrollTop」= 取消進行中的平滑捲動，mock 量不到那個副作用
      // ⇒ 改用計數斷言「該不該寫」。
      setCalls: 0,
      getListScrollTop() { return this.top; },
      getListViewportPx() { return VP; },
      setListScrollTop(px) { this.setCalls++; this.top = px; },
      scrollListTo(px, behavior) {
        if (behavior === "smooth") this.smoothTo = px;
        else { this.setCalls++; this.top = px; }
      },
    };
    h.s._view.componentScreen = h.screen;
    return h;
  };

  // prefetch-up 落地：往上補 20 列（flattenListBuffer 產生新陣列）。
  const prependPage = (termBuf, n = 20) => {
    const older = [];
    const olderNums = [];
    for (let i = 0; i < n; ++i) {
      olderNums.push(100 - n + i);
      older.push(termBuf.listLines[0]);
    }
    termBuf.listLines = older.concat(termBuf.listLines);
    termBuf.listLineNums = olderNums.concat(termBuf.listLineNums);
  };

  test("動畫途中補頁：畫面補償到新座標，且目標仍在視口**上方**（不得回捲）", () => {
    const { s, screen, termBuf } = setup();
    s._moveSelection("pgup"); // 位置 30 → 10
    s.applyScrollAfterRender();
    expect(screen.smoothTo).toBe(10 * ROW); // 動畫送出

    // 動畫跑到一半（顯示序列位置 20）。
    screen.top = 20 * ROW;
    screen.smoothTo = null;

    // 一幀的真實順序：重繪前擷取錨 → accumulate（補頁落地）→ render → 還原。
    s.captureScrollAnchor();
    prependPage(termBuf); // 內容整體下移 20 列
    s.applyScrollAfterRender();

    // 1) 補償：原本顯示的那一列（舊位置 20）現在在位置 40 ⇒ scrollTop 要跟上，
    //    畫面上看到的內容才不會跳。
    expect(screen.top).toBe(40 * ROW);
    // 2) 目標跟著內容走：舊位置 10 → 新位置 30。
    expect(screen.smoothTo).toBe(30 * ROW);
    // 3) **回捲的判準**：目標必須還在當前位置的上方（PgUp 是往上）。
    expect(screen.smoothTo).toBeLessThan(screen.top);
  });

  test("連按 PgUp：第二次以**動畫目標**為基準，不是動畫中間值", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup"); // → 目標位置 10
    s.applyScrollAfterRender();
    screen.top = 20 * ROW; // 動畫途中
    screen.smoothTo = null;

    // 這條測的是**基準**（動畫終點 vs 中間值），不是連發 ⇒ 明確跳出連發視窗，
    // 讓第二發仍走 smooth。連發本身另有下面三條守護。
    s._lastNavAt = 0;
    s._moveSelection("pgup"); // 應該從 10 再往上一頁 → 0
    s.applyScrollAfterRender();
    expect(screen.smoothTo).toBe(0);
    expect(s._selectedNum).toBe(100); // 序列位置 0
  });

  test("序列沒變時動畫不被打斷（不重發、不瞬移）", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup");
    s.applyScrollAfterRender();
    const target = screen.smoothTo;
    screen.smoothTo = null;

    screen.top = 20 * ROW; // 動畫途中，序列沒動
    s.captureScrollAnchor();
    s.applyScrollAfterRender();
    expect(s._scrollAnim).not.toBeNull(); // 動畫仍在飛
    expect(screen.smoothTo).toBeNull(); // 沒有重發
    expect(screen.top).toBe(20 * ROW); // 也沒被 instant 拉走
    expect(target).toBe(10 * ROW);
  });

  // 序列沒位移的那一幀**一格都不准寫** scrollTop：真瀏覽器裡同步寫入會取消進行中的
  // 平滑捲動（_cancelScroll 就是靠這個副作用停住畫面的），而下面的重發條件又因為
  // 「目標沒變」不會補發 ⇒ 單按一次 PgUp 只要中途來一幀重繪就捲到一半停住。
  test("序列沒位移的幀不得寫 scrollTop（寫入＝取消瀏覽器的平滑捲動）", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup");
    s.applyScrollAfterRender();
    const calls = screen.setCalls;

    screen.top = 20 * ROW; // 動畫途中的一幀重繪，序列沒動
    s.captureScrollAnchor();
    s.applyScrollAfterRender();
    expect(screen.setCalls).toBe(calls); // 沒寫 ⇒ 動畫活得下來
    expect(s._scrollAnim).not.toBeNull();
  });

  test("補償寫入之後必定重發動畫（那次寫入已經把它殺掉），即使目標 px 沒變", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup");
    s.applyScrollAfterRender();
    expect(screen.smoothTo).toBe(10 * ROW);
    screen.smoothTo = null;

    // 錨與 DOM 的 scrollTop 對不上 ⇒ 這一幀要補償（真實來源是 prepend/evict 的
    // 序列位移）。補償寫入殺掉動畫之後，就算目標那一列的 px 一格都沒變也得重發。
    screen.top = 15 * ROW; // 刻意不 captureScrollAnchor：錨仍指向位置 30
    s.applyScrollAfterRender();
    expect(screen.setCalls).toBeGreaterThan(0);
    expect(screen.smoothTo).toBe(10 * ROW);
  });

  // 按住 PgUp/PgDn 的回歸（2026-08-30 回報：按著一直慢慢爬、放開後才快速補捲 1~2
  // 頁）。根因：programmatic scrollTo({smooth}) 不保留速度，30/s 的自動重複讓每次
  // 動畫都從曲線起點重跑，目標卻一路往前跑到 buffer 邊，剩下的距離在放開後才補完。
  test("按住 PgUp（e.repeat）⇒ 每次直接到位，且不留下任何動畫", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup", { repeat: true }); // 位置 30 → 10
    s.applyScrollAfterRender();
    expect(screen.smoothTo).toBeNull();
    expect(screen.top).toBe(10 * ROW);
    expect(s._scrollAnim).toBeNull();

    s._moveSelection("pgup", { repeat: true }); // 10 → 0
    s.applyScrollAfterRender();
    expect(screen.smoothTo).toBeNull();
    expect(screen.top).toBe(0);
    // 放開手＝畫面立刻停：沒有殘留動畫可以再把畫面帶走。
    expect(s._scrollAnim).toBeNull();
  });

  test("連發視窗：沒有 e.repeat 的來源（滾輪一次一頁／連按）第二發也是 instant", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup"); // 第一發仍是平滑的（Chrome 的「慢速捲一下」）
    s.applyScrollAfterRender();
    expect(screen.smoothTo).toBe(10 * ROW);
    screen.smoothTo = null;

    screen.top = 20 * ROW; // 動畫才跑到一半
    s.captureScrollAnchor();
    s._moveSelection("pgup"); // 緊接著第二發 ⇒ 落在 NAV_BURST_MS 內
    s.applyScrollAfterRender();
    expect(screen.smoothTo).toBeNull(); // 不再發動畫
    expect(screen.top).toBe(0); // 直接到位（基準仍是動畫終點：10 → 0）
    expect(s._scrollAnim).toBeNull();
  });

  test("到站後動畫狀態清除，scroll 事件恢復正常更新錨", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup");
    s.applyScrollAfterRender();

    screen.top = 10 * ROW; // 到站
    s._onScrollFrame();
    expect(s._scrollAnim).toBeNull();
    expect(s._topNum).toBe(110);

    screen.top = 14 * ROW; // 使用者自己捲
    s._onScrollFrame();
    expect(s._topNum).toBe(114);
  });

  test("使用者中途取消動畫（永遠到不了目標）⇒ 逾時後放行", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup");
    s.applyScrollAfterRender();
    s._scrollAnim.at = Date.now() - 5000;

    screen.top = 22 * ROW;
    s._onScrollFrame();
    expect(s._scrollAnim).toBeNull();
    expect(s._topNum).toBe(122);
  });

  test("交易凍結時必須取消殘留的平滑動畫（frozen 後畫面還自己捲的回歸）", () => {
    // overflow:hidden 只擋使用者輸入，不會取消已排定的 scrollTo({smooth})。
    const { s, screen } = setup();
    s._moveSelection("pgup");
    s.applyScrollAfterRender();
    screen.top = 20 * ROW;

    s._freezeForTransaction();
    expect(s._scrollAnim).toBeNull();
    expect(s._pendingReveal).toBeNull();
    expect(screen.top).toBe(20 * ROW); // 位置一格都不動，動畫已被同步寫入取消
  });
});

describe("鍵盤導覽（游標與捲動解耦）", () => {
  const setup = (count = 60) => {
    const h = demandSession({ numStart: 100, count });
    h.s._renderMode = "buffer";
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    h.s._topNum = 110;
    h.s._selectedNum = 115;
    h.screen = fakeScreen(10 * 20, 400);
    h.s._view.componentScreen = h.screen;
    return h;
  };

  test("↓：游標移一篇，畫面看得到就不捲（nearest）", () => {
    const { s, screen } = setup();
    s._moveSelection("down");
    expect(s._selectedNum).toBe(116);
    s.applyScrollAfterRender();
    expect(screen.top).toBe(10 * 20); // 本來就在視野內 ⇒ 不動
  });

  test("↓ 走到視口底之外：捲最少的距離把它帶進來", () => {
    const { s, screen } = setup();
    s._selectedNum = 129; // 視口最後一列（位置 29）
    s._moveSelection("down");
    expect(s._selectedNum).toBe(130);
    s.applyScrollAfterRender();
    expect(screen.top).toBe(11 * 20); // 只捲一列
  });

  test("PgDn 以**視口頂**為基準（不是游標）：游標落在新頁頂並貼齊視口頂", () => {
    const { s, screen } = setup();
    s._selectedNum = 115;
    s._moveSelection("pgdn");
    expect(s._selectedNum).toBe(130); // top(10) + B(20) = 位置 30
    s.applyScrollAfterRender();
    expect(screen.top).toBe(30 * 20);
  });

  test("PgUp 同理，且夾在頂端", () => {
    const { s, screen } = setup();
    s._moveSelection("pgup");
    expect(s._selectedNum).toBe(100); // max(0, 10-20) = 0
    s.applyScrollAfterRender();
    expect(screen.top).toBe(0);
  });

  // 合約變更 2026-09-05（使用者決定「Home/End 真的直通原生」）：以前只有在該方向
  // 的板邊未確認時才走 server，其餘本地瞬移。那讓落點取決於 _edgeUp/_edgeDown
  // 兩個推導旗標，被誤設成 true 時 End 只跳到 buffer 末列而不是板尾。現在**一律**
  // 送原生鍵（read.c:893-902），零回應由 fullRepaint 的 \f 兜住。
  test("End／Home 一律走 server 並送原生鍵（不再有本地捷徑）", () => {
    for (const [op, kind, keys] of [
      ["end", "jump-end", "\x1b[4~"],
      ["home", "jump-home", "\x1b[1~"]
    ]) {
      const { s, enqueued } = setup();
      s._edgeUp = true;
      s._edgeDown = true; // 兩邊都已確認 —— 舊碼在這裡是零 byte
      s._moveSelection(op);
      const cmd = enqueued[enqueued.length - 1];
      expect([cmd.kind, cmd.keys, cmd.fullRepaint]).toEqual([kind, keys, true]);
    }
  });

  test("↑ 在第一列且板尾未確認 ⇒ 走 server（read.c wrap 的判準不變）", () => {
    const { s, enqueued } = setup();
    s._edgeDown = false;
    s._selectedNum = 100;
    s._moveSelection("up");
    expect(enqueued[enqueued.length - 1].kind).toBe("jump-end");
  });
});

// ---------------------------------------------------------------------------

// `_sequence()` 的記憶化。原生捲動下每個 scroll 事件都要換算位置＋判 demand，
// 而 _sequence 是 O(緩衝列數) 的 rowToText（上限 300 列）⇒ 沒快取就是每幀重算。
// 失效判準全是參考比對，這裡逐條守住「該失效時真的會失效」。
describe("_sequence 記憶化", () => {
  const blankRow = (text) =>
    [...text.padEnd(80)].map((ch) => ({ ch, isLeadByte: false }));

  test("buffer 沒變 → 回同一個陣列（沒有重算）", () => {
    const { s } = demandSession({ count: 30 });
    const first = s._sequence();
    expect(s._sequence()).toBe(first);
  });

  test("listLines/listLineNums 換新陣列（accumulate 落地）→ 重算", () => {
    const { s, termBuf } = demandSession({ count: 30 });
    const before = s._sequence();
    expect(before.length).toBe(30);

    termBuf.listLines = termBuf.listLines.slice(0, 10);
    termBuf.listLineNums = termBuf.listLineNums.slice(0, 10);
    const after = s._sequence();
    expect(after).not.toBe(before);
    expect(after.length).toBe(10);
  });

  test("_edgeDown 翻轉（pinned 門控）→ 重算", () => {
    const { s, termBuf } = demandSession({ count: 5 });
    termBuf.listLines = termBuf.listLines.concat([
      blankRow("★ 2 6/14 someoneA     □ [公告] 置底文"),
    ]);
    termBuf.listLineNums = termBuf.listLineNums.concat([null]);

    s._edgeDown = false;
    const gated = s._sequence();
    s._edgeDown = true;
    const opened = s._sequence();
    expect(opened).not.toBe(gated);
    expect(opened.length).toBe(gated.length + 1);
  });

  // #366: a blacklisted article is a row too, so the blacklists do not change
  // the sequence.
  test("黑名單改設定 → 序列不變（沿用快取）", () => {
    const { s } = demandSession({ count: 30 });
    const before = s._sequence();
    s._view.blacklist = new Set(["someoneA"]);
    s._view.titleBlacklist = ["文章"];
    expect(s._sequence()).toBe(before);
    expect(before.length).toBe(30);
  });

  test("就地 push 進 listLines（不換參考）也要失效——長度是第二道網", () => {
    const { s, termBuf } = demandSession({ count: 30 });
    const before = s._sequence();
    termBuf.listLines.push(blankRow("  131 + 2 6/14 someoneA     □ [閒聊] 新文"));
    termBuf.listLineNums.push(131);
    const after = s._sequence();
    expect(after).not.toBe(before);
    expect(after.length).toBe(before.length + 1);
  });
});

// ---------------------------------------------------------------------------
// 退出文章回到列表（reducer: suspended --clean-list--> active，action
// resume-in-place）。
//
// 使用者回報：把某篇用滑鼠捲到視口最下面、
// 進去再退出，那篇會跳回畫面中間。根因：舊的 resume-buffer 採用 server 落地幀
// （READ_REDRAW，read.c 的 20 列分頁）的視窗頂列當錨 ⇒ 使用者自己捲出來的位置
// 被丟掉，畫面被釘回 server 的分頁。
//
// 正確行為：文章期間視口不在 DOM 上，錨與緩衝原封不動（不變量 6c）⇒ 退文只採用
// server 游標，捲動錨一律不動（不變量 N6，同 A 類凍結交易）。
// ---------------------------------------------------------------------------
describe("退文回列表：視野停在使用者自己捲到的位置", () => {
  const ROW = 20;
  const VP = 20 * ROW;

  // 進文章前：緩衝 100..159，使用者把視口捲到頂＝110（序列位置 10）⇒ 可見
  // [110, 129]，游標 129 恰好停在**視口最下面那一列**。
  // 文章期間 .listBodyView 被移出容器 ⇒ live=false；detached 節點的 scrollTop 是
  // 0（瀏覽器在移出時就把捲動位置丟了），所以替身的 top 也從 0 起算 —— session
  // 手上的 _topNum 才是這段期間唯一的真相源。
  const setup = () => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._renderMode = "buffer";
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    h.s._topNum = 110;
    h.s._selectedNum = 129;
    h.s.state = "suspended";
    h.screen = fakeScreen(0, VP, /* live */ false);
    h.s._view.componentScreen = h.screen;
    h.s._lastScrollTop = 0; // _beginOpen 的 _cancelScroll 歸零過
    return h;
  };

  // server 退文重繪：read.c 的視窗把游標那篇擺在自己的分頁裡（120..139，游標
  // 129 ⇒ 落在畫面正中間）。這正是使用者看到的「跑回中間」。
  const settleBack = (s, facts) =>
    s._dispatch(
      {
        type: "settle",
        kind: "clean-list",
        boardNameMatch: true,
        inFlightKind: null,
        consumed: false,
        landedNumInBuffer: true,
        holdReason: null,
        withinResumeGrace: false,
        hasNumberedRow: true,
        engageEligible: true,
      },
      facts
    );

  // 一幀＝capture（視口還沒掛回來）→ render（視口回到 DOM）→ apply。
  const frame = (s, screen) => {
    s.captureScrollAnchor();
    screen.live = true;
    s.applyScrollAfterRender();
  };

  test("捲到視口最下面的那篇，退文後還在最下面", () => {
    const { s, screen } = setup();
    settleBack(s, pageFacts(120, 129));
    expect(s.state).toBe("active");
    frame(s, screen);

    expect(s._topNum).toBe(110); // 沒被 server 落點（120）改掉
    expect(s._scrollFrac).toBe(0);
    expect(screen.top).toBe(10 * ROW); // 視口頂仍是序列位置 10
    // 游標採用 server 落點，位置＝序列 29 ＝視口 [10, 30) 的最後一列
    expect(s._selectedNum).toBe(129);
    const seq = s._sequence();
    expect(s._cursorPos(seq)).toBe(29);
    expect(s._isPosVisible(seq, 29)).toBe(true);
  });

  test("錨不被 detached 視口的 scrollTop=0 覆寫（舊坑不得復發）", () => {
    const { s, screen } = setup();
    settleBack(s, pageFacts(120, 129));
    frame(s, screen);
    // 0 是「沒有資訊」不是「捲到最上面」：吃進去就會變成緩衝最舊那一列 100。
    expect(s._topNum).not.toBe(100);
    expect(s._topNum).toBe(110);
  });

  test("列內偏移（停在半列）一併保留", () => {
    const { s, screen } = setup();
    s._scrollFrac = 7;
    settleBack(s, pageFacts(120, 129));
    frame(s, screen);
    expect(s._scrollFrac).toBeCloseTo(7);
    expect(screen.top).toBe(10 * ROW + 7);
  });

  test("文章內換過文（落點捲出視野）→ 錨不動，只把游標 reveal 進視野", () => {
    const { s, screen } = setup();
    // 在文章裡按 ]/↓ 換到 150，退出時 server 游標停在那裡（序列位置 50，
    // 不在視口 [10, 30) 內）。
    settleBack(s, pageFacts(140, 150));
    frame(s, screen);

    expect(s._selectedNum).toBe(150);
    const seq = s._sequence();
    expect(s._isPosVisible(seq, 50)).toBe(true);
    // nearest：只捲到剛好看得見，不重新置中（50 變成視口最後一列 ⇒ 頂＝31）
    expect(screen.top).toBe(31 * ROW);
  });

  test("程式化定位不得被讀成「使用者捲動」而偷送 demand（不變量 4）", () => {
    const { s, screen, enqueued } = setup();
    s._edgeUp = false;
    s._edgeDown = false;
    settleBack(s, pageFacts(120, 129));
    frame(s, screen);

    expect(s._lastScrollTop).toBe(10 * ROW);
    s._onScrollFrame();
    expect(enqueued.filter((c) => c.kind.indexOf("prefetch") === 0)).toEqual([]);
  });

  test("落地幀上有置底文 ⇒ 板尾確認（錨不動，但事實要收下）", () => {
    const { s, screen } = setup();
    s._edgeDown = false;
    const facts = pageFacts(140, 150);
    facts.rowTexts[22] = "  ★ 27 6/09     arrenwu     □ [公告] 板規與置底";
    facts.nums[22] = null;
    settleBack(s, facts);
    frame(s, screen);
    expect(s._edgeDown).toBe(true);
  });
});

// APK，列表往上甩：6.5 秒連送約 50 次 PgUp、畫面卡住。
// 真 Android Chrome 實測：慣性甩動進行中，JS 寫進捲動容器的 scrollTop 會被 compositor
// 蓋回去 ⇒ 補頁後的「寫 scrollTop 補償」遺失 ⇒ 下一幀錨從 DOM 讀成「快到頂」⇒ 又補一頁。
// 替身照真瀏覽器的行為：flinging 時寫入被丟掉；頂端保留區（absorbListShift）不需寫入。
describe("甩動中補頁（scrollTop 寫入被 compositor 蓋掉）", () => {
  const ROW = 20;
  const flingScreen = () => ({
    dom: 0, // DOM 座標的 scrollTop（含保留區）
    reserve: 0,
    flinging: false,
    setCalls: 0,
    hasListViewport() { return true; },
    getListScrollTop() { return this.dom - this.reserve; },
    getListViewportPx() { return 20 * ROW; },
    setListScrollTop(px) {
      this.setCalls++;
      if (!this.flinging) this.dom = px + this.reserve;
    },
    scrollListTo(px) { this.setListScrollTop(px); },
    absorbListShift(d) {
      const next = this.reserve - d;
      if (next < 0) return false;
      this.reserve = next;
      return true;
    },
    // As screen.js: the reserve goes, scrollTop is not written.
    dropListReserve() { this.reserve = 0; },
    setListReserveTarget(px) {
      if (this.flinging || px === this.reserve) return;
      this.dom += px - this.reserve;
      this.reserve = px;
    },
  });

  const prependPage = (termBuf, n = 20) => {
    const first = termBuf.listLineNums[0];
    const nums = [];
    const rows = [];
    for (let i = 0; i < n; ++i) {
      nums.push(first - n + i);
      rows.push(termBuf.listLines[0]);
    }
    termBuf.listLines = rows.concat(termBuf.listLines);
    termBuf.listLineNums = nums.concat(termBuf.listLineNums);
  };

  const setup = () => {
    const h = demandSession({ numStart: 100, count: 60 });
    h.s._renderMode = "buffer";
    h.s._edgeDown = true;
    h.s._topNum = 100;
    h.s._selectedNum = 110;
    h.screen = flingScreen();
    h.s._view.componentScreen = h.screen;
    h.s.applyScrollAfterRender(); // 靜止時：保留區就位
    h.screen.dom = h.screen.reserve + 5 * ROW; // 使用者往上捲到第 105 篇
    h.screen.flinging = true; // 手指放開，慣性還在跑
    return h;
  };

  test("an upward fill preserves the visible reserve without writing scrollTop", () => {
    const { s, screen, termBuf } = setup();
    screen.dom = screen.reserve - 89;
    s.captureScrollAnchor();
    prependPage(termBuf);
    s.applyScrollAfterRender();
    expect(screen.setCalls).toBe(0);
    expect(20 * ROW - screen.getListScrollTop()).toBe(89);
    s.captureScrollAnchor();
    expect(s._topNum).toBe(95);
  });

  test("補頁落地：看著的那一列不變（錨不被拉到新內容頂端）、不寫 scrollTop", () => {
    const { s, screen, termBuf } = setup();
    s.captureScrollAnchor();
    expect(s._topNum).toBe(105);
    prependPage(termBuf); // 補進 80..99
    s.applyScrollAfterRender();
    expect(screen.setCalls).toBe(0);
    // 下一幀（甩動還在跑、DOM 沒被寫）：錨仍是第 105 篇。修前讀回第 85 篇 ⇒ 永遠 < 2B ⇒ 一直補。
    s.captureScrollAnchor();
    expect(s._topNum).toBe(105);
  });

  test("補足兩頁餘裕後 demand 停手（不再無限往上補）", () => {
    const { s, screen, termBuf, enqueued } = setup();
    let pages = 0;
    for (; pages < 10; ++pages) {
      s.captureScrollAnchor();
      enqueued.length = 0;
      s._maybeDemand(-1);
      if (!enqueued.some((c) => c.kind === "prefetch-up")) break;
      prependPage(termBuf);
      s.applyScrollAfterRender();
    }
    expect(pages).toBe(2); // 105 → 位置 5 → 25 → 45 ≥ 2B
    expect(screen.setCalls).toBe(0);
  });

  // #255: a fling reached #1 with the reserve still in view, and the blank
  // space above #1 stayed.
  test("the reserve is never more than the rows above the first held row", () => {
    const h = demandSession({ numStart: 10, count: 60 });
    h.s._renderMode = "buffer";
    h.s._edgeDown = true;
    h.s._topNum = 10;
    h.s._selectedNum = 20;
    const screen = flingScreen();
    h.s._view.componentScreen = screen;
    h.s.applyScrollAfterRender();
    expect(screen.reserve).toBe(9 * ROW);
    screen.flinging = true;
    h.s.captureScrollAnchor();
    prependPage(h.termBuf, 9);
    h.s.applyScrollAfterRender();
    expect(h.termBuf.listLineNums[0]).toBe(1);
    expect(screen.reserve).toBe(0);
    expect(screen.setCalls).toBe(0);
  });

  test("rows read in above past what the reserve holds drop it instead of leaving it above them", () => {
    const { s, screen, termBuf } = setup();
    const reserveRows = screen.reserve / ROW;
    expect(reserveRows).toBeLessThan(99);
    s.captureScrollAnchor();
    prependPage(termBuf, 99);
    s.applyScrollAfterRender();
    expect(termBuf.listLineNums[0]).toBe(1);
    expect(screen.reserve).toBe(0);
  });

  test("吸收時同步 _lastScrollTop：下一個 scroll 事件不被誤判成往下捲", () => {
    const { s, termBuf } = setup();
    s.captureScrollAnchor();
    s._lastScrollTop = 5 * ROW;
    prependPage(termBuf);
    s.applyScrollAfterRender();
    expect(s._lastScrollTop).toBe(25 * ROW);
  });
});

describe("listGrowthDir（這一頁讓緩衝往哪端長）", () => {
  const map = (nums) => new Map(nums.map((n) => [n, "r"]));
  const page = (nums) => nums.map((n) => ({ num: n }));
  test("頂端長 → -1；底端長 → 1", () => {
    expect(listGrowthDir(map([100, 101, 102]), page([97, 98, 99, 100]))).toBe(-1);
    expect(listGrowthDir(map([100, 101, 102]), page([102, 103]))).toBe(1);
  });
  test("沒長、兩端都長、緩衝原本是空的 → 0", () => {
    expect(listGrowthDir(map([100, 101, 102]), page([101]))).toBe(0);
    expect(listGrowthDir(map([100, 101, 102]), page([1, 500]))).toBe(0);
    expect(listGrowthDir(map([]), page([1, 2]))).toBe(0);
  });
  test("置底列（num=null）不算", () => {
    expect(listGrowthDir(map([100, 101]), [{ num: null }, { num: 99 }])).toBe(-1);
  });
});
