// The motion of a page over easy reading (over_list_page.js): it slides in
// over what is under it, follows a finger, and slides back or away. On a phone
// it takes its App Bar along, over the title and lines of the page below
// (#451), as the stacked pages do (stack_motion.js). What is under it is live
// and stays still.
import { i18n } from './i18n';
import { SlidingPage } from './sliding_page';
import { lowerAppBar, raiseSurfaces, releaseSurfaces, slideDuration } from './stack_motion';

const appBar = () => document.getElementById('mobileAppBar');

// How far the page goes to be off the screen, in px: with its App Bar, the
// whole width of the screen; on a desktop, its own width.
const awayDistance = (page, bar) => bar ? window.innerWidth : page.getBoundingClientRect().width;

// The page alone (a desktop, which has no App Bar) keeps its place among the
// panels beside it as it slides.
const pageSurfaces = (page, bar) => bar ? raiseSurfaces([page, bar]) : [{ node: page, translate: '', transition: '', zIndex: '' }];

// The App Bar as it is now, to slide away with its page while the real one
// already shows the page below.
function copyOf(bar) {
  const copy = bar.cloneNode(true);
  for (const node of [copy, ...copy.querySelectorAll('[id], [data-key]')]) {
    node.removeAttribute('id');
    node.removeAttribute('data-key');
  }
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  return copy;
}

export class OverListMotion extends SlidingPage {
  // page: the page's element, in the document. below: the App Bar ({ title,
  // subtitle, time, byline }) of what is under it. onUnder(area): binds the
  // page's own input to `area`, the strip the page has uncovered. onEnd(): the
  // page is at rest in its place.
  constructor(page, below, { onUnder, onEnd }) {
    const bar = appBar();
    super(pageSurfaces(page, bar));
    this.page = page;
    this.bar = bar;
    this.onEnd = onEnd;
    this.underlay = bar ? this._createUnderlay(below, onUnder) : null;
  }

  // The lower page's App Bar, and under it an area that takes the input beside
  // the page: until the page is left, a finger there is on the page.
  _createUnderlay(below, onUnder) {
    const underlay = document.createElement('div');
    underlay.className = 'overListUnderlay';
    underlay.setAttribute('aria-hidden', 'true');
    underlay.appendChild(lowerAppBar(below?.title || i18n('mobileAppBar_defaultTitle'), below));
    const area = document.createElement('div');
    area.className = 'overListUnderArea nomouse_command';
    onUnder(area);
    underlay.appendChild(area);
    this.page.parentNode.insertBefore(underlay, this.page);
    return underlay;
  }

  slideIn() {
    this.dragTo(awayDistance(this.page, this.bar));
    // Commit the start position, so the slide starts from it.
    this.page.getBoundingClientRect();
    this.slideBack();
  }

  slideBack() {
    if (!slideDuration()) return this.end();
    this._slideTo(0, () => this.end());
  }

  // Input meets the page on its way to its place: it is there at once.
  land() {
    if (!this.held) this.end();
  }

  end() {
    clearTimeout(this.timer);
    this.held = false;
    releaseSurfaces(this.surfaces);
    this.underlay?.remove();
    this.onEnd();
  }
}

// The page on its way out, from `at` px beside its place; `onGone` runs once it
// is off the screen. The real App Bar is the lower page's from now on.
export class LeavingPage extends SlidingPage {
  constructor(page, at, onGone) {
    const bar = appBar();
    const copy = bar && copyOf(bar);
    if (copy) page.parentNode.insertBefore(copy, page);
    super(pageSurfaces(page, copy));
    this.dragTo(at);
    // Commit the start position, so the slide starts from it.
    page.getBoundingClientRect();
    this._slideTo(awayDistance(page, bar), () => {
      copy?.remove();
      onGone();
    }, 'ease-in');
  }
}
