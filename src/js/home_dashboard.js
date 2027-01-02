// 首頁儀表板（好讀行為）：主功能表上蓋一層面板，列出我的最愛
// （有新文章的標亮）、最近去過的看板、新信提示。設計與 pttbbs 讀碼依據見
// docs/home-dashboard.md —— 改這支之前先讀它。
//
// 三條規則：
//   1. **不讓使用者盲操作背後的原生主選單**（#191）：好讀開著、面板在主功能表上時，
//      只放行好讀有呈現的入口——`h` 開說明選單（面板留在彈窗底下，help_menu.expect）、
//      `s` 開看板搜尋（term_view 先攔）、app 自己的快捷鍵與瀏覽器組合鍵、面板上的按鈕；
//      其餘按鍵、輸入法／軟鍵盤上字、貼上一律擋下並給「好讀模式目前不支援」錯誤提示
//      （homeKeyAction／takeKey／refuseText）。回原生主選單唯一的方法是好讀開關。
//   2. **認不出 ⇒ 原生**：只在「標題列是主功能表＋畫面上有 (F)avorite 選單項＋游標不在
//      輸入欄」時出現；抓我的最愛或開頁的任何一步落地不符、或 PTT 沒有回應就停手，
//      面板留著並說明（_strand），下一次操作先把 PTT 帶回主功能表（_walkHome）。
//   3. **每個動作都是原生鍵**：抓最愛＝Ctrl+Z f（menu.c#ZA_Select 的「我的最愛」）→ 讀頁
//      →（跳號翻頁）→ 跳回原游標 → q；開看板＝搜尋彈窗同一條 s<板>⏎（submitSearch）；
//      開信箱＝Ctrl+Z m；線上使用者＝Ctrl+Z u。抓最愛只在面板打開、快取過期時做一次；手動更新（按鈕、F5、
//      手機工具列、下拉）一律經 screen_refresh。
//
// 進看板之後的「有新文章」不重抓：文章列表看得到最新一篇的已讀標記就照它改
// （newestArticleUnread），使用者自己開原生我的最愛時照抄那一頁的 ˇ —— 一個 byte 都不送。
// 面板的捲動位置是閱讀紀錄的 home 紀錄（readingPosition／requestViewportRestore）。

import {
  rowHasTitle,
  MAIN_MENU,
  BOARD_LIST,
  MAIL_LIST_KEY,
  USER_LIST_KEY,
  parseBoardName,
  isArticleListTitleRow,
  isMailListTitleRow,
  NEW_MAIL_MARK
} from './screen_titles';
import { isArticleListFooter, isMailListFooter, isSubListFooter } from './screen_captions';
import { parseListEntry } from './agent_parse';
import { listRowMark } from './unread_jump';
import { userListViewOfTexts } from './user_list';
import { parseMenuItemRow } from './menu_items';
import {
  BRD_HEADER_ROWS,
  classifyBoardListScreen,
  isBoardListBlockedRow,
  isBoardListFolderRow,
  isBoardListSeparatorRow,
  parseBoardListName,
  parseBoardListNum
} from './board_list_parse';
import { charCells } from './string_util';
import { i18n } from './i18n';
import { parseVmsgText } from './push_screen';
import {
  beginBoardSearchHold,
  submitSerializedSteps,
  beginInFlight,
  endInFlight,
  isSearchPromptFrame,
  searchGateFacts,
  submitSearch,
  tryOpenSearchModal
} from './article_search';
import { serializedOpHint } from './serialized_op_gate';
import { isAltRemapEvent, isBrowserClipboardEvent, keyEventToBytes } from './term_keyboard';
import { UNSUPPORTED_KEY_HINT, unsupportedPasteHint, unsupportedTextHint } from './unsupported_hint';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { recordFor } from './reading_record';
import { HINT_ERROR } from './status_hint';
import { PAGE } from './page_stack';
import { localPageHolding } from './input_page';
import { OpenOwner, holdsLostOpen } from './open_owner';
import { homeAddress } from './page_address';
import { KEY_LEFT } from './page_route';
import { boardNoteDecision, KEY_ANY } from './board_note_skip';
import { KEY_ABORT } from './screen_dismiss';
import { STACK_NOTICE_MS } from './stack_layer';
import {
  HISTORY_RECENT_LIMIT,
  historyOrder,
  normalizeHistory,
  rememberHistoryEntry,
  removeHistoryEntries,
} from './history_entries';
import {
  RECENT_BOARD_HISTORY_KEY,
  LEGACY_RECENT_BOARD_HISTORY_KEY,
  readRecentBoardHistory,
  writeRecentBoardHistory,
} from './recent_board_history';

export const HOME_FAV_FETCH_FLAG = 'homeFavFetchInFlight';
export const HOME_FAV_CACHE_KEY = 'pttchrome.homeFavorites.v1';
export const HOME_RECENT_KEY = RECENT_BOARD_HISTORY_KEY;
export const LEGACY_HOME_RECENT_KEY = LEGACY_RECENT_BOARD_HISTORY_KEY;
// 最多讀幾頁（一頁 20 個）：抓太多頁＝面板開著要等很久，我的最愛通常一兩頁。
export const FAV_MAX_PAGES = 5;
export const RECENT_LIMIT = HISTORY_RECENT_LIMIT;
// 主功能表落地後等多久才自動抓：登入後的 deep link／斷線回到原處會在同一個 settle
// 出發，讓它們先走；使用者一進主功能表就按鍵的話，計時到了也不會抓（面板已收起）。
export const AUTO_FETCH_DELAY_MS = 600;
// How often a main menu passed during another operation is looked at again, so
// the dashboard shows once that operation stops there.
export const HOME_TRANSIT_RECHECK_MS = 250;
// The longest PTT's main menu is held back for the dashboard's judgement (#187).
// The screen settles about 50 ms after its last data; this only ends a hold
// whose settle never comes.
export const ARRIVAL_HOLD_MS = 1000;

const ZA_FAVORITE = '\x1af';
export const ZA_MAIL = '\x1am';
// The class root, PTT's board groups (menu.c za_cmds 'c' → Class(), #229).
const ZA_CLASS = '\x1ac';
// The online user list (menu.c za_cmds 'u' → t_users, #199).
const ZA_USERS = '\x1au';
// How long a user list PTT showed may take to be presented by easy reading.
const USER_LIST_PRESENT_MS = 1000;
// ZA's bar on the bottom row while it waits for its key (menu.c
// cmd_footer_select's caption).
const ZA_BAR = '快速切換';
function isZaBar(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  return (rowTexts[rowTexts.length - 1] || '').indexOf(ZA_BAR) >= 0;
}
// The class root's page under its stacked lists (PTT's caption for it).
const CLASS_ROOT_PAGE = '分類看板';
// How many of PTT's screens the way back to the main menu answers itself (a
// board's notes, its poll question, a message) before the page route takes over.
const MAX_WAY_HOME_STEPS = 6;
// 中文敘述欄寬（board.c brdlist_coldefs 的「中   文   敘   述」34 欄）。
const DESC_CELLS = 34;
const BOARD_SYMBOLS = '◎Σ☆';
const BOARD_HISTORY_OPTIONS = { caseInsensitive: true };

// ---------------------------------------------------------------------------
// 純判讀（tests/unit/home_dashboard.test.js）
// ---------------------------------------------------------------------------

// 這一幀是不是可以蓋面板的主功能表。facts ＝ searchGateFacts 同形。
// 要有 (F)avorite：面板的主體就是我的最愛，主功能表沒有這一項（權限、改版）就不接管。
export function isHomeScreen(facts) {
  if (!facts || facts.inputField) return false;
  const rowTexts = facts.rowTexts || [];
  if (!rowHasTitle(rowTexts[0] || '', MAIN_MENU)) return false;
  for (let r = 1; r < rowTexts.length - 1; ++r) {
    const item = parseMenuItemRow(rowTexts[r]);
    if (item && item.key === 'F') return true;
  }
  return false;
}

// mail.c#m_read's answer when the mailbox has mail: the mail list, under its
// title and caption (the rest is list easy reading's to judge).
export function isMailListScreen(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  return isMailListTitleRow(rowTexts[0] || '') && isMailListFooter(rowTexts[rowTexts.length - 1] || '');
}

// How long a mail list PTT showed may take to be presented by easy reading.
export const MAIL_LIST_PRESENT_MS = 1000;

// mail.c#m_read on an empty mailbox: vmsg("您沒有來信") on the bottom row.
const NO_MAIL_NOTICE = '您沒有來信';
export function isNoMailNotice(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  return parseVmsgText(rowTexts[rowTexts.length - 1]) === NO_MAIL_NOTICE;
}

// PTT stands at its main menu: no ZA bar reading a key, no notice over it.
function isAtMenu(facts) {
  return isHomeScreen(facts) && !isZaBar(facts) && !isNoMailNotice(facts);
}

function isUserListScreen(facts) {
  return !!userListViewOfTexts((facts && facts.rowTexts) || []);
}

// The lists _openZaList opens.
function isZaListScreen(facts) {
  return isMailListScreen(facts) || isUserListScreen(facts);
}

// The way back to the main menu from the screen PTT shows: { menu } there,
// { keys } the one key that answers it, { route } a page to back out of
// (page_route.js), or null for a screen that takes text.
export function wayHome(facts) {
  if (isAtMenu(facts)) return { menu: true };
  if (isSearchPromptFrame('board', facts || {})) return { keys: KEY_ABORT };
  if (!facts || facts.inputField || isZaBar(facts)) return null;
  if (favPage(facts)) return { keys: 'q' };
  if (isZaListScreen(facts)) return { keys: KEY_LEFT };
  const { action, key } = boardNoteDecision(facts);
  if (action === 'message') return { keys: KEY_ANY };
  return action === 'skip' ? { keys: key } : { route: true };
}

// menu.c#redraw_title：ISNEWMAIL 時標題列中段換成「你有新信件」。
export function hasNewMail(row0Text) {
  return (row0Text || '').indexOf(NEW_MAIL_MARK) >= 0;
}

// 我的最愛的一列 → { num, name, desc, unread } 或 null（分隔線／目錄／禁入／空白列）。
// 版型（board.c#brdlist_renderer）：`%6d%c%s`（編號、隱板標記、未讀「ˇ」或兩格空白）
// → 板名 → 類別 → ◎/Σ/☆ → 中文敘述（34 欄）→ 人氣 → 板主。舊版是 `%7d`，欄位順序相同。
// 未讀看「編號與板名之間有沒有ˇ」，不靠欄位位置（rowToText 把全形收成一個字）。
export function parseFavRow(text) {
  if (!text) return null;
  const num = parseBoardListNum(text);
  if (num == null) return null;
  if (isBoardListSeparatorRow(text) || isBoardListFolderRow(text) || isBoardListBlockedRow(text))
    return null;
  const name = parseBoardListName(text);
  if (!name) return null;
  const at = text.indexOf(name);
  const head = text.slice(0, at);
  const unread = head.indexOf('ˇ') >= 0;
  return { num: num, name: name, desc: parseFavDesc(text.slice(at + name.length)), unread: unread };
}

// 板名之後：類別 → 符號 → 敘述。找不到符號就不猜（回 ''）。
function parseFavDesc(rest) {
  const m = /^\s+\S+\s+(.)/.exec(rest || '');
  if (!m || BOARD_SYMBOLS.indexOf(m[1]) < 0) return '';
  let out = '';
  let cells = 0;
  for (const ch of rest.slice(m[0].length)) {
    const w = charCells(ch);
    if (cells + w > DESC_CELLS) break;
    out += ch;
    cells += w;
  }
  return out.trim();
}

// 一幀我的最愛 → { entries, topNum, lastNum, cursorNum, full, newflag } 或 null。
// 只認 variant 'fav'（board_list_parse 的指紋）；按 y 列出全部看板時是 'all'，不收。
export function favPage(facts) {
  const brd = classifyBoardListScreen(facts);
  if (!brd || brd.variant !== 'fav') return null;
  const rowTexts = facts.rowTexts || [];
  const rows = facts.rows || rowTexts.length;
  const entries = [];
  let lastNum = null;
  let numbered = 0;
  for (let r = BRD_HEADER_ROWS; r <= rows - 2; ++r) {
    if (brd.nums[r] == null) continue;
    numbered++;
    lastNum = brd.nums[r];
    const e = parseFavRow(rowTexts[r]);
    if (e) entries.push(e);
  }
  return {
    entries: entries,
    topNum: brd.topNum,
    lastNum: lastNum,
    cursorNum: brd.cursorNum,
    newflag: brd.newflag,
    // 一頁滿了（body 每一列都有編號）才可能還有下一頁。
    full: numbered >= rows - 1 - BRD_HEADER_ROWS
  };
}

// 各頁依編號合併、去重（同一號以後到的為準）。
export function mergeFavEntries(pages) {
  const byNum = new Map();
  (pages || []).forEach(function(p) {
    (p || []).forEach(function(e) {
      byNum.set(e.num, e);
    });
  });
  return Array.from(byNum.values())
    .sort(function(a, b) {
      return a.num - b.num;
    })
    .map(function(e) {
      return { name: e.name, desc: e.desc, unread: e.unread };
    });
}

// Whether home reads the favorites on its own: only while this page has not
// read them yet (what shows until then is the previous visit's cache). After
// that the favorites change only when the reader refreshes (#359, CONCEPTS.md
// "A page changes only when the reader refreshes"), and a failed read is not
// retried on its own either (a failure means this account's or server's
// screens were not recognised: retrying only sends keys again). Nor is a read
// the reader's own open stopped (#472): the previous contents stay.
export function shouldFetchFavorites(state) {
  const s = state || {};
  return !s.fetching && !s.readStopped && s.failedAt == null && s.fetchedAt == null;
}

// 最近看板：新的放最前、不分大小寫去重、最多 RECENT_LIMIT 個。
export function pushRecentBoard(list, name) {
  if (!name) return list || [];
  const key = name.toLowerCase();
  const rest = (list || []).filter(function(n) {
    return String(n).toLowerCase() !== key;
  });
  return [name].concat(rest).slice(0, RECENT_LIMIT);
}

// 這一幀是哪個看板的文章列表（記最近看板用）。看板列表的標題列也有《板名》（目前看板），
// 所以要連底列一起認。
export function articleListBoard(rowTexts, rows) {
  const t = rowTexts || [];
  const n = rows || t.length;
  const row0 = t[0] || '';
  if (!isArticleListTitleRow(row0) || !isArticleListFooter(t[n - 1] || '')) return null;
  return parseBoardName(row0);
}

// 看板的「有新文章」（board.c#check_newpost）＝ brc_unread_time(lastposttime) ——
// lastposttime 是 .DIR 最後一筆（最新一篇、不含置底）的建立時間（cache.c#setbtotal）。
// 所以「這個板還有沒有新文章」只看最新那一篇，與讀過其他哪幾篇無關。
//
// 這一幀文章列表 → true（最新一篇未讀）| false（已讀）| null（這幀看不出來）。
// 認得出「最新一篇」的前提：它下面接著置底文（★）或空白列（板尾那頁）；最新一篇剛好
// 在條目區最後一列時分不出後面還有沒有 ⇒ null。搜尋結果／文摘（獨立編號空間）⇒ null。
// 已讀標記（bbs.c#readdoent cell 8）：'+'、'M' ＝ brc_unread == 1（未讀）；' '、'm'、'~'、
// '='、's'、'*' ＝ 0 或 2（check_newpost 傳 modified 0，有新推文不算）⇒ 已讀；'S'、'#'
// 分不出 1 或 2、'!'、'D' 蓋掉了未讀資訊、刪除文 ⇒ null。
const BOARD_UNREAD_MARKS = '+M';
const BOARD_READ_MARKS = ' m~=s*';
export function newestArticleUnread(rowTexts, rows) {
  const t = rowTexts || [];
  const n = rows || t.length;
  if (isSubListFooter(t[n - 1] || '')) return null;
  let tail = false;
  for (let r = n - 2; r >= 3; --r) {
    const text = t[r] || '';
    if (!text.trim()) {
      tail = true;
      continue;
    }
    const e = parseListEntry(text);
    if (!e) return null;
    if (e.pinned) {
      tail = true;
      continue;
    }
    if (e.num == null || !tail || e.deleted) return null;
    const mark = listRowMark(text);
    if (mark == null) return null;
    if (BOARD_UNREAD_MARKS.indexOf(mark) >= 0) return true;
    if (BOARD_READ_MARKS.indexOf(mark) >= 0) return false;
    return null;
  }
  return null;
}

// 我的最愛清單裡某個板的未讀改成 unread（不分大小寫）。沒有這個板、或本來就一樣 ⇒
// 回原陣列（呼叫端用 === 判斷有沒有變）。
export function withBoardUnread(boards, name, unread) {
  if (!Array.isArray(boards) || !name) return boards;
  const key = String(name).toLowerCase();
  let changed = false;
  const next = boards.map(function(b) {
    if (String(b.name).toLowerCase() !== key || !!b.unread === !!unread) return b;
    changed = true;
    return Object.assign({}, b, { unread: !!unread });
  });
  return changed ? next : boards;
}

// 使用者自己開著原生的我的最愛：那一頁的 ˇ 就是 PTT 剛算的（check_newpost 在載入清單、
// 從看板退回時都會重算）⇒ 照抄進快取。只改清單裡已有的板，不增不減（只看到一頁）。
export function withFavPageUnread(boards, entries) {
  let out = boards;
  (entries || []).forEach(function(e) {
    out = withBoardUnread(out, e.name, e.unread);
  });
  return out;
}

// ---------------------------------------------------------------------------
// 閱讀紀錄：面板的捲動位置（reading_record 的 home 紀錄，docs/reading-record.md）
// ---------------------------------------------------------------------------
//
// 首頁紀錄：{ kind:'home', key, offset, scrollTop }。key ＝ 視窗頂端那張卡片
// （'board:<板>'／'recent:<板>'），offset ＝ 它的上緣離面板上緣幾 px。只存身分＋列錨：
// 清單更新後順序、張數會變，視窗寬度不同時一列放幾張也不同，像素對不上。
// A row of another tab of the main view (main_view.js) is held the same way, as 'row:<id>'.
const ANCHOR_ATTRS = { board: 'data-home-board', recent: 'data-home-recent', row: 'data-main-view-row' };
const ANCHOR_SELECTOR = Object.values(ANCHOR_ATTRS).map(attr => '[' + attr + ']').join(', ');

function anchorKeyOf(el) {
  const kind = Object.keys(ANCHOR_ATTRS).find(kind => el.hasAttribute(ANCHOR_ATTRS[kind]));
  return kind + ':' + el.getAttribute(ANCHOR_ATTRS[kind]);
}

function anchorSelector(key) {
  const i = key.indexOf(':');
  const attr = ANCHOR_ATTRS[key.slice(0, i)];
  const v = key.slice(i + 1);
  const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&');
  return '[' + attr + '="' + esc + '"]';
}

export function homeAnchorOf(container) {
  if (!container || !container.getBoundingClientRect) return null;
  const top = container.getBoundingClientRect().top;
  const record = { kind: 'home', key: null, offset: 0, scrollTop: container.scrollTop };
  if (!container.scrollTop) return record;
  const items = container.querySelectorAll(ANCHOR_SELECTOR);
  for (let i = 0; i < items.length; ++i) {
    const r = items[i].getBoundingClientRect();
    if (r.bottom > top + 1) {
      record.key = anchorKeyOf(items[i]);
      record.offset = r.top - top;
      return record;
    }
  }
  return record;
}

// 認不出（那張卡片不在了）⇒ 不動，回 false。key 為 null ＝ 量的時候還在卡片之上
// （標題列附近）⇒ 回原 scrollTop。
export function applyHomeAnchor(container, record) {
  if (!container || !record) return false;
  if (record.key == null) {
    container.scrollTop = record.scrollTop || 0;
    return true;
  }
  const el = container.querySelector(anchorSelector(record.key));
  if (!el) return false;
  const delta =
    el.getBoundingClientRect().top - container.getBoundingClientRect().top - (record.offset || 0);
  container.scrollTop += delta;
  return true;
}

// What a key typed at home does (#191). Easy reading presents the dashboard,
// the board search sheet and the help menu; the reader never drives PTT's
// hidden main menu blind. The table follows the commands PTT lists on the main
// menu's help screen (pttbbs menu.c menu_nav_cmds, menu_board_shortcut_cmds and
// psb.c bbs_global_cmds), aliases included:
//   說明 h H ?            presented: the help menu sheet
//   選擇看板 s S          presented: the board search sheet
//   進入看板 r R, 未讀文章 Ctrl-Y Ctrl-N, the menu cursor keys (arrows, Enter,
//   e E q Q, Home, End, PgUp, PgDn, item letters), Ctrl-Z, Ctrl-U, Ctrl-R
//                         not presented: refused
// Return values:
//   'help'   the key goes to PTT and the help menu sheet opens over the held
//            dashboard;
//   'search' the board search sheet opens and the key is swallowed (lower-case
//            `s` is normally taken earlier, in term_view.onKeyDown);
//   'refuse' every other key PTT would receive (menu cursor letters, arrows,
//            Enter, digits, Ctrl and Alt-remapped keys);
//   null     not a command: the browser's clipboard keys, Meta and Alt
//            shortcuts, and keys that send PTT nothing (F-keys, modifiers).
// The app's own F-key shortcuts and the refresh key are taken before this
// table. Same shape as easy_reading.articleLeftoverKey.
const HOME_HELP_KEYS = new Set(['h', 'H', '?']);
const HOME_SEARCH_KEYS = new Set(['s', 'S']);
export function homeKeyAction(e) {
  if (!e || !e.key) return null;
  if (isBrowserClipboardEvent(e) || e.metaKey) return null;
  if (isAltRemapEvent(e)) return 'refuse';
  if (e.altKey) return null;
  if (keyEventToBytes(e) == null) return null;
  if (!e.ctrlKey && HOME_HELP_KEYS.has(e.key)) return 'help';
  if (!e.ctrlKey && HOME_SEARCH_KEYS.has(e.key)) return 'search';
  return 'refuse';
}

function readJson(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function writeJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    // 無痕視窗／被擋：這一頁的記憶體裡還有，下次開站重抓。
  }
}

function enabled() {
  return easyReadingOn(readValuesWithDefault());
}

// ---------------------------------------------------------------------------
// 控制器
// ---------------------------------------------------------------------------

export function HomeDashboard(core) {
  this._core = core;
  this._listeners = new Set();
  this._recentVisitBoard = null;
  this._autoTimer = null;
  this._transitTimer = null;
  // The arrival hold (#187): while true, term_view draws none of PTT's frames
  // (its held branch) and the page before the main menu stays on screen.
  this.holding = false;
  this._holdTimer = null;
  // The favorites read driving PTT, or null: { stopped, next }. An open stops
  // it (#472): `next` ({ go, fail }) runs once PTT is back at the main menu, or
  // could not be brought back to it.
  this._read = null;
  // PTT went silent, or gave a screen no step knew, while an open or an update
  // from the dashboard drove it (_strand): where it stands is not known, and its
  // answer can still be on its way. The dashboard stays the reader's page until
  // the next open or update has found PTT (_walkHome). `_strandedConn`: the
  // connection it happened on.
  this._stranded = false;
  this._strandedConn = null;
  // Where the reader was when the dashboard last gave way to another page.
  this._leftAt = null;
  // 開信箱 or 線上使用者 waiting for PTT under the dashboard (_openZaList), or
  // null: { open, hold, next }, its OpenOwner, the hold on PTT's frames and the
  // tap to run once a cancelled open has PTT back.
  this._waiting = null;
  // 閱讀紀錄交回的待還原錨（面板下一次畫出來時套用，見 applyPendingViewport）。
  this._pendingViewport = null;
  const fav = readJson(HOME_FAV_CACHE_KEY);
  const recentHistory = readRecentBoardHistory();
  this._state = {
    visible: false,
    fetching: false,
    boards: fav && Array.isArray(fav.boards) ? fav.boards : null,
    fetchedAt: null,
    // An open stopped the read (#472): none starts on its own after it.
    readStopped: false,
    // 上次成功抓到的時間（顯示「幾分鐘前更新」用；跨重整保留，但不算新鮮——
    // 已讀標記只對當下這次登入有意義，所以 fetchedAt 只記這一頁）。
    savedAt: fav && fav.at ? fav.at : null,
    failedAt: null,
    recentHistory,
    recents: historyOrder(recentHistory, BOARD_HISTORY_OPTIONS),
    newMail: false
  };
  const self = this;
  if (core.buf && core.buf.addEventListener) {
    // 'change' comes before the view draws the frame (term_buf.notify).
    core.buf.addEventListener('change', function() {
      self._onFrame();
    });
    core.buf.addEventListener('screenSettled', function() {
      self._onSettled();
    });
  }
}

HomeDashboard.prototype = {
  get state() {
    return this._state;
  },

  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this._state);
    const set = this._listeners;
    return function() {
      set.delete(fn);
    };
  },

  _set: function(patch) {
    const next = Object.assign({}, this._state, patch);
    const keys = Object.keys(patch);
    if (keys.every((k) => next[k] === this._state[k])) return;
    this._state = next;
    this._listeners.forEach(function(fn) {
      fn(next);
    });
  },

  _hint: function(msg, ms, level) {
    const view = this._core.view;
    if (view && view.flashListHint) view.flashListHint(msg, ms || 3000, level);
  },

  _facts: function() {
    return searchGateFacts(this._core);
  },

  // 線路上有沒有別人的事（AID 跳文、搜尋、deep link／斷線回到原處還在排程…）。
  _wireBusy: function() {
    const core = this._core;
    if (core.commandQueue && !core.commandQueue.idle) return true;
    // A return's countdown shows home, but the wire stays the recovery's.
    const rr = core.reconnectResume;
    if (rr && rr.hasPending && rr.hasPending()) return true;
    return this._inTransit();
  },

  // Another operation drives the screen: an AID run, search backtracking, a
  // route back to a list (list_route.js) or a resume escapes to the main menu and goes on from there, so the menu is a
  // screen it passes, not the home the reader came back to.
  _inTransit: function() {
    const core = this._core;
    if (serializedOpHint(core) || core.listRoute?.active) return true;
    const dl = core.deepLinkController;
    if (dl && dl.hasPending && dl.hasPending()) return true;
    const rr = core.reconnectResume;
    if (rr && rr.inTransit && rr.inTransit()) return true;
    return false;
  },

  // The recovery holds the page while it drives PTT (#188): a dashboard on
  // screen is that page until the recovery releases it (recheck).
  _recoveryHeld: function() {
    const core = this._core;
    const rr = core.reconnectResume;
    return !!(rr && rr.holding);
  },

  // A board search's hold ended (#190): look at the screen it left.
  recheck: function() {
    this._onSettled();
  },

  // A frame arrived, before the screen settles. PTT's main menu is held back
  // from its first frame until the settle's judgement (#187): home ⇒ the
  // dashboard shows and the hold ends together, so the main menu is first
  // drawn under the dashboard; anything else ⇒ the frame is drawn as before.
  // Only the title row is read here; the settle reads the rest.
  //
  // After a reconnect the page before the main menu is a login screen, not the
  // reader's (#188): home is judged on each held frame instead, and covers the
  // menu from the first frame that shows it whole.
  _onFrame: function() {
    if (this._state.visible) return;
    const reconnect = this._reconnectMenu();
    if (this.holding && !reconnect) return;
    const buf = this._core.buf;
    if (!buf || typeof buf.getRowText !== 'function') return;
    if (!rowHasTitle(buf.getRowText(0, 0, buf.cols), MAIN_MENU) || !enabled()) return;
    if (!this.holding) {
      this.holding = true;
      this._holdTimer = setTimeout(() => {
        this._holdTimer = null;
        this._releaseHold();
      }, ARRIVAL_HOLD_MS);
    }
    if (!reconnect) return;
    this._judge();
    if (this._state.visible) this._releaseHold();
  },

  _reconnectMenu: function() {
    const core = this._core;
    const rr = core.reconnectResume;
    return !!(rr && rr.awaitsReconnectMenu && rr.awaitsReconnectMenu());
  },

  _releaseHold: function() {
    clearTimeout(this._holdTimer);
    this._holdTimer = null;
    if (!this.holding) return;
    this.holding = false;
    // The frame held back is drawn now, even when PTT sends nothing more.
    const view = this._core.view;
    if (view && view.navigationEnded) view.navigationEnded();
  },

  // Every judgement ends the arrival hold, after the dashboard has shown or
  // hidden (it renders synchronously), so no main-menu frame is drawn uncovered.
  _onSettled: function() {
    try {
      this._judge();
    } finally {
      this._releaseHold();
    }
  },

  _judge: function() {
    const buf = this._core.buf;
    if (!buf || typeof buf.getRowText !== 'function') return;
    // 先只讀頭尾兩列：每次 settle 都會跑，不在主功能表時不必讀滿整頁。
    const rows = buf.rows;
    const row0 = buf.getRowText(0, 0, buf.cols);
    const ends = [];
    ends[0] = row0;
    ends[rows - 1] = buf.getRowText(rows - 1, 0, buf.cols);
    const board = articleListBoard(ends, rows);
    // A board whose open the reader left by Back (#452): PTT passes its
    // article list on the way back, which is no visit to it.
    // Nor is one PTT shows late, of an open the reader was told has failed (#494).
    if (board && !this._core.articleGestures?.leavesOpen?.() && !holdsLostOpen(this._core)) {
      // A redraw or background fill belongs to the current visit, even if its
      // history entry was deleted meanwhile. Reading an article keeps it too.
      const key = board.toLowerCase();
      if (this._recentVisitBoard !== key) {
        this._recentVisitBoard = key;
        this._noteRecent(board);
      }
      this._noteBoardUnread(board);
    }
    // 抓最愛的途中畫面會離開主功能表：面板留著顯示「更新中」，判定交給那條序列。
    // So is PTT's way back from a list whose open the reader cancelled (#474).
    if (this._read || this._cancelling()) return;
    // What PTT shows of an open or update that failed is no page of the
    // reader's: the dashboard stays, and nothing there is taken over. Once
    // another operation drives PTT, easy reading is off, or PTT is connected
    // anew, PTT is where the reader sees it.
    if (this._stranded && !rowHasTitle(row0, MAIN_MENU)) {
      if (this.holdsLostOpen() && !this._inTransit()) return;
      this._unstrand();
    }
    if (this._state.boards && rowHasTitle(row0, BOARD_LIST)) this._noteFavPage();
    // A page the app holds itself lies over PTT's screens (#546): PTT back at its main
    // menu on its own is not the reader back home.
    if (localPageHolding(this._core)) return;
    // So does a page the page stack keeps while PTT is not on it (#587). The stack asks
    // again (recheck) once the reader has left it: what the dashboard does as it shows,
    // its favorites read included, waits until then.
    if (this._core.navigationStack?.keepsPageOverMain) {
      this._clearAutoTimer();
      this._hide();
      return;
    }
    // A board search holds the page under its sheet (#190): the dashboard
    // keeps covering the main menu until the hold ends (recheck).
    if (this._core.boardSearchHold && this._core.boardSearchHold.holding) return;
    const facts = rowHasTitle(row0, MAIN_MENU) ? this._facts() : null;
    const mainMenu = !!facts && isHomeScreen(facts);
    const listFacts = rowHasTitle(row0, BOARD_LIST) ? this._facts() : null;
    const boardList = !!listFacts && !listFacts.inputField && !!classifyBoardListScreen(listFacts);
    const navigating = (mainMenu || boardList) && this._inTransit();
    // Only a verified departure ends the visit. Prompts, unknown frames and
    // menus passed by an automatic operation do not count as leaving the board.
    if ((mainMenu || boardList) && !navigating) this._recentVisitBoard = null;
    const home = enabled() && mainMenu;
    clearTimeout(this._transitTimer);
    this._transitTimer = null;
    const transit = home && navigating;
    // Help asked from home: the dashboard is the page under the help menu sheet
    // for the whole visit, and stays up until the hold ends (#191). A recovery
    // leaving from home after its countdown keeps it up the same way (#188).
    // A route the app drives from home passes the board's own screens (its
    // notes, its poll question, its list before the list can be drawn). The
    // view keeps the main menu it drew on the grid instead of drawing those
    // frames, so hiding the dashboard would uncover that stale menu: the
    // dashboard stays until a page is drawn over it. A route to an article
    // goes on from the board's list, which can be drawn by then: it is no page
    // the reader asked for, so the dashboard stays over it until the article
    // is there (#464): at the settle, when easy reading has drawn it, not at
    // its first bytes, which the timer below can find.
    const aid = this._core.aidNavigation;
    const routeHeld = this._state.visible && !home && !!aid?.active &&
      (!!this._core.view?.showsHeldGrid?.() || (!!aid.endsInArticle?.() && buf.settledPageState !== 3));
    const held = this._state.visible && ((!home && this._helpHeld()) || this._recoveryHeld() || routeHeld);
    if (!home || transit) {
      this._clearAutoTimer();
      // An operation passing the main menu does not bring the dashboard up,
      // and one that starts from a dashboard on screen does not take it away:
      // the menu drawn under it would show (#464).
      if (!held && !transit) this._hide();
      if (transit || held) this._transitTimer = setTimeout(() => this._onSettled(), HOME_TRANSIT_RECHECK_MS);
      return;
    }
    this._set({ visible: true, newMail: hasNewMail(facts.rowTexts[0]) });
    this._scheduleAutoFetch();
  },

  _hide: function() {
    if (this._state.visible) this._leftAt = this.readingPosition();
    this._set({ visible: false });
  },

  // An open or update of the dashboard ended with PTT silent or on a screen no
  // step knew (#494). The dashboard is the reader's page, shown again where it
  // was when that open had put it away; the caller's notice says what failed.
  _strand: function() {
    if (!enabled()) return;
    this._stranded = true;
    this._strandedConn = this._core.conn;
    if (!this._state.visible) {
      if (this._leftAt) this.requestViewportRestore(this._leftAt);
      this._set({ visible: true });
    }
    // The toolbar is the dashboard's, not that of the screen PTT stands on.
    this._core.refreshScreenContext?.();
  },

  _unstrand: function() {
    if (!this._stranded) return;
    this._stranded = false;
    // PTT's frames were kept off the screen meanwhile (board_note_skip.js#coversPtt).
    this._core.view?.navigationEnded?.();
  },

  // Whether the dashboard is held after such a failure, over whatever PTT shows
  // (open_owner.js#holdsLostOpen).
  holdsLostOpen: function() {
    return this._stranded && this._state.visible && enabled() && this._core.conn === this._strandedConn;
  },

  // Held like that with nothing under way: what the reader asks for next brings
  // PTT back to the main menu first.
  restsHeld: function() {
    return !this._read && this.holdsLostOpen();
  },

  _helpHeld: function() {
    const hm = this._core.helpMenu;
    return !!(hm && hm.holding);
  },

  // Whether keys and text at home are the dashboard's to judge: it is on
  // screen over the main menu in easy reading, and no help menu is up.
  ownsInput: function() {
    const hm = this._core.helpMenu;
    if (hm && (hm.phase !== 'idle' || hm.holding)) return false;
    return this._state.visible && enabled();
  },

  // term_view.onKeyDown asks about each key no earlier handler took. True ＝
  // refused: the caller prevents it and PTT receives nothing.
  takeKey: function(e) {
    if (!this.ownsInput()) return false;
    const action = homeKeyAction(e);
    if (!action) return false;
    if (action === 'help' && !this._read && !this._stranded) return this._askHelp(e.key);
    // The sheet opens once PTT is back: its wait for PTT's help
    // (help_menu.js#expect) is for the help key's own answer, not the way home.
    if (action === 'help' && this.restsHeld()) {
      this._clearAutoTimer();
      this._walkHome(() => this.ownsInput() && this._askHelp(e.key),
        () => this._hint(i18n('stack_pttNotFollowing'), STACK_NOTICE_MS, HINT_ERROR));
      return true;
    }
    // Either search key opens the same sheet; it sends PTT's own key itself.
    if (action === 'search' && !this._read && tryOpenSearchModal(this._core, 's', null)) return true;
    this._refuse(UNSUPPORTED_KEY_HINT);
    return true;
  },

  // The help key at PTT's main menu. Returns whether it was sent here.
  _askHelp: function(key) {
    // The key is on the wire: Ctrl+Z f must not race it.
    this._clearAutoTimer();
    const hm = this._core.helpMenu;
    hm?.expect?.(this);
    // The help sheet opens at this keypress (#222) and is a modal before the
    // key's own keypress, which it would keep from PTT: send the key now.
    if (!hm || hm.phase !== 'loading') return false;
    this._core.view?._send?.(key);
    return true;
  },

  // A key the help menu sheet offers (help_menu.js, #222): whether home
  // refuses it when typed. Home keeps help and board search (homeKeyAction).
  wouldRefuse: function(k) {
    const action = homeKeyAction({ key: k.key, ctrlKey: !!k.ctrlKey, altKey: false, metaKey: false, shiftKey: false });
    return action !== 'help' && action !== 'search';
  },

  // Text that is not one typed key (an input method, a paste): true when it
  // must not reach PTT. A single typed character comes as its key instead
  // (term_view.onTextInput).
  refuseText: function(text, what) {
    if (!this.ownsInput()) return false;
    const tab = this._core.mainView?.shownTab;
    const page = tab && tab.id !== 'home' ? i18n(tab.title) : '首頁';
    this._refuse(what === 'paste' ? unsupportedPasteHint(page) : unsupportedTextHint(page));
    return true;
  },

  _refuse: function(msg) {
    this._hint(msg, 4000, HINT_ERROR);
  },

  // The easy-reading switch changed: judge the screen now, since no settle comes
  // while the reader sits on the main menu. The switch is the one way to PTT's
  // own main menu (#191).
  evaluateNow: function() {
    this._onSettled();
  },

  // 指令面板的「最近去過／我的最愛」（command_palette.quickBoardItems）：只讀現成資料。
  quickBoards: function() {
    return {
      recent: this._state.recents.slice(),
      favorites: (this._state.boards || []).map(function(b) {
        return { name: b.name, desc: b.desc };
      })
    };
  },

  // Feature data changes immediately, independently of saving preferences.
  updateRecentHistory: function(change) {
    if (typeof change !== 'function') return false;
    const current = this._state.recentHistory;
    const next = normalizeHistory(change(current), BOARD_HISTORY_OPTIONS);
    if (JSON.stringify(next) === JSON.stringify(current)) return false;
    const recentHistory = writeRecentBoardHistory(next);
    this._set({
      recentHistory,
      recents: historyOrder(recentHistory, BOARD_HISTORY_OPTIONS),
    });
    return true;
  },

  removeRecentBoards: function(names) {
    if (!Array.isArray(names) || !names.length) return false;
    return this.updateRecentHistory(history => removeHistoryEntries(history, names, BOARD_HISTORY_OPTIONS));
  },

  _noteRecent: function(name) {
    this.updateRecentHistory(history => rememberHistoryEntry(history, name, BOARD_HISTORY_OPTIONS));
  },

  // 進了看板：看得到最新一篇的已讀標記就更新那個板的「有新文章」（newestArticleUnread）。
  // 只在它是我的最愛時才讀滿整頁——每次 settle 都會跑。
  _noteBoardUnread: function(name) {
    const boards = this._state.boards;
    if (!boards || !boards.length) return;
    const key = name.toLowerCase();
    if (!boards.some((b) => String(b.name).toLowerCase() === key)) return;
    const facts = this._facts();
    if (!facts) return;
    const unread = newestArticleUnread(facts.rowTexts, facts.rows);
    if (unread != null) this._setBoards(withBoardUnread(boards, name, unread));
  },

  // 使用者自己開著原生的我的最愛（不是我們在抓）：照抄這一頁的 ˇ。
  _noteFavPage: function() {
    const p = favPage(this._facts());
    if (p) this._setBoards(withFavPageUnread(this._state.boards, p.entries));
  },

  // The favorites' saved order changed (the board list's reorder, #221): the
  // cached order is stale, so home fetches the favorites again the next time
  // it shows (shouldFetchFavorites).
  favoritesChanged: function() {
    this._set({ fetchedAt: null, failedAt: null, readStopped: false });
  },

  _setBoards: function(boards) {
    if (boards === this._state.boards) return;
    // 「幾點更新」仍是上次整份抓的時間：這裡只改了個別板的未讀。
    writeJson(HOME_FAV_CACHE_KEY, { at: this._state.savedAt, boards: boards });
    this._set({ boards: boards });
  },

  // ---- 閱讀紀錄（reading_record 的 home 紀錄）----

  // 面板畫著時，視窗頂端是哪張卡片；沒畫 ⇒ null（主功能表收起時不是首頁紀錄）。
  readingPosition: function() {
    if (!this._state.visible) return null;
    return homeAnchorOf(this.rootElement());
  },

  // The dashboard view registers the root it rendered. Other copies, such as a
  // stacked-page layer, may carry the same id, so nothing looks it up by id.
  attachRoot: function(el) {
    this._root = el || null;
    // The dashboard is visible again: a revealed copy may hand off to it (#31).
    if (this._root) this._core.articleGestures?.pagePresented(PAGE.HOME);
  },

  // Only the copy that is registered may clear the registration, so another
  // copy unmounting leaves the shown dashboard registered.
  detachRoot: function(el) {
    if (this._root === el) this._root = null;
  },

  rootElement: function() {
    return this._root && this._root.isConnected ? this._root : null;
  },

  // 閱讀紀錄交回來的錨：面板下一次畫出來（或這次更新完重畫）時套用。
  requestViewportRestore: function(record) {
    this._pendingViewport = record ? Object.assign({}, record) : null;
    this._diag('saved', record);
  },

  // 外殼每次畫完呼叫（useLayoutEffect）：有待還原錨就套用，一次性。
  applyPendingViewport: function(container) {
    const r = this._pendingViewport;
    if (!r || !container || !this._state.visible || this._state.fetching) return false;
    this._pendingViewport = null;
    const ok = applyHomeAnchor(container, r);
    this._diag(ok ? 'applied' : 'dropped', { key: r.key });
    return ok;
  },

  _diag: function(event, info) {
    const rec = this._core.debugRecorder;
    if (rec && rec.log) rec.log('homeDashboard.viewportRestore', Object.assign({ event: event }, info));
  },

  _clearAutoTimer: function() {
    clearTimeout(this._autoTimer);
    this._autoTimer = null;
  },

  _scheduleAutoFetch: function() {
    if (this._autoTimer || !shouldFetchFavorites(this._state)) return;
    const self = this;
    this._autoTimer = setTimeout(function() {
      self._autoTimer = null;
      if (!self._state.visible || self._wireBusy()) return;
      // A sheet over home (the board search) or a help visit owns the wire.
      if (self._core.modalShown || self._helpHeld()) return;
      if (!isHomeScreen(self._facts())) return;
      if (!shouldFetchFavorites(self._state)) return;
      self.fetchFavorites();
      if (self._read) self._read.unasked = true;
    }, AUTO_FETCH_DELAY_MS);
  },

  // 面板的「更新」鈕：與 F5／手機工具列／下拉同一個入口（screen_refresh 的 'home'
  // target：同一道冷卻、同一套忙碌提示），最後落到 fetchFavorites。
  refresh: function(source) {
    if (this._keepTap(() => this.refresh(source))) return true;
    const sr = this._core.screenRefresh;
    if (sr && typeof sr.refresh === 'function') return sr.refresh(source || 'button');
    return this.fetchFavorites();
  },

  // An open from the dashboard starts (#472). Another operation driving PTT (a
  // recovery under home, an earlier open) refuses it with its message, and
  // nothing starts over home. The favorites read does not: it stops here, so
  // the dashboard shows its previous contents, without 「更新中」, before the
  // open copies it for the page stack. `_fromMenu` then runs the open.
  _startOpen: function() {
    const read = this._read;
    if (read && !read.stopped) {
      read.stopped = true;
      this._set({ fetching: false, readStopped: true });
      return true;
    }
    const busy = read ? i18n('searchModal_busy') : serializedOpHint(this._core);
    if (busy) this._hint(busy);
    return !busy;
  },

  // Run `go`, whose first key is meant for PTT's main menu: at once, or once the
  // read just stopped has brought PTT back there. `fail` runs instead when PTT
  // could not be brought back.
  _fromMenu: function(go, fail) {
    if (this._read) {
      this._read.next = { go, fail };
      return true;
    }
    return this._stranded ? this._walkHome(go, fail) : go();
  },

  // The board search sheet's first key is meant for the main menu too: `go`
  // once PTT is back there, `fail` when it could not be brought back.
  comeHome: function(go, fail) {
    return this._walkHome(go, fail);
  },

  // The favorites read, or its way back to the main menu, drives PTT through
  // 原生我的最愛, or PTT may still stand there: a board list no page shows.
  passesFavorites: function() {
    return !!this._read || this._stranded;
  },

  // A read an open stopped is on its way back to the main menu.
  leavesFavorites: function() {
    return !!this._read?.stopped;
  },

  // The favorites read under way is the dashboard's own, not a refresh.
  readsUnasked: function() {
    return !!this._read?.unasked;
  },

  // Where PTT stands is not known after an open or a read that failed: ask for
  // a repaint, which PTT answers after everything sent before it, and leave the
  // screen it shows, each key checked against that screen (wayHome): 原生我的最愛,
  // a list, a board's notes or poll question, the board-name prompt. From any
  // other page the page route backs out (page_route.js).
  _walkHome: function(go, fail) {
    const core = this._core;
    const read = this._read = { stopped: true, next: { go, fail } };
    const end = ok => {
      endInFlight(core, HOME_FAV_FETCH_FLAG);
      if (this._read !== read) return;
      this._read = null;
      if (ok) {
        this._unstrand();
        return void go();
      }
      this._strand();
      this._onSettled();
      fail();
    };
    const lost = () => end(false);
    const step = (keys, kind) => ({
      keys,
      kind,
      fullRepaint: keys !== '\f',
      expect: (snap, facts) => wayHome(facts),
      onDone: way => {
        if (way.menu) return end(true);
        beginInFlight(core, HOME_FAV_FETCH_FLAG);
        if (way.keys && steps.length <= MAX_WAY_HOME_STEPS) steps.push(step(way.keys, 'home-fav-leave'));
        else if (!core.pageRoute.bring(homeAddress(), ({ arrived }) => end(arrived))) lost();
      },
      onFail: lost,
      onFlushed: lost
    });
    const steps = [step('\f', 'home-fav-where')];
    if (submitSerializedSteps(core, steps, { kind: 'home-favorites', flag: HOME_FAV_FETCH_FLAG })) return true;
    this._read = null;
    fail();
    return false;
  },

  // A page opened from the dashboard: `capture(gestures, open)` keeps the
  // dashboard alive under it (#31) and slides its loading page in at the tap. A Back
  // while it loads leaves the open (#452, #474, open_owner.js), an OpenOwner of
  // `kind`. `run(open)` sends the open's keys from PTT's main menu; when PTT
  // could not be brought back there, the page goes with the notice `later`, and
  // when PTT goes silent on the open, with `lost`. A
  // loading page hides PTT's delay: it is for the steps readers make often and
  // whose result they can expect (a board, 分組討論區; _openZaList is for the
  // others).
  _openPage: function(kind, capture, run, { later, lost }) {
    if (!this._startOpen()) return false;
    const gestures = this._core.articleGestures;
    const open = new OpenOwner(kind, {
      fromHome: true,
      onResumeLeft: () => this.resumeLeft(),
      onLost: () => this.openFailed(open, lost)
    });
    if (gestures) capture(gestures, open);
    return this._fromMenu(() => {
      // The reader left while the read was brought back: PTT is on the main
      // menu, and no key of the open goes out.
      if (open.settle('left')) return false;
      gestures?.entry?.restartBound?.();
      return run(open);
    }, () => this.openFailed(open, later));
  },

  // The open failed, and nothing is known of PTT's screen: its page slides
  // back out over the dashboard, which is held and shows `notice` (_strand).
  // Left by a Back, the revealed dashboard says PTT did not follow instead.
  // `open`: null for a board search given up before it had a board.
  openFailed: function(open, notice) {
    if (open?.abandoned) return void open.settle('failed');
    this._core.articleGestures?.dropPendingLayer();
    this._strand();
    if (notice) this._hint(notice, 0, HINT_ERROR);
  },

  // 點卡片：與搜尋彈窗的「前往看板」同一條（s<板>⏎、閱讀紀錄 board-search）。
  // Left by a Back (#452): the entry's keys go out at once, so PTT is brought
  // back from the board it opens, or the open fails; a typed name not sent yet
  // is cancelled on PTT's prompt (submitSearch), and PTT is on the main menu
  // again. `typed`: the name comes from the search sheet, whose own prompt was
  // lost, so PTT completes it at its prompt.
  openBoard: function(name, { typed = false } = {}) {
    const core = this._core;
    if (!name) return false;
    if (this._keepTap(() => this.openBoard(name, { typed }))) return true;
    const lost = this.boardFailedNotice(name);
    return this._openPage(PAGE.ARTICLE_LIST, (gestures, open) => gestures.captureHomeLayer(name, open), open => {
      const sent = submitSearch(core, 'board', name, {
        knownBoard: !typed,
        open,
        onFail: () => this.openFailed(open, lost)
      });
      if (!sent) {
        core.articleGestures?.dropPendingLayer();
        this._hint(serializedOpHint(core) || i18n('searchModal_busy'));
      }
      return sent;
    }, { later: i18n('home_openBoardLater').replace('{0}', name), lost });
  },

  boardFailedNotice: function(name) {
    return i18n('home_openBoardFailed').replace('{0}', name);
  },

  // An open the reader left has PTT on its main menu (#452, open_owner.js
  // `resumeLeft`), and the dashboard over it
  // is the page revealed, presented for that page to hand over to.
  resumeLeft: function() {
    this._onSettled();
    if (this.rootElement()) this._core.articleGestures?.pagePresented(PAGE.HOME);
  },

  // 開信箱（#196，有沒有新信都在）：Ctrl+Z m（ZA 的信箱，PERM_READMAIL）。落地＝PTT
  // 畫出郵件列表，列表好讀接手信箱。An empty mailbox answers vmsg("您沒有來信")
  // over the main menu (mail.c#m_read): a space clears it, and the dashboard,
  // which stays, says so. Any other screen fails the step at once.
  openMail: function() {
    return this._openZaList(() => this.openMail(), {
      kind: 'home-mail',
      keys: ZA_MAIL,
      expect: facts => isNoMailNotice(facts) ? { empty: true } : isMailListScreen(facts),
      name: MAIL_LIST_KEY,
      shown: ls => ls.isMailList?.(),
      presentMs: MAIL_LIST_PRESENT_MS,
      notice: i18n('home_openMailFailed')
    });
  },

  // The online user list (#199): Ctrl+Z u (menu.c za_cmds 'u' → talk.c
  // t_users, PERM_LOGINOK). A guest has no PERM_LOGINOK: ZA reads the key and
  // PTT redraws the main menu, so the main menu without ZA's 快速切換 bar
  // refuses the open at once.
  openUsers: function() {
    return this._openZaList(() => this.openUsers(), {
      kind: 'home-users',
      keys: ZA_USERS,
      expect: facts => isUserListScreen(facts) ? true : isAtMenu(facts) ? { refused: true } : false,
      name: USER_LIST_KEY,
      shown: ls => ls.isUserList?.(),
      presentMs: USER_LIST_PRESENT_MS,
      notice: i18n('home_openUsersFailed')
    });
  },

  // A list ZA opens from the main menu, one the reader opens less often or
  // whose result is hard to foresee: no loading page covers the wait. The
  // dashboard stays until PTT shows the list, which then slides in over a copy
  // of it. A Back meanwhile cancels the open (leaveOpen). `tap` is the reader's
  // tap, kept when an earlier open is still being cancelled.
  _openZaList: function(tap, list) {
    if (this._keepTap(tap)) return true;
    if (!this._startOpen()) return false;
    const open = new OpenOwner(PAGE.ARTICLE_LIST);
    const waiting = this._waiting = { open, hold: null, next: null };
    open.whenAbandonSettled(result => this._cancelled(waiting, result));
    return this._fromMenu(() => !open.settle('left') && this._sendZaList(waiting, list), () => {
      if (open.abandoned) return void open.settle('failed');
      this._waiting = null;
      this._strand();
      this._hint(list.notice, 0, HINT_ERROR);
    });
  },

  // `expect(facts)`: true for the list, { empty } for PTT's notice that there
  // is none, { refused } for the main menu again. PTT's frames are held off the
  // screen meanwhile, as for a board search (article_search.BoardSearchHold).
  // Easy reading presents the list (`shown(listSession)`) in the settle that
  // brought it; one it does not present within `presentMs` fails instead of
  // waiting out the hold's bound on a held native frame.
  _sendZaList: function(waiting, { kind, keys, expect, name, shown, presentMs, notice }) {
    const core = this._core;
    const { open } = waiting;
    const gestures = core.articleGestures;
    let bm = recordFor(core).begin(kind);
    const finish = function(outcome) {
      if (bm) recordFor(core).end(bm, outcome);
      bm = null;
    };
    let held = gestures?.holdHomeLayer?.() || null;
    const dropHome = () => {
      if (held) gestures.dropHomeLayer(held);
      held = null;
    };
    const hold = waiting.hold = beginBoardSearchHold(core);
    const stop = outcome => {
      dropHome();
      finish(outcome);
      if (open.abandoned) return;
      this._waiting = null;
      hold.release();
    };
    let watch = null;
    const listShown = () => {
      if (core.buf.listRenderMode !== 'buffer' || !core.listSession || !shown(core.listSession)) return;
      stopWatch();
      finish('done');
    };
    const onSettled = () => queueMicrotask(listShown);
    const stopWatch = () => {
      clearTimeout(watch);
      watch = null;
      core.buf.removeEventListener?.('screenSettled', onSettled);
    };
    const fail = ({ refused = false } = {}) => {
      stopWatch();
      const left = open.abandoned;
      // Held before PTT's frames are let go, so none of them shows.
      if (!left && !refused) this._strand();
      stop('fail');
      if (left) open.settle('failed');
      else this._hint(notice, 0, HINT_ERROR);
    };
    const awaitList = () => {
      core.buf.addEventListener?.('screenSettled', onSettled);
      watch = setTimeout(() => fail(), presentMs);
      queueMicrotask(listShown);
    };
    const dismissEmpty = () => submitSerializedSteps(core, [{
      keys: ' ',
      kind: kind + '-empty',
      fullRepaint: false,
      expect: (snap, facts) => isAtMenu(facts),
      onDone: () => {
        stop('done');
        if (!open.settle('left')) this._hint('信箱裡沒有信');
      },
      onFail: () => fail(),
      onFlushed: () => fail()
    }], { kind: kind + '-empty' }) || fail();
    const sent = submitSerializedSteps(core, [{
      keys,
      kind,
      expect: (snap, facts) => expect(facts),
      onDone: result => {
        if (result?.empty) {
          dropHome();
          return dismissEmpty();
        }
        if (open.abandoned) {
          stop('cancel');
          return open.settle(result?.refused ? 'left' : 'opened', PAGE.ARTICLE_LIST);
        }
        if (result?.refused) return fail(result);
        this._waiting = null;
        // The entry over the dashboard copy holds the screen from here.
        if (held && gestures.enterHomeLayer(held, name)) hold.release();
        else hold.land({});
        awaitList();
      },
      onFail: () => fail(),
      onFlushed: () => fail()
    }], { kind });
    if (!sent) {
      stop('cancel');
      this._hint(serializedOpHint(core) || i18n('searchModal_busy'));
    }
    return sent;
  },

  // Whether PTT is being brought back from a list whose open the reader
  // cancelled (#474).
  _cancelling: function() {
    return !!this._waiting?.open.abandoned;
  },

  // The reader's Back while the dashboard waits for PTT's list (#474): the open
  // is cancelled, and the dashboard stays as it is. Returns whether it took the
  // Back: a further one is a Back on the dashboard.
  leaveOpen: function() {
    return !!this._waiting?.open.abandon();
  },

  // The same for a Back key. A further one gets the dashboard's own answer, not
  // the wait hint of an open that is cancelled.
  takeBackKey: function() {
    if (this.leaveOpen()) return true;
    if (!this._cancelling()) return false;
    this._refuse(UNSUPPORTED_KEY_HINT);
    return true;
  },

  // A tap on the dashboard while PTT is being brought back runs once it is; the
  // last one wins. Returns whether it was kept.
  _keepTap: function(tap) {
    if (!this._cancelling()) return false;
    this._waiting.next = tap;
    return true;
  },

  // Where a cancelled open left PTT (open_owner.js). From the list, PTT's own
  // Back; from the main menu, nothing. Otherwise PTT's screen is not known: no
  // key is guessed, the dashboard stays and says so, and the next open or
  // update finds PTT first (_walkHome).
  _cancelled: function(waiting, { on }) {
    if (this._waiting !== waiting) return;
    if (on === 'opened') {
      const end = ok => this._cancelled(waiting, { on: ok ? 'left' : 'failed' });
      const sent = submitSerializedSteps(this._core, [{
        keys: KEY_LEFT,
        kind: 'home-list-leave',
        fullRepaint: true,
        expect: (snap, facts) => isAtMenu(facts),
        onDone: () => end(true),
        onFail: () => end(false),
        onFlushed: () => end(false)
      }], { kind: 'home-list-leave' });
      if (!sent) end(false);
      return;
    }
    this._waiting = null;
    if (on === 'failed') this._strand();
    waiting.hold?.release();
    this._onSettled();
    if (on === 'failed') this._hint(i18n('stack_pttNotFollowing'), STACK_NOTICE_MS);
    else waiting.next?.();
  },

  // PTT's screen is a list whose open the reader cancelled, on the way back
  // from it, or one it shows after an open that failed (this dashboard or the
  // board list holds the screen then, #494): no page of the reader's, so list
  // easy reading does not take it.
  passesList: function() {
    return this._cancelling() || holdsLostOpen(this._core);
  },

  // The board groups (#229): Ctrl+Z c opens PTT's class root, which the board
  // list's easy reading shows. Landed once the main menu is left.
  openBoardGroups: function() {
    if (this._keepTap(() => this.openBoardGroups())) return true;
    return this._openPage(PAGE.BOARD_LIST, (gestures, open) => gestures.captureHomeListLayer?.(CLASS_ROOT_PAGE, open),
      open => this._openBoardGroups(open), { later: i18n('home_openGroupsLater'), lost: i18n('home_openGroupsFailed') });
  },

  // Left by a Back (#474), the class root, once presented, settles the open
  // (article_gestures.js#pagePresented).
  _openBoardGroups: function(open) {
    const core = this._core;
    let bm = recordFor(core).begin('home-board-groups');
    const finish = function(outcome) {
      if (bm) recordFor(core).end(bm, outcome);
      bm = null;
    };
    const steps = [
      {
        keys: ZA_CLASS,
        kind: 'home-board-groups',
        expect: function(snap, facts) {
          return !isHomeScreen(facts);
        },
        onDone: function() {
          finish('done');
        },
        onFail: () => {
          finish('fail');
          this.openFailed(open, i18n('home_openGroupsFailed'));
        },
        onFlushed: () => {
          finish('fail');
          open.settle('failed');
        }
      }
    ];
    const sent = submitSerializedSteps(core, steps, { kind: 'home-board-groups' });
    if (!sent) {
      core.articleGestures?.dropPendingLayer();
      finish('cancel');
      this._hint(serializedOpHint(core) || i18n('searchModal_busy'));
    }
    return sent;
  },

  // 抓我的最愛：Ctrl+Z f → （不在第 1 頁就跳 1）→ 一頁一頁跳號往下 → 跳回原游標 → q。
  // 序列邊走邊長（同 unread_jump）：每一頁讀完才決定下一步。
  // An open stops it (#472): the step in flight keeps its answer, then PTT goes
  // back the same verified way (原游標, q), nothing read is kept, and the open
  // runs from the main menu.
  fetchFavorites: function() {
    const core = this._core;
    if (this._read) return false;
    if (this._stranded) return this._walkHome(() => this.fetchFavorites(), () => this._hint(i18n('home_updateFailed'), 0, HINT_ERROR));
    if (!isHomeScreen(this._facts())) return false;
    if (serializedOpHint(core)) return false;
    const read = { stopped: false, next: null };
    const self = this;
    const pages = [];
    let jumpedFirst = false;
    let lastTop = null;
    let origCursor = null;
    let landed = null;
    let bm = recordFor(core).begin('home-favorites');
    const steps = [];
    const finish = function(outcome) {
      endInFlight(core, HOME_FAV_FETCH_FLAG);
      // A stopped read changed nothing the reader sees: there is no place to
      // bring back.
      if (bm && !read.stopped) recordFor(core).end(bm, outcome);
      bm = null;
      self._read = null;
    };
    const fail = function() {
      if (self._read !== read) return;
      finish('fail');
      self._strand();
      if (!read.stopped) self._set({ fetching: false, failedAt: Date.now() });
      self._onSettled();
      if (read.stopped) return void read.next.fail();
      self._hint(i18n('home_updateFailed'), 0, HINT_ERROR);
    };
    const push = function(step) {
      step.fullRepaint = true;
      step.onFail = fail;
      step.onFlushed = fail;
      steps.push(step);
    };
    const favStep = function(keys, kind, accept) {
      push({
        keys: keys,
        kind: kind,
        expect: function(snap, facts) {
          const p = favPage(facts);
          if (!p || !accept(p)) return false;
          landed = p;
          return true;
        },
        onDone: onPage
      });
    };
    const leave = function() {
      beginInFlight(core, HOME_FAV_FETCH_FLAG);
      push({
        keys: 'q',
        kind: 'home-fav-leave',
        expect: function(snap, facts) {
          return isHomeScreen(facts);
        },
        onDone: function() {
          finish('done');
          if (read.stopped) return void read.next.go();
          const boards = mergeFavEntries(pages);
          const now = Date.now();
          writeJson(HOME_FAV_CACHE_KEY, { at: now, boards: boards });
          self._set({ fetching: false, boards: boards, fetchedAt: now, savedAt: now, failedAt: null });
          self._onSettled();
        }
      });
    };
    const restoreThenLeave = function(current) {
      if (origCursor == null || origCursor === current) return leave();
      beginInFlight(core, HOME_FAV_FETCH_FLAG);
      push({
        keys: String(origCursor) + '\r',
        kind: 'home-fav-restore',
        expect: function(snap, facts) {
          const p = favPage(facts);
          return !!p && p.cursorNum != null;
        },
        onDone: leave
      });
    };
    const onPage = function() {
      const p = landed;
      landed = null;
      if (origCursor == null) origCursor = p.cursorNum;
      if (read.stopped) return restoreThenLeave(p.cursorNum);
      // newflag（按 c 的新文章模式）印的是文章總數，不是編號：只收這一頁，不翻。
      if (p.newflag) {
        pages.push(p.entries);
        return leave();
      }
      // 進來停在上次的游標那頁 ⇒ 先跳回第 1 頁。
      if (!pages.length && p.topNum !== 1 && !jumpedFirst) {
        jumpedFirst = true;
        beginInFlight(core, HOME_FAV_FETCH_FLAG);
        favStep('1\r', 'home-fav-first', function(q) {
          return q.topNum === 1;
        });
        return;
      }
      // 跳超過最後一項會被夾回最後一項（stuff.c#search_num）⇒ 停在同一頁＝沒有下一頁。
      if (pages.length && p.topNum === lastTop) return restoreThenLeave(p.cursorNum);
      pages.push(p.entries);
      lastTop = p.topNum;
      if (p.full && p.lastNum != null && pages.length < FAV_MAX_PAGES) {
        beginInFlight(core, HOME_FAV_FETCH_FLAG);
        favStep(String(p.lastNum + 1) + '\r', 'home-fav-page', function(q) {
          return q.cursorNum != null;
        });
        return;
      }
      restoreThenLeave(p.cursorNum);
    };
    favStep(ZA_FAVORITE, 'home-fav-open', function() {
      return true;
    });
    if (!submitSerializedSteps(core, steps, { kind: 'home-favorites', flag: HOME_FAV_FETCH_FLAG })) {
      if (bm) recordFor(core).end(bm, 'cancel');
      bm = null;
      return false;
    }
    this._read = read;
    this._clearAutoTimer();
    this._set({ fetching: true, readStopped: false });
    return true;
  }
};

// The real dashboard's id. 滑鼠入口（App 掛在 window 的 mouse_*）要放過面板：點面板不是點終端機
// （main_view.js#isMainViewTarget）。
export const HOME_DASHBOARD_ID = 'homeDashboard';

// 面板上維持瀏覽器原生右鍵選單的目標：連結與文字輸入（複製連結、貼上、拼字檢查要靠它）。
// 與預覽圖的放行同一個精神（preview_targets.js#NATIVE_MENU_SELECTOR）。
export const HOME_NATIVE_MENU_SELECTOR = 'a, input, textarea, select, [contenteditable]';
export function isHomeNativeMenuTarget(el) {
  return !!(el && el.closest && el.closest(HOME_NATIVE_MENU_SELECTOR));
}

export default HomeDashboard;
