// The live layer of a page the app holds by itself (#546, local_page.js): a copy of
// its element, as of any page of reading. The page's own rows are the real page, so
// taking over from the layer waits for nothing but PTT on the page it rests on.
import { PAGE } from './page_stack';
import { playInlinePreview } from '../render/inline_preview_slot';
import { endStick, readingPageKey } from './local_page_view';
import { StackReadingLayer, previewSlots, readingBox, scrollToRow, topRow } from './stack_reading_layer';

export class StackLocalLayer extends StackReadingLayer {
  // Of `opened`, the page `owner` (LocalPage) shows. Null when nothing of it shows.
  static capture(owner, opened, { inPlace = false } = {}) {
    const { page } = opened;
    const frame = page.screen?.props;
    const rect = page.shown && readingBox(page.el, inPlace);
    return frame?.lines && rect ? new StackLocalLayer(owner, opened, rect, frame, inPlace) : null;
  }

  constructor(owner, opened, rect, frame, inPlace) {
    super(owner.core.view, PAGE.LOCAL, { frame, rect, root: opened.page.el, inPlace });
    this.owner = owner;
    this.opened = opened;
    this.stick = endStick(this.el);
    opened.page.layers++;
  }

  // A reading key while a Back shows this copy: it scrolls at once, as the page would
  // (readingPageKey), and is no longer put back where the reader left it.
  takeKey(e) {
    const does = readingPageKey(this.owner.core, this, e);
    if (does === 'scrolled') this.held = true;
    return does;
  }

  // PTT presented the page this one lies over.
  restPresented() {
    this.owner.restPresented(this.opened);
  }

  alignReal() {
    const anchor = topRow(this.el);
    const { engaged } = this.stick;
    this.owner.showAgain(this.opened);
    if (!engaged) return scrollToRow(this.root, anchor);
    // The end asked for on this copy is the page's, which may read on.
    this.opened.page.stick.engage();
    return true;
  }

  hide() {
    this.stick.release();
    super.hide();
  }

  openTapped(core, id) {
    if (id.aid) return core.onAidClick(id.aid, id.board);
    const slot = previewSlots(this.root, id.video)[id.nth];
    if (slot) playInlinePreview(slot);
  }

  destroy() {
    super.destroy();
    this.opened.page.layers--;
    this.opened.page.release();
  }
}
