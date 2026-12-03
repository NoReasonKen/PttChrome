// The routes back to an easy-reading list a jump left (#325) that PTT keeps
// no path to: the mailbox opened from the inbox over the list, and Back from
// it. ZA (Ctrl+Z) reaches only a root from the mailbox list.
//
// A board group's list. After the mailbox PTT is in the mailbox list, and ZA
// reaches the class root (`Ctrl+Z c`, menu.c ZA 'c' → board.c#Class). The
// stack knows the rest: the board lists stacked from the dashboard's board
// groups (#229), each kept as a layer with the row opened from it (its number
// and name, the page's `board`). So the route is the root key, then for each
// level the row's number jump (`<num>⏎`), the row's name checked on PTT's
// cursor row, and → into it, the list it opens checked by its kind
// (board_list_parse variant). A row that moved on its page is found there by
// its name; one that is gone ends the route where PTT is, and that page is the
// real one (the stack's default for a page it cannot reach). A chain the stack
// does not know from its root (a list reached by PTT's own keys) has no route.
// A board's own announcement on the way (Read()'s board note, which a group's
// board can have) is answered as board_note_skip does; that owner stands down
// while the route runs (its keys are the route's).
//
// The online user list (#199): `Ctrl+Z u` (menu.c ZA 'u' → talk.c#t_users).
// PTT shows the view the list was left in (the account's UF_FRIEND flag), so
// `f` (talk.c, the friends / all toggle) is sent only when it shows the other
// one. List easy reading then takes PTT's list over from the revealed layer.
import { classifyBoardListScreen, classRootRowName, parseBoardListName } from './board_list_parse';
import { boardNoteDecision } from './board_note_skip';
import { PAGE } from './page_stack';
import { recordFor } from './reading_record';
import { USER_LIST_KEY, userListViewOfRow } from './screen_titles';

export const ZA_CLASS = '\x1ac';
export const ZA_USERS = '\x1au';
const USER_LIST_TOGGLE = 'f';
const KEY_RIGHT = '\x1b[C';
const STEP_TIMEOUT_MS = 3000;
const MAX_NOTE_ROUNDS = 3;

const rowName = (text, variant) => (variant === 'classroot' ? classRootRowName(text) : parseBoardListName(text)) || '';
const sameName = (a, b) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

// The route to the board list on top of `pages` (NavigationStack's pages,
// bottom first), whose lower pages' captures are `captured` (by depth), with
// `variant` the shown list's kind. The class root itself has no level. Null when the chain from its root is not
// known: { kind: 'boardList', root, levels: [{ num, name, variant, next }], label }.
export function boardListRouteOf(pages, captured, variant, label) {
  const top = pages.length - 1;
  if (top < 1 || pages[top]?.kind !== PAGE.BOARD_LIST || !variant) return null;
  let root = top;
  while (root > 0 && pages[root - 1].kind === PAGE.BOARD_LIST) root--;
  // The class root opened from the dashboard's board groups.
  const home = captured[root - 1];
  if (root < 1 || pages[root - 1].kind !== PAGE.HOME || !home?.opensList) return null;
  const sessionAt = depth => captured[depth]?.layer?.listPage?.session || null;
  // The list shown has no capture yet: its kind is `variant`. The class root
  // shown itself is reached by its key alone, with no level.
  if ((root === top ? variant : sessionAt(root)?.variant) !== 'classroot') return null;
  const levels = [];
  for (let depth = root; depth < top; depth++) {
    const session = sessionAt(depth);
    const next = depth + 1 < top ? sessionAt(depth + 1)?.variant : variant;
    const num = session?.cursorNum;
    const name = pages[depth].board;
    if (!session || session.newflag || !Number.isSafeInteger(num) || num < 1 || !name || !next) return null;
    levels.push({ num, name, variant: session.variant, next });
  }
  return { kind: 'boardList', root: ZA_CLASS, levels, label: label || '' };
}

// The route to the online user list in `view` ('all' | 'friends'), or null.
// `board` is the list's key, the page the Back that takes it expects.
export function userListRoute(view, label) {
  if (view !== 'all' && view !== 'friends') return null;
  return { kind: 'userList', root: ZA_USERS, view, board: USER_LIST_KEY, label: label || '' };
}

// The runner on `core` (one route at a time): `active` while its keys run.
export function listRouter(core) {
  if (!core.listRoute) core.listRoute = new ListRoute(core);
  return core.listRoute;
}

function ListRoute(core) {
  this._core = core;
  this.active = false;
}

ListRoute.prototype = {
  // Brings PTT to the list `route` names; `done({ ok })` once it shows it, or
  // once the route stopped where PTT is. Returns whether it started.
  run: function(route, done) {
    const core = this._core;
    const kind = route?.kind;
    if (this.active || (kind !== 'boardList' && kind !== 'userList') || !core.commandQueue) return false;
    this.active = true;
    // The mailbox list's easy reading stands down while PTT leaves it.
    core.listSession?.beginExternalNavigation?.({ toBoard: true });
    let finished = false;
    const finish = ok => {
      if (finished) return;
      finished = true;
      this.active = false;
      if (kind === 'userList') {
        // A route that missed leaves PTT's page as the real one; the list
        // easy reading takes over what PTT shows at once either way.
        if (!ok) core.navigationStack?.routeMissed?.();
        recordFor(core).releaseExternal({ landed: true });
      } else {
        recordFor(core).releaseExternal();
        core.boardListSession?.landRoute?.(ok);
      }
      // PTT's frames were held while the route ran (term_view's held branch).
      core.view?.navigationEnded?.();
      done?.({ ok });
    };
    const enqueue = step => core.commandQueue.enqueue({
      timeoutMs: STEP_TIMEOUT_MS,
      fullRepaint: true,
      ...step,
      onFail: () => finish(false),
      onFlushed: () => finish(false)
    });
    // The list of `variant` shows with PTT's cursor on a row.
    const listShown = (facts, variant) => {
      const brd = classifyBoardListScreen(facts);
      return !!brd && brd.variant === variant && brd.parked && brd.cursorNum != null ? brd : null;
    };
    // → into a row: the list it opens, or a board note answered first.
    const enter = (index, rounds = 0, keys = KEY_RIGHT) => {
      const level = route.levels[index];
      enqueue({
        keys,
        kind: 'board-route-enter',
        expect: (snap, facts) => {
          if (listShown(facts, level.next)) return { landed: true };
          const note = boardNoteDecision(facts);
          return note.action === 'skip' ? { note } : false;
        },
        onDone: result => {
          if (result.note) return rounds < MAX_NOTE_ROUNDS ? enter(index, rounds + 1, result.note.key) : finish(false);
          if (index + 1 < route.levels.length) pick(index + 1);
          else finish(true);
        }
      });
    };
    // The row's number jump, its name checked. A row moved on its page is
    // picked by its name once; a row not there ends the route.
    const pick = (index, num = route.levels[index].num, moved = false) => {
      const level = route.levels[index];
      enqueue({
        keys: num + '\r',
        kind: 'board-route-pick',
        expect: (snap, facts) => {
          const brd = listShown(facts, level.variant);
          return brd ? { brd, facts } : false;
        },
        onDone: ({ brd, facts }) => {
          if (brd.cursorNum === num && sameName(rowName(facts.rowTexts[facts.curY], level.variant), level.name))
            return enter(index);
          if (moved) return finish(false);
          const row = brd.nums.findIndex((n, r) => n != null && sameName(rowName(facts.rowTexts[r], level.variant), level.name));
          if (row < 0) return finish(false);
          pick(index, brd.nums[row], true);
        }
      });
    };
    if (kind === 'userList') {
      const viewOf = facts => userListViewOfRow((facts && facts.rowTexts && facts.rowTexts[0]) || '');
      const toggle = () => enqueue({
        keys: USER_LIST_TOGGLE,
        kind: 'user-route-view',
        expect: (snap, facts) => viewOf(facts) === route.view,
        onDone: () => finish(true)
      });
      enqueue({
        keys: route.root,
        kind: 'user-route-root',
        expect: (snap, facts) => viewOf(facts) || false,
        onDone: view => (view === route.view ? finish(true) : toggle())
      });
      return true;
    }
    enqueue({
      keys: route.root,
      kind: 'board-route-root',
      expect: (snap, facts) => !!listShown(facts, 'classroot'),
      onDone: () => (route.levels.length ? pick(0) : finish(true))
    });
    return true;
  }
};
