// Whether a page or a sheet holds PTT on a screen of its own now, and when it
// has let go (#560).
//
// Some pages over easy reading are drawn from a PTT screen that waits for a
// key: 進板畫面, 投票結果, 動畫 (screen_page.js), 查詢使用者／查詢作者
// (user_query.js), PTT's help (help_menu.js); 看板資訊, 文章資訊 and 我在哪 hold
// it while PTT is asked, and a board's entry screens and poll question while
// the app answers them (board_note_skip.js). Whatever starts a run of keys
// from outside such a page (a link handed to the app) asks here first: its
// keys would land on the page's screen, and its flush of the command queue
// would drop the key the page leaves with.
//
// The page leaves by its own way out (its dismiss()): only it knows the key
// its screen waits for. PTT stands on the page below once the page is idle and
// what was held under it has PTT's frame back.
import { screenPages } from './input_page';

// How long a page may take to leave. Every page's own limits are shorter (a
// silent PTT: 5 s for a page of PTT's screen, 14 s for a user query, its
// recovery key included); this one is for a page without any (the help
// screen's detach).
const LEAVE_LIMIT_MS = 20000;

export class PageHold {
  constructor(core) {
    this.core = core;
    // { done, asked, answered }: the one run waiting, the page asked to leave
    // for it, and whether PTT has drawn a screen since.
    this._waiting = null;
    this._timer = null;
    core.buf?.addEventListener?.('screenSettled', () => {
      if (this._waiting) this._waiting.answered = true;
      this.changed();
    });
  }

  // The page that holds PTT now, or null.
  get page() {
    const core = this.core;
    if (core.boardNoteSkip?.active) return core.boardNoteSkip;
    const pages = [core.helpMenu, core.userQuery, core.postInfo, core.boardInfo, core.whereAmI, ...screenPages(core)];
    return pages.find(page => page?.busy) || null;
  }

  // Make the page leave, then done(true) once PTT is on the page below, or
  // done(false) when it could not leave. A second call replaces the first,
  // whose done is never called. Returns false, calling nothing, when no page
  // holds PTT.
  leave(done) {
    const page = this.page;
    if (!page) return false;
    this.cancel();
    // A Back or a navigation has asked it already (history_back_guard).
    this._waiting = { done, asked: page.phase === 'leaving' ? page : null, answered: false };
    this._timer = setTimeout(() => this._check(true), LEAVE_LIMIT_MS);
    this._check();
    return true;
  }

  cancel() {
    this._waiting = null;
    clearTimeout(this._timer);
    this._timer = null;
  }

  // A page has changed its phase, a hold has ended or PTT's screen has
  // settled: looked at after this task, when the page has said what it has to
  // say and what was held under it has taken its frame back.
  changed() {
    if (this._waiting) queueMicrotask(() => this._check());
  }

  _check(late = false) {
    const waiting = this._waiting;
    if (!waiting) return;
    const page = this.page;
    if (page?.pageShown) {
      // It came back: PTT did not answer the key it left with.
      if (page === waiting.asked) return this._finish(false);
      if (!late) {
        page.dismiss();
        // PTT's screen may wait for no key yet (half drawn): asked again at
        // its next settled screen.
        if (page.pageShown) return;
        waiting.asked = page;
        // Gone with no key to wait for: PTT is on the page below already.
        if (!page.busy) waiting.answered = true;
        return this.changed();
      }
    }
    // A page that gave up on a silent PTT is gone too, with its key still on
    // the way: PTT is on the page below only once it has drawn something.
    if (!page && !this._landing()) return this._finish(waiting.answered && this._belowReady());
    if (late) this._finish(false);
  }

  // The article under the page is still being read again.
  _landing() {
    const hold = this.core.articleHold;
    return !!hold?.holding && !hold.held;
  }

  // Whether what was under the page has PTT's frame again: an article held
  // with a message, or a list still without its frame, does not.
  _belowReady() {
    const core = this.core;
    return !core.articleHold?.held && ![core.listSession, core.boardListSession].some(s => s?.state === 'functionMode');
  }

  _finish(left) {
    const { done } = this._waiting;
    this.cancel();
    done(left);
  }
}
