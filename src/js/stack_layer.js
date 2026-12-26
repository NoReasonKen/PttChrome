// What the live page layers of the stack (#25) share: a layer is revealed
// inert while the page above slides away, and usable during the handoff.
import { renderScreen } from './term_ui';
import { screenBox } from './stack_motion';

// How long a stack notice stays, such as a tapped entry that is gone.
export const STACK_NOTICE_MS = 4000;

// Input on a usable layer stays on the layer; nothing reaches the terminal.
export const LOCAL_INPUT = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'click', 'contextmenu', 'dblclick'];

// Whether `target` is in a link the browser opens by itself. An in-app link's
// href is only a placeholder (link_segment.js).
export function opensInBrowser(target) {
  const link = target.closest?.('a[href]');
  return !!link && link.getAttribute('href') !== '#';
}

// Keep input on a usable layer from reaching the terminal. A link in the copy
// still opens, as on the screen it copies: it needs no PTT, so it also works on
// a page kept over a disconnect (#469).
export function stopLocal(event) {
  event.stopPropagation();
  if (event.type === 'click' && event.target.closest?.('a[href]')) return;
  if (event.type === 'click' || event.type === 'contextmenu') event.preventDefault();
}

// Inert and hidden from assistive technology unless `usable`.
export function setUsable(el, usable) {
  el.inert = !usable;
  if (usable) el.removeAttribute('aria-hidden');
  else el.setAttribute('aria-hidden', 'true');
}

// Release a layer's screen copy once the current task's code has run. A
// layer is torn down from whatever reacts to the page shown, such as the home
// dashboard registering itself in a layout effect, and React refuses to
// unmount the roots the copy holds (its inline previews, its hover preview)
// while it is rendering. The copy is already off the page.
export function releaseScreenLater(screen) {
  if (screen) queueMicrotask(() => screen.release());
}

// A second instance of the shared screen renderer that re-renders a page's
// last presented frame over the real screen's box. It is rendered when the
// page is left. A list layer may retain one hidden, connected copy after entry
// so its next reveal can reuse layout; other retained copies stay detached
// until they are revealed.
export class ScreenCopyLayer {
  // A subclass provides `frame`, the frame it renders. `main`: the real
  // surface copied, the screen's unless the page has one of its own.
  constructor(view, kind, main = view.mainDisplay) {
    this.view = view;
    this.el = document.createElement('div');
    // Same classes and inline geometry as the real surface, so its CSS applies.
    this.el.className = main.className;
    // A copy made while the screen leaves scrolls like a page (stack_motion.js#freezeScroll),
    // and one made while the next article opens scrolls too (next_article.js#_still).
    this.el.classList.remove('stackLeaving', 'nextArticleStill');
    this.el.style.cssText = main.style.cssText;
    this.el.setAttribute('data-stack-layer', kind);
    setUsable(this.el, false);
    this.parent = main.parentNode;
  }

  // Render the stored frame over `rect`, the real screen's box.
  _renderOver(rect, forceWidth, enableLinkInlinePreview, enhance) {
    this.width = window.innerWidth;
    Object.assign(this.el.style, {
      position: 'absolute', left: rect.left + 'px', top: rect.top + 'px',
      width: rect.width + 'px', height: rect.height + 'px', margin: '0', translate: 'none', zIndex: '2'
    });
    // Recording belongs to the foreground screen, never a retained page copy.
    this.screen = renderScreen(this.frame.lines, forceWidth, enableLinkInlinePreview, false, this.el,
      { ...enhance, debugRecordButton: false });
  }

  hide() {
    this.el.remove();
    setUsable(this.el, false);
  }

  destroy() {
    this.hide();
    releaseScreenLater(this.screen);
    this.screen = null;
  }
}

// A frame of the real screen, kept as it was drawn and re-rendered where the
// real screen draws it: PTT's login screen on the login page sliding in or
// away after a reconnect (#348). `lines` are copied rows (PTT's buffer is
// written in place); `forceWidth` and `enhance` are those the screen drew it
// with. Given an `area` ({ left, top, right, bottom }), the layer fills it,
// the frame inset to the real screen's box, which can be smaller.
export class FrozenScreenLayer extends ScreenCopyLayer {
  constructor(view, kind, frame, area = null) {
    super(view, kind);
    this.frame = frame;
    const screen = screenBox(view.mainDisplay);
    const over = area || screen;
    this._renderOver({ left: over.left, top: over.top, width: over.right - over.left, height: over.bottom - over.top },
      frame.forceWidth, false, frame.enhance);
    if (area) {
      const inset = [screen.top - area.top, area.right - screen.right, area.bottom - screen.bottom, screen.left - area.left];
      Object.assign(this.el.style, { boxSizing: 'border-box', padding: inset.map(px => Math.max(0, px) + 'px').join(' ') });
    }
    this.parent.appendChild(this.el);
  }
}
