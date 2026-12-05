// 手機 Phase 4：列表好讀 body 列的卡片版（docs/mobile.md「Phase 4」）。
// 只在 term_view.listCards（手機＋列表好讀視窗）時由 render/screen.js#_renderRow 取代
// buildRow；桌機零改動（golden 快照不經過這裡）。
//
// 一筆 ＝ 固定 LIST_CARD_ROWS（3）個列高＝兩行內容＋卡片間距：list_scroll.js 的
// 位置↔scrollTop 換算是純乘除，卡片高一旦不固定整套捲動數學就失效（CSS `.listCard`
// locks height to three cells; the full-height body's padding stays inside it).
//
// 欄位一律**按 cell 切**（TermChar 陣列恆 80 格、DBCS 佔兩格）——不走 rowToText 的
// 字串索引，所以舊游標 ●／置底 ★ 這類全形前綴造成的位移（comment_parse.realignListColumns
// 要補的那件事）在這裡不存在。顏色沿用 LinkSegmentBuilder，與原列逐格同色。
// 欄位出處（不猜，一律對照 pttbbs 原始碼）：
//   文章列表 pttbbs `mbbsd/bbs.c#readdoent`：%7d 序號 [0,7)、標記 [7,9)、推文數 [9,11)、
//     日期 %-6.5s [11,17)、作者 %-13.12s（12 字＋1 空白）[17,30)、標題（含 □/R:/轉
//     前綴）從 30 起。切點與 comment_parse 同一組（parseListAuthor [17,29)、
//     parseListTitleRaw 從 29 起）：col 29 恆為作者欄的補白，前後空白一律剪掉。
//   看板列表 pttbbs `mbbsd/board.c#brdlist_renderer`：%7d 序號 [0,7)、隱板字 [7]、
//     未讀 ˇ [8,10)、板名 %-13s [10,23)、類別 %5.5s [23,28)、◎ [28,30)、中文敘述
//     %-34.34s [30,64)、人氣 3 格 [64,67)、板主 [67,80)。目錄列／禁入列／分隔線的
//     前 30 格同形（brdlist_folder／brdlist_hidden／brdlist_separator）。
//
// A blacklisted article (blacklistNotice, #366) keeps its number, marks and date
// from its own cells; its author and title are those of a deleted article: `-`
// and the native notice「□ (本文已被黑名單) [<作者>]」(comment_parse#
// blacklistNoticeText), so the card shows neither the author nor the title.
//
// 保留的外部契約（同 row.js 檔頭）：外層 span[type=bbsrow][srow]、data-list-author／
// data-list-title（右鍵加黑名單）、內層 [data-type=bbsline][data-row]（游標底色
// screen.js#_toggleRowClass 靠它，class 下在卡片本體 ⇒ 整張卡片上色）。
import cx from "classnames";
import { el } from "./dom";
import LinkSegmentBuilder from "./link_segment";
import {
  BLACKLIST_NOTICE_MARK,
  LIST_AUTHOR_COL_START,
  LIST_AUTHOR_COL_END,
  hasServerCursorMark,
  rowToText,
} from "../js/comment_parse";
import { rowIdentity } from "../js/row_identity";
import { parseBoardListName, parseBoardListNum } from "../js/board_list_parse";
import { parseGemListRow } from "../js/gem_list";
import { parseUserListRow } from "../js/user_list";
import { i18n } from "../js/i18n";

// A board list row's number and board name (at most 12 cells) fit in these.
const BOARD_NAME_CELLS = 32;

// [start, end) cell 範圍 → 一段上色的 DOM（沒有內容回 null）。邊界落在 DBCS 中間時
// 往外擴成完整的字；前後空白剪掉（卡片的欄位不需要補齊寬度，右對齊的序號也不必）。
export function cardSegment(chars, start, end, forceWidth, row, className) {
  const line = chars || [];
  let a = Math.max(0, start);
  let b = Math.min(line.length, end);
  if (a > 0 && line[a - 1] && line[a - 1].isLeadByte) a--;
  if (b > 0 && b < line.length && line[b - 1] && line[b - 1].isLeadByte) b++;
  while (b > a && isBlankCell(line[b - 1])) b--;
  while (a < b && isBlankCell(line[a])) a++;
  if (b <= a) return null;
  const builder = new LinkSegmentBuilder(row, false, forceWidth);
  for (let i = a; i < b; ++i) builder.readChar(line[i], i);
  return el("span", { class: className }, builder.build());
}

function isBlankCell(ch) {
  return (
    !ch ||
    ((ch.ch === " " || ch.ch === "" || ch.ch === "\u3000") && !ch.isLeadByte)
  );
}

// 兩種列表各自的「兩行裡放哪些 cell 範圍」。純資料，測試直接讀。
// 每行三段：lead（左欄固定寬，兩行上下對齊：推文數／已讀標記一眼掃得到）、main
// （吃剩餘寬度，放不下省略號）、end（靠右，包在 endClass 裡）。
export const CARD_LAYOUT = {
  article: {
    // 第一行：推文數 [9,11)｜標題；第二行：（左欄留空）序號・作者……標記 [7,9)
    // （+ 未讀／~ 有新推文）・日期。The empty lead keeps the number and author
    // aligned under the title, and the mark sits next to the date (#60).
    title: {
      lead: [9, 11, "listCardPush"],
      main: [[LIST_AUTHOR_COL_END, 80, "listCardTitleText"]],
      end: [],
    },
    meta: {
      lead: null,
      main: [
        [0, 7, "listCardNum"],
        [LIST_AUTHOR_COL_START, LIST_AUTHOR_COL_END, "listCardAuthor"],
      ],
      end: [
        [7, 9, "listCardMark"],
        [11, 17, "listCardDate"],
      ],
      endClass: "listCardInfo",
    },
  },
  mail: {
    // The mail list (#196), mail.c#maildoent under mail_coldefs: cursor cell
    // [0,1), "%5d %c " number [1,6) and read mark [7], date [9,15), sender
    // [15,30), ◇/R:/轉 title from 30. Laid out like an article card, without
    // the recommendation count mail does not have.
    title: {
      lead: null,
      main: [[30, 80, "listCardTitleText"]],
      end: [],
    },
    meta: {
      lead: null,
      main: [
        [0, 6, "listCardNum"],
        [15, 30, "listCardAuthor"],
      ],
      end: [
        [6, 9, "listCardMark"],
        [9, 15, "listCardDate"],
      ],
      endClass: "listCardInfo",
    },
  },
  board: {
    // 第一行：未讀 ˇ [8,10)｜板名・類別……人氣；第二行：◎中文敘述……板主・序號。
    title: {
      lead: [8, 10, "listCardMark"],
      main: [
        [10, 23, "listCardBoard"],
        [23, 28, "listCardClass"],
      ],
      end: [[64, 67, "listCardPopularity"]],
    },
    meta: {
      lead: null,
      main: [[28, 64, "listCardTitleText"]],
      end: [
        [67, 80, "listCardBM"],
        [0, 8, "listCardInfo"],
      ],
    },
  },
  // The online user list (#199), talk.c's user row (js/user_list.js): number
  // [1,7), pager character [8], ID [10,22), nickname [23,41), home column
  // [41,58), activity [58,75), idle time [75,80). First line: ID and
  // nickname. Second line: number and activity, idle time on the right. The
  // pager character and the home / description / record column are left out.
  user: {
    title: {
      lead: null,
      main: [
        [10, 23, "listCardUserId"],
        [23, 41, "listCardUserNick"],
      ],
      end: [],
    },
    meta: {
      lead: null,
      main: [
        [0, 7, "listCardNum"],
        [58, 75, "listCardUserActivity"],
      ],
      end: [[75, 80, "listCardUserIdle"]],
      endClass: "listCardInfo",
    },
  },
  // A gem directory (#325), a board's digest or a directory in it
  // (js/gem_list.js): number [1,7), title [12,56) past PTT's ◇/◆ mark, the
  // 編選 column [56,69) (a digest item's author) and the date [69,79). Laid
  // out like an article card; a directory carries data-gem-dir and a folder
  // mark instead of ◆.
  gem: {
    title: {
      lead: null,
      main: [[12, 56, "listCardTitleText"]],
      end: [],
    },
    meta: {
      lead: null,
      main: [
        [0, 7, "listCardNum"],
        [56, 69, "listCardAuthor"],
      ],
      end: [[69, 79, "listCardDate"]],
      endClass: "listCardInfo",
    },
  },
  // The class root (#229), its rows shifted to the standard number column
  // (term_view.accumulateBoardListLines): `%7d%c%s` [0,10), then the 40-cell
  // description and BM (board.c#choose_board IN_CLASSROOT). First line: unread
  // mark | description. Second line: BM and number.
  boardClass: {
    title: {
      lead: [8, 10, "listCardMark"],
      main: [[10, 50, "listCardTitleText"]],
      end: [],
    },
    meta: {
      lead: null,
      main: [],
      end: [
        [50, 80, "listCardBM"],
        [0, 8, "listCardInfo"],
      ],
    },
  },
};

// A board card's identity for a revealed board list (#31). Board names are
// ASCII and come right after the number, before any DBCS cell, so the cells up
// to the board's description hold the whole name. The class root's rows name
// no board: their number, as fixed as the class tree, is their identity.
function boardCardIdentity(chars, layout) {
  const lead = chars
    .slice(0, BOARD_NAME_CELLS)
    .map((c) => (c && c.ch) || " ")
    .join("");
  if (layout === CARD_LAYOUT.boardClass) {
    const num = parseBoardListNum(lead.slice(0, 8));
    return num == null ? undefined : "#" + num;
  }
  if (layout === CARD_LAYOUT.board)
    return parseBoardListName(lead) || undefined;
  return undefined;
}

// 文章卡片的已讀標記分類（cell 8，pttbbs `mbbsd/bbs.c#readdoent` 的 type 字元）→
// data-list-mark：'unread'（+、M：brc_unread == 1）／'updated'（~：讀過但有新推文）。
// 次行縮了字之後 + 與 ~ 幾乎分不出來，CSS 依它放大未讀標記、把 ~ 調暗一階。
export function articleCardMark(chars) {
  const ch = chars && chars[8] ? chars[8].ch : "";
  if (ch === "+" || ch === "M") return "unread";
  if (ch === "~") return "updated";
  return undefined;
}

// A mail card's unread mark (mail.c#maildoent's type character in cell 7):
// '+' unread, 'M' marked unread, 'R' replied unread.
export function mailCardMark(chars) {
  const ch = chars && chars[7] ? chars[7].ch : "";
  return ch === "+" || ch === "M" || ch === "R" ? "unread" : undefined;
}

// A gem card's key (#325): its title and whether it is a directory, as the
// digest's route matches a gem row (page_route.gemRowMatches). Gem rows have
// no article row identity, and their numbers move when the gem area changes.
function gemCardIdentity(gem) {
  return gem && gem.title
    ? "gem|" + (gem.dir ? "dir" : "item") + "|" + gem.title
    : undefined;
}

// An article or mail card's row identity key (row_identity.js), which
// stack_list_layer.cardIdentity reads back as data-list-id; undefined for a
// row without one (a deleted article) and for the other kinds of cards.
function articleCardIdentity(chars, layout) {
  if (layout !== CARD_LAYOUT.article && layout !== CARD_LAYOUT.mail)
    return undefined;
  const id = rowIdentity(rowToText(chars));
  return id ? id.key : undefined;
}

// 一行裡用到的全部 cell 範圍（測試檢查不重疊用）。
export function layoutSpans(line) {
  return [line.lead, ...line.main, ...line.end].filter(Boolean);
}

export function buildListCard({
  chars,
  row,
  kind,
  forceWidth,
  highlightClass,
  listAuthor,
  listTitle,
  listRead,
  listNewPush,
  blacklistNotice,
}) {
  const layout = CARD_LAYOUT[kind] || CARD_LAYOUT.article;
  const notice =
    blacklistNotice && layout === CARD_LAYOUT.article
      ? noticeParts(blacklistNotice)
      : null;
  // A user card's identity is its user ID (#199); a user who logged off has
  // none and is greyed (data-user-gone), a friend is marked (data-user-friend).
  const user = layout === CARD_LAYOUT.user ? parseUserListRow(chars) : null;
  const gem = layout === CARD_LAYOUT.gem ? parseGemListRow(chars) : null;
  // 游標記號（labelListCursor 的半形 `>`，舊 server 的全形 ● 佔兩格）蓋在 cell 0：
  // 它不是空白，cardSegment 剪不掉 ⇒ 連同後面 %7d 的補白一起留下，游標那張卡片整行
  // 右移。抽出來放進每張卡片都有的固定寬游標欄，欄位一律從記號之後切。
  const cursorCells = hasServerCursorMark(chars, 0)
    ? chars[0].isLeadByte
      ? 2
      : 1
    : 0;
  const part = ([a, b, cls]) =>
    notice && notice[cls] != null
      ? el("span", { class: cls }, notice[cls])
      : cardSegment(chars, Math.max(a, cursorCells), b, forceWidth, row, cls);
  // 游標欄兩行都有（第二行空白）⇒ 左欄上下對齊。
  // Keep score growth with the second line's read mark and date.
  const badge =
    listNewPush && layout === CARD_LAYOUT.article
      ? listNewPushBadge(listNewPush)
      : null;
  const line = (spec, cls, cursor, endLead = null) =>
    el("span", { class: cx("listCardLine", cls) }, [
      el("span", { class: "listCardCursor" }, cursor),
      el("span", { class: "listCardLead" }, spec.lead ? part(spec.lead) : null),
      el("span", { class: "listCardMain" }, spec.main.map(part)),
      spec.end.length
        ? el("span", { class: cx("listCardEnd", spec.endClass) }, [
            endLead,
            ...spec.end.map(part),
          ])
        : null,
    ]);
  return {
    node: el(
      "span",
      {
        type: "bbsrow",
        srow: row,
        class: "listCard",
        "data-list-author": listAuthor,
        "data-list-title": listTitle,
        "data-list-board": boardCardIdentity(chars, layout),
        "data-list-id": gem
          ? gemCardIdentity(gem)
          : articleCardIdentity(chars, layout),
        "data-list-read": listRead ? "" : undefined,
        "data-list-mark":
          layout === CARD_LAYOUT.article
            ? articleCardMark(chars)
            : layout === CARD_LAYOUT.mail
              ? mailCardMark(chars)
              : undefined,
        "data-user-id": user && user.id ? user.id : undefined,
        "data-user-friend": user && user.friend ? "" : undefined,
        "data-user-gone": user && user.gone ? "" : undefined,
        "data-gem-dir": gem && gem.dir ? "" : undefined,
      },
      el(
        "span",
        {
          class: cx("listCardBody", highlightClass),
          "data-type": "bbsline",
          "data-row": row,
        },
        [
          line(layout.title, "listCardTitle", cursorCells ? ">" : " "),
          line(layout.meta, "listCardMeta", " ", badge),
        ],
      ),
    ),
    slots: [],
  };
}

// A blacklist notice line's author and title, by the card classes they replace.
function noticeParts(text) {
  const at = text.lastIndexOf(BLACKLIST_NOTICE_MARK);
  return at < 0
    ? null
    : { listCardAuthor: "-", listCardTitleText: text.slice(at).trim() };
}

// The row that stands for an empty user list (#199, term_view._emptyListRow):
// `view` 'friends', 'all' or 'gem' (an empty gem directory, #325) picks the
// message. With cards it takes one card's
// height (the scroll maths counts it as a card); on the grid it is one row.
// It keeps the row contract (bbsrow / srow, bbsline / data-row).
export function buildListEmptyRow({ row, view, cards }) {
  const text = i18n(
    view === "gem"
      ? "list_emptyGem"
      : view === "friends"
        ? "list_emptyFriends"
        : "list_emptyUsers",
  );
  return el(
    "span",
    {
      type: "bbsrow",
      srow: row,
      class: cx("listEmptyRow", cards && "listCard"),
      "data-list-empty": view,
    },
    el(
      "span",
      { class: "listEmptyText", "data-type": "bbsline", "data-row": row },
      text,
    ),
  );
}

// 「+N」徽章：字放在 data-new-push，CSS ::after 畫（不會被選取／複製）。
export function listNewPushBadge(n) {
  return el("span", { class: "listNewPush", "data-new-push": "+" + n });
}

export default buildListCard;
