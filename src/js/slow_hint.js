// 「PTT 回應較慢，仍在等待」: PTT has been silent for SLOW_MS while the reader
// waits for it (#446). A plain hint, in the place every page's messages use
// (term_view.holdListHint).
//
// - One look at the line per command: when PTT has sent nothing for SLOW_MS
//   (ptt_line.whenSilent), readerWaits decides. Work the reader did not ask for
//   and cannot see says nothing, but may become what the reader waits for (the
//   list's edge reached, a tap queued behind it), so it is looked at until PTT
//   speaks.
// - Once shown it stays until the action is over, whatever PTT sends meanwhile:
//   an action is several commands, and a PTT answering every 2 s must not make
//   it blink. Over = two looks in a row find nothing waiting, since an action
//   leaves the line free for a moment between two commands.
// - An action tells once. A failure, or the message that it is done
//   (「已重新整理」), takes the hint's place for good, and nothing shows again until
//   that action is over.

export const SLOW_MS = 1500;
export const LOOK_MS = 200;

// Commands no reader asked for, by the start of their kind. Everything else on
// the queue is an open, a Back, a refresh, a search, a jump or another action.
const UNASKED = [
  'prefetch', 'brd-fetch', // loading ahead; at the list's edge 「讀取中」 is lit
  'article-comparison', 'article-resize', 'list-resize',
  'next-article-abandoned-probe',
  'search-resume' // a reconnect's
];

// Whether the reader waits for PTT on the page shown.
export function readerWaits(core) {
  // A Back shows its page at once, live: it needs PTT only for what the reader
  // did on it, which waits for PTT to follow, or for a retry of it.
  const handoff = core.navigationStack?.handoff;
  if (handoff?.layer && handoff.presentedAt == null) return !!(handoff.action || handoff.retrying);
  // A link waits for a page to leave PTT's screen, by keys of its own.
  if (core.pageHold?.waiting) return true;
  if (core.aidNavigation?.resumesByItself?.()) return false;
  const { view, commandQueue: queue } = core;
  if (view.isListLoading?.('stackEntry')) return true;
  if (core.easyReading?.waitsForText?.()) return true;
  if (queue.idle) return false;
  if (view.isListLoading?.('list')) return true;
  const unaskedFavorites = !!core.homeDashboard?.readsUnasked?.();
  return queue.some(({ kind = '' }) =>
    !UNASKED.some(prefix => kind.startsWith(prefix)) && !(unaskedFavorites && kind.startsWith('home-fav')));
}

export class SlowHint {
  // `line`: ptt_line. `command()`: the one in flight (the queue's, or the page an
  // article asked for), or null. `waits()`:
  // whether the reader waits. `show()`: shows the hint until the function it
  // returns is called.
  constructor({ line, command, waits, show }) {
    this.line = line;
    this.command = command;
    this.waits = waits;
    this.show = show;
    this.cancel = null;
    this.watched = null;
    this.looking = false;
    this.told = false;
    this.missed = 0;
    this.hide = null;
  }

  // Keys went out. A command's silence counts from its first keys, not from
  // the redraw asked for while it waits.
  noteSent() {
    if (this.told) return;
    const command = this.command();
    if (command && command === this.watched) return;
    this.watched = command;
    this._watch();
  }

  // PTT spoke: its silence starts anew.
  noteReceived() {
    if (this.looking && !this.told) this._watch();
  }

  // The connection is gone, with whatever waited.
  stop() {
    this.cancel?.();
    this.cancel = this.watched = null;
    this.looking = this.told = false;
    this.missed = 0;
    this.hide?.();
    this.hide = null;
  }

  // The action is over. A command still in flight is one the reader may come to
  // wait for.
  _over() {
    const command = this.command();
    this.stop();
    if (!command) return;
    this.watched = command;
    this._watch();
  }

  _watch() {
    this.cancel?.();
    this.looking = false;
    this.cancel = this.line.whenSilent(() => this._look(), { ms: SLOW_MS });
  }

  _look() {
    this.cancel = null;
    if (this.waits()) {
      this.missed = 0;
      if (!this.told) {
        this.told = true;
        this.hide = this.show();
      }
    } else if (this.told) {
      if (++this.missed >= 2) return this._over();
    } else if (!this.command()) return this.stop();
    this.looking = true;
    this.cancel = this.line.whenElapsed(() => this._look(), LOOK_MS);
  }
}
