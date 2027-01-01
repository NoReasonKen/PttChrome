// A page of its own over easy reading: the user query page (#199,
// user_query.js) over the user list, and the page of PTT's own screen
// (screen_page.js) over the article list (an animated board entry screen, #292) or
// the article (its animation, #300). What is under it stays on screen, held,
// and shows at once when the page leaves.
//
// This is the page's shell, shared by all: it slides in from the right over
// the list's own area, follows the window's geometry, takes the keyboard's
// keys first (a window listener in the capture phase, the keypad's sticky
// Ctrl applied first), keeps taps on it away from the terminal, and a swipe
// right leaves it. On a phone its App Bar moves with it, over the App Bar of
// what is under it (over_list_motion.js, #451). What the page shows, which
// keys it answers and what leaving tells PTT stay with its owner.
import { flushSync } from 'react-dom';
import { LeavingPage, OverListMotion } from './over_list_motion';
import { slideDuration } from './stack_motion';
import { ArticleHorizontalGesture } from './article_horizontal_gesture';
import { inputPage } from './input_page';
import { takeStickyCtrl } from './mobile_layout';
import { keyEventPredatesModalClose } from './modal_key_gate';

// The terminal's mouse entrances listen on window: a tap on the page is not a
// tap on PTT's screen.
const MOUSE_INPUT = ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'];

// A keyboard key while a page over easy reading is open, for its `onKey`. The
// keypad's sticky Ctrl comes first, as at the terminal's own entrances
// (mobile_layout.takeStickyCtrl): the key goes on as the keypad's Ctrl+key
// (term_view.sendKeyAsUser), which the page judges as a key that is no keydown
// on window. Only while the page owns the keys: a sheet over it keeps its own,
// and a key that closed one (Esc) is already answered.
export function takePageKey(view, e, onKey) {
  const core = view && view.bbscore;
  const mine = inputPage(core) && view.sendKeyAsUser &&
    !keyEventPredatesModalClose(e.timeStamp, core.anyModalClosedAt);
  const mods = mine ? takeStickyCtrl(core, e) : null;
  if (!mods) return void onKey(e);
  e.preventDefault();
  e.stopImmediatePropagation();
  view.sendKeyAsUser(mods.key, mods);
}

export class OverListPage {
  // view: the terminal view (its mainDisplay gives the list's or the
  //   article's area).
  // marker: the page carries data-<marker>-page while shown and
  //   data-<marker>-leaving while it slides away.
  // className, label: the page's class names and its accessible name.
  // onKey(e): every keydown on window while the page is open.
  // canSwipe(): whether a swipe may leave the page now.
  // onSwipeLeave(): a swipe right left the page.
  constructor(view, { marker, className, label, onKey, canSwipe, onSwipeLeave }) {
    this.view = view;
    this._marker = marker;
    this._onKeyHandler = onKey;
    this._canSwipe = canSwipe;
    this._onSwipeLeave = onSwipeLeave;
    this._swipe = null;
    this._onKey = null;
    this._onResize = null;
    // The page's motion while it slides in, is dragged or slides back
    // (OverListMotion); null at rest.
    this._motion = null;
    // The App Bar of what is under the page.
    this._below = null;
    const el = document.createElement('div');
    el.className = className + ' nomouse_command';
    el.setAttribute('data-' + marker + '-page', '');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', label);
    this.el = el;
  }

  // Slide the page in over the list. `onPlaced` runs after every placement
  // (the open, a window resize), once the page's width is set. Returns
  // whether it opened: the list's area must be on the page.
  open(onPlaced) {
    const main = this.view && this.view.mainDisplay;
    if (!main || !main.parentNode) return false;
    const page = this.el;
    this._below = this.view.bbscore?._screenContext?.appBar || null;
    this._onPlaced = onPlaced || null;
    this.place();
    for (const type of MOUSE_INPUT) page.addEventListener(type, (e) => e.stopPropagation());
    this._bindSwipe(page);
    main.parentNode.appendChild(page);
    if (this._onPlaced) this._onPlaced();
    if (slideDuration()) this._move().slideIn();
    // The App Bar moves from the first frame on, so its title is the page's by
    // then: React would render it in a later task, a frame too late.
    const core = this.view.bbscore;
    flushSync(() => core?._refreshScreenContext?.());
    this._onResize = () => {
      this.place();
      if (this._onPlaced) this._onPlaced();
    };
    window.addEventListener('resize', this._onResize);
    this._onKey = (e) => takePageKey(this.view, e, this._onKeyHandler);
    window.addEventListener('keydown', this._onKey, true);
    return true;
  }

  // Over the list's own area (between the App Bar and the toolbar on mobile).
  // Only the sides are measured here (the terminal's). The top and bottom
  // edges are CSS: --term-top-inset (the App Bar) and --term-bottom-inset
  // (toolbar, the keypad over it and the safe area), both kept by
  // App._applyMobileGeometry, so the page follows every geometry change (the
  // keypad opening and closing, the soft keyboard, a resize) as the other
  // overlays do, and never measures a layout the keypad had shifted.
  place() {
    const main = this.view && this.view.mainDisplay;
    if (!main) return;
    const r = main.getBoundingClientRect();
    Object.assign(this.el.style, { left: r.left + 'px', width: r.width + 'px' });
  }

  // The page's motion, begun where the page is at rest.
  _move() {
    this._motion ||= new OverListMotion(this.el, this._below, {
      onUnder: (area) => this._bindSwipe(area),
      onEnd: () => { this._motion = null; }
    });
    return this._motion;
  }

  // A swipe right leaves the page; a swipe left does nothing (no drawer). A
  // finger that comes down while the page slides to its place finds it there
  // (#459). `target`: the page, or the strip beside it while it moves.
  _bindSwipe(target) {
    target.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.pointerType === 'mouse') return;
      this._motion?.land();
      if (!this._canSwipe()) return;
      this._swipe = {
        id: e.pointerId,
        gesture: new ArticleHorizontalGesture({
          width: this.el.getBoundingClientRect().width || window.innerWidth,
          opened: false, allowExit: true, allowOpen: false, x: e.clientX, y: e.clientY, t: e.timeStamp
        })
      };
    });
    target.addEventListener('pointermove', (e) => {
      const s = this._swipe;
      if (!s || s.id !== e.pointerId) return;
      const snap = s.gesture.move(e.clientX, e.clientY, e.timeStamp);
      if (snap.axis === 'vertical') {
        this._swipe = null;
        return;
      }
      if (snap.operation !== 'exit') return;
      const motion = this._move();
      if (!motion.held) motion.hold();
      motion.dragTo(snap.distance);
    });
    const end = (e, canceled) => {
      const s = this._swipe;
      if (!s || s.id !== e.pointerId) return;
      this._swipe = null;
      const r = s.gesture.release(e.timeStamp, canceled);
      if (r.exit) this._onSwipeLeave();
      // Let go short, or its owner keeps it (PTT cannot be left now).
      this._motion?.slideBack();
    };
    target.addEventListener('pointerup', (e) => end(e, false));
    target.addEventListener('pointercancel', (e) => end(e, true));
  }

  // Take the page away. slide: it slides out, from where it is, over the list,
  // which shows at once under it; otherwise it goes at once. `onGone` runs once
  // it is off the screen: until then it keeps what it shows.
  close(slide, onGone = () => {}) {
    if (this._onKey) window.removeEventListener('keydown', this._onKey, true);
    this._onKey = null;
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    this._onResize = null;
    this._onPlaced = null;
    this._swipe = null;
    const page = this.el;
    page.removeAttribute('data-' + this._marker + '-page');
    page.setAttribute('data-' + this._marker + '-leaving', '');
    page.inert = true;
    const at = this._motion ? this._motion.hold() : 0;
    this._motion?.end();
    const gone = () => {
      page.remove();
      onGone();
    };
    if (slide && slideDuration()) new LeavingPage(page, at, gone);
    else gone();
  }
}
