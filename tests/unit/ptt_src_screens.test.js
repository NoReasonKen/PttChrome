// @unit-env browser
// 畫面位元組由 **upstream pttbbs 原始碼本身**產生（編譯 mbbsd 物件檔＋假 SHM／假使用者的
// driver 從指定入口直接呼叫 upstream 的畫面函式，不架站、不登入），經 app 自己的
// AnsiParser → TermBuf 落格子，再跑本專案的畫面判定與解析器。手抄排版（ptt_vcol_list_layout）
// 的 row 1 是自己寫的，抓不到 upstream 在 row 1 加指令說明列（72718d5）這類改動；
// 這裡的每一個位元組都是 upstream 程式碼吐的。
//
// fixture 由 tools/ptt-src-screens/generate.sh 重產（場景表 scenes.mjs、種子 seed.tsv）。
// Checked-in snapshots come from pttbbs df1825bf (earlier scenes unchanged since babcbce9
// but for the OSC 8 probe 661b8651 added to each scene's first frame);
// the nightly workflow replaces them with screens generated from upstream HEAD.
// fixtures/ptt_src_screens_legacy keeps screens upstream no longer draws (the
// waterball reply prompt and one-to-one list before d5d1a743, the 訊息對話 chat
// window before 4c674d34); generate.sh and the nightly leave them alone.
import { screenAt, scenePlayer } from "./helpers/src_screens";
import { classifyListScreen } from "../../src/js/list_session";
import { boardEntryArms, boardNoteDecision } from "../../src/js/board_note_skip";
import {
  boardListContextKind,
  classifyBoardListScreen,
  decorateNewflagBoardList,
  parseBoardListNum,
  parseBoardListName,
} from "../../src/js/board_list_parse";
import { parseHelpMenuScreen } from "../../src/js/help_menu";
import { isHomeScreen, parseFavRow } from "../../src/js/home_dashboard";
import { parseStatusRow, u2b } from "../../src/js/string_util";
import { articleAnchor, subjectMatches } from "../../src/js/long_push_anchor";
import {
  articleContextFromScreen,
  isPinnedListRow,
  pageArticleNums,
  parseListArticleNum,
  parseListAuthor,
  subjectOfListText,
} from "../../src/js/comment_parse";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import articleListFx from "./fixtures/ptt_src_screens/article_list.json";
import articleListTallFx from "./fixtures/ptt_src_screens/article_list_tall.json";
import articleFx from "./fixtures/ptt_src_screens/article.json";
import articleOsc8Fx from "./fixtures/ptt_src_screens/article_osc8.json";
import articleOsc8UnansweredFx from "./fixtures/ptt_src_screens/article_osc8_unanswered.json";
import { LONG_URL } from "../../tools/ptt-src-screens/scenes.mjs";
import { cursorPositionReply } from "../../src/js/wire_charset";
import helpMenuFx from "./fixtures/ptt_src_screens/help_menu.json";
import boardNoteFx from "./fixtures/ptt_src_screens/board_note.json";
import boardListFx from "./fixtures/ptt_src_screens/board_list.json";
import mainMenuFx from "./fixtures/ptt_src_screens/main_menu.json";
import waterballDefaultFx from "./fixtures/ptt_src_screens/waterball_default.json";
import waterballOfoFx from "./fixtures/ptt_src_screens/waterball_ofo.json";
import legacyWaterballDefaultFx from "./fixtures/ptt_src_screens_legacy/waterball_default.json";
import legacyWaterballOfoFx from "./fixtures/ptt_src_screens_legacy/waterball_ofo.json";
import legacyChatRepliesFx from "./fixtures/ptt_src_screens_legacy/waterball_chat_replies.json";
import legacyChatFullFx from "./fixtures/ptt_src_screens_legacy/waterball_chat_full.json";
import mainMenuNewMailFx from "./fixtures/ptt_src_screens/main_menu_newmail.json";
import pushFx from "./fixtures/ptt_src_screens/push.json";
import { classifyReplyScreen, nextReplyStep } from "../../src/js/waterball_reply";
import { newMailOnScreen, MessageInbox } from "../../src/js/message_inbox";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import waterballChatRepliesFx from "./fixtures/ptt_src_screens/waterball_chat_replies.json";
import waterballChatFullFx from "./fixtures/ptt_src_screens/waterball_chat_full.json";
import { hasNewMail } from "../../src/js/home_dashboard";
import { appBarFromFacts } from "../../src/js/mobile_app_bar";
import { classifyPushScreen, detectIpLogged } from "../../src/js/push_screen";
import pushFlowFx from "./fixtures/ptt_src_screens/push_flow.json";
import articlePromptsFx from "./fixtures/ptt_src_screens/article_prompts.json";
import { pushGateFacts, shouldInterceptPushKey } from "../../src/js/long_push_gate";
import { isSearchPromptFrame, searchGateFacts } from "../../src/js/article_search";
import { toolbarContextFromFacts } from "../../src/js/mobile_toolbar";
import { refreshTargetFromFacts } from "../../src/js/screen_refresh";
import { buildBoardListRefreshSteps, isBoardKeywordPromptFrame } from "../../src/js/list_refresh";
import boardListRefreshFx from "./fixtures/ptt_src_screens/board_list_refresh.json";
import aidMissFx from "./fixtures/ptt_src_screens/aid_miss.json";
import { AID_NOT_FOUND_RE } from "../../src/js/aid_navigation";
import searchPromptsFx from "./fixtures/ptt_src_screens/search_prompts.json";
import searchRefineFx from "./fixtures/ptt_src_screens/search_refine.json";
import menuSearchFx from "./fixtures/ptt_src_screens/menu_search.json";
import boardListTogglesFx from "./fixtures/ptt_src_screens/board_list_toggles.json";
import markReadPromptFx from "./fixtures/ptt_src_screens/mark_read_prompt.json";
import goodbyeFx from "./fixtures/ptt_src_screens/goodbye.json";
import { markReadPromptShown } from "../../src/js/mark_read_prompt";
import { resolveDismiss, DISMISS_INPUT } from "../../src/js/screen_dismiss";
import { isGoodbyeConfirm, isAnyKeyPause, logoutEscapeKey } from "../../src/js/logout_session";
import { parseFunctionKeys } from "../../src/js/footer_keys";
import { classifyComposeScreen } from "../../src/js/compose_screen";
import { QuoteReader, editorView } from "../../src/js/compose_quote";
import composePostFx from "./fixtures/ptt_src_screens/compose_post.json";
import composePostReservedFx from "./fixtures/ptt_src_screens/compose_post_reserved.json";
import composeReplyFx from "./fixtures/ptt_src_screens/compose_reply.json";
import composeReplyAbortFx from "./fixtures/ptt_src_screens/compose_reply_abort.json";
import composeFlowPostFx from "./fixtures/ptt_src_screens/compose_flow_post.json";
import composeFlowReplyFx from "./fixtures/ptt_src_screens/compose_flow_reply.json";
import composeFlowAbortFx from "./fixtures/ptt_src_screens/compose_flow_abort.json";
import composeMailNewFx from "./fixtures/ptt_src_screens/compose_mail_new.json";
import composeMailNewAbortFx from "./fixtures/ptt_src_screens/compose_mail_new_abort.json";
import composeMailReplyFx from "./fixtures/ptt_src_screens/compose_mail_reply.json";
import composeMailReplyAbortFx from "./fixtures/ptt_src_screens/compose_mail_reply_abort.json";
import composeMailQuoteFx from "./fixtures/ptt_src_screens/compose_mail_quote.json";
import composeReplyAuthorFx from "./fixtures/ptt_src_screens/compose_reply_author.json";
import composeNoReplyFx from "./fixtures/ptt_src_screens/compose_noreply.json";
import {
  composePlan,
  initialProgress,
  nextComposeKeys,
  abortKeys,
} from "../../src/js/compose_flow";

loadBig5Tables();

// tools/ptt-src-screens/seed.tsv 的 Test 板（依 .DIR 順序）。
const LONG_TITLE =
  "[心得] 這是一個非常非常長的標題用來測試列表欄寬不夠時會不會被截斷成刪節號";
const TEST_BOARD = [
  { num: 1, owner: "alice", subject: "[問題] 第一篇測試文章" },
  { num: 2, owner: "bob", subject: "[問題] 第一篇測試文章" },
  { num: 3, owner: "carol", subject: "[新聞] 轉錄的新聞" },
  { num: 4, owner: "dave", subject: "[公告] 版規" },
  { num: 5, owner: "erin", subject: LONG_TITLE, truncated: true },
  { num: 6, owner: "SYSOP", subject: "[公告] 置底公告" },
];

describe("upstream pttbbs 產的文章列表畫面", () => {
  const { buf, rowTexts, facts } = screenAt(articleListFx, "list");

  test("整幀判成文章列表", () => {
    expect(classifyListScreen(facts).kind).toBe("clean-list");
    expect(buf.pageState).toBe(2);
  });

  test("列表列解析出種子資料的編號／作者／標題", () => {
    TEST_BOARD.forEach((a, i) => {
      const t = rowTexts[3 + i];
      expect(parseListArticleNum(t)).toBe(a.num);
      expect(parseListAuthor(t)).toBe(a.owner.toLowerCase()); // 解析器刻意轉小寫
      expect(isPinnedListRow(t)).toBe(false);
      if (!a.truncated) expect(subjectOfListText(t)).toContain(a.subject);
    });
  });

  test("長標題截成「…」，前綴比對仍認得原標題", () => {
    const subject = subjectOfListText(rowTexts[3 + 4]);
    expect(subject.endsWith("…")).toBe(true);
    expect(subject.length).toBeLessThan(LONG_TITLE.length);
    expect(subjectMatches(subject, LONG_TITLE)).toBe(true);
    expect(subjectMatches(subject, "[心得] 別篇")).toBe(false);
  });

  test("置底文：列表尾端多一列 ★（沒有編號、有作者）", () => {
    const pinned = rowTexts[3 + TEST_BOARD.length];
    expect(pinned).toContain("★");
    expect(isPinnedListRow(pinned)).toBe(true);
    expect(parseListAuthor(pinned)).toBe("sysop");
    expect(subjectOfListText(pinned)).toContain("[公告] 置底公告");
    // ★ 列之後就沒有文章列了
    expect(rowTexts[3 + TEST_BOARD.length + 1].trim()).toBe("");
  });

  test("在文章列表按 ⏎ 開文不會被當成進板而 arm（72718d5）", () => {
    expect(boardEntryArms(rowTexts, "\r")).toBe(false);
  });
});

describe("upstream pttbbs 產的文章列表畫面（40 列）", () => {
  const { facts } = screenAt(articleListTallFx, "list");

  test("一頁 rows-4 列，全判成文章列表且編號連續", () => {
    expect(facts.rows).toBe(40);
    expect(classifyListScreen(facts).kind).toBe("clean-list");
    const nums = pageArticleNums(facts.rowTexts, facts.curY).slice(3, facts.rows - 1);
    expect(nums).toHaveLength(facts.rows - 4);
    // Long 板 50 篇，進板停在最後一篇 ⇒ 最後一頁是 50-(rows-4)+1 .. 50。
    const first = 50 - (facts.rows - 4) + 1;
    expect(nums).toEqual(Array.from({ length: facts.rows - 4 }, (_, i) => first + i));
    expect(facts.curY).toBe(facts.rows - 2);
  });
});

describe("upstream pttbbs 產的文章畫面（pmore）", () => {
  test("跳號之後游標停在第 1 篇", () => {
    const { rowTexts, facts } = screenAt(articleFx, "list-jumped");
    expect(classifyListScreen(facts).kind).toBe("clean-list");
    expect(facts.curY).toBe(3);
    expect(parseListArticleNum(rowTexts[3])).toBe(1);
  });

  test("狀態列解析出頁數與行號，整幀判成文章", () => {
    const { buf, rowTexts, facts } = screenAt(articleFx, "article");
    const status = parseStatusRow(rowTexts[facts.rows - 1]);
    expect(status).toMatchObject({ pageIndex: 1, pageTotal: 1, pagePercent: 100, rowIndexStart: 1 });
    expect(status.rowIndexEnd).toBeGreaterThanOrEqual(4);
    expect(classifyListScreen(facts).kind).toBe("article");
    expect(buf.pageState).toBe(3);
  });

  test("檔頭解析出作者／看板／標題，以及 App Bar 的作者（暱稱）與時間（#66）", () => {
    const { rowTexts, facts } = screenAt(articleFx, "article");
    const status = parseStatusRow(rowTexts[facts.rows - 1]);
    const ctx = articleContextFromScreen(rowTexts[0], rowTexts[1], status, [rowTexts[2], rowTexts[3]]);
    expect(ctx).toMatchObject({
      author: "alice",
      board: "Test",
      title: "[問題] 第一篇測試文章",
    });
    expect(ctx.byline).toMatch(/^alice\b/);
    expect(ctx.byline).not.toContain("看板");
    expect(ctx.time).toMatch(/^\w{3} \w{3} +\d+ \d\d:\d\d:\d\d \d{4}$/);
  });
});

// mbbsd draws OSC 8 hyperlinks only after the client answers its probe (term.c PROBE_OSC8,
// upstream 661b8651) with ESC[1;1R. A URL longer than 80 columns wraps over two rows; its
// text is printed either way, OSC 8 gives both rows the whole address.
describe("upstream pttbbs's OSC 8 probe (term.c#term_init, #term_handle_cpr)", () => {
  const MBBSD_PROBE = "\x1b[H\x1b]8;;\x1b\\\x1b[6n\r\x1b[K";
  // The cells of the article that carry a link, per row.
  function linkedRows(fx) {
    const { buf } = screenAt(fx, "article");
    const rows = [];
    for (let y = 0; y < buf.rows; ++y) {
      const cells = buf.lines[y].filter((c) => c.hyperlink);
      if (cells.length) rows.push({ y, hrefs: new Set(cells.map((c) => c.hyperlink)), text: cells.map((c) => c.ch).join("") });
    }
    return rows;
  }

  test("upstream asks the probe in its first frame, and the app answers it with ESC[1;1R", () => {
    expect(articleOsc8Fx.frames[0].bytes).toContain(MBBSD_PROBE);
    // The probe sits at 1;1, where the app's Big5 answer is exactly what upstream accepts.
    expect(articleOsc8Fx.frames[1].keys).toBe(cursorPositionReply("big5", 1, 1) + "\r");
  });

  test("answered: both wrapped rows carry the whole URL as their link", () => {
    const rows = linkedRows(articleOsc8Fx);
    expect(rows).toHaveLength(2);
    expect(rows[1].y).toBe(rows[0].y + 1);
    for (const r of rows) expect([...r.hrefs]).toEqual([LONG_URL]);
    expect(rows.map((r) => r.text).join("")).toBe(LONG_URL);
    expect(LONG_URL.length).toBeGreaterThan(80);
  });

  test("unanswered: the URL is still printed but no cell has a link", () => {
    expect(linkedRows(articleOsc8UnansweredFx)).toEqual([]);
    const { rowTexts } = screenAt(articleOsc8UnansweredFx, "article");
    expect(rowTexts.join("\n")).toContain(LONG_URL.slice(0, 40));
    expect(articleOsc8UnansweredFx.frames.map((f) => f.bytes).join("")).not.toContain("\x1b]8;;http");
  });
});

describe("upstream pttbbs 產的 pmore prompt（pmore.c#pmore_do_goto、pmore_search_keyword）", () => {
  const at = (name) => {
    const { buf, rowTexts, facts } = screenAt(articlePromptsFx, name);
    return { buf, rowTexts, facts, last: rowTexts[facts.rows - 1] };
  };
  const LONG_PUSH_ON = { enableEasyReading: true };
  const intercepts = (name) => {
    const f = pushGateFacts({ buf: at(name).buf });
    return shouldInterceptPushKey(Object.assign({ key: "X", prefs: LONG_PUSH_ON }, f));
  };

  test("prompt 畫在倒數第二列，狀態列留在底列照樣認得", () => {
    for (const name of ["goto", "search"]) {
      const { rowTexts, facts, last } = at(name);
      expect(rowTexts[facts.rows - 2]).toContain(name === "goto" ? "跳至此行" : "關鍵字");
      expect(parseStatusRow(last)).toMatchObject({ pageIndex: 1, pageTotal: 1, rowIndexStart: 1 });
    }
  });

  test("prompt 幀游標停在輸入欄、沒停回右下角 ⇒ 好讀累積的 complete 閘門擋得住；落地幀才停回去", () => {
    const g = at("goto");
    expect(g.buf.isCursorOnInputField()).toBe(true);
    expect([g.facts.curY, g.facts.curX]).not.toEqual([g.facts.rows - 1, g.buf.cols - 1]);
    const l = at("landed");
    expect(l.buf.isCursorOnInputField()).toBe(false);
    expect([l.facts.curY, l.facts.curX]).toEqual([l.facts.rows - 1, l.buf.cols - 1]);
  });

  test("在 pmore 搜尋／跳行 prompt 裡打 X 是在打字，不改開長推文", () => {
    expect(intercepts("article")).toBe(true);
    expect(intercepts("goto")).toBe(false);
    expect(intercepts("search")).toBe(false);
    expect(intercepts("search-typed")).toBe(false);
    expect(intercepts("landed")).toBe(true);
  });

  test("手機工具列：prompt 開著時不給推／回文／到底／文章導覽（點了只會打進 prompt）", () => {
    const ctx = (name) => {
      const { buf } = at(name);
      return toolbarContextFromFacts(searchGateFacts({ buf }), buf.pageState, {});
    };
    expect(ctx("article")).toMatchObject({ push: true, reply: true, end: true, threadNav: true });
    for (const name of ["goto", "search", "search-typed"])
      expect(ctx(name)).toMatchObject({ push: false, reply: false, end: false, threadNav: false, share: false });
    expect(ctx("landed")).toMatchObject({ push: true, reply: true, end: true });
  });

  test("重新整理：prompt 開著時不重整（重開文章的鍵會打進 prompt）", () => {
    const target = (name) => {
      const { buf } = at(name);
      return refreshTargetFromFacts(searchGateFacts({ buf }), buf.pageState, { articleBoard: "Test" });
    };
    expect(target("article")).toEqual({ kind: "article", board: "Test" });
    for (const name of ["goto", "search", "search-typed"]) expect(target(name)).toBe(null);
    expect(target("landed")).toEqual({ kind: "article", board: "Test" });
  });
});

describe("upstream pttbbs 產的說明選單（文章列表的 h）", () => {
  const { rowTexts } = screenAt(helpMenuFx, "help");
  const menu = parseHelpMenuScreen(rowTexts);

  test("認得出說明選單，第 1 頁、游標在第一項", () => {
    expect(menu).not.toBeNull();
    expect(menu.caption).toBe("文章列表");
    expect(menu.page).toBe(1);
    expect(menu.totalPages).toBeGreaterThanOrEqual(1);
    expect(menu.cursorIndex).toBe(0);
    expect(menu.items.length).toBe(rowTexts.length - 3); // 每頁 t_lines - 3 項
  });

  test("項目解析出鍵與名稱", () => {
    const byLabel = Object.fromEntries(menu.items.map((it) => [it.label, it]));
    expect(byLabel["發表"].keys).toEqual(["^P"]);
    expect(byLabel["推文"].keys).toContain("X");
    expect(byLabel["閱讀"].keys).toContain("Enter");
    expect(byLabel["回應"].keys).toEqual(["y", "Y"]);
    expect(byLabel["進板"].keys).toEqual(["b", "B"]);
    expect(byLabel["傳送訊息"].keys).toEqual(["w", "W"]);
  });

  test("在說明選單按 ⏎ 不會被當成進板而 arm", () => {
    expect(boardEntryArms(rowTexts, "\r")).toBe(false);
  });
});

describe("upstream pttbbs 產的進板畫面", () => {
  test("進板畫面（notes＋請按任意鍵繼續）判成要送鍵跳過", () => {
    const { rowTexts, facts } = screenAt(boardNoteFx, "note");
    expect(rowTexts[0]).toContain("歡迎來到 Notes 板");
    expect(boardNoteDecision(facts)).toEqual({ action: "skip", key: " ", shape: "pause" });
  });

  test("按鍵之後落地文章列表 ⇒ 解除", () => {
    const { facts } = screenAt(boardNoteFx, "list");
    expect(classifyListScreen(facts)).toEqual({ kind: "clean-list", boardName: "Notes" });
    expect(boardNoteDecision(facts)).toEqual({ action: "landed", board: "Notes" });
  });
});

describe("upstream pttbbs 產的看板列表（我的最愛）", () => {
  const { rowTexts, facts } = screenAt(boardListFx, "fav");
  const FAV = ["Test", "Notes", "Gossip", "Movie"];

  test("判成可接手的我的最愛", () => {
    const brd = classifyBoardListScreen(facts);
    expect(brd).toMatchObject({
      variant: "fav",
      newflag: false,
      parked: true,
      cursorNum: 1,
      topNum: 1,
      engageable: true,
    });
    expect(boardListContextKind(facts)).toBe("brdlist");
  });

  test("逐列解析出編號／板名／未讀", () => {
    FAV.forEach((name, i) => {
      const t = rowTexts[3 + i];
      expect(parseBoardListName(t)).toBe(name);
      // seed 的 Test／Notes 有文章、Gossip／Movie 沒有
      expect(parseFavRow(t)).toMatchObject({ num: i + 1, name, unread: i < 2 });
    });
    expect(parseFavRow(rowTexts[3]).desc).toBe("測試看板");
  });

  test("在看板列表按 ⏎ 是進板 ⇒ arm", () => {
    expect(boardEntryArms(rowTexts, "\r")).toBe(true);
  });

  // psb.c#vs_cmd_bar（upstream 7e58998d）：底列只要放得下就保留 (←)回上層，
  // 寬度不夠時改擠掉 HIGH 指令（這一幀是 (v)已讀/未讀）。
  test("底列的 (←)回上層 是可點的 ← 鍵", () => {
    const { buf } = screenAt(boardListFx, "fav");
    const keys = parseFunctionKeys(buf.lines[buf.rows - 1]);
    expect(keys.find((k) => k.label === "(←)")).toMatchObject({ keyBytes: "\x1b[D" });
  });
});

describe("upstream pttbbs 產的主功能表", () => {
  const { buf, facts } = screenAt(mainMenuFx, "menu");

  test("認得出主功能表（有 (F)avorite）", () => {
    expect(isHomeScreen(facts)).toBe(true);
    expect(classifyListScreen(facts).kind).toBe("menu");
    expect(buf.pageState).toBe(1);
  });
});

describe("upstream pttbbs 產的看板列表切換（y 全部看板、c 文章總數）", () => {
  const at = (name) => screenAt(boardListTogglesFx, name).facts;

  test("y 列出全部看板：caption 不變但認成 all，不接管", () => {
    expect(classifyBoardListScreen(at("all"))).toMatchObject({ variant: "all", engageable: false });
    expect(boardListContextKind(at("all"))).toBe("brdlist-other");
  });

  test("再按 y 回我的最愛：認回 fav、可接管", () => {
    expect(classifyBoardListScreen(at("fav-again"))).toMatchObject({ variant: "fav", engageable: true });
    expect(boardListContextKind(at("fav-again"))).toBe("brdlist");
  });

  test("c 切成文章總數：newflag、不接管（編號欄印的是總數）", () => {
    expect(classifyBoardListScreen(at("newflag"))).toMatchObject({ newflag: true, engageable: false });
    expect(boardListContextKind(at("newflag"))).toBe("brdlist-other");
  });

  test("the article-count page is placed by the favorites' names easy reading already holds (#221)", () => {
    const fav = at("fav-again");
    const favBrd = classifyBoardListScreen(fav);
    const names = new Map();
    for (let r = favBrd.geometry.headerRows; r < fav.rows - 1; ++r) {
      const num = parseBoardListNum(fav.rowTexts[r]);
      const name = parseBoardListName(fav.rowTexts[r]);
      if (num != null && name) names.set(num, name);
    }
    expect(names.size).toBeGreaterThan(0);
    const byName = new Map([...names].map(([n, b]) => [b, n]));
    const counts = at("newflag");
    const d = decorateNewflagBoardList(counts, classifyBoardListScreen(counts), {
      nameOfNum: (n) => names.get(n) || "",
      numOfName: (b) => (byName.has(b) ? byName.get(b) : null),
    });
    expect(d).toMatchObject({ engageable: true, topNum: favBrd.topNum, cursorNum: favBrd.cursorNum });
    for (const [num, name] of names) {
      const r = d.nums.indexOf(num);
      expect(parseBoardListName(d.rowTexts[r])).toBe(name);
      expect(parseBoardListNum(d.rowTexts[r])).toBe(num);
    }
    // Nothing held and no jump sent: the page is not placed.
    expect(decorateNewflagBoardList(counts, classifyBoardListScreen(counts), {})).toBe(null);
  });
});

describe("upstream pttbbs 產的新信提示（menu.c#redraw_title）", () => {
  const plain = screenAt(mainMenuFx, "menu");
  const mail = screenAt(mainMenuNewMailFx, "menu");

  // The inbox's mail state is also the mobile App Bar's hint (#325).
  test("有新信：收件匣（與手機 App Bar）、首頁儀表板都看得出來；主功能表照樣認得", () => {
    expect(newMailOnScreen(mail.rowTexts[0], mail.buf.pageState)).toBe(true);
    expect(hasNewMail(mail.rowTexts[0])).toBe(true);
    expect(appBarFromFacts(mail.facts, { pageState: mail.buf.pageState })).toMatchObject({ kind: "menu" });
    expect(isHomeScreen(mail.facts)).toBe(true);
  });

  // The notice's own red run (ESC[5;41m) breaks the title bar's one background:
  // its cells are skipped, so the menu stays MENU (1) for pageState consumers.
  test("有新信：TermBuf 仍判成選單（pageState 1）", () => {
    expect(mail.buf.pageState).toBe(1);
    expect(plain.buf.pageState).toBe(1);
  });

  test("沒有新信：兩處都是 false", () => {
    expect(newMailOnScreen(plain.rowTexts[0], plain.buf.pageState)).toBe(false);
    expect(hasNewMail(plain.rowTexts[0])).toBe(false);
    expect(appBarFromFacts(plain.facts, { pageState: plain.buf.pageState })).toMatchObject({ kind: "menu" });
  });
});

describe("upstream pttbbs 產的推文畫面（bbs.c#recommend）", () => {
  test("文章列表按 X ⇒ 推／噓／→ 選單；選 3 ⇒ 推文輸入列（→ 自己的 id:），打字後仍是輸入列", () => {
    expect(classifyPushScreen(screenAt(pushFx, "menu").rowTexts)).toEqual({
      kind: "typeMenu",
      booAllowed: true,
    });
    expect(classifyPushScreen(screenAt(pushFx, "push-1").rowTexts)).toEqual({
      kind: "inputPrompt",
      type: "→",
      userId: "tester",
    });
    expect(classifyPushScreen(screenAt(pushFx, "push-2").rowTexts)).toMatchObject({
      kind: "inputPrompt",
      userId: "tester",
    });
  });
});

describe("upstream pttbbs 產的搜尋 prompt（read.c#ask_filter_predicate、do_select）", () => {
  const KINDS = ["title", "author", "push", "board"];
  const only = (fx, name, kind) => {
    const { facts } = screenAt(fx, name);
    for (const k of KINDS) expect(isSearchPromptFrame(k, facts), `${name} 當成 ${k}`).toBe(k === kind);
  };

  test("文章列表的 / a Z s 各自認成對的那一種，其他種不認", () => {
    only(searchPromptsFx, "title", "title");
    only(searchPromptsFx, "author", "author");
    only(searchPromptsFx, "push", "push");
    only(searchPromptsFx, "board", "board");
  });

  test("已在搜尋結果裡再按 /：「增加條件 標題:」也認得", () => {
    only(searchRefineFx, "title", "title");
  });

  test("列表本身、主功能表都不是 prompt；主功能表的 s 是選看板 prompt", () => {
    only(searchPromptsFx, "list", null);
    only(searchRefineFx, "result", null);
    only(menuSearchFx, "menu", null);
    only(menuSearchFx, "board", "board");
  });
});

// seed.tsv 的 W 列：依序收 alice、bob、carol ⇒ 最新一位是 carol（swater_get_slot 把最新的
// 寄件人提到 swater[0]）。收件匣的解析不在這裡測：pfterm 只在等鍵前送出最後的畫面，一次收三顆
// 時前兩顆的底列早被蓋掉，跟真的連線上一顆一包不同。

describe("pttbbs before d5d1a743: the waterball reply prompt (default mode)", () => {
  const step = (name) => classifyReplyScreen(screenAt(legacyWaterballDefaultFx, name).rowTexts);

  test("第一下 ^R：訊息傳過去 prompt，對象是最新一位 ⇒ 回 carol 直接交給使用者", () => {
    const s = step("prompt");
    expect(s).toEqual({ mode: "default", selected: null, panel: false });
    expect(nextReplyStep(s, "carol", "carol", 1)).toBe("done");
    expect(nextReplyStep(s, "alice", "carol", 1)).toBe("next");
  });

  test("再按 ^R：訊息回顧，選中那則由新往舊（carol → bob → alice）", () => {
    expect(step("panel-1")).toEqual({ mode: "default", selected: "carol", panel: true });
    expect(step("panel-2")).toEqual({ mode: "default", selected: "bob", panel: true });
    expect(step("panel-3")).toEqual({ mode: "default", selected: "alice", panel: true });
    expect(nextReplyStep(step("panel-2"), "bob", "carol", 3)).toBe("done");
    expect(nextReplyStep(step("panel-2"), "alice", "carol", 3)).toBe("next");
  });
});

describe("pttbbs before d5d1a743: the one-to-one waterball list", () => {
  const step = (name) => classifyReplyScreen(screenAt(legacyWaterballOfoFx, name).rowTexts);

  test("^R 開名單，預設選最新一位，每按一下換下一位", () => {
    expect(step("ofo-1")).toEqual({ mode: "ofo", selected: "carol", panel: false });
    expect(step("ofo-2")).toEqual({ mode: "ofo", selected: "bob", panel: false });
    expect(step("ofo-3")).toEqual({ mode: "ofo", selected: "alice", panel: false });
    expect(nextReplyStep(step("ofo-1"), "carol", "carol", 1)).toBe("done");
    expect(nextReplyStep(step("ofo-1"), "alice", "carol", 1)).toBe("next");
  });

  test("主功能表那一幀不是回覆畫面 ⇒ 認不出（不送鍵）", () => {
    expect(step("menu")).toBe(null);
  });
});

// Since d5d1a743 ^R opens one full-screen chat window (chat.c#chat_ui_write):
// row 0 the header (聊天訊息 <me> → <peer> since 4c674d34, 訊息對話 before), row 1
// the tabs ([全部] then one per sender, newest first), the prompt (`傳給<id>:`
// since 4c674d34, `丟<id>: ` before) on the second-to-last row naming the reply
// target, and the footer. These screens are the committed fixtures
// (upstream HEAD); the old prompt and list keep their snapshots above.
describe("upstream pttbbs's waterball chat window (^R in the default scene)", () => {
  const step = (name) => classifyReplyScreen(screenAt(waterballDefaultFx, name).rowTexts);

  test("the first ^R opens the newest sender's tab: replying to carol needs no more keys", () => {
    const s = step("prompt");
    expect(s).toEqual({ mode: "chat", selected: "carol", panel: false });
    expect(nextReplyStep(s, "carol", "carol", 1)).toBe("done");
    expect(nextReplyStep(s, "alice", "carol", 1)).toBe("next");
  });

  test("on [全部] each ^R picks an older message and the prompt follows its sender", () => {
    // ^G moved to [全部]: the prompt names the newest sender until ^R picks one.
    expect(step(2)).toEqual({ mode: "chat", selected: "carol", panel: false });
    expect(step("panel-1")).toEqual({ mode: "chat", selected: "carol", panel: false });
    expect(step("panel-2")).toEqual({ mode: "chat", selected: "bob", panel: false });
    expect(step("panel-3")).toEqual({ mode: "chat", selected: "alice", panel: false });
    expect(nextReplyStep(step("panel-2"), "bob", "carol", 3)).toBe("done");
  });

  test("the main menu before ^R is not a reply screen", () => {
    expect(step("menu")).toBe(null);
  });
});

describe("upstream pttbbs's waterball chat window (Tab in the former one-to-one scene)", () => {
  const step = (name) => classifyReplyScreen(screenAt(waterballOfoFx, name).rowTexts);

  test("Tab moves to the next sender's tab and the prompt names them", () => {
    expect(step("ofo-1")).toEqual({ mode: "chat", selected: "carol", panel: false });
    expect(step("ofo-2")).toEqual({ mode: "chat", selected: "bob", panel: false });
    expect(step("ofo-3")).toEqual({ mode: "chat", selected: "alice", panel: false });
    expect(nextReplyStep(step("ofo-2"), "alice", "carol", 2)).toBe("next");
    expect(nextReplyStep(step("ofo-3"), "alice", "carol", 3)).toBe("done");
  });
});

// Tapping 回覆 in the inbox (MessageInbox.reply) against PTT played back from
// upstream's own frames (helpers/src_screens.js#scenePlayer): the keys the app
// sends, the frame PTT ends on, and that the reply stops watching. A key the
// scene did not record draws nothing, as PTT would for a key it ignores.
const SENDERS = ["alice", "bob", "carol"];
const FULL_SENDERS = [...SENDERS, ...Array.from({ length: 14 }, (_, i) => `peer${String(i + 1).padStart(2, "0")}`)];
const R = "\x12";
const TAB = "\t";
const inboxWire = (from, msg) => u2b("\x1b[1;33;46m★" + from + "\x1b[0;1;37;45m " + msg + " \x1b[m\x1b[K");

// `refuse`: the app keeps the key from PTT (easy reading's article refuses ^R).
function tapReply(fx, from, target, { senders = SENDERS, refuse = false } = {}) {
  const ptt = scenePlayer(fx, from);
  if (refuse) ptt.view.sendKeyAsUser = (key) => ptt.sent.push(`refused ${key}`);
  let watching = 0;
  const add = ptt.buf.addEventListener.bind(ptt.buf);
  const remove = ptt.buf.removeEventListener.bind(ptt.buf);
  ptt.buf.addEventListener = (type, fn) => {
    if (type === "screenSettled") watching++;
    add(type, fn);
  };
  ptt.buf.removeEventListener = (type, fn) => {
    if (type === "screenSettled") watching--;
    remove(type, fn);
  };
  const inbox = new MessageInbox({ buf: ptt.buf, view: ptt.view, pttLine: new PttLine() });
  // The inbox's own new-mail watch stays; count only the reply's.
  const base = watching;
  senders.forEach((id, i) => inbox.noteData(inboxWire(id, `wb ${i}`)));
  const tap = (who) => {
    const item = inbox.state.items.find((i) => i.from === who);
    expect(inbox.reply(item)).toBe(true);
  };
  tap(target);
  return { ptt, inbox, tap, watching: () => watching - base };
}

// The prompt above the footer: whom a line typed now goes to.
const promptOf = (fx, name) => classifyReplyScreen(screenAt(fx, name).rowTexts);

describe("replying from the inbox in upstream's chat window (waterball_chat_replies)", () => {
  test("the scene's frames are the tabs upstream's chat_ui_write and Tab give", () => {
    const tab = (name) => {
      const rows = screenAt(waterballChatRepliesFx, name).rowTexts;
      const sel = /\[([^\]]+)\]/.exec(rows[1]);
      return [sel && sel[1], promptOf(waterballChatRepliesFx, name).selected];
    };
    // Every sender unread: the newest's tab.
    expect(tab("r1-open")).toEqual(["carol", "carol"]);
    // bob written and left: alice is the only unread tab; [全部] names the tab first in line (bob, written last).
    expect(tab("r2-open")).toEqual(["alice", "alice"]);
    expect(tab("r2-all")).toEqual(["全部", "bob"]);
    // Nothing unread: the tab left last (carol, written to).
    expect(tab("r3-open")).toEqual(["carol", "carol"]);
    expect(tab("r4-open")).toEqual(["alice", "alice"]);
    // Left on [全部]: it opens there, naming alice (written last).
    expect(tab("r6-open")).toEqual(["全部", "alice"]);
  });

  test("the newest sender, the window opening on their unread tab: ^R only", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "menu", "carol");
    ptt.settle();
    expect(ptt.sent).toEqual([R]);
    expect(ptt.frame).toBe("r1-open");
    expect(watching()).toBe(0);
  });

  test("the second newest sender: ^R, one Tab", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "menu", "bob");
    ptt.settle();
    expect(ptt.sent).toEqual([R, TAB]);
    expect(ptt.frame).toBe("r1-bob");
    expect(watching()).toBe(0);
  });

  test("the third newest sender: ^R, two Tabs (waterball_ofo)", () => {
    const { ptt, watching } = tapReply(waterballOfoFx, "menu", "alice");
    ptt.settle();
    expect(ptt.sent).toEqual([R, TAB, TAB]);
    expect(ptt.frame).toBe("ofo-3");
    expect(watching()).toBe(0);
  });

  test("a second reply after the first: the window opens on the unread alice and Tabs past [全部] to carol", () => {
    const { ptt, tap, watching } = tapReply(waterballChatRepliesFx, "menu", "bob");
    ptt.settle();
    ptt.type("hi\r");
    ptt.type("\r");
    expect(ptt.frame).toBe("r1-exit");
    tap("carol");
    ptt.settle();
    expect(ptt.sent).toEqual([R, TAB, R, TAB, TAB, TAB]);
    expect(ptt.frame).toBe("r2-carol");
    expect(watching()).toBe(0);
  });

  test("nothing unread: the window reopens on the tab written last", () => {
    let t = tapReply(waterballChatRepliesFx, "r2-exit", "carol");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame]).toEqual([[R], "r3-open"]);
    t = tapReply(waterballChatRepliesFx, "r2-exit", "alice");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame]).toEqual([[R, TAB, TAB], "r3-alice"]);
    expect(t.watching()).toBe(0);
  });

  test("the newest sender while the window opens on another sender's tab: ^R, then Tab to them", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "r3-exit", "carol");
    ptt.settle();
    expect(ptt.sent).toEqual([R, TAB]);
    expect(ptt.frame).toBe("r4-carol");
    expect(watching()).toBe(0);
  });

  test("[全部] whose prompt names the target is where the reply stops", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "r4-exit", "alice");
    ptt.settle();
    expect(ptt.sent).toEqual([R, TAB, TAB]);
    expect(ptt.frame).toBe("r5-all");
    expect(watching()).toBe(0);
  });

  test("the window opening on [全部]: ^R only when it names the target, else Tab around", () => {
    let t = tapReply(waterballChatRepliesFx, "r5-exit", "alice");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame]).toEqual([[R], "r6-open"]);
    t = tapReply(waterballChatRepliesFx, "r5-exit", "bob");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame]).toEqual([[R, TAB, TAB, TAB], "r6-bob"]);
    expect(t.watching()).toBe(0);
  });

  test("the window still open after writing: Tab from the tab it is on", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "r6-sent", "carol");
    ptt.settle();
    expect(ptt.sent).toEqual([TAB, TAB]);
    expect(ptt.frame).toBe("r7-carol");
    expect(watching()).toBe(0);
  });

  // On the newest incoming sender's tab a ^R redraws nothing (write_ui_peek_key).
  test("the window still open on the newest sender's tab: Tab to another, nothing for them", () => {
    let t = tapReply(waterballChatRepliesFx, "r7-sent", "alice");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame]).toEqual([[TAB, TAB], "r8-alice"]);
    expect(t.watching()).toBe(0);
    t = tapReply(waterballChatRepliesFx, "r7-sent", "carol");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame]).toEqual([[], "r7-sent"]);
    expect(t.watching()).toBe(0);
  });

  test("another reply tapped before PTT answered takes over: only its Tabs follow", () => {
    const { ptt, tap, watching } = tapReply(waterballChatRepliesFx, "menu", "alice");
    tap("bob");
    ptt.settle();
    // The second ^R reaches the window as it opens: the scene has no frame for it.
    expect(ptt.sent).toEqual([R, R, TAB]);
    expect(ptt.frame).toBe("r1-bob");
    expect(watching()).toBe(0);
  });

  test("the connection closing mid-reply (inbox reset) sends nothing more", () => {
    const { ptt, inbox, watching } = tapReply(waterballChatRepliesFx, "menu", "alice");
    inbox.reset();
    ptt.settle();
    expect([ptt.sent, ptt.frame, watching()]).toEqual([[R], "r1-open", 0]);
  });

  test("a frame that settles twice gets one Tab", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "menu", "bob");
    expect(ptt.step()).toBe(true); // r1-open
    expect(ptt.sent).toEqual([R, TAB]);
    ptt.settleAgain();
    expect(ptt.sent).toEqual([R, TAB]);
    ptt.settle();
    expect(ptt.frame).toBe("r1-bob");
    expect(ptt.sent).toEqual([R, TAB]);
    expect(watching()).toBe(0);
  });
});

describe("replying from the inbox with more senders than the chat window keeps (waterball_chat_full)", () => {
  test("the window keeps the 16 newest: bob, the oldest kept, is 15 Tabs on; [全部] follows him", () => {
    expect(promptOf(waterballChatFullFx, "open").selected).toBe("peer14");
    expect(promptOf(waterballChatFullFx, "tab-15").selected).toBe("bob");
    expect(screenAt(waterballChatFullFx, "tab-16").rowTexts[0]).toContain("16");
    const { ptt, watching } = tapReply(waterballChatFullFx, "menu", "bob", { senders: FULL_SENDERS });
    ptt.settle();
    expect(ptt.sent).toEqual([R, ...Array(15).fill(TAB)]);
    expect(ptt.frame).toBe("tab-15");
    expect(watching()).toBe(0);
  });

  test("alice has no tab: once around the 17 tabs, then the reply stops", () => {
    const { ptt, watching } = tapReply(waterballChatFullFx, "menu", "alice", { senders: FULL_SENDERS });
    ptt.settle();
    expect(ptt.sent).toEqual([R, ...Array(17).fill(TAB)]);
    expect(ptt.frame).toBe("tab-17");
    expect(promptOf(waterballChatFullFx, "tab-17")).toEqual(promptOf(waterballChatFullFx, "open"));
    expect(watching()).toBe(0);
  });
});

describe("replying from the inbox on PTT before d5d1a743 (legacy frames)", () => {
  test("default mode: the newest sender is the prompt's; the others are picked in 訊息回顧 with ^R", () => {
    let t = tapReply(legacyWaterballDefaultFx, "menu", "carol");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame, t.watching()]).toEqual([[R], "prompt", 0]);
    t = tapReply(legacyWaterballDefaultFx, "menu", "bob");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame, t.watching()]).toEqual([[R, R, R], "panel-2", 0]);
    t = tapReply(legacyWaterballDefaultFx, "menu", "alice");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame, t.watching()]).toEqual([[R, R, R, R], "panel-3", 0]);
  });

  test("one-to-one mode: ^R down the list to the sender", () => {
    let t = tapReply(legacyWaterballOfoFx, "menu", "carol");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame, t.watching()]).toEqual([[R], "ofo-1", 0]);
    t = tapReply(legacyWaterballOfoFx, "menu", "bob");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame, t.watching()]).toEqual([[R, R], "ofo-2", 0]);
    t = tapReply(legacyWaterballOfoFx, "menu", "alice");
    t.ptt.settle();
    expect([t.ptt.sent, t.ptt.frame, t.watching()]).toEqual([[R, R, R], "ofo-3", 0]);
  });

  test("one-to-one mode: a frame that settles twice gets one ^R", () => {
    const { ptt, watching } = tapReply(legacyWaterballOfoFx, "menu", "alice");
    expect(ptt.step()).toBe(true); // ofo-1
    expect(ptt.sent).toEqual([R, R]);
    ptt.settleAgain();
    expect(ptt.sent).toEqual([R, R]);
    ptt.settle();
    expect([ptt.sent, ptt.frame, watching()]).toEqual([[R, R, R], "ofo-3", 0]);
  });
});

// Between d5d1a743 and 4c674d34 the same window was captioned 訊息對話 with a
// `訊息對話  <peer>` header and the prompt `丟<id>: `; production PTT may still
// draw it (frozen frames in fixtures/ptt_src_screens_legacy).
describe("replying from the inbox on PTT before 4c674d34 (the 訊息對話 chat window, legacy frames)", () => {
  test("the window and its prompt are recognized", () => {
    const rows = screenAt(legacyChatRepliesFx, "r1-open").rowTexts;
    expect(rows[0].trim().startsWith("訊息對話")).toBe(true);
    expect(rows[22].startsWith("丟carol: ")).toBe(true);
    expect(promptOf(legacyChatRepliesFx, "r1-open")).toEqual({ mode: "chat", selected: "carol", panel: false });
    expect(promptOf(legacyChatRepliesFx, "r2-all").selected).toBe("bob");
    expect(promptOf(legacyChatRepliesFx, "r1-exit")).toBe(null);
  });

  test("an earlier sender: ^R, one Tab; a second reply Tabs past [全部]", () => {
    const { ptt, tap, watching } = tapReply(legacyChatRepliesFx, "menu", "bob");
    ptt.settle();
    expect([ptt.sent, ptt.frame]).toEqual([[R, TAB], "r1-bob"]);
    ptt.type("hi\r");
    ptt.type("\r");
    tap("carol");
    ptt.settle();
    expect([ptt.sent, ptt.frame, watching()]).toEqual([[R, TAB, R, TAB, TAB, TAB], "r2-carol", 0]);
  });

  test("alice pushed out of the 16 tabs: once around the 17 tabs, then the reply stops", () => {
    const { ptt, watching } = tapReply(legacyChatFullFx, "menu", "alice", { senders: FULL_SENDERS });
    ptt.settle();
    expect([ptt.sent, ptt.frame, watching()]).toEqual([[R, ...Array(17).fill(TAB)], "tab-17", 0]);
  });
});

describe("replying from the inbox when PTT shows nothing the reply knows", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("^R refused (easy reading's article): no other key, the reply gives up once PTT is silent", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "menu", "bob", { refuse: true });
    ptt.settle();
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(watching()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(watching()).toBe(0);
    expect(ptt.sent).toEqual(["refused r"]);
    expect(ptt.frame).toBe("menu");
  });

  test("a key PTT draws nothing for: no further key, the reply gives up 4.5 s after it", () => {
    // The window open on alice's tab, the scene's last frame: the Tab toward
    // someone else draws nothing here.
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "r8-alice", "nobody", { senders: [...SENDERS, "nobody"] });
    ptt.settle();
    expect(ptt.sent).toEqual([TAB]);
    vi.advanceTimersByTime(SILENCE_MS);
    expect(watching()).toBe(0);
    expect(ptt.sent).toEqual([TAB]);
  });

  test("each key is waited for on its own: a slow PTT that answers every key within 4.5 s still gets the reply through", () => {
    const { ptt, watching } = tapReply(waterballChatRepliesFx, "r1-exit", "carol");
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(SILENCE_MS - 1);
      expect(ptt.step()).toBe(true);
    }
    expect([ptt.sent, ptt.frame, watching()]).toEqual([[R, TAB, TAB, TAB], "r2-carol", 0]);
  });
});

describe("upstream pttbbs 產的推文流程（bbs.c#recommend 輸入 → 確認 → 寫入）", () => {
  const kind = (name) => classifyPushScreen(screenAt(pushFlowFx, name).rowTexts);

  test("打完內容 ⏎ ⇒ 確定[y/N]；y⏎ 之後離開推文畫面", () => {
    expect(kind("menu")).toMatchObject({ kind: "typeMenu" });
    expect(kind("input")).toEqual({ kind: "inputPrompt", type: "推", userId: "tester" });
    expect(kind("confirm")).toEqual({ kind: "confirm" });
    expect(kind("done")).toEqual({ kind: "other" });
  });

  test("寫進文章的推文列帶時間戳 ⇒ 不是輸入列；Test 板不記 IP ⇒ detectIpLogged 為 false（不是 null）", () => {
    const { rowTexts } = screenAt(pushFlowFx, "article");
    const row = rowTexts.find((t) => /^推 tester *: *hello/.test(t));
    expect(row).toBeTruthy();
    expect(classifyPushScreen([row])).toEqual({ kind: "other" });
    expect(detectIpLogged(rowTexts)).toBe(false);
  });
});

describe("upstream pttbbs 產的 #AID 找不到（read.c 的 AID 搜尋）", () => {
  const at = (name) => {
    const { buf, rowTexts, facts } = screenAt(aidMissFx, name);
    return { rowTexts, facts, last: rowTexts[buf.rows - 1] };
  };
  const hit = (rowTexts) => rowTexts.some((t) => AID_NOT_FOUND_RE.test(t));

  test("找不到／不合法兩種訊息都認得，而且是按任意鍵（送空白收掉）", () => {
    for (const [name, text] of [
      ["not-found", "找不到這個文章代碼"],
      ["invalid", "不合法的文章代碼"],
    ]) {
      // 訊息印在 prompt 那一列，底列是 pressanykey 的「請按任意鍵繼續」橫幅。
      const { rowTexts, last } = at(name);
      expect(rowTexts.some((t) => t.includes(text))).toBe(true);
      expect(hit(rowTexts)).toBe(true);
      expect(resolveDismiss({ lastRowText: last, cursorOnInputField: false })).toMatchObject({ bytes: " " });
    }
  });

  test("列表本身與收掉訊息後的列表不會被當成找不到", () => {
    expect(hit(at("list").rowTexts)).toBe(false);
    const back = at("back");
    expect(hit(back.rowTexts)).toBe(false);
    expect(classifyListScreen(back.facts).kind).toBe("clean-list");
  });
});

describe("upstream pttbbs 產的看板列表重新整理（board.c 的 / 關鍵字 prompt）", () => {
  const [open, submit] = buildBoardListRefreshSteps({});
  const facts = (name) => screenAt(boardListRefreshFx, name).facts;

  test("重整目標是看板列表；/ 開出關鍵字 prompt 才算第一步落地", () => {
    expect(refreshTargetFromFacts(facts("fav"), 0, {})).toEqual({ kind: "board-list" });
    expect(isBoardKeywordPromptFrame(facts("fav"))).toBe(false);
    expect(isBoardKeywordPromptFrame(facts("keyword"))).toBe(true);
    expect(open.keys).toBe("/");
    expect(open.expect(null, facts("keyword"))).toBe(true);
    expect(open.expect(null, facts("fav"))).toBe(false);
  });

  test("⏎ 送出後回到看板列表，第二步落地；prompt 那一幀游標不在列上 ⇒ 平滑捲動不接管", () => {
    expect(submit.expect(null, facts("reloaded"))).toBe(true);
    expect(classifyBoardListScreen(facts("reloaded"))).toMatchObject({ parked: true, engageable: true });
    // prompt 畫在倒數第二列，列表與 footer 都還在 ⇒ 仍認得是看板列表，但游標停在輸入欄。
    expect(classifyBoardListScreen(facts("keyword"))).toMatchObject({ parked: false, engageable: false });
  });
});

describe("upstream pttbbs 產的文章列表 v prompt（bbs.c#b_mark_read_unread）", () => {
  test("v 開出的 getdata prompt 認得、列表那一幀不認", () => {
    const prompt = screenAt(markReadPromptFx, "prompt");
    expect(markReadPromptShown(prompt.rowTexts)).toBe(true);
    expect(markReadPromptShown(screenAt(markReadPromptFx, "list").rowTexts)).toBe(false);
  });

  test("prompt 是輸入欄 ⇒ 關閉／逃生送 ^C，不是空白", () => {
    const { buf, rowTexts } = screenAt(markReadPromptFx, "prompt");
    expect(buf.isCursorOnInputField()).toBe(true);
    const d = resolveDismiss({ lastRowText: rowTexts[buf.rows - 1], cursorOnInputField: true });
    expect(d.kind).toBe(DISMISS_INPUT);
  });
});

describe("upstream pttbbs 產的離站流程（xyz.c#Goodbye）", () => {
  const facts = (name) => {
    const { buf, rowTexts } = screenAt(goodbyeFx, name);
    return {
      buf,
      rowTexts,
      screen: { row0: rowTexts[0], lastRowText: rowTexts[buf.rows - 1], cursorOnInputField: buf.isCursorOnInputField() },
    };
  };

  test("主功能表 ⇒ 不送逃生鍵，直接 G⏎", () => {
    expect(logoutEscapeKey(facts("menu").screen)).toEqual({ menu: true });
    expect(isGoodbyeConfirm(facts("menu").rowTexts)).toBe(false);
  });

  test("G⏎ 開出確認 prompt", () => {
    const { rowTexts, screen } = facts("confirm");
    expect(isGoodbyeConfirm(rowTexts)).toBe(true);
    expect(isAnyKeyPause(screen.lastRowText)).toBe(false);
    expect(screen.cursorOnInputField).toBe(true);
  });

  test("y⏎ 之後的停留時間是 pressanykey ⇒ 送空白讓 server 關線", () => {
    const { screen, rowTexts } = facts("pause");
    expect(isAnyKeyPause(screen.lastRowText)).toBe(true);
    expect(isGoodbyeConfirm(rowTexts)).toBe(false);
  });
});

// #208: every step of posting and replying, as compose_screen must see it. A
// wrong kind makes the compose session type into the wrong prompt.
describe("upstream pttbbs compose screens (bbs.c#do_post_article, #do_reply, edit.c)", () => {
  const classify = (fx, name) => classifyComposeScreen(screenAt(fx, name).rowTexts);

  test("post: category, title, editor, save menu, result", () => {
    expect(classify(composePostFx, "list").kind).toBe("other");
    expect(classify(composePostFx, "category")).toEqual({
      kind: "category",
      labels: ["問題", "建議", "討論", "心得", "閒聊", "請益", "情報", "公告"],
    });
    expect(classify(composePostFx, "title")).toEqual({ kind: "title", value: "[問題]" });
    expect(classify(composePostFx, "editor")).toMatchObject({
      kind: "editor",
      insert: true,
      autoIndent: false,
      line: 1,
      col: 1,
    });
    expect(classify(composePostFx, "editor-typed")).toMatchObject({ kind: "editor", line: 1, col: 5 });
    expect(classify(composePostFx, "save-menu")).toEqual({
      kind: "saveMenu",
      action: "發文",
      target: "post",
      canChangeTitle: true,
      noSelfDelete: false,
    });
    expect(classify(composePostFx, "posted")).toEqual({ kind: "posted", credited: false });
    expect(classify(composePostFx, "list-after").kind).toBe("other");
  });

  test("post: a moderator-only category", () => {
    expect(classify(composePostReservedFx, "reserved").kind).toBe("reservedCategory");
  });

  test("reply from the article: destination, title, quote, save menu, result", () => {
    expect(classify(composeReplyFx, "article").kind).toBe("other");
    expect(classify(composeReplyFx, "destination")).toEqual({
      kind: "replyDestination",
      board: true,
      mail: true,
      both: true,
      boardBlocked: false,
    });
    expect(classify(composeReplyFx, "keep-title")).toEqual({
      kind: "keepTitle",
      original: "Re: [問題] 第一篇測試文章",
    });
    expect(classify(composeReplyFx, "quote").kind).toBe("quote");
    expect(classify(composeReplyFx, "editor").kind).toBe("editor");
    expect(classify(composeReplyFx, "save-menu")).toMatchObject({ kind: "saveMenu", target: "reply" });
    expect(classify(composeReplyFx, "posted").kind).toBe("posted");
    expect(classify(composeReplyFx, "list-after").kind).toBe("other");
  });

  test("the quote is read from the editor PTT puts it in", () => {
    const shown = screenAt(composeReplyFx, "editor");
    const status = classifyComposeScreen(shown.rowTexts);
    const r = new QuoteReader().next(editorView(shown.buf, status, shown.facts.curY));
    expect(r).toEqual({ text: "※ 引述《alice (alice)》之銘言：\n: body\n" });
  });

  test("reply: new title, quote ratio, abort", () => {
    const kind = (name) => classify(composeReplyAbortFx, name).kind;
    expect(kind("new-title")).toBe("newTitle");
    expect(kind("quote")).toBe("quote");
    expect(kind("editor")).toBe("editor");
    expect(classify(composeReplyAbortFx, "editor-typed")).toMatchObject({ kind: "editor", line: 10 });
    expect(kind("quote-ratio")).toBe("quoteRatio");
    expect(kind("editor-again")).toBe("editor");
    expect(kind("abort-confirm")).toBe("abortConfirm");
    expect(kind("aborted")).toBe("pause");
    expect(kind("list-after")).toBe("other");
  });
});

// #208: compose_flow.js answers each upstream screen with exactly the keys the
// scene sent next, so PTT accepted every one of them (the scenes were made from
// the flow's own answers). Keys reach PTT as Big5, as the session sends them.
describe("compose_flow against upstream screens", () => {
  const frameIndex = (fx, name) => fx.frames.findIndex((f) => f.name === name);

  // From the frame named `from` to the end: each answer is the next frame's keys,
  // and the flow is done on the last frame.
  const walk = (fx, from, plan) => {
    let progress = initialProgress();
    const start = frameIndex(fx, from);
    for (let i = start; i < fx.frames.length - 1; ++i) {
      const { rowTexts } = screenAt(fx, fx.frames[i].name);
      const answer = nextComposeKeys(plan, classifyComposeScreen(rowTexts), progress, rowTexts);
      expect({ frame: fx.frames[i].name, keys: answer.keys && u2b(answer.keys) }).toEqual({
        frame: fx.frames[i].name,
        keys: fx.frames[i + 1].keys,
      });
      progress = answer.progress;
    }
    const { rowTexts } = screenAt(fx, fx.frames[fx.frames.length - 1].name);
    return nextComposeKeys(plan, classifyComposeScreen(rowTexts), progress, rowTexts);
  };

  test("post with a category: category, title typed and checked, text, save, result", () => {
    const labels = classifyComposeScreen(screenAt(composeFlowPostFx, "category").rowTexts).labels;
    const plan = composePlan(
      { kind: "post", title: "Hello", text: "line one\nline two", category: "1" },
      labels,
    );
    expect(plan.title).toBe("[問題] Hello");
    expect(walk(composeFlowPostFx, "category", plan)).toEqual({ done: true });
  });

  test("reply to the board: explicit answers, no PTT quote, an empty editor", () => {
    const plan = composePlan({
      kind: "reply",
      title: "Re: [問題] 第一篇測試文章",
      text: "answer",
      destination: "board",
    });
    expect(walk(composeFlowReplyFx, "destination", plan)).toEqual({ done: true });
  });

  test("the editor holding PTT's quote is not typed into", () => {
    const { rowTexts } = screenAt(composeReplyFx, "editor");
    const plan = composePlan({ kind: "reply", title: "x", text: "answer" });
    const answer = nextComposeKeys(plan, classifyComposeScreen(rowTexts), initialProgress(), rowTexts);
    expect(answer.fail.reason).toBe("editorNotReady");
  });

  test("a title PTT does not take as typed fails instead of looping", () => {
    const { rowTexts } = screenAt(composeFlowPostFx, "title-typed");
    const plan = composePlan({ kind: "post", title: "Other", text: "x" });
    const answer = nextComposeKeys(plan, classifyComposeScreen(rowTexts), {
      ...initialProgress(),
      titleTyped: true,
    });
    expect(answer.fail.reason).toBe("titleRefused");
  });

  test("a moderator-only category fails with PTT's screen", () => {
    const { rowTexts } = screenAt(composePostReservedFx, "reserved");
    const plan = composePlan({ kind: "post", title: "x", text: "x", category: "8" }, ["a"]);
    expect(nextComposeKeys(plan, classifyComposeScreen(rowTexts)).fail).toMatchObject({
      reason: "reservedCategory",
      source: "ptt",
    });
  });

  test("abortKeys leave a post before the editor and a reply at its destination", () => {
    const abortAt = (fx, name) => abortKeys(classifyComposeScreen(screenAt(fx, name).rowTexts));
    const next = (fx, name) => fx.frames[frameIndex(fx, name) + 1].keys;
    for (const name of ["category", "title", "destination"])
      expect([name, abortAt(composeFlowAbortFx, name)]).toEqual([name, next(composeFlowAbortFx, name)]);
    expect(abortAt(composeFlowAbortFx, "post-left")).toBe(null);
    expect(abortAt(composeFlowAbortFx, "reply-left")).toBe(null);
  });

  test("abortKeys leave the editor: ^Q, confirm, pause", () => {
    const abortAt = (name) =>
      abortKeys(classifyComposeScreen(screenAt(composeReplyAbortFx, name).rowTexts));
    expect(abortAt("editor-again")).toBe("\x11");
    expect(abortAt("abort-confirm")).toBe("y");
    expect(abortAt("aborted")).toBe(" ");
    expect(abortAt("list-after")).toBe(null);
  });
});

// #230: writing and replying to mail, as compose_screen and compose_flow see
// upstream's mail.c screens.
describe("upstream pttbbs mail compose screens (mail.c#m_send, #mail_reply)", () => {
  const classify = (fx, name) => classifyComposeScreen(screenAt(fx, name).rowTexts);
  const kind = (fx, name) => classify(fx, name).kind;
  // The mail opened again with Enter after the reply was left: the pager on
  // the same mail, by its header (as the session's anchor check reads it).
  const expectMailAgain = (fx) => {
    const { rowTexts, facts } = screenAt(fx, "reopened");
    expect(classifyComposeScreen(rowTexts).kind).toBe("other");
    expect(classifyListScreen(facts).kind).toBe("article");
    const status = parseStatusRow(rowTexts[facts.rows - 1]);
    const ctx = articleContextFromScreen(rowTexts[0], rowTexts[1], status, [rowTexts[2], rowTexts[3]]);
    expect(ctx).toMatchObject({ author: "alice", title: "[問題] 想請教一件事" });
    expect(articleAnchor(rowTexts.slice(0, 6))).toEqual({ author: "alice", subject: "[問題] 想請教一件事" });
  };

  test("new mail: recipient, title, editor, save menu, copy, sent", () => {
    expect(kind(composeMailNewFx, "list")).toBe("other");
    expect(classify(composeMailNewFx, "recipient")).toEqual({ kind: "recipient", value: "" });
    expect(classify(composeMailNewFx, "recipient-typed")).toEqual({ kind: "recipient", value: "alice" });
    expect(classify(composeMailNewFx, "title")).toEqual({ kind: "title", value: "" });
    expect(classify(composeMailNewFx, "title-typed")).toEqual({ kind: "title", value: "Hello mail" });
    expect(kind(composeMailNewFx, "editor")).toBe("editor");
    expect(classify(composeMailNewFx, "editor-typed")).toMatchObject({ kind: "editor" });
    expect(classify(composeMailNewFx, "save-menu")).toMatchObject({
      kind: "saveMenu",
      target: "mail",
      action: "發信",
    });
    expect(classify(composeMailNewFx, "keep-copy")).toEqual({ kind: "keepCopy", defaultChoice: "N" });
    expect(kind(composeMailNewFx, "sent")).toBe("mailSent");
    expect(kind(composeMailNewFx, "list-after")).toBe("other");
  });

  test("new mail: an unknown recipient is PTT's refusal", () => {
    expect(kind(composeMailNewAbortFx, "recipient")).toBe("recipient");
    expect(kind(composeMailNewAbortFx, "cancelled")).toBe("other"); // back on the mailbox
    expect(classify(composeMailNewAbortFx, "recipient-typed")).toEqual({ kind: "recipient", value: "nobody" });
    const unknown = classify(composeMailNewAbortFx, "unknown");
    expect(unknown.kind).toBe("refused");
    expect(unknown.message).toContain("這裡沒有這個人啦");
    expect(kind(composeMailNewAbortFx, "list-after")).toBe("other");
  });

  test("mail reply: keep title, quote, editor, save menu, copy, sent", () => {
    expect(kind(composeMailReplyFx, "mail")).toBe("other");
    expect(classify(composeMailReplyFx, "keep-title")).toMatchObject({ kind: "keepTitle" });
    expect(classify(composeMailReplyFx, "keep-title").original).toMatch(/^Re: /);
    expect(kind(composeMailReplyFx, "quote")).toBe("quote");
    expect(kind(composeMailReplyFx, "editor")).toBe("editor");
    expect(classify(composeMailReplyFx, "save-menu")).toMatchObject({ kind: "saveMenu", target: "mail" });
    expect(classify(composeMailReplyFx, "keep-copy")).toEqual({ kind: "keepCopy", defaultChoice: "N" });
    expect(kind(composeMailReplyFx, "sent")).toBe("mailSent");
    expect(kind(composeMailReplyFx, "list-after")).toBe("other");
  });

  test("mail reply: quote, abort confirm, pause", () => {
    expect(kind(composeMailQuoteFx, "keep-title")).toBe("keepTitle");
    expect(kind(composeMailQuoteFx, "quote")).toBe("quote");
    expect(kind(composeMailQuoteFx, "editor")).toBe("editor");
    expect(kind(composeMailQuoteFx, "abort-confirm")).toBe("abortConfirm");
    expect(kind(composeMailQuoteFx, "aborted")).toBe("refused");
    expect(classify(composeMailQuoteFx, "aborted").message).toContain("取消。");
    expect(kind(composeMailQuoteFx, "list-after")).toBe("other");
    expectMailAgain(composeMailQuoteFx);
  });

  test("mail reply abort scene", () => {
    expect(kind(composeMailReplyAbortFx, "keep-title")).toBe("keepTitle");
    expect(kind(composeMailReplyAbortFx, "quote")).toBe("quote");
    expect(kind(composeMailReplyAbortFx, "editor")).toBe("editor");
    expect(kind(composeMailReplyAbortFx, "abort-confirm")).toBe("abortConfirm");
    expect(kind(composeMailReplyAbortFx, "aborted")).toBe("refused");
    expect(classify(composeMailReplyAbortFx, "aborted").message).toContain("取消。");
    expect(kind(composeMailReplyAbortFx, "list-after")).toBe("other");
    expectMailAgain(composeMailReplyAbortFx);
  });
});

describe("compose_flow against upstream mail screens", () => {
  const frameIndex = (fx, name) => fx.frames.findIndex((f) => f.name === name);
  const walk = (fx, from, plan) => {
    let progress = initialProgress();
    for (let i = frameIndex(fx, from); i < fx.frames.length - 1; ++i) {
      const { rowTexts } = screenAt(fx, fx.frames[i].name);
      const answer = nextComposeKeys(plan, classifyComposeScreen(rowTexts), progress, rowTexts);
      const sent = answer.keys && u2b(answer.keys);
      expect({ frame: fx.frames[i].name, keys: sent }).toEqual({
        frame: fx.frames[i].name,
        keys: fx.frames[i + 1].keys,
      });
      progress = answer.progress;
    }
    const { rowTexts } = screenAt(fx, fx.frames[fx.frames.length - 1].name);
    return nextComposeKeys(plan, classifyComposeScreen(rowTexts), progress, rowTexts);
  };

  test("new mail: recipient, title, text, save, no copy", () => {
    const plan = composePlan({
      kind: "mail",
      recipient: "alice",
      title: "Hello mail",
      text: "answer",
      keepCopy: false,
    });
    expect(walk(composeMailNewFx, "recipient", plan)).toEqual({ done: true });
  });

  test("mail reply: PTT's own Re: title kept, quote, text, save, keep a copy", () => {
    const plan = composePlan({ kind: "mailReply", title: "Re: [問題] 想請教一件事", text: "answer", keepCopy: true });
    expect(walk(composeMailReplyFx, "keep-title", plan)).toEqual({ done: true });
  });

  test("abortKeys leave the mail screens", () => {
    const abortAt = (fx, name) => abortKeys(classifyComposeScreen(screenAt(fx, name).rowTexts));
    expect(abortAt(composeMailNewAbortFx, "recipient")).toBe("\x03");
    expect(abortAt(composeMailNewAbortFx, "list-after")).toBe(null);
    expect(abortAt(composeMailReplyAbortFx, "keep-title")).toBe("\x03");
    expect(abortAt(composeMailReplyAbortFx, "quote")).toBe("\x03");
    expect(abortAt(composeMailReplyAbortFx, "editor")).toBe("\x11");
    expect(abortAt(composeMailReplyAbortFx, "abort-confirm")).toBe("y");
    expect(abortAt(composeMailReplyAbortFx, "aborted")).toBe(" ");
    expect(abortAt(composeMailReplyAbortFx, "list-after")).toBe(null);
  });
});

// #324: a board reply sent to the author's mailbox (bbs.c#do_reply →
// mail.c#mail_reply), and a board with replies closed (BRD_NOREPLY).
describe("upstream pttbbs board reply to the author's mailbox (bbs.c#do_reply, mail.c#mail_reply)", () => {
  const frameIndex = (fx, name) => fx.frames.findIndex((f) => f.name === name);
  const classify = (fx, name) => classifyComposeScreen(screenAt(fx, name).rowTexts);
  const kind = (fx, name) => classify(fx, name).kind;
  // compose_flow's answer at each frame from `from` to `to` is the key the
  // scene sent next; the answer at `to` is returned.
  const walk = (fx, from, to, plan) => {
    let progress = initialProgress();
    for (let i = frameIndex(fx, from); i < frameIndex(fx, to); ++i) {
      const { rowTexts } = screenAt(fx, fx.frames[i].name || i);
      const answer = nextComposeKeys(plan, classifyComposeScreen(rowTexts), progress, rowTexts);
      const sent = answer.keys && u2b(answer.keys);
      expect({ frame: fx.frames[i].name, keys: sent }).toEqual({
        frame: fx.frames[i].name,
        keys: fx.frames[i + 1].keys,
      });
      progress = answer.progress;
    }
    const { rowTexts } = screenAt(fx, to);
    return nextComposeKeys(plan, classifyComposeScreen(rowTexts), progress, rowTexts);
  };

  test("m at the destination: mail_reply's title, quote, editor, mail save menu, copy, sent", () => {
    expect(classify(composeReplyAuthorFx, "destination")).toMatchObject({
      kind: "replyDestination",
      board: true,
      mail: true,
      both: true,
    });
    expect(classify(composeReplyAuthorFx, "keep-title")).toMatchObject({
      kind: "keepTitle",
      original: "Re: [問題] 第一篇測試文章",
    });
    expect(kind(composeReplyAuthorFx, "quote")).toBe("quote");
    expect(kind(composeReplyAuthorFx, "editor")).toBe("editor");
    expect(classify(composeReplyAuthorFx, "save-menu")).toMatchObject({ kind: "saveMenu", target: "mail" });
    expect(classify(composeReplyAuthorFx, "keep-copy")).toEqual({ kind: "keepCopy", defaultChoice: "N" });
    expect(kind(composeReplyAuthorFx, "sent")).toBe("mailSent");
    expect(kind(composeReplyAuthorFx, "list-after")).toBe("other");
  });

  test("compose_flow walks a reply to the author's mailbox to the article list", () => {
    const plan = composePlan({
      kind: "reply",
      title: "Re: [問題] 第一篇測試文章",
      text: "answer",
      destination: "mail",
      keepCopy: false,
    });
    expect(walk(composeReplyAuthorFx, "destination", "list-after", plan)).toEqual({ done: true });
  });

  test("replies closed: PTT offers mail; n goes back to the list, y to mail_reply", () => {
    expect(kind(composeNoReplyFx, "no-reply")).toBe("noReply");
    expect(abortKeys(classify(composeNoReplyFx, "no-reply"))).toBe("n\r");
    expect(kind(composeNoReplyFx, "list-left")).toBe("other");
    expect(classify(composeNoReplyFx, "keep-title")).toMatchObject({
      kind: "keepTitle",
      original: "Re: [問題] 不開放回覆的文章",
    });
    // Leaving mail_reply's editor ends with its 取消。 banner.
    expect(kind(composeNoReplyFx, "quote-abort-confirm")).toBe("abortConfirm");
    expect(classify(composeNoReplyFx, "quote-aborted")).toMatchObject({ kind: "refused" });
    expect(classify(composeNoReplyFx, "save-menu")).toMatchObject({ kind: "saveMenu", target: "mail" });
  });

  test("compose_flow walks a reply on a board with replies closed to the article list", () => {
    const plan = composePlan({
      kind: "reply",
      title: "Re: [問題] 不開放回覆的文章",
      text: "answer",
      destination: "mail",
      keepCopy: false,
    });
    expect(walk(composeNoReplyFx, "send-no-reply", "list-after", plan)).toEqual({ done: true });
  });
});
