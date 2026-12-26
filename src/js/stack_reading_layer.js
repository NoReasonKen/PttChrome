// A live copy of a page of reading, an article or a page the app holds by
// itself (#546), kept underneath the page opened from it: a second instance of
// the shared screen renderer re-renders the page's whole last presented frame
// over its box, scrollable at its reading position, so revealing it shows the
// page at once. What only an article has is stack_article_layer.js's.
import { ScreenCopyLayer, setUsable } from './stack_layer';
import { screenBox } from './stack_motion';
import { AID_LINK_CLASS } from './article_link_target';
import { inlinePreviewHref, playInlinePreview } from '../render/inline_preview_slot';
import { previewedImage } from '../render/preview_image';

// The inline preview slots of `href` in `root`, top to bottom.
export const previewSlots = (root, href) =>
  [...root.querySelectorAll('.inlinePreviewSlot')].filter(slot => inlinePreviewHref(slot) === href);

// The row at the top of `scroller` and its offset from that top.
export function topRow(scroller) {
  const top = scroller.getBoundingClientRect().top;
  for (const row of scroller.querySelectorAll('[type="bbsrow"][srow]')) {
    const r = row.getBoundingClientRect();
    if (r.height && r.bottom > top + 1) return { srow: row.getAttribute('srow'), offset: r.top - top };
  }
  return null;
}

// Where `anchor`'s row starts in `scroller`'s content, or null.
function rowStart(scroller, anchor) {
  const row = anchor && scroller.querySelector(`[type="bbsrow"][srow="${anchor.srow}"]`);
  return row ? row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : null;
}

// Scroll `scroller` so that `anchor`'s row is back at its offset.
export function scrollToRow(scroller, anchor) {
  const row = anchor && scroller.querySelector(`[type="bbsrow"][srow="${anchor.srow}"]`);
  if (!row) return false;
  scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
  return true;
}

// The box of `root`, or the place it slid from (`inPlace`); null when it has
// none.
export function readingBox(root, inPlace = false) {
  const rect = inPlace ? screenBox(root) : root.getBoundingClientRect();
  return rect.width && rect.height ? rect : null;
}

export class StackReadingLayer extends ScreenCopyLayer {
  // A copy of `frame`, the last frame of the page in `root` (the screen's
  // element, or the page's own), over `rect`, its box. `inPlace`: that is the
  // place it slid from, for a copy that then slides with it.
  constructor(view, kind, { frame, rect, root = view.mainDisplay, inPlace = false }) {
    super(view, kind, root);
    this.frame = frame;
    this.root = root;
    this.inPlace = inPlace;
    this._hold = () => {
      this.held = true;
    };
    this._render(rect, frame.forceWidth);
    // The reading position by row. The copy lays out a long page's chunks
    // afresh, each at an estimated height until it comes into view, so the
    // real page's scroll offset would land elsewhere in it, or past its
    // end; the offset only stands in when no row shows.
    this.anchor = topRow(root);
    this.scrollTop = root.scrollTop;
    // The real page's content from that row down.
    this.tail = root.scrollHeight - (this.anchor ? root.scrollTop + this.anchor.offset : 0);
  }

  // The element that shows the page once it takes over from this layer.
  realRoot(_core) {
    return this.root;
  }

  // Put the real page at this layer's reading position: the same row at the
  // same offset from the top of the view.
  alignReal(core) {
    return scrollToRow(this.realRoot(core), topRow(this.el));
  }

  _render(rect, forceWidth) {
    this._renderOver(rect, forceWidth, this.frame.enableLinkInlinePreview, this.frame.enhance);
  }

  // Ready to be revealed at the current width; a width change renders the
  // stored frame again over the page's box. A page's own element may be off
  // the screen by then: it has the screen's box.
  fitViewport() {
    if (this.width === window.innerWidth) return true;
    const rect = readingBox(this.root, this.inPlace) || readingBox(this.view.mainDisplay, this.inPlace);
    if (!rect) return false;
    if (this.el.isConnected) this.anchor = topRow(this.el);
    this._render(rect, this.view.chh);
    this.scrollTop = null;
    this.tail = 0;
    if (this.el.isConnected) scrollToRow(this.el, this.anchor);
    return true;
  }

  // Visible, and usable when `usable`: it scrolls, and its input stays local.
  show(usable) {
    if (!this.el.isConnected) {
      this.parent.appendChild(this.el);
      this._place();
      // The renderer's commit and layout settle once the layer is attached:
      // each change of its content puts it back at the reading position, until
      // the reader scrolls it.
      this.held = false;
      this.resizes = new ResizeObserver(() => !this.held && this._place());
      for (const child of this.el.children) if (child !== this.spacer) this.resizes.observe(child);
      this.el.addEventListener('pointerdown', this._hold);
      this.el.addEventListener('wheel', this._hold, { passive: true });
    }
    setUsable(this.el, usable);
  }

  _place() {
    this._fitEnd();
    if (!scrollToRow(this.el, this.anchor) && this.scrollTop != null) this.el.scrollTop = this.scrollTop;
  }

  // The real page can end with rows of its own below the screen (the last row
  // bar): room for as much as it had below the reading position keeps that
  // position near the end reachable.
  _fitEnd() {
    if (!this.spacer) {
      this.spacer = document.createElement('div');
      this.spacer.setAttribute('aria-hidden', 'true');
    }
    this.spacer.style.height = '0';
    this.el.appendChild(this.spacer);
    const start = rowStart(this.el, this.anchor) ?? 0;
    this.spacer.style.height = Math.max(0, start + this.tail - this.el.scrollHeight) + 'px';
  }

  // Show `el`, a node the real page ends with (the next-article card after
  // a gone row, next_article.js#_afterGone), at the end of this copy, the
  // copy's reading position kept.
  appendEnd(el) {
    const top = this.el.scrollTop;
    const spacer = this.spacer?.parentNode === this.el ? this.spacer : null;
    this.el.insertBefore(el, spacer);
    if (spacer) this._fitEnd();
    this.el.scrollTop = top;
  }

  hide() {
    this.resizes?.disconnect();
    this.resizes = null;
    this.el.removeEventListener('pointerdown', this._hold);
    this.el.removeEventListener('wheel', this._hold);
    super.hide();
  }

  // What a tap on `target` chooses, by identity (#471): the article an
  // article code (AID) link names, or the video of an embed card by its URL,
  // `nth` telling apart cards of the same video. Null for anything else.
  tapOf(target) {
    const link = target.closest?.('a.' + AID_LINK_CLASS);
    if (link) return { aid: link.getAttribute('data-aid'), board: link.getAttribute('data-board') || '' };
    const slot = target.closest?.('.embedCover')?.closest('.inlinePreviewSlot');
    if (!slot) return null;
    const href = inlinePreviewHref(slot);
    return { video: href, nth: previewSlots(this.el, href).indexOf(slot) };
  }

  // What a tap on `target` opens (Handoff.remember's `opens`): a code link
  // jumps to a page only PTT knows; a video plays in the page.
  opensOf(target) {
    return this.tapOf(target).aid ? 'result' : null;
  }

  // A video asks PTT nothing: where no real page is about to take over
  // (PTT did not follow, no connection), it plays in this copy. Returns
  // whether it does; a code link never does.
  openHere(id) {
    const slot = id.video && previewSlots(this.el, id.video)[id.nth];
    if (slot) playInlinePreview(slot);
    return !!slot;
  }

  // A loaded image under a finger's tap opens in the viewer at once. Returns
  // whether `target` is one.
  openImage(core, target) {
    const image = previewedImage(target);
    if (image) this.showImage(core, image);
    return !!image;
  }

  // The viewer goes on over the real page once it has taken over.
  showImage(core, image) {
    if (core.articleGestures?.acceptsHandoffInput() === false) return;
    const shown = core.navigationStack.layerPage(this);
    core.imageViewer?.open(image, {
      shown,
      root: () => (this.el.isConnected ? this.el : this.realRoot(core)).querySelector('#mainContainer')
    });
  }
}
