// The board's poll results (#301, #546): `R` on the easy-reading article list, 投票結果
// in the desktop context menu and in the mobile toolbar's More.
//
// PTT's `R` (bbs.c#bbs_cmd_poll_results → poll.c#poll_results) runs
// more(<board>/results, YEA): pmore with its footer prompt (a page at a time, no auto
// exit, no pressanykey: ←/q leave and PTT draws the list)
// (docs/pttbbs-screen-protocol.md, "The poll results"). A board without a results file
// makes more() return -1 before it draws anything, and vmsg(「目前沒有任何投票的
// 結果。」) waits at the last row over the list, as a banner
// (「 ◆ … [按任意鍵繼續]」). A gem directory's table has no `R`.
//
// The results show on a page of the app's own, read through PTT's pager
// (local_page.js). No real result screen has been seen; the shapes come from the source.
import { LocalPage } from './local_page';
import { BOARD_NOTES } from './board_notes';

export const POLL_RESULTS = Object.freeze({
  name: 'polls',
  source: 'pollResults',
  keys: 'R',
  words: Object.freeze({
    title: 'pollResults_title', unavailable: 'pollResults_unavailable', failed: 'pollResults_failed',
    busy: 'pollResults_busy', screen: '投票結果'
  }),
  // An article list, not a gem directory.
  available(core) {
    const ls = core.listSession;
    return BOARD_NOTES.available(core) && !(ls.isGemList && ls.isGemList());
  }
});

export class PollResults extends LocalPage {
  constructor(core) {
    super(core, POLL_RESULTS);
  }
}

// Show the board's poll results (`R`, the context menu, More). Returns whether PTT was
// asked for them; when not, a hint says why.
export function showPollResults(core) {
  const page = core && core.pollResults;
  return !!page && page.start();
}
