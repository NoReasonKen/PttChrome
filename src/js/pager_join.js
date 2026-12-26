// Joining the pages of PTT's pager (pmore) into one long page: one screen plus what
// has been read so far → what to do with the screen, and what has been read then.
// Pure: no DOM, no writes to the terminal buffer or to its arguments. An article joins
// its pages here (term_view.accumulatePageLines); any other page read through the pager
// keeps a `read` of its own.
//
// The decisions are comment_parse's (classifyPageTransition, decideAccumulateBranch,
// resolvePageOverlap); the pager's rules behind them are in
// docs/pttbbs-screen-protocol.md §13, and the reasons in docs/easy-reading.md.
import {
  classifyPageTransition,
  decideAccumulateBranch,
  findPageOverlap,
  resolvePageOverlap,
  rowToText
} from './comment_parse';
import { parseStatusRow, statusSignature } from './string_util';
import { internRow } from './term_char_intern';

/**
 * The pager's screen as the terminal buffer holds it now.
 *
 * `complete` (pmore invariant P6): pfterm ends every server response with a cursor park
 * at (rows-1, cols-1), and patches the footer per CELL, so a half-painted frame still
 * shows the PREVIOUS page's "第 S~E 行". Joining such a frame would record a stale end
 * line, and every later overlap would be measured from it. Same predicate as the paging
 * state machine (easy_reading.nextEasyReadingRowState), so both agree on "settled".
 *
 * @returns {{ rows: object[][], status: object|null, complete: boolean }}
 *   rows without the status row; status = parseStatusRow, null when the last row is none.
 */
export function pagerScreen(buf) {
  return {
    rows: buf.lines.slice(0, -1),
    status: parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols)),
    complete: buf.cur_y === buf.rows - 1 && buf.cur_x === buf.cols - 1
  };
}

const trimEnd = text => (text || '').replace(/\s+$/, '');

/**
 * Join one pager screen to what has been read.
 *
 * @param {{ rows: object[][], endLine: number|null, sig: string|null }} read
 *   What has been read: its rows, the file line its last row belongs to (null = unknown)
 *   and the statusSignature of the last screen joined.
 * @param {{ rows: object[][], status: object|null, complete: boolean }} screen
 *   See pagerScreen.
 * @param {object} [context]
 * @param {boolean} [context.prevWasPage] the screen before this one was a page of the
 *   pager; false = whatever comes now starts anew. Default: something has been read.
 * @param {boolean} [context.pendingReset] another text was asked for: the next first page
 *   starts anew, whatever it looks like.
 * @param {boolean} [context.healing] a jump to a lost page (`:N`) is on its way: the
 *   prompt it draws may have hidden the pager, so prevWasPage does not count.
 *
 * @returns {{ branch: string, rows: object[][], endLine: number|null,
 *             sig: string|null, offset: number|null }}
 *   `rows`, `endLine`, `sig` are the next `read`; `offset` is where the screen's first
 *   row is in `rows`. By `branch`:
 *   - 'rebuild': starts anew, `rows` is this screen alone. It is also the answer for a
 *     complete screen without a status row when prevWasPage is false: a caller that may
 *     meet other screens checks `screen.status` itself.
 *   - 'append': goes on. The same page again is an 'append' that adds no row.
 *   In the others nothing is joined, `read` comes back as it was and `offset` is null:
 *   - 'gap': at least one page between was never received; ask for it from `endLine`.
 *   - 'seekBack': the pager went back into what has been read.
 *   - 'skip': no complete page of the pager; wait for the next screen.
 */
export function joinPage(read, screen, {
  prevWasPage = read.rows.length > 0, pendingReset = false, healing = false
} = {}) {
  const { rows, endLine } = read;
  const { status, complete } = screen;
  const statusStart = status ? status.rowIndexStart : null;
  const statusEnd = status ? status.rowIndexEnd : null;

  let accTail = [], newTexts = [], kContent = 0, headerChanged = false;
  // While healing, prevWasPage must not gate this either: without the content overlap
  // resolvePageOverlap loses its cross-check on the frame that needs it most.
  if (complete && (prevWasPage || healing) && status && rows.length) {
    // Only the last screenful of rows can overlap: O(screen), not O(text read).
    accTail = rows.slice(-screen.rows.length).map(rowToText);
    newTexts = screen.rows.map(rowToText);
    kContent = findPageOverlap(accTail, newTexts);
    // Both first rows non-blank and different: another text's first page. A half-painted
    // repaint of the same page has an equal or a blank one and must not start anew.
    const head = trimEnd(rowToText(rows[0]));
    const newHead = trimEnd(newTexts[0]);
    headerChanged = head !== '' && newHead !== '' && head !== newHead;
  }

  const decided = decideAccumulateBranch({
    complete,
    prevPageState: prevWasPage ? 3 : 0,
    pendingReset,
    statusStart,
    kContent,
    hasAcc: rows.length > 0,
    headerChanged,
    transition: classifyPageTransition({ accEndRow: endLine, statusStart, statusEnd }),
    healInFlight: healing,
    rowsUnknown: !!(status && status.rowsUnknown)
  });

  if (decided === 'rebuild') {
    return {
      branch: 'rebuild',
      rows: screen.rows.map(internRow),
      endLine: statusEnd,
      sig: statusSignature(status),
      offset: 0
    };
  }
  // 'appendByContent': the status row has no line numbers (pmore override_msg or the old
  // status bar, see parseStatusRow). The overlap then comes from the content alone, as
  // resolvePageOverlap does without a start line, and the end line becomes unknown until
  // the next page with numbers. So it is an 'append' to the caller.
  if (decided === 'append' || decided === 'appendByContent') {
    const overlap = resolvePageOverlap({
      accEndRow: endLine,
      statusStart,
      kContent,
      maxK: Math.min(accTail.length, newTexts.length),
      accTail,
      newTexts
    });
    return {
      branch: 'append',
      // internRow shares equal cells and copies the row, so the live buffer can go on
      // changing (term_char_intern.js).
      rows: rows.concat(screen.rows.slice(overlap).map(internRow)),
      endLine: statusEnd,
      sig: statusSignature(status),
      offset: rows.length - overlap
    };
  }
  return { branch: decided, rows, endLine, sig: read.sig, offset: null };
}
