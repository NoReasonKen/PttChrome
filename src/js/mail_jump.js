// The water-ball inbox's new-mail item opens the mailbox list (#325). PTT
// gives only a yes/no new-mail flag (menu.c#redraw_title), so the list is the
// destination, not a mail.
//
// The list opens by Ctrl+Z m (psb.c bbs_global_cmds → ZA 'm' → mail.c#m_read),
// home_dashboard.openMail's keys. ZA works in PTT's lists and menus, a gem
// directory included (gem.c#a_menu_rec takes bbs_global_cmds), not in the
// pager (pmore and gem.c's More_ex dispatch no bbs_global_cmds), so an article
// or a gem item is left for its list first: one ←, which the pager answers
// with the list it was opened from (in the same send from an article; from a
// gem item as a step of its own, checked to show the gem directory). Ctrl+Z
// in a gem directory rests on pttbbs master's gem.c; a mailbox that does not
// appear there is logged as a bug. After the mailbox PTT returns to the main
// menu, not to the page the jump left (ZA quits to the menu).
//
// With easy reading on the phone the mailbox list is a jump page: the page it
// was opened from stays alive under it (NavigationStack.captureMailbox), and
// Back reveals it at once while the app brings PTT back to it by its route,
// as for an article opened by its code (#281): an article by its board and
// code, a board's article list by its board, a gem page by its digest address
// (aid_navigation.backToLayer). That shows the board's full list; search
// results are shown again from there by their search, run again behind their
// revealed layer (list_session repeat-layer-search). A page without such a
// route (results whose search cannot run again, an article whose code is not
// known, a board list reached by PTT's own keys) stays under the mailbox all
// the same: Back reveals it as a page PTT cannot follow, with no retry
// (NavigationStack.mailboxEnded). A board group's list opened from the
// dashboard is reached again by its route from the class root, the online
// user list by Ctrl+Z u (list_route.js). An empty
// mailbox stacks nothing: PTT is brought back by the same route, and results
// or a list ZA reaches stay on screen while it runs (results by their search
// run again there, resume_search_results). A page without a route back
// stays on screen over PTT's main menu, as the page PTT did not follow that a
// Back from the mailbox would reveal (NavigationStack.keepUnrouted).
//
// The home dashboard opens it as its own mailbox button does. The writing
// page is left first through its own cancel (ComposeController.leaveThen):
// the page asks to keep or discard a written text, and keeping on editing
// drops the tap. The mailbox opens from the article or list the page was
// opened from once PTT and the screen are back there.
//
// A tap is refused with the busy hint while another PTT sequence runs.
// Design: docs/message-inbox.md.
import { listRouter } from './list_route';
import { serializedOpHint } from './serialized_op_gate';
import { beginBoardSearchHold, searchGateFacts, submitSerializedSteps } from './article_search';
import { articlePresented } from './article_hold';
import { shownLocalPage } from './input_page';
import { externalOriginAnchor } from './aid_navigation';
import { ZA_MAIL, MAIL_LIST_PRESENT_MS, isHomeScreen, isMailListScreen, isNoMailNotice } from './home_dashboard';
import { recordFor } from './reading_record';
import { boardNameFromKey, isGemListKey, sameBoard } from './screen_titles';
import { reportBug } from './bug_event';
import { resumeSearchResults } from './resume_search_results';
import { captureSearchResultAnchor } from './search_result_anchor';
import { HINT_ERROR } from './status_hint';
import { SILENCE_MS, TICK_MS } from './ptt_line';

const KEY_LEFT = '\x1b[D';
const HINT_MS = 3000;
// How long the screen may take to come back to the article or list the
// writing page was opened from, after the page was left: past the end of a
// command PTT does not answer.
export const LEAVE_SETTLE_MS = SILENCE_MS + TICK_MS;
const LEAVE_POLL_MS = 50;
// The dashboard's own hints for the same outcomes (home_dashboard.openMail).
const BUSY_HINT = '指令處理中，請稍候再試';
const FAIL_HINT = '開不了信箱';
const EMPTY_HINT = '信箱裡沒有信';
// PTT's page states (term_buf): the main menu, a list, the pager.
const MENU_PAGE = 1;
const LIST_PAGE = 2;
const ARTICLE_PAGE = 3;

function hint(core, text, level) {
  if (text) core?.view?.flashListHint?.(text, HINT_MS, level);
}

// Another operation drives PTT, or a page change is still under way.
export function mailJumpBusy(core) {
  const busy = serializedOpHint(core);
  if (busy) return busy;
  if (core.navigationStack?.handingOff || core.articleGestures?.holdsInput?.()) return BUSY_HINT;
  if (core.boardSearchHold?.holding) return BUSY_HINT;
  // A dashboard held after an open PTT lost brings PTT back itself.
  const home = core.homeDashboard;
  if (home?.passesFavorites?.() && !home.restsHeld?.()) return BUSY_HINT;
  return null;
}

const readingMail = (core) => !!core.easyReading?._readingMail?.();

const mailboxShown = (core) => core.buf.pageState === LIST_PAGE && !!core.listSession?.isMailList?.();

// The route back to the easy-reading article on screen: its board and code
// (the article's URL line, or the jump that reached it). Null for a mail, or
// an article whose code is not known.
export function articleOrigin(core, bookmark) {
  if (!articlePresented(core) || readingMail(core)) return null;
  const board = core.aidNavigation?.readingBoard?.();
  const post = core.aidNavigation?.currentPostAid?.();
  if (!board || !post?.aid || !sameBoard(post.board, board)) return null;
  const lineIndex = bookmark?.article?.lineIndex;
  return { kind: 'aid', board: post.board, aid: post.aid, lineIndex: lineIndex == null ? null : lineIndex, label: '#' + post.aid };
}

// The route back to the easy-reading article list on screen: its board,
// which shows its full list. With `left`, the page
// NavigationStack.captureMailbox kept, the route is that page's alone: a
// list its caption proves the board's full list (the reading record's list
// may not know its mode), or results whose search can run again there behind
// their layer. Without it, the reading record's full list. Null otherwise.
export function listOrigin(bookmark, left) {
  if (!left) return externalOriginAnchor(bookmark, null);
  if (left.fullList) {
    const board = boardNameFromKey(left.board);
    if (!board) return null;
    // The record restores the list's viewport when it is that list's.
    const rec = bookmark?.list;
    const list = rec && rec.mode !== 'select' && sameBoard(rec.board, left.board) ? rec : null;
    return { kind: 'board', board, aid: null, lineIndex: null, label: board + ' 看板', list };
  }
  const search = left.layer?.listPage?.search;
  if (!search || !sameBoard(search.board, left.board)) return null;
  return { kind: 'board', board: search.board, aid: null, lineIndex: null, label: search.board + ' 看板', list: null };
}

// The tap on the new-mail item. Returns whether it was taken (the inbox
// closes its panel); a refused tap shows why.
export function openMailbox(core) {
  if (!core) return false;
  const compose = core.composeController;
  if (compose?.shown) {
    if (compose.mode === 'writing' && compose.leaveThen(() => openAfterLeave(core))) return true;
    hint(core, mailJumpBusy(core) || BUSY_HINT);
    return false;
  }
  return openFromScreen(core);
}

// The writing page has closed: once PTT and the screen are back on the page
// it was opened from (no operation left over it), the mailbox opens from
// there. Past LEAVE_SETTLE_MS it is tried from whatever is shown.
function openAfterLeave(core) {
  const until = Date.now() + LEAVE_SETTLE_MS;
  const check = () => {
    if (settled(core) || Date.now() >= until) return void openFromScreen(core);
    setTimeout(check, LEAVE_POLL_MS);
  };
  setTimeout(check);
}

function settled(core) {
  if (mailJumpBusy(core) || core.articleHold?.holding || core.composeController?.shown) return false;
  if (core.commandQueue && !core.commandQueue.idle) return false;
  if (core.buf._settleTimer) return false;
  const ls = core.listSession;
  return articlePresented(core) || (ls?.state === 'active' && ls._renderMode === 'buffer');
}

// The mailbox list from the page shown now.
export function openFromScreen(core) {
  const busy = mailJumpBusy(core);
  if (busy) {
    hint(core, busy);
    return false;
  }
  const home = core.homeDashboard;
  if (home?.state?.visible) return home.openMail() !== false;
  // Already in the mailbox: the list is shown, or a mail read from it, whose
  // Back goes to the list.
  if (mailboxShown(core)) return true;
  // From a page the app holds itself (#546), over whatever PTT shows.
  const local = shownLocalPage(core);
  if (local)
    return local.leaveFor(page => jump(core, false, page), { capture: () => core.articleGestures?.captureMailboxLayer?.() });
  if (readingMail(core)) return core.sendNavKeyAsUser?.('ArrowLeft') !== false;
  const pageState = core.buf.pageState;
  const facts = searchGateFacts(core);
  // A prompt or a screen ZA does not answer on: nothing is sent.
  if (![MENU_PAGE, LIST_PAGE, ARTICLE_PAGE].includes(pageState) || !facts || facts.inputField) {
    hint(core, FAIL_HINT, HINT_ERROR);
    return false;
  }
  return jump(core, pageState === ARTICLE_PAGE);
}

// `page`: the page left when the app holds it itself (LocalPage#leaveFor).
function jump(core, fromArticle, page = null) {
  const record = recordFor(core);
  let bookmark = record.begin('mail-jump');
  const finish = (outcome) => {
    if (bookmark) record.end(bookmark, outcome);
    bookmark = null;
  };
  const gestures = core.articleGestures;
  const dropLeft = () => {
    if (left) gestures.dropPendingLayer();
    left = null;
  };
  let left = null;
  let origin = null;
  let search = null;
  let position = null;
  if (page) ({ left, origin } = page.from);
  else if (fromArticle) {
    // A gem item (#325) has no code of its own on its board: it is reached
    // again through its digest address (NavigationStack.gemOrigin).
    origin = articleOrigin(core, bookmark) ||
      (core.listSession?.gemArticleShown?.() ? core.navigationStack?.gemOrigin?.() || null : null);
    left = gestures?.captureMailboxLayer?.() || null;
  } else {
    left = gestures?.captureMailboxLayer?.() || null;
    // A board group's list: its route from the class root (list_route). A
    // list that cannot prove it is the board's full list has none.
    origin = left?.noRoute ? null : left?.listRoute || listOrigin(bookmark, left);
    // Results: an empty mailbox gives them back by their search,
    // run again on the board's full list, at the position the reader left.
    if (origin?.kind === 'board' && left?.layer?.listPage?.search) {
      search = left.layer.listPage.search;
      position = captureSearchResultAnchor(core.buf, bookmark?.list);
    }
  }
  // PTT's screens on the way are not drawn: the page stays until the mailbox
  // list is presented (or the main menu is back).
  const hold = beginBoardSearchHold(core);
  // The article is left through its list (←): PTT draws that list before the
  // mailbox, and the list session takes it back. It is no page of this jump,
  // so it stays under the article until PTT shows the mailbox.
  hold.overArticle = fromArticle;
  // Before PTT showed the mailbox, an article left stays on screen, held as
  // after any failed run over an article (aid_navigation._fail): its message,
  // and pull to refresh. PTT's list under it is not shown.
  const fail = () => {
    stopWatch();
    dropLeft();
    const holdArticle = hold.overArticle && !!core.articleHold?.hold;
    if (holdArticle)
      core.articleHold.hold({ source: 'mailJump', reason: 'mailboxNotShown', text: FAIL_HINT + '，重新整理以重試。' });
    hold.release();
    finish('fail');
    if (!holdArticle) hint(core, FAIL_HINT, HINT_ERROR);
    page?.ended({ ok: false });
  };
  // PTT shows the mailbox list: easy reading presents it in the settle that
  // brought it, and it slides in over the page left (ArticleGestures
  // .landMailbox). One it does not present fails within MAIL_LIST_PRESENT_MS.
  let watch = null;
  const listShown = () => {
    if (watch == null) return;
    const ls = core.listSession;
    if (ls?.state === 'active' && ls._renderMode === 'buffer' && ls.isMailList?.()) {
      stopWatch();
      finish('done');
    }
  };
  const onSettled = () => queueMicrotask(listShown);
  function stopWatch() {
    clearTimeout(watch);
    watch = null;
    core.buf.removeEventListener?.('screenSettled', onSettled);
  }
  const awaitList = () => {
    core.buf.addEventListener?.('screenSettled', onSettled);
    watch = setTimeout(fail, MAIL_LIST_PRESENT_MS);
    queueMicrotask(listShown);
  };
  // An empty mailbox (mail.c#m_read's vmsg over the main menu): a space
  // clears it, and the page left is reached again by its route. Results
  // stay on screen (the hold) while PTT runs their search again on
  // the board's full list; the list then takes PTT's results over. A gem
  // page (#325) stays on screen the same way while PTT goes to the board,
  // Tab and the directories of its digest address (PageRoute.bring).
  // A page with no route back stays where it is (ArticleGestures
  // .keepUnrouted) once PTT's notice is cleared: the layer a Back from the
  // mailbox would reveal, one PTT did not follow, sending nothing. Without
  // its layer an article stays held as when PTT does not show the mailbox
  // (fail). Returns whether the page stayed.
  const keepUnrouted = () => {
    if (left && gestures.keepUnrouted(left, 'mailJump_emptyNoRoute')) {
      left = null;
      hold.release();
      return true;
    }
    dropLeft();
    if (!hold.overArticle || !core.articleHold?.hold) return false;
    core.articleHold.hold({
      source: 'mailJump', reason: 'emptyMailboxNoRoute', message: 'mailJump_emptyNotReturned', bug: false
    });
    hold.release();
    return true;
  };
  const empty = () => {
    if (origin) dropLeft();
    // The article stays held over PTT's main menu until that is decided.
    if (fromArticle && !origin) hold.overArticle = true;
    // A list ZA reaches (a board group's, the online user list) by its keys.
    const routed = origin?.kind === 'boardList' || origin?.kind === 'userList';
    const gemPage = origin?.kind === 'gem';
    if (search || routed || gemPage) hold.opened();
    const backThen = (ended) => (routed ? listRouter(core).run(origin, ended) : core.aidNavigation?.back(ended, { origin }));
    const again = () => {
      const landed = () => hold.land({});
      const started = backThen(result => {
        if (!result?.ok) return landed();
        resumeSearchResults(core, search, landed, position);
      });
      if (!started) hold.release();
    };
    core.commandQueue.enqueue({
      keys: ' ',
      kind: 'mail-jump-empty',
      expect: (snap, facts) => !isNoMailNotice(facts) && (isHomeScreen(facts) || core.buf.pageState === MENU_PAGE),
      onDone: () => {
        finish('done');
        if (!origin && keepUnrouted()) return;
        hint(core, EMPTY_HINT);
        if (search) return again();
        if (routed || gemPage) {
          if (!backThen(() => hold.land({}))) hold.land({});
          return;
        }
        hold.land({});
        if (origin) backThen(page && (() => page.ended({ ok: false })));
      },
      onFail: fail,
      onFlushed: fail
    });
  };
  // Ctrl+Z m where PTT shows a list or a menu, a gem directory included
  // (#325); from the pager, after the one ← to the list it was opened from.
  // gem.c's pager is left by a ← of its own, checked to show the gem
  // directory the item was read from before Ctrl+Z m goes out.
  const gemItem = fromArticle && !!core.listSession?.gemArticleShown?.();
  // Ctrl+Z m in a gem directory (from one, or from an item once ← showed
  // it): pttbbs master's gem.c#a_menu_rec takes it, the production server is
  // not proven to, so PTT answering it with no mailbox is logged.
  const inGemDirectory = gemItem || (!fromArticle && !!core.listSession?.isGemList?.());
  const leaveGemItem = {
    keys: KEY_LEFT,
    kind: 'mail-jump-leave',
    expect: (snap, facts) => facts?.kind === 'clean-list' && isGemListKey(facts.boardName),
    onFail: fail,
    onFlushed: fail
  };
  const steps = [
    ...(gemItem ? [leaveGemItem] : []),
    {
      keys: (fromArticle && !gemItem ? KEY_LEFT : '') + ZA_MAIL,
      kind: 'mail-jump',
      expect: (snap, facts) => (isNoMailNotice(facts) ? { empty: true } : isMailListScreen(facts)),
      onDone: (result) => {
        hold.overArticle = false;
        if (result && result.empty) return empty();
        if (left) gestures.mailboxEnded(left, origin);
        hold.land({});
        // The list under the page was held for this jump (LocalPage#giveWay): it takes
        // over the mailbox as the list it is.
        if (page) recordFor(core).releaseExternal({ landed: true });
        awaitList();
      },
      onFail: () => {
        if (inGemDirectory) reportBug(core, 'mailJump', 'gemDirectoryMailboxNotShown', {});
        fail();
      },
      onFlushed: fail
    }
  ];
  const sent = submitSerializedSteps(core, steps, { kind: 'mail-jump' });
  if (!sent) {
    dropLeft();
    hold.release();
    finish('cancel');
    hint(core, serializedOpHint(core) || BUSY_HINT);
  }
  return sent;
}
