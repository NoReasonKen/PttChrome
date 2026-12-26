import {
  articleContextFromListRow,
  articleContextFromScreen,
  shouldClearArticleContextOnSettle
} from "../../src/js/comment_parse";
import { parseStatusRow } from "../../src/js/string_util";

// term_view 的「目前這篇」事實（_articleAuthor／_articleBoard／_articleTitle：App Bar
// 標題、#AID 遞補看板、同作者高亮）。原本只有讀到檔頭才覆寫 ⇒ 沒有檔頭的特殊文章
// （進站的系統公告、pmore 動畫…）會沿用上一篇的標題（手機 App Bar 顯示舊文章標題，
// 「站內信箱僅供…」公告頁）。
describe("articleContextFromScreen（每幀：設定／清空／沿用）", () => {
  const top = parseStatusRow(
    "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~03 行              (h)說明 (←/q)離開  "
  );
  const later = parseStatusRow(
    "  瀏覽 第 2/3 頁 ( 60%)  目前顯示: 第 23~45 行              (h)說明 (←/q)離開  "
  );

  test("有檔頭 → 作者／看板／標題一起設定", () => {
    expect(
      articleContextFromScreen(
        "作者  wowBenny (nick) 看板 C_Chat",
        "標題  [閒聊] 測試",
        top
      )
    ).toEqual({ author: "wowbenny", board: "C_Chat", title: "[閒聊] 測試", byline: "wowBenny (nick)", time: null });
  });

  // #66: the App Bar's third line (ID with nickname, original case) and the time
  // exactly as the header shows it, from the rows after the title.
  test("檔頭的暱稱與時間（App Bar 用）：作者原樣含暱稱、時間原樣；轉信列不影響", () => {
    expect(
      articleContextFromScreen(
        " 作者  wowBenny (阿 B)                                 看板  C_Chat ",
        " 標題  [閒聊] 測試",
        top,
        [" 時間  Thu Oct 29 23:10:05 2026", " 轉信  ptt.cc"]
      )
    ).toEqual({
      author: "wowbenny",
      board: "C_Chat",
      title: "[閒聊] 測試",
      byline: "wowBenny (阿 B)",
      time: "Thu Oct 29 23:10:05 2026"
    });
    // 開燈的純文字模式（冒號）與站內信（沒有看板欄）。
    expect(
      articleContextFromScreen("作者: someone (暱稱) 看板: Test", "標題: x", top, ["時間: Wed Aug 12 00:19:48 2026"])
    ).toMatchObject({ byline: "someone (暱稱)", time: "Wed Aug 12 00:19:48 2026" });
    expect(articleContextFromScreen("作者  someone (暱稱)", "標題  信", top, ["時間  Wed Aug 12 00:19:48 2026"]))
      .toMatchObject({ board: null, byline: "someone (暱稱)" });
  });

  // A post saved on the site only labels its board 站內 instead of 看板
  // (pttbbs include/common.h STR_POST2 "站內:"); it is still a post on that
  // board. Without the board, Back from it reveals no list layer.
  test("a site-only post's header names its board under 站內", () => {
    expect(
      articleContextFromScreen(
        "作者  mod (MT)                                                  站內  Test   ",
        "標題  [公告] Weekly cleanup",
        top,
        ["時間  Fri Apr 17 10:32:57 2009"]
      )
    ).toEqual({ author: "mod", board: "Test", title: "[公告] Weekly cleanup", byline: "mod (MT)", time: "Fri Apr 17 10:32:57 2009" });
    expect(articleContextFromScreen("作者: mod (MT) 站內: Test", "標題: x", top)).toMatchObject({ board: "Test", byline: "mod (MT)" });
    // The field ends the line: a nickname holding the word is not the board.
    expect(articleContextFromScreen("作者  mod (站內 notes) 看板 Test", "標題: x", top)).toMatchObject({ board: "Test", byline: "mod (站內 notes)" });
  });

  // #545: a forwarded article quotes the original's header, and a pager page
  // can start exactly on it. PTT draws an article's own header at line 1 only.
  const QUOTED = ["作者: orig (Original) 看板: OrigBoard", "標題: [閒聊] 原本的標題"];

  test("a later page starting on a quoted header changes nothing", () => {
    expect(articleContextFromScreen(...QUOTED, later, ["時間: Wed Aug 12 00:19:48 2026"])).toBeNull();
    // A pager that shows no line numbers (override bar): its page index says it.
    const overridden = { pageIndex: 2, rowIndexStart: null };
    expect(articleContextFromScreen(...QUOTED, overridden)).toBeNull();
  });

  test("a page without a readable status row is read as before", () => {
    expect(articleContextFromScreen(...QUOTED, null)).toMatchObject({ author: "orig", board: "OrigBoard", title: "[閒聊] 原本的標題" });
  });

  test("沒有檔頭的文章首頁（系統公告）→ 全部清空，不可沿用上一篇", () => {
    expect(
      articleContextFromScreen(
        "** 站內信箱僅供與站內其它使用者訊息交流，或方便與它站交換資料。",
        "   請各位使用者別把站內信箱拿來當熱門看板永久備份空間超收上千或上萬封文件，",
        top
      )
    ).toEqual({ author: null, board: null, title: null, byline: null, time: null });
  });

  test("非首頁沒有檔頭 → 沿用（null）", () => {
    expect(articleContextFromScreen("內文", "內文", later)).toBeNull();
  });

  test("狀態列不是文章狀態列（prompt 蓋住）→ 沿用", () => {
    expect(articleContextFromScreen("內文", "內文", null)).toBeNull();
  });

  test("舊式狀態列無行號：第 1 頁 → 視為首頁", () => {
    expect(
      articleContextFromScreen("動畫", "", {
        pageIndex: 1,
        rowIndexStart: null,
        rowsUnknown: true
      })
    ).toEqual({ author: null, board: null, title: null, byline: null, time: null });
    expect(
      articleContextFromScreen("動畫", "", {
        pageIndex: 2,
        rowIndexStart: null,
        rowsUnknown: true
      })
    ).toBeNull();
  });
});

// #77: a first page without a header takes the identity of the list row it
// was opened from. Rows as mbbsd/bbs.c#readdoent prints them.
describe("articleContextFromListRow", () => {
  const row = (author, glyph) => `   1150 +  11/30 ${author.padEnd(13)}${glyph}`;

  test("a reply row gives back the Re: its mark stands for", () => {
    expect(articleContextFromListRow(row("Dave", "R: [Talk] Far topic"), "Test")).toEqual({
      author: "dave", board: "Test", title: "Re: [Talk] Far topic", byline: "Dave", time: null
    });
  });

  test("an original row drops its mark, a forwarded row gives back Fw:", () => {
    expect(articleContextFromListRow(row("alice", "□ [Talk] Far topic"), "Test").title).toBe("[Talk] Far topic");
    expect(articleContextFromListRow(row("alice", "轉 [Talk] Far topic"), "Test").title).toBe("Fw: [Talk] Far topic");
  });

  test("a row with no author is no article", () => {
    expect(articleContextFromListRow("   1150 +  11/30 -            □ (本文已被刪除)", "Test")).toBeNull();
    expect(articleContextFromListRow("", "Test")).toBeNull();
  });
});

describe("shouldClearArticleContextOnSettle（離開文章 → 一律清空）", () => {
  test("穩定在列表／選單／空白畫面 → 清", () => {
    for (const pageState of [0, 1, 2])
      expect(shouldClearArticleContextOnSettle({ pageState })).toBe(true);
  });

  test("仍在文章 → 不清", () => {
    expect(shouldClearArticleContextOnSettle({ pageState: 3 })).toBe(false);
  });

  test("文章裡的 prompt／編輯器（好讀 functionMode）→ 不清", () => {
    expect(
      shouldClearArticleContextOnSettle({ pageState: 6, functionMode: true })
    ).toBe(false);
  });

  test("跳行修補進行中（跳至第幾行 prompt）→ 不清", () => {
    expect(
      shouldClearArticleContextOnSettle({ pageState: 0, healInFlight: true })
    ).toBe(false);
  });

  test("按任意鍵繼續（pageState 5，可能還會回文章）→ 不清", () => {
    expect(shouldClearArticleContextOnSettle({ pageState: 5 })).toBe(false);
  });
});
