// An animated board entry screen (#292): PTT's own screen, played on a page over the
// article list (screen_page.js). `b` asks for it as for a still one (board_notes.js),
// which hands PTT's first frame over (play).
//
// pmore plays it at once (「動畫播放中… 可按 q, Ctrl-C 或其它任意鍵停止」, 「互動式動畫
// 播放中…」, paused 「暫停播放動畫…」): a key stops a plain movie, an interactive one
// takes keys as its choices, but q and Ctrl-C always stop it. Leaving sends q while it
// plays (board_note_skip.boardNoteDecision, shared with the skip on board entry), then
// one space for pressanykey, each only after PTT answered the one before. After that key
// a board with an open poll asks its question (bbs.c#b_notes), which the way back
// declines (晚點再說) with the hint that the board runs a poll (#416).
//
// When the movie ends by itself PTT waits in pressanykey, and the page keeps its last
// frame until the reader leaves. A key that stops a plain movie makes pmore answer
// READ_NEXT, and Read() then draws the list without pressanykey (pmore.c, see the
// protocol doc): the list takes its frame back under the page at once, and leaving only
// closes the page (phase `ended`).
import { boardNoteDecision, pollHintText } from './board_note_skip';
import { ScreenPage, sendStep } from './screen_page';

// The article list held under the page, as under a page the app holds itself
// (ListSession.pageHold): it keeps its rows, place and selection, and goes on with them
// once PTT shows the list of that board again.
const LIST_UNDER = Object.freeze({
  begin(core) {
    core.listSession.pageHold(core.boardMovie);
    return null;
  },
  send: sendStep,
  continue: sendStep,
  back: core => core.listSession.standsOn(core.boardMovie.place),
  entryBack: false,
  lost: () => false,
  takeBack(core, end) {
    core.listSession.pageRelease();
    end();
  },
  drop: () => {},
  hold: () => {},
  pageClass: '',
  over: 'list'
});

const BOARD_MOVIE = Object.freeze({
  source: 'boardNotes',
  marker: 'board-notes',
  record: null,
  step: 'board-notes',
  keys: null,
  words: Object.freeze({
    title: 'boardNotes_title', unavailable: 'boardNotes_unavailable', failed: 'boardNotes_failed',
    busy: 'boardNotes_busy', wait: 'boardNotes_wait', screen: '進板畫面'
  }),
  under: LIST_UNDER,
  // Only PTT's answer to `b` opens it (play).
  available: () => false,
  subtitle: core => core.boardMovie.place.board,
  decide(facts, board) {
    const d = boardNoteDecision(facts);
    return d.shape === 'poll' ? { ...d, hint: pollHintText(board) } : d;
  }
});

export class BoardMovie extends ScreenPage {
  constructor(core) {
    super(core, BOARD_MOVIE);
    // The list it lies over (ListSession.pagePlace): { board, selectMode }.
    this.place = null;
  }

  // PTT shows the movie's first frame now: it plays over the list at `place`.
  play(place) {
    this.place = place;
    this._begin();
    this._firstShow();
  }
}
