// What a list's refresh sends to PTT (docs/screen-refresh.md): the key
// sequence for one refresh of an article list or a board list, as
// serialized steps (serialized_step.js) for submitSerializedSteps. ScreenRefresh
// (screen_refresh.js) decides when a refresh runs, its messages and its reading
// record; this module decides how PTT is made to read the list again.
//
// Two strategies:
//
//   inPlace  PTT reloads the list where it stands, its cursor kept.
//            Article list: s<board>⏎ (bbs.c#do_select → NEWDIRECT).
//            Board list:   /⏎ (board.c#board_cmd_search_keyword: brdnum = -1).
//   reenter  即時熱門看板 only (#411): PTT leaves it for 分類看板 and enters it
//            again from its row there, which loads it anew, then parks the
//            cursor on the row the reader had selected. 即時熱門看板
//            (board.c IN_HOTBOARD) refuses `/` (vmsg 熱門看板模式下不支援…)
//            and has no other reload: board_enter_group reloads a group's list
//            on every entry.
//
// A board list is refreshed in place first. Only PTT's refusal says the list
// is 即時熱門看板: its screen draws exactly as a class's 看板列表 (board.c
// brdlist_caption and the footer share one table). Where it is entered again
// is fixed: the 分類看板 root's row 「--> 即時熱門看板 <--」 (the BRD_TOP group,
// board.c#board_enter_group sets class_bid = -1 for it), found by its name.
// (PTT's 快速切換 Ctrl+Z t also opens it, menu.c ZA 't' → TopBoards(), and ←
// there goes to the main menu; the app never sends it. A refresh of a list
// opened that way stops after the ←, PTT not showing 分類看板.)
//
// The reenter steps (each sent only once the step before it was answered):
//   leave  ← from 即時熱門看板 to 分類看板. Skipped when PTT shows 分類看板
//          already, as on a retry after a failure there; stops on any screen
//          that is no board list, where ← could leave the main menu.
//   pick   the row: PTT's cursor stays on the row index it was entered from
//          (board_enter_group restores `num`), so the row is found by its
//          name on PTT's page, and a number jump moves there unless the
//          cursor is on it. A row gone or found twice stops.
//   enter  ⏎ into it. PTT starts the list on its first row (`*cx->num = 0`),
//          after the group's announcement when it has one (bnote: more() +
//          pressanykey), answered as board_note_skip does, up to three.
//   park   the cursor jumped to where the reader was (refreshParkTarget),
//          skipped when it is there.
// From the leave on, PTT no longer shows the reader's list: `plan.onLeave`
// lets the caller hold it so that a pull re-runs the steps and Back follows
// PTT to 分類看板.
import { boardListRowName, classifyBoardListScreen, isHotBoardsLinkName } from './board_list_parse';
import { isSearchPromptFrame } from './article_search';
import { landedOnBoard, SLOW_STEP_BUDGET } from './aid_navigation';
import { boardNoteDecision } from './board_note_skip';
import { LEFT_ARROW } from './function_key_plan';

export const BOARD_KEYWORD_PROMPT = '請輸入看板中文關鍵字';
const HOT_BOARD_REJECT = '熱門看板模式下不支援';
const MAX_NOTE_ROUNDS = 3;
// The list 即時熱門看板 is entered from.
export const HOT_BOARDS_PARENT = 'classroot';

// What a stopped reenter says on the held list (the session adds how to
// retry).
const STOP_HINTS = {
  lost: '沒有回到分類看板',
  gone: '分類看板裡找不到即時熱門看板',
  ambiguous: '分類看板裡有不只一個即時熱門看板',
  note: '進入即時熱門看板時的公告沒有結束'
};

// The steps refreshing a list, for submitSerializedSteps.
//   plan.list 'article': { board }.
//   plan.list 'board':   { strategy: 'inPlace' | 'reenter', variant, park,
//                          facts, onLeave }
//     variant  the kind of list the reader is on (board_list_parse variant):
//              what 即時熱門看板 must show as once entered again.
//     park     the row number the reader had selected, or null.
//     facts()  PTT's screen now (article_search.searchGateFacts).
//     onLeave() PTT is about to leave the reader's list.
//   cb.onDone(outcome): 'refreshed' (in place) or 'reentered'.
//   cb.onFail(reason, { left }): `left` when PTT may no longer show the
//     reader's list.
export function listRefreshSteps(plan, cb) {
  const c = cb || {};
  if (plan.list === 'article')
    return buildArticleListRefreshSteps(plan.board, {
      onDone: () => c.onDone && c.onDone('refreshed'),
      onFail: reason => c.onFail && c.onFail(reason, { left: false })
    });
  const run = { go: plan.strategy === 'reenter', left: false, num: null, note: null, cursor: null };
  const fail = reason => c.onFail && c.onFail(reason, { left: run.left });
  const steps = [];
  if (!run.go) {
    steps.push(...buildBoardListRefreshSteps({
      onDone: hot => {
        run.go = hot;
      },
      onFail: fail
    }));
  }
  steps.push(...reenterSteps(plan, run, fail));
  const last = steps[steps.length - 1];
  const lastDone = last.onDone;
  last.onDone = result => {
    if (lastDone) lastDone(result);
    if (c.onDone) c.onDone(run.go ? 'reentered' : 'refreshed');
  };
  return steps;
}

// Where the re-entered list's cursor is parked: the row number the reader
// had selected, so the same numbers show at the same place. The one place to
// change for another landing (following the selected board by its name, say).
export function refreshParkTarget(plan) {
  return plan.park == null ? null : plan.park;
}

// The list of kind `variant` shows, PTT's cursor on one of its rows.
function listShown(facts, variant) {
  const brd = classifyBoardListScreen(facts || {});
  return brd && brd.variant === variant && brd.parked && brd.cursorNum != null ? brd : null;
}

// 即時熱門看板's row on 分類看板's page (`brd` its classification): { num }
// or { stop }. The cursor's row wins when it is the one.
export function locateHotBoardsRow(facts, brd) {
  const rowTexts = facts.rowTexts || [];
  const isLink = r => brd.nums[r] != null && isHotBoardsLinkName(boardListRowName(rowTexts[r], HOT_BOARDS_PARENT));
  if (isLink(facts.curY)) return { num: brd.cursorNum };
  const rows = [];
  for (let r = 0; r < brd.nums.length; ++r) if (isLink(r)) rows.push(r);
  if (rows.length === 1) return { num: brd.nums[rows[0]] };
  return { stop: rows.length ? 'ambiguous' : 'gone' };
}

const stop = reason => ({ stop: reason, hint: STOP_HINTS[reason] });

function reenterSteps(plan, run, fail) {
  // 即時熱門看板 entered again, or its announcement first (`run.note` its key).
  const entered = (snapshot, facts) => {
    const brd = listShown(facts, plan.variant);
    if (brd) {
      run.cursor = brd.cursorNum;
      return true;
    }
    const note = boardNoteDecision(facts || {});
    if (note.action !== 'skip') return false;
    run.note = note.key;
    return { note: note.key };
  };
  const steps = [
    {
      kind: 'refresh-leave',
      keys: () => {
        if (!run.go) return null;
        run.left = true;
        if (plan.onLeave) plan.onLeave();
        const brd = classifyBoardListScreen(plan.facts() || {});
        if (brd && brd.variant === HOT_BOARDS_PARENT) return null;
        // ← only from a board list: on the main menu it would leave it.
        return brd && brd.variant === plan.variant ? LEFT_ARROW : stop('lost');
      },
      expect: (snapshot, facts) => !!listShown(facts, HOT_BOARDS_PARENT),
      onFail: fail
    },
    {
      kind: 'refresh-pick',
      keys: () => {
        if (!run.go) return null;
        const facts = plan.facts();
        const brd = listShown(facts, HOT_BOARDS_PARENT);
        if (!brd) return stop('lost');
        const at = locateHotBoardsRow(facts, brd);
        if (at.stop) return stop(at.stop);
        run.num = at.num;
        return at.num === brd.cursorNum ? null : at.num + '\r';
      },
      expect: (snapshot, facts) => {
        const brd = listShown(facts, HOT_BOARDS_PARENT);
        if (!brd || brd.cursorNum !== run.num) return false;
        const name = boardListRowName((facts.rowTexts || [])[facts.curY], HOT_BOARDS_PARENT);
        return isHotBoardsLinkName(name) ? true : stop('gone');
      },
      onFail: fail
    },
    {
      kind: 'refresh-enter',
      keys: () => (run.go ? '\r' : null),
      expect: entered,
      onFail: fail
    }
  ];
  for (let i = 0; i < MAX_NOTE_ROUNDS; ++i) {
    steps.push({
      kind: 'refresh-enter-note',
      keys: () => {
        const key = run.note;
        run.note = null;
        return key;
      },
      expect: entered,
      onFail: fail
    });
  }
  steps.push({
    kind: 'refresh-park',
    keys: () => {
      if (!run.go) return null;
      if (run.note) return stop('note');
      const target = refreshParkTarget(plan);
      return target == null || target === run.cursor ? null : target + '\r';
    },
    expect: (snapshot, facts) => !!listShown(facts, plan.variant),
    onFail: fail
  });
  return steps;
}

// 文章列表：s → 等 CompleteBoard prompt → 板名⏎ → 等落回同板的乾淨列表。
// 分兩步的理由同 article_search.buildSearchSteps：s 沒被接受時，板名的每個字母都會
// 落回列表變成指令。第二步是進板（enter_board 讀 .DIR），預算同 AID 跳文的進板那一步。
export function buildArticleListRefreshSteps(board, cb) {
  const c = cb || {};
  const boardLower = String(board).toLowerCase();
  return [
    {
      keys: 's',
      kind: 'refresh-open',
      expect: function(snapshot, facts) {
        return isSearchPromptFrame('board', facts || {});
      },
      onFail: c.onFail
    },
    {
      keys: board + '\r',
      kind: 'refresh-submit',
      ...SLOW_STEP_BUDGET,
      expect: function(snapshot, facts) {
        return landedOnBoard(facts, boardLower);
      },
      onDone: c.onDone,
      onFail: c.onFail
    }
  ];
}

export function isBoardKeywordPromptFrame(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  return (
    facts.curY === rows - 2 &&
    (rowTexts[rows - 2] || '').indexOf(BOARD_KEYWORD_PROMPT) === 0
  );
}

// 看板列表：/ → 等關鍵字 prompt（或熱門看板的拒絕訊息）→ ⏎。
// ⏎ 對兩種畫面都對：prompt 上是「用原關鍵字送出」＝ reload；拒絕訊息上是
// pressanykey 的那一鍵。cb.onDone(hot) 的 hot ＝熱門看板（沒有重整到）。
export function buildBoardListRefreshSteps(cb) {
  const c = cb || {};
  let hot = false;
  return [
    {
      keys: '/',
      kind: 'refresh-open',
      expect: function(snapshot, facts) {
        const f = facts || {};
        if (isBoardKeywordPromptFrame(f)) return true;
        const rowTexts = f.rowTexts || [];
        for (let r = 0; r < rowTexts.length; ++r) {
          if ((rowTexts[r] || '').indexOf(HOT_BOARD_REJECT) >= 0) {
            hot = true;
            return true;
          }
        }
        return false;
      },
      onFail: c.onFail
    },
    {
      keys: '\r',
      kind: 'refresh-submit',
      expect: function(snapshot, facts) {
        return !!classifyBoardListScreen(facts || {});
      },
      onDone: function() {
        if (c.onDone) c.onDone(hot);
      },
      onFail: c.onFail
    }
  ];
}
