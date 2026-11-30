import { buildSearchSteps, searchGateFacts } from './article_search';
import { SLOW_STEP_BUDGET, AID_NOT_FOUND_RE, aidSearchLanded, numJumpLanded } from './aid_navigation';
import { isBoardArticleList, searchResultsLanded, showsDigestFooter, SEARCH_RESULT_NOTICE } from './search_results_screen';
import { validateSearchResultsContext } from './search_results_context';
import { subjectOfListText, subjectOfListTitle } from './comment_parse';
import { subjectMatches } from './long_push_anchor';

// Inside the digest `#AID` selects no row, so a same-title search made there
// is kept by its digest row number (#328) and selected again by that number.
// PTT's S reads the cursor row's subject alone (read.c#select_read, RS_TITLE):
// once the jump lands, `selected` says whether the row still has the recorded
// title's subject, without which S would be another search. Shared with the
// recovery after a reconnect (resume_search_results).
export function threadRowStep(thread) {
  return {
    keys: thread.num + '\r',
    fullRepaint: true,
    expect: (snapshot, facts) => numJumpLanded(facts, thread.num) && {
      selected: subjectMatches(subjectOfListText(facts.rowTexts[facts.curY] || ''), subjectOfListTitle(thread.title))
    }
  };
}

// Search results that Back reveals may have lost their search in PTT. A
// board jump from an article opened from them lands on the board's full list,
// and so does every Back after it, where the result numbers name other
// articles. This runs the results' search again on that full list, the way the
// results were found, through the shared queue: `done(true)` once PTT shows
// the results again. When PTT turns a filter down, the turn-down is dismissed
// back to the full list and `done(false)` follows; a step that fails also
// gives `done(false)`.
// Returns false when `context` names no search to run again.
export function repeatSearch(core, context, done) {
  const search = validateSearchResultsContext(context);
  if (!search || !core.commandQueue) return false;
  // A search made inside the digest keeps the 文摘列表 caption (context digest first).
  const inDigest = search.filters[0].kind === 'digest';
  let finished = false;
  const finish = ok => {
    if (finished) return;
    finished = true;
    done(ok);
  };
  const enqueue = step => {
    if (finished) return;
    core.commandQueue.enqueue({
      ...SLOW_STEP_BUDGET,
      ...step,
      onFail: () => finish(false),
      onFlushed: () => finish(false)
    });
  };
  const dismiss = () => enqueue({
    keys: ' ', kind: 'repeat-search-dismiss',
    expect: (snapshot, facts) => isBoardArticleList(facts, search.board),
    onDone: () => finish(false)
  });
  const run = index => {
    const filter = search.filters[index];
    const thread = filter.kind === 'thread';
    const steps = thread ? null : buildSearchSteps(filter.kind, filter.value);
    if (!thread && !steps) return finish(false);
    const submit = () => enqueue({
      ...(steps ? steps[steps.length - 1] : { keys: 'S' }),
      kind: 'repeat-search-submit',
      expect: (snapshot, facts) => {
        const last = facts.rowTexts[facts.rows - 1] || '';
        if (facts.curY === facts.rows - 1 && SEARCH_RESULT_NOTICE.test(last)) return { notice: true };
        return searchResultsLanded(facts, search.board, inDigest) ? { results: true } : false;
      },
      onDone: result => {
        if (result.notice) dismiss();
        else if (index + 1 < search.filters.length) run(index + 1);
        else finish(true);
      }
    });
    // A prompt-less filter (Backspace) is one step, with no prompt to open. A
    // thread inside the digest selects its row first; one whose row has
    // another subject now cannot be replaced by a guess.
    if (thread && filter.num) enqueue({
      ...threadRowStep(filter), kind: 'repeat-search-select',
      onDone: result => result.selected ? submit() : finish(false)
    });
    else if (steps && steps.length > 1) enqueue({ ...steps[0], kind: 'repeat-search-open', fullRepaint: true, onDone: submit });
    else submit();
  };
  const first = search.filters[0];
  if (first.kind !== 'thread') {
    // PTT's Left from results inside the digest lands on the digest itself
    // (#328): the Tab would leave it, so only the conditions run there.
    const start = inDigest && showsDigestFooter(searchGateFacts(core)) ? 1 : 0;
    if (start < search.filters.length) run(start);
    else finish(true);
    return true;
  }
  // Native S reads the selected article: on the full list, select the
  // thread's article by its code first. A deleted one cannot be replaced by a
  // guess.
  enqueue({
    keys: '#' + first.aid + '\r', kind: 'repeat-search-select', fullRepaint: true,
    expect: (snapshot, facts) => {
      if (AID_NOT_FOUND_RE.test(facts.rowTexts[facts.rows - 2] || '')) return { missing: true };
      return aidSearchLanded(facts) ? { selected: true } : false;
    },
    onDone: result => result.missing ? dismiss() : run(0)
  });
  return true;
}
