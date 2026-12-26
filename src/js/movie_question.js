// pmore's question on an article it takes for a text animation (#551):
//    ★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]
// It stands on the article's first page in place of the status row and waits
// for one key: n, q, ↑ or ← shows the article as text, any other key plays it
// (docs/pttbbs-screen-protocol.md, "An article's animation"). pmore asks only
// while it opens an article, each time it does, so the question on PTT's last
// row says by itself that an article is being opened, whichever way: a list,
// a code, the next article, a refresh, the way back to a page left.
//
// With easy reading on the article opens as text. TermBuf.notify, which every
// screen of PTT's passes before anything reads it, asks holdsFrame() first:
// the question is answered here with n, once, and its screen is held back.
// So nothing draws it, no wait for PTT ends on it, and what they all get next
// is the article's first page with its status row, as from any article. The
// row is pmore's own: article text never reaches PTT's last row.
//
// The answer also tells which article is an animation, which nothing else
// does before `p`: 播放動畫 in the menus is offered on it alone, and a hint
// says so once as the article opens.
import { articlePresented } from './article_hold';
import { articleHeaderText } from './comment_parse';
import { i18n } from './i18n';
import { screenPageHolding } from './input_page';
import { easyReadingOn, readValuesWithDefault } from './pref_storage';
import { serializedOpHint } from './serialized_op_gate';
import { isMoviePromptRow, parseStatusRow } from './string_util';

const PLAY_NOT = 'n';
const HINT_MS = 4000;

export class MovieQuestion {
  constructor(core) {
    this.core = core;
    // Whether the question on PTT's last row has its answer. It outlives the
    // connection with that row: a stale question is never answered again.
    this._answered = false;
    this._holding = false;
    this.reset();
    core.buf.addEventListener('screenSettled', () => this._settled());
  }

  // The connection closed, and what it told of the article with it.
  reset() {
    // The header of the article whose question was answered last, or null.
    this._article = null;
    this._hintDue = false;
  }

  // Whether PTT's last screen is its question, held back: what the buffer's
  // rows hold is no page of the reader's (TermView.redraw).
  get holding() {
    return this._holding;
  }

  // Whether the screen PTT drew is its question, which easy reading never
  // shows. While PTT's answer to the n is awaited, the app stands as it does
  // before any answer to an open: the limits on that wait, Back and a lost
  // connection work as for any article.
  holdsFrame() {
    return (this._holding = this._questionHeld());
  }

  _questionHeld() {
    const { buf } = this.core;
    const last = buf.getRowText(buf.rows - 1, 0, buf.cols);
    if (!isMoviePromptRow(last)) {
      // A row still being drawn answers nothing: the question may come again.
      if (last.trim()) this._answered = false;
      // Another article's first page, without the question.
      if (this._article != null && parseStatusRow(last)?.rowIndexStart === 1 &&
          articleHeaderText(buf.lines) !== this._article) this._article = null;
      return false;
    }
    if (!easyReadingOn(readValuesWithDefault()) || screenPageHolding(this.core)) return false;
    // After the connection closed nothing is sent, and still nothing shown.
    if (!this._answered && this.core.conn?.isConnected) this._answer(buf);
    return true;
  }

  _answer(buf) {
    this._answered = true;
    const article = articleHeaderText(buf.lines);
    // The article the reader has already, opened again under it by an
    // operation (a refresh, its code looked up) or by a Back: no new hint.
    this._hintDue = !this.core.navigationStack?.handingOff &&
      !(article === this._article && serializedOpHint(this.core));
    this._article = article;
    this.core.sendMachineBytes(PLAY_NOT);
  }

  // Easy reading was switched. Off, PTT's screen is the reader's again: a
  // question held back shows, until PTT draws the article after the n.
  modeSwitched() {
    const { buf } = this.core;
    if (this._holding && buf.changed) buf.queueUpdate();
  }

  // Whether the article easy reading presents is the one PTT asked about.
  recognised() {
    return this._article != null && articlePresented(this.core) &&
      articleHeaderText(this.core.buf.pageLines) === this._article;
  }

  _settled() {
    if (this._article == null) return;
    const { core } = this;
    // The reader left for a list or a menu: opening the article again asks again.
    if ([1, 2].includes(core.buf.pageState) && !serializedOpHint(core)) return void (this._article = null);
    if (!this._hintDue || !this.recognised()) return;
    this._hintDue = false;
    // Not over the page a Back revealed while this one opened.
    if (!core.navigationStack?.handingOff && !core.articleGestures?.leavesOpen())
      core.view.flashListHint(i18n('articleMovie_openHint'), HINT_MS);
  }
}
