// 搜尋彈窗（文章列表的 / ? a Z ＋看板的 s）：攔截判準、prompt 指紋、送出序列。
//
// 為什麼要攔：pttbbs 的輸入記憶（↑ 叫回上一筆）是**整個登入 session 共用一份**
// （mbbsd/vtuikit.c:1018-1128 `static InputHistory ih`，508 bytes，≥2 bytes 才存，
// 只有 NOECHO 不存），跳號 prompt ` 跳至第幾項: `（stuff.c:190，NUMECHO）照樣存進去
// ⇒ 列表好讀／看板列表在背景送的 `N\r` 會把使用者真正的搜尋關鍵字擠掉，↑ 只叫得
// 回一串數字。client 關不掉 server 的記憶，所以改成自己記（search_history.js），
// 並在按下搜尋鍵時改開彈窗。細節見 docs/article-search.md。
//
// 純函式吃 App-ish 物件（同 long_push_gate.js 的慣例）：term_view（舊式 prototype）、
// React 工具列與 unit 都能直接呼叫。**只讀 e.key／修飾鍵**，理由同 long_push_gate
// 檔頭（sendKeyAsUser 合成的事件沒有 code/target）。

import { noteBoardEntry } from './board_identity';
import { u2b, ansiHalfColorConv } from './string_util';
import { BOARD_PROMPT, isBoardPrompt } from './screen_dismiss';
import { boardListContextKind } from './board_list_parse';
import { listRenderOwnerOf, OWNER_ARTICLE_LIST, OWNER_BOARD_LIST } from './list_render_owner';
import {
  rowHasTitle,
  MAIN_MENU,
  parseBoardName,
  boardNameFromKey,
  sameBoard,
  isMailListTitleRow,
  isUserListTitleRow,
  isGemListTitleRow
} from './screen_titles';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { recordFor } from './reading_record';
import { postInfoQueryStep } from './aid_navigation';
import {
  candidateSearchResults, recordSearchResults, clearSearchResultsContext,
  readSearchResultsContext, MAX_SEARCH_RESULTS_FILTERS
} from './search_results_context';
import {
  isSearchResultsFrame, searchResultsLanded, SEARCH_RESULT_NOTICE,
  isBoardGemFrame, isNoDigestNotice
} from './search_results_screen';
import { knownBoardEntryKeys, boardNoteDecision } from './board_note_skip';
import { classifyListScreen } from './list_session';
import { serializedOpHint } from './serialized_op_gate';
import { parseVmsgText } from './push_screen';
import { KEY_ABORT, KEY_DISMISS } from './screen_dismiss';
import { footerCaption } from './screen_captions';
import { i18n } from './i18n';
import { HINT_ERROR } from './status_hint';
import { reachStep, stepStop } from './serialized_step';
import { whenPttLost } from './ptt_line';

// 種類 → PTT 端的按鍵。`?` 與 `/` 是同一個指令（read.c:1430-1431），送出一律用 `/`。
// `Z` 是推文數（大寫；小寫 z 是精華區，bbs.c:4406）。
// SEARCH_KINDS 是搜尋彈窗裡一起切換的四種；FILTER_KINDS 是文章列表其餘的篩選
// （read.c 的鍵表，#298），各自一個入口：每種一列資料，後來的篩選只加一列。
export const SEARCH_KINDS = ['title', 'author', 'push', 'board'];
export const SEARCH_KEY_OF = { title: '/', author: 'a', push: 'Z', board: 's' };
const KIND_OF_KEY = { '/': 'title', '?': 'title', a: 'author', Z: 'push', s: 'board' };

// 其餘篩選（只在文章列表）。key＝鍵盤事件的 e.key，send＝送給 PTT 的 bytes，
// input：'text' 在搜尋彈窗打字、'fixed' 在彈窗選（值固定）、'none' 不問任何東西，
// 按下就送。sheet＝彈窗裡一起切換的種類（只有 fixed 的 m／s 兩種共用一個彈窗）。
//   A  read_cmd_search_money   RS_MONEY    getdata NUMECHO 7（6 位數）、值要 > 0
//   G  read_cmd_search_mark    RS_MARK／RS_SOLVED  vans(...) 一行（VGET_LOWERCASE，
//      3 bytes）：m 或 s ＋ Enter，空白＝取消
//   !  read_cmd_search_exclude RS_KEYWORD_EXCLUDE  只在已搜尋時（MODE_SELECT），
//      getdata TTLEN-4 ⇒ 59 bytes；否則 vmsg 拒絕、沒有 prompt
//   S  read_cmd_search_title   RS_TITLE    游標那篇的完整 subject（subject_ex 去掉 Re:/Fw:）
//      當條件，沒有 prompt；同一輪搜尋只能用一次（prev_modes & sr_mode ⇒ DONOTHING，
//      畫面不動）。彈窗只**顯示**那個標題（cursorSubject），送的仍是 PTT 的 S。
//   ^H read_cmd_search_newpost RS_NEWPOST  只列主題首篇，沒有 prompt，同樣只能一次
//   Tab bbs.c#enter_digest     the board's digest, a directory of its gem area (#325);
//      no prompt, and the list it is pressed on stays as it was
export const FILTER_KINDS = ['price', 'mark', 'solved', 'exclude', 'sameTitle', 'newPost', 'digest'];
const FILTER_DEFS = {
  price: { key: 'A', send: 'A', input: 'text', maxBytes: 6,
    prompts: ['搜尋價格高於多少的文章: ', '增加條件 文章價格: '] },
  mark: { key: 'G', send: 'G', input: 'fixed', value: 'm', once: true,
    prompts: ['搜尋標記(m/s)(未輸入則取消): ', '增加條件 標記(m/s)(未輸入則取消): '] },
  solved: { key: 'G', send: 'G', input: 'fixed', value: 's', once: true,
    prompts: ['搜尋標記(m/s)(未輸入則取消): ', '增加條件 標記(m/s)(未輸入則取消): '] },
  exclude: { key: '!', send: '!', input: 'text', maxBytes: 59, inResultsOnly: true,
    prompts: ['增加條件 排除標題: '] },
  sameTitle: { key: 'S', send: 'S', input: 'none', once: true },
  newPost: { key: 'Backspace', send: '\x08', input: 'none', once: true },
  digest: { key: 'Tab', send: '\t', input: 'none', adds: false }
};
// Every kind a search can be built for: PTT's key and prompt fingerprint live in
// these tables (SEARCH_KEY_OF, BOTTOM_PROMPTS) so the steps need no per-kind code.
FILTER_KINDS.forEach((k) => { SEARCH_KEY_OF[k] = FILTER_DEFS[k].send; });

// The sheet kind a filter key stands for: `!` is the title kind with its
// exclude box checked, the digest is its own kind.
export function sheetKindOfFilter(filter) {
  // The digest is gated like an article list's title search.
  return filter === 'exclude' || filter === 'digest' ? 'title' : filter;
}

export function filterDef(kind) {
  return Object.prototype.hasOwnProperty.call(FILTER_DEFS, kind) ? FILTER_DEFS[kind] : null;
}

const FILTER_KIND_OF_KEY = { A: 'price', G: 'mark', '!': 'exclude', S: 'sameTitle', Backspace: 'newPost', Tab: 'digest' };

// The filter a key stands for. `facts`, the screen, is not needed: Tab is the
// digest's entry wherever it is pressed (#325).
export function filterKindOfKey(key) {
  return Object.prototype.hasOwnProperty.call(FILTER_KIND_OF_KEY, key) ? FILTER_KIND_OF_KEY[key] : null;
}

// 鍵盤攔得到的鍵 → 種類；不是搜尋鍵回 null。`s` 只在 availableSearchKinds 含 board 的
// 畫面才攔（文章列表／看板列表／主功能表），其他選單的 s 是「跳到 s 開頭的項目」。
export function searchKindOfKey(key) {
  return Object.prototype.hasOwnProperty.call(KIND_OF_KEY, key) ? KIND_OF_KEY[key] : null;
}

// prompt 指紋。全部出自 pttbbs 原始碼（Big5 轉 UTF-8 後逐字抄）：
//   read.c#ask_filter_predicate：getdata(b_lines, 0, …)，已在搜尋結果裡
//   （MODE_SELECT）時改成「增加條件 …」。推文數那句在 CONFIG_OLD_RECOMMEND 下少了
//   「 (<0則搜噓文數) 」，所以只比前綴。
//   include/common.h:162 MSG_SELECT_BOARD（bbs.c#do_select、menu 的 s）與
//   board.c#board_cmd_search_global（看板列表的 s）：兩段式 prompt，輸入在第 1 列。
const BOTTOM_PROMPTS = {
  title: ['搜尋標題: ', '增加條件 標題: '],
  author: ['搜尋作者: ', '增加條件 作者: '],
  push: ['搜尋推文數高於多少', '增加條件 推文數: ']
};
FILTER_KINDS.forEach((k) => {
  if (FILTER_DEFS[k].prompts) BOTTOM_PROMPTS[k] = FILTER_DEFS[k].prompts;
});
export { BOARD_PROMPT };

function startsWithAny(text, prefixes) {
  return prefixes.some((p) => text.indexOf(p) === 0);
}

// facts：{ rowTexts, rows, curY }（CommandQueue 的 settle facts 就是這個形狀）。
// 回 true ＝ 這一幀就是 kind 的輸入 prompt，游標停在輸入列上。
export function isSearchPromptFrame(kind, facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  if (kind === 'board') {
    return isBoardPrompt(facts);
  }
  const prefixes = BOTTOM_PROMPTS[kind];
  if (!prefixes) return false;
  return facts.curY === rows - 1 && startsWithAny(rowTexts[rows - 1] || '', prefixes);
}

// server 端輸入欄最多收幾個 byte：read.c#ask_filter_predicate 的 getdata 欄寬是
// 推文數 7、作者 IDLEN+1、標題 TTLEN（include/pttstruct.h：IDLEN 12、TTLEN 64），
// vgetstring 只收「欄寬 − 1」個 byte，多打的響 bell 丟掉 ⇒ 送出去的條件會被靜默截斷。
const SEARCH_MAX_BYTES = { push: 6, author: 12, title: 63 };
FILTER_KINDS.forEach((k) => {
  if (FILTER_DEFS[k].maxBytes) SEARCH_MAX_BYTES[k] = FILTER_DEFS[k].maxBytes;
});

// Big5 長度：ASCII 1 byte、其餘 2 bytes（Big5 沒有 3-byte 字）。
function big5Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; ++i) n += s.charCodeAt(i) > 0x7f ? 2 : 1;
  return n;
}

// 推文數只收非零整數（可負＝噓文數）。PTT 端 `atoi(keyword) == 0` 就當取消
// （read.c ask_filter_predicate），送一個一定被丟掉的值只是多一趟。
export function normalizeSearchText(kind, text) {
  const def = filterDef(kind);
  // 'fixed' filters answer with their own letter; 'none' filters carry no text.
  if (def && def.input === 'fixed') return def.value;
  if (def && def.input === 'none') return '';
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  if (SEARCH_MAX_BYTES[kind] && big5Length(t) > SEARCH_MAX_BYTES[kind]) return '';
  if (kind === 'push') {
    if (!/^-?\d+$/.test(t)) return '';
    return parseInt(t, 10) === 0 ? '' : String(parseInt(t, 10));
  }
  // 價格只收正整數（read.c：`atoi(keyword) <= 0` 就當取消）。
  if (kind === 'price') {
    if (!/^\d+$/.test(t)) return '';
    return parseInt(t, 10) <= 0 ? '' : String(parseInt(t, 10));
  }
  // 看板名稱：namecomplete 是 VGET_ASCII_ONLY（name.c#namecomplete_internal），
  // 非 ASCII 打進去也只會被丟掉 ⇒ 這裡先擋，彈窗才能說清楚。
  if (kind === 'board' && !/^[\x21-\x7e]+$/.test(t)) return '';
  return t;
}

// 從 buf 讀出判斷要的畫面事實（讀 buf 不讀 DOM，DOM 慢一幀）。buf 還沒建起來回 null。
export function searchGateFacts(core) {
  const buf = core && core.buf;
  if (!buf || typeof buf.getRowText !== 'function') return null;
  // Output written since the last repaint has no Big5 lead-byte flags yet (the
  // 30 ms update window), so its rows would read as raw bytes.
  if (buf.changed && typeof buf.updateCharAttr === 'function') buf.updateCharAttr();
  const rowTexts = [];
  for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
  return {
    rowTexts: rowTexts,
    rows: buf.rows,
    curX: buf.cur_x,
    curY: buf.cur_y,
    // 游標停在反白輸入欄＝已經有一個 prompt 開著（使用者在打字），搜尋鍵是內容。
    inputField: typeof buf.isCursorOnInputField === 'function' && buf.isCursorOnInputField(),
    listOwner: listRenderOwnerOf(buf)
  };
}

// The same facts of the page the reader sees, which the entries offered on it
// go by. A dashboard held after an open that failed (home_dashboard.js#_strand)
// is the main menu's page over whatever PTT shows by then, and its entries bring
// PTT back there first.
export function shownPageFacts(core) {
  const facts = searchGateFacts(core);
  if (!facts || !core.homeDashboard?.holdsLostOpen?.()) return facts;
  return { ...facts, rowTexts: facts.rowTexts.map((_, r) => r ? '' : `【${MAIN_MENU}】`), inputField: false, listOwner: null };
}

// 這一幀可以開哪幾種搜尋（工具列的選單與鍵盤攔截共用同一個判準）。
//   文章列表 → 全部；看板列表 → 只有看板（看板列表的 / 是「看板中文關鍵字」，
//   board.c:2063，另一種東西，不接）；主功能表 → 只有看板（menu.c:767，只有
//   MMENU/TMENU/XMENU 的 s 是選擇看板，其他選單的 s 是跳到 s 開頭的項目）；
//   其他（文章、prompt、編輯器…）→ 無。
// The article list's kinds (#298): PTT's search filters. Going to a board (`s`)
// is navigation, not a filter, and is no kind here (withBoardJump). The digest is
// no search: it has its own entry (digestKindOf).
function articleListKinds() {
  return ['title', 'author', 'push', 'price', 'mark', 'sameTitle', 'newPost'];
}

// Kinds plus the board jump, which every list that has a search offers (the
// article list's sheet does not list it; `s` and the More sheet open it alone).
export function withBoardJump(kinds) {
  return kinds.indexOf('title') >= 0 && kinds.indexOf('board') < 0 ? [...kinds, 'board'] : kinds;
}

// The kinds of the sheet that opens `kind`, or [] when this screen has none: the
// board jump opens its own single-kind sheet, everywhere.
export function searchSheetKinds(available, kind) {
  if (kind === 'board') return withBoardJump(available).indexOf('board') >= 0 ? ['board'] : [];
  return available.indexOf(kind) >= 0 ? available : [];
}

// The digest entry (Tab, the More sheet) of this frame: 'digest' on an
// article list, null elsewhere. The digest is a directory of the board's gem
// area (#325), which is left like any directory, by Back.
export function digestKindOf(facts) {
  if (!facts || availableSearchKinds(facts).indexOf('title') < 0) return null;
  if (isGemListTitleRow((facts.rowTexts || [])[0] || '')) return null;
  return 'digest';
}

export function availableSearchKinds(facts) {
  if (!facts || facts.inputField) return [];
  // The mailbox (#196): mail.c#mail_comms has its own s/a/Z and easy reading
  // presents none of the searches there.
  if (isMailListTitleRow((facts.rowTexts || [])[0])) return [];
  // The online user list (#199): talk.c's s and / are its own, and easy
  // reading presents none of the searches there either.
  if (isUserListTitleRow((facts.rowTexts || [])[0] || '')) return [];
  // A gem directory (#325): its title search only.
  if (isGemListTitleRow((facts.rowTexts || [])[0] || '')) return facts.listOwner === OWNER_ARTICLE_LIST ? ['title'] : [];
  if (facts.listOwner === OWNER_ARTICLE_LIST) return articleListKinds(facts);
  if (facts.listOwner === OWNER_BOARD_LIST) return ['board'];
  const ctx = boardListContextKind(facts);
  if (ctx === 'article-list') return articleListKinds(facts);
  if (ctx === 'brdlist' || ctx === 'brdlist-other') return ['board'];
  if (rowHasTitle((facts.rowTexts || [])[0] || '', MAIN_MENU)) return ['board'];
  return [];
}

// Whether `key`, typed without modifiers on the list `listOwner` presents,
// opens the search sheet. The help menu sheet asks it for its rows (#222).
export function searchKeyOpensSheet(key, listOwner) {
  const facts = { listOwner: listOwner, rowTexts: [] };
  const kind = searchKindOfKey(key) || sheetKindOfFilter(filterKindOfKey(key));
  return !!kind && withBoardJump(availableSearchKinds(facts)).indexOf(kind) >= 0;
}

// 鍵盤／IME 兩條攔截入口的判準。
export function shouldInterceptSearchKey(opts) {
  const o = opts || {};
  const kind = searchKindOfKey(o.key) || sheetKindOfFilter(filterKindOfKey(o.key));
  if (!kind) return false;
  if (o.ctrlKey || o.altKey || o.metaKey) return false;
  if (!easyReadingOn(o.prefs)) return false;
  return withBoardJump(availableSearchKinds(o.facts)).indexOf(kind) >= 0;
}

// term_view 的鍵盤（onKeyDown）與 IME（onTextInput）兩條入口共用。e 為 null ＝ IME
// 上字（沒有修飾鍵）。回 true ＝彈窗開了，呼叫端吞掉這個鍵；core.openSearchModal
// 是 noop（ContextMenu 還沒 mount）時回 false ⇒ 照原生送出，**絕不吞了又不開**。
export function tryOpenSearchModal(core, key, e) {
  const kind = searchKindOfKey(key);
  const filter = kind ? null : filterKindOfKey(key);
  if ((!kind && !filter) || !core || typeof core.openSearchModal !== 'function') return false;
  if (
    !shouldInterceptSearchKey({
      key: key,
      ctrlKey: !!(e && e.ctrlKey),
      altKey: !!(e && e.altKey),
      metaKey: !!(e && e.metaKey),
      prefs: readValuesWithDefault(),
      facts: shownPageFacts(core)
    })
  ) {
    if (!(e?.ctrlKey || e?.altKey || e?.metaKey) && core.buf?.pageState === 2 && !searchGateFacts(core)?.inputField)
      clearSearchResultsContext(core);
    return false;
  }
  return filter ? startFilter(core, filter) : !!core.openSearchModal(kind);
}

// 送出序列：先送搜尋鍵，**等 prompt 真的出現**才送關鍵字＋Enter。不可以一次送出：
// pttbbs 的 typeahead 會吞掉中間幀（協定 §2），而搜尋鍵沒被接受時（例如畫面在送出前
// 變了）關鍵字的每個字母都會落回列表按鍵 —— `a`/`Z`/`s`/數字全是指令。
export function buildSearchSteps(kind, text, cb) {
  const key = SEARCH_KEY_OF[kind];
  const def = filterDef(kind);
  const value = normalizeSearchText(kind, text);
  const c = cb || {};
  // A filter that asks nothing is one step: its key is the whole command, and
  // what it lands on is proven by the caller's expect (submitSearch).
  if (def && def.input === 'none') {
    const direct = {
      keys: key,
      kind: 'search-direct',
      expect: function(snapshot, facts) {
        return directFilterLanded(kind, facts || {});
      },
      onFail: c.onFail,
      onDone: c.onDone
    };
    // c.onAid: S reads the cursor article's code first (Q), so the search can be
    // replayed as `#AID` + S. The space of the S step dismisses the Q box, whose
    // closing pressanykey eats one key; that step repaints (the Q one must not).
    if (kind === 'sameTitle' && c.onAid) {
      return [{
        ...postInfoQueryStep(),
        kind: 'search-aid',
        onFail: c.onFail,
        onDone: function(answer) {
          c.onAid(answer?.info?.aid || null);
        }
      }, { ...direct, keys: ' ' + key, fullRepaint: true }];
    }
    return [direct];
  }
  if (!key || !value) return null;
  return [
    {
      keys: key,
      kind: 'search-open',
      expect: function(snapshot, facts) {
        return isSearchPromptFrame(kind, facts || {});
      },
      // prompt 沒出現＝PTT 不接受（站內信的推文數搜尋、沒權限…）：關鍵字絕不送。
      onFail: c.onFail
    },
    {
      // CommandQueue 綁的是 raw conn.send ⇒ Big5 轉碼要自己做（同
      // list_session._beginTextPassthrough）。
      keys: ansiHalfColorConv(u2b(value)) + '\r',
      kind: 'search-submit',
      // 落地＝prompt 消失：結果列表（NEWDIRECT）、找不到的 vmsg、進板都會蓋掉它
      // （getdata／namecomplete 收到 Enter 一定返回，name.c#nc_cb_peek）。打字回顯的
      // 那一幀 prompt 還在，不能當落地——列表好讀的落地即回好讀就是拿這一幀判落點。
      expect: function(snapshot, facts) {
        return !isSearchPromptFrame(kind, facts || {});
      },
      onDone: c.onDone
    }
  ];
}

// Where a prompt-less filter lands when the board is not known: the caption it
// proves (see submitSearch for the board-checked version). Searches show as
// sub-lists; the digest is no list of the board (#325), so it proves nothing.
function directFilterLanded(kind, facts) {
  const rows = facts.rowTexts || [];
  const last = rows[(facts.rows || rows.length) - 1] || '';
  const parked = facts.curY >= 3 && facts.curY < facts.rows - 1 && facts.curX <= 1;
  if (!parked) return false;
  const caption = footerCaption(last);
  if (kind === 'digest') return false;
  return caption === '系列文章';
}

// 兩步在途的旗標（core.searchInFlight），由 serialized_op_gate 讀：期間使用者的鍵一律
// 吞掉＋提示。少了它，「搜尋鍵已上線、prompt 還沒畫出來」那一刻按的 Enter 會先到
// server，把空 prompt 送出（＝取消），關鍵字接著落到列表上變成指令（live 錄製檔
// live-2026-10-07T12-51-14：`/\f` → End → `\r` → 關鍵字永遠沒送）。
// 解除點：第二步完成／任一步失敗／被 flush；任何一條漏掉時，PTT 沒有回應、也沒有指令在途
// 就解除（ptt_line.js），不會永久吞鍵。

// flag：旗標欄位名，預設 'searchInFlight'。畫面重新整理（screen_refresh.js）走同一條
// 送出路徑、但用自己的 'refreshInFlight'（serialized_op_gate 才給得出對的提示字）。
export function beginInFlight(core, flag) {
  const f = flag || 'searchInFlight';
  endInFlight(core, f);
  core[f] = true;
  core['_' + f + 'Wait'] = whenPttLost(core, () => endInFlight(core, f), f);
}

export function endInFlight(core, flag) {
  const f = flag || 'searchInFlight';
  core[f] = false;
  core['_' + f + 'Wait']?.();
  core['_' + f + 'Wait'] = null;
}

// ---- The page under a board search (#190) ----
// PTT's board-select prompt (【 選擇看板 】) is data. While a board search owns
// it (the search sheet's bridge, a typed board submitted through submitSearch),
// the page the reader was on stays on screen under the sheet: term_view's held
// branch draws none of PTT's frames while core.boardSearchHold.holding, and the
// home dashboard keeps covering the main menu. The hold ends when the
// destination is presented by easy reading (or the page is back as it was), or
// when the search is lost; each end lets the view draw the frame it held back.

// Until the prompt is up, and once it is gone until easy reading presents where
// it led (a board entry screen may come first), only a silent PTT ends the
// hold (ptt_line.js). opts.onLost: run then, before PTT's frames are let go.
// opts.keepsList: the easy-reading list under the search is captured, for
// keepList when PTT is lost.
export function beginBoardSearchHold(core, opts) {
  return new BoardSearchHold(core, opts);
}

function BoardSearchHold(core, { onLost = null, keepsList = false } = {}) {
  this._core = core;
  this._onLost = onLost;
  this._cancelSilence = null;
  this.holding = true;
  this._landing = null;
  this._onSettled = null;
  // The easy-reading article list under the sheet: a cancel gives PTT's list
  // back unchanged, so the list keeps the rows it holds (resumeNow).
  const ls = core.listSession;
  const owner = typeof core.activeListSession === 'function' ? core.activeListSession() : null;
  const shown = owner && owner === ls && ls.state === 'active' && ls.readingPosition ? ls.readingPosition() : null;
  this._keptBoard = shown && shown.board != null ? shown.board : null;
  // Set by a run that leaves an article through its list for another page
  // (the mailbox jump, #325): the list PTT passes is held too, as under an
  // article operation (term_view's held branch), until the run clears it.
  this.overArticle = false;
  this._left = keepsList ? core.navigationStack?.captureSearched?.() || null : null;
  const previous = core.boardSearchHold;
  core.boardSearchHold = this;
  if (previous && previous !== this) previous.release();
  this._untilSilent(() => this.release());
}

BoardSearchHold.prototype = {
  _untilSilent: function(end) {
    this._stopWaiting();
    this._cancelSilence = whenPttLost(this._core, () => {
      this._onLost?.();
      end();
    }, 'board-search');
  },

  _stopWaiting: function() {
    this._cancelSilence?.();
    this._cancelSilence = null;
  },

  // PTT was lost on the search: the list it was made on stays shown, with the
  // message of `notice` (NavigationStack.keepLost). Call before release, which
  // draws PTT's screen. Returns whether it stays.
  keepList: function(notice) {
    const kept = !!this._left && !!this._core.conn?.isConnected &&
      !!this._core.articleGestures?.keepLost?.(this._left, notice);
    if (kept) this._left = null;
    return kept;
  },

  // The prompt is up: the page stays for as long as the sheet is open.
  opened: function() {
    this._stopWaiting();
  },

  // The prompt is gone. The page stays until the destination is presented.
  // opts.keepList: PTT gave back the list under the sheet unchanged (a cancel).
  // opts.before: run once the list owners took the frame, before the hold ends
  // (a reading-record restore then lands on a list already shown).
  land: function(opts) {
    const o = opts || {};
    if (!this.holding) {
      if (o.before) o.before();
      return;
    }
    // With no list owner parked in the native mirror there is nothing to take
    // the frame back first: the caller's work runs now, in the settle that
    // ended the prompt, as before the hold (the AID pick's reopen must start
    // before the list session sees that settle).
    const core = this._core;
    const parked = (core.listSession && core.listSession.state === 'functionMode') ||
      (core.boardListSession && core.boardListSession.state === 'functionMode');
    if (o.before && !parked) {
      o.before();
      if (!this.holding) return;
    }
    this._landing = { kept: o.keepList ? this._keptBoard : null, before: parked ? o.before || null : null };
    this._untilSilent(() => this._endLanding());
    const buf = core.buf;
    if (buf && buf.addEventListener) {
      // Measured after every owner has seen the settle (the list engages there).
      this._onSettled = () => queueMicrotask(() => this._present());
      buf.addEventListener('screenSettled', this._onSettled);
    }
    queueMicrotask(() => this._present());
  },

  _present: function() {
    const landing = this._landing;
    if (!this.holding || !landing) return;
    const core = this._core;
    // A list owner parked in the native mirror for the search takes PTT's list
    // back now, without the idle probe's wait (the frame would show natively).
    const ls = core.listSession;
    if (ls && ls.state === 'functionMode' && typeof ls.resumeNow === 'function') ls.resumeNow(landing.kept);
    const bl = core.boardListSession;
    if (bl && bl.state === 'functionMode' && typeof bl.resumeNow === 'function') bl.resumeNow();
    const before = landing.before;
    landing.before = null;
    if (before) before();
    if (this._presented()) this._endLanding();
  },

  // Easy reading shows where the search led, or another held run took over.
  _presented: function() {
    const core = this._core;
    if (core.aidNavigation && core.aidNavigation.active) return true;
    if (core.buf && core.buf.listRenderMode === 'buffer') return true;
    // Back at the main menu: the home dashboard covers it again.
    return isBackAtMainMenu(searchGateFacts(core));
  },

  _endLanding: function() {
    const landing = this._landing;
    if (landing && landing.before) {
      const before = landing.before;
      landing.before = null;
      before();
    }
    this.release();
  },

  release: function() {
    this._stopWaiting();
    const core = this._core;
    if (this._onSettled && core.buf && core.buf.removeEventListener)
      core.buf.removeEventListener('screenSettled', this._onSettled);
    this._onSettled = null;
    // The list is no lower page of the board the search led to.
    if (this._left && this._core.navigationStack.pending === this._left) this._core.navigationStack.dropPending();
    this._left = null;
    if (!this.holding) return;
    this.holding = false;
    this._landing = null;
    if (core.boardSearchHold === this) core.boardSearchHold = null;
    // The dashboard kept covering the main menu while held: it looks again.
    if (core.homeDashboard && core.homeDashboard.recheck) core.homeDashboard.recheck();
    // The frame held back is drawn now, even when PTT sends nothing more.
    if (core.view && core.view.navigationEnded) core.view.navigationEnded();
  }
};

// What the list a board search was made on says once PTT is lost on `board`;
// `refreshes`: a refresh can bring PTT back to that list.
export function boardLostNotice(board, refreshes) {
  return i18n(refreshes ? 'searchModal_boardUnanswered' : 'searchModal_boardFailed').replace('{0}', board);
}

// 把旗標的解除接進每一步的終局 callback（保留呼叫端原本的 callback）。
function trackInFlight(core, steps, flag) {
  const end = function() {
    endInFlight(core, flag);
  };
  const wrap = function(fn) {
    return function(a, b) {
      end();
      if (fn) fn(a, b);
    };
  };
  steps.forEach(function(step, i) {
    step.onFail = wrap(step.onFail);
    step.onFlushed = wrap(step.onFlushed);
    if (i === steps.length - 1) step.onDone = wrap(step.onDone);
  });
  return steps;
}

function knownSearchConditionLimit(core, facts, board) {
  if (!isSearchResultsFrame(facts, board, false)) return false;
  const conditions = readSearchResultsContext(core, board)?.filters;
  if (conditions?.length !== MAX_SEARCH_RESULTS_FILTERS) return false;
  // Different characters can encode to the same bytes in Big5. Only refuse
  // locally when all recorded conditions are also distinct on the wire.
  return new Set(conditions.map(filter =>
    filter.value == null ? filter.kind : filter.kind + ':' + u2b(filter.value)
  )).size === MAX_SEARCH_RESULTS_FILTERS;
}

function searchConditionLimitNotice(facts, board) {
  if (!facts || facts.inputField || facts.curY !== facts.rows - 1 ||
      !sameBoard(parseBoardName(facts.rowTexts[0]), board)) return false;
  const last = facts.rowTexts[facts.rows - 1] || '';
  return last.trimEnd().endsWith('[按任意鍵繼續]') &&
    parseVmsgText(last) === '抱歉，已達搜尋條件上限。';
}

// Let the visible list owner run the sequence when it holds the screen.
// Otherwise use the shared queue. A true return means the request was handled,
// including a locally verified search-limit refusal.
// Capture the reading bookmark before handing over the list. Article searches
// finish on verified results or a known refusal. Board navigation finishes at
// its prompt exit. Restoration follows the article-search and board-search policies.
export function submitSearch(core, kind, text, cb) {
  const c = cb || {};
  // On a page kept after PTT was lost, PTT is brought back to it first.
  if (core?.navigationStack?.keepsLost?.())
    return core.navigationStack.remember({ opens: 'result', run: () => submitSearch(core, kind, text, cb) });
  // A board open the reader can leave while its page loads (#452,
  // open_owner.js): the OpenOwner the caller gave the board's loading page.
  const open = kind === 'board' ? c.open || null : null;
  // A gem directory (the board's digest, #325) takes one search, gem.c's
  // title search, which moves the selection to the match.
  const ls = core?.listSession;
  if (ls?.isGemList?.() && ls.state !== 'idle') {
    return kind === 'title' && !!ls.gemTitleSearch(text, {
      onDone: moved => { if (!moved) c.onFail?.('not-found'); }
    });
  }
  const facts = searchGateFacts(core);
  const shown = core?.listSession?.state === 'active' ? core.listSession.readingPosition?.() : null;
  // The visible list owns its board while background fill rewrites the raw
  // terminal header. The latter can be blank when the search sheet submits.
  const board = boardNameFromKey(shown?.board) || parseBoardName(facts?.rowTexts[0]);
  // PTT checks the cap before opening a prompt, even for a repeated condition.
  const def = filterDef(kind);
  const direct = def?.input === 'none';
  const mode = searchMode(core, facts, board);
  // The refusals PTT would give, said before anything goes out (a once-only
  // filter's repeat does nothing at all on PTT; `!` outside results is a vmsg).
  const refusal = filterRefusal(def && kind, mode);
  if (refusal) {
    c.onFail?.(refusal);
    return true;
  }
  // Every condition takes a slot, whatever its input; the digest takes none.
  const adds = kind !== 'board' && def?.adds !== false && (SEARCH_KINDS.includes(kind) || !!def);
  if (adds && (direct || normalizeSearchText(kind, text)) && knownSearchConditionLimit(core, facts, board)) {
    c.onFail?.('search-limit');
    return true;
  }
  let candidate = null;
  let bm = null;
  let openRejected = false;
  // The list searched, kept under the results (#303): NavigationStack.captureSearch.
  let searchPage = null;
  // The condition a prompt-less filter adds is known before it goes out: there
  // is no prompt to tell an added condition from a new search, so the results
  // on screen do. A fresh S (not in results) from the mobile easy-reading
  // list, whose results the page stack keeps (#303), is recorded as the
  // replayable `thread` (#328), with the title of the list's selected row. On
  // the full list it reads the cursor article's code with Q first, inside the
  // list's frozen transaction (`#AID` + S). Without a code or a title, or
  // anywhere else, it stays a live-only sameTitle.
  if (direct && adds) {
    candidate = candidateSearchResults(core, board, { kind, value: '' }, mode.select);
  }
  const keepsPages = !!core?.mobile && typeof core.activeListSession === 'function' && !!core.activeListSession();
  const threadRow = kind === 'sameTitle' && !mode.select && keepsPages && board
    ? core.listSession?.selectedPostInfoTarget?.() : null;
  const threadTitle = typeof threadRow?.title === 'string' && threadRow.title.trim() ? threadRow.title : null;
  // An S added to results from that list is kept by the result row it runs
  // on and its title (#325): run again, that row is picked by its number and
  // checked by its subject before S. Without the row it stays live-only.
  const sameRow = kind === 'sameTitle' && mode.select && keepsPages && board
    ? core.listSession?.selectedPostInfoTarget?.() : null;
  if (sameRow && typeof sameRow.title === 'string' && sameRow.title.trim() && sameRow.num != null) {
    candidate = candidateSearchResults(core, board, { kind: 'sameTitle', num: sameRow.num, title: sameRow.title }, true) ||
      candidate;
  }
  const readAid = threadTitle ? aid => {
    if (!aid) return;
    candidate = candidateSearchResults(core, board, { kind: 'thread', aid, title: threadTitle }) || candidate;
  } : null;
  const end = function(outcome) {
    if (bm) recordFor(core).end(bm, outcome);
    bm = null;
  };
  // PTT was lost on a condition (`reason`): the list it was made on stays shown
  // with a message, whatever PTT shows later (NavigationStack.keepLost).
  const keepsList = reason => reason === 'timeout' && adds && !!core.conn?.isConnected &&
    !!core.articleGestures?.keepLost?.(searchPage, refreshes =>
      i18n(refreshes ? 'searchModal_unanswered' : 'searchModal_unfinished'));
  const callbacks = {
    onDone: function(a, b) {
      if (a?.searchLimit) {
        callbacks.onFail('search-limit');
        return;
      }
      // PTT's digest in its gem area, or its notice that there is none
      // (bbs.c#enter_digest, #325), over the list it leaves as it was, with
      // any search on it. The list session holds the gem directory as a list
      // of its own, or dismisses the notice, which the app tells in its own
      // words.
      if (a?.digestGem || a?.noDigest) {
        if (a.digestGem) core.navigationStack?.gemEntered(searchPage);
        else core.navigationStack?.searchEnded(searchPage, false);
        if (a.noDigest && core.listSession) {
          core.listSession._landingExplained = true;
          core.view?.flashListHint?.(i18n('searchModal_noDigest'), 3000);
        }
        end('done');
        if (c.onDone) c.onDone(a, b);
        return;
      }
      if (a?.searchResults || (!(direct && a?.searchNotice) && isSearchResultsFrame(searchGateFacts(core), board, true)))
        recordSearchResults(core, candidate);
      // Only results verified on landing push a page; a notice pushes nothing.
      core.navigationStack?.searchEnded(searchPage, !!a?.searchResults);
      end('done');
      if (c.onDone) c.onDone(a, b);
    },
    onFail: function(a, b) {
      const kept = keepsList(a);
      core.navigationStack?.searchEnded(searchPage, false);
      end('fail');
      if (kept) return;
      // Left meanwhile (#452): the revealed page says PTT did not follow;
      // the open's own notice would show over it.
      if (open?.abandoned) return void open.settle('failed');
      if (c.onFail) c.onFail(a, b);
    }
  };
  // Known dashboard destinations can bypass the intermediate board prompt.
  // Select this only on a free wire: a queued batch could otherwise be sent
  // after the verified main menu had already changed to another screen.
  const batch = kind === 'board' && c.knownBoard && core?.commandQueue?.idle &&
    !core.activeListSession?.() && !serializedOpHint(core) &&
    easyReadingOn(readValuesWithDefault()) && core.connectedUrl?.easyReadingSupported
    ? knownBoardEntryKeys(facts, text) : null;
  const built = batch ? [{
    keys: batch, kind: 'board-open-known', fullRepaint: true,
    ...callbacks,
    expect: (snapshot, landing) => {
      const classified = classifyListScreen(landing);
      if (classified.kind === 'clean-list')
        return classified.boardName?.toLowerCase() === text.toLowerCase();
      // Release this command before the note owner queues its verified keys.
      // Keeping it in flight until the final list would deadlock that owner.
      return boardNoteDecision({ ...landing, ...classified }).action === 'skip';
    }
  }] : buildSearchSteps(kind, text, readAid ? { ...callbacks, onAid: readAid } : callbacks);
  if (!built || !core) return false;
  if (open) leaveableBoardOpen(core, open, built, !batch, end);
  // A board whose title row hides its name is known by the entry (#361).
  if (kind === 'board') noteBoardEntry(text);
  // The native prompt distinguishes a new search from an added condition even
  // on legacy captions.
  // A typed board (not the batched known-board entry) shows PTT's prompt and
  // then the board: the page under the sheet is held until easy reading
  // presents the board (#190).
  const hold = kind === 'board' && !batch ? beginBoardSearchHold(core, {
    keepsList: !open, onLost: () => hold.keepList(refreshes => boardLostNotice(text, refreshes))
  }) : null;
  if (hold) {
    const releaseOn = (fn) => function(a, b) {
      const kept = hold.keepList(refreshes => boardLostNotice(text, refreshes));
      hold.release();
      if (kept) end('fail');
      else if (fn) fn(a, b);
    };
    built.forEach((step) => {
      step.onFail = releaseOn(step.onFail);
      step.onFlushed = releaseOn(step.onFlushed);
    });
    const done = built[built.length - 1].onDone;
    built[built.length - 1].onDone = function(a, b) {
      hold.land({});
      if (done) done(a, b);
    };
  }
  if (!batch && !direct) built[0].onDone = result => {
    if (result?.searchLimit) {
      openRejected = true;
      // The notice consumes one key, then PTT redraws the existing results.
      // Replace the unsent keyword step while keeping the same list hold.
      Object.assign(built[1], {
        keys: KEY_DISMISS, kind: 'search-limit-dismiss', fullRepaint: false
      });
      return;
    }
    if (hold) hold.opened();
    const prompt = searchGateFacts(core);
    const append = /^增加條件 /.test(prompt?.rowTexts[prompt.rows - 1] || '');
    candidate = candidateSearchResults(core, board, { kind, value: normalizeSearchText(kind, text) }, append);
  };
  // The words were sent, and PTT does not answer them: the list session tells
  // where the list cannot stay.
  if (kind !== 'board' && !direct) built[1].onFail = reason => {
    keepsList(reason);
    core.navigationStack?.searchEnded(searchPage, false);
    end('fail');
  };
  if (direct && board) {
    // The S step is last: a Q step may stand before it.
    built[built.length - 1].expect = (snapshot, landing) => {
      const last = landing.rowTexts[landing.rows - 1] || '';
      if (landing.curY === landing.rows - 1 && SEARCH_RESULT_NOTICE.test(last)) return { searchNotice: true };
      if (kind === 'digest' && isBoardGemFrame(landing, board)) return { digestGem: true };
      if (kind === 'digest' && isNoDigestNotice(landing)) return { noDigest: true };
      if (kind === 'digest') return false;
      return searchResultsLanded(landing, board) ? { searchResults: true } : false;
    };
  } else if (kind !== 'board' && board) {
    const expectPrompt = built[0].expect;
    built[0].expect = (snapshot, landing) => searchConditionLimitNotice(landing, board)
      ? { searchLimit: true } : expectPrompt(snapshot, landing);
    // Prompt disappearance can precede the results repaint. Keep ownership
    // until results or a known rejection are verified, so a close/reload cannot
    // persist the preceding query while the new results are already visible.
    built[1].expect = (snapshot, landing) => {
      if (openRejected) return searchResultsLanded(landing, board) ? { searchLimit: true } : false;
      const last = landing.rowTexts[landing.rows - 1] || '';
      if (landing.curY === landing.rows - 1 && SEARCH_RESULT_NOTICE.test(last)) return { searchNotice: true };
      return searchResultsLanded(landing, board) ? { searchResults: true } : false;
    };
  }
  bm = recordFor(core).begin(kind === 'board' ? 'board-search' : 'article-search');
  // A condition pushes its results over the list it is made on (#303), and
  // the digest opens over the list Tab is pressed on (#325); a board jump is
  // neither.
  if (adds) searchPage = core.navigationStack?.captureSearch() || null;
  else if (kind === 'digest') searchPage = core.navigationStack?.captureDigest() || null;
  // 列表好讀接管中：凍結交易、結果列表一落地就回好讀（最後一步從 prompt 送出，
  // 見 list_session._beginLandingTransaction）。認不出（找不到的 vmsg、進板畫面）
  // 也不翻原生：凍著等靜置再判定（list_session._holdLanding，#206）。
  if (submitSerializedSteps(core, built, { kind: 'search', resumeOnLanding: true })) {
    // An unrelated search replaces any search trail, whether it came from a
    // key or from the search sheet. A condition pushed over shortcut search
    // results is not one: Back unwinds it to those results, which keep their
    // route back to the source article (#49, #303).
    // Nor is the digest, which opens over them and leaves them as they were.
    const stacked = adds && searchPage && core.navigationStack.holdsShortcutResults();
    if (core.articleShortcutSearch && !stacked && kind !== 'digest') core.articleShortcutSearch.noteOtherSearch();
    return true;
  }
  if (hold) hold.release();
  core.navigationStack?.searchEnded(searchPage, false);
  bm = null;
  return false;
}

// A board open's side of a Back while the board's page loads (#452): `open`
// is the OpenOwner of that page (open_owner.js), `built` the open's steps,
// `typed` whether they type the name into PTT's prompt (the batched entry
// sends everything at once). The open stops sending choices of its own once
// the reader has left: a typed name not sent yet is replaced by the prompt's
// cancel key, sent only once the step before has shown PTT's prompt
// (KEY_ABORT, which namecomplete takes as no board), and the open is left
// when PTT shows the main menu again. A step PTT fails or another owner
// drops leaves PTT's screen unknown: the open failed, and no key is guessed.
// Keys already sent run their course, with the board entry's checked
// answers; the board's article list, once presented, settles the open
// (article_gestures.js#pagePresented). `end(outcome)` ends the reading
// record's bookmark.
function leaveableBoardOpen(core, open, built, typed, end) {
  const failed = () => {
    if (!open.abandoned) return;
    end('fail');
    open.settle('failed');
  };
  built.forEach(step => {
    const onFail = step.onFail;
    step.onFail = onFail || failed;
    const onFlushed = step.onFlushed;
    step.onFlushed = function() {
      if (onFlushed) onFlushed();
      failed();
    };
  });
  if (!typed) return;
  const submit = built[built.length - 1];
  const keys = submit.keys;
  const onDone = submit.onDone;
  let cancelled = false;
  submit.keys = () => {
    cancelled = open.abandoned;
    // PTT redraws the main menu after the cancel, as after the search
    // sheet's own (board_search_bridge.js).
    if (cancelled) submit.fullRepaint = true;
    return cancelled ? KEY_ABORT : keys;
  };
  submit.onDone = function(a, b) {
    if (!cancelled) return onDone && onDone(a, b);
    end('cancel');
    open.settle(isBackAtMainMenu(searchGateFacts(core)) ? 'left' : 'failed');
  };
}

// PTT shows the main menu, its board prompt gone.
export function isBackAtMainMenu(facts) {
  return !!facts && rowHasTitle(facts.rowTexts[0] || '', MAIN_MENU) && !isSearchPromptFrame('board', facts);
}

// What the list on screen is: whether a search is in force (`select`), and the
// conditions the live context knows. The 系列文章 caption proves a search.
function searchMode(core, facts, board) {
  const last = (facts?.rowTexts || [])[(facts?.rows || 0) - 1] || '';
  const context = board ? readSearchResultsContext(core, board) : null;
  const conditions = context ? context.filters : [];
  const select = footerCaption(last) === '系列文章' || (!!board && isSearchResultsFrame(facts, board, !!context));
  return { select, conditions };
}

export function searchModeOf(core) {
  const facts = searchGateFacts(core);
  const shown = core?.listSession?.state === 'active' ? core.listSession.readingPosition?.() : null;
  return searchMode(core, facts, boardNameFromKey(shown?.board) || parseBoardName(facts?.rowTexts[0]));
}

// The reason PTT would not run `kind` here, or null (a hint key for
// searchFailureHint). Native `!` only works inside a search (read.c
// ask_filter_predicate); once-only filters (S, Backspace, G m, G s) do nothing
// a second time (prev_modes & sr_mode, DONOTHING) and leave the screen as it is.
export function filterRefusal(kind, mode) {
  const def = filterDef(kind);
  if (!def || !mode) return null;
  if (def.inResultsOnly && !mode.select) return 'search-needs-results';
  // A same-title search read as its thread (the article code) counts as S done.
  const done = f => f.kind === kind || (kind === 'sameTitle' && f.kind === 'thread');
  if (def.once && mode.select && mode.conditions.some(done)) return 'search-applied';
  return null;
}

export function searchFailureHint(reason) {
  return i18n(reason === 'not-found' ? 'gemSearch_notFound'
    : reason === 'search-limit' ? 'searchModal_conditionLimit'
    : reason === 'search-applied' ? 'searchFilter_applied'
      : reason === 'search-needs-results' ? 'searchFilter_needsResults'
        : 'searchModal_failed');
}

// pttbbs common/bbs/string.c#subject_ex: leading "Re:" and "Fw:" (any case),
// repeated, each followed by at most one space.
export function subjectOf(title) {
  return String(title || '').replace(/^(?:(?:Re|Fw): ?)+/i, '');
}

// The title of the article under the list cursor as the list shows it, without
// its type mark (□ ■, or R: for a reply, which already dropped its Re:) and
// subject_ex's prefixes; null when no row is selected. Display only (the sheet's
// same-title input): PTT's S matches the full subject of the cursor row itself,
// which a truncated list cell may show only in part.
export function cursorSubject(core) {
  const raw = core?.listSession?.selectedPostInfoTarget?.()?.title;
  const subject = subjectOf(String(raw || '').replace(/^(?:[□■]|R:)\s*/, '')).trim();
  return subject || null;
}

// The key or sheet entry of a filter other than / a Z s (#298). true = taken:
// the sheet opened, the key went out, or the reader was told why not.
export function startFilter(core, kind) {
  const def = filterDef(kind);
  if (!def || !core) return false;
  const hint = message => core.view?.flashListHint?.(message, 3000, HINT_ERROR);
  const busy = serializedOpHint(core);
  if (busy) {
    core.view?.flashListHint?.(busy, 3000);
    return true;
  }
  const open = (...args) => typeof core.openSearchModal === 'function' && !!core.openSearchModal(...args);
  // Price and the marks ask in their own sheet kind; `!` is the title kind with
  // its exclude box, which the sheet disables outside a search.
  if (kind === 'price' || kind === 'mark' || kind === 'solved') return open(kind === 'solved' ? 'mark' : kind);
  if (kind === 'exclude') return open('title', { exclude: true });
  const cb = { onFail: reason => hint(searchFailureHint(reason)) };
  const sent = submitSearch(core, kind, '', cb);
  if (!sent) core.view?.flashListHint?.(serializedOpHint(core) || i18n('searchModal_busy'), 3000);
  return true;
}

// submitSearch 的送出半段：多步序列（每步 {keys, kind, expect, onDone, onFail}）交給
// 「現在誰在畫列表」。opts.kind ＝ passthrough 的診斷名稱，opts.flag ＝在途旗標欄位名
// （預設 'searchInFlight'），opts.resumeOnLanding ＝列表好讀時走凍結交易、落地即回好讀
// （list_session._beginLandingTransaction 寫了誰能用）。回 false ＝沒送（線路被別的交易
// 佔住／沒有佇列）。
export function submitSerializedSteps(core, built, opts) {
  if (!built || !built.length || !core) return false;
  const o = opts || {};
  const flag = o.flag || 'searchInFlight';
  const steps = trackInFlight(core, built, flag);
  const owner = typeof core.activeListSession === 'function' ? core.activeListSession() : null;
  if (owner && typeof owner._beginPassthroughBytes === 'function') {
    // 序列化交易進行中（開文／凍結中的指令）：線路歸它，同 list_session.onFunctionKey
    // 的守門。呼叫端負責提示，不可無聲吞掉。
    if (owner.state === 'opening' || (owner.state === 'functionMode' && owner._renderMode === 'frozen'))
      return false;
    beginInFlight(core, flag);
    owner._beginPassthroughBytes(steps, {
      kind: o.kind || 'search',
      hint: null,
      resumeOnLanding: !!o.resumeOnLanding,
      // Where PTT's cursor is parked before the steps (ListSession, #279).
      parkCursor: o.parkCursor,
      // The steps leave the list first: PTT's cursor is not synced to the
      // selection before them (BoardListSession._beginLandingTransaction).
      noSync: !!o.noSync
    });
    return true;
  }
  const queue = core.commandQueue;
  if (!queue) return false;
  beginInFlight(core, flag);
  // 原生鏡像：文章好讀不會在列表上，這裡不必切 functionMode。
  const enqueue = function(i) {
    const step = steps[i];
    const next = function() {
      if (i + 1 < steps.length) enqueue(i + 1);
    };
    // Lazy keys, skips and stops (serialized_step.js).
    const reached = reachStep(step);
    if (reached.skip) {
      if (step.onDone) step.onDone(null);
      return next();
    }
    if (reached.stop) return step.onFail && step.onFail(reached.stop.reason, null);
    queue.enqueue({
      keys: reached.keys,
      kind: step.kind,
      // 預設只有第一步補 \f；步驟自己指定時照它（unread_jump 每一步都要）。
      fullRepaint: 'fullRepaint' in step ? step.fullRepaint : i === 0,
      expect:
        step.expect ||
        function() {
          return true;
        },
      onDone: function(result) {
        const stop = stepStop(result);
        if (stop) return step.onFail && step.onFail(stop.reason, null);
        if (step.onDone) step.onDone(result);
        next();
      },
      onFail: step.onFail,
      onFlushed: step.onFlushed
    });
  };
  enqueue(0);
  return true;
}
