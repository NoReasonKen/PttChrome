// Opening an entry slides the new page in over the page it is opened from
// (#36): the real screen comes in from the right over that page's live layer
// and shows only the loading state until PTT answers. A failed open slides it
// back out over that page. A finger can take the page meanwhile (#455): PTT's
// answer, or the open's failure, then shows on the page or its notice as it
// comes, and the motion it calls for waits for the finger to let go.
//
// An open made on a page Back has revealed, while PTT still follows that Back,
// has its loading page at the tap too (#540): one page over two waits. It
// comes in 'waiting', on the surfaces the page left has slid away, and nothing
// of the open is sent. Once PTT is there the open starts and the page goes on
// as its loading page (goOn); an open given up meanwhile slides it out again
// (withdraw).
import { HANDOFF_TIMEOUT_MS, HANDOFF_REACH_POLL_MS } from './page_stack';
import { SlidingPage } from './sliding_page';
import { createUnderlay, holdSurfaces, releaseSurfaces, paintSurfaces, freezeScroll } from './stack_motion';

// The loading state's owner while a page slides in.
const LOADING_OWNER = 'stackEntry';

export class StackEntry extends SlidingPage {
  // `from` is the captured page the entry is opened from: its kind, live layer
  // and title. `onEnd` runs once the motion is over. `owner`: the open's
  // OpenOwner (open_owner.js), which a Back while loading stops (#450).
  // `surfaces`: the raised surfaces of the page a Back left, for an open that
  // waits for PTT to follow it; `from` is not known yet then.
  constructor(core, from, onEnd, { owner = null, surfaces = null } = {}) {
    super(surfaces || holdSurfaces(core));
    this.core = core;
    this.from = null;
    this.layer = null;
    this.underlay = null;
    this.onEnd = onEnd;
    this.owner = null;
    // 'waiting' for PTT to follow the Back before the open, 'loading' until
    // PTT answers ('answered') or the open fails ('failed'); 'withdrawn' when
    // the open is given up while waiting, and 'ended' or 'yielded' once this
    // page is over.
    this.state = 'waiting';
    this.arrived = false;
    this.dropped = null;
    this.frame = null;
    if (from) this.goOn(from, owner);
    // The screen still holds the page opened from, and any fling on it.
    freezeScroll(core.view.mainDisplay);
    this._blank();
    paintSurfaces(this.surfaces, window.innerWidth);
    // Commit the start position, so the slide starts from it.
    void core.view.mainDisplay.offsetWidth;
    this._slide(0);
  }

  // The open starts, from the captured page `from` (as in the constructor):
  // the page goes on, where it is, as its loading page.
  goOn(from, owner = null) {
    const { core } = this;
    this._dropBelow();
    this.state = 'loading';
    this.from = from.kind;
    this.layer = from.layer;
    this.owner = owner;
    this.underlay = createUnderlay(core, from.layer, from.title, from.appBar);
    this.underlay.setAttribute('data-stack-entry-underlay', '');
    // A board's entry notice is still navigation data while its skip owner
    // handles it. Keep loading until the actual destination is presented.
    // Other articles, pauses and editors are PTT's answer.
    this.settled = () => {
      if ([3, 5, 6].includes(core.buf.pageState) && !core.boardNoteSkip?.active) this.answered();
    };
    core.buf.addEventListener('screenSettled', this.settled);
    this.restartBound();
  }

  // The Back has ended with this page still over the one it revealed: that
  // page's `underlay` and `layer` stay under it, no more than a picture, until
  // the open starts or this page is out.
  keepBelow(underlay, layer) {
    this.underlay = underlay;
    this.dropped = layer;
    layer.show(false);
  }

  // The open waiting for PTT is given up, by a Back or because it can not run:
  // its page slides back out, once the finger holding it lifts.
  withdraw() {
    if (!this.waiting) return;
    this.state = 'withdrawn';
    if (!this.held) this._slide(window.innerWidth);
  }

  // Another open is made before that page is out: it slides in again.
  comeBack() {
    if (!this.withdrawn) return;
    this.state = 'waiting';
    this._blank();
    this._slide(0);
  }

  // The bound on PTT's answer, counted from the open's first key. An unknown
  // outcome retains the normal fallback, but it must not uncover a notice
  // another bounded navigation owner is still handling, nor PTT's way back to
  // the main menu, which the open starts from (home_dashboard.js, #472).
  restartBound() {
    if (!this.loading) return;
    clearTimeout(this.bound);
    const { core } = this;
    const timeout = () => {
      if (this.loading && (core.boardNoteSkip?.active || core.homeDashboard?.leavesFavorites?.())) {
        this.bound = setTimeout(timeout, HANDOFF_REACH_POLL_MS);
        return;
      }
      this.answered();
    };
    this.bound = setTimeout(timeout, HANDOFF_TIMEOUT_MS);
  }

  get loading() {
    return this.state === 'loading';
  }

  get waiting() {
    return this.state === 'waiting';
  }

  get withdrawn() {
    return this.state === 'withdrawn';
  }

  // On its way out, or about to be: its open failed or was given up.
  get leaving() {
    return this.state === 'failed' || this.withdrawn;
  }

  // PTT answered the open: the new page shows it as it slides on.
  answered() {
    if (!this.loading) return;
    this.state = 'answered';
    this._showContent();
    if (this.arrived) this.end();
  }

  // The open failed: the new page slides back out, still loading, over the
  // page it came from, which the session's notice is about. `layer`, that
  // page's layer, is no lower page any more and goes with the motion.
  failed(layer) {
    if (this.waiting) return;
    this.state = 'failed';
    this.dropped = layer;
    if (!this.held) this._slide(window.innerWidth);
  }

  // Input for a page PTT has answered ends its slide in place.
  land() {
    if (this.state === 'answered' && !this.held) this.end();
  }

  // A finger takes the page (SlidingPage#hold); null, holding nothing, when
  // it is sliding back out.
  hold() {
    if (this.leaving) return null;
    this.arrived = false;
    return super.hold();
  }

  // The finger lets go without a Back: the page slides on to its place, or,
  // its open failed or given up meanwhile, back out.
  letGo() {
    this._slide(this.leaving ? window.innerWidth : 0);
  }

  // A Back while loading (#450), or from a page PTT answered under the finger
  // (#455): the page slides back out from wherever it is, as the page left by
  // that Back. The entry stops here, with no frame of its own, and hands over
  // the surfaces it holds (blank while it loads) and its underlay, which shows
  // the page it was opened from; the caller releases them. `onEnd` does not
  // run.
  yield() {
    clearTimeout(this.timer);
    clearTimeout(this.bound);
    cancelAnimationFrame(this.frame);
    this.core.buf.removeEventListener('screenSettled', this.settled);
    this.state = 'yielded';
    this.held = false;
    this.core.view.setListLoading?.(false, LOADING_OWNER);
    this.underlay.removeAttribute('data-stack-entry-underlay');
    return { underlay: this.underlay, surfaces: this.surfaces };
  }

  end() {
    this.state = 'ended';
    clearTimeout(this.timer);
    this.held = false;
    clearTimeout(this.bound);
    cancelAnimationFrame(this.frame);
    if (this.settled) this.core.buf.removeEventListener('screenSettled', this.settled);
    this._showContent();
    // PTT still follows the Back: its exit goes on with the surfaces, off
    // screen, and with what lies under them.
    if (!this.underlay) this.dragTo(window.innerWidth);
    else releaseSurfaces(this.surfaces);
    // The page opened from stays as the lower page, hidden, unless the open
    // was abandoned.
    if (!this.dropped && this.layer?.prepare) this.layer.prepare();
    else this.layer?.hide();
    this._dropBelow();
    this.onEnd(this);
  }

  // What shows under this page goes, with a layer that is no lower page.
  _dropBelow() {
    this.underlay?.remove();
    this.dropped?.destroy();
    this.underlay = this.dropped = null;
  }

  _blank() {
    for (const { node } of this.surfaces) node.classList.add('stackEntryLoading');
    this.core.view.setListLoading?.(true, LOADING_OWNER);
  }

  _showContent() {
    for (const { node } of this.surfaces) node.classList.remove('stackEntryLoading');
    this.core.view.setListLoading?.(false, LOADING_OWNER);
  }

  _slide(distance) {
    this.arrived = false;
    this._slideTo(distance, () => {
      this.arrived = true;
      if (this.state === 'answered') this.end();
      else if (this.leaving) this._endOut(distance);
    });
  }

  // The page that slid out puts the real screen back in place: its frame
  // fully off screen is painted first.
  _endOut(distance) {
    const node = this.surfaces[0].node;
    this.frame = requestAnimationFrame(() => {
      if (parseFloat(getComputedStyle(node).translate) < distance - 1) return this._endOut(distance);
      this.frame = requestAnimationFrame(() => this.end());
    });
  }
}
