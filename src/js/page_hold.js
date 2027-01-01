// Whether a page or a sheet holds PTT on a screen of its own now, and when it
// has let go (#560).
//
// Some pages over easy reading are drawn from a PTT screen that waits for a
// key: 動畫 and an animated 進板畫面 (screen_page.js), 查詢使用者／查詢作者
// (user_query.js), PTT's help (help_menu.js); 進板畫面, 投票結果 (local_page.js),
// 看板資訊, 文章資訊 and 我在哪 hold it while PTT is asked, and a board's entry screens and poll question while
// the app answers them (board_note_skip.js). Whatever starts a run of keys
// from outside such a page (a link handed to the app) asks here first: its
// keys would land on the page's screen, and its flush of the command queue
// would drop the key the page leaves with.
//
// The page leaves by its own way out (its dismiss()): only it knows the key
// its screen waits for. PTT stands on the page below once the page is idle and
// what was held under it has PTT's frame back.
//
// How long that takes decides nothing; how PTT answers does (ptt_line.js). The
// wait ends when
// - PTT draws the page below: the run starts;
// - PTT answers with something else, or goes silent, and the page gives up: it
//   shows again, or is gone over a list or an article without PTT's frame;
// - PTT goes silent, or keeps sending something else for STEP_MAX_MS, and the
//   page has no end of its own (the help's way out has no command on the
//   queue). One that has says so itself first, so that both come together;
// - the connection closes, or the reader presses Back: the caller cancels.
import { STEP_MAX_MS } from './command_queue';
import { screenPages, shownLocalPage } from './input_page';
import { TICK_MS } from './ptt_line';

export class PageHold {
  constructor(core) {
    this.core = core;
    // { done, asked, answered }: the one run waiting, the page asked to leave
    // for it, and whether PTT has drawn a screen since.
    this._waiting = null;
    this._cancelSilence = null;
    this._cancelMax = null;
    core.buf?.addEventListener?.('screenSettled', () => {
      if (this._waiting) this._waiting.answered = true;
      this.changed();
    });
  }

  get waiting() {
    return !!this._waiting;
  }

  // The page that holds PTT now, or null. One that is giving PTT way to another open
  // stays where it is, and takes the next open in its place itself (LocalPage.giveWay).
  get page() {
    const core = this.core;
    if (core.boardNoteSkip?.active) return core.boardNoteSkip;
    const pages = [core.helpMenu, core.userQuery, core.postInfo, core.boardInfo, core.whereAmI, ...screenPages(core)];
    return pages.find(page => page?.busy && !page.givingWay) || null;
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
    this._watchSilence();
    this._watchMax(STEP_MAX_MS);
    this._check();
    return true;
  }

  cancel() {
    this._waiting = null;
    this._cancelSilence?.();
    this._cancelMax?.();
    this._cancelSilence = this._cancelMax = null;
  }

  _watchSilence() {
    this._cancelSilence = this.core.pttLine.whenSilent(() => {
      if (!this._endsByItself()) return void this._check(true);
      this._watchSilence();
      return false;
    }, { step: 'page-leave' });
  }

  _watchMax(ms) {
    this._cancelMax = this.core.pttLine.whenElapsed(() => {
      if (this._endsByItself()) this._watchMax(TICK_MS);
      else this._check(true);
    }, ms);
  }

  // What is under way ends with an answer or a give-up of its own: a command
  // (command_queue.js), or an article read again (article_hold.js).
  _endsByItself() {
    return !this.core.commandQueue.idle || this._landing();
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
    // A page the app holds itself keeps its list so, and gives PTT way by itself.
    if (shownLocalPage(core)) return true;
    return !core.articleHold?.held && ![core.listSession, core.boardListSession].some(s => s?.state === 'functionMode');
  }

  _finish(left) {
    const { done } = this._waiting;
    this.cancel();
    done(left);
  }
}
