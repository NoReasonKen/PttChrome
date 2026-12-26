// An open the reader can leave (#450): a page opened from the shown page
// slides in blank until PTT answers, and a Back meanwhile shows the page it
// was opened from again at once (article_gestures.js#leaveHeld). The session
// that sends the open's keys makes an OpenOwner and hands it to the loading
// entry (StackEntry `owner`); the stack then asks it to stop and waits for
// it to say where PTT ended:
//
// - `abandon()`: the reader left. The owner sends no further key that is a
//   choice of the open (the Enter); keys that only answer a screen PTT put up
//   on the way (the board entry's notes) go on, each checked against PTT's
//   screen. Returns whether the open was still under way.
// - `whenAbandonSettled(fn)`: `fn(result)` once PTT is where the open left
//   it, at once when it already is: `{ on: 'left' }`, PTT never left the
//   page left (no key of the open reached it); `{ on: 'opened', kind }`, PTT
//   shows the opened page of `kind` and its session presented it;
//   `{ on: 'elsewhere' }`, PTT answered with another screen, which it shows
//   (a next article's open, #454: the held article's Back goes from there);
//   `{ on: 'failed' }`, the open failed and nothing is known of PTT's screen.
// - `resumeLeft()` (on 'left'): the page left is PTT's real page again; its
//   session presents it.
//
// An open can also end without a page and without a Back: PTT went silent with
// nothing of the open's on the wire to tell its session, or a board's entry
// screens could not be left. `lose()` then tells the session (`onLost`), which
// gives the reader back the page left, with its message (#446).
//
// The owner's session settles it (`settle`); ArticleGestures settles it
// 'opened' when a session presents the opened page (`opened`).

// Whether the page on screen was given back to the reader by an open that PTT
// went silent on (#494). PTT may still open that board, or stand on its notes:
// until the reader refreshes or taps, nothing it shows is drawn or taken for a
// page. The page's session holds it.
export function holdsLostOpen(core) {
  return !!(core.boardListSession?.holdsLostOpen?.() || core.homeDashboard?.holdsLostOpen?.());
}

export class OpenOwner {
  // `kind`: the kind of page the open is expected to show (PAGE.*), until it
  // shows one. `onAbandon` stops the open's keys; `onResumeLeft` hands the
  // page left back to its session. `onLost` ends an open the reader still waits
  // for. `fromHome`: opened from the home dashboard,
  // so any board list presented is the opened one (#474).
  constructor(kind, { onAbandon, onResumeLeft, onLost, fromHome = false } = {}) {
    this.kind = kind;
    this.fromHome = fromHome;
    this.abandoned = false;
    this.result = null;
    this._onAbandon = onAbandon;
    this._onResumeLeft = onResumeLeft;
    this._onLost = onLost;
    this.lost = false;
    this._waiting = [];
  }

  abandon() {
    if (this.abandoned || this.result) return false;
    this.abandoned = true;
    this._onAbandon?.(this);
    return true;
  }

  // Whether the reader left and PTT's place is not known yet.
  get pending() {
    return this.abandoned && !this.result;
  }

  // PTT's place after an abandon: 'left', 'opened' (with the page's `kind`),
  // 'elsewhere' or 'failed'. Only the first settle counts.
  settle(on, kind = null) {
    if (!this.pending) return false;
    this.result = { on, ...(on === 'opened' && { kind }) };
    if (on === 'opened') this.kind = kind;
    for (const fn of this._waiting.splice(0)) fn(this.result);
    return true;
  }

  // A session presented the opened page of `kind`. Returns whether this
  // owner was waiting for it.
  opened(kind) {
    return this.settle('opened', kind);
  }

  whenAbandonSettled(fn) {
    if (this.result) fn(this.result);
    else this._waiting.push(fn);
    return true;
  }

  // PTT will not show the opened page. Left by a Back, that settles it.
  // Returns whether anyone was told.
  lose() {
    if (this.abandoned) return this.settle('failed');
    if (this.lost || !this._onLost) return false;
    this.lost = true;
    this._onLost(this);
    return true;
  }

  resumeLeft() {
    this._onResumeLeft?.(this);
  }
}
