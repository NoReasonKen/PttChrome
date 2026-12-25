// Reads of more list rows that PTT did not answer in time.
//
// A read past the held rows ends in one of three ways: new rows, PTT's answer
// that the list ends there (the session's _edgeUp / _edgeDown), or no answer.
// No answer says nothing about the list, so it must not be recorded as its
// end: the older rows would never load again. The list stops reading that way
// instead, and reads once more when the reader next scrolls to that end: one
// read a scroll, never by itself.

// Scroll events (or key repeats) closer together than this are one scroll.
const SCROLL_REST_MS = 250;

export class UnansweredRead {
  constructor(now = () => performance.now()) {
    this._now = now;
    this._scrollAt = -Infinity;
    this._scrollMayAsk = false;
    this.reset();
  }

  reset() {
    this.up = false;
    this.down = false;
  }

  // dir: -1 toward the list's top, 1 toward its bottom.
  stop(dir) {
    if (dir < 0) this.up = true;
    else this.down = true;
  }

  answered(dir) {
    if (dir < 0) this.up = false;
    else this.down = false;
  }

  // Whether the list's own reading (fill, chain) is stopped that way.
  stops(dir) {
    return dir < 0 ? this.up : this.down;
  }

  // The reader scrolled, or pressed a key that does.
  noteScroll() {
    const now = this._now();
    if (now - this._scrollAt > SCROLL_REST_MS) this._scrollMayAsk = true;
    this._scrollAt = now;
  }

  // A read goes out, whoever asked: this scroll has had its read.
  noteRead() {
    this._scrollMayAsk = false;
  }

  // Whether the reader's scroll that way may read on.
  letsScrollRead(dir) {
    return !this.stops(dir) || this._scrollMayAsk;
  }
}
