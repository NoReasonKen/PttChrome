// The page stack of mobile easy reading (#25, #28, #31, #49). A page opened
// from the shown page is stacked on it, and that page stays alive underneath as
// a live layer: an article list under its article, the home dashboard or a
// board list under the board's article list, an article under the results of
// an article shortcut search started from it, an article list under the
// results of a list search made from it (#303). Back reveals the layer, PTT's
// real Back is sent through the usual path, and once the owning session has
// presented the real page and the reader is idle, the real page takes over at
// the layer's reading position. A Back made meanwhile reveals the next lower
// page at once, and PTT follows the Backs in order (#125).
//
// ArticleGestures owns the surfaces that slide away; this module owns the
// stack and the layers; a handoff is its own object (stack_handoff.js), and a
// deleted source kept shown is another (stack_kept_source.js).
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { MAIL_LIST_KEY, USER_LIST_KEY, gemBoardOfKey, gemTitleOfKey, isGemListKey, sameBoard } from './screen_titles';
import {
  createPageStack, pushPage, popPage, revealTarget, withLayer, backPastRevealed, spendsLayer, pageShown, PAGE,
  withArticleCode,
  withAddress,
  NO_ROUTE_BACK
} from './page_stack';
import { ADDRESS, articleListAddress, homeAddress } from './page_address';
import { listScreenPageHolding, shownLocalPage } from './input_page';
import { postedAt } from './article_position';
import { gemTitleText } from './gem_list';
import { StackListLayer } from './stack_list_layer';
import { boardListRouteOf, listRouter, userListRoute } from './list_route';
import { StackHomeLayer } from './stack_home_layer';
import { StackArticleLayer } from './stack_article_layer';
import { EMPTY_TOOLBAR_CONTEXT } from './mobile_toolbar';
import { commentBarEnabled } from './comment_bar';
import { i18n } from './i18n';
import { STACK_NOTICE_MS } from './stack_layer';
import { searchGateFacts } from './article_search';
import { Handoff, articleBoard, listBoard, openArticleKey } from './stack_handoff';
import { KeptSource } from './stack_kept_source';
import { isSearchResultsFrame, isFullBoardListFrame } from './search_results_screen';
import { readSearchResultsContext } from './search_results_context';

function countNodes(root) {
  let n = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
  while (walker.nextNode()) n++;
  return n;
}

// Whether the article posted at `time` was posted before the one posted at
// `than`, or null when that is unknown. A list lists articles as posted.
export function postedBefore(time, than) {
  const a = postedAt(time);
  const b = postedAt(than);
  return a == null || b == null || a === b ? null : a < b;
}

// The board of the article list `revealed` (NavigationStack._revealIn's)
// shows, or null. A list over a list of another key, as a gem directory
// over the board's list or its parent (#325), expects that list on Back.
export function revealedListBoard(revealed) {
  return revealed?.page.kind === PAGE.ARTICLE_LIST ? revealed.page.board || null : null;
}

// A page left with no route back (#325): PTT is never brought to it, not even
// by the address its kind would have (an article list that cannot prove it
// is the board's full list), so a Back to it stalls with the no-retry message.
const unrouted = page => ({ ...page, jumpBack: NO_ROUTE_BACK, address: null });

// The page of the stack a captured page is, before anything stacks on it. A
// page the app holds itself (#546) names what it shows and where PTT rests.
const pageOf = ({ kind, board, id, doc, rest }) => ({ kind, board, id, ...(doc && { doc, rest }) });

export class NavigationStack {
  constructor(core) {
    this.core = core;
    this.stack = createPageStack();
    // The live layer of each page that has one, with what the reveal shows of
    // it (title, App Bar), by depth in the stack.
    this.captured = [];
    this.pending = null;
    // The Handoff while Back is answered, or null.
    this.handoff = null;
    // A deleted source article kept shown over its board list (#121): a
    // KeptSource, or null.
    this.gone = null;
    // Set by the same-thread jump that sends `=`: the next move in place lands
    // on the first article of the thread, not on the nearest one.
    this.firstInThread = false;
    // The current page's address when the connection closed (currentAddress).
    this.closedAddress = null;
    // The reader's key for another article in place of the one shown went out
    // (leavingInPlace), and PTT has not shown it yet.
    this.inPlace = false;
    // How the article being opened is opened (articleOpened), until PTT shows
    // it, or null.
    this.opensByCode = null;
    // The identities of the articles opened by their code, for when the stack
    // that records it on their page is gone (`byCode`).
    this.codeOpened = new Set();
  }

  _top() {
    return this.stack.pages[this.stack.pages.length - 1] || null;
  }

  // An entry is about to be opened from the shown page of `kind`, the page
  // that a Back from it may reveal. `ms`: how long the layer took to render.
  // `render` makes the live layer, timed for the debug recording; `id`: an
  // article's identity.
  _capture(kind, board, render, id) {
    this.dropPending();
    const t = performance.now();
    const layer = render();
    const ms = performance.now() - t;
    if (!layer) return;
    this.pending = this._pageLeft(kind, board, layer, id);
    this._diagCost(kind, layer.el, ms, this.pending);
  }

  // A page shown now, with what its reveal shows of it.
  _pageLeft(kind, board, layer, id) {
    const title = document.querySelector('#mobileAppBar .mobileAppBarTitle')?.textContent || board;
    const toolbar = this.core._screenContext;
    return { kind, board, id, layer, appBar: toolbar?.appBar, toolbar, title };
  }

  // The article shown, for a route of its own that covers it and may leave it
  // on screen (keepApart, keepCurrent): the cover becomes its `layer` then.
  // Null where no live layer is kept.
  articleShown() {
    const page = this._articlePage();
    if (!this.core.mobile || !page.id || !easyReadingOn(readValuesWithDefault())) return null;
    const left = this._pageLeft(PAGE.ARTICLE, page.board, null, page.id);
    if (page.aid) this.notePost(left, { board: page.board, aid: page.aid });
    return left;
  }

  // A debug recording keeps what each live layer costs on the device (#48):
  // its nodes and render time, the nodes of every live layer, the page's own
  // nodes and the JS heap where the browser reports it. Nodes are counted in a
  // later task, once the home dashboard's React render has run; `renderMs`
  // is the synchronous part.
  _diagCost(kind, el, ms, holder) {
    const rec = this.core.debugRecorder;
    if (!rec?.isRecording) return;
    setTimeout(() => {
      const nodes = countNodes(el);
      if (holder) holder.nodes = nodes;
      const memory = performance.memory;
      rec.log('stack.layerCost', {
        kind, nodes, renderMs: Math.round(ms * 10) / 10, depth: this.stack.pages.length,
        liveLayers: this.captured.filter(Boolean).length,
        liveLayerNodes: this.captured.reduce((n, lower) => n + (lower?.nodes || 0), 0),
        pageNodes: countNodes(document.body), heapKB: memory ? Math.round(memory.usedJSHeapSize / 1024) : null
      });
    }, 100);
  }

  // What became of an action made with no handoff, for debug recordings: run
  // at once, or dropped and why. A handoff logs its own (Handoff.diagAction).
  _diagAction(outcome, info) {
    const rec = this.core.debugRecorder;
    if (!rec?.isRecording) return;
    rec.log('stack.action', { outcome, ms: null, presented: false, ...info });
  }

  // The legacy caption is also an ordinary list's; it means results only after
  _showsSearchResults() {
    const core = this.core;
    const board = listBoard(core);
    const facts = searchGateFacts(core);
    const context = board && readSearchResultsContext(core, board);
    return !!board && !!facts && isSearchResultsFrame(facts, board, !!context);
  }

  // The article list shown, as a page of the stack.
  _listShown(board) {
    return { kind: PAGE.ARTICLE_LIST, board, results: this._showsSearchResults() };
  }

  // An article is about to be opened from the shown article list, search
  // results included (#33). `fullList`: PTT's caption proves it the board's
  // full list (#86); a list that cannot prove it, such as one with the legacy
  // caption every list shares, is not.
  captureList() {
    const core = this.core;
    const board = listBoard(core);
    if (!core.mobile || !board) return this.dropPending();
    const fullList = isFullBoardListFrame(searchGateFacts(core), board);
    // The layer keeps the list session's page: the real list takes it over
    // again on Back (#127), so a list without one keeps no layer.
    const session = core.listSession?.listPage?.();
    if (!session) return this.dropPending();
    this._capture(PAGE.ARTICLE_LIST, board, () => StackListLayer.capture(core.view, 'article', session));
    if (this.pending) this.pending.fullList = fullList;
    // A gem directory (#325) keeps the row opened from it, its title and
    // number: the page over it is addressed by that title (_gemOf).
    if (this.pending && isGemListKey(board)) this.pending.gemPick = core.listSession?.selectedGemRow?.() || null;
    return this.pending;
  }

  // The list captured (captureList), as it stands now: the reader may have scrolled
  // it while PTT was asked. Returns the captured page, or null.
  captureListAgain() {
    const { pending, core } = this;
    if (pending?.kind !== PAGE.ARTICLE_LIST) return null;
    const layer = StackListLayer.capture(core.view, 'article', pending.layer.listPage.session);
    if (layer) {
      pending.layer.destroy();
      pending.layer = layer;
    }
    return pending;
  }

  // A list search is about to go out from the shown easy-reading article list
  // (#303): `/`, `a`, `Z` and the filters (#298), from the full list or as a
  // condition added to results. The list stays alive under the results, at
  // its reading position and selection. Returns the captured page, or null;
  // the search ends it with searchEnded. A shortcut search starts from an
  // article, and the digest and a board jump are no searches: none comes
  // here (the digest has captureDigest).
  // Shortcut search results are results like any other: a condition added to
  // them stacks over them, and they keep their route back to their source
  // article below (#49, #83).
  captureSearch() {
    const pending = this._captureShownList();
    if (pending) pending.search = true;
    return pending;
  }

  // The shown easy-reading article list, captured as the page about to be
  // left for another state of it, its results, or for the digest over it.
  _captureShownList() {
    const core = this.core;
    const board = listBoard(core);
    if (!core.mobile || !board || this.handoff || core.buf.pageState !== 2) return null;
    const session = core.listSession?.listPage?.();
    if (!session) return null;
    const results = this._showsSearchResults();
    this._capture(PAGE.ARTICLE_LIST, board, () => StackListLayer.capture(core.view, 'article', session));
    if (!this.pending) return null;
    this.pending.results = results;
    return this.pending;
  }

  // Tab is about to open the board's digest from the shown easy-reading
  // article list, its full list or search results (#325): the list stays
  // alive under the digest, at its reading position and selection. Returns
  // the captured page, or null; the Tab ends it with gemEntered or, when
  // there is no digest or it failed, searchEnded.
  captureDigest() {
    return this._captureShownList();
  }

  // PTT shows the board's digest in its gem area (#325) for the Tab
  // `captured` (captureDigest's page, or null) was sent for: the digest is a
  // page of its own, a gem directory, which stacks over the list kept for it
  // once the list session presents it (gemLanding).
  gemEntered(captured) {
    if (!captured || this.pending !== captured || this.handoff) return;
    Object.assign(captured, { toGem: true, landed: true });
  }

  // PTT opened the gem directory tapped in the shown one (#325), titled
  // `title` on its row: the directory left, captured as the open began
  // (captureList), stacks under it.
  gemDirectoryEntered(title) {
    const pending = this.pending;
    if (pending?.kind === PAGE.ARTICLE_LIST && !pending.jump && isGemListKey(pending.board))
      Object.assign(pending, { gemDir: true, openedTitle: title || '' });
  }

  // The captured list the gem directory presented now stacks over, or null:
  // the digest over the board's list it was entered from, a directory over
  // its parent.
  gemLanding() {
    const pending = this.pending;
    const board = listBoard(this.core);
    if (this.handoff || !pending || !board || !isGemListKey(board)) return null;
    if (pending.toGem && pending.landed) return sameBoard(gemBoardOfKey(board), pending.board) ? pending : null;
    // Set once PTT showed the directory: the next gem list presented is it.
    if (pending.gemDir) return pending;
    return null;
  }

  // The search `captured` was made for ended (a null capture, a search that
  // kept no list, is ignored): `resultsLanded`, the list presents them next
  // (searchLanding); otherwise it found nothing, was refused or failed, and
  // pushes nothing.
  searchEnded(captured, resultsLanded) {
    if (!captured || this.pending !== captured) return;
    if (resultsLanded) captured.landed = true;
    else this.dropPending();
  }

  // The captured list a list presented now pushes its results over, or null.
  searchLanding() {
    const pending = this.pending;
    const board = listBoard(this.core);
    if (!pending?.search || !pending.landed || this.handoff) return null;
    return board && sameBoard(pending.board, board) && this._showsSearchResults() ? pending : null;
  }

  // An article shortcut search is about to start from the shown article
  // (#49): the article stays alive under its results. Returns the captured
  // page, or null. Its post (board and AID) is kept when the article shows
  // its URL, so Share on the revealed article needs nothing of PTT.
  captureArticle() {
    const page = this._articlePage();
    if (!this.core.mobile || !page.id) {
      this.dropPending();
      return null;
    }
    this._capture(PAGE.ARTICLE, page.board, () => StackArticleLayer.capture(this.core.view), page.id);
    if (!this.pending) return null;
    this.notePost(this.pending, this.core.aidNavigation?.findLocalPostAid?.());
    return this.pending;
  }

  // A page the app holds itself (#546) is about to be left for a page opened
  // from it. Returns the captured page, or null.
  captureLocal() {
    const local = shownLocalPage(this.core);
    const page = local?.localPage();
    if (!this.core.mobile || !page) {
      this.dropPending();
      return null;
    }
    this._capture(PAGE.LOCAL, page.board, () => local.captureLayer());
    if (!this.pending) return null;
    return Object.assign(this.pending, { doc: page.doc, rest: page.rest });
  }

  // The page the app holds itself, asked for from the shown article list, shows.
  enterLocal({ kind, doc, board, rest }) {
    this._enter({ kind, doc, board, rest },
      pending => pending.kind === PAGE.ARTICLE_LIST && !pending.jump && sameBoard(pending.board, board));
  }

  // Once the target article opens, keep the source page with the verified
  // route back to it. Without that route the capture is discarded.
  jumpLanded(captured, origin, beforeEnter) {
    if (!captured || this.pending !== captured) return;
    if (captured.missedOn) return this._jumpMissedLanded(captured, origin, beforeEnter);
    // A gem item (#325) shows the post it copies under that post's own key:
    // the post its 到原文 opens is another page all the same.
    if (!origin || (origin.kind !== 'gem' && this._articlePage().id === captured.id)) return this.dropPending();
    captured.jumpBack = origin;
    // The article was not opened from the list left (#478): the row the list
    // shows selected stays as the reader saw it.
    captured.layer?.notOpened?.();
    beforeEnter?.();
    this.update();
    return true;
  }

  // The jump by code from `captured` found no such article (#461): PTT closed
  // its message box and shows `board`'s article list, which list easy
  // reading presents. The list stacks over `captured` once the jump ends
  // (jumpLanded), with the verified route back to it.
  jumpMissed(captured, board) {
    if (captured && this.pending === captured && board) captured.missedOn = board;
  }

  _jumpMissedLanded(captured, origin, beforeEnter) {
    const board = listBoard(this.core);
    if (!origin || this.core.buf.pageState !== 2 || !sameBoard(board, captured.missedOn)) return this.dropPending();
    captured.jumpBack = origin;
    // A list left for another list read none of its rows: the row it shows
    // selected stays as the reader saw it.
    captured.layer?.notOpened?.();
    beforeEnter?.();
    this._enter({ ...this._listShown(board), jumped: true }, pending => pending === captured);
    return true;
  }

  // The jump by code the reader made from `captured`, the page shown, found
  // no such article (#461): PTT closed its message box and shows `board`'s
  // article list, which the reader is not shown. The page stays shown in its
  // own place, as if Back had revealed it from that list (keepCurrent), and
  // `send(jumpBack, revealed)` brings PTT back to it by `origin`, the jump's
  // verified route back, under begin's handoff: what the reader does
  // meanwhile runs once PTT is back, and a route PTT does not follow leaves
  // the page as one PTT did not follow, with its message and pull to retry.
  // The other options are begin's. Returns whether the page stays.
  keepMissed(captured, board, origin, options) {
    if (!origin) return false;
    return this.keepShown(captured, {
      ...options, board, jumpBack: origin,
      standIn: { kind: PAGE.ARTICLE_LIST, board, jumped: true, kept: true }
    });
  }

  // What the reader asked for from `captured`, the page shown, opened no page
  // (#461, #546): the page stays shown in its own place, as if Back had
  // revealed it from `standIn`, a page of the kind and `board` PTT is on that
  // goes when the handoff ends. `jumpBack`: the way back of a jump, which
  // `send` is given; without it the page is the one PTT's own Back leads to.
  // The other options are begin's. Returns whether the page stays.
  keepShown(captured, { board, standIn, jumpBack = null, present, send, waitFor, follow, reveal, finish, hint, cover, bring }) {
    const core = this.core;
    if (!captured?.layer || this.pending !== captured || this.handoff || !board) return false;
    if (jumpBack) captured.jumpBack = jumpBack;
    // None of its rows was read.
    captured.layer.notOpened?.();
    this._enter(standIn, pending => pending === captured);
    const revealed = this._revealIn(this.stack);
    if (!revealed) {
      this._discard();
      return false;
    }
    present(revealed.layer, revealed.title, revealed.appBar);
    const h = this.handoff = new Handoff(core, revealed, {
      level: standIn.kind, board: revealedListBoard(revealed) || jumpBack?.board || board, left: board,
      end: how => this.handoff === h && this._end(how), follow, reveal, finish, hint, cover, bring
    });
    return this._startHandoff(h, { send, waitFor }, () => {
      finish();
      this._discard();
    });
  }

  // Starts the handoff `h`, which `send`, `waitFor` (begin) or, for a page
  // `routed`, its address brings PTT after. Returns whether its Back is under
  // way; when it is not, the handoff goes and `undo` puts back the rest.
  _startHandoff(h, { send, waitFor = null, routed = false }, undo) {
    const leave = () => send(h.jumpBack, !!h.layer && !h.legs.length);
    let sent = false;
    try {
      sent = h.start(() => {
        if (!waitFor) return routed ? h.bringFirst() : leave();
        h.routed = routed;
        h.waitFor(waitFor, leave);
        return true;
      });
    } finally {
      if (!sent) {
        if (this.handoff === h) this.handoff = null;
        undo();
      }
    }
    if (sent) this.core.commentBar?.refresh();
    return sent;
  }

  // The inbox's new-mail item opens the mailbox from the shown page (#325):
  // an easy-reading article, or a board's article list. The route back to a
  // list is its board, which shows the full list; search results come back
  // from there by their search run again behind their layer (list_session
  // repeat-layer-search). A list whose search cannot run again is no lower
  // page. The page stays alive under the mailbox list,
  // once PTT shows it and the route back is known (mailboxEnded). Returns
  // the captured page, or null.
  captureMailbox() {
    if (this.handoff || !this._stacksBoards() || sameBoard(listBoard(this.core), MAIL_LIST_KEY)) return null;
    const captured = shownLocalPage(this.core) ? this.captureLocal()
      : this.captureShownList() || (this.core.buf.pageState === 3 ? this.captureArticle() : null);
    return captured && Object.assign(captured, { jump: true, toMailbox: true });
  }

  // The easy-reading list shown, an article list or a board list, captured as
  // the page a jump leaves, with the way back to it (`listRoute`) where it is
  // no board's full list. Returns the captured page, or null.
  captureShownList() {
    const core = this.core;
    if (this.handoff || !this._stacksBoards() || shownLocalPage(core)) return null;
    const bl = core.boardListSession;
    if (bl?.state === 'active' && bl._renderMode === 'buffer') return this._captureShownBoardList(bl);
    if (core.buf.pageState !== 2 || listBoard(core) == null) return null;
    // A gem directory (#325) is reached again by its page address
    // (gemOrigin): taken before the capture, while it is the top of the stack.
    const gem = isGemListKey(listBoard(core)) ? this.gemOrigin() : null;
    const captured = this.captureList();
    if (!captured) return null;
    captured.jump = true;
    // A page with no way back (a gem page without an address, results whose
    // search cannot run again, a user list whose view is unknown) stays all
    // the same: Back reveals it as a page PTT cannot follow (mailboxEnded).
    if (isGemListKey(captured.board)) return gem ? Object.assign(captured, { listRoute: gem }) : captured;
    // The online user list (#199) is reached again by Ctrl+Z u (list_route.js).
    if (captured.board === USER_LIST_KEY) {
      const route = userListRoute(core.listSession?.userListView?.(), captured.board);
      return route ? Object.assign(captured, { listRoute: route }) : captured;
    }
    // A list whose caption cannot prove it is the board's full list (the
    // legacy caption every list shares), and no search results to run again:
    // its board would show the full list, maybe not the one left.
    if (!captured.fullList && !captured.layer?.listPage?.search) captured.noRoute = true;
    return captured;
  }

  // A board search was opened from the easy-reading list shown: the list, kept
  // only for a PTT lost on that search (keepLost). The next list presented, the
  // board's or this one again, lets it go (_enterList).
  captureSearched() {
    const captured = this.captureShownList();
    return captured && Object.assign(captured, { jump: false, searched: true });
  }

  // The title of the gem directory on top of the stack (#325) when it is the
  // gem list shown, or '': the title PTT's title row hides under 你有新信件,
  // from its key or the row it was opened from.
  shownGemTitle() {
    const top = this._top();
    const board = listBoard(this.core);
    if (top?.kind !== PAGE.ARTICLE_LIST || !isGemListKey(top.board) || !sameBoard(top.board, board)) return '';
    return gemTitleText(gemTitleOfKey(top.board)) || top.gemTitle || '';
  }

  // The way back to the gem page on top of the stack (#325) for a jump from
  // it, or null: its digest address (page_address.js), which PageRoute.bring
  // brings PTT to. A gem page reached otherwise (an item read by f/b) has
  // none.
  gemOrigin() {
    const address = this._top()?.address;
    if (address?.kind !== ADDRESS.DIGEST) return null;
    return { kind: 'gem', board: address.board, address, aid: null, lineIndex: null, label: address.board };
  }

  // The digest address parts (page_address.digestAddress) of a gem page
  // entered from `pending`, the page captured under it, or null. The digest
  // over the board's list it was entered from is the root; a directory or an
  // item opened from a gem directory with an address adds the title of the
  // row it was opened from, with that row's number as a hint.
  _gemOf(page, pending, below) {
    // A jump's page (to the post an item copies) is no page of the digest.
    if (pending.jump) return null;
    if (pending.toGem && page.kind === PAGE.ARTICLE_LIST && isGemListKey(page.board)) {
      const board = gemBoardOfKey(page.board);
      return board ? { board, path: [], item: null, hints: { path: [] } } : null;
    }
    const parent = below?.gem;
    const pick = pending.gemPick;
    if (!parent || parent.item != null || !pick?.title || !isGemListKey(pending.board)) return null;
    if (page.kind === PAGE.ARTICLE_LIST && pending.gemDir && pick.dir)
      return { ...parent, path: [...parent.path, pick.title], hints: { path: [...parent.hints.path, pick.num] } };
    if (page.kind === PAGE.ARTICLE && !pick.dir)
      return { ...parent, item: pick.title, hints: { path: parent.hints.path, item: pick.num } };
    return null;
  }

  // A board group's list (#229) is reached again by its route from the class
  // root (list_route.js), known from the board lists stacked over the
  // dashboard; the page keeps it as `listRoute`. A list whose chain is not
  // known (reached by PTT's own keys) is kept with no way back (#325).
  _captureShownBoardList(session) {
    const top = this._top();
    const route = top?.kind === PAGE.BOARD_LIST
      ? boardListRouteOf(this.stack.pages, this.captured, session._variant, top.board) : null;
    const board = top?.kind === PAGE.BOARD_LIST ? top.board : null;
    this._capture(PAGE.BOARD_LIST, board, () => StackListLayer.capture(this.core.view, 'board', session.listPage?.()));
    if (!this.pending) return null;
    this.pending.boardListVariant = session._variant;
    return Object.assign(this.pending, { jump: true }, route && { listRoute: route });
  }

  // A route back to the page a jump left could not reach it (#325): PTT's
  // page is the real one, and nothing below is known to be the way back.
  routeMissed() {
    if (this.handoff?.jumpBack) this._end('unexpected');
  }

  // PTT shows the mailbox list the page `captured` (captureMailbox's) was
  // left for: Back from it goes to that page by `origin`. Without a route
  // back the page is kept all the same (#325): Back reveals it and stalls
  // there, as on a page PTT does not follow (begin). Returns whether it is
  // kept.
  mailboxEnded(captured, origin) {
    if (!captured || this.pending !== captured) return false;
    captured.mailboxOrigin = origin || NO_ROUTE_BACK;
    return true;
  }

  // An empty mailbox (#325) answered the jump from the page `captured`
  // (captureMailbox's), which has no route back: PTT is on its main menu.
  // The page stays shown as the layer a Back from the mailbox would reveal
  // (mailboxEnded): one PTT did not follow, with the no-retry message, that
  // sends nothing. A later Back reveals the layers below and brings PTT to
  // each by its address, as after a reconnect (keepCurrent). The page is
  // shown by `present(layer, title, appBar)`, as the mailbox list's Back
  // shows it; `notice`, an i18n key, replaces the stack's not-followed
  // message the page first shows; the other options are begin's.
  // Returns whether the page is kept.
  keepUnrouted(captured, { present, notice, follow, reveal, finish, hint, cover }) {
    const core = this.core;
    if (!captured?.layer || this.pending !== captured || this.handoff) return false;
    let top = this._top();
    // The page left heads the stack, or starts one of its own.
    if (!top || top.kind !== captured.kind || !sameBoard(top.board, captured.board) || top.id !== captured.id) {
      this._discard();
      top = pageOf(captured);
      this.stack = { pages: [top] };
    }
    const n = this.stack.pages.length;
    this.pending = null;
    captured.jumpBack = NO_ROUTE_BACK;
    this.stack = withLayer(this.stack);
    this.stack.pages[n - 1] = unrouted(this.stack.pages[n - 1]);
    this.captured[n - 1]?.layer?.destroy();
    this.captured[n - 1] = captured;
    // The mailbox list the Back would have left: a stand-in that goes when
    // the handoff ends.
    const mailbox = { kind: PAGE.ARTICLE_LIST, board: MAIL_LIST_KEY, kept: true };
    this.stack = { ...this.stack, pages: [...this.stack.pages, mailbox] };
    this._markRouted();
    const revealed = this._revealIn(this.stack);
    if (!revealed) {
      this.captured.length = n - 1;
      captured.layer.destroy();
      this.stack = popPage(this.stack).stack;
      return false;
    }
    present(revealed.layer, revealed.title, revealed.appBar);
    const h = this.handoff = new Handoff(core, revealed, {
      level: mailbox.kind, board: top.board, left: mailbox.board, end: how => this.handoff === h && this._end(how),
      follow, reveal, finish, hint, cover
    });
    h.notice = notice ? i18n(notice) : null;
    h.start(() => h.bringFirst());
    core.commentBar?.refresh();
    return true;
  }

  // What the reader asked for from `captured`, the list shown (a jump by code,
  // a board search), failed with PTT silent or on a screen its steps do not
  // know (#495): the list stays shown in its own place, with the message
  // `notice(refreshes)` gives (whether a refresh can bring PTT back to it), as
  // a page PTT did not follow. What the reader does next brings PTT back to it
  // by its address or its route (Handoff.lost), and so does a Back to each page
  // below. The other options are begin's. Returns whether it stays.
  keepLost(captured, options) {
    if (!captured?.layer || this.pending !== captured || this.handoff) return false;
    // None of its rows was read.
    captured.layer.notOpened?.();
    // A board list's route lands on it as on a page a jump left (landRoute).
    if (captured.listRoute) captured.jumpBack = captured.listRoute;
    else if (captured.noRoute || captured.kind === PAGE.BOARD_LIST) captured.jumpBack = NO_ROUTE_BACK;
    return this.keepApart(captured, options);
  }

  // PTT went on from `captured`, the page shown, and the reader did not
  // (#495, #587): the page stays in its own place, kept apart from PTT, with
  // the message of `notice`. What the reader does next brings PTT back to it
  // first. `failed`, `reason`: Handoff.lost. The other options are begin's.
  // Returns whether it stays.
  keepApart(captured, { present, notice, failed, reason, follow, reveal, finish, hint, cover }) {
    const core = this.core;
    if (!captured?.layer || this.handoff) return false;
    if (this.pending !== captured) this.dropPending();
    this.pending = captured;
    // The page PTT went on to: a stand-in that goes when the handoff ends.
    const left = { kind: PAGE.ARTICLE_LIST, board: captured.board, jumped: true, kept: true };
    this._enter(left, pending => pending === captured);
    this._markRouted();
    const revealed = this._revealIn(this.stack);
    if (!revealed) {
      this._discard();
      return false;
    }
    present(revealed.layer, revealed.title, revealed.appBar);
    const h = this.handoff = new Handoff(core, revealed, {
      level: left.kind, board: revealedListBoard(revealed) || captured.board, left: left.board,
      end: how => this.handoff === h && this._end(how), follow, reveal, finish, hint, cover
    });
    h.start(() => h.lost(notice, { failed, reason }));
    core.commentBar?.refresh();
    return true;
  }

  // The page captured for the mailbox, once list easy reading presents the
  // mailbox list it was left for, or null.
  mailboxLanding() {
    const pending = this.pending;
    if (!pending?.toMailbox || !pending.mailboxOrigin || this.handoff) return null;
    const ls = this.core.listSession;
    const presented = ls?.state === 'active' && ls._renderMode === 'buffer' && !!ls.isMailList?.();
    return presented ? pending : null;
  }

  // The route back to the live page before the jump, or null.
  jumpOriginBelow() {
    if (this.handoff || this.core.buf.pageState !== 3) return null;
    const top = this._top();
    if (!top?.id || top.id !== this._articlePage().id) return null;
    return revealTarget(this.stack)?.jumpBack || null;
  }

  // The post `captured` (a page captureArticle returned) shows, once known.
  notePost(captured, post) {
    if (captured && post?.aid && post.board) captured.post = { board: post.board, aid: post.aid };
  }

  // `board` is about to be opened from the shown home dashboard. Its article
  // list stacks only under article-list easy reading.
  captureHome(board) {
    if (!this._stacksBoard(board)) return this.dropPending();
    this._capture(PAGE.HOME, board, () => StackHomeLayer.capture(this.core));
  }

  // The shown dashboard opens a board list, the board groups' class root
  // (#229): it stays under that list as under a board's article list.
  // `title` names the list's page.
  captureHomeList(title) {
    if (!this._stacksBoards()) return this.dropPending();
    this._capture(PAGE.HOME, title, () => StackHomeLayer.capture(this.core));
    if (this.pending) this.pending.opensList = true;
  }

  // Whether the captured page waits for a board list to be opened over it.
  opensList() {
    return !!this.pending?.opensList;
  }

  // The home search sheet opens over the shown dashboard (#224): the dashboard
  // is copied now, before the sheet's board search replaces the main menu
  // under it with PTT's prompt, and the board is named once it is chosen
  // (nameHome). Returns the captured page, or null.
  holdHome() {
    if (!this.core.homeDashboard?.state.visible || !this._stacksBoards()) return null;
    this._capture(PAGE.HOME, null, () => StackHomeLayer.capture(this.core, true));
    return this.pending;
  }

  // `board` was chosen from the dashboard copied by holdHome, `held`. False
  // when that copy is no longer the pending page.
  nameHome(held, board) {
    if (!held || this.pending !== held || !board) return false;
    held.board = board;
    return true;
  }

  // `board` is about to be opened from the shown board list. `namesBoard`
  // false: the row opened names no board (a class root row shows only its
  // description, #229), so whichever board PTT opens from it stacks over it.
  captureBoardList(board, namesBoard = true) {
    if (!this._stacksBoard(board)) return this.dropPending();
    const page = this.core.boardListSession?.listPage?.();
    this._capture(PAGE.BOARD_LIST, board, () => StackListLayer.capture(this.core.view, 'board', page));
    if (this.pending) {
      this.pending.boardListVariant = this.core.boardListSession?._variant;
      if (!namesBoard) this.pending.anyBoard = true;
    }
  }

  _stacksBoard(board) {
    return !!board && this._stacksBoards();
  }

  // A board's article list stacks over the page it is opened from.
  _stacksBoards() {
    return !!(this.core.mobile && easyReadingOn(readValuesWithDefault()));
  }

  // The open was abandoned: the captured page is no lower page of anything.
  dropPending() {
    this.takePending()?.destroy();
  }

  // The same, but the caller takes over the captured page's layer.
  takePending() {
    const layer = this.pending?.layer || null;
    this.pending = null;
    return layer;
  }

  // Stack the captured page under the page just entered when it is where that
  // page came from; otherwise the entry starts a new base.
  _enter(page, opensFrom, { abandoned = false } = {}) {
    const pending = this.pending;
    this.pending = null;
    this.inPlace = false;
    this._keepRecord();
    if (!pending || !opensFrom(pending)) {
      pending?.layer?.destroy();
      this._discard();
      this.stack = pushPage(createPageStack(), page);
      return;
    }
    let top = this._top();
    // A board list's page names the row it opens, chosen just before.
    if (top?.kind === PAGE.BOARD_LIST && pending.kind === PAGE.BOARD_LIST) {
      top = { ...top, board: pending.board };
      this.stack = { ...this.stack, pages: [...this.stack.pages.slice(0, -1), top] };
    }
    // A list search names whether it was made from results (#303).
    const results = !!pending.search && !!pending.results;
    if (!top || top.kind !== pending.kind || !sameBoard(top.board, pending.board) || top.id !== pending.id ||
        (pending.search && !!top.results !== results)) {
      this._discard();
      this.stack = pushPage(createPageStack(), { ...pageOf(pending), ...(results && { results }) });
    }
    const depth = this.stack.pages.length - 1;
    this.stack = withLayer(this.stack);
    // The captured article's code, proved after it was stacked: its address.
    // A gem item (#325), read over its directory, only copies the post its
    // URL line names: that post is another page, so the item has none yet.
    const left = this.stack.pages[depth];
    const gemItem = isGemListKey(this.stack.pages[depth - 1]?.board);
    if (left.kind === PAGE.ARTICLE && !left.address && !gemItem && pending.post && sameBoard(pending.post.board, left.board))
      this.stack.pages[depth] = withAddress({ ...left, aid: pending.post.aid });
    if (pending.jumpBack) {
      const left = this.stack.pages[depth];
      this.stack.pages[depth] = pending.jumpBack.kind === NO_ROUTE_BACK.kind ? unrouted(left) : { ...left, jumpBack: pending.jumpBack };
    }
    // A gem page (#325) records its digest address as it is stacked.
    const gem = this._gemOf(page, pending, this.stack.pages[depth]);
    if (gem) page = { ...page, gem };
    this.captured[depth]?.layer?.destroy();
    // PTT's selection in an article list starts on the article opened from it.
    pending.follows = page.id;
    pending.time = null;
    // An article a Back left while it loaded (#453, enterAbandoned) was not
    // read: its row stays as it was, also once the list is live again.
    if (pending.kind === PAGE.ARTICLE_LIST && page.kind === PAGE.ARTICLE && !pending.jumpBack)
      abandoned || pending.unsure ? pending.layer?.notOpened?.() : pending.layer?.opened?.();
    this.captured[depth] = pending;
    this.stack = pushPage(this.stack, page, { fromBelow: true });
  }

  // The article opened from the article list was entered. Only the matching
  // article keeps the list as its lower page. A gem item (#325) names the
  // board of the post it copies, not its directory.
  enterArticle() {
    const page = this._articlePage();
    const gem = !!this.core.listSession?.gemArticleShown?.();
    this._enter(page, pending => pending.kind === PAGE.ARTICLE_LIST && !!page.id &&
      (gem ? isGemListKey(pending.board) : sameBoard(pending.board, page.board)));
  }

  // The article being opened from the article list may be another of twin
  // articles than the row tapped: the list shows no row read for it.
  openedUnsure() {
    if (this.pending?.kind === PAGE.ARTICLE_LIST) this.pending.unsure = true;
  }

  // A board list opened from a board list's row, or from the dashboard (the
  // class root, #229), was entered: it keeps that page as its lower page.
  // `folder` is the row it was opened from.
  enterBoardList() {
    const folder = this.pending?.board;
    this._enter({ kind: PAGE.BOARD_LIST, board: folder, folder },
      pending => pending.kind === PAGE.BOARD_LIST || !!pending.opensList);
  }

  // A Back left the page opened from the shown page before PTT showed it
  // (#450): that page stacks over the captured one as a page of `kind`, so
  // the Back reveals the captured page as from any page opened from it; PTT
  // follows once the open settles (open_owner.js). Returns whether it stacked.
  enterAbandoned(kind) {
    const pending = this.pending;
    if (!pending?.layer) return false;
    const board = pending.board;
    this._enter({ kind, board, ...(kind === PAGE.BOARD_LIST && { folder: board }) }, captured => captured === pending, { abandoned: true });
    return true;
  }

  _articlePage() {
    const board = articleBoard(this.core);
    // The article's code when PTT proved it (its page address, #353). A gem
    // item (#325) only copies the post its URL line names: it has none yet.
    const gemItem = !!this.core.listSession?.gemArticleShown?.();
    const address = gemItem ? null : this.core.pageRoute?.addressOf();
    const aid = address?.kind === PAGE.ARTICLE && sameBoard(address.board, board) ? address.aid : null;
    return { kind: PAGE.ARTICLE, board, id: openArticleKey(this.core), ...(aid && { aid }) };
  }

  // An article list is presented outside a handoff. A board opened from the
  // dashboard or a board list keeps that page as its lower page, and the
  // results of an article shortcut search keep their source article.
  _enterList(board) {
    // The mailbox list opened from the inbox (#325) stacks over the page it
    // was opened from; the lists PTT passes on the way enter nothing.
    if (this.pending?.toMailbox) {
      const landing = this.mailboxLanding();
      if (landing) {
        landing.jumpBack = landing.mailboxOrigin;
        this._enter(this._listShown(board), entered => entered === landing);
      }
      return;
    }
    // The digest slides in over the list it was entered from, and a gem
    // directory over its parent (#325).
    if (this.pending?.toGem || this.pending?.gemDir) {
      const landing = this.gemLanding();
      // A directory keeps the title of the row it was opened from: PTT's
      // title row hides it while new mail waits.
      const shown = { ...this._listShown(board), ...(landing?.openedTitle && { gemTitle: landing.openedTitle }) };
      if (landing) this._enter(shown, entered => entered === landing);
      else if (this.pending.toGem) this.dropPending();
      return;
    }
    // A list search's results slide in over the list searched (#303); any
    // other list presented meanwhile is that list's own redraw.
    if (this.pending?.search) {
      const landing = this.searchLanding();
      if (landing) this._enter(this._listShown(board), pending => pending === landing);
      else if (this.pending.landed) this.dropPending();
      return;
    }
    if (this.pending?.searched) this.dropPending();
    // An article being opened from this list stays captured.
    if (this.pending?.jump || this.pending?.kind === PAGE.ARTICLE_LIST) return;
    const shown = this._listShown(board);
    // The search passes its board's list on the way to the results.
    if (this.pending?.kind === PAGE.ARTICLE) {
      if (shown.results) this._enter(shown, pending => sameBoard(pending.board, board));
      return;
    }
    if (this.pending) {
      // A row that names no board (a class root row, #229) is named after the
      // board it opened, which a Back from that board reveals it under.
      if (this.pending.anyBoard) this.pending.board = board;
      return this._enter(shown,
        pending => (pending.kind === PAGE.HOME || pending.kind === PAGE.BOARD_LIST) && sameBoard(pending.board, board));
    }
    this._shown(shown);
  }

  // A page reached some other way than from the current page: the stack keeps
  // only what is still the way back from it (#35).
  _shown(page) {
    const { stack, kept } = pageShown(this.stack, page, { inPlace: this.inPlace });
    if (stack === this.stack) return;
    this.inPlace = false;
    this._keepRecord();
    this._releaseFrom(kept);
    this.stack = stack;
    // A new stack begins on an article whose own is gone (easy reading turned
    // off and on, a reconnect).
    if (!kept && page.kind === PAGE.ARTICLE && this.codeOpened.has(page.id)) this._recordTop(true);
  }

  // The reader's key for another article in place of the one shown is about to
  // go out (#587): the pages below it stay under whatever article PTT answers
  // with. Any other answer, and any run of the app's, ends that (update).
  leavingInPlace() {
    this._noteCurrentCode();
    this.inPlace = true;
  }

  // ---- How an article was opened (#587) ----
  // The app opened the article PTT shows: by its code (a code or link in
  // another page, the jump sheet), or from a row (the next-article card). An
  // article that takes its place keeps the record (pageShown), and so does the
  // article itself when its stack is gone (codeOpened).
  articleOpened({ byCode }) {
    this.opensByCode = byCode;
    this.update();
    this.core.nextArticle?.presentArticle?.();
  }

  // Whether the article PTT shows was opened by its code. No next-article card
  // shows on it, and a same-thread move with nothing later stays on it.
  openedByCode() {
    if (this.opensByCode) return true;
    const top = this._top();
    return top?.kind === PAGE.ARTICLE && !!top.byCode && top.id === this._articlePage().id;
  }

  _recordTop(byCode) {
    const pages = this.stack.pages;
    this.stack = { ...this.stack, pages: [...pages.slice(0, -1), { ...pages[pages.length - 1], byCode }] };
  }

  // The record of every article stacked, kept before the stack changes.
  _keepRecord() {
    for (const page of this.stack.pages) {
      if (page.kind !== PAGE.ARTICLE || !page.id || page.kept) continue;
      if (page.byCode) this.codeOpened.add(page.id);
      else this.codeOpened.delete(page.id);
    }
  }

  // The screen changed: an article reached without being opened from the
  // current page, or a closed connection, leaves the stack.
  update() {
    if (this.handoff) return;
    if (!this.core.conn?.isConnected) return this._discard();
    // The articles and lists a same-thread move passes are no pages: the one
    // it lands on is.
    if (this.core.threadJump?.active) return;
    const { pageState } = this.core.buf;
    if (pageState === 1 || pageState === 2) this.opensByCode = null;
    if (pageState === 1 || pageState === 2 || this.core.aidNavigation?.active) this.inPlace = false;
    // Opened from a list PTT's own way, an article is told from no other.
    if (pageState === 2 && !easyReadingOn(readValuesWithDefault())) this.codeOpened.clear();
    // The screens of an open a Back left (#453, OpenOwner) are the open's, an
    // article PTT opens all the same included: no page reached, and nothing
    // read in the list revealed.
    if (this.core.articleGestures?.leavesOpen?.() || this.core.nextArticle?.leaving) return;
    if (this.core.articleResize?.active || this.core.listResize?.active) return;
    // A page over the list has PTT (input_page.js): its pager is no article.
    if (listScreenPageHolding(this.core)) return;
    // A list search reached an article instead of its results.
    if (this.pending?.search && this.core.buf.pageState === 3) this.dropPending();
    // An article being opened is entered once its open is bound.
    if (this.pending?.kind === PAGE.ARTICLE_LIST && !this.pending.jump) return;
    const page = this._articlePage();
    if (this.core.buf.pageState !== 3 || !page.id) return;
    // The intermediate screens of a jump never enter the stack.
    const jumped = this.pending?.jump ? this.pending : null;
    if (jumped) {
      if (!jumped.jumpBack) return;
      // A gem item's 到原文 (#325) opens the post it copies, under its key.
      if (page.id === jumped.id && jumped.jumpBack.kind !== 'gem') return this.dropPending();
      this._enter(page, pending => pending === jumped);
    }
    this._shown(page);
    if (this.opensByCode !== null) {
      this._recordTop(this.opensByCode);
      this.opensByCode = null;
    }
    const view = this.core.view;
    if (view._articleAuthor) {
      this.article = { id: page.id, author: view._articleAuthor, title: view._articleTitle, time: view._articleTime };
      this._follow();
    }
  }

  // PTT's selection in the article list below moves to each article that
  // replaces the open one in place (#74), one move at a time. The list keeps
  // its own selection as the reader left it (#123) and only tracks PTT's, to
  // show the articles read and move PTT back on Back. Once it loses PTT's
  // selection (an article off its rows) it stops following, and is still
  // revealed: the list is the one left (#127). Each article read after that
  // still shows read where the list names it by its own identity (#128).
  _follow() {
    // A same-thread jump has moved PTT's selection once it is over.
    if (this.core.threadJump?.active) return;
    const first = this.firstInThread;
    this.firstInThread = false;
    const top = this._top();
    const lower = this.captured[this.stack.pages.length - 2];
    if (!lower || lower.kind !== PAGE.ARTICLE_LIST || top?.kind !== PAGE.ARTICLE || this.article.id !== top.id) return;
    if (lower.jumpBack) {
      // A jump by code left the list (#478): PTT's selection is not followed,
      // but an article of the list's own board shows read where the list
      // names it.
      if (sameBoard(lower.board, top.board) && lower.noted !== top.id) {
        lower.layer.noteRead(this.article);
        lower.noted = top.id;
      }
      return;
    }
    const { time } = this.article;
    if (lower.follows !== top.id) {
      // The row the app opened this article from (the next article): PTT's
      // selection is on it, also when it had been lost.
      const opened = this.core.shownList?.enteredFor?.(lower.layer.listPage?.session, this.article) || null;
      lower.shows = (!!opened || lower.shows !== false) &&
        lower.layer.follow(this.article, postedBefore(time, lower.time), first, opened);
      if (!lower.shows) lower.layer.noteRead(this.article, opened);
      lower.follows = top.id;
    }
    lower.time = time;
  }

  // The connection closed: PTT's route behind every stacked page is gone, and
  // so is what was captured on the way to a page.
  disconnected() {
    this.closedAddress = this._top()?.address || null;
    this._end('disconnected');
    this.clear();
  }

  // The current page's address (page_address.js), or null. Once the
  // connection is closed, the one it had then.
  currentAddress() {
    if (!this.core.conn?.isConnected) return this.closedAddress || null;
    return this._top()?.address || null;
  }

  // The current article's code, once PTT proved it: its address, and the
  // anchor of the list it was opened from.
  _noteCurrentCode() {
    const top = this._top();
    if (top?.kind !== PAGE.ARTICLE || this.core.buf.pageState !== 3) return;
    const page = this._articlePage();
    if (page.aid && page.id === top.id) this.stack = withArticleCode(this.stack, page.aid);
  }

  // ---- Kept across a reconnect (#348) ----
  // Whether the page right below the top, of `address`, is kept over a closed
  // connection. PTT can be brought back to a page with an address; one without
  // would stay stalled from the start, where reconnect resume returns to it
  // (search results are rebuilt). An article whose code is not known yet stays
  // all the same (#587): the reader goes on reading it, Back shows the pages
  // below, and what needs PTT says it has to be opened again. A mail and a
  // digest item have no code to come.
  _staysOffline(address) {
    if (address) return true;
    const [page, below] = this.stack.pages.slice(0, -1).reverse();
    if (page?.kind !== PAGE.ARTICLE) return false;
    const list = below?.kind === PAGE.ARTICLE_LIST ? below.board : null;
    return !isGemListKey(list) && !sameBoard(list, MAIL_LIST_KEY) && !sameBoard(page.board, MAIL_LIST_KEY);
  }

  // The connection closed while a Back shows a live layer: the layer and
  // every one below stay, and once PTT is logged in again it is brought to
  // the page shown (Handoff.awaitConnection). Returns whether they stay.
  awaitConnection() {
    const h = this.handoff;
    if (!h?.layer || h.final || !this._staysOffline(h.address)) return false;
    this.dropPending();
    h.awaitConnection();
    this._markRouted();
    return true;
  }

  // The connection closed on a page with live layers below it: the page
  // shown is kept as a live layer of its own, shown in its place by
  // `present(layer, title, appBar)`, with the stack under it, as if Back had
  // revealed it and PTT had not followed yet. The other options are begin's.
  // Covered pages: an article, an article list and a page the app holds
  // itself (_staysOffline). `left`: the page shown where PTT has gone on from
  // it (articleShown, with its layer). Returns whether the page is kept.
  keepCurrent({ left = null, present, follow, reveal, finish, hint, cover }) {
    const core = this.core;
    const n = this.stack.pages.length;
    const top = this._top();
    if (this.handoff || !core.mobile || n < 2 || !this.captured.slice(0, n - 1).some(lower => lower?.layer)) return false;
    const pending = left || this._captureCurrent(top);
    if (!pending || (left && left.id !== top.id)) return false;
    this.pending = null;
    this.inPlace = false;
    this.stack = withLayer(this.stack);
    this.captured[n - 1]?.layer?.destroy();
    this.captured[n - 1] = pending;
    // The page left by the Back that reveals the kept page: a stand-in that
    // goes when the handoff ends.
    this.stack = { ...this.stack, pages: [...this.stack.pages, { ...pageOf(top), kept: true }] };
    const revealed = this._revealIn(this.stack);
    if (!revealed || !this._staysOffline(revealed.page.address)) {
      this.captured.length = n - 1;
      pending.layer.destroy();
      this.stack = popPage(this.stack).stack;
      return false;
    }
    present(revealed.layer, revealed.title, revealed.appBar);
    const h = this.handoff = new Handoff(core, revealed, {
      level: top.kind, board: top.board, end: how => this.handoff === h && this._end(how), follow, reveal, finish, hint, cover
    });
    h.keep();
    this._markRouted();
    core.commentBar?.refresh();
    return true;
  }

  // The current page captured as a live layer, with its address up to date,
  // or null.
  _captureCurrent(top) {
    const core = this.core;
    if (top.kind === PAGE.LOCAL) return this.captureLocal();
    if (top.kind === PAGE.ARTICLE) {
      const page = this._articlePage();
      if (core.buf.pageState !== 3 || !page.id || page.id !== top.id) return null;
      this._noteCurrentCode();
      const pending = this.captureArticle();
      if (pending && page.aid) this.notePost(pending, { board: page.board, aid: page.aid });
      return pending;
    }
    if (top.kind !== PAGE.ARTICLE_LIST || !sameBoard(listBoard(core), top.board)) return null;
    return this._captureShownList();
  }

  // Every page stacked now was stacked before the reconnect to come: PTT's own
  // Back no longer leads from one to the page below it, so such a Back brings
  // PTT there by its address (begin).
  _markRouted() {
    this.stack = { ...this.stack, pages: this.stack.pages.map(page => ({ ...page, routed: true })) };
  }

  // The kind of the current page, or null.
  currentKind() {
    return this._top()?.kind || null;
  }

  // Whether the stack waits for the connection, kept over a disconnect.
  keptOffline() {
    return !!this.handoff?.offline;
  }

  // PTT draws its login screens after a reconnect: they are the top page
  // until PTT reaches its main menu.
  loginShown() {
    this.handoff?.loginShown();
  }

  loginEnded() {
    this.handoff?.loginEnded();
  }

  // PTT's login screens are the top page: Back does nothing (#348).
  loginOnTop() {
    return !!this.handoff?.login;
  }

  // PTT's login screens show as the top page, on top or sliding away: the
  // screen is an ordinary login's, its App Bar, toolbar and no comment bar,
  // with nothing of the kept page (#348).
  showsLogin() {
    return !!(this.handoff?.login || this.handoff?.loginLeaving);
  }

  // PTT is logged in again after a disconnect: it is brought to the page shown.
  reconnected() {
    this.handoff?.reconnected();
  }

  clear() {
    if (this.handoff) return;
    this.leaveGone();
    this.dropPending();
    this._discard();
  }

  // Release the captured layers from `depth` up.
  _releaseFrom(depth) {
    for (const lower of this.captured.slice(depth)) lower?.layer?.destroy();
    this.captured.length = Math.min(this.captured.length, depth);
  }

  _discard() {
    this.inPlace = false;
    this._keepRecord();
    this._releaseFrom(0);
    this.stack = createPageStack();
  }

  _revealed() {
    this.update();
    // Search results the stack was not told of: their Back follows search
    // backtracking, not the page below (#33).
    const top = this._top();
    if (top?.kind === PAGE.ARTICLE_LIST && !top.results && this._showsSearchResults()) return null;
    return this._revealIn(this.stack);
  }

  // The live lower page Back from the top of `stack` reveals, or null.
  _revealIn(stack) {
    const target = revealTarget(stack);
    const n = stack.pages.length;
    const lower = target && this.captured[n - 2];
    // Fitting a list layer to a changed width renders it again. Where PTT's
    // selection is does not matter: the real list takes over from the layer
    // and moves it back (#127).
    return lower?.layer.fitViewport() ? { page: target, ...lower, route: this._routeTo(stack.pages, n - 2) } : null;
  }

  // How PTT is brought to the page at `depth` of `pages`, `(onEnd) => started`
  // as Handoff._way, when it has no address but PTT can be led to it: a board
  // list or the user list by its route (list_route.js), search results by
  // their board's list, on which their search runs again behind the layer
  // (list_session repeat-layer-search). Null for any other page.
  _routeTo(pages, depth) {
    const page = pages[depth];
    const lower = this.captured[depth];
    const nav = this.core.aidNavigation;
    if (page.address || page.jumpBack?.kind === NO_ROUTE_BACK.kind || !nav?.startBring) return null;
    const route = page.kind === PAGE.BOARD_LIST
      ? boardListRouteOf(pages.slice(0, depth + 1), this.captured, lower.boardListVariant, page.board)
      : lower.listRoute?.kind === 'userList' ? lower.listRoute : null;
    if (route) return onEnd => nav.startBring(homeAddress(), result => {
      if (!result.ok) return onEnd(result);
      if (!listRouter(this.core).run(route, onEnd)) onEnd({ ok: false, error: 'busy' });
    });
    if (page.kind !== PAGE.ARTICLE_LIST || !page.results || !lower.layer.listPage?.search) return null;
    const address = articleListAddress(page.board);
    return address && (onEnd => nav.startBring(address, onEnd));
  }

  // Whether a lower article list holds PTT's selection: the article now open,
  // followed through every replacement in place (#74). Only fullListBelow
  // asks; a reveal does not need it (#127).
  _selects(lower) {
    return lower.kind !== PAGE.ARTICLE_LIST || (lower.follows === this._top().id && lower.shows !== false);
  }

  // What PTT's Back from the shown article returns to, when the stack knows
  // it is its board's full list (#86): { selected } tells whether PTT's
  // selection there is still this article. Null when that is not known.
  fullListBelow() {
    const list = this._listBelowArticle();
    if (!list || !list.lower?.fullList) return null;
    return { selected: this._selects(list.lower) };
  }

  // The page below the shown article and its live layer when that page is an
  // article list of the article's board, not search results; or null.
  _listBelowArticle() {
    const n = this.stack.pages.length;
    const top = this._top();
    const below = this.stack.pages[n - 2];
    const page = this._articlePage();
    if (this.handoff || this.core.buf.pageState !== 3 || top?.kind !== PAGE.ARTICLE || !page.id || top.id !== page.id) return null;
    if (below?.kind !== PAGE.ARTICLE_LIST || below.results || !sameBoard(below.board, top.board)) return null;
    return { below, lower: this.captured[n - 2] };
  }

  // The live layer of the list the shown article was opened from (#361): the
  // article list of the article's board right below it, its full list or
  // search results, whose rows Back reveals; or null.
  articleListLayer() {
    const n = this.stack.pages.length;
    const top = this._top();
    const below = this.stack.pages[n - 2];
    if (this.handoff || top?.kind !== PAGE.ARTICLE) return null;
    if (below?.kind !== PAGE.ARTICLE_LIST || !sameBoard(below.board, top.board)) return null;
    return this.captured[n - 2]?.layer || null;
  }

  // The live page that Back from the current page may reveal, or null.
  revealable() {
    return this._revealed()?.layer || null;
  }

  // The revealed page's title, shown while the current page slides away.
  get title() {
    return this._revealed()?.title || '';
  }

  // The rest of the revealed page's App Bar, shown under its title.
  get appBar() {
    return this._revealed()?.appBar || null;
  }

  // A revealed page keeps the toolbar it had (#119): its panels open at once,
  // and what it sends PTT waits for the real page to take over. The dark
  // fallback and a deleted source kept shown have no actions; such an
  // article keeps its comment action (#121).
  toolbarContext() {
    if (this.showsLogin()) return EMPTY_TOOLBAR_CONTEXT;
    const shown = this.gone || this.handoff;
    if (!shown) return null;
    const h = this.handoff;
    // The page left takes its App Bar along as it slides away (#459).
    const appBar = h?.leavingBar || shown.appBar || EMPTY_TOOLBAR_CONTEXT.appBar;
    if (h?.layer && h.toolbar) return { ...h.toolbar, appBar, locked: false, held: false };
    const push = this.showsArticleLayer() && commentBarEnabled(readValuesWithDefault());
    const refresh = this.refreshesRevealed();
    return { ...EMPTY_TOOLBAR_CONTEXT, appBar, push, refresh, locked: true };
  }

  // The post (board and AID) of the article shown before it is usable as a
  // real page, when known: Share needs nothing of PTT then (#119).
  revealedPost() {
    const shown = this.gone || this.handoff;
    return shown && this.showsArticleLayer() ? shown.post || null : null;
  }

  // The shown page is an article not usable as a real page yet: revealed while
  // search backtracking reopens it, or a deleted source kept shown (#121).
  showsArticleLayer() {
    const h = this.handoff;
    if (this.showsLogin()) return false;
    return !!this.gone || (!!h && h.shownTarget() === PAGE.ARTICLE && !!h.layer);
  }

  // Whether a comment on such an article goes out once PTT is there
  // (holdComment): not without a connection, on a page PTT did not follow, or
  // on a source that could not be reopened.
  layerTakesComment() {
    return !this.gone && !this.showsGemArticleLayer() && !!this.handoff?.takesActions();
  }

  // The article shown from its layer is a digest item (#325): the page it was
  // captured from said so. A kept deleted source never is one.
  showsGemArticleLayer() {
    return this.showsArticleLayer() && !!this.handoff?.toolbar?.gemArticle;
  }

  // A comment made on such an article: 'refused' when it could not be reopened,
  // 'held' when it is remembered until PTT is ready, or null to send it now.
  // `run` sends it.
  holdComment(run) {
    if (this.refusesComment()) return 'refused';
    if (!this.showsArticleLayer()) return this.core.articleComparison?.afterPage(run) ? 'held' : null;
    this.remember({ run, lost: 'comment' });
    return 'held';
  }

  // A comment on a source that could not be reopened is refused with a notice.
  refusesComment() {
    if (!this.gone) return false;
    this.core.view.flashListHint?.(i18n('stack_commentSourceUnverified'), STACK_NOTICE_MS);
    return true;
  }

  // An action made on a revealed page before PTT has caught up: see
  // Handoff.remember. Returns whether it was remembered.
  remember(action) {
    return !!this.handoff?.remember(action);
  }

  // An action on the revealed page (#124): remembered until PTT has caught
  // up, or run at once when the real page is already shown. `about`: what it
  // opens and is called (Handoff.remember).
  whenReady(run, about) {
    if (this.handoff?.whenReady(run, about)) return;
    this._diagAction('runNow', {});
    run();
  }

  // A refresh (pull, toolbar or F5) can refresh a page revealed before PTT
  // has caught up (#124).
  refreshesRevealed() {
    return !!this.handoff?.layer;
  }

  // The layer shown is one PTT did not follow (#346).
  get stalledLayer() {
    return !!this.handoff?.stalled && !!this.handoff.layer;
  }

  // Whether the page shown is one kept while PTT is not on it, other than the main
  // view: PTT's main menu is not the reader back there then, and the dashboard stays
  // away (HomeDashboard._judge).
  get keepsPageOverMain() {
    return this.stalledLayer && this.handoff.target !== PAGE.HOME;
  }

  // Runs `change`, which may begin or end that, and has the dashboard look again at
  // what PTT shows when it did. Returns what `change` returns.
  _askingMain(change) {
    const before = this.keepsPageOverMain;
    const result = change();
    if (before !== this.keepsPageOverMain && this.core.conn?.isConnected) this.core.homeDashboard?.recheck?.();
    return result;
  }

  // Retries the stalled layer (#347): see Handoff.retry. `run` runs on the
  // real page once PTT is brought there. Returns whether a retry is under way.
  retryStalled(run) {
    return !!this.handoff?.retry(run);
  }

  // Both physical keys and the controls act on the page Back revealed.
  takeHandoffKey(event) {
    return this.handoff?.takeKey(event);
  }

  // A dialog may outlive the handoff. Its submit belongs to the page that
  // opened the dialog, including when that page has already taken over. It
  // opens a result (Handoff.remember).
  deferRevealedAction() {
    return this.handoff?.pageAction({ opens: 'result' });
  }

  // Such a refresh replaces any remembered action and runs once PTT shows the
  // real page. A real list then keeps PTT's position: the refresh replaces
  // what the layer showed.
  refreshWhenReady(run) {
    const h = this.handoff;
    if (h?.layer) return h.remember({ run, refresh: true });
    this._diagAction('dropped', { reason: 'refreshWithoutLayer' });
    return false;
  }

  // The entry of the revealed list under `target` while PTT has not caught
  // up, or null: see StackListLayer.entryAt.
  layerEntryAt(target) {
    return this.handoff?.layerEntryAt(target) || null;
  }

  // Search backtracking could not reopen the revealed source article, deleted
  // or not verifiable: it stays shown when the handoff ends (#121).
  sourceGone() {
    const h = this.handoff;
    if (h?.target !== PAGE.ARTICLE || !h.layer) return;
    // A later Back already left the source (#125): PTT's board list takes over
    // the page shown.
    if (h.legs.length) {
      h.final = true;
      return this._end('unexpected');
    }
    this._end('gone');
  }

  // Back from a deleted source kept shown: PTT already shows the board list,
  // so the article only goes away. Returns whether one was shown.
  leaveGone() {
    const gone = this.gone;
    if (!gone) return false;
    this.gone = null;
    gone.leave();
    this.core._refreshScreenContext?.();
    this.core.commentBar?.refresh();
    return true;
  }

  get handingOff() {
    return !!this.handoff;
  }

  // The live layer of `board`'s article list a Back has revealed and whose
  // real page PTT has not presented yet, or null. The real page carries the
  // layer's rows (#120), so the swap shows nothing new. Backs made meanwhile
  // that PTT's one Left from search results already covered land on the last
  // of their layers (Handoff.coverListLegs).
  keptListLayer(board) {
    this.handoff?.coverListLegs(board);
    return this.handoff?.keptListLayer(board) || null;
  }

  // Whether the Back being answered leaves an added condition for the results
  // below it (#303): PTT's Left goes to the list, whatever route those results
  // keep back to an article below them.
  unwindsCondition() {
    const h = this.handoff;
    return !!h && h.level === PAGE.ARTICLE_LIST && h.target === PAGE.ARTICLE_LIST && h.results;
  }

  // Whether the Back being answered leaves search results for the article
  // below them (#49). PTT may show its full list by then, when an earlier
  // quick Back left a condition added to those results (#303).
  returnsToArticle() {
    const h = this.handoff;
    return !!h && h.level === PAGE.ARTICLE_LIST && h.target === PAGE.ARTICLE;
  }

  // The page shown is kept after an open PTT was lost on (keepLost), and PTT
  // has not been brought back to it.
  keepsLost() {
    return !!this.handoff?.finds && this.handoff.stalled;
  }

  // Whether a Back is being answered (#120).
  answeringBack() {
    return !!this.handoff;
  }

  // Whether the stack holds shortcut search results: results opened from an
  // article (#49).
  holdsShortcutResults() {
    const pages = this.stack.pages;
    return pages.some((page, i) => page.results && pages[i - 1]?.kind === PAGE.ARTICLE);
  }

  // PTT's answer to Back shows content newer than the list a live layer shows
  // again (#128): see Handoff.noticeNewContent.
  noticeNewContent() {
    return !!this.handoff?.noticeNewContent();
  }

  // A page read in for the reader listed articles new since the article list
  // shown was loaded, which wait for a refresh (#359): the brief notice of
  // #128, outside a Back. Search results and the home dashboard show none.
  // Returns whether it shows.
  noticeNewRows() {
    if (this.handoff) return false;
    const top = this._top();
    if (top?.kind !== PAGE.ARTICLE_LIST || top.results) return false;
    this.core.view.flashListHint?.(i18n('stack_newArticles'), STACK_NOTICE_MS);
    return true;
  }

  // Whether Back is showing the page of `kind` again from its live layer, and
  // PTT is answering the Back to that page.
  showsLayerOf(kind) {
    return !!this.handoff?.showsLayerOf(kind);
  }

  // The live layer shown while PTT answers Back, or null.
  shownLayer() {
    return this.handoff?.layer || null;
  }

  // A test of whether the page `layer` shows now is still the page shown: from
  // the layer, as a deleted source kept shown, or as PTT's real page.
  layerPage(layer) {
    const h = this.handoff;
    return () => h?.layer === layer && (this.handoff === h || this.gone?.layer === layer || !!h.isPresentedPage?.());
  }

  // What a Back made now during the handoff shows: the next lower page's
  // live layer (null for the dark fallback) under its title and App Bar, or
  // null when it shows nothing more.
  nextReveal() {
    const h = this.handoff;
    if (!h) return null;
    const next = h.lastLeg().target && backPastRevealed(this.stack);
    if (!next) return null;
    const revealed = next.revealed && this._revealIn(next.stack);
    return { layer: revealed?.layer || null, title: revealed?.title || '', appBar: revealed?.appBar || null };
  }

  // The page shown is being swiped away: the real page does not take over
  // until the returned release, as while a finger is down.
  holdSwap() {
    return this.handoff?.holdSwap() || (() => {});
  }

  // A Back made during the handoff (#125): the revealed page is left too, and
  // the page below it shows at once, its live layer or the dark fallback. PTT
  // follows this Back once it has answered the earlier ones; nothing waits for
  // a swap. It replaces a remembered action: the reader's last choice wins.
  // One that was to open something is only cancelled, and the page it was made
  // on stays (#540).
  backDuringHandoff() {
    const h = this.handoff;
    if (!h) return false;
    if (h.cancelOpen('back')) return true;
    // On the main view it shows the first tab (#596); PTT goes on to its menu.
    if (this.core.mainView?.back()) return true;
    h.forget('back');
    // The dark fallback waits for whatever PTT shows; nothing is known below.
    const next = h.lastLeg().target && backPastRevealed(this.stack);
    // PTT did not follow (#346): a Back reveals the next live layer at once and
    // sends nothing. With no layer below, the reader leaves the last page PTT
    // did not follow, and PTT's own page takes over.
    if (h.stalled && !(next?.revealed && this._revealIn(next.stack))) {
      h.final = true;
      this._end('unexpected');
      return true;
    }
    if (!next) return true;
    const left = this.stack.pages[this.stack.pages.length - 2];
    h.leaveLayer();
    this.stack = next.stack;
    this.captured.length = Math.min(this.captured.length, this.stack.pages.length - 1);
    this._askingMain(() => h.backTo(left, next.revealed && this._revealIn(this.stack)));
    this.core.commentBar?.refresh();
    return true;
  }

  // The reader acted on the page shown (#125). An action that asks PTT for the
  // page's data anew spends the live layer the page was shown from: what the
  // layer still had to do, such as a remembered action, no longer affects the
  // page, and the rows of `list` ('article' or 'board') no longer stay as the
  // reader left them.
  spend(action, list = 'article') {
    if (!spendsLayer(action)) return;
    const h = this.handoff;
    if (h) h.forget('spent:' + action);
    this.core.view.releaseListRows?.(list);
    h?.mark('spent', { action, list });
  }

  // The current page starts to leave, or has left. `send` sends PTT's Back and
  // returns whether it was sent, once each of `waitFor` is over
  // (Handoff.waitFor): the revealed page is live from now on, the slide of the
  // page left being one of them (#459). `sliding`: that page is on its way,
  // until the handoff's slidAway. `finish` restores the surfaces once the real page
  // takes over; `cancel` brings the current page back when Back was not sent,
  // which only one that waits for nothing can find out.
  // `level` is the kind of page left: an article, an article list or a board
  // list. A list with nothing revealed below waits for whatever page PTT shows
  // next (#32, #53). `follow(level)` sends PTT the Back from the page of kind
  // `level` that a later Back revealed past, and `reveal(layer, title, appBar)`
  // shows that Back's lower page under its own App Bar (#125). `cover(on)`
  // stacks PTT's login screens over the page shown, or takes them away, after
  // a reconnect (#348). `bring`: how the page left brings PTT to the page
  // revealed when the reader retries (Handoff).
  begin({ level = PAGE.ARTICLE, waitFor = null, sliding = false, send, follow, reveal, finish, cancel, hint, cover, bring }) {
    this._noteCurrentCode();
    const revealed = this._revealed();
    const leavingBar = sliding ? this.core._screenContext?.appBar : null;
    const h = this.handoff = new Handoff(this.core, revealed, {
      level, board: revealedListBoard(revealed) || revealed?.jumpBack?.board || this._top()?.board || articleBoard(this.core),
      left: this._top()?.board || null,
      end: how => this.handoff === h && this._end(how), follow, reveal, finish, hint, cover, bring
    });
    // A Back to a page stacked before a reconnect brings PTT there (#348), as
    // does one to a page left for the mailbox with no route back (#325):
    // without an address it stalls at once, with no retry.
    const routed = !!revealed && (!!this._top()?.routed || revealed.jumpBack?.kind === NO_ROUTE_BACK.kind);
    if (sliding) h.slidingAway(leavingBar);
    return this._startHandoff(h, { send, waitFor, routed }, cancel);
  }

  // The owning session presented a real page of `kind`: an article list
  // (rebuilt, scrolled and positioned), a board list, the home dashboard, or an
  // article reopened by search backtracking.
  pagePresented(kind) {
    const h = this.handoff;
    const core = this.core;
    if (h) return h.pagePresented(kind);
    if (kind === PAGE.ARTICLE_LIST && listBoard(core)) this._enterList(listBoard(core));
    // Back on the dashboard or a board list some other way: what was stacked
    // above it, or captured on the way to a board, no longer holds.
    else if (kind === PAGE.HOME || kind === PAGE.BOARD_LIST) this.clear();
    // The search returned to its source without results.
    else if (kind === PAGE.ARTICLE) this.dropPending();
  }

  // The handoff ends `how`: 'presented' (the real page takes over), 'gone' (a
  // deleted source stays shown), 'unexpected', 'timeout' or 'disconnected'.
  // An 'unexpected' answer or a 'timeout' before PTT showed the page expected
  // does not end it while a layer is shown (#346): the handoff stays as the
  // layer PTT did not follow, with every layer below it, until a Back leaves
  // the last of them.
  _end(how) {
    return this._askingMain(() => this._endHandoff(how));
  }

  _endHandoff(how) {
    const h = this.handoff;
    if (!h) return;
    if ((how === 'unexpected' || how === 'timeout') && h.canStall()) return h.stall(how);
    // Kept over a disconnect (#348): the stack waits for the next connection.
    if (how === 'disconnected' && h.offline) return;
    const core = this.core;
    // A deleted source stays shown over the board list PTT stopped on.
    const gone = how === 'gone';
    // The loading page of an open kept for the page shown lies over it (#540).
    const covered = !!core.articleGestures?.endAhead?.(how, h.layer);
    // One given up, still sliding out, is no page of the action kept since.
    const ahead = covered && core.articleGestures.entry.waiting ? core.articleGestures.entry : null;
    h.close(how, { covered });
    this.handoff = null;
    this.captured.length = Math.max(0, this.stack.pages.length - 2);
    this.stack = popPage(this.stack).stack;
    // PTT's list is not the one revealed, and is the real page now: results
    // revealed by Back from a condition whose search could not run again (a
    // same-title `S` added as a condition, a re-run PTT turned down) left for
    // the full list below them (#303).
    const board = listBoard(core);
    const shown = how === 'presented' && h.target === PAGE.ARTICLE_LIST && board && core.buf.pageState === 2
      ? this._listShown(board) : null;
    if (shown && h.results && !shown.results) this._shown(shown);
    // PTT left the route the stack describes, or never confirmed it: nothing
    // below is known to be the way back. A pause on the way (#189) is such a
    // detour too.
    if (how === 'unexpected' || how === 'timeout' || gone || h.detoured) this._discard();
    core.aidNavigation?.noteStackPresented?.();
    h.finish();
    if (gone) this.gone = new KeptSource(h);
    core._refreshScreenContext?.();
    core.commentBar?.refresh();
    // A revealed article's next-article card follows the list layer below it
    // now (ShownList.pageFor): during the handoff it could only follow the
    // list last shown, and the card's open notes its place on that list.
    core.nextArticle?.presentArticle?.();
    if (how === 'timeout' && h.hint) h.hint();
    // A remembered action runs from its own task, once the real page is shown.
    if (gone && h.action) this.refusesComment();
    else {
      const page = this._top();
      const connection = core.conn;
      h.settleAction(how, () => this._top() === page && !this.handoff &&
        !core.articleGestures?.holdsInput() && core.conn === connection && connection?.isConnected, ahead);
    }
    if (!gone && !covered) h.layer?.destroy();
    // Prepare the next list outside a new contact, after the spent layer is
    // removed. Only that list remains connected below the real page.
    if (how === 'presented') this._revealed()?.layer.prepare?.();
    // A size change made during Back waits until the revealed page has
    // handed over its reading position.
    core.listResize?.pump();
    // The swipes follow the page now shown: a swap held by the reader's finger
    // can come after the last screen settles (#83).
    core.articleGestures?.update();
  }
}
