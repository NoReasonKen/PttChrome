// The page a next article opens on (#361), while a swipe right moves it
// (#455): the article read, its App Bar, a held article's cover and the
// open's veil slide over the list layer below. The open itself goes on
// untouched, and what it puts on the page meanwhile moves with it.
import { SlidingPage } from './sliding_page';
import { createUnderlay, holdSurfaces, raiseSurfaces, releaseSurfaces } from './stack_motion';

// The covers over the article's page: the cover of a held article
// (article_hold.js), and the next article's veil on top of it. Those not yet
// in `surfaces` are raised and added to slide with it. Returns whether any was.
export function raiseCovers(core, surfaces) {
  const veil = core.nextArticle?.veilShown?.();
  const missing = [core.articleHold?.cover?.el, veil].filter(node => node && !surfaces.some(s => s.node === node));
  surfaces.push(...raiseSurfaces(missing));
  if (missing.includes(veil)) veil.style.zIndex = '153';
  return missing.length > 0;
}

export class OpeningPage extends SlidingPage {
  // `below`: the list layer the article was opened from, with its title and
  // App Bar. `onEnd` runs once the page is back in its place.
  constructor(core, below, onEnd) {
    super(holdSurfaces(core));
    this.core = core;
    this.layer = below.layer;
    this.onEnd = onEnd;
    this.underlay = createUnderlay(core, below.layer, below.title, below.appBar);
    raiseCovers(core, this.surfaces);
  }

  hold() {
    const at = super.hold();
    this.sync();
    return at;
  }

  // The open may cover the page meanwhile (a failed open holds the article):
  // the new cover goes where the finger holds the page.
  sync() {
    if (this.held && raiseCovers(this.core, this.surfaces)) this.dragTo(this.distance);
  }

  letGo() {
    this._slideTo(0, () => this.end());
  }

  // Input for the page the open ended on ends its slide in place.
  land() {
    if (!this.held) this.end();
  }

  // A Back takes the page over from where it is: its surfaces and underlay,
  // which the caller releases. `onEnd` does not run.
  yield() {
    this.hold();
    // Commit the position, so the slide away starts from it.
    this.surfaces[0].node.getBoundingClientRect();
    this.held = false;
    return { underlay: this.underlay, surfaces: this.surfaces };
  }

  end() {
    clearTimeout(this.timer);
    this.held = false;
    releaseSurfaces(this.surfaces);
    this.underlay.remove();
    if (this.layer.prepare) this.layer.prepare();
    else this.layer.hide();
    this.onEnd(this);
  }
}
