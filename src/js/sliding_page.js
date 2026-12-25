// A page raised over the page beneath it, that slides by itself or follows a
// finger that has taken it (#36, #455, #451).
import { paintSurfaces, slideDuration } from './stack_motion';

export class SlidingPage {
  constructor(surfaces) {
    this.surfaces = surfaces;
    // How far from its place the page was last put, in px.
    this.distance = 0;
    this.timer = null;
    // Whether a finger holds the page: until it lets go, only `dragTo` moves it.
    this.held = false;
  }

  // A finger takes the page where it is, on its way or at rest. Returns how
  // far from its place that is, in px.
  hold() {
    clearTimeout(this.timer);
    this.held = true;
    const at = parseFloat(getComputedStyle(this.surfaces[0].node).translate) || 0;
    this.dragTo(at);
    return at;
  }

  dragTo(distance) {
    for (const { node } of this.surfaces) node.style.transition = 'none';
    this._put(distance);
  }

  // Slides the page to `distance` from where it is; `done` runs once there.
  _slideTo(distance, done, easing = 'ease-out') {
    clearTimeout(this.timer);
    this.held = false;
    const duration = slideDuration();
    for (const { node } of this.surfaces) node.style.transition = `translate ${duration}ms ${easing}`;
    this._put(distance);
    this.timer = setTimeout(done, duration);
  }

  _put(distance) {
    this.distance = distance;
    paintSurfaces(this.surfaces, distance);
  }
}
