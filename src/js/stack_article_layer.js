// A live article kept underneath the results of an article shortcut search
// (#49): a second instance of the shared screen renderer re-renders the
// article's whole last presented frame over the article's box, scrollable at
// its reading position, so revealing it shows the article at once.
import { STACK_NOTICE_MS } from './stack_layer';
import { StackReadingLayer, previewSlots, readingBox, scrollToRow, topRow } from './stack_reading_layer';
import { PAGE } from './page_stack';
import { rowToText } from './comment_parse';
import { i18n } from './i18n';
import { ArticleComparisonSession } from './article_comparison_session';
import { playInlinePreview } from '../render/inline_preview_slot';

// What the real article needs to show this article again as it was left
// (#121): its accumulated rows and where accumulation stood, and the
// new-comments scan that placed its marker. `whole`: the article was read to
// its end. Rows past a partial read come from PTT, paged on from the line
// where that read stopped, so a partial read is kept only with that line.
function articleContent(view) {
  const core = view.bbscore;
  const buf = view.buf;
  const reading = core?.easyReading;
  const state = reading?.readingState();
  if (!buf?.pageLines?.length || !reading || state.reverse || view.readsInReverse()) return null;
  const whole = !!reading.easyReadingReachedPageEnd;
  const accumulation = view.accumulation();
  if (!whole && (state.functionMode || accumulation.accEndRow == null)) return null;
  return {
    whole, pageLines: buf.pageLines, ...accumulation, pageKey: reading._articleKey,
    context: {
      author: view._articleAuthor, title: view._articleTitle, board: view._articleBoard,
      byline: view._articleByline, time: view._articleTime
    },
    marks: core.newComments?.snapshot() || null
  };
}

// PTT has reopened the article and easy reading paged it to its end, with
// nothing in flight: a later page would not land on the adopted rows.
function readIdle(core) {
  const reading = core.easyReading;
  if (core.buf.pageState !== 3 || !reading?.easyReadingReachedPageEnd) return false;
  const state = reading.readingState();
  return !state.pageInFlight && !state.reverse && !state.functionMode && !core.buf.easyReadingHealInFlight;
}

const blank = text => !text.trim();

// What PTT's reopened copy `reopened` adds to the rows `shown` (#126): the
// rows past `shown`'s content, which `shown` keeps as a prefix, and how many
// of `shown`'s rows they follow. Trailing blank rows hold no content: a short
// article's last page pads with them. Null when the copy no longer starts with
// `shown`'s content, as after the author edited it; no rows when it adds none.
function reopenedTail(shown, reopened) {
  const was = shown.map(rowToText);
  const now = reopened.map(rowToText);
  let keep = was.length;
  while (keep && blank(was[keep - 1])) keep--;
  if (now.length < keep) return null;
  for (let i = 0; i < keep; i++) if (was[i] !== now[i]) return null;
  const rows = now.slice(keep).some(text => !blank(text)) ? reopened.slice(keep) : [];
  return { keep, rows };
}

export class StackArticleLayer extends StackReadingLayer {
  // Render `view`'s current article frame as a live copy over the article's
  // box, or, with `inPlace`, over the place it slid from: for a copy that
  // then slides with it. Returns null when the view shows no article frame.
  static capture(view, { inPlace = false } = {}) {
    const frame = view.componentScreen?.props;
    const main = view.mainDisplay;
    if (!frame?.lines || !main) return null;
    const rect = readingBox(main, inPlace);
    return rect && new StackArticleLayer(view, rect, frame, inPlace);
  }

  constructor(view, rect, frame, inPlace = false) {
    super(view, PAGE.ARTICLE, { frame, rect, inPlace });
    this.content = articleContent(view);
    this.comparisonPlanned = !!this.content?.pageIndex?.pages.length;
  }

  realRoot(core) {
    return core.view.mainDisplay;
  }

  // Put the real article at this layer's reading position: the same row at
  // the same offset from the top of the view. The real article shows this
  // layer's content, not PTT's reopened copy (#121).
  alignReal(core) {
    const anchor = topRow(this.el);
    if (this.comparison?.nearReady) {
      this.comparison.adopt();
      if (anchor) core.view.pageRowTop(Number(anchor.srow));
      this.comparison.followPosition(anchor);
    } else this._adopt(core);
    if (this.edited) core.view.flashListHint?.(i18n('stack_articleUpdated'), STACK_NOTICE_MS);
    return scrollToRow(this.realRoot(core), anchor);
  }

  // A source read only partly goes on from where that read stopped (#121).
  // Once PTT's reopened copy has accumulated the screen PTT shows, and the
  // layer's content starts with that copy, the real article takes the
  // layer's rows and where their accumulation stood. The next screen PTT
  // sends then falls inside those rows, so easy reading seeks PTT's pager to
  // their end, as after a seek back (`seekBack`), and pages on from there. A
  // copy that starts otherwise was edited: PTT's copy takes over, with a
  // notice. Nothing is done once PTT's copy reaches as far by itself.
  _resume(core) {
    const content = this.content;
    const view = core.view;
    const reading = core.easyReading;
    const buf = core.buf;
    const accumulation = view.accumulation();
    if (accumulation.accEndRow == null || accumulation.accEndRow >= content.accEndRow) return;
    if (buf.pageState !== 3 || !buf.pageLines?.length || buf.easyReadingHealInFlight) return;
    const state = reading.readingState();
    if (state.reverse || state.functionMode || accumulation.lastSig !== state.pageSignature) return;
    if (!reopenedTail(buf.pageLines, content.pageLines)) {
      this.content = null;
      this.edited = true;
      return;
    }
    buf.pageLines = content.pageLines;
    view.restoreAccumulation(content);
  }

  // The real article takes over this layer's rows, in place of what PTT's
  // reopened copy accumulated; PTT's pager stays where the reopen left it.
  // Comments the copy gained are appended behind the new-comments marker,
  // and accumulation continues from the copy's end, where PTT's pager is
  // (#126). The handoff only swaps once no finger is down and scrolling has
  // stopped, and rows added below the reading position leave it in place.
  // A copy that no longer starts with this layer's content adds nothing: the
  // layer's rows stay shown, while the accumulation state keeps describing
  // PTT's copy, so the next page PTT sends rebuilds from that copy rather than
  // appending to rows it no longer has (story 29). A partial read cannot stay
  // shown that way: PTT's copy takes over, with the same notice. The rows
  // past a partial read were never read, so the new-comments marker stays
  // where that read had it.
  _adopt(core) {
    const content = this.content;
    if (!content || !readIdle(core)) return false;
    const view = core.view;
    const reopened = { pageLines: core.buf.pageLines, ...view.accumulation() };
    const tail = reopenedTail(content.pageLines, reopened.pageLines);
    if (!tail && !content.whole) {
      this.content = null;
      this.edited = true;
      return false;
    }
    const appends = !!tail?.rows.length;
    const kept = appends ? { ...reopened, pageLines: content.pageLines.slice(0, tail.keep).concat(tail.rows) } : content;
    core.buf.pageLines = kept.pageLines;
    view.restoreAccumulation(tail ? kept : reopened);
    view.showOverCopy(tail ? null : { shown: content.pageLines, copy: reopened.pageLines });
    if (content.marks && core.newComments) {
      core.newComments.restore(content.marks);
      if (!content.whole) core.newComments.readToEnd(kept.pageLines);
      else if (appends) core.newComments.appended(kept.pageLines, tail.keep);
    }
    view.renderArticleRows(kept.pageLines);
    core.commentBar?.refresh();
    if (!tail) view.flashListHint?.(i18n('stack_articleUpdated'), STACK_NOTICE_MS);
    return true;
  }

  // While PTT reopens the article, its copy must not record comments the
  // reader has not seen as read: the shown article is this layer's.
  holdsReading() {
    return !!this.content;
  }

  beginComparison(core) {
    if (!this.comparisonPlanned) return;
    this.comparison = ArticleComparisonSession.start(core, this.content, Number(this.anchor?.srow || 0));
    this.comparisonPlanned = !!this.comparison;
  }

  destroy() {
    if (!this.comparison?.adopted) this.comparison?.cancel();
    super.destroy();
  }

  // The real article can take over: with content to adopt, once PTT has
  // reopened the article to its end, a partial read paged on from where it
  // stopped; otherwise once easy reading has paged as far as the reading
  // position.
  reaches(core) {
    if (this.comparisonPlanned) return !!this.comparison?.nearReady;
    if (this.content && !this.content.whole) this._resume(core);
    if (this.content) return readIdle(core);
    const anchor = topRow(this.el);
    return !anchor || !!core.view.mainDisplay.querySelector(`[type="bbsrow"][srow="${anchor.srow}"]`);
  }

  // On the real article, through the link's own entry point and the card's. A
  // video the article no longer has plays nowhere.
  openTapped(core, id) {
    if (id.aid) return core.onAidClick(id.aid, id.board);
    const slot = previewSlots(core.view.mainDisplay, id.video)[id.nth];
    if (slot) playInlinePreview(slot);
  }
}
