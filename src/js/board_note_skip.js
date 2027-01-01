// 跳過進板畫面（好讀行為）：使用者從看板列表／選擇看板
// prompt 進板時，PTT 先畫的那張進板畫面（看板公告，可能是動畫）由程式代按一鍵收掉，
// 直接落在文章列表。
//
// ---- pttbbs 事實（3rd_script/pttbbs，Big5；PTT 邏輯不准猜）----
// 1. 進板畫面只有 Read() 會畫（bbs.c#Read:4466-4476）：
//      if (currbid != bnote_lastbid && board_note_time && *board_note_time) {
//          mr = more(notes, NA);              // NA == PMORE_AUTO_EXIT
//          if (mr == -1) ...; else if (mr != READ_NEXT) pressanykey();
//      }
//    bnote_lastbid caches the last entered board in this process, so a note
//    is optional. Normal entry waits before dismissing. A known-board batch
//    from the main menu may pre-answer with backtick: read.c and read_comms
//    ignore it on a list. Any remaining notice still needs verified keys.
// 2. 呼叫 Read() 的入口：看板列表 board_cmd_select（board.c:2343 起的鍵表：
//    KEY_RIGHT／KEY_ENTER／'r'／'l'）、看板列表 `s` 的 board_cmd_search_global
//    （board.c:2122，「搜尋全站看板」prompt ⏎）、主功能表 `s` 的 ReadSelect
//    （menu.c:670 → bbs.c:4489，「選擇看板」prompt ⏎）。文章列表的 `s` 只跑
//    do_select、**不**進 Read()（bbs.c:4393）——arm 了也只會等到文章列表就解除。
//    文章列表的 `(b)進板畫面` 是使用者**要看**，不在入口集合內（不是看板列表畫面）。
// 3. 動畫：PMORE_AUTO_EXIT 下有 ASCII movie 就自動播放（pmore.c:3094-3110），
//    footer 是 pmore.c:163-169 的「動畫播放中… 可按 q, Ctrl-C 或其它任意鍵停止」／
//    「互動式動畫播放中」／「暫停播放動畫」。播放中的按鍵由 mf_movieWaitKey
//    （pmore.c:3670）用 vkey() **讀掉**，mf_movieSyncFrame 回 0 ⇒ STOP_MOVIE 且
//    `flExit = 1, retval = READ_NEXT`（pmore.c:3196-3202）⇒ Read() **不**再
//    pressanykey，直接 i_read。互動式動畫會遮罩按鍵（mf_movieMaskedInput），但
//    `q`／Ctrl-C 永遠不可遮罩（pmore.c:3871-3887）⇒ 動畫一律送 `q`。
//    播完才按（自然結束 retval 0）就是 pressanykey，同樣吃掉一鍵 ⇒ 兩種競態都無害。
// 4. 非動畫的公告：一頁以內 pmore 畫完就自動離開 → pressanykey（vtuikit.c:445，
//    任何真按鍵；Ctrl-L 不算，所以用空白）。現行 pttbbs 的
//    公告再長也只畫第一頁就離開（PMORE_AUTOEXIT_FIRSTPAGE）；舊版 server 的多頁公告
//    停在 pmore，不畫 footer prompt（末列空白、游標停末列，classifyListScreen 判 'prompt'）；有 footer 的
//    形狀判 'article'。兩者送 ←（離開 pmore，接著 pressanykey 再收一鍵）——
//    與 aid_navigation._enqueueEnterBoardDismiss 同一組事實（live 驗過）。
// 5. A board with a running poll asks its poll question in place of the
//    notes' pressanykey (poll.c#b_notes_poll, #416; board_poll.js). Easy reading
//    declines it for the reader, as it skips the notes: 晚點再說 (Ctrl-C,
//    POLL_DECLINE), sent only on the question recognised, after which PTT
//    draws the article list; landing, a hint says that board runs a poll.
//
// ---- 為什麼要 arm（不能光看畫面）----
// pressanykey／pmore／動畫在 PTT 到處都有（站內信、說明、文章本身的動畫）。只有
// 「剛在看板列表按了進板鍵」之後出現的才是進板畫面。所以：送出入口
// （telnet._sendEscaped → noteSent）看到進板鍵＋當下是看板列表畫面 ⇒ arm；
// 之後每一個 settle 依畫面決定 skip／landed（解除）／message（解除）／wait。
// arm 期間有**別人**送 byte（使用者自己按了鍵）⇒ 立刻解除，絕不跟使用者搶鍵。
//
// ---- When an entry ends (#446, #494) ----
// How long PTT takes decides nothing. The entry goes on until PTT shows where
// it leads, a message meant for the reader, or has said nothing for
// ptt_line.js's SILENCE_MS. A list or a menu ends it only once PTT owes no
// older redraw: the page left, drawn again late, is not where it leads. An
// entry lost to silence, or to a screen that does not go away, is told to the
// open (ArticleGestures#openLost), which gives the reader back the page left.
//
// 送鍵走共用 CommandQueue（一次一個鍵、fullRepaint、expect 以畫面內容判定）；
// in-flight 期間 `busy` 經 serialized_op_gate 擋使用者輸入（否則使用者自己那一鍵
// 先收掉畫面，我們的鍵就落進文章列表：← 會直接離板）。
// `active`（arm 或 busy）期間好讀不准把進板公告當文章開（easy_reading._navActive）。
//
// 守護 tests/unit/board_note_skip.test.js；說明見 docs/board-note-skip.md。

import { classifyListScreen } from './list_session';
import { classifyBoardListScreen } from './board_list_parse';
import {
  ARCHIVE_LIST,
  BOARD_LIST,
  CLASS_LIST,
  FAVOURITE,
  MAIN_MENU,
  listHeaderReversed,
  rowHasAnyTitle,
  titleRowReversed
} from './screen_titles';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { parseHelpMenuScreen } from './help_menu';
import { pollQuestion, POLL_DECLINE } from './board_poll';
import { i18n } from './i18n';
import { parseVmsgText } from './push_screen';
import { holdsLostOpen } from './open_owner';

export const KEY_LEFT = '\x1b[D';
export const KEY_ANY = ' ';
export const KEY_MOVIE_BREAK = 'q';

// 一次進板最多代按幾鍵：多頁 pager ← ＋ pressanykey 空白＝2，留餘裕。
export const MAX_ROUNDS = 4;

// pmore.c:163-169 的三種動畫 footer。「暫停播放動畫，請按任意鍵繼續或 q 中斷」也含
// 「請按任意鍵繼續」——但那裡按任意鍵是**繼續播**，所以動畫判定必須排在 pressanykey 前。
const MOVIE_FOOTER_RE = /動畫播放中|暫停播放動畫/;

// Whether `row`, PTT's last, is pmore's footer of a movie.
export const isMovieFooter = row => MOVIE_FOOTER_RE.test(row);

// pressanykey（vtuikit.h:61 VMSG_PAUSE）。vmsg 帶訊息的「[按任意鍵繼續]」沒有「請」
// ⇒ 不命中：進板失敗的 vmsg（「您沒有進入此看板的權限！」）要留給使用者看。
const PRESS_ANY_KEY_RE = /請按任意鍵繼續|請按 空白鍵 繼續/;
// CompleteBoard 的兩個 prompt 標題（include/common.h MSG_SELECT_BOARD「【 選擇看板 】」、
// board.c#board_cmd_search_global「【 搜尋全站看板 】」）。必須連【】一起認：新版 UI
// 文章列表 row 1 的指令說明列（bbs.c 指令表）就寫著「[s]選擇看板」，裸字會把文章列表的
// ⏎（開文）誤 arm，文章被當成進板公告送 ← 退出。
const BOARD_PROMPT_RE = /【\s*(?:選擇看板|搜尋全站看板)\s*】/;

// 「已經離開進板流程」的 row 0 標題（主選單／看板列表／精華區…）。
const LANDED_TITLES = [MAIN_MENU, CLASS_LIST, ARCHIVE_LIST, BOARD_LIST, FAVOURITE];

// 看板列表上會進入 Read() 的單鍵（board.c 鍵表的 board_cmd_select）。
const ENTRY_KEYS = ['\r', '\n', '\r\n', '\x1b[C', '\x1bOC', 'r', 'l'];
// 滑鼠點列 ＝ 一串 ↑/↓ 再 ⏎（pttchrome.jsx 的 ACT_ENTER）。
const MOVE_PREFIX_RE = /^(?:\x1b\[[AB]|\x1bO[AB])+/;

function stripTrailingRedraw(bytes) {
  return String(bytes == null ? '' : bytes).replace(/\f+$/, '');
}

// One known destination from a verified main menu. The backtick is a real
// pressanykey answer but has no binding in read.c/read_comms/bbs_global_cmds.
// Unlike ';' or ':', it also opens no pmore page/line prompt on a long note.
export function knownBoardEntryKeys(facts, name) {
  if (!facts || facts.inputField || parseHelpMenuScreen(facts.rowTexts || []) ||
      !rowHasAnyTitle(facts.rowTexts?.[0] || '', [MAIN_MENU]) ||
      typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,12}$/.test(name)) return null;
  return 's' + name + '\r`';
}

// 這串 bytes 在看板列表上是不是「進入游標下的看板」。
export function isBoardEntryKey(bytes) {
  const s = stripTrailingRedraw(bytes).replace(MOVE_PREFIX_RE, '');
  return ENTRY_KEYS.indexOf(s) !== -1;
}

// 送出這串 bytes 的當下畫面（rowTexts）＋bytes ⇒ 要不要 arm。
export function boardEntryArms(rowTexts, bytes) {
  const rows = rowTexts || [];
  const row0 = rows[0] || '';
  // 新版說明選單（psb.c#cmd_show_help_layers_inner）的 row 0 是「【<caption>】 … 操作說明
  // (Help)」，caption 就是看板列表的標題（我的最愛…）⇒ 長得像看板列表。在那裡按 ⏎ 是
  // 執行游標下的說明項（多半不是進板），不 arm。
  if (parseHelpMenuScreen(rows)) return false;
  const batch = /^s([A-Za-z0-9_-]{1,12})\r`$/.exec(stripTrailingRedraw(bytes));
  if (batch && knownBoardEntryKeys({ rowTexts: rows }, batch[1])) return true;
  if (rowHasAnyTitle(row0, [BOARD_LIST, FAVOURITE, CLASS_LIST]))
    return isBoardEntryKey(bytes);
  // prompt 標題畫在 row 0（do_select 的 move(0,0)），輸入欄在 row 1。
  if (BOARD_PROMPT_RE.test(row0) || BOARD_PROMPT_RE.test(rows[1] || '')) {
    const s = stripTrailingRedraw(bytes);
    return /[\r\n]$/.test(s);
  }
  return false;
}

// arm 期間的一張靜止畫面該怎麼處理。facts ＝ { rowTexts, rows, curX, curY, kind,
// boardName }（kind／boardName 是 classifyListScreen 的輸出，list_session 的
// facts 本來就帶；缺的話這裡補算）。回：
//   { action: 'landed', board? }        已到文章列表／看板列表／選單 ⇒ 解除；board is
//                                       the article list's
//   { action: 'skip', key, shape }      進板畫面 ⇒ 送 key；shape 'poll' is PTT's
//                                       poll question, declined (POLL_DECLINE)
//   { action: 'message' }               a vmsg of PTT's for the reader ("您沒有進入此
//                                       看板的權限！") ⇒ it shows, and takes any key
//   { action: 'wait' }                  認不出（半繪…）⇒ 不動
export function boardNoteDecision(facts) {
  const f = facts || {};
  const rowTexts = f.rowTexts || [];
  const rows = f.rows || rowTexts.length;
  const last = rowTexts[rows - 1] || '';
  let kind = f.kind;
  let boardName = f.boardName;
  if (kind === undefined) {
    const cls = classifyListScreen({
      rowTexts: rowTexts,
      rows: rows,
      curX: f.curX,
      curY: f.curY,
      row0Reversed: !!f.row0Reversed,
      row2Reversed: !!f.row2Reversed
    });
    kind = cls.kind;
    boardName = cls.boardName;
  }
  if (isMovieFooter(last))
    return { action: 'skip', key: KEY_MOVIE_BREAK, shape: 'movie' };
  // 落地只認 row 0 的標題，**不認 kind 'menu'**：那個分類也吃「底列是主選單 footer」
  // （parseListRow），而 do_select 只清 row 0/1 ⇒ 板名回顯那一幀（prompt 疊在主選單上）
  // 會被當成已落地、在進板畫面送達前就解除（live 2026-10-08 實錄）。
  if (kind === 'clean-list' && boardName) return { action: 'landed', board: boardName };
  if (
    kind === 'clean-list' ||
    rowHasAnyTitle(rowTexts[0] || '', LANDED_TITLES) ||
    classifyBoardListScreen(f)
  )
    return { action: 'landed' };
  if (pollQuestion({ rowTexts: rowTexts, curY: f.curY }))
    return { action: 'skip', key: POLL_DECLINE, shape: 'poll' };
  if (PRESS_ANY_KEY_RE.test(last))
    return { action: 'skip', key: KEY_ANY, shape: 'pause' };
  if (/\[按任意鍵繼續\]\s*$/.test(last) && parseVmsgText(last)) return { action: 'message' };
  if (kind === 'article')
    return { action: 'skip', key: KEY_LEFT, shape: 'pager' };
  // 舊版 server 的 PMORE_AUTO_EXIT 多頁公告：末列空白、游標停末列。row 0 有《板名》＝文章列表半繪，
  // 不是公告 —— 那裡送 ← 會離板。
  if (kind === 'prompt' && !last.trim() && boardName == null)
    return { action: 'skip', key: KEY_LEFT, shape: 'pager' };
  return { action: 'wait' };
}

// How long the hint that a board runs a poll shows.
export const POLL_HINT_MS = 4000;

// The board's poll question was declined for the reader (#416): the list's
// hint says `board`, the board whose question it was, runs a poll, to be
// voted in natively. It names that board: the reader may stay on another
// board's page (#461).
export function pollHint(view, board) {
  // After the hint the route ends with, not over it.
  const flash = view?.flashListHintNext || view?.flashListHint;
  flash?.call(view, pollHintText(board), POLL_HINT_MS);
}

// The hint's text for `board`, named as PTT spells it where it was read from
// PTT's screen. With easy reading off the reader is on PTT's own screens
// already: no advice on how to vote there.
export function pollHintText(board) {
  if (!board) return i18n('boardPoll_runningThis');
  const key = easyReadingOn(readValuesWithDefault()) ? 'boardPoll_running' : 'boardPoll_runningNative';
  return i18n(key).replace('{0}', board);
}

export function BoardNoteSkip(core, view, termBuf, queue) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;
  // arm 了、還在等進板畫面（或文章列表）出現。
  this.armed = false;
  // 我們的鍵在線上（serialized_op_gate 據此擋使用者輸入）。
  this.busy = false;
  // What PTT owed when the entry's keys went out (ptt_line.js#mark).
  this._mark = null;
  // Cancels the wait on PTT's silence while no key of the skip's is out.
  this._cancelSilence = null;
  this._rounds = 0;
  // This entry declined PTT's poll question: landing says the board runs one.
  this._polled = false;
  // queue 的 onSend 立起、noteSent 消費：分辨「這串 bytes 是我們送的」。
  this._ownSend = false;
  if (termBuf && termBuf.addEventListener)
    termBuf.addEventListener('screenSettled', this._onScreenSettled.bind(this));
}

BoardNoteSkip.prototype = {
  // A board is on its way in (page_hold.js waits for it).
  get active() {
    return this.busy || this.armed;
  },

  // 好讀的 navActive 閘門讀它：arm 或 in-flight 期間的 pmore 是進板公告，不是文章。
  // So are the notes PTT shows late, under the page an open that failed gave the
  // reader back (open_owner.js#holdsLostOpen).
  get coversPtt() {
    return this.active || holdsLostOpen(this._core);
  },

  _enabled: function() {
    return easyReadingOn(readValuesWithDefault());
  },

  _log: function(name, info) {
    this._core && this._core.debugRecorder && this._core.debugRecorder.log('boardNoteSkip.' + name, info);
  },

  // 別的序列化操作在驅動畫面時，進板畫面是它的（aid_navigation 自己收）。
  _othersBusy: function() {
    const c = this._core || {};
    return !!(
      (c.aidNavigation && c.aidNavigation.active) ||
      (c.listRoute && c.listRoute.active) ||
      (c.longPush && c.longPush.busy) ||
      (c.compose && c.compose.busy) ||
      (c.logout && c.logout.active) ||
      // A list refresh answers the announcement of the list it enters again
      // itself (list_refresh.js, #411).
      c.refreshInFlight
    );
  },

  _rowTexts: function() {
    const buf = this._termBuf;
    const rows = [];
    for (let r = 0; r < buf.rows; ++r) rows.push(buf.getRowText(r, 0, buf.cols));
    return rows;
  },

  // telnet 送出出口（TelnetConnection.onDataSent）：每一串資料 bytes 都會經過這裡。
  noteSent: function(bytes) {
    if (this._ownSend) {
      this._ownSend = false;
      return;
    }
    // queue 的探針（裸 \f）與 Ctrl-L 重繪不是按鍵。
    if (!stripTrailingRedraw(bytes)) return;
    if (this.busy) return;
    if (this.armed) {
      // 別人（使用者）在 arm 期間按了鍵：畫面歸他，不搶。
      this._disarm('foreign-key');
    }
    if (this._othersBusy() || !this._enabled()) return;
    if (!boardEntryArms(this._rowTexts(), bytes)) return;
    this.arm(bytes);
  },

  // An entry starts with `bytes`, about to go out; or, asked for by the board
  // list's session, goes on after it was given up, PTT being inside the board.
  arm: function(bytes) {
    this.armed = true;
    // arm 之後還沒收到任何 server 資料：這段期間的 settle 都是舊畫面。
    this._sawResponse = false;
    this._mark = this._core.pttLine.mark(bytes);
    this._rounds = 0;
    this._polled = false;
    this._log('arm', {});
    this._watchSilence();
  },

  _watchSilence: function() {
    this._cancelSilence?.();
    this._cancelSilence = this._core.pttLine.whenSilent(() => {
      this._cancelSilence = null;
      // The entry's own command is still out: it ends on the same silence, and
      // its session tells the reader.
      if (!this._queue.idle) return this._disarm('silent');
      // PTT stands where the entry leads, its last redraw lost on the way
      // (ptt_line.js, rule 4).
      const d = this._decision();
      if (d.action === 'landed' && d.board) return this._disarm('landed', d.board);
      this._lose('silent');
    }, { step: 'board-entry' });
  },

  // The entry leads nowhere: the open is told before the hold on PTT's frames
  // ends, so none of them shows.
  _lose: function(reason) {
    this._core.articleGestures?.openLost?.();
    this._disarm(reason);
  },

  // server 資料到達（App.onData）。
  noteRecv: function() {
    if (this.armed) this._sawResponse = true;
  },

  // `board`: the board whose article list the entry landed on.
  _disarm: function(reason, board) {
    if (!this.armed && !this.busy) return;
    this.armed = false;
    this.busy = false;
    this._cancelSilence?.();
    this._cancelSilence = null;
    // 送不出去（斷線）時 onSend 立的旗標不會被 noteSent 消費，不可以留給使用者的下一鍵。
    this._ownSend = false;
    this._log('disarm', { reason: reason });
    this._view.navigationEnded?.();
    const polled = this._polled;
    this._polled = false;
    // Not over the page a Back revealed while the board opened (#450): the
    // reader left this board.
    if (polled && reason === 'landed' && !this._core?.articleGestures?.leavesOpen?.()) pollHint(this._view, board);
  },

  _onScreenSettled: function() {
    if (!this.armed || this.busy) return;
    // 進板鍵常常是在**某個 settle 的處理途中**送出的（看板列表平滑捲動：sync-jump 的
    // queue.done → 同一輪排出開板命令 → 送 `\r` → arm），而我們的 listener 排在同一個
    // settle 的最後 ⇒ 會看到送鍵前的舊看板列表，判成「已落地」立刻解除
    // （arm 與 disarm 同一毫秒）。回應到了才判。
    if (!this._sawResponse) return;
    const snap = this._termBuf.settleSnapshot;
    // 純本地重繪（沒有 server 寫入、游標也沒動）不是回應。
    if (snap && snap.changedRows && snap.changedRows.size === 0 && !snap.cursorMoved) return;
    if (this._othersBusy()) {
      this._disarm('others-busy');
      return;
    }
    const d = this._decision();
    // The page left, drawn again for a \f sent before the entry.
    const line = this._core.pttLine;
    if (d.action === 'landed' && snap && (!line.answers(this._mark, snap) || line.mayBeOwedRedraw(this._mark, null))) return;
    if (d.action === 'landed') this._disarm('landed', d.board);
    else if (d.action === 'message') this._showMessage();
    else if (d.action === 'skip') this._enqueueSkip(d);
  },

  _decision: function() {
    const buf = this._termBuf;
    const snap = buf.settleSnapshot;
    return boardNoteDecision({
      rowTexts: this._rowTexts(),
      rows: buf.rows,
      curX: snap ? snap.curX : buf.cur_x,
      curY: snap ? snap.curY : buf.cur_y,
      row0Reversed: titleRowReversed(buf),
      row2Reversed: buf.isUnicolor ? listHeaderReversed(buf) : false
    });
  },

  _showMessage: function() {
    this._disarm('message');
    this._core.articleGestures?.openShowsMessage?.();
  },

  _enqueueSkip: function(d) {
    const self = this;
    if (this._rounds >= MAX_ROUNDS) {
      this._lose('max-rounds');
      return;
    }
    this._rounds += 1;
    this.busy = true;
    // The command below ends on PTT's silence itself.
    this._cancelSilence?.();
    this._cancelSilence = null;
    if (d.shape === 'poll') this._polled = true;
    this._log('skip', { shape: d.shape, round: this._rounds });
    this._queue.enqueue({
      keys: d.key,
      kind: 'board-note-skip',
      fullRepaint: true,
      onSend: function() {
        self._ownSend = true;
      },
      onFlushed: function() {
        self._disarm('flushed');
      },
      expect: function(snapshot, facts) {
        const next = boardNoteDecision(facts);
        if (next.action === 'landed') return { landed: true, board: next.board };
        if (next.action === 'message') return { message: true };
        // 送鍵之前排進來的舊動畫幀還會 settle：不算回應，等 fullRepaint 的整幀。
        if (next.action === 'skip' && next.shape !== 'movie') return { again: next };
        return false;
      },
      onDone: function(result) {
        if (!self.busy) return;
        if (result.again) {
          self.busy = false;
          self._enqueueSkip(result.again);
          return;
        }
        if (result.message) return self._showMessage();
        self._disarm('landed', result.board);
      },
      onFail: function(reason) {
        // 不重試（盲送可能落進文章列表）：使用者回到原來那一頁，由他決定要不要再試。
        self._log('fail', { reason: reason });
        self._lose('fail');
      }
    });
  },

  reset: function() {
    this.armed = false;
    this.busy = false;
    this._cancelSilence?.();
    this._cancelSilence = null;
    this._ownSend = false;
    this._rounds = 0;
    this._polled = false;
  }
};
