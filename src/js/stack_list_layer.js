// A live article list kept underneath an article (#25, #28): a second instance
// of the shared screen renderer re-renders the list's last presented frame in
// its own scroll viewport, so revealing it shows the real list, scrollable at
// once, instead of a static copy.
import { ScreenCopyLayer, setUsable, STACK_NOTICE_MS, releaseScreenLater } from './stack_layer';
import { LIST_TITLE_COL_START, rowToText } from './comment_parse';
import { listEntryOf } from './split_reader';
import { KeptListPage } from './stack_list_page';
import { i18n } from './i18n';
import { PAGE } from './page_stack';
import { mobileFillLayout } from './mobile_layout';
import { screenBox } from './stack_motion';
import { boardMarkReadTargetOfText, isBoardListBlockedRow, isBoardListSeparatorRow } from './board_list_parse';
import { isUnopenableListText } from './list_row_filter';
import { parseGemListRow } from './gem_list';

// Layout sizes that differ by less than a pixel are the same size: the
// layout reports sub-pixel drift (411.99997 / 412.00003) between frames.
const sameSize = (a, b) => Math.abs(a - b) < 1;

// Whether the real screen mirrors PTT's own grid, scaled down to fit its 80
// columns, as while a route runs out of sight under a cover (#65). Its cell
// size and box are the mirror's, not the easy-reading list's this layer
// copies: a layer laid out to them would show the list shrunk to PTT's own
// screen while it is revealed. The layer keeps its layout until the real
// screen is an easy-reading one again (TermView.fixedResize).
const mirrorsGrid = view => !!view.bbscore?.mobile && view.mobileSurface === 'grid';

// Only one hidden list per terminal stays connected and laid out. Deeper
// history keeps its detached renderer.
const readyLists = new WeakMap();

// Identity of a list card. An article is its row identity's key
// (row_identity.js, the card's data-list-id), with its number only as the
// tie-break among cards of one key: one author's articles of one date under
// one title, and deleted articles, which have the empty key (#366). The number
// alone is not enough, as it moves when earlier articles are deleted. A board
// is its name, a user their ID, a gem row its title (list_card.gemCardIdentity,
// #325).
export function cardIdentity(card) {
  if (card.dataset.listBoard != null) return { board: card.dataset.listBoard };
  if (card.dataset.userId != null) return { user: card.dataset.userId };
  return {
    key: card.dataset.listId || '',
    num: card.querySelector('.listCardNum')?.textContent.trim() || ''
  };
}

function sameIdentity(a, b) {
  if (a.board != null || b.board != null) return a.board === b.board;
  if (a.user != null || b.user != null) return a.user === b.user;
  return a.key === b.key;
}

// The card of `id` in `root`. Among the articles with its key, the one with
// its number, else the one numbered nearest to it, else the first.
export function findCard(root, id) {
  let best = null;
  let bestGap = Infinity;
  for (const card of root.querySelectorAll('.listCard')) {
    const other = cardIdentity(card);
    if (!sameIdentity(other, id)) continue;
    if (id.board != null || id.user != null || other.num === id.num) return card;
    const gap = Math.abs(Number(other.num) - Number(id.num));
    if (!best || gap < bestGap) {
      best = card;
      bestGap = Number.isNaN(gap) ? Infinity : gap;
    }
  }
  return best;
}

// The first card at the top of the viewport and its offset from that top.
function topCard(root, viewportTop) {
  for (const card of root.querySelectorAll('.listCard')) {
    const r = card.getBoundingClientRect();
    if (r.height && r.bottom > viewportTop + 1) return { id: cardIdentity(card), offset: r.top - viewportTop };
  }
  return null;
}

// How far `root`'s list scrolls to put `anchor`'s card back at its offset, or
// null when the card is not there.
function anchorShift(root, anchor) {
  const card = anchor && findCard(root, anchor.id);
  return card ? card.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.offset : null;
}

export class StackListLayer extends ScreenCopyLayer {
  // Render `view`'s current list frame of `kind` ('article' or 'board') as a
  // live copy over the list's box, keeping the list session's own page
  // `session` with it (KeptListPage). Returns null when the view is not
  // showing such an easy-reading list.
  static capture(view, kind = 'article', session = null) {
    const screen = view.componentScreen;
    const frame = screen && screen.props;
    const listScroll = frame && frame.enhance && frame.enhance.listScroll;
    if (!listScroll || listScroll.kind !== kind || !screen.hasListViewport()) return null;
    // Where the list is drawn: its loading page may still slide in on it (#540).
    const rect = screenBox(view.mainDisplay);
    if (!rect.width || !rect.height) return null;
    return new StackListLayer(view, rect, screen, new KeptListPage(frame, session));
  }

  constructor(view, rect, screen, listPage) {
    const frame = listPage.frame;
    const kind = frame.enhance.listScroll.kind;
    super(view, kind === 'board' ? PAGE.BOARD_LIST : PAGE.ARTICLE_LIST);
    // The loading page of a row tapped before PTT was back may be on the real
    // screen by now (#540): the copy shows the list, in its place.
    this.el.classList.remove('stackMoving', 'stackEntryLoading');
    // The page this layer shows, the one copy the real list takes over again.
    this.listPage = listPage;
    // Keep this unchanged between parking and an inert drag reveal: changing
    // an inherited property on reveal invalidates every descendant's style.
    this.el.style.pointerEvents = 'none';
    this.kind = kind;
    this._render(rect, frame.forceWidth);
    this.scrollTop = screen.getListScrollTop();
    // The reading position by entry, for a render at another width.
    this.anchor = topCard(view.mainDisplay, rect.top);
  }

  get frame() {
    return this.listPage.frame;
  }

  _render(rect, forceWidth) {
    this.rect = rect;
    this.forceWidth = forceWidth;
    // The live screen's text size, undoing the page's text scaling (TermView.syncTextScale).
    this.el.style.fontSize = this.el.style.lineHeight = this.view.textFontPx(forceWidth) + 'px';
    this.el.style.setProperty('--cell-h', forceWidth + 'px');
    const listScroll = Object.assign({}, this.frame.enhance.listScroll, { scrollable: true });
    const enhance = Object.assign({}, this.frame.enhance, {
      listScroll: this.frame.enhance.listCards
        ? this.view.fitListCardScroll(listScroll, this.frame.lines.length, forceWidth)
        : listScroll
    });
    this._renderOver(rect, forceWidth, false, enhance);
  }

  // The list's box between the App Bar and the bottom inset, shortened by the
  // key panel as the real list's is (#256). Share the real list's layout rule
  // without changing the foreground surface.
  _viewportRect() {
    const main = this.view.mainDisplay;
    const box = main.getBoundingClientRect();
    // A handoff can refit while the foreground is still sliding. The lower
    // page follows its layout box, not the stack's horizontal animation.
    const translateX = parseFloat(getComputedStyle(main).translate) || 0;
    const rect = { left: box.left - translateX, top: box.top, width: box.width, height: box.height };
    if (!this.frame.enhance.listCards) return rect;
    const fill = mobileFillLayout({
      innerHeight: this.view.innerBounds.height,
      topInset: this.view.topInset,
      bottomInset: this.view.keyboardInset
    });
    return {
      left: rect.left, width: rect.width, height: fill.height,
      top: rect.top - (parseFloat(main.style.marginTop) || 0) + fill.marginTop
    };
  }

  // Follow PTT's selection to `article` ({ author, title }), which replaced
  // the open article in place (#74). The list keeps showing the article the
  // reader opened from it selected (#123); PTT's selection is only tracked,
  // to know which rows were read and to move PTT back on Back. `up`: whether
  // it was posted before the previous one, null when unknown; `first`: it is
  // the first article of the thread; `opened`: the row the app opened it from
  // (ShownList.enteredFor), or null. Returns whether the list holds it.
  follow(article, up, first = false, opened = null) {
    if (!this.screen) return false;
    const row = this.listPage.follow(article, up, first, opened);
    if (row < 0) return false;
    this._showPage();
    return true;
  }

  // `article` was read with PTT's selection no longer followed: it shows read
  // when the list names it by its own facts. Rows it cannot be told from stay
  // as they are, and the real list takes them from PTT rather than guess
  // (#128). `opened`: as in follow.
  noteRead(article, opened = null) {
    if (this.screen && this.listPage.noteRead(article, opened)) this._showPage();
  }

  // The article opened from this list was left while it loaded (#453), or may
  // be another of twin articles: its row stays as the reader saw it.
  notOpened() {
    this.listPage.notOpened();
  }

  // The article opened from this list was entered: it reads as read.
  opened() {
    const row = this.screen ? this.listPage.selectedRow() : -1;
    if (row >= 0 && this.listPage.markRead(row, null)) this._showPage();
  }

  _showPage() {
    this.screen.update({ ...this.screen.props, lines: this.frame.lines });
  }

  // Ready to be revealed at the current width. A width change, such as a
  // rotation, re-lays out the list, so the stored frame is rendered again over
  // the list's box and the reading position is kept by entry (#35).
  fitViewport(force = false) {
    if (!this.screen) return false;
    if (mirrorsGrid(this.view)) return true;
    const rect = this._viewportRect();
    if (!rect.width || !rect.height) return false;
    const viewportChanged = this.frame.enhance.listCards &&
      !sameSize(this.screen.props.enhance.listScroll.viewportPx, this.view.listCardViewportPx());
    if (!force && sameSize(this.width, window.innerWidth) && sameSize(rect.width, this.rect.width) &&
        this.forceWidth === this.view.chh && !viewportChanged) {
      // Inset changes that keep the viewport height move the box, preserving
      // the prepared rows.
      if (rect.top !== this.rect.top || rect.height !== this.rect.height) {
        Object.assign(this.el.style, { top: rect.top + 'px', height: rect.height + 'px' });
        // The foreground can still be translated while canceling an exit.
        // Cache only the geometry applied to this stationary lower page.
        this.rect = { left: this.rect.left, width: this.rect.width, top: rect.top, height: rect.height };
      }
      return true;
    }
    // A parked layer still shows the reading position it was captured with.
    // Measuring it again would carry over wherever a render at another width
    // had to clamp it, as while PTT's own list is mirrored (#127).
    if (this.el.isConnected && !this.el.hasAttribute('data-stack-parked'))
      this.anchor = topCard(this.el, this.el.getBoundingClientRect().top);
    this._render(rect, this.view.chh);
    this.scrollTop = null;
    if (this.el.isConnected) this._restoreAnchor();
    return true;
  }

  // Visible, and usable when `usable`: it scrolls, and its input stays local.
  show(usable) {
    if (!this.screen) return;
    if (readyLists.get(this.view) === this) readyLists.delete(this.view);
    this.viewportObserver?.disconnect();
    this.el.removeAttribute('data-stack-parked');
    this.el.style.opacity = '';
    if (!this.el.isConnected) {
      this.parent.appendChild(this.el);
      if (this.scrollTop != null) this.screen.setListScrollTop(this.scrollTop);
      else this._restoreAnchor();
    }
    this.el.style.pointerEvents = usable ? '' : 'none';
    setUsable(this.el, usable);
  }

  // Preserve the layout already paid for during entry instead of reattaching
  // and forcing a full list layout on the first pointer move. Opacity is not
  // inherited, so revealing the root does not restyle every list descendant.
  park() {
    if (!this.screen) return;
    const previous = readyLists.get(this.view);
    if (previous && previous !== this) previous._detach();
    readyLists.set(this.view, this);
    this.el.setAttribute('data-stack-parked', '');
    this.el.classList.remove('blink--active');
    this.el.style.opacity = '0';
    this.el.style.pointerEvents = 'none';
    setUsable(this.el, false);
    if (!this.el.isConnected) {
      this.parent.appendChild(this.el);
      if (this.scrollTop != null) this.screen.setListScrollTop(this.scrollTop);
      else this._restoreAnchor();
    }
    this.viewportObserver ||= new ResizeObserver(() => {
      if (readyLists.get(this.view) !== this || mirrorsGrid(this.view)) return;
      const rect = this.view.mainDisplay.getBoundingClientRect();
      // An article shrinks for the keyboard; a list keeps its content height.
      // Only width and font changes require preparing the list's layout again.
      if (!sameSize(rect.width, this.rect.width) || this.view.chh !== this.forceWidth)
        this.fitViewport(true);
    });
    this.viewportObserver.observe(this.view.mainDisplay);
  }

  // A deeper list becomes the next reveal after a nested Back completes.
  prepare() {
    if (readyLists.get(this.view) !== this) this.park();
  }

  // Taking a layer out of view does not make it the next prepared page.
  hide() {
    this._detach();
  }

  _detach() {
    if (readyLists.get(this.view) === this) readyLists.delete(this.view);
    this.viewportObserver?.disconnect();
    super.hide();
    this.el.removeAttribute('data-stack-parked');
    this.el.style.opacity = '';
  }

  destroy() {
    // Destruction must remove the prepared DOM, rather than park it again.
    this._detach();
    releaseScreenLater(this.screen);
    this.screen = null;
  }

  // Put the entry that was at the top back at its offset.
  _restoreAnchor() {
    const shift = anchorShift(this.el, this.anchor);
    if (shift == null) return;
    this.screen.setListScrollTop(this.screen.getListScrollTop() + shift);
    this.scrollTop = this.screen.getListScrollTop();
  }

  // Put the real list at this layer's reading position: the same entry at
  // the same offset from the top of the view.
  alignReal(core) {
    if (!this.screen) return false;
    const realScreen = core.view.componentScreen;
    const shift = anchorShift(core.view.mainDisplay, topCard(this.el, this.el.getBoundingClientRect().top));
    if (shift == null) return false;
    realScreen.setListScrollTop(realScreen.getListScrollTop() + shift);
    return true;
  }

  // The entry a tap on `target` chooses, or null.
  tapOf(target) {
    if (!this.screen) return null;
    const card = target.closest?.('.listCardBody') && target.closest('.listCard');
    return card ? cardIdentity(card) : null;
  }

  // What a tap on `target` opens (Handoff.remember's `opens`).
  opensOf(target) {
    return this._opensLine(target.closest('.listCard').querySelector('.listCardBody').dataset.row);
  }

  // The same for the entry shown selected, which Enter opens.
  opensSelected() {
    return this._opensLine(this.listPage.selectedRow());
  }

  // An article, a mail, a gem item, a board, a folder or a class: a page the
  // reader can expect. A row the list refuses by itself opens nothing.
  _opensLine(row) {
    const line = this.frame.lines[row];
    if (!line) return null;
    const text = rowToText(line);
    if (this.kind === 'board') return isBoardListSeparatorRow(text) || isBoardListBlockedRow(text) ? null : 'page';
    if (isUnopenableListText(text, this.view.blacklist, this.view.titleBlacklist)) return null;
    const cards = this.frame.enhance.listCards;
    return cards === 'user' || (cards === 'gem' && parseGemListRow(line)?.dir) ? 'result' : 'page';
  }

  // Open the remembered entry on the real list PTT now shows. It runs after
  // the swap, when this layer may already be released.
  openTapped(core, id) {
    openListEntry(core, { kind: this.kind, id });
  }

  // The entry of this list under `target`, for the context menu, or null: its
  // kind and identity, and the number marking it read would use.
  entryAt(target) {
    if (!this.screen) return null;
    const card = target?.closest?.('.listCard');
    if (!card || !this.el.contains(card)) return null;
    const line = this.frame.lines[Number(card.querySelector('.listCardBody')?.dataset.row)];
    const text = line ? rowToText(line) : '';
    if (this.kind === 'board') {
      // The class root's rows (#229) name no board to mark read. In the
      // article-count view (#221) the number column holds article totals, not
      // the positions marking read needs.
      const counts = rowToText(this.frame.lines[2] || []).indexOf('總數') >= 0;
      const markable = this.frame.enhance.listCards !== 'boardClass' && !counts;
      return { kind: 'board', id: cardIdentity(card), boardMarkRead: markable ? boardMarkReadTargetOfText(text) : null };
    }
    // The mailbox has no mark-read (#252).
    const entry = this.frame.enhance.listCards === 'mail' ? null : listEntryOf(text);
    return { kind: 'article', id: cardIdentity(card), markRead: entry ? { num: entry.num } : null };
  }
}

// The row of `entry` ({ kind, id }) on the real list PTT now shows, or null
// with a notice when that list no longer has it.
export function realEntryRow(core, entry) {
  const row = findCard(core.view.mainDisplay, entry.id)?.querySelector('.listCardBody')?.dataset.row;
  if (row != null) return Number(row);
  core.view.flashListHint?.(i18n(entry.kind === 'board' ? 'stack_boardGone' : 'stack_articleGone'), STACK_NOTICE_MS);
  return null;
}

// Open `entry` on the real list through its list session's own open path.
export function openListEntry(core, entry) {
  const row = realEntryRow(core, entry);
  if (row == null) return;
  core.noteUserAction?.();
  const session = entry.kind === 'board' ? core.boardListSession : core.listSession;
  session.onMouseClick(row, LIST_TITLE_COL_START);
}
