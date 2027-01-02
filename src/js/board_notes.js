// The board entry screen (#292, #547): `b` on the easy-reading article list, 進板畫面
// in the desktop context menu and in the mobile toolbar's More.
//
// PTT's `b` (bbs.c#b_notes) shows the board's entry screen with more(notes, NA) (pmore
// with PMORE_AUTO_EXIT) and waits for a key (docs/pttbbs-screen-protocol.md, "The board
// entry screen"):
//   a still one   its first screen, all that PTT ever sends of it (PMORE_AUTOEXIT_
//                 FIRSTPAGE), then pressanykey 「請按任意鍵繼續」
//   a movie       plays at once, a footer of pmore's on the last row
//   none          「本看板尚無進板畫面。」 at (4,20), then pressanykey
//   a poll the reader has not answered   its question, in place of a still one
//                 (poll.c#b_notes_poll), which the app declines (晚點再說)
//
// A still one shows on a page of the app's own (local_page.js), complete from PTT's
// first screen: PTT gets its key at once and is back on the list while the reader reads.
// PTT knows it by the board alone. An animated one is PTT's own screen, played on a page
// over the list (board_movie.js), or, where a refresh of a still one finds it, on that
// one's page.
import { LocalPage } from './local_page';
import { KEY_ANY, KEY_MOVIE_BREAK, isMovieFooter, pollHintText } from './board_note_skip';
import { pollQuestion, POLL_DECLINE } from './board_poll';
import { readScreen } from './page_reading';
import { i18n } from './i18n';

const NONE = '本看板尚無進板畫面。';

// What PTT's settled screen is to the entry screen of `board` (page_reading.readScreen).
// Every sentence (`text`) is the hint the reader gets over the list, or over the page a refresh
// found it for. pmore's pages are none of these: `b` never shows one.
function readEntryScreen(facts, board) {
  const { rowTexts } = facts;
  // Between two frames the cursor is not where a whole screen parks it.
  if (isMovieFooter(rowTexts[rowTexts.length - 1])) {
    return { kind: 'movie', key: KEY_MOVIE_BREAK };
  }
  if (pollQuestion(facts)) return { kind: 'notice', key: POLL_DECLINE, text: pollHintText(board) };
  const read = readScreen(facts);
  if (read.kind === 'notice') return read;
  if (read.kind !== 'pause') return { kind: 'unknown', key: null };
  const texts = rowTexts.slice(0, -1).map(text => text.trim()).filter(Boolean);
  const none = !texts.length || (texts.length === 1 && texts[0] === NONE);
  return none
    ? { kind: 'notice', key: KEY_ANY, text: i18n('boardNotes_none') }
    : { kind: 'whole', key: KEY_ANY };
}

export const BOARD_NOTES = Object.freeze({
  name: 'notes',
  source: 'boardNotes',
  keys: 'b',
  words: Object.freeze({
    title: 'boardNotes_title', unavailable: 'boardNotes_unavailable', failed: 'boardNotes_failed',
    busy: 'boardNotes_busy', screen: '進板畫面'
  }),
  // List easy reading presents an article list (its search results included, where PTT
  // binds `b` too; never the mailbox, the user list or the digest, whose gem.c tables
  // bind no `b`) and is idle.
  available(core) {
    const ls = core.listSession;
    if (!ls || !ls.boardNotesBoard || ls.boardNotesBoard() == null) return false;
    if (!core.buf || core.buf.listRenderMode !== 'buffer') return false;
    return !(typeof core.activeListSession === 'function' && core.activeListSession() !== ls);
  },
  readScreen: readEntryScreen,
  play: (core, place) => core.boardMovie.play(place)
});

export class BoardNotes extends LocalPage {
  constructor(core) {
    super(core, BOARD_NOTES);
  }
}

// Show the board entry screen (`b`, the context menu, More). Returns whether PTT was
// asked for it; when not, a hint says why.
export function showBoardNotes(core) {
  const notes = core && core.boardNotes;
  return !!notes && notes.start();
}
