// A page raised over the page beneath it, that slides by itself or follows a
// finger that has taken it (#36, #455, #451).
import { paintSurfaces, slideSurfaces } from './stack_motion';

export class SlidingPage {
  constructor(surfaces) {
    this.surfaces = surfaces;
    // How far from its place the page was last put, in px.
    this.distance = 0;
    // Gives up what follows the slide the page is on (slideSurfaces).
    this.slide = null;
    // Whether a finger holds the page: until it lets go, only `dragTo` moves it.
    this.held = false;
  }

  // A finger takes the page where it is, on its way or at rest. Returns how
  // far from its place that is, in px.
  hold() {
    this._dropSlideEnd();
    this.held = true;
    const at = parseFloat(getComputedStyle(this.surfaces[0].node).translate) || 0;
    this.dragTo(at);
    return at;
  }

  dragTo(distance) {
    for (const { node } of this.surfaces) node.style.transition = 'none';
    this.distance = distance;
    paintSurfaces(this.surfaces, distance);
  }

  // Slides the page to `distance` from where it is; `done` runs once there.
  _slideTo(distance, done, easing = 'ease-out') {
    this._dropSlideEnd();
    this.held = false;
    this.distance = distance;
    this.slide = slideSurfaces(this.surfaces, distance, done, easing);
  }

  // What was to follow the page's slide does not run.
  _dropSlideEnd() {
    this.slide?.();
    this.slide = null;
  }
}
