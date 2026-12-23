// Row 0（頂端標題列）的畫面判定 —— 純函式，零 DOM；唯一的狀態是 board_identity.js 學到的
// 「沒有《板名》的標題列屬於哪個板」（parseBoardKey／boardNameFromKey／sameBoard 查它）。
//
// pttbbs 的標題列有三種形狀（`mbbsd/vtuikit.c`）。舊版 CONFIRMED @ 03cdf5eb；
// 新版 CONFIRMED 讀碼 @ pttbbs origin/piaip.newui 7e35b24e（PTT2 09/20、PTT1 10/04）：
//   三段式 vs_header(title, mid, right, mid_cb)  →  `【title】` + 中段 + 右段（新舊相同）
//   單段式 vs_hdr(title)   →  舊 `【 title 】`；新 `【title】`（VMSG_HDR_* 改指向 VMSG_HEADER_*）
//   兩段式 vs_draw_hdr2(left, right)  →  舊：呼叫端自帶【】；新：`" " left " "`
//          ＋ VCLR_HDR2_RIGHT（0;30;47）的右段
// 本專案用來判畫面的四個標題（主功能表／分類看板／精華文章／看板列表）**全部走
// 三段式**（menu.c#showtitle → vs_header），所以字面值是 `【X】`，改版不受影響。
// 但括號形狀會動，判定收斂成一個地方、同時吃兩種形狀，下次再動時不必再翻八個檔案。
//
// 兩種形狀：
//   `【X】…`（三段式／新版單段式）
//   ` X …`  （新版兩段式：前後各一格半形空白）
// 兩者都要求從 **col 0** 起算——`indexOf(...) === 0` 的語意不可放寬成 `>= 0`：
// 文章內文與看板標題裡到處都有【】，只認開頭才是指紋。
//
// 已有自己 fallback 的兩處**刻意不改**，避免開第三份真相源，但登記在這裡：
//   src/js/auto_login.js          `MAIN_MENU = ['主功能表', '【主功能表】']`
//                                  （用 includes 做寬鬆比對，本來就吃得下新舊）
//   tests/e2e/helpers/login_flow.js `MAIN_MENU_MARKERS = ['主功能表','【主功能表】']`
//
// 守護：tests/unit/screen_titles.test.js

import { boardOfRow } from './board_identity';

export const MAIN_MENU = '主功能表';
export const CLASS_LIST = '分類看板';
export const ARCHIVE_LIST = '精華文章';
export const BOARD_LIST = '看板列表';
export const FAVOURITE = '我的最愛';

// row 0 的文字是否以 `name` 這個標題開頭（兩種括號形狀都算）。
export function rowHasTitle(rowText, name) {
  if (!rowText || !name) return false;
  return rowText.indexOf('【' + name + '】') === 0 ||
         rowText.indexOf(' ' + name + ' ') === 0;
}

// 任一命中即為真。呼叫端多半是「這是不是某種選單畫面」這種白名單判斷。
export function rowHasAnyTitle(rowText, names) {
  if (!rowText || !names) return false;
  for (var i = 0; i < names.length; ++i) {
    if (rowHasTitle(rowText, names[i])) return true;
  }
  return false;
}

// row 0 的三段式標題文字（`【X】` 的 X，去頭尾空白）；不是這個形狀回 null。
// 只認 col 0 起的【】（理由同 rowHasTitle）。手機 App Bar 的標題來源
// （mobile_app_bar.js）；文章列表的 `【板主:xxx】` 也是這個形狀，呼叫端自己先判列表。
const HEADER_TITLE_RE = /^【\s*([^【】]*?)\s*】/;
export function parseHeaderTitle(rowText) {
  if (!rowText) return null;
  var m = rowText.match(HEADER_TITLE_RE);
  return m && m[1] ? m[1] : null;
}

// setPageState / classifyListScreen / boardListContextKind 共用的「選單畫面」
// 白名單。三份原本各自抄一遍字面值，這裡收成一處。
export const MENU_TITLES = [MAIN_MENU, CLASS_LIST, ARCHIVE_LIST];

// Board name from the row-0 title bar: 「…看板《C_Chat》…」. The reversed title
// is repainted on every board switch (protocol §4 TITLE_REDRAW), so this is the
// aliasing guard for accumulated article numbers across boards.
const BOARD_NAME_RE = /《([^《》]+)》/;
export function parseBoardName(row0Text) {
  if (!row0Text) return null;
  const m = row0Text.match(BOARD_NAME_RE);
  return m ? m[1] : null;
}

// 「看板《X》」不保證在：vtuikit.c#vs_draw_header 在 `szmid + szright > w` 時整段丟掉
// 右側（看板描述太長，例：LoL「[LoL] 世界大賽主題曲 Know My Name」）。標題列左段是
// bbs.c#readtitle → redraw_title(currBM, …)，currBM 只有「板主:xxx」（過長截成 `..`）
// 與「徵求中」兩種 ⇒ 用它認出「這是文章列表的標題列」。
const ARTICLE_LIST_TITLE_RE = /^\s*【(?:板主:[^】]*|徵求中)】/;

// 看板身分鍵（列表好讀的 _boardName／facts.boardName 存的就是它）：有《板名》用板名；
// 被 server 省略時用 board_identity 認得的板名（#361：同一個板不論右段在不在都是同一
// 個鍵，描述中途變長也一樣）；還認不得才退用整條標題列文字（板主＋描述，跨板不同；以
// 「【」起頭，永遠不會等於真的板名）。要真板名（`s` 跳板、比對 deep link 目標）用
// boardNameFromKey，比「同一個板嗎」用 sameBoard：兩者都會再查一次 board_identity，
// 所以在認得之前存下的整列鍵，認得之後也算那個板。
export function parseBoardKey(row0Text) {
  const name = parseBoardName(row0Text);
  if (name != null) return name;
  if (!row0Text || !ARTICLE_LIST_TITLE_RE.test(row0Text)) return null;
  return boardOfRow(row0Text) ?? row0Text.trim();
}

// A board's own title row (its left part, 【板主:x】 or 【徵求中】), whatever is
// drawn under it: the list, a prompt over it or a message box.
export function isBoardTitleRow(row0Text) {
  return ARTICLE_LIST_TITLE_RE.test(row0Text || '');
}

// 文章列表的標題列（有《板名》，或被省略但左段是 currBM）。
export function isArticleListTitleRow(row0Text) {
  return parseBoardKey(row0Text) != null;
}

// The mail list (mbbsd/mail.c#mailtitle → redraw_title("郵件選單")): a
// three-part header like the menus, whose right part can still name the
// board last visited (currboard stays set), so the title is checked before
// any 《board》 is read. List easy reading keeps it under MAIL_LIST_KEY, which
// starts with 【 and so never reads as a board name (#196).
export const MAIL_LIST = '郵件選單';
export const MAIL_LIST_KEY = '【' + MAIL_LIST + '】';

export function isMailListTitleRow(row0Text) {
  return rowHasTitle(row0Text, MAIL_LIST);
}

// PTT's online user list (#199): 【休閒聊天】 lists every user, 【好友列表】 only
// friends (`f`/`F` toggles them). Its title row can name the board last
// visited too, so the title is checked before any 《board》 is read. Each view
// is a list of its own under its own key: the two number spaces never merge,
// and toggling rebuilds. Both keys start with 【 and never read as a board.
export const USER_LIST = '休閒聊天';
export const FRIEND_LIST = '好友列表';
export const USER_LIST_KEY = '【' + USER_LIST + '】';
export const FRIEND_LIST_KEY = '【' + FRIEND_LIST + '】';

// The user list's view from its title row: 'all', 'friends', or null.
export function userListViewOfRow(row0Text) {
  if (rowHasTitle(row0Text, USER_LIST)) return 'all';
  if (rowHasTitle(row0Text, FRIEND_LIST)) return 'friends';
  return null;
}

export function isUserListTitleRow(row0Text) {
  return userListViewOfRow(row0Text) != null;
}

export function isUserListKey(key) {
  return key === USER_LIST_KEY || key === FRIEND_LIST_KEY;
}

// The list identity key of a user-list title row, or null.
export function userListKeyOfRow(row0Text) {
  const view = userListViewOfRow(row0Text);
  return view === 'all' ? USER_LIST_KEY : view === 'friends' ? FRIEND_LIST_KEY : null;
}

// A board's gem area (gem.c#announce_header → redraw_title("精華文章", …)):
// its digest has been a directory of it since pttbbs c0ce95bf
// (bbs.c#enter_digest, #325). List easy reading holds a gem directory under
// GEM_LIST_KEY_PREFIX + board, which starts with 【 and never reads as a
// board name, so the board-only entrances stay off.
export const GEM_LIST_KEY_PREFIX = '【' + ARCHIVE_LIST + '】';

export function isGemListTitleRow(row0Text) {
  return rowHasTitle(row0Text, ARCHIVE_LIST);
}

// PTT's new-mail notice (menu.c#showtitle): while the user has unread mail,
// the title's middle is "    你有新信件    " (18 cells) in a colour of its own
// (ESC[5;41m, red, blinking) between the title bar's cells. Its column moves
// with the title's left and right parts (cols 30-47 on the main menu, 44-61
// on a board with a long 板主 part).
export const NEW_MAIL_MARK = '你有新信件';

// The row-0 cells the new-mail notice covers in `buf` (a TermBuf), as
// { start, end } (end exclusive), or null: a run of cells in one painted
// background other than the title bar's (col 0's, which holds the left
// part's 【) whose text holds NEW_MAIL_MARK. Only such a run is the notice:
// the text in the title's colour, a run of another colour without it, or
// the colours next to the run are not.
export function newMailNoticeSpan(buf) {
  const line = buf && buf.lines && buf.lines[0];
  if (!line || !line.length || typeof line[0].getBg !== 'function' || typeof buf.getRowText !== 'function') return null;
  const titleBg = line[0].getBg();
  if (!titleBg) return null;
  const cols = Math.min(buf.cols || line.length, line.length);
  for (let col = 1; col < cols; ) {
    const start = col;
    const bg = line[col].getBg();
    while (col < cols && line[col].getBg() === bg) col++;
    if (bg !== 0 && bg !== titleBg && buf.getRowText(0, start, col).indexOf(NEW_MAIL_MARK) >= 0) return { start, end: col };
  }
  return null;
}

// Every cell of row 0 in `ranges` ([start, end) pairs) shows the title
// bar's background (col 0's), the new-mail notice's cells aside; false
// without a notice.
function titleColourBesideNotice(buf, ranges) {
  const notice = newMailNoticeSpan(buf);
  if (!notice) return false;
  const line = buf.lines[0];
  const titleBg = line[0].getBg();
  for (const [start, end] of ranges) {
    for (let col = start; col < end; col++) {
      if (col >= notice.start && col < notice.end) continue;
      if (!line[col] || line[col].getBg() !== titleBg) return false;
    }
  }
  return true;
}

// The left of row 0 (cols 0..29) is one painted background, the new-mail
// notice's cells aside: the row0Reversed fact of classifyListScreen and its
// kin. A fake buf without `lines` answers through isUnicolor alone; one
// without isUnicolor shows no title.
export function titleRowReversed(buf) {
  if (!buf || typeof buf.isUnicolor !== 'function') return false;
  return buf.isUnicolor(0, 0, 29) || titleColourBesideNotice(buf, [[0, 29]]);
}

// Row 0 is a title bar (setPageState's MENU / LIST gate): its left (cols
// 0..29) and its right (cols-20..cols-10) each show one painted background,
// or, with the new-mail notice on it, every other cell of both shows the
// title's (col 0's) background, as a three-part title (vs_header, the only
// one with the notice) does.
export function titleBarShown(buf) {
  if (!buf || typeof buf.isUnicolor !== 'function') return false;
  const right = [buf.cols - 20, buf.cols - 10];
  return (buf.isUnicolor(0, 0, 29) && buf.isUnicolor(0, right[0], right[1])) ||
    titleColourBesideNotice(buf, [[0, 29], right]);
}

// The title in the middle of a gem title row (the directory's: 「◆ [文摘]」
// for the digest), or '' when PTT shows 你有新信件 there instead.
export function gemTitleOfRow(row0Text) {
  const mid = String(row0Text || '').replace(/^\s*【[^】]*】/, '').replace(/(?:看板|系列)《[^《》]*》\s*$/, '').trim();
  return mid.indexOf(NEW_MAIL_MARK) >= 0 ? '' : mid;
}

// The list identity key of a gem title row, or null: the prefix, the
// header's 《board》 (看板 or 系列) and the directory's title, so that every
// directory is a list of its own. While new mail hides the title the key is
// the board's alone, which costs one rebuild, as a board's title does.
export function gemListKeyOfRow(row0Text) {
  if (!isGemListTitleRow(row0Text)) return null;
  const board = parseBoardName(row0Text);
  if (!board) return null;
  const title = gemTitleOfRow(row0Text);
  return GEM_LIST_KEY_PREFIX + board + (title ? ' ' + title : '');
}

// The directory title a gem list key names, or '' (a key under 你有新信件).
export function gemTitleOfKey(key) {
  const board = gemBoardOfKey(key);
  return board ? key.slice(GEM_LIST_KEY_PREFIX.length + board.length).trim() : '';
}

export function isGemListKey(key) {
  return typeof key === 'string' && key.startsWith(GEM_LIST_KEY_PREFIX);
}

// The board a gem list key belongs to, or null.
export function gemBoardOfKey(key) {
  return isGemListKey(key) ? key.slice(GEM_LIST_KEY_PREFIX.length).split(' ')[0] || null : null;
}

// Row 2 of an i_read list is one coloured header bar (pttbbs-screen-protocol
// §3): `buf` (a TermBuf) shows it when the row has one background up to
// cols-10. The mailbox's bar ends in mail.c's capacity tag 「(容量:n/m篇) 」
// (「(大小:n篇) 」 without a limit), which real PTT shows on a background of
// its own (green), so under the mail title only the bar before the widest tag
// counts (#196).
const MAIL_CAPACITY_TAG_CELLS = 20;
export function listHeaderReversed(buf) {
  const cols = buf.cols;
  if (buf.isUnicolor(2, 0, cols - 10)) return true;
  return isMailListTitleRow(buf.getRowText(0, 0, cols)) && buf.isUnicolor(2, 0, cols - MAIL_CAPACITY_TAG_CELLS);
}

export function boardNameFromKey(key) {
  if (key == null) return null;
  return key.charAt(0) !== '【' ? key : boardOfRow(key);
}

// PTT board names are case-insensitive; missing names never match. A gem
// key under 你有新信件 names its board's gem area only (gemListKeyOfRow), so
// it is the same list as any directory of that board (#325).
export function sameBoard(a, b) {
  if (!a || !b) return false;
  const x = String(boardOfRow(a) ?? a).toLowerCase();
  const y = String(boardOfRow(b) ?? b).toLowerCase();
  if (x === y) return true;
  if (!isGemListKey(x) || !isGemListKey(y)) return false;
  const board = gemBoardOfKey(x);
  return board === gemBoardOfKey(y) && (x === GEM_LIST_KEY_PREFIX + board || y === GEM_LIST_KEY_PREFIX + board);
}
