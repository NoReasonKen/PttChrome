// The element of a page the app holds by itself (#546, local_page.js) and what it
// draws in it: the rows of a text read through PTT's pager, as an article shows its
// own (term_view.renderReadingPage), and under them the app's line that says what
// becomes of the reading (render/stop_line.js).
//
// The element lies over the terminal's (`mainDisplay`), in its box, and scrolls by
// itself. The terminal's keeps the list the text was asked from.
//
// An animation that came in the text's place plays on the same element, as PTT's own
// screen, with the text hidden under it until it ends (`play`, `stopPlay`).
import { createBottomStick } from './bottom_stick';
import { rowToText } from './comment_parse';
import { i18n } from './i18n';
import { articleReadingKey, handleArticleFindKey } from './easy_reading';
import { readValuesWithDefault } from './pref_storage';
import { releaseScreenLater } from './stack_layer';
import { createScreenCopy, drawScreenCopy } from './screen_copy';
import { scrollToRow, topRow } from './stack_reading_layer';

const MOUSE_INPUT = ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'];

// The last line of a page being read: why it stopped, that it goes on, or nothing
// once it is whole, whatever PTT did after its last page. A silent PTT is told in an
// article's words.
export function endLineText({ complete, stopped }) {
  if (complete && stopped !== 'changed') return '';
  if (stopped === 'silent') return i18n('reading_stopped');
  if (stopped) return i18n(`localPage_${stopped}`);
  return i18n('localPage_reading');
}

// The reading keys the page takes: how far each scrolls, and whether it leaves the
// page at the edge, as in an article (easy_reading.js#articleReadingKey).
const SCROLL_KEYS = Object.freeze({
  pageBack: { pages: -1, leaves: true },
  pageForward: { pages: 1, leaves: true },
  pageUp: { pages: -1 },
  pageDown: { pages: 1 },
  scrollPageDown: { pages: 1 },
  lineBack: { lines: -1, leaves: true },
  lineForward: { lines: 1, leaves: true },
  lineUp: { lines: -1 },
  lineDown: { lines: 1 },
  top: { to: 'top' },
  bottom: { to: 'bottom' }
});

// How the reading key `e` scrolls such a page, or undefined: asked for the key itself
// and for the toolbar's entry that sends it (LocalPage.scrollsBy).
export const readingPageScroll = e => SCROLL_KEYS[articleReadingKey(e)];

// What the key `e` does on such a page, `page` itself or the live layer of it a Back
// shows ({ el, stick }): 'browser' (its own), 'scrolled', 'leave', 'ignored', or null
// when the page has no use for it. The end is kept in sight as in an article
// (bottom_stick.js), whatever is read on, until the reader scrolls or types.
export function readingPageKey(core, { el: scroller, stick }, e) {
  const scroll = readingPageScroll(e);
  if (scroll?.to === 'bottom') {
    stick.engage();
    return 'scrolled';
  }
  stick.release();
  const find = handleArticleFindKey(core.view, e, readValuesWithDefault());
  if (find) return find === 'browser' ? 'browser' : 'ignored';
  if (!e.ctrlKey && !e.altKey && (e.key === 'Escape' || e.key === 'q')) return 'leave';
  const reading = articleReadingKey(e);
  if (reading === 'leave') return 'leave';
  if (reading === 'swallow') return 'ignored';
  if (!scroll) return null;
  if (scroll.to === 'top') scroller.scrollTop = 0;
  else {
    const end = scroller.scrollHeight - scroller.clientHeight;
    const by = scroll.pages || scroll.lines;
    if (scroll.leaves && (by < 0 ? scroller.scrollTop <= 0 : scroller.scrollTop >= end - 1)) return 'leave';
    const lines = scroll.pages ? core.easyReading?._turnPageLines || core.buf.rows - 2 : 1;
    scroller.scrollTop += by * lines * core.view.chh;
  }
  return 'scrolled';
}

// The stick of `el`, an element the screen's renderer has drawn in.
export const endStick = el => createBottomStick({ scroller: el, content: el.querySelector('#mainContainer') });

let instances = 0;

export class LocalPageView {
  // `doc`: what the page shows (page_stack.js).
  constructor(core, doc) {
    this.core = core;
    this.id = `${doc}\n${++instances}`;
    // The rows shown, and the text's rows they come from.
    this.rows = [];
    this._read = [];
    // The renderer's controller of this element (render/screen.js).
    this.screen = null;
    // The app's line under the rows (endLineText), or ''.
    this.endText = '';
    // PTT's screen while it plays here: { root, screen, at, live, onTap, onFrame }.
    this._play = null;
    // The live layers of this page in the stack: they share its rows.
    this.layers = 0;
    const el = this.el = document.createElement('div');
    el.className = 'main localPage nomouse_command';
    el.setAttribute('data-local-page', doc);
    // Nothing done on the page reaches the terminal under it.
    for (const type of MOUSE_INPUT) el.addEventListener(type, event => event.stopPropagation());
    el.addEventListener('click', () => this._play?.onTap());
    el.addEventListener('previewimage', event => {
      if (core.modalShown) return;
      core.imageViewer?.open(event.detail, {
        root: () => el.querySelector('#mainContainer'),
        shown: () => this.shown,
        usable: () => core.connectState === undefined || core.connectState === 1
      });
    });
  }

  get shown() {
    return this.el.isConnected;
  }

  get playing() {
    return !!this._play;
  }

  // Keeps the end in sight once the reader asked for it. The renderer keeps its
  // container for as long as the page shows its rows.
  get stick() {
    return this._stick ||= endStick(this.el);
  }

  show() {
    const { view } = this.core;
    view.syncLocalPageSurface();
    view.mainDisplay.parentNode.appendChild(this.el);
    this.place();
    this._render();
  }

  hide() {
    this._stick?.release();
    this.el.remove();
    this.stopPlay();
  }

  // PTT's screen takes the text's place, every settled frame of it while `live()`.
  play({ source, live, onTap }) {
    if (!this._play) {
      const root = createScreenCopy(source);
      const onFrame = () => this._play?.live() && this._drawScreen();
      const at = topRow(this.el);
      this._stick?.release();
      this._play = { root, screen: null, at, onFrame };
      this.el.appendChild(root);
      this.el.setAttribute('data-playing', '');
      this.place();
      this.core.buf.addEventListener('screenSettled', onFrame);
    }
    Object.assign(this._play, { live, onTap });
    this._drawScreen();
  }

  _drawScreen() {
    this._play.screen = drawScreenCopy(this.core, this._play.root, this.el) || this._play.screen;
  }

  // The text shows again, where the reader left it.
  stopPlay() {
    if (!this._play) return;
    const { root, screen, at, onFrame } = this._play;
    this._play = null;
    this.core.buf.removeEventListener('screenSettled', onFrame);
    root.remove();
    releaseScreenLater(screen);
    this.el.removeAttribute('data-playing');
    if (!this.shown) return;
    this.place();
    this._render();
    scrollToRow(this.el, at);
  }

  // Off the page for good, unless a live layer still shows its rows.
  release() {
    if (this.shown || this.layers) return;
    releaseScreenLater(this.screen);
    this.screen = null;
    this._stick = null;
  }

  // Over the terminal's box, wherever its own page has scrolled or slid to.
  place() {
    const { view, mobile } = this.core;
    const main = view.mainDisplay;
    const { el } = this;
    el.classList.toggle('mobileReflow', !!mobile && !this.playing);
    const { translate, transition } = el.style;
    const zIndex = el.classList.contains('stackMoving') ? el.style.zIndex : '3';
    el.style.cssText = main.style.cssText;
    Object.assign(el.style, {
      position: 'absolute', margin: '0', zIndex, translate, transition,
      left: main.offsetLeft + 'px', top: main.offsetTop + 'px'
    });
  }

  // The terminal's geometry changed: the page takes it, its reading position kept.
  fit() {
    if (!this.shown) return;
    if (this.playing) {
      this.place();
      return this._drawScreen();
    }
    const at = topRow(this.el);
    this.place();
    this._render();
    scrollToRow(this.el, at);
  }

  // Whether the rows shown start as `rows` do.
  starts(rows) {
    return rows.every((row, i) => !this.rows[i] || rowToText(row) === rowToText(this.rows[i]));
  }

  // The rows read so far, without PTT's blank rows after the end once they are the
  // `whole` page, over the last line `state` ({ complete, stopped }, PageReading)
  // calls for: a refresh of a whole page reads on under it. Rows read on are
  // added below, so the reader's place stays; another text starts at its top.
  draw(rows, state) {
    const endText = endLineText(state);
    const { whole } = state;
    if (rows === this._read && whole === this._whole && endText === this.endText) return;
    const another = !this.starts(rows);
    this._read = rows;
    this._whole = whole;
    this.rows = whole ? rows.slice(0, rows.findLastIndex(row => rowToText(row).trim()) + 1) : rows;
    this.endText = endText;
    if (this._play && another) this._play.at = null;
    if (this.shown && !this.playing) this._render();
    if (!another) return;
    this._stick?.release();
    this.el.scrollTop = 0;
  }

  _render() {
    this.screen = this.core.view.renderReadingPage(this.el, this.rows, this.id, this.endText) || null;
  }
}
