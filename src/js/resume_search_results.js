import { buildSearchSteps, searchGateFacts, beginInFlight, endInFlight } from './article_search';
import { SLOW_STEP_BUDGET, AID_NOT_FOUND_RE } from './aid_navigation';
import { isBoardArticleList, searchResultsLanded, SEARCH_RESULT_NOTICE } from './search_results_screen';
import { validateSearchResultsContext, recordSearchResults, clearSearchResultsContext } from './search_results_context';
import { recordFor } from './reading_record';
import { i18n } from './i18n';
import { HINT_ERROR } from './status_hint';
import { restoreSearchResultPosition } from './search_result_position';
import { threadRowStep } from './repeat_search';

// Continue the existing resume transaction after it reaches the verified full
// board list. All filters use the same queue and prompt proof as normal search;
// this never submits through the UI or adds a search trail origin.
export function resumeSearchResults(core, context, done, position) {
  const search = validateSearchResultsContext(context);
  if (!search || !isBoardArticleList(searchGateFacts(core), search.board)) {
    done({ ok: false });
    return;
  }
  const bookmark = recordFor(core).begin('article-search');
  // A search made inside the digest keeps the 文摘列表 caption (context digest first).
  const inDigest = search.filters[0].kind === 'digest';
  let finished = false;
  const finish = (ok, restored = {}) => {
    if (finished) return;
    finished = true;
    endInFlight(core);
    recordFor(core).end(bookmark, ok ? 'done' : 'fail');
    if (ok && restored.record) recordFor(core).restoreList(restored.record);
    if (ok) recordSearchResults(core, search);
    else clearSearchResultsContext(core);
    const message = !ok ? 'searchResults_resumeFailed' : restored.missing ? 'searchResults_positionMissing' : null;
    const notice = message ? { message: i18n(message), duration: 6000, level: HINT_ERROR } : null;
    // `done` may explain the outcome itself; a failure stays explained over it.
    // Either is the list's notice when it returns to easy reading, so its
    // generic notice does not replace them.
    const explained = done({ ok });
    recordFor(core).releaseExternal({ listNotice: notice || explained });
    if (notice && core.conn?.isConnected)
      core.view.flashListHint(notice.message, notice.duration, notice.level);
  };
  const hold = () => {
    beginInFlight(core);
    core.listSession?.beginExternalNavigation({ fromIdle: true });
    core.boardListSession?.beginExternalNavigation();
  };
  const enqueue = step => {
    if (finished) return;
    beginInFlight(core);
    core.commandQueue.enqueue({
      ...SLOW_STEP_BUDGET,
      fullRepaint: true,
      ...step,
      onFail: () => finish(false),
      onFlushed: () => finish(false)
    });
  };
  const dismissFailure = () => enqueue({
    keys: ' ', kind: 'search-resume-dismiss',
    expect: (snapshot, facts) => isBoardArticleList(facts, search.board),
    onDone: () => finish(false)
  });
  const run = index => {
    if (finished) return;
    const filter = search.filters[index];
    hold();
    const thread = filter.kind === 'thread';
    const steps = thread ? null : buildSearchSteps(filter.kind, filter.value);
    if (!thread && !steps) return finish(false);
    const submit = () => enqueue({
      ...(steps ? steps[steps.length - 1] : { keys: 'S' }),
      kind: 'search-resume-submit',
      expect: (snapshot, facts) => {
        const last = facts.rowTexts[facts.rows - 1] || '';
        if (facts.curY === facts.rows - 1 && SEARCH_RESULT_NOTICE.test(last)) return { notice: true };
        return searchResultsLanded(facts, search.board, inDigest) ? { results: true } : false;
      },
      onDone: result => {
        if (result.notice) return dismissFailure();
        if (index + 1 < search.filters.length) run(index + 1);
        else restoreSearchResultPosition(core, search, position, restored => finish(!restored.interrupted, restored));
      }
    });
    // A prompt-less filter (Backspace) is one step, with no prompt to open. A
    // thread inside the digest selects its digest row first, as a repeat does
    // (#328); a row with another subject now cannot be replaced by a guess.
    if (thread && filter.num) enqueue({
      ...threadRowStep(filter), kind: 'search-resume-select',
      onDone: result => result.selected ? submit() : finish(false)
    });
    else if (steps && steps.length > 1) enqueue({ ...steps[0], kind: 'search-resume-open', onDone: submit });
    else submit();
  };
  const first = search.filters[0];
  hold();
  if (first.kind !== 'thread') return run(0);
  // Native S reads the selected source header. On the full list, select only
  // by a verified AID; a deleted source cannot be replaced with a result
  // number or keyword guess.
  if (!core.aidNavigation.selectArticle(search.board, first.aid, result => {
    if (finished) return;
    // AID navigation releases its own hold before invoking the callback,
    // including failure. Reacquire it for dismissal and the final handoff.
    hold();
    if (result.ok) return run(0);
    const facts = searchGateFacts(core);
    const rows = facts?.rowTexts || [];
    if (AID_NOT_FOUND_RE.test(rows[facts?.rows - 2] || '')) dismissFailure();
    else finish(false);
  })) finish(false);
}
