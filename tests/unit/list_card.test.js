// @unit-env browser
// 手機 Phase 4：列表卡片（render/list_card.js、docs/mobile.md「Phase 4」）。
// 鎖三件事：欄位切在哪（出處 bbs.c#readdoent／board.c#brdlist_renderer）、外部契約
// （srow／data-row／data-list-*）、以及只在 enhance.listCards 時才取代 buildRow。
import {
  buildListCard,
  cardSegment,
  CARD_LAYOUT,
  layoutSpans,
} from "../../src/render/list_card";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, color, listRow } from "./helpers/screen_fixtures";
import {
  listRowSpan,
  listPageRows,
  isListCardBodyTarget,
  listViewportGeometry,
  listFillRows,
  listScreenRows,
  LIST_CARD_ROWS,
  LIST_CARD_LINES,
} from "../../src/js/mobile_layout";
import { ListSession } from "../../src/js/list_session";
import { BoardListSession } from "../../src/js/board_list_session";

afterEach(() => unmountAll());

const text = (node) => (node ? node.textContent : "");

describe("buildListCard：文章列表", () => {
  const chars = listRow("someone", "□ [心得] 手機卡片測試");

  // #60: the second row follows JPTT: number and author on the left, mark and
  // date on the right.
  test("第一行標題、第二行靠左序號・作者、靠右標記・日期", () => {
    const { node } = buildListCard({ chars, row: 5, kind: "article", forceWidth: 16 });
    expect(text(node.querySelector(".listCardTitle"))).toContain("[心得] 手機卡片測試");
    expect(text(node.querySelector(".listCardTitle"))).not.toContain("someone");
    const main = node.querySelector(".listCardMeta > .listCardMain");
    expect([...main.children].map((c) => c.className)).toEqual(["listCardNum", "listCardAuthor"]);
    expect(text(main.querySelector(".listCardNum"))).toBe("350024");
    expect(text(main.querySelector(".listCardAuthor")).trim()).toBe("someone");
    const info = node.querySelector(".listCardMeta > .listCardEnd.listCardInfo");
    expect(text(info)).toContain("6/14");
    expect(text(info)).not.toContain("350024");
  });

  // 推文數進標題行的左欄；次行左欄留空（序號・作者對齊標題），已讀標記放在日期前面。
  test("左欄：標題行放推文數 [9,11)；已讀標記 [7,9) 在次行右側、日期之前（顏色照原列）", () => {
    const c = row(
      seg("350024 "),
      seg("+ ", color(7, 0)),
      seg("爆", color(1, 0)),
      seg("6/14  "),
      seg("someone      "),
      seg("□ 測試"),
    );
    const { node } = buildListCard({ chars: c, row: 5, kind: "article", forceWidth: 16 });
    const push = node.querySelector(".listCardTitle > .listCardLead > .listCardPush");
    const info = node.querySelector(".listCardMeta > .listCardInfo");
    expect(text(push)).toBe("爆");
    expect(push.querySelector(".q1")).not.toBe(null);
    expect([...info.children].map((c) => c.className)).toEqual(["listCardMark", "listCardDate"]);
    expect(text(info.querySelector(".listCardMark"))).toBe("+");
    expect(text(node.querySelector(".listCardMeta > .listCardLead"))).toBe("");
    expect(text(node.querySelector(".listCardTitle .listCardMain"))).toBe("□ 測試");
    expect(text(info)).not.toContain("爆");
  });

  test("外部契約：bbsrow/srow、data-list-*、data-row（游標底色靠它）", () => {
    const { node } = buildListCard({
      chars,
      row: 7,
      kind: "article",
      forceWidth: 16,
      listAuthor: "someone",
      listTitle: "[心得] 手機卡片測試",
      highlightClass: "b4",
    });
    expect(node.getAttribute("type")).toBe("bbsrow");
    expect(node.getAttribute("srow")).toBe("7");
    expect(node.getAttribute("data-list-author")).toBe("someone");
    expect(node.getAttribute("data-list-title")).toBe("[心得] 手機卡片測試");
    const body = node.querySelector(".listCardBody");
    expect(body.getAttribute("data-type")).toBe("bbsline");
    expect(body.getAttribute("data-row")).toBe("7");
    // 游標底色下在卡片本體 ⇒ 整張卡片上色
    expect(body.classList.contains("b4")).toBe(true);
  });

  test("已讀列帶 data-list-read（低亮由容器 class 決定），未讀列不帶", () => {
    const read = buildListCard({ chars, row: 1, kind: "article", forceWidth: 16, listRead: true }).node;
    const unread = buildListCard({ chars, row: 2, kind: "article", forceWidth: 16 }).node;
    expect(read.hasAttribute("data-list-read")).toBe(true);
    expect(unread.hasAttribute("data-list-read")).toBe(false);
  });

  // 次行縮字後 + 與 ~ 分不出來（使用者回報）：卡片依 cell 8 帶 data-list-mark，CSS 放大
  // 未讀標記、把 ~ 調暗一階（list_card_css.test.js 鎖 CSS 那半）。
  test("data-list-mark：+／M ＝ unread、~ ＝ updated、已讀與看板列表不帶", () => {
    const withMark = (m) =>
      row(seg(" 350024 "), seg(m), seg(" 5"), seg(" 6/14 "), seg("someone      "), seg("□ 測試"));
    const mark = (m, kind = "article") =>
      buildListCard({ chars: withMark(m), row: 1, kind, forceWidth: 16 }).node.getAttribute(
        "data-list-mark",
      );
    expect(mark("+")).toBe("unread");
    expect(mark("M")).toBe("unread");
    expect(mark("~")).toBe("updated");
    expect(mark(" ")).toBe(null);
    expect(mark("m")).toBe(null);
    expect(mark("+", "board")).toBe(null);
  });

  test("空白列（短板補到 bodyRows）仍是一張卡片（固定高才對得上捲動數學）", () => {
    const { node } = buildListCard({ chars: row(seg("")), row: 9, kind: "article", forceWidth: 16 });
    expect(node.classList.contains("listCard")).toBe(true);
    expect(node.querySelectorAll(".listCardLine").length).toBe(LIST_CARD_LINES);
    expect(text(node).trim()).toBe("");
  });
});

// #366: the easy-reading list shows a blacklisted article as a row, in the
// format of a deleted article, with the native notice text.
describe("buildListCard：黑名單文章（blacklistNotice）", () => {
  const chars = listRow("someone", "□ [心得] 手機卡片測試");
  const notice = " 350024 + 2 6/14 -            □ (本文已被黑名單) [someone]";

  test("標題行是通知文字、作者欄是 -，原標題不出現；序號與日期照原列", () => {
    const { node } = buildListCard({
      chars,
      row: 5,
      kind: "article",
      forceWidth: 16,
      blacklistNotice: notice,
    });
    const title = text(node.querySelector(".listCardTitle .listCardMain"));
    expect(title).toBe("□ (本文已被黑名單) [someone]");
    expect(text(node)).not.toContain("手機卡片測試");
    expect(text(node.querySelector(".listCardAuthor"))).toBe("-");
    expect(text(node.querySelector(".listCardNum"))).toBe("350024");
    expect(text(node.querySelector(".listCardInfo"))).toContain("6/14");
    expect(node.hasAttribute("data-list-author")).toBe(false);
    expect(node.hasAttribute("data-list-title")).toBe(false);
  });
});

describe("buildListCard：看板列表（board.c#brdlist_renderer 欄位）", () => {
  // %7d 序號 [0,7)、隱板字 [7]、未讀 [8,10)、板名 [10,23)、類別 [23,28)、◎ [28,30)、
  // 敘述 [30,64)、人氣 [64,67)、板主 [67,80)
  const brd = row(
    seg("     12  "),
    seg(" "),
    seg("Gossiping    "),
    seg("綜合 "),
    seg("◎"),
    seg("[八卦]沒有開放政問" + " ".repeat(16)), // 18 + 16 ＝ %-34.34s
    seg("爆!"),
    seg("mod1/mod2"),
  );

  test("第一行板名・類別＋人氣；第二行敘述＋板主", () => {
    const { node } = buildListCard({ chars: brd, row: 3, kind: "board", forceWidth: 16 });
    const title = text(node.querySelector(".listCardTitle"));
    const meta = text(node.querySelector(".listCardMeta"));
    expect(title).toContain("Gossiping");
    expect(title).toContain("綜合");
    expect(text(node.querySelector(".listCardPopularity"))).toBe("爆!");
    expect(meta).toContain("[八卦]沒有開放政問");
    expect(text(node.querySelector(".listCardBM"))).toBe("mod1/mod2");
  });

  // 回歸：游標列 cell 0 的 `>`（labelListCursor）不是空白剪不掉，連同 %7d 補白留在
  // 序號前 ⇒ 游標那張卡片整行右移（「>   102   SYSOP」對上「101   Shadowverse」）。
  test("游標列：記號進固定寬游標欄，序號欄與非游標列同形", () => {
    const cur = row(
      seg(">   102  "),
      seg(" "),
      seg("SYSOP        "),
      seg("本站 "),
      seg("◎"),
      seg("被盜帳號發廣告" + " ".repeat(20)),
      seg("  2"),
      seg("站長"),
    );
    const other = row(
      seg("    101  "),
      seg(" "),
      seg("Shadowverse  "),
      seg("線上 "),
      seg("◎"),
      seg("[闇影詩章]" + " ".repeat(24)),
      seg("   "),
      seg("wen17"),
    );
    const a = buildListCard({ chars: cur, row: 3, kind: "board", forceWidth: 16 }).node;
    const b = buildListCard({ chars: other, row: 4, kind: "board", forceWidth: 16 }).node;
    expect(text(a.querySelector(".listCardInfo")).startsWith("102")).toBe(true);
    expect(text(b.querySelector(".listCardInfo")).startsWith("101")).toBe(true);
    expect(text(a.querySelector(".listCardCursor"))).toBe(">");
    expect(text(b.querySelector(".listCardCursor"))).toBe(" ");
    // 游標欄是標題行的第一個子節點，兩張卡片的欄位起點一致
    expect(a.querySelector(".listCardTitle").firstChild.className).toBe("listCardCursor");
    expect(b.querySelector(".listCardTitle").firstChild.className).toBe("listCardCursor");
  });

  test("文章列表游標列同理：記號不進序號欄", () => {
    const chars = listRow("someone", "□ 測試");
    chars[0].ch = ">";
    const { node } = buildListCard({ chars, row: 5, kind: "article", forceWidth: 16 });
    expect(text(node.querySelector(".listCardNum"))).toBe("350024");
    expect(text(node.querySelector(".listCardCursor"))).toBe(">");
  });

  test("版型表的 cell 範圍前後相接、不重疊", () => {
    for (const kind of Object.keys(CARD_LAYOUT)) {
      const spans = [...layoutSpans(CARD_LAYOUT[kind].title), ...layoutSpans(CARD_LAYOUT[kind].meta)]
        .map(([a, b]) => [a, b])
        .sort((x, y) => x[0] - y[0]);
      for (let i = 1; i < spans.length; ++i)
        expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1]);
    }
  });
});

// The class root (#229), its rows in the standard shape (term_view shifts them
// ten cells left): `%7d%c%s` [0,10), the 40-cell description [10,50), then BM.
// No row names a board, so its card shows the description and BM, and its
// identity is its number.
describe("buildListCard：分類看板根（#229）", () => {
  const root = (lead) =>
    row(seg(lead), seg("臺灣大學     臺大, 臺大, 臺大" + " ".repeat(12)), seg("bmAlpha"));

  test("第一行敘述，第二行板主・序號；身分是序號", () => {
    const { node } = buildListCard({ chars: root("      2   "), row: 4, kind: "boardClass", forceWidth: 16 });
    expect(text(node.querySelector(".listCardTitle"))).toContain("臺灣大學     臺大, 臺大, 臺大");
    expect(text(node.querySelector(".listCardBM"))).toBe("bmAlpha");
    expect(text(node.querySelector(".listCardInfo"))).toBe("2");
    expect(node.getAttribute("data-list-board")).toBe("#2");
  });

  test("看板列：ˇ 落在標記格，敘述與板主照常", () => {
    const c = row(seg("     12 ˇ"), seg("10/31～11/13 達卡青奧" + " ".repeat(19)), seg("bmKilo/bmLim"));
    const { node } = buildListCard({ chars: c, row: 4, kind: "boardClass", forceWidth: 16 });
    expect(text(node.querySelector(".listCardMark"))).toBe("ˇ");
    expect(text(node.querySelector(".listCardTitle"))).toContain("10/31～11/13 達卡青奧");
    expect(text(node.querySelector(".listCardBM"))).toBe("bmKilo/bmLim");
    expect(node.getAttribute("data-list-board")).toBe("#12");
  });

  test("連結列：顯示連結文字，身分仍是序號", () => {
    const c = row(seg("     14       --> 即時熱門看板 <--"));
    const { node } = buildListCard({ chars: c, row: 4, kind: "boardClass", forceWidth: 16 });
    expect(text(node.querySelector(".listCardTitle"))).toContain("--> 即時熱門看板 <--");
    expect(node.getAttribute("data-list-board")).toBe("#14");
  });

  test("游標列的身分與非游標列相同", () => {
    const { node } = buildListCard({ chars: root(">     2   "), row: 4, kind: "boardClass", forceWidth: 16 });
    expect(node.getAttribute("data-list-board")).toBe("#2");
    expect(text(node.querySelector(".listCardCursor"))).toBe(">");
  });
});

// #196: mail.c#maildoent under mail_coldefs — cursor cell [0,1), "%5d %c "
// number [1,6) and read mark [7], date [9,15), sender [15,30), ◇/R: title from 30.
describe("buildListCard：信箱（mail.c#maildoent 欄位）", () => {
  const mail = (mark, cursor = " ") =>
    row(seg(cursor + "   12 "), seg(mark), seg(" "), seg("11/05 "), seg("carol          "), seg("◇ 聚會時間"));

  test("第一行信件標題；第二行序號・寄件人，靠右已讀標記・日期", () => {
    const { node } = buildListCard({ chars: mail("+"), row: 3, kind: "mail", forceWidth: 16 });
    expect(text(node.querySelector(".listCardTitle .listCardTitleText"))).toBe("◇ 聚會時間");
    const main = node.querySelector(".listCardMeta > .listCardMain");
    expect(text(main.querySelector(".listCardNum"))).toBe("12");
    expect(text(main.querySelector(".listCardAuthor"))).toBe("carol");
    expect(text(node.querySelector(".listCardMeta .listCardMark"))).toBe("+");
    expect(text(node.querySelector(".listCardMeta .listCardDate"))).toBe("11/05");
  });

  test("data-list-mark：+／M／R（未讀）＝ unread，讀過的不帶", () => {
    const mark = (m) =>
      buildListCard({ chars: mail(m), row: 3, kind: "mail", forceWidth: 16 }).node.getAttribute("data-list-mark");
    expect(mark("+")).toBe("unread");
    expect(mark("M")).toBe("unread");
    expect(mark("R")).toBe("unread");
    expect(mark(" ")).toBe(null);
    expect(mark("m")).toBe(null);
    expect(mark("r")).toBe(null);
  });

  test("游標列：記號進游標欄，序號照常", () => {
    const { node } = buildListCard({ chars: mail(" ", ">"), row: 3, kind: "mail", forceWidth: 16 });
    expect(text(node.querySelector(".listCardCursor"))).toBe(">");
    expect(text(node.querySelector(".listCardNum"))).toBe("12");
  });
});

describe("cardSegment：邊界落在全形字中間時擴成完整的字", () => {
  test("起點是全形字的第二格 ⇒ 往前含進 lead byte", () => {
    const chars = row(seg("ab"), seg("中文"));
    // 「中」佔 [2,4)，從 3 開始切
    expect(text(cardSegment(chars, 3, 6, 16, 0))).toBe("中文");
  });

  test("行尾空白剪掉；全空白回 null", () => {
    expect(text(cardSegment(row(seg("abc")), 0, 20, 16, 0))).toBe("abc");
    expect(cardSegment(row(seg("")), 0, 20, 16, 0)).toBe(null);
  });
});

describe("ScreenController：只在 enhance.listCards 時畫卡片", () => {
  const LINES = [
    row(seg("看板《Test》")),
    row(seg("  編號     日 期  作 者        文  章  標  題")),
    row(seg("")),
    listRow("alice", "□ 第一篇"),
    listRow("bob", "□ 第二篇"),
    row(seg(" 文章選讀  (y)回應(X)推文")),
  ];
  const props = (listCards) => ({
    lines: LINES,
    enableLinkInlinePreview: false,
    enableLinkHoverPreview: false,
    enhance: {
      pageState: 2,
      easyReading: true,
      listCards,
      listScroll: { bodyStart: 3, viewportPx: 320, scrollable: true },
    },
  });

  test("卡片模式：body 列變卡片，header／footer 不在視口裡", () => {
    const m = mountScreen(props("article"));
    const view = m.container.querySelector(".listBodyView");
    const cards = view.querySelectorAll(":scope > .listCard");
    expect(cards.length).toBe(2);
    expect(cards[0].getAttribute("srow")).toBe("3");
    expect(text(cards[1].querySelector(".listCardAuthor")).trim()).toBe("bob");
    expect(m.container.querySelectorAll(":scope > .listCard").length).toBe(0);
  });

  // 看板名在 App Bar、動作在底部導覽（docs/mobile.md「收起終端機標頭／狀態列」）。
  test("卡片模式：header 三列與 footer 收起，DOM 契約（srow／data-row）保留", () => {
    const m = mountScreen(props("article"));
    for (const r of [0, 1, 2, 5]) {
      const n = m.container.querySelector(`:scope > [type="bbsrow"][srow="${r}"]`);
      expect(n.classList.contains("mobileCollapsedRow")).toBe(true);
      expect(n.querySelector(`[data-type="bbsline"][data-row="${r}"]`)).not.toBe(null);
      expect(n.textContent).toBe("");
    }
  });

  test("卡片模式：黑名單作者的列是一張通知卡片，不是隱藏列（#366）", () => {
    const p = props("article");
    p.enhance.blacklist = new Set(["bob"]);
    const m = mountScreen(p);
    const cards = m.container.querySelectorAll(".listBodyView > .listCard");
    expect(cards.length).toBe(2);
    expect(cards[1].style.visibility).not.toBe("hidden");
    expect(text(cards[1])).toContain("(本文已被黑名單) [bob]");
    expect(text(cards[1])).not.toContain("第二篇");
    expect(text(cards[0])).toContain("第一篇");
  });

  test("桌機（沒有 listCards）：一張卡片都沒有、header／footer 照畫", () => {
    const m = mountScreen(props(undefined));
    expect(m.container.querySelectorAll(".listCard").length).toBe(0);
    expect(m.container.querySelectorAll(".mobileCollapsedRow").length).toBe(0);
    expect(m.container.textContent).toContain("看板《Test》");
  });

  // 回歸（tap 卡片偶爾落空）：卡片的底色下在整張卡片本體、不吃 col，所以點擊範圍讓
  // col > 0 時也只能搬 class，不准重畫。重畫會換掉手指下那張卡片，而觸控 tap 的
  // mouseup 會移動 hover 底色 ⇒ Chromium 不發 click。真 tap 的守護見
  // tests/e2e/offline/mobile_list_cards.offline.spec.js「畫面上有選取時 tap 卡片」。
  test("卡片模式移動游標底色（col > 0）：不換任何卡片節點，class 搬到新卡片", () => {
    const m = mountScreen(props("article"));
    const nodes = () =>
      Array.from(m.container.querySelectorAll('.listBodyView > .listCard, .listBodyView .listCardBody'));
    const lit = () =>
      Array.from(m.container.querySelectorAll(".listCardBody.b2")).map((n) => n.getAttribute("data-row"));
    const before = nodes();
    m.controller.setCursorHighlight({ row: 3, cls: "b2", col: 17 });
    expect(lit()).toEqual(["3"]);
    m.controller.setCursorHighlight({ row: 4, cls: "b2", col: 17 });
    expect(lit()).toEqual(["4"]);
    expect(nodes()).toEqual(before);
    // 快取與 DOM 同步：同一批列重畫一次，DOM 與從頭畫的一致。
    m.update(props("article"));
    const fresh = mountScreen(props("article"));
    fresh.controller.setCursorHighlight({ row: 4, cls: "b2", col: 17 });
    expect(m.container.querySelector(".listBodyView").innerHTML).toBe(
      fresh.container.querySelector(".listBodyView").innerHTML
    );
  });

  // 回歸（tap 卡片偶爾落空，第二輪）：上一條只守「col 不變」。畫面原本**沒有底色**
  // （NO_HIGHLIGHT 的 col 是 0，例如鍵盤底色關掉、游標列捲出序列）時，第一下 tap 的
  // mouseup 把 hover 底色從無變有（col 17）⇒ 舊條件走重畫，手指下那張卡片被換掉，
  // click 不發。斷言用 toBe 比**節點身分**（toEqual 只比結構，重建的節點也會過）。
  test("卡片模式從「沒有底色」到有底色（col > 0）：同一個節點，不重畫", () => {
    const m = mountScreen(props("article"));
    const card = (r) => m.container.querySelector(`.listBodyView > .listCard[srow="${r}"]`);
    const before = [card(3), card(4)];
    m.controller.setCursorHighlight({ row: 4, cls: "b2", col: 17 });
    expect(card(3)).toBe(before[0]);
    expect(card(4)).toBe(before[1]);
    expect(card(4).querySelector(".listCardBody").classList.contains("b2")).toBe(true);
    // 回到沒有底色也一樣只搬 class。
    m.controller.setCursorHighlight(null);
    expect(card(4)).toBe(before[1]);
    expect(m.container.querySelectorAll(".listCardBody.b2").length).toBe(0);
  });

  // 往上補頁在序列前面插入卡片：已經在畫面上的卡片（可能正在手指下）不准被換掉。
  test("卡片模式往上補頁：既有卡片同一個節點，列號跟著位移", () => {
    const older = listRow("zed", "□ 更早的一篇");
    const stable = (lines) => {
      const p = props("article");
      return { ...p, lines, enhance: { ...p.enhance, rowIdentityStable: true } };
    };
    const m = mountScreen(stable(LINES));
    const card = (r) => m.container.querySelector(`.listBodyView > .listCard[srow="${r}"]`);
    const before = [card(3), card(4)];
    const grown = [...LINES.slice(0, 3), older, ...LINES.slice(3)];
    m.update(stable(grown));
    expect(card(4)).toBe(before[0]);
    expect(card(5)).toBe(before[1]);
    expect(card(4).querySelector(".listCardBody").getAttribute("data-row")).toBe("4");
    const fresh = mountScreen(stable(grown));
    expect(m.container.querySelector(".listBodyView").innerHTML).toBe(
      fresh.container.querySelector(".listBodyView").innerHTML
    );
  });

  test("同一批列物件切換卡片模式 ⇒ 節點重建（listCards 進 annotationsKey）", () => {
    const m = mountScreen(props(undefined));
    m.update(props("article"));
    expect(m.container.querySelectorAll(".listBodyView > .listCard").length).toBe(2);
    m.update(props(undefined));
    expect(m.container.querySelectorAll(".listCard").length).toBe(0);
  });
});

describe("列表 session 的卡片換算（mobile_layout）", () => {
  test("卡片模式一筆佔 LIST_CARD_ROWS 列（兩行＋間距）；PgDn 翻一屏放得下的筆數", () => {
    expect(LIST_CARD_ROWS).toBe(3);
    expect(listRowSpan(false)).toBe(1);
    expect(listRowSpan(true)).toBe(LIST_CARD_ROWS);
    expect(listPageRows(20, false)).toBe(20);
    expect(listPageRows(20, true)).toBe(Math.floor(20 / LIST_CARD_ROWS));
    expect(listPageRows(21, true)).toBe(Math.floor(21 / LIST_CARD_ROWS));
    expect(listPageRows(1, true)).toBe(1);
  });

});

// 兩個列表 session 的捲動數學只靠 _rowHeight（每筆等高）與 _pageRows（PgUp/PgDn）。
// 看板列表沒有錄製素材可跑 e2e，這裡是它唯一的卡片換算守護。
describe.each([
  ["ListSession", ListSession],
  ["BoardListSession", BoardListSession],
])("%s 的卡片換算", (_, Session) => {
  const fake = (listCards) => ({
    _view: { chh: 15, listCards },
    _termBuf: { rows: 24 },
    _bodyRows: Session.prototype._bodyRows,
    headerRows: Session.prototype.headerRows,
  });

  test("_rowHeight：卡片＝LIST_CARD_ROWS × chh，一般＝chh", () => {
    expect(Session.prototype._rowHeight.call(fake(false))).toBe(15);
    expect(Session.prototype._rowHeight.call(fake(true))).toBe(15 * LIST_CARD_ROWS);
  });

  // 卡片模式 header／footer 收起，視口吃下整個 24 列（listViewportGeometry）。
  test("_pageRows：卡片一次翻 floor(rows/LIST_CARD_ROWS) 筆；_bodyRows（抓頁單位）不變", () => {
    expect(Session.prototype._pageRows.call(fake(false))).toBe(20);
    expect(Session.prototype._pageRows.call(fake(true))).toBe(Math.floor(24 / LIST_CARD_ROWS));
    expect(Session.prototype._bodyRows.call(fake(true))).toBe(20);
  });

  // 實錄（47 列、chh≈15.62、我的最愛 27 個看板）：短清單
  // 補白照桌機補到 bodyRows（43 筆）⇒ 卡片 43×39≈1677px ≫ 視口 734px ⇒ 清單下面一大塊
  // 空白也捲得到（scrollHeight 1679、maxScrollTop 945）。卡片只補到一個視口放得下的筆數。
  test("_maxScrollTop：短清單卡片不因補白多出可捲距離", () => {
    const chh = 734 / 47;
    const cardH = chh * LIST_CARD_ROWS;
    const s = {
      ...fake(true),
      _view: { chh, listCards: true },
      _termBuf: { rows: 47 },
      _rowHeight: Session.prototype._rowHeight,
      _pageRows: Session.prototype._pageRows,
      _sequence: () => new Array(27).fill(0),
      _sequenceLength: () => 27,
      _screen: () => ({ getListViewportPx: () => 734 }),
    };
    expect(Session.prototype._maxScrollTop.call(s)).toBeCloseTo(27 * cardH - 734, 3);
    s._sequence = () => new Array(5).fill(0);
    s._sequenceLength = () => 5;
    expect(Session.prototype._maxScrollTop.call(s)).toBe(0);
  });
});

describe("listScreenRows: the rows that cover the list's part of the screen", () => {
  test("cards count the pixels of the viewport, a card cut off at its end too", () => {
    const screen = mobileRowsPx => listScreenRows({ rows: 45, headerRows: 3, cards: true, view: { mobileRowsPx, chh: 15 } });
    expect(screen(45 * 16)).toBe(16);
    expect(screen(45 * 16 + 1)).toBe(17);
  });
  test("terminal rows cover it exactly", () => {
    expect(listScreenRows({ rows: 24, headerRows: 3, cards: false, view: { chh: 20 } })).toBe(20);
  });
});

describe("listFillRows（短清單補白筆數，term_view 補列與 session 捲動數學同源）", () => {
  test("格線：bodyRows（rows-4）；卡片：一個視口放得下的筆數", () => {
    expect(listFillRows({ rows: 24, headerRows: 3, cards: false })).toBe(20);
    expect(listFillRows({ rows: 47, headerRows: 3, cards: false })).toBe(43);
    expect(listFillRows({ rows: 47, headerRows: 3, cards: true })).toBe(Math.floor(47 / LIST_CARD_ROWS));
    expect(listFillRows({ rows: 47, headerRows: 3, cards: true }) * LIST_CARD_ROWS).toBeLessThanOrEqual(47);
  });
});

describe("listViewportGeometry（term_view／clientToPos／_pageRows 同源）", () => {
  test("格線：header 下面 rows-4 列；卡片：從頂端起整個高", () => {
    expect(listViewportGeometry({ rows: 24, headerRows: 3, cards: false })).toEqual({
      bodyTopRows: 3,
      viewportRows: 20,
    });
    expect(listViewportGeometry({ rows: 24, headerRows: 3, cards: true })).toEqual({
      bodyTopRows: 0,
      viewportRows: 24,
    });
  });

  // real-input: tests/e2e/offline/mobile_article_list_tap.offline.spec.js
  test("isListCardBodyTarget accepts the full-height body and rejects space outside it", () => {
    document.body.innerHTML =
      '<div class="main"><div class="listBodyView"><span class="listCard" id="card">' +
      '<span class="listCardBody"><span class="listCardLine" id="line">x</span></span>' +
      '</span></div><span id="blank">x</span></div>';
    expect(isListCardBodyTarget(document.getElementById("line"))).toBe(true);
    expect(isListCardBodyTarget(document.querySelector(".listCardBody"))).toBe(true);
    expect(isListCardBodyTarget(document.getElementById("card"))).toBe(false);
    expect(isListCardBodyTarget(document.getElementById("blank"))).toBe(false);
    expect(isListCardBodyTarget(document.querySelector(".main"))).toBe(false);
    expect(isListCardBodyTarget(null)).toBe(false);
    document.body.innerHTML = "";
  });
});

// A gem card (#325) has no article row identity: it is its title, a
// directory or an item, as the digest's route matches a gem row
// (page_route.gemRowMatches). A live layer finds its cards by it
// (stack_list_layer.cardIdentity), so two different items never share one.
describe("buildListCard: gem rows", () => {
  const gemRow = (num, title, dir) =>
    row(seg(" " + String(num).padStart(6) + ".  " + (dir ? "◆ " : "◇ ") + title));
  const idOf = (chars) => buildListCard({ chars, row: 3, kind: "gem", forceWidth: 16 }).node.dataset.listId;

  test("its identity is its title and whether it is a directory, not its number", () => {
    expect(idOf(gemRow(1, "first", false))).toBeTruthy();
    expect(idOf(gemRow(1, "first", false))).toBe(idOf(gemRow(7, "first", false)));
    expect(idOf(gemRow(1, "first", false))).not.toBe(idOf(gemRow(2, "second", false)));
    expect(idOf(gemRow(1, "first", false))).not.toBe(idOf(gemRow(1, "first", true)));
  });
});
