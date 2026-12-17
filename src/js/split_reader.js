// 寬螢幕雙欄閱讀（好讀行為）：讀文章時，終端機左邊的空白處列出
// 剛才那份文章列表，點一篇就換過去讀，像 Gmail／RSS 閱讀器。設計見 docs/split-reader.md
// —— 改這支之前先讀它。
//
// 三條規則：
//   1. **The pane is the list the reader saw** (#361, shown_list.js): the rows
//      of the board's full list the article was opened from, as that list showed
//      them (the list session's held rows), never pages PTT paints on the way.
//      Opening one drives PTT's own keys: aid_navigation.openRow (s<board>⏎ from
//      the article, then PageRoute.locate finds the clicked row by its identity,
//      author + date + title, the number only where to start looking, and Enter
//      only once PTT's cursor is confirmed on it, #361). PTT renumbers its list
//      as articles are deleted; a row it no longer lists, or one it cannot tell
//      apart, is not opened: the reader stays on this article with a notice.
//   2. **Unrecognised ⇒ native**: shown only on a board's article (pageState 3)
//      whose board is known and whose list is that board's full list. Search
//      results and the digest number their own rows (read.c MODE_SELECT), so
//      they get no pane. Which row is the article shown is told by author +
//      subject (the same as long_push_anchor); no match, no marker.
//   3. **只用空白處**：終端機恆 80 欄、水平置中（docs/terminal-size.md LOCKED），左欄只放
//      在終端機左邊的空白裡，放不下（視窗太窄、字太大、手機）就不出現，不推動終端機。

import { parseListEntry } from './agent_parse';
import { parseListArticleNumLoose } from './comment_parse';
import { blacklistHit, listFilterOf } from './list_row_filter';
import { listRowIdentity, subjectKey, subjectMatches } from './long_push_anchor';
import { charCells } from './string_util';
import { serializedOpHint } from './serialized_op_gate';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { recordFor } from './reading_record';
import { HINT_ERROR } from './status_hint';
import { rowIdentity } from './row_identity';
import { i18n } from './i18n';
import { shownListEntries, shownListBoard, pttNumHint, shownTwinContext } from './shown_list';

export const SPLIT_READER_ID = 'splitReader';
export const SPLIT_COLLAPSED_KEY = 'pttchrome.splitReader.collapsed.v1';
// 左邊空白至少要這麼寬才放左欄（標題折兩行，一行十個中文字上下）。預設的「固定終端機
// 大小」會把字放大到撐滿視窗，實測（offline e2e，Chromium）常見桌機視窗左邊只剩：
// 1920×960 → 155px、2560×1300 → 195px、1536×730 → 163px、1366×650 → 158px；
// 1920×1080（F11 全螢幕）→ 75px 放不下 ⇒ 下限壓在 150 以下，一般視窗才看得到它。
export const SPLIT_MIN_PANE_PX = 140;
export const SPLIT_MAX_PANE_PX = 420;
// 左欄與終端機之間留的縫。
export const SPLIT_GAP_PX = 8;
// 收起時左緣那條「展開」把手的寬度。
export const SPLIT_HANDLE_PX = 28;
// 換文整段的上限（openRow：板跳、locate 至多 4 秒、⏎）。
const NAV_WATCHDOG_MS = 45000;

// ---------------------------------------------------------------------------
// 純判讀（tests/unit/split_reader.test.js）
// ---------------------------------------------------------------------------

// 列表一列的已讀欄（bbs.c#readdoent 的 type，第 8 格）：+ ~ M = S # 是未讀。
const UNREAD_MARKS = '+~M=S#';
export function listRowUnread(text) {
  let col = 0;
  for (const ch of text || '') {
    if (col === 8) return UNREAD_MARKS.indexOf(ch) >= 0;
    col += charCells(ch);
    if (col > 8) return false;
  }
  return false;
}

// 列表的一列 → 條目；不是有編號的文章列（置底文、空列）⇒ null。
export function listEntryOf(text) {
  const e = parseListEntry(text || '');
  if (!e) return null;
  // STR_CURSOR2「●」是全形，蓋掉序號欄的前兩格 ⇒ 嚴格的欄位解析讀不出編號，退回寬鬆的。
  const num = e.num != null ? e.num : e.pinned ? null : parseListArticleNumLoose(text);
  if (num == null) return null;
  const id = listRowIdentity(text);
  return {
    num: num,
    title: e.title,
    author: e.author,
    date: e.date,
    recommend: e.recommend,
    deleted: !!e.deleted,
    unread: !e.deleted && listRowUnread(text),
    subject: id ? id.subject : null,
    // 列原文：黑名單判定（list_row_filter）吃整列文字，用的時候才比（使用者隨時可能改名單）。
    text: text
  };
}

// 左欄顯示的條目：黑名單命中的不列（list_row_filter，跟列表上看到的一樣）；正在讀的那篇
// （keepNum）就算命中也留著，「目前這篇」的標記才不會不見。刪除文照舊列出、不能點。
// 沒有任何一列被拿掉 ⇒ 回傳原陣列（state 比參照，不觸發重畫）。
export function shownEntries(entries, filter, keepNum) {
  if (!entries || !filter || (!filter.blacklist && !filter.titleKeywords)) return entries;
  const out = entries.filter(
    (e) => e.num === keepNum || e.deleted || !blacklistHit(e.text, filter.blacklist, filter.titleKeywords)
  );
  return out.length === entries.length ? entries : out;
}

// 正在讀的這篇是清單上哪一篇：作者＋主題（列表主題可能被截成 …）。同主題的回文很多，
// 所以先信「開文前游標停的那篇」，再信唯一的符合者，都不成就不標（null）。
// 主題對不上也可能是同一篇：PTT 的 T（bbs.c edit_title）只改 .DIR 的標題（modify_dir_lite），
// 文章檔頭不動 ⇒ 改過標題的文章，列表與檔頭永遠不一樣。hintFresh（cursorHintFresh）時，
// 游標那篇作者對得上就信它。
export function findCurrentNum(entries, article, hintNum, hintFresh) {
  if (!entries || !article || !article.author) return null;
  const author = String(article.author).toLowerCase();
  const subject = subjectKey(article.title);
  const hits = subject
    ? entries.filter(
        (e) => e.subject && !e.deleted && String(e.author).toLowerCase() === author && subjectMatches(e.subject, subject)
      )
    : [];
  if (hintNum != null) {
    for (const e of hits) if (e.num === hintNum) return e.num;
    if (hintFresh) {
      const e = entries.find((x) => x.num === hintNum);
      if (e && !e.deleted && String(e.author).toLowerCase() === author) return e.num;
    }
  }
  return hits.length === 1 ? hits[0].num : null;
}

// 「開文前游標停的那篇」（list.cursorNum）只對看過列表之後打開的第一篇可信：之後在文章裡
// 用原生鍵換文（pmore 讀完按空白＝read.c READ_NEXT、]／+ 同主題）不經過列表，游標早就不是
// 那篇了。第一次看到的檔頭記在 list 上（每次列表 settle 都換一個新的 list 物件），之後檔頭
// 不同 ⇒ 不可信。
export function cursorHintFresh(list, article) {
  if (!list || !article || !article.author) return false;
  const key = [article.board, article.author, article.title].map((s) => String(s || '').toLowerCase()).join('\n');
  if (list.articleKey == null) list.articleKey = key;
  return list.articleKey === key;
}

// 左邊空白（終端機左緣到視窗左緣）→ 左欄寬度；放不下 ⇒ 0。
export function paneWidthFor(sideSpace) {
  const w = Math.floor((sideSpace || 0) - SPLIT_GAP_PX);
  if (w < SPLIT_MIN_PANE_PX) return 0;
  return Math.min(w, SPLIT_MAX_PANE_PX);
}

function enabled() {
  return easyReadingOn(readValuesWithDefault());
}

function readCollapsed() {
  try {
    return window.localStorage.getItem(SPLIT_COLLAPSED_KEY) === '1';
  } catch (e) {
    return false;
  }
}

function writeCollapsed(v) {
  try {
    if (v) window.localStorage.setItem(SPLIT_COLLAPSED_KEY, '1');
    else window.localStorage.removeItem(SPLIT_COLLAPSED_KEY);
  } catch (e) {
    // 無痕視窗／被擋：只記在這一頁。
  }
}

// ---------------------------------------------------------------------------
// 控制器
// ---------------------------------------------------------------------------

export function SplitReader(core) {
  this._core = core;
  this._listeners = new Set();
  // The list the pane shows (ListSession.listPage, shown_list.js), and the
  // rows of it read from the pane since: { page, nums, src, out } (_withRead).
  this._page = null;
  this._read = null;
  this._nav = null; // { num, timer }：自己發起的換文
  this._shownCache = null; // _shown 的上一次結果
  this._state = {
    visible: false,
    board: null,
    entries: [],
    currentNum: null,
    pendingNum: null,
    width: 0,
    collapsed: readCollapsed()
  };
  const self = this;
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener('screenSettled', function() {
      self._onSettled();
    });
  if (typeof window !== 'undefined' && window.addEventListener)
    window.addEventListener('resize', function() {
      self._relayout();
    });
}

SplitReader.prototype = {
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

  // 左欄條目（shownEntries）。快照、黑名單、目前這篇都沒變 ⇒ 回上次那個陣列：每次文章
  // settle 都會跑，新陣列會讓左欄整個重畫。
  _shown: function(entries, keepNum) {
    const f = listFilterOf(this._core.view);
    const c = this._shownCache;
    if (c && c.src === entries && c.bl === f.blacklist && c.tk === f.titleKeywords && c.keep === keepNum) return c.out;
    const out = shownEntries(entries, f, keepNum);
    this._shownCache = { src: entries, bl: f.blacklist, tk: f.titleKeywords, keep: keepNum, out: out };
    return out;
  },

  // 終端機左邊有多少空白。量 #mainContainer（終端機本體，置中由 align=center 做）。
  _sideSpace: function() {
    const view = this._core.view;
    const el = view && view.mainDisplay;
    if (!el || typeof el.getBoundingClientRect !== 'function') return 0;
    return el.getBoundingClientRect().left;
  },

  _relayout: function() {
    if (!this._state.visible) return;
    const width = paneWidthFor(this._sideSpace());
    if (!width) this._set({ visible: false, width: 0 });
    else this._set({ width: width });
  },

  _hide: function() {
    if (this._state.visible) this._set({ visible: false });
  },

  // 線路上有沒有別人的事（AID 跳文、搜尋、長推文…）。
  _wireBusy: function() {
    const core = this._core;
    if (serializedOpHint(core)) return true;
    if (core.commandQueue && !core.commandQueue.idle) return true;
    return false;
  },

  // Rows read from the pane are shown read at once; the list shows PTT's own
  // marks again once the reader is back on it. Same array while nothing
  // changed (_shown compares it).
  _withRead: function(page, entries) {
    const r = this._read;
    if (!r || r.page !== page || !r.nums.size) return entries;
    if (r.src === entries) return r.out;
    r.src = entries;
    r.out = entries.map((e) => (r.nums.has(e.num) && e.unread ? Object.assign({}, e, { unread: false }) : e));
    return r.out;
  },

  _onSettled: function() {
    const core = this._core;
    const buf = core.buf;
    if (!buf || typeof buf.getRowText !== 'function') return;
    if (!enabled() || core.mobile) {
      this._hide();
      return;
    }
    const view = core.view || {};
    const board = buf.pageState === 3 ? view._articleBoard : null;
    if (!board) {
      // An open passes PTT's list: the pane stays, showing the row opening.
      if (!this._nav) this._hide();
      return;
    }
    // The board's full list the article was opened from, as the reader saw
    // it (shown_list.js); search results have no pane.
    const shown = core.shownList;
    const page = shown ? shown.pageFor(board) : null;
    if (!page || page.selectMode) {
      this._hide();
      return;
    }
    const article = { board: board, author: view._articleAuthor, title: view._articleTitle };
    // Noted on every article settle, even with no room for the pane: an
    // article read on to must be known as no longer the row opened.
    const hint = this._nav ? null : shown.hint(page, article);
    const width = paneWidthFor(this._sideSpace());
    if (!width) {
      this._hide();
      return;
    }
    const entries = this._withRead(page, shownListEntries(page).entries);
    const current = this._nav ? this._state.currentNum : findCurrentNum(entries, article, hint.num, hint.fresh);
    this._page = page;
    this._set({
      visible: true,
      board: shownListBoard(page),
      entries: this._shown(entries, current),
      currentNum: current,
      width: width
    });
  },

  setCollapsed: function(v) {
    writeCollapsed(!!v);
    this._set({ collapsed: !!v });
  },

  // 點左欄的一篇：走 aid_navigation.openRow（同下一篇、agent 工具的開文序列），找的是
  // 左欄這一列（它的身分），不是 PTT 現在第 num 篇。
  openNum: function(num) {
    const core = this._core;
    const st = this._state;
    if (!st.visible || !st.board || !this._page || !(num > 0) || num === st.currentNum) return false;
    if (this._nav) return false;
    const entry = st.entries.find((e) => e.num === num);
    if (!entry || entry.deleted) return false;
    const nav = core.aidNavigation;
    const busy = serializedOpHint(core);
    if (busy || this._wireBusy() || !nav || typeof nav.openRow !== 'function') {
      if (busy) this._hint(busy, 2500, HINT_ERROR);
      return false;
    }
    // A row that shows no author or title has no identity to find it by: nothing is sent.
    if (!rowIdentity(entry.text)) {
      this._hint(i18n('list_articleNotLocated'), 4000, HINT_ERROR);
      return false;
    }
    const rr = recordFor(core);
    const bm = rr.begin('split-open');
    const self = this;
    const board = st.board;
    const page = this._page;
    const done = function(result) {
      if (!self._nav || self._nav.num !== num) return;
      clearTimeout(self._nav.timer);
      self._nav = null;
      const ok = !!(result && result.ok);
      rr.end(bm, ok ? 'done' : 'fail');
      const patch = { pendingNum: null };
      if (ok) {
        patch.currentNum = num;
        // Read: the pane shows it read at once (the list shows its own marks again).
        if (!self._read || self._read.page !== page) self._read = { page: page, nums: new Set(), src: null, out: null };
        self._read.nums.add(num);
        self._read.src = null;
        patch.entries = self._shown(self._withRead(page, shownListEntries(page).entries), num);
        // The reader's place on the list is the row opened now.
        if (core.shownList) core.shownList.opened(page, num);
      }
      self._set(patch);
    };
    this._nav = {
      num: num,
      timer: setTimeout(function() {
        done({ ok: false });
      }, NAV_WATCHDOG_MS)
    };
    this._set({ pendingNum: num });
    const row = { list: 'full', text: entry.text, num: pttNumHint(page, entry), around: shownTwinContext(page, entry) };
    if (!nav.openRow(board, row, done)) {
      clearTimeout(this._nav.timer);
      this._nav = null;
      rr.end(bm, 'cancel');
      this._set({ pendingNum: null });
      return false;
    }
    return true;
  }
};

export function isSplitReaderTarget(el) {
  return !!(el && typeof el.closest === 'function' && el.closest('#' + SPLIT_READER_ID));
}

export default SplitReader;
