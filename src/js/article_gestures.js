import { listRouter } from './list_route';
import { contextTargetKind } from './context_menu_diag';
import { stopAndroidFling } from './android_bridge';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { EMPTY_TOOLBAR_CONTEXT, mobileToolbarContext } from './mobile_toolbar';
import { i18n } from './i18n';
import { serializedOpHint } from './serialized_op_gate';
import { ArticleHorizontalGesture, ARTICLE_TAP_SLOP } from './article_horizontal_gesture';
import { PAGE } from './page_stack';
import { StackEntry } from './stack_entry';
import { OpeningPage, raiseCovers } from './opening_page';
import { createUnderlay, holdSurfaces, raiseSurfaces, releaseSurfaces, paintSurfaces, slideSurfaces, slideDuration, freezeScroll, pageArea, screenBox } from './stack_motion';
import { afterTransition } from './transition_end';
import { STACK_NOTICE_MS, FrozenScreenLayer } from './stack_layer';
import { cloneRow } from './comment_parse';
import { isMainMenuRow } from './page_route';
import { OWNER_ARTICLE_LIST, OWNER_BOARD_LIST } from './list_render_owner';
import { recordFor } from './reading_record';
import { isPlainBack } from './term_keyboard';
import { DrawerDiagnostics } from './article_gesture_diag';
import { articleIdentity } from './article_shortcut_search';
import { askedLocalPage, shownLocalPage, shownSurface } from './input_page';
import '../css/article_gestures.css';

const MODAL_SOURCE = 'articleShortcutDrawer';
const ACTIONS = [
  { key: 'thread', label: 'articleShortcutSearch_thread' },
  { key: '[', label: 'mobileToolbar_threadPrev' },
  { key: '=', label: 'mobileToolbar_threadFirst' },
  { key: ']', label: 'mobileToolbar_threadNext' },
  { key: 'author', label: 'articleShortcutSearch_author' }
];
const EXCLUDED_ON_TABS = 'input, textarea, select, [contenteditable="true"], video, audio, iframe, [role="slider"], .easyReadingVideo';
const EXCLUDED = `button, ${EXCLUDED_ON_TABS}`;
// Drawer geometry (docs/article-swipe-drawer-spec.md): a share of the viewport
// width, and of the usable height above the toolbar, centered in that height.
const DRAWER_WIDTH = 0.75;
const DRAWER_HEIGHT = 0.6;
const DRAWER_TOP = (1 - DRAWER_HEIGHT) / 2;

// What the page's toolbar offers now: nothing while a run keeps the page
// (mobile_toolbar.js#heldPageContext greys the entries it still shows).
function actionsNow(core) {
  const context = mobileToolbarContext(core);
  return context.held ? EMPTY_TOOLBAR_CONTEXT : context;
}

// Own the contact outside the portal so mounting/focus changes cannot lose it.
// Article exit and search shortcuts extend this owner rather than add listeners.
export class ArticleGestures {
  constructor(core) {
    this.core = core;
    this.opened = false;
    this.track = null;
    this.root = null;
    this.panel = null;
    this.frame = null;
    // Each slide under way gives up what follows it when called, and is null
    // otherwise (afterTransition). The drawer's:
    this.drawerSlide = null;
    this.suppressClickUntil = 0;
    // The contact on a page that Back has left, on it when a Back key left
    // it (leaveHeld) or made while it slides away: it acts on nothing, and
    // its lift is no tap on the page shown since.
    this.leftUnder = null;
    this.tap = null;
    this.entry = null;
    // The article a next article opens on, while a swipe moves it or it
    // slides back (#455, opening_page.js); null otherwise.
    this.opening = null;
    // The slide of the page left, away or back into place, until it ends.
    this.exitSlide = null;
    // The next article's veil slides with a held article's exit (#361).
    this.exitVeil = false;
    // The open a Back left while its page loaded (#450, open_owner.js), from
    // that Back until the page revealed takes over; null otherwise.
    this.exitOwner = null;
    // The open made last from the shown page (OpenOwner), until a page is
    // presented or it is dropped; also where no loading page covers it (a
    // wide screen). See openLost.
    this.openOwner = null;
    // The next article's open a Back left (#454, next_article.js#abandon),
    // whose handoff defers PTT's Back as for exitOwner; null otherwise.
    this.exitOpen = null;
    // The list layer below a held article as the exit found it, before its
    // handoff hides it from the hold (article_hold.js#layerBelow).
    this.exitBelow = null;
    // The controller of the page the app holds itself that the exit left (#546).
    this.exitLocal = null;
    // The terminal's content, hidden while the login screens leave (#348).
    this.blankTerminal = null;
    // PTT's last login screen that sat still, as drawn ({ lines, forceWidth,
    // enhance }), and the end of watching for the next one (#348).
    this.loginFrame = null;
    this.unwatchLogin = null;
    // That screen, frozen on the login page as it leaves.
    this.frozenLogin = null;
    // Until the login page has slid in over the kept page (_loginCovers).
    this.loginSlide = null;
    // That page slides away after the login.
    this.loginLeaves = false;
    // The page revealed during a handoff, being swiped away over the page a
    // Back would show next, or null.
    this.layerExit = null;
    this.listeners = [];
    this.stack = core.navigationStack;
    this._listen(window, 'pointerdown', event => this._start(event), true);
    this._listen(window, 'pointermove', event => this._move(event), { capture: true, passive: false });
    this._nativeTouchMove = event => {
      // Cancel native scrolling only after horizontal intent is established.
      // Canceling pointermove alone can leave a native fling that eats the next tap.
      if (event.touches.length === 1 && this.track?.gesture.operation) this._consume(event);
    };
    this._listen(window, 'pointerup', event => this._end(event), true);
    this._listen(window, 'pointercancel', event => this._end(event, true), true);
    this._listen(window, 'click', event => {
      if (performance.now() >= this.suppressClickUntil) return;
      this._consume(event);
      this.diag.log('clickSuppressed', event);
    }, true);
    this._listen(window, 'contextmenu', event => {
      if (this.leftUnder != null) return this._consume(event);
      if (this.track?.gesture.operation || this.opened) {
        const reason = this.track?.gesture.operation ? 'gesture' : 'drawer-open';
        this._consume(event);
        this.core.debugRecorder?.log('contextMenu.blocked', {
          reason, target: contextTargetKind(event.target),
          pointer: ['touch', 'mouse', 'pen'].includes(event.pointerType) ? event.pointerType : 'unknown',
          touchSource: !!event.sourceCapabilities?.firesTouchEvents,
          preventedFinal: event.defaultPrevented,
        });
      }
    }, true);
    this._listen(window, 'keydown', event => this._key(event), true);
    this.diag = new DrawerDiagnostics(this);
    this.diag.listen((target, type, listener, options) => this._listen(target, type, listener, options));
    this._listen(window, 'resize', () => this._resize());
    if (window.visualViewport) this._listen(window.visualViewport, 'resize', () => this._resize());
    this._refresh = () => this.update();
    core.buf.addEventListener('viewUpdate', this._refresh);
    core.buf.addEventListener('screenSettled', this._refresh);
    this.unsubscribeMobile = core.onMobileChange(this._refresh);
    // The swipes need the article's toolbar. A cover lifted without a screen
    // change of its own (its bound, or a result opened under it) changes it
    // with no screen update.
    this.unsubscribeContext = core.onScreenContextChange?.(this._refresh);
    this.update();
  }

  _listen(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    this.listeners.push(() => target.removeEventListener(type, listener, options));
  }

  available() {
    const core = this.core;
    return !!(core.mobile && easyReadingOn(readValuesWithDefault()) &&
      !serializedOpHint(core) &&
      core.conn?.isConnected && core.view.useEasyReadingMode && core.buf.startedEasyReading &&
      !core.buf.easyReadingFunctionMode && actionsNow(core).threadNav);
  }

  // An easy-reading article list (#32) or a smooth-scrolling board list (#53)
  // swipes right to go back, under the same preference; neither has a drawer.
  // The kind of list, or null.
  listSwipeLevel() {
    if (!easyReadingOn(readValuesWithDefault()) || !this._showsList()) return null;
    return [PAGE.ARTICLE_LIST, PAGE.BOARD_LIST].find(level => this._leaveable(level)) || null;
  }

  // A mail in article easy reading (#196) swipes right to go back like an
  // article, but has no drawer: its shortcuts are an article's (push, thread,
  // author), which a mail refuses.
  mailSwipeable() {
    const core = this.core;
    return !!(easyReadingOn(readValuesWithDefault()) && this._articleLeaveable() &&
      actionsNow(core).mail);
  }

  // The kind of page a contact starting now would swipe, or null.
  _swipeLevel() {
    if (easyReadingOn(readValuesWithDefault()) && this._leaveable(PAGE.LOCAL)) return PAGE.LOCAL;
    return this.available() || this.mailSwipeable() || this._heldLeaveable() ? PAGE.ARTICLE : this.listSwipeLevel();
  }

  // An article held over the list layer it was opened from
  // (article_hold.js#layerBelow) can be left for that layer, by Back or a
  // swipe right (leaveHeldArticle), whatever PTT shows; it has no drawer.
  _heldLeaveable() {
    const core = this.core;
    if (!core.mobile || !easyReadingOn(readValuesWithDefault())) return false;
    const below = core.articleHold?.layerBelow();
    return !!below && this.stack.revealable() === below.layer;
  }

  // The next article opens (next_article.js#opening) over an article opened
  // from the list layer below it, which a Back leaves for that layer.
  _openingLeaveable() {
    const core = this.core;
    if (!core.nextArticle?.opening || !core.mobile || !easyReadingOn(readValuesWithDefault())) return false;
    const layer = this.stack.articleListLayer?.();
    return !!layer && this.stack.revealable() === layer;
  }

  update() {
    this.stack.update();
    // Resize events already adapt an open panel or cancel its active drag.
    // A temporary PTT footer mismatch must not dismiss that open panel.
    if (this.core.buf.easyReadingResizeInFlight && this.root && !this.track) return;
    // A failed open may have covered the page a finger holds.
    this.opening?.sync();
    const available = this.available() || this.mailSwipeable();
    this._updateSwipeable(available);
    const identity = this._shownIdentity();
    // A list being swiped or left stays while it can be left: its own paging
    // redraws the screen meanwhile.
    // During a handoff the page shown is the revealed one, whatever PTT draws
    // meanwhile: a swipe or the drawer on it goes on (#119). The page that
    // takes over is checked afresh.
    if (this.stack.handingOff) {
      this.identity = null;
      return;
    }
    const leaving = this.track?.level || (this.exitUnderlay && this.exitLevel);
    // An open left while loading (#450), or whose page a finger is on (#455),
    // stays so whatever PTT draws meanwhile.
    const lost = this.exitOwner || this.track?.loading ? false
      : this.track?.tabs ? !this.core.mainView.rootElement()
      : this.exitHeld || this.track?.held ? !this.core.articleHold?.layerBelow()
      : leaving && leaving !== PAGE.ARTICLE ? !this._leaveable(leaving) :
        !available || (this.identity && identity !== this.identity);
    if (lost) this.close(true);
    this.identity = identity;
  }

  // The article PTT shows, to tell it from another.
  _shownIdentity() {
    const { board, author, title } = articleIdentity(this.core);
    return [board, author, title, this.core.easyReading?._articleKey].join('\n');
  }

  // The browser leaves horizontal moves on the real screen to a swipe while
  // its page can be swiped, a page whose open a Back may leave included. So does it
  // under a page the app holds itself, beside which a finger may come down.
  _updateSwipeable(available = this.available() || this.mailSwipeable()) {
    const swipeable = available || this._leavableEntry(this.entry) || !!this.listSwipeLevel() ||
      !!(askedLocalPage(this.core) || shownLocalPage(this.core));
    this.core.view.mainDisplay.classList.toggle('articleHorizontalGestures', swipeable);
    this._setNativeTouchMove(swipeable);
  }

  // Whether a Back may leave the open `entry` is the page of.
  _leavableEntry(entry) {
    return !!entry && (entry.waiting || (entry.loading && !!entry.owner));
  }

  _setNativeTouchMove(enabled) {
    if (this.nativeTouchMoveEnabled === enabled) return;
    this.nativeTouchMoveEnabled = enabled;
    const surface = this.core.view.mainDisplay;
    if (enabled) surface.addEventListener('touchmove', this._nativeTouchMove, { capture: true, passive: false });
    else surface.removeEventListener('touchmove', this._nativeTouchMove, true);
  }

  _start(event) {
    if (event.isPrimary) {
      this.suppressClickUntil = 0;
      this.leftUnder = null;
    }
    if (event.pointerType !== 'touch') return;
    // The page sliding away, left or blank after a failed open, takes nothing.
    if (this._slidingOut()?.some(({ node }) => node.contains(event.target))) {
      if (event.isPrimary) this.leftUnder = event.pointerId;
      return;
    }
    // A second finger lets go of the page the first is on.
    if (this.track?.loading) return this._cancel();
    if (event.isPrimary) this._landBack();
    this.entry?.land();
    if (this.entry) return this._startOnLoading(event, this.entry);
    if (this.stack.handingOff) return this._startOnLayer(event);
    if (this.track) {
      this._cancel();
      return;
    }
    if (this._startOnTabs(event)) return;
    if (this._openingLeaveable()) return this._startOnLoading(event, null);
    this.opening?.land();
    // The list shown while a page of the app's own is asked for from it: a swipe
    // right gives the open up, with no page to slide away.
    const asked = !!askedLocalPage(this.core);
    const level = asked ? PAGE.LOCAL : this._swipeLevel();
    if (!event.isPrimary || !level || this._otherModalOpen()) return;
    if (this.settling) {
      if (!this.opened || !this.root) return;
      // A fresh contact is intentional input, unlike the opening drag's release.
      this._finishDrawerSettle(true);
    }
    const target = this._under(event);
    // A held article shows on its hold's cover, over the real screen.
    const held = level === PAGE.ARTICLE && !this.opened && this._heldLeaveable();
    const surface = held ? this.core.articleHold.cover?.el : shownSurface(this.core);
    if (!this.opened && (!surface?.contains(target) || target.closest(EXCLUDED))) return;
    if (!this.opened && (this.core.mobileSelectMode || !window.getSelection().isCollapsed)) return;
    const width = window.innerWidth;
    // A held article's cover, and what the finger touched beside a page
    // landed under it, are outside the real screen, whose native scrolling
    // the swipe stops (_setNativeTouchMove).
    const touched = this.opened || this.core.view.mainDisplay.contains(event.target) ? null : event.target;
    this.track = {
      id: event.pointerId,
      level,
      held,
      asked,
      touched,
      gesture: new ArticleHorizontalGesture({
        width, opened: this.opened, allowExit: true, allowOpen: level === PAGE.ARTICLE && this.available(), x: event.clientX, y: event.clientY, t: event.timeStamp
      })
    };
    touched?.addEventListener('touchmove', this._nativeTouchMove, { capture: true, passive: false });
  }

  // What a contact that has just come down is on. A page still sliding is put
  // in its place first (entry.land, opening.land, _landBack, _finishLayerExit),
  // and `event.target` is what was there before: beside a page not yet there,
  // the page below.
  _under(event) {
    return document.elementFromPoint(event.clientX, event.clientY) || event.target;
  }

  // Whether a contact is on the page `surface`, which still slides: on it, or
  // on the strip where it has yet to arrive. The page below takes no touch
  // there, so the contact goes to what holds them both.
  _onSliding(surface, event) {
    if (surface.contains(event.target)) return true;
    const box = screenBox(surface);
    return event.target.contains(surface) && event.clientX >= box.left && event.clientX < box.right &&
      event.clientY >= box.top && event.clientY < box.bottom;
  }

  // The surfaces of a page on its way out by itself, or null: the one a Back
  // left, or a loading page whose open failed or was given up.
  _slidingOut() {
    if (this.stack.handingOff && this.exitSlide) return this.exitSurfaces;
    return this.entry?.leaving && !this.entry.held ? this.entry.surfaces : null;
  }

  // Input meets a page sliding back into place after a short swipe, or the
  // page under a failed open's (#459): the slide ends at once, and the input
  // is on the page that shows.
  _landBack() {
    if (this.entry?.leaving && !this.entry.held) this.entry.end();
    else if (this.exitSettling && !this.stack.handingOff) this._removeExit();
  }

  // A tap has acted as the finger lifted: the click that may follow is not
  // another.
  skipClick() {
    this.suppressClickUntil = performance.now() + 400;
  }

  // A page revealed during a handoff is the page (#119): a swipe right on it
  // is a Back made meanwhile, which shows the next lower page at once while
  // PTT follows (#125); a swipe left on a revealed article opens its drawer,
  // whose actions wait for the real page to take over.
  _startOnLayer(event) {
    if (this.track) return this._cancel();
    // The contact lands on the page the finished swipe shows, or the one a
    // short swipe leaves in place; its touch events still go to what it touched.
    const finished = this._finishLayerExit();
    const target = this._under(event);
    const layer = this.stack.shownLayer();
    if (!layer || !event.isPrimary || !easyReadingOn(readValuesWithDefault()) || this._otherModalOpen()) return;
    if (this.settling) {
      if (!this.opened) return;
      this._finishDrawerSettle(true);
    }
    if (this._startOnTabs(event)) return;
    const allowExit = !!this.stack.nextReveal();
    const allowOpen = this.stack.showsArticleLayer();
    if (!this.opened) {
      if (!layer.el.contains(target) || target.closest(EXCLUDED) || !(allowExit || allowOpen)) return;
      if (this.core.mobileSelectMode || !window.getSelection().isCollapsed) return;
    }
    this.track = {
      id: event.pointerId,
      level: null,
      layer,
      touched: finished ? event.target : layer.el,
      gesture: new ArticleHorizontalGesture({
        width: window.innerWidth, opened: this.opened, allowExit, allowOpen, x: event.clientX, y: event.clientY, t: event.timeStamp
      })
    };
    this.track.touched.addEventListener('touchmove', this._nativeTouchMove, { capture: true, passive: false });
  }

  // A swipe on a page of the main view goes to the tab beside it (#596,
  // main_view.js), on the real page as on its live copy: left as an open to the
  // next one, right as an exit to the one before. A card is a button there and
  // the swipe may begin on it. Returns whether the contact is the main view's.
  _startOnTabs(event) {
    const { mainView } = this.core;
    if (!event.isPrimary || !mainView?.tabbed) return false;
    mainView.land();
    const target = this._under(event);
    const sides = mainView.swipe(target);
    if (!sides) return false;
    if (target.closest(EXCLUDED_ON_TABS) || this._otherModalOpen() ||
        this.core.mobileSelectMode || !window.getSelection().isCollapsed) return true;
    const width = window.innerWidth;
    this.track = {
      id: event.pointerId,
      level: null,
      tabs: true,
      touched: event.target,
      gesture: new ArticleHorizontalGesture({
        width, openWidth: width, opened: false, allowExit: sides.prev, allowOpen: sides.next, x: event.clientX, y: event.clientY, t: event.timeStamp
      })
    };
    event.target.addEventListener('touchmove', this._nativeTouchMove, { capture: true, passive: false });
    return true;
  }

  _moveTabs(event, track) {
    if (this._otherModalOpen()) return this._cancel();
    const previousAxis = track.gesture.axis;
    const { operation, distance } = track.gesture.move(event.clientX, event.clientY, event.timeStamp);
    this.diag.move(event, track, previousAxis);
    if (!operation) return;
    this._consume(event);
    this.core.mainView.drag(operation === 'open' ? 1 : -1, distance);
  }

  // A page whose open is still under way (#455): `entry`, sliding in or in
  // its place until PTT answers, or, without one, the article a next article
  // opens on, under its veil. A swipe right on it is the Back that leaves the
  // open (leaveHeld); it has no drawer. Nothing of the open stops until the
  // release: a page let go short is where the open left it. An entry whose
  // open no Back can leave (no owner) takes no swipe either.
  _startOnLoading(event, entry) {
    if (!event.isPrimary || this.root || (this.exitUnderlay && !entry?.waiting) || this._otherModalOpen()) return;
    if (entry && !this._leavableEntry(entry)) return;
    const main = this.core.view.mainDisplay;
    const surface = entry ? main : this.core.nextArticle.veilShown() || this.core.articleHold?.cover?.el || main;
    if (!this._onSliding(surface, event)) return;
    const touched = main.contains(event.target) ? null : event.target;
    this.track = {
      id: event.pointerId,
      level: null,
      loading: true,
      entry,
      touched,
      gesture: new ArticleHorizontalGesture({
        width: window.innerWidth, opened: false, allowExit: true, allowOpen: false, x: event.clientX, y: event.clientY, t: event.timeStamp
      })
    };
    touched?.addEventListener('touchmove', this._nativeTouchMove, { capture: true, passive: false });
  }

  _moveLoading(event, track) {
    if (this._otherModalOpen()) return this._cancel();
    const previousAxis = track.gesture.axis;
    const snapshot = track.gesture.move(event.clientX, event.clientY, event.timeStamp);
    this.diag.move(event, track, previousAxis);
    if (!snapshot.operation) return;
    this._consume(event);
    const page = track.entry || this.opening || this._beginOpening();
    if (!page.held) {
      const at = page.hold();
      // The open has failed, and the page is sliding out.
      if (at == null) return this._cancel();
      track.gesture.takeFrom(at);
    }
    this.exitDistance = track.gesture.distance;
    if (!this.frame) this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (page.held) page.dragTo(this.exitDistance);
    });
  }

  _beginOpening() {
    const { stack } = this;
    this.opening = new OpeningPage(this.core, { layer: stack.revealable(), title: stack.title, appBar: stack.appBar }, page => {
      if (this.opening === page) this.opening = null;
    });
    return this.opening;
  }

  // The open the contact found under way has ended, its page in place, before
  // the finger moved it: the contact goes on as one on the page shown.
  _loadingOver(track) {
    return track.entry ? this.entry !== track.entry : !this.opening && !this._openingLeaveable();
  }

  _move(event) {
    const track = this.track;
    if (!track || event.pointerId !== track.id) return;
    if (track.tabs) return this._moveTabs(event, track);
    if (track.loading) {
      if (!this._loadingOver(track)) return this._moveLoading(event, track);
      track.loading = false;
      track.level = this._swipeLevel();
      track.held = track.level === PAGE.ARTICLE && this._heldLeaveable();
      if (!track.level) return this._cancel();
    }
    const left = track.layer ? this.stack.shownLayer() !== track.layer : track.asked ? !askedLocalPage(this.core) : this._swipeLevel() !== track.level;
    if (left || this._otherModalOpen()) return this._cancel();
    const previousAxis = track.gesture.axis;
    const snapshot = track.gesture.move(event.clientX, event.clientY, event.timeStamp);
    this.diag.move(event, track, previousAxis);
    if (this.opened || snapshot.operation) {
      this._consume(event);
      if (snapshot.operation) {
        if (snapshot.operation === 'exit' && track.layer) {
          this._ensureLayerExit(track.layer);
          this.exitDistance = snapshot.distance;
          if (!this.frame) this.frame = requestAnimationFrame(() => {
            this.frame = null;
            if (this.layerExit) paintSurfaces(this.layerExit.surfaces, this.exitDistance);
          });
          return;
        }
        if (track.asked) return;
        if (snapshot.operation === 'exit') {
          this.exitLevel = track.level;
          this.exitHeld = !!track.held;
          this._ensureExit();
          this.exitDistance = snapshot.distance;
          if (!this.frame) this.frame = requestAnimationFrame(() => {
            this.frame = null;
            this._paintExit(this.exitDistance);
          });
          return;
        }
        this._ensurePanel();
        this.core.setModalOpen(MODAL_SOURCE, true);
        this.reveal = snapshot.reveal;
        if (!this.frame) this.frame = requestAnimationFrame(() => {
          this.frame = null;
          this._paint(this.reveal);
        });
      }
    }
  }

  _end(event, canceled = false) {
    const track = this.track;
    if (event.pointerId === this.leftUnder) {
      this.leftUnder = null;
      this.skipClick();
    }
    if (!track || event.pointerId !== track.id) return;
    this._dropTrack();
    if (!track.gesture.operation) {
      if (this.opened && track.gesture.axis) {
        this._consume(event);
        this.skipClick();
      }
      return;
    }
    this._consume(event);
    this.skipClick();
    const result = track.gesture.release(event.timeStamp, canceled);
    if (track.tabs) return this.core.mainView.release(result.opened || result.exit);
    if (track.asked) return result.exit && askedLocalPage(this.core)?.dismiss();
    if (track.loading) return result.exit ? this._leaveDragged({ fromSwipe: true }) : (this.entry || this.opening)?.letGo();
    if (track.gesture.operation === 'exit') {
      return track.layer ? this._settleLayerExit(result.exit) : this._settleExit(result.exit, { fromSwipe: true });
    }
    this._settle(result.opened);
  }

  _cancel() {
    const track = this.track;
    if (!track) return;
    const opened = track.gesture.opened;
    const operation = track.gesture.operation;
    this._dropTrack();
    if (!operation) return;
    this.skipClick();
    if (track.tabs) return this.core.mainView.release(false);
    if (track.loading) return (this.entry || this.opening)?.letGo();
    if (operation === 'exit') return track.layer ? this._settleLayerExit(false) : this._settleExit(false);
    this._settle(opened);
  }

  _dropTrack() {
    this.track?.touched?.removeEventListener('touchmove', this._nativeTouchMove, true);
    this.track = null;
  }

  // The revealed page and its App Bar slide over the page a Back would show
  // next. The real page does not take over meanwhile.
  _ensureLayerExit(layer) {
    if (this.layerExit) return;
    const next = this.stack.nextReveal();
    const underlay = createUnderlay(this.core, next?.layer || null, next?.title || '', next?.appBar || null);
    const surfaces = [...raiseSurfaces([this.exitUnderlay]), ...raiseSurfaces([layer.el])];
    // The layer paints over its own App Bar's underlay; both stay under the
    // page a Back left while it still slides away.
    const over = !!this.exitSlide;
    if (over) this.exitUnderlay.style.zIndex = '3';
    layer.el.style.zIndex = over ? '4' : '153';
    freezeScroll(layer.el);
    this.layerExit = { layer, below: next?.layer || null, underlay, surfaces, slide: null, release: this.stack.holdSwap() };
  }

  _settleLayerExit(commit) {
    const exit = this.layerExit;
    if (!exit) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = null;
    exit.slide?.();
    exit.committed = commit;
    exit.slide = slideSurfaces(exit.surfaces, commit ? window.innerWidth : 0, () => {
      exit.slide = null;
      this._dropLayerExit(commit && this.stack.shownLayer() === exit.layer);
    });
  }

  // A committed swipe still sliding away is a Back already made: it counts
  // before any input that follows it, so a second Back is never absorbed. One
  // sliding back is in its place at once.
  _finishLayerExit() {
    const exit = this.layerExit;
    if (!exit?.slide) return false;
    this._dropLayerExit(exit.committed && this.stack.shownLayer() === exit.layer);
    return true;
  }

  // Ends a swipe on a revealed page: `back` makes it a Back during the
  // handoff, which reveals the page shown under it; otherwise the page stays.
  _dropLayerExit(back = false) {
    const exit = this.layerExit;
    if (!exit) return;
    this.layerExit = null;
    exit.slide?.();
    exit.layer.el.removeEventListener('touchmove', this._nativeTouchMove, true);
    releaseSurfaces(exit.surfaces);
    exit.underlay.remove();
    if (back) {
      stopAndroidFling();
      this.stack.backDuringHandoff();
    } else if (exit.below && exit.below !== this.stack.shownLayer()) {
      // A Back made meanwhile some other way may already show the page below.
      if (exit.below.prepare) exit.below.prepare();
      else exit.below.hide();
    }
    exit.release();
  }

  // Another modal owns input; an open drawer or exit underlay is our own.
  _otherModalOpen() {
    const own = this.root || this.exitUnderlay ? 1 : 0;
    return (this.core.modalShown && !own) || this.core._openModals?.size > own;
  }

  // Stop the pending paint frame, and what follows the drawer's slide.
  _stopMotion() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.drawerSlide?.();
    this.drawerSlide = null;
  }

  _consume(event) {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }

  // A session opens an entry from the shown page, enters it, or abandons the
  // open: the shown page is kept, bound or dropped as the lower page.
  // `owner`: the article open's OpenOwner, which a Back while the article's
  // page loads stops (#453).
  captureListLayer(owner = null) {
    this.stack.captureList();
    this._beginEntry(owner);
  }

  // `owner`: the open's OpenOwner, which a Back while the board's page loads
  // stops (#452).
  captureHomeLayer(board, owner = null) {
    this.stack.captureHome(board);
    this._beginEntry(owner);
  }

  // The home search sheet opens over the dashboard (#224): the dashboard is
  // copied as the pending lower page, and nothing slides until a board is
  // chosen (enterHomeLayer). Returns the copy, or null.
  holdHomeLayer() {
    return this.stack.holdHome();
  }

  // `board` was chosen from the copy `held`: the board slides in over it.
  // Returns whether that entry now holds the screen. `owner`: as for
  // captureHomeLayer.
  enterHomeLayer(held, board, owner = null) {
    if (!this.stack.nameHome(held, board)) return false;
    this._beginEntry(owner);
    return !!this.entry;
  }

  // The search ended without a board: the copy `held` is no lower page.
  dropHomeLayer(held) {
    if (held && this.stack.pending === held) this.dropPendingLayer();
  }

  // The dashboard opens a board list (the class root, #229). `owner`: as for
  // captureHomeLayer (#474).
  captureHomeListLayer(title, owner = null) {
    this.stack.captureHomeList(title);
    this._beginEntry(owner);
  }

  // `owner`: the open's OpenOwner, which a Back while the board's page loads
  // stops (#450).
  captureBoardListLayer(board, namesBoard = true, owner = null) {
    this.stack.captureBoardList(board, namesBoard);
    this._beginEntry(owner);
  }

  // An article shortcut search keeps its source article alive under the
  // results (#49); its results slide in once they present (slideInOver).
  captureArticleLayer() {
    return this.stack.captureArticle();
  }

  // A jump by code from the article captured as `left` (#281) has ended:
  // `landed`, the article found, which PTT has already answered, slides in
  // from the right over `left`, as an opened entry does (#36), and stacks on
  // it; otherwise `left` is no lower page.
  landJump(left, origin) {
    const over = () => {
      this._coverLocal();
      this._beginEntry();
    };
    if (this.stack.jumpLanded(left, origin, over)) this.entry?.answered();
  }

  // The page the app holds itself, shown until now, lies under the page coming in:
  // its live layer shows it from here on.
  _coverLocal() {
    shownLocalPage(this.core)?.cover();
  }

  // A page the app holds itself (#546), which PTT was asked for from the shown
  // article list (NavigationStack.captureList), has its first rows: `open` puts it
  // on screen, and it slides in over that list and stacks on it. `page()`: the page
  // of the stack it is. Returns whether it opened.
  openLocalPage(open, page) {
    if (!this.core.mobile || this.stack.handingOff) return false;
    this.stack.captureListAgain();
    this._endPages();
    open();
    this._beginEntry();
    this.stack.enterLocal(page());
    this.entry?.answered();
    this._updateSwipeable();
    return true;
  }

  // Leaves that page, or the open of it while PTT is asked. Returns whether it did;
  // without the list's live layer under it the page closes in place.
  leaveLocalPage() {
    if (!this.core.mobile) return false;
    if (askedLocalPage(this.core)) return this._leaveAsked();
    if (this.sendingBack || this.stack.handingOff) return false;
    this._landBack();
    this.entry?.land();
    return !this.exitUnderlay && !this.root && this._leaveable(PAGE.LOCAL) && this._leaveShown();
  }

  // The reader leaves the open before its page shows: the list stays, as a page a
  // Back revealed, usable at once, while PTT leaves what it was asked for.
  _leaveAsked() {
    const page = askedLocalPage(this.core);
    if (!page || this.exitUnderlay || this.stack.handingOff) return false;
    const owner = page.asking;
    const captured = this.stack.captureListAgain();
    if (!captured) return false;
    this._dropTrack();
    this.exitOwner = owner;
    const kept = this.stack.keepShown(captured, {
      board: captured.board, standIn: { kind: PAGE.LOCAL, doc: page.doc.name, board: captured.board, kept: true },
      present: this._presentKept(PAGE.LOCAL),
      waitFor: [next => this._awaitPtt(next)],
      send: () => this._sendBack(PAGE.LOCAL),
      ...this._handoffParts(),
      bring: page.bringList()
    });
    if (kept) return owner.abandon();
    this.exitOwner = null;
    return false;
  }

  // The real screen, which PTT has already answered, slides in from the right
  // over `cover`, a copy of the page it was opened from shown over it, with
  // that page's `title` and `appBar` beside it. The cover goes with the
  // motion.
  slideInOver(cover, title, appBar) {
    this._endPages();
    if (this.exitUnderlay || this.stack.handingOff) return void cover.destroy();
    this.entry = new StackEntry(this.core, { kind: PAGE.ARTICLE, layer: cover, title, appBar }, entry => {
      cover.destroy();
      this._entryEnded(entry);
    });
    this.entry.answered();
  }

  bindListLayer() {
    // The article of an open a Back left (#453): PTT is there now, and is
    // brought back from it, under the list revealed; nothing is entered.
    if (this._abandonedPresented(PAGE.ARTICLE) || this.leavesOpen()) return;
    this.openOwner = null;
    this.stack.enterArticle();
    this.entry?.answered();
  }

  // The open under way will not show its page: the board's entry screens could
  // not be left, or PTT went silent on them (board_note_skip.js). Its session
  // gives the reader back the page left (OpenOwner#lose), or, left by a Back,
  // that Back hears of it. No open: PTT's screen is the reader's own.
  openLost() {
    if (this.entry?.loading) this.entry.lose();
    else (this.exitOwner || this.openOwner)?.lose();
  }

  // PTT answered the open with a message meant for the reader (a board it does
  // not let in, #494), which takes any key: the page shows it.
  openShowsMessage() {
    if (this.exitOwner) this.exitOwner.settle('failed');
    else this.entry?.answered();
  }

  dropPendingLayer() {
    this.openOwner = null;
    if (this.entry?.loading) this.entry.failed(this.stack.takePending());
    else this.stack.dropPending();
  }

  // Opening an entry from the shown page slides the new page in over it (#36).
  // `owner`: the open's OpenOwner, if a Back may leave it while loading.
  _beginEntry(owner = null) {
    this.openOwner = owner;
    const ahead = this.entry?.waiting ? this.entry : null;
    if (!ahead) this._endPages();
    const from = this.stack.pending;
    if (!from?.layer || this.exitUnderlay || this.stack.handingOff) return;
    // Its page came in at the tap, before PTT had followed the last Back.
    if (ahead) ahead.goOn(from, owner);
    else this.entry = new StackEntry(this.core, from, entry => this._entryEnded(entry), { owner });
    if (ahead || owner) this._updateSwipeable();
  }

  _entryEnded(entry) {
    if (this.entry === entry) this.entry = null;
  }

  // ---- The loading page of an open that waits for PTT to follow a Back (#540)

  // The action kept for the page Back revealed (Handoff.remember) decides: one
  // that opens a page has its loading page in, over that page, or coming in as
  // soon as the page left has slid away; nothing is sent for it until PTT is
  // there. Without one that page slides back out. Called whenever either
  // changes.
  syncAhead() {
    if (!this.stack.handingOff) return;
    const { action, layer } = this.stack.handoff;
    if (action?.opens !== 'page') {
      if (!this.entry?.waiting) return;
      this.entry.withdraw();
      layer?.show(true);
      return;
    }
    if (this.entry) this.entry.comeBack();
    else {
      if (!this.exitSurfaces || this.exitSlide || this.loginLeaves) return;
      this._dropFrozenLogin();
      this.entry = new StackEntry(this.core, null, entry => this._entryEnded(entry), { surfaces: this.exitSurfaces });
      this._updateSwipeable();
    }
    // The page under it takes no touch, on the strip still to be covered too:
    // the contact is on the page coming in (_onSliding).
    layer?.show(false);
  }

  // The handoff ends `how` (NavigationStack._end) while that page is over the
  // one revealed, its `layer`: once PTT is there, the page keeps the surfaces,
  // the underlay and the layer from here on; on any other end it goes at once.
  // Returns whether it keeps them.
  endAhead(how, layer) {
    const { entry } = this;
    if (!entry || entry.underlay) return false;
    if (how === 'presented' && layer) {
      this.exitUnderlay.removeAttribute('data-article-exit-underlay');
      entry.keepBelow(this.exitUnderlay, layer);
      return true;
    }
    entry.end();
    return false;
  }

  // A Back, or a swipe right, on that page: the open is given up and the page
  // it was made on stays. Returns whether there was one.
  _leaveAhead() {
    const { entry } = this;
    if (!entry?.waiting) return false;
    if (this.stack.handingOff) this.stack.backDuringHandoff();
    else entry.withdraw();
    if (entry.held) entry.letGo();
    return true;
  }

  // The pages sliding by themselves, or held by a finger, end in place.
  _endPages() {
    if (this.track?.loading && this.track.gesture.operation) {
      this._dropTrack();
      this.skipClick();
    }
    // One that waits for PTT to follow a Back goes with its open (syncAhead).
    if (!(this.entry?.waiting && this.stack.handingOff)) this.entry?.end();
    this.opening?.end();
  }

  leaveGoneArticle() {
    if (!this.stack.leaveGone()) return false;
    this.update();
    return true;
  }

  // A leave is on its way to PTT, from the moment Back is made (#459): other
  // input waits for the swap.
  holdsInput() {
    return this.stack.handingOff && !this.sendingBack && !this.stack.loginOnTop();
  }

  // The exit's own modal must not block keys on the revealed page. A drawer
  // or another overlay covering that page still owns its input.
  acceptsHandoffInput({ back = false } = {}) {
    return !this._otherModalOpen() && (back || !this.root);
  }

  // A Back made meanwhile reveals the next lower page at once, and PTT follows
  // it (#125). A drawer open on the revealed page closes first, as a sheet does.
  backDuringHandoff() {
    if (this.stack.loginOnTop()) return;
    if (this.root) return this.close();
    this._finishLayerExit();
    if (this.track?.loading) this._leaveTrack();
    if (!this._leaveAhead()) this.stack.backDuringHandoff();
  }

  // The inbox's new-mail item opens the mailbox from the shown page (#325):
  // that page is kept as the lower page (NavigationStack.captureMailbox).
  // Returns the captured page, or null.
  captureMailboxLayer() {
    return this.stack.captureMailbox();
  }

  // PTT shows the mailbox list the page `left` was left for: with `origin`,
  // the route back to it, the list slides in over it once presented, now
  // when it already is (landMailbox); otherwise `left` is no lower page.
  mailboxEnded(left, origin) {
    if (this.stack.mailboxEnded(left, origin)) this.landMailbox();
  }

  // The mailbox list presented over the page captured for it slides in from
  // the right over that page and stacks on it. Returns whether it did.
  landMailbox() {
    if (!this.stack.mailboxLanding()) return false;
    this._coverLocal();
    this._beginEntry();
    this.stack.pagePresented(PAGE.ARTICLE_LIST);
    this.entry?.answered();
    return true;
  }

  // A session presented a real page: an article list, a board list or the
  // home dashboard. `another`: a board list other than the one shown before.
  pagePresented(kind, { another = false } = {}) {
    // The page of an open a Back left (#450): PTT is there now, and is brought
    // back from it; the page left stays revealed.
    if (this._abandonedPresented(kind, another)) return;
    this.openOwner = null;
    if (kind === PAGE.ARTICLE_LIST && this.landMailbox()) return;
    // The list under a page the app holds itself, back after a jump from that page
    // that opened nothing: it is the page's again. A mailbox opened from the page is
    // presented in steps, the first before the list knows it is one (landMailbox).
    const local = kind === PAGE.ARTICLE_LIST && !this.stack.handingOff && !this.stack.pending?.toMailbox &&
      shownLocalPage(this.core);
    if (local) return local.restPresented();
    // The digest or a gem directory (#325), which PTT has already answered,
    // slides in over the list it was opened from and stacks on it.
    if (kind === PAGE.ARTICLE_LIST && this.stack.gemLanding()) {
      if (!this.entry?.loading) this._beginEntry();
      this.stack.pagePresented(kind);
      return this.entry?.answered();
    }
    if (this.entry?.loading && kind === this.entry.from) {
      // A board list opened from a board list's row, such as a class group,
      // stacks over it like a board.
      if (kind === PAGE.BOARD_LIST && another) {
        this.stack.enterBoardList();
        return this.entry.answered();
      }
      // The page an open came from, presented again: nothing was entered.
      this.dropPendingLayer();
    } else if (kind === PAGE.ARTICLE_LIST && this.stack.searchLanding()) {
      // A list search's results, which PTT has already answered, slide in
      // over the list searched and stack on it (#303).
      this._beginEntry();
      this.stack.pagePresented(kind);
      return this.entry?.answered();
    } else if (this.entry?.loading && kind === PAGE.BOARD_LIST && this.stack.opensList()) {
      // The board list the dashboard opened (the class root, #229).
      this.stack.enterBoardList();
      return this.entry.answered();
    }
    this.stack.pagePresented(kind);
    this.entry?.answered();
  }

  // Back from an article, an article list or a board list opened from a board
  // list (←, system Back, the toolbar) reveals the lower page the same way the
  // article swipe does. Returns true when it took the key.
  handleBack(event) {
    if (!isPlainBack(event)) return false;
    // PTT's login screens on top take no Back: the login finishes or fails.
    if (this.stack.loginOnTop()) return true;
    this._landBack();
    this.entry?.land();
    if (this.sendingBack || this.stack.handingOff || this.entry || this.track || this.exitUnderlay || this.root) return false;
    return !this._otherModalOpen() && this._leaveShown();
  }

  // Leaves the page shown for the page below it, as PTT shows it now. A page a
  // finger holds (#455) slides away from where it is. Returns whether it left.
  _leaveShown(options) {
    const core = this.core;
    const page = this.entry || this.opening;
    const level = [PAGE.LOCAL, PAGE.ARTICLE, PAGE.ARTICLE_LIST, PAGE.BOARD_LIST].find(level => this._leaveable(level));
    const shown = level === PAGE.LOCAL || (level === PAGE.ARTICLE ? core.buf.pageState === 3 : this._showsList());
    const layer = this.stack.revealable();
    if (!level || !shown || !layer || (page && page.layer !== layer)) return false;
    this.exitLevel = level;
    this._ensureExit(null, this._yieldPage());
    this._settleExit(true, options);
    return true;
  }

  // Back from an article held over the list it was opened from (#361: an
  // open from that list failed, article_hold.js#layerBelow): the article
  // slides away over that list's live layer as from any article, and PTT
  // follows without a guessed key (_sendHeldBack). A swipe right on the
  // held article takes the same exit (_start, `track.held`). Returns true
  // when it took the key.
  leaveHeldArticle(event) {
    return isPlainBack(event) && this.leaveHeld();
  }

  // Any Back over a held article (a Back key above, Android's Back and the
  // host's through history_back_guard, whatever PTT shows, even a screen
  // that takes no key): see leaveHeldArticle. A Back while the next article
  // opens over an article opened from a list (#361) leaves the same way:
  // the open stops and holds the article (next_article.js#abandon), and its
  // veil slides away with it. A finger on a page whose open is under way
  // (#455) does not hold up the Back. Returns whether it left.
  leaveHeld() {
    if (this.sendingBack || this.stack.handingOff) return false;
    this._landBack();
    if (this.exitUnderlay || this.root || this._otherModalOpen()) return false;
    if (this.track) {
      if (!this.track.loading) return false;
      if (this._leaveTrack()) {
        this._leaveDragged();
        return true;
      }
    }
    return this._leaveOpen();
  }

  // A Back leaves the page a finger is on: the finger acts on nothing any
  // more. Returns whether it was dragging that page.
  _leaveTrack() {
    const dragged = !!this.track.gesture.operation;
    this.leftUnder = this.track.id;
    this._dropTrack();
    return dragged;
  }

  // The Back from the page a finger holds while its open is under way (#455),
  // made by the release past half the screen or by a Back key: the one Back
  // would make of what the open has come to by now. A page no Back can leave
  // goes where its open sends it: to its place, or out after a failed open.
  _leaveDragged(options) {
    if (!this._leaveOpen(options) && !this._leaveShown(options)) (this.entry || this.opening)?.letGo();
  }

  // The open under way, or the article held after one (leaveHeld).
  _leaveOpen(options) {
    if (this._leaveAhead()) return true;
    if (askedLocalPage(this.core)) return !!askedLocalPage(this.core).dismiss();
    // A page still loading over the page it was opened from (#450).
    // One a finger holds is left the same way while no session has taken it
    // over: PTT answered with a message for the reader (openShowsMessage).
    if (this.entry) return (this.entry.loading || this.entry.held) && !!this.entry.owner && this._leaveEntry(options);
    const opening = this._openingLeaveable();
    if (!opening && !this._heldLeaveable()) return false;
    const next = this.core.nextArticle;
    const open = opening || (this.core.articleHold?.held && next?.opening) ? next.abandon() : null;
    if (!this._heldLeaveable()) {
      next?.releaseVeil?.();
      return false;
    }
    this.exitLevel = PAGE.ARTICLE;
    this.exitHeld = true;
    this.exitOpen = open || null;
    this._ensureExit(null, this._yieldPage());
    this._settleExit(true, options);
    return true;
  }

  // Leaves the page still loading (#450): its open stops
  // (OpenOwner#abandon), and the page, still blank, slides back out from
  // where it is, over the page it was opened from, which stacks under it as
  // under any opened page. PTT follows once the open settles (_sendAfterOpen).
  _leaveEntry(options) {
    const owner = this.entry.owner;
    if (!this.stack.pending?.layer || !owner.abandon()) return false;
    const adopted = this._yieldPage();
    this.stack.enterAbandoned(owner.kind);
    this.exitOwner = owner;
    this.exitLevel = owner.kind;
    this._ensureExit(null, adopted);
    this._settleExit(true, options);
    return true;
  }

  // The page moving by itself or under a finger, handed to the exit as it is
  // (StackEntry#yield); null without one.
  _yieldPage() {
    const page = this.entry || this.opening;
    this.entry = this.opening = null;
    return page?.yield() || null;
  }

  // Whether an open stopped by a Back has PTT where the session presenting
  // `kind` is: the opened page, which settles that open (_leaveEntry).
  _abandonedPresented(kind, another) {
    const owner = this.exitOwner;
    // The page a list was asked for lies over that list, which presents nothing.
    if (!owner?.pending || owner.kind === PAGE.LOCAL) return false;
    // An article open (#453) is settled by its article only.
    const opened = owner.kind === PAGE.ARTICLE ? kind === PAGE.ARTICLE
      : kind === PAGE.BOARD_LIST ? another || owner.fromHome : kind === PAGE.ARTICLE_LIST;
    return opened && owner.opened(kind);
  }

  // Whether a Back left an open whose page PTT may still show (#450): hints
  // of that page stay quiet over the page revealed.
  leavesOpen() {
    return !!this.exitOwner;
  }

  // `adopted`: the underlay and surfaces of a page moving already (_yieldPage).
  _ensureExit(shown = null, adopted = null) {
    if (this.exitUnderlay) return;
    const layer = shown ? shown.layer : this.stack.revealable();
    this.exitUnderlay = adopted ? adopted.underlay : shown ? createUnderlay(this.core, layer, shown.title, shown.appBar)
      : createUnderlay(this.core, layer, this.stack.title, this.stack.appBar);
    this.exitUnderlay.setAttribute('data-article-exit-underlay', '');
    this.exitUnderlay.dataset.preview = layer ? 'layer' : 'fallback';
    this.exitSurfaces = adopted ? adopted.surfaces : holdSurfaces(this.core);
    // The held article's cover slides with the page it covers, and so does
    // the next article's veil over them (#361), still on top.
    if (this.exitHeld) raiseCovers(this.core, this.exitSurfaces);
    const veil = this.core.nextArticle?.veilShown?.();
    this.exitVeil = !!veil && this.exitSurfaces.some(surface => surface.node === veil);
    freezeScroll(this.exitSurfaces[0].node);
    this.core.setModalOpen(MODAL_SOURCE, true);
  }

  _paintExit(distance) {
    paintSurfaces(this.exitSurfaces || [], distance);
  }

  // The exit goes on by itself: the page back into its place, or, once
  // `commit`, the Back it makes.
  _settleExit(commit, { fromSwipe = false } = {}) {
    if (!this.exitUnderlay) return;
    this._stopMotion();
    if (commit) return this._handoff(fromSwipe);
    this.exitSettling = true;
    this._slideExit(0, () => this._removeExit());
  }

  _slideExit(distance, done) {
    this.exitSlide?.();
    this.exitSlide = slideSurfaces(this.exitSurfaces, distance, () => {
      this.exitSlide = null;
      done();
    });
  }

  // Back is made (#459): the page revealed is live from here on, its taps and
  // keys remembered, while the page left slides away. PTT is sent its Back
  // once that page is gone and whatever else it waits for is over. The page
  // left then stays off screen over the revealed one, or the dark fallback,
  // until the real page is presented (#20, #28).
  _handoff(fromSwipe) {
    // The WebView starts its fling after release, even when horizontal
    // scrolling was filtered out. Stopped here, the next tap or long press
    // need not stop it; _afterSlide stops one that starts later.
    if (fromSwipe) stopAndroidFling();
    // The held article's list, read before the handoff hides its layer from
    // the hold (_sendHeldBack). Whether PTT shows it is read later (_awaitPtt).
    this.exitBelow = this.exitHeld ? this.core.articleHold?.layerBelow() || null : null;
    const identity = this._shownIdentity();
    // PTT is asked for no further page from the moment the reader leaves.
    const local = this.exitLevel === PAGE.LOCAL ? shownLocalPage(this.core) : null;
    local?.whenHome(() => {});
    this.stack.begin({
      level: this.exitLevel,
      sliding: true,
      waitFor: [
        next => this._slideExit(window.innerWidth, () => this._afterSlide(next, fromSwipe)),
        next => this._awaitPtt(next, identity)
      ],
      send: (jumpBack, revealed) => this._sendBack(this.exitLevel, jumpBack, revealed),
      cancel: () => this._settleExit(false),
      ...this._handoffParts(),
      bring: local ? local.bringList() : null
    });
  }

  // The page left is off the screen.
  _afterSlide(next, fromSwipe) {
    const h = this.stack.handoff;
    this._localSlidAway();
    // The veil slid away with the page (#361).
    if (this.exitVeil) this.core.nextArticle?.releaseVeil?.();
    this.exitVeil = false;
    // Not once the reader has touched the revealed page: the fling is its own.
    if (fromSwipe && !h?.touchedLayer) stopAndroidFling();
    h?.slidAway();
    this.syncAhead();
    next();
  }

  // A page the app holds itself is gone for good once it has slid away: the
  // terminal's screen, which holds the list, stands in for it off the screen until
  // that list is presented, as for any page left.
  _localSlidAway() {
    const page = this.exitLevel === PAGE.LOCAL && shownLocalPage(this.core);
    if (!page) return;
    this.exitLocal = page;
    page.left();
    const [left, ...others] = this.exitSurfaces;
    releaseSurfaces([left]);
    this.exitSurfaces = [...raiseSurfaces([this.core.view.mainDisplay]), ...others];
    freezeScroll(this.core.view.mainDisplay);
    this._paintExit(window.innerWidth);
  }

  // What PTT's Back waits for once the page left has slid away. An open left
  // while loading (#450), or the article a next article's open was left over
  // (#454), is over once that open has settled. An article held over its list goes
  // from the screen PTT shows (_heldBackFrom), read once it has settled: an
  // answer of PTT's may still be on its way into the screen (#433). Any other
  // page must still be the one PTT shows, or PTT's Back would leave another:
  // no key is guessed then, and the revealed page stays as one PTT did not
  // follow. After a reconnect PTT is brought there from any screen.
  _awaitPtt(next, identity) {
    const h = this.stack.handoff;
    const owner = this.exitOwner || this.exitOpen;
    if (owner) return void owner.whenAbandonSettled(result => setTimeout(() => this._sendAfterOpen(h, owner, result, next)));
    // The text PTT still shows is left by its own keys. From any other screen PTT is
    // brought to the page by its address.
    if (this.exitLevel === PAGE.LOCAL) {
      return this.exitLocal.whenHome(({ on }) => {
        if (h.routed || on === 'left') next();
        else if (on === 'elsewhere') next(() => h.bringLast());
        else h.openFailed();
      });
    }
    if (this.exitHeld) {
      const below = this.exitBelow;
      return this.core.buf.whenSettled(() =>
        this._sendAfterOpen(h, null, { on: this.core.articleHold.listBelow(below) ? 'left' : 'elsewhere' }, next));
    }
    if (h.routed || (this._leaveable(this.exitLevel) && identity === this._shownIdentity())) return next();
    h.openFailed();
  }

  // The open left has settled: PTT never left the page revealed, which its
  // session takes back; or PTT shows the opened page, which PTT's own Back
  // leaves as any Back from it; or nothing is known, and no key is guessed.
  // The article held over its list (#454) has its own Back from any screen
  // PTT has shown (_sendHeldBack): no key when PTT shows that list, the box's
  // one key over it, else the list's page address. Its hold lifts either way,
  // also when the layer has stalled meanwhile: the revealed list stays, and a
  // pull to refresh brings PTT to it. A hold that ended meanwhile leaves
  // nothing known.
  _sendAfterOpen(h, owner, result, next) {
    if (this.stack.handoff !== h) return;
    const unknown = result.on === 'failed' || (this.exitHeld && !this.core.articleHold.held);
    if (this.exitHeld && (h.stalled || unknown)) this.core.articleHold.leaveToList();
    if (!h.deferred || h.stalled) return;
    if (unknown) return h.openFailed();
    if (this.exitHeld) {
      this._heldBackFrom(result.on === 'left');
      return next(() => this._sendBack(PAGE.ARTICLE));
    }
    if (result.on === 'opened') {
      this.exitLevel = h.level = result.kind;
      if (result.kind === PAGE.ARTICLE) h.leavesArticle();
      return next(() => this._sendBack(result.kind));
    }
    next(() => {
      owner.resumeLeft();
      return true;
    });
  }

  // What every handoff shares: PTT's Back for a later Back, the reveal under
  // the page left, the end and the timeout's notice.
  _handoffParts() {
    const core = this.core;
    return {
      follow: (level, jumpBack, revealed) => this._sendBack(level, jumpBack, revealed),
      reveal: (layer, title, appBar) => this._revealUnder(layer, title, appBar),
      finish: () => this._removeExit(),
      cover: (on, left) => this._coverWithLogin(on, left),
      hint: () => core.view.flashListHint?.(i18n('stack_handoffTimeout'), STACK_NOTICE_MS)
    };
  }

  // PTT's Back from a page of kind `level`, sent past the exit's modal gate.
  _sendBack(level, jumpBack, revealed) {
    const core = this.core;
    // PTT is on the list already, or was brought there: no key leads to it.
    if (level === PAGE.LOCAL) {
      core.listSession.pageRelease();
      return true;
    }
    const record = recordFor(core);
    const bookmark = record.begin(level === PAGE.ARTICLE ? 'article-swipe-exit' : 'list-back-reveal');
    core.noteUserAction();
    // The exit surfaces hold the modal gate; release it only for the send:
    // the nav-key gate and the terminal's key handler refuse PTT's Back while
    // a modal is open. The release is transient, so a Back made just before it
    // and delivered after still counts (#125).
    core.setModalOpen(MODAL_SOURCE, false, { transient: true });
    this.sendingBack = true;
    let sent = false;
    try {
      // Back from a held article (leaveHeldArticle).
      sent = this.exitHeld && level === PAGE.ARTICLE ? this._sendHeldBack()
        : jumpBack?.kind === 'boardList' || jumpBack?.kind === 'userList'
        ? listRouter(core).run(jumpBack)
        : jumpBack
          ? !!core.aidNavigation?.backToLayer(jumpBack, revealed)
          // A sheet opened since Back was made does not hold it (#459).
          : core.sendNavKeyAsUser('ArrowLeft', { overModal: true });
    } finally {
      this.sendingBack = false;
      record.end(bookmark, sent ? 'done' : 'cancel');
      // A Back not sent either retries or cancels the exit, which releases it.
      core.setModalOpen(MODAL_SOURCE, true);
    }
    return sent;
  }

  // Where PTT is for the held article's Back (_sendHeldBack): on the list
  // below (`onList`), else under a box over it, else elsewhere.
  _heldBackFrom(onList) {
    this.exitHeldOnList = onList;
    this.exitHeldBox = onList ? null : this.core.articleHold?.boxBelow(this.exitBelow) || null;
  }

  // Back from the held article to the list layer below it: the hold lifts
  // with no key sent when PTT shows that list (article_hold.js#listBelow).
  // PTT's box over that list closes with its one key
  // (article_hold.js#closeBox). On any other screen (a page the open did not
  // expect) no key is guessed: PTT is brought to the list by the layer's page
  // address, or the layer stays as one PTT did not follow, with its message
  // (stack_handoff.js#bringFirst, #346, #347).
  _sendHeldBack() {
    const hold = this.core.articleHold;
    if (!hold.leaveToList()) return false;
    if (this.exitHeldOnList) return true;
    // A box PTT left over that list closes with its one key, and the list
    // it shows then is the layer's: the handoff waits for it as for any
    // Back, or stalls with its message.
    if (this.exitHeldBox) {
      hold.closeBox(this.exitHeldBox);
      return true;
    }
    return !!this.stack.handoff?.bringFirst();
  }

  // A later Back's lower page replaces the one shown under the page left.
  _revealUnder(layer, title, appBar) {
    const old = this.exitUnderlay;
    if (!old) return;
    this.exitUnderlay = createUnderlay(this.core, layer, title, appBar);
    this.exitUnderlay.setAttribute('data-article-exit-underlay', '');
    this.exitUnderlay.dataset.preview = layer ? 'layer' : 'fallback';
    old.remove();
  }

  // The current page can be left now, by any Back.
  // Whether a page of kind `level` is shown and can be left.
  // PTT shows a list. The class root (#229) is a board list drawn without a
  // list header, which pageState takes for a menu.
  _showsList() {
    const core = this.core;
    return core.buf.pageState === 2 || (core.buf.pageState === 1 && !!core.boardListSession?.showsClassRoot?.()) ||
      !!core.boardListSession?.leavesHeldToParent?.();
  }

  _leaveable(level) {
    if (level === PAGE.LOCAL)
      return !!(this.core.mobile && shownLocalPage(this.core) && this.core.conn?.isConnected && !serializedOpHint(this.core));
    if (level === PAGE.ARTICLE) return this._articleLeaveable();
    return level === PAGE.ARTICLE_LIST ? this._listLeaveable() : this._boardListLeaveable();
  }

  _articleLeaveable() {
    const core = this.core;
    return !!(core.mobile && core.conn?.isConnected && core.view.useEasyReadingMode && core.buf.startedEasyReading &&
      !core.buf.easyReadingFunctionMode && !serializedOpHint(core));
  }

  // An easy-reading article list showing its cards, idle.
  _listLeaveable() {
    const core = this.core;
    const ls = core.listSession;
    return !!(core.mobile && core.conn?.isConnected && core.view.listCards && core.buf.listRenderOwner === OWNER_ARTICLE_LIST &&
      ls?.state === 'active' && ls._renderMode === 'buffer' && !serializedOpHint(core));
  }

  // A smooth-scrolling board list showing its cards, idle, or 即時熱門看板
  // held after its refresh left it for 分類看板 (#411), which Back reveals.
  _boardListLeaveable() {
    const core = this.core;
    const bs = core.boardListSession;
    const shown = (bs?.state === 'active' && bs._renderMode === 'buffer') || !!bs?.leavesHeldToParent?.();
    return !!(core.mobile && core.conn?.isConnected && core.buf.listRenderOwner === OWNER_BOARD_LIST &&
      shown && !serializedOpHint(core));
  }

  _removeExit() {
    this._dropLayerExit();
    this.exitOwner = null;
    this.exitOpen = null;
    this.exitBelow = null;
    this.exitLocal = null;
    this.exitHeld = false;
    this.exitVeil = false;
    this.exitHeldOnList = false;
    this.exitHeldBox = null;
    if (!this.exitUnderlay) return;
    // A drawer opened on the revealed page owns the motion from then on.
    if (!this.root) this._stopMotion();
    this.exitSlide?.();
    this.exitSlide = null;
    if (!this.stack.handingOff) {
      const layer = this.stack.revealable();
      if (layer?.prepare) layer.prepare();
      else layer?.hide();
    }
    this._stopWatchingLogin();
    this.loginFrame = null;
    this._dropFrozenLogin();
    this._loginCovers(false);
    this._loginBar(false);
    this._blankTerminal(false);
    // Unless the loading page of an open made meanwhile has taken them over
    // (endAhead).
    if (this.entry?.underlay !== this.exitUnderlay) {
      // A page left while loading (#450) was blank as it slid away.
      for (const { node } of this.exitSurfaces) node.classList.remove('stackEntryLoading');
      releaseSurfaces(this.exitSurfaces);
      this.exitUnderlay.remove();
    }
    this.exitUnderlay = this.exitSurfaces = null;
    this.exitSettling = false;
    // A drawer opened on the revealed page keeps the modal they share.
    if (!this.root) this.core.setModalOpen(MODAL_SOURCE, false);
  }

  _ensurePanel() {
    if (this.root) return;
    this.previousFocus = document.activeElement;
    this.root = document.createElement('div');
    this.root.className = 'articleDrawerRoot nomouse_command';
    this.root.setAttribute('data-article-drawer', '');
    this.root.addEventListener('touchmove', this._nativeTouchMove, { capture: true, passive: false });
    this.root.addEventListener('click', event => {
      if (event.target === this.root && !this.settling) {
        this._consume(event);
        this.close();
      }
    });
    // A tap acts when the finger lifts: on Android, a tap that stops native
    // momentum left by the opening drag gets no click. A click that still
    // follows is suppressed; keyboard activation keeps the click handlers.
    this.root.addEventListener('pointerdown', event => {
      this.tap = event.pointerType === 'mouse' ? null : { id: event.pointerId, x: event.clientX, y: event.clientY, target: event.target };
    });
    this.root.addEventListener('pointerup', event => {
      const tap = this.tap;
      this.tap = null;
      if (!tap || tap.id !== event.pointerId) return;
      if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > ARTICLE_TAP_SLOP) return;
      const button = tap.target.closest?.('[data-article-shortcut]');
      if (button ? !button.contains(event.target) : tap.target !== this.root || event.target !== this.root || this.settling) return;
      this._consume(event);
      this.skipClick();
      this.diag.log('tapUp', event, { action: button?.getAttribute('data-article-shortcut') || null });
      if (button) this._runShortcut(ACTIONS.find(action => action.key === button.getAttribute('data-article-shortcut')));
      else this.close();
    });
    this.panel = document.createElement('div');
    this.panel.className = 'articleShortcutDrawer';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.panel.setAttribute('aria-label', i18n('articleShortcutDrawer_title'));
    this.panel.tabIndex = -1;
    // A gem item (#325) is a read-only copy with no thread on its board: the
    // drawer's actions keep their places, greyed.
    const gemArticle = !!mobileToolbarContext(this.core).gemArticle;
    for (const action of ACTIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'nomouse_command pttRipple';
      button.disabled = gemArticle;
      button.setAttribute('data-article-shortcut', action.key);
      button.textContent = i18n(action.label);
      button.addEventListener('click', event => {
        this._consume(event);
        this.diag.log('shortcutClick', event, { action: action.key });
        this._runShortcut(action);
      });
      this.panel.appendChild(button);
    }
    this.root.appendChild(this.panel);
    document.body.appendChild(this.root);
    this._geometry();
    this._paint(0);
    this.unregisterDismiss = this.core.registerSheetDismiss(() => this.close());
  }

  // An action from the drawer of a page revealed during a handoff is
  // remembered until the real page takes over (#119); one that cannot run
  // there then says so.
  _runShortcut(action) {
    const held = this.stack.handingOff;
    const gate = !this.opened ? 'closed' : this.settling ? 'settling' : !held && !this.available() ? 'unavailable'
      : mobileToolbarContext(this.core).gemArticle ? 'gem' : null;
    if (gate) return this.diag.log('shortcutRefused', null, { action: action.key, gate });
    this.close(true);
    const run = () => {
      if (!actionsNow(this.core).threadNav) {
        if (held) this.core.view.flashListHint?.(i18n('stack_actionNotRun'), STACK_NOTICE_MS);
        return;
      }
      this.core.noteUserAction();
      if (action.key === 'author' || action.key === 'thread') this.core.articleShortcutSearch.start(action.key);
      else this.core.view.sendKeyAsUser(action.key);
    };
    if (held) this.stack.whenReady(run, { opens: 'result' });
    else run();
  }

  _geometry() {
    if (!this.root) return;
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop || 0;
    const bottom = Math.min(top + (viewport?.height || window.innerHeight),
      document.getElementById('mobileToolbar')?.getBoundingClientRect().top ?? window.innerHeight);
    const height = Math.max(0, bottom - top);
    this.panel.style.height = height * DRAWER_HEIGHT + 'px';
    this.panel.style.top = top + height * DRAWER_TOP + 'px';
    this.panel.style.width = window.innerWidth * DRAWER_WIDTH + 'px';
  }

  _paint(reveal) {
    if (!this.panel) return;
    this.panel.style.transform = `translateX(${window.innerWidth * DRAWER_WIDTH - reveal}px)`;
  }

  _settle(opened) {
    if (!this.root && !opened) return;
    this._ensurePanel();
    this._stopMotion();
    this.opened = opened;
    this.settling = true;
    this.root.dataset.state = opened ? 'opening' : 'closing';
    this.diag.log('settle', null, { to: this.root.dataset.state });
    // Keep opening buttons as touch targets; their click handlers remain gated
    // until settling finishes or a fresh contact completes it early.
    this.panel.inert = !opened;
    const duration = slideDuration();
    this.panel.style.transition = `transform ${duration}ms ease-out`;
    this._paint(opened ? window.innerWidth * DRAWER_WIDTH : 0);
    this.drawerSlide = afterTransition([this.panel], duration, () => this._finishDrawerSettle(opened));
  }

  _finishDrawerSettle(opened) {
    this._stopMotion();
    this.settling = false;
    if (!opened) this._remove();
    else {
      this.root.dataset.state = 'open';
      this.diag.log('settle', null, { to: 'open' });
      this.panel.style.transition = '';
      this.panel.inert = false;
      this.panel.querySelector('button').focus({ preventScroll: true });
    }
  }

  _remove() {
    if (!this.root) return;
    this._stopMotion();
    this.unregisterDismiss?.();
    this.unregisterDismiss = null;
    this.root?.remove();
    this.root = this.panel = null;
    this.opened = this.settling = false;
    // The exit of a handoff keeps the modal they share.
    if (!this.exitUnderlay) this.core.setModalOpen(MODAL_SOURCE, false);
    if (this.previousFocus?.isConnected && this.previousFocus !== this.core.inputArea) {
      this.previousFocus.focus({ preventScroll: true });
    }
    this.previousFocus = null;
  }

  close(immediate = false) {
    if (this.track?.layer || this.track?.loading || this.track?.tabs) this._cancel();
    this._dropTrack();
    if (this.root) return immediate ? this._remove() : this._settle(false);
    // Leaving the article is what a handoff expects; it ends on its own.
    if (this.stack.handingOff) return;
    if (this.exitUnderlay) this._removeExit();
  }

  // Kept layers survive resizing: a revealed layer re-renders at the new
  // width when it is shown (fitViewport). A handoff keeps its swipes and
  // drawer, and the page left stays clear of the new width.
  _resize() {
    if (this.track?.tabs) this._cancel();
    this.core.mainView?.land();
    if (this.stack.handingOff && !this.entry) this._paintExit(window.innerWidth);
    if (!this.stack.handingOff && !this.exitOwner && (this.track || this.exitUnderlay)) this.close(true);
    else if (this.root) {
      this._geometry();
      this._paint(this.opened ? window.innerWidth * DRAWER_WIDTH : 0);
    }
  }

  _key(event) {
    if (!this.root) return;
    if (event.key === 'Escape') {
      this._consume(event);
      this.close();
    } else if (event.key === 'Tab') {
      this._consume(event);
      if (this.settling) return;
      const buttons = [...this.panel.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement);
      buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
    }
  }

  // The connection closed. A page with live layers below stays, with the
  // stack under it (#348): PTT is brought back behind it once logged in again.
  // Otherwise, or on logout, the stack goes with the connection.
  disconnected() {
    this.close(true);
    // The page underneath goes with the connection.
    this._endPages();
    const core = this.core;
    // A same-thread move under way shows the article it started from.
    const moving = core.threadJump?.pageShown() || null;
    // The live layers stay over the disconnect (#348), except at logout and
    // while a search trail is active: its recovery rebuilds the searches.
    const keeps = !core.logout?.active && easyReadingOn(readValuesWithDefault()) &&
      !core.articleShortcutSearch?.trail && (this.stack.awaitConnection() || this._keepCurrent(moving));
    if (keeps && moving) core.threadJump.yieldCover();
    if (!keeps) this.stack.disconnected();
  }

  // The page shown is kept as a live layer in its own place, as if Back had
  // revealed it: the real page has slid away under it, at once. `left`: the
  // page shown where PTT has gone on from it.
  _keepCurrent(left) {
    if (this.exitUnderlay || this.track || this.sendingBack) return false;
    return this.stack.keepCurrent({ left, present: this._presentKept(this.stack.currentKind()), ...this._handoffParts() });
  }

  // An empty mailbox answered the jump from `left`, a page with no route
  // back (#325): it stays shown in its own place as a layer PTT did not
  // follow (NavigationStack.keepUnrouted). Returns whether it stays.
  keepUnrouted(left, notice) {
    if (!left || this.exitUnderlay || this.track || this.sendingBack) return false;
    // It shows as the mailbox list's Back would reveal it.
    return this.stack.keepUnrouted(left, { present: this._presentKept(PAGE.ARTICLE_LIST), notice, ...this._handoffParts() });
  }

  // A jump by code from `left`, the page shown, found no such article
  // (#461): it stays shown in its own place, and PTT, on `board`'s list, is
  // brought back to it by `origin` as a Back from that list would bring it
  // (NavigationStack.keepMissed). Returns whether it stays.
  keepMissed(left, board, origin) {
    if (!left || this.exitUnderlay || this.track || this.sendingBack) return false;
    return this.stack.keepMissed(left, board, origin, {
      present: this._presentKept(PAGE.ARTICLE_LIST),
      send: (jumpBack, revealed) => this._sendBack(PAGE.ARTICLE_LIST, jumpBack, revealed),
      ...this._handoffParts()
    });
  }

  // What the reader asked for from `left`, the list shown, failed with PTT
  // silent or on an unknown screen (#495): it stays shown in its own place
  // with the message of `notice` (NavigationStack.keepLost). Returns whether it stays.
  keepLost(left, notice) {
    if (!left || this.exitUnderlay || this.track || this.sendingBack) return false;
    return this.stack.keepLost(left, { present: this._presentKept(PAGE.ARTICLE_LIST), notice, ...this._handoffParts() });
  }

  // PTT went on from `left`, the article shown, and the reader did not (#587):
  // it stays shown in its own place, kept apart from PTT, with the message of
  // `notice` (NavigationStack.keepApart). Returns whether it stays.
  keepApart(left, notice, options) {
    if (!left || this.exitUnderlay || this.track || this.sendingBack) return false;
    return this.stack.keepApart(left, { ...options, present: this._presentKept(PAGE.ARTICLE_LIST), notice, ...this._handoffParts() });
  }

  // Shows a kept page of kind `level` in place of the page shown, which has
  // slid away under it at once.
  _presentKept(level) {
    return (layer, title, appBar) => {
      this._coverLocal();
      this.exitLevel = level;
      this._ensureExit({ layer, title, appBar });
      this._paintExit(window.innerWidth);
    };
  }

  // PTT's login screens after a reconnect (#348) are the real page, stacked
  // over the kept layer: it slides in over the layer as a page opened over it
  // would (`on`), and slides away as a Back reveals the layer. The exit's
  // modal is released meanwhile, so the login screens take the reader's input.
  // PTT's main menu ends the login: the page leaves showing the last login
  // screen, frozen as drawn, never the main menu natively; the terminal stays
  // blank under it until the real page takes over (_removeExit). `left` is
  // told once that page has slid away.
  // Either way the page sliding is the whole area between the bars, opaque as
  // an ordinary login's: the login screen frozen as drawn (the terminal's grid
  // alone is smaller), under the App Bar of an ordinary login.
  _coverWithLogin(on, left) {
    if (!this.exitUnderlay) return left?.();
    this._loginCovers(false);
    this._dropFrozenLogin();
    // An open the connection took along is still sliding out.
    if (this.entry?.withdrawn) this.entry.end();
    this.loginLeaves = !on;
    if (on) {
      // The screen drawn now is the first login screen kept: it settled as
      // the login started (ReconnectResume._onSettled).
      this.loginFrame = this._screenFrame();
      this._watchLoginFrames();
      // From where the page is, off screen.
      this._freezeLogin(this.loginFrame, this.exitSurfaces[0]?.node.style.translate || '0px 0');
    } else {
      this._stopWatchingLogin();
      this._freezeLogin(this.loginFrame, '0px 0');
      this.loginFrame = null;
    }
    this._loginBar(true);
    this._blankTerminal(!on);
    this.core.setModalOpen(MODAL_SOURCE, !on);
    const slide = slideSurfaces(this.exitSurfaces, on ? 0 : window.innerWidth, () => {
      if (on) {
        // Arrived: the live terminal, identical, takes over from the frozen copy.
        this._dropFrozenLogin();
        return this._loginCovers(true);
      }
      if (!this.stack.loginOnTop()) {
        this._loginBar(false);
        this.loginLeaves = false;
      }
      left();
      this.syncAhead();
    });
    // The way in ends with the exit; the way out is always told.
    if (on) this.loginSlide = slide;
  }

  // Once the login page has slid in, the screen is an ordinary login's: the
  // terminal is smaller than the app area, and the kept page's underlay and
  // layers, which would show around it, are hidden until it leaves (#348).
  _loginCovers(on) {
    this.loginSlide?.();
    this.loginSlide = null;
    this.core.view.mainDisplay.parentNode?.classList.toggle('stackLoginCovers', on);
  }

  // The App Bar of an ordinary login, over black: no title of the kept page,
  // whose App Bar is under it, shows through.
  _loginBar(on) {
    document.getElementById('mobileAppBar')?.classList.toggle('stackLoginBar', on);
  }

  // The screen as drawn now, its rows copied.
  _screenFrame() {
    const screen = this.core.view.componentScreen?.props;
    if (!screen?.lines) return null;
    return { lines: this.core.buf.lines.map(cloneRow), forceWidth: screen.forceWidth, enhance: screen.enhance };
  }

  // Each login screen that sits still is kept as drawn. A frame is drawn
  // before it settles, so the main menu's first frame, which ends the login,
  // never replaces the login screen kept.
  _watchLoginFrames() {
    if (this.unwatchLogin) return;
    const core = this.core;
    const buf = core.buf;
    const keep = () => {
      if (buf.changed || isMainMenuRow(buf.getRowText(0, 0, buf.cols))) return;
      this.loginFrame = this._screenFrame() || this.loginFrame;
    };
    buf.addEventListener('screenSettled', keep);
    this.unwatchLogin = () => buf.removeEventListener('screenSettled', keep);
  }

  _stopWatchingLogin() {
    this.unwatchLogin?.();
    this.unwatchLogin = null;
  }

  // A login screen `frame`, over the terminal on the page sliding, from
  // `translate`: it slides with the page, filling the area between the bars.
  _freezeLogin(frame, translate) {
    if (!frame || this.frozenLogin) return;
    this.frozenLogin = new FrozenScreenLayer(this.core.view, 'login', frame, pageArea());
    const surface = raiseSurfaces([this.frozenLogin.el])[0];
    surface.node.style.translate = translate;
    // Laid out where it starts, so the slide away moves it.
    void surface.node.offsetWidth;
    this.exitSurfaces.push(surface);
  }

  _dropFrozenLogin() {
    const frozen = this.frozenLogin;
    if (!frozen) return;
    this.frozenLogin = null;
    this.exitSurfaces = this.exitSurfaces?.filter(surface => surface.node !== frozen.el) || null;
    frozen.destroy();
  }

  _blankTerminal(blank) {
    const content = blank ? this.core.view.mainContainer : this.blankTerminal;
    if (content) content.style.visibility = blank ? 'hidden' : '';
    this.blankTerminal = blank ? content : null;
  }

  destroy() {
    this._setNativeTouchMove(false);
    this.close(true);
    this._endPages();
    this.stack.clear();
    this.listeners.forEach(remove => remove());
    this.core.buf.removeEventListener('viewUpdate', this._refresh);
    this.core.buf.removeEventListener('screenSettled', this._refresh);
    this.unsubscribeMobile();
    this.unsubscribeContext?.();
    this.core.view.mainDisplay.classList.remove('articleHorizontalGestures');
  }
}
