// Two neighbouring tab pages of the main view moving together (main_view.js): they
// follow a finger, and go on by themselves once it lifts or a tab is tapped. A page
// at rest beside the shown one is parked off the screen by CSS (MainView.css).
import { stopAndroidFling } from './android_bridge';
import { afterTransition } from './transition_end';
import { freezeScroll, slideDuration } from './stack_motion';

export class TabSlide {
  // `step`: 1 when `to` lies to the right of `from`, -1 to its left. `onEnd` runs once
  // both pages are at rest.
  constructor(from, to, step, onEnd) {
    this.from = from;
    this.to = to;
    this.step = step;
    this.onEnd = onEnd;
    this.stop = null;
    for (const node of [from, to]) node.classList.add('mainViewMoving');
    this.paint(0);
  }

  // `distance`: how far `to` has come in, in px.
  paint(distance) {
    this.from.style.translate = `${-this.step * distance}px 0`;
    this.to.style.translate = `${this.step * (window.innerWidth - distance)}px 0`;
  }

  // The pages go on to where `to` is in its place, or, not `commit`, back.
  settle(commit) {
    const nodes = [this.from, this.to];
    // Commit where they are, so the motion starts there.
    void this.to.offsetWidth;
    // A fling still running on the page left would take the next tap (#119).
    if (commit) {
      freezeScroll(this.from);
      stopAndroidFling();
    }
    const duration = slideDuration();
    for (const node of nodes) node.style.transition = `translate ${duration}ms ease-out`;
    this.paint(commit ? window.innerWidth : 0);
    this.stop = afterTransition(nodes, duration, () => this.end());
  }

  end() {
    this.stop?.();
    for (const node of [this.from, this.to]) {
      node.style.transition = node.style.translate = '';
      node.classList.remove('mainViewMoving', 'stackLeaving');
    }
    this.onEnd();
  }
}
